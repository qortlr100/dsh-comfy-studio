/**
 * User-facing Korean strings for `@cs/speech`. Agent-facing tool descriptions and summaries stay English in `operations.ts`.
 *
 * @module @cs/speech/strings
 */

/** Operation labels shown in cards and history views, keyed like `SPEECH_OPERATIONS`. */
export const OPERATION_LABELS = {
  settings: "음성 합성 설정",
  voices: "음성 보이스 목록",
  synthesize: "대사 음성 합성",
} as const;
