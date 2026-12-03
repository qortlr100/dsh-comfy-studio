# 8-2 단계 계획: 프리셋 맥락 안내 확장과 드라마 기본 레시피 복원

## 목적

반복되는 캐릭터 시트·배경·연속 샷의 요령을 기본 레시피(프리셋)로 주고, 프리셋에 맥락 태그(모델 계열·역할·종류)를 달아 에이전트가 지금 하는 일에 맞는 프리셋을 스킬 목록에서 바로 찾게 한다(`docs/PLAN_DRAMA.md` 8-2). 프리셋은 사용자가 저장한 지시문(`@cs/preset`)이고 dsh의 "에이전트 프리셋"과 다른 것이다.

## 고른 것 (Claude가 고른 기본값)

- **맥락 태그는 프리셋의 선택 칸 셋이다**: `families`(모델 계열 id. `@cs/comfy/model-families`의 id만 받는다), `roles`(`director`·`writer`·`planner`·`producer`·`reviewer`), `kinds`(`character`·`location`·`style`·`shot`·`audio`). 비어 있으면 칸을 두지 않는다(옛 레코드는 그대로 읽힌다). 칸마다 12개까지.
- **태그는 안내다. 거르지 않는다.** 스킬은 지금처럼 모든 에이전트에게 등록되고, 태그는 스킬의 설명 끝에 구조화된 한 줄로 붙는다(`For: kinds character; roles producer; families sdxl, flux.`). inline 프리셋은 시스템 프롬프트 절의 그 프리셋 머리에 같은 줄이 붙는다. 역할이나 계열로 스킬을 숨기지 않는다(숨기면 범용 프리셋의 에이전트가 못 본다).
- **에이전트의 태그 변경도 제안이다**(`cs_preset_create`·`cs_preset_update`에 태그 인자를 더한다). 자동 개선의 예외(부분 수정)는 본문만이다: 태그가 든 호출은 늘 제안이 된다. 예외를 넓히지 않는다.
- **드라마 기본 레시피 셋은 "기본 템플릿 추가"가 같이 만든다.** 같은 이름(대소문자 무시)이 있으면 건너뛴다. 셋 다 inline이 아니고(스킬로 필요할 때 읽는다), 켜져 있고, 자동 개선은 꺼져 있다. 본문은 한국어다(사용자가 고쳐 쓰는 글이다). 도구 이름은 코드로 적는다.

| 이름 | 태그 | 담는 것 |
| --- | --- | --- |
| 캐릭터 시트 레시피 | kinds `character`, roles `producer` | 클로즈업·버스트·전신·시트·의상·표정 레퍼런스를 같은 시드와 프롬프트 뼈대로 뽑아 모으는 순서, 채택한 것만 역할별 레퍼런스로 더하기, 프로필의 태그와 금지 사항 쓰기 |
| 장소·세트 일관성 레시피 | kinds `location`, roles `producer` | 와이드 설정 샷을 먼저 고정하고 내부·디테일·시간대 변형을 그 뒤에 뽑는 순서, 조명과 소품의 고정 문구, 장소 레퍼런스로 더하기 |
| 연속 샷(I2V) 연출 레시피 | kinds `shot`, roles `planner`·`producer` | 앞 샷의 끝 프레임을 `cs_asset_grab_still`로 뽑아 다음 샷의 입력으로 쓰기, 모션·조명 연속성 문구, 경계 확인 |

## 계약

- `@cs/preset/types`: `PRESET_ROLES`, `PRESET_KINDS`, `PRESET_CONTEXT_LIMITS = { perField: 12 }`, 프리셋 레코드와 화면용 답의 선택 칸 `families?`·`roles?`·`kinds?`, 순수 함수 `contextLine(preset): string | null`(스킬 설명과 프롬프트 절에 붙는 영어 한 줄. 태그가 없으면 null).
- 라우트: 만들기·고치기의 본문이 세 칸을 받는다(고치기에서 빈 배열은 그 칸을 지운다). 목록의 답에 고를 수 있는 계열(`family_choices: [{ id, name }]`)을 싣는다. `POST /api/cs/preset/templates`는 답에 만든 것과 건너뛴 것의 이름을 싣는다.
- 도구: `cs_preset_create`·`cs_preset_update`의 선택 인자 `families`·`roles`·`kinds`. 목록을 읽는 도구가 있으면 태그를 같이 싣는다.
- 화면(`@cs/ui-preset`): 편집기의 "맥락" 절(계열: 고르기, 역할·종류: 칩 토글. 마커 `data-cs-preset-context="families|roles|kinds"`), 목록 줄의 태그 표시(`data-cs-preset-tags`), 제안 카드의 태그 변경 표시, "기본 템플릿 추가"의 안내 문구(무엇이 생기는지)와 결과 알림.

