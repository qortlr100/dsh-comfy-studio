// The view's own small store of the presets and the proposals. They are not project records, so
// the shell's feed does not hold them and the event stream does not report their changes: the
// store reads the preset routes itself through the view API, when it is asked to (`refresh`).
// Who asks, and when, is in index.ts and the components: when the view mounts, after every write,
// when the feed's revision moves while someone listens, when a chat card appears or a turn ends.
//
// Rules: calls in the same tick share one read; a read that lands after a later one has landed
// is dropped (sequence numbers); a failed read keeps the last good lists and says why.

import { PRESET_ROUTES } from "@cs/preset/types";
import type { ViewApi } from "@cs/ui-shell/service";
import type { PresetSnapshot, PresetStore } from "./contract.ts";
import { isProposal, listOf, readPresetList } from "./guards.ts";

/** The part of the view API the store reads with. */
export type PresetReader = Pick<ViewApi, "get">;

/** The snapshot before anything was read. */
export const EMPTY_SNAPSHOT: PresetSnapshot = {
  presets: null,
  proposals: null,
  familyChoices: [],
  phase: "idle",
  error: null,
  revision: 0,
};

/**
 * @param failure - what a read rejected with.
 * @returns its sentence.
 */
function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * Make the store.
 * @param api - the view API, or a fake of its `get`.
 * @returns the store, empty until the first `refresh`.
 */
export function createPresetStore(api: PresetReader): PresetStore {
  let snapshot: PresetSnapshot = EMPTY_SNAPSHOT;
  const listeners = new Set<() => void>();
  /** The number of the last read started, and of the last read that landed. */
  let started = 0;
  let landed = 0;
  /** The read the calls of this tick share; null once it has started. */
  let scheduled: Promise<void> | null = null;

  const set = (next: PresetSnapshot): void => {
    snapshot = next;
    for (const listener of Array.from(listeners)) listener();
  };

  const read = async (): Promise<void> => {
    started += 1;
    const seq = started;
    if (snapshot.presets === null && snapshot.phase !== "loading") {
      set({ ...snapshot, phase: "loading" });
    }
    try {
      const [list, proposals] = await Promise.all([
        api.get(PRESET_ROUTES.list),
        api.get(PRESET_ROUTES.proposals),
      ]);
      if (seq < landed) return;
      landed = seq;
      const parsed = readPresetList(list);
      const proposalList = listOf(proposals, isProposal);
      if (parsed === null || proposalList === null) {
        set({
          ...snapshot,
          phase: "failed",
          error: "malformed answer",
          revision: snapshot.revision + 1,
        });
        return;
      }
      set({
        presets: parsed.presets,
        proposals: proposalList,
        familyChoices: parsed.familyChoices,
        phase: "ready",
        error: null,
        revision: snapshot.revision + 1,
      });
    } catch (failure) {
      if (seq < landed) return;
      landed = seq;
      set({
        ...snapshot,
        phase: "failed",
        error: messageOf(failure),
        revision: snapshot.revision + 1,
      });
    }
  };

  const refresh = (): Promise<void> => {
    if (scheduled !== null) return scheduled;
    const next = Promise.resolve().then(() => {
      scheduled = null;
      return read();
    });
    scheduled = next;
    return next;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    watched: () => listeners.size > 0,
  };
}
