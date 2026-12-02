/**
 * The screen strings of the style component, in Korean: the labels the views show for its operations, the labels of the
 * profile fields, and the labels of the reference roles a project starts with. The text an agent reads (tool
 * descriptions, summaries) is English and stays with the operations.
 *
 * @module @cs/style/strings
 */

/** The label of each operation, by the key of `STYLE_OPERATIONS`. */
export const OPERATION_LABELS = {
  create: "화풍 만들기",
  update: "화풍 프로필 수정",
  delete: "화풍 삭제",
  addReferences: "레퍼런스 추가",
  removeReference: "레퍼런스에서 빼기",
  setReference: "레퍼런스 수정",
  setRoles: "레퍼런스 역할 수정",
  copy: "다른 프로젝트에서 복사",
  importShared: "공용 화풍 가져오기",
  syncShared: "공용 화풍 동기화",
  list: "화풍 목록",
  get: "화풍 보기",
} as const;

/** The label of each profile field, by its key in a style. */
export const FIELD_LABELS = {
  name: "이름",
  summary: "한 줄 소개",
  visual_style: "시각 스타일",
  color_palette: "색채 팔레트",
  camera_lens: "카메라·렌즈",
  texture_grain: "질감·그레인",
  lighting_mood: "조명·무드",
  restrictions: "금지 사항",
  prompt_tags: "프롬프트 태그",
  negative_tags: "네거티브 태그",
  notes: "메모",
  portrait: "대표 이미지",
} as const;

/** The reference roles a project starts with, in order: the key and its label. */
export const DEFAULT_ROLES = [
  { key: "look", label: "전체 룩" },
  { key: "palette", label: "색감" },
  { key: "lighting", label: "조명" },
  { key: "texture", label: "질감·그레인" },
] as const;
