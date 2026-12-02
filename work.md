# Urivf WebView·CanvasKit 제품 경로 정리 계획

**2026-12-02 완료.** 남은 자체 C++ 원본 21개와 헬퍼 항목을 정리하고 독립 Rust 검사 크레이트를 SDK 패키지 밖으로 옮겼다. 새 CLI를 설치한 Testbed 3의 Web·Windows 패키지를 빌드하고 실행했다. [파일별 대응과 타깃별 검증 결과](Urivf/engine/coverage.md#정리-후-검증-2026-12-02)

## 현재 앱이 사용하는 경로

| 기능 | 제품에서 호출하는 코드 | 정리할 때 지킬 동작 |
| --- | --- | --- |
| 화면과 문단 | Web 및 Tauri의 WebView는 [DOM 앱 진입점](Urivf/sdk/src/frontend/dom/application.ts)에서 [CanvasKit](Urivf/sdk/src/backends/browser/canvaskit.ts)을 로드한다. [WebSkiaLibrary](Urivf/skia/packages/web/src/library.ts)가 문단을 생성·조판하고 범위 상자와 좌표에 해당하는 글자 위치를 조회한다. | 그린 문단과 질의하는 문단의 일치, UTF-16 위치, 재조판·해제 후 이전 리소스 처리 |
| 일반 텍스트 입력과 접근성 | 브라우저 백엔드가 [텍스트 입력](Urivf/sdk/src/backends/browser/edit-context.ts)과 [DOM 접근성 트리](Urivf/sdk/src/backends/browser/interaction.ts)를 Core에 연결한다. | 한글 조합, 선택과 포커스, 접근성 액션, 뷰 해제 |
| 네이티브 플랫폼 뷰 | [Tauri 호스트 생성기](Urivf/sdk/tooling/cli/src/tauri-host.mjs)가 앱 선언과 타깃에 따라 OS 편집기와 CPU Skia 전경을 연결한다. [전경 크레이트](Urivf/sdk/tooling/cli/templates/tauri/skia-foreground/src/lib.rs)는 플랫폼 뷰 위의 도형 명령을 재생한다. | Win32 EDIT, Android EditText, Linux GTK, Apple 시스템 편집기의 입력과 수명, 플랫폼 뷰 위 전경의 위치와 합성 순서 |

기준 커밋 `108de1c`의 자체 C++ 원본 26개 가운데 5개는 이전 작업에서 정리했다. 이번에 정리한 21개는 Windows 상호운용 11개, 네이티브 문단 질의 2개, Vulkan·Graphite 8개다. [대응표](Urivf/engine/coverage.md)에 각 파일의 이전 호출자와 현재 제품 경로를 기록했다. 구형 Hermes용 TSF·UIA, 별도 SkParagraph·ICU 공급, Graphite/Vulkan 장치·공유 텍스처·DMA-BUF 이식과 빌드는 이번 제품 작업 범위에서 제외했다. 외부 Skia와 CanvasKit 빌드 소스는 유지했다. 후속 정리에서 구형 Android 입력 Java 2개와 그 투영 목록을 제거했다.

## 실행 결과

1. 원본의 include와 이전 투영 경로를 생성 호스트의 Cargo 의존성, 타깃별 소스 선택, 독립 테스트·프로브의 입력과 대조했다. Android 플랫폼 뷰는 [Kotlin 플러그인](Urivf/sdk/tooling/cli/templates/tauri/android/PlatformViewsPlugin.kt)에서 시스템 EditText를 생성한다.
2. WebView 본문·텍스트 입력·시맨틱스 및 OS 편집기 위 전경의 소유자를 추적했다. 제품은 기존 CanvasKit·DOM·플랫폼 뷰 경로에서 해당 동작을 제공한다.
3. CLI 템플릿에 있던 독립 크레이트 23개 파일을 라이선스와 함께 [엔진 루트](Urivf/engine/Cargo.toml)로 옮겼다. Testbed 3의 패키지와 잠금 파일에 새 CLI 아카이브를 반영하고 설치본을 대조했다. 이후 구형 Vulkan 장치 전용 모듈과 Graphite 심볼 조사 명령, 호출자가 없는 Core·SDK 내부 변환기 2개를 정리했다.

## 검증과 완료 기준

- 코드와 호출 관계를 먼저 확인하고, 수정한 계약에 맞는 기존 검사를 테스트당 20분 이내로 실행한다. CanvasKit 공급·재생에는 [CanvasKit 검사](Urivf/eng/check-web-canvaskit.mjs), 프레임 명령에는 [frame wire 검사](Urivf/eng/check-web-frame-wire.mjs), 접근성 게시에는 [semantics transport 검사](Urivf/eng/check-semantics-transport.mjs)를 사용한다.
- 네이티브 플랫폼 뷰나 SDK 공급을 변경하면 영향받는 타깃의 Testbed 3에서 해당 경로를 확인한다. 편집기를 바꿨다면 생성·입력·해제, 전경을 바꿨다면 편집기 위 도형의 위치와 순서를 확인한다. 전체 SDK 재빌드나 모든 기기 재설치는 기본 절차에서 제외한다.
- 정리 대상 21개 각각에 제품 대응 경로 또는 구형 호스트 전용이었다는 근거가 있고, 제거한 파일을 가리키는 활성 빌드·패키지 참조가 없어야 한다. 변경된 소비 경로의 빌드·동작 확인 결과와 실행하지 못한 타깃을 대응표에 적는다.

## 이전 제품 검증 기록 (2026-12-02)

Testbed 3의 최종 Windows·Android 양 ABI·Linux x64 패키지에서 확인한 공통 프런트엔드 빌드 ID는 `2b684f9ae36c975206dd5830b89fd7e463d20aa4f3357c77bf4c494d8f42d88f`이다.

| 범위 | 판정과 근거 |
| --- | --- |
| 설치된 SDK | Testbed 3의 설치본에서 Rust 크레이트 23개 파일의 해시를 원본과 대조했다. 선택 기능을 켠 Rust 테스트 13개와 Windows 전경 테스트 4개가 통과했다. 기존 전경 테스트가 제거된 `queue_shift`를 호출하던 부분은 다음 프레임을 prepare·queue·present하는 공개 API로 갱신했다. |
| Web | SDK와 Testbed 3 Web 빌드, frame wire, semantics transport, CanvasKit 공급·재생·줄바꿈 검사 통과. 브라우저에서 PWA의 `/`와 `/demo/` 배포 경로로 Wasm을 기동했다. Web 빌드 ID는 `0fd360e7650d03e5c55050852dbfe211d9bbe1078493b1a8b92b035c150617fb`이다. |
| Windows | Testbed 3 EXE와 NSIS 빌드. 실제 EDIT의 텍스트 설정과 변경 통지가 같은 65,536 UTF-16 단위를 사용하도록 수정했다. 한도에 맞는 한글·이모지 전체 문자열, 초과·NUL 거부, 원래 값 보존을 실제 HWND에서 확인했다. |
| Android | Galaxy S25의 arm64-v8a와 x64 에뮬레이터에서 각 ABI의 디버그 APK를 설치했다. 직접 렌더링, 네이티브 EditText·터치·키보드, 모달, 복원, 이전 소유자 해제를 `--lifecycle`로 확인했다. |
| Linux | WSL Ubuntu x64에서 SDK 소비 앱을 빌드하고 ELF와 deb를 생성했다. X11/Xvfb에서 실제 GTK 편집기를 AT-SPI로 찾아 창 크기 변경 후 표시, dispose 후 제거, 재생성 후 표시를 확인했다. |
| Apple | 사용자 지정에 따라 macOS·iOS의 빌드·실기기 표시와 해제를 이번 검증에서 `PARTIAL`로 기록했다. |
