/**
 * The run of the Comfy provider against an in-memory backend, one test per sentence of the catalog contract
 * (`CatalogEntry` of `@cs/catalog/types`) and of `docs/PLAN_4-2.md` "실행". No test opens a network connection.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestRejected, type Graph, type GraphRequest, type GraphRunEvent } from "@cs/catalog";
import type { RunOptions } from "@cs/catalog/types";
import { ComfyError, ComfyUnknownJobError, ComfyValidationError } from "@cs/comfy/backend";
import { afterEach, describe, expect, it } from "vitest";
import { backendLike, FakeBackend, outputFile } from "./testing/fake-backend.ts";
import { asError, defined, standIn } from "./testing/support.ts";
import {
  follow,
  LOST_RUN_MESSAGE,
  pollInterval,
  resumeGraph,
  runGraph,
  safeFileName,
  uploadName,
  type RunTimings,
} from "./run.ts";
import { MESSAGE_CHARS } from "./text.ts";

type AssetId = GraphRequest["media"][number]["asset"];

const TIMINGS: RunTimings = {
  pollFirstMs: 5,
  pollMaxMs: 10,
  pollRampMs: 100,
  pollRetryMs: 5,
  unreachableMs: 60,
  cancelWaitMs: 80,
  lostCheckEvery: 3,
};

/** The secret the tests' server holds; the scrubber replaces it. */
const SECRET = "cs-test-secret-key";
const scrub = (text: string): string => text.replaceAll(SECRET, "[redacted]").replace(/\s+/g, " ");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** @returns a new empty directory for a run's outputs. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-dsh-test-provider-"));
  dirs.push(dir);
  return dir;
}

/** The graph of the tests: a node `1` that loads an image and a node `2` that saves one. */
function graphOf(): Graph {
  return {
    "1": { class_type: "LoadImage", inputs: { image: "placeholder.png" } },
    "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "cs" } },
  };
}

/** An asset reader that holds a few assets in memory. */
function memoryAssets(
  items: Record<string, { name: string; mime: string; bytes: Uint8Array; size?: number }> = {},
): RunOptions["assets"] {
  const lookup = (asset: AssetId) => {
    const item = items[asset];
    if (item === undefined) throw new Error(`unknown asset ${asset}`);
    return item;
  };
  return {
    get: (asset) => {
      const item = lookup(asset);
      return {
        mime: item.mime,
        name: item.name,
        ...(item.size === undefined ? {} : { size_bytes: item.size }),
      };
    },
    read: (asset) => lookup(asset).bytes,
  };
}

const ASSET = standIn<AssetId>("abcdef0123456789abcdef0123456789");

interface Setup {
  backend?: FakeBackend;
  request?: GraphRequest;
  signal?: AbortSignal;
  assets?: RunOptions["assets"];
  timings?: Partial<RunTimings>;
}

/** Start a run on a fake backend; nothing happens until it is iterated. */
function start(setup: Setup = {}) {
  const backend = setup.backend ?? new FakeBackend();
  const dir = scratch();
  const logs: string[] = [];
  let opened = 0;
  const events = runGraph(
    () => {
      opened += 1;
      return Promise.resolve({ backend, scrub });
    },
    setup.request ?? { graph: graphOf(), media: [] },
    {
      dir,
      assets: setup.assets ?? memoryAssets(),
      ...(setup.signal === undefined ? {} : { signal: setup.signal }),
    },
    {
      timings: { ...TIMINGS, ...setup.timings },
      log: (message) => {
        logs.push(message);
      },
    },
  );
  return { backend, dir, logs, events, opened: () => opened };
}

/** Resume a run on a fake backend that has `knows`; nothing happens until it is iterated. */
function resume(run: string, setup: Omit<Setup, "request" | "assets"> = {}) {
  const backend = setup.backend ?? new FakeBackend({ knows: true });
  const dir = scratch();
  const logs: string[] = [];
  let opened = 0;
  const events = resumeGraph(
    () => {
      opened += 1;
      return Promise.resolve({ backend, scrub });
    },
    run,
    { dir, ...(setup.signal === undefined ? {} : { signal: setup.signal }) },
    {
      timings: { ...TIMINGS, ...setup.timings },
      log: (message) => {
        logs.push(message);
      },
    },
  );
  return { backend, dir, logs, events, opened: () => opened };
}

/**
 * Iterate a run to its end.
 * @param events - the run.
 * @param onEvent - sees each event as it comes, before the next is asked for.
 * @returns the events and the error the run rejected with, if any.
 */
async function drain(
  events: AsyncIterable<GraphRunEvent>,
  onEvent?: (event: GraphRunEvent) => void | Promise<void>,
): Promise<{ events: GraphRunEvent[]; error: unknown }> {
  const seen: GraphRunEvent[] = [];
  try {
    for await (const event of events) {
      seen.push(event);
      await onEvent?.(event);
    }
    return { events: seen, error: null };
  } catch (error) {
    return { events: seen, error };
  }
}

/** @returns the kinds of the events. */
function kinds(events: GraphRunEvent[]): string[] {
  return events.map((event) => event.kind);
}

/** Settle every run the backend takes with `result` at once. */
function settleOnQueue(backend: FakeBackend, result: Parameters<FakeBackend["settle"]>[1]): void {
  backend.onQueued = (run) => {
    backend.settle(run, result);
  };
}

