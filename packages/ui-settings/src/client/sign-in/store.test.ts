import type { AttemptId, WireAttempt, WireFlow } from "@cs/sign-in/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Failure, Outcome } from "../contract.ts";
import { attemptOf, flowOf } from "./fixtures.ts";
import { createSignInStore, POLL_MS } from "./store.ts";
import type { SignInStoreActions } from "./store.ts";

interface Gate<T> {
  resolve(outcome: Outcome<T>): void;
}

/** One hand-resolved call of the fake actions. */
function gated<T>(): { promise: Promise<Outcome<T>>; gate: Gate<T> } {
  const pending = Promise.withResolvers<Outcome<T>>();
  return { promise: pending.promise, gate: { resolve: pending.resolve } };
}

const ok = <T>(value: T): Outcome<T> => ({ status: "ok", value });
const failed = (code: string): Outcome<never> => ({
  status: "failed",
  failure: { code, message: `fail:${code}`, detail: null } satisfies Failure,
});

const ID = "a".repeat(32);
const KEY = "cs-test-flow/alpha";

/** Fake actions that hand out a gate per call and remember the calls. */
function fakeActions() {
  const lists: Gate<WireFlow[]>[] = [];
  const polls: { id: AttemptId; gate: Gate<WireAttempt> }[] = [];
  const begins: { key: string; method: string; gate: Gate<WireAttempt> }[] = [];
  const answers: { id: string; promptId: string; value: string; gate: Gate<WireAttempt> }[] = [];
  const cancels: Gate<WireAttempt>[] = [];
  const signOuts: Gate<true>[] = [];
  const actions: SignInStoreActions = {
    flows() {
      const call = gated<WireFlow[]>();
      lists.push(call.gate);
      return call.promise;
    },
    attempt(id) {
      const call = gated<WireAttempt>();
      polls.push({ id, gate: call.gate });
      return call.promise;
    },
    begin(key, method) {
      const call = gated<WireAttempt>();
      begins.push({ key, method, gate: call.gate });
      return call.promise;
    },
    answer(id, promptId, value) {
      const call = gated<WireAttempt>();
      answers.push({ id, promptId, value, gate: call.gate });
      return call.promise;
    },
    cancel() {
      const call = gated<WireAttempt>();
      cancels.push(call.gate);
      return call.promise;
    },
    signOut() {
      const call = gated<true>();
      signOuts.push(call.gate);
      return call.promise;
    },
  };
  return { actions, lists, polls, begins, answers, cancels, signOuts };
}

/** Let the promise callbacks run. */
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

function setup(pollMs = POLL_MS) {
  const fake = fakeActions();
  const reports: string[] = [];
  const store = createSignInStore(fake.actions, (message) => reports.push(message), pollMs);
  return { fake, store, reports };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the list", () => {
  it("reads when watched and shows the flows", async () => {
    const { fake, store } = setup();
    expect(store.flows.getSnapshot().phase).toBe("loading");
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf()]));
    await settle();
    expect(store.flows.getSnapshot()).toMatchObject({ phase: "ready", error: null });
    expect(store.flows.getSnapshot().flows).toEqual([flowOf()]);
  });

  it("drops a read that a newer one overtook", async () => {
    const { fake, store } = setup();
    store.control.watch();
    store.control.reload();
    fake.lists[1]?.resolve(ok([flowOf({ label: "New" })]));
    await settle();
    fake.lists[0]?.resolve(ok([flowOf({ label: "Old" })]));
    await settle();
    expect(store.flows.getSnapshot().flows[0]?.label).toBe("New");
  });

  it("is failed when the first read fails, and a retry reads again", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(failed("network"));
    await settle();
    expect(store.flows.getSnapshot()).toMatchObject({ phase: "failed", error: "fail:network" });
    store.control.reload();
    expect(store.flows.getSnapshot().phase).toBe("loading");
    fake.lists[1]?.resolve(ok([flowOf()]));
    await settle();
    expect(store.flows.getSnapshot()).toMatchObject({ phase: "ready", error: null });
  });

  it("keeps the last good list when a later read fails", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf()]));
    await settle();
    store.control.reload();
    fake.lists[1]?.resolve(failed("network"));
    await settle();
    expect(store.flows.getSnapshot()).toMatchObject({ phase: "ready", error: "fail:network" });
    expect(store.flows.getSnapshot().flows).toEqual([flowOf()]);
  });
});

