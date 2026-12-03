# 7-3 단계 계획: 멀티트랙 타임라인 에디터 화면 (`@cs/ui-timeline`)

## 목적

`6-2` 단계에서 만든 `@cs/timeline` 서버 계층을 시각적으로 편집·재생·내보내기하는 가운데 주 작업대 `@cs/ui-timeline`을 구현하고, 갤러리(`@cs/ui-gallery` `"타임라인에 넣기"`), 캔버스(`@cs/ui-canvas` `"화면에서 열기"`), 채팅 카드·기록(`@cs/ui-chat-cards`, `@cs/ui-history`) 점프를 연결한다(`docs/PLAN_DRAMA.md` 7-3, `docs/ROADMAP.md` 7-3).

## 구현 범위

### 1. 신규 패키지 (`packages/ui-timeline`, `@cs/ui-timeline`)

- **호스트 절반 (`src/index.ts`)**: 다른 UI 화면과 같이 `export const name = "cs-ui-timeline"`과 빈 `apply`를 두고(호스트 상태는 `@cs/timeline`과 `@cs/api`가 처리), 브라우저 번들 `lib/client.js`를 내보낸다.
- **브라우저 절반 (`src/client/`)**: `cs.center.view` 슬롯에 `id: "cs-timeline"`, `order: 10`, 라벨 `"타임라인"`으로 등록한다(갤러리는 `order: 15`로 조정해 `캔버스(5) → 타임라인(10) → 갤러리(15)` 순서를 유지한다).
- **순수 모델·기하 계산 (`timelines.ts`)**:
  - `placeClips`, `placeSounds`: 클립/사운드 배치(실제 길이, `in_sec`/`out_sec`, 플레이스홀더 상태 `rendering`/`failed`, `stale`/`superseded` 판정, 썸네일/미리보기 URL).
  - `topClipAt`, `coveredClips`, `trackRows`, `trackGain`, `snapStart`, `clampClipStart`, `clampTrimStart`, `clampTrimEnd`, `activeSubtitlesAt`, `exportStatusOf`, `rulerTicks`, `readTimelineRequest`.
- **상단 동기화 프리뷰 플레이어 (`player.ts`, `track-clip-playback.ts`, `sound-playback.ts`)**:
  - 최상위 활성 비디오 트랙의 `<video>`와 음소거되지 않은 사운드 트랙 `<audio>`를 `requestAnimationFrame` 재생 헤드에 맞춰 동시 재생.
  - 트랙 음소거 및 `-40..0 dB` 게인(`trackGain`) 반영, 재생 속도 순환(`0.5×`, `1×`, `1.5×`, `2×`), `-5s`/`+5s` 건너뛰기, 자막 오버레이(`activeSubtitlesAt`), 전체화면.