/** @returns a promise that resolves after `ms`. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("before submitting", () => {
  it("does nothing until it is iterated", async () => {
    const run = start();
    await sleep(20);
    expect(run.opened()).toBe(0);
    expect(run.backend.queued).toEqual([]);
  });

  it("submits nothing, and opens no server, when the signal was aborted before the iteration", async () => {
    const controller = new AbortController();
    controller.abort(new Error("stopped early"));
    const run = start({ signal: controller.signal });

    const { events, error } = await drain(run.events);

    expect(events).toEqual([]);
    expect(asError(error, Error).message).toBe("stopped early");
    expect(error).not.toBeInstanceOf(RequestRejected);
    expect(run.opened()).toBe(0);
    expect(run.backend.queued).toEqual([]);
  });

  it("refuses a media input whose node the graph does not have, before any upload", async () => {
    const assets = memoryAssets({
      [ASSET]: { name: "in.png", mime: "image/png", bytes: Uint8Array.from([1]) },
    });
    const run = start({
      assets,
      request: {
        graph: graphOf(),
        media: [
          { node: "1", input: "image", asset: ASSET },
          { node: "9", input: "image", asset: ASSET },
        ],
      },
    });

    const { events, error } = await drain(run.events);

    expect(events).toEqual([]);
    expect(asError(error, RequestRejected).problems).toEqual([
      "The graph has no node 9 for a media input.",
    ]);
    expect(run.backend.uploads).toEqual([]);
    expect(run.backend.queued).toEqual([]);
  });

  it("refuses an asset larger than 512 MB", async () => {
    const assets = memoryAssets({
      [ASSET]: {
        name: "huge.png",
        mime: "image/png",
        bytes: Uint8Array.from([1]),
        size: 512 * 1024 * 1024 + 1,
      },
    });
    const run = start({
      assets,
      request: { graph: graphOf(), media: [{ node: "1", input: "image", asset: ASSET }] },
    });

    const { error } = await drain(run.events);

    expect(asError(error, RequestRejected).message).toContain("larger than 512 MB");
    expect(run.backend.uploads).toEqual([]);
  });
});

describe("submitting", () => {
  it("rejects with RequestRejected and its problems when the server refuses the graph (HTTP 400)", async () => {
    const backend = new FakeBackend();
    backend.refuse = new ComfyError(
      `노드 4 CheckpointLoaderSimple: Value not in list (${SECRET})\n노드 5 KSampler: bad`,
      400,
    );
    const run = start({ backend });

    const { events, error } = await drain(run.events);

    expect(events).toEqual([]);
    expect(asError(error, RequestRejected).problems).toEqual([
      "노드 4 CheckpointLoaderSimple: Value not in list ([redacted])",
      "노드 5 KSampler: bad",
    ]);
  });

  it("refuses a graph the server queued with node errors, and takes the queued part off the server", async () => {
    const backend = new FakeBackend();
    backend.refuse = new ComfyValidationError("노드 9 SaveImage: bad", undefined, "partial-1");
    const run = start({ backend });

    const { events, error } = await drain(run.events);

    expect(events).toEqual([]);
    expect(asError(error, RequestRejected).problems).toEqual(["노드 9 SaveImage: bad"]);
    expect(backend.cancelled).toEqual(["partial-1"]);
  });

  it("rejects with a plain Error when the server cannot be reached", async () => {
    const backend = new FakeBackend();
    backend.refuse = new ComfyError(`ComfyUI 서버에 연결할 수 없습니다 (${SECRET})`);
    const run = start({ backend });

    const { error } = await drain(run.events);

    expect(error).not.toBeInstanceOf(RequestRejected);
    expect(asError(error, Error).message).toContain("ComfyUI 서버에 연결할 수 없습니다");
    expect(asError(error, Error).message).not.toContain(SECRET);
  });

  it("uploads each media input under a name made from its asset, and never changes the request's graph", async () => {
    const backend = new FakeBackend();
    settleOnQueue(backend, { state: "succeeded", files: [] });
    const bytes = Uint8Array.from([1, 2, 3]);
    const request: GraphRequest = {
      graph: graphOf(),
      media: [{ node: "1", input: "image", asset: ASSET }],
    };
    const before = structuredClone(request);
    const run = start({
      backend,
      request,
      assets: memoryAssets({ [ASSET]: { name: "photo.JPG", mime: "image/jpeg", bytes } }),
    });

    const { events, error } = await drain(run.events);

    expect(error).toBeNull();
    expect(backend.uploads).toEqual([
      { name: "cs_abcdef0123456789.jpg", type: "image/jpeg", overwrite: true, bytes },
    ]);
    const queued = defined(events.find((event) => event.kind === "queued"));
    expect(queued).toMatchObject({ kind: "queued", run: "run-1" });
    if (queued.kind !== "queued") throw new Error("not queued");
    expect(queued.graph["1"]?.inputs["image"]).toBe("uploaded/cs_abcdef0123456789.jpg");
    expect(backend.queued[0]?.graph).toEqual(queued.graph);
    expect(request).toEqual(before);
  });

  it("names an upload from the media type when the asset's name has no extension", () => {
    expect(uploadName("0123456789abcdef0123", "pasted", "image/webp")).toBe(
      "cs_0123456789abcdef.webp",
    );
    expect(uploadName("ab", "pasted", "video/x-matroska")).toBe("cs_ab.bin");
  });

  it("uploads from disk via assets.path without calling assets.read, and slices subarray views without surrounding bytes", async () => {
    const dir = scratch();
    const diskPath = join(dir, "disk.png");
    const diskBytes = Uint8Array.from([9, 8, 7, 6]);
    writeFileSync(diskPath, diskBytes);
    let readCalls = 0;
    const diskBackend = new FakeBackend();
    settleOnQueue(diskBackend, { state: "succeeded", files: [] });
    const diskRun = start({
      backend: diskBackend,
      request: { graph: graphOf(), media: [{ node: "1", input: "image", asset: ASSET }] },
      assets: {
        get: () => ({ mime: "image/png", name: "disk.png" }),
        read: () => {
          readCalls += 1;
          return new Uint8Array();
        },
        path: () => diskPath,
      },
    });
    expect((await drain(diskRun.events)).error).toBeNull();
    expect(readCalls).toBe(0);
    expect(diskBackend.uploads).toEqual([
      { name: "cs_abcdef0123456789.png", type: "image/png", overwrite: true, bytes: diskBytes },
    ]);

    // When `path` returns null or is absent, a subarray over a larger buffer uploads only the slice.
    const backing = Uint8Array.from([10, 20, 30, 40, 50, 60]);
    const slice = backing.subarray(2, 5);
    const memBackend = new FakeBackend();
    settleOnQueue(memBackend, { state: "succeeded", files: [] });
    const memRun = start({
      backend: memBackend,
      request: { graph: graphOf(), media: [{ node: "1", input: "image", asset: ASSET }] },
      assets: {
        get: () => ({ mime: "image/png", name: "slice.png" }),
        read: () => slice,
        path: () => null,
      },
    });
    expect((await drain(memRun.events)).error).toBeNull();
    expect(memBackend.uploads).toEqual([
      {
        name: "cs_abcdef0123456789.png",
        type: "image/png",
        overwrite: true,
        bytes: Uint8Array.from([30, 40, 50]),
      },
    ]);
  });

  it("rejects with a scrubbed Error when an upload fails", async () => {
    const backend = new FakeBackend();
    backend.uploadError = new ComfyError(`upload failed for Bearer ${SECRET}`, 500);
    const run = start({
      backend,
      request: { graph: graphOf(), media: [{ node: "1", input: "image", asset: ASSET }] },
      assets: memoryAssets({
        [ASSET]: { name: "in.png", mime: "image/png", bytes: Uint8Array.from([1]) },
      }),
    });

    const { error } = await drain(run.events);

    expect(error).not.toBeInstanceOf(RequestRejected);
    expect(asError(error, Error).message).not.toContain(SECRET);
    expect(backend.queued).toEqual([]);
  });
});

describe("a run that succeeds", () => {
  it("yields queued, the outputs written in full into the directory, then done", async () => {
    const backend = new FakeBackend({ extras: true });
    const first = Uint8Array.from([137, 80, 78, 71, 1]);
    const second = Uint8Array.from([137, 80, 78, 71, 2]);
    backend.serve("cs_00001_.png", first);
    backend.serve("cs_00002_.webm", second);
    settleOnQueue(backend, {
      state: "succeeded",
      files: [outputFile("2", "cs_00001_.png"), outputFile("7", "cs_00002_.webm")],
    });
    const run = start({ backend });
    const contents: Uint8Array[] = [];

    const { events, error } = await drain(run.events, (event) => {
      // Complete when it is yielded.
      if (event.kind === "output") contents.push(Uint8Array.from(readFileSync(event.path)));
    });

    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["queued", "output", "output", "done"]);
    expect(events[1]).toMatchObject({
      kind: "output",
      node: "2",
      name: "cs_00001_.png",
      mime: "image/png",
      preview: false,
    });
    expect(events[2]).toMatchObject({ node: "7", name: "cs_00002_.webm", mime: "video/webm" });
    expect(contents).toEqual([first, second]);
    expect(readdirSync(run.dir).toSorted()).toHaveLength(2);
    expect(backend.released).toEqual([
      {
        run: "run-1",
        files: [outputFile("2", "cs_00001_.png"), outputFile("7", "cs_00002_.webm")],
      },
    ]);
    expect(backend.cancelled).toEqual([]);
  });

  it("gives two outputs of the same name two files, and writes over no file the directory holds", async () => {
    const backend = new FakeBackend();
    backend.serve("same.png", Uint8Array.from([1]));
    settleOnQueue(backend, {
      state: "succeeded",
      files: [
        { nodeId: "2", filename: "same.png", subfolder: "a", type: "output" },
        { nodeId: "3", filename: "same.png", subfolder: "b", type: "output" },
      ],
    });
    const run = start({ backend });
    writeFileSync(join(run.dir, "1-same.png"), "the caller's");

    const { events, error } = await drain(run.events);

    expect(error).toBeNull();
    const paths = events.flatMap((event) => (event.kind === "output" ? [event.path] : []));
    expect(new Set(paths).size).toBe(2);
    for (const path of paths) expect(path.startsWith(run.dir)).toBe(true);
    expect(readFileSync(join(run.dir, "1-same.png"), "utf8")).toBe("the caller's");
  });

  it("yields the temporary outputs as previews only when the run saved none", async () => {
    const backend = new FakeBackend();
    backend.serve("preview.png", Uint8Array.from([1]));
    backend.serve("saved.png", Uint8Array.from([2]));
    const onlyTemp = start({ backend });
    settleOnQueue(backend, { state: "succeeded", files: [outputFile("3", "preview.png", "temp")] });
    const temp = await drain(onlyTemp.events);
    expect(temp.events.filter((event) => event.kind === "output")).toEqual([
      expect.objectContaining({ name: "preview.png", preview: true }),
    ]);

    settleOnQueue(backend, {
      state: "succeeded",
      files: [outputFile("3", "preview.png", "temp"), outputFile("2", "saved.png")],
    });
    const both = await drain(start({ backend }).events);
    expect(both.events.filter((event) => event.kind === "output")).toEqual([
      expect.objectContaining({ name: "saved.png", preview: false }),
    ]);
  });

  it("leaves out an output it cannot download, and fails when it can download none", async () => {
    const backend = new FakeBackend({ extras: true });
    backend.serve("kept.png", Uint8Array.from([1]));
    settleOnQueue(backend, {
      state: "succeeded",
      files: [outputFile("2", "lost.png"), outputFile("2", "kept.png")],
    });
    const partial = start({ backend });
    const some = await drain(partial.events);
    expect(some.error).toBeNull();
    expect(kinds(some.events)).toEqual(["queued", "output", "done"]);
    expect(partial.logs.join(" ")).toContain("could not be downloaded");
    // Something is missing: the server's copy stays.
    expect(backend.released).toEqual([]);

    settleOnQueue(backend, { state: "succeeded", files: [outputFile("2", "lost.png")] });
    const none = await drain(start({ backend }).events);
    expect(kinds(none.events)).toEqual(["queued"]);
    expect(asError(none.error, Error).message).toContain("could not be downloaded");
  });

  it("finishes by polling alone when the backend has no socket", async () => {
    const backend = new FakeBackend();
    backend.onQueued = (run) => {
      setTimeout(() => {
        backend.settle(run, { state: "succeeded", files: [] });
      }, 30);
    };
    const { events, error } = await drain(start({ backend }).events);
    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["queued", "done"]);
    expect(backend.polls).toBeGreaterThan(1);
  });

  it("yields the progress a polled backend reports, once per change", async () => {
    const backend = new FakeBackend();
    let polls = 0;
    backend.onPoll = (run) => {
      polls += 1;
      const progress = { node: "5", value: polls < 3 ? 1 : 2, max: 4 };
      backend.settle(
        run,
        polls < 5 ? { state: "pending", progress } : { state: "succeeded", files: [] },
      );
    };
    const { events, error } = await drain(start({ backend }).events);
    expect(error).toBeNull();
    expect(events.filter((event) => event.kind === "progress")).toEqual([
      { kind: "progress", node: "5", value: 1, max: 4 },
      { kind: "progress", node: "5", value: 2, max: 4 },
    ]);
  });
});

describe("the progress socket", () => {
  it("turns the frames of the run into progress, including those before the run ID was known", async () => {
    const backend = new FakeBackend({ socket: true });
    backend.onQueued = (run) => {
      // An idle server starts the run before it answers the submission.
      const socket = defined(backend.sockets.values().next().value);
      socket.send({ type: "execution_start", data: { prompt_id: run } });
      socket.send({ type: "executing", data: { node: "3", prompt_id: run } });
      socket.send({ type: "executing", data: { node: "9", prompt_id: "someone-else" } });
    };
    const run = start({ backend, timings: { pollFirstMs: 10_000, pollMaxMs: 10_000 } });
    const { events, error } = await drain(run.events, (event) => {
      if (event.kind !== "queued") return;
      const socket = defined(backend.lastSocket());
      socket.send({ type: "progress", data: { value: 2, max: 20, prompt_id: event.run } });
      backend.settle(event.run, { state: "succeeded", files: [] });
      // The server says it ended: the run polls at once instead of in ten seconds.
      socket.send({ type: "execution_success", data: { prompt_id: event.run } });
    });

    expect(error).toBeNull();
    expect(events).toEqual([
      expect.objectContaining({ kind: "queued" }),
      { kind: "progress", node: "3", value: null, max: null },
      { kind: "progress", node: "3", value: 2, max: 20 },
      { kind: "done" },
    ]);
    expect(defined(backend.lastSocket()).closed).toBe(true);
  });

  it("finishes by polling when the socket errors and closes mid-run", async () => {
    const backend = new FakeBackend({ socket: true });
    const run = start({ backend });
    const { events, error } = await drain(run.events, (event) => {
      if (event.kind !== "queued") return;
      const socket = defined(backend.lastSocket());
      socket.fail();
      socket.dispatchEvent(new Event("close"));
      setTimeout(() => {
        backend.settle(event.run, { state: "succeeded", files: [] });
      }, 20);
    });
    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["queued", "done"]);
  });

  it("finishes by polling when the socket cannot be opened", async () => {
    const backend = new FakeBackend({ socket: true, socketThrows: true });
    settleOnQueue(backend, { state: "succeeded", files: [] });
    const run = start({ backend });
    const { events, error } = await drain(run.events);
    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["queued", "done"]);
    expect(run.logs.join(" ")).toContain("polling only");
  });
});

describe("a run that fails", () => {
  it("rejects after queued with the server's reason, scrubbed and cut", async () => {
    const backend = new FakeBackend();
    settleOnQueue(backend, {
      state: "failed",
      error: `KSampler: out of memory at ${SECRET} ${"x".repeat(3000)}`,
    });
    const { events, error } = await drain(start({ backend }).events);

    expect(kinds(events)).toEqual(["queued"]);
    const message = asError(error, Error).message;
    expect(error).not.toBeInstanceOf(RequestRejected);
    expect(message.startsWith("KSampler: out of memory at [redacted]")).toBe(true);
    expect(message).not.toContain(SECRET);
    expect(Array.from(message).length).toBe(MESSAGE_CHARS);
  });

  it("rejects when someone else interrupted the run on the server", async () => {
    const backend = new FakeBackend();
    settleOnQueue(backend, { state: "interrupted" });
    const { error } = await drain(start({ backend }).events);
    expect(asError(error, Error).message).toContain("interrupted");
    expect(backend.cancelled).toEqual([]);
  });

  it("rides out polls that fail for a while, and fails once the server stays away", async () => {
    const backend = new FakeBackend();
    backend.pollError = new ComfyError(`ComfyUI 서버 응답 시간이 초과되었습니다 ${SECRET}`);
    backend.onQueued = (run) => {
      setTimeout(() => {
        backend.pollError = null;
        backend.settle(run, { state: "succeeded", files: [] });
      }, 20);
    };
    const brief = await drain(start({ backend }).events);
    expect(brief.error).toBeNull();

    backend.onQueued = null;
    backend.pollError = new ComfyError(`ComfyUI 서버 응답 시간이 초과되었습니다 ${SECRET}`);
    const long = await drain(start({ backend }).events);
    expect(kinds(long.events)).toEqual(["queued"]);
    expect(asError(long.error, Error).message).toContain("stopped answering");
    expect(asError(long.error, Error).message).not.toContain(SECRET);
    // The run's end is not known: the server is asked to stop it.
    expect(backend.cancelled).toEqual(["run-2"]);
  });
});

/** Run until queued, then abort with `reason`; `afterAbort` sees the run ID right after the abort. */
async function stopAfterQueued(
  backend: FakeBackend,
  reason: unknown = new Error("stopped by the user"),
  afterAbort?: (run: string) => void,
) {
  const controller = new AbortController();
  const run = start({ backend, signal: controller.signal });
  const began = Date.now();
  const result = await drain(run.events, (event) => {
    if (event.kind !== "queued") return;
    controller.abort(reason);
    afterAbort?.(event.run);
  });
  return { ...result, ms: Date.now() - began, run };
}