describe("polling", () => {
  it("reads a running attempt every second while watched", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf({ attempt: attemptOf() })]));
    await settle();
    expect(fake.polls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.polls.map((poll) => poll.id)).toEqual([ID]);
    // The next read waits for the first to land, then a second.
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(fake.polls).toHaveLength(1);
    fake.polls[0]?.gate.resolve(ok(attemptOf({ version: 2 })));
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.polls).toHaveLength(2);
    expect(store.flows.getSnapshot().flows[0]?.attempt?.version).toBe(2);
  });

  it("does not poll with nothing running", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf({ attempt: attemptOf({ status: "failed" }) })]));
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    expect(fake.polls).toHaveLength(0);
  });

  it("stops when the last watcher leaves and drops a poll that lands later", async () => {
    const { fake, store } = setup();
    const first = store.control.watch();
    const second = store.control.watch();
    expect(fake.lists).toHaveLength(1);
    fake.lists[0]?.resolve(ok([flowOf({ attempt: attemptOf() })]));
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    first();
    // One watcher is left: the poll still counts.
    fake.polls[0]?.gate.resolve(ok(attemptOf({ version: 2 })));
    await settle();
    expect(store.flows.getSnapshot().flows[0]?.attempt?.version).toBe(2);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.polls).toHaveLength(2);
    second();
    fake.polls[1]?.gate.resolve(ok(attemptOf({ version: 3 })));
    await settle();
    expect(store.flows.getSnapshot().flows[0]?.attempt?.version).toBe(2);
    await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    expect(fake.polls).toHaveLength(2);
  });

  it("starts again when a view watches again", async () => {
    const { fake, store } = setup();
    store.control.watch()();
    fake.lists[0]?.resolve(ok([flowOf({ attempt: attemptOf() })]));
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(fake.polls).toHaveLength(0);
    store.control.watch();
    fake.lists[1]?.resolve(ok([flowOf({ attempt: attemptOf() })]));
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.polls).toHaveLength(1);
  });

  it("reads the list again when the attempt ends", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf({ attempt: attemptOf() })]));
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    fake.polls[0]?.gate.resolve(ok(attemptOf({ status: "authorized", version: 3 })));
    await settle();
    expect(store.flows.getSnapshot().flows[0]?.attempt?.status).toBe("authorized");
    expect(fake.lists).toHaveLength(2);
    fake.lists[1]?.resolve(
      ok([flowOf({ signedIn: true, attempt: attemptOf({ status: "authorized", version: 3 }) })]),
    );
    await settle();
    expect(store.flows.getSnapshot().flows[0]?.signedIn).toBe(true);
    await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    expect(fake.polls).toHaveLength(1);
  });

  it("keeps the attempt and says why when a poll fails", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf({ attempt: attemptOf() })]));
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    fake.polls[0]?.gate.resolve(failed("network"));
    await settle();
    expect(store.flows.getSnapshot().error).toBe("fail:network");
    expect(store.flows.getSnapshot().flows[0]?.attempt?.status).toBe("running");
    // It keeps trying, and a good answer clears the error.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.polls).toHaveLength(2);
    fake.polls[1]?.gate.resolve(ok(attemptOf({ version: 2 })));
    await settle();
    expect(store.flows.getSnapshot().error).toBeNull();
  });

  it("reads the list when the host no longer knows the attempt", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf({ attempt: attemptOf() })]));
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    fake.polls[0]?.gate.resolve(failed("unknown_attempt"));
    await settle();
    expect(fake.lists).toHaveLength(2);
    expect(store.flows.getSnapshot().error).toBeNull();
  });
});

