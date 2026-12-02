/**
 * Pure `timeline` reducer, edit validation (`clipProblem`, `overlapProblem`, `soundLengthProblem`), track geometry
 * (`placeClips`, `laidOutStarts`), `mentions`, and `agentSummary` (with `stale` propagation indicators and subtitle
 * counts) for `@cs/timeline`.
 *
 * Follows DreamVerse `@dv/timeline/src/reducer.ts` (MIT, commit ec0ac62760) with zero `as` casts plus support for
 * `inputs.clip` on `clip_add`/`clip_replace`, `subtitle_set`/`subtitle_clear`, and upstream `stale`/`superseded` tags.
 *
 * @module @cs/timeline/reducer
 */
import type { AssetId, ProjectRecord, Reducer } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import {
  clipStatusOf,
  clipStaleBy,
  FALLBACK_CLIP_SEC,
  FIRST_TIMELINE_ID as FIRST_ID_STR,
  MAX_SUBTITLES,
  MIN_CLIP_SEC,
  MIN_VOLUME_DB,
  soundStaleBy,
  soundTrackCount,
  TIMELINE_OPERATIONS,
  videoTrackCount,
  type Clip,
  type ClipId,
  type PlacedClip,
  type Sound,
  type SoundId,
  type SubtitleCue,
  type Timeline,
  type TimelineId,
  type TimelineSlice,
  type TrackKind,
} from "./types.ts";

/** Initial timeline ID when `timeline.create` omits `timeline`. */
export const FIRST_TIMELINE_ID = brandString<TimelineId>(FIRST_ID_STR);

/** Stand-in clip ID used to check overlap before `clip_add` records assign the final ID. */
export const NEW_CLIP = brandString<ClipId>("new");

/** Re-exported operations map under DreamVerse's internal constant name. */
export const OPERATIONS = TIMELINE_OPERATIONS;

type Slice = TimelineSlice;
type TimelineCall = Pick<ProjectRecord, "operation" | "params" | "inputs"> &
  Partial<Pick<ProjectRecord, "report">>;

const EDIT_OPERATIONS: ReadonlySet<string> = new Set([
  OPERATIONS.create,
  OPERATIONS.update,
  OPERATIONS.rename,
  OPERATIONS.delete,
  OPERATIONS.clipAdd,
  OPERATIONS.clipMove,
  OPERATIONS.clipRemove,
  OPERATIONS.clipSplit,
  OPERATIONS.clipTrim,
  OPERATIONS.clipReplace,
  OPERATIONS.soundAdd,
  OPERATIONS.soundRemove,
  OPERATIONS.soundSplit,
  OPERATIONS.soundMove,
  OPERATIONS.soundTrim,
  OPERATIONS.soundTrackRemove,
  OPERATIONS.soundTrackRename,
  OPERATIONS.mute,
  OPERATIONS.volume,
  OPERATIONS.trackAdd,
  OPERATIONS.videoTrackRemove,
  OPERATIONS.videoTrackMove,
  OPERATIONS.subtitleSet,
  OPERATIONS.subtitleClear,
]);

const WHOLE_OPERATIONS: ReadonlySet<string> = new Set([
  OPERATIONS.create,
  OPERATIONS.update,
  OPERATIONS.rename,
  OPERATIONS.delete,
  OPERATIONS.clipAdd,
  OPERATIONS.soundAdd,
  OPERATIONS.soundTrackRemove,
  OPERATIONS.soundTrackRename,
  OPERATIONS.mute,
  OPERATIONS.volume,
  OPERATIONS.trackAdd,
  OPERATIONS.videoTrackRemove,
  OPERATIONS.videoTrackMove,
  OPERATIONS.subtitleSet,
  OPERATIONS.subtitleClear,
]);

const SOUND_CALLS: ReadonlySet<string> = new Set([
  OPERATIONS.soundRemove,
  OPERATIONS.soundSplit,
  OPERATIONS.soundMove,
  OPERATIONS.soundTrim,
]);

/** Operations that place or shift a clip and require overlap verification. */
export const CLIP_PLACING_OPERATIONS: ReadonlySet<string> = new Set([
  OPERATIONS.clipAdd,
  OPERATIONS.clipMove,
  OPERATIONS.clipTrim,
  OPERATIONS.clipReplace,
]);

function nonEmptyText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function roundSeconds(seconds: number): number {
  return Math.round(seconds * 100) / 100;
}

function isTrackKind(value: unknown): value is TrackKind {
  return value === "video" || value === "sound";
}

