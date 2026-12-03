# dsh에 얹는 방법

DeepSeek Harness(dsh) 위에 이 프로젝트를 올릴 때 알아야 하는 것을 모았다. 항목마다 확인 수준이 다르므로 표시를 본다(뜻은 `AGENTS.md` "확인 수준").

- **띄워 확인** — dsh 0.2.2-rc.5를 실제로 실행하고 헤드리스 Chromium(Chrome for Testing 153)으로 확인했다(2026-11-24~25, 콘솔 오류 0건). 1-0에서 이 저장소의 틀로 다시 띄운 것은 날짜(2026-11-26)를 따로 적었다.
- **소스 확인** — 업스트림 저장소의 태그 `dsh-v0.2.2-rc.5`에서 소스나 문서를 읽었다. 실행하지는 않았다. "소스 확인(DreamVerse)"는 DreamVerse 포크(dsh 0.1.7-rc.1에서 갈라짐)의 소스에서 읽었다는 뜻이고, 0.2.2-rc.5에서도 되는지는 말하지 않는다.
- **미확인** — 아직 확인하지 못했다. 맨 아래 "확인하지 못한 것"에 모았다.

**경로 읽는 법**: 이 문서에서 "업스트림"이라고 한 `docs/…`와 `packages/…` 경로는 dsh 저장소 안의 경로다(소문자 파일 이름). 이 저장소의 문서는 `docs/ARCHITECTURE.md`처럼 대문자 이름이다.

2026-11-24~25의 확인에 쓴 시험 코드는 이 저장소에 없다(검토용이었고 지웠다). 지금은 조합 시험(`pnpm test:integration`, "띄워서 확인하는 법")으로 확인한다. 이 문서의 코드 조각은 그때 실제로 돌린 것에서 추렸다. 그 시험 코드는 빨리 확인하려고 업스트림의 브라우저 코드 규칙을 따르지 않았다("업스트림의 브라우저 코드 규칙"의 주의).

## 기본 정보

| 항목          | 값                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 저장소        | https://github.com/deepseek-ai/deepseek-harness (기본 브랜치 `master`, MIT, 외부 PR을 받지 않는다)                       |
| 쓰는 버전     | `@deepseek-ai/dsh` **0.2.2-rc.5** — 태그 `dsh-v0.2.2-rc.5`, 커밋 `9c2670d3bc`, 2026-11-18                                |
| npm           | dist-tag `latest`·`next`가 0.2.2-rc.5, `alpha`가 0.2.3-alpha.2다(2026-11-25). `@deepseek-ai/*` 약 340개가 함께 설치된다. |
| 버전 줄       | `@deepseek-ai/dsh`와 `@deepseek-ai/dsh-*`는 같은 버전(0.2.2-rc.5)이다. `@deepseek-ai/cordis`는 4.1.0, `@deepseek-ai/schemastery`는 3.19.0으로 줄이 따로다. |
| 요구 사항     | Node.js 24.9.0 이상                                                                                                      |
| 구조          | Cordis 플러그인. 플러그인 하나에 호스트 절반(Node)과, 있으면 브라우저 절반이 있다.                                       |
| 웹 클라이언트 | React 18.3.1. 플러그인의 브라우저 절반과 React를 공유한다.                                                               |

CLI(소스 확인, 일부 띄워 확인):

```
dsh --profile <name> [options]            프로필을 띄운다. `dsh web`은 `dsh --profile web`과 같다.
dsh plugin --profile <name> <pnpm-args>   프로필 디렉터리에서 pnpm을 부른다. 예: add <경로|git|npm>
  --from-default-profile <name>           기본 제공 템플릿으로 프로필을 새로 만든다. 있던 프로필은 덮어쓴다.
  --patch <path>                          패치 파일을 덧씌운다(여러 번 가능).
  --dump-config                           합성된 프로필 구성을 찍고 끝낸다.
웹 앱 옵션: --host <주소> --port <포트>(0이면 빈 포트) --no-open
            --public-url <url> --trusted-host <authority> --tls-cert <파일> --tls-key <파일>
```

런처의 옵션(`--patch`, `--dump-config` 등)은 웹 앱 옵션보다 **앞에** 적는다. 뒤에 두면 웹 앱이 `error: unknown option '--patch'`로 끝난다(**띄워 확인**, 2026-11-27). `pnpm dsh:start`·`dsh:serve`·`dsh:config`는 받은 인자에서 `--patch`와 `--dump-config`를 앞으로 옮겨 넘기므로(`scripts/serve-host.ts`의 `launcherFirst`, 2026-11-30) 이 스크립트를 거칠 때는 순서를 신경 쓰지 않아도 된다. dsh를 직접 부를 때는 그대로다. 웹 앱은 준비되면 stdout에 `dsh web: <토큰이 든 주소>` 한 줄을 찍는다. 주소를 기계가 읽을 다른 길(파일, `--json`)은 없다(**소스 확인**).

## 얹는 방법: 프로필과 번들

- **프로필**은 `$DSH_HOME/profiles/<name>/` 디렉터리다. 어떤 번들을 어떤 순서로 쌓는지와 사용자 설정을 가진다.
- **번들**은 `package.json`의 `dsh.bundle.patch`로 패치 파일을 가리키는 npm 패키지다. 패치 파일은 플러그인 행을 넣거나 덮는 YAML이다. 패치 파일을 여러 개 적을 수도 있다(`dsh-web-app`이 그렇다).
- **합성 순서**(**소스 확인**: 업스트림 `docs/user/develop/basic/publish.md` "The loading order"): 빈 뿌리 → 프로필 `package.json`의 `dsh.profile.bundles`에 적힌 번들을 순서대로 → 프로필의 `cordis.patch.yml` → `$DSH_HOME/cordis.patch.yml`(그 home의 모든 프로필에 공통) → `--patch`(준 순서대로). 뒤 계층이 행 단위로 이긴다. 패치는 행의 `config` 전체를 바꾼다(키별로 합치지 않는다). 그래서 앞 계층의 행을 `id`로 덮을 때는 그 행에 필요한 키를 전부 다시 적는다.

아래 구성은 2026-11-24에 그대로 동작했다(**띄워 확인**). 지금은 `scripts/dsh.ts`가 같은 일을 한다: `pnpm dsh:profile`이 처음 두 명령을, `pnpm dsh:start`가 그 둘과 셋째를 한다(`AGENTS.md` "명령").

프로필 만들기와 실행:

```sh
export DSH_HOME="$PWD/.dsh-home"   # 그때는 저장소 안에 두었다. 어디에 둘지는 아래 "워크트리와 DSH_HOME"
# web 템플릿에서 프로필을 만든다. 있던 프로필을 덮어쓰므로 처음 한 번만 한다.
pnpm exec dsh --profile comfy-studio --from-default-profile web --dump-config > /dev/null
# 우리 번들을 프로필에 넣는다. 절대 경로로 링크된다.
pnpm exec dsh plugin --profile comfy-studio add "$PWD/packages/bundle"
# 띄운다.
pnpm exec dsh --profile comfy-studio --no-open --port 8092
```

그 결과 프로필의 `package.json`:

```json
{
  "name": "dsh-profile-comfy-studio",
  "private": true,
  "dependencies": { "@cs/bundle": "link:/절대/경로/packages/bundle" },
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "@cs/bundle"] } }
}
```

번들 패키지(`packages/bundle`):

```json
{
  "name": "@cs/bundle",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "exports": { "./cordis.patch.yml": "./cordis.patch.yml", "./package.json": "./package.json" },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } },
  "engines": { "dsh": ">=0.2.2-rc.5 <0.3.0" },
  "dependencies": { "@cs/ui-shell": "workspace:*" }
}
```

```yaml
# packages/bundle/cordis.patch.yml — 플러그인 행을 넣는다. 설정은 행의 `config`에 둔다.
- insert:
    - id: cs-ui-shell
      name: '@cs/ui-shell'
```

알아 둘 것:

- 번들은 자기가 넣는 플러그인 패키지에 의존한다(위의 `dependencies`).
- 패치가 빈 배열(`[]`)인 번들도 기동한다. 그때 `--dump-config`에는 그 번들의 머리 줄이 나오지 않는다(**띄워 확인**, 2026-11-25).
- `--from-default-profile`은 프로필 디렉터리에 `package.json`, `cordis.yml`, `cordis.patch.yml`, `pnpm-workspace.yaml` 넷만 만든다. `node_modules`는 `dsh plugin add`를 처음 돌릴 때 생긴다. `dsh-base`와 `dsh-web-app`은 프로필이 아니라 dsh를 설치한 쪽에서 풀린다(**띄워 확인**, 2026-11-25).
- 프로필의 `pnpm-workspace.yaml`은 `nodeLinker: hoisted`다.
- 설정 화면에서 바꾼 값은 프로필의 `cordis.patch.yml`에 쓰인다.
- 합성된 구성은 203행이다(`dsh-base`와 `dsh-web-app`이 202행. 2026-11-26에 이 저장소의 틀로 다시 셌다). `--dump-config`는 행 묶음마다 어느 계층의 것인지 `# == <번들 이름>` 머리 줄을 찍는다(우리 번들의 행은 `# == @cs/bundle` 아래에 나왔다). 자주 볼 행 id: `llm-pi-ai`, `llm-deepseek`, `credentials`, `storage`, `storage-json`, `storage-domain`, `schedule`, `mcp-manager`, `skill`, `subagent`, `web-search-deepseek`, `webserver`, `web-runtime`, `connection`, `locale`, `ui-theme`, `ui-layout`, `ui-sidebar`, `ui-sidebar-right`, `ui-conversation`, `ui-settings`, `agent-preset-registry`, `preset-standard`.
- 패치의 행 `name`은 패키지 이름 말고 **파일 경로**여도 된다. 절대 경로나 `./`·`../`로 시작하는 경로(그 패치 파일의 위치 기준)를 dsh가 `file://` 주소로 바꿔 불러온다(**소스 확인**: 업스트림 `packages/boot/app-boot/src/index.ts`의 `anchorInsertedPluginNames`). `.ts` 파일의 절대 경로를 적은 `--patch`로 프로필에 설치하지 않은 플러그인이 실린다(**띄워 확인**, 2026-11-27. 조합 시험의 프로브가 이렇게 실린다). 그 파일이 `dsh.client`가 있는 패키지의 호스트 진입점이면 **브라우저 절반도 같이 실린다**(**띄워 확인**, 2026-11-29: 번들에 없는 견본 플러그인 `@cs/ui-kit-showcase`를 `packages/ui-kit-showcase/showcase.patch.yml`의 `name: ./src/index.ts`로 실어 화면과 `<style data-plugin>`을 봤다). `--patch`의 행에 패키지 이름을 적으면 dsh는 그 이름을 **프로필 디렉터리에서** 찾는다: 프로필에 설치하지 않은 워크스페이스 패키지는 `Cannot find package … imported from <프로필>`로 실리지 않는다(**띄워 확인**, 2026-11-29. 루트 `package.json`에 넣어도 같다).
- 패치 파일의 내용은 JSON이어도 된다(JSON은 YAML이다. **띄워 확인**, 2026-11-27).
- 행의 `config` 값에 `!!js <식>`을 쓰면 dsh가 띄울 때 그 식을 계산한다. 번들의 `cs-project` 행이 `projectsFolder: !!js process.env.CS_PROJECTS_FOLDER || undefined`로 환경 변수를 읽는다(**띄워 확인**, 2026-11-27: 변수를 주면 그 값이, 없거나 비어 있으면 값이 없는 것으로 넘어간다). 기본 제공 번들도 같은 꼴을 쓴다(**소스 확인**).
- 행을 지우는 키는 없다. 끄려면 그 `id`에 `disabled: true`를 준다(**소스 확인**).
- **행의 `apply`가 던져도 dsh는 뜬다.** `dsh: warning: 1 entry did not activate`와 그 행의 스택을 찍고 계속 간다. 필수 플러그인이 못 뜰 때만(예: 브라우저 번들이 없을 때의 `modules`) `dsh: startup failed: …`로 종료 코드 1이다(**띄워 확인**, 2026-11-27). 그래서 조합 시험의 `launchDsh`는 출력에 `did not activate`가 있으면 실패로 본다.
- 기동은 주소 줄까지 약 1.2초다. SIGTERM을 받으면 정리하고 약 0.8초 뒤 종료 코드 0으로 끝나고(정리 한도는 5초, **소스 확인**), SIGINT는 종료 코드 130이다. 웹 프로필은 자식 프로세스를 두지 않았다(**띄워 확인**, 2026-11-27).
- 같은 home을 두 dsh가 동시에 쓰는 것을 막는 잠금은 없다(세션 파일과 설정 쓰기에만 잠금이 있다. **소스 확인**).
- 업스트림 안내: `docs/user/develop/basic/publish.md`.

### 워크트리와 DSH_HOME

`DSH_HOME`에는 프로필(설정 화면에서 바꾼 값 포함), 자격 증명(`.credentials.yaml`, 모델 키), 세션이 들어 있다. 프로필은 번들을 **절대 경로**로 링크한다. 이 저장소의 작업은 단계마다 `.claude/worktrees/<이름>`에서 하고 병합 뒤 그 워크트리를 지운다(`AGENTS.md` "브랜치·커밋·병합"). 이 셋이 부딪친다.

**정해진 방식**(사용자가 고름, 2026-11-26): **본 체크아웃의 `.dsh-home` 하나를 모든 워크트리가 같이 쓰고, 스크립트가 띄울 때마다 번들 링크를 지금 워크트리로 다시 건다.** 모델 키와 설정이 단계를 넘어 남는다.

- `scripts/dsh-env.ts`가 `git rev-parse --git-common-dir`로 본 체크아웃을 찾아 그 아래 `.dsh-home`을 home으로 쓴다. 어느 워크트리에서 돌려도 같은 home이다. `.gitignore`에 들어 있다.
- `pnpm dsh:profile`·`dsh:start`·`dsh:config`는 먼저 프로필을 맞춘다. 프로필이 없으면 `web` 템플릿으로 만들고(`--from-default-profile`은 있던 프로필을 덮어쓰므로 없을 때만 돌린다), 프로필 `package.json`의 `@cs/bundle` 링크가 지금 체크아웃의 `packages/bundle`이 아니면 `dsh plugin --profile comfy-studio add <그 경로>`로 다시 건다.
- 다시 거는 데는 약 0.5초가 걸린다. `bundles` 목록에 번들이 겹쳐 들어가지 않고 프로필의 `cordis.patch.yml`(설정 화면에서 바꾼 값)은 그대로 남는다(**띄워 확인**, 2026-11-25).
- **링크는 한 번에 한 워크트리만 가리킨다.** 한 워크트리에서 띄워 둔 채 다른 워크트리에서 띄우면 먼저 띄운 쪽의 링크가 바뀐다. 두 곳에서 동시에 띄울 때는 한쪽에 `DSH_HOME=<다른 경로>`를 준다. 환경 변수가 있으면 스크립트는 그 경로를 쓴다.
- 워크트리를 지운 뒤에는 링크가 없는 경로를 가리킨다. 다음에 어느 체크아웃에서든 `pnpm dsh:profile`이나 `pnpm dsh:start`를 돌리면 다시 걸린다(**띄워 확인**, 2026-11-26).
- 조합 시험은 띄울 때마다 새 임시 home을 쓴다("띄워서 확인하는 법"). 개발용 home의 키와 설정을 건드리지 않는다.
- 버린 안: 워크트리마다 home을 두는 것(워크트리를 지우면 모델 키와 설정이 같이 사라진다), 저장소 밖에 공용 home을 두는 것.

## 플러그인 패키지 하나의 모양

호스트 절반은 패키지의 기본 진입점이고, 브라우저 절반은 `exports["./client"]`다(**띄워 확인**).

```json
{
  "name": "@cs/ui-shell",
  "type": "module",
  "main": "src/index.ts",
  "exports": { ".": "./src/index.ts", "./client": "./lib/client.js", "./package.json": "./package.json" },
  "dsh": { "client": { "platform": "web", "inject": ["@deepseek-ai/dsh-client-ui-renderer"] } }
}
```

```ts
// src/index.ts — 호스트 절반. 브라우저 절반만 있는 패키지도 이 파일은 있어야 한다.
import type { Context } from "@deepseek-ai/cordis";
export const name = "cs-ui-shell";
export function apply(_ctx: Context): void {}
```

패키지 안의 자리(1-1에서 정했다. `docs/archive/PLAN_1-1.md` "만든 것"):

```
package.json
tsconfig.json           호스트 프로그램(src/ 중 src/client/ 밖, Node 타입)
tsconfig.client.json    브라우저 프로그램(src/client/, DOM, JSX). 루트의 tsconfig.client.base.json을 extends만 한다
src/index.ts            호스트 절반
src/client/index.ts     브라우저 절반의 진입점
src/client/*.tsx, *.module.css, strings.ts
lib/client.js           브라우저 번들(빌드 결과, .gitignore)
```

- **호스트 절반은 `.ts` 그대로 내보낸다**(1-1에서 정했다. `docs/DECISIONS.md` "확정", 2026-11-27). 빌드하지 않는다. 그래서 지울 수 있는 문법만 쓰고(enum·생성자 매개변수 속성 금지) 상대 import에는 `.ts` 확장자를 붙인다. `@deepseek-ai/cordis`의 타입을 `import type`으로 쓰는 `src/index.ts`의 `apply`가 기동 때 불린다(**띄워 확인**, 2026-11-26).
- 호스트 절반만 있는 플러그인은 `exports["./client"]`와 `dsh.client`를 빼면 된다(1-0의 빈 플러그인이 그 모양이었다).
- `dsh.client`가 있으면 `./client` export가 반드시 있어야 한다. 없으면 기동이 실패한다(**소스 확인**).
- `dsh.client.inject`는 패키지 이름 목록이고 정보용이다. 실행 순서를 정하지 않는다. 순서는 Cordis가 `inject`에 적힌 **서비스**를 기다리는 것으로만 정해진다(**소스 확인**: 업스트림 `packages/client/AGENTS.md`).
- 브라우저 번들은 **띄우기 전에 빌드돼 있어야** 한다. dsh는 소스가 아니라 `lib/client.js`를 내보낸다. `pnpm dsh:start`는 띄우기 전에 빌드한다.
- 호스트 절반만 있는 플러그인을 우리 번들로 띄우면 기동 때 `apply(ctx)`가 불린다(**띄워 확인**, 2026-11-25).
- 링크된 패키지의 호스트 절반을 `.ts`로 두고 `main`과 `exports["."]`가 그 파일을 가리키게 해도 Node 24.22.3이 바로 읽는다(**띄워 확인**, 2026-11-25~26). Node 문서에 따르면 타입 지우기는 지울 수 있는 문법만 받고(enum·생성자 매개변수 속성은 안 된다) `node_modules` 안의 파일에는 적용되지 않는다. 링크된 패키지는 실제 경로로 풀려서 걸리지 않은 것으로 보인다(추정). 그래서 패키지를 링크가 아니라 타르볼로 설치하게 되면 호스트 절반도 JavaScript로 빌드해야 한다.

## 브라우저 절반

### 브라우저 번들 형식

dsh의 브라우저 쪽 모듈 로더는 아래 형식의 스크립트를 받는다. 업스트림의 빌드 프리셋(tsdown `clientBundle`, 업스트림 `packages/client/tsdown.client.ts`)은 저장소 안에만 있고 npm에 없어서, 같은 형식을 `scripts/build-client.ts`가 esbuild로 만든다(**띄워 확인**, 2026-11-26). 명세는 `docs/archive/PLAN_1-1.md` "빌드 스크립트 명세"에 있다.

```js
window.__ModuleLoader__.load({ id: "@cs/ui-shell", factory: (require) => { var module = { exports: {} }; var exports = module.exports;
/* esbuild가 만든 CJS 본문. 공유 모듈은 여기서 require("react/jsx-runtime")처럼 부른다 */
return module.exports; } });
//# sourceMappingURL=client.js.map
```

- `pnpm build`가 `packages/*` 가운데 `dsh.client`가 있는 패키지를 전부 빌드한다. 진입점은 `src/client/index.ts`(또는 `.tsx`), 결과는 `lib/client.js`와 `lib/client.js.map`이다.
- 번들을 실행하는 것은 팩토리를 등록할 뿐이고, 모듈 본문은 플러그인이 처음 쓰일 때 실행된다(**소스 확인**: 업스트림 `packages/client/modules/README.md` "Lazy-CJS model").
- **external은 공유 모듈 열한 개뿐이다**(아래 표). 정확히 같은 경로만 맞춘다.
- **빌드가 거절하는 import**: 표에 없는 `@deepseek-ai/*`의 값 import, 표에 없는 `react`·`react-dom`·`scheduler`와 그 하위 경로, `.module.css`가 아닌 `.css`. 업스트림 프리셋의 "purity" 게이트를 본뜬 것이다(업스트림은 일부 `@deepseek-ai/*` 계약 패키지를 싣도록 허용한다. 우리는 아직 허용 목록이 없다).
- 타입만 가져오는 import는 esbuild가 지우므로 걸리지 않는다. 다만 `verbatimModuleSyntax` 아래에서 `import { type X } from "…"`는 `import {} from "…"`로 남아 값 import가 된다. **`import type { X } from "…"`로 쓴다**(2026-11-26에 빌드가 거절하는 것을 봤다).
- 그 밖의 서드파티 패키지는 브라우저 번들에 같이 실린다. 빌드가 끝나면 패키지마다 크기와 같이 실린 패키지 이름을 찍는다.
- 진입점은 TSX와 JSX 자동 런타임을 쓴다(`react/jsx-runtime`은 공유 표에 있다).
- 줄이지 않는다. ASCII가 아닌 글자는 `\uXXXX`로 나간다(esbuild 기본값).
- **소스맵**: dsh는 플러그인 번들을 묶음 스크립트(`/plugins/??…`)로 내보내고 그 끝에 묶음 맵의 참조를 붙인다. 그 맵(Indexed Source Map)에 우리 `.tsx`가 소스 내용과 함께 들어 있다(**띄워 확인**, 2026-11-26). `/plugins/<패키지>/client.js.map`이라는 주소는 없다(404).
- `dsh.client.external`은 우리 빌드가 아직 받지 않는다(있으면 오류).

### CSS

**CSS Modules로 싣는다**(1-1에서 정했다. `docs/DECISIONS.md` "확정", 2026-11-27). `x.module.css`를 import하면 클래스 이름 표를 받는다.

```tsx
import styles from "./Brand.module.css";
<span className={styles.name} />     // 실제 클래스는 cs-W6SYKq-name 같은 모양이다
```

- 빌드가 lightningcss로 클래스 이름을 `cs-[hash]-[local]`로 바꾸고, CSS를 번들 안에 문자열로 넣는다. 팩토리가 실행될 때 `<style data-plugin="<패키지>" data-plugin-css="<패키지>/<파일>">`로 `<head>`에 들어간다(**띄워 확인**, 2026-11-26).
- 업스트림 프리셋과 같은 방식이다. dsh 로더는 플러그인이 내려갈 때 `style[data-plugin]`이 그 패키지인 태그를 지운다(**소스 확인**: 업스트림 `packages/client/modules/src/client/entry-lifecycle.ts`. 내려 보지는 않았다).
- 클래스 이름 무늬가 업스트림(`[hash]_[local]`)과 다른 것은 일부러다. dsh 기본 요소를 숨기는 접미사 선택자(`[class$="_newSession"]`, "dsh 내부에 기대는 장치")가 우리 클래스에 걸리지 않게 한다.
- 클래스가 없는 선택자는 바뀌지 않고 그대로 나간다. `button[class$="_newSession"]` 같은 속성 선택자와 `:global(.이름)`이 그렇다(lightningcss 1.33.0으로 변환해 봤다, 2026-11-26). 그래서 dsh 기본 요소를 숨기는 규칙도 `.module.css`에 둘 수 있다. 클래스가 하나도 없는 파일은 `import "./chrome.module.css";`처럼 이름 없이 불러오면 스타일이 들어간다(**띄워 확인**, 2026-11-28: `packages/ui-shell/src/client/chrome.ts`. oxlint의 `import/no-unassigned-import`는 그 줄에서만 끈다).
- `.module.css`가 아닌 `.css`는 빌드가 거절한다. 업스트림 프리셋은 맨 `x.css`(전역 주입)와 `x.css?inline`(문자열)도 받는다. 필요해지면 `scripts/build-client.ts`에 더한다.
- 타입은 루트의 `types/css-modules.d.ts`가 준다(`Readonly<Record<string, string>>`).

### 공유 모듈 표

브라우저 절반이 external로 둘 수 있는 것은 셸이 미리 심어 둔 아래 열한 개뿐이다(`packages/client/web/src/platform.ts`의 `PLATFORM_MODULES`, **소스 확인**).

```
react  react/jsx-runtime  react-dom  react-dom/client  @deepseek-ai/cordis  zod  @tanstack/react-virtual
@deepseek-ai/dsh-client-store  @deepseek-ai/dsh-client-ui-slots
@deepseek-ai/dsh-client-ui-primitives  @deepseek-ai/dsh-client-ui-dockkit
```

