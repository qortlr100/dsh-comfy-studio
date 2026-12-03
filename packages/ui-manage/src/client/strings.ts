// Every user-facing string of the manage view. Korean, like every screen of ours.

export const strings = {
  viewLabel: "관리",
  agent: {
    title: "에이전트 설정",
    description:
      "에이전트가 묻지 않고 해도 되는 일을 정한다. 꺼 두면 에이전트의 요청은 제안이 되어 채팅에서 승인을 기다린다.",
    genLabel: "에이전트가 묻지 않고 생성한다",
    genHint:
      "꺼져 있으면 에이전트의 생성은 제안으로 남고, 채팅에서 승인해야 실행된다. 켜면 바로 돌아간다.",
    blenderLabel: "에이전트가 묻지 않고 렌더한다",
    blenderHint:
      "꺼져 있으면 에이전트의 Blender 렌더는 제안으로 남고, 채팅에서 승인해야 실행된다. 켜면 바로 돌아간다.",
    speechLabel: "에이전트가 묻지 않고 음성 합성",
    speechHint:
      "꺼져 있으면 에이전트의 음성 합성은 제안으로 남고, 채팅에서 승인해야 실행된다. 켜면 바로 돌아간다.",
    imageLabel: "에이전트가 묻지 않고 외부 이미지 생성",
    imageHint:
      "꺼져 있으면 에이전트의 외부 이미지 생성은 제안으로 남고, 채팅에서 승인해야 실행된다. 켜면 바로 돌아간다.",
    intents: {
      gen: (on: boolean): string =>
        on ? "에이전트 생성을 묻지 않고 실행하게 함" : "에이전트 생성을 제안으로 돌림",
      blender: (on: boolean): string =>
        on ? "에이전트 렌더를 묻지 않고 실행하게 함" : "에이전트 렌더를 제안으로 돌림",
      speech: (on: boolean): string =>
        on ? "에이전트 음성 합성을 묻지 않고 실행하게 함" : "에이전트 음성 합성을 제안으로 돌림",
      image: (on: boolean): string =>
        on
          ? "에이전트 외부 이미지 생성을 묻지 않고 실행하게 함"
          : "에이전트 외부 이미지 생성을 제안으로 돌림",
    },
  },
  export: {
    title: "내보내기와 백업",
    description: "프로젝트를 밖으로 꺼낸다. 원본은 이 컴퓨터의 프로젝트 폴더에 그대로 있다.",
    exportLabel: "내보내기 ZIP",
    exportHint: "사람이 읽는 파일로 푼 프로젝트: 에셋, 문서, 캐릭터, 워크플로와 목록(manifest).",
    backupLabel: "백업 ZIP",
    backupHint: "프로젝트의 .comfy-studio 폴더를 그대로 담은 ZIP. 풀어 두면 프로젝트가 되살아난다.",
  },
  storage: {
    title: "스토리지",
    description:
      "프로젝트 폴더를 S3 호환 버킷에 복제한다. 이 컴퓨터의 폴더가 원본이고 어느 쪽도 지우지 않는다.",
    loading: "스토리지 상태를 읽는 중",
    failed: "스토리지 상태를 읽지 못했다",
    retry: "다시 읽기",
    notConfigured: "복제할 버킷이 설정되어 있지 않다. 서버 설정에서 켠다.",
    target: "복제 대상",
    check: "연결 확인",
    checking: "확인하는 중",
    checkOk: "연결이 된다. 쓰기, 읽기, 지우기가 모두 통했다.",
    checkFailed: (step: string, message: string) => `${step} 단계에서 막혔다. ${message}`,
    steps: { configure: "설정", put: "쓰기", get: "읽기", delete: "지우기" },
    mirror: "지금 복제",
    mirroring: "복제하는 중",
    job: "이 프로젝트의 마지막 복제",
    noJob: "아직 복제한 적이 없다.",
    status: { running: "복제 중", done: "완료", failed: "실패" },
    started: "시작",
    finished: "끝",
    total: "파일",
    uploaded: "올림",
    skipped: "건너뜀",
    failedCount: "실패",
    bytes: "올린 용량",
    failures: "실패한 파일",
    error: "오류",
  },
} as const;
