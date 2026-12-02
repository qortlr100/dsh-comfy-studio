// Every user-facing string of the history view. Korean, like every screen of ours.

export const strings = {
  viewLabel: "기록",
  title: "기록",
  description: "프로젝트에서 한 일의 목록이다. 기록을 골라 그 시점으로 이동할 수 있다.",
  filters: {
    actorLabel: "누가",
    actorAll: "전체",
    actorUser: "사용자",
    actorAgent: "에이전트",
    actorSystem: "시스템",
    statusLabel: "상태",
    statusAll: "모든 상태",
  },
  actor: {
    user: "사용자",
    agent: "에이전트",
    system: "시스템",
  },
  status: {
    pending: "대기 중",
    running: "실행 중",
    done: "완료",
    failed: "실패",
    cancelled: "취소됨",
  },
  marks: {
    current: "지금 위치",
    stale: "오래됨",
    staleHint: "이 기록이 쓴 것이 나중에 바뀌어 결과가 낡았다.",
    superseded: "대체됨",
    supersededHint: "나중 기록이 이 기록의 결과를 대신한다.",
    ahead: "앞쪽",
    aheadHint: "지금 위치보다 앞의 기록이다. 이동하면 다시 이 상태가 된다.",
  },
  row: {
    noIntent: "(이유 없음)",
    moreOutputs: (count: number) => `+${String(count)}`,
    expand: "자세히 보기",
    collapse: "접기",
    moveHere: "여기로 이동",
    moveHereHint: "지금 위치를 이 기록으로 옮긴다.",
    acceptStale: "그대로 쓰기",
    acceptStaleHint: "낡았다는 표시를 지우고 이 결과를 그대로 쓴다.",
    cancel: "멈추기",
    openInView: "화면에서 열기",
    openThumb: (name: string): string => `${name} 갤러리에서 열기`,
  },
  detail: {
    params: "설정값",
    inputs: "입력",
    error: "오류",
    cost: "걸린 시간",
    costSeconds: (seconds: number) => `${seconds.toFixed(1)}초`,
    reused: "같은 요청의 결과를 다시 썼다",
    noParams: "설정값이 없다.",
    id: "기록 id",
  },
  confirm: {
    title: "여기로 이동할까요?",
    confirm: "이동",
    back: (steps: number | null) =>
      steps === null
        ? "지금 위치를 이 기록으로 되돌린다. 뒤의 기록은 목록에 남지만, 이 상태에서 새로 작업하면 사라진다."
        : `${String(steps)}단계를 되돌린다. 되돌린 기록은 목록에 남아 다시 앞으로 올 수 있지만, 이 상태에서 새로 작업하면 사라진다.`,
    forward: (steps: number | null) =>
      steps === null ? "지금 위치를 이 기록으로 앞당긴다." : `${String(steps)}단계 앞으로 간다.`,
  },
  acceptConfirm: {
    title: "그대로 쓸까요?",
    description:
      "지금 위치보다 앞의 기록이 있다. 낡은 결과를 그대로 쓰면 지금 위치 뒤의 기록은 사라지고 다시 앞으로 올 수 없다.",
    confirm: "그대로 쓰기",
  },
  list: {
    loading: "기록을 불러오는 중",
    emptyTitle: "기록이 없다",
    emptyDescription: "이 프로젝트에서 아직 한 일이 없다.",
    emptyFilteredTitle: "조건에 맞는 기록이 없다",
    emptyFilteredDescription: "필터를 바꿔 보자.",
    failedTitle: "기록을 읽지 못했다",
    more: "더 보기",
    loadingMore: "불러오는 중",
    retry: "다시 읽기",
    noProject: "프로젝트를 열면 기록이 보인다.",
  },
  rightTab: {
    title: "기록",
    description: "실행 내역을 보고 이전 시점으로 이동합니다",
    undo: "실행 취소",
    redo: "다시 실행",
  },
} as const;
