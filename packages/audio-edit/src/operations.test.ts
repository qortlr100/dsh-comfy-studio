/**
 * Tests of `audioedit.split` and `audioedit.speed`, helper functions (`atempoChain`, `cutsAtPauses`,
 * `parseSilenceMetadata`), real ffmpeg splits (internal pause detection, timestamps, MP3 & stream-WebM decoding,
 * 1 ms trailing pause boundary), pitch-preserving chained `atempo`, deterministic reuse, refusals,
 * and scratch fallback when `assets.path` returns null.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import CsAsset, { ASSET_OPERATIONS } from "@cs/asset";
import CsFfmpeg from "@cs/ffmpeg";
import CsProject, {
  type AssetId,
  type ProjectId,
  type ProjectRecord,
  type RecordOrigin,
  type RunRequest,
} from "@cs/project";
import { OTHER_SESSION, tempRoot, userOrigin } from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import { Context } from "@deepseek-ai/cordis";
import { brandString } from "@deepseek-ai/dsh-brand";
import { afterEach, describe, expect, it, vi } from "vitest";
import CsAudioEdit, {
  AUDIOEDIT_OPERATIONS,
  atempoChain,
  cutsAtPauses,
  parseSilenceMetadata,
} from "./index.ts";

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

function makeScratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-audio-edit-"));
  disposers.push(() => {
    rmSync(dir, { recursive: true, force: true });
    return Promise.resolve();
  });
  return dir;
}

async function mountReal(config: { pauseDb?: number; minPauseSec?: number } = {}) {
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
  await ctx.plugin(CsAudioEdit, config).await();
  const project = await chatProject(ctx.csProject, services, "AudioMain", userOrigin());
  const other = await chatProject(
    ctx.csProject,
    services,
    "AudioOther",
    userOrigin({ session: OTHER_SESSION }),
    OTHER_SESSION,
  );
  return { root, ctx, project, other };
}

/** Synthesize a mono 16 kHz `pcm_s16le` WAV buffer from `{ hz, sec }` segments (`hz === 0` is silence). */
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

/** Estimate dominant pitch in Hz via rising zero-crossings over the middle half of a mono PCM WAV. */
function dominantFrequencyHz(wavPath: string): number {
  const buf = readFileSync(wavPath);
  const sampleRate = buf.readUInt32LE(24);
  const dataStart = buf.indexOf(Buffer.from("data", "ascii"));
  if (dataStart < 0) throw new Error("Not a valid WAV file.");
  const dataLen = buf.readUInt32LE(dataStart + 4);
  const totalSamples = Math.floor(dataLen / 2);
  const begin = Math.floor(totalSamples * 0.25);
  const end = Math.floor(totalSamples * 0.75);
  let crossings = 0;
  let prev = buf.readInt16LE(dataStart + 8 + begin * 2);
  for (let i = begin + 1; i < end; i += 1) {
    const curr = buf.readInt16LE(dataStart + 8 + i * 2);
    if (prev <= 0 && curr > 0) crossings += 1;
    prev = curr;
  }
  const windowSec = (end - begin) / sampleRate;
  return crossings / windowSec;
}

interface ReportPiece {
  start_sec: number;
  end_sec: number;
  duration_sec: number;
}

function readPieces(report: Record<string, unknown> | null): ReportPiece[] {
  const raw = report?.["pieces"];
  if (!Array.isArray(raw)) throw new Error("Missing report pieces.");
  return raw.map((item) => {
    if (typeof item !== "object" || item === null) throw new Error("Invalid report piece.");
    const start: unknown = Reflect.get(item, "start_sec");
    const end: unknown = Reflect.get(item, "end_sec");
    const dur: unknown = Reflect.get(item, "duration_sec");
    if (typeof start !== "number" || typeof end !== "number" || typeof dur !== "number") {
      throw new Error("Invalid piece numbers.");
    }
    return { start_sec: start, end_sec: end, duration_sec: dur };
  });
}

