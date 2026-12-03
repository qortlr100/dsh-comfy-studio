# Third-Party Notices

이 저장소가 다른 저장소에서 가져온 코드와 그 고지를 모은다. 코드를 가져올 때마다 출처(저장소, 커밋), 가져온 범위, 바꾼 것을 적고 라이선스 고지를 남긴다(`AGENTS.md` "꼭 지킬 것"). npm으로 설치해 쓰는 의존성은 여기 적지 않는다(`pnpm licenses list`로 본다).

## DreamVerse Harness

| 항목        | 값                                                                                           |
| ----------- | -------------------------------------------------------------------------------------------- |
| 저장소      | https://github.com/fastvideo-project/dreamverse-harness                                      |
| 커밋        | `ec0ac62760e3b7b2ba058941eaf6a15c3a16a3cf`                                                    |
| 라이선스    | MIT                                                                                          |
| 가져온 것   | `packages/dv/project/`의 `src/`, `tests/`, `CONTRACTS.md`. `packages/dv/api/`의 `src/` 가운데 `index.ts`, `api.ts`, `wire.ts`, `events.ts`, `summaries.ts`, `projects-admin.ts`. `packages/dv/models/`의 `src/index.ts`와 `src/types.ts`의 틀. `packages/dv/ffmpeg/`의 `src/index.ts`와 `tests/ffmpeg.spec.ts`. `packages/dv/asset-pool/`의 `src/index.ts` 가운데 저장소와 `asset.grab_still`·`asset.cut_segment` 부분, `src/types.ts`의 `Asset`. `packages/dv/audio-edit/`의 `src/index.ts`와 `tests/audio-edit.spec.ts`. `packages/dv/timeline/`의 `src/{types,reducer,export,index}.ts`와 단위 시험 시나리오, `@dv/api/src/summaries.ts`의 타임라인 표지 우선 로직. `packages/dv/canvas/`의 `src/`와 `packages/dv/ui-canvas/`의 `src/`(`shared.ts`, `layout.ts`, `agent-channel.ts`, `resize.ts`, `graph.ts`, `CanvasView.tsx`, `NodeCard.tsx`, `NodeEditor.tsx`, `AddMenu.tsx`). `packages/dv/ui-timeline/`의 `src/client/`(`timelines.ts`, `player.ts`, `track-clip-playback.ts`, `sound-playback.ts`, `filmstrip.ts`, `TimelineEditor.tsx`)와 `packages/dv/ui-kit/src/client/waveform.ts`. `packages/dv/chat-references/`의 `src/index.ts`와 `src/expand.ts`의 방식 |
| 이 저장소의 자리 | `packages/project/`(`@cs/project`). 시험은 `src/*.test.ts`와 `src/testing/`으로 옮겼다. `packages/api/`(`@cs/api`). `packages/catalog/`(`@cs/catalog`). `packages/ffmpeg/`(`@cs/ffmpeg`). `packages/asset/src/store.ts`·`packages/asset/src/video-ops.ts`(`@cs/asset`). `packages/audio-edit/`(`@cs/audio-edit`). `packages/timeline/`(`@cs/timeline`)과 `packages/api/src/summaries.ts`. `packages/canvas/`(`@cs/canvas`)와 `packages/ui-canvas/`(`@cs/ui-canvas`). `packages/ui-timeline/`(`@cs/ui-timeline`). `packages/chat-references/`(`@cs/chat-references`)와 `packages/asset/src/chat-attachments.ts` |
| 가져온 때   | 2026-11-27(단계 2-0), 2026-11-28(단계 2-2, 2-1, 3-0), 2026-11-29(단계 2-3b, 2-5), 2026-12-02(단계 6-0), 2026-12-03(단계 6-2, 7-2, 7-3) |

`packages/project/`에서 바꾼 것(상세는 `docs/archive/PLAN_2-0.md`):

