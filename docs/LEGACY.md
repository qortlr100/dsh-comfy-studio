# 기존 comfy-studio — 대체 대상

이 저장소가 대체하려는 앱이다. 도메인 요구사항과 옮겨 올 코드가 여기에 있다. 수치는 2026-11-25에 확인했다.

**기존 저장소는 읽기만 한다.** 사용자가 이 앱을 더 쓰지 않고 저장소를 지우기로 했다(2026-11-30. `docs/DECISIONS.md` "확정"). 남아 있는 동안에도 코드와 `data/`를 고치지 않는다. 지워진 뒤에는 이 문서가 기존 동작의 기록이고, 아래의 파일 경로는 열어 볼 수 없다.

**기존 저장소는 비공개이고 이 저장소는 공개다.** 그래서 이 문서에는 기존 앱의 운영 데이터(DB 행 수, 용량, 사용 통계, 운영 기록에서 끌어낸 판단)와 사용자의 서버·배포 환경(기존 앱이 어떻게 배포돼 있는지 포함)을 적지 않는다(`AGENTS.md` "꼭 지킬 것"). 필요하면 로컬에서 확인한다.

이 문서의 `src/…`, `data/…` 경로는 기존 저장소 안의 경로다. 기존 저장소의 문서는 이 저장소의 같은 이름 문서와 헷갈리지 않게 `comfy-studio/docs/…`로 적는다. 기존 저장소의 문서는 에이전트(채팅에서 도구를 부르는 LLM)를 "모델"이라고 부른다. 이 문서에서는 "에이전트"로 옮겨 적었다.

## 기본 정보

| 항목        | 값                                                                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 위치        | 이 장비의 `~/repo/comfy-studio`(지울 예정이다. 위). 이 문서가 본 마지막 커밋은 2026-11-22 `92320c7`(Phase 19 병합)이다.                         |
| 무엇인가    | 1인 사용자용 AI 보조 에셋 제작 스튜디오. Next.js 하나가 UI, API, LLM 연동, ComfyUI 연동을 모두 맡는다.                                         |
| 스택        | Next.js 16 App Router, React 19, TypeScript strict, Tailwind v4 + 자체 부품, SQLite(better-sqlite3) + Drizzle, iron-session, zod v4, Vitest    |
| LLM         | `@anthropic-ai/sdk`와 `openai` SDK를 직접 쓴다. 프로바이더에는 API 키 방식(`anthropic`, `openai`, `openai_compatible`)과 OAuth 로그인 방식이 있다. |
| 규모        | `src` 63,172줄 + 테스트 25,089줄. 화면(`src/components`)의 `.tsx`가 약 21,600줄이고(`.ts`까지 약 23,200줄) 그중 자체 부품(`src/components/ui`)이 942줄이다. |
| 읽을 문서   | `comfy-studio/AGENTS.md`(규칙), `comfy-studio/docs/ARCHITECTURE.md`(동작의 상세. "ComfyUI 연동" 절이 가장 자세하다), `comfy-studio/docs/CONVENTIONS.md`, `comfy-studio/docs/ROADMAP.md`(기능 이력), `comfy-studio/docs/DESIGN.md`(토큰과 부품), `comfy-studio/docs/PHASE17_PLAN.md`~`PHASE19_PLAN.md` |

## 기능

기존 로드맵의 Phase 순서다.

| Phase | 기능                                                                                                    |
| ----- | ------------------------------------------------------------------------------------------------------- |
| 1     | AI 채팅, LLM 프로바이더 관리, 로그인, 메시지 재생성·편집, 첨부 이미지                                   |
| 2     | ComfyUI 연동: 서버 등록, 워크플로 업로드와 실행 폼, 진행률, 결과 수집, 갤러리, 취소, 입력 이미지        |
| 3     | AI × Comfy 보조: 에이전트가 도구로 워크플로를 보고 생성을 제안·실행                                     |
| 4     | 프로젝트와 에셋 관리: 태그, 검색, 비교                                                                  |
| 6     | RunPod Serverless 연동                                                                                  |
| 7     | 에이전트가 편집하는 워크플로(그래프 패치)                                                               |
| 8, 15 | 프리셋, 프리셋 노트화                                                                                   |
| 9     | 웹 검색                                                                                                 |
| 10    | 채팅에서 워크플로 입력 미디어(이미지·오디오·영상)                                                       |
| 11    | 프로젝트 작업 공간: 배치와 검토, 폴더, 프로젝트 문서                                                    |
| 12    | 캐릭터: 프로필, 레퍼런스, 프로젝트 연결                                                                 |
| 13    | 역할 에이전트와 위임                                                                                    |
| 14    | Blender 렌더                                                                                            |
| 16    | 스킬 가져오기(GitHub 스킬 폴더 → 프리셋)                                                                |
| 17    | 워크플로는 서버에서 가져온다: 실행 기록에서 가져오기, PNG에서 가져오기, 서버 간 준비 점검               |
| 18    | 모델 인식 생성: 모델 계열 레지스트리, 서버 모델 메타데이터, 계열 경고, 가져온 이미지의 생성 정보        |
| 19    | 자율 실행: 연결에서 뗀 턴, 진행·안 읽음, 예약 실행, 프리셋 자동 개선·돌아보기, 기억과 대화 검색         |

그 밖에 Modal 게이트웨이 연동, MCP 서버, 사용량·요금 집계, S3 호환 스토리지, 백업·내보내기가 있다.

