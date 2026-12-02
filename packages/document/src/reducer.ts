/**
 * The reducer of the document component: it turns the done records of the `doc.*` operations into the `doc` state
 * slice (a project's documents). The rules are in `docs/archive/PLAN_2-3g.md` ("데이터").
 *
 * The reducer is pure and never throws. The `report` of a record is outside data to it: a record whose report does not
 * parse is skipped. The operations resolve every name to an ID before they write the report, so the reducer never reads
 * a record's params. The texts are blobs in the asset store; the slice holds only their IDs. A version is kept only
 * when a change replaces a name or a text; the project's undo is separate (it brings an earlier slice back whole).
 * Changes of one document can overlap, and then each is computed against a state that lacks the other: the reducer,
 * not the report, says what a change replaced (`reduceChanged`).
 *
 * @module @cs/document/reducer
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import type {
  AssetId,
  ProjectRecord,
  ProjectState,
  Reducer,
  RecordId,
  RecordInputRef,
  ReferenceKindSpec,
} from "@cs/project/types";
import {
  DOC_COMPONENT,
  DOC_LIMITS,
  DOC_OPERATIONS,
  DOCUMENT_REFERENCE_KIND,
  type DocItem,
  type DocRevision,
  type DocSlice,
  type DocVersion,
} from "./types.ts";

/** The report of a rename of a link, and of `doc.delete`: the document and its name (for the summary line). */
export interface DocNamedReport {
  document: RecordId;
  name: string;
}

const versionSchema = zod.object({
  content: zod.string().min(1),
  name: zod.string(),
  chars: zod.number().int().nonnegative(),
  record: zod.string(),
  actor: zod.enum(["user", "agent"]),
  created_at: zod.string(),
});
const itemSchema = zod.object({
  kind: zod.enum(["markdown", "text", "link"]),
  name: zod.string(),
  content: zod.string().min(1).nullable(),
  chars: zod.number().int().nonnegative(),
  url: zod.string().nullable(),
});
const madeSchema = zod.object({ document: itemSchema });
const changedSchema = zod.object({
  document: zod.string(),
  name: zod.string(),
  content: zod.string().min(1),
  chars: zod.number().int().nonnegative(),
  replaced: versionSchema,
});
const namedSchema = zod.object({ document: zod.string(), name: zod.string() });
// A rename of a link carries nothing else: a report with a text is a change of a document, never a rename.
const renamedSchema = zod.strictObject({ document: zod.string(), name: zod.string() });

/** @returns the slice before any record. */
export function emptySlice(): DocSlice {
  return { items: {} };
}

/**
 * @param slice - the slice.
 * @param key - a document ID as text.
 * @returns the document, or undefined for none (an own key only).
 */
function find(slice: DocSlice, key: string): DocItem | undefined {
  return Object.hasOwn(slice.items, key) ? slice.items[brandString<RecordId>(key)] : undefined;
}

/**
 * Deterministic key for deduplicating `role: "source"` input references in order.
 * @param ref - a serialized input ref.
 * @returns canonical string key.
 */
function sourceRefKey(ref: RecordInputRef): string {
  if ("asset" in ref) return `asset:${ref.asset}`;
  if ("record" in ref) return `record:${ref.record}:${String(ref.output)}`;
  const fields: Record<string, string | number> = ref;
  const kind = Object.keys(fields).find((key) => key !== "version") ?? "";
  return `version:${kind}:${String(fields[kind])}:${String(fields["version"])}`;
}

/**
 * Extract distinct source references under `role: "source"` on a record in input order.
 * @param record - the record.
 * @returns unique source input refs (documents, assets, record outputs, or other versioned refs).
 */
function sourcesOf(record: ProjectRecord): RecordInputRef[] {
  const seen = new Set<string>();
  const refs: RecordInputRef[] = [];
  for (const input of record.inputs) {
    if (input.role !== "source") continue;
    const key = sourceRefKey(input.ref);
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(input.ref);
  }
  return refs;
}

/**
 * The revisions list of a document ID, seeded from its `items` entry when missing from `slice.revisions`.
 * @param slice - the doc slice.
 * @param item - the current item.
 * @returns existing revisions (not empty).
 */
function revisionsOf(slice: DocSlice, item: DocItem): DocRevision[] {
  const stored =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, item.id)
      ? slice.revisions[item.id]
      : undefined;
  return stored !== undefined && stored.length > 0
    ? stored
    : [{ record: item.id, content: item.content, sources: [] }];
}

/**
 * Read `state.components.proj.stale` safely even when reducer tests pass a minimal stand-in state.
 * @param state - a project state (or test stand-in).
 * @returns map of stale record ID → superseding record ID.
 */
function projStaleOf(state: ProjectState): Readonly<Record<string, RecordId>> {
  const components: unknown = Reflect.get(state, "components");
  if (typeof components !== "object" || components === null) return {};
  const proj: unknown = Reflect.get(components, "proj");
  if (typeof proj !== "object" || proj === null) return {};
  const stale: unknown = Reflect.get(proj, "stale");
  return typeof stale === "object" && stale !== null ? state.components.proj.stale : {};
}

