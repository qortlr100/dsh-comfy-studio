# 계획 5~8 상세 계획 — AI 드라마 제작 스튜디오 완성

2026-12-02 기반 점검 결과를 바탕으로, 계획 1~4 위에 **DreamVerse의 창작 작업대(캔버스·타임라인)·편집 도구·연출 절차**와 **기존 `comfy-studio`의 멀티 에이전트 드라마 제작 파이프라인·공용 자산 체계**를 얹어 원래 목표인 **AI 드라마 제작 스튜디오**를 완성하기 위한 전체 단계 작업 계획이다.

단계 체크리스트와 진행 상태는 `docs/ROADMAP.md`에서 관리하고, 이 문서는 새로운 세션이 단계별 계획(`docs/PLAN_<단계>.md`)을 세우고 구현할 때 따를 설계 기준과 명세를 담는다.

---

## 1. 배경과 점검 진단 (2026-12-02)

계획 1(기반), 계획 2(4계층 서버), 계획 3(화면), 계획 4(Comfy 연결)로 36개 패키지(단위 시험 191파일 2,963개 통과, **띄워 확인**, 2026-12-02)의 엔지니어링 토대는 갖춰졌다. 그러나 실제 코드와 DreamVerse 원본(`ec0ac62760`), 기존 `comfy-studio` 소스를 대조한 결과 원래 목적 대비 아래 네 가지 축이 비어 있거나 끊겨 있음이 확인됐다(**소스 확인**·**띄워 확인**, 2026-12-02).

1. **영상·오디오 가공 및 조립 계층 부재**:
   - 앞 샷 영상의 마지막 프레임을 PNG 에셋으로 뽑아 다음 샷 ComfyUI I2V 입력으로 넘기는 `asset.grab_still`, 영상 구간을 자르는 `asset.cut_segment`(DreamVerse `@dv/asset-pool`), 대사 오디오를 무음 기준으로 나누고 배속을 맞추는 `audioedit.split`·`audioedit.speed`(`@dv/audio-edit`), 멀티트랙 비디오·오디오 타임라인 편집과 최종 에피소드 MP4 내보내기(`@dv/timeline`)가 모두 제외됐다.
   - 대사 음성(TTS)이나 ComfyUI 밖의 외부 이미지 생성·편집 API(`/v1/images/*`)를 직접 호출하는 카탈로그 프리미티브와 프로바이더가 없다(**소스 확인**, 2026-12-02).
2. **창작 작업대 UI와 화면 간 연결 부재**:
   - 가운데 화면이 8개의 독립 관리 탭(`갤러리·워크플로·생성·캐릭터·문서·프리셋·기록·관리`)으로만 나뉘어 있고 DreamVerse의 **캔버스(`@dv/ui-canvas`)**와 **타임라인 에디터(`@dv/ui-timeline`)**, 우측 패널의 에셋·기록 겸용 탭이 없다.
   - `ctx.csShell`에 화면 간 이동(`openView`)과 URL 해시 복원, 전역 `Ctrl+Z` 단축키가 없고, `/api/cs/projects/summary`(표지 이미지·수정 시각) 라우트는 화면에서 호출되지 않으며, 채팅 `cs:` 참조를 넣는 UI 버튼·동선도 전무하다.
3. **계보(`based_on`)·변경 전파(`supersedes`·`stale`) 미연결 및 다회차 공유 한계**:
   - `@cs/project`에 이식된 `supersedes`·`basedOn`·`stale` 엔진을 실제로 선언하는 기능 컴포넌트가 하나도 없어 대본·캐릭터 변경 시 재촬영 대상 샷이 표시되지 않는다.
   - 드라마 씬 일관성에 필요한 **장소(`location`)**·**화풍(`style`)** 레퍼런스가 없고, 워크플로·캐릭터가 프로젝트 폴더 안에만 갇혀 다회차(EP01, EP02…) 제작 시 공유·동기화가 되지 않는다.
4. **AI 드라마 연출 워크플로·멀티 에이전트 팀 부재 및 기반 결함**:
   - 기존 앱의 **5역할 팀(`디렉터·작가·연출자·작업자·검수자`) + 원인 단계별(`story`/`direction`/`production`) 구조화 검수(`submit_review`)**와 DreamVerse의 **`story-directing`(비트→콘티 합의→연속 샷 경계 검수→타임라인 조립)**이 빠져 있다.
   - 기반 코드에 `.prettierignore`의 `.claude` 누락(`pnpm check` 실패), `tests/integration/cloud-fake.ts` 역순 조회 레이스, Comfy Cloud `404` 시 15분 GPU 점유 폴링, 미디어 업로드 시 불필요한 메모리 복사 및 `overwrite: "false"` 중복 파일 누적, 전체 동시 생성 1개 고정(`gpuConcurrency: 1`), Blender 렌더 재시작 미복구가 남아 있다.

---

## 2. 확정된 설계 방향 (사용자 확정, 2026-12-02)

출처는 `docs/DECISIONS.md` "확정"(2026-12-02)이다. 전제를 바꾸려면 먼저 사용자에게 묻는다.

| 주제 | 확정된 방향 |
| --- | --- |
| **가운데 화면과 우측 패널** | **캔버스(`@cs/ui-canvas`) + 타임라인(`@cs/ui-timeline`)을 가운데 주 작업대로 도입**하고 기존 관리 화면도 유지한다. 에셋(갤러리)과 기록(히스토리)은 가운데 화면과 **우측 사이드바 탭을 겸용**해 캔버스·타임라인을 열어 둔 채 나란히 쓸 수 있게 한다. 상단 탭 과밀을 막기 위해 캐릭터·장소·화풍은 하나의 레퍼런스 화면 안에서 전환하거나 정돈된 순서로 둔다. |
| **다회차 자산 공유** | **전역 공용 라이브러리(`@cs/library`, `$DSH_HOME/storages/cs_library/`) + 프로젝트로 가져오기·동기화**를 지원한다. 대상은 **워크플로 템플릿, 캐릭터, 장소, 화풍** 넷이다. 프로젝트 폴더 안의 기록·블롭 자기완결성과 실행 취소는 그대로 유지한다. |
| **연출·검수 에이전트 구조** | **5역할 에이전트 프리셋(`디렉터 · 작가 · 연출자 · 제작 작업자 · 검수자`) + 서브에이전트 모델 선택 허용(`modelSelection: true`) + 구조화 검수 판정(`@cs/review`의 `review.submit`, 원인 단계 `story`/`direction`/`production`)**을 DreamVerse의 **`story-directing`·연속 샷 경계 검수·타임라인 조립 절차**와 결합한다. 모든 우리 에이전트 프리셋은 셸·파일 도구를 주지 않는 원칙을 그대로 지킨다. |
| **대사 음성(TTS)·오디오 연결** | **ComfyUI 오디오/TTS 워크플로 실행(`gen.run`)을 기본 지원**하면서, 환경 변수로 설정된 때 켜지는 **선택적 외부 OpenAI 호환 TTS 서버(`@cs/catalog`의 `speech` 프리미티브 + `@cs/tts-provider` + `@cs/speech`)**를 함께 지원한다. |
| **외부 이미지 생성 API 연결** | **ComfyUI 워크플로 실행(`gen.run`)을 기본 유지**하면서, 환경 변수로 설정된 때 켜지는 **선택적 외부 OpenAI 호환 이미지 생성·편집 서버(`@cs/catalog`의 `image` 프리미티브 + `@cs/image-provider` + `@cs/image`, `6-1b`)**를 함께 지원한다. |

---

## 3. 새 세션에서 작업을 이어가는 법

새로운 세션의 에이전트는 아래 순서로 한 단계씩 진행하고 병합한다(`AGENTS.md` "브랜치·커밋·병합" 준수).

1. **진입 확인**: `AGENTS.md` → `docs/ROADMAP.md` 맨 위의 **다음 작업** 확인 → 이 문서(`docs/PLAN_DRAMA.md`)에서 해당 단계의 명세를 읽는다.
2. **워크트리 생성**: `main`에 직접 커밋하지 않는다.
   ```sh
   git fetch origin main
   git worktree add .claude/worktrees/<단계-이름> -b <단계-브랜치> origin/main
   cd .claude/worktrees/<단계-이름>
   pnpm install
   ```
