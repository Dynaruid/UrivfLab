# 엔진 C++ 원본 26개 대응표

2026-12-02 검토 기준은 전환 전 트리의 `Urivf/engine`이다. 호출자 열에는 추적 소스에서 찾은 직접 사용처를 적었다. SDK의 TypeScript 빌드, Cargo 의존성, CLI 생성 호스트 중 이 원본들을 컴파일하는 제품 호출자는 발견되지 않았다. `Urivf/skia/fork-files.json`의 경로와 해시는 과거 포크의 목록이다. 현재 빌드에 JSI 헤더나 공용 GPU Context 인터페이스를 공급하지 않는다.

Rust 경로의 기준은 설치형 CLI가 공급하는 [engine 크레이트](../../sdk/tooling/cli/templates/tauri/engine/src)다. 제품의 Win32 EDIT·이벤트 처리는 인접한 [skia-foreground](../../sdk/tooling/cli/templates/tauri/skia-foreground/src), WebView 편집과 접근성은 [browser 백엔드](../../sdk/src/backends/browser), 시스템 폰트 바이트 조회는 [Tauri 플러그인](../../backend/crates/tauri-plugin-urivf-backend/src/windows_fonts.rs)에 있다.

| 원본 | 심볼과 직접 호출자 | Rust 대응, 입력·결과·실패·해제 조건 및 확인 범위 |
| --- | --- | --- |
| `render/vulkan/frame_lease_gate.h` | `FrameLeaseGate::acquire/closeAndWait`, Device의 두 외부 프레임 경로 | `frame_lease.rs`. 3개 초과·종료 뒤 획득 거부, 5초 상한, 시간 초과 뒤 봉인 유지, 이동된 대여를 Drop한 뒤 종료 재시도. 독립 테스트 통과. device.cpp가 include하므로 원본 보존. |
| `render/skia/urivf_skia/paragraph_queries.h` | `ParagraphQuerySource/ParagraphAccess`, 문단 구현 및 SemanticsTextGeometry | `paragraph.rs`. 소유권을 옮긴 문단과 컨텍스트별 약한 티켓 레지스트리. 소유자·리소스·세대·본문 일치 검사, 소멸과 재조판 시 무효화, 경합 시 조회 실패. C++ UIA 호출자가 있어 헤더 보존. |
| `render/skia/paragraph_queries.cpp` | `bind/ranges/hit/willLayout/didLayout/retire`, SemanticsTextGeometry. 원본 조판 훅의 제품 호출자 미발견 | `paragraph.rs`, `skia_paragraph.rs`. UTF-16 4096/65536단위, 범위 4097건, 유한 좌표, 빈 본문 hit, tight 상자와 양방향 방향값. 별도 Windows SkParagraph 바이너리에서 직접 질의와 대조. 기본 CPU 전경에 조판 심볼 공급은 미완료. |
| `render/skia/font_services.h` | `initialize/manager`, Windows 구현 외 호출자 미발견 | `skia_paragraph::fonts`. 파일 경로를 받는 초기화와 DirectWrite 관리자 생성. 별도 조판 타깃에서 실행 후 원본과 투영 항목 정리. |
| `platform/windows/font_services.cpp` | `C_SetICU/SkFontMgr_New_DirectWrite`, 자체 인터페이스 구현 | `skia_paragraph::fonts`. 공급 해시가 일치하는 ICU 데이터의 정렬·프로세스 수명 보장, 경로 불일치 거부, 4 MiB/16개 캐시 한도와 실제 폰트 확인. 폰트 바이트를 소비하는 기존 Web 호출자는 플러그인 유지. 원본 정리. |
| `platform/windows/input/WindowsMonotonic.h` | `windowsMonotonicMilliseconds`, 트랙패드·입력 추적 | `win32_input::monotonic_milliseconds`. 같은 QPC 시간축의 밀리초, 실패는 Win32 오류. 실제 QPC 단조성 확인. 트랙패드·추적을 함께 교체해 원본 정리. |
| `platform/windows/input/WindowsInputTrace.h` | `WindowsInputTrace::add/windowsInputTrace`, 트랙패드 | `input_trace.rs`. 이름 있는 메모리 매핑, 32개 단계·8192개 링·64바이트 레코드, 선택적 1/16 샘플과 지연 기록, Drop 시 종료 플래그·핸들 해제. 매핑 중복 거부와 게시 순서 검사. 실제 HWND에서 환경변수로 추적과 진단을 켜고 초기화·해제를 재검사했다. 이식한 입력 생산자와 같은 기능군으로 원본 정리. |
| `platform/windows/input/WindowsPrecisionTrackpad.h` | `WindowsPrecisionTrackpad/Handler`, 외부 제품 호출자 미발견 | `trackpad.rs`, `win32_input.rs`. 실제 HWND에 COM 뷰포트·서브클래스·수동 폴링 설치, 접촉 중 pan/scale, 관성 중 이동 억제, 재접촉 취소, 초기화 콜백 배수, 소유 스레드 해제. 상태 열과 실제 HWND 생성·폐기 검사. ASUS 실물 팬 9회·이동 111회·관성 취소 5회에서 별도 휠 수신 0회. 독립 입력 소유자에서 검증하고 원본 정리. WebView에는 자체 입력기를 추가하지 않았다. |
| `platform/windows/interop/TextInputDocument.h` | `TextInputDocument/NativeEdit`, TextInputStore·SemanticsTextGeometry | `document.rs`. UI 스레드에 한정한 편집 초안, 역방향 선택·서로게이트 경계, revision·조합·busy, commit/Drop/close, Core와 일치하는 viewport/epoch의 문자·캐럿 캐시. 편집·재시도·지연 콜백 검사. |
| `platform/windows/interop/TextInputDataObject.h` | `TextInputDataObject`, TextInputStore::GetFormattedText | `text_data.rs`. CF_UNICODETEXT에 대해 복사 소유 HGLOBAL 반환, 크기·형식 오류와 COM 열거, ReleaseStgMedium. 실제 COM 전송 검사. C++ store가 include하므로 원본 보존. |
| `platform/windows/interop/TextInputStore.h` | `TextInputStore::RequestLock/OnStartComposition/GetTextExt`, Editors | `acp.rs`, `document.rs`, `tsf.rs`. ACP 읽기/쓰기 잠금, 재진입, COM 조합 범위·선택, 정형 텍스트·좌표 조회, 닫힌 문서 오류. 실제 TSF 세션에서 한글 조합을 시작하고 종료·취소한 뒤 다른 관찰자가 동일 본문과 조합 범위를 읽었다. 사용자 입력은 제품의 WebView 또는 EDIT가 소유한다. 구형 호스트의 입력 범위 속성·키보드 명령·지연 교체 응답 전체는 PARTIAL. |
| `platform/windows/interop/TextInputContext.h` | `TextInputThread/TextInputContext`, Editors | `tsf.rs`. 실제 ITfContext에서 편집 완료를 구독하고 read cookie로 본문·선택·조합을 읽는다. close에서 UnadviseSink, 취소는 소유 OS 서비스에 위임. 구형 호스트 전용 HWND 포커스 연계 복원·키 메시지 필터는 PARTIAL. |
| `platform/windows/interop/Editors.h` | `Editors/readEditorCommand`, 호출자 미발견 | `acp.rs`, `document.rs`, 제품 `windows_platform_views.rs`의 세션·위젯 생명주기. 현행 세션은 owner 세대를 검사하고 독립 문서는 revision·쓰기 잠금·close를 검사한다. Hermes 이벤트 큐/타이머·요청별 응답의 호스트 소비자는 미발견. 원본 보존. |
| `platform/windows/interop/Packets.h` | `Packet/readGeometry/readSemanticsDelta`, Editors·SemanticsTree | `desktop_platform_view_wire.rs`, `document.rs`, 기존 semantics transport. 유한 좌표·JS 안전 정수·소유 세대·패킷 예산, UTF-16 편집 한도. 실제 Win32 문자열 경계 검사. JSI 전용 동적 객체 파서와 16 MiB 누적 예산을 소비하는 제품 경로 미발견. |
| `platform/windows/interop/SemanticsTextDocument.h` | `TextDocument/TextSnapshot/TextSpan`, TextProvider·SemanticsTree | `semantics_text.rs`. 완료된 세대·revision·유효한 UTF-16 탐색 지점, obscured 접근 거부, 편집 뒤 생존 범위 이동, 세대 변경·해제 뒤 범위 폐기. COM TextUnit 탐색과 액션은 제품 OS/브라우저 제공자 소유. |
| `platform/windows/interop/SemanticsTextGeometry.h` | `ParagraphTransform/TextParagraphGeometry`, SemanticsState | `text_geometry.rs`. 동일 문서의 선택, 문단 티켓, 4×4 투영과 역투영, 클립·DPI·가시 범위·RTL hit, 재진입 뒤 낡은 화면 좌표 폐기. 화면 매퍼와 질의 테스트. 사용자 정의 UIA COM peer에 연결하는 작업은 PARTIAL. |
| `platform/windows/interop/SemanticsState.h` | `CoreSemanticsSnapshot/attachParagraphQueries`, Packets·SemanticsTree | `semantics_text.rs`, `text_geometry.rs`. 본문·세대·문단·화면 매핑이 일치할 때 질의 제공. 기존 transport가 전달하는 버튼·상태·접근성 액션은 WebView 소유. |
| `platform/windows/interop/SemanticsTextProvider.h` | `TextProvider/TextRange`, SemanticsTree | 실제 EDIT에서 CUIAutomation8 TextPattern으로 선택 문자열과 사각형을 읽고 192→120 DPI에서 재확인했다. 구형 CUIAutomation/MSAA 프록시에는 TextPattern이 없었다. WebView는 브라우저 제공자를 사용한다. `semantics_text.rs`의 소멸 가능한 범위 및 `text_geometry.rs`의 좌표를 독립 제공. 사용자 정의 ITextProvider2·ITextRangeProvider 전체 표면은 PARTIAL. |
| `platform/windows/interop/SemanticsTree.h` | `SemanticsTree/SemanticsPeer`, 제품 호출자 미발견 | browser/accessibility.ts 및 Win32 플랫폼 뷰. 세대별 트리 변경, 역할·액션·표시 상태, 컨트롤 해제는 실제 공급 경로에서 확인. Hermes 전용 COM fragment root와 세부 property-change 알림 계약은 PARTIAL. |
| `render/vulkan/device.h` | `Device/WindowTarget/DmaBufFrame/Win32Frame`, gpu_context.h·device.cpp | `frame_lease.rs`에서 대여 수명 확인. 원본은 표시 핸들 대여, FD·공유 펜스 소유권, 외부 프레임 종료를 포함한다. Graphite 장치 소유자 PARTIAL. |
| `render/vulkan/device.cpp` | `Dispatch/Allocator/Device`, GpuContext | 인스턴스·큐·할당자·스왑체인 생성, acquire/present, resize와 장치 손실 구분, 자원 회수. Windows/Linux 고정 라이브러리에 Graphite 생성·제출 심볼 없음. 장치·표시 PARTIAL. |
| `render/vulkan/gpu_context.h` | `GpuContext`, gpu_context.cpp | 공용 `urivf_skia/gpu_context.h`를 포함하는 가상 계약. 대응 후보는 외부 장치와 수명을 공유하는 Graphite Context. 현재 Rust 공급에는 해당 인터페이스가 없으며 PARTIAL. |
| `render/vulkan/gpu_context.cpp` | `makeRecorder/submitRecording/MakeOffscreen/close`, 외부 제품 호출자 미발견 | Recorder당 32 MiB, 최대 8개 recorder 소유 스레드, offscreen 예산, 비동기 readback과 creator-thread close. 고정 바이너리로 생성 불가. PARTIAL. |
| `render/vulkan/dmabuf.inc` | `Device::Impl`의 DMA-BUF 생성/내보내기, device.cpp가 include | Linux modifier 후보를 장치와 대조, 단일 평면 ARGB8888 FD·stride·offset을 대여, CLOEXEC·마지막 프레임 해제. Graphite export와 실제 소비자 검증 PARTIAL. |
| `render/vulkan/win32_import.inc` | `Device::Impl`의 Win32 import/backing, device.cpp가 include | 동일 어댑터 LUID, 텍스처와 펜스 동기화, import 실패 후 보유/재시도. D3D11 CPU 전경 합성 경로에서 이 외부 프레임을 생성하지 않는다. PARTIAL. |
| `render/vulkan/win32_backing_audit.h` | `Win32BackingAudit::begin/record/end`, win32_import.inc·Device | `backing_audit.rs`. 디바이스별 생성·재사용·파괴, 객체·바이트의 peak, 최대 1200초 bin 및 16행 단위 출력. 별도 세션 검사. 실제 GPU import의 계측은 PARTIAL. |