/**
 * @param slice - the `doc` slice.
 * @param id - a document ID.
 * @returns the record ID that wrote the document's current body (or `id` when no revision table exists yet).
 */
export function latestBodyRecord(slice: DocSlice, id: RecordId): RecordId {
  const revs =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
      ? slice.revisions[id]
      : undefined;
  return revs?.at(-1)?.record ?? id;
}

/**
 * @param slice - the `doc` slice.
 * @param id - a document ID.
 * @returns current 1-based version number, or null when no live document has that ID.
 */
export function latestDocVersion(slice: DocSlice, id: string): number | null {
  if (!Object.hasOwn(slice.items, id)) return null;
  const revs =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
      ? slice.revisions[id]
      : undefined;
  return revs !== undefined && revs.length > 0 ? revs.length : 1;
}

/**
 * @param slice - the `doc` slice.
 * @param id - a document ID.
 * @returns the source references recorded on the latest body revision.
 */
export function latestDocSources(slice: DocSlice, id: RecordId): RecordInputRef[] {
  const revs =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
      ? slice.revisions[id]
      : undefined;
  return [...(revs?.at(-1)?.sources ?? [])];
}

/**
 * @param slice - the slice before.
 * @param record - a done `doc.create`, `doc.add_link` or `doc.import` record.
 * @returns the slice with the new document; its ID and times are the record's.
 */
function reduceMade(slice: DocSlice, record: ProjectRecord): DocSlice {
  const report = madeSchema.safeParse(record.report);
  if (!report.success) return slice;
  const given = report.data.document;
  // A link has no text and a document with a text has no address; a report that says otherwise is not ours.
  if ((given.kind === "link") !== (given.content === null)) return slice;
  if ((given.kind === "link") !== (given.url !== null)) return slice;
  const item: DocItem = {
    id: record.id,
    kind: given.kind,
    name: given.name,
    content: given.content === null ? null : brandString<AssetId>(given.content),
    chars: given.chars,
    url: given.url,
    versions: [],
    created_at: record.created_at,
    updated_at: record.created_at,
  };
  const revisions: Record<string, DocRevision[]> = {
    ...slice.revisions,
    [item.id]: [{ record: record.id, content: item.content, sources: sourcesOf(record) }],
  };
  return { items: { ...slice.items, [item.id]: item }, revisions };
}

/**
 * @param slice - the slice before.
 * @param record - a done `doc.update` or `doc.restore` record whose report holds a text.
 * @returns the slice with the document's new name and text, and what they replaced as the newest version.
 *
 * The reducer is the arbiter of what was replaced. An operation runs on the state at its record's parent, and a parent
 * that is still running is not in that state, so two overlapping changes of one document are both computed against
 * the same text. The report's `replaced` is therefore only the stamp of the change (record, actor, time); the version
 * pushed is the item as it is in the slice now, so a text never drops out of the versions. A report that changes only
 * the name (its text is the text it replaced) keeps the item's current text. A change that would leave the name and
 * the text as they are leaves the slice as it is.
 */
function reduceChanged(slice: DocSlice, record: ProjectRecord): DocSlice {
  const report = changedSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.document);
  if (item === undefined || item.kind === "link" || item.content === null) return slice;
  const { replaced } = report.data;
  const nameOnly = report.data.content === replaced.content;
  const content = nameOnly ? item.content : brandString<AssetId>(report.data.content);
  const chars = nameOnly ? item.chars : report.data.chars;
  if (report.data.name === item.name && content === item.content) return slice;
  const version: DocVersion = {
    content: item.content,
    name: item.name,
    chars: item.chars,
    record: brandString<RecordId>(replaced.record),
    actor: replaced.actor,
    created_at: replaced.created_at,
  };
  const next: DocItem = {
    ...item,
    name: report.data.name,
    content,
    chars,
    versions: [version, ...item.versions].slice(0, DOC_LIMITS.versions),
    updated_at: record.created_at,
  };
  const revisions =
    nameOnly && slice.revisions === undefined
      ? undefined
      : nameOnly
        ? slice.revisions
        : {
            ...slice.revisions,
            [item.id]: [
              ...revisionsOf(slice, item),
              { record: record.id, content, sources: sourcesOf(record) },
            ],
          };
  return {
    items: { ...slice.items, [item.id]: next },
    ...(revisions === undefined ? {} : { revisions }),
  };
}

/**
 * @param slice - the slice before.
 * @param record - a done `doc.update` record that renamed a link.
 * @returns the slice with the link's new name.
 */
function reduceRenamed(slice: DocSlice, record: ProjectRecord): DocSlice {
  const report = renamedSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.document);
  if (item === undefined || item.kind !== "link") return slice;
  return {
    items: {
      ...slice.items,
      [item.id]: { ...item, name: report.data.name, updated_at: record.created_at },
    },
    ...(slice.revisions === undefined ? {} : { revisions: slice.revisions }),
  };
}

