// End-to-end multi-track timeline editor integration test (@cs/ui-timeline, stage 7-3) on real dsh
// + real ffmpeg + real Chromium: Gallery -> "타임라인에 넣기", right-sidebar asset drag/drop (video
// & audio), clip split, trim, move/snap, sound volume (-6 dB), subtitle editor + live overlay,
// background timeline.export (MP4 + SRT), chat citation, and light/dark themes with 0 issues.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeScript } from "../harness/llm.ts";
import {
  STEP_TIMEOUT_MS,
  createProject,
  isTitleRequest,
  removeTempFiles,
  visibleChat,
  withChat,
} from "./chat-rig.ts";
import { GALLERY_WIDE_VIEWPORT } from "./gallery-rig.ts";

const HAS_FFMPEG =
  spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempFiles();
});

const step = { timeout: STEP_TIMEOUT_MS };

interface TimelineWireClip {
  id: string;
  asset: string | null;
  in_sec: number | null;
  out_sec: number | null;
  start_sec: number;
  track: number;
}

interface TimelineWireSound {
  id: string;
  asset: string;
  start_sec: number;
  track: number;
}

interface TimelineWire {
  id: string;
  name: string;
  clips: TimelineWireClip[];
  sounds: TimelineWireSound[];
  sound_track_volumes: number[];
  subtitles: Array<{ speaker: string; text: string; start_sec: number; end_sec: number }>;
}

interface TimelineViewState {
  components: {
    proj: {
      records: Array<{
        id: string;
        operation: string | null;
        status: string;
        outputs: string[];
      }>;
    };
    timeline?: {
      timelines: TimelineWire[];
    };
  };
}

function makeScratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-it-tlview-"));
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

async function uploadFileAsset(
  page: Page,
  projectId: string,
  name: string,
  mime: string,
  bytes: Buffer,
): Promise<string> {
  const query = `project=${projectId}&name=${encodeURIComponent(name)}&mime=${encodeURIComponent(mime)}`;
  const answer = await page.evaluate<{ status: number; asset: string }>(
    `fetch(${JSON.stringify(`/api/cs/asset/upload?${query}`)}, {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}), (c) => c.charCodeAt(0)),
    }).then(async (response) => ({ status: response.status, asset: (await response.json()).asset }))`,
  );
  expect(answer.status).toBe(200);
  return answer.asset;
}

function stateOf(page: Page, projectId: string): Promise<TimelineViewState> {
  return page.evaluate<TimelineViewState>(
    `fetch(${JSON.stringify(`/api/cs/state?project=${projectId}`)}).then((r) => r.json())`,
  );
}

function rightTabButton(page: Page, title: string): Locator {
  return page
    .locator('[data-sidebar-right-open] [role="tab"], [data-dockkit-pane] [role="tab"]')
    .filter({ hasText: title })
    .locator("visible=true")
    .first();
}

const script: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Timeline view" };
  return { text: "확인했습니다." };
};

