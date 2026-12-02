/**
 * Constants and configuration types of the OpenAI-compatible TTS catalog provider (`@cs/tts-provider`).
 *
 * @module @cs/tts-provider/types
 */

/** Catalog provider name for this plugin. */
export const TTS_PROVIDER = "tts";

/** Default catalog target ID for the configured TTS server. */
export const TTS_TARGET = "default";

/** Maximum text length accepted per OpenAI-compatible `/v1/audio/speech` call, in code points. */
export const MAX_TTS_TEXT_CHARS = 4096;

/** Maximum character length of a voice ID or label. */
export const MAX_TTS_VOICE_CHARS = 120;

/** Maximum character length of the configured model name. */
export const MAX_TTS_MODEL_CHARS = 200;

/** Supported speed multiplier bounds `[min, max]`. */
export const TTS_SPEED_RANGE: readonly [number, number] = [0.25, 4];

/** Maximum audio payload accepted from a TTS server (64 MiB). */
export const MAX_SPEECH_BYTES = 64 * 1024 * 1024;

/** Maximum error response body bytes read before truncation. */
export const ERROR_BODY_LIMIT_BYTES = 64 * 1024;

/** Maximum characters of an error excerpt returned to callers. */
export const BODY_EXCERPT_CHARS = 200;

/** Default request timeout in milliseconds. */
export const DEFAULT_TTS_TIMEOUT_MS = 120_000;

/** Configured OpenAI-compatible TTS server settings. */
export interface TtsEndpointConfig {
  /** Base HTTP(S) URL of the server (usually ending in `/v1`), without user-info, query or fragment. */
  baseURL: string;
  /** Model name sent in `model`. */
  model: string;
  /** Optional credential reference name resolved from DSH's credential store or launch environment. */
  apiKeyEnv?: string | undefined;
  /** Optional comma-separated list of `id` or `id:label` voices. */
  voices?: string | undefined;
  /** Per-request timeout in milliseconds (defaults to {@link DEFAULT_TTS_TIMEOUT_MS}). */
  timeoutMs?: number | undefined;
}

/** `cs-tts-provider` plugin configuration. */
export interface TtsConfig {
  tts?: TtsEndpointConfig | undefined;
}
