# 5-2 — 계보(`based_on`)와 변경 전파(`supersedes`·`stale`) 연결

`@cs/project`에 이미 구현된 계보(`based_on`)·교체(`supersedes`)·오래됨(`stale`) 엔진을 기능 컴포넌트(`@cs/document`·`@cs/character`·`@cs/workflow`·`@cs/generation`)에 실제로 연결해, 대본이나 캐릭터를 고치면 이를 바탕으로 만든 콘티·문서·생성 배치가 자동으로 `stale`로 표시되고 재촬영 사슬(`v1 → v2`)이 이어지게 한다.

읽을 것: `docs/PLAN_DRAMA.md` ("5-2 계보(`based_on`)와 변경 전파(`supersedes`·`stale`) 연결"), `packages/project/CONTRACTS.md`, `packages/project/src/operation-types.ts` · `runner.ts` · `reducers.ts`, `packages/document`, `packages/character`, `packages/workflow`, `packages/generation`, `packages/ui-generation/src/client/model.ts`.

## 지금의 동작

1. `@cs/project`의 `projReducer`는 `inputs`, `supersedes`, `based_on`, `proj.stale_accept`와 `ReferenceKindSpec`을 통해 `stale`·`superseded`를 계산하는 엔진을 갖고 있으나, 실제로 참조 종류(`registerReferenceKind`), `supersedes`, `basedOn`을 선언하는 기능 컴포넌트가 하나도 없다.
2. `@cs/project`의 `Runner.resolveInputs`는 `reducers.assetsOf(state, ref)`가 빈 배열(`[]`)을 돌려주면 `RecordInput`을 아예 만들지 않아 링크 문서나 레퍼런스 이미지가 없는 텍스트 전용 캐릭터 같은 "에셋 없는 버전 참조"가 기록에 남지 않고 `stale` 전파에서 빠진다.
3. `@cs/document`는 `from` 원본 문서 연결과 본문 수정/복원/삭제 시 이전 본문 기록 `supersedes` 선언이 없고, `@cs/character` 역시 수정·레퍼런스 변경·삭제 시 직전 상태 기록을 `supersedes`하지 않는다.
4. `@cs/generation`의 `gen.run`은 `characters`·`source_docs`·`inputs.reference`·`retake_of`·`replace`가 없어 대본/캐릭터 계보와 재촬영 사슬을 남기지 않는다.

## 설계

### 1. `@cs/project` 파생 입력과 에셋 없는 버전 참조 지원

- **`operation-types.ts`**: `OperationSpec.deriveInputs?(params, state, inputs)`를 더한다. 호출의 파라미터에서 계산되는 참조(`from` 문서, `characters`, `source_docs` 등)를 `request.inputs` 뒤에 중복 없이 합친다.
- **`runner.ts`**:
  - `resolveInputs`에서 `reducers.assetsOf(state, ref)`가 `[]`이면 `{ role, ref, resolved_asset: null }` 한 줄을 남겨 `versionCreator` 기반 `stale` 전파가 에셋 유무와 무관하게 동작하게 한다.
  - `execute`의 미완료 생산자 검사(`input_failed`)는 `"record" in input.ref && input.resolved_asset === null && !pendingRoles.has(input.role)`일 때만 실패시키며, `resolvedAssetsKey`는 에셋 없는 비-레코드 참조를 `` `ref:${canonicalJson(input.ref)}` ``로 구분해 결정론적 재사용이 다른 버전을 섞지 않게 한다.
  - `refuse()`에서 `spec.deriveInputs`를 실행해 합치고 role 유효성·참조 해석·`precondition`을 한 흐름으로 검증한다(`run`, `runRead`, `check`, `propose` 모두 동일하게 동작).
- **`CONTRACTS.md`**: `deriveInputs`와 에셋 없는 버전 참조 계약을 적는다.

### 2. `@cs/document` 계보와 변경 전파

- **`types.ts` · `reducer.ts` · `read.ts` · `operations.ts` · `index.ts`**:
  - 참조 종류 `"document"`(`DOCUMENT_REFERENCE_KIND`)를 등록하고 `ReferenceKinds`에 `document: RecordId`를 선언한다.
  - `DocSlice`에 선택적 `revisions?: Record<string, DocRevision[]>`를 두어(기존 `emptySlice()`와 `DocItem` 모양을 유지해 기존 테스트 호환) 문서마다 본문 버전과 `sources`(`RecordInputRef[]`: 문서·에셋·기록 출력·기타 버전 참조 포함)를 추적하고 삭제 뒤에도 `createdBy`가 직전 버전 기록을 알 수 있게 한다.
  - `doc.create`·`doc.update`에 선택적 `from?: string[]`(원본 문서 ID/이름 목록)과 `inputs.source`를 더한다. 본문 변경을 수반하는 `doc.update`·`doc.restore`와 `doc.delete`는 직전 본문 기록을 `supersedes`한다(이름만 바꾸는 `doc.update`는 `supersedes`하지 않음). `doc.update`·`doc.restore` 시 `from`을 생략하면 직전 개정판의 `sources`(문서 최신 버전·에셋·기록 출력·타 버전 참조)를 이어받으며 `from: []`로 비운다.
  - `docReducer.agentSummary`, `doc.list`(선택 `stale?: boolean` 필터 포함), `doc.read`가 `proj.stale` 여부를 돌려준다.

