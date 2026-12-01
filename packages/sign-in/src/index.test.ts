/**
 * The `cs-sign-in` plugin on a Cordis context with dsh's own authorization service, a memory
 * credential store and a stand-in Connection. The real Connection is checked by the integration
 * test.
 */
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { afterEach, describe, expect, it } from "vitest";
import * as plugin from "./index.ts";
import { flowRig, GRANT, type FlowRig } from "./testing/flows.ts";
import { defined, settle, standIn } from "./testing/support.ts";
import { SIGN_IN_LIMITS, SIGN_IN_ROUTES, type WireAttempt, type WireFlow } from "./types.ts";

const ALPHA = "cs-test-flow/alpha";
const SECRET = "pasted-secret-value-0123";

const rigs: FlowRig[] = [];

afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.stop();
});

async function start(config: plugin.Config) {
  const rig = await flowRig();
  rigs.push(rig);
  const logs: string[] = [];
  rig.context.logger.exporter({
    export: (message) => {
      logs.push(`${message.type} ${JSON.stringify(message.args)}`);
    },
  });
  const routes = new Map<string, ConnectionFetchRoute>();
  rig.context.provide(
    "connection",
    standIn({
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          routes.set(route.path, route);
          return () => {
            routes.delete(route.path);
            return Promise.resolve();
          };
        },
      },
    }),
  );
  const fiber = rig.context.plugin(plugin, config);
  await fiber.await();
  const call = async (path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const route = defined(routes.get(path.split("?")[0] ?? path), path);
    const response = await route.fetch(
      new Request(`http://localhost${path}`, {
        method: body === undefined ? "GET" : "POST",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return standIn<Record<string, unknown>>(await response.json());
  };
  return { rig, fiber, logs, routes, call };
}

describe("the flows setting", () => {
  it("is trimmed, deduplicated, checked and capped, warning about what it leaves out", () => {
    const warnings: string[] = [];
    const warn = (message: string) => warnings.push(message);
    expect(plugin.parseFlows(undefined, warn)).toEqual([]);
    expect(
      plugin.parseFlows(` ${ALPHA}, ,cs-test-flow/beta,${ALPHA},Bad/Key,a/b/c,nope`, warn),
    ).toEqual([ALPHA, "cs-test-flow/beta"]);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain("Bad/Key");
    const many = Array.from(
      { length: SIGN_IN_LIMITS.flows + 2 },
      (_, index) => `cs-test/f${index}`,
    );
    warnings.length = 0;
    expect(plugin.parseFlows(many.join(","), warn)).toHaveLength(SIGN_IN_LIMITS.flows);
    expect(warnings).toHaveLength(2);
  });
});

describe("cs-sign-in", () => {
  it("offers the configured flows on the Connection and runs an attempt", async () => {
    const { rig, call, logs } = await start({ flows: `${ALPHA}, bad key` });
    expect(logs.some((line) => line.includes("bad key"))).toBe(true);
    rig.register(ALPHA, async (session) => {
      await session.prompt({ kind: "text", message: "Code?" });
      await session.commit(GRANT);
    });
    const flows = standIn<WireFlow[]>((await call(SIGN_IN_ROUTES.flows))["flows"]);
    expect(flows.map((flow) => flow.key)).toEqual([ALPHA]);
    const begun = standIn<WireAttempt>(
      (await call(SIGN_IN_ROUTES.begin, { key: ALPHA }))["attempt"],
    );
    expect(begun.id).toMatch(/^[a-f0-9]{32}$/);
    const prompt = defined(begun.prompt);
    expect(prompt.id).toMatch(/^[a-f0-9]{32}$/);
    await call(SIGN_IN_ROUTES.answer, { id: begun.id, promptId: prompt.id, value: SECRET });
    await settle();
    const done = standIn<WireAttempt>(
      (await call(`${SIGN_IN_ROUTES.attempt}?id=${begun.id}`))["attempt"],
    );
    expect(done.status).toBe("authorized");
    expect(rig.credentials.records.get(ALPHA)).toEqual(GRANT);
  });

  it("logs a failure only as the scrubbed sentence", async () => {
    const { rig, call, logs } = await start({ flows: ALPHA });
    rig.register(ALPHA, async (session) => {
      const code = await session.prompt({ kind: "secret", message: "Key?" });
      throw new Error(`the issuer refused ${code}`);
    });
    const begun = standIn<WireAttempt>(
      (await call(SIGN_IN_ROUTES.begin, { key: ALPHA }))["attempt"],
    );
    await call(SIGN_IN_ROUTES.answer, {
      id: begun.id,
      promptId: defined(begun.prompt).id,
      value: SECRET,
    });
    await settle();
    expect(logs.some((line) => line.includes("the issuer refused [redacted]"))).toBe(true);
    expect(logs.join("\n")).not.toContain(SECRET);
  });

  it("withdraws its attempts and its routes when it goes away", async () => {
    const { rig, fiber, call, routes } = await start({ flows: ALPHA });
    let signal: AbortSignal | undefined;
    rig.register(ALPHA, async (session) => {
      signal = session.signal;
      await new Promise(() => {});
    });
    await call(SIGN_IN_ROUTES.begin, { key: ALPHA });
    expect(routes.size).toBe(6);
    await fiber.dispose();
    expect(defined(signal).aborted).toBe(true);
    expect(routes.size).toBe(0);
  });
});
