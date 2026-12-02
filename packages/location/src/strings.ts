/**
 * The screen strings of the location component, in Korean: the labels the views show for its operations, the labels
 * of the profile fields, and the labels of the reference roles a project starts with. The text an agent reads (tool
 * descriptions, summaries) is English and stays with the operations.
 *
 * @module @cs/location/strings
 */

/** The label of each operation, by the key of `LOC_OPERATIONS`. */
export const OPERATION_LABELS = {
  create: "장소 만들기",
  update: "장소 프로필 수정",
  delete: "장소 삭제",
  addReferences: "레퍼런스 추가",
  removeReference: "레퍼런스에서 빼기",
  setReference: "레퍼런스 수정",
  setRoles: "레퍼런스 역할 수정",
  copy: "다른 프로젝트에서 복사",
  importShared: "공용 장소 가져오기",
  syncShared: "공용 장소 동기화",
  list: "장소 목록",
  get: "장소 보기",
} as const;

/** The label of each profile field, by its key in a location. */
export const FIELD_LABELS = {
  name: "이름",
  summary: "한 줄 소개",
  space: "공간",
  era_time: "시대·시간대",
  lighting: "조명",
  props: "소품",
  atmosphere: "분위기",
  restrictions: "금지 사항",
  prompt_tags: "프롬프트 태그",
  negative_tags: "네거티브 태그",
  notes: "메모",
  portrait: "대표 이미지",
} as const;

/** The reference roles a project starts with, in order: the key and its label. */
export const DEFAULT_ROLES = [
  { key: "wide", label: "전경·와이드" },
  { key: "interior", label: "내부" },
  { key: "detail", label: "디테일" },
  { key: "time-variant", label: "시간대 변형" },
] as const;
