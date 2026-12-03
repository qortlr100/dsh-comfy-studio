// This view's reading of the project state: pure functions from the wire state to the shapes of
// contract.ts. A batch is a `gen.run` record; its `report` (GenRunReport) holds the runs. No
// React, no fetch, no store: the list is derived from the feed on every render.
// Spec: docs/archive/PLAN_3-3.md "생성 — @cs/ui-generation".

import type { WireCatalogEntry, WireState } from "@cs/api/wire";
import { kindOfMime } from "@cs/asset/types";
import type { AssetReview } from "@cs/asset/types";
import type {} from "@cs/character/types";
import type {} from "@cs/document/types";
import type {} from "@cs/location/types";
import type {} from "@cs/style/types";
import type { FieldValue } from "@cs/generation/types";
import { IMAGE_OPERATIONS } from "@cs/image/types";
import { SPEECH_OPERATIONS } from "@cs/speech/types";
import type { ProjectRecord, RecordProgress } from "@cs/project/types";
import type { WorkflowItem, WorkflowTarget } from "@cs/workflow/types";
import type {
  Batch,
  BatchFilter,
  BatchKind,
  BatchMedia,
  BatchOutput,
  BatchRun,
  BatchStatus,
  ProgressLine,
  RerunBlock,
  RerunCall,
} from "./contract.ts";

/** The operation whose records are workflow batches. */
export const GEN_RUN = "gen.run";

/** The operations whose records are batches, and the kind of batch each makes. */
const BATCH_KIND_OF: Readonly<Record<string, BatchKind>> = {
  [GEN_RUN]: "workflow",
  [SPEECH_OPERATIONS.synthesize]: "speech",
  [IMAGE_OPERATIONS.generate]: "image",
};

/**
 * The longest string of a record's params that a state reply carries whole (`WIRE_PARAM_CHARS` of
 * `@cs/api/wire`, which a browser half may import as a type only). A longer one comes cut to this
 * many characters and an ellipsis.
 */
const WIRE_PARAM_CHARS = 4000;

/** The field types that name a file (`MEDIA_PARAM_TYPES` of `@cs/comfy/workflow`, a host-side module). */
const MEDIA_TYPES: readonly string[] = ["image", "audio", "video"];

/** The params of `gen.run` that run it again; `ops` is the one-off graph patch. */
const RERUN_PARAMS = [
  "workflow",
  "values",
  "ops",
  "media_fields",
  "characters",
  "locations",
  "styles",
  "source_docs",
  "target",
  "count",
  "label",
];

/**
 * @param value - any value.
 * @returns whether it is a non-null object that is not an array.
 */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param value - a JSON value.
 * @returns the field values it holds: the entries whose value is a string, number or boolean.
 */
function fieldValues(value: unknown): Record<string, FieldValue> {
  const found: Record<string, FieldValue> = {};
  if (!isObject(value)) return found;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
      found[key] = item;
    }
  }
  return found;
}

/**
 * @param value - a JSON value.
 * @returns it as a catalog key when it is `{provider, target}` of two strings, else null.
 */
function targetOf(value: unknown): WorkflowTarget | null {
  if (!isObject(value)) return null;
  const { provider, target } = value;
  return typeof provider === "string" && typeof target === "string" ? { provider, target } : null;
}

/**
 * @param value - a value of a record's params.
 * @returns whether a string at or below it came cut by the state reply: the reply cuts a string
 *   longer than the limit to the limit (or one less) and an ellipsis, so it is one of those lengths.
 */
export function hasCutString(value: unknown): boolean {
  if (typeof value === "string") {
    return (
      value.length > WIRE_PARAM_CHARS || (value.length === WIRE_PARAM_CHARS && value.endsWith("…"))
    );
  }
  if (Array.isArray(value)) return value.some(hasCutString);
  if (isObject(value)) return Object.values(value).some(hasCutString);
  return false;
}

/**
 * @param params - a record's params.
 * @returns the batch's own name: the `label` param when it is a non-empty string, else null.
 */
function labelOf(params: Readonly<Record<string, unknown>>): string | null {
  const label = params["label"];
  return typeof label === "string" && label.trim() !== "" ? label.trim() : null;
}

