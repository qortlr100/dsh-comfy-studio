/**
 * User-facing Korean strings for `@cs/review`. Agent-facing tool descriptions and summaries stay English in
 * `operations.ts`.
 *
 * @module @cs/review/strings
 */

/** Operation labels shown in cards and history views, keyed like `REVIEW_OPERATIONS`. */
export const OPERATION_LABELS = {
  submit: "검수 판정 기록",
  resolve: "반려 해결 표시",
  list: "검수 목록",
} as const;
