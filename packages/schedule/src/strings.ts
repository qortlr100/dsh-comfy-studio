/**
 * The screen strings of the schedule component, in Korean: the labels the views show for its operations. The text an
 * agent reads (tool descriptions, summaries) is English and stays with the operations.
 *
 * @module @cs/schedule/strings
 */

/** The label of each operation, by the key of `SCHED_OPERATIONS`. */
export const OPERATION_LABELS = {
  create: "예약 만들기",
  update: "예약 수정",
  delete: "예약 삭제",
  list: "예약 목록",
} as const;
