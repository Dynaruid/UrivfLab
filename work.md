# Urivf Taffy 레이아웃 엔진 개발 계획

작성일 2026-12-05 · 분석 기준 `f205f76` · 상태 **계획 작성 완료 / 구현 전**

**Urivf Taffy**는 뷰마다 제약 전파, 자식 측정, 배치와 증분 재계산을 담당하는 Rust 레이아웃 엔진이다. **Rust와 TypeScript 사이의 계약은 `Urivf/sdk/bindings`에서 생성한다.** 기존 Rust 분석기와 생성물 검사 절차를 재사용하고, 이 생성기에 UI 스레드에서 동기 호출할 수 있는 Wasm 출력을 추가한다. 첫 구현은 생성된 클라이언트를 통해 실제 Testbed의 `Wrap`을 배치하는 것이다. 최종 이관 대상에는 Core, Material, Cupertino, Sliver와 사용자 정의 레이아웃이 모두 포함된다.

## 1. 현재 경로와 설계 근거

- SDK의 `defineApp`은 뷰마다 `FrameworkRoot`를 생성하는 정의를 만든다. 프레임에서는 `BuildOwner.flushBuild()` 뒤에 `PipelineOwner.flushLayout()`이 실행된다. 현재 파이프라인은 relayout boundary, 깊이순 dirty 처리, 레이아웃 중 생성된 요청, 오류 시 남은 작업 복구를 처리한다. 제약이 같고 깨끗한 노드는 이미 재사용한다. Taffy가 이어받을 기준 동작이다. [SDK 진입점](Urivf/sdk/src/app.ts) · [프레임 순서](Urivf/src/framework/widgets/root.ts) · [파이프라인](Urivf/src/framework/rendering/object.ts)
- `FlexLayoutService`와 `PipelineOwner.flexLayout`은 남아 있고 현재 SDK에는 서비스 설치 지점이 없다. `RenderFlex`의 선택 경로는 지원 여부를 검사한 뒤 Flex마다 `Float64Array`를 두 번 생성한다. 11월 3일의 이전 Windows Hermes/C++ 실험에서 두 Gallery 열의 평균 surface FPS는 각각 52.592 → 52.641, 42.513 → 41.784였다. 당시 경계의 순이득은 확인되지 않았다. Taffy는 변경된 트리를 유지하고 내장 자식까지 연속 실행해 이 왕복을 줄인다. 현재 WebView의 기준값은 새로 측정한다. [기존 계약](Urivf/src/hosting/flex-layout.ts) · [Flex 구현](Urivf/src/framework/rendering/boxes.ts) · [기존 실험](history/26/11/03/work6-summary.md)
- Web과 Tauri WebView는 같은 프런트엔드에서 CanvasKit을 열고 문단을 조판한다. 현재 일반 Rust 명령은 웹에서 JSON을 쓰고 Tauri에서는 비동기 IPC를 쓴다. Taffy는 SDK의 화면 초기화에서 Wasm을 로드하고 UI 스레드에서 동기 호출한다. CanvasKit의 direct·worker 렌더링 모두 같은 레이아웃 결과를 받는다. [DOM 초기화](Urivf/sdk/src/frontend/dom/application.ts) · [웹 명령](Urivf/sdk/src/backends/web-wasm.ts) · [Tauri 명령](Urivf/sdk/src/backends/tauri.ts) · [문단 구현](Urivf/engine/skia-web/src/library.ts)

## 2. SDK 바인딩 검토와 채택 방식

