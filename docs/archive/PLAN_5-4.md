# 5-4 — 다회차 공용 라이브러리(`@cs/library`)와 프로젝트 동기화

에피소드마다 새 프로젝트를 만들어도 드라마 시리즈의 **워크플로·캐릭터·장소·화풍**을 `$DSH_HOME` 아래 전역 공용 라이브러리(`@cs/library`, `ctx.csLibrary`)에 보관·개정(`rev`)하고, 각 에피소드 프로젝트로 자기완결성을 유지한 채 가져오거나(`import_shared`) 최신 리비전으로 동기화(`sync_shared`)한다.

읽을 것: `docs/PLAN_DRAMA.md` ("5-4 다회차 공용 라이브러리(`@cs/library`)와 프로젝트 동기화"), `docs/DECISIONS.md`, `docs/CONVENTIONS.md`, `docs/ARCHITECTURE.md`, `packages/preset/src/*`, `packages/comfy-servers/src/*`, `packages/workflow/src/*`, `packages/character/src/*`, `packages/location/src/*`, `packages/style/src/*`, `packages/generation/src/*`, `packages/ui-chat-cards/src/client/*`, `packages/bundle/{package.json,cordis.patch.yml}`.

## 지금의 동작

1. `@cs/workflow`, `@cs/character`, `@cs/location`, `@cs/style`은 다른 프로젝트에서 사본을 들여오는 `*.copy` 연산(사용자 전용)만 있어, 에피소드 프로젝트 사이에 공통 자산을 버전(`rev`)을 붙여 중앙 보관하고 뒤늦게 변경분을 동기화할 수 없다.
2. `$DSH_HOME/storages/`에는 프리셋(`cs_presets`)과 ComfyUI 서버(`cs_comfy_servers`)만 있고, 네 종류의 공용 자산 메타데이터와 내용 주소 지정 블롭(그래프 JSON·레퍼런스 이미지)을 관리하는 공용 라이브러리가 없다.
3. `workflow` 참조 종류(`workflowReferenceKind`)는 단일 버전 `1`만 가정해 `workflow.sync_shared` 이후 하위 `gen.run` 배치를 `stale`로 표시할 개정 이력이 없다.

## 설계

### 1. `@cs/library` (`packages/library`, 서비스 `ctx.csLibrary`, 번들 행 `cs-library`)

- **의존 경계**: `@cs/library`는 `@cs/project`와 네 기능 컴포넌트(`@cs/workflow`, `@cs/character`, `@cs/location`, `@cs/style`)를 값으로도 타입으로도 가져오지 않는다. 각 주인 컴포넌트가 `ctx.inject(["csLibrary"], ...)`로 자기 종류의 추출 어댑터(`LibraryKindProvider`)를 등록한다.
- **`types.ts`** (브라우저 절반에서 읽을 수 있는 클라이언트 면 — 호스트·zod·dsh 런타임 의존 없음):
  - `LIBRARY_DOMAIN = "cs_library"`, `LIBRARY_KINDS = ["workflow", "character", "location", "style"]`.
  - `LIBRARY_ROUTES`: `/api/cs/library` (`GET`, `kind`·`query`), `/api/cs/library/item` (`GET`, `id`), `/api/cs/library/publish` (`POST`, `kind`·`project`·`item`·`id?`·`name?`·`as_new?`), `/api/cs/library/rename` (`POST`, `id`·`name`), `/api/cs/library/delete` (`POST`, `id`).
  - `LIBRARY_TOOLS = { list: "cs_library_list" }` (읽기 전용 조회 도구만; 에이전트가 공용 라이브러리를 덮어쓰거나 삭제하는 도구는 두지 않는다).
  - `LIBRARY_LIMITS`: `items: 1000`, `workflowNameChars: 100`, `entityNameChars: 60`, `summaryChars: 200`, `blobsPerItem: 210`, `blobBytes: 50 MiB`.
