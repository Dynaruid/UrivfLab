# Urivf Taffy 레이아웃 엔진 개발 계획

작성일 2026-12-05 · 설계 검토 기준 `4a3c688` · 상태 **T1~T7 구현 및 배포·성능 판정 완료 · 기존 TS 대비 성능 개선 미달 · Apple 앱 실행 미검증**

**Urivf Taffy**는 뷰마다 제약 전파, 자식 측정, 배치와 증분 재계산을 담당한다. **같은 Rust 엔진을 웹에서는 WASM으로 빌드하고, 네이티브에서는 앱의 Tauri 호스트 바이너리에 링크한다.** `Urivf/sdk/bindings`에서 생성한 클라이언트를 통해 웹은 WASM 함수를, 네이티브 WebView는 Tauri의 `invoke`로 호스트에 등록된 Rust 함수를 호출한다. 첫 대상은 Testbed의 `Wrap`이며, 최종 구현 범위는 Core, Material, Cupertino, Sliver와 사용자 정의 레이아웃이다.

**교체 원칙.** 레이아웃 엔진은 하위 호환을 끊고 직접 교체한다. 각 연산을 Taffy에 연결하는 변경에서 기존 구현과 폐기할 공개 진입점을 삭제하고 저장소 내 호출부·샘플·테스트를 함께 수정한다. 외부 소비자를 위한 마이그레이션 도구·가이드, 호환 별칭, 구버전 유예 기간은 두지 않는다. T1~T7은 구현 순서이며, 교체한 연산은 제품에서 Taffy로만 실행한다. 웹 모듈 로드 실패, 네이티브 호스트 연결 실패, 계약 버전 불일치는 타깃을 명시한 초기화 오류로 보고한다.

## 후속 작업 · Android WebView 일반 스크롤

2026-12-06 첫 측정과 중간 저장

- Galaxy S25(SM-S931N)에서 기존 ARM64 Release의 Fast adaptive, 강도 20을 측정했다. 목록 맨 위에서 화면 좌표 (780, 2040) → (780, 1080)을 85ms에 스와이프하고, 처음 움직인 뒤 100~1100ms 동안 녹화 영상에서 실제 행이 이동한 프레임을 셌다. 3회 결과는 91·89·84 FPS, 프레임 간격 p95 중앙값은 25.1ms, 가장 긴 간격은 57.9ms였다. 블러를 끈 대조 측정은 89·95 FPS였다.
- 새 행의 텍스트를 배치할 때 이전 형제 행에서 Rust가 요청했던 측정 순서와 제약을 활용하도록 수정했다. 새 문단의 실제 크기를 측정해 첫 레이아웃 요청에 넣는다. 크기가 달라지면 이후 제약은 Rust가 다시 계산한다. 동일한 행, 텍스트 너비 변경, 행 간격 변경을 다룬 회귀 테스트 1건이 통과했다.
- 1차 수정 APK를 갤럭시에 설치하고 실행했다. 설치본 SHA-256은 `7e592441196efbeea7a92aad042460b7f3d85c5a93b2366f6f08291ff7edccd0`이다. 기존 자식을 재사용하는 트리나 인스턴스별 레이아웃 훅이 있는 문단을 제외하는 마지막 조건은 로컬 소스에만 반영했다.
- 이 시점에는 최종 소스의 회귀 테스트, ARM64 Release 재빌드와 설치, 변경 후 실기기 측정이 남아 있었다.

2026-12-06 일반 스크롤 개선 및 실기기 검증 완료

- Galaxy S25에서 블러를 끈 목록과 별도의 Fonts 화면을 사용했다. 실제 ARM64 Release에 테스트용 Android instrumentation을 연결해 WebView의 Chromium 합성 프레임 제출과 CanvasKit의 WebGL2 프레임 제출을 각각 셌다. 측정 구간에 제출된 캔버스 프레임은 GPU 펜스 완료까지 확인했다. 위의 화면 녹화와는 측정 지점이 다르다.
- [WebView 측정 도구](Urivf/tests/android-webview-scroll.mjs)는 화면별로 예열 1회 이후 같은 제스처를 5회 반복한다. 관성 구간은 85ms 스와이프에서 손을 뗀 뒤 100~1100ms, 드래그 구간은 650ms 스와이프에서 손을 댄 뒤 100~550ms다. FPS와 p95는 각 회차에서 산출한 뒤 중앙값을 취한다.
- 기본 `ListView`의 가변 높이 행은 Rust가 반환한 끝 좌표와 다음 행 요청을 기억한다. 같은 자식의 인덱스, 시작 좌표, 실측 높이가 일치하고 끝 좌표가 현재 캐시 범위 안에 있을 때만 그 응답을 재사용한다. 고정·프로토타입 높이 목록은 패딩 없이도 실제 행 범위와 일치하는 엔진 배치를 사용한다. 이미 도착한 스크롤 계획은 동기적으로 소비한다.
- Android의 Tauri가 1024~2047바이트 레이아웃 응답을 한 번의 WebView 콜백으로 전달하게 했다. 디코더는 같은 바이트를 받는다. 관성 스크롤에서 관측한 대표 응답 크기는 1144·1172·1348바이트였다.
- Testbed 3 Typography의 같은 최종 Release에서 해당 목록의 행 배치 응답 재사용만 일시적으로 해제해 대조했다. 합성 FPS 중앙값은 재사용 시 120.0, 해제 시 55.6이었다. 별도의 450ms 드래그 추적에서 설치 전·후 `list_advance` 호출은 544회에서 0회로 줄었다. 최종본에서도 그 구간의 뷰포트 시작과 종료 배치는 각각 53회 실행됐다.

Galaxy S25의 WebView 합성 프레임 제출 결과. 좌표는 세로 1080×2340 화면의 실제 픽셀이며, 모든 스와이프의 x는 780이다.

| 화면 | 동작 및 y 좌표 | 수정 전 FPS | 최종 FPS | 수정 전 → 최종 프레임 간격 p95 |
| --- | --- | ---: | ---: | ---: |
| Testbed 3 Typography | 드래그 1900 → 1540 | 57.8 | 120.0 | 33.38 → 8.64ms |
| Testbed 3 Color | 관성 1900 → 940 | 115.0 | 113.0 | 11.72 → 16.13ms |
| Cupertino2 블러를 끈 목록 | 관성 2040 → 1080 | 118.0 | 118.0 | 8.87 → 8.73ms |
| Cupertino2 블러를 끈 목록 | 드래그 2040 → 1080 | 120.0 | 120.0 | 8.71 → 8.69ms |
| Cupertino2 Fonts | 드래그 1900 → 1740 | 115.6 | 115.6 | 8.87 → 8.92ms |

Color 화면의 같은 최종 APK에서 행 배치 재사용을 해제한 대조 결과는 114 FPS, p95 16.25ms였다. 이 장면의 관성 스크롤은 재사용에 따른 개선을 확인하지 못했다.

Cupertino2 블러를 끈 목록의 관성 구간에서 WebView가 Tauri 채널 응답을 추가로 가져간 횟수는 1초당 중앙값 132회에서 0회로 줄었다. 관련 회귀 테스트 65건이 통과했다. Galaxy에 설치한 최종 APK의 SHA-256은 Testbed 3 `3867d7c184b211136e2d8e40c0d0f35f6b88686486afc60eb80439dc1f7ad4de`, Cupertino2 `628e4957b6ecbd5a608be0eda53857d90d480318cfa7569d8574c8b7598404e8`이다.

### Testbed 3 Elevation 및 Color 후속 측정

- 직전 설치본(`3867d7c1`)의 Elevation 드래그에서 450ms 동안 Taffy 호출 582회를 관찰했다. 제목 세 개와 패딩된 그리드 세 개가 각각 스크롤 제약과 자식 배치를 요청했다. 18개 타일을 세 개의 목록 섹션으로 배치하고 화면 너비에 따라 각 행을 3열 또는 6열로 구성했다.
- 패딩된 가변 높이 목록은 직전에 측정한 행의 시작·끝과 크기를 Rust 뷰포트 요청에 함께 전달한다. 실제 자식 범위, 각 행의 위치와 높이, 전체 길이가 모두 일치할 때 해당 프레임의 배치 결과를 사용한다. 마지막 행의 경계를 넘거나 자식 높이가 달라지는 경우를 회귀 테스트로 확인했다.
- Color의 빠른 스크롤을 추적하니 가장 긴 다섯 캔버스 프레임(16.8~25.2ms) 모두 새 카드의 레이아웃 트리를 등록한 구간과 겹쳤다. 갤럭시의 좁은 화면에서 21개 항목을 미리 배치한 대조 실행은 같은 1초에 120프레임을 제출했다. 좁은 화면의 고정 팔레트를 하나의 스크롤 자식에 배치하고 그리기 결과를 재사용하도록 변경했다.

Galaxy S25의 같은 좌표와 제스처로 측정한 WebView 합성 결과다. 각 값은 예열 후 5회 중앙값이다.

| 화면과 동작 | 수정 전 FPS | 최종 FPS | 수정 전 → 최종 프레임 간격 p95 |
| --- | ---: | ---: | ---: |
| Elevation 드래그 | 40 | 120 | 25.23 → 8.66ms |
| Color 관성 스크롤 | 114 | 120 | 16.27 → 8.68ms |
| Color 드래그 | 120 | 120 | 8.66 → 8.72ms |

- 별도 추적에서 Elevation의 450ms 드래그 구간 호출은 582 → 71회였다. 최종 Color의 1초 관성 구간에는 `scroll_plan` 120회와 `publish_prepared_trees` 4회가 있었고 새 카드 트리 등록은 0회였다.
- 팔레트를 한 번에 배치하는 비용도 측정했다. 문서를 새로 연 뒤 Elevation에서 Color를 눌러 색상 항목이 WebView 접근성 트리에 나타나기까지, 지연 생성 팔레트와 최종 팔레트의 중앙값은 각각 99.1ms와 155.0ms였다(각 3회).
- Color의 세로 화면 상단·하단, Elevation의 세로 3열과 논리 너비 720에서의 6열을 확인했다. 비교한 카드 본문 영역의 픽셀이 일치했다. 프레임·레이아웃 회귀 테스트 66건, Rust 패킷 테스트 2건, 바인딩 생성물 일치 검사가 통과했다. 최종 Testbed 3 ARM64 Release APK의 SHA-256은 `b682898ccc6ed0c93802650b447cdc77c048c538a47081a2f6db307912e2fd71`이다.

## 1. 현재 경로와 설계 근거