| 확인한 구성 | 현재 코드의 동작 | Taffy에 적용할 결정 |
| --- | --- | --- |
| Rust 계약 분석 | 빌드 도구가 `src/urivf_commands.rs`에서 `NAMESPACE`, 공개 동기 함수의 인수 0개 또는 1개, `Result<T, BackendError>`를 읽는다. `syn` 기반 분석기는 crate 내부 타입, 이름 있는 구조체, unit enum, `Vec`·`Option`, Serde 이름을 해석한다. | 엔진 크레이트에도 같은 선언 관례를 사용한다. 첫 `Wrap`에 필요한 타입은 기존 분석기가 읽을 수 있다. [분석기](Urivf/sdk/bindings/src/lib.rs) · [타입 해석](Urivf/sdk/bindings/src/wire.rs) |
| 앱·패키지 명령 | `generateBindings`는 `registry.rs`, `index.js`, `index.d.ts`를 만든다. JS의 `invokeBinding`과 `checkedBinding`은 비동기이며, JSON용 숫자·배열 규칙을 검사한다. | 이 경로는 기존 앱 명령에 계속 사용한다. Taffy 생성물은 초기화된 Wasm 인스턴스를 받아 동기 함수를 호출한다. [생성기](Urivf/sdk/bindings/generate.mjs) · [JS 클라이언트](Urivf/sdk/bindings/client.js) · [Rust 값 검사](Urivf/platform/core/src/binding_value.rs) |
| SDK 내장 명령 | `generateSdkBindings`는 현재 platform-core 계약을 읽는다. `clipboard_policy`는 앱 레지스트리와 독립된 엔드포인트이지만 Web에서는 JSON, Tauri에서는 IPC를 거치고 두 클라이언트 모두 Promise를 반환한다. | SDK가 계약과 엔드포인트를 명시적으로 연결하는 구조를 재사용한다. Taffy 엔드포인트는 Web·Tauri 모두 프런트엔드 Wasm에 연결한다. 창의 명령 허용 목록에 Taffy를 추가할 필요가 없다. [생성된 내장 클라이언트](Urivf/sdk/src/backends/generated/builtins.ts) · [설치 앱에서 확인한 기존 경계](history/26/12/03/work2-summary.md) |
| 생성과 공급 | `readContract`는 읽은 Rust 원본을 추적하고 `publish`는 출력의 소유권과 변경 여부를 검사한다. `--check`는 누락되거나 오래된 생성물을 보고한다. 분석기 Wasm은 Node 빌드 도구에서 실행한다. | Taffy 전용 출력 함수와 SDK 빌드 호출을 추가해 같은 읽기·이름 검사·게시·검사 흐름을 쓴다. 앱에는 레이아웃을 실행하는 Wasm과 생성된 클라이언트만 공급한다. [분석기 빌드](Urivf/eng/build-bindings.mjs) · [SDK 빌드](Urivf/eng/build-sdk.mjs) |

**현행 동작을 확인한 예.** 현재 체크아웃의 분석기에 `WrapRequest { max_width: f64, children: Vec<Size> }` 선언을 전달해 함수와 두 구조체가 해석되는 것을 확인했다. 같은 위치의 `&[f64]`는 거부됐다. 현재 `checkedBinding`은 동기 함수를 주어도 Promise를 반환하며, `f64` 입력의 `Infinity`와 `Vec<f64>` 입력의 `Float64Array`를 거부했다. Urivf에서 최대 폭·높이의 `Infinity`는 정상적인 무제한 제약이다. 이 차이는 새 출력에서 해결하고 기존 JSON 명령의 유한 실수 규칙은 유지한다. [공개 바인딩 타입](Urivf/sdk/bindings/client.d.ts) · [BoxConstraints](Urivf/src/framework/rendering/constraints.ts)

### 첫 생성 계약과 호출 예

