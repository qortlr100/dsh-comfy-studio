/**
 * The catalog entry of one server against an in-memory backend: description, facts and their cache, `validate` from
 * the node catalog the entry holds, the lookups each kind has, and a run through the entry.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GraphRunEvent } from "@cs/catalog";
import { ComfyError } from "@cs/comfy/backend";
import { clearNodeCatalogs } from "@cs/comfy/node-catalog";
import type { ObjectInfo } from "@cs/comfy/workflow";
import type { OpenedServer, ServerView } from "@cs/comfy-servers";
import { afterEach, describe, expect, it } from "vitest";
import { comfyEntry, describeServer, FACTS_TTL_MS, PROVIDER } from "./entry.ts";
import { FakeBackend } from "./testing/fake-backend.ts";
import { asError } from "./testing/support.ts";

const SECRET = "cs-test-secret-key";

const dirs: string[] = [];
afterEach(() => {
  clearNodeCatalogs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** @returns a stored server of the given kind. */
function serverOf(kind: ServerView["kind"] = "local"): ServerView {
  return {
    id: "srv0000001",
    name: "Desk GPU",
    kind,
    base_url: "http://gpu.test:8188",
    created_at: "2026-11-30T00:00:00.000Z",
    updated_at: "2026-11-30T00:00:00.000Z",
    secrets: { key: true },
  };
}

/** A node catalog with a loader whose choice list is a plain combo, and a saver. */
const CATALOG: ObjectInfo = {
  LoadImage: { input: { required: { image: [["known.png"], {}] } }, output: ["IMAGE"] },
  SaveImage: {
    input: { required: { images: ["IMAGE", {}] } },
    output: [],
    output_node: true,
  },
};

/** Make an entry over a fake backend, with a clock the test can move ahead. */
function setup(kind: ServerView["kind"] = "local") {
  const backend = new FakeBackend({ extras: true });
  backend.catalog = CATALOG;
  const server = serverOf(kind);
  const logs: string[] = [];
  let opened = 0;
  /** Added to the real clock, so that a test can jump ahead. */
  let offset = 0;
  /** The registry's declarations, by server, folder and file. */
  const declared = new Map<string, string>();
  const entry = comfyEntry(server, {
    families: {
      declared: (id, folder, file) =>
        Promise.resolve(declared.get(JSON.stringify([id, folder, file])) ?? null),
      declare: (id, folder, file, family) => {
        if (family === "refused")
          return Promise.reject(new Error("There is no such model family."));
        if (family === null) declared.delete(JSON.stringify([id, folder, file]));
        else declared.set(JSON.stringify([id, folder, file]), family);
        return Promise.resolve();
      },
    },
    open: (id): Promise<OpenedServer> => {
      opened += 1;
      expect(id).toBe(server.id);
      return Promise.resolve({
        server,
        backend,
        scrub: (text) => text.replaceAll(SECRET, "[redacted]"),
      });
    },
    log: (message) => {
      logs.push(message);
    },
    timings: {
      pollFirstMs: 5,
      pollMaxMs: 5,
      pollRampMs: 0,
      pollRetryMs: 5,
      unreachableMs: 50,
      cancelWaitMs: 50,
      lostCheckEvery: 3,
    },
    now: () => Date.now() + offset,
  });
  return {
    entry,
    backend,
    logs,
    declared,
    opened: () => opened,
    advance: (ms: number) => {
      offset += ms;
    },
  };
}

