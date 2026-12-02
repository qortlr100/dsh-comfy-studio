# 7-1 단계 계획: 화면 간 연결 동선과 채팅 `cs:` 참조 넣기

## 목적

채팅·갤러리·워크플로·생성·캐릭터·문서·기록 사이의 끊긴 동선을 모두 잇고, 주요 상세 화면마다 `@[이름](cs:<종류>/<id>)` 참조를 한 번의 클릭으로 채팅 입력창에 넣는 `cite` 동선을 구축한다(`docs/PLAN_DRAMA.md` 7-1).

## 구현 범위

### 1. 공용 부품(`@cs/ui-kit`)과 셸 서비스(`@cs/ui-shell`)

- **`@cs/ui-kit` (`CiteButton.tsx`, `strings.ts`, `index.ts`)**: `"채팅에 인용"` 공용 버튼 `CiteButton` 추가 및 내보내기.
- **`@cs/ui-shell` (`citation.ts`, `service.ts`, `contract.ts`, `FailureToast.tsx`, `host.ts`, `actions.ts`, `strings.ts`, `index.ts`)**:
  - 호스트 전용 `@deepseek-ai/dsh-brand`를 끌어오지 않는 클라이언트 전용 포맷터 `citation.ts`(`citationUri`, `formatCitation`) 및 `@cs/project/grammar` 왕복 호환 단위 시험.
  - `ShellService.cite({ kind, id, label })`, `ShellService.reportNotice(message)` 추가; `ShellFailure.tone?: "warning" | "success"`와 `FailureToast` 성공 토스트 표시.
  - `ShellHost.insertChatDraft`: DSH 공개 `conversation.input.for(actx)` / `slash/input-insert-text` + `requestDraftInitialization(..., { whenDraftExists: "append" })`로 초안 삽입 후 `focus()`; 차단/실패 시 `copyToClipboard` + 토스트 폴백(비공개 DSH 필드 미사용).
  - `openView` 호출 시 좁은 화면(`< 768px`)에서 우측 패널 자동 접기(`collapseRightPanel()`).

### 2. 갤러리 보내기와 5개 상세 화면 인용·포커스

- **`@cs/ui-gallery`**: `CiteButton`("채팅에 인용"), `UseInWorkflowDialog`("워크플로 입력으로 사용" → `cs-workflow` `{ workflowId, fieldId, assetId, tab: "run" }`), `AddToReferenceDialog`("레퍼런스로 추가" → `char`/`loc`/`style.add_references`).
- **`@cs/ui-workflow`**: `request`(`{ workflowId, tab?, fieldId?, assetId? }`) 포커스 및 미디어 입력 자동 채우기, `CiteButton`(`cs:workflow/<id>`), 시작된 배치 옆 `"배치 보기"` → `cs-generation`.
- **`@cs/ui-generation`**: `request`(`{ recordId }`) 포커스, `CiteButton`(`cs:record/<id>`), 워크플로 이름 클릭 → `cs-workflow`, 출력 타일 `"갤러리"` → `cs-gallery` 상세(기존 라이트박스 클릭 유지).
- **`@cs/ui-character`·`@cs/ui-document`**: `request`(`{ characterId }` / `{ documentId }`) 포커스 및 헤더 `CiteButton`(`cs:character/<id>`, `cs:document/<id>`).

### 3. 채팅 카드·기록 점프 (`@cs/ui-chat-cards`, `@cs/ui-history`)

- **`@cs/ui-chat-cards` (`jump.ts`, `AssetStrip.tsx`, `ResultCardView.tsx`, `ProposalCardView.tsx`)**: 결과/제안 카드 헤더 `"열기"` 버튼(`openView`) 및 `AssetStrip` 라이브러리 에셋 클릭 시 `cs-gallery` 상세 이동(라이브러리 밖 에셋은 기존 라이트박스/링크 폴백 유지).
- **`@cs/ui-history` (`jump.ts`, `RowItem.tsx`, `RightHistoryTab.tsx`)**: 가운데 히스토리(`cs-history`)와 우측 기록 탭(`cs-right-history`) 행에 `"화면에서 열기"` 버튼(`place === "after"`는 제외) 및 썸네일 클릭 → `cs-gallery` 상세 이동.

## 걸리는 규칙

