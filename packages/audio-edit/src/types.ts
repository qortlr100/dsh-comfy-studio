/**
 * The contract of the audio editing feature component: keys, limits, configuration, report shapes,
 * and host dependencies. Stage plan: `docs/PLAN_6-0.md`.
 *
 * @module @cs/audio-edit/types
 */
import type CsFfmpeg from "@cs/ffmpeg";
import type { AssetFacts, AssetId, ProjectId } from "@cs/project/types";

/** The component key: tools are `cs_audioedit_<operation>`. */
export const AUDIOEDIT_COMPONENT = "audioedit";

/** The two operations owned by `@cs/audio-edit`. */
export const AUDIOEDIT_OPERATIONS = {
  split: "audioedit.split",
  speed: "audioedit.speed",
} as const;

/** Numeric bounds for parameters. */
export const AUDIOEDIT_LIMITS = {
  minPieces: 2,
  maxPieces: 100,
  minSpeed: 0.5,
  maxSpeed: 100,
} as const;

/** Default pause detection thresholds for `@cs/audio-edit`. */
export const AUDIOEDIT_DEFAULTS = {
  pauseDb: -35,
  minPauseSec: 0.3,
} as const;

/** `csAudioEdit` plugin configuration. */
export interface Config {
  /** Level in dB below which `audioedit.split` hears a pause. */
  pauseDb?: number;
  /** Shortest pause in seconds that `audioedit.split` can cut at. */
  minPauseSec?: number;
}

/** Resolved pause detection thresholds after defaults. */
export interface AudioEditSettings {
  pauseDb: number;
  minPauseSec: number;
}

/** One piece reported by `audioedit.split`, in seconds of its decoded source. */
export interface AudioSplitPiece {
  start_sec: number;
  end_sec: number;
  duration_sec: number;
}

/** Report stored on a done `audioedit.split` record. */
export interface AudioSplitReport {
  pieces: AudioSplitPiece[];
}

/** Report stored on a done `audioedit.speed` record. */
export interface AudioSpeedReport {
  speed: number;
  duration_sec: number;
}

/** Subset of `CsFfmpeg` needed by `@cs/audio-edit`. */
export type AudioEditFfmpeg = Pick<CsFfmpeg, "available" | "probe" | "run">;

/** Dependencies passed from `CsAudioEdit` to its operations. */
export interface AudioEditDeps {
  ffmpeg: () => AudioEditFfmpeg | undefined;
  hasAsset: (asset: AssetId) => boolean;
  facts: (asset: AssetId, project: ProjectId) => AssetFacts;
  path: (asset: AssetId, project?: ProjectId) => string | null;
  read: (asset: AssetId) => Uint8Array;
  config: () => AudioEditSettings;
}
