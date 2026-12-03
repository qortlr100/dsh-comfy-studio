// Every user-facing string of this view. Korean, like every screen of ours. The words that name
// the kind (character, location, style) are in `kinds`; the rest is shared by the three sub-tabs.

/** What one kind of reference says where the shared strings need its own words. */
export interface KindStrings {
  /** The sub-tab's label. */
  readonly tab: string;
  readonly list: {
    readonly label: string;
    readonly searchLabel: string;
    readonly create: string;
  };
  readonly states: {
    readonly emptyTitle: string;
    readonly emptyDescription: string;
    readonly pickTitle: string;
    readonly pickDescription: string;
    readonly noMatchTitle: string;
  };
  readonly detail: {
    readonly backLabel: string;
    readonly proposalNote: string;
    readonly conflictTitle: string;
    readonly copiedFrom: string;
  };
  /** The label of each text field of the profile, by its key. */
  readonly fields: Readonly<Record<string, string>>;
  readonly errorNameTaken: string;
  readonly createTitle: string;
  readonly copy: {
    readonly item: string;
    readonly itemPlaceholder: string;
    readonly noItems: string;
    readonly failedItems: string;
  };
  readonly deleteDialog: {
    readonly title: string;
    readonly description: (name: string) => string;
  };
  readonly intents: {
    readonly create: (name: string) => string;
    readonly update: (name: string) => string;
    readonly delete: (name: string) => string;
    readonly copy: string;
  };
}

const character: KindStrings = {
  tab: "캐릭터",
  list: {
    label: "캐릭터 목록",
    searchLabel: "캐릭터 찾기",
    create: "새 캐릭터",
  },
  states: {
    emptyTitle: "아직 캐릭터가 없습니다",
    emptyDescription: "캐릭터를 만들거나 다른 프로젝트에서 복사해 오세요.",
    pickTitle: "캐릭터를 고르세요",
    pickDescription: "왼쪽 목록에서 캐릭터를 고르면 프로필과 레퍼런스 이미지가 보입니다.",
    noMatchTitle: "맞는 캐릭터가 없습니다",
  },
  detail: {
    backLabel: "캐릭터 목록으로 돌아가기",
    proposalNote:
      "에이전트가 이 캐릭터의 프로필을 바꾸자고 제안했습니다. 채팅의 카드에서 승인하거나 거절합니다.",
    conflictTitle: "다른 곳에서 이 캐릭터가 바뀌었습니다",
    copiedFrom: "다른 프로젝트에서 복사한 캐릭터",
  },
  fields: {
    summary: "한 줄 소개",
    appearance: "외형",
    personality: "성격",
    background: "배경",
    speech_style: "말투",
    voice_hint: "음성 힌트",
    restrictions: "금지 사항",
    notes: "메모",
  },
  errorNameTaken: "같은 이름의 캐릭터가 이미 있습니다.",
  createTitle: "새 캐릭터",
  copy: {
    item: "캐릭터",
    itemPlaceholder: "캐릭터 고르기",
    noItems: "그 프로젝트에는 캐릭터가 없습니다.",
    failedItems: "그 프로젝트의 캐릭터를 읽지 못했습니다.",
  },
  deleteDialog: {
    title: "캐릭터를 삭제할까요?",
    description: (name) =>
      `‘${name}’ 캐릭터와 레퍼런스 목록이 지워집니다. 이미지는 에셋에 남고, 실행 취소로 되돌릴 수 있습니다.`,
  },
  intents: {
    create: (name) => `캐릭터 만들기: ${name}`,
    update: (name) => `캐릭터 고치기: ${name}`,
    delete: (name) => `캐릭터 삭제: ${name}`,
    copy: "다른 프로젝트에서 캐릭터 복사",
  },
};