/** The parts of a report this view reads. */
interface ReadReport {
  workflowName: string | null;
  target: WorkflowTarget | null;
  values: Record<string, FieldValue> | null;
  runs: { seeds: Record<string, number>; outputs: string[]; error: BatchRun["error"] }[];
  stopped: boolean;
  warnings: string[];
}

/**
 * @param report - a record's report; absent while the batch has not finished.
 * @returns what the view reads of it; null when the record has no usable report.
 */
function readReport(report: Readonly<Record<string, unknown>> | undefined): ReadReport | null {
  if (report === undefined || !Array.isArray(report["runs"])) return null;
  const runs: ReadReport["runs"] = [];
  for (const item of report["runs"]) {
    if (!isObject(item)) continue;
    const seeds: Record<string, number> = {};
    if (isObject(item["seeds"])) {
      for (const [key, seed] of Object.entries(item["seeds"])) {
        if (typeof seed === "number") seeds[key] = seed;
      }
    }
    const outputs = Array.isArray(item["outputs"])
      ? item["outputs"].filter((id): id is string => typeof id === "string")
      : [];
    const failure = item["error"];
    const error =
      isObject(failure) && typeof failure["message"] === "string"
        ? {
            code: typeof failure["code"] === "string" ? failure["code"] : "run_failed",
            message: failure["message"],
          }
        : null;
    runs.push({ seeds, outputs, error });
  }
  const name = report["workflow_name"];
  return {
    workflowName: typeof name === "string" ? name : null,
    target: targetOf(report["target"]),
    values: isObject(report["values"]) ? fieldValues(report["values"]) : null,
    runs,
    stopped: report["stopped"] === true,
    // New in 4-4 and optional: an older report has none.
    warnings: Array.isArray(report["warnings"])
      ? report["warnings"].filter(
          (line): line is string => typeof line === "string" && line.trim() !== "",
        )
      : [],
  };
}

/**
 * @param record - a `gen.run` record.
 * @param stopped - whether the report says a stop ended the batch.
 * @returns the status the screen names.
 */
function statusOf(record: ProjectRecord, stopped: boolean): BatchStatus {
  if (record.status === "cancelled") return "stopped";
  if (record.status === "done" && stopped) return "stopped";
  return record.status;
}

/**
 * Read a version reference from a serialized record input ref when it is neither an asset nor a record output.
 * @param ref - a serialized input ref.
 * @returns kind, id, and version, or null.
 */
function versionRefOf(
  ref: ProjectRecord["inputs"][number]["ref"],
): { kind: string; id: string; version: number } | null {
  if ("asset" in ref || "record" in ref) return null;
  const fields: Record<string, string | number> = ref;
  const kind = Object.keys(fields).find((key) => key !== "version");
  return kind === undefined
    ? null
    : { kind, id: String(fields[kind]), version: Number(fields["version"]) };
}

/**
 * @param entries - recorded version ref entries with IDs.
 * @param exclude - entity IDs already matched by ID or current name.
 * @returns distinct remaining entity IDs in order.
 */
function distinctIds(entries: readonly { id: string }[], exclude: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const seen = new Set(exclude);
  for (const entry of entries) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry.id);
  }
  return out;
}

/**
 * Reconstruct name-based `characters` or `source_docs` parameters using the entity IDs recorded on the batch so
 * reruns track the original entities across renames instead of re-resolving stale names.
 * @param raw - raw `characters` or `source_docs` param from `record.params`.
 * @param record - the `gen.run` record whose `inputs` hold derived and explicit version refs.
 * @param kind - version ref kind (`"character"` or `"document"`).
 * @param workflowId - workflow param ID whose `{ workflow, version: 1 }` input separates explicit from derived refs.
 * @param items - current slice items keyed by entity ID.
 * @returns rewritten param value (when `raw` is an array) and entity IDs derived from it.
 */
