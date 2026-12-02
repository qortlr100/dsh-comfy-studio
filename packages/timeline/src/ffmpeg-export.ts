/**
 * Pure FFmpeg rendering pipeline for `timeline.export` in `@cs/timeline`.
 *
 * Follows DreamVerse `@dv/timeline/src/export.ts` semantics (track `0` covers higher track numbers in both picture and
 * audio, lower tracks are silenced where covered, unmuted sound tracks mix at their dB gains into 48 kHz stereo AAC)
 * while strictly adhering to `@cs/ffmpeg` security rules (never uses `-f concat`, `-f lavfi`, or `movie`/`amovie`; all
 * black bases, gaps, normalization, concat, overlays, audio mixing, and optional `subtitles=subs.srt` burn-in happen via
 * `-filter_complex` / `-vf` over `{{in:<n>}}` regular-file inputs).
 *
 * @module @cs/timeline/ffmpeg-export
 */
import { join } from "node:path";
import type CsFfmpeg from "@cs/ffmpeg";
import type { AssetId, ProjectRecord } from "@cs/project/types";
import { clipLength, placeClips } from "./reducer.ts";
import { formatSrt } from "./srt.ts";
import type { Clip, PlacedClip, Sound, Timeline } from "./types.ts";

/** Subset of `CsFfmpeg` needed to render and probe timeline exports. */
export type TimelineFfmpeg = Pick<CsFfmpeg, "available" | "probe" | "run">;

/** Dependencies passed to {@link exportTimeline}. */
export interface ExportTimelineDeps {
  ffmpeg(): TimelineFfmpeg;
  assetPath(asset: AssetId): string;
  durationOf(asset: AssetId): number | null;
  records: readonly ProjectRecord[];
}

/** Optional render settings for {@link exportTimeline}. */
export interface ExportTimelineOptions {
  width?: number;
  height?: number;
  fps?: number;
  burnSubtitles?: boolean;
  signal?: AbortSignal;
}

