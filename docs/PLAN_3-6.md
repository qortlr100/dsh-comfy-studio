# 3-6 그 밖의 화면 — 단계 계획

갤러리(3-2)와 채팅 카드(3-4) 다음의 화면들이다: 캐릭터, 프로젝트 문서, 프리셋, 기록(히스토리) 탭, 프로젝트 관리(생성·렌더 설정, 내보내기·백업·복제), 그리고 내비게이터의 진행·안 읽음 표시와 대화 검색.

- 브랜치 `3-6`.
- 읽을 문서: `docs/ARCHITECTURE.md` "화면 구조"·"화면이 프로젝트를 읽고 바꾸는 길"·"갤러리"와 기능 컴포넌트마다의 절("캐릭터", "프로젝트 문서", "프리셋", "내보내기와 백업", "스토리지", "생성"), `docs/DESIGN.md`, `docs/CONVENTIONS.md` "브라우저 절반", `docs/DSH.md` "슬롯"·"브라우저 쪽 서비스".

## 만들 것

| 무엇 | 패키지 | 틀의 탭(id, 순서) | 읽는 것 | 바꾸는 것 |
| --- | --- | --- | --- | --- |
| 캐릭터 | `@cs/ui-character` | `cs-character`, 30, "캐릭터" | `components.char`, `assets` | `char.*` 연산(사용자로 바로 실행) |
| 프로젝트 문서 | `@cs/ui-document` | `cs-document`, 40, "문서" | `components.doc`, 글은 `GET /api/cs/asset?id=` | `doc.*` 연산 |
| 프리셋 | `@cs/ui-preset` | `cs-preset`, 50, "프리셋" | 프리셋 라우트(`/api/cs/preset…`) | 같은 라우트. 채팅의 프리셋 제안 카드도 이 패키지가 그린다 |
| 기록 | `@cs/ui-history` | `cs-history`, 80, "기록" | `POST /api/cs/history`, `components.proj` | `undo(to)`, 오래된 결과 받아들이기(`stale/accept`), 멈추기, 제안 결정 |
| 관리 | `@cs/ui-manage` | `cs-manage`, 90, "관리" | `components.gen`·`blender`, `GET /api/cs/storage` | `gen.settings`·`blender.settings`, 내보내기·백업 내려받기, 복제 시작 |
| 내비게이터 | `@cs/ui-shell` | — | dsh의 `useSessionStatus`, `ctx.sessions.search` | 세션 이름 바꾸기, 보관 |

갤러리는 10이고 3-3의 워크플로·생성은 20대에 들어온다.

### 셸 서비스에 더하는 것 (지휘 세션이 먼저 쓴다)

- `ViewApi.text(path, query)`: 글을 그대로 받는다(문서의 본문).
- `ViewApi.acceptStale(record)`: `POST /api/cs/stale/accept`.
- 거절 본문의 두 모양을 다 읽는다: `/api/cs`의 `{error, code}`와 프리셋 라우트의 `{code, message}`.
- 프로젝트 틀의 탭 줄: 탭이 일곱이 넘으므로 좁은 가운데에서 가로로 스크롤한다.

## 화면별

### 캐릭터 — `@cs/ui-character`
- 왼쪽에 캐릭터 목록(대표 이미지, 이름, 한 줄 소개. 검색), 오른쪽에 고른 캐릭터.
- 프로필: 이름, 한 줄 소개, 외형·성격·배경·말투·금지 사항·메모(`TextArea`), 프롬프트·네거티브 태그(`TagInput`). 칸마다 바꾸고 **저장**을 누르면 바뀐 칸만 `char.update`의 `changes`로 보낸다(화면에서는 바로 실행된다).
- 대표 이미지: 라이브러리에서 고르기(에셋 고르는 창) 또는 지우기.
- 레퍼런스: 역할별 묶음(`components.char.roles`의 순서). 추가(에셋 고르는 창 + 역할, `char.add_references`), 빼기(`char.remove_reference`), 역할·메모 바꾸기(`char.set_reference`), 역할 목록 고치기(`char.set_roles`).
- 만들기(`char.create`), 삭제(`char.delete`, 확인 창), 다른 프로젝트에서 복사(`char.copy`: 프로젝트를 고르고 그 프로젝트의 상태에서 캐릭터를 고른다).
- 에이전트의 프로필 제안은 채팅 카드(3-4)에서 승인한다. 이 화면은 대기 중인 제안이 있는 캐릭터에 표시만 한다.

