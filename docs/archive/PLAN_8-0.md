# 8-0 단계 계획: 구조화 검수 판정 컴포넌트(`@cs/review`)와 검수 카드

## 목적

검수하는 에이전트가 결과물을 대본·샷 리스트·레퍼런스와 대조한 뒤, 문제의 원인 단계(`story` / `direction` / `production`)를 구조화된 기록으로 남긴다. 디렉터(8-1)가 그 기록으로 맞는 역할에게 재작업을 맡기고, 8-1의 단계 가드가 "앞 단계의 반려가 남았는데 뒤 단계를 강행하는 것"을 막는 근거가 된다(`docs/PLAN_DRAMA.md` 8-0). 기존 앱의 `submit_review`를 동작만 보고 새로 쓴다(코드를 옮기지 않는다).

## 고른 것 (Claude가 고른 기본값)

- **검수 기록은 히스토리 밖에 둔다**(`outsideHistory: true`, 설정·제안과 같은 줄 밖 기록). 판정은 프로젝트의 내용이 아니라 내용에 대한 판단이다: 실행 취소로 작업을 되돌려도 판정과 미해결 반려는 남는다.
- **반려는 두 가지로만 풀린다**: 같은 대상을 다시 검수한 새 판정(대상마다 마지막 판정이 지금 판정이다), 또는 `review.resolve`. `review.resolve`는 **에이전트가 부르면 제안**이고 사용자는 카드에서 바로 한다. 작업한 역할이 자기 반려를 스스로 지우지 못하게 하려는 것이다.
- **전체 판정은 항목에서 계산한다**(에이전트가 적지 않는다): `fail`이 하나라도 있으면 `fail`, 아니면 `needs_human`이 있으면 `needs_human`, 아니면 `pass`.
- **대상은 글 하나다**: `cs:<종류>/<id>` 참조(`record`·`asset`·`document`·`timeline`·`character`·`location`·`style`. 채팅 참조의 문법) 또는 자유 글(예: "샷 3"). 참조 꼴이면 프로젝트 계층이 아는 대상인지 검사하고(가능한 범위에서) 카드가 그 화면으로 점프한다. 타임라인의 클립은 `cs:timeline/<id>`에 `note`로 어느 클립인지 적는다.

## 계약 — `@cs/review/types` (브라우저도 읽는다)

```ts
export const REVIEW_COMPONENT = "review";
export const REVIEW_OPERATIONS = { submit: "review.submit", resolve: "review.resolve", list: "review.list" } as const;
export const REVIEW_VERDICTS = ["pass", "fail", "needs_human"] as const;
export const REVIEW_STAGES = ["story", "direction", "production"] as const;   // 앞 단계가 먼저다
export const ISSUE_SEVERITIES = ["critical", "major", "minor"] as const;
export const REVIEW_LIMITS = { items: 50, issuesPerItem: 20, targetChars: 200, noteChars: 1000, summaryChars: 2000,
  categoryChars: 60, detailChars: 2000, fixChars: 2000, reviewsKept: 200, summaryTargets: 10, listReviews: 20 } as const;

export interface ReviewIssue { severity: IssueSeverity; category: string; detail: string; fix?: string; root_stage: ReviewStage }
export interface ReviewItem { target: string; verdict: ReviewVerdict; note?: string; issues: ReviewIssue[] }
/** `review.submit`의 params. `fail` 항목은 issues가 하나 이상이어야 한다. `pass` 항목은 issues가 비어야 한다. */
export interface ReviewSubmitParams { summary?: string; items: ReviewItem[] }
/** 기록의 report. verdict는 계산한 것이다. */
export interface ReviewSubmitReport { verdict: ReviewVerdict; counts: Record<ReviewVerdict, number>; summary?: string; items: ReviewItem[] }
/** 대상 하나의 지금 판정: 그 대상을 다룬 마지막 검수의 것. */
export interface ReviewTargetState { target: string; review: RecordId; verdict: ReviewVerdict; note?: string; issues: ReviewIssue[];
  /** 풀린 때의 기록(review.resolve). 다음 검수가 이 대상을 다시 다루면 사라진다. */ resolved_by?: RecordId }
export interface ReviewSlice {
  /** 마지막 reviewsKept개의 검수, 오래된 것부터: 기록 id, 전체 판정, 요약, 대상들. */
  reviews: Array<{ id: RecordId; verdict: ReviewVerdict; summary?: string; targets: string[]; at: string }>;
  /** 대상의 열쇠(`t:` + NFC, trim, 소문자. 접두사는 `__proto__` 같은 자유 글이 `Object.prototype`의 멤버를 가리키지 않게 한다) → 지금 판정. */
  targets: Record<string, ReviewTargetState>;
}
/** 풀리지 않은 반려의 대상을 원인 단계별로(앞 단계부터). 8-1의 단계 가드와 요약이 같이 쓴다. 순수 함수. */
export function openIssueTargets(slice: ReviewSlice): Record<ReviewStage, string[]>;
export function overallVerdict(items: readonly Pick<ReviewItem, "verdict">[]): ReviewVerdict;
```

