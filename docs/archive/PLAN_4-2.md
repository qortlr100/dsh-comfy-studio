# 4-2 — 생성 프로바이더와 실행(local)

등록된 ComfyUI 서버를 카탈로그의 `graph` 항목으로 내놓고, 그 서버로 그래프를 실제로 돌린다. 첫 목표("채팅에서 워크플로 하나를 local ComfyUI로 실행하고, 결과 이미지가 가운데 갤러리에 뜬다")의 마지막 조각이다.

읽을 것: `docs/ARCHITECTURE.md` "카탈로그 계약"·"생성"·"서버 등록", `docs/LEGACY.md` "ComfyUI 연동"·"유지할 도메인 규칙", `packages/catalog/src/types.ts`(계약), `packages/catalog/src/testing/fake-provider.ts`(계약을 지키는 본), `packages/comfy/src/backend.ts`(`ComfyBackend`).

## 사용자가 정한 것 (2026-11-30, `docs/DECISIONS.md` "확정")

- 에이전트의 생성은 기본이 제안이고 프로젝트 설정으로 켠다(2-3d의 동작 그대로).
- 기존 `lib/comfy`의 남은 파일에도 4-0의 공개 조건이 적용된다. `runner.ts`는 새로 쓰고, 테스트는 옮기지 않고 동작만 보고 새로 쓴다. `sharp`를 더하지 않는다.
- 재시작 뒤 이어받기는 이 단계가 아니라 4-2b다. 이 단계는 실행을 따라가는 부분을 `resume`이 다시 쓸 수 있는 모양으로만 둔다.
- 생성은 전체에서 동시에 하나만 돈다. 실행 중의 미리보기 프레임은 싣지 않고, 진행은 노드와 단계 수로 보인다.
- 워크트리는 `.claude/worktrees/<이름>`에 둔다(Claude Code가 확인 없이 들어가는 자리다. 그 전의 `.worktree/<이름>`을 바꿨다).

## 만드는 것

### 1. 생성 프로바이더 `packages/comfy-provider` (`@cs/comfy-provider`, 번들 행 `cs-comfy-provider`)

호스트 절반만 있는 플러그인이다. `inject`는 `csCatalog`와 `csComfyServers`다.

- **등록.** 등록부의 서버 가운데 실행 자리가 되는 종류(`RUNNABLE_KINDS`, 이 단계에서는 `local`뿐)마다 `graph` 항목 하나를 등록한다. 열쇠는 `{ primitive: "graph", provider: "comfy", target: <서버 id> }`다. `csComfyServers.onChanged`가 오면 목록을 다시 읽어 맞춘다: 새 서버는 등록하고, 없어진 서버는 빼고, 이름이나 종류나 주소가 바뀐 서버는 빼고 다시 등록한다. 맞추기는 한 번에 하나씩 돈다. 플러그인이 내려가면 전부 뺀다.
- **`description`**: 영어 한 문장(에이전트가 읽는다). 서버의 이름과 종류를 담는다.
- **`facts()`**: `{ label: 서버 이름, kind, system }`. `system`은 `systemStats()`의 답(버전, 장치)이다. 15초 동안 캐시하고 서버가 바뀌면 버린다. 닿지 못하면 거절한다.
- **`validate(draft)`**: 프로바이더가 이미 가진 노드 카탈로그(`@cs/comfy/node-catalog`의 캐시)가 있으면 `@cs/comfy/graph-patch`의 `validateGraph`로 검사해 오류만 문장으로 돌려준다. `draft.media`가 가리키는 자리의 리터럴은 판단하지 않는다. 가진 것이 없으면 빈 목록을 주고 뒤에서 카탈로그를 받아 둔다(기다리지 않는다). 계열에 어긋나는 값의 경고는 여기서 내지 않는다(막지 않는 경고다. 4-4).
- **`run(request, { dir, assets, signal })`**: 아래 "실행".
- **서버 조회**(`nodeCatalog`, `listModelFiles`, `modelFileMetadata`, `listRuns`): 백엔드에 그 메서드가 있는 종류의 항목에만 둔다. 백엔드로 넘기는 얇은 층이다.
- **`resume`은 두지 않는다**(4-2b).

### 실행

`run`은 순회가 시작될 때까지 아무것도 하지 않는다. 계약의 문장(`packages/catalog/src/types.ts`의 `CatalogEntry`)을 그대로 지킨다.

