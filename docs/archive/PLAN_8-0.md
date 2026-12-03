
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
