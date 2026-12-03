// Every user-facing string of the settings section. Korean, like every screen of ours.

import { RUNNABLE_SERVER_KINDS } from "@cs/comfy-servers/types";
import type { ComfyServerKind, SecretSlot } from "@cs/comfy-servers/types";
import type { AddressProblem, NameProblem, SecretProblem, VolumeFieldProblem } from "./model.ts";

const kinds: Readonly<Record<ComfyServerKind, string>> = {
  local: "로컬",
  cloud: "Comfy Cloud",
  runpod: "RunPod",
  modal: "Modal",
};

/** What the address of each kind is. */
const addressHints: Readonly<Record<ComfyServerKind, string>> = {
  local: "ComfyUI가 떠 있는 주소입니다. 예: http://127.0.0.1:8188",
  cloud: "Comfy Cloud의 API 주소입니다.",
  runpod: "엔드포인트의 주소입니다. 형식: https://api.runpod.ai/v2/<엔드포인트 ID>",
  modal: "게이트웨이의 주소입니다. GPU 프로필의 경로가 있으면 뒤에 붙입니다.",
};

/** The name of each secret by kind: the same slot means another secret in another kind. */
const secretLabels: Readonly<Record<ComfyServerKind, Partial<Record<SecretSlot, string>>>> = {
  local: { key: "API 키 (선택)" },
  cloud: { key: "API 키" },
  runpod: {
    key: "API 키",
    volume_access_key: "볼륨 액세스 키",
    volume_secret_key: "볼륨 시크릿 키",
  },
  modal: { key: "프록시 토큰" },
};

const secretHints: Readonly<Record<ComfyServerKind, Partial<Record<SecretSlot, string>>>> = {
  local: { key: "서버가 키를 요구할 때만 적습니다." },
  cloud: {},
  runpod: {},
  modal: { key: "형식: <토큰 ID>:<토큰 시크릿>. 둘 사이에 공백을 두어도 됩니다." },
};

/** The short name of a slot in a list row, where a kind has more than one. */
const slotNames: Readonly<Record<SecretSlot, string>> = {
  key: "API 키",
  volume_access_key: "볼륨 액세스 키",
  volume_secret_key: "볼륨 시크릿 키",
};

const nameProblems: Readonly<Record<NameProblem, string>> = {
  required: "이름을 적습니다.",
  tooLong: "이름이 너무 깁니다.",
  control: "이름에 제어 문자를 넣을 수 없습니다.",
  taken: "같은 이름의 서버가 이미 있습니다.",
};

const addressProblems: Readonly<Record<AddressProblem, string>> = {
  required: "주소를 적습니다.",
  tooLong: "주소가 너무 깁니다.",
  notUrl: "주소의 모양이 아닙니다. 예: http://127.0.0.1:8188",
  scheme: "http:// 또는 https://로 시작해야 합니다.",
  userinfo: "주소에 사용자 이름이나 비밀번호를 넣을 수 없습니다. 키는 아래 칸에 적습니다.",
  queryFragment: "주소에 ?나 #로 시작하는 부분을 넣을 수 없습니다.",
};

const volumeProblems: Readonly<Record<VolumeFieldProblem, string>> = {
  required: "비워 둘 수 없습니다.",
  tooLong: "너무 깁니다.",
  spaces: "공백 없이 영문, 숫자, 기호만 씁니다.",
};

const secretProblems: Readonly<Record<SecretProblem, string>> = {
  required: "이 종류의 서버에는 키가 필요합니다. 입력합니다.",
  tooLong: "너무 깁니다.",
  chars: "공백 없이 영문, 숫자, 기호만 씁니다.",
  modalFormat: "<토큰 ID>:<토큰 시크릿> 형식이어야 합니다.",
};

/** What a refused request says, by its code. */
const errors: Readonly<Record<string, string>> = {
  invalid_request: "보낸 값을 받아들이지 못했습니다.",
  unknown_server: "그 서버가 이미 없습니다. 목록을 다시 읽었습니다.",
  name_taken: "같은 이름의 서버가 이미 있습니다.",
  too_many_servers: "더 만들 수 없습니다. 쓰지 않는 서버를 지웁니다.",
  secret_missing:
    "필요한 키가 없습니다. 종류나 주소의 출처를 바꾸면 저장된 키는 이어지지 않으니 다시 입력합니다.",
  too_many_families:
    "이 서버에 지정한 계열이 너무 많습니다. 쓰지 않는 지정을 '자동'으로 돌린 뒤에 다시 합니다.",
  storage_failed: "서버 쪽에서 저장하지 못했습니다. 잠시 뒤에 다시 합니다.",
  network: "서버에 닿지 못했습니다. 연결을 확인하고 다시 합니다.",
  malformed: "예상하지 못한 답이 왔습니다.",
  internal_error: "서버 쪽에서 오류가 났습니다.",
  http_error: "요청이 거절되었습니다.",
};

