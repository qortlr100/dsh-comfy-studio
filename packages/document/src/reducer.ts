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
import type { AssetId, ProjectRecord, Reducer, RecordId } from "@cs/project/types";
import {
  DOC_LIMITS,
  DOC_OPERATIONS,
  type DocItem,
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
  return { items: { ...slice.items, [item.id]: item } };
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
  return { items: { ...slice.items, [item.id]: next } };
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
  };
}

/**
 * @param slice - the slice before.
 * @param record - a done `doc.delete` record.
 * @returns the slice without the document; its blobs stay in the store.
 */
function reduceDelete(slice: DocSlice, record: ProjectRecord): DocSlice {
  const report = namedSchema.safeParse(record.report);
  if (!report.success) return slice;
  const gone = find(slice, report.data.document);
  if (gone === undefined) return slice;
  const items = { ...slice.items };
  Reflect.deleteProperty(items, gone.id);
  return { items };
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

/** The reducer of the `doc` slice. */
export const docReducer: Reducer<"doc"> = {
  initial: emptySlice,
  reduce: (slice, record) => reduceRecord(slice ?? emptySlice(), record),
  agentSummary(slice) {
    const items = newestFirst(slice ?? emptySlice());
    if (items.length === 0) return {};
    const shown = items.slice(0, DOC_LIMITS.summaryItems);
    const more = items.length - shown.length;
    return {
      documents: shown.map((item) =>
        item.kind === "link"
          ? {
              id: item.id,
              name: item.name,
              kind: item.kind,
              url: item.url,
              updated_at: item.updated_at,
            }
          : {
              id: item.id,
              name: item.name,
              kind: item.kind,
              chars: item.chars,
              updated_at: item.updated_at,
            },
      ),
      ...(more > 0 ? { documents_more: more } : {}),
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