3. **DreamVerse 원본 참조가 필요한 단계(`6-0`, `6-2`, `7-2`, `7-3`, `8-3`)**:
   저장소 밖 임시 폴더(예: `/tmp/dreamverse-ref`)에 `https://github.com/fastvideo-project/dreamverse-harness` 커밋 `ec0ac62760`을 받아 읽고, 작업이 끝나면 임시 폴더를 지운다. 코드를 옮긴 파일은 `THIRD_PARTY_NOTICES.md`에 출처·커밋·바꾼 점을 적는다.
4. **단계 계획 문서 작성**: 구현 전에 `docs/PLAN_<단계>.md`(예: `docs/PLAN_5-0.md`)에 파일 단위 설계와 시험 목록을 적는다. 이 문서와 `docs/DECISIONS.md`에 없는 새 "미정"이 나오면 구현 전에 사용자에게 묻는다.
5. **구현과 분담**: 규모가 중·대·특대인 단계는 `AGENTS.md` "구현 작업 분담"에 따라 파일이 겹치지 않는 단위로 나누고, 공유 파일(`packages/bundle/cordis.patch.yml`, `packages/bundle/package.json`, 루트 `package.json`, 계약 타입)은 지휘 세션이 직접 고친다.
6. **검증과 완료 처리**:
   - `pnpm check` 통과 필수. 화면·플러그인 등록·번들·실행기에 닿는 변경은 `pnpm test:integration` 전체 통과 필수(한 번에 하나만 실행).
   - 단계가 끝나면 `docs/PLAN_<단계>.md`에 결과를 적고 `docs/archive/`로 옮기며, `docs/ROADMAP.md`(`[x]`), `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/DESIGN.md`(부품 변경 시)를 같은 브랜치에서 갱신한다.
   - 막힌 결정이 없으면 푸시 → PR 생성 → 체크·리뷰 봇 확인 및 대응 → 스쿼시 병합 → 워크트리·브랜치 정리 후 본 체크아웃 `main`을 최신화한다.

---

## 4. 아키텍처와 의존 규칙

계획 1~4가 세운 **단방향 의존 규칙**(`AGENTS.md` "꼭 지킬 것")을 깨지 않고 아래와 같이 얹는다.

```
화면 (@cs/ui-shell, @cs/ui-canvas, @cs/ui-timeline, @cs/ui-gallery, @cs/ui-references …)
  │ HTTP /api/cs/… , /cs/events , ctx.csShell
  ▼
화면용 API (@cs/api) ──────────────────────┐
  │                                        │ (읽기만)
  ▼                                        ▼
프로젝트 계층 (@cs/project)          카탈로그 (@cs/catalog: graph, speech, image)
  ▲ 연산·리듀서·계보·멘션·내보내기 등록       ▲ 항목 등록          ▲ 소비 (whileServing)
  │                                        │                    │
기능 컴포넌트                        프로바이더            생성·합성 기능 컴포넌트
  @cs/asset (+ grab_still, cut_segment)   @cs/comfy-provider   @cs/generation (graph)
  @cs/audio-edit (split, speed)           @cs/tts-provider     @cs/speech (speech)
  @cs/workflow, @cs/blender, @cs/media    @cs/image-provider   @cs/image (image)
  @cs/document (+ from 계보)
  @cs/character, @cs/location, @cs/style ──▶ 공용 라이브러리 (@cs/library: $DSH_HOME 저장소)
  @cs/timeline (멀티트랙 + export)             (주인 컴포넌트가 자기 가져오기·동기화 연산을 등록)
  @cs/canvas (노드 목록·배치 리듀서)
  @cs/review (원인 단계별 검수 판정)
  ▲
  │ 에이전트 도구(cs_*) 호출 순서만 기술
작업 절차 (@cs/procedures: cs-drama-directing, cs-shot-continuity, cs-timeline-editing …)
번들 (@cs/bundle: 플러그인 행 + 5역할 에이전트 프리셋)
```

핵심 경계 규칙:
- **기능 컴포넌트끼리는 서로의 연산을 이름으로 부르지 않는다.** 필요한 조회는 공개 서비스(`ctx.csCharacter.resolve`, `ctx.csLocation.resolve`, `ctx.csStyle.resolve`, `ctx.csWorkflow.resolve`, `ctx.csAsset.stage`)로만 한다.
- **`@cs/library`는 `$DSH_HOME` 저장소 도메인과 공용 파일 보관만 맡는다.** 프로젝트 안으로 들여오거나 동기화하는 연산(`workflow.import_shared`, `char.import_shared`, `loc.import_shared`, `style.import_shared`)은 각 데이터의 주인 기능 컴포넌트가 등록한다.
- **브라우저로 나가는 타입 진입점(`*/types`, `*/wire`)은 DSH 호스트 패키지를 `import type`으로도 가져오지 않는다.**

---

## 5. 두 번째 목표 — AI 드라마 한 줄기

계획 4의 첫 목표("단일 워크플로 실행 → 갤러리 표시")를 잇는 통합 완료 기준이다(`8-3`에서 `tests/integration/drama-goal.test.ts`로 검증).

> **채팅에서 디렉터 에이전트에게 2샷 짧은 드라마 장면을 요청하면, 대본·샷 리스트 문서와 캐릭터·장소 레퍼런스를 거쳐 샷 1을 생성하고, `cs_asset_grab_still`로 뽑은 마지막 프레임으로 샷 2를 연속 생성하며, 대사 오디오를 맞춰 타임라인에 배치·검수(`cs_review_submit`)한 뒤 `cs_timeline_export`로 완성된 MP4 영상이 프로젝트와 타임라인·캔버스 화면에 뜬다.**

---

## 6. 단계별 작업 명세 (계획 5 ~ 계획 8)

### 순서와 선행 관계

| 단계 | 제목 | 먼저 끝나야 하는 것 | 크기 |
| --- | --- | --- | --- |
| **5-0** | 기반 결함 수정 및 실행 안정화 | 없음 | 중 |
| **5-1** | 실행 자리별 동시성 스케줄러 분리 | 5-0 | 중 |
| **5-2** | 계보(`based_on`)와 변경 전파(`supersedes`·`stale`) 연결 | 5-0 | 대 |
| **5-3** | 장소(`@cs/location`)·화풍(`@cs/style`) 기능 컴포넌트 | 5-2 | 대 |
| **5-4** | 다회차 공용 라이브러리(`@cs/library`)와 동기화 | 5-3 | 대 |
| **6-0** | 영상 프레임 추출·구간 컷 및 오디오 가공(`@cs/audio-edit`) | 5-0 | 대 |
| **6-1** | 대사 음성(TTS) 카탈로그·프로바이더(`@cs/tts-provider`, `@cs/speech`) | 5-0 | 대 |
| **6-1b** | 외부 이미지 생성 API 카탈로그·프로바이더(`@cs/image-provider`, `@cs/image`) | 5-2 | 대 |
| **6-2** | 멀티트랙 타임라인과 에피소드 내보내기(`@cs/timeline`) | 5-2, 6-0 | 특대 |
| **7-0** | 셸 내비게이션 통합·우측 에셋/기록 탭·홈 개편 | 5-0 | 대 |
| **7-1** | 화면 간 연결 동선과 채팅 `cs:` 참조 넣기 | 7-0 | 대 |
| **7-2** | 캔버스 데이터 계층과 화면(`@cs/canvas`, `@cs/ui-canvas`) | 5-3, 7-0 | 특대 |
| **7-3** | 멀티트랙 타임라인 에디터 화면(`@cs/ui-timeline`) | 6-2, 7-0 | 특대 |
| **7-4** | 레퍼런스(캐릭터·장소·화풍)·공용 라이브러리·음성/외부 이미지·계열 지정 화면 | 5-4, 6-1, 6-1b, 7-1 | 대 |
| **8-0** | 구조화 검수 판정 컴포넌트(`@cs/review`)와 검수 카드 | 5-2, 7-1 | 중 |
| **8-1** | 5역할 드라마 에이전트 프리셋과 서브에이전트 위임 개방 | 5-3, 6-1b, 6-2, 8-0 | 대 |
| **8-2** | 프리셋 맥락 안내 확장과 드라마 기본 레시피 복원 | 5-3 | 중 |
| **8-3** | AI 드라마 통합 작업 절차(`@cs/procedures`)와 종단 간 검증 | 7-2, 7-3, 8-1, 8-2 | 대 |

