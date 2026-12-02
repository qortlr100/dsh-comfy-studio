// Pure functions of the history view: the query the store sends, the merging of pages, and the
// rows and details the components draw. Nothing here touches the network or React.
// Spec: docs/archive/PLAN_3-6.md "기록 — `@cs/ui-history`".

import type { WireAsset, WireState } from "@cs/api/wire";
import { kindOfMime } from "@cs/asset/types";
import type { HistoryEntry, ProjectRecord, RecordInputRef } from "@cs/project/types";
import type {
  HistoryDetail,
  HistoryFilter,
  HistoryListState,
  HistoryPair,
  HistoryRow,
  HistoryThumb,
  MoveDistance,
} from "./contract.ts";
import { isAssetInLibrary, rowJumpOf } from "./jump.ts";

/** How many records one page holds; the route's own default. */
export const PAGE_SIZE = 50;

/** The most thumbnails a row shows; the rest are counted. */
export const MAX_THUMBS = 4;

/** The longest value of a detail line, in characters; a longer one ends with an ellipsis. */
export const MAX_VALUE_CHARS = 120;

/** The filter that keeps every record. */
export const DEFAULT_FILTER: HistoryFilter = { actor: "all", status: "all" };

/**
 * @param filter - the filter.
 * @returns whether it keeps every record.
 */
export function isDefaultFilter(filter: HistoryFilter): boolean {
  return filter.actor === "all" && filter.status === "all";
}

/**
 * The body of one history read.
 * @param filter - what the list shows.
 * @param limit - the page size.
 * @param before - the oldest record read so far, for an older page; absent for the first page.
 * @returns the query for `shell.api.history`.
 */
export function queryOf(
  filter: HistoryFilter,
  limit: number,
  before?: string,
): Record<string, unknown> {
  const query: Record<string, unknown> = { limit };
  if (filter.actor !== "all") query["actor"] = filter.actor;
  if (filter.status !== "all") query["status"] = filter.status;
  if (before !== undefined) query["before"] = before;
  return query;
}

/** The entries after a merge and whether older ones may exist. */
export interface Merged {
  readonly entries: readonly HistoryEntry[];
  readonly hasMore: boolean;
}

/**
 * Put a freshly read first page on top of the pages read before. The newest entries are the page's;
 * the older pages stay when the page reaches back into them (its last record is one of them), so a
 * change that touches the newest records does not throw away what the user scrolled to.
 * @param existing - the entries read so far, newest first.
 * @param page - the first page just read, newest first.
 * @param limit - the page size the page was asked with.
 * @param hadMore - whether older entries were known to exist beyond `existing`.
 * @returns the merged entries.
 */
export function mergeFirstPage(
  existing: readonly HistoryEntry[],
  page: readonly HistoryEntry[],
  limit: number,
  hadMore: boolean,
): Merged {
  // A short page is the whole list.
  if (page.length < limit) return { entries: page, hasMore: false };
  const last = page[page.length - 1];
  const at = last === undefined ? -1 : existing.findIndex((e) => e.record.id === last.record.id);
  // The page ends in a record already read: what is older than it stays. Otherwise the list has
  // changed too much to join (many new records), and the older pages are read again on demand.
  if (at < 0) return { entries: page, hasMore: true };
  return { entries: [...page, ...existing.slice(at + 1)], hasMore: hadMore };
}

/**
 * Append an older page read with `before` = the oldest record shown.
 * @param existing - the entries read so far, newest first.
 * @param older - the page just read.
 * @param before - the record the page was asked to follow.
 * @param limit - the page size the page was asked with.
 * @returns the merged entries, or null when `existing` no longer ends at `before` (the list changed
 *   while the page was on its way, so the page is a late answer).
 */
export function mergeOlder(
  existing: readonly HistoryEntry[],
  older: readonly HistoryEntry[],
  before: string,
  limit: number,
): Merged | null {
  const end = existing[existing.length - 1];
  if (end === undefined || end.record.id !== before) return null;
  const seen = new Set(existing.map((e) => e.record.id));
  const fresh = older.filter((e) => !seen.has(e.record.id));
  return { entries: [...existing, ...fresh], hasMore: older.length >= limit };
}

/**
 * @param current - the assets known so far.
 * @param more - assets just read.
 * @returns the assets by id, the new ones winning; `current` itself when nothing is added.
 */
export function mergeAssets(
  current: Readonly<Record<string, WireAsset>>,
  more: readonly WireAsset[],
): Readonly<Record<string, WireAsset>> {
  if (more.length === 0) return current;
  const out: Record<string, WireAsset> = { ...current };
  for (const asset of more) out[asset.id] = asset;
  return out;
}

/**
 * Where a record stands relative to the current position. The state's `head` and its records
 * (the steps up to the current position) answer it for every row, also the older pages read
 * before the position moved; a read of the route gives the same answer for the page it came with.
 * @param entry - the entry as the route answered.
 * @param state - the project's state; null before the first read lands.
 * @returns the place.
 */
export function placeOf(
  entry: HistoryEntry,
  state: WireState | null,
  upTo: ReadonlySet<string> | null,
): HistoryEntry["place"] {
  if (state === null || upTo === null) return entry.place;
  if (entry.record.id === state.head) return "current";
  return upTo.has(entry.record.id) ? "before" : "after";
}

/**
 * @param entry - one entry.
 * @param assets - the assets the list knows.
 * @returns the thumbnails of the record's outputs the asset store knows, in output order.
 */
