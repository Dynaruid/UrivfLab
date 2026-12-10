# 작업 기획서: Taffy 엔진을 WebView 안 WASM 하나로 통일하기

작성 기준은 2026-12-10 KST, UrivfLab `ce84114`와 그 위의 미커밋 work3 변경분이다. [work3.md](work3.md)의 후속 작업이다. work3는 네이티브 타깃의 엔진을 호스트 프로세스로 옮기려 했고, 실측 결과를 보고 그 방향을 접었다. work4는 모든 타깃에서 엔진을 WebView 안 WASM 하나로 두고, 호스트 엔진 경로와 그 경로 때문에 생긴 코드를 걷어낸다.

## 결정과 근거

**Taffy 엔진은 WASM 구현 하나만 둔다 (2026-12-10 결정).** work3의 "기본 엔진을 `'host'`로 전환한다"는 결정은 철회한다. 호스트 네이티브 엔진, 동기 브리지, 비동기 IPC 폴백은 모두 제거한다.

근거는 work3의 실측이다. Windows Components 창 크기 조절, 같은 빌드(`c5b03122…`)의 값이다.

| 엔진 경로 | 갱신 fps | layout p50 (ms) | 프레임당 호출 | 호출당 비용 |
| --- | --- | --- | --- | --- |
| WebView 안 WASM | 52.9~61.2 | 7.5~8.4 | 26 | 약 0.03ms |
| 호스트 네이티브 + 동기 브리지 | 13.8 | 65.7~66.4 | 26 | 2.1~2.5ms |

- **호스트 경로는 이 브리지로 WASM을 이길 수 없다.** 네이티브 계산으로 줄일 수 있는 시간은 프레임당 1ms 안팎이 상한이다(WASM 경로의 경계 비용 전체가 1.3~1.6ms). 반면 커스텀 프로토콜 호출은 정지 상태에서도 한 번에 약 0.9ms다. 프레임당 요청을 1개로 줄여야 본전이다.
- 호스트 경로가 40fps에 닿으려면 프레임당 호출을 3~5회로 줄여야 하는데, work3 4단계의 남은 항목을 모두 마쳐도 8~9회가 남는다.

## 현재 상태 (코드 조사)