---

### 계획 5 — 기반 정비·계보 활성화 및 공용 라이브러리

#### 5-0 기반 결함 수정 및 실행 안정화
- **목적**: 점검에서 드러난 빌드·시험 결함과 ComfyUI/Blender 실행기의 안정성·메모리 문제를 먼저 잡는다.
- **대상**: `.prettierignore`, `tests/integration/cloud-fake.ts`, `@cs/comfy`, `@cs/comfy-provider`, `@cs/blender`.
- **구현 항목**:
  1. `.prettierignore`에 `.claude`를 추가해 로컬 워크트리·설정 파일이 `pnpm format:check`(`pnpm check`)를 깨뜨리지 않게 한다.
  2. `tests/integration/cloud-fake.ts`의 `jobStatus()`가 `/queue`를 먼저 읽고 그다음 `/history/{id}`를 읽도록 순서를 바로잡아(`ComfyClient.hasTrace`와 동일), 완료 직후 404가 나는 레이스를 없앤다.
  3. `@cs/comfy`(`client.ts`의 `kind === "cloud"`)와 `@cs/comfy-provider`(`run.ts`): Comfy Cloud의 `/job/{id}/status`가 모르는 작업에 404를 답할 때(연속 2회 확인) 15분 동안 GPU 슬롯을 잡고 재시도하지 않고 잃어버린 실행으로 즉시 실패 처리한다.
  4. `@cs/comfy-provider/src/run.ts`와 `@cs/comfy/src/client.ts`:
     - 미디어 입력 업로드 시 `Uint8Array.from(bytes)` 전체 바이트 복사를 없애고 버퍼 뷰(`new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)`) 또는 파일 기반 `Blob`을 넘긴다.
     - 내용 해시 기반 이름(`cs_<sha16>.<ext>`)으로 올리는 파일은 같은 바이트임이 보장되므로 `uploadImage`에 `overwrite` 옵션(기본 `false`, 해시 이름 업로드 시 `true`)을 두어 서버 `input/`에 `(1)`, `(2)` 사본이 쌓이지 않게 한다.
  5. `@cs/blender`: `blender.render` 연산을 `resumable: true`로 선언하고 작업 서버에 작업이 시작된 뒤 체크포인트(`jobId`, 시작 시각 — 비밀값과 서버 주소 제외)를 남겨, DSH 재시작 뒤에도 진행 중이던 Blender 렌더 결과를 회수하고 정리하게 한다.
- **완료 기준**: `pnpm check` 0 에러 통과, `cloud-fake.test.ts` 반복 실행(20회) 무실패, Comfy Cloud 404 즉시 실패 단위·조합 시험, Blender 재시작 이어받기 단위·조합 시험 통과.

#### 5-1 실행 자리별 동시성 스케줄러 분리
- **목적**: 여러 ComfyUI 서버(로컬 다중 GPU 서버, Comfy Cloud, Modal 등)를 등록했을 때 서로 다른 서버로 가는 샷 생성이 병렬로 실행되게 한다.
- **대상**: `@cs/project`(`scheduler.ts`, `operation-types.ts`, `runner.ts`, `index.ts`), `@cs/generation`.
- **구현 항목**:
  1. `OperationSpec`에 선택적 동적 자원 슬롯 함수 `resourceKey?(request, state): string`(예: `gen.run`이 해석한 실행 자리 `gpu:comfy/<target>`)을 더한다. 지정하지 않으면 기존처럼 `resource`(`none`·`cpu`·`gpu`) 단일 버킷을 쓴다.
  2. `@cs/project` 스케줄러가 `gpu` 동시성 한도를 **실행 자리 키별 동시성(`gpuPerTargetConcurrency`, 기본 1)**과 **전체 상한(`gpuTotalConcurrency`, 기본 4, 설정 가능)** 두 층으로 관리한다. 서버 하나에서는 지금처럼 1개씩 차례대로 돌고, 서버가 둘 이상이면 각 서버에서 동시에 1개씩 병렬 실행된다.
  3. 재시작 뒤 이어받는(`recover`) 실행도 자기 체크포인트/파라미터의 실행 자리 키를 그대로 점유한다.
- **완료 기준**: 스케줄러 단위 시험(같은 자리 직렬·다른 자리 병렬·전체 상한 대기·취소·재시작 이어받기) 및 가짜 서버 둘을 동시에 돌리는 조합 시험 통과.

#### 5-2 계보(`based_on`)와 변경 전파(`supersedes`·`stale`) 연결
- **목적**: `@cs/project`에 이미 들어 있는 계보·오래됨(`stale`) 엔진을 기능 컴포넌트에 실제로 연결해, 대본이나 캐릭터를 고치면 다시 찍어야 할 콘티와 샷이 자동으로 표시되게 한다.
- **대상**: `@cs/document`, `@cs/character`, `@cs/generation`, `@cs/workflow`.
- **구현 항목**:
  1. `@cs/document`: `doc.create`·`doc.update`에 참조 원본 문서를 가리키는 선택 파라미터 `from?: string[]`(문서 ID 목록)을 더한다. 실행 시 참조 문서들의 최신 기록을 입력/계보로 연결하고, `doc.update`·`doc.restore`는 직전 본문 기록을 `supersedes`로 선언한다(예: 대본 문서를 고치면 그 대본을 `from`으로 삼은 샷 리스트 문서가 `stale`로 표시됨).
  2. `@cs/character`: 프로필 수정(`char.update`)과 레퍼런스 변경(`char.add_references`, `char.remove_reference`, `char.set_reference`)이 해당 캐릭터의 직전 상태 기록을 `supersedes`하도록 연결한다.
  3. `@cs/generation`:
     - `gen.run`에 선택적 참조 인자(`characters?: string[]`, `source_docs?: string[]`, 또는 입력 역할 `reference`)와 재촬영 대상(`retake_of?: RecordId`)을 지원한다.
     - `retake_of`가 주어지면 `based_on`을 그 기록으로 채우고, 교체 재촬영(`replace: true`)이면 `supersedes`에도 넣어 같은 샷의 버전 사슬(`v1 → v2`)과 하위 산출물 `stale` 전파가 동작하게 한다.
  4. 프로젝트 상태 요약(`agentSummary`)과 `cs_gen_list`·`cs_doc_list`가 `stale` 여부를 에이전트에게 명확히 보여 준다.
- **완료 기준**: 문서 수정 → 하위 문서 `stale` → `cs_proj_stale_accept` 해제, 캐릭터 수정 → 참조한 생성 배치 `stale`, 재촬영 `based_on`/`supersedes` 사슬 단위 시험과 조합 시험 통과.

#### 5-3 장소(`@cs/location`)·화풍(`@cs/style`) 기능 컴포넌트
- **목적**: 캐릭터뿐 아니라 드라마 씬의 배경 공간(장소/세트)과 작품 전체 또는 씬별 시각 룩(화풍·조명·색감)을 일관되게 유지하는 레퍼런스 컴포넌트를 더한다.
- **대상**: 신규 패키지 `packages/location`(`@cs/location`), `packages/style`(`@cs/style`), `@cs/bundle`, `tests/integration/preset.test.ts`.
- **구현 항목**:
  1. `@cs/location`(컴포넌트 열쇠 `loc`): 이름, 한 줄 요약, 공간·시대/시간대·조명·소품·분위기·금지 사항(산문), 프롬프트 태그·네거티브 태그, 대표 이미지, 구도별 레퍼런스 이미지(기본 역할: 전경/와이드, 내부, 디테일, 시간대 변형).
  2. `@cs/style`(컴포넌트 열쇠 `style`): 이름, 한 줄 요약, 화풍·색채 팔레트·카메라/렌즈·질감/필름 그레인·조명 기조·금지 사항, 프롬프트 태그·네거티브 태그, 대표 이미지, 레퍼런스 이미지.
  3. 도메인 규칙(`@cs/character`와 동일): 에이전트의 생성·프로필 수정·레퍼런스 제거·삭제는 모두 `agent: "propose"`(부분 충돌 건너뛰기 `OperationSpec.proposed` 적용), 채택된 에셋으로 레퍼런스 추가는 `run`, 읽기는 `loc.list`·`loc.get` / `style.list`·`style.get`. 수정 시 `5-2`의 `supersedes` 규칙을 따른다.
  4. 채팅 참조(`cs:location/<id>`, `cs:style/<id>`), 내보내기(`locations/`, `styles/`), 다른 프로젝트에서 복사(`loc.copy`, `style.copy`), `gen.run` 계보 참조 연동.
