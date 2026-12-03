# Urivf 앱 플랫폼 폴더와 SDK 호스트 개편 계획

**상태** 부분 완료 · 2026-12-03 · macOS 및 iPhone 실기기 검증 반영 · Apple 검증 기준 `b206cbe`와 이 작업의 변경분

## 중간 인계

v5 플랫폼 선언과 `create --platforms`, `platform add`, `platform migrate --dry-run`을 구현하고 네 샘플을 이관했다. Web과 네이티브의 HTML 선택, SDK 플랫폼 뷰 크레이트와 창별 등록, OS별 번들 입력 및 모바일 IDE 콜백을 연결했다. **현재 체크아웃의 Android 빌드는 Gradle 스크립트 컴파일 오류로 막혀 있다.**

| 범위 | 확인 결과 |
| --- | --- |
| 생성·이관 | 플랫폼 선택과 템플릿, 충돌 시 파일 보존, 중단 복구, 단일 Activity 딥링크 회귀 테스트 4개 통과. 로컬 공급본이 부족한 Windows 추가가 설정과 폴더를 보존하는 것도 별도 앱에서 확인했다. |
| 공통 Rust | Web 전용 v4 앱의 `./shared/Cargo.toml`과 로컬 계산 크레이트를 유지한 채 v5 이관 후 Windows를 추가했다. 기존 TS 호출이 Web과 Windows에서 모두 12를 반환했고 계산식을 수정한 뒤 양쪽 모두 18을 반환했다. |
| Web·Windows | Testbed 3을 Edge에서 `/`와 `/demo/`에 각각 열어 canvas와 해당 scope의 서비스 워커를 확인했다. Windows EXE와 NSIS를 빌드했다. WebView2가 패키지 빌드 ID `54b70a8e12e7…`를 보고했고, tools 보조 창의 뷰 호출 거부와 주 창의 실제 Win32 EDIT 및 전경 창을 확인했다. |
| Android | 산출물 수집 코드를 마지막으로 변경하기 전 Demo의 앱 소유 Gradle wrapper가 상위 Tauri CLI 없이 APK를 빌드했다. Testbed 3의 디버그 APK를 `emulator-5554`의 `x86_64`에 설치했다. 패키지는 `dev.urivf.urivftestbed3.tauri`, WebView가 보고한 빌드 ID는 `da1c373d448443967e608469ebdd30986bb4232cfa3c378a2802bea1e10c0bfa`였다. 실제 EditText의 입력, TextureView 전경, 화면 이동 후 편집기 해제를 확인했다. |
| Linux | WSL Ubuntu에서 Testbed 3 바이너리와 DEB를 빌드했다. DEB를 풀어 지정한 리소스의 바이트를 대조했다. GTK 편집기 화면에서 AT-SPI가 실제 편집기를 찾고 텍스트 설정에 성공했다. 읽기 확인은 검증 코드의 `Atspi.Accessible.get_text` 인자 오류로 끝나 미확인이다. |
| macOS | Xcode 27.2가 설치된 Apple Silicon Mac에서 Testbed 3의 arm64 앱과 DMG를 빌드했다. 검증 복사본의 `macos/Info.plist` 값과 `macos/App.entitlements`의 네트워크 클라이언트 권한이 앱 번들과 ad hoc 서명에 각각 들어갔다. `codesign --verify --deep --strict`를 통과했고 XCTest가 실제 AppKit 편집기를 찾아 입력한 `3794`를 다시 읽었다. |
| iOS · Xcode | 생성 호스트와 이전 Xcode 출력을 치운 Demo 복사본에서 `ios/App.xcodeproj`의 `App` scheme만으로 기기용 Debug 앱을 빌드했다. iPhone 12(iOS 27.2.1)에 설치·실행했다. 완성된 plist에서 위치·카메라·NFC·Face ID 문구와 `urivf-demo` URL scheme을 대조했다. 개발 서명에서 NFC `TAG` entitlement를 확인했다. |
| iOS · CLI | 같은 iPhone에 Testbed 3의 개발 서명 Release IPA를 `urivf run`으로 설치·실행했다. 편집기 화면을 바로 여는 검증 복사본에서 XCTest가 실제 UIKit 편집기에 `3794`를 입력한 뒤 값을 읽었다. 기본 진입점으로 다시 빌드한 앱의 ID는 `dev.urivf.urivftestbed3.tauri`, 패키지 메타데이터의 프런트엔드 빌드 ID는 `c90a5220a781…`다. |
| iOS · USB 개발 | Demo에서 Mac의 Vite는 `127.0.0.1`에 바인딩하고 선택한 iPhone의 Xcode CoreDevice 유선 인터페이스로 HTTP와 HMR WebSocket을 전달했다. Vite 캐시가 없는 상태에서 iPhone이 `tauri://localhost`로 열리고 백엔드가 ready를 보고했다. 폭 1170픽셀의 canvas에서 CSS와 TypeScript 수정에 따른 값을 재설치 없이 각각 확인했다. |