function isMuteTarget(value: unknown): value is "video_track" | "sound" {
  return value === "video_track" || value === "sound";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyTracks(): Omit<Timeline, "id" | "name" | "clips"> {
  return {
    muted_video_tracks: [],
    video_track_volumes: [],
    track_order: ["video", "sound"],
    sounds: [],
    sound_track_names: [],
    muted_sound_tracks: [],
    sound_track_volumes: [],
    subtitles: [],
  };
}

/** Return the timeline ID in `params.timeline`, or `null` when absent/empty. */
export function namedTimeline(params: Record<string, unknown>): TimelineId | null {
  const id = nonEmptyText(params["timeline"]);
  return id === null ? null : brandString<TimelineId>(id);
}

function targetTimelineId(slice: Slice, params: Record<string, unknown>): TimelineId | null {
  return namedTimeline(params) ?? slice.timelines[0]?.id ?? null;
}

function createdTimelineId(params: Record<string, unknown>): TimelineId {
  return namedTimeline(params) ?? FIRST_TIMELINE_ID;
}

/** Extract `clip` media targets from `params.assets` or `inputs` (`role === "clip"`) for `create`/`update`. */
export function laidOutClips(call: TimelineCall): Array<Pick<Clip, "asset" | "source">> {
  const rawAssets = call.params["assets"];
  if (Array.isArray(rawAssets)) {
    return rawAssets
      .filter((asset): asset is string => typeof asset === "string" && asset !== "")
      .map((asset) => ({ asset: brandString<AssetId>(asset), source: null }));
  }
  return call.inputs
    .filter((input) => input.role === "clip")
    .map((input) => ({
      asset: input.resolved_asset,
      source: "record" in input.ref ? { record: input.ref.record, output: input.ref.output } : null,
    }));
}

/** Resolve the single clip media target (`params.asset` or single `inputs.clip`) for `clip_add`/`clip_replace`. */
export function singleClipSource(call: TimelineCall): Pick<Clip, "asset" | "source"> | null {
  const rawAsset = nonEmptyText(call.params["asset"]);
  const clipInputs = call.inputs.filter((input) => input.role === "clip");
  if (rawAsset !== null && clipInputs.length > 0) return null;
  if (rawAsset !== null) return { asset: brandString<AssetId>(rawAsset), source: null };
  if (clipInputs.length !== 1) return null;
  const [only] = clipInputs;
  if (only === undefined) return null;
  return {
    asset: only.resolved_asset,
    source: "record" in only.ref ? { record: only.ref.record, output: only.ref.output } : null,
  };
}

/** Count how many new clip IDs a call assigns. */
export function addedClipCount(call: TimelineCall): number {
  if (call.operation === OPERATIONS.create || call.operation === OPERATIONS.update) {
    return laidOutClips(call).length;
  }
  return call.operation === OPERATIONS.clipAdd || call.operation === OPERATIONS.clipSplit ? 1 : 0;
}

/** Read clip IDs assigned in `record.report.clips`. */
export function reportedClips(record: Pick<ProjectRecord, "report">): ClipId[] {
  const clips = record.report?.["clips"];
  return Array.isArray(clips)
    ? clips
        .filter((id): id is string => typeof id === "string")
        .map((id) => brandString<ClipId>(id))
    : [];
}

/** Read layout start times stored in `record.report.starts`. */
export function reportedStarts(record: Pick<ProjectRecord, "report">): number[] {
  const starts = record.report?.["starts"];
  return Array.isArray(starts)
    ? starts.filter((start): start is number => typeof start === "number" && Number.isFinite(start))
    : [];
}

/** Read sound IDs assigned in `record.report.sounds`. */
export function reportedSounds(record: Pick<ProjectRecord, "report">): SoundId[] {
  const sounds = record.report?.["sounds"];
  return Array.isArray(sounds)
    ? sounds
        .filter((id): id is string => typeof id === "string")
        .map((id) => brandString<SoundId>(id))
    : [];
}

/**
 * Duration in seconds a clip plays, falling back to the planned duration of its source render or `FALLBACK_CLIP_SEC`.
 */
export function clipLength(
  clip: Pick<Clip, "asset" | "source"> & Partial<Pick<Clip, "in_sec" | "out_sec">>,
  durationOf: (asset: AssetId) => number | null,
  records: readonly ProjectRecord[],
): number {
  const planned =
    clip.source === null
      ? undefined
      : records.find((record) => record.id === clip.source?.record)?.params["duration_sec"];
  const length =
    clip.asset === null
      ? typeof planned === "number" && Number.isFinite(planned)
        ? planned
        : null
      : durationOf(clip.asset);
  return Math.max(MIN_CLIP_SEC, (clip.out_sec ?? length ?? FALLBACK_CLIP_SEC) - (clip.in_sec ?? 0));
}

/**
 * Compute playback start and end times of every clip on a timeline, pushing colliding clips only if an upstream
 * render grew longer than planned.
 */
export function placeClips(clips: readonly Clip[], lengthOf: (clip: Clip) => number): PlacedClip[] {
  const ends = new Map<number, number>();
  const placed = new Map<Clip, PlacedClip>();
  for (const clip of clips.toSorted((one, two) => one.start_sec - two.start_sec)) {
    const start = Math.max(clip.start_sec, ends.get(clip.track) ?? 0);
    const end = start + lengthOf(clip);
    ends.set(clip.track, end);
    placed.set(clip, { clip, start, end });
  }
  const result: PlacedClip[] = [];
  for (const clip of clips) {
    const item = placed.get(clip);
    if (item !== undefined) result.push(item);
  }
  return result;
}

/** Compute sequential track-0 start times for `timeline.create` and `timeline.update`. */
export function laidOutStarts(
  call: TimelineCall,
  durationOf: (asset: AssetId) => number | null,
  records: readonly ProjectRecord[],
): number[] {
  let cursor = 0;
  return laidOutClips(call).map((clip) => {
    const start = roundSeconds(cursor);
    cursor += clipLength(clip, durationOf, records);
    return start;
  });
}

function wholeClip(
  id: ClipId,
  asset: AssetId | null,
  source: Clip["source"],
  start: number,
  track: number,
): Clip {
  return { id, asset, source, in_sec: null, out_sec: null, start_sec: start, track };
}

function findClip(slice: Slice, id: string | null): { timeline: Timeline; clip: Clip } | null {
  if (id === null) return null;
  for (const timeline of slice.timelines) {
    const clip = timeline.clips.find((entry) => entry.id === id);
    if (clip !== undefined) return { timeline, clip };
  }
  return null;
}

function trackNumber(value: unknown): number | null {
  const track = finiteNumber(value);
  return track !== null && Number.isInteger(track) && track >= 0 ? track : null;
}

function videoTrackProblem(
  timeline: Timeline,
  value: unknown,
  mustExist: boolean,
  param = "track",
): string | null {
  const track = trackNumber(value);
  if (track === null) return `${param} ${String(value)} is not a track number of 0 or more.`;
  const count = videoTrackCount(timeline);
  return (mustExist ? track >= count : track > count)
    ? `Timeline ${timeline.id} has no video track ${String(track)}; it has ${String(count)}.`
    : null;
}

function soundTrackProblem(timeline: Timeline, value: unknown, mustExist: boolean): string | null {
  const track = trackNumber(value);
  if (track === null) return `track ${String(value)} is not a track number of 0 or more.`;
  const count = soundTrackCount(timeline);
  return (mustExist ? track >= count : track > count)
    ? `Timeline ${timeline.id} has no sound track ${String(track)}; it has ${String(count)}.`
    : null;
}

function startProblem(params: Record<string, unknown>): string | null {
  const start = finiteNumber(params["start_sec"]);
  return start === null || start < 0
    ? `start_sec ${String(params["start_sec"])} is not a time of 0 seconds or more.`
    : null;
}

function rangeProblem(params: Record<string, unknown>): string | null {
  const inSec = finiteNumber(params["in_sec"]);
  if (params["in_sec"] !== undefined && inSec === null) {
    return "in_sec must be a finite number.";
  }
  const outSec = finiteNumber(params["out_sec"]);
  if (params["out_sec"] !== undefined && outSec === null) {
    return "out_sec must be a finite number.";
  }
  if ((inSec ?? 0) < 0) return `The in point ${String(inSec)}s is before the asset's start.`;
  return outSec !== null && outSec <= (inSec ?? 0)
    ? `The out point ${String(outSec)}s is not after the in point ${String(inSec ?? 0)}s.`
    : null;
}

/** Validate and normalize `params.subtitles`; returns `{ cues }` or `{ problem }`. */
export function parseSubtitlesParam(raw: unknown): { cues: SubtitleCue[] } | { problem: string } {
  if (!Array.isArray(raw)) return { problem: "`subtitles` must be an array of subtitle cues." };
  if (raw.length > MAX_SUBTITLES) {
    return { problem: `Give at most ${String(MAX_SUBTITLES)} subtitle cues on one timeline.` };
  }
  const cues: SubtitleCue[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    if (!isPlainObject(item)) {
      return { problem: `Subtitle cue ${String(index)} must be an object.` };
    }
    const textVal = typeof item["text"] === "string" ? item["text"].trim() : "";
    if (textVal === "") {
      return { problem: `Subtitle cue ${String(index)} must have non-empty \`text\`.` };
    }
    const rawSpeaker = item["speaker"];
    if (rawSpeaker !== undefined && typeof rawSpeaker !== "string") {
      return { problem: `Subtitle cue ${String(index)} \`speaker\` must be a string.` };
    }
    const speaker = (rawSpeaker ?? "").trim();
    const startSec = finiteNumber(item["start_sec"]);
    const endSec = finiteNumber(item["end_sec"]);
    if (startSec === null || startSec < 0) {
      return { problem: `Subtitle cue ${String(index)} \`start_sec\` must be >= 0.` };
    }
    if (endSec === null || endSec <= startSec) {
      return {
        problem: `Subtitle cue ${String(index)} \`end_sec\` must be greater than \`start_sec\`.`,
      };
    }
    cues.push({
      speaker,
      text: textVal,
      start_sec: roundSeconds(startSec),
      end_sec: roundSeconds(endSec),
    });
  }
  cues.sort((one, two) => one.start_sec - two.start_sec || one.end_sec - two.end_sec);
  return { cues };
}

function timelineProblem(slice: Slice, call: TimelineCall): string | null {
  const { params } = call;
  if (call.operation === OPERATIONS.create) {
    const id = createdTimelineId(params);
    if (slice.timelines.some((timeline) => timeline.id === id)) {
      return `Timeline ${id} exists; call cs_timeline_update to replace its clips.`;
    }
    if (Array.isArray(params["assets"]) && call.inputs.some((input) => input.role === "clip")) {
      return "Give either `assets` or `clip` inputs, not both.";
    }
    return null;
  }
  if (call.operation === OPERATIONS.update) {
    if (Array.isArray(params["assets"]) && call.inputs.some((input) => input.role === "clip")) {
      return "Give either `assets` or `clip` inputs, not both.";
    }
  }
  const id = targetTimelineId(slice, params);
  const timeline = slice.timelines.find((candidate) => candidate.id === id);
  if (timeline === undefined) {
    return id === null ? "The project has no timeline." : `Timeline ${id} does not exist.`;
  }
  switch (call.operation) {
    case OPERATIONS.rename:
      return typeof params["name"] === "string" ? null : "name must be a string.";
    case OPERATIONS.clipAdd:
      return singleClipSource(call) === null
        ? "Give either `asset` or one `clip` input."
        : (startProblem(params) ?? videoTrackProblem(timeline, params["track"], false));
    case OPERATIONS.soundAdd:
      return nonEmptyText(params["asset"]) === null
        ? "`asset` must be a non-empty string."
        : (startProblem(params) ?? soundTrackProblem(timeline, params["track"] ?? 0, false));
    case OPERATIONS.soundTrackRename:
      return typeof params["name"] === "string"
        ? soundTrackProblem(timeline, params["track"], false)
        : "name must be a string.";
    case OPERATIONS.soundTrackRemove:
      return soundTrackProblem(timeline, params["track"], true);
    case OPERATIONS.trackAdd:
      return isTrackKind(params["kind"])
        ? null
        : `kind ${String(params["kind"])} is not video or sound.`;
    case OPERATIONS.videoTrackRemove:
      return videoTrackProblem(timeline, params["track"], true);
    case OPERATIONS.videoTrackMove:
      return (
        videoTrackProblem(timeline, params["track"], true) ??
        videoTrackProblem(timeline, params["to"], true, "to")
      );
    case OPERATIONS.mute:
    case OPERATIONS.volume: {
      if (!isMuteTarget(params["target"])) {
        return `target ${String(params["target"])} is not video_track or sound.`;
      }
      if (call.operation === OPERATIONS.mute && typeof params["muted"] !== "boolean") {
        return "muted must be true or false.";
      }
      const volume = finiteNumber(params["volume_db"]);
      if (
        call.operation === OPERATIONS.volume &&
        (volume === null || volume < MIN_VOLUME_DB || volume > 0)
      ) {
        return `volume_db ${String(params["volume_db"])} is not a number of decibels from ${String(MIN_VOLUME_DB)} to 0.`;
      }
      return params["target"] === "video_track"
        ? videoTrackProblem(timeline, params["track"], false)
        : soundTrackProblem(timeline, params["track"], false);
    }
    case OPERATIONS.subtitleSet: {
      const checked = parseSubtitlesParam(params["subtitles"]);
      return "problem" in checked ? checked.problem : null;
    }
    default:
      return null;
  }
}

function soundCallProblem(timeline: Timeline, sound: Sound, call: TimelineCall): string | null {
  const { params } = call;
  if (call.operation === OPERATIONS.soundSplit) {
    const at = finiteNumber(params["at_sec"]);
    const inside =
      at !== null && at > (sound.in_sec ?? 0) && (sound.out_sec === null || at < sound.out_sec);
    return inside
      ? null
      : `Sound ${sound.id} does not play ${String(params["at_sec"])}s of its asset; split inside its in and out points.`;
  }
  if (call.operation === OPERATIONS.soundMove) {
    return (
      startProblem(params) ??
      (params["track"] === undefined ? null : soundTrackProblem(timeline, params["track"], false))
    );
  }
  if (call.operation === OPERATIONS.soundTrim) {
    const rangeErr = rangeProblem(params);
    if (rangeErr !== null) return rangeErr;
    const inSec = finiteNumber(params["in_sec"]) ?? 0;
    return sound.start_sec + inSec - (sound.in_sec ?? 0) < 0
      ? `The in point ${String(params["in_sec"])}s would start sound ${sound.id} before the timeline's start.`
      : null;
  }
  return null;
}

function clipCallProblem(timeline: Timeline, clip: Clip, call: TimelineCall): string | null {
  const { params } = call;
  if (call.operation === OPERATIONS.clipMove) {
    return (
      startProblem(params) ??
      (params["track"] === undefined ? null : videoTrackProblem(timeline, params["track"], false))
    );
  }
  if (call.operation === OPERATIONS.clipReplace && singleClipSource(call) === null) {
    return "Give either `asset` or one `clip` input.";
  }
  if (
    (call.operation === OPERATIONS.clipSplit || call.operation === OPERATIONS.clipTrim) &&
    clip.asset === null
  ) {
    return `Clip ${clip.id} is still rendering.`;
  }
  if (call.operation === OPERATIONS.clipSplit) {
    const at = finiteNumber(params["at_sec"]);
    const inside =
      at !== null && at > (clip.in_sec ?? 0) && (clip.out_sec === null || at < clip.out_sec);
    return inside
      ? null
      : `Clip ${clip.id} does not play ${String(params["at_sec"])}s of its asset; split inside its in and out points.`;
  }
  if (call.operation === OPERATIONS.clipTrim) {
    const rangeErr = rangeProblem(params);
    if (rangeErr !== null) return rangeErr;
    const inSec = finiteNumber(params["in_sec"]) ?? 0;
    return clip.start_sec + inSec - (clip.in_sec ?? 0) < 0
      ? `The in point ${String(params["in_sec"])}s would start clip ${clip.id} before the timeline's start.`
      : null;
  }
  return null;
}

/** Check whether a `timeline.*` call can legally apply to `slice`. */
export function clipProblem(slice: Slice, call: TimelineCall): string | null {
  if (call.operation === null || !EDIT_OPERATIONS.has(call.operation)) return null;
  const { params } = call;
  if (WHOLE_OPERATIONS.has(call.operation)) return timelineProblem(slice, call);
  if (SOUND_CALLS.has(call.operation)) {
    const id = nonEmptyText(params["sound"]);
    const holder =
      id === null
        ? undefined
        : slice.timelines.find((timeline) => timeline.sounds.some((entry) => entry.id === id));
    const sound = holder?.sounds.find((entry) => entry.id === id);
    return holder === undefined || sound === undefined
      ? `Sound ${String(id)} does not exist.`
      : soundCallProblem(holder, sound, call);
  }
  const found = findClip(slice, nonEmptyText(params["clip"]));
  return found === null
    ? `Clip ${String(params["clip"])} does not exist.`
    : clipCallProblem(found.timeline, found.clip, call);
}

function clipIdProblem(
  slice: Slice,
  record: TimelineCall & Pick<ProjectRecord, "report">,
): string | null {
  const ids = reportedClips(record);
  const count = addedClipCount(record);
  if (ids.length !== count) {
    return `The record stored ${String(ids.length)} clip IDs for the ${String(count)} clips it adds.`;
  }
  const laysOut = record.operation === OPERATIONS.create || record.operation === OPERATIONS.update;
  if (laysOut && reportedStarts(record).length !== count) {
    return `The record stored ${String(reportedStarts(record).length)} start times for ${String(count)} clips.`;
  }
  const taken = new Set(
    slice.timelines.flatMap((timeline) => timeline.clips.map((clip) => clip.id)),
  );
  for (const id of ids) {
    if (taken.has(id)) return `Clip ${id} already exists.`;
    taken.add(id);
  }
  const sounds = reportedSounds(record);
  const addsSound =
    record.operation === OPERATIONS.soundAdd || record.operation === OPERATIONS.soundSplit;
  if (sounds.length !== (addsSound ? 1 : 0)) {
    return `The record stored ${String(sounds.length)} sound IDs.`;
  }
  const [firstSound] = sounds;
  const soundTaken =
    firstSound !== undefined &&
    slice.timelines.some((timeline) => timeline.sounds.some((sound) => sound.id === firstSound));
  return soundTaken ? `Sound ${String(firstSound)} already exists.` : null;
}

function editClips(clips: Clip[], call: TimelineCall, added: ClipId[]): Clip[] {
  const { params } = call;
  const clipParam = nonEmptyText(params["clip"]);
  const index = clips.findIndex((clip) => clip.id === clipParam);
  const clip = clips[index];
  if (index === -1 || clip === undefined) return clips;

  switch (call.operation) {
    case OPERATIONS.clipMove: {
      const start = finiteNumber(params["start_sec"]) ?? clip.start_sec;
      const track = trackNumber(params["track"]) ?? clip.track;
      return clips.with(index, { ...clip, start_sec: start, track });
    }
    case OPERATIONS.clipRemove:
      return clips.toSpliced(index, 1);
    case OPERATIONS.clipSplit: {
      const at = finiteNumber(params["at_sec"]);
      const secondId = added[0];
      if (at === null || secondId === undefined) return clips;
      const second: Clip = {
        ...clip,
        id: secondId,
        in_sec: at,
        start_sec: roundSeconds(clip.start_sec + at - (clip.in_sec ?? 0)),
      };
      return clips.toSpliced(index, 1, { ...clip, out_sec: at }, second);
    }
    case OPERATIONS.clipTrim: {
      const inSec = finiteNumber(params["in_sec"]);
      const outSec = finiteNumber(params["out_sec"]);
      const start = roundSeconds(clip.start_sec + (inSec ?? 0) - (clip.in_sec ?? 0));
      return clips.with(index, { ...clip, in_sec: inSec, out_sec: outSec, start_sec: start });
    }
    case OPERATIONS.clipReplace: {
      const replacement = singleClipSource(call);
      if (replacement === null) return clips;
      return clips.with(
        index,
        wholeClip(clip.id, replacement.asset, replacement.source, clip.start_sec, clip.track),
      );
    }
    default:
      return clips;
  }
}

function withoutTrack(numbers: readonly number[], track: number): number[] {
  return numbers.filter((each) => each !== track).map((each) => (each > track ? each - 1 : each));
}

function withoutEntry(order: readonly TrackKind[], kind: TrackKind, track: number): TrackKind[] {
  let seen = -1;
  return order.filter((each) => each !== kind || ++seen !== track);
}

function withTrackCount(order: readonly TrackKind[], kind: TrackKind, count: number): TrackKind[] {
  const have = order.filter((each) => each === kind).length;
  return [...order, ...Array.from({ length: Math.max(0, count - have) }, (): TrackKind => kind)];
}

function movedTrackIndex(from: number, to: number): (track: number) => number {
  return (track) => {
    if (track === from) return to;
    if (from < to && track > from && track <= to) return track - 1;
    if (from > to && track >= to && track < from) return track + 1;
    return track;
  };
}

function movedVolumes(volumes: readonly number[], moved: (track: number) => number): number[] {
  const result: number[] = [];
  volumes.forEach((volume, track) => {
    result[moved(track)] = volume;
  });
  return Array.from({ length: result.length }, (_, track) => result[track] ?? 0);
}

function orderTracks(timeline: Timeline, call: TimelineCall): Timeline {
  const removed: TrackKind | null =
    call.operation === OPERATIONS.videoTrackRemove
      ? "video"
      : call.operation === OPERATIONS.soundTrackRemove
        ? "sound"
        : null;
  const removedIndex = trackNumber(call.params["track"]) ?? -1;
  let order =
    removed === null
      ? timeline.track_order
      : withoutEntry(timeline.track_order, removed, removedIndex);
  order = withTrackCount(order, "video", videoTrackCount({ ...timeline, track_order: order }));
  order = withTrackCount(order, "sound", soundTrackCount({ ...timeline, track_order: order }));
  return { ...timeline, track_order: order };
}

function editTimelines(slice: Slice, call: TimelineCall): Timeline[] {
  const { timelines } = slice;
  const { params } = call;
  const added = reportedClips(call);
  const starts = reportedStarts(call);
  const id =
    call.operation === OPERATIONS.create
      ? createdTimelineId(params)
      : targetTimelineId(slice, params);
  if (id === null) return timelines;

  const change = (edit: (timeline: Timeline) => Timeline): Timeline[] =>
    timelines.map((timeline) => (timeline.id === id ? edit(timeline) : timeline));

  const laidOut = (): Clip[] =>
    laidOutClips(call).flatMap((clip, index) => {
      const clipId = added[index];
      const start = starts[index];
      if (clipId === undefined || start === undefined) return [];
      return [wholeClip(clipId, clip.asset, clip.source, start, 0)];
    });

  switch (call.operation) {
    case OPERATIONS.create:
      return [
        ...timelines,
        {
          id,
          name: typeof params["name"] === "string" ? params["name"] : "",
          clips: laidOut(),
          ...emptyTracks(),
        },
      ];
    case OPERATIONS.update:
      return change((timeline) => ({
        ...timeline,
        clips: [...laidOut(), ...timeline.clips.filter((clip) => clip.track !== 0)],
      }));
    case OPERATIONS.rename:
      return change((timeline) => ({
        ...timeline,
        name: typeof params["name"] === "string" ? params["name"] : timeline.name,
      }));
    case OPERATIONS.delete:
      return timelines.filter((timeline) => timeline.id !== id);
    case OPERATIONS.clipAdd: {
      const clipId = added[0];
      const source = singleClipSource(call);
      const start = finiteNumber(params["start_sec"]);
      const track = trackNumber(params["track"]);
      if (clipId === undefined || source === null || start === null || track === null) {
        return timelines;
      }
      const clip = wholeClip(clipId, source.asset, source.source, start, track);
      return change((timeline) => ({ ...timeline, clips: [...timeline.clips, clip] }));
    }
    case OPERATIONS.soundAdd: {
      const soundId = reportedSounds(call)[0];
      const assetStr = nonEmptyText(params["asset"]);
      const start = finiteNumber(params["start_sec"]);
      if (soundId === undefined || assetStr === null || start === null) return timelines;
      const sound: Sound = {
        id: soundId,
        asset: brandString<AssetId>(assetStr),
        in_sec: null,
        out_sec: null,
        start_sec: start,
        track: trackNumber(params["track"]) ?? 0,
      };
      return change((timeline) => ({ ...timeline, sounds: [...timeline.sounds, sound] }));
    }
    case OPERATIONS.soundRemove:
      return timelines.map((timeline) =>
        timeline.sounds.some((sound) => sound.id === params["sound"])
          ? { ...timeline, sounds: timeline.sounds.filter((sound) => sound.id !== params["sound"]) }
          : timeline,
      );
    case OPERATIONS.soundMove:
    case OPERATIONS.soundTrim: {
      const edited = (sound: Sound): Sound => {
        if (call.operation === OPERATIONS.soundMove) {
          return {
            ...sound,
            start_sec: finiteNumber(params["start_sec"]) ?? sound.start_sec,
            track: trackNumber(params["track"]) ?? sound.track,
          };
        }
        const inSec = finiteNumber(params["in_sec"]);
        const outSec = finiteNumber(params["out_sec"]);
        const start = roundSeconds(sound.start_sec + (inSec ?? 0) - (sound.in_sec ?? 0));
        return { ...sound, in_sec: inSec, out_sec: outSec, start_sec: start };
      };
      return timelines.map((timeline) =>
        timeline.sounds.some((sound) => sound.id === params["sound"])
          ? {
              ...timeline,
              sounds: timeline.sounds.map((sound) =>
                sound.id === params["sound"] ? edited(sound) : sound,
              ),
            }
          : timeline,
      );
    }
    case OPERATIONS.soundSplit: {
      const at = finiteNumber(params["at_sec"]);
      const newSoundId = reportedSounds(call)[0];
      if (at === null || newSoundId === undefined) return timelines;
      const split = (sound: Sound): Sound[] =>
        sound.id !== params["sound"]
          ? [sound]
          : [
              { ...sound, out_sec: at },
              {
                ...sound,
                id: newSoundId,
                in_sec: at,
                start_sec: roundSeconds(sound.start_sec + at - (sound.in_sec ?? 0)),
              },
            ];
      return timelines.map((timeline) =>
        timeline.sounds.some((sound) => sound.id === params["sound"])
          ? { ...timeline, sounds: timeline.sounds.flatMap(split) }
          : timeline,
      );
    }
    case OPERATIONS.soundTrackRemove: {
      const track = trackNumber(params["track"]);
      if (track === null) return timelines;
      return change((timeline) => ({
        ...timeline,
        sounds: timeline.sounds
          .filter((sound) => sound.track !== track)
          .map((sound) => (sound.track > track ? { ...sound, track: sound.track - 1 } : sound)),
        sound_track_names: timeline.sound_track_names.toSpliced(track, 1),
        muted_sound_tracks: withoutTrack(timeline.muted_sound_tracks, track),
        sound_track_volumes: timeline.sound_track_volumes.toSpliced(track, 1),
      }));
    }
    case OPERATIONS.soundTrackRename: {
      const track = trackNumber(params["track"]);
      if (track === null) return timelines;
      const nameVal = typeof params["name"] === "string" ? params["name"].trim() : "";
      const named = (names: string[]): string[] =>
        Array.from({ length: Math.max(names.length, track + 1) }, (_, index) =>
          index === track ? nameVal : (names[index] ?? ""),
        );
      return change((timeline) => ({
        ...timeline,
        sound_track_names: named(timeline.sound_track_names),
      }));
    }
    case OPERATIONS.mute: {
      const muted = params["muted"] === true;
      const track = trackNumber(params["track"]);
      if (track === null) return timelines;
      const nextTracks = (current: number[]): number[] =>
        [...current.filter((each) => each !== track), ...(muted ? [track] : [])].toSorted(
          (one, two) => one - two,
        );
      return change((timeline) =>
        params["target"] === "video_track"
          ? { ...timeline, muted_video_tracks: nextTracks(timeline.muted_video_tracks) }
          : { ...timeline, muted_sound_tracks: nextTracks(timeline.muted_sound_tracks) },
      );
    }
    case OPERATIONS.volume: {
      const track = trackNumber(params["track"]);
      const volume = finiteNumber(params["volume_db"]);
      if (track === null || volume === null) return timelines;
      const nextVolumes = (volumes: number[]): number[] =>
        Array.from({ length: Math.max(volumes.length, track + 1) }, (_, index) =>
          index === track ? volume : (volumes[index] ?? 0),
        );
      return change((timeline) =>
        params["target"] === "video_track"
          ? { ...timeline, video_track_volumes: nextVolumes(timeline.video_track_volumes) }
          : { ...timeline, sound_track_volumes: nextVolumes(timeline.sound_track_volumes) },
      );
    }
    case OPERATIONS.trackAdd: {
      const kind = params["kind"];
      if (!isTrackKind(kind)) return timelines;
      return change((timeline) => ({ ...timeline, track_order: [...timeline.track_order, kind] }));
    }
    case OPERATIONS.videoTrackRemove: {
      const track = trackNumber(params["track"]);
      if (track === null) return timelines;
      return change((timeline) => ({
        ...timeline,
        clips: timeline.clips
          .filter((clip) => clip.track !== track)
          .map((clip) => (clip.track > track ? { ...clip, track: clip.track - 1 } : clip)),
        muted_video_tracks: withoutTrack(timeline.muted_video_tracks, track),
        video_track_volumes: timeline.video_track_volumes.toSpliced(track, 1),
      }));
    }
    case OPERATIONS.videoTrackMove: {
      const from = trackNumber(params["track"]);
      const to = trackNumber(params["to"]);
      if (from === null || to === null) return timelines;
      const moved = movedTrackIndex(from, to);
      return change((timeline) => ({
        ...timeline,
        clips: timeline.clips.map((clip) => ({ ...clip, track: moved(clip.track) })),
        muted_video_tracks: timeline.muted_video_tracks
          .map(moved)
          .toSorted((one, two) => one - two),
        video_track_volumes: movedVolumes(timeline.video_track_volumes, moved),
      }));
    }
    case OPERATIONS.subtitleSet: {
      const parsed = parseSubtitlesParam(params["subtitles"]);
      if ("problem" in parsed) return timelines;
      return change((timeline) => ({ ...timeline, subtitles: parsed.cues }));
    }
    case OPERATIONS.subtitleClear:
      return change((timeline) => ({ ...timeline, subtitles: [] }));
    default: {
      const found = findClip(slice, nonEmptyText(params["clip"]));
      if (found === null) return timelines;
      return timelines.map((timeline) =>
        timeline === found.timeline
          ? { ...timeline, clips: editClips(timeline.clips, call, added) }
          : timeline,
      );
    }
  }
}

function applyCall(slice: Slice, call: TimelineCall): Timeline[] {
  return editTimelines(slice, call).map((timeline) =>
    slice.timelines.includes(timeline) ? timeline : orderTracks(timeline, call),
  );
}

/** Return the timeline slice after applying a call that already passed `clipProblem`. */
export function afterCall(slice: Slice, call: TimelineCall): Slice {
  return { timelines: applyCall(slice, call) };
}

function assetRangeLengthProblem(
  kindLabel: "Clip" | "Sound",
  id: string,
  asset: AssetId | null,
  operation: string,
  splitOp: string,
  params: Record<string, unknown>,
  durationOf: (asset: AssetId) => number | null,
): string | null {
  if (asset === null) return null;
  const length = durationOf(asset);
  if (length === null) return null;
  if (operation === splitOp) {
    const at = finiteNumber(params["at_sec"]);
    return at !== null && at < length
      ? null
      : `${kindLabel} ${id} does not play ${String(at)}s of its asset; split inside its in and out points.`;
  }
  const inSec = finiteNumber(params["in_sec"]) ?? 0;
  const outSec = finiteNumber(params["out_sec"]);
  if (inSec >= length) {
    return `The in point ${String(inSec)}s is not before the end of asset ${asset} (${String(length)}s).`;
  }
  if (outSec !== null && outSec > length) {
    return `The out point ${String(outSec)}s is past the end of asset ${asset} (${String(length)}s).`;
  }
  if ((outSec ?? length) - inSec < MIN_CLIP_SEC) {
    return `The in point ${String(inSec)}s leaves less than ${String(MIN_CLIP_SEC)}s before the end of asset ${asset} (${String(length)}s).`;
  }
  return null;
}

/** Check whether `timeline.clip_split` or `timeline.clip_trim` fits inside the video asset's known length. */
export function clipLengthProblem(
  slice: Slice,
  call: TimelineCall,
  durationOf: (asset: AssetId) => number | null,
): string | null {
  if (call.operation !== OPERATIONS.clipSplit && call.operation !== OPERATIONS.clipTrim) {
    return null;
  }
  const found = findClip(slice, nonEmptyText(call.params["clip"]));
  if (found === null) return null;
  return assetRangeLengthProblem(
    "Clip",
    found.clip.id,
    found.clip.asset,
    call.operation,
    OPERATIONS.clipSplit,
    call.params,
    durationOf,
  );
}

/** Check whether `timeline.sound_split` or `timeline.sound_trim` fits inside the sound asset's known length. */
export function soundLengthProblem(
  slice: Slice,
  call: TimelineCall,
  durationOf: (asset: AssetId) => number | null,
): string | null {
  if (call.operation !== OPERATIONS.soundSplit && call.operation !== OPERATIONS.soundTrim) {
    return null;
  }
  const soundId = nonEmptyText(call.params["sound"]);
  const sound =
    soundId === null
      ? undefined
      : slice.timelines
          .flatMap((timeline) => timeline.sounds)
          .find((entry) => entry.id === soundId);
  if (sound === undefined) return null;
  return assetRangeLengthProblem(
    "Sound",
    sound.id,
    sound.asset,
    call.operation,
    OPERATIONS.soundSplit,
    call.params,
    durationOf,
  );
}

const SAME_TIME = 0.005;

function startMoved(before: Clip, after: Clip): boolean {
  const shift = after.start_sec - before.start_sec;
  return (
    Math.abs(shift) > SAME_TIME &&
    Math.abs(shift - (after.in_sec ?? 0) + (before.in_sec ?? 0)) > SAME_TIME
  );
}

/**
 * Check whether adding, moving, trimming, or replacing `changed` would overlap another clip on the same track.
 */
export function overlapProblem(
  before: Timeline,
  after: Timeline,
  lengthOf: (clip: Clip) => number,
  changed: ClipId,
): string | null {
  const placedBefore = new Map(
    placeClips(before.clips, lengthOf).map((placed) => [placed.clip.id, placed]),
  );
  const placedAfter = placeClips(after.clips, lengthOf);
  const self = placedAfter.find((placed) => placed.clip.id === changed);
  if (self === undefined) return null;
  const { track } = self.clip;
  const name = changed === NEW_CLIP ? "The new clip" : `Clip ${changed}`;
  const reason = (other: PlacedClip): string =>
    `${name} would overlap clip ${other.clip.id} on video track ${String(track)} ` +
    `(${String(roundSeconds(other.start))}s to ${String(roundSeconds(other.end))}s); pick another start_sec or track.`;

  const old = placedBefore.get(changed);
  const moved = old === undefined || old.clip.track !== track || startMoved(old.clip, self.clip);
  const wasPushed = old !== undefined && old.start > old.clip.start_sec + SAME_TIME;
  if (self.start > self.clip.start_sec + SAME_TIME && (moved || !wasPushed)) {
    const earlier = placedAfter.find(
      (placed) =>
        placed !== self &&
        placed.clip.track === track &&
        placed.start <= self.clip.start_sec + SAME_TIME &&
        placed.end > self.clip.start_sec + SAME_TIME,
    );
    if (earlier !== undefined) return reason(earlier);
  }
  const pushed = placedAfter.find((placed) => {
    if (placed === self || placed.clip.track !== track) return false;
    const prev = placedBefore.get(placed.clip.id);
    return prev !== undefined && placed.start > prev.start + SAME_TIME;
  });
  if (pushed === undefined) return null;
  const prevPushed = placedBefore.get(pushed.clip.id);
  return prevPushed === undefined ? null : reason(prevPushed);
}

function volumeOf(volumes: readonly number[], track: number): { volume_db?: number } {
  const volume = volumes[track] ?? 0;
  return volume === 0 ? {} : { volume_db: volume };
}

type SummaryClip = {
  clip: string;
  asset: string | null;
  status?: string;
  record?: string | null;
  url?: string;
  start_sec: number;
  in_sec: number | null;
  out_sec: number | null;
  stale?: boolean;
};

type SummaryVideoTrack = {
  track: number;
  muted?: boolean;
  volume_db?: number;
  clips: SummaryClip[];
};

type SummarySoundTrack = {
  track: number;
  name: string;
  muted?: boolean;
  volume_db?: number;
};

type SummarySound = {
  sound: string;
  asset: string;
  url: string;
  start_sec: number;
  in_sec: number | null;
  out_sec: number | null;
  track: number;
  stale?: boolean;
};

type TimelineSummaryEntry = {
  id: string;
  name: string;
  video_tracks: SummaryVideoTrack[];
  sound_tracks?: SummarySoundTrack[];
  sounds?: SummarySound[];
  subtitles?: { count: number; end_sec: number };
};

/** Empty timeline slice state. */
export function initialSlice(): TimelineSlice {
  return { timelines: [] };
}

/** `timeline` slice reducer, `mentions`, and `agentSummary` (with `stale` and subtitle summaries). */
export const timelineReducer: Reducer<"timeline"> = {
  initial: initialSlice,
  reduce(slice, record) {
    const current = slice ?? initialSlice();
    if (
      record.status !== "done" ||
      record.operation === null ||
      !EDIT_OPERATIONS.has(record.operation)
    ) {
      return current;
    }
    if (clipProblem(current, record) !== null || clipIdProblem(current, record) !== null)
      return current;
    return { timelines: applyCall(current, record) };
  },
  mentions(slice) {
    const current = slice ?? initialSlice();
    const seen = new Set<AssetId>();
    for (const timeline of current.timelines) {
      for (const clip of timeline.clips) {
        if (clip.asset !== null) seen.add(clip.asset);
      }
      for (const sound of timeline.sounds) {
        seen.add(sound.asset);
      }
    }
    return [...seen];
  },
  agentSummary(slice, assets, state) {
    const current = slice ?? initialSlice();
    if (current.timelines.length === 0) {
      const empty: Record<string, TimelineSummaryEntry[]> = {};
      return empty;
    }
    const proj = state.components.proj;
    const timelines: TimelineSummaryEntry[] = current.timelines.map((entry) => ({
      id: entry.id,
      name: entry.name,
      video_tracks: Array.from({ length: videoTrackCount(entry) }, (_, track) => ({
        track,
        ...(entry.muted_video_tracks.includes(track) ? { muted: true } : {}),
        ...volumeOf(entry.video_track_volumes, track),
        clips: entry.clips
          .filter((clip) => clip.track === track)
          .toSorted((one, two) => one.start_sec - two.start_sec)
          .map((clip): SummaryClip => {
            const stale = clipStaleBy(clip, proj) !== null;
            return {
              clip: clip.id,
              ...(clip.asset === null
                ? {
                    asset: null,
                    status: clipStatusOf(clip, proj.records),
                    record: clip.source?.record ?? null,
                  }
                : { asset: clip.asset, url: assets.url(clip.asset) }),
              start_sec: clip.start_sec,
              in_sec: clip.in_sec,
              out_sec: clip.out_sec,
              ...(stale ? { stale: true } : {}),
            };
          }),
      })),
      ...(soundTrackCount(entry) === 0
        ? {}
        : {
            sound_tracks: Array.from({ length: soundTrackCount(entry) }, (_, track) => ({
              track,
              name: entry.sound_track_names[track] ?? "",
              ...(entry.muted_sound_tracks.includes(track) ? { muted: true } : {}),
              ...volumeOf(entry.sound_track_volumes, track),
            })),
          }),
      ...(entry.sounds.length === 0
        ? {}
        : {
            sounds: entry.sounds.map((sound): SummarySound => ({
              sound: sound.id,
              asset: sound.asset,
              url: assets.url(sound.asset),
              start_sec: sound.start_sec,
              in_sec: sound.in_sec,
              out_sec: sound.out_sec,
              track: sound.track,
              ...(soundStaleBy(sound, proj) !== null ? { stale: true } : {}),
            })),
          }),
      ...(entry.subtitles.length === 0
        ? {}
        : {
            subtitles: {
              count: entry.subtitles.length,
              end_sec: entry.subtitles.at(-1)?.end_sec ?? 0,
            },
          }),
    }));
    return { timelines };
  },
};
