// The fake Comfy Cloud (`cloud-fake.ts`) against the real `ComfyClient` of `@cs/comfy` with kind
// "cloud": what the fake answers is what our client and parsers understand. No dsh is launched.

import { afterEach, describe, expect, it } from "vitest";
import { ComfyClient, ComfyError } from "../../packages/comfy/src/client.ts";
import {
  parseWsMessage,
  type ComfyWsEvent,
  type HistoryResult,
} from "../../packages/comfy/src/protocol.ts";
import type { ApiGraph } from "../../packages/comfy/src/workflow.ts";
import { CLOUD_LIBRARY_MODEL, startFakeCloud, type FakeCloud } from "./cloud-fake.ts";
import type { FakeComfyOptions } from "./comfy-fake.ts";

const KEY = "cs-fake-cloud-key-0001";

const GRAPH: ApiGraph = {
  "1": { class_type: "EmptyImage", inputs: { width: 8, height: 8, batch_size: 1, color: 0 } },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "cs" } },
};

let started: FakeCloud | null = null;
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  await started?.close();
  started = null;
});

async function start(
  options?: FakeComfyOptions,
  key = KEY,
): Promise<{ fake: FakeCloud; client: ComfyClient }> {
  const fake = await startFakeCloud(KEY, options);
  started = fake;
  return { fake, client: new ComfyClient({ kind: "cloud", baseUrl: fake.url, apiKey: key }) };
}

/** Poll `client.result` until the run is not pending. */
async function settle(client: ComfyClient, id: string): Promise<HistoryResult> {
  for (let i = 0; i < 300; i++) {
    const result = await client.result(id);
    if (result.state !== "pending") return result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("The run did not settle.");
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
}

describe("the fake Comfy Cloud", () => {
  it("runs a prompt: the key in the header and the prompt, progress on the socket, the output from storage", async () => {
    const { fake, client } = await start({ stepDelayMs: 5 });
    expect((await client.systemStats()).devices).not.toEqual([]);

    let id = "";
    const events: ComfyWsEvent[] = [];
    const socket = client.openSocket("client-a");
    sockets.push(socket);
    socket.addEventListener("message", (message) => {
      const event = typeof message.data === "string" ? parseWsMessage(message.data, id) : null;
      if (event !== null) events.push(event);
    });
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve());
      socket.addEventListener("error", () => reject(new Error("socket error")));
    });
    id = await client.queuePrompt(GRAPH, "client-a");
    expect(fake.promptKeys).toBe(1);
    expect(fake.socketTokens).toBe(1);

    await until(() => events.some((event) => event.type === "success"));
    expect(events.filter((event) => event.type === "progress")).toHaveLength(3);
    const result = await settle(client, id);
    expect(result).toEqual({
      state: "succeeded",
      files: [{ nodeId: "2", filename: "fake-0-2-1.png", subfolder: "", type: "output" }],
    });
    if (result.state !== "succeeded") return;
    const { body, contentType } = await client.view(result.files[0]!);
    expect(contentType).toBe("image/png");
    const bytes = Buffer.from(await new Response(body).arrayBuffer());
    expect(bytes.toString("latin1")).toContain("fake-0-2-1.png");
    // The signed address was followed without the key.
    expect(fake.storage).toEqual([{ keyed: false }]);
    expect(fake.requests).toContain(`GET /api/job/${id}/status`);
    expect(fake.requests).toContain(`GET /api/history_v2/${id}`);
    expect(fake.unauthorized).toBe(0);
  });

  it("merges the account's model library into the loaders' choices", async () => {
    const { client } = await start();
    const info = await client.objectInfo(["CheckpointLoaderSimple"]);
    const choices = info.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
    expect(choices).toEqual(
      expect.arrayContaining(["cs-test-base.safetensors", CLOUD_LIBRARY_MODEL]),
    );
  });

  it("refuses a graph that fails validation with a 400, and a wrong key with a 401", async () => {
    const { fake, client } = await start({ rejectPrompt: "Value not in list: ckpt_name" });
    const refused = await client.queuePrompt(GRAPH, "c").catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ComfyError);
    expect(refused).toMatchObject({ status: 400 });
    expect(fake.engine.prompts).toEqual([]);

    const stranger = new ComfyClient({ kind: "cloud", baseUrl: fake.url, apiKey: "wrong-key" });
    await expect(stranger.systemStats()).rejects.toMatchObject({ status: 401 });
    expect(fake.unauthorized).toBe(1);
  });

  it("cancels a running job by interrupt, and a queued one by taking it off the queue", async () => {
    const { fake, client } = await start({ hold: true });
    const running = await client.queuePrompt(GRAPH, "c");
    const queued = await client.queuePrompt(GRAPH, "c");
    await until(() => fake.engine.prompts.length === 2);
    expect(await client.cancel(queued)).toBe("canceled");
    expect(fake.engine.deleted).toEqual([queued]);
    expect(await client.result(queued)).toEqual({ state: "interrupted" });
    expect(await client.cancel(running)).toBe("running");
    expect(fake.engine.interrupts).toBe(1);
    expect(await settle(client, running)).toEqual({ state: "interrupted" });
  });

  it("reports a failed job with its message, and answers a job it does not know with a 404", async () => {
    const { client } = await start({ stepDelayMs: 1, failRun: "out of memory" });
    const id = await client.queuePrompt(GRAPH, "c");
    expect(await settle(client, id)).toEqual({ state: "failed", error: "out of memory" });
    await expect(client.result("no-such-job")).rejects.toMatchObject({ status: 404 });
  });

  it("takes an upload into the input folder", async () => {
    const { fake, client } = await start();
    const name = await client.uploadImage(new Blob([Uint8Array.from([1, 2, 3])]), "in.png");
    expect(name).toBe("in.png");
    expect(fake.engine.uploads).toEqual([{ name: "in.png", bytes: 3 }]);
  });
});