- 표에 있는 것은 브라우저 번들에 싣지 않는다. 실으면 React가 둘이 된다.
- 표에 없는 서드파티 라이브러리는 브라우저 번들에 같이 실린다(private copy).
- 표에 없는 `@deepseek-ai/*`에서 **값**을 가져오면 안 된다. 타입만 가져오는 것은 괜찮다.
- 표 밖의 dsh 모듈이 꼭 필요하면 `dsh.client.external`에 정확한 import 경로를 적는 길이 있다. 업스트림은 이것을 기능 플러그인의 의존 수단으로 쓰지 말라고 한다(**소스 확인**).
- 버전(dsh 0.2.2-rc.5가 싣는 것): React 18.3.1, zod 4.6.6, `@tanstack/react-virtual` 3.14.10.

### 타입을 얻는 패키지

타입은 dsh 패키지를 devDependency로 넣어 얻는다. 값이 아니라 **타입만** 가져온다(`import type`). npm에서 이 패키지들의 `latest`는 옛 버전이므로(예: `dsh-client-ui-primitives`는 0.0.1-rc.1) **`0.2.2-rc.5`를 명시**한다. `@deepseek-ai/cordis`만 4.1.0이다. `@types/react`는 18을 쓴다.

`ctx`의 서비스 타입은 그 서비스를 선언한 패키지의 `/client` 진입점을 타입으로 불러오면 붙는다(선언 병합). 예: `import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'`.

| 쓰려는 것                                  | 타입이 선언된 패키지(**소스 확인**)                                                                                          |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `ctx.slots`                                | `@deepseek-ai/dsh-client-ui-renderer/client`                                                                                 |
| `ctx.sidebarRight`, `ctx.sidebarRightTabs` | `@deepseek-ai/dsh-client-ui-sidebar-right/client`                                                                            |
| `ctx.workspaces`                           | `@deepseek-ai/dsh-api-workspace-controller/client`                                                                           |
| `ctx.sessions`                             | `@deepseek-ai/dsh-api-session-controller/client`                                                                             |
| `ctx.uiWorkspace`                          | `@deepseek-ai/dsh-client-ui-workspace/client`                                                                                |
| `ctx.theme`                                | `@deepseek-ai/dsh-client-ui-theme/client`                                                                                    |
| `ctx.layout`                               | `@deepseek-ai/dsh-client-ui-layout/client`                                                                                   |
| `ctx.locale`                               | `@deepseek-ai/dsh-client-locale/client`                                                                                      |
| 슬롯 이름과 그 props                       | 그 슬롯을 선언한 패키지의 `/client`(대화는 `dsh-client-ui-conversation`, 세션 훅은 `dsh-client-ui-session`, 사이드바는 `dsh-client-ui-sidebar`) |
| 슬롯 props의 타입 도구                     | `@deepseek-ai/dsh-client-ui-slots`(`PropsRuntime<'슬롯 이름'>`, `PropsRenderSlots`, `PropsRenderFactories`, `InjectFace`)    |
| id 타입                                    | `@deepseek-ai/dsh-session/types`(`SessionId`), `@deepseek-ai/dsh-workspace/types`(`WorkspaceId`)                             |

- DreamVerse의 `@dv/ui-shell`은 devDependency로 `cordis`, `dsh-api-session-controller`, `dsh-api-workspace-controller`, `dsh-client-locale`, `dsh-client-ui-conversation`, `dsh-client-ui-layout`, `dsh-client-ui-primitives`, `dsh-client-ui-renderer`, `dsh-client-ui-session`, `dsh-client-ui-sidebar`, `dsh-client-ui-sidebar-right`, `dsh-client-ui-slots`, `dsh-client-ui-workspace`, `dsh-session`, `dsh-workspace`를 둔다(**소스 확인(DreamVerse)**).
- npm에 올라온 0.2.2-rc.5 패키지에 타입 선언이 실려 있다. 이 타입으로 `@cs/ui-shell`의 브라우저 절반을 타입 검사한다(2026-11-26). 타입이 실제로 걸리는지는 일부러 틀린 코드로 봤다: 없는 슬롯 이름, 목록 슬롯에 `id` 없는 등록, 서비스의 없는 멤버, 타입을 불러오지 않은 서비스, 슬롯 props와 `use<이름>` 선택자의 타입이 모두 오류가 된다.
- **`@deepseek-ai/dsh-client-store`를 devDependency에 같이 넣는다.** `dsh-client-ui-slots`의 타입이 훅 타입(`SnapshotSelectorHook` 등)을 거기서 가져오는데 의존성으로 따라오지 않는다. 빠지면 `skipLibCheck` 아래에서 그 타입들이 조용히 `any`가 된다(2026-11-26).
- `@deepseek-ai/dsh`를 설치해도 `dsh-client-ui-slots`, `dsh-client-ui-primitives`, `dsh-client-store`는 `node_modules`에 들어오지 않는다. 쓰는 패키지가 직접 넣는다(2026-11-26).
- `@cs/ui-shell`이 지금 두는 것(3-0, 2026-11-28): `cordis` 4.1.0, `dsh-api-session-controller`, `dsh-api-workspace-controller`, `dsh-client-store`, `dsh-client-ui-conversation`, `dsh-client-ui-layout`, `dsh-client-ui-primitives`, `dsh-client-ui-renderer`, `dsh-client-ui-session`, `dsh-client-ui-sidebar`, `dsh-client-ui-sidebar-right`, `dsh-client-ui-slots`, `dsh-client-ui-workspace`, `dsh-session`, `dsh-workspace`(0.2.2-rc.5), `@types/react` 18.3.32, 그리고 타입만 읽는 `@cs/api`(`workspace:*`).
- **브라우저 프로그램에 dsh의 호스트 타입이 섞이면 서비스의 타입이 뒤바뀐다**(2026-11-28에 밟았다). `@deepseek-ai/dsh-tools`의 타입은 `dsh-agent`를 거쳐 `dsh-session`의 호스트 선언을 끌고 오고, 그 선언의 `Context.sessions: SessionStore`가 클라이언트의 `ISessions`를 덮는다. 그러면 `ctx.sessions.list`가 타입 오류가 된다(`tsc --explainFiles`로 경로를 봤다). 브라우저 절반이 타입으로 가져오는 우리 모듈은 dsh의 호스트 패키지를 타입으로도 가져오지 않아야 한다. 그래서 `@cs/api/wire`는 `@cs/project/types`(호스트 모듈을 가져오지 않는 얼굴)만 가져오고, 연산 선언의 타입 `WireOperation`은 `packages/api/src/wire-operation.ts`로 떼었다(`docs/ARCHITECTURE.md` "화면용 API").
- 브라우저 프로그램의 `tsconfig`는 `moduleResolution: bundler`, `module: preserve`, `jsx: react-jsx`, `lib`에 DOM이다(루트 `tsconfig.client.base.json`). Node 타입은 넣지 않는다.
- oxlint의 `import/no-empty-named-blocks`와 `unicorn/require-module-specifiers`는 `import type {} from …`을 막으므로 껐다. `react/hooks`(컴파일러식 검사)는 props로 받은 훅을 막으므로 끄고, 대신 `react/rules-of-hooks`를 켰다(`docs/archive/PLAN_1-1.md` "린트 규칙").

### 진입점

브라우저 절반은 `inject`(기다릴 서비스 이름)와 `apply(ctx)`를 export한다(**띄워 확인**).

```ts
// packages/ui-shell/src/client/index.ts에서 추렸다(2026-11-28).
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client"; // ctx.slots
import type {} from "@deepseek-ai/dsh-client-ui-sidebar/client"; // 슬롯 sidebar.*
import type {} from "@deepseek-ai/dsh-client-ui-workspace/client"; // ctx.uiWorkspace
import { Navigator } from "./Navigator.tsx";

export const inject = ["slots", "sidebarRightTabs", "sidebarRight", "workspaces", "sessions", "uiWorkspace", "layout"];

export function apply(ctx: Context): void {
  // 슬롯 등록은 아래 "슬롯" 참고
}
```

- 스타일은 CSS Modules로 싣는다(위 "CSS"). 2026-11-24에 확인한 다른 방식은 문자열 CSS를 `ctx.effect` 안에서 `<style>`로 넣고 그 정리 함수에서 빼는 것이다. 지금은 쓰지 않는다.
- `ctx.slots.inject(…)`는 `apply`에서 바로 부른다(업스트림 패키지들이 그렇게 쓴다). 2026-11-24~25의 시험 코드는 `ctx.effect(() => ctx.slots.inject(…))`로 감쌌고 그것도 동작했다.

### 업스트림의 브라우저 코드 규칙

업스트림 `packages/client/AGENTS.md`와 `docs/subsystems/slots.md`가 저장소 안 패키지에 요구하는 규칙이다(**소스 확인**). 우리도 따른다.

- **React 컴포넌트는 `ctx`를 보지 않는다.** `ctx`는 `apply`와, 등록할 때 넘기는 `inject` 함수 안에서만 쓴다.
- React 컴포넌트가 받는 것은 슬롯이 주는 props다: 부모가 준 데이터, `renderSlot`, `renderFactorySlot`, 틀이 만든 훅(`useSession`, `useSessions`, `useWorkspaces`, `useStore` 등. 전체 목록은 업스트림 `docs/subsystems/slots.md` "Framework-provided hooks"), 그리고 등록 때 `inject`가 돌려준 값과 콜백.
- 바뀌는 값이 오는 길은 셋이다: 부모의 props, React 컴포넌트의 지역 상태, 등록 때 선언한 store. React 컴포넌트 안에서 `useSyncExternalStore`로 직접 구독하지 않는다. 등록자만 아는 반응형 값은 `inject`가 돌려주는 객체의 `hooks` 칸에 넣으면(`getSnapshot`·`subscribe`를 가진 값) 틀이 `use<이름>(selector)` 훅으로 바꿔 준다.
- `/client` 진입점은 `apply`와 `inject`(있으면 `Config`)만 값으로 export한다. React 컴포넌트가 타입으로만 쓰는 store 팩토리는 예외다.
- 기능 플러그인이 다른 기능 플러그인의 값을 런타임에 import하지 않는다. 동작은 주입된 서비스로, UI는 슬롯으로 넘긴다.
- 등록은 `apply` 안에서만 한다. 모듈 최상위에 부작용을 두지 않는다.
- 색은 토큰으로, 화면 문자열은 로케일 사전으로. 문자열 쪽은 이 저장소에서 따르지 않는다: 우리 화면의 문자열은 패키지의 `strings.ts`에 한국어로 둔다(사용자가 정했다, 2026-11-28. "그릴 재료"의 "언어").

**주의**: 2026-11-24~25의 시험 코드는 빨리 확인하려고 `ctx`의 값을 모듈 변수와 수동 구독으로 React 컴포넌트에 넘겼다. "화면 교체"와 "채팅을 우측 탭으로 옮기는 코드"의 조각은 그때의 동작 확인용이다. 실제 구현은 위 규칙대로 쓴다. 규칙대로 쓴 셸 전체(`inject`의 값·콜백·`hooks`, 슬롯이 주는 훅)는 3-0에서 **띄워 확인**했다(2026-11-28, `packages/ui-shell/src/client`). `locale` 칸은 1-6의 실험에서 띄워 봤고 쓰지 않기로 했다("그릴 재료"의 "언어"). `store` 칸은 아직 띄워 보지 않았다.

우리 셸은 `ctx`를 쓰는 곳을 다섯 파일로 묶었다: `index.ts`(등록), `host.ts`(dsh 서비스를 좁은 인터페이스 `ShellHost`로 감싼다. 문자열 id를 dsh의 브랜드 id로 바꾸는 곳도 여기 하나다: 단언하지 않고 dsh 스냅샷에서 찾아 쓴다), `actions.ts`·`follow.ts`(`ShellHost`만 본다. 그래서 단위 시험이 Cordis 없이 손으로 만든 호스트로 돈다), `views.ts`, `chrome.ts`.

## 슬롯

화면의 모든 자리는 슬롯이다. 플러그인은 슬롯에 React 컴포넌트를 등록한다(**띄워 확인**).

```js
ctx.effect(() => ctx.slots.inject('main.conversation', () =>
  ctx.slots.register({ name: 'main.conversation', priority: -1 }, Center)))
```

- `ctx.slots.inject(이름, 등록 함수)`는 그 슬롯이 선언될 때까지 기다렸다가 등록하고, 선언이 사라지면 뺀다. 다른 패키지의 슬롯에 등록할 때는 항상 이 형태를 쓴다.
- 슬롯 종류(**소스 확인**): `single`(우선순위가 이긴 하나만 그린다), `list`(여럿, `id`로 구분), `keyed`(`key`로 고른다), `chain`(먼저 맞는 것), `hoc`(바깥을 감싼다).
- `priority`는 **낮을수록 이긴다.** 기본 항목이 있는 `single` 슬롯에 `priority: -1`로 등록하면 그 자리가 교체된다.
- 범위(`scope`): `root`, `session`, `session-maybe`. 세션 범위 슬롯의 React 컴포넌트는 `sessionId`를 props로 받는다.
- **Factory 슬롯**은 여러 곳에서 다시 그릴 수 있게 선언된 조립이다. 슬롯 props의 `renderFactorySlot(이름, 속성, { slots })`으로 그린다. 대화 본문 `conversation.content`가 그렇다("채팅을 우측 탭으로 옮기는 코드").
- 소스에서 찾은 슬롯 선언은 약 180개다(시험용 포함). 전체 목록은 업스트림 `packages/extensions/cordis-client-runner/src/client/slot-catalog.ts`에 있다.

규칙대로 `ctx`의 값을 React 컴포넌트에 넘기는 등록(**띄워 확인**, 2026-11-26에 1-1의 시험용 컴포넌트로, 2026-11-28에 셸로. `packages/ui-shell/src/client`에서 추렸다. 근거는 업스트림 `docs/subsystems/slots.md` "Developer-provided injection"):

```tsx
// contract.ts — 등록이 넘기는 얼굴. apply에서 한 번 만든다.
interface Observable<T> { getSnapshot(): T; subscribe(listener: () => void): () => void }

export interface ShellInjected {
  actions: ShellActions;                                  // 콜백 묶음
  hooks: {                                                // 관찰 가능한 값. `use<이름>(selector)`로 온다
    shell: Observable<ShellState>;                        // useShell
    views: Observable<readonly CenterViewTab[]>;          // useViews
  };
}

// Navigator.tsx — React 컴포넌트. ctx를 보지 않는다.
type Props = PropsRuntime<"sidebar.workspaces"> & InjectFace<ShellInjected>;

export function Navigator({ wide, actions, useShell, useWorkspaces, usePanelInfo }: Props) {
  const projects = useShell((state) => state.projects);   // 등록이 넘긴 훅
  const page = usePanelInfo((info) => info.activePanelId); // 슬롯이 주는 훅
  return <button onClick={actions.goHome}>…</button>;
}

// index.ts — apply 안. ctx의 서비스는 여기서만 쓴다.
const injected: ShellInjected = { actions, hooks: { shell: store, views: followCenterViews(ctx) } };
ctx.slots.inject("sidebar.workspaces", () =>
  ctx.slots.register({ name: "sidebar.workspaces", priority: -1, inject: () => injected }, Navigator));
```

- React 컴포넌트의 props 타입은 `PropsRuntime<"슬롯 이름">`(부모가 주는 값과 틀의 훅)과 `InjectFace<등록이 돌려주는 타입>`(`hooks` 칸이 `use<이름>` 훅으로 바뀐 모양)의 교차다. `hooks` 자체는 props로 오지 않는다(타입에서도 빠진다).
- `hooks`에 넣는 값은 `getSnapshot`이 다음 변경까지 **같은 참조**를 돌려줘야 한다(업스트림 규칙: "Keep observable source and snapshot identities stable between changes"). 서비스의 "스냅샷 읽기 + 변경 이벤트" 쌍이 그대로 맞는다. 우리 저장소(`store.ts`)는 값이 바뀔 때만 새 객체를 만든다.
- 훅에 넘기는 선택자는 원시값이나 이미 있는 객체를 돌려준다. 선택자 안에서 배열이나 객체를 새로 만들면 렌더가 되풀이된다. 목록은 선택자 밖에서 `useMemo`로 만든다.
- 목록(`list`) 슬롯에 등록할 때는 `id`가 필수다. 빠지면 타입 오류다.
- **자식 슬롯을 우리가 선언할 수 있다**(**띄워 확인**, 2026-11-28). 등록 옵션의 `children`에 `{ "cs.center.view": { kind: "list", scope: "root" } }`를 적고, 타입은 `@deepseek-ai/dsh-client-ui-slots`의 `SlotMap`에 선언 병합으로 더한다(`packages/ui-shell/src/client/contract.ts`). 그 React 컴포넌트는 `renderSlot("cs.center.view", { …소유자 props }, { only: id })`로 항목 하나만 그린다. 다른 등록이 그 슬롯에 `id`·`order`·`label`(문자열 또는 함수)로 등록하면 그려진다. 등록된 항목의 목록은 `ctx.slots.entriesOfSlot(이름)`과 `ctx.slots.subscribe(이름, 듣는 함수)`로 읽고, 이름표는 `resolveSlotLabel`로 푼다(`views.ts`). 화면 둘을 임시로 등록해 순서대로 탭이 생기고 고른 것만 그려지는 것을 봤다. 조합 시험에는 등록하는 패키지가 없어 빈 상태만 본다(3-2에서 갤러리가 등록하면 그 시험이 본다).
- **`hoc` 슬롯은 감싸는 자리다**(**띄워 확인**, 2026-11-28). 차지한 React 컴포넌트가 원래 내용을 `children`으로 받고 무엇을 그릴지 정한다. `sidebar.session.action`(새 세션 버튼)에 `children`을 그리지 않는 React 컴포넌트를 등록해 버튼을 우리 것으로 바꿨다(`NewProjectButton.tsx`). 등록에는 `id`를 준다.

이 프로젝트에 관계있는 슬롯(이름, 종류/범위):

| 영역           | 슬롯                                                                                                                                                                                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 틀             | `main`(keyed/root), `main.conversation`(single/session-maybe), `shell.overlay`(list/root), `shell.leading`(single/root), `shell.bottom`(single/root)                                                                                                                                                                     |
| 왼쪽 사이드바  | `sidebar`(single/root), `sidebar.brand.name`·`sidebar.brand.mark`(single/root), `sidebar.workspaces`(single), `sidebar.panellist`(list/root), `sidebar.settings`(single/root), `sidebar.footer.action`(list/root)                                                                                                        |
| 우측 패널      | `sidebar.right.pane.tab`(keyed), `sidebar.right.pane.tab.title`(keyed), `sidebar.right.tab.menu.item`(list/session)                                                                                                                                                                                                      |
| 대화           | `conversation.session`(single/session), `conversation.view`(list/session), `conversation.header`(single/session-maybe), `conversation.composer`(chain/session), `conversation.input.left`·`.right`·`.dock`·`.overlay`(list/session), `conversation.hero.*`                                                               |
| 채팅 본문      | `conversation.chat.node`(keyed), `conversation.chat.turnTail`(list/session), `conversation.chat.markdown.fence`(hoc/session), `conversation.chat.assistant-actions`(list/session), `tool.call.toolview`(keyed), `tool.call.images`(single/session)                                                                       |
| 설정           | `settings.section`(list/root), `settings.general.item`(list/root), `settings.models.provider-card`(keyed/root), `settings.action`(list/root)                                                                                                                                                                             |

### 설정 화면의 절 (3-5의 준비에서 확인한 것)

**띄워 확인**(견본 플러그인 `@cs/ui-kit-showcase`의 "부품 견본" 절, 조합 시험 `tests/integration/settings-section.test.ts`, 2026-11-30).

- 등록: `ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", id, order, label: () => 글 }, 컴포넌트))`. 등록한 React 컴포넌트가 절의 본문 전체이고 owner props `{ close }`를 받는다(`close()`는 설정 창을 닫는다). dsh는 제목을 그리지 않는다. 제목은 우리가 그린다.
- 절 목록에는 `label()`의 글이 뜬다. 아이콘을 주지 않으면 톱니 모양이 든다. 순서는 `order`다: General, Models, Built-in plugins, Agent presets 다음에 `order: 900`인 우리 절이 왔다.
- 설정 창은 1400×900 창에서 800×800의 가운데 대화상자이고, 절의 본문은 약 470 px 폭이다. `768 px` 아래에서는 전체 뷰포트 모달로 열리고 상단의 가로 `nav button` 줄로 절을 고른다(**띄워 확인**, 2026-12-01, `tests/integration/mobile.test.ts`에서 `390×844`의 "ComfyUI 서버" 절 확인).
- 슬롯의 타입은 설정 패키지(`@deepseek-ai/dsh-client-ui-settings`)가 선언한다. 그 패키지를 의존성에 두지 않은 견본은 `SlotMap`에 `"settings.section": { kind: "list"; scope: "root"; owner: { close(): void } }`를 직접 선언했다. 3-5의 화면 패키지(`@cs/ui-settings`)도 같은 선언을 직접 한다(`contract.ts`. 의존성을 더하지 않았다).
- dsh의 절 순서(**소스 확인**): Account -10, General 0, Models 10, Built-in plugins 15, Agent presets 20. 우리 "ComfyUI 서버" 절은 12다(**띄워 확인**: Models 다음에 온다. 3-5).
- **우리 셸에서 설정을 여는 길**: 사이드바 아래의 계정 버튼(`aria-label="Account menu"`) → 메뉴의 "Settings". 창은 `[role="dialog"][data-shortcut-modal="settings"]`이고 절 목록은 그 안의 `nav button`이다.

### 채팅 안의 슬롯 (3-4에서 쓴 것)

- **`tool.call.toolview`는 열쇠가 도구 이름 그대로인 keyed 슬롯이다**(와일드카드가 없다). 도구마다 `ctx.slots.register({ name: "tool.call.toolview", key: <도구 이름>, inject }, Component)`로 등록한다. props는 `ToolCallViewProps`(`@deepseek-ai/dsh-client-ui-tool/client`)이고 `phase`가 `preparing`·`start`·`result`다. 호스트 도구의 `output.presentationMeta`가 돌려준 값이 `result`의 `block.meta`(`unknown`)로 온다(**띄워 확인**, 2026-11-29: 우리 연산 도구의 메타로 카드를 그린다).
- **대화가 그려진 뒤에 한 등록도 적용된다**(**띄워 확인**, 2026-11-29). 새로고침 직후에는 dsh의 기본 줄이 잠깐 보였다가 우리 줄로 바뀐다.
- **등록한 항목은 기본 줄로 물러날 수 없다**(**소스 확인**, 2026-11-29: keyed 슬롯은 열쇠가 비었을 때만 `fallback`을 그린다. dsh의 기본 도구 카드는 내보내지 않는다). 그릴 것이 없는 결과도 등록한 쪽이 그려야 한다.
- **끝난 턴의 도구 호출은 두 겹으로 접힌다**(**띄워 확인**, 2026-11-29): 턴의 접힌 줄 `button[data-turn-process]`와, 그 안의 단계 묶음 `[data-step-process]`(본문은 `hidden="until-found"`). 접힌 도구 줄은 DOM에 남아 있어 `count()`에는 잡히지만 보이지 않는다. 턴이 열려 있는 동안에는 펼쳐져 있다.
- **`conversation.chat.turnTail`(list/session)은 `turn/end` 뒤에만 그려진다**(**띄워 확인**, 2026-11-29). 새로고침 뒤의 지난 턴에도 `status: "closed"`로 그려진다. owner의 `turn.turn`은 호스트의 `agents.turnBoundaryOf(session).lastTurn`과 같은 번호다(우리 제안의 `turn`). 이 슬롯은 `@deepseek-ai/dsh-client-ui-chat`이 선언하므로 그 패키지를 `dsh.client.inject`에 적는다.

## 화면 교체

DreamVerse의 `@dv/ui-shell`이 쓰는 장치다. 아래 표의 방법은 기본 dsh 0.2.2-rc.5 위에서 **띄워 확인**했다. 확인한 것은 장치(슬롯 교체, 우측 탭, 채팅 재배치, 프로젝트 만들고 열기)가 동작한다는 것이고, 그 시험 코드는 위의 주의대로 규칙을 따르지 않은 형태였다.

| 하려는 것                            | 방법                                                                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| 가운데를 우리 화면으로               | `main.conversation`에 `priority: -1`                                                                                       |
| 왼쪽의 작업공간 목록을 우리 목록으로 | `sidebar.workspaces`에 `priority: -1`                                                                                      |
| 왼쪽 사이드바 전체를 교체            | `sidebar`에 `priority: -1`(DreamVerse는 이것을 쓰지 않고 일부를 CSS로 숨겼다)                                              |
| 브랜드 이름과 마크                   | `sidebar.brand.name`·`sidebar.brand.mark`에 `priority: -1`(마크를 없애려면 `null`을 그리는 React 컴포넌트). 마크는 `size`(픽셀)를 props로 받고, 접힌 사이드바에도 그려진다 |
| 새 세션 버튼을 다른 버튼으로         | `hoc` 슬롯 `sidebar.session.action`에 `children`을 그리지 않는 React 컴포넌트를 등록한다(props `wide`). DreamVerse가 갈라진 뒤에 생긴 슬롯이다 |
| 가운데에 다른 패키지의 화면을 꽂기   | `main.conversation`에 등록할 때 자식 슬롯을 선언하고 `renderSlot`으로 그린다(위 "슬롯"의 자식 슬롯)                         |
| 가운데를 dsh의 페이지에서 대화로     | `ctx.layout.selectPanel(null)`. dsh의 페이지(Plugins 등)가 떠 있으면 `main.conversation`이 그려지지 않는다                  |
| 우측 패널에 탭 추가                  | `ctx.sidebarRightTabs.register(정의)` + `sidebar.right.pane.tab`에 `key: 정의의 id`로 본문 등록                            |
| 우측 탭 열기                         | `ctx.sidebarRight.openTab(kind)`                                                                                           |
| 채팅을 우측 탭으로                   | 탭 본문에서 Factory 슬롯 `conversation.content`를 그린다(아래)                                                             |
| 프로젝트 만들고 열기                 | 화면용 API(`POST /api/cs/projects`)로 만들고 → 그 작업공간이 `ctx.workspaces.list`에 나타나기를 기다린 뒤 → `ctx.uiWorkspace.openWorkspace(workspaceId)`(빈 세션을 다시 쓰거나 만들어 주 세션으로 연다). 2026-11-24의 시험은 `ctx.workspaces.create({ path })` → `ctx.sessions.create({ workspaceId })` → `ctx.uiWorkspace.openSession(sessionId)`였다 |
| 사이드바에 패널 아이콘 추가          | `sidebar.panellist`에 `{ id, order, label }` + `main`에 `key: 같은 id`(덧붙이기형. 지금 방향에서는 쓰지 않는다)            |

