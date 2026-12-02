/**
 * Video processing operations of `@cs/asset`: `asset.grab_still` (PNG still extraction for
 * inspection and continuous I2V shot workflows) and `asset.cut_segment` (frame-accurate H.264/AAC
 * clip cutting), executed through `ctx.csFfmpeg`.
 *
 * Follows DreamVerse `@dv/asset-pool` (MIT, commit ec0ac62760); see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/asset/video-ops
 */
import type CsFfmpeg from "@cs/ffmpeg";
import { FfmpegError } from "@cs/ffmpeg";
import { OperationFailure, ProjectError, type OperationSpec } from "@cs/project";
import type {
  AssetId,
  OperationContext,
  ProjectId,
  ProjectState,
  RunRequest,
} from "@cs/project/types";
import { z as zod } from "zod";
import { OPERATION_LABELS } from "./strings.ts";
import {
  ASSET_COMPONENT,
  ASSET_OPERATIONS,
  type AssetSegmentReport,
  type AssetSlice,
  type AssetStillReport,
  type StillAt,
  type StoredAsset,
} from "./types.ts";

/** File names written inside an operation's scratch directory. */
export const STILL_FILE = "still.png";
export const SEGMENT_FILE = "segment.mp4";

const MIN_SEGMENT_SEC = 0.001;

/** Subset of `CsFfmpeg` needed by the video asset operations. */
export type AssetFfmpeg = Pick<CsFfmpeg, "available" | "probe" | "run">;

/** Dependencies supplied to {@link assetVideoOperations}. */
export interface VideoOperationDeps {
  entry(asset: AssetId): StoredAsset | undefined;
  path(asset: AssetId): string;
  pathIn?: (project: ProjectId, asset: AssetId) => string | null;
  ffmpeg?: () => AssetFfmpeg | undefined;
  inputsOf(request: RunRequest, state: ProjectState, role: string): AssetId[];
  libraryOf(state: ProjectState): AssetSlice;
  requireInLibrary(slice: AssetSlice, assets: AssetId[]): void;
}

const cutSegmentSchema = zod.object({
  in_sec: zod.number(),
  out_sec: zod.number(),
});

