/**
 * The five operations of the generation component, built over the host's view of the workflows, the catalog and the
 * asset store (`OperationDeps`). `gen.run` runs a workflow on a catalog `graph` entry: the precondition refuses what
 * needs no server and asks the entry's `validate`; `execute` runs the batch (`count` runs, one after the other) and
 * imports each run's outputs after its `done`. It is resumable: after a restart of the host the same record goes on
 * from its checkpoint (`checkpoint.ts`, `docs/archive/PLAN_4-2b.md`). The other four are a setting and three reads. The design is
 * `docs/archive/PLAN_2-3d.md`; the model for running on the catalog is `@cs/catalog`'s `contract.test.ts`.
 *
 * @module @cs/generation/operations
 */
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { NOT_QUEUED, RequestRejected } from "@cs/catalog";
import type { CatalogEntry, Graph, GraphRequest, GraphRunEvent } from "@cs/catalog/types";
import type {} from "@cs/character/types";
import type { ApiGraph } from "@cs/comfy/workflow";
import type {} from "@cs/document/types";
import type {} from "@cs/location/types";
import type {} from "@cs/style/types";
import { OperationFailure, ProjectError } from "@cs/project";
import type { OperationSpec } from "@cs/project";
import type {
  AssetId,
  AssetStore,
  OperationContext,
  ProjectRecord,
  ProjectState,
  RecordId,
  RecordStatus,
  RunRequest,
} from "@cs/project/types";
import { canonicalGraph } from "@cs/workflow/files";
import type { WorkflowItem, WorkflowTarget } from "@cs/workflow/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import {
  checkpointValue,
  readCheckpoint,
  readCheckpointTarget,
  type CurrentRun,
  type GenCheckpoint,
} from "./checkpoint.ts";
import { graphForRun, parseRunParams, planRun, type GenPlan } from "./plan.ts";
import { getReport, listReport, requireBatch } from "./read.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  GEN_COMPONENT,
  GEN_LIMITS,
  GEN_OPERATIONS,
  type GenRun,
  type GenRunReport,
  type GenTargetEntry,
  type GenTargetsReport,
} from "./types.ts";

/** What the operations need from the host. */
export interface OperationDeps {
  /** A workflow and its parsed graph; throws ProjectError `invalid_params` for an unknown one. */
  workflow(state: ProjectState, id: RecordId): { item: WorkflowItem; graph: ApiGraph };
  /**
   * The `graph` entry a request runs on: the given target, else the workflow's default, else the only entry. Throws
   * ProjectError `invalid_params` (a sentence that says to call cs_gen_targets and pass `target`) when none can be
   * chosen or the named one is not registered.
   */
  // oxlint-disable-next-line typescript/no-unnecessary-type-arguments -- "graph" is the only primitive today; it is not the default by design.
  entry(target: WorkflowTarget | undefined, fallback: WorkflowTarget | null): CatalogEntry<"graph">;
  /** Every `graph` entry with its facts, as the catalog's summary gives them. */
  targets(): Promise<GenTargetEntry[]>;
  /** The asset reader a run gets. */
  assets(): Pick<AssetStore, "get" | "read" | "url" | "has">;
  /** The media type of an asset; throws ProjectError `unknown_asset`. */
  mimeOf(asset: AssetId): string;
  /**
   * The values of a graph that do not suit the model family of its base model, one line each, for the report; empty
   * for none. Never rejects and gives up after a few seconds.
   */
  familyWarnings(graph: Graph, target: WorkflowTarget, signal: AbortSignal): Promise<string[]>;
  /** Resolve a workflow ID to its latest version; defaults to 1 when omitted. */
  workflowVersion?: (state: ProjectState, id: RecordId) => number;
  /** Resolve a character ID or name to its entity ID and latest version; throws `invalid_params` when unknown. */
  characterVersion?: (state: ProjectState, idOrName: string) => { id: RecordId; version: number };
  /** Resolve a location ID or name to its entity ID and latest version; throws `invalid_params` when unknown. */
  locationVersion?: (state: ProjectState, idOrName: string) => { id: RecordId; version: number };
  /** Resolve a style ID or name to its entity ID and latest version; throws `invalid_params` when unknown. */
  styleVersion?: (state: ProjectState, idOrName: string) => { id: RecordId; version: number };
  /** Resolve a document ID or name to its entity ID and latest version; throws `invalid_params` when unknown. */
  documentVersion?: (state: ProjectState, idOrName: string) => { id: RecordId; version: number };
}

