// Types only: what the sign-in section's modules share. The model (model.ts) turns the host's
// answers into what is drawn, the actions (actions.ts) are the narrow face of the sign-in routes,
// the store (store.ts) keeps what they answered and polls running attempts, and the components draw
// the three. Spec: docs/archive/PLAN_3-7.md "화면".

import type { AttemptId, FlowKey, WireAttempt, WireFlow } from "@cs/sign-in/types";
import type { Observable } from "@cs/ui-shell/service";
import type { Outcome } from "../contract.ts";

/** Which requests are out. Keys are flow keys; ids are attempt ids. */
export interface SignInBusy {
  /** Flows with a begin or a sign-out under way. */
  readonly flows: readonly FlowKey[];
  /** Attempts with an answer under way. */
  readonly answering: readonly AttemptId[];
  /** Attempts with a cancel under way. */
  readonly cancelling: readonly AttemptId[];
}

/** The sign-in routes, one call each. Nothing here rejects. */
export interface SignInActions {
  flows(this: void): Promise<Outcome<WireFlow[]>>;
  /** Locked per flow together with `signOut`. */
  begin(this: void, key: FlowKey, method: string): Promise<Outcome<WireAttempt>>;
  attempt(this: void, id: AttemptId): Promise<Outcome<WireAttempt>>;
  /** Locked per attempt. The value travels in the request body only. */
  answer(this: void, id: AttemptId, promptId: string, value: string): Promise<Outcome<WireAttempt>>;
  /** Locked per attempt. */
  cancel(this: void, id: AttemptId): Promise<Outcome<WireAttempt>>;
  /** Locked per flow together with `begin`. */
  signOut(this: void, key: FlowKey): Promise<Outcome<true>>;
  readonly busy: Observable<SignInBusy>;
}

/** The section's state. One object per change. */
export interface SignInState {
  /** `loading`: the first read is under way. `failed`: it failed and nothing was read yet. */
  readonly phase: "loading" | "ready" | "failed";
  readonly flows: readonly WireFlow[];
  /** Why the last read failed, in a sentence; null otherwise. */
  readonly error: string | null;
}

/** What the components may do to the store. */
export interface SignInControl {
  /**
   * Start reading: the list now, and each running attempt every second until the returned function
   * is called. Several views may watch; the timer runs while any does.
   */
  watch(this: void): () => void;
  /** Read the list again (the retry button). */
  reload(this: void): void;
  begin(this: void, key: FlowKey, method: string): Promise<void>;
  /**
   * @returns whether the answer is done with: it was taken, or the host refused it because the
   *   question is gone. False when it was not sent or failed, so the typed text may stay.
   */
  answer(this: void, id: AttemptId, promptId: string, value: string): Promise<boolean>;
  cancel(this: void, id: AttemptId): Promise<void>;
  signOut(this: void, key: FlowKey): Promise<Outcome<true>>;
}

/** What the registration hands the React components. Built once. */
export interface SignInInjected {
  control: SignInControl;
  /** Reach a component as `useFlows` and `useBusy`, each taking a selector. */
  hooks: {
    flows: Observable<SignInState>;
    busy: Observable<SignInBusy>;
  };
}