1. **원본.** 제안 경로는 `Urivf/engine/taffy/src/urivf_commands.rs`이며 네임스페이스는 `urivf.taffy`다. 첫 함수는 `pub fn layout_wrap(input: WrapRequest) -> Result<WrapResult, BackendError>`로 선언한다. 입력과 결과 구조체에 제약·방향·간격·측정된 자식 크기, 부모 크기·좌표·overflow를 정의한다. `BackendError`는 이 모듈에서 엔진 오류 타입의 이름으로 가져온다. 실제 배치 함수는 엔진 고유의 타입과 오류를 계속 쓸 수 있다.
2. **생성.** `generate.mjs`에 SDK 빌드 전용 `generateTaffyBindings({ check })`를 추가한다. 기존 `readContract → validateContract → publish` 사이에 Taffy용 출력 함수를 연결한다. 한 계약에서 **Rust Wasm 진입점과 패킷 판독·기록 코드**(`Urivf/engine/taffy/bindings/wasm.rs`), **동기 TS 클라이언트와 패킷 작성·결과 읽기 코드**(`Urivf/src/hosting/generated/taffy.ts`)를 생성한다. 두 경로는 구현할 위치다. T1의 생성 대상은 Wrap에 실제로 쓰는 타입으로 한정한다. 표현할 수 없는 타입은 해당 필드와 함수 이름을 붙여 생성 시 보고한다.
3. **실행.** SDK는 화면을 열 때 모듈을 준비하고 뷰 세션을 만든다. `RenderWrap.performLayout`은 기존 순서로 자식을 측정하고 생성된 작성기로 Wasm 메모리에 크기를 채운 뒤 `layout_wrap`을 한 번 호출한다. 같은 스택에서 크기·좌표·overflow를 읽어 Core에 반영한다. 세션과 호출별 버퍼 예약은 생성 어댑터가 관리한다. 공개 TS API에 포인터·버퍼 해제 책임을 노출하지 않는다.
4. **바이너리 계약.** wasm32의 offset·길이·세대 핸들은 `u32`, 좌표와 제약은 `f64`로 표현한다. 필드 순서, 정렬, 원소 수와 배열 범위, enum 표현을 생성기 양쪽에서 일치시킨다. Rust 메모리의 구조체 배치를 그대로 해석하지 않는다. 버퍼 범위·길이의 오버플로, 잘못된 핸들·세대는 Rust 진입점에서 거부한다. 레이아웃의 무한 상한은 그대로 전달하고 NaN·잘못된 제약·결과는 각 연산의 기존 규칙으로 판정한다. 입력을 쓰고 결과를 읽는 비용과 내부 복사는 성능 측정에 포함한다.
5. **중첩과 오류.** 후속 단계에서 `layoutChild`, 텍스트 측정, builder가 필요하면 Rust가 작업 종류와 재개 핸들을 반환한다. TS는 같은 스택에서 해당 작업을 수행하고 핸들로 재개한다. 앱 콜백이 중첩 질의를 하면 별도 작업 공간을 사용한다. Wasm 메모리 증가 후에는 뷰를 다시 얻고, 콜백 예외 시 진행 중인 작업을 정리한 뒤 원래 예외를 동기로 전달한다. 핸들과 알고리즘의 소유권은 엔진에 있다. 생성기는 호출과 값 전달만 담당한다.

## 3. 엔진 책임과 패키지 공급

| 담당 | 소유하는 일 | 경계에서 주고받는 값 |
| --- | --- | --- |
| **Taffy / Rust** | 렌더 노드 사이의 배치 관계, 제약 전파, 재배치 대상과 순서, 측정 의존성과 캐시, 내장 Box·Sliver 알고리즘, 실제 배치와 dry·intrinsic·baseline 질의, 결과 게시 | 노드 변경분, 뷰 제약, 스크롤 입력을 받아 크기·offset·baseline·overflow·SliverGeometry와 바뀐 노드를 돌려준다. |
| **Core / TypeScript** | Widget·Element·State와 공개 RenderObject의 수명, 앱이 재정의한 메서드·delegate·builder 실행, 스크롤 컨트롤러와 사용자 알림 | 노드와 속성의 변경을 알린다. 사용자 코드가 호출하는 `layoutChild`, 크기 읽기, 좌표 쓰기와 중첩 측정은 진행 중인 Taffy 호출에 연결한다. |
| **측정 제공자** | CanvasKit의 글꼴 선택·문단 조판·glyph·편집 질의, 이미지 고유 크기와 플랫폼이 제공하는 값 | Taffy가 요청한 제약에서 측정값과 유효 세대를 반환한다. RichText의 inline child 크기와 baseline은 Taffy가 배치 순서에 맞춰 공급한다. |
| **화면 소비자** | paint·합성·hit test·semantics·플랫폼 뷰·IME·DOM 오버레이 | 동일한 완료 배치의 좌표를 읽는다. 그리기 전용 변환과 `FlowDelegate.paintChildren`은 기존 paint 단계에서 적용한다. [Flow](Urivf/src/framework/rendering/flow.ts) · [입력과 접근성 좌표](Urivf/src/framework/widgets/root.ts) |

