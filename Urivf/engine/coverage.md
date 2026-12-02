# 엔진 C++ 원본 26개와 제품 호출자

2026-12-02에 기준 커밋 `108de1c`의 `Urivf/engine` 트리와 현재 빌드 입력을 대조했다. 이전에 정리한 5개에 이어 Windows 상호운용 11개, 문단 질의 2개, Vulkan 8개를 소스 트리에서 제거했다. 이후 구형 Android 입력 Java 원본 2개를 삭제하면서 마지막 투영 목록도 정리했다.

## 제품에서 기능을 받는 경로

- Web과 Tauri WebView는 같은 프런트엔드에서 CanvasKit을 로드한다. `WebSkiaLibrary.layout`이 문단을 생성·조판하고 리소스 레지스트리에 등록한다. 재생기는 등록된 문단을 그리며 `range`와 `hit`는 같은 문단에 질의한다. `entry`는 레이아웃 객체와 리소스 소유 상태를 검사하고, 해제 콜백이 캐시와 문단 맵에서 항목을 제거한다. [앱 진입점](../sdk/src/frontend/dom/application.ts) · [문단 소유·질의](skia-web/src/library.ts) · [화면 재생](skia-web/src/replay.ts)
- 일반 텍스트 필드는 `createDomInteraction`에서 EditContext 또는 DOM 입력 요소에 연결한다. 같은 모듈의 `publish`, `applyContent`, `applyGeometry`가 Core의 시맨틱스 트리를 DOM 역할·속성·좌표로 반영한다. 접근성 안내 방송은 별도 브라우저 서비스가 담당한다. [입력과 시맨틱스](../sdk/src/backends/browser/interaction.ts) · [EditContext](../sdk/src/backends/browser/edit-context.ts) · [안내 방송](../sdk/src/backends/browser/accessibility.ts)
- 플랫폼 뷰를 선언한 앱은 OS 편집기를 생성하고 그 위의 도형은 `urivf-skia-foreground`가 CPU로 래스터화한다. Windows는 D3D11·DirectComposition, Linux는 GTK·Cairo로 전경을 합성한다. Android는 래스터 픽셀을 전달하고 Apple은 Metal로 복사한다. [호스트와 Cargo 의존성 생성](../sdk/tooling/cli/src/tauri-host.mjs) · [도형 재생](../sdk/tooling/cli/templates/tauri/skia-foreground/src/lib.rs) · [Windows 합성](../sdk/tooling/cli/templates/tauri/skia-foreground/src/win32.rs) · [Linux 합성](../sdk/tooling/cli/templates/tauri/src/linux_platform_views.rs) · [Android 플랫폼 뷰](../sdk/tooling/cli/templates/tauri/android/PlatformViewsPlugin.kt) · [Apple 전경](../sdk/tooling/cli/templates/tauri/skia-foreground/src/metal.rs)

## 이번에 정리한 원본 21개

경로는 기준 커밋의 `Urivf/engine/`을 기준으로 한다. 호출 관계는 당시 코드의 include와 심볼 사용처, SDK 패키지 목록, Tauri의 타깃별 Cargo 의존성과 생성 소스 목록에서 확인했다. 독립 프로브와 Rust 테스트가 이 C++ 원본을 빌드하는 경로도 없었다.