describe("a stop", () => {
  it("rejects with the signal's reason when the server cancelled the run, after one cancel", async () => {
    const backend = new FakeBackend();
    backend.cancelAnswer = "canceled";
    const { events, error } = await stopAfterQueued(backend);
    expect(kinds(events)).toEqual(["queued"]);
    expect(asError(error, Error).message).toBe("stopped by the user");
    expect(backend.cancelled).toEqual(["run-1"]);
  });

  it("rejects with an Error when the signal's reason is not one", async () => {
    const backend = new FakeBackend();
    const { error } = await stopAfterQueued(backend, "a string");
    expect(asError(error, Error).message).toBe("The run was stopped.");
  });

  it("yields the outputs and done when the server had already finished the run", async () => {
    const backend = new FakeBackend();
    backend.cancelAnswer = "finished";
    backend.serve("out.png", Uint8Array.from([1]));
    const { events, error } = await stopAfterQueued(backend, undefined, (run) => {
      backend.settle(run, { state: "succeeded", files: [outputFile("2", "out.png")] });
    });
    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["queued", "output", "done"]);
    expect(backend.cancelled).toEqual(["run-1"]);
  });

  it("waits for the end of a running run: done when it finished, a rejection when it was interrupted", async () => {
    const finishing = new FakeBackend();
    finishing.cancelAnswer = "running";
    const finished = await stopAfterQueued(finishing, undefined, (run) => {
      setTimeout(() => {
        finishing.settle(run, { state: "succeeded", files: [] });
      }, 20);
    });
    expect(finished.error).toBeNull();
    expect(kinds(finished.events)).toEqual(["queued", "done"]);

    const interrupted = new FakeBackend();
    interrupted.cancelAnswer = "running";
    const stopped = await stopAfterQueued(interrupted, undefined, (run) => {
      setTimeout(() => {
        interrupted.settle(run, { state: "interrupted" });
      }, 20);
    });
    expect(asError(stopped.error, Error).message).toBe("stopped by the user");
    expect(stopped.ms).toBeLessThan(TIMINGS.cancelWaitMs);
    expect(interrupted.cancelled).toEqual(["run-1"]);
  });

  it("rejects once the cancel wait is over when the running run's end stays unknown", async () => {
    const backend = new FakeBackend();
    backend.cancelAnswer = "running";
    const { error, ms } = await stopAfterQueued(backend);
    expect(asError(error, Error).message).toBe("stopped by the user");
    expect(ms).toBeGreaterThanOrEqual(TIMINGS.cancelWaitMs - 5);
    expect(backend.cancelled).toEqual(["run-1"]);
  });

  it("keeps following when the cancel throws, and rejects after the wait", async () => {
    const backend = new FakeBackend();
    backend.cancelAnswer = new ComfyError(`queue unreadable ${SECRET}`);
    const { error, ms, run } = await stopAfterQueued(backend);
    expect(asError(error, Error).message).toBe("stopped by the user");
    expect(ms).toBeGreaterThanOrEqual(TIMINGS.cancelWaitMs - 5);
    expect(backend.cancelled).toEqual(["run-1"]);
    expect(run.logs.join(" ")).not.toContain(SECRET);
  });

  it("goes on to the end state when the run was aborted while it was being submitted", async () => {
    const backend = new FakeBackend();
    const controller = new AbortController();
    backend.onQueued = () => {
      controller.abort(new Error("stopped while submitting"));
    };
    const run = start({ backend, signal: controller.signal });
    const { events, error } = await drain(run.events);
    expect(kinds(events)).toEqual(["queued"]);
    expect(asError(error, Error).message).toBe("stopped while submitting");
    expect(backend.cancelled).toEqual(["run-1"]);
  });
});

