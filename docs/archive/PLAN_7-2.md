# 7-2 단계 계획: 캔버스 데이터 계층과 화면 (`@cs/canvas`, `@cs/ui-canvas`)

## 목적

대본·콘티 문서(`document`), 캐릭터·장소·화풍 레퍼런스(`character`, `location`, `style`), 에셋(`asset`), 생성 샷·이미지·블렌더·대사 음성(`generation`, `image`, `blender`, `speech` — `based_on` 재촬영은 같은 노드의 `v1..vn` 버전으로 묶임), 타임라인(`timeline`)이 에셋·계보 흐름선으로 이어지는 시각 작업대(`@cs/canvas`, `@cs/ui-canvas`)를 구현한다(`docs/PLAN_DRAMA.md` 7-2, `docs/ROADMAP.md` 7-2).

## 구현 범위

### 1. 호스트 데이터 계층 (`packages/canvas`, `@cs/canvas`)

- **서비스**: `CsCanvas`(`ctx.csCanvas`, `static inject = ["csProject"]`). 다른 기능 컴포넌트의 연산을 이름으로 알지 않고 `registerMaker`, `registerPlaceable`, `registerAssetDeleter`로 역전 등록을 받는다.
- **클라이언트 안전 타입 (`@cs/canvas/types`)**: `@cs/project/types`의 `ComponentStates`를 `canvas?: CanvasState`로 보강한다. Node 전용 모듈이나 `@deepseek-ai/dsh-brand` 값 import 없이 `import type`만 사용한다.
- **리듀서(`canvasReducer`)**:
  - 열 기반 자동 초기 배치(`freeRow`, 6행 초과 시 오른쪽 하위 열 전개, 타임라인 등 선언 크기 회피).
  - `based_on` 기반 버전 묶기(진행 중·완료·실패 기록 모두 포함, 출력 에셋 소유 갱신).
  - 상태 엔티티(`doc`, `char`, `loc`, `style`)의 후속 편집이 기존 캔버스 노드에 새 버전으로 합쳐지고, 엔티티/에셋 삭제 시 캔버스 노드도 정리되는 규칙.
  - `canvas.place` 통한 에셋(`asset`) 및 기존 엔티티(`document`, `character`, `location`, `style`, `timeline`) 멱등 배치(지정 좌표 지원).
  - `canvas.node_position`, `canvas.node_rename`(`renameOperation`이 있는 타임라인 등은 거부), `canvas.node_remove`.
  - `mentions`(배치 에셋) 및 `agentSummary`(`{ canvas, canvas_more? }`, 빈 경우 `{}`).
- **연산**:
  - `canvas.node_position`(`cs_canvas_node_position`, `agent: "run"`)
  - `canvas.node_rename`(`cs_canvas_node_rename`, `agent: "run"`)
  - `canvas.node_remove`(`cs_canvas_node_remove`, **`agent: "propose"`** — 사용자 확인 뒤 실행)
  - `canvas.place`(`cs_canvas_place`, `agent: "run"` — 에셋 또는 `document`/`character`/`location`/`style`/`timeline` 배치)

### 2. 기존 기능 컴포넌트 생산자 등록

`@cs/document`, `@cs/character`, `@cs/location`, `@cs/style`, `@cs/asset`, `@cs/generation`, `@cs/image`, `@cs/blender`, `@cs/speech`, `@cs/timeline`이 `ctx.inject(["csCanvas"], ...)` 안에서 각각 `Maker` / `Placeable` / `AssetDeleter`를 등록한다.

### 3. 단일 SSE 스트림 확장 (`@cs/api`, `@cs/ui-shell`)

- `docs/CONVENTIONS.md`의 "추가 `EventSource` 없이 단일 스트림 유지" 규칙에 따라 `CsApi.sendEvent(projectId, event, data)`와 `ShellService.subscribeStream(event, listener)`를 추가한다.
- `@cs/ui-canvas`의 `cs_canvas_read` 질의는 `/cs/events?project=<id>` 스트림으로 브라우저에 전달되고, 브라우저는 `csShell.api.post("/api/cs/canvas/agent/answer", ...)`로 응답한다.