| 원본 | 제거 전 직접 사용처 | 제품 대응 또는 정리 근거 |
| --- | --- | --- |
| `platform/windows/interop/Editors.h` | Hermes 편집기 명령·이벤트 진입점 | 현재 호스트 생성기는 Windows 플랫폼 뷰 모듈을 등록한다. 편집기 생성·해제와 세션 소유권은 이 모듈이 처리한다. |
| `platform/windows/interop/TextInputContext.h` | `Editors.h`의 TSF 스레드·문서 연결 | 일반 입력은 WebView, 네이티브 입력은 표준 EDIT가 포커스와 IME를 받는다. 이전 연결은 Hermes 창 메시지 루프 전용이었다. |
| `platform/windows/interop/TextInputStore.h` | `Editors.h`의 사용자 정의 ACP 저장소 | WebView의 입력 요소와 Win32 EDIT가 각각 OS 입력 서비스를 사용한다. |
| `platform/windows/interop/TextInputDocument.h` | `TextInputStore.h`, `SemanticsTextGeometry.h`의 편집 문서 | Core의 편집값·선택은 브라우저 입력 바인딩과 동기화한다. 플랫폼 뷰는 호스트가 소유한 편집기에 값을 적용한다. |
| `platform/windows/interop/TextInputDataObject.h` | `TextInputStore::GetFormattedText` | 사용자 정의 TSF 저장소에 정형 텍스트를 반환하던 COM 객체다. 제품 편집기는 자신의 시스템 제공자를 사용한다. |
| `platform/windows/interop/Packets.h` | `Editors.h`, `SemanticsTree.h`의 JSI 패킷 파서 | 생성 호스트는 Tauri 명령과 플랫폼 뷰 wire를 받는다. 시맨틱스는 Core에서 브라우저로 전달한다. |
| `platform/windows/interop/SemanticsTree.h` | Hermes UI Automation fragment 루트·피어 진입점 | 브라우저의 DOM 시맨틱스와 OS 편집기 제공자가 접근성 트리에 노출된다. |
| `platform/windows/interop/SemanticsState.h` | `Packets.h`의 Core 스냅숏과 문단 질의 연결 | WebView는 Core에서 받은 시맨틱스 트리와 좌표 갱신을 직접 게시한다. |
| `platform/windows/interop/SemanticsTextProvider.h` | `SemanticsTree.h`의 사용자 정의 UIA 텍스트 패턴 | Win32 EDIT는 OS가 TextPattern을 제공한다. WebView의 입력 요소에는 브라우저 접근성 제공자가 연결된다. |
| `platform/windows/interop/SemanticsTextDocument.h` | `SemanticsTextProvider.h`, `SemanticsTextGeometry.h`의 스냅숏·생존 범위 | Hermes UIA 텍스트 범위를 추적했다. 제품 문서의 선택과 탐색은 해당 편집기가 소유한다. |
| `platform/windows/interop/SemanticsTextGeometry.h` | `SemanticsState.h`에서 연결한 화면 변환 | WebView는 CanvasKit의 문단 질의와 DOM 좌표를 사용하고 OS 편집기는 자기 창 좌표를 제공한다. |
| `render/skia/urivf_skia/paragraph_queries.h` | `SemanticsTextGeometry.h`와 `paragraph_queries.cpp` | 네이티브 문단 티켓의 인터페이스였다. 제품 문단은 WebSkiaLibrary의 리소스로 등록한다. |
| `render/skia/paragraph_queries.cpp` | 위 인터페이스의 bind·범위·hit·해제 구현 | WebView의 범위와 hit는 조판에 사용한 CanvasKit 문단에 직접 질의한다. |
| `render/vulkan/gpu_context.h` | `gpu_context.cpp`의 구형 GPU 컨텍스트 선언 | 과거 포크의 공용 GPU 인터페이스용이며 생성 호스트에 이 인터페이스의 소비자가 없다. |
| `render/vulkan/gpu_context.cpp` | 구형 GPU 컨텍스트의 Recorder·제출·회수 구현 | 본문은 CanvasKit에서 재생한다. 네이티브 전경이 받는 명령은 CPU Skia가 재생한다. |
| `render/vulkan/device.h` | `gpu_context.h`, `device.cpp`의 장치·외부 프레임 선언 | 플랫폼 뷰는 각 호스트 합성기의 표면을 사용한다. 구형 Vulkan 장치의 소유권 계약은 이 경로에 참여하지 않는다. |
| `render/vulkan/device.cpp` | `GpuContext`의 장치·큐·스왑체인 구현 | 네이티브 전경에는 이 장치를 만드는 호출자가 없다. |
| `render/vulkan/frame_lease_gate.h` | `device.cpp`의 외부 프레임 대여 | 구형 장치의 외부 프레임 수를 제한했다. 장치를 제거하면서 호출자가 사라져 Rust 대여 모듈도 정리했다. |
| `render/vulkan/win32_import.inc` | `device.cpp`의 Windows 외부 메모리·펜스 처리 | 제품 Windows 전경은 래스터 픽셀을 D3D11 텍스처에 올려 DirectComposition에 연결한다. |
| `render/vulkan/win32_backing_audit.h` | `device.cpp`와 Windows import의 자원 계측 | 구형 Vulkan 공유 텍스처의 통계다. Windows 전경은 이 import를 사용하지 않아 전용 Rust 계측 모듈도 정리했다. |
| `render/vulkan/dmabuf.inc` | `device.cpp`의 Linux 외부 프레임 내보내기 | 제품 Linux 전경은 래스터 결과로 Cairo 이미지 표면을 만들어 GTK에 그린다. |

