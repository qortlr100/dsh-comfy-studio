# 3-1 자체 부품 — 단계 계획

dsh 기본 부품(`@deepseek-ai/dsh-client-ui-primitives`)에 없는 부품을 만들고, 토큰·부품·사용 예를 `docs/DESIGN.md`에 쓴다. 뒤의 화면 단계(3-2~3-6)가 이 부품으로 그린다.

- 브랜치 `3-1`. 끝났다(2026-11-29. 아래 "결과").
- 읽을 문서: `docs/DSH.md` "그릴 재료"·"브라우저 절반", `docs/CONVENTIONS.md` "브라우저 절반", 업스트림 `docs/web-styling.md`·`docs/ui-radius.md`(태그 `dsh-v0.2.2-rc.5`).

## 만들 것

| 무엇 | 자리 | 종류 |
| --- | --- | --- |
| 부품 라이브러리 `@cs/ui-kit` | `packages/ui-kit` | 라이브러리(브라우저 전용). 플러그인이 아니다: `dsh.client`도 번들 행도 없다. 화면 패키지가 가져다 쓰면 그 패키지의 브라우저 번들에 같이 실린다 |
| 견본 플러그인 `@cs/ui-kit-showcase` | `packages/ui-kit-showcase` | 화면 플러그인. 부품 전부를 그리는 프로젝트 화면 하나(`cs.center.view`의 `cs-kit-showcase`). **번들에 넣지 않는다.** 개발과 조합 시험에서만 `--patch packages/ui-kit-showcase/showcase.patch.yml`로 싣는다 |
| 슬롯 계약의 진입점 `@cs/ui-shell/center-view` | `packages/ui-shell/src/client/center-view.ts` | 슬롯 이름 `CENTER_VIEW_SLOT`, `CenterViewProps`, `SlotMap` 보강. 화면 패키지가 가져온다 |
| 디자인 문서 | `docs/DESIGN.md` | 토큰, 부품 목록과 props, 사용 예, 견본 띄우는 법 |
| 조합 시험 | `tests/integration/ui-kit*.test.ts`, `kit-rig.ts` | 견본을 실제 dsh에 싣고 부품마다 동작과 콘솔 오류 0건을 본다(라이트·다크) |

## 고른 것 (Claude가 고른 기본값)

| 고른 것 | 이유 | 뒤집으면 |
| --- | --- | --- |
| 부품은 라이브러리 패키지 하나(`@cs/ui-kit`)이고 진입점도 하나(`.`)다. `sideEffects: false`라 쓰지 않는 부품과 그 CSS는 번들에 실리지 않는다 | 업스트림 규칙상 기능 플러그인끼리 값을 런타임에 주고받지 않는다. 공유 모듈 표 밖의 것은 번들에 같이 실리는 길뿐이다. 진입점 하나가 쓰기 쉽다 | 하위 경로로 쪼갠다(`@cs/ui-kit/Select`) |
| 부품의 CSS는 쓰는 패키지마다 그 패키지 이름으로 따로 실린다(클래스 해시도 패키지마다 다르다) | 지금 빌드가 그렇게 한다. dsh 로더는 플러그인이 내려갈 때 그 패키지의 `<style>`을 지우므로, 한 벌을 같이 쓰면 다른 화면의 스타일이 같이 사라진다 | 빌드에 공용 스타일 태그를 더한다 |
| 견본은 따로 뗀 플러그인이고 번들에 없다 | 제품에 개발용 화면을 싣지 않는다. 파일 경로로 이름 붙인 `--patch` 행으로 브라우저 절반까지 실리는 것을 띄워 확인했다(2026-11-29) | 번들에 넣고 환경 변수로 켠다 |
| 드롭다운(`Select`)은 dsh `Menu` 위에 만든다 | 업스트림 규칙: 메뉴류는 `Menu`나 `MenuSurface`를 쓴다(재질, 모달 안에서의 포털·포커스) | 자체 팝오버 |
| `Slider`는 네이티브 `<input type="range">`에 스타일을 입힌다 | 키보드·접근성·터치가 그대로 된다 | 자체 구현 |
| React 컴포넌트의 DOM 단위 시험은 두지 않는다. 계산은 순수 모듈로 떼어 단위 시험하고, 그리기와 상호작용은 견본의 조합 시험으로 본다 | 로드맵 1-2의 후속("DOM 흉내 환경은 필요해지면") 그대로. 의존성을 더하지 않는다 | jsdom을 더한다 |
| 클래스 이름 잇기는 `cx()`(자체 10줄). `clsx`를 더하지 않는다 | 새 의존성 없이 된다 | `clsx` |
| 부품이 스스로 내는 글(자리 표시, aria 이름)은 `@cs/ui-kit`의 `strings.ts`에 한국어 기본값으로 두고 props로 바꿀 수 있다 | 화면 문자열 규칙(패키지마다 `strings.ts`) | — |
| 마크(둥근 사각형 안의 C)는 그대로 둔다 | 사용자가 정한 "단순 마크"다. 바꿀 안이 없다 | 사용자가 정하면 바꾼다 |

