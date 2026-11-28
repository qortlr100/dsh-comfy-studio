/**
 * `media.view`: turn an asset into pictures an agent can look at. An image is scaled (or cropped to a region), a video
 * becomes frames, audio becomes a spectrogram and a waveform. Every ffmpeg command is built here from checked numbers;
 * a caller never supplies an argument. Stage plan: `docs/PLAN_2-6.md`.
 *
 * @module @cs/media/view
 */
import { readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { OperationFailure } from "@cs/project";
import type { OperationContext, OperationImage, OperationResult } from "@cs/project/types";
import { z as zod } from "zod";
import { num } from "./argv.ts";
import { probeFile, readFailure } from "./probe.ts";
import { sourceOf, withFile, type MediaSource } from "./source.ts";
import { MEDIA_LIMITS, type MediaFfmpeg, type MediaDeps } from "./types.ts";

/** The largest picture one call returns, in bytes: pictures are read into memory and sent on to the model. */
export const MAX_PICTURE_BYTES = 4 * 1024 * 1024;

const FFMPEG_MISSING =
  "ffmpeg is not installed, so video and audio cannot be shown. media.inspect still gives their stored facts.";

const region = zod.object({
  x: zod.number().min(0).max(1),
  y: zod.number().min(0).max(1),
  w: zod.number().gt(0).max(1),
  h: zod.number().gt(0).max(1),
});

const viewParams = zod.object({
  detail: zod.enum(["preview", "full"]).optional(),
  times: zod.array(zod.number().min(0)).min(1).max(MEDIA_LIMITS.frames).optional(),
  count: zod.number().int().min(1).max(MEDIA_LIMITS.frames).optional(),
  start: zod.number().min(0).optional(),
  end: zod.number().min(0).optional(),
  region: region.optional(),
  audio: zod.boolean().optional(),
});

/** The validated params of a `media.view` call. */
export type ViewParams = zod.infer<typeof viewParams>;

/**
 * @param params - a call's params.
 * @returns the validated params.
 * @throws OperationFailure `invalid_params` naming the first problem and the allowed range.
 */
export function parseViewParams(params: Record<string, unknown>): ViewParams {
  const parsed = viewParams.safeParse(params);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : ` (${issue.path.join(".")})`;
  throw new OperationFailure(
    "invalid_params",
    `The parameters are not valid${where}: ${issue?.message ?? "check the ranges in the tool description"}. ` +
      `times and count allow 1 to ${String(MEDIA_LIMITS.frames)} frames; region values are fractions from 0 to 1.`,
  );
}

/**
 * The times of the frames to show: the middles of `count` equal parts of a span.
 * @param start - the span's start in seconds.
 * @param end - the span's end in seconds; above `start`.
 * @param count - how many frames.
 * @returns the times in seconds, rounded to milliseconds, in order.
 */
export function frameTimes(start: number, end: number, count: number): number[] {
  const part = (end - start) / count;
  return Array.from(
    { length: count },
    (_, index) => Math.round((start + (index + 0.5) * part) * 1000) / 1000,
  );
}

/**
 * @param bytes - a PNG or JPEG file.
 * @returns its pixel size; null for anything else.
 */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(12) === 0x49484452) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
    offset += 2 + view.getUint16(offset + 2);
  }
  return null;
}

/**
 * @param seconds - a time.
 * @returns the time as text for a picture's name, up to 2 decimals.
 */
function label(seconds: number): string {
  return String(Math.round(seconds * 100) / 100);
}

/**
 * @param edge - the longest edge a picture may have.
 * @returns the scale filter that shrinks to that edge and never enlarges.
 */
function scaleTo(edge: number): string {
  const side = (name: string): string => `'min(${String(edge)},${name})'`;
  return `scale=w=${side("iw")}:h=${side("ih")}:force_original_aspect_ratio=decrease`;
}

/** What one picture the report lists. */
interface PictureReport {
  kind: "image" | "frame" | "spectrogram" | "waveform";
  at_sec?: number;
  span_sec?: [number, number];
  width?: number;
  height?: number;
}

/** The pictures of one call and what to say about them. */
interface Shown {
  images: OperationImage[];
  pictures: PictureReport[];
  notes: string[];
  extra: Record<string, unknown>;
}

/** What one ffmpeg run over the source needs. */
interface Job {
  ffmpeg: MediaFfmpeg;
  /** The scratch directory the output goes to. */
  dir: string;
  /** The local file of the source. */
  input: string;
  /** The call's signal, which stops every command. */
  signal: AbortSignal;
}

/**
 * Run one picture-making command.
 * @param job - the file and where to work.
 * @param output - the output file name; its extension picks the encoder.
 * @param before - the arguments before `-i` (a seek).
 * @param after - the arguments between `-i` and the output (filters, quality).
 * @param timeoutMs - the time limit.
 * @returns the output's bytes.
 * @throws FfmpegError when the command fails.
 */
