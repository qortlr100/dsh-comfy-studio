// The fake ComfyUI server's execution side (`comfy-fake.ts`) against the real `ComfyClient` of
// `@cs/comfy` (kind "local"): what the fake answers is what our client and parsers understand.
// No dsh is launched.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ComfyClient, ComfyError } from "../../packages/comfy/src/client.ts";
import {
  parseWsMessage,
  type ComfyWsEvent,
  type HistoryResult,
} from "../../packages/comfy/src/protocol.ts";
import type { ApiGraph } from "../../packages/comfy/src/workflow.ts";
import { convertUiWorkflow, UiWorkflowError } from "../../packages/comfy/src/ui-to-api.ts";
import {
  FAKE_SAVED_BROKEN,
  FAKE_SAVED_SUBGRAPH,
  objectInfoCatalog,
  startFakeComfy,
  type FakeComfy,
  type FakeComfyOptions,
} from "./comfy-fake.ts";

const GRAPH: ApiGraph = {
  "1": { class_type: "EmptyImage", inputs: { width: 8, height: 8, batch_size: 1, color: 0 } },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "cs" } },
};

let started: FakeComfy | null = null;
const sockets: WebSocket[] = [];

async function start(
  options?: FakeComfyOptions,
): Promise<{ fake: FakeComfy; client: ComfyClient }> {
  const fake = await startFakeComfy(options);
  started = fake;
  return { fake, client: new ComfyClient({ kind: "local", baseUrl: fake.url, apiKey: null }) };
}

/** Poll `client.result` until the run is not pending. */
async function settle(client: ComfyClient, id: string): Promise<HistoryResult> {
  for (let i = 0; i < 200; i++) {
    const result = await client.result(id);
    if (result.state !== "pending") return result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("The run did not settle.");
}

/** Open `/ws` for `clientId` and collect the events of `promptId` that come. */
function follow(client: ComfyClient, clientId: string, promptId: () => string) {
  const events: ComfyWsEvent[] = [];
  const socket = client.openSocket(clientId);
  sockets.push(socket);
  socket.addEventListener("message", (message) => {
    const event =
      typeof message.data === "string" ? parseWsMessage(message.data, promptId()) : null;
    if (event !== null) events.push(event);
  });
  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("socket error")));
  });
  return { events, opened };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
}

beforeEach(() => {
  started = null;
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  await started?.close();
});

describe("a run", () => {
  it("is announced on /ws, ends in the history and serves its output on /view", async () => {
    const { fake, client } = await start({ stepDelayMs: 5 });
    let id = "";
    const watch = follow(client, "client-a", () => id);
    await watch.opened;
    id = await client.queuePrompt(GRAPH, "client-a");
    expect(fake.prompts).toMatchObject([{ id, clientId: "client-a" }]);

    await until(() => watch.events.some((e) => e.type === "success"));
    const types = watch.events.map((e) => e.type);
    expect(types[0]).toBe("started");
    expect(types).toContain("executing");
    expect(watch.events.filter((e) => e.type === "progress")).toEqual([
      { type: "progress", value: 1, max: 3, node: "1" },
      { type: "progress", value: 2, max: 3, node: "1" },
      { type: "progress", value: 3, max: 3, node: "1" },
    ]);

    const result = await settle(client, id);
    expect(result).toEqual({
      state: "succeeded",
      files: [{ nodeId: "2", filename: `fake-0-2-1.png`, subfolder: "", type: "output" }],
    });
    if (result.state !== "succeeded") return;
    const { body, contentType } = await client.view(result.files[0]!);
    expect(contentType).toBe("image/png");
    const bytes = Buffer.from(await new Response(body).arrayBuffer());
    expect(bytes.subarray(0, 4).toString("latin1")).toBe("\x89PNG");
    expect(bytes.toString("latin1")).toContain("fake-0-2-1.png");
    expect(fake.views).toEqual([{ filename: "fake-0-2-1.png", subfolder: "", type: "output" }]);
  });

  it("sends a client's messages only to its own sockets", async () => {
    const { client } = await start({ stepDelayMs: 1 });
    let id = "";
    const mine = follow(client, "mine", () => id);
    const other = follow(client, "other", () => id);
    await Promise.all([mine.opened, other.opened]);
    id = await client.queuePrompt(GRAPH, "mine");
    await until(() => mine.events.some((e) => e.type === "success"));
    expect(other.events).toEqual([]);
  });

  it("lists previews as temp files and several outputs per node", async () => {
    const { client } = await start({ stepDelayMs: 1, outputs: 2, outputType: "temp" });
    const id = await client.queuePrompt(GRAPH, "c");
    const result = await settle(client, id);
    expect(result.state).toBe("succeeded");
    if (result.state === "succeeded")
      expect(result.files.map((f) => [f.filename, f.type])).toEqual([
        ["fake-0-2-1.png", "temp"],
        ["fake-0-2-2.png", "temp"],
      ]);
  });

  it("reports a failed run, in /ws and in the history", async () => {
    const { client } = await start({ stepDelayMs: 1, failRun: "out of memory" });
    let id = "";
    const watch = follow(client, "c", () => id);
    await watch.opened;
    id = await client.queuePrompt(GRAPH, "c");
    expect(await settle(client, id)).toEqual({
      state: "failed",
      error: "EmptyImage: out of memory",
    });
    await until(() => watch.events.some((e) => e.type === "error"));
    expect(watch.events.at(-1)).toEqual({ type: "error", message: "EmptyImage: out of memory" });
  });

  it("is refused with the validation message, and an empty graph is refused", async () => {
    const { fake, client } = await start({ rejectPrompt: "Value not in list: ckpt_name" });
    await expect(client.queuePrompt(GRAPH, "c")).rejects.toThrow(
      /노드 1 EmptyImage: Value not in list: ckpt_name/,
    );
    fake.script({ rejectPrompt: undefined });
    await expect(client.queuePrompt({}, "c")).rejects.toBeInstanceOf(ComfyError);
    expect(fake.prompts).toEqual([]);
  });

  it("runs one prompt at a time, in order", async () => {
    const { fake, client } = await start({ stepDelayMs: 5 });
    const first = await client.queuePrompt(GRAPH, "c");
    const second = await client.queuePrompt(GRAPH, "c");
    expect(await client.isRunning(first)).toBe(true);
    expect(await client.isRunning(second)).toBe(false);
    expect((await settle(client, second)).state).toBe("succeeded");
    expect((await client.result(first)).state).toBe("succeeded");
    expect(fake.prompts.map((p) => p.id)).toEqual([first, second]);
  });
});