## 디자인 규칙 (부품이 지킬 것)

업스트림 `docs/web-styling.md`와 `docs/ui-radius.md`를 따른다. 값은 dsh 0.2.2-rc.5의 것이다.

- **색**: `--dsw-alias-*`만. 색 값(hex, `rgb()`, `white` 등)을 적지 않는다. 라이트·다크를 따로 손대지 않는다.
  - 글자: `label-primary`, `label-secondary`, `label-tertiary`, `label-dimmed`(자리 표시)
  - 바탕: `bg-base`, `bg-layer-1`(입력), `bg-layer-2`(카드), `bg-layer-3`
  - 테두리: `border-l1`~`border-l4`(중립 테두리는 `0.5px`), 포커스 `state-business-primary`
  - 상호작용: `interactive-bg-hover`, `interactive-bg-active`
  - 상태: `state-error-primary`, `state-success-primary`, `state-warn-primary`, `brand-primary`, `link`
- **모서리**: `--dsw-radius-xs`(4, H20 미만) / `-sm`(8, H20~28) / `-md`(12, H32~40 입력·버튼·행) / `-lg`(16, 묶음) / `-xl`(20, 카드) / `-panel`(28, 대화상자). 원과 캡슐(`50%`, `999px`)에는 같은 규칙에 `corner-shape: round`를 같이 쓴다.
- **크기**: 입력 높이 32, 버튼·셀렉트 `md` 36 / `sm` 28. 글자 14/22(본문), 12/18(보조), 제목 16/24.
- **간격**: 4의 배수(4, 8, 12, 16, 24).
- **겹침**: 떠 있는 면은 `border: 0` + `box-shadow: var(--dsw-elevation-panel)`. 중립 테두리와 같이 쓰지 않는다.
- **hover**는 `@media (hover: hover)` 안에. 선택·눌림·키보드 포커스는 그 밖에. `:focus-visible`은 dsh 전역 규칙이 그린다(가리지 않는다. 입력 래퍼는 `:focus-within`으로 테두리 색을 바꾼다).
- CSS Modules(`<부품>.module.css`), 우리 클래스에만 건다. 맨 요소 선택자·전역 규칙·`!important` 없음. 인라인 스타일은 그 부품의 지역 커스텀 속성 값을 넘길 때만(`style={{ "--cs-slider-fill": … }}`).
- React 18.3.1. `forwardRef`가 필요한 곳은 `forwardRef`로(React 19의 prop `ref` 금지). 부품은 `ctx`·슬롯·`fetch`를 모른다. 제어 컴포넌트(값과 `onChange`)로 쓴다.
- 시험이 잡을 수 있게 뿌리 요소가 `data-*`를 받는다: 뿌리에 `...rest`를 넘기거나 `data-cs-*`를 받을 길을 둔다.

## 부품 명세

파일은 `packages/ui-kit/src/client/<부품>.tsx`와 `<부품>.module.css`, 계산은 `<이름>.ts`와 `<이름>.test.ts`. 전부 `index.ts`에서 내보낸다(값과 props 타입).

### 입력 (묶음 A)

