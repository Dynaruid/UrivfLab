# work5. Urivf에 Vello WebGPU·WebGL2 렌더링 백엔드 추가

2026-12-20 KST · UrivfLab · **w5.1–w5.5 구현 및 비교 완료. Android 실기기 미확인, 에뮬레이터 WebGPU 미지원**

## 결론

**`vello_gpu` 하나로 두 백엔드를 추가한다.** Urivf가 기록한 `PaintFrame`을 Rust/WASM에서 공통 `Scene`으로 변환하고, 마지막 GPU 제출과 표면 관리를 WebGPU와 WebGL2로 나눈다. 브라우저와 Tauri WebView가 이 코드를 공유한다. 기존 앱은 계속 `ganesh-webgl2`로 실행한다. 여기서 WebGL의 지원 범위는 WebGL2다.

| 검토한 구현 | WebGPU | WebGL2 | 판단 |
| --- | --- | --- | --- |
| [Vello GPU 0.5.0](https://docs.rs/vello_gpu/0.5.0/vello_gpu/) | `wgpu`의 브라우저 WebGPU 경로 | 자체 `WebGlRenderer` | 채택. CPU에서 경로를 처리하고 GPU가 래스터화·합성한다. 장면과 자원 변환을 공유할 수 있다. |
| [compute 기반 vello](https://docs.rs/vello/latest/vello/) | compute shader 지원 환경에서 후보 | compute shader가 필요해 적용 불가 | WebGPU만 이 구현을 쓰면 장면 변환과 효과 대응이 두 벌 필요하다. 이번 범위에서 제외한다. |

[Linebender의 구분](https://github.com/linebender/vello#choose-a-renderer)에 따르면 예전 `vello_hybrid`의 현 이름은 `vello_gpu`다. 0.5.0은 마스크 레이어, 복잡한 필터 그래프, 일부 비격리 블렌드에서 panic 가능성을 명시한다. [기능과 제한](https://docs.rs/vello_gpu/latest/vello_gpu/#current-state)을 기준으로 호출 전에 지원 여부를 판정한다. 실제 앱의 시간과 메모리 측정, 기기별 실행 범위는 [w5.5 결과](#w55-비교와-인수)에 기록했다.

**첫 인수 목표**는 같은 Testbed 3 화면에서 두 Vello 프로필이 도형·경로·이미지·문단·중첩 picture를 그리고 입력과 크기 변경을 처리하는 것이다. Vello가 화면 전체를 직접 합성한다. CanvasKit은 초기에는 텍스트와 일부 자원 서비스에 남는다. 따라서 이 단계에서는 CanvasKit WASM의 다운로드·메모리 비용도 든다. 전체 화면을 CanvasKit으로 그려 한 장의 텍스처로 옮기는 방식은 인수하지 않는다.

## 현재 코드에서 바꿔야 하는 지점

| 경로 | 조사 결과와 설계 영향 |
| --- | --- |
| [Vite client](Urivf/sdk/tooling/vite/src/client.mjs) → [openApplication](Urivf/sdk/src/frontend/dom/application.ts) → [BrowserRenderer](Urivf/sdk/src/backends/browser/renderer.ts) | Web과 Tauri 모두 이곳에서 화면을 연다. `?profile=`을 이미 읽지만 CanvasKit 사전 로드, artifact 목록, `WebSkiaLibrary` 생성과 direct 제출이 고정돼 있다. 앱 명령용 `web-wasm.ts`·`tauri.ts`나 [work4](history/26/12/10/work4-summary.md)의 Taffy 세션은 변경할 이유가 없다. |
| [플랫폼 타입](Urivf/src/hosting/platform.ts) · [provider 등록과 검증](Urivf/sdk/src/runtime/providers.ts) · [생성기](Urivf/eng/generate-providers.mjs) | 현재 허용하는 Web 조합은 `ganesh-webgl2` 하나다. 타입, 런타임 검증, 생성 스키마, 프로필별 자원과 기능 선언을 함께 바꾼다. 생성된 JSON만 수정하면 다음 SDK 빌드에서 사라진다. |
| [runner](Urivf/sdk/tooling/vite/src/runner.mjs) · [release](Urivf/sdk/tooling/vite/src/release.mjs) · [배포 계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs) | 빌드 식별자와 검사기가 Ganesh/WebGL2를 전제한다. CanvasKit manifest는 0.42.0 파일 두 개만 허용한다. Vello용 manifest와 배포 검사가 별도로 필요하다. |
| [createWebServices](Urivf/sdk/src/backends/browser/services.ts) · [WebSkiaLibrary](Urivf/engine/skia-web/src/library.ts) | 문단 측정·선택, 폰트, hit test, 디코딩, picture, 캡처와 화면 제출이 한 객체에 있다. 표시 캔버스가 없어도 `rasterContext()`가 보조 WebGL2 표면을 만든다. WebGPU 단독 동작을 막을 수 있는 경로다. |
| [프레임 계약](Urivf/src/hosting/runtime.ts) · [명령 정의](Urivf/src/ui/types.ts) · [기존 replay](Urivf/engine/skia-web/src/replay.ts) | `submit`은 동기 수락과 지연 완료를 분리한다. 단순 도형 외에 4×4 변환, 차집합 클립, 그림자, 격리 레이어, 배경 효과, 플랫폼 뷰별 그리기 구간이 있다. 명령별 의미를 비교해야 한다. |
| [렌더 워커](Urivf/sdk/src/backends/browser/ganesh/renderer-worker.ts) · [네이티브 뷰](Urivf/sdk/src/backends/browser/native-platform-views.ts) | 워커는 CanvasKit 자산과 OffscreenCanvas를 전제로 한다. Windows OS 컨트롤 위 전경은 [skia-foreground](packages/skia-foreground/)가 담당한다. Vello 화면 추가만으로 두 경로까지 대체되지 않는다. |

## 선택과 배포 계약

아래 이름과 설정을 적용했다. `profile`은 렌더러와 GPU API를, `renderMode`는 실행 위치와 전송 방식을 고른다.

| profile | renderer / gpuBackend / gpuImplementation | 실행과 공급 |
| --- | --- | --- |
| `ganesh-webgl2` | `skia-ganesh / webgl2 / browser-webgl2` | 기본값. 기존 direct·auto·worker-transfer·worker-shared와 배포물 유지 |
| `vello-webgpu` | `vello-gpu / webgpu / browser-webgpu` | direct. Vello WASM과 CanvasKit 자원 서비스 |
| `vello-webgl2` | `vello-gpu / webgl2 / browser-webgl2` | direct. 같은 WASM에서 Vello의 WebGL2 구현 선택 |

- [앱 설정](Urivf/sdk/src/runtime/config.ts)에 `urivf.renderProfiles`를 제안한다. 생략하면 기존 프로필 하나만 공급한다. 배열 첫 항목은 앱의 기본값이고 나머지는 비교용이다. Testbed 3에서 세 프로필을 함께 공급하고 `?profile=vello-webgpu&renderMode=direct` 또는 `?profile=vello-webgl2&renderMode=direct`로 같은 빌드를 비교한다. URL에서 `profile`을 빼면 앱 기본값으로 돌아간다.
- 시작 시 명시적 SDK 옵션 또는 URL 선택을 앱 기본값보다 우선한다. 배포 목록 밖의 선택과 알 수 없는 조합은 오류로 알린다. [대화창](Urivf/sdk/src/frontend/dom/dialog-windows.ts)에도 선택과 자산 정보를 전달한다. Vello에서 `auto`는 direct로 결정하고 명시적 worker 요청은 이유와 함께 거절한다. CanvasKit worker로 넘어가면서 Vello로 기록되는 일이 없어야 한다.
- 명시한 GPU가 열리지 않으면 요청 프로필, 실패 단계, 원인과 사용 가능한 다른 프로필을 알린다. 이번에는 시작·실행 중 자동 엔진 전환을 도입하지 않는다. 다른 프로필로 다시 열 때는 새 canvas를 사용한다. [한 canvas의 context 종류 제약](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext)에 맞춰 표시 canvas를 다른 API로 미리 탐색하지 않는다.
- SDK provider의 기본값은 Ganesh로 유지한다. 빌드에는 앱 기본값과 공급 목록, 실행 진단에는 요청값·실제 프로필·실행 위치·보조 서비스·실패 단계·세대를 별도 기록한다. `qualification`은 검증 전 `notVerified`로 두고 현장 증거가 있는 범위만 갱신한다.

## 구현 순서

### w5.1 두 GPU 경로를 SDK와 샘플 빌드에 연결

- [x] `Urivf/engine/vello-web/`에 Rust crate와 얇은 TS 로더를 둔다. 제품 호출은 `openApplication → BrowserRenderer.open → Vello 표시 구현 → WASM`이다. [SDK 빌드](Urivf/eng/build-sdk.mjs)부터 npm workspace, 패키지 입력 해시, pack·샘플 supply, 설치된 패키지에서 Vite가 읽는 경로까지 한 단계로 잇는다. 독립 예제용 crate는 엔진에 넣지 않는다.
- [x] [배포 인덱스](https://index.crates.io/ve/ll/vello_gpu) 기준 `vello_gpu` 0.5.0, Rust 1.89 이상, [wgpu 30](https://index.crates.io/wg/pu/wgpu)을 출발점으로 lockfile을 고정한다. 두 의존성의 기본 기능을 끄고 Vello에는 `std`, `wgpu`, `webgl`, `full_image_support`, 필요한 gradient·blur 기능을 켠다. wgpu에는 `std`, `webgpu`, `wgsl`을 켠다. [0.5.0 소스](https://docs.rs/crate/vello_gpu/0.5.0/source/src/render/common/mod.rs)의 중복 경고에 맞춰 wgpu 쪽 `webgl`이 전이 의존성으로 켜지지 않는지 확인한다. 저장소 wasm-bindgen CLI와 crate 버전을 맞추고 `wasm32-unknown-unknown`에서 동시 빌드를 확인한다. 한 바이너리가 불가능하면 동일 변환 모듈로 기능별 WASM을 빌드하고 원인을 기록한다.
- [x] `@urivf/vello-web` 배포물에 JS glue, WASM, 버전·ABI·해시가 든 manifest, 라이선스를 포함한다. `runtime/vello/` 아래로 필요한 빌드에만 공급한다. dev·release·PWA 캐시·Tauri 번들 및 하위 base URL의 경로와 무결성을 맞춘다. 기존 CanvasKit 검사는 유지한다. Vello를 공급하지 않은 앱에 추가 바이너리나 초기화 요청이 없어야 한다.
- [x] 위 프로필 표를 provider·생성기·runner·release 검사에 적용한다. 실제 공급된 파일로 `select`를 호출하고 `prepareWebGraphics`와 본 로더가 중복 초기화하지 않게 한다. 기존 `BrowserRenderer`에 뷰 수명·공통 제출 검사를 남기고 direct 표시 구현을 분리한다. Ganesh worker 경로는 유지한다.

**완료 조건**은 설치된 SDK로 만든 Testbed 3의 최소 장면에서 두 프로필이 각자의 GPU 표면에 첫 `PaintFrame`의 clear와 사각형을 내고, 잘못된 해시·누락 파일·지원하지 않는 GPU가 구별되는 것이다. 이 단계에서 해당 명령만 처리하는 작은 변환 경로를 먼저 연결하고 w5.2에서 확장한다. 일반 UI 지원은 w5.3에서 판정한다.

**w5.1 결과** (2026-12-19, Windows 11, Chromium 156 headless, AMD Radeon 780M의 WebGPU와 ANGLE D3D11 WebGL2)

| 항목 | 결과 |
| --- | --- |
| 바이너리 | 한 모듈에 두 경로가 들어간다. `vello-web.wasm` 640 KB, glue `vello-web.mjs` 88 KB. `vello_gpu` 0.5.0, wgpu 30.0.2, wasm-bindgen 0.2.130을 lockfile에 고정했다. wasm32 의존 트리에서 wgpu 기능은 `std, web, web-sys, webgpu, wgsl`뿐이고 `wgpu-core`·`wgpu-hal`은 없다. |
| 빌드 체인 | `npm run build:sdk`가 crate 컴파일, wasm-bindgen, manifest와 서드파티 라이선스(170 KB) 생성을 [패키지 빌드](Urivf/eng/build-vello.mjs)에서 처리한다. supply가 `@urivf/vello-web`을 SDK peer 의존성으로 설치하고, Vello 프로필을 나열한 앱만 `runtime/vello/`와 라이선스를 배포물에 넣는다. `build.json`에 앱 기본값, 공급 목록, Vello ABI·버전·해시를 기록하고 release 검사가 대조한다. |
| 두 프로필 | Testbed 3 release 빌드에서 `vello-webgpu`, `vello-webgl2` 모두 첫 프레임의 clear와 사각형 4개를 Ganesh와 같은 색과 위치에 그렸다. 제출과 GPU 완료 수가 일치했다. 문단(9), 경로(21), 둥근 사각형(24), 그림자(36) 명령 114개는 건너뛰고 opcode와 함께 진단에 남는다. 모서리 반지름이 0인 `drawRRect`는 사각형으로 처리한다. Testbed 3의 배경과 바가 이 형태다. |
| 실패 구분 | 해시 불일치 `integrity`, 파일 누락 `missing-file`, `navigator.gpu` 없음 `webgpu-unavailable`, adapter 없음 `webgpu-adapter`, WebGL2 생성 실패 `webgl2-context`, 미공급·미지 프로필과 Vello의 worker 모드 `selection`. 오류에 요청 프로필과 빌드에 있는 다른 프로필이 들어가고 다른 렌더러로 넘어가지 않는다. |
| 경로 | 하위 base URL `/demo/`, PWA 오프라인(서버 정지 후 캐시만으로 `vello-webgpu` 표시), dev 서버에서 동작했다. Windows Tauri 빌드의 frontend에 `runtime/vello/`가 들어가고 native release 검사를 통과했다. Tauri 앱을 Vello 프로필로 실행하는 확인은 하지 않았다. |
| 기본 경로 | `renderProfiles`가 없는 Cupertino 2 빌드에는 `runtime/vello/`가 없고 시작 요청에도 Vello가 없다. Testbed 3도 기본 프로필에서는 Vello 파일을 요청하지 않는다. Ganesh direct, `auto`(worker-shared), `worker-transfer`는 그대로 동작했다. 모든 앱에 로더 JS가 지연 청크로 들어간다(바이너리 아님, 선택 전에는 요청하지 않음). |
| 수명 | 창 크기 변경, DPR 2, WebGL2 context 유실 후 복원에서 프레임이 이어졌다. WebGPU device 유실은 복구하지 않고 `surface-lost`로 알린다. |
| 테스트 | crate 단위 테스트 11개, [프로필 선택·manifest 테스트](Urivf/tests/render-profiles.test.mjs) 6개를 포함한 노드 테스트 90개 통과. |

다음 단계로 넘긴 것:

- 대화창은 프로필과 공급 정보를 물려받는다. 팝업 창의 canvas는 모듈을 불러온 창과 realm이 달라 WebGL2에서 `canvas-realm`으로 거절한다. WebGPU 팝업은 확인하지 않았다. 창별 모듈 로드는 w5.3의 dialog 범위에서 정한다.
- 플랫폼 뷰로 나뉜 프레임은 Vello에서 합성하지 않고 프레임마다 사유를 알린다(w5.4).
- 지원하지 않는 명령을 지금은 건너뛰고 센다. 제출 전 오류로 바꾸는 것은 w5.2 항목이다.
- `--disable-gpu` headless의 소프트웨어 WebGL2에서도 `vello-webgl2`가 열렸다. 소프트웨어 결과는 w5.5에서 따로 표시한다.

### w5.2 공통 장면 변환과 제출 수명 구현

- [x] [encodeFrame](Urivf/src/ui/frame-wire.ts)의 `format: 'web'`과 [Web wire](Urivf/src/ui/web-frame-wire-format.ts)를 재사용한다. [TS decoder](Urivf/src/ui/web-frame-wire.ts)와 Rust가 동일 바이트를 해석하도록 헤더, 길이, opcode, 유한수, 자원 종류·세대, 중첩과 복원 균형을 대조한다. 기본 한도는 [4096개 명령·512 KiB·32단계](Urivf/src/ui/frame.ts)이며 직렬화한 레코드와 자원 업로드에도 각각 상한을 둔다. 프레임당 일괄 전달하고 명령별 JS 호출과 JSON 변환을 피한다.
- [x] [자원 전송 코드](Urivf/sdk/src/backends/browser/render-resources.ts)에서 숫자 ID 대응과 의존 순서를 공유한다. 뷰·렌더러 세대별로 최초 등록, 변경, 해제만 반영한다. `drawPicture`는 보관한 명령을 재귀 변환하고 순환·과다 확장을 거른다. Vello에서는 SkPicture 선컴파일을 지연한다. 플랫폼 뷰 구간은 프레임의 별도 정보이므로 wire만으로 복원하지 않는다.
- [x] 두 구현이 같은 `Scene` 변환을 쓴다. [WebGPU Renderer](https://docs.rs/vello_gpu/latest/vello_gpu/struct.Renderer.html)는 secure context, adapter·device, surface 형식과 한도를 확인한 뒤 encoder와 queue로 제출한다. WebGPU 선택 시 wgpu의 GL 대체 경로를 허용하지 않는다. [WebGlRenderer](https://docs.rs/vello_gpu/latest/vello_gpu/struct.WebGlRenderer.html)는 HTML canvas에서 초기화하고 자체 WebGL2 context와 texture bindings를 사용한다. Ganesh와 GL 상태를 공유하지 않는다.
- [x] [기존 표면 계산](Urivf/engine/skia-web/src/surface.ts)에서 backing 크기, DPR, `maxRasterScale`, Windows retained backing과 좌표 오프셋을 공통화한다. 크기는 Vello의 `u16` 변환 전에 장치 한도와 함께 검사한다. 0 크기, 한도 초과, 리사이즈, sRGB·premultiplied alpha, y축 및 투명 배경을 두 표면에서 대조한다.
- [x] 동기 `submit`에서 오래된 세대·숨김·크기·용량을 먼저 검사한다. `accepted`에서만 lease 소유권을 한 번 넘기고 `rejected`는 호출자가 보유한다. 일부 제출 후 상태가 불분명하면 `unknown`으로 보존해 drain에서 정리한다. 지원하지 않는 명령은 제출 전에 명시적 렌더 오류로 처리하고 `busy`로 무한 재시도하지 않는다.
- [x] WebGPU는 [queue 완료 통지](https://developer.mozilla.org/en-US/docs/Web/API/GPUQueue/onSubmittedWorkDone)에 대응하는 wgpu 콜백, WebGL2는 fence와 비차단 poll로 제출 슬롯을 회수한다. GPU 완료가 관측될 때만 `gpu-retired`를 보내고 실제 표시 여부는 `unobserved`로 둔다. [device loss](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/lost)·context loss 때는 수락 중지, 이전 제출 정리, 세대 갱신, 자원 복원, 전체 재그리기를 수행한다. 이전 세대의 늦은 콜백과 dispose 경합을 차단한다.

**완료 조건**은 같은 명령으로 두 표면에 같은 위치와 색이 나오고, 연속 갱신·유실·종료 후 미회수 lease와 중복 완료 통지가 0건인 것이다.

**w5.2 결과** (2026-12-19, w5.1과 같은 기기·브라우저)

| 항목 | 결과 |
| --- | --- |
| wire 대조 | Rust 해석기가 레코드를 명령 단위로 묶고 `decodeWebFrame`과 같은 구조를 검사한다. 헤더·길이, 4096 레코드, 유한수, 세대(0 이상 안전 정수), paint 선행, 연속 행과 경로 행 수, 자원 ID·세대, 플래그 마스크, save 균형과 32단계 레이어다. [대조 테스트](Urivf/tests/vello-wire.test.mjs)는 빌드한 WASM을 Node에서 불러 TS encoder로 만든 프레임 5종과 레코드 변형 1,200여 개를 두 decoder에 넣는다. 받음 346·거절 871 모두 판정과 명령 목록이 같다. 효과 내부 값(셰이더 종류, stop 수 등)은 효과를 그리는 w5.3·w5.4에서 대조한다. |
| 자원 | [자원 전송 코드](Urivf/sdk/src/backends/browser/render-resources.ts)의 의존 순서·ID 배정을 `stageResources`로 분리해 worker 전송과 Vello가 함께 쓴다. Vello는 picture만 wire로 등록하고 등록 직후 항목을 확정하므로 중간 실패가 표면에 모르는 ID를 남기지 않는다. 새 세대는 새 ID로 등록되고 해제 통지 때 표면에서도 지운다. 등록 picture는 합계 96 MiB(worker 자원 예산과 같은 값)로 제한한다. SkPicture 선컴파일은 w5.1부터 지연 상태다. |
| 표면 | `retainedBackingSize`를 Ganesh 표면에서 분리해 Vello도 Windows retained backing을 쓴다. 프레임은 backing 안의 `left..right × 0..bottom`에 그리고 바깥은 투명하다. 장치 한도는 WebGPU `max_texture_dimension_2d`(adapter 값 요청, 이 기기 16384), WebGL2는 텍스처·renderbuffer·viewport 한도의 최솟값이다. 한도를 넘는 뷰는 `oversize`로 거절하고 lease는 호출자가 가진다. WebGPU는 8-bit unorm 형식과 premultiplied 합성이 없으면 열지 않는다. |
| 같은 명령, 같은 픽셀 | [GPU 스크립트](Urivf/tests/vello-surfaces.browser.mjs)에서 clear, 사각형, 클립, 반투명 채움, picture가 든 프레임이 두 표면에서 기대색과 맞고 WebGPU·WebGL2 픽셀 차이 최댓값이 0이다. 부분 backing에서 바깥 투명, 첫 clear의 반투명(α 128), y축 방향이 두 표면 모두 맞다. |
| 제출 수명 | 숨김·세대·크기·용량을 먼저 보고, 수락 때만 lease를 넘긴다. 미지원 명령·decode·크기 오류는 GPU 제출 전 오류로 던지고 표시를 멈춘다(`busy` 재시도 없음). `frame-fence`·panic만 `unknown`이다. [lease 테스트](Urivf/tests/vello-display.test.mjs) 9개가 이 분기와 중복 완료·종료 경합을 확인한다. |
| 유실·복구 | WebGPU는 device 유실을 스스로 감지해 진행 중 프레임을 `discarded`로 돌려주고 같은 canvas에 새 device를 연다. 60초에 3번을 넘으면 다시 열지 않고 원인을 알린다. CDP `Browser.crashGpuProcess`로 GPU 프로세스를 죽인 실행에서 2프레임 폐기, 2세대 표면, 복구 후 색 확인까지 통과했다. WebGL2는 `WEBGL_lose_context` 유실·복원 뒤 2세대 표면으로 이어졌다. 두 경로 모두 240프레임(크기 변경 포함) 동안 미회수 lease 0, 중복 반환 0, 종료 때 진행 중이던 2프레임도 반환됐다. 두 번 실행해 같은 결과다. |
| 실제 앱 | Testbed 3 Vello 두 프로필은 첫 2프레임을 그린 뒤 문단·경로가 든 프레임에서 `drawRRect (rounded corners, opcode 24) ... in picture 16 > 5; ... 162 such commands: paragraph (9), drawPath (21), clipPath (22), drawRRect (24), drawShadow (36)` 오류로 멈춘다. Ganesh direct·auto(worker-shared)·worker-transfer·worker-shared는 자원 업로드와 GPU 완료가 정상이다. |
| 테스트 | crate 단위 테스트 15개, 노드 테스트 102개 통과. |

다음 단계로 넘긴 것:

- `GPUDevice.destroy()`는 Vello가 매핑해 둔 staging 버퍼를 해제해 wgpu `StagingBelt` 안에서 panic(trap)을 낸다. 새로 만든 매핑 버퍼로는 미리 알 수 없었다. SDK는 device를 destroy하지 않고 GPU 프로세스 충돌에서는 나지 않았다. panic은 페이지의 Vello 모듈 전체를 멈추므로 w5.5 오류 항목에서 다시 본다.
- Testbed 3 일반 화면은 w5.3에서 문단·둥근 사각형·경로·그림자를 그려야 Vello로 열린다. `drawPaint`도 아직 변환하지 않는다.
- DPR 1.25와 1 배율, retained backing을 쓰는 실제 Windows WebView 실행은 확인하지 않았다(w5.5).

### w5.3 실제 위젯과 자원 연결

| 명령 또는 서비스 | 첫 인수 범위 | 별도 처리할 경우 |
| --- | --- | --- |
| 상태·기하 | clear, save/restore, affine 변환, rect/rrect/oval/line/path, fill·stroke, 교집합 클립, 기본 그라디언트 | 4×4 중 평면 affine으로 환원 가능한 경우를 구분한다. 원근 변환, 차집합, 복잡한 경로는 결과를 대조한 뒤 지원한다. |
| 합성 | drawPaint, srcOver, 그룹 opacity, 중첩 picture, 기본 그림자 | 그룹 투명도를 개별 요소에 나눠 곱하지 않는다. 마스크, 비격리 블렌드, 복합 필터는 지원 목록 밖이면 Vello 호출 전에 차단한다. |
| 이미지 | image, drawImageRect, drawImageNine, 원본 영역·샘플링·투명도, 애니메이션 프레임 교체 | 기존 목표 크기 디코딩과 캐시를 유지한다. 인코딩된 바이트와 premul RGBA를 구분하고 변경된 픽셀만 올린다. WebGL2·WebGPU 자원 소유권을 분리한다. |
| 텍스트 | 기존 문단 배치·폰트 fallback·줄바꿈·선택·hit test를 유지하고 문단별 픽셀을 캐시해 Vello로 합성한다. | 직접 glyph run 전송은 폰트 파일·face index·변형 정보와 glyph ID가 정확히 대응할 때만 후속 최적화로 검토한다. |
| 캡처·경로 질의 | 기존 경로 판정과 동기 캡처 계약을 보존한다. 지원되는 picture는 CanvasKit CPU 표면으로 replay한다. | GPU 전용 효과가 있는 캡처는 별도 지원 여부를 반환한다. WebGPU 실행 중 숨은 WebGL2 의존성이 생기지 않게 한다. |

- [x] `WebSkiaLibrary`에서 자원 서비스 인터페이스를 추출한다. 표시 표면과 분리한 상태에서 `registerFont`, layout, 이미지 디코더, picture 참조, 캡처, 자원 해제가 동작해야 한다. [기존 문단 그리기](Urivf/engine/skia-web/src/replay.ts)의 하이픈, 장식, 그림자, glyph가 문단 경계 밖으로 나오는 여백까지 CPU 표면에 담는다.
- [x] 문단 ID·세대, 글꼴 카탈로그 세대, 폭, 그리기 스타일과 실제 래스터 배율로 캐시를 구분한다. 스크롤 위치만 바뀌면 재사용한다. 메모리 예산을 넘으면 참조가 끝난 항목부터 회수한다. 고정된 CanvasKit 0.42.0의 [타입 선언](https://unpkg.com/canvaskit-wasm@0.42.0/types/index.d.ts)에는 `GlyphRun.typeface`가 현재 null이라는 주석이 있어 기본 폰트로 glyph를 추정하지 않는다.
- [x] 모든 `PaintCommand`와 중첩된 paint 효과에 대해 직접 지원, 보조 처리, 지원 불가를 분류한다. 누락된 분기는 타입 검사나 테스트에서 드러나게 한다. 지원 불가 시 명령, picture 경로, 효과 종류, 프로필을 알려 프레임 일부가 조용히 사라지는 일을 막는다.

**첫 인수 완료 조건**은 Testbed 3의 일반 위젯 화면과 텍스트 입력 화면이 양쪽에서 동작하고, 한글·혼합 문자·이모지의 줄바꿈과 커서·선택 영역이 기준과 일치하는 것이다. WebGL2 생성을 차단한 환경에서도 WebGPU로 해당 화면과 기본 캡처가 동작해야 한다. 정지한 문단이 매 프레임 다시 업로드되면 캐시를 고친 뒤 w5.4로 넘어간다.

**w5.3 결과** (2026-12-19, w5.1과 같은 기기·브라우저)

| 항목 | 결과 |
| --- | --- |
| 자원 서비스 | [`WebResourceService`](Urivf/engine/skia-web/src/library.ts)는 `WebSkiaLibrary`에서 폰트 등록, layout·hit·range, 이미지 디코더, picture 참조, 캡처, 자원 해제 통지, 이미지 픽셀, 문단 래스터를 골라 낸 타입이다. Vello display는 이 중 필요한 것만 받는다. Vello 프로필은 `useCpuRasterization`으로 캡처·플랫폼 뷰 래스터를 CanvasKit CPU 표면에서 처리하고 보조 WebGL2 context를 닫는다. Ganesh display가 붙은 라이브러리에는 쓸 수 없다. CPU 표면에서는 `MakeLazyImageFromTextureSource` 이미지가 아무것도 그리지 않고 `readPixels`도 null이므로, CPU 모드에서 WebP는 `MakeImage`로 만든다. [자원 서비스 테스트](Urivf/tests/web-resource-service.test.mjs)는 canvas 생성을 막은 Node에서 실제 CanvasKit으로 캡처 픽셀, premultiplied 이미지 픽셀, 문단 래스터의 여백·타일·위상, 폭이 무한인 문단을 확인한다. |
| 이미지 | 등록 때 premultiplied RGBA8을 한 번 올리고 세대가 바뀌거나 해제 통지가 오면 지운다. WebGPU는 `Rgba8Unorm` 텍스처, WebGL2는 `TEXTURE_2D`(RGBA8)이며 표면마다 따로 가진다. 합계 256 MiB, 한 변은 장치 한도까지다(`image-budget`, `image-size`). 원본 영역, 샘플링, 투명도, nine-patch를 그린다. |
| 문단 래스터 | Rust가 문단을 그릴 때 변환의 스펙트럼 노름을 1/64 단위로 반올림한 배율과, 축 정렬 변환이면 장치 원점의 ¼픽셀 위상을 정한다. 한 프레임에서 같은 문단의 첫 그리기가 배율·위상을 고정한다. 래스터가 없으면 GPU 제출 전에 `frame-rasters`로 필요 목록을 돌려주고, SDK가 CPU 표면에 그려 최대 2048픽셀 타일로 등록한 뒤 다시 제출한다(최대 3회). 래스터 범위는 줄과 placeholder 상자에 글꼴 크기 절반, 그림자 거리·blur, 외곽선, 장식, 하이픈 폭을 더한다. 캐시 키는 문단 자원 ID·세대, 배율, 위상이다. 문단 자원 ID는 layout마다 새로 정해지므로 글자, 폭, 스타일, 폰트 세대가 같아야 재사용된다. 예산은 128 MiB, 래스터 하나는 32 MiB이고, 초과 시 이번 프레임에 쓰지 않은 것부터 오래된 순으로 회수한다. 측정한 최대 보관량은 DPR 1에서 5.1 MiB, DPR 2에서 20.2 MiB(타이포그래피 화면)로 회수가 일어나지 않았다. 예산은 미리 잡는 메모리가 아니라 상한이다. 한 프레임이 그리는 래스터만으로 예산을 넘으면 회수 대신 프레임이 멈추므로, 4K 화면 전체 텍스트(약 33 MiB)의 4배 정도로 두었다. |
| 명령 분류 | [지원 표](Urivf/sdk/src/backends/browser/vello/support.ts)는 모든 `PaintCommand` 종류, 셰이더, 색 필터, 이미지 필터, 마스크 필터, 블렌드 모드를 직접·래스터·부분·거절로 나누는 mapped type이라 종류가 늘면 타입 검사가 실패한다. crate 테스트가 이 파일을 읽어 Rust 쪽 opcode 분류와 대조한다. 거절된 프레임은 명령, picture 경로, opcode, 효과 이름(`blend mode clear` 등)을 telemetry `unsupportedReasons`와 오류에 담는다. 이번 단계에서 경로·둥근 사각형·타원·선·drawPaint, 그라디언트, 모든 경로의 그림자(분석 가능한 도형은 직접, 나머지는 blur 레이어), normal 마스크 blur를 추가했다. 이미지 필터, 배경 필터, 런타임 셰이더, 파괴적 블렌드 모드(clear, src, srcIn, dstIn, srcOut, dstATop, modulate)는 거절한다. |
| Testbed 3 | 홈 화면 첫 프레임은 명령 205개를 그리고 미지원 0, 문단 래스터 82개다. 정지 상태에서는 다시 래스터하지 않는다. 400px 아래로 스크롤하면 새로 보이는 문단 14개, 되돌아오면 1개만 래스터한다. 모든 화면에서 WebGPU와 WebGL2 픽셀이 같다. Ganesh 대비 채널 차이 32 초과 픽셀은 홈 0.168%, 텍스트 필드(입력·선택 포함) 0.12~0.13%(차이 대부분이 커서 깜빡임 시점), 타이포그래피 최대 채널 차이 5, Material 대화상자 0.058%, 전체 화면 대화상자 0.006%다. DPR 2에서는 홈 0.071%, 타이포그래피 최대 7이다. 한글, 한중일 혼합, 이모지(두 렌더러 모두 글꼴이 없어 같은 빈 상자) 줄바꿈과 커서·선택 영역이 Ganesh와 같다. |
| WebGL2 차단 | `getContext('webgl2'/'webgl')`를 막은 페이지에서 Vello WebGPU는 WebGL context를 한 번도 요청하지 않고 위 화면을 그린다. 이미지 색 추출(캡처)도 Ganesh와 같은 색(#88521C, Ganesh #87521A)을 낸다. 같은 차단에서 Ganesh 프로필은 열리지 않아 차단이 동작함을 확인했다. |
| 대화상자 창 | 팝업 canvas는 다른 realm이다. 확인용 페이지에서 opener의 Vello WebGPU 모듈은 팝업 canvas를 열고 올바르게 그렸고, WebGL2는 `canvas-realm`으로 거절했다. 그래서 Vello WebGL2 뷰는 대화상자 창 서비스를 제공하지 않고 대화상자를 앱 안에서 연다. WebGPU와 Ganesh는 그대로다. 창마다 모듈을 따로 불러오는 방식은 쓰지 않았다. |
| 테스트 | crate 단위 테스트 34개, 노드 테스트 110개 통과. [GPU 스크립트](Urivf/tests/vello-surfaces.browser.mjs)에 이미지 4분면 색, 두 타일로 나눈 문단 래스터의 배율 2 샘플, 다시 제출할 때 재업로드 없음을 추가했고 두 표면이 같다. |

다음 단계로 넘긴 것:

- 배경 필터, 이미지 필터와 레이어 효과, 런타임 셰이더는 w5.4에서 그린다. 플랫폼 뷰를 Vello 프레임에 합성하는 것도 w5.4다.
- 문단을 통째로 ¼픽셀 위상에 맞추므로 Ganesh가 glyph마다 반올림하는 위치와 최대 ¼픽셀 차이가 남는다(일부 제목에서 RMS 10 안팎). 가로로 움직이는 문단은 위상마다 다시 래스터한다. glyph run 직접 전송은 `GlyphRun.typeface` 문제가 풀린 뒤 검토한다.
- 래스터 하나가 32 MiB를 넘는 문단(DPR 2, 폭 1000px이면 높이 약 2100px 초과)은 `raster-budget`으로 그리지 못한다. 보이는 부분만 래스터하는 일은 w5.4 항목으로 넘겼다.
- Testbed 3에는 이모지 글꼴이 없어 색 이모지 래스터는 확인하지 못했다.
- 대화상자 창의 WebGPU 경로는 표면 수준 확인용 페이지로만 확인했다. 실제 앱에서 `enableDialogWindows`를 켠 실행, Cupertino 화면, DPR 1.25 비교는 w5.5에서 한다.

### w5.4 배경 효과와 플랫폼 뷰

- [x] [Urivf.Wgsl](tools/Urivf.Wgsl/README.md)은 현재 WGSL을 WebGL2 GLSL ES 3.00과 바인딩 정보로 변환한다. [Testbed 3](sample/urivf-testbed-app-3/src/scene-effects.ts)의 `ImageFilter.webGL2Backdrop`에 전달된 결과만으로 WebGPU용 원본을 복원할 수 없다. 원본 WGSL, 진입점, WebGL2 결과와 두 레이아웃의 바인딩을 함께 지정하는 효과 자산 계약을 추가한다. 기존 WebGL2 API와 Ganesh 동작을 보존한다.
- [x] [효과 직렬화](Urivf/src/ui/paint-effects-wire.ts)에 프로그램 자원 ID와 가변 파라미터를 분리해 담는다. 소스 전체를 매 프레임 중복 전송하지 않는다. 포맷 변경 시 Web wire 버전, TS·Rust decoder, worker handshake와 빌드 호환성 검사를 같이 갱신한다. 기존 네이티브 wire와 구분한다.
- [x] 그리기 순서에 맞춰 **앞 장면을 중간 텍스처에 그림 → 지정 영역과 sampling radius 확보 → 별도 출력에 효과 적용 → 클립 안으로 합성 → 뒤 명령 재개** 순으로 처리한다. 같은 텍스처에 읽기·쓰기를 겹치지 않는다. WebGPU는 WGSL과 WGSL offset·stride를, WebGL2는 Vello의 RGBA8 texture target과 GLSL·std140을 사용한다. GL 상태 복구, 원점·DPR·시간·색 공간, 중첩 saveLayer를 확인한다. 매 프레임 CPU로 배경을 읽지 않는다.
- [x] [WebGL2 렌더 옵션](https://docs.rs/vello_gpu/latest/vello_gpu/struct.WebGlRenderOptions.html)은 그리기 전에 대상을 지운다. 뒤 명령을 새로 제출할 때는 이전 합성 결과를 첫 이미지로 넣고 다른 대상으로 그린다. 화면과 중간 텍스처의 `flip_y`를 따로 정하고, 효과가 연달아 두 번 나오는 장면으로 배경 소실과 상하 반전을 검사한다.
- [x] [Shallow Water](sample/urivf-shallow-water-app/src/shallow-water.ts)는 물·모래 조명·포인터 효과 외에 [모래와 부유물](sample/urivf-shallow-water-app/src/beach-paint.ts), [해저](sample/urivf-shallow-water-app/src/seabed.ts)의 SkSL도 사용한다. 먼저 Testbed 3 tint로 양쪽 효과 경로를 맞춘다. 그다음 샘플에 필요한 SkSL별 대응 셰이더를 작성하고 물·모래·포인터를 각각 비교한다. 범용 SkSL 변환기는 범위에서 제외한다. 대체 효과가 실행된 경우 원래 효과의 성공으로 세지 않는다.
- [x] [DOM 플랫폼 뷰](Urivf/sdk/src/backends/browser/platform-views.ts)의 background·foreground 구간마다 독립 표면을 두고, 모두 수락했을 때 같은 token으로 commit한다. 부분 제출 실패 후 같은 lease로 재제출하지 않는다. Windows 전경은 기존 패키지를 유지하고 `rasterPlatformView`의 동기 픽셀 요청을 지원 가능한 CPU replay 구간으로 제한한다. OS 컨트롤을 포함한 합성은 실제 Windows에서 별도로 인수한다.
- [x] 긴 문단은 보이는 부분만 래스터한다. 지금은 문단 전체를 한 래스터로 그리므로 래스터 하나의 상한 32 MiB를 넘는 문단(DPR 2, 폭 1000px이면 높이 약 2100px 초과)은 `raster-budget`으로 실패한다. 이미 2048픽셀 타일로 등록하므로 Rust가 클립과 화면에 걸친 타일 범위를 필요 목록에 담고, SDK가 그 타일만 CPU 표면에 그린다. 스크롤로 새 타일이 보이면 그 타일만 추가하고, 캐시 키와 회수 단위를 문단에서 타일로 바꾼다. 짧은 문단은 지금처럼 한 번에 그려 타일 수가 늘지 않게 한다. 문서 뷰어처럼 긴 문단이 든 화면을 Testbed 3에 추가해 두 프로필과 Ganesh를 대조한다.

**완료 조건**은 효과 앞뒤의 텍스트와 컨트롤이 남고, 직접 실행한 효과와 보조 처리가 진단에서 구분되며, 플랫폼 뷰의 가림 순서와 입력 위치가 맞는 것이다. WebGL2와 WebGPU 중 한쪽만 통과하면 해당 경로만 기록한다.

**w5.4 결과** (2026-12-20, w5.1과 같은 기기·브라우저)

| 항목 | 결과 |
| --- | --- |
| 효과 자산 | `urivf-wgsl compile`이 `effect.json`도 쓴다. 스키마 1, 프로필 `urivf-effect`, assetId, 진입점, 원본 WGSL, WebGL2 vertex·fragment·바인딩이 들어가며 매니페스트가 해시를 기록한다. `module` 명령은 같은 자산을 TS 모듈로 쓰고, 내장 효과(경계 blur, gaussian blur, 색 행렬)가 이것을 쓴다. `ImageFilter.webGL2Backdrop`은 기존 세 파일과 효과 자산을 모두 받는다. `RuntimeShader`와 `ImageFilter.shader`는 WGSL 대응을 선택 인수로 받는다. Ganesh는 지금처럼 WebGL2 결과와 SkSL을 실행한다. 생성한 fragment에 `layout(std140) uniform;`을 넣어 블록 배치를 명시했다. |
| 효과 wire | Web wire 버전 2. 효과에는 프로그램 ID와 매개변수(바이트 또는 float 목록)만 담는다. 프로그램은 표면마다 `registerProgram`으로 한 번 등록한다(로더 ABI 4). 내장 프로그램은 1~3, 앱 프로그램은 16부터다. TS encoder·decoder, Rust decoder, [계약 검사](Urivf/sdk/tooling/contracts/src/web-runtime.mjs)를 같이 갱신했고, [대조 테스트](Urivf/tests/vello-wire.test.mjs)가 두 decoder의 판정을 비교한다. worker 경로는 프로그램 참조 없이 효과를 인라인으로 보낸다. 네이티브 wire는 바꾸지 않았다. |
| 효과 패스 | [planner](Urivf/engine/vello-web/rust/plan.rs)가 배경 필터, 효과가 든 레이어, 셰이더 paint 위치에서 프레임을 나눈다. 그 결과 Vello 장면 패스와 캡처·효과 패스 목록이 나온다. 텍스처는 가상 ID로 계획하고, [실행기](Urivf/engine/vello-web/rust/passes.rs)가 크기별 풀에서 마지막 사용이 끝난 텍스처를 재사용하므로 같은 텍스처에 읽기와 쓰기가 겹치지 않는다. 캡처는 클립 영역을 sampling radius만큼 넓혀 아래에서 위 방향의 입력 텍스처로 복사한다. WebGL2는 `blitFramebuffer`로 뒤집고, WebGPU는 자체 복사 파이프라인을 쓴다. 효과 출력도 아래에서 위 방향이며, Vello는 뒤집은 brush 변환으로 읽는다. 배경 합성은 클립 안에서 DestOut 뒤 Plus를 그려 Ganesh의 Src·`mix(입력, 효과, 투명도)`와 같은 결과를 낸다. WebGPU는 WGSL과 WGSL offset을, WebGL2는 GLSL과 std140 배치를 쓴다. 배경을 CPU로 읽지 않는다. 일반 blur 레이어는 Vello filter 레이어로 직접 그린다. |
| WebGL2 대상 | 다음 장면 패스는 이전 합성 결과를 첫 이미지로 그린 뒤 다른 대상에 그린다. 화면 출력과 중간 텍스처의 `flip_y`를 따로 정한다. [GPU 스크립트](Urivf/tests/vello-surfaces.browser.mjs)의 배경 프레임은 효과 3개(내장 2, 앱 1)를 연달아 겹치고, 레이어 프레임에는 필터 레이어와 격리 레이어가 하나씩 있다. 두 프레임 모두 WebGPU와 WebGL2에서 샘플 색이 기대와 같고 GPU 오류가 없다. |
| Testbed 3 | tint를 WGSL 대응(`tint-counterpart`)으로 맞추고, 기존 GLSL 파일과 `tint.webgl2.ts`를 지웠다. 장면 효과 화면은 Ganesh 대비 최대 채널 차이 12(32 초과 0)이고 WebGPU와 WebGL2가 같다. 플랫폼 뷰 화면의 첫 장면(DOM 편집기 위 배경 blur)은 telemetry에 배경 1, 내장 2, 패스 3이 기록되고 실패와 미지원은 0이다. 채널 차이 32 초과 픽셀은 Ganesh 대비 WebGPU 0.027%, WebGL2 0.028%, 두 경로 사이 0.002%(글자 가장자리)다. |
| Shallow Water | 물·모래 조명·포인터 셰이더 정의에 `webgpu-fragment`를 추가하고 다시 컴파일했다. 모래·부표·해저 SkSL은 WGSL 대응(`sand`, `float`, `seabed`)을 직접 옮겨 작성했다. Vello는 셰이더 paint를 입력 없는 생성 패스로 그린 뒤 그 결과로 도형을 채운다. 세 프로필 모두 오류 없이 그린다. 물을 끈 화면에서 채널 차이 32 초과 픽셀은 Ganesh–WebGPU 0.171%, Ganesh–WebGL2 0.290%, WebGPU–WebGL2 0.238%다. 차이는 시간에 따라 회전하는 부표 둘레에 모이고, 확대하면 음영이 같다. 부표 드래그와 포인터 물결도 세 프로필에서 동작한다. |
| 진단 | `submit` 결과와 telemetry에서 배경, 필터 레이어, 격리 레이어, 셰이더 paint, 앱 프로그램, WGSL 대응(`counterparts`), 내장 프로그램, Vello 자체 blur, 패스 수를 프레임마다 따로 센다. 대응 셰이더로 그린 효과는 `counterparts`로 세어 원래 효과의 성공과 구분한다. [지원 표](Urivf/sdk/src/backends/browser/vello/support.ts)에서 런타임 셰이더, runtimeFilter, blur, compose, 색 행렬, variableBlur, 배경 필터를 부분 지원으로 바꿨다. WGSL 없는 SkSL은 `runtime shader without a GPU program`으로 거절한다. |
| 플랫폼 뷰 | background·foreground 구간마다 Vello 표면을 따로 연다. 모든 표면이 `stage`로 프레임을 만들어 검사한 뒤에만 `present`한다. `stage` 실패(`CompositionError`)는 어느 표면도 프레임을 받지 않았다는 뜻이다. 이때 렌더러는 플랫폼 뷰를 실패시키고, 나누지 않은 프레임을 같은 lease로 다시 제출한다. `present` 도중의 일부 실패는 프레임이 이미 수락된 뒤이므로 다시 제출하지 않고, commit 대신 플랫폼 뷰를 실패시킨다. CPU replay 중인 `rasterPlatformView`는 WebGL2 배경 효과를 만나면 대체 그림을 그리지 않고 오류를 낸다. Testbed 3 플랫폼 뷰에서 (150,320)과 (240,330)을 클릭하면 세 프로필 모두 "Host clicks: 2, Foreground taps: 0"이다. |
| 긴 문단 | 장면 빌더가 클립 경계를 추적해 문단 좌표에서 보이는 영역을 구한다. 래스터 필요 목록에는 이 영역과 없는 타일 칸이 들어간다. SDK는 그 칸만 CPU 표면에 그리며, 한 번에 그리는 양은 32 MiB까지다. 타일 하나에 들어가는 문단은 지금처럼 통째로 그린다. 같은 문단·배율·위상·격자의 타일은 기존 래스터에 합쳐진다. 회수는 타일 단위이고, 프레임에 보이는 타일은 남긴다. 타일을 그리기 배율 대신 래스터 배율로 배치하도록 기존 버그도 고쳤다. Testbed 3에 [Document 화면](sample/urivf-testbed-app-3/src/document-viewer.ts)을 추가했다. 420px 열에 최대 4,000자 문단이 있고, DPR 2에서 약 4,600행이다. 한 `Text`의 글자 수는 4,096자로 제한된다. DPR 2에서 스크롤 0·2500·6000px 모두 Ganesh 대비 최대 채널 차이 6이고 WebGPU와 WebGL2가 같다. 스크롤할 때마다 884×2048 타일 하나(7.2 MB)씩 추가되며 오류와 실패가 없다. |
| 테스트 | crate 단위 테스트 54개, 노드 테스트 112개가 통과했다. GPU 스크립트에 배경·레이어·셰이더 paint 프레임과 4칸 격자 문단 래스터를 추가했고, 두 표면이 같다(최대 차이 0). Shallow Water `package-lock.json`에 잘못 들어간 문자 하나를 지웠다. |

다음 단계로 넘긴 것:

- worker 경로는 효과를 인라인으로 보낸다. Vello는 direct 경로에서만 실행되기 때문이다. worker에서 Vello를 쓰게 되면 프로그램 등록을 handshake에 넣는다.
- 반투명 blur 배경 아래 자식의 투명도가 다르다. Ganesh는 경계 없는 blur를 Skia 배경 레이어로 그리므로 자식도 레이어 투명도를 받는다. Vello는 경계 유무와 관계없이 장면 효과처럼 blur만 투명도로 섞고 자식은 불투명하게 그린다. Ganesh의 경계 있는 blur도 Vello와 같은 방식이다. [비교 앱](sample/urivf-backdrop-opacity-app/README.ko.md)에서 투명도 50%일 때 흰 카드가 Ganesh (150,210,196), Vello (255,255,255)이고, 25%에서는 Ganesh (97,188,167)이다. 나머지 세 패널은 32 초과 차이가 없다. 공개 위젯 가운데 배경 레이어에 투명도를 넣는 것은 행렬 필터를 쓰는 `RawMagnifier`뿐이라, 당시 앱에서는 이 차이가 드러나지 않았다. w5.5에서 Vello를 Skia 방식에 맞춘다.
- 회전한 변환의 셰이더 paint, 색 필터를 건 런타임 셰이더, compose 안의 경계 blur, 형태학·행렬 이미지 필터는 거절한다.
- OS 컨트롤을 포함한 Windows 전경 합성은 실제 Windows에서 따로 인수한다. 이번에는 웹 DOM 플랫폼 뷰만 확인했다.
- 부표처럼 시간에 따라 움직이는 장면의 대조는 정지 시점을 맞추지 못해 픽셀 차이가 남는다. 시간 고정 대조는 w5.5에서 한다.

### w5.5 비교와 인수

구현 단계별로 해당 범위만 확인한다. 먼저 코드와 자원 흐름에서 원인을 좁힌 뒤 필요한 검증을 실행한다. 아래 명령은 저장소 루트의 기존 빌드 진입점이며 Vello 프로필을 사용할 수 있는 시점은 w5.1 완료 이후다.

```powershell
npm run build:sdk
npm run build "--" --app sample/urivf-testbed-app-3 --target web
npm run build "--" --app sample/urivf-testbed-app-3 --target windows
npm run build "--" --app sample/urivf-shallow-water-app --target web
```

| 확인 대상 | 인수 기준 |
| --- | --- |
| 기본 경로 | 설정 없는 앱의 배포 목록·시작 요청에 Vello가 없다. 기존 Ganesh direct와 worker 선택·복구가 유지된다. |
| 두 Vello 프로필 | 같은 앱 빌드에서 실제 adapter 또는 GL context, 제출·완료 수, 보조 처리 수를 확인한다. WebGPU 차단 시 WebGL2 명시 실행, WebGL2 차단 시 WebGPU 명시 실행을 각각 확인한다. 소프트웨어 GPU 결과는 따로 표시한다. |
| 화면과 입력 | Testbed 3와 [Cupertino 2](sample/urivf-cupertino-app-2/)에서 위젯, 스크롤, 텍스트, 이미지, dialog, 크기 변경을 비교한다. DPR 1·1.25·2에서 레이아웃과 hit test를 대조하고 윤곽 안티앨리어싱 차이와 픽셀 누락을 구분한다. |
| 오류와 복원 | 잘못된 wire, 누락 자원, 거절·취소, GPU 유실, 백그라운드 복귀, 종료 중 재열기를 확인한다. 복구 불가 시 원인을 노출하고 재시도 루프를 남기지 않는다. |
| 효과와 합성 | Testbed 3 장면 효과, Shallow Water 입력 반응, DOM 및 Windows 전경을 별도 판정한다. [Backdrop opacity](sample/urivf-backdrop-opacity-app/README.ko.md)의 네 패널이 투명도 25·50·75·100%에서 Ganesh와 일치한다. 단순 셰이더 컴파일 성공으로 앱 호환을 선언하지 않는다. |
| 성능 | 같은 기기·창 크기·배율·release·direct 조건에서 세 프로필을 각 3회 비교한다. 초기 전송량과 첫 GPU 완료, 스크롤·리사이즈의 프레임 간격 p50/p95, TS 인코딩·Rust 장면 변환·제출 시간, 업로드 바이트, 캐시 적중률, 두 WASM의 메모리와 GPU 할당 추정치를 구분한다. GPU 완료 대기 시간을 화면 표시 시간으로 보고하지 않는다. |

- [x] 반투명 배경 필터의 자식 투명도를 Skia 방식에 맞춘다. 대상은 Ganesh가 Skia 배경 레이어(`saveLayer`의 backdrop)로 그리는 필터, 곧 경계 없는 blur와 색 행렬, 둘의 compose다. 수정 전 Vello는 이 필터도 장면 효과처럼 `(1−α)·B + α·F`를 만든 뒤 자식을 불투명하게 그린다(`B` 원래 내용, `F` 필터 결과, `α` paint 투명도). Skia의 결과는 `α·(자식 over F) + (1−α)·B`다. [원리와 측정값](sample/urivf-backdrop-opacity-app/README.ko.md)
  - [장면 빌더](Urivf/engine/vello-web/rust/scene.rs)의 `save_backdrop`에서 `α < 1`이고 대상 필터이면 혼합 대신 레이어를 연다. 클립 안에 투명도 `α`인 레이어를 열고, 그 안에 `F` 텍스처를 그대로 그린 뒤 자식을 그리고, `restore`에서 닫는다. [planner](Urivf/engine/vello-web/rust/plan.rs)의 `Backdrop`에 혼합과 레이어를 구분하는 값을 둔다.
  - 자식 안에 또 다른 배경 필터가 없으면 Vello 레이어를 쓴다. 있으면 `span_reads_backdrop`으로 미리 찾아 격리 레이어를 쓴다. Vello 레이어가 열린 동안에는 프레임을 자를 수 없기 때문이다. 격리 레이어는 `F`로 채운 대상에 자식을 그리고 `α`로 합성하며, 안쪽 배경 필터는 그 대상의 내용을 읽는다.
  - `α = 1`인 경우와 장면 효과(경계 있는 blur, variableBlur, WGSL 효과)는 지금 경로를 유지한다. Ganesh도 장면 효과에서는 자식에 투명도를 주지 않는다. 배경 paint의 blend 모드가 srcOver가 아닌 경우는 Ganesh와 대조한 뒤 레이어 합성에 넘길지 정한다.
  - crate 테스트로 명령 순서(레이어 열기 → `F` → 자식 → 닫기)와 중첩 배경의 격리 레이어 선택을 확인한다. [GPU 스크립트](Urivf/tests/vello-surfaces.browser.mjs)에 반투명 배경과 불투명 자식 프레임을 넣어 자식 자리 색이 `α·자식 + (1−α)·B`인지 두 표면에서 확인한다. 비교 앱의 "Translucent blur, child" 패널이 25·50·75%에서 Ganesh와 채널 차이 32 이내이고, 나머지 세 패널 결과가 바뀌지 않아야 한다.
  - 고친 뒤 [지원 표](Urivf/sdk/src/backends/browser/vello/support.ts) 주석, [vello-web README](Urivf/engine/vello-web/README.ko.md), 비교 앱 README의 패널 표와 "Vello를 Skia 방식에 맞추려면" 절을 갱신한다.
- [x] Web 브라우저 → Windows WebView2 → Android WebView 순서로 확인한다. 빌드, 에뮬레이터, 실기기, 미확인을 분리해 프로필별 결과를 적는다. Apple·Linux는 직접 검사한 환경만 지원 표에 넣는다.
- [x] [저장소 지침](.github/copilot-instructions.md)에 따라 테스트별 제한 시간은 20분, 일반 반복은 30회 이내로 둔다. 임시 프로필과 결과는 `finally`에서 지운다. [루트 README](README.ko.md)와 [엔진](Urivf/engine/README.md)·[CLI 문서](Urivf/sdk/tooling/cli/README.ko.md)에 설정, 지원 표, 제한, 기본값 복귀 방법을 갱신한다.

**w5.5 결과** (2026-12-20 KST, Windows 11, AMD Radeon 780M)

#### 구현과 판정

- [장면 빌더](Urivf/engine/vello-web/rust/scene.rs)가 경계 없는 blur, 색 행렬 및 둘의 compose에서 반투명 그룹을 선택한다. [planner](Urivf/engine/vello-web/rust/plan.rs)는 이전 내용을 먼저 캡처하고 레이어를 연 뒤 필터 결과를 100%로 그린다. 자식까지 그린 뒤 restore에서 한 번 합성한다. 자식이나 picture가 배경을 읽으면 별도 표면을 쓴다. 불투명 배경 필터와 경계 있는 장면 효과의 혼합 순서는 그대로다.
- RGB (44, 165, 137)에 흰 자식을 50%로 합성한 CanvasKit CPU 기준값은 premultiplied RGBA로 srcOver (150, 210, 196, 255), plus (172, 255, 255, 255), dst (44, 165, 137, 255), src (128, 128, 128, 128)다. 지원하는 블렌드를 복원 시 적용하고 반투명 그룹의 파괴적 src는 거절한다. GPU 픽셀 비교는 기본 srcOver 범위다.
- [비교 앱](sample/urivf-backdrop-opacity-app/README.ko.md)의 경계 있는 blur는 불투명 설정에서 탭 하나가 경계 좌우로 흔들렸다. [WGSL](Urivf/assets/shaders/bounded_blur.wgsl)은 출력 픽셀 중심을 복원하고 [SkSL](Urivf/assets/shaders/bounded_blur.sksl)은 영역 판정에만 0.0001 단위의 오차를 허용한다. 양쪽 모두 좌·상 포함, 우·하 제외다. 이는 기존 Ganesh의 경계 픽셀에도 영향을 주는 수정이다.
- Windows에서 세 프로필 모두 처음에는 `Unsupported native foreground: Packet`으로 OS 컨트롤 대신 대체 위젯을 표시했다. [전경 인코더](Urivf/src/ui/platform-view-scene.ts)가 Web wire v2를 쓰는데 [Skia 전경](packages/skia-foreground/urivf/src/lib.rs)은 v1을 검사했다. 수신기와 Cargo 메타데이터를 v2로 맞추고 버전 불일치 검사를 추가했다. 별도 native frame wire와 네이티브 전경의 도형 범위는 유지했다.

| Backdrop alpha | 세 번째 카드 RGB, 세 프로필 공통 | Ganesh 대비 최대 채널 차이, 패널 1 / 2 / 3 / 4 |
| --- | --- | --- |
| 25% | 97, 188, 167 | 18 / 1 / 5 / 32 |
| 50% | 150, 210, 196 | 18 / 2 / 9 / 30 |
| 75% | 202, 232, 225 | 18 / 3 / 14 / 26 |
| 100% | 255, 255, 255 | 18 / 3 / 18 / 25 |

두 Vello 프로필 각각 4패널 × 4설정에서 채널 차이 32 초과 픽셀은 0개다. 기준 창은 960×800, DPR 1이다.

#### 플랫폼별 실행

| 대상 | Ganesh WebGL2 | Vello WebGPU | Vello WebGL2 |
| --- | --- | --- | --- |
| Chromium 156.0.8078.4, Windows, release | direct, auto→worker-shared, worker-transfer. Worker 생성 차단 시 worker-script 기록 후 direct | AMD RDNA 3, fallback 아님. WebGL context 요청 차단 시 요청 0회로 표시 | ANGLE Radeon 780M D3D11. navigator.gpu를 제거해도 auto→direct |
| Chromium 소프트웨어 GPU | 미확인 | 미확인 | ANGLE SwiftShader 명시 시 스크롤 후 11/11 완료. 별도 --disable-gpu 실행은 webgl2-context로 실패 |
| Windows x64 release EXE·NSIS 빌드, WebView2 159.0.4402.72, EXE 실행 | Win32 화면 초기 4/4 | Bgra8Unorm, 초기 3/3 | WebGL 2.0, 초기 4/4 |
| Android 13 Pixel 5 x86_64 에뮬레이터, WebView 109.0.5414.123, Debug APK 빌드·설치 | 4/4, 스와이프와 홈 복귀 뒤 8/8 | navigator.gpu 없음, webgpu-unavailable로 중단. 자동 대체 없음 | WebGL 2.0, 4/4, 스와이프와 홈 복귀 뒤 8/8 |
| Android 물리 기기 | 연결 없음 | 미확인 | 미확인 |

- WebView2는 동일 EXE의 `?win32PlatformView=1&profile=…`에서 Win32 편집기와 두 번째 컨트롤을 열고 배경 효과 75% 및 전경 버튼을 확인했다. 세 경우 모두 대체 위젯과 Packet 오류가 사라지고 편집기 위 버튼을 클릭했을 때 Urivf clicks만 1로 올랐다. 실제 EDIT·BUTTON·UrivfSkiaForeground 자식 창의 표시 상태와 네이티브 버튼의 BM_CLICK이 별도로 Native button clicks를 1로 올리는 것도 확인했다. OS 전경은 Skia/DirectComposition이다. Windows 200% 배율에서 OS 합성 후 두 컨트롤 위의 전경을 샘플링했다. 두 곳 모두 중앙 흰색(#FFFFFF)과 양옆 보라색(#4E3C7E)이 세 프로필에서 일치했다.
- Android는 읽기 전용 AVD에서 확인했다. SwiftShader 설정에서는 짧은 대기 안에 GL 프레임을 확인하지 못했고 재시도 시 CDP 응답이 지연됐다. 표의 GL 결과는 host GPU 설정과 540×960, 200dpi에서 얻었다. 실기기·Release 결과로 해석하지 않는다.
- Chromium에서는 WebGL 차단 WebGPU 및 WebGPU 차단 WebGL2 페이지를 freeze → active 후 전면으로 복귀시켜 Typography 입력 뒤 각각 10/10, 13/13 완료했다. [표면 검사](Urivf/tests/vello-surfaces.browser.mjs)에서 실제 GPU 유실과 재생성, 중첩 배경·불투명 자식 색과 격리 레이어 수, 종료 시 lease 회수를 확인했다. [단위 검사](Urivf/tests/vello-display.test.mjs)는 거절, 누락·과다 재시도, 복구 중 종료와 반복 유실 차단을 다룬다.
- 설정이 없는 Cupertino 2는 build.json에 Ganesh만 있고 runtime/vello 및 Vello 시작 요청이 없다. 비교할 때만 세 프로필을 지정하고 package.json을 원복했다. 기본 Ganesh나 지원 등급은 바꾸지 않았다. Apple·Linux는 이번에 검사하지 않았다.

#### Web 화면과 입력

채널 차이 32 초과 픽셀 비율을 Ganesh와 비교했다. 정지 화면에서는 레이아웃과 실제 입력 결과를 함께 대조했다. 글자 위상·윤곽, 진행 표시기 및 커서처럼 시간에 따라 달라지는 영역이 있어 비율만으로 누락 여부를 판정하지 않았다.

| 앱 | DPR 1 | DPR 1.25 | DPR 2 | 확인한 동작 |
| --- | --- | --- | --- | --- |
| Testbed 3 | ≤0.179% | ≤0.236% | ≤0.069% | 홈, 스크롤, 대화상자, 로컬 사진, 한글·영문·이모지 입력과 전체 선택, Typography, 740×660 리사이즈. 비교 화면의 접근성 이름과 중심 좌표가 일치 |
| Cupertino 2 | ≤0.049% | ≤0.486% | ≤0.027% | 탭 카운터, Alert 닫기, Profile 한글·영문 입력, Fonts 스크롤, 730×660 리사이즈 |

- DPR 2 텍스트 선택 직후 고정 시간으로 찍은 비교에서 접근성 위치가 1~2px 달랐다. Testbed 3의 위치 갱신 간격(100ms)을 고려해 입력과 선택 후 130ms 간격으로 두 번 연속 좌표가 같아진 뒤 비교하도록 했다. 좌표 허용 오차 없이 세 배율과 세 프로필 9개 조합에서 통과했다.
- Testbed 3 웹에서 `?dialogWindows`를 붙여 DPR 1의 Ganesh와 WebGPU에서 실제 새 창과 Dismiss를 확인했다. WebGL2는 같은 옵션에서 앱 안에 표시했다. 별도 창과 앱 내부 창을 픽셀 비교에 섞지 않았다. DPR 1.25·2는 세 프로필 모두 앱 내부 대화상자다.
- Testbed 3 장면 효과의 최대 채널 차이는 12다. DOM 플랫폼 뷰에서 실제 Host button 두 번과 앞쪽 효과 한 번을 눌러 세 프로필 모두 Host clicks 2, Foreground taps 1을 확인했다. 스피너가 있는 화면은 시간 고정 없이 비교했다.
- Shallow Water는 프레임 시각을 고정한 초기 수면에서 32 초과 차이가 WebGPU 32픽셀(0.0042%), WebGL2 27픽셀(0.0035%)이다. 별도의 실시간 실행에서는 세 프로필 모두 부표를 왼쪽 위로 90px 끌면 위치가 바뀌고 조개 수가 0에서 1로 올랐다. 움직이는 파동 전체의 동일성까지 판정하지 않았다.

#### 성능

동일 Testbed 3 release 빌드, 960×800, DPR 1, direct, Chromium headless에서 순서를 순환하며 프로필당 새 컨텍스트 3회로 측정했다. GPU 사용 플래그는 `--enable-gpu --ignore-gpu-blocklist --enable-unsafe-webgpu`이며 일반 브라우저의 기본 허용 여부는 별도다. 아래 값은 실행별 통계의 중앙값이다. 첫 GPU 완료는 렌더러 telemetry 시작부터 최초 GPU retirement까지다. 스크롤과 리사이즈는 수락 수가 바뀐 rAF 시각의 간격이며 화면 표시 지연이 아니다. 80px 휠 12회, 폭 960→896→960을 8px씩 16회 변경했다. 입력 간 휴지 시간도 포함한다.

| 프로필 | 초기 전송 B | 첫 GPU 완료 3회 ms | 수락=완료 3회 | 스크롤 p50/p95 ms | 리사이즈 p50/p95 ms |
| --- | ---: | --- | --- | --- | --- |
| Ganesh | 18,728,984 | 90.05 / 78.21 / 83.16 | 142 / 134 / 145 | 6.08 / 24.24 | 6.13 / 60.64 |
| Vello WebGPU | 19,735,933 | 453.74 / 469.83 / 423.61 | 115 / 116 / 124 | 6.20 / 24.13 | 6.19 / 66.49 |
| Vello WebGL2 | 19,735,933 | 427.26 / 89.70 / 82.40 | 145 / 142 / 134 | 6.07 / 18.32 | 6.09 / 60.71 |

| 프로필 | 메인 제출 전체 p95 ms | TS encode / WASM stage / present p95 ms | 자원 / 문단 업로드 B | 문단 재사용률 | CanvasKit / Vello WASM MiB | GPU 추정 최소 MiB |
| --- | ---: | --- | --- | ---: | --- | ---: |
| Ganesh | 1.67 | 해당 없음 | 내부 미계측 | 미계측 | 128 / 미로드 | 2.93 |
| Vello WebGPU | 5.19 | 0.18 / 2.89 / 0.96 | 864,920 / 4,505,608 | 95.04% | 128 / 2.56 | 5.04 |
| Vello WebGL2 | 4.89 | 0.19 / 2.75 / 0.51 | 925,592 / 4,505,608 | 95.99% | 128 / 2.75 | 5.04 |

- 전송량은 새 컨텍스트의 navigation 및 resource transferSize 합이다. Vello가 1,006,949 B 더 받았다. WebGL2의 첫 실행 편차가 커서 3회로 속도 우위를 결론 내리지 않는다.
- encode는 화면 wire, stage는 Rust 변환·검사와 JS 경계 비용을 포함한 재시도 합계이며 CPU 문단 래스터 시간은 제외한다. present는 GPU 제출 호출의 CPU 시간이다. 자원은 picture wire 및 이미지의 등록 바이트다. 문단 재사용률은 1−래스터 생성 수/프레임별 고유 문단 요청 합이다. 두 경로 모두 304회 생성했고 요청 중앙값은 각각 6,126회, 7,585회다.
- WASM은 종료 직전 linear memory의 크기다. GPU 추정은 RGBA8 표시 버퍼 1장(3,072,000 B)에 SDK가 확인한 이미지·문단 텍스처(Vello 2,214,992 B)를 더했다. 내부 풀, 드라이버와 여러 표시 버퍼는 제외하며 총 VRAM이나 물리 메모리 측정값이 아니다. Ganesh 내부 업로드·캐시 통계와 전체 GPU 할당량은 미확인이다.

#### 재현과 남은 범위

Rust Vello 56개, Skia 전경 4개, Node 113개 테스트가 통과했다. 변경한 스크립트의 포맷과 git diff --check를 확인했다. Oxlint는 vello-display.ts의 기존 no-useless-spread 경고 두 곳을 보고했다. [브라우저 비교 스크립트](Urivf/tests/vello-apps.browser.mjs)는 빌드된 샘플을 loopback에서 열어 비교한다. 실행마다 20분 제한을 두고 브라우저·서버를 finally에서 닫으며 스크린샷과 통계는 파일로 남기지 않는다. 위의 Web 빌드 명령과 함께 아래 명령을 쓴다.

```powershell
npm run build "--" --app sample/urivf-backdrop-opacity-app --target web
node Urivf/tests/vello-apps.browser.mjs panels
node Urivf/tests/vello-apps.browser.mjs paths
node Urivf/tests/vello-apps.browser.mjs testbed
node Urivf/tests/vello-apps.browser.mjs effects
node Urivf/tests/vello-apps.browser.mjs benchmark
node Urivf/tests/vello-surfaces.browser.mjs
node packages/skia-foreground/eng/build-native-foreground.mjs test
npm run build "--" --app sample/urivf-testbed-app-3 --target android --architecture x64 --mode debug
```

Cupertino 비교는 `sample/urivf-cupertino-app-2/package.json`의 `urivf.renderProfiles`에 Testbed 3와 같은 세 값을 임시로 지정하고 Web 빌드 후 `node Urivf/tests/vello-apps.browser.mjs cupertino`를 실행한다. 비교 뒤에는 설정을 제거하고 Web을 다시 빌드한다.

- [ ] Android 실기기의 GPU별 지원, Android WebGPU 실행. 이번 에뮬레이터는 해당 API를 제공하지 않는다.
- [ ] 회전한 셰이더 paint, WGSL 대응 없는 SkSL, 형태학 필터와 파괴적 블렌드 등 [지원 표](Urivf/sdk/src/backends/browser/vello/support.ts)의 거절 항목은 미지원이다. Vello worker, 자동 프로필 전환, CanvasKit 제거 및 기본값 변경은 별도 범위다.

**이번 작업의 종료선**은 두 선택형 direct 백엔드와 위 인수 결과다. 미지원 효과나 플랫폼은 명시하고 해당 항목을 미완료로 남긴다. Vello worker, CanvasKit 완전 제거, 자동 프로필 전환, 기본값 변경은 별도 결정으로 둔다. 특히 WebGL2 공개 생성자는 HTML canvas를 받으므로 OffscreenCanvas 경로를 확인하기 전에는 worker 지원을 약속하지 않는다.