/**
 * @param slice - the slice before.
 * @param record - a done `doc.delete` record.
 * @returns the slice without the document; its blobs and revision table stay so stale propagation still resolves deleted sources.
 */
function reduceDelete(slice: DocSlice, record: ProjectRecord): DocSlice {
  const report = namedSchema.safeParse(record.report);
  if (!report.success) return slice;
  const gone = find(slice, report.data.document);
  if (gone === undefined) return slice;
  const items = { ...slice.items };
  Reflect.deleteProperty(items, gone.id);
  const revisions = {
    ...slice.revisions,
    [gone.id]: revisionsOf(slice, gone),
  };
  return { items, revisions };
}

/**
 * @param slice - the slice before.
 * @param record - a record of the history.
 * @returns the slice after the record; the same slice for a record this component does not interpret.
 */
function reduceRecord(slice: DocSlice, record: ProjectRecord): DocSlice {
  if (record.status !== "done") return slice;
  switch (record.operation) {
    case DOC_OPERATIONS.create:
    case DOC_OPERATIONS.addLink:
    case DOC_OPERATIONS.import:
      return reduceMade(slice, record);
    case DOC_OPERATIONS.update: {
      const changed = reduceChanged(slice, record);
      return changed === slice ? reduceRenamed(slice, record) : changed;
    }
    case DOC_OPERATIONS.restore:
      return reduceChanged(slice, record);
    case DOC_OPERATIONS.delete:
      return reduceDelete(slice, record);
    default:
      return slice;
  }
}

/**
 * @param a - a text.
 * @param b - a text.
 * @returns the order of the two by code units.
 */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * @param slice - the slice.
 * @returns the documents, the most recently updated first, then by name and ID.
 */
export function newestFirst(slice: DocSlice): DocItem[] {
  return Object.values(slice.items).toSorted(
    (a, b) =>
      compareText(b.updated_at, a.updated_at) ||
      compareText(a.name, b.name) ||
      compareText(a.id, b.id),
  );
}

/** The reference kind `document`, resolved against the `doc` slice. */
export const documentReferenceKind: ReferenceKindSpec<"doc"> = {
  kind: DOCUMENT_REFERENCE_KIND,
  component: DOC_COMPONENT,
  assetsOf(slice, id, version) {
    if (slice === undefined || !Number.isInteger(version) || version < 1) return null;
    if (!Object.hasOwn(slice.items, id)) return null;
    const rev =
      slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
        ? slice.revisions[id]?.[version - 1]
        : version === 1
          ? { content: slice.items[id]?.content ?? null }
          : undefined;
    if (rev === undefined) return null;
    return rev.content === null ? [] : [rev.content];
  },
  createdBy(slice, id, version) {
    if (slice === undefined || !Number.isInteger(version) || version < 1) return null;
    const revs =
      slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
        ? slice.revisions[id]
        : undefined;
    const rev = revs?.[version - 1];
    if (rev !== undefined) return rev.record;
    return version === 1 && Object.hasOwn(slice.items, id) ? brandString<RecordId>(id) : null;
  },
  latest(slice, id) {
    return slice === undefined ? null : latestDocVersion(slice, id);
  },
};

/** The reducer of the `doc` slice. */
export const docReducer: Reducer<"doc"> = {
  initial: emptySlice,
  reduce: (slice, record) => reduceRecord(slice ?? emptySlice(), record),
  agentSummary(slice, _assets, state) {
    const current = slice ?? emptySlice();
    const items = newestFirst(current);
    if (items.length === 0) return {};
    const staleMap = projStaleOf(state);
    const staleInfo = (item: DocItem): { record: RecordId; by: RecordId } | null => {
      const rec = latestBodyRecord(current, item.id);
      const by = Object.hasOwn(staleMap, rec) ? staleMap[rec] : undefined;
      return by === undefined ? null : { record: rec, by };
    };
    const shown = items.slice(0, DOC_LIMITS.summaryItems);
    const more = items.length - shown.length;
    const staleCount = items.filter((item) => staleInfo(item) !== null).length;
    return {
      documents: shown.map((item) => {
        const stale = staleInfo(item);
        const mark =
          stale === null ? {} : { stale: true, stale_record: stale.record, stale_by: stale.by };
        return item.kind === "link"
          ? {
              id: item.id,
              name: item.name,
              kind: item.kind,
              url: item.url,
              updated_at: item.updated_at,
              ...mark,
            }
          : {
              id: item.id,
              name: item.name,
              kind: item.kind,
              chars: item.chars,
              updated_at: item.updated_at,
              ...mark,
            };
      }),
      ...(more > 0 ? { documents_more: more } : {}),
      ...(staleCount > 0 ? { stale_documents: staleCount } : {}),
    };
  },
  mentions(slice) {
    const assets = new Set<AssetId>();
    for (const item of Object.values(slice?.items ?? {})) {
      if (item.content !== null) assets.add(item.content);
      for (const version of item.versions) assets.add(version.content);
    }
    return [...assets];
  },
};