- 이름: `@dv/project` → `@cs/project`, `dvProject` → `csProject`, 도구 접두사 `dv_` → `cs_`, 기록 디렉터리 `.dreamverse` → `.comfy-studio`, 인용 주소 `dv:` → `cs:`.
- dsh 0.2.2-rc.5에 맞춤: 세션 프로젝션 등록과 읽기, 턴 번호 읽기, 새 프로젝트 폴더의 기본 위치, 시험의 도구 실행 호출.
- 이 저장소의 코드 규칙: 지울 수 있는 TypeScript 문법만(생성자 매개변수 속성을 필드 선언으로 풀었다), Prettier, oxlint.
- 에셋 저장소가 등록되기 전에는 빈 저장소로 대신한다. 연산의 `label`은 문자열 하나다. 기록의 `surface` 값과 에이전트가 읽는 글에서 영상 제작 용어를 걷어냈다.
- 2-2에서 더한 것: 에셋 저장소의 읽기 쪽만 내주는 `assets()`. 입력 역할을 연산의 자기 열쇠에서만 찾는다(원본은 `constructor` 같은 이름을 아는 역할로 본다).
- 동작을 고친 곳 둘: 결정적 연산의 재사용은 입력의 역할과 역할 안의 순서까지 같을 때만 한다(원본은 에셋 목록을 정렬해 비교했다). `<기록>#<출력>`으로 가리킨 입력은 가리킨 기록도 생산자로 본다(원본은 에셋을 마지막으로 낸 기록만 봤다).

`packages/api/`에서 바꾼 것(상세는 `docs/archive/PLAN_2-2.md`):

- 이름: `@dv/api` → `@cs/api`, `dvApi` → `csApi`, 경로 `/api/dv/…` → `/api/cs/…`, `/dv/events` → `/cs/events`.
- 뺀 것: 에셋 가져오기 라우트(`asset-import.ts`), 스킬 묶음 업로드(`user-skills.ts`), 카탈로그 라우트와 스트림의 `models` 이벤트, 타임라인에 기대는 부분(프로젝트 요약의 표지, 상태의 에셋 목록). `projects-admin.ts`의 두 라우트는 `api.ts`에 합쳤다.
- 에셋은 `@dv/asset-pool` 대신 프로젝트 계층에 등록된 에셋 저장소에서 읽는다. 그러려고 `@cs/project`에 `assets()`를 더했다. 에셋 항목의 모양이 `{id, mime, name, url}`로 줄었다.
- 요청의 `surface`는 `chat` 또는 `view`다(원본은 `canvas`, `timeline`, `asset_pool`).
- 동작을 고친 곳: 이벤트 스트림은 Connection이 소유자로 받아들인 요청에만 열리고, Connection이 없으면 등록하지 않는다(원본은 Connection이 없으면 모든 요청에 연다). 플러그인이 내려가면 열린 스트림을 끝내고, 읽지 않는 클라이언트의 버퍼가 4MiB를 넘어도 끝낸다. 프로젝트 만들기는 한 번에 하나씩 처리한다(원본은 동시에 온 요청이 같은 제목을 받는다). 제목과 폴더 이름의 제어 문자와 200바이트 넘는 길이, 없는 폴더, 읽기 전용 연산의 실행은 400으로 거절한다(원본은 500이거나, 연산을 돌린 뒤 거절한다). 입력 역할은 `Map`으로 모은다.
- 시험은 옮기지 않고 새로 썼다. 원본의 시험은 여기에 없는 영상 컴포넌트로 상태를 만든다.
- 이 저장소의 코드 규칙: 지울 수 있는 TypeScript 문법만, Prettier, oxlint.

`packages/catalog/`에서 가져온 것과 바꾼 것(상세는 `docs/archive/PLAN_2-1.md`):

