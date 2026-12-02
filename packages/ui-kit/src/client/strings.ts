// Every user-facing string the kit's parts produce on their own: placeholders and accessible
// names. Korean, like every screen of ours. A caller replaces any of them through the part's
// props. Text a caller shows inside a part comes from that caller's own strings.ts.

export const strings = {
  // Forms: NumberField, TagInput
  numberField: {
    increase: "늘리기",
    decrease: "줄이기",
  },
  tagInput: {
    placeholder: "태그 추가",
    removeTag: (tag: string): string => `‘${tag}’ 태그 지우기`,
  },

  // Choice and action: Select, ConfirmDialog, CiteButton
  citeInChat: "채팅에 인용",
  select: {
    placeholder: "선택",
    searchPlaceholder: "검색",
    noMatches: "맞는 항목이 없습니다.",
  },
  confirm: {
    cancel: "취소",
    close: "닫기",
  },

  // Choice and action: MediaPickerDialog
  mediaPicker: {
    searchPlaceholder: "이름으로 찾기",
    searchLabel: "에셋 찾기",
    confirm: "고르기",
    count: (count: number): string => `${String(count)}개 선택`,
    noItems: "고를 수 있는 에셋이 없습니다.",
    noMatches: "맞는 에셋이 없습니다.",
  },

  // Display: Table, Tree, Spinner
  table: {
    empty: "표시할 항목이 없습니다.",
    sortAscending: "오름차순으로 정렬됨",
    sortDescending: "내림차순으로 정렬됨",
  },
  tree: {
    expand: "펼치기",
    collapse: "접기",
  },
  spinner: {
    loading: "불러오는 중",
  },

  // Formatting: formatRelativeTime
  format: {
    justNow: "방금",
    minutesAgo: (count: number): string => `${String(count)}분 전`,
    hoursAgo: (count: number): string => `${String(count)}시간 전`,
    yesterday: "어제",
    daysAgo: (count: number): string => `${String(count)}일 전`,
  },
} as const;
