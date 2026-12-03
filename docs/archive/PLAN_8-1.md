# 8-1 단계 계획: 5역할 드라마 에이전트 프리셋과 서브에이전트 위임 개방

## 목적

dsh 위에 5역할 드라마 제작 팀(디렉터·작가·연출자·제작 작업자·검수자)을 에이전트 프리셋으로 세우고, 디렉터가 역할 프리셋을 골라 서브에이전트에게 위임하게 한다. 역할에 맞지 않는 호출과, 앞 단계의 반려가 남았는데 제작을 강행하는 호출을 호스트가 막는다(`docs/PLAN_DRAMA.md` 8-1).

## dsh 0.2.2-rc.5에서 확인한 것 (**소스 확인**, 2026-12-03. `node_modules`의 패키지 `src/`)

- `@deepseek-ai/dsh-tool-subagent`의 행 설정: `agentPreset`(자식의 기본 프리셋), `allowedAgentPresets`(모델이 고를 수 있는 프리셋 id의 목록. 이것을 준 때만 도구에 `agent_preset` 열거 인자가 생긴다. id만 실리고 설명은 없다), `modelSelection`(도구에 `provider`·`model`·`reasoning_effort` 인자), `modelDiscovery`(`list_subagent_models` 도구. 한 범위에 한 행만), `maxDepth`(기본 1). 프리셋을 적지 않은 자식은 부모의 프리셋으로 돈다.
- **`modelSelection: true`만으로는 다른 모델을 고르지 못한다.** 세션에 기록된 정책(dsh 설정의 "subagent model selection": 켜기와 허용 모델 목록)이 없으면 부모의 경로만 허용된다. 사용자가 dsh 설정에서 켜고 허용 모델을 적어야 한다.
- 자식은 진짜 세션이다(`origin: "subagent"`, `parentSession`). 세션 머리의 `cwd`는 늘 부모의 것이고, 모델이 준 `cwd` 인자는 그 뒤에 `workingDirectory.set`으로 적용된다(머리는 바뀌지 않는다). **우리 `chatFolder`는 머리의 `cwd`를 읽으므로, 다른 폴더에서 시작한 자식도 부모의 프로젝트로 풀린다.** 실효 폴더는 `ctx.workingDirectory.get(session)`이다.
- 프리셋 행에는 숨김 표시가 없다: 역할 프리셋도 dsh의 프리셋 고르기에 보인다. 세션의 프리셋은 `ctx.agentPresets.presetForSession(session)`으로 읽는다.
- 도구 실행 문맥(`ToolExecution`)의 `agent.session.header`에 `origin`·`parentSession`·`cwd`·`agentPreset`이 있다.

## 고른 것 (Claude가 고른 기본값)

- **역할의 표는 새 호스트 플러그인 `@cs/roles`가 가진다**(번들 행 `cs-roles`). 프로젝트 계층은 역할을 모른다: 프로젝트 계층은 "도구 호출 가드를 등록하는 자리"와 연산의 선언 칸 `pipelineStage`만 주고, `@cs/roles`가 프리셋 id → 역할의 표와 규칙을 들고 가드를 등록한다. 브라우저가 읽는 `@cs/roles/types`가 우리 프리셋의 목록(`CS_AGENT_PRESETS`)을 준다.
- **연산이 자기 단계를 선언한다**(`OperationSpec.pipelineStage?: "production" | "review"`): 만드는 연산(`gen.run`, `image.generate`, `blender.render`, `speech.synthesize`)은 `production`, `review.submit`은 `review`. 가드는 연산의 이름을 모른다.
- **규칙 셋**(역할 프리셋의 세션에만 건다. `comfy-studio` 범용 프리셋과 우리 것이 아닌 프리셋의 세션은 지금처럼 전부 된다):
  1. `production` 연산은 제작 작업자와 디렉터만 부른다(작가·연출자·검수자는 거절).
  2. `review` 연산(`review.submit`)은 검수자만 부른다(만든 역할이 자기 결과를 통과시키지 못한다. 디렉터도 거절).
  3. **단계 보류**: `review` 조각에 `story`나 `direction`이 원인인 미해결 반려가 있으면 `production` 연산을 거절한다(디렉터 포함). 거절 문장은 대상과 원인 단계, 누구에게 고치게 할지(작가·연출자), 고친 뒤 검수자의 재검수나 사용자의 "해결됨으로 표시"로 풀린다는 것을 적는다.
