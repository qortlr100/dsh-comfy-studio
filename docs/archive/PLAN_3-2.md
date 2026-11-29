# 3-2 첫 화면: 갤러리 — 단계 계획

프로젝트 틀에 꽂히는 첫 화면이다. 화면용 API에서 에셋 라이브러리를 읽어 그리고, 이벤트가 오면 다시 읽고, 사용자가 화면에서 검토·정리·올리기를 한다. 이 단계에서 **화면들이 같이 쓰는 데이터 길**(셸의 브라우저 쪽 서비스)도 만든다.

- 브랜치 `3-2`.
- 읽을 문서: `docs/ARCHITECTURE.md` "화면용 API"·"에셋"·"생성"·"화면 구조", `docs/DESIGN.md`, `docs/DSH.md` "슬롯"·"브라우저 쪽 서비스", `docs/CONVENTIONS.md` "브라우저 절반".

## 만들 것

| 무엇 | 자리 | 설명 |
| --- | --- | --- |
| 셸의 브라우저 쪽 서비스 `ctx.csShell` | `packages/ui-shell/src/client/` | 열린 프로젝트의 상태(화면용 API의 `WireState`)를 한 벌 들고 이벤트 스트림에 맞춰 다시 읽는다. 화면용 API 클라이언트, 카탈로그, 실패 알림, 채팅 열기를 같이 준다. 타입은 `@cs/ui-shell/service` |
| 프로젝트 틀의 실행 취소·다시 실행 | `packages/ui-shell/src/client/ProjectFrame.tsx` | 위쪽 줄의 버튼 둘. `POST /api/cs/undo`·`/redo` |
| 부품 `MediaThumb`와 글 모양 함수 | `packages/ui-kit` | 에셋 썸네일 타일, `formatBytes`·`formatDuration`·`formatDateTime` |
| 갤러리 화면 `@cs/ui-gallery` | `packages/ui-gallery` | 화면 플러그인. `cs.center.view`의 `cs-gallery`(order 10, 이름 "갤러리"). 번들 행 `cs-ui-gallery` |
| 조합 시험 | `tests/integration/gallery.test.ts`, `shell.test.ts` 보강 | 올리기 → 타일 → 상세 → 태그·폴더·검토 → 이벤트로 갱신 → 실행 취소 |

## 고른 것 (Claude가 고른 기본값)

