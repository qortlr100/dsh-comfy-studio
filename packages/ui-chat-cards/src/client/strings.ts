// Every user-facing string of the chat cards. Korean, like every screen of ours.

const profileFields: Readonly<Record<string, string>> = {
  name: "이름",
  summary: "한 줄 소개",
  appearance: "외형",
  personality: "성격",
  background: "배경",
  speech_style: "말투",
  voice_hint: "음성 힌트",
  space: "공간",
  era_time: "시대·시간대",
  lighting: "조명",
  props: "소품",
  atmosphere: "분위기",
  visual_style: "시각 스타일",
  color_palette: "색채 팔레트",
  camera_lens: "카메라·렌즈",
  texture_grain: "질감·그레인",
  lighting_mood: "조명·무드",
  restrictions: "금지 사항",
  prompt_tags: "프롬프트 태그",
  negative_tags: "네거티브 태그",
  notes: "메모",
};

export const strings = {
  /** The words of the cards drawn for a tool call and after a turn. */
  cards: {
    /** A record's status, by `RecordStatus`. */
    status: {
      done: "끝남",
      pending: "대기",
      running: "실행 중",
      failed: "실패",
      cancelled: "취소",
    },
    /** A result card whose record the current project state does not hold. */
    notLive: "지금 상태에 없음",
    /** The tag of a proposal card. */
    proposal: "제안",
    accept: "승인",
    reject: "거절",
    accepted: "승인됨",
    rejected: "거절됨",
    /** A proposal the current project state does not hold. */
    proposalUnknown: "지금 프로젝트 상태에 없는 제안입니다.",
    /** The spinner's name while a call runs. */
    calling: "도구를 부르는 중",
    /** A call that failed before it could write anything. */
    callFailed: "실패",
    /** The name of the strip of assets a turn made. */
    turnOutputs: "이 턴이 만든 에셋",
    /** The title of the pending proposals of the sessions this chat delegated to, after its last turn. */
    delegatedProposals: "하위 에이전트의 제안",
    /** The title of the latest reviews of the sessions this chat delegated to, after its last turn. */
    delegatedReviews: "하위 에이전트의 검수",
    /** The name of the strip of a proposal's input assets. */
    inputs: "대상 에셋",
    /** The name of the strip of a result's outputs. */
    outputs: "만든 에셋",
    lightboxDialog: "이미지 크게 보기",
    lightboxClose: "닫기",
    /** The name of a tile that opens an asset. */
    openAsset: (name: string): string => `${name} 크게 보기`,
    /** The name of a tile that jumps to a library asset in the gallery. */
    openInGallery: (name: string): string => `${name} 갤러리에서 열기`,
    /** The button that opens the item's center view from a card. */
    openInView: "열기",
    /** The name of a link to a file that is not an image. */
    openFile: (name: string): string => `${name} 열기`,
  },
  /** The words of the review card (`review.submit`). */
  review: {
    /** A verdict, by `ReviewVerdict`. */
    verdict: { pass: "통과", fail: "반려", needs_human: "사람 확인" },
    /** An issue's severity, by `IssueSeverity`. */
    severity: { critical: "치명", major: "주요", minor: "사소" },
    /** An issue's root stage, by `ReviewStage`. */
    stage: { story: "이야기", direction: "연출", production: "제작" },
    /** One verdict's count, such as "반려 2". */
    count: (verdict: string, count: number): string => `${verdict} ${String(count)}`,
    /** The separator between the counts. */
    countSeparator: " · ",
    /** The label before an issue's fix. */
    fix: "고칠 점",
    /** The button that marks an open target resolved. */
    resolve: "해결됨으로 표시",
    /** A target this review's verdict was resolved for. */
    resolved: "해결됨",
    /** A target a later review covered. */
    superseded: "뒤 검수로 바뀜",
    /** The name of a target button that opens the target's view. */
    openTarget: (target: string): string => `${target} 열기`,
    /** The history line of the user's resolution from the card. */
    resolveIntent: (target: string): string => `검수 대상 ${target}을(를) 해결됨으로 표시`,
  },
  /** The words of summary.ts: the lines that say what a proposed call would do. */
  summary: {
    /** The last line of a capped summary. */
    more: (count: number): string => `… 외 ${String(count)}개`,
    /** An array's value: how many items. */
    items: (count: number): string => `${String(count)}개`,
    /** An object's value: how many keys. */
    keys: (count: number): string => `{키 ${String(count)}개}`,
    /** The separator between the short previews of an array's items. */
    previewSeparator: ", ",
    yes: "예",
    no: "아니오",
    folder: "폴더",
    workflow: "워크플로",
    count: "개수",
    batchLabel: "이름표",
    changedFields: "바꾼 필드",
    graphPatch: "그래프 패치",
    mediaFields: "미디어 필드",
    target: "실행 위치",
    script: "스크립트",
    frames: "프레임",
    resolution: "해상도",
    fps: "프레임 속도",
    samples: "샘플 수",
    output: "출력 형식",
    engine: "엔진",
    device: "장치",
    character: "캐릭터",
    location: "장소",
    style: "화풍",
    clearPortrait: "대표 이미지",
    clearPortraitValue: "지움",
    document: "문서",
    canvasNodes: "노드",
    timeline: "타임라인",
    clip: "클립",
    sound: "사운드",
    videoTrack: "비디오 트랙",
    soundTrack: "사운드 트랙",
    schedule: "예약",
    sharedItem: "공용 항목",
    keepLocalName: "이름 유지",
    description: "설명",
    voice: "보이스",
    speed: "배속",
    format: "형식",
    speechText: "대사",
    prompt: "프롬프트",
    model: "모델",
    size: "크기",
    quality: "품질",
    imageBackground: "배경 투명도",
    reviewTargets: "검수 대상",
    note: "메모",
    /** The label of each character profile field, by its key. */
    profileFields,
  },
} as const;