## 코드 구성

`src/lib`의 디렉터리별 줄 수다(테스트 제외). 이 밖에 `src/lib/*.service.ts`(DB 접근)와 `src/app`(라우트), `src/components`(화면)가 있다. "새 구조에서" 열의 낱말은 아래 "대응표"의 상태와 같은 뜻이다.

**계획 2에서는 기존 앱의 코드를 옮기지 않는다**(사용자가 정함, 2026-11-28. `docs/DECISIONS.md` "확정"). 코드, 시험, 에이전트 도구 설명문을 가져오지 않고 동작만 보고 새로 쓴다. 아래 표와 대응표의 "옮긴다"는 그 기능을 새 앱에도 만든다는 뜻이다. 4-0에서 옮긴 `@cs/comfy`는 그대로다.

| 디렉터리     | 줄 수 | 내용                                              | 새 구조에서                                        |
| ------------ | ----- | ------------------------------------------------- | -------------------------------------------------- |
| `comfy`      | 5,786 | ComfyUI 연동                                      | 계획 4가 옮긴다(아래)                              |
| `tools`      | 5,519 | 에이전트 도구 정의                                | 기능 컴포넌트의 연산이 된다(계획 2)                |
| `llm`        | 2,489 | 프로바이더 추상화, OAuth                          | dsh                                                |
| `media`      | 1,604 | ffmpeg, 받아쓰기, Blender, PNG 텍스트, 생성 정보  | 새로 썼다: 미디어 검수(2-6, `@cs/media`), Blender 렌더(2-7, `@cs/blender`). `png-text.ts`는 4-0에서 옮겼다 |
| `db`         | 1,063 | 스키마와 마이그레이션                             | 기록과 리듀서로 바뀐다                             |
| `presets`    | 923   | 프리셋 순수 로직, 스킬 가져오기                   | 새로 썼다: `@cs/preset`(2-3f). 에이전트에게 싣는 길은 dsh 스킬. 스킬 가져오기는 만들지 않았다. `match.ts`는 4-0에서 옮겼다 |
| `chat`       | 897   | 턴 서비스, 턴 허브, SSE                           | dsh                                                |
| `search`     | 772   | 웹 검색                                           | 페이지 가져오기는 dsh, 검색은 dsh의 검색 자리에 꽂는 우리 플러그인(2-3h에서 새로 썼다. `@cs/web-search`) |
| `storage`    | 562   | 로컬·S3 스토리지, SigV4                           | 새로 썼다(2-8. `@cs/storage`). `sigv4.ts`·`keys.ts`는 4-0에서 옮겼다 |
| `characters` | 377   | 캐릭터 순수 로직                                  | 기능 컴포넌트(계획 2)                              |
| `mcp`        | 312   | MCP 클라이언트                                    | dsh                                                |
| `agents`     | 226   | 역할 에이전트                                     | dsh 서브에이전트와 에이전트 프리셋                 |
| `auth`       | 156   | 비밀번호 로그인, 세션                             | dsh의 로그인 + 프록시 쪽 인증(1-5)                 |
| `schedules`  | 137   | 예약 주기 계산                                    | dsh                                                |

## ComfyUI 연동

상세 명세는 기존 저장소의 `comfy-studio/docs/ARCHITECTURE.md` "ComfyUI 연동" 절이다. 옮기기 전에 반드시 읽는다. 여기에는 뼈대만 적는다.

```
요청 ─▶ runner.startGeneration ─▶ ComfyBackend.queuePrompt
                                    local·cloud: ComfyUI POST /prompt (+ WebSocket /ws 진행률)
                                    runpod:      RunPod POST /run
                                    modal:       게이트웨이 POST /run
진행 ◀── ComfyBackend.result 폴링(완료 판정. runpod·modal은 진행률도 여기서)
결과 ◀── ComfyBackend.view ─▶ 스토리지 + 에셋
```

- **서버 종류 넷**(새 앱은 `runpod`를 실행 자리로 잇지 않는다. 사용자가 정함, 2026-11-30. 연동 라이브러리의 구현은 남는다): `local`(ComfyUI), `cloud`(Comfy Cloud, `/api` 접두사 + `X-API-Key`), `runpod`(RunPod 작업 API + 네트워크 볼륨의 S3 호환 API), `modal`(GPU 없는 HTTP 게이트웨이를 거친다).
- **`ComfyBackend` 인터페이스**(`backend.ts`)가 넷을 가린다: `systemStats`, `objectInfo`, `listNodeClasses`, `queuePrompt`, `result`, `cancel`, `uploadImage`, `view`, 그리고 선택 메서드 `openSocket`, `releaseOutputs`, `listHistory`, `listModels`, `modelMetadata`.
- **워크플로**는 API 형식 그래프(`{ 노드 id: { class_type, inputs } }`)만 받는다. 리터럴 입력만 폼 필드가 된다. (새 앱에서도 템플릿은 API 형식 그래프다. 4-5부터 서버에 저장된 UI 형식 워크플로는 변환해서 들인다. 올린 파일은 지금도 API 형식만 받는다.)
- **그래프 패치**(`graph-patch.ts`): 연산은 `set`, `link`, `add`, `remove`다. `applyGraphPatch`가 복사본에 적용하고 `validateGraph`가 검사한다. `newProblems(template, patched)`로 패치가 새로 만든 문제만 본다.
- **완료 판정은 폴링**이다. WebSocket은 진행률과 "곧 끝남" 신호만 준다. WebSocket이 막힌 환경에서도 돈다.
- **취소**의 결과는 셋이다: `canceled`, `running`, `finished`.
- **준비 점검**(`readiness.ts`): 워크플로가 어느 서버에서 도는지 노드 카탈로그와 대조해 빠진 노드, 없는 모델 파일, 확인 불가를 낸다.
- **모델 계열**(`model-families.ts`): 13개 계열의 그리드, 기본값, CFG 범위, 네거티브 유무, 프롬프트 문체. 판정은 사용자 지정 → safetensors 메타데이터 → 파일 이름 순이다.
- 실행 추적 상태는 서버 프로세스 메모리에 있고, 재시작 뒤 진행 중이던 실행은 폴링을 다시 시작한다.

