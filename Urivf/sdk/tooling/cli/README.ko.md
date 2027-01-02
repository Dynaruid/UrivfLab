# Urivf CLI

[English](README.md) | **한국어**

## 앱 생성과 공급

Rust 1.97 이상이 필요합니다. 고정된 CanvasKit과 Rust Wasm 도구를 준비한 뒤 Urivf 저장소에서 실행합니다.

```powershell
npm install
npm run build:sdk
npm run pack:sdk "--" C:/dev/urivf-packages
node Urivf/sdk/tooling/cli/src/main.mjs create C:/dev/MyApp --name MyApp --platforms web,android,windows --packages C:/dev/urivf-packages
Set-Location C:/dev/MyApp
npm install --workspaces=false
npx.cmd --no-install urivf prepare --app . --target web
npm run typecheck
npx.cmd --no-install urivf dev --app . --target web
```

`urivf create MyApp --platforms web,android,windows`로 필요한 플랫폼을 고릅니다. 옵션을 생략하면 여섯 플랫폼, 기존 `--target windows` 형식은 네이티브 다섯 플랫폼을 선택합니다. Windows 전용 앱에는 `--platforms windows`를 사용합니다.

```sh
npx --no-install urivf platform migrate --app . --dry-run
npx --no-install urivf platform migrate --app .
npx --no-install urivf platform add ios --app . --packages /path/to/sdk-packages
```

미리보기에서 이전할 파일과 충돌을 확인한 뒤 이관합니다. 패키지를 추가한 경우 `npm install --workspaces=false`와 `urivf prepare --target <os>`를 실행합니다. 모든 네이티브 타깃은 `backend/locks/native/Cargo.lock`을 공유합니다. 사용자 Rust 크레이트의 위치는 `urivf.backend.manifest`에 `./shared/Cargo.toml`처럼 지정합니다.

SDK 설치와 최초 준비를 마치면 Android Studio에서 `android/`, Xcode에서 `ios/App.xcodeproj`를 엽니다. 두 IDE 모두 설치된 CLI를 호출해 호스트를 컴파일합니다. 브라우저 시작 페이지는 `web/index.html`에서 편집하고 네이티브 WebView 페이지는 `targets.native.html`에 앱 상대 경로로 지정합니다.

iPhone에서는 `urivf prepare --app . --target ios --architecture arm64`를 실행한 뒤 Xcode에서 `App` scheme과 연결된 기기를 선택합니다. 기본 프로젝트의 최소 배포 버전은 iOS 15입니다. Xcode는 빌드 전에 `ios/Info.plist`와 `ios/App.entitlements`에 선언된 값과 앱의 기기 기능을 병합합니다. NFC를 사용하는 앱은 해당 앱 ID의 NFC Tag Reading 프로필이 필요합니다. macOS 로컬 빌드에서는 `macos/App.entitlements`를 제공하면 서명 ID를 지정하지 않아도 ad hoc 서명에 해당 권한이 포함됩니다.

SDK를 갱신할 때는 앱 루트에서 `urivf supply --app . --packages C:/dev/urivf-packages`와 `npm install --workspaces=false`를 순서대로 실행합니다. 앱의 npm 잠금 파일과 `prepare`가 만드는 `backend/locks/{web,native}/Cargo.lock`을 버전 관리합니다. Cargo 의존성을 변경하면 영향을 받는 타깃마다 `prepare --update-lock`을 실행합니다. 빌드는 타깃의 잠금 파일을 복원해 Cargo에 `--locked`를 전달합니다.

플랫폼 SDK의 npm 패키지는 `@urivf/platform-core`, `@urivf/platform-web`, `@urivf/platform-tauri`입니다. 새 CLI로 `supply`를 실행하면 앱이 선언한 타깃에 맞춰 이전 패키지를 교체합니다. 자체 Rust 명령이 있는 앱이나 기능 패키지는 `Cargo.toml`의 `urivf-backend-core` 의존성과 해당 경로를 `urivf-platform-core`로, Rust의 `urivf_backend_core` import를 `urivf_platform_core`로 갱신한 뒤 타깃 잠금 파일을 갱신합니다. Tauri 명령이나 권한을 직접 선언했다면 플러그인 ID로 `urivf-platform`을 사용합니다.

## Urivf 기능 패키지

빌드·실행 명령은 `--target web|windows|linux|macos|android|ios`로 산출물을 선택합니다. 앱은 `urivf.targets.web`과 `urivf.targets.native`에서 브라우저와 네이티브 호스트를 설정합니다. 기존 앱을 옮길 때는 `urivf.targets.tauri`를 `native`로 바꾸고 `backend/locks/tauri/Cargo.lock`을 `backend/locks/native/Cargo.lock`으로 이동합니다. 설치된 앱의 식별자는 그대로 사용합니다.

