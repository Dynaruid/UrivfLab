# Urivf 앱 플랫폼 폴더와 SDK 호스트 개편 계획

**상태** 계획 작성 완료 · 구현 대기 · 2026-12-03 · 검토 기준 `188cf6a`

앱 루트에 선택한 `web/`, `android/`, `ios/`, `windows/`, `macos/`, `linux/`를 제공한다. 앱 개발자는 그곳에서 시작 페이지, OS 진입점, 권한 설명, 번들 리소스를 편집한다. Urivf가 제공하는 WebView·CanvasKit 구동, OS 브리지, 플랫폼 뷰 수명 관리는 설치된 SDK가 한 번만 구현한다. 공통 `native/`는 기본 생성 목록에서 제외한다. 네이티브 공통 설정은 이미 `package.json#urivf.targets.native`가, 앱의 공통 Rust 명령은 `backend/`가 맡고 있다.

## 1. 코드 검토 결과

| 확인한 경로 | 현재 동작 | 설계에 미치는 영향 |
| --- | --- | --- |
| SDK와 생성 호스트 | Tauri 호스트는 `tauri-plugin-urivf-platform`을 Cargo 의존성으로 연결한다. Android의 safe area·시스템 뒤로 가기·WebView 설정은 이 플러그인이 제공한다. 반면 Android의 `EditText`와 Rust 브리지, Win32·GTK·Apple 플랫폼 뷰는 CLI 템플릿에서 생성 호스트로 복사한다. | 확인한 중복 위험은 기본 기능의 **공급 방식**에 있다. Android에서는 앱 파일이 같은 경로의 SDK Kotlin 파일을 덮을 수도 있다. SDK 기본 기능을 패키지 의존성으로 옮기고 앱별 창 목록과 등록 코드만 생성한다. [호스트 생성기](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [SDK Android 플러그인](Urivf/platform/android/src/main/java/dev/urivf/platform/SafeAreaPlugin.kt) · [현재 플랫폼 뷰 원본](Urivf/sdk/tooling/cli/templates/tauri/src/) |
| 앱의 Android·iOS 프로젝트 | CLI는 `.urivf/tauri/host/gen/android` 또는 `gen/apple`에 Tauri 프로젝트를 만든 뒤 앱의 `platform/<os>/project/`를 겹쳐 쓴다. 이름·식별자·CLI 버전이 바뀌면 생성 프로젝트를 교체한다. Demo에는 앱 모듈과 리소스가 있지만 루트 Gradle 프로젝트는 생성 트리에 있다. | 앱 소유 프로젝트에는 기존 재생성·복원·정리 함수를 적용하면 안 된다. Gradle·Xcode가 여는 폴더와 CLI의 최종 패키징 입력이 일치해야 한다. [모바일 초기화와 패키징](Urivf/sdk/tooling/cli/src/tauri-runner.mjs) · [Demo Android 입력](sample/urivf-demo-app/platform/android/project/app/) |
| 브라우저와 네이티브 WebView | Vite는 두 타깃 모두 앱 루트의 `index.html`과 `vite.config.ts`를 요구한다. 릴리스 검사는 출력의 `index.html`을 기준으로 한다. Cupertino 2의 HTML은 SUITE 폰트 CSS를 로드하고 Testbed 2는 문서 언어를 `ko-KR`로 설정한다. | 새 앱은 브라우저 페이지와 SDK 기본 WebView 페이지를 분리할 수 있다. 기존 앱에는 타깃별 HTML 선택을 명시해 폰트·언어·사용자 초기화가 사라지는 일을 방지한다. [Vite 입력](Urivf/sdk/tooling/vite/src/runner.mjs) · [릴리스 검사](Urivf/sdk/tooling/vite/src/release.mjs) · [Cupertino 2 HTML](sample/urivf-cupertino-app-2/index.html) · [Testbed 2 HTML](sample/urivf-testbed-app-2/index.html) |
| 데스크톱과 빌드 캐시 | Testbed 3의 Windows 설정은 외부 이미지용 CSP를 추가한다. CLI는 OS별 설정에서 번들 및 CSP 항목을 허용한다. 프런트엔드 입력 수집기와 Windows·Android 패키지 캐시는 기존 `platform/` 경로를 직접 참조한다. | 경로 변경을 설정 판독·리소스 해석·감시·캐시 판정에 함께 반영해야 한다. Windows 아이콘 교체나 Android Gradle 수정 후 이전 패키지가 재사용되면 이관 실패다. [Windows 앱 설정](sample/urivf-testbed-app-3/platform/windows/tauri.conf.json) · [프런트엔드 캐시](Urivf/sdk/tooling/cli/src/frontend-inputs.mjs) · [패키지 캐시](Urivf/sdk/tooling/cli/src/native-package-cache.mjs) |

## 2. 목표 구조와 편집 권한

아래는 여섯 플랫폼을 선택한 앱이다. Android·iOS 폴더는 IDE에서 직접 열 수 있는 프로젝트다. 데스크톱 세 폴더는 공통 Tauri 실행기에 전달할 OS별 번들 입력을 담는다.

```text
MyApp/
├─ package.json                 앱 진입점, 선택 플랫폼, 창별 기능·권한
├─ vite.config.ts
├─ src/                         공통 TypeScript UI
├─ assets/                      공통 이미지·폰트와 번들 기본 아이콘(icons/)
├─ backend/                     앱 Rust 명령, 바인딩, 기존 타깃별 Cargo.lock
├─ web/                         index.html, favicon, PWA 아이콘
├─ android/                     settings.gradle, Gradle wrapper, app/src/main/
├─ ios/                         Xcode 프로젝트, 앱 리소스, plist·entitlements
├─ windows/                     tauri.conf.json, 아이콘, NSIS 리소스
├─ macos/                       tauri.conf.json, Info.plist, entitlements
├─ linux/                       tauri.conf.json, 데스크톱 항목·패키지 리소스
└─ .urivf/                      설치 공급본과 CLI 관리 파일(생성 호스트·캐시·빌드 결과)
```

- **앱의 사용 선언과 SDK 구현.** 어느 창에 클립보드 읽기나 플랫폼 뷰를 허용할지는 `targets.native.windows[]`에 한 번 선언한다. CLI가 여기서 capability와 등록 인자를 만들고 SDK가 실제 호출 창·뷰 소유자를 확인한다. Android Manifest의 OS 권한과 Apple entitlements는 각 OS의 승인 절차에 사용한다. 앱 전용 `MainActivity`와 네이티브 모듈은 해당 OS 폴더에 두고, 여러 앱에서 재사용할 기능은 기존 Urivf 기능 패키지로 공급한다. [창 설정](Urivf/sdk/src/runtime/config.ts) · [기능 패키지 계약](Urivf/sdk/tooling/contracts/src/feature-packages.mjs)
- **앱 명령과 OS 호출.** 예를 들어 Web·Android에서 같은 계산을 수행하는 앱 Rust 명령은 `backend/`에서 한 번 등록한다. 브라우저 API 호출은 기존 웹 어댑터, WebView의 Tauri IPC·이벤트 구독은 기존 네이티브 어댑터, OS 객체의 생성·해제는 SDK 플랫폼 코드가 맡는다. 사용자 정의 Tauri 플러그인이 Builder 등록을 필요로 할 때는 패키지 등록 계약을 확장할 사항으로 구분한다. 기존 Rust 명령 등록만으로 Builder 확장을 지원한다고 가정하지 않는다. [공통 바인딩 범위](work2.md) · [네이티브 뷰 클라이언트](Urivf/sdk/src/backends/native-platform-views.ts)
- **웹 시작 페이지와 공통 UI.** 새 웹 타깃은 `web/index.html`, 새 네이티브 타깃은 Vite 패키지의 기본 WebView HTML을 사용한다. 둘 다 `appEntry`로 같은 UI를 로드한다. 네이티브 전용 HTML이 필요한 앱에는 선택적인 `targets.native.html`을 제공한다. 웹과 같은 파일을 명시적으로 가리킬 수도 있다. PWA 설정의 원본은 기존 `targets.web.pwa`이고 manifest와 서비스 워커는 릴리스에서 계속 생성한다. [현재 HTML 변환](Urivf/sdk/tooling/vite/src/config.mjs) · [Flutter의 앱 소유 웹 진입점](https://docs.flutter.dev/platform-integration/web/initialization)
- **데스크톱 리소스.** 번들 기본 아이콘은 `assets/icons/`에서 읽고 없으면 SDK 기본값을 쓴다. OS별 지정 경로는 해당 OS 폴더 기준으로 해석한다. 예를 들어 Windows 설정이 가리키는 아이콘·NSIS 파일도 함께 번들러에 전달한다. macOS plist와 Linux 데스크톱 항목은 실제 패키지에 반영할 매핑까지 구현한다. 앱별 창과 capability 원본은 공통 설정에 두고, 기존 OS별 번들·CSP 허용 범위를 보존한다. [기존 아이콘·설정 처리](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [Tauri 프로젝트 구조](https://v2.tauri.app/start/project-structure/)

## 3. 구현 순서

### 1단계 · SDK 플랫폼 기능 공급부터 정리

- [ ] 첫 변경은 Android 플랫폼 뷰로 시작한다. `PlatformViewsPlugin.kt`를 기존 SDK Android 라이브러리로, Rust 브리지를 `Urivf/platform/android/`로 옮긴다. 호스트에 생성하던 창 상수는 SDK 등록 함수의 인자로 전달한다. Kotlin 클래스의 패키지명, JNI `rasterize` 심볼의 최종 공유 라이브러리 노출, IPC 이름·이벤트·권한, WebView 재생성 시 이전 소유자 해제를 보존한다. 기존 safe area 플러그인은 현재 등록 경로를 사용한다. [Kotlin 구현](Urivf/sdk/tooling/cli/templates/tauri/android/PlatformViewsPlugin.kt) · [Rust 브리지와 JNI](Urivf/sdk/tooling/cli/templates/tauri/src/android_platform_views.rs) · [Android 라이브러리 공급](Urivf/platform/build.rs)
- [ ] 같은 방식으로 Win32·WebView2와 retained viewport, GTK, Apple 공통 코드와 UIKit·AppKit 구현을 각각 기존 SDK 플랫폼 디렉터리로 옮긴다. 데스크톱 공통 메시지 형식과 전경 렌더러는 각 기존 소유자가 공급한다. 생성 호스트에 남길 항목은 앱 진입점, 창 선언, 기능 패키지 등록, 앱별 권한과 번들 메타데이터다. Win32의 뷰 종류별 허용 목록과 x64 조건, Android의 창별 허용 목록을 보존한다. [기존 등록 코드](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [전경 렌더러](packages/skia-foreground/urivf/Cargo.toml)
- [ ] 설치용 `@urivf/platform-tauri` 공급 목록, Cargo 기능·타깃 의존성, JNI 보존 규칙과 네이티브 잠금을 함께 갱신한다. 플랫폼 뷰를 사용하는 생성 호스트만 뷰 브리지 크레이트와 설치된 `@urivf/skia-foreground`를 Cargo 그래프에 추가한다. 기본 SDK 크레이트의 매니페스트가 미설치 전경 크레이트의 로컬 경로를 참조하지 않게 한다. v4가 같은 Kotlin 클래스를 직접 제공한 경우 그 빌드에서는 앱 소스만 컴파일하도록 SDK의 해당 소스 공급을 분리한다. 일반 샘플과 이 호환 경로가 동작하면 CLI의 SDK 구현 복사 분기를 제거한다. [SDK 소스 패키징](Urivf/eng/build-supply.mjs) · [호스트 Cargo 의존성](Urivf/sdk/tooling/cli/src/backend-project.mjs)

### 2단계 · 앱 생성, Web, Windows를 먼저 연결

- [ ] 새 레이아웃은 `urivf.app/v5`와 `urivf.platforms`로 선언한다. `platforms`는 생성·빌드할 OS 목록, 기존 `targets.web/native`는 각 실행 환경의 설정이다. 스키마 판독기에서 둘의 일치를 확인하고 `doctor`부터 `run`까지 같은 해석 결과를 사용한다. v4 앱은 기존 디렉터리와 기존 타깃 선택 규칙으로 계속 실행한다. [앱 생성기](Urivf/sdk/tooling/cli/src/create-app.mjs) · [CLI 명령](Urivf/sdk/tooling/cli/src/main.mjs) · [타깃 선택](Urivf/sdk/tooling/cli/src/runner-configuration.mjs)
- [ ] 제안 명령은 `urivf create MyApp --platforms web,android,windows`와 `urivf platform add ios --app .`이다. `create --target <os>`는 단일 플랫폼 생성으로 연결하고 기존 기본값인 Web+네이티브 전체와 `--static`·`--no-backend` 사용 사례를 보존한다. 선택한 폴더만 만들며 프로젝트 파일 생성과 플랫폼 도구 설치·빌드를 분리한다. `add`는 필요한 npm 의존성·공급본·잠금·스크립트를 함께 처리한다. 같은 플랫폼을 다시 추가해도 사용자 파일이 보존되고, 중단 후 재시도해도 설정과 폴더가 일치해야 한다.
- [ ] 개발 서버와 릴리스가 같은 HTML 선택 로직을 쓰도록 바꾼다. Vite의 앱 루트와 모듈 해석 기준을 유지하고 선택한 HTML을 배포 루트의 `index.html`로 제공한다. HTML 상대 리소스, `data-urivf-entry`, 루트 및 하위 URL 배포, Web 전용 PWA, 네이티브 보조 창 URL을 처리한다. 웹 전용 파일 변경은 기본 WebView 빌드를 무효화하지 않고, 양쪽이 명시적으로 공유한 HTML 변경은 두 빌드에 반영한다. [Vite 세션](Urivf/sdk/tooling/vite/src/config.mjs) · [빌드와 출력 검증](Urivf/sdk/tooling/vite/src/release.mjs)
- [ ] Testbed 3을 Web·Windows의 첫 소비 앱으로 쓴다. `windows/tauri.conf.json`과 참조 파일이 패키지에 반영되도록 설정 판독·감시·캐시 키를 함께 변경한다. OS 프로젝트의 Gradle 출력·Xcode 빌드 결과를 프런트엔드 입력에서 제외한다. 사용자 Gradle 스크립트 등 전체 입력을 추적하기 어려운 패키지는 기존처럼 최종 패키지 캐시 재사용을 생략한다.

### 3단계 · Android Studio와 Xcode가 앱 원본을 직접 빌드

- [ ] 새 프로젝트의 최종 패키징 진입점은 앱의 `android/gradlew`와 `ios/*.xcodeproj` 또는 해당 workspace다. CLI와 IDE가 같은 Gradle task·Xcode scheme을 호출하도록 구성한다. 기존 Tauri CLI 2.12.6은 모바일 옵션 서버 파일을 호스트의 `gen/android`·`gen/apple` 아래서 찾고, 현재 Urivf는 Gradle `rootDirRel`과 Xcode의 `../../run-tauri.mjs`를 전제로 한다. 폴더 이동만으로 직접 빌드가 성립하지 않는다. [Urivf 콜백](Urivf/sdk/tooling/cli/templates/tauri/run-tauri.mjs) · [Demo의 Gradle 경로](sample/urivf-demo-app/platform/android/project/app/build.gradle.kts) · [고정 버전 Tauri의 모바일 옵션 전달](https://github.com/tauri-apps/tauri/blob/9319e539f34237035cb4693bed9246660bc0a926/crates/tauri-cli/src/mobile/mod.rs)
- [ ] Android부터 앱 루트 기준의 SDK 빌드 작업을 연결한다. Gradle에서 설치된 CLI를 호출해 해당 ABI·모드의 Rust 호스트, 플러그인 Gradle 설정, JNI 라이브러리와 프런트엔드 자산을 준비한다. iOS도 같은 역할의 Xcode 빌드 단계에서 아키텍처·프로필에 맞는 정적 라이브러리, 프레임워크와 자산을 연결한다. Tauri 콜백에 필요한 옵션·생성 입력은 CLI 작업 디렉터리에서 관리하고 최종 APK·AAB·앱·IPA는 앱 프로젝트가 만든다. IDE 단독 시작과 CLI 시작 모두에서 동작하며 콜백이 상위 빌드를 재호출하거나 같은 잠금을 다시 잡지 않게 한다.
- [ ] 딥링크, 사용 목적 설명, NFC entitlement처럼 현재 CLI가 파일을 편집하는 설정은 생성 Manifest·plist 입력과 빌드 시 병합으로 전환한다. 같은 키에 다른 값을 지정하면 양쪽 원본을 표시한다. 일상적인 `prepare/dev/build`가 앱의 Manifest·Gradle 스크립트·Xcode 프로젝트를 덮어쓰지 않아야 한다. Android `generated/`·`jniLibs`·Gradle 출력과 iOS의 파생 산출물은 Git에서 제외하되 앱이 직접 공급하는 라이브러리는 빌드 입력으로 추적한다. [현재 Manifest·plist 처리](Urivf/sdk/tooling/cli/src/tauri-device-host.mjs)
- [ ] Demo의 `MainActivity.kt`, Android TV 런처 항목, locale 리소스와 Gradle 사용자 설정을 첫 직접 빌드에 사용한다. 기존 `dev`의 기기 선택·ADB 연결과 `--apk-only`, 정식 APK+AAB, iOS 시뮬레이터와 기기용 서명 경로를 이어 준다. `--frontend-only`와 별도 `pack --frontend` 작업, 배포 헬퍼가 읽는 산출물 위치·빌드 ID·ABI 계약을 유지한다. [모바일 빌드·실행](Urivf/sdk/tooling/cli/src/tauri-runner.mjs) · [배포 헬퍼](helpers/deploy-helper/deploy.mjs)

### 4단계 · 기존 앱 이관과 문서

| 기존 앱 소유 입력 | v5 이관 규칙 |
| --- | --- |
| 루트 `index.html` | 웹을 사용하는 앱은 `web/index.html`로 옮긴다. 양쪽에서 쓰던 앱은 `targets.native.html`이 같은 파일을 가리키게 해 기존 문서 언어·CSS·메타 태그를 보존한다. 이동한 문서의 상대 URL은 원래 리소스로 연결하고, 동적 스크립트처럼 기계적으로 옮길 수 없는 경우는 미리보기에 표시한다. 네이티브 전용 앱의 사용자 HTML은 예를 들어 `src/webview.html`로 지정한다. 새 앱은 SDK 기본 WebView HTML로 시작한다. |
| `platform/icons/`, `platform/<os>/tauri.conf.json` | 공통 아이콘과 라이선스는 `assets/icons/`, OS 설정은 `<os>/tauri.conf.json`로 옮긴다. 설정이 참조한 파일과 상대 경로를 함께 변환한다. |
| `platform/android/project/`, `platform/ios/project/` | 해당 버전의 기본 프로젝트에 앱이 보관한 파일을 합쳐 완전한 `android/`·`ios/` 원본을 만든다. SDK 구현을 직접 수정한 기존 덮어쓰기나 로컬 생성 트리에만 남은 사용자 수정은 충돌 경로로 보고하고 원본을 보존한다. |
| `src/`, `backend/`, 기능 패키지 | 기존 진입점·명령 이름·앱 식별자·잠금과 SDK 내장 바인딩을 이어 쓴다. 앱 식별자, 서명 설정과 기기 데이터 연결은 디렉터리 이름으로 재생성하지 않는다. [기존 바인딩 계약](work2.md) |

- [ ] 명시적 `urivf platform migrate --app .`에 변경 경로 미리보기(`--dry-run`)를 제공한다. 기본적으로 v4에서 사용하던 타깃을 보존하며 선택한 플랫폼으로 한정할 때는 목록을 받는다. 구·신경로에 서로 다른 사용자 파일이 있으면 충돌을 표시하고 쓰기 전에 중단한다. 변경을 준비한 후 설정과 소스를 함께 전환하고, 실패 시 원래 상태로 복구한다. `prepare`와 SDK 설치는 자동 이관을 실행하지 않는다.
- [ ] Demo·Testbed 3에서 먼저 적용한 뒤 Testbed 2의 한국어 문서 언어와 Cupertino 2의 SUITE 폰트 및 `webFontOrigins`를 확인하고 나머지 샘플을 이관한다. 루트·CLI·관련 샘플의 한영 README와 배포 헬퍼의 명령 예시를 새 설치본 기준으로 갱신한다.

## 4. 완료 판정

각 변경 묶음을 구현한 뒤 설치된 SDK와 실제 샘플을 통해 다음 항목을 확인한다. 한 테스트의 제한은 20분이며 임시 설치본과 출력은 해당 실행에서 정리한다. 아래는 구현 후 확인할 기준이다.

| 범위 | 확인할 결과 |
| --- | --- |
| 생성·호환 | 선택한 플랫폼만 생성된다. 기존 v4 앱을 이관 전에 빌드할 수 있다. `add` 재실행, 이관 충돌·중단 시 사용자 파일과 잠금이 보존된다. 네이티브 전용 앱은 `web/` 없이, 웹 전용 앱은 Tauri 없이 빌드된다. |
| Web·Windows | Testbed 3의 Web에서 루트·하위 배포 경로로 PWA가 시작된다. Windows EXE에서 WebView2가 패키지의 빌드 ID를 보고하고 기존 CSP·보조 창·Win32 EDIT와 그 위의 전경이 동작한다. Windows 아이콘만 변경했을 때 그 변경이 새 번들에 반영된다. |
| Android | Demo에서 IDE로 수정한 앱 리소스가 CLI APK에, CLI 작업 후의 같은 소스가 Android Studio 빌드에 반영된다. Testbed 3에서 실제 EditText의 입력·해제와 JNI 전경을 확인한다. 허용되지 않은 창은 호출할 수 없다. 선택한 기기의 ABI·설치 앱 ID와 빌드 ID를 기록한다. |
| Linux·macOS·iOS | Linux 패키지에서 앱 지정 번들 리소스와 GTK 편집기를 확인한다. macOS에서는 앱 번들의 plist·entitlements와 AppKit 뷰를, iOS에서는 앱 프로젝트로 만든 시뮬레이터 앱과 UIKit 뷰를 확인한다. 서명 IPA는 서명 환경에서 별도로 확인한다. 각 타깃의 빌드·실행·서명 결과는 수행한 범위만 기록한다. |
| SDK 경계 | 플랫폼 뷰를 끈 앱은 선택적 전경 패키지 없이 빌드된다. 활성화한 앱은 SDK에서 공급한 구현을 사용한다. 새 앱의 Git 추적 파일에 SDK 기본 플랫폼 뷰 복사본이 없고, 일반 빌드 전후 앱 소유 프로젝트 파일 내용이 일치한다. |