### 4. 캔버스 UI와 호스트 도구 (`packages/ui-canvas`, `@cs/ui-canvas`)

- **호스트 절반**:
  - `/api/cs/canvas/layout`(`GET`/`POST`): `<project>/.comfy-studio/canvas-layout.json`에 뷰포트(`{ x, y, zoom }`) 저장(히스토리 밖).
  - `cs_canvas_read` 도구: 열린 캔버스 카드 목록·좌표·크기·표시 버전 조회(서브에이전트 및 미열림 상태 구분 안내).
- **브라우저 절반(`cs.center.view`, `id: "cs-canvas"`, `order: 5`, 이름 `"캔버스"`)**:
  - 팬·줌 표면(휠·핀치·1손가락 터치 패닝·2손가락 핀치 줌·`touch-action: none`·줌 도구 모음).
  - 종류별 카드(`MediaThumb`, 문서 미리보기, 레퍼런스 태그/프로필, 음성 파형/텍스트 요약, 미니 타임라인) 및 진행률 표시.
  - SVG 계보·사용 연결선(선택 노드 상위 소스 강조 및 나머지 흐림).
  - 버전 스태킹(뒤쪽 겹침 프레임·`v2`/`v3` 표식·새 결과 점) 및 `stale` 경고 테두리·`"갱신 필요"`·`"그대로 쓰기"`.
  - 더블클릭 플로팅 에디터(이동·크기 조절, 버전 스트립, `"같은 설정 재실행"`, `"채팅에 인용"`, `"화면에서 열기"`, 삭제).
  - 8방향 리사이즈 핸들, `F2`/우클릭 이름 바꾸기, `Delete`/`Backspace` 확인 창(`ConfirmDialog`) 삭제.
  - 우측 `에셋` 탭(`cs-right-assets`) 및 OS 파일 드래그 앤 드롭 배치, `+ 추가` 메뉴.

### 5. 채팅 카드·기록 점프·번들·고지

- `@cs/ui-chat-cards`·`@cs/ui-history`: `canvas.place`, `canvas.node_position`, `canvas.node_rename` 클릭 점프 및 `canvas.node_remove` 제안 요약 지원.
- `@cs/bundle`: `@cs/canvas`, `@cs/ui-canvas` 추가.
- `THIRD_PARTY_NOTICES.md`: DreamVerse(`ec0ac62760`) `@dv/canvas`·`@dv/ui-canvas` MIT 고지 및 변경점 기록.

## DreamVerse(`ec0ac62760`) 대비 변경점

1. **추가 `EventSource` 미생성**: 별도 `/api/dv/canvas/agent` SSE 연결을 열지 않고 기존 `/cs/events` 스트림의 `canvas_read` 이벤트와 `/api/cs/canvas/agent/answer`를 사용한다.
2. **안전한 삭제 제안**: `canvas.node_remove`에 `agent: "propose"`를 적용해 에이전트 호출은 제안 카드로 승인을 받는다.
3. **엔티티 개정 단일 노드 유지 및 통합 배치 `canvas.place`**: DreamVerse의 `asset.place`/`timeline.place` 분산 대신 `canvas.place` 하나로 에셋·문서·레퍼런스·타임라인을 배치하고, `item_id`를 추적해 `doc.update`·`char.update` 등 후속 수정이 같은 노드의 버전으로 쌓이게 한다.
4. **스타일 규칙 준수**: `<style>` 문자열 주입과 `--dv-*` 변수 대신 CSS Modules(`*.module.css`)와 DSH `--dsw-alias-*` 토큰, `oxlint` 무단언(`as`/`!` 금지) 규칙을 따른다.

## 검증 계획

