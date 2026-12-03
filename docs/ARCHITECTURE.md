# 아키텍처

만들 구조를 적는다. 만들어진 것은 프로젝트 계층(2-0, 2026-11-27. 제안 장치는 2-3a), 화면용 API(2-2), 카탈로그 계약(2-1), 셸(3-0), 연동 라이브러리(4-0)이므로 각 절에서 **정해진 것**과 **설계 과제**를 구분한다. 근거가 된 조사는 `docs/DSH.md`·`docs/DREAMVERSE.md`·`docs/LEGACY.md`에, 결정의 출처는 `docs/DECISIONS.md`에, 만드는 순서는 `docs/ROADMAP.md`에 있다. 낱말의 뜻은 `AGENTS.md` "용어"를 따른다.

## 목표와 제약

- **무엇을 만드나**: 1인 사용자용 AI 보조 에셋 제작 스튜디오다. ComfyUI(local, Comfy Cloud, Modal)로 이미지·영상을 만들고, 채팅의 에이전트가 워크플로 그래프를 고쳐 실행하며, 결과를 프로젝트와 에셋으로 관리한다. 기존 `comfy-studio`(Next.js 단일 앱)가 하던 일이고, 이 저장소가 그것을 대체한다.
- **왜 다시 만드나**: 에이전트 코어(LLM 프로바이더, 대화, 도구 루프, MCP, 스킬, 예약)를 직접 유지하지 않고 DeepSeek Harness(dsh)에 맡긴다. 우리는 ComfyUI 도메인에만 집중한다.
- **dsh 위에 얹는다**: dsh를 포크하지 않는다. 우리 코드는 번들과 전용 프로필로 얹는 플러그인이다.
- **DreamVerse Harness를 본뜬다**: 서버 쪽은 네 계층, 화면은 가운데 작업 화면 + 우측 패널 채팅이다.
- **기존 앱에서 이어 가는 것**: 1인 사용자, 로컬 우선(폴더와 파일), 비밀값은 서버에서만 읽는다.
- **플랫폼이 주는 제약**: 브라우저 코드는 dsh가 공유하는 React 18.3.1 위에서 돈다. 플러그인 수준의 확장점(슬롯, 서비스, 이벤트)만 쓴다.

## 기술 스택

버전은 2026-11-25~26에 확인한 값이다. "확인에 쓴 버전"은 그 버전으로 실제로 돌려 봤다는 뜻이다. "고정"이라고 적은 것은 `package.json`에 정확한 버전으로 적혀 있다(1-0).

| 영역             | 선택                                                                                                                                                              | 이유·비고                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 기반             | DeepSeek Harness `@deepseek-ai/dsh` **0.2.2-rc.5** 고정(MIT)                                                                                                      | 에이전트 코어, 웹 클라이언트, 플러그인 체계를 준다. `@deepseek-ai/dsh-*`는 전부 이 버전으로 맞춘다. `cordis`와 `schemastery`는 버전 줄이 따로다(아래 두 줄). |
| 런타임           | Node.js 24.9.0 이상(확인에 쓴 버전 24.22.3)                                                                                                                       | dsh의 요구다.                                                                                                                                              |
| 패키지 관리      | pnpm 워크스페이스, **10.34.8** 고정(`packageManager`). 업스트림은 11.28.5다                                                                                       | `dsh plugin` 명령이 프로필 디렉터리에서 pnpm을 부른다. pnpm 10은 의존성의 설치 스크립트를 돌리지 않는다(`docs/DSH.md` "함정").                            |
| 언어             | TypeScript **6.0.3** 고정, strict, ESM                                                                                                                            | 업스트림과 DreamVerse가 쓰는 줄(`^6.0.3`)이다. dsh의 peer 허용 범위는 `>=5 <7`이다. 공통 옵션은 `tsconfig.base.json`에 있다. 스크립트와 플러그인의 호스트 절반은 `.ts`를 Node가 바로 실행한다(빌드 없음, 지울 수 있는 문법만). 빌드하는 것은 브라우저 절반뿐이다. 브라우저 절반이 있는 패키지는 호스트·브라우저 두 프로그램으로 타입 검사한다(`docs/DSH.md` "플러그인 패키지 하나의 모양"). |
| 플러그인 체계    | Cordis `@deepseek-ai/cordis` 4.1.0(dsh 0.2.2-rc.5가 끌고 온다)                                                                                                    | `inject`, `apply(ctx)`, `Service`, `ctx.effect`.                                                                                                           |
| 스키마           | zod 4.6.x(브라우저 공유 모듈 표에 있다), `@deepseek-ai/schemastery` 3.19.0(플러그인 설정, dsh가 끌고 온다)                                                        | 외부 데이터는 스키마로 좁힌다.                                                                                                                             |
| 브라우저 UI      | React **18.3.1**과 react-dom(dsh 공유 모듈이라 브라우저 번들에 싣지 않는다), dsh 슬롯, dsh 기본 부품, `@tanstack/react-virtual` 3.14.10(공유)                     | React 19 전용 API와 그것을 요구하는 라이브러리는 쓸 수 없다.                                                                                               |
| 스타일           | 직접 쓴 CSS(우리 클래스에만 적용) + dsh 색 토큰 `--dsw-alias-*`                                                                                                   | 다크 모드가 토큰으로 따라온다. CSS Modules(`*.module.css`)로 싣는다(`docs/DSH.md` "CSS").                                                                           |
| 브라우저 번들    | esbuild 0.28.2로 CJS 본문을 만들어 dsh 로더 형식으로 감싼다. CSS Modules는 lightningcss 1.33.0(`scripts/build-client.ts`)                                                                                       | 업스트림 빌드 프리셋은 npm에 없다. 형식은 `docs/DSH.md` "브라우저 번들 형식"에 있다.                                                                                |
| 브라우저 쪽 타입 | dsh 패키지를 `0.2.2-rc.5`로 devDependency 고정(타입만 가져온다), `@types/react` 18                                                                                | 이 패키지들의 npm `latest`는 옛 버전이다. 어느 패키지가 필요한지는 `docs/DSH.md` "타입을 얻는 패키지"에 있다.                                              |
| 생성 백엔드      | ComfyUI HTTP·WebSocket, Comfy Cloud, RunPod Serverless(+ 네트워크 볼륨 S3), Modal 게이트웨이                                                                      | 기존 `lib/comfy`를 `@cs/comfy`로 옮겼다(4-0. `docs/LEGACY.md`).                                                                                                               |
| LLM              | dsh가 관리한다: DeepSeek, 내장 프로바이더 목록(`anthropic`, `openai` 등), 사용자 지정 API(OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, Gemini)  | 우리 코드에 LLM SDK를 두지 않는다.                                                                                                                         |
| 저장             | 프로젝트는 폴더 + 추가 전용 기록 파일(`<프로젝트 폴더>/.comfy-studio/records.jsonl`), 대화·설정·자격 증명은 dsh(`$DSH_HOME`)                                      | 프로젝트를 넘는 데이터의 자리는 설계 과제다(아래 "데이터가 사는 곳").                                                                                      |
| 테스트           | Vitest 5.1.2(단위, `pnpm test`), dsh를 실제로 띄우는 조합 시험(`pnpm test:integration`, 틀은 `tests/harness/`), 헤드리스 Chromium(`playwright-core` 1.65.1)으로 화면 확인 | 기존 `lib/comfy` 테스트가 Vitest다. 호스트 쪽 서비스는 프로브 플러그인이 시나리오 모듈을 dsh 안에서 실행해 확인한다(`docs/DSH.md` "띄워서 확인하는 법"). |
| 린트·포맷        | oxlint 1.95.0(타입 기반 규칙은 `oxlint-tsgolint` 7.0.2009), Prettier 3.10.1                                                                                       | 사용자가 골랐다(2026-11-26). Prettier 설정은 기존 저장소의 것이고 Markdown은 대상이 아니다. 타입 기반 린트 규칙을 켰다(사용자가 정함, 2026-11-27. 기다리지 않은 Promise 등을 잡는다. `docs/archive/PLAN_1-2.md` "사용자가 정한 것"). oxlint의 `react` 플러그인을 켰다(규칙 넷은 `docs/archive/PLAN_1-1.md` "린트 규칙"). |

**쓰지 않는 것**: Astryx와 StyleX, React 19, Next.js, Tailwind, UI 컴포넌트 라이브러리, 자체 LLM SDK 연동, 자체 채팅 구현.

## 전체 구조

```
브라우저 ── dsh 웹 클라이언트 (React 18.3.1)
┌───────────────┬──────────────────────────────┬─────────────────────────┐
│ 왼쪽 사이드바 │ 가운데                       │ 우측 패널(탭)           │
│  브랜드       │  작업 화면                   │  Chat ← dsh 채팅·입력창 │
│  프로젝트 목록│  (갤러리, 워크플로, 검토 …)  │  그 밖의 우리 탭        │
│  [우리]       │  [우리]                      │  [dsh + 우리]           │
└───────────────┴──────────────────────────────┴─────────────────────────┘
      │ 슬롯에 등록(브라우저 절반)            │ HTTP `/api/cs/…` · 이벤트 스트림 `/cs/events`
      ▼                                        ▼
dsh 호스트 (Node, Cordis)
  dsh 코어   LLM 프로바이더 · 세션 · 도구 루프 · MCP · 스킬 · 예약 · 자격 증명 · 저장소 · 웹 서버
  우리 플러그인
    화면용 API ─▶ 프로젝트 계층 ◀─ 기능 컴포넌트 ◀─ 작업 절차(스킬)
                  (연산 실행 · 기록 · 히스토리 · 상태)
                                   기능 컴포넌트 ─▶ 카탈로그 ◀─ 생성 프로바이더
                                                                   │
                                                                   ▼
                                              ComfyUI local · Comfy Cloud · Modal
```

화살표는 의존 방향이다. 거꾸로 의존하지 않는다.

## 네 계층

DreamVerse의 구조를 가져온다. 원본 설명은 DreamVerse 저장소의 `docs/subsystems/video-harness.md`이고, 요약과 가져올 범위는 `docs/DREAMVERSE.md`에 있다.

| 계층                        | DreamVerse                                             | 역할                                                                                                                                             |
| --------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. 프로젝트 계층            | `@dv/project` → 우리 `@cs/project`(2-0)                | 기능 컴포넌트가 연산과 리듀서를 등록하는 곳이다. 기록 파일의 유일한 작성자다. 연산을 에이전트 도구로 내놓고, 히스토리(실행 취소·다시 실행)를 관리하고, 프로젝트 상태를 에이전트에게 알린다. |
| 2. 카탈로그와 생성 프로바이더 | `@dv/models` + 프로바이더 플러그인                   | "무엇으로 생성할 수 있는가"의 목록이다. 생성 프로바이더가 항목을 등록하고 기능 컴포넌트가 그것으로 생성한다. 우리 쪽 생성 프로바이더는 Comfy 연결(계획 4)이 만든다. |
| 3. 기능 컴포넌트            | `@dv/asset-pool`, `@dv/character`, `@dv/shot-render` … | 능력 하나씩을 소유하는 플러그인이다. 자기 데이터(상태 조각과 리듀서), 자기 연산, 에이전트가 읽는 자기 설명을 가진다.                             |
| 4. 작업 절차(스킬)          | `@dv/workflow-story`                                   | 기능 컴포넌트의 도구를 어떤 순서로 부를지를 스킬로 적는다. DreamVerse는 이 계층을 "workflows"라고 부르지만 여기서는 ComfyUI 워크플로와 헷갈리지 않게 "작업 절차"라고 부른다. |

네 계층 옆에 셋이 더 있다.

- **화면용 API**(`@dv/api` → 우리 `@cs/api`, 2-2): 화면이 프로젝트를 읽고 바꾸는 유일한 길이다.
- **화면**(`@dv/ui-*`): 가운데 뷰와 우측 패널 탭이다.
- **번들**(`@dv/bundle`): 위 패키지들의 플러그인 행과 에이전트 프리셋을 모은 프로필 계층이다.

가져오는 규칙(DreamVerse 문서의 "Where new behavior goes"):

1. **모든 것에는 주인이 하나다.** 데이터, 능력, 에이전트가 읽는 글은 각각 한 플러그인에 속한다.
2. **의존은 한 방향이다.** 화면 → 화면용 API → 프로젝트 계층 ← 기능 컴포넌트 ← 작업 절차. 기능 컴포넌트 → 카탈로그 ← 생성 프로바이더.
3. **기능 컴포넌트는 다른 기능 컴포넌트의 연산을 이름으로 부르지 않는다.** 작업 절차는 기능 컴포넌트를 도구로만 부른다.
4. **바꿔 끼울 수 있는 능력만 계약으로 뺀다.** 구현이 둘 이상일 때만 계약 패키지와 구현 패키지로 나눈다.
5. **에이전트가 읽는 글은 주인과 함께 둔다.** 도구 하나의 쓰는 법은 그 연산의 설명에, 여러 기능 컴포넌트에 걸친 절차는 스킬에, 매 턴 바뀌는 프로젝트 상태는 프로젝트 계층의 상태 메시지에 둔다.

### 프로젝트 계층 — `@cs/project`

2-0에서 DreamVerse `@dv/project`를 옮겼다(`packages/project`, 호스트 절반만 있다). 서비스는 `ctx.csProject`다. 모듈마다의 함수·규칙·오류·시험 목록은 `packages/project/CONTRACTS.md`에 있다. 아래의 동작은 단위 시험과 조합 시험으로 확인했다(**띄워 확인**, 2026-11-27).

기능 컴포넌트가 쓰는 법(전부 `ctx.effect` 안에서 등록하고 돌려받은 함수로 뺀다):

```ts
import type {} from "@cs/project";                    // ctx.csProject의 타입
declare module "@cs/project" {
  interface ComponentStates { note?: { texts: string[] } }   // 자기 상태 조각을 선언 병합으로 더한다
}
export const inject = ["csProject"];
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.csProject.registerComponent("note"));          // 열쇠가 먼저다
  ctx.effect(() => ctx.csProject.registerReducer("note", reducer));   // initial(), reduce(slice, record), agentSummary?()
  ctx.effect(() => ctx.csProject.registerOperation(spec));            // 이름은 "<열쇠>.<동사>". 도구 cs_note_add가 같이 생긴다
}
```

| 하려는 것 | 부르는 것 |
| --- | --- |
| 프로젝트 만들기, 목록, 이름 바꾸기, 빼기 | `newProjectFolder(name)` → `createProject(folder, title, origin)`, `listProjects()`, `openProject(id)`, `renameProject(id, title)`, `removeProject(id)`(파일은 지우지 않는다) |
| 프로젝트를 바꾸기 | `run({ ...origin, project, operation, params, inputs })`. 유일한 변경 길이다. 미리 물어보는 것은 `check(request)` |
| 히스토리 | `undo(id)`, `redo(id)`, `moveTo(id, record)`, `line(id)`(`{ tip, at }`), `listHistory(query)` |
| 읽기 | `getState(id)`(리듀서마다의 조각), `getRecord`, `listRecords`, `subscribe(id, listener)` |
| 채팅 세션의 프로젝트 | `sessionProject(sessionId)`: 세션의 작업 폴더가 프로젝트 폴더인 프로젝트 |
| 에셋 | `registerAssetStore(store)`: 에셋 기능 컴포넌트 `@cs/asset`(2-3b)이 등록한다. 그것이 없으면 아무 에셋도 없는 빈 저장소가 대신한다. 프로젝트 계층 밖에서 읽을 때는 `assets()`(`has`·`get`·`url`만 있다. 화면용 API가 쓴다) |

- `origin`은 누가(`actor`: `user`·`agent`·`system`), 어디서(`surface`: `chat`·`view`·`api`·`history`), 어느 세션·턴·도구 호출에서, 왜(`intent`) 했는지다. 기록마다 남는다. `view`는 우리 화면에서 한 사용자 동작이다.
- 프로젝트 폴더의 `.comfy-studio/`에 `records.jsonl`(기록 줄과 갱신 줄, 추가만 한다)과 `line.json`(히스토리의 끝 `tip`과 현재 위치 `at`)이 있다. 이 디렉터리는 프로젝트 계층만 읽고 쓴다.
- 에이전트에게 가는 것: 연산마다의 도구 `cs_<연산 이름>`, 프로젝트 도구 여덟 개(`cs_proj_create`, `_rename`, `_state`, `_history_list`, `_undo`, `_redo`, `_stale_accept`, `_wait`), 시스템 프롬프트의 `cs:project` 절(규칙만), 대화에 덧붙는 프로젝트 상태 메시지와 갱신 메시지. 에이전트가 이 도구들을 받고 규칙 절과 두 메시지가 실제 턴에 붙는다(**띄워 확인**, 2026-11-28: 실제 모델과 조합 시험 `tests/integration/chat.test.ts`. `docs/DSH.md` "실제 모델로 확인한 것").
- 설정(번들의 `cs-project` 행): `projectsFolder`(새 프로젝트 폴더를 둘 곳. 환경 변수 `CS_PROJECTS_FOLDER`에서 읽고, 없거나 비어 있으면 `<사용자 홈>/comfy-studio-projects`), `cpuConcurrency`(4), `gpuConcurrency`(미지정 `gpu` 연산 한도, 기본 1), `gpuPerTargetConcurrency`(`resourceKey`별 한도, 기본 1), `gpuTotalConcurrency`(전체 `gpu` 상한, 기본 4), `promptSectionOrder`(4900). `OperationSpec.resourceKey?(request, state, checkpoint)`로 실행 자리 자원 키를 동적으로 정한다.
- 프로젝트 규칙 절은 DreamVerse의 것을 뜻 그대로 옮겼다("모든 호출은 바로 히스토리의 단계다. 사용자가 변경을 승인하지 않는다"). 2-3a에서 예외를 더했다: 설명에 제안이라고 적힌 도구는 아무것도 바꾸지 않고 사용자의 결정을 기다린다(아래 "제안과 승인").

### 끝나지 않은 기록의 진행

- **끝나지 않은 기록의 진행**(4-2, 2026-11-30)은 기록 파일 밖에 있다. 연산이 `context.progress({ label, step, part })`로 알리면(생성은 노드 이름, 샘플러의 단계, 배치의 몇째 실행) 프로젝트 계층이 메모리에만 들고 구독자에게 `progress` 이벤트로 낸다. 기록마다 200 ms에 한 번까지이고 마지막 값은 늦더라도 낸다. 기록이 끝나면 버리고, 끝난 뒤에는 `progress`가 가지 않는다. 지금 값은 `csProject.progressOf(project)`로 읽는다. 히스토리와 실행 취소는 이것을 모른다.

### 재시작 뒤 이어받기

4-2b에서 만들었다(2026-11-30). dsh가 꺼져도 서버(ComfyUI)는 실행을 계속하므로, 다시 뜬 dsh가 그 실행을 따라가 결과를 프로젝트에 넣는다. 사용자가 정한 것은 "이어받는다"이고(`docs/DECISIONS.md` "확정") 만드는 법은 Claude가 정했다("전제").

- **이어받을 수 있는 연산**은 `OperationSpec.resumable`로 선언한다(`gen.run`과 `blender.render`). 그 연산의 `execute`는 실행 중에 `context.saveCheckpoint(값)`으로 체크포인트를 남기고, 다시 불릴 때 `context.checkpoint`로 마지막 값을 받는다(처음 실행이면 null). `OperationSpec.resourceKey`가 있으면 재개 시에도 마지막 체크포인트를 함께 넘겨 같은 실행 자리 키를 계산한다.
- **체크포인트는 기록 파일 밖에 있다**: `<프로젝트 폴더>/.comfy-studio/checkpoints/<기록 id>.json`. 임시 파일에 쓰고 이름을 바꿔 통째로 바꾸며, 기록이 끝나면(어떤 끝이든) 지운다. 기록 파일의 형식, 리듀서, 히스토리, 상태, 화면용 API는 그대로다. 이 파일도 프로젝트 계층만 쓴다. 비밀값을 넣지 않는다.
- **다시 뜰 때**(`Runner.recover`): `pending` 기록은 전처럼 `cancelled`로 끝낸다. `running` 기록은 읽을 수 있는 체크포인트가 있으면 끝내지 않고 기다리게 두고(상태는 `running` 그대로), 없으면 전처럼 끝낸다. 끝난 기록의 남은 체크포인트 파일은 지운다.
- **연산이 등록되면 이어서 실행한다.** 기다리는 기록의 연산이 등록되면 다음 작업 차례에 같은 기록으로 `execute`를 다시 부른다: `running`으로 다시 쓰지 않고, 끝나면 보통 실행과 같은 길로 마지막 갱신을 쓴다. 진행과 멈추기, 그 단계를 버리는 쓰기, 프로젝트 빼기도 보통 실행과 같다. 이어받은 실행은 연산이 선언한 자원(`gen.run`은 `gpu`와 `gpu:<provider>/<target>` 자리 키, `blender.render`는 `none`)을 동기적으로 그대로 차지한다.
- **기다림에는 끝이 있다.** 서비스가 뜬 뒤 `resumeGraceMs`(구성, 기본 120초) 안에 연산이 등록되지 않은 기록은 전과 같은 문장으로 `cancelled`가 된다. 등록된 연산이 이어받을 수 없는 것이거나 버전이 기록의 것과 다르면 바로 그렇게 끝난다. 기다리는 기록도 사용자가 멈출 수 있다.
- **내려갈 때는 아무것도 취소하지 않는다.** dsh의 정상 종료는 서버에 취소를 보내지 않고(조합 시험이 본다) 기록은 `running`으로 남는다. 서비스가 내려가는 중에 체크포인트가 있는 실행이 멈추기 없이 실패하면 기록을 끝내지 않고 다음 시작에 넘긴다(내려가는 것이 발밑의 것을 치운 탓일 가능성이 크다). 서버에 취소를 보내는 것은 사용자의 멈추기뿐이다.
- **같은 프로세스 안에서 서비스만 다시 실리면** 앞의 인스턴스가 아직 따라가는 기록은 이어받지 않고 전처럼 끝낸다(같은 실행을 둘이 따라가지 않게).
- 확인: 단위 시험(`packages/project/src/resume.test.ts`·`checkpoints.test.ts`·`scheduler.test.ts`, `packages/generation`, `packages/comfy-provider`, `packages/blender`)과 조합 시험 `tests/integration/resume.test.ts`·`tests/integration/blender.test.ts`·`tests/integration/comfy-provider.test.ts`(실제 dsh를 내렸다 같은 home으로 다시 띄운다. **띄워 확인**, 2026-11-30·2026-12-02). 실제 local ComfyUI로 한 번 봤다(**띄워 확인(실험)**: 재시작이 끊은 실행이 이어받아져 PNG가 검토 대기로 들어왔다). Comfy Cloud와 Modal은 가짜 서버로 같은 것을 봤다(조합 시험 `comfy-kinds`, **띄워 확인**(우리 쪽만), 2026-11-30. 4-3). 5-1부터 재개된 `gen.run`의 `gpu:<provider>/<target>` 점유와 다중 서버 병렬 실행도 `resume.test.ts`와 `comfy-provider.test.ts`로 확인했다(**띄워 확인**, 2026-12-02).

### 변경 하나가 흐르는 길

화면과 에이전트는 같은 연산을 부른다. 화면의 동작은 화면용 API를 거쳐 `actor: 'user'`로, 에이전트는 연산의 도구를 불러 `actor: 'agent'`로 실행한다. 어느 쪽이든 프로젝트 계층의 실행기를 지난다(DreamVerse `@dv/project`의 흐름이다).

1. 파라미터를 검증한다.
2. `OperationSpec.deriveInputs`가 파라미터에서 계산한 참조(`from`, `characters`, `source_docs` 등)를 `inputs`에 중복 없이 합치고, 프로젝트 잠금 안에서 입력을 에셋과 버전 참조(`assetsOf`가 빈 배열인 버전 참조도 `{ role, ref, resolved_asset: null }`로 기록한다)로 풀며, 연산의 사전 조건을 확인한다. 여기서 거절되면 기록이 남지 않는다.
3. `pending` 기록(`based_on`, `supersedes` 포함)을 추가한다.
4. 잠금 밖에서 기능 컴포넌트의 구현을 실행한다. 바로 실행하는 연산은 같은 프로젝트의 앞선 바로 실행이 끝난 뒤에 기록 순서대로 하나씩 실행된다. 그래서 구현은 앞 연산의 결과가 든 상태를 읽는다(겹친 두 문서 수정이 같은 본문에서 계산되지 않는다. 2-3g, 단위 시험으로 확인, 2026-11-29). 배경 연산(`background`)은 이 줄에 서지 않고 스케줄러가 실행한다.
5. 출력·비용·보고를 갱신 줄로 추가한다. `proj` 리듀서는 `supersedes`와 `ReferenceKindSpec.createdBy`를 따라 하위 소비자 기록을 `stale`로 표시하고 `proj.stale_accept`가 이를 해제한다(**띄워 확인**, 5-2, 2026-12-02).
6. 이벤트 스트림으로 알리고, 화면은 상태를 다시 읽는다.

기록은 추가만 하고 고쳐 쓰지 않는다. 현재 상태는 기록을 리듀서에 흘려 계산한다. 실행 취소·다시 실행·"이 단계로 돌아가기"는 현재 위치만 옮긴다. 어떤 화면도 프로젝트 상태를 따로 들고 있지 않는다.

### 에이전트가 쓰는 도구

- 연산이 곧 에이전트 도구다. 프로젝트 계층이 등록된 연산을 도구로 내놓는다.
- 에이전트가 그 밖에 무엇을 가질지는 **에이전트 프리셋**이 정한다. dsh의 기본 프리셋(`standard`)은 셸과 파일 도구를 준다. 그 도구가 있으면 에이전트가 기록을 거치지 않고 프로젝트 폴더를 고치거나 지울 수 있다.
- **우리 프리셋 `comfy-studio`는 셸과 파일 도구를 주지 않는다**(1-4에서 사용자가 정했다, 2026-11-28). 번들(`packages/bundle/cordis.patch.yml`)에 있고 기본 프리셋이다. 에이전트가 dsh에서 받는 것은 스킬(`skill`), 사용자에게 묻기(`ask_user_question`), 웹 가져오기(`web_fetch`), 할 일(`todo_write`), 서브에이전트(`subagent`, `list_agents`, `send_message`, `wait_agent`) 여덟 개이고, 검색 서버를 준 때는 웹 검색(`web_search`)이 더해진다(2-3h. 검색 백엔드는 우리 플러그인 `@cs/web-search`가 dsh의 검색 자리에 꽂는 SearXNG다. `CS_SEARXNG_URL`이 없으면 도구가 없다. 검색 결과는 밖에서 온 글로 표시되어 모델에게 간다). dsh의 예약 도구는 넣지 않았다(모든 예약을 고치고 승인 없이 지운다. 예약은 사용자가 Automation tasks 화면에서 만든다). 조합 시험 `tests/integration/preset.test.ts`가 도구 목록이 정확히 이것과 우리 도구인지 본다. 구성과 근거는 `docs/DSH.md` "에이전트 프리셋"에 있다.
- **우리 화면의 버튼이 만드는 세션은 늘 우리 프리셋 가운데 하나다.** 셸이 세션을 만들 때 프리셋을 명시한다: "새 채팅"은 범용 프리셋이고, 그 옆의 메뉴(8-1, `data-cs-new-chat-menu`)에서 디렉터 팀과 개별 역할을 고른다(호스트의 프리셋 목록에 있는 것만 보인다). 범용이 아닌 프리셋의 채팅은 내비게이터의 줄에 이름표가 붙는다. 셸이 빈 채팅을 되돌리는 것은 우리 프리셋(`CS_AGENT_PRESETS`) 밖의 프리셋일 때뿐이다(**띄워 확인**, `preset.test.ts`, 2026-12-03). dsh의 기본 제공 프리셋은 끄지 않았다(끄면 그 프리셋의 기존 세션에 글이 보내지지 않는다).
- **dsh 자체의 진입점은 설정의 기본 프리셋을 따른다**(브랜드에 키보드로 Enter, 새 세션 단축키, 새 브라우저의 시작 복원, Automation tasks의 New task). 기본값은 번들이 우리 것으로 두지만 사용자가 설정에서 바꿀 수 있다. 그래서 **셸이 프로젝트의 빈 채팅을 지켜보다가 우리 프리셋이 아니면 우리 것으로 되돌린다**(사용자가 정했다, 2026-11-28. `packages/ui-shell/src/client/follow.ts`의 `followAgentPreset`). 남는 것: 만들자마자 글이 들어가는 세션(예약이 실행되며 만드는 새 세션)과 이미 대화가 있는 세션은 가진 프리셋 그대로다. 사용자가 기본값을 `standard`로 바꾼 home에서만 생긴다.
- 프로젝트 문서는 파일이 아니라 기능 컴포넌트의 연산으로 만든다(`docs/LEGACY.md` "대응표").
- **에이전트의 실행 취소·다시 실행은 자기가 만든 단계만 넘는다**(사용자가 정함, 2026-11-30. `docs/DECISIONS.md` "확정"). `cs_proj_undo`(`to`로 한 단계로 가기 포함)와 `cs_proj_redo`가 넘는 단계(지금 위치와 목표 사이, 둘 가운데 뒤의 것까지)마다 기록의 `actor`가 `agent`이고 `session`이 부르는 세션인지 본다. 아닌 단계가 하나라도 있으면 움직이지 않고 `agent_not_allowed`로 거절한다: 화면이나 화면용 API로 한 사용자의 단계, 승인된 제안의 단계(승인한 사용자의 origin으로 실행된다), 다른 채팅의 에이전트 단계, `system` 단계. 같은 세션이면 턴이 달라도 넘는다. 거절 문장은 누가 만든 단계인지와 사용자가 앱에서 되돌리거나 다시 실행할 수 있다는 것을 말한다("This move would undo step <기록> (<연산>), which the user made. You move the history only across steps that your own calls in this conversation made; the user can undo or redo that step in the app."). 세션으로 좁힌 까닭: 다른 채팅의 단계도 그 채팅에서 사용자가 시킨 일이고 이 에이전트는 그 대화를 보지 못한다(갱신 메시지도 `another chat`으로 따로 적는다). 사용자의 이동(`POST /api/cs/undo`·`/redo`, 기록 화면의 이동)에는 이 가드가 없다. 장치는 `packages/project/src/proj-tools.ts`의 `refuseGuardedMove`이고 아래 "제안과 승인"의 `propose`·`none` 가드와 같은 자리다. 기록 형식은 바뀌지 않았다(기록마다 `actor`와 `session`이 이미 있다). 단위 시험(`proj-tools.test.ts`)과 조합 시험(`tests/integration/chat.test.ts`: 화면용 API로 만든 단계를 가짜 LLM의 `cs_proj_undo`가 넘지 못하고 상태가 그대로다)으로 **띄워 확인**(2026-11-30). 서브에이전트가 만든 단계는 자식 세션의 것이라 부모 에이전트도 넘지 못한다(**소스 확인**, 2026-11-30).

- **도구 호출 가드와 연산의 단계 선언**(8-1, **띄워 확인**, 조합 시험 `tests/integration/roles.test.ts`, 2026-12-03): 연산은 제작 흐름의 어느 단계인지 선언할 수 있다(`OperationSpec.pipelineStage`: `production` | `review`. 읽기 연산에는 선언하지 못한다). 다른 플러그인은 `ctx.csProject.registerCallGuard(guard)`로 가드를 등록한다: 가드는 에이전트가 부른 읽기 아닌 연산마다, 인자 검사·`prepareToolCall`·제안 쓰기보다 먼저 돌고, 받는 것은 연산의 이름과 선언한 단계, 부른 세션(`presetId`, 위임으로 시작됐는지), 상태뿐이다. 이유를 돌려주면 그 호출은 `agent_not_allowed`로 거절되고 제안도 남지 않는다. 가드가 던지면 거절한다(닫힌 쪽으로 실패). 프로젝트 계층은 역할도 다른 기능 컴포넌트의 연산 이름도 모른다. 규칙은 아래 "역할과 호출 가드"의 `@cs/roles`가 가진다.
- **위임 폴더 울타리**(8-1, **띄워 확인**, 같은 시험): 우리 도구(`cs_*`. 읽기와 `cs_proj_*` 포함)를 부른 세션의 실효 작업 폴더가 세션이 시작된 폴더와 다르면 거절한다. dsh의 `subagent` 도구는 `cwd` 인자로 자식을 다른 폴더에서 띄울 수 있는데, 자식의 세션 머리는 부모의 폴더를 그대로 가져서 프로젝트 계층이 그 자식을 부모의 프로젝트로 풀었다. 두 폴더는 `realpath`로 견주고, dsh의 서비스가 없거나 값을 모르면 거절하지 않는다. dsh의 내부(세션 머리의 칸, `agentPresets`·`workingDirectory` 서비스)를 읽는 곳은 `packages/project/src/dsh-session.ts` 한 파일이다.

### 제안과 승인

기존 앱의 규칙 "에이전트는 아무것도 직접 지우지 않는다, 캐릭터 프로필과 프리셋을 직접 쓰지 않는다"를 지키는 장치다. 사용자가 "제안 기록 + 승인"으로 정했고(2026-11-28, `docs/DECISIONS.md` "확정") 2-3a에서 프로젝트 계층에 만들었다. 아래의 동작은 단위 시험과 조합 시험으로 확인했다(**띄워 확인**, 2026-11-29: `tests/integration/proposal.test.ts`가 가짜 LLM으로 실제 dsh에서 제안 → 승인 → 실행 → 다음 턴의 갱신을 본다).

연산마다 에이전트가 부르면 무엇이 되는지를 `OperationSpec.agent`로 정한다.