async function render(
  job: Job,
  output: string,
  before: string[],
  after: string[],
  timeoutMs: number,
): Promise<Buffer> {
  const result = await job.ffmpeg.run({
    argv: [
      "ffmpeg",
      "-nostdin",
      "-v",
      "error",
      "-y",
      ...before,
      "-i",
      "{{in:0}}",
      ...after,
      `{{out:${output}}}`,
    ],
    inputs: [job.input],
    outputs: [output],
    dir: job.dir,
    timeoutMs,
    signal: job.signal,
  });
  const [path] = result.outputs;
  if (path === undefined) throw new Error("ffmpeg wrote no picture.");
  return await readFile(path);
}

/**
 * Make one JPEG from the source: at the usual quality, and again at a lower one when the file is too big to send.
 * @param job - the file and where to work.
 * @param output - the output file name, ending in `.jpg`.
 * @param before - the arguments before `-i`.
 * @param filter - the video filter chain.
 * @param timeoutMs - the time limit of one run.
 * @returns the JPEG.
 * @throws OperationFailure `picture_too_large` when even the lower quality is over the limit.
 */
async function jpeg(
  job: Job,
  output: string,
  before: string[],
  filter: string,
  timeoutMs: number,
): Promise<Buffer> {
  let bytes: Buffer = Buffer.alloc(0);
  for (const quality of ["3", "12"]) {
    bytes = await render(
      job,
      output,
      before,
      ["-frames:v", "1", "-vf", filter, "-q:v", quality, "-pix_fmt", "yuvj420p"],
      timeoutMs,
    );
    if (bytes.length <= MAX_PICTURE_BYTES) return bytes;
  }
  throw new OperationFailure(
    "picture_too_large",
    "The picture is too large to show even compressed. Use detail preview or a smaller region.",
  );
}

/**
 * @param bytes - a picture.
 * @param kind - what it is.
 * @param extra - the time or span it shows.
 * @returns its line of the report.
 */
function described(
  bytes: Uint8Array,
  kind: PictureReport["kind"],
  extra: Pick<PictureReport, "at_sec" | "span_sec"> = {},
): PictureReport {
  return { kind, ...extra, ...imageSize(bytes) };
}

/**
 * @param message - the sentence.
 * @throws OperationFailure `invalid_params` always.
 */
function refuse(message: string): never {
  throw new OperationFailure("invalid_params", message);
}

/**
 * @param params - the validated params.
 * @param kind - the source's kind.
 * @throws OperationFailure `invalid_params` for a param that does not apply to the kind.
 */
function checkApplies(params: ViewParams, kind: MediaSource["kind"]): void {
  if (kind === "other") {
    refuse("This asset is not an image, a video or audio, so there is nothing to show.");
  }
  if (kind === "image") {
    const stray = (["times", "count", "start", "end", "audio"] as const).find(
      (key) => params[key] !== undefined,
    );
    if (stray !== undefined) {
      refuse(`${stray} applies to video or audio. For an image, use detail and region.`);
    }
  } else if (params.region !== undefined) {
    refuse("region applies to images only. For a video, use times or count.");
  }
  if (kind === "audio") {
    if (params.times !== undefined || params.count !== undefined) {
      refuse(
        "An audio file is shown as a spectrogram and a waveform. Use start and end for a span.",
      );
    }
  }
}

/**
 * Show an image: one picture, scaled, optionally cropped first.
 * @param job - the file and where to work, or undefined without ffmpeg.
 * @param input - the local file of the image.
 * @param source - the image.
 * @param params - the params.
 * @returns the picture.
 * @throws OperationFailure `unsupported_media` when ffmpeg cannot read the file.
 */
