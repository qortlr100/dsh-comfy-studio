/**
 * Reads of the `sched` slice that the reducer and the operations share: the schedules a project owns, newest first, and
 * the ownership check. Nothing here touches the dsh schedule service.
 *
 * @module @cs/schedule/read
 */
import type { ProjectState } from "@cs/project/types";
import type { SchedItem, SchedSlice } from "./types.ts";

/** The slice before any record. */
export function emptySlice(): SchedSlice {
  return { items: {} };
}

/**
 * @param state - a project's state.
 * @returns the project's `sched` slice; an empty one while the component has written nothing.
 */
export function sliceOf(state: ProjectState): SchedSlice {
  return state.components.sched ?? emptySlice();
}

/**
 * @param slice - the slice.
 * @returns the owned schedules, newest first (the later one first when two share a time).
 */
export function newestFirst(slice: SchedSlice): SchedItem[] {
  return Object.values(slice.items)
    .toReversed()
    .toSorted((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}

/**
 * @param slice - the slice.
 * @param id - a schedule ID as text; any string, so a name of a prototype member is possible.
 * @returns the owned schedule, or undefined for an ID the project does not own (an own key only).
 */
export function findOwned(slice: SchedSlice, id: string): SchedItem | undefined {
  if (!Object.hasOwn(slice.items, id)) return undefined;
  return Object.entries(slice.items).find(([key]) => key === id)?.[1];
}
