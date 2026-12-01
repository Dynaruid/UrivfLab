# Doroti 대비 Urivf 후속 작업

작성 2026-11-28 KST · 갱신 2026-12-01 KST · 상태 **부분 완료**

구현과 공급본별 검증 결과는 11월 28일자 이력에서 확인한다. 작업 번호와 우선순위는 기존 계획을 따른다. [구현·검증 이력](history/26/11/28/work-summary.md)

| 우선순위 | 남은 작업 |
| --- | --- |
| P0 | 01 TalkBack 편집 검증, 02 Linux 설치 앱의 드롭 파일 수명 검증 |
| P1 | 04 GPU 효과 합성, 05 PlatformView 이동 중 정렬과 플랫폼 수락, 06 외부 텍스처 손실·회수, 07 OS 언어 전환, 08 ARM64 복원, 09 독립 배포형 네이티브 플러그인 |
| P2 | 11 조판·OS 접근성 좌표 및 선택 검증. 10 CustomCarousel과 12 Tauri 전체 장면 네이티브 렌더링은 아래 조건이 충족될 때 검토 |

## P0 · 접근성과 데스크톱 앱 기능

### 01 · TalkBack 편집 필드 발화와 입력 중 시맨틱스

- Android Testbed 3에서 TalkBack 탐색으로 `Window draft`에 진입하고 편집기 이름·값의 발화를 관측한다. 테스트 IME 조합 중 스크롤이나 키보드 인셋 변화가 있을 때 포커스, 시맨틱스 위치, 캐럿·선택 범위가 같은 편집 세션을 가리키는지 확인한다.
- 수정이 필요하면 증분 상태와 전체 투영의 bounds·읽기 순서·액션을 대조하고 DOM 노드와 선택 유지도 확인한다. Windows의 OS 텍스트 범위는 11에서 다룬다. [Core 투영](Urivf/src/framework/rendering/semantics-transport.ts) · [DOM 게시](Urivf/sdk/src/backends/browser/interaction.ts) · [시맨틱스 검사](Urivf/eng/check-semantics-transport.mjs)

### 02 · Linux·macOS의 드롭 파일 수명과 Finder 연동

- macOS의 Wry 드롭 좌표를 Retina 배율에 맞춰 보정하고 파일을 제공하지 않는 드래그를 파일 대상에서 제외했다. Retina 2×의 Testbed 3에 Finder로 파일을 드롭해 `apple-check.bin`의 `01 02 fe ff`를 읽었다. 창 종료와 재구독 뒤 이전 토큰의 진행 중인 읽기 결과를 거절하는 Rust 검사도 통과했다. [Tauri 드롭·파일 권한](Urivf/backend/crates/tauri-plugin-urivf-backend/src/file_drops.rs)
- macOS의 URI 드래그를 AppKit으로 시작해 각 링크를 `public.url`로 제공하고 함께 요청된 일반 텍스트를 전달한다. Testbed 3에서 `public.url`만 등록한 별도 수신 영역에 링크를 전달했고, 드래그 취소 뒤 재시도와 일반 텍스트 전용 영역 수신도 확인했다. [AppKit 드래그 송신](Urivf/backend/crates/tauri-plugin-urivf-backend/src/os_drag/macos.rs)
- 창 닫기가 확정되면 파일 권한을 회수한다. 같은 창 이름으로 다시 열었을 때 이전 읽기와 드롭 이벤트가 새 WebView에 전달되지 않도록 구독과 WebView 인스턴스를 확인한다. macOS 검증 호스트에서 Finder 드롭의 실제 읽기를 대기시킨 뒤 수신 창을 닫고 재열었다. 두 창에 같은 토큰이 발급됐지만 이전 읽기는 거절됐고, 새 파일만 `11 22 33 44`를 반환했다. 늦은 드롭 이벤트 폐기는 Rust 회귀 검사에서 확인했다. [드롭 파일 수명](Urivf/backend/crates/tauri-plugin-urivf-backend/src/file_drops.rs)
- Linux 설치 앱에서 읽기 중 실제 창 닫기와 재열기를 추가 확인한다.

### 03 · macOS 소유 모달과 네이티브 메뉴

