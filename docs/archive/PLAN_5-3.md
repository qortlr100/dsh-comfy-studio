# 5-3 — 장소(`@cs/location`)·화풍(`@cs/style`) 기능 컴포넌트

캐릭터(`@cs/character`)와 같은 도메인 규율을 따르면서도 드라마 씬의 **배경 공간·세트(`@cs/location`, 열쇠 `loc`)**와 **시각 룩·조명·색채·카메라 문법(`@cs/style`, 열쇠 `style`)**을 프로젝트 상태·제안/승인·멘션·내보내기·계보(`supersedes`/`stale`)와 하나로 잇는다.

읽을 것: `docs/PLAN_DRAMA.md` ("5-3 장소(`@cs/location`)·화풍(`@cs/style`) 기능 컴포넌트"), `docs/ARCHITECTURE.md` ("캐릭터", "생성", "작업 절차", "내보내기와 백업"), `docs/CONVENTIONS.md`, `packages/character/*`, `packages/generation/*`, `packages/ui-generation/src/client/model.ts`, `packages/ui-chat-cards/src/client/{summary.ts,strings.ts}`, `packages/procedures/skills/{cs-generate.md,cs-write-prompts.md}`, `packages/bundle/{package.json,cordis.patch.yml}`.

## 지금의 동작

1. 프로젝트 계층은 이미 다중 컴포넌트·참조 종류(`registerReferenceKind`)·멘션 종류(`registerMentionKind`)·내보내기(`registerExporter`)를 받지만, 시각 레퍼런스 컴포넌트는 `@cs/character`(`char`)뿐이다.
2. 드라마의 배경 장소(전경·내부·디테일·시간대 변형)와 화풍(전체 룩·색감·조명·질감)을 구조화된 프로필과 역할별 레퍼런스 이미지로 보관하고, 채팅 `cs:` 인용·내보내기·다른 프로젝트 복사로 다루는 컴포넌트가 없다.
3. `@cs/generation`의 `gen.run`과 `@cs/ui-generation`의 `rerunOf`는 `characters`와 `source_docs`만 지원해, 샷 생성 배치가 참조한 장소·화풍을 수정·삭제해도 배치가 `stale`로 표시되지 않는다.
4. `@cs/ui-chat-cards` 요약기와 `@cs/procedures`(`cs-generate.md`, `cs-write-prompts.md`)는 장소·화풍 도구와 프로필을 아직 안내하지 않는다.

## 설계

### 1. `@cs/location` (`packages/location`, 서비스 `ctx.csLocation`, 컴포넌트 `loc`)

- **`types.ts` · `strings.ts`**:
  - `LOC_COMPONENT = "loc"`, `LOCATION_REFERENCE_KIND = "location"`, `ComponentStates.loc?: LocSlice`, `ReferenceKinds.location: RecordId`.
  - 프로필 산문 칸(`LOC_TEXT_FIELDS`): `summary`, `space`, `era_time`, `lighting`, `props`, `atmosphere`, `restrictions`, `notes`.
  - 태그 칸(`LOC_TAG_FIELDS`): `prompt_tags`, `negative_tags`.
  - 기본 역할(`DEFAULT_ROLES`): `wide`("전경·와이드"), `interior`("내부"), `detail`("디테일"), `time-variant`("시간대 변형").
  - 한국어 `FIELD_LABELS`·`OPERATION_LABELS`는 `strings.ts`에 두고, 에이전트용 영어 설명은 연산 정의에 둔다(각 설명 ≤ 110단어).
- **`fields.ts` · `read.ts` · `reducer.ts`**:
  - 이름 정규화(NFC, 트림, 1줄, 최대 60자, 프로젝트 안 대소문자 무시 유일), 태그 쉼표·개행 금지, 리듀서 경합 시 `freeName`/`revisions` 보존(`loc.set_roles`, `loc.delete` 포함).
  - 참조 종류 `location`(`locationReferenceKind`): `assetsOf`, `createdBy`, `latest`로 최신 개정·삭제 이력을 추적.
  - `agentSummary`: `locations`(및 `locations_more`), `loc.list`·`loc.get` 지원.
- **`operations.ts`**:
  - `loc.create`, `loc.update`(`OperationSpec.proposed`의 `base` 스냅샷으로 부분 충돌 건너뛰기), `loc.remove_reference`, `loc.delete`는 **`agent: "propose"`**(`docs/PLAN_DRAMA.md` 5-3 규칙: 삭제도 제안).
  - `loc.add_references`는 `agent: "run"`이되, 에이전트가 부를 때 `state.components.asset`에 항목이 있는 에셋은 `review === "adopted"`일 때만 허용하고 미채택(`pending`/`held`) 에셋은 거절(`invalid_inputs`)한다(단위 시험처럼 `@cs/asset` 조각이 없는 경우는 저장소 이미지만 확인).
  - `loc.set_reference`, `loc.set_roles`, `loc.copy`는 `agent: "none"`.
  - `loc.update`, `loc.delete`, `loc.add_references`, `loc.remove_reference`, `loc.set_reference`는 직전 상태 기록을 `supersedes`한다.
- **`mention.ts` · `export.ts` · `index.ts`**:
  - `cs:location/<id>` 멘션: ID·이름·한 줄 요약·프롬프트/네거티브 태그·금지 사항·공간/조명(절단)·역할별 이미지 수·대표 이미지·`cs_loc_get` 안내를 돌려준다.
  - 내보내기(`LOC_EXPORT_FOLDER = "locations"`): `locations/<장소 폴더>/profile.md`, `<역할>/<에셋>`, `portrait/<에셋>`.
  - 서비스 메서드: `ctx.csLocation.resolve(state, idOrName)`.