describe("ending the iteration early", () => {
  it("cancels once, without waiting, when the caller leaves right after queued", async () => {
    const backend = new FakeBackend({ socket: true });
    backend.cancelAnswer = "running";
    const run = start({ backend });
    const began = Date.now();
    for await (const event of run.events) {
      expect(event.kind).toBe("queued");
      break;
    }
    expect(Date.now() - began).toBeLessThan(TIMINGS.cancelWaitMs);
    expect(backend.cancelled).toEqual(["run-1"]);
    expect(defined(backend.lastSocket()).closed).toBe(true);
  });

  it("cancels a run that has not finished when the caller leaves after a progress event", async () => {
    const backend = new FakeBackend();
    backend.onPoll = (run) => {
      backend.settle(run, { state: "pending", progress: { node: "2", value: 1, max: 2 } });
    };
    const run = start({ backend });
    for await (const event of run.events) {
      if (event.kind === "progress") break;
    }
    expect(backend.cancelled).toEqual(["run-1"]);
  });

  it("cancels nothing and writes nothing more when the caller leaves after an output of a finished run", async () => {
    const backend = new FakeBackend({ extras: true });
    backend.serve("a.png", Uint8Array.from([1]));
    backend.serve("b.png", Uint8Array.from([2]));
    settleOnQueue(backend, {
      state: "succeeded",
      files: [outputFile("2", "a.png"), outputFile("2", "b.png")],
    });
    const run = start({ backend });
    for await (const event of run.events) {
      if (event.kind === "output") break;
    }
    await sleep(30);
    expect(readdirSync(run.dir)).toEqual(["1-a.png"]);
    expect(backend.cancelled).toEqual([]);
    expect(backend.released).toEqual([]);
  });
});

