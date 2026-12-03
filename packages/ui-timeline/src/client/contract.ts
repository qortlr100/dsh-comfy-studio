// Types shared across `@cs/ui-timeline/src/client/*`.

import type { ClipStatus, SubtitleCue, Timeline, TrackKind } from "@cs/timeline/types";
import type { Observable, ProgressMap, ProjectFeed, ViewFields } from "@cs/ui-shell/service";

/** Placed video clip on a timeline track with resolved duration, asset URL, and stale status. */
export interface PlacedVideoClip {
  readonly clip: string;
  readonly assetId: string | null;
  readonly status: ClipStatus;
  readonly track: number;
  readonly rawIn: number | null;
  readonly rawOut: number | null;
  readonly inSec: number;
  readonly outSec: number;
  readonly assetSeconds: number;
  readonly seconds: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly label: string;
  readonly shortLabel: string;
  readonly assetUrl: string | null;
  readonly thumbUrl: string | null;
  readonly stale: boolean;
  readonly superseded: boolean;
  readonly acceptStaleRecordId: string | null;
  readonly replacementAssetId: string | null;
}

/** Placed audio clip on a sound track with resolved duration, asset URL, and stale status. */
export interface PlacedSoundClip {
  readonly sound: string;
  readonly assetId: string;
  readonly name: string;
  readonly assetUrl: string | null;
  readonly startSec: number;
  readonly endSec: number;
  readonly rawIn: number | null;
  readonly rawOut: number | null;
  readonly inSec: number;
  readonly outSec: number;
  readonly seconds: number;
  readonly assetSeconds: number;
  readonly track: number;
  readonly stale: boolean;
  readonly acceptStaleRecordId: string | null;
}

/** One ordered row in the multi-track grid. */
export interface TrackRow {
  readonly kind: TrackKind;
  readonly track: number;
}

/** Export status summary derived from live `proj.records` for a timeline. */
export interface ExportStatus {
  readonly state: "idle" | "running" | "done" | "failed";
  readonly recordId: string | null;
  readonly mp4AssetId: string | null;
  readonly mp4Url: string | null;
  readonly mp4Name: string | null;
  readonly srtAssetId: string | null;
  readonly srtUrl: string | null;
  readonly srtName: string | null;
  readonly waitingCount: number;
  readonly failedCount: number;
  readonly disabledReason: string | null;
  readonly errorMessage: string | null;
}

/** One-shot focus/insertion request parsed from `CenterViewProps.request.target`. */
export type TimelineFocusRequest =
  | {
      readonly kind: "focus";
      readonly timelineId: string;
      readonly clipId: string | null;
      readonly soundId: string | null;
    }
  | {
      readonly kind: "insert";
      readonly assetId: string;
      readonly assetKind: "video" | "audio" | null;
    };

/** All user actions exposed by `actions.ts` to `@cs/ui-timeline` components. */
export interface TimelineActions {
  createTimeline(this: void, name?: string, clipAssets?: readonly string[]): Promise<string | null>;
  renameTimeline(this: void, timelineId: string, name: string): Promise<boolean>;
  deleteTimeline(this: void, timelineId: string, name: string): Promise<boolean>;
  addClip(
    this: void,
    timelineId: string,
    assetId: string,
    track: number,
    startSec: number,
    trackName: string,
  ): Promise<boolean>;
  moveClip(
    this: void,
    clipId: string,
    startSec: number,
    trackName: string,
    track?: number,
  ): Promise<boolean>;
  removeClip(this: void, clipId: string, trackName: string): Promise<boolean>;
  splitClip(
    this: void,
    clipId: string,
    atSec: number,
    trackName: string,
    timelineAtSec: number,
  ): Promise<boolean>;
  trimClip(
    this: void,
    clipId: string,
    inSec: number | null,
    outSec: number | null,
    trackName: string,
  ): Promise<boolean>;
  replaceClip(this: void, clipId: string, assetId: string): Promise<boolean>;
  addSound(
    this: void,
    timelineId: string,
    assetId: string,
    startSec: number,
    track: number,
  ): Promise<string | null>;
  moveSound(
    this: void,
    soundId: string,
    startSec: number,
    soundName: string,
    trackName: string,
    track?: number,
  ): Promise<boolean>;
  removeSound(this: void, soundId: string, soundName: string): Promise<boolean>;
  splitSound(
    this: void,
    soundId: string,
    atSec: number,
    soundName: string,
    timelineAtSec: number,
  ): Promise<boolean>;
  trimSound(
    this: void,
    soundId: string,
    inSec: number | null,
    outSec: number | null,
    soundName: string,
  ): Promise<boolean>;
  addTrack(this: void, timelineId: string, kind: TrackKind): Promise<boolean>;
  removeVideoTrack(
    this: void,
    timelineId: string,
    track: number,
    trackName: string,
  ): Promise<boolean>;
  moveVideoTrack(
    this: void,
    timelineId: string,
    track: number,
    to: number,
    trackName: string,
  ): Promise<boolean>;
  removeSoundTrack(
    this: void,
    timelineId: string,
    track: number,
    trackName: string,
  ): Promise<boolean>;
  renameSoundTrack(this: void, timelineId: string, track: number, name: string): Promise<boolean>;
  setMute(
    this: void,
    timelineId: string,
    target: "video_track" | "sound",
    track: number,
    muted: boolean,
    trackName: string,
  ): Promise<boolean>;
  setVolume(
    this: void,
    timelineId: string,
    target: "video_track" | "sound",
    track: number,
    volumeDb: number,
    trackName: string,
  ): Promise<boolean>;
  setSubtitles(this: void, timelineId: string, subtitles: readonly SubtitleCue[]): Promise<boolean>;
  clearSubtitles(this: void, timelineId: string): Promise<boolean>;
  exportTimeline(
    this: void,
    timelineId: string,
    timelineName: string,
    burnSubtitles: boolean,
  ): Promise<boolean>;
  acceptStale(this: void, recordIds: readonly string[]): Promise<boolean>;
  uploadAndAdd(
    this: void,
    file: File,
    target: {
      readonly timelineId: string | null;
      readonly timelineName: string;
      readonly kind: "video" | "sound";
      readonly track: number;
      readonly trackName: string;
      readonly startSec: number;
    },
  ): Promise<string | null>;
  citeTimeline(this: void, timelineId: string, label: string): void;
  openAssetInGallery(this: void, assetId: string): void;
  openRightAssets(this: void): void;
  insertAssetFromGallery(
    this: void,
    timelines: readonly Timeline[],
    activeTimelineId: string | null,
    assetId: string,
    assetName: string,
    kind: "video" | "audio",
    trackCount: number,
    startSec: number,
  ): Promise<string | null>;
  reportWarning(this: void, message: string): void;
}

/** Injected service hooks & actions passed into `<TimelineView>`. */
export interface TimelineInjected {
  readonly actions: TimelineActions;
  readonly hooks: {
    readonly project: Observable<ProjectFeed>;
    readonly progress: Observable<ProgressMap>;
    readonly viewFields: Observable<ViewFields>;
  };
}
