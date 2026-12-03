// Pure timeline model, placement geometry, snapping, trimming, subtitle filtering, and export status helpers.

import type { ProjectAsset, WireState } from "@cs/api/wire";
import {
  clipProducerId,
  clipStaleBy,
  clipStatusOf,
  FALLBACK_CLIP_SEC,
  FIRST_TIMELINE_ID,
  MIN_CLIP_SEC,
  MIN_VOLUME_DB,
  soundStaleBy,
  soundTrackCount,
  TIMELINE_OPERATIONS,
  videoTrackCount,
  type SubtitleCue,
  type Timeline,
  type TrackKind,
} from "@cs/timeline/types";
import type {
  ExportStatus,
  PlacedSoundClip,
  PlacedVideoClip,
  TimelineFocusRequest,
  TrackRow,
} from "./contract.ts";
import { strings } from "./strings.ts";

/** Maximum character segments shown inside a narrow clip badge before ellipsis. */
const CLIP_NAME_CHARS = 10;

const CHARACTER_SEGMENTER = new Intl.Segmenter();

/** Round seconds to two decimal places matching `@cs/timeline`'s recorded precision. */
export function roundTime(seconds: number): number {
  return Math.round(seconds * 100) / 100;
}

/** Format a timeline timestamp or duration as `MM:SS.d` (or `MM:SS` when wholeSecondsOnly). */
export function timecode(seconds: number, wholeSecondsOnly = false): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  if (wholeSecondsOnly) {
    const total = Math.round(safe);
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  const tenths = Math.round(safe * 10);
  const mins = Math.floor(tenths / 600);
  const remTenths = tenths - mins * 600;
  const whole = Math.floor(remTenths / 10);
  const frac = remTenths % 10;
  return `${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${String(frac)}`;
}

/** Shorten long asset names smoothly by grapheme cluster. */
export function shortName(name: string): string {
  const chars = Array.from(CHARACTER_SEGMENTER.segment(name), (part) => part.segment);
  return chars.length <= CLIP_NAME_CHARS + 1
    ? name
    : `${chars.slice(0, CLIP_NAME_CHARS).join("")}…`;
}

/** Return the next unused timeline ID (`t1`, `t2`, ...). */
export function nextTimelineId(timelines: readonly Pick<Timeline, "id">[]): string {
  if (timelines.length === 0) return FIRST_TIMELINE_ID;
  const taken = new Set<string>(timelines.map((entry) => entry.id));
  let index = timelines.length + 1;
  while (taken.has(`t${String(index)}`)) index += 1;
  return `t${String(index)}`;
}

/** Display title of a timeline, falling back to `"타임라인 <n>"`. */
export function timelineTitle(
  timeline: { readonly id: string; readonly name: string },
  indexFallback = 1,
): string {
  const trimmed = timeline.name.trim();
  if (trimmed !== "") return trimmed;
  const match = /^t(\d+)$/.exec(timeline.id);
  const num = match?.[1] !== undefined ? Number(match[1]) : indexFallback;
  return strings.tabs.defaultTitle(Number.isFinite(num) && num > 0 ? num : indexFallback);
}

/** Project timelines in creation order. */
export function timelinesOf(state: WireState | null): Timeline[] {
  return state?.components.timeline?.timelines ?? [];
}

/** Build a lookup map of live project assets by string ID. */
export function assetsById(state: WireState): Map<string, ProjectAsset> {
  return new Map(state.assets.map((asset) => [String(asset.id), asset]));
}

