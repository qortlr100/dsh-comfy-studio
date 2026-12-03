// Every user-facing string of the preset view and its chat cards. Korean, like every screen of ours.

import type { PresetProposalStatus, PresetVersionSource } from "@cs/preset/types";
import type { DraftProblem } from "./model.ts";

const problems: Readonly<Record<DraftProblem, string>> = {
  required: "비워 둘 수 없습니다.",
  tooLong: "너무 깁니다.",
  oneLine: "한 줄로 적습니다.",
  tooMany: "너무 많이 골랐습니다.",
};

/** A proposal's status, as a tag says it. */
const status: Readonly<Record<PresetProposalStatus, string>> = {
  pending: "제안",
  accepted: "승인됨",
  rejected: "거절됨",
  failed: "적용 실패",
  auto: "자동 적용됨",
};

/** Who made the change a version holds the text before. */
const versionSource: Readonly<Record<PresetVersionSource, string>> = {
  user: "사용자가 고침",
  agent: "제안을 승인함",
  auto: "자동 개선",
  restore: "되돌림",
};

/** @returns the names in quotes, joined. */
function quoted(names: readonly string[]): string {
  return names.map((name) => `‘${name}’`).join(", ");
}

/** The label of each role tag. */
const roleLabels: Readonly<Record<string, string>> = {
  director: "디렉터",
  writer: "작가",
  planner: "연출자",
  producer: "제작 작업자",
  reviewer: "검수자",
};

/** The label of each kind tag. */
const kindLabels: Readonly<Record<string, string>> = {
  character: "캐릭터",
  location: "장소",
  style: "화풍",
  shot: "샷",
  audio: "오디오",
};

