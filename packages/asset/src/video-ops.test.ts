/**
 * Real-ffmpeg tests of `asset.grab_still` and `asset.cut_segment`: extracting first, last, and
 * timestamped PNG frames (checking pixel colors and fragmented-MP4 fallback), cutting H.264/AAC
 * segments (with and without audio), failure outside video bounds, deterministic reuse, and
 * cross-project isolation.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import CsFfmpeg, { FfmpegError } from "@cs/ffmpeg";
import CsProject, {
  type AssetId,
  type ProjectId,
  type ProjectRecord,
  type RunRequest,
} from "@cs/project";
import { OTHER_SESSION, tempRoot, userOrigin } from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import { Context } from "@deepseek-ai/cordis";
import { afterEach, describe, expect, it, vi } from "vitest";
import CsAsset, { ASSET_OPERATIONS } from "./index.ts";

const ffmpegAvailable = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const disposers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});

async function mountReal() {
  const root = tempRoot();
  const ctx = new Context();
  disposers.push(async () => {
    await ctx.fiber.dispose();
  });
  const services = provideChatServices(ctx);
  await ctx
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 1,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  await ctx.plugin(CsFfmpeg, {}).await();
  await ctx.plugin(CsAsset, { publicBaseUrl: "", maxUploadBytes: 50 * 1024 * 1024 }).await();
  const project = await chatProject(ctx.csProject, services, "VideoMain", userOrigin());
  const other = await chatProject(
    ctx.csProject,
    services,
    "VideoOther",
    userOrigin({ session: OTHER_SESSION }),
    OTHER_SESSION,
  );
  return { root, ctx, project, other };
}

function makeScratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-asset-video-"));
  disposers.push(() => {
    rmSync(dir, { recursive: true, force: true });
    return Promise.resolve();
  });
  return dir;
}

/** Generate a 2-second MP4: red `[0..1s)` followed by blue `[1..2s]`, optional audio & fragmentation. */
function generateTwoColorVideo(
  dir: string,
  name: string,
  options: { withAudio?: boolean; fragmented?: boolean } = {},
): string {
  const out = join(dir, name);
  const args = [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=0xff0000:s=160x90:d=1:r=10",
    "-f",
    "lavfi",
    "-i",
    "color=c=0x0000ff:s=160x90:d=1:r=10",
    ...(options.withAudio === true ? ["-f", "lavfi", "-i", "sine=f=440:d=2"] : []),
    "-filter_complex",
    "[0:v][1:v]concat=n=2:v=1:a=0[v]",
    "-map",
    "[v]",
    ...(options.withAudio === true ? ["-map", "2:a", "-c:a", "aac", "-shortest"] : []),
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    ...(options.fragmented === true ? ["-movflags", "frag_keyframe+empty_moov"] : []),
    out,
  ];
  execFileSync("ffmpeg", args);
  return out;
}

/** Read the top-left RGB triplet of a PNG file using ffmpeg rawvideo output. */
function sampleRgb(pngPath: string): [number, number, number] {
  const raw = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    pngPath,
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);
  return [raw[0] ?? 0, raw[1] ?? 0, raw[2] ?? 0];
}

async function importVideoFile(
  ctx: Context,
  project: ProjectId,
  filePath: string,
  name: string,
): Promise<AssetId> {
  const staged = ctx.csAsset.stage(project, readFileSync(filePath), {
    mime: "video/mp4",
    name,
  });
  const res = await ctx.csProject.run({
    ...userOrigin({ session: null }),
    project,
    operation: ASSET_OPERATIONS.import,
    params: {},
    inputs: [{ role: "file", ref: { asset: staged } }],
  });
  const asset = res.outputs[0];
  if (asset === undefined) throw new Error("Expected imported asset ID.");
  return asset;
}

async function runAndWait(ctx: Context, request: RunRequest): Promise<ProjectRecord> {
  const queued = await ctx.csProject.run(request);
  expect(queued.record?.status).toBe("pending");
  expect(queued.outputs).toEqual([]);
  const id = queued.record?.id;
  if (id === undefined) throw new Error("Expected pending record ID.");
  await ctx.csProject.wait(request.project, [id]);
  return ctx.csProject.getRecord(request.project, id);
}

