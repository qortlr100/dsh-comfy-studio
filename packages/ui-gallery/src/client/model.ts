// The gallery's reading of the project state: pure functions from the wire state to the shapes
// of contract.ts. No React, no fetch. Spec: docs/archive/PLAN_3-2.md "계약 ②".

import type { WireState } from "@cs/api/wire";
import { folderPath, kindOfMime } from "@cs/asset/types";
import type { AssetFolder, AssetKind, AssetSlice } from "@cs/asset/types";
import type { CharSlice } from "@cs/character/types";
import type { LocSlice } from "@cs/location/types";
import type { ProjectRecord, RecordProgress } from "@cs/project/types";
import type { StyleSlice } from "@cs/style/types";
import type { TreeNode } from "@cs/ui-kit";
import type { WorkflowSlice } from "@cs/workflow/types";
import type {
  GalleryFilter,
  GalleryItem,
  PendingGroup,
  ProgressLine,
  ReferenceEntityOption,
  ReferenceRoleOption,
  ReferenceTargets,
  ReviewCounts,
  RunningRecord,
  WorkflowMediaChoice,
} from "./contract.ts";
import { FOLDER_ALL, FOLDER_ROOT } from "./ids.ts";

/** The folders of a library, by id. */
export type Folders = AssetSlice["folders"];

/** What the gallery shows when it opens: the adopted assets of every folder, newest first. */
export const DEFAULT_FILTER: GalleryFilter = {
  review: "adopted",
  folder: FOLDER_ALL,
  kind: "all",
  query: "",
  tag: null,
  sort: "newest",
};

/** The name order: Korean collation with numbers by value (`img2` before `img10`). */
const NAME_ORDER = new Intl.Collator("ko", { numeric: true });

/**
 * @param a - a string.
 * @param b - a string.
 * @returns the code-unit order of the two, as a sort comparison.
 */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * @param a - an item.
 * @param b - an item.
 * @returns newest first; the id breaks a tie so that the order is stable.
 */
function newestFirst(a: GalleryItem, b: GalleryItem): number {
  return compareText(b.addedAt, a.addedAt) || compareText(b.id, a.id);
}

/**
 * Join the library's entries with the facts of their files.
 * @param state - the project state; null before the first read.
 * @returns one item per library entry whose file the state lists, in no particular order.
 */
export function itemsOf(state: WireState | null): GalleryItem[] {
  const slice = state?.components.asset;
  if (state === null || slice === undefined) return [];
  const files = new Map(state.assets.map((file) => [String(file.id), file]));
  const items: GalleryItem[] = [];
  for (const entry of Object.values(slice.items)) {
    const file = files.get(String(entry.id));
    if (file === undefined) continue;
    items.push({
      id: entry.id,
      name: file.name,
      mime: file.mime,
      kind: kindOfMime(file.mime),
      url: file.url,
      thumbUrl: file.thumb_url ?? null,
      width: file.width ?? null,
      height: file.height ?? null,
      durationSec: file.duration_sec ?? null,
      sizeBytes: file.size_bytes ?? null,
      review: entry.review,
      origin: entry.origin,
      folder: entry.folder,
      tags: entry.tags,
      addedAt: entry.added_at,
      record: entry.record,
      madeBy: file.made_by,
    });
  }
  return items;
}

/**
 * @param state - the project state; null before the first read.
 * @returns the library's folders; none while the asset component is not loaded.
 */
export function foldersOf(state: WireState | null): Folders {
  return state?.components.asset?.folders ?? {};
}

/**
 * Count the library by review state.
 * @param items - every item of the library.
 * @returns the counts.
 */
export function reviewCounts(items: readonly GalleryItem[]): ReviewCounts {
  let adopted = 0;
  let pending = 0;
  let held = 0;
  for (const item of items) {
    if (item.review === "adopted") adopted += 1;
    else if (item.review === "pending") pending += 1;
    else held += 1;
  }
  return { adopted, pending, held, all: items.length };
}

/**
 * The folders by id as a map with plain string keys (the slice's keys are branded).
 * @param folders - the library's folders.
 * @returns id to folder.
 */
function folderMap(folders: Folders): Map<string, AssetFolder> {
  return new Map(Object.values(folders).map((folder) => [String(folder.id), folder]));
}

/**
 * The children of each folder, ordered by `position` then name. A folder whose parent is not in
 * the library counts as a root (key null).
 * @param folders - the library's folders.
 * @returns parent id (null for the roots) to child folders.
 */
function childrenOf(folders: Folders): Map<string | null, AssetFolder[]> {
  const known = folderMap(folders);
  const children = new Map<string | null, AssetFolder[]>();
  for (const folder of known.values()) {
    const parent =
      folder.parent !== null && known.has(String(folder.parent)) ? String(folder.parent) : null;
    const list = children.get(parent);
    if (list === undefined) children.set(parent, [folder]);
    else list.push(folder);
  }
  for (const list of children.values()) {
    list.sort(
      (a, b) =>
        a.position - b.position || NAME_ORDER.compare(a.name, b.name) || compareText(a.id, b.id),
    );
  }
  return children;
}

