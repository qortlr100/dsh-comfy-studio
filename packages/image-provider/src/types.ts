/**
 * Constants and configuration types of the OpenAI-compatible image catalog provider (`@cs/image-provider`).
 *
 * @module @cs/image-provider/types
 */

/** Catalog provider name for this plugin. */
export const IMAGE_PROVIDER = "image-api";

/** Default catalog target ID for the configured external image server. */
export const IMAGE_TARGET = "default";

/** Maximum prompt length accepted per request, in code points. */
export const MAX_IMAGE_PROMPT_CHARS = 32_000;

/** Maximum character length of a model ID or label. */
export const MAX_IMAGE_MODEL_CHARS = 120;

/** Maximum images requested per call. */
export const MAX_IMAGE_COUNT = 4;

/** Maximum output files accepted per API JSON response. */
export const MAX_RESPONSE_ITEMS = 16;

/** Maximum reference images accepted in edit mode. */
export const MAX_EDIT_IMAGES = 16;

/** Minimum/maximum width or height pixel dimension accepted for `<W>x<H>` sizes. */
export const IMAGE_DIMENSION_BOUNDS: readonly [number, number] = [64, 8192];

/** Suggested/standard sizes exposed in catalog facts. */
export const STANDARD_IMAGE_SIZES = ["auto", "1024x1024", "1536x1024", "1024x1536"] as const;

/** Maximum bytes per downloaded/decoded output image (64 MiB). */
export const MAX_IMAGE_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Maximum bytes per uploaded source/mask image (50 MiB). */
export const MAX_IMAGE_INPUT_BYTES = 50 * 1024 * 1024;

/** Maximum UTF-8 bytes read from an API JSON answer (96 MiB to cover multi-image base64). */
export const JSON_ANSWER_LIMIT_BYTES = 96 * 1024 * 1024;

/** Maximum error response body bytes read before truncation. */
export const ERROR_BODY_LIMIT_BYTES = 64 * 1024;

/** Maximum characters of an error excerpt returned to callers. */
export const BODY_EXCERPT_CHARS = 200;

/** Default request timeout in milliseconds. */
export const DEFAULT_IMAGE_TIMEOUT_MS = 180_000;

/** Configured OpenAI-compatible `/v1/images/*` endpoint settings. */
export interface ImageEndpointConfig {
  /** Base HTTP(S) URL of the server (usually ending in `/v1`), without user-info, query or fragment. */
  baseURL: string;
  /** Default model identifier sent in `model`. */
  model: string;
  /** Optional credential reference name resolved from DSH's credential store or launch environment. */
  apiKeyEnv?: string | undefined;
  /** Optional comma-separated list of additional `id` or `id:label` models. */
  models?: string | undefined;
  /** Whether `/images/edits` (input images / optional mask) is supported; defaults to `true`. */
  supportsEdit?: boolean | undefined;
  /** Per-request timeout in milliseconds (defaults to {@link DEFAULT_IMAGE_TIMEOUT_MS}). */
  timeoutMs?: number | undefined;
}

/** `cs-image-provider` plugin configuration. */
export interface ImageProviderConfig {
  image?: ImageEndpointConfig | undefined;
}
