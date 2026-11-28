/**
 * The screen strings of the export plugin, in Korean: the messages the routes answer a refused request with. The
 * text inside the archives (`manifest.json`, `backup.json`) is English.
 *
 * @module @cs/export/strings
 */

/** The messages of a refused request. */
export const MESSAGES = {
  projectRequired: "내보낼 프로젝트를 지정해야 합니다.",
  bodyInvalid: "요청 본문은 { project, assets } 모양의 JSON이어야 합니다.",
  assetsInvalid: (limit: number): string =>
    `내보낼 에셋은 1개에서 ${String(limit)}개까지, 64자리 16진수 ID로 지정해야 합니다.`,
  unsafeFolder:
    "프로젝트의 .comfy-studio 폴더가 심볼릭 링크라서 백업할 수 없습니다. 실제 폴더로 바꾼 뒤 다시 시도하세요.",
  failed: "내보내기에 실패했습니다.",
} as const;