- 단위 시험: `@cs/canvas`(`reducer.test.ts`, `operations.test.ts`), `@cs/api`(`events.test.ts`), `@cs/ui-shell`(`project-feed.test.ts`), `@cs/ui-canvas`(`shared.test.ts`, `layout.test.ts`, `agent-channel.test.ts`, `graph.test.ts`, `resize.test.ts`, `rerun.test.ts`, `agent-bridge.test.ts`, `actions.test.ts`), `@cs/ui-chat-cards`, `@cs/ui-history`.
- 정적 검사: `pnpm format && pnpm check`(번들 `bundled: none`, 타입 검사, `oxlint`, Prettier, 단위 시험).
- 조합 시험: `tests/integration/canvas.test.ts` 및 전체 `pnpm test:integration` 통과 확인.

## 결과 (2026-12-03)

- **호스트 데이터 계층 (`@cs/canvas`, `packages/canvas`) 완료**:
  - `CsCanvas`(`ctx.csCanvas`, `static inject = ["csProject"]`)와 `canvasReducer`·4종 연산(`canvas.node_position`, `canvas.node_rename`, `canvas.node_remove`(`agent: "propose"`), `canvas.place`)을 구현하고 10개 기능 컴포넌트(`document`, `character`, `location`, `style`, `asset`, `generation`, `image`, `blender`, `speech`, `timeline`)에서 역전 등록(`registerMaker`/`registerPlaceable`/`registerAssetDeleter`)을 연결했다.
  - 상태 엔티티 후속 편집이 같은 `item_id` 노드에 버전으로 병합되고 `based_on`·삭제 연쇄 정리·`mentions`·`agentSummary`(`canvas`, `canvas_more`)를 계산한다.
- **단일 SSE 확장 (`@cs/api`, `@cs/ui-shell`) 및 호스트 도구 (`@cs/ui-canvas`) 완료**:
  - `CsApi.sendEvent`와 `ShellService.subscribeStream("canvas_read", ...)`로 추가 `EventSource` 없이 `/cs/events` 스트림 위에서 `cs_canvas_read` 질의를 브라우저에 전달하고 `/api/cs/canvas/agent/answer`로 회신한다(서브에이전트 깊이 검증 및 캔버스 미열림 즉시 실패 처리 포함).
  - `/api/cs/canvas/layout`(`GET`/`POST`)로 프로젝트별 `<project>/.comfy-studio/canvas-layout.json` 뷰포트 상태를 저장·복원한다.
- **캔버스 UI (`@cs/ui-canvas/src/client`) 및 카드·기록·번들 연동 완료**:
  - `cs.center.view`(`id: "cs-canvas"`, `order: 5`, `"캔버스"`)를 등록하고 팬·줌 표면(휠·핀치·터치 패닝/핀치 줌), 종류별 노드 카드, SVG 계보/사용 간선 및 상위 소스 강조, 버전 스태킹(`v1..vn` + 새 결과 점), `stale` 배지/`"그대로 쓰기"`, 더블클릭 플로팅 에디터(`"같은 설정 재실행"`·`"채팅에 인용"`·`"화면에서 열기"`·삭제), 8방향 리사이즈, `F2`/우클릭 이름 변경, `ConfirmDialog` 삭제, 우측 `에셋` 드래그/OS 파일 드롭/추가 메뉴를 CSS Modules + DSH `--dsw-alias-*` 토큰으로 구현했다.
  - `@cs/ui-chat-cards`·`@cs/ui-history`의 `canvas.*` 점프·요약과 `@cs/bundle`(`packages/bundle/cordis.patch.yml`), `THIRD_PARTY_NOTICES.md` DreamVerse 고지를 반영했다.
- **검증 결과 (`띄워 확인`, 2026-12-03)**:
  - `pnpm format && pnpm check`: `13`개 브라우저 번들 빌드(`@cs/ui-canvas: 161207 bytes, bundled: none`), 타입 검사, `oxlint`(0 경고·0 오류), Prettier, 단위 시험 238개 파일·3,193개 통과(`@cs/ui-canvas` 9개 파일 19개, `@cs/ui-chat-cards`·`@cs/ui-history` 8개 파일 99개 포함).
  - 전체 조합 시험(`pnpm test:integration`): 71개 파일 모두 통과(156개 통과, 6개 외부 환경 미설정 건너뜀 — 신규 `tests/integration/canvas.test.ts` 데스크톱·가짜 LLM·모바일 다크 테마 터치 패닝 포함).
