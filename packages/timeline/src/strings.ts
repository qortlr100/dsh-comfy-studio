/**
 * Korean display labels of `@cs/timeline` operations shown in proposals, history rows, and UI forms.
 *
 * @module @cs/timeline/strings
 */

export const OPERATION_LABELS = {
  create: "타임라인 만들기",
  update: "타임라인 클립 바꾸기",
  rename: "타임라인 이름 바꾸기",
  delete: "타임라인 지우기",
  clipAdd: "클립 넣기",
  clipMove: "클립 옮기기",
  clipRemove: "클립 빼기",
  clipSplit: "클립 나누기",
  clipTrim: "클립 다듬기",
  clipReplace: "클립 교체",
  soundAdd: "사운드 넣기",
  soundRemove: "사운드 빼기",
  soundSplit: "사운드 나누기",
  soundMove: "사운드 옮기기",
  soundTrim: "사운드 다듬기",
  soundTrackRemove: "사운드 트랙 지우기",
  soundTrackRename: "사운드 트랙 이름 바꾸기",
  mute: "트랙 음소거",
  volume: "트랙 볼륨",
  trackAdd: "트랙 더하기",
  videoTrackRemove: "비디오 트랙 지우기",
  videoTrackMove: "비디오 트랙 순서 바꾸기",
  subtitleSet: "자막 설정",
  subtitleClear: "자막 지우기",
  export: "타임라인 내보내기",
} as const;