1. 이미 중지돼 있으면 아무것도 보내지 않고 거절한다.
2. `csComfyServers.open(id)`로 백엔드와 그 서버의 비밀값을 지우는 함수를 얻는다(아래 3).
3. **미디어 입력 올리기.** 요청의 그래프를 복사한다(받은 그래프를 바꾸지 않는다). 미디어 입력마다 `assets.get`과 `assets.read`로 읽어 `backend.uploadImage`로 올리고, 돌려받은 값을 복사본의 `graph[node].inputs[input]`에 써넣는다. 올리는 이름은 에셋 id에서 만든다(`cs_<id 앞 16자>.<확장자>`. 같은 에셋을 다시 올려도 이름이 같다). 그래프에 그 노드가 없거나, 에셋이 512 MB를 넘으면 `RequestRejected`다. 다시 인코딩하지 않는다(기존 앱의 `input-image.ts`가 `sharp`로 하던 정규화는 옮기지 않는다. 채팅 첨부는 dsh가 이미 정규화한 사본이고, 올린 파일은 ComfyUI가 읽는 대로 둔다).
4. **제출.** `backend.queuePrompt(graph, clientId)`. 서버가 그래프를 실행하지 않고 거절하면(검증 실패, HTTP 400) `RequestRejected(문제 목록)`으로 거절한다. 그 밖의 실패(닿지 못함 등)는 `Error`다.
5. `queued { run: promptId, graph }`를 낸다.
6. **따라가기**(`follow`. `resume`이 다시 쓸 수 있게 제출과 떼어 둔다). 완료 판정은 `backend.result(promptId)` 폴링이다(기존 규칙). 백엔드에 `openSocket`이 있으면 WebSocket을 열어 진행 이벤트(`parseWsMessage`)를 `progress { node, value, max }`로 낸다. 소켓은 있으면 좋은 것이다: 열리지 않거나 끊겨도 실행은 폴링으로 끝까지 간다. 소켓이 "끝났다"는 신호를 주면 바로 한 번 폴링한다. 폴링 간격은 1초에서 시작해 실행이 길어지면 3초까지 늘린다. 진행을 주는 폴링 결과(작업 큐 종류)는 그것도 `progress`로 낸다.
7. **출력 모으기.** 성공하면 출력 파일마다 `backend.view`의 흐름을 `dir` 바로 아래의 겹치지 않는 이름으로 쓴다(512 MB 상한, `capBytes`). 다 쓴 뒤에 `output { node, name, mime, path, preview }`를 낸다. `preview`는 서버의 임시 출력(`type: "temp"`)이고, 저장된 출력이 하나라도 있으면 임시 출력은 내지 않는다. 그 뒤 `releaseOutputs`가 있으면 부르고(실패는 로그만) `done`을 낸다.
8. **실패.** 서버가 실패로 끝냈으면 그 사유로 거절한다. 사유는 비밀값을 지우고 1,000자로 자른다.
9. **중지.** `signal`이 중지되면 `backend.cancel(promptId)`를 한 번 부른다. `canceled`면 거절한다. `finished`면 출력과 `done`까지 낸다. `running`이면 서버의 끝 상태를 30초까지 기다린 뒤(성공으로 끝났으면 출력과 `done`, 아니면 거절), 그때까지 모르면 거절한다. `cancel`이 던지면 계속 따라가다 30초 뒤에 거절한다. 거절하는 값은 `signal.reason`이 `Error`면 그것이다.
10. **순회를 일찍 그만둔 때**(`return()`): 끝나지 않은 실행이면 `cancel`을 한 번 보내고 기다리지 않는다. 어떻게 끝나든 소켓을 닫고 `dir`에 더 쓰지 않는다.

**실행 중에 서버가 등록부에서 빠지면** 그 실행은 이미 쥔 백엔드로 끝까지 간다(항목이 빠지는 것은 새 실행을 막을 뿐이다). **한 항목에서 동시에 도는 실행**은 프로바이더가 막지 않는다(프로젝트 계층의 스케줄러가 `gpu` 자원을 하나로 센다).

### 2. 끝나지 않은 기록의 진행 — 프로젝트 계층과 화면용 API

기록 파일에 쓰지 않는, 메모리에만 있는 값이다.

```ts
// @cs/project/types
export interface RecordProgress {
  /** 지금 도는 것의 짧은 이름(생성이면 노드의 제목이나 클래스). 모르면 null. */
  label: string | null;
  /** 지금 부분 안의 단계. 말해 주지 않으면 null. */
  step: { value: number; max: number } | null;
  /** 호출의 몇째 부분인지, 1부터(생성이면 배치의 몇째 실행). */
  part: { index: number; count: number } | null;
}
```