describe("cancel", () => {
  it("interrupts a running prompt", async () => {
    const { fake, client } = await start({ hold: true });
    let id = "";
    const watch = follow(client, "c", () => id);
    await watch.opened;
    id = await client.queuePrompt(GRAPH, "c");
    await until(() => watch.events.some((e) => e.type === "started"));
    expect(await client.cancel(id)).toBe("running");
    expect(fake.interrupts).toBe(1);
    expect(await settle(client, id)).toEqual({ state: "interrupted" });
    await until(() => watch.events.some((e) => e.type === "interrupted"));
  });

  it("removes a pending prompt from the queue", async () => {
    const { fake, client } = await start({ hold: true });
    const running = await client.queuePrompt(GRAPH, "c");
    const pending = await client.queuePrompt(GRAPH, "c");
    expect(await client.isRunning(pending)).toBe(false);
    // Not running, not finished: the client reports it canceled after the delete.
    expect(await client.cancel(pending)).toBe("canceled");
    expect(fake.deleted).toEqual([pending]);
    expect(fake.interrupts).toBe(0);
    fake.release();
    expect((await settle(client, running)).state).toBe("succeeded");
    expect((await client.result(pending)).state).toBe("pending");
  });

  it("forgets its runs as a restarted server does: no history, not in the queue", async () => {
    const { fake, client } = await start({ hold: true });
    const running = await client.queuePrompt(GRAPH, "c");
    const pending = await client.queuePrompt(GRAPH, "c");
    expect(await client.knows!(running)).toBe(true);
    expect(await client.knows!(pending)).toBe(true);

    fake.forget();

    for (const id of [running, pending]) {
      expect(await client.knows!(id)).toBe(false);
      expect((await client.result(id)).state).toBe("pending");
    }
    expect(fake.interrupts).toBe(0);
    expect(fake.deleted).toEqual([]);
    // A run queued afterwards runs as usual.
    fake.release();
    const later = await client.queuePrompt(GRAPH, "c");
    expect((await settle(client, later)).state).toBe("succeeded");
    expect(await client.knows!(later)).toBe(true);
    expect(await client.knows!(running)).toBe(false);
  });

  it("finds a finished run finished", async () => {
    const { client } = await start({ stepDelayMs: 1 });
    const id = await client.queuePrompt(GRAPH, "c");
    await settle(client, id);
    expect(await client.cancel(id)).toBe("finished");
  });
});

