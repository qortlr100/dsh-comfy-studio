import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { afterEach, describe, expect, it } from "vitest";
import { AttemptManager } from "./attempts.ts";
import { signInRoutes, type RouteDeps } from "./routes.ts";
import { flowRig, GRANT, type FlowRig } from "./testing/flows.ts";
import { defined, settle, standIn } from "./testing/support.ts";
import { fakeTimers } from "./testing/timers.ts";
import { SIGN_IN_LIMITS, SIGN_IN_ROUTES, type WireAttempt, type WireFlow } from "./types.ts";

const ALPHA = "cs-test-flow/alpha";
const BETA = "cs-test-flow/beta";
const OUTSIDE = "cs-test-flow/outside";
const SECRET = "pasted-secret-value-0123";

const rigs: FlowRig[] = [];

afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.stop();
});

interface Answer {
  status: number;
  body: Record<string, unknown>;
  text: string;
}

function attemptOf(answer: Answer): WireAttempt {
  return standIn<WireAttempt>(answer.body["attempt"]);
}

async function setup(options: { attempts?: RouteDeps["attempts"] } = {}) {
  const rig = await flowRig();
  rigs.push(rig);
  let ids = 0;
  const manager = new AttemptManager({
    authorization: rig.face,
    timers: fakeTimers(),
    newId: () => {
      ids += 1;
      return ids.toString(16).padStart(32, "0");
    },
    attemptTimeoutMs: 60_000,
    keepEndedMs: 60_000,
  });
  const internal: string[] = [];
  const answers: string[] = [];
  const routes = new Map<string, ConnectionFetchRoute>();
  for (const route of signInRoutes({
    flows: [BETA, ALPHA],
    authorization: rig.face,
    credentials: rig.credentials,
    attempts: options.attempts ?? manager,
    onInternalError: (message) => internal.push(message),
  }))
    routes.set(route.path, route);
  const call = async (path: string, body?: unknown, raw?: string): Promise<Answer> => {
    const route = defined(routes.get(path.split("?")[0] ?? path), path);
    const post = body !== undefined || raw !== undefined;
    const response = await route.fetch(
      new Request(`http://localhost${path}`, {
        method: post ? "POST" : "GET",
        ...(post ? { body: raw ?? JSON.stringify(body) } : {}),
      }),
    );
    const text = await response.text();
    answers.push(text);
    return {
      status: response.status,
      body: standIn<Record<string, unknown>>(JSON.parse(text)),
      text,
    };
  };
  return { rig, manager, routes, internal, answers, call };
}

async function expectRefusal(answer: Promise<Answer>, status: number, code: string) {
  const { status: got, body } = await answer;
  expect({ status: got, code: body["code"] }).toEqual({ status, code });
  expect(typeof body["error"]).toBe("string");
}

