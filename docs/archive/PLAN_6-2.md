# 6-2 단계 계획: 멀티트랙 타임라인과 에피소드 내보내기 (`@cs/timeline`)

## 목적

샷 클립들과 대사·효과음·BGM·자막을 다중 트랙 시간축 위에 배치·편집하고, `@cs/ffmpeg`으로 완성된 드라마 에피소드 MP4(+SRT)로 렌더링하며, 프로젝트 표지 요약(`@cs/api`)·ZIP 내보내기(`@cs/export`)·채팅 카드(`@cs/ui-chat-cards`)·번들(`@cs/bundle`)을 잇는다. (`docs/PLAN_DRAMA.md` 6-2, DreamVerse `@dv/timeline` 커밋 `ec0ac62760` 기반).

## 구현 범위

### 1. `@cs/timeline` 데이터 모델·SRT·리듀서 (`packages/timeline`)

- **`src/types.ts` (`@cs/timeline/types`, 클라이언트 안전 진입점)**:
  - `TIMELINE_COMPONENT = "timeline"`, `MIN_VOLUME_DB = -40`, `FALLBACK_CLIP_SEC = 5`, `MAX_SUBTITLES = 500`, `FIRST_TIMELINE_ID = "t1"`, `TIMELINE_OPERATIONS` 25개.
  - `Clip`, `Sound`, `SubtitleCue`, `TrackKind`, `ClipStatus`, `Timeline`(`subtitles: SubtitleCue[]` 포함), `TimelineSlice`, `ComponentStates.timeline?: TimelineSlice` 선언 병합.
  - 클라이언트 공용 헬퍼: `clipStatusOf`, `clipProducerId`, `clipStaleBy`, `soundStaleBy`, `videoTrackCount`, `soundTrackCount`, `formatSrt`, `formatSrtTimestamp`.
- **`src/srt.ts`**: `SubtitleCue`, `formatSrtTimestamp`, `formatSrt`.
- **`src/reducer.ts`**:
  - DreamVerse 22개 타임라인/클립/사운드/트랙/볼륨/음소거 연산 + `timeline.subtitle_set`·`timeline.subtitle_clear` 상태 전이, `clipProblem`, `clipIdProblem`, `soundLengthProblem`, `overlapProblem`, `placeClips`, `laidOutStarts`.
  - `clip_add`·`clip_replace`의 `inputs.clip` 지원 및 `timeline.create`/`update`/`clip_add`/`clip_replace`의 `pendingInputRoles: ["clip"]` 플레이스홀더 지원.
  - `mentions(slice)`로 타임라인에 쓰인 클립·사운드 에셋을 `WireState.assets`에 포함.
  - `agentSummary(slice, assets, state)`에 `stale: true`(`clipStaleBy`/`soundStaleBy`)와 `subtitles` 요약 포함.

### 2. 연산·`@cs/ffmpeg` 내보내기·멘션·내보내기 어댑터

- **`src/ffmpeg-export.ts`**:
  - `@cs/ffmpeg` 샌드박스 규칙 준수(`-f concat`·`-f lavfi` 미사용, `-filter_complex` 내부 `color`/`anullsrc`/`concat`/`scale`/`pad`/`overlay`/`adelay`/`amix` 사용, 짝수 프레임 크기 반올림, 48 kHz 스테레오 AAC 믹스, 선택 자막 번인 `-vf subtitles=subs.srt`).
- **`src/operations.ts`**:
  - 25개 연산(제거 5종 `timeline.delete`/`clip_remove`/`sound_remove`/`video_track_remove`/`sound_track_remove`는 `agent: "propose"`, `timeline.export`는 배경 `cpu` 연산·`outputs: [video, subtitles]`·`deriveInputs` 계보·플레이스홀더 `input_not_ready` 사전 검사).
- **`src/mention.ts`**·**`src/export.ts`**: `cs:timeline/<id>` 멘션 설명, `timelines/<이름>.mp4` 및 `<이름>.srt` 내보내기.
- **`src/index.ts`**: Cordis 서비스 `CsTimeline` (`ctx.csTimeline`).