- `ctx.workspaces.create`의 `path`는 폴더의 절대 경로다. 시험에서는 시험이 준비한 폴더를 넘겼다. DreamVerse는 화면용 API(`/api/dv/projects/untitled`)에 새 폴더 경로를 물어 받고, 그 API는 "DreamVerse 폴더" 안에 빈 폴더를 만든다. 그 폴더의 위치는 dsh의 `defaultWorkspaceDirectory`(시스템의 문서 폴더를 기준으로 기본 작업공간 위치를 정한다)로 얻는다(**소스 확인(DreamVerse)**). 우리 쪽 위치는 2-0에서 정한다.
- 세션을 만들 때 어느 에이전트 프리셋을 쓸지 줄 수 있다(`ctx.sessions.create`의 `agentPreset`, **소스 확인**).
- DreamVerse 셸에는 프로젝트 안에서 세션을 바꾸는 부품이 있다(`packages/dv/ui-shell/src/client/SessionSwitcher.tsx`). 우리는 프로젝트 하나에 세션을 여럿 두고 내비게이터에서 고른다(사용자가 정했다, 2026-11-28). 위쪽 줄의 전환기는 두지 않았다.

우리 셸이 주 세션과 열린 프로젝트를 맞추는 법(3-0, **띄워 확인**, 2026-11-28. 규칙은 `packages/ui-shell/src/client/navigation.ts`, 근거는 업스트림 `packages/client/ui-workspace/src/client/navigation.ts`):

- **dsh가 주 세션을 고른다.** 기동 때 저장해 둔 세션(`localStorage`의 `dsh.sessions.current`)을 다시 연다. 없으면 가장 최근 작업공간의 빈 세션을 열고, 작업공간과 세션이 하나도 없으면 `workspaces.initializeDefault()`를 부른다(**소스 확인**).
- **열린 프로젝트는 주 세션을 따른다.** 가운데의 React 컴포넌트(슬롯 `main.conversation`, 범위 `session-maybe`)가 props의 `sessionId`를 저장소에 알리고, 그 세션을 가진 작업공간이 프로젝트면 그 프로젝트가 열린다. 그래서 새로고침하면 열려 있던 프로젝트가 돌아온다. 사용자가 이동을 시작했고 세션이 아직 옮겨 가는 중이면 따르지 않는다.
- **프로젝트를 열면 주 세션을 그 안으로 옮긴다.** 주 세션이 이미 그 프로젝트의 세션이면 그대로 둔다(빈 세션이어도. 방금 만든 새 채팅이 목록에서 사라지지 않는다). 아니고 가장 최근에 쓴 세션이 있으면 `ctx.layout.beginNavigation()` 뒤에 `ctx.uiWorkspace.openSession(id)`(앞의 호출이 dsh의 기동 복원을 끊는다. `openSession`은 스스로 끊지 않는다, **소스 확인**), 없으면 `ctx.uiWorkspace.openWorkspace(workspaceId)`다.
- **가운데는 누르자마자 바뀌고 주 세션은 조금 뒤에 옮겨 간다.** 그 사이에 새로고침하면 dsh는 앞의 세션을 되살린다(조합 시험이 이 틈에 걸렸다. 세션 줄이 활성으로 바뀐 것을 기다린 뒤에 새로고침한다).
- 화면용 API로 만든 프로젝트의 작업공간은 dsh의 작업공간 피드를 타고 클라이언트 목록에 온다. 작업공간 목록이 바뀔 때마다 프로젝트 목록을 다시 읽는다.
- 프로젝트를 목록에서 빼도 그 세션은 남는다. 주 세션이 그 세션이면 어느 프로젝트에도 속하지 않는 세션이 주 세션인 채로 홈이 보인다.

### 좁은 화면(모바일) 동작 (`< 768px`)

dsh 0.2.2-rc.5의 `< 768px` 레이아웃과 우리 셸(`@cs/ui-shell`)의 맞물림이다(`390×844`, `hasTouch: true`, `isMobile: true`로 `tests/integration/mobile.test.ts`에서 **띄워 확인**, 2026-12-01. 내부 구현 경로는 **소스 확인**).

- **왼쪽 사이드바 드로어**: 뷰포트 `< 768px`에서 왼쪽 사이드바가 오버레이 드로어(`data-sidebar-drawer`, 열기 버튼 `[data-sidebar-opener]`)로 바뀌고 CSS 변수 `--dsh-frame-leading-clearance`(드로어 버튼 너비 여백, 48px)와 `--dsh-frame-top-clearance`를 내놓는다. 우리 `Home`과 `ProjectFrame`의 위쪽 여백·padding이 이 변수로 열기 버튼과 겹치지 않게 비킨다(**띄워 확인**). 셸의 모든 내비게이션이 먼저 부르는 `ctx.layout.selectPanel(null)`은 좁은 화면에서 드로어도 자동으로 접는다(**띄워 확인**, `waitForDrawerClosed`).
- **우측 패널 전체화면과 펼침 복원**: `< 768px`에서 우측 패널이 열리면 자동으로 `100vw` 전체화면(`z-index: 40`, 왼쪽 드로어 열기 버튼 `z-index: 15`를 덮음)이 된다(**띄워 확인**). dsh `RightbarSeat`의 `useEffect`가 `Center`의 `useEffect` 뒤에 돌며 `localStorage`의 `dsh.sidebar-right.v1.<sessionId>`에 저장된 `expanded`를 되살린다(**소스 확인**). 우리 셸(`actions.ts`·`follow.ts`)은 좁은 화면에서 프로젝트 생성·열기·새로고침 때 채팅을 자동으로 열지 않고 `chatCollapseRequest`와 `queueMicrotask` 폴백으로 `ctx.sidebarRight.toggleExpanded()`를 불러 직전 데스크톱 펼침까지 접어 두며, 사용자가 "채팅"·"새 채팅"·세션 목록을 직접 누른 경우에만 전체화면 채팅을 연다(**띄워 확인**).
- **터치·모바일 CSS 규칙**: dsh 기본 입력창과 설정 필드가 `@media (pointer: coarse)`에서 `font-size: 16px` 이상(iOS Safari 자동 확대 방지)을 두고 `Rows.module.css`가 `@media (hover: none)`에서 행 액션을 노출하는 것에 맞춰(**소스 확인**), 우리 패키지(`@cs/ui-shell`, `@cs/ui-kit`, `@cs/ui-gallery`)도 `@media (hover: none), (pointer: coarse)`와 `@media (pointer: coarse)`를 맞췄다(**띄워 확인**: 유효 투명도 1과 `>= 16px`).

### 채팅을 우측 탭으로 옮기는 코드

```js
const CHAT_ID = '@cs/ui-shell/chat'

// 대화의 여러 뷰 중 채팅만 그린다.
function ChatOnlyView(props) { return props.renderSlot('conversation.session', { view: 'chat' }) }

function ChatTab({ renderFactorySlot }) {
  return h('div', { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
    renderFactorySlot('conversation.content',
      { variant: 'embedded', phase: 'active', hero: false },
      { slots: { views: ChatOnlyView } }))
}

ctx.effect(() => ctx.sidebarRightTabs.register({
  id: CHAT_ID, kind: 'cs-chat', priority: 'builtin', keepMounted: true, title: () => 'Chat',
  guide: [{ id: 'cs-chat', order: 30, title: () => 'Chat', description: () => 'Talk with the agent' }],
}))
ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
  ctx.slots.register({ name: 'sidebar.right.pane.tab', key: CHAT_ID }, ChatTab)))
```

- 이 코드로 우측 탭에 채팅 화면과 입력창이 그려지고, 메시지를 보내면 답·추론·도구 호출이 그려진다(**띄워 확인**, 2026-11-28. 아래 "실제 모델로 확인한 것"). 규칙대로 쓴 형태는 `packages/ui-shell/src/client/ChatTab.tsx`와 `index.ts`의 탭 등록이고, 조합 시험 `tests/integration/shell.test.ts`가 입력창에 글이 쳐지는 것을, `chat.test.ts`가 턴이 도는 것을 본다.
- **탭을 여는 `ctx.sidebarRight.openTab(kind)`는 화면에 그 세션의 자리가 마운트돼 있어야 한다.** 없으면 던진다("no session surface is mounted"). `ctx.sidebarRight.mounted`(관찰 가능한 값)가 그 세션을 줄 때 부르고, 던지면 다시 시도한다(`follow.ts`). 우측 패널의 탭과 펼침은 세션마다 따로다. `isExpanded()`는 자리가 없으면 `false`이고 `toggleExpanded()`는 자리가 없으면 던진다(**소스 확인**: 업스트림 `packages/client/ui-sidebar-right/src/client/service.ts`). 펼침 여부를 구독하는 값은 없다.
- **펼침은 세션마다 따로라서, 접어 둔 세션으로 돌아오면 접힌 채다.** 홈으로 갈 때 접은 패널은 그 세션의 것이다. 다른 프로젝트를 다녀온 뒤 돌아오면 dsh는 그 세션의 접힌 상태를 되살린다. 그래서 우리 셸은 사용자가 프로젝트나 채팅을 열 때마다 "채팅 요청"을 하나 올리고(`ShellState.chatRequest`), 그 이동이 연 세션의 자리가 마운트된 뒤에 탭을 다시 연다. 자리가 바뀌기 전에 열면 떠나는 세션의 탭이 열린다(**띄워 확인**, 2026-11-28: 조합 시험이 홈 → 둘째 프로젝트 → 홈 → 첫 프로젝트 순서로 채팅이 다시 보이는 것을 본다. 요청을 무시하게 망가뜨리면 실패한다).
- 채팅 탭의 내용은 탭을 닫지 않는 한 홈으로 가도 DOM에 남는다(`keepMounted`. 패널만 접힌다). 세션을 옮겨도 앞 세션의 탭 본문이 숨겨진 채 남으므로, 시험은 `[data-cs-chat]`의 개수가 아니라 보이는 것의 개수를 센다.
- `conversation.content`의 속성: `variant`는 `'main'` 또는 `'embedded'`, `phase`는 `'settling'`·`'hero'`·`'active'`, `hero`는 불리언, 지역 슬롯은 `views`와 `widthControls`다. 업스트림의 `ui-subagent/sidebar-chat`도 같은 Factory 슬롯을 쓴다(**소스 확인**).
- `renderFactorySlot`에 넘기는 지역 React 컴포넌트는 모듈 최상위 함수여야 한다. 렌더 중에 만들면 매번 다시 마운트된다(**소스 확인**).
- 탭 정의의 필드(**소스 확인**): `id`, `kind`, `multiple?`, `keepMounted?`, `patterns?`, `priority?`, `canOpen?`, `title(address)`, `guide?`.
- 가운데 React 컴포넌트는 슬롯 props로 `sessionId`, `useSessions(selector)`, `useWorkspaces(selector)`를 받는다. 예: `props.useSessions(s => s.byId[props.sessionId]?.title)`, `props.useWorkspaces(s => s.items.length)`.
- **같은 세션의 대화 본문을 두 곳에 그리지 않는다.** dsh는 세션마다 입력 편집기를 하나 두고 마지막에 마운트된 입력창에 묶으며, 입력창이 내려가면 연결을 푼다. 그래서 두 곳에 그렸다가 한쪽을 내리면 남은 쪽은 글자는 쳐지지만 전송이 안 된다(**소스 확인(DreamVerse)**: `packages/dv/ui-shell/src/client/tabs.tsx`의 주석. 0.2.2-rc.5에서 재현해 보지는 않았다). 가운데에서 대화를 빼고 우측 탭에만 둔다.

## 그릴 재료

### 기본 부품

`@deepseek-ai/dsh-client-ui-primitives`(공유 모듈). 브라우저 절반에서 값으로 가져와 쓸 수 있다(**띄워 확인**: `Button`, `Input`, `SegmentedControl`, `Tag`).

- 입력·동작: `Button`(`variant`: primary, ghost, outline, toolbar. `size`: md, sm. `icon`), `Input`, `Checkbox`, `Switch`, `SegmentedControl`(`id`, `value`, `options`, `onChange`, `label`), `SegmentedTabs`, `InlineEditor`
- 겹침: `Modal`, `Menu`·`MenuGroup`·`MenuItemButton`·`MenuSurface`, `Tooltip`, `HoverCard`, `Toast`, `ImageLightbox`
- 표시: `Tag`, `Pill`, `StateDot`, `TextShimmer`, `ShortcutKeys`, `PathLabel`, `FileTypeIcon`(색은 `--dsh-file-type-icon-color`로 덮을 수 있다고 그 JSDoc이 적는다. **소스 확인**, 2026-11-29), `ConnectionIndicator`, 아이콘 모음(실행 취소·다시 실행, 이미지, 오디오 아이콘은 없다. **소스 확인**, 2026-11-29)
- 에이전트 출력: `MarkdownText`, `CodeBlock`, `DiffBlock`, `TerminalBlock`, `JsonBlock`·`JsonTree`, `ReadBlock`, `SearchBlock`, `WebBlock`
- 설정: `SettingsForm`, `SettingsValueField`, `SettingsSecretField`(**띄워 확인**, 견본 플러그인의 설정 절과 조합 시험 `settings-section`, 2026-11-30)
  - `SettingsForm({ labels: { unavailable, readOnly, saveFailed, save, saving }, state: { available, writable, dirty, invalid, saving, failed }, onSave, onDiscard, children })`는 저장 버튼 하나만 그린다(`dirty && !invalid && !saving`일 때 켜진다). 버리기 버튼은 없고 `onDiscard`는 절을 떠날 때(언마운트) 불린다. `available`이 거짓이면 자식 대신 `unavailable`의 글을 그린다.
  - `SettingsValueField({ id, label, hint?, text, overridden, invalid, overriddenLabel, resetLabel, invalidLabel, disabled, onEdit, onReset, placeholder?, numeric?, help? })`. 쓰지 않아도 `overridden`·`invalid`와 세 이름표는 필수다.
  - `SettingsSecretField({ id, label, hint, text, disabled, onEdit, configured, stateLabel })`는 `type="password"`, `autocomplete="new-password"`인 입력과 `stateLabel`을 적은 표지를 그린다. 저장된 값을 보여 주는 길은 없다.
  - 부품이 그린 입력에는 준 `id`가 그대로 붙는다. 감싸는 요소에는 CSS 모듈 클래스뿐이라 시험은 `id`로 찾는다.
- 훅: `useClipboardCopy`, `useModalLayer`, `useDismissOnOutsidePointer`, `useAnchoredMaxHeight` 등

**없는 것**: 표, 슬라이더, 셀렉트·콤보박스, 트리, 카드, 일반 여러 줄 입력(`InlineEditor`는 textarea지만 자동 포커스·Enter 저장·최대 여섯 줄인 짧은 초안용이다). 3-1에서 `@cs/ui-kit`으로 만들었다(목록과 쓰는 법은 `docs/DESIGN.md`). 부품 목록은 업스트림 `packages/client/ui-primitives/README.md`의 "component catalog"가 기준이다.

### 색과 테마

- 색은 `--dsw-alias-*` 토큰으로 쓴다(**띄워 확인**: 라이트·다크가 따로 손대지 않아도 바뀐다). 자주 쓰는 것: `label-primary`·`-secondary`·`-tertiary`, `bg-base`, `bg-layer-1`·`-2`·`-3`, `border-l1`~`-l4`, `interactive-bg-hover`·`-active`, `state-error-primary`·`state-success-primary`·`state-warn-primary`, `brand-primary`, `link`. 토큰 값의 출처는 업스트림 `packages/client/ui-theme/src/styles/`다.
- 테마 상태는 `document.documentElement`의 `color-scheme` 스타일과 `data-ds-theme-source`, `<body>`의 `data-ds-dark-theme`(다크일 때만 빈 값으로 있고 라이트에서는 없다), `<body>` 인라인의 `--dsw-*`·`--dsh-*` 토큰에 있다. 바꾸고 읽는 것은 `ctx.theme.setTheme(id)`·`ctx.theme.getTheme()`이다.
- `ctx.theme.getTheme()`은 스냅샷(`preference`, `active.colorScheme`, `themes`, `revision` 등)을 돌려주고 다음 변경까지 같은 객체다. 바뀌면 `theme/change` 이벤트가 새 스냅샷과 함께 온다. `setTheme`은 `"light"`, `"dark"`, `"system"`과 등록된 테마 id를 받고, 모르는 id에는 던진다(**띄워 확인**: `setTheme("light" | "dark")`와 `active.colorScheme`, 2026-11-26. 나머지는 **소스 확인**).
- dsh의 전역 규칙이 우리 요소에도 적용된다: `*, ::before, ::after { corner-shape: var(--dsw-corner-shape) }`(모서리가 superellipse가 된다)와 `:focus-visible`의 외곽선 색·두께. 모양을 dsh에 맞추는 데는 도움이 된다.
- 우리 CSS는 우리 클래스에만 건다. 맨 요소 선택자와 전역 리셋을 넣지 않는다. dsh의 CSS는 전부 레이어 밖에 있어서 `@layer` 안의 규칙보다 항상 우선한다.
- 업스트림의 스타일 규칙은 `docs/web-styling.md`와 `docs/ui-radius.md`다. 저장소 안 패키지는 CSS Modules + `clsx`를 쓰고 컴포넌트 라이브러리와 Tailwind를 금한다.

### 언어

dsh가 싣고 오는 언어는 영어, 중국어, 일본어, 스페인어, 프랑스어, 독일어, 러시아어, 브라질 포르투갈어다. **한국어는 없다.**

**정해진 것**(사용자, 2026-11-28. `docs/DECISIONS.md` "확정"): dsh의 화면은 영어 그대로 두고 **우리 화면만 한국어**다. 우리 문자열은 로케일 사전에 넣지 않고 **패키지마다 `strings.ts` 한 모듈**에 한국어로 둔다. 한국어 언어 팩은 만들지 않는다. 아래는 그 결정에 쓴 사실이고, 결정을 다시 볼 때의 출발점이다(1-6의 실험, 2026-11-28. 실험 코드는 남기지 않았다. 무엇을 돌렸는지는 `docs/archive/PLAN_1-6.md`).

- 브라우저 쪽 서비스 `ctx.locale`의 타입은 `@deepseek-ai/dsh-client-locale/client`에 있다. 공유 모듈 표에 없으므로 값으로 가져오지 않는다. `register(ns, { zh, en, … })`(타입이 있는 형태), `register(ns, 언어, 사전)`(언어 하나, 타입 없음), `addLanguage({ id, label, fallback })`, `setLocale(id)`, `getLocale()`, `subscribe`, `bind(ns)`, `resolveText`가 있다(**소스 확인**: 업스트림 `packages/client/locale/`. 앞의 넷은 **띄워 확인**).
- 슬롯 등록에 `locale: "<ns>"`를 주면 React 컴포넌트가 props로 번역 함수 `t`를 받고, 언어가 바뀌면 새로고침 없이 다시 그려진다. 키의 타입은 `@deepseek-ai/dsh-client-ui-slots`의 `LocaleNamespaceMap` 선언 병합으로 준다(**띄워 확인**: 셸의 버튼 하나를 옮겨 봤다).
- 타입이 있는 형태는 `zh`와 `en`이 필수다. 컴파일할 때만 검사한다(**띄워 확인**: 일부러 틀린 코드로 타입 검사를 돌렸다).
- **활성 언어**: 호스트에 저장된 값(`locale` 행의 `config.preference`. 설정 → General → Language에서 고르면 프로필의 `cordis.patch.yml`에 쓰인다) → 브라우저 언어와 등록된 언어의 대조 → `en`. 저장은 브라우저가 아니라 home 단위다(**띄워 확인**).
- **언어 팩**: 플러그인이 `addLanguage`로 `ko`를 더하고 dsh의 네임스페이스에 `register(ns, "ko", 사전)`으로 번역을 얹을 수 있다. 번역한 키는 한국어로, 나머지는 영어로 나온다. `ko`가 등록돼 있으면 한국어 브라우저에서는 자동으로 `ko`가 된다. 번들 패치의 `locale` 행에 `preference: ko`를 주면 영어 브라우저에서도 한국어로 뜨고, 뒤의 `--patch`가 그 행을 덮는다(**띄워 확인**).
- **전체의 크기**: 웹 프로필이 뜬 직후 등록돼 있던 영어 사전은 네임스페이스 63개, 키 2,928개, 약 12,500낱말이다(**띄워 확인**: 실행 중인 서비스에서 셌다. 늦게 실리는 플러그인의 사전은 빠졌을 수 있다). 사전은 dsh 플러그인마다 흩어져 있다(**소스 확인**).
- 사전을 타지 않는 글이 있다: 플러그인의 제목·설명과 도구 승인 사유(`{ en, … }` 맵), 등록할 때 번역을 한 번만 읽는 문자열(슬래시 명령의 설명 등. **소스 확인**).
- 밖에서 얹은 언어 팩에서 빠진 키를 알려 주는 장치는 없다. dsh 버전을 올려 키가 늘면 조용히 영어로 나온다(**소스 확인**).
- 로케일 서비스는 화면 계층이다. 시스템 프롬프트와 도구 설명은 활성 언어를 쓰지 않는다(**소스 확인**).
- **조합 시험은 영어 화면에 기댄다.** 틀은 첫 실행 창을 영어 버튼 글자로 닫고 `chat.test.ts`는 전송·중지 버튼을 영어 `aria-label`로 가른다. 시험이 영어인 것은 헤드리스 브라우저의 언어가 `en-US`라서다. 언어 팩을 넣게 되면 시험이 `locale` 행 `preference: en` 패치를 얹어 영어를 강제한다.

## 브라우저 쪽 서비스

`inject`에 이름을 적으면 `ctx`에서 쓴다. 아래는 시험에서 실제로 부른 것이다(**띄워 확인**). 타입이 어느 패키지에 있는지는 "타입을 얻는 패키지"에 있다.

| 서비스                 | 쓴 것                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `ctx.slots`            | `inject`, `register`                                                                                               |
| `ctx.sidebarRightTabs` | `register(정의)`                                                                                                   |
| `ctx.sidebarRight`     | `openTab(kind)`, `isExpanded()`, `mounted`(구독 가능한 값)                                                         |
| `ctx.workspaces`       | `list`(구독 가능. 스냅샷의 `items[]`에 `workspaceId`, `title`, `sessionIds`), `create({ path })`                   |
| `ctx.sessions`         | `create({ workspaceId })` — 세션 id를 돌려준다. 옵션은 `workspaceId?`, `cwd?`, `sessionId?`, `agentPreset?`        |
| `ctx.uiWorkspace`      | `openSession(id)`. 그 밖에 `openWorkspace`, `forkSession`, `connectWorkspace`, `startSession`, `archiveSession`    |
| `ctx.theme`            | `setTheme(id)`, `getTheme()`                                                                                       |
| `ctx.layout`           | `selectPanel(null)`(dsh의 페이지에서 대화로), `beginNavigation()`(진행 중인 내비게이션을 끊는다)                   |

`selectPanel`도 진행 중인 내비게이션을 끊는다(**소스 확인**, 2026-11-28: 업스트림 `packages/client/ui-layout/src/client/service.ts`의 `selectPanel`이 `this.navigation.abort()`를 부른다). 아직 끝나지 않은 `uiWorkspace.openWorkspace`는 세션을 만든 뒤 신호가 끊겼으면 주 세션을 바꾸지 않고 돌아온다(업스트림 `ui-workspace/src/client/navigation.ts`의 `openWorkspaceSession`). 우리 셸의 모든 이동은 `selectPanel(null)`로 시작하므로, 프로젝트가 열리는 도중에 홈을 누르면 늦게 끝난 열기가 가운데를 되돌리지 않는다. 이 동작에 기대는 곳은 `packages/ui-shell/src/client/host.ts`의 `leavePage`다. 버전을 올릴 때 다시 본다. 열리는 도중을 잡아 띄워 보지는 않았다.

3-0의 셸이 더 쓴 것(**띄워 확인**, 2026-11-28): `ctx.uiWorkspace.openWorkspace(workspaceId)`, `ctx.sidebarRight.toggleExpanded()`, `ctx.workspaces.list` 스냅샷의 `phase`(`pending`·`ready`)와 `archivedSessionIds`, `ctx.sessions.list` 스냅샷의 `phase`·`ids`·`byId[id]`(`blank`, `updatedAt`, `displayTitle`), `ctx.slots.entriesOfSlot(이름)`·`subscribe(이름, 듣는 함수)`. 두 목록은 `phase`가 `ready`가 된 뒤에 읽는다.

