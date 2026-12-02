# 6-1 — 대사 음성(TTS) 카탈로그·프로바이더 (`@cs/catalog`, `@cs/tts-provider`, `@cs/speech`, `@cs/character`)

ComfyUI 오디오/TTS 워크플로 실행(`gen.run`)과 별개로, 외부 OpenAI 호환 TTS 서버(`/v1/audio/speech`)가 설정된 때 카탈로그 `speech` 프리미티브를 통해 캐릭터별 대사 음성을 즉시 오디오 에셋으로 합성해 프로젝트 라이브러리와 계보에 들이는 체계를 만든다.

읽을 것: `docs/PLAN_DRAMA.md` ("6-1 대사 음성(TTS) 카탈로그 확장 및 프로바이더"), `docs/DECISIONS.md` ("확정", 2026-12-02), `docs/ARCHITECTURE.md` ("카탈로그 계약", "캐릭터 — `@cs/character`"), `docs/CONVENTIONS.md`, `packages/catalog/src/*`, `packages/media/src/transcribe.ts`, `packages/generation/src/*`, `packages/character/src/*`.

## 지금의 동작

1. `@cs/catalog`에는 `graph` 프리미티브(ComfyUI 서버 실행 자리)만 정의돼 있고, 대사 음성 합성용 `speech` 프리미티브(`SpeechFacts`, `SpeechDraft`, `SpeechRequest`, `SpeechRunEvent`)가 없다.
2. OpenAI 호환 `POST /v1/audio/speech` 엔드포인트를 카탈로그 항목으로 등록하고 API 키·비밀값 스크러빙·리다이렉트 차단을 수행하는 TTS 프로바이더 플러그인(`@cs/tts-provider`)이 없다.
3. 프로젝트 안에서 대사 음성 합성 연산(`speech.settings`, `speech.voices`, `speech.synthesize`)을 등록하고 출력 오디오 에셋을 검토 대기(`pending`) 상태로 들이는 기능 컴포넌트(`@cs/speech`)가 없다.
4. `@cs/character`의 프로필에는 `speech_style`(말투 산문)만 있고, 화자별 선호 TTS 보이스 ID·음색·레퍼런스 메모를 담는 `voice_hint` 칸이 없다.

## 설계

### 1. 카탈로그 `speech` 프리미티브 (`packages/catalog`)

- **`packages/catalog/src/speech.ts` (클라이언트 안전 모듈, 호스트 import 없음)**:
  - `SPEECH_FORMATS`: `["wav", "mp3", "opus", "aac", "flac"]` (`SpeechFormat`).
  - `SpeechVoice`: `{ id: string; label: string }`.
  - `SpeechFacts`: `{ label, model, voices, formats, defaultFormat, speedRange, supportsReferenceAudio }` (주소나 비밀값 없이 표시 정보·능력만 담는다).
  - `SpeechDraft`: `{ text, voice, speed?, format?, hasReferenceAudio? }`.
  - `SpeechRequest`: `{ text, voice, speed?, format?, referenceAudio? }`.
  - `SpeechRunEvent`: `queued { run }` | `progress { value, max }` | `output { name, mime, path }` | `done`.
  - `SpeechLookups = object`.
- **`packages/catalog/src/types.ts` · `index.ts` · `package.json`**:
  - `PrimitiveTypes`에 `speech` 행 추가, `exports["./speech"]` 추가, `SPEECH_FORMATS` 내보내기.
  - `PrimitiveId`가 `"graph" | "speech"`가 되므로 `packages/generation/src/index.ts`와 `packages/ui-workflow/src/client/model.ts`에서 `CatalogSummaryItem["facts"]`의 `"kind" in facts` 좁히기를 추가하고, 기존 `no-unnecessary-type-arguments` 억제 주석 6곳을 제거한다.
- **`packages/catalog/src/testing/fake-provider.ts`**:
  - 실제 PCM 샘플을 담은 유효 RIFF/WAVE 버퍼 생성기 `makeSpeechWav()`와 가짜 `CatalogEntry<"speech">` 생성기 `fakeSpeechEntry()`를 추가한다.

### 2. 캐릭터 `voice_hint` 칸 (`@cs/character`, `@cs/ui-character`, `@cs/ui-chat-cards`)