### 프로젝트 문서 — `@cs/ui-document`
- 왼쪽에 문서 목록(종류, 이름, 글자 수, 고친 때. 검색), 오른쪽에 고른 문서.
- 글 문서: 본문을 `TextArea`로 고치고 저장(`doc.update`의 `content`). 고치지 않은 본문과 다를 때만 저장 버튼이 켜진다. 다른 곳(에이전트)이 그 사이 고쳤으면 저장하기 전에 알린다(고친 때가 달라졌다).
- 링크: 주소와 제목. 새 창으로 열기.
- 버전: 최신부터의 목록(누가, 언제, 글자 수). 고르면 그 버전의 글을 보여 주고 "이 버전으로 되돌리기"(`doc.restore`).
- 만들기(`doc.create`), 링크 추가(`doc.add_link`), 파일 가져오기(올린 뒤 `doc.import`), 이름 바꾸기, 삭제(`doc.delete`, 확인 창).
- Markdown은 고칠 때 원문 그대로 보인다. 읽기용 그리기는 dsh의 Markdown 부품이 값으로 가져올 수 있는 것일 때만 쓴다(공유 모듈 표를 보고 정한다. 아니면 원문만).

### 프리셋 — `@cs/ui-preset`
- 프리셋은 프로젝트의 것이 아니라 전역이다. 탭의 머리에 "모든 프로젝트에 적용된다"고 적는다.
- 목록(이름, 설명, 켜짐, 늘 싣기, 자동 개선), 만들기, 고치기(이름·설명·본문·세 스위치), 삭제(확인 창), 기본 메모 프리셋 넣기(`/api/cs/preset/templates`).
- 버전 목록과 되돌리기(`/api/cs/preset/versions`, `/restore`).
- 제안: 대기 중인 제안의 목록(무엇을 어떻게 바꾸려는지: `edits`의 앞뒤, 또는 새 본문), 승인·거절(`/api/cs/preset/proposal/decide`). 결정된 제안의 기록.
- 채팅 안의 카드: `cs_preset_create`·`cs_preset_update` 도구의 결과를 카드로 그리고 제안이면 승인·거절을 받는다(3-4의 카드와 같은 모양. 프리셋 제안은 프로젝트의 기록이 아니라서 상태를 프리셋 라우트에서 읽는다).
- 프리셋 라우트는 이벤트 스트림에 실리지 않는다: 화면이 열릴 때, 쓴 뒤, 그리고 채팅의 턴이 끝날 때 다시 읽는다.

### 기록 — `@cs/ui-history`
- 최신부터의 기록 목록(`POST /api/cs/history`, 50개씩 더 불러오기): 연산의 이름표, 이유(`intent`), 누가(사용자·에이전트·시스템), 언제, 상태, 만든 에셋의 썸네일. 지금 위치는 표시하고, 지금 위치 뒤의 것(`place: after`)은 흐리게.
- 기록을 골라 "여기로 되돌리기"(`undo`의 `to`). 뒤쪽 기록으로도 간다(다시 실행).
- 오래된 결과(`components.proj.stale`)에는 표시와 "그대로 쓰기"(`stale/accept`).
- 끝나지 않은 기록에는 멈추기.
- 필터: 누가, 상태.
- 상태가 바뀌면(피드의 `revision`) 첫 쪽을 다시 읽는다.

### 관리 — `@cs/ui-manage`
- 에이전트 설정: "에이전트가 묻지 않고 생성한다"(`gen.settings`), "에이전트가 묻지 않고 렌더한다"(`blender.settings`. 조각이 있을 때만).
- 내보내기: 사람이 읽는 ZIP(`GET /api/cs/export`), 백업 ZIP(`GET /api/cs/backup`) — 내려받기 링크.
- 스토리지: 설정됐는지와 대상, 연결 확인(`/storage/check`), 복제 시작(`/storage/mirror`)과 진행(도는 동안 2초마다 `GET /api/cs/storage`).

