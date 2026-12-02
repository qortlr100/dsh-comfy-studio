# 6-1b — 외부 이미지 생성 API 카탈로그·프로바이더 (`@cs/catalog`, `@cs/image-provider`, `@cs/image`)

ComfyUI 워크플로 실행(`gen.run`)과 별개로, 외부 OpenAI 호환 이미지 생성·편집 서버(`/v1/images/generations`, `/v1/images/edits`)가 설정된 때 카탈로그 `image` 프리미티브를 통해 정지 이미지를 생성·편집해 검토 대기 에셋과 계보에 들이는 체계를 만든다.

읽을 것: `docs/PLAN_DRAMA.md` ("6-1b 외부 이미지 생성 API 카탈로그 확장 및 프로바이더"), `docs/DECISIONS.md` ("확정", 2026-12-02), `docs/ARCHITECTURE.md` ("카탈로그 계약", "대사 음성(TTS)"), `docs/CONVENTIONS.md`, `packages/catalog/src/*`, `packages/tts-provider/src/*`, `packages/speech/src/*`.

## 지금의 동작

1. `@cs/catalog`에는 `graph`(ComfyUI 서버)와 `speech`(외부 TTS) 프리미티브만 있고, 외부 OpenAI 호환 이미지 생성·편집용 `image` 프리미티브(`ImageFacts`, `ImageDraft`, `ImageRequest`, `ImageRunEvent`)가 없다.
2. OpenAI 호환 `POST /v1/images/generations`(JSON) 및 `POST /v1/images/edits`(`multipart/form-data`, 무복사 업로드)를 카탈로그 `image` 항목으로 등록하고 `b64_json`·서명 URL(다른 출처 `Authorization` 미전달·리다이렉트 차단·비밀값 스크러빙)을 처리하는 프로바이더(`@cs/image-provider`)가 없다.
3. 프로젝트 안에서 외부 이미지 생성·편집 연산(`image.settings`, `image.targets`, `image.generate`)을 등록하고 출력 이미지 에셋을 검토 대기(`pending`)로 들이는 기능 컴포넌트(`@cs/image`)가 없다.

## 설계

### 1. 카탈로그 `image` 프리미티브 (`packages/catalog`)

- **`packages/catalog/src/image.ts` (클라이언트 안전 모듈, 호스트 import 없음)**:
  - `IMAGE_FORMATS`: `["png", "jpeg", "webp"]` (`ImageFormat`).
  - `IMAGE_QUALITIES`: `["auto", "low", "medium", "high", "standard", "hd"]` (`ImageQuality`).
  - `IMAGE_BACKGROUNDS`: `["auto", "opaque", "transparent"]` (`ImageBackground`).
  - `ImageModel`: `{ id: string; label: string }`.
  - `ImageFacts`: `{ label, defaultModel, models, sizes, qualities, backgrounds, formats, defaultFormat, maxCount, supportsEdit, maxInputImages }` (URL·비밀값 및 `kind`/`voices` 미포함으로 기존 좁히기 유지).
  - `ImageDraft`: `{ prompt, model?, size?, quality?, background?, outputFormat?, count?, inputImageCount?, hasMask? }`.
  - `ImageRequest`: `{ prompt, model?, size?, quality?, background?, outputFormat?, count?, images?, mask? }`.
  - `ImageRunEvent`: `queued { run }` | `progress { value, max }` | `output { name, mime, path, revisedPrompt? }` | `done`.
  - `ImageLookups = object`.
- **`packages/catalog/src/types.ts` · `index.ts` · `package.json`**:
  - `PrimitiveTypes`에 `image` 행 추가, `exports["./image"]` 추가, 상수(`IMAGE_FORMATS`, `IMAGE_QUALITIES`, `IMAGE_BACKGROUNDS`) 및 타입 재내보내기.
- **`packages/catalog/src/testing/fake-provider.ts`**:
  - `makeImagePng()`(유효 4×4 RGB PNG 생성기)와 가짜 `CatalogEntry<"image">` 생성기 `fakeImageEntry()`(다중 출력 `count`, `images`/`mask` 업로드 추적, `rejected`/`failure`/`hold`/중지 지원)를 추가한다.

### 2. 외부 이미지 프로바이더 (`packages/image-provider`, 번들 행 `cs-image-provider`)