- **`packages/character/src/`**:
  - `types.ts`: `CHAR_TEXT_FIELDS`의 `"speech_style"` 다음에 `"voice_hint"` 추가 (`CHAR_LIMITS.proseChars` 4000자 제한), `CharacterProfile`에 `voice_hint: string` 추가.
  - `strings.ts`: `FIELD_LABELS.voice_hint = "음성 힌트"`.
  - `reducer.ts`: `itemSchema`에 `voice_hint: zod.string().default("")` 적용(기존 `.comfy-studio/records.jsonl` 하위 호환), `updateSchema.changed`·`itemOf`·`reduceUpdate` 반영.
  - `operations.ts`: `profileShape`, `PROFILE_PARAMS`, `char.create`, `char.copy`에 `voice_hint` 반영.
  - `shared.ts`: `payloadSchema`에 `voice_hint: zod.string().default("")` 적용(기존 공용 라이브러리 항목 하위 호환), `syncBaseSchema`·`exportCharacterToLibrary`·`importShared`·`syncShared` 반영.
  - `mention.ts` · `export.ts`: `cs:character/<id>` 멘션에 `Voice hint: ...`, 내보내기 `profile.md`에 `## Voice hint` 추가.
- **`packages/ui-character/src/client/` · `packages/ui-chat-cards/src/client/`**:
  - `ProfileDraft`, `draftOf`, `ProfileForm` `LONG_FIELDS`, `strings.ts`, 채팅 카드 `profileFields`에 `voice_hint` 추가.

### 3. TTS 프로바이더 (`packages/tts-provider`, 번들 행 `cs-tts-provider`)

- **의존·등록**: 서비스 없이 `name = "cs-tts-provider"`, `inject = ["csCatalog"]`, `apply(ctx, config)`로 등록. `config.tts`가 없거나 `baseURL`·`model`이 비었거나 잘못된 경우(경고 로그만 남김) 카탈로그 항목을 등록하지 않는다.
- **설정(`Config`)**: `tts?: { baseURL, model, apiKeyEnv?, voices?, timeoutMs? }` — 번들 `cordis.patch.yml`에서 `CS_TTS_BASE_URL`, `CS_TTS_MODEL`, `CS_TTS_KEY_REF`, `CS_TTS_VOICES`를 읽는다.
  - `baseURL`: `http:` 또는 `https:`만 허용, 사용자 정보(`username`/`password`), 쿼리, 프래그먼트 거절.
  - `voices`: 쉼표 구분 `id` 또는 `id:label` 목록 파싱(중복 ID 제거, 제어 문자 거절). 비어 있으면 임의 보이스 ID 허용.
- **자격 증명·보안(`redact.ts`)**:
  - 매 `run()` 호출마다 `ctx.get("credentials")` → `ctx.get("launchEnvironment")` → `process.env` 순으로 `apiKeyEnv`를 해석해 메모리에 두지 않고 `Authorization: Bearer` 헤더로만 전달한다.
  - 원문·JSON 이스케이프(`\/` 포함)·대소문자 URL 인코딩 키, `Bearer <token>`, URL `user:pass@`, `?query#hash`를 모든 오류·거절·로그에서 제거한다. `401`/`403` 응답 본문은 인용하지 않는다.
  - `redirect: "error"` 및 3xx 거절, `application/json`·`text/*` 200 응답 거절, `MAX_SPEECH_BYTES = 64 MiB` 스트리밍 상한과 빈 응답 거절.
- **카탈로그 항목(`entry.ts`, `{ primitive: "speech", provider: "tts", target: "default" }`)**:
  - `facts()`: `defaultFormat: "wav"`, `formats: ["wav", "mp3", "opus", "aac", "flac"]`, `speedRange: [0.25, 4]`, `supportsReferenceAudio: false`. 호스트 이름·URL을 노출하지 않는다.
  - `validate(draft)` / `run(request, options)`: 지연 이터레이션, 시작 전 abort 확인, `validate()` 및 `referenceAudio` 거절 → `RequestRejected`, `400`/`422` → `RequestRejected`, `POST <baseURL>/audio/speech` 실행 뒤 완료된 오디오 파일을 `options.dir`에 쓰고 `queued` → `output` → `done` 방출.

### 4. 음성 합성 기능 컴포넌트 (`packages/speech`, 서비스 `ctx.csSpeech`, 번들 행 `cs-speech`)

