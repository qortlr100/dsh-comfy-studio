# 4-5 — 서버에 저장된 워크플로에서 가져오기

ComfyUI 서버에 저장된 워크플로(프론트엔드의 워크플로 라이브러리)를 목록으로 보고 템플릿으로 가져온다. 저장된 파일은 UI 형식(캔버스의 노드·링크·위젯 값)이고 우리 템플릿은 API 형식 그래프라서, 그 사이의 변환기를 연동 라이브러리에 새로 쓴다.

읽을 것: `AGENTS.md`의 ComfyUI 서버 호출 규칙, `docs/ARCHITECTURE.md` "서버 조회 (4-4)"·"카탈로그 계약"·"생성 프로바이더"·"제안과 승인", `docs/archive/PLAN_4-4.md`(이 단계는 그 구조를 그대로 따른다), `packages/comfy/src/ui-to-api.ts`, `packages/workflow/src/lookup-*.ts`.

## 사용자가 정한 것 (2026-11-30)

- "변환기 만들어": UI 형식을 API 형식으로 바꾸는 변환기를 만든다. 앞선 대화에서 보인 것: ComfyUI의 API(코어 서버, 공식 명세, Comfy Cloud 명세, 공식 문서)에 변환이나 내보내기 끝점이 없고 "Export (API)"는 브라우저의 프론트엔드 안에서 돈다는 것, 서버에 커스텀 노드를 깔거나 헤드리스 브라우저를 띄우는 길은 권하지 않는다는 것, 지금의 ComfyUI가 저장하는 워크플로에는 서브그래프가 흔하다는 것.

## 확인한 사실

- **변환 끝점이 없다**(소스 확인, ComfyUI 코어 master `77a66bf`의 라우트 전부와 `openapi.yaml`, 2026-11-30). `GET /userdata/{file}`은 저장된 파일을 그대로 준다.
- **저장된 워크플로의 자리**(띄워 확인, 실제 local ComfyUI 서버, 읽기만, 2026-11-30): 목록은 `GET /userdata?dir=workflows&recurse=true&split=false&full_info=true`가 `[{ path, size, modified, created }]`로 주고(`path`는 `workflows/` 아래의 경로), 파일은 `GET /userdata/<"workflows/" + path를 통째로 URL 인코딩한 것>`이 준다.
- **프론트엔드의 변환 규칙**(소스 확인, ComfyUI 프론트엔드 v1.59.11의 `graphToPrompt`와 서브그래프를 펼치는 부분, 2026-11-30). 요약은 아래 "변환기"에 있다.
- **프론트엔드는 위젯 값을 이름으로도 저장한다**(`widgets_values_named`. 띄워 확인: 실제 서버의 저장 파일과 실행 기록의 노드 전부에 있었다). 이름이 있으면 위치를 맞출 필요가 없다.

## 설계 (Claude가 정했다. `docs/DECISIONS.md` "전제"에 적는다)

### 변환기 — `@cs/comfy/ui-to-api`

순수 함수다(`packages/comfy/src/ui-to-api.ts`). 프론트엔드의 코드를 옮기지 않았다: 동작을 읽고 저장된 문서에서 바로 도는 구조로 새로 썼다(프론트엔드는 GPL-3.0이다).

```ts
isUiWorkflow(value: unknown): boolean
convertUiWorkflow(document: unknown, info: ObjectInfo): { graph: ApiGraph; notes: string[] }
// 못 바꾸면 UiWorkflowError(code, 한국어 문장: 화면이 그대로 보인다). code: malformed | unknown_nodes | unsupported_nodes | widget_values | cycle | too_large | empty
```