| 값 | 에이전트 도구 | 에이전트가 부르면 | 쓰는 곳 |
| --- | --- | --- | --- |
| `run`(적지 않으면 이것) | 있다 | 바로 실행된다. 히스토리의 단계다 | 대부분의 연산 |
| `propose` | 있다 | 실행되지 않고 제안이 남는다. 사용자가 승인하면 같은 연산이 사용자 이름으로 실행된다 | 삭제, 캐릭터 프로필 쓰기 |
| `none` | 없다 | — | 사용자만 하는 일: 채택과 보류, 화면에서 올린 파일의 가져오기 |

- **화면과 에이전트가 같은 연산을 부른다는 규칙은 그대로다.** 사용자는 화면에서 `propose` 연산을 바로 실행한다. 제안 전용 연산은 없다.
- **한 곳에서 막는다.** `ctx.csProject.run`은 `actor: "agent"`인 요청이 `propose`·`none` 연산을 부르면 기록 없이 거절한다(`agent_not_allowed`).
- **제안은 히스토리 밖의 기록이다.** `proj.propose`(연산 이름, 파라미터, 입력)와 `proj.proposal_decide`(제안, 결정, 승인으로 실행된 기록) 둘이고, 단계가 아니라서 실행 취소로 사라지지 않고 뒤 단계를 버리지 않는다. `proj` 조각의 `proposals`가 이 둘에서 계산한 목록이다(`pending`·`accepted`·`rejected`).
- **제안할 때와 승인할 때 둘 다 검사한다.** `ctx.csProject.propose(request)`는 `run`이 기록 전에 하는 검사(파라미터, 입력, `precondition`)를 그때의 상태로 하고, 걸리면 기록 없이 거절한다(에이전트에게는 도구 오류다). `ctx.csProject.decideProposal(project, proposal, "accept" | "reject", origin)`의 승인은 연산을 사용자 origin으로 `run`하므로 그때의 상태로 다시 검사된다. 기록 전에 거절되면 제안은 대기로 남고 오류가 사용자에게 간다.
- **두 번 실행되지 않는다.** 이미 결정된 제안의 결정은 아무것도 쓰지 않고 지금 상태를 돌려준다. 같은 제안의 결정이 진행 중이면 `proposal_busy`다. 결정은 사용자만 한다(`actor: "agent"`인 결정은 `agent_not_allowed`). 에이전트의 히스토리 이동(`cs_proj_undo`, `cs_proj_redo`)도 `propose`·`none` 연산의 단계를 넘지 못한다: 사용자가 실행 취소한 삭제를 되살리지도, 사용자의 검토를 되돌리지도 못하고 `agent_not_allowed`로 거절된다(2026-11-29). 지금 등록돼 있지 않은 연산의 단계도 넘지 못한다(그 연산의 규칙을 물을 수 없다). 2026-11-30부터는 에이전트가 만들지 않은 단계도 넘지 못한다(위 "에이전트가 쓰는 도구"). 같은 세션이 같은 연산·파라미터·입력으로 낸 대기 중 제안은 하나로 접힌다.
- **에이전트가 아는 것.** 도구 결과가 "제안했고 아직 바뀐 것은 없다"를 말한다(오류가 아니다). 대기 중인 제안은 프로젝트 요약의 `proposals`에, 사용자의 결정은 프로젝트 갱신 메시지의 줄로 간다. 프로젝트 규칙 절이 제안 도구를 되풀이해 부르지 말라고 적는다.
- **제안이 저장하는 파라미터.** 연산은 `proposed(params, state, inputs)`를 선언해 제안이 저장할 파라미터를 정할 수 있다(2-3e). 제안할 때의 값을 같이 실어, 승인된 호출이 그 뒤에 사용자가 바꾼 것을 건드리지 않게 하고 화면이 "전 → 후"를 그리게 한다. 돌려준 파라미터는 호출과 같은 검사를 다시 받는다. 캐릭터(`char.update`)가 쓴다.
- **호출 때 정해지는 `agent`.** 연산의 `agent`는 값 대신 함수 `(state) => "run" | "propose" | "none"`일 수 있다(2-3d). 실행기, 도구, 히스토리 이동 가드가 그때의 프로젝트 상태로 묻는다(`agentCallOf`). 그런 연산은 늘 도구가 있고 설명 끝에 "프로젝트 설정에 따라 실행되거나 제안만 남는다"는 문장이 붙는다. 화면용 API의 연산 선언에는 `agent: "by_state"`로 실린다. 생성(`gen.run`)이 쓴다.
- **화면이 하는 것.** 제안 목록은 상태(`GET /api/cs/state`)의 `components.proj.proposals`에 있고, 결정은 `POST /api/cs/proposal/decide`다. 채팅 안의 카드는 3-4에서 그린다. 그때까지 화면에는 승인하는 곳이 없다.
- **위임된 세션의 기록과 제안은 위임한 세션을 안다**(8-3, **띄워 확인**: `tests/integration/drama-goal.test.ts`·`roles.test.ts`와 단위 시험, 2026-12-03). 서브에이전트로 띄운 자식 세션(`origin: "subagent"`)의 호출이 쓰는 기록의 출처에 `parent_session`이 같이 실린다: 위임의 맨 위 세션이다(자식의 부모가 또 자식이면 여덟 단계까지 올라간다. dsh의 세션 머리는 `packages/project/src/dsh-session.ts` 한 곳에서 읽는다). 실행 기록, 히스토리 밖 기록, `proj.propose` 기록, 거기서 계산한 제안(`Proposal.parent_session`)이 싣고, 맨 위 세션의 기록과 그 전에 쓴 기록에는 칸이 없다. 화면용 API는 기록과 제안을 그대로 내보내므로 브라우저까지 간다. 사용자가 읽는 채팅은 맨 위 세션의 것 하나라서(자식의 채팅은 어느 화면에도 없다), 화면이 자식의 제안과 검수를 이 칸으로 부모의 채팅에 모은다(아래 "채팅 안의 카드"). 결정의 길은 그대로다: `decideProposal`은 결정하는 화면의 세션을 제안의 세션과 견주지 않고, 결정은 사용자만 한다. 깊이가 둘 이상인 위임은 단위 시험의 대역으로만 봤다(**소스 확인**).
- 만료는 없다. 결정된 제안도 상태에 남는다.
- 프리셋은 프로젝트 밖의 데이터라(아래 "데이터가 사는 곳") 프리셋 변경의 제안이 이 장치를 쓸지는 2-3f에서 정한다.

### 에셋 — `@cs/asset`

첫 기능 컴포넌트다(2-3b). 프로젝트의 에셋(이미지, 영상, 오디오, 그 밖의 파일)과 그 라이브러리(폴더, 태그, 검토 상태)를 맡는다. 아래는 단위 시험과 조합 시험 `tests/integration/asset.test.ts`로 확인했다(**띄워 확인**, 2026-11-29). 상세는 `docs/archive/PLAN_2-3b.md`.

**파일.** 프로젝트 계층의 에셋 저장소(`AssetStore`)로 등록된다. 파일은 프로젝트 폴더 안에 산다.

```
<프로젝트 폴더>/.comfy-studio/assets/objects/<sha256>        바이트. 한 번 쓰고 고치지 않는다
<프로젝트 폴더>/.comfy-studio/assets/index.jsonl             에셋마다 한 줄(뒤의 줄이 이긴다). 추가만 한다
<프로젝트 폴더>/.comfy-studio/assets/thumbs/<sha256>.webp    썸네일. 지워도 다시 만든다
```

에셋 id는 바이트의 SHA-256이다. 같은 파일을 한 프로젝트에 두 번 넣으면 에셋 하나다. `.comfy-studio/` 가운데 `assets/`는 이 컴포넌트만 읽고 쓴다. 크기(가로·세로)와 길이는 ffmpeg 서비스(`@cs/ffmpeg`, `ctx.csFfmpeg`)가 있으면 읽어 색인에 덧붙이고 썸네일도 그것으로 만든다. ffmpeg이 없으면 그 칸들이 비고 썸네일이 없을 뿐 나머지는 그대로 돈다. ffmpeg 서비스는 입력을 스스로 좁힌다(2-6에서 고쳤다): 입력은 절대 경로의 실제 파일이어야 하고, 모든 입력 앞에 로컬 파일만 여는 프로토콜 목록, 미디어 형식의 목록(`formatWhitelist`. 다른 파일을 여는 재생 목록·DASH·concat은 없다), 픽셀 수의 한도를 붙이며, 입력은 확장자 없는 링크 이름으로 넘겨 내용으로만 형식을 가리게 한다. 올린 파일이 다른 로컬 파일을 가리키는 매니페스트여도 ffmpeg이 그것을 따라가지 않는다(**띄워 확인**: `packages/ffmpeg/src/index.test.ts`가 실제 ffmpeg으로 DASH·HLS·ffconcat을 본다, 2026-11-29).

**라이브러리.** 상태 조각 `asset`은 `{ items, folders, marks }`다(`@cs/asset/types`). 리듀서가 기록에서 계산한다.

- 어느 컴포넌트의 것이든 끝난 기록의 출력은 라이브러리에 **검토 대기**(`pending`)로 들어온다. 사람이 가져온 것은 **채택**(`adopted`)으로 들어온다. 리듀서는 다른 컴포넌트의 연산 이름을 보지 않는다. 기존 규칙 "생성의 출력은 검토 대기로 들어오고 사용자가 채택한다"가 이것이다.
- 가져오기(`asset.import`)만 히스토리 밖이고 나머지는 단계다. 가져온 파일은 실행 취소로 사라지지 않고, 폴더·태그·검토·삭제는 되돌릴 수 있다.
- 리듀서는 히스토리의 기록을 다 받은 뒤에 히스토리 밖의 가져오기를 받는다. 그래서 가져오기보다 나중에 일어난 단계를 먼저 본다. `marks`(라이브러리에 없는 에셋에 대해 단계가 말한 것)와 기록의 시각(`created_at`)으로 실제 시각 순서와 같은 결과를 낸다. 화면은 `marks`를 보지 않는다.
- 삭제는 상태에서만 일어난다. 파일은 남는다(실행 취소가 되돌린다). 쓰이지 않는 파일의 정리는 만들지 않았다. 지금은 만들지 않기로 했고, 만들 때는 관리 화면에서 사용자가 누르는 버튼으로만 돌며 히스토리의 어느 단계도 가리키지 않는 파일만 지운다(사용자가 정함, 2026-11-30).

**연산.** 전부 `asset.` 아래다.

| 연산 | 에이전트가 부르면 | 하는 일 |
| --- | --- | --- |
| `asset.import` | 도구 없음 | 저장소에 있는 바이트를 라이브러리에 들인다(히스토리 밖). 올리기 라우트가 사용자로 실행한다 |
| `asset.review` | 도구 없음 | 채택하거나 보류한다. 사용자만 한다 |
| `asset.move`, `asset.tag` | 바로 실행 | 폴더로 옮긴다, 태그를 붙이고 뗀다 |
| `asset.folder_create`, `asset.folder_update` | 바로 실행 | 폴더를 만든다, 이름을 바꾸거나 옮긴다. 폴더의 id는 만든 기록의 id다 |
| `asset.delete`, `asset.folder_delete` | 제안 | 라이브러리에서 뺀다. 폴더와 하위 폴더를 지운다(안의 에셋은 루트로 간다) |
| `asset.list` | 읽기 | 라이브러리를 읽는다. 기본은 채택된 것만이고 최신순이다. 폴더·검토 상태·종류·낱말·태그로 거르고 커서로 넘긴다 |
| `asset.grab_still`, `asset.cut_segment` | 바로 실행(배경) | 영상에서 첫/마지막/특정 초 PNG 프레임을 뽑거나(`last`는 3단계 폴백, I2V 연속 샷 시드용) `[in_sec, out_sec]` 구간을 H.264/AAC MP4로 재인코딩해 검토 대기 출력으로 들인다(`background: true`, `cpu` 스케줄러 실행. `6-0`, **띄워 확인**, 2026-12-02) |

한도(기록 전에 거절한다): 폴더 깊이 4, 형제 폴더의 이름은 대소문자 없이 겹치지 않는다, 태그는 소문자로 40자까지, 한 에셋에 50개까지. 에이전트 요약에는 검토 상태별 개수(`assets`)와 폴더 목록(`asset_folders`)이 실린다.

**라우트.** dsh `connection`의 fetch 라우트로 직접 등록한다(인증은 dsh가 한다. 소유자만 닿는다). 화면용 API는 기능 컴포넌트를 모른다.

| 경로 | 메서드 | 요청 | 응답 |
| --- | --- | --- | --- |
| `/api/cs/asset` | GET, HEAD | `id`, `download?` | 바이트. `Range: bytes=a-b` 하나를 받는다(206, 틀리면 416) |
| `/api/cs/asset/thumb` | GET, HEAD | `id` | 512px 안에 드는 WebP. 만들 수 없으면 404 |
| `/api/cs/asset/upload` | POST | 쿼리 `project`, `name`, `mime`, `folder?`, `session?`, `surface?`. 본문은 파일의 바이트 | `{asset, record}`: 저장소에 넣고 `asset.import`를 사용자로 실행한다 |
| `/api/cs/asset/stage` | POST | 쿼리 `project`, `name`, `mime`. 본문은 파일의 바이트 | `{asset}`: 저장소에 넣기만 한다. 다른 기능 컴포넌트의 연산이 그 id를 입력으로 받는다 |

- **화면에 바로 그려도 되는 종류만 제 종류로 준다**(PNG·JPEG·WebP·GIF·AVIF, MP4·WebM·QuickTime, 흔한 오디오). 그 밖은 HTML과 SVG를 포함해 `application/octet-stream` 첨부다. 올린 파일의 스크립트가 우리 출처에서 돌지 않게 한다. 모든 응답에 `X-Content-Type-Options: nosniff`와 `Content-Security-Policy: sandbox; default-src 'none'`이 붙는다.
- id가 내용이라 `Cache-Control: private, max-age=31536000, immutable`이다.
- 올리기는 본문을 프로젝트의 `objects/` 안 임시 파일로 바로 받으며 해시를 내고, 끝나면 이름만 바꾼다(파일을 다시 읽거나 복사하지 않는다). 한도는 설정 `maxUploadBytes`(번들의 `cs-asset` 행. 기본 2GiB)이고 넘으면 413이다. 화면은 올리기 전에 크기를 본다: 한도를 한참 넘는 본문은 서버가 다 읽지 않고 연결을 끊어 브라우저가 답을 받지 못한다.
- 에이전트와 카드에 보이는 에셋 주소의 앞부분은 설정 `publicBaseUrl`이다(기본은 빈 값이라 상대 주소다).

### 워크플로 — `@cs/workflow`

프로젝트의 워크플로(ComfyUI API 형식 그래프와 노출 필드)를 맡는 기능 컴포넌트다(2-3c). 아래는 단위 시험과 조합 시험 `tests/integration/workflow.test.ts`로 확인했다(**띄워 확인**, 2026-11-29). 상세는 `docs/archive/PLAN_2-3c.md`.

- **워크플로는 템플릿이다.** 그래프를 덮어쓰는 연산이 없다. 그래프를 바꾸는 길은 그래프 패치뿐이고, 남기려면 변형(새 워크플로)으로 저장한다. 원본은 그대로 남는다.
- **그래프는 블롭이다.** 그래프 JSON은 에셋 저장소에 정규화한 JSON 파일로 들어가고(노드 id 순, 열쇠 순. 같은 그래프는 같은 id) 기록과 조각에는 그 id만 있다. 연산의 출력이 아니라 `report`에 적으므로 에셋 라이브러리에 뜨지 않는다. 상태가 가벼워진다.
- 조각 `workflow`는 `{ items }`다(`@cs/workflow/types`의 `WorkflowItem`: 이름, 설명, 그래프 id, 필드, 부모, 기본 실행 자리, 노드 수). 항목의 id는 만든 기록의 id다.
- 그래프와 필드의 로직은 연동 라이브러리 `@cs/comfy`의 순수 함수다(파싱, 필드 추론, 패치 적용과 검증, PNG에서 그래프 읽기, 그래프를 글로). 그 라이브러리가 내는 문장(패치 오류, 그래프 문제)은 한국어다.

| 연산 | 에이전트가 부르면 | 하는 일 |
| --- | --- | --- |
| `workflow.create` | 도구 없음 | 올린 파일(API 형식 JSON, ComfyUI가 만든 PNG)에서 워크플로를 만든다. 파일은 먼저 `/api/cs/asset/stage`로 올린다 |
| `workflow.update` | 도구 없음 | 이름, 설명, 노출 필드, 기본 실행 자리를 고친다 |
| `workflow.copy` | 도구 없음 | 다른 프로젝트의 워크플로를 복사해 온다 |
| `workflow.save_variant` | 바로 실행 | 그래프 패치를 적용한 그래프를 변형으로 남긴다 |
| `workflow.delete` | 제안 | 워크플로를 지운다 |
| `workflow.list`, `workflow.get`, `workflow.graph`, `workflow.check_patch` | 읽기 | 목록, 필드, 그래프의 글(길면 종류별 요약을 주고 노드를 골라 읽게 한다), 패치를 적용해 본 결과 |

- 서버 없이 되는 검사(파일 파싱, 패치 적용, 구조 검사, 필드가 그래프에 묶이는지)는 기록 전에 한다. 서버의 노드 정보(카탈로그 `graph` 항목의 `nodeCatalog()`)가 있으면 실행 때 종류·범위·연결까지 검사하고 필드를 추론한다. 없거나 20초 안에 답하지 않으면 구조 검사만 한다.
- 선택지가 50개를 넘는 필드는 선택지를 싣지 않는다(서버의 모델 파일 목록을 기록에 박지 않는다).
- 다른 기능 컴포넌트는 조각을 직접 뒤지지 않고 서비스에 묻는다: `ctx.csWorkflow.resolve(state, id)`(항목과 파싱한 그래프), `ctx.csWorkflow.objectInfo(target)`(그 자리의 노드 정보).
- **계보와 변경 전파**(5-2, **띄워 확인**, 2026-12-02): 참조 종류 `workflow`를 등록한다(`1`판, 삭제 후에도 `createdBy` 이력 유지). `workflow.save_variant`는 `based_on`에 원본 워크플로 ID를 남기고 `replace: true`일 때만 원본을 `supersedes`하며, `workflow.delete`는 해당 워크플로를 `supersedes`한다.
- 에이전트 요약에 `workflows`(id, 이름, 설명, 필드 id. 30개까지)가 실린다.

#### 서버 조회 (4-4)

실행 자리(카탈로그의 `graph` 항목)를 읽는 조회도 워크플로 기능 컴포넌트가 맡는다(조회 도구를 주는 것은 사용자가 정했고 주인을 이 컴포넌트로 둔 것은 Claude가 고른 기본값이다. 2026-11-30, `docs/DECISIONS.md` "확정"과 "전제"). 아래는 단위 시험과 가짜 ComfyUI 서버·가짜 LLM 서버를 붙인 조합 시험 `tests/integration/workflow-lookups.test.ts`로 확인했다(**띄워 확인**, 2026-11-30). 실제 local ComfyUI 서버로도 한 번 봤다(같은 시험의 `CS_TEST_COMFY_URL`을 준 때만 도는 경우, **띄워 확인(실험)**, 2026-11-30): 에이전트의 노드 검색과 모델 파일 목록, 두 노드짜리 워크플로의 준비 점검과 필드 후보, 그 실행이 서버의 실행 기록에 있고 거기서 워크플로를 가져오는 것. 실제 서버로 보지 못한 것: 모델 파일의 메타데이터로 하는 계열 판정(가짜 서버로만 봤다), Comfy Cloud와 Modal의 자리(노드 카탈로그 말고는 조회를 주지 않는다. 가짜 서버로도 조회는 보지 않았다). 상세는 `docs/archive/PLAN_4-4.md`, 이름과 한도와 화면용 응답의 모양은 `packages/workflow/src/lookup-wire.ts`.

- **서버는 카탈로그 항목의 조회로만 읽는다.** `nodeCatalog`, `listModelFiles`, `modelFileMetadata`, `listRuns`(모두 항목의 선택 메서드)다. 워크플로 기능 컴포넌트는 백엔드도 등록부도 키도 보지 않는다. 항목이 주는 실패 문장은 프로바이더가 이미 비밀값을 지운 것이다.
- **조회 연산은 실행 자리가 있는 동안만 있다**(`gen.run`처럼 `whileServing(["graph"])`). 서버를 하나도 등록하지 않았으면 도구도 없다. 연산과 화면용 라우트는 `lookup-operations.ts`, `lookup-routes.ts`에 있다.
- **자리를 고르는 법**은 `gen.run`과 같다: 호출이 준 `target`, 아니면 (워크플로에 대한 호출이면) 워크플로의 기본 자리, 아니면 하나뿐인 자리. 여럿인데 고르지 않았거나 없는 자리를 대면 `cs_gen_targets`를 가리키는 문장으로 거절한다(`invalid_params`). 항목에 그 조회가 없으면(예: 실행 기록은 local 종류만 준다) 그렇다는 문장으로 거절한다.
- **서버의 글은 데이터다.** 노드·클래스·파일 이름, 메타데이터, 실패 문장은 줄바꿈과 제어 문자를 지우고 길이를 잘라서 답에 싣는다(`server-text.ts`). 목록은 한도가 있다(노드 검색 20개, 최대 50. 모델 파일 50개, 최대 200. 실행 기록 10개, 최대 50).
- **메타데이터**는 프로세스 메모리에 5분 둔다(자리·폴더·파일마다. 실패는 두지 않는다). 한 번에 12개 파일까지, 모두 5초 안에 묻고, 늦거나 실패한 파일은 파일 이름으로 가른다. 기록에 남기지 않는다.

| 연산 | 에이전트가 부르면 | 하는 일 |
| --- | --- | --- |
| `workflow.node_search` | 읽기 | 자리의 노드 클래스를 이름·분류·설명의 낱말로 찾는다 |
| `workflow.node` | 읽기 | 클래스 하나의 입력(종류, 기본값, 범위, 선택지 40개까지)과 출력 |
| `workflow.readiness` | 읽기 | 워크플로를 그 자리에서 돌릴 수 있는지: 없는 노드 클래스, 없는 모델 파일, 확인할 수 없는 파일, 파일마다의 계열, 계열 경고. 막지 않는다 |
| `workflow.model_files` | 읽기 | 모델 폴더 하나의 파일(이름에 든 글로 거르기). 기본 모델과 LoRA 폴더는 파일 이름이 가리키는 계열로 묶어 준다 |
| `workflow.model_family` | 읽기 | 워크플로가 싣는 기본 모델·LoRA의 계열과 그 계열이 바라는 값(크기, 단계, CFG, 네거티브, 프롬프트 모양, 트리거 낱말). 메타데이터를 주는 자리면 메타데이터로, 아니면 파일 이름으로 가른다 |
| `workflow.server_runs` | 읽기 | 자리가 기억하는 최근 실행(앱 밖에서 돌린 것 포함): 실행 id, 큐에 든 때, 노드 수, 클래스, 같은 그래프로 만든 이 프로젝트의 워크플로(`imported`) |
| `workflow.import_run` | 제안 | 서버의 실행 하나에서 워크플로를 만든다. 제안은 그 자리를 박아 두고, 만든 워크플로의 기본 자리가 된다. 같은 그래프를 이미 가져왔어도 막지 않는다 |

- **화면용 라우트**(GET, 바꾸는 것 없음, 로그인한 화면만): `/api/cs/workflow/candidates`(노출할 수 있는 입력의 후보와 이미 노출했는지), `/api/cs/workflow/server-runs`, `/api/cs/workflow/readiness`. 잘못된 쿼리는 400 `invalid_params`, 없는 프로젝트는 404 `unknown_project`, 없는 워크플로는 404 `unknown_workflow`이고 오류 본문은 다른 `/api/cs` 라우트와 같은 `{ error, code }`다. 자리를 고를 수 없거나 서버가 답하지 않은 것은 거절이 아니라 답이다(`target: null`, `ok: false`, `supported: false`).
- **계열 경고**는 막지 않는 경고다(기존 규칙). 계열의 값과 규칙은 `@cs/comfy/model-families`의 한 곳이고 여기서 더하지 않는다. 가르는 순서는 사용자가 정한 계열 → 메타데이터 → 파일 이름이다. 첫째 자리는 7-4에서 채웠다: 사용자의 지정은 서버마다의 파일 이름에 묶여 `@cs/comfy-servers`의 저장소에 있고(아래 "서버 등록"의 "계열 지정"), 워크플로 기능 컴포넌트는 카탈로그 항목의 선택 메서드 `declaredModelFamily`로 읽는다(지정이 있는 파일은 메타데이터를 묻지 않는다. 지정 읽기는 캐시하지 않는다). 준비 점검의 답은 파일마다 `folder`·`intact`(보이는 이름이 실제 이름과 같은지)와 `declarable`·`family_choices`를 싣고, 화면용 라우트 `POST /api/cs/workflow/model-family`(`LOOKUP_ROUTES.declareFamily`, 소유자만)가 항목의 `declareModelFamily`로 지정을 쓴다. 지정을 고치는 에이전트 도구는 없다(**띄워 확인**, 조합 시험 `tests/integration/model-family.test.ts`, 2026-12-03). `workflow.check_patch`는 패치가 새로 만든 계열 경고를 `problems`에 경고로, `workflow.save_variant`는 `warnings`에 싣는다. 다른 기능 컴포넌트는 `ctx.csWorkflow.familyWarnings(graph, target, signal)`로 묻는다(던지지 않고, 5초 넘게 기다리지 않는다).

#### 저장된 워크플로에서 가져오기 (4-5)

ComfyUI 서버에 저장된 워크플로(프론트엔드의 워크플로 라이브러리. 서버의 사용자 데이터 폴더의 `workflows/`)를 읽어 템플릿으로 만든다. 주인은 4-4의 조회와 같이 워크플로 기능 컴포넌트다(사용자가 정한 것은 변환기를 만드는 것이고 나머지는 Claude가 고른 기본값이다. 2026-11-30, `docs/DECISIONS.md` "확정"과 "전제"). 아래는 단위 시험과 조합 시험 `tests/integration/workflow-saved.test.ts`·`workflow-lookups-view.test.ts`로 확인했고(**띄워 확인**, 2026-11-30), 실제 local ComfyUI 서버로도 봤다(같은 시험의 `CS_TEST_COMFY_URL`을 준 때만 도는 경우, **띄워 확인(실험)**, 2026-11-30: 그 서버에 저장된 워크플로의 목록과 가져오기. 가져온 것의 실행은 보지 않았다). 상세는 `docs/archive/PLAN_4-5.md`.

- **저장된 파일은 UI 형식이고 서버는 변환해 주지 않는다.** ComfyUI의 "Export (API)"는 브라우저의 프론트엔드 안에서 돈다. 코어 서버의 라우트와 공식 명세, Comfy Cloud의 명세, 공식 문서에 변환이나 내보내기 끝점이 없다(**소스 확인**, ComfyUI 코어 master `77a66bf`, 2026-11-30). 그래서 변환기가 우리 것이다: `@cs/comfy/ui-to-api`의 `convertUiWorkflow(문서, 노드 카탈로그)`가 그래프와 알릴 것(`notes`)을 주거나 `UiWorkflowError`(코드와 한국어 문장)를 던진다. 규칙은 그 파일의 머리와 `docs/archive/PLAN_4-5.md` "변환기"에 있다.
- **변환은 그 자리의 노드 카탈로그로 한다.** 위젯 값을 가르고 빠진 값을 채우는 데 노드 정의가 필요하다. 서버에 없는 노드 클래스가 든 문서는 그 이름을 대며 거절한다(`unknown_nodes`). 만든 템플릿의 기본 자리는 그 자리다.
- **서버를 읽는 길**은 카탈로그 항목의 조회 둘이다(`listSavedWorkflows`, `readSavedWorkflow`. 종류는 local만: `@cs/comfy/backend`의 `SAVED_WORKFLOW_SERVER_KINDS`). 답은 프로바이더가 그 서버의 `scrub`을 거쳐 준다. 경로는 서버가 준 글이라, 라이브러리를 벗어나는 것(`..` 조각, 맨 앞의 `/`, 역슬래시, 제어 문자, `%`, `.json`이 아닌 것, 500자 초과)은 백엔드가 서버에 묻지 않고 거절하고(`isSavedWorkflowPath`. ComfyUI는 `%`가 든 이름을 한 번 더 풀기 때문에 `%`도 막는다: **소스 확인**, 2026-11-30), `workflow.import_saved`는 같은 검사로 기록을 쓰기 전에 거절한다(`invalid_params`). 목록은 그대로 되돌려 보낼 수 있는 경로만 싣는다. 목록은 2 MiB, 문서 하나는 8 MiB까지 읽는다.
- 이미 API 형식인 파일은 변환 없이 그대로 받는다.

| 연산 | 에이전트가 부르면 | 하는 일 |
| --- | --- | --- |
| `workflow.server_saved` | 읽기 | 자리에 저장된 워크플로: 경로, 바뀐 때, 크기. 최근에 바뀐 것부터, 경로의 글로 거르기(기본 30개, 최대 200) |
| `workflow.import_saved` | 제안 | 저장된 워크플로 하나를 그 자리의 노드 정의로 변환해 워크플로를 만든다. 제안은 그 자리를 박아 둔다. 보고에 `path`와 `notes`가 남는다. 실패의 코드는 `no_place`, `lookup_failed`, `saved_not_found`, `cannot_convert`(변환기의 문장), `invalid_graph` |

- **화면용 라우트**: `GET /api/cs/workflow/server-saved?project=[&provider=&target=]` → `ServerSavedAnswer`(`lookup-wire.ts`). `server-runs`와 같은 세 갈래의 답이고 최근에 바뀐 200개까지 싣는다(`total`은 서버가 가진 수).
- **변환기가 따르는 것은 프론트엔드의 동작이다**(ComfyUI 프론트엔드 v1.59.11. 코드는 옮기지 않았다). 프론트엔드가 저장 형식이나 변환 규칙을 바꾸면 `packages/comfy/src/ui-to-api.ts` 한 파일을 고친다. 실제 서버의 실행 기록에는 UI 문서와 프론트엔드가 보낸 API 그래프가 같이 남으므로(`/history`의 `extra_pnginfo.workflow`와 `prompt`), 그 쌍으로 변환 결과를 대조할 수 있다.

### 생성 — `@cs/generation`

워크플로를 카탈로그의 `graph` 항목으로 실행하는 기능 컴포넌트다(2-3d. 컴포넌트 열쇠 `gen`). 아래는 단위 시험과, 가짜 생성 프로바이더를 등록한 조합 시험 `tests/integration/generation.test.ts`로 확인했다(**띄워 확인**, 2026-11-29). 실제 ComfyUI 서버로 도는 것은 4-2의 생성 프로바이더와 함께 봤다(아래 "생성 프로바이더"). 상세는 `docs/archive/PLAN_2-3d.md`.

- **요청 하나가 배치 하나이고 기록 하나다**(기존 규칙). `gen.run`은 `count`번(1~4) 차례로 실행하고, 기록의 `report`(`GenRunReport`)에 실행마다의 시드·출력·오류가, 기록의 `outputs`에 모든 출력이 남는다. 출력은 에셋 라이브러리에 검토 대기로 들어온다. 배치의 목록은 조각에 따로 두지 않는다: 화면과 읽기 연산이 상태의 기록에서 읽는다.
- **그래프를 만드는 순서**: 워크플로의 그래프(템플릿) → 그래프 패치(`ops`) → 필드 값(`values`) → 실행마다 시드. 템플릿은 바뀌지 않는다. 미디어 입력은 에셋으로 받고(`media` 입력과 `media_fields`), 생성 프로바이더가 실행 직전에 서버에 올린다. 준비한 그래프는 블롭으로 남는다(`report.graph`).
- **에이전트의 생성은 기본이 제안이다**(사용자가 확정, 2026-11-30). 프로젝트 설정 `gen.settings`의 `agent_run`을 사용자가 켜면 에이전트의 호출이 바로 실행된다(기존 앱의 "생성 허용"). 조각 `gen`은 이 설정 하나다.
- **생성은 배경에서 돈다.** `gen.run`은 기록을 `pending`으로 쓰고 바로 답한다. 스케줄러가 GPU 한도(동시에 하나) 안에서 실행한다. 화면의 요청, 에이전트의 도구 호출, 제안의 승인이 실행이 끝나기를 기다리지 않는다. 에이전트는 프로젝트 갱신 메시지로 끝난 것을 알거나 `cs_proj_wait`로 기다린다.
- **끝나는 모양**: 하나라도 끝난 실행이 있으면 `done`이다(실패한 실행은 `report.runs[i].error`). 하나도 끝나지 못했으면 `failed`다(전부 서버가 받지 않았으면 코드 `not_queued`). 사용자가 멈추면(`POST /api/cs/record/cancel`) 남은 실행을 하지 않는다.
- `gen.run`은 카탈로그에 `graph` 항목이 있는 동안만 등록된다. 실행 자리가 되는 서버를 하나도 등록하지 않았으면 도구 `cs_gen_run`도 없다.
- **계열 경고를 보고에 싣는다**(4-4, **띄워 확인**, 2026-11-30). `gen.run`은 실행을 시작하며 준비한 그래프의 계열 경고를 `ctx.csWorkflow.familyWarnings`로 묻고, 있으면 `report.warnings`(줄마다 `node <id>.<input>: <문장>`)에 싣는다. `gen.get`도 그대로 답한다. 경고는 실행을 막지 않고 실행과 같이 돈다(5초를 넘겨 기다리지 않는다). 체크포인트에 넣지 않으므로 이어받은 배치는 다시 묻는다.
- **진행을 알린다**(4-2). 실행이 큐에 들어간 때와 프로바이더가 `progress`를 낼 때마다 `context.progress`로 넘긴다: 노드의 제목(없으면 클래스), 단계(값과 최댓값이 다 있을 때), 배치의 몇째 실행인지다("끝나지 않은 기록의 진행").
- **계보·참조·재촬영**(5-2·5-3, **띄워 확인**, 2026-12-02): `gen.run`은 선택한 워크플로(`workflow@1`)와 `characters`·`locations`·`styles`·`source_docs`를 `deriveInputs`로 최신 버전 참조(`inputs.reference`, 에셋 없는 프로필도 `resolved_asset: null`로 유지)로 기록하고, `retake_of`는 `based_on`에, `replace: true`는 `supersedes`에 적는다. `gen.list`는 `stale` 필터를 받고 `gen.get`·요약은 `stale`·`stale_by`·`based_on`·`superseded_by`를 돌려주며, `@cs/ui-generation`의 다시 실행(`rerunOf`)은 이름 기반 `characters`·`locations`·`styles`·`source_docs`를 기록에 남은 원래 개체 ID로 복원해 최신 버전으로 다시 풀고 파생 참조만 빼며 나머지 명시 참조는 유지한다(`retake_of`·`replace` 제외). 작업 절차(`@cs/procedures`: `cs-generate`·`cs-write-prompts`·`cs-documents`·`cs-edit-workflow`·`cs-characters`)도 이 인자와 `stale` 처리를 안내한다.