**우리 플러그인도 브라우저 쪽 서비스를 내놓을 수 있다**(**띄워 확인**, 2026-11-29): 브라우저 절반의 `apply`에서 `ctx.provide("csShell", 값)`을 부르고, `Context`의 멤버는 타입만 있는 모듈에서 선언 병합으로 더한다(`packages/ui-shell/src/client/service.ts`). 다른 플러그인의 브라우저 절반이 `inject`에 그 이름을 적으면 서비스가 나올 때까지 기다렸다가 올라온다. 서비스가 없으면 그 플러그인은 올라오지 않고 부팅 로그에 `pending (waiting for service: csShell)` 경고가 남는데, 조합 시험은 이것을 콘솔 문제로 센다. 업스트림의 예는 `ui-file-actions`의 `ctx.provide('fileActions', …)`다(**소스 확인**).

3-6의 내비게이터가 더 쓴 것(**띄워 확인**, 조합 시험 `navigator.test.ts`, 2026-11-29):

- **세션 상태**: 슬롯 `sidebar.workspaces`의 props에 훅 `useSessionStatus`가 온다(타입은 `@deepseek-ai/dsh-client-ui-session/client`). 턴이 도는 동안 `running`이 참이고, 주 세션이 아닌 세션에서 턴이 끝나면 `completionUnread`가 참이 되며 그 세션을 열면 꺼진다. `completionUnread`는 브라우저의 메모리에만 있어 새로고침하면 사라진다(**소스 확인**).
- **이름 바꾸기**: `ctx.sessions.using(id, { source }, (ref) => ref.binding.session.rename(title))`. `source`는 플러그인마다 자기 열쇠를 선언 병합으로 더한다(`declare module "@deepseek-ai/dsh-api-session-controller/client" { interface SessionReferenceSourceMap { csNavigator: unknown } }`). 바꾼 이름은 새로고침 뒤에도 남는다.
- **보관**: `ctx.uiWorkspace.archiveSession(id, { stopActivity? })`. 턴이 도는 세션은 거절한다(오류의 이름 `WorkspaceArchiveError`, `rpcError.code`가 `workspace/session-active`). `{ stopActivity: true }`로 다시 부르면 멈추고 보관한다.
- **검색**: `ctx.sessions.search(query, signal)`과 `searchResultLimit`. **기본 구성에서는 본문 검색이 꺼져 있다**: `session-query-sqlite`는 프로필에 실려 있지만 `dsh-base`와 `dsh-web-app`이 `openAt: never`로 두어, 부르면 "session search is disabled"로 거절된다. 우리 번들은 뒤의 패치 계층에서 `{ id: session-query-sqlite, config: { path: !!js dshHomePath('session-search.db'), openAt: first-search } }`로 덮어 켠다(2026-11-30. 패치는 행의 config 전체를 바꾸므로 `path`도 다시 적는다). 사용자가 쓴 글과 모델의 답이 찾아지고 답의 조각(snippet)에 그 글이 온다(띄워 확인, 2026-11-30). 색인 파일은 dsh home의 `session-search.db`(소유자만 쓰는 모드로 만들어진다)이고, 처음 검색할 때 만들어진다(`openAt: first-search`. 첫 검색 전에는 파일이 없는 것을 띄워 확인). 색인은 세션 기록에서 다시 만들 수 있는 파생물이라 지워도 된다(소스 확인). 처음 검색할 때 기존 세션 기록을 읽어 색인에 넣고 그 뒤에는 바뀐 기록만 읽는다(소스 확인. 세션이 많을 때 첫 검색이 얼마나 걸리는지는 미확인). 토크나이저가 `unicode61`이라 낱말(토큰) 단위로 맞는다: 한국어 낱말 하나 `무지개`는 그대로 찾아지고, 그 앞부분 `무지`는 찾지 못한다(띄워 확인, 2026-11-30). 그래서 본문에 조사가 붙어 적힌 낱말(`무지개를`)은 `무지개`로 찾지 못할 것으로 본다(같은 동작에서 미루어 본 것이고 미확인). 한국어 본문 검색은 띄어 쓴 낱말을 그대로 넣을 때만 맞는다. 색인 파일마다 쓰는 프로세스는 하나다(소스 확인). 번들의 행을 `openAt: never`로 덮으면 다시 거절된다(띄워 확인).

로그인한 페이지에서 `new EventSource("/cs/events?project=<id>")`는 따로 할 일 없이 된다(**띄워 확인**, 2026-11-29): 로그인 쿠키가 같이 가고 이름 붙은 이벤트(`ready`, `record`, `line` …)가 온다.

## 호스트 쪽

DreamVerse의 서버 쪽 패키지가 dsh에서 가져다 쓰는 것이다. 전부 0.2.2-rc.5에 있고 타입이 맞는다(타입 검사로 확인, 차이 5건은 `docs/DREAMVERSE.md`). 이 가운데 프로젝트 계층(`@cs/project`, 2-0)과 화면용 API(`@cs/api`, 2-2)가 쓰는 것은 실행해 봤다: 플러그인·서비스, 도구 등록, 세션별 상태(프로젝션), 시스템 프롬프트의 절, 작업공간 읽고 쓰기, 브라우저가 부를 HTTP 라우트(표 아래 "프로젝트 계층을 옮기며 알게 된 것"과 "화면용 API를 옮기며 알게 된 것"). 나머지 줄은 타입까지만 봤다. 쓰는 법은 업스트림 문서를 본다.

| 하려는 것                       | dsh 패키지와 이름                                                                                                   | 업스트림 문서                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 플러그인·서비스 만들기          | `@deepseek-ai/cordis`(`Context`, `Service`), `@deepseek-ai/schemastery`(설정 스키마)                                | `docs/cordis-tutorial/`, `docs/cordis-primer.md`           |
| 에이전트 도구 등록              | `@deepseek-ai/dsh-tools`(`defineTool`, `ToolDefinition`, `ToolRunContext`, `validateArgs`), 서비스 `ctx.tools`      | `docs/cookbook/adding-a-tool.md`, `docs/subsystems/tools.md` |
| 턴이 시작되기 전에 끼어들기     | `@deepseek-ai/dsh-agent`(이벤트 `agent/pre-step`, `PreStepDecision`)                                                | `docs/agent-lifecycle.md`                                  |
| 세션 이벤트 듣기, 세션별 상태   | `@deepseek-ai/dsh-session`(이벤트 `session/event`), `dsh-session-projection`(`ctx.sessionProjections`)              | `docs/subsystems/session.md`, `session-projection.md`      |
| 모델에게 보낼 메시지 만들기     | `@deepseek-ai/dsh-llm`(`createUserMessage`, `ContentBlock`)                                                         | —                                                          |
| 시스템 프롬프트에 절 추가       | `@deepseek-ai/dsh-system-prompt`                                                                                    | `docs/subsystems/system-prompt.md`                         |
| 스킬 등록                       | `@deepseek-ai/dsh-skill`                                                                                            | `docs/subsystems/skills.md`                                |
| 작업공간 읽기                   | `@deepseek-ai/dsh-workspace`(`ctx.workspaceRegistry`)                                                               | `docs/subsystems/workspace.md`                             |
| 브라우저가 부를 HTTP 라우트     | `@deepseek-ai/dsh-client-connection`(`ConnectionFetchRoute`), `@deepseek-ai/dsh-host-webserver`(`ctx.webServer.register`) | `docs/cookbook/adding-a-remote-api.md`, `docs/subsystems/web-server.md` |
| 비밀값                          | `ctx.credentials` — 설정에는 참조(환경 변수 이름 모양)만 두고 쓸 때마다 `resolve(ref)`로 읽는다. 플러그인이 쓰고 지울 수도 있다(아래 "자격 증명 저장소를 플러그인에서 쓰기") | `docs/subsystems/credentials.md`                           |
| 세션 로그가 아닌 데이터 저장    | `ctx.storage`, `ctx.storageDomain` — zod 스키마로 도메인을 선언하고 연다(`defineDomain`, `domainTable`, `ctx.storageDomain.open(spec)`). 파일은 `$DSH_HOME/storages/<도메인>/<테이블>/<열쇠>.json`이다(`per-record` 레이아웃. **띄워 확인**, 2026-11-29, `@cs/preset`) | `docs/subsystems/storage.md`                               |
| 설정 화면에 카드 추가           | —                                                                                                                   | `docs/cookbook/adding-a-settings-card.md`                  |

호스트 쪽 플러그인을 쓰며 알게 된 것(**띄워 확인**, 2026-11-27. 조합 시험의 프로브와 시나리오):

- `apply(ctx, config)`의 둘째 인자로 행의 `config`가 온다(중첩된 값도 그대로).
- 주입하지 않은 서비스를 `ctx`에서 읽으면 던진다(`cannot get property "x" without inject`). 모듈의 `inject`에 적거나 `ctx.inject([이름], (inner) => …)`로 받는다. 없는 서비스를 기다리는 `ctx.inject`는 오류 없이 영영 기다린다.
- `ctx.effect(() => 정리 함수)`가 호스트 쪽에서도 된다(정리 함수가 불리는 것은 따로 보지 않았다).
- `ctx.tools.definitions()`는 등록된 도구의 정의(`name` 등)를 준다. 플러그인의 `apply` 때는 0개였고 기동이 끝난 뒤에는 5개였다(`working_directory`, `team_task_create`·`_list`·`_get`·`_update`). 에이전트 프리셋이 주는 도구(`tool-bash`, `tool-fs` 등)는 이 전역 목록에 없었다. 등록·해제 때 `tools/change` 이벤트가 난다(**소스 확인**).
- 스택에서 플러그인의 `apply`는 `new apply (…)`로 보인다.

프로젝트 계층을 옮기며 알게 된 것(2-0, 2026-11-27. **띄워 확인**은 조합 시험 `tests/integration/project.test.ts`, **시험 확인**은 실제 Cordis `Context`와 dsh 플러그인을 올리는 단위 시험이다):

- **세션 프로젝션**: `ctx.sessionProjections.register(정의)`는 `Promise<ProjectionHandle<S>>`를 준다. 상태는 그 핸들의 `handle.stateOf(session)`으로 읽는다. 정의의 타입은 `ProjectionDefinition<K, S>`(인자 둘)이고, 클라이언트로 내보내지 않는 호스트 전용 단위는 `wire`를 빼면 된다. 레지스트리의 `stateOf(session, key)`는 deprecated이고 `unknown`을 준다(등록됐는지 밖에서 볼 때만 쓴다). 실제 dsh에서 등록하고 새 세션의 초기 상태를 읽었다(**띄워 확인**).
- **`agent/pre-step`**: 에이전트 루프가 단계에 들어가기 전에 부르는 waterfall 이벤트다. 에이전트를 `this`로 넘겨 부른다(`ctx.waterfall(agent, "agent/pre-step", payload, next)`). 리스너는 `await next()`로 받은 결정(`{ kind: "enter", messages }` 또는 `{ kind: "reject" }`)의 `messages`를 바꿔 돌려준다. 프로젝트 계층의 리스너가 프로젝트 상태 메시지를 끼워 넣는 것을 이 꼴로 불러 봤다(**시험 확인**: `packages/project/src/project-updates-listener.test.ts`. 프로젝션 레지스트리와 에이전트는 흉내다). 실제 턴에서도 붙는다: 첫 요청에 `Project state.`로 시작하는 `user` 메시지가, 화면에서 연산을 실행한 뒤의 턴에는 `Project updates since your last step` 메시지가 모델에게 간다(**띄워 확인**, 2026-11-28: `tests/integration/chat.test.ts`). dsh 화면은 이 메시지를 턴의 접힌 단계 안에 "Context injection · cs-project" 줄로 보여 준다.
- **턴 번호**: `ctx.get("agents")?.turnBoundaryOf(session).lastTurn`. 0이면 첫 턴 전이다. `turnBoundary` 프로젝션을 열쇠로 읽던 길은 없어졌다(**시험 확인**은 흉내 낸 `agents`로 했다). 실제 턴에서 에이전트가 부른 연산의 기록에 `turn: "1"`과 세션 id, 도구 호출 id가 남는다(**띄워 확인**, 2026-11-28: `chat.test.ts`).
- **도구 실행**: `ctx.tools.execute`는 호출 하나가 아니라 묶음을 받는다: `{ calls: [{ type: "tool-call", id, name, arguments: <JSON 문자열> }], signal, agent? }` → `{ results: [{ callId, result }] }`. 실행기는 `tools` 서비스에 들어 있지 않고 플러그인이 준다(`@deepseek-ai/dsh-tool-executor-native`. 실행기가 없으면 `execute`가 거절한다고 타입 선언의 주석에 있다, **소스 확인**). 시험에서 도구를 부르려면 `dsh-tools`와 함께 이 플러그인을 올린다(**시험 확인**: `packages/project/src/testing/workspaces.ts`의 `mountTools`·`callTool`).
- **등록한 도구의 자리**: `ctx.inject(["tools"], (child) => child.tools.register(정의))`로 등록한 도구가 `ctx.tools.definitions()`의 전역 목록에 나온다(**띄워 확인**). 전역 등록은 에이전트 범위가 물려받는다고 타입 선언의 주석에 있다("Restrictions across the scope chain intersect over inherited global and ancestor tools", **소스 확인**). `standard` 프리셋의 에이전트가 그 도구를 받는다: 모델에게 가는 요청의 도구 목록에 프리셋의 도구와 함께 프로젝트 도구 여덟 개와 연산 도구가 있고, 모델이 부르면 실행된다(**띄워 확인**, 2026-11-28: `chat.test.ts`).
- **작업공간**: `ctx.workspaceRegistry`의 `resolveByPath`·`create`·`list`·`get`과 작업공간의 `setTitle`이 플러그인에서 된다. 임시 home에서 폴더 하나를 작업공간으로 등록하고 목록에서 다시 읽었다(**띄워 확인**). 작업공간에 세션을 붙이는 `attachSession`은 부르기만 했고 붙었는지는 보지 않았다(프로젝트 계층은 실패를 경고로만 남긴다).
- **세션 만들기(호스트)**: `ctx.sessions.create(undefined, { meta: { cwd } })`가 작업 폴더가 `cwd`인 세션을 만든다. 헤더의 `cwd`로 그 세션의 프로젝트를 찾는다(**띄워 확인**).
- **선택 서비스 읽기**: `ctx.get("이름")`은 주입하지 않은 서비스도 읽고, 없으면 `undefined`다(`ctx.이름`은 던진다. **시험 확인**).
- **서비스 클래스**: `Service`를 상속한 클래스를 기본 export로 두고 `static inject`와 `static Config`를 주면 행으로 실린다. `protected [Service.init]()`은 동기 함수여도 된다. 워크스페이스 패키지가 값으로 가져온 `@deepseek-ai/cordis`는 dsh가 실은 것과 같은 모듈이다(pnpm 저장소에 4.1.0 사본이 하나다). 서비스가 걸리고 다른 플러그인이 `inject`로 받는다(**띄워 확인**).
- **패키지 의존**: 호스트 절반이 값으로 쓰는 dsh 패키지는 그 패키지의 `dependencies`에 `0.2.2-rc.5`로 적는다(pnpm은 적지 않은 패키지를 풀어 주지 않는다). `@deepseek-ai/dsh`가 끌고 온 것과 같은 사본으로 풀린다.

화면용 API를 옮기며 알게 된 것(2-2, 2026-11-28. **띄워 확인**은 조합 시험 `tests/integration/api.test.ts`다):

- **fetch 라우트**: `ctx.inject(["connection"], (inner) => inner.connection.fetch.register({ path, methods, requestBody: "buffered", fetch }))`로 `/api/…` 아래의 정확 일치 경로를 등록한다. `fetch`는 Fetch `Request`를 받아 `Response`를 돌려준다. 메서드는 `GET`·`HEAD`·`POST`뿐이다. `register`가 돌려주는 정리 함수는 `Promise`를 준다. 로그인한 페이지의 `fetch("/api/cs/…")`가 닿고(같은 출처라 쿠키가 실린다), 쿠키 없는 요청은 401이다(**띄워 확인**). 경로는 쿼리를 빼고 맞춘다(`/api/cs/asset?id=…`). 요청의 `Range` 헤더가 그대로 오고, 응답의 상태(206, 416)와 헤더(`Content-Range`, `Content-Disposition`, `X-Content-Type-Options`)와 스트림 본문(`Readable.toWeb(createReadStream(…))`)이 그대로 브라우저에 간다. Range를 처리해 주는 것은 없으니 직접 한다(**띄워 확인**, 2026-11-29: `tests/integration/asset.test.ts`). 길이를 모르는 스트림 본문(직접 쓴 `ReadableStream`. ZIP 내려받기)도 그대로 가고, 한 경로에 `GET`과 `POST`를 같이 등록할 수 있다(**띄워 확인**, 2026-11-29: `tests/integration/export.test.ts`). 브라우저가 받다가 끊으면 dsh가 그 요청의 `request.signal`을 중단시킨다(응답이 닫힐 때. **소스 확인**, 2026-11-29: `@deepseek-ai/dsh-client-connection`의 `lib/index.js`). 오래 걸리는 응답은 그 신호로 일을 멈춘다.
- **본문을 스트림으로 받는 라우트**: `requestBody: "streaming"`이면 `request.body`가 스트림으로 온다(`buffered`는 본문을 메모리에 다 모으고 한도가 있다). 핸들러가 본문을 다 읽지 않고 답하면 dsh가 답에 `Connection: close`를 붙이고 요청을 끊는다(업스트림 `packages/client/connection/src/http-bridge.ts`). 아직 보내는 중인 브라우저는 답 대신 네트워크 오류(`Failed to fetch`)를 본다. 그래서 거절할 때도 본문을 끝까지 읽은 뒤에 답한다(**띄워 확인**, 2026-11-29: 검증에 걸린 올리기가 400이 아니라 네트워크 오류로 보였고, 본문을 읽고 답하게 고친 뒤 400이 갔다. `packages/asset/src/routes.ts`의 `discardBody`).
- **소유자만 닿는다**: dsh의 공용 처리기가 정확 일치 라우트를 부르기 전에 Peer의 `principal.kind`가 `owner`인지 보고 아니면 403을 준다(**소스 확인**: 업스트림 `packages/client/connection/src/rpc-host.ts`의 `createSharedFetchHandler`).
- **날 HTTP 라우트**: `ctx.webServer.register({ kind: "exact" | "prefix", path, handler(req, res) })`. 응답을 열어 둘 수 있어서 이벤트 스트림(SSE)에 쓴다. **dsh가 인증해 주지 않는다.** 처리기 안에서 `ctx.connection.admit({ headers: req.headers })`를 불러 `{ rejection: 401 | 403 }`이면 그 상태로 끝내고, `{ peer }`면 `peer.principal.kind`를 본다. `requestRejection(…)`은 같은 검사의 거절 상태만 준다(소유자인지는 알려 주지 않는다). `admit`은 Host·Origin과 쿠키(또는 API 자격 증명)를 보고 이미 있는 Peer를 돌려줄 뿐 새 Peer를 만들지 않는다(**소스 확인**: 업스트림 `rpc-host.ts`). 라우트를 빼도(`register`가 준 정리 함수) 이미 열어 둔 응답은 닫히지 않으므로, 플러그인이 내려갈 때 자기가 연 응답을 직접 끝내야 한다(**시험 확인**: `packages/api/src/events.test.ts`).
- **이벤트 스트림**: 로그인한 페이지의 `new EventSource("/cs/events?…")`가 열리고 이벤트가 실시간으로 온다(**띄워 확인**: 연산을 실행하자 `record`·`update`·`line`이 도착했다). 헤더는 `content-type: text/event-stream`, `cache-control: no-store, no-transform`, `x-accel-buffering: no`이고 조용할 때 주석 줄을 보낸다. 리버스 프록시 뒤에서도 바로 흐른다(1-5, "리버스 프록시와 로그인").
- **조합 시험에 시험용 기능 컴포넌트를 얹는 법**: 호스트 플러그인 파일(`tests/integration/fixtures/memo-component.ts`)을 패치 행의 `name`에 절대 경로로 적어 `launchDsh({ patches })`로 띄운다. 모듈의 `inject`와 `apply`가 번들의 플러그인과 같게 돈다.
- **페이지 안에서 부르기**: 시험 프로그램은 DOM 타입 없이 검사되므로(`lib`가 ES2024뿐이다) 페이지에서 돌릴 코드는 문자열로 써서 `page.evaluate<결과 타입>(문자열)`로 넘긴다.

### 자격 증명 저장소를 플러그인에서 쓰기

3-5의 준비로 확인했다(**띄워 확인**, 조합 시험 `tests/integration/credentials.test.ts`와 그 픽스처 `fixtures/credential-probe.ts`, 2026-11-30). 서비스는 `ctx.credentials`(`@deepseek-ai/dsh-credentials`의 `CredentialProvider`. 기본 구성에서는 파일 프로바이더 `dsh-credentials-local`)다.

- **참조**는 이름 하나다. `credentialRef(이름)`이 모양(`/^[A-Za-z_][A-Za-z0-9_]*$/`)만 검사해 `CredentialRef`(표시가 붙은 문자열)를 준다. 모양이 아니면 `TypeError`다(**소스 확인**).
- `set(ref, value)`: 값을 저장한다. 저장된 값이 환경 변수와 `.env`보다 앞선다(**소스 확인**). 빈 값은 오류로 거절한다(지우려면 `unset`).
- `describe(ref)`: `{ configured, source?, writable, masked? }`. 값을 읽지 않고 설정됐는지를 안다. 쓰기 전에는 `configured: false, writable: true`, 쓴 뒤에는 `configured: true, source: "file"`이고 답에 값이 없다. `masked`에 무엇이 드는지는 보지 않았다.
- `resolve(ref)`: `{ value, source }`. 없는 이름은 던지지 않고 `undefined`다.
- `unset(ref)`: 저장된 값을 지운다. 없는 이름을 지워도 오류가 아니다. **환경 변수로 준 값이 있으면 지운 뒤에 그것이 다시 풀린다**(**띄워 확인**, 조합 시험 `comfy-servers`, 2026-11-30): 파일 프로바이더는 자기 파일(`source: "file"`) → 물려받은 환경(`"env"`) → `.env` 파일(`"project-env"`, `"user-env"`) 순서로 찾고, `unset`은 파일의 값만 지운다. 지운 것이 정말 없어야 하는 자리에서는 `source`를 보고 파일의 값만 쓴다(`@cs/comfy-servers`의 `OWN_SOURCE`. `source`의 낱말은 0.2.2-rc.5의 `dsh-credentials-local`의 것이라 버전을 올릴 때 다시 본다).
- **값은 `$DSH_HOME/.credentials.yaml` 한 파일에만 남는다.** 시험이 임시 home 전체에서 값을 찾아 그 파일 하나만 나오는 것, 지운 뒤에는 어디에도 없는 것을 본다.
- 쓰고 지울 때 `credentials/reference-updated` 이벤트가 난다(**소스 확인**). 이름 하나가 아니라 레코드로 두는 절반(`readRecord`, `modifyRecord`, `deleteRecord`, `listRecords`, `credentialKey(scope, id)`)도 있다(**소스 확인**. 쓰지 않았다).
- 우리 플러그인이 실제로 쓴다: `@cs/comfy-servers`가 서버의 키를 여기에 쓰고 지운다(**띄워 확인**, 조합 시험 `comfy-servers`, 2026-11-30).
- `@deepseek-ai/dsh-credentials`는 그것을 `dependencies`에 적은 패키지에서만 import된다(`@cs/media`, `@cs/storage`, `@cs/comfy-servers`가 그렇다). `tests/`의 픽스처에서는 풀리지 않아 서비스의 모양을 그 파일에 선언해 썼다.

### 인증 흐름을 플러그인에서 부르기

3-7에서 확인했다(2026-12-01). 서비스는 `ctx.authorization`(`@deepseek-ai/dsh-authorization`의 `AuthorizationService`)이다. 자격 증명 가운데 "사람과 말을 주고받아야 얻는 것"(계정 로그인, 기기 코드, 붙여 넣는 코드)을 얻는 흐름의 등록부다.