/** @returns a promise that resolves once the pending callbacks have run. */
function settled(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("a server's entry", () => {
  it("has the key and an English description with the server's name and kind", () => {
    const { entry } = setup();
    expect(entry).toMatchObject({ primitive: "graph", provider: PROVIDER, target: "srv0000001" });
    expect(entry.description).toBe(describeServer(serverOf()));
    expect(entry.description).toContain('"Desk GPU"');
    expect(entry.description).toContain("local");
  });

  it("reports the facts from the server and keeps them for 15 seconds", async () => {
    const f = setup();
    const facts = await f.entry.facts();
    expect(facts).toEqual({
      label: "Desk GPU",
      kind: "local",
      system: {
        version: "0.3.0",
        python: "3.12.1",
        os: "posix",
        devices: [{ name: "cuda:0 Fake GPU", type: "cuda", vram_total: 8, vram_free: 4 }],
      },
    });
    await f.entry.facts();
    expect(f.opened()).toBe(1);
    f.advance(FACTS_TTL_MS);
    await f.entry.facts();
    expect(f.opened()).toBe(2);
    f.entry.invalidate();
    await f.entry.facts();
    expect(f.opened()).toBe(3);
  });

  it("rejects the facts of a server it cannot reach, scrubbed, and asks again next time", async () => {
    const f = setup();
    f.backend.stats = new ComfyError(`ComfyUI 서버에 연결할 수 없습니다 (${SECRET})`);
    const error = await f.entry.facts().then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(asError(error, Error).message).toContain("[redacted]");
    expect(asError(error, Error).message).not.toContain(SECRET);
    await f.entry.facts().catch(() => undefined);
    expect(f.opened()).toBe(2);
  });

  it("scrubs what the server says about itself", async () => {
    const f = setup();
    f.backend.stats = {
      comfyuiVersion: `v ${SECRET}`,
      pythonVersion: null,
      os: null,
      devices: [],
    };
    const facts = await f.entry.facts();
    expect(JSON.stringify(facts)).not.toContain(SECRET);
  });
});

describe("validate", () => {
  const graph = {
    "1": { class_type: "LoadImage", inputs: { image: "placeholder.png" } },
    "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } },
  };

  it("answers without waiting while it holds no catalog, and reads one for the next call", async () => {
    const f = setup();
    const pending = Promise.withResolvers<ObjectInfo>();
    f.backend.listNodeClasses = () => pending.promise;

    // Nothing held: no problem it cannot tell, but a missing media node it can.
    expect(
      await f.entry.validate({
        graph,
        media: [
          { node: "1", input: "image" },
          { node: "8", input: "image" },
        ],
      }),
    ).toEqual(["The graph has no node 8 for a media input."]);
    await settled();
    expect(f.opened()).toBe(1);

    pending.resolve(CATALOG);
    await settled();
    expect(await f.entry.validate({ graph, media: [] })).toEqual([
      '노드 1.image: 선택지에 없는 값입니다: "placeholder.png"',
    ]);
  });

  it("does not judge the literal at a media input, and reports errors only", async () => {
    const f = setup();
    await f.entry.nodeCatalog?.();
    const problems = await f.entry.validate({
      graph: {
        ...graph,
        "3": { class_type: "SaveImage", inputs: { images: ["1", 0], extra: 1 } },
      },
      media: [{ node: "1", input: "image" }],
    });
    // `extra` is a warning (an input the class does not declare): not a problem that stops a run.
    expect(problems).toEqual([]);
  });

  it("reports a class the server does not have", async () => {
    const f = setup();
    await f.entry.nodeCatalog?.();
    const problems = await f.entry.validate({
      graph: { ...graph, "4": { class_type: "Missing", inputs: {} } },
      media: [{ node: "1", input: "image" }],
    });
    expect(problems).toEqual(["노드 4: 서버에 없는 노드 클래스입니다: Missing"]);
  });

  it("stops using a catalog that has grown old, and reads it again", async () => {
    const f = setup();
    await f.entry.nodeCatalog?.();
    clearNodeCatalogs();
    f.advance(5 * 60_000);
    f.backend.catalog = new ComfyError(`down ${SECRET}`);
    expect(
      await f.entry.validate({
        graph: { ...graph, "4": { class_type: "Missing", inputs: {} } },
        media: [],
      }),
    ).toEqual([]);
    await settled();
    expect(f.logs.join(" ")).toContain("[redacted]");
    expect(f.logs.join(" ")).not.toContain(SECRET);
  });

  it("rejects when its signal is aborted", async () => {
    const f = setup();
    const controller = new AbortController();
    controller.abort(new Error("no longer needed"));
    await expect(f.entry.validate({ graph, media: [] }, controller.signal)).rejects.toThrow(
      "no longer needed",
    );
  });
});

describe("lookups", () => {
  it("has every lookup on a local server, through the backend", async () => {
    const f = setup("local");
    expect(await f.entry.nodeCatalog?.()).toEqual(CATALOG);
    expect(await f.entry.listModelFiles?.("loras")).toEqual(["loras/model.safetensors"]);
    expect(await f.entry.modelFileMetadata?.("loras", "a.safetensors")).toEqual({
      "modelspec.title": "Model",
    });
    await f.backend.queuePrompt({ "1": { class_type: "A", inputs: {} } }, "c");
    expect(await f.entry.listRuns?.(5)).toEqual([
      {
        run: "run-1",
        queuedAt: "2026-11-30T00:00:00.000Z",
        graph: { "1": { class_type: "A", inputs: {} } },
      },
    ]);
  });

  it("lists and reads saved workflows on a local server, through the backend", async () => {
    const f = setup("local");
    expect(await f.entry.listSavedWorkflows?.()).toEqual([
      { path: "demo/one.json", modifiedAt: "2026-11-30T00:00:00.000Z", bytes: 12 },
    ]);
    expect(await f.entry.readSavedWorkflow?.("demo/one.json")).toEqual({ nodes: [], links: [] });
    expect(await f.entry.readSavedWorkflow?.("none.json")).toBeNull();
  });

  it("reads and writes the declared families through the registry, on every kind, without the server", async () => {
    for (const kind of ["local", "cloud", "modal"] as const) {
      const f = setup(kind);
      expect(await f.entry.declaredModelFamily?.("loras", "a.safetensors")).toBeNull();
      await f.entry.declareModelFamily?.("loras", "a.safetensors", "sdxl");
      expect([...f.declared]).toEqual([
        [JSON.stringify(["srv0000001", "loras", "a.safetensors"]), "sdxl"],
      ]);
      expect(await f.entry.declaredModelFamily?.("loras", "a.safetensors")).toBe("sdxl");
      await expect(
        f.entry.declareModelFamily?.("loras", "a.safetensors", "refused"),
      ).rejects.toThrow("There is no such model family.");
      await f.entry.declareModelFamily?.("loras", "a.safetensors", null);
      expect(await f.entry.declaredModelFamily?.("loras", "a.safetensors")).toBeNull();
      expect(f.opened()).toBe(0);
    }
  });

  it("has only the node catalog on a kind without model files or a run history", () => {
    const { entry } = setup("cloud");
    expect(typeof entry.nodeCatalog).toBe("function");
    expect("listModelFiles" in entry).toBe(false);
    expect("modelFileMetadata" in entry).toBe(false);
    expect("listRuns" in entry).toBe(false);
    expect("listSavedWorkflows" in entry).toBe(false);
    expect("readSavedWorkflow" in entry).toBe(false);
  });

  it("scrubs what a server repeats of its key in the answers of its lookups", async () => {
    const f = setup();
    f.backend.catalog = {
      ...CATALOG,
      [`Leaky${SECRET}`]: {
        input: { required: { text: ["STRING", { default: `two  spaces ${SECRET}` }] } },
        output: [],
        display_name: `Leaky ${SECRET}`,
        description: "two  spaces, no secret",
      },
    };
    f.backend.listModels = () =>
      Promise.resolve([`a  b.safetensors`, `leak-${SECRET}.safetensors`]);
    f.backend.modelMetadata = () => Promise.resolve({ [`k${SECRET}`]: `v ${SECRET}` });
    f.backend.listHistory = () =>
      Promise.resolve([
        {
          promptId: "run-1",
          graph: { "1": { class_type: "SaveImage", inputs: { filename_prefix: SECRET } } },
          outputs: [],
          status: "succeeded",
        },
      ]);
    const catalog = await f.entry.nodeCatalog?.();
    const files = await f.entry.listModelFiles?.("loras");
    const metadata = await f.entry.modelFileMetadata?.("loras", "a.safetensors");
    const runs = await f.entry.listRuns?.(5);
    for (const answer of [catalog, files, metadata, runs]) {
      expect(JSON.stringify(answer)).not.toContain(SECRET);
    }
    // Only the strings that held the secret changed: the rest is as the server gave it.
    expect(files).toEqual(["a  b.safetensors", "leak-[redacted].safetensors"]);
    expect(metadata).toEqual({ "k[redacted]": "v [redacted]" });
    expect(runs?.[0]?.graph["1"]?.inputs).toEqual({ filename_prefix: "[redacted]" });
    expect(catalog?.["Leaky[redacted]"]).toMatchObject({
      display_name: "Leaky [redacted]",
      description: "two  spaces, no secret",
    });
    expect(catalog?.["LoadImage"]).toEqual(CATALOG["LoadImage"]);
    // `validate` reads the same scrubbed catalog.
    expect(JSON.stringify(await f.entry.validate({ graph: {}, media: [] }))).not.toContain(SECRET);
  });

  it("scrubs a lookup's failure", async () => {
    const f = setup();
    f.backend.listModels = () => Promise.reject(new ComfyError(`no models ${SECRET}`));
    const error = await f.entry.listModelFiles?.("loras").then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(asError(error, Error).message).not.toContain(SECRET);
  });
});

describe("run", () => {
  it("runs a graph on the server the entry names, opening it once the iteration starts", async () => {
    const f = setup();
    f.backend.onQueued = (run) => {
      f.backend.settle(run, { state: "succeeded", files: [] });
    };
    const dir = mkdtempSync(join(tmpdir(), "cs-dsh-test-entry-"));
    dirs.push(dir);
    const events = f.entry.run(
      { graph: { "1": { class_type: "SaveImage", inputs: {} } }, media: [] },
      { dir, assets: { get: () => ({ mime: "", name: "" }), read: () => new Uint8Array() } },
    );
    expect(f.opened()).toBe(0);
    const seen: GraphRunEvent[] = [];
    for await (const event of events) seen.push(event);
    expect(seen.map((event) => event.kind)).toEqual(["queued", "done"]);
    expect(f.opened()).toBe(1);
  });
});

describe("resume", () => {
  it("follows a run queued earlier on the server the entry names, opening it once the iteration starts", async () => {
    const f = setup();
    f.backend.serve("out.png", Uint8Array.from([1]));
    f.backend.settle("earlier", {
      state: "succeeded",
      files: [{ nodeId: "2", filename: "out.png", subfolder: "", type: "output" }],
    });
    const dir = mkdtempSync(join(tmpdir(), "cs-dsh-test-entry-"));
    dirs.push(dir);
    const events = f.entry.resume?.("earlier", {
      dir,
      assets: { get: () => ({ mime: "", name: "" }), read: () => new Uint8Array() },
    });
    expect(f.opened()).toBe(0);
    const seen: GraphRunEvent[] = [];
    for await (const event of events ?? []) seen.push(event);
    expect(seen.map((event) => event.kind)).toEqual(["output", "done"]);
    expect(f.opened()).toBe(1);
  });
});
