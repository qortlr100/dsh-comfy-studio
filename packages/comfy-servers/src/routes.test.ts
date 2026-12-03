import type { ComfyBackend } from "@cs/comfy/backend";
import { ComfyError } from "@cs/comfy/backend";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { describe, expect, it } from "vitest";
import { MODEL_FAMILIES } from "@cs/comfy/model-families";
import type { ServerConnection } from "./backend.ts";
import { ModelFamilyStore } from "./families.ts";
import { ServerRegistry } from "./registry.ts";
import type { FamiliesRecord } from "./schemas.ts";
import { MODEL_FOLDERS, serverRoutes, type RouteDeps } from "./routes.ts";
import { fakeBackend, memoryCredentials, memoryTable } from "./testing/memory.ts";
import { defined, standIn } from "./testing/support.ts";
import { SERVER_ROUTES, type ServerDraft, type ServerView } from "./types.ts";

const KEY = "cs-test-route-key";
const CLOUD: ServerDraft = {
  name: "Cloud",
  kind: "cloud",
  base_url: "https://cloud.example",
  secrets: { key: KEY },
};
const LOCAL: ServerDraft = { name: "Desk", kind: "local", base_url: "http://gpu:8188" };

interface Answer {
  status: number;
  body: Record<string, unknown>;
  text: string;
}

