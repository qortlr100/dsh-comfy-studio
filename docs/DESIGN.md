# 디자인 — 토큰, 부품, 쓰는 법

우리 화면을 그리는 재료와 규칙이다(3-1, 2026-11-29). 화면은 React 18 컴포넌트, dsh 기본 부품, 자체 부품(`@cs/ui-kit`), dsh 색 토큰으로 그린다. UI 라이브러리와 Tailwind는 쓰지 않는다(`AGENTS.md` "꼭 지킬 것").

- dsh 쪽 사실(슬롯, 기본 부품, 테마)은 `docs/DSH.md` "그릴 재료"에 있다.
- 코드를 쓰는 모양(파일 이름, `strings.ts`, `data-cs-*`)은 `docs/CONVENTIONS.md` "브라우저 절반"에 있다.
- 값의 기준은 dsh 0.2.2-rc.5다. 업스트림의 규칙 문서는 `docs/web-styling.md`(스타일)와 `docs/ui-radius.md`(모서리)다(**소스 확인**, 2026-11-29). dsh 버전을 올리면 이 문서의 토큰 이름을 다시 본다.

## 고르는 순서

1. **dsh 기본 부품에 있으면 그것을 쓴다**(`@deepseek-ai/dsh-client-ui-primitives`. 공유 모듈이라 값으로 가져온다): `Button`, `Input`, `Checkbox`, `Switch`, `SegmentedControl`, `SegmentedTabs`, `Modal`, `Menu`, `Tooltip`, `HoverCard`, `Toast`, `ImageLightbox`, `Tag`, `Pill`, `StateDot`, `MarkdownText`, `CodeBlock`, `JsonTree`, 아이콘.
2. **없으면 `@cs/ui-kit`의 부품을 쓴다**(아래 "부품").
3. **둘 다 없으면 `@cs/ui-kit`에 더한다.** 화면 패키지 안에 같은 일을 하는 부품을 따로 만들지 않는다. 더할 때는 견본에 구역을 더하고 이 문서의 표에 줄을 더한다.

## 토큰

색은 전부 dsh의 의미 토큰(`--dsw-alias-*`)으로 쓴다. 색 값을 직접 적지 않고, 라이트와 다크를 따로 손대지 않는다(테마가 토큰 값을 바꾼다. **띄워 확인**: 견본의 조합 시험이 테마를 바꿔 글자색이 따라 바뀌는 것을 본다).

| 쓰임 | 토큰 |
| --- | --- |
| 글자 | `label-primary`(본문), `label-secondary`(덜 강조), `label-tertiary`(보조, 설명), `label-dimmed`(자리 표시), `label-primary-foreground`(채운 버튼 위) |
| 바탕 | `bg-base`(화면), `bg-layer-1`(입력), `bg-layer-2`(카드), `bg-layer-3`(카드 안의 묶음), `bg-skeleton`(자리 채움), `bg-mask-1`~`-3`(이미지 위 덮개) |
| 테두리 | `border-l4`(가장 옅다. 입력·카드·구분선), `border-l3`, `border-l2`, `border-l1`, `border-selected` |
| 상호작용 | `interactive-bg-hover`, `interactive-bg-active`, `interactive-bg-hover-danger` |
| 상태 | `state-business-primary`(포커스·선택·진행), `state-success-primary`, `state-warn-primary`, `state-error-primary`, `state-idle-primary` |
| 그 밖 | `brand-primary`, `link`, `button-primary-fill`·`-hover`, `card-fill`·`-hover` |

색이 아닌 값:

| 무엇 | 값 |
| --- | --- |
| 모서리 | `--dsw-radius-xs` 4px(H20 미만: 키캡, 작은 표시) / `-sm` 8px(H20~28: 작은 버튼, 칩) / `-md` 12px(H32~40: 입력, 버튼, 행) / `-lg` 16px(묶음, 미리 보기 카드) / `-xl` 20px(독립된 카드) / `-panel` 28px(대화상자, 패널). 원과 캡슐(`50%`, `999px`)에는 같은 규칙에 `corner-shape: round`를 같이 쓴다 |
| 테두리 두께 | 중립 테두리와 구분선은 `0.5px`. 상태 색 테두리와 점선은 `1px` |
| 떠 있는 면 | `border: 0` + `box-shadow: var(--dsw-elevation-panel)`(메뉴, 팝오버) 또는 `--dsw-elevation-prominent`. 중립 테두리와 같이 쓰지 않는다. 메뉴류는 dsh `Menu`나 `MenuSurface`로 그린다 |
| 높이 | 입력 32, 버튼·셀렉트 `md` 36 / `sm` 28, 표의 행 36(촘촘하면 28) |
| 글자 | 본문 14/22, 보조 12/18, 구역 제목 16/24(600). 굵기는 400·500·600 |
| 간격 | 4의 배수: 4, 8, 12, 16, 24, 32 |

dsh의 전역 규칙이 우리 요소에도 걸린다: 모서리의 superellipse 곡선(`corner-shape`), `:focus-visible`의 외곽선. 가리지 않는다.

## 스타일 규칙

- CSS Modules(`<모듈>.module.css`)만 쓴다. 우리 클래스에만 건다. 맨 요소 선택자, 전역 리셋, `!important`를 넣지 않는다(dsh 내부에 기대는 장치는 예외이고 셸의 `chrome.module.css` 한 곳에만 있다).
- `:hover`는 `@media (hover: hover)` 안에 둔다. 선택·펼침·눌림·키보드 포커스의 모양은 그 밖에 두고, hover로만 보이던 행 동작 버튼은 `@media (hover: none), (pointer: coarse)`에서 늘 보인다.
- `@media (pointer: coarse)`에서는 글자 입력(`input`, `textarea`)을 `16px` 이상으로 두어 iOS Safari 자동 확대를 막고, 좁은 화면(`@media (max-width: 767px)`)과 터치 대상 크기를 맞춘다.
- 입력을 감싼 요소는 `:focus-within`에서 테두리를 `state-business-primary`로 바꾼다(dsh `Input`과 같다).
- 인라인 스타일은 그 부품의 지역 커스텀 속성 값을 넘길 때만 쓴다(`style={{ "--cs-slider-fill": "40%" }}`). 지역 커스텀 속성의 이름은 `--cs-<부품>-<이름>`이다.
- 움직임은 `@media (prefers-reduced-motion: reduce)`에서 멈춘다.
- 클래스 이름 잇기는 `cx()`(`@cs/ui-kit`)로 한다.

## 부품 — `@cs/ui-kit`

`packages/ui-kit`. 라이브러리이고 플러그인이 아니다: `dsh.client`도 번들 행도 없다. 화면 패키지가 `devDependencies`에 `"@cs/ui-kit": "workspace:*"`로 넣고 가져오면, 쓴 부품과 그 CSS만 그 패키지의 브라우저 번들에 같이 실린다(`sideEffects: false`). CSS는 쓰는 패키지마다 그 패키지 이름으로 따로 실린다(**띄워 확인**, 2026-11-29: 견본의 `<style data-plugin="@cs/ui-kit-showcase">`).

```tsx
import { Field, Select } from "@cs/ui-kit";
import { strings } from "./strings.ts";

<Field label={strings.server} htmlFor="cs-run-server">
  <Select id="cs-run-server" value={server} options={servers} onChange={setServer} fullWidth />
</Field>;
```

부품이 지키는 것: `ctx`·슬롯·`fetch`를 모른다. 값과 `onChange`를 받는 제어 컴포넌트다. 뿌리 요소가 `data-*`를 받는다(시험이 `data-cs-*`로 잡는다). 부품이 스스로 내는 글(자리 표시, 접근성 이름)은 `packages/ui-kit/src/client/strings.ts`의 한국어 기본값이고 props로 바꾼다.

### 입력