async function showImage(
  job: Job | undefined,
  input: string,
  source: MediaSource,
  params: ViewParams,
): Promise<Shown> {
  const name = source.facts.name;
  if (job === undefined) {
    const type = source.facts.mime.toLowerCase();
    const mediaType = (["image/png", "image/jpeg", "image/webp", "image/gif"] as const).find(
      (known) => known === type,
    );
    if (mediaType === undefined) {
      throw new OperationFailure(
        "ffmpeg_missing",
        "ffmpeg is not installed, and this image format cannot be shown as it is stored.",
      );
    }
    // The size is checked before the file is read, so a huge file is never loaded.
    if (statSync(input).size > MAX_PICTURE_BYTES) {
      throw new OperationFailure(
        "ffmpeg_missing",
        "ffmpeg is not installed, and the stored image is too large to show as it is.",
      );
    }
    const data = readFileSync(input);
    return {
      images: [{ data, mediaType, name }],
      pictures: [described(data, "image")],
      notes: [
        "ffmpeg is not installed, so the stored image is shown as it is: detail and region were not applied.",
      ],
      extra: {},
    };
  }
  const edge = params.detail === "full" ? MEDIA_LIMITS.fullEdge : MEDIA_LIMITS.previewEdge;
  const crop = params.region;
  const filters = [
    ...(crop === undefined
      ? []
      : [
          `crop=w='max(2,trunc(iw*${num(crop.w)}))':h='max(2,trunc(ih*${num(crop.h)}))':` +
            `x='trunc(iw*${num(crop.x)})':y='trunc(ih*${num(crop.y)})'`,
        ]),
    scaleTo(edge),
  ];
  let data: Buffer;
  try {
    data = await jpeg(job, "view.jpg", [], filters.join(","), MEDIA_LIMITS.frameMs);
  } catch (error) {
    throw readFailure(error, source.facts.name, job.signal);
  }
  const picture = described(data, "image");
  return {
    images: [
      { data, mediaType: "image/jpeg", name: crop === undefined ? name : `${name} (region)` },
    ],
    pictures: [picture],
    notes: [],
    extra: crop === undefined ? {} : { region: crop },
  };
}

/**
 * Show frames of a video.
 * @param job - the file and where to work.
 * @param params - the params.
 * @param durationSec - the video's duration, or null when unknown.
 * @returns the pictures.
 */
async function showFrames(
  job: Job,
  params: ViewParams,
  durationSec: number | null,
): Promise<Shown> {
  const full = params.detail === "full";
  const limit = full ? MEDIA_LIMITS.fullFrames : MEDIA_LIMITS.frames;
  const notes: string[] = [];
  let times: number[];
  if (params.times !== undefined) {
    times = params.times;
    if (params.count !== undefined) notes.push("count was ignored because times was given.");
  } else {
    const start = params.start ?? 0;
    if (durationSec === null && params.end === undefined) {
      throw new OperationFailure(
        "invalid_params",
        "The length of this video is unknown. Give times, or start and end.",
      );
    }
    const end = Math.min(params.end ?? Infinity, durationSec ?? Infinity);
    if (!(end > start)) {
      throw new OperationFailure(
        "invalid_params",
        `The span ${label(start)}–${label(end)} s is empty. Give start below end, and within the video.`,
      );
    }
    times = frameTimes(
      start,
      end,
      params.count ?? (full ? MEDIA_LIMITS.fullFrames : MEDIA_LIMITS.defaultFrames),
    );
  }
  if (times.length > limit) {
    throw new OperationFailure(
      "invalid_params",
      `detail full shows at most ${String(MEDIA_LIMITS.fullFrames)} frames; ask for fewer, or use preview for up to ${String(MEDIA_LIMITS.frames)}.`,
    );
  }
  if (durationSec !== null) {
    const past = times.find((time) => time >= durationSec);
    if (past !== undefined) {
      throw new OperationFailure(
        "invalid_params",
        `Time ${label(past)} s is past the end of the video (${label(durationSec)} s). Use times below that.`,
      );
    }
  }
  const edge = full ? MEDIA_LIMITS.fullEdge : MEDIA_LIMITS.previewEdge;
  const made = await Promise.all(
    times.map(async (time, index) => {
      try {
        const data = await jpeg(
          job,
          `frame-${String(index)}.jpg`,
          ["-ss", num(time)],
          scaleTo(edge),
          MEDIA_LIMITS.frameMs,
        );
        return { time, data };
      } catch (error) {
        if (job.signal.aborted) throw error;
        return { time, data: null };
      }
    }),
  );
  const shown = made.flatMap(({ time, data }) => (data === null ? [] : [{ time, data }]));
  const failed = made.filter(({ data }) => data === null).map(({ time }) => time);
  if (shown.length === 0) {
    throw new OperationFailure(
      "no_frame",
      "No frame could be made at those times. The file may be damaged; check it with media.inspect.",
    );
  }
  if (failed.length > 0) {
    notes.push(`No frame could be made at ${failed.map(label).join(", ")} s; they are left out.`);
  }
  return {
    images: shown.map(({ time, data }) => ({
      data,
      mediaType: "image/jpeg",
      name: `frame at ${time.toFixed(2)} s`,
    })),
    pictures: shown.map(({ time, data }) => described(data, "frame", { at_sec: time })),
    notes,
    extra: failed.length === 0 ? {} : { failed_at_sec: failed },
  };
}

/**
 * Show the sound of an audio file or a video: a spectrogram and a waveform of a span.
 * @param job - the file and where to work.
 * @param params - the params.
 * @param durationSec - the duration, or null when unknown.
 * @returns the two pictures.
 */
