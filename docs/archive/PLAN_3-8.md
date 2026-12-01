# 3-8 — 모바일 대응 (좁은 화면과 터치 기기 맞춤)

dsh 0.2.2-rc.5가 이미 갖춘 모바일 대응(`768px` 아래 드로어·우측 패널 전체화면·설정 전체화면·터치/입력 확대 방지) 위에, 우리 셸(`@cs/ui-shell`)·부품(`@cs/ui-kit`)·갤러리(`@cs/ui-gallery`)·워크플로(`@cs/ui-workflow`)의 어긋나는 지점을 맞춘다. 로드맵에 없던 단계다: 사용자가 dsh가 원래 모바일에 친화적이지 않은지 묻고 계획·작업을 시켰다(2026-12-01).

읽을 것: `AGENTS.md` "꼭 지킬 것", `docs/CONVENTIONS.md` "브라우저 절반", `docs/DESIGN.md`, `docs/DSH.md` "화면 교체", `packages/ui-shell/src/client/`, `packages/ui-kit/src/client/`, `packages/ui-gallery/src/client/`, `packages/ui-workflow/src/client/`.

## 확인한 사실 (소스 확인, 2026-12-01)

- **dsh의 모바일 경계는 768px이다.**
  - 왼쪽 사이드바(`@deepseek-ai/dsh-client-ui-layout` `AppFrame.tsx`·`columns.ts`): `viewport < 1024px`에서 아이콘 레일로 접히고, `viewport < 768px`(`SIDEBAR_DRAWER_BREAKPOINT = 768`)에서 오버레이 드로어(`data-sidebar-drawer`)로 전환되며 좌상단 `shell.leading`에 열기 버튼(`[data-sidebar-opener]`)을 얹고 `--dsh-frame-leading-clearance: 48px`를 내놓는다.
  - 우측 패널(`@deepseek-ai/dsh-client-ui-sidebar-right` `SidebarRight.tsx`): `viewportWidth < 768`이면 `autoFullscreen = true`로 `100vw` 전체화면을 덮는다. 닫기는 우측 상단 패널 접기 버튼(`[data-sidebar-right-toggle]`)이다.
  - 설정 화면(`@deepseek-ai/dsh-client-ui-settings-general` `SettingsRoot.module.css`): `@media (max-width: 767px)`에서 전체화면 패널 + 상단 가로 스크롤 탭으로 바뀐다.
  - 입력창·설정 필드(`InputBar.module.css`, `PluginManagerPage.module.css`, `FontFamilyRow.module.css` 등): `@media (pointer: coarse)`에서 `font-size: 16px` 이상으로 iOS Safari 자동 확대를 막고, `isMobileDevice()`로 자동 포커스를 건너뛰며, `Rows.module.css`는 `@media (hover: none)`에서 행 액션을 노출한다.
- **우리 화면에서 어긋나는 지점**:
  1. `Home.tsx`·`ProjectFrame.tsx`(`Center.module.css`): `--dsh-frame-leading-clearance`와 `--dsh-frame-top-clearance`를 쓰지 않아 `< 768px`에서 좌상단 드로어 열기 버튼과 제목·홈 머리가 겹치고, 위쪽 줄 한 줄에 제목·탭·버튼이 몰린다. `.card:hover`가 `@media (hover: hover)` 밖에 있다.
  2. `actions.ts`·`follow.ts`: 프로젝트를 열거나 만들 때 늘 `openChatTab()`을 불러 `< 768px`에서는 프로젝트를 열자마자 `100vw` 전체화면 채팅이 갤러리를 가린다. 데스크톱에서 열어 둔 세션(`expanded: true`)으로 모바일에서 들어가도 그대로 덮는다.
  3. `Navigator.module.css`·`Tree.module.css`: `.trailing` / `.actions`가 `opacity: 0` + `@media (hover: hover)`뿐이라 터치 기기에서 메뉴 버튼이 숨는다.
  4. `@cs/ui-kit`·`@cs/ui-gallery`·`@cs/ui-workflow`: 터치 입력(`16px`), `TagInput`/`NumberField` 최소·고정 폭, `Field` 가로 배치, 갤러리 `<= 420px`에서 폴더가 숨은 뒤 열 수단이 없음, 비교 대화상자의 다열·`100vh`, `FieldEditor` 3열 고정 격자.

## 설계 (Claude가 고른 기본값. `docs/DECISIONS.md` "전제"에 적는다)