- **위젯 값**: 이름으로 저장된 값(`widgets_values_named`)을 그대로 입력으로 싣는다. 싣지 않는 것은 프론트엔드가 보내지 않는 제어 위젯(`control_after_generate`, `control_filter_list`)뿐이다. 정의에 없는 이름(`upload`, 동적 입력 `mode.scale`, 커스텀 노드의 자체 위젯)도 프론트엔드처럼 싣는다. 목록 값은 `{ __value__ }`로 싼다.
- **위치만 있는 옛 문서**: 노드 정의의 입력 순서로 맞추고(시드 뒤의 제어 위젯, 파일 고르기 뒤의 올리기 위젯), 개수가 맞지 않으면 그 노드의 이름을 대며 거절한다(`widget_values`). 추측해서 값을 엉뚱한 입력에 넣지 않는다. 문장은 ComfyUI에서 다시 저장하라고 안내한다.
- **링크**: 입력 슬롯의 링크를 따라가 실제로 도는 노드의 출력에 닿으면 `[노드 id, 출력 번호]`다. 닿지 못하면 입력을 두지 않는다(위젯 값이 있으면 그것이 남는다).
- **서브그래프**: 인스턴스를 정의의 노드들로 펼친다. id는 인스턴스의 경로를 `:`로 이은 것이다(`12:3`. 프론트엔드와 같다). 안쪽 노드의 입력이 서브그래프의 입력에서 오면 바깥의 링크를 따라가고, 바깥에 링크가 없으면 인스턴스에 적힌 값(승격된 위젯)을 쓴다. 서브그래프의 출력은 안쪽 노드로 따라 들어간다. 중첩과 자기 자신을 담는 정의(거절)를 다룬다.
- **mute(2)와 bypass(4)**: 둘 다 그래프에 싣지 않는다. mute는 출력을 주지 않고, bypass는 같은 자리의 입력 → 같은 타입의 입력 → 이을 수 있는 첫 입력의 순서로 골라 통과시킨다(프론트엔드의 순서). "자리"는 캔버스의 입력 순서다: 프론트엔드는 링크만 받는 입력을 먼저 전부 만들고 그 뒤에 위젯마다 입력을 만들며(둘 다 정의의 순서), 저장할 때 아무것도 이어지지 않은 위젯 입력을 뺀다. 변환기는 저장된 링크 전용 입력 뒤에 정의의 위젯 입력을 다시 세운다. mute·bypass된 서브그래프 인스턴스의 안쪽은 펼치지 않는다.
- **프론트엔드에만 있는 노드**: `Reroute`는 통과, `PrimitiveNode`는 자기 값을 이어진 위젯에 준다(Reroute를 지나서도), `Note`·`MarkdownNote`는 버린다.
- **거절**: 서버에 없는 노드 클래스(`unknown_nodes`. 정의가 없으면 위젯을 가릴 수 없다), 그룹 노드(`unsupported_nodes`), 한도(펼친 노드 2,000개, 중첩 16단).
- **채우는 것**: 저장된 값이 없는 위젯 입력은 서버의 노드 정의가 주는 기본값을 쓴다(저장한 뒤에 노드에 입력이 생긴 경우. 캔버스가 하는 것과 같다). `notes`에 개수를 적는다.
- **하지 않는 것**: 프론트엔드 확장이 큐에 넣을 때 하는 일(동적 프롬프트 문법 `{a|b}`의 고르기 — 그대로 두고 `notes`에 적는다), 저장되지 않는 화면 전용 위젯의 값(미리보기 등. 서버가 읽지 않는다).

검증(실제 서버의 자료로, 2026-11-30): 실행 기록에 UI 문서와 프론트엔드가 실제로 보낸 API 그래프가 같이 남은 실행들을 변환해 대조했다. 링크, 서브그래프를 펼친 id, 값이 전부 같았고, 다른 것은 저장되지 않는 화면 전용 위젯의 키뿐이었다(서버가 읽지 않는 것). 그 서버에 저장된 워크플로(서브그래프나 bypass가 든 것이 여럿이다)가 전부 변환됐다. 이름 값을 지우고 위치로만 읽게 한 대조에서는 대부분의 노드가 이름으로 읽은 것과 같았고, 동적 입력이나 자체 위젯이 있는 노드는 거절됐다. 틀린 값을 낸 것은 없었다. 이 자료는 사용자의 것이라 저장소에 두지 않는다: 저장소의 시험은 지어낸 문서로 같은 규칙을 본다.