export const strings = {
  nav: "ComfyUI 서버",
  title: "ComfyUI 서버",
  lead: "이미지와 영상을 만들 ComfyUI 서버를 등록합니다. 서버는 프로젝트에 속하지 않고 모든 프로젝트가 같이 씁니다. 키는 한 번 저장하면 다시 보이지 않습니다.",

  kinds,
  /**
   * The kinds the form offers: those a graph runs on, and the kind the edited server already has
   * when it is another (a RunPod server registered before 4-3), so that its value can be shown.
   */
  kindOptions: (stored: ComfyServerKind | null): { value: ComfyServerKind; label: string }[] =>
    [
      ...RUNNABLE_SERVER_KINDS,
      ...(stored === null || RUNNABLE_SERVER_KINDS.includes(stored) ? [] : [stored]),
    ].map((value) => ({ value, label: kinds[value] })),
  errors,
  unknownError: "요청을 마치지 못했습니다.",

  list: {
    add: "서버 더하기",
    loading: "서버 목록을 읽는 중",
    failedTitle: "서버 목록을 읽지 못했습니다",
    retry: "다시 읽기",
    emptyTitle: "등록한 서버가 없습니다",
    emptyDescription:
      "서버는 워크플로가 실행되는 곳입니다. 내 장비의 ComfyUI나 Comfy Cloud, Modal의 서버를 등록하면 이미지와 영상을 만들 수 있습니다.",
    test: "연결 테스트",
    testing: "확인 중",
    models: "모델",
    edit: "고치기",
    remove: "지우기",
    listLabel: "등록한 서버",
    keyStored: "키 설정됨",
    /** A server of a kind no graph runs on (RunPod): it stays listed. */
    notRunnable: "실행 자리 아님",
    notRunnableHint: "이 종류의 서버에서는 워크플로를 실행하지 않습니다. 등록은 그대로 남습니다.",
    keyMissing: "키 없음",
    /** A kind with several secrets names each one. */
    slotState: (slot: SecretSlot, stored: boolean): string =>
      `${slotNames[slot]} ${stored ? "설정됨" : "없음"}`,
    testOk: (version: string | null, devices: string): string =>
      [
        "연결됨",
        version === null ? null : `버전 ${version}`,
        devices === "" ? null : `장치 ${devices}`,
      ]
        .filter((part) => part !== null)
        .join(" · "),
    testFailed: (message: string): string => `연결하지 못함: ${message}`,
  },

  form: {
    addTitle: "서버 더하기",
    editTitle: (name: string): string => `서버 고치기: ${name}`,
    name: "이름",
    namePlaceholder: "예: 작업실 GPU",
    kind: "종류",
    address: "주소",
    addressPlaceholder: "http://127.0.0.1:8188",
    addressHints,
    volumeTitle: "네트워크 볼륨",
    volumeEndpoint: "볼륨 엔드포인트",
    volumeEndpointHint: "형식: https://s3api-<데이터센터>.runpod.io",
    volumeRegion: "데이터센터",
    volumeRegionHint: "RunPod의 데이터센터 ID",
    volumeBucket: "볼륨 ID",
    secretLabels,
    secretHints,
    secretStored: "키 설정됨",
    secretNone: "키 없음",
    secretUnused: "저장된 키는 쓰지 않음",
    secretKeep: "비워 두면 저장된 키를 그대로 씁니다.",
    secretClear: "저장된 키 지우기",
    secretClearUndo: "지우기 취소",
    secretWillClear: "저장하면 저장된 키가 지워집니다.",
    secretDroppedRequired:
      "종류나 주소의 출처가 바뀌어 저장된 키는 쓰지 않습니다. 이 서버에 맞는 키를 다시 입력합니다.",
    secretDroppedOptional:
      "종류나 주소의 출처가 바뀌어 저장된 키는 쓰지 않습니다. 저장하면 지워집니다.",
    test: "연결 테스트",
    testing: "확인 중",
    save: "저장",
    saving: "저장 중",
    cancel: "취소",
    nameProblems,
    addressProblems,
    volumeProblems,
    secretProblems,
    /** The server's own sentence, as secondary text under a refusal. */
    detail: (text: string): string => text,
  },

  remove: {
    title: "서버를 지울까요?",
    description: (name: string): string =>
      `‘${name}’을(를) 지웁니다. 저장된 키도 함께 지워집니다. 이 서버를 기본 실행 자리로 둔 워크플로는 실행할 자리가 없다고 표시됩니다.`,
    confirm: "지우기",
    cancel: "취소",
  },

  models: {
    title: (name: string): string => `${name}의 모델`,
    back: "목록으로",
    folder: "폴더",
    filter: "파일 이름 거르기",
    filterPlaceholder: "이름으로 거르기",
    loading: "파일 목록을 읽는 중",
    count: (shown: number, total: number): string =>
      shown === total ? `파일 ${String(total)}개` : `파일 ${String(shown)} / ${String(total)}개`,
    empty: "이 폴더에는 파일이 없습니다.",
    noMatch: "거른 이름에 맞는 파일이 없습니다.",
    unsupported: "이 종류의 서버는 목록을 주지 않습니다",
    failed: (message: string): string => `목록을 읽지 못했습니다: ${message}`,
    failedRead: "목록을 읽지 못했습니다.",
    retry: "다시 읽기",
    listLabel: "모델 파일",
    cut: (limit: number): string =>
      `처음 ${String(limit)}개만 보입니다. 이름으로 거르면 나머지를 볼 수 있습니다.`,
    family: {
      /** The word before a file's family. */
      label: "계열",
      /** What a file's evidence says; `declared` is the user's own pick. */
      evidence: {
        declared: "직접 지정",
        filename: "파일 이름으로 판정",
        unknown: "미확인",
        conflict: "이름이 여러 계열에 맞음",
      },
      unknownName: "알 수 없음",
      change: "계열 지정",
      changeLabel: (file: string): string => `${file}의 계열 지정`,
      auto: "자동",
      /** The auto option with what the name tells: the name, or nothing when it tells none. */
      autoWith: (detected: string | null): string =>
        detected === null ? "자동" : `자동 (${detected})`,
      saving: "저장하는 중",
    },
  },
} as const;