### 2. `@cs/style` (`packages/style`, 서비스 `ctx.csStyle`, 컴포넌트 `style`)

- **`types.ts` · `strings.ts`**:
  - `STYLE_COMPONENT = "style"`, `STYLE_REFERENCE_KIND = "style"`, `ComponentStates.style?: StyleSlice`, `ReferenceKinds.style: RecordId`.
  - 프로필 산문 칸(`STYLE_TEXT_FIELDS`): `summary`, `visual_style`, `color_palette`, `camera_lens`, `texture_grain`, `lighting_mood`, `restrictions`, `notes`.
  - 태그 칸(`STYLE_TAG_FIELDS`): `prompt_tags`, `negative_tags`.
  - 기본 역할(`DEFAULT_ROLES`): `look`("전체 룩"), `palette`("색감"), `lighting`("조명"), `texture`("질감·그레인").
- **연산·리듀서·멘션·내보내기**: `@cs/location`과 동일한 10개 연산(`style.create`, `style.update`, `style.delete`, `style.remove_reference`는 `agent: "propose"`, `style.add_references`는 에이전트 호출 시 채택된 에셋 검증, `style.set_reference`·`style.set_roles`·`style.copy`는 `agent: "none"`, `style.list`·`style.get`은 `readOnly: true`), `styleReferenceKind`, `cs:style/<id>`, `styles/` 내보내기, `ctx.csStyle.resolve(state, idOrName)`를 제공한다.

### 3. 저장소 통합(`@cs/bundle`, `@cs/generation`, `@cs/ui-generation`, `@cs/ui-chat-cards`, `@cs/procedures`, 조합 시험)

- **`@cs/bundle`**: `package.json`과 `cordis.patch.yml`에 `@cs/location`(`cs-location`)·`@cs/style`(`cs-style`) 행을 추가한다.
- **`@cs/generation`**: `gen.run`에 선택 파라미터 `locations?: string[]`, `styles?: string[]`를 더하고 `deriveInputs` 공용 헬퍼로 최신 버전 참조(`{ location, version }`, `{ style, version }`)를 `inputs.reference`에 기록한다.
- **`@cs/ui-generation`**: `RERUN_PARAMS`와 `resolveParamEntities` 테이블에 `locations`/`location`과 `styles`/`style`을 더해 이름 기반 재실행·명시 참조 보존이 똑같이 동작하게 한다.
- **`@cs/ui-chat-cards`**: `loc.*`·`style.*` 제안 카드 요약 형식과 한국어 필드명을 더한다.
- **`@cs/procedures`**: `skills.test.ts` 도구 정규식에 `loc|style`을 더하고 `cs-generate.md`·`cs-write-prompts.md`에 장소·화풍 태그/규칙/계보 전달을 반영한다(ASCII-only, ≤ 420단어).
- **조합 시험**: `tests/integration/chat-rig.ts` (`LOC_TOOLS`, `STYLE_TOOLS`, `BUNDLE_TOOLS`)와 `tests/integration/preset.test.ts`를 맞추고, `tests/integration/location-style.test.ts`로 제안·부분 충돌 건너뛰기·에이전트 채택 에셋 제한·멘션·내보내기·프로젝트 복사·`gen.run` `stale` 전파를 검증한다.

## 시험

- **단위 시험**:
  - `packages/location/src/*.test.ts`, `packages/style/src/*.test.ts`: 필드 검증·리듀서·연산(제안·부분 충돌·삭제 제안·에이전트 채택 에셋 가드·역할/참조·복사·`supersedes`/`stale`)·멘션·내보내기·Cordis 서비스 등록.
  - `@cs/generation`, `@cs/ui-generation`, `@cs/ui-chat-cards`, `@cs/procedures` 단위 시험 보강.
- **조합 시험**:
  - `tests/integration/location-style.test.ts`, `tests/integration/preset.test.ts` 및 전체 `pnpm test:integration` 순차 통과.

## 걸리는 규칙

- `OperationSpec.description`은 영어 110단어 이하, `skills/*.md`는 ASCII 420단어 이하를 유지한다.
- `@cs/ui-generation` 등 브라우저 번들은 호스트 모듈을 값으로 끌어오지 않아 `bundled: none`을 지킨다.
- 작업은 `.claude/worktrees/5-3` 안에서만 진행하고, 조합 시험은 한 번에 하나씩만 돌린다.


## 결과 (2026-12-02)

- `@cs/location`(`packages/location`, `cs-location`, `ctx.csLocation`)과 `@cs/style`(`packages/style`, `cs-style`, `ctx.csStyle`)을 구현해 번들(`@cs/bundle`)에 넣고, `@cs/generation`(`gen.run` `locations`·`styles`), `@cs/ui-generation`(`rerunOf`), `@cs/ui-chat-cards`(`loc.*`·`style.*`), `@cs/procedures`(`cs-generate.md`·`cs-write-prompts.md`) 및 조합 시험 장치(`tests/integration/chat-rig.ts`)까지 연결했다.
- **띄워 확인**:
  - `pnpm format && pnpm check`: 모든 12개 클라이언트 번들(`bundled: none`), 루트/패키지 `typecheck`, `oxlint`(경고·오류 0), `format:check`, 단위 시험 204파일 3,031건 통과.
  - `pnpm test:integration`: 63파일 143건 통과, 6건 건너뜀(`CS_TEST_COMFY_URL` 미설정 선택 시험) — `tests/integration/location-style.test.ts`, `export.test.ts`, `lineage.test.ts`, `preset.test.ts` 포함.
