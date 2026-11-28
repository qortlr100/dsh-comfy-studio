/**
 * The screen strings of the document component, in Korean: the labels the views show for its operations. The text an
 * agent reads (tool descriptions, summaries) is English and stays with the operations.
 *
 * @module @cs/document/strings
 */

/** The label of each operation, by the key of `DOC_OPERATIONS`. */
export const OPERATION_LABELS = {
  create: "문서 만들기",
  update: "문서 수정",
  addLink: "링크 추가",
  delete: "문서 삭제",
  restore: "이전 버전으로 되돌리기",
  import: "문서 파일 가져오기",
  list: "문서 목록",
  read: "문서 읽기",
} as const;
