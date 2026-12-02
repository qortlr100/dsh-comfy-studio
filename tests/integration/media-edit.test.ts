// Video frame/segment editing (@cs/asset: asset.grab_still, asset.cut_segment) and audio editing
// (@cs/audio-edit: audioedit.split, audioedit.speed) end-to-end on a real dsh: the agent calls each
// tool in chat, PNG/MP4/WAV outputs enter the project gallery as pending assets with Korean cards,
// and assets belonging to another project are refused before execution.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeScript } from "../harness/llm.ts";
import {
  STEP_TIMEOUT_MS,
  agentRequests,
  composer,
  createProject,
  isTitleRequest,
  removeTempFiles,
  seeText,
  send,
  turnOf,
  visibleChat,
  waitIdle,
  withChat,
} from "./chat-rig.ts";
import type { ListedProject } from "./chat-rig.ts";

const HAS_FFMPEG =
  spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempFiles();
});

interface Answer<T> {
  status: number;
  body: T;
}

interface WireRecord {
  operation: string;
  status: string;
  outputs: string[];
}

interface WireState {
  assets: Array<{ id: string; mime: string; name: string }>;
  components: {
    proj: { records: WireRecord[] };
    asset: { items: Record<string, { review: string }> };
  };
}

function postBytes<T>(page: Page, path: string, data: Buffer): Promise<Answer<T>> {
  const base64 = data.toString("base64");
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0)),
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

function postJson<T>(page: Page, path: string, body: unknown): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: ${JSON.stringify(JSON.stringify(body))},
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

function makeScratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-it-media-edit-"));
  mkdirSync(dir, { recursive: true });
  scratchDirs.push(dir);
  return dir;
}