describe("follow", () => {
  it("follows a run accepted earlier, with the events after queued", async () => {
    const backend = new FakeBackend();
    backend.serve("out.png", Uint8Array.from([1]));
    backend.settle("earlier", { state: "succeeded", files: [outputFile("4", "out.png")] });
    const dir = scratch();
    const { events, error } = await drain(
      follow({ backend, scrub }, "earlier", { dir }, { timings: TIMINGS, log: () => undefined }),
    );
    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["output", "done"]);
  });
});

describe("resume", () => {
  it("yields the outputs and done of a run that finished while nobody followed it, polling at once", async () => {
    const backend = new FakeBackend({ knows: true, extras: true });
    backend.serve("out.png", Uint8Array.from([1]));
    backend.settle("earlier", { state: "succeeded", files: [outputFile("4", "out.png")] });
    const run = resume("earlier", { backend, timings: { pollFirstMs: 10_000 } });
    expect(run.opened()).toBe(0);

    const { events, error } = await drain(run.events);

    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["output", "done"]);
    expect(events[0]).toMatchObject({ kind: "output", node: "4", name: "out.png" });
    expect(run.opened()).toBe(1);
    expect(backend.polls).toBe(1);
    // A finished run is never asked about.
    expect(backend.asked).toEqual([]);
    expect(backend.cancelled).toEqual([]);
    expect(backend.released).toHaveLength(1);
  });

  it("follows a run that is still going to its end, asking at its first poll whether the server has it", async () => {
    const backend = new FakeBackend({ knows: true });
    setTimeout(() => {
      backend.settle("earlier", { state: "succeeded", files: [] });
    }, 30);
    const { events, error } = await drain(resume("earlier", { backend }).events);
    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["done"]);
    expect(backend.asked[0]).toBe("earlier");
    expect(backend.cancelled).toEqual([]);
  });

  it("rejects a run the server no longer has, after two answers, and sends no cancel", async () => {
    const backend = new FakeBackend({ knows: true });
    backend.forget("earlier");
    const { events, error } = await drain(resume("earlier", { backend }).events);
    expect(events).toEqual([]);
    expect(error).not.toBeInstanceOf(RequestRejected);
    expect(asError(error, Error).message).toBe(LOST_RUN_MESSAGE);
    // The first poll, then the third.
    expect(backend.asked).toEqual(["earlier", "earlier"]);
    await sleep(20);
    expect(backend.cancelled).toEqual([]);
  });

  it("rejects with the opening failure when the server cannot be opened", async () => {
    const events = resumeGraph(
      () => Promise.reject(new Error("The server is not registered.")),
      "earlier",
      { dir: scratch() },
      { timings: TIMINGS, log: () => undefined },
    );
    const { error } = await drain(events);
    expect(asError(error, Error).message).toBe(
      "The ComfyUI server could not be opened: The server is not registered.",
    );
  });
});