- **모바일 경계는 dsh와 같은 `< 768px`이다.** CSS는 `@media (max-width: 767px)` / `@media (hover: none), (pointer: coarse)` / `@media (pointer: coarse)`, JS는 `window.matchMedia("(width < 768px)").matches`로 판정한다(`ShellHost.isNarrowViewport`).
- **좁은 화면(`isNarrowViewport() === true`)의 채팅 열기 규칙**:
  - 프로젝트를 열거나(`openProject(id)` — `sessionId` 없이), 만들거나(`newProject()`), 새로고침으로 복원될 때는 가운데 프로젝트 화면을 먼저 보이고 전체화면 채팅을 자동으로 열지 않는다. 그 세션이 직전 기기/세션에서 펼쳐 둔 상태였으면(`localStorage`의 `expanded: true`) `host.collapseRightPanel()`로 접는다(`ShellState.chatCollapseRequest` + 마이크로태스크 확인 — dsh의 `RightbarColumn` 마운트 효과가 `CenterColumn` 뒤에 실행되어 저장 상태를 읽은 직후에도 접히도록 한다).
  - 사용자가 채팅을 명시적으로 연 경우(`showChat()`, `openSession(id)`, `newChat(id)`, `openProject(id, sessionId)`)에는 모바일에서도 전체화면 채팅을 연다.
- **가운데 셸(`@cs/ui-shell`)**:
  - `Home.tsx`는 `homePage` 클래스로 데스크톱에서는 `--dsh-frame-top-clearance`를, `< 768px`에서는 `max(48px, var(--dsh-frame-top-clearance, 0px))`의 위쪽 여백을 두어 스크롤해도 좌상단 드로어 열기 버튼 아래로 카드가 걸리지 않게 한다. `.cards`의 최소 폭을 `min(220px, 100%)`로, `.card:hover`를 `@media (hover: hover)` 안으로 옮긴다.
  - `ProjectFrame`의 `.topbar`는 데스크톱에서 `padding-inline-start: max(16px, var(--dsh-frame-leading-clearance, 0px))`를 두고, `< 768px`에서는 두 줄 그리드로 접는다(1줄: `--dsh-frame-leading-clearance`를 비운 프로젝트 제목 + 실행 취소·다시 실행·채팅 버튼, 2줄: 가로로 스크롤하는 뷰 탭 줄).
- **터치 노출과 입력 확대 방지**:
  - `Navigator.module.css`의 `.trailing`과 `@cs/ui-kit` `Tree.module.css`의 `.actions`는 `@media (hover: none), (pointer: coarse)`에서 `opacity: 1`로 둔다.
  - `Navigator.module.css`, `@cs/ui-gallery/Toolbar.module.css`, `@cs/ui-kit`(`TextArea`, `NumberField`, `TagInput`, `Select`, `Field`)는 `@media (pointer: coarse)`에서 입력 글자 크기를 `16px` 이상으로 두고 터치 대상 높이를 보강한다.
- **부품·갤러리·워크플로**:
  - `@cs/ui-kit`: `NumberField` `max-width: 100%`, `TagInput` `min-width: min(240px, 100%)`, `Select` `100dvh` 보강, `Field` `layout="row"`를 `< 768px`에서 세로 쌓기로 전환.
  - `@cs/ui-gallery`: `@container cs-gallery (max-width: 420px)`일 때만 도구 모음에 "폴더" 버튼(`[data-cs-gallery-folders-toggle]`)을 보이고, 누르면 폴더 칸이 갤러리 본문 전체 폭으로 열리며 닫기 버튼(`[data-cs-gallery-folders-close]`) 또는 폴더 선택으로 목록으로 돌아온다. CSS Module `@container` 이름이 파일별로 해시되므로 `@container cs-gallery` 규칙은 모두 `Gallery.module.css`에 둔다. `CompareDialog`는 `< 768px`에서 2열·`100dvh`로 맞춘다.
  - `@cs/ui-workflow`: `FieldEditor.module.css`의 `.range`를 `repeat(auto-fit, minmax(96px, 1fr))`로 바꾼다.

## 시험