### 3. `@cs/character` 참조 종류와 변경 전파

- **`types.ts` · `reducer.ts` · `operations.ts` · `index.ts`**:
  - 참조 종류 `"character"`(`CHARACTER_REFERENCE_KIND`)를 등록하고 `ReferenceKinds`에 `character: RecordId`를 선언한다.
  - `CharSlice`에 선택적 `revisions?: Record<string, CharRevision[]>`를 두어 생성·복사·프로필 수정·레퍼런스 추가/제거/변경·삭제 시 개정 사슬과 에셋 목록을 추적한다(`delete` 후에도 이력 판정용 개정 유지).
  - `char.update`, `char.add_references`, `char.remove_reference`, `char.set_reference`, `char.delete`에 `supersedes`를 연결해 직전 캐릭터 상태 기록을 대체한다.

### 4. `@cs/workflow` 참조 종류와 변형/삭제 전파

- **`types.ts` · `reducer.ts` · `operations.ts` · `index.ts`**:
  - 참조 종류 `"workflow"`(`WORKFLOW_REFERENCE_KIND`)를 등록한다.
  - `workflow.save_variant`에 선택적 `replace?: boolean`을 더하고 `basedOn`으로 원본 워크플로 ID를 잇고, `replace: true`일 때와 `workflow.delete`일 때 원본 워크플로를 `supersedes`한다.

### 5. `@cs/generation` · `@cs/ui-generation` 계보 및 재촬영 연결

- **`packages/generation/package.json`**: `@cs/character`·`@cs/document`를 의존성에 추가해 `OperationDeps`와 `ReferenceKinds` 타입·테스트 연결을 지원한다.
- **`plan.ts` · `operations.ts` · `read.ts` · `index.ts`**:
  - `gen.run`에 `inputs.reference`, 선택적 `characters?: string[]`, `source_docs?: string[]`, `retake_of?: RecordId`, `replace?: boolean`(`replace: true`는 `retake_of` 필수)을 더한다.
  - `deriveInputs`가 선택한 워크플로(`workflow@1`)와 `characters`·`source_docs`를 최신 버전 참조 `{ role: "reference", ref: { workflow|character|document, version } }`로 푼다.
  - `basedOn`은 `retake_of ?? null`, `supersedes`는 `replace && retake_of ? [retake_of] : []`로 기록한다.
  - `gen.list`(선택 `stale?: boolean` 필터), `gen.get`, `summaryOf`가 `stale`·`stale_by`·`based_on`·`superseded_by`를 명확히 알린다.
- **`packages/ui-generation/src/client/model.ts`**: `RERUN_PARAMS`에 `characters`, `source_docs`를 포함하고, `rerunOf`가 이름 기반 `characters`/`source_docs` 인자를 기록의 원래 개체 ID로 복원해 이름 변경 뒤에도 원래 개체의 최신 버전으로 다시 풀며, 파생된 버전 참조(`workflow`, `characters`, `source_docs`)만 빼고 나머지 명시 버전 참조(`c2@3`, `d2@1`, `w0@1`)는 유지한다.
- **`packages/procedures/skills/`**: `cs-generate.md`, `cs-documents.md`, `cs-edit-workflow.md`, `cs-characters.md`에 `from`·`characters`·`source_docs`·`retake_of`·`replace`·`stale` 확인과 `cs_proj_stale_accept` 절차를 반영한다.

## 시험

- **단위 시험**:
  - `@cs/project/src/runner.test.ts`: 에셋 없는 버전 참조(`resolved_asset: null`) 실행·`stale` 전파·재사용 키 구분, `deriveInputs` 병합·중복 제거·제안 승인 동작.
  - `@cs/document`: `from` 계보·본문 수정/복원/삭제 `supersedes`·이름 변경 비전파·`sources` 이어받기·`stale` 요약/조회/`proj.stale_accept` 해제.
  - `@cs/character`: `update`/`add_references`/`remove_reference`/`set_reference`/`delete` `supersedes` 및 이미지 유무별 `stale` 전파.
  - `@cs/workflow`: `save_variant` `based_on`·`replace: true` `supersedes` 및 `delete` `supersedes`.
  - `@cs/generation` · `@cs/ui-generation`: `characters`·`source_docs`·`retake_of`·`replace` 계보 사슬, `gen.list`·`gen.get`·`summaryOf` `stale` 표시, `rerunOf` 재실행 지원.