export const strings = {
  viewLabel: "프리셋",

  header: {
    title: "프리셋",
    scope: "프리셋은 이 프로젝트만이 아니라 모든 프로젝트에 적용됩니다.",
    newPreset: "새 프리셋",
    templates: "기본 템플릿 추가",
    templatesHelp:
      "‘사용자 메모’와 ‘작업 메모’(늘 싣는 메모)와 드라마 레시피 셋(캐릭터 시트, 장소·세트 일관성, 연속 샷)이 생깁니다. 레시피는 필요할 때 에이전트가 읽는 스킬입니다. 같은 이름의 프리셋이 있으면 건너뜁니다.",
    templatesResult: (created: readonly string[], skipped: readonly string[]): string => {
      if (created.length === 0)
        return `넣을 템플릿이 없습니다. 이미 다 있습니다: ${quoted(skipped)}.`;
      const made = `${String(created.length)}개를 넣었습니다: ${quoted(created)}.`;
      return skipped.length === 0 ? made : `${made} 건너뜀(이미 있음): ${quoted(skipped)}.`;
    },
  },

  states: {
    loading: "프리셋을 읽는 중",
    failedTitle: "프리셋을 읽지 못했습니다",
    emptyTitle: "아직 프리셋이 없습니다",
    emptyDescription:
      "에이전트가 모든 프로젝트에서 따를 규칙과 메모를 적어 두세요. ‘새 프리셋’이나 ‘기본 템플릿 추가’로 시작합니다.",
    pickTitle: "프리셋을 고르세요",
    pickDescription: "왼쪽에서 프리셋이나 제안을 고르면 여기에 보입니다.",
  },

  list: {
    label: "프리셋 목록",
    proposals: "에이전트의 제안",
    proposalsHint: (count: number): string =>
      count === 0 ? "기다리는 제안 없음" : `기다리는 제안 ${String(count)}개`,
    enabled: "켜짐",
    disabled: "꺼짐",
    inline: "늘 싣기",
    autoImprove: "자동 개선",
    pending: (count: number): string => `제안 ${String(count)}`,
    chars: (count: number): string => `${count.toLocaleString("en-US")}자`,
  },

  /** The context tags: what a preset is for. Guidance for the agent; nothing is hidden by them. */
  context: {
    title: "맥락",
    hint: "이 프리셋이 무엇을 위한 것인지 에이전트에게 알려 줍니다. 안내일 뿐이라 태그가 없는 에이전트에게도 프리셋은 보입니다.",
    families: "모델 계열",
    familiesHint: "고르지 않으면 모든 계열에 쓰입니다. 최대 12개.",
    roles: "역할",
    kinds: "종류",
    roleLabels,
    kindLabels,
    tagsLabel: "태그",
    before: "지금",
    none: "없음",
    changeLabel: (field: "families" | "roles" | "kinds"): string =>
      field === "families" ? "모델 계열" : field === "roles" ? "역할" : "종류",
  },

  editor: {
    back: "목록으로",
    newTitle: "새 프리셋",
    name: "이름",
    description: "설명",
    descriptionHint: "언제 쓰는 프리셋인지 한 줄로. 에이전트의 스킬 목록에 보입니다.",
    content: "본문",
    contentHint: (chars: number, limit: number): string =>
      `${chars.toLocaleString("en-US")} / ${limit.toLocaleString("en-US")}자 · Markdown`,
    enabled: "켜기",
    enabledHint: "끄면 어느 에이전트에게도 보이지 않습니다.",
    inline: "늘 싣기",
    inlineHint: "본문 전체가 늘 에이전트의 맥락에 들어갑니다. 짧은 메모에만 씁니다.",
    autoImprove: "자동 개선",
    autoImproveHint:
      "켜면 에이전트가 이 프리셋의 본문을 부분 수정하는 것은 묻지 않고 바로 적용됩니다. 이름·설명 바꾸기와 통째로 바꾸기는 그래도 제안으로 옵니다.",
    save: "저장",
    create: "만들기",
    revert: "되돌리기",
    delete: "삭제",
    nameTaken: "같은 이름의 프리셋이 이미 있습니다.",
    changedElsewhere:
      "저장된 내용이 그 사이 바뀌었습니다. ‘되돌리기’를 누르면 지금 저장된 내용을 봅니다.",
    loading: "프리셋을 읽는 중",
    problems,
    deleteTitle: "프리셋을 삭제할까요?",
    deleteDescription: (name: string, pending: number): string =>
      pending === 0
        ? `‘${name}’ 프리셋과 그 버전이 모두 지워집니다. 되돌릴 수 없습니다.`
        : `‘${name}’ 프리셋과 그 버전이 모두 지워지고, 이 프리셋을 고치자는 대기 중인 제안 ${String(pending)}개도 끝납니다. 되돌릴 수 없습니다.`,
    deleteConfirm: "삭제",
    pendingTitle: "이 프리셋의 대기 중인 제안",
  },

  versions: {
    title: "버전",
    description: "바뀌기 전의 본문이 남습니다. 최신부터.",
    empty: "아직 남은 버전이 없습니다.",
    source: versionSource,
    seq: (seq: number): string => `#${String(seq)}`,
    show: "보기",
    hide: "닫기",
    restore: "이 버전으로 되돌리기",
    restoreTitle: "이 버전으로 되돌릴까요?",
    restoreDescription: "지금 본문은 새 버전으로 남고, 고른 버전의 이름과 본문이 돌아옵니다.",
    loading: "버전을 읽는 중",
  },

  proposals: {
    title: "에이전트의 제안",
    description: "에이전트는 프리셋을 직접 고치지 않고 제안합니다. 승인해야 적용됩니다.",
    pendingTitle: "기다리는 제안",
    pendingEmpty: "기다리는 제안이 없습니다.",
    historyTitle: "결정된 제안",
    historyEmpty: "아직 결정된 제안이 없습니다.",
    createTitle: (name: string): string => `새 프리셋 — ${name}`,
    updateTitle: (name: string): string => `프리셋 고치기 — ${name}`,
    status,
    accept: "승인",
    reject: "거절",
    failedReason: (error: string): string => `적용하지 못했습니다: ${error}`,
    newName: "새 이름",
    newDescription: "새 설명",
    clearedDescription: "(설명 지움)",
    newContent: "새 본문",
    createContent: "본문",
    inlineYes: "늘 싣기",
    showAll: "전체 보기",
    showLess: "접기",
    editLabel: (index: number): string => `수정 ${String(index + 1)}`,
    removedText: "(지움)",
  },

  cards: {
    calling: "프리셋 도구를 부르는 중",
    callingLabel: "프리셋",
    refused: "프리셋 도구가 거절됨",
    finding: "제안을 읽는 중",
    notFound: "이 호출의 제안을 찾지 못했습니다.",
    /** The plain row of a call whose proposal the store no longer has, by the result's status. */
    gone: {
      proposed: "제안했던 변경 (기록이 남아 있지 않음)",
      applied: "자동 적용했던 변경 (기록이 남아 있지 않음)",
    },
  },

  failures: {
    malformed: (route: string): string => `${route}의 응답을 읽지 못했습니다.`,
  },
} as const;
