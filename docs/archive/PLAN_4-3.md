# 4-3 — 서버 종류 확장

Comfy Cloud(`cloud`)와 Modal(`modal`)을 생성 프로바이더의 실행 자리로 잇는다. RunPod Serverless(`runpod`)는 잇지 않고, 설정 화면에서 고르지 못하게 한다.

읽을 것: `docs/ARCHITECTURE.md` "카탈로그 계약"·"서버 등록"·"생성 프로바이더"·"재시작 뒤 이어받기"·"설정 화면", `docs/LEGACY.md` "ComfyUI 연동", `docs/archive/PLAN_4-2.md`, `docs/archive/PLAN_4-2b.md`, `packages/comfy/src/client.ts`·`modal/client.ts`와 그 단위 시험, `packages/comfy-provider/src/run.ts`.

## 사용자가 정한 것 (2026-11-30, `docs/DECISIONS.md` "확정")

- 4-3은 Comfy Cloud와 Modal만 잇는다. RunPod Serverless는 잇지 않고 연동 라이브러리의 RunPod 구현은 그대로 둔다. 실행 자리가 되지 않는 RunPod 종류를 설정 화면에서 고르지 못하게 하는 일은 4-3에 넣는다.
- 잇는 종류는 실제 끝점으로 한 번씩 확인한다. 사용자가 설정 화면에서 서버와 키를 등록하고 Claude가 돌린다. 키는 Claude가 읽지 않는다. 이 단계의 구현은 가짜 서버로만 확인하고, 실제 끝점의 확인은 사용자가 서버를 등록한 뒤의 일로 남는다.

## 지시로 받은 것 (지휘 세션, 2026-11-30)

- 순서는 Cloud 먼저, 그다음 Modal.
- 설정 화면의 폼에서 RunPod 종류를 숨긴다. 이미 등록된 RunPod 서버는 목록에 남고 실행 자리가 아니라고 표시한다. 무엇이 실행 자리인지는 프로바이더의 `RUNNABLE_KINDS`가 정한다.
- 동시에 도는 생성의 수는 지금대로다: 모든 서버를 통틀어 `gpu` 기록 하나. 프로젝트 계층의 스케줄러는 자원 종류마다 한도 하나이고, 서버마다의 한도는 그 계약을 바꾼다. `docs/DECISIONS.md` "전제"에 4-3의 기본값으로 적는다.

## 코드에서 읽은 것 (소스 확인, 2026-11-30)

프로바이더의 계약(`CatalogEntry.run`·`resume`, `packages/catalog/src/types.ts`)에 대어 본 종류마다의 동작이다. 실제 서비스는 미확인이다: 아래는 `@cs/comfy`의 클라이언트가 보내는 것과 그 단위 시험의 모양이다.