| 부품 | 하는 일 | 주요 props |
| --- | --- | --- |
| `Field` | 이름표 + 조작부 + 도움말이나 오류 | `label`, `htmlFor`, `hint`, `error`, `required`, `layout`(`stack`·`row`) |
| `TextArea` | 여러 줄 입력. 네이티브 `textarea`의 속성을 그대로 받는다 | `invalid`, `mono`, `autoGrow`, `maxRows` |
| `NumberField` | 숫자 입력. 글자로 받아 blur·Enter에서 확정한다 | `value`(`number \| null`), `onChange`, `min`, `max`, `step`, `integer`, `allowEmpty` |
| `Slider` | 범위 입력(네이티브 `range`) | `value`, `onChange`, `min`, `max`, `step`, `showValue`, `format` |
| `TagInput` | 태그 칩 입력 | `value`(`string[]`), `onChange`, `suggestions`, `max` |

한 줄 입력은 dsh `Input`, 켜고 끄기는 dsh `Switch`·`Checkbox`를 쓴다.

### 고르기와 동작

| 부품 | 하는 일 | 주요 props |
| --- | --- | --- |
| `Select` | 하나 고르기. dsh `Menu` 위에 만든 드롭다운이고 선택지가 많으면 검색 입력이 붙는다 | `value`, `onChange`, `options`(`{value, label, description?, disabled?, group?}`), `placeholder`, `searchable`, `size`, `fullWidth`, `invalid` |
| `IconButton` | 글자 없는 버튼(이름은 필수다. 툴팁으로도 보인다) | `icon`, `label`, `onClick`, `variant`, `size`, `pressed` |
| `ConfirmDialog` | 되돌리기 어려운 일의 확인(dsh `Modal`) | `open`, `title`, `description`, `confirmLabel`, `danger`, `busy`, `onConfirm`, `onCancel` |
| `CiteButton` | 상세 화면에서 채팅 입력창에 `@[이름](cs:<종류>/<id>)` 인용을 넣는 버튼(7-1) | `onCite`, `label`, `disabled`, `className`, `data-*` |

둘에서 넷 사이의 선택은 dsh `SegmentedControl`, 그 밖의 메뉴는 dsh `Menu`를 쓴다.

### 보여 주기

| 부품 | 하는 일 | 주요 props |
| --- | --- | --- |
| `Card`, `CardHeader` | 독립된 내용 한 덩어리 | `padding`, `interactive`, `selected` / `title`, `description`, `actions` |
| `Section` | 화면 안의 제목 있는 구역 | `title`, `description`, `actions` |
| `Table` | 표. 정렬은 제어 값이고 부르는 쪽이 `sortRows`로 정렬한다 | `columns`(`{id, header, cell, width?, align?, sortable?}`), `rows`, `rowKey`, `sort`, `onSortChange`, `selectedKey`, `onRowClick`, `dense`, `empty` |
| `Tree` | 접고 펴는 나무(폴더) | `nodes`(`{id, label, icon?, count?, children?}`), `selectedId`, `onSelect`, `expandedIds`, `onExpandedChange`, `renderActions` |
| `DataList` | 이름과 값의 목록 | `items`(`{label, value}`), `layout` |
| `Spinner` | 돌아가는 고리 | `size`, `label` |
| `ProgressBar` | 진행 막대. `value`가 없으면 흐르는 막대 | `value`(0~1), `label`, `tone` |
| `EmptyState` | 내용이 없는 자리의 안내 | `title`, `description`, `icon`, `action`, `variant`(`page`·`inline`) |
| `MediaThumb` | 에셋의 미리 보기 타일. 썸네일이 없거나 못 읽으면 종류의 아이콘 | `kind`(`image`·`video`·`audio`·`file`), `src`, `alt`, `ratio`, `fit`, `durationSec`, `badge`, `corner`, `selected`, `onClick` |
| `MediaPickerDialog` | 에셋을 골라 돌려주는 창(3-6). 검색 칸과 `MediaThumb` 타일의 격자 | `open`, `title`, `items`(`{id, name, kind, thumbUrl, durationSec?}`), `multiple`, `max`, `confirmLabel`, `onPick(ids)`, `onClose` |

