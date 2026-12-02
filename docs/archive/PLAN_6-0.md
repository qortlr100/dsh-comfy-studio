# 6-0 — 영상 프레임 추출·구간 컷 및 오디오 가공 (`@cs/asset` + `@cs/audio-edit`)

연속 샷(I2V) 제작에 필요한 영상 스틸 프레임 추출·구간 컷 연산(`asset.grab_still`, `asset.cut_segment`)을 `@cs/asset`에 추가하고, 대사 오디오 무음 분할·피치 유지 배속 조절을 맡는 `@cs/audio-edit`(`audioedit.split`, `audioedit.speed`)를 DreamVerse(`@dv/audio-edit`, 커밋 `ec0ac62760`)에서 이식한다.

읽을 것: `docs/PLAN_DRAMA.md` ("6-0 영상 프레임 추출·구간 컷 및 오디오 가공"), `docs/DREAMVERSE.md`, `docs/ARCHITECTURE.md`, `docs/CONVENTIONS.md`, `THIRD_PARTY_NOTICES.md`, `packages/asset/src/*`, `packages/ffmpeg/src/index.ts`, `packages/media/src/*`.

## 지금의 동작

1. `@cs/asset`에는 업로드·검토·폴더·태그·삭제·목록 연산 9종만 있고, 생성되거나 가져온 영상에서 첫/마지막/특정 시각 PNG 프레임을 뽑아 다음 샷 입력으로 쓰거나 영상의 원하는 구간을 재인코딩해 새 클립으로 자르는 연산이 없다.
2. 대사나 효과음 오디오를 무음 구간 기준으로 나누거나(`silencedetect`), 타임라인 샷 길이에 맞춰 피치를 유지한 채 배속(`atempo`)을 조절하는 기능 컴포넌트가 없다.
3. `@cs/ffmpeg` 서비스(`ctx.csFfmpeg`)는 이미 확장자 숨김 링크, `-protocol_whitelist file`, `-format_whitelist`, `-max_pixels`, 동시성 제한(`concurrency`)과 `available()`/`probe()`/`run()`을 제공한다.

## 설계

### 1. `@cs/asset` 확장 (`packages/asset`)

- **새 연산·레이블 (`types.ts`, `strings.ts`)**:
  - `ASSET_OPERATIONS.grabStill = "asset.grab_still"` (한국어 레이블 `"스틸 프레임 추출"`), `ASSET_OPERATIONS.cutSegment = "asset.cut_segment"` (`"영상 구간 자르기"`).
  - `StillAt = "first" | "last" | number`, 보고 타입 `AssetStillReport`, `AssetSegmentReport`.
- **`packages/asset/src/video-ops.ts` + `operations.ts` + `index.ts`**:
  - `OperationDeps`에 선택 `ffmpeg?: () => AssetFfmpeg | undefined`와 `pathIn?: (project: ProjectId, asset: AssetId) => string | null`을 추가하고 `CsAsset`이 `ctx.get("csFfmpeg")`와 `this.files.pathIn(...)`을 연결한다.
  - **보안·소유권 검사(`precondition`)**: `inputsOf(request, state, "video")`가 정확히 1개인지, `requireInLibrary`로 현재 프로젝트 라이브러리에 속하는지, `deps.entry(video)`의 MIME이 `video/`로 시작하는지 검증해 미소유·타 프로젝트·비영상 입력을 기록 전에 거절한다(`invalid_inputs`).
  - **`asset.grab_still` (`cs_asset_grab_still`)**:
    - `agent: "run"`, `deterministic: true`, `resource: "cpu"`, 입력 `video`, 출력 `still` (`image/png`).
    - `params.at`: 생략 시 `"last"`. `"first"`, `"last"`, 유한 숫자 `>= 0`, 또는 음이 아닌 유한 숫자 문자열만 허용한다.
    - `"first"` 또는 초 지정 시 `-ss <at>`와 `-frames:v 1`로 PNG를 뽑는다.
    - `"last"`는 컨테이너 헤더 길이가 부정확하거나 fragmented MP4인 경우까지 대비해 `ffprobe`의 `videoDurationSec ?? durationSec` 기준 `-ss max(0, dur - 0.1) -update 1` → `-sseof -1 -update 1` → 전체 디코드(`-an -update 1`) 순으로 폴백한다(사용자 취소 `stopped`와 형식 차단 `not_allowed`는 즉시 중단).
  - **`asset.cut_segment` (`cs_asset_cut_segment`)**:
    - `agent: "run"`, `deterministic: true`, `resource: "cpu"`, 입력 `video`, 출력 `segment` (`video/mp4`).
    - `params`: `in_sec`, `out_sec` (유한 숫자, `0 <= in_sec < out_sec`, 최소 1ms 차이).
    - 프레임 정확도를 위해 `-i {{in:0}}` 뒤에 `-ss`·`-to`를 두고 H.264(`libx264`, `-preset veryfast`, `-pix_fmt yuv420p`) + AAC(`-map 0:v:0 -map 0:a? -c:a aac -movflags +faststart`)로 재인코딩한다.
    - 출력 `segment.mp4`를 `ffprobe`해 비디오 스트림(`width`, `height`)이 없으면 영상 끝을 지난 구간이므로 저장소에 넣지 않고 `OperationFailure("operation_failed", ...)`로 끝낸다.