## 공급 경계

동일 revision에서 배포한 Vulkan 후보도 내려받아 크기·SHA-256·정의 심볼을 검사했다. 아래 세 후보는 Ganesh의 `GrDirectContexts::MakeVulkan`을 포함하지만 Graphite 진입점 6개는 모두 빠져 있다. [공급자 0.99.0 릴리스](https://github.com/rust-skia/skia-binaries/releases/tag/0.99.0)

| 타깃 | 현재 CPU 공급 대비 Vulkan 후보 증가량 | Vulkan 후보 SHA-256 |
| --- | ---: | --- |
| Windows x64 | 2,835,990 B | `1b584644af5c9a45133d35b2839f6afe22bdc0967871a725fb35f79f83d0ac11` |
| Linux x64 | 2,263,732 B | `01b8433804709af31dacd970a6b39545c394cb70184acc1403e94ed387a7a3ce` |
| Linux arm64 | 2,312,863 B | `5774cf7d7ec1324d024fc46ed02b46d2bfd8ba4032833c0bd2f2cadad9345ae1` |

- 기본 전경 공급은 `skia-safe 0.99.0`, revision `a25a0fdb7d90429aa2d1355eab3b910ced359f50`의 `jpegd-jpege-pdf` 바이너리다. Windows x64에서 5,154,197바이트다. 선택형 문단 검사는 동일 revision의 `jpegd-jpege-pdf-textlayout` 20,906,470바이트로 15,752,273바이트가 추가된다. SHA-256은 `c99aaf9be4b112e49ec5e3fd13d7e849981c1c2404d429254ac48660d8d5c37b`이다. 이 구성은 skparagraph·skshaper·skunicode와 icudtl.dat를 제공한다.
- `python Urivf/engine/rust/check-native.py graphite`는 제품 매니페스트의 크기와 해시를 검증한 Windows x64·Linux x64/arm64 정적 라이브러리의 정의 심볼을 검사한다. `ContextFactory::MakeVulkan`, `Context::makeRecorder`, `Recorder::snap`, `SkSurfaces::RenderTarget(Recorder*, …)`, `Context::insertRecording`, `Context::submit`가 세 타깃 모두에서 누락됐다. 종료 코드 1은 이 공급으로 외부 장치 시험을 시작할 수 없다는 뜻이다.
- 차기 Windows x64와 Linux x64/arm64 공급에는 동일 Skia revision에서 `skia_enable_graphite=true`, `skia_use_vulkan=true`로 빌드한 바이너리와 외부 VkInstance·VkPhysicalDevice·VkDevice·큐를 받는 Rust 바인딩이 필요하다. 0.99.0의 `vulkan` 기능은 Ganesh를 노출한다. 신규 브리지에는 위 여섯 진입점 외에 semaphore·backend texture wrapping 및 파괴가 필요하다. Windows에는 LUID·공유 texture/fence, Linux에는 Xlib/Wayland WSI·DMA-BUF modifier·FD 지원을 검증해야 한다. 세 타깃의 새 바이트 수와 해시는 실제 빌드 전 미확정이다.
- Java 원본 2개와 그 투영은 유지한다. 이식한 코드의 BSD 라이선스와 Flutter에서 유래한 제스처 프로토콜의 고지는 CLI 크레이트에 포함한다. 이전 포크의 해시 목록은 당시 소스의 기록으로 유지한다.