| 고른 것 | 이유 | 뒤집으면 |
| --- | --- | --- |
| 화면들이 같이 쓰는 데이터는 **셸이 내놓는 브라우저 쪽 서비스 하나**(`ctx.csShell`)로 준다. 화면 패키지는 `inject`에 `csShell`을 적고, 등록의 `hooks`에 서비스의 관찰 가능한 값을 넘긴다 | 화면마다 상태를 따로 읽으면 이벤트 스트림(`EventSource`)이 화면 수만큼 열린다(HTTP/1.1의 출처당 연결 한도 6). 업스트림 규칙도 플러그인 사이의 동작은 주입된 서비스로 주라고 한다. 로드맵 3-0의 후속 "API 클라이언트를 `@cs/ui-kit`으로"는 이것으로 대신한다(라이브러리는 패키지마다 따로 실려 상태를 나눌 수 없다) | 화면마다 클라이언트와 스트림을 둔다(DreamVerse 방식) |
| 서비스는 **열린 프로젝트 하나**의 상태만 든다 | 가운데 화면과 채팅 카드가 보는 것은 늘 열린 프로젝트다(셸이 주 세션을 따른다) | 프로젝트 id로 여러 벌을 든다 |
| 상태는 통째로 다시 읽는다. 이벤트가 몰려 오면 150ms 뒤에 한 번 읽는다 | 화면용 API의 규칙("화면은 상태를 들고 있지 않는다. 이벤트가 오면 다시 읽는다") | 이벤트의 기록으로 부분 갱신 |
| 갤러리는 화면 패키지 하나(`@cs/ui-gallery`)다. 왼쪽에 폴더, 가운데에 타일, 오른쪽에 상세 | 화면 하나에 패키지 하나(`docs/CONVENTIONS.md`). 기존 앱의 갤러리와 DreamVerse 에셋 패널의 구성 | — |
| 기본 보기는 "채택"이다. "검토 대기"는 만든 기록(배치)별로 묶어 보여 주고 묶음 단위로 채택·보류한다 | 기존 규칙 "에셋 목록의 기본은 채택된 것만", "생성 요청 하나가 배치 하나. 배치의 출력은 검토 대기로 들어오고 사용자가 채택한다" | — |
| 화면의 삭제는 확인 창을 거쳐 바로 실행한다(제안이 아니다) | 제안은 에이전트의 호출에만 걸린다. 사용자는 화면에서 `propose` 연산을 바로 실행한다(`docs/ARCHITECTURE.md` "제안과 승인"). 실행 취소로 되돌릴 수 있다 | — |
| 긴 목록은 CSS `content-visibility: auto`와 `loading="lazy"`로 가볍게 하고 가상 스크롤은 넣지 않는다 | 의존성과 복잡도 없이 화면 밖 타일의 그리기를 건너뛴다 | `@tanstack/react-virtual`(공유 모듈) |
| 끝나지 않은 기록은 상태(대기·실행 중)와 멈추기 버튼만 보인다. 노드·단계 수 같은 세부 진행은 없다 | 진행을 화면에 알리는 길은 생성 프로바이더의 이벤트가 정해지는 4-2에서 만든다(`docs/ARCHITECTURE.md` "설계 과제") | 4-2 |
| 비교는 고른 2~4개를 나란히 보는 창이다 | 기존 앱의 비교 | — |
| 실행 취소 단축키는 넣지 않는다(버튼만) | dsh의 단축키 체계와 부딪치는지 보지 않았다 | 후속 |

## 계약 ①: `ctx.csShell` — `@cs/ui-shell/service`

`packages/ui-shell/src/client/service.ts`(타입만. 화면 패키지가 `import type`으로 가져온다. dsh의 호스트 타입을 끌고 오지 않는다).

정본은 `packages/ui-shell/src/client/service.ts`다(타입만. 화면 패키지가 `import type`으로 가져오고, dsh의 호스트 타입을 끌고 오지 않는다). 요약:

| 멤버 | 뜻 |
| --- | --- |
| `project: Observable<ProjectFeed>` | 열린 프로젝트의 상태. `{ projectId, sessionId, phase: none·loading·ready·failed, state: WireState \| null, error, revision }` |
| `catalog: Observable<WireCatalogEntry[] \| null>` | 카탈로그. 스트림의 `catalog` 이벤트에 다시 읽는다 |
| `operationLabels: Observable<Record<string, string>>` | 연산 이름 → 한국어 이름표(`GET /api/cs/operations`). 카탈로그와 같이 다시 읽는다 |
| `api: ViewApi` | `run(call)`, `check(call)`, `undo(to?)`, `redo()`, `cancelRecord(record)`, `decideProposal(proposal, decision)`, `history(query?)`, 기능 컴포넌트의 라우트용 `get(path, query?)`·`post(path, body)`·`upload(path, query, blob)`. 열린 프로젝트에 대해 사용자로 부른다. 거절은 `ApiFailure`(`status`, `code`) |
| `refresh()` | 지금 다시 읽는다(이벤트가 알리지 않는 변화 뒤에) |
| `reportFailure(failure)` | 셸의 알림으로 실패를 보인다 |
| `showChat()` | 우측 패널의 채팅 탭을 편다 |

규칙:

- 서비스는 셸의 `apply`에서 `ctx.provide("csShell", service)`로 내놓는다. 화면 패키지의 진입점은 `inject`에 `"csShell"`을 적는다.
- 피드는 `ShellState.projectId`를 따른다: 프로젝트가 바뀌면 열린 스트림을 닫고(`EventSource.close`), 상태를 비우고(`loading`), 새 프로젝트의 상태를 읽고 스트림(`/cs/events?project=<id>`)을 연다. 홈이면 `none`이고 스트림이 없다.
- 스트림의 `record`·`update`·`line`에는 150ms 뒤 한 번 다시 읽는다. `ready`(다시 이어짐)에도 한 번 읽는다. `catalog`에는 카탈로그를 다시 읽는다.
- 늦게 온 응답이 새 프로젝트의 상태를 덮지 않는다(요청마다 그때의 프로젝트와 순번을 들고, 지난 것은 버린다).
- 읽기가 실패하면 `failed`이고 앞의 `state`는 남긴다. 다음 이벤트나 `refresh()`에 다시 읽는다.
- `ViewApi`의 호출은 열린 프로젝트가 없으면 거절한다. 성공한 쓰기 뒤에 화면은 따로 다시 읽지 않는다(이벤트가 온다).
- `ctx`·`fetch`·`EventSource`는 한 파일(`host.ts`의 얼굴을 넓히거나 새 얼굴)로 감싸고, 피드의 규칙은 손으로 만든 얼굴로 단위 시험한다.

## 계약 ②: 갤러리의 모델과 동작 — `packages/ui-gallery/src/client/contract.ts`

정본은 `packages/ui-gallery/src/client/contract.ts`(모양), `model.ts`(순수 함수의 시그니처), `actions.ts`(`createGalleryActions(shell)` → `{ actions, uploads }`)다. 지휘 세션이 시그니처와 빈 몸통을 먼저 썼다. 아래는 뜻이다.

- **`GalleryItem`**: 라이브러리의 에셋 하나를 화면이 그리는 모양. `AssetItem`(조각)과 `ProjectAsset`(파일의 사실)을 합친 것: `id`, `name`, `mime`, `kind`, `url`, `thumbUrl`, `width`, `height`, `durationSec`, `sizeBytes`, `review`, `origin`, `folder`, `tags`, `addedAt`, `record`, `madeBy`.
- **`GalleryFilter`**: `review`(`adopted`·`pending`·`held`·`all`), `folder`(`all`·`root`·폴더 id), `kind`(`all`·`image`·`video`·`audio`·`file`), `query`, `tag`(하나 또는 없음), `sort`(`newest`·`oldest`·`name`).
- **순수 함수(`model.ts`)**: `itemsOf(state)`, `applyFilter(items, filter, folders)`(폴더는 하위 폴더를 포함), `folderNodes(folders, items)`(Tree의 `TreeNode[]`와 폴더별 수), `reviewCounts(items)`, `pendingGroups(items, records)`(검토 대기를 만든 기록별로: 기록 id, 연산 이름, 이름표, 시각, 항목들), `runningRecords(state)`(끝나지 않은 기록: id, 연산, 상태, 시각), `allTags(items)`.
- **동작(`actions.ts`, `GalleryActions`)**: `review(ids, "adopted" | "held")`, `move(ids, folder | null)`, `tag(ids, add, remove)`, `remove(ids)`, `createFolder(name, parent)`, `renameFolder(id, name)`, `deleteFolder(id)`, `upload(files, folder)`, `cancel(record)`. 모두 바로 돌아오고, 실패는 `csShell.reportFailure`로 간다. 여러 에셋에 대한 동작은 연산의 입력 역할에 여러 에셋을 넣어 **호출 한 번**으로 한다(연산이 여러 입력을 받지 않으면 차례로 부른다. 구현할 때 연산 선언을 읽고 정한다).

## 갤러리 화면의 구성

```
┌ 위쪽 줄 ─────────────────────────────────────────────────────────────┐
│ [채택 12 | 검토 대기 3 | 보류 1 | 전체]  종류▾  정렬▾  [검색]   [올리기] │
├ 진행 중(있을 때만): ◌ gen.run 실행 중 [멈추기]                          │
├ 폴더 ───────┬ 타일 ───────────────────────────────┬ 상세(골랐을 때) ──┤
│ 전체    16  │ ▢ ▢ ▢ ▢ ▢                           │ 미리 보기          │
│ 폴더 없음 4 │ ▢ ▢ ▢ …                             │ 이름, 크기, 만든 때 │
│ ▾ 캐릭터  8 │ (검토 대기: 기록별 묶음 + 모두 채택) │ 태그, 폴더          │
│   주인공  5 │                                     │ [채택][보류][삭제]  │
│ [+ 폴더]    │ 고른 것 n개: [채택][보류][이동][태그][비교][삭제] │       │
└─────────────┴─────────────────────────────────────┴───────────────────┘
```