```ts
// Field — 이름표 + 조작부 + 도움말/오류. 이름표는 <label htmlFor>.
interface FieldProps {
  label: ReactNode;
  htmlFor?: string;               // 조작부의 id. 없으면 label이 children을 감싼다
  hint?: ReactNode;               // 12/18, tertiary
  error?: ReactNode;              // 있으면 hint 자리에 error 색으로(role="alert")
  required?: boolean;             // 이름표 뒤 표시
  layout?: "stack" | "row";       // 기본 stack. row는 이름표 왼쪽(고정 폭 `--cs-field-label-width`, 기본 120px)
  className?: string | undefined;
  children: ReactNode;
}

// TextArea — 여러 줄 입력. 네이티브 textarea 속성을 그대로 받는다(forwardRef<HTMLTextAreaElement>).
interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;              // 테두리 error 색, aria-invalid
  mono?: boolean;                 // 고정폭(JSON, 프롬프트)
  autoGrow?: boolean;             // 내용 높이에 맞춘다(rows가 최소, maxRows가 최대)
  maxRows?: number;               // autoGrow일 때. 기본 12
}

// NumberField — 숫자 입력. 글자로 받아 blur·Enter에서 확정한다(치는 도중의 "-", "1."을 허용).
interface NumberFieldProps {
  value: number | null;
  onChange: (value: number | null) => void;   // 확정될 때만. 비우면 null(allowEmpty일 때) 아니면 직전 값으로 되돌린다
  min?: number; max?: number; step?: number;  // step 기본 1. ↑↓와 스테퍼 버튼이 step만큼, Shift는 10배
  integer?: boolean;                          // 소수 입력을 반올림
  allowEmpty?: boolean;                       // 기본 false
  disabled?: boolean; invalid?: boolean; placeholder?: string;
  id?: string; "aria-label"?: string; className?: string | undefined;
}
// 순수 모듈 number-field.ts: parseNumber(text), clampNumber(value, {min,max,integer,step}), stepNumber(value, direction, {…}, big)
//   — 부동소수 오차 없이 step의 소수 자릿수로 맞춘다(0.1 + 0.2 → 0.3).

// Slider — 범위 입력(네이티브 range). 채워진 구간은 지역 커스텀 속성으로.
interface SliderProps {
  value: number; onChange: (value: number) => void;
  min: number; max: number; step?: number;
  disabled?: boolean; id?: string; "aria-label"?: string;
  showValue?: boolean;            // 오른쪽에 값(12/18, tabular-nums)
  format?: (value: number) => string;
  className?: string | undefined;
}

// TagInput — 태그 칩 입력. Enter·쉼표로 더하고, 빈 입력에서 Backspace로 마지막 것을 뺀다.
interface TagInputProps {
  value: readonly string[]; onChange: (value: string[]) => void;
  suggestions?: readonly string[];   // 입력 아래에 고를 수 있는 것(이미 있는 것은 뺀다). dsh Menu
  placeholder?: string; disabled?: boolean; max?: number;
  id?: string; "aria-label"?: string; className?: string | undefined;
}
// 순수 모듈 tags.ts: normalizeTag(text)(앞뒤 공백 제거, 안쪽 공백 하나로, 쉼표 제거), addTag(list, text, max)(대소문자 무시 중복 방지), removeTag(list, tag)
```

### 고르기와 동작 (묶음 B)

