# UrivfLab

**URIVF (유리브)** · Unified Rendering & Interactive View Framework

[English](README.md) | **한국어**

Urivf는 Flutter의 위젯과 렌더링 모델을 TypeScript로 구현한 SDK입니다. React DOM이 공용 위젯 트리의 화면을 관리하고 기본 렌더러는 CanvasKit/Ganesh입니다. `src/index.tsx`는 화면 진입점이고 `backend/src/lib.rs`는 공용 Rust 명령을 등록합니다. 웹은 Wasm으로 Rust를 호출하고 Tauri는 생성한 네이티브 호스트에 같은 Rust 라이브러리를 링크합니다.

앱 생성 시 `--platforms web,android,windows`로 플랫폼을 고릅니다. 기존 앱의 이관과 IDE 빌드 방법은 [CLI 사용법](Urivf/sdk/tooling/cli/README.ko.md)을 참고하세요.

## Testbed 3 실행

Node.js 26 이상, npm 11, Rust 1.97 이상을 사용합니다. `npm install`이 고정된 CanvasKit 런타임을 설치합니다. 소스에서 SDK를 빌드하려면 Rust Wasm 타깃을 설치합니다. Wasm 바인딩을 다시 생성할 때는 도구 캐시나 PATH의 wasm-bindgen-cli 0.2.130을 사용하며, 필요한 경우 저장소 도구 캐시에 설치합니다. [CanvasKit 런타임](Urivf/engine/skia-web/README.ko.md)

저장소 루트에서 PowerShell로 실행합니다. `--app`으로 샘플 경로를, `--target`으로 플랫폼을 선택합니다. 필수 워크스페이스 패키지가 없으면 루트에서 `npm ci`를 실행합니다. 이어서 SDK를 공급하고, 앱 의존성을 설치하거나 갱신해야 할 때는 앱 디렉터리에서 `npm install`을 실행합니다.

npm 스크립트에 인자를 넘길 때는 PowerShell이 구분자를 npm에 전달하도록 `"--"`로 씁니다. `npm run build -- ...`처럼 따옴표를 생략하려면 Windows PowerShell에서 `Set-Alias npm npm.cmd`를 한 번 실행합니다. 이 별칭은 현재 터미널 세션에만 적용됩니다.

```powershell
rustup target add wasm32-unknown-unknown
npm run build "--" --app sample/urivf-testbed-app-3 --target web
npm run build "--" --app sample/urivf-testbed-app-3 --target windows
```

앱 디렉터리에서 필요한 개발 또는 실행 명령을 사용합니다.

```powershell
Set-Location sample/urivf-testbed-app-3
npm run dev:web
npm run dev "--" --target windows
npm run run:web "--" --base /testbed/
npm run run "--" --target windows
```

