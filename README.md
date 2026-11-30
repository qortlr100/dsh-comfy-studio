# dsh-comfy-studio

1인 사용자용 ComfyUI 스튜디오다. 채팅의 에이전트가 ComfyUI 워크플로를 고쳐 실행하고, 결과를 프로젝트와 에셋으로 관리한다. 에이전트 코어(LLM 프로바이더, 세션, 도구 루프, MCP, 스킬, 예약)는 직접 만들지 않고 dsh(`@deepseek-ai/dsh`) 위에 플러그인 묶음으로 얹는다. dsh를 포크하지 않는다.

## 지금 상태

개발 중이다. 프로젝트와 기록, 에셋·워크플로·캐릭터·문서·프리셋, 화면(갤러리, 워크플로와 생성, 채팅 안의 카드, 설정), ComfyUI 서버 등록, 그리고 등록한 ComfyUI 서버(local, Comfy Cloud, Modal)에서 워크플로를 실행해 결과를 갤러리로 받는 것까지 된다. Comfy Cloud와 Modal은 시험용 가짜 서버로만 확인했고 실제 서비스로는 아직 확인하지 않았다. RunPod Serverless는 실행 자리로 잇지 않는다. 남은 단계는 `docs/ROADMAP.md` 맨 위에 있다.

## 필요한 것

- Node.js 24.9.0 이상
- pnpm 10.34.8
- ffmpeg과 ffprobe(없어도 뜬다. 없으면 에셋의 썸네일·크기·길이와 영상·오디오의 검수가 빠진다)
- 대화 모델: dsh가 지원하는 LLM 프로바이더 하나. 기본 구성은 DeepSeek(`DEEPSEEK_API_KEY`)이고, 다른 것을 붙이는 법은 `docs/DSH.md` "LLM 프로바이더 붙이기"에 있다

## 띄우기

```sh
pnpm install
pnpm dsh:start
```

`pnpm dsh:start`는 전용 프로필(`comfy-studio`)을 맞추고 브라우저 번들을 빌드한 뒤 dsh 웹을 띄운다. 옵션은 dsh에 그대로 넘어간다(예: `pnpm dsh:start --no-open --port 8092`). 출력되는 주소에는 로그인 토큰이 들어 있으니 다른 곳에 붙이지 않는다.

- dsh의 home은 이 체크아웃의 `.dsh-home`이다. 다른 곳을 쓰려면 `DSH_HOME=<경로>`를 앞에 붙인다.
- 새 프로젝트의 폴더는 `<사용자 홈>/comfy-studio-projects/`에 생긴다. 다른 곳에 두려면 `CS_PROJECTS_FOLDER=<절대 경로>`를 앞에 붙인다.
- ComfyUI 서버는 설정 화면의 "ComfyUI 서버" 절에서 등록한다. 키는 dsh의 자격 증명 저장소에만 남는다.
- 웹 검색(`CS_SEARXNG_URL`), Blender 렌더(`CS_BLENDER_URL`), 받아쓰기, S3 호환 스토리지는 해당 서버를 준 때만 켜진다.
- 다른 기기에서 접속하는 구성은 `docs/ARCHITECTURE.md` "접속과 배포"에 있다. 서비스로 돌릴 때는 `pnpm dsh:serve`(빌드 없이 띄운다)나 컨테이너 이미지(`Dockerfile`)를 쓴다.

## 구조

코드는 `packages/` 아래의 `@cs/*` 패키지이고, 번들 `@cs/bundle`이 그것들을 dsh의 플러그인 행으로 싣는다. 의존은 한 방향이다.

```
화면 ─▶ 화면용 API ─▶ 프로젝트 계층 ◀─ 기능 컴포넌트 ◀─ 작업 절차(스킬)
                                        기능 컴포넌트 ─▶ 카탈로그 ◀─ 생성 프로바이더 ─▶ ComfyUI
```

