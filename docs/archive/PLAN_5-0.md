# 5-0 — 기반 결함 수정 및 실행 안정화

계획 5~8을 올리기 전에 기반 점검(2026-12-02)에서 드러난 포맷·시험 레이스·클라우드 실행 추적·미디어 업로드·Blender 재시작 복구 결함을 고친다.

읽을 것: `docs/PLAN_DRAMA.md` ("5-0 기반 결함 수정 및 실행 안정화"), `docs/ARCHITECTURE.md` ("재시작 뒤 이어받기" · "Blender 렌더" · "생성 프로바이더" · "종류마다의 동작 (4-3)"), `docs/archive/PLAN_4-2b.md`, `docs/archive/PLAN_2-7.md`, `.prettierignore`, `tests/integration/cloud-fake.ts`, `tests/integration/comfy-fake.ts`, `packages/catalog/src/types.ts`, `packages/comfy/src/backend.ts` · `client.ts`, `packages/comfy-provider/src/run.ts`, `packages/blender/src/`.

## 지금의 동작

1. `.prettierignore`에 `.worktree`만 있고 `.claude`가 빠져 있어, `.claude/worktrees/<단계>` 아래의 파일이나 로컬 설정 파일이 `pnpm format:check`(`pnpm check`)에 걸린다.
2. `tests/integration/cloud-fake.ts`의 `jobStatus(id)`가 `/history/{id}`를 먼저 읽고 그다음 `/queue`를 읽는다. 실행이 그 두 읽기 사이에 끝나면 두 곳 모두에서 놓쳐 완료 직후 404를 돌려주는 레이스가 생긴다.
3. `@cs/comfy`(`client.ts`의 `kind === "cloud"`)는 `/job/{id}/status`가 404를 답해도 일반 `ComfyError`를 던져, `@cs/comfy-provider`의 `follow()`가 서버가 끊긴 것으로 보고 `unreachableMs`(15분) 동안 재시도한다. `knows`는 self-hosted ComfyUI 전용이므로(`expect(cloudClient().knows).toBeUndefined()`), 클라우드 상태 끝점의 404만 따로 구분해야 한다.
4. `@cs/comfy-provider`(`run.ts`)의 `uploadMedia`는 에셋 전체를 `assets.read()`로 읽어 `Uint8Array.from(bytes)`로 한 번 더 복사한 뒤 `Blob`을 만들고, `ComfyClient.uploadImage`는 항상 `overwrite=false`로 올려 같은 내용 해시 이름(`cs_<sha16>.<ext>`)을 다시 올릴 때마다 서버 `input/`에 ` (1)`, ` (2)` 사본이 쌓인다.
5. `@cs/blender`의 `blender.render`는 `resumable`이 아니며 `CsBlender` 플러그인이 내려갈 때 `lifetime` `AbortController`로 작업 서버의 실행을 취소·삭제해 기록을 `plugin_stopped`로 끝낸다. DSH 프로세스가 강제 종료되거나 재시작되면 진행 중이던 렌더를 이어받지 못한다.

## 설계

### 1. `.prettierignore`와 가짜 서버 결함 수정

- **`.prettierignore`**: `.worktree` 바로 아래에 `.claude`를 더한다.
- **`tests/integration/cloud-fake.ts` (`jobStatus`)**: `ComfyClient.hasTrace`와 같은 순서로 `/queue`를 먼저 읽고, 그다음 `/history/{id}`를 읽는다. 완료된 실행이 큐에서 히스토리로 한 잠금 안에서 옮겨지므로 두 읽기 사이에 실행이 빠져나가는 레이스가 사라진다.
- **`tests/integration/comfy-fake.ts` (`/upload/image`)**: 멀티파트 본문에서 일반 필드(`overwrite`)를 읽는 `multipartField`를 더하고, `overwrite=true`로 올라온 요청은 ` (1)` 접미사를 붙이지 않고 같은 이름으로 덮어쓰도록 맞춘다(`overwrite=false`일 때의 기존 동작은 그대로 둔다).

