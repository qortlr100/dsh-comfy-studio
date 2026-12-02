/**
 * Client-safe types and constants of the speech synthesis feature component (`@cs/speech`).
 * Imports no host modules so browser bundles may safely import `@cs/speech/types`.
 *
 * @module @cs/speech/types
 */
import type { SpeechFormat, SpeechVoice } from "@cs/catalog/types";
import type { RecordId } from "@cs/project/types";

/** The component key, operation prefix, and state slice key. */
export const SPEECH_COMPONENT = "speech";

/** Operation names of `@cs/speech`. */
export const SPEECH_OPERATIONS = {
  settings: "speech.settings",
  voices: "speech.voices",
  synthesize: "speech.synthesize",
} as const;

/** Input limits enforced before writing records. */
export const SPEECH_LIMITS = {
  textChars: 4096,
  voiceChars: 120,
  labelChars: 100,
  lineageRefs: 20,
  summaryItems: 5,
} as const;

/** Project state slice for `@cs/speech`. */
export interface SpeechSlice {
  settings: {
    /** Whether agent calls to `speech.synthesize` run immediately (`true`) or propose first (`false`). */
    agent_run: boolean;
  };
}

declare module "@cs/project/types" {
  interface ComponentStates {
    /** Absent while `@cs/speech` is not loaded. */
    speech?: SpeechSlice;
  }
}

/** Key identifying one registered `speech` catalog entry. */
export interface SpeechTarget {
  provider: string;
  target: string;
}

/** One entry returned by `speech.voices`. */
export interface SpeechTargetEntry {
  provider: string;
  target: string;
  label: string | null;
  model: string | null;
  voices: SpeechVoice[];
  formats: SpeechFormat[];
  default_format: SpeechFormat | null;
  speed_range: readonly [number, number] | null;
  supports_reference_audio: boolean;
  description: string;
  problem: string | null;
}

/** Report returned by `speech.voices`. */
export interface SpeechVoicesReport {
  targets: SpeechTargetEntry[];
}

/** Params accepted by `speech.synthesize`. */
export interface SpeechSynthesizeParams {
  text: string;
  voice: string;
  speed?: number | undefined;
  format?: SpeechFormat | undefined;
  label?: string | undefined;
  target?: SpeechTarget | undefined;
  characters?: string[] | undefined;
  source_docs?: string[] | undefined;
  retake_of?: RecordId | undefined;
  replace?: boolean | undefined;
}

/** Report written onto a finished `speech.synthesize` record. */
export interface SpeechSynthesizeReport {
  target: SpeechTarget;
  voice: string;
  format: SpeechFormat;
  speed?: number | undefined;
  label?: string | undefined;
  output_names: string[];
}
