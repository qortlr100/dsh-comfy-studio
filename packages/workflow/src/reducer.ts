/**
 * The reducer of the workflow component: it turns the done records of the workflow operations into the `workflow`
 * state slice (a project's workflows). The rules are in `docs/archive/PLAN_2-3c.md` ("상태 조각").
 *
 * The reducer is pure and never throws. The `params` and `report` of a record are outside data to it: a record whose
 * params or report do not parse is skipped. The graphs are blobs in the asset store; the slice holds only their IDs.
 *
 * @module @cs/workflow/reducer
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import type {
  AssetId,
  ProjectRecord,
  Reducer,
  RecordId,
  ReferenceKindSpec,
} from "@cs/project/types";
import { workflowParamSchema } from "@cs/comfy/workflow";
import { ellipsize, trimField } from "./files.ts";
import { LOOKUP_OPERATIONS } from "./lookup-wire.ts";
import {
  WORKFLOW_COMPONENT,
  WORKFLOW_LIMITS,
  WORKFLOW_OPERATIONS,
  WORKFLOW_REFERENCE_KIND,
  type WorkflowItem,
  type WorkflowRevision,
  type WorkflowSlice,
  type WorkflowTarget,
} from "./types.ts";

/** The most field IDs the agent summary lists for one workflow. */
const SUMMARY_FIELDS = 30;

const targetSchema = zod.object({ provider: zod.string(), target: zod.string() });
const fieldsSchema = zod.array(workflowParamSchema).max(WORKFLOW_LIMITS.fields);

const madeReportSchema = zod.object({
  graph: zod.string().min(1),
  fields: fieldsSchema,
  nodes: zod.number().int().nonnegative(),
  name: zod.string(),
  description: zod.string(),
  shared_id: zod.string().min(1).optional(),
  shared_rev: zod.number().int().positive().optional(),
});
const syncReportSchema = zod.object({
  workflow: zod.string(),
  graph: zod.string().min(1),
  fields: fieldsSchema,
  nodes: zod.number().int().nonnegative(),
  name: zod.string(),
  description: zod.string(),
  target: targetSchema.nullable(),
  shared_id: zod.string().min(1),
  shared_rev: zod.number().int().positive(),
});
const updateReportSchema = zod.object({ fields: fieldsSchema.optional() });

const createParamsSchema = zod.object({ target: targetSchema.nullish() });
const variantParamsSchema = zod.object({ workflow: zod.string() });
const copyParamsSchema = zod.object({ project: zod.string(), workflow: zod.string() });
const updateParamsSchema = zod.object({
  workflow: zod.string(),
  name: zod.string().optional(),
  description: zod.string().optional(),
  // Absent leaves the target; null clears it.
  target: targetSchema.nullable().optional(),
});
const deleteParamsSchema = zod.object({ workflow: zod.string() });
const importReportSchema = zod.object({ target: targetSchema });
const importSharedReportSchema = zod.object({ target: targetSchema.nullable() });

/** @returns the slice before any record. */
export function emptySlice(): WorkflowSlice {
  return { items: {} };
}

/**
 * @param slice - the slice.
 * @param key - a workflow ID as text.
 * @returns the workflow, or undefined for none (an own key only).
 */
function find(slice: WorkflowSlice, key: string): WorkflowItem | undefined {
  return Object.hasOwn(slice.items, key) ? slice.items[brandString<RecordId>(key)] : undefined;
}

function revisionsOf(slice: WorkflowSlice, item: WorkflowItem): WorkflowRevision[] {
  const stored =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, item.id)
      ? slice.revisions[item.id]
      : undefined;
  return stored !== undefined && stored.length > 0
    ? stored
    : [{ record: item.id, graph: item.graph }];
}

/**
 * @param slice - the workflow slice.
 * @param id - a workflow ID.
 * @returns the record that wrote the workflow's current state (or `id` when no sync revision exists).
 */
export function latestWorkflowRecord(slice: WorkflowSlice, id: RecordId): RecordId {
  const revs =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
      ? slice.revisions[id]
      : undefined;
  return revs?.at(-1)?.record ?? id;
}

/**
 * @param slice - the workflow slice.
 * @param id - a workflow ID.
 * @returns current 1-based version number, or null when no live workflow has that ID.
 */
export function latestWorkflowVersion(slice: WorkflowSlice, id: string): number | null {
  if (!Object.hasOwn(slice.items, id)) return null;
  const revs =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
      ? slice.revisions[id]
      : undefined;
  return revs !== undefined && revs.length > 0 ? revs.length : 1;
}

