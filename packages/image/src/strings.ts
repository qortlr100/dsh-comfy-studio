/**
 * User-facing Korean strings for `@cs/image`. Agent-facing tool descriptions and summaries stay English in
 * `operations.ts`.
 *
 * @module @cs/image/strings
 */

/** Operation labels shown in cards and history views, keyed like `IMAGE_OPERATIONS`. */
export const OPERATION_LABELS = {
  settings: "외부 이미지 실행 설정",
  targets: "외부 이미지 서버 조회",
  generate: "외부 이미지 생성",
} as const;