| 할 일 | `cloud` (`ComfyClient`, kind `cloud`) | `modal` (`ModalClient`) |
| --- | --- | --- |
| 인증 | 요청마다 `X-API-Key`. 소켓은 `?token=` | 요청마다 `Modal-Key`·`Modal-Secret`(토큰 `<id>:<secret>`의 두 쪽) |
| 리다이렉트 | 키를 실은 요청은 따라가지 않는다(`isRedirect` → 실패). `/view`만 직접 따라가고 다른 출처로는 키를 보내지 않는다 | 모든 요청이 `redirect: "manual"`이고 리다이렉트는 실패다 |
| 제출 | `POST /api/prompt {prompt, client_id, extra_data.api_key_comfy_org}`. 400은 거절, 200에 `node_errors`면 `ComfyValidationError`(큐에 들어간 `prompt_id` 포함) | `POST /run {input:{workflow}}` → `{id}`(Modal 호출 id). 게이트웨이는 그래프를 검증하지 않는다: 검증 실패는 워커 안에서 나 작업이 `FAILED`로 끝난다 |
| 진행 | 소켓 `/ws?clientId&token`(로컬과 같은 프레임) | 소켓 없음. `GET /status/{id}`의 `IN_PROGRESS`에 `{node, value, max}`가 실린다(폴링 진행) |
| 완료 판정 | `GET /api/job/{id}/status`(`success`·`error`·`non_retryable_error`·`lost`·`cancelled`), 성공이면 `GET /api/history_v2/{id}`의 출력 | `GET /status/{id}`(RunPod 작업 API 모양). 모르는 id(404)는 실패다 |
| 출력 | `GET /api/view` → 302로 저장소의 서명 주소. 클라이언트가 직접 따라가고 키는 같은 출처에만 보낸다 | `GET /files/output/<볼륨 경로>`. 내용 형식이 없으면 파일 이름으로 정한다 |
| 출력 정리 | 없음 | `releaseOutputs`: `DELETE /files/output/<경로>` 뒤 `DELETE /jobs/{id}` |
| 취소 | `POST /api/queue {delete}` → `GET /api/queue`로 실행 중인지 → `POST /api/interrupt {prompt_id}`, 아니면 작업 상태로 `finished`·`canceled` | `POST /cancel/{id}`이 그 뒤의 상태를 답한다: `CANCELLED` → `canceled`, 아직 → `running`, 끝남 → `finished` |
| 입력 올리기 | `POST /api/upload/image`(multipart, 로컬과 같다) | `PUT /inputs/<이름-6자>`(같은 이름을 조용히 덮어써서 꼬리를 붙인다). 파일 전체를 메모리에 올린다 |
| 노드 카탈로그 | `GET /api/object_info`(통째로) + 계정 모델 라이브러리(`/api/features`, `/api/assets`) | 볼륨의 스냅샷 `GET /object_info`(ETag, GPU를 깨우지 않는다) + `GET /inputs`. 워커가 한 번도 뜨지 않았으면 404 |
| 연결 테스트 | `GET /api/system_stats` | `GET /health`(GPU를 깨우지 않는다) |
| `listRuns`·`listModels` | 없음(`HISTORY_SERVER_KINDS`·`MODEL_META_SERVER_KINDS`는 `local`뿐) | 없음 |
| `knows` | 없음. 모르는 작업에 무엇을 답하는지 확인하지 못했다. 잃어버린 작업은 상태 `lost`(실패)이거나 상태 요청의 실패(15분 뒤 실패)로 끝난다 | 없음. 필요 없다: 모르는 id는 `result()`가 404로 실패를 답한다 |
| 재시작 뒤 `resume` | 작업 id가 그대로 유효하다. 소켓은 열지 않는다(진행 없음) | 호출 id가 그대로 유효하다. 결과가 Modal에서 사라지면 게이트웨이가 볼륨의 작업 기록으로 답한다. 진행은 폴링이라 이어받은 실행도 진행이 보인다 |

### 프로바이더의 로컬 전제가 깨지는 곳

- **"검증은 제출 때 한다"**: Modal은 제출(`/run`)이 그래프를 보지 않는다. 노드 카탈로그(스냅샷)가 있으면 `validate()`가 기록 전에 막고, 없으면 워커가 실패시킨 실행은 `not_queued`가 아니라 `run_failed`다. 실행으로 센다. 워커가 검증 실패를 따로 알리는 모양을 확인하지 못해 가리지 않는다.
- **"소켓이 진행을 준다"**: Modal의 진행은 폴링으로 온다. `follow`가 이미 `result()`의 `progress`를 낸다(RunPod를 위해 있던 길). 이어받은 Modal 실행에도 진행이 있다.
- **"서버가 모르는 실행을 '아직'으로 답한다"**: 로컬만의 일이다. Modal은 404로 실패를 답하고, Cloud는 `knows`가 없다.
- **시간**: Modal의 GPU 콜드 스타트는 몇 분이 걸릴 수 있지만 그동안 게이트웨이가 `IN_QUEUE`로 답하므로 폴링은 대기일 뿐이다. 게이트웨이 자체(CPU)의 콜드 스타트는 요청 하나의 제한 시간(30초) 안이다. Modal 제어 평면의 일시 오류는 게이트웨이가 503으로 답한다: 폴링의 실패로 세어 5초마다 다시 묻고 15분이 지나야 실패한다. 이 값들이 Cloud와 Modal에도 맞으므로 **종류마다의 시간 구성을 두지 않는다**.
- **"출력 사본이 서버에 남아도 된다"**: Modal은 볼륨의 출력을 지워야 한다(`releaseOutputs`). 프로바이더는 출력을 다 받은 때만 부른다(4-2의 그대로).

## 고칠 것 (라이브러리)

