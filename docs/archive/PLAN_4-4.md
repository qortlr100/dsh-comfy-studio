# 4-4 — 서버 조회 기능

실행 자리(등록된 ComfyUI 서버)를 읽는 길을 에이전트와 화면에 준다: 노드 카탈로그 검색과 설명, 준비 점검, 모델 파일 목록, 모델 계열 안내, 서버의 실행 기록, 그 실행에서 워크플로 가져오기. 앞 단계가 남긴 둘도 여기서 한다: 계열에 어긋나는 값의 경고(4-2), 워크플로 화면의 새 노출 필드 후보(3-3).

읽을 것: `AGENTS.md`의 ComfyUI 서버 호출 규칙, `docs/ARCHITECTURE.md` "카탈로그 계약"·"워크플로"·"생성"·"생성 프로바이더"·"워크플로와 생성의 화면"·"제안과 승인", `docs/LEGACY.md` "ComfyUI 연동"과 "유지할 도메인 규칙"(계열), `packages/comfy/src`의 `node-catalog.ts`·`readiness.ts`·`model-families.ts`·`family-text.ts`·`family-checks.ts`·`model-loaders.ts`·`workflow.ts`(`listInputCandidates`), `packages/workflow/src`, `packages/catalog/src/types.ts`(`GraphLookups`).

## 사용자가 정한 것 (2026-11-30, `docs/DECISIONS.md` "확정")

- 서버를 읽는 에이전트 도구를 준다: 노드 검색, 노드 설명, 준비 점검, 모델 파일 목록, 계열 안내, 서버의 실행 기록 목록.
- 서버의 등록·수정·삭제와 키는 계속 사용자만 다룬다(에이전트 도구 없음).
- 서버의 실행 기록에서 워크플로를 가져오는 연산은 에이전트가 부르면 제안이고, 사용자는 화면에서 바로 한다.
- 유지할 도메인 규칙: 계열에 어긋나는 값은 경고만 한다(막지 않는다). 계열의 규칙은 한 곳(`@cs/comfy/model-families`)에만 있다. 값은 공개된 출처의 것만 쓰고 지어내지 않는다. 계열 판정의 순서는 사용자가 밝힌 것 → 메타데이터 → 파일 이름이다.

## 설계 (Claude가 정했다. `docs/DECISIONS.md` "전제"에 적는다)

### 주인

전부 워크플로 기능 컴포넌트(`@cs/workflow`)가 가진다. 이미 카탈로그의 노드 카탈로그를 읽고(`CsWorkflow.objectInfo`) 그래프를 글로 읽는 도구의 주인이다. 새 패키지를 만들지 않는다. 서버 호출은 카탈로그 항목의 조회 메서드(`nodeCatalog`, `listModelFiles`, `modelFileMetadata`, `listRuns`)로만 한다: 워크플로 컴포넌트는 `ComfyBackend`도 `csComfyServers`도 만지지 않는다. 항목이 내놓는 글은 프로바이더가 이미 비밀값을 지운 것이다.

### 실행 자리 고르기

도구와 라우트의 `target`(`{ provider, target }`)은 선택이다. 없으면 워크플로가 있는 호출은 그 워크플로의 기본 자리, 그것도 없으면 "하나뿐인 `graph` 항목"이다. 여럿인데 고르지 않았으면 고르라는 글로 거절한다(`cs_gen_targets`를 가리킨다). 생성의 규칙과 같다.

### 읽기 연산 여섯 (에이전트 도구)

전부 `readOnly: true`, `resource: "none"`, 기록을 쓰지 않는다. `graph` 항목이 하나라도 있는 동안만 등록한다(`ctx.csCatalog.whileServing(["graph"], …)`. `gen.run`과 같다). 항목에 그 조회 메서드가 없으면(종류가 주지 않으면) 그 자리는 그것을 주지 않는다는 글로 답한다. 결과의 크기는 연산이 스스로 자른다.