- **의존·등록**: `name = "cs-image-provider"`, `inject = ["csCatalog"]`, `apply(ctx, config)`로 등록. `config.image`가 없거나 `baseURL`·`model`·`models`가 비었거나 잘못된 경우 경고 후 카탈로그 항목을 등록하지 않는다.
- **설정(`Config`)**: `image?: { baseURL, model, apiKeyEnv?, models?, supportsEdit?, timeoutMs? }` — 번들 `cordis.patch.yml`에서 `CS_IMAGE_BASE_URL`, `CS_IMAGE_MODEL`, `CS_IMAGE_KEY_REF`, `CS_IMAGE_MODELS`, `CS_IMAGE_SUPPORTS_EDIT`를 읽는다.
  - `baseURL`: `http:` 또는 `https:`만 허용, 사용자 정보·쿼리·프래그먼트 거절.
  - `models`: 쉼표 구분 `id` 또는 `id:label` 목록 파싱(기본 모델 미포함 시 앞자리에 자동 추가, 중복 제거, 제어 문자·길이 검사).
- **요청·보안(`redact.ts`, `entry.ts`)**:
  - 매 `run()`마다 `ctx.get("credentials")` → `ctx.get("launchEnvironment")` → `process.env` 순으로 `apiKeyEnv`를 해석해 메모리에 두지 않고 API 출처 요청의 `Authorization: Bearer` 헤더로만 보낸다.
  - 입력 이미지가 없으면 `POST <baseURL>/images/generations`(JSON), `images`가 있으면 `POST <baseURL>/images/edits`(`multipart/form-data`, `openAsBlob`/버퍼 뷰 무복사 `Blob`, `image`/`image[]` 및 선택 `image/png` `mask`). `transparent`+`jpeg`, `images` 없는 `mask`, `supportsEdit: false` 시 편집 입력은 `validate()`/`RequestRejected`로 막는다.
  - `redirect: "error"`로 API 제출의 리다이렉트를 막고, `401`/`403` 본문을 인용하지 않으며, `400`/`422` → `RequestRejected`, 그 외 오류는 키·`Bearer`·URL 자격 정보·쿼리/프래그먼트(`?sig=...`)를 제거해 던진다.
  - 응답 `{ data: [...] }`는 `b64_json` 디코딩과 `url` 내려받기(루프백/링크로컬 SSRF 방어, 수동 리다이렉트 5홉, API 출처 밖으로 벗어나면 `Authorization` 미전달, 매직 바이트·MIME 검사, 파일당 64 MiB 상한)를 모두 지원한다.

### 3. 외부 이미지 기능 컴포넌트 (`packages/image`, 서비스 `ctx.csImage`, 번들 행 `cs-image`)

- **등록 규칙**: `IMAGE_COMPONENT("image")`·`imageReducer`·`image.settings`(`agent: "none"`, `outsideHistory: true`)는 항상 등록하고, **`image.targets`(`cs_image_targets`)와 `image.generate`(`cs_image_generate`)는 `ctx.csCatalog.whileServing(["image"], ...)` 안에서만 등록**한다.
- **`imageReducer`**: `settings.agent_run`(기본 `false`) 유지. `agentSummary`는 `agent_run: true`이거나 `image.generate` 기록이 있을 때만 `{ image: ... }`를 반환해 비활성 프로젝트 요약에 끼지 않는다.
- **`image.generate`**:
  - `agent: (state) => (state.components.image?.settings.agent_run === true ? "run" : "propose")`.
  - `background: true`, `resource: "gpu"`, `resourceKey: "gpu:<provider>/<target>"`.
  - 파라미터: `prompt`(필수), `model`, `size`, `quality`, `background`, `output_format`, `count`, `label`, `target`, `characters`, `locations`, `styles`, `source_docs`, `retake_of`, `replace`.
  - 입력: `images`(`image/*`, 복수, `<record>#<n>` 대기 지원), `mask`(`image/png`, 단일, `<record>#<n>` 대기 지원), `reference`(버전 참조), 계보 파생(`characters`, `locations`, `styles`, `source_docs`) 및 `based_on`/`supersedes`.
  - 출력: `[{ role: "image", type: "image" }]` — `@cs/asset` 라이브러리에 `review: "pending"`으로 자동 적재.
- **채팅 카드(`@cs/ui-chat-cards`)**: `image.generate` 제안 카드 요약기(`label`, `model`, `prompt`, `size`, `quality`, `imageBackground`, `format`, `count`, `target`) 추가.

### 4. 번들·작업 절차·조합 시험·문서