## 연산

| 연산 | 도구 | 에이전트가 부르면 | 하는 일 |
| --- | --- | --- | --- |
| `review.submit` | `cs_review_submit` | 바로 실행 | 판정을 기록한다(줄 밖). 대상마다 지금 판정을 바꾼다 |
| `review.resolve` | `cs_review_resolve` | 제안 | `{ targets: string[], note? }`: 그 대상들의 미해결 판정(`fail`·`needs_human`)을 풀린 것으로 표시한다. 미해결이 아닌 대상은 거절한다 |
| `review.list` | `cs_review_list` | 읽기 | 미해결 대상을 원인 단계별로(고칠 점 포함), 사람 확인 대상, 최근 검수 목록 |

- 리듀서의 `agentSummary`: `open_review_issues`(`{ story: [...], direction: [...], production: [...] }`, 단계마다 `summaryTargets`개까지와 `more`), `needs_human_reviews`. 비어 있으면 열쇠를 내지 않는다.
- 도구 설명(영어)에 적는다: 원인 단계의 뜻(story = 대본·설정의 문제, direction = 샷 리스트·화풍·연출 지시의 문제, production = 생성·합성·편집의 문제), 판정은 항목에서 계산된다는 것, 작업자의 설명이 아니라 결과물과 기준 문서를 보고 판정하라는 것, `pass`도 기록하라는 것(앞의 반려가 그것으로 풀린다).

## 화면 — `@cs/ui-chat-cards`

- `cs_review_submit`의 결과 카드: 전체 판정 배지(통과·반려·사람 확인)와 수("통과 1 · 반려 2"), 요약, 대상마다의 줄(판정, `note`, 이슈마다 심각도·분류·원인 단계 태그·내용·고칠 점). 대상이 참조 꼴이고 상태에 있으면 누르면 그 화면으로 간다(기존 `jump.ts`의 규칙). 지금도 미해결인 대상에는 "해결됨으로 표시"(사용자의 `review.resolve`), 이미 풀렸거나 뒤의 검수가 덮은 대상에는 그 표시.
- `cs_review_resolve`의 제안은 기존 제안 카드가 그린다(요약 줄을 더한다).
- 마커: `data-cs-review-card`, `data-cs-review-verdict="pass|fail|needs_human"`, `data-cs-review-item="<target>"`, `data-cs-review-stage="<stage>"`, `data-cs-review-resolve`, `data-cs-review-open-target`.

## 번들과 시험

