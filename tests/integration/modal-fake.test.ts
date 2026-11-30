// The fake Modal gateway (`modal-fake.ts`) against the real `ModalClient` of `@cs/comfy`: what the
// fake answers is what our client and the RunPod job parsers understand. No dsh is launched.

import { afterEach, describe, expect, it } from "vitest";
import { ComfyError } from "../../packages/comfy/src/backend.ts";
import { ModalClient } from "../../packages/comfy/src/modal/client.ts";
import type { HistoryResult } from "../../packages/comfy/src/protocol.ts";
import type { ApiGraph } from "../../packages/comfy/src/workflow.ts";
import { startFakeModal, type FakeModal, type ModalScript } from "./modal-fake.ts";

const GRAPH: ApiGraph = {
  "1": { class_type: "EmptyImage", inputs: { width: 8, height: 8, batch_size: 1, color: 0 } },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "cs" } },
};

let started: FakeModal | null = null;

afterEach(async () => {
  await started?.close();
  started = null;
});

async function start(
  options?: Partial<ModalScript>,
): Promise<{ fake: FakeModal; client: ModalClient }> {
  const fake = await startFakeModal({ coldStartMs: 20, stepDelayMs: 5, ...options });
  started = fake;
  return { fake, client: new ModalClient({ baseUrl: fake.url, token: fake.token }) };
}

/** Poll `client.result` until the run is not pending; every result on the way is kept. */
async function settle(
  client: ModalClient,
  id: string,
  seen: HistoryResult[] = [],
): Promise<HistoryResult> {
  for (let i = 0; i < 300; i++) {
    const result = await client.result(id);
    seen.push(result);
    if (result.state !== "pending") return result;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The run did not settle.");
}

describe("the fake Modal gateway", () => {
  it("runs a call: queued, progress in the polls, the output on the volume, then released", async () => {
    const { fake, client } = await start();
    const stats = await client.systemStats();
    expect(stats.devices.map((device) => device.name)).not.toEqual([]);

    const id = await client.queuePrompt(GRAPH);
    expect(id).toMatch(/^fc-/);
    const seen: HistoryResult[] = [];
    const result = await settle(client, id, seen);
    expect(seen[0]).toEqual({ state: "pending", progress: null });
    expect(seen).toContainEqual({
      state: "pending",
      progress: { node: "1", value: expect.any(Number), max: 3 },
    });
    expect(result).toEqual({
      state: "succeeded",
      files: [
        {
          nodeId: "2",
          filename: "fake-modal-0-2-1.png",
          subfolder: "",
          type: "output",
          volumePath: `${id}/fake-modal-0-2-1.png`,
        },
      ],
    });
    if (result.state !== "succeeded") return;
    const { body, contentType } = await client.view(result.files[0]!);
    // The gateway sends no media type: the client names it by the file name.
    expect(contentType).toBe("image/png");
    expect(Buffer.from(await new Response(body).arrayBuffer()).toString("latin1")).toContain(
      "fake-modal-0-2-1.png",
    );
    await client.releaseOutputs(id, result.files);
    expect(fake.deletedFiles).toEqual([`${id}/fake-modal-0-2-1.png`]);
    expect(fake.deletedJobs).toEqual([id]);
    // A released call is gone: the gateway does not know it any more.
    expect(await client.result(id)).toEqual({
      state: "failed",
      error: "Modal이 이 작업을 찾지 못했습니다",
    });
    expect(fake.unauthorized).toBe(0);
  });

  it("serves the snapshot with the live inputs, and an upload joins them", async () => {
    const { fake, client } = await start();
    const name = await client.uploadImage(
      new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" }),
      "in.png",
    );
    expect(name).toMatch(/^in-[A-Za-z0-9_-]{6}\.png$/);
    expect(fake.uploads).toEqual([{ name, bytes: 3 }]);
    const info = await client.objectInfo(["LoadImage", "KSampler"]);
    expect(info.LoadImage?.input?.required?.image?.[0]).toContain(name);
    expect(info.KSampler).toBeDefined();
    // The second read is answered from the ETag.
    await client.objectInfo(["KSampler"]);
    expect(fake.requests.filter((request) => request === "GET /object_info")).toHaveLength(2);
  });

  it("cancels a call and reports it interrupted", async () => {
    const { fake, client } = await start({ hold: true });
    const id = await client.queuePrompt(GRAPH);
    expect(await client.cancel(id)).toBe("canceled");
    expect(fake.cancels).toEqual([id]);
    expect(await client.result(id)).toEqual({ state: "interrupted" });
  });

  it("fails a call the worker refused, refuses a request the gateway refused, and a wrong token", async () => {
    const { fake, client } = await start({ failRun: "Prompt outputs failed validation" });
    const id = await client.queuePrompt(GRAPH);
    expect(await settle(client, id)).toEqual({
      state: "failed",
      error: "Prompt outputs failed validation",
    });

    fake.script({ rejectRun: "input.workflow is not a graph" });
    const refused = await client.queuePrompt(GRAPH).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ComfyError);
    expect(refused).toMatchObject({ status: 400, message: "input.workflow is not a graph" });

    const stranger = new ModalClient({ baseUrl: fake.url, token: "ak-wrong:as-wrong" });
    await expect(stranger.systemStats()).rejects.toMatchObject({ status: 401 });
    expect(fake.unauthorized).toBe(1);
  });
});