### 2. Comfy Cloud `404` 잃어버린 실행 즉시 실패

- **`@cs/comfy` (`backend.ts`, `client.ts`)**:
  - `ComfyUnknownJobError`(`ComfyError` 하위 클래스, `status = 404`)를 추가한다.
  - `ComfyClient.result(promptId)`(`kind === "cloud"`)에서 `/job/{id}/status`가 404를 답한 때만 `ComfyUnknownJobError`를 던진다(`/history_v2/{id}`나 `local`의 `/history/{id}` 404는 기존 `ComfyError`를 유지한다).
  - `ComfyClient.cancel(promptId)`는 `result()`가 `ComfyUnknownJobError`를 던지면 `"canceled"`로 답한다. `knows`는 Cloud에 두지 않는다.
- **`@cs/comfy-provider` (`run.ts`, `testing/fake-backend.ts`)**:
  - `follow()`의 폴링 `catch`에서 `ComfyUnknownJobError`를 만나면 `failingSince`를 세우지 않고 `lostAnswers`를 1 올리며, 연속 2회(`LOST_ANSWERS`)에 이르면 `ended = true`로 두고(서버에 `cancel`을 보내지 않음) `LOST_RUN_MESSAGE`로 즉시 실패한다.
  - 일시적(eventual consistency) 단발 404 뒤에 정상 응답(`pending`/`succeeded`)이 오면 `lostAnswers`를 0으로 되돌린다(`backend.knows === undefined`일 때). 중간에 다른 일시적 오류가 끼어도 `lostAnswers`는 초기화하지 않는다.

### 3. 미디어 입력 업로드 메모리 복사 제거 및 해시 이름 덮어쓰기

- **`@cs/catalog` (`types.ts`)**: `RunOptions.assets`에 선택적 `path?: AssetStore["path"]`를 더해 메모리 전용 테스트 리더의 호환성을 지키면서 실제 `AssetReader`가 로컬 경로를 줄 수 있게 한다.
- **`@cs/comfy` (`backend.ts`, `client.ts`)**: `UploadOptions { overwrite?: boolean }`와 `uploadImage(file, filename, options?)`를 두고 `form.set("overwrite", options?.overwrite === true ? "true" : "false")`를 보낸다(기본 `false`).
- **`@cs/comfy-provider` (`run.ts`)**:
  - `readInputBlob` 도우미로 `assets.path?.(asset)`이 로컬 파일 경로를 주면 Node의 `openAsBlob(path, { type: mime })`로 디스크 기반 `Blob`을 만든다(파일이 없을 때만 `assets.read`로 폴백).
  - 메모리 바이트에서 만들 때도 `bytes.buffer instanceof ArrayBuffer`이면 전체 복사를 하는 `Uint8Array.from(bytes)` 대신 `new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)` 뷰로 `Blob`을 만든다.
  - `uploadName`이 내용 해시 기반 이름(`cs_<sha16>.<ext>`)을 만들므로 `uploadMedia`는 `{ overwrite: true }`를 넘긴다.

### 4. `@cs/blender` 재시작 뒤 이어받기 (`resumable: true`)

- **`packages/blender/src/checkpoint.ts`**:
  - 체크포인트 형식(v1): `{ v: 1, job: string, started_at: string }`. `job`은 `WORKER_JOB_ID`(32자리 소문자 hex), `started_at`은 유효한 ISO-8601 타임스탬프로 strict zod 검증한다. 비밀값, 작업 서버 주소, 스크립트, 파일 경로는 넣지 않는다.
- **`packages/blender/src/types.ts`, `index.ts`**:
  - 플러그인 설정 `Config`에 테스트·패치용 선택 값 `pollMs?: number`를 더한다.
  - DSH가 내려갈 때 실행 중인 렌더를 취소·삭제하던 `lifetime` `AbortController`와 `plugin_stopped` 실패 처리를 걷어낸다(작업은 작업 서버에서 계속 돌고 다음 시작 때 이어받는다).
