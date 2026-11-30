// Every user-facing string of the gallery. Korean, like every screen of ours.

export const strings = {
  viewLabel: "갤러리",
  /** The bar on top: review filter, kind, sort, tag, search, upload. */
  toolbar: {
    reviewLabel: "검토 상태",
    adopted: "채택",
    pending: "검토 대기",
    held: "보류",
    all: "전체",
    kindLabel: "종류",
    kindAll: "전체",
    kindImage: "이미지",
    kindVideo: "영상",
    kindAudio: "오디오",
    kindFile: "파일",
    sortLabel: "정렬",
    sortNewest: "최신순",
    sortOldest: "오래된순",
    sortName: "이름순",
    tagLabel: "태그",
    tagAll: "모든 태그",
    searchPlaceholder: "이름이나 태그로 찾기",
    searchLabel: "에셋 찾기",
    upload: "올리기",
    uploading: "올리는 중",
  },
  /** The tile grid. */
  grid: {
    gridLabel: "에셋",
    badgePending: "검토 대기",
    badgeHeld: "보류",
  },
  /** The blocks of assets waiting for review, one per batch. */
  pending: {
    importLabel: "가져오기",
    count: (count: number): string => `${String(count)}개`,
    adoptAll: "모두 채택",
    holdAll: "모두 보류",
  },
  /** The strip of records still running. */
  running: {
    waiting: "대기 중",
    running: "실행 중",
    cancel: "멈추기",
    /** The accessible name of the step bar. */
    stepBar: "진행률",
    /** Which run of a batch of several this is. */
    part: (index: number, count: number): string => `실행 ${String(index)}/${String(count)}`,
  },
  /** The bar over the grid while two or more are chosen. */
  selection: {
    count: (count: number): string => `${String(count)}개 선택`,
    adopt: "채택",
    hold: "보류",
    moveLabel: "이동",
    movePlaceholder: "이동",
    rootFolder: "폴더 없음",
    compare: "비교",
    remove: "삭제",
    clear: "선택 해제",
    removeTitle: (count: number): string => `에셋 ${String(count)}개를 삭제할까요?`,
    removeDescription: "파일은 남고, 실행 취소로 되돌릴 수 있습니다.",
    removeConfirm: "삭제",
  },
  /** Uploading by dropping files on the view. */
  upload: {
    drop: "여기에 놓아 올리기",
  },
  /** What the view says while it has nothing to draw. */
  states: {
    loading: "에셋을 불러오는 중",
    failedTitle: "에셋을 불러오지 못했습니다",
    emptyTitle: "아직 에셋이 없습니다",
    emptyDescription: "파일을 올리거나 채팅에서 만들어 보세요.",
    openChat: "채팅 열기",
    noMatchTitle: "조건에 맞는 에셋이 없습니다",
    noMatchDescription: "필터를 바꾸거나 지워 보세요.",
    reviewedTitle: "검토할 에셋이 없습니다",
    reviewedDescription: "새로 만든 에셋은 여기에 모였다가 채택하거나 보류하면 빠집니다.",
    clearFilter: "필터 지우기",
  },
  /** The `intent` of each operation call a gesture makes: a short phrase for the history list. */
  intents: {
    adopt: (count: number): string => `에셋 ${String(count)}개 채택`,
    hold: (count: number): string => `에셋 ${String(count)}개 보류`,
    move: (count: number): string => `에셋 ${String(count)}개 옮기기`,
    tag: (count: number): string => `에셋 ${String(count)}개 태그 편집`,
    remove: (count: number): string => `에셋 ${String(count)}개 삭제`,
    createFolder: (name: string): string => `폴더 ‘${name}’ 만들기`,
    renameFolder: (name: string): string => `폴더 이름을 ‘${name}’(으)로 바꾸기`,
    deleteFolder: "폴더 삭제",
  },
  /** The folder column. */
  folders: {
    label: "폴더",
    all: "전체",
    root: "폴더 없음",
    newFolder: "새 폴더",
    rowMenu: (name: string): string => `‘${name}’ 폴더 메뉴`,
    createChild: "하위 폴더 만들기",
    rename: "이름 바꾸기",
    delete: "삭제",
    maxDepth: "폴더는 더 깊게 만들 수 없습니다",
    dialogCreateTitle: "새 폴더",
    dialogChildTitle: (parent: string): string => `‘${parent}’ 아래에 폴더 만들기`,
    dialogRenameTitle: "폴더 이름 바꾸기",
    nameLabel: "이름",
    confirm: "확인",
    cancel: "취소",
    close: "닫기",
    errorEmpty: "이름을 입력하세요",
    errorTooLong: (max: number): string => `이름은 ${String(max)}자까지입니다`,
    errorSlash: "이름에 / 나 \\ 를 쓸 수 없습니다",
    errorDuplicate: "같은 이름의 폴더가 이미 있습니다",
    deleteTitle: (name: string): string => `폴더 ‘${name}’을(를) 삭제할까요?`,
    deleteDescription:
      "하위 폴더도 함께 삭제되고, 그 안의 에셋은 ‘폴더 없음’으로 옮겨집니다. 실행 취소로 되돌릴 수 있습니다.",
    deleteConfirm: "삭제",
  },
  /** The detail column. */
  detail: {
    close: "상세 닫기",
    reviewLabels: { adopted: "채택", pending: "검토 대기", held: "보류" },
    adopt: "채택",
    hold: "보류",
    previewOpen: "크게 보기",
    lightboxDialog: "이미지 미리 보기",
    lightboxClose: "닫기",
    factType: "종류",
    factDimensions: "크기",
    factDuration: "길이",
    factBytes: "용량",
    factAdded: "추가한 때",
    factOrigin: "출처",
    originImport: "가져옴",
    tags: "태그",
    tagPlaceholder: "태그 추가",
    folder: "폴더",
    folderRoot: "폴더 없음",
    download: "내려받기",
    delete: "삭제",
    deleteTitle: (name: string): string => `‘${name}’을(를) 삭제할까요?`,
    deleteDescription: "라이브러리에서 빠집니다. 실행 취소로 되돌릴 수 있습니다.",
    deleteConfirm: "삭제",
  },
  /** The compare dialog. */
  compare: {
    title: "비교",
    close: "닫기",
  },
  /** What the toast says when something fails. */
  failures: {
    upload: (name: string, reason: string): string => `‘${name}’ 올리기 실패: ${reason}`,
    uploadUnknown: "알 수 없는 오류",
    noProject: "열린 프로젝트가 없어 올릴 수 없습니다.",
  },
} as const;