- **`ComfyClient.view`가 리다이렉트를 따라갈 때 앞 응답의 본문을 놓지 않는다.** 연결이 가비지 수집 때까지 남는다(리소스 누수). 따라가기 전에 본문을 취소한다. 단위 시험.
- **라이브러리가 서버의 글을 그대로 콘솔에 찍는다.** Cloud 모델 라이브러리를 못 읽은 때의 경고(서버의 오류 글)와 Modal 작업 결과의 경고(`errors` 목록과 받을 수 없는 출력의 이름). 둘 다 `scrubMessage`를 거치지 않는다. Cloud의 경고는 상태 코드만 찍게 바꾸고, Modal의 경고는 결과에 싣는다(`HistoryResult`의 성공에 선택 칸 `warnings`). 프로바이더가 그 서버의 `scrub`을 거쳐 로그에 쓴다. 단위 시험.
- **Modal의 볼륨 경로를 모양 검사 없이 주소로 쓴다.** 작업 결과의 `data`(볼륨 경로)에 `..` 조각이 있으면 주소가 정규화되어 게이트웨이의 다른 경로를 읽거나 지울 수 있다(`DELETE`). `.`·`..`·빈 조각이 있는 경로는 받지도 지우지도 않는다. 단위 시험.
- `ComfyBackend` 인터페이스는 바꾸지 않는다.

## 만드는 것

1. **프로바이더**: `RUNNABLE_KINDS`가 `local`, `cloud`, `modal`이 된다. 종류를 가르는 `if`를 `follow`에 넣지 않는다: 종류마다 다른 것은 이미 백엔드의 선택 메서드(`openSocket`, `releaseOutputs`, `knows`)와 `result()`의 `progress`가 가른다. 더하는 것은 결과의 `warnings`를 로그에 쓰는 것과 주석·문서다.
2. **실행 자리가 되는 종류의 목록은 등록부의 타입 모듈에 둔다**(`RUNNABLE_SERVER_KINDS`, `@cs/comfy-servers/types`). 프로바이더의 `RUNNABLE_KINDS`는 그것이다. 설정 화면(브라우저)이 같은 목록을 읽는다. 고른 까닭: 폼은 서버가 하나도 없을 때도 어느 종류를 보일지 알아야 하므로 카탈로그(등록된 항목)로는 정할 수 없다. 프로바이더 패키지는 브라우저가 읽을 수 없고(cordis를 가져온다), 등록부의 타입 모듈은 이미 종류마다의 정보(`KIND_SECRETS`)를 브라우저와 나눈다. 라우트도 바뀌지 않는다.
3. **설정 화면**: 폼의 종류 고르기는 실행 자리가 되는 종류만 보인다. 고치는 서버의 종류가 그 밖이면(등록된 RunPod 서버) 그 종류도 보인다(지금 값을 그릴 수 있게). 목록은 실행 자리가 아닌 서버에 "실행 자리 아님" 표시와 한 줄 설명을 단다(`data-cs-server-runnable`). 빈 목록의 설명에서 RunPod를 뺀다. 등록부의 라우트는 RunPod를 계속 받는다(지시가 화면만 말한다. 저장된 레코드와 시험이 그대로다).
4. **가짜 서버** (조합 시험):
   - `tests/integration/cloud-fake.ts`: 가짜 ComfyUI(`comfy-fake.ts`)의 실행 엔진을 Cloud 모양으로 연다. `/api` 아래의 경로, `X-API-Key`, `token` 쿼리의 소켓, 작업 상태와 `history_v2`, 모델 라이브러리 두 경로, `/api/view`는 다른 출처의 가짜 저장소로 302. 모양은 `client.ts`와 `client.test.ts`에서 가져온다.
   - `tests/integration/modal-fake.ts`: 게이트웨이 하나. 프로필 경로, `Modal-Key`·`Modal-Secret`, `/health`, 스냅샷 `/object_info`(ETag), `/inputs`, `/run`, `/status`, `/cancel`, `/files/…`, `/jobs/…`. 실행은 콜드 스타트 동안 `IN_QUEUE`, 단계마다 `IN_PROGRESS`, 그다음 볼륨의 출력과 `COMPLETED`. 모양은 `modal/client.ts`, `runpod/protocol.ts`와 그 단위 시험에서 가져온다.
   - 둘 다 자기 작은 시험(`cloud-fake.test.ts`, `modal-fake.test.ts`)이 있다: 실제 클라이언트로 한 바퀴.
