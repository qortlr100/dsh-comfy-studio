import { AuthorizationDeclinedError, AuthorizationError } from "@deepseek-ai/dsh-authorization";
import { parseCredentialKey } from "@deepseek-ai/dsh-credentials";
import { afterEach, describe, expect, it } from "vitest";
import { AttemptManager, CANCEL_WAIT_MS, type AuthorizationFace } from "./attempts.ts";
import { SignInError } from "./errors.ts";
import { flowRig, GRANT, type FlowRig } from "./testing/flows.ts";
import { asError, defined, settle } from "./testing/support.ts";
import { fakeTimers, type FakeTimers } from "./testing/timers.ts";
import { SIGN_IN_LIMITS, type AttemptStatus, type WireAttempt } from "./types.ts";

const KEY = "cs-test-flow/alpha";
const SECRET = "pasted-secret-value-0123";

const rigs: FlowRig[] = [];

afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.stop();
});

interface Setup {
  rig: FlowRig;
  timers: FakeTimers;
  manager: AttemptManager;
  ended: { key: string; status: AttemptStatus; error: string | undefined }[];
}

async function setup(
  options: { face?: AuthorizationFace; timeoutMs?: number; keepMs?: number } = {},
): Promise<Setup> {
  const rig = await flowRig();
  rigs.push(rig);
  const timers = fakeTimers();
  let ids = 0;
  const ended: Setup["ended"] = [];
  const manager = new AttemptManager({
    authorization: options.face ?? rig.face,
    timers,
    newId: () => {
      ids += 1;
      return ids.toString(16).padStart(32, "0");
    },
    attemptTimeoutMs: options.timeoutMs ?? 60_000,
    keepEndedMs: options.keepMs ?? 10_000,
    onEnded: (key, status, error) => {
      ended.push({ key, status, error });
    },
  });
  return { rig, timers, manager, ended };
}

/** @returns the error a call threw, as a SignInError. */
async function refusal(call: () => unknown): Promise<SignInError> {
  try {
    await call();
  } catch (error) {
    return asError(error, SignInError);
  }
  throw new Error("expected a refusal");
}

/** @returns the attempt, once the flow has had a turn. */
async function settled(manager: AttemptManager, id: string): Promise<WireAttempt> {
  await settle();
  return manager.get(id);
}