- **dsh 0.2.2-rc.5의 웹 화면은 이 흐름을 시작하지 못한다**(**소스 확인**). 브라우저가 부르는 원격 API(`@deepseek-ai/dsh-api-remotes`)에 `authorization/*`이 없고(`credentials/set·unset·describe`와 DeepSeek 계정 전용 `account/*`뿐이다) `AuthorizationService`에 `@Remote` 메서드가 없다. 설정 → Models는 API 키 입력만 그린다. 그래서 계정 로그인으로 쓰는 LLM 프로바이더는 dsh의 화면만으로는 로그인할 수 없다.
- **호스트 쪽 플러그인은 부를 수 있다**(**띄워 확인**, 조합 시험 `sign-in`과 단위 시험이 실제 `AuthorizationService`로 돈다). `list()`·`describe(key)`가 등록된 흐름(키, 라벨, 방법, `inFlight`)을 주고, `begin({ key, method?, interaction, signal? })`이 시도 하나를 돌려 `{ status: "authorized" | "cancelled" }`로 답한다. 실패는 던진다. 키 하나에 시도 하나다(둘째는 `ALREADY_IN_FLIGHT`).
- **흐름은 `interaction`으로 사람에게 말한다**: `notify({ message, url?, code? })`(비밀값을 싣지 않는 알림)와 `prompt({ kind: "text" | "secret" | "select", … })`(답을 기다리는 물음). 프롬프트에 자기 `signal`이 있으면 흐름이 그 물음만 거둘 수 있다(붙여 넣기와 브라우저 콜백을 겨루게 할 때). 그때는 `AuthorizationDeclinedError`가 아닌 것으로 거절해야 한다: 그 오류는 사람의 "아니오"이고, 그것으로 거절된 뒤의 실패는 `cancelled`로 읽힌다(**소스 확인**).
- **`begin()`은 키·방법·도는 시도를 첫 `await` 전에 검사한다**(**소스 확인**. 단위 시험이 기댄다). 거절(`NO_FLOW`, `UNKNOWN_METHOD`, `ALREADY_IN_FLIGHT`)은 이미 거절된 Promise로 돌아온다. 버전을 올릴 때 다시 본다(`packages/sign-in/src/attempts.ts`의 `begin`. 달라져도 `describe()`로 하는 사전 검사가 같은 것을 가린다).
- **거둔 시도는 바로 `cancelled`로 끝나고 흐름은 뒤에서 마저 돈다**(**소스 확인**, 단위 시험). 흐름이 기록을 쓰는 중이면 거두기를 무시하고 `authorized`로 끝날 수 있다.
- **`authorized`는 그 시도 동안 기록이 쓰인 것을 본 뒤에만 나온다.** 흐름이 기록을 쓰지 않고 끝나면 `NOT_COMMITTED`로 던진다. 기록은 자격 증명 저장소의 레코드 절반이다: `describeRecord(key)`가 값 없이 `{ configured, kind?, writable }`을 주고 `deleteRecord(key)`가 지운다(**띄워 확인**, 조합 시험 `sign-in`). 키는 `parseCredentialKey("<scope>/<id>")`로 만든다(두 마디 모두 소문자와 숫자를 하이픈으로 이은 것).
- **LLM 프로바이더 어댑터(`dsh-llm-pi-ai`)는 로그인을 가진 카탈로그 프로바이더마다 흐름을 `llm-pi-ai/<프로바이더 id>`로 등록한다**(**띄워 확인**: 임시 home의 dsh에서 `list()`를 읽었다). 방법은 `oauth`(있는 것만)와 `api-key`다. 브라우저 로그인 방식은 끝에 `http://localhost:<포트>/…`로 돌아오므로 dsh가 다른 장비에 있으면 사용자의 브라우저가 닿지 못한다. 흐름이 같은 시도에서 "돌아온 주소 붙여 넣기" 프롬프트를 같이 띄우고, 프로바이더에 따라 헤드리스용 방법(기기 코드, 코드 복사)을 고르기 프롬프트로 내놓는다(**띄워 확인**: 사람이 넣을 단계까지. 실제 계정으로 끝내는 것은 **미확인**).
- `@deepseek-ai/dsh-authorization`도 `dependencies`에 적은 패키지에서만 import된다(`@cs/sign-in`). `tests/`의 픽스처는 `Reflect.get(ctx, "authorization")`을 모양을 확인하며 읽는다(`fixtures/sign-in-flow.ts`).

## 에이전트 프리셋

dsh 웹(`dsh-web-app` 번들)에서 에이전트가 가질 도구·스킬·페르소나는 **에이전트 프리셋**이 정한다. 에이전트가 프로젝트 폴더를 기록 밖에서 고칠 수 있는지가 여기서 갈리므로(`AGENTS.md` "꼭 지킬 것") 따로 적는다.

- 프리셋 하나는 `@deepseek-ai/dsh-agent-preset` 행이다. `config`는 `id`, `plugins`(에이전트에 붙일 플러그인 행 목록), `name?`, `description?`, `order?`다. `agent-preset-registry` 행의 `config.default`가 기본 프리셋의 id다(**소스 확인**: 업스트림 `packages/preset/agent-preset/README.md`, `agent-preset-registry/README.md`).
- 기본 제공 프리셋은 `standard`(기본값), `ptc`, `minimal`, `cordis` 넷이고 `dsh-web-app` 번들의 `presets/*.patch.yml`에 있다. 우리 프로필의 합성 구성에도 이 행들이 있다(`--dump-config`로 확인, 2026-11-25).
- **`standard`의 에이전트는 셸과 파일 도구를 가진다.** 싣는 플러그인(**소스 확인**): `persona`, `agent-instructions`, `time-context`, `tool-bash`, `tool-pwsh`, `tool-fs`, `tool-fs-search`, `tool-jobs`, `tool-schedule`, `skill-filesystem`, `tool-skill`, `command-goal`, `tool-goal`, `tool-ask-user`, `tool-todo`, `tool-web`, `tool-present`, `tool-office`, 플러그인 관리 도구 둘, 그리고 planning·compaction·delegation 묶음. `minimal`은 `persona`, `tool-fs`, compaction, persistent-shell이다.
- 새 프리셋이나 기본 제공 프리셋의 덮어쓰기는 번들 패치로 한다: `@deepseek-ai/dsh-agent-preset` 행을 `insert`하거나, 그 행의 `id`로 패치한다(**소스 확인**).
- 사용자가 설정 화면에서 고른 기본 프리셋(`selectedDefault`)이 `config.default`보다 우선한다(**띄워 확인**, 2026-11-28). 그래서 우리 프리셋을 기본으로 두는 것만으로는 사용자가 `standard`로 바꾸는 것을 막지 못한다.
- 세션을 만들 때 프리셋을 줄 수 있고, 그러면 기본값이 무엇이든 그 프리셋으로 돈다(**띄워 확인**, 2026-11-28. 브라우저 쪽은 `ctx.uiWorkspace.openWorkspace(id, undefined, { agentPreset })`와 `ctx.sessions.create({ agentPreset })`).
- **DreamVerse가 한 것**(**소스 확인(DreamVerse)**): 자기 프리셋 `dreamverse`를 기본으로 두고 그 안에 `persona`, `skill-filesystem`(자기 스킬 폴더만), `tool-skill`, `tool-ask-user`, compaction 묶음만 넣었다. 셸·파일 도구가 없다. 연산 도구(`dv_*`)는 프리셋 안이 아니라 `@dv/project`가 `tools` 서비스에 등록한다(`ctx.inject(['tools'], …)`). 레지스트리에는 `modeSelectionEnabled: false`를 준다(이름으로 보아 프리셋 고르기를 끄는 설정이다. 동작은 읽지 않았다). 이 필드는 0.2.2-rc.5의 레지스트리에서 빠졌다(업스트림 문서가 "retired"라고 적는다).
- 프리셋 밖에서 `tools` 서비스에 등록한 도구는 프리셋의 에이전트에게 보인다(`standard`와 우리 프리셋에서 **띄워 확인**, 2026-11-28. "호스트 쪽"의 "등록한 도구의 자리"). DreamVerse의 방식(연산 도구는 프리셋 밖에서 등록하고 프리셋에는 셸·파일 도구를 넣지 않는다)을 그대로 쓸 수 있다는 뜻이다.
- `standard` 프리셋의 에이전트가 받는 도구는 우리 것을 빼고 31개였다(2026-11-28, 모델에게 간 요청에서 셌다): `ask_user_question`, `bash`, `create_goal`, `edit`, `get_goal`, `glob`, `grep`, `job_kill`, `job_list`, `job_output`, `list_agents`, `list_subagent_models`, `plugin_manager`, `present`, `read`, `read_image`, `schedule_create`·`_edit`·`_list`·`_view`, `send_message`, `skill`, `subagent`, `subagent_fork`, `todo_write`, `update_goal`, `wait_agent`, `web_fetch`, `workflow`, `working_directory`, `write`. 웹 검색 도구는 없었다(DeepSeek 키가 없는 구성이었다. 키가 있으면 생기는지는 **미확인**). 시스템 프롬프트는 "You are a coding agent…"으로 시작하고, 첫 턴에 작업 폴더·파일 정책·스킬 목록·시각이 메시지로 붙는다. 빈 프로젝트에서 한마디를 보내는 턴의 입력이 약 11,000토큰이었다.
- 0.2.2-rc.5에서 우리 프리셋을 넣어 띄웠다(**띄워 확인**, 2026-11-28. 아래 "우리 프리셋").

### 우리 프리셋

**정해진 것**(사용자, 2026-11-28. `docs/DECISIONS.md` "확정"): 우리 프리셋은 기능은 주되 **셸과 파일 도구를 주지 않는다.** dsh의 기본 제공 프리셋은 끄지 않고, 번들이 우리 것을 기본으로 두며, 우리 화면이 만드는 세션에는 우리 프리셋을 명시한다. 프리셋은 `packages/bundle/cordis.patch.yml`의 `preset-comfy-studio` 행이고 id는 `comfy-studio`다(셸의 `packages/ui-shell/src/client/ids.ts` `AGENT_PRESET`과 같아야 한다).

| 넣은 플러그인 | 에이전트가 받는 것 | 설정과 이유 |
| --- | --- | --- |
| `persona` | 시스템 프롬프트의 페르소나 | `prefix`에 우리 문장. `complete: true`는 쓰지 않는다. 프로젝트 규칙 절까지 지운다(**소스 확인**: 업스트림 `packages/preset/persona/src/index.ts`) |
| `time-context` | 지금 시각 | 에이전트가 날짜를 안다 |
| `skill-filesystem`, `tool-skill` | 스킬 목록과 `skill` | 설정 없이 dsh의 기본 스킬 폴더만 읽는다: 프로젝트의 `.dsh/skills`·`.agents/skills`, `$DSH_HOME/skills`, `~/.agents/skills`. `standard`가 더하는 프리셋 패키지의 스킬은 뺐다 |
| `tool-ask-user` | `ask_user_question` | |
| `tool-web` | `web_fetch`, 검색 서버를 준 때 `web_search` | `fetch: true`, `search: true`, `searchTimeoutMs: 60000`(2-3h). 검색 백엔드는 번들의 `web` 행이 우리 것(`cs-searxng`)으로 고정하고, 그 백엔드가 준비되지 않으면(`CS_SEARXNG_URL` 없음) dsh가 `web_search`를 도구 목록에서 뺀다. 그래서 DeepSeek 계정이 있는 home에서도 `web_search`가 저절로 생기지 않는다 |
| `tool-todo` | `todo_write` | `standard`와 같은 설정 |
| 압축 묶음 | (도구 없음) | `standard`와 같다 |
| `tool-subagent-control`, `tool-subagent` | `list_agents`, `send_message`, `wait_agent`, `subagent` | `modelSelection: false`, `modelDiscovery: false`: 자식은 부모의 모델로 돈다. `standard`의 `subagent_fork`, `workflow`와 그 엔진은 넣지 않았다. 묶음에 `isolate`가 없다(격리하던 서비스가 `workflow` 엔진의 것이다. **소스 확인**) |

- **dsh의 예약 도구(`tool-schedule`)는 넣지 않았다**(사용자가 정했다, 2026-11-28). `schedule_list`와 `schedule_edit`는 그 세션이 만든 것뿐 아니라 home의 모든 예약을 보고 고치며, 삭제에 승인 단계가 없다. 다른 프리셋의 세션으로 가는 예약의 프롬프트도 바꿀 수 있다. 설정 키가 없어 좁힐 수 없다(**소스 확인**: 업스트림 `packages/schedule/tool-schedule/src/index.ts`). 예약은 사용자가 Automation tasks 화면에서 만든다. 그 화면의 "New"와 "Create in a session"은 에이전트에게 예약을 만들어 달라는 초안을 입력창에 넣는 길이라 우리 프리셋에서는 되지 않고, 메뉴의 "Create manually" 양식만 된다(**소스 확인**: 업스트림 `packages/client/ui-schedule/src/client/`).
- **에이전트가 받는 도구는 정확히 열여섯 개다**: 위의 dsh 도구 여덟 개와 프로젝트 도구 여덟 개. 여기에 등록된 연산마다 연산 도구가 붙는다(**띄워 확인**: 조합 시험 `tests/integration/preset.test.ts`가 모델에게 간 요청의 도구 목록을 통째로 견준다). `bash`, `write`, `edit`, `read`, `glob`, `grep`, `working_directory`가 없다.
- 시스템 프롬프트는 "You are an AI agent powered by DeepSeek Harness." 한 줄, 우리 페르소나, 도구들의 안내, 프로젝트 규칙 절의 순서다. 빈 프로젝트에 한마디를 보낸 첫 요청은 약 22,000자였다(`standard`에서는 약 47,000자. **띄워 확인**).
- **프리셋 밖에서 붙는 호스트 행 셋을 껐다**: `tool-working-directory`(에이전트가 작업 폴더를 옮기는 도구. 프로젝트 계층이 세션의 프로젝트를 작업 폴더로 찾는다), `harness-dev-context`(dsh를 개발할 때의 안내 문단), `skill-office`(오피스 스킬 넷). dsh는 그대로 뜬다(**띄워 확인**). 호스트 행이라 기본 제공 프리셋의 세션도 이 셋을 잃는다.
- **기본값**: 번들이 `agent-preset-registry` 행의 `config.default`를 `comfy-studio`로 덮는다. 행의 필수 키는 `default` 하나다. 번들 계층에서 덮었으므로 설정 화면이 사용자의 선택(`selectedDefault`)을 프로필 계층에 쓸 수 있고, 그 값이 이긴다(**띄워 확인**: `selectedDefault: standard`를 주면 프리셋을 정하지 않은 새 세션이 `standard`의 도구를 받는다). 행을 `--patch`나 home의 패치로 덮으면 설정 화면의 쓰기가 거절된다(**띄워 확인(실험)**).
- **셸은 프리셋을 명시한다.** `hostOf(ctx).openWorkspace`가 `ctx.uiWorkspace.openWorkspace(id, undefined, { agentPreset })`를 부른다. 사용자의 기본값이 `standard`여도 우리 화면이 만든 채팅(프로젝트의 첫 채팅, "새 채팅")은 우리 도구를 받는다(**띄워 확인**: `preset.test.ts`). dsh는 프리셋이 없거나 같은 빈 세션만 다시 쓰고 아니면 새로 만든다(**소스 확인**: 업스트림 `packages/client/ui-workspace/src/client/navigation.ts`의 `createInWorkspace`).
- **dsh 자체의 진입점은 프리셋을 정하지 않는다.** 사이드바의 브랜드 버튼(키보드로 Enter. 포인터는 우리 장치가 막는다), `session.new` 단축키, 저장된 상태가 없는 브라우저의 시작 복원, Automation tasks의 "New"가 그렇다. 그때 dsh는 프로젝트의 빈 세션을 프리셋을 가리지 않고 다시 쓰고 기본 프리셋을 그 세션에 고른다. 설정의 "Set as new task default"도 화면에 있는 빈 세션의 프리셋을 바꾼다(**소스 확인**: 업스트림 `packages/client/ui-workspace/src/client/navigation.ts`, `packages/api/session-controller/src/agent.ts`의 `reuseLive`, `packages/client/ui-agent-preset/src/client/`). 사용자가 기본값을 `standard`로 바꿔 두었으면 그 채팅이 `bash`를 받는다(**띄워 확인**: 브랜드에 Enter).
- **그래서 셸이 프로젝트의 빈 채팅을 우리 프리셋으로 되돌린다**(사용자가 정했다, 2026-11-28. `packages/ui-shell/src/client/follow.ts`의 `followAgentPreset`, 규칙은 `navigation.ts`의 `presetToRestore`). 주 세션이 프로젝트의 세션이고 비어 있고 보관되지 않았고 dsh의 세션 목록이 알려 주는 프리셋이 우리 것이 아니면 우리 프리셋을 고른다. 고르는 길은 `ctx.sessions.create({ workspaceId, sessionId: <그 빈 세션>, agentPreset })`다: dsh가 빈 세션을 그 프리셋으로 다시 쓴다(dsh 자신이 빈 세션에 프리셋을 줄 때 쓰는 길이다. **소스 확인**: 업스트림 `packages/api/session-controller/src/client/contract/sessions.ts`). 세션의 프리셋은 세션 목록의 `byId[id].projectionValues.agentPreset`에서 읽는다(프리셋 레지스트리가 선언한 세션 프로젝션이다. 우리 타입 패키지에 그 선언이 없어 키를 가드로 읽는다). 둘 다 dsh 버전을 올릴 때 다시 본다. 조합 시험 `preset.test.ts`가 기본값이 `standard`인 home에서 브랜드에 Enter를 누른 뒤의 채팅이 우리 도구만 받는지를 본다(구독을 끄면 시험이 실패하는 것을 봤다. **띄워 확인**).
- **되돌리지 않는 것**: 대화가 시작된 세션(dsh도 턴이 돈 세션의 구성은 바꾸지 않는다), 예약이 실행되며 만드는 새 세션(만들 때 글이 들어간다. 그 예약의 프리셋이나 기본값으로 돈다), 프로젝트 밖의 세션.
- **기본 제공 프리셋은 끄지 않았다.** 네 행을 끄면 dsh는 뜨고 목록에 우리 것만 남지만, 그 프리셋으로 만든 기존 세션에 새 글이 보내지지 않는다. 화면에 오류도 없다(호스트에서는 `Unknown agent preset`. **띄워 확인(실험)**).
- 우리 셸에서 프리셋을 고르는 곳은 설정 → Agent presets뿐이다. 새 세션의 프리셋 칩은 우리 채팅 탭에 없다(**띄워 확인(실험)**).
- **서브에이전트의 자식은 부모의 프리셋으로 돈다.** 자식도 프로젝트 도구를 포함해 같은 도구를 받는다(**띄워 확인**: `tests/integration/dsh-features.test.ts`).
- 예약 도구가 있는 프리셋의 에이전트가 예약을 만들면 그 예약의 새 세션은 만든 세션의 프리셋으로 돈다(**소스 확인**). dsh의 Automation tasks 화면에서 만든 예약의 새 세션이 어느 프리셋으로 도는지는 보지 않았다(**미확인**).
- **호스트 플러그인은 `ctx.schedule`로 예약을 만든다**(`@cs/schedule`, 2-3i). `create({ title, prompt, timing: { kind: "rrule", rrule }, target }, actorSessionId?, signal?)`의 `target`은 `{ kind: "session", sessionId }`이거나 `{ kind: "new" | "new_once", create: { cwd, agentPreset } }`다. `agentPreset`은 프리셋 id 문자열이다. `edit({ id, action: "update", patch: { title?, prompt?, timing?, active? } })`와 `edit({ id, action: "delete" })`, `view({ id })`가 있고, 없는 예약은 던지지 않고 `{ code: "schedule_not_found" }`로 답한다. 상태는 `active`·`paused`·`ended`다. 예약의 기록은 `$DSH_HOME/storages` 아래에 있다. 여기까지 **띄워 확인**(2026-11-29, 조합 시험 `schedule.test.ts`: 만들기, 폴더와 프리셋이 저장되는 것, 멈춤, 삭제). 예약에는 만든 이나 꼬리표를 적는 칸이 없다(**소스 확인**). 되풀이 규칙의 하한은 1분이고(`FREQ=SECONDLY`는 거절), 첫 배달은 지금 뒤의 첫 때다(지난 `DTSTART`는 되풀이 규칙에서 괜찮고, 앞날의 때가 하나도 없는 규칙은 `not_future`로 거절한다. **소스 확인**). dsh의 예약 도구는 위임된 에이전트(위임 깊이 > 0)의 호출을 거절한다. 깊이는 세션 헤더의 `delegationDepth`와 에이전트 옵션의 `subagentDepth` 가운데 큰 값이다(**소스 확인**. 맨 위 에이전트가 0으로 읽히는 것은 **띄워 확인**, `preset-store.test.ts`와 `schedule.test.ts`).
- **MCP 서버의 도구는 프리셋을 가리지 않는다.** 호스트 행 `mcp-manager`에 붙인 서버의 도구는 우리 에이전트에게도 간다. 파일을 쓰거나 명령을 실행하는 도구를 가진 MCP 서버를 붙이면 "셸·파일 없음"이 깨진다. 붙일 서버를 고를 때 본다.
- `subagent`의 `cwd` 인자로 자식을 다른 폴더에서 띄울 수 있다(**소스 확인**: 업스트림 `packages/subagent/tool-subagent/src/index.ts`. 설정으로 끌 수 없다). 8-1부터 프로젝트 계층이 그런 자식의 `cs_*` 호출을 거절한다(위임 폴더 울타리. 아래 "역할 프리셋과 위임").
- `persona`의 `includeRuntimeContext`는 기본값(켬)이다. 끄면 파일 정책과 승인 줄이 빠지지만 서브에이전트의 자식에게 가는 위임 깊이와 권한 범위의 안내도 같이 빠진다(**띄워 확인(실험)**).
- 파일 정책(작업 폴더 안 쓰기 허용 등)은 `sandbox-policy` 행의 것이고 사용자가 입력창의 칩으로 세션마다 바꾼다. 하위 폴더를 빼는 설정은 없다. `tool-fs`는 `write: false`, `edit: false`로 읽기 전용이 되지만 `bash`에는 그런 설정이 없다(**소스 확인**). 우리 프리셋에는 둘 다 없으므로 걸리지 않는다.

### 역할 프리셋과 위임 (8-1)

8-1에서 역할 프리셋 다섯(`cs-director`·`cs-writer`·`cs-planner`·`cs-producer`·`cs-reviewer`)을 번들에 더했다. 표와 규칙은 `docs/ARCHITECTURE.md` "역할과 호출 가드"다. dsh 0.2.2-rc.5에서 확인한 것:

- `tool-subagent`의 행 설정: `agentPreset`(자식의 기본 프리셋, 선택), `allowedAgentPresets`(준 때만 도구에 `agent_preset` 열거 인자가 생긴다. id만 실리고 설명은 없다), `modelSelection`(도구에 `provider`·`model`·`reasoning_effort`), `modelDiscovery`(`list_subagent_models`. 한 범위에 한 행만), `maxDepth`(기본 1). `spawn` 프로바이더만 프리셋 지정을 받는다(**소스 확인**: 업스트림 `packages/subagent/tool-subagent/src/index.ts`, `preset-selection.ts`. 2026-12-03).
- **`allowedAgentPresets`로 준 자식은 그 프리셋의 페르소나와 도구로 돈다**(**띄워 확인**: `tests/integration/roles.test.ts`·`preset.test.ts`. 자식의 요청에 역할의 페르소나가 실리고 위임 도구가 없다. 2026-12-03). `agent_preset` 없이 띄운 자식은 부모의 프리셋으로 돈다.
- **`modelSelection: true`만으로는 다른 모델을 고르지 못한다.** 세션에 기록된 정책(dsh 설정의 서브에이전트 모델 선택: 켜기와 허용 모델 목록)이 없으면 부모의 경로만 허용된다. 정책은 새 최상위 세션에 기록되고 자식이 물려받는다(**소스 확인**: `model-selection.ts`, `model-selection-settings.ts`). 정책을 켠 채 다른 모델로 위임하는 것은 보지 않았다(**미확인**).
- 자식은 진짜 세션이다(`origin: "subagent"`, `parentSession`). 세션 머리의 `cwd`는 늘 부모의 것이고, 모델이 준 `cwd`는 그 뒤에 `workingDirectory.set`으로 적용된다. 실효 폴더는 `ctx.workingDirectory.get(session)`이다(**소스 확인**: 업스트림 `packages/subagent/subagent/src/manager.ts`, `child-agent.ts`). 그래서 프로젝트 계층이 실효 폴더를 견줘 거절한다(**띄워 확인**: `roles.test.ts`).
- 세션의 지금 프리셋은 호스트에서 `ctx.agentPresets.presetForSession(session)`(문자열 또는 null), 도구 실행 문맥에서는 `exec.agent.session`으로 닿는다. 브라우저에서 프리셋 목록은 `ctx.get("remote.agentPresets").list()`다(**띄워 확인**: 셸의 새 채팅 메뉴).
- dsh는 프리셋이 다른 빈 세션을 다시 쓰지 않는다: 범용의 빈 채팅이 있어도 메뉴에서 디렉터를 고르면 새 세션이 생긴다(**띄워 확인**: `preset.test.ts`).
- 프리셋 행에는 숨김 표시가 없다. 역할 프리셋도 dsh 설정의 Agent presets 목록에 보인다(**소스 확인**).
- **자식 세션이 한 일은 부모의 채팅에 보이지 않는다**(**띄워 확인**: `tests/integration/drama-goal.test.ts`, 2026-12-03). 부모의 대화에는 `subagent` 호출의 줄("Create subagent"와 설명)과 자식의 마지막 글만 있고, 자식이 부른 도구의 줄(우리 카드가 그려지는 자리)은 자식의 세션에만 있다. 자식 세션을 여는 길은 우리 화면에 없다. 그래서 자식의 제안과 검수는 프로젝트 계층이 기록에 적는 `parent_session`으로 부모의 채팅에 모아 그린다(`docs/ARCHITECTURE.md` "채팅 안의 카드"의 "하위 에이전트의 제안과 검수").
- **`conversation.chat.turnTail` 슬롯은 자기 턴만 받는다**(`turn`의 번호와 상태, `sessionId`). 마지막 턴인지, 세션에 턴이 몇 개인지는 props에 없고, 턴 목록(`useChat`)은 dsh의 대화 뷰 안에만 있다(**띄워 확인**, 2026-12-03). "대화의 끝에 한 번" 그릴 것은 꼬리들이 그려진 턴을 서로 알려 가장 큰 번호가 그린다(`packages/ui-chat-cards/src/client/turn-tails.ts`).