```ts
// Select — 하나 고르기. 방아쇠 버튼(md 36 / sm 28, Input과 같은 테두리) + dsh Menu.
interface SelectOption<T extends string = string> {
  value: T; label: string;
  description?: string;            // 보조 글(메뉴 행에만)
  disabled?: boolean;
  group?: string;                  // 같은 group이 이어지면 그 위에 머리 줄
}
interface SelectProps<T extends string = string> {
  value: T | null; onChange: (value: T) => void;
  options: readonly SelectOption<T>[];
  placeholder?: string;            // 값이 없을 때. 기본 strings.select.placeholder
  searchable?: boolean | "auto";   // 기본 "auto": 선택지가 8개를 넘으면 검색 입력. 검색은 label과 value를 대소문자 무시로
  size?: "md" | "sm";
  disabled?: boolean; invalid?: boolean;
  id?: string; "aria-label"?: string; className?: string | undefined;
  fullWidth?: boolean;             // 기본 false(내용 폭, 최소 120px)
}
// 순수 모듈 select.ts: filterOptions(options, query), menuEntries(options)(group → 머리 줄)
// 동작: 방아쇠에 aria-haspopup="listbox"·aria-expanded. 열린 채 ↑↓ Enter Esc(dsh Menu의 것). 모달 안에서도 열린다(portal).
//   검색 입력은 Menu가 임의의 children을 받는 방식이면 그 안에, 아니면 MenuSurface로 만든다(업스트림 Menu.tsx를 읽고 고른다).

// IconButton — 글자 없는 버튼. dsh Button(icon) + Tooltip. 이름은 필수다.
interface IconButtonProps {
  icon: ReactNode; label: string;  // label이 aria-label이자 툴팁
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  variant?: "ghost" | "outline" | "toolbar";   // 기본 ghost
  size?: "md" | "sm";              // 36 / 28 정사각
  pressed?: boolean;               // 토글(aria-pressed, 선택 바탕)
  disabled?: boolean; tooltipSide?: "top" | "bottom" | "left" | "right";
  className?: string | undefined;
}

// ConfirmDialog — 되돌리기 어려운 일의 확인. dsh Modal 위에.
interface ConfirmDialogProps {
  open: boolean;
  title: string; description?: ReactNode;
  confirmLabel: string; cancelLabel?: string;  // 기본 strings.confirm.cancel
  danger?: boolean;                // 확인 버튼을 error 색으로, Modal tone="warning"
  busy?: boolean;                  // 확인 버튼 비활성 + Spinner
  onConfirm: () => void; onCancel: () => void;
  children?: ReactNode;            // 설명 아래의 내용(예: 지울 것의 목록)
}
```

### 보여 주기 (묶음 C)

