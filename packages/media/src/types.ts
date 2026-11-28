/**
 * The contract of the media inspection component: its key, its operations, its limits, its configuration, and what
 * its operations need from the host. Stage plan: `docs/PLAN_2-6.md`.
 *
 * @module @cs/media/types
 */
import type { FfmpegRequest, FfmpegResult } from "@cs/ffmpeg";
import type { AssetFacts, AssetId, ProjectId } from "@cs/project/types";

/** The component key: tools are `cs_media_<operation>`. */
export const MEDIA_COMPONENT = "media";

/** The operations, all read-only. */
export const MEDIA_OPERATIONS = {
  inspect: "media.inspect",
  view: "media.view",
  transcribe: "media.transcribe",
} as const;

/** The input role every operation takes: the asset to look at. */
export const MEDIA_SOURCE_ROLE = "source";

/** The limits of the component. Times are milliseconds unless the name says seconds. */
export const MEDIA_LIMITS = {
  /** The most seconds of a file that analysis, an audio picture or a transcription covers. */
  spanSec: 900,
  probeMs: 30_000,
  analysisMs: 180_000,
  frameMs: 30_000,
  audioPictureMs: 120_000,
  transcribeMs: 600_000,
  /** The most frames of one `media.view` call; a `full` call shows at most `fullFrames`. */
  frames: 12,
  fullFrames: 4,
  /** The frames of a call that names neither times nor a count. */
  defaultFrames: 6,
  /** The long edge of a preview picture and of a `full` one, in pixels. */
  previewEdge: 512,
  fullEdge: 2000,
  /** The most silent, black or frozen spans, and the most scene cuts, an inspection lists. */
  spans: 12,
  cuts: 20,
  /** The most characters of a transcript in a result, and of the hint a caller may give. */
  transcriptChars: 20_000,
  promptChars: 500,
  /** The most characters of one text chunk of a PNG that an inspection quotes. */
  pngTextChars: 2000,
} as const;

/** Where transcription requests go: an OpenAI-compatible server. */
export interface TranscriptionConfig {
  /** The server's base address, ending in `/v1` for most servers; requests go to `<baseURL>/audio/transcriptions`. */
  baseURL: string;
  /** The model name the server expects. */
  model: string;
  /** The credential reference (an environment-variable-shaped name) of the API key; absent for a keyless server. */
  apiKeyEnv?: string;
}

/** `csMedia` plugin configuration. */
export interface Config {
  /** Absent: the component has no transcription and registers no `media.transcribe`. */
  transcription?: TranscriptionConfig;
}

/** The part of `csFfmpeg` the operations use; undefined while that service is not mounted. */
export interface MediaFfmpeg {
  available(): Promise<boolean>;
  run(request: FfmpegRequest): Promise<FfmpegResult>;
}

/** What the operations need from the host. */
export interface MediaDeps {
  /** The ffmpeg service, read at call time. */
  ffmpeg(): MediaFfmpeg | undefined;
  /**
   * What the asset store knows about an asset; with `project`, about that project's own copy when it has one (the
   * same bytes can lie in several projects under different names). Throws for an unknown asset.
   */
  facts(asset: AssetId, project?: ProjectId): AssetFacts;
  /**
   * The asset's file on this machine, or null when the store keeps no local file of it. With `project`, only the
   * copy in that project's folder counts.
   */
  path(asset: AssetId, project?: ProjectId): string | null;
  /** The asset's bytes, for a store without a local file. */
  read(asset: AssetId): Uint8Array;
  /**
   * Whether a project's own folder holds the asset. The asset store answers for every project's assets, so an
   * operation asks this before it shows an asset to a project's agent.
   */
  owns(asset: AssetId, project: ProjectId): boolean;
}

/** What `media.transcribe` needs besides {@link MediaDeps}. */
export interface TranscribeDeps extends MediaDeps {
  transcription: TranscriptionConfig;
  /**
   * Resolve the configured credential reference to the secret, at request time. Undefined when no reference is
   * configured; throws when a reference is configured and names nothing.
   */
  apiKey(): Promise<string | undefined>;
  /** The HTTP client; the global `fetch` outside tests. */
  fetch: typeof fetch;
}