/** Return project assets of `"video"` or `"audio"` kind, sorted newest first. */
export function candidateAssetsOfKind(state: WireState, kind: "video" | "audio"): ProjectAsset[] {
  const prefix = `${kind}/`;
  const libraryItems = state.components.asset?.items;
  return state.assets
    .filter((asset) => {
      if (!asset.mime.toLowerCase().startsWith(prefix)) return false;
      if (libraryItems !== undefined && !Object.hasOwn(libraryItems, asset.id)) return false;
      return true;
    })
    .toSorted((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
}

/** Resolve all video clips on a timeline into renderable track blocks + total track span. */
export function placeClips(
  state: WireState,
  timeline: Timeline | null,
  measuredVideoSeconds: ReadonlyMap<string, number> = new Map(),
): { readonly clips: PlacedVideoClip[]; readonly tracks: number; readonly end: number } {
  const assetMap = assetsById(state);
  const proj = state.components.proj;
  const records = new Map(proj.records.map((record) => [record.id, record]));
  const libraryItems = state.components.asset?.items;
  const stored = timeline?.clips ?? [];
  const ends = new Map<number, number>();
  const placed = new Map<string, PlacedVideoClip>();

  for (const clip of stored.toSorted((a, b) => a.start_sec - b.start_sec)) {
    const asset = clip.asset === null ? undefined : assetMap.get(String(clip.asset));
    const sourceRecord = clip.source === null ? undefined : records.get(clip.source.record);
    const plannedRaw = sourceRecord?.params["duration_sec"];
    const measuredDuration =
      clip.asset === null ? undefined : measuredVideoSeconds.get(String(clip.asset));
    const assetSeconds =
      clip.asset === null
        ? typeof plannedRaw === "number" && Number.isFinite(plannedRaw) && plannedRaw > 0
          ? plannedRaw
          : FALLBACK_CLIP_SEC
        : (asset?.duration_sec ?? measuredDuration ?? FALLBACK_CLIP_SEC);

    const inSec = clip.in_sec ?? 0;
    const outSec = clip.out_sec ?? assetSeconds;
    const seconds = Math.max(MIN_CLIP_SEC, outSec - inSec);
    const startSec = Math.max(clip.start_sec, ends.get(clip.track) ?? 0);
    const endSec = startSec + seconds;
    ends.set(clip.track, endSec);

    const status = clipStatusOf(clip, proj.records);
    const producerId = clipProducerId(clip, proj.created_by);
    const producer = producerId === null ? undefined : records.get(producerId);
    const staleBy = clipStaleBy(clip, proj);
    const isSuperseded = producerId !== null && Object.hasOwn(proj.superseded, producerId);
    const isDirectlyStale = producerId !== null && Object.hasOwn(proj.stale, producerId);

    let replacementAssetId: string | null = null;
    if (isSuperseded && staleBy !== null) {
      const newer = records.get(staleBy);
      const liveReplacement = newer?.outputs.find((outId) => {
        const candidate = assetMap.get(String(outId));
        if (candidate === undefined || !candidate.mime.toLowerCase().startsWith("video/")) {
          return false;
        }
        return libraryItems === undefined || Object.hasOwn(libraryItems, outId);
      });
      replacementAssetId = liveReplacement === undefined ? null : String(liveReplacement);
    }

    const producerThumbId = producer?.outputs.find((outId) =>
      assetMap.get(String(outId))?.mime.toLowerCase().startsWith("image/"),
    );
    const thumbUrl =
      asset?.thumb_url ??
      (producerThumbId !== undefined ? (assetMap.get(String(producerThumbId))?.url ?? null) : null);

    const statusLabel =
      status === "failed" ? strings.tracks.renderFailed : strings.tracks.rendering;
    const label = asset?.name ?? (clip.asset === null ? statusLabel : String(clip.asset));

    placed.set(clip.id, {
      clip: clip.id,
      assetId: clip.asset === null ? null : String(clip.asset),
      status,
      track: clip.track,
      rawIn: clip.in_sec,
      rawOut: clip.out_sec,
      inSec,
      outSec,
      assetSeconds,
      seconds,
      startSec,
      endSec,
      label,
      shortLabel: clip.asset === null ? statusLabel : shortName(label),
      assetUrl: asset?.url ?? null,
      thumbUrl,
      stale: staleBy !== null,
      superseded: isSuperseded,
      acceptStaleRecordId: isDirectlyStale ? producerId : null,
      replacementAssetId,
    });
  }

  const clips: PlacedVideoClip[] = [];
  for (const raw of stored) {
    const item = placed.get(raw.id);
    if (item !== undefined) clips.push(item);
  }
  const tracks = timeline === null ? 1 : Math.max(1, videoTrackCount(timeline));
  const end = Math.max(0, ...clips.map((clip) => clip.endSec));
  return { clips, tracks, end };
}

/** Resolve all audio clips on sound tracks + total sound span. */
export function placeSounds(
  state: WireState,
  timeline: Timeline | null,
  measuredAudioSeconds: ReadonlyMap<string, number> = new Map(),
): { readonly sounds: PlacedSoundClip[]; readonly tracks: number; readonly end: number } {
  const assetMap = assetsById(state);
  const proj = state.components.proj;
  const sounds: PlacedSoundClip[] = (timeline?.sounds ?? []).map((sound) => {
    const idStr = String(sound.asset);
    const asset = assetMap.get(idStr);
    const assetSeconds =
      asset?.duration_sec ?? measuredAudioSeconds.get(idStr) ?? FALLBACK_CLIP_SEC;
    const inSec = sound.in_sec ?? 0;
    const outSec = sound.out_sec ?? assetSeconds;
    const seconds = Math.max(MIN_CLIP_SEC, outSec - inSec);
    const startSec = sound.start_sec;
    const endSec = startSec + seconds;
    const producerId = Object.hasOwn(proj.created_by, sound.asset)
      ? (proj.created_by[sound.asset] ?? null)
      : null;
    const staleBy = soundStaleBy(sound, proj);
    const isDirectlyStale = producerId !== null && Object.hasOwn(proj.stale, producerId);
    return {
      sound: sound.id,
      assetId: idStr,
      name: asset?.name ?? idStr,
      assetUrl: asset?.url ?? null,
      startSec,
      endSec,
      rawIn: sound.in_sec,
      rawOut: sound.out_sec,
      inSec,
      outSec,
      seconds,
      assetSeconds,
      track: sound.track,
      stale: staleBy !== null,
      acceptStaleRecordId: isDirectlyStale ? producerId : null,
    };
  });
  const tracks = timeline === null ? 1 : Math.max(1, soundTrackCount(timeline));
  const end = Math.max(0, ...sounds.map((sound) => sound.endSec));
  return { sounds, tracks, end };
}

/** Visible topmost video clip at `position` (`track` 0 covers higher track numbers). */
export function topClipAt(
  clips: readonly PlacedVideoClip[],
  position: number,
): PlacedVideoClip | undefined {
  const end = Math.max(0, ...clips.map((clip) => clip.endSec));
  const covers = (clip: PlacedVideoClip): boolean =>
    position >= end && end > 0
      ? clip.endSec >= end - 0.005
      : position >= clip.startSec && position < clip.endSec;
  return clips
    .filter(covers)
    .reduce<PlacedVideoClip | undefined>(
      (best, clip) => (best === undefined || clip.track < best.track ? clip : best),
      undefined,
    );
}

/** Whether lower-numbered video tracks completely cover `clip`'s entire playback span. */
export function coveredAbove(clips: readonly PlacedVideoClip[], clip: PlacedVideoClip): boolean {
  let coveredUntil = clip.startSec;
  for (const above of clips
    .filter((other) => other.track < clip.track)
    .toSorted((a, b) => a.startSec - b.startSec)) {
    if (above.endSec <= coveredUntil) continue;
    if (above.startSec > coveredUntil + 0.005) return false;
    coveredUntil = above.endSec;
    if (coveredUntil >= clip.endSec - 0.005) return true;
  }
  return false;
}

/** Set of clip IDs that are completely occluded by lower-numbered video tracks. */
export function coveredClips(clips: readonly PlacedVideoClip[]): ReadonlySet<string> {
  return new Set(clips.filter((clip) => coveredAbove(clips, clip)).map((clip) => clip.clip));
}

/** Ordered track rows (video + sound) matching `timeline.track_order` plus any implicit tracks. */
export function trackRows(
  order: readonly TrackKind[],
  videoTracks: number,
  soundTracks: number,
): TrackRow[] {
  const counters: Record<TrackKind, number> = { video: 0, sound: 0 };
  const rows: TrackRow[] = [];
  for (const kind of order) {
    const idx = counters[kind];
    counters[kind] += 1;
    rows.push({ kind, track: idx });
  }
  for (let v = counters.video; v < videoTracks; v += 1) {
    rows.push({ kind: "video", track: v });
  }
  for (let s = counters.sound; s < soundTracks; s += 1) {
    rows.push({ kind: "sound", track: s });
  }
  return rows;
}

/** Snap a block's dragged start/end against candidate edges within `toleranceSec`. */
export function snapStart(
  rawStart: number,
  durationSec: number,
  targets: readonly number[],
  toleranceSec: number,
): number {
  let best = Math.max(0, rawStart);
  let bestGap = toleranceSec;
  for (const target of targets) {
    for (const candidate of [target, target - durationSec]) {
      if (candidate < 0) continue;
      const gap = Math.abs(candidate - rawStart);
      if (gap <= bestGap) {
        best = candidate;
        bestGap = gap;
      }
    }
  }
  return best;
}

/** Clamp a trimmed start (`in_sec`) so duration >= MIN_CLIP_SEC and timeline start >= 0 and non-overlapping. */
export function clampClipTrimStart(
  clip: Pick<PlacedVideoClip, "clip" | "track" | "inSec" | "outSec" | "startSec">,
  rawDeltaSec: number,
  trackClips: readonly PlacedVideoClip[],
): number {
  const prevEnd = trackClips
    .filter((other) => other.clip !== clip.clip && other.endSec <= clip.startSec + 0.005)
    .reduce((maxEnd, other) => Math.max(maxEnd, other.endSec), 0);
  const maxExtendEarlier = Math.max(0, clip.startSec - prevEnd);
  const minIn = Math.max(0, clip.inSec - clip.startSec, clip.inSec - maxExtendEarlier);
  const maxIn = Math.max(minIn, clip.outSec - MIN_CLIP_SEC);
  return roundTime(Math.max(minIn, Math.min(clip.inSec + rawDeltaSec, maxIn)));
}

/** Clamp a trimmed end (`out_sec`) so duration >= MIN_CLIP_SEC, <= asset length, and doesn't overlap next clip on track. */
export function clampClipTrimEnd(
  clip: Pick<PlacedVideoClip, "clip" | "track" | "inSec" | "outSec" | "startSec" | "assetSeconds">,
  rawDeltaSec: number,
  trackClips: readonly PlacedVideoClip[],
): number {
  const nextStart = trackClips
    .filter(
      (other) =>
        other.clip !== clip.clip &&
        other.startSec >= clip.startSec + (clip.outSec - clip.inSec) - 0.005,
    )
    .reduce((minStart, other) => Math.min(minStart, other.startSec), Number.POSITIVE_INFINITY);
  const maxOutByNext = Number.isFinite(nextStart)
    ? clip.inSec + (nextStart - clip.startSec)
    : clip.assetSeconds;
  const minOut = clip.inSec + MIN_CLIP_SEC;
  const maxOut = Math.max(minOut, Math.min(clip.assetSeconds, maxOutByNext));
  return roundTime(Math.max(minOut, Math.min(clip.outSec + rawDeltaSec, maxOut)));
}

/** Clamp a sound trim start (`in_sec`), keeping `start_sec >= 0` and duration >= `MIN_CLIP_SEC`. */
export function clampSoundTrimStart(
  sound: Pick<PlacedSoundClip, "inSec" | "outSec" | "startSec">,
  rawDeltaSec: number,
): number {
  const minIn = Math.max(0, sound.inSec - sound.startSec);
  const maxIn = Math.max(minIn, sound.outSec - MIN_CLIP_SEC);
  return roundTime(Math.max(minIn, Math.min(sound.inSec + rawDeltaSec, maxIn)));
}

/** Clamp a sound trim end (`out_sec`), keeping `duration >= MIN_CLIP_SEC` and `<= assetSeconds`. */
export function clampSoundTrimEnd(
  sound: Pick<PlacedSoundClip, "inSec" | "outSec" | "assetSeconds">,
  rawDeltaSec: number,
): number {
  const minOut = sound.inSec + MIN_CLIP_SEC;
  const maxOut = Math.max(minOut, sound.assetSeconds);
  return roundTime(Math.max(minOut, Math.min(sound.outSec + rawDeltaSec, maxOut)));
}

/**
 * Convert dB track volume (`[-40, 0]`) into an `HTMLMediaElement.volume` multiplier `[0, 1]`.
 * The floor stays audible, as the exporter's `volume=-40dB` does; silence is the mute control's.
 */
export function trackGain(volumeDb: number): number {
  if (!Number.isFinite(volumeDb) || volumeDb >= 0) return 1;
  return 10 ** (Math.max(MIN_VOLUME_DB, volumeDb) / 20);
}

/** Clamp skip target within `[0, totalSec]`. */
export function skipTarget(position: number, deltaSec: number, totalSec: number): number {
  return Math.max(0, Math.min(position + deltaSec, totalSec));
}

/** Ruler tick and label cadence (in seconds) for a horizontal zoom level (`px` per second). */
export function rulerSteps(pxPerSec: number): { readonly tick: number; readonly label: number } {
  return {
    tick: pxPerSec >= 12 ? 1 : 5,
    label: pxPerSec * 5 >= 52 ? 5 : pxPerSec * 10 >= 52 ? 10 : 15,
  };
}

/** Active subtitle cues covering playback `position`. */
export function activeSubtitlesAt(
  subtitles: readonly SubtitleCue[],
  position: number,
): SubtitleCue[] {
  return subtitles.filter((cue) => cue.start_sec <= position && position < cue.end_sec);
}

/** Compute live export state and disabled reason for a timeline from `proj.records`. */
export function exportStatusOf(
  timelineId: string | null,
  clips: readonly PlacedVideoClip[],
  state: WireState | null,
  submitting = false,
): ExportStatus {
  const waitingCount = clips.filter((clip) => clip.status === "rendering").length;
  const failedCount = clips.filter((clip) => clip.status === "failed").length;

  let disabledReason: string | null = null;
  if (timelineId === null || clips.length === 0) {
    disabledReason = strings.toolbar.exportDisabledEmpty;
  } else if (waitingCount > 0) {
    disabledReason = strings.toolbar.exportDisabledWaiting(waitingCount);
  } else if (failedCount > 0) {
    disabledReason = strings.toolbar.exportDisabledFailed(failedCount);
  }

  if (timelineId === null || state === null) {
    return {
      state: "idle",
      recordId: null,
      mp4AssetId: null,
      mp4Url: null,
      mp4Name: null,
      srtAssetId: null,
      srtUrl: null,
      srtName: null,
      waitingCount,
      failedCount,
      disabledReason,
      errorMessage: null,
    };
  }

  const firstId = state.components.timeline?.timelines[0]?.id;
  const records = state.components.proj.records;
  const assetMap = assetsById(state);
  const libraryItems = state.components.asset?.items;

  let latestExport = undefined;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i];
    if (rec === undefined || rec.operation !== TIMELINE_OPERATIONS.export) continue;
    const reportTimeline = rec.report?.["timeline"];
    const paramTimeline = rec.params["timeline"];
    const target =
      typeof reportTimeline === "string"
        ? reportTimeline
        : typeof paramTimeline === "string"
          ? paramTimeline
          : firstId;
    if (target === timelineId) {
      latestExport = rec;
      break;
    }
  }

  if (latestExport === undefined) {
    return {
      state: submitting ? "running" : "idle",
      recordId: null,
      mp4AssetId: null,
      mp4Url: null,
      mp4Name: null,
      srtAssetId: null,
      srtUrl: null,
      srtName: null,
      waitingCount,
      failedCount,
      disabledReason,
      errorMessage: null,
    };
  }

  if (submitting || latestExport.status === "pending" || latestExport.status === "running") {
    return {
      state: "running",
      recordId: latestExport.id,
      mp4AssetId: null,
      mp4Url: null,
      mp4Name: null,
      srtAssetId: null,
      srtUrl: null,
      srtName: null,
      waitingCount,
      failedCount,
      disabledReason,
      errorMessage: null,
    };
  }

  if (latestExport.status === "failed") {
    return {
      state: "failed",
      recordId: latestExport.id,
      mp4AssetId: null,
      mp4Url: null,
      mp4Name: null,
      srtAssetId: null,
      srtUrl: null,
      srtName: null,
      waitingCount,
      failedCount,
      disabledReason,
      errorMessage: latestExport.error?.message ?? null,
    };
  }

  if (latestExport.status === "done") {
    const outMp4 = latestExport.outputs[0];
    const outSrt = latestExport.outputs[1];
    const mp4Live =
      outMp4 !== undefined && (libraryItems === undefined || Object.hasOwn(libraryItems, outMp4));
    const srtLive =
      outSrt !== undefined && (libraryItems === undefined || Object.hasOwn(libraryItems, outSrt));
    const mp4Asset = mp4Live ? assetMap.get(String(outMp4)) : undefined;
    const srtAsset = srtLive ? assetMap.get(String(outSrt)) : undefined;
    return {
      state: "done",
      recordId: latestExport.id,
      mp4AssetId: mp4Asset === undefined ? null : String(mp4Asset.id),
      mp4Url: mp4Asset?.url ?? null,
      mp4Name: mp4Asset?.name ?? null,
      srtAssetId: srtAsset === undefined ? null : String(srtAsset.id),
      srtUrl: srtAsset?.url ?? null,
      srtName: srtAsset?.name ?? null,
      waitingCount,
      failedCount,
      disabledReason,
      errorMessage: null,
    };
  }

  return {
    state: "idle",
    recordId: latestExport.id,
    mp4AssetId: null,
    mp4Url: null,
    mp4Name: null,
    srtAssetId: null,
    srtUrl: null,
    srtName: null,
    waitingCount,
    failedCount,
    disabledReason,
    errorMessage: null,
  };
}