- **`packages/blender/src/render.ts`**:
  - `RenderInput.onStarted?(id: string)` 콜백을 `worker.start()` 직후에 불러 업로드·시작이 끝난 작업 ID만 체크포인트에 남긴다.
  - `resumeRender(input: ResumeRenderInput)`를 추가하고 폴링·프레임 검사·출력 수집·정리 로직을 `render`와 공유한다. `startedAt`과 `wallNow()`의 차이로 재시작 전 경과 시간을 `waitingSince`·`runningSince`에 반영해 `queueMs`와 `runLimitMs`가 재시작마다 초기화되지 않게 한다.
  - `resumeRender`는 이미 작업 서버에 작업이 있으므로 진입 시 또는 중간에 `signal`이 중단되면 `cleanup`으로 작업을 취소·삭제한 뒤 `STOPPED_MESSAGE`로 끝낸다.
  - `RENDER_FAILURES.cannotResume = "cannot_resume"`을 추가한다.
- **`packages/blender/src/operations.ts`**:
  - `blender.render`에 `resumable: true`를 선언한다.
  - 처음 실행(`context.checkpoint === null`)은 `onStarted`에서 `context.saveCheckpoint(checkpointValue(job, new Date().toISOString()))`를 부른다.
  - 재시작 뒤 이어받기(`context.checkpoint !== null`)는 체크포인트를 검증(`cannot_resume` 시 즉시 실패)한 뒤 입력 파일을 다시 스테이징·업로드하지 않고 `resumeRender`로 완료 판정·다운로드·에셋 가져오기·작업 정리를 마친다. `RenderRegistry`와 `blender.status({ record })`도 이어받은 실행에 그대로 연결된다.

## 시험

- **단위 시험**:
  - `@cs/comfy` (`client.test.ts`): Cloud `/job/{id}/status` 404의 `ComfyUnknownJobError` 구분, `/history_v2`·`local` 404와의 구분, `cancel` 404 처리, `uploadImage`의 `overwrite` 옵션.
  - `@cs/comfy-provider` (`run.test.ts`): Cloud 404 2회 즉시 실패(취소 미전송), 단발 404 회복, 중간 일시 오류와 중단 신호 처리, `assets.path` 기반 `openAsBlob` 우선·`Uint8Array` 뷰 무복사·`overwrite: true`.
  - `@cs/blender` (`checkpoint.test.ts`, `index.test.ts`, `render.test.ts`, `operations.test.ts`): 체크포인트 스키마 검증, 플러그인 종료 시 작업 유지, `onStarted` 순서, `resumeRender` 완료·실행 중·404 분실·작업 서버 재시작·취소·시간 누적, `blender.render` 체크포인트 저장·이어받기·`blender.status`·체크포인트 손상 실패·취소.
- **조합 시험**:
  - `tests/integration/cloud-fake.test.ts` 20회 연속 실행 무실패.
  - `tests/integration/comfy-fake.test.ts`: `overwrite: true` 업로드 시 중복 이름 접미사가 붙지 않는 것.
  - `tests/integration/comfy-provider.test.ts`: 같은 미디어 에셋으로 두 번 생성할 때 모두 `cs_<sha16>.<ext>` 이름으로 올라가는 것.
  - `tests/integration/comfy-kinds.test.ts`: Cloud 가짜 서버가 실행을 잊었을 때(`404`) 2회 폴링 후 취소 없이 `run_failed`로 끝나는 것.
  - `tests/integration/blender.test.ts`: 실제 DSH 2회 기동으로 진행 중이던 Blender 렌더를 재시작 뒤 이어받아 완료 에셋 수집·작업 삭제·체크포인트 제거 확인, 그리고 재시작 중 작업 서버가 작업을 잃은 경우 `worker_lost` 실패 확인.
  - 전체 `pnpm check` 및 `pnpm test:integration` 콘솔·페이지 오류 0건 통과.

