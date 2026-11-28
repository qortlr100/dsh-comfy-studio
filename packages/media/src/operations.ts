/**
 * The read-only operations of the media component: `media.inspect` (facts and analysis as text) and `media.view`
 * (pictures). Neither writes a record. `media.transcribe` is in `transcribe.ts`. Stage plan: `docs/PLAN_2-6.md`.
 *
 * @module @cs/media/operations
 */
import { readFileSync, statSync } from "node:fs";
import { pngTextChunksWithCompressed } from "@cs/comfy/support/png-text.server";
import type { OperationSpec } from "@cs/project";
import type { OperationContext, OperationResult } from "@cs/project/types";
import { analyseFile, capped, warningsOf, type Analysis } from "./analyse.ts";
import { probeFile, type ProbeFacts } from "./probe.ts";
import { sourceOf, withFile } from "./source.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  MEDIA_COMPONENT,
  MEDIA_LIMITS,
  MEDIA_OPERATIONS,
  MEDIA_SOURCE_ROLE,
  type MediaDeps,
} from "./types.ts";
import { runView } from "./view.ts";

/** A PNG larger than this is not read for text chunks. */
const PNG_TEXT_FILE_LIMIT = 64 * 1024 * 1024;
/** The most text chunks of a PNG an inspection quotes. */
const PNG_TEXT_CHUNKS = 8;

const NO_FFMPEG_NOTE = "ffmpeg is not installed, so only stored facts are shown.";

const SOURCE_INPUT: OperationSpec["inputs"] = {
  [MEDIA_SOURCE_ROLE]: {
    type: "any",
    description: "The asset to look at: an asset ID, or <record>#<output> for a record's output.",
    required: true,
  },
};

/**
 * @param text - a quoted text.
 * @returns the text cut at the per-chunk limit, with a mark that says how much was left out.
 */
function cutText(text: string): string {
  if (text.length <= MEDIA_LIMITS.pngTextChars) return text;
  const left = text.length - MEDIA_LIMITS.pngTextChars;
  return `${text.slice(0, MEDIA_LIMITS.pngTextChars)}… [cut, ${String(left)} more characters]`;
}

/**
 * Read the text chunks of a PNG (the generation settings ComfyUI writes). A file that is not a PNG or is damaged gives
 * nothing: the inspection never fails on it.
 * @param deps - the host's asset access.
 * @param asset - the PNG asset.
 * @returns the quoted chunks by keyword and how many were left out.
 */
function pngText(
  deps: MediaDeps,
  asset: Parameters<MediaDeps["path"]>[0],
): { text: Record<string, string>; more: number } | null {
  try {
    const path = deps.path(asset);
    if (path !== null && statSync(path).size > PNG_TEXT_FILE_LIMIT) return null;
    const bytes = path === null ? deps.read(asset) : readFileSync(path);
    const entries = pngTextChunksWithCompressed(bytes);
    if (entries.length === 0) return null;
    const seen = new Map<string, number>();
    const text = new Map<string, string>();
    for (const [keyword, value] of entries.slice(0, PNG_TEXT_CHUNKS)) {
      const times = (seen.get(keyword) ?? 0) + 1;
      seen.set(keyword, times);
      text.set(times === 1 ? keyword : `${keyword}#${String(times)}`, cutText(value));
    }
    return { text: Object.fromEntries(text), more: Math.max(0, entries.length - PNG_TEXT_CHUNKS) };
  } catch {
    return null;
  }
}

/**
 * @param analysis - what the analysis pass found.
 * @returns the report fields: loudness, spans and cuts, each list cut at its limit with a count of the rest.
 */
function analysisFields(analysis: Analysis): Record<string, unknown> {
  const fields: Record<string, unknown> = { analysed_sec: analysis.analysed_sec };
  if (analysis.loudness !== undefined) fields["loudness"] = analysis.loudness;
  for (const [key, spans] of [
    ["silence", analysis.silence],
    ["black", analysis.black],
    ["freeze", analysis.freeze],
  ] as const) {
    if (spans === undefined) continue;
    const { kept, more } = capped(spans, MEDIA_LIMITS.spans);
    fields[key] = kept;
    if (more > 0) fields[`${key}_more`] = more;
  }
  if (analysis.cuts !== undefined) {
    const { kept, more } = capped(analysis.cuts, MEDIA_LIMITS.cuts);
    fields["cuts"] = kept;
    if (more > 0) fields["cuts_more"] = more;
  }
  return fields;
}

/**
 * Run `media.inspect`.
 * @param context - the running call.
 * @param deps - the host's asset access and ffmpeg.
 * @returns the report: stored facts, what ffprobe says, the analysis of the first 900 s, and warnings.
 */
