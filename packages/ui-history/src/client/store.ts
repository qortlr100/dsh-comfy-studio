// The history list's store: reads the records page by page through the view API and keeps them
// as one list. It follows the shell's project feed: a new project or a new revision of the state
// re-reads the first page (older pages already read are kept and merged by record id), and a late
// answer is dropped by a sequence number. This module sees the service's face only, so its tests
// run on a hand-made one. Spec: docs/archive/PLAN_3-6.md "기록 — `@cs/ui-history`".

import type { ShellService } from "@cs/ui-shell/service";
import type { Observable } from "@cs/ui-shell/service";
import type { HistoryFilter, HistoryListControl, HistoryListState } from "./contract.ts";
import {
  DEFAULT_FILTER,
  PAGE_SIZE,
  mergeAssets,
  mergeFirstPage,
  mergeOlder,
  queryOf,
} from "./model.ts";

/** The part of the shell's service the store uses. */
export type HistoryShell = Pick<ShellService, "api" | "project">;

/** The store: its observable list and the controls the components call. */
export interface HistoryStore {
  readonly state: Observable<HistoryListState>;
  readonly control: HistoryListControl;
}

const EMPTY: HistoryListState = {
  projectId: null,
  filter: DEFAULT_FILTER,
  entries: [],
  assets: {},
  hasMore: false,
  phase: "idle",
  loadingMore: false,
  error: null,
};

/**
 * @param failure - what a read rejected with.
 * @returns the words to show for it.
 */
function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * Make the store.
 * @param shell - the shell's service, or a fake of the part used.
 * @param pageSize - how many records one read asks for.
 * @returns the store.
 */
export function createHistoryStore(
  shell: HistoryShell,
  pageSize: number = PAGE_SIZE,
): HistoryStore {
  let state = EMPTY;
  const listeners = new Set<() => void>();
  /** Bumped by every first-page read and every reset; an answer for an older number is dropped. */
  let sequence = 0;
  /** Bumped when the list restarts (another project or filter): a read in flight is then moot. */
  let epoch = 0;
  let watchers = 0;
  let stopFeed: (() => void) | null = null;
  let seenProject: string | null = null;
  let seenRevision = -1;

  const set = (next: HistoryListState): void => {
    state = next;
    for (const listener of listeners) listener();
  };

  /** Read the first page and merge it into what is there. */
  const readFirst = async (): Promise<void> => {
    const mine = ++sequence;
    const myEpoch = epoch;
    const filter = state.filter;
    try {
      const answer = await shell.api.history(queryOf(filter, pageSize));
      if (mine !== sequence || myEpoch !== epoch) return;
      const merged = mergeFirstPage(state.entries, answer.entries, pageSize, state.hasMore);
      set({
        ...state,
        entries: merged.entries,
        hasMore: merged.hasMore,
        assets: mergeAssets(state.assets, answer.assets),
        phase: "ready",
        error: null,
      });
    } catch (failure) {
      if (mine !== sequence || myEpoch !== epoch) return;
      set({
        ...state,
        phase: state.entries.length === 0 ? "failed" : "ready",
        error: messageOf(failure),
      });
    }
  };

  /** Throw the list away and read it again for the project and filter. */
  const restart = (projectId: string | null, filter: HistoryFilter): void => {
    epoch += 1;
    sequence += 1;
    if (projectId === null) {
      set({ ...EMPTY, filter });
      return;
    }
    set({ ...EMPTY, projectId, filter, phase: "loading" });
    void readFirst();
  };

  /** Follow the feed: a project change restarts the list, a new revision re-reads the first page. */
  const follow = (): void => {
    const feed = shell.project.getSnapshot();
    if (feed.projectId !== seenProject) {
      seenProject = feed.projectId;
      seenRevision = feed.revision;
      restart(feed.projectId, state.filter);
      return;
    }
    if (feed.projectId !== null && feed.revision !== seenRevision) {
      seenRevision = feed.revision;
      void readFirst();
    }
  };

  const control: HistoryListControl = {
    watch() {
      watchers += 1;
      if (watchers === 1) {
        stopFeed = shell.project.subscribe(follow);
        // Force the first read even when the feed was already seen by an earlier watcher.
        seenProject = null;
        seenRevision = -1;
        follow();
      }
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        watchers -= 1;
        if (watchers === 0) {
          stopFeed?.();
          stopFeed = null;
          epoch += 1;
          sequence += 1;
        }
      };
    },
    setFilter(filter) {
      if (filter.actor === state.filter.actor && filter.status === state.filter.status) return;
      restart(state.projectId, filter);
    },
    reload() {
      if (state.projectId === null) return;
      void readFirst();
    },
    async loadMore() {
      const last = state.entries[state.entries.length - 1];
      if (last === undefined || !state.hasMore || state.loadingMore || state.projectId === null) {
        return;
      }
      const before = last.record.id;
      const myEpoch = epoch;
      set({ ...state, loadingMore: true });
      try {
        const answer = await shell.api.history(queryOf(state.filter, pageSize, before));
        if (myEpoch !== epoch) return;
        const merged = mergeOlder(state.entries, answer.entries, before, pageSize);
        // A late answer: the list changed under the page, which the next read of the
        // first page repairs; the user asks again.
        set({
          ...state,
          loadingMore: false,
          ...(merged === null
            ? {}
            : {
                entries: merged.entries,
                hasMore: merged.hasMore,
                assets: mergeAssets(state.assets, answer.assets),
              }),
        });
      } catch (failure) {
        if (myEpoch !== epoch) return;
        set({ ...state, loadingMore: false, error: messageOf(failure) });
      }
    },
  };

  return {
    state: {
      getSnapshot: () => state,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    control,
  };
}
