// The sign-in section's store: the offered flows with their attempts (they belong to no project, so
// the shell's event stream does not carry them). It reads the list when a view starts watching,
// reads each running attempt every second while a view watches, and reads the list again when an
// attempt ends (the stored sign-in may have changed). The attempts run on in the host when no view
// watches; the timer stops, nothing else does.
//
// Rules: a list read that lands after a newer one started is dropped (sequence numbers); a poll that
// lands after the attempt was read again or the last watcher left is dropped; an attempt answer
// older than the one held (a lower version) is dropped; a failed read keeps the last good value and
// says why. A typed answer is never here: it goes through to the actions and no further. This
// module sees the actions' face only, so its tests run on hand-made ones with fake timers.

import type { AttemptId, FlowKey, WireAttempt } from "@cs/sign-in/types";
import type { Observable } from "@cs/ui-shell/service";
import type { Outcome } from "../contract.ts";
import type { SignInActions, SignInControl, SignInState } from "./contract.ts";
import { endsAttempt, mergeFlows, runningAttemptIds, withAttempt } from "./model.ts";

/** The part of the actions the store uses. */
export type SignInStoreActions = Pick<
  SignInActions,
  "flows" | "begin" | "attempt" | "answer" | "cancel" | "signOut"
>;

/** The store: its observable state and the controls the components call. */
export interface SignInStore {
  readonly flows: Observable<SignInState>;
  readonly control: SignInControl;
}

/** How long to wait between two reads of the running attempts. */
export const POLL_MS = 1000;

/** The refusals that mean "the picture is out of date": read the list again, say nothing. */
const STALE_CODES: ReadonlySet<string> = new Set([
  "already_running",
  "no_such_prompt",
  "unknown_attempt",
  "unknown_flow",
]);

const INITIAL: SignInState = { phase: "loading", flows: [], error: null };

/**
 * Make the store.
 * @param actions - the sign-in actions, or a fake of the part used.
 * @param report - shows a failure that is not a refusal to the user (the shell's toast).
 * @param pollMs - the wait between two reads of the running attempts.
 * @returns the store.
 */