- **`blobs.ts`**:
  - 내용 주소 지정 저장소(`FileBlobStore`, 기본 경로 `dshHomePath("cs-library-blobs")`): `<sha256>` 파일로 원자적 쓰기(임시 파일 → `rename`), 해시 검증 읽기, 64자리 16진수 ID 검증, 미참조 블롭 정리(`remove`).
- **`store.ts`**:
  - 저장소 도메인 `cs_library` 테이블 `items` (`$DSH_HOME/storages/cs_library/items/<id>.json`, `per-record`).
  - 단일 잠금(`withLock`)으로 `publish`·`rename`·`remove`를 직렬화한다.
  - `publish`: 등록된 `LibraryKindProvider.extract`로 프로젝트 항목의 payload와 블롭을 스테이징한 뒤, 대상 ID(`id` > `sharedId` > 같은 `origin.{project,item}`, `asNew: true`이면 항상 신규)를 찾아 이름(종류 안 대소문자 무시 NFC 유일성)과 개수 한도를 검사하고, 블롭을 먼저 디스크에 쓴 뒤 레코드를 저장(`rev: 1` 또는 `rev + 1`)하며, 덮어쓴 항목의 이전 블롭 중 더는 어떤 레코드도 참조하지 않는 블롭만 정리한다.
  - `rename`: 종류 안 이름 유일성을 지키며 이름 변경 시 `rev + 1`로 올린다.
  - `remove`: 레코드를 지운 뒤 미참조 블롭만 정리한다.
- **`routes.ts` · `tools.ts` · `index.ts`**:
  - 소유자 인증 DSH Connection Fetch 라우트 5종(`no-store`, `LibraryErrorCode`별 400/404/409 매핑)과 `cs_library_list` 읽기 도구 등록.

### 2. 주인 컴포넌트의 공용 가져오기·동기화 (`@cs/workflow`, `@cs/character`, `@cs/location`, `@cs/style`, `@cs/generation`)

- **`shared_id` / `shared_rev` 추적**:
  - `WorkflowItem`, `CharacterItem`, `LocationItem`, `StyleItem` 및 `*ListEntry`에 선택 필드 `shared_id?: string; shared_rev?: number`를 둔다. `*.copy`도 이 연결 정보를 보존한다.
- **내보내기 어댑터 + 프로젝트 연산 (`ctx.inject(["csLibrary"], ...)`)**:
  - 각 컴포넌트가 `LibraryKindProvider`를 등록하고 두 연산을 추가한다:
    1. `<컴포넌트>.import_shared` (`agent: "propose"`): `shared_id`, 선택 `name`(워크플로는 `description`, `target` 포함)을 받아 공용 항목의 블롭을 `context.importAsset(...)`으로 프로젝트 에셋 저장소에 복사하고 프로젝트 기록(`shared_id`, `shared_rev`)을 쓴다. 같은 `shared_id`를 가진 활성 항목이 프로젝트에 이미 있으면 거절해 중복 가져오기를 막는다. 에이전트 제안 시 `proposed`가 `shared_name`을 덧붙여 카드에 사람이 읽는 이름을 띄운다.
    2. `<컴포넌트>.sync_shared` (`agent: "propose"`): 프로젝트 항목의 `shared_rev`가 공용 라이브러리 최신 `rev`보다 낮을 때만 허용한다(이미 최신이면 거절). 새 블롭을 `context.importAsset(...)`으로 프로젝트에 들이고 항목과 `shared_rev`를 갱신하며, 직전 상태 기록을 `supersedes`해 이 항목을 참조한 하위 `gen.run` 배치가 자동으로 `stale`이 된다. 프로젝트 히스토리의 일반 단계이므로 `undo`·`redo`로 직전 상태와 `stale` 판정까지 그대로 되돌린다.