function resolveParamEntities(
  raw: unknown,
  record: ProjectRecord,
  kind: "character" | "document" | "location" | "style",
  workflowId: string | null,
  items: Readonly<Record<string, { id: string; name: string }>> | undefined,
): { param: unknown; ids: Set<string> } {
  const ids = new Set<string>();
  if (!Array.isArray(raw)) return { param: raw, ids };

  const recorded: { id: string; index: number }[] = [];
  let workflowIndex = -1;
  for (const [index, input] of record.inputs.entries()) {
    const version = versionRefOf(input.ref);
    if (version === null) continue;
    if (
      workflowIndex === -1 &&
      version.kind === "workflow" &&
      workflowId !== null &&
      version.id === workflowId
    ) {
      workflowIndex = index;
    } else if (version.kind === kind) {
      recorded.push({ id: version.id, index });
    }
  }

  const recordedIds = new Set(recorded.map((entry) => entry.id));
  const currentEntries = items === undefined ? [] : Object.entries(items);
  const resolved: (string | undefined)[] = Array.from({ length: raw.length }, () => undefined);
  const unresolved: number[] = [];
  const used = new Set<string>();

  for (const [index, entry] of raw.entries()) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (trimmed === "") continue;
    if (recordedIds.has(trimmed)) {
      resolved[index] = trimmed;
      used.add(trimmed);
      continue;
    }
    const key = trimmed.toLowerCase();
    const byName = currentEntries.filter(
      ([id, item]) => recordedIds.has(id) && item.name.trim().toLowerCase() === key,
    );
    if (byName.length === 1 && byName[0] !== undefined) {
      const id = byName[0][1].id;
      resolved[index] = id;
      used.add(id);
      continue;
    }
    unresolved.push(index);
  }

  if (unresolved.length > 0) {
    // Derived refs are appended after explicit inputs and `workflow@1`; prefer unmatched refs after `workflow@1`.
    const afterWorkflow = distinctIds(
      recorded.filter((entry) => entry.index > workflowIndex),
      used,
    );
    const pool =
      afterWorkflow.length >= unresolved.length ? afterWorkflow : distinctIds(recorded, used);
    if (pool.length >= unresolved.length) {
      const assigned = pool.slice(pool.length - unresolved.length);
      for (const [offset, paramIndex] of unresolved.entries()) {
        const candidate = assigned[offset];
        if (candidate !== undefined) resolved[paramIndex] = candidate;
      }
    }
  }

  const next = raw.map((entry, index) => {
    const id = resolved[index];
    if (id !== undefined) {
      ids.add(id);
      return id;
    }
    if (typeof entry === "string" && entry.trim() !== "") {
      ids.add(entry.trim());
    }
    return entry;
  });
  return { param: next, ids };
}

/**
 * What it takes to run a record again, rebuilt from the state's copy of it.
 * @param record - a `gen.run` record.
 * @param target - the entry the batch ran on (the request's, else the report's); null when unknown.
 * @param source - lookups from the project's state for resolving param-derived entity IDs.
 * @returns the call, or why it cannot be rebuilt.
 */
function rerunOf(
  record: ProjectRecord,
  target: WorkflowTarget | null,
  source: OutputSource,
): { call: RerunCall | null; block: "cut" | "media" | "untargeted" | null } {
  const params: Record<string, unknown> = {};
  for (const key of RERUN_PARAMS) {
    if (key in record.params) params[key] = record.params[key];
  }
  if (hasCutString(params)) return { call: null, block: "cut" };
  // The rerun names the entry the batch ran on, so a later change of the workflow's default
  // (or of the only entry) cannot move it.
  if (target === null) return { call: null, block: "untargeted" };
  params["target"] = { provider: target.provider, target: target.target };
  const workflowId = typeof params["workflow"] === "string" ? params["workflow"] : null;
  const resolvedByKind = new Map<string, Set<string>>();
  for (const [paramKey, kind, items] of [
    ["characters", "character", source.characters],
    ["locations", "location", source.locations],
    ["styles", "style", source.styles],
    ["source_docs", "document", source.documents],
  ] as const) {
    const resolved = resolveParamEntities(params[paramKey], record, kind, workflowId, items);
    if (paramKey in params) params[paramKey] = resolved.param;
    resolvedByKind.set(kind, resolved.ids);
  }
  const inputs: { role: string; ref: string }[] = [];
  const seenVersionRefs = new Set<string>();
  for (const input of record.inputs) {
    const version = versionRefOf(input.ref);
    if (version !== null) {
      // Param-derived workflow, character, location, style, and source document refs re-resolve on rerun; explicit refs remain pinned.
      if (
        (version.kind === "workflow" && workflowId !== null && version.id === workflowId) ||
        resolvedByKind.get(version.kind)?.has(version.id) === true
      ) {
        continue;
      }
      const ref = `${version.id}@${String(version.version)}`;
      const key = `${input.role}:${ref}`;
      if (seenVersionRefs.has(key)) continue;
      seenVersionRefs.add(key);
      inputs.push({ role: input.role, ref });
      continue;
    }
    if (input.resolved_asset === null) return { call: null, block: "media" };
    inputs.push({ role: input.role, ref: input.resolved_asset });
  }
  return { call: { params, inputs }, block: null };
}