[Windows 플랫폼 뷰 명령](../sdk/tooling/cli/templates/tauri/src/windows_platform_views.rs) · [데스크톱 패킷 검증](../sdk/tooling/cli/templates/tauri/src/desktop_platform_view_wire.rs) · [Core 시맨틱스 전송](../src/framework/rendering/semantics-transport.ts)

## 이전에 정리한 원본 5개

| 원본 | 이전 사용처와 현재 대응 |
| --- | --- |
| `render/skia/font_services.h` | Windows 문단용 폰트 관리자 인터페이스였다. 독립 문단 검사는 [테스트용 폰트 초기화](../eng/engine-contracts/tests/native_paragraph/fonts.rs)를 사용한다. |
| `platform/windows/font_services.cpp` | 별도 네이티브 문단용 ICU와 DirectWrite 초기화였다. 실제 앱의 시스템 폰트 바이트 조회는 [Tauri 플러그인](../backend/crates/tauri-plugin-urivf-backend/src/windows_fonts.rs)이 담당한다. |
| `platform/windows/input/WindowsMonotonic.h` | 입력 추적에 쓰던 QPC 시간축은 Rust의 `win32_input::monotonic_milliseconds`에서 검사한다. |
| `platform/windows/input/WindowsInputTrace.h` | 트랙패드 추적용 매핑과 링 버퍼는 독립 Rust `input_trace` 모듈에 있다. |
| `platform/windows/input/WindowsPrecisionTrackpad.h` | 직접 조작 뷰포트는 독립 Windows 프로브의 `PrecisionTrackpad`가 사용한다. 실제 WebView는 브라우저가 전달하는 입력을 받는다. |

## SDK 공급과 독립 도구

`@urivf/cli`는 `templates`를 패키징한다. 기존 `templates/tauri/engine`의 23개 파일은 앱에 설치됐지만, 생성 호스트의 Cargo 의존성에는 `urivf-skia-foreground`만 전경 구현으로 지정돼 있었다. 독립 크레이트를 `Urivf/engine`으로 옮기고 [정밀 트랙패드 프로브](../eng/precision-probe/Cargo.toml)와 [네이티브 검사 도구](../eng/check-native.py)의 경로를 변경했다. 이동 당시 Rust 소스·테스트·잠금 파일·라이선스 23개를 원본과 대조했다. 패키지 입력 해시와 Tauri 호스트 캐시 키는 기존 템플릿 목록에서 자동으로 다시 계산된다.

| 독립 소비자 | 사용하는 모듈 |
| --- | --- |
| [정밀 트랙패드 프로브](../eng/precision-probe/src/main.rs)와 단위 테스트 | 공통 트랙패드 상태, Win32 입력과 추적 버퍼 |
| `../eng/engine-contracts/tests/contracts.rs` | UTF-16 문서 편집, 문단 티켓, 좌표, 트랙패드 관성 |
| `../eng/engine-contracts/tests/text_geometry.rs`, `semantics_text` 단위 테스트 | 문서 선택, UTF-16 범위 수명, 문단 좌표와 화면 변환 |
| `check-native.py paragraph`가 실행하는 [네이티브 문단 검사](../eng/engine-contracts/tests/native_paragraph.rs) | 선택 기능 `native-paragraph`의 Skia 질의와 Windows의 ICU·DirectWrite 초기화 |

현재 [urivf-engine-contracts](../eng/engine-contracts/Cargo.toml)는 독립 검증에서 사용하는 문서, 문단, 좌표, 트랙패드 상태를 제공한다. [정밀 트랙패드 프로브](../eng/precision-probe/Cargo.toml)는 이 크레이트의 트랙패드 로직을 사용한다. SDK는 [Web 렌더러](skia-web/package.json)를 로드하고, Tauri 호스트 생성기는 [네이티브 전경 렌더러](../sdk/tooling/cli/templates/tauri/skia-foreground/Cargo.toml)를 플랫폼 뷰의 빌드 의존성으로 선언한다.

