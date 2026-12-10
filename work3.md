# 작업 기획서: 네이티브 타깃의 레이아웃 엔진을 호스트 네이티브로 실행하기

작성 기준은 2026-12-10 KST, UrivfLab `a5cb263`이다. [work2.md](work2.md)의 후속 작업이다. work2는 네이티브 앱의 엔진을 WebView 안 WASM으로 옮겨 왕복 비용을 없앴다. work3는 그 엔진을 다시 호스트 프로세스의 네이티브 Rust로 실행하면서 같은 프레임 성능을 내는 것이 목표다.

## 검토 결론

**엔진을 네이티브로 되돌리는 것 자체는 쉽고, 성능은 전적으로 JS ↔ 호스트 경계 비용에 달려 있다.** 네이티브 경로는 지금도 WASM 로드 실패 시의 폴백으로 남아 있다. 다만 현재 전송 방식(Tauri `invoke`)으로는 호출 한 번이 약 3ms라서 쓸 수 없다. 목표를 이루려면 호출당 비용을 약 30배 이상 낮추는 동기 브리지가 필요하고, 그 결과에 따라 프레임당 호출 수도 줄여야 한다.

### 이번 검토에서 실측한 값

Testbed 3 Windows 릴리스(프런트엔드 `def59d3d…`)의 Components 화면에서 `Urivf/tests/taffy-windows-resize.mjs`로 폭 900↔1400px 스윕을 측정했다. 각 칸은 1차/2차 스윕이다.

| 엔진 경로 | 갱신 fps | layout p50 (ms) | 프레임당 호출 p50 / p95 | 프레임당 왕복 시간 p50 (ms) | 호출당 평균 |
| --- | --- | --- | --- | --- | --- |
| WebView 안 WASM (현재 기본) | 40.5~43.8 / 49 | 9.2~10.1 / 8.8~9.0 | 37 / 70, 29 / 38~66 | 1.4~1.6 / 1.3~1.4 | 약 0.03ms |
| 호스트 네이티브 + Tauri IPC (현재 폴백) | 5.0 / 5.5 | 160 / 148 | 42 / 110, 38 / 91 | 139 / 129 | 약 3.1ms |

- WASM 경로는 2회, 호스트 경로는 1회 측정했다. 호스트 경로는 DevTools로 `runtime/taffy.wasm` 요청을 막아 폴백을 유도한 임시 측정이며, 측정 중 다른 작업이 돌고 있었다. 자릿수 비교용으로만 쓴다.
- **호출 수는 두 경로가 거의 같다.** 차이는 전부 호출당 비용이다. 호스트 경로에서는 계산이 없는 명령(`compare_box`, `navigation_tile`)도 2~3ms가 걸리므로 비용은 계산이 아니라 전송이다.
- **네이티브 계산 속도로 얻는 이득은 작다.** WASM 경로의 왕복 시간(계산 포함)이 프레임당 1.3~1.6ms이므로, 계산이 빨라져도 프레임당 1ms 안팎이 상한이다. layout p50 9ms 중 나머지 7~8ms는 JS 쪽 비용이다.

### 호출당 3ms의 구성 (소스 추적, 미프로파일)

Tauri 2.13.0 / wry 0.58.2 기준으로 호출 한 번이 다음을 거친다.

