# 단계 계획 2-3e — 캐릭터

2-3(기능 컴포넌트)의 다섯째 갈래다. 프로젝트의 캐릭터(프로필과 레퍼런스 이미지)를 맡는 기능 컴포넌트 `@cs/character`를 만든다. 기존 앱의 동작이 본이고 코드와 도구 설명문은 옮기지 않는다(사용자가 정함, 2026-11-28).

## 이미 정해진 것

- 캐릭터는 프로젝트의 기록이다(프로젝트마다 따로). 다른 프로젝트의 것을 복사해 오는 연산을 둔다(사용자: "프리셋만 전역", 2026-11-28). 기존 앱의 "프로젝트에 연결"은 없어진다.
- 에이전트는 캐릭터 프로필을 직접 쓰지 않는다. 제안하고 사용자가 승인한다(사용자: "제안 기록 + 승인"). 에이전트는 아무것도 직접 지우지 않는다.

## 데이터

조각 `char`(컴포넌트 열쇠 `char`):

```ts
interface CharSlice {
  items: Record<string, CharacterItem>; // 열쇠는 만든 기록의 id
  roles: CharacterRole[];               // 레퍼런스 역할의 낱말(순서가 있다)
}
interface CharacterItem {
  id: string;
  name: string;            // 프로젝트 안에서 대소문자 무시하고 하나
  summary: string;         // 한 줄
  appearance: string; personality: string; background: string; speech_style: string; restrictions: string;
  prompt_tags: string[]; negative_tags: string[];
  notes: string;           // Markdown
  portrait: AssetId | null;
  references: CharacterReference[]; // 순서가 있다. 역할 안의 순서는 이 배열의 순서다
  created_at: string; updated_at: string;
  copied_from?: { project: string; character: string };
}
interface CharacterReference { asset: AssetId; role: string; note: string }
interface CharacterRole { key: string; label: string }
```

- 글 칸은 빈 문자열이 "없음"이다. 태그는 다듬고 빈 것을 버리고 처음 것만 남긴다(대소문자는 그대로 둔다: 프롬프트 문법이 구분한다).
- 한도(`CHAR_LIMITS`): 이름 60, 한 줄 소개 200, 글 칸 4,000, 메모 20,000, 태그 60개·태그 하나 60자, 역할 열쇠 32·라벨 40·역할 40개, 레퍼런스 메모 200, 한 번에 더하는 레퍼런스 12장, 캐릭터 하나의 레퍼런스 200장, 프로젝트의 캐릭터 200.
- 역할의 기본값은 여섯이다(`closeup` 클로즈업, `bust` 버스트샷, `full` 전신, `sheet` 캐릭터 시트, `outfit` 의상, `expression` 표정). 열쇠는 다듬는다(소문자, 빈칸은 `-`, 글자·숫자·`_`·`-`만). 모르는 역할로 레퍼런스를 더하면 역할이 생긴다. 역할을 지워도 그 역할의 레퍼런스는 열쇠를 가진 채 남는다.
- 에셋 하나는 캐릭터 하나에서 역할 하나다. 다른 역할로 다시 더하면 옮겨진다(그 역할의 끝으로).
- 레퍼런스와 대표 이미지는 이미지 에셋만 된다.
- 리듀서의 `mentions`가 대표 이미지와 레퍼런스의 에셋을 낸다(보류된 파일을 치울 때 남길 것. 2-3b의 장치).
- 프로필의 버전은 따로 두지 않는다. 프로젝트의 히스토리가 그것이다(실행 취소).

## 연산

| 연산 | 에이전트가 부르면 | 파라미터 → 하는 일 |
| --- | --- | --- |
| `char.create` | 제안 | `name`, 프로필 칸(선택) → 캐릭터를 만든다 |
| `char.update` | 제안 | `character`, `changes`(칸마다 통째로 바꾼다. `portrait`는 입력 `portrait`로 주거나 `clear_portrait`) → 프로필을 바꾼다 |
| `char.add_references` | 바로 실행 | `character`, `role`, `note?`, 입력 `image`(1~12) → 레퍼런스로 더한다(이미 있으면 역할을 옮긴다) |
| `char.remove_reference` | 제안 | `character`, 입력 `image` → 레퍼런스에서 뺀다(에셋은 남는다) |
| `char.set_reference` | 도구 없음 | `character`, 입력 `image`, `role?`, `note?`, `position?` → 역할·메모·순서를 바꾼다 |
| `char.set_roles` | 도구 없음 | `roles: [{key?, label}]` → 역할 목록을 통째로 정한다(이름 바꾸기, 순서, 더하기, 지우기) |
| `char.copy` | 도구 없음 | `from_project`, `character`, `name?` → 다른 프로젝트의 캐릭터를 프로필·대표 이미지·레퍼런스와 함께 복사한다 |
| `char.delete` | 도구 없음 | `character` → 캐릭터를 지운다(에셋은 남는다) |
| `char.list` | 읽기 | `query?` → 이름, id, 한 줄 소개, 역할별 레퍼런스 수, 그리고 역할 목록 |
| `char.get` | 읽기 | `character`(id나 이름) → 프로필 전체, 대표 이미지, 역할별 레퍼런스(에셋 id, 파일 이름, 메모) |