/** Parse one-shot `csShell.openView(TIMELINE_VIEW_ID, target)` requests cleanly. */
export function readTimelineRequest(
  target: Readonly<Record<string, unknown>>,
): TimelineFocusRequest | null {
  const insertId =
    typeof target["insertAssetId"] === "string"
      ? target["insertAssetId"]
      : typeof target["insert"] === "string"
        ? target["insert"]
        : null;
  if (insertId !== null && insertId !== "") {
    const rawKind = target["assetKind"];
    const assetKind = rawKind === "video" || rawKind === "audio" ? rawKind : null;
    return { kind: "insert", assetId: insertId, assetKind };
  }

  const timelineId =
    typeof target["timelineId"] === "string"
      ? target["timelineId"]
      : typeof target["timeline"] === "string"
        ? target["timeline"]
        : null;
  if (timelineId === null || timelineId === "") return null;

  const rawClip = target["clipId"] ?? target["clip"];
  const rawSound = target["soundId"] ?? target["sound"];
  return {
    kind: "focus",
    timelineId,
    clipId: typeof rawClip === "string" && rawClip !== "" ? rawClip : null,
    soundId: typeof rawSound === "string" && rawSound !== "" ? rawSound : null,
  };
}

/** Compute displayed video track label (`"비디오"` or `"비디오 N"`). */
export function videoTrackLabel(track: number, totalVideoTracks: number): string {
  return totalVideoTracks <= 1 ? strings.tracks.videoSingle : strings.tracks.videoN(track + 1);
}

/** Compute displayed sound track label (`sound_track_names[track]` or `"사운드 N"`). */
export function soundTrackLabel(track: number, names: readonly string[]): string {
  const custom = names[track];
  return custom !== undefined && custom.trim() !== "" ? custom : strings.tracks.soundN(track + 1);
}