| 연산 | 에이전트가 부르면 | 하는 일 |
| --- | --- | --- |
| `gen.run` | 설정에 따라 제안(기본)이나 실행 | 워크플로를 실행한다 |
| `gen.settings` | 도구 없음 | 에이전트가 생성을 바로 실행해도 되는지(히스토리 밖) |
| `gen.targets`, `gen.list`, `gen.get` | 읽기 | 실행할 수 있는 자리(카탈로그의 `graph` 항목), 최근 배치, 배치 하나(실행마다의 시드·출력·검토 상태·오류) |

- **재시작 뒤에 이어받는다**(4-2b, 2026-11-30. 위 "재시작 뒤 이어받기"). `gen.run`은 실행이 큐에 들어갈 때와 실행 하나가 끝날 때 체크포인트를 남긴다: 실행 자리의 열쇠, 끝난 실행들(보고에 실리는 모양 그대로), 서버가 쥐고 있는 실행의 차례·실행 id·시드. 그래프와 파일 경로와 비밀값은 넣지 않는다. 이어받을 때 끝난 실행은 다시 돌리지 않고(그 출력은 이미 프로젝트에 있다), 쥐고 있던 실행은 항목의 `resume`으로 따라가고, 남은 차례는 보통대로 넣는다(시드는 차례가 시작할 때 뽑으므로 시작하지 않은 차례만 새로 뽑는다). 실행 자리가 없어졌거나 `resume`이 없으면 그 실행은 `run_failed`다. 체크포인트는 디스크에서 온 값이라 스키마로 엄격히 읽고, 읽히지 않으면 처음부터 다시 돌리지 않고 기록을 `run_failed`로 끝낸다(끝난 실행의 출력이 겹치지 않게). 에셋 id가 내용의 해시라 같은 출력을 두 번 모아도 같은 에셋이다.

### 캐릭터 — `@cs/character`

프로젝트의 캐릭터(프로필과 레퍼런스 이미지)를 맡는 기능 컴포넌트다(2-3e. 컴포넌트 열쇠 `char`). 아래는 단위 시험과 조합 시험 `tests/integration/character.test.ts`로 확인했다(**띄워 확인**, 2026-11-29). 상세는 `docs/archive/PLAN_2-3e.md`.

- **캐릭터는 프로젝트의 기록이다.** 프로젝트마다 따로 있고, 다른 프로젝트의 것은 복사해 온다(`char.copy`. 프로필, 대표 이미지, 레퍼런스가 같이 온다). 기존 앱의 "프로젝트에 연결"은 없다. 프로필의 버전은 따로 두지 않는다: 프로젝트의 히스토리가 그것이다.
- **프로필**: 이름(프로젝트 안에서 대소문자 무시하고 하나), 한 줄 소개, 외형·성격·배경·말투·음성 힌트(`voice_hint`, 6-1)·금지 사항(글), 프롬프트 태그와 네거티브 태그(목록), 메모(Markdown), 대표 이미지. 태그만 프롬프트에 그대로 들어가는 글이고, 나머지는 에이전트가 읽고 프롬프트를 쓴다. 그래프에 자동으로 넣지 않는다(`voice_hint`는 멘션·내보내기·공용 라이브러리 개정에도 포함되며 구버전 기록은 빈 문자열로 읽는다).
- **레퍼런스**: 이미지 에셋에 역할과 메모를 붙인 것이다. 에셋 하나는 캐릭터 하나에서 역할 하나다(다른 역할로 다시 더하면 옮겨진다). 역할은 프로젝트의 낱말이고 여섯으로 시작한다(클로즈업, 버스트샷, 전신, 캐릭터 시트, 의상, 표정). 모르는 역할로 더하면 역할이 생기고, 역할을 지워도 레퍼런스는 열쇠를 가진 채 남는다. 리듀서의 `mentions`가 대표 이미지와 레퍼런스를 낸다.
- **에이전트는 프로필을 직접 쓰지 않는다.** 만들기와 프로필 수정은 제안이고 사용자가 승인한다. **제안한 뒤에 사용자가 고친 칸은 덮어쓰지 않는다**: 제안이 써질 때 바꾸려는 칸의 그때 값(`base`)이 제안에 같이 실리고(프로젝트 계층의 `OperationSpec.proposed`), 승인으로 실행될 때 지금 값이 `base`와 다른 칸은 건너뛴다(기록의 `report.skipped`). 전부 건너뛰게 되면 실행이 거절되고 제안은 대기로 남는다.
- **계보와 변경 전파**(5-2, **띄워 확인**, 2026-12-02): 참조 종류 `character`와 개정 이력을 유지해 `char.update`·`add_references`·`remove_reference`·`set_reference`·`delete`가 직전 상태 기록을 `supersedes`한다(`char.set_roles`는 비전파, 레퍼런스 없는 텍스트 전용 캐릭터도 전파).
- 다른 기능 컴포넌트에 주는 것: `ctx.csCharacter.resolve(state, idOrName)`.

| 연산 | 에이전트가 부르면 | 하는 일 |
| --- | --- | --- |
| `char.create`, `char.update` | 제안 | 캐릭터를 만든다, 프로필을 바꾼다(칸마다 통째로) |
| `char.add_references` | 바로 실행 | 이미지를 역할 하나의 레퍼런스로 더한다(한 번에 12장까지) |
| `char.remove_reference` | 제안 | 레퍼런스에서 뺀다(에셋은 남는다) |
| `char.set_reference`, `char.set_roles`, `char.copy`, `char.delete` | 도구 없음 | 레퍼런스의 역할·메모·순서, 역할 목록, 다른 프로젝트에서 복사, 삭제 |
| `char.list`, `char.get` | 읽기 | 목록(역할별 레퍼런스 수), 프로필 전체와 역할별 레퍼런스 |

### 장소 — `@cs/location`

드라마 씬의 배경 공간·세트를 맡는 기능 컴포넌트다(5-3. 컴포넌트 열쇠 `loc`, 서비스 `ctx.csLocation`, 번들 행 `cs-location`). 아래는 단위 시험과 조합 시험 `tests/integration/location-style.test.ts`로 확인했다(**띄워 확인**, 2026-12-02). 상세는 `docs/archive/PLAN_5-3.md`.

- **프로필과 역할**: 이름(대소문자 무시 유일), 한 줄 소개, `space`·`era_time`·`lighting`·`props`·`atmosphere`·`restrictions`, `prompt_tags`·`negative_tags`, `notes`, `portrait`를 가진다. 기본 역할 넷(`wide`·`interior`·`detail`·`time-variant`)으로 시작하며, `cs:location/<id>` 멘션과 `locations/<장소>/profile.md`·`<역할>/<에셋>` 내보내기를 등록한다. `agentSummary`는 `locations`·`locations_more`·`location_roles` 키를 사용한다(7-1에서 `char`의 `roles`와 키 충돌 해소, **띄워 확인**, 2026-12-03).
- **제안·채택 가드·계보**: `loc.create`·`loc.update`(부분 충돌 건너뛰기)·`loc.remove_reference`에 더해 `loc.delete`도 `agent: "propose"`다. `loc.add_references`는 에이전트 호출 시 `state.components.asset`에 있는 미채택(`pending`/`held`) 에셋을 거절한다. 참조 종류 `location`과 개정 이력을 유지해 직전 상태 기록을 `supersedes`하며, `ctx.csLocation.resolve(state, idOrName)`를 제공한다.

### 화풍 — `@cs/style`

드라마의 시각 룩·색감·카메라 문법을 맡는 기능 컴포넌트다(5-3. 컴포넌트 열쇠 `style`, 서비스 `ctx.csStyle`, 번들 행 `cs-style`). 단위 시험과 조합 시험 `tests/integration/location-style.test.ts`로 확인했다(**띄워 확인**, 2026-12-02). 상세는 `docs/archive/PLAN_5-3.md`.

- **프로필과 역할**: 이름(대소문자 무시 유일), 한 줄 소개, `visual_style`·`color_palette`·`camera_lens`·`texture_grain`·`lighting_mood`·`restrictions`, `prompt_tags`·`negative_tags`, `notes`, `portrait`를 가진다. 기본 역할 넷(`look`·`palette`·`lighting`·`texture`)으로 시작하며, `cs:style/<id>` 멘션과 `styles/<화풍>/profile.md`·`<역할>/<에셋>` 내보내기를 등록한다. `agentSummary`는 `styles`·`styles_more`·`style_roles` 키를 사용한다(7-1에서 `char`의 `roles`와 키 충돌 해소, **띄워 확인**, 2026-12-03).
- **제안·채택 가드·계보**: `@cs/location`과 같이 `style.create`·`style.update`·`style.remove_reference`·`style.delete`가 `agent: "propose"`, `style.add_references`는 에이전트 호출 시 채택된 에셋만 받는다. 참조 종류 `style`과 `ctx.csStyle.resolve(state, idOrName)`를 제공한다.

### 프로젝트 문서 — `@cs/document`

프로젝트의 문서(기획, 프롬프트 시트, 검토 메모, 링크)를 맡는 기능 컴포넌트다(2-3g. 컴포넌트 열쇠 `doc`). 아래는 단위 시험과 조합 시험 `tests/integration/document.test.ts`로 확인했다(**띄워 확인**, 2026-11-29). 상세는 `docs/archive/PLAN_2-3g.md`.

- **문서는 파일이 아니라 연산으로 만든다.** 에이전트에게 파일 도구가 없다(1-4). 종류는 Markdown, 글, 링크(바깥 주소의 북마크. 서버는 주소를 가져오지 않는다) 셋이다.
- **본문은 블롭이다.** 에셋 저장소의 UTF-8 파일이고 조각에는 그 id와 글자 수만 있다(워크플로의 그래프와 같다. 라이브러리에 뜨지 않는다). 리듀서의 `mentions`가 지금 본문과 버전의 블롭을 낸다.
- **에이전트는 문서를 바로 쓰고 고친다.** 고치는 길은 통째로 바꾸기와 부분 수정 둘이다. 부분 수정(`edits`)은 구절마다 "지금의 본문에 정확히 한 번 있는 글"을 가리키고 차례로 적용된다. 하나라도 맞지 않으면 아무것도 쓰지 않는다. 에이전트가 읽은 뒤에 사용자가 다른 곳을 고쳤어도 사용자의 수정이 살아남는다. 함수는 `@cs/project/text-edits`에 있다(프리셋도 쓴다).
- **바꾼 문서는 이전 내용이 버전으로 남는다**(이름이나 본문이 바뀔 때, 문서마다 20개까지). 프로젝트의 실행 취소와는 따로다: 버전 되살리기(`doc.restore`)는 문서 하나를 옛 내용으로 되돌리는 새 단계이고 지금 것은 버전으로 남는다. 버전은 그것을 만든 기록의 id로 가리킨다(번호는 변경이 들어오면 밀린다). 동시에 낸 두 변경은 기록 순서대로 하나씩 실행돼 뒤의 것이 앞의 결과에서 계산된다(프로젝트 계층의 규칙). 무엇이 버전으로 남는지는 리듀서가 조각의 지금 내용으로 정한다.
- **원본 참조와 변경 전파**(5-2, **띄워 확인**, 2026-12-02): 참조 종류 `document`를 등록하고, `doc.create`·`doc.update`의 `from`을 `inputs.source`로 기록한다(본문 변경·`doc.restore` 시 `from`을 빼면 직전 `sources`를 문서 최신 버전과 비문서 `asset`·`record` 참조까지 이어받으며, `from: []`로 비운다). 본문 변경·`doc.restore`·`doc.delete`는 직전 본문 기록을 `supersedes`하고(이름만 바꾸는 수정은 제외), `doc.list({ stale })`·`doc.read`·에이전트 요약이 `stale` 상태를 보인다.
- 지우기는 제안이다. 되살리기와 올린 파일 가져오기는 사용자만 한다.
- **채팅에 붙인 `.md`·`.markdown`·`.txt` 파일은 문서가 된다**(2026-11-30. 단위 시험과 조합 시험 `tests/integration/chat-references.test.ts`로 **띄워 확인**). 이 컴포넌트가 가져온다(`chat-attachments.ts`): 에셋 쪽 가져오기와 같은 자리(`agent/pre-step`)에서 시작해 끝나기를 기다리고, 붙인 사람의 이름으로(`actor: "user"`, `surface: "chat"`) 파일마다 `doc.import`를 돌린다. 문서의 이름은 파일 이름이고(제어 문자와 경로 구분자는 `_`), 본문은 올리기와 같은 한도(2 MiB, 엄격한 UTF-8, NUL 없음)를 따른다. 한도를 넘거나 글이 아닌 파일, 한 스텝에 열 개를 넘는 파일은 이유와 함께 건너뛰고 스텝은 돈다. **같은 이름에 같은 본문**이 프로젝트에 이미 있으면 새로 만들지 않고 그 문서를 알려 준다(문서에는 내용 주소가 없어 지금 본문과 비교한다. 사용자가 그 문서를 고쳤다면 같은 파일을 다시 붙일 때 새 문서가 생긴다). 에이전트는 사용자의 메시지 바로 뒤의 user 역할 메시지 하나(`cs-attachments`)로 문서 id와 인용 `cs:document/<id>`, 건너뛴 파일과 이유를 듣는다. 이진 파일(PDF 등)은 들이지 않는다. 바이트는 에셋 컴포넌트의 서비스 `ctx.csAsset.stage`로 프로젝트 폴더에 두고(라이브러리에 뜨지 않는다) `doc.import`의 입력으로 준다. `@cs/document`가 `@cs/asset`에 기대는 것은 이 서비스 하나다(연산을 이름으로 부르지 않는다. `stage`는 다른 컴포넌트의 연산이 입력으로 받을 파일을 두라고 낸 길이다). 서비스가 실려 있지 않으면 파일을 건너뛴다. 에셋 쪽 가져오기가 하는 이미지·영상·오디오는 그대로다.
- 다른 기능 컴포넌트에 주는 것: `ctx.csDocument.resolve(state, idOrName)`, `readText(item)`.

| 연산 | 에이전트가 부르면 | 하는 일 |
| --- | --- | --- |
| `doc.create`, `doc.update`, `doc.add_link` | 바로 실행 | 글 문서를 만든다, 고친다(통째 또는 부분 수정, 이름), 링크를 더한다 |
| `doc.delete` | 제안 | 지운다 |
| `doc.restore`, `doc.import` | 도구 없음 | 버전을 되살린다, 올린 .md·.txt 파일로 문서를 만든다 |
| `doc.list`, `doc.read` | 읽기 | 목록, 본문을 18,000자씩 |

### 프리셋 — `@cs/preset`

사용자가 저장한 지시문(에이전트의 규칙과 메모)을 맡는 플러그인이다(2-3f). dsh의 "에이전트 프리셋"(도구의 묶음)과 다른 것이다. 프로젝트의 기록이 아니어서 기능 컴포넌트가 아니고 프로젝트 계층의 연산도 아니다. 아래는 단위 시험과 조합 시험 `tests/integration/preset-store.test.ts`로 확인했다(**띄워 확인**, 2026-11-29). 상세는 `docs/archive/PLAN_2-3f.md`.

- **전역이다.** dsh home의 저장소 도메인 `cs_presets`에 있고(`$DSH_HOME/storages/cs_presets/`, 레코드 하나가 파일 하나: 프리셋, 버전, 제안) 모든 프로젝트의 에이전트에게 간다(사용자가 정함).
- **에이전트에게 가는 길은 둘이다.** 켜진 프리셋은 dsh 스킬 `preset-<id>`로 등록돼 이름과 설명이 스킬 목록에 뜨고, 에이전트가 dsh의 `skill` 도구로 본문을 읽는다. `inline` 프리셋(메모)은 본문이 시스템 프롬프트의 절 `cs:presets`에도 늘 실린다(합 40,000자까지).
- **에이전트는 프리셋을 직접 쓰지 않는다.** `cs_preset_update`와 `cs_preset_create`의 호출은 제안으로 남고 사용자가 승인한다(프로젝트 계층의 제안과 같은 약속을 이 플러그인의 제안 테이블과 라우트가 지킨다). 부분 수정은 승인하는 때의 본문에 적용되고, 통째로 바꾸기는 제안한 때의 본문 그대로일 때만 적용된다. 결정은 그 세션의 다음 스텝에 한 번 알린다.
- **예외는 하나다(자동 개선).** 사용자가 `auto_improve`를 켠 프리셋에, 맨 위 에이전트가, 부분 수정만 담아 부른 호출은 바로 적용된다. 한 턴에 프리셋마다 3번까지이고 inline 프리셋은 8,000자 안에서만이다. 조건에 맞지 않으면 보통 제안이 된다. 이 예외를 넓히지 않는다. 기본 메모 프리셋 둘("사용자 메모", "작업 메모". `inline`)은 자동 개선이 꺼진 채로 만들어진다(사용자가 정함, 2026-11-30. **띄워 확인**): 사용자가 프리셋마다 켜기 전까지 메모에 대한 에이전트의 수정은 제안 카드다. 이미 있는 프리셋은 건드리지 않는다.
- **바뀌기 전의 내용은 버전으로 남는다**(프리셋마다 20개. 사용자가 마지막으로 쓰거나 승인한 본문이 든 버전은 자동 변경에 밀려나지 않는다). 사용자가 되살린다.
- **맥락 태그**(8-2, **띄워 확인**, 조합 시험 `preset-store.test.ts`·`preset-view.test.ts`, 2026-12-03): 프리셋의 선택 칸 셋 `families`(모델 계열 id. `@cs/comfy/model-families`의 id만), `roles`(`director`·`writer`·`planner`·`producer`·`reviewer`. `@cs/roles`의 역할과 같다), `kinds`(`character`·`location`·`style`·`shot`·`audio`). 칸마다 12개까지이고 비면 칸이 없다(옛 레코드는 그대로 읽힌다). **태그는 안내이고 거르지 않는다**: 스킬은 지금처럼 모든 에이전트에게 등록되고, 태그는 스킬 설명의 끝과 inline 프리셋의 프롬프트 절 머리에 영어 한 줄로 붙는다(`contextLine`: `For: kinds character; roles producer; families sdxl.`). 버전은 태그를 싣지 않는다(되살리기는 이름과 본문만). **에이전트의 태그 변경은 늘 제안이다**: `cs_preset_create`·`cs_preset_update`에 태그 인자가 하나라도 있으면 자동 개선이 켜져 있어도 제안이 된다(자동 개선의 예외를 넓히지 않았다).
- **기본 템플릿**(8-2): "기본 템플릿 추가"(`POST /api/cs/preset/templates`)가 메모 둘에 더해 드라마 레시피 셋을 만든다: "캐릭터 시트 레시피"(kinds `character`, roles `producer`), "장소·세트 일관성 레시피"(kinds `location`, roles `producer`), "연속 샷(I2V) 연출 레시피"(kinds `shot`, roles `planner`·`producer`). 레시피는 inline이 아니고(스킬로 필요할 때 읽는다) 켜져 있으며 자동 개선은 꺼져 있다. 본문은 한국어이고 이름을 적은 도구가 실제로 있는지는 단위 시험이 본다. 같은 이름(대소문자 무시)이 있으면 건너뛰고, 답이 만든 것과 건너뛴 것의 이름을 싣는다(`{ presets, created, skipped }`).
- 화면용 라우트는 `/api/cs/preset…`이다(목록(8-2부터 `{ presets, family_choices }`), 하나, 만들기, 고치기, 지우기, 버전, 되살리기, 제안 목록, 결정, 기본 템플릿 만들기). 화면은 `@cs/ui-preset`이다(3-6. 아래 "그 밖의 화면").
- 두 도구는 결과에 메타 `{ proposal, status, preset }`를 싣는다(id와 상태만이고 프리셋의 글은 없다). 채팅 안의 카드가 이 제안 id로 자기 제안을 찾는다(3-6).

### 공용 라이브러리 — `@cs/library`

에피소드마다 새 프로젝트를 만들어도 드라마 시리즈의 **워크플로·캐릭터·장소·화풍**을 프로젝트 밖 전역 저장소에 보관·개정(`rev`)하고 각 프로젝트로 가져오거나 동기화하는 플러그인이다(5-4. 서비스 `ctx.csLibrary`, 번들 행 `cs-library`). 단위 시험과 조합 시험 `tests/integration/library.test.ts`로 확인했다(**띄워 확인**, 2026-12-02). 상세는 `docs/archive/PLAN_5-4.md`.

- **전역 저장소와 내용 주소 블롭**: 메타데이터는 dsh home의 저장소 도메인 `cs_library` 테이블 `items`(`$DSH_HOME/storages/cs_library/items/<id>.json`)에, 그래프 JSON·레퍼런스 이미지 바이트는 `$DSH_HOME/cs-library-blobs/<sha256>`에 둔다. 단일 잠금(`Serial`) 아래 `publish`·`rename`·`remove`를 직렬화하고, 더는 어떤 공용 항목도 참조하지 않는 블롭만 정리한다.
- **의존 역전(`LibraryKindProvider`)**: `@cs/library`는 `@cs/project`와 네 기능 컴포넌트에 의존하지 않는다. 대신 각 주인 컴포넌트(`@cs/workflow`·`@cs/character`·`@cs/location`·`@cs/style`)가 `ctx.inject(["csLibrary"], ...)`로 자기 종류의 추출 어댑터를 등록한다.
- **소유자 전용 라우트와 읽기 전용 도구**: `/api/cs/library`(목록·`kind`/`query` 필터), `/api/cs/library/item`, `/api/cs/library/publish`, `/api/cs/library/rename`, `/api/cs/library/delete`는 소유자 인증을 거친다(미인증 401). 에이전트에는 읽기 전용 `cs_library_list`만 열어 두고, 공용 라이브러리를 덮어쓰거나 삭제하는 도구는 두지 않는다.
- **프로젝트 동기화와 자기완결성**: 네 주인 컴포넌트가 각각 `<컴포넌트>.import_shared`와 `<컴포넌트>.sync_shared`(`agent: "propose"`)를 등록한다. 가져오기·동기화 시 공용 블롭을 프로젝트의 에셋 저장소(`.comfy-studio/assets/objects/`)로 복사해 프로젝트 폴더의 자기완결성을 유지하고 `shared_id`·`shared_rev`를 기록한다. `@cs/workflow`는 `revisions` 다중 개정을 쌓고 `@cs/generation`이 `workflowVersion`을 기록해 `sync_shared`가 직전 상태 기록을 `supersedes`함으로써 하위 `gen.run` 배치를 `stale`로 전환하며, 프로젝트의 `undo`/`redo`로 직전 내용과 `stale` 상태까지 그대로 되돌린다.

### 예약 — `@cs/schedule`

에이전트가 dsh의 예약("정한 때에 이 글을 세션에 보낸다")을 다루는 기능 컴포넌트다(2-3i. 컴포넌트 열쇠 `sched`). dsh의 예약 서비스(`ctx.schedule`)를 감싼다. 예약을 실제로 돌리는 것은 dsh다. 아래는 단위 시험과 조합 시험 `tests/integration/schedule.test.ts`로 확인했다(**띄워 확인**, 2026-11-29). 상세는 `docs/archive/PLAN_2-3i.md`.

- **왜 우리 도구인가.** dsh의 예약 도구는 home의 모든 예약을 보고 고치며 삭제에 승인이 없어 우리 에이전트 프리셋에 넣지 않았다(1-4). 우리 도구는 이 프로젝트에서 우리 도구로 만든 예약만 본다. dsh의 예약에는 만든 이를 적는 칸이 없어, 소유를 프로젝트의 기록(조각 `sched`의 id 목록)으로 적는다. 예약의 내용은 베껴 두지 않고 읽을 때 dsh에서 읽는다.
- **연산은 히스토리 밖이다.** 예약은 프로젝트 밖(dsh home)에 있어 실행 취소로 되돌아가지 않는다.
- **새 세션을 여는 예약**은 이 프로젝트의 폴더와 우리 에이전트 프리셋(`comfy-studio`)으로 세션을 만든다. 에이전트가 정할 수 없다.
- **울타리**: 한 세션으로 배달되는 예약은 그 세션의 에이전트와 사용자만 고친다. 위임된 에이전트는 예약을 다루지 못한다. 에이전트의 되풀이 규칙은 한 시간에 한 번까지다. 살아 있는 예약은 프로젝트마다 50개까지다. 프로젝트를 지우면 그 예약을 멈춘다.

| 연산 | 에이전트가 부르면 | 하는 일 |
| --- | --- | --- |
| `sched.create`, `sched.update` | 바로 실행 | 예약을 만든다, 제목·글·규칙을 고치거나 멈추고 다시 켠다 |
| `sched.delete` | 제안 | 지운다 |
| `sched.list` | 읽기 | 이 프로젝트의 예약마다 상태, 규칙, 다음 때 |

### 작업 절차 — `@cs/procedures`

네 계층의 넷째다(2-4). 기능 컴포넌트의 도구를 어떤 순서로 쓸지를 적은 dsh 스킬이고, 데이터도 도구도 가지지 않는다. 아래는 조합 시험 `tests/integration/procedures.test.ts`로 확인했다(**띄워 확인**, 2026-11-29). 상세는 `docs/archive/PLAN_2-4.md`.

- 절차 하나가 스킬 하나다: `cs-generate`, `cs-write-prompts`, `cs-edit-workflow`, `cs-characters`, `cs-organise-assets`, `cs-documents`, `cs-remember`, `cs-schedules`, `cs-check-media`(2-6에서 더했다), `cs-render-blender`(2-7에서 더했다), `cs-locations-styles`·`cs-drama-directing`·`cs-shot-continuity`·`cs-timeline-editing`(8-3에서 더했다). 글은 `packages/procedures/skills/<이름>.md`(영어, 420낱말 안)이다.
- 에이전트는 스킬 목록에서 이름과 한 줄 설명("언제 읽는가")을 보고 dsh의 `skill` 도구로 본문을 읽는다.
- 도구 설명과 나눈다: 파라미터와 한도는 도구가 말하고, 절차는 순서, 단계 사이에 확인할 것, 멈추고 물을 때, 하지 말 것을 말한다.
- **절차가 부르는 도구는 실제로 있어야 한다.** 조합 시험이 글의 `cs_…` 이름을 실제 에이전트의 도구 목록과 맞춰 본다. 도구를 바꾸면 그 도구를 부르는 절차를 같이 고친다.
- 사용자가 고치는 규칙과 메모는 프리셋이다(위 "프리셋"). 절차는 코드와 같이 판이 올라가는 글이다.
- **드라마의 절차**(8-3, **띄워 확인**(절차가 부르는 도구가 실제로 있는지와 스킬의 등록), 2026-12-03. 상세는 `docs/archive/PLAN_8-3.md`): `cs-drama-directing`은 한 장면·한 회차의 전체 순서다(시놉시스 → 대본 → **사용자 확인** → 화풍과 샷 리스트 → **사용자 확인** → 레퍼런스 → 샷 → 대사 → 검수 → 원인 단계의 역할에게 재작업 → 타임라인과 내보내기). 디렉터는 단계마다 역할에게 위임하고, 범용 에이전트 하나는 같은 순서를 스스로 한다. `cs-shot-continuity`는 샷 리스트가 `continue_previous`로 적은 샷의 앞뒤다: 앞 샷의 끝을 `cs_media_view`로 보고 `cs_asset_grab_still`(`at: "last"`)의 스틸을 첫 프레임 입력으로 넣고, 끝난 뒤 경계를 `pass | minor_issue | fail`로 가른다(작업 중의 점검이고 판정의 기록이 아니다. `fail`은 `retake_of`로 한 번 다시). `cs-timeline-editing`은 타임라인의 조립과 내보내기(`stale` 클립은 묻고, 제거는 제안이고, 플레이스홀더가 남으면 내보내지 않는다), `cs-locations-styles`는 장소·화풍의 프로필과 레퍼런스, 공용 라이브러리의 가져오기·동기화다. 역할 프리셋의 페르소나가 자기 절차를 한 문장으로 가리킨다(번들의 `cordis.patch.yml`). 에이전트가 절차를 읽고 맞는 도구를 고르는지는 실제 모델이 있어야 볼 수 있고 보지 않았다(**미확인**).

### 채팅 참조 — `@cs/chat-references`와 `@cs/asset`

채팅에서 사용자가 가리킨 것(언급)과 붙인 파일(첨부)이 프로젝트의 id와 에셋이 된다(2-5). 아래는 조합 시험 `tests/integration/chat-references.test.ts`로 확인했다(**띄워 확인**, 2026-11-29). 상세는 `docs/archive/PLAN_2-5.md`.

- **언급**은 인용 `@[<보이는 글>](cs:<종류>/<id>)`다(문법은 `@cs/project/grammar`). `@cs/chat-references`가 그 스텝의 사용자 메시지에서 인용을 찾아, 사용자의 메시지 바로 뒤에 user 역할 메시지 하나(`cs-mentions`)를 넣는다: 인용마다 그것이 무엇인지 몇 줄, 그리고 나머지를 읽는 도구. 다음 턴에 다시 붙지 않는다.
- **종류마다의 설명은 주인이 한다.** 기능 컴포넌트가 `csProject.registerMentionKind({ kind, component, describe })`로 꽂는다: `asset`, `workflow`, `character`, `document`. `record`는 프로젝트 계층의 상태에서 읽는다. 모르는 종류와 없는 id는 실패가 아니라 "그런 것이 없다. 사용자에게 물어라" 한 줄이다.
- 한도: 메시지 하나에 인용 20개, 설명 하나 2,000자, 전체 12,000자. 넘친 것은 몇 개인지를 마지막 줄에 적는다.
- **첨부**: 프로젝트의 채팅에 붙인 이미지(와 확장자로 보아 이미지·영상·오디오인 파일)는 `@cs/asset`이 dsh의 첨부 저장소에서 프로젝트 폴더의 에셋 저장소로 복사하고, 사용자 이름으로 `asset.import` 하나를 돌린다(채택 상태, `surface: "chat"`). 같은 바이트는 같은 에셋 id다. 이미지는 dsh가 저장한 사본이 들어온다(줄이거나 다시 인코딩했을 수 있고 메타데이터는 남지 않는다. 원본은 에셋 화면의 올리기로 넣는다).
- **에이전트는 그 턴에 에셋 id를 안다.** 가져오기는 그 스텝의 `agent/pre-step`에서 시작하고 스텝이 끝나기를 기다린다(30초까지. 도구 호출은 끝날 때까지 기다린다). id는 프로젝트 갱신 메시지로 간다. 채팅의 첫 메시지라면 프로젝트 상태 메시지가 요약 뒤에 "이 대화의 끝난 기록 가운데 히스토리 밖의 것"으로 싣는다.
- 그 밖의 파일(압축 파일, PDF 등)은 들이지 않는다. 텍스트 문서 파일(`.md`·`.markdown`·`.txt`)은 에셋이 아니라 `@cs/document`가 문서로 들인다("프로젝트 문서"). 가져오기가 실패해도 턴은 돈다(경고만 남는다).
- 채팅 입력창의 `@` 메뉴에 우리 항목을 넣는 것은 계획 3이다. 그때까지 언급은 글로 적은 인용으로만 온다.

### 오디오 가공 — `@cs/audio-edit`

에이전트가 프로젝트의 오디오 에셋을 나누거나 속도를 맞춘다(6-0). 상태 조각과 리듀서는 없고, 출력 WAV(`pcm_s16le`)는 `@cs/asset` 리듀서 규칙 1로 검토 대기 에셋이 된다. 에셋 저장소는 `@cs/asset`에 직접 의존하지 않고 `ctx.csProject.assets()`로만 읽는다. 아래는 실제 `ffmpeg` 단위 시험(`packages/audio-edit/src/*.test.ts`)과 조합 시험 `tests/integration/media-edit.test.ts`로 확인했다(**띄워 확인**, 2026-12-02). 상세는 `docs/archive/PLAN_6-0.md`.