- **등록 규칙**: `SPEECH_COMPONENT("speech")`·`speechReducer`·`speech.settings`(`agent: "none"`)는 항상 등록해 설정이 꺼져도 과거 기록을 읽을 수 있게 하고, **`speech.voices`(`cs_speech_voices`)와 `speech.synthesize`(`cs_speech_synthesize`)는 `ctx.csCatalog.whileServing(["speech"], ...)` 안에서만 등록**해 미설정 시 에이전트에게 도구가 보이지 않게 한다.
- **`speechReducer` (`reducer.ts`)**: `settings.agent_run`(기본 `false`) 유지. `agentSummary`는 `speech.synthesize` 기록이나 `agent_run: true`가 있을 때만 `{ speech: ... }`를 내보내 비활성 프로젝트의 기본 요약을 건드리지 않는다.
- **`speech.synthesize` (`operations.ts`)**:
  - `agent: (state) => (state.components.speech?.settings.agent_run === true ? "run" : "propose")` (기본 제안, 설정 시 즉시 실행).
  - `background: true`, `resource: "gpu"`, `resourceKey`는 `gpu:<provider>/<target>`(TTS 실행 자리별 직렬화, ComfyUI/CPU ffmpeg 작업과 비충돌).
  - 파라미터: `text`(필수), `voice`(필수), `speed`, `format`, `label`, `target`, `characters`, `source_docs`, `retake_of`, `replace`.
  - 입력: 선택 `reference_audio`(`audio/` 소유권 검사, `<pendingRecord>#<n>` 대기 지원) 및 계보 `reference`(`deriveInputs`로 `character`·`document` 최신 버전 연결, `basedOn`/`supersedes` 지원).
  - 출력: `[{ role: "audio", type: "audio" }]` — `@cs/asset` 라이브러리에 `review: "pending"`으로 자동 진입.
- **채팅 카드(`@cs/ui-chat-cards`)**: `char.*`/`loc.*`/`style.*` 프로필 카드에 `voice_hint: "음성 힌트"`, `speech.synthesize` 제안 카드 요약기(`label`, `voice`, `speechText`, `speed`, `format`, `target`) 추가.

### 5. 번들·작업 절차·조합 시험·문서

- **`@cs/bundle`**: `@cs/tts-provider`·`@cs/speech` 의존성과 `cs-speech`·`cs-tts-provider` 행(`CS_TTS_*`) 추가.
- **`@cs/procedures`**: `skills.test.ts` `TOOL_NAME`에 `speech` 추가, `cs-characters.md`에 `voice_hint`, `cs-generate.md`에 외부 TTS 도구 안내(ASCII ≤ 420단어).
- **조합 시험 (`tests/integration/speech.test.ts`)**:
  1. 미설정 기본 번들에서 `cs_speech_voices`·`cs_speech_synthesize` 미노출 확인.
  2. 가짜 TTS 서버(`CS_TTS_BASE_URL`, `CS_TTS_MODEL`, `CS_TTS_KEY_REF`, `CS_TTS_VOICES`) + 가짜 받아쓰기 서버 구성에서 `cs_speech_voices` → 캐릭터 `voice_hint` 설정·멘션 → 제안 모드 `cs_speech_synthesize` 카드·승인·`pending` WAV 에셋 적재 → `agent_run: true` 즉시 실행 → `cs_media_inspect`·`cs_media_transcribe` 연동 → `401`·`500` 응답의 비밀값 키 미노출(도구 결과, 상태, 카탈로그, 기록 파일, 로그) 검증.

## 시험

- **단위 시험**:
  - `packages/catalog/src/index.test.ts`: `speech` 프리미티브 등록·`whileServing`·`summary`·`fakeSpeechEntry`.
  - `packages/character/src/*.test.ts`, `packages/ui-character/src/client/model.test.ts`: `voice_hint` CRUD, 충돌 건너뛰기, 하위 호환(구버전 기록·공용 항목), 멘션, 내보내기.
  - `packages/tts-provider/src/{entry,index}.test.ts`: 미설정/잘못된 설정, `voices` 파싱, 자격 증명 해석·키 스크러빙, `400`/`401`/`302`/HTML/상한 초과/취소/WAV·MP3 출력.
  - `packages/speech/src/{reducer,operations,index}.test.ts`: `whileServing` 도구 노출, `agent_run` 제안·즉시 실행, `target` 선택, `reference_audio` 검사 및 대기, 계보(`characters`/`source_docs`/`retake_of`/`replace`), `RequestRejected` `not_queued`, 취소.
  - `packages/ui-chat-cards/src/client/summary.test.ts`, `packages/procedures/src/skills.test.ts`.