- **단위 시험(`packages/ui-shell`)**: `actions.test.ts`와 `follow.test.ts`에 `narrow: true` 경우를 더한다(프로젝트 열기·만들기 시 `chatRequest` 대신 `chatCollapseRequest`가 서고 첫 마운트 자동 열기가 꺼지며, 명시적 채팅 열기·`showChat` 폴백·마이크로태스크 해제 조건을 확인).
- **시험 틀(`tests/harness/browser.ts`)**: `OpenPageOptions`에 `viewport`, `hasTouch`, `isMobile`을 더한다.
- **조합 시험(`tests/integration/mobile.test.ts`, `390×844`, `hasTouch: true`, `isMobile: true`)**:
  - 홈·프로젝트 틀의 드로어 열기 버튼 겹침 없음, 가로 넘침 없음, 두 줄 위쪽 줄과 탭 전환.
  - 프로젝트 생성·열기·새로고침 시 전체화면 채팅이 덮지 않음, "채팅" 버튼과 "새 채팅"으로 열기·닫기.
  - 데스크톱(`1400×900`)에서 채팅을 열어 둔 프로젝트를 다른 프로젝트로 바꾼 뒤 모바일(`390×844`)로 줄여 다시 열어도 채팅이 접혀 있음(`expanded: true` 복원 덮어쓰기 검증).
  - 터치 화면에서 hover 없이 내비게이터·폴더 메뉴 버튼 `opacity: 1`, 입력 글자 크기 `>= 16px`, 갤러리 좁은 폴더 토글·생성·선택 복귀, 설정 화면 "ComfyUI 서버" 가로 넘침 없음, 어두운 테마, 콘솔 오류·경고 0건.
- **회귀**: `pnpm check`와 `pnpm test:integration` 전체.

## 결과 (2026-12-01)

설계대로 구현했다.

- **셸(`@cs/ui-shell`)**: `ShellHost.isNarrowViewport()`(`width < 768px`), `ShellState.chatCollapseRequest`와 마이크로태스크 폴백(`actions.ts`·`follow.ts`·`store.ts`), 좁은 화면의 초기 복원(`navigations === 0`)에서 저장된 `expanded: true` 패널도 첫 마운트에 한 번 접기(`followChatTab`의 `restoredStartup`), `Home`의 `--dsh-frame-top-clearance`와 `@media (hover: hover)` 호버 격리, `ProjectFrame`의 `--dsh-frame-leading-clearance`와 `< 768px` 두 줄 상단 바, `Navigator`의 터치 trailing 노출(`@media (hover: none), (pointer: coarse)`)과 `16px` 입력(`@media (pointer: coarse)`). `store.test.ts`·`actions.test.ts`·`follow.test.ts`로 확인했다.
- **부품·갤러리·워크플로**: `@cs/ui-kit` 여섯 CSS 모듈(`Tree`, `TextArea`, `NumberField`, `TagInput`, `Select`, `Field`), `@cs/ui-gallery`의 `<= 420px` 폴더 토글·패널 헤더·차단 없는 비교 대화상자·`16px` 검색(`Gallery.module.css`에 `@container cs-gallery` 규칙을 모아 lightningcss 해시 어긋남을 피했다), `@cs/ui-workflow`의 반응형 `.range` 격자.
- **조합 시험(`tests/integration/mobile.test.ts`, `390×844`, `hasTouch: true`, `isMobile: true`, **띄워 확인** 2026-12-01)**: 홈·프로젝트 틀 드로어 여백, 프로젝트 생성·열기·새로고침(`expanded: true` 저장 상태 복원과 모델 미설정 테스트 home에서 `"Get started"` 창 닫기 뒤)·데스크톱→모바일 전환 시 전체화면 채팅 비자동 열기/접기 유지, 명시적 채팅/새 채팅 열기와 닫기, 터치 기기 trailing/폴더 메뉴 버튼 유효 투명도 1과 `>= 16px` 입력, 좁은 갤러리 폴더 토글·생성·선택 복귀(좁은 화면에서 접힌 dsh 사이드바 드로어도 `role="dialog"`를 가지므로 `[data-cs-gallery-folder-name]`으로 찾는다), 설정 화면 "ComfyUI 서버" 가로 넘침 없음, 어두운 테마, 콘솔/페이지 오류 0건.
- **회귀**: `pnpm check`(빌드·타입·린트·포맷·단위 191파일 2,960테스트) 및 데스크톱 UI 조합 시험 9파일(`shell`, `navigator`, `gallery-narrow`, `gallery`, `settings-view`, `workflow-view`, `ui-kit`, `ui-kit-forms`, `ui-kit-data`)과 전체 `pnpm test:integration` 통과.

## 뒤집으면

- 모바일에서 프로젝트를 열자마자 채팅을 먼저 보여 주려면 `packages/ui-shell/src/client/actions.ts`의 `openChat` 판정과 `follow.ts`의 `!host.isNarrowViewport()`를 되돌린다.
- 좁은 화면의 갤러리 폴더 토글이나 2줄 위쪽 줄의 기준 폭을 바꾸려면 `Gallery.module.css`의 `420px`와 `Center.module.css`의 `767px`만 고친다.