function makeTwoColorMp4(
  dir: string,
  filename: string,
  firstHex: string,
  secondHex: string,
): Buffer {
  const out = join(dir, filename);
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=${firstHex}:s=160x90:d=1:r=10`,
    "-f",
    "lavfi",
    "-i",
    `color=c=${secondHex}:s=160x90:d=1:r=10`,
    "-f",
    "lavfi",
    "-i",
    "sine=f=440:d=2",
    "-filter_complex",
    "[0:v][1:v]concat=n=2:v=1:a=0[v]",
    "-map",
    "[v]",
    "-map",
    "2:a",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-shortest",
    out,
  ]);
  return readFileSync(out);
}

function pcmWav(segments: ReadonlyArray<{ hz: number; sec: number }>, sampleRate = 16_000): Buffer {
  const counts = segments.map((seg) => Math.round(seg.sec * sampleRate));
  const totalSamples = counts.reduce((sum, count) => sum + count, 0);
  const dataBytes = totalSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVEfmt ", 8, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  let offset = 44;
  segments.forEach((seg, index) => {
    const count = counts[index] ?? 0;
    for (let i = 0; i < count; i += 1) {
      const sample =
        seg.hz === 0
          ? 0
          : Math.round(0.45 * 32767 * Math.sin((2 * Math.PI * seg.hz * i) / sampleRate));
      buf.writeInt16LE(sample, offset);
      offset += 2;
    }
  });
  return buf;
}

async function expectResultCard(chat: Locator, toolName: string, label: string): Promise<void> {
  const card = chat.locator(`[data-cs-tool="${toolName}"] [data-cs-card="result"]`);
  await card.waitFor({ state: "attached", timeout: STEP_TIMEOUT_MS });
  await expect
    .poll(() => card.getAttribute("data-cs-card-status"), { timeout: STEP_TIMEOUT_MS })
    .toBe("done");
  expect(await card.textContent()).toContain(label);
}

test.skipIf(!HAS_FFMPEG)(
  "video frame/segment and audio split/speed tools produce pending library outputs and reject cross-project inputs",
  async () => {
    const scratch = makeScratch();
    const videoA = makeTwoColorMp4(scratch, "clip-a.mp4", "0xff0000", "0x0000ff");
    const videoB = makeTwoColorMp4(scratch, "clip-b.mp4", "0x00ff00", "0xffff00");
    const audioA = pcmWav([
      { hz: 440, sec: 0.45 },
      { hz: 0, sec: 0.5 },
      { hz: 520, sec: 0.45 },
    ]);
    const audioB = pcmWav([{ hz: 660, sec: 0.8 }]);

    let uploadedVideo = "";
    let uploadedAudio = "";

    const script: FakeScript = (request): FakeReply => {
      if (isTitleRequest(request)) return { text: "Media edit chat" };
      const turn = turnOf(request);
      if (turn === undefined) return { text: "plain reply" };
      const asked = request.messages.findLastIndex((message) => message.toolCalls.length > 0);
      const prompted = request.messages.findLastIndex(
        (message) => message.role === "user" && message.text.includes(`cs-turn:${turn}`),
      );
      if (asked > prompted) return { text: `done (${turn})` };

      switch (turn) {
        case "still":
          return {
            toolCalls: [
              {
                name: "cs_asset_grab_still",
                arguments: {
                  at: "last",
                  inputs: { video: [uploadedVideo] },
                  reason: "extract final frame",
                },
              },
            ],
          };
        case "cut":
          return {
            toolCalls: [
              {
                name: "cs_asset_cut_segment",
                arguments: {
                  in_sec: 0.2,
                  out_sec: 1.2,
                  inputs: { video: [uploadedVideo] },
                  reason: "trim video clip",
                },
              },
            ],
          };
        case "split":
          return {
            toolCalls: [
              {
                name: "cs_audioedit_split",
                arguments: {
                  pieces: 2,
                  inputs: { audio: [uploadedAudio] },
                  reason: "split speech at pause",
                },
              },
            ],
          };
        case "speed":
          return {
            toolCalls: [
              {
                name: "cs_audioedit_speed",
                arguments: {
                  speed: 2,
                  inputs: { audio: [uploadedAudio] },
                  reason: "fit audio to shorter shot",
                },
              },
            ],
          };
        default:
          return { text: "plain reply" };
      }
    };

    await withChat(script, async ({ llm, session, page }) => {
      const projectA = await createProject(page);
      const chat = visibleChat(page);

      const upVideo = await postBytes<{ asset: string }>(
        page,
        `/api/cs/asset/upload?project=${projectA.id}&name=clip.mp4&mime=${encodeURIComponent("video/mp4")}`,
        videoA,
      );
      expect(upVideo.status).toBe(200);
      uploadedVideo = upVideo.body.asset;

      const upAudio = await postBytes<{ asset: string }>(
        page,
        `/api/cs/asset/upload?project=${projectA.id}&name=voice.wav&mime=${encodeURIComponent("audio/wav")}`,
        audioA,
      );
      expect(upAudio.status).toBe(200);
      uploadedAudio = upAudio.body.asset;

      await send(page, "cs-turn:still extract last still");
      await seeText(chat, "done (still)");
      await waitIdle(page);
      await expectResultCard(chat, "cs_asset_grab_still", "스틸 프레임 추출");

      await send(page, "cs-turn:cut trim clip");
      await seeText(chat, "done (cut)");
      await waitIdle(page);
      await expectResultCard(chat, "cs_asset_cut_segment", "영상 구간 자르기");

      await send(page, "cs-turn:split split voice");
      await seeText(chat, "done (split)");
      await waitIdle(page);
      await expectResultCard(chat, "cs_audioedit_split", "오디오 분할");

      await send(page, "cs-turn:speed double speed");
      await seeText(chat, "done (speed)");
      await waitIdle(page);
      await expectResultCard(chat, "cs_audioedit_speed", "오디오 배속 조절");

      await expect
        .poll(
          async () => {
            const wire = await page.evaluate<WireState>(
              `fetch("/api/cs/state?project=${projectA.id}").then((response) => response.json())`,
            );
            const map = new Map(
              wire.components.proj.records.map((rec) => [rec.operation, rec.status]),
            );
            return [
              map.get("asset.grab_still"),
              map.get("asset.cut_segment"),
              map.get("audioedit.split"),
              map.get("audioedit.speed"),
            ];
          },
          { timeout: STEP_TIMEOUT_MS },
        )
        .toEqual(["done", "done", "done", "done"]);

      const state = await page.evaluate<WireState>(
        `fetch("/api/cs/state?project=${projectA.id}").then((response) => response.json())`,
      );
      const records = state.components.proj.records;
      const byOp = new Map(records.map((rec) => [rec.operation, rec]));

      const stillRec = byOp.get("asset.grab_still");
      expect(stillRec?.status).toBe("done");
      expect(stillRec?.outputs).toHaveLength(1);

      const cutRec = byOp.get("asset.cut_segment");
      expect(cutRec?.status).toBe("done");
      expect(cutRec?.outputs).toHaveLength(1);

      const splitRec = byOp.get("audioedit.split");
      expect(splitRec?.status).toBe("done");
      expect(splitRec?.outputs).toHaveLength(2);

      const speedRec = byOp.get("audioedit.speed");
      expect(speedRec?.status).toBe("done");
      expect(speedRec?.outputs).toHaveLength(1);

      const assetMap = new Map(state.assets.map((asset) => [asset.id, asset]));
      const expectedOutputs: Array<[string | undefined, string]> = [
        [stillRec?.outputs[0], "image/png"],
        [cutRec?.outputs[0], "video/mp4"],
        [splitRec?.outputs[0], "audio/wav"],
        [splitRec?.outputs[1], "audio/wav"],
        [speedRec?.outputs[0], "audio/wav"],
      ];
      for (const [assetId, expectedMime] of expectedOutputs) {
        expect(assetId).toBeDefined();
        if (assetId === undefined) continue;
        expect(assetMap.get(assetId)?.mime).toBe(expectedMime);
        expect(state.components.asset.items[assetId]?.review).toBe("pending");
      }

      // Create Project B, upload its own disjoint media, and verify Project A refuses cross-project inputs.
      await page.locator("[data-cs-new-project]").click();
      await composer(visibleChat(page)).waitFor({ timeout: STEP_TIMEOUT_MS });
      await expect
        .poll(
          () =>
            page.evaluate<number>(
              `fetch("/api/cs/projects").then((r) => r.json()).then((l) => l.length)`,
            ),
          { timeout: 10_000 },
        )
        .toBe(2);
      const projects = await page.evaluate<ListedProject[]>(
        `fetch("/api/cs/projects").then((response) => response.json())`,
      );
      const projectB = projects.find((proj) => proj.id !== projectA.id);
      expect(projectB).toBeDefined();
      if (projectB === undefined) return;

      const upVideoB = await postBytes<{ asset: string }>(
        page,
        `/api/cs/asset/upload?project=${projectB.id}&name=other.mp4&mime=${encodeURIComponent("video/mp4")}`,
        videoB,
      );
      expect(upVideoB.status).toBe(200);
      const upAudioB = await postBytes<{ asset: string }>(
        page,
        `/api/cs/asset/upload?project=${projectB.id}&name=other.wav&mime=${encodeURIComponent("audio/wav")}`,
        audioB,
      );
      expect(upAudioB.status).toBe(200);

      expect(session.issues).toEqual([]);

      const crossStill = await postJson<{ code?: string }>(page, "/api/cs/operation", {
        project: projectA.id,
        operation: "asset.grab_still",
        inputs: [{ role: "video", ref: upVideoB.body.asset }],
        params: { at: "first" },
      });
      expect(crossStill.status).toBe(400);
      expect(crossStill.body.code).toBe("invalid_inputs");

      const crossSpeed = await postJson<{ code?: string }>(page, "/api/cs/operation", {
        project: projectA.id,
        operation: "audioedit.speed",
        inputs: [{ role: "audio", ref: upAudioB.body.asset }],
        params: { speed: 2 },
      });
      expect(crossSpeed.status).toBe(400);
      expect(crossSpeed.body.code).toBe("invalid_inputs");

      expect(agentRequests(llm, "still").length).toBeGreaterThanOrEqual(2);
      expect(llm.requests.map((request) => request.state)).not.toContain("failed");
      // The page's only console complaints are the two intentional 400 cross-project refusals.
      expect(session.issues).toEqual(
        [400, 400].map((status): unknown => expect.stringContaining(`status of ${String(status)}`)),
      );
    });
  },
);