describe("an attempt", () => {
  it("shows notices and prompts, takes answers and ends authorized", async () => {
    const { rig, manager, ended } = await setup();
    const answers: string[] = [];
    rig.register(KEY, async (session) => {
      session.notify({
        message: "Open\nthe page",
        url: "https://sign-in.example/a",
        code: "AB-12",
      });
      answers.push(
        await session.prompt({
          kind: "select",
          message: "How?",
          options: [
            { id: "browser", label: "Browser" },
            { id: "device", label: "Device code", description: "For a headless host" },
          ],
        }),
      );
      answers.push(await session.prompt({ kind: "secret", message: "Paste it", placeholder: "…" }));
      await session.commit(GRANT);
    });
    const started = await manager.begin(KEY);
    expect(started).toMatchObject({ key: KEY, method: "main", status: "running" });
    expect(started.notices).toEqual([
      { message: "Open the page", url: "https://sign-in.example/a", code: "AB-12" },
    ]);
    const select = defined(started.prompt, "prompt");
    expect(select).toMatchObject({ kind: "select", message: "How?" });
    expect(select.options).toHaveLength(2);

    const refused = await refusal(() => manager.answer(started.id, select.id, "nope"));
    expect(refused.code).toBe("invalid_request");
    const afterSelect = manager.answer(started.id, select.id, "device");
    expect(afterSelect.version).toBeGreaterThan(started.version);
    const secret = defined((await settled(manager, started.id)).prompt, "second prompt");
    expect(secret).toMatchObject({ kind: "secret", message: "Paste it" });
    expect((await refusal(() => manager.answer(started.id, select.id, "device"))).code).toBe(
      "no_such_prompt",
    );
    manager.answer(started.id, secret.id, SECRET);
    const done = await settled(manager, started.id);
    expect(done).toMatchObject({ status: "authorized", prompt: null });
    expect(done.error).toBeUndefined();
    expect(answers).toEqual(["device", SECRET]);
    expect(rig.credentials.records.get(KEY)).toEqual(GRANT);
    expect(ended).toEqual([{ key: KEY, status: "authorized", error: undefined }]);
    expect(JSON.stringify([started, afterSelect, done])).not.toContain(SECRET);
  });

  it("refuses before anything runs: unknown flow, unknown method, already running", async () => {
    const { rig, manager } = await setup();
    expect((await refusal(() => manager.begin(KEY))).code).toBe("unknown_flow");
    const hold = Promise.withResolvers<void>();
    rig.register(KEY, () => hold.promise);
    expect((await refusal(() => manager.begin(KEY, "other"))).code).toBe("unknown_method");
    const first = await manager.begin(KEY);
    expect((await refusal(() => manager.begin(KEY))).code).toBe("already_running");
    expect(manager.get(first.id).status).toBe("running");
    // An attempt another surface started is running too.
    const other = "cs-test-flow/beta";
    rig.register(other, () => hold.promise);
    const elsewhere = rig.service.begin({
      key: parseCredentialKey(other),
      interaction: { notify: () => {}, prompt: () => Promise.reject(new Error("no")) },
    });
    expect((await refusal(() => manager.begin(other))).code).toBe("already_running");
    hold.resolve();
    // The other surface's flow resolved without committing: dsh throws to that caller.
    await expect(elsewhere).rejects.toThrow("without committing");
    expect((await settled(manager, first.id)).status).toBe("failed");
  });

  it("maps a refusal dsh throws at once to the contract, when the check above missed it", async () => {
    const face: AuthorizationFace = {
      describe: () => ({
        label: "Racy",
        methods: [{ id: "main", label: "Main" }],
        inFlight: false,
      }),
      begin: () => Promise.reject(new AuthorizationError("taken", "ALREADY_IN_FLIGHT")),
    };
    const { manager } = await setup({ face });
    const refused = await refusal(() => manager.begin(KEY));
    expect(refused.code).toBe("already_running");
    expect(manager.held(KEY)).toBeNull();
  });

  it("ends failed with a scrubbed sentence, never the raw text", async () => {
    const { rig, manager, ended } = await setup();
    const token = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4";
    rig.register(KEY, async (session) => {
      const code = await session.prompt({ kind: "text", message: "Code?" });
      throw new Error(`exchange of ${code} failed\nwith ${token}`);
    });
    const started = await manager.begin(KEY);
    manager.answer(started.id, defined(started.prompt).id, SECRET);
    const done = await settled(manager, started.id);
    expect(done.status).toBe("failed");
    const error = defined(done.error, "error");
    expect(error).not.toContain(SECRET);
    expect(error).not.toContain(token);
    expect(error).not.toContain("\n");
    expect(error).toBe("exchange of [redacted] failed with [redacted]");
    expect(ended[0]?.error).toBe(error);
  });

  it("ends failed when the flow resolves without committing", async () => {
    const { rig, manager } = await setup();
    rig.register(KEY, () => Promise.resolve());
    const started = await manager.begin(KEY);
    const done = await settled(manager, started.id);
    expect(done.status).toBe("failed");
    expect(done.error).toContain("without committing");
  });

  it("keeps the last notices only, and drops a page that is not https", async () => {
    const { rig, manager } = await setup();
    const hold = Promise.withResolvers<void>();
    rig.register(KEY, async (session) => {
      session.notify({ message: "plain", url: "http://sign-in.example/" });
      for (let index = 0; index < SIGN_IN_LIMITS.notices + 3; index += 1)
        session.notify({ message: `notice ${index}` });
      await hold.promise;
    });
    const started = await manager.begin(KEY);
    expect(started.notices).toHaveLength(SIGN_IN_LIMITS.notices);
    expect(started.notices[0]?.message).toBe("notice 3");
    expect(started.notices.every((notice) => notice.url === undefined)).toBe(true);
    hold.resolve();
  });
});

describe("a prompt", () => {
  it("withdrawn by its own signal leaves the queue and is not a decline", async () => {
    const { rig, manager } = await setup();
    let withdrawal: unknown;
    const callback = Promise.withResolvers<void>();
    rig.register(KEY, async (session) => {
      const race = new AbortController();
      const typed = session.prompt({ kind: "text", message: "Paste", signal: race.signal });
      const pasted = typed.then(
        () => "typed",
        (error: unknown) => {
          withdrawal = error;
          return "withdrawn";
        },
      );
      await callback.promise;
      race.abort();
      await pasted;
      await session.commit(GRANT);
    });
    const started = await manager.begin(KEY);
    const prompt = defined(started.prompt);
    callback.resolve();
    const done = await settled(manager, started.id);
    expect(done.status).toBe("authorized");
    expect(withdrawal).toBeInstanceOf(Error);
    expect(withdrawal).not.toBeInstanceOf(AuthorizationDeclinedError);
    expect((await refusal(() => manager.answer(started.id, prompt.id, "late"))).code).toBe(
      "no_such_prompt",
    );
  });

  it("waits in a queue when the flow asks two at once", async () => {
    const { rig, manager } = await setup();
    rig.register(KEY, async (session) => {
      const [one, two] = await Promise.all([
        session.prompt({ kind: "text", message: "One" }),
        session.prompt({ kind: "text", message: "Two" }),
      ]);
      if (one !== "1111" || two !== "2222") throw new Error("wrong order");
      await session.commit(GRANT);
    });
    const started = await manager.begin(KEY);
    expect(started.prompt?.message).toBe("One");
    const second = manager.answer(started.id, defined(started.prompt).id, "1111");
    expect(second.prompt?.message).toBe("Two");
    manager.answer(started.id, defined(second.prompt).id, "2222");
    expect((await settled(manager, started.id)).status).toBe("authorized");
  });
});