- **조합 시험**:
  - `tests/integration/speech.test.ts`, `tests/integration/preset.test.ts`, `tests/integration/procedures.test.ts`, `tests/integration/character-view.test.ts` 및 전체 `pnpm test:integration`.

## 걸리는 규칙

- 클라이언트 타입 진입점(`@cs/catalog/types`, `@cs/catalog/speech`, `@cs/character/types`, `@cs/speech/types`)에는 호스트 import(`node:*`, `@deepseek-ai/dsh-tools`, `@cs/project` index 등)를 넣지 않는다.
- 비밀값(`CS_TTS_KEY_REF`가 가리키는 값 및 URL 인증 정보·쿼리)은 기록·보고·브라우저 응답·오류·로그에 남기지 않는다.
- `as` 단언 금지, `.ts` 확장자, 한국어 화면 문자열(`strings.ts`), 영어 도구 설명(≤ 110단어)·스킬(ASCII ≤ 420단어)을 지킨다.

## 결과 (2026-12-02)

- **구현 완료**:
  - `@cs/catalog`: `speech` 프리미티브(`SpeechFacts`, `SpeechDraft`, `SpeechRequest`, `SpeechRunEvent`, `SpeechLookups`), `PrimitiveTypes.speech` 선언, `fakeSpeechEntry()`·`makeSpeechWav()` 시험 도구, 기존 `no-unnecessary-type-arguments` 억제 6곳 정리 및 `facts` 좁히기 보강.
  - `@cs/character`·`@cs/ui-character`·`@cs/ui-chat-cards`: `voice_hint`("음성 힌트") 프로필 칸·멘션·내보내기·제안 충돌 건너뛰기·구버전 기록/공용 항목 하위 호환(`.default("")`)·채팅 카드 반영.
  - `@cs/tts-provider`: `CS_TTS_BASE_URL`·`CS_TTS_MODEL`·`CS_TTS_KEY_REF`·`CS_TTS_VOICES` 설정 기반 OpenAI 호환 `POST /v1/audio/speech` 카탈로그 프로바이더(`provider: "tts"`, `target: "default"`), 호출마다 자격 증명 해석(`credentials`/`launchEnvironment`/`process.env`), 리다이렉트·비오디오·64 MiB 초과·`401`/`403` 본문 인용 차단 및 키(원문·JSON 이스케이프 `\/`·URL 인코딩)·URL 자격 정보 스크러빙.
  - `@cs/speech`: `speech.settings`(`outsideHistory: true`, `agent: "none"`) 상시 등록, `whileServing(["speech"])` 안에서만 `speech.voices`(`cs_speech_voices`)·`speech.synthesize`(`cs_speech_synthesize`) 노출, `gpu:<provider>/<target>` 직렬화, `characters`·`source_docs` 계보 파생 및 `retake_of`/`replace` 전파, `pending` WAV 에셋 출력.
  - `@cs/bundle`·`@cs/procedures`: `cs-speech`·`cs-tts-provider` 번들 행 추가, `cs-characters.md`·`cs-generate.md` 절차 갱신.
  - **조합 시험 기반 보강**: `tests/integration/comfy-kinds.test.ts`·`comfy-servers.test.ts`·`credentials.test.ts`의 `filesHolding`이 `statSync`로 `$DSH_HOME/profiles/comfy-studio/node_modules/@cs/bundle` 심볼릭 링크를 따라 워크스페이스 밖까지 순회해 전체 실행 시 타임아웃 나던 문제를 `lstatSync` + `isSymbolicLink()` 건너뛰기로 수정했다.
- **검증** (**띄워 확인**, 2026-12-02):
  - `pnpm format && pnpm check`: `build`(12개 클라이언트 번들)·`typecheck`·`lint`(0경고·0오류)·`format:check`·단위 시험 215개 파일 3,085건 전부 통과.
  - `pnpm test:integration`: 66개 조합 시험 파일 전부 통과(`147 passed`, 실제 외부 서버 미지정 조건부 6건 skipped — `tests/integration/speech.test.ts` 2건 포함).
