# Urivf Taffy 레이아웃 엔진 개발 계획

작성일 2026-12-05 · 설계 검토 기준 `4a3c688` · 상태 **계획 수정 완료 / 구현 전**

**Urivf Taffy**는 뷰마다 제약 전파, 자식 측정, 배치와 증분 재계산을 담당한다. **같은 Rust 엔진을 웹에서는 WASM으로 빌드하고, 네이티브에서는 앱의 Tauri 호스트 바이너리에 링크한다.** `Urivf/sdk/bindings`에서 생성한 클라이언트를 통해 웹은 WASM 함수를, 네이티브 WebView는 Tauri의 `invoke`로 호스트에 등록된 Rust 함수를 호출한다. 첫 대상은 Testbed의 `Wrap`이며, 최종 구현 범위는 Core, Material, Cupertino, Sliver와 사용자 정의 레이아웃이다.

**교체 원칙.** 레이아웃 엔진은 하위 호환을 끊고 직접 교체한다. 각 연산을 Taffy에 연결하는 변경에서 기존 구현과 폐기할 공개 진입점을 삭제하고 저장소 내 호출부·샘플·테스트를 함께 수정한다. 외부 소비자를 위한 마이그레이션 도구·가이드, 호환 별칭, 구버전 유예 기간은 두지 않는다. T1~T7은 구현 순서이며, 교체한 연산은 제품에서 Taffy로만 실행한다. 웹 모듈 로드 실패, 네이티브 호스트 연결 실패, 계약 버전 불일치는 타깃을 명시한 초기화 오류로 보고한다.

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

