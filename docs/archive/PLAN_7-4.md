# 7-4 단계 계획: 레퍼런스(캐릭터·장소·화풍)·공용 라이브러리·음성/외부 이미지·계열 지정 화면

## 목적

`5-3`(장소·화풍), `5-4`(공용 라이브러리), `6-1`(대사 음성), `6-1b`(외부 이미지)에서 만든 서버 기능을 화면으로 내놓고, `4-4`가 남긴 "사용자가 모델 파일의 계열을 직접 정해 두는 자리"를 마감한다(`docs/PLAN_DRAMA.md` 7-4).

## 고른 것 (Claude가 고른 기본값)

- **레퍼런스 화면은 `@cs/ui-character`를 넓혀 만든다.** 패키지 이름과 화면 id(`cs-character`)는 그대로 두고 탭 이름표만 "레퍼런스"로 바꾼다(다른 화면의 점프와 URL 해시가 이 id를 쓴다). 부탭 `캐릭터 | 장소 | 화풍`은 그 기능 컴포넌트의 조각이 상태에 있을 때만 보인다.
- **공용 라이브러리 대화상자는 새 소스 라이브러리 `@cs/ui-library`에 둔다**(`@cs/ui-kit`처럼 번들의 행이 없고 화면 패키지의 브라우저 번들에 같이 실린다). 레퍼런스 화면과 워크플로 화면이 같은 대화상자를 쓴다.
- **음성 합성·외부 이미지 생성은 생성 화면(`@cs/ui-generation`) 안의 대화상자다.** 탭을 늘리지 않는다. 연산(`speech.synthesize`, `image.generate`)이 등록된 구성에서만 버튼이 보이고, 그 기록도 생성 화면의 배치 목록에 같이 뜬다.
- **계열 지정은 서버마다의 파일 이름에 묶는다**(기존 앱의 규칙: "지정은 그 서버의 파일 이름에 속한다"). 저장소의 주인은 `@cs/comfy-servers`이고(서버를 지우면 지정도 지운다) 새 저장소 도메인 `cs_comfy_model_families`에 서버 하나가 레코드 하나다. `@cs/workflow`는 지금처럼 카탈로그 항목의 조회로만 읽고 쓴다(새 선택 메서드 둘).

## 계약

### ① 계열 지정 — `@cs/comfy-servers`, `@cs/catalog`, `@cs/comfy-provider`, `@cs/workflow`

`@cs/comfy-servers/types`(브라우저도 읽는다)에 더한다.

```ts
export const FAMILIES_DOMAIN = "cs_comfy_model_families";
export const FAMILY_LIMITS = { perServer: 2000 } as const;
/** A family the user can pick. */
export interface ModelFamilyChoice { id: string; name: string }
/** How the settings listing told a file's family (no metadata is read there). */
export type ListedFamilyEvidence = "declared" | "filename" | "unknown" | "conflict";
export interface ListedModelFamily {
  file: string;
  /** The family in force: the declared one, else the one the file name tells; null when unknown. */
  family: string | null;
  evidence: ListedFamilyEvidence;
  /** What the file name alone tells, whatever is declared; null when unknown or a conflict. */
  detected: string | null;
}
// ModelsResult의 성공 답에 선택 칸을 더한다(계열이 있는 폴더 checkpoints·diffusion_models·loras일 때만):
//   { supported: true; ok: true; files: string[]; families?: ListedModelFamily[]; choices?: ModelFamilyChoice[] }
// SERVER_ROUTES.family: "/api/cs/comfy-server/family"
//   POST { id: ServerId, folder: string, file: string, family: string | null } → { ok: true }
//   family null은 지정을 지운다. 모르는 계열·계열이 없는 폴더는 invalid_request, 한도는 too_many_families(409).
```