- **Windows:** `fetch`(`https://ipc.localhost`) → UI 스레드의 `WebResourceRequested` → tokio 작업 생성(명령이 모두 `async fn`) → `verify_app_webview`가 `webview.url()`을 부르며 UI 스레드 왕복을 한 번 더 대기 → 계산 → `PostMessageW`로 UI 스레드에 돌아와 응답. 호출당 UI 스레드를 세 번 거치고, 창 크기 조절 중에는 그 스레드가 크기 변경도 처리한다. [dispatch](Urivf/platform/tauri/taffy_session.rs#L57) · [페이지 검증](Urivf/platform/tauri/lib.rs#L132)
- **Android:** 커스텀 프로토콜이 요청 본문을 읽지 못해 바이트를 JSON 숫자 배열로 보낸다. 응답은 `evaluateJavascript`로 돌아오고, 2,048바이트 이상이면 두 번째 fetch가 필요하다. `webview.url()`은 두 단계를 거친다.
- 저장소에는 JS → 호스트 동기 채널이 없다. 직접 경로는 Android 플랫폼 뷰의 비동기 `MessagePort`뿐이고, Urivf가 메인 WebView에 등록한 커스텀 프로토콜도 없다.

### 호출 수의 구성

1차 스윕 기준 프레임당 약 48회 중 `layout_tree` 17회와 `resume_tree` 10회가 56%(2차 스윕은 77%)다. 나머지 약 15회는 `compare_box`, `delegate_size`, `navigation_tile`, `layout_stack`, `navigation_toolbar`, `measured_size`, `title_bar_*`, `scaffold_areas` 같은 작은 순수 계산이다.

트리 호출을 만드는 경계 클래스는 콜백 중 호스트 호출 수(중첩 포함) 순으로 RenderTheater, RenderCustomMultiChildLayoutBox, \_RenderLayoutBuilder, RenderViewport, RenderCustomSingleChildLayoutBox다. RenderIconGlyph는 호스트 호출은 적지만 스윕당 230회 넘는 재개 라운드에 등장한다. RenderParagraph의 호스트 호출은 0회로, work2의 텍스트 폭 구간 표가 동작하고 있다.

## 목표

**모든 네이티브 타깃에서 엔진을 호스트 네이티브로 실행하고, 공통 브리지 하나라는 제약 안에서 프레임 성능을 낼 수 있는 데까지 끌어올린다.**

전제는 세 가지다(2026-12-10 결정).

- **기본 엔진은 `'host'`로 전환한다.** 측정 결과가 WASM 경로보다 느려도 전환한다. 아래 수준들은 전환 조건이 아니라 결과를 평가하는 기준이다.

- **네이티브 타깃은 모두 같다고 가정한다.** 설계와 기본값은 하나로 두고, 측정과 인수는 Windows와 Android에서 한다. 그 결과가 Apple·Linux에도 성립한다고 보고 두 플랫폼은 따로 확인하지 않는다.
- **브리지는 공통 구현 하나만 둔다.** 플랫폼 전용 전송으로 호출당 비용을 낮추는 길은 쓰지 않는다. 그래서 주된 수단은 프레임당 호출 수를 줄이는 것이다.

성능은 하나의 식으로 관리한다: **프레임당 경계 비용 = 호출 수 × 호출당 비용**. 현재 WASM 경로가 프레임당 1.3~1.6ms다.

| 수준 | 기준 (Windows Components 창 크기 조절) |
| --- | --- |
| 도달 목표 | 같은 빌드 WASM 경로와 동등. 경계 비용 p50 ≤ 2ms, fps와 layout p50이 ±10% 이내 |
| 최소선 | 40fps 이상 (work2의 합격 기준) |

도달 목표에 못 미쳐도 작업을 멈추지 않는다. 4단계를 끝까지 진행하고 WASM 경로와의 차이를 기록한다.

## 범위

### 하는 것

1. 엔진 위치 스위치와 두 경로의 기준선 측정
2. 동기 브리지 PoC와 호출당 비용 측정
3. 동기 네이티브 세션의 제품화
4. 프레임당 호출 수 줄이기 (이 기획의 중심)
5. 비동기 IPC 폴백 경로의 낭비 제거
6. 기본값 전환과 정리

### 하지 않는 것

- **Apple·Linux에서의 측정과 인수.** 같은 설계와 같은 기본값을 적용하되 실행 확인은 하지 않는다.
- **플랫폼 전용 브리지.** WebView2 공유 버퍼·호스트 객체, Android `@JavascriptInterface` 같은 방식은 쓰지 않는다(2026-12-10 결정). 네이티브를 하나로 다루기 위해 구현도 하나만 둔다.
- **Rust에서 텍스트 shaping.** work2와 같은 이유다.
- **JS 쪽 레이아웃 비용(결과 반영 등) 절감.** work2 5단계의 남은 일이며 엔진 위치와 무관하다.
- **Web 타깃.** 계속 WASM이다.

## 단계별 작업

### 1단계. 스위치와 기준선

- 엔진 위치를 명시적 설정으로 만든다(예: `targets.native.layoutEngine: 'host' | 'webview'`). 지금은 WASM 로드를 먼저 시도하고 실패하면 경고 없이 IPC로 넘어간다. work3 동안에는 한 빌드에서 두 경로를 비교할 수 있도록 실행 시점에도 고를 수 있게 한다. [엔진 선택](Urivf/sdk/src/backends/tauri.ts#L184-L217)
- `taffy-windows-resize.mjs`와 `taffy-android-scene.mjs`에 `--engine host|webview`를 추가한다.
- Windows의 Color·Elevation·Components와 Pixel 5 AVD의 Elevation을 두 경로에서 측정한다. work2에서 Android는 WASM 경로로 다시 측정하지 못했으므로 이것이 Android의 첫 기준선이다.
- 호스트 경로의 호출당 시간을 전송과 계산으로 나눈다. 계산 시간은 `URIVF_TAFFY_TRACE=1`의 `compute_us`로 이미 얻을 수 있다.
- **완료 조건:** 화면별·경로별로 fps, layout p50/p95, 프레임당 호출 수, 호출당 전송·계산 시간이 한 표에 있다.

### 2단계. 동기 브리지 PoC

패킷을 그대로 돌려주는 임시 명령으로 호출당 지연만 측정한다. 페이로드는 100B·1KB·8KB, 조건은 유휴 상태와 창 크기 조절 중이다.

**브리지는 하나만 둔다: Tauri 커스텀 프로토콜(`register_uri_scheme_protocol`)로 보내는 동기 XHR.** Rust 구현 하나가 네 플랫폼에서 동작한다. 확인할 점은 다음과 같다.

- **패킷을 싣는 방식.** Android는 커스텀 프로토콜의 요청 본문을 읽지 못한다. 플랫폼마다 갈라지지 않도록 모든 플랫폼에서 요청 헤더에 base64로 싣는 것에서 시작하고, 헤더 크기 한도와 큰 패킷의 분할 전송을 확인한다.
- **응답 읽기.** 문서의 동기 XHR은 `responseType`을 지정할 수 없다. 바이너리 응답을 문자열로 읽는 방식과 그 비용을 잰다.
- **핸들러가 도는 스레드.** Windows는 UI 스레드(`WebResourceRequested`)다. Android에서 요청 처리가 UI 스레드를 기다리는지 확인한다.
- **보안 헤더.** CSP `connect-src`와 COEP(`require-corp`)에서 요청이 허용되는지 확인한다.

전송 방식을 바꿀 수 없으므로 이 브리지 안에서 호출당 비용을 최대한 깎는다.

- 핸들러는 토큰 확인과 계산만 하고 받은 스레드에서 바로 응답한다. 호출마다 하던 페이지 검증, tokio 작업 생성, 스레드 복귀를 넣지 않는다.
- 한 요청에 패킷 여러 개를 실을 수 있게 처음부터 설계한다. 4단계의 묶음 호출이 이것을 쓴다.
- 인코딩 방식별(헤더 base64, URL, 가능한 플랫폼의 본문) 비용을 재되, 플랫폼마다 다른 방식을 쓰지는 않는다.

- **완료 조건:** Windows(유휴, 창 크기 조절 중)와 Pixel 5 AVD에서 호출당 p50·p95를 페이로드 크기별로 기록한다. 이 값으로 도달 목표와 최소선 각각의 프레임당 허용 호출 수를 계산해 4단계의 목표치로 삼는다. 예를 들어 호출당 0.1ms면 도달 목표는 프레임당 20회, 0.3ms면 6회다.
- **중단 조건은 하나다.** 동기 XHR이 커스텀 프로토콜에서 아예 동작하지 않으면 멈추고 방식을 다시 정한다. 느린 것은 중단 사유가 아니다.

### 3단계. 동기 네이티브 세션

- **호스트:** `dispatch`에서 Tauri 요청·응답 형식을 떼어 낸 `execute(세션, 연산, 패킷) → 바이트`를 만들고, 연산 이름으로 함수를 찾는 표를 바인딩 생성기가 만든다. 세션 자료구조(`Arc<Mutex<Session>>`)와 세대 검사는 그대로 쓴다. [세션](Urivf/platform/tauri/taffy_session.rs)
- **권한:** 세션은 기존의 검증된 `taffy_open` IPC로 열고, 그 응답으로 브리지 접근 토큰을 준다. 호출마다 토큰과 세션 키만 확인하고 `webview.url()`은 부르지 않는다. 페이지가 이동하면 그 WebView의 세션과 토큰을 폐기한다. 커스텀 프로토콜은 앱 페이지가 아닌 프레임에서도 요청할 수 있으므로 토큰 없는 호출은 거부한다.
- **TS:** 생성기에 동기 네이티브 어댑터를 추가한다. 형태는 `wasmCommands`와 같고 전송만 다르다. [WASM 어댑터](Urivf/src/hosting/taffy-web.generated.ts)
- **`target`의 두 의미를 분리한다.** 지금 `target === 'native'`는 "레이아웃이 비동기라 크기가 아직 없을 수 있다"(hit test 등 8곳)와 "호출이 비싸니 묶어 보낸다"(`scroll_plan`, `padded_scroll_start`, 배치 재생 등 6곳)를 함께 뜻한다. 동기 네이티브 세션은 앞의 것은 아니고 뒤의 것은 측정으로 정해야 한다. [세션 생성](Urivf/src/hosting/taffy.ts#L253-L328)
- **실패 처리:** 브리지를 열지 못하면 비동기 IPC로 내려가고 경고를 남긴다. `layoutEngine: 'host'`인 번들에서는 `taffy.wasm`(약 650KB)을 뺀다. [번들 구성](Urivf/sdk/tooling/vite/src/runner.mjs#L223)
- **완료 조건**
  - 같은 빌드의 Components 스윕에서 타일 좌표와 시맨틱 순서가 WASM 경로와 일치한다.
  - 프레임당 왕복 시간이 `호출 수 × 2단계에서 잰 호출당 비용`과 맞는다(브리지 외의 숨은 비용이 없다).
  - 기존 노드 테스트와 바인딩 일치 검사가 통과한다.

### 4단계. 호출 수 줄이기

호출당 비용을 더 낮출 수 없으므로 이 단계가 성능을 정한다. 아래 순서로 진행하고, 항목을 마칠 때마다 Components 스윕을 다시 재서 프레임당 호출 수와 경계 비용을 누적 표로 남긴다. 도달 목표를 만족하면 멈추고, 아니면 끝까지 간다. 프레임당 호출 수는 1차 스윕 실측(약 48회) 기준이다.

1. **범용 순수 계산을 TS에서 계산한다 (약 9회).** `compare_box`, `delegate_size`, `measured_size`, `compare_sliver`는 상태가 없는 몇 줄짜리 비교·clamp다. TS에 같은 계산을 두고, 무작위 입력으로 Rust 결과와 비트 단위로 대조하는 테스트를 명령마다 붙인다. work2에서 Android IPC를 68 → 32회로 줄였다가 소스에서 제거한 로컬 규칙 실험과 같은 방향이므로, 제거한 이유를 먼저 확인한다.
2. **크기 규칙만 있는 leaf.** RenderIconGlyph를 고정 크기 leaf로 등록해 재개 라운드를 없앤다. work2 4단계의 남은 항목이다.
3. **프레임워크 소유 경계를 Rust 정책으로 옮긴다.** 대상은 RenderTheater(Overlay)와, Scaffold·NavigationToolbar처럼 프레임워크가 delegate를 소유한 CustomMultiChildLayout·CustomSingleChildLayout이다. 규칙은 이미 `scaffold_areas`, `navigation_toolbar`, `navigation_tile`, `title_bar_*`, `layout_stack` 명령으로 Rust에 있다. 이들을 트리 정책으로 합치면 이 개별 호출(약 9회)과 경계마다 생기던 중첩 `layout_tree`·`resume_tree`가 함께 사라진다. 사용자 delegate는 경계로 남긴다.
4. **LayoutBuilder의 프로토콜을 바꾼다.** 경계는 유지한다. Rust가 "이 제약으로 builder를 실행하라"고 요청하고, JS는 재개 응답에 바뀐 노드를 실어 보내며, Rust는 같은 패스에서 자식까지 계산한다. 중첩 `layout_tree` 한 번이 사라진다. builder 호출 시점은 지금과 같다.
5. **묶음 호출.** 서로의 결과가 필요 없는 호출을 한 요청에 싣는다. 응답을 기다릴 필요가 없는 게시·승인은 다음 호출에 붙여 보낸다.
6. **RenderViewport의 폭 변경 경로.** 위를 마친 뒤 남은 호출을 다시 분해해 대상을 정한다. 스크롤은 이미 `scroll_frame` 한 번으로 처리하지만 폭 변경에서는 프레임당 콜백 2.4회가 중첩 호출을 만든다.

Rust로 옮기는 클래스는 Rust 정책, `registerTaffyBox` 등록, Flutter 규칙 대조 테스트를 한 변경분으로 묶는다. Rust 명령을 바꾸면 `npm run generate:backend-bindings`와 `npm run check:backend-bindings`를 실행한다.

- **완료 조건:** 항목별 전후의 프레임당 호출 수와 경계 비용이 표에 있다. 옮긴 클래스의 측정 콜백이 진단에서 0회다. 도달 목표를 만족했거나 여섯 항목을 모두 마쳤다.

### 5단계. 비동기 IPC 경로 정리

브리지를 열지 못했을 때의 폴백을 위한 작업이다. 다른 단계와 독립이라 언제든 할 수 있다. 측정은 Windows와 Android에서만 한다.

- 페이지 검증을 `taffy_open`에서 한 번만 하고, 호출마다 하던 `webview.url()` 왕복을 없앤다. 페이지 이동 시 세션을 폐기한다.
- 그 뒤 Taffy 명령을 동기 `fn`으로 바꿔 Windows에서 tokio 작업 생성과 `PostMessageW` 복귀를 없앤다.
- Android의 JSON 숫자 배열 인코딩을 base64 문자열로 바꿔 요청 크기를 줄이고 한 콜백에 실리는 응답 범위를 넓힌다.
- **완료 조건:** 호스트 IPC 경로의 호출당 시간 전후값을 기록한다. 프레임당 40회 수준에서는 호출당 1ms로 줄어도 도달 목표의 20배이므로, 이 경로는 폴백으로만 쓴다.

### 6단계. 기본값 전환과 정리

- 모든 네이티브 타깃의 `layoutEngine` 기본값을 `'host'`로 바꾼다. 조건은 정확성 기준(타일 좌표·시맨틱 순서 일치)뿐이고, 성능 수치는 조건이 아니다. `'webview'` 설정은 되돌릴 수단으로 남긴다.
- 전환 시점의 수치를 두 경로 비교표로 남긴다. 최소선이나 도달 목표에 못 미친 항목은 차이를 그대로 적는다.
- S25에서 Elevation 드래그 회귀 기준을 다시 확인한다.
- work2의 남은 일 중 `taffy-android-scene.mjs`의 "frame probe unavailable" 디버그 출력을 지운다.
- 엔진·SDK README의 실행 경로 설명을 고친다. [엔진 문서](Urivf/engine/README.md) · [SDK 문서](Urivf/sdk/README.md)

## 최종 채택 기준

| 항목 | 최소선 | 도달 목표 |
| --- | --- | --- |
| Windows 창 크기 조절 (Color·Elevation·Components, 900↔1400px) | Components 40fps 이상 | fps와 layout p50이 같은 빌드 WASM 경로의 ±10% 이내 |
| 경계 비용 | 기록만 한다 | 프레임당 왕복 시간 p50 ≤ 2ms, p95 ≤ 4ms |
| Android (Pixel 5 AVD, Elevation 폭 변경) | 1단계에서 잰 비동기 IPC 경로보다 빠르다 | 첫 폭 변경 프레임 시간이 WASM 경로 이하 |
| Android 스크롤 (S25, Elevation 드래그) | 합성 FPS 중앙값 ≥ 100, 재측정 없는 프레임의 왕복 p95 ≤ 1회 유지 | 같음 |
| 정확성 | 타일 좌표와 시맨틱 순서가 WASM 경로와 일치. 텍스트 모델 불일치 0건 유지 | 같음 |

비교는 빌드 부하가 없는 상태에서 같은 기기·같은 빌드로 하고, 빌드 ID와 두 경로의 값을 한 표에 기록한다. Windows 앱은 `URIVF_WEBVIEW_DEVTOOLS=1`로 빌드한다.

## 위험과 대응

| 위험 | 대응 |
| --- | --- |
| 동기 XHR이 커스텀 프로토콜에서 동작하지 않는다. | 2단계에서 멈추고 방식을 다시 정한다. 유일한 중단 조건이다. |
| "네이티브는 모두 같다"는 가정이 Apple·Linux에서 틀린다. WKWebView·WebKitGTK에서 동기 XHR과 커스텀 프로토콜의 동작이나 지연이 다를 수 있고, 이 기획은 그것을 확인하지 않는다. | 브리지를 열지 못하면 비동기 IPC로 내려가며 경고를 남기므로 앱은 동작하지만 느리다(Windows 실측 기준 호출당 약 3ms). `layoutEngine: 'webview'`로 되돌릴 수 있게 설정을 남긴다. |
| Windows에서 핸들러가 UI 스레드에서 돌아 크기 조절 중 느려지거나, 호스트가 JS를 기다리는 동안 JS가 호스트를 기다려 멈춘다. | PoC를 크기 조절 중에 측정한다. 호스트가 UI 스레드에서 WebView 응답을 동기로 기다리는 곳이 있는지 먼저 조사한다. |
| 브리지의 호출당 비용이 커서 4단계를 모두 마쳐도 도달 목표에 못 미친다. | 받아들이는 제약이다. 기본값은 그대로 `'host'`로 전환하고, 항목별 누적 표로 차이를 남긴다. |
| 브리지가 앱 페이지가 아닌 프레임에 노출된다. | 세션별 토큰, 페이지 이동 시 폐기, 토큰 없는 호출 거부. 플랫폼 뷰 iframe에서 호출이 거부되는지 테스트한다. |
| 동기·비동기 네이티브 경로의 동작이 서로 달라진다. | 같은 장면 테스트를 WASM, 동기 네이티브, 비동기 IPC 세 경로로 돌린다. |
| TS로 옮긴 순수 계산이 Rust와 어긋난다. | 대상을 상태 없는 범용 명령 네 개로 한정하고, 명령마다 비트 단위 대조 테스트를 둔다. |

## 진행 순서

1 → 2 → 3 → 4 → 6 순서다. 5는 독립이라 1단계 뒤 아무 때나 한다. 4단계의 1번과 2번은 브리지와 무관하게 WASM 경로에서도 호출 수를 줄이므로 3단계와 나란히 시작할 수 있다. 각 단계는 별도 변경분으로 나누어 단계별로 되돌릴 수 있게 한다.