- **위임 폴더 울타리**: 우리 도구(`cs_*`)를 부른 세션의 실효 작업 폴더가 세션 머리의 `cwd`와 다르면 거절한다(위임 도구의 `cwd` 인자로 다른 폴더에서 시작한 자식). 프리셋과 무관하게 모든 세션에 건다.
- **역할 프리셋은 위임 도구가 없다**(디렉터만 `subagent`를 가진다. dsh의 `maxDepth` 기본 1과 같은 뜻). 디렉터의 `tool-subagent`는 `allowedAgentPresets: [cs-writer, cs-planner, cs-producer, cs-reviewer]`, `modelSelection: true`, `modelDiscovery: true`다. `agentPreset`(기본)은 주지 않는다: 디렉터가 역할을 꼭 고른다… 가 되지 않으면(dsh가 기본을 요구하면) `cs-producer`를 기본으로 둔다.
- **새 채팅의 기본은 그대로 `comfy-studio`(스튜디오 범용)다.** 내비게이터의 "새 채팅" 옆 메뉴에서 디렉터 팀과 개별 역할을 고른다.

## 계약

### `@cs/project`

```ts
// operation-types.ts
export type PipelineStage = "production" | "review";
interface OperationSpec { /** Which stage of the production pipeline a call of this operation is; read by call guards. */ pipelineStage?: PipelineStage }

// 도구 호출 가드: csProject.registerCallGuard(guard) → dispose
export interface AgentCallInfo {
  /** 연산 이름과 선언. */ operation: string; pipelineStage: PipelineStage | undefined;
  /** 부른 세션. presetId는 세션의 지금 프리셋(모르면 null), delegated는 origin이 subagent인지. */
  session: { id: string; presetId: string | null; delegated: boolean };
  state: ProjectState;
}
/** 거절할 이유(에이전트가 읽는 영어 문장)를 돌려주면 그 호출은 `agent_not_allowed`로 거절된다. 제안도 만들지 않는다. */
export type AgentCallGuard = (call: AgentCallInfo) => string | null;
```

- 가드는 `AgentTools.call`에서 `prepareToolCall`·제안 쓰기 전에 돈다. 읽기 연산에는 돌지 않는다.
- 폴더 울타리는 가드가 아니라 프로젝트 계층 자신의 검사다(`cs_proj_*` 도구에도 건다. `proj-tools.ts`의 `refuseGuardedMove`처럼 순수 함수 + 단위 시험).

### `@cs/roles`

```ts
// types.ts (브라우저도 읽는다)
export const GENERAL_PRESET = "comfy-studio";
export const ROLE_PRESETS = { director: "cs-director", writer: "cs-writer", planner: "cs-planner", producer: "cs-producer", reviewer: "cs-reviewer" } as const;
export type RoleId = keyof typeof ROLE_PRESETS;
/** 우리 프리셋 전부: 셸이 "우리 것"으로 치는 집합이고 새 채팅 메뉴의 순서다. */
export const CS_AGENT_PRESETS: readonly string[];   // [cs-director, comfy-studio, cs-writer, cs-planner, cs-producer, cs-reviewer]
export function roleOfPreset(presetId: string | null): RoleId | null;
// guard.ts (순수): export function refuseCall(call: AgentCallInfo): string | null
```

### 번들