/**
 * Resume `earlier`, and abort at its first poll, which still answers "not finished yet"; `afterAbort` runs once that
 * poll has answered.
 */
async function stopResumed(backend: FakeBackend, afterAbort?: () => void) {
  const controller = new AbortController();
  backend.onPoll = () => {
    if (controller.signal.aborted) return;
    controller.abort(new Error("stopped by the user"));
    if (afterAbort !== undefined) setTimeout(afterAbort, 0);
  };
  const began = Date.now();
  const result = await drain(resume("earlier", { backend, signal: controller.signal }).events);
  return { ...result, ms: Date.now() - began };
}

describe("a stop of a resumed run", () => {
  it("rejects with the signal's reason when the server cancelled the run, after one cancel", async () => {
    const backend = new FakeBackend({ knows: true });
    backend.cancelAnswer = "canceled";
    const { events, error } = await stopResumed(backend);
    expect(events).toEqual([]);
    expect(asError(error, Error).message).toBe("stopped by the user");
    expect(backend.cancelled).toEqual(["earlier"]);
  });

  it("yields the outputs and done when the server had already finished the run", async () => {
    const backend = new FakeBackend({ knows: true });
    backend.cancelAnswer = "finished";
    backend.serve("out.png", Uint8Array.from([1]));
    const { events, error } = await stopResumed(backend, () => {
      backend.settle("earlier", { state: "succeeded", files: [outputFile("2", "out.png")] });
    });
    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["output", "done"]);
    expect(backend.cancelled).toEqual(["earlier"]);
  });

  it("waits for the end of a running run: done when it finished, a rejection when it was interrupted", async () => {
    const finishing = new FakeBackend({ knows: true });
    finishing.cancelAnswer = "running";
    const finished = await stopResumed(finishing, () => {
      setTimeout(() => {
        finishing.settle("earlier", { state: "succeeded", files: [] });
      }, 20);
    });
    expect(finished.error).toBeNull();
    expect(kinds(finished.events)).toEqual(["done"]);

    const interrupted = new FakeBackend({ knows: true });
    interrupted.cancelAnswer = "running";
    const stopped = await stopResumed(interrupted, () => {
      setTimeout(() => {
        interrupted.settle("earlier", { state: "interrupted" });
      }, 20);
    });
    expect(asError(stopped.error, Error).message).toBe("stopped by the user");
    expect(stopped.ms).toBeLessThan(TIMINGS.cancelWaitMs);
    expect(interrupted.cancelled).toEqual(["earlier"]);
  });

  it("is a stop when the signal was aborted before the iteration: one cancel, then the server's answer", async () => {
    const controller = new AbortController();
    controller.abort(new Error("stopped before resuming"));

    const cancelled = new FakeBackend({ knows: true });
    const gone = resume("earlier", { backend: cancelled, signal: controller.signal });
    const stopped = await drain(gone.events);
    expect(stopped.events).toEqual([]);
    expect(asError(stopped.error, Error).message).toBe("stopped before resuming");
    expect(gone.opened()).toBe(1);
    expect(cancelled.cancelled).toEqual(["earlier"]);

    const done = new FakeBackend({ knows: true });
    done.cancelAnswer = "finished";
    done.serve("out.png", Uint8Array.from([1]));
    done.settle("earlier", { state: "succeeded", files: [outputFile("2", "out.png")] });
    const kept = await drain(
      resume("earlier", { backend: done, signal: controller.signal }).events,
    );
    expect(kept.error).toBeNull();
    expect(kinds(kept.events)).toEqual(["output", "done"]);
    expect(done.cancelled).toEqual(["earlier"]);
  });

  it("sends one cancel when the caller leaves early", async () => {
    const backend = new FakeBackend({ knows: true });
    backend.onPoll = (run) => {
      backend.settle(run, { state: "pending", progress: { node: "2", value: 1, max: 2 } });
    };
    for await (const event of resume("earlier", { backend }).events) {
      if (event.kind === "progress") break;
    }
    await sleep(20);
    expect(backend.cancelled).toEqual(["earlier"]);
  });
});