describe("cancelling", () => {
  it("declines the waiting prompt and ends cancelled", async () => {
    const { rig, manager, timers } = await setup();
    let rejection: unknown;
    rig.register(KEY, async (session) => {
      try {
        await session.prompt({ kind: "text", message: "Code?" });
      } catch (error) {
        rejection = error;
        throw error;
      }
    });
    const started = await manager.begin(KEY);
    const done = await manager.cancel(started.id);
    expect(done).toMatchObject({ status: "cancelled", prompt: null });
    expect(rejection).toBeInstanceOf(AuthorizationDeclinedError);
    // The cancel's wait was stopped; the drop timer is the one left.
    expect(timers.pending()).toBe(1);
    // An ended attempt is answered as it is.
    expect((await manager.cancel(started.id)).status).toBe("cancelled");
  });

  it("answers after a bounded wait when the flow does not settle at once", async () => {
    const face: AuthorizationFace = {
      describe: () => ({
        label: "Slow",
        methods: [{ id: "main", label: "Main" }],
        inFlight: false,
      }),
      // A begin that ignores its signal until the test lets it go (a flow committing its record).
      begin: () => new Promise(() => {}),
    };
    const { manager, timers } = await setup({ face });
    const started = await manager.begin(KEY);
    const cancelling = manager.cancel(started.id);
    await settle();
    timers.advance(CANCEL_WAIT_MS);
    expect((await cancelling).status).toBe("running");
  });
});

describe("the lifetime", () => {
  it("withdraws an attempt that runs too long and ends it failed", async () => {
    const { rig, manager, timers, ended } = await setup({ timeoutMs: 120_000 });
    let rejection: unknown;
    rig.register(KEY, async (session) => {
      try {
        await session.prompt({ kind: "text", message: "Code?" });
      } catch (error) {
        rejection = error;
      }
    });
    const started = await manager.begin(KEY);
    timers.advance(119_999);
    expect(manager.get(started.id).status).toBe("running");
    timers.advance(1);
    const done = await settled(manager, started.id);
    expect(done).toMatchObject({
      status: "failed",
      error: "The sign-in did not finish within 2 minutes.",
    });
    expect(rejection).toBeInstanceOf(Error);
    expect(rejection).not.toBeInstanceOf(AuthorizationDeclinedError);
    expect(ended).toEqual([{ key: KEY, status: "failed", error: done.error }]);
  });

  it("keeps an ended attempt for a while, then drops it; a new begin replaces it", async () => {
    const { rig, manager, timers } = await setup({ keepMs: 5_000 });
    rig.register(KEY, (session) => session.commit(GRANT));
    const first = await manager.begin(KEY);
    expect((await settled(manager, first.id)).status).toBe("authorized");
    timers.advance(4_999);
    expect(manager.held(KEY)?.id).toBe(first.id);
    timers.advance(1);
    expect(manager.held(KEY)).toBeNull();
    expect((await refusal(() => manager.get(first.id))).code).toBe("unknown_attempt");

    const second = await manager.begin(KEY);
    await settle();
    const third = await manager.begin(KEY);
    expect(third.id).not.toBe(second.id);
    expect((await refusal(() => manager.get(second.id))).code).toBe("unknown_attempt");
    await settle();
    expect(manager.held(KEY)?.id).toBe(third.id);
  });
});

describe("dispose", () => {
  it("withdraws every running attempt and clears every timer", async () => {
    const { rig, manager, timers } = await setup();
    let signal: AbortSignal | undefined;
    let rejection: unknown;
    rig.register(KEY, async (session) => {
      signal = session.signal;
      try {
        await session.prompt({ kind: "text", message: "Code?" });
      } catch (error) {
        rejection = error;
      }
    });
    const started = await manager.begin(KEY);
    manager.dispose();
    await settle();
    expect(defined(signal).aborted).toBe(true);
    expect(rejection).toBeInstanceOf(Error);
    expect(timers.pending()).toBe(0);
    expect((await refusal(() => manager.get(started.id))).code).toBe("unknown_attempt");
    expect((await refusal(() => manager.begin(KEY))).code).toBe("internal_error");
  });
});