/** Resulting file path and probed stream facts of {@link exportTimeline}. */
export interface ExportTimelineResult {
  path: string;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

const ENCODE_ARGS = ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"] as const;
const MIX_FORMAT = "aformat=sample_rates=48000:channel_layouts=stereo";
const FALLBACK_FRAME_RATE = "30";

interface TargetFrame {
  width: number;
  height: number;
  rate: string;
}

interface LaidClips {
  path: string;
  volumeDb: number;
  hasAudio: boolean;
  durationSec: number;
}

interface DrawnClip {
  layer: number;
  path: string;
  start: number;
  end: number;
  audio: boolean;
  volumeDb: number;
}

type BaseLayer =
  | { kind: "video"; path: string; covers: number; audio: boolean; volumeDb: number }
  | { kind: "black" };

/**
 * Round a positive frame dimension to an even integer (`>= 2`) required by `libx264` + `yuv420p`.
 * @param value - target width or height in pixels.
 * @returns positive even integer.
 */
export function evenFrameDimension(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

function trackVolume(volumes: readonly number[], track: number): number {
  return volumes[track] ?? 0;
}

function gain(volumeDb: number): string {
  return volumeDb === 0 ? "" : `,volume=${String(volumeDb)}dB`;
}

function during(spans: ReadonlyArray<{ start: number; end: number }>): string {
  return spans.map((span) => `between(t,${String(span.start)},${String(span.end)})`).join("+");
}

function videoSeconds(probe: {
  videoDurationSec: number | null;
  durationSec: number | null;
}): number {
  return probe.videoDurationSec ?? probe.durationSec ?? 0;
}

function coveringAudio(input: number): string {
  return `[${String(input)}:a:0]aresample=async=1:first_pts=0,${MIX_FORMAT}`;
}

function delayedAudio(input: number, startSec: number, filters = ""): string {
  const delayMs = Math.max(0, Math.round(startSec * 1000));
  return `[${String(input)}:a:0]asetpts=PTS-STARTPTS,adelay=delays=${String(delayMs)}:all=1${filters},${MIX_FORMAT}`;
}

function mixOf(chains: readonly string[], outputLabel = "[a]"): string {
  const labels = chains.map((chain) => chain.slice(chain.lastIndexOf("[")));
  return `${labels.join("")}amix=inputs=${String(labels.length)}:duration=longest:dropout_transition=0:normalize=0${outputLabel}`;
}

function notReadyMessage(timeline: Timeline): string | null {
  const waiting = timeline.clips.flatMap((clip) => (clip.asset === null ? [clip.id] : []));
  if (waiting.length === 0) return null;
  const first = waiting[0] ?? "";
  return waiting.length === 1
    ? `Clip ${first} of timeline ${timeline.id} is not ready yet.`
    : `Clips ${waiting.join(", ")} of timeline ${timeline.id} are not ready yet.`;
}

async function frameRateOf(
  ffmpeg: TimelineFfmpeg,
  path: string,
  dir: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const read = await ffmpeg.run({
    argv: [
      "ffprobe",
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=avg_frame_rate",
      "-of",
      "csv=p=0",
      "{{in:0}}",
    ],
    inputs: [path],
    outputs: [],
    dir,
    signal,
  });
  const rate = read.stdout.trim();
  return /^[1-9]\d*(?:\/[1-9]\d*)?$/.test(rate) ? rate : null;
}

async function audibleSounds(
  deps: ExportTimelineDeps,
  timeline: Timeline,
  signal?: AbortSignal,
): Promise<Sound[]> {
  const ffmpeg = deps.ffmpeg();
  const audible = timeline.sounds.filter(
    (sound) => !timeline.muted_sound_tracks.includes(sound.track),
  );
  const read = new Map<AssetId, boolean>();
  for (const sound of audible) {
    if (!read.has(sound.asset)) {
      read.set(sound.asset, false);
      try {
        const probed = await ffmpeg.probe(deps.assetPath(sound.asset), { signal });
        read.set(sound.asset, probed.hasAudio);
      } catch {
        // Unreadable or non-existent sound asset leaves `read` entry false so the clear error below fires.
      }
    }
    if (read.get(sound.asset) !== true) {
      throw new Error(
        `Sound ${sound.id} of timeline ${timeline.id} cannot be exported: asset ${sound.asset} has no audio that ffmpeg can read. Remove the sound or mute its sound track.`,
      );
    }
  }
  return audible;
}

async function clipFile(
  deps: ExportTimelineDeps,
  clip: Pick<Clip, "in_sec" | "out_sec"> & { asset: AssetId },
  name: string,
  dir: string,
  muted: boolean,
  signal?: AbortSignal,
): Promise<string> {
  const sourcePath = deps.assetPath(clip.asset);
  if (clip.in_sec === null && clip.out_sec === null) return sourcePath;
  const end = clip.out_sec === null ? [] : ["-to", String(clip.out_sec)];
  await deps.ffmpeg().run({
    argv: [
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      "-i",
      "{{in:0}}",
      "-ss",
      String(clip.in_sec ?? 0),
      ...end,
      "-vf",
      "scale=trunc((iw+1)/2)*2:trunc((ih+1)/2)*2",
      ...ENCODE_ARGS,
      ...(muted ? ["-an"] : ["-c:a", "aac"]),
      "-movflags",
      "+faststart",
      `{{out:${name}}}`,
    ],
    inputs: [sourcePath],
    outputs: [name],
    dir,
    signal,
  });
  return join(dir, name);
}

async function resolveFrame(
  ffmpeg: TimelineFfmpeg,
  leadPath: string,
  options: ExportTimelineOptions,
  dir: string,
): Promise<TargetFrame> {
  const leadProbe = await ffmpeg.probe(leadPath, { signal: options.signal });
  const rawWidth = options.width ?? leadProbe.width;
  const rawHeight = options.height ?? leadProbe.height;
  if (rawWidth === null || rawHeight === null || rawWidth <= 0 || rawHeight <= 0) {
    throw new Error("The lead clip has no valid video frame dimensions for export.");
  }
  const rate =
    options.fps !== undefined && Number.isFinite(options.fps) && options.fps > 0
      ? String(options.fps)
      : ((await frameRateOf(ffmpeg, leadPath, dir, options.signal)) ?? FALLBACK_FRAME_RATE);
  return {
    width: evenFrameDimension(rawWidth),
    height: evenFrameDimension(rawHeight),
    rate,
  };
}

/**
 * Join contiguous track-0 clips safely using `-filter_complex` `concat` (no `-f concat` demuxer).
 */
async function joinTrack0Clips(
  ffmpeg: TimelineFfmpeg,
  clips: ReadonlyArray<{ path: string; hasAudio: boolean; durationSec: number }>,
  frame: TargetFrame,
  muted: boolean,
  dir: string,
  signal?: AbortSignal,
): Promise<string> {
  const anyAudio = !muted && clips.some((clip) => clip.hasAudio);
  const filters: string[] = [];
  const concatInputs: string[] = [];
  for (const [index, clip] of clips.entries()) {
    const vLabel = `[v${String(index)}]`;
    filters.push(
      `[${String(index)}:v:0]scale=${String(frame.width)}:${String(frame.height)}:force_original_aspect_ratio=decrease,` +
        `pad=${String(frame.width)}:${String(frame.height)}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${frame.rate},format=yuv420p${vLabel}`,
    );
    concatInputs.push(vLabel);
    if (anyAudio) {
      const aLabel = `[a${String(index)}]`;
      const dur = Math.max(0.05, clip.durationSec);
      if (clip.hasAudio) {
        filters.push(
          `[${String(index)}:a:0]aresample=async=1:first_pts=0,${MIX_FORMAT},apad=whole_dur=${String(dur)},atrim=0:${String(dur)},asetpts=PTS-STARTPTS${aLabel}`,
        );
      } else {
        filters.push(`anullsrc=r=48000:cl=stereo:d=${String(dur)},asetpts=PTS-STARTPTS${aLabel}`);
      }
      concatInputs.push(aLabel);
    }
  }
  const concatNode = anyAudio
    ? `${concatInputs.join("")}concat=n=${String(clips.length)}:v=1:a=1[v][a]`
    : `${concatInputs.join("")}concat=n=${String(clips.length)}:v=1:a=0[v]`;
  filters.push(concatNode);

  await ffmpeg.run({
    argv: [
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      ...clips.flatMap((_, index) => ["-i", `{{in:${String(index)}}}`]),
      "-filter_complex",
      filters.join(";"),
      "-map",
      "[v]",
      ...(anyAudio ? ["-map", "[a]", "-c:a", "aac"] : ["-an"]),
      ...ENCODE_ARGS,
      "-movflags",
      "+faststart",
      "{{out:joined.mp4}}",
    ],
    inputs: clips.map((clip) => clip.path),
    outputs: ["joined.mp4"],
    dir,
    signal,
  });
  return join(dir, "joined.mp4");
}

function occlusionSpans(
  clip: DrawnClip,
  covers: number,
  drawn: readonly DrawnClip[],
): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  if (covers > 0) {
    const end = Math.min(clip.end, covers);
    if (end > clip.start) spans.push({ start: clip.start, end });
  }
  for (const other of drawn) {
    if (other.layer >= clip.layer) continue;
    const start = Math.max(clip.start, other.start);
    const end = Math.min(clip.end, other.end);
    if (end > start) spans.push({ start, end });
  }
  return spans;
}

/**
 * Layer clips onto either a covering base file or an in-graph `color=c=black` source (never `-f lavfi`).
 */
async function layerClips(
  ffmpeg: TimelineFfmpeg,
  base: BaseLayer,
  clips: readonly DrawnClip[],
  frame: TargetFrame,
  dir: string,
  signal?: AbortSignal,
): Promise<string> {
  const { width, height, rate } = frame;
  const covers = base.kind === "video" ? base.covers : 0;
  const total = Math.max(covers, ...clips.map((each) => each.end));
  const drawn = clips.toSorted((one, two) => two.layer - one.layer || one.start - two.start);

  const inputs =
    base.kind === "video"
      ? [...drawn.map((each) => each.path), base.path]
      : drawn.map((each) => each.path);
  const baseIdx = drawn.length;

  const videoFilters: string[] = [];
  if (base.kind === "video") {
    const padTail =
      total > covers
        ? `,tpad=stop_mode=add:stop_duration=${String(total - covers)}:color=black`
        : "";
    videoFilters.push(
      `[${String(baseIdx)}:v:0]scale=${String(width)}:${String(height)}:force_original_aspect_ratio=decrease,` +
        `pad=${String(width)}:${String(height)}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${rate},format=yuv420p${padTail}[b0]`,
    );
  } else {
    videoFilters.push(
      `color=c=black:s=${String(width)}x${String(height)}:r=${rate}:d=${String(total)},setsar=1,format=yuv420p[b0]`,
    );
  }

  for (const [index, each] of drawn.entries()) {
    const visibleStart = Math.max(each.start, covers);
    const stepOut = index + 1;
    videoFilters.push(
      `[${String(index)}:v:0]scale=${String(width)}:${String(height)}:force_original_aspect_ratio=decrease,` +
        `pad=${String(width)}:${String(height)}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${rate},format=yuv420p,setpts=PTS-STARTPTS+${String(each.start)}/TB[c${String(index)}]`,
      `[b${String(index)}][c${String(index)}]overlay=enable='${during([{ start: visibleStart, end: each.end }])}':eof_action=pass[b${String(stepOut)}]`,
    );
  }

  const audioFilters: string[] = [];
  if (base.kind === "video" && base.audio) {
    audioFilters.push(`${coveringAudio(baseIdx)}${gain(base.volumeDb)}[a_base]`);
  }
  for (const [index, each] of drawn.entries()) {
    if (!each.audio) continue;
    const covered = occlusionSpans(each, covers, drawn);
    const silence = covered.length === 0 ? "" : `,volume=0:enable='${during(covered)}'`;
    audioFilters.push(
      `${delayedAudio(index, each.start, `${silence}${gain(each.volumeDb)}`)}[a${String(index)}]`,
    );
  }

  const mix = audioFilters.length === 0 ? [] : [mixOf(audioFilters, "[a]")];
  const filterComplex = [...videoFilters, ...audioFilters, ...mix].join(";");

  await ffmpeg.run({
    argv: [
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      ...inputs.flatMap((_, index) => ["-i", `{{in:${String(index)}}}`]),
      "-filter_complex",
      filterComplex,
      "-map",
      `[b${String(drawn.length)}]`,
      ...(mix.length === 0 ? ["-an"] : ["-map", "[a]", "-c:a", "aac"]),
      ...ENCODE_ARGS,
      "-t",
      String(total),
      "-movflags",
      "+faststart",
      "{{out:tracks.mp4}}",
    ],
    inputs,
    outputs: ["tracks.mp4"],
    dir,
    signal,
  });
  return join(dir, "tracks.mp4");
}

async function layClips(
  deps: ExportTimelineDeps,
  timeline: Timeline,
  placed: readonly PlacedClip[],
  dir: string,
  options: ExportTimelineOptions,
): Promise<{ laid: LaidClips; frame: TargetFrame }> {
  const ffmpeg = deps.ffmpeg();
  const top = placed
    .filter((each) => each.clip.track === 0)
    .toSorted((one, two) => one.start - two.start);
  const gapless =
    top.length > 0 &&
    top.every((each, index) => Math.abs(each.start - (top[index - 1]?.end ?? 0)) < 0.01);

  if (gapless) {
    const muted0 = timeline.muted_video_tracks.includes(0);
    const topFiles: Array<{ path: string; hasAudio: boolean; durationSec: number }> = [];
    for (const [index, { clip }] of top.entries()) {
      if (clip.asset === null) {
        throw new Error(`Clip ${clip.id} of timeline ${timeline.id} has no asset.`);
      }
      const path = await clipFile(
        deps,
        { in_sec: clip.in_sec, out_sec: clip.out_sec, asset: clip.asset },
        `clip-${String(index + 1)}.mp4`,
        dir,
        muted0,
        options.signal,
      );
      const probed = await ffmpeg.probe(path, { signal: options.signal });
      topFiles.push({
        path,
        hasAudio: probed.hasAudio,
        durationSec: Math.max(0.05, videoSeconds(probed)),
      });
    }
    const leadTop = topFiles[0];
    if (leadTop === undefined) {
      throw new Error(`Timeline ${timeline.id} has no lead clip.`);
    }
    const frame = await resolveFrame(ffmpeg, leadTop.path, options, dir);
    const joinedPath = await joinTrack0Clips(ffmpeg, topFiles, frame, muted0, dir, options.signal);
    const joinedProbe = await ffmpeg.probe(joinedPath, { signal: options.signal });
    const baseSeconds = videoSeconds(joinedProbe);

    const others = placed.filter((each) => each.clip.track !== 0);
    const drawn: DrawnClip[] = [];
    for (const { clip, start } of others) {
      if (clip.asset === null) {
        throw new Error(`Clip ${clip.id} of timeline ${timeline.id} has no asset.`);
      }
      const knownOut = clip.out_sec ?? deps.durationOf(clip.asset);
      if (knownOut !== null && start + knownOut - (clip.in_sec ?? 0) < baseSeconds - 0.05) continue;
      const muted = timeline.muted_video_tracks.includes(clip.track);
      const path = await clipFile(
        deps,
        { in_sec: clip.in_sec, out_sec: clip.out_sec, asset: clip.asset },
        `track-${clip.id}.mp4`,
        dir,
        muted,
        options.signal,
      );
      const probed = await ffmpeg.probe(path, { signal: options.signal });
      const end = start + videoSeconds(probed);
      if (end > baseSeconds + 0.01) {
        drawn.push({
          layer: clip.track,
          path,
          start,
          end,
          audio: probed.hasAudio && !muted,
          volumeDb: trackVolume(timeline.video_track_volumes, clip.track),
        });
      }
    }

    if (drawn.length === 0) {
      return {
        laid: {
          path: joinedPath,
          volumeDb: trackVolume(timeline.video_track_volumes, 0),
          hasAudio: joinedProbe.hasAudio && !muted0,
          durationSec: baseSeconds,
        },
        frame,
      };
    }

    const layeredPath = await layerClips(
      ffmpeg,
      {
        kind: "video",
        path: joinedPath,
        covers: baseSeconds,
        audio: joinedProbe.hasAudio && !muted0,
        volumeDb: trackVolume(timeline.video_track_volumes, 0),
      },
      drawn,
      frame,
      dir,
      options.signal,
    );
    const layeredProbe = await ffmpeg.probe(layeredPath, { signal: options.signal });
    return {
      laid: {
        path: layeredPath,
        volumeDb: 0,
        hasAudio: layeredProbe.hasAudio,
        durationSec: videoSeconds(layeredProbe),
      },
      frame,
    };
  }

  const ordered = placed.toSorted(
    (one, two) => one.clip.track - two.clip.track || one.start - two.start,
  );
  const drawn: DrawnClip[] = [];
  for (const { clip, start } of ordered) {
    if (clip.asset === null) {
      throw new Error(`Clip ${clip.id} of timeline ${timeline.id} has no asset.`);
    }
    const muted = timeline.muted_video_tracks.includes(clip.track);
    const path = await clipFile(
      deps,
      { in_sec: clip.in_sec, out_sec: clip.out_sec, asset: clip.asset },
      `clip-${clip.id}.mp4`,
      dir,
      muted,
      options.signal,
    );
    const probed = await ffmpeg.probe(path, { signal: options.signal });
    drawn.push({
      layer: clip.track,
      path,
      start,
      end: start + videoSeconds(probed),
      audio: probed.hasAudio && !muted,
      volumeDb: trackVolume(timeline.video_track_volumes, clip.track),
    });
  }
  const leadDrawn = drawn[0];
  if (leadDrawn === undefined) {
    throw new Error(`Timeline ${timeline.id} has no clips to draw.`);
  }
  const frame = await resolveFrame(ffmpeg, leadDrawn.path, options, dir);
  const layeredPath = await layerClips(
    ffmpeg,
    { kind: "black" },
    drawn,
    frame,
    dir,
    options.signal,
  );
  const layeredProbe = await ffmpeg.probe(layeredPath, { signal: options.signal });
  return {
    laid: {
      path: layeredPath,
      volumeDb: 0,
      hasAudio: layeredProbe.hasAudio,
      durationSec: videoSeconds(layeredProbe),
    },
    frame,
  };
}

async function mixSounds(
  deps: ExportTimelineDeps,
  timeline: Timeline,
  audible: readonly Sound[],
  laid: LaidClips,
  dir: string,
  signal?: AbortSignal,
): Promise<string> {
  if (audible.length === 0 && laid.volumeDb === 0) return laid.path;
  const total = laid.durationSec;
  if (total <= 0) {
    throw new Error(`The video of timeline ${timeline.id} has no length to mix its sounds over.`);
  }
  const heard = audible.filter((sound) => sound.start_sec < total);
  const quieter = laid.hasAudio && laid.volumeDb !== 0;
  if (heard.length === 0 && !quieter) return laid.path;

  const own = laid.hasAudio ? [`${coveringAudio(0)}${gain(laid.volumeDb)}[own]`] : [];
  const soundInputArgs = heard.flatMap((sound, index) => [
    ...(sound.in_sec === null ? [] : ["-ss", String(sound.in_sec)]),
    ...(sound.out_sec === null ? [] : ["-to", String(sound.out_sec)]),
    "-i",
    `{{in:${String(index + 1)}}}`,
  ]);
  const soundChains = heard.map(
    (sound, index) =>
      `${delayedAudio(index + 1, sound.start_sec, gain(trackVolume(timeline.sound_track_volumes, sound.track)))}[s${String(index)}]`,
  );
  const chains = [...own, ...soundChains];
  const filterComplex = [...chains, mixOf(chains, "[a]")].join(";");

  await deps.ffmpeg().run({
    argv: [
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      "-i",
      "{{in:0}}",
      ...soundInputArgs,
      "-filter_complex",
      filterComplex,
      "-map",
      "0:v:0",
      "-map",
      "[a]",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-t",
      String(total),
      "-movflags",
      "+faststart",
      "{{out:mixed.mp4}}",
    ],
    inputs: [laid.path, ...heard.map((sound) => deps.assetPath(sound.asset))],
    outputs: ["mixed.mp4"],
    dir,
    signal,
  });
  return join(dir, "mixed.mp4");
}

async function burnSubtitlesFile(
  ffmpeg: TimelineFfmpeg,
  videoPath: string,
  hasAudio: boolean,
  srtContent: string,
  dir: string,
  signal?: AbortSignal,
): Promise<string> {
  await ffmpeg.run({
    argv: [
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      "-i",
      "{{in:0}}",
      "-vf",
      "subtitles=subs.srt",
      ...ENCODE_ARGS,
      ...(hasAudio ? ["-c:a", "copy"] : ["-an"]),
      "-movflags",
      "+faststart",
      "{{out:subtitled.mp4}}",
    ],
    inputs: [videoPath],
    outputs: ["subtitled.mp4"],
    files: [{ name: "subs.srt", content: srtContent }],
    dir,
    signal,
  });
  return join(dir, "subtitled.mp4");
}

/**
 * Render one complete timeline into an H.264/AAC MP4 inside `dir`.
 * @param deps - ffmpeg runner and project asset resolvers.
 * @param timeline - timeline with at least one non-placeholder clip.
 * @param dir - existing scratch directory for temporary clips and final render.
 * @param options - optional target resolution, frame rate, subtitle burn-in, and abort signal.
 * @returns output MP4 path plus probed duration, dimensions, and audio flag.
 */
export async function exportTimeline(
  deps: ExportTimelineDeps,
  timeline: Timeline,
  dir: string,
  options: ExportTimelineOptions = {},
): Promise<ExportTimelineResult> {
  if (timeline.clips.length === 0) {
    throw new Error(`Timeline ${timeline.id} has no clips to export.`);
  }
  const waiting = notReadyMessage(timeline);
  if (waiting !== null) {
    throw new Error(waiting);
  }
  const ffmpeg = deps.ffmpeg();
  const audible = await audibleSounds(deps, timeline, options.signal);
  const placed = placeClips(timeline.clips, (clip) =>
    clipLength(clip, (asset) => deps.durationOf(asset), deps.records),
  );
  const { laid, frame } = await layClips(deps, timeline, placed, dir, options);
  let outputPath = await mixSounds(deps, timeline, audible, laid, dir, options.signal);

  if (options.burnSubtitles === true && timeline.subtitles.length > 0) {
    const preProbe = await ffmpeg.probe(outputPath, { signal: options.signal });
    outputPath = await burnSubtitlesFile(
      ffmpeg,
      outputPath,
      preProbe.hasAudio,
      formatSrt(timeline.subtitles),
      dir,
      options.signal,
    );
  }

  const finalProbe = await ffmpeg.probe(outputPath, { signal: options.signal });
  return {
    path: outputPath,
    durationSec: videoSeconds(finalProbe),
    width: finalProbe.width ?? frame.width,
    height: finalProbe.height ?? frame.height,
    hasAudio: finalProbe.hasAudio,
  };
}