- **`audioedit.split`(`cs_audioedit_split`)**: `pieces`(`2..100`) 또는 `at`(1 ms 반올림 오름차순 시각 배열) 중 하나만 받는다. MP3 헤더 오차나 길이 헤더 없는 실시간 WebM을 정확히 다루기 위해 먼저 `pcm_s16le` WAV로 디코드해 길이를 재고, `pieces` 모드에서는 기존 프레임 메타데이터를 지운(`ametadata=mode=delete`) 뒤 `silencedetect`(`pauseDb` 기본 `-35` dB, `minPauseSec` 기본 `0.3` s) 결과를 `stderr`가 아닌 메타데이터 파일(`ametadata=mode=print`)로 읽어 시작과 끝(1 ms 여백)을 제외한 내부 무음 가운데 가장 긴 구간의 중간 지점을 잘라 `piece-1.wav`…로 저장한다. `background: true`·`deterministic: false`(설정 의존).
- **`audioedit.speed`(`cs_audioedit_speed`)**: `speed`(`0.5..100`) 또는 `duration_sec`(`> 0`, 디코드 길이에서 배속 역산) 중 하나만 받는다. `atempoChain`이 2배 초과 구간을 `atempo=2` 체인(`[0.5, 2.0]`)으로 쪼개 피치를 유지한 채 `speed.wav`를 만든다. `background: true`·`deterministic: true`.
- **보안·실패 처리**: `precondition`과 실행 시점에 현재 프로젝트 라이브러리(`state.components.asset`)·소유권(`created_by` 또는 프로젝트 폴더 사본)·`audio/` MIME을 검사하고, `ffmpeg`이 없으면 `OperationFailure("ffmpeg_unavailable", …)`로 기록을 실패시킨다.

### 미디어 검수 — `@cs/media`

에이전트가 프로젝트의 에셋을 본다(2-6). 상태가 없는 기능 컴포넌트이고 연산은 모두 읽기다(기록을 쓰지 않는다). 아래는 조합 시험 `tests/integration/media.test.ts`와 실제 ffmpeg으로 도는 단위 시험으로 확인했다(**띄워 확인**, 2026-11-29). 상세는 `docs/archive/PLAN_2-6.md`.

- `cs_media_inspect`: 글만 답한다. 컨테이너·영상·오디오의 사실, 앞 900초의 음량(통합 LUFS, LRA, 트루 피크)과 무음·검은 화면·정지 구간, 장면 전환, 경고. 이미지는 크기와 PNG에 든 글 조각.
- `cs_media_view`: 그림을 답한다. 이미지는 줄인 그림(`detail`, `region`), 영상은 프레임(`times` 또는 `count`, 12장까지), 오디오는 스펙트로그램과 파형.
- `cs_media_transcribe`: 받아쓰기. **받아쓰기 서버가 설정된 때만 있다**(`CS_TRANSCRIBE_BASE_URL`, `CS_TRANSCRIBE_MODEL`, 열쇠가 필요하면 그 자격 증명 참조의 이름을 `CS_TRANSCRIBE_KEY_REF`). 오디오가 그 서버로 나간다. 열쇠는 dsh의 자격 증명 저장소에서 요청마다 읽고, 글·기록·로그에 남기지 않는다.
- **그림은 에셋이 아니다.** 읽기 연산이 `images`로 돌려주면 프로젝트 계층의 에이전트 도구가 dsh의 첨부 저장소에 저장해 도구 결과에 싣는다. 그 턴의 결과에만 있고 프로젝트에 남지 않는다.
- **이 프로젝트의 에셋만 본다.** 에셋 저장소는 모든 프로젝트의 것을 답하므로, 연산이 그 프로젝트의 폴더에 사본이 있는지(또는 그 프로젝트의 기록이 만든 것인지)를 먼저 가린다.
- **명령은 전부 우리 코드가 짠다.** 에이전트는 숫자와 구간만 준다. ffmpeg의 입력 제한은 `@cs/ffmpeg`이 건다(위 "에셋").
- ffmpeg이 없으면 `inspect`는 저장소가 아는 사실만 답하고, `view`는 이미지를 그대로 싣고 영상·오디오는 거절한다.

### Blender 렌더 — `@cs/blender`

에이전트가 쓴 Blender 스크립트를 따로 떠 있는 작업 서버에서 렌더하고 결과를 에셋으로 들인다(2-7, 5-0). 통제된 움직임·구도·깊이를 생성의 입력으로 쓰는 것이 목적이다. 아래는 조합 시험 `tests/integration/blender.test.ts`(가짜 작업 서버, 그리고 `CS_TEST_BLENDER_URL`을 준 때 실제 작업 서버)로 확인했다(**띄워 확인**, 2026-11-29·2026-12-02). 작업 서버의 규약과 상세는 `docs/archive/PLAN_2-7.md`·`docs/archive/PLAN_5-0.md`.

- **스크립트는 작업 서버 안에서만 돈다.** 작업 서버는 이 저장소에 없는 HTTP 서비스이고(`CS_BLENDER_URL`), 인증이 없어 믿는 내부 네트워크에만 둔다. 격리는 그쪽의 몫이다. 주소를 주지 않으면 연산을 등록하지 않는다(도구가 없다).
- **에이전트의 렌더는 기본이 제안이다.** `blender.render`의 `agent`는 상태를 받는 함수다: 프로젝트 설정 `agent_run`(`blender.settings`, 사용자만)이 꺼져 있으면 제안, 켜져 있으면 실행. 제안인 동안 작업 서버는 아무것도 받지 않는다.
- `blender.render`(배경, 자원 `none`. 작업 서버가 스스로 줄을 세운다): 입력은 `blend`(`.blend` 파일 하나)와 `files`(스크립트가 읽을 파일, 16개까지), 인자는 `script`와 렌더 설정(프레임 범위, 크기, fps, 샘플, 출력 `mp4`·`png`, 엔진, 장치). 설정은 스크립트 뒤에 작업 서버가 강제한다. 우리 한도는 작업 서버보다 좁다(1920×1080, 480프레임, 샘플 256, `png`는 24프레임, 60분).
- **입력의 이름은 코드가 되지 못한다.** 스크립트 앞에 붙이는 머리말(`CS_FILES`, `CS_INPUTS`, `CS_NAMES`)은 값을 ASCII로만 된 JSON 하나로 실어 `json.loads`로 읽는다. 올리는 이름은 우리가 짓는다(`file-<n>.<확장자>`, `scene.blend`).
- **작업 서버가 준 것은 믿지 않는다.** 작업 id와 결과 이름은 모양을 검사한 뒤에만 주소에 쓰고 로컬 경로에는 쓰지 않는다. 리다이렉트를 따라가지 않는다. 답은 크기 한도 안에서만 읽고, 오류 글과 로그는 자르고 제어 문자를 지워 기록에 싣는다. 모델이 읽는 글에 작업 서버의 주소는 없다.
- 흐름: 만들기 → 올리기 → 시작 → 2초마다 상태 → 결과를 받아 검토 대기 에셋으로 들이기 → 작업 지우기. 끝나면(성공·실패·취소) 작업 서버의 작업을 늘 지운다. 취소는 사용자만 한다(기록의 취소). 작업 서버가 잠깐 닿지 않는 것은 60초까지 견딘다.
- `blender.status`(읽기): 작업 서버의 상태와 우리 한도, 에이전트의 렌더가 바로 도는지. `record`를 주면 돌고 있는 그 렌더의 진행.
- **재시작 뒤 이어받기**(5-0, **띄워 확인**, 2026-12-02): `blender.render`는 `resumable: true`다. 작업 서버에서 작업이 시작되면(`POST /start` 직후) `.comfy-studio/checkpoints/<기록 id>.json`에 `{ v: 1, job, started_at }`(비밀값·서버 주소·스크립트·경로 제외)을 남긴다. dsh가 내려가도 작업을 취소하지 않고(`CsBlender` 종료 시 작업 유지), 다시 뜬 dsh가 `resumeRender`(`started_at`으로 재시작 전 경과 시간 누적)로 결과를 받아 검토 대기 에셋으로 들이고 작업을 지운다. 작업 서버가 재시작 중 작업을 잃었으면 404를 받고 `worker_lost`로 끝낸다. 사용자가 실행 중 명시적으로 멈추면 작업 서버에 취소를 보내고 작업을 지운다.

### 대사 음성(TTS) — `@cs/speech`, `@cs/tts-provider`

6-1에서 외부 OpenAI 호환 TTS 서버(`/v1/audio/speech`)로 대사 음성을 합성하는 계층을 더했다(**띄워 확인**, 2026-12-02. 단위 시험·조합 시험 `tests/integration/speech.test.ts`. 상세는 `docs/archive/PLAN_6-1.md`).

- **프로바이더 (`@cs/tts-provider`, 번들 행 `cs-tts-provider`)**: `CS_TTS_BASE_URL`과 `CS_TTS_MODEL`이 모두 설정됐을 때만 카탈로그에 `{ primitive: "speech", provider: "tts", target: "default" }`를 등록한다(부분·오류 설정은 경고 후 미등록). 선택 `CS_TTS_KEY_REF`(dsh 자격 증명·환경 변수에서 매 호출마다 해석해 메모리에 두지 않고 `Authorization: Bearer`로만 전달)와 `CS_TTS_VOICES`(쉼표 구분 `id` 또는 `id:label`)를 받는다. 리다이렉트(`redirect: "error"`·3xx), JSON/텍스트 200 응답, 64 MiB 초과 응답을 거절하고, `401`/`403` 본문을 인용하지 않으며 원문·JSON 이스케이프(`\/`)·URL 인코딩 비밀값을 모든 오류와 로그에서 제거한다.
- **기능 컴포넌트 (`@cs/speech`, 서비스 `ctx.csSpeech`, 번들 행 `cs-speech`)**: `speechReducer`와 `speech.settings`(`agent: "none"`, `outsideHistory: true`)는 항상 등록해 과거 기록 재생과 설정 유지를 보장하고, `speech.voices`(`cs_speech_voices`)·`speech.synthesize`(`cs_speech_synthesize`)는 `ctx.csCatalog.whileServing(["speech"], ...)` 안에서만 등록한다(미설정 시 도구 비노출, ComfyUI 오디오 워크플로로 전환).
- **제안·실행·계보 (`speech.synthesize`)**: 기본 `agent_run: false`에서는 채팅 제안 카드(`@cs/ui-chat-cards`)로 승인을 받고 `speech.settings`로 켠 뒤 바로 실행한다. `resource: "gpu"` 및 동적 `resourceKey: "gpu:<provider>/<target>"`로 실행 자리마다 직렬화하고, `deriveInputs`로 `characters`·`source_docs` 최신 버전 계보와 선택 `reference_audio`·`retake_of`/`replace`를 연결하며 출력 오디오를 `@cs/asset` 검토 대기(`pending`) 에셋으로 들인다.

### 외부 이미지 생성 API — `@cs/image`, `@cs/image-provider`

6-1b에서 외부 OpenAI 호환 이미지 생성·편집 API(`/v1/images/generations`, `/v1/images/edits`)를 연결하는 계층을 더했다(**띄워 확인**, 2026-12-02. 단위 시험·조합 시험 `tests/integration/image.test.ts`. 상세는 `docs/archive/PLAN_6-1b.md`).

- **프로바이더 (`@cs/image-provider`, 번들 행 `cs-image-provider`)**: `CS_IMAGE_BASE_URL`과 `CS_IMAGE_MODEL`이 모두 설정됐을 때만 카탈로그에 `{ primitive: "image", provider: "image-api", target: "default" }`를 등록한다(부분·오류·사용자정보/쿼리 포함 URL 설정은 경고 후 미등록). 선택 `CS_IMAGE_KEY_REF`(매 호출 해석해 `Authorization: Bearer` 전달)·`CS_IMAGE_MODELS`·`CS_IMAGE_SUPPORTS_EDIT`를 받는다. `/v1/images/*` 요청은 `redirect: "error"`로 리다이렉트를 막고, 응답 `url`과 리다이렉트 홉마다 DNS를 해석해 루프백·링크-로컬·미지정·사설 IP(및 IPv4 매핑 IPv6)를 연결 전에 거부한 뒤 검증된 IP에 소켓을 고정(`fetchPinnedGet`)하며, 다른 출처(`origin`)에서는 `Authorization` 헤더를 떼고 PNG/JPEG/WebP 매직 바이트·64 MiB 상한·`401`/`403` 본문 억제·원문/이스케이프/URL 인코딩 비밀값 및 서명 쿼리(`?…`) 스크러빙을 수행한다.
- **기능 컴포넌트 (`@cs/image`, 서비스 `ctx.csImage`, 번들 행 `cs-image`)**: `imageReducer`와 `image.settings`(`agent: "none"`, `outsideHistory: true`)는 항상 등록해 과거 기록 재생과 설정 유지를 보장하고, `image.targets`(`cs_image_targets`)·`image.generate`(`cs_image_generate`)는 `ctx.csCatalog.whileServing(["image"], ...)` 안에서만 등록한다(미설정 시 도구 비노출, ComfyUI 워크플로 사용).
- **제안·실행·계보 (`image.generate`)**: 기본 `agent_run: false`에서는 `@cs/ui-chat-cards` 한국어 요약 카드(`프롬프트`·`모델`·`크기` 등)로 승인을 받고 `image.settings`로 켠 뒤 바로 실행한다. `resource: "gpu"`·`resourceKey: "gpu:<provider>/<target>"`로 실행 자리마다 직렬화하고, `deriveInputs`로 `characters`·`locations`·`styles`·`source_docs` 4종 최신 버전 계보와 편집용 `inputs.images`·PNG `inputs.mask`·`retake_of`/`replace`를 연결하며 `b64_json` 또는 다운로드 이미지를 `@cs/asset` 검토 대기(`pending`) 에셋으로 들인다.

### 멀티트랙 타임라인 — `@cs/timeline`

6-2에서 DreamVerse `@dv/timeline`을 `@cs/timeline`(서비스 `ctx.csTimeline`, 번들 행 `cs-timeline`, 클라이언트 안전 진입점 `@cs/timeline/types`)으로 이식·보강했다(**띄워 확인**, 2026-12-03. 실제 `ffmpeg` 단위 시험·조합 시험 `tests/integration/timeline.test.ts`. 상세는 `docs/archive/PLAN_6-2.md`).

- **상태·연산(25종)**: 다중 비디오 트랙(`0`번 최상단)·사운드 트랙(`track_order`, 이름, 음소거 `timeline.mute`, `-40~0 dB` `timeline.volume`), 클립(`cl<N>`) 및 사운드(`sd<N>`) 추가·이동·트림·분할·교체·제거, 자막 트랙(`subtitles`, `timeline.subtitle_set`/`timeline.subtitle_clear`, SubRip `.srt` 포맷), 제거 연산 5종(`timeline.delete`, `clip_remove`, `sound_remove`, `video_track_remove`, `sound_track_remove` — 모두 `agent: "propose"`, `@cs/ui-chat-cards` 한국어 카드)을 제공한다. `create`/`update`/`clip_add`/`clip_replace`는 `inputs.clip`과 `pendingInputRoles: ["clip"]`으로 미완료 렌더 플레이스홀더를 받고, `clipStaleBy`/`soundStaleBy`로 상위 `supersedes`/`stale` 변경을 `agentSummary`와 `cs:timeline/<id>` 멘션에 반영한다.
- **에피소드 내보내기(`timeline.export`, 배경 `resource: "cpu"`)**: `precondition`에서 플레이스홀더(`asset === null`)를 `input_not_ready`로 거절하고, `deriveInputs`로 클립·유효 사운드 자산의 `stale` 계보를 잇는다. `@cs/ffmpeg` 샌드박스 규칙(`-f concat`·`-f lavfi`·`movie`/`amovie` 미사용)에 맞춰 흑백 캔버스(`color`), 무음 패드(`anullsrc`), 짝수 프레임 반올림(`scale`/`pad`), 다중 트랙 `overlay`·하위 트랙 오디오 더킹, 48 kHz 스테레오 AAC 믹스 및 선택 자막 번인(`subtitles=subs.srt`)을 수행해 MP4와 `.srt` 에셋을 출력한다.
- **표지 요약·ZIP 연동**: `@cs/api` `summarizeProject`(`GET /api/cs/projects/summary[?timeline=…]`)가 선택한 타임라인의 첫 유효 클립(`video/*` 또는 `image/*`)을 프로젝트 표지로 우선 고르고, `@cs/export`의 `timelineExporter`가 `timelines/<이름>.mp4` 및 `<이름>.srt`를 내보내기 ZIP에 싣는다.

### 캔버스 — `@cs/canvas`

7-2에서 DreamVerse `@dv/canvas`를 `@cs/canvas`(서비스 `ctx.csCanvas`, 번들 행 `cs-canvas`, 클라이언트 안전 진입점 `@cs/canvas/types`)로 이식·보강했다(**띄워 확인**, 2026-12-03. 단위 시험·조합 시험 `tests/integration/canvas.test.ts`. 상세는 `docs/archive/PLAN_7-2.md`).

- **의존 역전 등록**: `CsCanvas`는 다른 기능 컴포넌트의 연산 이름을 직접 알지 않고 `registerMaker`, `registerPlaceable`, `registerAssetDeleter`로 역전 등록을 받는다. `document`, `character`, `location`, `style`, `asset`, `generation`, `image`, `blender`, `speech`, `timeline` 10개 패키지가 `ctx.inject(["csCanvas"], ...)`에서 생산자/배치 대상/삭제 정리 규칙을 등록한다.
- **리듀서(`canvasReducer`)·연산(4종)**: 열 기반 자동 초기 배치(`freeRow`, 선언 크기 회피), `based_on` 재실행 버전 묶기(`v1..vn`), 상태 엔티티 후속 편집 동일 노드 버전 병합, 엔티티/에셋 삭제 시 캔버스 노드 정리, 배치 에셋 `mentions` 및 `agentSummary`(`{ canvas, canvas_more? }`)를 계산한다. `canvas.place`·`canvas.node_position`·`canvas.node_rename`(자체 `renameOperation`을 가진 엔티티 제외)은 `agent: "run"`, `canvas.node_remove`는 `agent: "propose"`(채팅 제안 카드 승인 후 실행)다.

### 검수 판정 — `@cs/review`

8-0에서 만들었다(컴포넌트 열쇠 `review`, 번들 행 `cs-review`). 검수하는 에이전트가 결과물을 기준 문서와 대조한 판정을 구조화된 기록으로 남기는 기능 컴포넌트다. 아래는 단위 시험과 가짜 LLM을 붙인 조합 시험 `tests/integration/review.test.ts`로 확인했다(**띄워 확인**, 2026-12-03). 상세는 `docs/archive/PLAN_8-0.md`.

- **판정**: 대상마다 `pass`·`fail`·`needs_human`과 이슈(심각도 `critical`·`major`·`minor`, 분류, 내용, 고칠 점, **원인 단계** `story`·`direction`·`production`). `fail`은 이슈가 하나 이상, `pass`는 없어야 한다. 전체 판정은 에이전트가 적지 않고 항목에서 계산한다(`fail`이 있으면 `fail`, 아니면 `needs_human`이 있으면 `needs_human`, 아니면 `pass`).
- **대상은 글 하나다**: `cs:<종류>/<id>` 참조(채팅 참조의 문법) 또는 자유 글("샷 3"). 참조 꼴이면 프로젝트 계층으로만 검사한다: `record`는 지금 위치까지의 기록, 그 밖의 종류는 `ctx.csProject.listMentionKinds()`·`describeMention`(모르는 종류와 없는 id는 거절한다). 다른 기능 컴포넌트를 가져오지 않는다.
- **기록은 히스토리 밖이다**(`outsideHistory: true`. Claude가 고른 기본값). 판정은 프로젝트의 내용이 아니라 내용에 대한 판단이라, 실행 취소로 작업을 되돌려도 판정과 미해결 반려는 남는다.
- **대상마다 마지막 판정이 지금 판정이다.** 조각 `review`는 최근 검수 200개(`reviews`)와 대상의 열쇠(`t:` + NFC·trim·소문자. 접두사는 `__proto__` 같은 자유 글 대상이 `Object.prototype`의 멤버를 가리키지 않게 한다) → 지금 판정(`targets`)이다. **반려는 두 가지로만 풀린다**: 같은 대상을 다시 검수한 새 판정, 또는 `review.resolve`(에이전트가 부르면 제안이고 사용자는 카드에서 바로 한다: 작업한 역할이 자기 반려를 스스로 지우지 못한다).
- **요약**(`agentSummary`): 미해결 반려를 원인 단계별로(`open_review_issues`: 단계마다 10개까지와 `more`), 사람 확인 대상(`needs_human_reviews`). 비어 있으면 열쇠를 내지 않는다. `@cs/review/types`의 순수 함수 `openIssueTargets(slice)`가 같은 것을 주고 8-1의 단계 가드가 쓴다.
- **검수 항목은 낸 세션을 싣는다**(8-3): 조각의 `reviews[]`에 `session`과, 위임된 세션이 낸 검수라면 `parent_session`이 있다(기록의 출처에서 온다). 화면이 읽는 칸이고, 에이전트의 `review.list`는 싣지 않는다.

| 연산 | 에이전트가 부르면 | 하는 일 |
| --- | --- | --- |
| `review.submit` | 바로 실행 | 판정을 기록하고 대상마다 지금 판정을 바꾼다 |
| `review.resolve` | 제안 | 미해결 판정(`fail`·`needs_human`)의 대상을 풀린 것으로 표시한다. 미해결이 아닌 대상은 거절한다 |
| `review.list` | 읽기 | 미해결 대상을 원인 단계별로(고칠 점 포함), 사람 확인 대상, 최근 검수 20개 |

### 역할과 호출 가드 — `@cs/roles`

8-1에서 만들었다(번들 행 `cs-roles`). 드라마 제작 팀의 다섯 역할이 어느 에이전트 프리셋인지의 표와, 역할에 맞지 않는 호출을 막는 규칙을 가진 호스트 플러그인이다. 도구도 데이터도 없다. 아래는 단위 시험과 가짜 LLM의 멀티턴 위임 조합 시험 `tests/integration/roles.test.ts`·`preset.test.ts`로 확인했다(**띄워 확인**, 2026-12-03). 실제 모델이 역할을 맞게 고르고 거절 문장을 읽고 따르는지는 보지 않았다(**미확인**). 상세는 `docs/archive/PLAN_8-1.md`.

| 프리셋 | 역할 | 맡는 일 | 위임 도구 |
| --- | --- | --- | --- |
| `comfy-studio` | 없음(스튜디오 범용) | 지금까지처럼 혼자 전부. 아래 규칙이 걸리지 않는다. 새 채팅의 기본 | `subagent`(자식은 같은 프리셋) |
| `cs-director` | 디렉터 | 이야기 → 사용자 확인 → 연출 → 사용자 확인 → 제작 → 검수 → 원인 단계의 역할에게 재작업을 지휘 | `subagent`(`agent_preset`으로 아래 넷 가운데 고른다), `list_subagent_models` |
| `cs-writer` | 작가(`story`) | 시놉시스, 캐릭터·장소의 제안, 회차 대본 | 없음 |
| `cs-planner` | 연출자(`direction`) | 화풍, 씬·샷 리스트 | 없음 |
| `cs-producer` | 제작 작업자(`production`) | 워크플로 실행, 연속 샷, 외부 이미지, Blender, 대사 음성, 타임라인 | 없음 |
| `cs-reviewer` | 검수자 | 결과물을 기준 문서와 대조해 `cs_review_submit` | 없음 |

- **여섯 프리셋 모두 셸과 파일 도구가 없다.** 역할 프리셋은 `comfy-studio`와 같은 행 구성에서 페르소나만 다르다(`packages/bundle/cordis.patch.yml`). 페르소나는 역할의 일, 하지 않을 일(가드가 거절하는 호출), 끝낼 때 돌려줄 보고를 적는다. 프리셋 id의 한 곳은 `@cs/roles/types`(`GENERAL_PRESET`, `ROLE_PRESETS`, `CS_AGENT_PRESETS`)이고 브라우저도 읽는다.
- **규칙 셋**(`guard.ts`의 순수 함수 `refuseCall`. 연산의 이름이 아니라 연산이 선언한 `pipelineStage`를 본다. 역할 프리셋의 세션에만 걸리고, 범용 프리셋과 dsh의 프리셋 세션에는 걸리지 않는다):
  1. 만드는 연산(`production`: `gen.run`·`image.generate`·`blender.render`·`speech.synthesize`)은 제작 작업자와 디렉터만 부른다.
  2. 판정의 기록(`review`: `review.submit`)은 검수자만 부른다. 만든 역할도 디렉터도 자기 결과를 통과시키지 못한다.
  3. **단계 보류**: `story`나 `direction`이 원인인 미해결 반려가 있으면(`@cs/review/types`의 `openIssueTargets`) 만드는 연산을 거절한다(디렉터 포함). 문장은 대상과 원인 단계, 고칠 역할을 적고, 검수자의 재검수 통과나 사용자의 "해결됨으로 표시"로 풀린다고 알린다.
- **디렉터의 위임**: `tool-subagent`의 `allowedAgentPresets`가 네 역할이고 `modelSelection`·`modelDiscovery`를 켰다. 기본 프리셋(`agentPreset`)은 두지 않았다: `agent_preset` 없이 띄운 자식은 디렉터 프리셋으로 돌므로 페르소나가 늘 역할을 적게 한다. **다른 모델로 위임하려면 사용자가 dsh 설정의 서브에이전트 모델 선택을 켜고 허용 모델을 적어야 한다**(없으면 자식은 부모의 모델로 돈다. **소스 확인**).
- 의존은 한 방향이다: `@cs/roles` → `@cs/project`(가드 자리), `@cs/review/types`(미해결 반려).

### 내보내기와 백업 — `@cs/export`

프로젝트를 파일로 꺼내는 두 길이다(2-8). 둘 다 로그인한 사용자의 화면용 라우트이고 에이전트 도구가 아니다. 읽기만 한다. 아래는 조합 시험 `tests/integration/export.test.ts`로 확인했다(**띄워 확인**, 2026-11-29). 상세는 `docs/archive/PLAN_2-8.md`.

- **내보내기**(`GET /api/cs/export?project=…`): 사람이 읽는 파일의 ZIP이다. 기능 컴포넌트가 자기 것을 내놓는다(`csProject.registerExporter`. 폴더 하나에 주인 하나): `assets/<라이브러리 폴더>/<이름>`(채택한 것만), `workflows/<이름>.json`(API 형식의 그래프), `documents/<이름>.md`와 `documents/links.md`, `characters/<이름>/profile.md`와 레퍼런스 이미지, `locations/<이름>/profile.md`와 레퍼런스 이미지, `styles/<이름>/profile.md`와 레퍼런스 이미지, `timelines/<이름>.mp4`와 `<이름>.srt`. 마지막 항목 `manifest.json`이 폴더마다의 수와 빠진 파일(`missing`)을 적는다. 한 컴포넌트가 실패하면 그 몫만 비고(`error`) 나머지는 나간다. `POST`에 `{ project, assets }`를 주면 고른 에셋만이다(500개까지).
- **백업**(`GET /api/cs/backup?project=…`): 프로젝트의 `.comfy-studio/` 폴더 그대로의 ZIP이다(기록, `line.json`, 에셋 색인, 객체). 썸네일과 쓰다 만 파일은 뺀다. 기록과 색인은 마지막 온전한 줄까지만 싣는다. 빈 폴더에 풀어 그 폴더를 dsh의 작업공간으로 열면 프로젝트다(프로젝트 계층에서 확인. 우리 화면에 폴더를 여는 길은 아직 없다).
- **ZIP은 직접 쓴다**(`zip.ts`. 의존성 없음): 스트림, 무압축, 데이터 디스크립터, UTF-8 이름, ZIP64. 파일을 통째로 메모리에 올리지 않고, 받는 쪽이 읽는 만큼만 다음 항목을 연다. 이름은 쓰는 쪽이 안전하게 고친다(`..`, 역슬래시, 제어 문자, Windows의 장치 이름, 대소문자만 다른 겹침, 이름이 같은 파일과 폴더). 내놓은 항목은 자기 폴더 밖으로 나가지 못한다. 겹치는 파일 이름은 쓰는 쪽이 번호를 붙이고, 폴더 하나가 물건 하나인 자리(캐릭터, 역할, 라이브러리의 폴더)는 내놓는 쪽이 겹치지 않는 이름을 준다(`@cs/project/export-names`).

### 스토리지 — `@cs/storage`

프로젝트의 `.comfy-studio/` 폴더를 S3 호환 버킷에 같은 모양으로 올린다(2-8). **S3는 복제본이고 로컬 폴더가 원본이다.** 단위 시험은 서명을 검증하는 가짜 S3 서버로 본다. 실제 S3 서비스로는 확인하지 못했다(**미확인**, 2026-11-29).

- 설정은 환경 변수다: `CS_S3_ENDPOINT`와 `CS_S3_BUCKET`이 있어야 켜지고, `CS_S3_REGION`, `CS_S3_PREFIX`, `CS_S3_PATH_STYLE=1`, 두 열쇠의 자격 증명 참조 이름 `CS_S3_ACCESS_KEY_REF`·`CS_S3_SECRET_KEY_REF`. 열쇠는 dsh의 자격 증명 저장소에서 요청마다 읽고 글·작업 상태·로그·응답에 남기지 않는다(오류의 글은 서비스의 답과 설정된 참조 이름을 옮기지 않는다).
- 원격의 열쇠는 `<접두사>/<프로젝트 id>/<.comfy-studio 아래의 경로>`다. 어떤 S3 도구로도 폴더로 되받을 수 있다.
- **복제 작업**(`POST /api/cs/storage/mirror`. 사용자가 시작한다): 객체(이름이 SHA-256)는 `HEAD`로 같은 크기가 있으면 건너뛰고 없으면 올린다. 그다음 색인, 기록, `line.json`을 차례로 올린다(기록과 색인은 마지막 온전한 줄까지). 객체가 하나라도 실패하면 그 셋은 보내지 않고, 셋 가운데 하나가 실패하면 그 뒤의 것도 보내지 않는다: 복제본은 앞선 온전한 상태로 남고 다시 돌리면 이어진다. 5 GiB를 넘는 객체는 보내지 않고(요청 하나의 한도. 멀티파트 올리기는 없다) 실패 목록에 적되 기록을 붙잡지 않는다. 파일 올리기에는 전체 시간 한도가 없고 바이트가 나가지 않은 채 2분이 지나면 그만둔다. 잇따라 8개가 실패하면 작업을 멈춘다. 프로젝트마다 하나씩 돌고, 상태는 메모리에만 있다(`GET /api/cs/storage`).
- **지우지 않는다.** 로컬의 파일을 쓰거나 옮기거나 지우지 않고, 원격에서는 상태 확인(`POST /api/cs/storage/check`)이 쓴 시험 객체만 지운다.
- 끝점은 `https`여야 한다(로컬 주소만 `http`를 받는다). 리다이렉트는 따라가지 않는다. IP나 로컬 이름의 끝점은 path-style로만 쓴다.

### 서버 등록 — `@cs/comfy-servers`

4-1에서 만들었다(2026-11-30). 사용자가 등록한 ComfyUI 서버의 목록과 그 키를 맡는 호스트 플러그인이다(번들 행 `cs-comfy-servers`). 서버는 프로젝트에 속하지 않는다. 네 계층의 밖이고, 아는 것은 `@cs/comfy`와 dsh뿐이다(프로젝트 계층과 카탈로그를 모른다. 카탈로그에 서버를 실행 자리로 등록하는 것은 생성 프로바이더 `@cs/comfy-provider`다). 아래는 단위 시험과 조합 시험 `tests/integration/comfy-servers.test.ts`로 확인했다(**띄워 확인**, 시험이 띄운 가짜 ComfyUI 서버, 2026-11-30). 실제 local ComfyUI 서버로는 등록, 연결 테스트, 모델 폴더와 파일의 목록을 돌렸다(**띄워 확인**, 2026-11-30. `CS_TEST_COMFY_URL`을 준 때만 도는 시험). 상세는 `docs/archive/PLAN_4-1.md`.