function appendDerivedRefs(
  derived: RunRequest["inputs"],
  items: readonly string[],
  resolve:
    ((state: ProjectState, idOrName: string) => { id: RecordId; version: number }) | undefined,
  missingMessage: string,
  state: ProjectState,
  makeRef: (id: RecordId, version: number) => RunRequest["inputs"][number]["ref"],
): void {
  for (const idOrName of items) {
    if (resolve === undefined) throw new ProjectError("invalid_params", missingMessage);
    const resolved = resolve(state, idOrName);
    derived.push({ role: "reference", ref: makeRef(resolved.id, resolved.version) });
  }
}

const BASE = {
  component: GEN_COMPONENT,
  version: "1",
  deterministic: false,
} as const;

/** The code of a run that failed without being refused or stopped. */
const RUN_FAILED = "run_failed";
/** The code of a run a stop ended. */
const STOPPED = "stopped";

const settingsSchema = zod.object({ agent_run: zod.boolean() });
const listSchema = zod
  .object({
    status: zod.enum(["pending", "running", "done", "failed", "cancelled"]).optional(),
    workflow: zod.string().optional(),
    stale: zod.boolean().optional(),
    limit: zod.number().int().optional(),
  })
  .strict();
const getSchema = zod.object({ record: zod.string().min(1) }).strict();
const reportSchema = zod.object({
  workflow_name: zod.string().optional(),
  runs: zod.array(
    zod.object({ outputs: zod.array(zod.string()), error: zod.unknown().optional() }),
  ),
});

/**
 * @param schema - a zod schema.
 * @param params - a call's params.
 * @returns the parsed params.
 * @throws ProjectError `invalid_params` when they do not parse; the message names the first problem.
 */
function parseParams<T>(schema: zod.ZodType<T>, params: Record<string, unknown>): T {
  const parsed = schema.safeParse(params);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : ` (${issue.path.join(".")})`;
  throw new ProjectError("invalid_params", `The parameters are not valid${where}.`);
}

/**
 * @param count - a count.
 * @param noun - a singular noun.
 * @returns the count with the noun, plural when it is not one.
 */