Testbed 3의 [Linux 플랫폼 뷰 검사](../eng/check-tauri-linux-platform-views.py)는 빌드한 앱의 패키지 매니페스트를 인수로 받아 GTK 편집기의 표시·크기 변경·해제·재생성을 확인한다.

## 공급 경계

제품 전경의 타깃별 바이너리와 해시는 [전경 공급 매니페스트](../sdk/tooling/cli/templates/tauri/skia-foreground/supply.json)가 관리한다. 독립 문단 검사에는 같은 리비전의 textlayout·ICU를 사용한다. 구형 장치의 Graphite 심볼 조사 명령은 제거했다. 구형 포크의 [파일 해시 목록](../skia/fork-files.json)과 패치는 당시 소스 이력을 보존한다.

## 정리 후 검증 (2026-12-02)

| 확인 경로 | 이번 실행 결과 |
| --- | --- |
| 원본과 참조 | 기준 트리의 26개 경로와 위 표를 일대일 대조했다. 이번에 제거한 21개의 현재 경로·이전 투영 경로·헬퍼 항목을 확인하고, 빌드 및 패키지 입력에서 해당 파일을 가리키는 참조가 없는지 검사했다. Android 추가 정리 때는 Tauri 호스트 생성기와 Kotlin 플랫폼 뷰 소스를 대조하고 기존 arm64·x64 디버그 APK의 DEX에서 실제 편집기 플러그인을 확인했다. |
| Testbed 3의 SDK 설치본 | `prepare:sample`이 변경된 CLI 하나를 다시 패키징했다. SHA-256 `1a9bd0d20ebbf30a54e8acf907e68ee8db6c5818fd7497bdde439ef5819aab91`인 아카이브의 파일 105개를 설치본과 바이트 단위로 대조했다. Tauri 템플릿 31개의 경로 집합이 소스·아카이브·설치본에서 일치했다. |
| Web | 설치한 CLI로 Testbed 3 Web을 빌드했다. 빌드 ID는 `0fd360e7650d03e5c55050852dbfe211d9bbe1078493b1a8b92b035c150617fb`이다. [브라우저 플랫폼 뷰 검사](../eng/check-platform-views-dom.mjs)의 Chrome 시나리오 5개가 통과했다. direct·worker-transfer·worker-shared와 iframe 허용·거부를 포함한다. |
| 문단 질의 | 실제 CanvasKit Wasm에서 한글과 이모지가 섞인 문단을 너비 300과 45로 조판했다. 줄 수가 달라진 두 레이아웃 모두 UTF-16 범위 `3..4`의 상자 중심을 hit 질의했을 때 같은 글자 범위를 돌려줬다. 첫 레이아웃을 해제한 뒤 해당 질의가 거부되고 두 번째 레이아웃은 계속 조회됐다. |
| Windows x64 | 설치된 전경 크레이트에서 Testbed 3 EXE와 NSIS를 빌드했다. 빌드 ID `12629b24f181b419af7a9c345fd6a152b3bcc3064ad7872b2f4c090cbf3ddaec`의 EXE를 오프라인 WebView2로 실행했다. [Windows 패키지 검사](../eng/check-tauri-windows.mjs)의 `--win32-platform-views`에서 Rust IPC, 전경 블러의 픽셀 차이, 실제 EDIT 입력과 16줄 스크롤, 복수 컨트롤, 192→120 DPI 이동 후 UIA 선택 유지를 확인했다. |
| Android·Linux·macOS·iOS | Testbed 3의 설치된 CLI로 각 타깃의 호스트를 생성했다. 타깃에 맞는 플랫폼 뷰 모듈 등록과 Cargo 경로가 설치된 CPU Skia 전경을 가리키는 것을 확인했다. 이 네 타깃의 네이티브 빌드와 기기 실행은 이번 검증에서 생략했다. |
| 계약 및 독립 도구 | [CanvasKit](../eng/check-web-canvaskit.mjs)·[frame wire](../eng/check-web-frame-wire.mjs)·[semantics transport](../eng/check-semantics-transport.mjs) 검사 6건이 통과했다. Vulkan 전용 모듈을 정리한 뒤 `python Urivf/eng/check-native.py paragraph`로 Windows 입력·네이티브 문단을 포함한 Rust 테스트 11건을 통과했고 `precision-probe`를 빌드했다. |