- **완료 기준**: 두 패키지 단위 시험, 제안·승인·부분 덮어쓰기 방지·멘션·내보내기 조합 시험, `preset.test.ts` 도구 목록 갱신 통과.

#### 5-4 다회차 공용 라이브러리(`@cs/library`)와 프로젝트 동기화
- **목적**: 에피소드마다 새 프로젝트를 만들어도 드라마 시리즈의 캐릭터·장소·화풍·ComfyUI 워크플로를 한곳에 보관하고 가져오거나 최신본으로 동기화한다.
- **대상**: 신규 패키지 `packages/library`(`@cs/library`), `@cs/workflow`, `@cs/character`, `@cs/location`, `@cs/style`, `@cs/bundle`.
- **구현 항목**:
  1. `@cs/library`(`ctx.csLibrary`): `$DSH_HOME/storages/cs_library/`에 네 종류(`workflow`, `character`, `location`, `style`)의 공용 항목 메타데이터와 리비전(`rev`), 그리고 `$DSH_HOME/cs-library-blobs/<sha256>`에 참조 블롭(그래프 JSON, 레퍼런스 이미지)을 저장한다. 프로젝트 계층에 의존하지 않는다.
  2. 화면용 라우트(`/api/cs/library/…`, 로그인한 소유자 전용): 목록, 상세, 프로젝트 항목을 공용 라이브러리로 내보내기/갱신하기(`publish`), 공용 항목 이름 바꾸기·삭제. 에이전트가 공용 라이브러리를 직접 지우거나 덮어쓰는 도구는 두지 않는다(읽기 목록 조회는 선택).
  3. 각 주인 컴포넌트(`@cs/workflow`, `@cs/character`, `@cs/location`, `@cs/style`)가 `ctx.inject(["csLibrary"], …)`로 두 연산을 등록한다:
     - `<컴포넌트>.import_shared`(에이전트 호출 시 `propose`, 사용자는 바로 실행): 공용 항목의 블롭을 프로젝트 에셋 저장소로 복사하고 프로젝트 기록(`shared_id`, `shared_rev` 포함)으로 만든다. 프로젝트 폴더는 여전히 자기완결이다.
     - `<컴포넌트>.sync_shared`(`propose` / 사용자 실행): 프로젝트 항목의 `shared_rev`와 공용 라이브러리의 최신 `rev`를 비교해 갱신한다(프로젝트 히스토리의 새 단계로 남아 실행 취소 가능).
- **완료 기준**: 두 프로젝트(EP01 → 공용 등록 → EP02 가져오기 → EP01 수정 재등록 → EP02 동기화 및 실행 취소) 단위·조합 시험 통과.

---

### 계획 6 — 미디어 가공·음성(TTS)·외부 이미지 API·멀티트랙 타임라인 서버 계층

#### 6-0 영상 프레임 추출·구간 컷 및 오디오 가공 (`@cs/asset` 확장 + `@cs/audio-edit`)
- **목적**: 연속 샷(I2V) 제작에 필수인 프레임 에셋 추출과 영상·대사 오디오 재단 도구를 갖춘다.
- **대상**: `@cs/asset`, 신규 패키지 `packages/audio-edit`(`@cs/audio-edit`), `@cs/ffmpeg`, `THIRD_PARTY_NOTICES.md`.
- **구현 항목**:
  1. `@cs/asset`에 두 연산 추가(DreamVerse `@dv/asset-pool` 참조, `@cs/ffmpeg`만 사용, `deterministic: true`, `resource: "cpu"`):
     - `asset.grab_still`(도구 `cs_asset_grab_still`, `agent: "run"`): 입력 `video`(이 프로젝트의 영상 에셋), 파라미터 `at`(`"first"` | `"last"` | 초 단위 숫자, 기본 `"last"`). 마지막 프레임은 컨테이너 헤더 길이가 부정확한 경우까지 대비해 역탐색·디코드 폴백으로 정확한 PNG 스틸을 뽑아 에셋으로 들인다.
     - `asset.cut_segment`(도구 `cs_asset_cut_segment`, `agent: "run"`): 입력 `video`, 파라미터 `in_sec`·`out_sec`(`0 <= in_sec < out_sec`). 프레임 정확도를 위해 H.264(`yuv420p`)/AAC로 재인코딩해 새 MP4 에셋으로 들인다.
  2. `@cs/audio-edit` 신규 패키지(DreamVerse `@dv/audio-edit` 이식, 상태 조각 없음, `@cs/ffmpeg` 경유):
     - `audioedit.split`(도구 `cs_audioedit_split`, `agent: "run"`): 입력 `audio`, 파라미터 `pieces`(무음 구간 `silencedetect` 기준 긴 쉼부터 분할) 또는 `at`(초 목록). 16-bit PCM WAV 에셋들을 출력하고 구간 시각표를 보고에 싣는다.
     - `audioedit.speed`(도구 `cs_audioedit_speed`, `agent: "run"`, `deterministic: true`): 입력 `audio`, 파라미터 `speed`(`0.5`~`100`) 또는 목표 길이 `duration_sec`. `atempo` 체인으로 피치를 유지한 채 길이를 맞춘 WAV 에셋을 출력한다.
  3. 보안·울타리: 모든 미디어 입력은 현재 프로젝트 소속 에셋인지 확인하고, 에이전트가 넘긴 값은 숫자와 열거형뿐이며 `@cs/ffmpeg` 인자 조립 규칙을 엄격히 지킨다.
- **완료 기준**: 실제 `ffmpeg` 기반 프레임 추출(`first`/`last`/초)·구간 컷·무음 분할·목표 길이 배속 단위 시험과 조합 시험 통과.

#### 6-1 대사 음성(TTS) 카탈로그 확장 및 프로바이더 (`@cs/catalog` + `@cs/tts-provider` + `@cs/speech`)
- **목적**: ComfyUI 오디오 워크플로와 별개로, 가벼운 외부 TTS 서버가 있을 때도 화자별 대사를 즉시 오디오 에셋으로 합성할 수 있게 한다.
- **대상**: `@cs/catalog`, 신규 패키지 `packages/tts-provider`(`@cs/tts-provider`), `packages/speech`(`@cs/speech`), `@cs/character`, `@cs/bundle`.
- **구현 항목**:
  1. `@cs/catalog`에 선언 병합(또는 `@cs/speech`가 선언 병합)으로 `speech` 프리미티브를 더한다: 요청(`text`, `voice`, `speed?`, `format?`, 선택적 레퍼런스 오디오 에셋), 사실(`voices` 목록, 지원 형식), 결과 파일.
  2. `@cs/tts-provider`: 번들 설정 `CS_TTS_BASE_URL`과 `CS_TTS_MODEL`(필요 시 자격 증명 참조 `CS_TTS_KEY_REF`, 보이스 목록 `CS_TTS_VOICES`)이 주어진 때만 OpenAI 호환 `POST /v1/audio/speech` 엔드포인트를 카탈로그 `speech` 항목으로 등록한다. 리다이렉트 미추적, 비밀값 스크러빙, 출력 크기 상한을 적용한다.
  3. `@cs/speech` 기능 컴포넌트:
     - `speech.settings`(에이전트 바로 실행 허용 여부 `agent_run`, 기본은 `gen.settings`와 같이 프로젝트 설정으로 제어).
     - `speech.voices`(`cs_speech_voices`, 읽기): 등록된 `speech` 카탈로그 항목과 선택 가능한 보이스 목록 조회.
     - `speech.synthesize`(`cs_speech_synthesize`, `whileServing(["speech"])` 동안만 등록): 대사 텍스트, 보이스, 속도, 라벨(대사 화자·씬 표시)을 받아 오디오 에셋(검토 대기)을 생성한다.
  4. `@cs/character` 프로필에 선택 필드 `voice_hint`(선호 TTS 보이스 ID나 음성 특징·레퍼런스 오디오 에셋 메모)를 더해 작가·작업자가 일관된 목소리로 합성하게 한다.