## 나누기

- **A (`packages/catalog`, `packages/comfy`, `packages/comfy-provider`, `tests/integration/cloud-fake.ts`, `comfy-fake.ts`)**: `.prettierignore`, 가짜 서버 레이스/덮어쓰기 수정, Cloud 404 즉시 실패, 무복사·덮어쓰기 미디어 업로드.
- **B (`packages/blender`, `tests/integration/blender.test.ts`)**: `checkpoint.ts`, `render.ts`의 `resumeRender`, `operations.ts`의 `resumable: true`, `index.ts` 종료 시 유지, 조합 시험.

## 걸리는 규칙

- `@cs/comfy-provider`에는 서버 종류(`local`/`cloud`/`modal`) 분기를 두지 않고 백엔드(`@cs/comfy`)의 오류·메서드로 가른다(`docs/ARCHITECTURE.md`).
- 체크포인트(`.comfy-studio/checkpoints/<id>.json`)에는 비밀값, 서버·작업자 주소, 스크립트, 로컬 파일 경로를 넣지 않고 strict zod로 검증한다(`AGENTS.md`).
- 호스트 절반 코드는 Node가 바로 실행하므로 지울 수 있는 문법만 쓰고 상대 import에 `.ts` 확장자를 붙인다(`docs/CONVENTIONS.md`).
- 조합 시험은 한 번에 하나씩만 돌린다.

## 결과 (2026-12-02)

다섯 항목을 모두 구현하고 확인해 **띄워 확인**으로 마쳤다.

- **빌드·형식·시험**: `.prettierignore`에 `.claude`를 더했고, `tests/integration/cloud-fake.ts`의 `jobStatus()`를 `/queue` → `/history/{id}` 순서로 고쳐 완료 직후 404 레이스를 없앴다.
- **Comfy Cloud 404 즉시 실패**: `@cs/comfy/client`의 Cloud `result()`가 `/api/job/{id}/status` 404를 `ComfyUnknownJobError`로 던지고(Cloud에 `knows`를 두거나 `@cs/comfy-provider`에 종류 분기를 두지 않음), `@cs/comfy-provider/run`이 2회 연속 수신 시 취소 없이 즉시 `LOST_RUN_MESSAGE`로 실패하게 했다.
- **미디어 업로드 무복사·덮어쓰기**: `@cs/catalog`의 `RunOptions.assets`에 선택적 `path`를 열어 `@cs/comfy-provider/run`이 로컬 파일은 `openAsBlob`, 바이트는 복사 없는 `Uint8Array` 뷰 `Blob`으로 올리고, `cs_<sha16>.<ext>` 해시 이름 업로드에 `overwrite: true`를 넘기게 했다(`@cs/comfy/backend`·`client`, `tests/integration/comfy-fake.ts`).
- **Blender 재시작 이어받기**: `@cs/blender`에 v1 체크포인트(`{ v: 1, job, started_at }`)와 `resumeRender`(`started_at` 기반 경과 시간 누적)를 더하고, `blender.render`를 `resumable: true`로 선언했으며, `CsBlender`의 `lifetime` 종료 취소(`PLUGIN_STOPPED`)를 없애 DSH 재시작 뒤에도 작업 서버의 작업을 이어받아 결과를 수집하게 했다.
- **검증**: `pnpm check`(빌드·36개 패키지 및 루트 타입 검사·`oxlint` 751파일 0오류·Prettier 검사·단위 시험 192파일 2983테스트 통과), `tests/integration/cloud-fake.test.ts` 20회 연속 실행 전부 통과(각 6/6), 순차 `pnpm test:integration` 통과(61개 파일 전부 통과, 140통과·실제 서버 미설정 6건 건너뜀).