- **목록은 dsh home의 저장소 도메인 `cs_comfy_servers`에 있다**(사용자가 정함, 2026-11-30. `$DSH_HOME/storages/cs_comfy_servers/servers/<id>.json`, 서버 하나가 파일 하나). 레코드는 id, 이름, 종류(`local`·`cloud`·`runpod`·`modal`), 주소, RunPod의 볼륨(끝점·지역·버킷), 만든 때와 고친 때다. **비밀값은 레코드에 없다.**
- **비밀값은 dsh 자격 증명 저장소에 있다.** 종류마다 자리가 정해져 있다: 로컬은 키(없어도 된다), 클라우드는 키, RunPod는 키와 볼륨 열쇠 둘, Modal은 토큰. 이름은 `CS_COMFY_<서버 id>_<자리>`다. 값은 `$DSH_HOME/.credentials.yaml`에만 남고, 답에는 자리마다 설정됐는지만 실린다. **등록부는 자기가 저장한 값만 쓴다**: 자격 증명 저장소가 자기 파일의 값이라고 답한 것(`source: "file"`)만 인정하고, 같은 이름의 환경 변수나 `.env`에서 온 값은 목록에서도 연결에서도 쓰지 않는다(지워도 되살아나는 값이라 아래의 "출처에 묶는다"를 깬다).
- **키는 받은 출처에 묶인다.** 서버의 종류가 바뀌거나 주소의 출처(스킴·호스트·포트)가 바뀌면 저장된 키는 따라가지 않는다: 저장할 때 지우고, 꼭 있어야 하는 키면 같은 저장에서 다시 받는다. 저장 전의 연결 테스트도 출처가 같을 때만 저장된 키를 쓴다. 경로만 바뀐 것(RunPod의 다른 엔드포인트 id, Modal의 다른 프로필)은 그대로 둔다.
- **쓰는 순서**: 레코드와 자격 증명 저장소 사이에는 트랜잭션이 없다. 고칠 때는 사라지거나 바뀌는 키를 먼저 지우고, 레코드를 쓰고, 새 키를 쓴다. 중간에 실패하면 서버에 키가 덜 남을 뿐 다른 주소의 키가 붙어 있는 일은 없고, 같은 저장을 다시 하면 고쳐진다. 지울 때는 키를 먼저 지우고 레코드를 지운다. 쓰기는 한 번에 하나씩 돈다(이름 겹침과 개수 한도의 검사가 같이 통과하지 않게).
- **화면용 라우트**(`/api/cs/comfy-server/…`, `SERVER_ROUTES`): 목록, 저장(만들기·고치기), 지우기, 연결 테스트(저장된 서버 또는 저장하기 전의 값), 모델 폴더와 폴더의 파일 목록. 로그인한 화면만 닿는다. **에이전트 도구와 프로젝트 연산은 없다**(서버의 등록·수정·삭제와 키는 사용자만 다룬다. 서버를 읽는 에이전트 도구는 워크플로 기능 컴포넌트가 카탈로그 항목의 조회로 준다(4-4, 위 "서버 조회"). 사용자가 정함, 2026-11-30).
- **연결 테스트**는 `ComfyBackend.systemStats()` 하나이고 큐에 아무것도 넣지 않는다. 실패는 거절이 아니라 답이다(`ok: false`와 한 문장). **모델 목록**은 저장하지 않고 부를 때마다 서버에서 읽는다(목록이 있는 종류만. 지금은 `local`).
- **서버가 한 말은 걸러서 싣는다.** 실패의 글, 버전, 장치와 파일의 이름은 그 호출에 쓰인 비밀값(그대로, JSON·URL·base64로 바뀐 모양)을 지우고 길이를 자른 뒤에 답에 싣는다. 로그도 같다.
- **키를 실은 요청은 리다이렉트를 따라가지 않는다**(`@cs/comfy`의 클라이언트를 고쳤다). `fetch`는 다른 출처로 리다이렉트될 때 `Authorization`만 떼고 `X-API-Key`·`Modal-Key` 같은 머리와 307의 본문은 그대로 보낸다(**띄워 확인**, Node 24).
- **서비스 `ctx.csComfyServers`**: `list()`, `get(id)`, `backend(id)`(비밀값을 그때 풀어 종류에 맞는 `ComfyBackend`를 만든다. 값을 쥐고 있지 않는다), `onChanged(listener)`. 4-2가 쓴다.
- **실행 자리가 되는 종류**(4-3, 2026-11-30): 타입 모듈의 `RUNNABLE_SERVER_KINDS`(`local`, `cloud`, `modal`)가 한 곳이다. 생성 프로바이더의 `RUNNABLE_KINDS`와 설정 화면이 이것을 읽는다(타입 모듈은 브라우저와 나눠 쓴다). 등록부는 여전히 네 종류를 다 받는다: RunPod 서버도 저장되고 연결 테스트가 되지만 실행 자리가 아니다(사용자가 정함, 2026-11-30).
- **계열 지정**(7-4, **띄워 확인**, 조합 시험 `comfy-servers.test.ts`·`model-family.test.ts`, 2026-12-03): 사용자가 모델 파일의 계열을 직접 정해 두는 자리다. 지정은 그 서버의 파일 이름에 속한다(기존 앱의 규칙). 둘째 저장소 도메인 `cs_comfy_model_families`에 서버 하나가 레코드 하나(`$DSH_HOME/storages/cs_comfy_model_families/families/<서버 id>.json`, `{ declared: [{ folder, file, family }] }`)이고 서버마다 2000개까지다. 계열이 있는 폴더(`checkpoints`·`diffusion_models`·`loras`)의 파일만 받고, 파일 이름은 한 줄·1000자 이내인지 검사한 뒤 저장한다(경로로 쓰지 않는다). 서버를 지우면 그 레코드도 지우고, 지우기가 실패해 남은 레코드는 다음에 뜰 때 정리한다. 라우트는 `POST /api/cs/comfy-server/family`(`family: null`이면 지정을 지운다)이고, 모델 목록의 답은 계열이 있는 폴더에서 파일마다의 계열(`families`: 지정 → 파일 이름. 메타데이터는 읽지 않는다)과 고를 수 있는 계열(`choices`)을 같이 싣는다. 서비스는 `declaredFamily(id, folder, file)`·`declareFamily(id, folder, file, family)`이고 생성 프로바이더가 카탈로그 항목의 `declaredModelFamily`·`declareModelFamily`로 내놓는다(서버를 부르지 않는다).

### 모델 로그인 — `@cs/sign-in`

3-7에서 만들었다(2026-12-01. 번들 행 `cs-sign-in`). dsh의 인증 흐름(`ctx.authorization`)을 우리 설정 화면에 내놓는 호스트 플러그인이다. 인증 흐름은 다른 플러그인(LLM 프로바이더 어댑터 등)이 "사람과 말을 주고받아 자격 증명을 얻는 길"로 등록한 것이다: 페이지를 열게 하고, 코드를 보여 주고, 코드나 돌아온 주소를 붙여 넣게 한다. dsh 0.2.2-rc.5의 화면은 이 흐름을 시작하지 못한다(`docs/DSH.md` "인증 흐름을 플러그인에서 부르기"). 서버 등록과 같이 네 계층의 밖이고 프로젝트에 속하지 않는다. 아래는 단위 시험과 조합 시험 `tests/integration/sign-in.test.ts`로 확인했다(**띄워 확인**, 시험용 플러그인이 등록한 가짜 흐름, 2026-12-01). 실제 프로바이더의 흐름 둘은 화면에서 사람이 넣을 단계(고르기, 로그인 페이지 링크, 기기 코드, 코드 붙여넣기 입력)까지 가는 것을 봤고(**띄워 확인**, 같은 날), 실제 계정으로 로그인을 끝내는 것과 그 기록으로 모델 요청이 되는 것은 보지 못했다(**미확인**. 사용자의 계정이 있어야 한다). 상세는 `docs/archive/PLAN_3-7.md`.

- **어느 흐름을 내놓는지는 설정이 정한다.** 행의 설정 `flows`(`CS_SIGN_IN_FLOWS`)는 쉼표로 이은 자격 증명 키(`<scope>/<id>`)의 목록이다. 주지 않으면 아무 흐름도 내놓지 않고 화면에 절이 없다. 목록에 있고 지금 등록된 흐름만 내놓고, 목록 밖의 키로 온 요청은 `unknown_flow`로 거절한다. 흐름과 방법의 이름은 흐름이 준 것을 쓰고 우리 코드에 프로바이더의 이름이 없다(이 저장소는 그 이름을 적지 않는다. `AGENTS.md`).
- **시도는 호스트 메모리에 있다.** dsh의 약속은 "시도는 시작한 화면만 보고, 새로고침하면 버려진다"다. 우리는 시도의 상태(알림 마지막 20개, 답을 기다리는 프롬프트, 끝난 모양)를 호스트가 들고 화면이 읽어 간다. 그래서 화면을 다시 열어도 같은 시도가 이어진다. 키 하나에 시도 하나이고, 수명은 15분, 끝난 시도는 5분 동안 읽힌다. 플러그인이 내려가면 도는 시도를 거둔다. dsh를 다시 띄우면 시도는 사라진다(자격 증명 기록은 남는다).
- **프롬프트 셋**: 고르기(`select`), 글(`text`), 비밀(`secret`). 사용자의 취소는 요청의 `signal`을 거두고 기다리던 프롬프트를 dsh의 `AuthorizationDeclinedError`로 거절한다. 흐름이 자기 프롬프트를 거두면(브라우저 콜백이 먼저 왔다) 그 프롬프트만 치운다.
- **사용자가 넣은 답은 흐름에 넘기는 것 말고는 쓰지 않는다.** 응답과 로그에 싣지 않고 시도가 끝나면 잊는다. 도는 동안에는 흐름이 낸 글에서 지울 값으로만 들고 있다. 실패의 글은 넣은 답(그대로, URL·JSON으로 바뀐 모양)과 토큰처럼 생긴 긴 덩어리를 지우고 한 줄 300자로 자른 것만 화면과 로그로 간다.
- **흐름이 준 글은 다듬어 싣는다.** 한 줄로 만들고 자른다. 알림의 주소는 `https:`일 때만, 코드는 한 줄 64자 안일 때만 싣는다.
- **자격 증명은 dsh 자격 증명 저장소의 기록이다.** 흐름이 쓰고, 우리는 값을 읽지 않는다: 로그인돼 있는지는 `describeRecord(키).configured`로 안다. 로그아웃은 `deleteRecord(키)`다(발급한 쪽에는 알리지 않는다).
- **화면용 라우트**(`/api/cs/sign-in/…`, `SIGN_IN_ROUTES`): 흐름 목록, 시작, 시도 읽기, 답하기, 취소, 로그아웃. 로그인한 화면만 닿는다. **에이전트 도구와 프로젝트 연산은 없다**(로그인과 로그아웃은 사용자만 한다). 이벤트 스트림을 쓰지 않는다: 화면이 도는 시도를 1초마다 읽는다.

### 생성 프로바이더 — `@cs/comfy-provider`

4-2에서 만들었다(2026-11-30). 등록된 ComfyUI 서버를 카탈로그의 `graph` 항목으로 내놓고 그 서버에서 그래프를 돌리는 호스트 플러그인이다(번들 행 `cs-comfy-provider`. `inject`는 `csCatalog`와 `csComfyServers`). 아래는 단위 시험(메모리 안의 가짜 `ComfyBackend`)과 조합 시험 `tests/integration/comfy-provider.test.ts`(시험이 띄운 가짜 ComfyUI 서버)로 확인했다(**띄워 확인**, 2026-11-30). 실제 local ComfyUI 서버로는 모델이 필요 없는 그래프 하나를 돌렸다(같은 시험의 `CS_TEST_COMFY_URL`을 준 때만 도는 경우). 샘플러의 단계 진행은 가짜 서버로만 봤다. 설계는 `docs/archive/PLAN_4-2.md`다.

- **등록.** 실행 자리가 되는 종류(`RUNNABLE_KINDS` = 등록부의 `RUNNABLE_SERVER_KINDS`: `local`, `cloud`, `modal`. 4-3)의 서버마다 항목 하나다. RunPod 서버는 항목이 되지 않는다. 열쇠는 `{ primitive: "graph", provider: "comfy", target: <서버 id> }`다. 등록부가 바뀌면(`csComfyServers.onChanged`) 목록을 다시 읽어 맞춘다: 이름·종류·주소가 바뀐 서버는 빼고 다시 등록하고, 키만 바뀐 서버는 항목을 두고 캐시만 버린다. 실행 자리가 하나도 없으면 카탈로그가 비고 생성 연산(`gen.run`, 도구 `cs_gen_run`)이 없다.
- **`facts()`**는 `{ label: 서버 이름, kind, system }`이고 `system`은 서버가 답한 버전과 장치다. 15초 동안 캐시한다.
- **`validate()`는 서버를 기다리지 않는다.** 가진 노드 카탈로그(5분 안에 받은 것)가 있으면 그것으로 그래프를 검사해 오류만 돌려주고, 없으면 구조만 보고 뒤에서 카탈로그를 받아 둔다. 미디어 입력이 들어갈 자리의 리터럴은 판단하지 않는다. 계열에 어긋나는 값의 경고는 여기서 내지 않는다: 막지 않는 경고라 `gen.run`이 워크플로 기능 컴포넌트에 물어 보고에 싣는다(4-4, 위 "생성").
- **실행은 한 곳에서 한다**(기존 규칙). 미디어 입력을 올리고(이름은 에셋 id에서 만든 `cs_<id 앞 16자>.<확장자>`, 512 MB까지, 다시 인코딩하지 않으며 `overwrite: true`로 올린다. 프로젝트 폴더 파일이 있으면 `openAsBlob`, 없으면 버퍼 뷰 `Blob`으로 바이트를 복사하지 않는다. 5-0) → 그래프의 복사본에 올린 이름을 써넣고 → 제출하고 → 따라가고 → 출력을 받아 부르는 쪽의 폴더에 쓴다. 받은 그래프는 바꾸지 않는다.
- **완료 판정은 폴링이다**(기존 규칙). 1초에서 시작해 60초에 걸쳐 3초까지 늘린다. 서버의 WebSocket은 진행(`progress` 이벤트)과 "지금 폴링하라"는 신호만 준다: 열리지 않거나 끊겨도 실행은 끝까지 간다. 폴링이 실패하면 5초마다 다시 하고, 15분 동안 이어서 실패하면 실행을 실패로 끝낸다.
- **거절**(`RequestRejected`, 기록은 `not_queued`)은 서버가 그래프를 실행하지 않고 돌려보낸 때다: 제출에 400으로 답한 때, 그리고 일부 출력 노드만 검증에 실패해 서버가 200으로 답하며 나머지를 큐에 넣은 때다. 뒤의 경우는 큐에 들어간 부분을 걷어낸 뒤에 거절한다(노드 하나라도 검증에 실패한 그래프는 통째로 거절이다). 닿지 못한 것은 거절이 아니라 실패다.
- **중지.** 서버에 취소를 한 번 보낸다. 큐에서 빠졌으면 거절하고, 이미 끝났으면 출력과 `done`까지 낸다. 실행 중이었으면 서버의 끝 상태를 30초까지 기다린다(성공으로 끝났으면 출력을 살리고, 아니면 거절한다). 순회를 일찍 그만두면 끝나지 않은 실행에 취소를 보내고 기다리지 않는다.
- **출력.** 저장된 출력이 하나라도 있으면 임시 출력은 내지 않는다. 파일 하나를 받지 못하면 그것만 빼고 로그에 적으며, 전부 받지 못한 때만 실행이 실패한다. 파일 하나는 512 MB까지다.
- **글에 비밀값이 없다.** 사실, 문제, 거절 사유, 오류의 글은 그 서버의 비밀값을 지우고(`csComfyServers.open(id)`가 주는 `scrub`) 1,000자로 자른다. 프로바이더는 키를 받지 않는다.
- **실행 중에 서버가 등록부에서 빠지면** 그 실행은 이미 쥔 백엔드로 끝까지 간다. 같은 실행 자리(`gpu:<provider>/<target>`)에서는 기본적으로 한 번에 하나씩만 돌고(스케줄러의 `gpuPerTargetConcurrency`), 서로 다른 실행 자리는 전체 상한(`gpuTotalConcurrency`) 안에서 병렬로 돈다.
- **서버 조회**(`nodeCatalog`, `listModelFiles`, `modelFileMetadata`, `listRuns`)는 백엔드에 그 메서드가 있는 종류의 항목에만 있다. **성공한 답도 그 서버의 `scrub`을 거친다**(4-4, 2026-11-30. `text.ts`의 `scrubAnswer`): 서버는 받은 키를 알고 있어서 노드의 이름·설명·기본값, 파일 이름, 메타데이터, 실행 기록의 그래프에 그것을 실어 보낼 수 있고, 이 답은 에이전트(와 LLM 프로바이더), 브라우저, 기록으로 간다. 비밀값이 든 문자열과 키만 바뀌고(그 자리는 `[redacted]`) 나머지는 그대로다(실패의 글과 달리 길이를 자르지 않고 공백을 접지 않는다: 파일 이름과 기본값은 그래프에 그대로 들어가야 한다). `validate`가 쓰는 노드 카탈로그도 걸러진 것이다. 단위 시험과, 자기 키를 답에 싣는 가짜 서버를 쓰는 조합 시험 `workflow-lookups`로 확인했다(**띄워 확인**). `resume`은 실행 자리가 되는 종류의 항목에 늘 있다(4-2b): 제출 없이 그 실행을 따라가 출력과 `done`을 낸다. 소켓은 열지 않는다(ComfyUI는 실행의 진행을 그 실행을 넣은 클라이언트에게만 보낸다). 그래서 이어받은 실행은 단계 진행 없이 완료 판정과 출력 수집만 하고, 바로 한 번 폴링한다(아무도 따라가지 않는 동안 끝났을 수 있다).
- **서버가 잊은 실행**(4-2b, 5-0): 자체 호스팅 ComfyUI는 모르는 실행을 "아직"으로 답해서, 서버가 재시작하면 폴링이 끝나지 않는다. 백엔드의 선택 메서드 `knows(실행 id)`(`local`만 있다. 큐의 실행 중·대기 목록을 먼저 보고 그다음 히스토리를 본다)로 묻는다: "아직"인 폴링 열 번마다(`lostCheckEvery`), 이어받은 실행은 첫 폴링에서도. 두 번 이어서 모른다고 답하면 실행을 실패로 끝내고("The ComfyUI server no longer has the run …") 취소는 보내지 않는다. 묻기 자체가 실패하면 답으로 치지 않는다. `backend.result(run)`이 `ComfyUnknownJobError`(Cloud `/api/job/{id}/status` 404)를 두 번 이어서 던져도 같은 문장으로 취소 없이 즉시 실패한다(`comfy-kinds` **띄워 확인**, 2026-12-02). 보통 실행에도 적용된다.

#### 종류마다의 동작 (4-3)

4-3에서 Comfy Cloud(`cloud`)와 Modal(`modal`)을 실행 자리로 이었다(2026-11-30). **프로바이더에는 종류를 가르는 분기가 없다**: 다른 것은 백엔드(`@cs/comfy`의 `ComfyClient`와 `ModalClient`)가 선택 메서드를 갖는지와 `result()`가 진행·`ComfyUnknownJobError`를 싣는지로 갈린다. 종류마다의 시간 구성도 없다(위의 폴링 값이 셋 다에 맞다). 아래 표는 우리 클라이언트가 보내고 받는 것이고, 가짜 Comfy Cloud와 가짜 Modal 게이트웨이(`tests/integration/cloud-fake.ts`, `modal-fake.ts`)로 실제 dsh 위에서 확인했다(**띄워 확인**, 우리 쪽만, 2026-11-30·2026-12-02. 조합 시험 `comfy-kinds`). **실제 Comfy Cloud와 실제 Modal 게이트웨이는 미확인이다**: 사용자가 설정 화면에서 서버를 등록한 뒤에 본다(`docs/ROADMAP.md` 4-3). 상세는 `docs/archive/PLAN_4-3.md`·`docs/archive/PLAN_5-0.md`.

| | `local` | `cloud` | `modal` |
| --- | --- | --- | --- |
| 진행 | 소켓 | 소켓(`/ws?token=`) | 폴링(`/status`의 `IN_PROGRESS`) |
| 입력 올리기 | `POST /upload/image` | `POST /api/upload/image` | `PUT /inputs/<이름-6자>` |
| 완료 판정 | `/history/{id}` | `/api/job/{id}/status`, 출력은 `/api/history_v2/{id}` | `/status/{id}` |
| 출력 받기 | `/view` | `/api/view` → 다른 출처의 서명 주소(키 없이) | `/files/output/<볼륨 경로>` |
| 출력 정리(`releaseOutputs`) | 없음 | 없음 | 볼륨의 출력과 작업 기록을 지운다 |
| 취소 | 큐에서 빼기, 실행 중이면 interrupt | 같다(`/api/queue`, `/api/interrupt`) | `POST /cancel/{id}` |
| `knows` | 있음 | 없음(`/api/job/{id}/status` 404는 `ComfyUnknownJobError`, 2회 연속 시 즉시 실패) | 없음(모르는 id는 `/status`가 404, 실패로 답한다) |
| 재시작 뒤 `resume` | 있음(진행 없음) | 있음(진행 없음) | 있음(폴링 진행이 보인다) |
| 노드 카탈로그 | `/object_info` | `/api/object_info` + 계정 모델 라이브러리 | 볼륨의 스냅샷(GPU를 깨우지 않는다) + `/inputs` |
| `listRuns`, `listModelFiles` | 있음 | 없음 | 없음 |
| `listSavedWorkflows`, `readSavedWorkflow`(4-5) | 있음(`/userdata`) | 없음 | 없음 |
| `declaredModelFamily`, `declareModelFamily`(7-4) | 있음(서버를 부르지 않고 등록부의 저장소를 읽고 쓴다) | 있음 | 있음 |

- **Modal은 제출이 그래프를 보지 않는다.** 게이트웨이는 무엇이든 받고 워커의 ComfyUI가 검증한다. 그래서 워커가 거절한 그래프는 `not_queued`가 아니라 실패한 실행(`run_failed`)이다(Claude가 고른 기본값, `docs/DECISIONS.md` "전제"). 게이트웨이가 400으로 답한 것만 거절이다. 노드 카탈로그(스냅샷)가 있으면 `validate()`가 기록 전에 대부분을 막는다.
- **Modal의 콜드 스타트**는 그동안 `/status`가 `IN_QUEUE`로 답하므로 대기일 뿐이다. 게이트웨이의 일시 오류(503)는 폴링의 실패로 세어 다시 묻는다.
- **Modal 출력은 다 받은 뒤에만 정리한다**(4-2의 규칙 그대로). 볼륨 경로에 빈·`.`·`..` 조각이 있으면 받지도 지우지도 않는다(라이브러리가 거른다. 4-3).
- **서버가 결과에 단 글**(Modal 워커의 `errors`, 받을 수 없는 출력)은 라이브러리가 찍지 않고 결과의 `warnings`로 넘긴다. 프로바이더가 그 서버의 `scrub`을 거쳐 로그에 쓴다.
- **동시에 도는 생성**은 5-1부터 실행 자리(`gpu:<provider>/<target>`)마다 1개(`gpuPerTargetConcurrency`), 전체 상한 4개(`gpuTotalConcurrency`)로 돈다(`4-3`의 단일 `gpu` 기본값을 넓힘, `docs/DECISIONS.md` "전제").

## 두 계약

계획 2가 먼저 정해야 하는 것이다. 이 둘이 정해져야 계획 3(화면)과 계획 4(Comfy 연결)가 따로 갈 수 있다. 화면용 API는 2-2에서, 카탈로그 계약은 2-1에서 만들었다.

### 카탈로그 계약 — `@cs/catalog`

생성 프로바이더가 꽂히는 자리다. 2-1에서 정하고 만들었다(`packages/catalog`, 호스트 절반만 있다). 서비스는 `ctx.csCatalog`이고 번들의 행은 `cs-catalog`다. 사용자가 고른 모양이다(2026-11-28, `docs/DECISIONS.md` "확정"): 항목은 등록된 서버 하나, 요청은 완성된 그래프이고 결과는 이벤트 스트림, 검증은 기록 전에 하고 서버의 거절은 실행으로 세지 않는다. 틀(프리미티브마다의 타입 표와 선언 병합, 등록·조회·변경 알림)은 DreamVerse `@dv/models`를 따랐고, 요청과 항목의 모양은 ComfyUI에 맞게 새로 정했다. 아래의 동작은 단위 시험과 조합 시험으로 확인했다(**띄워 확인**, 2026-11-28: 가짜 생성 프로바이더로 실제 dsh 안에서 돌렸다. 실제 ComfyUI 서버로는 돌리지 않았다. 4-2의 일이다).

**항목.** 카탈로그는 "어디서 돌릴 수 있는가"의 목록이다. 열쇠는 `{ primitive, provider, target }`이고, `graph` 프리미티브(ComfyUI 서버, `@cs/comfy-provider`), `speech` 프리미티브(대사 음성 TTS 서버, `@cs/tts-provider`, 6-1), `image` 프리미티브(외부 이미지 생성·편집 API 서버, `@cs/image-provider`, 6-1b)가 있다. `graph` 항목 하나는 프로바이더가 등록한 ComfyUI 서버 하나이고 `target`이 그 서버의 id다. 워크플로(템플릿)는 카탈로그에 없다. 워크플로 기능 컴포넌트의 데이터다. 새 생성 유형이 생기면 `@cs/catalog/speech`·`@cs/catalog/image`처럼 전용 타입 모듈과 선언 병합으로 프리미티브를 더한다.

| 항목의 멤버 | 하는 일 |
| --- | --- |
| `description` | 에이전트와 사용자가 항목을 고를 때 읽는 글 |
| `facts()` | 서버에서 읽은 사실: `{ label, kind, system }`. `kind`는 프로바이더가 붙인 서버 종류(local, cloud, runpod, modal)다. 서버에 닿지 못하면 거절한다 |
| `validate(draft, signal?)` | 큐에 넣지 않는 검증. 문제마다 에이전트가 읽을 문장 하나를 주고, 없으면 빈 목록이다. 받는 것은 입력이 에셋으로 풀리기 전의 요청(`GraphDraft`: 그래프와, 미디어 입력이 들어갈 자리 `{ node, input }`)이고, 그 자리의 리터럴은 자리표시자라 판단하지 않는다. 부르는 쪽이 기록을 쓰기 전에 프로젝트 잠금 안에서 부르므로 프로바이더가 이미 가진 것(캐시한 노드 카탈로그)으로 답한다. 가진 것이 없으면 빈 목록을 주고 거절을 `run`에 맡기거나 바로 거절한다. 서버를 오래 기다리지 않는다 |
| `run(request, { dir, assets, signal })` | 실행한다. 이벤트의 흐름을 준다(아래). 순회를 시작할 때까지 아무것도 하지 않고, 한 번만 순회한다 |
| `resume?(run, options)` | 이미 받아들여진 실행을 다시 따라간다. 있는 프로바이더만 |
| `nodeCatalog?()`, `listModelFiles?(folder)`, `modelFileMetadata?(folder, file)`, `listRuns?(limit)` | 서버 조회. 되는 서버의 항목에만 있다(기존 `ComfyBackend`의 선택 메서드와 같은 방식이다) |

**요청과 결과.** 요청(`GraphRequest`)은 실제로 보낼 API 형식 그래프 전체(`graph`. 그래프 패치와 필드 값이 이미 적용된 것)와 에셋으로 받은 미디어 입력(`media`: `{ node, input, asset }`)이다. 템플릿, 패치, 필드 값으로 그래프를 만드는 일은 기능 컴포넌트가 연동 라이브러리(`@cs/comfy`)의 순수 함수로 한다. 프로바이더는 워크플로를 모른다. 프로바이더는 실행 직전에 미디어 입력을 서버에 올리고 그 이름을 그래프에 써넣는다. 에셋은 `run`의 옵션으로 받은 리더(`assets.get`, `assets.read`)로 읽고, 부르는 쪽이 `ctx.csProject.assets()`를 넘긴다.

결과는 이벤트의 흐름(`AsyncIterable<GraphRunEvent>`)이다.

| 이벤트 | 뜻 |
| --- | --- |
| `queued { run, graph }` | 서버가 받았다. `graph`는 실제로 보낸 것(올린 입력의 이름이 들어간 뒤)이다. 부르는 쪽이 기록의 보고에 남긴다 |
| `progress { node, value, max }` | 실행 중인 노드와 단계. 서버가 말하지 않는 값은 `null`이다 |
| `output { node, name, mime, path, preview }` | 출력 파일 하나. `path`는 부르는 쪽이 준 폴더(`dir`. 연산의 `scratchDir`) 바로 아래의 파일이고, 한 실행 안에서 이름이 겹치지 않으며, 이벤트가 올 때 다 쓰여 있다. `name`은 서버가 준 표시용 이름이다. `preview`는 저장된 출력이 없을 때의 임시 출력이다 |
| `done` | 끝났다. 이 뒤에 순회가 끝나고, 그 뒤로는 거절하지 않는다. `done` 없이 끝난 순회는 끝나지 않은 실행이다 |

- **진행률, 완료 판정, 출력 수집, 취소 판정은 프로바이더가 한다**(기존 규칙 "한 곳에서 한다"). 실패는 순회가 거절된다.
- **출력은 `done` 뒤에 에셋으로 넣는다.** 부르는 쪽은 `output` 이벤트를 모아 두었다가 `done`을 받은 뒤에 `importAsset({ path }, …)`로 넣는다. 중간에 실패한 실행은 에셋을 남기지 않는다(기록이 가리키지 않는 에셋이 생기지 않는다).
- **취소**는 `signal` 하나다. 중지되면 프로바이더가 서버에 취소를 보낸다. 서버가 이미 끝냈으면 출력과 `done`까지 내서 결과를 살리고, 아니면 서버의 끝 상태를 안 뒤에 `Error`로 거절한다. 기존 앱의 취소 결과 셋(`canceled`, `running`, `finished`)이 이 둘로 접힌다. 순회를 시작할 때 이미 중지돼 있으면 아무것도 보내지 않는다.
- **순회가 일찍 끝나도 취소다.** 부르는 쪽이 중간에 순회를 그만두면(`return()`) 프로바이더가 끝나지 않은 실행을 취소한다. 순회가 어떻게 끝나든 프로바이더는 그 실행을 위해 쥔 것(연결, 서버가 따로 들고 있는 출력 사본)을 놓고, `dir`에 더 쓰지 않는다. 부르는 쪽은 순회가 끝난 뒤에 `dir`을 지운다.
- **비밀값을 내놓지 않는다.** `facts()`의 값, `validate`의 문제, `RequestRejected`의 이유, 거절하는 오류의 메시지는 기록 파일과 에이전트와 브라우저에 닿는다. 프로바이더가 서버의 답을 전할 때 키와 토큰, 그것이 든 주소를 걷어낸다.
- **검증과 거절**(기존 규칙 "`/prompt` 검증 실패는 기록을 남기지 않는다"). 부르는 연산이 `precondition`에서 `validate`를 불러, 걸리면 기록 없이 거절한다. 그것을 통과하고도 서버가 그래프를 실행하지 않고 거절하면 `run`이 `RequestRejected`(문제 목록)로 거절된다. 제출에 바로 답하는 서버(ComfyUI의 `/prompt`)는 이벤트 없이, 나중에야 알려 주는 서버(작업 큐)는 `queued` 뒤에 거절한다. 이때는 이미 `pending` 기록이 있으므로, 부르는 연산이 `OperationFailure`로 기록의 실패 코드를 `not_queued`(`NOT_QUEUED`)로 남긴다. 실행을 세는 쪽(생성 목록, 배치)은 이 코드의 기록을 뺀다. `precondition` 때는 입력이 아직 에셋으로 풀리지 않았으므로 `validate`에는 미디어 입력이 들어갈 자리만 넘긴다. `precondition`의 거절은 `ProjectError("invalid_params", …)`로 던져야 화면용 API가 400으로 답한다(그냥 `Error`는 500이 된다).
- **`ComfyBackend`와의 관계.** `ComfyBackend`(`@cs/comfy/backend`)는 카탈로그 아래의 내부 인터페이스로 남는다. 프로바이더(4-2)가 항목 하나를 `ComfyBackend` 하나 위에 구현한다. 계약 패키지는 연동 라이브러리에 의존하지 않는다(그래프 타입은 구조가 같은 자체 선언이다).

**서비스**(`ctx.csCatalog`).

| 메서드 | 하는 일 |
| --- | --- |
| `register(entry)` | 항목을 넣고 빼는 함수를 준다. 프로바이더가 `ctx.effect` 안에서 부른다. 같은 열쇠가 있거나 프로바이더·대상이 비면 던진다 |
| `get(key)`, `list(filter?)` | 열쇠로 하나, 또는 프리미티브·프로바이더로 거른 목록(등록 순) |
| `onChanged(listener)` | 등록과 해제를 듣는다. 듣는 쪽이 던져도 등록과 다른 듣는 쪽은 그대로 간다 |
| `whileServing(primitives, start)` | 그 프리미티브의 항목이 하나라도 있는 동안만 소비자의 등록(연산)을 유지한다. `start`나 그 정리 함수가 카탈로그를 바꿔도 한 번씩만 불린다 |
| `summary()` | 화면이 읽는 목록: 열쇠, 설명, 가진 선택 메서드의 이름(`abilities`), `facts`. `facts()`가 거절하거나 `factsTimeoutMs`(설정, 기본 5000) 안에 답하지 않은 항목은 `facts: null`과 `problem`으로 싣는다 |

화면은 `GET /api/cs/catalog`로 이 목록을 읽고, 이벤트 스트림의 `catalog` 이벤트로 바뀐 것을 안다(아래 "화면용 API").

**의존.** 기능 컴포넌트 → 카탈로그 ← 생성 프로바이더다. 그 밖에 둘이 더 있다: 카탈로그 계약은 프로젝트 계층의 타입(에셋 id, 에셋 읽기)을 쓰고, 화면용 API는 카탈로그를 읽기만 한다(목록과 변경 알림).

**본이 되는 시험.** `packages/catalog/src/contract.test.ts`가 실제 프로젝트 계층 위에서 계약을 끝까지 돈다: `whileServing`으로 연산을 등록하고, `precondition`에서 검증하고, `execute`에서 흐름을 끝까지 읽은 뒤 출력을 에셋으로 넣고, 거절(제출 때와 `queued` 뒤)을 `not_queued`로 남기고, 중지의 두 결과를 본다. 2-3의 생성 기능 컴포넌트와 4-2의 프로바이더가 이 모양을 따른다. 가짜 생성 프로바이더는 `@cs/catalog/testing/fake-provider`에 있다.

**정하지 않은 것.**

- 카탈로그를 읽는 에이전트 도구는 생성 기능 컴포넌트의 `cs_gen_targets`다(2-3d).
- 실행을 구현하며 정한 것은 위 "생성 프로바이더"에 있다(4-2). 남은 것: 큰 미디어 입력은 여전히 파일 전체를 메모리에 올린다(512 MB에서 거절한다), 마스크처럼 이미지 올리기가 아닌 올리기는 없다, 실행 중의 미리보기 프레임을 싣는 이벤트는 없다(사용자가 정함, 2026-11-30).

### 화면용 API — `@cs/api`

2-2에서 DreamVerse `@dv/api`를 옮겼다(`packages/api`, 호스트 절반만 있다). 서비스는 `ctx.csApi`이고 번들의 행은 `cs-api`다. 화면이 프로젝트를 읽고 바꾸는 유일한 길이다. 아래의 동작은 단위 시험과 조합 시험으로 확인했다(**띄워 확인**, 2026-11-28: 실제 dsh에 로그인한 브라우저 페이지에서 `fetch`와 `EventSource`로 불렀다).