- **완료 기준**: 가짜 TTS 서버를 붙인 단위·조합 시험(키 미노출, 미설정 시 도구 비노출, 합성 → 에셋 등록 → 받아쓰기/길이 확인) 통과.

#### 6-1b 외부 이미지 생성 API 카탈로그 확장 및 프로바이더 (`@cs/catalog` + `@cs/image-provider` + `@cs/image`)
- **목적**: ComfyUI 워크플로와 별개로, OpenAI 호환 이미지 API(`gpt-image-1` 등 `/v1/images/generations`·`/v1/images/edits`)가 설정된 때 채팅 에이전트와 화면에서 직접 프롬프트·참조 이미지로 정지 이미지를 생성·편집해 프로젝트 에셋으로 들일 수 있게 한다(`6-1` TTS와 같은 구조).
- **대상**: `@cs/catalog`, 신규 패키지 `packages/image-provider`(`@cs/image-provider`), `packages/image`(`@cs/image`), `@cs/bundle`.
- **구현 항목**:
  1. `@cs/catalog`에 선언 병합(또는 `@cs/image`가 선언 병합)으로 `image` 프리미티브를 더한다: 요청(`prompt`, 선택 `model`, `size`, `quality`, `background`, `outputFormat`, `count`, 참조·편집용 입력 이미지 에셋 목록 `images`와 선택 `mask` 에셋), 사실(모델 목록, 지원 크기·품질·형식, 이미지 편집 `/v1/images/edits` 지원 여부), 진행·출력 이벤트와 결과 파일(`RunOptions.dir`에 기록).
  2. `@cs/image-provider`(번들 행 `cs-image-provider`): 번들 설정 `CS_IMAGE_BASE_URL`과 `CS_IMAGE_MODEL`(필요 시 자격 증명 참조 `CS_IMAGE_KEY_REF`, 추가 모델 목록 `CS_IMAGE_MODELS`)이 주어진 때만 OpenAI 호환 엔드포인트를 카탈로그 `image` 항목으로 등록한다.
     - 입력 이미지가 없으면 `POST /v1/images/generations`(JSON), 입력 이미지가 있으면 `POST /v1/images/edits`(`multipart/form-data`, `RunOptions.assets`에서 `openAsBlob`/버퍼 뷰로 무복사 전송)를 호출한다.
     - `b64_json` 응답 디코딩과 서명 URL 응답 내려받기(다른 출처로 리다이렉트·직접 이동 시 인증 헤더 미전달, `MAX_OUTPUT_BYTES` 상한, 이미지 MIME 확인)를 모두 처리하고, 키는 매 호출 DSH 자격 증명 저장소에서 읽으며 오류·로그에서 비밀값을 스크러빙한다.
  3. `@cs/image` 기능 컴포넌트(컴포넌트 열쇠 `image`, 번들 행 `cs-image`):
     - 컴포넌트와 리듀서는 항상 등록해 설정이 꺼진 뒤에도 기존 기록을 읽을 수 있게 한다.
     - `image.settings`(`agent: "none"`, 에이전트 바로 실행 허용 여부 `agent_run`, 기본 `false` = 제안 모드).
     - `image.targets`(도구 `cs_image_targets`, 읽기, `whileServing(["image"])` 동안 등록): 등록된 `image` 카탈로그 항목과 모델·지원 옵션 조회.
     - `image.generate`(도구 `cs_image_generate`, 배경 연산, `resource: "gpu"`, `resourceKey`는 `gpu:<provider>/<target>`, `whileServing(["image"])` 동안 등록, `agent`는 `image.settings.agent_run`에 따라 `"run"` 또는 `"propose"`): 프롬프트·옵션·선택 참조/마스크 이미지(`inputs.images`, `inputs.mask`)와 `5-2` 계보 인자(`characters`, `source_docs`, `retake_of`, `replace`)를 받아 검토 대기(`pending`) 이미지 에셋을 생성한다.
- **완료 기준**: 가짜 OpenAI 호환 이미지 서버(`generations`·`edits`·`b64_json`·다른 출처 `url`·오류 스크러빙)를 붙인 단위·조합 시험(키 미노출, 미설정 시 도구 비노출, 제안 후 승인 및 `agent_run` 즉시 실행, 참조 이미지 편집 → 검토 대기 에셋 등록, 계보 `based_on`·`supersedes` 전파) 통과.

#### 6-2 멀티트랙 타임라인과 에피소드 내보내기 (`@cs/timeline`)
- **목적**: 샷 클립들과 대사·효과음·BGM·자막을 시간축 위에 배치·편집하고 완성된 드라마 에피소드 MP4로 렌더링한다.
- **대상**: 신규 패키지 `packages/timeline`(`@cs/timeline`), `@cs/api`(`summaries.ts`), `@cs/export`, `THIRD_PARTY_NOTICES.md`.
- **구현 항목**:
  1. DreamVerse `@dv/timeline`(커밋 `ec0ac62760`)을 기반으로 `@cs/timeline`(컴포넌트 열쇠 `timeline`)을 구현한다:
     - 타임라인 생성·교체·이름 변경·삭제(`timeline.create`, `timeline.update`, `timeline.rename`, `timeline.delete` — 에이전트의 `delete` 및 트랙/클립/사운드 제거 4종은 `propose`), 다중 비디오 트랙(`0`번이 최상단)과 다중 사운드 트랙(`track_order`, 이름, 음소거 `mute`, 볼륨 `volume_db` `-40~0`).
     - 비디오 클립(`cl1`, `cl2` …): 추가·이동·트림(`in_sec`, `out_sec`)·분할(`clip_split`)·교체(`clip_replace`)·제거. 아직 실행 중인 `gen.run` / `blender.render` 기록 출력을 가리키는 **플레이스홀더 클립(`pendingInputRoles: ["clip"]`)** 지원.
     - 사운드 클립(`sd1`, `sd2` …): 추가·이동·트림·분할·제거.
     - **드라마용 보강 ① 계보·`stale` 연동**: 클립·사운드가 가리키는 원본 기록이 `supersedes`로 대체되거나 `stale`이 되면 타임라인 요약과 화면에 해당 클립이 `stale`로 표시되게 한다.
     - **드라마용 보강 ② 자막 트랙(`subtitles`)**: `timeline.subtitle_set` / `timeline.subtitle_clear`(화자, 대사, `start_sec`, `end_sec` 목록)을 지원해 대본 대사와 타임라인 시간을 맞춘다.
  2. `timeline.export`(도구 `cs_timeline_export`, 배경 연산, `resource: "cpu"`, 에이전트 호출은 프로젝트 설정 또는 기본 실행):
     - 모든 플레이스홀더 클립이 준비됐는지 `precondition`에서 확인한다.
     - `@cs/ffmpeg`을 통해 트림 구간 재인코딩(H.264 `yuv420p`), 해상도·프레임레이트 정규화(코덱·크기 불일치 시 스케일+패딩 안전 결합), 트랙 볼륨·음소거가 반영된 48 kHz 스테레오 오디오 믹싱을 수행해 완성된 MP4 영상 에셋을 출력한다. 자막이 있으면 `.srt` 파일도 함께 내보내거나 선택적으로 번인한다.
  3. `@cs/api`의 프로젝트 요약 표지(`summaries.ts`)가 첫 타임라인의 첫 유효 클립 썸네일(없으면 기존 첫 이미지 출력)을 쓰도록 연결하고, `@cs/export` ZIP에 `timelines/<이름>.mp4`와 `<이름>.srt`를 내놓는다.
- **완료 기준**: 클립·사운드·트랙·오버랩 거절·플레이스홀더·자막 리듀서 단위 시험, 실제 `ffmpeg`으로 서로 다른 크기 영상 2개 + 대사 WAV + BGM WAV를 트림·볼륨 조절해 합친 MP4의 길이·스트림을 검증하는 단위·조합 시험 통과.