const location: KindStrings = {
  tab: "장소",
  list: {
    label: "장소 목록",
    searchLabel: "장소 찾기",
    create: "새 장소",
  },
  states: {
    emptyTitle: "아직 장소가 없습니다",
    emptyDescription: "장소를 만들거나 다른 프로젝트에서 복사해 오세요.",
    pickTitle: "장소를 고르세요",
    pickDescription: "왼쪽 목록에서 장소를 고르면 프로필과 레퍼런스 이미지가 보입니다.",
    noMatchTitle: "맞는 장소가 없습니다",
  },
  detail: {
    backLabel: "장소 목록으로 돌아가기",
    proposalNote:
      "에이전트가 이 장소의 프로필을 바꾸자고 제안했습니다. 채팅의 카드에서 승인하거나 거절합니다.",
    conflictTitle: "다른 곳에서 이 장소가 바뀌었습니다",
    copiedFrom: "다른 프로젝트에서 복사한 장소",
  },
  fields: {
    summary: "한 줄 소개",
    space: "공간",
    era_time: "시대·시간대",
    lighting: "조명",
    props: "소품",
    atmosphere: "분위기",
    restrictions: "금지 사항",
    notes: "메모",
  },
  errorNameTaken: "같은 이름의 장소가 이미 있습니다.",
  createTitle: "새 장소",
  copy: {
    item: "장소",
    itemPlaceholder: "장소 고르기",
    noItems: "그 프로젝트에는 장소가 없습니다.",
    failedItems: "그 프로젝트의 장소를 읽지 못했습니다.",
  },
  deleteDialog: {
    title: "장소를 삭제할까요?",
    description: (name) =>
      `‘${name}’ 장소와 레퍼런스 목록이 지워집니다. 이미지는 에셋에 남고, 실행 취소로 되돌릴 수 있습니다.`,
  },
  intents: {
    create: (name) => `장소 만들기: ${name}`,
    update: (name) => `장소 고치기: ${name}`,
    delete: (name) => `장소 삭제: ${name}`,
    copy: "다른 프로젝트에서 장소 복사",
  },
};

const style: KindStrings = {
  tab: "화풍",
  list: {
    label: "화풍 목록",
    searchLabel: "화풍 찾기",
    create: "새 화풍",
  },
  states: {
    emptyTitle: "아직 화풍이 없습니다",
    emptyDescription: "화풍을 만들거나 다른 프로젝트에서 복사해 오세요.",
    pickTitle: "화풍을 고르세요",
    pickDescription: "왼쪽 목록에서 화풍을 고르면 프로필과 레퍼런스 이미지가 보입니다.",
    noMatchTitle: "맞는 화풍이 없습니다",
  },
  detail: {
    backLabel: "화풍 목록으로 돌아가기",
    proposalNote:
      "에이전트가 이 화풍의 프로필을 바꾸자고 제안했습니다. 채팅의 카드에서 승인하거나 거절합니다.",
    conflictTitle: "다른 곳에서 이 화풍이 바뀌었습니다",
    copiedFrom: "다른 프로젝트에서 복사한 화풍",
  },
  fields: {
    summary: "한 줄 소개",
    visual_style: "시각 스타일",
    color_palette: "색채 팔레트",
    camera_lens: "카메라·렌즈",
    texture_grain: "질감·그레인",
    lighting_mood: "조명·무드",
    restrictions: "금지 사항",
    notes: "메모",
  },
  errorNameTaken: "같은 이름의 화풍이 이미 있습니다.",
  createTitle: "새 화풍",
  copy: {
    item: "화풍",
    itemPlaceholder: "화풍 고르기",
    noItems: "그 프로젝트에는 화풍이 없습니다.",
    failedItems: "그 프로젝트의 화풍을 읽지 못했습니다.",
  },
  deleteDialog: {
    title: "화풍을 삭제할까요?",
    description: (name) =>
      `‘${name}’ 화풍과 레퍼런스 목록이 지워집니다. 이미지는 에셋에 남고, 실행 취소로 되돌릴 수 있습니다.`,
  },
  intents: {
    create: (name) => `화풍 만들기: ${name}`,
    update: (name) => `화풍 고치기: ${name}`,
    delete: (name) => `화풍 삭제: ${name}`,
    copy: "다른 프로젝트에서 화풍 복사",
  },
};