`urivf create-package ./greetings --name @demo/greetings`는 Rust 함수(`urivf/src/urivf_commands.rs`)와 생성한 클라이언트를 공개하는 TypeScript 진입점(`src/index.ts`)을 만듭니다. 시그니처를 바꾸면 패키지에서 `urivf bindings ./urivf`를 실행합니다. `--name`을 생략하면 디렉터리 이름을 npm 이름으로 사용합니다. [바인딩 작성과 호출](../../README.ko.md#rust-명령-바인딩)

앱에서 `pub fn example(input: i64) -> Result<i64, BackendError>`를 선언하면 생성 클라이언트로 `await commands.example(10)`을 호출합니다. SDK 기여자는 platform-core에 내장 명령을 등록한 뒤 `npm run generate:backend-bindings`를 실행합니다. 예를 들어 네이티브 SDK 백엔드는 `tauriBuiltins((name, args) => request(() => invoke(name, args))).clipboard_policy(input)`으로 정책을 조회합니다. 생성 클라이언트는 플러그인 진입점을 호출하고 해당 창의 capability를 적용받습니다. [SDK 내장 명령 예제](../../README.ko.md#sdk-내장-명령)

앱의 `urivf.packages`에 설치한 패키지 이름을 지정합니다. Material과 Cupertino 같은 TypeScript 라이브러리는 `package.json`에 `"urivf": { "schema": "urivf.package/v1" }`를 선언하고, 표준 npm `exports`로 JavaScript 모듈과 타입을 공개합니다. Web과 네이티브에서 동일한 경로(예: `@urivf/material/widgets`)로 import하면 Vite가 각 프런트엔드에 번들합니다. 같은 패키지에 공통 Rust 구현도 선언할 수 있습니다.

```json
{
  "urivf": {
    "schema": "urivf.package/v1",
    "shared": {
      "adapter": "./adapter.js",
      "crate": { "manifest": "./urivf/Cargo.toml", "kind": "registry" }
    }
  }
}
```

CLI는 같은 크레이트의 `register(&mut Registry)`를 Web에서는 앱의 `backend_bg.wasm`에, 네이티브에서는 호스트 바이너리에 연결합니다. 앱 자체의 Rust 크레이트가 없어도 기능 패키지를 빌드합니다. `adapter`는 `AppPlugin`을 기본 내보내기로 제공하는 ES 모듈이며, 두 환경 모두 `host.invokeBackend(command, input)`로 같은 Rust 명령을 호출합니다.

특정 타깃에서 다른 구현이 필요하면 `urivf.targets.web` 또는 `urivf.targets.native`에 해당 `adapter`나 `crate`를 선언해 공통 설정을 덮어씁니다. 네이티브 전용 전경 렌더러처럼 호스트가 직접 호출하는 크레이트는 `targets.native.crate.kind`에 `library`를 지정합니다. 선언한 파일은 npm 패키지에 포함해야 하며, 네이티브 창별 권한은 앱 설정이 결정합니다.

[카운터 예제 패키지](../../../../packages/example-counter/package.json) · [네이티브 플랫폼 뷰 전경](../../../../packages/skia-foreground/package.json)

## 앱 개발

웹과 Tauri 개발 모드에서 지원되는 TypeScript 위젯의 `build()` 본문을 바꾸면 열린 화면이 기존 `State`와 컨트롤러를 사용해 다시 빌드됩니다. CSS는 Vite HMR로 갱신합니다. 엔트리, 필드, 생성자, 앱 자산 또는 지원 범위를 벗어난 메서드 문법이 바뀌면 앱의 리소스를 정리한 뒤 문서를 재시작합니다. 문법이나 자산 검증에 실패하면 오류 오버레이를 표시하고 마지막 정상 화면을 유지합니다.

Rust 변경은 웹에서 검증된 Wasm을 게시하고, Tauri에서 호스트를 다시 빌드해 WebView의 백엔드 응답을 확인합니다. 빌드 오류가 발생하면 같은 개발 세션에서 코드를 고쳐 다시 저장합니다. `urivf.dev.connected`는 실제 HMR 소켓을 기록합니다. `/__urivf/status`에서 소켓 연결과 백엔드 준비 상태를 확인할 수 있습니다.

`[urivf:build]` 출력에서 단계별 시간과 재사용 사유를 확인할 수 있습니다. 기본 Vite 설정은 입력이 같으면 검증한 릴리스를 재사용합니다. 사용자 플러그인이 있는 설정은 Vite를 실행합니다.

### 휴대폰의 브라우저에서 열기

```sh
npx --no-install urivf dev --app . --target web --host 192.168.0.5 --https
```

`--host`에 컴퓨터의 네트워크 주소를 지정하고, 같은 네트워크의 휴대폰에서 `https://192.168.0.5:8081/`을 엽니다. 인증서는 CLI가 만들어 스스로 서명한 것이라 브라우저가 처음에 경고를 표시합니다. 자신의 컴퓨터 주소인지 확인하고 계속 진행합니다. 인증서는 `.urivf/dev-https.pem`에 90일 동안 두고 다시 사용하며, `--host`의 주소가 인증서에 없으면 새로 만듭니다.

`--https`를 빼면 iPhone에서 앱이 심하게 느려집니다. iOS 27의 Safari는 `http://`로 연 다른 컴퓨터의 페이지를 JIT 컴파일 없이 실행합니다. iPhone 12(iOS 27.2.1)에서 같은 계산이 `http://`에서는 160ms, `https://`에서는 9ms 걸렸습니다. 휴대폰에서 속도를 판단할 때는 HTTPS로 엽니다. 출처 간 격리처럼 보안 컨텍스트가 필요한 기능도 HTTPS에서만 동작합니다.

### 셰이더 효과

`assets/shaders`에 WGSL을 두고 효과마다 `<이름>.effect.json`을 하나씩 작성합니다.

```json
{
  "schema": 2,
  "source": "ripple.wgsl",
  "common": ["common/color.wgsl"],
  "assetId": "Ripple",
  "entryPoint": "ripple",
  "requiredBackends": ["webgl2-fragment", "webgpu-fragment"]
}
```

`prepare`, `dev`, `build`, `urivf types`가 이 정의로 `src/effects/<이름>.effect.ts`를 만듭니다. 이름의 밑줄은 하이픈으로 바뀝니다. 네이티브 `pack`과 `run`은 이미 빌드한 프런트엔드를 사용합니다. 만들어진 모듈은 `EffectAsset`으로 가져옵니다.

```ts
import ripple from './effects/ripple.effect.ts';
```

`source`와 `common`은 정의 파일 기준 상대 경로이며 `assets/shaders` 안에 있어야 합니다. 공통 파일은 원본 뒤에 이어 붙입니다. 여러 정의가 원본 하나를 함께 쓸 수 있습니다. 입력이 바뀐 효과만 컴파일합니다. 하나라도 실패하면 파일과 줄 번호를 출력하고 빌드를 멈추며, 기존 모듈은 모두 그대로 둡니다. `dev`는 파일을 고칠 때까지 화면에 오류를 표시합니다.

정의를 지우면 해당 모듈도 지웁니다. CLI는 자신이 만든 머리말로 시작하는 파일만 교체합니다. 앱 템플릿처럼 `src/effects/*.effect.ts`는 Git에서 제외합니다. `npm run typecheck`는 `urivf types --app .`를 먼저 실행하므로 새로 받은 저장소에서도 미리 빌드할 필요가 없습니다. 컴파일러는 CLI에 들어 있으며 Rust가 필요 없습니다.

## 웹 배포

```powershell
npx.cmd --no-install urivf build --app . --target web
npx.cmd --no-install urivf run --app . --target web --base /demo/
```

`run`에 `--port 0`을 넘기면 미리보기 서버가 빈 포트를 배정받습니다.

`.urivf/web/` 전체를 배포합니다. 서버의 Wasm MIME은 `application/wasm`을 사용합니다. 앱 경로의 HTML fallback에는 배포 디렉터리를 base로 지정하고, 빠진 자산은 404로 응답합니다. `targets.web.pwa`가 있으면 설치 manifest와 서비스 워커가 포함됩니다. 서비스 워커는 앱 백엔드 Wasm까지 검증한 뒤 캐시에 저장합니다. `sw.js`와 이름이 고정된 자산은 캐시 재검증을 사용합니다.

릴리스 빌드는 압축해서 10% 넘게 작아지는 JS, Wasm, 폰트, 텍스트 파일 옆에 같은 이름의 `.gz` 파일을 만듭니다. 서버는 `Accept-Encoding`에 gzip이 있는 요청에 `.gz` 파일을 `Content-Encoding: gzip`과 `Vary: Accept-Encoding`으로 보냅니다. MIME 타입은 원본 파일의 것을 씁니다. nginx에서는 `gzip_static on`이 이 일을 하며, [nginx.conf](../../../../helpers/deploy-helper/tunnel/nginx.conf)에 전체 예가 있습니다. 서비스 워커는 압축을 푼 바이트로 해시를 검사합니다. `urivf run`도 같은 방식으로 보냅니다.

`chunks/`의 파일은 이름에 내용의 해시가 있으므로 `Cache-Control: public, max-age=31536000, immutable`로 보냅니다. 404 같은 오류 응답에는 이 헤더를 붙이지 않습니다. `runtime/`, `assets/`, `index.html`, `build.json`, `sw.js`는 이름이 고정이므로 `no-cache`로 보냅니다.

서비스 워커는 설치할 때 첫 번째 렌더 프로필에 필요한 파일을 저장합니다. 빌드에 다른 렌더러도 들어 있으면 그 런타임은 처음 사용할 때 저장합니다. 온라인에서 한 번도 열지 않은 렌더러의 프로필은 오프라인에서 열 수 없습니다.

### 모바일 브라우저의 툴바 뒤까지 뷰 확장

앱의 `package.json`에 아래 설정을 넣으면 목록을 밀 때 모바일 브라우저의 툴바가 접히고, 상태 막대와 툴바 뒤로 앱 화면이 이어집니다. 기본값은 `false`이며 네이티브 빌드에는 영향이 없습니다.

```json
{ "urivf": { "targets": { "web": { "expandableView": true } } } }
```

| 브라우저 | 툴바 | 상태 막대와 툴바 뒤 |
| --- | --- | --- |
| iOS Safari 26.4 이상 | 목록을 따라 접히고 펼쳐짐 | 앱 화면 |
| 그보다 낮은 iOS Safari, Android Chrome | 같음 | 페이지 배경색 한 가지 |
| 데스크톱 브라우저, 홈 화면에 추가한 앱 | 설정을 켜기 전과 같음 | 설정을 켜기 전과 같음 |

iOS 27.2에서 확인했습니다. 26.4보다 낮은 iOS와 Android의 실제 기기에서는 아직 확인하지 않았습니다.

**앱에서 맞출 것**

- 바에 가리는 높이는 `MediaQuery.padding`에 들어 있습니다. `padding`을 지정하지 않은 `ListView`는 이 값을 스스로 쓰고, `SingleBoxScrollView`에는 `padding`으로 넘깁니다. 목록을 `SafeArea`로 감싸면 바 뒤가 빈 배경이 됩니다.
- `body`의 배경을 앱의 배경색에 맞춥니다. 첫 화면을 그리기 전과, 바 뒤에 앱 화면을 보여 주지 않는 브라우저에서 이 색이 보입니다.
- 상태 막대를 탭하면 앞에 있는 라우트의 `PrimaryScrollController`가 맨 위로 갑니다. 탭 여러 개를 함께 유지하는 앱은 탭마다 `PrimaryScrollController`를 둡니다.

**동작과 제약**

- 툴바는 페이지의 세로 목록을 밀 때만 움직입니다. 피커, 시트, 다이얼로그, 메뉴와 화면보다 짧은 목록은 툴바를 그대로 둡니다.
- 한 번의 드래그 안에서 방향을 뒤집으면 툴바가 바뀌지 않습니다. 툴바가 접혀 있을 때 상태 막대를 처음 탭하면 툴바만 펼쳐지고, 한 번 더 탭하면 맨 위로 갑니다.
- 브라우저의 당겨서 새로고침과 스크롤바는 꺼집니다. 필요하면 `CupertinoSliverRefreshControl`과 `CupertinoScrollbar`를 씁니다.
- 앱이 문서 전체를 쓸 때만 동작합니다. 다른 페이지에 끼워 넣은 뷰에서는 쓸 수 없습니다.
- 뷰가 보이는 영역보다 240px 높아지므로 그리는 데 쓰는 메모리가 늘어납니다.

### 웹 렌더링과 출처 간 격리

웹의 기본 렌더링 모드는 `auto`이고, 모든 렌더 프로필에서 메인 스레드에 그립니다(`direct`). `ganesh-webgl2`는 전용 워커에서도 그릴 수 있습니다(`worker-shared`). 워커를 쓰려면 URL에 `?renderMode=worker-shared`를 붙이거나 SDK의 `ApplicationSurface` 옵션에 `renderMode`를 지정합니다. 문서와 워커가 격리되어 있고 워커의 WebGL2 검사와 공유 메모리 왕복 검사가 통과해야 워커에서 그립니다. 그렇지 않으면 이유를 기록하고 메인 스레드에서 그리며, 격리되지 않은 문서에서는 워커를 시작하지 않습니다. 워커에서는 한 페이지에서 한 번에 한 화면만 그리고, 메모리가 4GB보다 적다고 알리는 기기에서는 메인 스레드에서 그립니다.

렌더 프로필은 렌더러와 GPU API를 고릅니다. 앱의 `package.json`에서 `urivf.renderProfiles`에 `ganesh-webgl2`, `palettev-webgpu`, `palettev-webgl2`, `graphite-webgpu` 중 빌드에 넣을 프로필을 나열합니다. 첫 항목이 앱의 기본값이고, 생략하면 `ganesh-webgl2`만 들어갑니다. palettev 프로필을 넣은 빌드만 [palettev 런타임](../../../engine/palettev-web/README.ko.md)을 `runtime/palettev/`에, `graphite-webgpu`를 넣은 빌드만 [Graphite 런타임](../../../engine/graphite-web/README.ko.md)을 `runtime/graphite/`에 담습니다. URL의 `?profile=palettev-webgpu`나 SDK 옵션 `profile`은 빌드에 있는 프로필 중 하나를 고르며, 빌드에 없는 프로필은 오류입니다. palettev와 Graphite 프로필은 메인 스레드에서 그리므로 `renderMode`는 `direct`나 `auto`만 받습니다. GPU 표면을 열지 못하면 요청한 프로필, 실패 단계, 원인, 빌드에 있는 다른 프로필을 알리고 다른 렌더러로 자동 전환하지 않습니다. URL의 profile과 SDK의 명시적 선택을 제거하고 새로 열면 앱 기본값으로 돌아갑니다. Ganesh만 배포하려면 공급 목록을 삭제하고 다시 빌드합니다. Tauri 앱에서는 `urivf build|pack --target <os> --profile palettev-webgpu`가 패키지의 모든 창을 `index.html?profile=palettev-webgpu`로 열고 패키지의 `package.json`에 프로필을 기록합니다. `urivf run`에는 같은 `--profile`을 지정하고, 프로필 없이 빌드한 패키지에는 지정하지 않습니다.

앱은 선언한 프로필의 렌더러 패키지만 설치합니다. Ganesh는 `@urivf/skia-web`(CanvasKit 포함), palettev는 `@urivf/palettev-web`, Graphite는 `@urivf/graphite-web`입니다. `urivf supply`가 프로필에 맞춰 넣고 뺍니다. `urivf create`로 만든 앱은 `ganesh-webgl2`와 `graphite-webgpu`를 선언하며, `urivf create --render-profiles palettev-webgpu,palettev-webgl2`나 `--render-profiles graphite-webgpu`로 처음부터 Ganesh 없는 앱을 만들 수 있습니다. Ganesh 프로필이 없는 빌드에는 `canvaskit.js`, `canvaskit.wasm`, `runtime/native-manifest.json`, Ganesh 렌더 워커와 SDK의 Ganesh 백엔드 코드가 들어가지 않고, `build.json`에도 CanvasKit 항목이 없습니다. Ganesh만 선언한 빌드에는 palettev와 Graphite가 들어가지 않습니다. 선언하지 않은 렌더러 패키지를 앱 코드에서 가져오면 빌드가 실패합니다. `@urivf/widget-test`는 설치된 렌더러로 텍스트를 조판합니다. palettev 프로필만 선언한 앱은 Tauri에서 OS 컨트롤(`windowsPlatformViews`, `androidPlatformViews`, `linuxPlatformViews`, `applePlatformViews`)을 쓸 수 없습니다. 그 위의 전경은 Skia를 링크하는 `@urivf/skia-foreground`가 그리고 palettev 전경은 아직 없기 때문이며, `urivf doctor|prepare|build`가 이유를 알립니다. `ganesh-webgl2`나 `graphite-webgpu`를 함께 선언하면 쓸 수 있습니다.

| 프로필 | Windows에서 확인한 경로 | 제약 |
| --- | --- | --- |
| ganesh-webgl2 | Chromium과 WebView2의 direct, 브라우저 worker | worker는 환경 검사 후 결정 |
| palettev-webgpu | Chromium과 WebView2의 direct | HTTPS 또는 localhost, WebGPU 어댑터 필요 |
| palettev-webgl2 | Chromium과 WebView2의 direct | HTML canvas 필요, 앱 안에서 대화상자 표시 |
| graphite-webgpu | Chromium과 WebView2의 direct | HTTPS 또는 localhost, WebGPU 어댑터, WebAssembly 예외 처리 필요 |

Android 13 x64 에뮬레이터의 WebView 109에서는 `ganesh-webgl2`와 `palettev-webgl2`가 실행됐고 WebGPU는 사용할 수 없었습니다. Android 실기기는 Galaxy S25(WebView 159) 한 대에서 `ganesh-webgl2`와 두 palettev 프로필을 확인했습니다. Graphite는 Skia를 `skia-wasm`으로 바꾼 0.2.0부터 Windows의 Chromium과 WebView2에서만 확인했습니다. Apple과 Linux에서는 palettev와 Graphite를 실행해 보지 않았습니다.

palettev 뷰는 CanvasKit을 사용하지 않습니다. 이미지 디코딩, `toImage`·`toImageSync` 캡처, `Path.contains`와 문단 조판을 palettev 런타임이 처리하고 글자는 글리프로 그립니다. 폰트 자산과 대체 폰트는 TrueType, OpenType, WOFF, WOFF2 파일을 16 MiB까지, 뷰 하나에 64개까지 받습니다. 줄바꿈, 기준선과 커서 위치는 Ganesh와 같은 값을 냅니다. 작고 어두운 글자는 더 진하고 작고 밝은 글자는 더 옅습니다. 문단의 전경이나 배경 paint에 셰이더, 필터, 블렌드 모드를 쓰면 제출 전에 거절하고, 밑줄은 descender를 피하지 않습니다. 캡처는 GPU 텍스처로 남고 `toByteData()`를 부를 때만 읽어 오며, 읽기 전에 뷰가 닫히거나 GPU 표면을 잃으면 그 요청은 실패합니다. 네이티브 플랫폼 뷰의 전경은 프레임 안에서 픽셀이 필요한데 palettev는 GPU에서 나중에 읽으므로, 도형으로 보낼 수 없는 전경은 palettev 프로필에서 지원하지 않습니다. `ImageFilter.shader({ effect, uniforms }, { bounds })`와 `new RuntimeShader(effect, uniforms)`에는 앱의 `assets/shaders`에서 컴파일한 효과를 넘깁니다. `webgpu-fragment`와 `skia-runtime`으로 컴파일한 효과는 모든 프로필에서 그려집니다. palettev는 WGSL을, Ganesh와 Graphite는 SkSL을 실행합니다. palettev만 쓰는 앱에는 `skia-runtime`이 필요 없습니다. palettev 프로필은 WGSL이 없는 SkSL·GLSL 효과, `repeated`·`mirror`·`decal` 그라디언트, `mirror`·`decal` 이미지 셰이더, 파괴적 합성과 blur 마스크의 조합, 원근 변환을 제출 전에 거절합니다. 프로필의 API가 없으면 그 단계 이름으로 실패하고 다른 API로 열지 않습니다. [palettev가 그리는 것](../../../engine/palettev-web/README.ko.md) · [명령별 지원](../../src/backends/browser/palettev/support.ts)

Graphite 뷰는 텍스트, 이미지, 캡처와 경로 질의를 Skia로 처리하며 CanvasKit과 palettev를 불러오지 않습니다. SkSL 효과를 그대로 실행하고, WGSL만 있는 효과는 WGSL로 그립니다. 글자의 모양과 줄바꿈은 Ganesh와 같고, 기울어진 선과 곡선의 가장자리는 조금 다릅니다. WebGL2 프로그램만 있는 효과, 레이어나 글자의 paint에 쓴 WGSL 전용 셰이더, `drawImageRect`처럼 레이어를 만들지 않는 명령에 쓴 범위가 있는 blur는 제출 전에 거절합니다. 모듈을 컴파일하지 못하는 브라우저에서는 `module` 단계로, WebGPU가 없으면 `webgpu-unavailable` 단계로 실패합니다. [Ganesh와 다른 점](../../../engine/graphite-web/README.ko.md#ganesh와-다른-점) · [명령별 지원](../../src/backends/browser/graphite/support.ts)


앱의 `package.json`에서 `urivf.crossOriginIsolated`를 설정합니다. 기본값인 `true`는 웹 개발·미리보기 서버와 Tauri 앱에 `Cross-Origin-Opener-Policy: same-origin`과 `Cross-Origin-Embedder-Policy: require-corp` 응답 헤더를 추가합니다. 격리를 끄려면 `false`를 지정한 뒤 서버를 다시 시작하거나 Tauri 앱을 다시 빌드합니다. 웹에서 잠시 켜려면 `urivf dev` 또는 `urivf run`에 `--cross-origin-isolated`를 추가합니다. 실행 환경에 따라 격리된 문서에서도 공유 버퍼를 사용할 수 있는지 별도로 검사합니다.

Android WebView는 이 두 헤더만으로 페이지를 격리하지 않습니다. 그래서 `urivf.crossOriginIsolated`가 켜져 있으면 Android Tauri 호스트는 앱 응답에 `Document-Isolation-Policy: isolate-and-require-corp`도 추가하고, 지원되는 WebView 프로필에서 번들 앱의 `https://tauri.localhost` 출처에 격리 API를 허용합니다. Android WebView는 렌더러 프로세스를 다른 출처와 공유할 수 있습니다. Android에서만 격리를 끄려면 `urivf.targets.native.androidCrossOriginIsolated`를 `false`로 설정하고 다시 빌드합니다. [Android WebView 프로필 API](https://developer.android.com/reference/androidx/webkit/Profile#setCrossOriginIsolatedAllowlist(java.util.Set))

네이티브 앱에서 `@urivf/sdk/fetch`와 `NetworkImage`는 격리와 CSP의 영향을 받지 않으며 따로 설정할 것이 없습니다. [외부 서버와 통신](../../README.ko.md#외부-서버와-통신)

`platformViews`의 iframe이 격리나 CSP 때문에 막히면 그 자리에 주소와 이유를 적은 HTML 안내가 나타납니다. 앱의 나머지 부분은 계속 동작하고, 앱이 iframe에 다른 주소를 넣으면 안내가 사라집니다. `openUrl` 기기 서비스를 사용할 수 있으면 **Open in browser** 버튼도 표시합니다. 네이티브 창에서는 `deviceServices`에 `openUrl`을 추가해야 합니다. 문구나 디자인을 바꾸려면 뷰 팩토리의 `createBlockedNotice({ document, resource, openUrl })`에서 요소를 반환합니다. 막힌 외부 리소스는 모두 앱의 `reportError`에 `BlockedResourceError` 예외로 한 번씩 전달되며, 디버그 빌드는 안내가 없는 리소스를 페이지 아래쪽에 목록으로 보여 줍니다. `platformViews` 밖의 리소스는 `urivf`로 실행한 앱처럼 앱이 문서를 소유할 때만 해당합니다. Firefox는 격리로 막힌 iframe을 알려 주지 않으며, 사이트가 `X-Frame-Options`나 `frame-ancestors`로 삽입을 거부한 경우는 어떤 브라우저도 알려 주지 않습니다. Chromium에서는 iframe에 `credentialless` 속성을 붙이면 쿠키 없이 이런 페이지를 열 수 있습니다.

정적 웹 배포는 HTTPS 서버에서 문서와 워커 스크립트에 해당 헤더를 설정합니다. 다른 출처의 자산에는 요청 방식에 맞는 CORS 또는 CORP가 필요합니다. iframe은 상위 문서와 권한 정책도 확인합니다. COOP `same-origin`은 다른 출처 팝업과의 `window.opener` 연결을 끊습니다. [출처 간 격리 배포](https://web.dev/articles/coop-coep)

CSP를 사용한다면 앱과 같은 출처의 렌더 워커와 CanvasKit 초기화에 쓰이는 검증한 blob 스크립트를 허용하는지 확인합니다. PWA는 캐시된 버전의 문서와 렌더 워커를 재검증해 동일한 릴리스의 정책 변경을 반영합니다. SDK의 `readWebApplicationDiagnostics()`와 앱의 `rendering`에서 경로, 격리 상태, 복구 사유와 프레임 지표를 확인할 수 있습니다.

격리된 WebView에서 전역 `SharedArrayBuffer` 생성자가 숨겨진 경우 SDK는 공유 `WebAssembly.Memory`로 생성자를 얻어 같은 왕복 검사를 수행합니다. Demo의 iOS Tauri 앱은 격리된 환경에서 기본 렌더링 요청으로 `auto`를 사용하며, 앱의 렌더링 토글로 저장한 설정을 우선 적용합니다.

## Tauri 빌드와 실행

```powershell
npx.cmd --no-install urivf prepare --app . --target windows
npx.cmd --no-install urivf doctor --app . --target windows
npx.cmd --no-install urivf build --app . --target windows
npx.cmd --no-install urivf run --app . --target windows
```

`dev --target windows`는 Vite에 연결한 WebView를 엽니다. CI에서는 `build --target windows --frontend-only`로 `.urivf/tauri/frontend/`를 게시한 뒤, 같은 앱 소스와 SDK 공급본으로 `pack --target <os> --frontend <directory>`를 실행합니다. CLI가 `.urivf/tauri/host/`를 생성하고 Cargo.lock을 복원해 앱에 설치한 Tauri CLI를 실행합니다. 패키지는 `.urivf/tauri/<os>-<architecture>/`에 게시하며 내장한 프런트엔드 빌드 ID와 Rust 타깃을 기록합니다.

앱 식별자, 창 크기와 권한은 `targets.native`에 선언합니다. 아래 항목을 `targets.native.windows`에 추가하면 `main` WebView에서 텍스트 클립보드, 모바일 햅틱, Android 시스템 뒤로 가기를 사용할 수 있습니다.

```json
{
  "label": "main",
  "clipboard": { "read": true, "write": true },
  "haptics": true,
  "androidBack": true
}
```

`clipboard`를 생략하면 WebView 클립보드를 사용합니다. 읽기·쓰기에 명시한 `false`는 해당 작업을 끕니다. `haptics`를 생략하면 WebView 진동을 사용하고 `false`는 햅틱을 끕니다. `haptics: true`이면 Android·iOS에서 네이티브 플러그인을 사용하고 데스크톱 호출은 조용히 완료됩니다. Android는 뒤로 가기를 요청한 프레임워크 소유자가 있는 동안 시스템 리스너를 등록합니다. 생성한 권한은 지정된 WebView 라벨에만 적용됩니다. 플러그인을 도입할 때 `prepare --target <os> --update-lock`을 실행합니다.

Android와 iOS에서 앱은 화면 전체를 차지하고 상태 표시줄과 내비게이션 바가 그 위에 겹칩니다. 따로 설정할 것은 없습니다. 겹치는 크기는 `MediaQuery`로 전달됩니다. Material `AppBar`·`NavigationBar` 같은 위젯은 배경을 시스템 바 뒤까지 칠하고 내용만 안쪽에 둡니다. 직접 만든 화면은 배경색을 먼저 칠하고 내용을 `SafeArea`로 감쌉니다. 시스템 바의 아이콘 색은 테마와 `AppBar`의 밝기를 따르며 `SystemChrome`이나 `AppBar`의 `systemOverlayStyle`로 바꿀 수 있습니다. 창에 `systemChrome: false`를 지정하면 앱이 시스템 바를 바꾸지 않습니다. `safeArea: false`를 지정하면 Android에서 WebView의 `env(safe-area-inset-*)` 값을 쓰는데, 오래된 WebView는 이 값을 0으로 줍니다. 앱을 시스템 바 안쪽에만 그리려면 `src/style.css`의 `#app`에 `padding: env(safe-area-inset-top) …`을 지정합니다. 이전 템플릿으로 만든 앱에는 이 여백이 들어 있으므로, 전체 화면을 쓰려면 지웁니다.

Android WebView를 길게 눌렀을 때 WebView가 내는 햅틱은 위젯 햅틱과 별개이며 기본적으로 꺼져 있습니다. 켜려면 `targets.native.androidWebViewHaptics`를 `true`로 설정하고 Android 앱을 다시 빌드합니다.

Urivf 캔버스가 문서를 채우는 Windows 창에 `windowsRetainedViewport: true`를 지정할 수 있습니다. 호스트는 모니터 작업 영역을 담을 크기의 WebView2 표면을 유지하고 문서 루트를 현재 클라이언트 크기에 맞춥니다. 반응형 레이아웃에는 앱 컨테이너의 크기를 사용합니다. `window.innerWidth`, `window.innerHeight`, CSS 뷰포트 단위는 유지한 WebView2 표면 크기를 기준으로 합니다. 이 옵션을 변경하면 `prepare --target windows --update-lock`을 다시 실행합니다.

창에 `windowsMenu: false`를 지정하면 Windows에서 해당 창의 네이티브 메뉴와 단축키를 제외합니다. Linux와 macOS에서는 창의 `menu` 선언을 사용합니다.

왼쪽 테두리를 드래그하면 유지한 표면 안에서 클라이언트의 가로 위치가 바뀔 수 있습니다. 앱 컨테이너의 WebView 좌표는 `getBoundingClientRect()`로 읽습니다. 최상위 레이어 다이얼로그를 클라이언트 기준으로 배치할 때는 가로 오프셋 `var(--urivf-viewport-left, 0px)`를 사용할 수 있습니다.

`targets.native.windows[]`의 `deviceServices`에 `["location", "files", "store"]`처럼 기능을 지정합니다. CLI가 해당 WebView에 필요한 플러그인과 권한을 생성합니다. iOS용 `location`, `camera`·`barcode`, `nfc`, `biometrics`를 사용하면 `targets.native.deviceUsage`에 앱의 사용 목적을 작성합니다. 바코드는 `camera` 문구를 사용합니다. 링크를 수신하려면 창의 `deviceServices`에 `deepLinks`를 넣고 `targets.native.deepLinks.schemes`를 설정합니다. 선택적 `domains`는 `host`와 `pathPrefix`를 받습니다. HTTPS 연결에는 플랫폼 연결 파일과 서명 설정도 필요합니다. [Tauri 딥링크](https://v2.tauri.app/plugin/deep-linking/)

공통 번들 아이콘은 `assets/icons/`, 플랫폼별 설정은 `<os>/tauri.conf.json`에 둡니다. 번들 리소스 경로는 해당 OS 폴더를 기준으로 지정합니다.

Android와 iOS에서 `run --no-launch`는 게시한 앱을 설치한 뒤 종료합니다.

`build`, `pack`, `run`에 같은 `--mode debug` 또는 `--mode release`를 지정합니다. Android에서 모드를 선택하면 `.urivf/tauri/android-<아키텍처>-<모드>/`에 기기에 설치할 수 있는 APK를 게시합니다. 모드를 생략하면 `--apk-only`는 Debug APK를 선택하고, 일반 Android 빌드와 `pack`은 Debug APK와 Release AAB를 함께 게시합니다.

Debug 빌드와 개발 서버는 Urivf 프레임워크 진단을 활성화합니다. Release에서는 앱과 렌더러 워커를 번들링할 때 디버그 전용 분기와 사용하지 않는 ESM 코드를 제거하고 JavaScript와 CSS를 압축합니다. 앱이나 기능 패키지에서도 `@urivf/core/foundation/constants`의 `kDebugMode`를 사용하면 디버깅 코드와 그 코드에서만 쓰는 import를 Release 번들에서 제거할 수 있습니다. 항상 실행해야 하는 유효성 검사는 조건 밖에 둡니다.

```ts
import { kDebugMode } from '@urivf/core/foundation/constants';

if (kDebugMode) console.debug('Widget tree', root.toStringDeep());
```

Release 앱의 프레임워크 모드는 실행 중에도 Release로 고정됩니다. 네이티브 Rust 호스트는 Release에서 ThinLTO로 크레이트를 함께 최적화하고 디버그 정보를 제거합니다.

Android x86_64 에뮬레이터는 `--architecture x64`, ARM64 기기는 `arm64`를 사용합니다. `dev`와 `run`의 `--device`에는 ADB 시리얼을 입력합니다. Android dev의 기기 이름은 연결 목록에서 고유해야 합니다. iOS 시뮬레이터는 `arm64-sim` 또는 `x64-sim`을 사용합니다. v5 앱에서 USB로 연결한 iPhone은 Xcode가 페어링한 기기 식별자를 `--device`에 지정합니다. `urivf dev --app . --target ios --architecture arm64 --device <기기-ID>`는 Mac의 루프백에 Vite를 띄우고 해당 기기의 CoreDevice 연결로 화면과 HMR을 전달합니다. 무선 개발에서는 신뢰된 HTTPS 주소의 호스트 이름을 `--host`에 지정합니다. [Tauri 플랫폼 준비](https://v2.tauri.app/start/prerequisites/)