## 시험

- 단위: 스키마와 한도, 옛 레코드 읽기, `contextLine`, 스킬 설명·프롬프트 절, 템플릿의 멱등성(두 번 눌러도 하나씩, 이름이 같은 것이 있으면 건너뜀), 태그가 든 에이전트 호출은 자동 개선이 켜져 있어도 제안, 화면 모델.
- 조합: `preset-store.test.ts`(템플릿 멱등성, 에이전트 요청의 스킬 목록에 맥락 줄이 실림), `preset-view.test.ts`(기본 템플릿 추가 → 레시피 셋이 목록에 뜨고 태그가 보임, 편집기에서 태그를 고쳐 저장).

## 걸리는 규칙

- 자동 개선의 예외를 넓히지 않는다(넓히려면 사용자에게 묻는다).
- 프리셋은 전역이고 프로젝트의 기록이 아니다: 프로젝트 계층의 연산으로 만들지 않는다.
- 모델 계열의 값과 규칙은 `@cs/comfy/model-families` 한 곳이다(id와 이름만 읽는다).
- 레시피에 LLM 프로바이더·모델 파일의 이름, 사용자의 서버 환경을 적지 않는다.
- 한국어 문자열은 `strings.ts`(화면)와 템플릿 모듈(레시피 본문), 도구 설명과 `contextLine`은 영어.

## 결과 (2026-12-03)

- **`@cs/preset`**: `types.ts`(`PRESET_ROLES`·`PRESET_KINDS`·`PRESET_CONTEXT_LIMITS`·`contextLine`), 새 `context.ts`(호스트 쪽 정리와 검사: trim·중복 제거·칸마다 12개, 모르는 계열·역할·종류는 고를 수 있는 값을 적은 문장으로 거절), `store.ts`·`routes.ts`·`tools.ts`·`agent-context.ts`. 스킬의 서명에 맥락 줄이 들어가 태그만 바뀌어도 스킬이 다시 등록된다. 프롬프트 절은 태그가 있는 프리셋이 있을 때만 "For 줄은 안내이고 거르지 않는다"는 문장을 머리에 더한다.
- **버전은 태그를 싣지 않는다.** 되살리기는 이름과 본문만 되돌리고 지금의 태그는 남는다. 태그만 바꾼 제안의 승인은 버전을 남기지 않는다.
- **레시피 셋**은 `packages/preset/src/strings.ts`에 있다(기존 메모 템플릿과 같은 자리). 단위 시험 `strings.test.ts`가 본문에 적힌 도구 이름을 허용 목록과 맞춘다. "캐릭터 시트 레시피"는 판정의 기록을 만든 쪽이 아니라 검수하는 쪽이 한다고 적는다(8-1의 규칙).
- **`PRESET_ROLES`는 `@cs/roles/types`의 `ROLE_IDS`와 같다**(단위 시험이 지킨다. `@cs/preset`은 실행 때 역할 플러그인에 의존하지 않는다).
- **`@cs/ui-preset`**: `TagPicker`(칩 토글. 계열도 칩이다: 열셋뿐이라 고르기 부품을 쓰지 않았다), 목록의 태그, 제안 카드의 태그 변경(`data-cs-preset-tag-change`), 기본 템플릿의 안내(`data-cs-preset-templates-help`)와 결과(`data-cs-preset-templates-note`).

### 계획과 달라진 점

- 목록과 템플릿 라우트의 답이 배열에서 객체로 바뀌었다(`{ presets, family_choices }`, `{ presets, created, skipped }`). 브라우저의 검사는 옛 배열 답도 받는다.
- 채팅 카드의 태그 변경은 `preset-cards.test.ts`가 아니라 `preset-view.test.ts`가 본다(같은 `ProposalChangeView`를 쓴다).

### 검증 (**띄워 확인**, 2026-12-03)

- `pnpm check`와 `pnpm test:integration` 전체의 수는 PR 본문에 적는다.
- 보지 못한 것: 실제 모델이 맥락 줄을 보고 맞는 레시피를 읽는지, 레시피대로 했을 때의 결과물.