- macOS 소유 모달을 AppKit 시트로 연결했다. Testbed 3에서 부모 창 입력 차단, 닫기 취소, 닫은 뒤 부모 창과 메뉴의 재활성화를 확인했다. 기본 창과 도구 창에서 한글 IME로 각각 `한글`, `나무`를 확정했고 도구 창의 화면 이동 중에도 기본 창 초안을 유지했다. 도구 창의 메뉴 클릭과 가속키는 각각 한 번씩 처리됐다. [AppKit 창·메뉴 호스트](Urivf/backend/crates/tauri-plugin-urivf-backend/src/desktop_windows/macos.rs)
- 기본 창·도구 창이 함께 열린 상태에서 기본 창을 닫으니 두 창과 앱 프로세스가 종료됐다. 모달을 만들기 전에 부모 창을 확인하고, AppKit 시트 연결이 실패하면 자식 창을 정리하고 초기화 오류를 돌려준다. macOS 검증 호스트에서 자식 창 생성 직후 부모 창을 숨겨 실패를 재현했다. 부모 복구 뒤 편집과 메뉴 입력을 다시 확인했고, 재시도한 시트가 정상적으로 열리고 닫혔다.
- 현재 Tauri는 macOS Liquid Glass의 Regular와 Clear 효과를 지원한다. Urivf 창 설정과 CanvasKit 표면에 연결할 때 적용 범위를 검토한다. Linux의 Acrylic 계열 창 외형도 후속 검토한다.

## P1 · 그래픽과 SDK 확장

### 04 · GPU 효과의 장면 합성

- 중첩 불투명도 레이어의 배경 효과는 해당 레이어의 표면에서 앞서 그린 픽셀을 읽고 원래 클립을 통해 합성한다. 효과의 child와 backdrop 캡처는 CanvasKit 컨텍스트를 공유한다. [CanvasKit 장면 재생](Urivf/skia/packages/web/src/replay.ts) · [효과 구현](Urivf/skia/packages/web/src/scene-effects.ts)
- `ImageFilter.webGL2Backdrop`에 WGSL 컴파일러의 GLSL ES 3.00과 바인딩을 전달한다. 디스플레이 프레임버퍼에서 필요한 영역을 GPU로 복사하고 같은 WebGL2 컨텍스트에서 FBO로 렌더링한다. 출력 텍스처는 CanvasKit에 전달하고 이전 GL 상태를 복원한다. 격리된 표면과 자식 필터에는 제공한 SkSL 대체 효과를 적용한다. [WGSL 컴파일러](tools/Urivf.Wgsl/README.md)
- Web Testbed 3 `beb07ec550b5`를 Chrome의 `direct`·`worker-transfer`·`worker-shared`로 실행했다. 중첩 알파와 WGSL 샘플의 상하 픽셀, uniform 변경과 WebGL 컨텍스트 복구를 확인했다. direct 검사 한 실행에서 WGSL 출력 이미지 생성과 해제가 각각 129회였으며 복구 뒤 각각 161회였다. 정지 상태의 WGSL 샘플은 280×112 픽셀이다. [Testbed 검사](Urivf/eng/check-work-web.mjs)
- Windows x64 Testbed 3 `414ba9d8f338`의 WebView2에서 세 렌더 모드의 중첩 알파, WGSL uniform 변경, 컨텍스트 복구 뒤 픽셀을 확인했다. 실행한 앱의 프런트엔드 빌드 ID와 내장 자산을 패키지와 대조했다. [Windows 검사](Urivf/eng/check-tauri-windows.mjs)
- 추가 수락에는 비사각형 클립·복합 변환의 픽셀 경계, 격리된 캡처 표면의 GLSL 공유, 캡처 면적·GPU 메모리·CPU 제출 비용 측정이 남아 있다. [Testbed 검사](Urivf/eng/check-work-web.mjs)

### 05 · PlatformView의 이동 중 정렬과 교차 합성