/**
 * Add the workflow a creating record made.
 * @param slice - the slice before.
 * @param record - a done `create`, `save_variant`, `copy`, `import_run`, `import_saved` or `import_shared` record.
 * @param parent - the workflow the new one is a variant of, when it is in the slice.
 * @param target - the default run target the new workflow gets.
 * @returns the slice after; the same slice when the report does not parse.
 */
function addItem(
  slice: WorkflowSlice,
  record: ProjectRecord,
  parent: WorkflowItem | null,
  target: WorkflowTarget | null,
): WorkflowSlice {
  const report = madeReportSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item: WorkflowItem = {
    id: record.id,
    name: report.data.name,
    description: report.data.description,
    graph: brandString<AssetId>(report.data.graph),
    fields: report.data.fields.map(trimField),
    parent: parent === null ? null : parent.id,
    target,
    nodes: report.data.nodes,
    created_at: record.created_at,
    updated_at: record.created_at,
    ...(report.data.shared_id === undefined ? {} : { shared_id: report.data.shared_id }),
    ...(report.data.shared_rev === undefined ? {} : { shared_rev: report.data.shared_rev }),
  };
  return {
    items: { ...slice.items, [record.id]: item },
    ...(slice.revisions === undefined ? {} : { revisions: slice.revisions }),
    ...(slice.deleted === undefined ? {} : { deleted: slice.deleted }),
  };
}

/**
 * @param slice - the slice before.
 * @param record - a done `workflow.sync_shared` record.
 * @returns the slice after, with updated workflow item and appended revision.
 */
function reduceSync(slice: WorkflowSlice, record: ProjectRecord): WorkflowSlice {
  const report = syncReportSchema.safeParse(record.report);
  if (!report.success) return slice;
  const prev = find(slice, report.data.workflow);
  if (prev === undefined) return slice;
  const graph = brandString<AssetId>(report.data.graph);
  const next: WorkflowItem = {
    id: prev.id,
    name: report.data.name,
    description: report.data.description,
    graph,
    fields: report.data.fields.map(trimField),
    parent: prev.parent,
    target: report.data.target,
    nodes: report.data.nodes,
    created_at: prev.created_at,
    updated_at: record.created_at,
    shared_id: report.data.shared_id,
    shared_rev: report.data.shared_rev,
  };
  const revisions: Record<string, WorkflowRevision[]> = {
    ...slice.revisions,
    [prev.id]: [...revisionsOf(slice, prev), { record: record.id, graph }],
  };
  return {
    items: { ...slice.items, [prev.id]: next },
    revisions,
    ...(slice.deleted === undefined ? {} : { deleted: slice.deleted }),
  };
}

/**
 * @param slice - the slice before.
 * @param record - a done `workflow.update` record.
 * @returns the slice after.
 */
function reduceUpdate(slice: WorkflowSlice, record: ProjectRecord): WorkflowSlice {
  const params = updateParamsSchema.safeParse(record.params);
  const report = updateReportSchema.safeParse(record.report ?? {});
  if (!params.success || !report.success) return slice;
  const item = find(slice, params.data.workflow);
  if (item === undefined) return slice;
  const next: WorkflowItem = { ...item, updated_at: record.created_at };
  if (params.data.name !== undefined) next.name = params.data.name.trim();
  if (params.data.description !== undefined) next.description = params.data.description.trim();
  if (report.data.fields !== undefined) next.fields = report.data.fields.map(trimField);
  if (params.data.target !== undefined) next.target = params.data.target;
  return {
    items: { ...slice.items, [item.id]: next },
    ...(slice.revisions === undefined ? {} : { revisions: slice.revisions }),
    ...(slice.deleted === undefined ? {} : { deleted: slice.deleted }),
  };
}

/**
 * @param slice - the slice before.
 * @param record - a done `workflow.delete` record.
 * @returns the slice without the workflow; its variants lose their parent.
 */
function reduceDelete(slice: WorkflowSlice, record: ProjectRecord): WorkflowSlice {
  const params = deleteParamsSchema.safeParse(record.params);
  if (!params.success) return slice;
  const gone = find(slice, params.data.workflow);
  if (gone === undefined) return slice;
  const items = { ...slice.items };
  Reflect.deleteProperty(items, gone.id);
  for (const item of Object.values(items)) {
    if (item.parent === gone.id) items[item.id] = { ...item, parent: null };
  }
  const deleted: Record<string, true> = { ...slice.deleted, [gone.id]: true };
  return {
    items,
    ...(slice.revisions === undefined ? {} : { revisions: slice.revisions }),
    deleted,
  };
}