## dsh가 이미 주는 기능

1-4에서 써 봤다(2026-11-28). **띄워 확인**은 조합 시험 `tests/integration/dsh-features.test.ts`가 우리 프리셋 아래에서 지금도 보는 것이고, **띄워 확인(실험)**은 그 단계에서 가짜 LLM으로(일부는 실제 모델로) 한 번 돌려 본 것이다(실험은 `standard` 프리셋에서 했다. 무엇을 돌렸는지는 `docs/archive/PLAN_1-4.md`). 기존 기능이 어디로 가는지는 `docs/LEGACY.md` "대응표"에 있다.

| 기능 | 되는 것 | 없는 것 | 문서(업스트림) |
| --- | --- | --- | --- |
| LLM 프로바이더 | 설정 → Models. DeepSeek, 내장 목록(`anthropic`, `openai`, `moonshotai`, `zai` …), 사용자 지정 API(네 가지 프로토콜). 키는 쓰기 전용이고 `$DSH_HOME/.credentials.yaml`에 저장된다(아래 "LLM 프로바이더 붙이기") | | `docs/user/guide/providers.md` |
| 예약 | 예약 도구가 있는 프리셋(`standard`)의 에이전트가 `schedule_create`(`title`, `prompt`, `rrule`, `target`)로 만들면 정한 때에 그 세션에 메시지가 와서 턴이 돈다(**띄워 확인(실험)**). 우리 프리셋에는 이 도구가 없다(위 "우리 프리셋"). `rrule`은 `DTSTART:…Z` 줄과 `RRULE:…` 줄 둘이다. `target`은 `this_session`·`new_once`·`new`. 새 세션으로 도는 예약의 세션은 그 프로젝트에 붙어 우리 내비게이터에 뜬다. dsh를 껐다 같은 home으로 켜도 남고, 꺼진 동안 지난 것은 켠 직후에 한 번 돈다. "Automation tasks" 화면이 우리 셸에서도 열리고 에이전트 없이 만들 수 있다(**띄워 확인(실험)**) | 실행의 성공·실패 기록(dsh는 보냈다는 것만 남긴다), 연속 실패 뒤 자동 끄기, 실행별 안 읽음. 최소 간격은 60초다. 정확히 한 번을 보장하지 않는다(**소스 확인**) | `docs/user/guide/schedule.md` |
| MCP | `mcp-manager` 행의 `config.servers.<이름>`에 stdio 서버(`transport`, `command`, `args`, `env`)를 적으면 도구가 `mcp__<서버>__<도구>`로 에이전트에게 가고 실행되며, 서버의 안내문이 시스템 프롬프트에 든다(**띄워 확인**). 비밀값은 `${credential:이름}`으로 참조만 적는다. 플러그인이 `ctx.mcpManager.register`로 서버를 등록할 수도 있다(**소스 확인**) | 서버를 더하는 설정 화면(브라우저 쪽 패키지에서 찾지 못했다). 프로필의 패치 파일로 더한다 | `docs/subsystems/mcp.md` |
| 스킬 | 스킬 폴더의 `<이름>/SKILL.md`가 스킬 목록으로 에이전트에게 가고 `skill`이 본문을 읽는다(**띄워 확인**: `$DSH_HOME/skills`). 플러그인이 `ctx.skills.register({ name, description, source, content, invocation })`로 파일 없이 등록해도 같다(**띄워 확인**, 2026-11-29: `@cs/preset`이 프리셋을 `preset-<id>`로 등록하고 조합 시험 `preset-store.test.ts`가 모델이 받는 목록을 본다. 목록은 시스템 프롬프트가 아니라 user 역할의 `<available_skills>` 메시지로 간다. 같은 이름을 다시 등록하면 먼저 것이 이기므로, 바꿀 때는 해제하고 다시 등록한다). 2-4의 작업 절차와 2-3의 프리셋이 이 길로 실린다 | 스킬을 가져오는 화면, 버전, 자동 개선 | `docs/subsystems/skills.md` |
| 웹 가져오기 | `web_fetch`가 페이지를 가져와 Markdown으로 바꾸고 밖에서 온 글이라는 표시를 붙인다(**띄워 확인**) | | — |
| 웹 검색 | 플러그인(호스트 행)이 `ctx.web.registerSearchProvider({ id, title, available, ready, search })`로 검색 백엔드를 등록하고 `web` 행의 `searchProvider`로 고르면 프리셋의 `tool-web`(`search: true`)이 `web_search`를 준다. 인자는 `queries: string[]`이고, 결과 글의 머리에 밖에서 온 글이라는 표시가 붙으며, 백엔드가 던진 `WebError`의 글은 `Error: …`로 모델에게 간다(**띄워 확인**, 2026-11-29: `tests/integration/web-search.test.ts`. 우리 백엔드 `@cs/web-search`) | 고른 백엔드의 `ready()`가 거짓이면 `web_search`는 도구 목록에 없다(**띄워 확인**). 고르지 않으면 dsh가 자기 DeepSeek 백엔드를 먼저 고른다: DeepSeek 경로에서는 공식 검색, 다른 경로에서는 DeepSeek Search API(자격 증명이 있을 때). 먼저 고를 것이 없고 쓸 수 있는 백엔드가 여럿이면 모호하다는 오류다(**소스 확인**). 패치는 행의 `config`를 통째로 바꾸므로 `web` 행을 고칠 때 `fetchProvider: http`를 같이 적는다. 검색 요청에는 언어·기간 인자가 없다. 프로바이더의 `available()`은 네트워크를 건드리지 않는 로컬 검사여야 한다 | 2-3h |
| 서브에이전트 | `subagent`(`description`, `prompt`)를 부르면 자식이 따로 돌고 끝나면 마지막 글이 부모에게 메시지로 와서 부모가 이어 간다. 자식은 부모의 구성을 물려받아 프로젝트 도구와 프로젝트 규칙·상태를 받는다(**띄워 확인**). 자식 세션은 우리 내비게이터에 줄로 뜨지 않는다(**띄워 확인(실험)**). `tool-subagent` 행의 `agentPreset`·`allowedAgentPresets`로 자식의 프리셋을 정하거나 고르게 할 수 있다(**소스 확인**) | 이름 있는 역할 에이전트, 검수 판정과 재시도, 위임 카드 | `docs/subsystems/subagent.md` |
| 첨부 | 입력창이 파일을 받는다. 이미지(PNG·JPEG·WebP·GIF, 20장까지)는 모델 항목에 `input: [text, image]`가 있으면 요청에 이미지로 실린다. 없으면 보내기가 막힌다. 그 밖의 파일은 사본이 `$DSH_HOME/attachments/v1/…`에 생기고 에이전트에게는 그 경로를 알리는 글만 간다(**띄워 확인(실험)**). 호스트 플러그인은 `ctx.attachments`(`imageHostPath`, `fileHostPath`, `readImage`, `readFileStream`)로 참조에서 경로와 바이트를 얻는다(`imageHostPath`는 **띄워 확인**, 2026-11-29. 나머지는 **소스 확인**). 입력창의 숨은 `input[type=file]`이 파일을 받아 `POST /api/session/uploadFileBinary`로 올리고, 올리는 중이거나 실패한 파일이 있으면 보내기 단추가 꺼져 있다(이미지가 아닌 바이트를 `.png`로 올리면 계속 꺼져 있다). 이미지를 받는 모델에게 가는 사용자 메시지는 dsh의 안내 글(이름, sha256, 저장된 사본의 경로), 이미지, 사용자가 쓴 글의 차례다(**띄워 확인**, 2026-11-29). 에이전트 루프는 `agent/pre-step` 사슬이 끝난 뒤에 `user/message`를 기록하므로, 그 스텝의 메시지에 무언가를 맞추려면 `user/message` 이벤트가 아니라 pre-step에서 한다(**소스 확인**). 도구 결과도 이미지를 싣는다(`{ type: "image", attachment }` 블록. `ctx.attachments.saveImage`로 저장한 참조): OpenAI 호환 경로에서는 도구 메시지 뒤의 user 메시지("Attached image(s) from tool result:")로 가고, 도구 메시지에는 dsh가 사본의 이름·sha256·경로 안내를 덧붙인다. 같은 인자로 같은 도구를 되풀이해 부르면 dsh가 그만하라는 user 메시지를 넣는다(**띄워 확인**, 2026-11-29. `tests/integration/media.test.ts`). 저장소는 이미지를 정규화하고(긴 변 2048까지), 선언한 종류와 바이트가 다르면 거절한다. 이미지를 받지 않는 모델에게는 자리 표시 글로 바뀌고, 요청 하나에 50장을 넘으면 오래된 것부터 글이 된다(**소스 확인**) | 오디오·영상을 에이전트가 볼 수 있는 모양으로 바꾸는 것(2-6). 첨부를 프로젝트의 에셋으로 들이는 것은 2-5가 만들었다(`@cs/asset`. 첨부 저장소는 home에 있고 에셋은 프로젝트 폴더로 복사된다) | `docs/subsystems/attachment.md` |
| 메시지 | 복사, 좋아요·싫어요, "Branch into a new conversation"(그 메시지에서 새 세션으로 갈라지고 우리 내비게이터에 뜬다. **띄워 확인(실험)**) | 답 다시 만들기, 보낸 글을 고쳐 다시 보내기(버튼도 메뉴도 문자열도 없다) | — |
| 대화 검색 | 세션 전문 검색 백엔드(`session-query-sqlite`)와 세션 컨트롤러의 `search`, 입력창의 `@`로 다른 세션 참조(**소스 확인**. `search`는 3-6에서 불러 봤다: 기본 구성에서는 색인이 꺼져 있어 거절된다. "브라우저 쪽 서비스") | 에이전트가 쓰는 검색 도구(셸의 검색 입력은 3-6에서 했다) | — |
| 진행·안 읽음 | 브라우저 쪽 서비스 `uiSession.sessionStatus`가 세션별 `running`·`pendingInteraction`·`completionUnread`를 준다(**띄워 확인**, 2026-11-29: 슬롯 `sidebar.workspaces`의 props `useSessionStatus`로 읽었다) | —(내비게이터의 점은 3-6에서 했다) | — |
| 기억 | 서드파티 MCP 기억 서버 세 가지의 예시 구성만 있다(기본 꺼짐) | | `docs/user/guide/mcp-memory.md` |
| 원격 접속 | 리버스 프록시 + `--trusted-host`. 로그인은 토큰 주소 + 세션 쿠키(아래 "리버스 프록시와 로그인") | | `docs/user/guide/public-deployments.md` |

에이전트가 이 기능을 쓰려면 프리셋에 그 도구의 플러그인이 있어야 한다(예약은 `tool-schedule`과 `time-context`. 우리 프리셋에는 넣지 않았다. 웹은 `tool-web`, 위임은 `tool-subagent`와 `tool-subagent-control`, 스킬은 `tool-skill`과 스킬을 주는 쪽). MCP의 도구와 첨부는 프리셋과 상관없이 호스트 행이 준다. 우리 프리셋의 구성은 위 "우리 프리셋"에 있다.

### LLM 프로바이더 붙이기

기본 구성의 모델은 `agent-default-model` 행의 `provider: deepseek-official`, `model: deepseek-flash`이고, 키는 `DEEPSEEK_API_KEY`다. DeepSeek 말고 다른 것을 붙이려면 `llm-pi-ai` 행에 프로바이더를 적고 `agent-default-model`을 그쪽으로 돌린다. OpenAI 호환 서버를 이렇게 붙여 채팅했다(**띄워 확인**, 2026-11-28).

```yaml
# $DSH_HOME/profiles/comfy-studio/cordis.patch.yml (또는 --patch 파일)
- id: llm-pi-ai
  config:
    providers:
      my-llm:                          # 프로바이더 id. 소문자와 하이픈
        displayName: My model
        api: openai-completions        # OpenAI Chat Completions
        baseURL: http://<host>:<port>/v1
        apiKeyEnv: MY_LLM_API_KEY      # 키의 참조다(이름만). 키 값은 이 파일에 적지 않는다(아래)
        reasoning: medium              # 입력창의 "Default"가 보내는 추론 강도
        compat:
          thinkingFormat: openai       # 추론 강도를 reasoning_effort로 보낸다
        models:
          - id: <model id>
            name: <표시 이름>
            contextWindow: 131072      # 모델에 맞춘다
            maxTokens: 16384
            reasoningEfforts: { off: none, low: low, medium: medium, high: high }   # 단계: 서버가 받는 값
- id: agent-default-model
  config:
    provider: my-llm
    model: <model id>
```

- **키는 참조로만 적는다.** `apiKeyEnv`는 키 값이 아니라 자격 증명의 이름이고, dsh가 요청마다 자격 증명 서비스로 푼다. 우리 플러그인도 같은 길을 쓴다: 설정 칸에 `role('credential-ref')`를 붙이고 요청할 때 `ctx.get("credentials")?.resolve(credentialRef(이름))`으로 읽는다(`@cs/media`의 받아쓰기. 가짜 서비스로만 보았다. **소스 확인**, 2026-11-29). 그 이름의 환경 변수를 준 채 띄우면 그 값을 쓴다(**띄워 확인**). 설정 화면에서 넣은 키는 `$DSH_HOME/.credentials.yaml`에 저장된다고 업스트림 문서에 있다(**소스 확인**. 해 보지 않았다). 키나 토큰을 `headers`나 `baseURL`에 직접 적지 않는다. 프로필의 패치 파일은 평문이고, gitignore된 home 안에 있어도 "비밀값을 평문으로 설정 파일에 남기지 않는다"(`AGENTS.md`)에 걸린다.
- **키를 받지 않는 서버에도 `Authorization` 헤더나 키가 있어야 한다.** dsh가 쓰는 OpenAI 호환 구현은 둘 다 없으면 요청을 보내지 않는다(**소스 확인**: `@deepseek-ai/dsh-llm-pi-ai` README "Known Limitations"). 이때는 `apiKeyEnv`의 변수에 아무 값이나 주거나, `apiKeyEnv` 대신 `headers: { Authorization: Bearer none }`처럼 비밀이 아닌 자리 채우기 값을 적는다. 둘 다 해 봤다(**띄워 확인**). 헤더에 값을 직접 적는 것은 인증이 없는 서버의 자리 채우기에만 쓴다.
- 프로필의 `cordis.patch.yml`에 적어도 되고 `--patch` 파일로 줘도 된다. 프로필 파일에 적은 것은 dsh가 설정 화면의 값을 같은 파일에 덧붙여도 주석까지 그대로 남았다(**띄워 확인**). 패치로 넣은 프로바이더는 설정 → Models에 "Custom"으로 보인다.
- 이렇게 모델이 잡힌 home에서는 "Get started" 창이 뜨지 않는다. 새로고침해도 뜨지 않는다(**띄워 확인**).
- **추론.** 응답의 `reasoning_content`는 `compat` 설정 없이도 추론으로 읽히고, 다음 요청에 그 메시지의 `reasoning_content`로 되돌아간다. `reasoningEfforts`를 적지 않으면 추론 관련 값을 아무것도 보내지 않아 서버의 기본값대로 돈다. 적으면 입력창의 모델 선택에 "Effort"가 생기고 고른 단계의 값이 `reasoning_effort`로 간다(`thinkingFormat: openai`일 때). 프로바이더의 `reasoning`을 적지 않았을 때 "Default"는 `off`의 값을 보냈고, `reasoning: medium`을 적자 `medium`의 값을 보냈다. 세션 제목을 만드는 요청은 그때도 `off`의 값으로 갔다(**띄워 확인**: 요청을 기록하는 프록시로 봤다).
- dsh가 보내는 요청: `stream: true`, `stream_options.include_usage`, `store: false`, `max_completion_tokens`(모델의 `maxTokens`. 제목 요청은 4096). 첫 메시지 뒤에 세션 제목을 만드는 요청이 도구 없이 따로 간다(시스템 프롬프트 "Create a concise title…"). 답이 세션의 이름이 되어 우리 내비게이터의 줄에 뜬다.
- 설정 화면의 폼("Add model provider" → "Custom model API")으로 추가하는 것은 폼이 뜨는 데까지만 봤다(**미확인**). `compat`와 `reasoningEfforts`를 폼으로 적을 수 있는지도 모른다.
- 이미지 입력은 모델 항목의 `input: [text, image]`로 켠다(**소스 확인**. 해 보지 않았다).

## 실제 모델로 확인한 것

1-3에서 실제 모델을 붙여 본 것이다(2026-11-28, **띄워 확인**). 모델은 DeepSeek가 아닌 OpenAI 호환 서버의 추론 모델이고(위 "LLM 프로바이더 붙이기"의 구성. 주소와 모델 이름은 적지 않는다), 에이전트 프리셋은 기본 `standard`다. 같은 항목을 가짜 LLM을 붙인 조합 시험 `tests/integration/chat.test.ts`가 본다("띄워서 확인하는 법"). DeepSeek 프로바이더로는 해 보지 않았다.

| 항목 | 결과 |
| --- | --- |
| 메시지 | 우측 탭의 입력창에서 Enter로 보내면 사용자 글과 답(Markdown, 코드 블록)이 그려진다. 콘솔 오류·경고는 0건이다 |
| 추론 | 턴의 단계 안에 "Think" 줄로 그려진다(`data-variant="think"`) |
| 도구 호출 | 턴의 단계 안에 `tool.call.toolview` 슬롯으로 그려진다. 뿌리 요소에 `data-tool="<도구 이름>"`과 `data-state`가 붙는다. 우리 연산 도구는 dsh의 기본 모양("Tool call · cs_… · <인자 요약>")으로 나온다 |
| 턴의 단계 | 턴이 끝나면 추론·도구 호출·끼워 넣은 메시지가 "Completed in N s" 줄(`button[data-turn-process]`) 아래로 접히고 답만 남는다. 접힌 동안 그 안의 요소는 DOM에 없다 |
| 중지 | 턴이 도는 동안 전송 버튼이 중지 버튼이 된다(같은 요소이고 `aria-label`이 "Send message"에서 "Stop generating"으로 바뀐다). 누르면 약 1.5초 안에 멈추고, 모델로 가던 요청도 끊긴다. 그때까지 온 글과 "Stopped" 표시가 남고, 다음 턴이 정상으로 돈다. Esc로는 멈추지 않는다 |
| 브라우저를 닫아도 도는 턴 | 턴 도중에 탭이나 브라우저를 닫아도 호스트가 도구를 실행하고 모델과 계속 주고받아 턴을 끝낸다. 결과는 세션에 남는다. 같은 브라우저로 다시 열면 같은 세션이 열리고, 턴이 아직 도는 중이면 진행 중인 모습 그대로 이어서 보인다 |
| 새 브라우저 | 저장된 상태가 없는 브라우저(다른 기기, 시크릿 창)로 열면 마지막 프로젝트의 **새 빈 채팅**이 열린다. 앞의 세션은 내비게이터 목록에 있다 |
| 셸 도구 | `bash` 도구가 돈다(`echo`, `sleep`). pnpm이 `node-pty` 등의 설치 스크립트를 돌리지 않은 상태 그대로다 |
| 우리 도구 | 프로젝트 도구 여덟 개와 연산 도구가 에이전트의 도구 목록에 있고, 모델이 불러 실행된다("호스트 쪽") |
| 프로젝트 규칙과 상태 | 시스템 프롬프트에 프로젝트 규칙 절이, 첫 턴에 프로젝트 상태 메시지가, 화면에서 바꾼 뒤의 턴에 갱신 메시지가 있다("호스트 쪽") |
| 기록 | 에이전트가 부른 연산의 기록에 `actor: agent`, `surface: chat`, 턴 번호, 세션, 도구 호출 id가 남는다 |
| 세션 여럿 | 한 프로젝트에 대화가 있는 세션이 여럿이면 내비게이터에 제목과 함께 줄로 뜨고, 줄을 누르면 그 대화가 보인다. 새로고침해도 보던 세션이 열린다 |

하지 않은 것: 채팅 안의 카드 슬롯에 우리 React 컴포넌트를 그리는 것(3-4), 승인을 묻는 도구(`ask_user_question`, 파일 정책에 걸리는 명령), 첨부와 이미지 입력, 긴 대화의 압축, 재생성·편집·분기, DeepSeek 프로바이더에서의 추론 표시와 웹 검색.

## 리버스 프록시와 로그인

dsh 웹을 다른 기기에서 쓰는 길이다. 1-5에서 띄워 봤다(2026-11-28). 표시가 **띄워 확인**이면 조합 시험 `tests/integration/proxy.test.ts`가 지금도 본다. **띄워 확인(실험)**은 그 단계에서 한 번 돌려 본 것이고 시험 코드는 남기지 않았다(컨테이너의 nginx 1.27과 Caddy 2.8, 자체 서명 인증서가 필요해서다. 무엇을 돌렸는지는 `docs/archive/PLAN_1-5.md`). 권하는 구성은 `docs/ARCHITECTURE.md` "접속과 배포"에 있다.

**프록시 뒤에서**

- dsh에 줄 옵션은 **`--trusted-host <브라우저가 보는 호스트>` 하나**다. 포트를 빼면 모든 포트에 맞는다. `--public-url`은 출력되는 로그인 주소를 그 출처로 바꿔 줄 뿐이고 신뢰를 주지 않는다. `--host`는 그대로 둔다(루프백. **띄워 확인**. `--public-url`만 준 경우는 **띄워 확인(실험)**).
- `--trusted-host`가 없으면 페이지는 열리지만 `/api/*`와 `/cs/events`가 403이고 화면이 "Reconnecting…"에서 멈춘다(403은 **띄워 확인**, 화면은 **띄워 확인(실험)**). dsh는 요청의 Host가 루프백, 듣는 주소, 신뢰 목록 가운데 하나인지 보고, `Origin`이 있으면 Host와 같은지 본다(**소스 확인**: 업스트림 `packages/client/connection/src/api-request-trust.ts`). 신뢰되는 Host인데 로그인하지 않았으면 401이다(**띄워 확인**).
- **프록시는 브라우저의 Host를 그대로 넘긴다.** 업스트림 주소로 바꾸면 브라우저가 보낸 `Origin`과 어긋나 403이 된다(**띄워 확인**).
- **프록시는 WebSocket 업그레이드를 전달한다.** dsh의 실시간 채널이 `/api/remote.mux`의 WebSocket이다(**띄워 확인**: 프록시가 업그레이드를 본다. 업그레이드 헤더를 넘기지 않는 nginx 설정에서 연결이 404로 실패하는 것은 **띄워 확인(실험)**). 우리 이벤트 스트림 `/cs/events`는 SSE다.
- 프록시 뒤에서 로그인, 프로젝트 만들기, 채팅, 이벤트 스트림이 된다. 이벤트는 연산을 실행하고 곧바로 온다(**띄워 확인**: 시험은 2초 안인지를 본다. 잰 값은 20~30ms였다). nginx와 Caddy의 기본 설정에서도 흘렀다(**띄워 확인(실험)**). 우리 헤더 `x-accel-buffering: no`를 nginx가 무시하게 해도 흘러서, 그 헤더가 꼭 있어야 하는지는 가르지 못했다(**미확인**).
- dsh는 `X-Forwarded-*`를 읽지 않는다. 쿠키의 `Secure`는 dsh가 직접 TLS로 들을 때만 붙는다. 프록시가 HTTPS이고 dsh가 평문이어도 된다(**띄워 확인(실험)**, **소스 확인**: `browser-auth.ts`).
- 프록시 쪽 Basic 인증은 dsh와 부딪치지 않는다. dsh는 `Authorization` 헤더를 읽지 않는다(**띄워 확인(실험)**: Basic 인증을 건 HTTPS 프록시 뒤에서 채팅과 WebSocket까지. **소스 확인**: `packages/client/connection/README.md`).
- 경로 접두사 아래에 올리는 것은 하지 않는다. 우리 셸이 `/api/cs/…`와 `/cs/events`를 절대 경로로 부른다(`packages/ui-shell/src/client/api.ts`. 띄워 보지 않았다). 호스트 이름의 뿌리에 올린다.
- 프록시 없이: `--tls-cert`·`--tls-key`로 dsh가 직접 HTTPS로 듣는다(이때 쿠키에 `Secure`가 붙는다. 인증서를 바꾸면 다시 띄운다). `--host <사설 주소>`로 평문으로 직접 열 수도 있고, dsh가 경고를 찍는다. 모든 주소(`0.0.0.0`)로 듣는 것은 dsh가 거절한다(**띄워 확인(실험)**). 그래서 컨테이너에서는 시작 스크립트가 컨테이너의 주소 하나를 찾아 `--host`로 넘긴다(`CS_SERVE_HOST`. `docs/ARCHITECTURE.md` "컨테이너로 돌리기", 2026-11-30). 로그인하지 않은 요청에는 뿌리 경로(`/`)도 401로 답한다(**띄워 확인(실험)**, 2026-11-30).

**로그인**

