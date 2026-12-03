
## 결과 (2026-12-03)

- **계열 지정(호스트)**: `@cs/comfy-servers`에 `ModelFamilyStore`(`families.ts`, 도메인 `cs_comfy_model_families`, 서버마다 직렬 쓰기, 한도 2000, 서버 삭제 시 레코드 삭제와 시작할 때의 고아 정리), `POST /api/cs/comfy-server/family`, 모델 목록 답의 `families`·`choices`, 서비스 `declaredFamily`·`declareFamily`. `@cs/catalog` `GraphLookups`에 `declaredModelFamily`·`declareModelFamily`, `@cs/comfy-provider`가 모든 종류의 서버 항목에 구현. `@cs/workflow`의 `tellFamilies`가 지정을 먼저 읽고(`TellOptions.readDeclared`), 준비 점검의 답에 `folder`·`intact`·`declarable`·`family_choices`, 화면용 라우트 `POST /api/cs/workflow/model-family`(거절 코드 `invalid_params`·`unknown_project`·`not_declarable`·`declare_failed`).
- **공용 라이브러리 대화상자**: 새 패키지 `@cs/ui-library`(`LibraryDialog`, `createLibraryActions`, 종류 → 연산 표 `KIND_OPERATIONS`). 워크플로 화면의 버튼은 `data-cs-wf-library`, 레퍼런스 화면의 버튼은 `data-cs-ref-library`.
- **레퍼런스 화면**: `@cs/ui-character`의 `kinds.ts`·`KindPane.tsx`·`ReferenceView.tsx`. 기존 `data-cs-char…` 마커를 세 종류가 같이 쓴다(부탭 하나만 떠 있다). 새 마커 `data-cs-ref`, `data-cs-ref-tab`, `data-cs-ref-pane`. `*.set_roles` 기록의 점프는 `{ ref: <종류> }`다.
- **음성·이미지**: `@cs/ui-generation`의 `SpeechDialog`·`ImageDialog`·`forms.ts`, 배치의 `kind`(`workflow`·`speech`·`image`), 오디오 출력의 `<audio>`. `@cs/ui-manage`의 스위치 둘.
- **계열 지정의 화면**: `@cs/ui-settings`의 모델 목록(줄마다 "계열 지정"을 눌러야 고르기가 뜬다), `@cs/ui-workflow` 준비 점검의 "모델 계열" 절.

### 계획과 달라진 점

- `tellFamilies`의 지정 읽기는 새 인자가 아니라 `TellOptions.readDeclared`다. 지정과 메타데이터 읽기가 같은 기다림 한도를 쓴다.
- 준비 점검의 답에 `intact`를 더했다: 준비 점검은 파일 이름을 200자로 잘라 보이므로, 잘린 이름으로 한 지정은 맞지 않는다. 잘린 이름은 준비 점검에서 지정하지 못하고 설정의 목록에서 한다.
- 지정할 수 있는 자리에서는 계열을 모르는 파일이 없어도 준비 점검 줄을 펼칠 수 있다(잘못 판정된 계열을 고칠 수 있게).
- 음성 폼의 선택 입력 `reference_audio`는 넣지 않았다.
- 대기 중인 제안 표시는 지금처럼 `<컴포넌트>.update` 제안만 센다(삭제 제안은 채팅의 카드에서 본다).

### 검증 (**띄워 확인**, 2026-12-03)

- `pnpm check` 통과: 단위 시험 245개 파일, 3,289개.
- `pnpm test:integration` 전체: 76개 파일, 162개 통과, 6개 건너뜀(외부 환경 미설정). 새 시험은 `reference-view.test.ts`, `library-view.test.ts`, `speech-image-view.test.ts`(둘), `model-family.test.ts`이고 `comfy-servers.test.ts`·`settings-view.test.ts`를 새 답에 맞췄다.
- 보지 못한 것: 실제 TTS·이미지 서버로 하는 화면의 실행(가짜 서버로 봤다), 실제 ComfyUI 서버의 모델 목록에서 하는 계열 지정, 이미지 폼의 참조 이미지·마스크 경로(단위 시험만), 좁은 화면(`< 768px`)에서의 새 대화상자.