export async function runInspect(
  context: OperationContext,
  deps: MediaDeps,
): Promise<OperationResult> {
  const source = sourceOf(context, deps);
  const { facts } = source;
  const report: Record<string, unknown> = {
    asset: source.asset,
    name: facts.name,
    media_type: facts.mime,
    ...(facts.size_bytes === undefined ? {} : { size_bytes: facts.size_bytes }),
    ...(facts.width == null ? {} : { width: facts.width }),
    ...(facts.height == null ? {} : { height: facts.height }),
    ...(facts.duration_sec == null ? {} : { duration_sec: facts.duration_sec }),
  };
  const warnings: string[] = [];
  const ffmpeg = deps.ffmpeg();
  const usable = ffmpeg !== undefined && (await ffmpeg.available());
  if (source.kind === "image" && facts.mime.toLowerCase() === "image/png") {
    const text = pngText(deps, source.asset);
    if (text !== null) {
      report["png_text"] = text.text;
      if (text.more > 0) report["png_text_more"] = text.more;
    }
  }
  if (!usable) {
    report["note"] = NO_FFMPEG_NOTE;
    return { outputs: [], report };
  }
  if (source.kind === "image" && facts.width != null && facts.height != null) {
    return { outputs: [], report };
  }
  await withFile(deps, source.asset, context, async (path) => {
    let probe: ProbeFacts;
    try {
      probe = await probeFile(ffmpeg, path, context.scratchDir, context.signal);
    } catch (error) {
      if (context.signal.aborted) throw error;
      if (source.kind !== "other") {
        warnings.push("ffprobe could not read this file: it is not a supported media file.");
      }
      return;
    }
    context.signal.throwIfAborted();
    report["container"] = probe.container;
    if (probe.video !== undefined) report["video"] = probe.video;
    if (probe.audio !== undefined) report["audio"] = probe.audio;
    if (source.kind === "image") {
      const { width, height } = probe.video ?? {};
      if (width !== undefined && report["width"] === undefined) report["width"] = width;
      if (height !== undefined && report["height"] === undefined) report["height"] = height;
      return;
    }
    const hasVideo = probe.video !== undefined;
    const hasAudio = probe.audio !== undefined;
    if (!hasVideo && !hasAudio) return;
    const fileSec = probe.container.duration_sec ?? facts.duration_sec ?? null;
    try {
      const analysis = await analyseFile(
        ffmpeg,
        path,
        context.scratchDir,
        { video: hasVideo, audio: hasAudio },
        fileSec,
        context.signal,
      );
      context.signal.throwIfAborted();
      Object.assign(report, analysisFields(analysis));
      warnings.push(...warningsOf(analysis, fileSec));
    } catch (error) {
      if (context.signal.aborted) throw error;
      warnings.push(
        "The analysis of loudness, silence and picture did not finish; the facts above still hold.",
      );
    }
  });
  if (warnings.length > 0) report["warnings"] = warnings;
  return { outputs: [], report };
}

const INSPECT_DESCRIPTION =
  "Read the facts of an image, video or audio asset as text: size, format, duration, codecs, frame rate, and for " +
  "audio and video the loudness, silent stretches, black or frozen picture and scene cuts of the first 900 seconds, " +
  "with warnings. For a PNG it quotes the text chunks, which hold generation settings. Use it to check a file; use " +
  "cs_media_view to look at it.";

const VIEW_DESCRIPTION =
  "Look at an image, video or audio asset. An image comes back as one picture (long edge 512 px; detail full gives " +
  "2000; region crops first). A video comes back as frames (times, or count equal parts of start to end); audio, or " +
  "a video with audio true, as a spectrogram and a waveform. The pictures appear only in this result and are not " +
  "saved as assets. The text lists what each picture is, in order. Use cs_media_inspect for numbers.";

/**
 * @param deps - what the host provides.
 * @returns `media.inspect` and `media.view`.
 */
export function mediaOperations(deps: MediaDeps): OperationSpec[] {
  const base: Omit<OperationSpec, "name" | "description" | "params" | "summarize" | "execute"> = {
    component: MEDIA_COMPONENT,
    version: "1",
    deterministic: false,
    inputs: SOURCE_INPUT,
    outputs: [],
    resource: "none",
    readOnly: true,
    omitParamsFromResult: true,
    isConcurrencySafe: () => true,
    precondition: () => Promise.resolve(),
  };
  const inspect: OperationSpec = {
    ...base,
    name: MEDIA_OPERATIONS.inspect,
    label: OPERATION_LABELS.inspect,
    description: INSPECT_DESCRIPTION,
    params: {},
    summarize: () => "inspected a file",
    execute: (context) => runInspect(context, deps),
  };
  const view: OperationSpec = {
    ...base,
    name: MEDIA_OPERATIONS.view,
    label: OPERATION_LABELS.view,
    description: VIEW_DESCRIPTION,
    params: {
      detail: {
        type: "string",
        enum: ["preview", "full"],
        description:
          "preview (default) is small; full is larger, and shows at most 4 video frames.",
      },
      times: {
        type: "array",
        items: { type: "number" },
        description: "Video: 1 to 12 times in seconds, each inside the video.",
      },
      count: {
        type: "integer",
        description:
          "Video: how many frames, 1 to 12 (default 6, full 4), spread evenly over start to end.",
      },
      start: { type: "number", description: "Seconds where the span begins (default 0)." },
      end: {
        type: "number",
        description: "Seconds where the span ends (default the end; audio shows at most 900 s).",
      },
      region: {
        type: "object",
        additionalProperties: false,
        description: "Image: crop to this part first. x, y, w, h are fractions from 0 to 1.",
        properties: {
          x: { type: "number", required: true },
          y: { type: "number", required: true },
          w: { type: "number", required: true },
          h: { type: "number", required: true },
        },
      },
      audio: {
        type: "boolean",
        description: "Video: show its sound (spectrogram and waveform) instead of frames.",
      },
    },
    summarize: () => "viewed a file",
    execute: (context) => runView(context, deps),
  };
  return [inspect, view];
}