**빌드 순서.** Cargo 패키지는 `urivf-taffy`로 제안한다. SDK 빌드 잠금 안에서 ① 기존 바인딩 분석기 준비 ② Taffy의 Rust·TS 소스 생성 ③ 생성된 Rust 진입점을 포함해 제품 Wasm 컴파일 ④ Core 패키지의 staging에 클라이언트·로더·Wasm을 함께 게시하는 순서로 연결한다. Rust 계약과 참조 모듈, 알고리즘 원본, 생성기·툴체인·Cargo.lock을 빌드 키에 포함한다. 계약과 패킷 형식을 식별하는 ABI 값을 양쪽에 넣고 화면 초기화에서 확인한다. 현재 일반 패키지 탐색은 `kind: registry` 선언만 자동 처리하므로 Taffy는 워크스페이스 SDK 빌드에서 명시적으로 호출한다. [SDK 빌드](Urivf/eng/build-sdk.mjs) · [패키지 탐색](Urivf/eng/workspace-packages.mjs) · [패키지 staging](Urivf/eng/build-packages.mjs)

**설치 소비자.** 생성기는 `Urivf/sdk/bindings`에 두고, 런타임 생성물과 제품 Wasm은 `@urivf/core` 패키지가 소유하도록 제안한다. SDK는 이미 Core에 의존한다. SDK 화면과 단독 Core 호출이 같은 공급물을 사용하며 생성된 클라이언트는 DOM, Tauri, Node용 분석기를 import하지 않는다. Core 단독 build/prepack도 같은 빌드 단계를 호출한다. dev/release, 웹 하위 경로, 오프라인 Tauri에서 설치한 패키지만으로 모듈을 찾을 수 있어야 한다. [Core 패키지](Urivf/package.json) · [SDK 패키지](Urivf/sdk/package.json) · [샘플 공급](Urivf/eng/build-sample.mjs)

**세션과 동기 API.** Wasm 코드는 재사용하고 뷰별로 독립된 세션을 만든다. 자식 `PipelineOwner`도 소유 관계를 보존한다. 각 render node는 세대가 있는 핸들을 가지며, 생성·속성 변경·재정렬·재부착·폐기만 전달한다. 최초 연결 후 매 프레임 전체 트리를 직렬화하지 않는다. 공개 `RenderBox.layout`, `getDryLayout` 등은 owner에 붙기 전에도 같은 동기 API로 쓸 수 있어야 한다. 독립 Core 진입점에는 같은 Wasm을 동기 사용 가능한 형태로 공급하고, 부착 시 해당 노드의 소유권과 캐시를 정합하게 넘긴다. SDK → Core → SDK 순환 의존성을 만들지 않는다. [공개 레이아웃 API](Urivf/src/framework/rendering/object.ts) · [별도 준비 파이프라인](Urivf/src/framework/widgets/subtree-preparation.ts)

**호출 비용.** 첫 Wrap 이관 후에는 일반 내장 서브트리의 부모와 자식을 Rust 안에서 연속 배치한다. 생성 바인딩을 통과하는 단위는 트리 변경분, 앱 코드나 외부 측정이 필요한 지점, 완료 결과다. 깨끗한 자식까지 노드별로 순회하거나 `Vec` 전체를 JS 배열로 다시 만드는 비용이 없는지 실제 호출 수와 복사 바이트로 확인한다.