describe("a run the server loses", () => {
  it("rejects an ordinary run after two answers in a row that the server no longer has it, without a cancel", async () => {
    const backend = new FakeBackend({ knows: true });
    backend.onQueued = (run) => {
      backend.forget(run);
    };
    const run = start({ backend });
    const { events, error } = await drain(run.events);
    expect(kinds(events)).toEqual(["queued"]);
    expect(asError(error, Error).message).toBe(LOST_RUN_MESSAGE);
    // Every third unfinished poll asks; an ordinary run is not asked at its first.
    expect(backend.asked).toEqual(["run-1", "run-1"]);
    expect(backend.polls).toBe(2 * TIMINGS.lostCheckEvery);
    await sleep(20);
    expect(backend.cancelled).toEqual([]);
  });

  it("does not fail on answers that are not two false in a row", async () => {
    const backend = new FakeBackend({ knows: true });
    backend.knowsAnswers.push(false, true, false, true);
    backend.onPoll = (run) => {
      if (backend.asked.length >= 4) backend.settle(run, { state: "succeeded", files: [] });
    };
    const { events, error } = await drain(start({ backend }).events);
    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["queued", "done"]);
    expect(backend.asked).toHaveLength(4);
  });

  it("takes a question that fails for no answer: it neither fails the run nor breaks a row of false answers", async () => {
    const failing = new FakeBackend({ knows: true });
    failing.knowsAnswers.push(
      new ComfyError(`queue unreadable ${SECRET}`),
      new ComfyError("again"),
    );
    failing.onPoll = (run) => {
      if (failing.asked.length >= 2) failing.settle(run, { state: "succeeded", files: [] });
    };
    const kept = start({ backend: failing });
    const done = await drain(kept.events);
    expect(done.error).toBeNull();
    expect(kept.logs.join(" ")).toContain("could not tell whether it still has run run-1");
    expect(kept.logs.join(" ")).not.toContain(SECRET);

    const lost = new FakeBackend({ knows: true });
    lost.knowsAnswers.push(false, new ComfyError("queue unreadable"), false);
    const { error } = await drain(start({ backend: lost }).events);
    expect(asError(error, Error).message).toBe(LOST_RUN_MESSAGE);
    expect(lost.asked).toHaveLength(3);
  });

  it("ends as a stop when the run was stopped while the server was found to have lost it", async () => {
    const backend = new FakeBackend({ knows: true });
    backend.cancelAnswer = new ComfyError("queue unreadable");
    const controller = new AbortController();
    backend.onQueued = (run) => {
      backend.forget(run);
      controller.abort(new Error("stopped by the user"));
    };
    const run = start({ backend, signal: controller.signal, timings: { cancelWaitMs: 10_000 } });
    const { error } = await drain(run.events);
    expect(asError(error, Error).message).toBe("stopped by the user");
    expect(backend.asked).toEqual(["run-1", "run-1"]);
    expect(backend.cancelled).toEqual(["run-1"]);
  });
});