---

### 계획 7 — DreamVerse식 작업대 UI(캔버스·타임라인) 및 화면 동선 통합

#### 7-0 셸 내비게이션 통합·우측 에셋/기록 탭·홈 개편
- **목적**: 분절된 화면들을 하나의 작업 공간으로 묶는 내비게이션 뼈대(`openView`, URL 해시, 단축키, 우측 보조 탭, 홈 커버·폴더 열기)를 먼저 세운다.
- **대상**: `@cs/ui-shell`, `@cs/api`, `@cs/ui-gallery`, `@cs/ui-history`.
- **구현 항목**:
  1. `ctx.csShell` 서비스(`packages/ui-shell/src/client/service.ts`) 확장:
     - `openView(viewId: string, target?: Record<string, unknown>)`: 가운데 활성 화면 탭을 바꾸고 대상 화면에 일회성 포커스 요청(`request` + `take()`)을 전달한다.
     - `viewFields`와 `setViewFields(patch)`: 열린 프로젝트의 현재 탭과 주요 선택 값(예: 열린 타임라인 ID)을 URL 해시(`#project=<id>&view=<view>&session=<id>`)에 반영하고 브라우저 뒤로/앞으로 가기·새로고침에서 복원한다.
  2. 전역 실행 취소 단축키(`undo-keys.ts`): 입력 요소(`input`, `textarea`, `[contenteditable]`)와 열린 모달 밖에서 `Ctrl+Z`(`Cmd+Z`) → `undo`, `Ctrl+Shift+Z`(`Cmd+Shift+Z`) → `redo`를 연결한다.
  3. `Home.tsx` 개편:
     - `GET /api/cs/projects/summary`를 읽어 프로젝트 카드마다 표지 썸네일(`MediaThumb`)과 최근 수정 시각을 그린다.
     - 디스크에 이미 있는 프로젝트 폴더(`.comfy-studio/records.jsonl`이 든 백업 복원 폴더 등)를 경로로 등록해 여는 `POST /api/cs/projects/open` 라우트와 홈의 "기존 폴더 열기" 대화상자를 더한다.
  4. **우측 사이드바 겸용 탭**: `ctx.sidebarRightTabs`에 `채팅`(`cs-chat`)과 나란히 열 수 있는 **`에셋`(`cs-right-assets`)**과 **`기록`(`cs-right-history`)** 탭을 등록한다. 가운데에 캔버스·타임라인을 띄워 둔 채 우측 패널에서 에셋을 찾고 끌어다 놓거나 히스토리를 이동할 수 있다(`< 768px` 좁은 화면 규칙 그대로 유지).
- **완료 기준**: URL 해시 복원·뒤로가기, `Ctrl+Z`/`Ctrl+Shift+Z`, 홈 커버 썸네일·기존 폴더 열기, 우측 에셋·기록 탭 전환을 확인하는 단위·조합 시험 통과.

#### 7-1 화면 간 연결 동선과 채팅 `cs:` 참조 넣기
- **목적**: 채팅·갤러리·워크플로·생성·레퍼런스·기록 사이의 끊긴 동선을 모두 잇고 사용자가 `@[이름](cs:<종류>/<id>)` 참조를 클릭 한 번으로 쓸 수 있게 한다.
- **대상**: `@cs/ui-kit`, `@cs/ui-shell`, `@cs/ui-gallery`, `@cs/ui-workflow`, `@cs/ui-generation`, `@cs/ui-character`, `@cs/ui-document`, `@cs/ui-chat-cards`, `@cs/ui-history`.
- **구현 항목**:
  1. **채팅 인용 넣기(`citeInChat`)**: `ctx.csShell`에 `cite({ kind, id, label })` 동작을 더한다. 우측 채팅 탭을 펴고 입력창에 `@[<label>](cs:<kind>/<id>) ` 초안 삽입을 시도하되(DSH 공개 세션 초안 API가 지원하면 바로 삽입, 지원하지 않는 자리면 클립보드 복사 + 토스트 안내로 안전하게 폴백 — DSH 내부 비공개 필드에 기대지 않음), 갤러리·캐릭터·문서·워크플로·배치 상세마다 **"채팅에 인용"** 버튼을 둔다.
  2. **갤러리 → 다른 화면 보내기**: 갤러리 상세 칸에 **"워크플로 입력으로 사용"**(호환되는 미디어 필드가 있는 워크플로를 골라 `ui-workflow` 실행 폼에 에셋이 채워진 채 이동)과 **"레퍼런스로 추가"**(캐릭터·장소·화풍 선택 대화상자) 버튼을 더한다.
  3. **채팅 카드 & 기록 화면 → 대상 화면 점프**:
     - `@cs/ui-chat-cards`의 결과·제안 카드에서 생성 배치는 `ui-generation` 해당 배치로, 에셋 썸네일은 `ui-gallery` 상세로, 캐릭터/문서는 해당 상세로 `csShell.openView` 이동 링크를 단다.
     - `@cs/ui-history`의 행을 누르거나 메뉴에서 "화면에서 열기"를 고르면 그 기록이 속한 화면·항목으로 이동한다.
- **완료 기준**: 카드 클릭 → 배치/갤러리 상세 이동, 갤러리 → 워크플로 입력 전달, "채팅에 인용" → 에이전트 `cs-mentions` 확장까지 이어지는 조합 시험 통과.

#### 7-2 캔버스 데이터 계층과 화면 (`@cs/canvas` + `@cs/ui-canvas`)
- **목적**: 대본·콘티 문서, 캐릭터·장소·화풍 레퍼런스, 샷 생성 버전(`v1..vn`), 타임라인이 에셋·계보 흐름선으로 이어지는 DreamVerse식 시각 작업대를 도입한다.
- **대상**: 신규 패키지 `packages/canvas`(`@cs/canvas`), `packages/ui-canvas`(`@cs/ui-canvas`), `@cs/bundle`, `THIRD_PARTY_NOTICES.md`.
- **구현 항목**:
  1. `@cs/canvas`(호스트 기능 컴포넌트, DreamVerse `@dv/canvas` 참조):
     - 등록된 생산자 기록(문서, 캐릭터·장소·화풍, 에셋 배치, `gen.run`·`image.generate`·`blender.render`·`speech.synthesize` — `based_on`으로 이어진 재촬영은 같은 노드의 새 버전으로 묶임 —, 타임라인)으로부터 노드 목록과 자동 초기 배치를 계산하는 `canvas` 리듀서.
     - 연산: `canvas.node_position`(이동·크기 조절), `canvas.node_rename`(이름 지정), `canvas.node_remove`(캔버스에서만 빼기 — 원본 에셋·데이터는 유지, 확인 창 뒤 실행, 에이전트 호출은 `propose`), `canvas.place`(`cs_canvas_place`, 프로젝트의 에셋·문서·레퍼런스·타임라인을 캔버스 노드로 올리기).
  2. `@cs/ui-canvas`(호스트 + 브라우저 절반, DreamVerse `@dv/ui-canvas` 참조):
     - 호스트 절반: 프로젝트별 뷰포트(`x`, `y`, `zoom`)를 히스토리 밖 파일(`.comfy-studio/canvas-layout.json`)로 읽고 쓰는 `/api/cs/canvas/layout` 라우트와, 열린 캔버스의 카드 배치를 에이전트가 읽는 읽기 도구 `cs_canvas_read`.
     - 브라우저 절반(`cs.center.view` 등록, `order: 5`, 이름 "캔버스"): 팬·줌 표면, 노드 종류별 카드 렌더링, 입력·계보 간선(선택 노드 연결 강조), 버전 스태킹 표시(`v2`, `v3`), `stale` 경고 테두리와 "그대로 쓰기", 더블클릭 플로팅 에디터(버전 스트립·같은 설정 재실행·채팅에 인용), 파일·우측 에셋 탭 드래그 앤 드롭 배치, 모바일·터치 패닝 대응.
- **완료 기준**: `@cs/canvas` 리듀서·연산 단위 시험, 실제 브라우저에서 노드 표시·드래그 이동(`canvas.node_position`)·버전 묶임·플로팅 에디터·`cs_canvas_read`·라이트/다크 콘솔 오류 0건 조합 시험 통과.

