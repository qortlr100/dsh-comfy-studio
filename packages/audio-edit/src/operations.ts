/**
 * Audio editing operations of `@cs/audio-edit`: `audioedit.split` (split an audio asset by
 * longest silent pauses or cut timestamps into PCM WAV pieces) and `audioedit.speed`
 * (pitch-preserving `atempo`-chained retiming).
 *
 * Follows DreamVerse `@dv/audio-edit` (MIT, commit ec0ac62760); see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/audio-edit/operations
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OperationFailure, ProjectError, type OperationSpec } from "@cs/project";
import type {
  AssetId,
  OperationContext,
  OperationResult,
  ProjectState,
  RunRequest,
} from "@cs/project/types";
import { OPERATION_LABELS } from "./strings.ts";
import {
  AUDIOEDIT_COMPONENT,
  AUDIOEDIT_LIMITS,
  AUDIOEDIT_OPERATIONS,
  type AudioEditDeps,
  type AudioEditFfmpeg,
  type AudioEditSettings,
  type AudioSpeedReport,
  type AudioSplitPiece,
  type AudioSplitReport,
} from "./types.ts";

/** Round seconds to millisecond resolution for reports, cut boundaries, and comparisons. */
function ms(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

/**
 * Parse silence intervals emitted by ffmpeg's `silencedetect` filter.
 * @param stderr - filter stderr output.
 * @returns `[start, end]` pairs in seconds, in time order.
 */
export function pausesOf(stderr: string): Array<[number, number]> {
  return [...stderr.matchAll(/silence_start: (-?[\d.]+)[\s\S]*?silence_end: ([\d.]+)/g)].map(
    (match) => [Number(match[1]), Number(match[2])],
  );
}

/**
 * Choose `count` cut points at the midpoints of the longest internal pauses.
 * Pauses touching the start (`start <= 0`) or within 1 ms of the decoded end are excluded so
 * leading/trailing silence and ffprobe/silencedetect 1 us rounding do not trigger boundary cuts.
 */
export function cutsAtPauses(
  pauses: Array<[number, number]>,
  durationSec: number,
  count: number,
): number[] {
  const inside = pauses.filter(([start, end]) => start > 0 && end < durationSec - 0.001);
  if (inside.length < count) {
    throw new Error(
      `The audio has ${String(inside.length)} pauses between sounds, too few for ${String(count + 1)} pieces; ` +
        'pass "at" with the cut times instead.',
    );
  }
  return inside
    .toSorted((a, b) => b[1] - b[0] - (a[1] - a[0]))
    .slice(0, count)
    .map(([start, end]) => ms((start + end) / 2))
    .toSorted((a, b) => a - b);
}

/**
 * Build a pitch-preserving ffmpeg `atempo` filter chain for any finite factor in `[0.5, 100]`.
 * Each filter stage stays within ffmpeg's per-filter `[0.5, 2.0]` range for portability.
 */
export function atempoChain(speed: number): string {
  if (
    typeof speed !== "number" ||
    !Number.isFinite(speed) ||
    speed < AUDIOEDIT_LIMITS.minSpeed ||
    speed > AUDIOEDIT_LIMITS.maxSpeed
  ) {
    throw new RangeError(
      `"speed" is ${String(speed)}; pass ${String(AUDIOEDIT_LIMITS.minSpeed)} to ${String(AUDIOEDIT_LIMITS.maxSpeed)}.`,
    );
  }
  const factors: number[] = [];
  let remaining = speed;
  while (remaining > 2) {
    factors.push(2);
    remaining /= 2;
  }
  factors.push(Number(remaining.toFixed(6)));
  return factors.map((factor) => `atempo=${String(factor)}`).join(",");
}

function validateConfig(config: AudioEditSettings): void {
  if (!Number.isFinite(config.pauseDb)) {
    throw new ProjectError("invalid_params", "`pauseDb` configuration must be a finite number.");
  }
  if (!Number.isFinite(config.minPauseSec) || config.minPauseSec <= 0) {
    throw new ProjectError("invalid_params", "`minPauseSec` configuration must be > 0.");
  }
}

function parseSplitParams(params: Record<string, unknown>): { pieces: number } | { at: number[] } {
  const pieces = params["pieces"];
  const at = params["at"];
  if ((pieces !== undefined) === (at !== undefined)) {
    throw new ProjectError("invalid_params", 'Pass either "pieces" or "at".');
  }
  if (pieces !== undefined) {
    if (
      typeof pieces !== "number" ||
      !Number.isInteger(pieces) ||
      pieces < AUDIOEDIT_LIMITS.minPieces ||
      pieces > AUDIOEDIT_LIMITS.maxPieces
    ) {
      throw new ProjectError(
        "invalid_params",
        `"pieces" must be an integer from ${String(AUDIOEDIT_LIMITS.minPieces)} to ${String(AUDIOEDIT_LIMITS.maxPieces)}.`,
      );
    }
    return { pieces };
  }
  if (
    !Array.isArray(at) ||
    at.length === 0 ||
    at.length >= AUDIOEDIT_LIMITS.maxPieces ||
    !at.every((value): value is number => typeof value === "number" && Number.isFinite(value))
  ) {
    throw new ProjectError(
      "invalid_params",
      `"at" must be an array of 1 to ${String(AUDIOEDIT_LIMITS.maxPieces - 1)} finite timestamps in seconds.`,
    );
  }
  const times = at.map(ms);
  if (times.some((time, index) => time <= (times[index - 1] ?? 0))) {
    throw new ProjectError(
      "invalid_params",
      `"at" is ${JSON.stringify(at)}; pass cut times after 0, in increasing order, at least 1 ms apart.`,
    );
  }
  return { at: times };
}

function shownParam(value: unknown): string {
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value) ?? "undefined";
}