- **하단 멀티트랙 에디터 (`TimelineView.tsx`, `TimelineEditor.tsx`, `SubtitlePanel.tsx`, `filmstrip.ts`, `waveform.ts`, `AudioWaveform.tsx`)**:
  - **타임라인 탭**: 새 타임라인 생성, 더블클릭/메뉴 이름 바꾸기, `ConfirmDialog` 삭제, URL 해시(`viewFields.timeline`) 동기화, `CiteButton`(`@[이름](cs:timeline/<id>)`).
  - **툴바**: 재생 헤드 분할(`clip_split`/`sound_split`), 선택 항목 삭제(바로 삭제하고 `Ctrl+Z`로 되돌린다), 클립 교체(`MediaPickerDialog`), 트랙 추가(`비디오` / `오디오`), 비디오 트랙 순서 조정 팝오버, 자막 패널 토글, `stale`/`superseded` 배너(`그대로 쓰기` `acceptStale` / `새 버전으로 교체`), `자막 입히기` 토글, `내보내기`(`timeline.export` 백그라운드 상태 추적, 플레이스홀더 존재 시 사유 안내 및 비활성화, 완료 시 MP4 갤러리 열기·다운로드·SRT 다운로드 링크), 확대/축소 슬라이더(`5..200 px/s`)·전체 맞춤.
  - **비디오/오디오 트랙과 클립**: 트랙 머리글(음소거, `-40..0 dB` 볼륨 팝오버, 트랙 이름 바꾸기, 트랙 삭제(비어 있지 않은 트랙만 `ConfirmDialog`), `+` 미디어 추가/업로드), 포인터 드래그 이동(인접 클립 끝/재생 헤드/`0s` 스냅 및 트랙 간 이동), 양끝 트림 핸들(반대쪽 `in_sec`/`out_sec` 보존), 필름스트립 타일, 플레이스홀더(진행 중/실패 빗금), `stale` 테두리, Web Audio API 파형(`OfflineAudioContext` 디코드·재시도·폴백), 우측 `에셋` 탭(`CS_ASSET_DRAG_MIME`) 및 OS 파일 드래그 앤 드롭.
  - **자막 편집 패널**: 현재 재생 헤드 위치에 자막 추가, 화자·시작·끝·대사 편집 및 저장(`timeline.subtitle_set`), 전체 비우기(`ConfirmDialog` → `timeline.subtitle_clear`), 타임라인 자막 띠 클릭 포커스.
  - **키보드 단축키**: `Space`(재생/일시정지), `J`/`L`(`-5s`/`+5s`), `ArrowLeft`/`ArrowRight`(`±0.1s`, `Shift` 시 `±1s`), `S`(분할), `Delete`/`Backspace`(삭제), `Escape`(팝오버/선택 해제).

### 2. 다른 화면·번들 연동

- **`@cs/ui-gallery`**: `GALLERY_VIEW_ORDER = 15`, 비디오/오디오 에셋 상세 칸에 `"타임라인에 넣기"` 버튼 추가(`csShell.openView("cs-timeline", { insertAssetId, assetKind })`).
- **`@cs/ui-canvas`**: `targetForNode`의 타임라인 노드 `screen`을 `{ viewId: "cs-timeline", target: { timelineId: node.itemId } }`로 연결(`"화면에서 열기"` 동작).
- **`@cs/ui-chat-cards` · `@cs/ui-history`**: `timeline.*` 연산 기록·제안 카드 클릭 시 `cs-timeline`(완료된 `timeline.export` 출력 에셋은 `cs-gallery` 상세)으로 점프.
- **`@cs/bundle` · `THIRD_PARTY_NOTICES.md`**: `package.json`·`cordis.patch.yml`에 `@cs/ui-timeline`(`id: cs-ui-timeline`) 등록, DreamVerse `@dv/ui-timeline`·`@dv/ui-kit/src/client/waveform.ts` MIT 고지 및 변경점 기록.

### 3. 디자인·코드 규칙

- CSS Modules(`*.module.css`)와 `--dsw-alias-*` 토큰, `@cs/ui-kit`(`ConfirmDialog`, `CiteButton`, `EmptyState`, `IconButton`, `MediaPickerDialog`, `Slider`, `Spinner`, `cx`)와 dsh 기본 부품만 사용한다(`window.confirm`, `<style>` 문자열, `--dv-*`, `as`, `!`, `ref.current` 렌더 중 읽기/쓰기, `useEffect` 동기 `setState` 금지).
- 모든 UI 문구는 `strings.ts`의 한국어로 둔다.

## 검증 계획

