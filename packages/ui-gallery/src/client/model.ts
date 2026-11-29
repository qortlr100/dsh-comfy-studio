// The gallery's reading of the project state: pure functions from the wire state to the shapes
// of contract.ts. No React, no fetch. Spec: docs/archive/PLAN_3-2.md "계약 ②".

import type { WireState } from "@cs/api/wire";
import type { AssetSlice } from "@cs/asset/types";
import type { ProjectRecord } from "@cs/project/types";
import type { TreeNode } from "@cs/ui-kit";
import type {
  GalleryFilter,
  GalleryItem,
  PendingGroup,
  ReviewCounts,
  RunningRecord,
} from "./contract.ts";
import { FOLDER_ALL } from "./ids.ts";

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

/**
 * Join the library's entries with the facts of their files.
 * @param state - the project state; null before the first read.
 * @returns one item per library entry whose file the state lists, in no particular order.
 */
export function itemsOf(_state: WireState | null): GalleryItem[] {
  return [];
}

/**
 * @param state - the project state; null before the first read.
 * @returns the library's folders; none while the asset component is not loaded.
 */
export function foldersOf(_state: WireState | null): Folders {
  return {};
}

/**
 * Count the library by review state.
 * @param items - every item of the library.
 * @returns the counts.
 */
export function reviewCounts(_items: readonly GalleryItem[]): ReviewCounts {
  return { adopted: 0, pending: 0, held: 0, all: 0 };
}

/**
 * Keep and order the items a filter shows. A folder includes its subfolders.
 * @param items - every item of the library.
 * @param filter - what to show.
 * @param folders - the library's folders, to resolve subfolders.
 * @returns a new array, sorted.
 */
export function applyFilter(
  _items: readonly GalleryItem[],
  _filter: GalleryFilter,
  _folders: Folders,
): GalleryItem[] {
  return [];
}

/**
 * Lay the folders out as tree nodes, siblings in `position` order, each with the number of
 * items in it and its subfolders.
 * @param folders - the library's folders.
 * @param items - the items to count; pass the ones the other filters keep.
 * @returns the root folders with their children.
 */
export function folderNodes(_folders: Folders, _items: readonly GalleryItem[]): TreeNode[] {
  return [];
}

/**
 * Group the items waiting for review by the record that made them.
 * @param items - every item of the library.
 * @param records - the records of the current state.
 * @returns the groups, newest first.
 */
export function pendingGroups(
  _items: readonly GalleryItem[],
  _records: readonly ProjectRecord[],
): PendingGroup[] {
  return [];
}

/**
 * @param state - the project state; null before the first read.
 * @returns the records that have not finished, oldest first.
 */
export function runningRecords(_state: WireState | null): RunningRecord[] {
  return [];
}

/**
 * @param items - every item of the library.
 * @returns every tag in use, each once, sorted.
 */
export function allTags(_items: readonly GalleryItem[]): string[] {
  return [];
}