### 서버를 읽는 길

4-4와 같은 사슬이다. 종류는 `local`만이다(`SAVED_WORKFLOW_SERVER_KINDS`).

| 층 | 더하는 것 |
| --- | --- |
| `@cs/comfy` | `protocol.ts`의 `SavedWorkflow`와 목록 파서, `ComfyBackend.listSavedWorkflows?()`·`readSavedWorkflow?(path)`, `ComfyClient`의 구현 |
| `@cs/catalog` | `GraphLookups.listSavedWorkflows?()`·`readSavedWorkflow?(path)`, 능력 이름 둘 |
| `@cs/comfy-provider` | 항목에 두 조회를 단다. 답은 그 서버의 `scrub`을 거친다(4-4의 `scrubAnswer`) |
| `@cs/workflow` | `Lookups`의 두 조회, 연산 둘, 라우트 하나 |

- **경로는 서버가 준 글이다.** `readSavedWorkflow`는 라이브러리를 벗어나는 경로(`..` 조각, 맨 앞의 `/`, 역슬래시, 제어 문자, 빈 조각, `%`)를 서버에 묻지 않고 거절한다. 길이는 500자까지, `.json`으로 끝나야 한다.
- **크기 한도**: 목록은 2 MiB, 문서 하나는 8 MiB까지 읽는다. 넘으면 실패다.
- 키를 실은 요청은 리다이렉트를 따라가지 않는다(기존 `request`가 한다).

### 연산 둘 (`@cs/workflow`, `lookup-operations.ts`)

실행 자리가 있는 동안만 있다(4-4의 조회와 같이 등록한다).

| 연산 → 도구 | 에이전트가 부르면 | 파라미터 | 하는 일 |
| --- | --- | --- | --- |
| `workflow.server_saved` → `cs_workflow_server_saved` | 읽기 | `target?`, `query?`(경로의 부분 일치, 대소문자 없이), `limit?`(1~200, 기본 30) | `{ target, total, workflows: [{ path, modified_at, bytes }] }`. 최근에 바뀐 것부터 |
| `workflow.import_saved` → `cs_workflow_import_saved` | 제안 | `path`(필수), `target?`, `name?`, `description?` | 저장된 문서를 읽고, 그 자리의 노드 카탈로그로 변환해 템플릿을 만든다. 4-4의 `import_run`과 같은 보고에 `path`와 `notes`를 더한다 |

- 에이전트의 가져오기가 제안인 것, 제안이 자리를 박아 두는 것, 만든 워크플로의 기본 자리가 그 자리인 것은 `import_run`과 같다.
- 저장된 문서가 이미 API 형식이면 변환 없이 그대로 받는다(라이브러리에 API 형식 파일을 둔 경우).
- 이름을 주지 않으면 파일 이름에서 폴더와 `.json`을 뗀 것이다.
- 실패의 코드: `no_place`, `lookup_failed`(서버를 읽지 못함), `saved_not_found`(그 경로에 파일이 없다), `cannot_convert`(변환기의 거절. 문장은 변환기의 것), `invalid_graph`(변환한 그래프가 API 형식이 아니거나 너무 크다).
- 서버가 준 글(경로)은 `inline()`으로 줄바꿈을 지우고 잘라서 싣는다.
- 리듀서: `import_saved`의 끝난 기록은 `import_run`처럼 워크플로 하나를 만든다.

### 화면용 라우트 하나 (`lookup-routes.ts`)

`GET /api/cs/workflow/server-saved?project=<id>[&provider=<p>&target=<t>]` → `ServerSavedAnswer`(`lookup-wire.ts`). `server-runs`와 같은 세 갈래의 답이고, 최근에 바뀐 200개까지 싣는다.

### 화면 (`@cs/ui-workflow`)