- 서비스: `ctx.csComfyServers.declaredFamily(id, folder, file): Promise<string | null>`, `declareFamily(id, folder, file, family | null): Promise<void>`. 서버 삭제(`registry.remove`) 뒤에 그 서버의 레코드를 지운다.
- 파일 이름은 서버가 준 글이다: 길이(`MAX_FILE_CHARS`)와 줄바꿈을 검사하고 저장한다. 레코드 열쇠는 서버 id(영숫자)다. 값은 `{ declared: Array<{ folder, file, family }> }`.
- 카탈로그 `GraphLookups`에 선택 메서드 둘: `declaredModelFamily?(folder, file): Promise<string | null>`(서버를 부르지 않는다), `declareModelFamily?(folder, file, family: string | null): Promise<void>`. `ABILITIES`에 두 이름을 더한다(알파벳 순서 유지). `@cs/comfy-provider`가 모든 종류의 서버 항목에 `ctx.csComfyServers`로 구현한다.
- `@cs/workflow`: `tellFamilies`가 지정을 먼저 읽는다(`detectFamily({ file, metadata, declared })`. 지정이 있는 파일은 메타데이터를 묻지 않는다). 지정 읽기는 캐시하지 않는다. `ModelFileFamily`에 `folder`를, `ReadinessReport`에 `declarable: boolean`과 `family_choices: FamilyChoice[]`(`{ id, name }`. `@cs/workflow/lookup-wire`가 자기 타입으로 둔다: `@cs/comfy-servers`에 의존하지 않는다. 지정할 수 있을 때만 채운다)를 더한다. 새 화면용 라우트 `LOOKUP_ROUTES.declareFamily = "/api/cs/workflow/model-family"`(`POST { project, provider?, target?, folder, file, family: string | null }` → `{ ok: true }`, 소유자만). 에이전트 도구는 만들지 않는다(사용자의 지정이다).

### ② `@cs/ui-library` — 공용 라이브러리 대화상자

```ts
// packages/ui-library/src/client/index.ts
export interface LibraryProjectItem { id: string; name: string; sharedId: string | null; sharedRev: number | null }
export interface LibraryActions { /* list, publish, rename, remove, importShared, syncShared */ }
export function createLibraryActions(shell: Pick<ShellService, "api" | "globalApi" | "project" | "reportFailure" | "reportNotice">): LibraryActions;
export interface LibraryDialogProps {
  kind: LibraryKind;                       // "workflow" | "character" | "location" | "style"
  items: readonly LibraryProjectItem[];    // 이 프로젝트의 그 종류 항목
  projectId: string;
  actions: LibraryActions;
  onImported?(id: string): void;           // 가져온 새 항목의 id
  onClose(): void;
}
export function LibraryDialog(props: LibraryDialogProps): JSX.Element;
```

- 두 칸: "공용 라이브러리"(공용 항목: 이름, 요약, `rev`, 고친 때. 가져오기, 이름 바꾸기, 삭제(확인 창))와 "이 프로젝트"(항목마다 등록·갱신, 공용본이 더 새로우면 "동기화", 연결된 공용 항목 이름).
- 라우트는 `globalApi`(`LIBRARY_ROUTES`), 가져오기·동기화는 주인 컴포넌트의 연산(`<컴포넌트>.import_shared` `{ shared_id }`, `<컴포넌트>.sync_shared` `{ <종류>: id }`)을 `api.run`으로 부른다.
- 마커: `data-cs-library-dialog`, `data-cs-library-shared="<id>"`, `data-cs-library-local="<id>"`, `data-cs-library-action="import|publish|sync|rename|delete"`.

### ③ 레퍼런스 화면 — `@cs/ui-character`

- 종류 서술자(`kinds.ts`)로 모델·동작·폼을 일반화한다: `{ kind, component: "char" | "loc" | "style", operations, limits, textFields, idParam, citeKind, strings }`.
- 부탭 마커 `data-cs-ref-tab="character|location|style"`, 고른 부탭은 URL 해시 필드 `ref`(`setViewFields`)로 남긴다(캐릭터는 필드를 비운다).
- 포커스 요청: `{ characterId }`(기존), `{ locationId }`, `{ styleId }`. `@cs/ui-chat-cards`·`@cs/ui-history`·`@cs/ui-canvas`의 장소·화풍 점프를 이 화면으로 잇는다.
- 목록 머리의 "공용 라이브러리" 버튼이 `LibraryDialog`를 그 부탭의 종류로 연다. 삭제·제안 표시·프로젝트 간 복사는 세 종류가 같은 패턴이다.
- 기존 마커(`data-cs-char…`)와 조합 시험 `character-view.test.ts`는 그대로 통과해야 한다.

### ④ 음성·외부 이미지 — `@cs/ui-generation`, `@cs/ui-manage`