| 연산 → 도구 | 파라미터 | 답 (`report`) |
| --- | --- | --- |
| `workflow.node_search` → `cs_workflow_node_search` | `query`(필수), `target?`, `limit?`(1~50, 기본 20) | `{ target, total, matches: [{ class, name, category, outputs }] }` (`searchNodeClasses`) |
| `workflow.node` → `cs_workflow_node` | `class`(필수), `target?` | `{ target, class, name, category, inputs, outputs }` (`describeNodeClass`). 모르는 클래스면 검색을 가리키는 거절 |
| `workflow.readiness` → `cs_workflow_readiness` | `workflow`(필수), `target?` | `{ target, ready, missing_nodes, missing_models: [{ node, input, file }], unverifiable: […], warnings: string[] }`. `warnings`는 계열 경고다 |
| `workflow.model_files` → `cs_workflow_model_files` | `folder`(필수), `target?`, `query?`, `limit?`(1~200, 기본 50) | `{ target, folder, total, files: string[], families?: … }`. `query`는 대소문자 없이 부분 일치 |
| `workflow.model_family` → `cs_workflow_model_family` | `workflow`(필수), `target?` | `{ target, lines: string[] }` — 그 워크플로가 싣는 모델 파일마다의 계열과 쓰는 법(`familyContextLines`). 계열을 모르는 파일은 모른다고 적는다 |
| `workflow.server_runs` → `cs_workflow_server_runs` | `target?`, `limit?`(1~50, 기본 10) | `{ target, runs: [{ run, queued_at, nodes, classes: string[], imported: 워크플로 id \| null }] }` |

- **준비 점검**(`workflowReadiness`)의 모델 라이브러리는 그 그래프가 쓰는 폴더(`modelFoldersFor`)마다 `listModelFiles`로 만든다. 항목에 `listModelFiles`가 없으면 노드 카탈로그의 선택지로만 본다(확인할 수 없는 것은 `unverifiable`).
- **계열 판정**: 그래프의 모델 파일(`graphModelFiles`)마다 `detectFamily({ file, metadata })`. 메타데이터는 항목에 `modelFileMetadata`가 있을 때만 읽는다(파일마다 한 번, 메모리에 5분, 워크플로 하나에 12개까지, 전체 5초 안에. 실패는 "파일 이름으로만 판정"으로 떨어진다). 사용자가 밝힌 계열을 저장하는 자리는 이번에 만들지 않는다(판정 순서의 첫 단은 비어 있다. 전제에 적는다).
- 이 일을 하는 새 모듈은 `packages/workflow/src/lookups.ts`(자리 고르기, 조회, 캐시)와 `packages/workflow/src/families.ts`(그래프 → `GraphModelFamily[]`, 계열 해석기 `FamilyResolver`)다. 기존 앱의 같은 일을 하던 코드는 옮기지 않고 동작만 보고 새로 쓴다.

### 계열 경고가 나가는 자리

`familyWarnings(graph, familyOf)`의 글(라이브러리의 한국어 문장 그대로)을 세 자리에 싣는다. 어느 것도 실행을 막지 않는다.

1. `workflow.check_patch`와 `workflow.save_variant`의 `report.warnings`(이미 있는 칸).
2. `workflow.readiness`의 `warnings`.
3. `gen.run`의 보고 `report.warnings`(새 칸, 없으면 생략). 생성 컴포넌트는 `csWorkflow.familyWarnings(graph, target, signal)`(던지지 않고, 5초 안에, 실패하면 빈 목록)을 `execute`의 맨 앞에서 부른다. `entry.validate`의 계약(오류만)은 그대로다.

### 서버의 실행에서 가져오기

- 연산 `workflow.import_run` → `cs_workflow_import_run`. `agent: "propose"`(에이전트가 부르면 제안, 사용자는 화면에서 바로). `graph` 항목이 있는 동안만 등록한다.
- 파라미터: `target?`, `run`(필수: `workflow.server_runs`가 준 실행 id), `name?`, `description?`.
- `precondition`: 자리를 고르고 그 항목에 `listRuns`가 있는지 본다(서버를 부르지 않는다).
- `execute`: `listRuns(50)`에서 그 실행을 찾아(없으면 "그 실행이 서버의 기록에 더는 없다"로 실패) `workflow.create`가 그래프 파일에서 템플릿을 만드는 것과 같은 길로 만든다(정규화한 그래프 블롭, `suggestedFields`, 기본 자리는 그 서버). 이름을 주지 않으면 `Run <실행 id의 앞 8자>`다. 제안의 파라미터는 `run`과 `target`을 그대로 고정한다(`OperationSpec.proposed`로 `target`을 채운다).
- **이미 가져온 실행**: 정규화한 그래프의 블롭 id가 같은 템플릿이 있으면 `workflow.server_runs`의 `imported`에 그 id를 싣는다. 가져오기 자체는 막지 않는다(같은 그래프의 템플릿을 일부러 둘 둘 수 있다).