#### 7-3 멀티트랙 타임라인 에디터 화면 (`@cs/ui-timeline`)
- **목적**: `6-2`의 `@cs/timeline`을 시각적으로 편집·재생·내보내기하는 가운데 주 작업대를 만든다.
- **대상**: 신규 패키지 `packages/ui-timeline`(`@cs/ui-timeline`), `@cs/ui-gallery`("타임라인에 넣기" 연동), `@cs/ui-canvas`(타임라인 노드 연동), `@cs/bundle`, `THIRD_PARTY_NOTICES.md`.
- **구현 항목**:
  1. DreamVerse `@dv/ui-timeline`(커밋 `ec0ac62760`)의 동작을 우리 `ctx.csShell`·`@cs/ui-kit`·CSS Modules·한국어 `strings.ts` 규칙으로 구현한다(`cs.center.view` 등록, `order: 10`, 이름 "타임라인").
  2. 상단 동기화 프리뷰 플레이어: 최상단 활성 비디오 트랙 클립과 음소거되지 않은 사운드 트랙들의 `<video>`/`<audio>` 동시 재생, 트랙 볼륨 반영, 재생 속도(`0.5×`·`1×`·`1.5×`·`2×`), `Space`·`J`/`L`·화살표 단축키, 자막 오버레이 미리보기, 전체화면.
  3. 하단 트랙 에디터:
     - 타임라인 탭 추가·이름 변경·삭제, 비디오 트랙·사운드 트랙 추가/순서 변경/삭제/음소거/`-40~0 dB` 볼륨 슬라이더.
     - 비디오 클립 필름스트립 프레임 타일, 렌더링 중 플레이스홀더 블록, `stale` 배지, 드래그 이동(인접 클립·재생 헤드 스냅), 양끝 트림 핸들, 재생 헤드 기준 분할(`timeline.clip_split`), 우측 에셋 탭에서 비디오/오디오 드래그 앤 드롭 배치.
     - 사운드 블록 Web Audio 파형 표시(실패 시 재시도·폴백), 자막 줄 추가·편집.
  4. 툴바 **"내보내기"** 버튼: 플레이스홀더 클립이 남아 있으면 안내 문구와 함께 비활성화하고, 준비되면 `timeline.export`를 실행해 진행 상태와 완료된 에피소드 MP4 열기/다운로드 링크를 보여 준다.
- **완료 기준**: 순수 배치·스냅·트랙 계산 단위 시험, 실제 브라우저에서 클립 추가·이동·트림·분할·사운드 추가·볼륨 변경·내보내기 실행까지 확인하는 조합 시험 통과.

#### 7-4 레퍼런스(캐릭터·장소·화풍)·공용 라이브러리·음성/외부 이미지·계열 지정 화면
- **목적**: `5-3`, `5-4`, `6-1`, `6-1b`에서 만든 서버 기능들을 깔끔한 화면으로 노출하고 모델 계열 수동 지정을 마감한다.
- **대상**: `@cs/ui-character`(레퍼런스 통합 화면으로 확장 또는 `@cs/ui-location`·`@cs/ui-style`), `@cs/ui-workflow`, `@cs/ui-settings`, 신규 또는 통합 `@cs/ui-speech`·`@cs/ui-image`, `@cs/ui-manage`.
- **구현 항목**:
  1. 상단 뷰 탭이 지나치게 늘어나지 않도록 기존 "캐릭터" 탭을 **"레퍼런스"**(부탭: `캐릭터 | 장소 | 화풍`)로 확장해 세 종류의 프로필·역할별 레퍼런스 이미지·제안 표시·프로젝트 간 복사를 한 화면 패턴으로 제공한다.
  2. 레퍼런스 화면과 워크플로 화면에 **"공용 라이브러리"** 대화상자/패널(공용 라이브러리에서 프로젝트로 가져오기, 프로젝트 항목을 공용 라이브러리에 등록·갱신, 공용 리비전 동기화)을 붙인다.
  3. 대사 음성(`@cs/speech`)이 켜진 구성일 때 대사 합성·보이스 선택·미리듣기 화면(또는 생성 화면 내 음성 합성 절)을 제공하고, 외부 이미지 생성(`@cs/image`)이 켜진 구성일 때 프롬프트·모델/크기/품질·참조/마스크 이미지 실행 폼(또는 생성 화면 내 외부 이미지 절)과 `@cs/ui-manage`의 `agent_run` 설정 스위치를 함께 제공한다.
  4. 설정 화면("ComfyUI 서버" → 모델 목록)과 워크플로 준비 점검에서 미확인·충돌 모델 파일의 계열을 사용자가 직접 지정해 두는 저장소(`$DSH_HOME` 저장소 도메인)와 선택 드롭다운을 연결한다(`4-4` 후속 마감).
- **완료 기준**: 장소·화풍 CRUD, 공용 라이브러리 등록·가져오기·동기화, 음성 합성 폼, 외부 이미지 생성 폼·설정 스위치, 모델 계열 수동 지정 반영 조합 시험 통과.

---

### 계획 8 — AI 드라마 멀티 에이전트 연출 팀과 제작 워크플로

#### 8-0 구조화 검수 판정 컴포넌트(`@cs/review`)와 검수 카드
- **목적**: 검수 에이전트가 결과물을 대본·샷 리스트·레퍼런스와 대조한 뒤, 문제의 원인 단계(`story` / `direction` / `production`)를 구조화된 기록으로 남겨 디렉터가 정확한 담당 역할에게 재작업을 맡기게 한다.
- **대상**: 신규 패키지 `packages/review`(`@cs/review`), `@cs/ui-chat-cards`, `@cs/bundle`.
- **구현 항목**:
  1. `@cs/review`(컴포넌트 열쇠 `review`, 기존 `comfy-studio`의 `submit_review`·`review-verdict` 참조):
     - `review.submit`(도구 `cs_review_submit`, `agent: "run"`, 히스토리 밖 또는 단계 기록): `summary?`와 대상별 항목 `items` (`target`: 기록·에셋·클립·문서 참조, `verdict`: `"pass" | "fail" | "needs_human"`, `note?`, `issues`: `[{ severity, category, detail, fix?, root_stage: "story" | "direction" | "production" }]` — `fail`일 때 `issues` 1개 이상 필수).
     - `review.resolve`(사용자 또는 재작업 반영 시 해결 표시) 및 `review.list` 읽기 연산.
     - 리듀서의 `agentSummary`가 아직 해결되지 않은 반려 항목을 원인 단계별로 요약(`open_review_issues`)해 디렉터와 에이전트에게 알린다.
  2. `@cs/ui-chat-cards`에 `cs_review_submit` 전용 결과 카드(전체 판정 배지, 대상별 통과/반려/사람 확인, 원인 단계 태그, 클릭 시 대상 이동)를 추가한다.
- **완료 기준**: `@cs/review` 스키마·리듀서 단위 시험, 가짜 LLM이 `cs_review_submit`을 호출했을 때 채팅에 검수 카드가 그려지고 프로젝트 요약에 미해결 단계가 실리는 조합 시험 통과.