- 가져온 것은 틀이다: 서비스의 `register`·`get`·`list`·`onChanged`·`whileServing`과 요약을 만드는 방식(`catalog()` → `summary()`), 프리미티브마다의 타입 표(`PrimitiveTypes`)와 그것으로 항목의 타입을 정하는 방식.
- 이름: `@dv/models` → `@cs/catalog`, `dvModels` → `csCatalog`, `ModelEntry` → `CatalogEntry`, `ModelKey` → `CatalogKey`.
- 새로 정한 것: 열쇠(`primitive`, `provider`, `target`), `graph` 프리미티브의 요청·이벤트·사실·서버 조회, 항목의 `validate`·`run`·`resume`, 제출 거절(`RequestRejected`).
- 가져오지 않은 것: 작업 구분(`TaskMap`)과 작업 이름의 표시 글, 에이전트 도구(`dv_models_list`, `dv_models_get`)와 모델 고르기 스킬, 항목의 프롬프트 스킬, 대화별 모델 선택(`selection.ts`), 모델 적재 제어, 렌더 타이밍 읽기.
- 동작을 고친 곳: 열쇠의 부분에 `/`가 들어가도 서로 섞이지 않는다(원본은 `/`로 이어 붙인 글을 열쇠로 쓴다). 듣는 쪽이 던져도 등록과 다른 듣는 쪽이 그대로 간다(원본은 등록이 던진다). 요약은 닿지 못한 항목에 이유를 싣는다.
- 시험은 옮기지 않고 새로 썼다.

`packages/ffmpeg/`에서 바꾼 것(상세는 `docs/archive/PLAN_2-3b.md`):

- 이름: `@dv/ffmpeg` → `@cs/ffmpeg`, `dvFfmpeg` → `csFfmpeg`.
- 두 실행 파일의 경로는 설정에 없으면 `PATH`의 `ffmpeg`·`ffprobe`다(원본은 둘 다 필수다).
- 더한 것: 동시에 도는 프로세스 수의 한도(`concurrency`, 기본 2. 넘으면 차례를 기다린다), ffmpeg을 띄울 수 있는지 한 번 확인하는 `available()`.
- 동작을 고친 곳: ffprobe의 출력이 JSON이 아니면 `FfmpegError`로 거절한다(원본은 `SyntaxError`가 그대로 나간다). 출력은 타입 가드로 읽는다.
- 시험: 원본의 경우를 옮기고 가짜 실행 파일로 도는 경우를 더했다. 실제 ffmpeg이 필요한 경우는 ffmpeg이 없으면 건너뛴다.

`packages/asset/src/store.ts`와 `packages/asset/src/video-ops.ts`에서 가져온 것과 바꾼 것(상세는 같은 문서 및 `docs/archive/PLAN_6-0.md`):

- 가져온 것은 저장소와 영상 가공 연산(`asset.grab_still`, `asset.cut_segment`)이다: 바이트의 SHA-256을 id로 프로젝트 폴더에 두는 방식, 추가만 하는 색인, 다른 프로젝트 폴더에서 에셋을 찾는 방식, ffprobe로 크기와 길이를 덧붙이는 방식, 마지막 프레임 3단계 폴백과 H.264/AAC 구간 재인코딩.
- 이름: `@dv/asset-pool` → `@cs/asset`, 디렉터리 `.dreamverse/assets` → `.comfy-studio/assets`.
- 가져오지 않은 것: 연산(`asset.import`, `asset.place`), 캔버스에 기대는 부분, 인증 없는 날 라우트(`/dv/assets/<id>`). 나머지 연산, 리듀서, 라우트, 썸네일은 새로 썼다.
- 동작을 고친 곳: 파일로 받은 것은 전체를 메모리에 올리지 않고 조각으로 읽어 해시를 내며 복사한다. 색인의 줄은 스키마로 읽고 틀린 줄과 파일이 없는 줄은 건너뛴다. `asset.grab_still`·`asset.cut_segment`에는 현재 프로젝트 라이브러리·소유권·MIME 검사와 취소 시그널 처리를 추가했다.

`packages/audio-edit/`에서 가져온 것과 바꾼 것(`@dv/audio-edit` → `@cs/audio-edit`, 단계 `6-0`):