- **`@cs/bundle`**: `@cs/image`·`@cs/image-provider` 의존성과 `cs-image`·`cs-image-provider`(`CS_IMAGE_*`) 행 추가.
- **`@cs/procedures`**: `skills.test.ts` `TOOL_NAME`에 `image` 추가, `cs-generate.md`에 `cs_image_targets`·`cs_image_generate` 안내(ASCII ≤ 420단어).
- **조합 시험(`tests/integration/image.test.ts`)**:
  1. 미설정 기본 번들에서 `cs_image_targets`·`cs_image_generate`·`cs_image_settings` 미노출 확인.
  2. 가짜 이미지 API 서버(`/v1/images/generations` `b64_json` + `/v1/images/edits` `url`) + 별도 출처 서명 URL 저장 서버 구성에서 `cs_image_targets` → 캐릭터 계보 포함 제안 카드 승인(`b64_json`) → `char.update` `stale` 전파 → `agent_run: true` 편집 요청(다른 출처 `url` 내려받기 시 `Authorization` 미전달 확인) → `cs_media_inspect` → `401`·`500` 비밀값·서명 쿼리 스크러빙 감사 검증.

## 시험

- **단위 시험**: `packages/catalog/src/index.test.ts`, `packages/image-provider/src/{entry,index}.test.ts`, `packages/image/src/{reducer,index}.test.ts`, `packages/ui-chat-cards/src/client/summary.test.ts`, `packages/procedures/src/skills.test.ts`.
- **조합 시험**: `tests/integration/image.test.ts`, `preset.test.ts`, `procedures.test.ts`, 전체 `pnpm test:integration`.

## 걸리는 규칙

- 클라이언트 타입 진입점(`@cs/catalog/types`, `@cs/catalog/image`, `@cs/image/types`)에 호스트 import 금지.
- 비밀값(`CS_IMAGE_KEY_REF` 값, `Bearer`, URL 자격 정보·서명 `?query`)을 기록·보고·상태·카탈로그·HTML·로그에 남기지 않는다.
- `as` 단언 금지, `.ts` 확장자, 한국어 화면 문자열(`strings.ts`), 영어 도구 설명(≤ 110단어)·스킬(ASCII ≤ 420단어) 준수.

## 결과 (2026-12-02)

- **구현 완료**:
  - `@cs/catalog`: `image` 프리미티브(`ImageFacts`, `ImageDraft`, `ImageRequest`, `ImageRunEvent`, `ImageLookups`), `PrimitiveTypes.image` 선언 및 `@cs/catalog/image` 클라이언트 안전 타입 진입점, `fakeImageEntry()`·`makeImagePng()` 시험 도구.
  - `@cs/image-provider`: `CS_IMAGE_BASE_URL`·`CS_IMAGE_MODEL`·`CS_IMAGE_KEY_REF`·`CS_IMAGE_MODELS`·`CS_IMAGE_SUPPORTS_EDIT` 설정 기반 OpenAI 호환 `POST /v1/images/generations`(JSON) 및 `POST /v1/images/edits`(멀티파트 `openAsBlob`/무복사) 카탈로그 프로바이더(`provider: "image-api"`, `target: "default"`), `redirect: "error"` 차단, DNS 해석 후 루프백/링크-로컬/사설 IP(및 IPv4 매핑 IPv6) 연결 전 거부 및 검증된 IP 소켓 고정(`ssrf.ts`), 다른 출처 서명 URL `Authorization` 헤더 제거·자격정보 URL 거부, PNG/JPEG/WebP 매직 바이트 스니핑·64 MiB 상한·`401`/`403` 본문 억제 및 키(원문·`\/`·URL 인코딩)·서명 쿼리(`?…`) 스크러빙.
  - `@cs/image`·`@cs/ui-chat-cards`: `image.settings`(`outsideHistory: true`, `agent: "none"`) 상시 등록, `whileServing(["image"])` 안에서만 `image.targets`(`cs_image_targets`)·`image.generate`(`cs_image_generate`) 노출, `gpu:<provider>/<target>` 직렬화, 4종 계보(`characters`·`locations`·`styles`·`source_docs`)·편집 입력(`images` + PNG `mask`)·`retake_of`/`replace` 전파·멀티 출력 `pending` 에셋 적재 및 `image.generate` 채팅 제안 카드 한국어 요약(`프롬프트`·`모델`·`크기`·`품질`·`배경 투명도`).
  - `@cs/bundle`·`@cs/procedures`: `cs-image`·`cs-image-provider` 번들 행 추가, `cs-generate.md` 절차 및 `skills.test.ts` 도구명 규칙 갱신.
- **검증** (**띄워 확인**, 2026-12-02):
  - `pnpm format && pnpm check`: `build`(12개 클라이언트 번들)·`typecheck`·`lint`(0경고·0오류)·`format:check`·단위 시험 219개 파일 3,107건 전부 통과.
  - `pnpm test:integration`: 67개 조합 시험 파일 전부 통과(`149 passed`, 조건부 6건 skipped — `tests/integration/image.test.ts` 2건 포함).
