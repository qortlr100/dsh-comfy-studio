// What a call would do, in lines a person reads: the params of an operation call turned into
// labelled values. Pure. Spec: docs/archive/PLAN_3-4.md "규칙".

import type { SummaryLine } from "./contract.ts";
import { strings } from "./strings.ts";

const s = strings.summary;

/** The most lines a summary has, the "… 외 N개" line included. */
export const MAX_LINES = 8;
/** The most characters of one value; a longer text ends in `…`. */
export const MAX_VALUE_CHARS = 120;
/** The most items of an array the generic summary previews. */
const PREVIEW_ITEMS = 3;
/** The most characters of one previewed item. */
const PREVIEW_CHARS = 24;
/** Keys that are not params of the call (the agent's reason and the record links); they never show. */
const HIDDEN_KEYS: ReadonlySet<string> = new Set(["reason", "inputs", "supersedes", "based_on"]);

type Params = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param text - any text.
 * @param max - the most characters to keep.
 * @returns the text trimmed, on one line, and cut to `max` characters with `…` when longer.
 */
export function oneLine(text: string, max: number = MAX_VALUE_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : flat;
}

/**
 * @param value - a param value of any kind.
 * @returns the value as a person reads it: text trimmed and cut, a number or boolean as text, an array as its
 *   count with a short preview of its simple items, an object as its key count; null for null, undefined and
 *   anything else that has nothing to show.
 */
export function valueText(value: unknown): string | null {
  if (typeof value === "string") {
    const text = oneLine(value);
    return text === "" ? null : text;
  }
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  if (typeof value === "boolean") return value ? s.yes : s.no;
  if (Array.isArray(value)) {
    const head = s.items(value.length);
    const previews: string[] = [];
    for (const item of value) {
      if (previews.length >= PREVIEW_ITEMS) break;
      if (typeof item === "string") {
        const text = oneLine(item, PREVIEW_CHARS);
        if (text !== "") previews.push(text);
      } else if (typeof item === "number" || typeof item === "boolean") {
        previews.push(String(item));
      }
    }
    if (previews.length === 0) return head;
    const more = value.length > previews.length ? "…" : "";
    return `${head} (${previews.join(s.previewSeparator)}${more})`;
  }
  if (isRecord(value)) return s.keys(Object.keys(value).length);
  return null;
}

function line(label: string, value: string | null): SummaryLine[] {
  return value === null ? [] : [{ label, value }];
}

/** One line for a param when it has a showable value. */
function field(label: string, params: Params, key: string): SummaryLine[] {
  return line(label, valueText(params[key]));
}

/** The number of keys of an object param, or the length of an array param; null for anything else. */
function sizeOf(value: unknown): number | null {
  if (Array.isArray(value)) return value.length;
  if (isRecord(value)) return Object.keys(value).length;
  return null;
}

function countLine(label: string, params: Params, key: string): SummaryLine[] {
  const size = sizeOf(params[key]);
  return size === null || size === 0 ? [] : [{ label, value: s.items(size) }];
}

/** The lines of the profile fields of `source` (a profile's `changes`, or `*.create` params). */
function profileLines(source: Params): SummaryLine[] {
  const out: SummaryLine[] = [];
  for (const [key, value] of Object.entries(source)) {
    const text = valueText(value);
    // An empty value clears the field; say so rather than skip the line.
    const shown = text ?? (typeof value === "string" ? "—" : null);
    if (shown !== null) out.push({ label: s.profileFields[key] ?? key, value: shown });
  }
  return out;
}

function entityUpdateLines(entityLabel: string, entityKey: string, params: Params): SummaryLine[] {
  return [
    ...field(entityLabel, params, entityKey),
    ...(isRecord(params["changes"]) ? profileLines(params["changes"]) : []),
    ...(params["clear_portrait"] === true
      ? [{ label: s.clearPortrait, value: s.clearPortraitValue }]
      : []),
  ];
}

function sharedItemLine(params: Params): SummaryLine[] {
  const name = valueText(params["shared_name"]);
  const id = valueText(params["shared_id"]);
  return line(s.sharedItem, name === null ? id : id === null ? name : `${name} (${id})`);
}

function sharedImportLines(params: Params): SummaryLine[] {
  return [...sharedItemLine(params), ...field(s.profileFields["name"] ?? "name", params, "name")];
}

function sharedSyncLines(entityLabel: string, entityKey: string, params: Params): SummaryLine[] {
  return [
    ...field(entityLabel, params, entityKey),
    ...sharedItemLine(params),
    ...field(s.keepLocalName, params, "keep_local_name"),
  ];
}

/** The string items of an array param on one line, joined by the preview separator; null when there are none. */
function joinedText(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const items: unknown[] = value;
  const texts = items.filter(
    (item): item is string => typeof item === "string" && item.trim() !== "",
  );
  return texts.length === 0 ? null : oneLine(texts.join(s.previewSeparator));
}

type Formatter = (params: Params) => SummaryLine[];

