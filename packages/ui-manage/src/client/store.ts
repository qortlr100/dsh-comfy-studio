// The storage section's store: reads `GET /api/cs/storage` (a route outside the project state, so
// the event stream does not report it), starts a copy and a connection check, and follows a
// running copy by reading again every two seconds until it ends or the view leaves. This module
// owns the timer and sees the service's face only, so its tests run on a hand-made one with fake
// timers. Spec: docs/archive/PLAN_3-6.md "관리 — `@cs/ui-manage`".

import { STORAGE_ROUTES } from "@cs/storage/types";
import type { Observable, ShellService } from "@cs/ui-shell/service";
import type { StorageControl, StorageViewState } from "./contract.ts";
import { isMirrorJob, isMirroring, isStorageCheck, isStorageStatus } from "./model.ts";
import { strings } from "./strings.ts";

/** The part of the shell's service the store uses. */
export type StorageShell = Pick<ShellService, "api" | "project" | "reportFailure">;

/** The store: its observable state and the controls the components call. */
export interface StorageStore {
  readonly state: Observable<StorageViewState>;
  readonly control: StorageControl;
}

/** How long to wait between two reads while a copy runs. */
export const POLL_MS = 2000;

/** The longest wait between two reads after failures. */
export const BACKOFF_MAX_MS = 30_000;

const INITIAL: StorageViewState = {
  phase: "loading",
  status: null,
  error: null,
  check: { running: false, result: null },
  starting: false,
};

/**
 * @param failure - what a request rejected with.
 * @returns the words to show for it.
 */
function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * Make the store.
 * @param shell - the shell's service, or a fake of the part used.
 * @param pollMs - the wait between two reads while a copy runs.
 * @returns the store.
 */
export function createStorageStore(shell: StorageShell, pollMs: number = POLL_MS): StorageStore {
  let state = INITIAL;
  const listeners = new Set<() => void>();
  let watchers = 0;
  /** Bumped by every read and by the last watcher leaving; an older answer is dropped. */
  let sequence = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Failed reads in a row while a copy runs; reset by a read that lands. */
  let failures = 0;

  const set = (next: StorageViewState): void => {
    state = next;
    for (const listener of listeners) listener();
  };

  const clearTimer = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const schedule = (wait: number): void => {
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      read().catch(() => undefined);
    }, wait);
  };

  /** Read the status; while a copy of the open project runs, read again after `pollMs`. */
  const read = async (): Promise<void> => {
    const mine = ++sequence;
    clearTimer();
    try {
      const answer = await shell.api.get(STORAGE_ROUTES.status);
      if (!isStorageStatus(answer)) throw new Error(strings.storage.failed);
      if (mine !== sequence || watchers === 0) return;
      failures = 0;
      set({ ...state, phase: "ready", status: answer, error: null });
      if (isMirroring(answer, shell.project.getSnapshot().projectId)) schedule(pollMs);
    } catch (failure) {
      if (mine !== sequence || watchers === 0) return;
      set({
        ...state,
        phase: state.status === null ? "failed" : "ready",
        error: messageOf(failure),
      });
      // A copy that was running when the read failed may still be: keep asking, with a growing
      // wait, so a transient error does not freeze the progress.
      if (isMirroring(state.status, shell.project.getSnapshot().projectId)) {
        failures += 1;
        schedule(Math.min(pollMs * 2 ** (failures - 1), BACKOFF_MAX_MS));
      }
    }
  };

  const control: StorageControl = {
    watch() {
      watchers += 1;
      if (watchers === 1) {
        set({ ...state, phase: state.status === null ? "loading" : state.phase });
        read().catch(() => undefined);
      }
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        watchers -= 1;
        if (watchers === 0) {
          sequence += 1;
          clearTimer();
        }
      };
    },
    reload() {
      failures = 0;
      set({ ...state, phase: state.status === null ? "loading" : state.phase, error: null });
      read().catch(() => undefined);
    },
    async check() {
      if (state.check.running) return;
      set({ ...state, check: { running: true, result: null } });
      try {
        const answer = await shell.api.post(STORAGE_ROUTES.check, {});
        if (!isStorageCheck(answer)) throw new Error(strings.storage.failed);
        set({ ...state, check: { running: false, result: answer } });
      } catch (failure) {
        shell.reportFailure(failure);
        set({ ...state, check: { running: false, result: null } });
      }
    },
    async mirror() {
      const project = shell.project.getSnapshot().projectId;
      if (project === null || state.starting) return;
      set({ ...state, starting: true });
      try {
        const job = await shell.api.post(STORAGE_ROUTES.mirror, { project });
        if (!isMirrorJob(job)) throw new Error(strings.storage.failed);
        set({ ...state, starting: false });
        await read();
      } catch (failure) {
        shell.reportFailure(failure);
        set({ ...state, starting: false });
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