function parseSpeedParams(
  params: Record<string, unknown>,
): { speed: number } | { durationSec: number } {
  const speed = params["speed"];
  const durationSec = params["duration_sec"];
  if ((speed !== undefined) === (durationSec !== undefined)) {
    throw new ProjectError("invalid_params", 'Pass either "speed" or "duration_sec".');
  }
  if (speed !== undefined) {
    if (
      typeof speed !== "number" ||
      !Number.isFinite(speed) ||
      speed < AUDIOEDIT_LIMITS.minSpeed ||
      speed > AUDIOEDIT_LIMITS.maxSpeed
    ) {
      throw new ProjectError(
        "invalid_params",
        `"speed" is ${shownParam(speed)}; pass ${String(AUDIOEDIT_LIMITS.minSpeed)} to ${String(AUDIOEDIT_LIMITS.maxSpeed)}.`,
      );
    }
    return { speed };
  }
  if (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec <= 0) {
    throw new ProjectError(
      "invalid_params",
      `"duration_sec" is ${shownParam(durationSec)}; pass a finite number greater than 0.`,
    );
  }
  return { durationSec };
}

function resolveInputAudio(request: RunRequest, state: ProjectState): AssetId {
  const audioInputs = request.inputs.filter((input) => input.role === "audio");
  const [only] = audioInputs;
  if (audioInputs.length !== 1 || only === undefined) {
    throw new ProjectError("invalid_inputs", "Give exactly one input with role audio.");
  }
  const ref = only.ref;
  if ("asset" in ref) return ref.asset;
  if ("record" in ref) {
    const producer = state.components.proj.records.find((record) => record.id === ref.record);
    const output = producer?.outputs[ref.output];
    if (output !== undefined) return output;
  }
  throw new ProjectError(
    "invalid_inputs",
    "Input does not name an audio asset of the current project history.",
  );
}

function isInAssetSlice(state: ProjectState, asset: AssetId): boolean {
  const slice: unknown = Reflect.get(state.components, "asset");
  if (typeof slice !== "object" || slice === null) return true;
  const items: unknown = Reflect.get(slice, "items");
  if (typeof items !== "object" || items === null) return true;
  return Object.hasOwn(items, asset);
}

function requireAudioAsset(request: RunRequest, state: ProjectState, deps: AudioEditDeps): AssetId {
  const asset = resolveInputAudio(request, state);
  if (!deps.hasAsset(asset)) {
    throw new ProjectError(
      "invalid_inputs",
      `Audio asset ${String(asset).slice(0, 8)} does not exist.`,
    );
  }
  if (!isInAssetSlice(state, asset)) {
    throw new ProjectError("invalid_inputs", "That audio asset is not in this project's library.");
  }
  const owned =
    Object.hasOwn(state.components.proj.created_by, asset) ||
    deps.path(asset, state.project.id) !== null;
  if (!owned) {
    throw new ProjectError("invalid_inputs", "That audio asset does not belong to this project.");
  }
  const facts = deps.facts(asset, state.project.id);
  if (!facts.mime.toLowerCase().startsWith("audio/")) {
    throw new ProjectError(
      "invalid_inputs",
      `Asset ${String(asset).slice(0, 8)} is ${facts.mime}, not audio.`,
    );
  }
  return asset;
}