- `OperationContext.progress(progress: RecordProgress): void` — 실행 중인 기록의 진행을 알린다. 읽기 연산(`record`가 null)에서는 아무것도 하지 않는다. 기록이 끝난 뒤의 호출도 아무것도 하지 않는다.
- `ProjectEvent`에 `{ kind: "progress"; record: RecordId; progress: RecordProgress }`를 더한다. 기록마다 200 ms에 한 번까지만 내고, 마지막 값은 늦더라도 꼭 낸다. 기록이 끝나면 대기 중인 것을 버린다(끝난 뒤에 `progress`가 가지 않는다). 끝났다는 것은 지금처럼 `update` 이벤트가 알린다.
- `CsProject`에 지금 값을 읽는 길(`progressOf(projectId): Record<RecordId, RecordProgress>`. 끝나지 않은 기록의 것만).
- 화면용 API: `GET /api/cs/state`의 답에 `progress`(위 표)를 더하고, 이벤트 스트림은 `progress` 프레임을 그대로 흘린다. `@cs/api/wire`의 타입을 맞춘다.

### 3. 서버 등록부에 더하는 것 (`@cs/comfy-servers`)

`csComfyServers.open(id): Promise<{ server: ServerView; backend: ComfyBackend; scrub(text: string): string }>`. `scrub`은 그 서버의 비밀값(지금 풀린 값)을 `scrubMessage`로 지우는 함수다. 프로바이더는 비밀값을 받지 않는다. `backend(id)`는 그대로 둔다.

### 4. 생성 기능 컴포넌트 (`@cs/generation`)

`runBatch`가 `progress` 이벤트를 `context.progress`로 넘긴다: `label`은 그 노드의 `_meta.title`이나 `class_type`, `step`은 값과 최댓값이 둘 다 있을 때, `part`는 배치의 몇째 실행인지다. 실행이 큐에 들어간 때(`queued`)에도 한 번 알린다(`label: null`).

### 5. 화면

- 셸의 피드(`ctx.csShell`)가 `progress`를 든다: 상태를 읽을 때 채우고, `progress` 이벤트가 오면 상태를 다시 읽지 않고 그 기록의 값만 바꾼다. 끝난 기록의 값은 버린다.
- 갤러리의 "끝나지 않은 기록" 줄과 생성 화면의 배치에 진행을 보인다: 노드 이름, 단계(`ProgressBar`), 몇째 실행.

### 6. 시험

- 프로바이더의 단위 시험: 메모리 안의 가짜 `ComfyBackend`로 계약의 문장마다(제출 전 거절, 거절, 성공과 출력, 임시 출력, 실패, 중지의 세 결과, 일찍 그만두기, 소켓 없이, 받은 그래프를 바꾸지 않는 것, 비밀값이 사유에 없는 것).
- 조합 시험용 가짜 ComfyUI 서버(`tests/integration/comfy-fake.ts`)에 실행 쪽을 더한다: `/prompt`, `/history/<id>`, `/view`, `/upload/image`, `/queue`, `/interrupt`, `/object_info`, `/ws`. 대본으로 늦추기·실패·거절을 고른다.
- 조합 시험 `tests/integration/comfy-provider.test.ts`: 실제 dsh에서 서버를 등록하면 카탈로그에 실행 자리가 생기고, 워크플로를 가져와 `gen.run`을 하면 이벤트 스트림에 `progress`가 오고 출력이 검토 대기 에셋으로 들어온다. 거절은 기록을 남기지 않거나 `not_queued`다. 멈추기는 서버에 취소가 간다. 서버를 지우면 실행 자리가 없어진다.
- 조합 시험 `tests/integration/first-goal.test.ts`: 가짜 LLM의 에이전트가 `cs_gen_run`을 부르고(프로젝트 설정으로 바로 실행을 켠 상태) 결과 이미지가 갤러리에 뜬다.
- 실제 서버: `CS_TEST_COMFY_URL`을 준 때만 도는 시험 하나(`EmptyImage` → `PreviewImage`. 모델이 필요 없고 서버의 출력 폴더에 남기지 않는다). 그리고 실제 모델 파일로 샘플러가 도는 실행을 한 번 띄워 본다.

## 나누기

