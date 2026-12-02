/**
 * Service, operation, placeholder/stale lineage, and real `@cs/ffmpeg` multi-track export tests for `@cs/timeline`.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import CsAsset, { ASSET_OPERATIONS } from "@cs/asset";
import CsFfmpeg from "@cs/ffmpeg";
import CsProject, {
  ProjectError,
  type AssetId,
  type OperationSpec,
  type ProjectId,
  type ProjectRecord,
  type RunRequest,
} from "@cs/project";
import { agentOrigin, tempRoot, userOrigin } from "@cs/project/testing/support";
import { provideChatServices } from "@cs/project/testing/workspaces";
import { Context } from "@deepseek-ai/cordis";
import { brandString } from "@deepseek-ai/dsh-brand";
import { afterEach, describe, expect, it } from "vitest";
import CsTimeline, {
  describeTimeline,
  evenFrameDimension,
  TIMELINE_COMPONENT,
  TIMELINE_MENTION_KIND,
  TIMELINE_OPERATIONS,
} from "./index.ts";

const disposers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});

async function setupStudio(withFfmpeg: boolean): Promise<{
  ctx: Context;
  root: string;
  project: ProjectId;
}> {
  const root = tempRoot();
  const ctx = new Context();
  disposers.push(async () => {
    await ctx.fiber.dispose();
  });
  provideChatServices(ctx);
  if (withFfmpeg) {
    await ctx.plugin(CsFfmpeg, {}).await();
  }
  await ctx
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 1,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  await ctx.plugin(CsAsset, { publicBaseUrl: "", maxUploadBytes: 50 * 1024 * 1024 }).await();
  await ctx.plugin(CsTimeline, {}).await();
  const folder = await ctx.csProject.newProjectFolder("TimelineStudioTest");
  const projectInfo = await ctx.csProject.createProject(
    folder,
    "Timeline Studio Test",
    userOrigin({ session: null }),
  );
  return { ctx, root, project: projectInfo.id };
}

async function importBytes(
  ctx: Context,
  project: ProjectId,
  bytes: Uint8Array,
  mime: string,
  name: string,
): Promise<AssetId> {
  const staged = ctx.csAsset.stage(project, bytes, { mime, name });
  const res = await ctx.csProject.run({
    ...userOrigin({ session: null }),
    project,
    operation: ASSET_OPERATIONS.import,
    params: {},
    inputs: [{ role: "file", ref: { asset: staged } }],
  });
  return brandString<AssetId>(res.outputs[0] ?? "");
}

function makeTestVideo(
  dir: string,
  name: string,
  size: string,
  color: string,
  durationSec: number,
  freqHz?: number,
): Uint8Array {
  const out = join(dir, name);
  const audioArgs =
    freqHz === undefined
      ? ["-an"]
      : [
          "-f",
          "lavfi",
          "-i",
          `sine=frequency=${String(freqHz)}:sample_rate=44100:duration=${String(durationSec)}`,
          "-c:a",
          "aac",
          "-shortest",
        ];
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
      ...audioArgs,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      out,
    ],
    { stdio: "pipe" },
  );
  return readFileSync(out);
}

function makeTestWav(dir: string, name: string, durationSec: number, freqHz: number): Uint8Array {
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

async function runExportAndWait(ctx: Context, request: RunRequest): Promise<ProjectRecord> {
  const queued = await ctx.csProject.run(request);
  expect(queued.record?.status).toBe("pending");
  const id = queued.record?.id;
  if (id === undefined) throw new Error("Expected pending record ID.");
  await ctx.csProject.wait(request.project, [id]);
  return ctx.csProject.getRecord(request.project, id);
}

describe("CsTimeline service & operations", () => {
  it("registers all 25 operations within the 110-word description limit and enforces delete proposal", async () => {
    const { ctx, project } = await setupStudio(false);
    const ops = ctx.csProject
      .listOperations()
      .filter((spec) => spec.component === TIMELINE_COMPONENT);
    expect(ops).toHaveLength(25);
    expect(ops.map((spec) => spec.name).toSorted()).toEqual(
      Object.values(TIMELINE_OPERATIONS).toSorted(),
    );

    for (const spec of ops) {
      const words = spec.description.trim().split(/\s+/).filter(Boolean);
      expect(words.length, `${spec.name} description exceeded 110 words`).toBeLessThanOrEqual(110);
      expect(spec.label).toBeTruthy();
    }

    const deleteSpec = ops.find((spec) => spec.name === TIMELINE_OPERATIONS.delete);
    expect(deleteSpec?.agent).toBe("propose");
    expect(
      ops
        .filter((spec) => spec.agent === "propose")
        .map((spec) => spec.name)
        .toSorted(),
    ).toEqual([
      "timeline.clip_remove",
      "timeline.delete",
      "timeline.sound_remove",
      "timeline.sound_track_remove",
      "timeline.video_track_remove",
    ]);
    const exportSpec = ops.find((spec) => spec.name === TIMELINE_OPERATIONS.export);
    expect(exportSpec?.background).toBe(true);
    expect(exportSpec?.resource).toBe("cpu");
    expect(ctx.csProject.listMentionKinds()).toContain(TIMELINE_MENTION_KIND);

    // Create an empty timeline, verify monotonic IDs across undo, and propose deletion as agent.
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.create,
      params: { name: "Pilot", assets: [] },
      inputs: [],
    });

    const fixtureDir = mkdtempSync(join(tmpdir(), "cs-tl-prop-"));
    disposers.push(() => {
      rmSync(fixtureDir, { recursive: true, force: true });
      return Promise.resolve();
    });
    const wav = makeTestWav(fixtureDir, "sfx.wav", 1, 500);
    const wavAsset = await importBytes(ctx, project, wav, "audio/wav", "sfx.wav");

    const addSound1 = await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.soundAdd,
      params: { timeline: "t1", asset: wavAsset, start_sec: 0 },
      inputs: [],
    });
    expect(addSound1.report?.["sounds"]).toEqual(["sd1"]);

    await ctx.csProject.undo(project);

    const addSound2 = await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.soundAdd,
      params: { timeline: "t1", asset: wavAsset, start_sec: 0 },
      inputs: [],
    });
    expect(addSound2.report?.["sounds"]).toEqual(["sd2"]);

    const stateBeforeDelete = ctx.csProject.getState(project);
    expect(ctx.csTimeline.resolve(stateBeforeDelete, "pilot")?.id).toBe("t1");
    expect(describeTimeline(stateBeforeDelete, "t1")).toContain('Timeline t1 ("Pilot")');
    expect(describeTimeline(stateBeforeDelete, "missing")).toBeNull();

    // Direct agent deletion is blocked; proposal succeeds upon user acceptance.
    await expect(
      ctx.csProject.run({
        ...agentOrigin("turn-del-try"),
        project,
        operation: TIMELINE_OPERATIONS.delete,
        params: { timeline: "t1" },
        inputs: [],
      }),
    ).rejects.toThrow();

    const proposed = await ctx.csProject.propose({
      ...agentOrigin("turn-del"),
      project,
      operation: TIMELINE_OPERATIONS.delete,
      params: { timeline: "t1" },
      inputs: [],
    });
    await ctx.csProject.decideProposal(
      project,
      proposed.id,
      "accept",
      userOrigin({ session: null, intent: "accept timeline deletion" }),
    );
    expect(ctx.csProject.getState(project).components.timeline?.timelines).toEqual([]);
  });

  it("handles placeholder clips, input_not_ready guard, ffmpeg_unavailable, and upstream supersedes staleness", async () => {
    const { ctx, project } = await setupStudio(true);
    const fixtureDir = mkdtempSync(join(tmpdir(), "cs-tl-lineage-"));
    disposers.push(() => {
      rmSync(fixtureDir, { recursive: true, force: true });
      return Promise.resolve();
    });
    const vid1 = makeTestVideo(fixtureDir, "shot-v1.mp4", "320x240", "red", 1);
    const vid2 = makeTestVideo(fixtureDir, "shot-v2.mp4", "320x240", "green", 1);

    let holdGate: (() => void) | undefined;
    let takeIndex = 0;
    const mockShotSpec: OperationSpec = {
      name: "timeline.mock_shot",
      component: TIMELINE_COMPONENT,
      version: "1",
      description: "Mock render producing a synthetic video.",
      inputs: {},
      params: { duration_sec: { type: "number" } },
      outputs: [{ role: "video", type: "video" }],
      deterministic: false,
      resource: "gpu",
      background: true,
      summarize: () => "mock shot",
      async execute(context) {
        takeIndex += 1;
        if (takeIndex === 1) {
          await new Promise<void>((resolve) => {
            holdGate = resolve;
          });
        }
        const bytes = takeIndex === 1 ? vid1 : vid2;
        const asset = context.importAsset(bytes, {
          mime: "video/mp4",
          name: `take-${String(takeIndex)}.mp4`,
          durationSec: 1,
          width: 320,
          height: 240,
        });
        return { outputs: [asset] };
      },
    };
    const unregisterMock = ctx.csProject.registerOperation(mockShotSpec);
    disposers.push(() => {
      unregisterMock();
      return Promise.resolve();
    });

    const shot1 = await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: "timeline.mock_shot",
      params: { duration_sec: 1 },
      inputs: [],
    });
    const shot1Id = shot1.record?.id;
    if (shot1Id === undefined) throw new Error("Expected shot1 record ID.");

    // Place pending shot as placeholder clip on t1.
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.create,
      params: { name: "PlaceholderTest" },
      inputs: [{ role: "clip", ref: { record: shot1Id, output: 0 } }],
    });

    // Exporting while placeholder has asset === null rejects with input_not_ready.
    let exportErr: unknown;
    try {
      await ctx.csProject.run({
        ...userOrigin({ session: null }),
        project,
        operation: TIMELINE_OPERATIONS.export,
        params: { timeline: "t1" },
        inputs: [],
      });
    } catch (error) {
      exportErr = error;
    }
    expect(exportErr).toBeInstanceOf(ProjectError);
    if (exportErr instanceof ProjectError) {
      expect(exportErr.code).toBe("input_not_ready");
    }

    // Complete shot1 -> export succeeds -> then supersede shot1 -> export record becomes stale.
    holdGate?.();
    await ctx.csProject.wait(project, [shot1Id]);

    const firstExport = await runExportAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.export,
      params: { timeline: "t1" },
      inputs: [],
    });
    expect(firstExport.status).toBe("done");

    const shot2 = await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: "timeline.mock_shot",
      params: { duration_sec: 1 },
      inputs: [],
      supersedes: [shot1Id],
    });
    if (shot2.record !== null) await ctx.csProject.wait(project, [shot2.record.id]);

    const stateAfter = ctx.csProject.getState(project);
    expect(Object.hasOwn(stateAfter.components.proj.stale, firstExport.id)).toBe(true);
  });

  it("exports mixed-resolution clips + trimmed ranges + muted video + ducked BGM + dialogue + SRT with real ffmpeg", async () => {
    expect(evenFrameDimension(321)).toBe(322);
    expect(evenFrameDimension(240)).toBe(240);

    const { ctx, project } = await setupStudio(true);
    const fixtureDir = mkdtempSync(join(tmpdir(), "cs-tl-export-"));
    disposers.push(() => {
      rmSync(fixtureDir, { recursive: true, force: true });
      return Promise.resolve();
    });

    const v1 = await importBytes(
      ctx,
      project,
      makeTestVideo(fixtureDir, "clip1.mp4", "320x240", "blue", 2.0, 440),
      "video/mp4",
      "clip1.mp4",
    );
    const v2 = await importBytes(
      ctx,
      project,
      makeTestVideo(fixtureDir, "clip2.mp4", "640x360", "green", 2.0, 660),
      "video/mp4",
      "clip2.mp4",
    );
    const dialogue = await importBytes(
      ctx,
      project,
      makeTestWav(fixtureDir, "dialogue.wav", 1.5, 880),
      "audio/wav",
      "dialogue.wav",
    );
    const bgm = await importBytes(
      ctx,
      project,
      makeTestWav(fixtureDir, "bgm.wav", 3.0, 220),
      "audio/wav",
      "bgm.wav",
    );

    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.create,
      params: { name: "EP01", assets: [v1, v2] },
      inputs: [],
    });
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.clipTrim,
      params: { clip: "cl1", in_sec: 0, out_sec: 1.2 },
      inputs: [],
    });
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.clipTrim,
      params: { clip: "cl2", in_sec: 0.4, out_sec: 1.6 },
      inputs: [],
    });
    // Close gap left after trimming cl1 to 1.2s by moving cl2 to start immediately at 1.2s -> total 2.4s.
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.clipMove,
      params: { clip: "cl2", start_sec: 1.2 },
      inputs: [],
    });
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.mute,
      params: { timeline: "t1", target: "video_track", track: 0, muted: true },
      inputs: [],
    });
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.soundAdd,
      params: { timeline: "t1", asset: dialogue, start_sec: 0.2, track: 0 },
      inputs: [],
    });
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.soundAdd,
      params: { timeline: "t1", asset: bgm, start_sec: 0, track: 1 },
      inputs: [],
    });
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.soundTrackRename,
      params: { timeline: "t1", track: 1, name: "BGM" },
      inputs: [],
    });
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.volume,
      params: { timeline: "t1", target: "sound", track: 1, volume_db: -15 },
      inputs: [],
    });
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.subtitleSet,
      params: {
        timeline: "t1",
        subtitles: [
          { speaker: "Hana", text: "First line", start_sec: 0.2, end_sec: 1.0 },
          { speaker: "Hana", text: "Second line", start_sec: 1.3, end_sec: 2.2 },
        ],
      },
      inputs: [],
    });

    const exported = await runExportAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.export,
      params: { timeline: "t1" },
      inputs: [],
    });
    expect(exported.status).toBe("done");
    expect(exported.outputs).toHaveLength(2);

    const mp4AssetId = exported.outputs[0];
    const srtAssetId = exported.outputs[1];
    if (mp4AssetId === undefined || srtAssetId === undefined) {
      throw new Error("Expected MP4 and SRT asset outputs.");
    }
    const mp4Path = ctx.csProject.assets().path(mp4AssetId, project);
    if (mp4Path === null) throw new Error("Expected local MP4 path.");
    const probed = await ctx.csFfmpeg.probe(mp4Path);
    expect(probed.width).toBe(320);
    expect(probed.height).toBe(240);
    expect(probed.hasAudio).toBe(true);
    expect(probed.durationSec ?? 0).toBeGreaterThanOrEqual(2.2);
    expect(probed.durationSec ?? 0).toBeLessThanOrEqual(2.7);

    const srtText = Buffer.from(ctx.csProject.assets().read(srtAssetId)).toString("utf8");
    expect(srtText).toContain("00:00:00,200 --> 00:00:01,000\nHana: First line");
    expect(srtText).toContain("00:00:01,300 --> 00:00:02,200\nHana: Second line");

    // Out-of-bounds trim/split against probed video duration (2.0s) is refused before recording.
    await expect(
      ctx.csProject.run({
        ...userOrigin({ session: null }),
        project,
        operation: TIMELINE_OPERATIONS.clipTrim,
        params: { clip: "cl1", in_sec: 20 },
        inputs: [],
      }),
    ).rejects.toThrow(/not before the end/i);
    await expect(
      ctx.csProject.run({
        ...userOrigin({ session: null }),
        project,
        operation: TIMELINE_OPERATIONS.clipTrim,
        params: { clip: "cl1", out_sec: 20 },
        inputs: [],
      }),
    ).rejects.toThrow(/past the end/i);
    await expect(
      ctx.csProject.run({
        ...userOrigin({ session: null }),
        project,
        operation: TIMELINE_OPERATIONS.clipSplit,
        params: { clip: "cl1", at_sec: 20 },
        inputs: [],
      }),
    ).rejects.toThrow(/split inside/i);
  });

  it("layers multi-track overlays over a black gap base, rounds odd dims, and optionally burns subtitles", async () => {
    const { ctx, project } = await setupStudio(true);
    const fixtureDir = mkdtempSync(join(tmpdir(), "cs-tl-black-"));
    disposers.push(() => {
      rmSync(fixtureDir, { recursive: true, force: true });
      return Promise.resolve();
    });

    const topClip = await importBytes(
      ctx,
      project,
      makeTestVideo(fixtureDir, "top.mp4", "320x240", "red", 0.8, 520),
      "video/mp4",
      "top.mp4",
    );
    const bottomClip = await importBytes(
      ctx,
      project,
      makeTestVideo(fixtureDir, "bottom.mp4", "640x360", "yellow", 1.8, 330),
      "video/mp4",
      "bottom.mp4",
    );

    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.create,
      params: { name: "BlackOverlay", assets: [] },
      inputs: [],
    });
    // Put bottom clip on track 1 at 0.4s..2.2s and top clip on track 0 at 0.8s..1.6s (initial 0..0.4s is black gap).
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.clipAdd,
      params: { timeline: "t1", asset: topClip, track: 0, start_sec: 0.8 },
      inputs: [],
    });
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.clipAdd,
      params: { timeline: "t1", asset: bottomClip, track: 1, start_sec: 0.4 },
      inputs: [],
    });
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.subtitleSet,
      params: {
        timeline: "t1",
        subtitles: [{ speaker: "", text: "Burned cue", start_sec: 0.5, end_sec: 1.5 }],
      },
      inputs: [],
    });

    const exported = await runExportAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.export,
      params: { timeline: "t1", width: 321, height: 241, burn_subtitles: true },
      inputs: [],
    });
    expect(exported.status).toBe("done");
    expect(exported.report?.["burned_subtitles"]).toBe(true);

    const mp4AssetId = exported.outputs[0];
    if (mp4AssetId === undefined) throw new Error("Expected exported MP4.");
    const mp4Path = ctx.csProject.assets().path(mp4AssetId, project);
    if (mp4Path === null) throw new Error("Expected local MP4 path.");
    const probed = await ctx.csFfmpeg.probe(mp4Path);
    expect(probed.width).toBe(322);
    expect(probed.height).toBe(242);
    expect(probed.hasAudio).toBe(true);
    expect(probed.durationSec ?? 0).toBeGreaterThanOrEqual(2.0);
  });

  it("fails export cleanly with ffmpeg_unavailable when csFfmpeg is absent", async () => {
    const { ctx, project } = await setupStudio(false);
    const fixtureDir = mkdtempSync(join(tmpdir(), "cs-tl-noffmpeg-"));
    disposers.push(() => {
      rmSync(fixtureDir, { recursive: true, force: true });
      return Promise.resolve();
    });
    const video = await importBytes(
      ctx,
      project,
      makeTestVideo(fixtureDir, "one.mp4", "320x240", "black", 0.5),
      "video/mp4",
      "one.mp4",
    );
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.create,
      params: { assets: [video] },
      inputs: [],
    });
    const failed = await runExportAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: TIMELINE_OPERATIONS.export,
      params: { timeline: "t1" },
      inputs: [],
    });
    expect(failed.status).toBe("failed");
    expect(failed.error?.code).toBe("ffmpeg_unavailable");
  });
});
