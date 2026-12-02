/**
 * The screen strings of the character component, in Korean: the labels the views show for its operations, the labels
 * of the profile fields, and the labels of the reference roles a project starts with. The text an agent reads (tool
 * descriptions, summaries) is English and stays with the operations.
 *
 * @module @cs/character/strings
 */

/** The label of each operation, by the key of `CHAR_OPERATIONS`. */
export const OPERATION_LABELS = {
  create: "캐릭터 만들기",
  update: "캐릭터 프로필 수정",
  delete: "캐릭터 삭제",
  addReferences: "레퍼런스 추가",
  removeReference: "레퍼런스에서 빼기",
  setReference: "레퍼런스 수정",
  setRoles: "레퍼런스 역할 수정",
  copy: "다른 프로젝트에서 복사",
  importShared: "공용 캐릭터 가져오기",
  syncShared: "공용 캐릭터 동기화",
  list: "캐릭터 목록",
  get: "캐릭터 보기",
} as const;

/** The label of each profile field, by its key in a character. */
export const FIELD_LABELS = {
  name: "이름",
  summary: "한 줄 소개",
  appearance: "외형",
  personality: "성격",
  background: "배경",
  speech_style: "말투",
  voice_hint: "음성 힌트",
  restrictions: "금지 사항",
  prompt_tags: "프롬프트 태그",
  negative_tags: "네거티브 태그",
  notes: "메모",
  portrait: "대표 이미지",
} as const;

/** The reference roles a project starts with, in order: the key and its label. */
export const DEFAULT_ROLES = [
  { key: "closeup", label: "클로즈업" },
  { key: "bust", label: "버스트샷" },
  { key: "full", label: "전신" },
  { key: "sheet", label: "캐릭터 시트" },
  { key: "outfit", label: "의상" },
  { key: "expression", label: "표정" },
] as const;