| 경로 | 메서드 | 요청 | 응답 |
| --- | --- | --- | --- |
| `/api/cs/projects` | GET | — | `WireProject[]`(`{id, title, created_at, path}`), 최신순 |
| `/api/cs/projects` | POST | `{title, surface?}` 또는 `{folder, session}` | `ProjectInfo`. 앞의 것은 프로젝트 폴더 안에 새 폴더를 만들고, 뒤의 것은 채팅 세션의 폴더를 프로젝트로 만든다. 같은 제목이 있으면 번호를 붙인다 |
| `/api/cs/projects/untitled` | POST | `{name}` | `{path}`: 프로젝트 폴더 안의 새 빈 폴더(프로젝트가 없는 채팅이 쓸 폴더) |
| `/api/cs/projects/open` | POST | `{folder, title?}` | `ProjectInfo`. 이미 `.comfy-studio/` 기록이 있는 디스크 폴더를 작업공간으로 채택하고 중단 기록을 복구하며 같은 `cwd`의 채팅을 붙인다(7-0) |
| `/api/cs/projects/summary` | GET | `project?` | `WireProjectSummary[]`(`{project, cover, edited_at}`). 표지는 타임라인 첫 클립 → 끝난 기록의 첫 이미지 출력 → `asset.items` 순 폴백이다 |
| `/api/cs/projects/rename` | POST | `{project, title}` | `{title}`(겹치면 ` 2`, ` 3` …) |
| `/api/cs/projects/delete` | POST | `{project}` | `{ok}`. 목록에서 빼고 폴더는 남긴다 |
| `/api/cs/state` | GET | `project` | `WireState`(`{project, head, tip, components, assets}`): 현재 위치 `head`, 히스토리의 끝 `tip`, 리듀서마다의 조각, 현재 상태가 가리키는 에셋 |
| `/api/cs/operations` | GET | — | `WireOperation[]`: `readOnly`가 아닌 연산의 선언(`name`, `label?`, `description`, `inputs`, `params`, `outputs` …) |
| `/api/cs/operation` | POST | `{project, operation, inputs?, params?, intent?, surface?, session?, based_on?, supersedes?}`. `inputs`는 `[{role, ref}]` | 기록(`ProjectRecord`). 끝났거나, 끝나지 않은 기록을 입력으로 받았으면 `pending` |
| `/api/cs/operation/check` | POST | 위와 같다 | `{problems}`. 아무것도 쓰지 않고, 지금 실행하면 거절될 문장을 준다 |
| `/api/cs/undo` | POST | `{project, to?}` | `{tip, at}`. `to`를 주면 그 단계로 간다 |
| `/api/cs/redo` | POST | `{project}` | `{tip, at}` |
| `/api/cs/stale/accept` | POST | `{project, record, session?, surface?}` | `proj.stale_accept` 기록 |
| `/api/cs/history` | POST | `{project, actor?, component?, operation?, kind?, status?, session?, turn?, tool_call?, records?, before?, limit?}` | `WireHistory`(`{entries, assets}`). `limit`은 1~200, 기본 50 |
| `/api/cs/record/cancel` | POST | `{project, record, surface?, session?}` | 멈춘 뒤의 기록. 끝나지 않은 기록을 멈춘다: 대기열에 있으면 빼고, 실행 중이면 그 실행의 신호를 끊고 끝날 때까지 기다린다(`cancelled`, `error.code: "stopped"`). 끝난 기록은 그대로 돌려준다. 2-3d |
| `/api/cs/proposal/decide` | POST | `{project, proposal, decision: "accept" \| "reject", surface?, session?}` | `{proposal, record}`: 결정 뒤의 제안과, 승인으로 실행된 연산의 기록(거절이거나 이미 결정된 제안이면 `null`). 2-3a |
| `/api/cs/catalog` | GET | — | `WireCatalogEntry[]`(`{primitive, provider, target, description, abilities, facts, problem}`): 카탈로그의 항목. 카탈로그가 없으면 `[]` |
| `/cs/events?project=<id>` | GET | — | `text/event-stream`: `ready` 뒤에 `record`(기록 추가), `update`(기록 갱신), `line`(현재 위치나 끝이 바뀜), `catalog`(카탈로그가 바뀜. 데이터 없음) |

- **쓰는 요청은 전부 프로젝트 계층의 연산 실행을 지난다.** `actor: "user"`로 부르고, 기록의 `surface`는 요청의 `surface`가 `chat`이면 `chat`, 그 밖은 `view`다. `session`을 주면 그 채팅 세션이 기록에 남는다.
- **오류**는 라우트와 스트림이 같은 본문 `{error, code, ...details}`로 답한다: `invalid_params`·`invalid_inputs`·`input_not_ready`·`read_only_operation`(400), `unknown_project`·`unknown_record`·`unknown_operation`·`unknown_asset`(404), 그 밖의 프로젝트 계층 거절(409. 예: `nothing_to_undo`, `proposal_busy`, `agent_not_allowed`), `internal_error`(500. 호스트 로그에도 남는다). 인증에서 걸린 요청(401·403)은 dsh가 답하는 꼴이라 이 본문이 아니다.
- 제목과 폴더 이름은 제어 문자가 없고 200바이트 이하여야 한다. 만들기는 한 번에 하나씩 처리되어 동시에 온 같은 제목도 서로 다른 번호를 받는다. 읽기 전용 연산은 이 API로 실행하지 못한다.
- **인증은 dsh의 것을 그대로 탄다.** fetch 라우트는 dsh `connection` 서비스의 정확 일치 라우트라, dsh가 Host·Origin과 브라우저 세션 쿠키를 검사한 뒤에 부르고 소유자만 닿는다. 이벤트 스트림은 `webServer`의 날 라우트라 요청마다 `connection.admit`으로 같은 검사를 하고 소유자일 때만 연다. `connection`이 없으면 스트림 라우트를 등록하지 않는다. 쿠키 없는 요청은 둘 다 401이다(**띄워 확인**). 플러그인이 내려가면 열린 스트림을 모두 끝내고(브라우저의 `EventSource`가 다시 잇는다), 읽지 않는 클라이언트의 버퍼가 4MiB를 넘어도 끝낸다.
- **화면은 상태를 들고 있지 않는다.** 스트림에 이벤트가 오면 `/api/cs/state`를 다시 읽는다. 상태는 통째로 온다(부분 갱신 라우트는 없다). 다만 상태 응답은 기록과 제안의 파라미터에 든 긴 문자열(4,000자 초과)을 잘라 싣는다(`WIRE_PARAM_CHARS`. 문서의 본문이 히스토리의 단계마다 되풀이돼 실리지 않게 한다. 기록 파일과 이벤트 스트림에는 온전히 있다. 2-3g, 단위 시험으로 확인, 2026-11-29).
- **카탈로그**(2-1)는 있으면 읽는다. `@cs/api`는 카탈로그 서비스(`csCatalog`) 없이도 뜨고, 그때 `/api/cs/catalog`는 `[]`다. 카탈로그가 올라오거나 내려가거나 항목이 등록·해제되면 열린 스트림 모두에 `catalog` 이벤트가 간다(프로젝트와 무관하다). 화면은 그 이벤트에 목록을 다시 읽는다. 항목의 `problem`에는 프로바이더가 낸 오류 문장이 그대로 실리므로, 프로바이더는 그 문장에 키나 토큰이 든 주소를 넣지 않는다.
- **에셋**은 프로젝트 계층에 등록된 에셋 저장소에서 읽는다(`ctx.csProject.assets()`). 항목은 `{id, mime, name, url}`에 저장소가 아는 사실(`size_bytes`, `created_at`, `width`, `height`, `duration_sec`, `thumb_url`. 모르면 없다)이 붙은 것이고, 상태의 `assets`에는 `made_by`(만든 연산)가 붙는다. 상태의 `assets`는 현재 상태의 기록이 가리키는 것, 대기 중인 제안의 입력, 그리고 조각이 가리키는 것(`Reducer.mentions`. 가져온 에셋은 히스토리 밖이라 기록에 없다)이다. 에셋 기능 컴포넌트가 없으면 빈 저장소라 늘 `[]`이다.
- 브라우저가 받는 JSON의 타입은 `@cs/api/wire`에 있다(`WireState`, `WireHistory`, `WireProject`, `ProjectAsset`, `WireCatalogEntry`). 브라우저 절반은 `import type`으로 가져다 쓴다(**띄워 확인**, 2026-11-28: `@cs/ui-shell`의 브라우저 프로그램이 `WireProject`를 가져와 타입 검사된다). 이 모듈은 프로젝트 계층의 타입 전용 진입점(`@cs/project/types`)만 가져온다. 연산 선언의 타입 `WireOperation`은 `packages/api/src/wire-operation.ts`에 따로 있다. dsh의 도구 타입을 쓰는데, 그것을 브라우저 프로그램에 들이면 dsh의 호스트 선언이 따라와 `ctx.sessions`의 타입을 덮는다(`docs/DSH.md` "타입을 얻는 패키지"). 브라우저에서 연산 선언을 타입으로 쓰는 법은 실행 폼을 만드는 3-3에서 정한다.
- 설정(번들의 `cs-api` 행): `keepaliveMs`(15000, 1000 이상. 스트림이 조용할 때 주석 줄을 보내는 간격).

DreamVerse의 라우트 가운데 아직 없는 것과 생길 곳:

| DreamVerse 경로 | 하는 일 | 우리 쪽 |
| --- | --- | --- |
| `/api/dv/assets/import`, `/dv/assets` | 에셋 가져오기, 파일 내려주기 | 2-3b에서 `@cs/asset`의 `/api/cs/asset/upload`와 `/api/cs/asset`으로 만들었다(화면용 API가 아니라 에셋 기능 컴포넌트의 라우트다) |
| `/api/dv/models`, 스트림의 `models` 이벤트 | 카탈로그 | 2-1에서 `/api/cs/catalog`와 `catalog` 이벤트로 만들었다 |
| `/api/dv/tasks` | 작업 이름의 표시 글 | 가져오지 않는다. 우리 카탈로그에는 작업 구분이 없다 |
| `/api/dv/skills`, `/api/dv/skills/upload` | 스킬 묶음 업로드 | 가져오지 않는다. 스킬은 dsh의 스킬 폴더에 맡긴다(1-4) |

## 화면 구조

DreamVerse처럼 기본 dsh 화면을 교체한다. 3-0에서 셸을 만들었다(`packages/ui-shell`의 브라우저 절반, 2026-11-28). 방법과 dsh 쪽 사실은 `docs/DSH.md` "화면 교체"에, 설계는 `docs/archive/PLAN_3-0.md`에 있다.

```
┌ 왼쪽 사이드바(dsh) ──┬ 가운데(우리) ────────────────────┬ 우측 패널(dsh) ─────┐
│ ComfyStudio          │ 홈: 프로젝트 카드, 새 프로젝트    │ [채팅] [+]          │
│ [+ 새 프로젝트]      │   또는                            │                     │
│ Plugins …(dsh)       │ 프로젝트 틀:                      │ dsh의 대화 화면과   │
│ 홈                   │   위쪽 줄(이름, 화면 탭, 채팅)    │ 입력창              │
│ 프로젝트             │   cs.center.view에 등록된 화면    │                     │
│ ▾ 프로젝트 A    ⋯ +  │   (3-2의 갤러리가 꽂힌다)         │                     │
│     채팅 1           │                                   │                     │
│ 설정(dsh)            │                                   │                     │
└──────────────────────┴───────────────────────────────────┴─────────────────────┘
```

| 영역                              | 그리는 쪽 | 방법                                                                                   | 확인(dsh 0.2.2-rc.5)                     |
| --------------------------------- | --------- | -------------------------------------------------------------------------------------- | ---------------------------------------- |
| 브랜드(이름 ComfyStudio, 임시 마크) | 우리    | 슬롯 `sidebar.brand.name`·`sidebar.brand.mark`에 `priority: -1`                        | 띄워 확인(조합 시험)                     |
| 브라우저 탭 제목과 파비콘         | 우리      | 슬롯이 없다. `chrome.ts`의 장치가 `<head>`의 제목과 아이콘 링크를 지킨다(아래 셸의 규칙) | 띄워 확인(조합 시험 `browser-tab.test.ts`, 2026-11-30) |
| "새 프로젝트" 버튼                | 우리      | `hoc` 슬롯 `sidebar.session.action`(dsh의 새 세션 버튼 자리)                           | 띄워 확인(조합 시험)                     |
| 내비게이터(홈, 프로젝트, 채팅 세션) | 우리    | 슬롯 `sidebar.workspaces`에 `priority: -1`                                             | 띄워 확인(조합 시험)                     |
| 내비게이터의 상태 점, 대화 검색, 채팅 이름 바꾸기·보관 | 우리 | `sidebar.workspaces`의 props가 주는 `useSessionStatus`, dsh의 서비스 `ctx.sessions`(`search`, `using(...).binding.session.rename`)와 `ctx.uiWorkspace.archiveSession`(아래 셸의 규칙) | 띄워 확인(조합 시험 `navigator.test.ts`, 가짜 LLM, 2026-11-29) |
| 패널 목록(Plugins 등), 설정, 3단 프레임, 모델 선택 | dsh | 그대로 둔다                                                                    | —                                        |
| 가운데의 홈과 프로젝트 틀         | 우리      | 슬롯 `main.conversation`에 `priority: -1`                                              | 띄워 확인(조합 시험)                     |
| 프로젝트 틀 안의 화면             | 화면 패키지 | 셸이 선언한 자식 슬롯 `cs.center.view`(list)에 `id`·`order`·`label`로 등록한다. 틀이 `{ projectId, sessionId }`를 넘긴다. 둘 이상이면 틀이 탭을 그린다. 슬롯 이름과 props의 타입은 `@cs/ui-shell/center-view`에서 가져온다(`docs/DESIGN.md` "화면 패키지가 프로젝트 틀에 꽂는 법") | 띄워 확인(화면 둘을 임시로 등록해 봤다. 3-1의 견본 플러그인이 이 슬롯에 등록해 조합 시험으로 그려진다, 2026-11-29). 번들에 든 화면은 여덟이다(갤러리 3-2, 워크플로·생성 3-3, 캐릭터·문서·프리셋·기록·관리 3-6). 탭이 자리를 넘으면 탭 줄이 가로로 스크롤한다(이름은 틀 폭의 40%까지 차지하고 줄인다. 버튼은 줄지 않는다) |
| 화면들이 같이 쓰는 프로젝트 상태와 화면용 API | 셸 | 브라우저 쪽 서비스 `ctx.csShell`(`ctx.provide`). 화면 패키지가 `inject`에 적어 쓴다(아래 "화면이 프로젝트를 읽고 바꾸는 길") | 띄워 확인(조합 시험, 2026-11-29) |
| 실행 취소·다시 실행               | 셸        | 프로젝트 틀 위쪽 줄의 버튼 둘(`POST /api/cs/undo`·`/redo`)                             | 띄워 확인(조합 시험, 2026-11-29)         |
| 우측 패널의 탭 | 우리+dsh | `ctx.sidebarRightTabs.register` + 슬롯 `sidebar.right.pane.tab`에 `채팅`(`cs-chat`), `에셋`(`cs-right-assets`), `기록`(`cs-right-history`) 세 탭을 등록하고 프로젝트 세션마다 꽂는다(7-0). 채팅 본문·입력창만 Factory 슬롯 `conversation.content`로 그린다 | 띄워 확인(조합 시험 `shell-navigation.test.ts`, 2026-12-03) |
| 실패 알림                         | 우리      | 슬롯 `shell.overlay`에 dsh의 `Toast`                                                    | 띄워 확인(조합 시험: 화면용 API의 거절)  |
| 채팅 안의 카드(도구 결과, 제안)   | `@cs/ui-chat-cards` | 슬롯 `tool.call.toolview`(도구 이름마다 하나)와 `conversation.chat.turnTail`(아래 "채팅 안의 카드") | 띄워 확인(조합 시험, 가짜 LLM, 2026-11-29) |
| 설정 항목(ComfyUI 서버 등록 등)   | 우리      | 슬롯 `settings.section` 등                                                             | 띄워 확인. `@cs/ui-settings`가 "ComfyUI 서버" 절을 넣는다(3-5, 2026-11-30. 아래 "설정 화면") |

셸의 규칙(3-0. 사용자가 정한 것과 Claude가 고른 것은 `docs/DECISIONS.md`에 나눠 적었다):

- **프로젝트 하나에 채팅 세션이 여럿이다.** 프로젝트는 dsh 작업공간이고 그 작업공간의 세션이 프로젝트의 채팅이다. 내비게이터에서 프로젝트 아래에 채팅 목록을 둔다.
- **채팅은 프로젝트 안에서만, 우측 패널 한 곳에만 그린다.** 홈에는 채팅이 없다: 홈으로 가면 우측 패널을 접는다. 패널 자체는 dsh의 것이라 숨기지는 않는다(숨기려면 장치가 하나 더 든다. `docs/DSH.md` "확인하지 못한 것"). 같은 세션의 대화를 두 곳에 그리지 않는다(`docs/DSH.md` "채팅을 우측 탭으로 옮기는 코드").
- **열린 프로젝트는 dsh의 주 세션을 따르며 위치는 URL 해시로 동기화된다.** 프로젝트를 열면 주 세션을 그 프로젝트의 세션으로 옮기고, 주 세션이 다른 프로젝트의 세션이 되면 그 프로젝트가 열린다. 7-0부터 `url-hash.ts`가 `#project=<id>[&view=<view>][&session=<id>][&<field>=<value>...]` 형식의 URL 해시를 `openView`·`viewFields`·세션 전환에 맞춰 갱신하고(`Home`은 빈 해시 `""`), 브라우저의 뒤로/앞으로(`popstate`·`hashchange`), 새로고침, `#project=` 직접 딥링크를 같은 프로젝트·화면·뷰 필드로 복원한다(**띄워 확인**, 2026-12-03).
- **저장된 상태가 없는 브라우저는 해시가 비어 있으면 홈에서 시작한다**(사용자가 정했다, 2026-11-28. 7-0 확장 **띄워 확인**, 2026-12-03). 새 기기나 시크릿 창으로 열면 dsh는 마지막 프로젝트의 새 빈 세션을 주 세션으로 삼는데, `#project=` 해시가 없는 첫 방문은 그 복원을 따르지 않고 홈에 머물며, `#project=...` 딥링크로 열면 첫 방문이라도 그 프로젝트와 지정 뷰를 바로 연다. 홈에서 프로젝트를 누르면 그 프로젝트의 가장 최근 대화가 열리고, 각 프로젝트 카드는 `/api/cs/projects/summary`의 16:9 표지(`MediaThumb`)와 상대 수정 시각(`edited_at`), 상단의 "기존 폴더 열기" 대화상자(`POST /api/cs/projects/open`)를 제공한다(7-0).
- **전역 `Ctrl+Z` / `Ctrl+Shift+Z`(`Cmd` 포함)로 실행 취소·다시 실행한다**(7-0 `undo-keys.ts`, **띄워 확인**, 2026-12-03). 프로젝트가 열려 있고 입력 요소(`input`, `textarea`, `select`, `contenteditable`), 열린 모달/메뉴/리스트박스, 펼쳐진 `<768px` 모바일 드로어, 비대화 패널(`Plugins` 등)에 있지 않을 때 `undo`/`redo`를 부른다.
- **프로젝트 목록은 화면용 API에서 읽는다**(`GET /api/cs/projects`). dsh의 작업공간 목록이 바뀔 때마다 다시 읽는다. 만들기·이름 바꾸기·빼기도 화면용 API를 부른다. 열린 프로젝트의 내용(상태)은 셸의 서비스가 한 벌 읽어 화면들에게 준다(아래 "화면이 프로젝트를 읽고 바꾸는 길"). 셸 자신이 그 상태에서 쓰는 것은 실행 취소·다시 실행 버튼을 켤지뿐이다.
- **dsh 내부에 기대는 장치는 셋이고 한 파일에 있다**(`packages/ui-shell/src/client/chrome.ts`): 첫 실행의 기본 작업공간 자동 생성을 막는 것, 브랜드를 눌러 새 세션이 열리는 것을 막는 것, 브라우저 탭 제목과 파비콘을 우리 것으로 두는 것(2026-11-30. `docs/DSH.md` "dsh 내부에 기대는 장치").
- **내비게이터의 상태 점은 dsh의 세션 상태를 dsh와 같은 순서로 읽는다**(3-6): 사용자의 응답을 기다리는 것(승인, 계획 검토, 질문) → 실행 중 → 새 답변. 프로젝트 행은 그 채팅들 가운데 가장 급한 것을 보인다. "새 답변"은 dsh가 브라우저의 메모리에만 두므로 새로고침하면 사라진다. 열린 프로젝트의 채팅 행에는 그 세션의 대기 중인 제안 수가 붙는다(셸의 피드에서 센다).
- **모바일(`768 px` 아래)과 터치 기기에 맞춘다**(3-8, `390×844` · `hasTouch` · `isMobile`로 **띄워 확인**, 2026-12-01. 상세는 `docs/archive/PLAN_3-8.md`). `< 768px`에서는 dsh가 왼쪽 사이드바를 오버레이 드로어로 바꾸고 우측 패널이 열리면 자동으로 `100vw` 전체화면을 덮으므로, 홈 머리와 프로젝트 틀 위쪽 줄은 `--dsh-frame-top-clearance`·`--dsh-frame-leading-clearance`로 드로어 열기 버튼을 비키고 위쪽 줄은 두 줄(제목·버튼 / 가로 스크롤 탭)로 접힌다. 또 좁은 화면에서 프로젝트를 열거나 만들거나 새로고침할 때는 전체화면 채팅을 자동으로 열지 않고 직전에 펼쳐 둔 세션 상태까지 `collapseRightPanel()`로 접어 가운데 화면을 먼저 보이며, 사용자가 "채팅"·"새 채팅"·세션 목록으로 직접 연 때만 전체화면 채팅을 연다(데스크톱 `>= 768px`은 그대로다). 내비게이터·폴더 트리 메뉴는 `@media (hover: none), (pointer: coarse)`에서 노출하고 입력은 `@media (pointer: coarse)`에서 `16px` 이상으로 둔다.
- **대화 검색은 제목을 브라우저에서 바로 찾고, 본문은 dsh의 세션 검색에 묻는다**(3-6. 250ms 뒤, 앞선 요청은 끊는다). 우리 프로젝트의 세션만 보인다. dsh의 기본 구성은 세션 검색 색인을 꺼 두지만(`openAt: never`) 우리 번들이 켠다(사용자가 정함, 2026-11-30. `session-query-sqlite` 행에 `openAt: "first-search"`와 dsh home 안의 색인 파일): 본문의 낱말(사용자가 쓴 글과 모델의 답)로 대화가 찾아지고 결과 줄에 조각이 붙는다(띄워 확인, 2026-11-30. `tests/integration/navigator.test.ts`). "본문 검색을 쓸 수 없다"는 한 줄은 dsh가 검색을 거절할 때만 나오고(번들의 행을 `openAt: never`로 덮은 프로필에서 띄워 확인), 안 나오는 것도 같은 시험에서 본다.
- **채팅의 이름 바꾸기와 보관은 dsh의 선언된 길로 한다**(3-6): 이름은 `sessions.using(id, { source: "csNavigator" }, …)`의 `session.rename`(우리 `source` 열쇠는 선언 병합으로 더한다), 보관은 `uiWorkspace.archiveSession`. 도는 세션의 보관은 dsh가 거절하고, 그때만 확인 창을 띄워 멈추고 보관한다.
- **브라우저 탭 제목과 파비콘은 우리 것이다**(사용자가 정했다, 2026-11-30). 제목은 홈과 dsh의 페이지(Plugins 등)에서 `ComfyStudio`, 프로젝트가 열려 있으면 `<프로젝트 이름> — ComfyStudio`다. 셸의 저장소(열린 프로젝트와 목록의 제목)와 `ctx.layout.panelInfo`(dsh의 페이지가 가운데에 있는지)에서 셈하므로 이름을 바꾸면 따라온다(`tab-title.ts`). 파비콘은 브랜드의 마크를 색을 박아 넣은 SVG data URL로 그린 것이다(`mark.ts`). dsh가 제목을 스스로 다시 쓰므로 dsh 내부에 기대는 장치로 지킨다(`chrome.ts`. **띄워 확인**, 2026-11-30, 조합 시험 `browser-tab.test.ts`). 설정 창은 페이지가 아니라 창이라 그 아래 페이지의 제목이 남는다. 홈 화면에 추가할 때 쓰는 아이콘과 이름(`apple-touch-icon`, 웹 매니페스트)은 dsh의 것 그대로다.

### 화면이 프로젝트를 읽고 바꾸는 길 — `ctx.csShell`

3-2에서 만들었다(2026-11-29). 셸의 브라우저 절반이 서비스 하나를 내놓고(`ctx.provide("csShell", …)`), 프로젝트 틀에 꽂히는 화면 패키지는 진입점의 `inject`에 `"csShell"`을 적어 쓴다. 타입은 `@cs/ui-shell/service`에 있다(타입만 있는 모듈이다). 설계는 `docs/archive/PLAN_3-2.md` "계약 ①"이다.

| 멤버 | 주는 것 |
| --- | --- |
| `project` | 열린 프로젝트의 상태. 구독 가능한 값 `{ projectId, sessionId, phase, state, error, revision }`이고 `state`가 화면용 API의 `WireState`다. `phase`는 `none`(홈)·`loading`·`ready`·`failed` |
| `catalog`, `operations`, `operationLabels` | 카탈로그 항목, 연산의 목록(`{ name, label, agent }`), 연산 이름 → 한국어 이름표. 첫 프로젝트가 열릴 때 읽고 스트림의 `catalog` 이벤트에 다시 읽는다 |
| `api` | 화면용 API를 열린 프로젝트에 대해 사용자로 부른다: `run`, `check`, `undo`, `redo`, `cancelRecord`, `decideProposal`, `history`, 기능 컴포넌트의 라우트용 `get`·`post`·`upload` |
| `refresh()`, `reportFailure(failure)`, `reportNotice(message)`, `cite(citation)`, `showChat()`, `showRightTab(kind)`, `openView(viewId, target?)`, `viewFields`, `setViewFields(patch)` | 지금 다시 읽기, 셸의 알림으로 실패·성공 안내 보이기, 채팅 입력창에 `@[이름](cs:<종류>/<id>)` 인용 넣기(Cordis `slash/input-insert-text` → `requestDraftInitialization` → 클립보드 복사+토스트 폴백, 7-1), 우측 패널의 채팅/에셋/기록 탭 펴기, 가운데 화면 탭 이동과 일회성 포커스 요청(`request`/`take()`) 전달(좁은 화면 `< 768px`에서는 우측 패널 자동 접기, 7-1), URL 해시와 동기화되는 뷰 필드 읽고 고치기(7-0) |

- **상태는 한 벌이고 스트림도 하나다.** 화면마다 따로 읽으면 화면 수만큼 `EventSource`가 열린다(HTTP/1.1은 출처 하나에 연결 여섯까지다). 화면 패키지는 `fetch`와 `EventSource`를 직접 쓰지 않는다.
- **피드는 셸의 열린 프로젝트를 따른다.** 프로젝트가 바뀌면 스트림을 닫고 상태를 비운 뒤(`loading`) 새 프로젝트의 상태를 읽고 스트림을 연다. 홈이면 `none`이고 스트림이 없다. 늦게 온 응답은 버린다(프로젝트가 바뀔 때마다 커지는 번호와 읽기의 순번).
- **이벤트가 오면 통째로 다시 읽는다.** 스트림의 `record`·`update`·`line`·`ready`에 150ms 뒤 한 번 읽는다(몰려 오는 이벤트는 한 번으로 모인다). 쓰기에 성공한 화면은 따로 다시 읽지 않는다.
- **진행은 다시 읽지 않고 받는다**(4-2, 2026-11-30). `csShell.progress`는 끝나지 않은 기록의 진행을 기록 id로 든 구독 가능한 값이다. 상태를 읽을 때 `state.progress`로 채우고, 스트림의 `progress` 이벤트가 오면 그 기록의 값만 바꾼다(상태를 다시 읽지 않고, `project`의 값도 바뀌지 않는다). 끝난 기록의 값은 다음 읽기에서 빠진다. 갤러리의 실행 중인 기록 줄과 생성 화면의 배치가 노드 이름, 단계, 몇째 실행인지를 보인다.
- **읽기가 실패하면** `failed`이고 앞의 상태는 남는다. 다음 이벤트나 `refresh()`에 다시 읽는다.
- **프로젝트에 속하지 않는 라우트는 `csShell.globalApi`로 부른다**(3-5, 2026-11-30). `api`의 호출은 열린 프로젝트를 위한 것이라 프로젝트가 없으면 거절한다. 서버 등록부처럼 프로젝트 밖의 라우트는 `globalApi.get`·`globalApi.post`로 부른다(홈에서 연 설정 화면이 쓴다). 실패는 같은 `ApiFailure`다.
- **`api.run`은 실패한 기록을 거절로 바꾼다**(3-6, 단위 시험, 2026-11-29). 실행하다 실패했거나 멈춘 연산은 서버가 200으로 답하고 기록의 `status`가 `failed`·`cancelled`다. 화면이 그것을 성공으로 보면 초안을 지우거나 다음 호출로 넘어가므로, 셸이 기록의 코드와 글을 실은 `ApiFailure`로 거절한다. 대기·실행 중인 기록(배경 연산)은 그대로 돌려준다.
- **셸이 목록에서 빼는 중인 프로젝트는 읽지 않는다**(`ShellState.removing`). 빼는 동안에도 이벤트가 오는데, 그때 읽으면 이미 없는 프로젝트를 읽어 404가 난다.
- **`api`의 호출은 부르는 순간의 열린 프로젝트로 간다.** 그래서 시간이 걸리는 동작은 시작한 프로젝트에 묶는다: 차례를 기다리는 올리기는 대기열에 넣을 때의 프로젝트와 세션을 `upload`의 질의에 적어 보내고(프로젝트를 적은 호출은 그 프로젝트가 열려 있지 않아도 간다), 호출 여럿으로 나뉘는 동작은 프로젝트가 바뀌면 나머지를 부르지 않는다. 에셋 id는 내용의 해시라 두 프로젝트에 같은 id가 있을 수 있다.
- **연산 입력의 ref는 문자열이다**(`RunCall.inputs`): 에셋은 id 그대로, 기록의 출력은 `<기록>#<출력>`, 버전은 `<id>@<버전>`이다.
- React 컴포넌트는 서비스를 직접 보지 않는다. 화면 패키지의 `apply`가 등록의 `inject`로 동작 함수와 `hooks`(구독 가능한 값)를 넘기고, 컴포넌트는 `useProject(selector)` 같은 훅으로 읽는다.

### 갤러리 — `@cs/ui-gallery`

프로젝트 틀의 첫 화면이다(3-2, 2026-11-29. `cs.center.view`의 `cs-gallery`, 번들 행 `cs-ui-gallery`). 에셋 기능 컴포넌트의 라이브러리(`components.asset`)와 파일의 사실(`assets`)을 합쳐 그리고, 바꾸는 것은 전부 에셋의 연산을 사용자로 실행한다(`asset.review`, `asset.move`, `asset.tag`, `asset.delete`, `asset.folder_*`). 올리기는 에셋의 라우트(`POST /api/cs/asset/upload`)다.

```
packages/ui-gallery/src/client/
  contract.ts   화면이 그리는 모양(GalleryItem, GalleryFilter, PendingGroup …)과 동작의 얼굴
  model.ts      상태 → 모양의 순수 함수(합치기, 거르기, 폴더 나무, 검토 대기 묶음, 고르기)
  actions.ts    연산 호출과 올리기(동시에 셋). 실패는 셸의 알림으로 간다
  parts.ts      틀과 칸 사이의 props 계약
  Gallery.tsx   틀: 필터와 고른 것의 상태, 위쪽 줄, 진행 줄, 타일, 묶음 동작, 올리기
  FolderPane · DetailPane · CompareDialog   폴더 칸, 상세 칸, 비교 창
```

- 기본 보기는 채택된 에셋이다. 검토 대기는 만든 기록(배치)별 묶음으로 보이고 묶음 단위로 채택·보류한다.
- 화면의 삭제는 확인 창을 거쳐 바로 실행한다. 제안은 에이전트의 호출에만 걸리고, 실행 취소로 되돌릴 수 있다.
- 끝나지 않은 기록은 상태(대기·실행 중)와 멈추기 버튼, 그리고 진행을 알린 기록이면 노드 이름·단계·몇째 실행인지를 보인다(4-2. `csShell.progress`).
- 가운데가 좁으면(채팅 패널이 펴진 보통의 경우) 갤러리가 자기 폭에 따라 칸을 접는다: 상세가 열리면 폴더 칸을(880px 이하), 더 좁으면 타일 칸을 접는다(460px 이하). 420px 이하(모바일 포함)에서는 도구 모음의 "폴더" 버튼(`[data-cs-gallery-folders-toggle]`)으로 폴더 칸을 전체 폭으로 열고 닫기 버튼이나 폴더 선택으로 목록으로 돌아온다(3-8, 2026-12-01). 비교 창은 `768 px` 아래에서 전체 너비에 가까운 대화상자와 2열 격자로 접힌다.
- 7-0(2026-12-03, **띄워 확인**): 우측 사이드바 `cs-right-assets`(`에셋` 탭)를 같은 패키지에 등록해 다른 화면이 가운데에 있을 때도 검색·2열 그리드·타일 드래그(`application/x-cs-asset-id`, `application/x-cs-asset-kind`)·클릭 시 `openView("cs-gallery", { assetId })` 상세 이동을 제공한다. 가운데 그리드 타일에도 같은 드래그 MIME을 붙이고, 내부 에셋 드래그 중에는 파일 올리기 드롭 오버레이를 띄우지 않는다.
- 7-1(2026-12-03, **띄워 확인**, `tests/integration/cross-view-flow.test.ts`): 상세 머리의 `CiteButton`("채팅에 인용")이 `cs:asset/<id>`를 채팅에 넣고, 이미지·영상·오디오 상세는 `UseInWorkflowDialog`("워크플로 입력으로 사용" → `cs-workflow` `{ workflowId, fieldId, assetId, tab: "run" }`)로 워크플로 실행 입력을 바로 채운다. 이미지 상세는 `AddToReferenceDialog`("레퍼런스로 추가")로 캐릭터·장소·화풍의 역할에 레퍼런스를 추가한다(채택 전 에셋 선택 시 경고 표시 및 수동 채택 유도).