- **단위 시험**: `@cs/ui-timeline`(`timelines.test.ts`, `waveform.test.ts`, `actions.test.ts`), `@cs/ui-gallery`(`actions.test.ts`), `@cs/ui-canvas`(`graph.test.ts`), `@cs/ui-chat-cards`(`jump.test.ts`), `@cs/ui-history`(`jump.test.ts`).
- **정적·번들 검사**: `pnpm format && pnpm check`(브라우저 번들 `bundled: none`, `tsc`, `oxlint` 경고·오류 0, `prettier --check`, 전체 단위 시험 통과).
- **조합 시험**: 실제 `ffmpeg`와 브라우저를 띄운 `tests/integration/timeline-view.test.ts`(갤러리 `"타임라인에 넣기"`, 우측 에셋 드롭, 클립 이동/스냅/트림/분할, 사운드 추가 및 볼륨 `-6 dB`, 자막 저장 및 프리뷰 오버레이, `timeline.export` 완료 MP4/SRT 확인, 채팅 인용, 라이트/다크 콘솔 오류 0건) 및 전체 `pnpm test:integration` 통과.

## 완료 기록 (2026-12-03, 띄워 확인)

- **번들**: `@cs/ui-timeline` `lib/client.js` 270,219 bytes, `bundled: none`. `@cs/ui-shell` 168,050 bytes.
- **정적·단위**: `pnpm format && pnpm check` 통과(`tsc`, `oxlint` 0건, `prettier --check`). 단위 시험 241개 파일·3,206개 통과. 파형의 순수 계산(`peakEnvelope`, `clipPeaks`)은 React 없이 시험하도록 `waveform-peaks.ts`로 나눴다.
- **조합**: `tests/integration/timeline-view.test.ts`(갤러리 `"타임라인에 넣기"`, 우측 에셋 드롭 비디오·오디오, 분할 뒤 트림, 이동, 사운드 트랙 `-6 dB`, 자막 저장·오버레이, `timeline.export` MP4·SRT, 채팅 인용, `emulateMedia` 라이트·다크, `session.issues` 0건) 통과. 전체 `pnpm test:integration` 72개 파일·157개 통과·6개 건너뜀.
- **계획 밖의 수정**: 전체 조합 시험에서 `gallery-rig.ts`의 `openGallery`가 프로젝트를 연 직후 탭을 누르면 채팅이 뜨지 않는 경합이 드러났다. 원인은 `selectView`·`openView`가 매번 `host.leavePage()`(`layout.selectPanel(null)`)를 불러 dsh의 `openWorkspace`를 취소한 것이다. `ShellHost.leaveOpenPage`(dsh 페이지가 열려 있을 때만 닫는다)를 더해 두 동작이 이것을 쓰게 했다(`packages/ui-shell/src/client/host.ts`, `actions.ts`, 단위 시험 하나).
- **리뷰 반영(PR #69)**: 볼륨 팝오버를 지연 기록(180 ms) 안에 닫아도 마지막 값을 바로 기록한다(`writeVolume`). 자막 저장이 끝나기 전에 고친 내용은 저장 응답이나 서버의 새 목록이 덮지 않고, 저장 안 된 상태로 남는다(편집 리비전 비교).
- **리뷰 반영 2**: 타임라인을 만든 뒤 이어지는 호출(사운드 넣기·이름 바꾸기)은 그 사이 프로젝트가 바뀌었으면 멈춘다. 자막 행은 시각과 무관한 자체 키를 가져, 시작 시각을 입력하는 동안 행이 다시 만들어지지 않는다.
- **리뷰 반영 3**: 프리뷰가 내보내기와 같게 들리도록, 재생 끝은 비디오의 끝(내보내기가 믹스를 자르는 곳)이고 마지막 클립 뒤로 넘어간 사운드는 그곳에서 멈춘다(사운드만 있는 타임라인은 사운드 끝까지). 트랙 볼륨 `-40 dB`도 내보내기의 `volume=-40dB`처럼 작게 들리며, 무음은 음소거 버튼만 만든다.
- **리뷰 반영 4**: 보이는 비디오가 버퍼링으로 재생 헤드를 붙잡는 동안 사운드도 멈춘다(`TimelinePlayer.stalled`). 다시 움직이면 사운드가 같은 위치에서 이어진다.