**사용자 코드와 오류.** 예를 들어 사용자 delegate가 A를 배치하고 `A.size`로 B의 제약을 정하면 A의 결과는 해당 콜백 안에서 즉시 보여야 한다. Taffy는 현재 호출 위치를 보존하고 동기 콜백을 정확히 한 번 실행한 뒤 돌아온다. 콜백 중에는 Rust의 가변 borrow를 유지하지 않는다. 허용된 자식 생성·중첩 질의와 금지된 재진입을 현재 API와 같은 지점에서 구별한다. 예외가 발생하면 이미 실행한 앱 콜백을 재생하지 않고, 미완료 결과가 paint에 노출되지 않게 하며, 남은 dirty 작업과 다음 프레임 복구 동작은 기존 구현에 맞춘다. [사용자 delegate](Urivf/src/framework/rendering/custom-layout.ts) · [LayoutBuilder](Urivf/src/framework/widgets/layout-builder.ts) · [Sliver 자식 생성](Urivf/src/framework/widgets/sliver.ts)

## 4. 이관 대상

아래 표는 구현 순서와 범위 판정의 기준이다. 각 단계에서 해당 계열의 상속 구현·mixin·생성 코드와 실제 소비자를 같이 조사해 빠진 종류를 같은 행에 추가한다. 위젯이 단지 선언적으로 자식을 조합하면 그 결과 RenderObject를 이관한다. 저장소가 제공하는 전용 배치 수식은 Rust 구현까지 추적하고, 앱이 공급한 알고리즘은 동기 콜백 경로로 추적한다.

| 계열 | 포함할 로직 | 대표 소스와 확인할 동작 |
| --- | --- | --- |
| 공통 파이프라인과 질의 | Constraints 동등성·검증, `sizedByParent`와 resize, `parentUsesSize`, dirty 전파·relayout boundary·측정 의존성, dry size·intrinsic 4종·두 baseline | [제약](Urivf/src/framework/rendering/constraints.ts) · [RenderObject/RenderBox](Urivf/src/framework/rendering/object.ts). dry 질의의 무변경성, 제약 동일 시 재사용, 자식 무효화 후 부모 재측정 |
| Box와 다중 자식 | Proxy·Constrained·Padding·Align·AspectRatio·FittedBox·Overflow·Offstage·AnimatedSize, Flex·Stack/IndexedStack·Wrap·ListBody·Table·Flow의 배치 단계 | [기본 Box/Flex/Stack](Urivf/src/framework/rendering/boxes.ts) · [Wrap](Urivf/src/framework/rendering/wrap.ts) · [Table](Urivf/src/framework/rendering/table.ts). RTL, 축 반전, stretch, baseline, 무한 제약, 배치 후 overflow |
| 측정이 필요한 말단 | RichText·inline placeholder, EditableText, 이미지·아이콘, 사용자 페인터의 선호 크기, 플랫폼 뷰 Box | [문단](Urivf/src/framework/rendering/paragraph.ts) · [편집](Urivf/src/framework/rendering/editable.ts) · [이미지](Urivf/src/framework/rendering/image.ts). 글꼴·폭·텍스트 배율·이미지 변경 시 정확한 질의만 무효화하고 caret·선택 좌표 일치 |
| Viewport와 Sliver | 일반·shrink-wrap·중첩 viewport, 고정·가변·prototype extent, 리스트·그리드·섹션·트리·헤더·padding·fill·overlap, wheel·2차원 viewport, 캐시/가시 범위와 scroll offset 보정 | [Viewport](Urivf/src/framework/rendering/viewport.ts) · [자식 관리자](Urivf/src/framework/rendering/sliver-multi-box-adaptor.ts) · [섹션 인덱스](Urivf/src/framework/rendering/section-extent-index.ts) · [2차원 뷰포트](Urivf/src/framework/widgets/two-dimensional-viewport-adapter.ts). lazy 생성·keep-alive·회수, 사용자 delegate 호출 순서, 역방향 탐색과 보정 |
| Core 위젯 및 공식 패키지 | `widgets/` 안의 전용 render class, overlay·toolbar·tooltip·platform view, Material·Cupertino의 표·캐러셀·배지·메뉴·picker·refresh·dialog 등 | [Overlay](Urivf/src/framework/widgets/internal/overlay-theater.ts) · [Material Carousel](packages/material/src/carousel.ts) · [Cupertino Dialog](packages/cupertino/src/internal/dialog-layout.ts) · [DatePicker delegate](packages/cupertino/src/date-picker.ts). 내장 정책은 Taffy 연산으로 등록하고 공개 위젯 생성자·상속 훅을 유지 |
| 사용자 확장 | 임의 RenderObject·RenderBox·RenderSliver·Constraints 하위 클래스, Single/MultiChildLayoutDelegate, 사용자 grid/열 너비/extent delegate, LayoutBuilder·Sliver builder | [Custom layout](Urivf/src/framework/rendering/custom-layout.ts) · [Grid delegate](Urivf/src/framework/rendering/sliver-grid.ts) · [Layout callback](Urivf/src/framework/rendering/layout-callback.ts). 내장 클래스를 상속해 메서드 하나만 재정의한 경우에도 해당 구현을 호출 |