5. **조합 시험 `tests/integration/comfy-kinds.test.ts`**: 종류마다 설정 라우트로 가짜 키와 함께 등록 → 실행 자리 → 워크플로 실행(`queued → done`, 검토 대기 에셋) → 키가 `/api/cs/state`·페이지·dsh 출력·home의 파일(자격 증명 파일 밖)에 없다 → 멈추기(그 종류의 취소가 간다) → 거절(Cloud: `not_queued`, Modal: 워커의 실패가 `run_failed`) → 재시작 뒤 이어받기(`resume.test.ts`의 틀).
6. **설정 화면 시험**: `settings-view.test.ts`에 숨긴 종류와 실행 자리 표시, 라이트와 다크, 콘솔 문제 없음.

## 확인하지 못하는 것

- 실제 Comfy Cloud와 Modal 게이트웨이(미확인). 키가 없고 찾지 않는다. 사용자가 설정 화면에서 서버를 등록한 뒤의 일이다.
- Cloud에 `/api/queue`·`/api/interrupt`가 있는지, 실행 중인 작업이 `/api/queue`의 `queue_running`에 오는지. 없으면 멈추기가 서버에 닿지 않고 그 작업은 끝까지 돈다(과금). 실제 끝점의 확인에서 본다.
- Cloud의 소켓이 로컬과 같은 프레임(`prompt_id` 포함)을 보내는지. 아니면 진행이 없을 뿐 실행은 끝까지 간다.
- Modal 워커가 검증 실패를 어떤 모양으로 알리는지.

## 시험

- 단위: 프로바이더를 종류 모양의 가짜 백엔드로(`testing/fake-backend.ts`에 폴링 진행과 결과의 `warnings`를 더한다). 고친 클라이언트는 fetch 모의로.
- 조합: 위 4·5·6, 그리고 기존 `comfy-provider`, `resume`, `comfy-servers`, `first-goal`.

## 실제 끝점 확인 (사용자의 차례)

실제 Comfy Cloud와 Modal 게이트웨이는 미확인이다. 사용자가 정한 대로(2026-11-30) 사용자가 서버와 키를 등록하고 Claude가 돌린다. Claude는 키를 읽지 않는다.

1. 사용자가 dsh를 띄우고(`pnpm dsh:start`) 설정 → "ComfyUI 서버"에서 Comfy Cloud 서버(주소와 API 키)와 Modal 서버(게이트웨이 주소와 프로필 경로, 프록시 토큰 `<id>:<secret>`)를 더하고 "연결 테스트"가 되는지 본다. 이 home은 시험용으로 따로 두면 좋다(`DSH_HOME=<경로> pnpm dsh:start`).
2. Claude에게 그 home의 경로와 서버 id만 알린다(설정 화면의 목록 행의 `data-cs-server`, 또는 `GET /api/cs/comfy-server/list`의 `id`). 주소·키·작업 공간 이름은 알리지 않아도 된다.
3. Claude가 아래의 시험을 돌린다. 종류마다 작은 이미지 실행 한 번이다.

제안하는 시험(아직 만들지 않았다): `tests/integration/comfy-kinds.test.ts`에 `CS_TEST_REAL_HOME`(사용자가 준비한 dsh home)과 `CS_TEST_REAL_SERVER`(서버 id)를 준 때만 도는 경우를 더한다. 그 home으로 dsh를 띄우고(기본 시간 구성, Modal의 콜드 스타트를 위해 실행 한도는 10분), 카탈로그에 그 id가 실행 자리로 있는지 보고, 모델이 필요 없는 그래프(`EMPTY_GRAPH`: `EmptyImage` → `PreviewImage`)로 프로젝트에서 한 번 돌려 `done`과 검토 대기 에셋 하나를 본다. 키는 시험이 받지 않고 home의 자격 증명 저장소에만 있다. 시험이 쓰는 프로젝트 폴더는 임시 사용자 홈 아래에 둔다. 확인할 것: 진행이 보이는지(Cloud의 소켓 프레임), 멈추기가 서버에 닿는지(Cloud의 `/api/queue`·`/api/interrupt`), Modal의 출력 정리.

## 결과 (2026-11-30)

