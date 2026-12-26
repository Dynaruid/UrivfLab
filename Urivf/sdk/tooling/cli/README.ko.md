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

## 웹 배포

```powershell
npx.cmd --no-install urivf build --app . --target web
npx.cmd --no-install urivf run --app . --target web --base /demo/
```

`run`에 `--port 0`을 넘기면 미리보기 서버가 빈 포트를 배정받습니다.

`.urivf/web/` 전체를 배포합니다. 서버의 Wasm MIME은 `application/wasm`을 사용합니다. 앱 경로의 HTML fallback에는 배포 디렉터리를 base로 지정하고, 빠진 자산은 404로 응답합니다. `targets.web.pwa`가 있으면 설치 manifest와 서비스 워커가 포함됩니다. 서비스 워커는 앱 백엔드 Wasm까지 검증한 뒤 캐시에 저장합니다. `sw.js`와 이름이 고정된 자산은 캐시 재검증을 사용합니다.

릴리스 빌드는 압축해서 10% 넘게 작아지는 JS, Wasm, 폰트, 텍스트 파일 옆에 같은 이름의 `.gz` 파일을 만듭니다. 서버는 `Accept-Encoding`에 gzip이 있는 요청에 `.gz` 파일을 `Content-Encoding: gzip`과 `Vary: Accept-Encoding`으로 보냅니다. MIME 타입은 원본 파일의 것을 씁니다. nginx에서는 `gzip_static on`이 이 일을 하며, [nginx.conf](../../../../helpers/deploy-helper/cloudflared/nginx.conf)에 전체 예가 있습니다. 서비스 워커는 압축을 푼 바이트로 해시를 검사합니다. `urivf run`도 같은 방식으로 보냅니다.

`chunks/`의 파일은 이름에 내용의 해시가 있으므로 `Cache-Control: public, max-age=31536000, immutable`로 보냅니다. 404 같은 오류 응답에는 이 헤더를 붙이지 않습니다. `runtime/`, `assets/`, `index.html`, `build.json`, `sw.js`는 이름이 고정이므로 `no-cache`로 보냅니다.

서비스 워커는 설치할 때 첫 번째 렌더 프로필에 필요한 파일을 저장합니다. 빌드에 다른 렌더러도 들어 있으면 그 런타임은 처음 사용할 때 저장합니다. 온라인에서 한 번도 열지 않은 렌더러의 프로필은 오프라인에서 열 수 없습니다.

### 웹 렌더링과 출처 간 격리

웹의 기본 렌더링 모드는 `direct`입니다. 검증할 앱에서 URL에 `?renderMode=auto`를 붙이거나 SDK의 `ApplicationSurface` 옵션에 `renderMode: 'auto'`를 지정하면, 해당 화면의 전용 워커와 WebGL2를 먼저 검사합니다. 격리된 문서와 워커에서 공유 메모리 왕복 검사가 통과하면 공유 슬롯을 사용합니다. 그 외에 워커 WebGL2 검사가 통과하면 전송 버퍼를 사용합니다. 워커를 열 수 없으면 메인 스레드에서 렌더링합니다. `worker-transfer`와 `worker-shared`는 경로 비교에 사용할 수 있으며 실패 시 사용 가능한 경로로 복구합니다.

렌더 프로필은 렌더러와 GPU API를 고릅니다. 앱의 `package.json`에서 `urivf.renderProfiles`에 `ganesh-webgl2`, `vello-webgpu`, `vello-webgl2` 중 빌드에 넣을 프로필을 나열합니다. 첫 항목이 앱의 기본값이고, 생략하면 `ganesh-webgl2`만 들어갑니다. Vello 프로필을 넣은 빌드만 [Vello 런타임](../../../engine/vello-web/README.ko.md)을 `runtime/vello/`에 담습니다. URL의 `?profile=vello-webgpu`나 SDK 옵션 `profile`은 빌드에 있는 프로필 중 하나를 고르며, 빌드에 없는 프로필은 오류입니다. Vello 프로필은 메인 스레드에서 그리므로 `renderMode`는 `direct`나 `auto`만 받습니다. GPU 표면을 열지 못하면 요청한 프로필, 실패 단계, 원인, 빌드에 있는 다른 프로필을 알리고 다른 렌더러로 자동 전환하지 않습니다. URL의 profile과 SDK의 명시적 선택을 제거하고 새로 열면 앱 기본값으로 돌아갑니다. Ganesh만 배포하려면 공급 목록을 삭제하고 다시 빌드합니다. Tauri 앱에서는 `urivf build|pack --target <os> --profile vello-webgpu`가 패키지의 모든 창을 `index.html?profile=vello-webgpu`로 열고 패키지의 `package.json`에 프로필을 기록합니다. `urivf run`에는 같은 `--profile`을 지정하고, 프로필 없이 빌드한 패키지에는 지정하지 않습니다.

