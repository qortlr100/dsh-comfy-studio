// The shell state store: one snapshot object per effective change, no module-level state.

import type { WireProjectSummary } from "@cs/api/wire";
import type { ShellState, ShellStore } from "./contract.ts";
import { CHAT_TAB_KIND } from "./ids.ts";
import { NO_VIEW_FIELDS } from "./url-hash.ts";

export const NO_PROJECT_SUMMARIES: Readonly<Record<string, WireProjectSummary>> = Object.freeze({});

/**
 * Make a store for the shell state.
 * @param initial - fields that replace the defaults (nothing open, lists not read yet).
 * @returns the store; `set` notifies only when a field differs (`Object.is`).
 */
export function createShellStore(initial?: Partial<ShellState>): ShellStore {
  let snapshot: ShellState = {
    projects: null,
    projectSummaries: NO_PROJECT_SUMMARIES,
    projectId: null,
    sessionId: undefined,
    view: null,
    viewFields: NO_VIEW_FIELDS,
    viewRequest: null,
    chatRequest: 0,
    chatCollapseRequest: null,
    rightTabKind: CHAT_TAB_KIND,
    navigations: 0,
    restoredSession: undefined,
    failure: null,
    removing: null,
    hashHistoryMode: "replace",
    ...initial,
  };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(patch) {
      const resets: Partial<ShellState> =
        "projectId" in patch && patch.projectId !== snapshot.projectId
          ? { view: null, viewFields: NO_VIEW_FIELDS, viewRequest: null }
          : "view" in patch && patch.view !== snapshot.view
            ? { viewFields: NO_VIEW_FIELDS, viewRequest: null }
            : {};
      const nextPatch: Partial<ShellState> = { ...resets, ...patch };
      const same = Object.entries(nextPatch).every(([key, value]) =>
        Object.is(value, Reflect.get(snapshot, key)),
      );
      if (same) return;
      snapshot = { ...snapshot, ...nextPatch };
      for (const listener of Array.from(listeners)) listener();
    },
  };
}
