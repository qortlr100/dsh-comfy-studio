/**
 * The lookup operations of the workflow component (stages 4-4 and 4-5): seven reads of a place to run (node search, a
 * node's definition, a workflow's readiness, model files, model families, the server's runs, the workflows saved on
 * it), `workflow.import_run`, which makes a template from a run the server remembers, and `workflow.import_saved`,
 * which makes one from a saved workflow by converting its UI-format document. The host registers them only while the
 * catalog holds a `graph` entry. The reads write no record; their answers are cut to fixed sizes. The design is
 * `docs/archive/PLAN_4-4.md` and `docs/archive/PLAN_4-5.md`; the names, the limits and the readiness answer are
 * `lookup-wire.ts`.
 *
 * A call names its place with `target`; without it the place is the workflow's default place (for a call about a
 * workflow), else the only place. Several places and none named is a refusal that points at `cs_gen_targets`.
 *
 * @module @cs/workflow/lookup-operations
 */
import { describeNodeClass, searchNodeClasses } from "@cs/comfy/node-catalog";
import { familyContextLines } from "@cs/comfy/family-text";
import { detectFamily, familyById, isFamilyModelFolder } from "@cs/comfy/model-families";
import { isSavedWorkflowPath } from "@cs/comfy/protocol";
import { UiWorkflowError, convertUiWorkflow, isUiWorkflow } from "@cs/comfy/ui-to-api";
import { parseApiGraph, type ApiGraph, type ObjectInfo } from "@cs/comfy/workflow";
import { OperationFailure, ProjectError } from "@cs/project";
import type { OperationSpec } from "@cs/project";
import type { AssetId, ProjectRecord, ProjectState } from "@cs/project/types";
import { z as zod } from "zod";
import {
  canonicalGraph,
  checkDescription,
  checkName,
  readGraph,
  suggestedFields,
} from "./files.ts";
import {
  LOOKUP_LIMITS,
  LOOKUP_OPERATIONS,
  type LookupTarget,
  type ReadinessReport,
  type SavedWorkflowItem,
  type ServerRunItem,
} from "./lookup-wire.ts";
import {
  LookupFailure,
  MODEL_FOLDERS,
  savedWorkflowItems,
  serverRunItems,
  unsupportedText,
  within,
  type GraphEntry,
  type Lookups,
} from "./lookups.ts";
import {
  BASE,
  TARGET_SPEC,
  WORKFLOW_PARAM,
  parseParams,
  recordId,
  requireItem,
  sliceOf,
  targetSchema,
} from "./operations.ts";
import { inline } from "./server-text.ts";
import { LOOKUP_LABELS } from "./strings.ts";
import { WORKFLOW_LIMITS, type WorkflowMadeReport, type WorkflowTarget } from "./types.ts";

/** What the lookup operations need from the host. */
export interface LookupOperationDeps {
  /** The lookups of the catalog's places. */
  lookups: Lookups;
  /** The bytes of an asset the store holds; throws ProjectError `unknown_asset`. */
  read(asset: AssetId): Uint8Array;
  /** The node catalog of a place, or undefined when it has none or it did not answer in time. */
  objectInfo(target: WorkflowTarget | null, signal?: AbortSignal): Promise<ObjectInfo | undefined>;
}

/** One node class a search found. */
export interface NodeMatch {
  class: string;
  /** The class's display name; null when it has none. */
  name: string | null;
  category: string | null;
  /** The types of its outputs, in slot order. */
  outputs: string[];
}

/** What `workflow.node_search` answers. */
export interface NodeSearchReport {
  target: LookupTarget;
  /** How many classes matched; `matches` holds the best of them. */
  total: number;
  matches: NodeMatch[];
}

/** One input of a node class as `workflow.node` answers it. */
export interface NodeInputReport {
  name: string;
  required: boolean;
  /** `INT`, `FLOAT`, `STRING`, `BOOLEAN`, `COMBO`, or a link type such as `MODEL`. */
  type: string;
  default?: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  multiline?: boolean;
  /** The first choices of a `COMBO`; `option_count` is the full number when there are more. */
  options?: string[];
  option_count?: number;
}

/** What `workflow.node` answers. */
export interface NodeReport {
  target: LookupTarget;
  class: string;
  name: string | null;
  category: string | null;
  description: string | null;
  inputs: NodeInputReport[];
  outputs: Array<{ index: number; type: string; name: string }>;
}