function thumbsOf(
  record: ProjectRecord,
  assets: Readonly<Record<string, WireAsset>>,
  state: WireState | null,
  allowLibrary: boolean,
): HistoryThumb[] {
  const thumbs: HistoryThumb[] = [];
  for (const id of record.outputs) {
    const asset = assets[id];
    if (asset === undefined) continue;
    const kind = kindOfMime(asset.mime);
    thumbs.push({
      id: asset.id,
      name: asset.name,
      kind,
      src: asset.thumb_url ?? (kind === "image" ? asset.url : null),
      durationSec: asset.duration_sec ?? null,
      inLibrary: allowLibrary && isAssetInLibrary(state, asset.id),
    });
  }
  return thumbs;
}

/**
 * Join the list with the project state into rows.
 * @param list - the store's list.
 * @param state - the project's state; null before the first read lands.
 * @param labels - operation name → Korean label.
 * @returns the rows, newest first.
 */
export function rowsOf(
  list: HistoryListState,
  state: WireState | null,
  labels: Readonly<Record<string, string>>,
): HistoryRow[] {
  const proj = state?.components.proj;
  const upTo = proj === undefined ? null : new Set<string>(proj.records.map((record) => record.id));
  // The list is read page by page and only its first page is read again when the state moves,
  // so a record on an older page would keep the status it had when that page was read (a
  // generation that has finished since would stay "running"). The state has every record up to
  // the current position as it is now: where it has the record, the row is drawn from it.
  const live = new Map<string, ProjectRecord>(
    (proj?.records ?? []).map((record) => [record.id, record]),
  );
  const assets: Readonly<Record<string, WireAsset>> =
    state === null
      ? list.assets
      : { ...list.assets, ...Object.fromEntries(state.assets.map((each) => [each.id, each])) };
  return list.entries.map((entry) => {
    const record = live.get(entry.record.id) ?? entry.record;
    const operation = record.operation ?? "";
    const place = placeOf(entry, state, upTo);
    const thumbs = thumbsOf(record, assets, state, place !== "after");
    return {
      id: record.id,
      record,
      operation,
      label: labels[operation] ?? (operation === "" ? record.component : operation),
      intent: record.intent,
      actor: record.actor,
      createdAt: record.created_at,
      status: record.status,
      place,
      stale: proj !== undefined && record.id in proj.stale,
      superseded: proj !== undefined && record.id in proj.superseded,
      unfinished: record.status === "pending" || record.status === "running",
      thumbs: thumbs.slice(0, MAX_THUMBS),
      moreOutputs: Math.max(0, record.outputs.length - Math.min(thumbs.length, MAX_THUMBS)),
      jump: place === "after" ? null : rowJumpOf(record, state),
    };
  });
}

/**
 * How far a move to a row goes.
 * @param rows - the rows shown, newest first.
 * @param target - the record to move to.
 * @param state - the project's state (its records are the steps up to the current position).
 * @param complete - whether the rows are the whole list (no filter), so steps ahead can be counted.
 * @returns the direction and the number of steps; null steps when they cannot be counted.
 */
export function moveDistance(
  rows: readonly HistoryRow[],
  target: string,
  state: WireState | null,
  complete: boolean,
): MoveDistance {
  const row = rows.find((candidate) => candidate.id === target);
  if (row?.place === "after") {
    const from = rows.findIndex((candidate) => candidate.place === "current");
    const to = rows.findIndex((candidate) => candidate.id === target);
    const steps = complete && from >= 0 && to >= 0 ? from - to : null;
    return { direction: "forward", steps };
  }
  const records = state?.components.proj.records ?? [];
  const at = records.findIndex((record) => record.id === target);
  return { direction: "back", steps: at < 0 ? null : records.length - 1 - at };
}

/**
 * @param value - a value of a record's params.
 * @returns a short text: a string as it is, anything else as compact JSON, cut at
 *   {@link MAX_VALUE_CHARS}.
 */
export function describeValue(value: unknown): string {
  let text: string;
  if (typeof value === "string") text = value;
  else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}…` : text;
}

/**
 * @param ref - what a record's input refers to.
 * @returns a short text for it.
 */
export function describeRef(ref: RecordInputRef): string {
  if ("asset" in ref) return ref.asset;
  if ("record" in ref) return `${ref.record}#${String(ref.output)}`;
  return describeValue(ref);
}

/**
 * @param record - a record.
 * @returns what the expanded row shows.
 */
export function detailOf(record: ProjectRecord): HistoryDetail {
  const params: HistoryPair[] = Object.entries(record.params).map(([key, value]) => ({
    key,
    value: describeValue(value),
  }));
  const inputs: HistoryPair[] = record.inputs.map((input) => ({
    key: input.role,
    value: describeRef(input.ref),
  }));
  return {
    params,
    inputs,
    error:
      record.error === undefined
        ? null
        : { code: record.error.code, message: record.error.message },
    wallSeconds: record.cost?.wall_seconds ?? null,
    reused: record.cost?.reused ?? false,
  };
}

/**
 * Accepting a stale result writes a record after the current position, which discards the steps
 * ahead of it. Ask first only when there are some.
 * @param state - the project's state; null before the first read lands.
 * @returns whether steps lie ahead of the current position.
 */
export function acceptDiscardsSteps(state: WireState | null): boolean {
  return state !== null && state.head !== state.tip;
}