- 캐릭터는 id나 이름(대소문자 무시, 전체 일치)으로 가리킨다. 프로젝트에 캐릭터가 하나면 생략해도 된다.
- **제안한 뒤에 사용자가 고친 칸은 덮어쓰지 않는다**(기존 규칙). 제안이 써질 때 바꾸려는 칸의 그때 값(`base`)이 제안의 파라미터에 같이 실리고, 승인으로 실행될 때 지금 값이 `base`와 다른 칸은 건너뛴다(기록의 `report.skipped`). 전부 건너뛰게 되면 실행을 거절한다(제안은 대기로 남고 사용자가 거절한다).
- 제안할 때 지금 값과 같은 칸은 뺀다. 남는 것이 없으면 거절한다. 이름이 다른 캐릭터와 겹치면 제안할 때와 실행할 때 둘 다 거절한다.
- 에이전트의 `char.add_references`는 사용자가 고른 이미지에만 쓴다(검토하지 않은 출력을 넣지 않는다)는 것은 도구 설명이 말한다. 코드로 막지는 않는다.

## 프로젝트 계층에 더하는 것

- **`OperationSpec.proposed?(params, state)`**: 이 연산의 제안이 저장할 파라미터를 돌려준다(없으면 받은 그대로). `ctx.csProject.propose`가 파라미터를 검사한 뒤, `precondition` 전에 부른다. 돌려준 값은 연산의 스키마로 다시 검사한다. 캐릭터가 `base`를 싣는 데 쓰고, 채팅 카드(3-4)가 "전 → 후"를 그릴 재료가 된다.

## 에이전트가 아는 길

- 프로젝트 요약(`agentSummary`): 캐릭터마다 id·이름·한 줄 소개(120자까지), 30명까지(`more`). 역할 열쇠.
- 프로필 전체는 `cs_char_get`으로 읽는다. 기존 앱이 턴마다 시스템 글에 싣던 것(묶인 캐릭터와 언급한 캐릭터의 프로필)은 2-5(채팅 참조)에서 본다.
- 생성과의 연결은 글이다: 에이전트가 프로필을 읽고 프롬프트를 쓰고, 레퍼런스 에셋을 워크플로의 이미지 입력에 넣는다(`cs_gen_run`의 `media`). 그래프에 자동으로 넣지 않는다(기존과 같다).

## 고른 것

| 고른 것 | 이유 | 뒤집으면 |
| --- | --- | --- |
| 캐릭터 삭제는 에이전트 도구가 없다(`none`) | 기존 앱에 도구가 없다. 삭제 제안으로 바꾸는 것은 사용자가 정한다 | `agent: "propose"` 한 줄 |
| 레퍼런스 더하기는 바로 실행, 빼기는 제안 | 기존과 같다 | `agent` 한 줄씩 |
| 역할 목록은 프로젝트마다다(기존은 앱 전체) | 캐릭터가 프로젝트의 것이 됐다. 복사할 때 모르는 역할은 같이 온다 | 프리셋처럼 home 저장소로 옮긴다 |
| 한 번의 `char.add_references`는 역할 하나다(기존 도구는 장마다 역할) | 입력과 파라미터를 짝짓지 않아도 된다. 역할이 여럿이면 여러 번 부른다 | `items: [{role, note}]`로 바꾼다 |
| 채팅·배치를 캐릭터에 묶는 것, 캐릭터의 문서는 만들지 않는다 | 캐릭터 작업공간이 없다(프로젝트가 단위다) | 화면 계획(3)에서 다시 본다 |
| 지워진 에셋을 가리키는 레퍼런스는 조각에 남고 읽을 때 표시한다 | 리듀서는 다른 컴포넌트의 기록을 해석하지 않는다. 삭제를 실행 취소하면 레퍼런스도 돌아온다 | — |

## 시험

- 단위: 리듀서(만들기, 칸 바꾸기, 레퍼런스 옮기기, 역할, 삭제, 복사, `mentions`), 연산(검사, `base`와 건너뛰기, 이름 겹침, 이미지가 아닌 에셋), 읽기(이름으로 찾기, 요약의 한도).
- 프로젝트 계층: `proposed`가 제안의 파라미터를 바꾸고 다시 검사되는 것.
- 조합(`tests/integration/character.test.ts`): 가짜 LLM이 `cs_char_create`를 부른다 → 제안 → 승인 → 캐릭터가 조각에 있다 → 에이전트가 `cs_char_update`를 제안한다 → 그 사이 사용자가 한 칸을 고친다 → 승인하면 그 칸은 건너뛰고 나머지만 바뀐다 → 에이전트가 올린 이미지를 레퍼런스로 더한다(바로 실행).

## 분담

- 지휘: 계약(`types.ts`, `strings.ts`), 프로젝트 계층의 `proposed`, 번들 행, 조합 시험, 문서.
- 표준(서브 에이전트 하나): `packages/character/src/{reducer,operations,read,index}.ts`와 시험.
- 상위: 독립 리뷰.