## 5. 실행 순서

- [ ] **T1 · 생성 바인딩으로 실제 Wrap 배치.** `layout_wrap` Rust 계약과 계산을 작성하고 §2의 생성 함수를 추가한다. 생성된 Rust 진입점과 TS 클라이언트를 Core 패키지에 공급한 뒤 SDK 화면 → 뷰 세션 → `RenderWrap.performLayout`에서 소비한다. Testbed의 폭을 바꿔 무제한·유한 제약에서 부모 크기, 자식 위치와 overflow를 대조하고 실제 Wasm 호출 수를 기록한다. 첫 변경 묶음에 생성기와 제품 소비자를 함께 넣는다. [생성기](Urivf/sdk/bindings/generate.mjs) · [Wrap 구현](Urivf/src/framework/rendering/wrap.ts) · [Mixed Scroll](sample/urivf-testbed-app-2/src/mixed-scroll.ts) · [Testbed 3 컴포넌트](sample/urivf-testbed-app-3/src/components.ts)
- [ ] **T2 · 공통 트리와 질의.** T1의 뷰 세션에 지속되는 노드 트리를 두고 같은 Rust 계약에 노드 변경분, flush, dry/intrinsic/baseline 질의를 추가한다. `PipelineOwner`가 생성된 엔드포인트를 사용하고 `Wrap → Padding → 고정 크기 Box`를 Rust에서 연속 배치한다. 자식 변경 한 건, 깨끗한 다음 프레임, 다중 뷰·detach/reparent·단독 Core 사용에서 방문 노드와 호출 수를 확인한다. 준비 중인 서브트리는 현재처럼 실제 부모에서 최초 배치를 수행한다.
- [ ] **T3 · 동기 확장과 Box 계열.** 사용자 delegate가 자식을 배치하고 그 결과로 다음 자식을 배치하는 혼합 트리를 먼저 연결한다. 그 경계를 통해 Box·Flex·Stack·Wrap의 전체 질의와 Table·Flow까지 이관한다. Flex의 loose/tight, baseline, 제한 없는 축, 사용자 훅이 한 경로에서 동작하면 이전 Flex 패킷을 생성하는 내부 분기를 회수한다. `@urivf/core/hosting/flex-layout`은 공개 subpath이다. `public-entries.json`, 생성 exports와 설치 소비자를 확인해 기존 공개 계약 사용자는 이관할 수 있게 하고, 공개 경로를 제거하는 릴리스에는 호환성 변경과 대체 방법을 명시한다. [Core 공개 목록](Urivf/public-entries.json)
- [ ] **T4 · 문단·편집·외부 측정.** CanvasKit에 위임하는 측정을 Taffy 호출 경계에 연결한다. inline 자식의 측정과 배치, font 변경, 한글·RTL·줄바꿈, 편집 중 폭 변경을 검증한다. 같은 문단의 layout·paint·selection이 같은 자원을 참조하는지 확인한다. 이미지 비동기 로딩 및 플랫폼 뷰 resize의 무효화도 이 단계에서 연결한다.
- [ ] **T5 · 스크롤 레이아웃.** 규칙적 Grid와 고정 extent에서 시작해 가변 리스트·중첩/양방향 viewport·나머지 Sliver로 확장한다. Rust가 계산 중 필요한 인덱스를 요청하면 기존 Element가 그 시점에 자식을 생성·재사용하고 같은 배치를 재개한다. 첫 진입, 이미 본 영역 복귀, 빠른 역방향, 삽입·삭제, anchor 보정과 keep-alive를 확인한다. 스크롤 물리와 입력 이벤트는 현재 컨트롤러에서 공급한다.
- [ ] **T6 · 공식 패키지 및 기본 경로 전환.** 이관표와 실제 소스를 대조하여 Core·Material·Cupertino의 남은 전용 계산을 이관한다. 상속으로 내장 정책을 쓰는지, 고유 수식이 있는지, 앱 콜백을 중계하는지 기록한다. 생성 소스는 저장소에 재생성 입력이 있는 경우 그 입력과 함께 수정한다. 각 계열을 전환할 때 기존 내장 TS 알고리즘을 회수한다. 개발 중 미이관 계열은 기존 TS가 담당하되 한 노드·한 패스에는 하나의 구현만 결과를 게시한다.
- [ ] **T7 · 배포와 종료 판정.** 설치된 Core·SDK 패키지에서 Taffy가 기본 경로로 실행되고 로더와 Wasm의 ABI가 일치하는지 확인한다. 최종 이관 범위 전체에 생성물 일치 검사를 적용하고 개발용 선택 분기·오래된 프로토콜·중복 계산을 정리한다. SDK/엔진 문서에 바인딩 재생성 방법, 실제 호출 경로와 사용자 확장 방법을 반영한다. 플랫폼별 실행 근거와 성능 결과를 아래 기준으로 기록한다.

