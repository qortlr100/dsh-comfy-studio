/**
 * The screen strings of the Blender component, in Korean: the labels the views show for its operations. The text an
 * agent reads (tool descriptions, summaries) is English and stays with the operations.
 *
 * @module @cs/blender/strings
 */

/** The label of each operation, by the key of `BLENDER_OPERATIONS`. */
export const OPERATION_LABELS = {
  render: "Blender 렌더",
  settings: "Blender 렌더 설정",
  status: "Blender 작업 서버 상태",
} as const;