function roundMs(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

/**
 * Parse `at` for `asset.grab_still` strictly (`precondition`): accepts undefined (defaults to
 * `"last"`), `"first"`, `"last"`, non-negative finite number, or non-empty numeric string `>= 0`.
 */
export function parseStillAt(value: unknown): StillAt {
  if (value === undefined) return "last";
  if (value === "first" || value === "last") return value;
  if (typeof value === "number") {
    if (Number.isFinite(value) && value >= 0) return value;
    throw new ProjectError(
      "invalid_params",
      "`at` must be 'first', 'last', or a non-negative number.",
    );
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed !== "") {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
    throw new ProjectError(
      "invalid_params",
      "`at` must be 'first', 'last', or a non-negative seconds value.",
    );
  }
  throw new ProjectError(
    "invalid_params",
    "`at` must be 'first', 'last', or a non-negative number.",
  );
}

/** Lenient summary helper for `grab_still` records (never throws). */
export function summaryStillAt(value: unknown): StillAt {
  try {
    return parseStillAt(value);
  } catch {
    return "last";
  }
}

function parseCutTimes(params: Record<string, unknown>): { inSec: number; outSec: number } {
  const parsed = cutSegmentSchema.safeParse(params);
  if (!parsed.success) {
    throw new ProjectError("invalid_params", "Pass numeric `in_sec` and `out_sec` in seconds.");
  }
  const { in_sec: rawIn, out_sec: rawOut } = parsed.data;
  if (!Number.isFinite(rawIn) || !Number.isFinite(rawOut)) {
    throw new ProjectError("invalid_params", "`in_sec` and `out_sec` must be finite numbers.");
  }
  if (rawIn < 0) {
    throw new ProjectError(
      "invalid_params",
      `The in point ${String(rawIn)}s is before the video's start.`,
    );
  }
  if (rawOut <= rawIn || rawOut - rawIn < MIN_SEGMENT_SEC) {
    throw new ProjectError(
      "invalid_params",
      `The out point ${String(rawOut)}s must be at least ${String(MIN_SEGMENT_SEC)}s after in point ${String(rawIn)}s.`,
    );
  }
  return { inSec: roundMs(rawIn), outSec: roundMs(rawOut) };
}

function lastFrameAttempts(videoDurationSec: number | null): string[][] {
  const out = `{{out:${STILL_FILE}}}`;
  const attempts: string[][] = [];
  if (videoDurationSec !== null && Number.isFinite(videoDurationSec) && videoDurationSec > 0) {
    attempts.push([
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      "-ss",
      String(Math.max(0, videoDurationSec - 0.1)),
      "-i",
      "{{in:0}}",
      "-update",
      "1",
      out,
    ]);
  }
  attempts.push([
    "ffmpeg",
    "-y",
    "-loglevel",
    "error",
    "-sseof",
    "-1",
    "-i",
    "{{in:0}}",
    "-update",
    "1",
    out,
  ]);
  attempts.push([
    "ffmpeg",
    "-y",
    "-loglevel",
    "error",
    "-i",
    "{{in:0}}",
    "-an",
    "-update",
    "1",
    out,
  ]);
  return attempts;
}

/**
 * Extract one frame of a video file as PNG into `dir`.
 * @param ffmpeg - `@cs/ffmpeg` runner.
 * @param inputPath - regular file path of the project's video asset.
 * @param at - target position (`"first"`, `"last"`, or seconds).
 * @param dir - scratch directory for output.
 * @param signal - optional abort signal.
 * @returns output file path and probed dimensions when available.
 */
export async function grabStill(
  ffmpeg: AssetFfmpeg,
  inputPath: string,
  at: StillAt,
  dir: string,
  signal?: AbortSignal,
): Promise<{ path: string; width?: number; height?: number }> {
  let stillPath: string | undefined;
  const runOpts = signal === undefined ? {} : { signal };
  if (at !== "last") {
    const seek = at === "first" ? [] : ["-ss", String(at)];
    const result = await ffmpeg.run({
      argv: [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        ...seek,
        "-i",
        "{{in:0}}",
        "-frames:v",
        "1",
        `{{out:${STILL_FILE}}}`,
      ],
      inputs: [inputPath],
      outputs: [STILL_FILE],
      dir,
      ...runOpts,
    });
    stillPath = result.outputs[0];
  } else {
    const probed = await ffmpeg.probe(inputPath, runOpts);
    let lastErr: FfmpegError = new FfmpegError("No attempt to read the last frame ran.", "");
    for (const argv of lastFrameAttempts(probed.videoDurationSec ?? probed.durationSec)) {
      try {
        const result = await ffmpeg.run({
          argv,
          inputs: [inputPath],
          outputs: [STILL_FILE],
          dir,
          ...runOpts,
        });
        stillPath = result.outputs[0];
        break;
      } catch (error) {
        if (!(error instanceof FfmpegError)) throw error;
        if (error.reason === "stopped" || error.reason === "not_allowed") throw error;
        lastErr = error;
      }
    }
    if (stillPath === undefined) throw lastErr;
  }
  if (stillPath === undefined) {
    throw new FfmpegError("ffmpeg did not write a still image.", "");
  }
  const outFacts = await ffmpeg.probe(stillPath, runOpts);
  return {
    path: stillPath,
    ...(outFacts.width === null ? {} : { width: outFacts.width }),
    ...(outFacts.height === null ? {} : { height: outFacts.height }),
  };
}

/**
 * Re-encode `[inSec, outSec]` of a video file into `segment.mp4` (`H.264` + `AAC` when audio exists).
 */
export async function cutSegment(
  ffmpeg: AssetFfmpeg,
  inputPath: string,
  inSec: number,
  outSec: number,
  dir: string,
  signal?: AbortSignal,
): Promise<{ path: string; width: number; height: number; durationSec?: number }> {
  const runOpts = signal === undefined ? {} : { signal };
  const result = await ffmpeg.run({
    argv: [
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      "-i",
      "{{in:0}}",
      "-ss",
      String(inSec),
      "-to",
      String(outSec),
      "-map",
      "0:v:0",
      "-map",
      "0:a?",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-movflags",
      "+faststart",
      `{{out:${SEGMENT_FILE}}}`,
    ],
    inputs: [inputPath],
    outputs: [SEGMENT_FILE],
    dir,
    ...runOpts,
  });
  const segmentPath = result.outputs[0];
  if (segmentPath === undefined) {
    throw new FfmpegError("ffmpeg did not write the cut segment.", result.stderr);
  }
  const probed = await ffmpeg.probe(segmentPath, runOpts);
  if (probed.width === null || probed.height === null) {
    throw new Error(`The video has no frame between ${String(inSec)}s and ${String(outSec)}s.`);
  }
  const durationSec = probed.videoDurationSec ?? probed.durationSec;
  return {
    path: segmentPath,
    width: probed.width,
    height: probed.height,
    ...(durationSec === null ? {} : { durationSec }),
  };
}

function checkVideoAsset(video: AssetId, state: ProjectState, deps: VideoOperationDeps): void {
  deps.requireInLibrary(deps.libraryOf(state), [video]);
  if (deps.pathIn !== undefined && deps.pathIn(state.project.id, video) === null) {
    throw new ProjectError("invalid_inputs", "That video asset is not stored in this project.");
  }
  const entry = deps.entry(video);
  if (entry === undefined || !entry.mime.toLowerCase().startsWith("video/")) {
    throw new ProjectError(
      "invalid_inputs",
      `Asset ${String(video).slice(0, 8)} is ${entry?.mime ?? "missing"}, not a video.`,
    );
  }
}

function requireVideoInput(
  request: RunRequest,
  state: ProjectState,
  deps: VideoOperationDeps,
): void {
  const raw = request.inputs.filter((input) => input.role === "video");
  const [only] = raw;
  if (raw.length !== 1 || only === undefined) {
    throw new ProjectError("invalid_inputs", "Give exactly one input with role video.");
  }
  const ref = only.ref;
  if ("record" in ref) {
    const producer = state.components.proj.records.find((record) => record.id === ref.record);
    if (producer === undefined) {
      throw new ProjectError(
        "invalid_inputs",
        "Input does not name a video asset of the current project history.",
      );
    }
    if (producer.status === "pending" || producer.status === "running") return;
  }
  const videos = deps.inputsOf(request, state, "video");
  const [video] = videos;
  if (videos.length !== 1 || video === undefined) {
    throw new ProjectError("invalid_inputs", "Give exactly one input with role video.");
  }
  checkVideoAsset(video, state, deps);
}

function resolveVideoForRun(context: OperationContext, deps: VideoOperationDeps): string {
  const video = context.inputs.find((input) => input.role === "video")?.resolved_asset;
  if (video === undefined || video === null) {
    throw new OperationFailure("invalid_inputs", "Input `video` is required.");
  }
  try {
    deps.requireInLibrary(deps.libraryOf(context.state), [video]);
  } catch (error) {
    throw new OperationFailure(
      "invalid_inputs",
      error instanceof Error ? error.message : "That video asset is not in this project's library.",
    );
  }
  const ownPath = deps.pathIn?.(context.project, video);
  if (ownPath === null) {
    throw new OperationFailure("invalid_inputs", "That video asset is not stored in this project.");
  }
  const entry = deps.entry(video);
  if (entry === undefined || !entry.mime.toLowerCase().startsWith("video/")) {
    throw new OperationFailure(
      "invalid_inputs",
      `Asset ${String(video).slice(0, 8)} is ${entry?.mime ?? "missing"}, not a video.`,
    );
  }
  return ownPath ?? deps.path(video);
}

async function requireFfmpeg(deps: VideoOperationDeps): Promise<AssetFfmpeg> {
  const ffmpeg = deps.ffmpeg?.();
  if (ffmpeg === undefined || !(await ffmpeg.available())) {
    throw new OperationFailure("ffmpeg_unavailable", "ffmpeg is not available on this machine.");
  }
  return ffmpeg;
}

function toOperationError(error: unknown, fallbackMessage: string): Error {
  if (error instanceof Error) return error;
  return new Error(fallbackMessage);
}

/**
 * Create `asset.grab_still` and `asset.cut_segment`.
 * @param deps - asset access, project checks, and optional ffmpeg provider.
 */
export function assetVideoOperations(deps: VideoOperationDeps): OperationSpec[] {
  const grabStillSpec: OperationSpec = {
    component: ASSET_COMPONENT,
    version: "1",
    name: ASSET_OPERATIONS.grabStill,
    label: OPERATION_LABELS.grabStill,
    description:
      "Extract one frame from a video asset of this project as a PNG still (first frame, last frame, or at a timestamp in seconds), e.g. to inspect a shot or seed the next image-to-video generation.",
    params: {
      at: {
        oneOf: [{ type: "string" }, { type: "number" }],
        description:
          "`first`, `last`, or a non-negative timestamp in seconds (number or numeric string such as `6.3`); defaults to `last`.",
      },
    },
    inputs: {
      video: {
        type: "video",
        required: true,
        description: "The video asset of this project (from cs_asset_list or <record>#<n>).",
      },
    },
    outputs: [{ role: "still", type: "image" }],
    deterministic: true,
    resource: "cpu",
    background: true,
    agent: "run",
    summarize: (record) => `still at ${String(summaryStillAt(record.params["at"]))}`,
    precondition(request, state) {
      parseStillAt(request.params["at"]);
      requireVideoInput(request, state, deps);
      return Promise.resolve();
    },
    async execute(context) {
      const at = parseStillAt(context.params["at"]);
      const inputPath = resolveVideoForRun(context, deps);
      const ffmpeg = await requireFfmpeg(deps);
      try {
        const extracted = await grabStill(
          ffmpeg,
          inputPath,
          at,
          context.scratchDir,
          context.signal,
        );
        const asset = context.importAsset(
          { path: extracted.path },
          {
            mime: "image/png",
            name: STILL_FILE,
            ...(extracted.width === undefined ? {} : { width: extracted.width }),
            ...(extracted.height === undefined ? {} : { height: extracted.height }),
          },
        );
        const report: AssetStillReport = {
          at,
          ...(extracted.width === undefined ? {} : { width: extracted.width }),
          ...(extracted.height === undefined ? {} : { height: extracted.height }),
        };
        return { outputs: [asset], report: { ...report } };
      } catch (error) {
        if (context.signal.aborted) context.signal.throwIfAborted();
        throw toOperationError(error, "Failed to extract still frame.");
      }
    },
  };

  const cutSegmentSpec: OperationSpec = {
    component: ASSET_COMPONENT,
    version: "1",
    name: ASSET_OPERATIONS.cutSegment,
    label: OPERATION_LABELS.cutSegment,
    description:
      "Cut the span between `in_sec` and `out_sec` seconds from a video asset of this project into a frame-accurate H.264/AAC MP4 clip.",
    params: {
      in_sec: {
        type: "number",
        required: true,
        description: "Start time in seconds from the video's start (>= 0).",
      },
      out_sec: {
        type: "number",
        required: true,
        description: "End time in seconds from the video's start (must be after in_sec).",
      },
    },
    inputs: {
      video: {
        type: "video",
        required: true,
        description: "The video asset of this project (from cs_asset_list or <record>#<n>).",
      },
    },
    outputs: [{ role: "segment", type: "video" }],
    deterministic: true,
    resource: "cpu",
    background: true,
    agent: "run",
    summarize: (record) =>
      `segment ${String(record.params["in_sec"])}–${String(record.params["out_sec"])} s`,
    precondition(request, state) {
      parseCutTimes(request.params);
      requireVideoInput(request, state, deps);
      return Promise.resolve();
    },
    async execute(context) {
      const { inSec, outSec } = parseCutTimes(context.params);
      const inputPath = resolveVideoForRun(context, deps);
      const ffmpeg = await requireFfmpeg(deps);
      try {
        const cut = await cutSegment(
          ffmpeg,
          inputPath,
          inSec,
          outSec,
          context.scratchDir,
          context.signal,
        );
        const asset = context.importAsset(
          { path: cut.path },
          {
            mime: "video/mp4",
            name: SEGMENT_FILE,
            width: cut.width,
            height: cut.height,
            ...(cut.durationSec === undefined ? {} : { durationSec: cut.durationSec }),
          },
        );
        const report: AssetSegmentReport = {
          in_sec: inSec,
          out_sec: outSec,
          width: cut.width,
          height: cut.height,
          ...(cut.durationSec === undefined ? {} : { duration_sec: cut.durationSec }),
        };
        return { outputs: [asset], report: { ...report } };
      } catch (error) {
        if (context.signal.aborted) context.signal.throwIfAborted();
        throw toOperationError(error, "Failed to cut video segment.");
      }
    },
  };

  return [grabStillSpec, cutSegmentSpec];
}