앱 TypeScript 위젯의 호환되는 `build()` 수정은 웹과 Tauri에서 현재 화면에 적용됩니다. CLI에서 문서나 호스트의 재시작 사유와 빌드 단계별 산출물 재사용 여부를 확인할 수 있습니다. [Urivf CLI 개발 안내](Urivf/sdk/tooling/cli/README.ko.md#앱-개발)

### 렌더 프로필 비교

Testbed 3의 웹 주소에 `?profile=palettev-webgpu&renderMode=direct`, `?profile=palettev-webgl2&renderMode=direct` 또는 `?profile=graphite-webgpu&renderMode=direct`를 붙입니다. 쿼리를 지우고 다시 열면 기본 Ganesh로 돌아갑니다. 다른 앱은 package.json의 `urivf.renderProfiles`를 아래처럼 지정하고 다시 빌드합니다. 첫 항목이 기본값이며 설정을 생략하면 Ganesh만 공급합니다. 샘플은 네 프로필을 모두 선언하고, `urivf create`로 만든 앱은 `ganesh-webgl2`와 `graphite-webgpu`를 선언합니다. `graphite-webgpu`가 있는 샘플을 빌드하면 Skia를 컴파일합니다. WASI SDK는 없으면 빌드가 내려받고, [나머지 도구](Urivf/engine/graphite-web/README.ko.md#빌드와-테스트)는 미리 설치해야 합니다. 이 도구 없이 빌드하려면 샘플 목록에서 `graphite-webgpu`를 지웁니다.

```json
{ "renderProfiles": ["ganesh-webgl2", "palettev-webgpu", "palettev-webgl2", "graphite-webgpu"] }
```

| 프로필 | 실행 방식 | 브라우저 요건 | 확인 범위 |
| --- | --- | --- | --- |
| ganesh-webgl2 | direct, auto, worker | WebGL2 | 기존 기본값 |
| palettev-webgpu | direct, auto는 direct | WebGPU | Windows Chromium·WebView2, 보안 컨텍스트와 WebGPU 어댑터 필요 |
| palettev-webgl2 | direct, auto는 direct | WebGL2 | Windows Chromium·WebView2, 대화상자는 앱 안에서 표시 |
| graphite-webgpu | direct, auto는 direct | WebGPU, WebAssembly 예외 처리 | Windows Chromium·WebView2, 보안 컨텍스트와 WebGPU 어댑터 필요 |

Android 13 x64 에뮬레이터의 WebView 109에서는 `ganesh-webgl2`와 `palettev-webgl2`가 실행됐고 WebGPU는 사용할 수 없었습니다. Android 실기기는 Galaxy S25(WebView 159) 한 대에서 `ganesh-webgl2`와 두 palettev 프로필을 확인했습니다. Graphite는 Skia를 `skia-wasm`으로 바꾼 0.2.0부터 Windows의 Chromium과 WebView2에서만 확인했습니다. Apple과 Linux에서는 palettev와 Graphite를 실행해 보지 않았습니다.

palettev는 선택형입니다. palettev 뷰는 CanvasKit을 불러오지 않습니다. 이미지 디코딩, 캡처, 경로 질의와 문단 조판을 palettev 런타임이 하고 글자는 글리프로 그립니다. 폰트는 TrueType, OpenType, WOFF와 WOFF2를 받습니다. 글자의 위치와 줄바꿈은 Ganesh와 같습니다. 작고 어두운 글자는 Ganesh보다 진하게, 어두운 바탕의 작고 밝은 글자는 옅게 나옵니다. Tauri의 OS 컨트롤 위에 그리는 전경은 palettev 프로필에서 도형으로 옮길 수 있는 것만 나옵니다. palettev 프로필만 선언한 앱은 CanvasKit과 Skia 패키지를 설치하지도 배포하지도 않으며, 그래서 Tauri의 OS 컨트롤은 쓸 수 없습니다. WGSL 없이 SkSL이나 GLSL만 있는 효과와 반복·대칭 그라디언트는 거절하고 뷰를 멈춥니다. 실패 시 자동 전환하지 않으며, WebGPU나 WebGL2 중 하나가 없을 때 다른 API로 바꿔 열지도 않습니다. [설정과 제약](Urivf/sdk/tooling/cli/README.ko.md) · [기기별 확인 결과](history/26/12/19/work5-summary.md#플랫폼별-확인-결과)

Graphite도 선택형입니다. CanvasKit과 palettev 없이 Skia로 텍스트, 이미지, 캡처와 효과를 처리하고 Tauri의 OS 컨트롤도 쓸 수 있습니다. 글자의 모양과 줄바꿈은 Ganesh와 같고, 기울어진 선과 곡선의 가장자리는 조금 다릅니다. 레이어를 만들지 않는 명령에 쓴 범위 있는 blur, 레이어나 글자에 쓴 WGSL 전용 셰이더, WebGL2 프로그램만 있는 효과는 거절합니다. Skia는 npm의 `skia-wasm`에 빌드되어 있는 것을 쓰므로 앱과 SDK의 빌드가 Skia를 컴파일하지 않습니다. WebGPU가 없는 브라우저에서는 열리지 않고 다른 프로필로 바꾸지도 않습니다. [Ganesh와 다른 점](Urivf/engine/graphite-web/README.ko.md#ganesh와-다른-점) · [비교 결과](history/26/12/28/work5-summary.md#결과)

### 샘플 배포 헬퍼

`npm run deploy`에서 플랫폼(Web, Windows, Linux, macOS, Android, iOS), 샘플 앱(Testbed3, Cupertino2, ShallowWater), 빌드 모드(Debug 또는 Release)를 선택합니다. PowerShell에서 Android Release를 바로 설치하려면 `npm run deploy "--" --target android --app Testbed3 --mode release`를 실행합니다. WSL이 설치된 Windows에서는 `linux (WSL)`을 선택하면 GTK 앱이 열립니다. macOS 앱 빌드와 아이폰 설치는 Xcode가 설치된 Mac에서 실행합니다. [배포 옵션과 준비 절차](helpers/deploy-helper/README.ko.md)

두 모드는 같은 Urivf ESM 패키지를 사용합니다. 앱을 번들링할 때 Debug는 프레임워크 진단을 유지하고, Release는 디버그 전용 분기와 사용하지 않는 export를 트리 셰이킹합니다. 앱 코드에서도 `kDebugMode`로 같은 최적화를 적용할 수 있습니다. [빌드 모드 사용법](Urivf/sdk/tooling/cli/README.ko.md#tauri-빌드와-실행)

다른 기기에서 웹 Release 빌드를 HTTPS로 열려면 `npm run deploy "--" web --app Testbed3 --tunnel`을 실행합니다. ngrok을 쓰려면 `--tunnel` 대신 `--ngrok`을 넘깁니다. [공개 HTTPS 터널](helpers/deploy-helper/README.ko.md#공개-https-터널)

### Android에서 Testbed 3 실행

Android 도구를 준비한 뒤 x86_64 에뮬레이터에는 `--architecture x64`, ARM64 휴대폰에는 `arm64`를 사용합니다. `run`에 ADB 시리얼을 전달합니다. [CLI의 Android 빌드 및 연결 안내](Urivf/sdk/tooling/cli/README.ko.md#tauri-빌드와-실행)

## 패키지 만들기

```powershell
npx.cmd --no-install urivf create-package packages/greetings --name @demo/greetings
```

새 패키지의 `urivf/src/urivf_commands.rs`에 공통 Rust 함수를 작성하면 Urivf가 등록 코드와 타입이 있는 클라이언트를 생성합니다. `src/index.ts`가 앱에서 호출할 API를 공개합니다. 독립 배포는 생성된 README의 `npm pack` 절차를 따릅니다. 저장소의 SDK 공급에 포함하려면 루트 `package.json`의 `workspaces`에 디렉터리를 추가하고 `npm install`을 실행합니다. 앱에서는 `urivf.packages`에 패키지 이름을 등록합니다. [Rust 명령 바인딩](Urivf/sdk/README.ko.md#rust-명령-바인딩)

`public-entries.json`이 있는 SDK 워크스페이스에서는 공개할 파일을 `src/` 기준으로 `modules`에 한 번 등록합니다. 예를 들어 Material에 `"filled-button.ts"`를 등록하면 앱에서 `@urivf/material/filled-button`으로 가져올 수 있습니다. 같은 소스에 별칭을 주려면 `{ "./desktop-text-selection": "text-selection.ts" }`처럼 적습니다. JSON이나 폰트 파일은 같은 목록의 `exports`에 지정합니다. 워크스페이스 빌드와 `npm pack`이 `package.json`의 Node용 `exports`를 생성합니다. 소스 목록과 함께 갱신된 `package.json`을 커밋합니다. [Material 공개 모듈 목록](packages/material/public-entries.json)

## 문서

| 경로 | 내용 |
| --- | --- |
| [Core](Urivf/README.ko.md) | 위젯과 프레임워크 |
| [SDK](Urivf/sdk/README.ko.md) | 공용 DOM 화면, 호스트 서비스와 자산 |
| [플랫폼](Urivf/platform/) | [공통 Rust API](Urivf/platform/core/), [Web 어댑터](Urivf/platform/web/), [SDK 기본 Wasm](Urivf/platform/web/default/), [공통 Tauri 호스트](Urivf/platform/tauri/). Windows·Android·Linux·macOS·iOS 구현은 `Urivf/platform/<os>/`에, Apple 공용 코드는 `Urivf/platform/apple/`에 있습니다. |
| [렌더링 엔진](Urivf/engine/) · [빌드 도구](Urivf/eng/) | Web·Tauri WebView 공용 CanvasKit 렌더러와 SDK·샘플 빌드 스크립트 |
| [Skia](Urivf/engine/skia-web/README.ko.md) | CanvasKit 공급과 렌더링 |
| [palettev](Urivf/engine/palettev-web/README.ko.md) | 선택형 palettev WebGPU·WebGL2 렌더링 |
| [Skia Graphite](Urivf/engine/graphite-web/README.ko.md) | 선택형 Skia Graphite WebGPU 렌더링 |
| [CLI](Urivf/sdk/tooling/cli/README.ko.md) | 앱 생성, SDK 공급과 타깃별 명령 |
| [Testbed 3](sample/urivf-testbed-app-3/README.ko.md), [Cupertino App 2](sample/urivf-cupertino-app-2/README.ko.md), [Shallow water](sample/urivf-shallow-water-app/README.ko.md), [Backdrop opacity](sample/urivf-backdrop-opacity-app/README.ko.md) | 샘플 앱 |
| [Web·Tauri 빌드 개편](history/26/11/23/work-summary.md) | 빌드 개편과 플랫폼 결과 |
| [작업 이력](history/README.md) | 이전 작업 |

Urivf 코드는 BSD 3-Clause를 사용합니다. 이식한 코드에는 각 원본의 라이선스가 적용됩니다. [라이선스](Urivf/LICENSE) · [Skia 고지](Urivf/engine/skia-web/licenses/THIRD_PARTY_NOTICES.md)
