// Multi-track timeline & episode export (@cs/timeline, stage 6-2, docs/PLAN_6-2.md) on a real
// dsh with real ffmpeg: uploads two differently sized videos and two WAVs, builds and edits a
// timeline across chat turns, verifies `@[EP01](cs:timeline/t1)` mention expansion, exports MP4
// + SRT via `cs_timeline_export` -> `cs_proj_wait` -> `cs_media_inspect`, checks `/api/cs/projects/summary`
// cover priority and `/api/cs/export` ZIP `timelines/EP01.{mp4,srt}`, and accepts a
// `cs_timeline_delete` proposal card in the UI.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  STEP_TIMEOUT_MS,
  TIMELINE_TOOLS,
  TURN_TIMEOUT_MS,
  agentRequests,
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
  id: string;
  operation: string;
  status: string;
  outputs: string[];
}

interface WireState {
  assets: Array<{ id: string; mime: string; name: string }>;
  components: {
    proj: {
      records: WireRecord[];
      proposals: Record<string, { id: string; operation: string; status: string }>;
    };
    asset: { items: Record<string, { review: string }> };
    timeline: {
      timelines: Array<{
        id: string;
        name: string;
        clips: Array<{ id: string; asset: string | null }>;
        sounds: Array<{ id: string; asset: string; track: number }>;
        subtitles: Array<{ speaker: string; text: string; start_sec: number; end_sec: number }>;
      }>;
    };
  };
}

interface WireSummary {
  project: string;
  cover: { asset: string; mime: string } | null;
  edited_at: string | null;
}

interface Download {
  status: number;
  base64: string;
}

function makeScratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-it-timeline-"));
  scratchDirs.push(dir);
  return dir;
}

function makeTestVideo(
  dir: string,
  name: string,
  size: string,
  color: string,
  durationSec: number,
  freqHz: number,
): Buffer {
  const out = join(dir, name);
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=c=${color}:s=${size}:r=24:d=${String(durationSec)}`,
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=${String(freqHz)}:sample_rate=44100:duration=${String(durationSec)}`,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      out,
    ],
    { stdio: "pipe" },
  );
  return readFileSync(out);
}

function makeTestWav(dir: string, name: string, durationSec: number, freqHz: number): Buffer {
  const out = join(dir, name);
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=${String(freqHz)}:sample_rate=48000:duration=${String(durationSec)}`,
      "-ac",
      "2",
      "-c:a",
      "pcm_s16le",
      out,
    ],
    { stdio: "pipe" },
  );
  return readFileSync(out);
}

async function uploadAsset(
  page: Page,
  project: ListedProject,
  name: string,
  mime: string,
  bytes: Buffer,
): Promise<string> {
  const query = `project=${project.id}&name=${encodeURIComponent(name)}&mime=${encodeURIComponent(mime)}`;
  const answer = await page.evaluate<Answer<{ asset: string }>>(
    `fetch(${JSON.stringify(`/api/cs/asset/upload?${query}`)}, {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}), (c) => c.charCodeAt(0)),
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
  expect(answer.status).toBe(200);
  return answer.body.asset;
}

function stateOf(page: Page, project: ListedProject): Promise<WireState> {
  return page.evaluate<WireState>(
    `fetch(${JSON.stringify(`/api/cs/state?project=${project.id}`)}).then((r) => r.json())`,
  );
}

function tailCard(chat: Locator, proposal: string): Locator {
  return chat.locator(`[data-cs-turn-tail] [data-cs-proposal="${proposal}"]`);
}

function downloadZip(page: Page, path: string): Promise<Download> {
  return page.evaluate<Download>(
    `fetch(${JSON.stringify(path)}, { cache: "no-store" }).then(async (response) => {
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = "";
      for (let at = 0; at < bytes.length; at += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      }
      return { status: response.status, base64: btoa(binary) };
    })`,
  );
}