### 화면용 라우트 셋 (워크플로 컴포넌트가 낸다)

읽기 연산은 화면에서 부를 수 없으므로(`docs/ARCHITECTURE.md` "워크플로와 생성의 화면") 컴포넌트가 읽기 전용 라우트를 낸다. `@cs/asset`·`@cs/comfy-servers`의 라우트와 같은 틀이고 로그인한 소유자만 닿는다. 전부 GET이고 프로젝트를 바꾸지 않는다. 답의 타입은 `packages/workflow/src/lookup-wire.ts`(브라우저에서도 타입으로 가져올 수 있게 dsh 호스트 패키지를 가져오지 않는다)에 둔다.

```ts
// GET /api/cs/workflow/candidates?project=<id>&workflow=<id>
interface CandidatesAnswer {
  /** Whether a node catalog of the workflow's place was read; without one the kinds are inferred from the values only. */
  catalog: boolean;
  candidates: Array<{
    node: string; // node id in the graph
    input: string; // input name
    class_type: string;
    title: string | null; // the node's _meta.title
    /** The exposed field this input would become, in the shape `workflow.update` takes for one field. */
    field: Record<string, unknown>;
    /** True when the template already exposes this input. */
    exposed: boolean;
  }>;
}

// GET /api/cs/workflow/server-runs?project=<id>&provider=<p>&target=<t>&limit=<n>   (provider and target together, both optional)
type ServerRunsAnswer =
  | { supported: false; target: { provider: string; target: string } | null }
  | { supported: true; ok: false; target: { provider: string; target: string }; message: string }
  | {
      supported: true;
      ok: true;
      target: { provider: string; target: string };
      runs: Array<{ run: string; queued_at: string | null; nodes: number; classes: string[]; imported: string | null }>;
    };

// GET /api/cs/workflow/readiness?project=<id>&workflow=<id>&provider=<p>&target=<t>
type ReadinessAnswer =
  | { target: null; message: string } // no place to run, or several and none chosen
  | { target: { provider: string; target: string }; ok: false; message: string } // the place could not be read
  | {
      target: { provider: string; target: string };
      ok: true;
      ready: boolean;
      missing_nodes: string[];
      missing_models: Array<{ node: string; input: string; file: string }>;
      unverifiable: Array<{ node: string; input: string; file: string }>;
      warnings: string[];
      families: Array<{ node: string; input: string; file: string; family: string | null; evidence: string }>;
    };
```

**기준은 `packages/workflow/src/lookup-wire.ts`다**(지휘 세션이 먼저 써 둔 계약: 연산 이름 `LOOKUP_OPERATIONS`, 라우트 `LOOKUP_ROUTES`, 한도 `LOOKUP_LIMITS`, 답의 타입). 위 코드 블록과 그 파일이 다르면 그 파일을 따른다(예: `ServerRunsAnswer`의 `supported: false`에는 `message`가 있고, 계열 항목에는 `family_name`이 있다).

잘못된 질의는 400, 모르는 프로젝트·워크플로는 404이고, 본문은 다른 `/api/cs` 라우트와 같은 `{ error, code }`다. 자리를 고를 수 없거나 읽지 못한 것은 거절이 아니라 답(200)이다.

### 화면 (`@cs/ui-workflow`, `@cs/ui-generation`)

- **노출 필드의 후보**: 필드 절(`FieldsSection`)에 "필드 더하기"를 둔다. 누르면 후보 목록(노드 제목·클래스·입력 이름, 지금 값)을 받아 고르고, 고른 후보의 `field`가 초안 목록의 끝에 붙는다(저장은 지금처럼 `workflow.update`). 이미 노출된 입력은 목록에서 고를 수 없게 보인다.
- **서버의 실행에서 가져오기**: 템플릿 목록의 가져오기에 "서버의 실행 기록에서"를 더한다. 자리를 고르고(하나면 고르지 않는다) 실행을 골라 `workflow.import_run`을 사용자의 이름으로 부른다(`/api/cs/operation`). 이미 가져온 실행은 그 템플릿의 이름과 함께 표시한다. 그 자리가 기록을 주지 않으면(`supported: false`) 그렇게 적는다.
- **준비 점검**: 템플릿 상세의 실행 폼 위에 한 줄을 둔다: 준비됨 / 없는 노드 n개 / 없는 모델 파일 n개(펼치면 목록), 계열 경고(있으면 경고 색). 자리를 바꾸면 다시 읽는다. 점검이 실패해도 실행은 막지 않는다.
- **생성 화면**: 배치 상세에 `report.warnings`가 있으면 경고 줄로 보인다.
- 문자열은 한국어, 패키지의 `strings.ts`. 부품은 dsh 기본 부품과 `@cs/ui-kit`.