function resolveRunInputPath(context: OperationContext, deps: AudioEditDeps): string {
  const asset = context.inputs.find((input) => input.role === "audio")?.resolved_asset;
  if (asset === undefined || asset === null) {
    throw new OperationFailure("invalid_inputs", "Input `audio` is required.");
  }
  if (!deps.hasAsset(asset) || !isInAssetSlice(context.state, asset)) {
    throw new OperationFailure("invalid_inputs", "That audio asset is not in this project.");
  }
  const ownOrSharedPath = deps.path(asset, context.project) ?? deps.path(asset);
  if (ownOrSharedPath !== null) return ownOrSharedPath;
  const copy = join(context.scratchDir, `source-${asset.slice(0, 16)}`);
  writeFileSync(copy, deps.read(asset));
  return copy;
}

async function requireFfmpeg(deps: AudioEditDeps): Promise<AudioEditFfmpeg> {
  const ffmpeg = deps.ffmpeg();
  if (ffmpeg === undefined || !(await ffmpeg.available())) {
    throw new OperationFailure("ffmpeg_unavailable", "ffmpeg is not available on this machine.");
  }
  return ffmpeg;
}

async function probeDuration(
  ffmpeg: AudioEditFfmpeg,
  path: string,
  signal?: AbortSignal,
): Promise<number> {
  const opts = signal === undefined ? {} : { signal };
  const durationSec = (await ffmpeg.probe(path, opts)).durationSec;
  if (durationSec === null || !Number.isFinite(durationSec)) {
    throw new Error("ffprobe reports no duration for the audio.");
  }
  return durationSec;
}

async function decodeWav(
  ffmpeg: AudioEditFfmpeg,
  inputPath: string,
  dir: string,
  signal?: AbortSignal,
): Promise<{ path: string; durationSec: number }> {
  const opts = signal === undefined ? {} : { signal };
  const result = await ffmpeg.run({
    argv: [
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      "-i",
      "{{in:0}}",
      "-map",
      "0:a:0",
      "-c:a",
      "pcm_s16le",
      "{{out:decoded.wav}}",
    ],
    inputs: [inputPath],
    outputs: ["decoded.wav"],
    dir,
    ...opts,
  });
  const path = result.outputs[0];
  if (path === undefined) {
    throw new Error("ffmpeg did not write decoded WAV output.");
  }
  return { path, durationSec: await probeDuration(ffmpeg, path, signal) };
}

async function detectPauses(
  ffmpeg: AudioEditFfmpeg,
  wavPath: string,
  config: AudioEditSettings,
  dir: string,
  signal?: AbortSignal,
): Promise<Array<[number, number]>> {
  const opts = signal === undefined ? {} : { signal };
  const result = await ffmpeg.run({
    argv: [
      "ffmpeg",
      "-hide_banner",
      "-nostats",
      "-i",
      "{{in:0}}",
      "-map",
      "0:a:0",
      "-af",
      `silencedetect=noise=${String(config.pauseDb)}dB:d=${String(config.minPauseSec)}`,
      "-f",
      "null",
      "-",
    ],
    inputs: [wavPath],
    outputs: [],
    dir,
    ...opts,
  });
  return pausesOf(result.stderr);
}

/**
 * Split one audio file into `pcm_s16le` WAV segments inside `dir`.
 * Decodes first so VBR MP3 headers or un-headered live WebM streams report exact sample duration.
 */