### 옮길 수 있는 범위

`src/lib/comfy`는 23개 파일 5,786줄이고 테스트 파일 21개(5,299줄)가 옆에 있다. 파일마다 `lib/comfy` 밖에서 무엇을 **값으로** 가져오는지를 import 문에서 셌다(2026-11-25. `@/` 별칭과 상대 경로 모두, 다른 파일을 거쳐 닿는 것 포함).

- **`runner.ts`와 `input-image.ts`를 뺀 21개 파일(5,108줄)은 보조 모듈 넷(263줄)만 같이 옮기면 앱 없이 선다.** 4-0이 옮긴 범위다. **옮겼다(2026-11-28)**: `packages/comfy`(`@cs/comfy`)에 있고 옮긴 테스트가 전부 통과한다. `lib/comfy`의 파일은 `packages/comfy/src/` 바로 아래에 같은 이름으로, 보조 모듈은 `src/support/`에 있다. 새 자리의 표와 원본과 달라진 곳은 `docs/archive/PLAN_4-0.md`에 있다.
- `runner.ts`(657줄)는 앱 서비스 열한 개에 묶여 있어 옮기지 않았다. 4-2에서 그 일을 생성 프로바이더 `@cs/comfy-provider`(제출, 따라가기, 출력 수집, 취소)와 생성 기능 컴포넌트(배치, 에셋으로 넣기)가 나눠 새로 썼다(2026-11-30). `input-image.ts`(21줄, 입력 이미지를 `sharp`로 다시 인코딩)는 옮기지 않았다: 미디어 입력은 에셋의 바이트 그대로 올린다(사용자가 `sharp`를 더하지 않기로 정했다). `runner`의 테스트 둘과 `input-image.test.ts`도 옮기지 않고 프로바이더의 시험을 새로 썼다.

| 파일                                                                 | 줄 수 | `lib/comfy` 밖에서 값으로 가져오는 것                                              | 옮기는 단계 |
| -------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------- | ----------- |
| `client.ts` — ComfyUI HTTP 구현(local, cloud)                        | 583   | 없음(타입: `db/schema`)                                                            | 4-0         |
| `protocol.ts` — 응답 파서                                            | 466   | 없음(타입: `db/schema`)                                                            | 4-0         |
| `workflow.ts` — 그래프와 필드의 순수 로직                            | 408   | 없음                                                                               | 4-0         |
| `graph-patch.ts` — 패치 연산과 검증                                  | 371   | 없음                                                                               | 4-0         |
| `modal/client.ts`                                                    | 346   | 없음                                                                               | 4-0         |
| `node-catalog.ts` — 노드 카탈로그 캐시와 검색                        | 214   | 없음                                                                               | 4-0         |
| `runpod/protocol.ts`, `runpod/object-info.ts`                        | 266   | 없음(타입: `attachments/media`)                                                    | 4-0         |
| `family-checks.ts`, `model-loaders.ts`                               | 295   | 없음                                                                               | 4-0         |
| `backend.ts`, `readiness.ts`                                         | 205   | 없음(타입: `db/schema`)                                                            | 4-0         |
| `graph-diff.ts`, `graph-text.ts`, `handoff.ts`                       | 183   | 없음                                                                               | 4-0 (`handoff.ts`는 4-4에서 지웠다: 쓰는 곳이 없었다) |
| `events.ts`                                                          | 28    | 없음(타입: `db/schema`, `generations.service`)                                     | 4-0 (4-4에서 지웠다: 프로바이더는 자기 `socket.ts`로 진행을 읽는다) |
| `embedded-graph.ts`                                                  | 43    | `media/png-text`(110줄, 의존 없음)                                                 | 4-0         |
| `model-families.ts`                                                  | 912   | `presets/match`(48줄, 의존 없음. 파일 이름 패턴 매칭)                              | 4-0         |
| `family-text.ts`                                                     | 153   | `model-families.ts`를 거쳐 `presets/match`(타입: `model-meta/types`)               | 4-0         |
| `runpod/volume.ts`                                                   | 268   | `storage/sigv4`(96줄), `storage/keys`(9줄). 둘 다 Node 내장 모듈만 쓴다            | 4-0         |
| `runpod/client.ts`                                                   | 367   | `runpod/volume.ts`를 거쳐 위 둘                                                    | 4-0         |
| `input-image.ts`                                                     | 21    | `attachments/image`(60줄), `sharp`                                                 | 4-2         |
| **`runner.ts`**                                                      | 657   | **깊게 묶여 있다**: 에셋, 배치, 캐릭터, 입력, 서버, 대화, 생성, 프로젝트, 워크플로 서비스와 인증 가드, 썸네일 | 새로 쓴다(4-2) |