test.skipIf(!HAS_FFMPEG)(
  "timeline editor view: gallery insert, right-assets drop, split/trim/move, volume -6 dB, subtitles overlay, export, cite, light/dark",
  async () => {
    const dir = makeScratch();
    const shot1 = makeTestVideo(dir, "shot1.mp4", "320x240", "red", 2.4, 330);
    const shot2 = makeTestVideo(dir, "shot2.mp4", "320x240", "blue", 2.0, 440);
    const line1 = makeTestWav(dir, "line1.wav", 1.8, 520);

    await withChat(script, async ({ page, session }) => {
      await page.setViewportSize(GALLERY_WIDE_VIEWPORT);
      const project = await createProject(page);

      const shot1Id = await uploadFileAsset(page, project.id, "shot1.mp4", "video/mp4", shot1);
      const shot2Id = await uploadFileAsset(page, project.id, "shot2.mp4", "video/mp4", shot2);
      const line1Id = await uploadFileAsset(page, project.id, "line1.wav", "audio/wav", line1);

      // 1. Gallery -> "타임라인에 넣기" opens cs-timeline with cl1 and updates URL hash.
      await page.locator('[data-cs-view-tab="cs-gallery"]').click(step);
      const shot1Tile = page.locator(
        `[data-cs-gallery="${project.id}"] [data-cs-asset="${shot1Id}"]`,
      );
      await shot1Tile.waitFor(step);
      await shot1Tile.click(step);
      await page.locator("[data-cs-gallery-detail-insert-timeline]").click(step);

      await expect
        .poll(
          () => page.locator('[data-cs-view-tab="cs-timeline"]').getAttribute("aria-selected"),
          step,
        )
        .toBe("true");
      await expect
        .poll(() => page.evaluate<string>("window.location.hash"), step)
        .toContain("timeline=t1");

      const timelineEditor = page.locator('[data-cs-timeline-editor="t1"]');
      await timelineEditor.waitFor(step);
      const cl1Block = timelineEditor.locator('[data-cs-clip="cl1"]');
      await cl1Block.waitFor(step);

      // 2. Open right-sidebar "에셋" tab and drag shot2.mp4 onto video lane + line1.wav onto sound lane.
      await rightTabButton(page, "에셋").click(step);
      const shot2Tile = page.locator(`[data-cs-right-asset="${shot2Id}"]`);
      await shot2Tile.waitFor(step);

      const videoLane = timelineEditor.locator('[data-cs-video-track="0"]');
      const [videoLaneBox, cl1InitialBox] = await Promise.all([
        videoLane.boundingBox(),
        cl1Block.boundingBox(),
      ]);
      if (videoLaneBox === null || cl1InitialBox === null) {
        throw new Error("Missing video lane or cl1 bounding box");
      }
      const dropShot2X = Math.round(cl1InitialBox.x - videoLaneBox.x + cl1InitialBox.width + 24);
      await shot2Tile.dragTo(videoLane, {
        targetPosition: { x: dropShot2X, y: videoLaneBox.height / 2 },
        ...step,
      });

      await expect
        .poll(
          async () =>
            (await stateOf(page, project.id)).components.timeline?.timelines[0]?.clips.length ?? 0,
          step,
        )
        .toBe(2);
      await timelineEditor.locator('[data-cs-clip="cl2"]').waitFor(step);

      const line1Tile = page.locator(`[data-cs-right-asset="${line1Id}"]`);
      await line1Tile.waitFor(step);
      const soundLane = timelineEditor.locator('[data-cs-sound-track="0"]');
      await line1Tile.dragTo(soundLane, {
        targetPosition: { x: 40, y: 24 },
        ...step,
      });

      await expect
        .poll(
          async () =>
            (await stateOf(page, project.id)).components.timeline?.timelines[0]?.sounds.length ?? 0,
          step,
        )
        .toBe(1);
      await timelineEditor.locator('[data-cs-sound="sd1"]').waitFor(step);

      // Switch back right sidebar to 채팅 so composer is visible later and tracks stay spacious.
      await rightTabButton(page, "채팅").click(step);

      // 3. Select cl1, seek playhead inside cl1 (~1.0s), split via toolbar -> 3 clips in state.
      await timelineEditor.locator("[data-cs-timeline-fit]").click(step);
      const cl1Box = await cl1Block.boundingBox();
      const ruler = timelineEditor.locator("[data-cs-timeline-ruler]");
      const rulerBox = await ruler.boundingBox();
      if (cl1Box === null || rulerBox === null) throw new Error("Missing cl1 or ruler box");

      await page.mouse.click(cl1Box.x + cl1Box.width / 2, cl1Box.y + cl1Box.height / 2);
      await expect.poll(() => cl1Block.getAttribute("aria-pressed"), step).toBe("true");

      // Seek to middle of cl1 so playhead is safely > 0.1s from both edges.
      await page.mouse.click(cl1Box.x + cl1Box.width * 0.45, rulerBox.y + rulerBox.height / 2);
      const splitBtn = timelineEditor.locator("[data-cs-timeline-split]");
      await expect.poll(() => splitBtn.isDisabled(), step).toBe(false);
      await splitBtn.click(step);

      await expect
        .poll(
          async () =>
            (await stateOf(page, project.id)).components.timeline?.timelines[0]?.clips.length ?? 0,
          step,
        )
        .toBe(3);
      await timelineEditor.locator('[data-cs-clip="cl3"]').waitFor(step);

      const splitOutSec = (
        await stateOf(page, project.id)
      ).components.timeline?.timelines[0]?.clips.find((c) => c.id === "cl1")?.out_sec;
      expect(splitOutSec).not.toBeNull();
      expect(splitOutSec).not.toBeUndefined();

      // 4. Trim cl1 end handle slightly left -> verifies timeline.clip_trim persistence.
      const trimEndHandle = timelineEditor.locator('[data-cs-clip-trim-end="cl1"]');
      const trimBox = await trimEndHandle.boundingBox();
      if (trimBox === null) throw new Error("Missing trim-end handle bounding box");
      await page.mouse.move(trimBox.x + trimBox.width / 2, trimBox.y + trimBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(trimBox.x - 20, trimBox.y + trimBox.height / 2, { steps: 6 });
      await page.mouse.up();

      await expect
        .poll(async () => {
          const st = await stateOf(page, project.id);
          const first = st.components.timeline?.timelines[0]?.clips.find((c) => c.id === "cl1");
          return (
            first?.out_sec !== null &&
            first?.out_sec !== undefined &&
            splitOutSec !== null &&
            splitOutSec !== undefined &&
            first.out_sec < splitOutSec
          );
        }, step)
        .toBe(true);

      // 5. Move cl2 horizontally slightly right & back toward snap/gap -> verifies timeline.clip_move.
      const cl2Block = timelineEditor.locator('[data-cs-clip="cl2"]');
      const cl2Before = (
        await stateOf(page, project.id)
      ).components.timeline?.timelines[0]?.clips.find((c) => c.id === "cl2")?.start_sec;
      const cl2Box = await cl2Block.boundingBox();
      if (cl2Box === null || cl2Before === undefined) throw new Error("Missing cl2 block");
      await page.mouse.move(cl2Box.x + cl2Box.width / 2, cl2Box.y + cl2Box.height / 2);
      await page.mouse.down();
      await page.mouse.move(cl2Box.x + cl2Box.width / 2 + 45, cl2Box.y + cl2Box.height / 2, {
        steps: 6,
      });
      await page.mouse.up();

      await expect
        .poll(async () => {
          const st = await stateOf(page, project.id);
          return st.components.timeline?.timelines[0]?.clips.find((c) => c.id === "cl2")?.start_sec;
        }, step)
        .not.toBe(cl2Before);

      // 6. Adjust sound track volume to -6 dB via popover slider -> persists sound_track_volumes[0] === -6.
      await timelineEditor.locator('[data-cs-sound-track-volume="0"]').click(step);
      const volumePopover = timelineEditor.locator("[data-cs-timeline-volume-popover]");
      await volumePopover.waitFor(step);
      await volumePopover.locator('input[type="range"]').fill("-6");
      await expect
        .poll(async () => {
          const st = await stateOf(page, project.id);
          return st.components.timeline?.timelines[0]?.sound_track_volumes[0] ?? 0;
        }, step)
        .toBe(-6);
      await page.keyboard.press("Escape");

      // 7. Add a subtitle cue, save, seek inside [0, 2], and verify preview subtitle overlay.
      await timelineEditor.locator("[data-cs-timeline-subtitles-toggle]").click(step);
      const subPanel = timelineEditor.locator("[data-cs-timeline-subtitle-panel]");
      await subPanel.waitFor(step);
      await subPanel.locator("[data-cs-timeline-subtitle-add]").click(step);
      await subPanel.locator('[data-cs-timeline-subtitle-speaker="0"]').fill("민수");
      await subPanel.locator('[data-cs-timeline-subtitle-start="0"]').fill("0");
      await subPanel.locator('[data-cs-timeline-subtitle-end="0"]').fill("2");
      await subPanel.locator('[data-cs-timeline-subtitle-text="0"]').fill("안녕!");
      await subPanel.locator("[data-cs-timeline-subtitle-save]").click(step);

      await expect
        .poll(
          async () =>
            (await stateOf(page, project.id)).components.timeline?.timelines[0]?.subtitles.length ??
            0,
          step,
        )
        .toBe(1);

      // Seek to ~0.3s so subtitle is visible in the preview frame.
      await page.mouse.click(rulerBox.x + 10, rulerBox.y + rulerBox.height / 2);
      const overlay = timelineEditor.locator("[data-cs-timeline-subtitle-overlay]");
      await overlay.waitFor(step);
      expect(await overlay.innerText()).toContain("민수: 안녕!");

      // 8. Export timeline -> waits for background ffmpeg MP4 + SRT outputs and shows toolbar links.
      await timelineEditor.locator("[data-cs-timeline-export]").click(step);
      const mp4Link = timelineEditor.locator("[data-cs-timeline-exported-mp4]");
      const srtLink = timelineEditor.locator("[data-cs-timeline-exported-srt]");
      await mp4Link.waitFor({ timeout: 30_000 });
      await srtLink.waitFor(step);
      expect(await mp4Link.getAttribute("href")).toContain("/api/cs/asset?id=");
      expect(await srtLink.getAttribute("href")).toContain("/api/cs/asset?id=");

      // 9. Cite timeline into chat composer via "채팅에 인용".
      await page.locator("[data-cs-timeline-cite]").click(step);
      const inputBox = visibleChat(page).locator('[contenteditable="true"]').first();
      await expect
        .poll(async () => (await inputBox.textContent()) ?? "", step)
        .toContain("cs:timeline/t1");

      // 10. Verify light and dark themes render cleanly with zero runtime issues.
      const viewerBgLight = await timelineEditor
        .locator("[data-cs-timeline-viewer]")
        .evaluate(
          "getComputedStyle(document.querySelector('[data-cs-timeline-viewer]')).backgroundColor",
        );
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForFunction(
        `document.body.hasAttribute("data-ds-dark-theme")`,
        undefined,
        step,
      );
      const viewerBgDark = await timelineEditor
        .locator("[data-cs-timeline-viewer]")
        .evaluate(
          "getComputedStyle(document.querySelector('[data-cs-timeline-viewer]')).backgroundColor",
        );
      expect(viewerBgDark).not.toBe(viewerBgLight);
      await page.emulateMedia({ colorScheme: "light" });
      await page.waitForFunction(
        `!document.body.hasAttribute("data-ds-dark-theme")`,
        undefined,
        step,
      );

      expect(session.issues).toEqual([]);
    });
  },
);