export async function splitAudio(
  ffmpeg: AudioEditFfmpeg,
  inputPath: string,
  cut: { pieces: number } | { at: number[] },
  config: AudioEditSettings,
  dir: string,
  signal?: AbortSignal,
): Promise<Array<{ file: string; piece: AudioSplitPiece }>> {
  const opts = signal === undefined ? {} : { signal };
  const { path: decodedPath, durationSec } = await decodeWav(ffmpeg, inputPath, dir, signal);
  const times =
    "at" in cut
      ? cut.at.map(ms)
      : cutsAtPauses(
          await detectPauses(ffmpeg, decodedPath, config, dir, signal),
          durationSec,
          cut.pieces - 1,
        );
  const endSec = ms(durationSec);
  const late = times.find((time) => time >= endSec);
  if (late !== undefined) {
    throw new Error(
      `The cut at ${String(late)}s is not before the audio's end at ${String(endSec)}s.`,
    );
  }
  let start = 0;
  const pieces = [...times, endSec].map((end): AudioSplitPiece => {
    const piece: AudioSplitPiece = {
      start_sec: start,
      end_sec: end,
      duration_sec: ms(end - start),
    };
    start = end;
    return piece;
  });
  if (pieces.some((piece) => piece.duration_sec <= 0)) {
    throw new Error("Cut points produced an empty piece; choose timestamps farther apart.");
  }
  const outputNames = pieces.map((_piece, index) => `piece-${String(index + 1)}.wav`);
  const { outputs } = await ffmpeg.run({
    argv: [
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      "-i",
      "{{in:0}}",
      ...pieces.flatMap((piece, index) => [
        "-map",
        "0:a:0",
        "-ss",
        String(piece.start_sec),
        "-to",
        String(piece.end_sec),
        "-c:a",
        "pcm_s16le",
        `{{out:piece-${String(index + 1)}.wav}}`,
      ]),
    ],
    inputs: [decodedPath],
    outputs: outputNames,
    dir,
    ...opts,
  });
  return pieces.map((piece, index) => {
    const file = outputs[index];
    if (file === undefined) {
      throw new Error(`ffmpeg did not write output piece ${String(index + 1)}.`);
    }
    return { file, piece };
  });
}

/**
 * Retime one audio file with pitch preservation via chained `atempo` filters into `speed.wav`.
 */
export async function speedAudio(
  ffmpeg: AudioEditFfmpeg,
  inputPath: string,
  change: { speed: number } | { durationSec: number },
  dir: string,
  signal?: AbortSignal,
): Promise<{ file: string; speed: number; durationSec: number }> {
  const opts = signal === undefined ? {} : { signal };
  let sourcePath = inputPath;
  let speed: number;
  if ("speed" in change) {
    speed = change.speed;
  } else {
    const decoded = await decodeWav(ffmpeg, inputPath, dir, signal);
    sourcePath = decoded.path;
    speed = decoded.durationSec / change.durationSec;
    if (
      !Number.isFinite(speed) ||
      speed < AUDIOEDIT_LIMITS.minSpeed ||
      speed > AUDIOEDIT_LIMITS.maxSpeed
    ) {
      throw new Error(
        `Fitting ${String(ms(decoded.durationSec))}s into ${String(change.durationSec)}s needs speed ${String(ms(speed))}, ` +
          `outside ${String(AUDIOEDIT_LIMITS.minSpeed)} to ${String(AUDIOEDIT_LIMITS.maxSpeed)}.`,
      );
    }
  }
  const filter = atempoChain(speed);
  const result = await ffmpeg.run({
    argv: [
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      "-i",
      "{{in:0}}",
      "-map",
      "0:a:0",
      "-af",
      filter,
      "-c:a",
      "pcm_s16le",
      "{{out:speed.wav}}",
    ],
    inputs: [sourcePath],
    outputs: ["speed.wav"],
    dir,
    ...opts,
  });
  const file = result.outputs[0];
  if (file === undefined) {
    throw new Error("ffmpeg did not write speed.wav.");
  }
  const outDuration = await probeDuration(ffmpeg, file, signal);
  return { file, speed: ms(speed), durationSec: ms(outDuration) };
}

/**
 * Create the operation specifications of `@cs/audio-edit`.
 */