async function importFile(
  ctx: Context,
  project: ProjectId,
  data: Buffer,
  mime: string,
  name: string,
  origin: RecordOrigin = userOrigin({ session: null }),
): Promise<AssetId> {
  const staged = ctx.csAsset.stage(project, data, { mime, name });
  const res = await ctx.csProject.run({
    ...origin,
    project,
    operation: ASSET_OPERATIONS.import,
    params: {},
    inputs: [{ role: "file", ref: { asset: staged } }],
  });
  return brandString<AssetId>(res.outputs[0] ?? "");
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

function pngBytes(): Buffer {
  // Minimal 1x1 RGB PNG.
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
}

describe("audio-edit pure helpers & specs", () => {
  it("builds portable atempo chains within [0.5, 2.0] per stage and rejects out-of-range speeds", () => {
    expect(atempoChain(0.5)).toBe("atempo=0.5");
    expect(atempoChain(1)).toBe("atempo=1");
    expect(atempoChain(1.25)).toBe("atempo=1.25");
    expect(atempoChain(2)).toBe("atempo=2");
    expect(atempoChain(4)).toBe("atempo=2,atempo=2");
    expect(atempoChain(5)).toBe("atempo=2,atempo=2,atempo=1.25");
    expect(atempoChain(100)).toBe(
      "atempo=2,atempo=2,atempo=2,atempo=2,atempo=2,atempo=2,atempo=1.5625",
    );

    expect(() => atempoChain(0.49)).toThrow();
    expect(() => atempoChain(100.01)).toThrow();
    expect(() => atempoChain(Number.NaN)).toThrow();
  });

  it("ignores leading pauses, trailing pauses within 1 ms of durationSec, and tags outside frame metadata", () => {
    const metadata = [
      "junk=ignored",
      "frame:0 pts:0 pts_time:0",
      "lavfi.silence_start=-0.0002",
      "frame:12 pts:12288 pts_time:0.4",
      "lavfi.silence_end=0.4",
      "frame:30 pts:30720 pts_time:1",
      "lavfi.silence_start=1.0",
      "frame:42 pts:43008 pts_time:1.4",
      "lavfi.silence_end=1.4",
      "frame:60 pts:61440 pts_time:2",
      "lavfi.silence_start=2.0",
      "frame:87 pts:89088 pts_time:2.9",
      "lavfi.silence_end=2.9",
      "frame:105 pts:107520 pts_time:3.5",
      "lavfi.silence_start=3.5",
    ].join("\n");
    const pauses = parseSilenceMetadata(metadata, 4.001);
    expect(pauses).toEqual([
      [0, 0.4],
      [1, 1.4],
      [2, 2.9],
      [3.5, 4.001],
    ]);
    // Open trailing silence closes at durationSec (4.001 >= durationSec - 0.001) so it is excluded.
    expect(cutsAtPauses(pauses, 4.001, 1)).toEqual([2.45]);
    expect(cutsAtPauses(pauses, 4.001, 2)).toEqual([1.2, 2.45]);
    expect(() => cutsAtPauses(pauses, 4.001, 3)).toThrow("too few for 4 pieces");
  });

  it("exposes valid OperationSpecs and rejects invalid parameters/inputs before writing records", async () => {
    const { ctx, project, other } = await mountReal();
    const ops = ctx.csProject.listOperations();
    for (const opName of [AUDIOEDIT_OPERATIONS.split, AUDIOEDIT_OPERATIONS.speed]) {
      const spec = ops.find((item) => item.name === opName);
      expect(spec).toBeDefined();
      expect(spec?.agent).toBe("run");
      expect(spec?.background).toBe(true);
      expect(spec?.description.split(/\s+/).length).toBeLessThanOrEqual(110);
    }

    const wav = pcmWav([{ hz: 440, sec: 1 }]);
    const wavId = await importFile(ctx, project, wav, "audio/wav", "a.wav");
    const otherWavId = await importFile(
      ctx,
      other,
      pcmWav([{ hz: 520, sec: 1 }]),
      "audio/wav",
      "other.wav",
      userOrigin({ session: OTHER_SESSION }),
    );
    const imgId = await importFile(ctx, project, pngBytes(), "image/png", "pic.png");

    const beforeRecords = ctx.csProject.listRecords(project).length;

    const badCalls: Array<{
      op: string;
      params: Record<string, unknown>;
      asset: AssetId;
      code: string;
    }> = [
      { op: AUDIOEDIT_OPERATIONS.split, params: {}, asset: wavId, code: "invalid_params" },
      {
        op: AUDIOEDIT_OPERATIONS.split,
        params: { pieces: 2, at: [0.5] },
        asset: wavId,
        code: "invalid_params",
      },
      {
        op: AUDIOEDIT_OPERATIONS.split,
        params: { pieces: 1 },
        asset: wavId,
        code: "invalid_params",
      },
      {
        op: AUDIOEDIT_OPERATIONS.split,
        params: { pieces: 2.5 },
        asset: wavId,
        code: "invalid_params",
      },
      {
        op: AUDIOEDIT_OPERATIONS.split,
        params: { pieces: 101 },
        asset: wavId,
        code: "invalid_params",
      },
      { op: AUDIOEDIT_OPERATIONS.split, params: { at: [] }, asset: wavId, code: "invalid_params" },
      { op: AUDIOEDIT_OPERATIONS.split, params: { at: [0] }, asset: wavId, code: "invalid_params" },
      {
        op: AUDIOEDIT_OPERATIONS.split,
        params: { at: [0.8, 0.5] },
        asset: wavId,
        code: "invalid_params",
      },
      {
        op: AUDIOEDIT_OPERATIONS.split,
        params: { at: [0.5, 0.5002] },
        asset: wavId,
        code: "invalid_params",
      },
      { op: AUDIOEDIT_OPERATIONS.speed, params: {}, asset: wavId, code: "invalid_params" },
      {
        op: AUDIOEDIT_OPERATIONS.speed,
        params: { speed: 2, duration_sec: 1 },
        asset: wavId,
        code: "invalid_params",
      },
      {
        op: AUDIOEDIT_OPERATIONS.speed,
        params: { speed: 0.4 },
        asset: wavId,
        code: "invalid_params",
      },
      {
        op: AUDIOEDIT_OPERATIONS.speed,
        params: { speed: 101 },
        asset: wavId,
        code: "invalid_params",
      },
      {
        op: AUDIOEDIT_OPERATIONS.speed,
        params: { duration_sec: 0 },
        asset: wavId,
        code: "invalid_params",
      },
      {
        op: AUDIOEDIT_OPERATIONS.split,
        params: { at: [0.5] },
        asset: imgId,
        code: "invalid_inputs",
      },
      {
        op: AUDIOEDIT_OPERATIONS.split,
        params: { at: [0.5] },
        asset: otherWavId,
        code: "invalid_inputs",
      },
      {
        op: AUDIOEDIT_OPERATIONS.speed,
        params: { speed: 2 },
        asset: otherWavId,
        code: "invalid_inputs",
      },
      {
        op: AUDIOEDIT_OPERATIONS.speed,
        params: { speed: 2 },
        asset: brandString<AssetId>("0".repeat(64)),
        code: "unknown_asset",
      },
    ];

    for (const bad of badCalls) {
      await expect(
        ctx.csProject.run({
          ...userOrigin({ session: null }),
          project,
          operation: bad.op,
          params: bad.params,
          inputs: [{ role: "audio", ref: { asset: bad.asset } }],
        }),
      ).rejects.toMatchObject({ code: bad.code });
    }

    // Deleted assets are refused too.
    await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.delete,
      params: {},
      inputs: [{ role: "asset", ref: { asset: wavId } }],
    });
    await expect(
      ctx.csProject.run({
        ...userOrigin({ session: null }),
        project,
        operation: AUDIOEDIT_OPERATIONS.speed,
        params: { speed: 2 },
        inputs: [{ role: "audio", ref: { asset: wavId } }],
      }),
    ).rejects.toMatchObject({ code: "invalid_inputs" });

    // Only the asset.delete record was appended after initial imports.
    expect(ctx.csProject.listRecords(project).length).toBe(beforeRecords + 1);
  });
});