### 작업 절차

- `cs-edit-workflow`: 노드를 더하거나 바꾸기 전에 `cs_workflow_node_search`·`cs_workflow_node`로 클래스와 입력을 확인한다.
- `cs-generate`: 실행 전에 `cs_workflow_readiness`로 빠진 노드·모델을 보고, 경고는 사용자에게 알리고 진행한다(막지 않는다).
- `cs-write-prompts`: 계열은 `cs_workflow_model_family`가 답한다. 도구가 없을 때(실행 자리가 없을 때)만 파일 이름으로 스스로 가늠한다. 절차에 박아 둔 계열별 글은 도구의 답과 겹치는 만큼 줄인다.
- 새 도구는 조건부다(자리가 있을 때만). `tests/integration/chat-rig.ts`에 `WORKFLOW_LOOKUP_TOOLS` 상수로 두고 `procedures.test.ts`의 집합에 더한다. `preset.test.ts`의 고정 목록에는 넣지 않는다.

### 치우는 것

`packages/comfy/src/events.ts`(와 그 시험)는 어디서도 쓰지 않는다: 지운다(프로바이더는 자기 `socket.ts`로 소켓을 읽는다). `handoff.ts`도 쓰는 곳이 없으면 같이 지우고 `docs/LEGACY.md` "ComfyUI 연동"의 옮긴 파일 목록을 맞춘다. 지우기 전에 4-3이 쓰는지 본다(`grep`).

## 시험

- 단위: 새 연산 일곱(자리 고르기, 조회가 없는 자리, 크기 자르기, 이미 가져온 실행, 제안), `lookups`·`families`(메타데이터의 캐시와 한도, 실패하면 파일 이름), 라우트 셋(질의 검증, 답의 모양), 생성의 `report.warnings`.
- 조합 `tests/integration/workflow-lookups.test.ts`(실제 dsh, 가짜 ComfyUI, 가짜 LLM): 도구 여섯이 에이전트의 도구 목록에 있고 답한다(자리가 없으면 목록에 없다), 에이전트의 `cs_workflow_import_run`은 제안으로 남고 승인하면 템플릿이 생긴다, 사용자의 가져오기는 바로 된다, 라우트 셋의 답, 키가 어디에도 없다. 가짜 ComfyUI는 `/object_info`·`/models/<folder>`·`/view_metadata`·`/history`를 이미 답하거나 조금 더하면 된다.
- 조합(화면) `tests/integration/workflow-lookups-view.test.ts`: 필드 더하기, 서버의 실행에서 가져오기, 준비 점검 줄(빠진 노드가 있는 그래프), 밝은·어두운 테마에서 콘솔 문제 0건.
- 실제 서버: `CS_TEST_COMFY_URL`을 준 때만 도는 경우 하나(노드 검색, 모델 파일 목록, 실행 기록 목록이 답한다. 모델 이름은 출력하지 않는다).

## 나누기

| 묶음 | 파일 | 등급 |
| --- | --- | --- |
| H 호스트 | `packages/workflow/src/**`(브라우저 절반 없음), `packages/generation/src/**`(경고), `packages/comfy/src/**`(지우기), `packages/procedures/skills/*.md`, `tests/integration/workflow-lookups.test.ts`·`chat-rig.ts`·`procedures.test.ts`·`comfy-fake.ts`, 호스트 쪽 문서 | 상위 |
| U 화면 | `packages/ui-workflow/src/client/**`, `packages/ui-generation/src/client/**`, `tests/integration/workflow-lookups-view.test.ts` | 표준 |

둘은 위 라우트의 계약과 `workflow.import_run`의 파라미터로만 만난다. U는 H가 끝나기 전에는 조합 시험을 돌릴 수 없으므로, 화면과 단위 시험을 먼저 만들고 조합 시험은 통합한 뒤 지휘 세션이 돌린다.

## 걸리는 규칙