### 채팅 안의 카드 — `@cs/ui-chat-cards`

3-4에서 만들었다(2026-11-29. 번들 행 `cs-ui-chat-cards`). 에이전트가 부른 우리 도구(`cs_*`)를 dsh의 대화 안에 카드로 그린다. 호스트 절반은 비어 있다: 카드가 읽는 것은 연산 도구가 결과에 싣는 메타(`{ record, tool, status, outputs }`. "에이전트가 쓰는 도구")와 셸의 피드이고, 결정은 화면용 API로 간다. 설계는 `docs/archive/PLAN_3-4.md`다.

| 자리 | 슬롯 | 그리는 것 |
| --- | --- | --- |
| 도구 줄 | `tool.call.toolview`(열쇠는 도구 이름 그대로. 에이전트 도구마다 하나씩 등록한다) | 부르는 중: 연산의 이름표와 에이전트가 적은 이유. 결과: 결과 카드 또는 제안 카드 |
| 턴 꼬리 | `conversation.chat.turnTail`(닫힌 턴에만) | 그 턴의 제안 카드와 그 턴이 만든 에셋의 썸네일 줄 |

- **결과 카드**: 연산의 이름표, 기록의 상태, 만든 에셋, 실패의 글. **제안 카드**: 이름표, 이유(`intent`), 입력 에셋, 파라미터의 요약, 그리고 대기 중이면 승인·거절. 결정된 뒤에는 "승인됨"(실행된 기록의 결과 카드와 함께) 또는 "거절됨"이다.
- **상태는 지금 프로젝트 상태에서 읽는다.** 메타는 "어느 기록, 어느 제안인가"만 알려 준다. 그래서 턴이 끝난 뒤의 결정, 대기에서 끝남으로 바뀐 기록, 새로고침이 카드에 반영된다. 상태에 그 기록·제안이 없으면(실행 취소, 다른 프로젝트) 버튼 없이 그렇게 적는다.
- **끝난 턴의 도구 호출은 dsh가 접는다.** 승인 버튼이 접힌 줄 뒤에 숨지 않게 턴 꼬리에 제안을 다시 그린다. 접힘을 푸는 장치는 쓰지 않는다.
- **버튼은 제안이 대기 중이고 그 제안의 세션(위임된 세션의 제안이면 위임한 세션, 8-3)이 카드가 그려진 세션일 때만 있다.** 결정은 `csShell.api.decideProposal`(화면용 API, 사용자로) 하나이고, 같은 제안의 요청이 나가 있는 동안에는 다시 보내지 않는다.
- **도구 줄의 등록은 연산 목록(`csShell.operations`)을 따른다.** 목록이 바뀌면 등록을 더하고 뺀다. 등록한 도구 줄은 dsh의 기본 줄로 물러날 수 없어서, 메타가 없는 결과는 줄을 직접 그린다.
- 파라미터의 요약은 순수 함수다(`summary.ts`): 제안이 되는 연산(삭제, 생성, 렌더, 캐릭터 프로필 등)에는 연산별 요약이 있고 나머지는 값의 종류별 일반 요약이다.
- 프리셋(`@cs/preset`)의 제안은 프로젝트의 기록이 아니라서 이 카드가 그리지 않는다. 프리셋 화면 패키지가 같은 두 슬롯에 자기 카드를 그린다(아래 "그 밖의 화면").
- 7-1(2026-12-03, **띄워 확인**, `tests/integration/cross-view-flow.test.ts`): `jump.ts`의 순수 함수가 연산과 기록 상태를 읽어 대상 화면 점프(`ViewJump`)를 계산한다. 결과·제안 카드 머리에 `"열기"` 버튼을 두어 생성 배치(`cs-generation`)·문서(`cs-document`)·캐릭터(`cs-character`)·워크플로(`cs-workflow`)·에셋(`cs-gallery`)·관리(`cs-manage`)로 바로 이동하고(제안 카드 내부의 중첩 결과 카드에는 중복 버튼을 숨긴다), `AssetStrip`의 라이브러리 에셋 타일 클릭은 해당 에셋 상세(`cs-gallery`)로 이동한다(라이브러리를 떠난 에셋은 기존 라이트박스/링크 폴백 유지).
- **검수 카드**(8-0, **띄워 확인**, `tests/integration/review.test.ts`, 2026-12-03): `cs_review_submit`의 결과 카드(`ReviewCardView`)는 전체 판정 배지와 수("통과 1 · 반려 2"), 요약, 대상마다의 줄(판정, 메모, 이슈마다 심각도·분류·원인 단계 태그·내용·고칠 점)을 그린다. 검수 기록은 히스토리 밖이라 `proj.records`에 없으므로 카드는 호출의 인자를 읽고, 대상이 지금 어디에 서 있는지는 살아 있는 `review` 조각에서 읽는다(이 검수의 미해결·풀림·뒤의 검수가 덮음·통과 유지). 미해결인 줄에만 "해결됨으로 표시"(사용자의 `review.resolve`)가 있다. 참조 꼴의 대상은 누르면 그 화면으로 간다(`jump.ts`의 `referenceJumpOf`). `review.resolve`의 제안은 기존 제안 카드가 대상 줄과 함께 그린다.
- **하위 에이전트의 제안과 검수**(8-3, **띄워 확인**, `tests/integration/drama-goal.test.ts`, 2026-12-03): 디렉터의 흐름에서 일은 위임된 자식 세션이 하는데, 부모의 채팅은 자식을 "Create subagent" 한 줄로만 보이고 내비게이터는 자식 세션을 싣지 않는다. 그래서 채팅의 **마지막으로 닫힌 턴**의 꼬리가 그 채팅이 위임한 세션들의 것을 두 묶음으로 그린다(`parent_session`이 이 채팅의 세션인 것). "하위 에이전트의 제안"(`data-cs-delegated="proposals"`)은 대기 중인 제안의 카드이고 승인·거절을 여기서 받는다(결정되면 묶음에서 빠진다). "하위 에이전트의 검수"(`data-cs-delegated="reviews"`)는 최근 검수 셋의 카드다: 자식의 호출이 이 채팅에 없으므로 카드를 `review` 조각에서 만든다(`review.ts`의 `reviewCardFromState`). 조각은 대상마다 마지막 판정만 가지므로, 이 검수가 지금 판정인 대상은 줄 전체를, 뒤의 검수가 덮은 대상은 이름과 "뒤 검수로 바뀜" 표시만 그린다(판정 태그 없음). "해결됨으로 표시"도 여기서 된다. 턴 꼬리 슬롯은 자기 턴만 받고 마지막 턴인지를 알려 주지 않아서, 꼬리들이 자기가 그려진 턴을 등록하고 세션마다 가장 큰 번호의 꼬리가 묶음을 그린다(`turn-tails.ts`). 부모의 턴이 열려 있는 동안에는 직전에 닫힌 턴의 꼬리에 있다. 내비게이터의 제안 수(`data-cs-session-proposals`)도 자식의 제안을 부모의 줄에 센다(`@cs/ui-shell`의 `pendingProposalCounts`). 프리셋(`@cs/preset`)의 제안은 다른 테이블이라 이 묶음에 없고, 자식이 낸 것도 프리셋 화면의 "에이전트의 제안" 패널에서 결정한다(**소스 확인**). dsh가 긴 대화에서 마지막 턴을 화면에서 내리면 묶음은 그려진 턴 가운데 마지막 것으로 옮겨 간다(**미확인**: 그런 대화로 보지 않았다).

### 그 밖의 화면 — 캐릭터, 문서, 프리셋, 기록, 관리

3-6에서 만들었다(2026-11-29). 화면 하나가 패키지 하나이고 프로젝트 틀의 탭 하나다. 모두 갤러리와 같은 층(`contract` · `model` · `actions` · React 컴포넌트 · `strings`)이고 호스트 절반은 비어 있다. 아래는 화면마다의 조합 시험으로 확인했다(**띄워 확인**, 2026-11-29). 설계는 `docs/archive/PLAN_3-6.md`다.

| 화면 | 패키지 | `cs.center.view`의 id, 순서 | 읽는 것 | 바꾸는 것 |
| --- | --- | --- | --- | --- |
| 레퍼런스(7-4 전에는 캐릭터) | `@cs/ui-character` | `cs-character`, 30 | `components.char`·`loc`·`style`, `assets` | `char.*`·`loc.*`·`style.*` 연산(사용자로) |
| 문서 | `@cs/ui-document` | `cs-document`, 40 | `components.doc`, 본문은 에셋 파일 라우트 | `doc.*` 연산, 가져오기는 `asset/stage` 뒤 `doc.import` |
| 프리셋 | `@cs/ui-preset` | `cs-preset`, 50 | `/api/cs/preset…` 라우트(프로젝트 상태 밖) | 같은 라우트 |
| 기록 | `@cs/ui-history` | `cs-history`, 80 | `POST /api/cs/history`, `components.proj` | `undo`의 `to`, `stale/accept`, `record/cancel` |
| 관리 | `@cs/ui-manage` | `cs-manage`, 90 | `components.gen`·`components.blender`, `GET /api/cs/storage` | `gen.settings`, `blender.settings`, `storage/check`, `storage/mirror` |

- **목록과 상세의 두 칸은 자기 폭으로 접는다.** 가운데가 640px 아래면 목록이나 상세 하나만 보이고 상세에 돌아가기 버튼이 생긴다(컨테이너 쿼리).
- **고치는 폼은 초안을 들고, 초안은 자기가 시작한 자리를 기억한다.** 캐릭터의 프로필 폼은 초안을 시작한 때의 캐릭터를, 문서는 본문 파일의 id와 고친 때를 기억하고, 저장은 그 자리에서 달라진 칸만 보낸다. 초안이 있는 동안 밖에서(에이전트, 다른 창) 같은 것이 바뀌면 초안을 지우지 않고 알림을 띄워 사용자가 고른다(불러오기, 내 것으로 덮어쓰기). 자기 저장이 스트림으로 돌아온 것은 남의 변경으로 치지 않는다.
- **화면의 쓰기는 사용자의 실행이다.** 캐릭터 프로필 쓰기와 삭제처럼 에이전트에게는 제안인 연산도 화면에서는 바로 실행되고(삭제는 확인 창 뒤), 실행 취소로 되돌린다.
- **캐릭터**: 프로필(이름, 요약, 긴 글 여섯, 태그 둘), 대표 이미지, 역할별 레퍼런스(더하기·빼기·역할과 메모 고치기), 역할 목록 고치기, 다른 프로젝트에서 복사. 이미지는 프로젝트의 에셋에서 고른다(`@cs/ui-kit`의 `MediaPickerDialog`). 한 번에 12장 넘게 더하면 호출을 나누고, 그 사이에 열린 프로젝트가 바뀌면 멈춘다. 에이전트의 프로필 제안이 대기 중인 캐릭터에는 표시만 있다(결정은 채팅의 카드에서). 7-1에서 `request.target.characterId` 포커스(`handledReqSeq` 동기화)와 헤더 `CiteButton`("채팅에 인용", `cs:character/<id>`)을 더했다(**띄워 확인**, 2026-12-03).
- **문서**: 글 문서는 원문 그대로 고친다(Markdown 미리 보기는 없다). 저장은 본문 전체를 보낸다(`doc.update`의 `content`). 버전을 골라 읽고 되돌린다(`doc.restore`). 링크는 `http`·`https`일 때만 링크로 그리고 새 탭에서 연다(`rel="noreferrer noopener"`). 7-1에서 `request.target.documentId` 포커스와 헤더 `CiteButton`(`cs:document/<id>`)을 더했다(**띄워 확인**, 2026-12-03).
- **프리셋의 맥락 태그와 기본 템플릿**(8-2, **띄워 확인**, `preset-view.test.ts`, 2026-12-03): 편집기의 "맥락" 절에서 계열·역할·종류를 칩으로 켜고 끈다(`data-cs-preset-context`), 목록의 줄에 태그가 보인다(`data-cs-preset-tags`), 제안 카드는 태그의 바뀌기 전과 뒤를 보인다. "기본 템플릿 추가" 버튼은 무엇이 생기는지를 적고, 누른 뒤에는 만든 것과 건너뛴 것을 알린다.
- **프리셋은 전역이라 프로젝트 상태에 없다.** 화면이 라우트를 직접 읽어 작은 저장소에 두고, 화면이 뜰 때·자기 쓰기 뒤·피드의 `revision`이 바뀔 때(듣는 화면이 있을 때만) 다시 읽는다. 탭 머리에 "모든 프로젝트에 적용된다"고 적는다. 자동 개선 스위치에는 그것이 무엇을 허락하는지를 한 줄로 적는다.
- **프리셋 제안의 카드**: 채팅 안(`tool.call.toolview`의 `cs_preset_create`·`cs_preset_update`, `conversation.chat.turnTail`의 `cs-preset-cards`)과 프리셋 탭의 "에이전트의 제안"에 같은 카드를 그린다. 카드는 무엇이 바뀌는지(부분 수정이면 바뀌기 전과 뒤, 통째면 새 글)를 보이고 대기 중이면 승인·거절을 받는다. 도구 줄의 카드는 도구가 결과에 싣는 메타(`{ proposal, status, preset }`)의 제안 id로 제안을 찾고, 턴 꼬리는 세션과 턴으로 찾는다. 자동 개선으로 바로 적용된 것은 "자동 적용됨"이고 버튼이 없다.
- **기록**: 히스토리 줄의 기록을 최신부터 50개씩 읽는다. 설정과 제안의 기록은 줄 밖이라 목록에 없다. 행이 지금 위치의 앞인지 뒤인지는 라우트의 답이 아니라 지금 상태(`head`, `proj.records`)로 다시 셈한다(위치를 옮긴 뒤 먼저 읽어 둔 쪽의 값이 낡는다). "여기로 이동"은 줄 위의 어느 기록으로든 간다(앞으로도 뒤로도). 오래된 결과의 "그대로 쓰기"는 지금 위치 뒤에 새 기록을 쓰므로, 뒤에 단계가 있으면 그것이 버려진다고 묻는다. 7-0에서 우측 사이드바의 `cs-right-history`(`기록` 탭)도 별도 `rightStore`와 `data-cs-right-history*` 마커로 격리 등록해 다른 화면을 보는 중에도 실행 취소·다시 실행·시점 이동·`stale` 수락·실행 중단을 다룬다(**띄워 확인**, 2026-12-03). 7-1에서 두 기록 화면 행(`place === "after"` 제외)에 `"화면에서 열기"` 버튼과 라이브러리 출력 썸네일 클릭(`cs-gallery` 포커스)을 더했다(**띄워 확인**, 2026-12-03).
- **관리**: 에이전트의 생성·렌더를 묻지 않고 돌릴지의 스위치(Blender 것은 조각과 연산이 둘 다 있을 때만 보인다: 작업 서버를 주지 않으면 조각만 있고 연산은 없다), 내보내기 ZIP과 백업 ZIP의 내려받기 링크, 스토리지의 대상·연결 확인·지금 복제와 마지막 작업의 수. 복제가 도는 동안 2초마다 상태를 읽고, 읽기가 실패하면 간격을 늘려(30초까지) 계속 읽는다. 대상 줄에는 끝점의 호스트와 버킷만 보이고 열쇠는 오지 않는다.
- **예약의 화면은 없다.** dsh의 "Automation tasks" 화면이 예약을 보이고 고친다.

### 워크플로와 생성의 화면 — `@cs/ui-workflow`, `@cs/ui-generation`

3-3에서 만들었다(2026-11-30. `cs.center.view`의 `cs-workflow`(순서 20)와 `cs-generation`(25), 번들 행 `cs-ui-workflow`·`cs-ui-generation`). 다른 화면과 같은 층이고 호스트 절반은 비어 있다. **생성 프로바이더(4-2)가 아직 없어서, 화면이 보는 것은 카탈로그 계약뿐이고 조합 시험은 시험용 가짜 프로바이더로 돈다**(**띄워 확인**, 조합 시험 `workflow-view`·`generation-view`, 2026-11-30). 번들만으로 띄우면 실행할 자리가 없다고 보인다. 설계는 `docs/archive/PLAN_3-3.md`다.

- **워크플로 화면**은 템플릿을 다룬다: 목록, 파일에서 가져오기(API 형식 JSON이나 ComfyUI PNG를 `asset/stage`에 올린 뒤 `workflow.create`), 다른 프로젝트에서 복사(`workflow.copy`), 이름·설명·기본 실행 자리 고치기와 삭제. 상세는 정보·노출 필드·실행의 세 칸이다.
- **노출 필드는 고치고 빼고 순서를 바꾼다**(이름표, 기본값, 범위, 선택지, 여러 줄). 저장은 `workflow.update`에 목록 전체를 보낸다. 그래프는 바꾸지 않는다. 선택 필드의 선택지는 그래프에 그대로 들어가는 글이라 적은 그대로 다룬다(대소문자만 다른 둘은 서로 다른 선택지이고, 쉼표와 공백도 글의 일부다. 태그 입력 부품은 이것들을 정규화하므로 쓰지 않고 `OptionsEditor`를 둔다). 새 필드는 4-4에서 더했다: 노출할 수 있는 입력의 후보를 화면용 라우트 `/api/cs/workflow/candidates`가 준다(위 "서버 조회", 아래 "서버 조회의 화면").
- **실행 폼**은 저장된 필드에서 만든다(글, 수와 슬라이더, 스위치, 선택, 시드와 "무작위", 이미지·오디오·영상은 프로젝트의 에셋에서 고른다). 실행은 `gen.run`이다: 시드와 미디어가 아닌 필드의 값은 손대지 않은 것까지 전부 `values`로(서버는 요청이 비운 필드를 실행할 때의 기본값으로 채우므로, 값을 다 적은 요청만 나중에 기본값이 바뀌어도 같은 값으로 다시 돌릴 수 있다), 고른 에셋은 `media` 입력과 그것이 채우는 필드의 목록(`media_fields`, 같은 순서)으로 보낸다. 무작위 시드는 값을 보내지 않는다(실행마다 새로 뽑힌다). 누르면 먼저 `operation/check`로 거절 사유를 받아 있으면 보내지 않고 그 글을 보인다. 폼의 값은 워크플로마다 화면에 남고(저장하지 않는다), 필드가 바뀌어 맞지 않게 된 값은 버린다.
- **고른 에셋은 라이브러리에 있을 때만 쓴다.** 상태의 `assets`에는 지운 에셋도 남으므로(들인 기록이 남는다) 라이브러리(`components.asset.items`)로 가린다. 쓸 수 없게 된 에셋이 있으면 실행을 잠그고 어느 필드인지 적는다.
- **실행 자리**는 카탈로그의 `graph` 항목이다(`csShell.catalog`). 항목이 없으면 그렇게 적고 실행을 잠근다. 서버가 답하지 않은 항목(`problem`)은 그 글과 함께 고를 수 있다.
- **생성 화면**은 배치를 본다. 배치는 조각에 없고 `components.proj.records`의 `gen.run` 기록이 곧 배치다(결과는 기록의 `report`). 목록(전체·진행 중·검토 대기가 있는 것·실패)과 상세(실행마다의 출력과 시드와 실패의 글, 쓴 값)다. 저장소도 폴링도 없다: 피드의 상태에서 순수 함수로 그린다.
- **검토는 에셋의 연산이다**(`asset.review`). 출력 하나씩, 또는 대기 중인 것 전부를 한 호출로 채택·보류한다. 라이브러리를 떠난 출력은 그렇게 적고 버튼이 없다.
- **"같은 값으로 다시 실행"은 배치가 실제로 돈 자리와 값으로 `gen.run`을 다시 부른다.** 실행 자리는 요청에 적힌 것이 없으면 결과(`report.target`)의 것을 쓴다(요청이 비워 두면 서버가 워크플로의 지금 기본 자리를 골라 다른 서버에서 돌 수 있다). 다음 경우에는 막고 이유를 적는다: 워크플로가 없어졌다, 요청이 값을 적지 않은 필드가 있는데 그 뒤에 워크플로가 바뀌었다(그때 쓴 기본값을 상태에서 알 수 없다. 에이전트의 호출처럼 값을 다 적지 않은 배치가 여기에 든다), 그 자리가 카탈로그에 없다, 상태의 답이 긴 글을 잘랐다(`WIRE_PARAM_CHARS`), 미디어 입력의 에셋을 알 수 없다.
- **진행은 기록의 상태와, 실행 중인 배치가 알린 세부다**(대기·실행 중·끝남·실패·멈춤. 세부는 노드 이름·단계·몇째 실행인지이고 4-2에서 더했다. 목록의 줄에는 글로, 상세에는 막대로 보인다). 끝나지 않은 배치에는 멈추기가 있다(`record/cancel`).
- **7-1 화면 간 연결과 인용**(**띄워 확인**, 2026-12-03, `tests/integration/cross-view-flow.test.ts`): 워크플로 화면은 `request`(`{ workflowId, tab?, fieldId?, assetId? }`)를 받아 실행 탭 전환과 미디어 입력 프리필을 수행하며, 상세 헤더 `CiteButton`(`cs:workflow/<id>`)과 시작한 배치 옆 `"배치 보기"` → `cs-generation` 이동을 제공한다. 생성 화면은 `request.target.recordId`로 SSE 반영 전 새 배치까지 바로 선택·포커스하며, `CiteButton`(`cs:record/<id>`), 워크플로 이름 클릭 → `cs-workflow` 이동, 출력 타일 `"갤러리"` 버튼 → `cs-gallery` 상세 이동을 제공한다.

**서버 조회의 화면 (4-4, 2026-11-30).** 읽기 연산은 화면에서 부를 수 없으므로, 워크플로 기능 컴포넌트가 내는 읽기 전용 GET 라우트 셋(`@cs/workflow/lookup-wire`의 `LOOKUP_ROUTES`: `candidates`, `server-runs`, `readiness`)을 셸의 `api.get`으로 읽는다. 세 라우트가 없는 호스트(404)나 모르는 모양의 답은 읽기 실패로 조용히 떨어진다(토스트 없음). 아래는 단위 시험과 조합 시험 `tests/integration/workflow-lookups-view.test.ts`로 확인했다(**띄워 확인**, 시험이 띄운 가짜 ComfyUI 서버, 밝은·어두운 테마에서 콘솔 문제 0건, 2026-11-30): 필드를 더해 저장하는 것, 서버의 실행에서 가져오고 다시 열면 그 실행이 가져온 것으로 표시되는 것, 서버에 없는 노드가 있는 워크플로의 준비 점검 줄. 배치 상세의 경고 줄은 단위 시험으로만 봤다(**소스 확인**).

- **필드 더하기.** 노출 필드 칸의 "필드 더하기"가 후보(`candidates?project=&workflow=`)를 받아 노드별로 묶어 보인다(노드 제목이나 클래스, 입력 이름, 지금 값, 종류). 이미 노출됐거나 초안 목록에 있는 입력은 보이되 고를 수 없다. 12개를 넘으면 거르는 칸이 생기고, 노드 정보를 읽지 못한 답(`catalog: false`)에는 종류를 값으로 짐작했다는 한 줄이 붙는다. 고르면 후보의 `field`가 초안 목록 끝에 붙고, 저장은 지금처럼 `workflow.update`다(필드 100개 한도는 `listProblem`이 본다).
- **서버의 실행 기록에서 가져오기.** 목록의 가져오기 줄에 "서버의 실행 기록에서"가 있다. 자리를 고르고(하나면 고르지 않는다) 그 자리의 실행(`server-runs?project=[&provider=&target=]`: 때, 노드 수, 클래스 몇 개)을 골라 `workflow.import_run`을 사용자의 이름으로 부른다(`/api/cs/operation`, 파라미터는 `ImportRunParams`: `target`은 고른 자리, `run`, 이름을 적은 때만 `name`). 이미 가져온 실행은 그 템플릿의 이름과 함께 표시하고 그대로 고를 수 있다. 기록을 주지 않는 자리(`supported: false`)와 읽지 못한 자리(`ok: false`)는 호스트의 설명을 그대로 보인다. 만든 뒤에는 파일에서 가져온 때처럼 새 템플릿이 선택된다.
- **서버에 저장된 워크플로에서 가져오기**(4-5, `ImportSavedDialog`). 목록의 가져오기 줄에 "서버에 저장된 워크플로"가 있다. 자리를 고르고(하나면 고르지 않는다) 그 자리의 라이브러리(`server-saved?project=[&provider=&target=]`: 이름, 폴더, 바뀐 때, 크기)에서 찾아 하나를 고르면 이름 칸이 파일 이름으로 채워지고, `workflow.import_saved`를 사용자의 이름으로 부른다(파라미터는 `ImportSavedParams`). 실패는 토스트가 아니라 대화상자 안에 사유의 문장으로 남고 대화상자는 열린 채다(없는 노드의 이름, 다시 저장하라는 안내 등). 변환하면서 알릴 것(`notes`)이 있으면 닫기 전에 목록으로 보인다. 모양과 흐름과 스타일은 실행 기록의 대화상자와 같다(같은 CSS 모듈). 조합 시험 `workflow-lookups-view`의 (d)로 확인했다(**띄워 확인**, 밝은·어두운 테마, 2026-11-30).
- **준비 점검.** 실행 칸의 자리 아래, 실행 폼 위에 한 줄이 있다(`readiness?project=&workflow=[&provider=&target=]`): "준비됨", 아니면 "없는 노드 n개 · 없는 모델 파일 n개 · 확인할 수 없는 모델 파일 n개"이고 펼치면 목록이 나온다. 계열 경고는 경고 색으로, 찾은 계열(파일 → 계열 이름)은 보조 글로 붙는다. 워크플로나 자리가 바뀌면 다시 읽고, 늦게 온 옛 답은 버린다(최신 요청만 센다). 점검은 알려 주기만 하고 실행 단추를 잠그지 않는다. 자리가 없으면 줄이 없고(기존의 "실행할 자리가 없다" 안내만), 점검하지 못한 답은 조용한 한 줄로 보인다.
- **생성 화면의 경고.** 배치의 `report.warnings`(`gen.run`의 보고에 4-4가 더한 칸. 없을 수 있다)가 있으면 상세에 경고 줄로 보인다.

### 설정 화면 — `@cs/ui-settings`

3-5에서 만들었다(2026-11-30. 번들 행 `cs-ui-settings`). dsh 설정 화면의 절 하나다(슬롯 `settings.section`, id `cs-comfy-servers`, 이름 "ComfyUI 서버", Models 바로 다음). 가운데의 프로젝트 화면이 아니다: 서버는 프로젝트에 속하지 않고, 설정은 프로젝트를 열지 않은 홈에서도 연다. 호스트 쪽은 4-1의 `@cs/comfy-servers`다("서버 등록"). 아래는 단위 시험과 조합 시험 `tests/integration/settings-view.test.ts`로 확인했다(**띄워 확인**, 시험이 띄운 가짜 ComfyUI 서버, 2026-11-30). 상세는 `docs/archive/PLAN_3-5.md`.

- **한 번에 하나를 그린다**(절의 본문은 약 470 px다): 서버 목록, 더하기·고치기 폼, 서버 하나의 모델 파일 목록.
- **목록**: 서버마다 이름, 종류, 주소, 키가 저장됐는지(꼭 있어야 하는 키가 없으면 경고), 이번에 해 본 연결 테스트의 결과. 연결 테스트, 모델, 고치기, 지우기(확인 창). 실행 자리가 아닌 종류의 서버(RunPod)에는 "실행 자리 아님" 표시와 한 줄 설명이 붙는다(4-3. `settings-view.test.ts`로 라이트·다크에서 **띄워 확인**, 2026-11-30).
- **폼**: 이름, 종류, 주소와 종류마다의 안내, RunPod의 볼륨 칸 셋, 종류의 비밀 칸. **종류는 실행 자리가 되는 것만 고른다**(`RUNNABLE_SERVER_KINDS`: 로컬, Comfy Cloud, Modal. 4-3, 2026-11-30). 고치는 서버가 그 밖의 종류(이미 등록된 RunPod)면 그 종류도 목록에 남아 지금 값을 보인다. 비밀 칸은 저장된 값을 보이지 않는다: 저장됐는지만 보이고, 비우면 그대로 두고, 적으면 바꾼다. 꼭 있어야 하지는 않는 키(로컬)는 "저장된 키 지우기"가 있다. 저장하기 전에 그 값으로 연결 테스트를 할 수 있다.
- **"키는 받은 출처에 묶인다"를 폼이 미리 보인다.** 고치는 중에 종류나 그 키가 묶인 출처가 저장된 것과 달라지면 그 칸이 "저장된 값을 쓰지 않는다"고 적고, 꼭 있어야 하는 키면 새 값을 받아야 저장된다(서버도 같은 것을 거절한다).
- **검사는 두 번 한다.** 칸 옆에 한국어로 보이려고 화면이 먼저 보고(이름의 길이와 겹침, 주소의 모양, 볼륨 칸, 꼭 있어야 하는 키), 서버가 그래도 거절한 것은 코드마다의 한국어 문장으로 보인다.
- **적은 키는 폼의 상태와 요청의 본문에만 있다.** 저장소, 오류의 글, 콘솔에 두지 않고 저장이 끝나면 폼과 같이 사라진다. 브라우저가 가입 폼으로 보지 않게 `<form>` 요소를 쓰지 않는다.
- **데이터**는 화면 쪽 저장소가 읽는다(프로젝트 상태와 이벤트 스트림에 없다): 절이 뜰 때와 저장·지우기 뒤, 그리고 실패한 저장·지우기 뒤에 목록을 다시 읽는다. 폴링은 없다. 호출은 셸의 `csShell.globalApi`로 한다(프로젝트 없이 부르는 길).
- 요청이 나가 있는 동안의 잠금은 동작 쪽에 하나만 둔다(저장·지우기는 그 폼과 창을 잠그고, 저장 전의 연결 테스트는 같은 폼의 테스트와 저장만 막는다). 늦게 온 답은 버린다.

**둘째 절 "모델 로그인"**(3-7, 2026-12-01. 같은 패키지의 `src/client/sign-in/`, 슬롯 `settings.section`의 id `cs-sign-in`, Models와 "ComfyUI 서버" 사이). 호스트 쪽은 `@cs/sign-in`이다("모델 로그인"). 조합 시험 `tests/integration/sign-in.test.ts`로 확인했다(**띄워 확인**, 가짜 흐름, 2026-12-01).

- **호스트가 내놓는 흐름이 있을 때만 절이 생긴다.** 진입점이 흐름 목록을 한 번 읽어 비어 있지 않을 때만 등록한다. 읽기에 실패하면 등록하지 않는다.
- **흐름마다 한 줄**: 흐름의 이름, 상태(로그인됨, 로그인 안 됨, 진행 중), 방법마다 "로그인" 버튼, 로그인돼 있으면 "로그아웃"(그 줄 안에서 한 번 더 묻는다).
- **도는 시도**: 흐름의 마지막 알림, 주소가 있으면 "로그인 페이지 열기"(새 탭), 코드가 있으면 크게 보이고 복사 버튼, 프롬프트(고르기는 선택지 버튼, 글은 입력과 "보내기", 비밀은 가려진 입력), "취소". 끝난 시도는 결과 한 줄과, 실패면 호스트가 다듬은 글.
- **넣은 답은 그 입력의 상태와 요청의 본문에만 있다.** 저장소에 두지 않고 보낸 뒤 비운다. `<form>`으로 감싸지 않는다.
- **데이터**는 이 절의 저장소가 읽는다: 절이 열리면 목록을 읽고, 도는 시도가 있는 동안 1초마다 그 시도를 읽고, 시도가 끝나면 목록을 다시 읽는다. 절이 닫히면 타이머를 멈춘다(시도는 호스트에서 계속 돈다). 늦게 온 답과 더 옛 번호의 답은 버린다.
- 흐름이 준 글(영어)은 그대로 보인다. 우리 문자열이 아니다.

### 캔버스 화면 — `@cs/ui-canvas`

7-2에서 DreamVerse `@dv/ui-canvas`를 `@cs/ui-canvas`(번들 행 `cs-ui-canvas`, 프로젝트 틀 `cs.center.view` id `cs-canvas`·`order: 5`·`"캔버스"`)로 이식·구현했다(**띄워 확인**, 2026-12-03. 단위 시험·데스크톱·모바일 다크 테마·가짜 LLM `tests/integration/canvas.test.ts`. 상세는 `docs/archive/PLAN_7-2.md`).