function readZip(bytes: Buffer): Array<{ name: string; data: Buffer }> {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("The download is not a ZIP archive.");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const entries: Array<{ name: string; data: Buffer }> = [];
  for (let index = 0; index < count; index += 1) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error("A central record is missing.");
    const size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const dataAt = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    entries.push({ name, data: bytes.subarray(dataAt, dataAt + size) });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function toolMessagesInTurn(request: FakeRequest, turn: string): string[] {
  const promptIndex = request.messages.findLastIndex(
    (message) => message.role === "user" && message.text.includes(`cs-turn:${turn}`),
  );
  if (promptIndex === -1) return [];
  return request.messages
    .slice(promptIndex + 1)
    .filter((message) => message.role === "tool")
    .map((message) => message.text);
}

function buildScript(): FakeScript {
  let cachedIds: { v1: string; v2: string; dialogue: string; bgm: string } | null = null;
  return (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Timeline EP01" };
    const turn = turnOf(request);
    if (turn === undefined) return { text: "plain reply" };
    const toolsDone = toolMessagesInTurn(request, turn);

    if (turn === "assemble") {
      if (cachedIds === null) {
        const promptText =
          request.messages.findLast(
            (message) => message.role === "user" && message.text.includes("cs-turn:assemble"),
          )?.text ?? "";
        const v1 = /v1=(\S+)/.exec(promptText)?.[1] ?? "";
        const v2 = /v2=(\S+)/.exec(promptText)?.[1] ?? "";
        const dialogue = /dialogue=(\S+)/.exec(promptText)?.[1] ?? "";
        const bgm = /bgm=(\S+)/.exec(promptText)?.[1] ?? "";
        cachedIds = { v1, v2, dialogue, bgm };
      }
      const ids = cachedIds;
      switch (toolsDone.length) {
        case 0:
          return {
            toolCalls: [
              {
                name: "cs_timeline_create",
                arguments: { name: "EP01", assets: [ids.v1, ids.v2], reason: "create EP01" },
              },
            ],
          };
        case 1:
          return {
            toolCalls: [
              {
                name: "cs_timeline_clip_trim",
                arguments: { clip: "cl1", in_sec: 0, out_sec: 1.2, reason: "trim cl1" },
              },
            ],
          };
        case 2:
          return {
            toolCalls: [
              {
                name: "cs_timeline_clip_trim",
                arguments: { clip: "cl2", in_sec: 0.4, out_sec: 1.6, reason: "trim cl2" },
              },
            ],
          };
        case 3:
          return {
            toolCalls: [
              {
                name: "cs_timeline_clip_move",
                arguments: { clip: "cl2", start_sec: 1.2, reason: "close cut gap" },
              },
            ],
          };
        case 4:
          return {
            toolCalls: [
              {
                name: "cs_timeline_mute",
                arguments: {
                  timeline: "t1",
                  target: "video_track",
                  track: 0,
                  muted: true,
                  reason: "mute embedded audio",
                },
              },
            ],
          };
        case 5:
          return {
            toolCalls: [
              {
                name: "cs_timeline_sound_add",
                arguments: {
                  timeline: "t1",
                  asset: ids.dialogue,
                  start_sec: 0.2,
                  track: 0,
                  reason: "place dialogue",
                },
              },
            ],
          };
        case 6:
          return {
            toolCalls: [
              {
                name: "cs_timeline_sound_add",
                arguments: {
                  timeline: "t1",
                  asset: ids.bgm,
                  start_sec: 0,
                  track: 1,
                  reason: "place BGM",
                },
              },
            ],
          };
        case 7:
          return {
            toolCalls: [
              {
                name: "cs_timeline_volume",
                arguments: {
                  timeline: "t1",
                  target: "sound",
                  track: 1,
                  volume_db: -15,
                  reason: "duck BGM under dialogue",
                },
              },
            ],
          };
        case 8:
          return {
            toolCalls: [
              {
                name: "cs_timeline_subtitle_set",
                arguments: {
                  timeline: "t1",
                  subtitles: [
                    { speaker: "Hana", text: "Hello timeline", start_sec: 0.2, end_sec: 1.0 },
                    { speaker: "Hana", text: "Second line", start_sec: 1.2, end_sec: 2.2 },
                  ],
                  reason: "set episode subtitles",
                },
              },
            ],
          };
        default:
          return { text: "assembled ep01" };
      }
    }

    if (turn === "mention") {
      return { text: "inspected mention" };
    }

    if (turn === "export") {
      if (toolsDone.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_timeline_export",
              arguments: { timeline: "t1", reason: "export EP01" },
            },
          ],
        };
      }
      if (toolsDone.length === 1) {
        const recMatch = /^pending\s+(\S+):/m.exec(toolsDone[0] ?? "");
        const recId = recMatch?.[1] ?? "";
        return {
          toolCalls: [{ name: "cs_proj_wait", arguments: { records: [recId] } }],
        };
      }
      if (toolsDone.length === 2) {
        const assetMatch = /^- video:\s+(\S+)\s+/m.exec(toolsDone[1] ?? "");
        const mp4AssetId = assetMatch?.[1] ?? "";
        return {
          toolCalls: [
            {
              name: "cs_media_inspect",
              arguments: {
                inputs: { source: [mp4AssetId] },
                reason: "inspect exported episode MP4",
              },
            },
          ],
        };
      }
      return { text: "exported ep01" };
    }

    if (turn === "delete") {
      if (toolsDone.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_timeline_delete",
              arguments: { timeline: "t1", reason: "delete EP01 per user request" },
            },
          ],
        };
      }
      return { text: "proposed timeline delete" };
    }

    return { text: "plain reply" };
  };
}

const testWithFfmpeg = HAS_FFMPEG ? test : test.skip;