describe("the sign-in routes", () => {
  it("registers the six routes of the contract", async () => {
    const { routes } = await setup();
    expect([...routes.keys()].toSorted()).toEqual(Object.values(SIGN_IN_ROUTES).toSorted());
    for (const route of routes.values()) expect(route.requestBody).toBe("buffered");
  });

  it("lists the configured flows that are registered, in the configuration's order", async () => {
    const { rig, call } = await setup();
    expect((await call(SIGN_IN_ROUTES.flows)).body).toEqual({ flows: [] });
    rig.register(ALPHA, (session) => session.commit(GRANT), {
      label: "Alpha\naccount",
      methods: [
        { id: "browser", label: "Browser" },
        { id: "bad id", label: "Dropped" },
      ],
    });
    rig.register(BETA, (session) => session.commit(GRANT));
    rig.register(OUTSIDE, (session) => session.commit(GRANT));
    rig.credentials.records.set(BETA, GRANT);
    const flows = standIn<WireFlow[]>((await call(SIGN_IN_ROUTES.flows)).body["flows"]);
    expect(flows).toEqual([
      {
        key: BETA,
        label: `Flow ${BETA}`,
        methods: [{ id: "main", label: "Main way" }],
        signedIn: true,
        attempt: null,
      },
      {
        key: ALPHA,
        label: "Alpha account",
        methods: [{ id: "browser", label: "Browser" }],
        signedIn: false,
        attempt: null,
      },
    ]);
  });

  it("signs in through begin, attempt and answer, and no answer or log holds the value", async () => {
    const { rig, call, answers, internal } = await setup();
    rig.register(ALPHA, async (session) => {
      session.notify({ message: "Open the page", url: "https://sign-in.example/", code: "AB-12" });
      const pasted = await session.prompt({ kind: "secret", message: "Paste the code" });
      session.notify({ message: `Checking ${pasted}` });
      await session.commit(GRANT);
    });
    const begun = attemptOf(await call(SIGN_IN_ROUTES.begin, { key: ALPHA }));
    expect(begun.status).toBe("running");
    const read = attemptOf(await call(`${SIGN_IN_ROUTES.attempt}?id=${begun.id}`));
    const prompt = defined(read.prompt);
    expect(prompt.kind).toBe("secret");
    await call(SIGN_IN_ROUTES.answer, { id: begun.id, promptId: prompt.id, value: SECRET });
    await settle();
    const done = attemptOf(await call(`${SIGN_IN_ROUTES.attempt}?id=${begun.id}`));
    expect(done.status).toBe("authorized");
    expect(done.notices.at(-1)?.message).toBe("Checking [redacted]");
    const flows = standIn<WireFlow[]>((await call(SIGN_IN_ROUTES.flows)).body["flows"]);
    expect(flows[0]).toMatchObject({ key: ALPHA, signedIn: true, attempt: { id: begun.id } });
    expect(answers.join("\n")).not.toContain(SECRET);
    expect(internal).toEqual([]);
  });

  it("refuses with the contract's codes and statuses", async () => {
    const { rig, call } = await setup();
    const hold = Promise.withResolvers<void>();
    rig.register(ALPHA, async (session) => {
      await session.prompt({ kind: "text", message: "Code?" });
      await hold.promise;
    });
    rig.register(OUTSIDE, (session) => session.commit(GRANT));

    await expectRefusal(call(SIGN_IN_ROUTES.begin, undefined, "not json"), 400, "invalid_request");
    await expectRefusal(call(SIGN_IN_ROUTES.begin, { key: "Not A Key" }), 400, "invalid_request");
    await expectRefusal(
      call(SIGN_IN_ROUTES.begin, { key: ALPHA, extra: 1 }),
      400,
      "invalid_request",
    );
    // Outside the configuration: refused even though the flow is registered.
    await expectRefusal(call(SIGN_IN_ROUTES.begin, { key: OUTSIDE }), 404, "unknown_flow");
    await expectRefusal(call(SIGN_IN_ROUTES.signOut, { key: OUTSIDE }), 404, "unknown_flow");
    // Configured, but no flow is registered for it right now.
    await expectRefusal(call(SIGN_IN_ROUTES.begin, { key: BETA }), 404, "unknown_flow");
    await expectRefusal(call(SIGN_IN_ROUTES.signOut, { key: BETA }), 404, "unknown_flow");
    await expectRefusal(
      call(SIGN_IN_ROUTES.begin, { key: ALPHA, method: "other" }),
      400,
      "unknown_method",
    );
    await expectRefusal(call(`${SIGN_IN_ROUTES.attempt}?id=nope`), 400, "invalid_request");
    await expectRefusal(
      call(`${SIGN_IN_ROUTES.attempt}?id=${"f".repeat(32)}`),
      404,
      "unknown_attempt",
    );

    const begun = attemptOf(await call(SIGN_IN_ROUTES.begin, { key: ALPHA }));
    await expectRefusal(call(SIGN_IN_ROUTES.begin, { key: ALPHA }), 409, "already_running");
    await expectRefusal(call(SIGN_IN_ROUTES.signOut, { key: ALPHA }), 409, "already_running");
    await expectRefusal(
      call(SIGN_IN_ROUTES.answer, { id: begun.id, promptId: "other", value: SECRET }),
      409,
      "no_such_prompt",
    );
    const long = "x".repeat(SIGN_IN_LIMITS.answerChars + 1);
    const tooLong = await call(SIGN_IN_ROUTES.answer, {
      id: begun.id,
      promptId: defined(begun.prompt).id,
      value: long,
    });
    expect(tooLong).toMatchObject({ status: 400, body: { code: "invalid_request" } });
    expect(tooLong.text).not.toContain(long);
    const cancelled = attemptOf(await call(SIGN_IN_ROUTES.cancel, { id: begun.id }));
    expect(cancelled.status).toBe("cancelled");
    hold.resolve();
  });

  it("forgets the ended attempt of a flow that is signed out", async () => {
    const { rig, call } = await setup();
    rig.register(ALPHA, (session) => session.commit(GRANT));
    const begun = attemptOf(await call(SIGN_IN_ROUTES.begin, { key: ALPHA }));
    await settle();
    const read = `${SIGN_IN_ROUTES.attempt}?id=${begun.id}`;
    expect(attemptOf(await call(read)).status).toBe("authorized");
    expect((await call(SIGN_IN_ROUTES.signOut, { key: ALPHA })).body).toEqual({ ok: true });
    // The attempt said "signed in", which is no longer so.
    await expectRefusal(call(read), 404, "unknown_attempt");
    const flows = standIn<WireFlow[]>((await call(SIGN_IN_ROUTES.flows)).body["flows"]);
    expect(flows.find((flow) => flow.key === ALPHA)).toMatchObject({
      signedIn: false,
      attempt: null,
    });
  });

  it("signs out by deleting the record, and answers storage_failed when the store fails", async () => {
    const { rig, call } = await setup();
    rig.register(ALPHA, (session) => session.commit(GRANT));
    rig.credentials.records.set(ALPHA, GRANT);
    expect((await call(SIGN_IN_ROUTES.signOut, { key: ALPHA })).body).toEqual({ ok: true });
    expect(rig.credentials.records.has(ALPHA)).toBe(false);
    rig.credentials.failDeletes(1);
    await expectRefusal(call(SIGN_IN_ROUTES.signOut, { key: ALPHA }), 500, "storage_failed");
    rig.credentials.failReads(1);
    await expectRefusal(call(SIGN_IN_ROUTES.flows), 500, "storage_failed");
  });

  it("answers 500 for anything unexpected, with a fixed sentence and a scrubbed log", async () => {
    const broken = standIn<RouteDeps["attempts"]>({
      answer: () => {
        throw new TypeError(`could not use ${SECRET}`);
      },
    });
    const { call, internal, answers } = await setup({ attempts: broken });
    const answer = await call(SIGN_IN_ROUTES.answer, {
      id: "a".repeat(32),
      promptId: "p",
      value: SECRET,
    });
    expect(answer).toMatchObject({
      status: 500,
      body: { code: "internal_error", error: "The sign-in route failed." },
    });
    expect(internal).toEqual(["TypeError: could not use [redacted]"]);
    expect(answers.join("\n")).not.toContain(SECRET);
  });
});
