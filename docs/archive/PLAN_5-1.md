# 5-1 — 실행 자리별 동시성 스케줄러 분리

여러 ComfyUI 서버(로컬·Comfy Cloud·Modal)를 등록했을 때 서로 다른 실행 자리(`target`)로 가는 `gen.run` 배치가 직렬 병목 없이 병렬로 실행되게 한다.

읽을 것: `docs/PLAN_DRAMA.md` ("5-1 실행 자리별 동시성 스케줄러 분리"), `docs/DECISIONS.md` ("전제" 4-3 및 계획 5~8), `docs/ARCHITECTURE.md` ("프로젝트 계층" · "재시작 뒤 이어받기" · "생성 프로바이더"), `packages/project/CONTRACTS.md`, `packages/project/src/operation-types.ts` · `scheduler.ts` · `runner.ts` · `index.ts`, `packages/generation/src/checkpoint.ts` · `operations.ts`.

## 지금의 동작

1. `@cs/project`의 `OperationSpec.resource`는 정적 열거값(`"none" | "cpu" | "gpu"`)만 가진다.
2. `Scheduler`는 `gpu` 자원 전체를 단일 카운터(`this.running.gpu < this.limits.gpu`, 기본값 `gpuConcurrency: 1`)로 제한해, 서로 다른 서버로 가는 `gen.run`도 한 번에 하나만 실행된다.
3. 재시작 뒤 이어받기(`Runner.executeOperation` → `Scheduler.occupy`) 역시 정적 `"gpu"` 슬롯 하나만 점유한다.
4. `@cs/generation`의 `gen.run`은 `resource: "gpu"`로 고정돼 있으며 실행 자리(`provider/target`)를 스케줄러에 알리지 않는다.

## 설계

### 1. `@cs/project` 동적 실행 자리 슬롯과 2층 한도

- **`operation-types.ts`**:
  - `ResourceKeyCall`(`{ params, inputs }`)과 `OperationSpec.resourceKey?(request: ResourceKeyCall, state: ProjectState, checkpoint?: unknown): string | null`을 더한다.
  - `resource === "gpu"`인 연산이 비어 있지 않은 문자열(예: `gpu:comfy/<target>`)을 돌려주면 그 실행 자리 슬롯을 쓰고, 생략하거나 `null`·빈 문자열을 돌려주면 비지정 `gpu` 버킷을 쓴다.
- **`scheduler.ts`**:
  - `DEFAULT_GPU_PER_TARGET = 1`, `DEFAULT_GPU_TOTAL = 4`를 내보낸다.
  - `SchedulerLimits`에 선택적 `gpuPerTarget?: number`와 `gpuTotal?: number`를 더한다(`gpuPerTarget` 기본 `DEFAULT_GPU_PER_TARGET`, `gpuTotal` 기본 `Math.max(DEFAULT_GPU_TOTAL, limits.gpu)`).
  - 비지정 `gpu` 연산(`resourceKey === null`)은 기존처럼 `limits.gpu`를 따르고, `resourceKey !== null`인 연산은 키별로 `gpuPerTarget` 한도를 따르며, 모든 `gpu` 실행(지정·비지정 합산)은 `gpuTotal` 상한 안에서 돈다. 따라서 기존 테스트(`gpuConcurrency: 2`·`4`의 비지정 `gpu` 테스트)의 동작이 깨지지 않는다.
  - `enqueue(..., resourceKey)`와 `occupy(..., resourceKey)`가 `resourceKey` 슬롯과 전체 `gpu` 카운터를 함께 잡고 해제한다. `occupy`는 재시작 전 이미 실행 중이던 작업이므로 현재 한도가 찼더라도 자리를 잡아 대기 중인 후속 실행을 세운다.
  - `pump()`가 큐를 앞에서 뒤로 훑을 때 앞선 `gpu:comfy/a` 요청이 자리 차서 기다려도 뒤의 `gpu:comfy/b` 요청은 자리가 비어 있으면 바로 시작해 head-of-line 블로킹이 나지 않는다.
- **`runner.ts` · `index.ts` · `testing/support.ts`**:
  - `Runner.run`이 잠금 안에서 `spec.resourceKey`를 안전하게 계산해(`resolveResourceKey`: 예외 시 경고만 남기고 `null`로 폴백해 append된 `pending` 기록이 고아로 남지 않게 함) `scheduler.enqueue`에 넘긴다.
  - `Runner.executeOperation`의 재개 경로(`resumed !== null`)에서 `await` 없이 동기적으로 `reducers.stateAt(...)`과 `spec.resourceKey(running, state, resumed.checkpoint)`를 계산해 `scheduler.occupy`를 호출한다.
  - `CsProject`의 `Config`에 선택적 `gpuPerTargetConcurrency`·`gpuTotalConcurrency`를 더하고 `startModules`의 한도 타입을 `SchedulerLimits`로 넓힌다. `CONTRACTS.md`를 맞춘다.

### 2. `@cs/generation` 실행 자리 키 제공