## 6. 바인딩·기능·성능의 완료 기준

**T1에서 확인할 바인딩 계약**

- Rust 필드 이름이나 타입을 바꿨을 때 Taffy 생성물의 `check`가 실패하고, 재생성하면 Rust·TS 양쪽이 같은 새 계약으로 빌드된다. `npm run generate:backend-bindings`와 `npm run check:backend-bindings`에 해당 경로를 T1부터 연결한다. 기존 앱 명령과 `clipboard_policy`의 생성 결과·비동기 호출·오류 계약도 기존 검사로 확인한다. [기존 검사](Urivf/sdk/bindings/bindings.test.mjs) · [루트 명령](package.json)
- 동기 호출의 반환 시점에 결과가 준비되고, 유효한 무한 상한은 손실 없이 왕복한다. 잘못된 버퍼 범위·세대와 ABI 불일치는 식별 가능한 오류를 낸다. 중첩 측정과 메모리 증가가 기존 호출의 버퍼를 손상시키지 않는지는 해당 기능을 추가하는 단계에서 확인한다.
- 설치된 Web과 Tauri WebView에서 생성된 클라이언트가 같은 Taffy Wasm을 호출하는지 확인한다. 레이아웃으로 발생한 앱 레지스트리·Tauri IPC 호출은 0건이어야 한다. 분석기 단독 통과, 패키지 빌드, 실제 화면 실행은 각각 구분해 기록한다.