앱은 선언한 프로필의 렌더러 패키지만 설치합니다. Ganesh는 `@urivf/skia-web`(CanvasKit 포함), Vello는 `@urivf/vello-web`입니다. `urivf supply`가 프로필에 맞춰 둘을 넣고 빼며, `urivf create --render-profiles vello-webgpu,vello-webgl2`로 처음부터 Vello만 쓰는 앱을 만들 수 있습니다. Vello 프로필만 선언한 빌드에는 `canvaskit.js`, `canvaskit.wasm`, `runtime/native-manifest.json`, Ganesh 렌더 워커와 SDK의 Ganesh 백엔드 코드가 들어가지 않고, `build.json`에도 CanvasKit 항목이 없습니다. Ganesh만 선언한 빌드에는 Vello가 들어가지 않습니다. 선언하지 않은 렌더러 패키지를 앱 코드에서 가져오면 빌드가 실패합니다. `@urivf/widget-test`는 설치된 렌더러로 텍스트를 조판합니다. Vello 프로필만 선언한 앱은 Tauri에서 OS 컨트롤(`windowsPlatformViews`, `androidPlatformViews`, `linuxPlatformViews`, `applePlatformViews`)을 쓸 수 없습니다. 그 위의 전경은 Skia를 링크하는 `@urivf/skia-foreground`가 그리고 Vello 전경은 아직 없기 때문이며, `urivf doctor|prepare|build`가 이유를 알립니다. `ganesh-webgl2`를 함께 선언하면 전과 같이 동작합니다.

| 프로필 | Windows Chromium 및 WebView2에서 확인한 경로 | 제약 |
| --- | --- | --- |
| ganesh-webgl2 | direct, 브라우저 worker | worker는 환경 검사 후 결정 |
| vello-webgpu | direct | HTTPS 또는 localhost, WebGPU 어댑터 필요 |
| vello-webgl2 | direct | HTML canvas 필요, 앱 안에서 대화상자 표시 |

Android 13 x64 에뮬레이터의 WebView 109에서는 Ganesh와 Vello WebGL2가 실행됐고 WebGPU는 사용할 수 없었습니다. Android 실기기는 미확인입니다. 두 Vello 프로필은 이제 wgpu의 같은 실행기로 그립니다. WebView2와 Android WebView의 Vello 결과는 그 전의 전용 WebGL2 렌더러로 얻은 것이고, 통합 뒤에는 Windows Chromium에서만 다시 확인했습니다.

Vello 뷰는 CanvasKit을 사용하지 않습니다. 이미지 디코딩, `toImage`·`toImageSync` 캡처, `Path.contains`와 문단 조판을 Vello 런타임이 처리하고 글자는 글리프로 그립니다. 폰트 자산과 대체 폰트는 TrueType, OpenType, WOFF, WOFF2 파일을 16 MiB까지, 뷰 하나에 64개까지 받습니다. 줄바꿈, 기준선과 커서 위치는 Ganesh와 같은 값을 냅니다. 문단의 전경이나 배경 paint에 셰이더, 필터, 블렌드 모드를 쓰면 제출 전에 거절하고, 밑줄은 descender를 피하지 않습니다. 캡처는 GPU 텍스처로 남고 `toByteData()`를 부를 때만 읽어 오며, 읽기 전에 뷰가 닫히거나 GPU 표면을 잃으면 그 요청은 실패합니다. 네이티브 플랫폼 뷰의 전경은 프레임 안에서 픽셀이 필요한데 Vello는 GPU에서 나중에 읽으므로, 도형으로 보낼 수 없는 전경은 Vello 프로필에서 지원하지 않습니다. 두 Vello 프로필은 레이어와 배경에서 `dilate`, `erode`, sRGB 양방향 변환과 `colorMode`의 `srcOver`를 지원합니다. Vello 전용 앱은 `ImageFilter.shader({ effect, uniforms }, { bounds })`와 `new RuntimeShader(effect, uniforms)`에 WGSL 자산을 넘길 수 있습니다. Ganesh도 쓰는 앱은 기존 SkSL 소스를 함께 제공합니다. 두 Vello 프로필 모두 이미지 색 필터, 회전한 런타임 셰이더 paint, 경로 차집합 클립, `clear`와 `src` 등 파괴적 합성을 지원합니다. WGSL이 없는 SkSL·GLSL 전용 효과, 파괴적 합성과 blur 마스크의 조합, 원근 변환은 제출 전에 거절합니다. 프로필의 API가 없으면 그 단계 이름으로 실패하고 다른 API로 열지 않습니다. [명령별 지원](../../src/backends/browser/vello/support.ts) · [측정 및 플랫폼별 결과](../../../../history/26/12/19/work5-summary.md#플랫폼별-확인-결과)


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

앱 식별자, 창 크기와 권한은 `targets.native`에 선언합니다. 아래 항목을 `targets.native.windows`에 추가하면 `main` WebView에서 텍스트 클립보드, Android 화면 여백, 모바일 햅틱, Android 시스템 뒤로 가기를 사용할 수 있습니다.

```json
{
  "label": "main",
  "clipboard": { "read": true, "write": true },
  "safeArea": true,
  "haptics": true,
  "androidBack": true
}
```

`clipboard`를 생략하면 WebView 클립보드를 사용합니다. 읽기·쓰기에 명시한 `false`는 해당 작업을 끕니다. `haptics`를 생략하면 WebView 진동을 사용하고 `false`는 햅틱을 끕니다. `haptics: true`이면 Android·iOS에서 네이티브 플러그인을 사용하고 데스크톱 호출은 조용히 완료됩니다. Android는 뒤로 가기를 요청한 프레임워크 소유자가 있는 동안 시스템 리스너를 등록합니다. 생성한 권한은 지정된 WebView 라벨에만 적용됩니다. 플러그인을 도입할 때 `prepare --target <os> --update-lock`을 실행합니다.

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