### 2. `@cs/audio-edit` 신규 패키지 (`packages/audio-edit`, 서비스 `ctx.csAudioEdit`, 번들 행 `cs-audio-edit`)

- **의존 경계**: 상태 조각·리듀서 없이 `ctx.csProject`에 컴포넌트 `"audioedit"`와 연산 2종을 등록한다. 에셋 저장소 조회는 `ctx.csProject.assets()`(`has`, `get`, `path`)를 쓰고 `@cs/asset`에 직접 의존하지 않으며, `ctx.get("csFfmpeg")`로 `@cs/ffmpeg`를 사용한다.
- **Config**: `pauseDb` (기본 `-35` dB), `minPauseSec` (기본 `0.3` 초).
- **보안·소유권 검사(`precondition`)**: `audio` 입력이 단일 에셋인지, 현재 프로젝트 소유(`state.components.asset?.items` 또는 `created_by` 또는 `assets.path(asset, projectId)`)인지, MIME이 `audio/`인지 확인한다. 에이전트 값은 유한 숫자와 숫자 배열만 받으며 필터 식에는 검증·바운드된 숫자만 삽입한다.
- **`audioedit.split` (`cs_audioedit_split`)**:
  - `agent: "run"`, `deterministic: false`, `resource: "cpu"`, 입력 `audio`, 출력 `piece` (`audio/wav`, `pcm_s16le`).
  - `pieces` (`2..100` 정수) 또는 `at` (`1..99`개, `> 0`, 1ms 반올림 오름차순) 중 정확히 하나만 받는다.
  - 컨테이너 길이 오차(MP3 등)나 무헤더 스트림(실시간 WebM 등)을 정확히 재기 위해 16-bit PCM WAV로 먼저 디코드·probe하고, `pieces` 모드에서는 `ametadata=mode=delete`로 입력 태그를 지운 뒤 `silencedetect`와 `ametadata=mode=print`로 `silence-metadata.txt` 파일에서 양끝을 제외한 내부 무음(`start > 0 && end < durationSec - 0.001`) 중 가장 긴 `pieces - 1`개의 중앙 시각을 잘라 `piece-1.wav`..`piece-N.wav`를 저장한다.
- **`audioedit.speed` (`cs_audioedit_speed`)**:
  - `agent: "run"`, `deterministic: true`, `resource: "cpu"`, 입력 `audio`, 출력 `audio` (`audio/wav`, `pcm_s16le`).
  - `speed` (`0.5..100`) 또는 `duration_sec` (`> 0`) 중 정확히 하나만 받는다. `duration_sec`는 디코드된 WAV 길이에서 역산해 `0.5..100` 범위를 검사한다.
  - `atempoChain(speed)`: `speed > 2`이면 `[2, 2, ..., remainder]`로 쪼개 ffmpeg `atempo` 체인으로 피치를 유지하며 변환한다.

### 3. 통합·문서·시험

- **`@cs/bundle`**: `@cs/audio-edit` 의존성과 `cordis.patch.yml`의 `cs-audio-edit` 행 추가.
- **`@cs/procedures`**: `skills.test.ts` 정규식에 `audioedit` 추가, `skills/cs-generate.md`에 프레임 추출 및 영상·오디오 편집 도구 안내 반영(ASCII ≤ 420단어).
- **`@cs/ui-chat-cards`**: `asset.grab_still`, `asset.cut_segment`, `audioedit.split`, `audioedit.speed` 한국어 요약 추가.
- **`THIRD_PARTY_NOTICES.md`**: DreamVerse `asset-pool` 추가분과 `@dv/audio-edit` 이식·변경 내역 기록.
- **조합 시험 (`tests/integration/media-edit.test.ts`)**: `chat-rig.ts` 도구 목록 갱신 및 실제 dsh에서 `cs_asset_grab_still`, `cs_asset_cut_segment`, `cs_audioedit_split`, `cs_audioedit_speed`와 타 프로젝트 에셋 거절을 끝까지 확인한다.