describe("the rest of the API", () => {
  it("takes an upload and names it, or overwrites when requested", async () => {
    const { fake, client } = await start();
    const name = await client.uploadImage(new Blob([new Uint8Array(37)]), "photo.png");
    expect(name).toBe("photo.png");
    expect(await client.uploadImage(new Blob([new Uint8Array(5)]), "photo.png")).toBe(
      "photo (1).png",
    );
    expect(
      await client.uploadImage(new Blob([new Uint8Array(7)]), "photo.png", { overwrite: true }),
    ).toBe("photo.png");
    expect(fake.uploads).toEqual([
      { name: "photo.png", bytes: 37 },
      { name: "photo (1).png", bytes: 5 },
      { name: "photo.png", bytes: 7 },
    ]);
    const info = await client.objectInfo(["LoadImage"]);
    expect(JSON.stringify(info.LoadImage)).toContain("photo (1).png");
  });

  it("serves the node catalog", async () => {
    const { client } = await start();
    const all = await client.listNodeClasses();
    for (const name of [
      "EmptyImage",
      "SaveImage",
      "PreviewImage",
      "LoadImage",
      "KSampler",
      "CheckpointLoaderSimple",
      "CLIPTextEncode",
      "EmptyLatentImage",
      "VAEDecode",
    ])
      expect(all[name]?.display_name).toBe(name);
    expect(all.SaveImage?.output_node).toBe(true);
    expect(all.EmptyImage?.input?.required?.width?.[0]).toBe("INT");
    const some = await client.objectInfo(["KSampler", "NoSuchNode"]);
    expect(Object.keys(some)).toEqual(["KSampler"]);
  });

  it("lists finished runs with their graphs", async () => {
    const { client } = await start({ stepDelayMs: 1 });
    const first = await client.queuePrompt(GRAPH, "c");
    await settle(client, first);
    const second = await client.queuePrompt(GRAPH, "c");
    await settle(client, second);
    const runs = await client.listHistory!(10);
    expect(runs.map((r) => r.promptId)).toEqual([second, first]);
    expect(runs[0]).toMatchObject({ status: "succeeded", graph: GRAPH });
  });

  it("lists and serves its workflow library as ComfyUI does", async () => {
    const { fake, client } = await start();
    const listed = await client.listSavedWorkflows!();
    expect(listed.map((w) => w.path).toSorted()).toEqual([FAKE_SAVED_BROKEN, FAKE_SAVED_SUBGRAPH]);
    expect(listed[0]?.modifiedAt).toBeInstanceOf(Date);
    expect(listed[0]?.bytes).toBeGreaterThan(0);
    expect(await client.readSavedWorkflow!(FAKE_SAVED_SUBGRAPH)).toEqual(
      fake.savedWorkflows.get(FAKE_SAVED_SUBGRAPH),
    );
    expect(await client.readSavedWorkflow!("nothing/here.json")).toBeNull();
    fake.savedWorkflows.set("new one.json", { nodes: [], links: [] });
    expect((await client.listSavedWorkflows!()).map((w) => w.path)).toContain("new one.json");
    expect(await client.readSavedWorkflow!("new one.json")).toEqual({ nodes: [], links: [] });
  });

  it("holds a saved subgraph workflow that converts and a broken one that does not", async () => {
    const { fake, client } = await start({ stepDelayMs: 1 });
    const info = objectInfoCatalog([]);
    const { graph } = convertUiWorkflow(fake.savedWorkflows.get(FAKE_SAVED_SUBGRAPH), info);
    const classes = Object.values(graph).map((node) => node.class_type);
    expect(classes.toSorted()).toEqual(["EmptyImage", "SaveImage"]);
    // The subgraph's input reaches the inner node's widget.
    expect(Object.values(graph).find((n) => n.class_type === "EmptyImage")?.inputs.width).toBe(96);
    // What the fake would accept as a prompt: it runs and ends in its output node.
    const id = await client.queuePrompt(graph, "c");
    expect((await settle(client, id)).state).toBe("succeeded");
    expect.assertions(5);
    try {
      convertUiWorkflow(fake.savedWorkflows.get(FAKE_SAVED_BROKEN), info);
    } catch (error) {
      expect(error).toBeInstanceOf(UiWorkflowError);
      expect(error).toMatchObject({ code: "unknown_nodes" });
    }
  });

  it("refuses the socket when the script says so", async () => {
    const { client } = await start({ ws: false });
    const socket = client.openSocket("c");
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("error", () => resolve());
      socket.addEventListener("open", () => reject(new Error("opened")));
    });
  });

  it("closes with a socket open and a run held", async () => {
    const { client } = await start({ hold: true });
    const watch = follow(client, "c", () => "");
    await watch.opened;
    await client.queuePrompt(GRAPH, "c");
  });
});