- SDK의 `defineApp`은 뷰마다 `FrameworkRoot`를 생성하는 정의를 만든다. 프레임에서는 `BuildOwner.flushBuild()` 뒤에 `PipelineOwner.flushLayout()`이 실행된다. 현재 파이프라인은 relayout boundary, 깊이순 dirty 처리, 레이아웃 중 생성된 요청, 오류 시 남은 작업 복구를 처리한다. 제약이 같고 깨끗한 노드는 이미 재사용한다. Taffy가 이어받을 기준 동작이다. [SDK 진입점](Urivf/sdk/src/app.ts) · [프레임 순서](Urivf/src/framework/widgets/root.ts) · [파이프라인](Urivf/src/framework/rendering/object.ts)
- `FlexLayoutService`와 `PipelineOwner.flexLayout`은 남아 있고 현재 SDK에는 서비스 설치 지점이 없다. `RenderFlex`의 선택 경로는 지원 여부를 검사한 뒤 Flex마다 `Float64Array`를 두 번 생성한다. 11월 3일의 이전 Windows Hermes/C++ 실험에서 두 Gallery 열의 평균 surface FPS는 각각 52.592 → 52.641, 42.513 → 41.784였다. 당시 경계의 순이득은 확인되지 않았다. Taffy는 변경된 트리를 유지하고 내장 자식까지 연속 실행해 이 왕복을 줄인다. 현재 WebView의 기준값은 새로 측정한다. [기존 계약](Urivf/src/hosting/flex-layout.ts) · [Flex 구현](Urivf/src/framework/rendering/boxes.ts) · [기존 실험](history/26/11/03/work6-summary.md)
- Vite는 빌드 타깃에 따라 `openWasmBackend` 또는 `openTauriBackend`를 번들에 넣는다. Tauri 호스트 생성기는 데스크톱과 모바일용 Rust 프로젝트에 `tauri-plugin-urivf-platform`을 링크한다. Taffy도 이 분기를 사용한다. CanvasKit 문단 측정과 direct·worker 렌더링은 두 타깃에서 계속 프런트엔드가 담당한다. [Vite 타깃 선택](Urivf/sdk/tooling/vite/src/config.mjs) · [호스트 생성기](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [DOM 초기화](Urivf/sdk/src/frontend/dom/application.ts) · [문단 구현](Urivf/engine/skia-web/src/library.ts)
- 현재 `FrameworkRoot.build`는 `flushLayout` 직후 paint로 진행하고 호스팅 런타임은 같은 호출에서 장면을 캡처한다. `RenderWrap`도 `child.layout()` 직후 `child.size`를 읽는다. 한편 Tauri의 `invoke`는 Promise를 반환한다. 네이티브 결과가 필요한 호출부터 프레임 제출까지 기다릴 수 있도록 T1에서 이 호출 사슬을 함께 수정한다. [Wrap](Urivf/src/framework/rendering/wrap.ts) · [프레임](Urivf/src/framework/widgets/root.ts) · [장면 캡처](Urivf/src/hosting/runtime.ts) · [SDK의 Tauri 호출](Urivf/sdk/src/backends/tauri.ts)

| 빌드 타깃 | 설치 앱의 Taffy 산출물 | 뷰에서 배치를 실행하는 경로 |
| --- | --- | --- |
| `web` | 타깃 전용 자산 `taffy.wasm`과 로더 | 브라우저 → 생성 클라이언트 → 로드된 WASM export. 초기화 후 엔진 호출은 동기다. |
| `windows`, `macos`, `linux` | 해당 OS·아키텍처의 Tauri 실행 파일에 링크된 엔진 | WebView → Tauri `invoke` → 플랫폼 플러그인 → 호스트의 Rust 엔진 |
| `android`, `ios` | 앱에 포함되는 ABI별 Android 네이티브 라이브러리 또는 iOS 앱 바이너리에 링크된 엔진 | 같은 Tauri 명령으로 앱 호스트 안의 Rust 엔진을 호출한다. |

**네이티브 연결 방식.** Wrap은 자식 크기 묶음 하나를 전달하고 배치 결과 하나를 받는다. 이 호출에는 SDK가 이미 사용하는 Tauri command가 맞는다. 플러그인은 `#[tauri::command]`로 Rust 함수를 공개하고 SDK 어댑터가 `invoke`로 부른다. 요청과 응답의 연결, 오류 전달, WebView와 호스트 사이의 IPC는 Tauri가 처리한다. 앱이 정의하는 것은 레이아웃 입력·결과와 뷰 세션이다. CanvasKit WASM은 문단 조판과 렌더링을 위해 별도로 공급한다. [기존 SDK 호출](Urivf/sdk/src/backends/tauri.ts) · [기존 호스트 명령](Urivf/platform/tauri/lib.rs) · [Tauri 공식 명령 문서](https://v2.tauri.app/develop/calling-rust/)

## 2. SDK 바인딩 검토와 채택 방식

| 확인한 구성 | 현재 코드의 동작 | Taffy에 적용할 결정 |
| --- | --- | --- |
| Rust 계약 분석 | 빌드 도구가 `src/urivf_commands.rs`에서 `NAMESPACE`, 공개 동기 함수의 인수 0개 또는 1개, `Result<T, BackendError>`를 읽는다. `syn` 기반 분석기는 crate 내부 타입, 이름 있는 구조체, unit enum, `Vec`·`Option`, Serde 이름을 해석한다. | 엔진 크레이트에도 같은 선언 관례를 사용한다. 첫 `Wrap`에 필요한 타입은 기존 분석기가 읽을 수 있다. [분석기](Urivf/sdk/bindings/src/lib.rs) · [타입 해석](Urivf/sdk/bindings/src/wire.rs) |
| 앱·패키지 명령 | `generateBindings`는 `registry.rs`, `index.js`, `index.d.ts`를 만든다. JS의 `invokeBinding`과 `checkedBinding`은 비동기이며, JSON용 숫자·배열 규칙을 검사한다. | 기존 앱 명령은 이 경로를 사용한다. Taffy는 같은 Rust 분석 결과에서 공통 패킷 코덱, 웹 WASM 어댑터와 Tauri 명령 어댑터를 생성한다. [생성기](Urivf/sdk/bindings/generate.mjs) · [JS 클라이언트](Urivf/sdk/bindings/client.js) · [Rust 값 검사](Urivf/platform/core/src/binding_value.rs) |
| SDK 내장 명령 | `generateSdkBindings`는 현재 platform-core 계약을 읽는다. `clipboard_policy`는 앱 레지스트리와 독립된 엔드포인트이지만 Web에서는 JSON, Tauri에서는 IPC를 거치고 두 클라이언트 모두 Promise를 반환한다. | SDK가 소유하는 엔드포인트로 연결한다. 네이티브에서는 플러그인 명령 등록과 창별 Tauri capability를 함께 생성하고, 호출한 WebView가 소유한 뷰 세션만 허용한다. 앱 레지스트리의 `commands` 허용 목록과는 독립적이다. [생성된 내장 클라이언트](Urivf/sdk/src/backends/generated/builtins.ts) · [설치 앱에서 확인한 기존 경계](history/26/12/03/work2-summary.md) |
| 생성과 공급 | `readContract`는 읽은 Rust 원본을 추적하고 `publish`는 출력의 소유권과 변경 여부를 검사한다. `--check`는 누락되거나 오래된 생성물을 보고한다. 분석기 Wasm은 Node 빌드 도구에서 실행한다. | Taffy 전용 출력 함수와 SDK 빌드 호출을 추가해 같은 읽기·이름 검사·게시·검사 흐름을 쓴다. 설치 앱에는 타깃별 런타임 어댑터와 위 표의 엔진 산출물을 공급한다. [분석기 빌드](Urivf/eng/build-bindings.mjs) · [SDK 빌드](Urivf/eng/build-sdk.mjs) |

**레이아웃 데이터 형식.** Taffy의 배치 요청과 결과에는 Rust 선언에서 생성한 **리틀엔디언 바이너리 형식**을 쓴다. Wrap의 자식 크기는 개수 뒤에 `width, height`를 `f64` 쌍으로 연속 기록한다. 자식당 16바이트이고, 필드 이름과 숫자 문자열을 매번 작성하거나 파싱할 필요가 없다. Urivf의 무제한 제약인 `+Infinity`도 같은 `f64` 필드에 그대로 들어간다. 현재 JSON 바인딩은 이 값을 거부하고, 자바스크립트의 기본 JSON 직렬화는 이를 `null`로 바꾼다. 저장소의 프레임 패킷도 `DataView`로 리틀엔디언 수치를 기록한다. [제약 정의](Urivf/src/framework/rendering/constraints.ts) · [기존 프레임 인코더](Urivf/src/ui/frame-wire.ts) · [JSON의 비유한 수 처리](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/stringify)

**바인딩 변경 범위.** `Urivf/sdk/bindings`는 Rust 타입 해석과 이름 검사를 공유하고 계약별로 인코더·디코더를 생성한다. 첫 Wrap 선언은 기존 분석기가 지원하는 구조체와 `Vec<Size>`로 표현한다. Taffy용 TS·Rust 코덱이 각 필드의 값과 바이트 범위를 검사한다. 기존 앱 명령과 `clipboard_policy`는 현행 JSON 계약을 사용하며, 이후 숫자 배열이나 바이너리 데이터를 다루는 SDK 명령도 같은 바이너리 생성 경로를 쓸 수 있다. [타입 해석](Urivf/sdk/bindings/src/wire.rs) · [생성기](Urivf/sdk/bindings/generate.mjs) · [기존 클라이언트](Urivf/sdk/bindings/client.js)

### 첫 생성 계약과 호출 예

1. **원본.** 제안 경로는 `Urivf/engine/taffy/src/urivf_commands.rs`이며 네임스페이스는 `urivf.taffy`다. 첫 함수는 `pub fn layout_wrap(input: WrapRequest) -> Result<WrapResult, BackendError>`로 선언한다. 입력과 결과 구조체에 제약·방향·간격·측정된 자식 크기, 부모 크기·좌표·overflow를 정의한다. `BackendError`는 이 모듈에서 엔진 오류 타입의 이름으로 가져온다. 실제 배치 함수는 엔진 고유의 타입과 오류를 계속 쓸 수 있다.
2. **생성.** `Urivf/sdk/bindings/generate.mjs`의 `readContract`, `validateContract`, `publish`를 재사용하는 `generateTaffyBindings({ check })`를 추가한다. 한 선언에서 엔진용 Rust 코덱·WASM export, Core용 TS 타입·코덱, SDK용 타깃별 호출 어댑터, 플랫폼 플러그인용 Tauri 명령 래퍼를 생성한다. 두 진입점은 같은 Rust 계산 함수를 호출하고 Tauri 의존성은 플러그인이 소유한다. 엔진 연산명과 호스트 명령명의 대응도 생성해 SDK와 플러그인이 공유한다. `Urivf/eng/build-bindings.mjs`의 생성·검사 및 SDK 빌드에서 같은 함수를 호출한다.
3. **첫 호출.** 뷰를 열 때 SDK가 선택한 어댑터로 세션을 준비한다. Wrap은 기존 순서로 측정한 자식 크기와 제약을 한 패킷으로 보낸다. 웹은 WASM 메모리에 쓰고 `layout_wrap`을 직접 호출한다. 네이티브 SDK 어댑터의 제안 호출은 `await invoke('plugin:urivf-platform|taffy_layout_wrap', packet)`이다. 호스트의 명령 핸들러는 같은 Rust 함수 `layout_wrap`을 호출해 결과를 반환한다. 완성된 크기·좌표·overflow를 적용한 뒤 부모 배치를 계속한다. dry layout과 dry baseline도 같은 줄 나누기·좌표 계산을 사용하고 실제 노드에는 쓰지 않는다.
4. **패킷 규약.** 필드 순서, 길이·상대 오프셋·세대(`u32`), 좌표·제약(`f64`)을 TS와 Rust에 동일하게 생성한다. 웹은 WASM 선형 메모리에 요청을 쓰고 응답을 그 메모리에서 읽는다. 네이티브는 같은 바이트를 `Uint8Array`로 Tauri 명령에 넘기고 Rust는 `tauri::ipc::Response`로 응답한다. 포인터는 웹 어댑터 안에서만 사용한다. 양쪽 코덱은 버전·길이·범위를 검사하고, 세션은 배치 세대를 검사한다. 유효한 무한 상한을 보존하고 NaN·잘못된 제약은 연산 규칙에 따라 거부한다. WebView 브리지가 바이트를 JSON 숫자 배열로 전달하는 환경에서는 어댑터가 길이와 각 원소를 검사해 원래 바이트로 복원한다. 이 변환 비용도 해당 타깃에 계상한다. [기존 바이너리 응답](Urivf/platform/tauri/lib.rs) · [Apple의 바이트 본문 처리](Urivf/platform/apple/platform_views.rs) · [Tauri의 ArrayBuffer 응답](https://v2.tauri.app/develop/calling-rust/#returning-array-buffers)
5. **외부 측정과 재개.** 텍스트 측정·builder·중첩 질의가 필요한 단계부터 엔진은 요청 종류와 재개 핸들을 반환한다. 프런트엔드는 콜백을 실행하고 그 결과로 동일 작업을 재개한다. 웹은 WASM 메모리 증가 후 뷰를 다시 얻는다. 네이티브는 Tauri 명령 응답을 기다리는 동안 WebView 이벤트 루프와 호스트 잠금을 풀어 둔다. 중첩 질의에는 별도 작업 공간을 배정하고 콜백 예외나 세션 종료 시 대기 중인 작업을 정리한다.

## 3. 엔진 책임과 패키지 공급

| 담당 | 소유하는 일 | 경계에서 주고받는 값 |
| --- | --- | --- |
| **Taffy / Rust** | 렌더 노드 사이의 배치 관계, 제약 전파, 재배치 대상과 순서, 측정 의존성과 캐시, 내장 Box·Sliver 알고리즘, 실제 배치와 dry·intrinsic·baseline 질의, 결과 게시 | 노드 변경분, 뷰 제약, 스크롤 입력을 받아 크기·offset·baseline·overflow·SliverGeometry와 바뀐 노드를 돌려준다. |
| **Core / TypeScript** | Widget·Element·State와 공개 RenderObject의 수명, 앱이 재정의한 메서드·delegate·builder 실행, 스크롤 컨트롤러와 사용자 알림 | 노드와 속성의 변경을 알린다. `layoutChild`와 중첩 질의 결과를 기다려 진행 중인 배치에 반영하고 완료된 좌표를 화면 소비자에 게시한다. |
| **측정 제공자** | CanvasKit의 글꼴 선택·문단 조판·glyph·편집 질의, 이미지 고유 크기와 플랫폼이 제공하는 값 | Taffy가 요청한 제약에서 측정값과 유효 세대를 반환한다. RichText의 inline child 크기와 baseline은 Taffy가 배치 순서에 맞춰 공급한다. |
| **화면 소비자** | paint·합성·hit test·semantics·플랫폼 뷰·IME·DOM 오버레이 | 동일한 완료 배치의 좌표를 읽는다. 그리기 전용 변환과 `FlowDelegate.paintChildren`은 기존 paint 단계에서 적용한다. [Flow](Urivf/src/framework/rendering/flow.ts) · [입력과 접근성 좌표](Urivf/src/framework/widgets/root.ts) |

**빌드와 패키지 공급**

1. 단일 원본은 `Urivf/engine/taffy`의 Cargo 패키지 `urivf-taffy`로 둔다. SDK 빌드 잠금 안에서 분석기 준비 → 계약 생성·검사 → TS 패키지와 타깃별 엔진 공급 순으로 연결한다. 계약·코덱·알고리즘 원본, 툴체인·Cargo.lock, 타깃·아키텍처·모드를 캐시 키에 포함한다. 클라이언트와 엔진에 같은 레이아웃 데이터 형식 버전을 넣는다. [SDK 빌드](Urivf/eng/build-sdk.mjs) · [생성기](Urivf/sdk/bindings/generate.mjs)
2. 웹은 엔진을 `wasm32-unknown-unknown`으로 컴파일한다. `@urivf/core`의 웹 전용 진입점에 로더와 `taffy.wasm`을 공급하고 Vite의 웹 분기에서만 앱 자산으로 복사한다. dev와 release 모두 앱의 배포 기준 URL에서 모듈을 열고 첫 뷰 생성 전에 ABI를 확인한다. Core 단독 build/prepack도 해당 공급 단계를 사용한다. [패키지 staging](Urivf/eng/build-packages.mjs) · [Vite 설정](Urivf/sdk/tooling/vite/src/config.mjs)
3. 네이티브는 `@urivf/platform-tauri`의 Rust 공급본에 엔진 크레이트와 생성된 명령 래퍼를 포함하고, 게시용 Cargo manifest에서 설치본 내부 경로를 참조하게 한다. CLI가 네이티브 lockfile과 선택한 OS·ABI로 플러그인과 엔진을 호스트에 링크한다. 플러그인의 명령 목록·handler와 CLI의 창별 capability에 Taffy를 등록한다. Vite의 네이티브 분기는 Tauri 명령 어댑터만 가져오고, 호스트 연결 시 빌드 식별자와 레이아웃 데이터 형식 버전을 확인한다. [Rust 공급](Urivf/eng/build-supply.mjs) · [설치본 확인](Urivf/sdk/tooling/cli/src/rust-supply.mjs) · [플러그인 명령](Urivf/platform/build.rs) · [handler](Urivf/platform/tauri/lib.rs) · [호스트와 capability 생성](Urivf/sdk/tooling/cli/src/tauri-host.mjs)

**설치 소비자.** Core는 전송에 독립적인 타입·코덱과 세션 주입 지점을 소유한다. SDK가 웹에서는 WASM 어댑터를, 네이티브에서는 Tauri 명령 어댑터를 연결한다. SDK 없이 Core를 사용하는 호출자도 타깃에 맞는 세션을 준비해 부착 전 `layout`과 dry 질의를 실행할 수 있게 한다. 뷰에 붙이면 노드 소유권을 넘기고 다른 세션의 캐시는 무효화한다. 설치된 패키지만으로 웹 하위 경로와 오프라인 네이티브 앱에서 이 경로가 성립해야 한다. [Core 패키지](Urivf/package.json) · [SDK 패키지](Urivf/sdk/package.json) · [샘플 공급](Urivf/eng/build-sample.mjs)

**프레임과 세션.** 각 뷰는 독립된 세션, 세대가 있는 노드 핸들, 한 번에 하나의 진행 중인 배치를 갖는다. 자식 `PipelineOwner`의 소유 관계를 보존하고 트리 변경분만 전송한다. `FrameworkRoot.build`와 장면 캡처 경로가 배치 완료를 기다릴 수 있게 한다. 그동안 들어온 resize·속성 변경은 다음 배치로 모은다. 요청할 때 캡처한 뷰·트리·뷰포트 세대가 응답 시점에도 유효할 때만 크기와 좌표를 함께 게시한 뒤 paint·semantics를 진행한다. 대기 중 hit test와 IME는 마지막으로 게시된 화면을 기준으로 삼고 첫 배치 전에는 입력 좌표를 게시하지 않는다. 재부착·뷰 종료 시 늦은 응답을 폐기하고 호스트 세션을 해제한다. [프레임 순서](Urivf/src/framework/widgets/root.ts) · [장면 캡처](Urivf/src/hosting/runtime.ts) · [별도 준비 파이프라인](Urivf/src/framework/widgets/subtree-preparation.ts)

**호출 비용.** T1의 Wrap에서는 이미 측정한 자식을 한 요청에 묶는다. T2부터는 변경된 내장 서브트리의 부모와 자식을 Rust 안에서 연속 배치하고 달라진 결과만 반환한다. 독립적인 측정 요청은 묶고, 앞선 측정값이 다음 제약을 결정하는 지점에서만 계산을 중단하고 재개한다. 웹의 WASM 호출 수와 네이티브의 호스트 호출 수·복사 바이트를 별도로 센다.

**공개 API와 사용자 콜백.** 새 계산을 요청하는 `layout`, `layoutChild`, dry·intrinsic·baseline 질의는 두 타깃에서 같은 방식으로 `await`할 수 있게 한다. 이미 게시된 `size`·offset 읽기는 동기로 유지한다. 예를 들어 delegate는 `const a = await this.layoutChild(A, constraints)`로 이번 배치의 A 크기를 받은 뒤 B의 제약을 만든다. 이 값은 진행 중인 배치에서 사용할 수 있고 외부 화면에는 전체 배치가 끝날 때 게시한다. 웹 내부에서 준비된 WASM 결과를 노드마다 Promise로 감쌀 필요는 없다. 재정의 메서드·delegate의 완료까지 부모가 기다리도록 타입과 저장소 호출부를 함께 고친다. 실패하면 원래 오류를 호출자에게 전달하고, 이미 실행한 콜백을 재생하지 않으며 미완료 결과를 버리고 남은 dirty 작업을 복구한다. [공개 질의](Urivf/src/framework/rendering/object.ts) · [사용자 delegate](Urivf/src/framework/rendering/custom-layout.ts) · [LayoutBuilder](Urivf/src/framework/widgets/layout-builder.ts) · [Sliver builder](Urivf/src/framework/widgets/sliver.ts)

## 4. 이관 대상

아래 표는 구현 순서와 범위 판정의 기준이다. 각 단계에서 해당 계열의 상속 구현·mixin·생성 코드와 실제 소비자를 같이 조사해 빠진 종류를 같은 행에 추가한다. 위젯이 단지 선언적으로 자식을 조합하면 그 결과 RenderObject를 이관한다. 저장소가 제공하는 전용 배치 수식은 Rust 구현까지 추적하고, 앱이 공급한 알고리즘은 호출 순서와 완료 시점을 보장하는 콜백 경로로 추적한다.

| 계열 | 포함할 로직 | 대표 소스와 확인할 동작 |
| --- | --- | --- |
| 공통 파이프라인과 질의 | Constraints 동등성·검증, `sizedByParent`와 resize, `parentUsesSize`, dirty 전파·relayout boundary·측정 의존성, dry size·intrinsic 4종·두 baseline | [제약](Urivf/src/framework/rendering/constraints.ts) · [RenderObject/RenderBox](Urivf/src/framework/rendering/object.ts). dry 질의의 무변경성, 제약 동일 시 재사용, 자식 무효화 후 부모 재측정 |
| Box와 다중 자식 | Proxy·Constrained·Padding·Align·AspectRatio·FittedBox·Overflow·Offstage·AnimatedSize, Flex·Stack/IndexedStack·Wrap·ListBody·Table·Flow의 배치 단계 | [기본 Box/Flex/Stack](Urivf/src/framework/rendering/boxes.ts) · [Wrap](Urivf/src/framework/rendering/wrap.ts) · [Table](Urivf/src/framework/rendering/table.ts). RTL, 축 반전, stretch, baseline, 무한 제약, 배치 후 overflow |
| 측정이 필요한 말단 | RichText·inline placeholder, EditableText, 이미지·아이콘, 사용자 페인터의 선호 크기, 플랫폼 뷰 Box | [문단](Urivf/src/framework/rendering/paragraph.ts) · [편집](Urivf/src/framework/rendering/editable.ts) · [이미지](Urivf/src/framework/rendering/image.ts). 글꼴·폭·텍스트 배율·이미지 변경 시 정확한 질의만 무효화하고 caret·선택 좌표 일치 |
| Viewport와 Sliver | 일반·shrink-wrap·중첩 viewport, 고정·가변·prototype extent, 리스트·그리드·섹션·트리·헤더·padding·fill·overlap, wheel·2차원 viewport, 캐시/가시 범위와 scroll offset 보정 | [Viewport](Urivf/src/framework/rendering/viewport.ts) · [자식 관리자](Urivf/src/framework/rendering/sliver-multi-box-adaptor.ts) · [섹션 인덱스](Urivf/src/framework/rendering/section-extent-index.ts) · [2차원 뷰포트](Urivf/src/framework/widgets/two-dimensional-viewport-adapter.ts). lazy 생성·keep-alive·회수, 사용자 delegate 호출 순서, 역방향 탐색과 보정 |
| Core 위젯 및 공식 패키지 | `widgets/` 안의 전용 render class, overlay·toolbar·tooltip·platform view, Material·Cupertino의 표·캐러셀·배지·메뉴·picker·refresh·dialog 등 | [Overlay](Urivf/src/framework/widgets/internal/overlay-theater.ts) · [Material Carousel](packages/material/src/carousel.ts) · [Cupertino Dialog](packages/cupertino/src/internal/dialog-layout.ts) · [DatePicker delegate](packages/cupertino/src/date-picker.ts). 내장 정책을 Taffy 연산으로 등록. 공개 위젯 생성자와 상속 훅의 호출 순서를 유지하고 새 계산을 요청한 훅의 완료를 기다림 |
| 사용자 확장 | 임의 RenderObject·RenderBox·RenderSliver·Constraints 하위 클래스, Single/MultiChildLayoutDelegate, 사용자 grid/열 너비/extent delegate, LayoutBuilder·Sliver builder | [Custom layout](Urivf/src/framework/rendering/custom-layout.ts) · [Grid delegate](Urivf/src/framework/rendering/sliver-grid.ts) · [Layout callback](Urivf/src/framework/rendering/layout-callback.ts). 내장 클래스를 상속해 메서드 하나만 재정의한 경우에도 해당 구현을 호출 |

## 5. 실행 순서

- [x] **T1 · 웹과 네이티브에서 같은 Wrap 배치.** §2의 Rust 계산·생성기와 두 제품 진입점을 한 변경 묶음에 넣는다. `RenderWrap.measure`의 줄 나누기·크기·좌표 수식을 Rust로 교체하고 실제 배치, dry layout, dry baseline이 공유하게 한다. 새 결과를 읽는 부모·질의 호출부부터 `flushLayout`, `FrameworkRoot.build`, 장면 캡처까지 완료 순서를 연결한다. Testbed에서 폭을 바꾸어 웹 WASM과 Windows 호스트의 Tauri 명령 양쪽의 호출과 결과를 §6 기준으로 확인한다. [Wrap 구현](Urivf/src/framework/rendering/wrap.ts) · [Mixed Scroll](sample/urivf-testbed-app-2/src/mixed-scroll.ts) · [Testbed 3 컴포넌트](sample/urivf-testbed-app-3/src/components.ts)
- [x] **T2 · 공통 트리와 질의.** T1의 뷰 세션에 지속되는 노드 트리를 두고 같은 Rust 계약에 노드 변경분, flush, dry/intrinsic/baseline 질의를 추가한다. `PipelineOwner`가 생성된 엔드포인트를 사용하고 `Wrap → Padding → 고정 크기 Box`를 Rust에서 연속 배치한다. 자식 변경 한 건, 깨끗한 다음 프레임, 다중 뷰·detach/reparent·단독 Core 사용에서 방문 노드, WASM 호출 수, 호스트 호출 수를 확인한다. resize 중 늦은 응답과 뷰 종료 후 응답도 확인한다. 준비 중인 서브트리는 현재처럼 실제 부모에서 최초 배치를 수행한다.
- [x] **T3 · 사용자 delegate와 Box 계열.** 사용자 delegate가 `await layoutChild(...)`로 얻은 크기에서 다음 자식 제약을 정하는 혼합 트리를 연결한다. 중첩 질의·예외에서도 두 타깃의 호출 순서와 횟수를 맞춘다. 그 경계를 통해 Box·Flex·Stack·Wrap의 전체 질의와 Table·Flow를 구현한다. Flex의 loose/tight, baseline, 제한 없는 축과 사용자 훅을 Taffy에 연결하는 변경에서 `FlexLayoutService`, `PipelineOwner.flexLayout`, 이전 패킷을 생성하는 분기를 함께 삭제한다. `@urivf/core/hosting/flex-layout`을 공개 목록과 패키지 exports에서 제거하고 저장소 내 참조를 정리한다. [Core 공개 목록](Urivf/public-entries.json)
- [x] **T4 · 문단·편집·외부 측정.** CanvasKit에 위임하는 측정을 Taffy 호출 경계에 연결한다. inline 자식의 측정과 배치, font 변경, 한글·RTL·줄바꿈, 편집 중 폭 변경을 검증한다. 같은 문단의 layout·paint·selection이 같은 자원을 참조하는지 확인한다. 이미지 비동기 로딩 및 플랫폼 뷰 resize의 무효화도 이 단계에서 연결한다.
- [x] **T5 · 스크롤 레이아웃.** 규칙적 Grid와 고정 extent에서 시작해 가변 리스트·중첩/양방향 viewport·나머지 Sliver로 확장한다. Rust가 계산 중 필요한 인덱스를 요청하면 기존 Element가 그 시점에 자식을 생성·재사용하고 같은 배치를 재개한다. 첫 진입, 이미 본 영역 복귀, 빠른 역방향, 삽입·삭제, anchor 보정과 keep-alive를 확인한다. 스크롤 물리와 입력 이벤트는 현재 컨트롤러에서 공급한다.
- [x] **T6 · 공식 패키지의 내장 배치 교체.** §4의 범위와 실제 소스를 대조하여 Core·Material·Cupertino의 남은 전용 계산을 Rust로 교체한다. 상속으로 내장 정책을 쓰는지, 고유 수식이 있는지, 앱 콜백을 중계하는지 기록한다. 생성 소스는 저장소에 재생성 입력이 있는 경우 그 입력과 함께 수정한다. 각 계산을 교체하는 변경에서 기존 TS 수식을 삭제하고 해당 계열의 소비자를 갱신한다.
- [x] **T7 · 배포와 종료 판정.** 설치된 Core·SDK 패키지에서 내장 레이아웃이 웹 WASM 또는 호스트에 링크된 Taffy에서 실행되는지 확인한다. 웹은 모듈 ABI, 네이티브는 명령의 레이아웃 데이터 형식 버전과 호스트 빌드 식별자를 대조한다. §4 전체에 생성물 일치 검사를 적용한다. 배포 패키지의 exports와 타입 선언에서 이전 Flex 계약이 제거됐는지, 런타임에 구 엔진 선택 분기나 TS 폴백이 남았는지 확인한다. SDK/엔진 문서에 바인딩 재생성 방법, 실제 호출 경로와 사용자 확장 방법을 반영한다. 플랫폼별 실행 근거와 성능 결과를 아래 기준으로 기록한다.

## 6. 바인딩·기능·성능의 완료 기준

**T1에서 확인할 바인딩 계약**

- Rust 필드 이름이나 타입을 바꿨을 때 Taffy 생성물의 `check`가 실패하고, 재생성하면 TS 코덱·두 어댑터와 웹·네이티브 Rust 진입점이 같은 새 계약으로 빌드된다. `npm run generate:backend-bindings`와 `npm run check:backend-bindings`에 해당 경로를 T1부터 연결한다. 기존 앱 명령과 `clipboard_policy`의 생성 결과·비동기 호출·오류 계약도 기존 검사로 확인한다. [기존 검사](Urivf/sdk/bindings/bindings.test.mjs) · [루트 명령](package.json)
- 빈 자식 목록과 무한 상한·소수 좌표를 포함한 Wrap 예제로 TS가 기록한 입력을 Rust가 읽고 Rust가 기록한 결과를 TS가 읽는지 확인한다. 정해진 예제 바이트와 대조해 필드 순서나 엔디언이 양쪽에서 함께 어긋나도 검출한다. 잘린 패킷, 실제 바이트 수를 넘는 자식 개수와 버전 불일치는 오류로 처리한다.
- 같은 Wrap 입력의 부모 크기·자식 순서와 좌표·overflow·dry size·dry baseline을 교체 전 구현과 두 타깃에서 대조한다. 호스트 응답이 지연되는 동안 미완료 배치가 화면에 게시되지 않아야 한다. 중첩 측정·잘못된 재개 핸들은 해당 단계에서 확인한다.
- **웹 Release**에서는 설치한 Testbed가 제공하는 Taffy WASM 자산과 ABI를 확인하고, 폭 변경 시 `layout_wrap` export 호출과 화면의 줄바꿈을 연결한다. Taffy 호스트 호출 수는 0이어야 한다.
- **Windows Release**에서는 같은 Testbed의 설치 앱을 WebView2로 열고 폭을 변경한다. 같은 뷰·배치에서 호스트 명령이 `layout_wrap`을 실행하고 반환한 좌표가 화면에 반영되는지 확인한다. 네이티브 프런트엔드 산출물·로드 내역에서 Taffy WASM은 0개, Tauri 배치 명령 호출은 1회 이상이어야 한다. 세션 초기화와 레이아웃 요청은 따로 센다.
- 두 경로 모두 앱 명령 레지스트리를 경유한 레이아웃 호출은 0건이어야 한다. 생성물 검사, OS별 패키지 빌드, 실제 화면에서 엔진이 호출된 결과를 구분해 기록한다.

**엔진 전체의 완료 기준**

1. **기능 범위.** Core·Material·Cupertino 각 계열에서 제품 진입점 → Rust 구현 또는 명시적 사용자/외부 측정 콜백 → geometry 소비자의 연결을 확인한다. 내장 수식을 단순히 TS 콜백으로 감싼 계열은 이관 중으로 기록한다. 일반 앱과 단독 Core 모두 새 계산의 완료를 기다릴 수 있고 게시된 geometry는 동기로 읽을 수 있어야 한다. 타깃 선택은 빌드 설정이 결정한다.
2. **동등성.** 같은 입력에서 자식 순서, 크기, 좌표, baseline, overflow, scroll correction, hit 대상·편집·접근성 좌표를 현재 TS 동작과 대조한다. 이산 결과는 정확히 일치시키고 부동소수 오차는 기존 알고리즘의 경계 판정과 픽셀 결과에 맞춰 다룬다. 예외·재진입·재부착 사례에서는 호출 횟수, 순서, 다음 프레임 복구도 확인한다.
3. **비교 장면.** Testbed 3에서 Wrap 줄바꿈과 Grid resize, Testbed 2에서 Mixed Scroll 및 Gallery 첫 진입·복귀를 비교한다. 교체 전 리비전의 TS Release와 교체 후 Taffy Release에 같은 데이터·폰트·뷰 크기·DPR·입력 경로·렌더 모드를 적용한다. T1의 독립 측정에서는 같은 유한 제약과 실제 자식 크기를 JSON과 바이너리로 각각 왕복해 요청·응답 바이트와 인코딩·디코딩 시간을 비교한다. 동일 버퍼를 쓰는 TS 계산도 측정해 형식 변경의 효과와 Rust 계산의 효과를 구분한다. 제품 프레임에서의 이득은 아래 기준으로 판단한다. [Testbed 3 Grid](sample/urivf-testbed-app-3/src/app.ts) · [Gallery 섹션](sample/urivf-testbed-app-2/src/gallery-section.ts)
4. **성능 판정.** 각 타깃의 교체 전 TS Release와 비교한다. 웹에서는 WASM 호출 수·메모리 복사·계산 시간, 네이티브에서는 Tauri 명령 왕복 수·요청/응답 바이트·대기 시간·호스트 계산·결과 적용 시간을 기록한다. 각 장면의 layout p50/p95, 프레임 간격 p95, 주사율 예산 초과 비율로 화면에 미치는 영향을 본다. 첫 배치까지의 시간, WASM 크기 또는 호스트 바이너리 증가량과 메모리도 기록한다. Web과 Android x86_64 에뮬레이터 Release에서 기준 변동폭을 넘는 개선이 반복되는지, 작은 화면과 이미 방문한 구간에 회귀가 있는지 확인한다. 프레임 간격이 주사율에 묶이면 CPU 여유와 화면상 개선을 각각 기록한다. 기능 이관과 성능 개선은 별도로 판정한다. [기존 프레임 계측](Urivf/src/framework/widgets/root.ts)
5. **제품 확인과 작업량.** T1은 저장소 루트에서 `npm run build "--" --app sample/urivf-testbed-app-2 --target web --mode release`로 빌드한 웹 앱을 브라우저에서 연다. 같은 명령의 `--target windows`로 빌드한 앱은 WebView2에서 실행한다. 최종 확인에서는 Android x86_64 에뮬레이터에서 패키지 ABI와 호스트 호출을 확인한다. macOS·Linux·iOS도 타깃별로 빌드 여부와 실제 호스트 명령 실행 여부를 따로 기록한다. 각 단계의 테스트 타임아웃은 20분, 반복은 보통 30회 이내로 하고 임시 프로필·비교 산출물은 실행 종료 시 정리한다. [CLI 빌드 모드](Urivf/sdk/tooling/cli/README.ko.md) · [저장소 작업 지침](.github/copilot-instructions.md)

### 배포본 검증

| 환경 | 확인한 경로와 결과 |
| --- | --- |
| Web Release | Testbed 2 빌드 `435f46e8`, Testbed 3 빌드 `2cb895ef`. 설치된 Core의 패킷 버전, WASM export, 네이티브 공급본의 Rust 버전이 모두 `961033085`였다. 엔진 WASM은 568,969바이트다. 설치된 Core에서 이전 Flex 공개 경로를 해석하면 `ERR_PACKAGE_PATH_NOT_EXPORTED`가 발생하며, Core·SDK 선언에도 해당 계약이 없다. |
| Windows x64 Release | NSIS `1d2c1c069cc9908386f581fb439a2dfa13be6828fbfa759c16be9a0dc02f7cf7`. 같은 패키지의 실행 파일을 WebView2로 열어 Mixed Scroll과 폭 1200 → 375를 확인했다. 호스트의 viewport 응답 64바이트가 WASM과 일치했고 Taffy WASM 로드는 0회였다. 두 세션에서 노드 이동·재등록, Flex의 두 fit과 비동기 delegate 재시도 순서도 확인했다. |
| Linux x64 Release | Ubuntu WSL에서 빌드한 설치 패키지 `d795caab54d82689b3191af2c3c36944bf6184b7eeda769470b94b95356d30d9`의 실행 파일을 Xvfb/WebKitGTK에서 구동했다. 첫 화면의 호스트 호출 236건, 첫 트리 요청/응답 284/108바이트, 계산 50µs를 확인했다. |
| Android x86_64 Release | Pixel 5 API 33 에뮬레이터에 Testbed 2 `1129ba96b77e9d271f585680803ec3ab7b81392cba556884f6ba5100bb791aa1`, Testbed 3 `023be102e9b26768e6203f820793def64270f47340af5f6434dc0e60582ab9f6` APK를 설치했다. 두 APK에 Taffy WASM은 0개다. 호스트 라이브러리는 TS → Taffy에서 각각 19,322,744 → 23,752,368바이트, 22,243,832 → 26,737,464바이트였다. |
| macOS·iOS ARM64 | 두 타깃 모두 Rust 엔진 `cargo check` 통과. 현재 Windows/WSL 환경에 Apple SDK와 Xcode가 없어 앱 링크·실행은 미검증이다. |

- 바인딩 재생성과 일치 검사, Node 회귀 테스트 89개, Rust 패킷 통합 테스트 2개가 통과했다. 설치형 SDK 사용법과 사용자 delegate의 완료 순서는 [SDK 문서](Urivf/sdk/README.md#layout-sessions-and-custom-delegates), 계약을 확장하는 방법은 [엔진 문서](Urivf/engine/README.md#taffy-layout)에 있다.
- 실제 Android 편집기에서 ‘한글 확인’의 조합을 커밋하고 입력 폭을 281 → 249로 변경했다. 포커스와 커서 5가 유지됐고 전송 결과가 표시됐다. Testbed 3의 버튼 네 개는 폭 420에서 한 줄이었고 300에서 네 번째 버튼이 아래로 86px 이동했다. TS와 Taffy에서 각 폭의 게시 좌표가 일치했다.
- 입력 장식은 독립적인 슬롯을 한 응답에 담고 실제 자식과 baseline은 기존 순서로 측정한다. Flex는 이전 Rust 응답과 일치하는 측정 구간을 재사용하며, 값이 바뀌면 이미 실행한 콜백의 결과로 Rust 배치를 재개한다. 에뮬레이터 버튼 Wrap의 폭 변경 8회에서 이 최적화 전후 Flex 호스트 호출은 33 → 4회였다.

### 성능 판정

**기능 이관과 배포 경로를 확인했다. 기존 TS보다 반복적으로 빨라졌다는 기준은 미달이다.** Android에서는 네 장면 모두 폭 변경 8회 전부 레이아웃 예산을 넘었다. 일부 장면의 프레임 간격은 개선됐지만 레이아웃 시간은 늘었다.

교체 전 TS와 최종 Release에 동일한 Testbed 콘텐츠·글꼴·직접 렌더링 경로를 사용했다. Gallery와 Mixed Scroll은 393 ↔ 361, Grid는 1680 ↔ 1600, 네 버튼의 Wrap은 420 ↔ 300으로 폭을 바꿨다. Web의 DPR은 1이고 에뮬레이터는 Grid에서 1, 나머지 장면에서 2.75였다. 각 장면의 표본은 폭 변경 8회다. Android 기준 Wrap의 재측정 한 번은 TS 화면이 새 폭의 배치를 게시하지 않아 제외했고, 같은 APK·입력에서 8회를 마친 이전 측정값을 사용했다.

| 환경 | 장면 | TS layout p50 / p95(ms) | Taffy layout p50 / p95(ms) | 프레임 간격 p95(ms), TS → Taffy | 프레임 간격 예산 초과율 | layout 예산 초과 횟수(8회 중) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Web | Gallery | 3.51 / 6.38 | 5.89 / 13.53 | 16.67 → 16.67 | 0% → 0% | 0 → 0 |
| Web | Mixed Scroll | 4.42 / 6.21 | 14.38 / 23.22 | 33.33 → 50 | 19.05% → 36.36% | 0 → 2 |
| Web | Grid | 5.67 / 8.36 | 14.54 / 19.94 | 33.34 → 66.67 | 31.25% → 50% | 0 → 2 |
| Web | 버튼 Wrap | 4 / 13.63 | 7.01 / 27.19 | 16.67 → 16.67 | 4.35% → 4.76% | 0 → 1 |
| Android | Gallery | 10 / 23 | 37.6 / 487.6 | 66.67 → 166.67 | 30.77% → 30.36% | 1 → 8 |
| Android | Mixed Scroll | 18.4 / 35.5 | 69.8 / 327.4 | 183.33 → 150 | 45.83% → 35.19% | 6 → 8 |
| Android | Grid | 15.9 / 21.1 | 82.5 / 190.7 | 100 → 83.33 | 45.83% → 18.99% | 4 → 8 |
| Android | 버튼 Wrap | 10.7 / 43.9 | 45 / 428.4 | 100 → 100 | 45.45% → 27.87% | 1 → 8 |

아래 호스트 호출·바이트·왕복 시간은 폭 변경 8회의 합계다. 전송 실패는 0건이었다. Rust 계산과 WebView Box 설치 시간은 별도 추적의 구간 합계이며, 프로세스 메모리는 해당 장면 종료 시 Android 호스트의 PSS다.

| Android 장면 | IPC 횟수 | 요청 / 응답 바이트 | 왕복 합계(ms) | 추적 Rust 계산 / JS Box 설치(ms) | 호스트 PSS(MiB), TS → Taffy |
| --- | ---: | ---: | ---: | ---: | ---: |
| Gallery | 57 | 9,452 / 20,316 | 586.7 | 5.54 / 119 | 91.2 → 116.8 |
| Mixed Scroll | 62 | 46,004 / 39,332 | 307.3 | 14.4 / 142 | 93.1 → 102.3 |
| Grid | 130 | 18,644 / 34,544 | 723.5 | 13.5 / 79.1 | 100.6 → 113.3 |
| 버튼 Wrap | 89 | 13,764 / 17,648 | 521.7 | 7.65 / 114.2 | 118.5 → 124.4 |

- Testbed 2가 처음 그린 프레임의 Web layout은 TS 166.13ms, Taffy 195.65ms였다. 문서 시작부터 이 프레임 관측까지는 각각 1,013.06ms, 1,035.88ms였다. Android에서 새 문서를 연 뒤 처음 관측한 배치·그리기의 layout은 301.3ms, 3088.4ms였고 문서 시작부터 관측까지는 2725.1ms, 5904.7ms였다.
- Mixed Scroll의 실제 끝/처음 버튼을 여덟 번 누른 Web layout p50/p95는 TS 0.17/0.22ms, Taffy 0.33/0.74ms였고 Android는 TS 0.3 / 8.3ms, Taffy 0.9 / 61ms였다. Gallery로 복귀하는 버튼 입력부터 화면 게시까지 Web은 63.77 → 81.84ms, Android는 401.9 → 249.3ms였다.

Web에서 처음 열기·이동까지 포함한 WASM export 호출은 Testbed 2에서 319회, Testbed 3의 Grid 및 버튼 Wrap 실행에서 각각 659회와 317회였다. 아래 바이트와 계산 시간은 폭 변경 8회 구간이다. 요청은 WASM 메모리로 복사하고 응답은 메모리 뷰에서 읽는다. 응답에서 따로 복사한 바이트는 순수 연산 캐시를 채운 별도 추적에서 집계했다.

| Web 장면 | 요청 / 응답 바이트 | 응답 중 복사한 바이트 | WASM 호출 내부 시간 합계(ms) | WASM 메모리 / JS 힙(MiB) |
| --- | ---: | ---: | ---: | ---: |
| Gallery | 10,140 / 23,408 | 2,208 | 11.25 | 2.44 / 35.4 |
| Mixed Scroll | 45,872 / 40,076 | 3,024 | 14.31 | 4.31 / 41.5 |
| Grid | 16,000 / 23,452 | 1,392 | 15.17 | 3.88 / 66.9 |
| 버튼 Wrap | 13,736 / 17,072 | 3,016 | 7.86 | 2.00 / 42.1 |

재현에는 [Web 장면 스크립트](Urivf/tests/taffy-scenes.mjs)에 Release 디렉터리를 전달하거나 [Android 장면 스크립트](Urivf/tests/taffy-android-scene.mjs)에 에뮬레이터 시리얼을 전달한다. Testbed 2는 기본 장면, Testbed 3은 `grid` 또는 `wrap`을 선택한다. `--trace-copies`는 Web의 추가 복사를, `--host-trace`는 Android의 Rust 계산과 WebView의 결과 적용을 측정한다.

### Android 반복 레이아웃 후속 수정

문단 폭이 바뀔 때 WebView는 세션을 열면서 Rust가 보낸 측정 규칙을 재사용한다. 실제 글자 측정은 CanvasKit에서 수행한다. 여백이 없는 단일 자식 Box는 자식의 크기가 승인된 제약 안에 있으면 해당 크기를 전달하고, 여러 형제의 동일한 배치 제약은 검증된 불변 객체를 공유한다.

네이티브 호스트는 독립된 Box 트리가 두 배치 상태를 왕복한 것을 확인하면 각 상태에 세션 전용 번호를 부여한다. 같은 입력 바이트와 같은 출발 상태에서만 응답을 재사용한다. 외부 자식의 리비전이 바뀌면 Rust에서 다시 확인하며, 다음 트리 읽기나 수정에 앞서 보류된 배치를 동기화한다. 재생 중에도 자식의 실제 레이아웃 및 측정 콜백은 실행한다.

호출 감소만 적용한 에뮬레이터 Testbed 2에서 폭을 8회 바꿨을 때 IPC는 Gallery 56 → 44회, Mixed Scroll 62 → 48회였다. 같은 APK를 두 번 측정한 layout p95는 Gallery 591~702ms(이전 395ms), Mixed Scroll 315~327ms(이전 382ms)였다. 단순 호출 수 감소로 Gallery의 긴 프레임을 해소하지 못했다.

### 실시간 렌더링과 입력

기존 프레임 루프는 비동기 빌드가 끝나면 완성한 장면을 다음 호스트 틱에 넘겼다. 계속되는 애니메이션이 이미 다음 프레임을 요청하면 새 빌드가 먼저 시작될 수 있었다. 직접 그리는 호스트는 입력 순서와 화면 세대가 유효하고 렌더러에 여유가 있으면 응답 완료 시점에 장면을 제출한다. 렌더러가 바쁘면 완성된 프레임을 보존하고 뷰가 유효성을 다시 확인한 뒤 제출한다.

레이아웃 대기 중에도 큐에 쌓인 포인터 이동을 마지막으로 게시한 화면 기준으로 전달한다. 연속 터치가 진행 중인 배치를 무효화한 경우 다음 배치 한 번은 완료되도록 이동 샘플을 순서대로 보관한다. 화면 폭이나 트리가 바뀌어 이미 폐기할 프레임이면 Rust 자식 측정 핸들을 취소하고, 아직 시작하지 않은 레이아웃 경계는 다음 프레임에 남긴다. Rust가 먼저 확정한 결과는 미러에 반영해 재시도 시 좌표가 누락되지 않게 한다.

갤럭시 S25(SM-S931N)에서 Testbed 2를 강제 종료한 뒤 갤러리의 ‘입력·버튼 스크롤’ 타일이 보일 때까지의 3회 중앙값은 이전 1,431ms, 호출 감소 버전 1,453ms, 프레임 루프 수정 버전 1,359ms였다. 실기기에서 1초 드래그 입력 중 목록이 이동했고 손을 뗀 뒤 3번 항목이 표시됐다. 에뮬레이터에서 `burst`는 여섯 번 연속 폭 변경 후 마지막 폭의 프레임이 렌더러에 제출되는 시점까지, `drag`는 터치 이동 중 실제 프레임 제출 간격을 측정한다.

| Pixel 5 API 33, Testbed 2 Release | 프레임 루프 수정 직전 | 수정 후 |
| --- | ---: | ---: |
| Gallery 연속 폭 변경 6회, IPC 횟수 | 72 | 56, 60 |
| 마지막 폭 요청부터 해당 프레임 제출까지 | 599ms | 671ms, 706ms |
| 폭을 개별 변경한 Mixed Scroll의 layout p50/p95 | 79.9/315.3ms, 72.9/327.1ms | 67.8/362.8ms |

수정 후 두 번째 연속 변경과 개별 변경 값은 패키지 빌드 종료 후 측정했다. 별도 빌드와 겹친 개별 변경에서는 Mixed Scroll p95가 855.7ms였다. 연속 변경에서 버려지는 작업은 줄었으나 최종 폭의 표시 지연은 개선되지 않았다. 빌드 종료 후 측정한 연속 변경의 호스트 왕복 합계는 711ms였다. 에뮬레이터의 직접 렌더러에서 터치 이동 16개를 보내는 동안(2.03초) 프레임 15개를 제출했고 가장 긴 제출 간격은 199ms였다. 이는 GPU 화면 표시 주기를 직접 측정한 값이 아니다.

완성된 장면의 즉시 제출, GPU가 바쁠 때의 재시도, 연속 터치 중 배치 완료, 이미 반환된 Rust 결과의 재게시, 만료된 뷰포트의 측정 핸들 취소를 포함해 Node 테스트 96개가 통과했다. 갤럭시에 설치된 Testbed 2·3 ARM64 APK SHA-256은 각각 `8ef5b15d9bfd6eff4d392acd75e24531b81edd4a064d91b4bf24b16c56085c6a`, `b69a9275cfaafa149cfa2f603788d388a6d65e44bc2cec88f87e9040997fb063`이다.

### 드래그 중 뷰포트와 섹션의 네이티브 왕복

Mixed Scroll의 이전 Android Release에서 한 번의 드래그에 뷰포트 계획 14회, 배치 시작·완료 28회, Sliver 제약 비교 14회, 목록 영역 계산 14회가 순차 실행됐다. 네이티브 `scroll_plan`이 일반 뷰포트의 첫 자식 제약까지 한 번에 계산한다. BoxAdapter는 실제 자식 배치를 수행하고, 측정한 크기가 예상과 같을 때만 같은 응답의 영역과 오프셋을 사용한다. 측정값이나 페인트 방향이 달라지면 해당 단계는 다시 계산한다.

Gallery의 섹션 목록은 구성과 행 크기가 유지된 동안 `section_scroll` 한 번으로 표시 범위, 앵커, 캐시 앞뒤 행 번호를 얻는다. 새 행 높이를 반영한 뒤에는 이전 순위와 앵커 보정값을 재사용하기 전에 인덱스 리비전과 실제 접두 합을 확인한다.

| 갤럭시 S25, 1초 드래그 중 목록 화면이 바뀐 간격 | 이전 p95 | 수정 후 p95 | 이전 최장 | 수정 후 최장 |
| --- | ---: | ---: | ---: | ---: |
| Gallery | 20.6~41.9ms | 16.9~17.1ms | 74.8~125.1ms | 41.8~50.4ms |
| Mixed Scroll | 9.2~16.3ms | 8.6~8.7ms | 24.7~25.2ms | 16.7ms |

동일한 SM-S931N에서 각 빌드·장면을 두 번 측정했다. ADB로 같은 좌표에 1초 스와이프를 보내고 540×1170 화면 녹화에서 목록 영역의 픽셀이 바뀐 프레임의 타임스탬프를 비교했다. 표의 범위는 두 실행 결과다. 에뮬레이터의 `drag`와 `drag-gallery`는 각자 터치 이동 16회를 보내면서 호스트 호출 수·왕복 합계·프레임 제출 간격을 수집한다.

Pixel 5 API 33 에뮬레이터의 Mixed Scroll은 수정 전 두 실행에서 IPC 70회·56회, 수정 후 16회·15회였다. 수정 후 드래그 구간의 모든 호출은 `scroll_plan`이었고 왕복 합계는 각각 342ms·340ms였다. Gallery는 106회·124회에서 88회·121회로 바뀌었고 같은 터치 입력 동안 제출된 프레임 수는 6개·7개에서 12개·17개로 늘었다. 수정 후에도 Gallery에는 새 행 측정, 패딩, Sliver 영역 계산이 남았고 에뮬레이터의 가장 긴 제출 간격은 481~546ms였다.

크기가 바뀐 Box의 재측정, 역방향 축, 캐시 경계, 섹션 크기 변경 후 순위 무효화를 포함한 Node 테스트 99개와 Rust 통합 테스트 2개가 통과했다. 갤럭시에 설치한 ARM64 Release의 SHA-256은 Testbed 2 `4a5c82cdffac32d5072d8589b46dabdec1175ddb23efa35cc3066baa4962ad50`, Testbed 3 `1fe5092f11848e58cb140ee93abed73e39a2ea2c26e238e0720ce61c6ac85a8b`이다.

### 60fps 목표와 입력 직후의 스크롤 준비

직전 실제 배치의 뷰포트 축·크기·패딩을 기억하고, 스크롤 위치가 바뀌면 다음 프레임 전에 읽기 전용 Rust 계산 한 건을 시작한다. 세션에 진행 중인 요청이 있으면 선행 계산을 건너뛴다. 실제 배치 시 위치·제약·축·세션이 모두 일치할 때만 결과를 소비한다. 그사이 입력이 바뀌거나 선행 조회가 실패하면 최신 입력으로 다시 계산한다.

패딩이 있는 일반 Sliver 목록에서는 뷰포트와 패딩 자식의 제약을 함께 구한다. 실제 행 크기가 나온 뒤에는 목록 영역, 패딩을 적용한 영역, 자식 페인트 좌표, 뷰포트의 다음 위치를 한 번에 구한다. 사용자 정의 오프셋 계산과 스크롤 보정 요청은 기존 경로를 거친다.

실기기 확인에는 [화면 변화 간격 측정 스크립트](Urivf/tests/android-scroll-cadence.py)를 쓴다. Galaxy S25 세로 화면에서 목록 영역의 픽셀이 바뀐 녹화 프레임 간격을 측정하며, 평균 FPS와 함께 p95·최장 간격 및 16.67ms를 초과한 횟수를 기록한다. 기본 동작은 1초 스와이프와 직후 관성 이동을 포함한다.

Material·Cupertino Gallery는 `bounded` 정책의 두 행 보관 한도를 유지하면서 `preparation: 'idle-build'`를 사용한다. 다음 유한 섹션의 위젯 생성을 유휴 시간에 나눠 실행한다. 실제 부모가 해당 행을 요청하면 준비 중인 행을 이어받고, 그 시점에 실제 제약으로 배치한다. 스크롤 방향·위젯·제약이 달라져 준비 대상을 사용할 수 없으면 기존 취소 경로에서 정리한다. 입력 이벤트를 의도적으로 늦추는 타이머는 추가하지 않았다.

| Galaxy S25, 각 장면 3회 | 이전 평균 FPS | 최종 평균 FPS | 이전 p95 간격 | 최종 p95 간격 | 최종 최장 간격 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Gallery | 92.1~103.4 | 110.5~113.3 | 16.8~23.4ms | 8.7~8.9ms | 50.2~59.0ms |
| Mixed Scroll | 114.8~118.3 | 113.9~117.4 | 8.6~8.8ms | 8.7~8.9ms | 16.9~33.4ms |

Gallery에서 60Hz 예산을 넘긴 간격은 이전 331개 중 32개, 최종 389개 중 9개였다. 먼저 패딩 계산을 묶고 선행 조회와 `observed-budget`을 사용한 중간 빌드는 385개 중 9개였고 가장 긴 간격은 50.1~67.3ms였다. Gallery의 더 아래 구간에서 `--warm-swipes 2 --duration-ms 1800`으로 최종 빌드를 측정한 1회 결과는 평균 108.5fps, p95 9.0ms, 최장 66.6ms였다. 수치는 목록의 첫 변화와 마지막 변화 사이에서 측정했다. 입력부터 첫 픽셀까지의 지연은 별도 지표다.

동일 프런트엔드의 Pixel 5 API 33 에뮬레이터에서도 Gallery·Mixed Scroll 드래그를 확인했다. 최종 별도 실행에서 Gallery는 네이티브 호출 61회·프레임 제출 14회, Mixed Scroll은 17회·19회였고 전송 실패는 0건이었다. Gallery의 최장 제출 간격은 515ms여서 에뮬레이터에서는 지속 60fps를 확인하지 못했다. 갤럭시에 설치된 ARM64 APK SHA-256은 Testbed 2 `298c4ec56bef94be11cc50267d6dc52c67e44a2383c7aff5eb0c81cab29d3632`, Testbed 3 `ab3816576183bc472b3dac53c50036b341ee2230bef14c630eb174b4bcf363ae`이다. 바인딩 일치 검사, Node 테스트 101개, Rust 통합 테스트 2개가 통과했다.

### 단계별 구현·검증 기록

- Web Release Testbed 2를 하위 경로에서 열고 Mixed Scroll에 진입했다. 같은 창의 폭을 1100에서 370으로 줄이자 Rust WASM이 다시 호출됐다. 폭 290인 3개 자식 Wrap의 결과 높이는 72였다.
- Windows x64 Release Testbed 2의 WebView2에서 Mixed Scroll과 1200 → 375 폭 변경을 확인했다. 한 측정에서 뷰 세션 초기화 1회, Wrap 64회, Flex 배치 단계 310회, Flex intrinsic 2회였다. Taffy WASM 로드는 0건이었다. 실제 호스트에 보낸 Wrap 요청 136바이트를 같은 빌드의 WASM에 전달했을 때 응답 84바이트가 일치했다.
- Core 회귀 테스트는 지연된 응답의 geometry 게시, stale 응답 폐기, Wrap → Padding → 고정 Box의 변경분과 캐시, Flex의 중첩 작업과 만료된 재개 핸들을 확인한다. 지속 트리의 등록 대상은 현재 Wrap·Padding·ConstrainedBox·ProxyBox다. 전체 렌더 트리의 소유권 이관은 진행 중이다.
- Pixel 5 API 33 x86_64 에뮬레이터에 Testbed 2 서명 Release APK를 설치했다. Gallery 첫 화면의 Perfetto 추적에서 tree 266회, resume 256회, single 480회, Stack 12회, Flex 60회, 문단 측정 제약 68회, 측정 결과 크기 68회, Material 버튼 48회, 구분선 2회를 확인했다. 첫 배치를 폐기한 뒤 재시도할 때 Rust 변경분에서 생략된 좌표를 다시 게시하도록 수정했다. 에뮬레이터를 콜드 시작한 뒤 Mixed Scroll로 이동하여 카드 여백·버튼·텍스트가 분리된 화면을 확인했다. 이 APK의 SHA-256은 `7e174047d292b0ccefb2c13837102a2e15dd2faccf82a08c6ee96ec70b5f1f7a`다. 이전 ARM64 기기에서 설치한 APK는 그대로 두었고, 이후 Android 실행은 에뮬레이터에서 진행했다.
- T3~T6에서 Flex, Stack, Table 열·행, Flow의 delegate 크기 제한, 문단·편집 측정과 이미지 크기, 규칙형 Grid 페이지와 고정 extent 인덱스, Material 버튼 입력 여백·구분선, Cupertino 편집기와 힌트의 baseline 배치를 Rust에 연결했다. 사용자 정의 측정과 CanvasKit 조판은 해당 소유자에게 위임한다. 전체 Box·Viewport·Sliver·공식 패키지 범위의 구현과 동등성 검사는 아직 진행 중이다.
- T1 Mixed Scroll 자식 3개와 유한 제약 한 건을 25회 비교했다. 요청/응답은 JSON 351/138바이트, 바이너리 136/84바이트였다. Node 중앙값은 JSON 인코딩·디코딩 7.7µs, 바이너리 인코딩·디코딩 24.4µs, 동일 버퍼 TS 왕복 25.3µs, WASM 왕복 4.3µs였다. 제품 프레임 성능은 별도 비교한다.

- Testbed 3 Web Release에서 확장 내비게이션의 실제 Grid를 1680 ↔ 1600 너비로 여덟 번 변경했다. 수정한 문단 측정으로 화면이 게시됐고 Rust grid_metrics와 grid_page가 각각 21회 호출됐다. 같은 Chromium·DPR 1에서 layout p50/p95는 기준 TS 8.19/14.93ms, Taffy 8.92/13.12ms였다. 양쪽 모두 이 표본에서 16.67ms 초과는 0회였다. 주요 지표의 변화 방향이 달라 반복 가능한 개선 판정은 보류한다.

- Ubuntu WSL에서 설치형 SDK의 Linux x64 Release `.deb`를 빌드하고 포함 실행 파일을 Xvfb/WebKitGTK에서 실행했다. 첫 갤러리의 제목·카드·버튼을 화면으로 확인했다. 실제 호스트 로그에 Taffy 명령 497건이 남았고 첫 트리 명령은 요청 276바이트, 응답 96바이트, Rust 계산 39µs였다. Apple ARM64 macOS·iOS 대상에서는 Rust 엔진 `cargo check`를 통과했다. Apple 앱 링크와 실행은 미확인이다.
- Pixel 5 에뮬레이터의 Release WebView에서 갤러리 폭을 393 ↔ 361로 바꾼 8회 측정의 TS 기준 p50/p95는 11.3/20.4ms, Mixed Scroll은 13.2/22.2ms였다. 포인터·클립·버튼을 지속 트리에 연결하고 순수 연산을 캐시한 빌드는 각각 355.0/976.5ms, 1010.2/1242.8ms였다. 이 빌드는 두 장면 모두 8회 전부 16.67ms를 초과했다. 같은 Android 환경에서 기준 Grid의 1680 ↔ 1600 폭 변경은 30.3/63.0ms였다. 웹 기준 Gallery 3.49/7.62ms, Mixed Scroll 6.13/7.95ms도 측정했다. 현재 Android 경로는 성능 완료 기준을 충족하지 못했다.

- 가변 높이 섹션의 측정·prefix·rank 인덱스를 Rust 세션에서 관리한다. 너비 두 종류를 오가는 경우, 경계에 놓인 소수 좌표, 뷰 분리 뒤 늦게 열린 핸들의 정리를 확인했다. Core Wrap의 intrinsic·baseline, ListBody·RotatedBox, Cupertino 분할 컨트롤의 슬롯 계산을 Rust에 연결했다.
- Windows x64 Release에서 실제 Mixed Scroll의 viewport 요청 52바이트를 WASM에 다시 보냈다. 부호가 있는 0을 포함해 응답 64바이트가 호스트와 일치했다. 화면 폭을 1200에서 375로 바꾼 측정에서 호스트 viewport 계획 3회, 섹션 열기 2회·순위 질의 8회를 확인했고 Taffy WASM 로드는 0건이었다.
- 같은 Chromium에서 새 Web Release를 폭 393 ↔ 361로 8회 측정했다. Gallery의 layout p50/p95는 TS 3.78/10.32ms, Taffy 8.54/11.10ms였다. Mixed Scroll은 TS 5.43/9.38ms, Taffy 14.30/18.81ms였다. resize 동안 관측한 requestAnimationFrame 간격 p95는 Gallery에서 TS 33.33ms·Taffy 16.67ms, Mixed Scroll에서 모두 33.34ms였다. 이 수치는 배치 시간과 별도로 계측한 브라우저 콜백 간격이다.

- Testbed 3 Android에서 넓은 화면을 배치하는 동안 포커스 알림이 레이아웃을 반복 폐기하던 경로를 수정했다. 같은 Pixel 5 에뮬레이터에서 세로 화면으로 시작해 CDP로 DPR 1·높이 1200·폭 1680 ↔ 1600을 적용했다. 실제 Grid를 표시한 수정 APK `70a15baac524c22ab2a670da3aa2b472fc731b043752744823a349076f8adb73`의 layout p50/p95는 210.8/303.2ms, 같은 절차를 거친 TS는 12.7/48.2ms였다. 8회 중 배치 예산 초과는 각각 8회와 3회였다.
- Testbed 2 Android APK `45172e5f926b1db04a128d88fe333aa355d78e689d13a8788ef37e6f314a4965`의 Gallery는 layout p50/p95 143.3/526.4ms, Mixed Scroll은 428.8/617.8ms였다. 둘 다 8회 전부 예산을 초과했다. 두 장면의 8회 폭 변경에서 트리/재개 호출은 각각 56/56회와 424/328회였다.
- Sliver padding·fill·고정/플로팅 헤더·overlap, wheel 가시 범위와 배치, 2차원 고정 Grid 범위, Material 입력 장식과 Chip 배치를 Rust에 연결했다. Wheel과 2차원 어댑터는 자식의 비동기 완료까지 기다린다. 집중된 편집기의 IME가 새 폭의 호스트 응답을 기다리는 동안 마지막으로 게시한 문단의 글자 좌표를 읽는 사례도 확인했다.

- 단일 자식 델리게이트와 Flow가 비동기 크기·제약·위치 콜백을 순서대로 완료한다. 두 뷰가 한 델리게이트를 공유하는 테스트를 추가했다. Material 선택 도구 모음의 넘침·RTL·펼침과 Cupertino의 페이지 전환 및 같은 항목 재측정 순서를 Rust에 연결했다.
- 에뮬레이터에서 SDK 캐시 이후의 실제 IPC를 측정했다. Testbed 2 Release `f42b7a5323214520f0a104869c1596fa277fa96623128348b784e45c535e6b2a`의 폭 변경 8회에서 Gallery는 154회·요청 17,344바이트·응답 300,904바이트·왕복 시간 합계 1,632.8ms였다. Mixed Scroll은 490회·68,104바이트·672,096바이트·2,200.4ms였다.
- 단일 자식 경로의 기존 Rust 결과를 같은 입력에서 재사용하고, 각 자식의 실제 측정과 경로를 Rust에서 묶음 검증한 다음 프레임을 게시하는 빌드 `fbc4c90afd4efa752f392a9acf53548d3bbe69907266870a68d755983d96b8d9`를 같은 에뮬레이터에 설치했다. Gallery의 8회 합계는 호스트 146회·왕복 1,102.6ms, layout p50/p95는 137.2/400.2ms였다. Mixed Scroll은 295회·1,607.5ms, layout 263.4/451.8ms였다. 두 장면 모두 배치 예산 초과는 8/8회였고, 전송 실패는 0건이었다. Android의 기존 TS 대비 성능 기준은 미충족이다.

- Testbed 2 Android x86_64 Release `c36116b76b55b66998015c7eb87c3c87f4ba5bf92737e698ced4faca8368c57c`에서 좌표 변경분과 묶음 전송을 계측했다. Gallery는 146회·응답 120,272바이트·layout p50/p95 125.4/699.9ms, Mixed Scroll은 200회·251,920바이트·261.8/551.7ms였다. 작은 응답은 확인했지만 동일 TS 기준 대비 프레임 성능 개선은 확인되지 않았다.
- 일반 문단의 글자 hit test와 선택 좌표가 지연된 Android 크기 응답 및 배치 폐기 후에도 직전 게시 문단을 가리키도록 수정했다. 가변 높이 Sliver의 합계·순위, Material 분할 버튼의 양축 intrinsic/RTL 배치, 2차원 viewport의 양축 가시 범위와 역방향 절대 좌표를 Rust에 연결했다. 같은 뷰에서 깨끗한 프레임의 트리 호출 0회, 노드를 다른 뷰로 옮겼을 때 재등록, 세션을 닫은 뒤 돌아온 응답 폐기를 회귀 테스트에서 확인했다.

- T4에서 Release CanvasKit·한글/히브리어 글꼴로 inline, 양방향 조판, 줄바꿈, 글꼴 교체와 배율을 검사했다. 폭 200/78에서 각각 3/6줄이었고, 각 배치의 그리기와 선택은 같은 문단 자원을 사용했다. Pixel 5 API 33 에뮬레이터의 Testbed 2 Release APK `a0cb17e698e4648936457c657a3c172da663ff8c806cec182f0f7cda2b8a12b1`에서 한글 조합을 커밋하고 입력 폭을 281에서 249로 줄였다. 포커스와 커서 위치 5가 유지됐고 전송 후 ‘전송: 한글 확인’이 표시됐다. 배치 대기 중에는 동일한 편집기의 마지막 게시 좌표를 사용한다.
- 중첩 애니메이션이 있는 TreeSliver에서 행 위치·클립 경계를 Rust에서 계산하고 게시된 위치로 페인트한다. 회귀 검사에서 네 번째 인덱스의 행 끝은 37이었고 그리기 중 추가 extent 콜백은 없었다. 직전 Android Gallery/Mixed Scroll의 p50/p95는 각각 143.3/468.8ms와 170.7/439.8ms, 호스트 요청은 148회와 107회였다. Grid는 135.5/216.5ms, 168회였다. 같은 장면의 기존 TS보다 느리다.

### 공식 패키지 배치 소유자 대조

| 제품 소유자 | 배치 계산 및 콜백 경로 |
| --- | --- |
| Core 파이프라인·Box·Sliver 제약 | 새 표준 제약의 검증과 동등성은 `compare_box`·`compare_sliver`가 맡는다. 이미 승인된 축과 같은 제약을 재사용하고, 재정의된 제약은 본래 검증·동등성 훅으로 전달한다. |
| Core 위젯의 배치 소유자 | LayoutBuilder는 기존 build scope에서 콜백을 실행하고 `measured_size`로 크기를 정한다. NavigationToolbar·OverflowBar·Overlay·Tooltip·Page·Sliver·2차원 viewport는 전용 정책을 사용한다. Autocomplete·측정 알림은 상속 배치의 실제 자식 또는 사용자 콜백을 중계한다. |
| Material AppBar·SliverAppBar·NavigationBar·계정 헤더 | `title_bar_bounds`, `title_bar_offset`, `padded_extent`, `navigation_tile`, `account_header`, `account_labels`. 선행 자식을 배치한 뒤 후행 자식을 측정한다. |
| Material Scaffold·ListTile·InputDecorator·Chip·Badge·Divider·버튼·분할 버튼·Carousel | 전용 Rust 정책으로 제약, 슬롯, 크기와 오프셋을 구한다. 입력 장식과 타일의 글꼴 측정은 실제 자식에게 묻는다. |
| Material 검색·드롭다운·선택 도구 모음·팝업·메뉴 앵커 | `search_panel`, `dropdown_panel`, `dropdown_field`, `toolbar_*`, `menu_*`, `popup_position`. 검색과 드롭다운은 엔진의 초기 결과를 받은 뒤 LayoutBuilder의 기존 build scope에서 자식을 만든다. |
| Material Slider·RangeSlider·날짜 선택 | Slider의 표면은 Core `widget_box`를 쓴다. RangeSlider는 앱이 제공한 thumb·overlay·tick의 선호 크기를 유지하고 `range_slider_size`로 크기를 정한다. 범위 thumb 중심과 접근성 사각형은 `range_thumbs`의 같은 결과에서 게시한다. 날짜 선택의 일·연도 delegate와 Dart → TS 생성기에서 같은 `calendar_grid`를 쓴다. |
| Material BottomSheet·메뉴 측정 콜백·FAB·장식 테두리 | 시트·메뉴 측정기는 상위 Proxy 배치 결과를 콜백에 전달한다. FAB의 최소 intrinsic은 0이고 나머지는 제약 변환 Box에서 상속한다. 장식 테두리와 slider indicator는 부모 최소 크기를 읽고 그린다. |
| Cupertino 컨텍스트 메뉴·선택 도구 모음·내비게이션 큰 제목·새로고침 | `context_menu_plan/place`, `toolbar_*`, `arrow_toolbar`, `large_title`, `refresh_step/layout`. 사용자 정의 alignment 훅과 실제 자식 측정 순서를 유지한다. |
| Cupertino 분할 컨트롤·picker·dialog·입력 필드 | 고정 분할은 `segment_*`, 가변 폭 슬라이딩 컨트롤은 `sliding_widths/slots/intrinsic`를 쓴다. 다이얼로그 우선순위·picker 열·편집 baseline을 전용 정책에서 계산한다. |

- 실제 Testbed 3 Web Release의 작은 화면에서 갤러리를 스크롤하고 ‘Search colors’를 열었다. 엔진의 검색 패널 호출 12회와 검색 기록이 비어 있다는 화면을 확인했다. 색상 메뉴에서 Indigo·Blue·Teal 항목과 tooltip 2회·화면 영역 8회·팝업 위치 4회도 확인했다.
- Pixel 5 API 33 Testbed 2 APK `f9da1dd8fdff7e02662f8d3883436636ba4715c96984300be3707613affc3bd3`에서 Gallery는 8회 폭 변경에 132 IPC, layout p50/p95 101.3/517.6ms였고 Mixed Scroll은 107 IPC, 155.7/363.0ms였다. 두 장면 모두 8/8회가 16.67ms를 초과했다. 섹션 순위 요청은 Gallery 18회에서 2회로 줄었다. Mixed Scroll의 실제 두 지속 트리에는 각각 73개와 722개의 노드가 있었고, flex 자식과 입력 등록 훅이 있는 외부 자식이 포함됐다.

- T2의 설치형 Windows 호스트에서 독립 세션 두 개에 같은 숫자 핸들을 등록했다. Wrap → Padding → 고정 Box의 첫 호출은 노드 3개 방문·너비 24, 같은 제약의 빈 변경분은 0개 방문이었다. 한 리프의 너비 변경 후 3개 방문·너비 29, 다른 세션은 너비 37이었다. 첫 세션에서 리프를 새 부모로 이동한 결과 및 옛 부모 제거 후 dry 너비는 모두 24였다. 첫 세션의 각 호스트 응답은 같은 입력을 받은 설치본 WASM의 바이트와 일치했다. 실제 앱 Mixed Scroll에서는 폭 1200 → 375, viewport 요청/응답 52/64바이트가 일치했고 Taffy WASM 로드는 0회였다.
- 배치 경계와 dirty 전파 규칙은 세션 시작 시 Rust에서 받는다. 사용자 getter는 판정에 필요한 경우에만 호출한다. 같은 폭의 이전 geometry를 연속 노드 구간으로 복원하는 Testbed 2 에뮬레이터 APK `837c34bb365e550cb87aaa7bb396ef856b8c8d34438c1e7402b60cb9d3727d62`에서 Gallery 응답은 36,716바이트, Mixed Scroll은 72,224바이트였다. 8회 측정의 p50/p95는 각각 99.1/511.1ms와 159.2/415.6ms였다. 응답 크기는 감소했고 레이아웃 시간은 TS 기준을 초과했다.

- T3에서 Windows x64 Release 설치 산출물 `8a6f23522f77286cb6af01c25fff996cdfe97918c90e5d68e4f6d2f08e1186eb`의 실제 호스트와 설치본 WASM을 비교했다. 두 Flex fit에서 baseline 12, 높이 23이었고 성공 응답은 바이트 단위로 일치했다. 중첩 작업 취소·만료 핸들 재개·무한 주축 오류도 대조했다. 같은 비동기 delegate가 A 실제 배치 → A dry 질의 → B 배치에서 실패한 뒤 두 타깃 모두 같은 순서로 한 번 재시도했다. B의 최종 너비는 22, 위치는 (14, 2)였다.
- Pixel 5 API 33 에뮬레이터의 Testbed 2 APK `3d1cdd31c2961036935123e36d409f00cf54f8206f2e1d416bec76513611ceae`에서 8회 폭 변경 시 Gallery는 78 IPC·응답 37,856바이트·layout p50/p95 53.0/599.6ms, Mixed Scroll은 72 IPC·응답 79,208바이트·80.8/310.1ms였다. 전송 실패는 0건이다. 입력 장식의 실제 자식 제약·측정 순서는 유지하며, 이 장면에서 해당 호스트 호출은 14회였다.
- 가변 높이 SliverList에 keep-alive 자식을 둔 실제 BuildOwner·PipelineOwner에서 빠르게 역방향으로 돌아오고 맨 앞에 9px 행을 삽입·삭제했다. 돌아온 자식의 렌더 객체가 같고, 오프셋이 9에서 0으로 복구되는 것을 확인했다.

- T5에서 실제 SectionList 뷰포트가 2번 행 안쪽 3px을 요청하면 먼저 23px로 이동하고, 폭 축소로 앞 행이 8px 커지면 31px로 보정되는 것을 검증했다. 행 안쪽 위치는 3px로 유지됐다. Grid의 선행 페인트 여백, 역방향 자식 좌표, 마지막 고정 행의 overflow, Wheel의 유한·무한 범위도 확인했다.
- Testbed 3 에뮬레이터 Grid Release `66ab9b2c44c29a1646c22ffb093c44c03000feb861f4324013dfc8cf7d681746`는 88 IPC, 응답 21,968바이트, layout p50/p95 105.7/341.1ms였다. Testbed 2 `a1de4eef30c742aa187e587423457994d57dbf7136586ebf502449978ad8240d`에서 Gallery는 77 IPC·26,668바이트·54.3/646.3ms, Mixed Scroll은 69 IPC·51,672바이트·83.8/435.9ms였다. 모두 같은 에뮬레이터의 TS보다 느리다.
- Web Testbed 2 Release `c131e20b50393af393cdbfd9cb27f7869245c2638a695608e073b6bee4c03b29`에서 Gallery 6.70/13.35ms, Mixed Scroll 9.87/14.57ms였고 두 장면 모두 레이아웃 시간의 예산 초과는 0/8이었다. requestAnimationFrame 간격 p95는 각각 16.67ms, 33.34ms였다.
- 고정된 Flutter 커밋 `71e4717a6178`의 Dart 선언 75개를 실제로 분석·생성했다. `generate-date-picker.ts --calendar-layouts --check`로 제품 파일의 두 달력 Grid 메서드를 대조했다. 이 모드의 `--write`는 날짜 입력·로케일 등 제품 쪽의 별도 동작을 보존한다.

- T6에서 전용 배치·질의 메서드를 직접 선언한 Core 위젯 22개·렌더 클래스 75개, Material 33개, Cupertino 14개의 구현을 대조했다. 실제 Web Testbed 2의 Selection → Sliders에서 시작 thumb의 48×48 접근성 영역을 드래그하자 범위가 20–80에서 40–80으로 변경됐다. 실제 엔진의 `range_thumbs` 호출은 3회였다. 새 Box 제약의 지연된 승인 이전에는 사용자 배치가 시작되지 않으며, 잘못된 입력·동일 제약 재사용·커스텀 제약의 훅 순서를 검사했다.
- 에뮬레이터 Testbed 2 APK `64530694f08612bc09947cf24952e91d9f95edff40855fb0e0a9fe6f9ca8a626`의 별도 추적에서 Gallery는 크기 변경 8회 동안 53 IPC·Rust 계산 7.14ms·호스트 왕복 750.3ms였고 Mixed Scroll은 61 IPC·9.27ms·411.7ms였다. WebView의 Box 결과 설치 시간은 각각 108.7ms·145.2ms, 배치 게시·폐기 처리 시간은 8.5ms·12.0ms였다. 추적 시간은 구간별 합계다.

- Linux x64 최신 설치본의 WebKitGTK 첫 화면에서 호스트 호출 239건을 확인했다. 첫 트리 요청/응답은 284/108바이트였고 Rust 계산은 32µs였다.
- Web Testbed 2 Release `72a4e57a480c7d058f240ef85740221e5685fe39bb4a1b320bcbc3ae1f5638c2`에서 Gallery와 Mixed Scroll의 폭을 각각 8회 바꿨다. layout p50/p95는 5.43/16.65ms와 12.09/16.75ms였고 같은 TS 기준은 3.17/5.08ms와 4.13/6.73ms였다. ‘끝으로’와 ‘처음으로’를 누른 8회 배치는 Taffy 0.29/0.63ms, TS 0.15/0.32ms였다. 돌아가기 버튼을 눌러 Gallery가 게시되기까지 각각 60.27ms, 81.02ms가 걸렸다.
- Pixel 5 API 33 x86_64의 Release `570ceef6a8cad7789293b1b586a986c273f385853dd57b20155df19adc08a76d`에서 같은 앱 동작을 확인했다. Gallery와 Mixed Scroll은 각각 57 IPC·요청/응답 9,452/20,316바이트·layout 38.5/489.2ms, 64 IPC·46,580/39,372바이트·89.1/420.3ms였다. TS 기준은 8.8/31.4ms와 23.4/44.6ms였다. 실제 끝/처음 버튼 배치는 Taffy 1.1/25.2ms, TS 0.4/19.9ms였고 Gallery 복귀 게시까지 각각 279.5ms, 509.5ms가 걸렸다.