```ts
// Card — 독립된 내용 한 덩어리. R20, bg-layer-2, 0.5px border-l4. 떠 있지 않다(그림자 없음).
interface CardProps extends HTMLAttributes<HTMLDivElement> {
  padding?: "none" | "sm" | "md";  // 0 / 12 / 16. 기본 md
  interactive?: boolean;           // hover 바탕, cursor: pointer. onClick과 같이 쓴다(role="button", tabIndex, Enter·Space)
  selected?: boolean;              // 테두리 state-business-primary
}
// CardHeader — 카드 맨 위 줄: 제목, 설명, 오른쪽 동작.
interface CardHeaderProps { title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string | undefined }

// Section — 화면 안의 제목 있는 구역(카드가 아니다): 제목 16/24, 설명, 오른쪽 동작, 아래에 내용.
interface SectionProps { title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string | undefined }

// Table — 표. 정렬은 제어 값이고 표는 받은 순서대로 그린다(정렬은 부르는 쪽이 sortRows로).
interface TableColumn<Row> {
  id: string; header: ReactNode;
  cell: (row: Row) => ReactNode;
  width?: string;                  // CSS 폭("120px", "20%"). 없으면 남는 폭을 나눈다
  align?: "start" | "end";
  sortable?: boolean;
}
interface TableSort { column: string; direction: "asc" | "desc" }
interface TableProps<Row> {
  columns: readonly TableColumn<Row>[]; rows: readonly Row[];
  rowKey: (row: Row) => string;
  "aria-label": string;
  sort?: TableSort | null; onSortChange?: (sort: TableSort) => void;  // 머리 줄 누르기: 다른 열이면 asc, 같은 열이면 뒤집기
  selectedKey?: string | null; onRowClick?: (row: Row) => void;       // 주면 행이 눌린다(키보드 Enter)
  dense?: boolean;                 // 행 높이 36 → 28
  empty?: ReactNode;               // rows가 비었을 때 표 아래에. 기본 strings.table.empty
  className?: string | undefined;
}
// 순수 모듈 table.ts: nextSort(current, column), sortRows(rows, sort, valueOf)(문자열은 localeCompare("ko", {numeric:true}), 숫자는 수로, null·undefined는 뒤로. 안정 정렬)
// 마크업은 <table>이고 머리 줄은 고정(sticky). 긴 표의 가상 스크롤은 넣지 않는다(필요해지면).

// Tree — 접고 펴는 나무(폴더). 한 번에 하나를 고른다.
interface TreeNode {
  id: string; label: string;
  icon?: ReactNode; count?: number;        // 오른쪽의 수(12/18, tertiary)
  children?: readonly TreeNode[];
  disabled?: boolean;
}
interface TreeProps {
  nodes: readonly TreeNode[];
  "aria-label": string;
  selectedId?: string | null; onSelect?: (id: string) => void;
  expandedIds?: readonly string[]; onExpandedChange?: (ids: string[]) => void;  // 제어. 없으면 defaultExpandedIds로 스스로 든다
  defaultExpandedIds?: readonly string[];
  renderActions?: (node: TreeNode) => ReactNode;   // 행 오른쪽(hover·focus일 때 보인다)
  className?: string | undefined;
}
// 순수 모듈 tree.ts: flattenTree(nodes, expanded) → [{node, depth, parentId, hasChildren, expanded}], moveFocus(rows, currentId, key)
//   (ArrowUp/Down, Home/End, ArrowRight: 접힌 것이면 펴고 펴진 것이면 첫 자식, ArrowLeft: 펴진 것이면 접고 아니면 부모) → {focusId, expand?, collapse?}
// role="tree"/"treeitem", aria-expanded·aria-selected·aria-level, roving tabindex.

// DataList — 이름과 값의 목록(에셋의 사실, 기록의 상세). <dl>.
interface DataListItem { label: ReactNode; value: ReactNode }
interface DataListProps { items: readonly DataListItem[]; layout?: "row" | "stack"; className?: string | undefined }  // row: 이름 왼쪽(고정 폭), 값 오른쪽

// Spinner — 돌아가는 고리. role="status", 이름은 label(기본 strings.spinner.loading).
interface SpinnerProps { size?: 14 | 16 | 20; label?: string; className?: string | undefined }
// ProgressBar — 진행 막대. value가 없으면 흐르는(indeterminate) 막대. role="progressbar".
interface ProgressBarProps { value?: number | undefined; label: string; tone?: "default" | "success" | "error"; className?: string | undefined }  // value는 0~1
// prefers-reduced-motion이면 움직임을 멈춘다.

// EmptyState — 지휘 세션이 만들었다(본보기). packages/ui-kit/src/client/EmptyState.tsx
```

## 견본

`packages/ui-kit-showcase/src/client/`:

- `Showcase.tsx`(지휘 세션): 제목, 라이트·다크 버튼(`data-cs-kit-scheme="light|dark"`), 묶음 셋.
- `ShowcaseSection.tsx`(지휘 세션): 구역 하나의 틀. `<ShowcaseSection name="select" title="Select">` → `data-cs-kit-section="select"`.
- `sections/Forms.tsx`(A), `sections/Choice.tsx`(B), `sections/Data.tsx`(C): 묶음마다 부품을 상태와 함께 그린다. 부품마다 구역 하나, 구역 안에 그 부품의 대표 상태(기본, 비활성, 오류, 긴 내용)와 지금 값을 글로 찍는 요소(`data-cs-kit-value="<이름>"`)를 둔다. 조합 시험이 그 글로 동작을 단언한다.
- 견본의 글은 `strings.ts`의 자기 묶음 칸(`forms`, `choice`, `data`)에 둔다.

## 시험

- 단위(`pnpm test`): `cx`, `number-field`, `tags`, `select`, `table`, `tree`.
- 조합(`pnpm test:integration`): `ui-kit.test.ts`(견본이 패치로 실린다, 스타일 태그, 테마 전환, 콘솔 0건 — 지휘 세션), `ui-kit-forms.test.ts`(A), `ui-kit-choice.test.ts`(B), `ui-kit-data.test.ts`(C). 묶음마다 부품을 실제로 조작해(`fill`, 키보드, 클릭) `data-cs-kit-value`가 바뀌는 것을 보고, 끝에 `session.issues`가 빈 것을 본다. 틀은 `tests/integration/kit-rig.ts`.