- `packages/bundle/cordis.patch.yml`에 행 `cs-review`, 우리 에이전트 프리셋의 도구 목록에 도구 셋. `tests/integration/preset.test.ts`의 도구 목록을 같이 고친다.
- 단위 시험: 스키마(반려에 이슈 필수, 한도), 전체 판정, 리듀서(대상의 마지막 판정, 다시 검수로 풀림, `resolve`, `reviewsKept`), `openIssueTargets`, 요약, 카드의 모델.
- 조합 시험 `tests/integration/review.test.ts`: 가짜 LLM이 `cs_review_submit`을 부르면 채팅에 검수 카드가 그려지고(판정 배지, 원인 단계 태그), 프로젝트 요약에 미해결 단계가 실리고, 카드의 "해결됨으로 표시"가 그것을 지우며, 에이전트의 `cs_review_resolve`는 제안으로 남는다.

## 걸리는 규칙

- 기존 앱의 코드·도구 설명문을 옮기지 않는다(동작만).
- 기능 컴포넌트는 다른 기능 컴포넌트의 연산을 이름으로 부르지 않는다. 대상의 검사는 프로젝트 계층이 주는 것으로만 한다.
- `agent: "propose"`로 선언한 `review.resolve`를 `run`으로 바꾸는 것은 사용자에게 묻는다.
- 브라우저가 읽는 `@cs/review/types`는 호스트 모듈을 가져오지 않는다. 한국어 문자열은 `strings.ts`, 도구 설명은 영어.

## 결과 (2026-12-03)

- **`@cs/review`**: `types.ts`(계약과 순수 함수 `overallVerdict`·`openIssueTargets`·`normalizeTarget`·`targetKey`·`targetReference`·`verdictCounts`·`isUnresolved`·`needsHumanTargets`), `params.ts`(스키마와 한도), `reducer.ts`, `operations.ts`, `index.ts`. 히스토리 밖 기록은 리듀서에 지금 모양(`report` 포함)으로, 히스토리 사슬 뒤에 쓴 순서대로 온다: 두 연산 모두 줄 밖으로 둘 수 있었다.
- **대상의 검사**: `precondition`에서 프로젝트 계층만으로 한다. `cs:record/<id>`는 `state.components.proj.records`, 그 밖의 종류는 `ctx.csProject.listMentionKinds()`와 `describeMention`. `@[이름](cs:…)` 꼴은 주소만 남긴다.
- **요약의 모양**: `open_review_issues`는 대상이 있는 단계만 싣고(단계마다 10개, 넘치면 `more: { <단계>: n }`), `needs_human_reviews`는 `{ targets, more? }`다.
- **카드**: 검수 기록이 `proj.records`에 없으므로 호출의 인자를 읽는다. 대상의 지금 상태는 `review` 조각에서 읽는다(`open`·`resolved`·`superseded`·`settled`·`unknown`). 마커 `data-cs-card="review"`, `data-cs-review-card`, `data-cs-review-verdict`, `data-cs-review-item`(+`-verdict`, `data-cs-review-mark`), `data-cs-review-stage`, `data-cs-review-resolve`, `data-cs-review-open-target`.
- **번들**: 행 `cs-review`. 우리 에이전트 프리셋은 `cs_*` 도구를 적지 않으므로(프로젝트 계층이 프리셋 밖에서 등록한다) 프리셋은 고치지 않았고, 조합 시험의 도구 목록(`tests/integration/chat-rig.ts`의 `BUNDLE_TOOLS`)에 셋을 더했다.
- **작업 절차**: `cs-check-media`에 판정을 `cs_review_submit`으로 남기는 단계를 더했다(낱말 한도 420에 맞추려고 앞 단계의 문장을 줄였다).

### 검증 (**띄워 확인**, 2026-12-03)

- `pnpm check` 통과: 단위 시험 250개 파일, 3,317개.
- `pnpm test:integration` 전체: 77개 파일, 163개 통과, 6개 건너뜀. 새 시험 `tests/integration/review.test.ts`.
- 보지 못한 것: 실제 모델이 도구 설명을 읽고 원인 단계를 맞게 고르는지(가짜 LLM은 정해 준 인자로 부른다).
