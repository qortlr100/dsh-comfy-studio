/**
 * The Korean sentences the storage routes answer the signed-in user's screens with. The `message` of a job or a check
 * that describes what the service answered stays English: it quotes the service.
 *
 * @module @cs/storage/strings
 */

/** The routes' refusals. */
export const ROUTE_MESSAGES = {
  notConfigured:
    "S3 저장소가 설정되지 않았습니다. cs-storage 설정에 끝점, 버킷과 열쇠의 참조 이름을 넣으세요.",
  badBody: '요청 본문은 { "project": "<프로젝트 id>" } 모양의 JSON이어야 합니다.',
  unknownProject: "그런 프로젝트가 없습니다.",
  internal: "저장소 요청을 처리하지 못했습니다.",
} as const;