**엔진 전체의 완료 기준**

1. **기능 범위.** Core·Material·Cupertino 각 계열에서 제품 진입점 → Rust 구현 또는 명시적 사용자/외부 측정 콜백 → geometry 소비자의 연결을 확인한다. 내장 수식을 단순히 TS 콜백으로 감싼 계열은 이관 중으로 기록한다. 일반 앱·직접 Core 호출 모두 기존 동기 동작을 유지하고, 앱별 feature flag 없이 배치한다.
2. **동등성.** 같은 입력에서 자식 순서, 크기, 좌표, baseline, overflow, scroll correction, hit 대상·편집·접근성 좌표를 현재 TS 동작과 대조한다. 이산 결과는 정확히 일치시키고 부동소수 오차는 기존 알고리즘의 경계 판정과 픽셀 결과에 맞춰 다룬다. 예외·재진입·재부착 사례에서는 호출 횟수, 순서, 다음 프레임 복구도 확인한다.
3. **비교 장면.** Testbed 3에서 Wrap 줄바꿈과 Grid resize, Testbed 2에서 Mixed Scroll 및 Gallery 첫 진입·복귀를 비교한다. 기존 TS Release와 Taffy Release에 같은 데이터·폰트·뷰 크기·DPR·입력 경로·렌더 모드를 적용한다. T1에서는 동일 버퍼를 쓰는 TS 계산도 비교해 할당을 줄인 효과와 Rust 실행의 효과를 구분한다. 비교용 경로는 개발 측정에만 쓴다. [Testbed 3 Grid](sample/urivf-testbed-app-3/src/app.ts) · [Gallery 섹션](sample/urivf-testbed-app-2/src/gallery-section.ts)
4. **성능 판정.** 목표는 대표 장면에서 layout p95와 사용자가 보는 프레임 지연을 함께 줄이는 것이다. 느린 프레임 한 건에서 자식 build/문단 측정, JS↔Wasm 호출 수, 바이트 작성·복사, Rust 계산, 결과 적용을 구분한다. 각 장면의 layout p50/p95, 프레임 간격 p95와 주사율 예산 초과 비율을 보고한다. cold 시작·첫 배치 시간, Wasm 크기·메모리도 함께 기록한다. Web과 Android 실기기 WebView Release에서 기준 실행의 변동폭을 넘는 개선이 반복되는지 보고, 작은 화면과 이미 방문한 구간의 회귀를 확인한다. 지연이 표시 주사율에 묶인 장면에서는 확보한 CPU 여유와 화면상 개선을 각각 기록한다. 기능 이관 완료와 성능 개선 확인은 별도 상태로 남긴다. [기존 프레임 계측](Urivf/src/framework/widgets/root.ts)
5. **제품 확인과 작업량.** SDK 공급을 변경한 단계에서 루트의 `npm run build "--" --app sample/urivf-testbed-app-2 --target web --mode release`로 제품 경로를 확인한다. Windows WebView2에서도 설치 앱을 실행한다. Android는 실제 기기에서 실행한 결과를 쓰고, Apple·Linux 등 공통 자산을 쓰는 타깃도 빌드와 실행 여부를 각각 적는다. 각 단계는 바뀐 계약 중심으로 검사하며 테스트 타임아웃은 20분, 반복은 보통 30회 이내로 한다. 임시 프로필과 비교 산출물은 실행 종료 시 정리한다. [CLI 빌드 모드](Urivf/sdk/tooling/cli/README.ko.md) · [저장소 작업 지침](.github/copilot-instructions.md)

**다음 작업은 T1이다.** 엔진의 `src/urivf_commands.rs`에 첫 Wrap 계약을 작성하고 `Urivf/sdk/bindings/generate.mjs`에서 동기 Wasm 출력을 생성한다. 설치한 Testbed에서 그 출력으로 줄바꿈을 계산하면 T1을 완료한다.