- 토큰은 프로세스마다 새로 만든다. 같은 home으로 다시 띄우면 토큰이 바뀌고 앞의 토큰은 401이다(**띄워 확인**). 고정하거나 다시 찍는 길은 없다(**소스 확인**).
- 토큰이 든 주소를 열면 쿠키를 받는다. 쿠키는 `HttpOnly; SameSite=Strict; Path=/`, 수명은 30일이고 쓴다고 늘어나지 않는다. `connection` 행의 `cookieMaxAgeDays`로 바꾼다(**띄워 확인(실험)**).
- 쿠키는 호스트(HTTP에서는 포트까지)에 묶인다. 주소가 다르면 따로 로그인한다(**띄워 확인(실험)**).
- **같은 home, 같은 주소면 다시 띄워도 쿠키가 유효하다**(**띄워 확인**). 서명 비밀이 `$DSH_HOME/.credentials.yaml`에 있다. 새 토큰이 필요한 것은 쿠키가 없거나 만료된 브라우저뿐이다.
- 비밀번호나 계정 로그인은 없다. 토큰 로그인은 소유자(`owner`)다(**소스 확인**: `rpc-host.ts`).
- 로그인하지 않은 요청: `/`는 401과 안내 글, `/api/cs/projects`와 `/cs/events`는 401이다. 정적 파일은 인증 없이 나간다(**띄워 확인(실험)**. `/api/cs/projects`의 401은 **띄워 확인**).
- **로그인 주소는 표준 출력에 찍힌다.** 서비스로 돌리면 그 줄이 서비스 로그에 남고, 토큰은 프로세스가 사는 동안 유효하다. `web-runtime` 행의 `printUrl: false`로 끌 수 있다고 소스에 있다(**소스 확인**. 끄면 새 브라우저가 로그인할 주소를 얻을 길이 없다).

**새 브라우저**

- 저장된 상태가 없는 브라우저가 앞 세션이 아니라 새 빈 채팅을 여는 것은 dsh의 동작이다. dsh는 보던 세션을 브라우저의 localStorage(`dsh.sessions.current`, 출처별)에 두고, 값이 없으면 가장 최근 작업공간의 빈 세션을 열거나 만든다(**띄워 확인(실험)**: 그 값을 옮겨 준 브라우저는 앞의 대화를 열었다. **소스 확인**: 업스트림 `packages/client/ui-workspace/src/client/navigation.ts`의 `restoreSelection`).
- 같은 브라우저라도 접속 주소가 다르면 저장이 따로다(`127.0.0.1`과 `localhost`도 다르다).
- **우리 셸은 처음 온 브라우저를 홈에서 시작하게 한다**(사용자가 정했다). dsh의 그 시작 복원 한 번을 따라가지 않는다. 처음 온 브라우저인지는 셸의 자기 표시(localStorage `cs.shell.visited`)로 가리고 dsh의 저장 값은 읽지 않는다(**띄워 확인**: `tests/integration/fresh-browser.test.ts`. 규칙은 `packages/ui-shell/src/client/navigation.ts`의 `startupRestore`).

## 포크에서만 되는 것

DreamVerse가 dsh 코어에 넣은 패치로만 되는 기능이다. 업스트림 0.2.2-rc.5와 0.2.3-alpha.2 어디에도 없다. **기대지 않는다.** 필요해지면 멈추고 사용자에게 알린다.

- `conversation.chat.markdown` 체인 — 채팅 Markdown의 링크·이미지·표를 다른 React 컴포넌트로 그리기. 업스트림에는 코드 펜스용 `conversation.chat.markdown.fence`만 있다.
- `conversation.input.reference` 슬롯, 프롬프트 편집기 Factory 슬롯, `inputTriggers.controllerFor` — 입력창 참조 칩의 모양과, 채팅 밖에서 쓰는 같은 프롬프트 입력기.
- `conversation/before-send` 이벤트 — 전송 직전에 끼어들기(DreamVerse는 첫 메시지에서 프로젝트를 자동으로 만든다).
- 그 밖: `sidebarRight.expanded` 구독, `conversation.session`의 `focus` 속성, 도구 표시 이름 사전, `@deepseek-ai/dsh-mcp-servers` 패키지.

DreamVerse 화면 패키지 중 셋은 0.2.2-rc.5에 없는 이름을 써서 그대로 가져올 수 없다(이름 대조, 2026-11-25): `@dv/ui-composer`(`PromptChip`, `PromptContent`, `PromptChangeCause`, `PromptHostModel`, `ReferenceFaceOwner`, `MarkdownElement`, `MarkdownTableElement` 일곱 개), `@dv/ui-text-node`(`PromptContent`, `PromptHostModel` 등), `@dv/ui-mcp-presets`(`@deepseek-ai/dsh-mcp-servers`).

## dsh 내부에 기대는 장치

슬롯이 없는 것을 건드리는 방법이다. 동작은 하지만 dsh의 공개 계약이 아니라서 버전을 올리면 깨질 수 있다. **한 파일에 모으고 주석으로 표시한다.**

| 장치                       | 예                                                                                                                  | 확인                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| CSS 클래스 접미사로 숨기기 | `button[class$="_newSession"] { display: none !important; }`(CSS Modules의 해시 앞 이름에 건다)                     | 띄워 확인(0.2.2-rc.5에서 맞는다)      |
| 서비스 함수 덮어쓰기       | DreamVerse는 `ctx.uiWorkspace.startSession`과 `ctx.workspaces.initializeDefault`를 `Object.defineProperty`로 바꾼다 | 소스 확인(DreamVerse)                 |
| 사전 문자열 바꾸기         | DreamVerse는 로케일 사전을 직접 고쳐 문구를 바꾼다                                                                  | 소스 확인(DreamVerse)                 |
| 명령 목록 가리기           | DreamVerse는 `commandUi.directory.fetchCommands`를 바꾼다                                                           | 소스 확인(DreamVerse)                 |

**우리가 쓰는 장치는 셋이다.** 앞의 둘은 3-0에서 더했다(사용자가 "최소"를 골랐다, 2026-11-28). 셋째인 브라우저 탭 제목과 파비콘은 사용자가 바꾸기로 정해서 더했다(2026-11-30). 셋 다 `packages/ui-shell/src/client/chrome.ts`와 `chrome.module.css`에 있고, 파일 머리의 주석에 무엇에 기대는지와 버전을 올릴 때 다시 볼 것이 적혀 있다. 조합 시험이 장치마다 본다: 앞의 둘은 `tests/integration/shell.test.ts`, 셋째는 `tests/integration/browser-tab.test.ts`다. 장치를 빼면 시험이 실패하는 것을 확인했다(**띄워 확인**, 앞의 둘은 2026-11-28, 셋째는 2026-11-30).

| 장치 | 하는 일 | 기대는 것 |
| --- | --- | --- |
| 서비스 함수 덮어쓰기 | `ctx.workspaces.initializeDefault`를 `undefined`를 돌려주는 함수로 가린다. 작업공간도 세션도 없는 첫 실행에서 dsh가 기본 작업공간(`<문서 폴더>/deepseek-harness/default-workspace`)을 만들지 않는다. 플러그인이 내려가면 가린 것을 지운다 | `initializeDefault`가 작업공간 서비스의 프로토타입 메서드이고, dsh의 첫 실행이 부르는 것이 이것 하나이고, `undefined`를 "열 것이 없다"로 다룬다(**소스 확인**: 업스트림 `packages/client/ui-workspace/src/client/navigation.ts`의 `restoreSelection`). Cordis의 서비스 프록시에는 get·set·apply 트랩만 있어 `defineProperty`가 실제 서비스에 닿는다(**소스 확인**) |
| CSS 클래스 접미사 | `[data-slot="sidebar"] button[class*="_brand "]`, `[class$="_brand"]`의 포인터 입력을 끈다. 브랜드를 눌러도 새 세션이 열리지 않는다 | 브랜드가 `<해시>_brand` 클래스의 `<button>`이고 누르면 `startSession()`을 부른다. 접힌 사이드바에는 그 버튼이 없다(**소스 확인**: 업스트림 `packages/client/ui-sidebar/src/client/SidebarRoot.tsx`). 키보드(Tab, Enter)로는 여전히 눌린다 |
| `<head>`의 제목과 아이콘 고쳐 쓰기 | 브라우저 탭 제목을 홈과 dsh의 페이지(Plugins 등)에서 `ComfyStudio`, 프로젝트가 열려 있으면 `<프로젝트 이름> — ComfyStudio`로 둔다(셸의 저장소와 `ctx.layout.panelInfo`에서 셈한다, `tab-title.ts`). `<head>`를 지켜보는 `MutationObserver`가 누가 제목을 바꾸면 우리 것으로 다시 쓴다(우리가 쓴 것은 이미 우리 것이라 다시 쓰지 않으므로 돌고 돌지 않는다). 아이콘은 우리 마크의 SVG data URL(`mark.ts`, 색을 박아 넣었다: 사각형 `#0f1115`, 글자 `#f9fafb`)을 가진 `<link rel="icon">` 하나만 둔다. dsh의 아이콘 링크는 자리를 기억해 두고 빼며, 나중에 나타나는 아이콘 링크도 빼고, 우리 링크가 지워지거나 `href`가 바뀌면 되돌린다. 플러그인이 내려가면 dsh가 마지막에 쓴 제목과 dsh의 아이콘 링크가 제자리로 돌아온다 | 제목을 쓰는 것이 ui-layout의 `DocumentTitle` 하나다. 주 세션의 제목이 바뀌거나 가운데의 패널이 바뀔 때만 React 효과에서 `document.title`을 쓴다: 패널이 없으면 `<주 세션 제목> — DeepSeek Harness`, 있거나 세션에 제목이 없으면 `DeepSeek Harness`(빌드에 박힌 문자열이다). 읽지 않은 수나 활동 표시는 넣지 않는다(**소스 확인**: `@deepseek-ai/dsh-client-ui-layout`의 `lib/client.js`, 업스트림 `packages/client/ui-layout/src/client/DocumentTitle.tsx`). 아이콘은 dsh 웹이 내보내는 `index.html`(`@deepseek-ai/dsh-web-frontend`의 `dist/index.html`)의 `<link rel="icon">` 둘(`favicon.svg`는 라이트, `favicon-dark.svg`는 다크 `prefers-color-scheme`)이고, 실행 중에 아이콘 링크를 건드리는 dsh 코드는 없다(**소스 확인**: 클라이언트 패키지와 웹 번들에서 `rel="icon"`, `favicon`, `document.title`을 찾았다). **띄워 확인**(2026-11-30, 조합 시험): dsh가 제목이 생긴 채팅에서 `<채팅 제목> — DeepSeek Harness`를, Plugins에서 `DeepSeek Harness`를 실제로 쓰고 탭은 우리 것으로 남는다. 다크에서도 아이콘은 우리 것 하나다. 셸 번들을 띄운 채 이 장치만 빼고 다시 빌드하면(새로고침 없이 플러그인이 다시 실린다) 제목이 `DeepSeek Harness`로, 아이콘이 dsh의 두 링크로 돌아오고 콘솔 오류가 없다(이 확인은 시험으로 남기지 않았다) |

**호스트 쪽에서 dsh의 내부를 읽는 곳이 하나 더 있다**(8-1): `packages/project/src/dsh-session.ts`가 도구 실행 문맥의 세션 머리(`origin`, `cwd`)와 `agentPresets.presetForSession`, `workingDirectory.get`을 이름과 모양으로 읽는다(그 패키지들에 의존하지 않는다). 서비스가 없거나 모양이 다르면 null이고, 그때 위임 폴더 울타리는 거절하지 않고 역할의 규칙은 걸리지 않는다. 버전을 올릴 때 `tests/integration/roles.test.ts`가 깨지면 이 파일을 본다.

셋째 장치에서 dsh의 것으로 남긴 것: 홈 화면에 추가할 때 쓰는 `apple-touch-icon`(PNG), 웹 매니페스트(이름 `DeepSeek Harness`, 아이콘 PNG), `apple-mobile-web-app-title`(`DSH`). 바꾸려면 PNG 파일이나 매니페스트를 갈아 끼워야 한다. 설정은 페이지가 아니라 창(`role="dialog"`)이라 dsh도 제목을 바꾸지 않고, 우리 탭 제목도 그 아래 페이지의 것이 남는다. 설정 창이 열렸는지를 알리는 공개된 값은 없다(**소스 확인**: `@deepseek-ai/dsh-client-ui-settings`의 계약은 열기·닫기 함수만 준다).

DreamVerse가 CSS로 숨기거나 막는 기본 요소(`packages/dv/ui-shell/src/client/chrome.tsx`, **소스 확인(DreamVerse)**). 우리는 이 가운데 브랜드 누르기만 막는다. 아래는 추린 것이고, 선택자가 0.2.2-rc.5에서 맞는지는 첫 줄과 셋째 줄만 확인했다. 첫 줄(새 세션 버튼)은 0.2.2-rc.5에서는 슬롯 `sidebar.session.action`으로 바꿀 수 있어 장치가 필요 없다.

```css
button[class$="_newSession"] { display: none !important; }                                   /* 새 세션 버튼 */
nav[class$="_panelList"]:has(span[class*="_panelTitle"]) { display: none !important; }     /* 펼친 사이드바의 패널 목록 */
button[class*="_brand "] { pointer-events: none; cursor: default; }                         /* 브랜드를 눌러 새 세션 열기 */
button[aria-label$=" of context used"] { display: none !important; }                        /* 입력창의 컨텍스트 사용량 */
[data-trigger-menu] span[class$="_itemAlias"] { display: none !important; }                 /* 명령 메뉴의 별칭 */
span[class$="_brandMark"]:has(> [data-slot="sidebar.brand.mark"]:empty) { display: none !important; }  /* 빈 브랜드 마크 */
```

## 함정

- 브라우저 절반에서 `inject`에 적지 않은 서비스를 `ctx.remote`처럼 속성으로 읽으면 던진다(`cannot get property "remote" without inject`). 있을 수도 없을 수도 있는 서비스는 `ctx.get("remote.agentPresets")`처럼 `get`으로 읽는다(8-1에서 밟았다, **띄워 확인**, 2026-12-03).
- dsh는 위임된 자식의 과제 글 끝에 자기 안내 문장을 공백 없이 붙인다("…writerYour final answer…"). 가짜 LLM이 과제 글의 마지막 낱말로 자식을 가르면 낱말이 붙어 버린다. 가르는 낱말 뒤에 다른 낱말을 둔다(8-1의 조합 시험에서 밟았다, 2026-12-03).
- 새 프로필을 처음 열면 "Preview Notice" 창(버튼은 `Continue`)과 "Get started" 창(API 키·로그인, `Close`로 닫는다)이 차례로 뜬다. 첫 창이 떠 있는 동안 페이지 전체가 inert라 클릭이 막힌다.
- Preview Notice 창은 페이지 로드가 끝난(`networkidle`) 뒤에 뜬다(2026-11-27에 잰 것은 약 24ms 뒤). 로드 직후에 `count()`로 있는지 보면 0이 나와 닫지 못하고 지나간다(2026-11-26에 그렇게 됐다). 창이 뜨기를 기다린 뒤 닫는다. 조합 시험의 `openPage`가 그렇게 한다.
- 두 창을 설정으로 끄는 길이 소스에 있다: Preview Notice는 `ui-settings-general` 행의 `welcomeNoticeVersion`이 지금 판(`2026-09-28.1`)과 같으면 뜨지 않고, Get started는 `ui-settings-models` 행의 `credentialOnboarding: false`로 끈다(**소스 확인**. 띄워 보지 않았다. 패치는 행의 `config` 전체를 바꾸므로 그 행의 다른 키도 같이 적어야 한다).
- dsh는 환경 변수의 모델 키(`DEEPSEEK_API_KEY` 등)를 읽는다(**소스 확인**. 프로바이더의 `apiKeyEnv`가 가리키는 환경 변수를 읽는 것은 **띄워 확인**, 2026-11-28). 키가 있는 셸에서 띄우면 첫 실행 창과 프로바이더 상태가 달라질 수 있다. 조합 시험은 허용 목록의 환경 변수만 넘긴다.
- 런처의 옵션은 웹 앱 옵션보다 앞에 적는다("기본 정보"의 CLI).
- 저장소 도메인의 이름은 `^[a-z][a-z0-9_]*$`여야 한다(`-`가 들면 `defineDomain`이 모듈을 읽을 때 던져 플러그인이 뜨지 않는다). `per-record` 레이아웃의 레코드 열쇠는 `[a-zA-Z0-9_-]+`다(`.`을 쓰지 못한다). 도메인은 열 때만 레코드를 검증하므로 쓰기 전의 검증은 플러그인이 한다(**소스 확인**과 단위 시험, 2026-11-29. 2-3f에서 밟았다).
- 시스템 프롬프트에 글을 늘 실으려면 `ctx.systemPrompt.section({ name, order, text })`를 쓴다(`text`가 함수면 조립 때마다 읽고, 빈 글이면 절이 빠진다. **띄워 확인**, 2026-11-29, `@cs/preset`의 `cs:presets` 절). "늘 싣는 스킬"은 없다.
- `playwright-core install`은 브라우저를 받으면서, 지금 있는 어떤 Playwright 설치도 쓰지 않는 판을 캐시(`~/.cache/ms-playwright`)에서 지운다. 경로로 지정해 쓰던 옛 판이 사라질 수 있다(2026-11-27에 `chromium-1243`이 그렇게 지워졌다). `playwright-core` 1.65.1이 찾는 것은 1255판(Chromium 159)이다.
- pnpm 10은 의존성의 설치 스크립트를 돌리지 않는다. dsh를 설치하면 `@deepseek-ai/dsh-subprocess-local`(`node-pty`의 `spawn-helper`에 실행 권한을 준다), `node-pty`, `koffi`, `protobufjs`, `@google/genai` 다섯 개가 무시됐다고 나온다. 그 상태로 웹은 뜨고(**띄워 확인**, 2026-11-26) 에이전트의 셸 도구 `bash`도 돈다(**띄워 확인**, 2026-11-28: 실제 모델과 조합 시험 `chat.test.ts`가 `echo`의 출력을 받는다. Linux x64에서 봤다). 무시된 나머지 스크립트가 걸리는 기능은 따로 보지 않았다. 필요해지면 `pnpm-workspace.yaml`의 `onlyBuiltDependencies`에 적어 돌리게 한다.
- "Get started" 창의 DOM 노드를 강제로 지우면 `sidebar.settings` 슬롯이 `removeChild` 오류로 죽는다. 반드시 버튼으로 닫는다.
- Preview Notice를 넘기면 프로필 `cordis.patch.yml`의 `ui-settings-general` 행에 `welcomeNoticeVersion`이 기록된다(관찰).
- 실행 때 출력되는 주소에는 로그인 토큰이 들어 있다. 로그나 문서에 붙이지 않는다.
- `--from-default-profile`은 있던 프로필을 덮어쓴다. 설정 화면에서 바꾼 값이 사라진다.
- 브라우저 절반을 고치고 빌드하지 않으면 옛 `lib/client.js`(브라우저 번들)가 나간다. `pnpm dsh:start`는 띄우기 전에 빌드하지만, 띄워 둔 동안 고친 것은 `pnpm build`를 다시 돌려야 나간다.
- **dsh를 띄워 둔 채 `lib/client.js`가 바뀌면 새로고침 없이 화면이 새 번들로 바뀐다**(**띄워 확인**, 2026-11-26. 파일을 바꾸고 1.5초 뒤에 이미 바뀌어 있었고 콘솔 오류는 없었다). 개발할 때는 dsh를 띄워 두고 `pnpm build`만 다시 돌리면 된다. 호스트 절반을 고친 것이 다시 실리는지는 보지 않았다.
- `verbatimModuleSyntax` 아래에서 `import { type X } from "…"`는 값 import로 남는다. 표 밖의 `@deepseek-ai/*`면 빌드가 거절한다. `import type { X } from "…"`로 쓴다.
- 임시 home으로 처음 띄우면 "Unable to create default workspace. Use Choose workspace to select a folder." 토스트가 뜬다(관찰, 2026-11-26. 콘솔 오류는 아니다. `HOME`까지 임시 폴더로 줘도 뜬다, 2026-11-27). dsh는 기본 작업공간을 `<문서 폴더>/deepseek-harness/default-workspace`에 두는데, 문서 폴더를 OS에 물어 얻고(Linux는 `xdg-user-dir DOCUMENTS`) 답이 없거나 홈 폴더와 같으면 던진다(**소스 확인**: `@deepseek-ai/dsh-api-workspace-controller`의 `default-directory`. 이 함수는 공개 진입점으로 나오지 않는다). 토스트의 원인은 이것으로 보인다(추정). 우리 새 프로젝트 폴더는 이 규칙을 쓰지 않는다(`docs/ARCHITECTURE.md` "프로젝트 계층"). 3-0부터는 셸이 그 초기화를 가려서 우리 번들로 띄우면 이 토스트가 뜨지 않는다(**띄워 확인**, 2026-11-28. "dsh 내부에 기대는 장치").
- 같은 dsh에서 페이지를 새로고침하면 "Get started" 창이 다시 뜬다(모델 키를 넣지 않은 home에서. **띄워 확인**, 2026-11-28). Preview Notice는 다시 뜨지 않는다. 새로고침 뒤의 화면을 보는 시험은 요소가 붙었는지(`state: "attached"`)만 보거나 창을 다시 닫는다. 모델이 잡힌 home에서는 "Get started" 창이 처음에도 새로고침 뒤에도 뜨지 않는다(조합 시험의 `openPage`에 `modelConfigured: true`를 준다).
- 끝난 턴의 추론과 도구 호출은 접힌 줄(`button[data-turn-process]`) 아래에 있고, 접힌 동안에는 DOM에 없다. 시험에서 세려면 그 줄을 먼저 펼친다(`data-open="true"`가 펼친 상태다).
- 모델에게 가는 요청의 마지막 `user` 메시지는 사용자의 글이 아닐 수 있다. dsh와 우리 프로젝트 계층이 사용자의 글 뒤에 메시지를 끼워 넣는다(프로젝트 상태, 작업 폴더와 파일 정책, 스킬 목록, 시각). 가짜 LLM의 대본은 마지막 메시지가 아니라 사용자의 글을 찾아서 갈래를 정한다(`chat.test.ts`의 `turnOf`).
- 키를 받지 않는 OpenAI 호환 서버를 붙일 때도 `Authorization` 헤더나 키를 줘야 한다("LLM 프로바이더 붙이기").
- 왼쪽 사이드바의 `sidebar.workspaces` 자리는 dsh의 사이드바 뷰포트가 스크롤한다. 그 안의 우리 요소에 `overflow`를 주면 줄 아래로 내려오는 메뉴가 잘린다(2026-11-28에 밟았다. Playwright는 스크롤해서 누르므로 클릭은 통과한다. 시험은 `document.elementFromPoint`로 가려지지 않았는지를 본다).
- `pointer-events: none`인 요소는 Playwright의 `click()`이 기다리다 시간 초과로 끝난다. 눌러도 아무 일이 없는지를 볼 때는 `page.mouse.click(x, y)`로 좌표를 누른다.
- 헤드리스 확인에서 `page.evaluate`에 넘기는 문자열은 식이다. `locator.evaluate`에 함수 모양의 문자열을 넘기면 요소를 받지 못한다. 선택자를 문자열 안에 넣어 `page.evaluate`로 부른다.
- 헤드리스 확인 환경에 한국어 글꼴이 없으면 스크린샷의 한국어가 네모로 나온다. DOM의 글자로 확인한다. 한국어 글의 폭도 실제와 다르므로, 넘침을 보는 시험은 한국어 이름표의 폭에 기대지 않는다(3-6의 탭 줄 시험은 긴 영어 이름으로 넘치게 한다).
- dsh의 `Tag`와 `Switch`는 `data-*` 속성을 DOM에 넘기지 않는다(**띄워 확인**, 2026-11-29). 시험의 손잡이는 감싸는 요소에 단다. `Select`의 메뉴는 `Modal` 안에서도 `role="menuitem"`으로 뜬다.
- 도구가 `presentationMeta`를 주지 않으면 결과 블록의 `meta`는 비어 있다. 결과 블록에는 `callTime`과 `time`은 있고 턴 번호는 없다(**띄워 확인**, 2026-11-29). 카드가 무엇을 찾아야 하면 도구가 메타로 id를 싣는다.
- 같은 체크아웃에서 조합 시험을 여러 개 따로 띄우면 서로를 깨뜨린다: 띄울 때마다 브라우저 번들을 다시 빌드해서, 돌고 있던 다른 dsh의 페이지가 번들을 못 받거나 다시 올라온다(3-6에서 여러 에이전트가 같이 돌리다 겪었다). 한 번에 하나만 돌린다.
- 프로필의 번들 링크는 절대 경로다. 저장소 폴더를 옮기거나 다른 워크트리에서 띄우려면 링크를 다시 건다("워크트리와 DSH_HOME").
- Playwright는 크기가 0인 요소를 "숨김"으로 본다. 표시용 빈 요소를 기다릴 때는 `state: 'attached'`를 쓴다.
- 토스트 같은 알림은 화면에 안 보이는 `aria-live` 사본이 따로 있다. 시험에서 보이는 요소만 골라야 한다.
- `$DSH_HOME/.credentials.yaml`은 프로필을 만들 때 자동으로 생기고 브라우저 세션용 비밀값이 들어 있다. 커밋하지 않는다.