describe.skipIf(!ffmpegAvailable)("asset video operations with real ffmpeg", () => {
  it("extracts first, timestamped, and last PNG frames and falls back on fragmented MP4", async () => {
    const { ctx, project, other } = await mountReal();
    const scratch = makeScratch();
    mkdirSync(scratch, { recursive: true });

    const twoColorPath = generateTwoColorVideo(scratch, "two-color.mp4", { withAudio: true });
    const videoId = await importVideoFile(ctx, project, twoColorPath, "two-color.mp4");

    const first = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.grabStill,
      params: { at: "first" },
      inputs: [{ role: "video", ref: { asset: videoId } }],
    });
    expect(first.status).toBe("done");
    const firstId = first.outputs[0];
    if (firstId === undefined) throw new Error("Missing first still.");
    expect(ctx.csAsset.find(firstId)).toMatchObject({
      mime: "image/png",
      name: "still.png",
      width: 160,
      height: 90,
    });
    const [r1, , b1] = sampleRgb(ctx.csAsset.path(firstId));
    expect(r1).toBeGreaterThan(200);
    expect(b1).toBeLessThan(40);

    // Numeric string timestamp at 1.5s lands inside the blue half.
    const mid = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.grabStill,
      params: { at: "1.5" },
      inputs: [{ role: "video", ref: { asset: videoId } }],
    });
    const midId = mid.outputs[0];
    if (midId === undefined) throw new Error("Missing mid still.");
    const [r2, , b2] = sampleRgb(ctx.csAsset.path(midId));
    expect(b2).toBeGreaterThan(200);
    expect(r2).toBeLessThan(40);

    // Last frame also lands inside the blue half; identical canonical params reuse earlier outputs.
    const last1 = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.grabStill,
      params: {},
      inputs: [{ role: "video", ref: { asset: videoId } }],
    });
    const last2 = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.grabStill,
      params: { at: "last" },
      inputs: [{ role: "video", ref: { asset: videoId } }],
    });
    const last3 = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.grabStill,
      params: { at: "last" },
      inputs: [{ role: "video", ref: { asset: videoId } }],
    });
    const last1Id = last1.outputs[0];
    if (last1Id === undefined) throw new Error("Missing last still.");
    const [rLast, , bLast] = sampleRgb(ctx.csAsset.path(last1Id));
    expect(bLast).toBeGreaterThan(200);
    expect(rLast).toBeLessThan(40);
    expect(last2.outputs[0]).toBe(last1Id);
    expect(last2.cost?.reused).toBe(false);
    expect(last3.outputs[0]).toBe(last2.outputs[0]);
    expect(last3.cost?.reused).toBe(true);

    // Fragmented MP4: force first two ffmpeg seek attempts to fail so full-decode fallback runs.
    const fragPath = generateTwoColorVideo(scratch, "fragmented.mp4", {
      fragmented: true,
      withAudio: true,
    });
    const fragId = await importVideoFile(ctx, project, fragPath, "fragmented.mp4");
    const origRun = ctx.csFfmpeg.run.bind(ctx.csFfmpeg);
    let failCount = 2;
    const spy = vi.spyOn(ctx.csFfmpeg, "run").mockImplementation((request) => {
      if (request.argv[0] === "ffmpeg" && failCount > 0) {
        failCount -= 1;
        return Promise.reject(new FfmpegError("seek failed", "simulated failure"));
      }
      return origRun(request);
    });
    const fragStill = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.grabStill,
      params: { at: "last" },
      inputs: [{ role: "video", ref: { asset: fragId } }],
    });
    spy.mockRestore();
    expect(fragStill.status).toBe("done");
    const fragOut = fragStill.outputs[0];
    if (fragOut === undefined) throw new Error("Missing fragmented still.");
    const [, , bFrag] = sampleRgb(ctx.csAsset.path(fragOut));
    expect(bFrag).toBeGreaterThan(200);

    // Cross-project video input is refused before creating a record.
    await expect(
      ctx.csProject.run({
        ...userOrigin({ session: null }),
        project: other,
        operation: ASSET_OPERATIONS.grabStill,
        params: { at: "first" },
        inputs: [{ role: "video", ref: { asset: videoId } }],
      }),
    ).rejects.toMatchObject({ code: "invalid_inputs" });
  });

  it("cuts video segments in the background without blocking immediate project edits", async () => {
    const { ctx, project } = await mountReal();
    const scratch = makeScratch();
    mkdirSync(scratch, { recursive: true });

    const withAudioPath = generateTwoColorVideo(scratch, "with-audio.mp4", { withAudio: true });
    const silentPath = generateTwoColorVideo(scratch, "silent.mp4", { withAudio: false });
    const withAudioId = await importVideoFile(ctx, project, withAudioPath, "with-audio.mp4");
    const silentId = await importVideoFile(ctx, project, silentPath, "silent.mp4");

    // Hold a cut_segment ffmpeg run and confirm an immediate asset.tag completes without waiting for it.
    const cutGate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const realFfmpegRun = ctx.csFfmpeg.run.bind(ctx.csFfmpeg);
    const gateSpy = vi.spyOn(ctx.csFfmpeg, "run").mockImplementation(async (request) => {
      entered.resolve();
      await cutGate.promise;
      return await realFfmpegRun(request);
    });

    const queuedCut = await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.cutSegment,
      params: { in_sec: 0.5, out_sec: 1.5 },
      inputs: [{ role: "video", ref: { asset: withAudioId } }],
    });
    expect(queuedCut.record?.status).toBe("pending");
    await entered.promise;
    const immediateTag = await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.tag,
      params: { add: ["hero"] },
      inputs: [{ role: "asset", ref: { asset: withAudioId } }],
    });
    expect(immediateTag.record?.status).toBe("done");
    const cutId = queuedCut.record?.id;
    if (cutId === undefined) throw new Error("Missing queued cut ID.");
    // Pipeline grab_still on the unfinished cut_segment record using `after: [cutId]`.
    const queuedChainedStill = await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      after: [cutId],
      operation: ASSET_OPERATIONS.grabStill,
      params: { at: "last" },
      inputs: [{ role: "video", ref: { record: cutId, output: 0 } }],
    });
    expect(queuedChainedStill.record?.status).toBe("pending");
    const chainedStillId = queuedChainedStill.record?.id;
    if (chainedStillId === undefined) throw new Error("Missing chained still ID.");
    cutGate.resolve();
    gateSpy.mockRestore();
    await ctx.csProject.wait(project, [cutId, chainedStillId]);
    const chainedStill = ctx.csProject.getRecord(project, chainedStillId);
    expect(chainedStill.status).toBe("done");
    expect(chainedStill.outputs).toHaveLength(1);
    const cutAudio = ctx.csProject.getRecord(project, cutId);
    expect(cutAudio.status).toBe("done");
    const segId = cutAudio.outputs[0];
    if (segId === undefined) throw new Error("Missing cut segment.");
    expect(ctx.csAsset.find(segId)).toMatchObject({
      mime: "video/mp4",
      name: "segment.mp4",
      width: 160,
      height: 90,
    });
    const segProbe = await ctx.csFfmpeg.probe(ctx.csAsset.path(segId));
    expect(segProbe.hasAudio).toBe(true);
    expect(segProbe.durationSec ?? 0).toBeGreaterThan(0.8);
    expect(segProbe.durationSec ?? 0).toBeLessThan(1.3);

    // Deterministic reuse returns the same segment ID.
    const cutAgain = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.cutSegment,
      params: { in_sec: 0.5, out_sec: 1.5 },
      inputs: [{ role: "video", ref: { asset: withAudioId } }],
    });
    expect(cutAgain.outputs).toEqual([segId]);
    expect(cutAgain.cost?.reused).toBe(true);

    // Silent video cut works without failing on missing audio stream.
    const cutSilent = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.cutSegment,
      params: { in_sec: 0, out_sec: 0.8 },
      inputs: [{ role: "video", ref: { asset: silentId } }],
    });
    expect(cutSilent.status).toBe("done");
    const silentSeg = cutSilent.outputs[0];
    if (silentSeg === undefined) throw new Error("Missing silent segment.");
    expect((await ctx.csFfmpeg.probe(ctx.csAsset.path(silentSeg))).hasAudio).toBe(false);

    // Out-of-range cut past video end fails with operation_failed and imports no object.
    const objectsDir = join(
      ctx.csProject.openProject(project).path,
      ".comfy-studio",
      "assets",
      "objects",
    );
    const beforeFiles = readdirSync(objectsDir).length;
    const outOfRange = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.cutSegment,
      params: { in_sec: 5, out_sec: 6 },
      inputs: [{ role: "video", ref: { asset: withAudioId } }],
    });
    expect(outOfRange.outputs).toEqual([]);
    expect(outOfRange.status).toBe("failed");
    expect(outOfRange.error).toMatchObject({
      code: "operation_failed",
      message: expect.stringContaining("between 5s and 6s"),
    });
    expect(readdirSync(objectsDir)).toHaveLength(beforeFiles);
    expect(existsSync(join(scratch, "segment.mp4"))).toBe(false);
  });
});
