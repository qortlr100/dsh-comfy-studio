# 7-0 단계 계획: 셸 내비게이션 통합·우측 에셋/기록 탭·홈 개편

## 목적

우측 패널의 에셋·기록 탭, URL 해시 동기화·브라우저 뒤로/앞으로·새로고침 복원, 화면 간 딥링크(`openView`)·전역 `Ctrl+Z`/`Ctrl+Shift+Z` 실행 취소/다시 실행, 홈 프로젝트 16:9 표지·마지막 편집 시간·기존 폴더 열기를 구현한다(`docs/PLAN_DRAMA.md` 7-0, DreamVerse `@dv/ui-shell`·`@dv/ui-asset-pool`·`@dv/ui-history` 커밋 `ec0ac62760` 기반).

## 구현 범위

### 1. 기존 폴더 채택·표지 요약 백엔드 (`@cs/asset`, `@cs/project`, `@cs/api`)

- **`@cs/asset` (`store.ts`, `index.ts`)**: `AssetFiles.forget(project)` 캐시·감시 해제 메서드 추가 및 `beforeRemoveProject` 훅 연결.
- **`@cs/project` (`record-store.ts`, `folders.ts`, `runner.ts`, `index.ts`)**: `inspectProjectDir`, `folders.adopt` (중복 제목 회피 및 `cwd` 일치 채팅 연결), `runner.recoverProject` (`running`/`stopping` 기록 복구), `csProject.adoptProject` 서비스 메서드.
- **`@cs/api` (`summaries.ts`, `wire.ts`, `index.ts`, `api.ts`)**: `summaries.ts` 타입 import를 `@cs/project/types`로 정정하고 `WireProjectCover`·`WireProjectSummary`를 `@cs/api/wire`로 재노출, `asset.items` 표지·`edited_at` 폴백 추가, `POST /api/cs/projects/open` 라우트 추가.

### 2. `@cs/ui-shell` 딥링크·URL 해시·실행 취소·우측 탭 시딩·홈 개편

- **`center-view.ts`·`contract.ts`·`service.ts`·`ids.ts`**: `CenterViewRequest`, `CenterViewProps` (`request`, `viewFields`, `setViewFields`), `ShellService.openView`/`viewFields`/`setViewFields`/`showRightTab`, `RIGHT_ASSETS_TAB_KIND`/`RIGHT_HISTORY_TAB_KIND`.
- **`url-hash.ts`·`store.ts`·`follow.ts`·`actions.ts`·`host.ts`·`index.ts`**: `#project=<id>&view=<view>&session=<id>&...` URL 해시 동기화, `popstate`/`hashchange`·새로고침 복원(해시 `#project=` 존재 시 `startupRestore` 비활성화, 빈 해시 시 홈 유지), 우측 탭 3종(`cs-chat`→`cs-right-assets`→`cs-right-history`) 시딩 및 `showRightTab`, `openView` 딥링크.
- **`undo-keys.ts`**: 페이지 전역 `Ctrl+Z`/`Ctrl+Shift+Z` (`Cmd` 포함) 실행 취소/다시 실행과 입력 요소·모달/메뉴·펼쳐진 모바일 드로어·비대화 패널 보호.
- **`ProjectFrame.tsx`·`Home.tsx`·`OpenProjectDialog.tsx`·`Center.module.css`·`strings.ts`**: 홈 프로젝트 카드 16:9 표지(`MediaThumb`)·상대 시각(`formatRelativeTime`)·"기존 폴더 열기" 대화상자, `ProjectFrame` 셸 스토어 `view`/`viewRequest`/`viewFields` 연결.

### 3. `@cs/ui-gallery`·`@cs/ui-history` 우측 탭 및 드래그·포커스 연동

- **`@cs/ui-gallery` (`RightAssetsTab.tsx`, `Grid.tsx`, `Gallery.tsx`, `index.ts`)**: 우측 `에셋` 탭(`cs-right-assets`, 2열 컴팩트 그리드, 드래그 `CS_ASSET_DRAG_MIME`, 클릭 시 가운데 `cs-gallery` 상세 열기), 가운데 그리드 드래그 MIME 적용 및 내부 드래그 시 파일 드롭 오버레이 억제.
- **`@cs/ui-history` (`RightHistoryTab.tsx`, `index.ts`)**: 우측 `기록` 탭(`cs-right-history`, 취소/다시 실행/시점 이동/`stale`/진행 취소) 추가 및 가운데 `cs-history`와 DOM 분리.

