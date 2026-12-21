# work7. Parley + vello_gpu + wgpu로 WebGPU와 WebGL2 지원하기

2026-12-20 KST · UrivfLab · **기획 수정 · 구현 전** · 검토 기준 [fadb88d](https://github.com/Dynaruid/UrivfLab/tree/fadb88dab6780b2124485760630ccc306e763f16)

## 목표

**Vello만 사용하는 앱은 CanvasKit/Ganesh 없이 설치·빌드·실행할 수 있게 한다.** 기존 [프로필 설정](Urivf/sdk/src/runtime/render-profiles.ts)을 유지한다. `urivf.renderProfiles`를 생략하면 `ganesh-webgl2`를 쓰고, 목록을 지정하면 첫 항목을 기본값으로 쓴다.

- **CanvasKit/Ganesh**는 기존 WebGL2 렌더링과 문단·이미지·캡처 서비스를 계속 사용한다.
- **Vello**는 두 프로필 모두 wgpu를 통해 그린다. Parley가 문단을 배치하고 `vello_gpu::Renderer`가 글리프와 도형을 그린다. Urivf는 Vello가 직접 처리하지 못하는 효과를 공통 WGSL 패스로 보완한다.

| Vello 프로필 | wgpu 인스턴스 생성 시 선택 | 기대하는 어댑터 | 브라우저 API |
| --- | --- | --- | --- |
| `vello-webgpu` | `wgpu::Backends::BROWSER_WEBGPU` | `Backend::BrowserWebGpu` | WebGPU |
| `vello-webgl2` | `wgpu::Backends::GL` | `Backend::Gl` | WebGL2 |

두 Vello 프로필은 **같은 Wasm 모듈과 렌더링 코드**를 사용한다. 표면을 열 때 [백엔드를 명시](https://docs.rs/wgpu/30.0.2/wgpu/struct.Backends.html)하고 장치 한도, 표면 설정과 복구 절차를 구분한다. 각 표면은 자신이 선택한 백엔드의 자원을 소유한다. 서로 다른 GPU 장치 사이에 텍스처나 파이프라인을 공유하지 않는다.

| 구성 요소 | 책임 |
| --- | --- |
| [Parley](https://docs.rs/parley/latest/parley/) | 폰트 선택, 텍스트 셰이핑, 양방향 배치, 줄바꿈과 정렬을 수행한다. 그리기와 편집이 같은 레이아웃을 참조한다. |
| [vello_gpu](Urivf/engine/vello-web/) | `Scene::glyph_run`으로 글리프를 그리고 도형, 경로, 이미지, 클립과 레이어를 합성한다. |
| [wgpu](Urivf/engine/vello-web/rust/passes.rs) | Vello 장면과 Urivf의 필터·마스크·합성 패스를 같은 큐에 제출한다. 선택한 백엔드가 브라우저 API로 실행한다. |

텍스트 레이아웃과 장면 준비는 CPU에서 수행한다. **`vello_cpu`는 의존성에 추가하지 않는다.** Vello에서 문단 이미지를 업로드하던 경로와 `vello_gpu`의 전용 `WebGlRenderer`를 제거한다. `ganesh-webgl2`와 `vello-webgl2`는 같은 브라우저 API를 쓰므로 렌더러를 고를 때는 프로필 ID를 사용한다.

같은 한글 입력 카드로 두 프로필을 검증한다. 글자를 선택했을 때 커서와 선택 영역이 화면의 글자 위치에 맞아야 한다. 반투명 이미지 옆 아이콘에만 `dilate`를 적용한 후 카드를 캡처해 다시 그린다. CanvasKit 요청과 문단 픽셀 업로드는 모두 0건이어야 한다.

[work5](work5.md)에서 Vello가 빌려 쓰던 CanvasKit 자원 서비스를 Vello 전용 구현으로 교체하고 [work6](work6.md)의 화면·입력 검사를 유지한다. Vello의 기존 WebGL2 전용 구현에서 측정한 수치는 [부록](#부록)에 남겨 이관 전후를 비교한다.

**구현은 렌더러 경계를 나누는 작업부터 시작한다.** 지금은 텍스트, 이미지, 캡처와 Ganesh 화면이 `WebSkiaLibrary` 한 객체에 있고 SDK 공통 코드가 이 클래스를 직접 받는다. 이 상태에서 Parley나 이미지 코덱을 붙이면 공통 코드에 렌더러별 분기가 늘어나고, CanvasKit 없이 시작하는지는 마지막 단계에서야 확인할 수 있다. [w7.1](#w71-렌더러-경계-분리)에서 동작을 유지한 채 경계를 먼저 나누고, 이후 단계는 그 경계 뒤의 구현을 하나씩 교체한다.

## Vello가 현재 Skia에 의존하는 지점

[렌더러의 Cargo.toml](Urivf/engine/vello-web/Cargo.toml)과 [잠금 파일](Urivf/engine/vello-web/Cargo.lock)에는 `vello_gpu` 0.5.0과 wgpu 30.0.2가 있고 Skia는 없다. **Urivf가 Vello를 시작하고 자원을 공급하는 과정**을 바꿔야 한다.

| 경로 | 현재 동작 | 변경할 내용 | 단계 |
| --- | --- | --- | --- |
| [프로필 정의](Urivf/sdk/src/runtime/providers.ts) · [선택](Urivf/sdk/src/backends/browser/render-selection.ts) | 두 Vello 프로필이 CanvasKit 파일과 `nativeAbi.skia`를 물려받고, 선택 시 양쪽 파일 목록을 합친다. | 선택한 프로필의 파일과 ABI만 검사한다. | w7.1 |
| [Vite 진입점](Urivf/sdk/tooling/vite/src/client.mjs) · [앱 시작](Urivf/sdk/src/frontend/dom/application.ts) | URL의 프로필을 읽기 전에 CanvasKit manifest를 요청한다. 사전 로드에서 CanvasKit을 열고 앱 시작 시 `WebSkiaLibrary`를 만든다. | 프로필을 먼저 결정하고 해당 렌더러 백엔드만 연다. | w7.1 |
| [브라우저 서비스](Urivf/sdk/src/backends/browser/services.ts) · [표시](Urivf/sdk/src/backends/browser/vello/display.ts) | [WebResourceService](Urivf/engine/skia-web/src/library.ts)는 `Pick<WebSkiaLibrary, …>`다. `useCpuRasterization()`은 CanvasKit CPU 표면을 쓴다. 화면 크기 계산도 Skia 패키지에서 가져온다. | SDK에 공통 계약을 두고 Ganesh와 Vello가 각각 구현한다. | 계약 w7.1, 구현 w7.3·w7.4 |
| [문단 등록](Urivf/engine/vello-web/src/loader.ts) · [장면 생성](Urivf/engine/vello-web/rust/scene.rs) | 문단 타일이 없으면 SDK가 CanvasKit으로 문단을 그려 등록하고 다시 제출한다. | Parley 레이아웃을 자원으로 등록하고 Vello가 글리프를 직접 그린다. | w7.4 |
| [SDK 의존성](Urivf/sdk/package.json) · [공급](Urivf/eng/prepare-sample.mjs) · [배포](Urivf/sdk/tooling/vite/src/release.mjs) | SDK가 `canvaskit-wasm`을 직접 요구한다. 공급 도구와 배포 검사도 CanvasKit을 전제한다. | 설치부터 배포 검사까지 앱이 선언한 프로필 집합으로 결정한다. | w7.6 |
| [네이티브 뷰](Urivf/platform/views/Cargo.toml) · [전경 패키지 선택](Urivf/sdk/tooling/contracts/src/feature-packages.mjs) | Tauri의 OS 컨트롤 위 전경은 별도로 `urivf-skia-foreground`를 쓴다. | WebView 안의 렌더러와 네이티브 전경을 나눠 검증한다. | w7.3, w7.6 |

## 먼저 나눌 렌더러 경계

위 표의 지점은 대부분 한 구조에서 나온다. [`WebSkiaLibrary`](Urivf/engine/skia-web/src/library.ts)는 `Renderer`, `TextLayoutService`, `PathQueryService`를 한 클래스로 구현한다. 폰트 등록, 이미지 디코딩, picture, 캡처, 전경 raster와 Ganesh 표면도 이 클래스가 소유한다. SDK 공통 코드는 이 클래스를 직접 받는다.

| 위치 | 현재 결합 |
| --- | --- |
| [앱 시작](Urivf/sdk/src/frontend/dom/application.ts) | 프로필을 선택한 뒤에도 항상 CanvasKit을 열고 `WebSkiaLibrary`를 만든다. `prepareWebGraphics`와 `WebApplicationOptions`는 CanvasKit manifest를 필수로 받는다. 텍스트 진단과 대체 폰트 요청도 `library`의 멤버를 직접 읽는다. |
| [BrowserRenderer](Urivf/sdk/src/backends/browser/renderer.ts) | 생성자가 `WebSkiaLibrary`를 받아 `VelloDisplay`나 `GaneshDisplay`에 넘긴다. Ganesh 워커의 예약, probe, 공유 메모리 검사와 재시작이 같은 클래스에 있다. Vello 뷰도 워커 모듈과 CanvasKit 로더를 정적으로 가져온다. |
| [createWebServices](Urivf/sdk/src/backends/browser/services.ts) | 텍스트, 경로 질의, 이미지, picture, 캡처, asset 디코딩과 [스타일시트 폰트](Urivf/sdk/src/backends/browser/stylesheet-fonts.ts)를 모두 `library`의 메서드에 연결한다. |
| 렌더러와 무관한 값 | `webBackingSize`, `retainedBackingSize`, `WebSurfaceMetrics`는 [Skia 패키지](Urivf/engine/skia-web/src/surface.ts)에 있다. `sha256`은 [CanvasKit 로더](Urivf/sdk/src/backends/browser/ganesh/canvaskit-loader.ts)에, 실패 단계와 예산 상수는 [워커 프로토콜](Urivf/sdk/src/backends/browser/ganesh/render-protocol.ts)에 있다. `VelloDisplay`는 화면 크기를 계산하려고 `@urivf/skia-web/library`를 가져온다. |
| [Rust 표면](Urivf/engine/vello-web/rust/web.rs) | 표면마다 picture, 이미지와 문단 타일을 소유한다. Parley 레이아웃과 경로 질의는 표면이 없거나 교체돼도 유지돼야 하고, 본 표면과 전경 표면이 같은 레이아웃을 참조한다. |

### 목표 구조

뷰마다 **렌더러 백엔드**를 하나 연다. 백엔드는 아래 계약을 구현하고 SDK 공통 코드는 계약만 참조한다. core에 이미 있는 계약(`TextLayoutService`, `ImageBackend`, `FramePictureBackend`, `RasterizationBackend`, `PathQueryService`)은 그대로 쓴다.

| 계약 | 지금 `WebSkiaLibrary`에서 가져오는 멤버 | Vello 구현 |
| --- | --- | --- |
| 표시 | `useDisplayCanvas`, `submit`, `pollCompletedFrames`, `lose`, `restore`, 전경 캔버스 보관·해제. 이미 [`DirectDisplay`](Urivf/sdk/src/backends/browser/direct-display.ts)로 분리돼 있다. | `VelloDisplay`. w7.2에서 wgpu 실행기로 바꾼다. |
| 텍스트·폰트 | `layout`, `hit`, `range`, `boxes`, 글리프·단어·줄 질의, `registerFont`, `registerFallbackFont`, `fontFamily`, `onMissingGlyphs`, 텍스트 통계 | w7.4 |
| 이미지 | asset `decode`, `createRgbaFrame`, `instantiateBrowserImageCodec`, `imagePixels` | w7.3 |
| picture·캡처 | `framePictureBackend`, `rasterize`, `retirePictures`, `rasterPlatformView` | w7.3 |
| 경로 질의 | `contains` | w7.3 |
| 수명 | `bind`, `updateMetrics`, `setVisible`, `capabilities`, `dispose` | w7.1 |

`resourceSource`, `setResourceRetirementListener`, `setDeferredFramePictures`, `paragraphRaster`, `useCpuRasterization`은 표시와 자원 사이에서만 쓴다. 공통 계약에 넣지 않고 각 백엔드 내부에 둔다. Ganesh 백엔드는 `WebSkiaLibrary`를 그대로 감싸 계약에 연결한다. 이 클래스를 역할별로 쪼개는 작업은 이번 범위에 넣지 않는다.

### 이관 중 차용 규칙

Vello 백엔드는 아직 구현하지 않은 서비스를 CanvasKit에서 빌린다. 차용 코드는 한 모듈에 모으고 빌드가 CanvasKit을 공급할 때만 동적으로 불러온다. CanvasKit이 없는 빌드에서 미구현 서비스를 호출하면 서비스 이름과 함께 즉시 실패한다. [통계](Urivf/sdk/src/backends/browser/render-telemetry.ts)에 차용 중인 서비스 목록을 남긴다.

| 단계가 끝났을 때 | 차용 중인 서비스 |
| --- | --- |
| w7.1, w7.2 | 텍스트·폰트, 이미지, picture·캡처, 경로 질의 |
| w7.3 | 텍스트·폰트 |
| w7.4 | 없음. w7.6에서 차용 모듈을 삭제한다. |

**캡처와 이미지를 텍스트보다 먼저 옮긴다.** CanvasKit의 `rasterize`와 `rasterPlatformView`는 CanvasKit이 만든 문단으로 프레임을 다시 그린다. 텍스트를 Parley로 먼저 옮기면 문단이 있는 picture의 `toImage`, [스냅샷](Urivf/src/framework/widgets/snapshot-widget.ts), [RepaintBoundary](Urivf/src/framework/rendering/repaint-boundary.ts) 캡처와 네이티브 전경이 그 문단을 그리지 못한다. w7.3에서는 문단을 아직 CanvasKit 타일로 그리므로 Vello의 오프스크린 대상이 화면과 같은 타일을 쓴다.

## 글리프와 효과가 한 프레임에 들어가는 과정

1. 문단이 바뀌면 Parley가 레이아웃을 만든다. SDK는 크기와 줄 정보, 문단 자원 ID와 세대를 받는다. 실제 글리프 목록은 Rust 쪽에 둔다.
2. 기존 [`PARAGRAPH` 명령](Urivf/engine/vello-web/rust/wire.rs)이 문단과 그릴 위치를 가리킨다. `stage`에서 해당 레이아웃의 보이는 줄을 찾아 활성 Vello 장면에 그린다. 텍스트만 있는 프레임에는 Urivf의 추가 효과 패스가 필요 없다.
3. 효과가 있는 명령을 만나면 [planner](Urivf/engine/vello-web/rust/plan.rs)가 입력 영역과 그리기 순서를 정한다. 기존 `Scene`, `Capture`, `Effect`와 [실행기](Urivf/engine/vello-web/rust/passes.rs)의 `GpuFrame`을 확장한다. blur, variable blur, 색 행렬과 WGSL 프로그램은 이미 이 경로를 쓴다.

예를 들어 아이콘에만 `dilate(radiusX: 2, radiusY: 1)`를 적용하면 다음 순서로 그린다.

1. planner가 아이콘의 레이어 경계에 필터 반경만큼 여유를 둔다. Vello가 투명한 중간 텍스처에 아이콘을 그린다. 배경을 읽는 필터일 때만 이미 그린 배경에서 해당 영역을 가져온다.
2. wgpu가 가로, 세로 순으로 이웃 픽셀의 채널별 최댓값을 구한다. 입력과 출력 텍스처를 분리한다. `erode`는 최솟값을 쓴다.
3. 결과를 외부 텍스처로 연결해 원래 위치에 합성한다. 클립과 레이어 불투명도를 한 번만 적용하고 다음 명령을 이어 그린다. 주변 문단과 배경은 필터에 들어가지 않는다.

두 프로필 모두 Vello와 추가 패스가 같은 표면의 `Device`, `Queue`, 텍스처 풀을 공유한다. 일반 프레임에서 CPU로 픽셀을 읽어 다시 올리지 않는다. Vello가 내부 버퍼를 재사용하므로 앞선 장면을 큐에 제출한 뒤 다음 장면을 기록하는 [현재 순서](Urivf/engine/vello-web/rust/passes.rs)를 지킨다. 패스별 마지막 읽기와 프레임 완료 시점을 구분해 풀 반환과 자원 해제를 관리한다.

## 프로필별 배포와 실행

빌드에는 앱이 선언한 프로필에 필요한 런타임을 포함한다. 앱 개발자는 Ganesh와 Vello를 함께 선언할 수 있다. 이 경우에도 뷰마다 기존 프로필 선택 규칙을 적용하므로 별도의 혼합 모드는 두지 않는다. 아래 표는 렌더러별 단독 배포 예시다.

| 앱의 `urivf.renderProfiles` | 배포물 | 해당 뷰가 시작할 때 |
| --- | --- | --- |
| `["vello-webgpu"]` | 공통 Vello Wasm | wgpu에서 WebGPU만 연다. 보조 WebGL2 표면도 만들지 않는다. |
| `["vello-webgl2"]` | 공통 Vello Wasm | wgpu에서 WebGL2만 연다. WebGPU 지원 여부와 무관하게 같은 경로를 쓴다. |
| `["vello-webgpu", "vello-webgl2"]` 또는 역순 | 공통 Vello Wasm 한 벌 | 기본 프로필 또는 명시한 프로필의 GPU API만 연다. |
| 생략 또는 `["ganesh-webgl2"]` | 기존 CanvasKit/Ganesh 배포물 | 기존 `direct`, `auto`, `worker-transfer`, `worker-shared` 동작을 유지한다. |

URL의 `?profile`과 SDK의 `profile` 옵션은 [빌드에 포함된 프로필](Urivf/sdk/src/backends/browser/render-selection.ts)만 선택할 수 있다. 예를 들어 `["vello-webgpu", "vello-webgl2"]`로 빌드하면 기본값은 WebGPU이고 `?profile=vello-webgl2`로 열면 WebGL2를 쓴다.

Vello의 `renderMode=auto`는 계속 direct로 결정한다. GPU API는 선택한 프로필로 고정한다. 장치 부재, 런타임 손상, 지원하지 않는 명령은 해당 프로필과 실패 원인을 보고한다. 다른 GPU API나 Ganesh로 자동 전환하지 않고 잘못된 프레임은 표시하지 않는다. 독립성 검사의 대상은 앱과 SDK가 설치·링크·호출하는 의존성이다. 브라우저 내부 구현은 검사 대상에서 제외한다.

## 구현 순서

w7.1은 TypeScript의 경계만 바꾸고 화면과 Wasm을 그대로 둔다. w7.2부터 Rust 실행기와 Vello ABI가 바뀐다. w7.3과 w7.4는 w7.1의 계약 뒤에서 구현을 교체하므로 SDK 공통 코드를 다시 고치지 않는다. w7.5는 w7.2만 끝나면 w7.3·w7.4와 병행할 수 있다.

### w7.1 렌더러 경계 분리

**화면과 동작을 바꾸지 않는다.** Rust, Wasm과 Vello ABI 4를 그대로 두고 세 프로필 모두 기존 테스트와 [work6](work6.md)의 검사를 통과해야 한다. Vello는 [차용 모듈](#이관-중-차용-규칙)을 거쳐 지금과 같은 CanvasKit 서비스를 쓴다.

#### 공통 계약과 값

- [x] SDK의 `backends/browser/`에 [렌더러 백엔드 계약](Urivf/sdk/src/backends/browser/render-backend.ts)을 추가한다. [목표 구조](#목표-구조)의 여섯 부분으로 구성한다. core에 없는 폰트 등록, asset 디코딩, 전경 raster와 진단만 SDK에서 새로 정의한다. `WebResourceService`와 `VelloResourceSource`의 `Pick` 타입을 삭제한다. **`fontFamily`는 SDK 공통 코드가 쓰지 않아 계약에 넣지 않았다.**
- [x] `WebSurfaceMetrics`, `webBackingSize`, `retainedBackingSize`, `WebDisplayComposition`과 공통 표면 옵션(`maxRasterScale`, `retainedBackingPixelLimit`)을 `@urivf/core`로 옮긴다. 엔진 패키지는 SDK를 가져올 수 없으므로 SDK와 두 엔진이 함께 의존하는 core에 둔다. `@urivf/skia-web`은 기존 이름으로 재수출한다. core의 새 공개 모듈은 [`hosting/web-surface`](Urivf/src/hosting/web-surface.ts)다.
- [x] `sha256`, `RenderFailureStage`, `WebRenderMode`, `WebRenderPath`와 뷰 백킹 예산을 CanvasKit 로더와 워커 프로토콜에서 SDK 공통 모듈로 옮긴다. [`stageResources`](Urivf/sdk/src/backends/browser/render-resources.ts)는 두 렌더러가 함께 쓰므로 공통에 두고 `WebSkiaResourceSource` 대신 SDK의 자원 원본 타입을 받는다. Vello의 picture 예산은 워커 상수 `workerResourceBytes`와 분리한다. 공통 모듈은 [render-common.ts](Urivf/sdk/src/backends/browser/render-common.ts)와 [digest.ts](Urivf/sdk/src/backends/browser/digest.ts)이고, Vello의 예산은 값(96 MiB)을 그대로 둔 채 `VelloDisplay`의 상수가 됐다.

#### 백엔드 모듈

- [x] **Ganesh** — `backends/browser/ganesh/`에 [CanvasKit 로더](Urivf/sdk/src/backends/browser/ganesh/canvaskit.ts), `GaneshDisplay`, [렌더 워커](Urivf/sdk/src/backends/browser/ganesh/renderer-worker.ts)와 워커용 자원 전송을 모은다. [BrowserRenderer](Urivf/sdk/src/backends/browser/renderer.ts)의 워커 예약, probe, 공유 메모리 검사와 실패 후 재시작을 Ganesh 백엔드가 제공하는 선택적 경로로 옮긴다. `BrowserRenderer`에는 뷰 수명, 제출 전 검사, 플랫폼 뷰 합성과 통계를 남긴다. 워커 경로가 없는 백엔드는 direct로만 연다. `direct`, `auto`, `worker-transfer`, `worker-shared`의 선택과 실패 보고는 그대로여야 한다. 선택적 경로는 [worker-route.ts](Urivf/sdk/src/backends/browser/ganesh/worker-route.ts)의 `GaneshWorkerRoute`다.
- [x] **Vello** — `backends/browser/vello/`에 [VelloDisplay](Urivf/sdk/src/backends/browser/vello/display.ts), [지원 표](Urivf/sdk/src/backends/browser/vello/support.ts)와 차용 모듈을 둔다. `VelloDisplay`는 picture 프레임, 이미지 픽셀과 문단 타일을 종류별 공급자로 받는다. 이후 단계는 공급자만 교체한다. `useCpuRasterization()` 호출은 차용 모듈 안으로 옮긴다. 차용 모듈은 [borrowed.ts](Urivf/sdk/src/backends/browser/vello/borrowed.ts)이고, CanvasKit이 없는 빌드의 picture 프레임은 [pictures.ts](Urivf/sdk/src/backends/browser/vello/pictures.ts)가 보관한다.
- [x] [createWebServices](Urivf/sdk/src/backends/browser/services.ts), [스타일시트 폰트](Urivf/sdk/src/backends/browser/stylesheet-fonts.ts), [앱 시작](Urivf/sdk/src/frontend/dom/application.ts)의 대체 폰트 요청과 `readWebApplicationDiagnostics`가 `library` 대신 계약을 받는다. 공통 코드에서 `render.vello`로 갈리는 분기는 백엔드의 속성으로 옮긴다. picture 지연 컴파일 여부와 대화창 지원 여부가 여기에 해당한다.

#### 선택과 시작 순서

- [x] [selectWebRender](Urivf/sdk/src/backends/browser/render-selection.ts)가 선택한 프로필의 파일과 ABI만 검사한다. `WebRenderSupply.canvasKitManifest`는 선택 사항으로 바꾼다. [providers.ts](Urivf/sdk/src/runtime/providers.ts)에서 Vello의 필수 파일을 Vello manifest 기준으로 만든다. Vello에는 Skia ABI를 요구하지 않고 Vello의 loader ABI와 공통 wire ABI를 각각 검사한다. [생성기](Urivf/eng/generate-providers.mjs)의 스키마와 검증기를 함께 바꾸고 [web.json](Urivf/sdk/providers/web.json)과 [schema.json](Urivf/sdk/providers/schema.json)을 재생성한다. Ganesh의 ABI 검사는 유지한다. **선택 단계에 manifest ABI 검사를 새로 넣지는 않았다.** 이전에도 없었고, 각 로더가 manifest ABI를 계속 검사한다. 넣으면 같은 고장의 실패 보고가 바뀐다.
- [x] [`defineRenderProfiles`](Urivf/sdk/src/runtime/render-profiles.ts)의 기존 목록 검증을 유지한다. URL·SDK 옵션이 빌드에 없는 프로필을 요청하면 어떤 manifest도 읽기 전에 거절한다. `prepareWebGraphics`, `openApplication`, [대화창](Urivf/sdk/src/frontend/dom/dialog-windows.ts)이 같은 선택 결과를 쓴다.
- [x] [앱 시작](Urivf/sdk/src/frontend/dom/application.ts)은 선택 결과에 따라 해당 백엔드 모듈만 `import()`하고, 백엔드를 연 뒤 `BrowserRenderer`와 서비스를 만든다. `prepareWebGraphics`도 선택한 백엔드의 런타임만 미리 연다. `WebApplicationOptions`의 `canvasKitRoot`와 `canvasKitManifest`는 CanvasKit을 공급하는 빌드에서만 받는다. CanvasKit manifest는 Vello manifest처럼 필요한 백엔드가 읽는다. [Vite 진입점](Urivf/sdk/tooling/vite/src/client.mjs)은 프로필을 정하기 전에 `native-manifest.json`을 요청하지 않는다. 두 백엔드를 이름으로 아는 곳은 [render-backends.ts](Urivf/sdk/src/backends/browser/render-backends.ts)의 동적 import 하나뿐이다.

#### 검증

- [x] **import 경계** — 빌드한 SDK에서 앱 시작 모듈부터 정적 import를 따라가는 테스트를 추가한다. `@urivf/skia-web`, `canvaskit-wasm`, `@urivf/vello-web`과 두 백엔드 폴더에 닿으면 실패한다. Vello 폴더에서는 차용 모듈의 동적 import를 거쳐야만 Skia 패키지에 닿는다. [render-import-boundary.test.mjs](Urivf/tests/render-import-boundary.test.mjs)가 이 검사를 한다.
- [x] **계약** — 같은 사례를 Ganesh 백엔드와 차용 중인 Vello 백엔드에 실행한다. [기존 CanvasKit 자원 테스트](Urivf/tests/web-resource-service.test.mjs)와 [표시·해제 테스트](Urivf/tests/vello-display.test.mjs)는 옮긴 경로에서 그대로 통과해야 한다. [프로필 테스트](Urivf/tests/render-profiles.test.mjs)에서 Vello가 두 런타임의 파일을 모두 요구하던 사례는 Vello 파일만으로 선택되는 것으로 바꾼다. 공통 사례는 [render-backend-contract.test.mjs](Urivf/tests/render-backend-contract.test.mjs)에 있다.
- [x] **CanvasKit 없는 시작** — CanvasKit을 공급하지 않는 구성에서 각 Vello 프로필로 폰트와 문단이 없는 도형 뷰를 연다. CanvasKit 요청을 차단한 채 리사이즈와 두 번째 뷰 열기를 확인하고 시도 횟수가 0건인지 센다. 텍스트나 이미지를 요청하면 서비스 이름과 함께 실패해야 한다. [render-backends.browser.mjs](Urivf/tests/render-backends.browser.mjs)가 빌드한 SDK를 `openApplication`으로 직접 연다.
- [x] **회귀** — Ganesh 단독 구성에서 네 `renderMode`가 동작하고 Vello 런타임 요청이 0건이어야 한다. 기존 샘플의 Vello 프로필은 차용 서비스 네 개를 보고하고 [샘플 비교](Urivf/tests/vello-apps.browser.mjs) 결과가 w7.1 전과 같아야 한다. 워커 모듈은 Vite 빌드에서만 열리므로 네 `renderMode`는 Testbed 3을 `["ganesh-webgl2"]`만으로 빌드해 `paths ganesh`로 확인했다.

#### w7.1 결과

Rust와 Wasm은 그대로다. [scene.rs](Urivf/engine/vello-web/rust/scene.rs)에서는 지원 표를 읽는 테스트 코드의 경로 세 줄만 바꿨다. 다시 빌드한 런타임은 ABI 4이고 `vello-web.wasm`(`f982c1fb…67a0cd`)과 `vello-web.mjs`(`b87277d1…44144b`)의 해시가 변경 전과 같다.

| 검사 | 변경 전 | 변경 후 |
| --- | --- | --- |
| `node --test "Urivf/tests/*.test.mjs"` | 115개 통과 | 137개 통과. 기존 115개에 프로필 선택 3개, import 경계 6개, 계약 13개를 더했다. |
| `node --test "Urivf/sdk/tests/*.test.mjs"` | 11개 통과 | 11개 통과 |
| Vello crate `cargo test` | 63개 통과 | 63개 통과 |
| [GPU 표면](Urivf/tests/vello-surfaces.browser.mjs) | `maxDifference` 0 | `maxDifference` 0 |
| 샘플 비교 `panels`, `testbed`, `magnifier` | 통과 | 통과. 출력한 픽셀 차이가 모두 같다. |
| 샘플 비교 `cupertino`, `effects` | 통과 | 통과. 아래 값만 다르다. |
| 샘플 비교 `paths` | Ganesh `direct`, `auto` → `worker-shared`, `worker-transfer`, 워커를 막은 `worker-shared` → `direct`와 `worker-script` 실패 보고. Vello는 두 프로필 모두 `direct`. | 같다. Vello 뷰는 차용 서비스 네 개를 보고하고, 각 렌더러의 뷰는 상대 렌더러의 백엔드 청크를 받지 않는다. |
| 샘플 비교 `frames home` | 메인 스레드 중앙값 3.42 / 5.65 / 4.14 ms | 3.07 / 5.51 / 3.50 ms. 순서는 Ganesh, WebGPU, WebGL2다. |

`cupertino`의 홈·대화창 차이와 `effects`의 누적 카운터, DOM 비교 픽셀 수, 물결 샘플의 링 위치는 실행마다 달라진다. 변경 후 빌드로 두 번 더 돌렸을 때 두 실행 사이의 폭이 변경 전후의 폭과 같았다. 예를 들어 DPR 1의 Cupertino 홈은 같은 빌드에서 0.0484와 0.0427이 모두 나왔다. 블러 품질별 차이, 스크롤, 리사이즈, 장면과 물 비교처럼 고정된 값은 변경 전과 일치했다.

새로 추가한 검사의 결과다.

- **CanvasKit 없는 시작** — `vello-webgpu`와 `vello-webgl2` 모두 도형 뷰를 열고 리사이즈한 뒤 두 번째 뷰를 열었다. CanvasKit 요청은 0건이다. 통계는 서비스 네 개를 모두 사용 불가로 보고하고, 문단 배치, 이미지 생성과 경로 질의는 `WebBackendServiceError`로 서비스 이름을 알리며 실패한다.
- **Ganesh 단독** — Ganesh만 선언한 Testbed 3 빌드에는 Vello 런타임 파일이 없다. 네 `renderMode`의 경로와 실패 보고가 세 프로필 빌드와 같고 Vello 요청은 0건이다. 빌드한 SDK에 CanvasKit만 공급해 직접 연 구성에서도 `direct`로 그리며 Vello 요청이 0건이고, `vello-webgpu`를 요청하면 어떤 요청도 보내기 전에 거절한다.
- Ganesh 단독 빌드에도 Vello 백엔드와 로더의 JS 청크는 요청되지 않는 파일로 들어간다. 프로필별로 번들을 나누는 일은 w7.6에 남긴다.

### w7.2 두 Vello 프로필을 하나의 wgpu 실행기로 통합

이 단계부터 Rust와 로더를 바꾼다. SDK에서는 Vello 백엔드 폴더만 고친다.

현재 [Cargo.toml](Urivf/engine/vello-web/Cargo.toml)은 `vello_gpu`에서 `wgpu`와 `webgl`을 함께 켠다. wgpu의 브라우저 백엔드는 `webgpu`만 활성화돼 있다. [web.rs](Urivf/engine/vello-web/rust/web.rs)와 [passes.rs](Urivf/engine/vello-web/rust/passes.rs)에는 장면 실행기, 텍스처, 효과 프로그램과 완료 처리 코드가 두 벌 있다. [Vello의 wgpu WebGL2 예제](https://github.com/linebender/vello/blob/628e75b681b5b5710432fe6b474c252807ec7c19/vello_gpu/examples/wgpu_webgl/src/lib.rs#L54-L110)를 출발점으로 삼는다.

#### 빌드와 백엔드 선택

| crate | 목표 Cargo 기능 (`default-features = false`) |
| --- | --- |
| [`vello_gpu` 0.5.0](https://github.com/linebender/vello/blob/628e75b681b5b5710432fe6b474c252807ec7c19/vello_gpu/Cargo.toml#L51-L82) | `std`, `wgpu`, `text`, `full_image_support`, `gradient_sweep`, `blurred_rounded_rect` |
| [`wgpu` 30](https://github.com/gfx-rs/wgpu/blob/v30.0.2/wgpu/Cargo.toml) | `std`, `webgpu`, `webgl`, `wgsl` |

- [x] **`webgl`을 켜는 위치를 `vello_gpu`에서 wgpu로 옮긴다.** Wasm 대상의 Cargo 기능 트리에서 `wgpu/webgl`과 `wgpu/webgpu`가 활성화되고 `vello_gpu/webgl`이 전이 의존성으로도 켜지지 않는지 확인한다. wgpu에는 표의 기능에 `naga-ir`을 더했다. GL 장치에 유니폼 블록 크기를 맞춘 모듈을 넘기는 데 쓴다. [이유](#w72-결과)
- [x] [loader.ts](Urivf/engine/vello-web/src/loader.ts)에서 두 프로필 모두 비동기로 표면을 연다. Rust에서는 선택한 백엔드로 `Instance`와 캔버스 `Surface`를 만든 뒤 `compatible_surface`를 지정해 어댑터를 요청한다. 실제 `adapter.get_info().backend`를 프로필과 대조하고 불일치하면 시작을 중단한다. 진단 정보에는 요청한 프로필과 실제 백엔드를 따로 남긴다. 불일치는 `backend-mismatch` 단계로 실패한다. 표면의 `api`가 요청값, `backend`와 `description`(`wgpu Gl …`, `wgpu BrowserWebGpu …`)이 실제 값이고, 통계에서는 `profile`·`gpuBackend`와 `gpu`로 나뉜다.
- [x] WebGPU는 보안 컨텍스트와 `navigator.gpu`를 확인한다. WebGL2는 WebGPU가 없는 브라우저에서도 열려야 한다. GL 장치 요청은 [`Limits::downlevel_webgl2_defaults()`](https://github.com/gfx-rs/wgpu/blob/v30.0.2/wgpu-types/src/limits.rs#L644-L668)에서 시작하고 텍스처 크기와 버퍼 한도를 어댑터가 지원하는 범위에서 조정한다. `maxDimension`에는 drawing buffer 한도(`MAX_RENDERBUFFER_SIZE`, `MAX_VIEWPORT_DIMS`)도 적용한다.

#### 첫 검증은 캔버스의 투명 합성

[현재 WebGPU 초기화](https://github.com/Dynaruid/UrivfLab/blob/810680836ba708ce6cc4c8f81f47359500d8e142/Urivf/engine/vello-web/rust/web.rs#L390-L404)는 `PreMultiplied`를 요구한다. [wgpu-hal 30.0.2의 GL 구현](https://github.com/gfx-rs/wgpu/blob/v30.0.2/wgpu-hal/src/gles/adapter.rs#L1368-L1379)은 표면 모드로 `Opaque`만 보고한다. 기존 검사를 그대로 공통화하면 GL 표면을 열 수 없다.

- [x] 첫 검증에서는 두 경로 모두 알파를 보존하는 RGBA 중간 텍스처에 그린다. 불투명 화면은 마지막 패스에서 배경까지 합성해 표시할 수 있다. 투명 표면은 브라우저가 합성한 결과까지 검사한다. 우리 쪽에 프레임 크기 텍스처를 하나 더 두지는 않았다. wgpu의 GL 표면이 이미 RGBA8 텍스처에 그린 뒤 alpha째 drawing buffer로 옮기기 때문이다. 대신 wgpu보다 먼저 `alpha`와 `premultipliedAlpha`를 켠 context를 만들어 둔다. [근거와 결과](#w72-결과)
- [x] 체크무늬 DOM 위에 투명 영역, 50% 반투명 도형, 불투명 도형을 그리고 리사이즈 후 남는 여백과 플랫폼 뷰 전경을 확인한다. 오프스크린 픽셀과 최종 스크린샷을 각각 비교한다. 투명 합성을 보장할 수 없으면 해당 기능을 미완료로 표시하고 이를 지원하는 wgpu 버전이나 표면 설정을 검토한다. 불투명 처리로 문제를 숨기거나 기존 전용 렌더러로 우회하지 않는다.

#### 렌더링과 완료 처리

- [x] 기존 `GpuFrame`과 `GpuPasses`를 공통화한다. 두 경로 모두 `vello_gpu::Renderer`, `Resources`, `TextureBindings`와 wgpu 명령 인코더를 사용한다. 장면, 이미지 업로드, 효과, 캡처, 화면 제출을 이 실행기로 옮긴다.
- [x] 마지막 제출 뒤 `Queue::on_submitted_work_done`으로 프레임 완료를 추적한다. GL에서는 새 프레임이 없을 때도 [비차단 폴링](https://github.com/gfx-rs/wgpu/blob/v30.0.2/wgpu/src/api/queue.rs#L305-L324)으로 콜백을 진행시킨다. 분할 표면이 모두 끝난 뒤에만 프레임 참조를 반납한다. 장치·컨텍스트 손실 시 이전 세대의 완료 통지를 무시하고 같은 프로필로 복구한다.
- [x] [VelloDisplay](Urivf/sdk/src/backends/browser/vello/display.ts)에서 GL fence와 `finish()`에 의존하는 종료 처리를 wgpu 완료 통지로 교체한다. `WebGlRenderer`, `GlFrame`, `GlPasses`, 전용 GLSL 컴파일·바인딩과 불필요해진 `web-sys` 기능을 Vello 코드에서 제거한다. 이전 구현과의 비교는 별도 기준 빌드로 한다. 표면에서 `finish()`가 없어졌으므로 종료는 GPU를 기다리지 않고 참조를 바로 반납한다. 프레임이 진행 중일 때 놓은 전경 표면은 완료 통지가 올 때까지 폴링 대상으로 남겼다가 닫는다.
- [x] 로더와 Wasm의 인터페이스가 바뀌는 이 단계부터 Vello ABI를 현재의 4와 구분한다. 새 값은 5다. [빌드 스크립트](Urivf/eng/build-vello.mjs), [런타임 계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs), Rust와 manifest를 함께 갱신한다. 이전 로더와 새 Wasm을 섞으면 초기화 단계에서 거절한다. w7.3과 w7.4에서 자원 등록 API가 바뀔 때도 같은 절차를 따른다.
- [x] w7.1의 CanvasKit 없는 도형 뷰를 두 프로필의 wgpu 경로에서 다시 연다. 기존 샘플은 차용 서비스로 계속 실행하며 [샘플 비교](Urivf/tests/vello-apps.browser.mjs)로 이관 전후 화면을 비교한다.

#### w7.2 결과

두 프로필이 같은 `Gpu` 실행기를 쓴다. [web.rs](Urivf/engine/vello-web/rust/web.rs)의 `open_webgpu`와 `open_webgl2`는 백엔드 하나만 가진 `Instance`를 만드는 것만 다르고, 그 뒤는 `vello_gpu::Renderer`, `Resources`, `TextureBindings`와 [passes.rs](Urivf/engine/vello-web/rust/passes.rs)의 `GpuFrame`·`GpuPasses`를 함께 쓴다. `WebGlRenderer`, `GlFrame`, `GlPasses`, GLSL 컴파일·바인딩 코드와 `Executor` trait은 지웠다. `web-sys` 기능은 `HtmlCanvasElement`와 `WebGl2RenderingContext` 둘만 남는다. Windows 11, AMD Radeon 780M, Chromium 156 headless에서 확인했다. WebView2와 Android WebView는 통합 뒤 다시 확인하지 않았다.

**계획과 달라진 점**

- **투명 합성** — wgpu-hal의 GL 표면은 `Opaque`만 보고하지만 자기 RGBA8 텍스처에 그리고 `present`에서 색 버퍼를 alpha째 drawing buffer로 blit한다. 그래서 중간 텍스처를 더하지 않고 `alpha_mode`만 WebGPU `PreMultiplied`, GL `Opaque`로 나눴다. context 속성은 wgpu의 기본값에 맡기지 않는다. 모듈이 먼저 `alpha: true`, `premultipliedAlpha: true`로 context를 만들고 wgpu는 같은 context를 받는다. 다른 창의 canvas는 wgpu가 trap을 내기 전에 `canvas-realm`으로 거절한다.
- **유니폼 블록** — wgpu는 WGSL을 GLSL로 옮길 때 구조체를 std140 블록에 둔다. std140은 블록을 16바이트 단위로 끝내고, 행이 둘인 행렬의 열마다 16바이트를 쓴다. Testbed 3의 `tint` 효과(`mat2x2f` 뒤에 `f32`)는 WGSL 32 B, std140 48 B여서 WGSL 배치의 버퍼를 묶으면 GL이 그리기를 버렸고(`uniform buffer that is too small`), 4 B짜리 블록은 wgpu가 파이프라인 생성에서 거절했다. GL 장치에서는 프레임이 싣고 오는 std140 바이트를 그대로 묶고, naga 모듈에서 유니폼 구조체의 크기를 std140 크기로 맞춰 넘긴다. 이 때문에 wgpu의 `naga-ir` 기능이 필요하다. WebGPU는 전과 같이 원본 WGSL과 WGSL 배치를 쓴다. 테스트 효과 [probe](Urivf/tests/effects/probe.wgsl)에 `mat2x2f`를 넣어 두 배치가 다른 경우를 [GPU 표면 테스트](Urivf/tests/vello-surfaces.browser.mjs)가 직접 본다.
- **w7.5에서 당겨 온 것** — GLSL을 실행하는 코드가 없어졌으므로 Rust의 `Program.glsl`을 지우고 입력 텍스처 판정을 WGSL 바인딩으로, 매개변수 크기를 `std140` 필드로 바꿨다. WGSL 없이 GLSL만 가진 효과는 이제 `vello-webgl2`에서도 `effect without WGSL`로 거절한다. 저장소의 효과 자산 10개는 모두 WGSL이 있다. 로더의 `VelloEffectProgram.webgl2`는 std140 크기를 읽는 데만 쓰며 형식 정리는 w7.5에 남긴다. 등록할 때 GLSL을 컴파일하던 `program-compile` 실패도 없어졌다. 잘못된 WGSL은 등록할 때가 아니라 처음 쓰는 프레임에서 GPU 오류로 드러나고 `takeFault`가 돌려준다.
- **depth** — 캔버스 패스는 두 백엔드 모두 depth buffer를 쓰고 중간 텍스처에는 주지 않는다. 이전에는 WebGL2의 캔버스만 썼다.
- **실패 단계** — `webgl2-renderer`, `frame-fence`, `program-compile`을 없애고 `webgl2-adapter`, `webgl2-device`, `webgl2-surface`, `backend-mismatch`를 더했다. 프레임 상태를 알 수 없는 단계는 `panic`뿐이다.

**검사**

| 검사 | 변경 전 | 변경 후 |
| --- | --- | --- |
| Wasm 기능 트리 | `vello_gpu`: `std`, `wgpu`, `webgl`, `full_image_support`, `gradient_sweep`, `blurred_rounded_rect`. wgpu: `std`, `webgpu`, `wgsl` | `vello_gpu`: `std`, `wgpu`, `text`, `full_image_support`, `gradient_sweep`, `blurred_rounded_rect`. wgpu: `std`, `webgpu`, `webgl`, `wgsl`, `naga-ir`. `vello_gpu/webgl`과 `vello_cpu`는 없다. |
| `node --test "Urivf/tests/*.test.mjs"` | 137개 통과 | 138개 통과. 진행 중인 프레임이 있는 전경 표면의 해제 1개를 더했다. |
| `node --test "Urivf/sdk/tests/*.test.mjs"` | 11개 통과 | 11개 통과 |
| Vello crate `cargo test` | 63개 통과 | 64개 통과. WGSL 없는 효과의 거절 1개를 더했다. |
| [GPU 표면](Urivf/tests/vello-surfaces.browser.mjs) | `maxDifference` 0 | `maxDifference` 0. 아래 검사를 더했다. |
| [렌더러별 시작](Urivf/tests/render-backends.browser.mjs) | 두 프로필이 CanvasKit 없이 도형 뷰를 연다 | 같다. CanvasKit 요청 0건이고, 통계의 `gpu`가 `wgpu BrowserWebGpu Bgra8Unorm`과 `wgpu Gl Rgba8Unorm ANGLE (…)`이다. |
| 샘플 비교 `panels`, `testbed`, `magnifier` | 통과 | 통과. 출력한 픽셀 차이가 DPR 1, 1.25, 2에서 모두 같다. |
| 샘플 비교 `paths` | Vello는 두 프로필 모두 `direct` | 같다 |
| 샘플 비교 `effects`, `cupertino` | 통과 | 통과. 장면 효과 차이 0픽셀과 물 비교(WebGPU 32픽셀, WebGL2 27픽셀)는 같고, w7.1에 적은 실행마다 달라지는 값만 다르다. |

새로 더한 검사의 결과다.

- **백엔드 선택** — 각 표면의 `api`와 `backend`가 프로필과 같다. `navigator.gpu`를 지운 브라우저에서 `vello-webgl2`는 열리고 `vello-webgpu`는 `webgpu-unavailable`로 실패한다. `getContext('webgl2')`를 막으면 `vello-webgpu`는 열리고 `vello-webgl2`는 `webgl2-context`로 실패한다. 어느 쪽도 남은 API로 바꿔 열지 않고, 먼저 연 뷰는 계속 그린다.
- **투명 합성** — 20픽셀 체크무늬(흰색과 `#404040`) 위의 160×100 canvas 네 개를 API마다 그렸다. 한 번에 그린 프레임, 필터 레이어 때문에 중간 텍스처를 거치는 프레임(패스 4개), 더 큰 backing의 일부만 덮은 리사이즈 뒤의 프레임, 플랫폼 뷰 전경 표면이다. 투명 영역, 50% 파랑, 불투명 초록과 리사이즈 여백을 canvas에서 읽은 픽셀과 스크린샷으로 따로 비교했다. canvas 픽셀은 불일치가 없고, 스크린샷은 API마다 31개 지점이 모두 기대값에서 채널당 3 이내다.
- **완료와 복구** — 연속 프레임, 리사이즈, 손실과 종료를 거친 수명 검사에서 미반납 0건, 중복 반납 0건이다. WebGPU는 GPU 프로세스 충돌, WebGL2는 `WEBGL_lose_context`로 손실을 냈고 둘 다 한 번 복구해 두 번째 표면에서 그렸다. 복구 뒤의 `description`이 처음과 같다. 제출한 프레임 수는 변경 전과 같은 범위다(WebGPU 233 → 234, WebGL2 232 → 230).
- **ABI** — 이전 로더에 새 런타임을, 새 로더에 이전 런타임을 주면 둘 다 파일을 받기 전에 `manifest`로 거절한다. 매니페스트의 값만 고쳐도 모듈의 `abi_version()` 대조에서 걸린다.

**비용**

| 런타임 파일 | ABI 4 | ABI 5 |
| --- | ---: | ---: |
| `vello-web.wasm` | 984,910 B (gzip 357,785 B) | 3,979,612 B (gzip 1,348,575 B) |
| `vello-web.mjs` | 101,883 B | 136,200 B |
| `THIRD_PARTY_LICENSES.txt` | 170,050 B | 172,471 B |

모듈이 4배가 됐다. `vello_gpu`의 GL 실행기 대신 wgpu-core, wgpu-hal의 GLES 백엔드, naga의 WGSL 입력과 GLSL 출력이 들어왔기 때문이다. `naga-ir`은 그중 약 130 KB다. WebGPU만 쓰는 앱도 같은 모듈을 받는다. 프로필별로 모듈을 나누는 일은 범위 밖이고, 전송량 비교는 w7.6의 프로필별 공급에서 다시 한다.

[`frames`](Urivf/tests/vello-apps.browser.mjs)의 메인 스레드 중앙값이다. 순서는 Ganesh / WebGPU / WebGL2이고 단위는 ms다. 변경 전은 ABI 4 기준 빌드, 변경 후는 두 번 잰 값이다. 두 측정은 같은 기기의 다른 시각이므로 같은 실행의 Ganesh를 기준으로 읽는다.

| 장면 | 변경 전 | 변경 후 | WebGL2 `present` |
| --- | --- | --- | --- |
| Cupertino 2 홈 | 2.91 / 5.08 / 3.51 | 2.35 / 4.24 / 4.12, 2.30 / 4.30 / 4.02 | 0.50 → 1.18, 1.15 |
| Variable Blur | 8.81 / 10.19 / 8.72 | 8.65 / 9.87 / 10.51, 8.45 / 10.16 / 10.24 | 0.67 → 2.32, 2.40 |
| Testbed 3 홈 | 6.40 / 8.84 / 7.33 | 7.17 / 9.63 / 9.22, 7.09 / 9.43 / 9.21 | 0.52 → 1.43, 1.34 |

- **WebGL2가 느려졌다.** `present`가 프레임당 0.7–1.7 ms 늘어 WebGPU의 `present`(홈 1.02, blur 1.86–1.89, Testbed 1.36–1.46 ms)와 같은 수준이 됐다. 전용 GL 실행기가 하던 일을 wgpu-core의 검증·추적과 GLES 백엔드가 Wasm 안에서 하기 때문이다. 홈에서 Vello Wasm 시간이 1.26 → 1.88 ms다. 전용 실행기의 수치를 목표로 삼던 [후속 지표](#후속-최적화-후보)의 WebGL2 값은 이 경로에서 다시 정해야 한다.
- WebGPU는 Ganesh 대비 비율이 변경 전과 비슷하다(Testbed 1.38 → 1.33–1.34, 홈 1.75 → 1.80–1.87). Testbed의 변경 후 실행은 Ganesh까지 세 프로필 모두 늦은 프레임이 늘어난 느린 구간이었다.

**남은 것**

- WebView2와 Android WebView 109에서 wgpu WebGL2 경로를 열어 보지 않았다. [work5의 기기별 결과](work5.md#w55-비교와-인수)는 전용 WebGL2 렌더러의 것이다.
- `vello-webgl2`의 대화창은 전과 같이 앱 안에 그린다. 다른 창의 canvas에서 WebGL2 표면을 여는 일은 wgpu가 받지 않는다.
- WebGL2 `present` 비용의 내역은 재지 않았다.

### w7.3 이미지, 경로 질의와 캡처

이 단계가 끝나면 Vello가 CanvasKit에서 빌리는 서비스는 텍스트·폰트만 남는다. 문단은 아직 CanvasKit 타일로 그린다. 캡처용 오프스크린 대상도 화면과 같은 표면의 타일을 쓰므로 문단이 있는 picture를 그대로 캡처할 수 있다.

- [x] **뷰 자원 저장소** — 로더에 표면과 별개로 여는 뷰 단위 핸들을 추가한다. 경로 질의처럼 표면 없이 호출하는 기능과 이미지 원본, w7.4의 폰트·레이아웃이 여기에 속한다. [표면](Urivf/engine/vello-web/rust/web.rs)에는 GPU 텍스처와 그 표면에 올린 사본만 남긴다. 장치를 잃어 표면을 다시 열어도 뷰 자원은 유지된다. 로더의 `runtime.openResources()`가 [resources.rs](Urivf/engine/vello-web/rust/resources.rs)의 `VelloResources`를 열고, SDK에서는 [resources.ts](Urivf/sdk/src/backends/browser/vello/resources.ts)의 `VelloViewResources`가 뷰마다 하나를 가진다. 표면은 `registerStoredImage`로 저장소의 이미지를 식별자로 받아 텍스처만 만든다.
- [x] **이미지** — [이미지 서비스](Urivf/src/hosting/images.ts)의 크기·프레임·메모리 한도를 유지한다. 브라우저 디코더가 지원하는 입력은 그 경로를 쓰고 나머지는 Skia를 링크하지 않는 Rust/Wasm 코덱으로 처리한다. 정적 PNG·JPEG·WebP, 애니메이션 GIF·WebP, 목표 크기, 반복·지속 시간, 취소, 손상 입력을 검사한다. 동기 자산 디코딩과 비동기 코덱 호출을 구분한다. 헤더는 항상 모듈의 [codec.rs](Urivf/engine/vello-web/rust/codec.rs)가 읽으므로 한도, 프레임 수, 반복 횟수와 지속 시간이 두 경로에서 같다. 프레임은 WebCodecs `ImageDecoder`가 있고 [사전 검사](Urivf/sdk/src/backends/browser/vello/image-decoders.ts)를 통과한 입력만 브라우저에서 디코딩한다. 자산 `decode`는 동기 호출이라 모듈 코덱만 쓴다. [경로 선택과 결과](#w73-결과)
- [x] **업로드와 복구** — 색 공간과 알파 형식을 sRGB, premultiplied RGBA8로 맞춘 뒤 `registerImage`를 사용한다. 같은 표면의 같은 ID·세대는 재사용한다. 장치 손실 후에는 보관한 원본 또는 재생성에 필요한 데이터로 복원한다. 프레임이 참조 중인 자원은 완료 통지까지 유지한다. 저장소가 sRGB, premultiplied RGBA8 원본을 갖고 있어서 손실 뒤의 표면은 같은 `registerStoredImage` 호출로 다시 올린다. 캡처는 보관한 기록으로 다시 그린다. `registerImage`는 표면에 남아 있지만 SDK는 더 쓰지 않는다.
- [x] `Path.contains`는 [Vello 쪽 도형 변환](Urivf/engine/vello-web/rust/geometry.rs)을 공유한다. even-odd와 non-zero, 구멍, 닫히지 않은 윤곽, 곡선의 경계 안팎을 검사한다. 중첩 picture는 명령과 자원 참조를 보관하고 같은 planner에서 재생한다. 질의는 프레임에 실리는 것과 같은 경로 행을 `path_from_rows`로 바꿔 [store.rs](Urivf/engine/vello-web/rust/store.rs)에서 winding 수로 판정하고, 윤곽선 위의 점은 `SkPath::contains`처럼 안쪽으로 본다. 중첩 picture는 w7.1의 [pictures.ts](Urivf/sdk/src/backends/browser/vello/pictures.ts)가 이미 CanvasKit 없이 보관한다. 캡처의 기록도 같은 프레임 바이트로 `plan`을 거친다.
- [x] [Picture.toImage](Urivf/src/ui/picture.ts)는 오프스크린 대상에 그린다. [현재 RasterizationBackend](Urivf/src/hosting/rasterization.ts)는 비동기 API에서도 동기 `rasterize`를 호출하므로 비동기 훅을 분리한다. 같은 표면에서 다시 그릴 때는 자원 ID로 결과 텍스처를 참조한다. 다른 표면에서는 보관한 기록으로 다시 그린다. 두 프로필 모두 바이트 요청이 있을 때만 wgpu의 `copy_texture_to_buffer`와 `map_async`로 결과를 읽는다. GL에서도 대상 형식과 버퍼 복사가 지원되는지 확인한다. 행 패딩·상하 방향·알파·PNG 출력을 확인한다. `RasterizationBackend.rasterizeAsync`를 선택 훅으로 더했고 Vello만 구현한다. 표면의 `renderImage`가 캔버스와 같은 형식의 텍스처에 그리고 `readImage`가 읽는다. WebGL2에서도 같은 코드가 동작했다. [결과](#w73-결과)
- [x] `toImageSync`에서는 크기와 지원 범위를 확인하고 [Image](Urivf/src/ui/image.ts) 핸들을 즉시 반환하는 방식을 검증한다. `PictureCapture.retain()`으로 기록을 보유하고 첫 그리기나 `toByteData()` 요청 시점까지 GPU 작업을 미룰 수 있게 한다. 캡처 이미지는 `imagePixels()`로 읽어 다시 올리지 않는다. 원본 picture를 즉시 폐기해도 이미지가 유효해야 하며, 이미지 해제·취소·실패 때 보유한 참조를 정리한다. 핸들은 크기, 이미지 한도와 자원 임대만 확인하고 바로 돌아온다. **지원 범위는 그 시점에 확인하지 못한다.** 렌더러가 그리지 못하는 기록은 그 이미지를 처음 보여 주는 프레임이나 `toByteData()`에서 실패한다. 비동기 `toImage`는 표면이 열려 있으면 끝나기 전에 그려서 거절한다. [근거](#w73-결과)
- [x] [네이티브 전경](Urivf/sdk/src/backends/browser/native-platform-views.ts)은 즉시 픽셀 바이트를 요구하는 별도 경로다. 호스트에 그리기 명령을 보내거나 프레임 번호를 검증한 뒤 비동기 결과를 반영할 수 있는지 확인한다. 메인 스레드를 차단하거나 CPU 렌더러를 자동으로 붙이지 않는다. 기존 동작을 충족하지 못한 조합은 미지원으로 기록한다. **Vello 프로필과 픽셀 전경의 조합은 미지원으로 남겼다.** 호스트 패킷은 프레임을 만드는 동기 구간에서 픽셀을 담아야 하고, GPU에서 읽은 결과는 다음 프레임 이후에야 온다. 도형 명령으로 옮길 수 있는 전경은 전과 같이 나간다. Tauri 빌드에서는 실행해 보지 않았다. [동작](#w73-결과)
- [x] DOM 플랫폼 뷰의 앞뒤 표면, 리사이즈, 장치 손실과 종료 중 캡처를 테스트한다. 실패와 취소 시에도 picture·이미지·버퍼 참조가 한 번씩만 해제돼야 한다. [GPU 표면 테스트](Urivf/tests/vello-surfaces.browser.mjs)의 `captures`와 `lifetime`, [자원 테스트](Urivf/tests/vello-resources.test.mjs)가 이 경우를 본다.
- [x] 차용 모듈에서 이미지, picture·캡처, 경로 질의와 `useCpuRasterization()` 호출을 제거한다. 통계의 차용 목록에 텍스트·폰트만 남는지 확인한다. CanvasKit이 없는 구성에서 폰트 없이 이미지, 캡처와 경로 질의를 쓰는 뷰가 열려야 한다. [borrowed.ts](Urivf/sdk/src/backends/browser/vello/borrowed.ts)는 텍스트·폰트와 문단 타일만 넘긴다. [렌더러별 시작 테스트](Urivf/tests/render-backends.browser.mjs)가 CanvasKit 요청 0건인 뷰에서 세 서비스를 쓴다.

#### w7.3 결과

Vello 뷰가 CanvasKit에서 빌리는 것은 텍스트·폰트뿐이다. 이미지 디코딩, 캡처와 경로 질의는 Vello 모듈이 한다. Vello ABI는 6이다. w7.2와 같은 기기(Windows 11, AMD Radeon 780M, Chromium headless)에서 확인했고 다른 브라우저, WebView2와 Android WebView에서는 확인하지 않았다.

| 위치 | 가진 것 |
| --- | --- |
| 뷰 자원 저장소 [resources.rs](Urivf/engine/vello-web/rust/resources.rs) · [store.rs](Urivf/engine/vello-web/rust/store.rs) · [codec.rs](Urivf/engine/vello-web/rust/codec.rs) | premultiplied sRGB RGBA8 이미지 픽셀, 이미지 코덱, 경로 질의. GPU를 쓰지 않는다. |
| 표면 [web.rs](Urivf/engine/vello-web/rust/web.rs) | 저장소 이미지의 텍스처(`registerStoredImage`), 캡처 텍스처(`renderImage`)와 읽기(`readImage`) |
| SDK [resources.ts](Urivf/sdk/src/backends/browser/vello/resources.ts) | 이미지 한도, 코덱 경로 선택, 캡처의 기록과 자원 임대 |
| SDK [display.ts](Urivf/sdk/src/backends/browser/vello/display.ts) | 표면마다 이미지를 한 번 올리고, 캡처를 그리고 읽는다. 손실 뒤 다시 올리고 다시 그린다. |

**이미지 경로**

- 헤더는 항상 모듈이 읽는다. 크기, 프레임 수, 반복 횟수와 프레임별 지속 시간이 브라우저에 따라 달라지지 않고 [이미지 서비스](Urivf/src/hosting/images.ts)의 한도(16 MiB, 한 변 8192, 16,777,216픽셀, 4096프레임)가 디코딩 전에 걸린다. 반복 횟수는 Skia의 뜻을 따른다. 반복 지정이 없는 GIF는 0, 무한 반복은 -1이다.
- 프레임은 WebCodecs `ImageDecoder`로 디코딩한다. 다음 중 하나라도 해당하면 모듈 코덱을 쓴다. `ImageDecoder`나 `VideoFrame`이 없다. `VideoFrame.copyTo`가 RGBA를 내지 못한다. 알파 128인 1×1 PNG를 straight alpha로 돌려주지 않는다. `isTypeSupported`가 형식을 거절한다. 브라우저가 센 프레임 수가 헤더와 다르다. EXIF 방향이 있는 파일이다.
- 자산 `decode`는 동기 호출이므로 모듈 코덱으로 바로 디코딩한다. `instantiateCodec`은 모듈 코덱이면 동기로, 브라우저 디코더면 Promise로 돌아오고 `getNextFrame`도 그 경로에서만 비동기다.
- 한 뷰는 이미지 1024개, 픽셀과 열린 코덱을 합쳐 256 MiB까지 가진다. 코덱은 정지 이미지 한 프레임, 애니메이션 세 프레임 분량을 예약한다.

**캡처 경로**

- `toImageSync`는 크기와 이미지 한도를 확인하고 자원 임대와 `PictureCapture.retain()`을 잡은 뒤 핸들을 돌려준다. GPU 작업은 없다. 이미지를 처음 보여 주는 프레임을 제출할 때 그 표면이 `renderImage`로 그린다. 문단 타일이 없으면 프레임과 같이 `frame-rasters`를 받아 타일을 올리고 다시 그린다.
- 텍스처는 표면마다 따로 있다. 본 표면과 플랫폼 뷰 전경 표면은 각자 한 번씩 그리고, 같은 표면의 뒤 프레임은 식별자로 텍스처를 쓴다. 손실 뒤의 표면은 보관한 기록으로 다시 그린다.
- 바이트는 `toByteData()`에서만 읽는다. 아직 그리지 않은 캡처는 그때 그린다. `rawRgba`와 `rawUnmodified`는 premultiplied, `rawStraightRgba`와 `rawExtendedRgba128`은 straight이고 `png`는 모듈이 인코딩한다.
- 비동기 `toImage`는 표면이 열려 있으면 끝나기 전에 그린다. 그리지 못하는 기록이면 Promise를 거절하고 잡았던 참조를 모두 놓는다.

**계획과 달라진 점**

- **SDK 공통 코드를 세 곳 고쳤다.** 계획은 w7.3이 w7.1의 계약 뒤에서 구현만 바꾼다고 했다. core의 `RasterizationBackend`에 선택 훅 `rasterizeAsync`를 더한 것은 이 단계의 항목이다. 여기에 [`WebPictureService.rasterizeAsync`](Urivf/sdk/src/backends/browser/render-backend.ts)와 [services.ts](Urivf/sdk/src/backends/browser/services.ts)의 전달이 따라왔다. 훅이 없는 Ganesh는 전과 같이 동기 `rasterize`를 쓴다.
- **캡처 비트맵 캐시를 Vello에서 껐다.** `PictureBitmapCache`는 기록별로 캡처 이미지를 보관한다. Vello의 캡처 이미지는 기록을 보유하므로 캐시에 들어간 이미지가 자기 기록을 살려 두게 된다. `rasterizeAsync`가 있는 백엔드에는 캐시를 주지 않는다. Vello에서 같은 기록을 여러 번 캡처하면 매번 새 텍스처에 그린다.
- **`toImageSync`는 지원 범위를 미리 확인하지 못한다.** 판정은 표면의 planner가 하고 표면은 아직 없을 수 있다. 렌더러가 그리지 못하는 기록의 이미지는 그것을 처음 보여 주는 프레임에서 `frame-unsupported`로 실패하고, 뷰는 다른 미지원 프레임과 같이 멈춘다. `toByteData()`는 거절된다. 비동기 `toImage`는 위와 같이 미리 거절한다.
- **캡처에는 `imagePixels()`가 없다.** 계획대로 다시 올리지 않는다. 호출하면 `toByteData`를 쓰라는 오류를 낸다.
- **백엔드를 만들기 전에 Vello 런타임을 기다린다.** 이미지와 경로 질의가 표면보다 먼저 모듈을 쓰기 때문이다. 런타임이 시작하지 못하면 뷰의 표시가 전과 같은 단계 이름으로 실패를 알리고, 그 사이의 이미지·경로 호출은 런타임이 없다는 오류를 낸다.
- `registerImage`는 표면에 남겼지만 SDK는 쓰지 않는다. `useCpuRasterization()`은 [`library.ts`](Urivf/engine/skia-web/src/library.ts)에 남아 있고 CanvasKit 자원 테스트만 부른다.

**미지원 조합**

- **Vello 프로필 × 네이티브 플랫폼 뷰의 픽셀 전경.** `rasterPlatformView`는 프로필 이름과 이유를 담은 오류를 던진다. [native-platform-views.ts](Urivf/sdk/src/backends/browser/native-platform-views.ts)의 기존 처리대로, 배경 장면의 GPU 사본을 쓰는 경로는 도형 전경으로 돌아가고 도형으로 옮기지 못한 라이브 전경은 그 플랫폼 뷰의 배치를 거절한다. 메인 스레드를 막거나 CPU 렌더러를 붙이지 않았다. 프레임 번호를 붙여 늦게 도착한 픽셀을 반영하는 방식은 만들지 않았고, 이 조합을 Tauri에서 실행해 보지도 않았다. w7.6의 네이티브 전경 검증에 남긴다.
- **표면이 없는 동안의 캡처 읽기.** 뷰가 표면을 열기 전, 닫은 뒤, 손실 뒤 복구 전의 `toByteData()`는 거절된다. 읽는 중에 표면을 잃거나 뷰를 닫아도 거절된다. 캡처 이미지는 그대로 유효해서 복구한 표면에서 다시 그리고 읽는다.
- **색 프로필.** ICC는 RGB 프로필만 sRGB로 옮긴다. 회색조·CMYK 프로필은 무시한다. 브라우저 디코더 경로는 브라우저의 sRGB 변환을 쓴다.
- **형식.** PNG, JPEG, GIF, WebP, BMP, ICO만 읽는다. 애니메이션 PNG는 첫 프레임만 디코딩한다.
- **브라우저 디코더.** Chromium에서만 확인했다. 다른 브라우저에서는 위의 사전 검사가 실패하면 모듈 코덱으로 간다.

**검사**

| 검사 | w7.2 | w7.3 |
| --- | --- | --- |
| `node --test "Urivf/tests/*.test.mjs"` | 138개 통과 | 153개 통과. [자원](Urivf/tests/vello-resources.test.mjs) 13개와 [표시](Urivf/tests/vello-display.test.mjs) 2개를 더했다. |
| `node --test "Urivf/sdk/tests/*.test.mjs"` | 11개 통과 | 11개 통과 |
| Vello crate `cargo test` | 64개 통과 | 76개 통과. 코덱과 저장소 12개를 더했다. |
| [GPU 표면](Urivf/tests/vello-surfaces.browser.mjs) | `maxDifference` 0 | 통과. 아래 검사를 더했다. |
| [렌더러별 시작](Urivf/tests/render-backends.browser.mjs) | CanvasKit 없이 도형 뷰를 연다 | CanvasKit 요청 0건인 뷰가 이미지, 캡처, 경로 질의를 쓴다 |
| 샘플 비교 `panels`, `testbed`, `magnifier` | 통과 | 통과. 출력한 픽셀 차이가 DPR 1, 1.25, 2에서 모두 같다. Testbed의 이미지 화면도 같다. |
| 샘플 비교 `paths` | Vello는 두 프로필 모두 `direct` | 같다. Vello 뷰의 차용 목록은 `text-fonts` 하나다. |
| 샘플 비교 `effects`, `cupertino` | 통과 | 통과. 장면 효과 차이 0픽셀과 물 비교(WebGPU 32픽셀, WebGL2 27픽셀)는 같고, w7.1에 적은 실행마다 달라지는 값만 다르다. |

새로 더한 검사의 결과다.

- **코덱** — [시험 이미지](Urivf/tests/images) 여덟 개를 쓴다. 정지 PNG·JPEG·WebP, 세 프레임 GIF(100·200·300 ms, 반복 횟수 2)와 세 번 재생하는 WebP(반복 횟수 2), 반복 지정이 없는 GIF(0), EXIF로 돌려 저장한 JPEG, 중간에 잘린 PNG다. 모듈 코덱은 Node에서 픽셀, 목표 크기, 지속 시간, 마지막 프레임 뒤의 되돌아감, 손상 입력의 거절을 본다. 브라우저에서는 두 경로의 픽셀 차이가 PNG, WebP, GIF에서 0, JPEG에서 채널당 1이다. 돌려 저장한 JPEG는 모듈로 가고, 잘린 PNG는 두 경로 모두 실패한다. 디코딩 중에 코덱을 닫으면 프레임 요청이 거절되고 저장소가 0개, 0 B로 돌아온다.
- **경로 질의** — 같은 방향으로 감은 안팎 두 사각형의 even-odd와 non-zero, 방향이 반대인 구멍, 닫지 않은 삼각형, 타원·2차·3차·conic·둥근 사각형의 경계 바로 안과 밖, 윤곽선 위의 점, 유한하지 않은 좌표의 거절을 본다.
- **캡처** — 두 API 모두 같다. 저장 이미지, 중첩 picture와 문단이 든 기록을 30×20으로 캡처했다. 핸들을 받은 시점에는 임대 1건, 보유 1건이고 표면에 올라간 것이 없다. 첫 프레임에서 한 번 그리고 뒤의 두 프레임은 업로드 0 B다. 문단 타일은 화면 배율이 2여도 캡처의 배율 1로 요청되고, 캡처를 그린 표면마다 한 번이다. 읽은 바이트는 2400 B이고(버퍼 행 256 B에서 120 B씩) 위에서부터 premultiplied로 기대값과 같다. straight 변환과 PNG 왕복도 같다. 그리지 못하는 기록은 `frame-unsupported`로 거절되고 이미지와 바이트가 0으로 남는다. 전경 표면과 200×120으로 리사이즈한 뒤의 프레임도 같은 픽셀을 그린다. 닫는 중의 읽기는 거절되고, 캡처 세 개의 임대 반납 3건, 기록 해제 3건, 중복 0건이다.
- **수명** — 매 프레임 캡처를 그리며 리사이즈, 손실과 종료를 거쳤다. 손실 전과 복구 뒤에 읽은 픽셀이 같다. 손실 순간의 읽기는 WebGPU에서는 끝났고 WebGL2에서는 거절됐다. 종료 중의 읽기는 거절됐다. 미반납 0건, 중복 반납 0건이다.
- **CanvasKit 없는 뷰** — 두 프로필에서 PNG를 디코딩해 그리고, 기록을 `toImageSync`와 `toImage`로 캡처한 뒤 picture를 바로 폐기하고 그렸다. `toByteData`의 raw와 PNG, 경로 질의와 스크린샷 픽셀이 기대값과 같다. 문단 배치는 `text-fonts` 이름으로 실패한다.

**비용**

| 런타임 파일 | ABI 5 | ABI 6 |
| --- | ---: | ---: |
| `vello-web.wasm` | 3,979,612 B (gzip 1,348,575 B) | 5,171,355 B (gzip 1,820,023 B) |
| `vello-web.mjs` | 136,200 B | 149,865 B |
| `THIRD_PARTY_LICENSES.txt` | 172,471 B | 230,084 B |

코덱과 색 변환이 1,191,743 B(gzip 471,448 B)를 더했다. 브라우저 디코더가 있는 브라우저도 헤더, 동기 자산 디코딩과 대체 경로 때문에 같은 모듈을 받는다. 코덱을 따로 받는 구성은 w7.6의 프로필별 공급에서 전송량과 함께 본다.

[`frames`](Urivf/tests/vello-apps.browser.mjs)의 메인 스레드 중앙값이다. 순서는 Ganesh / WebGPU / WebGL2이고 단위는 ms다. w7.3은 두 번 쟀다.

| 장면 | w7.2 | w7.3 |
| --- | --- | --- |
| Cupertino 2 홈 | 2.35 / 4.24 / 4.12, 2.30 / 4.30 / 4.02 | 2.87 / 4.65 / 5.06, 2.50 / 4.71 / 4.36 |
| Variable Blur | 8.65 / 9.87 / 10.51, 8.45 / 10.16 / 10.24 | 9.37 / 10.32 / 11.01, 8.43 / 10.03 / 10.46 |
| Testbed 3 홈 | 7.17 / 9.63 / 9.22, 7.09 / 9.43 / 9.21 | 7.74 / 10.39 / 10.44, 7.10 / 9.37 / 9.25 |

첫 실행은 Ganesh까지 8–22% 느린 구간이었다. 두 번째 실행에서 Variable Blur와 Testbed는 w7.2의 범위에 있다. 홈은 두 실행 모두 Vello의 `present`가 w7.2보다 높다(WebGPU 1.02 → 1.17·1.18 ms, WebGL2 1.15–1.18 → 1.53·1.33 ms). 이 단계는 프레임 제출 경로를 바꾸지 않았고 원인은 가려내지 못했다.

**남은 것**

- 네이티브 플랫폼 뷰 위의 Vello 전경을 Tauri에서 실행해 보지 않았다.
- Chromium 밖의 브라우저 디코더, WebView2와 Android WebView의 캡처 읽기를 확인하지 않았다.
- 홈 장면의 `present` 차이를 다시 재지 않았다.
- 같은 기록의 반복 캡처는 캐시 없이 매번 그린다. 스냅샷을 자주 다시 찍는 화면의 비용은 재지 않았다.

### w7.4 Parley 레이아웃과 vello_gpu 글리프 그리기

**두 프로필에서 같은 고정 폰트로 한글과 영문을 그린다.** 같은 문단을 두 위치에 그린 뒤 폭을 바꿔 줄바꿈과 커서 위치를 확인한다. 이 경로가 동작하면 다국어와 편집, 캐시, 장치 복구로 확장한다. 텍스트·폰트는 마지막 차용 서비스다. 이 단계가 끝나면 Vello 뷰는 CanvasKit을 불러오지 않는다.

#### 빌드와 폰트 등록

- [x] w7.2에서 활성화한 `vello_gpu/text`를 사용한다. Parley를 같은 Wasm 모듈에 넣고 Rust 버전, `wasm32-unknown-unknown` 빌드, 폰트 타입 호환성을 검증한 버전으로 잠근다. Parley 0.13.0, glifo 0.6.0과 skrifa 0.50.0을 `=`로 고정해 같은 모듈에 넣었다. Parley가 고른 폰트의 타입이 `vello_gpu`가 그리는 타입과 같다. 시스템 폰트는 쓰지 않는다. 웹 폰트를 읽으려고 wuff 0.2.10을 더했다.
- [x] 앱·스타일시트·대체 폰트의 바이트와 폰트 파일 내 인덱스를 [폰트 카탈로그](Urivf/src/hosting/text-fonts.ts)에 연결한다. Parley가 선택한 실제 폰트를 Vello에서도 사용한다. 이름으로 다시 찾지 않는다. 대체 폰트가 뒤늦게 등록되면 해당 문단을 재배치하되 이미 제출한 프레임의 폰트는 완료까지 보유한다. 세 종류 모두 [text.ts](Urivf/sdk/src/backends/browser/vello/text.ts)의 같은 등록 경로로 저장소의 `addFont`에 들어가고, 카탈로그마다 `openFontSet`으로 폰트 순서를 넘긴다. 글리프 묶음이 Parley가 고른 폰트 바이트, 인덱스와 가변 좌표를 그대로 갖는다. 대체 폰트를 등록하면 카탈로그 세대가 바뀌어 그 문단만 다시 조판한다. 놓아준 폰트의 바이트는 그것으로 조판한 텍스트와 그 텍스트를 그리는 프레임이 계속 보유한다.

#### 레이아웃과 편집

- [x] w7.3의 뷰 자원 저장소에 Parley의 `FontContext`와 `LayoutContext`를 두고 뷰별로 재사용한다. [TextLayoutService](Urivf/src/ui/types.ts)에서 텍스트, 스타일 구간, 폭, 방향, 언어, 배율을 받아 레이아웃을 만든다. 기준선, 고유 너비, 줄 정보, 최대 줄 수, 말줄임표, 하이픈과 인라인 요소의 위치를 SDK 계약에 맞춘다. [text.rs](Urivf/engine/vello-web/rust/text.rs)의 `Text`가 뷰마다 하나씩 갖는다. `shapeText`가 한 번 shaping하고 `layoutParagraph`가 폭마다 줄을 나눈다. 줄 높이, 기준선, 고유 너비, 줄 범위, 말줄임표, 소프트 하이픈과 인라인 요소 상자는 SkParagraph가 보고하는 값에 맞췄다. 다른 경우는 [결과](#w74-결과)에 적었다.
- [x] 그리기와 `hit`, `range`, `boxes`, 글리프·단어·줄 경계 질의가 같은 레이아웃을 참조한다. UTF-8 바이트 오프셋과 SDK의 UTF-16 인덱스를 양방향으로 변환한다. 한글 조합, 결합 문자, 이모지, 합자와 RTL에서 글리프 번호를 문자 위치로 쓰지 않는다. `paragraphBoxes`, `paragraphPosition`, `paragraphGrapheme`, `paragraphWord`, `paragraphLine`이 그릴 때 쓰는 `Paragraph`를 읽는다. 저장소 안의 오프셋은 UTF-8 바이트이고 로더 경계에서 UTF-16으로 바꾼다. 질의는 클러스터 단위다.
- [x] [레이아웃 캐시](Urivf/src/hosting/text-layout-cache.ts)와 [메모리 예산](Urivf/src/hosting/text-layout-budget.ts)을 유지한다. 폭·스타일·폰트 세대가 달라지면 필요한 레이아웃만 갱신한다. 스크롤이나 문단 원점 이동만으로는 다시 조판하지 않는다. core의 두 클래스를 그대로 쓴다. 같은 텍스트·스타일·폰트의 다른 폭은 shaping을 재사용한다. 문단 원점은 프레임 명령에 있으므로 이동과 스크롤에는 조판이 없다.

#### 장면과 자원 수명

- [x] [scene.rs](Urivf/engine/vello-web/rust/scene.rs)의 `paragraph`가 ID와 세대로 레이아웃을 조회하고, `Sink`와 [Planner](Urivf/engine/vello-web/rust/plan.rs)에 글리프 묶음을 전달한다. 실제 폰트, 크기, 가변 폰트 좌표, 글리프 ID와 위치를 [`Scene::glyph_run`](https://github.com/linebender/vello/blob/628e75b681b5b5710432fe6b474c252807ec7c19/vello_gpu/src/scene.rs#L736-L751)에 연결한다. 문단 원점, 기준선, 변환과 DPR은 한 번씩만 적용한다. 없는 문단과 다른 세대는 `frame-scene`으로 거절한다. 줄마다 배경, 그림자, 글리프, 그림 글리프, 장식 순으로 `Sink`에 넘기고 클립과 대상 밖의 줄은 건너뛴다. 글리프 기준선은 SkParagraph처럼 정수 위치에 두고 장치 행에 맞춘다.
- [x] [web.rs](Urivf/engine/vello-web/rust/web.rs)에서 `stage`가 해당 표면의 `Resources`를 사용하도록 연결한다. `present`도 같은 자원을 쓴다. 클립, 레이어와 효과 순서를 유지하고 장식·그림자가 보이는 줄도 포함한다. 글리프 생성 오류나 잘못된 세대는 제출 전에 보고한다. `present`와 캡처의 `renderImage`도 같은 자원으로 그린다. 글리프를 만들지 못하면 GPU에 보내기 전에 `frame-glyphs`로 실패하고 SDK는 다시 제출하지 않는다.
- [x] 글리프 아틀라스 사용 여부는 [`atlas_cache(true)`](https://github.com/linebender/vello/blob/628e75b681b5b5710432fe6b474c252807ec7c19/vello_gpu/src/scene.rs#L1228-L1241)를 적용한 경우와 생략한 경우의 시간과 메모리를 비교해 결정한다. 아틀라스와 문단 레이아웃의 예산을 따로 관리한다. 장치 복구 시 새 표면의 GPU 자원을 다시 만들고 살아 있는 레이아웃을 재사용한다. **기본은 끔으로 정했다.** 반복 프레임은 아틀라스가 빠르지만 한 장이 64 MiB이고 글리프를 처음 올리는 프레임이 길다. 측정값은 [결과](#w74-결과)에 있다. 문단 레이아웃, 비트맵 이모지 텍스처와 아틀라스의 한도는 따로다. 손실 뒤의 표면은 저장소의 레이아웃을 다시 받고 조판은 다시 하지 않는다.

#### Vello의 문단 타일 경로 제거

- [x] [VelloDisplay](Urivf/sdk/src/backends/browser/vello/display.ts)가 중첩 picture와 전경 표면까지 문단 ID·세대를 레이아웃에 연결한다. JS와 Wasm 사이에는 레이아웃 핸들을 전달하고 매 프레임 글리프 배열을 복사하지 않는다. `paragraphRaster`, 픽셀을 받는 `registerParagraph`, `frame-rasters` 재시도와 타일 캐시를 제거한다. [지원 표](Urivf/sdk/src/backends/browser/vello/support.ts)와 Rust 테스트도 실제 글리프 그리기 경로에 맞춘다. 표면마다 `registerStoredParagraph`를 한 번 부르고 저장소와 문단 번호만 넘긴다. `paragraphRaster`, 픽셀을 받는 `registerParagraph`, `frame-rasters`, `raster-budget`과 타일 캐시를 지웠다. 지원 표의 `paragraph`는 `partial`이고 거절하는 paint를 적어 두었다.
- [x] [로더](Urivf/engine/vello-web/src/loader.ts)의 문단 등록 API 변경을 w7.2의 절차대로 Vello ABI에 반영한다. 기존 프레임의 문단 명령 형식은 유지한다. Vello ABI는 7이다.
- [x] 차용 모듈에서 텍스트·폰트를 제거한다. 통계의 차용 목록이 비어야 하고, CanvasKit을 함께 공급하는 빌드에서도 Vello 뷰는 CanvasKit 요청을 0건으로 유지해야 한다. [borrowed.ts](Urivf/sdk/src/backends/browser/vello/borrowed.ts)의 목록은 빈 배열이고 [backend.ts](Urivf/sdk/src/backends/browser/vello/backend.ts)는 그 모듈을 불러오지 않는다. [렌더러별 시작 테스트](Urivf/tests/render-backends.browser.mjs)에서 CanvasKit을 함께 공급하는 빌드의 Vello 뷰가 문단을 그리는 동안 CanvasKit 요청이 0건이다.

#### w7.4 결과

2026-12-21 KST · Vello 뷰는 CanvasKit을 쓰지 않는다. 문단은 Parley가 조판하고 `vello_gpu`가 글리프로 그린다. 차용 목록은 비었고 Vello ABI는 7이다. 앞 단계와 같은 기기(Windows 11, AMD Radeon 780M, Chromium headless)에서 확인했다. 다른 브라우저, WebView2와 Android WebView에서는 확인하지 않았다.

| 위치 | 가진 것 |
| --- | --- |
| 뷰 자원 저장소 [text.rs](Urivf/engine/vello-web/rust/text.rs) · [resources.rs](Urivf/engine/vello-web/rust/resources.rs) | 폰트, 폰트 집합, shaping 결과, 문단 레이아웃과 질의. GPU를 쓰지 않는다. 뷰 하나가 폰트 64개, 파일 하나에 16 MiB까지 가진다. |
| 장면 [scene.rs](Urivf/engine/vello-web/rust/scene.rs) · [plan.rs](Urivf/engine/vello-web/rust/plan.rs) | 문단 명령을 줄마다 배경, 그림자, 글리프, 그림 글리프, 장식으로 푼다. |
| 표면 [web.rs](Urivf/engine/vello-web/rust/web.rs) | 저장소 레이아웃의 참조(`registerStoredParagraph`), 비트맵 이모지 텍스처(64 MiB까지), 선택 사항인 글리프 아틀라스 |
| SDK [text.ts](Urivf/sdk/src/backends/browser/vello/text.ts) · [text-spec.ts](Urivf/sdk/src/backends/browser/vello/text-spec.ts) | `TextLayoutService` 구현. 폰트 카탈로그, 레이아웃 캐시와 메모리 예산은 core의 것을 쓴다. |
| SDK [display.ts](Urivf/sdk/src/backends/browser/vello/display.ts) | 프레임, 중첩 picture, 캡처 기록과 전경 표면이 쓰는 문단을 표면마다 한 번 연결한다. |

**조판**

- 조판은 두 단계다. `shapeText`가 텍스트, 스타일 구간과 폰트 집합으로 한 번 shaping하고, `layoutParagraph`가 폭마다 줄을 나눈다. 폭만 바뀌면 줄만 다시 나눈다.
- 폰트 파일은 TrueType, OpenType, 컬렉션, WOFF와 WOFF2를 받는다. Parley와 Vello는 sfnt만 읽으므로 WOFF·WOFF2는 등록할 때 한 번 푼다. Testbed 3의 한글 대체 폰트와 Cupertino 2의 `SUITE Variable`이 WOFF2다.
- 줄과 상자는 SkParagraph가 보고하는 값에 맞췄다. 같은 입력을 CanvasKit과 Vello 저장소에 넣어 비교하는 임시 도구로 11,340개 경우를 돌렸고 18개가 다르다. 도구는 저장소에 넣지 않았다. 맞춘 규칙은 다음과 같다.
  - 줄 높이는 ascent와 descent 합을 반올림한 정수다. 보고하는 기준선은 그 차이만큼 움직인다. 문단의 기준선 두 값은 첫 줄의 반올림 전 값이다.
  - 줄의 ascent·descent는 strut과 높이 동작을 적용하기 전의 값이다. 높이를 강제하는 strut의 leading은 절반이 기준선 위로 간다.
  - 빈 문단, 텍스트 끝의 줄바꿈 뒤 빈 줄, 줄 수 제한만으로 잘린 줄의 `hardBreak`, 양쪽 정렬한 줄의 폭.
  - 말줄임표는 들어가는 grapheme까지만 남기고 자간 없이 따로 shaping한다. 합자는 통째로 남기거나 버린다. 줄바꿈으로 끝난 줄에는 붙이지 않는다.
  - 자간은 줄이 왼쪽에서 시작할 때만 첫 글자 앞에 절반을 둔다. 어간은 두 단어 사이 공백 묶음의 마지막 공백에만 붙고 줄바꿈하지 않는 공백에는 붙지 않는다.
  - 상자는 폰트, 크기, 가변 좌표와 줄 높이 배수가 같은 이웃끼리만 합친다. 인라인 요소는 합치지 않는다. `tight`는 폰트의 ascent·descent, `strut`은 leading을 뺀 strut 크기다.
- 오프셋은 저장소 안에서 UTF-8 바이트이고 로더 경계에서 UTF-16으로 바꾼다. 질의는 클러스터 단위다.

**그리기**

레이아웃 값이 같아도 CanvasKit이 글리프를 놓는 자리는 보고한 기준선과 다르다. CanvasKit CPU 래스터로 확인한 세 가지를 따랐다.

- **글리프 기준선** — SkParagraph는 글리프를 줄 위쪽에서 `floor(ascent + 0.5)`만큼 내려온 정수 위치에 그린다. 보고하는 기준선은 줄 높이 반올림만큼 움직인 값이라 둘이 다르다. 17 px `SUITE Variable`에서 0.42 px 차이였다. 장식과 배경, 상자는 보고한 기준선을 쓴다.
- **장치 행** — 회전·기울임이 없는 변환에서는 기준선을 가장 가까운 장치 행으로 옮긴다. 가로 위치는 옮기지 않는다.
- **세로 힌팅** — CanvasKit은 `disableHinting: true`를 줘도 글리프 높이를 장치 행에 맞춘다. 켠 것과 끈 것의 래스터가 같았다. Vello도 `hint(true)`로 그린다. FreeType의 light 힌팅은 TrueType 폰트의 자체 프로그램을 실행하지 않고 자동 힌터만 쓴다. glifo 0.6.0은 엔진을 고를 수 없고 폰트에 프로그램이 있으면 그것을 실행하므로, 저장소가 가진 폰트 사본에서 `fpgm`·`prep`의 길이와 `maxp`의 명령 수를 0으로 바꿔 자동 힌터가 선택되게 했다. 폰트의 치수와 힌팅 전 윤곽은 그대로다. 48 px `SUITE Variable`의 'E'가 Ganesh와 같은 행(764–797)에 놓이고, 14 px Roboto의 대문자 높이도 같아졌다(힌팅 전 10.2행, 폰트 프로그램 10행, 자동 힌터 11행).
- 비트맵 색 이모지는 `vello_gpu`가 아틀라스 밖에서 그리지 못한다. 표면이 글리프마다 PNG strike를 텍스처로 올려 그린다. 그림자와 외곽선은 없다.
- 합성 굵게와 기울임, 외곽선 글자, 그림자(blur 포함), 밑줄·윗줄·취소선의 다섯 가지 선 모양을 그린다.

남은 픽셀 차이는 가장자리 농도다. Skia는 글리프 마스크에 감마와 대비 보정을 넣어 밝은 배경의 어두운 글자 가장자리를 옅게 한다. Vello는 커버리지를 그대로 섞는다. 같은 자리의 가장자리 픽셀이 Ganesh 0.55, Vello 0.82였고, Cupertino 2의 글꼴 화면에서 Vello의 잉크가 3–9% 많다. 획이 가는 굵기일수록 차이가 크다.

**글리프 아틀라스**

기본은 끔이고 로더의 `setGlyphAtlas(true)`로 켠다. SDK 설정으로는 아직 내놓지 않았다. 24줄 436글리프를 그린 [GPU 표면 검사](Urivf/tests/vello-surfaces.page.mjs)의 값이다. 앞은 `submit`이 돌아올 때까지, 뒤는 GPU가 프레임을 끝낼 때까지의 ms다.

| 프로필 | 방식 | 첫 프레임 | 새 글리프 329개 | 같은 프레임 반복 | 스크롤 |
| --- | --- | --- | --- | --- | --- |
| WebGPU | 경로 | 4.7 / 5.9 | 3.2 / 8.8 | 1.8 / 6.6 | 1.7 / 6.8 |
| WebGPU | 아틀라스 | 2.5 / 16.2 | 1.1 / 6.1 | 0.8 / 5.7 | 0.6 / 5.3 |
| WebGL2 | 경로 | 3.5 / 7.6 | 3.6 / 7.8 | 1.5 / 6.1 | 1.6 / 6.4 |
| WebGL2 | 아틀라스 | 1.5 / 29.1 | 1.0 / 6.0 | 0.7 / 5.3 | 0.6 / 5.3 |

아틀라스를 기본으로 켠 임시 빌드에서 [`frames`](Urivf/tests/vello-apps.browser.mjs)의 `stage` 중앙값은 Cupertino 2 홈이 WebGPU 2.16 → 1.49 ms, WebGL2 1.98 → 1.33 ms였고 Testbed 3 홈이 3.53 → 2.18 ms, 3.52 → 2.18 ms였다. 반복 프레임의 `stage`는 아틀라스가 0.65–1.35 ms 짧다. 끈 이유는 두 가지다. 아틀라스 한 장이 4096×4096 RGBA8, 64 MiB이고 Vello의 기본 설정은 여덟 장까지 늘린다. 글리프를 처음 올리는 프레임은 GPU 완료가 16–29 ms로 경로 방식의 6–8 ms보다 길다. 아틀라스 크기를 줄여 다시 재는 일은 남겼다.

Vello는 패스마다 아틀라스의 나이를 올리므로 패스가 32개를 넘는 프레임은 아틀라스를 켜도 경로로 그린다. 두 방식의 잉크는 21,049와 21,020으로 0.14% 다르다. 예산은 셋이 따로다. 문단 레이아웃은 core의 메모리 예산, 비트맵 이모지 텍스처는 표면의 64 MiB, 아틀라스는 Vello의 한도를 따른다.

**계획과 달라진 점**

- **WOFF·WOFF2 해제를 더했다.** 계획에 없던 의존성 wuff 0.2.10(MIT)이 들어갔다. 이것 없이는 웹 폰트를 쓰는 두 샘플의 글자가 대체 폰트로 나오거나 비었다.
- **폰트 사본의 힌트 프로그램을 비운다.** 위의 세로 힌팅 때문이다. Vello가 엔진을 고르게 해 주면 걷어 낸다.
- **Ganesh 쪽 코드를 두 곳 고쳤다.** [text-style.ts](Urivf/engine/skia-web/src/text-style.ts)가 폰트 굵기를 숫자로 넘겨 CanvasKit이 무시하고 있었다. `{ value }`로 고쳤고, Ganesh에서 Medium·Bold 파일이 실제로 선택된다. [library.ts](Urivf/engine/skia-web/src/library.ts)에서는 Vello 타일 전용이던 `paragraphRaster`와 그 보조 코드 198줄을 지웠다.
- **[CanvasKit 자원 테스트](Urivf/tests/web-resource-service.test.mjs)에서 두 개를 뺐다.** 계획은 이 파일을 유지한다고 했다. 뺀 것은 `paragraphRaster`의 타일 검사 둘이고 나머지 셋은 그대로다.
- **[샘플 비교](Urivf/tests/vello-apps.browser.mjs)의 판정 두 개를 바꿨다.** 전에는 Vello도 CanvasKit이 그린 글자 타일을 썼으므로 글자 픽셀이 Ganesh와 같았다. 이제 글자는 렌더러마다 다르다. Testbed 3 장면 효과는 "전체 0픽셀"에서 "효과 미리보기 네 곳 0픽셀, 전체 0.5% 미만, 채널 차이 128 초과 0픽셀"로 바꿨다. 돋보기는 3% 미만에서 "5% 미만, 128 초과 0픽셀"로 바꿨다. 물 비교의 0.1% 미만은 그대로다.
- **통계 항목을 바꿨다.** [render-telemetry.ts](Urivf/sdk/src/backends/browser/render-telemetry.ts)에서 `paragraphRasterizations`와 `rasterUploadBytes`를 빼고 `glyphs`를 넣었다. Ganesh 뷰의 진단 결과에도 같은 이름이 나온다.
- **조판 비교 도구는 테스트로 남기지 않았다.** CanvasKit과 Vello를 한 프로세스에 올려야 해서 Vello 전용 검사와 맞지 않는다. 맞춘 규칙은 Rust 단위 테스트가 값으로 고정한다.
- `registerImage`와 [borrowed.ts](Urivf/sdk/src/backends/browser/vello/borrowed.ts)는 남아 있다. 차용 목록은 빈 배열이고 백엔드는 그 모듈을 불러오지 않는다.

**미지원 조합**

- **문단 paint.** 전경이나 배경 paint에 셰이더, 필터, 블렌드 모드가 있으면 `frame-unsupported`로 거절한다. 원근 변환 아래의 문단도 거절한다.
- **밑줄의 skip-ink.** 밑줄이 descender를 지나간다.
- **스타일의 `textBaseline`.** 글자에는 쓰지 않는다. 인라인 요소의 기준선 지정은 따른다.
- **상자 높이 `includeLineSpacing*`.** 세 값 모두 줄 전체로 답한다.
- **말줄임표가 가장 넓은 단어를 자를 때의 최소 고유 너비.** 비교한 경우에서 CanvasKit 27.19, Vello 31.18이었다. 위의 18개가 모두 이것이다.
- **RTL 문단 안의 LTR 텍스트.** 최소 고유 너비에 끝 공백이 들어가고(+3.96), 줄바꿈으로 끝난 줄 왼쪽의 hit 결과와 끝 공백의 어간이 다르다.
- **글자 감마.** 위에 적은 가장자리 농도 차이다. 맞추지 않는다.
- **아랍 문자.** 연결형 shaping을 확인하지 않았다. 확인한 RTL은 히브리 문자다.
- **`halfLeading`만 다른 두 문단.** SkParagraph의 문단 캐시가 이 값을 구분하지 않아 Ganesh는 먼저 만든 쪽의 결과를 다시 쓴다. Vello는 따로 조판한다. 따라 하지 않았다.

**검사**

| 검사 | w7.5 확장 | w7.4 |
| --- | --- | --- |
| `node --test "Urivf/tests/*.test.mjs"` | 157개 통과 | 166개 통과. [텍스트](Urivf/tests/vello-text.test.mjs) 11개를 더하고 타일 검사 2개를 뺐다. |
| `node --test "Urivf/sdk/tests/*.test.mjs"` | 11개 통과 | 11개 통과 |
| Vello crate `cargo test` | 81개 통과 | 108개 통과 |
| [GPU 표면](Urivf/tests/vello-surfaces.browser.mjs) | 통과 | 통과. 타일 요청 검사를 아래 글리프 검사로 바꿨다. |
| [렌더러별 시작](Urivf/tests/render-backends.browser.mjs) | 텍스트 없는 Vello 뷰에서 CanvasKit 요청 0건 | CanvasKit을 함께 공급하는 빌드에서 한글·영문 문단을 그린 Vello 뷰의 CanvasKit 요청 0건. Ganesh 뷰의 Vello 요청 0건. |
| 샘플 비교 `panels`, `testbed`, `cupertino`, `paths`, `simd` | 통과 | 통과. `paths`의 차용 목록은 비어 있다. |
| 샘플 비교 `magnifier` | 0.63% | 2.73%, 최대 채널 차이 105 |
| 샘플 비교 `effects` | 장면 효과 0픽셀, 물 32·27픽셀 | 효과 미리보기 0픽셀, 화면 전체 0.18%(최대 차이 92). 물 64·59픽셀(0.0083%, 0.0077%) |

Testbed 3에서 Ganesh와 채널 차이가 32를 넘는 픽셀은 화면에 따라 DPR 1에서 0.30–0.96%, 1.25에서 0.20–0.72%, 2에서 0.16–0.55%다. w7.3에서는 0.003–0.24%였다. 두 Vello 프로필의 값은 서로 같다. 라벨의 DOM 위치는 세 프로필이 같다.

글리프 검사의 결과다.

- **두 위치와 폭 변경** — 같은 레이아웃을 한 프레임의 두 곳에 그린 픽셀이 같고, 레이아웃이 알려 준 grapheme 상자마다 잉크가 있다. 폭을 64로 줄이면 shaping 한 번으로 세 줄이 되고 줄 시작의 커서가 각 줄의 왼쪽 끝에 놓인다.
- **장치 행** — 'EHEH'를 y 8.1, 8.3, 8.4에 그리면 윗변과 밑변의 행이 다음 행과 같은 양으로 채워지고(비율 1.0), 8.3과 8.4는 같은 행, 8.1은 한 행 위다.
- **다국어** — 한글과 영문은 각자의 폰트에서 나온다. 히브리 문자는 오른쪽 끝 120에서 시작하고 왼쪽에 잉크가 없다. 색 이모지 둘은 표면의 텍스처 둘로 그려진다. 결합 문자, 합자와 이모지에서 커서가 오프셋과 좌표를 오간다.
- **대체 폰트** — 폰트를 나중에 등록하면 그 문단만 다시 조판하고 미해결 글자가 0이 된다. WOFF와 WOFF2로 싼 Roboto는 TrueType 파일과 같은 폭을 낸다.
- **수명** — 손실 뒤의 표면이 저장소의 레이아웃으로 문단을 다시 그린다. 조판은 한 번, 표면에 넘긴 횟수는 표면마다 한 번이다. 문단 RGBA 업로드는 0 B이고 타일 재제출 경로는 없다.
- **거절** — 없는 문단이나 다른 세대는 `frame-scene`, 블렌드 모드가 있는 문단 paint는 `frame-unsupported`로 GPU에 가기 전에 실패한다.

**비용**

| 런타임 파일 | w7.4 직전 (ABI 6) | ABI 7 |
| --- | ---: | ---: |
| `vello-web.wasm` | 5,194,940 B (gzip 1,821,097 B) | 7,863,701 B (gzip 2,771,243 B) |
| `vello-web.mjs` | 149,865 B (gzip 24,149 B) | 157,456 B (gzip 25,338 B) |
| `THIRD_PARTY_LICENSES.txt` | 230,084 B | 256,336 B |

직전 값은 w7.5까지 든 커밋을 같은 옵션으로 따로 빌드한 것이다. 다른 폴더에서 빌드해 소스 경로 문자열만큼 압축 전 크기가 다를 수 있다. Parley, 폰트 읽기, 유니코드 분절 자료와 WOFF 해제가 2,668,761 B(gzip 950,146 B)를 더했다. wuff를 넣기 전후로는 `vello-web.wasm`이 7,556,076 B에서 7,863,491 B로 307,415 B 늘었다. WOFF2의 Brotli 해제가 대부분이다.

[`frames`](Urivf/tests/vello-apps.browser.mjs)의 메인 스레드 중앙값이다. 순서는 Ganesh / WebGPU / WebGL2이고 단위는 ms다. w7.3은 두 번째 실행, w7.4는 한 번 잰 값이다.

| 장면 | w7.3 | w7.4 | w7.4 `stage` (WebGPU / WebGL2) |
| --- | --- | --- | --- |
| Cupertino 2 홈 | 2.50 / 4.71 / 4.36 | 2.69 / 5.86 / 5.03 | 1.14 → 2.16, 1.11 → 1.98 |
| Variable Blur | 8.43 / 10.03 / 10.46 | 8.59 / 11.31 / 12.22 | 0.92 → 2.51, 0.98 → 2.59 |
| Testbed 3 홈 | 7.10 / 9.37 / 9.25 | 6.37 / 9.53 / 9.48 | 2.26 → 3.53, 2.12 → 3.52 |

글자를 타일 텍스처 대신 경로로 매 프레임 그리면서 `stage`가 0.9–1.6 ms 늘었다. 힌팅한 윤곽은 glifo가 글리프와 크기별로 보관하므로 프레임마다 다시 만들지 않는다. 위의 아틀라스는 `stage`를 w7.3 수준으로 되돌린다. Cupertino 2 홈의 WebGPU는 165 Hz 화면에서 4초 동안 그린 프레임이 세 번 실행에 616–645개에서 552–612개로 줄었다. 아틀라스를 켠 빌드도 509–624개여서 `stage` 시간만으로는 설명되지 않는다.

**남은 것**

- 글리프 아틀라스를 SDK 설정으로 내놓지 않았다. 아틀라스 장 크기를 줄였을 때의 메모리와 첫 프레임 시간을 재지 않았다.
- [통계](Urivf/sdk/src/backends/browser/render-telemetry.ts)에는 문단 수와 글리프 수만 있다. 조판 시간과 아틀라스 비용은 없다. shaping 횟수는 텍스트 서비스의 `stats`에만 있다.
- 아랍 문자, 세로쓰기, Chromium 밖의 브라우저, WebView2와 Android WebView에서 확인하지 않았다.
- 글자 감마 차이로 같은 앱의 글자가 Vello에서 조금 진하다. Ganesh와 맞출지, 그대로 둘지는 정하지 않았다.
- Cupertino 2 홈의 WebGPU에서 그린 프레임 수가 준 원인을 가려내지 못했다.
- Wasm에 skrifa가 두 버전(0.49.0, 0.50.0) 들어 있다. Parley와 glifo가 요구하는 버전이 다르다.

### w7.5 공통 WGSL 패스로 미지원 효과 추가

두 Vello 프로필에서 Urivf는 같은 WGSL 소스와 바인딩 정보를 wgpu에 넘긴다. WebGL2에 필요한 GLSL 변환은 wgpu에 맡긴다. Urivf의 셰이더 코드에서 브라우저 API를 직접 호출하지 않는다. 공통 효과는 프래그먼트 셰이더, uniform 버퍼, 입력 텍스처와 별도 렌더 타깃으로 구성한다. WebGL2에서 쓸 수 없는 컴퓨트 셰이더와 스토리지 버퍼·텍스처는 공통 경로에서 제외한다.

[지원 표](Urivf/sdk/src/backends/browser/vello/support.ts)의 `partial`과 `refused`를 출발점으로 삼는다. **지원 범위**와 **실행 경로**를 분리해 기록한다. 매개변수와 프로필에 따라 Vello 직접 처리, 추가 GPU 패스, 명시적 거절 중 하나를 택한다. **1차 필수**와 [추가 요청한 확장](#w75-확장-결과)을 구현했다. [1차 결과](#w75-결과)

| 순서 | 착수 전 제약 | 구현과 판정 |
| --- | --- | --- |
| 1차 필수 | 이미지 필터 `dilate`, `erode` 거절 | 기존 [wire](Urivf/src/ui/paint-effects-wire.ts)의 반경을 읽고 두 축의 max/min 패스를 추가한다. 반경 0, 비대칭 반경, DPR, 반투명 경계, 레이어와 배경에서 읽을 영역을 검사한다. |
| 1차 필수 | 이미지 필터 `linearToSrgb`, `srgbToLinear`, `colorMode` 거절 | sRGB 변환은 알파가 0이면 투명한 검정으로 두고, 그 외에는 RGB를 알파로 나눠 변환한 뒤 다시 알파를 곱한다. `colorMode`는 우선 지정색을 입력 위에 `srcOver`로 합성한다. 기존 색 행렬과 묶어 `compose`의 안쪽부터 실행되는지 확인한다. |
| 확장 완료 | 이미지에 적용하는 색 필터, 회전된 runtime shader paint, path 차집합 클립 | 이미지 색 처리는 텍스처 패스, 회전은 역변환한 로컬 좌표, 차집합은 클립 커버리지 마스크로 처리한다. 각각 별도 픽셀 테스트를 둔다. |
| 확장 완료 | `clear`, `src`, `srcIn`, `dstIn` 등 대상 픽셀을 지울 수 있는 합성 | 원본·대상·도형 커버리지를 구분한다. 필요하면 [단일 입력 Effect](Urivf/engine/vello-web/rust/plan.rs)와 바인딩을 확장한다. `src`로 투명색을 그리면 도형 내부만 지워지고 바깥은 보존돼야 한다. |
| 계속 거절 | WGSL 대응이 없는 GLSL·SkSL 전용 효과, 검증 전인 원근 변환과 조합 | 명령, 효과, picture 경로와 프로필을 포함해 `frame-unsupported`로 보고한다. |

- [x] [내장 효과](Urivf/src/ui/builtin-effects.ts)에 [WGSL 셰이더](Urivf/assets/shaders/)를 등록하고 [effect.rs](Urivf/engine/vello-web/rust/effect.rs)에서 필터를 패스로 변환한다. [scene.rs](Urivf/engine/vello-web/rust/scene.rs)의 거절 조건과 Rust·TS 지원 표를 테스트와 함께 바꾼다. 내장 ID 1~5와 앱 ID 16 이상을 보존하고 빈 ID부터 쓴다.
- [x] [프로그램 정의](Urivf/src/ui/webgl2-effect.ts), [로더](Urivf/engine/vello-web/src/loader.ts)와 [Rust 효과](Urivf/engine/vello-web/rust/effect.rs)에서 WGSL과 바인딩 정보만으로 Vello 프로그램을 등록할 수 있게 한다. `Program.glsl`에 의존하던 입력 텍스처 판정과 파라미터 크기 계산도 바꾼다. Rust 변경은 [w7.2](#w72-결과)에서 먼저 적용했고 프로그램 정의와 로더는 이번에 갱신했다. [기존 도구](tools/Urivf.Wgsl/)가 생성한 std140 데이터는 경계에서 WGSL 레이아웃으로 변환한다. 두 번 변환하지 않는다. wgpu의 GL 백엔드는 std140 블록을 읽으므로 그 장치에서는 변환 없이 묶는다.
- [x] [앱 효과](Urivf/src/ui/paint-effects-data.ts)는 SkSL 없이도 등록할 수 있게 한다. 기존 GLSL 전용 자산은 사용처와 WGSL 원본을 확인해 이관한다. WGSL 대응이 없는 GLSL·SkSL 전용 효과는 Vello에서만 사전에 거절한다. Ganesh가 사용하는 자산과 [기존 프레임 형식](Urivf/src/ui/paint-effects-wire.ts)은 보존한다.
- [x] 기본 blur, variable blur, 색 행렬, 확대경과 앱 셰이더를 먼저 비교하고 1차 효과를 추가한다. 바인딩 수, uniform 정렬, 텍스처 형식과 샘플링을 두 장치에서 검증한다. 효과용 좌표 변환과 GL 백엔드의 화면 출력 변환이 겹쳐 Y축이 두 번 반전되지 않게 사분면 패턴으로 검사한다.
- [x] 전체 장면을 `stage`하는 동안 지원 여부와 텍스처 한도를 검증한다. 분할 표면 중 하나라도 실패하면 전체를 `discard`하고 이전 화면을 유지한다. 성공한 경우에만 `present`한다.

#### w7.5 결과

2026-12-21 KST · **1차 필수 완료** · w7.4의 문단 이관과 w7.6의 패키지 분리는 별도 단계다.

- [공통 프로그램](Urivf/src/ui/builtin-effects.ts)에 6번 [팽창·침식](Urivf/assets/shaders/morphology.wgsl)과 7번 [색 변환·합성](Urivf/assets/shaders/color_filter.wgsl)을 추가했다. 기존 내장 1~5, 앱 시작 ID 16과 프레임 레코드 형식은 유지했다. [지원 표](Urivf/sdk/src/backends/browser/vello/support.ts)의 `velloImageFilterSupport`는 허용 범위를, `velloImageFilterExecution`은 허용된 경우의 실행 경로를 표시한다.
- [효과 해석](Urivf/engine/vello-web/rust/effect.rs)은 기기 배율을 곱한 반경을 축마다 반올림한다. 0인 축은 건너뛰고 나머지는 가로, 세로 순으로 정수 텍셀의 채널별 최댓값 또는 최솟값을 구한다. 입력 밖은 투명 검정이다. [장면](Urivf/engine/vello-web/rust/scene.rs)과 [플래너](Urivf/engine/vello-web/rust/plan.rs)는 합성 순서대로 각 축의 읽기 범위를 더한다. 레이어는 투명한 별도 타깃에서, 배경은 먼저 그린 내용에서 읽고 바깥 클립과 레이어 알파는 마지막에 적용한다.
- `linearToSrgb`와 `srgbToLinear`는 알파가 0이면 투명 검정, 그 외에는 알파로 나눈 RGB를 변환한 뒤 다시 알파를 곱한다. `colorMode`는 지정색을 입력 위에 `srcOver`로 합성한다. 색 행렬, 경계 없는 blur, 위 필터의 `compose`는 안쪽부터 실행한다.
- [앱 효과](Urivf/src/ui/webgl2-effect.ts)는 기존 `effect.json` 또는 WGSL과 바인딩을 담은 `WgslEffectAsset`을 받는다. `ImageFilter.shader({ effect, uniforms }, { bounds })`, `new RuntimeShader(effect, uniforms)`와 바이트 입력의 `ImageFilter.webGL2Backdrop`에 SkSL 없이 등록할 수 있다. Vello에 넘기는 프로그램에는 GLSL 원문이 없다. 각 표면은 등록할 때 WGSL 진입점, 사용 중인 바인딩과 블록 크기를 확인한다. WebGPU에서만 std140을 WGSL 배치로 한 번 변환한다. GL은 std140 그대로 사용한다. Ganesh의 기존 SkSL·GLSL 인라인 경로는 유지했다.
- [표면](Urivf/engine/vello-web/rust/web.rs)은 새 `stage`를 시작할 때 이전 계획을 지우고 중간 텍스처 크기를 검사한다. [SDK](Urivf/sdk/src/backends/browser/vello/display.ts)는 일부 표면의 준비가 실패하면 분할 프레임 전체를 폐기한다. 배경으로 재제출하지 않는다. 이 보장은 `present` 전까지다. 이미 표시를 시작한 뒤 장치를 잃는 경우는 기존 복구 절차를 따른다.
- **제약** — 공통 효과는 회전·반전이 없는 양의 균일 배율에서 지원한다. `colorMode`의 다른 블렌드, 원근 변환, WGSL이 없는 프로그램은 명시적으로 거절한다. 이 제약은 레이어·배경의 이미지 필터 기준이다. 이후 추가한 이미지 paint와 런타임 셰이더의 범위는 아래에 따로 기록한다. WebView2와 Android WebView는 이번에 별도로 실행하지 않았다.

**검증** · Windows, AMD Radeon 780M, Chromium headless. 두 샘플의 최종 빌드에 들어간 Vello Wasm과 JS는 SDK 출력과 SHA-256이 각각 같다. 저장소의 `effect.json` 10개에는 모두 WGSL이 있어 별도로 이관할 GLSL 전용 샘플은 없었다.

| 검사 | 결과 |
| --- | --- |
| Vello crate, 코어·SDK | Rust 78개, Node 168개 통과. [프레임](Urivf/tests/vello-wire.test.mjs)에서 입력 48 B가 그대로 전달되고 WebGPU용 레이아웃이 24 B인 probe, 기존 Ganesh 인라인 소스 보존을 확인했다. |
| [렌더러 시작](Urivf/tests/render-backends.browser.mjs) | 텍스트 없는 Vello 뷰에서 CanvasKit 요청 0건, Ganesh에서 Vello 요청 0건. 한 API를 차단해도 다른 API를 지정한 뷰는 열렸다. |
| [GPU 표면](Urivf/tests/vello-surfaces.browser.mjs) | WebGPU·WebGL2 모두 기존 blur, 가변 blur, 색 행렬, 확대경, 사분면과 앱 셰이더 통과. 새 필터의 채널 오차 2 초과 0픽셀. 7×7의 한 픽셀이 반경 (2, 1)로 중앙 5×3만 채우고 침식 후 복원됐다. 반경 0은 0패스, DPR 2, 입력 경계, 채널별 최댓값, 클립 밖 읽기, 반투명 합성과 순서를 검사했다. 일반 필터 제출 중 WebGPU `copyTextureToBuffer`와 GL `readPixels`는 각 0회였다. |
| 캡처와 실패 | 팽창을 포함한 동기·비동기 캡처의 픽셀, 재표시, 이동, PNG 왕복과 전경 재생 통과. 잘못된 바인딩·크기·진입점은 `program-invalid`, 미지원 색 합성과 SkSL·GLSL 전용 효과는 `frame-unsupported`였다. 중첩 picture 경로와 이전 화면 유지를 확인했다. [표시 테스트](Urivf/tests/vello-display.test.mjs)에서 마지막 전경이 실패하면 세 표면이 모두 폐기하고 제출하지 않았다. |
| [샘플 effects](Urivf/tests/vello-apps.browser.mjs) | Ganesh 대비 RGB 채널 차이 32 초과 기준으로 Testbed 3 장면 효과는 두 프로필 모두 0픽셀(최대 차이 12), Shallow Water는 WebGPU 32픽셀(0.0042%), WebGL2 27픽셀(0.0035%). 플랫폼 뷰 입력과 구명환 드래그 통과. |

GPU 강제 종료 시 캡처 버퍼의 매핑 실패가 장치 손실 알림보다 먼저 오는 경우가 있었다. SDK가 다음 GPU 폴링에서 손실 여부를 확인하고, 장치가 살아 있으면 원래 읽기 오류를 전달하도록 했다. 두 순서를 단위 테스트로 구분했고 기존 표면 검사의 허용 조건은 유지했다.

#### w7.5 확장 결과

2026-12-21 KST · **추가 요청 4개 구현** · 두 Vello 프로필은 같은 [장면](Urivf/engine/vello-web/rust/scene.rs), [패스 계획](Urivf/engine/vello-web/rust/plan.rs)과 [wgpu 실행기](Urivf/engine/vello-web/rust/passes.rs)를 사용한다. 프레임 형식과 기존 효과 ID는 그대로다.

| 항목 | 처리 방식 | [GPU 픽셀 검사](Urivf/tests/vello-surfaces.page.mjs) |
| --- | --- | --- |
| 이미지 색 필터 | `drawImageRect`, `drawImageNine`, `ImageShader`가 참조하는 이미지에 알파, 색 필터, 색 반전을 순서대로 적용한다. 일반 tint는 Vello가 오프스크린 텍스처에 합성한다. 파괴적 tint, 색 행렬과 감마는 WGSL을 사용한다. 원본 이미지는 그대로 두고 nine-patch는 필터 결과 한 장을 나눠 쓴다. | 반투명 픽셀의 위치와 감마, 색 행렬, `srcIn` tint와 알파, 이미지 셰이더 반전 및 `screen` tint 뒤 `src` 합성 |
| 회전한 런타임 셰이더 paint | 보이는 영역을 역변환해 로컬 축으로 렌더링하고, 원래 변환으로 텍스처를 도형에 매핑한다. | 45°·90°로 회전한 사분면 색과 바깥 투명 영역 |
| 경로 차집합 클립 | 단순 도형과 `evenOdd`는 바깥 윤곽을 추가한다. 일반 `nonZero`는 원래 winding으로 커버리지 마스크를 만든다. 배경을 읽을 때와 클립을 닫을 때 제외 영역을 저장한 픽셀로 복원한다. | 같은 방향으로 겹친 두 윤곽의 채움 규칙 차이, 클립 복원, 반투명 레이어 안의 삼각형 차집합과 배경 팽창 |
| 파괴적 합성 | `clear`, `src`, `srcIn`, `dstIn`, `srcOut`, `dstATop`, `modulate`를 지원한다. `Pass::Composite`가 기존 화면, 색을 그린 텍스처, 흰색으로 그린 커버리지를 읽고 다른 텍스처에 쓴다. 색에 이미 곱한 커버리지는 다시 곱하지 않는다. | 알파가 다른 원본과 대상, 투명한 `src`, 외곽선 내부 보존, 반 픽셀 경계, 사각형 클립, 후속 투명도 지정 clear, 경계가 있는 레이어 복원 |

**검증** — Rust 81개, Node 168개 통과. Windows의 Chromium에서 WebGPU·WebGL2 모두 추가 사례의 채널별 오차 2 초과 0픽셀, 일반 필터 제출 중 GPU 픽셀 읽기 0회였다. [렌더러 시작 검사](Urivf/tests/render-backends.browser.mjs)도 통과했다. 기존 거절 검사는 이제 지원하는 `clear` 대신 WGSL 없는 셰이더를 사용한다.

[샘플 비교](Urivf/tests/vello-apps.browser.mjs)도 두 앱을 다시 빌드한 뒤 통과했다. SDK와 두 앱의 Vello Wasm·JS 해시가 각각 같았다. Ganesh 대비 RGB 채널 차이 32를 넘은 픽셀은 Testbed 3 장면 효과에서 양쪽 모두 0개(최대 차이 12), Shallow Water에서 WebGPU 32개·WebGL2 27개로 1차 결과와 같다.

**남은 제약** — 파괴적 합성과 blur 마스크의 조합, 런타임 셰이더 paint에 직접 붙는 색 필터, 원근 변환, 역행렬이 없는 셰이더 변환은 지원하지 않는다. 파괴적 합성과 일반 차집합 경로에는 중간 GPU 텍스처가 필요하다. 이번 검사는 픽셀과 자원 수명을 확인했으며 대형 장면의 메모리·프레임 비용, WebView2 및 Android WebView는 별도로 측정하지 않았다.

### w7.6 프로필별 패키지와 런타임 공급

- [x] 차용 모듈을 삭제한다. Vello 백엔드 폴더에서 `@urivf/skia-web`으로 가는 import가 동적 import를 포함해 하나도 없는지 w7.1의 경계 테스트로 확인한다. `borrowed.ts`와 그 빌드 출력을 지웠고, 선택 단계가 Vello 선택에 CanvasKit을 붙이던 코드도 지웠다. [경계 테스트](Urivf/tests/render-import-boundary.test.mjs)는 외부 패키지로 가는 동적 import와 소스의 타입 import까지 본다.
- [x] `canvaskit-wasm`은 Ganesh 패키지인 `@urivf/skia-web`만 직접 참조한다. `@urivf/sdk`의 렌더러 peer 의존성을 선택 사항으로 바꾸고 공개 타입, CLI 템플릿, 앱 의존성과 lockfile을 프로필에 맞춘다. [SDK 빌드](Urivf/eng/build-sdk.mjs)와 [샘플 공급](Urivf/eng/prepare-sample.mjs)에 Vello만 준비하는 경로를 둔다. 전체 개발용 워크스페이스에 설치된 Skia가 누락된 의존성을 가리지 않도록 격리된 앱에서 검사한다. **SDK 빌드는 그대로 두 백엔드를 컴파일한다.** 나머지는 [결과](#w76-결과)에 적었다.
- [x] [runner](Urivf/sdk/tooling/vite/src/runner.mjs), [런타임 계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs), [release](Urivf/sdk/tooling/vite/src/release.mjs)가 프로필별로 필요한 패키지만 resolve하고 파일·라이선스·빌드 ID·해시를 생성하고 검증하게 한다. Vello manifest에 Parley 버전을 기록하고 wgpu의 GL 백엔드까지 포함한 의존성으로 라이선스와 빌드 입력 해시를 갱신한다. 라이선스 목록과 빌드 입력 해시는 이미 wgpu의 GL 백엔드(glow, naga)를 포함하고 있었다. 빌드가 이 링크를 확인하도록 했다.
- [x] Ganesh 프로필을 선언하거나 기본값으로 사용하면 기존 `@urivf/skia-web`, CanvasKit 런타임, worker, manifest, 라이선스와 무결성 검사를 유지한다. Vello 전용 빌드에서는 Ganesh worker·청크, `runtime/native-manifest.json`, `canvaskit.js`, `canvaskit.wasm`을 제외한다. [서비스 워커](Urivf/sdk/tooling/vite/src/service-worker.mjs)는 공통 파일과 배포물에 포함된 런타임 파일을 검증하고 캐시한다. 하위 base URL, 앱 업데이트와 오프라인 재실행을 확인한다. 서비스 워커는 고치지 않았다. 배포물의 목록을 그대로 캐시하므로 프로필에 따라 캐시 대상이 바뀐다.
- [x] **Tauri** — 먼저 네이티브 뷰를 쓰지 않는 Vello 전용 앱의 번들과 Cargo 의존 트리를 검사한다. OS 컨트롤을 쓰는 앱은 [호스트 생성](Urivf/sdk/tooling/cli/src/tauri-host.mjs)과 전경 공급을 렌더러별로 분리한다. Vello 쪽은 동일한 전경 명령을 독립적으로 렌더링하고 OS 합성·입력까지 검증한 플랫폼만 독립 지원으로 표시한다. 대체 전경이 없는 조합은 빌드 단계에서 이유를 알린다. **Vello 전경을 그리는 플랫폼은 아직 없다.** Vello 프로필만 선언하고 OS 컨트롤을 쓰는 앱은 `doctor`, `prepare`, `build`가 이유를 알리며 멈춘다.

#### w7.6 결과

2026-12-21 KST · Vello 프로필만 선언한 앱은 CanvasKit과 Skia 패키지 없이 설치·빌드·실행된다. Ganesh만 선언한 앱에는 Vello가 들어가지 않는다. 앞 단계와 같은 기기(Windows 11, AMD Radeon 780M)의 Chromium headless와 WebView2에서 확인했다. Android WebView와 다른 브라우저에서는 확인하지 않았다.

| 단계 | 앱이 선언한 프로필에 따라 하는 일 |
| --- | --- |
| [계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs) | 프로필별 렌더러와 렌더러별 npm 패키지를 표로 둔다. SDK의 프로필 표와 같은지 [테스트](Urivf/tests/render-supply.test.mjs)가 본다. |
| [공급](Urivf/sdk/tooling/cli/src/supply-runner.mjs) · [샘플 공급](Urivf/eng/prepare-sample.mjs) · [템플릿](Urivf/sdk/tooling/cli/src/create-app.mjs) | 선언한 렌더러의 패키지만 넣고 다른 것은 의존성과 lockfile에서 뺀다. 샘플 공급은 그 패키지만 묶고 그 런타임만 검사한다. `urivf create --render-profiles`가 프로필과 렌더러 패키지를 함께 정한다. |
| [runner](Urivf/sdk/tooling/vite/src/runner.mjs) | 선언한 렌더러 패키지만 resolve하고 그 런타임만 읽어 배포 파일에 넣는다. CanvasKit 파일과 라이선스는 Ganesh를 선언했을 때만이다. |
| [Vite 설정](Urivf/sdk/tooling/vite/src/config.mjs) | SDK에서 두 백엔드를 이름으로 부르는 곳은 [render-backends.ts](Urivf/sdk/src/backends/browser/render-backends.ts)의 동적 import 둘뿐이다. 선언하지 않은 렌더러 쪽 import를 거절하는 Promise로 바꿔 그 백엔드가 모듈 그래프에 들어오지 않는다. 선언하지 않은 렌더러 패키지를 가져오면 빌드가 실패한다. |
| [release](Urivf/sdk/tooling/vite/src/release.mjs) | 번들 입력에 선언하지 않은 렌더러의 패키지나 SDK 백엔드 모듈이 있으면 실패한다. `build.json`의 `canvasKit`은 Ganesh 빌드에만 있다. 검증은 CanvasKit 파일·라이선스·워커가 Ganesh 빌드에만, Vello 파일·라이선스가 Vello 빌드에만 있는지 본다. |
| [Tauri 호스트](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [기능 패키지](Urivf/sdk/tooling/contracts/src/feature-packages.mjs) | 네이티브 전경 `@urivf/skia-foreground`는 Ganesh를 선언한 앱에만 공급한다. Vello만 선언하고 OS 컨트롤을 쓰면 호스트를 만들기 전에 이유를 알리고 멈춘다. |

**계획과 달라진 점**

- **SDK 빌드는 두 백엔드를 그대로 컴파일한다.** SDK 패키지 하나가 두 백엔드를 선택적 peer로 갖고, Ganesh 백엔드의 타입이 `@urivf/skia-web`에서 온다. 그래서 "Vello만 준비하는 경로"는 샘플 공급과 앱 공급에 두었다. 앱에 들어가는 것은 선언한 렌더러뿐이다.
- **`@urivf/widget-test`를 고쳤다.** CLI 템플릿이 개발 의존성으로 넣는 이 패키지가 `canvaskit-wasm`과 `@urivf/skia-web`을 요구해서, 격리된 앱의 첫 설치가 실패했다. 이제 두 렌더러를 선택적 peer로 두고 설치된 쪽으로 텍스트를 조판한다. Skia가 없으면 Vello 모듈을 Node에서 시작해 Parley로 조판한다. 이를 위해 SDK에 공개 진입점 `@urivf/sdk/testing/vello-backend`를 더했다.
- **`canvaskit-wasm`의 타입은 `@urivf/skia-web/library`가 다시 내보낸다.** SDK의 Ganesh 백엔드가 이 경로로 가져온다.
- **Vello 런타임 manifest에 `engine.parley`를 더했다.** 로더와 계약이 이 값을 요구한다. 모듈의 바이트는 변하지 않았다(`vello-web.wasm` `70a7ecd8…c630e148`).
- **Vello 모듈 빌드가 링크 결과를 검사한다.** `vello_gpu`, `wgpu`, `wgpu-hal`, `glow`, `naga`, `parley`가 없거나 `vello_cpu`·Skia crate가 있으면 실패한다.
- 통계의 `borrowedServices`는 남겼다. 두 백엔드 모두 빈 목록이다.

**미지원 조합**

- **Vello 전용 앱 × Tauri OS 컨트롤.** 위에 적은 대로 빌드 단계에서 거절한다. Ganesh를 함께 선언한 앱은 전과 같다.
- **CLI 템플릿의 전체 화면.** 디자인 두 개를 고른 기본 템플릿의 첫 화면에 원근 변환이 있어, Vello 프로필로 열면 `frame-unsupported`로 멈춘다. w7.5에서 남긴 제약이다. 디자인 하나를 고른 템플릿은 그려진다.

**검사**

| 검사 | 결과 |
| --- | --- |
| `node --test "Urivf/tests/*.test.mjs"` | 173개 통과. [경계](Urivf/tests/render-import-boundary.test.mjs) 2개, [공급](Urivf/tests/render-supply.test.mjs) 5개를 더했다. 프로필 선택 테스트 두 곳은 Vello 선택에 CanvasKit이 없다는 기대값으로 바꿨다. |
| `node --test "Urivf/sdk/tests/*.test.mjs"` · Material·Cupertino 위젯 테스트 | 11개, 27개 통과. 위젯 테스트는 CanvasKit 경로를 쓴다. |
| [렌더러별 시작](Urivf/tests/render-backends.browser.mjs) · [GPU 표면](Urivf/tests/vello-surfaces.browser.mjs) | 통과 |
| 샘플 비교 `paths`, `testbed`, `panels`, `effects`, `cupertino` | 네 샘플을 다시 공급·빌드한 뒤 통과. 샘플은 세 프로필을 모두 선언하므로 배포물이 전과 같은 구성이다. |

격리된 앱은 저장소 밖(임시 폴더)에서 `npm run pack:sdk`의 묶음으로 만들었다. Vello 앱의 묶음에서는 `urivf-skia-web`과 `urivf-skia-foreground`를 지웠다. 모두 `--no-backend` 웹 앱이고 Tauri 앱만 템플릿의 Rust 백엔드를 썼다.

| 앱 | 설치 | 빌드 | 실행 |
| --- | --- | --- | --- |
| `vello-webgpu`, `vello-webgl2`, 두 Vello 프로필 | `node_modules`에 Skia·CanvasKit 없음. lockfile에는 SDK와 위젯 테스트의 선택적 peer 선언만 남는다. 웹 대상 Cargo lock 29개 crate에 Skia 없음. 템플릿의 위젯 테스트와 글자를 조판하는 테스트가 CanvasKit 없이 Vello로 통과했다. | release와 debug 통과. 배포물에 `runtime/vello/` 세 파일만 있고 CanvasKit 파일·라이선스·`native-manifest.json`·렌더 워커가 없다. `build.json`에 `canvasKit`이 없다. | CanvasKit·Skia·Ganesh 경로 요청을 가로채 시도 0건. 첫 화면에서 글자를 그렸다. WebGPU 프로필은 `webgpu`만, WebGL2 프로필은 `webgl2`만 요청했다. 서비스 워커가 144개 파일을 캐시하고 CanvasKit은 없었다. 서버를 끄고 오프라인으로 다시 열었고, 버전을 올려 다시 빌드한 뒤 탭을 닫고 열자 새 버전이 떴다. 두 프로필 앱은 `/demo/` 아래에서 기본값과 `?profile=vello-webgl2`로 같은 검사를 했다. dev 서버도 시도 0건으로 그렸다. |
| Ganesh(설정 생략) | `@urivf/vello-web` 없음 | CanvasKit, worker, manifest, 라이선스가 있고 Vello 파일이 없다. | `direct`, `auto`, `worker-transfer`로 그렸고 Vello 요청 0건. `auto`와 `worker-transfer`는 렌더 워커를 받았다. |
| Tauri Windows, 두 Vello 프로필, OS 컨트롤 없음 | 호스트 Cargo lock 428개 crate와 `cargo tree`에 Skia 없음 | 네이티브 프런트엔드에 Vello 런타임만 있다. 설치 파일까지 빌드했다. | WebView2에서 글자를 그렸다. 받은 렌더러 파일은 Vello 세 개뿐이다. |
| 같은 앱에 `windowsPlatformViews` 추가 | `urivf supply`가 `@urivf/skia-foreground`를 넣지 않는다. | `prepare`, `build`가 이유를 알리고 멈추고, `doctor`는 `backend` 검사에 같은 이유를 적는다. | — |

**전송량** — 같은 Material 템플릿 앱(디자인 하나)의 배포물이다. 폰트 자산 15.8 MB는 양쪽이 같다. 압축은 gzip 9다.

| 항목 | Vello 전용 | Ganesh 전용 |
| --- | ---: | ---: |
| 렌더러 런타임 | 8,021,555 B (gzip 2,815,490 B) | 7,438,799 B (gzip 2,998,500 B) |
| 렌더 워커 | 없음 | 195,053 B (gzip 59,576 B) |
| JS 청크 | 5,597,170 B (gzip 1,163,670 B) | 5,614,371 B (gzip 1,172,931 B) |
| 배포물 전체 | 145개 파일, 31,277,741 B (gzip 14,583,508 B) | 153개 파일, 30,664,712 B (gzip 14,817,375 B) |

각 빌드에는 선언한 렌더러의 백엔드 청크만 있다. Vello 런타임은 압축 전에는 CanvasKit보다 0.58 MB 크고 gzip으로는 0.18 MB 작다.

**남은 것**

- Vello로 OS 컨트롤 위의 전경을 그리는 플랫폼이 없다.
- Android WebView, macOS·Linux·iOS의 Tauri에서 Vello 전용 앱을 실행하지 않았다.
- 디자인 두 개 템플릿의 원근 변환을 Vello가 그리지 못한다.
- 첫 렌더링과 스크롤의 Wasm·GPU 메모리, 프레임 시간 전후 비교는 이번에 다시 재지 않았다.

## 인수 기준

**w7.1부터 w7.6까지의 Web 항목을 구현하고 아래 검사를 통과하면 Web 작업을 완료한다.** 두 프로필 모두 wgpu로 실행한 결과가 필요하다. 기존 WebGL2 전용 렌더러의 성공은 이관 결과에 포함하지 않는다. Tauri는 OS와 네이티브 뷰 사용 여부별로 결과를 따로 기록한다.

| 검사 | 통과 조건 |
| --- | --- |
| 렌더러 경계 | SDK 앱 시작 모듈의 정적 import가 `@urivf/skia-web`, `canvaskit-wasm`, `@urivf/vello-web`과 두 백엔드 폴더에 닿지 않는다. Vello 백엔드 폴더에는 Skia 패키지로 가는 import가 없고 통계의 차용 목록이 비어 있다. w7.1을 마친 시점에 세 프로필의 기존 테스트와 샘플 비교 결과가 변경 전과 같았다는 [기록](#w71-결과)을 남긴다. |
| Vello 전용 빌드 | 깨끗한 환경에서 WebGPU 단독, WebGL2 단독, Vello 두 프로필 구성을 각각 설치·빌드한다. 앱의 npm·대상별 Cargo 의존 트리, 번들 입력과 배포물에 Skia·CanvasKit이 없고 Vello 런타임에 `vello_cpu`가 링크되지 않는다. dev와 release 모두 통과한다. |
| 백엔드 선택 | 두 API가 있는 브라우저에서 각 프로필의 요청값과 실제 wgpu 어댑터를 대조한다. WebGPU를 끄면 `vello-webgl2`는 동작하고 `vello-webgpu`는 원인을 보고한다. WebGL2를 차단하면 반대로 동작한다. |
| Vello 공통 실행기 | Wasm 대상 기능 트리와 실행 기록에서 두 프로필 모두 `vello_gpu::Renderer`와 wgpu를 사용한다. Vello 전용 GL 실행기와 직접 GL 셰이더 컴파일 경로가 없다. |
| 표면과 복구 | 알파 0·0.5·1, 부분 화면, 플랫폼 뷰 전경, DPR 변경과 리사이즈를 최종 합성까지 비교한다. WebGPU 장치 손실과 WebGL2 컨텍스트 손실을 각각 유발한다. 복구 후에도 선택한 백엔드가 같고 종료 시 미반납·중복 반납이 각각 0건이다. |
| Vello 전용 앱 실행 | 새 브라우저 컨텍스트에서 CanvasKit manifest·JS·WASM 요청을 가로채 실패시키고 **시도 횟수도 0건**임을 확인한다. 첫 화면, 편집, 캡처, 대화창, 장치 복구와 서비스 워커 설치까지 관찰한다. |
| 글리프 직접 그리기 | 두 Vello 프로필에서 한글과 영문을 실제로 그린 프레임에 글리프 묶음이 기록된다. 문단 RGBA 업로드는 0 B, 타일 부족에 따른 재제출은 0회다. 글리프 아틀라스 업로드는 따로 센다. |
| 문단 재사용 | 같은 문단을 이동·스크롤하면 레이아웃을 재사용한다. 폭 변경과 대체 폰트 등록 후에는 줄바꿈, 선택 영역과 커서가 새 레이아웃에 일치한다. 오래된 세대의 문단 참조는 거절한다. |
| 효과 | DPR 1에서 7×7 투명 이미지의 중앙 한 픽셀을 불투명하게 둔다. 반경 (2, 1)로 팽창하면 중앙 5×3만 채워지고, 같은 반경으로 침식하면 원본이 돌아온다. 1차 색 필터는 투명·반투명 픽셀 및 합성 순서를 검증한다. 두 프로필에서 동일한 WGSL 프로그램이 wgpu에 제출되고 일반 프레임에서 GPU 픽셀을 CPU로 읽는 횟수가 0회인지 확인한다. |
| 자원과 입력 | 고정 폰트로 한글 조합·영문·RTL·이모지·대체 폰트, 선택과 커서 왕복을 확인한다. 정적·애니메이션 이미지, 중첩 picture와 캡처 후 다시 그린 픽셀을 비교한다. 반복 열기·닫기 후 살아 있는 자원 수가 원래 수준으로 돌아온다. |
| 캡처 | 글리프와 새 필터가 함께 있는 카드를 `toImage`와 `toImageSync`로 캡처한다. 원본을 폐기하고 다시 그린 결과와 비동기로 읽은 픽셀을 비교한다. |
| 실패 | 잘못된 해시, 누락된 런타임, 어댑터 부재, SkSL 전용 효과를 각각 주입한다. 원인이 구분되고 다른 프로필을 시작하지 않는다. 잘못된 프레임은 이전 화면을 훼손하지 않는다. |
| CanvasKit 호환성 | 설정을 생략한 기존 앱과 Ganesh 단독 앱에서 `direct`, `auto`, `worker-transfer`, `worker-shared`를 검사한다. Vello 런타임 요청은 0건이어야 한다. 문단·이미지·캡처와 기존 SkSL 효과를 포함해 [work6](work6.md)의 화면·입력 검사 한도를 유지한다. |
| 렌더러 선택 | 명시한 프로필이 있으면 해당 프로필을, 없으면 앱 기본값을 사용한다. 빌드에 없는 프로필을 URL·SDK 옵션으로 요청하면 런타임 요청 전에 실패한다. `ganesh-webgl2`는 `skia-ganesh`, `vello-webgl2`는 `vello-gpu`로 보고된다. |
| 성능 | [통계](Urivf/sdk/src/backends/browser/render-telemetry.ts)에 조판 횟수·시간, 글리프 수와 아틀라스 비용을 기록한다. 같은 화면의 첫 렌더링과 반복 스크롤에서 초기 전송량, Wasm·GPU 메모리, 프레임 시간과 패스 수를 전후 비교한다. |

### 테스트 변경과 재현

[프로필 선택](Urivf/tests/render-profiles.test.mjs), [프레임 호환성](Urivf/tests/vello-wire.test.mjs), [표시·해제](Urivf/tests/vello-display.test.mjs), [GPU 표면](Urivf/tests/vello-surfaces.browser.mjs)을 확장한다. [기존 CanvasKit 자원 테스트](Urivf/tests/web-resource-service.test.mjs)는 유지한다. 공통 사례는 Vello 전용 테스트에서도 CanvasKit 없이 실행한다.

w7.1에서 SDK의 import 경계 테스트와 두 백엔드에 함께 실행하는 계약 테스트를 추가한다. 백엔드 폴더로 옮긴 모듈을 가져오는 기존 테스트는 경로만 바꾼다. 계약 테스트는 단계마다 Vello 쪽 구현을 차용에서 실제 구현으로 바꿔 같은 사례를 다시 통과시킨다.

[샘플 비교](Urivf/tests/vello-apps.browser.mjs)는 기존 샘플의 프로필 구성을 유지한다. 렌더러별 독립성 검사는 단독 빌드에서 다른 렌더러의 요청을 차단하고 시도 횟수를 확인한다. [표면 테스트 페이지](Urivf/tests/vello-surfaces.page.mjs)는 실제 어댑터 정보를 반환하고 기존 문단 타일 요청 검사는 글리프 직접 그리기 검사로 교체한다. 기존 픽셀 비교의 채널별 최대 차이 2와 효과별 판정은 유지한다. 레이아웃 테스트는 고정 폰트를 사용하고, GPU 테스트는 글리프 아틀라스를 켠 빌드와 끈 빌드에서 각각 첫 프레임과 반복 그리기를 비교한다.

이관 비용은 같은 장면·폰트·빌드 옵션에서 기존 전용 WebGL2 빌드와 wgpu WebGL2 빌드를 비교한다. 공통 Wasm을 쓰는 WebGPU 단독 앱에서도 압축 전후 크기, 초기 전송량과 첫 프레임 시간을 잰다. Parley 전환 전후 수치는 별도로 남겨 GPU 백엔드 변경 비용과 구분한다.

[work6의 절차](work6.md#재현)로 SDK와 샘플을 빌드한 뒤 저장소 루트에서 실행할 기존 회귀 검사 예시다. 단독 빌드와 요청 차단 검사는 위 계획에 따라 추가한다.

```powershell
cargo tree --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target wasm32-unknown-unknown -e features
cargo test --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/render-profiles.test.mjs Urivf/tests/vello-wire.test.mjs Urivf/tests/vello-display.test.mjs
node --test Urivf/tests/render-import-boundary.test.mjs Urivf/tests/render-backend-contract.test.mjs
node Urivf/tests/render-backends.browser.mjs
node Urivf/tests/vello-surfaces.browser.mjs
node Urivf/tests/vello-apps.browser.mjs paths
node Urivf/tests/vello-apps.browser.mjs paths ganesh  # Testbed 3을 Ganesh 단독으로 빌드했을 때
node Urivf/tests/vello-apps.browser.mjs effects
node Urivf/tests/vello-apps.browser.mjs frames home
```

구현 결과와 미지원 조합은 이 문서와 [프로젝트 안내](README.ko.md), [엔진 안내](Urivf/engine/vello-web/README.ko.md), [CLI 안내](Urivf/sdk/tooling/cli/README.md)에 반영한다. 기본 프로필 변경, Ganesh의 wgpu 이관, Vello worker와 상류 포크는 이번 범위에서 제외한다.

## 부록

### work6 직후의 배경 효과 측정

아래는 [기존 work7](https://github.com/Dynaruid/UrivfLab/blob/6ae96fcdbd80817363056d6fd8dfe23be86ff712/work7.md)에 기록된 **이관 전 측정값**이다. 당시 WebGPU는 wgpu, WebGL2는 전용 `WebGlRenderer`를 사용했고 두 프로필 모두 CanvasKit에서 자원을 받았다. 아래 수치는 새 wgpu WebGL2 경로의 성능을 나타내지 않는다. 효과를 생략한 실험은 화면이 달라지므로 비용을 추정하는 데만 쓴다.

Windows 11, AMD Radeon 780M, Chromium 156 headless, 1280×800, DPR 2, direct. 대상은 [work6 커밋](https://github.com/Dynaruid/UrivfLab/commit/f588881483811cca3e4113b1b3c602255ac44a3d)의 빌드다.

- 메인 스레드 시간과 그린 프레임은 work6과 같은 방법이다. 4초 예열 뒤 4초를 쟀다. 값은 스위트의 3회 중앙값이 아니라 임시 스크립트로 2회씩 잰 값이다.
- **GPU 사용률**은 Windows 성능 카운터 `\GPU Engine(*engtype_3D)\Utilization Percentage`를 스크롤 중 1초 간격으로 6번 읽어 모든 프로세스를 더한 값이다. 브라우저의 합성 비용이 들어 있고, 표에는 6번의 가운데 값을 적었다. 측정 중 CPU 클럭 수준(`% Processor Performance`)은 세 프로필 모두 약 102%로 같았다.
- **호출 수**는 페이지에서 `GPUCommandEncoder`, `GPUDevice`, `GPUQueue`, `WebGL2RenderingContext`의 메서드를 감싸 세고 그린 프레임 수로 나눴다.
- 실험 빌드 세 개는 소스를 임시로 고쳐 저장소 밖에서 빌드하고 work6의 방법대로 `runtime/vello/` 자리에 대신 제공했다. 소스는 되돌렸다. 스크립트도 저장소 밖 임시 파일이다.

Cupertino 2 홈 스크롤에서 rAF 간격은 6.06 ms였다. WebGL2는 framebuffer 바인딩 횟수를 셌으므로 WebGPU 렌더 패스 수와 직접 비교하지 않는다.

| 프로필 | 메인 스레드 ms/프레임 | 그린 프레임 / rAF | GPU 사용률 | 렌더 패스 또는 바인딩/프레임 |
| --- | ---: | --- | ---: | ---: |
| Ganesh WebGL2 | 2.4 | 670 / 670 | 30% | 해당 없음 |
| Vello WebGPU, 효과 켬 | 4.4 | 623–629 / 663–668 | 74% | 23.1 |
| Vello WebGPU, 효과 없음 | 3.0 | 661–665 / 667–669 | 51% | 1 |
| Vello WebGL2, 효과 켬 | 3.1 | 653–654 / 669 | 71% | framebuffer 바인딩 30.2 |
| Vello WebGL2, 효과 없음 | 2.6 | 667 / 667, 670 / 670 | 34% | framebuffer 바인딩 4 |

### 배경 효과가 프레임에 더하는 것

홈 화면의 배경 효과는 [하단 탭 막대](packages/cupertino/src/bottom-tab-bar.ts) 하나다. [planner](Urivf/engine/vello-web/rust/plan.rs)는 효과 앞에서 프레임을 자른다. 그때까지의 장면을 프레임 크기 텍스처에 그리고, 효과가 읽는 영역을 복사해 효과 프로그램을 돌린 뒤, 다음 부분을 그 텍스처를 다시 그리는 것으로 시작해 효과 결과를 얹는다.

| 프레임당 호출, Vello WebGPU | 효과 켬 | 효과 없음 |
| --- | ---: | ---: |
| `beginRenderPass` | 23.1 | 1 |
| `draw` | 44.6 | 24 |
| `createBindGroup` | 35.1 | 24 |
| `createBuffer` | 19.0 | 0 |
| `createCommandEncoder` | 7.3 | 1 |
| `getMappedRange` / `unmap` | 13.7 | 1 |
| `queue.submit` | 2.6 | 1 |

- 명령 인코더 7.3개는 장면 2개와 캡처 1개, 효과 패스 약 4.3개다. 차이로 추정하면 두 Vello 장면에 렌더 패스 약 18개가 남는다. 효과가 없는 장면은 1개다.
- **원인 후보는 합성이다.** 경로 clip을 사각형으로 바꿔도 패스 수와 GPU 사용률은 같았다. WASM 시간만 WebGPU 1.47 → 1.25 ms, WebGL2 1.18 → 1.05 ms로 줄었다. planner가 효과 자리를 `DestOut`으로 비우고 결과를 `Plus`로 더할 때 필요한 복사·합성 패스를 따로 세어야 한다. 프로파일에 `blend_pass`와 `encode_copy_pass`가 보인 것만으로 원인을 확정할 수 없다.
- `createBuffer` 19개에는 우리 효과 패스가 패스마다 만드는 uniform buffer와 `vello_gpu`의 blend·copy 패스가 만드는 buffer가 섞여 있다. 나누어 세지 않았다.
- WebGL2도 같은 모양이다. framebuffer 바인딩 30.2 → 4, `drawElementsInstanced` 35.2 → 25, `bufferData` 22.2 → 2, `clear` 8.4 → 2.

### depth buffer

`vello_gpu`는 대상에 depth buffer를 주면 불투명한 스트립을 먼저 그리고 가려진 픽셀을 건너뛴다. [passes.rs](Urivf/engine/vello-web/rust/passes.rs)는 WebGPU에서 `depth_view: None`을 넘기고, WebGL2에서는 캔버스만 depth를 쓰며 중간 텍스처에는 주지 않는다.

| 장면 | 프로필 | GPU 사용률, 기준 | depth를 모든 대상에 | 메인 스레드 |
| --- | --- | ---: | ---: | --- |
| Testbed 3 홈 | Vello WebGPU | 27.5% | 22.5% | 8.7 ms 그대로 |
| Cupertino 2 홈 | Vello WebGPU | 74% | 74% | 4.4 ms 그대로 |
| Cupertino 2 홈 | Vello WebGL2 | 71% | 71% | 3.0 ms 그대로 |

Testbed 3에서 WebGPU는 WebGL2(20%)에 가까워진다. Ganesh는 11%다. Cupertino 2에서는 변화가 없었다. 중간 대상에도 depth를 켤지는 효과 합성을 바꾼 뒤 다시 측정한다. `Depth24Plus`를 픽셀당 4 B로 추산하면 2560×1600 대상당 약 16 MiB가 든다.

### WebGPU의 `present` 안

이름을 남긴 사본으로 본 홈 스크롤의 `present`는 프레임당 1.06 ms다. 큰 덩어리 하나가 없고 작은 호출이 흩어져 있다.

| 구간 | ms | 내역 |
| --- | ---: | --- |
| `Renderer::render` | 0.72 | 스케줄 실행 0.37, 자원 준비 0.24, 스케줄 작성 0.10 |
| 자원 준비 가운데 `upload_texture` | 0.18 | `StagingBelt`에 매핑한 buffer로 올린다. 웹에서는 매핑 범위를 WASM 메모리로 한 번 복사했다가 되쓰는 0.07 ms가 든다 |
| 스케줄 실행 가운데 `create_external_texture_bind_group` | 0.12 | 렌더마다 빈 캐시로 시작해 외부 텍스처 묶음마다 bind group을 새로 만든다 |
| 우리 효과·캡처 패스 | 0.13 | |
| `getCurrentTexture`, `createView`, `submit`, `mapAsync` | 0.14 | |

- Testbed 3는 렌더 패스가 1개인데 `draw` 88회, `createBindGroup` 72.5회다. 문단 래스터가 저마다 텍스처여서 텍스처가 바뀔 때마다 draw가 끊긴다. WebGL2도 `drawElementsInstanced` 89회, `bindTexture` 101회다. Ganesh는 `drawElements` 39.5회다.
- 이 실험에서는 같은 JS가 WebGPU에서 더 느렸다. 프레임워크의 `buildPending`이 WebGL2에서 0.70 ms, WebGPU에서 0.90–0.95 ms이고, 같은 WASM인 `stage`도 1.03 / 1.13 ms다. CPU 클럭은 같았다. 원인은 모른다. 효과가 없는 빌드에서는 전체 차이가 0.4 ms로 줄어든다.

### 후속 최적화 후보

1. `frames`에 패스 종류, draw, bind group, buffer 생성, 제출부터 완료까지의 시간을 기록한다. Windows GPU 카운터는 별도로 수집하고 같은 기기에서 수정 전후를 연달아 잰다.
2. 불투명한 단일 결과의 사각 영역에서만 한 번의 그리기로 대체할 수 있는지 검증한다. 클립 경계, 투명 픽셀과 여러 텍스처를 섞는 경우는 픽셀 동등성을 우선한다. 영역 복사와 대상 유지, uniform 재사용, depth, 글리프 아틀라스의 효과를 각각 측정한다.
3. `vello_gpu`의 외부 텍스처 bind group 캐시와 업로드 변경은 다시 프로파일한 뒤 판단한다. [기존 검토안](https://github.com/Dynaruid/UrivfLab/blob/6ae96fcdbd80817363056d6fd8dfe23be86ff712/work7.md#구현-순서)의 패치 후보와 성능 목표는 후속 비교 자료로 남긴다.

| 기존 성능 지표 | 당시 값 | 후속 목표 |
| --- | --- | --- |
| 홈 WebGPU 렌더 패스 | 23.1회/프레임 | 8회 이하 |
| 홈 GPU 사용률, WebGPU / WebGL2 | 74% / 71% | 60% / 45% 이하 |
| 홈 메인 스레드, 3회 중앙값 | 4.49 / 3.09 ms | 3.8 / 2.9 ms 이하 |
| 홈에서 그린 프레임 비율 | 94.4–96.7% / 97.7–98.2% | 두 프로필 모두 rAF의 98% 이상 |
| Variable Blur | 10.33 / 9.18 ms | 회귀 없음 |
| Testbed 3 홈 WebGPU 사용률 | 27.5% | 23% 이하 |

기존 `vello-web.wasm`은 984,910 B였다. Parley, 글리프 지원과 wgpu의 GL 백엔드가 추가되므로 과거의 단일 파일 증가율 목표 3%는 참고값으로만 남긴다. Vello 전용 앱은 CanvasKit을 제외한 뒤 전체 초기 전송량과 메모리를 비교한다. Ganesh 단독 앱은 기존 배포물을 기준으로 회귀를 검사한다.