/** What `workflow.model_files` answers. */
export interface ModelFilesReport {
  target: LookupTarget;
  folder: string;
  /** How many files matched the query; `files` holds the first of them. */
  total: number;
  files: string[];
  /** For a folder of base models or LoRAs: the files of `files` by the family their name tells. */
  families?: Array<{ family: string; family_name: string; files: string[] }>;
}

/** What `workflow.model_family` answers. */
export interface ModelFamilyReport {
  target: LookupTarget;
  lines: string[];
}

/** What `workflow.server_runs` answers. */
export interface ServerRunsReport {
  target: LookupTarget;
  runs: ServerRunItem[];
}

/** What `workflow.import_run` leaves in its report: a made workflow, the place it came from and the run. */
export interface ImportRunReport extends WorkflowMadeReport {
  target: WorkflowTarget;
  run: string;
}

/** What `workflow.server_saved` answers. */
export interface ServerSavedReport {
  target: LookupTarget;
  /** How many saved workflows matched the query; `workflows` holds the latest changed of them. */
  total: number;
  workflows: SavedWorkflowItem[];
}

/** What `workflow.import_saved` leaves in its report: a made workflow, the place it came from and the file. */
export interface ImportSavedReport extends WorkflowMadeReport {
  target: WorkflowTarget;
  /** The saved workflow's path, as listed. */
  path: string;
  /** What the conversion left out or filled in, one sentence each; empty for a file that was a graph already. */
  notes: string[];
}

/** The most characters of a node class's description in an answer. */
const DESCRIPTION_CHARS = 500;
/** The most choices of an input in an answer. */
const NODE_OPTIONS = 40;
/** The longest search text or file query. */
const QUERY_CHARS = 200;
/** The longest class name a call may give. */
const CLASS_CHARS = 200;
/** The longest note or conversion refusal put into a report. */
const NOTE_CHARS = 300;
const CONVERT_ERROR_CHARS = 600;
/** The longest saved workflow path a call may give. */
const SAVED_PATH_MAX = 500;
/** The name a saved workflow gets when its file name makes none. */
const SAVED_FALLBACK_NAME = "Saved workflow";

const searchParams = zod.object({
  query: zod.string().min(1).max(QUERY_CHARS),
  target: targetSchema.nullish(),
  limit: zod.number().int().min(1).max(LOOKUP_LIMITS.nodeMatchesMax).optional(),
});
const nodeParams = zod.object({
  class: zod.string().min(1).max(CLASS_CHARS),
  target: targetSchema.nullish(),
});
const workflowParams = zod.object({ workflow: recordId, target: targetSchema.nullish() });
const filesParams = zod.object({
  folder: zod.string().min(1).max(100),
  target: targetSchema.nullish(),
  query: zod.string().max(QUERY_CHARS).optional(),
  limit: zod.number().int().min(1).max(LOOKUP_LIMITS.modelFilesMax).optional(),
});
const runsParams = zod.object({
  target: targetSchema.nullish(),
  limit: zod.number().int().min(1).max(LOOKUP_LIMITS.serverRunsMax).optional(),
});
const importParams = zod.object({
  target: targetSchema.nullish(),
  run: zod.string().min(1).max(200),
  name: zod.string().optional(),
  description: zod.string().optional(),
});

const savedParams = zod.object({
  target: targetSchema.nullish(),
  query: zod.string().max(QUERY_CHARS).optional(),
  limit: zod.number().int().min(1).max(LOOKUP_LIMITS.savedWorkflowsMax).optional(),
});
const importSavedParams = zod.object({
  target: targetSchema.nullish(),
  path: zod.string().min(1).max(SAVED_PATH_MAX),
  name: zod.string().optional(),
  description: zod.string().optional(),
});

/** The lookups a place may lack. */
type LookupName =
  "nodeCatalog" | "listModelFiles" | "listRuns" | "listSavedWorkflows" | "readSavedWorkflow";

/**
 * Choose the place of a call.
 * @param lookups - the lookups.
 * @param target - the place the call names.
 * @param fallback - the default place of the workflow the call is about.
 * @param needs - the lookup the call reads, when the place must have it.
 * @returns the place.
 * @throws ProjectError `invalid_params` with the sentence of {@link choosePlace} or of a place without the lookup.
 */
