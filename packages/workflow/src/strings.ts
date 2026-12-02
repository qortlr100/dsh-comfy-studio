/**
 * The screen strings of the workflow component, in Korean: the labels the views show for its operations. The text an
 * agent reads (tool descriptions, summaries) is English and stays with the operations.
 *
 * @module @cs/workflow/strings
 */

/** The label of each operation, by the key of `WORKFLOW_OPERATIONS`. */
export const OPERATION_LABELS = {
  create: "워크플로 가져오기",
  update: "워크플로 수정",
  saveVariant: "변형으로 저장",
  copy: "다른 프로젝트에서 복사",
  importShared: "공용 워크플로 가져오기",
  syncShared: "공용 워크플로 동기화",
  delete: "워크플로 삭제",
  list: "워크플로 목록",
  get: "워크플로 보기",
  graph: "그래프 보기",
  checkPatch: "패치 검사",
} as const;

/** The label of each lookup operation, by the key of `LOOKUP_OPERATIONS`. */
export const LOOKUP_LABELS = {
  nodeSearch: "노드 검색",
  node: "노드 설명",
  readiness: "준비 점검",
  modelFiles: "모델 파일 목록",
  modelFamily: "모델 계열 안내",
  serverRuns: "서버의 실행 기록",
  importRun: "서버의 실행에서 가져오기",
  serverSaved: "서버에 저장된 워크플로 목록",
  importSaved: "서버에 저장된 워크플로에서 가져오기",
} as const;