/**
 * @param code - a route's refusal code.
 * @returns its Korean sentence; the generic one for a code that is not known.
 */
export function errorSentence(code: string): string {
  return errors[code] ?? strings.unknownError;
}

/** What a refused sign-in request says, by its code. */
const signInErrors: Readonly<Record<string, string>> = {
  invalid_request: "보낸 값을 받아들이지 못했습니다.",
  unknown_flow: "그 로그인 방법이 이미 없습니다. 목록을 다시 읽었습니다.",
  unknown_method: "그 방법으로는 로그인할 수 없습니다.",
  unknown_attempt: "그 로그인 시도가 이미 없습니다. 목록을 다시 읽었습니다.",
  already_running: "이미 진행 중인 로그인이 있습니다. 목록을 다시 읽었습니다.",
  no_such_prompt: "그 질문은 이미 지나갔습니다. 목록을 다시 읽었습니다.",
  storage_failed: "서버 쪽에서 저장하지 못했습니다. 잠시 뒤에 다시 합니다.",
  network: "서버에 닿지 못했습니다. 연결을 확인하고 다시 합니다.",
  malformed: "예상하지 못한 답이 왔습니다.",
  internal_error: "서버 쪽에서 오류가 났습니다.",
  http_error: "요청이 거절되었습니다.",
};

/**
 * The sign-in section's strings. Texts that come from a flow (labels, notices, prompts) are shown
 * as they are; they are not ours.
 */
export const signInStrings = {
  nav: "모델 로그인",
  title: "모델 로그인",
  lead: "계정으로 로그인해서 쓰는 모델의 로그인을 합니다. 스튜디오가 다른 장비에서 돌고 있으면 브라우저 로그인의 마지막 페이지가 열리지 않을 수 있습니다. 그때는 그 페이지의 주소를 복사해 아래 칸에 붙여 넣습니다. 헤드리스용 방법이 있으면 그쪽이 더 간단합니다.",
  loading: "로그인 목록을 읽는 중",
  failedTitle: "로그인 목록을 읽지 못했습니다",
  retry: "다시 읽기",
  listLabel: "로그인 방법",
  states: { "signed-in": "로그인됨", "signed-out": "로그인 안 됨", running: "진행 중" },
  begin: "로그인",
  /** The button of one method when a flow has several: the method's own label, as given. */
  beginWith: (method: string): string => `로그인: ${method}`,
  signOut: "로그아웃",
  cancel: "취소",
  send: "보내기",
  copy: "복사",
  copied: "복사했습니다",
  copyFailed: "복사하지 못했습니다",
  openPage: "로그인 페이지 열기",
  codeLabel: "코드",
  answerLabel: "답",
  results: {
    authorized: "로그인했습니다",
    cancelled: "취소했습니다",
    failed: "로그인하지 못했습니다",
  },
  afterSignIn:
    "로그인한 계정의 모델은 dsh 설정의 Models에서 그 프로바이더를 더하면 쓸 수 있습니다.",
  signOutConfirm: {
    question: "로그아웃할까요? 저장된 로그인을 지웁니다. 발급한 쪽에는 알리지 않습니다.",
    confirm: "로그아웃",
    cancel: "취소",
  },
  errors: signInErrors,
} as const;

/**
 * @param code - a sign-in route's refusal code.
 * @returns its Korean sentence; the generic one for a code that is not known.
 */
export function signInErrorSentence(code: string): string {
  return signInErrors[code] ?? strings.unknownError;
}