옮길 때 볼 것:

- **같이 옮길 보조 모듈 넷**: `media/png-text.ts`, `presets/match.ts`, `storage/sigv4.ts`, `storage/keys.ts`. 앞의 셋에는 테스트가 있다(`png-text.test.ts`, `match.test.ts`, `sigv4.test.ts`). 옮기면서 하나가 더 있었다: `png-text.test.ts`가 `media/png-text.server.ts`(13줄, 압축된 텍스트 청크를 `node:zlib`로 푼다)를 가져오고, `embedded-graph.test.ts`가 픽스처 `media/__fixtures__/comfy-output.png`를 읽는다. 둘 다 같이 옮겼다.
- **테스트**: 21개 가운데 18개가 4-0의 파일에 붙어 있다. `input-image.test.ts`, `runner.test.ts`, `runner.runpod.test.ts`는 4-2에서 다룬다.
- **타입만 가져오는 곳**은 옮긴 패키지 안의 타입으로 바꾼다: `db/schema`(서버 종류 등), `generations.service`, `model-meta/types`, `attachments/media`. 4-0에서 `src/types.ts`에 모았다. `generations.service`의 생성 뷰는 옮기지 않고 진행 이벤트가 타입 인자로 받게 했다.
- **걷어낼 것**: `@/` 경로 별칭(11개 파일)과 `import "server-only"`(6개 파일: `client.ts`, `runner.ts`, `input-image.ts`, `runpod/volume.ts`, `runpod/client.ts`, `modal/client.ts`). Next.js(`next/*`)를 가져오는 곳은 없다.
- **서드파티 의존**: `zod`(7개 파일), `nanoid`(`modal/client.ts`, `runpod/client.ts`, `runner.ts`), `sharp`(`input-image.ts`).
- 오류 메시지는 한국어다(`ComfyError`).
- 키를 다른 출처로 보내지 않는 처리(`/view` 리다이렉트를 수동으로 따라간다)를 그대로 지킨다.

## 에이전트 도구

`src/lib/tools`에 정의된 도구 48개다. 새 구조에서는 기능 컴포넌트의 연산이 되고, 연산이 곧 도구다. 주제별로 묶었다(도구 그룹은 `workflow`, `generate`, `vision`, `project`, `review`, `web`, `mcp`, `delegate`이고 배정은 기존 `lib/tools/registry.ts`가 기준이다).

| 주제          | 도구                                                                                                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 워크플로      | `list_workflows`, `get_workflow`, `get_workflow_graph`, `save_workflow`, `propose_graph_patch`, `search_node_classes`, `describe_node_class`, `check_workflow_requirements`                          |
| 서버          | `list_comfy_servers`, `list_server_runs`, `import_server_run`                                                                                                                                        |
| 생성          | `propose_generation`, `start_generation`, `get_generation`, `list_generations`, `wait_for_runs`                                                                                                      |
| 보기·검수     | `view_image`, `view_media`, `inspect_media`, `transcribe_audio`, `submit_review`                                                                                                                     |
| 에셋          | `list_assets`, `list_asset_folders`, `create_asset_folder`, `update_asset_folder`, `move_assets`, `tag_assets`                                                                                       |
| 프로젝트 문서 | `list_projects`, `list_project_files`, `read_project_file`, `create_project_document`, `update_project_document`, `add_project_link`                                                                 |
| 캐릭터        | `list_characters`, `get_character`, `create_character`, `update_character_profile`, `add_character_reference`                                                                                        |
| 프리셋        | `read_preset`, `propose_preset_create`, `propose_preset_update`                                                                                                                                      |
| 삭제          | `propose_delete`                                                                                                                                                                                     |
| Blender       | `render_blender`, `get_blender_render`                                                                                                                                                               |
| 그 밖         | `web_search`, `fetch_page`, `search_conversations`, `delegate`                                                                                                                                       |

## 데이터

SQLite 테이블은 28개다.

```
settings providers projects conversations messages turn_runs usage_events attachments
comfy_servers comfy_server_models mcp_servers workflows generation_batches generations
asset_folders assets characters character_reference_roles character_references project_characters
project_files project_file_versions tags asset_tags presets preset_versions agents schedules
```

주요 값: 서버 종류 `local`·`cloud`·`runpod`·`modal`, 생성 상태 `queued`·`running`·`succeeded`·`failed`·`canceled`, 배치 상태 `pending`·`reviewed`, 에셋 종류 `image`·`video`·`audio`·`file`, 에셋 출처 `generation`·`upload`·`render`, 검토 상태 `pending`·`adopted`·`held`.

쌓인 양(DB와 저장 파일의 크기, 테이블별 행 수)은 운영 데이터라 이 문서에 적지 않는다.

기존 데이터는 새 앱으로 옮기지 않는다(사용자가 정함, 2026-11-30. `docs/DECISIONS.md` "확정").

## 대응표

기존 기능이 새 구조에서 어디로 가는지다. 1-4에서 dsh의 기능을 써 보고 사용자와 정했다(2026-11-28. `docs/DECISIONS.md` "확정", 써 본 결과는 `docs/DSH.md` "dsh가 이미 주는 기능"). "상태" 열의 낱말:

- **dsh** — dsh의 기본 기능이 맡는다. 사용자가 정한 방향("dsh로 변경 할수 있는건 dsh로 변경")에 따른 것이다.
- **옮긴다**, **다시 설계한다** — 우리가 만든다.
- **뺀다** — 옮기지 않는다.