/**
 * @param folders - the library's folders.
 * @param id - a folder id.
 * @returns the folder and all its descendants; just `id` for an unknown folder. Safe on a parent cycle.
 */
export function descendantFolders(folders: Folders, id: string): Set<string> {
  const children = childrenOf(folders);
  const found = new Set<string>([id]);
  const queue = [id];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const child of children.get(next) ?? []) {
      const childId = String(child.id);
      if (found.has(childId)) continue;
      found.add(childId);
      queue.push(childId);
    }
  }
  return found;
}

/**
 * Keep and order the items a filter shows. A folder includes its subfolders.
 * @param items - every item of the library.
 * @param filter - what to show.
 * @param folders - the library's folders, to resolve subfolders.
 * @returns a new array, sorted.
 */
export function applyFilter(
  items: readonly GalleryItem[],
  filter: GalleryFilter,
  folders: Folders,
): GalleryItem[] {
  const words = filter.query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "");
  let inFolder: Set<string> | null = null;
  if (filter.folder !== FOLDER_ALL && filter.folder !== FOLDER_ROOT) {
    inFolder = folderMap(folders).has(filter.folder)
      ? descendantFolders(folders, filter.folder)
      : new Set();
  }
  const kept = items.filter((item) => {
    if (filter.review !== "all" && item.review !== filter.review) return false;
    if (filter.folder === FOLDER_ROOT) {
      if (item.folder !== null) return false;
    } else if (inFolder !== null && (item.folder === null || !inFolder.has(item.folder))) {
      return false;
    }
    if (filter.kind !== "all" && item.kind !== filter.kind) return false;
    if (filter.tag !== null && !item.tags.includes(filter.tag)) return false;
    if (words.length === 0) return true;
    const name = item.name.toLowerCase();
    const tags = item.tags.map((tag) => tag.toLowerCase());
    return words.every((word) => name.includes(word) || tags.some((tag) => tag.includes(word)));
  });
  if (filter.sort === "newest") return kept.toSorted(newestFirst);
  if (filter.sort === "oldest") return kept.toSorted((a, b) => newestFirst(b, a));
  return kept.toSorted((a, b) => NAME_ORDER.compare(a.name, b.name) || newestFirst(a, b));
}

/**
 * Lay the folders out as tree nodes, siblings in `position` order, each with the number of
 * items in it and its subfolders. A folder whose parent is unknown is a root; folders on a
 * parent cycle have no root and stay out of the tree.
 * @param folders - the library's folders.
 * @param items - the items to count; pass the ones the other filters keep.
 * @returns the root folders with their children.
 */
export function folderNodes(folders: Folders, items: readonly GalleryItem[]): TreeNode[] {
  const children = childrenOf(folders);
  const own = new Map<string, number>();
  for (const item of items) {
    if (item.folder !== null) own.set(item.folder, (own.get(item.folder) ?? 0) + 1);
  }
  const visited = new Set<string>();
  const build = (folder: AssetFolder): TreeNode => {
    const id = String(folder.id);
    visited.add(id);
    const nodes: TreeNode[] = [];
    for (const child of children.get(id) ?? []) {
      if (!visited.has(String(child.id))) nodes.push(build(child));
    }
    const count = nodes.reduce((sum, node) => sum + (node.count ?? 0), own.get(id) ?? 0);
    return nodes.length === 0
      ? { id, label: folder.name, count }
      : { id, label: folder.name, count, children: nodes };
  };
  return (children.get(null) ?? []).map(build);
}

/**
 * The options of a folder picker.
 * @param folders - the library's folders.
 * @returns one option per folder, labelled with its path, sorted by path. The caller adds the root option.
 */
export function folderOptions(folders: Folders): { value: string; label: string }[] {
  const options: { value: string; label: string }[] = [];
  for (const folder of Object.values(folders)) {
    const label = folderPath(folders, folder.id);
    if (label !== null) options.push({ value: String(folder.id), label });
  }
  return options.toSorted((a, b) => NAME_ORDER.compare(a.label, b.label));
}

/**
 * @param params - a record's params.
 * @returns the batch's own name: the `label` param when it is a non-empty string, else null.
 */
function labelOf(params: Readonly<Record<string, unknown>>): string | null {
  const label = params["label"];
  return typeof label === "string" && label !== "" ? label : null;
}

/**
 * Group the items waiting for review by the record that made them.
 * @param items - every item of the library.
 * @param records - the records of the current state.
 * @returns the groups, newest first.
 */