워크플로 목록의 가져오기에 "서버에 저장된 워크플로"를 더한다(`ImportSavedDialog`). 자리가 여럿이면 고르고, 목록(경로, 바뀐 때, 크기)에서 하나를 골라 이름을 정해 가져온다(`workflow.import_saved`를 연산 라우트로 부른다). 변환이 거절되면 그 문장을 그대로 보이고, 가져온 뒤 `notes`가 있으면 보인다. "서버의 실행에서 가져오기"(4-4)의 대화상자와 같은 모양과 흐름이다.

### 작업 절차

`cs-generate`(실행 기록의 도구를 가리키던 절차)가 새 도구 둘을 가리킨다: 저장된 워크플로를 찾을 때 `cs_workflow_server_saved`, 가져올 때 `cs_workflow_import_saved`(제안). 절차의 글은 420낱말 한도에 거의 차 있어 한 줄만 더했다.

## 시험

- 단위: 변환기(`ui-to-api.test.ts`. 지어낸 문서로 규칙마다), 목록 파서와 클라이언트(경로 검사, 크기 한도), 프로바이더 항목(조회와 scrub), `@cs/workflow`의 조회·연산·라우트, 화면의 모델.
- 조합: 가짜 ComfyUI 서버(`tests/integration/comfy-fake.ts`)에 `/userdata` 라우트와 지어낸 UI 형식 문서 둘(서브그래프와 bypass가 든 것, 서버에 없는 노드가 든 것)을 더했다. 새 파일 `workflow-saved.test.ts`가 목록·가져오기·그 템플릿의 실행·거절되는 문서·에이전트의 읽기와 제안·승인·키를 보고, `workflow-lookups-view.test.ts`의 (d)가 대화상자를 본다.
- 실제 서버: `CS_TEST_COMFY_URL`을 준 때만, 저장된 워크플로가 있으면 목록을 읽고 하나를 가져온다(실행하지는 않는다).

## 나누기

| 묶음 | 파일 | 등급 |
| --- | --- | --- |
| 변환기와 단위 시험, 계약(타입), 문서, 통합 | `packages/comfy/src/ui-to-api*.ts`, `backend.ts`·`protocol.ts`·`catalog/src/types.ts`·`lookup-wire.ts`의 타입, `docs/`, `AGENTS.md` | 지휘 세션 |
| A 서버를 읽는 길 | `packages/comfy/src/{protocol,client}*.ts`, `packages/catalog/src`(가짜 프로바이더, 시험), `packages/comfy-provider/src`, `packages/comfy-servers/src/testing`, `tests/integration/comfy-fake*.ts`·`comfy-provider*.ts`·`catalog.test.ts` | 표준 |
| B 연산과 라우트 | `packages/workflow/src`(`lookup-wire.ts`는 읽기만), `packages/procedures/skills`, `tests/integration/workflow-lookups.test.ts` | 표준 |
| C 화면 | `packages/ui-workflow/src/client`, `tests/integration/workflow-lookups-view.test.ts` | 표준 |

## 걸리는 규칙

- 서버는 카탈로그 항목의 조회로만 읽는다. `@cs/workflow`는 백엔드도 등록부도 키도 보지 않는다.
- 서버가 준 글은 데이터다: 줄바꿈을 지우고 잘라서 싣고, 프로바이더가 답을 `scrub`한다.
- 에이전트의 가져오기는 제안이다(`agent: "propose"`).
- 도구를 더하면 작업 절차를 같이 고친다. 조합 시험 `procedures.test.ts`가 없는 도구를 부르는 절차를 잡는다.
- 이 저장소는 공개다: 실제 서버의 주소, 모델 파일 이름, 사용자의 워크플로와 그 안의 글을 시험 자료·문서·커밋에 넣지 않는다.

## 결과 (2026-11-30)

