/**
 * Client-safe types, constants, and status/stale helpers for `@cs/timeline`.
 * Imports no host modules (`node:*`, `@cs/project` index, `@cs/ffmpeg`) so browser packages (`@cs/ui-timeline`,
 * `@cs/ui-canvas`, `@cs/api`) may safely import `@cs/timeline/types`.
 *
 * Follows DreamVerse `@dv/timeline` (MIT, commit ec0ac62760) with `subtitles`, `stale` lineage helpers, and
 * Studio naming conventions; see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/timeline/types
 */
import type { Branded } from "@deepseek-ai/dsh-brand";
import type { AssetId, ComponentStates, ProjectRecord, RecordId } from "@cs/project/types";
import type { SubtitleCue } from "./srt.ts";

export { formatSrt, formatSrtTimestamp, type SubtitleCue } from "./srt.ts";

/** Component key and slice key under `ProjectState.components`. */
export const TIMELINE_COMPONENT = "timeline";

/** Default ID assigned by `timeline.create` when `params.timeline` is omitted. */
export const FIRST_TIMELINE_ID = "t1";

/** Lowest volume in dB accepted by `timeline.volume`; range is `[-40, 0]`. */
export const MIN_VOLUME_DB = -40;

/** Fallback duration (seconds) of a clip whose asset or source render has no known duration yet. */
export const FALLBACK_CLIP_SEC = 5;

/** Maximum number of subtitle cues stored on one timeline. */
export const MAX_SUBTITLES = 500;

/** Minimum allowed clip playback duration (seconds). */
export const MIN_CLIP_SEC = 0.1;

/** All 25 operation names of `@cs/timeline`. */
export const TIMELINE_OPERATIONS = {
  create: "timeline.create",
  update: "timeline.update",
  rename: "timeline.rename",
  delete: "timeline.delete",
  clipAdd: "timeline.clip_add",
  clipMove: "timeline.clip_move",
  clipRemove: "timeline.clip_remove",
  clipSplit: "timeline.clip_split",
  clipTrim: "timeline.clip_trim",
  clipReplace: "timeline.clip_replace",
  soundAdd: "timeline.sound_add",
  soundRemove: "timeline.sound_remove",
  soundSplit: "timeline.sound_split",
  soundMove: "timeline.sound_move",
  soundTrim: "timeline.sound_trim",
  soundTrackRemove: "timeline.sound_track_remove",
  soundTrackRename: "timeline.sound_track_rename",
  mute: "timeline.mute",
  volume: "timeline.volume",
  trackAdd: "timeline.track_add",
  videoTrackRemove: "timeline.video_track_remove",
  videoTrackMove: "timeline.video_track_move",
  subtitleSet: "timeline.subtitle_set",
  subtitleClear: "timeline.subtitle_clear",
  export: "timeline.export",
} as const;

/** Timeline identifier (`t1`, `t2`, ...). */
export type TimelineId = Branded<"CsTimelineId">;

/** Unique video clip identifier (`cl1`, `cl2`, ...). */
export type ClipId = Branded<"CsClipId">;

/** Unique sound clip identifier (`sd1`, `sd2`, ...). */
export type SoundId = Branded<"CsSoundId">;

/** Kind of track listed in `Timeline.track_order`. */
export type TrackKind = "video" | "sound";

/** Derived playback status of a video clip (never stored on disk). */
export type ClipStatus = "ready" | "rendering" | "failed";

/** Minimum track volume constant type shared between reducer and timeline UI sliders. */
export type MinVolumeDb = -40;

/** One video clip placed on a timeline's video track. `asset === null` indicates a pending placeholder clip. */
export interface Clip {
  id: ClipId;
  /** Asset played by this clip, or `null` while waiting for its producing record in `source`. */
  asset: AssetId | null;
  /** Producer step `{ record, output }` when laid out from a record reference; `null` for direct asset placement. */
  source: { record: RecordId; output: number } | null;
  in_sec: number | null;
  out_sec: number | null;
  start_sec: number;
  track: number;
}

/** One audio clip placed on a timeline's sound track. */
export interface Sound {
  id: SoundId;
  asset: AssetId;
  in_sec: number | null;
  out_sec: number | null;
  start_sec: number;
  track: number;
}

/** Computed timeline placement span of a clip. */
export interface PlacedClip {
  clip: Clip;
  start: number;
  end: number;
}