- 프리셋 행 다섯(`preset-cs-director` … `preset-cs-reviewer`). 전부 셸·파일 도구가 없다(`comfy-studio`와 같은 행 구성에서 페르소나만 다르고, 위임 묶음은 디렉터만).
- 페르소나(영어)는 역할의 일과 하지 않을 일을 적는다:
  - 디렉터: 이야기(작가) → 사용자 확인 → 연출(연출자) → 사용자 확인 → 제작(작업자) → 검수(검수자) → 원인 단계의 역할에게 재작업. 같은 역할 재시도는 두 번까지이고 그 뒤에는 사용자에게 보고. 검수자에게는 대본·샷 리스트·결과물만 넘기고 작업자의 설명을 넘기지 않는다. `subagent`의 `agent_preset`으로 역할을 고르고 `cwd`는 주지 않는다. 역할 id와 그 일의 표.
  - 작가(`story`): 시놉시스, 캐릭터·장소 설정의 제안, 회차 대본(행동 지문, 음성 합성 길이로 끊은 화자 대사, 예상 분량)을 문서로.
  - 연출자(`direction`): 화풍 설정, 씬·샷 리스트(구도, 카메라, 길이, 연속성 `independent | cut | continue_previous`, 워크플로/모델과 레퍼런스 배정).
  - 제작 작업자(`production`): 워크플로 패치·실행, `cs_asset_grab_still` 연속 샷, 외부 이미지, Blender, 대사 음성·오디오 가공, 타임라인 배치·내보내기.
  - 검수자: `cs_media_inspect`·`cs_media_view`·`cs_media_transcribe`로 결과물을 기준 문서와 대조하고 `cs_review_submit`으로 원인 단계별 판정.

### `@cs/ui-shell`

- `ShellActions.newChat(projectId, presetId?)`. 내비게이터의 "새 채팅"(+)은 지금처럼 범용 프리셋으로 열고, 그 옆의 메뉴(`data-cs-new-chat-menu`, 항목 `data-cs-new-chat-preset="<id>"`)가 "디렉터 팀", "스튜디오 범용", "작가", "연출자", "제작 작업자", "검수자"를 보인다. 호스트의 프리셋 목록에 없는 id는 메뉴에서 뺀다.
- `followAgentPreset`: 빈 채팅의 프리셋이 `CS_AGENT_PRESETS` 안이면 되돌리지 않는다. 밖(`standard` 등)이면 지금처럼 `comfy-studio`로 되돌린다.

## 시험

- 단위: 프로젝트 계층의 가드 자리(등록·해제·거절·제안 전 거절·읽기 제외), 폴더 울타리, `@cs/roles`의 규칙 셋과 문장, 셸의 `presetToRestore`와 메뉴 모델.
- 조합 `tests/integration/roles.test.ts`(가짜 LLM, 멀티턴 위임): 디렉터 세션이 `subagent(agent_preset: "cs-writer")`로 위임 → 자식의 요청에 작가 페르소나가 실리고 위임 도구가 없다 → 작가가 `cs_gen_run`을 부르면 역할 거절 → 검수자 자식이 `cs_review_submit`으로 `story` 반려 → 제작 작업자 자식의 `cs_gen_run`이 단계 보류로 거절 → 사용자가 풀면(`review.resolve`) 통과 → `cwd`를 다른 폴더로 준 자식의 `cs_*` 호출은 폴더 울타리로 거절.
- `tests/integration/preset.test.ts`: 프리셋 다섯의 도구 목록(디렉터만 `subagent`·`list_agents`·`send_message`·`wait_agent`·`list_subagent_models`)과 페르소나, 어느 프리셋에도 셸·파일 도구가 없음, 셸의 메뉴로 디렉터 채팅 열기, 디렉터의 빈 채팅이 되돌려지지 않음.

## 걸리는 규칙

- 우리 에이전트 프리셋에는 셸과 파일 도구를 넣지 않는다(역할 프리셋 전부). 프리셋에 도구를 더하면 `preset.test.ts`의 목록을 같이 고친다.
- dsh를 포크하지 않는다. dsh 내부에 기대는 것(세션 머리의 칸, `agentPresets`·`workingDirectory` 서비스)은 한 파일에 모으고 표시한다.
- 의존은 한 방향: `@cs/roles` → `@cs/project`(가드 자리), `@cs/review/types`(미해결 반려). 프로젝트 계층은 역할과 기능 컴포넌트의 연산 이름을 모른다.
- 우리 화면이 만드는 세션은 늘 우리 프리셋을 명시한다.
- LLM 프로바이더·모델의 이름을 저장소에 적지 않는다.