function placeOf(
  lookups: Lookups,
  target: LookupTarget | null | undefined,
  fallback: LookupTarget | null,
  needs: LookupName | null,
): { entry: GraphEntry; target: LookupTarget } {
  const choice = lookups.choose(target, fallback);
  if (choice.entry === null) throw new ProjectError("invalid_params", choice.message);
  if (needs !== null && choice.entry[needs] === undefined) {
    throw new ProjectError("invalid_params", unsupportedText(choice.target, needs));
  }
  return { entry: choice.entry, target: choice.target };
}

/**
 * @param value - a node input's default, as the server gave it.
 * @returns the default when it is a literal, a text on one line and cut short; undefined otherwise.
 */
function literalDefault(value: unknown): string | number | boolean | undefined {
  if (typeof value === "string") return inline(value);
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value;
  return undefined;
}

/**
 * @param catalog - a node catalog.
 * @param name - a class name.
 * @returns whether the catalog holds the class as its own key.
 */
function hasClass(catalog: ObjectInfo, name: string): boolean {
  return Object.hasOwn(catalog, name);
}

/** The `target` param of a lookup. */
const LOOKUP_TARGET = {
  ...TARGET_SPEC,
  description:
    "The place to read: the provider and target of an entry from cs_gen_targets. Without it, the workflow's " +
    "default place, else the only place.",
} as const;

/** The sentence every read's description ends with. */
const READS_ONLY = "It reads the server and writes no record.";

/**
 * @param deps - what the host provides.
 * @returns the lookup operations, to register while the catalog holds a `graph` entry.
 */
