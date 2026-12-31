# Urivf 웹 Skia Graphite 렌더러

[English](README.md) | **한국어**

`@urivf/graphite-web`은 Urivf Web 프레임을 [Skia Graphite](https://skia.org/)로 브라우저 canvas에 그립니다. GPU API는 WebGPU 하나만 씁니다. [SDK](../../sdk/README.ko.md)는 렌더 프로필 `graphite-webgpu`로 이 렌더러를 선택합니다. Skia는 npm 패키지 [`skia-wasm`](https://github.com/wcandillon/skia-wasm) 0.3.0(Skia m158)에 빌드되어 있는 것을 그대로 쓰며, 이 저장소는 Skia를 컴파일하지 않습니다. 문단 조판(SkParagraph), 이미지 디코딩, 캡처와 경로 질의를 이 패키지가 직접 합니다. Graphite 뷰는 CanvasKit과 palettev를 불러오지 않고 WebGL2 context도 열지 않습니다.

선택해서 쓰는 렌더러이고 기본 프로필은 `ganesh-webgl2`입니다. Ganesh 렌더러([`replay.ts`](../skia-web/src/replay.ts))가 동작 기준이며 프레임 종류마다 픽셀로 비교했습니다. 다르게 그리는 것은 [Ganesh와 다른 점](#ganesh와-다른-점)에, 거절하는 것은 [`graphite/support.ts`](../../sdk/src/backends/browser/graphite/support.ts)에 있습니다.

## 브라우저

WebGPU와 WebAssembly 예외 처리가 필요합니다. `skia-wasm.wasm`은 예외 처리의 이전 방식 명령(`try`·`catch`)을 씁니다. 최저 브라우저 버전은 재지 않았고, 확인한 곳은 Windows의 Chromium 156과 WebView2(Edge 159)입니다. 모듈을 컴파일하지 못하는 브라우저는 `module`로, WebGPU가 없는 브라우저는 `webgpu-unavailable`로 실패합니다. SDK는 다른 프로필로 바꿔 열지 않습니다. 그런 브라우저에서도 열어야 하는 앱은 `ganesh-webgl2`를 함께 선언하고 프로필을 직접 고릅니다.

Skia는 대상의 일부만 멀티샘플링으로 그릴 때 attachment 밖으로 나가는 viewport를 씁니다. WebGPU는 이를 허용하지만 WebKit(iOS 18.7의 Safari 27.2)은 거절하고 그 프레임 전체를 버려서, canvas에 이전 프레임이 남습니다. 텍스트 선택 툴바가 나타날 때 깜빡이는 것처럼 보이던 원인입니다. 패키지는 device를 열 때 이를 한 번 확인합니다. 그런 viewport를 거절하는 device에서는 [`viewport.ts`](src/viewport.ts)가 해당 패스를 viewport가 다 들어가는 크기의 텍스처에 인코딩하고, 렌더러 설명 끝에 `viewports kept inside attachments`가 붙습니다. 다른 브라우저에서는 Skia가 인코딩한 그대로 그립니다.

## 구성

- [`src/loader.ts`](src/loader.ts)는 `@urivf/graphite-web/loader`로 내보내는 로더입니다. 런타임을 내려받아 파일마다 매니페스트와 대조하고, Wasm을 페이지당 한 번 컴파일한 뒤 표면과 뷰 자원 저장소를 엽니다. 함수가 palettev 로더와 같아서 [SDK 클래스 한 벌](../../sdk/src/backends/browser/engine/backend.ts)이 둘 다 다룹니다.
- [`src/skia.ts`](src/skia.ts)는 `skia-wasm.wasm`의 C export(`_sk_*`)를 부르는 어댑터입니다. 쓰는 export의 목록이 여기에 있고, 하나라도 없으면 시작할 때 `module`로 실패합니다. Skia 객체의 포인터는 이 패키지 밖으로 나가지 않습니다.
- [`src/runtime.ts`](src/runtime.ts)는 WebGPU 장치와 Skia 인스턴스를 관리합니다. 한 페이지의 뷰는 장치 하나를 함께 쓰고, 장치를 잃으면 다음에 여는 표면이 새 인스턴스와 장치를 만듭니다. 조판과 경로 질의는 GPU 없는 인스턴스가 하므로 Node에서도 동작합니다.
- [`src/surface.ts`](src/surface.ts)와 [`src/painter.ts`](src/painter.ts)는 SDK의 [`decodeWebFrame`](../../src/ui/web-frame-wire.ts)이 읽은 명령을 Skia 캔버스에 재생합니다. [`src/text.ts`](src/text.ts)는 조판과 편집 질의, [`src/shadow.ts`](src/shadow.ts)는 그림자, [`src/passes.ts`](src/passes.ts)는 WGSL 패스입니다.
- [`../image-codec/`](../image-codec/rust/lib.rs)는 이미지 코덱과 WOFF2 풀기를 담은 Rust crate입니다. `skia-wasm`의 모듈에 없는 기능이어서 작은 Wasm 모듈로 따로 빌드합니다. [`@urivf/palettev-web`](../palettev-web/README.ko.md)도 같은 crate를 링크합니다.

## 런타임

빌드가 아래 파일을 `runtime/`에 씁니다. `urivf.renderProfiles`에 `graphite-webgpu`를 넣은 앱만 이 파일을 `runtime/graphite/`에서 제공합니다. 다른 앱에는 들어가지 않습니다. 앱은 프로필을 선언하는 것 외에 파일을 복사하거나 주소를 설정하지 않습니다.

| 파일                                  | 내용                                                                                                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json`                       | 스키마 `urivf.graphite/v3`, 로더 ABI 3, 패키지 버전, 엔진 버전(`skiaWasm`, `image`, `wasmBindgen`), 출처(`skia-wasm`, `m158b`), 아래 다섯 파일의 SHA-256 |
| `index.js`, `skia-wasm.js`            | `skia-wasm` 0.3.0의 스크립트 두 개. 바꾸지 않은 npm 파일입니다                                                                                           |
| `skia-wasm.wasm`                      | `skia-wasm` 0.3.0의 모듈. 6.6 MB, gzip으로 2.4 MB                                                                                                        |
| `image-codec.mjs`, `image-codec.wasm` | 이미지 코덱과 WOFF2. 1.5 MB, gzip으로 0.6 MB                                                                                                             |
| `THIRD_PARTY_LICENSES.txt`            | `skia-wasm`, Skia와 Dawn, 모듈에 링크된 라이브러리, Emscripten의 C·C++ 런타임, 코덱 모듈의 모든 Rust crate의 라이선스                                    |

npm의 세 파일은 크기와 SHA-256이 [공급 계약](../../sdk/tooling/contracts/src/web-runtime.mjs)에 고정되어 있습니다. 빌드, 앱 공급, 브라우저의 로더가 같은 값으로 검사하고, 이전 스키마의 매니페스트는 파일을 받기 전에 거절합니다.

`loadGraphite`는 `stage`가 든 `GraphiteError`로 실패합니다. 단계는 `manifest`, `missing-file`, `integrity`, `module`, `webgpu-unavailable`, `webgpu-adapter`, `webgpu-device`, `webgpu-surface`입니다.

## 프레임

표면은 `encodeFrame(frame, resolve, { format: 'web', sksl: true })`의 바이트를 읽습니다. palettev와 같은 wire이고 SkSL 효과의 소스가 그대로 들어 있습니다.

1. `stage`는 모든 명령을 읽어 Skia 그림(`SkPicture`)으로 기록합니다. 그리지 않는 명령은 여기서 `frame-unsupported`로, 없는 자원이나 맞지 않는 uniform은 `frame-scene`으로 실패합니다. 오류에 명령, 효과, 명령을 감싼 picture의 경로와 프로필이 들어갑니다. canvas는 보이던 화면을 유지합니다.
2. `present`는 canvas의 텍스처를 받아 기록을 그리고 제출합니다. 그때까지의 그림을 읽는 효과가 있는 프레임은 기록 대신 명령을 텍스처에 직접 그립니다. 그런 프레임도 `stage`가 같은 명령을 먼저 실행해 검사합니다.
3. `poll`은 큐의 작업이 끝난 프레임을 한 번씩 돌려줍니다.

`submit`은 앞의 두 단계를 한 번에 합니다. GPU가 나중에 알리는 검증 오류는 `takeFault`로 나옵니다.

이미지 텍스처는 표면 하나에 256 MiB, 이미지는 뷰 하나에 1024개와 256 MiB, 폰트는 64개와 파일당 16 MiB까지입니다. 그림은 깊이 32, 펼친 명령 1,048,576개까지입니다. 캡처는 GPU 텍스처로 남고 `readImage`를 부를 때만 읽어 옵니다. [뷰 자원](../palettev-web/README.ko.md#뷰-자원) · [캡처](../palettev-web/README.ko.md#캡처)

## 효과

- **SkSL**은 Skia가 실행합니다. float uniform과 자식 이미지를 쓰는 paint 셰이더, SDK와 앱의 레이어·배경 효과가 여기에 듭니다.
- **WGSL**은 같은 큐의 별도 렌더 패스에서 실행합니다. 그때까지 그린 것을 제출하고, 패스가 그 결과를 읽고, 출력을 이미지로 받아 이어서 그립니다. SkSL도 있는 효과는 SkSL로 그립니다.
- WebGL2 프로그램만 있는 효과는 GPU로 가기 전에 거절합니다.
- `blur`, 범위가 있는 `blur`, `variableBlur`, 색, 행렬, morphology, 합성 필터는 Ganesh처럼 그립니다. 가변 흐림은 SkSL과 단계가 같습니다.
- WGSL 프로그램은 등록할 때 그룹·바인딩·매개변수 구조를 원문에서 검사합니다(`program-invalid`). 본문의 오류는 장치가 알려 `takeFault`로 나옵니다.

## Ganesh와 다른 점

글자, 이모지, 색 레이어와 회전한 글자는 픽셀이 같습니다. 나머지는 아래를 빼면 반올림 차이입니다.

- **가장자리** — Graphite는 `isAntiAlias`가 false여도 기울어진 선과 곡선의 가장자리를 부드럽게 그립니다. 경사, 가는 곡선, 1픽셀 선과 path 클립의 가장자리 값이 조금 다릅니다.
- **장면 필터** — `drawImageRect`처럼 레이어를 만들지 않는 명령에 범위가 있는 blur, 가변 흐림, 런타임 필터를 쓰면 거절합니다. Ganesh는 필터 없이 그립니다.
- **WGSL paint** — WGSL만 있는 셰이더를 레이어나 글자의 paint에 쓰면 거절합니다. 회전한 WGSL 효과는 가장자리 픽셀이 SkSL로 그린 것과 다릅니다. 도형 안쪽은 같습니다.
- **글자** — CanvasKit 0.42보다 새 Skia를 씁니다. `fi` 합자 안의 글자 폭, 둘째 이후 인라인 위젯의 오른쪽 절반, 말줄임표 옆의 위치가 다릅니다. 문단과 줄의 폭, 선택 상자의 변은 0.01 단위로 반올림되어 나옵니다. 이 Skia는 조판 폭을 정수로 내림한 뒤 줄을 나누고 끌 수 없습니다. 그래서 패키지가 폭 위의 정수로 조판하고, 가운데나 오른쪽에 맞춘 줄을 요청한 폭의 자리로 옮깁니다. 요청한 폭을 넘는 줄이 생기면 폭 아래의 정수로 조판합니다. 양쪽 맞춤 줄은 그 정수에 맞춰져 1픽셀 미만 좁습니다. 가운데나 오른쪽에 맞춘 여러 줄 문단에서 폭을 꽉 채운 줄은 자간의 절반만큼 왼쪽에 놓입니다. 한자와 가나의 단어 경계는 브라우저의 `Intl.Segmenter`를 따릅니다. paint가 캡처를 쓰는 문단은 조판할 때 실패합니다.
- **그림자** — `skia-wasm`에는 그림자 함수가 없어 Skia의 계산을 옮겨 삼각형으로 그립니다. 사각형, 둥근 사각형, 원과 볼록한 외곽선은 Ganesh와 같은 모양입니다. 오목한 외곽선과 원근 변환의 그림자는 흐림으로 그립니다.
- **통계** — Skia는 글리프 텍스처의 크기와 그린 글리프 수를 알려 주지 않습니다. 텍스처 통계의 `glyphAtlasBytes`와 프레임 결과의 `glyphs`는 0이 아니라 `undefined`이고, 진단의 `textureBytes`에는 이미지만 들어갑니다. 프레임의 `passes`는 WGSL 패스만 셉니다.

## 빌드와 테스트

`npm run build:sdk`가 패키지와 런타임을 함께 빌드합니다. 런타임은 설치된 `skia-wasm` 0.3.0의 세 파일을 검사해 복사하고 코덱 모듈을 컴파일해 조립합니다. 입력이 같으면 다시 조립하지 않습니다. 패키지만 빌드하려면 저장소 루트에서 실행합니다.

```powershell
npm run build --workspace @urivf/graphite-web
```

필요한 것은 저장소 루트의 `npm ci`(`skia-wasm`은 이 패키지의 `devDependencies`입니다)와 Rust의 `wasm32-unknown-unknown` 타깃입니다. wasm-bindgen은 빌드가 고정한 버전을 설치합니다. WASI SDK, Python, ninja와 Skia 아카이브는 쓰지 않습니다.

```powershell
node --test Urivf/tests/engine-display.test.mjs Urivf/tests/engine-resources.test.mjs Urivf/tests/engine-text.test.mjs Urivf/tests/graphite-text.test.mjs Urivf/tests/graphite-viewport.test.mjs
node Urivf/tests/graphite-lifetime.browser.mjs
node Urivf/tests/graphite-text.browser.mjs
node Urivf/tests/graphite-images.browser.mjs
node Urivf/tests/graphite-effects.browser.mjs
node Urivf/tests/palettev-surfaces.browser.mjs --renderer graphite
node Urivf/tests/palettev-ganesh.browser.mjs --renderer graphite
node Urivf/tests/render-backends.browser.mjs
node Urivf/tests/palettev-apps.browser.mjs cupertino --profiles ganesh-webgl2,graphite-webgpu
```

Node 테스트는 빌드한 런타임을 GPU 없이 시작합니다. [`graphite-text.test.mjs`](../../tests/graphite-text.test.mjs)는 문단 조판을 CanvasKit과 비교합니다. 브라우저 검사에는 headless Chromium이 쓸 수 있는 GPU가 필요하고, 마지막 검사에는 두 프로필로 빌드한 샘플이 필요합니다.

## 라이선스

Urivf가 작성한 코드는 BSD-3-Clause를 따릅니다. 런타임의 `index.js`, `skia-wasm.js`, `skia-wasm.wasm`은 MIT인 `skia-wasm`의 파일이고, 그 모듈은 Skia와 Dawn(BSD-3-Clause), FreeType, HarfBuzz, ICU, libpng, libjpeg-turbo, libwebp 등을 각자의 라이선스로 링크합니다. 코덱 모듈은 Rust crate를 링크하며 대부분 `MIT OR Apache-2.0`입니다. `package.json`의 `license`는 이 셋을 `BSD-3-Clause AND MIT AND (Apache-2.0 OR MIT)`로 적고, 링크된 것 전체의 목록과 원문은 생성되는 `THIRD_PARTY_LICENSES.txt`에 있습니다. [Urivf 라이선스](LICENSE.md)