| 묶음 | 파일 | 등급 |
| --- | --- | --- |
| A 프로바이더 | `packages/comfy-provider/**`(새로), `packages/comfy-servers/src/`의 `open` | 상위 |
| B 진행의 길 | `packages/project/src/**`, `packages/api/src/**` | 상위 |
| C 가짜 ComfyUI | `tests/integration/comfy-fake.ts` | 표준 |
| D 잇기와 화면 | `packages/generation/src/**`, `packages/ui-shell/src/client/**`, `packages/ui-gallery/**`, `packages/ui-generation/**`, 조합 시험 | 표준(A·B·C 뒤) |
| 지휘 | 번들의 행, 루트 `package.json`, 문서, 실제 서버 확인 | — |

## 걸리는 규칙

- ComfyUI 서버 호출은 `ComfyBackend`를 통해서만 한다. 키는 `@cs/comfy-servers`만 다룬다.
- 프로바이더가 내놓는 글(사실, 문제, 거절 사유, 오류)에 비밀값이 없어야 한다.
- `/prompt` 검증 실패는 실행으로 세지 않는다(`RequestRejected`).
- 실행 추적, 결과 수집, 취소 판정은 프로바이더 한 곳에서 한다.
- 워크플로는 템플릿이다: 프로바이더는 받은 그래프를 바꾸지 않는다.
- 호스트 절반은 지울 수 있는 문법만 쓰고 상대 import에 `.ts`를 붙인다. 코드와 주석은 영어, 화면의 글은 한국어(`strings.ts`).
- 기존 `comfy-studio` 저장소는 읽기만 한다. 코드와 시험을 옮기지 않는다.

## 결과 (2026-11-30)

계획대로 만들었다. 구조와 동작은 `docs/ARCHITECTURE.md` "생성 프로바이더"와 "끝나지 않은 기록의 진행"에 있다.

계획에 없던 것과 계획과 달라진 것:

- **일부만 검증에 실패한 제출.** ComfyUI는 출력 노드 가운데 일부만 검증에 실패하면 200으로 답하면서 나머지를 큐에 넣는다. 옮겨 온 클라이언트는 이것을 상태 코드 없는 오류로 던져서, 프로바이더가 닿지 못한 것과 가릴 수 없었고 큐에 든 실행이 서버에 남았다. 연동 라이브러리에 `ComfyValidationError`(큐에 든 실행의 id를 싣는다)를 더했고, 프로바이더는 그 실행을 걷어낸 뒤 통째로 거절한다.
- **폴링이 실패할 때.** 계획에 없었다. 5초마다 다시 하고 15분 동안 이어서 실패하면 실행을 실패로 끝내며, 그때 취소를 한 번 보낸다(기존 앱의 동작).
- **받지 못한 출력.** 계획에 없었다. 하나를 받지 못하면 그것만 빼고 로그에 적으며, 전부 받지 못한 때만 실패다. 서버가 따로 들고 있는 출력 사본(`releaseOutputs`)은 전부 받은 때만 놓는다.
- **소켓은 제출 전에 연다.** 한가한 서버는 제출에 답하기 전에 실행을 시작할 수 있어서, 먼저 열어 온 프레임을 들고 있다가 실행 id에 묶는다.
- **시간 값은 플러그인의 구성이다**(`pollFirstMs`, `pollMaxMs`, `pollRampMs`, `pollRetryMs`, `unreachableMs`, `cancelWaitMs`). 조합 시험이 패치로 줄여서 쓴다.
- **`validate`**는 노드 카탈로그가 없어도 미디어 입력의 노드가 그래프에 없는 것은 알린다. 가진 카탈로그가 5분을 넘었으면 쓰지 않고 뒤에서 다시 받는다.
- **셸의 진행 값의 열쇠는 문자열이다**(`RecordId`의 상표를 붙이지 않았다. 화면은 기록 id를 문자열로 든다).
- **생성 화면의 목록 줄**은 진행을 글로만 보인다. 줄이 버튼이라 막대를 넣지 않았고 막대는 상세에 있다.
- **실제 서버의 샘플러 실행을 보지 못했다.** 사용자의 서버에는 범용 체크포인트가 없고 그 서버의 모델로 도는 그래프를 받지 못했다. 실제 서버로는 모델이 필요 없는 그래프(`EmptyImage` → `PreviewImage`)를 돌려 제출부터 에셋까지의 길을 봤고, 단계 진행은 가짜 서버로 봤다.

시험: 프로바이더의 단위 시험 53개, 조합 시험 `comfy-fake`(14), `comfy-provider`(9, 그 가운데 하나는 실제 서버가 있을 때만), `first-goal`(1), `progress-view`(1).
