/**
 * Types of the `speech` catalog primitive: synthesizing spoken dialogue audio from text, voice, speed, output
 * format, and optional reference audio. Pure types and constants only (imports no host module, so browser bundles can
 * safely reference it via `@cs/catalog/types` or `@cs/catalog/speech`).
 *
 * @module @cs/catalog/speech
 */
import type { AssetId } from "@cs/project/types";

/** Output audio formats a `speech` request may name. */
export const SPEECH_FORMATS = ["wav", "mp3", "opus", "aac", "flac"] as const;

/** One supported output audio format. */
export type SpeechFormat = (typeof SPEECH_FORMATS)[number];

/** One voice a `speech` entry offers. */
export interface SpeechVoice {
  /** Voice identifier passed in requests. */
  id: string;
  /** Human-readable name for views and the agent. */
  label: string;
}

/** What a `speech` entry reports about itself (never holds secrets or URLs). */
export interface SpeechFacts {
  /** Display name for views and agent tools. */
  label: string;
  /** Model identifier configured on the server/provider. */
  model: string;
  /** Voices listed by the provider; empty when arbitrary server voice IDs are accepted. */
  voices: SpeechVoice[];
  /** Supported output audio formats, default first. */
  formats: SpeechFormat[];
  /** Format used when `request.format` is omitted. */
  defaultFormat: SpeechFormat;
  /** Supported `[min, max]` speaking speed multiplier, or null when speed cannot be set. */
  speedRange: readonly [number, number] | null;
  /** Whether `request.referenceAudio` is accepted by this provider. */
  supportsReferenceAudio: boolean;
}

/** A `speech` request before its reference audio input (if any) is resolved, checked by `validate()`. */
export interface SpeechDraft {
  text: string;
  voice: string;
  speed?: number | undefined;
  format?: SpeechFormat | undefined;
  hasReferenceAudio?: boolean | undefined;
}

/** A resolved `speech` synthesis request sent to `entry.run()`. */
export interface SpeechRequest {
  text: string;
  voice: string;
  speed?: number | undefined;
  format?: SpeechFormat | undefined;
  referenceAudio?: AssetId | undefined;
}

/**
 * One event of a `speech` run, in order: `queued`, zero or more `progress` / `output` events, then `done`.
 * Each `output` file's `path` lives directly inside `options.dir` and is complete when yielded.
 */
export type SpeechRunEvent =
  | { kind: "queued"; run: string }
  | { kind: "progress"; value: number | null; max: number | null }
  | { kind: "output"; name: string; mime: string; path: string }
  | { kind: "done" };

/** Entry-specific fields of a `speech` catalog entry (none today). */
export type SpeechLookups = object;