export function audioEditOperations(deps: AudioEditDeps): OperationSpec[] {
  const splitSpec: OperationSpec = {
    component: AUDIOEDIT_COMPONENT,
    version: "1",
    name: AUDIOEDIT_OPERATIONS.split,
    label: OPERATION_LABELS.split,
    description:
      "Cut an audio asset into 16-bit PCM WAV pieces that together cover it, such as splitting narration into one line per shot. " +
      'Pass "pieces" (2 to 100) to split at its longest internal pauses, or "at" with cut timestamps in seconds.',
    inputs: {
      audio: {
        type: "audio",
        required: true,
        description: "The audio asset of this project (from cs_asset_list or <record>#<n>).",
      },
    },
    params: {
      pieces: {
        type: "integer",
        description: "How many pieces to cut at the longest internal pauses (2 to 100).",
      },
      at: {
        type: "array",
        items: { type: "number" },
        description: "Cut timestamps in seconds from audio start, in ascending order.",
      },
    },
    outputs: [{ role: "piece", type: "audio" }],
    // Silence-based splitting also depends on plugin Config (pauseDb, minPauseSec), which reuse checks do not compare.
    deterministic: false,
    resource: "cpu",
    agent: "run",
    summarize: (record) => `split into ${String(record.outputs.length)} pieces`,
    precondition(request, state) {
      validateConfig(deps.config());
      parseSplitParams(request.params);
      requireAudioAsset(request, state, deps);
      return Promise.resolve();
    },
    async execute(context): Promise<OperationResult> {
      const config = deps.config();
      validateConfig(config);
      const cut = parseSplitParams(context.params);
      const inputPath = resolveRunInputPath(context, deps);
      const ffmpeg = await requireFfmpeg(deps);
      try {
        const split = await splitAudio(
          ffmpeg,
          inputPath,
          cut,
          config,
          context.scratchDir,
          context.signal,
        );
        const outputs = split.map(({ file, piece }, index) =>
          context.importAsset(
            { path: file },
            {
              mime: "audio/wav",
              name: `piece-${String(index + 1)}.wav`,
              durationSec: piece.duration_sec,
            },
          ),
        );
        const report: AudioSplitReport = { pieces: split.map(({ piece }) => piece) };
        return { outputs, report: { ...report } };
      } catch (error) {
        if (context.signal.aborted) context.signal.throwIfAborted();
        throw error;
      }
    },
  };

  const speedSpec: OperationSpec = {
    component: AUDIOEDIT_COMPONENT,
    version: "1",
    name: AUDIOEDIT_OPERATIONS.speed,
    label: OPERATION_LABELS.speed,
    description:
      "Play an audio asset faster or slower without changing pitch, such as fitting speech to a shot duration. " +
      'Pass either "speed" (0.5 to 100, e.g. 1.2 plays 20% faster) or "duration_sec" (target duration in seconds). Outputs a 16-bit PCM WAV asset.',
    inputs: {
      audio: {
        type: "audio",
        required: true,
        description: "The audio asset of this project (from cs_asset_list or <record>#<n>).",
      },
    },
    params: {
      speed: {
        type: "number",
        description: `Speed factor from ${String(AUDIOEDIT_LIMITS.minSpeed)} to ${String(AUDIOEDIT_LIMITS.maxSpeed)}.`,
      },
      duration_sec: {
        type: "number",
        description: "Target output duration in seconds (> 0); fitted speed must land in 0.5..100.",
      },
    },
    outputs: [{ role: "audio", type: "audio" }],
    deterministic: true,
    resource: "cpu",
    agent: "run",
    summarize: (record) =>
      record.params["speed"] === undefined
        ? `fitted to ${shownParam(record.params["duration_sec"])} s`
        : `speed ×${shownParam(record.params["speed"])}`,
    precondition(request, state) {
      parseSpeedParams(request.params);
      requireAudioAsset(request, state, deps);
      return Promise.resolve();
    },
    async execute(context): Promise<OperationResult> {
      const change = parseSpeedParams(context.params);
      const inputPath = resolveRunInputPath(context, deps);
      const ffmpeg = await requireFfmpeg(deps);
      try {
        const result = await speedAudio(
          ffmpeg,
          inputPath,
          change,
          context.scratchDir,
          context.signal,
        );
        const asset = context.importAsset(
          { path: result.file },
          {
            mime: "audio/wav",
            name: "speed.wav",
            durationSec: result.durationSec,
          },
        );
        const report: AudioSpeedReport = {
          speed: result.speed,
          duration_sec: result.durationSec,
        };
        return { outputs: [asset], report: { ...report } };
      } catch (error) {
        if (context.signal.aborted) context.signal.throwIfAborted();
        throw error;
      }
    },
  };

  return [splitSpec, speedSpec];
}