/** The files and review states a batch's outputs are joined with. */
interface OutputSource {
  files: Map<string, WireState["assets"][number]>;
  reviews: Map<string, AssetReview>;
  /** The names of the project's workflows, by id. */
  workflowNames: Map<string, string>;
  /** The project's characters by id, when `@cs/character` is loaded. */
  characters: Readonly<Record<string, { id: string; name: string }>> | undefined;
  /** The project's locations by id, when `@cs/location` is loaded. */
  locations: Readonly<Record<string, { id: string; name: string }>> | undefined;
  /** The project's styles by id, when `@cs/style` is loaded. */
  styles: Readonly<Record<string, { id: string; name: string }>> | undefined;
  /** The project's documents by id, when `@cs/document` is loaded. */
  documents: Readonly<Record<string, { id: string; name: string }>> | undefined;
}

/**
 * @param state - the project state.
 * @returns the lookups that join an asset id with its file and its review state.
 */
function sourceOf(state: WireState): OutputSource {
  const files = new Map(state.assets.map((file) => [String(file.id), file]));
  const reviews = new Map<string, AssetReview>();
  for (const [id, item] of Object.entries(state.components.asset?.items ?? {})) {
    reviews.set(id, item.review);
  }
  const workflowNames = new Map(
    Object.entries(state.components.workflow?.items ?? {}).map(([id, item]) => [id, item.name]),
  );
  return {
    files,
    reviews,
    workflowNames,
    characters: state.components.char?.items,
    locations: state.components.loc?.items,
    styles: state.components.style?.items,
    documents: state.components.doc?.items,
  };
}

/**
 * @param id - an asset id.
 * @param source - the lookups.
 * @returns the output the id stands for; a placeholder named by the id when the state lists no file.
 */
function outputOf(id: string, source: OutputSource): BatchOutput {
  const file = source.files.get(id);
  const review = source.reviews.get(id) ?? null;
  if (file === undefined) {
    return {
      id,
      name: id.slice(0, 8),
      mime: "",
      kind: "file",
      url: "",
      thumbUrl: null,
      durationSec: null,
      review,
    };
  }
  return {
    id,
    name: file.name,
    mime: file.mime,
    kind: kindOfMime(file.mime),
    url: file.url,
    thumbUrl: file.thumb_url ?? null,
    durationSec: file.duration_sec ?? null,
    review,
  };
}

/**
 * Read one `gen.run` record as a batch.
 * @param record - the record.
 * @param source - the lookups for the outputs.
 * @returns the batch.
 */
function workflowBatchOf(record: ProjectRecord, source: OutputSource): Batch {
  const report = readReport(record.report);
  const params = record.params;
  const workflow = typeof params["workflow"] === "string" ? params["workflow"] : "";
  const count = typeof params["count"] === "number" ? params["count"] : 1;
  const runs: BatchRun[] = (report?.runs ?? []).map((run, at) => ({
    index: at + 1,
    seeds: run.seeds,
    outputs: run.outputs.map((id) => outputOf(id, source)),
    error: run.error,
  }));
  const fields = Array.isArray(params["media_fields"]) ? params["media_fields"] : [];
  const media: BatchMedia[] = record.inputs
    .filter((input) => input.role === "media")
    .map((input, at) => {
      const field = fields[at];
      const asset = input.resolved_asset === null ? null : String(input.resolved_asset);
      return {
        field: typeof field === "string" ? field : null,
        asset: asset ?? "",
        output: asset === null ? null : outputOf(asset, source),
      };
    });
  const target = targetOf(params["target"]) ?? report?.target ?? null;
  const rerun = rerunOf(record, target, source);
  return {
    id: record.id,
    kind: "workflow",
    text: null,
    label: labelOf(params),
    workflow,
    // The report names the workflow as it was when the batch ran; before it exists the project's
    // workflow does, and a workflow that is gone leaves its id.
    workflowName:
      report?.workflowName ??
      source.workflowNames.get(workflow) ??
      (workflow === "" ? null : workflow.slice(0, 8)),
    target,
    status: statusOf(record, report?.stopped === true),
    count,
    createdAt: record.created_at,
    actor: record.actor,
    errorMessage: record.error?.message ?? null,
    stopped: report?.stopped === true,
    warnings: report?.warnings ?? [],
    runs,
    outputs: runs.flatMap((run) => run.outputs),
    values: report?.values ?? fieldValues(params["values"]),
    requested: Object.keys(fieldValues(params["values"])),
    media,
    rerun: rerun.call,
    rerunBlock: rerun.block,
  };
}