- 생성 화면 머리에 "음성 합성"(`data-cs-gen-open="speech"`)·"이미지 생성"(`data-cs-gen-open="image"`) 버튼. `csShell.operations`에 연산이 있을 때만 보인다.
- 음성 폼: 실행 자리(여럿일 때), 대사, 보이스(카탈로그 사실의 목록에서 고르기, 없으면 글로), 속도, 형식, 라벨, 캐릭터(계보). 이미지 폼: 실행 자리, 프롬프트, 모델·크기·품질·배경·형식·장수, 라벨, 참조 이미지(편집을 받는 자리일 때)와 마스크, 캐릭터·장소·화풍(계보). 누르면 `operation/check` 뒤 `api.run`.
- 배치 목록은 `gen.run`·`speech.synthesize`·`image.generate` 기록을 같이 보인다(종류 표시). 음성 출력은 상세에서 바로 듣는다(`<audio controls>`). 검토는 지금처럼 `asset.review`다. "같은 값으로 다시 실행"은 `gen.run` 배치에만 있다.
- 관리 화면: `speech.settings`·`image.settings`의 `agent_run` 스위치(조각과 실행 연산이 둘 다 있을 때만. Blender와 같은 규칙).

### ⑤ 계열 지정의 화면 — `@cs/ui-settings`, `@cs/ui-workflow`

- 설정의 모델 목록: 계열이 있는 폴더에서 파일마다 계열(이름, 근거: 직접 지정·파일 이름·미확인·충돌)과 고르기(`Select`: "자동" + 계열들). 고르면 `SERVER_ROUTES.family`로 보내고 목록을 다시 읽는다. 마커 `data-cs-model-family="<file>"`.
- 워크플로 준비 점검: 펼친 목록의 파일마다 계열과, `declarable`이면 고르기. 고르면 `LOOKUP_ROUTES.declareFamily`로 보내고 점검을 다시 읽는다. 마커 `data-cs-readiness-family="<file>"`.
- 워크플로 목록의 가져오기 줄에 "공용 라이브러리"(`LibraryDialog`, 종류 `workflow`).

## 분담

| 묶음 | 파일 | 등급 |
| --- | --- | --- |
| A 계열 지정(호스트) | `packages/comfy-servers`, `packages/catalog/src/{types,index}.ts`, `packages/comfy-provider`, `packages/workflow/src/{families,lookups,lookup-wire,lookup-routes,index}.ts` | 상위 |
| B 공용 라이브러리 대화상자 | 새 `packages/ui-library`, `packages/ui-workflow`의 가져오기 줄 | 표준 |
| C 레퍼런스 화면 | `packages/ui-character`, 세 화면의 점프(`ui-chat-cards`·`ui-history`·`ui-canvas`의 `jump`·`ids`) | 상위 |
| D 음성·이미지 | `packages/ui-generation`, `packages/ui-manage` | 표준 |
| E 계열 지정의 화면(A 뒤) | `packages/ui-settings`, `packages/ui-workflow`의 준비 점검 | 표준 |

조합 시험은 묶음을 합친 뒤 지휘 세션이 한 번에 하나씩 돌린다: `reference-view.test.ts`(장소·화풍 CRUD, 부탭, 점프), `library-view.test.ts`(등록·가져오기·동기화), `speech-image-view.test.ts`(음성 폼, 이미지 폼, 설정 스위치), `model-family.test.ts`(설정에서 지정 → 준비 점검에 `declared`로 반영).

## 걸리는 규칙

- 서버의 키는 `@cs/comfy-servers`만 다룬다. 서버가 준 파일 이름은 검사한 뒤 저장하고 줄바꿈을 지워 싣는다. 계열 지정을 고치는 에이전트 도구를 만들지 않는다.
- 계열의 값과 규칙은 `@cs/comfy/model-families` 한 곳이다. 지정은 판정 순서의 첫 단만 채우고 경고는 계속 막지 않는다.
- 공용 라이브러리를 덮어쓰거나 지우는 에이전트 도구를 두지 않는다(화면 라우트만).
- 브라우저 절반은 `@cs/*/types` 같은 클라이언트 면만 가져온다. 한국어 문자열은 패키지의 `strings.ts`, CSS Modules와 `--dsw-alias-*` 토큰, React 18.
- 화면의 쓰기는 사용자의 실행이다(에이전트에게 제안인 연산도 화면에서는 바로 실행).

