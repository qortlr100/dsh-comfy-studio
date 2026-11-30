// The ComfyUI server registry (@cs/comfy-servers, stage 4-1, docs/archive/PLAN_4-1.md) on a real dsh: the
// routes of the settings screen through the signed-in page, against a fake ComfyUI server the
// test runs on 127.0.0.1. Records live in the dsh home's storage domain and survive a restart;
// a key lives in dsh's credential store only, never in a record, an answer or another file.
//
// The second test runs only when CS_TEST_COMFY_URL names a real ComfyUI server (a self-hosted one
// that needs no key); the address is never written here.

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { dirname, join } from "node:path";
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { SERVER_ROUTES } from "../../packages/comfy-servers/src/types.ts";
import { openPage } from "../harness/browser.ts";
import { createTestHome, launchDsh } from "../harness/dsh.ts";

const KEY = "cs-test-comfy-key-0123456789";
const BROKEN_KEY = "cs-test-comfy-broken-key-9876543210";
const ENV_KEY = "cs-test-comfy-env-key-5555555555";
const VERSION = "0.3.99-cs-test";
const DEVICE = "cuda:0 CS Test GPU";
const LORAS = ["style/cs-test-a.safetensors", "cs-test-b.safetensors"];
const REAL_SERVER = process.env["CS_TEST_COMFY_URL"] ?? "";

interface Answer<T> {
  status: number;
  body: T;
  text: string;
}

interface WireServer {
  id: string;
  name: string;
  kind: string;
  base_url: string;
  secrets: Record<string, boolean>;
}

interface Refusal {
  error: string;
  code: string;
}

/** A fake ComfyUI server: `/system_stats` and `/models/loras`, with an optional bearer key. */
interface FakeComfy {
  readonly url: string;
  /** The bearer key the server wants; null takes every request. */
  key: string | null;
  /** The headers of every request it got. */
  readonly seen: IncomingHttpHeaders[];
  close(): Promise<void>;
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No port.");
  return address.port;
}

async function startFakeComfy(): Promise<FakeComfy> {
  const seen: IncomingHttpHeaders[] = [];
  let key: string | null = null;
  const server = createServer((request, response) => {
    seen.push(request.headers);
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (key !== null && request.headers.authorization !== `Bearer ${key}`) {
      send(401, { error: "unauthorized" });
      return;
    }
    if (request.url === "/system_stats") {
      send(200, {
        system: { os: "posix", python_version: "3.12.3", comfyui_version: VERSION },
        devices: [{ name: DEVICE, type: "cuda", vram_total: 1, vram_free: 1 }],
      });
      return;
    }
    if (request.url === "/models/loras") {
      send(200, LORAS);
      return;
    }
    send(404, { error: "not found" });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/`,
    get key() {
      return key;
    },
    set key(value) {
      key = value;
    },
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/** An address nothing listens on: a port that was free a moment ago. */
async function closedAddress(): Promise<string> {
  const server = createServer();
  const port = await listen(server);
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  return `http://127.0.0.1:${port}`;
}

/** Every file under `dir` that holds `needle`. */
function filesHolding(dir: string, needle: string): string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      const stat = statSync(path);
      if (stat.isDirectory()) walk(path);
      else if (stat.size < 20_000_000 && readFileSync(path).includes(needle)) found.push(path);
    }
  };
  walk(dir);
  return found;
}

/**
 * @param issues - the page's console issues.
 * @returns the path of each failed request the page logged, or the whole issue when it is another.
 */
function failedRequests(issues: readonly string[]): string[] {
  return issues.map(
    (issue) =>
      /^console\.error: Failed to load resource.*\((\/api\/[^)]+)\)$/.exec(issue)?.[1] ?? issue,
  );
}

/** The registry's routes through the signed-in page; every answer's text is kept in `answers`. */
function routesOf(page: Page, answers: string[]) {
  const call = async <T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<Answer<T>> => {
    const init =
      method === "GET"
        ? `{ cache: "no-store" }`
        : `{ method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body))} }`;
    const answer = await page.evaluate<Answer<T>>(
      `fetch(${JSON.stringify(path)}, ${init}).then(async (response) => {
        const text = await response.text();
        return { status: response.status, text, body: JSON.parse(text) };
      })`,
    );
    answers.push(answer.text);
    return answer;
  };
  return {
    list: async (): Promise<WireServer[]> =>
      (await call<{ servers: WireServer[] }>("GET", SERVER_ROUTES.list)).body.servers,
    save: (body: unknown) =>
      call<{ server: WireServer } & Partial<Refusal>>("POST", SERVER_ROUTES.save, body),
    remove: (id: string) => call<Record<string, unknown>>("POST", SERVER_ROUTES.delete, { id }),
    test: (body: unknown) => call<Record<string, unknown>>("POST", SERVER_ROUTES.test, body),
    models: (id: string, folder: string) =>
      call<Record<string, unknown>>("GET", `${SERVER_ROUTES.models}?id=${id}&folder=${folder}`),
    folders: () => call<{ folders: string[] }>("GET", SERVER_ROUTES.folders),
  };
}