## 분담

| 묶음 | 등급 | 쓰는 파일 |
| --- | --- | --- |
| 지휘 | 최상위 | 패키지 골격, `index.ts`, `strings.ts`의 틀, `cx`, `EmptyState`, 견본의 틀, `kit-rig.ts`, `ui-kit.test.ts`, `center-view.ts`, 문서 |
| A 입력 | 표준 | `Field`, `TextArea`, `NumberField`+`number-field`, `Slider`, `TagInput`+`tags`, `sections/Forms.tsx`, `ui-kit-forms.test.ts` |
| B 고르기와 동작 | 표준 | `Select`+`select`, `IconButton`, `ConfirmDialog`, `sections/Choice.tsx`, `ui-kit-choice.test.ts` |
| C 보여 주기 | 표준 | `Card`, `Section`, `Table`+`table`, `Tree`+`tree`, `DataList`, `Spinner`, `ProgressBar`, `sections/Data.tsx`, `ui-kit-data.test.ts` |

`index.ts`(내보내기)와 두 `strings.ts`는 지휘 세션이 틀을 먼저 만든다. 묶음은 `strings.ts`에서 자기 칸만 고친다.

## 결과 (2026-11-29)

- 만든 것은 계획대로다: 부품 열여섯(본보기 `EmptyState` 포함), 순수 모듈 여섯(`cx`, `number-field`, `tags`, `select`, `table`, `tree`), 견본 플러그인, 조합 시험 넷, `docs/DESIGN.md`.
- 계획과 달라진 곳:
  - 견본의 패치 행은 패키지 이름이 아니라 **호스트 진입점의 파일 경로**다. `--patch`의 행은 패키지 이름을 프로필에서 찾아서, 프로필에 설치하지 않은 워크스페이스 패키지는 실리지 않았다(띄워 확인). 경로로 이름 붙이면 브라우저 절반까지 실린다. 패치 파일은 `packages/ui-kit-showcase/showcase.patch.yml`이고 개발자와 조합 시험이 같은 파일을 쓴다.
  - 부품마다 뿌리(또는 방아쇠)가 `data-*`를 받게 했다: `Select`·`IconButton`·`NumberField`·`Slider`·`TagInput`·`Table`·`Tree`·`DataList`·`Spinner`·`ProgressBar`는 `data-${string}` 색인 서명으로, `Field`·`Card`·`Section`은 HTML 속성으로.
  - `Select`의 검색은 dsh `Menu`의 `children`에 입력과 `MenuItemButton` 행을 넣어 만들었다(`MenuSurface`로 따로 만들지 않았다). `select.ts`의 `menuEntries`는 dsh 타입이 아니라 자체 타입(`SelectEntry`)을 돌려준다(순수 모듈이 dsh에 기대지 않게).
  - `Field`는 `htmlFor`가 없으면 `<label>`이 조작부를 감싼다. `TagInput`은 `max`에 닿으면 입력이 읽기 전용이 된다.
  - `index.ts`는 `SortValue` 타입도 내보낸다. `moveFocus`·`decimalPlaces`·`menuEntries`는 내보내지 않았다(부품 안에서만 쓴다).
- 확인: `pnpm check`(단위 시험 2,025개)와 조합 시험 통과. 견본을 띄워 라이트·다크의 스크린샷을 한 번 봤다(확인 환경에 한국어 글꼴이 없어 글자는 네모로 나온다. 모양만 봤다).
- 확인하지 못한 것: hover의 모양, 고정된 머리 줄이 스크롤 안에서 붙는 것, `prefers-reduced-motion`, Firefox·Safari에서의 `Slider` 모양.

## 완료 기준

- `pnpm check`와 `pnpm test:integration` 통과.
- 견본이 라이트·다크에서 콘솔 오류·경고 0건.
- `docs/DESIGN.md`에 토큰, 부품마다의 props와 사용 예, 견본 띄우는 법.