## 결과 (2026-12-03)

- **계열 지정(호스트)**: `@cs/comfy-servers`에 `ModelFamilyStore`(`families.ts`, 도메인 `cs_comfy_model_families`, 서버마다 직렬 쓰기, 한도 2000, 서버 삭제 시 레코드 삭제와 시작할 때의 고아 정리), `POST /api/cs/comfy-server/family`, 모델 목록 답의 `families`·`choices`, 서비스 `declaredFamily`·`declareFamily`. `@cs/catalog` `GraphLookups`에 `declaredModelFamily`·`declareModelFamily`, `@cs/comfy-provider`가 모든 종류의 서버 항목에 구현. `@cs/workflow`의 `tellFamilies`가 지정을 먼저 읽고(`TellOptions.readDeclared`), 준비 점검의 답에 `folder`·`intact`·`declarable`·`family_choices`, 화면용 라우트 `POST /api/cs/workflow/model-family`(거절 코드 `invalid_params`·`unknown_project`·`not_declarable`·`declare_failed`).
- **공용 라이브러리 대화상자**: 새 패키지 `@cs/ui-library`(`LibraryDialog`, `createLibraryActions`, 종류 → 연산 표 `KIND_OPERATIONS`). 워크플로 화면의 버튼은 `data-cs-wf-library`, 레퍼런스 화면의 버튼은 `data-cs-ref-library`.
- **레퍼런스 화면**: `@cs/ui-character`의 `kinds.ts`·`KindPane.tsx`·`ReferenceView.tsx`. 기존 `data-cs-char…` 마커를 세 종류가 같이 쓴다(부탭 하나만 떠 있다). 새 마커 `data-cs-ref`, `data-cs-ref-tab`, `data-cs-ref-pane`. `*.set_roles` 기록의 점프는 `{ ref: <종류> }`다.
- **음성·이미지**: `@cs/ui-generation`의 `SpeechDialog`·`ImageDialog`·`forms.ts`, 배치의 `kind`(`workflow`·`speech`·`image`), 오디오 출력의 `<audio>`. `@cs/ui-manage`의 스위치 둘.
- **계열 지정의 화면**: `@cs/ui-settings`의 모델 목록(줄마다 "계열 지정"을 눌러야 고르기가 뜬다), `@cs/ui-workflow` 준비 점검의 "모델 계열" 절.

### 계획과 달라진 점

- `tellFamilies`의 지정 읽기는 새 인자가 아니라 `TellOptions.readDeclared`다. 지정과 메타데이터 읽기가 같은 기다림 한도를 쓴다.
- 준비 점검의 답에 `intact`를 더했다: 준비 점검은 파일 이름을 200자로 잘라 보이므로, 잘린 이름으로 한 지정은 맞지 않는다. 잘린 이름은 준비 점검에서 지정하지 못하고 설정의 목록에서 한다.
- 지정할 수 있는 자리에서는 계열을 모르는 파일이 없어도 준비 점검 줄을 펼칠 수 있다(잘못 판정된 계열을 고칠 수 있게).
- 음성 폼의 선택 입력 `reference_audio`는 넣지 않았다.
- 대기 중인 제안 표시는 지금처럼 `<컴포넌트>.update` 제안만 센다(삭제 제안은 채팅의 카드에서 본다).

### 검증 (**띄워 확인**, 2026-12-03)

- `pnpm check` 통과: 단위 시험 245개 파일, 3,289개.
- `pnpm test:integration` 전체: 76개 파일, 162개 통과, 6개 건너뜀(외부 환경 미설정). 새 시험은 `reference-view.test.ts`, `library-view.test.ts`, `speech-image-view.test.ts`(둘), `model-family.test.ts`이고 `comfy-servers.test.ts`·`settings-view.test.ts`를 새 답에 맞췄다.
- 보지 못한 것: 실제 TTS·이미지 서버로 하는 화면의 실행(가짜 서버로 봤다), 실제 ComfyUI 서버의 모델 목록에서 하는 계열 지정, 이미지 폼의 참조 이미지·마스크 경로(단위 시험만), 좁은 화면(`< 768px`)에서의 새 대화상자.