## 결과 (2026-12-03)

- **`@cs/project`**: `operation-types.ts`(`PipelineStage`, `OperationSpec.pipelineStage`. 읽기 연산에 선언하면 등록이 거절된다), `call-guards.ts`(가드 등록부, 폴더 울타리의 순수 함수 `refuseForeignFolder`, 고정 문장 `GUARD_FAILED`·`GUARD_REFUSED`), `dsh-session.ts`(dsh 내부를 읽는 한 파일: 세션 머리, `agentPresets.presetForSession`, `workingDirectory.get`). 울타리는 읽기를 포함한 모든 연산 도구와 `cs_proj_*`에서 먼저 돌고, 가드는 상태를 읽은 뒤 인자 검사·`prepareToolCall`·제안보다 먼저 돈다. 던지는 가드는 거절한다. `packages/project/CONTRACTS.md`에 적었다.
- **단계 선언**: `gen.run`·`image.generate`·`speech.synthesize`·`blender.render`는 `production`, `review.submit`은 `review`.
- **`@cs/roles`**: `types.ts`(프리셋 id의 한 곳), `guard.ts`(`refuseCall`: 규칙 셋, 문장은 대상을 셋까지 적는다), `index.ts`(`csProject`를 받아 가드를 등록).
- **번들**: 행 `cs-roles`와 프리셋 행 다섯. 디렉터의 `tool-subagent`에 `agentPreset` 기본은 두지 않았다(dsh가 요구하지 않는다).
- **`@cs/ui-shell`**: `newChat(projectId, presetId?)`, 메뉴 `data-cs-new-chat-menu` → `data-cs-new-chat-preset="<id>"`, 세션 줄의 이름표 `data-cs-session-preset`, `presetToRestore`가 `CS_AGENT_PRESETS`를 그대로 둔다. 프리셋 목록은 `ctx.get("remote.agentPresets").list()`로 읽는다(`host.ts`). `AGENT_PRESET`은 `GENERAL_PRESET`에서 온다.

### 계획과 달라진 점

- 읽기 연산에 `pipelineStage`를 선언하면 등록을 거절하는 검사를 더했다.
- 디렉터의 페르소나에 "작은 고침만 직접 만든다"는 줄을 더했다(가드는 디렉터의 만드는 호출을 허락한다).
- 조합 시험은 범용이 아닌 프리셋의 세션을 셸의 메뉴(디렉터)와 디렉터의 위임(나머지 넷)으로 만든다. "되돌리지 않는다"는 세션 기록이 아니라 줄의 이름표와 그 뒤 턴의 페르소나·도구로 본다(dsh는 만들 때 적은 프리셋을 세션 기록의 이벤트로 남기지 않는다).

### 검증 (**띄워 확인**, 2026-12-03)

- `pnpm check` 통과: 단위 시험 253개 파일, 3,353개.
- `pnpm test:integration` 전체: 78개 파일, 166개 통과, 6개 건너뜀. 새 시험 `tests/integration/roles.test.ts`(역할 거절과 제안이 남지 않음, `story` 반려 뒤의 단계 보류와 대상·고칠 역할의 문장, 사용자의 `review.resolve` 뒤 풀림, `cwd`를 준 자식의 폴더 울타리, 범용 채팅은 걸리지 않음), `preset.test.ts`(프리셋 다섯의 도구 목록과 페르소나, 셸·파일 도구 없음, 디렉터만 위임, 메뉴로 디렉터 채팅 열기).
- 보지 못한 것: 실제 모델이 역할을 맞게 고르고 거절 문장을 읽고 따르는지, dsh 설정의 모델 선택 정책을 켠 채 다른 모델로 위임하는 것, 좁은 화면의 메뉴.