export function lookupOperations(deps: LookupOperationDeps): OperationSpec[] {
  const { lookups } = deps;
  /** The workflow a call names, with its graph. */
  const workflowOf = (state: ProjectState, id: ReturnType<typeof recordId.parse>) => {
    const item = requireItem(sliceOf(state), id);
    return { item, graph: readGraph(deps.read(item.graph)) };
  };

  const nodeSearch: OperationSpec = {
    ...BASE,
    name: LOOKUP_OPERATIONS.nodeSearch,
    label: LOOKUP_LABELS.nodeSearch,
    description:
      "Search the node classes a place to run has (its ComfyUI node catalog) by words of the class name, display " +
      "name, category or description; best match first. Use it to find the exact class name before you add or swap " +
      "a node in a graph patch, then read the class with cs_workflow_node. " +
      READS_ONLY,
    params: {
      query: {
        type: "string",
        required: true,
        description: "Words to look for, such as `upscale model`.",
      },
      target: LOOKUP_TARGET,
      limit: {
        type: "integer",
        description: `How many classes to answer, 1 to ${String(LOOKUP_LIMITS.nodeMatchesMax)}; default ${String(LOOKUP_LIMITS.nodeMatches)}.`,
      },
    },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "searched node classes",
    precondition(request) {
      const params = parseParams(searchParams, request.params);
      placeOf(lookups, params.target, null, "nodeCatalog");
      return Promise.resolve();
    },
    async execute(context) {
      const params = parseParams(searchParams, context.params);
      const place = placeOf(lookups, params.target, null, "nodeCatalog");
      const catalog = await lookups.nodeCatalog(place.entry, context.signal);
      const found = searchNodeClasses(
        catalog,
        params.query,
        params.limit ?? LOOKUP_LIMITS.nodeMatches,
      );
      const report: NodeSearchReport = {
        target: place.target,
        total: found.total,
        matches: found.matches.map((match) => ({
          class: inline(match.classType),
          name: match.displayName === null ? null : inline(match.displayName),
          category: match.category === null ? null : inline(match.category),
          outputs: match.outputs.slice(0, 20).map((type) => inline(type, 60)),
        })),
      };
      return { outputs: [], report: { ...report } };
    },
  };

  const node: OperationSpec = {
    ...BASE,
    name: LOOKUP_OPERATIONS.node,
    label: LOOKUP_LABELS.node,
    description:
      "Read one node class of a place to run: its inputs (name, required, type, default, range, the first choices " +
      "of a choice input) and its outputs by slot. Use it to write a graph patch that adds or rewires that class; " +
      "find the class name first with cs_workflow_node_search. " +
      READS_ONLY,
    params: {
      class: {
        type: "string",
        required: true,
        description: "The exact class name, such as `KSampler`.",
      },
      target: LOOKUP_TARGET,
    },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "read a node class",
    precondition(request) {
      const params = parseParams(nodeParams, request.params);
      placeOf(lookups, params.target, null, "nodeCatalog");
      return Promise.resolve();
    },
    async execute(context) {
      const params = parseParams(nodeParams, context.params);
      const place = placeOf(lookups, params.target, null, "nodeCatalog");
      const catalog = await lookups.nodeCatalog(place.entry, context.signal);
      const described = hasClass(catalog, params.class)
        ? describeNodeClass(catalog, params.class, NODE_OPTIONS)
        : null;
      if (described === null) {
        throw new ProjectError(
          "invalid_params",
          `The place to run has no node class '${inline(params.class)}'. Search for the class with cs_workflow_node_search.`,
        );
      }
      const report: NodeReport = {
        target: place.target,
        class: inline(described.classType),
        name: described.displayName === null ? null : inline(described.displayName),
        category: described.category === null ? null : inline(described.category),
        description:
          described.description === null ? null : inline(described.description, DESCRIPTION_CHARS),
        inputs: described.inputs.map((input) => {
          const out: NodeInputReport = {
            name: inline(input.name, 100),
            required: input.required,
            type: inline(input.type, 60),
          };
          const value = literalDefault(input.default);
          if (value !== undefined) out.default = value;
          if (input.min !== undefined) out.min = input.min;
          if (input.max !== undefined) out.max = input.max;
          if (input.step !== undefined) out.step = input.step;
          if (input.multiline === true) out.multiline = true;
          if (input.options !== undefined)
            out.options = input.options.map((option) => inline(option));
          if (input.optionCount !== undefined) out.option_count = input.optionCount;
          return out;
        }),
        outputs: described.outputs.map((output) => ({
          index: output.index,
          type: inline(output.type, 60),
          name: inline(output.name, 100),
        })),
      };
      return { outputs: [], report: { ...report } };
    },
  };

  const readiness: OperationSpec = {
    ...BASE,
    name: LOOKUP_OPERATIONS.readiness,
    label: LOOKUP_LABELS.readiness,
    description:
      "Check whether a workflow can run on a place: the node classes the place lacks, the model files a loader names " +
      "that the place does not have, the files it cannot check, the family of each base model and LoRA, and family " +
      "warnings (values that do not suit the base model's family). Use it before a run. Warnings never block a run: " +
      "tell the user and go on. " +
      READS_ONLY,
    params: { workflow: WORKFLOW_PARAM, target: LOOKUP_TARGET },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "checked a workflow's readiness",
    precondition(request, state) {
      const params = parseParams(workflowParams, request.params);
      const item = requireItem(sliceOf(state), params.workflow);
      placeOf(lookups, params.target, item.target, "nodeCatalog");
      return Promise.resolve();
    },
    async execute(context) {
      const params = parseParams(workflowParams, context.params);
      const { item, graph } = workflowOf(context.state, params.workflow);
      const place = placeOf(lookups, params.target, item.target, "nodeCatalog");
      const found: ReadinessReport = await lookups.readiness(place.entry, graph, context.signal);
      return { outputs: [], report: { target: place.target, ...found } };
    },
  };

  const modelFiles: OperationSpec = {
    ...BASE,
    name: LOOKUP_OPERATIONS.modelFiles,
    label: LOOKUP_LABELS.modelFiles,
    description:
      "List the model files a place to run has in one folder (checkpoints, loras, vae, diffusion_models, " +
      "text_encoders, controlnet, upscale_models, …). `query` keeps the files whose name contains it (any case). For " +
      "base models and LoRAs the answer also groups the listed files by family: the one the user set for the file, " +
      "else the one its name tells. Use it to find a file the server really has before you name one in a field or a " +
      "patch. " +
      READS_ONLY,
    params: {
      folder: { type: "string", required: true, description: "The model folder, such as `loras`." },
      target: LOOKUP_TARGET,
      query: { type: "string", description: "Text the file name must contain." },
      limit: {
        type: "integer",
        description: `How many files to answer, 1 to ${String(LOOKUP_LIMITS.modelFilesMax)}; default ${String(LOOKUP_LIMITS.modelFiles)}.`,
      },
    },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "listed model files",
    precondition(request) {
      const params = parseParams(filesParams, request.params);
      if (!MODEL_FOLDERS.includes(params.folder)) {
        throw new ProjectError(
          "invalid_params",
          `Unknown model folder '${inline(params.folder, 100)}'. The folders are: ${MODEL_FOLDERS.join(", ")}.`,
        );
      }
      placeOf(lookups, params.target, null, "listModelFiles");
      return Promise.resolve();
    },
    async execute(context) {
      const params = parseParams(filesParams, context.params);
      const place = placeOf(lookups, params.target, null, "listModelFiles");
      const all = await lookups.modelFiles(place.entry, params.folder, context.signal);
      const query = (params.query ?? "").trim().toLowerCase();
      const matching =
        query === "" ? all : all.filter((file) => file.toLowerCase().includes(query));
      const listed = matching.slice(0, params.limit ?? LOOKUP_LIMITS.modelFiles);
      const report: ModelFilesReport = {
        target: place.target,
        folder: params.folder,
        total: matching.length,
        files: listed.map((file) => inline(file)),
      };
      if (isFamilyModelFolder(params.folder)) {
        const byFamily = new Map<string, string[]>();
        const declaredOf = lookups.declaredReader(place.entry);
        const declared = await Promise.all(
          listed.map((file) =>
            declaredOf === null
              ? Promise.resolve(null)
              : within(
                  declaredOf(params.folder, file),
                  LOOKUP_LIMITS.familyWaitMs,
                  context.signal,
                ).catch((): string | null => null),
          ),
        );
        for (const [index, file] of listed.entries()) {
          const id = detectFamily({ file, declared: declared[index] ?? null }).familyId;
          if (id === null) continue;
          byFamily.set(id, [...(byFamily.get(id) ?? []), inline(file)]);
        }
        report.families = [...byFamily].map(([family, files]) => ({
          family,
          family_name: familyById(family)?.name ?? family,
          files,
        }));
      }
      return { outputs: [], report: { ...report } };
    },
  };

  const modelFamily: OperationSpec = {
    ...BASE,
    name: LOOKUP_OPERATIONS.modelFamily,
    label: LOOKUP_LABELS.modelFamily,
    description:
      "Tell the model family of each base model and LoRA a workflow loads, and what that family expects: size grid, " +
      "usual steps, CFG and sampler, whether a negative prompt is read, prompt style, the model-sampling and latent " +
      "nodes, and a LoRA's trigger words. A family is the one the user set, else from the file's metadata when " +
      "the place gives it, else from its name; a file nothing identifies is unknown. Use it before you write prompts " +
      "or change sampler values. " +
      READS_ONLY,
    params: { workflow: WORKFLOW_PARAM, target: LOOKUP_TARGET },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "told model families",
    precondition(request, state) {
      const params = parseParams(workflowParams, request.params);
      const item = requireItem(sliceOf(state), params.workflow);
      placeOf(lookups, params.target, item.target, null);
      return Promise.resolve();
    },
    async execute(context) {
      const params = parseParams(workflowParams, context.params);
      const { item, graph } = workflowOf(context.state, params.workflow);
      const place = placeOf(lookups, params.target, item.target, null);
      const findings = await lookups.families(place.entry, [graph], context.signal);
      const lines = familyContextLines(findings.itemsOf(graph));
      if (lines.length === 0) {
        lines.push(
          "This workflow loads no base model or LoRA, so there is no model family to tell.",
        );
      } else if (findings.metadata === "none") {
        lines.push(
          "(The place gives no model file metadata: every family above that the user did not set is told from the " +
            "file name.)",
        );
      } else if (findings.metadata === "some") {
        lines.push(
          "(The metadata of some files could not be read in time; those families are told from the file name.)",
        );
      }
      const report: ModelFamilyReport = { target: place.target, lines };
      return { outputs: [], report: { ...report } };
    },
  };

  const serverRuns: OperationSpec = {
    ...BASE,
    name: LOOKUP_OPERATIONS.serverRuns,
    label: LOOKUP_LABELS.serverRuns,
    description:
      "List the latest finished runs a place to run remembers (its own history, including runs started outside this " +
      "app): run ID, when it was queued, how many nodes, the node classes, and `imported`, the workflow of this " +
      "project made from the same graph, if any. Use it to find a run the user wants as a workflow, then propose " +
      "cs_workflow_import_run. " +
      READS_ONLY,
    params: {
      target: LOOKUP_TARGET,
      limit: {
        type: "integer",
        description: `How many runs, 1 to ${String(LOOKUP_LIMITS.serverRunsMax)}; default ${String(LOOKUP_LIMITS.serverRuns)}.`,
      },
    },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "listed server runs",
    precondition(request) {
      const params = parseParams(runsParams, request.params);
      placeOf(lookups, params.target, null, "listRuns");
      return Promise.resolve();
    },
    async execute(context) {
      const params = parseParams(runsParams, context.params);
      const place = placeOf(lookups, params.target, null, "listRuns");
      const runs = await lookups.runs(
        place.entry,
        params.limit ?? LOOKUP_LIMITS.serverRuns,
        context.signal,
      );
      const report: ServerRunsReport = {
        target: place.target,
        runs: serverRunItems(
          runs.slice(0, params.limit ?? LOOKUP_LIMITS.serverRuns),
          sliceOf(context.state),
        ),
      };
      return { outputs: [], report: { ...report } };
    },
  };

  const importRun: OperationSpec = {
    ...BASE,
    name: LOOKUP_OPERATIONS.importRun,
    label: LOOKUP_LABELS.importRun,
    description:
      "Propose making a workflow from a run a place to run remembers (a run ID from cs_workflow_server_runs). Your " +
      "call writes a proposal; the workflow is made only when the user accepts it. The new workflow is a template " +
      "with suggested fields and that place as its default. Check `imported` first: a run already made into a " +
      "workflow need not be imported again.",
    params: {
      run: {
        type: "string",
        required: true,
        description: "The run's ID, from cs_workflow_server_runs.",
      },
      target: {
        ...TARGET_SPEC,
        description: "The place whose run it is; without it, the only place.",
      },
      name: {
        type: "string",
        description: "The workflow's name; `Run <first 8 of the run ID>` if absent.",
      },
      description: { type: "string", description: "What the workflow is for." },
    },
    inputs: {},
    outputs: [],
    agent: "propose",
    summarize: (record: ProjectRecord) => {
      const report = record.report;
      const name = typeof report?.["name"] === "string" ? report["name"] : "";
      const nodes = typeof report?.["nodes"] === "number" ? report["nodes"] : 0;
      const fields = Array.isArray(report?.["fields"]) ? report["fields"].length : 0;
      return `imported workflow "${name}" from a server run (${String(nodes)} nodes, ${String(fields)} fields)`;
    },
    precondition(request) {
      const params = parseParams(importParams, request.params);
      if (params.name !== undefined) checkName(params.name);
      checkDescription(params.description);
      placeOf(lookups, params.target, null, "listRuns");
      return Promise.resolve();
    },
    // The proposal names the place it was made for, so that accepting it later reads the same server.
    proposed(params) {
      const parsed = parseParams(importParams, params);
      const place = placeOf(lookups, parsed.target, null, "listRuns");
      return { ...params, target: place.target };
    },
    async execute(context) {
      const params = parseParams(importParams, context.params);
      let place: { entry: GraphEntry; target: LookupTarget };
      try {
        place = placeOf(lookups, params.target, null, "listRuns");
      } catch (error) {
        if (!(error instanceof ProjectError)) throw error;
        throw new OperationFailure("no_place", error.message);
      }
      let runs: Awaited<ReturnType<Lookups["runs"]>>;
      try {
        runs = await lookups.runs(place.entry, LOOKUP_LIMITS.serverRunsMax, context.signal);
      } catch (error) {
        if (!(error instanceof LookupFailure)) throw error;
        throw new OperationFailure("lookup_failed", error.message);
      }
      const found = runs.find((run) => run.run === params.run);
      if (found === undefined) {
        throw new OperationFailure(
          "run_not_found",
          `The run ${inline(params.run, 80)} is no longer in the server's history; it keeps only its latest runs.`,
        );
      }
      const graph = importedGraph(found.graph);
      const bytes = canonicalGraph(graph);
      if (bytes.length > WORKFLOW_LIMITS.fileBytes) {
        throw new OperationFailure(
          "invalid_graph",
          "The run's graph is too large to keep as a workflow.",
        );
      }
      const name =
        params.name === undefined
          ? checkName(`Run ${Array.from(inline(params.run)).slice(0, 8).join("")}`)
          : checkName(params.name);
      const info = await deps.objectInfo(place.target, context.signal);
      // A stop during the wait makes `objectInfo` answer nothing; the call must end, not go on without a catalog.
      context.signal.throwIfAborted();
      const blob = context.importAsset(bytes, {
        mime: "application/json",
        name: `${name}.workflow.json`,
      });
      const report: ImportRunReport = {
        graph: blob,
        fields: suggestedFields(graph, info),
        nodes: Object.keys(graph).length,
        name,
        description: checkDescription(params.description),
        target: place.target,
        run: inline(params.run),
      };
      return { outputs: [], report: { ...report } };
    },
  };

  const serverSaved: OperationSpec = {
    ...BASE,
    name: LOOKUP_OPERATIONS.serverSaved,
    label: LOOKUP_LABELS.serverSaved,
    description:
      "List the workflows the user saved in the ComfyUI frontend on a place to run (its own library, latest change " +
      "first): path, when it changed, size. These are the editor's UI documents, not runs, and a workflow saved " +
      "there may never have been run. Use it to find one the user means, then propose cs_workflow_import_saved. " +
      READS_ONLY,
    params: {
      target: LOOKUP_TARGET,
      query: { type: "string", description: "Text the path must contain (any case)." },
      limit: {
        type: "integer",
        description: `How many workflows, 1 to ${String(LOOKUP_LIMITS.savedWorkflowsMax)}; default ${String(LOOKUP_LIMITS.savedWorkflows)}.`,
      },
    },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "listed saved server workflows",
    precondition(request) {
      const params = parseParams(savedParams, request.params);
      placeOf(lookups, params.target, null, "listSavedWorkflows");
      return Promise.resolve();
    },
    async execute(context) {
      const params = parseParams(savedParams, context.params);
      const place = placeOf(lookups, params.target, null, "listSavedWorkflows");
      const all = savedWorkflowItems(await lookups.savedWorkflows(place.entry, context.signal));
      const query = (params.query ?? "").trim().toLowerCase();
      const matching =
        query === "" ? all : all.filter((file) => file.path.toLowerCase().includes(query));
      const report: ServerSavedReport = {
        target: place.target,
        total: matching.length,
        workflows: matching.slice(0, params.limit ?? LOOKUP_LIMITS.savedWorkflows),
      };
      return { outputs: [], report: { ...report } };
    },
  };

  /**
   * Choose the place `workflow.import_saved` reads: one that reads saved workflows and has a node catalog (the
   * conversion needs it).
   */
  const savedPlaceOf = (target: LookupTarget | null | undefined) => {
    const place = placeOf(lookups, target, null, "readSavedWorkflow");
    if (place.entry.nodeCatalog === undefined) {
      throw new ProjectError("invalid_params", unsupportedText(place.target, "nodeCatalog"));
    }
    return place;
  };

  const importSaved: OperationSpec = {
    ...BASE,
    name: LOOKUP_OPERATIONS.importSaved,
    label: LOOKUP_LABELS.importSaved,
    description:
      "Propose making a workflow from one the user saved in the ComfyUI frontend on a place to run (a path from " +
      "cs_workflow_server_saved). Your call writes a proposal; the workflow is made only when the user accepts it. " +
      "The saved document is converted for that place's nodes, so a document that uses nodes the place lacks is " +
      "refused with the reason. The new workflow is a template with suggested fields and that place as its default.",
    params: {
      path: {
        type: "string",
        required: true,
        description: "The saved workflow's path, from cs_workflow_server_saved.",
      },
      target: {
        ...TARGET_SPEC,
        description: "The place it is saved on; without it, the only place.",
      },
      name: {
        type: "string",
        description: "The workflow's name; the file name without folders and `.json` if absent.",
      },
      description: { type: "string", description: "What the workflow is for." },
    },
    inputs: {},
    outputs: [],
    agent: "propose",
    summarize: (record: ProjectRecord) => {
      const report = record.report;
      const name = typeof report?.["name"] === "string" ? report["name"] : "";
      const nodes = typeof report?.["nodes"] === "number" ? report["nodes"] : 0;
      const fields = Array.isArray(report?.["fields"]) ? report["fields"].length : 0;
      return `imported workflow "${name}" from a saved server workflow (${String(nodes)} nodes, ${String(fields)} fields)`;
    },
    precondition(request) {
      const params = parseParams(importSavedParams, request.params);
      // Refused here, so that a proposal with a path no listing gives is not kept to fail when it is accepted.
      if (!isSavedWorkflowPath(params.path)) {
        throw new ProjectError(
          "invalid_params",
          "`path` is not a path of the server's saved workflows: take one from cs_workflow_server_saved.",
        );
      }
      if (params.name !== undefined) checkName(params.name);
      checkDescription(params.description);
      savedPlaceOf(params.target);
      return Promise.resolve();
    },
    // The proposal names the place it was made for, so that accepting it later reads the same server.
    proposed(params) {
      const parsed = parseParams(importSavedParams, params);
      const place = savedPlaceOf(parsed.target);
      return { ...params, target: place.target };
    },
    async execute(context) {
      const params = parseParams(importSavedParams, context.params);
      let place: { entry: GraphEntry; target: LookupTarget };
      try {
        place = savedPlaceOf(params.target);
      } catch (error) {
        if (!(error instanceof ProjectError)) throw error;
        throw new OperationFailure("no_place", error.message);
      }
      let document: unknown;
      try {
        document = await lookups.savedWorkflow(place.entry, params.path, context.signal);
      } catch (error) {
        if (!(error instanceof LookupFailure)) throw error;
        throw new OperationFailure("lookup_failed", error.message);
      }
      if (document === null || document === undefined) {
        throw new OperationFailure(
          "saved_not_found",
          `The saved workflow ${inline(params.path, 120)} is no longer on the server.`,
        );
      }
      let info: ObjectInfo;
      let raw: unknown = document;
      let notes: string[] = [];
      try {
        info = await lookups.nodeCatalog(place.entry, context.signal);
      } catch (error) {
        if (!(error instanceof LookupFailure)) throw error;
        throw new OperationFailure("lookup_failed", error.message);
      }
      if (isUiWorkflow(document)) {
        try {
          const converted = convertUiWorkflow(document, info);
          raw = converted.graph;
          notes = converted.notes.map((note) => inline(note, NOTE_CHARS));
        } catch (error) {
          if (!(error instanceof UiWorkflowError)) throw error;
          throw new OperationFailure("cannot_convert", inline(error.message, CONVERT_ERROR_CHARS));
        }
      }
      const graph = importedGraph(raw);
      const bytes = canonicalGraph(graph);
      if (bytes.length > WORKFLOW_LIMITS.fileBytes) {
        throw new OperationFailure(
          "invalid_graph",
          "The saved workflow's graph is too large to keep as a workflow.",
        );
      }
      const name =
        params.name === undefined ? defaultSavedName(params.path) : checkName(params.name);
      // A stop during the waits ends the call; it must not go on and make a workflow.
      context.signal.throwIfAborted();
      const blob = context.importAsset(bytes, {
        mime: "application/json",
        name: `${name}.workflow.json`,
      });
      const report: ImportSavedReport = {
        graph: blob,
        fields: suggestedFields(graph, info),
        nodes: Object.keys(graph).length,
        name,
        description: checkDescription(params.description),
        target: place.target,
        path: inline(params.path),
        notes,
      };
      return { outputs: [], report: { ...report } };
    },
  };

  return [
    nodeSearch,
    node,
    readiness,
    modelFiles,
    modelFamily,
    serverRuns,
    importRun,
    serverSaved,
    importSaved,
  ];
}

/**
 * @param path - a saved workflow's path.
 * @returns the file name without folders and without the `.json` suffix, as a workflow name; a fixed name when
 *   nothing usable is left.
 */
function defaultSavedName(path: string): string {
  const file = inline(path.split("/").at(-1) ?? "", 200).replace(/\.json$/i, "");
  try {
    return checkName(file);
  } catch (error) {
    if (!(error instanceof ProjectError)) throw error;
    return SAVED_FALLBACK_NAME;
  }
}

/**
 * @param graph - the graph of a server's run or a saved workflow.
 * @returns the graph, checked to be an API-format graph.
 * @throws OperationFailure `invalid_graph` when it is not one.
 */
function importedGraph(graph: unknown): ApiGraph {
  try {
    // Wrapped, so that a node whose ID is `prompt`, `nodes` or `links` is read as the node it is.
    return parseApiGraph({ prompt: graph });
  } catch (error) {
    throw new OperationFailure(
      "invalid_graph",
      `The graph cannot be kept as a workflow: ${inline(error instanceof Error ? error.message : String(error))}`,
    );
  }
}