/** The summaries of the operations a proposal can be about, by operation name. */
const FORMATTERS: Readonly<Record<string, Formatter>> = {
  // The assets are the call's inputs; the card draws them as thumbnails.
  "asset.delete": () => [],
  "asset.folder_delete": (params) => field(s.folder, params, "folder"),
  "gen.run": (params) => [
    ...field(s.workflow, params, "workflow"),
    ...field(s.count, params, "count"),
    ...field(s.batchLabel, params, "label"),
    ...countLine(s.changedFields, params, "values"),
    ...countLine(s.graphPatch, params, "ops"),
    ...countLine(s.mediaFields, params, "media_fields"),
    ...targetLine(params),
  ],
  "blender.render": (params) => [
    ...field(s.script, params, "script"),
    ...framesLine(params),
    ...resolutionLine(params),
    ...field(s.fps, params, "fps"),
    ...field(s.samples, params, "samples"),
    ...field(s.output, params, "output"),
    ...field(s.engine, params, "engine"),
    ...field(s.device, params, "device"),
  ],
  "speech.synthesize": (params) => [
    ...field(s.batchLabel, params, "label"),
    ...field(s.voice, params, "voice"),
    ...field(s.speechText, params, "text"),
    ...field(s.speed, params, "speed"),
    ...field(s.format, params, "format"),
    ...targetLine(params),
  ],
  "image.generate": (params) => [
    ...field(s.batchLabel, params, "label"),
    ...field(s.model, params, "model"),
    ...field(s.prompt, params, "prompt"),
    ...field(s.size, params, "size"),
    ...field(s.quality, params, "quality"),
    ...field(s.imageBackground, params, "background"),
    ...field(s.format, params, "output_format"),
    ...field(s.count, params, "count"),
    ...targetLine(params),
  ],
  "char.create": (params) => profileLines(params),
  "char.update": (params) => entityUpdateLines(s.character, "character", params),
  "char.remove_reference": (params) => field(s.character, params, "character"),
  "char.import_shared": sharedImportLines,
  "char.sync_shared": (params) => sharedSyncLines(s.character, "character", params),
  "loc.create": (params) => profileLines(params),
  "loc.update": (params) => entityUpdateLines(s.location, "location", params),
  "loc.remove_reference": (params) => field(s.location, params, "location"),
  "loc.delete": (params) => field(s.location, params, "location"),
  "loc.import_shared": sharedImportLines,
  "loc.sync_shared": (params) => sharedSyncLines(s.location, "location", params),
  "style.create": (params) => profileLines(params),
  "style.update": (params) => entityUpdateLines(s.style, "style", params),
  "style.remove_reference": (params) => field(s.style, params, "style"),
  "style.delete": (params) => field(s.style, params, "style"),
  "style.import_shared": sharedImportLines,
  "style.sync_shared": (params) => sharedSyncLines(s.style, "style", params),
  "doc.delete": (params) => field(s.document, params, "doc"),
  "review.resolve": (params) => [
    ...line(s.reviewTargets, joinedText(params["targets"])),
    ...field(s.note, params, "note"),
  ],
  "canvas.node_remove": (params) => field(s.canvasNodes, params, "nodes"),
  "timeline.delete": (params) => field(s.timeline, params, "timeline"),
  "timeline.clip_remove": (params) => field(s.clip, params, "clip"),
  "timeline.sound_remove": (params) => field(s.sound, params, "sound"),
  "timeline.video_track_remove": (params) => [
    ...field(s.timeline, params, "timeline"),
    ...field(s.videoTrack, params, "track"),
  ],
  "timeline.sound_track_remove": (params) => [
    ...field(s.timeline, params, "timeline"),
    ...field(s.soundTrack, params, "track"),
  ],
  "workflow.delete": (params) => field(s.workflow, params, "workflow"),
  "workflow.import_shared": (params) => [
    ...sharedImportLines(params),
    ...field(s.description, params, "description"),
    ...targetLine(params),
  ],
  "workflow.sync_shared": (params) => sharedSyncLines(s.workflow, "workflow", params),
  // The proposal carries the schedule's title next to its id.
  "sched.delete": (params) => {
    const title = valueText(params["title"]);
    const id = valueText(params["schedule"]);
    return line(s.schedule, title === null ? id : id === null ? title : `${title} (${id})`);
  },
};

function targetLine(params: Params): SummaryLine[] {
  const target = params["target"];
  if (!isRecord(target)) return [];
  const provider = valueText(target["provider"]);
  const place = valueText(target["target"]);
  if (provider === null && place === null) return [];
  return line(s.target, [provider, place].filter((part) => part !== null).join(" / "));
}

function framesLine(params: Params): SummaryLine[] {
  const start = valueText(params["frame_start"]);
  const end = valueText(params["frame_end"]);
  if (start === null || end === null) return [];
  return line(s.frames, start === end ? start : `${start}–${end}`);
}

function resolutionLine(params: Params): SummaryLine[] {
  const width = valueText(params["width"]);
  const height = valueText(params["height"]);
  if (width === null || height === null) return [];
  return line(s.resolution, `${width}×${height}`);
}

/** One line per param, the key as the label; the fallback for an operation without its own formatter. */
function generic(params: Params): SummaryLine[] {
  const out: SummaryLine[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (HIDDEN_KEYS.has(key)) continue;
    const text = valueText(value);
    if (text !== null) out.push({ label: key, value: text });
  }
  return out;
}

/**
 * Summarize a call's params.
 * @param operation - the operation name.
 * @param params - the call's params.
 * @returns the lines (at most {@link MAX_LINES}, the last saying how many more there were): the operation's own
 *   summary when there is one, else a generic one by the kind of each value. Never throws.
 */
export function summarize(operation: string, params: Params): SummaryLine[] {
  try {
    const own = Object.hasOwn(FORMATTERS, operation) ? FORMATTERS[operation] : undefined;
    const lines = own === undefined ? generic(params) : own(params);
    if (lines.length <= MAX_LINES) return lines;
    return [
      ...lines.slice(0, MAX_LINES - 1),
      { label: "", value: s.more(lines.length - (MAX_LINES - 1)) },
    ];
  } catch {
    return [];
  }
}