- **`checkpoint.ts`**: 체크포인트에서 `target`만 검증·추출하는 `readCheckpointTarget(value)`를 내보낸다.
- **`operations.ts`**: `gen.run`에 `resourceKey(request, state, checkpoint)`를 더한다.
  - `checkpoint`에 유효한 `target`이 있으면(`재시작 뒤 이어받기`) 카탈로그 변동과 무관하게 `gpu:${provider}/${target}`를 돌려준다.
  - 새 실행은 `params.target ?? workflow.item.target`을 우선 쓰고, 없으면 `deps.entry(undefined, null)`의 유일한 항목으로 `gpu:${entry.provider}/${entry.target}`를 돌려준다. 해석 실패 시 예외를 던지지 않고 `null`을 돌려 `precondition` 또는 `execute`의 정상 거절·실패 흐름을 탄다.

## 시험

- **단위 시험**:
  - `@cs/project` (`scheduler.test.ts`, `resume.test.ts`): 같은 `resourceKey` 직렬화(`gpuPerTarget: 1`), 다른 `resourceKey` 병렬 실행 및 head-of-line 무블로킹, `gpuTotal` 전체 상한과 해제 뒤 이어 실행, 취소 시 자리 해제, 재시작 이어받기(`occupy`)가 자기 `resourceKey` 자리만 점유해 같은 자리는 대기하고 다른 자리는 병렬로 도는 것(`checkpoint` 전달 포함).
  - `@cs/generation` (`operations.test.ts`): `params.target`·워크플로 기본 `target`·단일 카탈로그 항목 폴백·재개 체크포인트 `target` 해석, 서로 다른 두 `FakeGraphEntry`(`a`, `b`) 동시 병렬 실행 및 같은 자리 직렬 대기.
- **조합 시험**:
  - `tests/integration/comfy-provider.test.ts`: 두 가짜 ComfyUI 서버를 등록해 같은 서버 대상 배치 둘(`r1`, `r2`)과 다른 서버 대상 배치 하나(`r3`)를 올렸을 때 `r1`과 `r3`이 동시에 `"running"`으로 돌고 `r2`는 `"pending"`으로 기다린 뒤 각 서버 해제 순서에 따라 전부 `"done"`으로 끝나는 것.
  - 전체 `pnpm check` 및 순차 `pnpm test:integration` 통과.

## 걸리는 규칙

- `Runner.run`에서 기록이 저장소에 추가된 뒤에는 `resourceKey` 계산이 절대 예외를 던져 흐름을 끊지 않는다.
- 재개 경로에서는 `scheduler.occupy` 전까지 어떤 `await`도 두지 않는다(`packages/project/CONTRACTS.md`).
- 기존 `gpuConcurrency` 기반 비지정 `gpu` 테스트와 모든 플러그인 설정 호환성을 유지한다.
- 조합 시험은 한 번에 하나씩만 돌린다.

## 결과 (2026-12-02)

1. `@cs/project` 동적 `resourceKey`와 2층 GPU 동시성(`gpuPerTarget`, `gpuTotal`, 미지정 `gpu`)을 구현했다.
   - `packages/project/src/operation-types.ts`: `ResourceKeyCall`, `OperationSpec.resourceKey?(request, state, checkpoint?)`를 추가했다.
   - `packages/project/src/scheduler.ts`: `DEFAULT_GPU_PER_TARGET = 1`, `DEFAULT_GPU_TOTAL = 4`, `SchedulerLimits`(`gpuPerTarget?`, `gpuTotal?`)를 내보내고, `resourceKey`별 `runningByKey`, `runningUntargetedGpu`, 전체 `running.gpu`를 추적하도록 바꿨다. `pump()`는 자리가 없는 항목만 건너뛰어 다른 실행 자리를 기다리지 않는다(head-of-line blocking 없음). `occupy()`도 대상 키와 전체 슬롯을 함께 점유한다.
   - `packages/project/src/runner.ts`: 예외를 흘리지 않는 `resolveResourceKey`를 추가해 `Runner.run`에서 `enqueue`로 넘기고, `Runner.executeOperation`의 재개 경로에서는 첫 `await` 전에 동기적으로 `stateAt`·`resolveResourceKey`·`occupy`를 수행해 다중 서버 재개 직렬화 경쟁을 막았다.
   - `packages/project/src/index.ts`, `testing/support.ts`, `CONTRACTS.md`: `gpuPerTargetConcurrency`·`gpuTotalConcurrency` 설정과 상수·타입 re-export, 계약을 반영했다.
2. `@cs/generation`에 `gen.run` 실행 자리 키를 연결했다.
   - `packages/generation/src/checkpoint.ts`: `readCheckpointTarget(value)`를 추가해 재개 시 체크포인트의 `target`을 읽는다.
   - `packages/generation/src/operations.ts`: 체크포인트 `target`, `params.target ?? workflow.item.target`, 카탈로그 단일 항목 순으로 해석해 `gpu:${provider}/${target}`를 돌려주는 `gen.run.resourceKey`를 달았다.
3. 검증 (**띄워 확인**, 2026-12-02):
   - `pnpm check` 통과: `build`, `typecheck`(36개 워크스페이스 + 루트), `oxlint`(751개 파일 경고·오류 0), `prettier --check`, 단위 시험 192개 파일 / 2990개 통과(`scheduler.test.ts` 3건, `resume.test.ts` 1건, `generation/src/operations.test.ts` 2건 포함).
   - `pnpm test:integration` 통과: 61개 파일 / 141개 통과, 6개 건너뜀(실서버 환경변수 미설정 항목) — `tests/integration/comfy-provider.test.ts`의 다중 서버 병렬·동일 서버 직렬 실행 시험 포함.
