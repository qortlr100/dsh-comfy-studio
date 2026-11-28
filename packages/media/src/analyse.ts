/**
 * The analysis pass of `media.inspect` (`ebur128`, `silencedetect`, `blackdetect`, `freezedetect`, `scdet` in one
 * ffmpeg run), the readers of its results, and the warnings drawn from them.
 *
 * The detectors' results are read from frame metadata, never from stderr. ffmpeg 8 runs filter graphs on threads whose
 * log writes interleave (a filter's `[name @ 0x…]` prefix and its message are not written at once, so a result can
 * land in the middle of another line), and stderr also carries the file's own tags, which a reader of stderr could
 * mistake for results. Instead each chain ends in a `metadata=mode=print` filter that writes every frame's metadata to
 * a file in the command's directory; ffmpeg writes that file from the one filter alone, a frame at a time. Each chain
 * first deletes all metadata the decoder attached to the frames (a PNG's text chunks, for example, become frame
 * metadata and could hold anything), so the file holds only what the detectors wrote. Formats and keys were checked on
 * ffmpeg 8.0.1:
 *
 * ```text
 * frame:30   pts:30720   pts_time:3
 * lavfi.black_end=3
 * lavfi.freezedetect.freeze_start=2
 * ```
 *
 * The readers are pure functions over that text. A span still open at the end of the input has no end in the file
 * (no frame follows to carry it) and runs to the end of the analysed stretch. Every time is kept within the stretch.
 *
 * @module @cs/media/analyse
 */
import { rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { MEDIA_LIMITS, type MediaFfmpeg } from "./types.ts";
import { num } from "./argv.ts";

/** A stretch of the file in seconds, `[start, end]`. */
export type Span = [start: number, end: number];

/** The loudness of the analysed audio; a value that is not finite (silence gives `-inf` peaks) is null. */
export interface Loudness {
  integrated_lufs: number | null;
  range_lu: number | null;
  true_peak_dbtp: number | null;
}

/** What the analysis pass found. A detector that did not run leaves its field undefined. */
export interface Analysis {
  /** The seconds of the file the pass covered. */
  analysed_sec: number;
  loudness?: Loudness;
  silence?: Span[];
  black?: Span[];
  freeze?: Span[];
  cuts?: number[];
}

/** One frame of a metadata file: its time and its `key=value` lines in order. */
export interface MetaFrame {
  /** `pts_time`, or null when it is not a number. */
  time: number | null;
  values: Map<string, string>;
}

/** The file the audio chain writes its frame metadata to, in the command's directory. */
export const AUDIO_METADATA = "audio-metadata.txt";
/** The file the video chain writes its frame metadata to, in the command's directory. */
export const VIDEO_METADATA = "video-metadata.txt";
/** The file ffmpeg writes its progress to; its last block says how far the pass really got. */
export const PROGRESS_FILE = "progress.txt";

/**
 * @param text - the content of ffmpeg's `-progress` file: blocks of `key=value` lines.
 * @returns the output time of the last block in seconds, which is how much of the file the pass decoded; null
 *   when the file names none (a pass that decoded nothing).
 */
export function parseProgress(text: string): number | null {
  let last: number | null = null;
  for (const match of text.matchAll(/^out_time_us=(\d+)$/gmu)) {
    const seconds = Number(match[1]) / 1_000_000;
    if (Number.isFinite(seconds) && seconds > 0) last = seconds;
  }
  return last;
}

/**
 * @param print - the metadata filter, `metadata` or `ametadata`.
 * @param detectors - the detector filters.
 * @param unread - keys the detectors export that nothing reads, deleted before printing to keep the file small.
 * @param file - the file to print to: a bare name, relative to the command's working directory, so that no path goes
 *   into the filter string.
 * @returns the filter chain.
 */
function chain(print: string, detectors: string[], unread: string[], file: string): string {
  return [
    `${print}=mode=delete`,
    ...detectors,
    ...unread.map((key) => `${print}=mode=delete:key=${key}`),
    `${print}=mode=print:file=${file}`,
  ].join(",");
}

/**
 * The audio chain. `ebur128` with `metadata=1` puts on every 100 ms frame the integrated loudness so far
 * (`lavfi.r128.I`, LUFS), the loudness range so far (`lavfi.r128.LRA`, LU) and the true peak so far
 * (`lavfi.r128.true_peak`, linear, the maximum over channels; `lavfi.r128.true_peaks_ch<n>` per channel), so its last
 * frame holds the values of the whole stretch. `silencedetect` puts `lavfi.silence_start` and `lavfi.silence_end` on the
 * frame where it decides.
 */
export const AUDIO_CHAIN = chain(
  "ametadata",
  ["ebur128=metadata=1:peak=true:framelog=quiet", "silencedetect=noise=-50dB:d=0.5"],
  ["lavfi.r128.M", "lavfi.r128.S", "lavfi.r128.LRA.low", "lavfi.r128.LRA.high"],
  AUDIO_METADATA,
);

/**
 * The video chain: `lavfi.black_start`/`lavfi.black_end`, `lavfi.freezedetect.freeze_start`/`…freeze_end`, and
 * `lavfi.scd.time` for a cut. `scdet` also puts a score on every frame, which is deleted, so only frames with an event
 * are printed.
 */
export const VIDEO_CHAIN = chain(
  "metadata",
  ["blackdetect=d=0.3:pix_th=0.10", "freezedetect=n=-60dB:d=1", "scdet=threshold=10"],
  ["lavfi.scd.mafd", "lavfi.scd.score"],
  VIDEO_METADATA,
);

const FRAME_LINE = /^frame:\d+\s+pts:\S+\s+pts_time:(\S+)\s*$/;
const VALUE_LINE = /^([\w.-]+)=(.*)$/;

/**
 * @param value - seconds.
 * @returns the value rounded to 2 decimals.
 */
export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * @param value - a number.
 * @returns the value rounded to 1 decimal, as ffmpeg's loudness summary prints it.
 */
function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * @param text - a number as ffmpeg prints it, or `-inf`, `nan`.
 * @returns the number; null for anything that is not finite.
 */
function numberOf(text: string | undefined): number | null {
  if (text === undefined) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/**
 * Read a file that `metadata=mode=print` wrote.
 * @param text - the file's text.
 * @returns its frames in order; lines before the first frame line, and lines that are neither, are skipped.
 */
export function parseMetadata(text: string): MetaFrame[] {
  const frames: MetaFrame[] = [];
  let current: MetaFrame | undefined;
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const frame = FRAME_LINE.exec(line);
    if (frame !== null) {
      current = { time: numberOf(frame[1]), values: new Map() };
      frames.push(current);
      continue;
    }
    const value = VALUE_LINE.exec(line);
    if (value !== null && current !== undefined) current.values.set(value[1] ?? "", value[2] ?? "");
  }
  return frames;
}

/**
 * @param frames - the audio chain's frames.
 * @returns the loudness of the stretch: integrated and range from the last frame that has them, the true peak as the
 *   highest of all frames in dBTP; null when no frame carries loudness.
 */
export function parseLoudness(frames: readonly MetaFrame[]): Loudness | null {
  let integrated: number | null | undefined;
  let range: number | null | undefined;
  let peak: number | undefined;
  for (const { values } of frames) {
    if (values.has("lavfi.r128.I")) integrated = numberOf(values.get("lavfi.r128.I"));
    if (values.has("lavfi.r128.LRA")) range = numberOf(values.get("lavfi.r128.LRA"));
    const linear = numberOf(values.get("lavfi.r128.true_peak"));
    if (linear !== null) peak = Math.max(peak ?? 0, linear);
  }
  if (integrated === undefined && range === undefined && peak === undefined) return null;
  return {
    integrated_lufs: integrated == null ? null : round1(integrated),
    range_lu: range == null ? null : round1(range),
    // A peak of 0 (digital silence) is -inf dBTP.
    true_peak_dbtp: peak === undefined || peak <= 0 ? null : round1(20 * Math.log10(peak)),
  };
}

/**
 * @param value - a time.
 * @param limitSec - the end of the analysed stretch.
 * @returns the time within `[0, limitSec]`.
 */
function clamp(value: number, limitSec: number): number {
  return Math.min(Math.max(0, value), Math.max(0, limitSec));
}

/**
 * @param start - a span's start; may be slightly negative.
 * @param end - its end.
 * @param limitSec - the end of the analysed stretch.
 * @returns the span within `[0, limitSec]`, rounded to 2 decimals; null when it is empty or not numbers.
 */
function spanOf(start: number | null, end: number | null, limitSec: number): Span | null {
  if (start === null || end === null) return null;
  const from = round2(clamp(start, limitSec));
  const to = round2(clamp(end, limitSec));
  return to > from ? [from, to] : null;
}

/**
 * Pair start and end marks in order; a start with no end runs to `limitSec`. A frame can carry both marks (a freeze is
 * reported when it ends, with its start), so the marks of one frame are taken in order of their times, an end before a
 * start at the same time.
 * @param frames - the frames.
 * @param startKey - the key of a start mark.
 * @param endKey - the key of an end mark.
 * @param limitSec - the end of the analysed stretch.
 * @returns the spans.
 */
function paired(
  frames: readonly MetaFrame[],
  startKey: string,
  endKey: string,
  limitSec: number,
): Span[] {
  const spans: Span[] = [];
  let open: number | null = null;
  for (const { values } of frames) {
    const marks: { end: boolean; at: number }[] = [];
    const start = numberOf(values.get(startKey));
    const end = numberOf(values.get(endKey));
    if (start !== null) marks.push({ end: false, at: start });
    if (end !== null) marks.push({ end: true, at: end });
    marks.sort((one, two) => one.at - two.at || Number(two.end) - Number(one.end));
    for (const mark of marks) {
      if (!mark.end) {
        open = mark.at;
      } else if (open !== null) {
        const span = spanOf(open, mark.at, limitSec);
        if (span !== null) spans.push(span);
        open = null;
      }
    }
  }
  if (open !== null) {
    const span = spanOf(open, limitSec, limitSec);
    if (span !== null) spans.push(span);
  }
  return spans;
}

/**
 * @param frames - the audio chain's frames.
 * @param limitSec - the end of the analysed stretch, where a silence that never ended stops.
 * @returns the silent spans.
 */
export function parseSilence(frames: readonly MetaFrame[], limitSec: number): Span[] {
  return paired(frames, "lavfi.silence_start", "lavfi.silence_end", limitSec);
}

/**
 * @param frames - the video chain's frames.
 * @param limitSec - the end of the analysed stretch, where black that never ended stops.
 * @returns the black spans.
 */
export function parseBlack(frames: readonly MetaFrame[], limitSec: number): Span[] {
  return paired(frames, "lavfi.black_start", "lavfi.black_end", limitSec);
}

/**
 * @param frames - the video chain's frames.
 * @param limitSec - the end of the analysed stretch, where a freeze that never ended stops.
 * @returns the frozen spans.
 */
export function parseFreeze(frames: readonly MetaFrame[], limitSec: number): Span[] {
  return paired(
    frames,
    "lavfi.freezedetect.freeze_start",
    "lavfi.freezedetect.freeze_end",
    limitSec,
  );
}

/**
 * @param frames - the video chain's frames.
 * @param limitSec - the end of the analysed stretch.
 * @returns the times of the scene cuts within it, rounded to 2 decimals.
 */
export function parseCuts(frames: readonly MetaFrame[], limitSec: number): number[] {
  const times: number[] = [];
  for (const { values } of frames) {
    const time = numberOf(values.get("lavfi.scd.time"));
    if (time !== null && time >= 0 && time <= limitSec) times.push(round2(time));
  }
  return times;
}

/**
 * Read the metadata files of one analysis pass.
 * @param files - the text of each chain's file; undefined for a chain that did not run.
 * @param spanSec - the seconds the pass covered.
 * @returns what the pass found.
 */
export function analysisOf(files: { audio?: string; video?: string }, spanSec: number): Analysis {
  const analysis: Analysis = { analysed_sec: round2(spanSec) };
  if (files.audio !== undefined) {
    const frames = parseMetadata(files.audio);
    const loudness = parseLoudness(frames);
    if (loudness !== null) analysis.loudness = loudness;
    analysis.silence = parseSilence(frames, spanSec);
  }
  if (files.video !== undefined) {
    const frames = parseMetadata(files.video);
    analysis.black = parseBlack(frames, spanSec);
    analysis.freeze = parseFreeze(frames, spanSec);
    analysis.cuts = parseCuts(frames, spanSec);
  }
  return analysis;
}

/**
 * Run the analysis filters over the first `MEDIA_LIMITS.spanSec` seconds of a file in one pass.
 * @param ffmpeg - the ffmpeg service.
 * @param path - the file.
 * @param dir - the directory to run in; the metadata files are written there.
 * @param streams - which kinds of stream the file has.
 * @param fileSec - the file's duration as its container states it, or null when unknown. It is used only when
 *   ffmpeg does not say how far the pass got: the analysed span is what was really decoded, so a file without a
 *   stated duration is not taken to be as long as the limit.
 * @param signal - the call's signal, which stops ffmpeg.
 * @returns what the pass found.
 * @throws FfmpegError when ffmpeg fails, times out or is stopped.
 */
export async function analyseFile(
  ffmpeg: MediaFfmpeg,
  path: string,
  dir: string,
  streams: { video: boolean; audio: boolean },
  fileSec: number | null,
  signal?: AbortSignal,
): Promise<Analysis> {
  // stderr is only for a failure's message: the results come from the metadata files.
  const argv = [
    "ffmpeg",
    "-nostdin",
    "-nostats",
    "-hide_banner",
    "-v",
    "error",
    "-progress",
    PROGRESS_FILE,
    "-t",
    num(MEDIA_LIMITS.spanSec),
    "-i",
    "{{in:0}}",
  ];
  const outputs: string[] = [PROGRESS_FILE];
  if (streams.audio) {
    argv.push("-af", AUDIO_CHAIN);
    outputs.push(AUDIO_METADATA);
  } else argv.push("-an");
  if (streams.video) {
    argv.push("-vf", VIDEO_CHAIN);
    outputs.push(VIDEO_METADATA);
  } else argv.push("-vn");
  argv.push("-f", "null", "-");
  // A file left by an earlier pass in the same directory must not pass for this one's.
  for (const output of outputs) rmSync(join(dir, output), { force: true });
  await ffmpeg.run({
    argv,
    inputs: [path],
    outputs,
    dir,
    timeoutMs: MEDIA_LIMITS.analysisMs,
    ...(signal === undefined ? {} : { signal }),
  });
  const read = async (wanted: boolean, name: string): Promise<string | undefined> =>
    wanted ? await readFile(join(dir, name), "utf8") : undefined;
  const audio = await read(streams.audio, AUDIO_METADATA);
  const video = await read(streams.video, VIDEO_METADATA);
  // How far the pass really got; the container's own duration only when ffmpeg did not say.
  const decodedSec = parseProgress(await readFile(join(dir, PROGRESS_FILE), "utf8"));
  const spanSec = Math.min(decodedSec ?? fileSec ?? MEDIA_LIMITS.spanSec, MEDIA_LIMITS.spanSec);
  return analysisOf(
    { ...(audio === undefined ? {} : { audio }), ...(video === undefined ? {} : { video }) },
    spanSec,
  );
}

/**
 * @param spans - spans.
 * @returns their total length in seconds.
 */
export function totalSec(spans: readonly Span[]): number {
  return spans.reduce((sum, [start, end]) => sum + (end - start), 0);
}

/**
 * @param items - a list.
 * @param limit - the most to keep.
 * @returns the first `limit` items and how many were left out.
 */
export function capped<T>(items: readonly T[], limit: number): { kept: T[]; more: number } {
  return { kept: items.slice(0, limit), more: Math.max(0, items.length - limit) };
}

/**
 * @param analysis - what the pass found.
 * @param fileSec - the file's whole duration, or null when unknown.
 * @returns the sentences that tell an agent something is probably wrong.
 */
export function warningsOf(analysis: Analysis, fileSec: number | null): string[] {
  const warnings: string[] = [];
  const { loudness, analysed_sec: span } = analysis;
  if (loudness?.true_peak_dbtp !== null && loudness?.true_peak_dbtp !== undefined) {
    if (loudness.true_peak_dbtp >= -0.1) {
      warnings.push("True peak is at or above -0.1 dBTP: the audio is probably clipping.");
    }
  }
  if (loudness !== undefined && (loudness.integrated_lufs ?? -Infinity) < -60) {
    warnings.push("Integrated loudness is below -60 LUFS: the audio is practically silent.");
  }
  if (span > 0 && analysis.silence !== undefined && totalSec(analysis.silence) > span * 0.9) {
    warnings.push("Over 90% of the analysed audio is silent.");
  }
  if (span > 0 && analysis.freeze !== undefined && totalSec(analysis.freeze) > span * 0.5) {
    warnings.push("Over 50% of the analysed picture is frozen.");
  }
  if (fileSec !== null && fileSec > MEDIA_LIMITS.spanSec + 0.5) {
    warnings.push(`Only the first ${String(MEDIA_LIMITS.spanSec)} s were analysed.`);
  } else if (fileSec === null && span >= MEDIA_LIMITS.spanSec - 0.5) {
    // The length is unknown and the pass ran to the limit: the file may go on.
    warnings.push(
      `Only the first ${String(MEDIA_LIMITS.spanSec)} s were analysed; the file may be longer.`,
    );
  }
  return warnings;
}