상태 표시는 dsh `Tag`(`tone`: `success`·`info`·`warning`·`danger`·`neutral`)와 `StateDot`를 쓴다.

### 부품의 동작

견본의 조합 시험이 보는 동작이다(**띄워 확인**, 2026-11-29). 모양(hover, 말줄임, 고정된 머리 줄)은 견본을 띄워 눈으로 본다.

- **`Field`**: `htmlFor`를 주면 이름표가 `<label htmlFor>`이고, 없으면 `<label>`이 조작부를 감싼다. `error`가 있으면 `hint` 자리에 `role="alert"`로 나온다. `layout="row"`의 이름표 폭은 `--cs-field-label-width`(기본 120px)이고, `< 768px`(`max-width: 767px`)에서는 세로로 쌓인다. `@media (pointer: coarse)`에서는 안의 텍스트 입력(`checkbox`·`radio`·`range` 밖)과 `textarea`를 `16px`로 둔다.
- **`TextArea`**: `rows` 기본 3. `autoGrow`는 값이 바뀔 때마다 높이를 재고 `maxRows`(기본 12)를 넘으면 안에서 스크롤한다. `mono`는 고정폭 12/18이다. `@media (pointer: coarse)`에서는 `16px / 24px`다.
- **`NumberField`**: 치는 동안은 초안이고 Enter나 blur에서 확정한다(범위에 맞추고 `integer`면 반올림). 값이 바뀔 때만 `onChange`가 온다. 읽을 수 없는 초안(`-`)은 버리고 앞의 값으로 돌아간다. 비우면 `allowEmpty`일 때만 `null`이다. Escape는 초안을 버린다. ↑↓와 스테퍼 버튼은 `step`만큼, Shift를 누르면 10배 움직이고 바로 `onChange`가 온다(0.1 + 0.2는 0.3이다). 폭은 120px(`max-width: 100%`)이고 `@media (pointer: coarse)`에서는 입력 글자를 `16px`로 둔다.
- **`Slider`**: 네이티브 `range`라 화살표·Home·End가 된다. 채운 구간은 `--cs-slider-fill`이다.
- **`TagInput`**: `min-width: min(240px, 100%)`와 `max-width: 100%`로 좁은 칸에서도 넘치지 않는다. Enter와 쉼표가 태그를 더한다(붙여 넣은 `a, b, c`는 a와 b를 더하고 c를 초안으로 남긴다). 빈 입력에서 Backspace가 마지막 태그를 뺀다. blur에서는 더하지 않는다. 대소문자만 다른 태그는 겹친 것으로 본다. `max`에 닿으면 입력이 읽기 전용이 된다(Backspace는 된다). `suggestions`는 dsh `Menu`로 뜨고, 이미 있는 것과 친 글자가 없는 것은 빠진다. 한글 조합 중의 Enter는 무시한다. 칩에 `data-cs-tag="<태그>"`, 지우는 버튼에 `data-cs-tag-remove`가 있다. `@media (pointer: coarse)`에서는 입력 `16px`, 지우는 버튼을 `20×20`으로 키운다.
- **`Select`**: 방아쇠 버튼에 `aria-haspopup="listbox"`와 `aria-expanded`가 있고 `data-*`는 그 버튼에 붙는다. 메뉴는 dsh `Menu`라 ↑↓·Enter·Escape·바깥 누르기가 그것의 동작이고(`max-height: min(360px, 60dvh)`), 닫히면 포커스가 방아쇠로 돌아온다. dsh `Modal` 안에서도 열린다. 검색이 붙으면(선택지가 8개를 넘거나 `searchable`) 입력이 맨 위에 고정되고(`@media (pointer: coarse)`에서는 `16px`) `label`과 `value`를 대소문자 없이 거른다. 입력에서 Enter는 첫 선택지를 고른다. 검색어는 열 때마다 비어 있다. 같은 `group`이 이어지면 머리 줄이 생긴다. 선택지의 `description`은 메뉴의 둘째 줄이다.
- **`IconButton`**: `label`이 `aria-label`이자 툴팁이다. `pressed`를 주면 `aria-pressed`와 눌린 바탕이 된다.
- **`CiteButton`**: dsh `Button`(`variant="outline"`, `size="sm"`) 위에 만든 공용 인용 버튼이다. 기본 글은 `"채팅에 인용"`(`strings.citeInChat`)이고 `data-*` 속성을 버튼에 그대로 붙인다(**띄워 확인**, 2026-12-03).
- **`ConfirmDialog`**: 위험한 확인(`danger`)은 취소 버튼에, 그 밖은 확인 버튼에 처음 포커스가 간다. Escape와 바깥 누르기는 `onCancel`이다. `busy`인 동안 확인 버튼이 막힌다.
- **`Card`**: `interactive`면 `role="button"`·`tabIndex=0`이고 Enter와 Space가 누른다(카드 안의 조작부에서 친 키는 아니다). `selected`는 테두리 색만 바꾼다.
- **`Table`**: 뿌리는 스크롤하는 `div`이고 그 안이 `<table>`이다(`table-layout: fixed`, 긴 칸은 말줄임). 머리 줄은 그 스크롤 안에서 고정되므로 머리 줄을 고정하려면 부르는 쪽이 뿌리의 높이를 정한다. 정렬되는 열의 `<th>`에 `aria-sort`가 있다. `onRowClick`을 주면 행이 눌리고 행에 포커스가 있을 때 Enter가 된다. 행에 `data-cs-table-row="<열쇠>"`, 머리 칸에 `data-cs-table-column="<id>"`가 있다. `sortRows`는 빈 값(`null`, `undefined`, `NaN`)을 어느 방향에서든 뒤에 두고, 같은 값은 받은 순서를 지킨다.
- **`Tree`**: 탭 순서에는 행 하나만 있다(roving tabindex). ↑↓·Home·End는 비활성 행을 건너뛴다. →는 접힌 것을 펴고 펴진 것이면 첫 자식으로, ←는 펴진 것을 접고 아니면 부모로 간다. Enter와 Space가 고른다. 화살표(`data-cs-tree-toggle`)는 접고 펴기만 하고 고르지 않는다. 행을 누르면 고르기만 하고 펴지 않는다. `renderActions`의 내용은 hover·포커스나 `@media (hover: none), (pointer: coarse)`일 때 보인다. `@media (pointer: coarse)`에서는 행 높이를 `34px`, 토글을 `24×24`로 키운다. `expandedIds`를 주면 제어 모드다. 행에 `data-cs-tree-id="<id>"`가 있다.
- **`ProgressBar`**: `value`는 0~1로 맞추고 `aria-valuenow`는 백분율이다. `value`가 없으면 흐르는 막대이고 `aria-valuenow`가 없다.
- **`MediaThumb`**: API를 모른다(주소는 쓰는 쪽이 준다). 이미지는 `loading="lazy"`로 읽고, 읽지 못하면 그 `src`를 기억해 종류의 아이콘으로 바꾼다(`src`가 바뀌면 다시 읽는다). dsh에 이미지·오디오 아이콘이 없어 `FileTypeIcon`과 재생·마이크 아이콘이 대신한다. `onClick`을 주면 버튼이 된다(`role="button"`, `aria-pressed`는 `selected`, Enter·Space는 타일 자신에 포커스가 있을 때만). `corner`에 넣은 것(체크박스 등)의 클릭과 키는 타일로 올라가지 않는다. 고른 표시는 안쪽 `outline`이라 자리를 밀지 않는다. 길이 배지는 영상·오디오에만 뜬다. 시험 손잡이는 `data-cs-media-placeholder="<종류>"`, `data-cs-media-duration`이다.
- **`MediaPickerDialog`**: API를 모른다(고를 것의 목록은 쓰는 쪽이 준다). 열 때마다 새로 올라와 앞서 고른 것이 남지 않는다. 하나 고르기에서는 새로 고른 것이 앞의 것을 바꾸고, 여럿 고르기에서는 `max`에 닿으면 더 고르지 못한다. 확인을 눌러야 `onPick`이 불린다.
- **`EmptyState`는 `data-*` 속성을 넘기지 않는다.** 시험의 손잡이는 감싸는 요소에 단다.
- **`NumberField`는 `data-*` 속성을 뿌리 요소에 단다.** 시험은 그 안의 `input`을 채우고 Enter로 값을 넣는다. dsh의 `SegmentedControl`은 항목마다 DOM id `<id>-<값>`을 준다.
- **`Spinner`**: `role="status"`이고 이름은 `label`(기본 "불러오는 중")이다. 기본 크기는 16이다.
- **`DataList`**: `<dl>`이다. `row`의 이름 폭은 `--cs-data-list-label-width`(기본 96px)다.