async function showSound(job: Job, params: ViewParams, durationSec: number | null): Promise<Shown> {
  const start = params.start ?? 0;
  if (durationSec !== null && start >= durationSec) {
    throw new OperationFailure(
      "invalid_params",
      `start ${label(start)} s is past the end (${label(durationSec)} s). Use a start below that.`,
    );
  }
  const notes: string[] = [];
  let end = Math.min(params.end ?? Infinity, durationSec ?? Infinity, start + MEDIA_LIMITS.spanSec);
  if (!Number.isFinite(end)) end = start + MEDIA_LIMITS.spanSec;
  if (params.end !== undefined && params.end > end) {
    notes.push(
      `The span was cut to end at ${label(end)} s (at most ${String(MEDIA_LIMITS.spanSec)} s are shown).`,
    );
  }
  if (!(end > start)) {
    throw new OperationFailure("invalid_params", "end must be above start.");
  }
  const seek = ["-ss", num(start), "-t", num(end - start)];
  const picture = async (name: string, filter: string): Promise<Buffer> =>
    await render(
      job,
      name,
      seek,
      ["-filter_complex", `[0:a:0]${filter}[out]`, "-map", "[out]", "-frames:v", "1"],
      MEDIA_LIMITS.audioPictureMs,
    );
  const [spectrogram, waveform] = await Promise.allSettled([
    picture("spectrogram.png", "showspectrumpic=s=1024x320:legend=1:fscale=log"),
    picture("waveform.png", "showwavespic=s=1024x200"),
  ]);
  job.signal.throwIfAborted();
  const span: [number, number] = [Math.round(start * 100) / 100, Math.round(end * 100) / 100];
  const images: OperationImage[] = [];
  const pictures: PictureReport[] = [];
  for (const [result, kind] of [
    [spectrogram, "spectrogram"],
    [waveform, "waveform"],
  ] as const) {
    if (result.status === "fulfilled" && result.value.length <= MAX_PICTURE_BYTES) {
      images.push({
        data: result.value,
        mediaType: "image/png",
        name: `${kind} ${label(span[0])}–${label(span[1])} s`,
      });
      pictures.push(described(result.value, kind, { span_sec: span }));
    } else {
      notes.push(`The ${kind} could not be made.`);
    }
  }
  if (images.length === 0) {
    throw new OperationFailure(
      "no_picture",
      "No picture could be made of this audio. The file may be damaged; check it with media.inspect.",
    );
  }
  return { images, pictures, notes, extra: {} };
}

/**
 * Run `media.view`.
 * @param context - the running call.
 * @param deps - the host's asset access and ffmpeg.
 * @returns the pictures and the report that lists them in order.
 * @throws OperationFailure for a refused call.
 */
export async function runView(
  context: OperationContext,
  deps: MediaDeps,
): Promise<OperationResult> {
  const params = parseViewParams(context.params);
  const source = sourceOf(context, deps);
  checkApplies(params, source.kind);
  const ffmpeg = deps.ffmpeg();
  const usable = ffmpeg !== undefined && (await ffmpeg.available());
  if (source.kind !== "image" && !usable) {
    throw new OperationFailure("ffmpeg_missing", FFMPEG_MISSING);
  }
  const shown = await withFile(deps, source.asset, context, async (input) => {
    if (!usable) return await showImage(undefined, input, source, params);
    const job: Job = { ffmpeg, dir: context.scratchDir, input, signal: context.signal };
    if (source.kind === "image") return await showImage(job, input, source, params);
    let probe;
    try {
      probe = await probeFile(ffmpeg, input, context.scratchDir, context.signal);
    } catch (error) {
      throw readFailure(error, source.facts.name, context.signal);
    }
    context.signal.throwIfAborted();
    const fileSec = probe.container.duration_sec ?? source.facts.duration_sec ?? null;
    if (source.kind === "audio" || params.audio === true) {
      if (source.kind === "video" && probe.audio === undefined) {
        throw new OperationFailure("no_audio", "This video has no audio stream to show.");
      }
      return await showSound(job, params, fileSec);
    }
    if (probe.video === undefined) {
      throw new OperationFailure(
        "no_video",
        "This file has no video stream to show frames of. Use audio true for its sound.",
      );
    }
    // Frames exist only as long as the picture runs, which can end before the sound does.
    return await showFrames(job, params, probe.video.duration_sec ?? fileSec);
  });
  context.signal.throwIfAborted();
  return {
    outputs: [],
    report: {
      asset: source.asset,
      name: source.facts.name,
      pictures: shown.pictures,
      ...shown.extra,
      ...(shown.notes.length === 0 ? {} : { notes: shown.notes }),
      ...(shown.images.length === 0
        ? {}
        : {
            shown:
              shown.images.length === 1
                ? "The picture follows this result; it is not saved as an asset."
                : "The pictures follow this result in the order listed; they are not saved as assets.",
          }),
    },
    images: shown.images,
  };
}
