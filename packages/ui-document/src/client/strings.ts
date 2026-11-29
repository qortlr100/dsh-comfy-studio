// Every user-facing string of this view. Korean, like every screen of ours.

export const strings = {
  viewLabel: "문서",
  /** The list column. */
  list: {
    label: "문서 목록",
    searchLabel: "문서 찾기",
    searchPlaceholder: "이름으로 찾기",
    create: "새 문서",
    addLink: "링크 추가",
    importFile: "파일 가져오기",
    importing: "가져오는 중",
    kindMarkdown: "MD",
    kindText: "TXT",
    kindLink: "링크",
    chars: (count: number): string => `${count.toLocaleString("ko-KR")}자`,
    emptyTitle: "아직 문서가 없습니다",
    emptyDescription: "새 문서를 만들거나 링크를 더하고, 파일을 가져오세요.",
    noMatchTitle: "찾는 문서가 없습니다",
    noMatchDescription: "다른 낱말로 찾아 보세요.",
  },
  /** What the view says while it has nothing to draw. */
  states: {
    loading: "문서를 불러오는 중",
    failedTitle: "문서를 불러오지 못했습니다",
    pickTitle: "문서를 고르세요",
    pickDescription: "왼쪽 목록에서 문서를 고르면 여기에 열립니다.",
  },
  /** The detail column. */
  detail: {
    back: "목록으로",
    nameLabel: "이름",
    bodyLabel: "본문",
    save: "저장",
    revert: "되돌리기",
    delete: "삭제",
    count: (count: number): string => `${count.toLocaleString("ko-KR")}자`,
    loadingText: "본문을 불러오는 중",
    loadFailed: "본문을 불러오지 못했습니다.",
    retry: "다시 시도",
    deleteTitle: (name: string): string => `‘${name}’을(를) 삭제할까요?`,
    deleteDescription: "프로젝트에서 빠집니다. 실행 취소로 되돌릴 수 있습니다.",
    deleteConfirm: "삭제",
    updated: (when: string): string => `고친 때 ${when}`,
  },
  /** The notice shown when the text changed elsewhere while the user has an unsaved draft. */
  notice: {
    text: "다른 곳에서 이 문서를 고쳤습니다. 저장하지 않은 내 글이 남아 있습니다.",
    load: "불러오기",
    overwrite: "내 글로 덮어쓰기",
  },
  /** The link's detail. */
  link: {
    urlLabel: "주소",
    open: "새 창에서 열기",
    unsafe: "열 수 없는 주소입니다.",
  },
  /** The versions of a text document. */
  versions: {
    title: "버전",
    empty: "아직 이전 버전이 없습니다.",
    byUser: "사용자",
    byAgent: "에이전트",
    row: (actor: string, when: string, chars: number): string =>
      `${actor} · ${when} · ${chars.toLocaleString("ko-KR")}자`,
    previewLabel: "이 버전의 글",
    loading: "버전을 불러오는 중",
    restore: "이 버전으로 되돌리기",
    close: "닫기",
    restoreTitle: "이 버전으로 되돌릴까요?",
    restoreDescription: "저장하지 않은 내 글은 사라집니다. 지금의 글은 버전으로 남습니다.",
    restoreConfirm: "되돌리기",
  },
  /** The dialogs that make a document or a link. */
  dialogs: {
    createTitle: "새 문서",
    nameLabel: "이름",
    nameHint: "이름이 .txt로 끝나면 일반 글이고, 아니면 Markdown입니다.",
    linkTitle: "링크 추가",
    urlLabel: "주소",
    urlPlaceholder: "https://",
    titleLabel: "제목",
    titleHint: "비워 두면 주소에서 만듭니다.",
    confirm: "만들기",
    cancel: "취소",
    close: "닫기",
  },
  /** Why a value is refused, beside its field. */
  errors: {
    nameEmpty: "이름을 입력하세요",
    nameLine: "이름은 한 줄이어야 합니다",
    nameControl: "이름에 제어 문자를 쓸 수 없습니다",
    nameTooLong: (max: number): string => `이름은 ${max.toLocaleString("ko-KR")}자까지입니다`,
    urlEmpty: "주소를 입력하세요",
    urlTooLong: (max: number): string => `주소는 ${max.toLocaleString("ko-KR")}자까지입니다`,
    urlInvalid: "올바른 주소가 아닙니다",
    urlScheme: "http 또는 https 주소만 쓸 수 있습니다",
    urlCredentials: "주소에 사용자 이름이나 암호를 넣을 수 없습니다",
    textTooLong: (max: number): string =>
      `한 번에 저장할 수 있는 글은 ${max.toLocaleString("ko-KR")}자까지입니다. 글을 줄이거나 나눠 주세요`,
  },
  /** The `intent` of each call: a short phrase for the history list. */
  intents: {
    create: (name: string): string => `문서 ‘${name}’ 만들기`,
    addLink: (title: string): string => `링크 ‘${title}’ 추가`,
    importFile: (name: string): string => `문서 ‘${name}’ 가져오기`,
    save: (name: string): string => `문서 ‘${name}’ 저장`,
    rename: (name: string): string => `문서 이름을 ‘${name}’(으)로 바꾸기`,
    restore: (name: string): string => `문서 ‘${name}’ 이전 버전으로 되돌리기`,
    remove: (name: string): string => `문서 ‘${name}’ 삭제`,
  },
  /** What the toast says when something fails. */
  failures: {
    noProject: "열린 프로젝트가 없습니다.",
    uploadAnswer: "올린 파일의 번호를 받지 못했습니다.",
    upload: (name: string, reason: string): string => `‘${name}’ 가져오기 실패: ${reason}`,
    unknown: "알 수 없는 오류",
  },
} as const;