dsh `Menu` 위에 부품을 만들 때 알 것(**소스 확인**: 업스트림 `packages/client/ui-primitives/src/Menu.tsx`, **띄워 확인**: `Select`와 `TagInput`):

- `items`(데이터 행) 뒤에 `children`을 같은 목록 안에 그린다. `children`의 행은 `MenuItemButton`이어야 화살표 이동에 든다. 입력 같은 다른 요소를 넣어도 되지만 화살표 이동은 그것을 건너뛴다.
- 선택 표시(체크)는 `items`의 행에만 붙는다(`selectedId`). `MenuItemButton`에는 선택 모양이 없어 `Select`의 검색 모드는 체크를 직접 그린다.
- `portal`로 띄울 때는 방아쇠를 `anchor`에, 같은 요소의 ref를 `anchorRef`에 준다. 목록은 `Modal`보다 위에 뜬다.
- `Menu`의 뿌리는 `inline-flex`인 `span`이고 속성을 받지 않는다. 폭을 채우려면 `className`으로 바꾸고, `data-*`는 방아쇠에 붙인다.
- 내용의 역할은 `menu`·`menuitem`이다. `Select`의 방아쇠가 말하는 `listbox`와 어긋난다(알고 둔 것이다).

### 순수 함수

부품의 계산은 React 밖의 모듈에 있고 단위 시험이 있다. 화면이 같이 쓴다.