- Windows의 DirectComposition 커밋과 CanvasKit 프레임 제출에서 슬롯이 적용되는 시점을 먼저 대조한다. Testbed 3의 EDIT·Skia 버튼·CanvasKit 슬롯·내장 WebView2를 같은 DXGI 프레임에서 읽어 스크롤·네 모서리 드래그 중 상대 오차를 확인한다. 드래그 중 125%·200% 모니터를 오갈 때의 정렬, 실제 스크롤바·캐럿·Tab·IME·접근성, 장시간 GPU 메모리도 확인한다. [Windows 배치](Urivf/sdk/tooling/cli/templates/tauri/src/windows_platform_views.rs) · [내장 WebView2](Urivf/sdk/tooling/cli/templates/tauri/src/windows_webview.rs)
- Galaxy S25 ARM64에서 실제 편집기에 포커스를 주고 글자가 바뀌는 입력을 확인한 뒤 전경 켜기·끄기의 입력 표시 지연을 비교한다. Linux ARM64 장치에서 설치한 DEB의 GTK 편집기·Skia 전경과 입력을 확인한다. [W9 재개 지점](history/26/11/27/work9-summary.md#재개-지점)
- Apple Silicon에서 Xcode 27.2로 Testbed 3의 macOS `.app`·`.dmg`, iOS Simulator `.app`, 실기기용 개발 서명 `.ipa`를 빌드했다. 초기 Apple 검증의 공통 프런트엔드 빌드 ID는 `7e5a4eb20cac`로 시작하며 Rust 타깃은 각각 `aarch64-apple-darwin`, `aarch64-apple-ios-sim`, `aarch64-apple-ios`다. 후속 macOS 패키지 빌드 `35fe79f449ea`의 DMG 체크섬을 검증했다. 실기기용 IPA를 일반 CLI로 iPhone 12에 설치·실행했다. Simulator는 패키지 빌드까지 확인했고 iOS 런타임 검증은 실기기에서 진행했다. [Apple 실행 명령](history/26/11/27/work9-summary.md#apple-실행-명령)
- AppKit 배치를 창의 콘텐츠 영역에 맞췄다. Retina 2×에서 판독한 편집기 상단과 프런트엔드 위치가 일치했고 실제 `+` 클릭에 카운터가 한 번 증가했다. 한글 IME, Tab·Shift+Tab, 인앱 모달 복귀 후 편집값 유지를 확인했다. VoiceOver 자막에서 편집기 이름, 텍스트 편집 역할, 캐럿 위치와 값을 확인했다. 디스플레이 간 이동과 배율 변경은 남아 있다. [AppKit 배치](Urivf/sdk/tooling/cli/templates/tauri/src/apple_platform_views_macos.rs)
- iPhone 12에서 UIKit 편집기와 Skia 전경을 표시했고 `+` 터치 한 번에 카운터가 한 번 증가했다. 소프트웨어 키보드가 열려도 편집 영역이 보였고 한글 `나무`를 확정한 뒤 인앱 모달을 닫아도 값이 유지됐다. 키보드 프레임 변화에 따른 인셋 값은 추가 확인한다. iOS VoiceOver 발화는 이번 검증에서 제외했다.
- `PlatformEffect`는 사각형 DOM 뷰와 iframe 위에서 HTML 요소의 `backdrop-filter`로 배경과 앱 그림을 흐린다. Windows에서는 필요한 영역의 CanvasKit 레이어와 Win32 EDIT·스크롤바·버튼의 라이브 표면을 페인트 순서대로 합성하고 한 번 흐린다. EDIT 경계를 포함한 효과 출력은 오버레이 경계로 자르고 뒤이은 틴트와 전경을 그 위에 합성한다. 입력 영역에 DOM이나 독립 HWND가 겹치거나 불투명한 CanvasKit 배경을 얻지 못하면 표면별 필터와 틴트 경로를 사용한다. Windows에서는 네이티브 표면 뒤로 들어가는 DOM 슬롯의 겹침을 허용한다. DOM 슬롯이 네이티브 표면보다 앞에 있어야 하는 장면은 뷰 대체 경로를 사용한다. [위젯](Urivf/src/framework/widgets/platform-effect.ts) · [브라우저 합성](Urivf/sdk/src/backends/browser/platform-views.ts) · [Windows 합성](Urivf/sdk/tooling/cli/templates/tauri/skia-foreground/src/win32.rs)
- Testbed 3의 **Platform views** 첫 장면에서 배경 체크무늬의 블러를 켜고 끌 수 있다. Windows 패키지 `30618c93f914`의 `direct` 모드 화면에서 같은 두 타일의 최대 RGB 채널 차이가 블러를 끄면 127, 켜면 16이었다. [장면](sample/urivf-testbed-app-3/src/platform-views-gallery.ts) · [Windows 화면 검사](Urivf/eng/fixtures/testbed-win32-platform-views.mjs)
- Windows x64 패키지 `5e282dbcd531`의 화면에서 같은 EDIT 영역의 가로 픽셀 차이 합이 블러를 끄면 452,212, 켜면 135,478이었다. 효과 바깥 픽셀과 EDIT 핸들을 유지했고, 블러를 켠 상태에서 텍스트를 지우면 화면에 반영됐다. [EDIT 픽셀 검사](Urivf/eng/fixtures/testbed-win32-platform-views.mjs)
- Windows x64 패키지 `a847b6f5330f`의 200% 화면에서 EDIT 아래 경계를 가로지르는 인접 행의 평균 녹색 채널 차이 최댓값이 세 렌더 모드 모두 블러를 끄면 69.5, 켜면 1.5였다. 오버레이 밖에서 같은 경계를 측정한 값은 일치했다. 블러를 끄고 켜도 HWND를 유지했고, 입력과 스크롤바, Tab·Shift+Tab, 모달 복귀를 확인했다. [경계 픽셀 검사](Urivf/eng/fixtures/testbed-win32-platform-views.mjs)
- Chrome의 세 렌더 모드에서 교차 출처 iframe의 줄무늬 대비가 줄고 내부 색 변화가 효과에 반영되는 것을 확인했다. 전경 버튼 픽셀·DOM 입력·초점 순서·뷰 이동과 폐기도 확인했다. Windows 배치 계획 검사에서는 가림으로 대체 장면을 표시한 뒤 DOM을 뒤로 옮겼을 때 기존 네이티브 뷰가 복귀했다. [DOM 검사](Urivf/eng/check-platform-views-dom.mjs) · [수명 검사](Urivf/eng/check-platform-view-lifecycle.mjs)
- Windows 패키지 `414ba9d8f338`의 세 렌더 모드에서 로컬 iframe의 라이브 블러를 확인했다. direct에서는 틴트 전환, Win32 EDIT 핸들 유지, UI Automation·MSAA, Tab 복귀, 스크롤바, 모달 복귀와 두 네이티브 컨트롤을 확인했다. [Windows 검사](Urivf/eng/check-tauri-windows.mjs)
- WebView 109에서 시작할 수 있도록 스타일시트 글꼴 로더의 취소 신호와 URL 파싱을 보완했다. Android x64 에뮬레이터에 Debug APK `414ba9d8f338`를 설치해 APK 해시를 대조하고, 틴트 전환, EditText 터치·입력, 키보드 인셋, 모달·회전·백그라운드 복귀와 기존 입력값 유지를 확인했다. [Android 검사](Urivf/eng/check-tauri-android-platform-views.mjs)
- 내장 WebView2 등 별도 OS 표면의 라이브 효과에는 호스트별 배경 소스가 필요하다. 해당 경로와 DOM·OS 전경이 교차하는 나머지 순서를 설계하고, 모달·컨텍스트 복구·늦은 생성·창 닫기 중 편집 상태와 자원 수명을 확인한다. 배포형 팩터리 등록은 09와 연결한다. [PlatformView 수명 검사](Urivf/eng/check-platform-view-lifecycle.mjs)

### 06 · 외부 텍스처의 종단 손실과 Stop 후 자원 회수

- 동영상 디코더, `TextureSource` 공급·업로드 큐, GPU 완료, 실제 표시 단계의 프레임 수와 손실을 각각 계측한다. 반복 Stop·재생성·뷰 닫기 뒤 카메라 트랙, 대기 중인 프레임, 이미지와 GPU 자원 반환을 확인한다. [Testbed 장면](sample/urivf-testbed-app-3/src/scene-texture.ts) · [Core 텍스처](Urivf/src/framework/widgets/texture.ts)
- Android AHB·Surface와 Windows D3D11의 제로카피는 호스트·컨텍스트가 지원하는 공유 형식, 동기화와 자원 반환 계약을 확인한 뒤 연결한다. 복사 비용과 프레임 손실을 기존 RGBA 경로와 비교하고, 대체 경로와 컨텍스트 복구를 확인한다.

### 07 · Windows·Apple·Linux의 OS 언어 전환

- macOS Demo에서 시스템 기본 한국어를 읽고 명시적 영어 선택 뒤 `System`으로 돌아가 한국어 날짜 표시가 복구되는 것을 확인했다. macOS와 iOS 실기기용 Demo는 같은 프런트엔드 빌드 ID `f233d8502209`로 빌드했다.
- iPhone 12의 Demo를 `-AppleLanguages '(fr, ar, ko-KR)'`로 실행했다. `System`은 지원하는 첫 언어인 아랍어와 RTL 날짜 대화상자를 표시했고 명시적 한국어 선택을 우선했다. `System`을 다시 선택하니 아랍어가 복구됐다. [호스트 언어 조회](Urivf/backend/crates/tauri-plugin-urivf-backend/src/locale_preferences.rs)
- Windows와 Apple 기기의 실제 OS 우선 언어 변경, Linux에서 앱 실행 중 시스템 언어 변경을 확인한다. 호스트가 앱 재시작을 요구하는 경우 전환 반영 시점을 기록한다. [변경 반영](Urivf/sdk/src/backends/browser/platform-messages.ts)
- Demo의 `System` 선택에서 지원 언어 우선순위와 fallback을 확인한다. 명시적으로 선택한 앱 언어의 우선순위를 유지하고, 열린 날짜 대화상자와 편집기의 RTL·초안·선택·IME가 지원되는 전환에서 같은 상태를 유지하는지 확인한다. [Demo 현지화 검사](sample/urivf-demo-app/eng/check-localization.mjs)

### 08 · Android ARM64에서 생명주기와 초안 복원

- ARM64 실기기에 설치한 Testbed 3에서 홈 이동·복귀와 백그라운드 프로세스 종료·새 프로세스 실행을 각각 확인한다. 생명주기 이벤트와 함께 선택 화면·편집 초안이 복원되는지 확인한다. [Testbed 복원 장면](sample/urivf-testbed-app-3/src/host-services.ts) · [Tauri 체크포인트](Urivf/backend/crates/tauri-plugin-urivf-backend/src/restoration.rs)

### 09 · 독립 배포형 네이티브 플러그인 공급

- 별도 패키지가 선언한 RID·ABI·네이티브 자산을 CLI에서 검증하고 대상별 공급에 포함한다. 기존 타입 있는 플러그인 호출·이벤트와 Rust 등록, 창별 명령 권한을 사용한다. [공개 플러그인 계약](Urivf/sdk/src/platform-plugin.ts) · [Tauri 호스트 생성](Urivf/sdk/tooling/cli/src/tauri-host.mjs)
- 독립 스타터가 패키지를 설치하고 일반 CLI 경로로 빌드해 네이티브 호출·이벤트·구독 해제를 확인한다. 대상에 맞지 않는 RID·ABI, 자산 누락·버전 불일치와 권한이 없는 창의 거절을 검증한다. [독립 스타터 검사](Urivf/eng/check-work-starter.mjs)

## P2 · 위젯과 렌더링 품질

### 10 · 사용자 효과가 필요한 캐러셀

- 앱에서 무한 루프, 항목 겹침 제어, 정규화된 위치별 효과가 필요해지면 CustomCarousel을 검토한다. 정밀 휠·드래그·프로그램 이동 뒤 스냅 동작과 루프 경계에서의 항목 상태 유지를 확인한다. [Doroti CustomCarousel](../DorotiLab/packages/Doroti.CustomCarousel/README.md) · [Urivf Material Carousel](packages/material/src/carousel.ts)

### 11 · OS 텍스트 범위와 CanvasKit 조판 결과 대조

- Windows Demo의 태국어·크메르어·아랍어·한글·ZWJ/결합 문자에서 UI Automation의 문자·클러스터별 화면 좌표와 CanvasKit 조판 좌표를 같은 텍스트 범위 및 배율로 대조한다.
- UI Automation에서 범위를 직접 선택해 DOM·EditContext·Core의 선택과 캐럿에 반영되는지 확인한다. 차이가 생기면 조판·좌표 변환·선택 전달의 어느 단계에서 발생하는지 확인해 해당 경로를 수정한다. [CanvasKit 문단](Urivf/skia/packages/web/src/library.ts) · [EditContext](Urivf/sdk/src/backends/browser/edit-context.ts) · [Windows 검사](Urivf/eng/check-tauri-windows.mjs)

### 12 · Tauri 전체 장면 네이티브 렌더링 검토

- 문단·이미지·Picture·레이어 필터를 일관되게 재생할 공급 후보가 생기면 현재 CanvasKit WebGL2와 같은 앱·장면·기기에서 비교한다. 입력·시맨틱스 일치, 복구, 초기 로드, GPU 메모리, 입력에서 GPU 제출·완료·표시까지의 지연을 확인해 채택을 판단한다. [현재 Skia 공급](Urivf/skia/README.ko.md) · [WebGL2 기준 측정](history/26/11/25/work4-summary.md)

## 공통 검증 기준

- 공개 SDK 공급본과 일반 CLI로 영향받는 Demo·Testbed 3·독립 스타터를 실행한다. Web/PWA와 설치 Tauri의 프런트엔드 빌드 ID, 렌더러 및 해당 네이티브 ABI를 대조하고, 변경에 관련된 입력·날짜·클립보드·Acrylic·WebView 회귀를 확인한다. [CLI 실행 안내](Urivf/sdk/tooling/cli/README.ko.md)
- Android x64 에뮬레이터와 ARM64 실기기 결과를 각각 기록한다. 플랫폼별 기능 동작, 보조기술 발화, 입력·화면 표시·성능, 서명·배포는 관측한 범위를 기록한다. 자동 검증은 호출당 20분 제한을 적용하고 검증용 임시 산출물은 종료 시 정리한다. [Android 검사](Urivf/eng/check-tauri-android-platform-views.mjs) · [저장소 검증 지침](.github/copilot-instructions.md)