- 타일: 썸네일(`MediaThumb`), 검토 상태 표시, 영상·오디오의 길이, 고르기(누르면 상세, Ctrl/⌘·Shift로 여럿).
- 상세: 이미지는 눌러 크게(dsh `ImageLightbox`), 영상·오디오는 네이티브 플레이어, 사실(`DataList`), 태그(`TagInput`. 제안은 프로젝트의 태그), 폴더(`Select`), 채택·보류, 내려받기, 삭제(`ConfirmDialog`).
- 폴더: `Tree`. 행의 동작으로 이름 바꾸기·하위 폴더·삭제. 폴더로 끌어다 놓기는 넣지 않는다(이동은 `Select`와 묶음 동작으로).
- 올리기: 버튼(파일 고르기)과 화면에 끌어다 놓기. `POST /api/cs/asset/upload?project=&name=&mime=&folder=`. 올리기 전에 크기를 본다(한도는 서버 설정이라 화면은 알지 못한다 → 413의 문장을 그대로 알린다).
- 빈 상태: 프로젝트에 에셋이 없으면 `EmptyState`(올리기 버튼, "채팅에서 생성을 시작하세요").
- 시험이 잡는 속성: `data-cs-gallery`, `data-cs-gallery-filter="<review>"`, `data-cs-asset="<id>"`, `data-cs-asset-review="<review>"`, `data-cs-gallery-detail`, `data-cs-gallery-upload`, `data-cs-gallery-folder="<id>"`, `data-cs-gallery-group="<record>"`, `data-cs-gallery-running="<record>"`.

## 분담

| 묶음 | 등급 | 쓰는 파일 |
| --- | --- | --- |
| 지휘 | 최상위 | `service.ts`(계약 ①), 갤러리 패키지의 골격과 `contract.ts`(계약 ②), 번들의 행과 의존성, 문서, 통합 |
| S 셸 서비스 | 상위 | `packages/ui-shell/src/client/`의 피드·API·서비스 등록·틀의 실행 취소 버튼과 그 단위 시험, `shell.test.ts` 보강 |
| K 부품 | 표준 | `MediaThumb`, `format.ts`와 시험, 견본의 구역, `ui-kit-data.test.ts` 보강 |
| M 갤러리 모델·동작 | 표준 | `packages/ui-gallery/src/client/model.ts`, `actions.ts`와 단위 시험 |
| V 갤러리 화면 | 표준 | `packages/ui-gallery/src/client/`의 React 컴포넌트와 CSS, `index.ts`, `strings.ts`, `tests/integration/gallery.test.ts` |

S·K·M을 먼저 병렬로 돌리고, 셋이 끝난 뒤 V를 맡긴다(V가 실제 서비스·부품·모델 위에서 조합 시험까지 돌린다).

## 완료 기준

- `pnpm check`, `pnpm test:integration` 통과.
- 조합 시험이 실제 dsh에서: 파일을 올리면 타일이 생긴다(새로고침 없이), 상세에서 태그를 붙이고 폴더로 옮기고 보류하면 필터에 따라 보이고 사라진다, 화면 밖에서 실행한 연산(화면용 API 호출)이 이벤트로 화면에 반영된다, 검토 대기 묶음을 채택한다, 실행 취소 버튼이 마지막 단계를 되돌린다, 다른 프로젝트로 가면 그 프로젝트의 에셋만 보인다. 라이트·다크에서 콘솔 오류·경고 0건.

## 결과 (2026-11-29)

계획대로 만들었다. 계획과 달라진 것과 만들면서 정해진 것:

- **연산 입력의 ref는 문자열이다.** 계약 초안이 ref를 객체로 적어 갤러리 동작이 `{ asset: id }`를 보냈고, 실제 dsh를 띄운 조합 시험에서 화면용 API가 거절했다(`inputs[].ref`는 비어 있지 않은 문자열). `RunCall.inputs`의 타입을 `ref: string`으로 좁혔다. 가짜 서비스로 도는 단위 시험은 이 오류를 잡지 못했다.
- **셸에 `removing` 표시가 생겼다.** 프로젝트를 목록에서 빼는 동안 스트림 이벤트가 오고, 150ms 뒤의 재읽기가 이미 없는 프로젝트를 읽어 404가 났다. 셸이 빼기 전에 표시를 세우면 피드가 그 프로젝트를 따르지 않는다.
- **실행 취소 버튼이 켜지는 조건은 상태에서 정확히 나온다.** `proj.records`(지금 위치까지의 단계)가 둘 이상이면 실행 취소, `head`와 `tip`이 다르면 다시 실행이다. 빠른 두 번 누르기가 재읽기를 앞지르면 오는 `nothing_to_undo`·`nothing_to_redo` 거절은 알림 없이 넘긴다.
- **화면을 두 갈래로 나눠 썼다**(틀·타일·올리기 / 폴더·상세·비교). 갈래 사이의 props 계약은 `packages/ui-gallery/src/client/parts.ts`다.
- **좁은 가운데의 배치를 더했다.** 채팅 패널이 펴져 있으면 가운데가 좁고(본 값은 400~545px), 폴더 칸과 상세 칸은 줄지 않는다. 갤러리는 자기 폭(컨테이너 쿼리)에 따라 상세가 열리면 폴더 칸을 접고(880px 이하), 더 좁으면 상세가 타일 자리를 대신하고(460px 이하. 처음에는 520px로 잡았는데 흔한 창 크기에서 타일이 사라져 더 고를 수 없었다), 아주 좁으면 폴더 칸을 접는다(420px 이하). 손잡이가 있는지만 보는 조합 시험은 칸이 화면 밖으로 밀린 것을 잡지 못했고 스크린샷에서 봤다. 칸의 자리를 재는 시험(`gallery-narrow`)을 더했다.
- **폴더 행의 시험 손잡이**는 `Tree`가 붙이는 `data-cs-tree-id`다(`data-cs-gallery-folder`는 위의 고정 행 둘에만 있다).
- `UploadProgress.active`는 지금 보내고 있는 파일 수다(동시에 셋까지). 차례를 기다리는 파일은 세지 않는다.
- dsh 기본 부품에 실행 취소·다시 실행 아이콘과 이미지·오디오 아이콘이 없다. 앞의 둘은 셸이 작은 SVG로 그리고(`HistoryIcons.tsx`), 뒤의 둘은 `FileTypeIcon`과 재생·마이크 아이콘이 대신한다.

확인한 것: `pnpm check`(단위 시험 137개 파일, 2,127개), `pnpm test:integration`(33개 파일, 51개 통과·1개 건너뜀). 갤러리의 조합 시험은 넷이다(`gallery`, `gallery-detail`, `gallery-narrow`, `shell-service`). 라이트·다크에서 콘솔 오류·경고 0건. 모양은 스크린샷으로 한 번 봤다(시험으로 남기지 않았다).

확인하지 못한 것: 서버가 끊긴 뒤 `EventSource`가 다시 이어질 때의 재읽기(단위 시험만), 스트림의 `catalog` 이벤트(번들에 생성 프로바이더가 없다), 비교 창과 크게 보기·영상·오디오 미리 보기(시험이 열지 않는다), 끌어다 놓아 올리기(시험이 파일 입력으로만 올린다), 에셋 수천 개에서의 속도.

후속: 끝나지 않은 기록의 세부 진행(4-2), 실행 취소 단축키, 폴더로 끌어다 놓아 옮기기, 에셋이 아주 많을 때의 가상 스크롤(필요해지면), 갤러리에서 채팅으로 에셋을 인용하기(3-6에서 `@` 메뉴와 함께 본다).