export function pendingGroups(
  items: readonly GalleryItem[],
  records: readonly ProjectRecord[],
): PendingGroup[] {
  const byRecord = new Map<string, GalleryItem[]>();
  for (const item of items) {
    if (item.review !== "pending") continue;
    const list = byRecord.get(item.record);
    if (list === undefined) byRecord.set(item.record, [item]);
    else list.push(item);
  }
  const known = new Map(records.map((record) => [String(record.id), record]));
  const groups: PendingGroup[] = [];
  for (const [record, members] of byRecord) {
    members.sort(newestFirst);
    const found = known.get(record);
    groups.push({
      record,
      operation: found?.operation ?? null,
      label: found === undefined ? null : labelOf(found.params),
      createdAt: found?.created_at ?? members[0]?.addedAt ?? "",
      items: members,
    });
  }
  return groups.toSorted(
    (a, b) => compareText(b.createdAt, a.createdAt) || compareText(b.record, a.record),
  );
}

/**
 * @param state - the project state; null before the first read.
 * @returns the records that have not finished, oldest first.
 */
export function runningRecords(state: WireState | null): RunningRecord[] {
  const running: RunningRecord[] = [];
  for (const record of state?.components.proj.records ?? []) {
    if (record.status !== "pending" && record.status !== "running") continue;
    running.push({
      id: record.id,
      operation: record.operation,
      status: record.status,
      label: labelOf(record.params),
      createdAt: record.created_at,
      startedAt: record.started_at ?? null,
    });
  }
  return running.toSorted((a, b) => compareText(a.createdAt, b.createdAt));
}

/**
 * @param progress - what a running record last reported; undefined when it has reported none.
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
 * @param items - every item of the library.
 * @returns every tag in use, each once, sorted.
 */
export function allTags(items: readonly GalleryItem[]): string[] {
  const tags = new Set<string>();
  for (const item of items) for (const tag of item.tags) tags.add(tag);
  return Array.from(tags).toSorted(compareText);
}

/**
 * The selection after a click on an item.
 * @param selected - the ids selected now.
 * @param id - the clicked item.
 * @param mode - `single`: a plain click; `toggle`: ctrl/cmd click; `range`: shift click.
 * @param ordered - the ids as the grid shows them, to resolve a range.
 * @returns the next selection. A range runs from the last selected id to `id` inclusive and is
 *   added to the selection; with nothing selected, or an endpoint not in `ordered`, `id` alone
 *   is added.
 */
export function toggleSelection(
  selected: readonly string[],
  id: string,
  mode: "single" | "toggle" | "range",
  ordered: readonly string[],
): string[] {
  if (mode === "single") return selected.length === 1 && selected[0] === id ? [] : [id];
  if (mode === "toggle") {
    return selected.includes(id) ? selected.filter((held) => held !== id) : [...selected, id];
  }
  const anchor = selected.at(-1);
  const from = anchor === undefined ? -1 : ordered.indexOf(anchor);
  const to = ordered.indexOf(id);
  if (from < 0 || to < 0) return selected.includes(id) ? [...selected] : [...selected, id];
  const span = ordered.slice(Math.min(from, to), Math.max(from, to) + 1);
  return [...selected, ...span.filter((held) => !selected.includes(held))];
}

/**
 * Workflows of the open project that expose at least one input field matching `kind`.
 */
export function workflowChoicesForKind(
  state: WireState | null,
  kind: AssetKind,
): WorkflowMediaChoice[] {
  if (kind === "file") return [];
  const slice: WorkflowSlice | undefined = state?.components.workflow;
  if (slice === undefined) return [];
  const out: WorkflowMediaChoice[] = [];
  for (const item of Object.values(slice.items)) {
    const fields = item.fields
      .filter((field) => field.type === kind)
      .map((field) => ({ id: field.id, label: field.label || field.id }));
    if (fields.length > 0) {
      out.push({ id: String(item.id), name: item.name, fields });
    }
  }
  return out.toSorted((a, b) => NAME_ORDER.compare(a.name, b.name));
}

function namedOptions<T extends { readonly id: string; readonly name: string }>(
  items: Readonly<Record<string, T>> | undefined,
): ReferenceEntityOption[] {
  if (items === undefined) return [];
  return Object.values(items)
    .map((item) => ({ id: item.id, name: item.name }))
    .toSorted((a, b) => NAME_ORDER.compare(a.name, b.name));
}

function roleOptions(
  roles: readonly { readonly key: string; readonly label: string }[] | undefined,
): ReferenceRoleOption[] {
  if (roles === undefined) return [];
  return roles.map((role) => ({ key: role.key, label: role.label }));
}

/**
 * Available character, location, and style reference targets and roles in the project state.
 */
export function referenceTargetsOf(state: WireState | null): ReferenceTargets {
  const charSlice: CharSlice | undefined = state?.components.char;
  const locSlice: LocSlice | undefined = state?.components.loc;
  const styleSlice: StyleSlice | undefined = state?.components.style;
  return {
    character: {
      items: namedOptions(charSlice?.items),
      roles: roleOptions(charSlice?.roles),
    },
    location: {
      items: namedOptions(locSlice?.items),
      roles: roleOptions(locSlice?.roles),
    },
    style: {
      items: namedOptions(styleSlice?.items),
      roles: roleOptions(styleSlice?.roles),
    },
  };
}