- **조합 시험**:
  - `tests/integration/lineage.test.ts`: 실제 DSH + 가짜 LLM + 가짜 카탈로그 프로바이더에서 `cs_doc_create`(대본 → 샷 리스트 `from`) → `char.create` → `cs_gen_run`(`characters`, `source_docs`) → `cs_doc_update`(대본 수정 → 샷 리스트·샷 1 `stale`) → `cs_proj_stale_accept` → `char.update`(샷 1 `stale`) → `cs_gen_run`(`retake_of`, `replace: true` → 샷 1 하위 소비자 `stale`) 종단 간 시나리오 검증.
  - `pnpm check` 및 순차 `pnpm test:integration` 전체 통과.

## 걸리는 규칙

- 기존 `@cs/document`·`@cs/character`·`@cs/workflow`·`@cs/generation`의 `toEqual` 리듀서/요약 테스트 스냅샷(예: `emptySlice()`, `DocItem`, `CharacterItem`, `summaryOf({})`)의 필드를 깨지 않도록 내부 개정 추적은 선택 필드로 두고, `stale`·`superseded_by` 등의 요약 표시는 실제로 해당 상태일 때만 붙인다.
- `OperationSpec.description` 단어 수 제한(`workflow`: 90단어 이하, `document`/`character`/`generation`: 110단어 이하)을 지킨다.
- 조합 시험은 한 번에 하나씩만 돌린다.

## 결과 (2026-12-02)

1. `@cs/project` 파생 입력과 에셋 없는 버전 참조:
   - `packages/project/src/operation-types.ts`, `runner.ts`, `CONTRACTS.md`: `OperationSpec.deriveInputs`를 추가해 `refuse()`에서 `(role, ref)` 중복 없이 병합하고, `resolveInputs`가 `assetsOf === []`인 `VersionRef`를 `{ role, ref, resolved_asset: null }`로 유지하며 `execute`·`resolvedAssetsKey`가 이를 허용·구분하도록 했다.
2. 기능 컴포넌트 계보 및 `supersedes` 연결:
   - `@cs/document`: `documentReferenceKind`(`"document"`) 등록, 선택적 `revisions` 추적, `doc.create`/`doc.update` `from`·`sources` 이어받기, 본문 변경·`doc.restore`·`doc.delete` `supersedes`(이름만 수정은 제외), `doc.list({ stale })`·`doc.read`·`docReducer.agentSummary`의 `stale` 표시를 구현했다.
   - `@cs/character`: `characterReferenceKind`(`"character"`) 등록, 선택적 `revisions` 추적(`reduceSetRoles` 포함 유지), `char.update`·`add_references`·`remove_reference`·`set_reference`·`delete`에 `supersedes`를 연결했다.
   - `@cs/workflow`: `workflowReferenceKind`(`"workflow"`) 등록, 삭제 후 이력 판정용 `deleted` 추적, `workflow.save_variant` `based_on`과 `replace: true` `supersedes`, `workflow.delete` `supersedes`를 연결했다.
3. `@cs/generation` · `@cs/ui-generation` · `@cs/procedures`:
   - `gen.run`에 `inputs.reference`, 선택한 워크플로(`workflow@1`), `characters`, `source_docs`, `retake_of`, `replace`와 `deriveInputs`·`basedOn`·`supersedes`를 구현하고, `gen.list({ stale })`·`gen.get`·`summaryOf`에 `stale`/`stale_by`/`based_on`/`superseded_by`를 더했다.
   - `@cs/ui-generation/src/client/model.ts`: `RERUN_PARAMS`에 `characters`·`source_docs`를 포함하고 `rerunOf`가 `workflow`·`characters`·`source_docs`에서 파생된 ID만 제외해 최신 버전으로 다시 풀면서 다른 명시 참조는 보존하도록 고쳤다.
   - `@cs/procedures/skills/`: `cs-generate.md`, `cs-documents.md`, `cs-edit-workflow.md`, `cs-characters.md`에 계보 인자와 `stale` 처리 절차를 반영했다.
4. 검증 (**띄워 확인**, 2026-12-02):
   - `pnpm check` 통과: `build`, `typecheck`(36개 워크스페이스 + 루트), `oxlint`(752개 파일 경고·오류 0), `prettier --check`, 단위 시험 192개 파일 / 3,003건 통과.
   - `pnpm test:integration` 순차 통과: 62개 파일 / 142건 통과, 6건 건너뜀(실서버 환경변수 미설정 항목 — `tests/integration/lineage.test.ts` 종단 간 계보·`stale` 전파 시험 포함).