describe("begin", () => {
  it("puts the new attempt on its flow and starts polling", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf()]));
    await settle();
    const begun = store.control.begin(KEY, "browser");
    expect(fake.begins[0]).toMatchObject({ key: KEY, method: "browser" });
    fake.begins[0]?.gate.resolve(ok(attemptOf()));
    await begun;
    expect(store.flows.getSnapshot().flows[0]?.attempt?.id).toBe(ID);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.polls).toHaveLength(1);
  });

  it("keeps the new attempt when a list read that was out lands after it", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf()]));
    await settle();
    // A refresh is out when the user starts a sign-in; the host answered it before the begin.
    store.control.reload();
    const begun = store.control.begin(KEY, "browser");
    fake.begins[0]?.gate.resolve(ok(attemptOf()));
    await begun;
    expect(store.flows.getSnapshot().flows[0]?.attempt?.id).toBe(ID);
    // The begin overtook the read that was out with a new one.
    expect(fake.lists).toHaveLength(3);
    fake.lists[1]?.resolve(ok([flowOf()]));
    await settle();
    expect(store.flows.getSnapshot().flows[0]?.attempt?.id).toBe(ID);
    fake.lists[2]?.resolve(ok([flowOf({ attempt: attemptOf() })]));
    await settle();
    expect(store.flows.getSnapshot().flows[0]?.attempt?.id).toBe(ID);
    // The attempt is still polled: the flow is waiting on the human.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.polls).toHaveLength(1);
  });

  it("reads the list on a refusal and shows nothing", async () => {
    const { fake, store, reports } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf()]));
    await settle();
    const begun = store.control.begin(KEY, "browser");
    fake.begins[0]?.gate.resolve(failed("already_running"));
    await begun;
    expect(reports).toEqual([]);
    expect(fake.lists).toHaveLength(2);
  });

  it("reports another failure", async () => {
    const { fake, store, reports } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf()]));
    await settle();
    const begun = store.control.begin(KEY, "browser");
    fake.begins[0]?.gate.resolve(failed("storage_failed"));
    await begun;
    expect(reports).toEqual(["fail:storage_failed"]);
    expect(fake.lists).toHaveLength(1);
  });
});

describe("answer and cancel", () => {
  const running = flowOf({ attempt: attemptOf() });

  it("passes the answer to the actions and takes the attempt it answers", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([running]));
    await settle();
    const sent = store.control.answer(ID, "p1", "typed-value");
    expect(fake.answers[0]).toMatchObject({ id: ID, promptId: "p1", value: "typed-value" });
    fake.answers[0]?.gate.resolve(ok(attemptOf({ version: 2, prompt: null })));
    expect(await sent).toBe(true);
    expect(store.flows.getSnapshot().flows[0]?.attempt?.version).toBe(2);
    // The answer is nowhere in the state.
    expect(JSON.stringify(store.flows.getSnapshot())).not.toContain("typed-value");
  });

  it("reports the answer as done when the question is gone, not when it failed", async () => {
    const { fake, store, reports } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([running]));
    await settle();
    const gone = store.control.answer(ID, "p1", "x");
    fake.answers[0]?.gate.resolve(failed("no_such_prompt"));
    expect(await gone).toBe(true);
    expect(fake.lists).toHaveLength(2);
    expect(reports).toEqual([]);
    const lost = store.control.answer(ID, "p2", "x");
    fake.answers[1]?.gate.resolve(failed("network"));
    expect(await lost).toBe(false);
    expect(reports).toEqual(["fail:network"]);
  });

  it("drops a poll that was out when an answer was sent", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([running]));
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    const sent = store.control.answer(ID, "p1", "x");
    fake.answers[0]?.gate.resolve(ok(attemptOf({ version: 3 })));
    await sent;
    fake.polls[0]?.gate.resolve(ok(attemptOf({ version: 2 })));
    await settle();
    expect(store.flows.getSnapshot().flows[0]?.attempt?.version).toBe(3);
  });

  it("takes the cancelled attempt and reads the list", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([running]));
    await settle();
    const cancelled = store.control.cancel(ID);
    fake.cancels[0]?.resolve(ok(attemptOf({ status: "cancelled", version: 2 })));
    await cancelled;
    expect(store.flows.getSnapshot().flows[0]?.attempt?.status).toBe("cancelled");
    expect(fake.lists).toHaveLength(2);
  });
});

describe("sign-out", () => {
  it("marks the flow signed out and reads the list", async () => {
    const { fake, store } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf({ signedIn: true })]));
    await settle();
    const out = store.control.signOut(KEY);
    fake.signOuts[0]?.resolve(ok(true));
    expect(await out).toEqual({ status: "ok", value: true });
    expect(store.flows.getSnapshot().flows[0]?.signedIn).toBe(false);
    expect(fake.lists).toHaveLength(2);
  });

  it("hands a failure back to the caller and reads the list on a stale refusal", async () => {
    const { fake, store, reports } = setup();
    store.control.watch();
    fake.lists[0]?.resolve(ok([flowOf({ signedIn: true })]));
    await settle();
    const out = store.control.signOut(KEY);
    fake.signOuts[0]?.resolve(failed("already_running"));
    expect(await out).toMatchObject({ status: "failed" });
    expect(fake.lists).toHaveLength(2);
    expect(reports).toEqual([]);
  });
});