- 계획대로 만들었다. 달라진 것: 변환기의 문장을 한국어로 썼다(처음에는 영어였다. 화면이 그대로 보이고, 연동 라이브러리의 다른 문장이 한국어다). 조합 시험은 기존 파일에 더하지 않고 `workflow-saved.test.ts`로 따로 뒀다. `packages/comfy-servers/src/testing/memory.ts`는 고치지 않았다(그 가짜 백엔드에 이 조회를 묻는 곳이 없다).
- 독립 리뷰(구현과 따로, diff와 이 문서만 보고)가 낸 것을 고쳤다:
  - 경로의 `%`를 거절한다. ComfyUI는 `%`가 든 이름을 한 번 더 풀어서(`app/user_manager.py`, 소스 확인) `%2F..%2F`가 조각 검사를 지난 뒤에 라이브러리 밖으로 나간다.
  - 서브그래프 인스턴스의 입력에 이어진 링크가 아무 값도 주지 못하면(mute된 노드, `PrimitiveNode`) 인스턴스에 적힌 값을 쓴다. 그 전에는 안쪽 노드의 값이 남았고 `PrimitiveNode`의 값이 인스턴스로 들어가지 못했다.
  - `PrimitiveNode`의 값을 퍼뜨릴 때 링크 전체를 되풀이해 훑던 것을 출발 노드별 색인으로 바꿨다(프리미티브 900개와 Reroute 900개의 문서가 7.5초 걸렸다).
  - 펼친 뒤의 id가 겹치는 문서(자기 id가 `7:5` 꼴인 노드)와 id가 `__proto__`인 노드를 거절하고, 그 이름의 위젯·입력은 싣지 않는다.
  - 기본값이 목록이면 다른 목록 값처럼 싼다.
  - 목록은 가져오기가 그대로 되돌려 보낼 수 있는 경로만 싣는다(한 줄로 만들거나 자르면 달라지는 경로는 뺀다). `workflow.import_saved`는 라이브러리의 경로가 아닌 `path`를 기록을 쓰기 전에 거절한다(`invalid_params`): 에이전트의 제안이 승인 때에야 실패하지 않는다.
  - 대화상자에서 찾기에 가려진 항목은 고른 것으로 치지 않는다.
- PR의 리뷰 봇이 낸 것을 고쳤다: bypass가 보는 입력의 순서를 노드 정의의 순서로 세웠던 것을 캔버스의 순서(링크 전용 입력 먼저, 위젯 입력 나중)로 바꿨다. 위젯이 링크 전용 입력보다 앞에 정의된 노드를 bypass하면 이어진 것이 없는 위젯 입력을 골라 링크가 끊겼다(프론트엔드 `litegraphService.ts`의 `addInputs`를 읽어 확인).
- 검사: `pnpm check`, `pnpm test:integration`(59개 파일).
- 실제 서버(local ComfyUI, `CS_TEST_COMFY_URL`): 저장된 워크플로가 전부 목록에 오고 전부 템플릿이 됐다(실행하지는 않았다).
- 보지 못한 것과 후속은 `docs/ROADMAP.md`의 4-5 줄에 있다.

## 뒤집으면

| 고른 것 | 뒤집으려면 |
| --- | --- |
| 에이전트에게 목록(읽기)과 가져오기(제안)를 준다 | `packages/workflow/src/lookup-operations.ts`의 두 연산을 `agent: "none"`으로 바꾸고, `packages/procedures/skills/cs-generate.md`와 조합 시험의 도구 목록(`tests/integration/chat-rig.ts`)에서 두 도구를 뺀다 |
| 종류는 local만 | 그 종류의 백엔드에 두 메서드를 달고 `SAVED_WORKFLOW_SERVER_KINDS`에 넣는다 |
| 위치만 있는 문서는 개수가 맞을 때만 받는다 | `ui-to-api.ts`의 `positionalNames`와 그 뒤의 개수 검사 |
| 서버에 없는 노드는 거절한다 | 같은 파일의 `unknown_nodes`. 풀려면 위젯을 정의 없이 가르는 법이 있어야 한다(이름으로 저장된 값이 있으면 가능하다) |
| 문장은 한국어 | 같은 파일의 문장들. 화면(`ImportSavedDialog`)은 문장을 그대로 보인다 |