| 함수 | 하는 일 |
| --- | --- |
| `cx(...names)` | 클래스 이름을 잇는다 |
| `parseNumber`, `clampNumber`, `stepNumber` | 숫자 입력의 읽기, 범위 맞추기, 한 칸 움직이기(소수 오차 없이) |
| `normalizeTag`, `addTag`, `removeTag` | 태그 다듬기, 대소문자 없이 겹치지 않게 더하기, 빼기 |
| `filterOptions` | 선택지를 낱말로 거르기 |
| `nextSort`, `sortRows` | 표의 정렬 값 바꾸기, 행 정렬(숫자는 수로, 글자는 한국어 순서로, 빈 값은 뒤로) |
| `flattenTree` | 나무를 보이는 행의 목록으로 |
| `formatBytes`, `formatDuration`, `formatDimensions` | 용량(`1.5 KB`, 1024 기준), 길이(`1:05`, `1:02:03`), 크기(`1024 × 768`). 값이 없으면 빈 글 |
| `formatDateTime`, `formatRelativeTime` | 때를 `2026-11-29 14:05`(이 장비의 시간대)로, 또는 지금에서 본 거리로(`방금`, `5분 전`, `어제`, 이레가 넘으면 날짜). 로케일 데이터를 쓰지 않아 어느 장비에서나 같다 |

## 화면 패키지가 프로젝트 틀에 꽂는 법