- `@cs/ui-shell/src/client`에 `@deepseek-ai/*` value import나 `@cs/project/grammar` 직접 import를 두지 않는다.
- `@cs/ui-shell`은 개별 기능 화면의 `viewId` 이름을 하드코딩하지 않는다.
- Feature 패키지는 `@cs/*/types`만 import해 클라이언트 번들 경계를 지킨다.
- `doc.*` 연산의 대상 문서 파라미터 키는 `params["doc"]`, 생성 연산의 엔티티 ID는 `record.id`임을 유지한다.
- `as` 단언 및 `!` 비널 단언 금지, `.ts`/`.tsx` 상대 경로 확장자, CSS Modules + `--dsw-alias-*` 토큰, 한국어 `strings.ts`.

## 결과 (2026-12-03)

- **`@cs/ui-kit`·`@cs/ui-shell` 공용 인용 버튼과 초안 삽입 완료**:
  - `@cs/ui-kit`에 `CiteButton`(`"채팅에 인용"`) 추가.
  - `@cs/ui-shell`에 클라이언트 전용 `citation.ts`(`citationUri`, `formatCitation`)와 `ShellService.cite({ kind, id, label })`·`reportNotice(message)`, `FailureToast` `tone="success"` 추가.
  - `ShellHost.insertChatDraft`에서 Cordis `actx.bail(actx, "slash/input-insert-text", ...)`(`actx` 주체 인자 포함) 및 `conversation.input.requestDraftInitialization(..., { whenDraftExists: "append" })`로 초안 삽입 후 포커스를 주며, 전송 중이거나 입력이 차단된 경우 `copyToClipboard` + 토스트로 폴백한다. 좁은 뷰포트(`< 768px`)에서는 `openView` 호출 시 우측 패널을 자동으로 접는다.
- **갤러리 보내기와 5개 상세 화면 인용·포커스 완료**:
  - `@cs/ui-gallery`: `CiteButton`, `UseInWorkflowDialog`("워크플로 입력으로 사용" → `cs-workflow` `{ workflowId, fieldId, assetId, tab: "run" }`), `AddToReferenceDialog`("레퍼런스로 추가" → `char`/`loc`/`style.add_references`).
  - `@cs/ui-workflow`: `request` 포커스 및 미디어 입력 프리필, `CiteButton`(`cs:workflow/<id>`), 시작된 배치 옆 `"배치 보기"` → `cs-generation` 점프.
  - `@cs/ui-generation`: `request` 포커스(SSE 수신 전 새 배치 ID 선반영 포함), `CiteButton`(`cs:record/<id>`), 워크플로 이름 클릭 → `cs-workflow`, 출력 타일 `"갤러리"` → `cs-gallery` 상세 점프.
  - `@cs/ui-character`·`@cs/ui-document`: `request` 포커스(`handledReqSeq` 동기화) 및 헤더 `CiteButton`(`cs:character/<id>`, `cs:document/<id>`).
- **채팅 카드·기록 점프 (`@cs/ui-chat-cards`, `@cs/ui-history`) 완료**:
  - `@cs/ui-chat-cards`(`jump.ts`): 결과/제안 카드 헤더 `"열기"` 버튼(`openView`)과 `AssetStrip`의 라이브러리 에셋 클릭 시 `cs-gallery` 상세 이동(라이브러리 밖 에셋은 기존 라이트박스/링크 폴백 유지), 제안 카드 내 중첩 결과 카드의 중복 `"열기"` 버튼 억제(`nested`).
  - `@cs/ui-history`(`jump.ts`): 가운데 기록(`cs-history`)과 우측 기록 탭(`cs-right-history`) 행에 `"화면에서 열기"` 버튼(`place === "after"` 제외) 및 썸네일 클릭 시 `cs-gallery` 상세 이동.
- **기반 버그 수정 및 시험 틀 안정화**:
  - 한 프로젝트에 캐릭터·장소·화풍이 함께 있을 때 `@cs/location`·`@cs/style`과 `@cs/character`가 모두 `agentSummary` 최상위 키 `roles`를 내어 `"Two project summaries use the field roles."`가 나던 충돌을 `@cs/location` `location_roles`·`@cs/style` `style_roles`로 분리해 해결했다.
  - `vitest.config.ts`의 `integration` `maxWorkers`를 물리 코어 기준(`Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2)))`)으로 제한하고 `tests/integration/gallery-rig.ts`의 `openGallery`가 `[data-cs-chat]:visible` 대기를 포함하도록 보강했다.
- **검증 결과 (`띄워 확인`, 2026-12-03)**:
  - 단위 시험(`pnpm test`): 227개 파일, 3,160개 통과.
  - 전체 조합 시험(`pnpm test:integration`): 70개 파일 모두 통과(154개 통과, 6개 외부 환경 미설정 건너뜀. 신규 `tests/integration/cross-view-flow.test.ts` 2개 포함).
