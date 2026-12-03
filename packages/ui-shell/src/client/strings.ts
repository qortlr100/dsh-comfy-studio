// Every user-facing string of this package's browser half. Kept in one module until step 1-6
// decides whether they move into the dsh locale dictionary.

import { GENERAL_PRESET, ROLE_PRESETS } from "@cs/roles/types";

/** The new-chat menu's name of each agent preset of ours. */
const PRESET_NAMES: Readonly<Record<string, string>> = {
  [ROLE_PRESETS.director]: "디렉터 팀",
  [GENERAL_PRESET]: "스튜디오 범용",
  [ROLE_PRESETS.writer]: "작가",
  [ROLE_PRESETS.planner]: "연출자",
  [ROLE_PRESETS.producer]: "제작 작업자",
  [ROLE_PRESETS.reviewer]: "검수자",
};

/** A line on what an agent preset is for, under its name in the menu (only the director's). */
const PRESET_DESCRIPTIONS: Readonly<Record<string, string>> = {
  [ROLE_PRESETS.director]: "작가·연출자·제작 작업자·검수자에게 맡겨 드라마를 만든다",
};

/** The product name (decided by the user, 2026-11-28: the name of the app this replaces). */
const BRAND_NAME = "ComfyStudio";

export const strings = {
  brandName: BRAND_NAME,
  /** The browser tab title while a project is open (decided by the user, 2026-11-30). */
  projectTabTitle: (project: string): string => `${project} — ${BRAND_NAME}`,

  // Navigator and home
  home: "홈",
  projects: "프로젝트",
  newProject: "새 프로젝트",
  /** The title a new project starts with; the server numbers it when it is taken. */
  newProjectTitle: "새 프로젝트",
  openExistingProject: "기존 폴더 열기",
  openExistingTitle: "기존 프로젝트 폴더 열기",
  openExistingDescription:
    "디스크에 있는 프로젝트 폴더(`.comfy-studio/records.jsonl` 포함) 경로를 입력해 목록에 추가합니다.",
  openExistingPathLabel: "폴더 경로",
  openExistingPathPlaceholder: "/경로/예시/프로젝트",
  openExistingConfirm: "열기",
  openExistingEmptyError: "폴더 경로를 입력하세요.",
  close: "닫기",
  loadingProjects: "프로젝트를 불러오는 중…",
  noProjects: "아직 프로젝트가 없습니다. ‘새 프로젝트’로 시작하세요.",
  homeLead: "프로젝트를 열거나 새로 만드세요.",
  createdOn: (date: string): string => `만든 날 ${date}`,
  editedAt: (relative: string): string => `수정 ${relative}`,
  projectMenu: "프로젝트 메뉴",
  rename: "이름 바꾸기",
  renameProjectLabel: "프로젝트 이름",
  removeProject: "목록에서 빼기",
  removeConfirmTitle: "프로젝트를 목록에서 뺄까요?",
  removeConfirmBody: (title: string): string =>
    `‘${title}’ 프로젝트를 목록에서 뺍니다. 프로젝트 폴더와 그 안의 파일은 디스크에 그대로 남습니다.`,
  remove: "빼기",
  cancel: "취소",
  showChats: "채팅 목록 펼치기",
  hideChats: "채팅 목록 접기",

  // Chat rows: menu, state dots, proposals
  sessionMenu: "채팅 메뉴",
  renameSessionLabel: "채팅 이름",
  archiveSession: "보관",
  archiveActiveTitle: "실행 중인 채팅을 보관할까요?",
  archiveActiveBody: (title: string): string =>
    `‘${title}’ 채팅에서 작업이 실행 중입니다. 실행을 멈추고 보관합니다. 대화 기록은 그대로 남습니다.`,
  archiveStop: "멈추고 보관",
  dotWarning: "응답 대기",
  dotOngoing: "실행 중",
  dotDone: "새 답변",
  pendingProposals: (count: number): string => `승인을 기다리는 제안 ${String(count)}개`,

  // Search
  searchLabel: "프로젝트와 대화 검색",
  searchPlaceholder: "검색",
  searchClear: "검색어 지우기",
  searchProjects: "프로젝트",
  searchChats: "대화",
  searchPending: "대화 내용을 찾는 중…",
  searchUnavailable: "대화 내용은 찾을 수 없어 제목에서만 찾았습니다.",
  searchNoMatches: "찾은 것이 없습니다.",
  searchHasMore: "결과가 많아 일부만 보입니다. 검색어를 더 자세히 써 보세요.",

  // Chat
  chat: "채팅",
  chatDescription: "에이전트와 대화합니다",
  newChat: "새 채팅",
  newChatMenu: "프리셋을 골라 새 채팅",
  presetNames: PRESET_NAMES,
  presetDescriptions: PRESET_DESCRIPTIONS,
  openChat: "채팅 열기",
  chatHint: "무엇을 만들지 에이전트에게 말해 보세요.",
  citationCopied: "입력창에 넣지 못해 참조를 클립보드에 복사했습니다.",
  citationCopyFailed: (citation: string): string =>
    `참조를 입력창이나 클립보드에 넣지 못했습니다: ${citation}`,

  // Project frame
  views: "화면",
  noViews: "이 프로젝트에 표시할 화면이 아직 없습니다.",
  noViewsHint: "오른쪽 채팅에서 작업을 시작할 수 있습니다.",
  undo: "실행 취소",
  redo: "다시 실행",

  // Failures
  actionFailed: (message: string): string => `작업을 마치지 못했습니다: ${message}`,
  requestFailed: (status: number): string => `서버가 요청을 거절했습니다(HTTP ${String(status)}).`,
  unexpectedAnswer: "서버의 응답을 읽지 못했습니다.",
  operationFailed: "작업이 실패했습니다.",
  operationCancelled: "작업이 멈췄습니다.",
  workspaceNotReady: "프로젝트의 작업공간을 찾지 못했습니다. 잠시 뒤 다시 시도하세요.",
  unknownSession: "채팅을 찾지 못했습니다.",
  noOpenProject: "열린 프로젝트가 없습니다.",
  stateReadFailed: (message: string): string => `프로젝트 상태를 읽지 못했습니다: ${message}`,
} as const;
