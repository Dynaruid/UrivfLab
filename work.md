# Urivf 엔진 C++ → Rust 전환 계획

검토 기준은 2026-12-02, 커밋 `108de1c`다. 소스와 빌드 경로 검토를 마쳤고 구현과 실행 검증은 착수 전이다.

## 검토 결과와 전환 범위

**전환 대상은 `Urivf/engine`의 자체 C++ 26개 파일이다.** 구현 파일 4개, 헤더 20개, 구현을 포함하는 `.inc` 2개다. 같은 디렉터리에 있는 Android 입력 Java 2개는 별도다. [헬퍼 목록](Urivf/engine/vendor/helper-sources.json)은 28개 원본을 이전 경로에 대응시키며, 현재 체크아웃에는 그 이전 경로가 모두 없다.

**현행 제품 빌드에서 이 26개 파일을 직접 컴파일하거나 링크하는 경로는 찾지 못했다.** 루트 SDK 빌드는 TypeScript 패키지와 Rust 백엔드를 공급한다. Web과 Tauri WebView의 기본 화면은 `canvaskit-wasm@0.42.0`의 JS·Wasm을 검증해 사용한다. Tauri에서 네이티브 플랫폼 뷰를 구성하는 경우에는 생성 호스트가 이미 Rust로 작성된 `urivf-skia-foreground`를 타깃별로 링크한다. 이 크레이트는 Web frame wire v1의 도형 명령을 Skia CPU 표면에 재생한다. Windows에서는 그 픽셀을 D3D11·DirectComposition으로 합성한다. 따라서 26개 파일만 번역해도 기본 렌더러나 배포 앱의 성능이 바뀐다고 볼 근거는 없다. [SDK 빌드](Urivf/eng/build-sdk.mjs) · [Web 런타임 선택](Urivf/sdk/tooling/contracts/src/web-runtime.mjs) · [Tauri 호스트 생성](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [네이티브 전경 재생](Urivf/sdk/tooling/cli/templates/tauri/skia-foreground/src/lib.rs)

이번 계획은 Urivf가 소유한 동작을 Rust로 보존하는 데 범위를 둔다. 외부 Skia 자체의 C++ 제거는 Web 문단 조판·그리기와 네이티브 래스터라이저를 모두 교체하는 별도 사업 규모다. 엔진 밖의 `canvaskit-picture.cpp`와 패치는 선택적 CanvasKit 소스 빌드의 입력이므로 보존한다. [네이티브 Skia 공급 명세](Urivf/sdk/tooling/cli/templates/tauri/skia-foreground/supply.json) · [선택적 CanvasKit 빌드](Urivf/skia/eng/source-build/README.md)

| C++ 영역 | 원본이 맡는 동작 | Rust 전환 시 비교할 현행 경로와 판단 |
| --- | --- | --- |
| [Windows 입력 헤더 3개](Urivf/engine/platform/windows/input) | DirectManipulation 접촉·팬·확대·관성 취소, 단조 시계, 입력 추적 | Rust의 [win32_pointer.rs](Urivf/sdk/tooling/cli/templates/tauri/skia-foreground/src/win32_pointer.rs)는 전경 컨트롤의 마우스 캡처를 처리한다. 정밀 트랙패드의 접촉·관성 동작은 별도로 대조해야 한다. |
| [Windows 상호운용 헤더 11개](Urivf/engine/platform/windows/interop) | Hermes JSI 패킷, 편집 문서·조합·선택, TSF 텍스트 저장소, UI Automation 트리·텍스트 범위·좌표 | 일반 텍스트는 [브라우저 편집](Urivf/sdk/src/backends/browser/edit-context.ts)과 [접근성 구현](Urivf/sdk/src/backends/browser/accessibility.ts)을, 네이티브 컨트롤은 [Windows 플랫폼 뷰](Urivf/sdk/tooling/cli/templates/tauri/src/windows_platform_views.rs)를 기준으로 삼는다. 하나의 편집기에 두 입력기나 두 접근성 트리를 연결하면 조합·이벤트가 중복될 수 있다. |
| [문단 질의와 폰트 인터페이스 3개](Urivf/engine/render/skia), [Windows 폰트 구현 1개](Urivf/engine/platform/windows/font_services.cpp) | 문단 소유권·세대, UTF-16 범위와 hit test, ICU 초기화와 DirectWrite 폰트 관리자 | Web에는 [CanvasKit 문단 질의](Urivf/skia/packages/web/src/library.ts)가 있고 Rust에는 [DirectWrite 폰트 바이트 조회](Urivf/backend/crates/tauri-plugin-urivf-backend/src/windows_fonts.rs)가 있다. 폰트 파일 읽기와 Skia 폰트 관리자 생성은 계약이 다르므로 각각 대응시킨다. |
| [Vulkan·Graphite 8개](Urivf/engine/render/vulkan) | 장치·스왑체인·Recorder, 프레임 대여와 종료, Linux DMA-BUF 내보내기, Windows 공유 텍스처·펜스 가져오기와 재사용 계측 | 현행 [전경 Cargo 설정](Urivf/sdk/tooling/cli/templates/tauri/skia-foreground/Cargo.toml)은 사전 빌드한 `skia-safe = 0.99.0` CPU 구성을 선택한다. Graphite·Vulkan 기능을 제공한다는 전제는 세울 수 없다. |

## 이식 순서

원본의 고유 동작은 보존을 기본으로 한다. 기존 Rust 코드가 같은 계약을 충족하면 그 구현을 사용한다. 현재 제품에서 호출하지 않는 고유 동작은 독립 Rust 모듈에서 검증할 수 있다. 기본 호스트에 연결할 때는 실제 호출자와 기능 소유자가 있어야 한다. 아래 체크박스는 구현 착수 후 갱신한다.

- [ ] **1. 원본 26개의 호출자와 동작을 기록한다.** 헬퍼 목록의 각 파일에 원본 심볼, 호출자 또는 호출자 미발견, Rust 대응 위치, 보존할 입력·출력·오류·해제 조건을 대응시킨다. `Packets.h`가 참조하는 `jsi/jsi.h`와 Vulkan의 `urivf_skia/gpu_context.h`는 현재 추적 소스에 없다. 보관된 포크·패치의 참조와 실제 빌드 입력을 구별한다.
  - 각 파일에서 기존 Rust가 충족하는 동작과 새로 이식할 동작을 식별하면 다음 단계로 간다. 제품 호출자를 찾지 못했다는 사유만으로 원본을 삭제하지 않는다.

- [ ] **2. 첫 Rust 이식은 [FrameLeaseGate](Urivf/engine/render/vulkan/frame_lease_gate.h)로 시작한다.** 외부 라이브러리 없이 실행할 수 있고 종료·재시도 규칙이 명확하다. 독립 코드 위치는 `Urivf/engine/rust`를 제안한다. 대여한 값을 복제할 수 없게 하고 `Drop`으로 정확히 한 번 반환한다.
  - 최대 3개 대여, 네 번째 요청 거부, 종료 개시 후 신규 요청 거부, 최대 5초 대기, 시간 초과 뒤 기존 대여 반환과 종료 재시도를 검사한다.
  - 같은 방식으로 Windows 편집 상태와 문단 소유자·세대를 분리한다. GPU·Tauri 없이 한글·결합 문자·이모지의 UTF-16 선택 범위, 재조판 뒤 낡은 티켓 거부, 닫힌 문서의 지연 콜백을 검사한다.

- [ ] **3. 문단 질의와 폰트의 네이티브 경계를 확정한다.** 문단 소유자·세대·티켓과 잠금 경합 시 조회 실패 처리는 Rust가 맡고, 조판은 해당 문단을 만든 Skia 인스턴스에 위임한다. 빈 문자열, 한글, RTL, 이모지에 대해 범위 상자·방향·hit 위치를 재조판 전후로 대조한다. 이 결과가 다음 단계의 UIA 텍스트 좌표 기준이 된다.
  - Windows 폰트는 기존 바이트 조회를 사용할 수 있는 호출자부터 대응시킨다. 원본 ICU 데이터의 수명·경로 일치, 캐시 한도와 폰트 관리자 생성은 별개로 검사한다.
  - 네이티브 조판 API가 고정 바이너리에 없으면 필요한 심볼과 공급 변경을 특정하고 해당 항목은 미완료로 둔다. 현재 Web 문단 질의는 기존 테스트에서 계속 같은 결과를 내야 한다.

- [ ] **4. Windows 입력·편집·접근성을 기능별로 통합한다.** 트랙패드 접촉과 OS 관성 구간을 구별하고 프레임워크 스크롤과 중복 전달되는지 확인한다. TSF 조합·잠금·취소는 2단계의 편집 문서에 연결하고, UIA는 같은 문서의 선택과 3단계의 문단 좌표를 노출한다.
  - WebView와 네이티브 EDIT가 처리하는 항목은 기존 구현으로 동등성을 확인한다. JSI 패킷의 범위·세대 검증 중 현행 호출자가 쓰는 규칙을 호스트 데이터 타입에 적용한다. COM 콜백과 HWND는 소유 UI 스레드에서 해제한다.
  - 한글 조합·확정·취소, 창 크기/DPI 변경 후 UIA 범위, 창 재생성 뒤 중복 이벤트 부재, 실제 정밀 트랙패드의 느린 팬·손 떼기·재접촉까지 확인한다.

- [ ] **5. Vulkan·Graphite는 별도 타깃에서 이식 가능성을 입증한다.** 현재 고정 바인딩과 바이너리로 외부 Vulkan 장치에서 Recorder를 만들고 오프스크린 프레임을 그릴 수 있는지 먼저 확인한다. 부족하면 필요한 바인딩·Skia 기능·타깃별 바이너리와 해시 변경량을 특정한다. 자체 C++ 브리지가 필요하다면 남는 심볼·이유를 기록하고 해당 영역을 부분 이식으로 표시한다.
  - 장치 초기화와 제출을 옮긴 다음 Windows는 동일 어댑터 LUID·공유 핸들·펜스를, Linux는 Xlib/Wayland 표면과 DMA-BUF modifier·FD 전달을 이식한다. Rust가 자원 수명을 소유하고 OS·Skia 호출의 `unsafe` 범위는 해당 어댑터에 둔다.
  - 플랫폼별로 실제 생성·표시·회수, 표면 크기 변경, 장치 손실, 프레임 보유 중 종료·재시도를 검사한다. 자원 수가 기준으로 돌아오는지 확인한다. 현행 CPU 전경 테스트로 확인되는 범위는 프레임 디코딩과 래스터 재생까지다.

- [ ] **6. 검증된 모듈을 공급하고 기능 단위로 원본을 정리한다.** 전경 전용 코드는 CLI 전경 크레이트, OS 서비스는 Tauri 플러그인의 기존 공급 절차를 사용한다. 공용 크레이트를 참조한다면 설치된 SDK 안에서 Cargo 경로가 해석되도록 소스 목록·패키지 포함 규칙·잠금 파일·빌드 캐시 키를 함께 갱신한다. Web 백엔드 Wasm의 의존성에 Windows/Vulkan 코드가 들어가지 않는지 확인한다. [백엔드 공급](Urivf/backend/eng/build-supply.mjs) · [CLI 패키지 포함 규칙](Urivf/sdk/tooling/cli/package.json) · [네이티브 공급 검사](Urivf/sdk/tooling/cli/src/native-skia-supply.mjs)
  - 교체는 기능 단위로 적용한다. 회귀가 생기면 해당 호스트 연결과 공급 버전을 함께 되돌린다. 대응 검사를 통과한 C++ 원본과 `helper-sources.json` 항목을 함께 정리하고, Android Java 항목과 이식한 코드의 라이선스 고지를 보존한다.

## 실행 검증과 완료 판정

구현 단계에서 해당 기능을 바꾸기 전·후에 같은 샘플과 설정을 사용한다. 다음은 저장소 루트 PowerShell 기준의 기존 검증 진입점이다. 관련 변경을 묶어 실행하고, 각 테스트는 저장소 지침에 따라 20분 제한을 적용한다.

| 시점 | 명령 또는 환경 | 확인할 결과 |
| --- | --- | --- |
| SDK 공급 및 Web 회귀 | `npm.cmd run build:sdk` 후 `node Urivf/eng/check-web-frame-wire.mjs`, `node Urivf/eng/check-semantics-transport.mjs`, `node Urivf/eng/check-web-canvaskit.mjs` | 프레임 형식·리소스 세대·접근성 갱신·CanvasKit 공급 및 재생이 기존 검사를 통과한다. |
| Web 앱 및 Windows 전경 | `npm.cmd run build:web -- --app sample/urivf-testbed-app-3`, `node Urivf/skia/eng/build-native-foreground.mjs test` | Web 샘플이 공급된 SDK로 빌드되고, Windows용 고정 Skia 바이너리로 Rust 전경 테스트가 통과한다. |
| Windows 설치형 앱 | `npm.cmd run build:tauri -- --app sample/urivf-testbed-app-3 --platform windows` 후 `node Urivf/eng/check-tauri-windows.mjs sample/urivf-testbed-app-3 --win32-platform-views`. IME 변경 시 같은 샘플에서 `--win32-ime` 실행 | 패키지의 빌드 ID, 실제 네이티브 컨트롤·전경, 입력을 확인한다. 실제 IME 조합과 물리 트랙패드 결과는 합성 입력 결과와 구분한다. |
| 공용 전경·공급 변경 | Android x64 에뮬레이터와 arm64 기기에서는 ABI에 맞는 Testbed 3 디버그 APK를 준비한 후 `node Urivf/eng/check-tauri-android-platform-views.mjs <adb-serial> --lifecycle`. Linux GTK, macOS와 iOS는 해당 호스트에서 Testbed 3 빌드·실행 | Android TextureView, Linux GtkOverlay/Cairo, Apple CAMetalLayer에서 표시·크기 변경·해제가 동작한다. Vulkan 이식의 Windows/Linux 검사는 5단계에서 별도로 수행한다. |

**완료 조건**은 원본 26개 각각에 Rust 대응과 검증 결과 또는 명시적인 기능 폐기 결정이 있고, SDK 소비 앱이 저장소의 옛 C++ 경로 없이 빌드·실행되는 것이다. 독립 모듈 테스트만 끝낸 기능은 그 상태로 기록한다. GPU 공급 미확정, 실기기 부재 등으로 확인하지 못한 항목은 `PARTIAL`로 남긴다. 작업 결과는 이 문서의 해당 단계에 짧게 갱신하고, 임시 검증 디렉터리와 이전 배포본은 누적하지 않는다.