| 기존 기능                                   | 기존 구현                                   | 새 자리                                                       | 상태                                              |
| ------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------- |
| LLM 프로바이더 관리                         | `lib/llm`, `providers`                      | dsh 설정 → Models, 계정 로그인은 설정의 "모델 로그인" 절      | dsh. 계정 로그인(OAuth) 방식은 dsh의 화면에 로그인을 시작하는 길이 없어 `@cs/sign-in`이 dsh의 인증 흐름을 우리 설정 화면에 내놓는다(3-7). 실제 계정으로 로그인을 끝내는 것은 미확인 |
| 스트리밍 채팅, 대화 저장                    | `lib/chat`, `conversations`, `messages`     | dsh 세션과 대화 화면                                          | dsh                                               |
| 메시지 재생성·편집                          | `lib/chat`                                  | —                                                             | 뺀다. dsh에 없다. dsh의 분기(그 메시지에서 새 세션으로 갈라지기)로 대신한다 |
| 도구 호출 루프                              | 프로바이더 구현 안                          | dsh 도구 루프                                                 | dsh                                               |
| 연결에서 뗀 턴, 진행·안 읽음                | `turn-hub`, `turn_runs`                     | dsh 호스트의 에이전트 루프. 표시는 우리 내비게이터            | dsh. 브라우저를 닫아도 턴이 끝까지 돈다(띄워 확인, 1-3). 진행·안 읽음은 우리 내비게이터가 dsh의 세션 상태를 읽어 점으로 그린다(띄워 확인, 3-6. 안 읽음은 dsh가 브라우저의 메모리에만 두어 새로고침하면 사라진다) |
| MCP 서버                                    | `lib/mcp`, `mcp_servers`                    | dsh MCP(`mcp-manager`)                                        | dsh(띄워 확인, 1-4). 서버를 더하는 설정 화면이 dsh에 없어 프로필의 패치 파일로 더한다. 설정 화면의 카드는 만들지 않았다(3-5는 ComfyUI 서버의 절만 만들었다. 필요해지면 따로 한다) |
| 예약 실행                                   | `schedules`, `lib/scheduler.ts`             | dsh 예약(`schedule` 행, Automation tasks 화면)                | dsh(띄워 확인, 1-4). 사용자가 화면에서 만든다("Create manually"). 에이전트에게 dsh의 예약 도구는 주지 않는다(모든 예약을 고치고 승인 없이 지운다). 에이전트가 예약을 다루는 우리 도구는 `@cs/schedule`이다(2-3i. 이 프로젝트에서 만든 예약만, 삭제는 제안). 실행 결과의 기록과 연속 실패 뒤 자동 끄기는 옮기지 않는다 |
| 페이지 가져오기                             | `fetch_page`                                | dsh 웹 도구(`web_fetch`)                                      | dsh(띄워 확인, 1-4)                               |
| 웹 검색                                     | `web_search`, `lib/search`                  | dsh의 검색 자리(`ctx.web.registerSearchProvider`)에 꽂는 우리 플러그인 `@cs/web-search` | 새로 썼다(2-3h). 도구는 dsh의 `web_search`(인자는 `queries`)다. 기존의 `count`·`language`·`timeRange` 인자는 없다(언어는 설정 하나) |
| 프리셋, 자동 개선                           | `presets`, `preset_versions`                | 계획 2의 기능 컴포넌트(저장, 버전, 제안 후 승인, 자동 적용). 에이전트에게 싣는 길은 dsh 스킬 서비스 | 옮긴다                                            |
| 스킬 가져오기                               | `presets/skill-source.ts`                   | dsh 스킬 폴더(프로젝트의 `.dsh/skills`, home의 `skills`)      | dsh. 가져오는 화면은 만들지 않는다. 폴더에 넣으면 실린다 |
| 역할 에이전트, 위임                         | `agents`, `delegate`                        | dsh 서브에이전트(`subagent`). 역할은 에이전트 프리셋(8-1), 검수 판정은 `@cs/review`(8-0), 연출·검수·조립 순서는 작업 절차 스킬(`@cs/procedures`, 8-3) | dsh 위임(띄워 확인, 1-4) + 계획 8에서 완성(사용자가 정함, 2026-12-02): 구조화된 검수 판정 `review.submit`(8-0), 5역할 프리셋(`cs-director`·`cs-writer`·`cs-planner`·`cs-producer`·`cs-reviewer`)과 자식 모델 선택(8-1), 드라마 연출 절차(8-3)를 더한다 |
| 기억                                        | 프리셋                                      | 프리셋 기능 컴포넌트                                          | 따로 만들지 않는다                                |
| 대화 검색                                   | `messages_fts`, `search_conversations`      | dsh 세션 검색. 입력은 우리 내비게이터                         | dsh. 내비게이터에 검색 입력이 있다(3-6): 제목은 바로 찾는다. 본문 검색은 dsh의 색인을 번들이 켜서 된다(`openAt: "first-search"`, 색인 파일은 dsh home. 띄워 확인, 2026-11-30). 에이전트가 쓰는 검색 도구는 dsh에 없다 |
| 첨부(이미지·오디오·영상)                    | `attachments`                               | dsh 첨부                                                      | dsh. 이미지는 모델에게 이미지로 간다(띄워 확인, 1-4). 오디오·영상은 파일로 받기만 하고, 에이전트에게 보이는 변환은 미디어 검수(2-6)가, 첨부한 이미지·영상·오디오는 프로젝트의 에셋이 된다(2-5, `@cs/asset`). 첨부한 `.md`·`.txt` 파일은 프로젝트 문서가 된다(`@cs/document`, 2026-11-30) |
| 프로젝트 문서와 버전                        | `project_files`, `project_file_versions`    | 프로젝트 문서 기능 컴포넌트 `@cs/document`(2-3g)              | 새로 썼다(2-3g). 도구는 `cs_doc_list`, `cs_doc_read`, `cs_doc_create`, `cs_doc_update`, `cs_doc_add_link`, `cs_doc_delete`(제안)다. PDF·이미지 문서와 캐릭터의 문서는 만들지 않았다. 에이전트에게 파일 도구를 주지 않기로 했다(1-4) |
| 로그인                                      | 비밀번호 + iron-session                     | dsh의 토큰 주소 + 세션 쿠키, 그 앞에 리버스 프록시 쪽 인증    | dsh. 비밀번호 로그인은 만들지 않는다(1-5에서 정했다. `docs/ARCHITECTURE.md` "접속과 배포") |
| 비밀값 저장                                 | AES-256-GCM, `APP_SECRET`                   | dsh 자격 증명 저장소                                          | dsh. 플러그인에서 쓰고 지우는 것을 띄워 확인했다(2026-11-30) |
| ComfyUI 서버 등록과 연동                    | `lib/comfy`, `comfy_servers`                | 계획 4. 서버 등록은 `@cs/comfy-servers`(4-1): 목록은 dsh home의 저장소, 키는 dsh 자격 증명 저장소. 화면은 dsh 설정의 "ComfyUI 서버" 절(`@cs/ui-settings`, 3-5) | 등록은 새로 썼다(4-1). 연동은 옮겼다(4-0)        |
| 실행 서버: 자체 호스팅 ComfyUI(`local`)    | `lib/comfy/client.ts`, `runner.ts`          | 생성 프로바이더 `@cs/comfy-provider`(4-2)                     | 새로 썼다(4-2). 실행기는 옮기지 않고 동작만 보고 썼다 |
| 실행 서버: Comfy Cloud(`cloud`)             | `lib/comfy/client.ts`(kind `cloud`), `runner.ts` | 생성 프로바이더(4-3). 클라이언트는 4-0에서 옮긴 것(4-3에서 결함 몇을 고쳤다)| 이었다(4-3). 가짜 서버로 우리 쪽만 띄워 확인했고 실제 Comfy Cloud는 미확인이다(사용자가 서버를 등록한 뒤에 본다) |
| 실행 서버: Modal 게이트웨이(`modal`)        | `lib/comfy/modal`, `runner.ts`              | 생성 프로바이더(4-3). 클라이언트는 4-0에서 옮긴 것(4-3에서 결함 몇을 고쳤다)  | 이었다(4-3). 워커가 거절한 그래프는 실패한 실행이다. 가짜 게이트웨이로 우리 쪽만 띄워 확인했고 실제 게이트웨이는 미확인이다 |
| 실행 서버: RunPod Serverless(`runpod`)      | `lib/comfy/runpod`, `runner.ts`             | —                                                             | 뺀다(사용자가 정함, 2026-11-30). 라이브러리의 구현과 등록부의 종류는 남기고, 설정 화면의 폼이 내놓지 않으며 등록된 서버는 "실행 자리 아님"으로 보인다(4-3) |
| 워크플로: 템플릿, 가져오기, 그래프 패치     | `workflows`, `graph-patch.ts`               | 워크플로 기능 컴포넌트 `@cs/workflow`(2-3c) + 연동 라이브러리 `@cs/comfy`(4-0) | 기능 컴포넌트는 새로 썼다(2-3c). 도구는 `cs_workflow_list`, `cs_workflow_get`, `cs_workflow_graph`, `cs_workflow_check_patch`, `cs_workflow_save_variant`, `cs_workflow_delete`다. 패치를 바로 실행하는 것은 생성(2-3d)이고, 서버를 읽는 도구는 아래 네 줄(4-4) |
| 노드 검색과 설명                            | `node-catalog.ts`                           | `@cs/workflow`의 조회 연산(4-4). 노드 카탈로그는 카탈로그 항목의 `nodeCatalog`로 읽는다 | 새로 썼다(4-4). 도구는 `cs_workflow_node_search`, `cs_workflow_node`. 실행 자리가 있을 때만 있다. 라이브러리의 검색·설명은 4-0에서 옮긴 것 |
| 준비 점검과 모델 파일 목록                  | `readiness.ts`, 모델 목록                   | `@cs/workflow`의 조회 연산(4-4)과 화면용 라우트 `/api/cs/workflow/readiness` | 새로 썼다(4-4). 도구는 `cs_workflow_readiness`, `cs_workflow_model_files`. 없는 노드·모델 파일, 확인할 수 없는 파일, 계열 경고를 답한다. 막지 않는다 |
| 서버의 실행 기록에서 워크플로 가져오기      | 서버 히스토리 가져오기                      | `@cs/workflow`의 `workflow.import_run`과 `workflow.server_runs`(4-4), 화면용 라우트 `/api/cs/workflow/server-runs` | 새로 썼다(4-4). 에이전트의 가져오기는 제안이다. 같은 그래프를 이미 가져왔으면 목록의 `imported`가 알려 주지만 막지는 않는다. 실행 기록을 읽을 수 있는 서버 종류는 local뿐이다 |
| 서버에 저장된 워크플로에서 가져오기         | 없었다(기존 계획의 17-4로 미뤄 둔 채였다)   | `@cs/comfy/ui-to-api`(UI 형식 → API 형식 변환기)와 `@cs/workflow`의 `workflow.server_saved`·`workflow.import_saved`(4-5), 화면용 라우트 `/api/cs/workflow/server-saved` | 새로 만들었다(4-5, 2026-11-30). 기존 앱에 없던 기능이다. 기존 계획은 서브그래프를 거절하려 했으나 지금의 ComfyUI가 저장하는 워크플로에 서브그래프가 흔해서 펼치게 했다. 에이전트의 가져오기는 제안이다. 읽을 수 있는 서버 종류는 local뿐이다 |
| 모델 계열 안내와 계열 경고                  | `model-families.ts`, `family-text.ts`, `family-checks.ts` | `@cs/workflow`의 `workflow.model_family`(4-4). 경고는 `check_patch`·`save_variant`·`readiness`와 `gen.run`의 보고 | 새로 썼다(4-4). 계열 값과 규칙은 4-0에서 옮긴 라이브러리 한 곳이다. 사용자가 정해 둔 계열이 있으면 그것으로(7-4: 서버마다의 파일 이름에 묶인 지정, `@cs/comfy-servers`의 저장소와 설정·준비 점검의 고르기), 메타데이터를 주는 서버면 메타데이터로, 아니면 파일 이름으로 가른다. 경고만 하고 막지 않는다 |
| 생성, 배치, 검토                            | `generations`, `generation_batches`, `runner.ts` | 생성 기능 컴포넌트 `@cs/generation`(2-3d) + 계획 4(실행) | 기능 컴포넌트는 새로 썼다(2-3d). 도구는 `cs_gen_run`(기존의 `propose_generation`과 `start_generation`이 하나다: 프로젝트 설정에 따라 제안이거나 실행), `cs_gen_get`, `cs_gen_list`, `cs_gen_targets`이고, 기다리기는 `cs_proj_wait`다. 검토는 에셋의 검토 상태(`asset.review`)다. 실제 실행은 생성 프로바이더(4-2) |
| 에셋, 갤러리, 폴더, 태그, 비교              | `assets`, `asset_folders`, `tags`           | 에셋 기능 컴포넌트 `@cs/asset`(2-3b) + 계획 3의 화면          | 서버 쪽은 새로 썼다(2-3b). 폴더·태그·검토 상태는 기록과 리듀서다. 도구는 `cs_asset_list`(폴더 목록은 프로젝트 요약의 `asset_folders`), `cs_asset_folder_create`·`_update`·`_delete`, `cs_asset_move`, `cs_asset_tag`, `cs_asset_delete`다. 갤러리와 비교는 3-2 |
| 프로젝트, 작업 공간                         | `projects`, `(workspace)` 라우트            | dsh 작업공간(폴더) 하나가 프로젝트 하나 + 프로젝트 계층       | 다시 설계한다                                     |
| 캐릭터                                      | `characters` 외 3개 테이블                  | 캐릭터 기능 컴포넌트 `@cs/character`(2-3e) + 전역 공용 라이브러리 `@cs/library`(5-4) | 새로 썼다(2-3e). 프로젝트 안에는 독립 기록으로 두어 폴더 자기완결과 실행 취소를 지키고, 다회차 공유를 위해 5-4에서 dsh home의 전역 공용 라이브러리(`@cs/library`)와 프로젝트 가져오기·동기화를 더한다(사용자가 정함, 2026-12-02). 도구는 `cs_char_list`, `cs_char_get`, `cs_char_create`·`cs_char_update`(제안), `cs_char_add_references`, `cs_char_remove_reference`(제안)다 |
| 구조화 검수 판정                            | `submit_review`, `review-verdict.ts`, `review-routing.ts` | 검수 판정 기능 컴포넌트 `@cs/review`(8-0), 카드는 `@cs/ui-chat-cards` | 새로 썼다(8-0). 도구는 `cs_review_submit`·`cs_review_resolve`(제안)·`cs_review_list`. 대상별 판정과 원인 단계, 전체 판정은 계산. 기존의 "역할의 실행이 끝나면 그 단계의 대기를 지운다"는 옮기지 않았다: 반려는 재검수나 사용자의 승인으로만 풀린다. 원인 단계에 따라 역할을 막는 일은 8-1 |
| 미디어 검수(ffmpeg, 받아쓰기)               | `lib/media`                                 | 미디어 검수 기능 컴포넌트 `@cs/media`(2-6)                    | 새로 썼다(2-6). 도구는 `cs_media_inspect`, `cs_media_view`, 설정된 때만 `cs_media_transcribe`. 이미지 보기는 `cs_media_view` 하나에 합쳤다 |
| Blender 렌더                                | `lib/media/blender.ts`, `lib/renders`       | 기능 컴포넌트 `@cs/blender`                                   | 새로 썼다(2-7). 도구는 `cs_blender_render`와 `cs_blender_status`다. 에이전트의 렌더는 기본이 제안이고 결과는 검토 대기다(기존은 바로 채택) |
| S3 호환 스토리지, 백업·내보내기             | `lib/storage`, `lib/zip.ts`                 | `@cs/storage`(복제), `@cs/export`(내보내기·백업)              | 새로 썼다(2-8). 기존은 스토리지 드라이버가 파일의 자리였고, 새 앱은 로컬 폴더가 원본이고 S3는 복제본이다 |
| 사용량·요금                                 | `usage_events`                              | —                                                             | 뺀다                                              |