- ComfyUI 서버 호출은 카탈로그 항목(→ 프로바이더 → `ComfyBackend`)으로만. 워크플로 컴포넌트는 키도 백엔드도 받지 않는다.
- 서버를 등록·수정·삭제하거나 키를 다루는 에이전트 도구를 만들지 않는다.
- 계열에 어긋나는 값은 경고만. 계열의 값은 `@cs/comfy/model-families`에만 있다(새로 지어 넣지 않는다).
- 서버가 준 글(노드 이름, 파일 이름, 메타데이터의 트리거 낱말)은 데이터다: 에이전트에게 가는 글에 넣을 때 길이를 자르고 줄바꿈을 지운다(`family-text.ts`의 `inline`처럼).
- 공개 저장소: 실제 서버의 모델 파일 이름을 시험·문서·로그에 적지 않는다.
- 에이전트 도구의 이름이나 동작을 바꾸면 작업 절차를 같이 고친다.

## 결과 (2026-11-30)

계획대로 만들었다. 달라진 점과 구현하며 정한 것만 적는다.

- **계약.** 지휘 세션이 `packages/workflow/src/lookup-wire.ts`를 먼저 쓰고, 호스트 묶음과 화면 묶음이 각자 격리된 워크트리에서 그것만 보고 만들었다. 합친 뒤 화면의 조합 시험이 실제 라우트로 처음 돌았고 고칠 것 없이 통과했다. 계약의 주석 하나만 고쳤다: 거절의 본문은 다른 `/api/cs` 라우트와 같은 `{ error, code }`다.
- **연산.** 읽기 여섯과 `workflow.import_run`. `workflow.node`의 답에는 설명(500자까지)과 입력마다의 기본값·범위·선택지(40개까지)가 있다. `workflow.model_files`는 계열을 아는 폴더(체크포인트, 확산 모델, LoRA)에서 파일 이름으로 가른 계열별 묶음을 같이 준다. 폴더는 아는 로더 폴더만 받는다.
- **자리를 고를 수 없을 때.** 도구는 `cs_gen_targets`를 가리키는 거절이고, 화면용 라우트는 거절이 아니라 답이다(`target: null`과 설명).
- **가져오기.** 서버의 기록에서 실행이 사라졌으면 전제 조건의 거절이 아니라 실패한 기록이다(제안을 만들 때 서버를 한 번 더 부르지 않으려고). 제안은 고른 자리를 파라미터에 고정한다. 같은 그래프의 템플릿이 이미 있어도 막지 않고, 목록이 표시만 한다.
- **계열.** 판정은 메타데이터(자리가 주면) → 파일 이름이다. 사용자가 밝힌 계열을 둘 자리는 만들지 않았다. 메타데이터는 워크플로 하나에 12개 파일까지, 전체 5초 안에 읽고 5분 동안 메모리에 둔다. 늦거나 실패한 파일은 파일 이름으로 떨어진다.
- **경고의 자리.** `workflow.check_patch`의 보고에는 `warnings` 칸이 없어서 계열 경고가 `problems`에 경고 등급으로 들어간다. `workflow.save_variant`와 `gen.run`은 `report.warnings`다. 생성은 경고를 실행과 나란히 셈하고 보고 직전에 받는다. 체크포인트에는 넣지 않고, 이어받은 배치는 다시 셈한다.
- **서버가 준 글.** 노드·파일의 이름과 메타데이터는 제어 문자와 줄바꿈을 지우고 200자(실패의 글은 500자)에서 자른 뒤에 에이전트가 읽는 글에 넣는다(`server-text.ts`).
- **의존성.** `@cs/workflow`의 개발 의존성에 `@deepseek-ai/dsh-client-connection`(라우트의 타입, 고정 버전 0.2.2-rc.5)이 늘었다. 다른 기능 컴포넌트가 이미 쓰는 패키지다.
- **치운 것.** `packages/comfy/src/events.ts`, `handoff.ts`(쓰는 곳이 없었다).
- **확인.** 조합 시험 `workflow-lookups`(가짜 ComfyUI·가짜 LLM)와 `workflow-lookups-view`(화면). 실제 local ComfyUI 서버로 `workflow-lookups`의 한 경우를 돌렸다: 노드 검색, 모델 파일 목록, 준비 점검, 필드 후보, 실행 기록과 거기서 가져오기.
- **보지 못한 것.** 실제 모델이 맞는 도구를 고르는지, 실제 서버의 메타데이터로 하는 계열 판정, Comfy Cloud와 Modal 자리의 조회.