/** The value keys a speech batch shows, in order: the param (and the report key when it differs). */
const SPEECH_VALUES: readonly { key: string; param: string; report: string }[] = [
  { key: "text", param: "text", report: "" },
  { key: "voice", param: "voice", report: "voice" },
  { key: "speed", param: "speed", report: "speed" },
  { key: "format", param: "format", report: "format" },
];

/** The value keys an image batch shows, in order. */
const IMAGE_VALUES: readonly { key: string; param: string; report: string }[] = [
  { key: "prompt", param: "prompt", report: "" },
  { key: "model", param: "model", report: "model" },
  { key: "size", param: "size", report: "size" },
  { key: "quality", param: "quality", report: "quality" },
  { key: "background", param: "background", report: "background" },
  { key: "format", param: "output_format", report: "format" },
  { key: "count", param: "count", report: "count" },
];

/**
 * Read one `speech.synthesize` or `image.generate` record as a batch: its outputs are the record's own, and the
 * values it ran with are the report's, else the request's.
 * @param record - the record.
 * @param kind - `speech` or `image`.
 * @param source - the lookups for the outputs.
 * @returns the batch.
 */
function mediaBatchOf(
  record: ProjectRecord,
  kind: "speech" | "image",
  source: OutputSource,
): Batch {
  const params = record.params;
  const report: Record<string, unknown> = record.report ?? {};
  const columns = kind === "speech" ? SPEECH_VALUES : IMAGE_VALUES;
  const values: Record<string, FieldValue> = {};
  for (const column of columns) {
    const fromReport = column.report === "" ? undefined : report[column.report];
    const value = fromReport ?? params[column.param];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      values[column.key] = value;
    }
  }
  const textParam = params[kind === "speech" ? "text" : "prompt"];
  const outputs = record.outputs.map((id) => outputOf(String(id), source));
  const runs: BatchRun[] =
    outputs.length > 0 ? [{ index: 1, seeds: {}, outputs, error: null }] : [];
  const media: BatchMedia[] = record.inputs
    .filter((input) => input.role === "images" || input.role === "mask")
    .map((input) => {
      const asset = input.resolved_asset === null ? null : String(input.resolved_asset);
      return {
        field: input.role,
        asset: asset ?? "",
        output: asset === null ? null : outputOf(asset, source),
      };
    });
  const count = kind === "image" && typeof params["count"] === "number" ? params["count"] : 1;
  return {
    id: record.id,
    kind,
    text: typeof textParam === "string" ? textParam : null,
    label: labelOf(params),
    workflow: "",
    workflowName: null,
    target: targetOf(params["target"]) ?? targetOf(report["target"]),
    status: statusOf(record, false),
    count,
    createdAt: record.created_at,
    actor: record.actor,
    errorMessage: record.error?.message ?? null,
    stopped: false,
    warnings: [],
    runs,
    outputs,
    values,
    requested: [],
    media,
    rerun: null,
    rerunBlock: null,
  };
}

/**
 * Read one batch record.
 * @param record - a record of one of the batch operations.
 * @param kind - the kind of batch its operation makes.
 * @param source - the lookups for the outputs.
 * @returns the batch.
 */
function batchOf(record: ProjectRecord, kind: BatchKind, source: OutputSource): Batch {
  return kind === "workflow" ? workflowBatchOf(record, source) : mediaBatchOf(record, kind, source);
}

/**
 * @param a - an ISO time.
 * @param b - an ISO time.
 * @returns the comparison for a descending sort.
 */