describe("each kind's backend (docs/archive/PLAN_4-3.md)", () => {
  const PNG = Uint8Array.from([137, 80, 78, 71]);

  it("cloud: progress from the socket, outputs collected, nothing to release, never asked whether it knows", async () => {
    const backend = backendLike("cloud");
    backend.serve("a.png", PNG);
    const run = start({ backend, timings: { pollFirstMs: 10_000, pollMaxMs: 10_000 } });
    const { events, error } = await drain(run.events, (event) => {
      if (event.kind !== "queued") return;
      const socket = defined(backend.lastSocket());
      socket.send({
        type: "progress",
        data: { value: 1, max: 2, node: "3", prompt_id: event.run },
      });
      backend.settle(event.run, { state: "succeeded", files: [outputFile("9", "a.png")] });
      socket.send({ type: "execution_success", data: { prompt_id: event.run } });
    });
    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["queued", "progress", "output", "done"]);
    expect(backend.releaseOutputs).toBeUndefined();
    expect(backend.knows).toBeUndefined();
  });

  it("cloud: a run whose status the server keeps pending is never ended as lost", async () => {
    const backend = backendLike("cloud");
    const controller = new AbortController();
    let polls = 0;
    backend.onPoll = () => {
      polls += 1;
      if (polls === 12) controller.abort(new Error("stopped by the user"));
    };
    const run = start({ backend, signal: controller.signal });
    const { error } = await drain(run.events);
    // Only the user's stop ended it: without `knows` a pending run is a slow one.
    expect(asError(error, Error).message).toBe("stopped by the user");
    expect(backend.cancelled).toEqual(["run-1"]);
  });

  it("cloud: rejects an unknown run after two 404 answers without cancelling or waiting unreachableMs", async () => {
    const backend = backendLike("cloud");
    backend.onQueued = (run) => {
      backend.forget(run);
    };
    const ordinary = start({ backend, timings: { unreachableMs: 60_000 } });
    const out = await drain(ordinary.events);
    expect(kinds(out.events)).toEqual(["queued"]);
    expect(asError(out.error, Error).message).toBe(LOST_RUN_MESSAGE);
    expect(backend.polls).toBe(2);
    expect(backend.cancelled).toEqual([]);

    const resumed = resume("fc-missing", {
      backend: backendLike("cloud"),
      timings: { unreachableMs: 60_000 },
    });
    const resumedOut = await drain(resumed.events);
    expect(resumedOut.events).toEqual([]);
    expect(asError(resumedOut.error, Error).message).toBe(LOST_RUN_MESSAGE);
    expect(resumed.backend.polls).toBe(2);
    expect(resumed.backend.cancelled).toEqual([]);
  });

  it("cloud: recovers from a single 404 and survives a transient error between two 404s", async () => {
    const recovering = backendLike("cloud");
    let firstPoll = true;
    recovering.onPoll = (id) => {
      if (firstPoll) {
        firstPoll = false;
        recovering.forget(id);
        return;
      }
      recovering.forgotten.delete(id);
      recovering.settle(id, { state: "succeeded", files: [] });
    };
    const done = await drain(start({ backend: recovering }).events);
    expect(done.error).toBeNull();
    expect(kinds(done.events)).toEqual(["queued", "done"]);

    const flaky = backendLike("cloud");
    let step = 0;
    flaky.onPoll = (id) => {
      step += 1;
      if (step === 1) {
        flaky.pollError = null;
        flaky.forget(id);
      } else if (step === 2) {
        flaky.pollError = new ComfyError("bad gateway", 502);
      } else {
        flaky.pollError = null;
        flaky.forget(id);
      }
    };
    const lost = await drain(start({ backend: flaky, timings: { unreachableMs: 60_000 } }).events);
    expect(asError(lost.error, Error).message).toBe(LOST_RUN_MESSAGE);
    expect(flaky.polls).toBe(3);
    expect(flaky.cancelled).toEqual([]);
  });

  it("cloud: ends as stopped when aborted before or during a second 404", async () => {
    const backend = backendLike("cloud");
    backend.cancelAnswer = "running";
    const controller = new AbortController();
    let step = 0;
    backend.onQueued = (id) => {
      backend.forget(id);
    };
    backend.onPoll = () => {
      step += 1;
      if (step === 1) {
        controller.abort(new Error("stopped by the user"));
      }
    };
    // Ensure a direct ComfyUnknownJobError type check stays exported.
    expect(new ComfyUnknownJobError("missing").status).toBe(404);
    const { error } = await drain(
      start({ backend, signal: controller.signal, timings: { cancelWaitMs: 10_000 } }).events,
    );
    expect(asError(error, Error).message).toBe("stopped by the user");
    expect(backend.cancelled).toEqual(["run-1"]);
  });

  it("modal: progress from the polls, outputs released once all are stored, the worker's notes scrubbed", async () => {
    const backend = backendLike("modal");
    backend.serve("a.png", PNG);
    let polls = 0;
    backend.onPoll = (id) => {
      polls += 1;
      if (polls === 1) backend.settle(id, { state: "pending", progress: null });
      else if (polls === 2) {
        backend.settle(id, { state: "pending", progress: { node: null, value: null, max: null } });
      } else if (polls === 3) {
        backend.settle(id, { state: "pending", progress: { node: "3", value: 4, max: 8 } });
      } else {
        backend.settle(id, {
          state: "succeeded",
          files: [{ ...outputFile("9", "a.png"), volumePath: "out/a.png" }],
          warnings: [`b.png: not kept (${SECRET})`],
        });
      }
    };
    const run = start({ backend });
    const { events, error } = await drain(run.events);
    expect(error).toBeNull();
    expect(events.filter((event) => event.kind === "progress")).toEqual([
      { kind: "progress", node: null, value: null, max: null },
      { kind: "progress", node: "3", value: 4, max: 8 },
    ]);
    expect(kinds(events).slice(-2)).toEqual(["output", "done"]);
    expect(backend.released).toEqual([
      { run: "run-1", files: [{ ...outputFile("9", "a.png"), volumePath: "out/a.png" }] },
    ]);
    expect(backend.sockets.size).toBe(0);
    expect(run.logs).toEqual([
      "The ComfyUI server noted about run run-1: b.png: not kept ([redacted])",
    ]);
  });

  it("modal: a stop the gateway answers as still running ends when the polls see the cancel", async () => {
    const backend = backendLike("modal");
    backend.cancelAnswer = "running";
    const controller = new AbortController();
    backend.onQueued = (id) => {
      backend.settle(id, { state: "pending", progress: { node: "3", value: 1, max: 8 } });
      setTimeout(() => {
        controller.abort(new Error("stopped by the user"));
        // The gateway cancels the container; the next status says so.
        setTimeout(() => {
          backend.settle(id, { state: "interrupted" });
        }, 15);
      }, 15);
    };
    const run = start({ backend, signal: controller.signal, timings: { cancelWaitMs: 10_000 } });
    const { error } = await drain(run.events);
    expect(asError(error, Error).message).toBe("stopped by the user");
    expect(backend.cancelled).toEqual(["run-1"]);
    expect(backend.released).toEqual([]);
  });

  it("modal: a resumed run shows its polled progress and collects and releases its outputs", async () => {
    const backend = backendLike("modal");
    backend.serve("a.png", PNG);
    backend.hold("fc-7");
    let polls = 0;
    backend.onPoll = (id) => {
      polls += 1;
      backend.settle(
        id,
        polls < 3
          ? { state: "pending", progress: { node: "3", value: polls, max: 2 } }
          : {
              state: "succeeded",
              files: [{ ...outputFile("9", "a.png"), volumePath: "out/a.png" }],
            },
      );
    };
    const resumed = resume("fc-7", { backend });
    const { events, error } = await drain(resumed.events);
    expect(error).toBeNull();
    expect(kinds(events)).toEqual(["progress", "progress", "output", "done"]);
    expect(backend.released.map((entry) => entry.run)).toEqual(["fc-7"]);
  });

  it("modal: a run the gateway does not know fails at the first poll, without a cancel", async () => {
    const backend = backendLike("modal");
    const resumed = resume("fc-gone", { backend });
    const { events, error } = await drain(resumed.events);
    expect(events).toEqual([]);
    expect(asError(error, Error).message).toBe("Modal이 이 작업을 찾지 못했습니다");
    expect(backend.polls).toBe(1);
    expect(backend.cancelled).toEqual([]);
  });
});

describe("helpers", () => {
  it("grows the poll interval from the first to the longest over the ramp", () => {
    const timings = { ...TIMINGS, pollFirstMs: 1000, pollMaxMs: 3000, pollRampMs: 60_000 };
    expect(pollInterval(0, timings)).toBe(1000);
    expect(pollInterval(30_000, timings)).toBe(2000);
    expect(pollInterval(600_000, timings)).toBe(3000);
  });

  it("makes a file name that stays in the directory and is never hidden", () => {
    expect(safeFileName("sub/dir/ComfyUI_00001_.png")).toBe("ComfyUI_00001_.png");
    expect(safeFileName("..\\..\\evil.png")).toBe("evil.png");
    expect(safeFileName(".hidden")).toBe("output.hidden");
    expect(safeFileName("")).toBe("output");
    expect(safeFileName("한글 이름.png")).toBe("_____.png");
  });
});
