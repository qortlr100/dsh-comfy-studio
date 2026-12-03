// Every sentence the library dialog shows, in Korean. Spec: docs/CONVENTIONS.md "브라우저 절반".

import type { LibraryKind } from "@cs/library/types";

/** The Korean name of each kind. */
export const KIND_LABELS: Readonly<Record<LibraryKind, string>> = {
  workflow: "워크플로",
  character: "캐릭터",
  location: "장소",
  style: "화풍",
};

export const strings = {
  title: (kind: LibraryKind): string => `공용 라이브러리: ${KIND_LABELS[kind]}`,
  close: "닫기",
  searchLabel: "공용 항목 검색",
  searchPlaceholder: "이름·요약으로 찾기",
  shared: {
    heading: "공용 라이브러리",
    loading: "불러오는 중",
    emptyTitle: "공용 항목이 없습니다",
    emptyDescription:
      '아래 "이 프로젝트"에서 항목을 등록하면 다른 프로젝트에서 가져올 수 있습니다.',
    noMatch: "찾는 항목이 없습니다.",
    rev: (rev: number): string => `r${String(rev)}`,
    linked: "이 프로젝트에 있음",
    import: "가져오기",
    rename: "이름 바꾸기",
    delete: "삭제",
    renameLabel: "새 이름",
    renameSave: "저장",
    renameCancel: "취소",
  },
  local: {
    heading: "이 프로젝트",
    empty: "이 프로젝트에는 등록할 항목이 없습니다.",
    publish: "공용 라이브러리에 등록",
    update: "공용본 갱신",
    sync: "동기화",
    syncHint: (rev: number, have: number): string =>
      `공용본이 더 새롭습니다 (r${String(have)} → r${String(rev)})`,
    linkedTo: (name: string): string => `공용: ${name}`,
    upToDate: "공용본과 같음",
    goneShared: "공용본이 없어졌습니다",
  },
  confirmDelete: {
    title: "공용 항목을 삭제할까요?",
    description: (name: string): string =>
      `"${name}"을 공용 라이브러리에서 지웁니다. 프로젝트에 이미 가져온 항목은 그대로 남습니다.`,
    confirm: "삭제",
  },
  notices: {
    published: (name: string): string => `공용 라이브러리에 등록했습니다: ${name}`,
    updated: (name: string): string => `공용본을 갱신했습니다: ${name}`,
    renamed: (name: string): string => `공용 항목 이름을 바꿨습니다: ${name}`,
    deleted: (name: string): string => `공용 항목을 삭제했습니다: ${name}`,
    imported: (name: string): string => `가져왔습니다: ${name}`,
    synced: (name: string): string => `동기화했습니다: ${name}`,
  },
  intents: {
    import: (kind: string, name: string): string => `공용 ${kind} 가져오기: ${name}`,
    sync: (kind: string, name: string): string => `공용 ${kind} 동기화: ${name}`,
  },
  nameRules: {
    empty: "이름을 적어 주세요.",
    tooLong: (limit: number): string => `이름은 ${String(limit)}자까지입니다.`,
  },
  failures: {
    unreadable: "공용 라이브러리의 답을 읽지 못했습니다.",
    generic: "공용 라이브러리 요청이 실패했습니다.",
    codes: {
      invalid_params: "요청이 올바르지 않습니다.",
      unknown_item: "그 공용 항목이 이미 없습니다.",
      unknown_project: "프로젝트를 찾지 못했습니다.",
      unknown_kind: "이 종류는 공용 라이브러리가 다루지 않습니다.",
      kind_mismatch: "다른 종류의 공용 항목입니다.",
      name_taken: "같은 이름의 공용 항목이 이미 있습니다.",
      missing_blob: "공용 항목의 파일이 없어 쓸 수 없습니다.",
      limit_exceeded: "공용 라이브러리의 한도를 넘었습니다.",
    },
  },
} as const;