#### 8-1 5역할 드라마 에이전트 프리셋과 서브에이전트 위임 개방
- **목적**: DSH 위에 5역할 드라마 제작 팀을 구성하고 역할마다 적합한 LLM 모델을 골라 위임할 수 있게 한다.
- **대상**: `@cs/bundle`(`cordis.patch.yml`), `@cs/project`(`agent-tools.ts`), `@cs/ui-shell`, `tests/integration/preset.test.ts`.
- **구현 항목**:
  1. **위임 폴더(`cwd`) 울타리**: 위임된 서브에이전트가 부모 세션과 다른 프로젝트 폴더에서 우리 도구(`cs_*`)를 부르면 `@cs/project`가 거절하도록 가드를 먼저 세운다.
  2. **서브에이전트 설정 개방**: 디렉터 프리셋의 `tool-subagent`에 `modelSelection: true`, `modelDiscovery: true`를 켜서 사용자가 설정한 프로바이더·모델 중 역할에 맞는 모델(예: 기획·검수용 추론 모델, 반복 작업용 경량 모델)로 위임할 수 있게 한다.
  3. **우리 에이전트 프리셋 묶음**(`packages/bundle/cordis.patch.yml` — 전부 `bash`·`write`·`edit`·`read` 셸·파일 도구 없음):
     - `comfy-studio` (기존 단독 작업용 범용 프리셋 — 하위 호환 유지)
     - `cs-director` (**디렉터**, 새 드라마 채팅의 기본 선택 가능): 이야기(작가) → 사용자 확인 → 연출(연출자) → 사용자 확인 → 제작(작업자) → 검수(검수자) → 원인 단계별 재작업(같은 역할 최대 2회 재시도 후 사용자에게 보고) 지휘. 작업자의 변명·추론을 검수자에게 넘기지 않고 대본·샷 리스트·결과물만 넘기는 원칙 포함.
     - `cs-writer` (**작가**, `story` 단계 담당): 시놉시스, 캐릭터·장소 설정 제안, 회차별 대본(행동 지문, 음성 합성 길이로 끊은 화자 대사, 예상 분량) 문서 작성.
     - `cs-planner` (**연출자**, `direction` 단계 담당): 화풍 설정, 씬·샷 리스트(구도·카메라 무브·길이·연속성 구분 `independent | cut | continue_previous`·워크플로/모델·레퍼런스 배정) 작성.
     - `cs-producer` (**제작 작업자**, `production` 단계 담당): ComfyUI 워크플로 패치·실행, `grab_still` 연속 샷 체이닝, 외부 이미지 API 생성(`cs_image_generate`), Blender 렌더, 대사 TTS·오디오 분할/배속, 타임라인 배치·내보내기 수행.
     - `cs-reviewer` (**검수자**, `review` 담당): `cs_media_inspect`·`cs_media_view`·`cs_media_transcribe`로 프레임·음량·무음·경계면·대사를 대조하고 `cs_review_submit`으로 원인 단계별 판정 기록.
  4. **역할별 도구 가드**: 프로젝트 계층의 연산 실행기(또는 `prepareToolCall`)가 세션의 에이전트 프리셋에 맞지 않는 쓰기 호출(예: 작가·연출자·검수자가 `gen.run`·`image.generate`·`blender.render`·`speech.synthesize`를 직접 부르는 것, 하위 제작 단계가 상위 `story`·`direction` 미해결 반려가 남았는데 강행하는 것)을 명확한 안내 문장으로 거절한다.
  5. `@cs/ui-shell`: 내비게이터의 "새 채팅" 메뉴와 프로젝트 틀에서 우리 프리셋 목록(`디렉터`, `스튜디오 범용`, 개별 역할)을 골라 세션을 열 수 있게 하고, `followAgentPreset`은 "우리 프리셋 집합(`CS_AGENT_PRESETS`)" 안에 있으면 되돌리지 않고 외부 프리셋(`standard` 등)일 때만 되돌리게 고친다.
- **완료 기준**: 프리셋별 도구 목록·페르소나·위임 `cwd` 차단·역할 가드·검수 미해결 라우팅 가드를 검증하는 단위 시험 및 가짜 LLM 멀티턴 위임 조합 시험 통과.

#### 8-2 프리셋 맥락 안내 확장과 드라마 기본 레시피 복원
- **목적**: 반복되는 캐릭터 시트·배경·연속 샷 노하우를 기본 레시피로 제공하고 워크플로/모델 계열에 맞는 프리셋을 에이전트가 바로 찾게 한다.
- **대상**: `@cs/preset`, `@cs/ui-preset`.
- **구현 항목**:
  1. `@cs/preset` 항목에 선택적 맥락 태그(`families?: string[]`, `roles?: string[]`, `kinds?: ("character" | "location" | "style" | "shot" | "audio")[]`)를 더하고, DSH 스킬로 등록할 때 `whenToUse`/설명에 해당 맥락을 구조화해 적는다.
  2. "기본 템플릿 추가"(`POST /api/cs/preset/templates` 및 프리셋 화면 버튼)에 기존 "사용자 메모"·"작업 메모"(자동 개선 꺼짐 유지) 외에 드라마 제작 기본 레시피 셋을 더한다(이미 같은 이름이 있으면 건너뜀):
     - **캐릭터 시트 레시피**: 클로즈업·버스트·전신·시트·의상·표정 레퍼런스를 일관된 시드·프롬프트로 뽑아 모으는 순서.
     - **장소·세트 일관성 레시피**: 와이드 설정 샷과 방향별 배경 레퍼런스를 먼저 고정하는 순서.
     - **연속 샷(I2V) 연출 레시피**: 앞 샷 끝 프레임 추출(`cs_asset_grab_still`)과 모션·조명 연속성 문구 작성 요령.
- **완료 기준**: 템플릿 생성 멱등성·맥락 표시·화면 편집 단위 및 조합 시험 통과.

#### 8-3 AI 드라마 통합 작업 절차(`@cs/procedures`)와 종단 간 검증
- **목적**: 네 계층의 맨 위인 작업 절차 스킬을 AI 드라마 제작 전체 흐름으로 완성하고 **두 번째 목표(AI 드라마 한 줄기)**를 종단 간 조합 시험으로 세운다.
- **대상**: `@cs/procedures`(`packages/procedures/skills/*.md`), `tests/integration/procedures.test.ts`, 신규 `tests/integration/drama-goal.test.ts`.
- **구현 항목**:
  1. DreamVerse의 `story-directing`·`video-directing`·`timeline-editing`과 우리 도메인 규칙(제안 후 승인, 5역할 협업, Comfy 그래프 패치)을 결합한 절차 스킬 작성·갱신:
     - `cs-drama-directing.md`: 시놉시스(`doc.create`) → 회차 대본(`from` 연결) → 샷 리스트·시네마틱 프로필 작성 후 **사용자 확인 대기** → 캐릭터·장소·화풍 레퍼런스 준비 → 샷 순서대로 생성(ComfyUI 또는 선택적 외부 이미지 API `cs_image_generate`)·연속성 연결 → 대사 음성(`cs_speech_synthesize` 또는 오디오 워크플로) 및 `cs_audioedit_*` 맞춤 → 검수(`cs_review_submit`) → 타임라인 조립(`cs_timeline_create`, `cs_timeline_sound_add`, `cs_timeline_subtitle_set`) → 최종 내보내기(`cs_timeline_export`).
     - `cs-shot-continuity.md`: 연속 연결(`continue_previous`) 샷을 찍기 전 앞 샷의 마지막 구간(`at: "last"`, 종료 0.5초·1.0초 전) 스틸 추출·확인(`cs_asset_grab_still` → `cs_media_view`), 미완료 동작·조명·소품 상태 기록, 새 샷 완료 후 앞뒤 경계 스틸 비교(`pass | minor_issue | fail`) 절차.
     - `cs-timeline-editing.md`: 트림·분할·교체·재촬영(`based_on` + `supersedes`)·배경음 볼륨 감쇠(`-18~-12 dB`)·`stale` 클립 재작업 합의·MP4 내보내기 매핑 표.
     - 기존 절차(`cs-characters.md`, `cs-generate.md`, `cs-documents.md`, `cs-check-media.md`)도 새로 생긴 장소·화풍·공용 라이브러리·선택적 외부 이미지 도구(`cs_image_generate`, `cs_image_targets`)·계보(`from`, `based_on`)·검수 도구에 맞춰 갱신한다.
  2. `tests/integration/procedures.test.ts`: 모든 절차 스킬이 가리키는 `cs_*` 도구가 실제 등록된 도구 목록에 있는지 전수 검증한다.
  3. **`tests/integration/drama-goal.test.ts`**: 위 "5. 두 번째 목표 — AI 드라마 한 줄기" 전 과정을 가짜 LLM + 가짜 ComfyUI + 가짜 TTS + 실제 `ffmpeg` + 헤드리스 브라우저(캔버스·타임라인·검수 카드·완성 MP4 에셋 확인)로 끝까지 돌려 검증한다.
- **완료 기준**: `pnpm check` 및 `pnpm test:integration` 전체(`drama-goal.test.ts` 포함) 콘솔·페이지 오류 0건 통과.