### 내비게이터 — `@cs/ui-shell`
- 세션 행에 dsh와 같은 순서의 상태 점: 승인·질문 대기 → 실행 중 → 안 읽음(끝남) → 없음. dsh가 슬롯에 주는 `useSessionStatus`를 쓴다(안 읽음은 dsh가 브라우저 메모리에만 들고 있어 새로고침하면 사라진다).
- 프로젝트 행에는 그 프로젝트의 세션 가운데 가장 급한 상태 하나.
- 대화 검색 입력: 제목은 바로(브라우저에서), 내용은 `ctx.sessions.search`로(250ms 뒤). 결과를 누르면 그 세션을 연다. 검색 서비스가 없으면(던지면) 제목 검색만 한다.
- 세션 행의 메뉴: 이름 바꾸기, 보관.

## 고른 것 (Claude가 고른 기본값)

| 고른 것 | 이유 | 뒤집으면 |
| --- | --- | --- |
| 화면 하나에 패키지 하나, 전부 프로젝트 틀의 탭 | `docs/CONVENTIONS.md`. 틀이 화면의 자리다 | — |
| 프리셋은 전역이지만 화면은 프로젝트 틀의 탭에 둔다 | 다른 화면과 같은 자리에서 찾게 하고, 채팅 옆에서 제안을 본다. dsh 설정 화면에 두면 3-5와 같은 슬롯을 먼저 써야 한다 | dsh 설정 화면의 구역(`settings.section`) |
| 예약 화면은 만들지 않는다 | 예약의 규칙·상태·다음 실행은 우리 상태 조각에 없고(읽기 연산은 화면에서 못 부른다), dsh 자체의 "Automation tasks" 패널이 보여 준다 | `@cs/schedule`에 화면용 라우트를 더한다 |
| 화면에서의 캐릭터 프로필 쓰기와 삭제는 바로 실행한다 | 제안은 에이전트의 호출에만 걸린다. 실행 취소로 되돌린다 | — |
| 문서 본문은 통째로 저장한다(`content`) | 부분 수정(`edits`)은 에이전트의 것이다. 화면은 사람이 본 글을 그대로 저장한다 | — |
| 입력창 `@` 메뉴에 우리 항목을 넣는 일은 이 단계에서 하지 않는다 | 로드맵의 3-6 범위 밖이다. dsh에 길은 있다(`inputTriggers.registerSource`, 소스 확인) | 후속 |

## 분담

| 묶음 | 등급 | 쓰는 파일 |
| --- | --- | --- |
| 지휘 | 최상위 | 셸 서비스에 더하는 것, 다섯 패키지의 골격과 번들 행, 에셋 고르는 창(`@cs/ui-kit`이 아니라 셸 서비스가 모르는 것이라 화면 패키지가 같이 쓰는 방법을 정한다), 문서, 통합 |
| C 캐릭터 | 표준 | `packages/ui-character/**`, `tests/integration/character-view.test.ts` |
| D 문서 | 표준 | `packages/ui-document/**`, `tests/integration/document-view.test.ts` |
| P 프리셋 | 상위 | `packages/ui-preset/**`, `tests/integration/preset-view.test.ts` |
| H 기록과 관리 | 표준 | `packages/ui-history/**`, `packages/ui-manage/**`, 그 조합 시험 |
| N 내비게이터 | 상위 | `packages/ui-shell/src/client/`의 내비게이터, `tests/integration/navigator.test.ts` |

동시에 넷까지: C·D·P·H를 먼저, N은 자리가 나면.

## 완료 기준

- `pnpm check`, `pnpm test:integration` 통과. 화면마다 조합 시험 하나가 실제 dsh에서 만들기 → 고치기 → 이벤트로 반영 → 지우기(또는 되돌리기)를 본다. 내비게이터는 가짜 LLM으로 턴을 돌려 실행 중 점과 끝난 뒤의 안 읽음 점을 본다.
