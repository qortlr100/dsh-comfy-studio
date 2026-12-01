// What the sign-in section asks of the host's routes: one call each, through the shell's view API
// for routes of no project. It keeps the in-flight locks (one begin or sign-out per flow, one answer
// and one cancel per attempt) so a second click cannot send a second request, and turns a failure
// into a sentence for the user. Nothing here rejects or logs, and nothing puts a request body into a
// sentence: a typed answer travels in the request body only. This module sees the service's face
// only, so its tests run on a hand-made one. Spec: docs/archive/PLAN_3-7.md "화면".

import { SIGN_IN_ROUTES } from "@cs/sign-in/types";
import type { AttemptId, BeginRequest, FlowKey } from "@cs/sign-in/types";
import type { ShellService } from "@cs/ui-shell/service";
import type { Failure, Outcome } from "../contract.ts";
import { signInErrorSentence } from "../strings.ts";
import type { SignInActions, SignInBusy } from "./contract.ts";
import { attemptOf, flowsOf, isSignedOut } from "./guards.ts";

/** The part of the shell's service the actions use. */
export interface SignInShell {
  globalApi: ShellService["globalApi"];
}

/** An answer that does not have the shape the route promises. */
class MalformedAnswer extends Error {
  readonly code = "malformed";
}

/**
 * @param failure - what a request rejected with.
 * @returns the failure as the screen shows it. The server's own sentence is not kept.
 */
export function signInFailureOf(failure: unknown): Failure {
  if (failure instanceof Error && "code" in failure && typeof failure.code === "string") {
    return { code: failure.code, message: signInErrorSentence(failure.code), detail: null };
  }
  return { code: "network", message: signInErrorSentence("network"), detail: null };
}

/**
 * @param run - a call of a route.
 * @returns its value, or the failure as the screen shows it. Never rejects.
 */
async function attempt<T>(run: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { status: "ok", value: await run() };
  } catch (failure) {
    return { status: "failed", failure: signInFailureOf(failure) };
  }
}

/**
 * @param call - a route's pending answer.
 * @returns the attempt it carries.
 * @throws MalformedAnswer when it carries none.
 */
async function readAttempt(call: Promise<unknown>) {
  const value = attemptOf(await call);
  if (value === null) throw new MalformedAnswer();
  return value;
}

const without = (list: readonly string[], value: string): string[] =>
  list.filter((item) => item !== value);

/**
 * Make the actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions and their busy state.
 */
export function createSignInActions(shell: SignInShell): SignInActions {
  let busy: SignInBusy = { flows: [], answering: [], cancelling: [] };
  const listeners = new Set<() => void>();
  const publish = (next: SignInBusy): void => {
    busy = next;
    for (const listener of Array.from(listeners)) listener();
  };

  /** Run a call that holds `lock` of `field` while it is out; `busy` when it is held already. */
  const locked = async <T>(
    field: keyof SignInBusy,
    lock: string,
    run: () => Promise<T>,
  ): Promise<Outcome<T>> => {
    if (busy[field].includes(lock)) return { status: "busy" };
    publish({ ...busy, [field]: [...busy[field], lock] });
    try {
      return await attempt(run);
    } finally {
      publish({ ...busy, [field]: without(busy[field], lock) });
    }
  };

  return {
    flows: () =>
      attempt(async () => {
        const flows = flowsOf(await shell.globalApi.get(SIGN_IN_ROUTES.flows));
        if (flows === null) throw new MalformedAnswer();
        return flows;
      }),

    begin: (key: FlowKey, method: string) =>
      locked("flows", key, () => {
        const body: BeginRequest = { key, method };
        return readAttempt(shell.globalApi.post(SIGN_IN_ROUTES.begin, body));
      }),

    attempt: (id: AttemptId) =>
      attempt(() => readAttempt(shell.globalApi.get(SIGN_IN_ROUTES.attempt, { id }))),

    answer: (id: AttemptId, promptId: string, value: string) =>
      locked("answering", id, () =>
        readAttempt(shell.globalApi.post(SIGN_IN_ROUTES.answer, { id, promptId, value })),
      ),

    cancel: (id: AttemptId) =>
      locked("cancelling", id, () =>
        readAttempt(shell.globalApi.post(SIGN_IN_ROUTES.cancel, { id })),
      ),

    signOut: (key: FlowKey) =>
      locked("flows", key, async () => {
        if (!isSignedOut(await shell.globalApi.post(SIGN_IN_ROUTES.signOut, { key })))
          throw new MalformedAnswer();
        return true as const;
      }),

    busy: {
      getSnapshot: () => busy,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  };
}
