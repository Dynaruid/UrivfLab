# Urivf 앱 플랫폼 폴더와 SDK 호스트 개편

원문 `work3.md` · 2026-12-03 작성 (KST) · **부분 완료** · Apple 검증 기준 `b206cbe`와 작업 변경분 · 원문 조회 `git show 2fac5c38:work3.md`

## 구현과 앱 소유권

- v5의 `urivf.platforms`를 도입하고 `create --platforms`, `platform add`, `platform migrate --dry-run`을 구현했다. Demo·Testbed 2·Testbed 3·Cupertino 2를 이관했다. 앱은 선택한 OS 폴더에서 직접 시작 페이지·리소스·권한 문구·설정을 편집한다. 생성 호스트와 캐시는 `.urivf/`에서 관리한다.
- Web은 `web/index.html`과 기존 PWA 설정을 쓰고 네이티브는 SDK 기본 HTML 또는 앱의 `targets.native.html`을 쓴다. 두 경로는 같은 `appEntry`를 로드한다. 앱 Rust는 기본 `backend/Cargo.toml` 또는 지정한 앱 상대 manifest에서 시작하며 Web Wasm과 Tauri가 같은 명령을 연결한다. [공통 바인딩](work2-summary.md) · [앱 manifest 판독](../../../../Urivf/sdk/tooling/cli/src/backend-project.mjs)
- SDK의 플랫폼 뷰 크레이트와 창별 등록을 연결했다. 앱의 `targets.native.windows[]`는 창별 기능과 capability의 원본이고, OS 폴더는 해당 번들의 입력이다. Android Gradle wrapper와 iOS Xcode 프로젝트의 SDK 콜백을 연결해 앱 원본에서 빌드를 시작할 수 있게 했다. iOS 기본 최소 버전은 15.0이다. [호스트 생성기](../../../../Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [Xcode 빌드 진입점](../../../../Urivf/sdk/tooling/cli/src/xcode-build.sh)

## 당시 검증

| 범위 | 기록 |
| --- | --- |
| 생성·이관·공통 Rust | 플랫폼 선택·충돌 시 사용자 파일 보존·중단 복구·딥링크 회귀 검사 4개가 통과했다. Windows 추가에 필요한 로컬 공급본이 부족한 경우 설정·폴더가 보존됐다. Web 전용 v4 앱의 `./shared/Cargo.toml`과 로컬 계산 크레이트를 유지하고 Windows를 추가해 양쪽에서 `12`, 계산식 수정 후 `18`을 반환했다. |
| Web·Windows | Testbed 3을 Edge의 `/`와 `/demo/`에서 실행해 각 범위의 서비스 워커와 canvas를 확인했다. Windows EXE·NSIS를 빌드하고 WebView2 빌드 ID `54b70a8e12e7…`, 보조 창의 뷰 호출 거부, 주 창의 Win32 EDIT·전경 표시를 확인했다. |
| Android | 산출물 수집 변경 전에 Demo의 Gradle wrapper가 상위 Tauri CLI 없이 APK를 빌드했다. Testbed 3 x86_64 Debug APK의 WebView 빌드 ID는 `da1c373d4484…`였고, 실제 EditText 입력·TextureView 전경·화면 이동 후 해제를 확인했다. |
| Linux | WSL Ubuntu에서 Testbed 3 실행 파일·DEB와 지정 리소스 바이트를 확인했다. AT-SPI가 GTK 편집기를 찾아 텍스트를 설정했으며 읽기는 `Atspi.Accessible.get_text` 호출의 인자 오류로 미확인 상태였다. |
| macOS | Xcode 27.2 환경에서 Apple Silicon Testbed 3 앱과 DMG, 앱의 plist와 네트워크 클라이언트 entitlement를 확인했다. ad hoc 서명을 검증했고 실제 AppKit 편집기에 입력한 `3794`를 XCTest에서 읽었다. |
| iOS | 생성 호스트와 이전 Xcode 출력이 없는 Demo 복사본에서 앱 소유 Xcode scheme으로 Debug 앱을 빌드해 iPhone 12(iOS 27.2.1)에 설치했다. plist의 위치·카메라·NFC·Face ID 문구와 URL scheme, 개발 서명의 NFC `TAG`를 확인했다. 같은 기기에 Testbed 3 개발 서명 Release IPA를 설치하고 UIKit 편집기에서 `3794` 입력·읽기를 확인했다. 기본 진입점 빌드 ID는 `c90a5220a781…`이다. |
| iOS USB 개발 | Mac의 루프백 Vite를 Xcode CoreDevice 유선 연결로 전달했다. iPhone에서 CSS·TypeScript 변경이 재설치 없이 반영됐다. USB 포트 종료를 포함한 CLI 회귀 검사 5개를 통과했고 Demo·Testbed 3의 `ios/` 원본도 빌드 전후 일치했다. |

## 원문 인계와 후속 변경

- 원문은 외부 `android.gradle`에서 AGP의 `SingleArtifact`를 직접 import해 Gradle 구성 중 `unable to resolve class`가 발생한다고 기록했다. 12월 4일 `67c0ddc`에서 앱 플러그인의 클래스 로더로 산출물 타입을 얻도록 변경했다. 후속 Demo Android APK 실행은 [텍스트 선택 메뉴 기록](../04/work5-summary.md#당시-검증)에 있다. [Gradle 산출물 연결](../../../../Urivf/sdk/tooling/cli/src/android.gradle)
- 원문이 인계한 Android 확인 항목은 생성 호스트 없이 Gradle 단독 빌드, 앱 리소스 변경 후 APK 반영, 일반 빌드의 Debug APK·Release AAB, v4 앱의 Kotlin 덮어쓰기 호환, Android dev와 마지막 변경분의 회귀 검증이다.
- Windows 아이콘만 변경한 재패키징, Linux AT-SPI Text 인터페이스로 읽기, Apple 시뮬레이터와 App Store 배포는 당시 미검증으로 기록했다.