/** One multi-track timeline inside a project. */
export interface Timeline {
  id: TimelineId;
  name: string;
  clips: Clip[];
  muted_video_tracks: number[];
  video_track_volumes: number[];
  track_order: TrackKind[];
  sounds: Sound[];
  sound_track_names: string[];
  muted_sound_tracks: number[];
  sound_track_volumes: number[];
  subtitles: SubtitleCue[];
}

/** State slice stored under `ProjectState.components.timeline`. */
export interface TimelineSlice {
  timelines: Timeline[];
}

declare module "@cs/project/types" {
  interface ComponentStates {
    /** Multi-track timelines of the project (`@cs/timeline`). */
    timeline?: TimelineSlice;
  }
}

/**
 * Derive a clip's readiness status from its asset and source record.
 * @param clip - timeline clip.
 * @param records - project history records.
 * @returns `"ready"`, `"rendering"`, or `"failed"`.
 */
export function clipStatusOf(clip: Clip, records: readonly ProjectRecord[]): ClipStatus {
  if (clip.asset !== null) return "ready";
  const status = records.find((record) => record.id === clip.source?.record)?.status;
  return status === "pending" || status === "running" ? "rendering" : "failed";
}

/**
 * Resolve the producing record ID associated with a clip (`source.record`, else `proj.created_by[asset]`).
 */
export function clipProducerId(
  clip: Pick<Clip, "asset" | "source">,
  createdBy: Readonly<Record<string, RecordId>>,
): RecordId | null {
  if (clip.source !== null) return clip.source.record;
  if (clip.asset === null) return null;
  return Object.hasOwn(createdBy, clip.asset) ? (createdBy[clip.asset] ?? null) : null;
}

function staleReasonForRecord(
  producerId: RecordId | null,
  proj: Pick<ComponentStates["proj"], "stale" | "superseded">,
): RecordId | null {
  if (producerId === null) return null;
  if (Object.hasOwn(proj.superseded, producerId)) return proj.superseded[producerId] ?? null;
  if (Object.hasOwn(proj.stale, producerId)) return proj.stale[producerId] ?? null;
  return null;
}

/**
 * Return the superseding/stale-causing record ID if a clip's source record or asset producer is stale or superseded.
 */
export function clipStaleBy(
  clip: Pick<Clip, "asset" | "source">,
  proj: Pick<ComponentStates["proj"], "created_by" | "stale" | "superseded">,
): RecordId | null {
  return staleReasonForRecord(clipProducerId(clip, proj.created_by), proj);
}

/**
 * Return the superseding/stale-causing record ID if a sound's asset producer is stale or superseded.
 */
export function soundStaleBy(
  sound: Pick<Sound, "asset">,
  proj: Pick<ComponentStates["proj"], "created_by" | "stale" | "superseded">,
): RecordId | null {
  const producer = Object.hasOwn(proj.created_by, sound.asset)
    ? (proj.created_by[sound.asset] ?? null)
    : null;
  return staleReasonForRecord(producer, proj);
}

function quietedTracks(volumes: readonly number[]): number[] {
  return volumes.flatMap((volume, track) => (volume === 0 ? [] : [track]));
}

/**
 * Count the number of stored video tracks on a timeline (including empty tracks in `track_order`).
 */
export function videoTrackCount(
  timeline: Pick<Timeline, "clips" | "muted_video_tracks" | "video_track_volumes" | "track_order">,
): number {
  return Math.max(
    timeline.track_order.filter((kind) => kind === "video").length,
    ...timeline.clips.map((clip) => clip.track + 1),
    ...[...timeline.muted_video_tracks, ...quietedTracks(timeline.video_track_volumes)].map(
      (track) => track + 1,
    ),
  );
}

/**
 * Count the number of stored sound tracks on a timeline (including empty tracks in `track_order`).
 */
export function soundTrackCount(
  timeline: Pick<
    Timeline,
    "sounds" | "sound_track_names" | "muted_sound_tracks" | "sound_track_volumes" | "track_order"
  >,
): number {
  const tracks = [
    ...timeline.sounds.map((sound) => sound.track),
    ...timeline.muted_sound_tracks,
    ...quietedTracks(timeline.sound_track_volumes),
  ];
  return Math.max(
    timeline.sound_track_names.length,
    ...tracks.map((track) => track + 1),
    timeline.track_order.filter((kind) => kind === "sound").length,
  );
}