/**
 * Apply one record to the slice.
 * @param slice - the slice before.
 * @param record - the record.
 * @returns the slice after.
 */
function reduceRecord(slice: WorkflowSlice, record: ProjectRecord): WorkflowSlice {
  if (record.status !== "done") return slice;
  switch (record.operation) {
    case WORKFLOW_OPERATIONS.create: {
      const params = createParamsSchema.safeParse(record.params);
      return params.success ? addItem(slice, record, null, params.data.target ?? null) : slice;
    }
    case WORKFLOW_OPERATIONS.saveVariant: {
      const params = variantParamsSchema.safeParse(record.params);
      if (!params.success) return slice;
      const parent = find(slice, params.data.workflow) ?? null;
      return addItem(slice, record, parent, parent === null ? null : parent.target);
    }
    case WORKFLOW_OPERATIONS.copy:
      return copyParamsSchema.safeParse(record.params).success
        ? addItem(slice, record, null, null)
        : slice;
    case LOOKUP_OPERATIONS.importRun:
    case LOOKUP_OPERATIONS.importSaved: {
      // The report names the place the run or saved workflow came from; it becomes the workflow's default place.
      const report = importReportSchema.safeParse(record.report);
      return report.success ? addItem(slice, record, null, report.data.target) : slice;
    }
    case WORKFLOW_OPERATIONS.importShared: {
      const report = importSharedReportSchema.safeParse(record.report);
      return report.success ? addItem(slice, record, null, report.data.target) : slice;
    }
    case WORKFLOW_OPERATIONS.syncShared:
      return reduceSync(slice, record);
    case WORKFLOW_OPERATIONS.update:
      return reduceUpdate(slice, record);
    case WORKFLOW_OPERATIONS.delete:
      return reduceDelete(slice, record);
    default:
      return slice;
  }
}

/** The reference kind `workflow`, resolved against the `workflow` slice (`<id>@<version>`). */
export const workflowReferenceKind: ReferenceKindSpec<"workflow"> = {
  kind: WORKFLOW_REFERENCE_KIND,
  component: WORKFLOW_COMPONENT,
  assetsOf(slice, id, version) {
    if (slice === undefined || !Number.isInteger(version) || version < 1) return null;
    const item = find(slice, id);
    if (item === undefined) return null;
    const rev =
      slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
        ? slice.revisions[id]?.[version - 1]
        : version === 1
          ? { graph: item.graph }
          : undefined;
    return rev === undefined ? null : [rev.graph];
  },
  createdBy(slice, id, version) {
    if (slice === undefined || !Number.isInteger(version) || version < 1) return null;
    const revs =
      slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
        ? slice.revisions[id]
        : undefined;
    const rev = revs?.[version - 1];
    if (rev !== undefined) return rev.record;
    const item = find(slice, id);
    if (item !== undefined) return version === 1 ? item.id : null;
    return version === 1 && slice.deleted !== undefined && Object.hasOwn(slice.deleted, id)
      ? brandString<RecordId>(id)
      : null;
  },
  latest(slice, id) {
    return slice === undefined ? null : latestWorkflowVersion(slice, id);
  },
};

/** The reducer of the `workflow` slice. */
export const workflowReducer: Reducer<"workflow"> = {
  initial: emptySlice,
  reduce: (slice, record) => reduceRecord(slice ?? emptySlice(), record),
  agentSummary(slice) {
    const items = Object.values(slice?.items ?? {}).toSorted(
      (a, b) =>
        (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    if (items.length === 0) return {};
    const shown = items.slice(0, WORKFLOW_LIMITS.summaryItems);
    const more = items.length - shown.length;
    return {
      workflows: shown.map((item) => ({
        id: item.id,
        name: item.name,
        description: ellipsize(item.description, WORKFLOW_LIMITS.summaryDescriptionChars),
        fields: item.fields.slice(0, SUMMARY_FIELDS).map((field) => field.id),
        ...(item.fields.length > SUMMARY_FIELDS
          ? { fields_more: item.fields.length - SUMMARY_FIELDS }
          : {}),
        ...(item.shared_id === undefined ? {} : { shared_id: item.shared_id }),
        ...(item.shared_rev === undefined ? {} : { shared_rev: item.shared_rev }),
      })),
      ...(more > 0 ? { workflows_more: more } : {}),
    };
  },
};
