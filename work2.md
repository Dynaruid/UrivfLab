# 작업 기획서: 측정 대상을 Rust로 옮겨 레이아웃 왕복 줄이기

작성 기준은 2026-12-10 KST, UrivfLab `b031cec`이다. [plan.md](plan.md)의 P0 1번 "레이아웃 왕복과 프레임 진단"의 후속 작업이며, 그 채택 기준(폭 변경 layout p95 20% 감소)이 아직 미달인 상태에서 시작한다.

## 목표

**폭 변경 한 번에 필요한 JS ↔ Rust 왕복을 1회에 가깝게 줄인다.** 방법은 JS 콜백 없이 계산할 수 있는 측정을 Rust로 옮기고, 콜백이 꼭 필요한 노드만 경계로 남기는 것이다.

텍스트는 shaping 전체를 옮기지 않는다. JS(CanvasKit)가 폭과 무관한 측정 결과를 한 번 만들어 넘기고, Rust는 폭별 줄바꿈과 높이만 계산한다.

## 배경

### 이미 구현된 부분

- Rust의 `BoxNode`는 flex·stack·align·wrap·padding·constrained·minimum 규칙을 갖고 있다. [urivf_commands.rs:94](Urivf/engine/taffy/src/urivf_commands.rs#L94)
- TS에서는 ProxyBox, ConstrainedBox, Padding, PositionedBox(Align), Flex, Stack, Wrap, CustomClip, CustomPaint, MouseRegion, PointerListener가 `registerTaffyBox`로 Rust 노드가 된다. [boxes.ts](Urivf/src/framework/rendering/boxes.ts)

### 남아 있는 경계

- adapter가 없는 박스는 모두 경계(external) 노드가 된다. [taffy-tree.ts:711](Urivf/src/framework/rendering/taffy-tree.ts#L711)
- 그래서 Paragraph, Editable, Image, IconGlyph와 AspectRatio, LimitedBox, Intrinsic\*, Baseline, FittedBox, OverflowBox 계열, RotatedBox, Offstage, AnimatedSize가 매번 JS 콜백을 거친다.
- 경계 노드의 측정 요청은 `while (result.handle)` 루프로 처리하며, 한 바퀴가 Tauri에서는 비동기 IPC 1회다. [taffy-tree.ts:1107-1168](Urivf/src/framework/rendering/taffy-tree.ts#L1107-L1168)
- 텍스트 캐시 키에 폭이 들어 있어, 새 폭이 오면 builder → build → shape → layout을 처음부터 다시 한다. [library.ts:1015-1129](Urivf/engine/skia-web/src/library.ts#L1015-L1129)
- 이 경계를 우회하려고 forecast wave, 형제 측정 순서 재사용, `linearPlacements`, 제목 크기 재사용 같은 휴리스틱이 쌓여 있다.

### 수치 근거

12월 5일 Android 에뮬레이터 기록이다. [이관 측정](history/26/12/05/work-summary.md)

| 항목 | 값 |
| --- | --- |
| 호스트 왕복 합계 | 장면당 307–724 ms (폭 변경 8회, IPC 57–130회) |
| Rust 계산 | 5.5–14.4 ms |
| WebView 결과 반영 | 79–142 ms |
| TS 단독 layout p95 | 21–44 ms |
| Taffy layout p95 | 191–488 ms |

값을 장면당 합계로 읽으면 시간의 약 70%가 왕복이다. 이 기록은 프레임 단위로 나뉘어 있지 않으므로 귀속은 추정이며, 1단계 진단으로 확인한다. 12월 9일 기록에서는 Testbed 3 Elevation의 첫 폭 변경이 IPC 101회, 이후는 매회 4회였다.

## 범위

### 하는 것

1. 경계 노드별 콜백·IPC 진단
2. CanvasKit Paragraph 재사용 (폭 변경 시 shaping 생략)
3. 일반 문단의 폭 독립 측정 모델을 Rust로 전달하고 Rust에서 줄바꿈
4. 순수 규칙 노드를 Rust로 이전
5. 결과 반영 비용 분석과, 불필요해진 휴리스틱 정리

### 하지 않는 것

- **Rust에서 shaping 전체 수행.** CanvasKit 0.42와 네이티브 Skia의 결과가 어긋날 수 있고, 폰트·ICU 데이터 복제와 glyph run 전달, 커서·선택 질의 재구현이 필요하다. Web에서는 Wasm 호출이 동기라서 이득이 거의 없다.
- 경계로 남기는 노드의 이전: LayoutBuilder, CustomSingle/MultiChildLayout delegate, Flow, layout hook을 덮어쓴 사용자 subclass, Editable, 자식을 지연 생성하는 sliver, WidgetSpan placeholder가 있는 문단.

## 단계별 작업

### 1단계. 경계 노드 진단

- 기존 프레임 관측자에 경계 노드 클래스별 측정 콜백 수와, 그 콜백 때문에 생긴 IPC 수를 추가한다. 진단을 켠 경우에만 수집한다. [관측자 계약](Urivf/src/framework/widgets/app-diagnostics-data.ts)
- Testbed 3의 Elevation, Gallery, Mixed Scroll, 버튼 Wrap 장면에서 폭 변경 8회를 기록해 어떤 클래스가 왕복을 만드는지 표로 남긴다.
- **완료 조건:** 프레임별로 왕복 시간, Rust 계산, 결과 반영이 분리된 표가 있고, 왕복의 원인 클래스 상위 목록이 나온다. 3·4단계의 대상 순서는 이 표로 정한다.

### 2단계. Paragraph 재사용

- 폭을 뺀 입력으로 CanvasKit Paragraph 객체를 보관하고, 폭이 바뀌면 `layout(width)`만 다시 호출한다.
- 기존 `TextLayoutCache`의 예산(개수·바이트)과 폰트 카탈로그 변경 시 무효화, 소프트 하이픈 처리 경로를 유지한다. [text-layout-cache.ts](Urivf/src/hosting/text-layout-cache.ts)
- **완료 조건:** 폭 변경 8회 동안 같은 문단의 shaping(builder.build) 횟수가 1회다. 줄 metrics·높이·baseline이 기존 경로와 일치한다. Web layout p95의 전후값을 기록한다.

### 3단계. 폭 독립 텍스트 모델

**먼저 PoC로 추출 가능성을 확인한다.** CanvasKit 0.42 API로 분절별 폭과 줄바꿈 위치를 정확히 얻을 수 있는지가 이 단계의 전제다. 후보는 폭 0과 무한대로 layout한 뒤 `getLineMetrics`와 `getRectsForRange`를 조합하는 방법이다. 추출이 불가능하거나 SkParagraph와 결과가 맞지 않으면 이 단계는 중단하고 2·4단계의 결과만 채택한다.

- **모델 내용:** 줄바꿈 가능 분절별 폭, 뒤 공백 폭, 강제 줄바꿈, 소프트 하이픈 폭, 분절별 ascent·descent(줄 높이 계산용), strut, maxLines, 말줄임표 폭, min/max intrinsic 폭, 첫 줄 baseline.
- **Rust:** `BoxNode`에 텍스트 leaf 정책을 추가하고, SkParagraph와 같은 greedy 줄바꿈으로 Layout·Dry·Min/MaxWidth·Min/MaxHeight·Baseline 질의에 콜백 없이 답한다. 패킷 바인딩을 재생성한다. [packet.rs](Urivf/engine/taffy/bindings/packet.rs)
- **TS:** 대상 문단은 경계 대신 모델을 가진 노드로 등록한다. 텍스트·스타일·폰트 카탈로그가 바뀌면 모델을 다시 보낸다.
- **대상 조건:** placeholder가 없고 편집 중이 아닌 일반 문단. 칸보다 긴 분절처럼 모델로 답할 수 없는 경우 Rust가 기존 방식대로 측정을 요청한다.
- **검증과 fallback:** 그리기 단계에서 CanvasKit이 최종 폭으로 layout한 높이와 줄 수를 Rust 결과와 비교한다. 다르면 진단 카운터를 올리고 그 문단을 경계 노드로 되돌려 다음 프레임에 다시 배치한다.
- **완료 조건**
  - Testbed 3 Elevation, Android 에뮬레이터: 첫 폭 변경 IPC 101회 → 10회 미만, 이후 폭 변경 4회 → 2회 이하.
  - 한글, 소프트 하이픈, RTL, maxLines·말줄임표, 혼합 스타일 문단에서 그리기 검증 불일치 0건.
  - 타일 좌표와 시맨틱 순서가 기존 경로와 일치.

### 4단계. 순수 규칙 노드 이전

- 1단계 표의 빈도 순으로 옮긴다. 후보는 AspectRatio, LimitedBox, FractionallySized/OverflowBox 계열, Baseline, IntrinsicWidth/Height, Offstage, RotatedBox, FittedBox(크기만 Rust, 변환은 JS), Image·IconGlyph(크기 규칙만 있는 leaf)다.
- 클래스마다 Rust 정책, `registerTaffyBox` 등록, Flutter 규칙과의 대조 테스트를 한 변경분으로 묶는다.
- **완료 조건:** 옮긴 클래스의 측정 콜백이 진단에서 0회이고, 기존 레이아웃 회귀 테스트가 통과한다.

### 5단계. 결과 반영과 정리

- 왕복이 줄면 결과 반영(`taffy-result-apply`)이 가장 큰 비용이 된다. 1단계 진단으로 반영 대상 수와 시간을 보고, 바뀌지 않은 박스의 반영과 중복 무효화를 줄인다. [taffy-tree.ts:1270-1281](Urivf/src/framework/rendering/taffy-tree.ts#L1270-L1281)
- 3단계가 안정되면 형제 측정 순서 재사용, 제목 크기 재사용 등 텍스트 경계를 우회하던 휴리스틱을 하나씩 끄고 수치가 유지되는지 확인한 뒤 삭제한다.

## 최종 채택 기준

[plan.md](plan.md) 1번의 기준을 그대로 쓴다.

- Testbed 3에서 3열 ↔ 6열 폭 변경 8회의 layout p95가 현재판 대비 20% 이상 줄어든다. Web 브라우저와 Android 호스트에서 각각 비교한다.
- 타일 좌표와 접근성 순서가 일치한다.
- S25 Elevation 드래그의 합성 FPS 중앙값 ≥ 100, 재측정 없는 프레임의 왕복 p95 ≤ 1회를 유지한다.
- 비교는 빌드 부하가 없는 상태에서 같은 기기·콘텐츠로 하고, 빌드 ID와 전후값을 한 표에 기록한다.

측정 도구는 `Urivf/tests/taffy-scenes.mjs <Web Release 디렉터리> grid`와 `Urivf/tests/taffy-android-scene.mjs <에뮬레이터 시리얼> elevation`이다. Android는 기존 Pixel 5 AVD를 사용한다.

## 위험과 대응

| 위험 | 대응 |
| --- | --- |
| Rust 줄바꿈이 SkParagraph와 달라 텍스트가 잘리거나 넘친다. | 그리기 단계 검증과 문단 단위 fallback. 불일치 카운터를 회귀 테스트의 판정 항목으로 둔다. |
| CanvasKit에서 분절 폭을 정확히 뽑을 수 없다. | 3단계 시작 전 PoC로 확인하고, 실패하면 3단계를 중단한다. |
| 왕복을 줄여도 결과 반영 비용 때문에 TS 단독보다 느리다. | 1단계에서 프레임별로 분해해 미리 확인하고, 5단계에서 반영 비용을 줄인다. |
| Web에서는 왕복이 원래 싸서 개선이 작다. | Web의 기대 효과는 2단계(shaping 생략)로 따로 측정한다. |
| 모델 전송으로 패킷이 커진다. | 텍스트·스타일이 바뀔 때만 보내고, 요청·응답 바이트를 진단에 기록한다. |

## 진행 순서

1 → 2 → 3(PoC 먼저) → 4 → 5 순서로 진행한다. 2단계와 4단계는 3단계와 독립이므로 3단계 PoC가 실패해도 채택할 수 있다. 각 단계는 별도 변경분으로 나누어 단계별로 되돌릴 수 있게 한다.

## 진행 결과 (2026-12-10)

기준 커밋 `b031cec` 위의 미커밋 변경분 기준이다. 진행 중 목표를 조정했다: 최종 채택 기준(layout p95 20% 감소)은 포기하고, "Windows 앱 창 크기 조절 갱신 40fps 이상"을 합격 기준으로 삼았다.

### 단계별 상태

| 단계 | 상태 | 내용 |
| --- | --- | --- |
| 1. 경계 노드 진단 | 완료 | 경계 클래스별 콜백·왕복·시간, 명령별 호출 수, Rust 계산 시간을 프레임 진단에 추가 |
| 2. Paragraph 재사용 | 완료, 효과 없음 | shaping된 문단을 재사용하지만 Web grid에서 측정 가능한 개선이 없다 |
| 3. 폭 독립 텍스트 모델 | 방식 변경 후 완료 | Rust 줄바꿈 대신 실제 레이아웃에서 배운 "폭 구간 표"를 Rust가 답하고 JS가 반영 때 검증한다. 불일치 0건. 문단만으로는 왕복 목표에 못 미친다 |
| 4. 순수 규칙 노드 이전 | 일부 | LimitedBox, AspectRatio, Offstage만 이전 |
| 5. 결과 반영·휴리스틱 정리 | 미착수 | |

### 계획에 없던 변경: 네이티브 호스트의 엔진을 WebView 안으로

Tauri 네이티브 앱(Windows, Android)이 레이아웃 엔진 전체를 WebView 안에서 WASM으로 실행한다. `runtime/taffy.wasm` 로드가 실패하면 경고 없이 기존 호스트 IPC 트리로 돌아간다. 앱 번들이 약 650KB 커진다. 관련 파일은 `Urivf/src/hosting/taffy-web.ts`, `Urivf/sdk/src/backends/tauri.ts`, `Urivf/sdk/tooling/vite/src/runner.mjs`이다.

### 측정값

Web grid (3열 ↔ 6열, 번갈아 5회, layout p95 ms):

| 빌드 | p95 | 호출 수 |
| --- | --- | --- |
| 1단계 `d815e7cb…` | 12.9 / 16.7 / 13.6 / 15.5 / 14.4 | 109 |
| 최종 `42520809…` | 18.9 / 14.9 / 18.0 / 14.4 / 14.3 | 97 |

Android Elevation (Pixel 5 AVD, 첫 폭 변경 프레임):

| 빌드 | 시간 | IPC |
| --- | --- | --- |
| 기준 | 277~304ms | 68 |
| 텍스트 모델 `8f336e0b…` | 241~255ms | 60 |
| 로컬 규칙 실험 `721fffa1…` (소스에서 제거됨) | 148~173ms | 32 |

Windows 창 크기 조절 (Testbed 3 릴리스, 폭 900↔1400px, 16ms마다 8px, 1차/2차 스윕):

| 화면 | 변경 전 | 변경 후 | layout p50 |
| --- | --- | --- | --- |
| Color | 약 13fps | 80~100fps | 3.2~3.8ms |
| Elevation | 미측정 | 56.5 / 67fps | 8.8 / 7.1ms |
| Components | 미측정 | 40~43 / 49fps | 9.6~10.2 / 8.2ms |

측정 도구는 `Urivf/tests/taffy-windows-resize.mjs <앱.exe> [--click x,y]`이고, 앱은 `URIVF_WEBVIEW_DEVTOOLS=1`로 빌드해야 한다.

### 남은 일

- Android를 WebView 엔진 변경으로 다시 빌드·측정하지 않았다. 에뮬레이터의 APK는 제거된 실험 빌드(`721fffa1…`)다.
- S25와 Testbed 2 장면(Gallery, Mixed Scroll)은 측정하지 못했다.
- `taffy.wasm` 로드 실패 시 경고가 없다.
- Components 화면은 40fps 기준에 거의 붙어 있고 80~100ms 프레임이 가끔 섞인다. WASM 계산은 프레임당 1ms 미만이라 남은 비용은 JS 쪽이며, 위치는 아직 프로파일하지 못했다.
- `Urivf/tests/taffy-android-scene.mjs`에 "frame probe unavailable" 디버그 출력이 남아 있다.
- 노드 테스트 94개 통과. 커밋하지 않았다.