- **만든 것.** `RUNNABLE_SERVER_KINDS`(`@cs/comfy-servers/types`)가 `local`, `cloud`, `modal`이고 프로바이더의 `RUNNABLE_KINDS`가 그것이다. 프로바이더에 종류를 가르는 분기와 종류마다의 시간 구성은 없다. 더한 것은 결과의 `warnings`를 서버의 `scrub`을 거쳐 로그에 쓰는 것뿐이다. 설정 화면의 폼은 실행 자리가 되는 종류만 내놓고(고치는 RunPod 서버는 자기 종류를 보인다), 목록은 RunPod 서버에 "실행 자리 아님"과 한 줄 설명을 단다(`data-cs-server-runnable`). 빈 목록의 설명에서 RunPod를 뺐다.
- **고친 라이브러리 결함**(모두 단위 시험과 함께):
  - `ComfyClient.view`가 리다이렉트를 따라갈 때 앞 응답의 본문을 놓지 않았다(`client.test.ts`).
  - Cloud 모델 라이브러리를 못 읽은 때 서버의 글을 그대로 콘솔에 찍었다. 이제 상태 코드만 찍는다(`client.test.ts`).
  - Modal 작업 결과의 경고(워커의 `errors`, 받을 수 없는 출력)를 그대로 콘솔에 찍었다. 이제 `HistoryResult`의 성공에 선택 칸 `warnings`로 넘기고 프로바이더가 지운 뒤 로그에 쓴다(`modal/client.test.ts`, `run.test.ts`). `ComfyBackend` 인터페이스는 바뀌지 않았다.
  - Modal 볼륨 경로의 빈·`.`·`..` 조각과 제어 문자를 거르지 않아, 워커가 준 경로로 게이트웨이의 다른 경로를 읽거나 지울 수 있었다. 이제 그런 출력은 받지도 지우지도 않고 경고로 남긴다(`safeVolumePath`, `modal/client.test.ts`).
  - **조합 시험이 찾은 것**: 옵션 없는 옛 모양의 선택 입력(`[["a.safetensors"]]`. ComfyUI가 실제로 이렇게 내는 노드가 있다)에 Cloud 모델 라이브러리를 합치면 `[목록, undefined]`가 되고, JSON을 거쳐 `[목록, null]`이 되어 `workflow.create`가 "Cannot read properties of null (reading 'image_upload')"로 실패했다. 합칠 때 길이를 지키고(`model-loaders.ts`), 필드를 읽을 때 `null` 옵션을 견디게 했다(`workflow.ts`). 단위 시험 `model-loaders.test.ts`, `workflow.test.ts`.
- **가짜 서버.** `cloud-fake.ts`는 가짜 ComfyUI(`comfy-fake.ts`)의 실행 엔진 앞에 선 번역기다: `/api` 경로와 `X-API-Key`, `extra_data`의 키, 작업 상태와 `history_v2`, 다른 출처의 저장소로 가는 302, 모델 라이브러리, `token` 쿼리로 여는 소켓(엔진의 `/ws`로 터널). 큐에서 뺀 작업은 `cancelled`로, 모르는 작업은 404로 답한다(실제 Cloud가 그렇게 답하는지는 모른다). `modal-fake.ts`는 따로 선 게이트웨이다: 프로필 경로, `Modal-Key`·`Modal-Secret`, `/health`, ETag 스냅샷, `/inputs`, `/run`, 콜드 스타트 동안 `IN_QUEUE`, `IN_PROGRESS`의 진행, 볼륨 출력의 `COMPLETED`, `FAILED`, `CANCELLED`, 모르는 호출의 404, `/files/…`와 `/jobs/…`의 `DELETE`. 둘 다 모양은 우리 클라이언트(`client.ts`, `modal/client.ts`, `runpod/protocol.ts`)와 그 단위 시험에서 가져왔다. 각자의 작은 시험(`cloud-fake.test.ts`, `modal-fake.test.ts`)이 실제 클라이언트로 한 바퀴 돈다.
- **띄워 확인(우리 쪽만, 2026-11-30).** `comfy-kinds.test.ts`(종류마다 여섯: 등록, 실행과 검토 대기 에셋, 멈추기, 거절, 키가 남지 않는 것, 재시작 뒤 이어받기), `settings-view.test.ts`(라이트·다크, 콘솔 문제 없음), `cloud-fake`, `modal-fake`. 기존 `comfy-provider`, `resume`, `comfy-servers`, `first-goal`, `comfy-fake`도 하나씩 따로 돌려 통과했다. `pnpm check` 통과.
- **추론만 한 것**: Modal 콜드 스타트가 몇 분이어도 폴링 값으로 충분하다는 것(가짜는 80 ms), 게이트웨이의 503 재시도(단위 시험의 폴링 실패 경로만 봤다), Cloud의 잃어버린 작업이 `lost`로 끝난다는 것.
- **미확인**: 위 "확인하지 못하는 것" 그대로다. 실제 끝점은 사용자가 서버를 등록한 뒤에 본다(위 "실제 끝점 확인").