셸이 선언한 슬롯 `cs.center.view`에 등록한다. 슬롯 이름, 받는 props, 슬롯의 타입은 `@cs/ui-shell/center-view`에 있다(상수는 그 화면 패키지의 브라우저 번들에 같이 실린다. 셸을 런타임에 부르지 않는다).

```ts
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";

ctx.slots.inject(CENTER_VIEW_SLOT, () =>
  ctx.slots.register(
    { name: CENTER_VIEW_SLOT, id: "cs-gallery", order: 10, label: () => strings.viewLabel },
    Gallery, // props: PropsRuntime<"cs.center.view"> = { projectId, sessionId, … }
  ),
);
```

화면 패키지의 `devDependencies`에 `"@cs/ui-shell": "workspace:*"`를 둔다(타입과 상수만 읽는다).

프로젝트의 상태와 화면용 API는 셸의 서비스로 받는다: 진입점의 `inject`에 `"csShell"`을 적고, 등록의 `inject`로 동작 함수와 `hooks: { project: ctx.csShell.project }`를 넘기면 컴포넌트가 `useProject(selector)`로 읽는다(`docs/ARCHITECTURE.md` "화면이 프로젝트를 읽고 바꾸는 길". 본보기는 `packages/ui-gallery/src/client/index.ts`). 가운데는 채팅 패널이 펴져 있으면 좁다(400~550px쯤): 고정 폭의 칸은 화면 자신의 폭을 보는 `@container` 쿼리로 접는다.

## 견본

`packages/ui-kit-showcase`(`@cs/ui-kit-showcase`)는 부품 전부를 상태별로 그리는 프로젝트 화면 하나다. **번들에 없다.** 개발할 때와 조합 시험에서만 패치로 싣는다.

```sh
pnpm dsh:start --patch packages/ui-kit-showcase/showcase.patch.yml
```

프로젝트를 열면 위쪽 줄의 화면 탭에 "부품"이 생긴다. 라이트·다크 버튼으로 두 테마를 본다. dsh의 설정 화면(사이드바 아래의 계정 버튼 → Settings)에는 "부품 견본" 절이 생긴다: dsh의 설정 부품(`SettingsForm`, 값 칸, 비밀 칸)을 우리 설정 화면이 쓸 모양으로 그린 것이고 아무것도 저장하지 않는다(3-5의 준비). dsh를 띄워 둔 채 `pnpm build`를 다시 돌리면 새로고침 없이 바뀐다.

- 패치의 행은 견본의 호스트 진입점을 **파일 경로**로 가리킨다. `--patch`의 행은 패키지 이름을 프로필에서 찾는데 견본은 프로필에 설치돼 있지 않다. 경로로 실은 플러그인도 브라우저 절반까지 실린다(**띄워 확인**, 2026-11-29. `docs/DSH.md` "얹는 방법").
- 구역마다 `data-cs-kit-section="<부품>"`, 조작하는 표본에 `data-cs-kit-sample`, 지금 값을 찍는 글에 `data-cs-kit-value`가 있다. 조합 시험(`tests/integration/ui-kit*.test.ts`, 틀은 `kit-rig.ts`)이 부품을 실제로 조작하고 그 글과 콘솔 오류 0건을 본다.
- 부품을 더하거나 고치면 견본의 구역과 조합 시험을 같이 고친다.

## 마크와 이름

제품 이름은 ComfyStudio, 마크는 둥근 사각형 안의 글자 C다(사용자가 정함, 2026-11-28. `packages/ui-shell/src/client/Brand.tsx`). 3-1에서 다시 봤고 그대로 둔다. 브라우저 탭 제목과 파비콘도 우리 것이다(2026-11-30. 탭 제목은 `ComfyStudio` 또는 `<프로젝트 이름> — ComfyStudio`, 파비콘은 같은 마크를 색을 박은 SVG로 그린 것이다. `packages/ui-shell/src/client/mark.ts`, 장치는 `docs/DSH.md` "dsh 내부에 기대는 장치").
