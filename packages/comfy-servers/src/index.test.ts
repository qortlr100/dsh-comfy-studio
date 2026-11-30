/**
 * The `csComfyServers` service on a Cordis context with stand-ins for the dsh services it uses:
 * the storage domain (a memory table), the credential store (memory) and the Connection. The real
 * services are checked by the integration test.
 */
import { ComfyClient } from "@cs/comfy/client";
import { Context } from "@deepseek-ai/cordis";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { afterEach, describe, expect, it } from "vitest";
import CsComfyServers, { serversDomain } from "./index.ts";
import { memoryCredentials, memoryTable } from "./testing/memory.ts";
import { asError, defined, standIn } from "./testing/support.ts";
import { SERVER_ROUTES, SERVERS_DOMAIN } from "./types.ts";
import { ServerError } from "./errors.ts";

const contexts: Context[] = [];

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose();
});

async function start() {
  const context = new Context();
  contexts.push(context);
  const table = memoryTable();
  const credentials = memoryCredentials();
  let open = 0;
  const routes = new Map<string, ConnectionFetchRoute>();
  context.provide(
    "storageDomain",
    standIn({
      open: (spec: { name: string }) => {
        if (spec.name !== SERVERS_DOMAIN) throw new Error(`unexpected domain ${spec.name}`);
        open += 1;
        return Promise.resolve({
          name: spec.name,
          table: (name: string) => {
            if (name !== "servers") throw new Error(`unexpected table ${name}`);
            return table;
          },
          close: () => {
            open -= 1;
            return Promise.resolve();
          },
        });
      },
    }),
  );
  context.provide("credentials", standIn(credentials));
  context.provide(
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
  await context.plugin(CsComfyServers, { testTimeoutMs: 20_000 }).await();
  const service = (): CsComfyServers => defined(context.get("csComfyServers"), "csComfyServers");
  const post = async (path: string, body: unknown) => {
    const route = defined(routes.get(path), path);
    const response = await route.fetch(
      new Request(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body) }),
    );
    return standIn<Record<string, unknown>>(await response.json());
  };
  return { context, table, credentials, routes, service, post, isOpen: () => open > 0 };
}

describe("csComfyServers", () => {
  it("declares its domain under the contract's name", () => {
    expect(serversDomain.name).toBe(SERVERS_DOMAIN);
  });

  it("opens the domain, registers every route, and closes on dispose", async () => {
    const { context, routes, isOpen } = await start();
    expect(isOpen()).toBe(true);
    expect([...routes.keys()].toSorted()).toEqual(Object.values(SERVER_ROUTES).toSorted());
    await context.fiber.dispose();
    contexts.length = 0;
    expect(isOpen()).toBe(false);
    expect(routes.size).toBe(0);
  });

  it("serves the list, the backend of a server, and a change signal", async () => {
    const { service, post } = await start();
    let changes = 0;
    const stop = service().onChanged(() => {
      changes += 1;
    });
    const saved = await post(SERVER_ROUTES.save, {
      draft: {
        name: "Desk",
        kind: "local",
        base_url: "http://gpu:8188",
        secrets: { key: "cs-test-k" },
      },
    });
    const id = standIn<{ id: string }>(saved["server"]).id;
    expect(changes).toBe(1);
    expect((await service().list()).map((server) => server.id)).toEqual([id]);
    expect((await service().get(id))?.secrets).toEqual({ key: true });
    expect(await service().backend(id)).toBeInstanceOf(ComfyClient);
    const missing = await service()
      .backend("nosuchserv")
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(asError(missing, ServerError).code).toBe("unknown_server");
    stop();
    await post(SERVER_ROUTES.delete, { id });
    expect(changes).toBe(1);
    expect(await service().list()).toEqual([]);
  });

  it("opens a server: its view, its backend and a scrubber of its resolved secrets", async () => {
    const { service, post } = await start();
    const key = "cs-test-k/+=";
    const saved = await post(SERVER_ROUTES.save, {
      draft: { name: "Desk", kind: "local", base_url: "http://gpu:8188", secrets: { key } },
    });
    const id = standIn<{ id: string }>(saved["server"]).id;

    const opened = await service().open(id);

    expect(opened.server).toMatchObject({
      id,
      name: "Desk",
      kind: "local",
      secrets: { key: true },
    });
    expect(opened.backend).toBeInstanceOf(ComfyClient);
    const echoed = `failed at http://gpu:8188/ws?token=${encodeURIComponent(key)} with ${key}\nAuthorization: Bearer other`;
    const clean = opened.scrub(echoed);
    expect(clean).not.toContain(key);
    expect(clean).not.toContain(encodeURIComponent(key));
    expect(clean).not.toContain("other");
    expect(clean).not.toContain("\n");
    expect(opened.scrub("")).toBe("");
    // The scrubber does not cut: the caller decides how long a text may be.
    expect(opened.scrub("x".repeat(2000))).toHaveLength(2000);
  });

  it("refuses to open a server that is not stored", async () => {
    const { service } = await start();
    const missing = await service()
      .open("nosuchserv")
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(asError(missing, ServerError).code).toBe("unknown_server");
  });
});