export const strings = {
  viewLabel: "레퍼런스",

  kinds: { character, location, style },

  tabs: {
    label: "레퍼런스 종류",
  },

  states: {
    loading: "불러오는 중",
    failedTitle: "레퍼런스를 불러오지 못했습니다",
    noMatchDescription: "다른 낱말로 찾아 보세요.",
  },

  list: {
    searchPlaceholder: "이름, 소개, 태그로 찾기",
    copy: "다른 프로젝트에서 복사",
    library: "공용 라이브러리",
    noSummary: "소개 없음",
    proposal: "대기 중인 제안",
  },

  detail: {
    back: "목록으로",
    delete: "삭제",
    save: "저장",
    revert: "되돌리기",
    saved: "저장했습니다",
    conflictDescription:
      "고치던 내용은 그대로 두었습니다. 저장하면 고친 칸만 덮어쓰고, 다시 불러오면 고치던 내용을 버립니다.",
    conflictReload: "다시 불러오기",
    conflictKeep: "내 내용 유지",
  },

  profile: {
    title: "프로필",
    name: "이름",
    prompt_tags: "프롬프트 태그",
    negative_tags: "네거티브 태그",
    tagPlaceholder: "태그 추가",
    count: (used: number, max: number): string => `${String(used)} / ${String(max)}`,
    errorNameEmpty: "이름을 적어 주세요.",
    errorTooLong: (max: number): string => `${String(max)}자를 넘을 수 없습니다.`,
    errorOneLine: "한 줄로 적어 주세요.",
    errorTagTooLong: (max: number): string => `태그는 한 개에 ${String(max)}자까지입니다.`,
    errorTooManyTags: (max: number): string => `태그는 ${String(max)}개까지입니다.`,
  },

  portrait: {
    title: "대표 이미지",
    none: "대표 이미지가 없습니다.",
    change: "바꾸기",
    set: "고르기",
    clear: "지우기",
    pickTitle: "대표 이미지 고르기",
  },

  references: {
    title: "레퍼런스 이미지",
    empty: "레퍼런스 이미지가 없습니다.",
    add: "추가",
    editRoles: "역할 고치기",
    remove: "빼기",
    removeLabel: (name: string): string => `${name} 레퍼런스에서 빼기`,
    note: "메모",
    noteLabel: (name: string): string => `${name}의 메모`,
    notePlaceholder: "메모",
    role: "역할",
    roleLabel: (name: string): string => `${name}의 역할`,
    unknownRole: "(없는 역할)",
    pickTitle: "레퍼런스 이미지 고르기",
    pickConfirm: "다음",
    missing: "파일을 찾을 수 없음",
  },

  addDialog: {
    title: "레퍼런스 이미지 추가",
    selected: (count: number): string => `${String(count)}개 이미지를 추가합니다.`,
    role: "역할",
    roleNew: "새 역할",
    roleNewPlaceholder: "새 역할의 이름",
    roleNewHint: "목록에 없는 역할은 새로 만듭니다.",
    note: "메모",
    noteHint: "고른 이미지 모두에 붙는 한 줄 메모입니다. 비워도 됩니다.",
    submit: "추가",
    cancel: "취소",
    close: "닫기",
    errorRole: "역할을 고르거나 새 이름을 적어 주세요.",
    errorRoleLong: (max: number): string => `역할 이름은 ${String(max)}자까지입니다.`,
    errorNoteLong: (max: number): string => `메모는 ${String(max)}자까지입니다.`,
  },

  rolesDialog: {
    title: "역할 고치기",
    description: "역할은 레퍼런스 이미지를 묶는 이름입니다. 위에서부터 이 순서로 보입니다.",
    label: (index: number): string => `${String(index + 1)}번째 역할 이름`,
    up: "위로",
    down: "아래로",
    remove: "빼기",
    add: "역할 추가",
    submit: "저장",
    cancel: "취소",
    close: "닫기",
    errorEmpty: "이름을 적어 주세요.",
    errorTooLong: (max: number): string => `${String(max)}자까지입니다.`,
    errorTooMany: (max: number): string => `역할은 ${String(max)}개까지입니다.`,
    errorNone: "역할이 하나는 있어야 합니다.",
    updated: "다른 곳에서 역할이 늘어 목록에 더했습니다.",
    keepsReferences: "역할을 빼도 그 역할의 이미지는 남고 목록의 맨 끝에 따로 보입니다.",
  },

  createDialog: {
    name: "이름",
    summary: "한 줄 소개",
    submit: "만들기",
    cancel: "취소",
    close: "닫기",
  },

  copyDialog: {
    title: "다른 프로젝트에서 복사",
    project: "프로젝트",
    projectPlaceholder: "프로젝트 고르기",
    name: "이름",
    nameHint:
      "비우면 원래 이름으로 복사합니다. 이 프로젝트에 같은 이름이 있으면 다른 이름이 필요합니다.",
    loading: "불러오는 중",
    noProjects: "복사해 올 다른 프로젝트가 없습니다.",
    failedProjects: "프로젝트 목록을 읽지 못했습니다.",
    submit: "복사",
    cancel: "취소",
    close: "닫기",
  },

  deleteDialog: {
    confirm: "삭제",
  },

  intents: {
    setPortrait: (name: string): string => `대표 이미지 바꾸기: ${name}`,
    clearPortrait: (name: string): string => `대표 이미지 지우기: ${name}`,
    addReferences: (name: string, count: number): string =>
      `레퍼런스 ${String(count)}개 추가: ${name}`,
    removeReference: (name: string): string => `레퍼런스 빼기: ${name}`,
    setReference: (name: string): string => `레퍼런스 고치기: ${name}`,
    setRoles: "레퍼런스 역할 고치기",
  },

  failures: {
    noProject: "열린 프로젝트가 없습니다.",
    unreadable: "응답을 읽을 수 없습니다.",
  },
} as const;