- **`@cs/workflow` 다중 개정 & `@cs/generation` 버전 연결**:
  - `WorkflowSlice`에 선택 필드 `revisions?: Record<string, WorkflowRevision[]>`을 두고 `workflow.sync_shared`가 새 `{ record, graph }` 개정을 쌓도록 한다. `workflowReferenceKind`와 `latestWorkflowRecord`가 최신 개정 기록을 가리키고, `CsGeneration`이 `workflowVersion`(`ctx.csProject.latestVersion(..., "workflow", id) ?? 1`)을 기록해 `workflow.sync_shared` 시 기존 생성 배치가 `stale`로 전환된다.

### 3. 채팅 카드·작업 절차·번들·조합 시험

- **`@cs/ui-chat-cards`**: 8개 `*.import_shared` / `*.sync_shared` 제안 카드 한국어 요약을 추가한다.
- **`@cs/procedures`**: `skills.test.ts` 도구 정규식에 `library`를 추가하고 `skills/cs-characters.md`에 공용 라이브러리 조회·가져오기·동기화 도구를 안내한다.
- **`@cs/bundle` · 루트 `package.json`**: `@cs/library` 의존성과 `cordis.patch.yml` 행(`cs-library`, `blobsDir: !!js dshHomePath('cs-library-blobs')`)을 추가한다.
- **조합 시험**: `tests/integration/chat-rig.ts` 도구 목록(`LIBRARY_TOOLS`, 4개 컴포넌트의 `*_import_shared`·`*_sync_shared`)을 갱신하고 `tests/integration/library.test.ts`로 비인증 `401`, EP01 등록 → EP02 채팅 제안·승인·직접 가져오기 및 블롭 자기완결성 → `gen.run` → EP01 수정 재등록(`rev: 2`)·이름 바꾸기·임시 항목 삭제 → EP02 동기화 및 `stale` 전파 → `undo`/`redo`까지 검증한다.

## 시험

- **단위 시험**:
  - `packages/library/src/{blobs,store,routes,index}.test.ts`: 원자적 블롭 저장/검증/정리, 잠금 직렬화·`rev` 증가·이름 충돌·한도·부분 오류, 라우트 상태 코드, Cordis 서비스·도구 등록.
  - `packages/{workflow,character,location,style}/src/*.test.ts`: 프로바이더 추출, `import_shared`, `sync_shared`, 중복/최신 거절, 제안·승인, `supersedes`/`stale`, `undo`/`redo`.
  - `@cs/generation`, `@cs/ui-chat-cards`, `@cs/procedures` 단위 시험.
- **조합 시험**:
  - `tests/integration/library.test.ts`, `tests/integration/preset.test.ts` 및 전체 `pnpm test:integration` 순차 통과.

## 걸리는 규칙

- `@cs/library`는 `@cs/project` 및 네 기능 컴포넌트에 절대 의존하지 않는다.
- `OperationSpec.description`은 영어 110단어 이하, `skills/*.md`는 ASCII 420단어 이하를 유지한다.
- 작업은 `.claude/worktrees/5-4` 안에서만 진행하고, 조합 시험은 한 번에 하나씩만 돌린다.

## 결과 (2026-12-02)

- `@cs/library`(`packages/library`, 서비스 `ctx.csLibrary`, 번들 행 `cs-library`)와 네 주인 컴포넌트(`@cs/workflow`·`@cs/character`·`@cs/location`·`@cs/style`)의 `LibraryKindProvider`·`import_shared`·`sync_shared`, `@cs/workflow` 다중 개정·`@cs/generation` `workflowVersion`, `@cs/ui-chat-cards` 요약, `@cs/procedures`(`cs-characters.md`) 연동을 마쳤다.
- **띄워 확인**:
  - `pnpm format && pnpm check`: 12개 클라이언트 번들(`bundled: none`), 루트/패키지 `typecheck`, `oxlint`(0 errors/warnings), `format:check`, 단위 시험 208파일 3,050건 통과.
  - `pnpm test:integration`: 64파일 144건 통과(수정 전 전체 순차 실행; 수정 후 `library.test.ts`·`character.test.ts`·`location-style.test.ts` 3파일 3건 재통과), 6건 건너뜀(`CS_TEST_COMFY_URL` 등 미설정 선택 시험).
