`    # Urivf 다음 버전 계획

    검토 기준은 2026-12-09 KST, UrivfLab `121dd08`과 현재 작업 트리다. 설치 앱의 기준 버전은 Core 0.17.0, SDK 0.21.0이다. 비교 대상은 Flutter stable 3.50.2(Dart 3.14.2)와 Tauri 2.13.0이다. Flutter는  `위젯을 만들고 시험하는 경험과 프레임 처리의 기준으로, Urivf가 이미 사용하는 Tauri는 호스트 기능을 앱에 노출하고 배포하는 기준으로 삼았다. 이번 검토는 소스·잠금 파일·공식 배포본과 기존 측정 기록을 사용했다. 아래 성능 목표는 다음 버전의 **채택 제안값**이다. [Flutter 배포 목록](https://storage.googleapis.com/flutter_infra_release/releases/releases_windows.json) · [Flutter 3.50 변경 내역](https://docs.flutter.dev/release/release-notes/release-notes-3.50.0) · [Tauri 릴리스 목록](https://v2.tauri.app/release/)

## 무엇부터 할 것인가

**첫 작업은 화면 폭을 바꿀 때와 앱을 처음 열 때 사용자가 기다리는 시간을 줄이는 것이다.** Galaxy S25의 특정 그리드는 이미 100 FPS 채택 기준을 넘었다. 반면 폭 변경에서는 JS가 Rust 결과를 기다리거나 적용하는 비용이 컸고, 일반 앱은 첫 화면에서 쓰지 않는 자산까지 기다릴 수 있다. 두 경로 모두 현재 SDK에서 수정할 지점이 보인다. 기능 측면에서는 기존 위젯에 실제 Android 뒤로 가기 제스처를 연결하고, 앱 작성자가 입력·전환을 직접 시험할 수 있게 하는 편이 효과가 크다.

| 우선순위 | 다음 버전 작업 | 사용자가 얻는 변화 | 적용 순서 |
| --- | --- | --- | --- |
| P0 | 1. 레이아웃 왕복과 프레임 진단 | 창 크기 변경·회전 시 대기가 줄고, 느린 프레임의 원인을 앱에서 구분할 수 있다. | 현재 의존성에서 먼저 비교한다. |
| P0 | 2. 첫 화면 자산과 지연 로딩 | 에셋이 많은 앱도 첫 화면에 필요한 파일부터 열 수 있다. | 1의 시간 계측을 공유한다. |
| P0 | 3. 호스트·프런트엔드 의존성 갱신 | 새 앱과 기존 앱이 같은 조합의 Tauri·React·Vite로 빌드된다. | 버전 선언 정리는 바로 시작하고 성능 변경과 별도 변경분으로 적용한다. |
| P1 | 4. 공개 위젯 테스트 도구와 Android 예측 뒤로 가기 | 앱 개발자가 취소·완료를 자동화하고 사용자는 손가락 위치에 맞는 전환을 본다. | 테스트 도구의 첫 소비자로 뒤로 가기를 사용한다. |
| P1 | 5. 외부 플러그인 등록과 파일 내보내기 | 앱이 SDK 생성기를 수정하지 않고 호스트 기능을 추가한다. | 3의 Tauri 조합에서 데스크톱 기능 하나를 끝까지 연결한다. |
| P1 | 6. 플랫폼 뷰 정렬과 접근성 인수 | 네이티브 편집기가 스크롤을 따라가며 IME·화면 읽기 포커스가 올바른 요소에 남는다. | Android와 Apple의 미확인 조건을 나누어 인수한다. |

**Android 에뮬레이터는 이미 만들어 둔 Pixel 5 AVD를 사용한다.** 검증용 에뮬레이터를 새로 생성하지 않고, 아래 모든 Android 측정·인수를 이 기기에서 실행한다. 기록에는 에뮬레이터 시리얼과 API 레벨을 함께 남긴다.

**이미 갖춘 기능도 우선순위에 반영했다.** Flutter 3.50 변경 내역의 스크롤 물리 갱신은 Urivf에도 `ScrollPhysics.shouldUpdate`와 `Scrollable` 호출부가 있고, 소프트 하이픈은 문단 조판부터 CanvasKit 재생까지 연결돼 있다. 초기 이식 도구는 동결되어 있으므로 후속 차이는 해당 제품 모듈에서 대조한다. Tauri 쪽도 다중 창과 창별 권한은 Testbed 3이 이미 사용한다. 2.13에서 추가된 WebView별 저장소 프로필은 계정별 쿠키·저장소 분리가 필요한 앱이 생길 때 노출할 후보다. [스크롤 물리](Urivf/src/framework/widgets/scroll-physics.ts) · [Scrollable 적용](Urivf/src/framework/widgets/scrollable.ts) · [문단 조판](Urivf/engine/skia-web/src/library.ts) · [변환 도구의 현재 역할](tools/Urivf.FrameworkToTypeScript/README.md) · [Testbed 3 창 설정](sample/urivf-testbed-app-3/package.json) · [Tauri 2.13 변경 내역](https://v2.tauri.app/release/tauri/v2.13.0/)

## 1. 레이아웃 성능과 프레임 진단

Urivf는 브라우저에서 Rust 레이아웃을 Wasm으로 호출하고, Tauri WebView에서는 같은 엔진을 앱 바이너리에 링크해 IPC로 호출한다. 그리기는 양쪽 모두 CanvasKit/Ganesh가 담당한다. 현재 프레임 예약은 지원하는 연속 Sliver가 둘 이상이고 그중 Grid가 있을 때 시작한다. 새 자식의 측정이나 별도의 Box 트리 반영이 필요한 장면에는 다른 비용이 생긴다. Flutter의 성능 오버레이와 DevTools에 대응하는 Urivf의 출발점은 이미 있는 build/layout/paint 오버레이와 호스트 호출 계수기다. Web 장면 측정기는 서비스하는 JS 번들의 문자열을 바꿔 관측자를 연결하므로, 번들러가 바뀌면 같은 측정이 깨질 수 있다. [프레임 예약 조건](Urivf/src/framework/rendering/taffy-scroll-frame.ts) · [호스트 계측](Urivf/sdk/src/backends/taffy-bytes.ts) · [오버레이](Urivf/src/framework/widgets/app-diagnostics.ts) · [Web 측정기](Urivf/tests/taffy-scenes.mjs) · [Flutter 성능 프로파일링](https://docs.flutter.dev/perf/ui-performance)

| 기존 관측 | 결과 | 다음 판단에 쓰는 범위 |
| --- | --- | --- |
| 12월 5일 이관 기록, 폭 변경 8회 | Grid layout p95가 TS → Taffy에서 Web 8.36 → 19.94 ms, Android 에뮬레이터 21.1 → 190.7 ms였다. Android 네 장면의 별도 추적에서 Rust 계산은 5.54~14.4 ms, WebView의 Box 결과 반영은 79.1~142 ms였다. | 폭 변경 시 호출 수와 JS 결과 반영을 우선 분석할 근거다. [이관 측정](history/26/12/05/work-summary.md) |
| 12월 6일, S25 ARM64 Release, 120 Hz, 동일 APK·동일 Elevation 그리드 | 개별 호출 → 프레임 예약에서 WebView 합성 FPS 중앙값 35.56 → 115.56, 합성 간격 p95 41.25 → 9.76 ms, 재측정 없는 프레임의 왕복 p95 33 → 1회였다. | 이 장면은 회귀 기준으로 쓴다. 화면 표시 FPS와 합성 제출 FPS는 측정 지점이 다르다. [실기기 조건과 결과](history/26/12/06/work2-summary.md) |

- **구현** — 기존 관측자에 뷰·프레임 식별자를 연결해 layout 대기, IPC 횟수·바이트, 결과 반영, paint·제출을 한 프레임에서 읽게 한다. 진단을 켠 경우에만 수집한다. 이어 Testbed 3의 폭 변경에서 따로 전송되는 트리 변경과 결과 승인을 찾아 같은 초안에 묶는다. Flutter식 자식 생성·사용자 delegate 호출 순서와 마지막 확정 좌표의 hit test·semantics를 보존한다. [관측자 계약](Urivf/src/framework/widgets/app-diagnostics-data.ts) · [레이아웃 초안](Urivf/src/framework/rendering/layout-context.ts) · [Box 트리](Urivf/src/framework/rendering/taffy-tree.ts)
- **채택 기준** — 같은 Testbed 3 콘텐츠로 현재판과 후보판을 같은 Web 브라우저·Android 호스트에서 각각 비교한다. 3열↔6열 변경 8회의 layout p95를 병목이 확인된 대상에서 20% 이상 줄이고, 타일 좌표·접근성 순서가 일치해야 한다. S25 Elevation은 기존 방식대로 예열 1회와 드래그 5회에서 합성 FPS 중앙값 ≥100, 재측정 없는 프레임의 왕복 p95 ≤1회를 유지한다. Flutter와 직접 수치를 비교할 때는 같은 기기·폰트·타일·입력으로 대응 화면을 만들고 양쪽에서 공통으로 관측 가능한 표시 간격을 사용한다. [Android 측정기](Urivf/tests/android-webview-scroll.mjs)

## 2. 첫 화면과 자산 규모

Flutter 앱은 번들 자산을 키로 요청할 수 있다. Urivf의 공식 자산 선언은 이미지·폰트를 받고 최대 64개다. SDK는 CanvasKit 로드, 렌더러 모듈 import, 선택한 자산 읽기를 동시에 시작하지만 세 가지가 모두 끝나야 렌더러를 연다. 앱이 초기 자산을 지정하지 않으면 전체 매니페스트가 선택된다. Testbed 3은 이미 폰트만 선택하므로 이미지 지연 로딩의 효과는 기본 생성 앱에서도 따로 봐야 한다. 이전 Testbed 2에서 문서 시작→첫 프레임 관측이 Android 에뮬레이터 2.73 → 5.90초로 늘었지만 그 수치만으로 자산 읽기에 시간을 귀속할 수 없다. [자산 선언과 제한](Urivf/sdk/tooling/contracts/src/app-assets.cjs) · [SDK 시작 순서](Urivf/sdk/src/frontend/dom/application.ts) · [자산 읽기](Urivf/sdk/src/backends/browser/services.ts) · [Testbed 3 진입점](sample/urivf-testbed-app-3/src/index.tsx) · [Flutter 자산 로딩](https://docs.flutter.dev/ui/assets/assets-and-images)

- **구현** — 전체 카탈로그와 첫 프레임에 필요한 자산 집합을 분리한다. 기본 폰트와 앱이 명시한 초기 자산을 먼저 준비하고 나머지 이미지는 기존 해상도 변형·이미지 캐시를 거쳐 첫 사용 시 해시를 확인한다. 명시적 초기 자산을 쓰는 기존 앱의 준비 완료 시점과 오류 처리를 유지한다. 64개 제한은 빌드·런타임 양쪽에서 고치고, 개별 파일·동시 읽기·메모리 예산은 별도로 둔다. [이미지 매니페스트](Urivf/sdk/src/runtime/image-loading.ts) · [자산 검증과 수명](Urivf/sdk/src/runtime/assets.ts)
- **채택 기준** — 생성 앱에 이미지 100개와 초기 폰트를 선언해 Web과 Android Release에서 같은 첫 화면을 연다. 첫 화면에 쓰지 않은 이미지의 SDK 선행 읽기가 0건이고 다른 화면의 이미지는 첫 사용 시 표시돼야 한다. 차가운 시작 5회의 첫 콘텐츠 프레임 중앙값, 전송 바이트, 첫 입력 처리 시간을 함께 기록한다. PWA 설치용 사전 캐시 요청은 SDK의 시작 요청과 구분한다. 첫 화면과 지연 이미지의 오류·재시도, 오프라인 재방문도 확인한다.

## 3. 라이브러리와 공급 구조

아래 현재값은 선언과 루트·Testbed 3의 npm 잠금 파일, 해당 Rust 작업공간의 Cargo 잠금 파일을 대조한 값이다. 후보는 12월 9일 조회한 공식 레지스트리 기준이다. 각 묶음은 별도로 채택할 수 있다. [루트 선언](package.json) · [앱 잠금 파일](sample/urivf-testbed-app-3/package-lock.json) · [플랫폼 Cargo 선언](Urivf/platform/Cargo.toml) · [Web Cargo 선언](Urivf/platform/web/Cargo.toml)

| 묶음 | 현재 → 후보 | 권장 작업과 채택 조건 |
| --- | --- | --- |
| Tauri 호스트 | Rust 2.12.7, JS API 2.12.5, npm CLI 2.12.6 → 각각 2.13.0. tauri-build 2.7.6, tauri-plugin 2.7.4 → 각각 2.8.0 | 우선 갱신한다. 파일 플러그인 fs 2.7.1 → 2.8.0, dialog 2.8.4 → 2.9.0은 파일 선택·취소까지 확인한다. 새 호스트의 Taffy 바이너리 응답과 창별 권한을 대조한다. [Tauri 공식 버전표](https://v2.tauri.app/release/) |
| React·Vite | React/DOM 19.2.0 → 19.3.1, Vite 8.3.8 → 8.4.2. plugin-react 6.3.1 유지 | SDK peer, 템플릿, 기존 앱 공급을 함께 갱신한다. Urivf가 치환하는 HMR 문자열 6개는 두 Vite npm 배포본에 각각 한 번씩 있었다. 다음 검증은 소켓 재연결·위젯 상태 유지·재시작 시 이전 세션 해제다. [HMR 구현](Urivf/sdk/tooling/vite/src/dev-updates.mjs) · [React 배포본](https://registry.npmjs.org/react/19.3.1) · [Vite 배포본](https://registry.npmjs.org/vite/8.4.2) |
| Rust ↔ Wasm | Web·바인딩 crate/CLI 0.2.128 → 0.2.130, js-sys/web-sys 0.3.105 → 0.3.107 | 생성기와 CLI 도구 버전을 동시에 맞추고 기본 Wasm·앱별 Wasm·타입 선언을 재생성한다. Testbed 3의 **native** lock에 이미 있는 0.2.130과 Web 공급본의 버전은 따로 확인한다. [공급 계약](Urivf/sdk/tooling/contracts/src/backend-supply.mjs) · [wasm-bindgen](https://crates.io/api/v1/crates/wasm-bindgen/0.2.130) · [web-sys](https://crates.io/api/v1/crates/web-sys/0.3.107) |
| Specta 생성기 | specta rc.28 → rc.29, tauri-specta rc.29 → rc.30, specta-typescript 0.0.15 → 0.0.16 | **Tauri 갱신 뒤 선택 적용.** tauri-specta rc.30은 specta rc.29와 Tauri 2.13 계열 이상을 요구한다. 생성된 TS·Rust의 인자, 오류, 바이너리 응답이 설치 앱과 일치할 때 채택한다. [rc.30 의존성](https://crates.io/api/v1/crates/tauri-specta/2.0.0-rc.30/dependencies) |
| CanvasKit·선택형 네이티브 전경 | canvaskit-wasm 0.42.0은 조회한 최신판. 전경용 skia-safe 0.99.0 → 검토 후보 0.158.0 | 공용 CanvasKit은 유지한다. 로더가 버전·Wasm 메모리 섹션 위치·파생 JS/Wasm 해시에 의존한다. 전경은 별도 작업으로 분리하고 대상별 사전 빌드와 픽셀 포맷·클립·블러 결과가 맞을 때 갱신한다. [로더](Urivf/sdk/src/backends/browser/canvaskit-loader.ts) · [전경 공급표](packages/skia-foreground/urivf/supply.json) · [CanvasKit 배포본](https://registry.npmjs.org/canvaskit-wasm/0.42.0) · [skia-safe](https://crates.io/api/v1/crates/skia-safe/0.158.0) |
| TypeScript·Node | JS 컴파일러 API 6.0.2, 네이티브 tsc 7.0.2 유지. Node 24.x 지원, 26 LTS는 추가 후보 | TS는 AST 변환기와 앱 컴파일러 역할을 구분해 고정했다. Node는 루트의 `>=24.3.0`과 CLI/Vite의 `>=24.3.0 <25` 표기를 먼저 일치시키고, 26에서도 생성·dev·pack을 통과한 뒤 지원 범위를 넓힌다. [컴파일러 선택](Urivf/sdk/tooling/contracts/src/typescript-compiler.cjs) · [CLI 지원 범위](Urivf/sdk/tooling/cli/package.json) · [Node 지원 일정](https://github.com/nodejs/Release/blob/main/schedule.json) |

**구조 변경의 단위는 설치 앱에 실제 공급되는 버전 조합이다.** 현재 호스트 생성기, CLI 탐색기, 앱 템플릿, 기존 앱을 갱신하는 supply가 버전을 각자 갖고 있다. 도구용 계약 패키지에 버전 원본을 두고 생성기가 이를 읽게 한다. 정적 npm/Cargo 선언과 잠금 파일은 패키지 매니저가 읽는 형식을 유지하고 원본과 일치하는지만 검사한다. 한 묶음마다 새로 만든 앱과 기존 v5 앱에 같은 공급본을 넣어 Web·Windows Release, Android ARM64의 해당 경로를 확인한다. 실패한 묶음은 선언·잠금·생성물까지 함께 되돌릴 수 있도록 변경분을 나눈다. [호스트 생성](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [CLI 버전 탐색](Urivf/sdk/tooling/cli/src/tauri-platforms.mjs) · [기존 앱 공급](Urivf/sdk/tooling/cli/src/supply-runner.mjs) · [앱 템플릿](Urivf/sdk/tooling/cli/templates/urivf-app/package.json.template)

## 4. 위젯 테스트와 Android 예측 뒤로 가기

Flutter는 설치한 SDK에서 위젯을 올리고 시간을 진행시키며 요소를 찾는 테스트 API를 제공한다. Urivf의 Cupertino 테스트는 스케줄러·BuildOwner·입력을 직접 조립하고 저장소 상대 경로에서 Taffy 세션을 가져온다. 별도 앱이 재사용할 공개 도구가 부족하다. 실제 기능의 예로 Core는 이미 뒤로 가기의 시작·진행·취소·완료를 처리하고 Material에는 대응 전환이 있다. 현재 Android 어댑터는 Tauri의 버튼 완료 이벤트를 받아 `popRoute`를 보내므로 OS 제스처 진행률을 이 경로로 전달할 수 없다. [Flutter 위젯 테스트](https://docs.flutter.dev/cookbook/testing/widget/introduction) · [Urivf Cupertino 테스트](packages/cupertino/test/action-sheet.test.mjs) · [Android 어댑터](Urivf/sdk/src/backends/tauri-android-back.ts) · [SDK 메시지](Urivf/sdk/src/backends/browser/platform-messages.ts) · [Core 제스처 처리](Urivf/src/services/binding.ts) · [Flutter 예측 뒤로 가기](https://docs.flutter.dev/release/breaking-changes/android-predictive-back)

- 테스트 전용 패키지에 위젯 마운트, 가상 시계로 프레임 진행, 키·semantics로 요소 찾기, 터치·키 입력, 비동기 레이아웃 게시 대기를 제공한다. 기존 Cupertino 테스트 하나와 새 앱의 팝업 닫기 테스트를 이 API로 작성해 저장소 내부 import가 0개인지 확인한다.
- Android 호스트에서 지원 OS의 제스처 단계를 현재 뷰 소유자와 Core에 전달한다. 사전에 route의 pop 가능 여부를 반영하고, IME·선택 메뉴가 뒤로 가기를 소비하는 순서와 기존 버튼 경로를 유지한다. 채택 기준은 실제 Android에서 반쯤 밀고 취소하면 같은 route·입력값·포커스가 남고, 완료하면 한 번만 pop되는 것이다. [Material 전환](packages/material/src/predictive-back-page-transitions-builder.ts) · [선택 메뉴의 Back 처리](Urivf/platform/android/src/main/java/dev/urivf/platform/TextSelectionController.kt)

## 5. 외부 Tauri 플러그인과 파일 내보내기

Urivf에는 이미 공통 Rust 명령, 플랫폼별 adapter/crate, 창별 capability가 있다. 위치·알림·파일 등 내장 서비스는 호스트 생성기의 플러그인 목록에서 Cargo 의존성·초기화·권한으로 변환된다. 반면 일반 `urivf.package/v1` 구현 선언은 adapter/crate만 받는다. Tauri에서 가능한 외부 플러그인의 초기화와 창 권한을 독립 패키지에서 묶어 제공하기 어렵다. 구체적으로 SDK 파일 API는 선택과 범위 읽기를 제공하지만, 사용자가 고른 위치로 내보내는 공용 API가 없다. [패키지 해석](Urivf/sdk/tooling/contracts/src/feature-packages.mjs) · [내장 플러그인과 권한](Urivf/sdk/tooling/cli/src/tauri-device-host.mjs) · [SDK 파일 API](Urivf/sdk/src/devices.ts) · [Tauri 플러그인 개발](https://v2.tauri.app/develop/plugins/)

- 기존 혼합 TS/Rust 패키지 템플릿에서 지원 OS, 정해진 Rust 등록 진입점, 필요한 권한 식별자를 선언할 수 있게 한다. 사용 권한은 앱의 창 설정에서 명시적으로 선택한다. 첫 소비자는 데스크톱 파일 내보내기로 정해 Tauri의 저장 대화상자와 파일 쓰기를 사용한다. Web 어댑터는 브라우저 다운로드로 제공하며 완료 결과는 브라우저가 관측할 수 있는 범위로 정의한다. [Tauri 창별 권한](https://v2.tauri.app/security/capabilities/) · [저장 대화상자](https://v2.tauri.app/plugin/dialog/) · [파일 쓰기](https://v2.tauri.app/plugin/file-system/)
- **채택 기준** — 독립 앱에서 패키지를 설치하고 일반 CLI로 다시 빌드하면 Windows 주 창은 선택한 파일에 바이트를 저장하고 권한이 없는 보조 창은 호출이 거부된다. 취소하면 파일이 생성되지 않아야 한다. 패키지 제거 후 호스트를 다시 생성하면 등록·권한도 사라져야 한다. Web은 내려받은 파일 내용으로 확인한다.

## 6. 플랫폼 뷰·접근성과 릴리스 인수

Android 플랫폼 뷰는 이미 직접 포트와 translation으로 좌표를 전달한다. 12월 4일 에뮬레이터의 빠른 드래그에서는 위치 오차 p95가 24.0 → 11.2 논리 픽셀로 개선됐고 해당 변경의 S25 재확인은 남았다. Apple에서는 이전 SDK로 네이티브 편집기·한글 입력을 확인했지만, 이후 Taffy 이관본은 macOS·iOS의 Rust 검사까지만 기록됐다. 입력 브리지 구현, 앱 링크, 실기기 입력, 보조 기술의 실제 발화는 각각 다른 증거다. [Android 좌표 측정](history/26/12/04/android-platform-view-backdrop.md) · [이전 Apple 앱 인수](history/26/12/03/work3-summary.md) · [Taffy 플랫폼별 기록](history/26/12/05/work-summary.md) · [Flutter 접근성 검사](https://docs.flutter.dev/ui/accessibility/accessibility-testing)

- S25와 기존 Android 에뮬레이터에서 Testbed 3의 같은 편집기를 같은 속도로 스크롤한다. Web 도형과 편집기 사이의 위치 오차 p95·최대, 탭 전달 횟수, IME 포커스를 기록한다. 오차가 남으면 WebView 장면의 제출 세대와 네이티브 위치 적용 세대를 맞추는 경로부터 수정한다.
- 현재 공급본으로 macOS·iOS 앱을 링크하고 iPhone에서 한글 조합 중 회전·모달 복귀를 확인한다. Android TalkBack과 iOS VoiceOver에서 레이블·탐색 순서·모달 종료 후 포커스를 직접 확인한다. 각 결과에는 기기·OS·빌드 모드와 관측한 동작을 남긴다. Apple 장비가 없는 시점에는 해당 행을 미확인으로 표시한다. [DOM 입력·semantics 게시](Urivf/sdk/src/backends/browser/interaction.ts)

**릴리스 결정** — 우선 P0 세 항목을 한 설치 SDK에서 통합한다. 일정상 P1을 하나만 넣을 수 있으면 앱 개발자와 Android 사용자가 모두 결과를 확인할 수 있는 4번을 택한다. 대형 렌더러 교체와 전체 Flutter 위젯 재이식은 이번 근거로 우선순위를 높일 이유가 작다. 성능 비교에서는 빌드 ID·기기·장면·단위와 전후값을 한 표에 기록하고, 각 테스트는 저장소 기준인 20분 안에서 실행한다.

## 구현 및 인수 기록

2026-12-09 KST 기준. 아래 결과의 Android Release 계측본은 일시적으로 WebView 디버깅을 켜서 측정했다.

| 항목 | 구현과 확인한 동작 | 남은 인수 조건 |
| --- | --- | --- |
| 1. 레이아웃과 진단 | 뷰·프레임별 layout 대기와 Taffy 요청·응답 크기, 결과 반영, paint·제출을 공개 프레임 버퍼로 수집한다. 첫 폭에서 실측한 제목을 프레임 재개 요청에 함께 넣고 이후 두 폭의 정책·제목 크기를 재사용한다. 3열·6열 타일 좌표는 개별 레이아웃 경로와 일치했고 Android 시맨틱 레이블 순서도 두 빌드에서 같았다. | Web에서 폭 변경 layout p95의 20% 감소 기준 미달. Android는 동일 부하 기준의 A/B 미확인. |
| 2. 시작 자산 | 새 앱에서 이미지 100개와 폰트 1개를 선언했다. Web과 Android Release에서 각각 냉간 시작 5회 동안 SDK의 이미지 선행 요청은 0건이었다. Android에서는 첫 사용에 이미지 1개를 읽어 표시했다. Web에서 초기 폰트 HTTP 503 뒤 새로 고침 복구, 지연 이미지 503 뒤 재시도, PWA 사전 캐시 100건과 오프라인 이미지 표시를 확인했다. | 통과. |
| 3. 의존성 공급 | Tauri·React·Vite·Wasm 바인딩·Specta 후보 버전을 적용하고 생성기와 잠금 파일 일치 검사를 추가했다. 기존 Cupertino 앱에서 위젯 변경과 소켓 재연결 뒤 카운터가 유지됐고, Vite 설정 재시작 때 이전 앱 세션 해제를 확인했다. 독립 앱의 Web·Windows Release와 Testbed 3의 Android Release를 빌드했다. | Apple 링크 검증 대기. Node 26과 선택형 Skia는 별도 후보. |
| 4. 위젯 테스트와 예측 뒤로 가기 | 설치한 생성 앱의 팝업 테스트와 공개 도구를 쓰는 Cupertino 시트·Material 페이지 테스트 통과. Android 17 API 37 x64 에뮬레이터에서 `start → progress → cancel` 뒤 Core widgets가 남았고, `start → progress → commit` 뒤 Host services로 한 단계 돌아왔다. 편집기 모달에서 첫 Back이 IME를 닫았고, 이후 취소 제스처로 입력값과 모달이 남았다. Material 위젯 테스트에서 편집기 값·포커스 유지와 1회 pop을 확인했다. | S25의 OS 진행 이벤트와 실제 선택 메뉴 우선순위 미확인. |
| 5. 외부 플러그인과 내보내기 | 생성 앱을 일반 CLI로 빌드했다. Windows 저장 대화상자에서 선택한 파일과 Web에서 내려받은 파일이 각각 원본 13바이트와 일치했다. Windows에서 취소 후 파일 미생성, 보조 창 Tauri 권한 거부, 패키지 제거 후 Cargo 등록과 창 권한 제거를 확인했다. | 통과. |
| 6. 플랫폼 뷰와 접근성 | Android UI에서 적용한 배치만 프런트엔드가 확정하고, ACK보다 먼저 도착한 터치는 해당 프레임의 위치로 검증한다. API 37에서 WebView 연결을 복구하는 경로를 추가했다. 두 Android 호스트에서 배치 오차를 측정했고 S25와 API 33 에뮬레이터에서 각 1회 탭 전달과 IME 표시를 확인했다. API 37에서 TalkBack 서비스를 실행해 접근성 트리의 모달 열기와 네이티브 편집기 레이블을 확인했다. | TalkBack 실제 발화·탐색 순서·모달 종료 포커스, macOS·iOS 링크 및 iPhone 한글 조합·VoiceOver 미확인. Windows 작업 환경에서 Apple 장비를 확보하지 못했다. |

### 재현 수치

| 장면과 관측 환경 | 비교 전 | 후보 및 관측 결과 |
| --- | --- | --- |
| Testbed 3 Elevation, Chromium/Windows, 428 ↔ 508 논리 px, 8회 폭 변경 layout p95 | `db3a1950…` 22.72 ms | `f3dfbfe0…` 26.71 ms. 같은 후보의 재측정은 38.98 ms와 다른 빌드가 끝난 뒤 30.17 ms였다. |
| Testbed 3 Elevation, Android 17 API 37 x64, 428 ↔ 508 논리 px, 8회 폭 변경 layout p95 | 중간 빌드 `83868cc1…` 499.0 ms | `2c264983…` 1,017.6 ms. 빌드 종료 뒤 재측정에서는 368.9 ms였다. 첫 폭 변경은 두 빌드 모두 101회 IPC였다. 두 번째 폭 변경부터 후보는 매회 4회였다. 호스트 부하가 달라 20% 개선의 채택 근거로 쓰기 어렵다. |
| Testbed 3 Elevation, Galaxy S25 ARM64 Release, 1080 × 2340, 120 Hz, 650 ms 드래그 예열 1회와 본측정 5회 | 12월 6일 합성 FPS 중앙값 115.56, 재측정 없는 프레임의 IPC p95 1회 | `83868cc1…` 113.33 FPS, IPC p95 1회, 추가 응답 파일 요청 0회. |
| 독립 앱 첫 화면, Chromium/Windows Web Release, 이미지 100개·폰트 1개 | — | `619f895d…` 첫 제출 중앙값 687.12 ms, 초기 자산 10,414,588바이트, 첫 제출까지 브라우저 전송 24,188,599바이트. 재시도 입력에서 지연 이미지 표시까지 45.18 ms. |
| 독립 앱 첫 화면, Android 17 API 37 x64 Release, 동일 자산 | — | `c962c52f…` 프로세스 재시작 5회에서 첫 제출 중앙값 2,426.20 ms. 번들에서 처음 읽은 자산 10,414,588바이트. 입력에서 지연 이미지 표시까지 120.90 ms. |
| Testbed 3 Interleaved layers, 280 물리 px / 320 ms, 화면 녹화에서 검출한 이동 프레임 | — | S25 `83868cc1…` 위치 오차 p95·최대 2.67·2.67 논리 px, 108프레임. API 33 x64 `83868cc1…` 0.73·0.73 논리 px, 16프레임. API 37 x64 `2c264983…` 0.73·0.73 논리 px, 16프레임. |

자동 회귀 검증은 90개 통과했고 macOS 전용 iOS 유선 중계 테스트는 Windows에서 건너뛰었다.

Testbed 3 프런트엔드 `2c264983…`의 일반 Release APK도 빌드했다. x64 APK SHA-256은 `a5465cd8…`, ARM64는 `4c8e3ca0…`이다. 실기기 사용을 재개한 이후 검증은 에뮬레이터에서 진행했다. S25에 설치했던 계측용 APK는 실기기에 남아 있다.

### 중간 마무리

**PAUSED / PARTIAL** · 2026-12-09 KST. 변경분을 작업 트리에 보존했다.

| 항목 | 이번에 확인한 결과 | 남은 작업 |
| --- | --- | --- |
| 1. 폭 변경 | 등록된 타일에서도 같은 폭과 정책을 가진 형제의 텍스트 측정 순서를 재사용하도록 변경했다. 텍스트 크기가 달라지면 다음 측정은 Rust에 요청하고, 일부 자식만 측정한 순서는 재사용 후보에서 제외한다. Core 회귀 70개가 통과했다. Chromium과 API 37 에뮬레이터의 428↔508 px 측정기에 동일 콘텐츠와 시맨틱 순서 확인을 추가했고, Android에서는 실제 18개 타일 좌표도 수집한다. | 기준 커밋 `ed31daa`와 최적화판을 각각 빌드했다. 동일 부하의 A/B 측정과 layout p95 20% 감소 판정이 남았다. |
| 3. 공급 | 기존 Testbed 3의 최적화판 Web Release와 Android x64 Release를 빌드했다. | 이번 Windows Release 재빌드는 중간 마무리 요청으로 중단했다. 앞서 독립 소비자 앱에서 확인한 Windows 저장·취소·창 권한 검증은 위에 기록돼 있다. |
| 4. 선택 메뉴 뒤로 가기 | API 37 Release `2c264983…`에서 버튼을 누르면 IME, 선택 메뉴, 모달이 차례로 닫혔다. 선택 메뉴에서 가장자리 제스처를 시작하면 메뉴와 IME가 사라지고 같은 제스처가 모달까지 닫는 경우를 재현했다. 제스처의 최초 선택 메뉴 상태를 유지하는 Android 코드와 WebView 초기 연결 보완을 적용했다. | 최신 Kotlin을 포함한 APK 빌드와 실제 가장자리 취소·완료 재검증이 남았다. |
| 6. TalkBack 및 Apple | API 37 에뮬레이터의 TalkBack 17에서 음성 출력을 확인했다. `Open modal`을 활성화한 뒤 제목, 입력란, 닫기 버튼 순으로 탐색했다. 닫기 버튼을 활성화하면 `Open modal` 대신 WebView 전체로 접근성 포커스가 돌아가는 것을 확인했다. | 모달을 연 요소로 포커스를 복원하는 수정과 재검증이 남았다. macOS·iOS 링크, iPhone 입력·회전·VoiceOver는 미확인이다. |

중간 빌드의 8회 폭 변경 layout p95는 Chromium `f3dfbfe0…`에서 24.36 ms, 동일 장면의 API 37 x64 Release `2c264983…`에서 337.80 ms였다. 이 수치는 최적화 전 중간판의 기록이다. 짝지어 측정할 빌드 ID는 기준 Web `6d5f3691…`, Android `b2840aa2…`와 후보 Web `319b02dd…`, Android `9a88e6f5…`이다. 후보 x64 APK의 SHA-256은 `f427f7b2…`이며, 이후 변경한 선택 메뉴 코드는 이 APK에 들어가기 전이다.

재개 시 `Urivf/tests/taffy-scenes.mjs <Web Release 디렉터리> grid`와 `Urivf/tests/taffy-android-scene.mjs <에뮬레이터 시리얼> elevation`으로 각각 8회 폭 변경을 비교한다. 이후 선택 메뉴가 열린 상태의 제스처와 TalkBack 모달 종료 포커스를 인수한다. Android 검증은 에뮬레이터에서 진행했다.

### Windows 배포 수정과 중간 마무리

**PAUSED / PARTIAL** · 2026-12-09 23:39 KST. 변경분은 커밋 없이 작업 트리에 보존했다.

| 항목 | 확인한 결과 | 남은 인수 조건 |
| --- | --- | --- |
| 3. Windows 배포 | 검증된 SDK 재사용에 전역 `wasm-bindgen`이 필요 없도록 했다. SDK를 다시 생성할 때는 `0.2.130`을 사용한다. Windows에서 빌드 폴더 이동이 잠기면 원래 산출물이 복구된 경우에만 재시도한다. `npm run deploy "--" --target windows --app Testbed3 --mode release --no-launch`로 실행 파일과 NSIS 설치 프로그램을 생성했다. 매니페스트의 SHA-256과 실제 파일을 대조하고 실행 파일에서 `Launched Urivf Testbed 3` 창을 확인했다. | Windows 확인 빌드 `00f795e4…`는 아래의 최신 레이아웃·포커스 변경 전에 생성했다. 설치 프로그램 실행과 최신 트리의 Windows 재배포는 미확인이다. |
| 1. 폭 변경 | 동일 정책·크기의 문단을 실제 순서대로 측정한 뒤 Rust가 발급한 형제 타일 좌표를 다음 요청에 묶어 검증하게 했다. 최적화판 Web Release `236ec1fa…`를 빌드했다. 기준 `ed31daa`도 별도 작업 트리에서 Web `6d5f3691…`와 Android x64 `b2840aa2…`를 빌드했다. | 빌드 부하가 없는 상태의 8회 A/B 비교와 20% 기준 판정, 후보의 실제 타일 좌표·시맨틱 순서 비교가 남았다. |
| 4. 선택 메뉴 뒤로 가기 | API 37 x64 에뮬레이터의 `9a88e6f5…`에서 텍스트 선택 메뉴와 IME가 열린 상태로 가장자리를 밀면 첫 제스처가 모달까지 닫는 것을 재현했다. 시작 시점의 메뉴 처리권을 유지하는 최신 Kotlin은 Release 컴파일을 통과했다. | 중지 시점의 게시 매니페스트에는 기존 `9a88e6f5…` APK가 남아 있다. 최신 APK 패키징·설치와 선택 메뉴 우선순위, 취소 시 값·포커스 유지, 완료 시 1회 pop 재검증이 남았다. |
| 6. 모달 종료 포커스 | 모달을 연 시맨틱 컨트롤로 돌아가는 DOM 동작을 추가했다. 단일·중첩 모달을 다루는 Chromium 회귀 테스트는 통과했다. 실제 Testbed 3 Web `236ec1fa…`에서 `Platform views → Open modal → Close modal`을 시맨틱 버튼으로 실행하면 이전 화면은 복원되지만 활성 DOM 요소는 `body`에 머물렀다. 이때 문서에는 포커스가 있었고 `Open modal`도 다시 표시됐다. | 실제 Testbed에서 모달이 표시되기 전의 시맨틱 갱신과 시작 버튼 ID의 수명을 추적한다. 수정 후 TalkBack 17의 포커스 복원을 확인한다. macOS·iOS 링크, iPhone 한글 조합·회전·VoiceOver 검증에는 Apple 환경이 필요하다. |

자동 회귀 검증은 102개 통과했고 macOS 전용 iOS 유선 중계 테스트 1개는 Windows에서 건너뛰었다. 배포 산출물은 `sample/urivf-testbed-app-3/.urivf/tauri/windows-x64/`에 있으며 실행 파일 SHA-256은 `f5fd79ce…`, 설치 프로그램은 `3ed2fd90…`이다. 이 작업의 Android 검증에는 임시 에뮬레이터 `emulator-5556`을 사용했다.