옮기는 순서(2-3. 사용자가 정했다): 에셋 → 워크플로 → 생성·배치·검토 → 캐릭터 → 프리셋 → 프로젝트 문서 → 웹 검색. 그 뒤에 미디어 검수, Blender 렌더, S3 스토리지와 백업이 온다(2-6~2-8).

## 유지할 도메인 규칙

기존 저장소가 정한 규칙 가운데 구현이 아니라 동작에 관한 것이다. 출처는 `comfy-studio/AGENTS.md` "꼭 지킬 것", `comfy-studio/docs/ARCHITECTURE.md` "ComfyUI 연동", `comfy-studio/docs/CONVENTIONS.md`다. 옮길 때 그대로 지킨다. 구조가 달라져도 뜻은 같아야 한다.

- **에이전트는 아무것도 직접 지우지 않는다.** 삭제는 제안이고, 사용자가 채팅의 카드에서 승인할 때 실행된다.
- **에이전트는 캐릭터 프로필과 프리셋을 직접 쓰지 않는다.** 제안 카드를 내고 사용자가 승인하면 적용한다. 예외는 사용자가 "자동 개선"을 켠 프리셋에 부분 수정만 담은 제안 하나다(한 요청에 프리셋당 3회까지). 이 예외를 넓히지 않는다.
- **에이전트가 바꾼 문서와 프리셋은 이전 내용이 버전으로 남는다.**
- **워크플로는 템플릿이다.** 그래프를 바꿀 때는 그래프 패치 연산으로만 바꾸고, 서버로 보내기 전에 검증한다. 템플릿 그래프를 덮어쓰지 않는다. 남기고 싶으면 변형을 새로 만든다.
- **계열에 어긋나는 값은 경고만 한다.** 실행 직전에 값을 몰래 바꾸지 않는다.
- **모델 계열 규칙은 한 곳에만 둔다.** 값은 출처(모델 카드, Comfy-Org 템플릿, ComfyUI 소스)에서 읽은 것만 적는다. 공개되지 않은 값은 비운다. 추측하거나 0을 넣지 않는다.
- **이미지 입력은 파일 이름이 아니라 참조로 받는다**(에셋 id, 첨부 id). 실행 직전에 서버의 input 폴더로 복사한다. 첨부는 쓰이는 순간 에셋이 된다.
- **생성 요청 하나가 배치 하나다.** 배치의 출력은 검토 대기로 들어오고 사용자가 채택한다. 에셋 목록의 기본은 채택된 것만이다.
- **생성 백엔드 호출은 `ComfyBackend` 구현을 통해서만 한다.** 실행 추적, 결과 수집, 취소 판정은 한 곳에서 한다.
- **`/prompt` 검증 실패는 기록을 남기지 않는다.** 큐에 아무것도 가지 않은 요청은 실행으로 치지 않는다.
- **키를 다른 출처로 보내지 않는다.** 리다이렉트는 수동으로 따라간다.
- **영상과 오디오를 에이전트에게 보일 때는 텍스트나 이미지**(프레임, 스펙트로그램)로 바꿔 넘긴다.
- **에이전트가 쓴 Blender 스크립트는 격리된 작업 서버 안에서만 실행한다.**
- **API 키는 평문으로 DB·로그·응답에 남기지 않는다.** 새 구조에서는 설정 파일과 기록도 여기에 든다.
- **도구 설명은 LLM용 영어, 사용자에게 보이는 결과 문구는 한국어다.**

