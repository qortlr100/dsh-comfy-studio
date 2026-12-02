/**
 * Types of the `image` catalog primitive: external image generation and image editing from text prompts,
 * model/size/quality/background/format options, and optional input/mask images. Pure types and constants only
 * (imports no host module, so browser bundles can safely reference it via `@cs/catalog/types` or `@cs/catalog/image`).
 *
 * @module @cs/catalog/image
 */
import type { AssetId } from "@cs/project/types";

/** Output image formats an `image` request may name. */
export const IMAGE_FORMATS = ["png", "jpeg", "webp"] as const;

/** One supported output image format. */
export type ImageFormat = (typeof IMAGE_FORMATS)[number];

/** Image quality tiers supported by OpenAI-compatible `/v1/images/*` endpoints. */
export const IMAGE_QUALITIES = ["auto", "low", "medium", "high", "standard", "hd"] as const;

/** One supported image quality option. */
export type ImageQuality = (typeof IMAGE_QUALITIES)[number];

/** Image background modes supported by `/v1/images/*`. */
export const IMAGE_BACKGROUNDS = ["auto", "opaque", "transparent"] as const;

/** One supported image background mode. */
export type ImageBackground = (typeof IMAGE_BACKGROUNDS)[number];

/** One model an `image` catalog entry offers. */
export interface ImageModel {
  /** Model identifier passed in requests. */
  id: string;
  /** Human-readable name for views and the agent. */
  label: string;
}

/** What an `image` entry reports about itself (never holds secrets or URLs). */
export interface ImageFacts {
  /** Display name for views and agent tools. */
  label: string;
  /** Default model used when `request.model` is omitted. */
  defaultModel: string;
  /** Models selectable on this target. */
  models: ImageModel[];
  /** Suggested or supported sizes (such as `"auto"`, `"1024x1024"`, `"1536x1024"`). */
  sizes: string[];
  /** Supported quality values. */
  qualities: ImageQuality[];
  /** Supported background modes. */
  backgrounds: ImageBackground[];
  /** Supported output image formats. */
  formats: ImageFormat[];
  /** Default output format used when `request.outputFormat` is omitted. */
  defaultFormat: ImageFormat;
  /** Maximum images generated per request. */
  maxCount: number;
  /** Whether `/images/edits` (input images / optional mask) is supported. */
  supportsEdit: boolean;
  /** Maximum number of source images accepted in edit mode. */
  maxInputImages: number;
}

/** An `image` request before input/mask assets are resolved, checked by `validate()`. */
export interface ImageDraft {
  prompt: string;
  model?: string | undefined;
  size?: string | undefined;
  quality?: ImageQuality | undefined;
  background?: ImageBackground | undefined;
  outputFormat?: ImageFormat | undefined;
  count?: number | undefined;
  inputImageCount?: number | undefined;
  hasMask?: boolean | undefined;
}

/** A resolved `image` generation or edit request sent to `entry.run()`. */
export interface ImageRequest {
  prompt: string;
  model?: string | undefined;
  size?: string | undefined;
  quality?: ImageQuality | undefined;
  background?: ImageBackground | undefined;
  outputFormat?: ImageFormat | undefined;
  count?: number | undefined;
  images?: AssetId[] | undefined;
  mask?: AssetId | undefined;
}

/**
 * One event of an `image` run, in order: `queued`, zero or more `progress` / `output` events, then `done`.
 * Each `output` file's `path` lives directly inside `options.dir` and is complete when yielded.
 */
export type ImageRunEvent =
  | { kind: "queued"; run: string }
  | { kind: "progress"; value: number | null; max: number | null }
  | { kind: "output"; name: string; mime: string; path: string; revisedPrompt?: string | undefined }
  | { kind: "done" };

/** Entry-specific fields of an `image` catalog entry (none today). */
export type ImageLookups = object;