testWithFfmpeg(
  "multi-track timeline assembly, mention expansion, ffmpeg MP4/SRT export, summary cover, ZIP export, and delete proposal",
  async () => {
    const dir = makeScratch();
    const clip1Buf = makeTestVideo(dir, "clip1.mp4", "320x240", "blue", 2.0, 440);
    const clip2Buf = makeTestVideo(dir, "clip2.mp4", "640x360", "green", 2.0, 660);
    const dialogueBuf = makeTestWav(dir, "dialogue.wav", 1.5, 880);
    const bgmBuf = makeTestWav(dir, "bgm.wav", 3.0, 220);

    await withChat(buildScript(), async ({ llm, session, page }) => {
      const project = await createProject(page);
      const chat = visibleChat(page);

      const v1 = await uploadAsset(page, project, "clip1.mp4", "video/mp4", clip1Buf);
      const v2 = await uploadAsset(page, project, "clip2.mp4", "video/mp4", clip2Buf);
      const dialogue = await uploadAsset(page, project, "dialogue.wav", "audio/wav", dialogueBuf);
      const bgm = await uploadAsset(page, project, "bgm.wav", "audio/wav", bgmBuf);

      // 1. Assemble EP01 via cs_timeline_* tools.
      await send(page, `cs-turn:assemble v1=${v1} v2=${v2} dialogue=${dialogue} bgm=${bgm}`);
      await seeText(chat, "assembled ep01", TURN_TIMEOUT_MS * 2);
      await waitIdle(page);

      const assembleReqs = agentRequests(llm, "assemble");
      expect(assembleReqs[0]?.tools).toEqual(expect.arrayContaining(TIMELINE_TOOLS));

      // 2. Verify @[EP01](cs:timeline/t1) mention expansion into user prompt.
      await send(page, "cs-turn:mention inspect @[EP01](cs:timeline/t1)");
      await seeText(chat, "inspected mention");
      await waitIdle(page);
      const mentionReqs = agentRequests(llm, "mention");
      const firstMentionUserText =
        mentionReqs[0]?.messages
          .filter((m) => m.role === "user")
          .map((m) => m.text)
          .join("\n") ?? "";
      expect(firstMentionUserText).toContain('Timeline t1 ("EP01")');
      expect(firstMentionUserText).toContain(
        "2 clip(s), 2 sound track(s), 2 sound(s), 2 subtitle cue(s)",
      );

      // 3. Export timeline -> cs_proj_wait -> cs_media_inspect -> verify API summary & export ZIP.
      await send(page, "cs-turn:export render ep01");
      await seeText(chat, "exported ep01", TURN_TIMEOUT_MS * 2);
      await waitIdle(page);

      const exportReqs = agentRequests(llm, "export");
      const lastExportReq = exportReqs.at(-1);
      if (lastExportReq === undefined) throw new Error("Expected export LLM requests.");
      const inspectText = toolMessagesInTurn(lastExportReq, "export").at(-1) ?? "";
      expect(inspectText).toContain("320");
      expect(inspectText).toContain("240");

      const exportedState = await stateOf(page, project);
      const exportRecord = exportedState.components.proj.records.find(
        (record) => record.operation === "timeline.export" && record.status === "done",
      );
      expect(exportRecord?.outputs).toHaveLength(2);
      const srtAssetId = exportRecord?.outputs[1];
      expect(srtAssetId).toBeDefined();
      if (srtAssetId !== undefined) {
        expect(exportedState.components.asset.items[srtAssetId]?.review).toBe("pending");
      }

      const summaries = await page.evaluate<WireSummary[]>(
        `fetch(${JSON.stringify(`/api/cs/projects/summary?project=${project.id}`)}).then((r) => r.json())`,
      );
      expect(summaries).toHaveLength(1);
      expect(summaries[0]?.cover).toEqual({ asset: v1, mime: "video/mp4" });

      const zipDownload = await downloadZip(page, `/api/cs/export?project=${project.id}`);
      expect(zipDownload.status).toBe(200);
      const zipEntries = readZip(Buffer.from(zipDownload.base64, "base64"));
      const mp4Entry = zipEntries.find((entry) => entry.name === "timelines/EP01.mp4");
      const srtEntry = zipEntries.find((entry) => entry.name === "timelines/EP01.srt");
      expect(mp4Entry?.data.byteLength ?? 0).toBeGreaterThan(1000);
      expect(srtEntry?.data.toString("utf8")).toContain("Hana: Hello timeline");
      expect(srtEntry?.data.toString("utf8")).toContain("Hana: Second line");

      // 4. Propose deleting timeline t1 -> verify card renders -> click accept in UI.
      await send(page, "cs-turn:delete remove t1");
      await seeText(chat, "proposed timeline delete");
      await waitIdle(page);

      const stateWithProposal = await stateOf(page, project);
      const proposal = Object.values(stateWithProposal.components.proj.proposals).find(
        (item) => item.operation === "timeline.delete" && item.status === "pending",
      );
      expect(proposal).toBeDefined();
      if (proposal === undefined) throw new Error("Expected pending timeline.delete proposal.");

      const card = tailCard(chat, proposal.id);
      await card.waitFor({ timeout: STEP_TIMEOUT_MS });
      const cardText = (await card.textContent()) ?? "";
      expect(cardText).toContain("타임라인");
      expect(cardText).toContain("t1");
      await card.locator("[data-cs-proposal-accept]").click();

      await expect
        .poll(async () => (await stateOf(page, project)).components.timeline.timelines, {
          timeout: TURN_TIMEOUT_MS,
        })
        .toEqual([]);

      expect(session.issues).toEqual([]);
    });
  },
);