## 시험

- **단위 시험**:
  - `packages/asset/src/{operations,video-ops}.test.ts`: 연산 표(11종), 파라미터·비영상·미소유 거절, 실제 `ffmpeg`으로 `grab_still`(`first`/`last`/초·fragmented MP4 폴백 스파이)·`cut_segment`(유음/무음·끝 이후 거절·재사용·계보 `stale`).
  - `packages/audio-edit/src/{operations,index}.test.ts`: 서비스 등록/해제, `atempoChain`, 실제 `ffmpeg` 무음 분할·시각 분할·MP3/라이브 WebM 디코드·끝 무음 반올림·배속/목표 길이·결정적 재사용·거절/실패.
  - `@cs/ui-chat-cards`, `@cs/procedures` 단위 시험.
- **조합 시험**:
  - `tests/integration/media-edit.test.ts`, `tests/integration/preset.test.ts` 및 전체 `pnpm test:integration` 순차 통과.

## 걸리는 규칙

- `OperationSpec.description`은 영어 110단어 이하, `skills/*.md`는 ASCII 420단어 이하를 유지한다.
- 모든 `as` 단언 금지, 상대 경로 `.ts` 확장자, `@cs/ffmpeg` 입력 플레이스홀더(`{{in:<n>}}`) 규약을 엄수한다.
- 작업은 `.claude/worktrees/6-0` 안에서만 진행하고, 조합 시험은 한 번에 하나씩만 돌린다.

## 결과 (2026-12-02)

- **구현**:
  - `@cs/asset`: `packages/asset/src/video-ops.ts`·`types.ts`·`strings.ts`·`operations.ts`·`index.ts`에 `asset.grab_still`(`cs_asset_grab_still`)과 `asset.cut_segment`(`cs_asset_cut_segment`)을 더했다(`background: true`, `cpu` 스케줄러 실행). 현재 프로젝트 라이브러리·폴더 내 사본·`video/` MIME을 `precondition`과 실행 시점에 검사하고, `grab_still` `at: "last"`는 3단계 폴백(`videoDurationSec - 0.1` → `-sseof -1` → 전체 디코드), `cut_segment`는 H.264/AAC 재인코딩 뒤 출력 프레임 부재 시 파일을 저장하지 않고 `operation_failed`로 끝낸다.
  - `@cs/audio-edit`: `packages/audio-edit/`를 신설해 `CsAudioEdit`(`csAudioEdit`)과 `audioedit.split`·`audioedit.speed`(`background: true`, `cpu` 스케줄러 실행)를 등록했다. `@cs/asset`에 직접 의존하지 않고 `ctx.csProject.assets()`로 소유권·`audio/` MIME을 검사하며, `split`은 16-bit PCM WAV 디코드 뒤 `ametadata=mode=delete`·`silencedetect`·`ametadata=mode=print`(`silence-metadata.txt`, 1 ms 끝 여백 내부 무음·끝 열린 무음 닫기) 또는 `at` 타임스탬프로 자르고, `speed`는 `atempoChain`으로 2배 초과 배속을 `[0.5, 2.0]` 체인으로 나눠 피치를 유지한다.
  - `@cs/bundle`·`@cs/procedures`(`cs-generate.md`, `skills.test.ts`)·`THIRD_PARTY_NOTICES.md`·`tests/integration/chat-rig.ts`를 갱신했다.
- **확인 (`띄워 확인`)**:
  - `@cs/asset` 단위 시험 11개 파일 236건 통과(실제 `ffmpeg` 스틸 추출·fragmented MP4 폴백·유음/무음 구간 컷·결정적 재사용·타 프로젝트 거절 포함).
  - `@cs/audio-edit` 단위 시험 2개 파일 8건 통과(`atempoChain`, `ffmpeg_unavailable`, 실제 `ffmpeg` 무음/시각 분할·MP3·무헤더 WebM 디코드·4배속 체인 피치 보존·목표 길이 맞춤·결정적 재사용·타 프로젝트 거절 포함).
  - 전체 `pnpm check`: 211개 단위 시험 파일 3,061건 통과(오류 0).
  - 전체 `pnpm test:integration`: 65개 파일 145건 통과, 6건 건너뜀(`tests/integration/media-edit.test.ts`·`preset.test.ts`·`asset.test.ts` 포함).