- **엔진 경로가 셋이다.** WebView WASM, 호스트 동기 브리지, 호스트 비동기 IPC 중 하나를 시작할 때 고른다. WASM 로드가 실패하면 호스트 경로로 내려간다. [엔진 선택](Urivf/sdk/src/backends/tauri.ts#L192-L276)
- **호스트 쪽 코드.** [taffy_session.rs](Urivf/platform/tauri/taffy_session.rs)(445줄), 생성된 [taffy_generated.rs](Urivf/platform/tauri/taffy_generated.rs)(1,242줄), `taffy_permissions.rs`, [lib.rs](Urivf/platform/tauri/lib.rs#L352)의 프로토콜 등록이 있다. 플러그인 crate가 `urivf-taffy`에 의존하고, [build-supply.mjs](Urivf/eng/build-supply.mjs#L106)가 그 crate를 플러그인 배포물에 복사한다.
- **세션에 플래그가 둘 있다.** `deferred`는 "레이아웃이 비동기라 크기가 아직 없을 수 있다", `remote`는 "호출이 비싸니 묶어 보낸다"는 뜻이다. WASM 세션은 둘 다 거짓이다. [세션 생성](Urivf/src/hosting/taffy.ts#L231-L344)
- **레이아웃 코드 전체가 비동기 결과를 전제로 한다.** `LayoutResult<T>`는 `T | Promise<T>`이고, `readLayout` 약 900곳(89개 파일), `layoutSteps` 약 360곳, `afterLayout` 약 150곳이 이를 다룬다. Promise를 만드는 곳은 호스트 IPC뿐이다. [layout-result.ts](Urivf/src/framework/rendering/layout-result.ts)
- **작업 트리가 한 덩어리다.** work3 변경분 45개 파일(+2,043 / −451)과 새 파일 6개가 커밋되지 않았다. 호스트 경로 코드와, 엔진 위치와 무관한 개선(work3 4단계 1~3번)이 같은 파일에 섞여 있다.
- **Android에서 WASM 경로는 실행을 확인한 적이 없다.** work2가 엔진을 WebView로 옮긴 뒤 Android를 다시 빌드·측정하지 않았고, work3도 Android 측정을 하지 못했다.

## 목표

**모든 타깃에서 Taffy 엔진의 구현과 실행 경로가 하나다.** 저장소에 호스트 엔진 코드가 남지 않고, 성능은 지금의 WASM 경로보다 나빠지지 않는다.

지키는 원칙은 세 가지다.

- **지우기 전에 확인한다.** 폴백을 없애면 WASM이 실패한 앱은 시작하지 못한다. Android에서 WASM 경로가 동작하는 것을 먼저 확인한다.
- **단계마다 다시 잰다.** 각 단계 뒤 Windows Components 스윕이 1단계 기준선의 ±10% 이내인지 확인한다.
- **단계마다 커밋한다.** 삭제가 대부분이므로 단계별로 되돌릴 수 있어야 한다.

## 범위

### 하는 것

1. 스냅샷 커밋과 기준선 측정 (Android WASM 경로 확인 포함)
2. work3 변경분의 선별: 남길 것과 버릴 것
3. 호스트 엔진 경로 제거
4. `deferred`·`remote` 분기와 원격 전용 명령 제거
5. WASM 전용이 되어 필요 없어졌을 수 있는 구조의 측정과 결정
6. 문서와 마무리

### 하지 않는 것

- **호스트 네이티브 엔진과 브리지 개선.** work3는 여기서 종료한다. 루프백, 공유 버퍼 같은 다른 전송 방식도 다루지 않는다.
- **결과 반영(`taffy-result-apply`) 비용 절감.** 다음 기획으로 넘긴다. 5단계에서 찍는 프로파일을 그 작업의 출발점으로 남긴다.
- **Rust에서 텍스트 shaping.** work2와 같은 이유다.
- **Apple·Linux에서의 실행 확인.** 측정과 인수는 Windows와 Android에서 한다. 위험 항목에 적는다.

### 닫힌 기획에서 넘겨받지 않는 것

work2와 work3는 2026-12-10에 닫았다. 두 기획의 남은 일 중 Android 측정, S25 확인, 휴리스틱 정리, `taffy.wasm` 로드 실패 처리는 이 기획이 이어받는다. 아래는 이어받지 않으며, 필요하면 새 기획에서 다룬다.

- **work2 4단계의 남은 순수 규칙 노드 이전.** Baseline, Intrinsic\*, FittedBox, OverflowBox 계열, RotatedBox, Image 등이다.
- **work2의 Testbed 2 장면 측정.** Gallery와 Mixed Scroll이다.
- **work2의 Components 80~100ms 프레임 원인 조사.** 5단계의 프로파일에서 보이면 기록만 한다.
- **work3 4단계 4~6번.** LayoutBuilder 프로토콜 변경, 묶음 호출, RenderViewport의 폭 변경 경로다. WASM에서는 호출이 싸서 호출 수를 줄이는 이득이 작다.

## 단계별 작업

### 1단계. 스냅샷과 기준선

- 지금 작업 트리를 그대로 한 번 커밋한다. 이후 단계가 이 덩어리에서 골라 지우는 일이므로 되돌릴 기준점이 필요하다.
- **Android 기준선을 먼저 잰다.** 에뮬레이터에 깔린 작업 전 APK로 Elevation 폭 변경을 측정한다. 새 APK를 설치하면 사라지는 값이다.
- 현재 트리로 APK를 빌드해 `--engine webview`로 Elevation을 측정한다. Android에서 WASM 경로의 첫 실행 확인이다.
- Windows에서 WASM 경로로 Color·Elevation·Components를 3회씩 측정한다. 이후 모든 단계의 비교 기준이다.
- **완료 조건:** Windows 세 화면과 Pixel 5 AVD Elevation의 WASM 경로 수치가 한 표에 있다.
- **중단 조건:** Android에서 `runtime/taffy.wasm`이 로드되지 않거나 장면이 동작하지 않으면 3단계를 시작하지 않고 원인부터 해결한다.

### 2단계. work3 변경분 선별

work3에서 만든 것 중 엔진 위치와 무관한 것만 남긴다. 판단은 WASM 경로에서 같은 빌드로 항목을 켜고 꺼서 잰 값으로 한다. 3번과 2번은 `__URIVF_TAFFY_RULES__` 토글이 이미 있고, 1번은 임시 스위치를 하나 더 둔다.

| work3 항목 | 처리 | 이유 |
| --- | --- | --- |
| 4단계 2번: 아이콘 고정 크기 잎 | 남긴다 | 재개 라운드와 JS 측정 콜백을 없앤다. 엔진 위치와 무관하다. |
| 4단계 3번: 프레임워크 소유 경계의 Rust 정책 | 남긴다 | 측정 대상을 Rust로 옮기는 work2의 방향이다. 측정 콜백 0회를 유지한다. |
| 4단계 1번: 범용 명령 네 개의 TS 계산 ([taffy-local.ts](Urivf/src/hosting/taffy-local.ts)) | 측정 후 결정, 기본은 제거 | WASM에서는 호출당 약 0.03ms라 기대 이득이 프레임당 0.3ms 안팎이다. 대가로 Rust 규칙의 TS 사본과 비트 대조 테스트를 계속 맞춰야 한다. |
| 프레임 진단 추가분 (명령별 호출 수 등) | 남긴다 | 이후 측정에 쓴다. |
| 엔진 스위치, 동기 브리지, 세션 토큰, IPC 폴백 정리 | 제거 (3단계) | 호스트 경로 전용이다. |
| `// POC:` 임시 코드 | 제거 | 선별 측정이 끝나면 지운다. |

- 1번은 Components의 layout p50이 5% 이상 줄 때만 남긴다. 그보다 작으면 제거해 Rust를 유일한 구현으로 둔다.
- 남기는 항목도 켠 값과 끈 값을 기록한다. work3는 이 항목들을 호스트 경로에서만 쟀다.
- **완료 조건:** 항목별 WASM 경로 전후값과 결정이 표에 있다. `__URIVF_TAFFY_RULES__`와 `URIVF_POC_*`가 소스에 없다.

### 3단계. 호스트 엔진 경로 제거

- **SDK:** `openTaffy`가 WASM 세션만 연다. `taffy-bridge.ts`와 IPC 전송(`tauriCommands`, `measuredHost`, `taffy-bytes.ts`의 패킷 인코딩)을 지운다. [tauri.ts](Urivf/sdk/src/backends/tauri.ts#L192-L276)
- **실패 처리:** WASM 로드가 실패하면 Web 타깃과 같이 시작 오류로 끝낸다. 경고만 남기고 다른 경로로 내려가는 동작은 없앤다. [Web 쪽 처리](Urivf/src/hosting/taffy-web.ts#L75-L84)
- **설정과 도구:** `targets.native.layoutEngine`, `window.__URIVF_LAYOUT_ENGINE__`, 측정 도구의 `--engine`, `taffy-bridge-latency.mjs`를 지운다. `runtime/taffy.wasm`은 모든 타깃에 항상 넣는다. CSP `connect-src`에 추가한 `urivf.localhost`와 `allowLayoutBridge`를 되돌린다. [번들 구성](Urivf/sdk/tooling/vite/src/runner.mjs#L223) · [CSP](Urivf/sdk/tooling/cli/src/tauri-host.mjs)
- **호스트:** `taffy_session.rs`, `taffy_generated.rs`, `taffy_permissions.rs`, 프로토콜·페이지 이동 훅·명령 등록을 지운다. 플러그인 crate의 `urivf-taffy` 의존과 배포물에 crate를 복사하는 부분도 지운다.
- **바인딩 생성기:** Tauri 등록·어댑터·권한 목록 출력을 지우고, 브리지용 `echo` 명령을 계약에서 뺀다. `npm run generate:backend-bindings`와 `npm run check:backend-bindings`를 실행한다. [생성기](Urivf/sdk/bindings/taffy.mjs)
- **완료 조건**
  - `Urivf/` 소스에서 `taffy_open`, `taffy_session`, `layoutEngine: 'host'`, `urivf.localhost`가 검색되지 않는다(작업 기록 문서 제외).
  - Windows와 Android 앱이 동작하고 수치가 1단계 기준선의 ±10% 이내다.
  - `runtime/taffy.wasm` 요청을 막으면 앱이 원인을 밝힌 오류로 멈춘다.
  - Windows 실행 파일 크기의 전후값을 기록한다.

### 4단계. `deferred`·`remote` 분기 제거

세션이 항상 동기이고 호출이 싸므로 두 플래그가 가리던 코드는 실행되지 않는다.

- **`deferred`:** `TaffySession<true>`와 `Commands<true>`를 없애 세션 타입을 하나로 만든다. "크기가 아직 없다"를 처리하던 hit test 가드 6곳, 문단 2곳, 고정 잎 조건 1곳을 지운다. 대표 위치는 [object.ts:4863](Urivf/src/framework/rendering/object.ts#L4863), [paragraph.ts:1071](Urivf/src/framework/rendering/paragraph.ts#L1071), [taffy-tree.ts:982](Urivf/src/framework/rendering/taffy-tree.ts#L982)다. `layout-builder.ts`의 `deferred`처럼 이름만 같은 다른 개념은 대상이 아니다.
- **`remote`:** 배치 재생([taffy-batch.ts](Urivf/src/hosting/taffy-batch.ts)), 묶음 스크롤 세션 등록, 스크롤 선읽기, 큰 응답 캐시를 지운다. 호출부는 [taffy.ts:275-323](Urivf/src/hosting/taffy.ts#L275-L323), `sliver-list.ts:184`, `taffy-tree.ts:1082`, `root.ts:263`이다.
- **원격 전용 Rust 명령:** `publish_box_transition`, `restore_box_transition`, `padded_scroll_start`, `padded_list_finish`, `section_scroll`, `scroll_plan`이 후보다. 원격 세션 말고는 부르는 곳이 없는지 확인한 뒤 계약에서 지우고, 패킷 버전을 올린다. `scroll_frame`은 모든 세션이 쓰므로 남긴다.
- 비동기 세션을 만들어 쓰던 테스트(`scroll-frame-fixture.mjs`, `taffy-wrap.test.mjs`, `timer-picker.test.mjs`의 해당 부분)는 동기 세션으로 바꾸거나 지운다.
- **완료 조건:** 세션 타입에 `deferred`와 `remote`가 없다. 노드 테스트와 바인딩 일치 검사가 통과한다. `taffy.wasm` 크기의 전후값을 기록한다. 수치가 기준선의 ±10% 이내다.

### 5단계. 측정 후 결정하는 단순화

4단계까지 끝나면 레이아웃에 Promise가 들어올 길이 없다. 아래 둘은 호스트 왕복이 비쌌던 시절의 구조인데, 규모가 크므로 먼저 재고 결정한다.

**먼저 프로파일을 찍는다.** Windows Components 스윕의 CPU 프로파일로 layout p50 약 8ms가 어디에 쓰이는지 나눈다. work2부터 "남은 비용은 JS 쪽이고 위치는 모른다"로 남아 있던 항목이다.

1. **제너레이터 기반 레이아웃.** `layoutSteps`는 호출마다 제너레이터를 만들고 `readLayout`은 값마다 `yield*`를 거친다. 이 비용이 얼마인지는 재 본 적이 없다.
   - 프로파일에서 제너레이터 관련 시간의 비중을 본다.
   - 가장 뜨거운 경로 한 곳([object.ts:898](Urivf/src/framework/rendering/object.ts#L898)과 트리 레이아웃 루프)만 직접 호출로 바꿔 layout p50을 비교한다.
   - **10% 이상 줄면** 디렉터리별 변경분으로 나누어 전체를 직접 호출로 바꾼다. `LayoutResult<T>`는 `T`가 되고, `readLayout`·`afterLayout`은 패키지와 사용자 delegate를 위해 한동안 그대로 통과시키는 함수로 남긴다.
   - **그보다 작으면** 타입만 정리하고 코드는 그대로 둔다.
2. **왕복을 피하려던 휴리스틱.** forecast wave, 형제 측정 순서 재사용, `linearPlacements`, 제목 크기 재사용이 대상이다(work2 5단계). 하나씩 끄고 수치가 유지되면 지운다. 수치가 나빠지는 것은 남긴다.

- **완료 조건:** 프로파일의 비용 분해 표가 있다. 두 항목 각각에 대해 측정값과 결정(전환, 유지)이 기록돼 있다.

### 6단계. 문서와 마무리

- 엔진·SDK README에서 호스트 엔진과 `layoutEngine` 설명을 지우고 "모든 타깃이 `runtime/taffy.wasm`을 WebView에서 실행한다"로 고친다. [엔진 문서](Urivf/engine/README.md) · [SDK 문서](Urivf/sdk/README.md)
- S25에서 Elevation 드래그 회귀 기준을 확인한다. work2부터 미뤄진 항목이다.
- 최종 수치를 1단계 기준선과 한 표로 남긴다.

## 최종 채택 기준

| 항목 | 기준 |
| --- | --- |
| 엔진 경로 | 모든 타깃에서 WebView WASM 하나. 호스트 엔진 코드와 설정이 소스에 없다. |
| Windows 창 크기 조절 (Color·Elevation·Components, 900↔1400px) | fps와 layout p50이 1단계 기준선의 ±10% 이내이거나 더 좋다. |
| Android (Pixel 5 AVD, Elevation 폭 변경) | WASM 경로로 동작한다. 첫 폭 변경 프레임 시간이 1단계에서 잰 작업 전 APK보다 짧다. |
| Android 스크롤 (S25, Elevation 드래그) | 합성 FPS 중앙값 ≥ 100. |
| 정확성 | 타일 좌표와 시맨틱 순서가 1단계와 일치. 텍스트 모델 불일치 0건. 노드 테스트와 바인딩 일치 검사 통과. |
| 실패 처리 | `taffy.wasm` 로드 실패가 원인을 밝힌 시작 오류로 드러난다. |

비교는 빌드 부하가 없는 상태에서 같은 기기로 3회 이상 하고, 빌드 ID와 전후값을 한 표에 기록한다. Windows 앱은 `URIVF_WEBVIEW_DEVTOOLS=1`로 빌드한다.

## 위험과 대응

| 위험 | 대응 |
| --- | --- |
| Android WebView에서 WASM 경로가 동작하지 않는다. 지금까지 한 번도 실행을 확인하지 않았다. | 1단계에서 확인하고, 실패하면 3단계를 시작하지 않는다. |
| Apple·Linux에서 WASM 로드가 실패하면 폴백이 없어 앱이 시작하지 못한다. 이 기획은 두 플랫폼을 확인하지 않는다. | 렌더러(CanvasKit)가 이미 같은 WebView에서 WASM으로 돌고 있다는 점을 근거로 삼는다. 기기를 쓸 수 있으면 시작 확인만 한다. 문제가 나오면 1단계 스냅샷 커밋에 호스트 경로가 남아 있다. |
| 한 덩어리 변경분에서 골라 지우다가 남길 코드를 함께 지운다. | 1단계 스냅샷 커밋, 단계별 커밋, 단계마다 노드 테스트와 스윕. |
| 선별 판단이 측정 편차에 묻힌다. 같은 빌드의 WASM fps가 52.9~61.2로 흔들린다. | 3회 이상 재고 layout p50으로 비교한다. 5% 미만의 차이는 "차이 없음"으로 처리한다. |
| 제너레이터 전환의 규모가 크다(약 900곳). | 측정으로 이득을 확인한 뒤에만 한다. 디렉터리별로 나누고 호환 함수를 남긴다. |
| 원격 전용으로 본 Rust 명령을 다른 곳에서 쓰고 있다. | 지우기 전에 호출부를 확인하고, 명령을 지우면 패킷 버전을 올린다. |

## 진행 순서

1 → 2 → 3 → 4 → 5 → 6 순서다. 2단계의 측정은 토글이 있는 지금 빌드에서 끝내야 하므로 3단계보다 먼저 한다. 5단계의 두 항목은 서로 독립이고, 결과가 "유지"여도 1~4단계와 6단계만으로 이 기획은 완료된다.

## 진행 결과

### 1단계. 스냅샷과 기준선 (2026-12-11)

스냅샷 커밋은 `bf2ea3b`다. 측정 빌드는 모두 `URIVF_WEBVIEW_DEVTOOLS=1` Release이고, 빌드 부하 없이 쟀다. 같은 머신의 다른 프로세스(에뮬레이터, 브라우저, 에디터) 때문에 Windows 값의 회차 간 편차가 크다. 그래서 회차를 늘리고 중앙값으로 비교한다.

Windows 창 크기 조절(폭 900↔1400px, 16ms마다 8px), WASM 경로. 각 칸은 회차별 1차 스윕의 fps / layout p50(ms)이다. 프레임당 호출은 p50이다.

| 화면 | 빌드 | 1회 | 2회 | 3회 | 프레임당 호출 |
| --- | --- | --- | --- | --- | --- |
| Components | `c2c974b9…` | 41.6 / 9.71 | 39.1 / 10.39 | 41.0 / 10.22 | 13 |
| Color | `c2c974b9…` | 59.8 / 4.90 | 57.9 / 5.08 | 61.1 / 4.93 | 19 |
| Elevation | `c2c974b9…` | 52.0 / 9.05 | 55.4 / 8.84 | 44.4 / 11.02 | 26 |

같은 소스에 임시 스위치만 더한 빌드 `d2c0a53c…`의 Components 6회(1차 스윕 layout p50)는 10.27~13.39ms, 중앙값 11.5ms였다. 이후 단계의 Components 기준은 두 빌드 9회의 중앙값인 **layout p50 10.4ms**로 둔다.

Android(Pixel 5 AVD, Elevation 폭 변경 8회):

| APK | 엔진 경로 | 첫 폭 변경 (ms) | layout p50 (ms) | 프레임 간격 p95 (ms) |
| --- | --- | --- | --- | --- |
| 작업 전 (`721fffa1…`) | 호스트 IPC | 164 / 180 / 173 | 65.2 / 61.9 / 56.1 | 50 / 50 / 50 |
| 스냅샷 + 스위치 (`d2c0a53c…`) | WebView WASM | 38 / 44 / 48 | 23.7 / 28.3 / 21.7 | 67 / 100 / 100 |

- **Android에서 WASM 경로가 처음으로 동작을 확인받았다.** `runtime/taffy.wasm`이 로드되고 `layoutEngine`이 `webview`로 보고된다. 중단 조건은 해당하지 않는다.
- 타일 좌표(428·508px)와 시맨틱 순서가 작업 전 APK와 같다. 텍스트 모델 불일치는 0건이다.
- 첫 폭 변경 프레임은 작업 전 APK보다 약 4배 짧다(최종 채택 기준 충족).
- 애니메이션 프레임 간격 p95는 오히려 늘었다(50 → 67~100ms). layout은 줄었으므로 원인은 레이아웃 밖에 있다. 이 기획의 기준 항목은 아니므로 기록만 한다.

### 2단계. work3 변경분 선별

같은 빌드에서 항목을 끄고 켜서 잰 Components 1차 스윕 layout p50(ms)이다.

| 항목 | 켬 | 끔 | 차이 | 결정 |
| --- | --- | --- | --- | --- |
| 3번 프레임워크 소유 경계의 Rust 정책 (`c2c974b9…`, 3회씩) | 9.71 / 10.39 / 10.22, 호출 13 | 11.70 / 12.02 / 12.45, 호출 27 | −17% | 남긴다 |
| 2번 아이콘 고정 크기 잎 (3번을 끈 상태, 3회씩) | 11.70 / 12.02 / 12.45, 호출 27 | 11.83 / 12.53 / 12.73, 호출 27 | 차이 없음 (5% 미만) | 남긴다 (기획대로) |
| 1번 범용 명령 네 개의 TS 계산 (`d2c0a53c…`, 6·7회) | 중앙값 11.5, 호출 13 | 중앙값 14.9, 호출 23 | −23% | 남긴다 |

- 1번은 기획의 예상(프레임당 0.3ms 안팎)보다 훨씬 크다. WASM 호출 한 번에는 엔진 계산 말고도 패킷 인코딩·디코딩, 캐시 키 비교, 진단 계측이 붙는다. 그래서 호출당 실제 비용이 0.03ms보다 크다. 기준(5% 이상)에 따라 남기고, Rust 규칙과의 비트 대조 테스트(`taffy-local.test.mjs`)도 유지한다.
- 2번은 WASM 경로에서 수치 차이가 없다. 재개 라운드와 측정 콜백을 없애는 구조 변경이라 기획대로 남긴다.
- `__URIVF_TAFFY_RULES__`, 측정 도구의 `URIVF_POC_*`, 측정용으로 잠시 넣었던 `__URIVF_TAFFY_LOCAL__`을 지웠다. `__URIVF_LAYOUT_REMOTE__`와 `taffy_session.rs`의 POC 코드는 3단계에서 파일째 지운다.

### 3단계. 호스트 엔진 경로 제거

- SDK의 `openTaffy`는 `runtime/taffy.wasm`으로 WASM 세션만 연다. 로드에 실패하면 `Urivf layout engine initialization failed at <URL>`(원인 포함) 오류로 앱 시작이 멈춘다. 동기 브리지(`taffy-bridge.ts`), IPC 어댑터(`generated/taffy.ts`), 패킷 인코딩(`taffy-bytes.ts`)을 지웠다.
- 플러그인 crate에서 `taffy_session.rs`, `taffy_generated.rs`, `taffy_permissions.rs`, Android `taffy_trace.rs`, 커스텀 프로토콜·페이지 이동 훅·세션 상태·Taffy 명령 등록, `urivf-taffy` 의존을 지웠다. `build-supply.mjs`는 더 이상 엔진 crate를 플러그인 배포물에 복사하지 않는다.
- 바인딩 생성기가 Tauri 핸들러, IPC 어댑터, 권한 목록(`taffy_permissions.rs`, `taffy-permissions.generated.mjs`)을 만들지 않는다. 브리지의 `echo`는 계약이 아니라 `taffy_session.rs` 안의 분기여서 파일과 함께 사라졌다.
- `targets.native.layoutEngine`, `window.__URIVF_LAYOUT_ENGINE__`, `data-urivf-layout-engine`, CSP의 `urivf.localhost`와 `allowLayoutBridge`를 지웠다. 툴링 파일은 work3 이전 상태로 되돌렸다. 측정 도구에서는 `--engine`과 `taffy-bridge-latency.mjs`를 지웠다. Android 도구의 `--host-trace`(호스트 atrace)는 결과 반영 시간만 재는 `--apply-trace`로 줄였다.
- `npm run generate:backend-bindings`와 `check:backend-bindings`가 통과한다. 노드 테스트는 Urivf 101개, SDK·CLI·패키지 50개(건너뜀 1개)가 통과한다.

크기:

| 산출물 | 2단계 빌드 | 3단계 빌드 |
| --- | --- | --- |
| Windows 실행 파일 `urivf-tauri.exe` | 29,467,136 B | 26,516,992 B (−2.95 MB) |
| Android x64 APK | 26,549,691 B | 24,628,327 B (−1.92 MB) |

수치(빌드 `55cd5864…`, 1차 스윕 fps / layout p50 ms):

| 화면 | 1회 | 2회 | 3회 | 1단계 기준선 |
| --- | --- | --- | --- | --- |
| Components | 40.2 / 9.93 | 측정 도구 오류 | 38.6 / 10.84 | 중앙값 10.4 |
| Color | 75.9 / 4.23 | 64.8 / 4.56 | 63.2 / 5.02 | 4.90~5.08 |
| Elevation | 47.3 / 9.87 | 50.9 / 9.64 | 52.3 / 9.44 | 8.84~11.02 |
| Android Elevation 첫 폭 변경 | 36.3 | 36.4 | 48.0 | 38~48 |
| Android Elevation layout p50 | 19.4 | 21.7 | 23.2 | 21.7~28.3 |

- 모두 기준선의 ±10% 안이거나 더 좋다. Android의 타일 좌표·시맨틱 순서는 작업 전 APK와 같고 텍스트 모델 불일치는 0건이다.
- Components 2회차의 오류는 측정 도구가 아직 URL이 없는 DevTools 탭에 붙은 경우다. 이 작업 전에도 가끔 났다.
- `runtime/taffy.wasm` 요청을 막은 Windows 실행에서는 앱이 위 시작 오류로 멈췄다(`TypeError: Failed to fetch`가 원인으로 붙는다).

### 4단계. `deferred`·`remote` 분기 제거

- 세션 계약(`taffy-session.generated.ts`)에서 `deferred`, `remote`, `Reply<A, T>` 제네릭이 빠졌다. 모든 명령은 값을 바로 돌려주고 `close()`도 동기다. `createTaffySession(commands, release?)` 하나만 남았고 `TaffyTransport`·`publishLayoutBatch`·비동기 메모 분기를 지웠다.
- 원격 세션에서만 쓰던 프레임워크 경로를 지웠다: 뷰포트의 scroll plan과 미리 준비한 스크롤(`ScrollLookahead`, `taffy-scroll.ts`의 대부분, `taffy-batch.ts`), SliverPadding·고정 범위 목록·고정 캐러셀의 합친 요청, 섹션 목록의 안정 스크롤 계획, SliverList의 advance 재사용, 문단의 게시 입력 보존, 히트 테스트의 `deferred` 예외, 대기 중인 섹션 임대(`pending`).
- Rust 계약에서 지운 명령: `publish_box_transition`, `restore_box_transition`, `scroll_plan`, `padded_scroll_start`, `padded_list_finish`, `section_scroll`, `finish_prepared_scroll_list`, `compute_stats`. 엔진 안의 배치 스냅샷(`batch_states`), 뷰별 실행·계산 통계(`Tree::execute`)도 함께 지웠다. `padded_finish`는 `scroll_frame`이 쓰므로 내부 함수로 남겼다. 패킷 버전은 계약 해시라서 2073146735 → 3357346611로 바뀌었다. 4단계 전부터 TS에서 부르지 않던 `calendar_grid`, `tree_*`, `wheel_*`, `viewport_tiles`는 원격 전용이 아니어서 이 단계의 범위가 아니다.
- 진단의 `taffy-compute` 항목과 `root.ts`의 호스트 계산 기록, 측정 도구의 `rustMs`를 지웠다.
- 테스트: 지연된 응답이나 원격 명령을 전제로 한 16개를 지웠다(지연 IPC Wrap, 보류된 드래그, 대기 중 취소, IME 보류, 호스트 일괄 게시·전이, scroll plan·padded·prepared scroll 대조, 섹션 스크롤 창, 늦은 섹션 핸들, 지연 문단 히트 테스트 등). 나머지는 동기 세션으로 바꿨다. 가짜 세션에 `remote: true`를 붙여 예측 경로를 타던 테스트는 실제 엔진 세션(`engineSessionWith`)으로 바꿨고 기대값은 그대로 통과한다. `scroll-frame-fixture.mjs`, `timer-picker.test.mjs`도 동기로 바꿨다.
- `generate:backend-bindings`·`check:backend-bindings`가 통과한다. 노드 테스트는 Urivf 85개, SDK·CLI·패키지 50개(건너뜀 1개)가 통과한다. `cargo test`(urivf-taffy)도 통과한다.

크기:

| 산출물 | 3단계 빌드 | 4단계 빌드 |
| --- | --- | --- |
| `runtime/taffy.wasm` | 662,183 B | 630,583 B (−31,600 B) |
| Windows 실행 파일 | 26,516,992 B | 26,503,680 B |
| Android x64 APK | 24,628,327 B | 24,614,871 B |

수치(빌드 `c08dc5e1…`, 1차 스윕 fps / layout p50 ms):

| 화면 | 1회 | 2회 | 3회 | 1단계 기준선 |
| --- | --- | --- | --- | --- |
| Components | 38.0 / 11.00 | 40.4 / 10.26 | 36.8 / 10.20 | 중앙값 10.4 |
| Color | 64.2 / 4.56 | 62.4 / 4.75 | 59.5 / 5.14 | 4.90~5.08 |
| Elevation | 54.3 / 8.64 | 41.5 / 10.86 | 40.5 / 11.24 | 8.84~11.02 |
| Android Elevation 첫 폭 변경 | 35.0 | 36.1 | 40.2 | 38~48 |
| Android Elevation layout p50 | 22.7 | 23.0 | 24.6 | 21.7~28.3 |

- 모두 기준선의 ±10% 안이다. Android 타일 좌표·시맨틱은 3단계 빌드와 같고 텍스트 모델 불일치는 0건이다.

### 5단계. 측정 후 결정하는 단순화

**프로파일.** 소스맵을 넣은 Release 빌드(측정 전용, 커밋하지 않음)에서 Components 1차 스윕을 세 번 찍었다(1ms 표본, `taffy-windows-resize.mjs --profile`). 레이아웃(`PipelineOwner.flushLayout`) 안의 자기 시간 2,754ms를 나누면 다음과 같다.

| 항목 | 비중 |
| --- | --- |
| 렌더 객체의 레이아웃·무효화 코드(`object.ts` 등) | 27.6% |
| 레이아웃 중 위젯 빌드(LayoutBuilder) | 21.1% |
| WASM 엔진 | 13.7% |
| Taffy 어댑터(`taffy-tree.ts` 등) | 13.1% |
| 기타(값 비교·기하 등) | 7.7% |
| 페인팅·UI 값 | 6.4% |
| 세션·패킷 캐시·전송 계측 | 5.9% |
| `layout-result.ts`(제너레이터 보조 함수) | 3.1% |
| 패킷 인코딩·디코딩 | 1.4% |

- 전체 바쁜 시간에서 레이아웃은 약 47%다. 나머지는 페인트, 시맨틱, 프레임 제출이다.

**1. 제너레이터 기반 레이아웃 — 유지(타입·주석만 정리).** `flushLayoutSteps`, `performLayoutInScope`, 트리 레이아웃 루프(`Mirror.run`), `singleBoxLayout`을 직접 호출로 바꾼 측정 빌드(`d63c3b47…`)와 4단계 빌드를 번갈아 10쌍 쟀다. 1차 스윕 layout p50 중앙값은 12.19 대 12.26ms(−0.6%), 2차는 10.21 대 10.47ms(−2.5%)로 기준(10%)에 크게 못 미친다. 코드는 되돌리고 `layout-result.ts`와 `object.ts`의 주석에서 호스트 IPC 설명을 "비동기 사용자 delegate"로 고쳤다. `LayoutResult<T>`는 비동기 delegate를 위해 그대로 둔다.

**2. 왕복을 피하려던 휴리스틱.** 페이지 전역 값으로 하나씩 끄는 측정 빌드(`196baa71…`)로 쟀다. 같은 라운드 안에서도 기계가 점점 느려져서, 순서를 바꾼 반복과 ABBA 순서로 다시 쟀다.

| 휴리스틱 | 끈 쪽의 layout p50 변화 | 결정 |
| --- | --- | --- |
| forecast wave | Components −19% / −4% / −7%, 호출당 왕복 1.6 → 0.9ms | 지움 |
| 형제 측정 순서 재사용 | ABBA −2% / −5% / −10% | 지움 |
| `linearPlacements` | ABBA −8% / −9% / −25% (처음의 +11~29%는 측정 순서 탓) | 지움 |
| 제목 크기 재사용 | 스크롤 프레임 쪽 절반만 끈 측정은 Color·Elevation 모두 차이 없음 | 유지 |

- forecast: Rust 계약에서 `TreeRequest.request_forecast`, `TreeResult.forecast`·`prepared_forecasts`, `PreparedReceipt.forecasts`, `ScrollFrameResult.forecasts`, `PreparedBoxTree.fingerprint`·`known_return`과 관련 타입을 지웠다. 엔진의 투영 보관(`IssuedProjection`, 지문, 읽기 전용 예측 패스)과 TS 미러의 예측 임대·재생 상태도 지웠다.
- 형제 측정 순서 재사용(`siblingMembers`, `siblingMeasurements`, 문단 프로토타입 등록)과 `linearPlacements` 템플릿을 지웠다. 선형 체인의 제약 기억(`linearConstraints`)과 분기 재사용(`branches`)은 이 기획의 대상이 아니어서 남겼다.
- 제목 크기 재사용은 지우지 않았다. 어댑터가 기억한 높이는 스크롤 프레임 등록(revision)의 일부여서, 다 지우면 다시 방문한 폭의 프레임이 개별 경로로 떨어진다(테스트에서 BoxAdapter 개별 계산 6회). 기획의 "나빠지는 것은 남긴다"에 해당한다.
- 테스트: forecast 전용 테스트 1개를 지우고, 휴리스틱의 호출 순서를 확인하던 3개는 새 순서로 고쳤다(기하 결과는 같다). Urivf 84개, SDK·CLI·패키지 50개(건너뜀 1개), `cargo test`가 통과한다.

크기: `runtime/taffy.wasm` 630,583 → 609,645 B, Windows 실행 파일 26,503,680 → 26,494,976 B.

수치(빌드 `2ab3312e…`, 4단계 빌드와 ABBA 3라운드, 1차 스윕 layout p50 ms):

| 화면 | 5단계 중앙값 | 4단계 중앙값 | 라운드별 차이 | 호출 수(프레임당 p50) |
| --- | --- | --- | --- | --- |
| Components | 8.82 | 9.56 | −0.6% / −14.7% / −7.9% | 13 → 13 |
| Color | 3.80 | 4.35 | −11.8% / −11.6% / −13.4% | 19 → 20 |
| Elevation | 7.67 | 8.39 | −6.1% / −11.6% / −9.5% | 26 → 36 |

- 호출 수는 늘었지만 forecast 계산이 빠져 호출당 시간이 줄었다(Elevation 1.3~1.4 → 1.0~1.2ms).

Android x64 APK 24,614,871 → 24,606,375 B. 에뮬레이터 Elevation(5회, 3회째는 첫 폭 변경에서 엔진 왕복 3.6ms에 JS 쪽이 느렸던 튀는 값):

| 항목 | 1 | 2 | 3 | 4 | 5 | 중앙값 | 4단계 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 첫 폭 변경(ms) | 34.2 | 30.4 | 62.9 | 42.3 | 27.9 | 34.2 | 36.1 |
| layout p50(ms) | 21.3 | 23.7 | 21.5 | 18.3 | 23.8 | 21.5 | 23.0 |

- 타일 좌표·시맨틱은 다섯 번 모두 4단계 빌드와 같고 텍스트 모델 불일치는 0건이다.
- 프로파일용으로 `taffy-windows-resize.mjs`에 `--profile <file.cpuprofile>`을 남겼다(1ms 표본. 더 촘촘하면 응답이 연결 한도를 넘는다).

### 6단계. 문서와 마무리

- 엔진 README의 Taffy 절과 SDK README의 레이아웃 세션 절에서 호스트 엔진, `layoutEngine`, `urivf` 프로토콜, IPC 폴백 설명을 지웠다. 이제 "모든 타깃이 `runtime/taffy.wasm`을 브라우저나 WebView에서 실행하고, 로드 실패는 URL과 원인을 밝힌 오류로 앱을 멈춘다"고 적는다.
- **S25 Elevation 드래그는 확인하지 못했다.** 이 작업 동안 연결된 기기는 에뮬레이터(`emulator-5554`)뿐이었다. work2부터 미뤄진 이 항목은 기기를 연결할 수 있을 때 확인한다.
- 소스에 `layoutEngine` 설정, `__URIVF_LAYOUT_ENGINE__`, `data-urivf-layout-engine`, `allowLayoutBridge`, `urivf.localhost`, `taffy_session`, `request_forecast`가 남아 있지 않다(`git grep`). `custom-layout.ts`의 `layoutEngine`은 세션을 돌려주는 getter이고, 나머지 `deferred`는 이미지 캐시·시맨틱 등 레이아웃 엔진과 무관한 이름이다.

**최종 수치.** 1단계 빌드(`c2c974b9…`, `bf2ea3b`)와 5단계 빌드(`2ab3312e…`, `9e5696f`)를 빌드 부하 없이 ABBA 순서로 3라운드 쟀다. 각 칸은 세 라운드의 중앙값이다.

| 화면 | 항목 | 1단계 | 최종 | 차이 |
| --- | --- | --- | --- | --- |
| Components | 1차 스윕 fps / layout p50 | 37.6 / 10.43 | 41.6 / 8.42 | +11% / −19% |
| Components | 2차 스윕 layout p50 | 8.89 | 7.78 | −12% |
| Color | 1차 스윕 fps / layout p50 | 67.5 / 4.25 | 65.1 / 4.16 | −4% / −2% |
| Color | 2차 스윕 layout p50 | 3.72 | 3.48 | −6% |
| Elevation | 1차 스윕 fps / layout p50 | 55.3 / 8.57 | 59.1 / 7.28 | +7% / −15% |
| Elevation | 2차 스윕 layout p50 | 7.70 | 6.08 | −21% |

- 라운드별 1차 스윕 layout p50(1단계 → 최종): Components 10.65→8.39, 10.43→8.42, 10.25→9.22; Color 4.06→4.16, 4.28→3.98, 4.25→4.29; Elevation 8.66→7.48, 8.19→7.28, 8.57→7.28.
- 엔진 호출당 왕복(p50)은 Components 1.6~1.8 → 0.9~1.1ms, Elevation 1.2~1.4 → 1.0~1.1ms다. 프레임당 호출 수는 Components 13, Color 19 → 20, Elevation 26 → 36이다.
- Color의 fps −4%는 5% 미만이므로 "차이 없음"으로 본다.

| 항목 | 작업 전 APK (`721fffa1…`, 호스트 IPC) | 1단계 (`d2c0a53c…`, WASM) | 최종 (`2ab3312e…`) |
| --- | --- | --- | --- |
| Android Elevation 첫 폭 변경(ms) | 164 / 180 / 173 | 38 / 44 / 48 | 중앙값 34.2 (5회) |
| Android Elevation layout p50(ms) | 65.2 / 61.9 / 56.1 | 23.7 / 28.3 / 21.7 | 중앙값 21.5 (5회) |

- Android 값은 단계마다 따로 잰 것이어서 라운드를 섞지 않았다. 타일 좌표·시맨틱은 매 단계 직전 빌드와 같았고 텍스트 모델 불일치는 0건이다.

크기:

| 산출물 | 1·2단계 | 최종 |
| --- | --- | --- |
| Windows 실행 파일 | 29,467,136 B | 26,494,976 B (−2.97 MB) |
| Android x64 APK | 26,549,691 B | 24,606,375 B (−1.94 MB) |
| `runtime/taffy.wasm` | 662,183 B (3단계) | 609,645 B (−52,538 B) |

**최종 채택 기준 대조:**

| 항목 | 결과 |
| --- | --- |
| 엔진 경로 | 충족. 모든 타깃이 WebView WASM 하나이고 호스트 엔진 코드·설정이 소스에 없다. |
| Windows 창 크기 조절 | 충족. 세 화면 모두 layout p50이 같거나 낮고 fps는 ±10% 안이거나 높다. |
| Android 폭 변경 | 충족. 첫 폭 변경 34.2ms로 작업 전 APK(164~180ms)보다 짧다. |
| Android 스크롤 (S25) | 미확인. 기기 없음. |
| 정확성 | 충족. 타일·시맨틱 일치, 텍스트 모델 불일치 0건, 노드 테스트와 바인딩 일치 검사 통과. |
| 실패 처리 | 충족. 3단계에서 `runtime/taffy.wasm` 요청을 막으면 원인을 밝힌 시작 오류로 멈추는 것을 확인했다. |