새 구조에서 그대로는 서지 않는 규칙이 둘 있다.

- 첫째·둘째 규칙(직접 지우지 않는다, 직접 쓰지 않는다)은 기존 앱에서 에이전트의 도구가 우리가 만든 것뿐이라 지켜졌다. dsh의 기본 에이전트 프리셋은 셸과 파일 도구를 준다. 그래서 우리 프리셋은 셸과 파일 도구를 주지 않고(1-4에서 정했다), 우리 화면이 만드는 세션은 늘 우리 프리셋이다(`docs/DSH.md` "에이전트 프리셋"). 사용자가 dsh의 설정에서 기본 제공 프리셋을 골라 dsh 쪽에서 만든 세션에는 이 보장이 없다. "제안하고 승인받는다"는 프로젝트 계층의 제안 장치로 옮겼다(2-3a, 사용자가 정함 2026-11-28): 승인이 필요한 연산은 `agent: "propose"`로 선언하고, 에이전트의 호출은 제안으로 남았다가 사용자가 승인하면 사용자 이름으로 실행된다(`docs/ARCHITECTURE.md` "제안과 승인"). 사용자만 하는 일(채택과 보류)은 `agent: "none"`으로 선언해 에이전트 도구를 만들지 않는다.
- "`/prompt` 검증 실패는 기록을 남기지 않는다"는 프로젝트 계층의 실행 흐름(`pending` 기록이 서버 제출보다 먼저 추가된다)과 순서가 맞지 않는다. 2-1에서 사용자가 정했다: 큐에 넣지 않는 검증은 기록을 쓰기 전에 하고, 그래도 서버가 제출을 거절하면 기록은 `failed`로 남되 `not_queued`로 표시해 실행으로 세지 않는다(`docs/ARCHITECTURE.md` "카탈로그 계약").
