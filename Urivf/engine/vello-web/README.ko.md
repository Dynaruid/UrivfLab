# Urivf 웹 Vello 렌더러

[English](README.md) | **한국어**

`@urivf/vello-web`은 Urivf Web 프레임을 [Vello GPU](https://github.com/linebender/vello)로 브라우저 canvas에 그립니다. WebGPU와 WebGL2 두 경로가 있습니다. [SDK](../../sdk/README.ko.md)는 렌더 프로필 `vello-webgpu`, `vello-webgl2`로 이 렌더러를 선택하고, 텍스트와 자원은 계속 [`@urivf/skia-web`](../skia-web/README.ko.md)에서 가져옵니다.

아직 검증을 마치지 않은 렌더러입니다. clear, save·restore, affine 변환, 사각형·둥근 사각형·경로 클립, 사각형, 둥근 사각형, 타원, 선, 경로, `drawPaint`, 단색과 그라디언트, 일반·반투명 레이어, 그림자, 모든 스타일의 blur 마스크 필터, 이미지, nine-patch, 중첩 picture를 그립니다. 이미지 필터와 배경 필터로 쓰인 blur, 가변 blur, 색 행렬, WGSL 효과와, 돋보기에 필요한 행렬 배경 필터, WGSL 대응이 있는 런타임 셰이더 paint도 그립니다. 문단은 이미지로 받습니다. [`@urivf/skia-web`](../skia-web/README.ko.md)이 CanvasKit CPU 표면에 그리고 SDK가 등록합니다. WGSL 없는 SkSL 프로그램, 형태학 필터, 파괴적 블렌드 모드처럼 다른 것이 필요한 프레임은 GPU에 보내기 전에 거절합니다. 오류에 첫 미지원 명령, 그 명령을 감싼 picture, 효과, 미지원 명령 전체의 opcode가 들어가므로 일부가 빠진 프레임을 그리지 않습니다. SDK는 모든 명령과 효과의 분류를 [`vello/support.ts`](../../sdk/src/backends/browser/vello/support.ts)에 두고, crate 테스트가 모듈을 이 표와 대조합니다.

## 구성

- [`rust/`](rust/lib.rs)는 crate입니다. `wasm32-unknown-unknown` 모듈 하나에 두 GPU 경로가 들어 있습니다. `vello_gpu` 0.5.0은 `wgpu`, `webgl` 기능을 켜고, wgpu 30은 브라우저 WebGPU 백엔드만 켭니다. 모듈은 `opt-level = 3`과 WebAssembly SIMD(`simd128`)로 컴파일합니다. Vello가 프레임마다 CPU에서 만드는 안티앨리어싱 스트립이 SIMD 구현을 쓰기 때문입니다.
- [`src/loader.ts`](src/loader.ts)는 `@urivf/vello-web/loader`로 내보내는 로더입니다. 브라우저에 WebAssembly SIMD가 있는지 확인하고, 런타임을 내려받아 파일마다 매니페스트와 대조하고, 페이지당 모듈을 한 번 시작한 뒤 표면을 엽니다.

## 런타임

패키지 빌드가 아래 파일을 `dist/runtime`에 씁니다. `urivf.renderProfiles`에 Vello 프로필을 넣은 앱만 이 파일을 `runtime/vello/`에서 제공합니다. 다른 앱에는 들어가지 않습니다.

| 파일 | 내용 |
| --- | --- |
| `manifest.json` | 스키마 `urivf.vello/v1`, 로더 ABI, 패키지 버전, 고정한 엔진 버전, 아래 두 파일의 SHA-256 |
| `vello-web.mjs` | wasm-bindgen JavaScript 바인딩 |
| `vello-web.wasm` | 모듈 |
| `THIRD_PARTY_LICENSES.txt` | 모듈에 링크된 모든 Rust crate의 라이선스 표기와 라이선스 본문 |

모듈은 WebAssembly SIMD가 있는 브라우저에서만 컴파일됩니다. Chrome 91, Firefox 89, Safari 16.4가 SIMD를 처음 제공한 버전입니다. WebGPU를 제공하는 브라우저에는 모두 SIMD가 있으므로, 대상이 줄어드는 것은 `vello-webgl2`입니다. `loadVello`는 파일을 받기 전에 SIMD를 확인하고, 없으면 `wasm-simd`로 실패합니다. 다시 불러도 같은 오류를 내며 아무 파일도 받지 않습니다.

`loadVello`는 `stage`가 든 `VelloError`로 실패합니다. SIMD가 없는 브라우저(`wasm-simd`), 잘못된 매니페스트(`manifest`), 받을 수 없는 파일(`missing-file`), 크기나 해시 불일치(`integrity`), 시작하지 못한 모듈(`module`), 브라우저가 제공하지 않는 GPU(`webgpu-unavailable`, `webgpu-adapter`, `webgpu-device`, `webgl2-context`)를 구별합니다.

WebGL2 경로는 런타임을 불러온 창이 만든 canvas가 필요합니다. 다른 창의 canvas는 `canvas-realm`으로 거절합니다.

## 프레임

표면은 `encodeFrame(frame, resolve, { format: 'web' })`의 바이트를 읽고 `decodeWebFrame`과 같은 구조를 검사합니다. 헤더와 길이, 최대 4096개 레코드, 유한수, 그리는 명령 앞의 paint, 각 명령이 선언한 연속 행, 자원 식별자, 플래그 마스크, save 균형과 최대 32단계 레이어 중첩입니다. 등록한 picture는 합쳐서 96 MiB 분량의 레코드까지 보관합니다.

## 이미지와 문단

`registerImage`는 premultiplied RGBA8 픽셀을 표면마다 한 번 올립니다. 이미지는 합쳐서 256 MiB까지입니다. 문단은 `registerParagraph`로 등록한 래스터를 배율과 가로 ¼픽셀 위상에 맞춰 그립니다. 맞는 래스터가 없는 문단을 그리는 프레임은 GPU에 보내기 전에 `frame-rasters`로 실패하고, 오류에 없는 래스터마다 문단, 배율, 위상이 들어갑니다. SDK는 이것을 그려 등록한 뒤 다시 제출합니다. 래스터는 합쳐서 128 MiB까지이고, 넘으면 이번 프레임이 그리지 않는 래스터부터 오래된 순으로 회수합니다. 한 프레임이 그리는 래스터만으로 128 MiB를 넘으면 `raster-budget`으로 실패합니다.

래스터는 한 변이 최대 2048픽셀(또는 `maxDimension`)인 정사각형 타일의 격자입니다. 래스터 요청에는 프레임이 보여 주는 문단 영역과 없는 칸이 들어갑니다. SDK는 그 칸만 그리므로 타일 하나보다 높은 문단은 스크롤하여 보이는 대로 그립니다. 같은 문단, 배율, 위상, 격자로 등록한 타일은 기존 래스터에 합쳐지고, 다른 등록은 래스터를 바꿉니다. 회수는 타일 단위이며 프레임에 보이는 타일은 남겨 둡니다. `takeTextureStats`는 보관 중인 바이트와 지난 호출 뒤 올린 바이트를 알려 줍니다.

## 효과

경계 없는 blur, 색 행렬과 이들의 compose는 반투명일 때 필터 결과와 자식을 한 레이어로 합성합니다. 자식이 배경을 읽는 경우에만 격리 표면을 씁니다. 경계가 있는 blur, variableBlur, WGSL 장면 효과는 필터 결과만 섞은 뒤 자식을 그립니다. 반투명 레이어를 복원할 때 src 등 파괴적 블렌드는 거절합니다.

행렬 배경 필터는 프로그램을 실행하지 않습니다. 그때까지 그린 프레임을 행렬로 변환해 그 위에 다시 그립니다. 가변 blur는 sigma가 변하는 축 방향으로 먼저, 그다음 수직 방향으로 가우시안 패스를 실행합니다. `full`은 캡처한 픽셀을, `quarter`는 1/4 크기 사본을 흐립니다. 나머지 품질은 둘 다 흐린 뒤 기기 sigma가 4에서 8로 넘어가는 구간에서 각자의 비중을 곱해 더하므로 선명한 쪽 끝의 디테일이 남습니다. `dualKawase`는 피라미드 대신 이 가우시안 단계로 그립니다. [네 패널 비교](../../../sample/urivf-backdrop-opacity-app/README.ko.md)

프로그램은 `registerProgram`으로 표면마다 한 번 등록합니다. `urivf-wgsl`이 쓰는 그대로 WGSL, 진입점, WebGL2 GLSL, 두 바인딩 배치를 받습니다. 프레임에는 프로그램 ID와 매개변수만 들어갑니다. 장면 빌더는 효과마다 중간 텍스처 위의 패스를 계획합니다. 배경 필터는 이미 그린 내용을, 레이어 필터는 레이어를 읽습니다. 런타임 셰이더 paint는 별도 패스에서 색을 만들고, 그리기 명령이 그 결과로 채웁니다. WebGPU는 WGSL을, WebGL2는 GLSL을 실행합니다. `submit`은 프레임마다 필요했던 배경, 레이어, 셰이더 paint, 내장·앱 프로그램, 패스 수를 알려 줍니다.

## 한 프레임에 여러 표면

`stage`는 프레임을 보여 주지 않고 만들어 검사하고, `present`는 준비된 프레임을 보여 주며, `discard`는 버립니다. `submit`은 두 단계를 한 번에 합니다. 호스트 뷰가 프레임의 부분 사이에 있으면 SDK는 모든 부분을 각자의 표면에 준비한 뒤에야 보여 줍니다. 한 부분이라도 준비에 실패하면 모든 표면이 이전 프레임에 머뭅니다.

SDK가 크기 변경 동안 더 큰 backing을 유지하면 프레임은 backing의 일부에 그려집니다. `submit`은 backing 크기, 프레임이 덮는 `left..right`와 `0..bottom`, 배율을 받고 나머지를 투명하게 둡니다. `maxDimension`은 GPU가 받는 최대 너비·높이입니다. WebGPU는 adapter가 지원하는 텍스처 크기 전체를 요청합니다.

`submit`이 GPU에 아무것도 보내기 전에 실패하면 `frame-decode`, `frame-scene`, `frame-unsupported`, `frame-size`, `frame-render`, `surface-lost` 중 하나입니다. 프레임 상태를 알 수 없는 경우는 `frame-fence`(WebGL2가 명령을 받았지만 fence를 만들지 못함)와 `panic`뿐입니다. `poll`은 끝난 프레임을 한 번씩 돌려주고, 유실된 context의 프레임은 돌려주지 않습니다. `GPUDevice.destroy()`가 Vello의 매핑 버퍼를 해제하면 wgpu staging belt 안에서 trap이 납니다. SDK는 자기 device를 destroy하지 않고, GPU 프로세스 충돌은 이 버퍼를 해제하지 않습니다.

## 빌드와 테스트

저장소 루트에서 `npm run build:sdk`를 실행하면 잠긴 의존성으로 crate를 컴파일하고, 고정한 wasm-bindgen CLI를 실행하고, 로더를 컴파일합니다. 빌드는 cargo의 `--config`로 `simd128`을 켭니다. 환경 변수 `RUSTFLAGS`나 `CARGO_ENCODED_RUSTFLAGS`가 설정돼 있으면 cargo가 그 값만 쓰므로 빌드를 멈춥니다. crate 단위 테스트는 저장소 루트에서 실행합니다.

```powershell
cargo test --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/vello-wire.test.mjs Urivf/tests/vello-display.test.mjs
node Urivf/tests/vello-surfaces.browser.mjs
```

[`vello-wire.test.mjs`](../../tests/vello-wire.test.mjs)는 빌드한 모듈을 Node에서 실행해 TypeScript decoder와 같은 프레임을 받고 거절하는지 확인합니다. [`vello-surfaces.browser.mjs`](../../tests/vello-surfaces.browser.mjs)는 headless Chromium이 쓸 수 있는 GPU가 필요합니다. 같은 프레임을 WebGPU와 WebGL2에 그려 픽셀을 비교하고, SDK display를 크기 변경, GPU 프로세스 충돌이나 WebGL2 context 유실, 진행 중인 프레임이 있는 종료까지 실행합니다.

빌드한 샘플에서 프레임 하나의 메인 스레드 비용을 Ganesh와 비교하려면 `node Urivf/tests/vello-apps.browser.mjs frames`를 실행합니다. 측정 방법과 값은 [work6](../../../work6.md)에 있습니다.

## 라이선스

Urivf가 작성한 코드는 BSD-3-Clause입니다. 모듈에 링크된 Vello, wgpu와 그 의존성은 각자의 라이선스를 따르며, 생성된 `THIRD_PARTY_LICENSES.txt`에 나열됩니다. [Urivf 라이선스](LICENSE.md)