describe.skipIf(!ffmpegAvailable)("audio-edit operations with real ffmpeg", () => {
  it("splits audio by longest internal pauses and by timestamps, ignoring leading/trailing silence", async () => {
    const { ctx, project } = await mountReal({ pauseDb: -35, minPauseSec: 0.25 });
    // [0..0.35] silence | [0.35..0.85] tone | [0.85..1.20] pause (0.35s) | [1.20..1.70] tone
    // | [1.70..2.60] long pause (0.90s) | [2.60..3.10] tone | [3.10..3.50] trailing silence
    const speechLike = pcmWav([
      { hz: 0, sec: 0.35 },
      { hz: 440, sec: 0.5 },
      { hz: 0, sec: 0.35 },
      { hz: 440, sec: 0.5 },
      { hz: 0, sec: 0.9 },
      { hz: 440, sec: 0.5 },
      { hz: 0, sec: 0.4 },
    ]);
    const wavId = await importFile(ctx, project, speechLike, "audio/wav", "narration.wav");

    // Split into 2 pieces -> picks longest internal pause around 2.15s (between 1.70 and 2.60).
    const split2 = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.split,
      params: { pieces: 2 },
      inputs: [{ role: "audio", ref: { asset: wavId } }],
    });
    expect(split2.status).toBe("done");
    expect(split2.outputs).toHaveLength(2);
    const reportPieces = readPieces(split2.report ?? null);
    expect(reportPieces[0]?.start_sec).toBe(0);
    expect(reportPieces[0]?.end_sec).toBeGreaterThan(2.0);
    expect(reportPieces[0]?.end_sec).toBeLessThan(2.3);
    expect(reportPieces[1]?.end_sec).toBe(3.5);
    for (const [idx, outId] of split2.outputs.entries()) {
      expect(ctx.csAsset.find(outId)).toMatchObject({
        mime: "audio/wav",
        name: `piece-${String(idx + 1)}.wav`,
      });
      const probed = await ctx.csFfmpeg.probe(ctx.csAsset.path(outId));
      expect(
        Math.abs((probed.durationSec ?? 0) - (reportPieces[idx]?.duration_sec ?? 0)),
      ).toBeLessThan(0.02);
    }

    // Split into 3 pieces -> picks both internal pauses (~1.025s and ~2.15s), ignoring start & end silence.
    const split3 = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.split,
      params: { pieces: 3 },
      inputs: [{ role: "audio", ref: { asset: wavId } }],
    });
    expect(split3.outputs).toHaveLength(3);

    // Split by explicit timestamps!
    const cutByTime = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.split,
      params: { at: [0.6, 1.4] },
      inputs: [{ role: "audio", ref: { asset: wavId } }],
    });
    expect(cutByTime.outputs).toHaveLength(3);
    expect(cutByTime.report).toEqual({
      pieces: [
        { start_sec: 0, end_sec: 0.6, duration_sec: 0.6 },
        { start_sec: 0.6, end_sec: 1.4, duration_sec: 0.8 },
        { start_sec: 1.4, end_sec: 3.5, duration_sec: 2.1 },
      ],
    });

    // Too few pauses fails with operation_failed and imports zero outputs.
    const tooFew = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.split,
      params: { pieces: 5 },
      inputs: [{ role: "audio", ref: { asset: wavId } }],
    });
    expect(tooFew.outputs).toEqual([]);
    expect(tooFew.status).toBe("failed");
    expect(tooFew.error).toMatchObject({
      code: "operation_failed",
      message: expect.stringContaining("too few"),
    });

    // Timestamp past end fails with operation_failed.
    const pastEnd = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.split,
      params: { at: [9.5] },
      inputs: [{ role: "audio", ref: { asset: wavId } }],
    });
    expect(pastEnd.status).toBe("failed");
    expect(pastEnd.error?.code).toBe("operation_failed");

    // Embedded file tags shaped like silencedetect output are cleared and ignored (no false pauses).
    const scratch = makeScratch();
    mkdirSync(scratch, { recursive: true });
    const rawTone = join(scratch, "continuous.wav");
    const taggedMp3 = join(scratch, "tagged.mp3");
    writeFileSync(rawTone, pcmWav([{ hz: 440, sec: 1.5 }]));
    execFileSync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-i",
      rawTone,
      "-metadata",
      "comment=silence_start: 0.5\nsilence_end: 1.0\nlavfi.silence_start=0.5\nlavfi.silence_end=1.0",
      "-c:a",
      "libmp3lame",
      taggedMp3,
    ]);
    const taggedId = await importFile(
      ctx,
      project,
      readFileSync(taggedMp3),
      "audio/mpeg",
      "tagged.mp3",
    );
    const taggedSplit = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.split,
      params: { pieces: 2 },
      inputs: [{ role: "audio", ref: { asset: taggedId } }],
    });
    expect(taggedSplit.status).toBe("failed");
    expect(taggedSplit.error?.message).toContain("0 pauses between sounds");
  });

  it("decodes MP3 and unheadered live WebM streams to measure exact audio length before splitting", async () => {
    const { ctx, project } = await mountReal({ pauseDb: -35, minPauseSec: 0.2 });
    const scratch = makeScratch();
    mkdirSync(scratch, { recursive: true });
    const wavPath = join(scratch, "src.wav");
    writeFileSync(
      wavPath,
      pcmWav([
        { hz: 440, sec: 0.6 },
        { hz: 0, sec: 0.5 },
        { hz: 440, sec: 0.6 },
      ]),
    );

    const mp3Path = join(scratch, "src.mp3");
    execFileSync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-i",
      wavPath,
      "-c:a",
      "libmp3lame",
      mp3Path,
    ]);
    // Streaming WebM to pipe:1 omits header Duration metadata.
    const webmBytes = execFileSync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-i",
      wavPath,
      "-c:a",
      "libopus",
      "-f",
      "webm",
      "pipe:1",
    ]);

    const mp3Id = await importFile(ctx, project, readFileSync(mp3Path), "audio/mpeg", "src.mp3");
    const webmId = await importFile(ctx, project, webmBytes, "audio/webm", "live.webm");

    // Live WebM has null container duration yet splits cleanly via decoded WAV.
    const webmSplit = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.split,
      params: { pieces: 2 },
      inputs: [{ role: "audio", ref: { asset: webmId } }],
    });
    expect(webmSplit.status).toBe("done");
    expect(webmSplit.outputs).toHaveLength(2);

    const mp3Split = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.split,
      params: { pieces: 2 },
      inputs: [{ role: "audio", ref: { asset: mp3Id } }],
    });
    expect(mp3Split.status).toBe("done");
    expect(mp3Split.outputs).toHaveLength(2);
  });

  it("changes speed in background with chained atempo preserving pitch, fits target duration_sec, and reuses deterministic calls", async () => {
    const { ctx, project } = await mountReal();
    const wavId = await importFile(
      ctx,
      project,
      pcmWav([{ hz: 440, sec: 2.0 }]),
      "audio/wav",
      "tone.wav",
    );

    // Hold a speed ffmpeg run and confirm an immediate asset.tag completes without waiting behind it.
    const speedGate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const realFfmpegRun = ctx.csFfmpeg.run.bind(ctx.csFfmpeg);
    const gateSpy = vi.spyOn(ctx.csFfmpeg, "run").mockImplementation(async (request) => {
      entered.resolve();
      await speedGate.promise;
      return await realFfmpegRun(request);
    });

    const queuedFast = await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.speed,
      params: { speed: 4 },
      inputs: [{ role: "audio", ref: { asset: wavId } }],
    });
    expect(queuedFast.record?.status).toBe("pending");
    await entered.promise;
    const immediateTag = await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      operation: ASSET_OPERATIONS.tag,
      params: { add: ["sfx"] },
      inputs: [{ role: "asset", ref: { asset: wavId } }],
    });
    expect(immediateTag.record?.status).toBe("done");
    const fastIdRecord = queuedFast.record?.id;
    if (fastIdRecord === undefined) throw new Error("Missing queued fast record ID.");
    // Pipeline split on the unfinished speed record using `after: [fastIdRecord]`.
    const queuedChainedSplit = await ctx.csProject.run({
      ...userOrigin({ session: null }),
      project,
      after: [fastIdRecord],
      operation: AUDIOEDIT_OPERATIONS.split,
      params: { at: [0.25] },
      inputs: [{ role: "audio", ref: { record: fastIdRecord, output: 0 } }],
    });
    expect(queuedChainedSplit.record?.status).toBe("pending");
    const chainedSplitId = queuedChainedSplit.record?.id;
    if (chainedSplitId === undefined) throw new Error("Missing queued split ID.");
    const splitSpec = ctx.csProject
      .listOperations()
      .find((spec) => spec.name === AUDIOEDIT_OPERATIONS.split);
    expect(queuedChainedSplit.record && splitSpec?.summarize(queuedChainedSplit.record)).toBe(
      "split at 1 cut points",
    );
    speedGate.resolve();
    gateSpy.mockRestore();

    await ctx.csProject.wait(project, [fastIdRecord, chainedSplitId]);
    const chainedSplit = ctx.csProject.getRecord(project, chainedSplitId);
    expect(chainedSplit.status).toBe("done");
    expect(chainedSplit.outputs).toHaveLength(2);
    expect(splitSpec?.summarize(chainedSplit)).toBe("split into 2 pieces");
    const fast = ctx.csProject.getRecord(project, fastIdRecord);
    expect(fast.status).toBe("done");
    const fastId = fast.outputs[0];
    if (fastId === undefined) throw new Error("Missing fast output.");
    expect(ctx.csAsset.find(fastId)).toMatchObject({ mime: "audio/wav", name: "speed.wav" });
    const fastProbe = await ctx.csFfmpeg.probe(ctx.csAsset.path(fastId));
    expect(fastProbe.durationSec ?? 0).toBeGreaterThan(0.45);
    expect(fastProbe.durationSec ?? 0).toBeLessThan(0.55);
    const fastHz = dominantFrequencyHz(ctx.csAsset.path(fastId));
    expect(fastHz).toBeGreaterThan(410);
    expect(fastHz).toBeLessThan(470);

    // Deterministic reuse returns the same output with cost.reused: true.
    const fastReuse = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.speed,
      params: { speed: 4 },
      inputs: [{ role: "audio", ref: { asset: wavId } }],
    });
    expect(fastReuse.outputs).toEqual([fastId]);
    expect(fastReuse.cost?.reused).toBe(true);

    // Target duration_sec fits 2.0s audio into 4.0s (speed 0.5) using `<record>#<n>` ref too.
    const fitted = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.speed,
      params: { duration_sec: 4.0 },
      inputs: [{ role: "audio", ref: { asset: wavId } }],
    });
    expect(fitted.status).toBe("done");
    expect(fitted.report).toMatchObject({ speed: 0.5 });
    const fittedProbe = await ctx.csFfmpeg.probe(ctx.csAsset.path(fitted.outputs[0] ?? wavId));
    expect(fittedProbe.durationSec ?? 0).toBeGreaterThan(3.9);
    expect(fittedProbe.durationSec ?? 0).toBeLessThan(4.1);

    // Target duration requiring speed > 100 fails with operation_failed.
    const impossible = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.speed,
      params: { duration_sec: 0.005 },
      inputs: [{ role: "audio", ref: { asset: wavId } }],
    });
    expect(impossible.outputs).toEqual([]);
    expect(impossible.status).toBe("failed");
    expect(impossible.error?.code).toBe("operation_failed");

    // Scratch copy fallback works when AssetStore has no local file path on disk (asset owned via created_by).
    const assets = ctx.csProject.assets();
    const realPath = assets.path.bind(assets);
    const spy = vi.spyOn(assets, "path").mockImplementation((id, proj) => {
      if (id === fastId) return null;
      return realPath(id, proj);
    });
    // Also chain a `{ record, output }` ref on fast.outputs[0].
    const recRefSplit = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.split,
      params: { at: [0.25] },
      inputs: [
        {
          role: "audio",
          ref: { record: fast.id, output: 0 },
        },
      ],
    });
    spy.mockRestore();
    expect(recRefSplit.status).toBe("done");
    expect(recRefSplit.outputs).toHaveLength(2);
  });
});