test("servers are saved, tested, listed and deleted through the routes; a key stays in the credential store", async () => {
  const comfy = await startFakeComfy();
  const home = createTestHome();
  const answers: string[] = [];
  try {
    let keptId = "";
    let brokenId = "";
    const first = await launchDsh({ home });
    try {
      const session = await openPage(first.url);
      try {
        const routes = routesOf(session.page, answers);
        expect(await routes.list()).toEqual([]);
        expect((await routes.folders()).body.folders).toEqual(
          expect.arrayContaining(["checkpoints", "loras"]),
        );

        // A local server without a key: saved, listed, tested, its models listed.
        const saved = await routes.save({
          draft: { name: "Desk GPU", kind: "local", base_url: comfy.url },
        });
        expect(saved.status).toBe(200);
        const desk = saved.body.server;
        expect(desk).toMatchObject({
          name: "Desk GPU",
          kind: "local",
          base_url: comfy.url.replace(/\/$/, ""),
          secrets: { key: false },
        });
        expect(desk.id).toMatch(/^[a-z0-9]{10}$/);
        expect((await routes.list()).map((server) => server.id)).toEqual([desk.id]);
        expect((await routes.test({ id: desk.id })).body).toEqual({
          ok: true,
          version: VERSION,
          devices: [DEVICE],
        });
        expect((await routes.models(desk.id, "loras")).body).toEqual({
          supported: true,
          ok: true,
          files: LORAS,
        });

        // The server now wants a key: the test fails until the key is saved, then passes with it.
        comfy.key = KEY;
        expect(await routes.test({ id: desk.id })).toMatchObject({
          status: 200,
          body: { ok: false },
        });
        const keyed = await routes.save({
          id: desk.id,
          draft: { name: "Desk GPU", kind: "local", base_url: comfy.url, secrets: { key: KEY } },
        });
        expect(keyed.body.server.secrets).toEqual({ key: true });
        expect((await routes.test({ id: desk.id })).body["ok"]).toBe(true);
        expect(comfy.seen.at(-1)?.authorization).toBe(`Bearer ${KEY}`);

        // The value is in the credential file of the test home and in no other file under it;
        // the record is a file of the storage domain.
        const root = dirname(first.home.dshHome);
        expect(filesHolding(root, KEY)).toEqual([join(first.home.dshHome, ".credentials.yaml")]);
        expect(filesHolding(root, desk.id).some((path) => path.includes("cs_comfy_servers"))).toBe(
          true,
        );

        // A draft against an address nothing listens on, with the stored key: a failure that
        // does not carry the key.
        const unreachable = await routes.test({
          id: desk.id,
          draft: { name: "Desk GPU", kind: "local", base_url: await closedAddress() },
        });
        expect(unreachable).toMatchObject({ status: 200, body: { ok: false } });
        expect(String(unreachable.body["message"])).not.toBe("");

        // A second server; names are unique without case.
        const other = (
          await routes.save({ draft: { name: "Spare", kind: "local", base_url: comfy.url } })
        ).body.server;
        const clash = await routes.save({
          id: desk.id,
          draft: { name: " spare ", kind: "local", base_url: comfy.url },
        });
        expect(clash).toMatchObject({ status: 409, body: { code: "name_taken" } });
        const renamed = await routes.save({
          id: desk.id,
          draft: { name: "Desk GPU 2", kind: "local", base_url: comfy.url },
        });
        expect(renamed.body.server).toMatchObject({ name: "Desk GPU 2", secrets: { key: true } });

        // The stored key belongs to the origin it was given for. A draft at another origin of
        // the same machine (localhost for 127.0.0.1) goes without it, and a save there drops it
        // (a local server's key is not required, so the save goes through without one).
        const elsewhere = comfy.url.replace("127.0.0.1", "localhost");
        const draftElsewhere = await routes.test({
          id: desk.id,
          draft: { name: "Desk GPU 2", kind: "local", base_url: elsewhere },
        });
        expect(draftElsewhere.body).toMatchObject({ ok: false });
        expect(comfy.seen.at(-1)?.authorization).toBeUndefined();
        const moved = await routes.save({
          id: desk.id,
          draft: { name: "Desk GPU 2", kind: "local", base_url: elsewhere },
        });
        expect(moved.body.server).toMatchObject({
          base_url: elsewhere.replace(/\/$/, ""),
          secrets: { key: false },
        });
        expect(filesHolding(root, KEY)).toEqual([]);
        // Back at its address with the key typed again.
        const back = await routes.save({
          id: desk.id,
          draft: { name: "Desk GPU 2", kind: "local", base_url: comfy.url, secrets: { key: KEY } },
        });
        expect(back.body.server.secrets).toEqual({ key: true });
        expect((await routes.test({ id: desk.id })).body["ok"]).toBe(true);

        // Delete the keyed one: gone from the list, its key gone from the credential file.
        expect((await routes.remove(desk.id)).body).toEqual({ ok: true });
        expect(await routes.remove(desk.id)).toMatchObject({
          status: 404,
          body: { code: "unknown_server" },
        });
        expect((await routes.list()).map((server) => server.id)).toEqual([other.id]);
        expect(filesHolding(root, KEY)).toEqual([]);
        keptId = other.id;

        // A keyed server whose record is broken between the two launches (below).
        const broken = (
          await routes.save({
            draft: {
              name: "Broken",
              kind: "local",
              base_url: comfy.url,
              secrets: { key: BROKEN_KEY },
            },
          })
        ).body.server;
        expect(broken.secrets).toEqual({ key: true });
        brokenId = broken.id;

        // No answer of any route carried the key; the page logged only the two refusals.
        expect(answers.join("\n")).not.toContain(KEY);
        expect(answers.join("\n")).not.toContain(BROKEN_KEY);
        expect(failedRequests(session.issues)).toEqual([SERVER_ROUTES.save, SERVER_ROUTES.delete]);
      } finally {
        await session.close();
      }
    } finally {
      await first.stop();
    }

    // Break the record of the keyed server while dsh is down: a kind no schema knows, inside a
    // document dsh still reads (its version envelope intact).
    const dshHome = home.dshHome;
    const records = filesHolding(dirname(dshHome), brokenId).filter((path) =>
      path.endsWith(join("cs_comfy_servers", "servers", `${brokenId}.json`)),
    );
    expect(records).toHaveLength(1);
    const recordPath = records[0] ?? "";
    const document: unknown = JSON.parse(readFileSync(recordPath, "utf8"));
    const record: unknown = Reflect.get(Object(document), "record");
    expect(record).toMatchObject({ id: brokenId, kind: "local" });
    Reflect.set(Object(record), "kind", "retired-cs-test");
    writeFileSync(recordPath, `${JSON.stringify(document, null, 2)}\n`);

    // The same home again: the remaining server is still listed, the broken one is left out but
    // stays on disk where it was, and a delete removes it with its key. The home remembers that
    // the first-run dialogs were closed, so they do not open again.
    // The environment now also gives a value for the keyless server's key reference; the
    // registry uses only what it stored itself, so that value is never stored nor sent.
    const second = await launchDsh({
      home,
      env: { [`CS_COMFY_${keptId.toUpperCase()}_KEY`]: ENV_KEY },
    });
    try {
      const session = await openPage(second.url, { dismissFirstRun: false });
      try {
        const routes = routesOf(session.page, answers);
        expect(await routes.list()).toEqual([
          expect.objectContaining({ id: keptId, name: "Spare", secrets: { key: false } }),
        ]);
        // It still reaches the fake server, which refuses it for want of the key: no
        // Authorization header went with it, neither for the stored server nor for a draft of it.
        const seenBefore = comfy.seen.length;
        expect((await routes.test({ id: keptId })).body).toMatchObject({ ok: false });
        expect(
          (
            await routes.test({
              id: keptId,
              draft: { name: "Spare", kind: "local", base_url: comfy.url },
            })
          ).body,
        ).toMatchObject({ ok: false });
        const reached = comfy.seen.slice(seenBefore);
        expect(reached).toHaveLength(2);
        expect(reached.map((headers) => headers.authorization)).toEqual([undefined, undefined]);
        expect(answers.join("\n")).not.toContain(ENV_KEY);

        const serversDir = dirname(recordPath);
        expect(readdirSync(serversDir).filter((name) => name.startsWith(brokenId))).toEqual([
          `${brokenId}.json`,
        ]);
        expect(filesHolding(dirname(dshHome), BROKEN_KEY)).toEqual([
          join(dshHome, ".credentials.yaml"),
        ]);
        expect((await routes.remove(brokenId)).body).toEqual({ ok: true });
        expect(readdirSync(serversDir).filter((name) => name.startsWith(brokenId))).toEqual([]);
        expect(filesHolding(dirname(dshHome), BROKEN_KEY)).toEqual([]);
        expect((await routes.list()).map((server) => server.id)).toEqual([keptId]);
        expect(answers.join("\n")).not.toContain(BROKEN_KEY);
        expect(session.issues).toEqual([]);
      } finally {
        await session.close();
      }
    } finally {
      await second.stop();
    }
  } finally {
    home.remove();
    await comfy.close();
  }
}, 90_000);

test.skipIf(REAL_SERVER === "")(
  "a real ComfyUI server is registered, tested and its folders listed",
  async () => {
    const dsh = await launchDsh();
    try {
      const session = await openPage(dsh.url);
      try {
        const routes = routesOf(session.page, []);
        const saved = await routes.save({
          draft: { name: "Real server", kind: "local", base_url: REAL_SERVER },
        });
        expect(saved.status).toBe(200);
        const id = saved.body.server.id;
        expect((await routes.test({ id })).body["ok"]).toBe(true);
        expect((await routes.folders()).body.folders).toContain("checkpoints");
        expect((await routes.models(id, "checkpoints")).body).toMatchObject({
          supported: true,
          ok: true,
        });
        expect(session.issues).toEqual([]);
      } finally {
        await session.close();
      }
    } finally {
      await dsh.stop();
    }
  },
  90_000,
);