- 가져온 것: `audioedit.split`(디코드 뒤 `silencedetect` 1 ms 끝 여백 내부 무음 분할·`at` 시각 분할)과 `audioedit.speed`(`speed`·`duration_sec` 목표 길이 배속 조절), `Config`(`pauseDb`, `minPauseSec`), `cutsAtPauses` 로직과 단위 시험 시나리오.
- 바꾼 것: 서비스 이름을 `DvAudioEdit` → `CsAudioEdit`(`csAudioEdit`), 라벨을 한국어(`"오디오 분할"`, `"오디오 배속 조절"`)로 바꾸었다. `@cs/asset`에 직접 의존하지 않고 `ctx.csProject.assets()`를 통하며, 현재 프로젝트 라이브러리·소유권·`audio/` MIME 검사, `ffmpeg_unavailable` 실패 코드, `speed > 2` 구간을 `[0.5, 2.0]` 체인으로 쪼개는 `atempoChain`, `stderr` 대신 `ametadata=mode=delete` + `ametadata=mode=print` 메타데이터 파일(`parseSilenceMetadata`)을 통해 무음을 읽는 처리를 더했다.

`packages/timeline/`에서 가져온 것과 바꾼 것(`@dv/timeline` → `@cs/timeline`, 단계 `6-2`):

- 가져온 것: 다중 비디오/사운드 트랙(`0`번 최상단)·트랙 순서·클립/사운드 편집 22종 연산과 겹침/길이 검사·플레이스홀더 클립(`pendingInputRoles: ["clip"]`)·재실행 ID 단조 증가(`cl<N>`/`sd<N>`), 트랙 0 커버·하위 오디오 더킹·48 kHz 스테레오 AAC 믹싱 기반 `timeline.export` 설계, `@dv/api/src/summaries.ts`의 타임라인 첫 유효 클립 표지 우선 규칙.
- 바꾼 것: 서비스 이름을 `DvTimeline` → `CsTimeline`(`csTimeline`)로, 연산 라벨과 `@cs/ui-chat-cards` 삭제 제안 카드를 한국어로 바꾸었다. `@cs/ffmpeg` 샌드박스 제한(`-f concat`·`-f lavfi`·`movie`/`amovie` 금지)에 맞춰 흑백 캔버스(`color`), 무음 패드(`anullsrc`), 리사이즈/패딩(`scale`/`pad`), 다중 트랙 `overlay`, 믹싱을 모두 `-filter_complex` 그래프로 재구성하고 짝수 프레임 크기 반올림(`evenFrameDimension`)을 더했다. 자막 트랙(`subtitles`, `timeline.subtitle_set`/`subtitle_clear`, SubRip `.srt` 출력 및 선택 `burn_subtitles`), `clip_add`/`clip_replace`의 `inputs.clip` 지원, `timeline.delete`·`clip_remove`·`sound_remove`·`video_track_remove`·`sound_track_remove` 5종의 `agent: "propose"`, 상위 변경 `stale` 추적(`clipStaleBy`/`soundStaleBy`, `deriveInputs`), `cs:timeline/<id>` 멘션(`mention.ts`), `@cs/export` `timelines/` 내보내기 어댑터(`export.ts`)를 더했다. `timeline.place` 캔버스 노드는 `7-2`에서 얹는다.

`packages/canvas/`와 `packages/ui-canvas/`에서 가져온 것과 바꾼 것(`@dv/canvas` → `@cs/canvas`, `@dv/ui-canvas` → `@cs/ui-canvas`, 단계 `7-2`):

- 가져온 것: 캔버스 리듀서·격자 자동 배치(`freeRow`, `COLUMN`, `ROW`), 4종 캔버스 연산(`node_position`, `node_rename`, `node_remove`, `place`) 설계, 버전 겹침(`based_on`), 뷰포트 영속화(`/api/cs/canvas/layout`), `cs_canvas_read` 질의/응답 채널, 노드 크기 8방향 핸들 계산, SVG 계보 곡선, 버전 스트립·재실행·플로팅 에디터 및 `+ 추가` 메뉴 UI.
- 바꾼 것: `@cs/canvas`가 다른 기능 컴포넌트에 직접 의존하지 않도록 `registerMaker`·`registerPlaceable`·`registerAssetDeleter` 의존 역전 레지스트리로 분리하고 10개 기능 패키지에서 각자 등록했다. 엔티티 수정(`doc.*`, `char.*`, `loc.*`, `style.*`)이 기존 노드에 버전으로 쌓이도록 `item_id` 연속성을 더했고 `canvas.node_remove`는 에이전트에 `agent: "propose"`로 열었다. `@cs/ui-canvas`는 별도 SSE 스트림 대신 기존 `/cs/events` 단일 스트림(`CsApi.sendEvent` + `ShellService.subscribeStream("canvas_read")`)으로 합치고, 우측 에셋 탭 드래그·모바일 1손가락 패닝·핀치 줌·dsh 디자인 토큰(`--dsw-alias-*`)과 한국어 문구에 맞췄다.