- [ ] **T1 · 웹과 네이티브에서 같은 Wrap 배치.** §2의 Rust 계산·생성기와 두 제품 진입점을 한 변경 묶음에 넣는다. `RenderWrap.measure`의 줄 나누기·크기·좌표 수식을 Rust로 교체하고 실제 배치, dry layout, dry baseline이 공유하게 한다. 새 결과를 읽는 부모·질의 호출부부터 `flushLayout`, `FrameworkRoot.build`, 장면 캡처까지 완료 순서를 연결한다. Testbed에서 폭을 바꾸어 웹 WASM과 Windows 호스트의 Tauri 명령 양쪽의 호출과 결과를 §6 기준으로 확인한다. [Wrap 구현](Urivf/src/framework/rendering/wrap.ts) · [Mixed Scroll](sample/urivf-testbed-app-2/src/mixed-scroll.ts) · [Testbed 3 컴포넌트](sample/urivf-testbed-app-3/src/components.ts)
- [ ] **T2 · 공통 트리와 질의.** T1의 뷰 세션에 지속되는 노드 트리를 두고 같은 Rust 계약에 노드 변경분, flush, dry/intrinsic/baseline 질의를 추가한다. `PipelineOwner`가 생성된 엔드포인트를 사용하고 `Wrap → Padding → 고정 크기 Box`를 Rust에서 연속 배치한다. 자식 변경 한 건, 깨끗한 다음 프레임, 다중 뷰·detach/reparent·단독 Core 사용에서 방문 노드, WASM 호출 수, 호스트 호출 수를 확인한다. resize 중 늦은 응답과 뷰 종료 후 응답도 확인한다. 준비 중인 서브트리는 현재처럼 실제 부모에서 최초 배치를 수행한다.
- [ ] **T3 · 사용자 delegate와 Box 계열.** 사용자 delegate가 `await layoutChild(...)`로 얻은 크기에서 다음 자식 제약을 정하는 혼합 트리를 연결한다. 중첩 질의·예외에서도 두 타깃의 호출 순서와 횟수를 맞춘다. 그 경계를 통해 Box·Flex·Stack·Wrap의 전체 질의와 Table·Flow를 구현한다. Flex의 loose/tight, baseline, 제한 없는 축과 사용자 훅을 Taffy에 연결하는 변경에서 `FlexLayoutService`, `PipelineOwner.flexLayout`, 이전 패킷을 생성하는 분기를 함께 삭제한다. `@urivf/core/hosting/flex-layout`을 공개 목록과 패키지 exports에서 제거하고 저장소 내 참조를 정리한다. [Core 공개 목록](Urivf/public-entries.json)
- [ ] **T4 · 문단·편집·외부 측정.** CanvasKit에 위임하는 측정을 Taffy 호출 경계에 연결한다. inline 자식의 측정과 배치, font 변경, 한글·RTL·줄바꿈, 편집 중 폭 변경을 검증한다. 같은 문단의 layout·paint·selection이 같은 자원을 참조하는지 확인한다. 이미지 비동기 로딩 및 플랫폼 뷰 resize의 무효화도 이 단계에서 연결한다.
- [ ] **T5 · 스크롤 레이아웃.** 규칙적 Grid와 고정 extent에서 시작해 가변 리스트·중첩/양방향 viewport·나머지 Sliver로 확장한다. Rust가 계산 중 필요한 인덱스를 요청하면 기존 Element가 그 시점에 자식을 생성·재사용하고 같은 배치를 재개한다. 첫 진입, 이미 본 영역 복귀, 빠른 역방향, 삽입·삭제, anchor 보정과 keep-alive를 확인한다. 스크롤 물리와 입력 이벤트는 현재 컨트롤러에서 공급한다.
- [ ] **T6 · 공식 패키지의 내장 배치 교체.** §4의 범위와 실제 소스를 대조하여 Core·Material·Cupertino의 남은 전용 계산을 Rust로 교체한다. 상속으로 내장 정책을 쓰는지, 고유 수식이 있는지, 앱 콜백을 중계하는지 기록한다. 생성 소스는 저장소에 재생성 입력이 있는 경우 그 입력과 함께 수정한다. 각 계산을 교체하는 변경에서 기존 TS 수식을 삭제하고 해당 계열의 소비자를 갱신한다.
- [ ] **T7 · 배포와 종료 판정.** 설치된 Core·SDK 패키지에서 내장 레이아웃이 웹 WASM 또는 호스트에 링크된 Taffy에서 실행되는지 확인한다. 웹은 모듈 ABI, 네이티브는 명령의 레이아웃 데이터 형식 버전과 호스트 빌드 식별자를 대조한다. §4 전체에 생성물 일치 검사를 적용한다. 배포 패키지의 exports와 타입 선언에서 이전 Flex 계약이 제거됐는지, 런타임에 구 엔진 선택 분기나 TS 폴백이 남았는지 확인한다. SDK/엔진 문서에 바인딩 재생성 방법, 실제 호출 경로와 사용자 확장 방법을 반영한다. 플랫폼별 실행 근거와 성능 결과를 아래 기준으로 기록한다.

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
4. **성능 판정.** 각 타깃의 교체 전 TS Release와 비교한다. 웹에서는 WASM 호출 수·메모리 복사·계산 시간, 네이티브에서는 Tauri 명령 왕복 수·요청/응답 바이트·대기 시간·호스트 계산·결과 적용 시간을 기록한다. 각 장면의 layout p50/p95, 프레임 간격 p95, 주사율 예산 초과 비율로 화면에 미치는 영향을 본다. 첫 배치까지의 시간, WASM 크기 또는 호스트 바이너리 증가량과 메모리도 기록한다. Web과 Android 실기기 Release에서 기준 변동폭을 넘는 개선이 반복되는지, 작은 화면과 이미 방문한 구간에 회귀가 있는지 확인한다. 프레임 간격이 주사율에 묶이면 CPU 여유와 화면상 개선을 각각 기록한다. 기능 이관과 성능 개선은 별도로 판정한다. [기존 프레임 계측](Urivf/src/framework/widgets/root.ts)
5. **제품 확인과 작업량.** T1은 저장소 루트에서 `npm run build "--" --app sample/urivf-testbed-app-2 --target web --mode release`로 빌드한 웹 앱을 브라우저에서 연다. 같은 명령의 `--target windows`로 빌드한 앱은 WebView2에서 실행한다. 최종 확인에서는 Android 실기기에서 패키지 ABI와 호스트 호출을 확인한다. macOS·Linux·iOS도 타깃별로 빌드 여부와 실제 호스트 명령 실행 여부를 따로 기록한다. 각 단계의 테스트 타임아웃은 20분, 반복은 보통 30회 이내로 하고 임시 프로필·비교 산출물은 실행 종료 시 정리한다. [CLI 빌드 모드](Urivf/sdk/tooling/cli/README.ko.md) · [저장소 작업 지침](.github/copilot-instructions.md)

**다음 작업은 T1이다.** 단일 `layout_wrap` 계약에서 시작해 웹 WASM export와 Tauri 호스트의 Rust 명령을 연결한다. 설치한 Testbed에서 같은 폭 변경이 두 제품 경로를 각각 거쳐 동일한 Wrap 결과를 게시할 때 T1을 완료한다.
