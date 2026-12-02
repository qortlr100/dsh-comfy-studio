/**
 * Client-safe types and constants of the external image generation feature component (`@cs/image`).
 * Imports no host modules so browser bundles may safely import `@cs/image/types`.
 *
 * @module @cs/image/types
 */
import type { ImageBackground, ImageFormat, ImageModel, ImageQuality } from "@cs/catalog/types";
import type { RecordId } from "@cs/project/types";

/** The component key, operation prefix, and state slice key. */
export const IMAGE_COMPONENT = "image";

/** Operation names of `@cs/image`. */
export const IMAGE_OPERATIONS = {
  settings: "image.settings",
  targets: "image.targets",
  generate: "image.generate",
} as const;

/** Input limits enforced before writing records. */
export const IMAGE_LIMITS = {
  promptChars: 32_000,
  modelChars: 120,
  sizeChars: 24,
  labelChars: 100,
  lineageRefs: 20,
  maxCount: 4,
  maxInputImages: 16,
  summaryItems: 5,
} as const;

/** Project state slice for `@cs/image`. */
export interface ImageSlice {
  settings: {
    /** Whether agent calls to `image.generate` run immediately (`true`) or propose first (`false`). */
    agent_run: boolean;
  };
}

declare module "@cs/project/types" {
  interface ComponentStates {
    /** Absent while `@cs/image` is not loaded. */
    image?: ImageSlice;
  }
}

/** Key identifying one registered `image` catalog entry. */
export interface ImageTarget {
  provider: string;
  target: string;
}

/** One entry returned by `image.targets`. */
export interface ImageTargetEntry {
  provider: string;
  target: string;
  label: string | null;
  default_model: string | null;
  models: ImageModel[];
  sizes: string[];
  qualities: ImageQuality[];
  backgrounds: ImageBackground[];
  formats: ImageFormat[];
  default_format: ImageFormat | null;
  max_count: number | null;
  supports_edit: boolean;
  max_input_images: number | null;
  description: string;
  problem: string | null;
}

/** Report returned by `image.targets`. */
export interface ImageTargetsReport {
  targets: ImageTargetEntry[];
}

/** Params accepted by `image.generate`. */
export interface ImageGenerateParams {
  prompt: string;
  model?: string | undefined;
  size?: string | undefined;
  quality?: ImageQuality | undefined;
  background?: ImageBackground | undefined;
  output_format?: ImageFormat | undefined;
  count?: number | undefined;
  label?: string | undefined;
  target?: ImageTarget | undefined;
  characters?: string[] | undefined;
  locations?: string[] | undefined;
  styles?: string[] | undefined;
  source_docs?: string[] | undefined;
  retake_of?: RecordId | undefined;
  replace?: boolean | undefined;
}

/** Report written onto a finished `image.generate` record. */
export interface ImageGenerateReport {
  target: ImageTarget;
  model: string | null;
  format: ImageFormat;
  size?: string | undefined;
  quality?: ImageQuality | undefined;
  background?: ImageBackground | undefined;
  count: number;
  label?: string | undefined;
  revised_prompts?: string[] | undefined;
  output_names: string[];
}