| 묶음 | 패키지 | 하는 일 |
| --- | --- | --- |
| 프로젝트 계층 | `project` | 프로젝트를 바꾸는 유일한 길(연산 실행), 기록, 히스토리(실행 취소), 연산마다의 에이전트 도구, 제안과 승인 |
| 계약 | `catalog`, `api` | 생성 프로바이더가 꽂히는 자리, 화면이 프로젝트를 읽고 바꾸는 HTTP 라우트와 이벤트 스트림 |
| 기능 컴포넌트 | `asset`, `workflow`, `generation`, `character`, `document`, `preset`, `schedule`, `media`, `blender` | 능력 하나씩: 상태 조각, 리듀서, 연산(= 에이전트 도구) |
| 에이전트 보조 | `procedures`, `chat-references`, `web-search` | 도구를 쓰는 순서를 적은 스킬, 채팅의 언급과 첨부 풀기, 웹 검색 백엔드 |
| 밖으로 꺼내기 | `export`, `storage` | 내보내기와 백업 ZIP, S3 호환 버킷으로의 복제 |
| Comfy 연결 | `comfy`, `comfy-servers`, `comfy-provider` | ComfyUI 연동 라이브러리(그래프, 그래프 패치, 프로토콜, 모델 계열), 서버 등록과 자격 증명, 생성 프로바이더(제출·진행·출력 수집·취소) |
| 화면 | `ui-shell`, `ui-kit`, `ui-gallery`, `ui-workflow`, `ui-generation`, `ui-chat-cards`, `ui-character`, `ui-document`, `ui-preset`, `ui-history`, `ui-manage`, `ui-settings` | 기본 dsh 화면을 교체하는 셸, 자체 부품, 프로젝트 틀에 꽂히는 화면들 |
| 그 밖 | `bundle`, `ffmpeg`, `ui-kit-showcase` | 플러그인 행과 에이전트 프리셋, ffmpeg 실행 서비스, 부품 견본(번들 밖) |

몇 가지 규칙이 구조를 정한다. 화면과 에이전트는 같은 연산을 부른다. 에이전트에게는 셸과 파일 도구가 없다. 에이전트는 아무것도 직접 지우지 않고 제안하며, 사용자가 채팅의 카드에서 승인한다. 워크플로는 템플릿이고 그래프 패치로만 바뀐다.

## 개발

| 명령 | 하는 일 |
| --- | --- |
| `pnpm check` | 커밋 전 검사를 한 번에: 빌드, 타입 검사, 린트, 포맷 검사, 단위 시험 |
| `pnpm test` | 단위 시험(Vitest) |
| `pnpm test:integration` | 조합 시험. dsh를 임시 home으로 실제로 띄워 브라우저와 호스트 쪽을 확인한다. 모델 키는 필요 없다 |
| `pnpm build` | 브라우저 번들을 만든다. dsh를 띄워 둔 채 돌리면 새로고침 없이 화면이 바뀐다 |

조합 시험에는 헤드리스 Chromium이 필요하다(`pnpm exec playwright-core install chromium-headless-shell`).

## 문서

작업 규칙과 문서 지도는 `AGENTS.md`에 있다.

| 문서 | 내용 |
| --- | --- |
| `docs/ROADMAP.md` | 구현 계획과 단계, 남은 일 |
| `docs/DECISIONS.md` | 결정 기록 |
| `docs/ARCHITECTURE.md` | 구조, 두 계약, 화면, 데이터의 자리, 접속과 배포 |
| `docs/DSH.md` | dsh에 얹는 법과 확인한 사실 |
| `docs/CONVENTIONS.md` | 코드 규칙 |
| `docs/DESIGN.md` | 자체 부품과 토큰 |

## 라이선스

MIT(`LICENSE`). 서버 쪽 구조의 일부는 DreamVerse Harness의 코드(MIT)에서 가져왔다. 출처와 고지는 `THIRD_PARTY_NOTICES.md`에 있다.
