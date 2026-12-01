import { SIGN_IN_ROUTES } from "@cs/sign-in/types";
import { describe, expect, it } from "vitest";
import { signInErrorSentence } from "../strings.ts";
import { createSignInActions, signInFailureOf } from "./actions.ts";
import type { SignInShell } from "./actions.ts";
import { attemptOf, flowOf } from "./fixtures.ts";

interface Call {
  method: "get" | "post";
  path: string;
  payload: unknown;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

/** A shell whose routes answer when the test says so. */
function gatedShell() {
  const calls: Call[] = [];
  const open = (method: "get" | "post", path: string, payload: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      calls.push({ method, path, payload, resolve, reject });
    });
  const shell: SignInShell = {
    globalApi: {
      get: (path, query) => open("get", path, query),
      post: (path, body) => open("post", path, body),
    },
  };
  return { shell, calls };
}

/** What `ApiFailure` is: an Error with a status and a code. */
function apiFailure(code: string, message: string): Error {
  return Object.assign(new Error(message), { status: 409, code });
}

const ID = "a".repeat(32);

describe("signInFailureOf", () => {
  it("gives each code its Korean sentence and keeps the server's out", () => {
    const failure = signInFailureOf(apiFailure("already_running", "An attempt is running."));
    expect(failure).toEqual({
      code: "already_running",
      message: signInErrorSentence("already_running"),
      detail: null,
    });
    for (const code of [
      "unknown_flow",
      "unknown_method",
      "unknown_attempt",
      "already_running",
      "no_such_prompt",
    ])
      expect(signInErrorSentence(code)).toMatch(/[가-힣]/);
  });

  it("calls anything without a code a network failure", () => {
    expect(signInFailureOf(new TypeError("x")).code).toBe("network");
    expect(signInFailureOf("x").code).toBe("network");
  });
});

describe("the calls", () => {
  it("reads the flows", async () => {
    const { shell, calls } = gatedShell();
    const actions = createSignInActions(shell);
    const read = actions.flows();
    expect(calls[0]).toMatchObject({ method: "get", path: SIGN_IN_ROUTES.flows });
    calls[0]?.resolve({ flows: [flowOf()] });
    expect(await read).toEqual({ status: "ok", value: [flowOf()] });
  });

  it("reads one attempt by id", async () => {
    const { shell, calls } = gatedShell();
    const read = createSignInActions(shell).attempt(ID);
    expect(calls[0]).toMatchObject({
      method: "get",
      path: SIGN_IN_ROUTES.attempt,
      payload: { id: ID },
    });
    calls[0]?.resolve({ attempt: attemptOf() });
    expect(await read).toMatchObject({ status: "ok" });
  });

  it("posts begin, answer, cancel and sign-out to their routes", async () => {
    const { shell, calls } = gatedShell();
    const actions = createSignInActions(shell);
    const sent = [
      actions.begin("cs-test-flow/alpha", "browser"),
      actions.answer(ID, "p1", "typed"),
      actions.cancel(ID),
      actions.signOut("cs-test-flow/beta"),
    ];
    expect(calls.map((call) => [call.path, call.payload])).toEqual([
      [SIGN_IN_ROUTES.begin, { key: "cs-test-flow/alpha", method: "browser" }],
      [SIGN_IN_ROUTES.answer, { id: ID, promptId: "p1", value: "typed" }],
      [SIGN_IN_ROUTES.cancel, { id: ID }],
      [SIGN_IN_ROUTES.signOut, { key: "cs-test-flow/beta" }],
    ]);
    for (const call of calls.slice(0, 3)) call.resolve({ attempt: attemptOf() });
    calls[3]?.resolve({ ok: true });
    expect((await Promise.all(sent)).map((outcome) => outcome.status)).toEqual([
      "ok",
      "ok",
      "ok",
      "ok",
    ]);
  });

  it("turns a rejection into a failure and never rejects", async () => {
    const { shell, calls } = gatedShell();
    const call = createSignInActions(shell).begin("cs-test-flow/alpha", "browser");
    calls[0]?.reject(apiFailure("already_running", "x"));
    expect(await call).toMatchObject({ status: "failed", failure: { code: "already_running" } });
  });

  it("calls a wrong-shaped answer malformed", async () => {
    const { shell, calls } = gatedShell();
    const actions = createSignInActions(shell);
    const flows = actions.flows();
    calls[0]?.resolve({ flows: [{ key: 1 }] });
    expect(await flows).toMatchObject({ status: "failed", failure: { code: "malformed" } });
    const out = actions.signOut("cs-test-flow/alpha");
    calls[1]?.resolve({ ok: false });
    expect(await out).toMatchObject({ status: "failed", failure: { code: "malformed" } });
  });
});

describe("the locks", () => {
  it("sends one begin or sign-out per flow at a time", async () => {
    const { shell, calls } = gatedShell();
    const actions = createSignInActions(shell);
    const first = actions.begin("cs-test-flow/alpha", "browser");
    expect(actions.busy.getSnapshot().flows).toEqual(["cs-test-flow/alpha"]);
    expect(await actions.begin("cs-test-flow/alpha", "browser")).toEqual({ status: "busy" });
    expect(await actions.signOut("cs-test-flow/alpha")).toEqual({ status: "busy" });
    // Another flow is not held.
    const other = actions.begin("cs-test-flow/beta", "browser");
    expect(calls).toHaveLength(2);
    calls[0]?.resolve({ attempt: attemptOf() });
    calls[1]?.resolve({ attempt: attemptOf({ key: "cs-test-flow/beta" }) });
    await Promise.all([first, other]);
    expect(actions.busy.getSnapshot().flows).toEqual([]);
  });

  it("sends one answer and one cancel per attempt at a time, apart from each other", async () => {
    const { shell, calls } = gatedShell();
    const actions = createSignInActions(shell);
    const answer = actions.answer(ID, "p1", "one");
    expect(await actions.answer(ID, "p1", "two")).toEqual({ status: "busy" });
    const cancel = actions.cancel(ID);
    expect(calls).toHaveLength(2);
    expect(actions.busy.getSnapshot()).toMatchObject({ answering: [ID], cancelling: [ID] });
    calls[0]?.reject(apiFailure("no_such_prompt", "x"));
    calls[1]?.resolve({ attempt: attemptOf({ status: "cancelled" }) });
    await Promise.all([answer, cancel]);
    expect(actions.busy.getSnapshot()).toEqual({ flows: [], answering: [], cancelling: [] });
  });

  it("releases the lock after a failure", async () => {
    const { shell, calls } = gatedShell();
    const actions = createSignInActions(shell);
    const first = actions.signOut("cs-test-flow/alpha");
    calls[0]?.reject(apiFailure("storage_failed", "x"));
    await first;
    const second = actions.signOut("cs-test-flow/alpha");
    expect(calls).toHaveLength(2);
    calls[1]?.resolve({ ok: true });
    expect(await second).toEqual({ status: "ok", value: true });
  });

  it("tells a listener when the busy state changes", async () => {
    const { shell, calls } = gatedShell();
    const actions = createSignInActions(shell);
    let seen = 0;
    const stop = actions.busy.subscribe(() => {
      seen += 1;
    });
    const call = actions.cancel(ID);
    calls[0]?.resolve({ attempt: attemptOf() });
    await call;
    stop();
    expect(seen).toBe(2);
  });
});
