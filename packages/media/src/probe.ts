/**
 * The facts of a media file from one `ffprobe` call, in the short form the inspection report carries, and the one
 * sentence every operation gives for a file ffmpeg cannot or may not read.
 *
 * @module @cs/media/probe
 */
import { FfmpegError } from "@cs/ffmpeg";
import { OperationFailure } from "@cs/project";
import { z as zod } from "zod";
import { MEDIA_LIMITS, type MediaFfmpeg } from "./types.ts";

/**
 * Turn a failure of ffmpeg over the source into the operation's failure. A stop is passed on as it is; any other
 * failure says the file is not a supported media file, without ffmpeg's output, which names local paths. The format
 * list of the ffmpeg service refuses playlists and manifests (DASH, HLS, ffconcat) this way too.
 * @param error - what ffmpeg threw.
 * @param name - the asset's name, for the sentence.
 * @param signal - the call's signal; an error after it aborted is passed on.
 * @returns the error to throw.
 */
export function readFailure(error: unknown, name: string, signal: AbortSignal): unknown {
  if (signal.aborted || error instanceof OperationFailure) return error;
  if (error instanceof FfmpegError && error.reason === "stopped") return error;
  if (error instanceof FfmpegError && error.reason === "timeout") {
    return new OperationFailure(
      "media_timeout",
      `Reading ${JSON.stringify(name)} took too long; the file may be damaged. Check it with media.inspect.`,
    );
  }
  return new OperationFailure(
    "unsupported_media",
    `${JSON.stringify(name)} is not a supported media file: ffmpeg cannot read it as an image, a video or audio, ` +
      "or its format is one that opens other files. Check it with media.inspect.",
  );
}

/** What the report says about the container. */
export interface ContainerFacts {
  format?: string;
  duration_sec?: number;
  bit_rate?: number;
}

/** What the report says about the first video stream. */
export interface VideoFacts {
  codec?: string;
  width?: number;
  height?: number;
  fps?: number;
  frames?: number;
  pixel_format?: string;
  /** The stream's own duration; shorter than the container's when the audio runs longer. */
  duration_sec?: number;
}

/** What the report says about the first audio stream. */
export interface AudioFacts {
  codec?: string;
  sample_rate?: number;
  channels?: number;
  channel_layout?: string;
}

/** The probe of a file. */
export interface ProbeFacts {
  container: ContainerFacts;
  video?: VideoFacts;
  audio?: AudioFacts;
}

const text = zod.string().optional().catch(undefined);
const stream = zod.object({
  codec_type: text,
  codec_name: text,
  width: zod.number().optional().catch(undefined),
  height: zod.number().optional().catch(undefined),
  avg_frame_rate: text,
  nb_frames: text,
  pix_fmt: text,
  duration: text,
  sample_rate: text,
  channels: zod.number().optional().catch(undefined),
  channel_layout: text,
  disposition: zod
    .object({ attached_pic: zod.number().optional().catch(undefined) })
    .optional()
    .catch(undefined),
});
const output = zod.object({
  format: zod
    .object({ format_name: text, duration: text, bit_rate: text })
    .optional()
    .catch(undefined),
  streams: zod.array(stream).optional().catch(undefined),
});

/**
 * @param value - a number printed as text.
 * @returns the number, or undefined when it is not a positive finite number.
 */
function positive(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

/**
 * @param rate - a frame rate as `num/den`.
 * @returns frames per second to 3 decimals; undefined for `0/0` and the like.
 */
function fpsOf(rate: string | undefined): number | undefined {
  const [top, bottom] = (rate ?? "").split("/");
  const numerator = Number(top);
  const denominator = Number(bottom);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return undefined;
  }
  const fps = numerator / denominator;
  return fps > 0 ? Math.round(fps * 1000) / 1000 : undefined;
}

/**
 * @param json - ffprobe's `-print_format json` output.
 * @returns the facts; empty parts when the text is not what ffprobe prints.
 */
export function parseProbe(json: string): ProbeFacts {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { container: {} };
  }
  const parsed = output.safeParse(value);
  if (!parsed.success) return { container: {} };
  const { format, streams = [] } = parsed.data;
  const duration = positive(format?.duration);
  const bitRate = positive(format?.bit_rate);
  const container: ContainerFacts = {
    ...(format?.format_name === undefined ? {} : { format: format.format_name }),
    ...(duration === undefined ? {} : { duration_sec: duration }),
    ...(bitRate === undefined ? {} : { bit_rate: bitRate }),
  };
  // A picture attached to an audio file (cover art) is not the file's video.
  const video = streams.find(
    (one) => one.codec_type === "video" && one.disposition?.attached_pic !== 1,
  );
  const audio = streams.find((one) => one.codec_type === "audio");
  const facts: ProbeFacts = { container };
  if (video !== undefined) {
    const fps = fpsOf(video.avg_frame_rate);
    const frames = positive(video.nb_frames);
    const videoSec = positive(video.duration);
    facts.video = {
      ...(video.codec_name === undefined ? {} : { codec: video.codec_name }),
      ...(video.width === undefined ? {} : { width: video.width }),
      ...(video.height === undefined ? {} : { height: video.height }),
      ...(fps === undefined ? {} : { fps }),
      ...(frames === undefined ? {} : { frames }),
      ...(video.pix_fmt === undefined ? {} : { pixel_format: video.pix_fmt }),
      ...(videoSec === undefined ? {} : { duration_sec: videoSec }),
    };
  }
  if (audio !== undefined) {
    const sampleRate = positive(audio.sample_rate);
    facts.audio = {
      ...(audio.codec_name === undefined ? {} : { codec: audio.codec_name }),
      ...(sampleRate === undefined ? {} : { sample_rate: sampleRate }),
      ...(audio.channels === undefined ? {} : { channels: audio.channels }),
      ...(audio.channel_layout === undefined ? {} : { channel_layout: audio.channel_layout }),
    };
  }
  return facts;
}

/**
 * Run ffprobe on a file. The ffmpeg service restricts the input (protocol, demuxer, picture size) itself.
 * @param ffmpeg - the ffmpeg service.
 * @param path - the file.
 * @param dir - a directory to run in.
 * @param signal - the call's signal, which stops ffprobe.
 * @returns the facts.
 * @throws FfmpegError when ffprobe fails, times out, is stopped or the file's format is not allowed.
 */
export async function probeFile(
  ffmpeg: MediaFfmpeg,
  path: string,
  dir: string,
  signal?: AbortSignal,
): Promise<ProbeFacts> {
  const result = await ffmpeg.run({
    argv: [
      "ffprobe",
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      "{{in:0}}",
    ],
    inputs: [path],
    outputs: [],
    dir,
    timeoutMs: MEDIA_LIMITS.probeMs,
    ...(signal === undefined ? {} : { signal }),
  });
  return parseProbe(result.stdout);
}
