# work7. Vello의 미지원 기능을 wgpu로 보완하고 Skia 의존성 없애기

2026-12-20 KST · UrivfLab · **기획 수정 · 구현 전** · 검토 기준 [6ae96fc](https://github.com/Dynaruid/UrivfLab/tree/6ae96fcdbd80817363056d6fd8dfe23be86ff712)

## 목표

**앱이 `vello-webgpu`만 선택하면 Skia와 CanvasKit을 설치하지 않고도 빌드할 수 있어야 한다.** 실행 중에는 Vello가 장면을 그리고, Vello가 직접 표현하지 못하는 효과는 Urivf가 같은 GPU에서 wgpu와 WGSL로 처리한다. 문단 편집, 이미지 디코딩, 경로 판정, picture 캡처까지 이 구성으로 동작해야 한다. `vello-webgl2`도 같은 자원 서비스를 써서 Skia 의존성을 없앤다.

첫 통합 검증은 한글 입력란, 반투명 이미지, 아이콘이 있는 카드로 한다. 한글을 입력하고 선택한 다음, `dilate`로 아이콘 외곽을 넓힌다. 카드를 이미지로 캡처해 다시 그린다. 이 한 화면으로 **독립 자원 서비스와 새 GPU 효과가 함께 작동하는지** 확인한다.

[work5](work5.md)에서 임시로 남긴 CanvasKit 자원 서비스를 이번에 교체한다. [work6](work6.md)의 성능 개선은 유지한다. 기존 work7의 배경 blur 측정은 [부록](#부록)에 보존했다. 패스 수를 줄여도 CanvasKit으로 문단을 그린다면 이 작업은 미완료다.

## 현재 Skia에 의존하는 지점

[렌더러의 Cargo.toml](Urivf/engine/vello-web/Cargo.toml)과 [잠금 파일](Urivf/engine/vello-web/Cargo.lock)에는 `vello_gpu` 0.5.0과 wgpu 30.0.2가 있고 Skia는 없다. **Urivf가 Vello를 시작하고 자원을 공급하는 과정**을 바꿔야 한다.

| 경로 | 현재 동작 | 변경할 내용 |
| --- | --- | --- |
| [프로필 정의](Urivf/sdk/src/runtime/providers.ts) · [선택](Urivf/sdk/src/backends/browser/render-selection.ts) | 두 Vello 프로필이 CanvasKit 파일과 `nativeAbi.skia`를 물려받고, 선택 시 양쪽 파일 목록을 합친다. | 선택한 프로필의 파일과 ABI만 검사한다. |
| [Vite 진입점](Urivf/sdk/tooling/vite/src/client.mjs) · [앱 시작](Urivf/sdk/src/frontend/dom/application.ts) | URL의 프로필을 읽기 전에 CanvasKit manifest를 요청한다. 사전 로드에서 CanvasKit을 열고 앱 시작 시 `WebSkiaLibrary`를 만든다. | 프로필을 먼저 결정하고 해당 렌더러와 자원 서비스만 연다. |
| [브라우저 서비스](Urivf/sdk/src/backends/browser/services.ts) · [표시](Urivf/sdk/src/backends/browser/vello-display.ts) | [WebResourceService](Urivf/engine/skia-web/src/library.ts)는 `Pick<WebSkiaLibrary, …>`다. `useCpuRasterization()`은 CanvasKit CPU 표면을 쓴다. 화면 크기 계산도 Skia 패키지에서 가져온다. | SDK에 공통 계약을 두고 Ganesh와 Vello가 각각 구현한다. |
| [SDK 의존성](Urivf/sdk/package.json) · [공급](Urivf/eng/prepare-sample.mjs) · [배포](Urivf/sdk/tooling/vite/src/release.mjs) | SDK가 `canvaskit-wasm`을 직접 요구한다. 공급 도구와 배포 검사도 CanvasKit을 전제한다. | 설치부터 배포 검사까지 앱이 선언한 프로필 집합으로 결정한다. |
| [네이티브 뷰](Urivf/platform/views/Cargo.toml) · [전경 패키지 선택](Urivf/sdk/tooling/contracts/src/feature-packages.mjs) | Tauri의 OS 컨트롤 위 전경은 별도로 `urivf-skia-foreground`를 쓴다. | WebView 안의 렌더러와 네이티브 전경을 나눠 검증한다. |

## Vello와 wgpu의 역할

| 담당 | 처리할 일 |
| --- | --- |
| Vello | 도형, 경로, 그라디언트, 기본 클립과 합성, 이미지와 문단 타일 등 이미 지원하는 그리기 명령을 한 장면에 모은다. |
| Urivf의 wgpu 패스 | 효과가 필요한 레이어나 배경 영역만 텍스처로 받아 WGSL로 필터링·마스킹·합성한다. 결과를 다음 장면에서 바로 참조한다. |
| 독립 자원 서비스 | 폰트 선택, 글자 배치, 줄바꿈, 이미지 디코딩, 경로 질의, picture 보관과 수명 관리를 담당한다. 표시 계층에는 자원 ID와 세대, 크기, 픽셀 또는 명령을 넘긴다. |

[현재 planner](Urivf/engine/vello-web/rust/plan.rs)의 `Scene`, `Capture`, `Effect`와 [실행기](Urivf/engine/vello-web/rust/passes.rs)의 `GpuFrame`을 확장한다. blur, variable blur, 색 행렬과 WGSL 프로그램은 이미 이 경로를 쓴다. Vello 포크나 wgpu 버전 변경 없이 시작한다.

예를 들어 아이콘에만 `dilate(radiusX: 2, radiusY: 1)`를 적용하면 다음 순서로 그린다.

1. planner가 아이콘의 레이어 경계에 필터 반경만큼 여유를 둔다. Vello가 투명한 중간 텍스처에 아이콘을 그린다. 배경을 읽는 필터일 때만 이미 그린 배경에서 해당 영역을 가져온다.
2. wgpu가 가로, 세로 순으로 이웃 픽셀의 채널별 최댓값을 구한다. 입력과 출력 텍스처를 분리한다. `erode`는 최솟값을 쓴다.
3. 결과를 외부 텍스처로 연결해 원래 위치에 합성한다. 클립과 레이어 불투명도를 한 번만 적용하고 다음 명령을 이어 그린다. 주변 문단과 배경은 필터에 들어가지 않는다.

WebGPU에서는 Vello와 추가 패스가 같은 표면의 `Device`, `Queue`, 텍스처 풀을 공유한다. 일반 프레임에서 CPU로 픽셀을 읽어 다시 올리지 않는다. Vello가 내부 버퍼를 재사용하므로 앞선 장면을 큐에 제출한 뒤 다음 장면을 기록하는 [현재 순서](Urivf/engine/vello-web/rust/passes.rs)를 지킨다. 패스별 마지막 읽기와 프레임 완료 시점을 구분해 풀 반환과 자원 해제를 관리한다.

### 프로필별 동작

| 앱의 `urivf.renderProfiles` | 배포물 | 해당 뷰가 시작할 때 |
| --- | --- | --- |
| `["vello-webgpu"]` | Vello와 독립 자원 서비스 | Vello + wgpu/WebGPU. 보조 WebGL2 표면도 만들지 않는다. |
| `["vello-webgl2"]` | Vello와 같은 자원 서비스 | 기존 `WebGlRenderer`와 GLSL 패스를 쓴다. WebGPU가 없어도 동작한다. |
| Vello 두 프로필 | 공통 런타임 한 벌 | 선택한 GPU API만 연다. |
| Ganesh와 Vello 혼합 | 양쪽 런타임 | Vello로 열면 CanvasKit manifest·JS·WASM을 요청하거나 초기화하지 않는다. Ganesh로 열면 Vello를 시작하지 않는다. |
| 생략 또는 `["ganesh-webgl2"]` | 기존 Ganesh 배포물 | 기존 기본값과 direct·worker 동작을 유지한다. |

Vello의 `auto`는 계속 direct다. 지원하지 않는 명령, 장치 부재, 런타임 손상 시 원인을 보고한다. Ganesh로 자동 전환하거나 일부 명령을 누락하거나 CanvasKit으로 그린 픽셀을 Vello에 넘기는 경로를 두지 않는다. 독립성 검사의 대상은 앱과 SDK가 설치·링크·호출하는 의존성이다. 브라우저 내부 구현은 검사 대상에서 제외한다.

## 구현 순서

### w7.1 프로필 선택과 자원 계약 분리

- [ ] [providers.ts](Urivf/sdk/src/runtime/providers.ts)에서 Vello의 필수 파일을 Vello manifest 기준으로 만든다. Vello에는 Skia ABI를 요구하지 않고 Vello의 loader ABI와 공통 wire ABI를 각각 검사한다. [생성기](Urivf/eng/generate-providers.mjs)의 스키마와 검증기를 함께 바꾸고 [web.json](Urivf/sdk/providers/web.json)과 [schema.json](Urivf/sdk/providers/schema.json)을 재생성한다. Ganesh의 ABI 검사는 유지한다.
- [ ] 빌드에서 허용한 프로필과 URL·SDK 옵션을 대조한 뒤 선택한 쪽의 manifest만 읽는다. `prepareWebGraphics`, `openApplication`, [대화창](Urivf/sdk/src/frontend/dom/dialog-windows.ts)이 같은 선택 결과를 쓴다. [기존 테스트](Urivf/tests/render-profiles.test.mjs)의 “Vello에 두 런타임이 모두 필요하다”는 조건을 뒤집는다.
- [ ] [BrowserRenderer](Urivf/sdk/src/backends/browser/renderer.ts), `createWebServices`, `VelloDisplay`가 쓰는 자원·수명·표면 계약을 SDK로 옮긴다. 크기 계산, 폰트 로더, 해시, 메모리 통계에서 Skia import를 걷어 낸다. CanvasKit 초기화와 Ganesh worker는 Ganesh 전용 진입점에 둔다. Vello 쪽에서 `useCpuRasterization()` 호출과 `WebSkiaLibrary` 타입 참조를 없앤다.
- [ ] 기존 혼합 빌드에서 도형 하나를 그리는 테스트 뷰를 Vello로 연다. CanvasKit 파일을 차단한 채 리사이즈와 두 번째 뷰 열기를 확인한다. 이 단계에서 비어 있는 서비스는 호출 즉시 실패하게 해 빠진 경로를 찾는다.

### w7.2 wgpu로 미지원 효과 추가

[지원 표](Urivf/sdk/src/backends/browser/vello-support.ts)의 `partial`과 `refused`를 출발점으로 삼는다. **지원 범위**와 **실행 경로**를 분리해 기록한다. 매개변수와 프로필에 따라 Vello 직접 처리, GPU 패스, 독립 래스터, 명시적 거절 중 하나를 택한다. `paragraph`의 `raster` 표기에서 CanvasKit 전제를 제거한다. 아래의 **1차 필수** 항목까지 이번 인수에 포함한다.

| 순서 | 현재 제약 | 구현과 판정 |
| --- | --- | --- |
| 1차 필수 | 이미지 필터 `dilate`, `erode` 거절 | 기존 [wire](Urivf/src/ui/paint-effects-wire.ts)의 반경을 읽고 두 축의 max/min 패스를 추가한다. 반경 0, 비대칭 반경, DPR, 반투명 경계, 레이어와 배경에서 읽을 영역을 검사한다. |
| 1차 필수 | 이미지 필터 `linearToSrgb`, `srgbToLinear`, `colorMode` 거절 | sRGB 변환은 알파가 0이면 투명한 검정으로 두고, 그 외에는 RGB를 알파로 나눠 변환한 뒤 다시 알파를 곱한다. `colorMode`는 우선 지정색을 입력 위에 `srcOver`로 합성한다. 기존 색 행렬과 묶어 `compose`의 안쪽부터 실행되는지 확인한다. |
| 다음 확장 | 이미지에 적용하는 색 필터, 회전된 runtime shader paint, path 차집합 클립 | 이미지 색 처리는 텍스처 패스, 회전은 역변환한 로컬 좌표, 차집합은 클립 커버리지 마스크로 처리한다. 각각 별도 픽셀 테스트를 둔다. |
| 다음 확장 | `clear`, `src`, `srcIn`, `dstIn` 등 대상 픽셀을 지울 수 있는 합성 | 원본·대상·도형 커버리지를 구분한다. 필요하면 [단일 입력 Effect](Urivf/engine/vello-web/rust/plan.rs)와 바인딩을 확장한다. `src`로 투명색을 그리면 도형 내부만 지워지고 바깥은 보존돼야 한다. |
| 계속 거절 | GPU 프로그램이 없는 SkSL 전용 효과, 검증 전인 원근 변환과 조합 | 명령, 효과, picture 경로와 프로필을 포함해 `frame-unsupported`로 보고한다. |

- [ ] [내장 효과](Urivf/src/ui/builtin-effects.ts)에 [WGSL 셰이더](Urivf/assets/shaders/)를 등록하고 [effect.rs](Urivf/engine/vello-web/rust/effect.rs)에서 필터를 패스로 변환한다. [scene.rs](Urivf/engine/vello-web/rust/scene.rs)의 거절 조건과 Rust·TS 지원 표를 테스트와 함께 바꾼다. 내장 ID 1~5와 앱 ID 16 이상을 보존하고 빈 ID부터 쓴다.
- [ ] 1차 효과는 [기존 도구](tools/Urivf.Wgsl/)로 WebGL2용 GLSL도 생성해 두 프로필에서 검증한다. 향후 WebGPU 전용 기능은 프로필별로 표시한다. WebGL2에서 wgpu나 Skia를 추가로 열지 않는다.
- [ ] 새 효과는 SkSL 소스 없이 등록할 수 있게 한다. 앱 효과의 [snapshot](Urivf/src/ui/paint-effects-data.ts)과 직렬화도 GPU 프로그램 참조만으로 동작하는지 검사한다. 기존 SkSL과 WGSL이 쌍을 이룬 자산은 계속 읽는다.
- [ ] 전체 장면을 `stage`하는 동안 지원 여부와 텍스처 한도를 검증한다. 분할 표면 중 하나라도 실패하면 전체를 `discard`하고 이전 화면을 유지한다. 성공한 경우에만 `present`한다.

### w7.3 문단과 이미지 공급 교체

- [ ] **텍스트** — [Parley](https://docs.rs/parley/latest/parley/)로 폰트 선택·shaping·줄바꿈을 하고 [vello_cpu](https://docs.rs/vello_cpu/latest/vello_cpu/)로 보이는 글리프를 타일에 그리는 방안을 먼저 검증한다. 두 라이브러리는 후보이며 Wasm 빌드, 폰트 형식, 표시 정확도와 전송량을 확인한 뒤 확정한다. 레이아웃 하나에서 그리기, hit test, 선택 상자, 단어·줄 경계와 커서 위치를 모두 구한다. UTF-8 바이트 오프셋과 SDK의 UTF-16 인덱스를 명시적으로 변환한다.
- [ ] **문단 등록** — 기존 `frame-rasters` 요청과 `registerParagraph`를 유지하고 독립 서비스가 픽셀을 공급한다. 폰트 세대, 폭, 배율, ¼픽셀 위상과 타일 위치를 구분한다. 폰트가 늦게 도착하면 재배치하고 장식·그림자·하이픈의 여백도 보존한다. [기존 타일 예산](Urivf/engine/vello-web/README.md#images-and-paragraphs)을 넘으면 현재 프레임이 쓰지 않는 타일부터 회수한다. 글리프 atlas 최적화는 별도 측정한다.
- [ ] **이미지** — [이미지 서비스](Urivf/src/hosting/images.ts)의 크기·프레임·메모리 한도를 유지한다. 브라우저 디코더가 지원하는 입력은 그 경로를 쓰고 나머지는 Skia를 링크하지 않는 Rust/Wasm 코덱으로 처리한다. 정적 PNG·JPEG·WebP, 애니메이션 GIF·WebP, 목표 크기, 반복·지속 시간, 취소, 손상 입력을 검사한다. 동기 자산 디코딩과 비동기 코덱 호출을 구분한다.
- [ ] **업로드와 복구** — 색 공간과 알파 형식을 sRGB, premultiplied RGBA8로 맞춘 뒤 `registerImage`를 사용한다. 같은 표면의 같은 ID·세대는 재사용한다. 장치 손실 후에는 보관한 원본 또는 재생성에 필요한 데이터로 복원한다. 프레임이 참조 중인 자원은 완료 통지까지 유지한다.

### w7.4 경로 질의, picture와 캡처

- [ ] `Path.contains`는 [Vello 쪽 도형 변환](Urivf/engine/vello-web/rust/geometry.rs)을 공유한다. even-odd와 non-zero, 구멍, 닫히지 않은 윤곽, 곡선의 경계 안팎을 검사한다. 중첩 picture는 명령과 자원 참조를 보관하고 같은 planner에서 재생한다.
- [ ] [Picture.toImage](Urivf/src/ui/picture.ts)는 오프스크린 대상에 그린다. [현재 RasterizationBackend](Urivf/src/hosting/rasterization.ts)는 비동기 API에서도 동기 `rasterize`를 호출하므로 비동기 훅을 분리한다. 같은 표면에서 다시 그릴 때는 자원 ID로 결과 텍스처를 참조한다. 다른 표면에서는 보관한 기록으로 다시 그린다. WebGPU에서 바이트가 필요할 때만 버퍼로 복사해 [비동기로 읽는다](https://developer.mozilla.org/en-US/docs/Web/API/GPUBuffer/mapAsync). WebGL2는 별도 framebuffer에서 읽는다. 행 패딩·상하 방향·알파·PNG 출력을 확인한다.
- [ ] `toImageSync`와 [네이티브 전경의 동기 픽셀 요청](Urivf/sdk/src/backends/browser/native-platform-views.ts)은 별도 계약이다. 같은 기록을 독립 CPU 래스터로 재생할 수 있는 범위를 검사한다. GPU 전용 효과는 비동기 캡처로 제공한다. 동기 호출에서 재생할 수 없는 효과는 명시적으로 거절하고 메인 스레드에서 GPU 완료를 기다리지 않는다. 기존에 되던 사례가 빠지면 회귀로 남기고 완료 처리하지 않는다.
- [ ] DOM 플랫폼 뷰의 앞뒤 표면, 리사이즈, 장치 손실과 종료 중 캡처를 테스트한다. 실패와 취소 시에도 picture·이미지·버퍼 참조가 한 번씩만 해제돼야 한다.

### w7.5 설치·빌드·배포에서 Skia 분리

- [ ] `canvaskit-wasm`은 Ganesh 패키지인 `@urivf/skia-web`만 직접 참조한다. `@urivf/sdk`의 렌더러 peer 의존성을 선택 사항으로 바꾸고 공개 타입, CLI 템플릿, 앱 의존성과 lockfile을 프로필에 맞춘다. [SDK 빌드](Urivf/eng/build-sdk.mjs)와 [샘플 공급](Urivf/eng/prepare-sample.mjs)에 Vello만 준비하는 경로를 둔다. 전체 개발용 워크스페이스에 설치된 Skia가 누락된 의존성을 가리지 않도록 격리된 앱에서 검사한다.
- [ ] [runner](Urivf/sdk/tooling/vite/src/runner.mjs), [런타임 계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs), [release](Urivf/sdk/tooling/vite/src/release.mjs)가 프로필별로 필요한 패키지만 resolve하고 파일·라이선스·빌드 ID·해시를 생성하고 검증하게 한다. 독립 서비스용 WASM을 별도 파일로 두면 manifest, 무결성 검사와 라이선스에도 포함한다.
- [ ] Vello 전용 빌드에서 Ganesh worker·청크, `runtime/native-manifest.json`, `canvaskit.js`, `canvaskit.wasm`을 제외한다. [서비스 워커](Urivf/sdk/tooling/vite/src/service-worker.mjs)는 공통 파일과 선택된 런타임을 구분한다. 혼합 빌드에서는 각 런타임을 처음 선택할 때 무결성을 확인하고 캐시한다. 하위 base URL, 앱 업데이트와 오프라인 재실행을 확인한다.
- [ ] **Tauri** — 먼저 네이티브 뷰를 쓰지 않는 Vello 전용 앱의 번들과 Cargo 의존 트리를 검사한다. OS 컨트롤을 쓰는 앱은 [호스트 생성](Urivf/sdk/tooling/cli/src/tauri-host.mjs)과 전경 공급을 렌더러별로 분리한다. Vello 쪽은 동일한 전경 명령을 독립적으로 렌더링하고 OS 합성·입력까지 검증한 플랫폼만 독립 지원으로 표시한다. 대체 전경이 없는 조합은 빌드 단계에서 이유를 알린다.

## 인수 기준

**w7.1부터 w7.5까지의 Web 항목을 구현하고 아래 검사를 통과하면 Web 작업을 완료한다.** WebGPU를 먼저 통과시키고 WebGL2를 같은 자원 서비스로 검증한다. Tauri는 OS와 네이티브 뷰 사용 여부별로 결과를 따로 기록한다.

| 검사 | 통과 조건 |
| --- | --- |
| 독립 빌드 | 깨끗한 환경에서 WebGPU 단독, WebGL2 단독, Vello 두 프로필 구성을 각각 설치·빌드한다. 앱의 npm·대상별 Cargo 의존 트리, 번들 입력과 배포물에 Skia·CanvasKit이 없다. dev와 release 모두 통과한다. |
| 독립 실행 | 새 브라우저 컨텍스트에서 CanvasKit manifest·JS·WASM 요청을 가로채 실패시키고 **시도 횟수도 0건**임을 확인한다. 첫 화면, 편집, 캡처, 대화창, 장치 복구와 서비스 워커 설치까지 관찰한다. 혼합 빌드의 Vello 선택도 같은 조건이다. |
| 효과 | DPR 1에서 7×7 투명 이미지의 중앙 한 픽셀을 불투명하게 둔다. 반경 (2, 1)로 팽창하면 중앙 5×3만 채워지고, 같은 반경으로 침식하면 원본이 돌아온다. 1차 색 필터는 투명·반투명 픽셀 및 합성 순서를 검증한다. 패스 기록으로 WebGPU의 WGSL 실행, WebGL2의 GLSL 실행과 일반 프레임의 픽셀 읽기 0회를 확인한다. |
| 자원과 입력 | 고정 폰트로 한글 조합·영문·RTL·이모지·대체 폰트, 선택과 커서 왕복을 확인한다. 정적·애니메이션 이미지, 중첩 picture와 캡처 후 다시 그린 픽셀을 비교한다. 반복 열기·닫기 후 살아 있는 자원 수가 원래 수준으로 돌아온다. |
| 실패 | 잘못된 해시, 누락된 런타임, 어댑터 부재, SkSL 전용 효과를 각각 주입한다. 원인이 구분되고 다른 프로필을 시작하지 않는다. 잘못된 프레임은 이전 화면을 훼손하지 않는다. |
| 호환성 | Ganesh 단독 앱의 direct·worker와 혼합 앱의 명시적 선택을 검증한다. [work6](work6.md)의 화면·입력 검사 한도를 완화하지 않는다. Ganesh 비교 실행은 독립 실행과 다른 프로세스나 빌드에서 한다. |
| 성능 | 기능을 모두 켠 동일 화면에서 초기 전송량, WASM·GPU 메모리, 문단 업로드, 프레임 시간과 패스 수를 전후로 기록한다. 분리된 자원 모듈을 포함한 앱 전체 비용을 보고한다. |

### 테스트 변경과 재현

[프로필 선택](Urivf/tests/render-profiles.test.mjs), [프레임 호환성](Urivf/tests/vello-wire.test.mjs), [표시·해제](Urivf/tests/vello-display.test.mjs), [GPU 표면](Urivf/tests/vello-surfaces.browser.mjs)을 확장한다. [기존 자원 테스트](Urivf/tests/web-resource-service.test.mjs)는 실제 CanvasKit을 초기화하므로 공통 사례를 분리해 Vello 단독으로도 실행한다. [샘플 비교](Urivf/tests/vello-apps.browser.mjs)에 독립 빌드와 요청 차단 검사를 추가한다.

[work6의 절차](work6.md#재현)로 SDK와 샘플을 빌드한 뒤 저장소 루트에서 실행할 기존 회귀 검사 예시다. 독립 빌드와 요청 차단 검사는 위 계획에 따라 추가해야 한다.

```powershell
cargo test --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/render-profiles.test.mjs Urivf/tests/vello-wire.test.mjs Urivf/tests/vello-display.test.mjs
node Urivf/tests/vello-surfaces.browser.mjs
node Urivf/tests/vello-apps.browser.mjs effects
node Urivf/tests/vello-apps.browser.mjs frames home
```

구현 결과와 미지원 조합은 이 문서와 [프로젝트 안내](README.ko.md), [엔진 안내](Urivf/engine/vello-web/README.ko.md), [CLI 안내](Urivf/sdk/tooling/cli/README.md)에 반영한다. 기본 프로필 변경, Vello worker, WebGL2의 wgpu 이관과 상류 포크는 이번 범위에서 제외한다.

## 부록

### work6 직후의 배경 효과 측정

아래는 [수정 전 work7](https://github.com/Dynaruid/UrivfLab/blob/6ae96fcdbd80817363056d6fd8dfe23be86ff712/work7.md)에 기록된 값이다. **CanvasKit 자원 서비스를 사용한 빌드**에서 측정했다. 효과를 생략한 실험은 화면이 달라지므로 비용을 추정하는 데만 쓴다.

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
2. 불투명한 단일 결과의 사각 영역에서만 한 번의 그리기로 대체할 수 있는지 검증한다. 클립 경계, 투명 픽셀과 여러 텍스처를 섞는 경우는 픽셀 동등성을 우선한다. 영역 복사와 대상 유지, uniform 재사용, depth, 문단 atlas의 효과를 각각 측정한다.
3. `vello_gpu`의 외부 텍스처 bind group 캐시와 업로드 변경은 다시 프로파일한 뒤 판단한다. [기존 검토안](https://github.com/Dynaruid/UrivfLab/blob/6ae96fcdbd80817363056d6fd8dfe23be86ff712/work7.md#구현-순서)의 패치 후보와 성능 목표는 후속 비교 자료로 남긴다.

| 기존 성능 지표 | 당시 값 | 후속 목표 |
| --- | --- | --- |
| 홈 WebGPU 렌더 패스 | 23.1회/프레임 | 8회 이하 |
| 홈 GPU 사용률, WebGPU / WebGL2 | 74% / 71% | 60% / 45% 이하 |
| 홈 메인 스레드, 3회 중앙값 | 4.49 / 3.09 ms | 3.8 / 2.9 ms 이하 |
| 홈에서 그린 프레임 비율 | 94.4–96.7% / 97.7–98.2% | 두 프로필 모두 rAF의 98% 이상 |
| Variable Blur | 10.33 / 9.18 ms | 회귀 없음 |
| Testbed 3 홈 WebGPU 사용률 | 27.5% | 23% 이하 |

기존 `vello-web.wasm`은 984,910 B였다. 자원 서비스가 별도 모듈로 옮겨질 수 있으므로 이전의 단일 파일 증가율 3%는 독립성 인수 기준에서 제외한다.