iOS 프로젝트의 기본 최소 배포 버전은 15.0이다. Xcode scheme은 서명 계획을 세우기 전에 앱 소유 plist와 SDK 기능을 병합한다. 빌드 단계는 설치된 CLI를 호출하고 Xcode는 생성된 정적 라이브러리와 리소스 폴더를 입력으로 쓴다. USB 포트 종료를 포함한 CLI 회귀 테스트 5개를 통과했다. 네 샘플의 공급본을 갱신했고 Demo와 Testbed 3에서 일반 빌드 전후 `ios/` 원본의 내용이 일치했다. [Xcode 진입점](Urivf/sdk/tooling/cli/src/xcode-build.sh) · [모바일 빌드](Urivf/sdk/tooling/cli/src/mobile-build.mjs)

### 재개 지점

1. [android.gradle](Urivf/sdk/tooling/cli/src/android.gradle)의 `SingleArtifact` 참조부터 수정한다. 앱 모듈에서 적용하는 외부 Groovy 스크립트가 `com.android.build.api.artifact.SingleArtifact`를 import할 수 없어, 변경 후 첫 Gradle 구성에서 `unable to resolve class`가 발생한다. AGP API에 접근할 수 있는 앱 모듈이나 플러그인에서 variant의 산출물 provider를 SDK 쪽에 전달하도록 연결한다.
2. 수정한 CLI를 Demo에 다시 공급·설치한다. 호스트 캐시가 없는 상태의 Gradle 단독 빌드, 앱 리소스 수정 후 CLI APK에 반영되는지, 일반 빌드의 Debug APK와 Release AAB를 순서대로 확인한다. 중간에 옮겼던 Demo 호스트는 원위치로 복원했다. Apple 작업에서 갱신한 플랫폼 패키지는 Demo에 다시 공급·설치했다.
3. Windows 아이콘만 바꾼 재패키징, v4 Android 사용자 Kotlin 덮어쓰기의 단독 컴파일, Android dev 및 해당 플랫폼의 마지막 변경분에 대한 회귀 검증이 남았다. Linux 읽기 확인은 AT-SPI의 Text 인터페이스로 재검증한다. Apple 검증은 사용자 요청에 따라 연결된 iPhone과 현재 Mac에서 수행했다. 시뮬레이터 실행과 App Store 배포는 미검증이다.

아래 표와 체크리스트는 원래의 설계와 전체 완료 기준이다. 재개 시에는 위의 실측 결과와 미완료 항목을 기준으로 진행한다.

앱 루트에 선택한 `web/`, `android/`, `ios/`, `windows/`, `macos/`, `linux/`를 제공한다. 앱 개발자는 그곳에서 시작 페이지, OS 진입점, 권한 설명, 번들 리소스를 편집한다. Urivf가 제공하는 WebView·CanvasKit 구동, OS 브리지, 플랫폼 뷰 수명 관리는 설치된 SDK가 한 번만 구현한다. 네이티브 공통 설정은 `package.json#urivf.targets.native`, 앱의 공통 Rust 명령은 사용자가 지정한 크레이트(기본 `backend/`)가 맡는다. 이 두 역할을 위해 별도 `native/`를 만들 필요는 없다.

## 1. 코드 검토 결과