function counted(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * Resolve the assets of the call's `media` inputs against the current history.
 * @param request - a call.
 * @param state - the project's current state, to find the output a `{record, output}` input names.
 * @returns the assets in input order (an asset may repeat); `null` for the output of a step that has not finished
 *   yet (an earlier generation still queued or running): the call waits for that step, and `execute` checks the asset
 *   once it exists.
 * @throws ProjectError `invalid_inputs` for a reference this function cannot resolve against the current history (a
 *   step outside it, an output a finished step does not have, or a version reference). The runner resolves such
 *   references through the record store, so letting them pass unchecked would bypass the preconditions.
 */
function mediaAssets(request: RunRequest, state: ProjectState): Array<AssetId | null> {
  const found: Array<AssetId | null> = [];
  for (const input of request.inputs) {
    if (input.role !== "media") continue;
    const ref = input.ref;
    if ("asset" in ref) {
      found.push(ref.asset);
    } else if ("record" in ref) {
      const producer = state.components.proj.records.find((record) => record.id === ref.record);
      if (producer === undefined) throw unresolvable();
      if (producer.status === "pending" || producer.status === "running") {
        found.push(null);
        continue;
      }
      const output = producer.outputs[ref.output];
      if (output === undefined) throw unresolvable();
      found.push(output);
    } else {
      throw unresolvable();
    }
  }
  return found;
}

/**
 * @param deps - the operation's dependencies.
 * @param plan - the plan of the call.
 * @param assets - the media assets in input order; `null` for one that does not exist yet.
 * @returns the sentence for the first asset whose kind is not the kind its field takes; null when all fit.
 */
function kindProblem(
  deps: Pick<OperationDeps, "mimeOf">,
  plan: GenPlan,
  assets: ReadonlyArray<AssetId | null>,
): string | null {
  for (const [index, asset] of assets.entries()) {
    const place = plan.media[index];
    const kind = place?.kind ?? null;
    if (asset === null || place === undefined || kind === null) continue;
    const mime = deps.mimeOf(asset);
    if (mime.split("/")[0] !== kind) {
      return `Media input ${String(index + 1)} is ${mime}, but field '${place.field}' takes ${kind === "video" ? "a" : "an"} ${kind}.`;
    }
  }
  return null;
}

/** @returns the refusal for an input reference that names no asset of the current history. */
function unresolvable(): ProjectError {
  return new ProjectError(
    "invalid_inputs",
    "A media input does not name an asset this call can check. Name assets by asset ID (from cs_asset_list), or by " +
      "<record>#<n> of a step in the current history.",
  );
}

/**
 * @param error - a thrown value.
 * @returns its message.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param record - a finished `gen.run` record.
 * @returns the batch's name for a summary: the label, else the workflow's name from the report.
 */
function nameOf(record: ProjectRecord): string {
  const label = record.params["label"];
  if (typeof label === "string" && label.trim() !== "") return label.trim();
  const report = reportSchema.safeParse(record.report);
  return report.success ? (report.data.workflow_name ?? "generation") : "generation";
}

/**
 * @param status - a record's status.
 * @returns whether the record has not ended.
 */
function unfinished(status: RecordStatus): boolean {
  return status === "pending" || status === "running";
}

/** The target param, shaped as the catalog key of an entry. */
const TARGET_SPEC = {
  type: "object",
  properties: {
    provider: { type: "string", required: true, description: "The catalog entry's provider." },
    target: { type: "string", required: true, description: "The catalog entry's target." },
  },
  additionalProperties: false,
  description: "The place to run on: the provider and target of an entry from cs_gen_targets.",
} as const;

/**
 * @param deps - what the host provides.
 * @returns the `gen.run` operation. The host registers it only while the catalog holds a `graph` entry.
 */
export function runOperation(deps: OperationDeps): OperationSpec {
  /** Check a call and build its plan; the inputs of the call are resolved against `state`. */
  const planOf = (request: RunRequest, state: ProjectState) => {
    const params = parseRunParams(request.params);
    const workflow = deps.workflow(state, params.workflow);
    const assets = mediaAssets(request, state);
    const plan = planRun(request.params, workflow, assets.length);
    return { params, workflow, assets, plan };
  };

  return {
    ...BASE,
    name: GEN_OPERATIONS.run,
    label: OPERATION_LABELS.run,
    description:
      "Run a workflow on a ComfyUI server. Queues the batch and returns `pending`; wait with cs_proj_wait, then " +
      "read outputs with cs_gen_get. Set exposed fields in `values`, pass one-off graph edits in `ops`, and pair " +
      "`inputs.media` with `media_fields`. Record source `characters`, `locations`, `styles`, `source_docs`, or " +
      "`inputs.reference` for lineage; use `retake_of` (and `replace` to supersede) when retaking a batch. Give " +
      "`target` (from cs_gen_targets) without a default; `count` runs up to 4 seeds. Outputs enter the library as pending.",
    params: {
      workflow: {
        type: "string",
        required: true,
        description: "The workflow's ID, from the project summary or cs_workflow_list.",
      },
      values: {
        type: "object",
        additionalProperties: true,
        description:
          'Field values by field ID (`<node>.<input>`), such as {"6.text": "a red fox"}; a field left out keeps its default.',
      },
      ops: {
        type: "array",
        items: {
          type: "object",
          properties: {
            op: { type: "string", enum: ["set", "link", "add", "remove"], required: true },
          },
          additionalProperties: true,
        },
        description: "A graph patch for this run only, applied before `values`.",
      },
      media_fields: {
        type: "array",
        items: { type: "string" },
        description:
          "The field IDs the `media` inputs fill, one per input in the same order, each `<node>.<input>`.",
      },
      characters: {
        type: "array",
        items: { type: "string" },
        description:
          "Character IDs or names used by this batch, recorded in `inputs.reference` for lineage.",
      },
      locations: {
        type: "array",
        items: { type: "string" },
        description:
          "Location IDs or names used by this batch, recorded in `inputs.reference` for lineage.",
      },
      styles: {
        type: "array",
        items: { type: "string" },
        description:
          "Style IDs or names used by this batch, recorded in `inputs.reference` for lineage.",
      },
      source_docs: {
        type: "array",
        items: { type: "string" },
        description:
          "Document IDs or names used by this batch, recorded in `inputs.reference` for lineage.",
      },
      retake_of: {
        type: "string",
        description: "Earlier `gen.run` batch record ID that this batch retakes (`based_on`).",
      },
      replace: {
        type: "boolean",
        description:
          "When true with `retake_of`, supersedes that batch so downstream consumers turn stale.",
      },
      target: TARGET_SPEC,
      count: {
        type: "integer",
        description: `How many runs, 1 to ${String(GEN_LIMITS.count)}; default 1.`,
      },
      label: {
        type: "string",
        description: `A short name for the batch, up to ${String(GEN_LIMITS.labelChars)} characters; default the workflow's name.`,
      },
    },
    inputs: {
      media: {
        type: "any",
        description:
          "Assets that fill media fields of the graph (a reference image, an audio clip), by asset ID.",
        many: true,
      },
      reference: {
        type: "any",
        description:
          "Lineage references (workflow, character, location, style, or document versions, or assets) recorded on the batch without filling graph media fields.",
        many: true,
        versioned: true,
      },
    },
    outputs: [{ role: "output", type: "any" }],
    basedOn(rawParams) {
      try {
        return parseRunParams(rawParams).retakeOf ?? null;
      } catch {
        return null;
      }
    },
    supersedes(rawParams) {
      try {
        const parsed = parseRunParams(rawParams);
        return parsed.replace && parsed.retakeOf !== undefined ? [parsed.retakeOf] : [];
      } catch {
        return [];
      }
    },
    deriveInputs(rawParams, state) {
      const parsed = parseRunParams(rawParams);
      const workflow = deps.workflow(state, parsed.workflow);
      const workflowVersion = deps.workflowVersion?.(state, workflow.item.id) ?? 1;
      const derived: RunRequest["inputs"] = [
        { role: "reference", ref: { workflow: workflow.item.id, version: workflowVersion } },
      ];
      appendDerivedRefs(
        derived,
        parsed.characters,
        deps.characterVersion,
        "Characters are not available in this project.",
        state,
        (id, version) => ({ character: id, version }),
      );
      appendDerivedRefs(
        derived,
        parsed.locations,
        deps.locationVersion,
        "Locations are not available in this project.",
        state,
        (id, version) => ({ location: id, version }),
      );
      appendDerivedRefs(
        derived,
        parsed.styles,
        deps.styleVersion,
        "Styles are not available in this project.",
        state,
        (id, version) => ({ style: id, version }),
      );
      appendDerivedRefs(
        derived,
        parsed.sourceDocs,
        deps.documentVersion,
        "Documents are not available in this project.",
        state,
        (id, version) => ({ document: id, version }),
      );
      return derived;
    },
    resource: "gpu",
    resourceKey(request, state, checkpoint) {
      if (checkpoint !== undefined && checkpoint !== null) {
        const savedTarget = readCheckpointTarget(checkpoint);
        if (savedTarget !== null) return `gpu:${keyText(savedTarget)}`;
      }
      try {
        const params = parseRunParams(request.params);
        const workflow = deps.workflow(state, params.workflow);
        const direct = params.target ?? workflow.item.target;
        if (direct !== null) return `gpu:${keyText(direct)}`;
        const entry = deps.entry(undefined, null);
        return `gpu:${entry.provider}/${entry.target}`;
      } catch {
        return null;
      }
    },
    background: true,
    // A batch saves a checkpoint (`checkpoint.ts`) when a run is queued and when it ends; after a restart the record
    // goes on from there: the run the server holds is followed, the runs that ended are not run again.
    resumable: true,
    agent: (state) => (state.components.gen?.settings.agent_run === true ? "run" : "propose"),
    omitParamsFromResult: true,
    summarize(record) {
      const name = nameOf(record);
      const report = reportSchema.safeParse(record.report);
      if (!report.success) {
        const count = record.params["count"];
        const runs = typeof count === "number" ? count : 1;
        if (unfinished(record.status)) return `queued "${name}" (${counted(runs, "run")})`;
        return record.status === "cancelled"
          ? `stopped "${name}" before it finished`
          : `failed "${name}"`;
      }
      const runs = report.data.runs;
      const finished = runs.filter((run) => run.error === undefined).length;
      return `ran "${name}": ${counted(record.outputs.length, "output")} from ${String(finished)} of ${counted(runs.length, "run")}`;
    },
    async precondition(request, state) {
      const { params, workflow, assets, plan } = planOf(request, state);
      if (params.retakeOf !== undefined) requireBatch(state, params.retakeOf);
      for (const input of request.inputs) {
        if (input.role !== "reference" || !("record" in input.ref)) continue;
        const targetRecord = input.ref.record;
        if (!state.components.proj.records.some((record) => record.id === targetRecord)) {
          throw new ProjectError(
            "invalid_inputs",
            "A reference input names a record outside the current history.",
          );
        }
      }
      // The kind of each asset must be the kind its field takes; an asset that does not exist yet is checked by
      // `execute`.
      const problem = kindProblem(deps, plan, assets);
      if (problem !== null) throw new ProjectError("invalid_inputs", problem);
      const entry = deps.entry(params.target, workflow.item.target);
      const problems = await entry.validate({
        graph: plan.graph,
        media: plan.media.map(({ node, input }) => ({ node, input })),
      });
      if (problems.length > 0) throw new ProjectError("invalid_params", problems.join(" "));
    },
    async execute(context) {
      const params = parseRunParams(context.params);
      const workflow = deps.workflow(context.state, params.workflow);
      const assets = context.inputs
        .filter((input) => input.role === "media")
        .map((input) => {
          if (input.resolved_asset === null) throw new Error("A media input has no asset.");
          return input.resolved_asset;
        });
      const plan = planRun(context.params, workflow, assets.length);
      // The precondition could not check an input that named the output of a step still running then.
      const problem = kindProblem(deps, plan, assets);
      if (problem !== null) throw new OperationFailure("invalid_inputs", problem);
      if (context.checkpoint === null) {
        const entry = deps.entry(params.target, workflow.item.target);
        const key = { provider: entry.provider, target: entry.target };
        const warnings = familyWarningsOf(deps, plan.graph, key, context.signal);
        return await runBatch(
          deps,
          context,
          plan,
          { entry, key, warnings },
          workflow,
          assets,
          null,
        );
      }
      // A restart: the batch goes on from where the earlier process saved it. Starting it again from zero is no
      // answer to a checkpoint that cannot be read, since the runs that ended put their outputs in the project.
      const saved = readCheckpoint(context.checkpoint, plan.count, (asset) =>
        deps.assets().has(asset),
      );
      if (saved === null) throw new OperationFailure(RUN_FAILED, CANNOT_RESUME);
      // The checkpoint names the entry the batch started on. The plan names the same one (same params, same parent
      // state) unless the catalog changed meanwhile for a workflow without a target that ran on "the only entry"; the
      // run the server holds can only be followed where it was queued, so the checkpoint's entry is the one.
      const entry = entryAt(deps, saved.target);
      // The warnings are not in the checkpoint: a resumed batch tells them again.
      const warnings = familyWarningsOf(deps, plan.graph, saved.target, context.signal);
      return await runBatch(
        deps,
        context,
        plan,
        { entry, key: saved.target, warnings },
        workflow,
        assets,
        saved,
      );
    },
  };
}

/**
 * Start telling the family warnings of a batch's graph, alongside the runs.
 * @param deps - the host.
 * @param graph - the prepared graph.
 * @param key - the place it runs on.
 * @param signal - the record's signal.
 * @returns the warnings; never rejects (a failure is no warnings).
 */
function familyWarningsOf(
  deps: OperationDeps,
  graph: Graph,
  key: WorkflowTarget,
  signal: AbortSignal,
): Promise<string[]> {
  return Promise.resolve()
    .then(() => deps.familyWarnings(graph, key, signal))
    .catch(() => []);
}

/** The failure of a resumed batch whose checkpoint cannot be read. */
const CANNOT_RESUME =
  "The generation cannot be resumed after the restart: the progress it saved could not be read.";

/**
 * @param deps - the host.
 * @param key - the catalog key a checkpoint names.
 * @returns the entry registered under the key; null when there is none any more.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-arguments -- "graph" is the only primitive today; it is not the default by design.
function entryAt(deps: OperationDeps, key: WorkflowTarget): CatalogEntry<"graph"> | null {
  try {
    return deps.entry(key, null);
  } catch (error) {
    if (error instanceof ProjectError) return null;
    throw error;
  }
}

/**
 * @param key - a catalog key.
 * @returns the key as `provider/target`.
 */
function keyText(key: WorkflowTarget): string {
  return `${key.provider}/${key.target}`;
}

/**
 * @param graph - the graph of a run.
 * @param node - the ID of the node a progress event names.
 * @returns the node's title, else its class, else null (no node named, or one the graph does not have).
 */
function nodeLabel(graph: Graph, node: string | null): string | null {
  if (node === null) return null;
  const found = graph[node];
  if (found === undefined) return null;
  const title = found._meta?.title;
  return typeof title === "string" && title !== "" ? title : found.class_type;
}

/** Where a batch runs: the entry, and the catalog key the report and the checkpoint name. */
interface BatchPlace {
  /** The entry; null when a resumed batch's entry is no longer registered. */
  // oxlint-disable-next-line typescript/no-unnecessary-type-arguments -- "graph" is the only primitive today; it is not the default by design.
  entry: CatalogEntry<"graph"> | null;
  key: WorkflowTarget;
  /** The family warnings of the batch's graph, told while it runs. */
  warnings: Promise<string[]>;
}

/**
 * Run the batch of a plan on an entry, one run after the other, or go on with a batch an earlier process started.
 *
 * The batch saves its checkpoint when a run is queued (with the run as `current`) and when a run has ended and its
 * outputs are imported (with the run in `runs`). A resumed batch takes the ended runs of its checkpoint as they are,
 * follows the run the server held with the entry's `resume`, and runs the rest as usual. Seeds are drawn as each run
 * starts, so the runs of the checkpoint keep the seeds it names and only the runs that never started draw theirs.
 * @param deps - the host.
 * @param context - the running record.
 * @param plan - the plan.
 * @param place - the entry to run on, its key and the family warnings.
 * @param workflow - the workflow.
 * @param assets - the assets of the `media` inputs, in order.
 * @param saved - the checkpoint of a resumed batch; null for a first execution.
 * @returns the outputs of every finished run and the report.
 * @throws OperationFailure `not_queued` when the server refused every run, `run_failed` when no run finished
 *   otherwise; an Error when a stop ended the batch before any run finished (the runner ends such a record
 *   `cancelled`).
 */
async function runBatch(
  deps: OperationDeps,
  context: OperationContext,
  plan: GenPlan,
  place: BatchPlace,
  workflow: { item: WorkflowItem },
  assets: AssetId[],
  saved: GenCheckpoint | null,
): Promise<{ outputs: AssetId[]; report: Record<string, unknown> }> {
  const { entry, key } = place;
  const runs: GenRun[] = saved === null ? [] : [...saved.runs];
  const outputs: AssetId[] = runs.flatMap((run) => run.outputs);
  const save = (current: CurrentRun | null): void => {
    context.saveCheckpoint(checkpointValue(key, runs, current));
  };
  const ended = (run: GenRun): void => {
    runs.push(run);
    outputs.push(...run.outputs);
    save(null);
  };

  /** The place of the first run to submit. */
  let next = runs.length;
  const current = saved?.current ?? null;
  if (current !== null) {
    next = current.index + 1;
    const part = { index: current.index + 1, count: plan.count };
    const lost = (why: string): GenRun => ({
      run: current.run,
      seeds: current.seeds,
      outputs: [],
      error: {
        code: RUN_FAILED,
        message: `The run could not be followed after the restart: ${why}`,
      },
    });
    if (entry === null) {
      ended(lost(`there is no place to run called ${keyText(key)} any more.`));
    } else if (entry.resume === undefined) {
      ended(lost(`the place to run ${keyText(key)} cannot follow a run it did not start.`));
    } else {
      // Even a stopped batch follows the run: the stop then asks the server to cancel it.
      const dir = await mkdtemp(join(context.scratchDir, `run-${String(part.index)}-resumed-`));
      context.progress({ label: null, step: null, part });
      const events = entry.resume(current.run, {
        dir,
        assets: deps.assets(),
        signal: context.signal,
      });
      const start = { run: current.run, seeds: current.seeds, graph: plan.graph, part };
      ended(await takeRun(context, events, start, () => undefined));
    }
  }

  for (let index = next; index < plan.count; index += 1) {
    // A stop leaves the runs that have not started unstarted.
    if (context.signal.aborted) break;
    if (entry === null) {
      ended({
        run: null,
        seeds: {},
        outputs: [],
        error: {
          code: RUN_FAILED,
          message: `The run was not started after the restart: there is no place to run called ${keyText(key)} any more.`,
        },
      });
      continue;
    }
    const { graph, seeds } = graphForRun(plan, index);
    const request: GraphRequest = {
      graph,
      media: plan.media.map(({ node, input }, at) => ({
        node,
        input,
        asset: assets[at] ?? failMissing(at),
      })),
    };
    const dir = await mkdtemp(join(context.scratchDir, `run-${String(index + 1)}-`));
    const events = entry.run(request, { dir, assets: deps.assets(), signal: context.signal });
    const start = { run: null, seeds, graph, part: { index: index + 1, count: plan.count } };
    ended(
      await takeRun(context, events, start, (run) => {
        save({ index, run, seeds });
      }),
    );
  }

  const finished = runs.filter((run) => run.error === undefined).length;
  const stopped =
    context.signal.aborted &&
    (runs.length < plan.count || runs.some((run) => run.error?.code === STOPPED));
  if (finished === 0) {
    // Nothing finished. A stop ends the record `cancelled`: the runner does that for an Error thrown after an abort.
    if (context.signal.aborted)
      throw new Error("The generation was stopped before any run finished.");
    const first = runs.find((run) => run.error !== undefined)?.error;
    if (first === undefined) throw new Error("The batch made no run.");
    throw runs.every((run) => run.error?.code === NOT_QUEUED)
      ? new OperationFailure(NOT_QUEUED, first.message)
      : new OperationFailure(RUN_FAILED, first.message);
  }
  // The prepared graph is kept only for a batch that has a report to name it.
  const graphBlob = context.importAsset(canonicalGraph(plan.graph), {
    mime: "application/json",
    name: `${plan.label}.graph.json`,
  });
  const warnings = await place.warnings;
  const report: GenRunReport = {
    workflow: workflow.item.id,
    workflow_name: workflow.item.name,
    target: { provider: key.provider, target: key.target },
    graph: graphBlob,
    values: plan.values,
    runs,
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(stopped ? { stopped: true } : {}),
  };
  return { outputs, report: { ...report } };
}

/**
 * Follow one run's events to its end, then import its outputs.
 * @param context - the running record.
 * @param events - the run's events: of `run`, or of `resume` (which yields none of the `queued` kind).
 * @param start - the run ID when it is known already, the seeds, the graph whose nodes name the progress events, and
 *   the run's part of the batch.
 * @param queued - called with the run ID once the server queued the run.
 * @returns the run as the report lists it; its `error` says why it did not finish.
 */
async function takeRun(
  context: OperationContext,
  events: AsyncIterable<GraphRunEvent>,
  start: {
    run: string | null;
    seeds: Record<string, number>;
    graph: Graph;
    part: { index: number; count: number };
  },
  queued: (run: string) => void,
): Promise<GenRun> {
  const { seeds, part } = start;
  let run = start.run;
  let done = false;
  // The graph the server accepted names the nodes of its progress events; the request's graph stands in before.
  let queuedGraph = start.graph;
  const files: Array<{ name: string; mime: string; path: string }> = [];
  try {
    for await (const event of events) {
      if (event.kind === "queued") {
        run = event.run;
        queuedGraph = event.graph;
        context.progress({ label: null, step: null, part });
        queued(event.run);
      } else if (event.kind === "progress") {
        context.progress({
          label: nodeLabel(queuedGraph, event.node),
          step:
            event.value !== null && event.max !== null
              ? { value: event.value, max: event.max }
              : null,
          part,
        });
      } else if (event.kind === "output") files.push(event);
      else if (event.kind === "done") done = true;
    }
    if (!done) throw new Error("The run ended without finishing.");
  } catch (error) {
    const code =
      error instanceof RequestRejected ? NOT_QUEUED : context.signal.aborted ? STOPPED : RUN_FAILED;
    return { run, seeds, outputs: [], error: { code, message: messageOf(error) } };
  }
  // The files are imported after `done`, so a run that fails halfway leaves no asset behind. A failure of the import
  // itself (a full disk) is the run's failure, whatever the signal says; the files it did import stay listed. Asset
  // IDs are the hashes of the bytes, so a run whose outputs were imported before a restart, but not yet saved in the
  // checkpoint, imports the same files again into the same assets.
  const made: AssetId[] = [];
  try {
    for (const file of files) {
      made.push(context.importAsset({ path: file.path }, { mime: file.mime, name: file.name }));
    }
    return { run, seeds, outputs: made };
  } catch (error) {
    return { run, seeds, outputs: made, error: { code: RUN_FAILED, message: messageOf(error) } };
  }
}

/**
 * @param index - the position of a media input that has no asset.
 * @returns never; the plan pairs one place with each asset, so this cannot happen.
 */
function failMissing(index: number): never {
  throw new Error(`Media input ${String(index + 1)} has no asset.`);
}

/**
 * @param deps - what the host provides.
 * @returns `gen.settings` and the three reads, which the host registers whenever the component is loaded.
 */
export function otherOperations(deps: OperationDeps): OperationSpec[] {
  const settings: OperationSpec = {
    ...BASE,
    name: GEN_OPERATIONS.settings,
    label: OPERATION_LABELS.settings,
    description:
      "Set whether an agent's generation runs at once (`agent_run` true) or only waits as a proposal for the " +
      "user to accept (false). Only the user does this, in the app; agents have no tool for it.",
    params: {
      agent_run: {
        type: "boolean",
        required: true,
        description: "Whether agents may run generations without asking.",
      },
    },
    inputs: {},
    outputs: [],
    resource: "none",
    agent: "none",
    outsideHistory: true,
    summarize: (record) =>
      record.params["agent_run"] === true
        ? "agents may run generations"
        : "agents propose generations",
    precondition(request) {
      parseParams(settingsSchema, request.params);
      return Promise.resolve();
    },
    execute: () => Promise.resolve({ outputs: [] }),
  };

  const targets: OperationSpec = {
    ...BASE,
    name: GEN_OPERATIONS.targets,
    label: OPERATION_LABELS.targets,
    description:
      "List the places a workflow can run: key (provider and target), name, kind, description and, for a place " +
      "whose server does not answer, why. Pass a place as `target` to cs_gen_run.",
    params: {},
    inputs: {},
    outputs: [],
    resource: "none",
    readOnly: true,
    summarize: () => "listed run targets",
    precondition: () => Promise.resolve(),
    async execute() {
      const report: GenTargetsReport = { targets: await deps.targets() };
      return { outputs: [], report: { ...report } };
    },
  };

  const list: OperationSpec = {
    ...BASE,
    name: GEN_OPERATIONS.list,
    label: OPERATION_LABELS.list,
    description:
      "List recent generation batches, newest first: record ID, label, workflow, status, stale state, runs, and " +
      "outputs. Filter by `status`, `workflow`, or `stale`; `limit` is 1 to 50, default 10. Read details with cs_gen_get.",
    params: {
      status: {
        type: "string",
        enum: ["pending", "running", "done", "failed", "cancelled"],
        description: "Only batches in this status.",
      },
      workflow: { type: "string", description: "Only batches of this workflow ID." },
      stale: {
        type: "boolean",
        description: "True for stale batches only; false for non-stale batches only.",
      },
      limit: {
        type: "integer",
        description: `Batches to list, 1 to ${String(GEN_LIMITS.listLimit)}; default ${String(GEN_LIMITS.listDefault)}.`,
      },
    },
    inputs: {},
    outputs: [],
    resource: "none",
    readOnly: true,
    summarize: () => "listed generations",
    precondition(request) {
      parseParams(listSchema, request.params);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(listSchema, context.params);
      return Promise.resolve({
        outputs: [],
        report: { ...listReport(context.state, params) },
      });
    },
  };

  const get: OperationSpec = {
    ...BASE,
    name: GEN_OPERATIONS.get,
    label: OPERATION_LABELS.get,
    description:
      "Read one generation batch by record ID: run seeds, outputs (ID, type, name, URL, review state), values, " +
      "lineage (`stale`, `based_on`, `superseded_by`), and error. Wait for a queued batch with cs_proj_wait.",
    params: {
      record: {
        type: "string",
        required: true,
        description: "The batch's record ID, from cs_gen_run or cs_gen_list.",
      },
    },
    inputs: {},
    outputs: [],
    resource: "none",
    readOnly: true,
    summarize: () => "read a generation",
    precondition(request, state) {
      requireBatch(state, brandString<RecordId>(parseParams(getSchema, request.params).record));
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(getSchema, context.params);
      return Promise.resolve({
        outputs: [],
        report: {
          ...getReport(context.state, brandString<RecordId>(params.record), deps.assets()),
        },
      });
    },
  };

  return [settings, targets, list, get];
}