export function createSignInStore(
  actions: SignInStoreActions,
  report: (message: string) => void,
  pollMs: number = POLL_MS,
): SignInStore {
  let state = INITIAL;
  const listeners = new Set<() => void>();
  let watchers = 0;
  /** The number of the last list read started; bumped when the last watcher leaves. */
  let listSeq = 0;
  /** How many list reads are out. */
  let listsOut = 0;
  /** Per attempt id: the number of its last poll or write, so an older poll is dropped. */
  const attemptSeq = new Map<AttemptId, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** A poll round is out; the next is scheduled when it lands. */
  let polling = false;

  const set = (next: SignInState): void => {
    state = next;
    for (const listener of Array.from(listeners)) listener();
  };

  const bump = (id: AttemptId): number => {
    const next = (attemptSeq.get(id) ?? 0) + 1;
    attemptSeq.set(id, next);
    return next;
  };

  const clearTimer = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  /** Schedule the next poll round when a view watches and an attempt runs. */
  const schedule = (): void => {
    if (timer !== null || polling || watchers === 0) return;
    if (runningAttemptIds(state.flows).length === 0) return;
    timer = setTimeout(() => {
      timer = null;
      void round();
    }, pollMs);
  };

  const readList = async (): Promise<void> => {
    listSeq += 1;
    const mine = listSeq;
    listsOut += 1;
    let outcome: Awaited<ReturnType<SignInStoreActions["flows"]>>;
    try {
      outcome = await actions.flows();
    } finally {
      listsOut -= 1;
    }
    if (mine !== listSeq) return;
    if (outcome.status === "ok") {
      set({ phase: "ready", flows: mergeFlows(state.flows, outcome.value), error: null });
      schedule();
    } else if (outcome.status === "failed") {
      set({
        ...state,
        phase: state.phase === "ready" ? "ready" : "failed",
        error: outcome.failure.message,
      });
    }
  };

  /** Put an answered attempt on the list; read the list again when it ended. */
  const take = (attempt: WireAttempt): void => {
    const flow = state.flows.find((item) => item.key === attempt.key);
    const reread = endsAttempt(flow, attempt);
    const flows = withAttempt(state.flows, attempt);
    if (flows !== state.flows) set({ ...state, flows });
    if (reread) void readList();
    schedule();
  };

  /** What a failed write or poll does: stale refusals read the list, the rest are shown. */
  const failedWrite = (code: string, message: string): void => {
    if (STALE_CODES.has(code)) void readList();
    else report(message);
  };

  const pollOne = async (id: AttemptId): Promise<void> => {
    const mine = bump(id);
    const outcome = await actions.attempt(id);
    if (mine !== attemptSeq.get(id) || watchers === 0) return;
    if (outcome.status === "ok") {
      if (state.error !== null) set({ ...state, error: null });
      take(outcome.value);
    } else if (outcome.status === "failed") {
      if (STALE_CODES.has(outcome.failure.code)) void readList();
      else set({ ...state, error: outcome.failure.message });
    }
  };

  const round = async (): Promise<void> => {
    polling = true;
    try {
      await Promise.all(runningAttemptIds(state.flows).map(pollOne));
    } finally {
      polling = false;
    }
    schedule();
  };

  /** Run a write on an attempt and put its answer on the list. */
  const write = async (
    id: AttemptId,
    run: () => Promise<Outcome<WireAttempt>>,
  ): Promise<Outcome<WireAttempt>> => {
    // A poll out now would land older than this write's answer.
    bump(id);
    const outcome = await run();
    if (outcome.status === "ok") {
      bump(id);
      take(outcome.value);
    } else if (outcome.status === "failed") {
      failedWrite(outcome.failure.code, outcome.failure.message);
    }
    return outcome;
  };

  const control: SignInControl = {
    watch() {
      watchers += 1;
      if (watchers === 1) {
        if (state.phase === "failed") set({ ...state, phase: "loading", error: null });
        void readList();
      }
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        watchers -= 1;
        if (watchers === 0) {
          listSeq += 1;
          for (const id of Array.from(attemptSeq.keys())) bump(id);
          clearTimer();
        }
      };
    },

    reload() {
      if (state.phase === "failed") set({ ...state, phase: "loading", error: null });
      void readList();
    },

    async begin(key: FlowKey, method: string) {
      const outcome = await actions.begin(key, method);
      if (outcome.status === "ok") {
        take(outcome.value);
        // A list read that is out may have been answered before the host knew this attempt: it
        // would put back "no attempt" (or the one before), and the polling would stop with the
        // flow waiting on the human. Reading again overtakes it (an overtaken read is dropped).
        if (listsOut > 0 && watchers > 0) void readList();
      } else if (outcome.status === "failed")
        failedWrite(outcome.failure.code, outcome.failure.message);
    },

    async answer(id, promptId, value) {
      const outcome = await write(id, () => actions.answer(id, promptId, value));
      if (outcome.status === "ok") return true;
      // The question is gone: nothing to answer any more, so the typed text is done with.
      return outcome.status === "failed" && STALE_CODES.has(outcome.failure.code);
    },

    async cancel(id) {
      await write(id, () => actions.cancel(id));
    },

    async signOut(key) {
      const outcome = await actions.signOut(key);
      if (outcome.status === "ok") {
        // The host forgets the ended attempt with the record: it said "signed in".
        const flows = state.flows.map((flow) =>
          flow.key === key
            ? {
                ...flow,
                signedIn: false,
                attempt: flow.attempt?.status === "running" ? flow.attempt : null,
              }
            : flow,
        );
        set({ ...state, flows });
        void readList();
      } else if (outcome.status === "failed") {
        if (STALE_CODES.has(outcome.failure.code)) void readList();
      }
      return outcome;
    },
  };

  return {
    flows: {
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