function setup(
  options: {
    backend?: (connection: ServerConnection, signal?: AbortSignal) => ComfyBackend;
    registry?: RouteDeps["registry"];
    timeoutMs?: number;
  } = {},
) {
  const table = memoryTable();
  const credentials = memoryCredentials();
  const familyTable = memoryTable<FamiliesRecord>();
  const families = new ModelFamilyStore(familyTable, {
    requireServer: (id) => {
      registry.require(id);
    },
  });
  const registry = new ServerRegistry(table, credentials, {
    onRemoved: (id) => families.forget(id),
  });
  const connections: ServerConnection[] = [];
  const internal: string[] = [];
  const answers: string[] = [];
  const routes = new Map<string, ConnectionFetchRoute>();
  for (const route of serverRoutes({
    registry: options.registry ?? registry,
    families,
    createBackend: (connection, signal) => {
      connections.push(connection);
      return (options.backend ?? (() => fakeBackend()))(connection, signal);
    },
    timeoutMs: options.timeoutMs ?? 2_000,
    onInternalError: (message) => internal.push(message),
  }))
    routes.set(route.path, route);
  const call = async (
    path: string,
    body?: unknown,
    raw?: string,
    signal?: AbortSignal,
  ): Promise<Answer> => {
    const route = defined(routes.get(path.split("?")[0] ?? path), path);
    const post = body !== undefined || raw !== undefined;
    const response = await route.fetch(
      new Request(`http://localhost${path}`, {
        method: post ? "POST" : "GET",
        ...(post ? { body: raw ?? JSON.stringify(body) } : {}),
        ...(signal === undefined ? {} : { signal }),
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
  const save = async (draft: ServerDraft, id?: string): Promise<ServerView> => {
    const answer = await call(SERVER_ROUTES.save, { ...(id === undefined ? {} : { id }), draft });
    expect(answer.status).toBe(200);
    return standIn<ServerView>(answer.body["server"]);
  };
  return {
    registry,
    table,
    credentials,
    familyTable,
    connections,
    internal,
    answers,
    call,
    save,
  };
}

describe("the registry routes", () => {
  it("list, save and delete, and no answer holds a secret", async () => {
    const { call, save, answers, credentials } = setup();
    expect((await call(SERVER_ROUTES.list)).body).toEqual({ servers: [] });
    const cloud = await save(CLOUD);
    expect(cloud).toMatchObject({ name: "Cloud", kind: "cloud", secrets: { key: true } });
    expect(credentials.values.size).toBe(1);
    const listed = await call(SERVER_ROUTES.list);
    expect(listed.body).toEqual({ servers: [cloud] });
    const renamed = await save({ ...CLOUD, name: "Cloud 2", secrets: {} }, cloud.id);
    expect(renamed).toMatchObject({ id: cloud.id, name: "Cloud 2", secrets: { key: true } });
    expect((await call(SERVER_ROUTES.delete, { id: cloud.id })).body).toEqual({ ok: true });
    expect((await call(SERVER_ROUTES.list)).body).toEqual({ servers: [] });
    expect(answers.join("\n")).not.toContain(KEY);
  });

  it("refuses with a status, a code and one sentence", async () => {
    const { call, save } = setup();
    const expectRefusal = async (answer: Promise<Answer>, status: number, code: string) => {
      const { status: got, body, text } = await answer;
      expect({ status: got, code: body["code"] }).toEqual({ status, code });
      expect(typeof body["error"]).toBe("string");
      expect(text).not.toContain(KEY);
    };
    await expectRefusal(call(SERVER_ROUTES.save, undefined, "not json"), 400, "invalid_request");
    await expectRefusal(
      call(SERVER_ROUTES.save, { draft: CLOUD, extra: 1 }),
      400,
      "invalid_request",
    );
    await expectRefusal(
      call(SERVER_ROUTES.save, { draft: { ...CLOUD, secrets: { key: KEY, other: KEY } } }),
      400,
      "invalid_request",
    );
    await expectRefusal(
      call(SERVER_ROUTES.save, { draft: { ...CLOUD, secrets: { key: 5 } } }),
      400,
      "invalid_request",
    );
    await expectRefusal(call(SERVER_ROUTES.delete, { id: "NOT-AN-ID" }), 400, "invalid_request");
    await expectRefusal(
      call(SERVER_ROUTES.save, { draft: { ...CLOUD, secrets: {} } }),
      400,
      "secret_missing",
    );
    await expectRefusal(
      call(SERVER_ROUTES.save, { id: "nosuchserv", draft: CLOUD }),
      404,
      "unknown_server",
    );
    await expectRefusal(call(SERVER_ROUTES.delete, { id: "nosuchserv" }), 404, "unknown_server");
    await save(CLOUD);
    await expectRefusal(
      call(SERVER_ROUTES.save, { draft: { ...CLOUD, name: "CLOUD" } }),
      409,
      "name_taken",
    );
    for (let index = 1; index < 50; index += 1) await save({ ...LOCAL, name: `GPU ${index}` });
    await expectRefusal(
      call(SERVER_ROUTES.save, { draft: { ...LOCAL, name: "Last" } }),
      409,
      "too_many_servers",
    );
  });

  it("answers storage_failed when a store fails, and 500 for anything unexpected", async () => {
    const { call, credentials } = setup();
    credentials.failSets(1);
    const failed = await call(SERVER_ROUTES.save, { draft: CLOUD });
    expect(failed).toMatchObject({ status: 500, body: { code: "storage_failed" } });
    expect(failed.text).not.toContain(KEY);

    const broken = setup({
      registry: standIn<RouteDeps["registry"]>({
        list: () => Promise.reject(new Error(`boom ${KEY}`)),
        save: () => Promise.reject(new TypeError(`bad ${KEY}`)),
      }),
    });
    expect(await broken.call(SERVER_ROUTES.list)).toMatchObject({
      status: 500,
      body: { code: "internal_error" },
    });
    expect((await broken.call(SERVER_ROUTES.save, { draft: CLOUD })).status).toBe(500);
    expect(broken.internal).toHaveLength(2);
    // The list failure did not carry the key in a request; the save failure did, and it is removed.
    expect(broken.internal[1]).toBe("TypeError: bad [redacted]");
  });
});

describe("the connection test", () => {
  it("tests a stored server and answers its version and devices", async () => {
    const { call, save, connections } = setup();
    const cloud = await save(CLOUD);
    const answer = await call(SERVER_ROUTES.test, { id: cloud.id });
    expect(answer).toMatchObject({
      status: 200,
      body: { ok: true, version: "0.3.60", devices: ["cuda:0 Fake GPU"] },
    });
    expect(connections.at(-1)).toEqual({
      kind: "cloud",
      base_url: "https://cloud.example",
      secrets: { key: KEY },
    });
  });

  it("tests a draft without storing it, with the stored key of the server it edits", async () => {
    const { call, save, connections, table, credentials } = setup();
    const draft = await call(SERVER_ROUTES.test, { draft: LOCAL });
    expect(draft.body["ok"]).toBe(true);
    expect(table.records.size).toBe(0);
    expect(credentials.log).toEqual([]);
    const cloud = await save(CLOUD);
    await call(SERVER_ROUTES.test, {
      id: cloud.id,
      draft: { ...CLOUD, base_url: "https://cloud.example/v2", secrets: {} },
    });
    expect(connections.at(-1)).toEqual({
      kind: "cloud",
      base_url: "https://cloud.example/v2",
      secrets: { key: KEY },
    });
    // The stored key never goes to another origin.
    const moved = await call(SERVER_ROUTES.test, {
      id: cloud.id,
      draft: { ...CLOUD, base_url: "https://moved.example", secrets: {} },
    });
    expect(moved.body).toMatchObject({ code: "secret_missing" });
    expect(connections.at(-1)?.base_url).toBe("https://cloud.example/v2");
    expect((await call(SERVER_ROUTES.test, {})).status).toBe(400);
    expect(
      (await call(SERVER_ROUTES.test, { draft: { ...CLOUD, secrets: {} } })).body["code"],
    ).toBe("secret_missing");
    expect((await call(SERVER_ROUTES.test, { id: "nosuchserv" })).status).toBe(404);
  });

  it("answers a failure as ok: false with the key removed in every form", async () => {
    const echo = `refused ${KEY} ${encodeURIComponent(KEY)} ${Buffer.from(KEY).toString("base64")}\n\n${"x".repeat(900)}`;
    const { call, save } = setup({
      backend: () => fakeBackend({ stats: () => Promise.reject(new ComfyError(echo, 401)) }),
    });
    const cloud = await save(CLOUD);
    const answer = await call(SERVER_ROUTES.test, { id: cloud.id });
    expect(answer.status).toBe(200);
    expect(answer.body["ok"]).toBe(false);
    const message = String(answer.body["message"]);
    expect(message.startsWith("refused [redacted] [redacted] [redacted] x")).toBe(true);
    expect(Array.from(message)).toHaveLength(500);
    expect(answer.text).not.toContain(KEY);
    // A key only typed into the draft is removed too.
    const typed = await call(SERVER_ROUTES.test, {
      draft: { ...CLOUD, name: "Other", secrets: { key: " cs-test-typed " } },
    });
    expect(typed.text).not.toContain("cs-test-typed");
  });

  it("scrubs what a server answers, too", async () => {
    const { call, save } = setup({
      backend: () =>
        fakeBackend({
          stats: () =>
            Promise.resolve({
              comfyuiVersion: `1.0 ${KEY}`,
              pythonVersion: null,
              os: null,
              devices: [
                { name: KEY, type: "cuda", vramTotal: null, vramFree: null },
                { name: "gpu", type: "cuda", vramTotal: null, vramFree: null },
              ],
            }),
        }),
    });
    const cloud = await save(CLOUD);
    const answer = await call(SERVER_ROUTES.test, { id: cloud.id });
    expect(answer.body).toEqual({
      ok: true,
      version: "1.0 [redacted]",
      devices: ["[redacted]", "gpu"],
    });
  });

  it("does not wait for a hung server past its wait, and aborts the call", async () => {
    const signals: AbortSignal[] = [];
    const { call, save } = setup({
      backend: (_connection, signal) => {
        if (signal !== undefined) signals.push(signal);
        return fakeBackend({ stats: () => new Promise(() => undefined) });
      },
      timeoutMs: 50,
    });
    const cloud = await save(CLOUD);
    const answer = await call(SERVER_ROUTES.test, { id: cloud.id });
    expect(answer.body).toEqual({ ok: false, message: "The server did not answer within 50 ms." });
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
  });

  it("aborts the call when the request is aborted, and after an answer", async () => {
    const signals: AbortSignal[] = [];
    const { promise: started, resolve: release } = Promise.withResolvers<void>();
    const { call } = setup({
      backend: (_connection, signal) => {
        if (signal !== undefined) signals.push(signal);
        return fakeBackend({
          stats: () => {
            release();
            return new Promise(() => undefined);
          },
        });
      },
    });
    const request = new AbortController();
    const pending = call(SERVER_ROUTES.test, { draft: LOCAL }, undefined, request.signal);
    await started;
    request.abort();
    expect((await pending).body).toEqual({ ok: false, message: "The request was cancelled." });
    expect(signals[0]?.aborted).toBe(true);
    // A call that was answered leaves nothing running either.
    const done = setup({
      backend: (_connection, signal) => {
        if (signal !== undefined) signals.push(signal);
        return fakeBackend();
      },
    });
    expect((await done.call(SERVER_ROUTES.test, { draft: LOCAL })).body["ok"]).toBe(true);
    expect(signals[1]?.aborted).toBe(true);
  });

  it("answers ok: false when the client refuses its config", async () => {
    const { call } = setup({
      backend: () => {
        throw new ComfyError("bad token form");
      },
    });
    expect((await call(SERVER_ROUTES.test, { draft: LOCAL })).body).toEqual({
      ok: false,
      message: "bad token form",
    });
  });
});

describe("the model routes", () => {
  it("lists the folders from the loader table", async () => {
    const { call } = setup();
    const answer = await call(SERVER_ROUTES.folders);
    expect(answer.body).toEqual({ folders: MODEL_FOLDERS });
    expect(MODEL_FOLDERS).toEqual(expect.arrayContaining(["checkpoints", "loras", "vae"]));
    expect(new Set(MODEL_FOLDERS).size).toBe(MODEL_FOLDERS.length);
  });

  it("lists the files of a folder, or says the kind has no listing", async () => {
    const { call, save } = setup();
    const desk = await save(LOCAL);
    expect((await call(`${SERVER_ROUTES.models}?id=${desk.id}&folder=vae`)).body).toEqual({
      supported: true,
      ok: true,
      files: ["vae/a.safetensors", "b.safetensors"],
    });
    const none = setup({ backend: () => fakeBackend({ models: null }) });
    const cloud = await none.save(CLOUD);
    expect((await none.call(`${SERVER_ROUTES.models}?id=${cloud.id}&folder=loras`)).body).toEqual({
      supported: false,
    });
  });

  it("answers a failed listing as ok: false, and refuses a bad query", async () => {
    const { call, save } = setup({
      backend: () => fakeBackend({ models: () => Promise.reject(new Error(`no ${KEY}`)) }),
    });
    const cloud = await save(CLOUD);
    const failed = await call(`${SERVER_ROUTES.models}?id=${cloud.id}&folder=checkpoints`);
    expect(failed.body).toEqual({ supported: true, ok: false, message: "no [redacted]" });
    expect((await call(`${SERVER_ROUTES.models}?id=${cloud.id}&folder=../etc`)).status).toBe(400);
    expect((await call(`${SERVER_ROUTES.models}?folder=loras`)).status).toBe(400);
    expect((await call(`${SERVER_ROUTES.models}?id=nosuchserv&folder=loras`)).status).toBe(404);
  });
});

describe("the declared model families", () => {
  const CHOICES = MODEL_FAMILIES.map((family) => ({ id: family.id, name: family.name }));

  it("lists each file of a family folder with its family, and the families to choose", async () => {
    const { call, save } = setup({
      backend: () =>
        fakeBackend({
          models: () =>
            Promise.resolve(["sdxl/juggernaut_sdxl.safetensors", "mystery.safetensors", "x.ckpt"]),
        }),
    });
    const desk = await save(LOCAL);
    const listing = `${SERVER_ROUTES.models}?id=${desk.id}&folder=checkpoints`;
    expect((await call(listing)).body).toEqual({
      supported: true,
      ok: true,
      files: ["sdxl/juggernaut_sdxl.safetensors", "mystery.safetensors", "x.ckpt"],
      families: [
        {
          file: "sdxl/juggernaut_sdxl.safetensors",
          family: "sdxl",
          evidence: "filename",
          detected: "sdxl",
        },
        { file: "mystery.safetensors", family: null, evidence: "unknown", detected: null },
        { file: "x.ckpt", family: null, evidence: "unknown", detected: null },
      ],
      choices: CHOICES,
    });

    const declare = (file: string, family: string | null) =>
      call(SERVER_ROUTES.family, { id: desk.id, folder: "checkpoints", file, family });
    expect((await declare("mystery.safetensors", "flux1")).body).toEqual({ ok: true });
    expect((await declare("sdxl/juggernaut_sdxl.safetensors", "chroma")).body).toEqual({
      ok: true,
    });
    const declared = await call(listing);
    expect(declared.body["families"]).toEqual([
      {
        file: "sdxl/juggernaut_sdxl.safetensors",
        family: "chroma",
        evidence: "declared",
        detected: "sdxl",
      },
      { file: "mystery.safetensors", family: "flux1", evidence: "declared", detected: null },
      { file: "x.ckpt", family: null, evidence: "unknown", detected: null },
    ]);
    // A declaration belongs to its folder: the same name elsewhere is told by its name.
    const loras = await call(`${SERVER_ROUTES.models}?id=${desk.id}&folder=loras`);
    expect(loras.body["families"]).toEqual([
      {
        file: "sdxl/juggernaut_sdxl.safetensors",
        family: "sdxl",
        evidence: "filename",
        detected: "sdxl",
      },
      { file: "mystery.safetensors", family: null, evidence: "unknown", detected: null },
      { file: "x.ckpt", family: null, evidence: "unknown", detected: null },
    ]);
    // `null` sets the file back to what its name tells.
    expect((await declare("sdxl/juggernaut_sdxl.safetensors", null)).body).toEqual({ ok: true });
    expect(
      standIn<Array<{ evidence: string }>>((await call(listing)).body["families"]).map(
        (item) => item.evidence,
      ),
    ).toEqual(["filename", "declared", "unknown"]);
  });

  it("refuses a bad declaration with a status and a code", async () => {
    const { call, save } = setup();
    const desk = await save(LOCAL);
    const body = { id: desk.id, folder: "loras", file: "a.safetensors", family: "sdxl" };
    const refused = async (sent: unknown, status: number, code: string) => {
      const answer = await call(SERVER_ROUTES.family, sent);
      expect({ status: answer.status, code: answer.body["code"] }).toEqual({ status, code });
    };
    await refused({ ...body, folder: "vae" }, 400, "invalid_request");
    await refused({ ...body, family: "no-such-family" }, 400, "invalid_request");
    await refused({ ...body, file: "" }, 400, "invalid_request");
    await refused({ ...body, file: "a\nb.safetensors" }, 400, "invalid_request");
    await refused({ ...body, extra: 1 }, 400, "invalid_request");
    await refused({ ...body, id: "NOT-AN-ID" }, 400, "invalid_request");
    await refused({ ...body, id: "nosuchserv" }, 404, "unknown_server");
  });

  it("deletes a server's declarations with the server", async () => {
    const { call, save, familyTable } = setup();
    const desk = await save(LOCAL);
    await call(SERVER_ROUTES.family, {
      id: desk.id,
      folder: "loras",
      file: "a.safetensors",
      family: "sdxl",
    });
    expect(familyTable.records.has(desk.id)).toBe(true);
    expect((await call(SERVER_ROUTES.delete, { id: desk.id })).body).toEqual({ ok: true });
    expect(familyTable.records.has(desk.id)).toBe(false);
  });
});