- **프로젝트를 목록에서 빼는 동안에도 스트림 이벤트가 온다**(**띄워 확인**, 2026-11-29). 빼기는 150ms보다 오래 걸려서, 이벤트를 받고 조금 뒤에 상태를 다시 읽으면 이미 없는 프로젝트를 읽어 404가 나고 브라우저가 콘솔 오류(`Failed to load resource`)를 남긴다. 셸은 빼기 전에 표시(`ShellState.removing`)를 세워 그 프로젝트의 읽기를 멈춘다.
- **화면용 API의 연산 입력 `inputs[].ref`는 문자열이다**(**띄워 확인**, 2026-11-29). 객체를 보내면 400(`invalid_params`)이다. 가짜 서비스로 도는 단위 시험은 이것을 잡지 못하므로, 연산을 부르는 화면은 조합 시험으로 실제 호출을 한 번은 본다.
- **가운데는 좁고, 그 폭은 창 크기만으로 정해지지 않는다.** 채팅 패널이 펴져 있으면 1500px 창에서 가운데가 약 545px이었고, 2400px로 열었다가 1500px로 줄인 창에서는 400px이었다(우측 패널이 자기 폭을 지키고 가운데가 400px까지 줄어드는 것으로 보인다. **띄워 확인**, 2026-11-29. 규칙은 소스로 확인하지 않았다). 조합 시험의 기본 뷰포트(1400px)에서도 가운데는 500px 안팎이다. 세 칸을 다 쓰는 갤러리 시험은 넓은 창(`GALLERY_WIDE_VIEWPORT`)에서 돈다. 손잡이가 있는지만 보는 시험은 칸이 화면 밖으로 밀린 것을 잡지 못한다: 고정 폭의 칸을 가진 화면은 칸의 자리를 재는 시험을 따로 둔다(`tests/integration/gallery-narrow.test.ts`).
- **좁은 화면(`< 768px`)에서는 접힌 왼쪽 드로어도 DOM에 `role="dialog"`를 가진 채 숨어 있다**(**띄워 확인**, 2026-12-01). 조합 시험에서 모달 입력이나 대상을 찾을 때 `[role="dialog"] input`처럼 맨 역할만 잡으면 드로어 안 검색 입력과 겹치므로 `[data-cs-gallery-folder-name]`·`[data-shortcut-modal="settings"]`·`{ hasText: "Get started" }`처럼 구체적 손잡이로 잡는다.

## 띄워서 확인하는 법

**내렸다 다시 띄우는 시험**(4-2b, **띄워 확인**, 2026-11-30: `tests/integration/resume.test.ts`): dsh의 정상 종료(틀의 `stop`)는 실행 중인 연산을 중지하지 않고 ComfyUI 서버에 아무것도 보내지 않는다. 같은 home과 같은 프로젝트 폴더로 다시 띄우면 기록이 이어진다. `--patch`로 준 임시 파일(`patchFile`)은 시험이 끝날 때 지워지므로 띄울 때마다 새로 만든다.

**같은 home으로 다시 띄우기**(4-1에서 썼다, **띄워 확인**, 2026-11-30): `launchDsh({ home })`에 앞서 띄운 dsh의 `home`을 주면 그 home으로 다시 뜬다(저장소 도메인의 레코드와 자격 증명이 남아 있다). 그 home은 첫 실행 창을 닫은 것을 기억하므로 두 번째 `openPage`에는 `{ dismissFirstRun: false }`를 준다.

화면이 걸린 변경은 dsh를 실제로 띄워 확인한다. 1-2에서 그 절차를 조합 시험으로 만들었다(**띄워 확인**, 2026-11-27. 명세와 확인 결과는 `docs/archive/PLAN_1-2.md`).

```sh
pnpm exec playwright-core install chromium-headless-shell   # 장비마다 한 번. 또는 CHROME=<Chrome·Chromium 실행 파일>
pnpm test:integration                                       # 브라우저 번들을 빌드하고 dsh와 브라우저를 띄운다
pnpm exec vitest run --project integration tests/integration/shell.test.ts  # 파일 하나만
```

틀은 `tests/harness/`에, 조합 시험은 `tests/integration/`에 있다. 시험은 띄울 때마다 **새 임시 home**(`DSH_HOME`과 `HOME` 둘 다)을 만들고 끝나면 지운다. 개발용 home의 키와 설정을 건드리지 않고, 병렬로 돈다. dsh에는 허용 목록의 환경 변수만 넘어가므로 셸에 있는 모델 키가 시험에 섞이지 않는다.

| 틀 | 하는 일 |
| --- | --- |
| `launchDsh(options?)`(`dsh.ts`) | 임시 home에 프로필을 만들고 dsh를 빈 포트에 띄운다. 주소 줄을 기다려 `{ url, home, output(), exited, stop() }`를 준다. 행 하나라도 활성화에 실패했으면 거절한다. `patches`로 `--patch` 파일을 얹는다. `port`(고정 포트), `trustedHost`(`--trusted-host`), `publicUrl`(`--public-url`. 주면 `url`이 그 출처의 로그인 주소다), `home`(같은 home으로 다시 띄울 때)을 받는다 |
| `openPage(url, options?)`(`browser.ts`) | 헤드리스 Chromium으로 열고 첫 실행 창 둘을 버튼으로 닫는다(`modelConfigured: true`면 Preview Notice만). `{ page, issues, openTab(), close() }`를 준다. `issues`는 콘솔의 error·warning과 잡히지 않은 페이지 오류다. `openTab()`은 같은 브라우저 프로필로 탭을 하나 더 연다(쿠키와 저장된 상태가 남는다). `viewport`·`hasTouch`·`isMobile`로 모바일 기기(`390×844`, `@media (hover: none)`·`(pointer: coarse)`)를 흉내 낸다(**띄워 확인**, 2026-12-01). `mapHostsToLoopback`에 준 호스트 이름은 브라우저가 127.0.0.1로 푼다(프록시를 다른 호스트 이름으로 열 때) |
| `startFakeLlm(script)`(`llm.ts`) | OpenAI Chat Completions를 흉내 내는 가짜 LLM 서버를 띄운다. `{ baseURL, requests, patch, close() }`를 준다. `patch`를 `launchDsh({ patches })`에 주면 그 dsh의 기본 모델이 이 서버다(아래 "모델이 있어야 하는 시험") |
| `runHostScenario(scenario, options?)`(`host.ts`) | 시나리오 모듈을 dsh 프로세스 안에서 실행하고 돌려준 값을 받는다(아래 "호스트 쪽 서비스를 부르는 시험"). `input`, `patches`, `env`, `timeoutMs`를 받는다 |
| `startProxy(options)`(`proxy.ts`) | 의존성 없는 시험용 리버스 프록시를 127.0.0.1에 띄운다. 응답을 버퍼링하지 않고 WebSocket 업그레이드를 전달한다. 기본은 브라우저의 Host를 그대로 넘기고(`preserveHost: false`면 업스트림 주소로 바꾼다), `basicAuth`를 주면 Basic 인증을 건다. `{ port, seen, upgrades, close() }`를 준다 |
| `rawRequest(target, path, options?)`, `freePort()`(`http.ts`) | Host 헤더를 직접 정해 보내는 HTTP 요청(`fetch`는 Host를 못 바꾼다)과 빈 포트 하나 |
| `tokenOf(loginUrl)`(`dsh.ts`) | 로그인 주소의 토큰. 찍지 않는다. 비교는 해시로 한다 |
| `redactLoginUrls(text)`(`dsh.ts`) | 주소와 토큰을 가린다. 틀이 내보내는 글은 모두 이것을 거친다. 주소는 `DshInstance.url`로만 건넨다 |

브라우저로 화면을 보는 시험(`tests/integration/shell.test.ts`에서 추렸다):

```ts
const dsh = await launchDsh();
try {
  const session = await openPage(dsh.url);
  try {
    const { page } = session;
    await page.locator("[data-cs-home] [data-cs-home-empty]").waitFor({ timeout: 10_000 });
    await page.locator("[data-cs-new-project]").click();
    const editor = page.locator("[data-cs-chat]").locator('[contenteditable="true"]').first();
    await editor.click();
    await page.keyboard.type("hello shell");
    await expect.poll(() => editor.textContent()).toContain("hello shell");
    expect(session.issues).toEqual([]);          // 콘솔 오류·경고 0건
  } finally {
    await session.close();
  }
} finally {
  await dsh.stop();
}
```

우리 화면의 요소에는 시험이 잡을 `data-cs-*` 속성을 둔다(예: `data-cs-project="<id>"`, `data-cs-project-frame="<id>"`, `data-cs-chat`). 화면 문자열은 바뀌므로 문자열로 찾지 않는다.

### 호스트 쪽 서비스를 부르는 시험

화면용 API가 없어도 호스트 쪽 서비스를 실제 조합 안에서 부를 수 있다. 틀이 시험용 호스트 플러그인(프로브, `tests/harness/probe/index.ts`)을 `--patch`로 얹고, 프로브가 시험이 준 **시나리오 모듈**을 dsh 프로세스 안에서 실행해 결과를 파일로 돌려준다.

```ts
// tests/integration/scenarios/tool-names.ts — dsh 프로세스 안에서 돈다
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-tools";             // ctx.tools의 타입

export const inject = ["tools"];                           // 기다릴 서비스. 없어도 된다
export default function toolNames(ctx: Context, input: unknown) {
  return { names: ctx.tools.definitions().map((definition) => definition.name), input };
}

// tests/integration/host-scenario.test.ts — Vitest에서 돈다
const result = await runHostScenario<ToolNamesResult>(
  new URL("./scenarios/tool-names.ts", import.meta.url), { input: { text: "가나다" } });
expect(result.names).toContain("working_directory");
```

- 시나리오는 dsh의 Node가 바로 읽는다. 지울 수 있는 문법만 쓰고 상대 import에 `.ts`를 붙인다. Vitest의 `expect`는 쓸 수 없다. 값을 돌려주고 시험에서 단언하거나, 시나리오 안에서 던진다(던지면 `runHostScenario`가 그 이름·메시지·스택으로 거절한다).
- 입력과 결과는 JSON으로(파일로) 건너간다.
- 시나리오는 dsh가 주소 줄을 찍은 뒤(기동이 끝난 뒤)에 실행된다. 프로브의 `apply` 때는 다른 플러그인이 아직 실리는 중이다.
- `inject`에 적은 서비스가 없으면 dsh는 오류 없이 기다리기만 한다. 틀이 `timeoutMs`(기본 20초) 뒤에 거절하고, 메시지의 dsh 출력에 `cs-test-probe: waiting for services …`가 보인다.
- 시나리오가 워크스페이스 패키지를 값으로 import하면 dsh가 프로필을 거쳐 실은 것과 같은 모듈이다(둘 다 `packages/` 아래의 실제 경로로 풀린다. **띄워 확인**, 2026-11-27: 시나리오가 가져온 `ProjectError`로 서비스가 던진 오류에 `instanceof`가 맞는다). 그 패키지는 루트 `package.json`의 `devDependencies`에 `workspace:*`로 있어야 한다.
- `runHostScenario`의 `env`로 dsh에 환경 변수를 더 넘긴다(허용 목록 위에 얹는다).

### 모델이 있어야 하는 시험

채팅의 턴(메시지, 추론, 도구 호출)은 모델이 답해야 돈다. 조합 시험은 실제 모델 대신 **가짜 LLM 서버**(`tests/harness/llm.ts`)를 dsh에 붙인다. 키가 필요 없고, dsh가 모델에게 보낸 요청을 시험이 그대로 본다. 1-3에서 만들었다(**띄워 확인**, 2026-11-28. 명세는 `docs/archive/PLAN_1-3.md`).

```ts
// tests/integration/chat.test.ts에서 추렸다
const llm = await startFakeLlm((request) => {
  if (request.tools.length === 0) return { text: "Memo chat" };          // dsh의 세션 제목 요청
  return request.messages.at(-1)?.role === "tool"
    ? { text: "memo saved" }                                             // 도구 결과를 받은 뒤의 답
    : { reasoning: "The user wants a memo.",
        toolCalls: [{ name: "cs_probe_memo_add", arguments: { text: "alpha", reason: "asked" } }] };
});
const dsh = await launchDsh({ patches: [llm.patch] });
const session = await openPage(dsh.url, { modelConfigured: true });
// … 입력창에 쓰고 Enter → 화면의 답을 기다린다 → llm.requests로 dsh가 보낸 것을 단언한다
```

- **대본 함수**가 요청마다 답(`reasoning`, `text`, `toolCalls`, `delayMs`, `chunkDelayMs`)을 정한다. 서버는 그것을 실제 서버와 같은 순서의 SSE 조각으로 흘린다(추론은 `reasoning_content`).
- `llm.requests`는 온 요청의 목록이다: 도구 이름들(`tools`), 펴 놓은 메시지(`messages`의 `role`·`text`·`toolCalls`·`toolCallId`), 원래 본문(`body`), 상태(`state`: `open`·`done`·`aborted`·`failed`). dsh가 요청을 끊으면 `aborted`가 된다(중지 시험이 이것을 본다).
- `llm.patch`는 `llm-pi-ai` 행에 프로바이더 `cs-test-llm`을, `agent-default-model` 행에 그 모델을 적은 패치다. 가짜 서버는 인증을 보지 않으므로 키 대신 자리 채우기용 `Authorization` 헤더(`Bearer cs-test`. 비밀이 아니다)를 준다.
- dsh는 사용자의 글 뒤에 메시지를 끼워 넣고, 첫 메시지 뒤에 제목 요청을 따로 보낸다. 대본은 도구가 없는 요청(제목)과 마지막 메시지가 `tool`인 요청(도구 결과)을 먼저 가르고, 나머지는 사용자의 글에 넣어 둔 표시로 가른다.
- dsh의 채팅 DOM에서 시험이 잡는 것(전송·중지 버튼, 접힌 턴, 추론, 도구 호출)은 공개 계약이 아니다. `tests/integration/chat-rig.ts`의 `DSH_CHAT` 한 곳에 모았다(채팅을 도는 시험들이 같이 쓰는 도우미도 거기 있다). 버전을 올리거나 언어 팩을 바꾸면(버튼은 영어 `aria-label`로 가른다) 다시 본다.
- 가짜 서버는 모델의 판단을 흉내 내지 않는다. 도구 설명을 읽고 모델이 맞는 도구를 고르는지 같은 것은 실제 모델로 본다("LLM 프로바이더 붙이기"의 구성으로 띄운다).

알아 둘 것:

- 시험 하나가 dsh를 한 번 띄운다. 띄우고 내리는 데 약 2초, 브라우저까지 열면 약 3.5초다(2026-11-27).
- 끝나면 dsh와 브라우저 프로세스, 임시 폴더(`cs-dsh-test-*`)가 남지 않아야 한다. 틀이 `stop()`과 `close()`에서 정리하므로 시험은 `try`/`finally`로 둘을 반드시 부른다.
- 시험이 시간 초과로 끊기면 Vitest가 워커를 신호로 죽여서 `finally`가 돌지 않는다. 그때는 `tests/harness/global-setup.ts`의 전역 정리가 남은 dsh를 죽이고 그 실행의 임시 폴더를 지운다. Vitest 자체를 Ctrl+C나 SIGTERM으로 끊어도 같다(**띄워 확인**, 2026-11-27). 브라우저는 워커가 죽을 때 같이 닫혔다(브라우저까지 연 채 시간 초과가 난 경우를 봤다).
- 조합 시험 전체는 파일 11개, 시험 25개, 약 28초다(2026-11-28. 파일끼리는 병렬로 돈다. 가장 긴 것은 가짜 LLM으로 턴을 도는 `chat.test.ts`다).
- 시험은 키 없이 돈다. 메시지와 도구 호출은 가짜 LLM으로 본다(위 "모델이 있어야 하는 시험").
- 살아 있는 슬롯 트리는 dsh의 `cordis_inspect what:"client"`로 물어볼 수 있다고 업스트림 문서에 있다(미확인).

## 버전 올리기

1. 업스트림 `docs/upgrade-guide/v<버전>/`을 읽는다. 플러그인 작성자에게 깨지는 변경이 있는 버전에만 있다(0.2.2-rc.5의 안내는 그 태그에 없다). 지금 버전과 올릴 버전 사이의 것을 전부 본다.
2. `@deepseek-ai/dsh`와 `@deepseek-ai/dsh-*`를 전부 같은 버전으로 올리고, `@deepseek-ai/cordis`·`@deepseek-ai/schemastery`는 그 버전이 끌고 오는 것으로 맞춘다. 번들의 `engines.dsh` 범위를 고친다.
3. 타입 검사와 단위 테스트를 돌린다.
4. "dsh 내부에 기대는 장치"의 항목을 하나씩 다시 확인한다. 클래스 접미사 선택자가 여전히 맞는지가 첫째다. 탭 제목과 아이콘 장치는 `document.title`을 쓰는 곳이 여전히 ui-layout의 `DocumentTitle` 하나인지, 실행 중에 아이콘 링크를 건드리는 코드가 새로 생기지 않았는지, `index.html`의 아이콘이 여전히 `link[rel~="icon"]`인지를 본다(`chrome.ts` 머리 주석의 "Re-check").
5. "에이전트 프리셋"을 다시 확인한다. 기본 제공 프리셋의 구성과 레지스트리의 설정이 바뀌었는지 본다.
6. 띄워서 셸과 채팅을 확인한다.
7. 이 문서의 버전 표기와 확인 날짜를 고친다.

2026-11-24에 본 업스트림 HEAD(0.2.3-alpha.2)도 React `^18.2.0`이었고 React 19로 옮긴다는 언급은 없었다.

## 업스트림에서 읽을 문서

모두 태그 `dsh-v0.2.2-rc.5` 기준 경로다.

| 문서                                                                         | 내용                                                         |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `docs/architecture.md`, `docs/glossary.md`                                   | 전체 구조, 용어, "새 동작은 어디에 붙이나"                   |
| `docs/cordis-tutorial/`, `docs/cordis-primer.md`, `docs/cordis-api/`         | Cordis 플러그인·서비스·이벤트                                |
| `docs/user/develop/`                                                         | 플러그인 작성자용 안내(설정, 도구, 배포, 이벤트, 서비스)     |
| `docs/subsystems/slots.md`                                                   | 슬롯의 선언·종류·props·주입. 화면 작업 전에 반드시 읽는다    |
| `docs/subsystems/web-client.md`, `docs/subsystems/client-modules.md`         | 웹 클라이언트 계층, 브라우저 모듈 로더                       |
| `packages/client/AGENTS.md`                                                  | 브라우저 코드 규칙, 새 플러그인 패키지 점검표                |
| `packages/client/modules/README.md`                                          | `dsh.client` 선언, 공유 모듈, 빌드 요건, 패키지 이미지       |
| `packages/client/ui-primitives/README.md`                                    | 기본 부품 목록                                               |
| `docs/subsystems/sidebar-right.md`, `docs/subsystems/conversation.md`        | 우측 패널, 대화 화면의 슬롯 계층                             |
| `docs/web-styling.md`, `docs/ui-radius.md`                                   | 스타일 규칙, 모서리 반경                                     |
| `docs/subsystems/credentials.md`, `docs/subsystems/storage.md`, `docs/subsystems/settings.md` | 비밀값, 저장, 설정                          |
| `docs/subsystems/tools.md`, `docs/subsystems/skills.md`, `docs/tool-catalog.md` | 도구, 스킬, 기본 제공 도구 목록                           |
| `packages/preset/agent-preset/README.md`, `packages/preset/agent-preset-registry/README.md` | 에이전트 프리셋                               |
| `docs/testing.md`                                                            | 업스트림의 시험 방침(실제 조합 시험을 요구한다)              |
| `docs/upgrade-guide/`                                                        | 깨지는 변경이 있는 버전의 안내                               |

## 확인하지 못한 것

- **채팅에서 남은 것.** 메시지·추론·도구 호출·중지·탭을 닫아도 도는 턴은 1-3에서 확인했다("실제 모델로 확인한 것"). 남은 것: 채팅 안의 카드 슬롯에 우리 React 컴포넌트를 그리는 것(3-4), 승인을 묻는 도구, 첨부와 이미지 입력, 긴 대화의 압축, 재생성·편집·분기, DeepSeek 프로바이더에서의 동작(추론 표시, 웹 검색), 설정 화면의 폼으로 프로바이더를 추가하는 것.
- **홈에서 우측 패널을 다시 펼치는 길.** 홈으로 가면 패널을 접을 뿐이고 패널은 dsh의 것이다. dsh의 펼침 버튼이 홈에서도 남아 있으면 사용자가 눌러 직전 세션의 채팅을 볼 수 있다(리뷰가 소스로 짚었다. 띄워 보지 않았다, **미확인**). 막으려면 dsh 내부에 기대는 장치가 하나 더 든다. 사용자가 고른 "최소"의 밖이라 하지 않았다.
- **3-6의 화면에서 보지 못한 것.** 응답 대기의 점(승인·질문이 실제로 떠 있을 때), 제안 수 배지와 캐릭터의 대기 중인 제안 표시를 브라우저에서, 스토리지의 실패 경로(연결 확인 실패, 실패한 복제), 문서 본문 읽기의 실패와 다시 시도, 실제 한국어 글꼴에서의 폭과 어두운 테마, 실제 모델이 프리셋 도구를 부를 때의 카드.
- **셸(3-0)에서 보지 못한 것.** 브라우저 탭 둘이 같은 프로젝트를 볼 때(대화가 있는 세션이 여럿일 때의 목록과 전환은 1-3에서 확인했다), 플러그인이 내려갈 때 앞의 두 장치가 되돌아가는지(셋째 장치는 띄워 봤다, 2026-11-30. "dsh 내부에 기대는 장치"), 브랜드에 키보드로 닿아 Enter를 누르는 경우(CSS로는 막지 못한다), 접힌 사이드바의 모양.
- **슬롯 등록의 `store` 칸.** `inject`(값, 콜백)와 `hooks`, TSX와 JSX 자동 런타임, dsh 타입으로 하는 타입 검사, 공유 모듈 열한 개만 external로 둔 빌드, Astryx가 전혀 없는 브라우저 번들은 1-1에서 확인했다(2026-11-26).
- 서드파티 패키지가 같이 실린 브라우저 번들, 공유 모듈의 하위 경로(`zod/v4` 등), 플러그인이 내려갈 때 로더가 우리 `<style>`을 지우는 것, 호스트 절반을 고쳤을 때 다시 실리는지.
- **에이전트 프리셋에서 남은 것**(1-4): 실제 모델로 우리 프리셋을 쓰는 것(가짜 LLM으로만 봤다), 빈 채팅을 되돌리는 구독을 브랜드의 Enter 말고 다른 진입점(`session.new` 단축키, 설정의 "Set as new task default", Automation tasks의 "New")에서 띄워 보는 것(같은 경로라는 것은 소스로 봤다), 되돌리는 요청과 사용자의 첫 글이 겹칠 때(단위 시험으로만 봤다. 그때 dsh가 빈 세션을 하나 더 만든다), dsh의 Automation tasks 화면에서 만든 예약의 새 세션이 도는 프리셋, 사용자가 Agent Teams를 켠 세션에서 `team_task_*` 도구가 우리 에이전트에게 가는지, 끈 프리셋을 가리키는 `selectedDefault`가 남았을 때 새 세션이 실패하는지, 읽기 전용 샌드박스에서 `bash`의 쓰기가 막히는지.
- DreamVerse의 서버 쪽 코드 가운데 프로젝트 계층과 화면용 API 밖의 것을 0.2.2-rc.5에서 실행하는 것(프로젝트 계층은 2-0, `@dv/api`는 2-2에서 옮겨 돌렸다. 에셋은 2-3).
- dsh가 도는 중에 우리 서비스가 다시 실리거나 dsh를 다시 띄울 때 브라우저가 이벤트 스트림을 다시 잇는지.
- **접속에서 남은 것**(1-5): 실제 인증서를 쓰는 nginx·Caddy, 그 둘의 Basic 인증과 forward auth, 경로 접두사 아래에 올리는 것, 큰 본문(수십 MB의 첨부)을 프록시로 보내는 것, 오래 조용하던 WebSocket의 시간 초과와 다시 잇기, `printUrl: false`, 서명 비밀을 지워 쿠키를 한꺼번에 무효로 만드는 것, 평문 HTTP(보안 컨텍스트가 아닌 출처)에서 클립보드처럼 보안 컨텍스트가 필요한 브라우저 기능.
- 프로젝트 계층이 에이전트의 실제 턴에서 하는 일 가운데 남은 것: 실행 취소·다시 실행·stale을 에이전트가 도구로 다루는 턴, 연산이 오래 걸릴 때의 `cs_proj_wait`, 턴을 중지했을 때 돌던 연산의 기록(`stopped`). 도구 목록·상태와 갱신 메시지·턴 번호는 1-3에서 확인했다.
- 가운데에 입력창을 끼운 첫 화면, `@` 메뉴에 우리 항목 추가.
- 설정 화면에서 남은 것(3-5): 절의 아이콘(`settings.section.icon`), General 절의 행(`settings.general.item`), 좁은 창에서의 전체 절·모델 로그인 절 탐색 및 폼 스크롤("ComfyUI 서버" 절의 열기와 가로 넘침 없음은 `3-8`에서 `390×844`로 **띄워 확인**, 2026-12-01), 플러그인 설정(행의 `config`)을 우리 화면에서 쓰는 길과 그때 플러그인이 다시 실리는지.
- 첫 실행 창을 설정으로 끄는 것.
- **dsh의 기능에서 남은 것**(1-4): DeepSeek 계정이 있을 때의 `web-search-deepseek`와 `web_search`, MCP 서버를 설정 화면(Plugins 페이지의 설정 편집)에서 더할 수 있는지, `list_agents`·`send_message`·`wait_agent`를 실제로 부르는 것, 실제 오디오·영상 파일의 첨부(크기와 형식의 한도), `uiSession.sessionStatus`를 우리 플러그인에서 읽는 것, 메시지 재생성·편집이 단축키로도 없는지.
- Chrome 이외의 브라우저.