| 확인한 경로 | 현재 동작 | 설계에 미치는 영향 |
| --- | --- | --- |
| SDK와 생성 호스트 | Tauri 호스트는 `tauri-plugin-urivf-platform`을 Cargo 의존성으로 연결한다. Android의 safe area·시스템 뒤로 가기·WebView 설정은 이 플러그인이 제공한다. 반면 Android의 `EditText`와 Rust 브리지, Win32·GTK·Apple 플랫폼 뷰는 CLI 템플릿에서 생성 호스트로 복사한다. | 확인한 중복 위험은 기본 기능의 **공급 방식**에 있다. Android에서는 앱 파일이 같은 경로의 SDK Kotlin 파일을 덮을 수도 있다. SDK 기본 기능을 패키지 의존성으로 옮기고 앱별 창 목록과 등록 코드만 생성한다. [호스트 생성기](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [SDK Android 플러그인](Urivf/platform/android/src/main/java/dev/urivf/platform/SafeAreaPlugin.kt) · [현재 플랫폼 뷰 원본](Urivf/sdk/tooling/cli/templates/tauri/src/) |
| 앱의 Android·iOS 프로젝트 | CLI는 `.urivf/tauri/host/gen/android` 또는 `gen/apple`에 Tauri 프로젝트를 만든 뒤 앱의 `platform/<os>/project/`를 겹쳐 쓴다. 이름·식별자·CLI 버전이 바뀌면 생성 프로젝트를 교체한다. Demo에는 앱 모듈과 리소스가 있지만 루트 Gradle 프로젝트는 생성 트리에 있다. | 앱 소유 프로젝트에는 기존 재생성·복원·정리 함수를 적용하면 안 된다. Gradle·Xcode가 여는 폴더와 CLI의 최종 패키징 입력이 일치해야 한다. [모바일 초기화와 패키징](Urivf/sdk/tooling/cli/src/tauri-runner.mjs) · [Demo Android 입력](sample/urivf-demo-app/platform/android/project/app/) |
| v4 플랫폼 선택과 앱 Rust | 생성기에 어느 네이티브 OS를 넘겨도 앱에는 공통 `targets.native`만 저장된다. Testbed 3과 Cupertino 2에는 앱 `Cargo.toml`이 없지만 호스트용 `backend/locks/native/Cargo.lock`이 있다. | 기존 프로젝트의 폴더 유무로 지원 OS나 앱 Rust 사용 여부를 추정하면 이관 결과가 달라진다. OS는 v4 타깃 선언에서, 앱 크레이트는 기존 manifest 탐색 규칙에서 결정한다. [생성기](Urivf/sdk/tooling/cli/src/create-app.mjs) · [앱 크레이트 판독](Urivf/sdk/tooling/cli/src/backend-project.mjs) · [Testbed 3의 호스트 잠금](sample/urivf-testbed-app-3/backend/locks/native/Cargo.lock) |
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
- **사용자 소유의 공통 Rust.** 앱 개발자는 기본 `backend/Cargo.toml`을 사용하거나 `urivf.backend.manifest`에 `./shared/Cargo.toml` 같은 앱 상대 경로를 지정한다. 진입 크레이트 하나가 여러 로컬 크레이트를 Cargo `path` 의존성으로 조합할 수 있다. 앱이 한 번 등록한 명령을 Web은 Wasm에, 네이티브는 Tauri 호스트에 연결한다. [앱 크레이트와 의존성 탐색](Urivf/sdk/tooling/cli/src/backend-project.mjs) · [공통 바인딩 범위](work2.md)
- **OS 호출.** 브라우저 API 호출은 기존 웹 어댑터, WebView의 Tauri IPC·이벤트 구독은 기존 네이티브 어댑터, OS 객체의 생성·해제는 SDK 플랫폼 코드가 맡는다. 사용자 정의 Tauri 플러그인이 Builder 등록을 필요로 할 때는 패키지 등록 계약을 확장할 사항으로 구분한다. [네이티브 뷰 클라이언트](Urivf/sdk/src/backends/native-platform-views.ts)
- **웹 시작 페이지와 공통 UI.** 새 웹 타깃은 `web/index.html`, 새 네이티브 타깃은 Vite 패키지의 기본 WebView HTML을 사용한다. 둘 다 `appEntry`로 같은 UI를 로드한다. 네이티브 전용 HTML이 필요한 앱에는 선택적인 `targets.native.html`을 제공한다. 웹과 같은 파일을 명시적으로 가리킬 수도 있다. PWA 설정의 원본은 기존 `targets.web.pwa`이고 manifest와 서비스 워커는 릴리스에서 계속 생성한다. [현재 HTML 변환](Urivf/sdk/tooling/vite/src/config.mjs) · [Flutter의 앱 소유 웹 진입점](https://docs.flutter.dev/platform-integration/web/initialization)
- **데스크톱 리소스.** 번들 기본 아이콘은 `assets/icons/`에서 읽고 없으면 SDK 기본값을 쓴다. OS별 지정 경로는 해당 OS 폴더 기준으로 해석한다. 예를 들어 Windows 설정이 가리키는 아이콘·NSIS 파일도 함께 번들러에 전달한다. macOS plist와 Linux 데스크톱 항목은 실제 패키지에 반영할 매핑까지 구현한다. 앱별 창과 capability 원본은 공통 설정에 두고, 기존 OS별 번들·CSP 허용 범위를 보존한다. [기존 아이콘·설정 처리](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [Tauri 프로젝트 구조](https://v2.tauri.app/start/project-structure/)

## 3. 구현 순서

### 1단계 · SDK 플랫폼 기능 공급부터 정리

- [ ] 첫 변경은 Android 플랫폼 뷰로 시작한다. `PlatformViewsPlugin.kt`를 기존 SDK Android 라이브러리로, Rust 브리지를 `Urivf/platform/android/`로 옮긴다. 호스트에 생성하던 창 상수는 SDK 등록 함수의 인자로 전달한다. Kotlin 클래스의 패키지명, JNI `rasterize` 심볼의 최종 공유 라이브러리 노출, IPC 이름·이벤트·권한, WebView 재생성 시 이전 소유자 해제를 보존한다. 기존 safe area 플러그인은 현재 등록 경로를 사용한다. [Kotlin 구현](Urivf/sdk/tooling/cli/templates/tauri/android/PlatformViewsPlugin.kt) · [Rust 브리지와 JNI](Urivf/sdk/tooling/cli/templates/tauri/src/android_platform_views.rs) · [Android 라이브러리 공급](Urivf/platform/build.rs)
- [ ] 같은 방식으로 Win32·WebView2와 retained viewport, GTK, Apple 공통 코드와 UIKit·AppKit 구현을 각각 기존 SDK 플랫폼 디렉터리로 옮긴다. 데스크톱 공통 메시지 형식과 전경 렌더러는 각 기존 소유자가 공급한다. 생성 호스트에 남길 항목은 앱 진입점, 창 선언, 기능 패키지 등록, 앱별 권한과 번들 메타데이터다. Win32의 뷰 종류별 허용 목록과 x64 조건, Android의 창별 허용 목록을 보존한다. [기존 등록 코드](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [전경 렌더러](packages/skia-foreground/urivf/Cargo.toml)
- [ ] 설치용 `@urivf/platform-tauri` 공급 목록, Cargo 기능·타깃 의존성, JNI 보존 규칙과 네이티브 잠금을 함께 갱신한다. 플랫폼 뷰를 사용하는 생성 호스트만 뷰 브리지 크레이트와 설치된 `@urivf/skia-foreground`를 Cargo 그래프에 추가한다. 기본 SDK 크레이트의 매니페스트가 미설치 전경 크레이트의 로컬 경로를 참조하지 않게 한다. v4가 같은 Kotlin 클래스를 직접 제공한 경우 그 빌드에서는 앱 소스만 컴파일하도록 SDK의 해당 소스 공급을 분리한다. 일반 샘플과 이 호환 경로가 동작하면 CLI의 SDK 구현 복사 분기를 제거한다. [SDK 소스 패키징](Urivf/eng/build-supply.mjs) · [호스트 Cargo 의존성](Urivf/sdk/tooling/cli/src/backend-project.mjs)
- [ ] `backend/locks/native/Cargo.lock` 하나를 모든 네이티브 타깃이 공유한다. 선택한 OS와 활성 기능에 필요한 타깃별 Cargo 의존성 전체를 같은 잠금으로 해석하고, 현재 빌드할 OS의 구현만 컴파일한다. Windows와 Android를 차례로 빌드해도 두 번째 빌드는 첫 번째와 같은 잠금으로 `--locked`가 성립해야 한다. [호스트 Cargo 매니페스트](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [기능 패키지 선택](Urivf/sdk/tooling/contracts/src/feature-packages.mjs)

### 2단계 · 앱 생성, Web, Windows를 먼저 연결

- [ ] v5의 `urivf.platforms`는 `web`과 네이티브 OS 중 하나 이상을 중복 없이 담는다. `web`을 선택하면 `targets.web`, 네이티브 OS를 하나라도 선택하면 `targets.native`를 사용한다. `doctor/prepare/dev/build/pack/run`은 선택 여부부터 확인한다. v4 판독은 기존 규칙을 따른다. 공개 `createApp` 옵션 타입과 CLI 도움말도 함께 갱신한다. [설정 판독](Urivf/sdk/src/runtime/config.ts) · [CLI 명령](Urivf/sdk/tooling/cli/src/main.mjs) · [공개 생성 API](Urivf/sdk/tooling/cli/src/create-app.d.mts)
- [ ] 새 명령 `urivf create MyApp --platforms web,android,windows`는 지정한 폴더만 만든다. 기존 호출의 의미를 보존하도록 옵션 생략·`--target both`는 여섯 플랫폼, `--target web`은 Web, 종전 `--target <네이티브 OS>`는 네이티브 다섯 플랫폼으로 해석한다. Windows만 원하는 새 앱은 `--platforms windows`를 쓴다. `--target`과 `--platforms`를 함께 주면 사용법을 안내한다. `--static`은 Web 포함 시, `--no-backend`는 Web 단독 생성 시 허용한다. 플랫폼 프로젝트는 설치 CLI에 포함한 고정 버전 템플릿으로 생성한다. Windows에서 iOS 폴더를 만드는 데 Xcode가 필요하지 않으며, 실제 빌드 시 해당 도구를 검사한다. 배포용 CLI 아카이브에도 Gradle wrapper와 Xcode 프로젝트가 들어가야 한다. [템플릿 처리](Urivf/sdk/tooling/cli/src/template-inputs.mjs) · [CLI 패키징](Urivf/sdk/tooling/cli/package.json)
- [ ] `urivf platform add ios --app .`는 기존 설정·스크립트를 보존하고 첫 네이티브 타깃에 필요한 설정과 패키지를 추가한다. 로컬 공급 앱은 기존 아카이브를 우선 쓰고 부족한 패키지는 `--packages <SDK 패키지 디렉터리>`에서 받는다. 공급원이 부족하면 필요한 이름을 알려주고 쓰기 전에 종료한다. `supply`가 npm 잠금만 갱신한 상태와 패키지 설치 완료를 구분한다. OS 도구 없이도 폴더 추가를 마칠 수 있게 Cargo 잠금 생성은 기존 `prepare` 경로에서 수행한다. 새 네이티브 의존성이 기존 잠금의 변경을 요구하는 경우에만 `prepare --target <os> --update-lock`을 안내한다. 추가를 재실행하면 이미 반영한 사용자 파일·설정이 보존되어야 한다. [SDK 공급과 npm 잠금](Urivf/sdk/tooling/cli/src/supply-runner.mjs) · [Cargo 잠금 처리](Urivf/sdk/tooling/cli/src/backend-project.mjs)
- [ ] 개발 서버와 릴리스가 같은 HTML 선택 로직을 쓰도록 바꾼다. Vite의 앱 루트와 모듈 해석 기준을 유지하고 선택한 HTML을 배포 루트의 `index.html`로 제공한다. HTML 상대 리소스, `data-urivf-entry`, 루트 및 하위 URL 배포, Web 전용 PWA, 네이티브 보조 창 URL을 처리한다. 웹 전용 파일 변경은 기본 WebView 빌드를 무효화하지 않고, 양쪽이 명시적으로 공유한 HTML 변경은 두 빌드에 반영한다. [Vite 세션](Urivf/sdk/tooling/vite/src/config.mjs) · [빌드와 출력 검증](Urivf/sdk/tooling/vite/src/release.mjs)
- [ ] Testbed 3으로 Web·Windows 경로를 먼저 구현한다. 현재 `inspectTauriBackend`는 앱의 `platform/` 전체를 해시해 프런트엔드 비교에 쓰는 `backendContract.hostInputs`에 넣는다. v5에서는 공통 Rust·바인딩·SDK·잠금·창 기능 계약과 OS별 패키징 입력을 구분한다. 아이콘·NSIS 변경은 Windows 패키지를 다시 만들고, 공통 Rust나 창 권한 변경은 이전 프런트엔드와의 조합을 거부한다. 생성 출력은 해시·파일 감시에서 제외하고 실제 앱 입력은 빌드 전후에 대조한다. Vite와 네이티브 감시가 같은 Gradle 출력 때문에 서로 재시작하지 않아야 한다. 사용자 스크립트의 입력을 열거할 수 없으면 최종 패키지 캐시 재사용을 생략한다. [호스트 입력](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [프런트엔드 계약 검사](Urivf/sdk/tooling/vite/src/release.mjs) · [변경 감시](Urivf/sdk/tooling/cli/src/backend-watch.mjs)

### 3단계 · Android Studio와 Xcode가 앱 원본을 직접 빌드

- [ ] 새 프로젝트의 패키징 진입점은 앱의 Gradle wrapper(`gradlew`·`gradlew.bat`)와 Xcode 프로젝트 또는 workspace다. Urivf는 현재 Gradle `rootDirRel`과 Xcode의 `../../run-tauri.mjs`를 사용한다. 고정된 Tauri CLI 2.12.6의 두 IDE 콜백은 `gen/android`·`gen/apple`에서 연결 정보를 읽고 실행 중인 상위 CLI에 빌드 옵션을 요청한다. 파일 경로만 고치면 IDE를 단독으로 열었을 때 실패한다. [Urivf 콜백](Urivf/sdk/tooling/cli/templates/tauri/run-tauri.mjs) · [Demo Gradle 설정](sample/urivf-demo-app/platform/android/project/app/build.gradle.kts) · [Tauri 옵션 조회 구현](https://github.com/tauri-apps/tauri/blob/9319e539f34237035cb4693bed9246660bc0a926/crates/tauri-cli/src/mobile/mod.rs#L549-L597)
- [ ] Gradle task와 Xcode 빌드 단계가 호출하는 SDK 진입점을 하나 둔다. IDE가 넘긴 앱 루트·OS·ABI·Debug/Release 입력으로 생성 호스트와 Cargo 환경을 준비하고, Android의 플러그인 Gradle 입력·JNI 라이브러리 또는 iOS의 정적 라이브러리·프레임워크를 연결한다. IDE 단독 빌드는 상위 Tauri 세션 없이 이 단계에서 내장 프런트엔드를 준비한다. 로컬 `urivf dev`는 Vite 주소를 전달하고, `urivf build`는 같은 실행에서 준비한 프런트엔드를 앱에 포함한다. 하위 단계가 Vite 번들을 다시 만들거나 상위 Gradle·Xcode 빌드 및 잠금을 재진입하지 않게 한다. SDK·npm 설치와 필요한 최초 `prepare` 후에는 생성 호스트 캐시가 없는 상태에서도 IDE로 빌드할 수 있어야 한다.
- [ ] Android Studio의 첫 Gradle Sync도 빌드 경로에 포함한다. `settings.gradle`은 플러그인 설정을, Demo의 앱 스크립트는 `tauri.build.gradle.kts`를 task 실행 전에 읽는다. 설치 SDK에서 이 설정 입력을 해석·준비한 뒤 프로젝트를 구성하고, ABI별 Rust 컴파일은 빌드 task에서 수행한다. [Demo 앱 모듈](sample/urivf-demo-app/platform/android/project/app/build.gradle.kts) · [Tauri 모바일 Gradle 설정](https://github.com/tauri-apps/tauri/blob/9319e539f34237035cb4693bed9246660bc0a926/crates/tauri-cli/templates/mobile/android/settings.gradle)
- [ ] 딥링크·사용 목적 설명·NFC entitlement는 생성 입력과 빌드 시 병합한다. Android의 현재 문자열 치환은 모든 `</activity>`에 필터를 추가하므로, 앱이 제공한 Activity가 여러 개면 SDK 딥링크를 받을 Activity 한 곳에만 연결한다. 기존 앱 필터와 Apple 사용자 키를 보존하고, 기능을 끄면 SDK가 생성한 항목만 빠져야 한다. 같은 키의 값이 충돌하면 양쪽 원본을 표시한다. 일반 빌드는 추적 중인 Manifest·Gradle 스크립트·Xcode 프로젝트를 보존한다. Git 제외와 캐시 제외는 생성 파일 경로에 적용하고, 앱이 제공한 `jniLibs`나 프레임워크는 빌드 입력에 포함한다. [현재 Manifest·plist 처리](Urivf/sdk/tooling/cli/src/tauri-device-host.mjs)
- [ ] Demo의 `MainActivity.kt`, Android TV 런처, locale 리소스와 Gradle 설정으로 직접 빌드를 연결한다. 기존 수집기는 Tauri 출력 로그에서 생성 프로젝트 아래의 파일을 찾는다. 직접 빌드에서는 실행한 Gradle variant의 산출물과 해당 Xcode scheme·configuration의 빌드·archive/export 경로에서 파일을 받는다. 경로·ABI·앱 ID·서명 정보를 확인한 뒤 기존 위치에 게시한다. Debug APK만 만드는 `--apk-only`, 일반 빌드의 Debug APK+Release AAB, 시뮬레이터용 앱, 기기용 IPA, `dev`의 기기 선택·연결 동작을 보존한다. [기존 산출물 수집](Urivf/sdk/tooling/cli/src/tauri-artifacts.mjs) · [모바일 빌드·실행](Urivf/sdk/tooling/cli/src/tauri-runner.mjs) · [배포 헬퍼](helpers/deploy-helper/deploy.mjs)

### 4단계 · 기존 앱 이관과 문서

| 기존 앱 소유 입력 | v5 이관 규칙 |
| --- | --- |
| 루트 `index.html` | 웹을 사용하는 앱은 `web/index.html`로 옮긴다. 양쪽에서 쓰던 앱은 `targets.native.html`이 같은 파일을 가리키게 해 기존 언어·CSS·메타 태그를 보존한다. 네이티브 전용 앱의 사용자 HTML은 예를 들어 `src/webview.html`로 지정한다. 상대 URL의 의미를 보존할 수 없는 사용자 스크립트·Vite 설정이 있으면 미리보기에 경로를 표시하고 사용자가 해결할 때까지 해당 이관을 적용하지 않는다. 새 앱은 SDK 기본 WebView HTML로 시작한다. |
| `platform/icons/`, `platform/<os>/tauri.conf.json` | 공통 아이콘과 라이선스는 `assets/icons/`, OS 설정은 `<os>/tauri.conf.json`로 옮긴다. 설정이 참조한 파일과 상대 경로를 함께 변환한다. |
| `platform/android/project/`, `platform/ios/project/` | 해당 버전의 기본 프로젝트에 앱이 보관한 파일을 합쳐 완전한 `android/`·`ios/` 원본을 만든다. SDK 구현을 직접 수정한 기존 덮어쓰기나 로컬 생성 트리에만 남은 사용자 수정은 충돌 경로로 보고하고 원본을 보존한다. |
| `src/`, 앱 Rust 크레이트, 기능 패키지 | v5 이관과 플랫폼 추가 시 사용자 지정 `urivf.backend.manifest`, 로컬 크레이트의 상대 경로, 기존 TS 바인딩과 명령 이름을 보존한다. 앱 Rust 소스 위치와 별개로 호스트 잠금 파일은 기존 `backend/locks/{web,native}/Cargo.lock`을 사용한다. 앱 식별자와 서명 설정도 이어 쓴다. [기존 바인딩 계약](work2.md) |

- [ ] `urivf platform migrate --app . --dry-run`은 쓰기 없이 이전할 플랫폼·파일·충돌을 표시한다. v4의 `targets.web`은 Web, `targets.native`는 지원하는 네이티브 OS 다섯 개로 펼친다. 한정하려면 `--platforms`를 명시한다. 제외된 OS의 사용자 파일은 보존한다. 동일한 v5 프로젝트의 재실행은 변경 없이 끝난다. 구·신경로 충돌이나 판별 불가능한 로컬 수정이 있으면 원본을 남긴다. `add`와 `migrate`는 앱 단위 잠금 안에서 변경할 파일만 준비하고, 게시 직전 원본이 바뀌면 중단한다. 중단·실패 후 재실행 시 설정과 파일을 일치시키고 임시본을 정리한다. `prepare`와 SDK 설치는 자동 이관을 실행하지 않는다. [기존 생성·게시 처리](Urivf/sdk/tooling/cli/src/publication.mjs)
- [ ] Demo·Testbed 3에서 먼저 적용한 뒤 Testbed 2의 한국어 문서 언어와 Cupertino 2의 SUITE 폰트 및 `webFontOrigins`를 확인하고 나머지 샘플을 이관한다. 루트·CLI·관련 샘플의 한영 README와 배포 헬퍼의 명령 예시를 새 설치본 기준으로 갱신한다.

## 4. 완료 판정

각 변경 묶음을 구현한 뒤 설치된 SDK와 실제 샘플을 통해 다음 항목을 확인한다. 한 테스트의 제한은 20분이며 임시 설치본과 출력은 해당 실행에서 정리한다. 아래는 구현 후 확인할 기준이다.

| 범위 | 확인할 결과 |
| --- | --- |
| 생성·호환 | 설치한 CLI에서 선택한 폴더만 생긴다. 기존 v4 앱은 이관 전에도 빌드된다. `add`에 필요한 공급본이 없는 경우와 이관 충돌·중단에서 사용자 파일·잠금이 보존된다. 재실행 시 중복이 없다. 네이티브 전용 앱은 `web/` 없이, 웹 전용 앱은 Tauri 없이 빌드된다. |
| 사용자 공통 Rust | `./shared/Cargo.toml`이 로컬 계산 크레이트에 의존하는 **Web 전용 v4 앱**을 v5로 이관한 뒤 Windows를 추가한다. 기존 TS 호출로 Web·Windows에서 같은 결과를 얻고 계산 코드 수정이 양쪽에 반영된다. 앱 크레이트가 없는 Testbed 3에서는 이관 후에도 SDK 기본 Web Wasm과 네이티브 호스트 잠금을 사용한다. |
| Web·Windows | Testbed 3의 Web에서 루트·하위 배포 경로로 PWA가 시작된다. Windows EXE에서 WebView2가 패키지의 빌드 ID를 보고하고 기존 CSP·보조 창·Win32 EDIT와 그 위의 전경이 동작한다. Windows 아이콘만 변경했을 때 그 변경이 새 번들에 반영된다. |
| IDE 단독 빌드 | 상위 Tauri CLI를 띄우지 않고 Android Studio에서 Demo의 APK를 빌드한다. Mac에서는 Xcode에서 Demo의 iOS 시뮬레이터 앱을 빌드한다. |
| Android | Demo에서 IDE로 수정한 앱 리소스가 CLI APK에 반영된다. 다중 Activity Manifest에는 앱의 기존 필터와 지정된 Activity의 SDK 딥링크가 함께 남는다. Testbed 3에서 실제 EditText의 입력·해제와 JNI 전경을 확인한다. 허용되지 않은 창은 호출할 수 없다. 선택한 기기의 ABI·설치 앱 ID와 빌드 ID를 기록한다. |
| Linux·macOS·iOS | Linux 패키지에서 앱 지정 번들 리소스와 GTK 편집기를 확인한다. macOS에서는 앱 번들의 plist·entitlements와 AppKit 뷰를, iOS에서는 앱 프로젝트로 만든 시뮬레이터 앱과 UIKit 뷰를 확인한다. 서명 IPA는 서명 환경에서 별도로 확인한다. 각 타깃의 빌드·실행·서명 결과는 수행한 범위만 기록한다. |
| SDK 경계 | 플랫폼 뷰를 끈 앱은 선택적 전경 패키지 없이 빌드된다. 활성화한 앱은 SDK에서 공급한 구현을 사용한다. 새 앱의 Git 추적 파일에 SDK 기본 플랫폼 뷰 복사본이 없고, 일반 빌드 전후 앱 소유 프로젝트 파일 내용이 일치한다. |