## 걸리는 규칙

- 브라우저 엔트리(`@cs/api/wire`, `@cs/project/types`)에 호스트 의존성을 두지 않는다.
- React 컴포넌트는 `ctx`·`fetch`·`useSyncExternalStore`를 직접 호출하지 않고 슬롯 `inject`와 `hooks` 옵저버블을 사용한다.
- `3-8` 모바일(`< 768px`)·터치(`pointer: coarse` 입력 `>= 16px`, `@media (hover: hover)`) 및 `fresh-browser.test.ts` 홈 진입 계약을 유지한다.
- `as` 단언 및 `!` 비널 단언 금지, 상대 경로 `.ts`/`.tsx` 확장자, CSS Modules + `--dsw-alias-*` 토큰, 한국어 UI 문자열(`strings.ts`).

## 결과 (2026-12-03)

- **`@cs/asset`·`@cs/project`·`@cs/api` 구현 완료**:
  - `AssetFiles.forget`과 `beforeRemoveProject` 훅 연결, `inspectProjectDir`·`ProjectFolders.adopt`·`Runner.recoverProject`·`CsProject.adoptProject` 추가(기존 `.comfy-studio/records.jsonl` 폴더 채택, 중복 제목 회피, `cwd` 일치 채팅 첨부, 중단 기록 복구).
  - `@cs/api` `summaries.ts` `@cs/project/types` 전환 및 `WireProjectCover`·`WireProjectSummary` `@cs/api/wire` 재노출, `asset.items` 표지 및 `edited_at` 폴백, `POST /api/cs/projects/open`과 `openProject` 핸들러 추가.
- **`@cs/ui-shell` 내비게이션·해시·실행 취소·홈·우측 탭 시딩 완료**:
  - `openView`·`viewFields`·`setViewFields`·`showRightTab` 추가, `#project=<id>[&view=...][&session=...][&<field>=...]` URL 해시 코덱(`url-hash.ts`)과 `popstate`/`hashchange`/새로고침/딥링크(첫 방문 브라우저는 해시 유무에 따라 홈 또는 지정 뷰로 진입) 연결.
  - 전역 `Ctrl+Z`/`Ctrl+Shift+Z`(`undo-keys.ts`)와 입력 요소·열린 모달/메뉴·모바일 열린 드로어·비대화 패널 가드 연결.
  - 프로젝트 세션마다 우측 탭 3종(`채팅` `cs-chat`, `에셋` `cs-right-assets`, `기록` `cs-right-history`) 시딩 및 `Home.tsx` 16:9 표지(`MediaThumb`)·상대 시각(`formatRelativeTime`)·`OpenProjectDialog.tsx` 추가.
- **`@cs/ui-gallery`·`@cs/ui-history` 우측 탭·드래그·포커스 완료**:
  - `@cs/ui-gallery`에 `RightAssetsTab`(`cs-right-assets`), `CS_ASSET_DRAG_MIME`/`CS_ASSET_KIND_DRAG_MIME` 드래그 데이터 설정, 내부 드래그 시 파일 드롭 오버레이 억제, `request.target.assetId` 상세 포커스 및 `request.take()` 소비 추가.
  - `@cs/ui-history`에 별도 `rightStore`와 `data-cs-right-history*` 마커를 쓰는 `RightHistoryTab`(`cs-right-history`) 추가.
- **검증 결과**:
  - 전체 점검(`pnpm format && pnpm check`): 브라우저 번들 12종(`bundled: none`), 워크스페이스 타입 검사 45개 프로젝트, `oxlint`, `prettier:check`, 단위 시험 224개 파일 3,140개 모두 통과.
  - 전체 조합 시험(`pnpm test:integration`): 69개 파일 모두 통과(152개 통과, 6개 외부 환경 미설정 건너뜀. 신규 `tests/integration/shell-navigation.test.ts` 2개 포함).