function newestFirst(a: Batch, b: Batch): number {
  return a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id < a.id ? -1 : 1;
}

/**
 * Read the batches of a project: the `gen.run`, `speech.synthesize` and `image.generate` records.
 * @param state - the project state; null before the first read.
 * @returns the batches, newest first.
 */
export function batchesOf(state: WireState | null): Batch[] {
  if (state === null) return [];
  const source = sourceOf(state);
  const batches: Batch[] = [];
  for (const record of state.components.proj.records) {
    const kind = record.operation === null ? undefined : BATCH_KIND_OF[record.operation];
    if (kind !== undefined) batches.push(batchOf(record, kind, source));
  }
  return batches.toSorted(newestFirst);
}

/**
 * @param batch - a batch.
 * @returns whether it has not finished.
 */
export function isUnfinished(batch: Batch): boolean {
  return batch.status === "pending" || batch.status === "running";
}

/**
 * @param progress - what an unfinished batch last reported; undefined when it has reported none.
 * @returns what to draw of it; null when there is nothing to show beyond the status (no label, no step, and no run
 *   number of a batch of several).
 */
export function progressLineOf(progress: RecordProgress | undefined): ProgressLine | null {
  if (progress === undefined) return null;
  const step =
    progress.step === null
      ? null
      : {
          value: progress.step.value,
          max: progress.step.max,
          fraction:
            progress.step.max > 0
              ? Math.min(1, Math.max(0, progress.step.value / progress.step.max))
              : null,
        };
  const part = progress.part !== null && progress.part.count > 1 ? progress.part : null;
  if (progress.label === null && step === null && part === null) return null;
  return { label: progress.label, step, part: part === null ? null : { ...part } };
}

/**
 * @param batch - a batch.
 * @returns the outputs that wait for the user's decision.
 */
export function waitingOutputs(batch: Batch): BatchOutput[] {
  return batch.outputs.filter((output) => output.review === "pending");
}

/**
 * Keep the batches a filter shows.
 * @param batches - every batch, newest first.
 * @param filter - what to show.
 * @returns the kept batches in the same order.
 */
export function filterBatches(batches: readonly Batch[], filter: BatchFilter): Batch[] {
  if (filter === "all") return [...batches];
  if (filter === "active") return batches.filter(isUnfinished);
  if (filter === "failed") return batches.filter((batch) => batch.status === "failed");
  return batches.filter((batch) => waitingOutputs(batch).length > 0);
}

/**
 * @param state - the project state; null before the first read.
 * @returns the workflows of the project, by id.
 */
export function workflowsOf(state: WireState | null): Record<string, WorkflowItem> {
  return state?.components.workflow?.items ?? {};
}

/**
 * Why a batch cannot be run again now.
 * @param batch - the batch.
 * @param workflows - the project's workflows, by id.
 * @param catalog - the generation catalog; null before the first read (nothing is refused then).
 * @returns the reason, or null when it can be run again.
 */
export function rerunBlockOf(
  batch: Batch,
  workflows: Readonly<Record<string, WorkflowItem>>,
  catalog: readonly WireCatalogEntry[] | null,
): RerunBlock | null {
  // Only a workflow batch runs again.
  if (batch.kind !== "workflow") return null;
  if (batch.rerunBlock !== null) return batch.rerunBlock;
  const workflow = workflows[batch.workflow];
  if (workflow === undefined) return "workflow";
  // `gen.run` fills a field the request left out from the workflow's current default. When the
  // workflow changed after the batch was requested (a created time, on purpose: an edit made while
  // the batch waited counts), the default it used is not known. A seed left out is a new random
  // seed per run, and a media field is covered by the media inputs.
  const left = workflow.fields.some(
    (field) =>
      field.type !== "seed" &&
      !MEDIA_TYPES.includes(field.type) &&
      !batch.requested.includes(field.id),
  );
  if (left && workflow.updated_at > batch.createdAt) return "defaults";
  if (catalog === null) return null;
  const graphs = catalog.filter((entry) => entry.primitive === "graph");
  // The call names `batch.target`, so this checks the same key.
  const { target } = batch;
  if (target === null) return "untargeted";
  const found = graphs.some(
    (entry) => entry.provider === target.provider && entry.target === target.target,
  );
  return found ? null : "target";
}