### 3. 주변 패키지·번들·시험 연동

- **`@cs/api` (`summaries.ts`, `api.ts`)**: `summarizeProject`가 첫(또는 `?timeline=`) 타임라인의 첫 유효 클립(`video/*`·`image/*`)을 표지로 우선 선택하고 없으면 첫 이미지 출력 기록으로 폴백.
- **`@cs/ui-chat-cards`**: `timeline.delete`·`clip_remove`·`sound_remove`·`video_track_remove`·`sound_track_remove` 제안 카드 한국어 라벨.
- **`@cs/bundle`·`@cs/procedures`**: `cs-timeline` 번들 행 추가, `skills.test.ts`에 `timeline` 추가.
- **`tests/integration/chat-rig.ts`·`export.test.ts`·`timeline.test.ts`**: `TIMELINE_TOOLS`를 `BUNDLE_TOOLS`에 포함, `export.test.ts`에 `timelines` 반영, 실제 `dsh` + `ffmpeg`으로 2종 해상도 영상·대사/BGM 믹싱·자막·멘션·표지 요약·ZIP 내보내기·삭제 제안 카드 조합 시험 검증.

## 걸리는 규칙

- `@cs/ffmpeg` 모든 `-i`는 `{{in:<n>}}`만 허용하고 `concat`/`lavfi` 디먹서와 `movie`/`amovie` 필터를 금지한다.
- `@cs/timeline/types`에는 호스트(`node:*`, `@cs/project` 본체 등) import를 두지 않는다.
- `as` 단언 및 `!` 비널 단언 금지, `.ts` 상대 경로 확장자, 한국어 UI 문자열(`strings.ts`), 영어 도구 설명(`<= 110`단어) 준수.


## 결과 (2026-12-03)

- `@cs/timeline`(`packages/timeline`) 구현 완료:
  - 클라이언트 안전 타입·SRT 포맷터(`src/types.ts`, `src/srt.ts`), 24종 편집 전이·플레이스홀더·오버랩·길이 검사·`stale` 요약 리듀서(`src/reducer.ts`), `@cs/ffmpeg` 샌드박스 준수 멀티트랙·흑백/무음 그래프·혼합 해상도 정규화·오디오 48 kHz AAC 믹싱·자막 번인 렌더러(`src/ffmpeg-export.ts`), 25종 연산(`src/operations.ts`, 제거 5종 `agent: "propose"`, `timeline.export` 배경 `cpu`·`deriveInputs`·`input_not_ready`), `cs:timeline/<id>` 멘션(`src/mention.ts`), `timelines/<이름>.mp4` + `<이름>.srt` 내보내기(`src/export.ts`), `CsTimeline` 서비스(`src/index.ts`).
- 주변 패키지·문서 연동 완료: `@cs/api`(`summaries.ts` 타임라인 표지 우선 및 `?timeline=` 지원), `@cs/ui-chat-cards`(`timeline.delete` 한국어 제안 요약 카드), `@cs/procedures`(`skills.test.ts` `timeline`), `@cs/bundle`(`cs-timeline`), `THIRD_PARTY_NOTICES.md`, `AGENTS.md`, `docs/ROADMAP.md`, `docs/ARCHITECTURE.md`.
- 검증 결과:
  - 단위 시험(`packages/timeline/src`): 3개 파일 12개 시험 통과(실제 `ffmpeg` 혼합 해상도·트림·음소거·BGM 더킹·대사·SRT·다중 트랙 흑백 캔버스·자막 번인·에셋 길이 경계·삭제 후 재생성 내보내기 격리 포함).
  - 전체 점검(`pnpm check`): 빌드 12종 클라이언트 번들, 타입 검사, `oxlint`, `prettier --check`, 단위 시험 222개 파일 3,120개 모두 통과.
  - 조합 시험(`pnpm test:integration`): 68개 파일(150개 통과, 6개 외부 환경 미설정 건너뜀, `tests/integration/timeline.test.ts` 및 `export.test.ts` 재검증 완료).
