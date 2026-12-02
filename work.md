# Urivf 엔진 C++ → Rust 재구현 계획

**현재 상태는 일시정지(PARTIAL)다. 재개하면 아래 1번의 Rust 코드 수정부터 시작한다.** 기준 커밋 `108de1c`의 자체 C++ 원본 26개 중 Windows 입력 3개와 폰트 서비스 2개를 정리했다. 남은 21개는 Windows 상호운용 11개, Skia 문단 질의 2개, Vulkan·Graphite 8개다. 이미 이식한 심볼과 남은 호출자는 [파일별 대응표](Urivf/engine/rust/coverage.md)에 있다.

## 재구현 순서

- [ ] **1. Windows 텍스트 저장소의 속성 반환을 구현한다.** 첫 수정 파일은 [acp.rs](Urivf/sdk/tooling/cli/templates/tauri/engine/src/acp.rs)다. 현재 `RequestSupportedAttrs`는 요청을 저장하지 않고 `RetrieveRequestedAttrs`는 항상 0건을 반환한다. [TextInputStore.h](Urivf/engine/platform/windows/interop/TextInputStore.h)의 두 메서드와 `requestAttributes`를 기준으로 요청된 속성을 보관하고, 호출자가 받을 수 있는 개수만큼 꺼내 준다. 값 요청 플래그에 따라 읽기 전용 상태와 `ITfInputScope`를 반환하고 편집기 설정이 바뀌면 구독 중인 TSF sink에 알린다.
- [ ] **2. Windows 편집과 접근성의 남은 동작을 이식한다.** 기존 Rust 문서·TSF 구현에 포커스 복원, 키 메시지 처리, 지연된 편집 응답의 소유자·세대 검사를 연결한다. 이어서 원본 패킷의 크기·범위 제한과 UI Automation 트리의 변경 알림, 텍스트 범위 탐색·선택·화면 좌표를 구현한다. 문단 좌표는 기존 Rust 문단 티켓과 화면 변환을 재사용한다. 구형 Hermes 호스트 전용 동작은 독립 모듈에 두고, 제품의 WebView와 Win32 EDIT는 각자의 입력·접근성 제공자를 사용한다. [원본 헤더](Urivf/engine/platform/windows/interop) · [Rust 엔진 모듈](Urivf/sdk/tooling/cli/templates/tauri/engine/src)
- [ ] **3. 네이티브 문단의 생성과 질의를 연결한다.** 소유자·세대·재조판 무효화와 Skia 범위·hit 질의는 이미 Rust에 있다. 네이티브 문단을 만드는 경로에서 같은 Skia 인스턴스의 문단을 등록하고 조회·해제하도록 연결한다. 조판을 사용하는 타깃에는 기존 `native-paragraph` 기능과 같은 revision의 textlayout·ICU 공급을 적용한다. 마지막 C++ 호출자를 옮긴 뒤 문단 원본 2개를 정리한다. [문단 원본](Urivf/engine/render/skia) · [기존 Rust 어댑터](Urivf/sdk/tooling/cli/templates/tauri/engine/src/skia_paragraph.rs)
- [ ] **4. Vulkan 장치와 Graphite 제출 경로를 구현한다.** Rust 장치가 인스턴스·큐·스왑체인과 종료를 소유하게 하고 기존 프레임 대여 게이트를 연결한다. 고정 바이너리에 Graphite 생성·제출 심볼이 빠져 있다는 조사 결과를 출발점으로 삼는다. Windows·Linux 선택형 타깃에 같은 Skia revision의 Graphite/Vulkan 빌드와 필요한 바인딩을 공급하고 Recorder 생성, 오프스크린 표면, 제출·회수를 연결한다. 이어서 Windows 공유 텍스처·펜스와 Linux DMA-BUF 내보내기를 이식한다. 공급이 막히면 해당 연결만 `PARTIAL`로 두고 독립적인 장치·자원 수명 코드는 계속 작성한다. [Vulkan 원본](Urivf/engine/render/vulkan) · [누락 심볼과 공급 조건](Urivf/engine/rust/coverage.md#공급-경계)
- [ ] **5. 교체한 기능을 SDK에 싣고 남은 원본을 정리한다.** 각 기능의 Rust 구현과 실제 호출자를 연결하면서 CLI 템플릿, Cargo 의존성·잠금 파일과 빌드 캐시 키를 필요한 만큼 갱신한다. 마지막 C++ 참조가 사라진 파일은 [헬퍼 목록](Urivf/engine/vendor/helper-sources.json)의 해당 항목과 함께 정리한다. Android Java 2개, 외부 Skia와 선택적 CanvasKit 빌드 소스는 이번 전환 범위 밖이다. 이식 코드의 라이선스 고지는 SDK에 포함한다.

## 구현 후 확인과 완료 기준

원본과 Rust 코드에서 차이를 읽고 같은 기능의 수정을 묶어 적용한 뒤, 바꾼 계약을 다루는 가장 좁은 기존 테스트를 실행한다(테스트당 20분 제한). 예를 들어 1번은 속성 요청 뒤 실제 반환된 종류·값·개수를 확인한다. 기존 TSF 테스트가 이 동작을 다루지 않으면 그 사례만 추가한다. SDK 공급이나 호스트 연결까지 바꾼 묶음은 영향받는 소비 앱의 해당 경로에서 한 번 더 확인한다.

기존 SDK 전체 빌드, 플랫폼별 설치·실기기 조작, Graphite 아카이브 재검사는 재개 절차에서 제외한다. 새 변경이 해당 경로에 영향을 주거나 구체적인 회귀가 있을 때 해당 검사만 선택한다.

원본 26개의 동작을 Rust 또는 기존 제품 구현에 대응시키고, 변경된 SDK 소비 경로가 이전 C++ 경로 없이 빌드·실행되면 전환을 완료한다. 구현했지만 특정 호스트에서 실행하지 못한 부분과 외부 공급이 필요한 미구현 부분은 대응표에 구분해 남긴다.

## 중단 전 실행 결과 (2026-12-02)

프레임 대여·종료, UTF-16 편집, 문단 세대와 별도 Windows 조판 공급은 독립 검사까지 마쳤다. 실제 Windows TSF 한글 조합과 정밀 트랙패드 팬·재접촉도 확인했다. 기본 전경의 네이티브 조판 공급, 구형 호스트의 TSF·UIA 계약, Graphite 장치 경로는 중단 시점에 부분 이식 상태였다.

Testbed 3의 최종 Windows·Android 양 ABI·Linux x64 패키지에서 확인한 공통 프런트엔드 빌드 ID는 `2b684f9ae36c975206dd5830b89fd7e463d20aa4f3357c77bf4c494d8f42d88f`이다.

| 범위 | 판정과 근거 |
| --- | --- |
| 설치된 SDK | Testbed 3의 설치본에서 Rust 크레이트 23개 파일의 해시를 원본과 대조했다. 선택 기능을 켠 Rust 테스트 13개와 Windows 전경 테스트 4개가 통과했다. 기존 전경 테스트가 제거된 `queue_shift`를 호출하던 부분은 다음 프레임을 prepare·queue·present하는 공개 API로 갱신했다. |
| Web | SDK와 Testbed 3 Web 빌드, frame wire, semantics transport, CanvasKit 공급·재생·줄바꿈 검사 통과. 브라우저에서 PWA의 `/`와 `/demo/` 배포 경로로 Wasm을 기동했다. Web 빌드 ID는 `0fd360e7650d03e5c55050852dbfe211d9bbe1078493b1a8b92b035c150617fb`이다. |
| Windows | Testbed 3 EXE와 NSIS 빌드. 실제 EDIT의 텍스트 설정과 변경 통지가 같은 65,536 UTF-16 단위를 사용하도록 수정했다. 한도에 맞는 한글·이모지 전체 문자열, 초과·NUL 거부, 원래 값 보존을 실제 HWND에서 확인했다. |
| Android | Galaxy S25의 arm64-v8a와 x64 에뮬레이터에서 각 ABI의 디버그 APK를 설치했다. 직접 렌더링, 네이티브 EditText·터치·키보드, 모달, 복원, 이전 소유자 해제를 `--lifecycle`로 확인했다. |
| Linux | WSL Ubuntu x64에서 SDK 소비 앱을 빌드하고 ELF와 deb를 생성했다. X11/Xvfb에서 실제 GTK 편집기를 AT-SPI로 찾아 창 크기 변경 후 표시, dispose 후 제거, 재생성 후 표시를 확인했다. |
| Apple | 사용자 지정에 따라 macOS·iOS의 빌드·실기기 표시와 해제를 이번 검증에서 `PARTIAL`로 기록했다. |
| Graphite | Windows x64·Linux x64/arm64의 CPU 및 Vulkan 아카이브 6개를 검사했다. 필요한 Graphite 심볼과 타깃별 후보 해시·크기 차이는 [공급 경계](Urivf/engine/rust/coverage.md#공급-경계)에 있다. |