- **호스트 절반·단일 SSE 스트림**: `GET`/`POST /api/cs/canvas/layout`으로 프로젝트별 `<프로젝트>/.comfy-studio/canvas-layout.json` 뷰포트(`{ x, y, zoom }`)를 히스토리 밖 파일에 저장한다. `cs_canvas_read` 에이전트 도구는 추가 `EventSource` 없이 `@cs/api` `CsApi.sendEvent`·`@cs/ui-shell` `subscribeStream("canvas_read")`를 거쳐 브라우저에 질의하고 `POST /api/cs/canvas/agent/answer`로 응답한다(서브에이전트 및 미열림 프로젝트 차단·빠른 실패 처리).
- **브라우저 캔버스·상호작용**: 휠·핀치·터치 패닝/줌(`touch-action: none`), 종류별 카드(`MediaThumb`, 문서 미리보기, 레퍼런스 태그/역할, 대사 음성, 미니 타임라인) 및 진행률, 선택 노드 상위 계보 강조 SVG 간선, 버전 스태킹(`v1..vn`·새 결과 점), `stale` 경고 배지/`"그대로 쓰기"`, 8방향 리사이즈·`F2`/우클릭 이름 변경·`ConfirmDialog` 삭제, 더블클릭 플로팅 에디터(`"같은 설정 재실행"`·`"채팅에 인용"`·`"화면에서 열기"`), 우측 `에셋` 드래그·OS 파일 드롭/`+ 추가` 메뉴, `@cs/ui-chat-cards`·`@cs/ui-history` `canvas.*` 점프 연동을 제공한다.

### 타임라인 에디터 화면 — `@cs/ui-timeline`

7-3에서 DreamVerse `@dv/ui-timeline`과 `@dv/ui-kit`의 파형 코드를 `@cs/ui-timeline`(번들 행 `cs-ui-timeline`, 프로젝트 틀 `cs.center.view` id `cs-timeline`·`order: 10`·`"타임라인"`)으로 이식·구현했다. 갤러리는 `order: 15`로 옮겨 탭 순서가 `캔버스 → 타임라인 → 갤러리`다(**띄워 확인**, 2026-12-03. 단위 시험과 실제 `ffmpeg`·Chromium `tests/integration/timeline-view.test.ts`. 상세는 `docs/archive/PLAN_7-3.md`).

- **호스트 절반이 없다**: 상태와 연산은 6-2의 `@cs/timeline`과 `@cs/api`가 맡고, 이 패키지는 브라우저 절반(`lib/client.js`)만 있다. 타임라인 선택은 URL 해시 칸 `timeline`(`viewFields`)에 남는다.
- **위쪽 프리뷰 플레이어**: 맨 위 활성 비디오 트랙의 `<video>`와 음소거되지 않은 사운드 트랙의 `<audio>`를 `requestAnimationFrame` 재생 헤드에 맞춰 함께 재생한다. 트랙 게인(`-40..0 dB`), 재생 속도(`0.5×`~`2×`), `±5s` 건너뛰기, 자막 오버레이, 전체화면.
- **아래 멀티트랙 편집**: 필름스트립 클립과 Web Audio(`OfflineAudioContext`) 파형 사운드, 드래그 이동·스냅·트랙 간 이동, 양끝 트림, 재생 헤드 분할, 트랙 추가·삭제·이름·음소거·볼륨, 비디오 트랙 순서, 자막 편집 패널, 플레이스홀더(진행 중·실패), `stale`·`superseded` 배너(`그대로 쓰기`·`새 버전으로 교체`), `timeline.export` 진행 추적과 MP4·SRT 링크, 우측 `에셋` 탭·OS 파일 드롭, 키보드 단축키. 단일 클립·사운드와 빈 트랙의 삭제는 바로 하고(`Ctrl+Z`로 되돌린다), 타임라인 삭제·비어 있지 않은 트랙 삭제·자막 비우기는 `ConfirmDialog`를 거친다.
- **다른 화면과의 연결**: 갤러리 상세의 `"타임라인에 넣기"`(비디오·오디오), 캔버스 타임라인 노드의 `"화면에서 열기"`, 채팅 카드·기록의 `timeline.*` 점프(완료된 `timeline.export`의 MP4는 갤러리 상세로).
- **셸 수정**: 프로젝트 안의 화면 전환(`selectView`·`openView`)은 dsh 페이지가 실제로 열려 있을 때만 그 페이지를 닫는다(`ShellHost.leaveOpenPage`). 전에는 매번 `layout.selectPanel(null)`을 불러, 프로젝트의 채팅 세션이 아직 열리는 중에 탭을 바꾸면 dsh의 `openWorkspace`가 취소되어 채팅이 뜨지 않았다.


### 레퍼런스·공용 라이브러리·음성/이미지·계열 지정의 화면 (7-4)

7-4에서 5-3·5-4·6-1·6-1b의 서버 기능을 화면으로 내놓았다(**띄워 확인**, 2026-12-03. 조합 시험 `reference-view.test.ts`·`library-view.test.ts`·`speech-image-view.test.ts`·`model-family.test.ts`. 상세는 `docs/archive/PLAN_7-4.md`). 탭은 늘리지 않았다.

- **레퍼런스 화면**(`@cs/ui-character`. 화면 id는 그대로 `cs-character`, 탭 이름표는 "레퍼런스"): 부탭 `캐릭터 | 장소 | 화풍`(`data-cs-ref-tab`)이 같은 화면 패턴 하나를 종류 서술자(`kinds.ts`: 조각 열쇠, 연산 이름, 한도, 글 칸, id 파라미터, 인용 종류, 문자열)로 그린다. 부탭은 그 조각이 상태에 있을 때만 보이고, 하나뿐이면 줄이 없다. 고른 부탭은 URL 해시 칸 `ref`에 남는다(캐릭터는 칸을 비운다). 포커스 요청은 `{ characterId }`·`{ locationId }`·`{ styleId }`(부탭을 바꾸고 고른다)와 `{ ref }`(부탭만)이고, 채팅 카드·기록·캔버스의 장소·화풍 점프가 이 화면으로 온다. 부탭마다 찾기와 선택을 따로 든다. 프로필 폼의 규칙(초안이 시작한 자리, 달라진 칸만 저장, 밖의 변경 알림), 대기 중인 제안 표시, 프로젝트 간 복사, 12장씩 나눠 더하기는 세 종류가 같다.
- **공용 라이브러리 대화상자**(`@cs/ui-library`. `@cs/ui-kit` 같은 소스 라이브러리다: 번들의 행이 없고 쓰는 화면의 브라우저 번들에 실린다): 레퍼런스 화면(그 부탭의 종류)과 워크플로 화면(`workflow`)의 "공용 라이브러리" 버튼이 연다. "공용 라이브러리" 칸은 그 종류의 공용 항목(이름, 요약, `rev`, 고친 때)에 가져오기·이름 바꾸기·삭제(확인 창)를, "이 프로젝트" 칸은 항목마다 등록·"공용본 갱신"과, 공용본의 `rev`가 더 새로우면 "동기화"를 준다. 라우트(`LIBRARY_ROUTES`)는 `csShell.globalApi`로, 가져오기·동기화는 주인 컴포넌트의 연산(`<컴포넌트>.import_shared`·`sync_shared`)을 사용자의 실행으로 부른다. 라우트의 거절은 코드마다의 한국어 문장으로 대화상자 안에 보인다. 이미 이 프로젝트에 연결된 공용 항목은 다시 가져오지 못한다.
- **음성 합성·이미지 생성**(`@cs/ui-generation`): 생성 화면 머리의 두 버튼(`data-cs-gen-open="speech|image"`)은 그 연산(`speech.synthesize`·`image.generate`)이 등록된 구성에서만 보인다. 폼은 카탈로그 항목의 사실에서 만든다(보이스·형식·속도 범위, 모델·크기·품질·배경·형식·장수, 편집을 받는 자리면 참조 이미지와 PNG 마스크). 계보 인자(캐릭터·장소·화풍)는 이름표로 고른다. 누르면 `operation/check` 뒤에 실행하고 새 배치를 고른다. **배치 목록은 `gen.run`·`speech.synthesize`·`image.generate` 기록을 같이 보인다**(종류 표시 `data-cs-gen-batch-kind`). 오디오 출력은 타일에서 바로 듣는다(`<audio controls preload="none">`). 검토는 같은 `asset.review`이고, "같은 값으로 다시 실행"과 워크플로 링크는 `gen.run` 배치에만 있다.
- **관리 화면의 스위치**(`@cs/ui-manage`): 에이전트의 음성 합성·외부 이미지 생성을 묻지 않고 돌릴지(`speech.settings`·`image.settings`의 `agent_run`). 조각과 실행 연산이 둘 다 있을 때만 보인다(Blender와 같은 규칙).
- **계열 지정**: 설정의 모델 목록(`@cs/ui-settings`)은 계열이 있는 폴더에서 파일마다 계열과 근거(직접 지정·파일 이름·미확인·여러 계열에 맞음)를 보이고 "계열 지정"을 누른 줄에만 고르기를 띄운다(목록이 수천 줄일 수 있다). 워크플로의 준비 점검(`@cs/ui-workflow`)은 지정할 수 있는 자리면 "모델 계열" 절에 파일마다 고르기를 두고, 계열을 모르는 파일이 있으면 "준비됨" 뒤에 그 수를 조용히 붙여 펼칠 수 있게 한다. "자동"은 지정을 지운다. 잘려 보이는 이름(`intact: false`)은 여기서 지정하지 못한다(설정의 목록에서 한다).

## dsh가 맡는 것과 우리가 만드는 것

| dsh가 맡는다                                              | 우리가 만든다                                                        |
| --------------------------------------------------------- | -------------------------------------------------------------------- |
| LLM 프로바이더와 모델 설정, 자격 증명                     | 프로젝트 계층(기록, 히스토리, 상태)                                  |
| 대화(세션), 메시지 표시, 입력창, 첨부                     | 기능 컴포넌트(에셋, 워크플로, 생성·배치, 캐릭터 …)                   |
| 도구 호출 루프, 승인, 권한                                | Comfy 연결(서버 종류별 클라이언트, 실행, 결과 수집)                  |
| MCP, 스킬, 서브에이전트, 예약 실행, 페이지 가져오기       | 가운데 화면과 우리 탭, 채팅 안의 카드                                |
| 웹 서버, 원격 접속, 설정 화면                             | 작업 절차를 적은 스킬, 우리 에이전트 프리셋, 웹 검색 백엔드를 꽂는 플러그인 |

기존 기능 하나하나가 어디로 가는지는 `docs/LEGACY.md` "대응표"에 있다. dsh가 맡는 항목은 1-3과 1-4에서 써 봤다(`docs/DSH.md` "dsh가 이미 주는 기능").

## 데이터가 사는 곳

| 데이터                                                    | 자리                                                                                                              | 상태                                   |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 프로젝트 내용(에셋, 생성, 배치, 검토 결과 …)              | 프로젝트 폴더 안의 기록 파일 `<프로젝트 폴더>/.comfy-studio/records.jsonl`·`line.json`과 에셋 파일                 | 기록은 2-0에서, 에셋 파일(`.comfy-studio/assets/`)은 2-3b에서 만들었다. 실행 중인 이어받을 수 있는 기록의 체크포인트(`.comfy-studio/checkpoints/`)는 4-2b에서(기록이 끝나면 지워진다) |
| 프로젝트 자체                                             | dsh 작업공간(등록된 폴더) 하나가 프로젝트 하나다. 기록 디렉터리가 있는 작업공간이 프로젝트다. 새 프로젝트의 폴더는 `<사용자 홈>/comfy-studio-projects/<이름>`(`CS_PROJECTS_FOLDER`로 바꾼다) | 2-0에서 만들었다. 목록은 dsh 작업공간 등록부(home 안)에 있고 파일은 home 밖에 있다 |
| 대화(세션 로그)                                           | dsh(`$DSH_HOME`)                                                                                                  | dsh. 프로젝트 하나에 세션을 여럿 둔다(3-0) |
| LLM 프로바이더·모델 설정                                  | dsh(프로필의 `cordis.patch.yml`)                                                                                  | dsh                                    |
| 비밀값                                                    | dsh 자격 증명 저장소(`$DSH_HOME/.credentials.yaml`). 설정에는 참조만 둔다.                                         | dsh. 플러그인이 쓰고·풀고·지우는 것을 띄워 확인했다(2026-11-30. `docs/DSH.md` "자격 증명 저장소를 플러그인에서 쓰기") |
| ComfyUI 서버 목록, 서버별 모델 파일 목록                  | 서버 목록은 프로젝트 밖, dsh home의 저장소 도메인 `cs_comfy_servers`(키는 자격 증명 저장소). 모델 파일 목록은 저장하지 않고 서버에서 읽는다 | 사용자가 정했다(2026-11-30). 4-1에서 만들었다 |
| 워크플로 템플릿, 캐릭터                                   | 프로젝트의 기록이다(프로젝트마다 따로). 다른 프로젝트의 것을 복사해 오는 연산을 둔다. 워크플로의 그래프는 에셋 저장소의 JSON 블롭이다 | 사용자가 정했다(2026-11-28). 워크플로는 2-3c에서, 캐릭터는 2-3e에서 만들었다 |
| 프리셋(에이전트의 규칙과 메모)                            | 프로젝트 밖, dsh home의 저장소. 모든 프로젝트에 적용된다                                                          | 사용자가 정했다(2026-11-28). 저장소의 모양은 2-3f |
| 공용 라이브러리(워크플로·캐릭터·장소·화풍 마스터)          | 프로젝트 밖, dsh home의 저장소 도메인 `cs_library`(`$DSH_HOME/storages/cs_library/items/<id>.json`)와 내용 주소 블롭 `$DSH_HOME/cs-library-blobs/<sha256>`. 프로젝트로 가져올 때 블롭을 프로젝트 폴더에 복사한다 | 5-4에서 만들었다(**띄워 확인**, 2026-12-02) |

개발용 `DSH_HOME`은 본 체크아웃의 `.dsh-home` 하나이고 모든 워크트리가 같이 쓴다(`docs/DSH.md` "워크트리와 DSH_HOME").

## 접속과 배포

1-5에서 띄워 보고 정했다(2026-11-28). 사실마다의 확인 수준은 `docs/DSH.md` "리버스 프록시와 로그인"에 있다. 이 저장소는 공개이므로 실제 서버의 구성은 적지 않는다. 아래의 호스트 이름은 예시다.

**권하는 구성**(사용자가 정했다, `docs/DECISIONS.md` "확정"): 리버스 프록시가 TLS를 끝내고 **자체 인증을 건 뒤** 루프백의 dsh로 넘긴다. dsh의 로그인(토큰 주소와 쿠키)은 그 뒤에 그대로 있다. 방어선이 둘이다.

```
브라우저 ──HTTPS──▶ 리버스 프록시(TLS + 프록시 쪽 인증) ──HTTP──▶ dsh 127.0.0.1:3080
```

dsh 쪽:

```sh
DSH_HOME=<남겨 둘 경로> pnpm dsh:start --no-open --port 3080 \
  --trusted-host studio.example.com --public-url https://studio.example.com/
```

- **`--trusted-host`가 꼭 있어야 한다.** 없으면 페이지만 열리고 `/api/*`와 `/cs/events`가 403이다. `--public-url`은 출력되는 로그인 주소를 그 출처로 만들어 줄 뿐이다(없으면 루프백 주소로 찍힌다).
- `--host`는 주지 않는다. dsh는 루프백에서만 듣고, 그 포트는 프록시만 닿게 둔다.
- `DSH_HOME`은 지워지지 않는 경로로 준다. 설정, 세션, 쿠키의 서명 비밀이 거기 있다. 주지 않으면 체크아웃의 `.dsh-home`이다.
- `pnpm dsh:start`는 띄울 때마다 프로필을 맞추고 브라우저 번들을 빌드한다. 서비스로 돌릴 때는 `pnpm dsh:serve`를 쓴다: 빌드하지 않고(`pnpm build`를 미리 해 둔다. 빠진 번들이 있으면 띄우지 않고 그 패키지를 말한다) 브라우저를 열지 않는다(**띄워 확인**, 2026-11-30. 아래 "컨테이너로 돌리기").

프록시가 지킬 것(넷 다 조합 시험이나 실험으로 봤다):

1. 브라우저의 `Host`를 그대로 넘긴다. 업스트림 주소로 바꾸면 dsh가 403으로 거절한다.
2. WebSocket 업그레이드를 전달한다(`Upgrade`, `Connection`). dsh의 실시간 채널이 WebSocket이다.
3. 응답을 버퍼링하지 않고 읽기 시간 제한을 넉넉히 둔다. 이벤트 스트림(`/cs/events`)과 WebSocket이 오래 열려 있다.
4. 호스트 이름의 뿌리에 올린다. 경로 접두사 아래에는 올리지 않는다(우리 화면이 `/api/cs/…`를 절대 경로로 부른다).

nginx의 예(TLS와 `auth_basic` 줄을 뺀 나머지는 nginx 1.27에서 돌려 봤다. 그 두 부분은 **미확인**):

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
server {
  listen 443 ssl;
  server_name studio.example.com;
  ssl_certificate     /etc/ssl/studio.example.com/fullchain.pem;
  ssl_certificate_key /etc/ssl/studio.example.com/privkey.pem;
  auth_basic           "studio";                  # 프록시 쪽 인증
  auth_basic_user_file /etc/nginx/studio.htpasswd;
  client_max_body_size 300m;                      # dsh의 요청 본문 한도(기본 300 MiB)에 맞춘다
  location / {
    proxy_pass http://127.0.0.1:3080;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;             # 브라우저의 Host 그대로
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 1h;                        # WebSocket과 이벤트 스트림
  }
}
```

Caddy의 예(`reverse_proxy` 한 줄은 Caddy 2.8에서 돌려 봤다. 인증서 발급과 `basic_auth`는 **미확인**):

```caddy
studio.example.com {
  basic_auth {
    <사용자> <caddy hash-password로 만든 해시>
  }
  reverse_proxy 127.0.0.1:3080
}
```

로그인:

- 기기마다 프록시 쪽 인증을 한 번, dsh의 로그인 주소(토큰이 든 주소)를 한 번 연다. 그 뒤로는 쿠키가 30일 동안 유효하다. 비밀번호 로그인은 dsh에 없다.
- dsh를 다시 띄우면 토큰은 바뀌지만, 같은 home과 같은 주소면 이미 받은 쿠키는 그대로 유효하다. 새 로그인 주소가 필요한 것은 새 기기와 쿠키가 만료된 기기뿐이다.
- **로그인 주소는 dsh의 표준 출력에 찍힌다.** 서비스로 돌리면 그 줄이 서비스 로그에 남는다. 표준 출력을 읽을 수 있는 사람을 제한한 곳으로 보내고, 주소를 문서·채팅·이슈에 붙이지 않는다.
- 접속 주소는 하나로 정해 쓴다. 쿠키도 브라우저에 저장되는 화면 상태도 주소마다 따로다.
- 저장된 상태가 없는 브라우저(새 기기, 시크릿 창)는 홈에서 시작한다("화면 구조"의 셸의 규칙).

### 컨테이너로 돌리기

저장소 뿌리의 `Dockerfile`이 체크아웃, 의존성, 빌드한 브라우저 번들, ffmpeg을 담은 이미지를 만든다(2026-11-30). 상태는 이미지에 없고 전부 `/data` 아래에 있다: dsh home(`/data/dsh-home`: 설정, 자격 증명, 세션, 쿠키의 서명 비밀)과 프로젝트 폴더(`/data/projects`). 아래의 이름은 예시다.

```sh
docker build -t comfy-studio .
docker run -d --name comfy-studio -v comfy-studio-data:/data --network <프록시와 같은 네트워크> \
  comfy-studio --trusted-host studio.example.com --public-url https://studio.example.com/
```

- 이미지 이름 뒤의 인자는 dsh로 간다. 프록시는 컨테이너의 3080 포트로 넘긴다. 호스트에 포트를 게시하지 않아도 된다. `--patch <파일>`도 여기에 준다(프로필 위에 덧씌울 구성. LLM 프로바이더처럼 배포마다 다른 것). dsh는 런처 옵션(`--patch`)이 웹 앱 옵션보다 앞에 와야 받는데, 실행 스크립트가 순서를 맞추므로 어디에 적어도 된다(**띄워 확인(실험)**, 2026-11-30).
- **dsh는 모든 주소(`0.0.0.0`)로 듣기를 거절한다.** 컨테이너에서는 프록시가 컨테이너 네트워크로 들어오므로, 시작 스크립트(`scripts/serve-host.ts`)가 컨테이너의 주소 하나를 찾아 `--host`로 넘긴다. 찾는 법은 `CS_SERVE_HOST`가 정한다.

  | 값 | 듣는 주소 |
  | --- | --- |
  | `auto`(이미지의 기본값) | 루프백이 아닌 주소가 하나면 그 주소, 없으면 루프백. 여러 개면 띄우지 않고 고르라고 한다 |
  | `toward:<프록시의 호스트 이름>` | 그 상대에게 나갈 때 쓰는 내 주소. 컨테이너가 여러 네트워크에 붙어 있을 때 쓴다. 이름이 풀릴 때까지 30초 되묻는다 |
  | 주소 하나 | 그 주소 |
  | (주지 않음) | 루프백. 컨테이너 밖에서 쓰는 `pnpm dsh:serve`의 기본이다 |

- 그 네트워크의 다른 컨테이너도 3080 포트에 닿는다(dsh의 로그인은 그대로 필요하다). 프록시와 이 서비스만 붙은 네트워크가 가장 좁다.
- 컨테이너의 사용자는 root가 아니다(기본 uid 1000. `--user`로 바꾸면 `/data`가 그 사용자의 것이어야 한다). 서비스는 `/app`에 쓰지 못한다.
- 처음 띄울 때 `/data`에 프로필이 만들어진다(이 장비에서 준비까지 3초). 그때 내려받는 것이 없어서 네트워크가 없어도 뜬다.
- 건강 검사는 `node scripts/health.ts`다: dsh가 답하면 통과한다(로그인 전의 401도 답이다).
- SIGTERM에 1초 안에 내려가고, 같은 `/data`로 다시 띄우면 프로젝트와 로그인 쿠키가 그대로다. 로그인 주소는 `docker logs`에 찍힌다(아래 "로그인").
- 판을 올릴 때는 이미지를 다시 빌드해 컨테이너를 바꾼다. `/data`는 그대로 쓰고, 백업할 것도 `/data`다.
- 그 밖의 연결은 컨테이너 밖과 같다: 검색·Blender·받아쓰기·S3는 환경 변수로(`AGENTS.md` "명령"), LLM 프로바이더와 ComfyUI 서버는 화면의 설정으로 넣고 `/data`에 남는다.

확인한 범위(**띄워 확인(실험)**, 2026-11-30. Docker 29에서 이미지를 빌드해 띄웠고 시험 코드는 남기지 않았다): 빈 `/data`에서 시작, 로그인 주소로 쿠키 받기, 신뢰한 호스트 이름으로 화면용 API, 다른 `Host`의 403, 프로젝트 만들기(폴더가 `/data/projects`에 생긴다), 재시작 뒤의 프로젝트와 쿠키, 네트워크 없는 시작, 두 네트워크에 붙였을 때 프록시 쪽 주소에서만 듣는 것, 헤드리스 브라우저로 연 화면(내비게이터, 이벤트 스트림, 프로젝트 틀의 탭 여덟, 콘솔 오류 없음). 보지 못한 것(**미확인**): 실제 프록시와 인증서 뒤의 컨테이너, 컨테이너 안에서 시작한 생성·Blender 렌더·검색. 이미지는 2.2 GB이고 줄이지 않았다(개발 의존성과 ffmpeg이 들어 있다).

다른 길: 사설망 안에서만 쓸 때는 프록시 없이 dsh가 직접 TLS로 듣거나(`--tls-cert`, `--tls-key`) `--host <사설 주소>`로 평문으로 열 수 있다(둘 다 실험으로 봤다). 평문에서는 토큰이 그대로 오간다.

확인한 범위: 조합 시험 `tests/integration/proxy.test.ts`가 dsh 앞에 시험용 프록시를 두고 다른 호스트 이름으로 접속해 로그인, 프로젝트 만들기, 채팅, 이벤트 스트림, WebSocket을 본다. 실제 인증서와 실제 다른 기기로 하는 확인은 배포하는 쪽에 남는다(**미확인**).

## 패키지 구성(가칭)

이름과 나누는 단위는 계획 1·2에서 확정한다. 스코프는 `@cs/*`다.

```
packages/
  bundle/            @cs/bundle        cordis.patch.yml의 행 모음(프로필 계층), 에이전트 프리셋
  project/           @cs/project       프로젝트 계층(2-0)
  api/               @cs/api           화면용 API(2-2)
  catalog/           @cs/catalog       카탈로그 계약(2-1): 계약 타입, 서비스 ctx.csCatalog, 시험용 가짜 생성 프로바이더
  comfy/             @cs/comfy         ComfyUI 연동 라이브러리(4-0): 서버 종류별 클라이언트, 그래프와 패치, 프로토콜, 모델 계열. dsh에 의존하지 않는다. 플러그인이 아니라 번들의 행이 없다
  comfy-provider/    @cs/comfy-provider 생성 프로바이더(4-2): 등록된 서버를 카탈로그의 graph 항목으로, 제출·따라가기·출력 수집·취소
  tts-provider/      @cs/tts-provider  외부 TTS 생성 프로바이더(6-1): CS_TTS_* 설정 시 OpenAI 호환 /v1/audio/speech를 카탈로그 speech 항목으로 등록, 키 스크러빙
  image-provider/    @cs/image-provider 외부 이미지 API 프로바이더(6-1b): CS_IMAGE_* 설정 시 OpenAI 호환 /v1/images/generations·/v1/images/edits를 카탈로그 image 항목으로 등록, 다른 출처 Auth 차단·키/서명 쿼리 스크러빙
  asset/             @cs/asset         에셋 기능 컴포넌트(2-3b, 6-0): 저장소, 라이브러리의 리듀서와 연산(영상 스틸 추출·구간 자르기 포함), 파일 라우트
  audio-edit/        @cs/audio-edit    오디오 가공(6-0): 디코드 뒤 무음·시각 분할(`audioedit.split`)과 피치 유지 배속 조절(`audioedit.speed`)
  ffmpeg/            @cs/ffmpeg        ffmpeg·ffprobe를 실행하는 서비스 ctx.csFfmpeg(2-3b). 연산이 없다
  workflow/          @cs/workflow      워크플로 기능 컴포넌트(2-3c): 그래프 템플릿과 필드, 패치를 변형으로 저장, 읽기 도구
  generation/        @cs/generation    생성 기능 컴포넌트(2-3d): 워크플로를 카탈로그의 graph 항목으로 실행, 배치, 설정
  speech/            @cs/speech        대사 음성 기능 컴포넌트(6-1): whileServing("speech")로 speech.voices·speech.synthesize 노출, 계보·pending 오디오 출력, speech.settings
  image/             @cs/image         외부 이미지 생성 기능 컴포넌트(6-1b): whileServing("image")로 image.targets·image.generate 노출, 4종 계보·편집 입력·pending 이미지 출력, image.settings
  character/         @cs/character     캐릭터 기능 컴포넌트(2-3e): 프로필(제안 후 승인), 역할별 레퍼런스, 다른 프로젝트에서 복사
  document/          @cs/document      프로젝트 문서 기능 컴포넌트(2-3g): 글 문서와 링크, 부분 수정, 버전
  timeline/          @cs/timeline      멀티트랙 타임라인 기능 컴포넌트(6-2): 25종 타임라인·클립·사운드·자막 연산, 플레이스홀더·stale 추적, ffmpeg MP4/SRT 내보내기, ZIP 어댑터
  roles/             @cs/roles         역할과 호출 가드(8-1): 프리셋 id → 역할의 표, 역할·단계 보류 규칙의 가드. 도구와 데이터가 없다
  review/            @cs/review        검수 판정 기능 컴포넌트(8-0): 대상별 판정과 원인 단계, 히스토리 밖 기록, 미해결 반려의 요약
  canvas/            @cs/canvas        캔버스 데이터 계층(7-2): 의존 역전 Maker/Placeable/AssetDeleter 등록, 자동 배치·버전 병합 리듀서, 4종 캔버스 연산
  comfy-servers/     @cs/comfy-servers 서버 등록(4-1): dsh home의 저장소에 서버 목록, 자격 증명 저장소에 키, 연결 테스트와 모델 목록의 라우트, 모델 파일의 계열 지정(7-4). 에이전트 도구가 없다
  sign-in/           @cs/sign-in       모델 로그인(3-7): 설정이 가리키는 dsh 인증 흐름을 화면에 내놓는 라우트, 호스트 메모리의 시도, 로그아웃. 에이전트 도구가 없다
  preset/            @cs/preset        프리셋(2-3f): dsh home의 저장소, dsh 스킬과 시스템 프롬프트 절, 제안 후 승인, 자동 개선
  library/           @cs/library       공용 라이브러리(5-4): 전역 마스터 저장소(`cs_library`), 내용 주소 블롭, `LibraryKindProvider` 계약, 읽기 전용 `cs_library_list`
  schedule/          @cs/schedule      예약 기능 컴포넌트(2-3i): dsh 예약 서비스 위의 에이전트 도구, 이 프로젝트가 만든 예약만, 삭제는 제안
  procedures/        @cs/procedures    작업 절차(2-4): 기능 컴포넌트의 도구를 쓰는 순서를 적은 dsh 스킬 열넷(8-3에서 드라마의 절차 넷을 더했다)
  chat-references/   @cs/chat-references 채팅 참조(2-5): 사용자 메시지의 cs: 언급을 주인의 설명으로 풀어 에이전트에게 준다
  media/             @cs/media         미디어 검수(2-6): 에셋의 사실과 분석, 프레임·스펙트로그램, 받아쓰기. 읽기 도구만
  blender/           @cs/blender       Blender 렌더(2-7): 에이전트가 쓴 스크립트를 작업 서버에서 렌더해 에셋으로 들인다
  web-search/        @cs/web-search    웹 검색 백엔드(2-3h): dsh의 검색 자리에 SearXNG를 꽂는다. 기능 컴포넌트가 아니다
  export/            @cs/export        내보내기와 백업(2-8): ZIP 쓰기, 화면용 라우트. 에이전트 도구 없음
  storage/           @cs/storage       S3 호환 스토리지(2-8): 프로젝트 폴더의 복제, 상태 확인. 에이전트 도구 없음
  <이름>/            기능 컴포넌트 하나에 패키지 하나
  ui-kit/            @cs/ui-kit        자체 부품(3-1). 브라우저 전용 라이브러리다: 플러그인이 아니고 번들의 행이 없다. 쓰는 화면 패키지의 브라우저 번들에 같이 실린다(`docs/DESIGN.md`)
  ui-kit-showcase/   @cs/ui-kit-showcase 부품 견본(3-1). 화면 플러그인이지만 번들에 없다. 개발과 조합 시험에서 패치로만 싣는다
  ui-shell/          @cs/ui-shell      셸(브랜드, 내비게이터, 가운데 틀, 우측 탭). 화면들이 같이 쓰는 브라우저 쪽 서비스 ctx.csShell(3-2)
  ui-canvas/         @cs/ui-canvas     캔버스 화면(7-2): 팬·줌 노드 캔버스, 계보 간선, 버전 스태킹, 플로팅 에디터, 뷰포트 라우트, cs_canvas_read 도구
  ui-gallery/        @cs/ui-gallery    갤러리(3-2): 에셋 라이브러리의 화면. 필터, 폴더, 상세, 검토, 올리기, 비교
  ui-chat-cards/     @cs/ui-chat-cards 채팅 안의 카드(3-4): 연산 도구의 결과 카드와 제안 카드(승인·거절), 턴 꼬리
  ui-character/      @cs/ui-character  레퍼런스 화면(3-6, 7-4): 캐릭터·장소·화풍의 부탭, 프로필 폼, 대표 이미지, 역할별 레퍼런스, 복사, 공용 라이브러리
  ui-library/        @cs/ui-library    공용 라이브러리 대화상자(7-4). 브라우저 전용 라이브러리다(번들의 행이 없다): 레퍼런스·워크플로 화면의 브라우저 번들에 같이 실린다
  ui-document/       @cs/ui-document   문서 화면(3-6): 글 문서 고치기와 버전, 링크, 파일 가져오기
  ui-preset/         @cs/ui-preset     프리셋 화면(3-6): 전역 프리셋의 목록·편집·버전, 제안의 승인·거절, 채팅 안의 프리셋 제안 카드
  ui-history/        @cs/ui-history    기록 화면(3-6): 히스토리 목록, 여기로 이동, 오래된 결과 받아들이기
  ui-manage/         @cs/ui-manage     관리 화면(3-6): 에이전트 설정, 내보내기·백업 링크, 스토리지 복제
  ui-workflow/       @cs/ui-workflow   워크플로 화면(3-3): 템플릿 목록·가져오기·복사, 노출 필드 고치기, 실행 폼
  ui-generation/     @cs/ui-generation 생성 화면(3-3): 배치 목록, 실행별 출력과 검토, 멈추기, 같은 값으로 다시 실행
  ui-settings/       @cs/ui-settings   설정 화면(3-5): dsh 설정의 "ComfyUI 서버" 절. 서버 목록, 더하기·고치기, 연결 테스트, 모델 파일 목록. 그리고 "모델 로그인" 절(3-7)
  ui-<이름>/         화면 하나에 패키지 하나
scripts/             프로필 만들기, 실행, 합성 구성 찍기(`dsh.ts`, `dsh-env.ts`)
```

## 설계 과제

| 과제                                                                                  | 정하는 단계 |
| ------------------------------------------------------------------------------------- | ----------- |
| ComfyUI 서버 목록과 서버별 모델 목록의 자리                                           | 4-1         |
| 프리셋 저장소의 모양(dsh 저장소 도메인), 프리셋 변경의 제안이 프로젝트 계층의 장치를 쓸지 | 2-3f        |
| 브라우저에서 연산 선언(`WireOperation`)을 타입으로 쓰는 법                            | 3-3         |
| ComfyUI 서버 키를 dsh 자격 증명에 두는 법                                             | 4-1         |