`packages/ui-timeline/`에서 가져온 것과 바꾼 것(`@dv/ui-timeline` + `@dv/ui-kit/src/client/waveform.ts` → `@cs/ui-timeline`, 단계 `7-3`):

- 가져온 것: 동기화 프리뷰 재생(`useTimelinePlayer`, `useTrackClipPlayback`, `useSoundPlayback`, `useFilmstrips`), Web Audio 파형 디코드/재시도(`peakEnvelope`, `clipPeaks`, `useAudioEnvelope`), 트랙·클립·사운드 배치 계산(`placeClips`, `placeSounds`, `topClipAt`, `coveredClips`, `trackRows`, `snapStart`, `trackGain`), 드래그 이동·스냅·트림·분할 편집 상호작용.
- 바꾼 것: 타임라인 선택을 URL 해시 `viewFields.timeline`에 연동하고, `@cs/timeline`의 백그라운드 `timeline.export` 상태/진행률·SRT 출력·`burn_subtitles`·인라인 자막 패널·프레임 자막 오버레이·`superseded` 새 버전 교체·`stale` 수락을 더했다. `<style>` 문자열·`--dv-*` 변수·`window.confirm`·렌더 중 ref 쓰기·effect 동기 `setState`를 모두 걷어 내고 CSS Modules(`--dsw-alias-*`), `ConfirmDialog`, `MediaPickerDialog`, `CiteButton`, 한국어 문구로 다시 작성했다.

`packages/chat-references/`와 `packages/asset/src/chat-attachments.ts`가 본으로 삼은 것(상세는 `docs/archive/PLAN_2-5.md`):

- 파일을 옮기지 않고 다시 썼다. 본으로 삼은 것은 `packages/dv/chat-references/src/`의 방식이다: `agent/pre-step`에서 사용자 메시지의 인용을 풀어 user 역할 메시지 하나를 덧붙이는 것, 채팅 첨부를 프로젝트의 에셋으로 들이고 그 세션의 도구 호출을 기다리게 하는 것.
- 바꾼 것: 종류마다의 설명을 한 패키지가 다 하지 않고 프로젝트 계층의 등록 자리에 주인이 꽂는다. 첨부 가져오기는 에셋 기능 컴포넌트가 하고, 세션 이벤트가 아니라 pre-step에서 시작해 그 스텝이 끝나기를 기다린다.
- 가져오지 않은 것: 캔버스에 놓기, 클립·타임라인·버전 종류.

`packages/ui-shell/`이 본으로 삼은 것(상세는 `docs/archive/PLAN_3-0.md`):

- 파일을 옮기지 않고 다시 썼다. 본으로 삼은 것은 `packages/dv/ui-shell/src/client/`의 `actions.ts`(프로젝트를 열 때 세션을 고르는 규칙, dsh의 목록이 준비되기를 기다리는 방식), `Center.tsx`(주 세션의 프로젝트를 따라 열린 프로젝트를 정하는 규칙, 채팅 탭을 여는 다시 시도), `tabs.tsx`(채팅 탭이 Factory 슬롯을 그리는 방식과 대화 단계의 계산), `Navigator.tsx`(프로젝트와 세션의 나무), `notice.tsx`(실패 알림), `slot-tabs.ts`(자식 슬롯의 항목을 탭으로 읽는 방식)다.
- 가져오지 않은 것: 포크 전용 이벤트에 기대는 입구 채팅, URL 해시 미러, 테마, 문구 바꾸기, 숨김 목록.

DreamVerse Harness는 DeepSeek Harness의 포크이고, 가져온 코드의 저작권 표기는 아래 두 줄이다.

```
MIT License

Copyright (c) 2026 FastVideo Team, Hao AI Lab
Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
