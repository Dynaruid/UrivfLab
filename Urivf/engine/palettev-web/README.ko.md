# Urivf 웹 palettev 렌더러

[English](README.md) | **한국어**

`@urivf/palettev-web`은 Urivf Web 프레임을 [palettev](../../../packages/palettev/README.md)로 브라우저 canvas에 그립니다. WebGPU와 WebGL2 두 경로가 있고, 둘 다 wgpu의 같은 실행기로 그립니다. [SDK](../../sdk/README.ko.md)는 렌더 프로필 `palettev-webgpu`, `palettev-webgl2`로 이 렌더러를 선택합니다. 이미지 디코딩, 경로 질의와 문단 조판은 이 모듈이 직접 합니다. palettev 뷰는 CanvasKit을 불러오지 않습니다.

선택해서 쓰는 렌더러이고 기본 프로필은 `ganesh-webgl2`입니다. 도형, 그라디언트, 이미지, 블렌드 모드, 클립, 레이어, 그림자, blur, 글자, 효과, 캡처를 그리며 종류마다 Ganesh와 픽셀로 비교했습니다. 다르게 그리거나 그리지 않는 것은 [글자](#이미지와-문단), [도형](#도형-클립-레이어), [효과](#효과)에 적었습니다.

프레임은 두 단계 검사를 통과해야 GPU로 갑니다. 그래서 일부가 빠진 프레임을 그리지 않습니다.

- 장면 변환기가 모든 명령을 읽습니다. 위에 적은 종류를 모두 받고, WGSL 없는 SkSL 프로그램이나 파괴적 합성과 blur 마스크의 조합처럼 엔진 어디서도 그리지 않는 것을 거절합니다. 오류에 첫 미지원 명령, 그 명령을 감싼 picture, 효과, 미지원 명령 전체의 opcode가 들어갑니다. SDK는 이 분류를 [`palettev/support.ts`](../../sdk/src/backends/browser/palettev/support.ts)에 두고, crate 테스트가 모듈을 이 표와 대조합니다.
- 장면의 그리기는 목록([`draws.rs`](rust/draws.rs))에 담겼다가 프레임을 표시할 때 palettev로 갑니다. palettev는 한번 받은 그리기를 되돌리지 못하기 때문입니다. 레이어가 palettev에 허용한 텍스처 메모리보다 많이 필요한 프레임은 이 단계에서 `frame-size`로 거절합니다.

## 구성

- [`rust/`](rust/lib.rs)는 crate입니다. `wasm32-unknown-unknown` 모듈 하나에 두 GPU 경로가 들어 있습니다. palettev는 `wgpu`와 `swash` 기능을 켜고, wgpu 31은 `webgpu`와 `webgl` 백엔드를 함께 켭니다. palettev는 표면이 연 device로, 엔진이 준 텍스처에 그립니다. 텍스처, 패스 순서, 제출은 엔진이 맡습니다. 표면을 열 때 프로필의 백엔드 하나만 가진 `Instance`를 만들고, adapter가 다른 백엔드를 쓰면 `backend-mismatch`로 멈춥니다. 표면의 `backend`가 실제로 그리는 백엔드이고 `api`가 요청한 프로필의 API입니다. 모듈은 `opt-level = 3`으로 컴파일합니다. 이미지 코덱은 `image` 0.25의 PNG, JPEG, GIF, WebP, BMP, ICO 디코더와 색 프로필을 sRGB로 옮기는 `moxcms`입니다. Skia는 링크하지 않습니다.
- [`src/loader.ts`](src/loader.ts)는 `@urivf/palettev-web/loader`로 내보내는 로더입니다. 런타임을 내려받아 파일마다 매니페스트와 대조하고, 페이지당 모듈을 한 번 시작한 뒤 표면과 뷰 자원 저장소를 엽니다.

## 런타임

패키지 빌드가 아래 파일을 `dist/runtime`에 씁니다. `urivf.renderProfiles`에 palettev 프로필을 넣은 앱만 이 패키지를 설치하고 이 파일을 `runtime/palettev/`에서 제공합니다. 다른 앱에는 들어가지 않습니다. 빌드는 모듈에 palettev, wgpu의 GL 백엔드(glow, naga)와 Parley가 링크됐는지, lock 파일에 wgpu와 naga가 31 한 버전씩만 있는지 확인합니다.

| 파일 | 내용 |
| --- | --- |
| `manifest.json` | 스키마 `urivf.palettev/v1`, 로더 ABI, 패키지 버전, 고정한 엔진 버전(`palettev`, `wgpu`, `parley`, `wasmBindgen`), 아래 두 파일의 SHA-256 |
| `palettev-web.mjs` | wasm-bindgen JavaScript 바인딩 |
| `palettev-web.wasm` | 모듈 |
| `THIRD_PARTY_LICENSES.txt` | 모듈에 링크된 모든 Rust crate의 라이선스 표기와 라이선스 본문 |

모듈은 WebAssembly SIMD가 필요 없습니다. SIMD를 켜도 샘플 앱의 프레임 비용 차이가 3% 안이라 끄고 빌드합니다. Rust가 `wasm32-unknown-unknown`에 켜는 기능 가운데 브라우저에 가장 늦게 들어온 것은 참조 형식입니다. 그중 하나라도 없는 브라우저에서는 `module`로 실패합니다.

`loadPalettev`는 `stage`가 든 `PalettevError`로 실패합니다. 잘못된 매니페스트(`manifest`), 받을 수 없는 파일(`missing-file`), 크기나 해시 불일치(`integrity`), 시작하지 못한 모듈(`module`), 브라우저가 제공하지 않는 GPU(`webgpu-unavailable`, `webgpu-adapter`, `webgpu-device`, `webgpu-surface`, `webgl2-context`, `webgl2-adapter`, `webgl2-device`, `webgl2-surface`)를 구별합니다. 한 API가 없다고 다른 API로 바꿔 열지 않습니다. `palettev-webgl2`는 `navigator.gpu`가 없는 브라우저에서도 열립니다.

WebGL2 경로는 런타임을 불러온 창이 만든 canvas가 필요합니다. 다른 창의 canvas는 `canvas-realm`으로 거절합니다. 모듈은 wgpu보다 먼저 `alpha`와 `premultipliedAlpha`를 켠 WebGL2 context를 만들고, wgpu는 같은 context를 받습니다. wgpu의 GL 표면은 합성 방식을 `Opaque`로만 알리지만 RGBA8 텍스처에 그려 alpha째 drawing buffer로 옮기므로, canvas는 WebGPU의 premultiplied 표면과 같이 뒤의 DOM 위에 합성됩니다.

## 렌더 파이프라인 미리 컴파일

WebGPU에서 브라우저는 렌더 파이프라인을 처음 만들 때 컴파일하고, 그동안 프레임을 보여 주지 않습니다. Galaxy S25(Adreno, WebView 159)에서는 하나에 약 150 ms가 걸려, 그릴 때마다 만들면 Cupertino 2의 Profile 탭에 처음 들어갈 때 파이프라인 17개 때문에 0.9~1.3초 동안 프레임이 멈춥니다. `createRenderPipelineAsync`로 요청한 파이프라인은 프레임과 따로 컴파일됩니다.

[palettev](../../../packages/palettev/README.md#render-pipelines)는 파이프라인을 종류 25개와 변형으로 나누어 코드에 두고, 표면이 열릴 때 종류마다 기본 변형 하나와 앱이 자주 쓰는 변형을 합쳐 92개를 요청합니다. 모듈은 캡처와 합성 패스, 기본 효과 7개의 파이프라인을 더합니다. 그래서 표면 하나가 101개를 미리 요청하고, 앱이 등록한 효과 프로그램은 등록할 때 요청합니다. 로더의 [`src/pipelines.ts`](src/pipelines.ts)가 이 요청을 받습니다.

- **선언** — 표면을 열 때 모듈이 device를 로더에 넘기고 선언 함수를 받습니다. 선언을 열어 둔 동안 device에 요청한 `createRenderPipeline`은 로더가 `createRenderPipelineAsync`로 요청하고, 호출한 쪽에는 그리는 데 쓰지 않는 객체를 줍니다. 나중에 그리면서 같은 내용의 파이프라인을 요청하면 컴파일해 둔 것을 돌려줍니다. 브라우저가 같은 내용의 파이프라인을 하나로 두는지에 기대지 않습니다. 컴파일된 파이프라인은 device가 살아 있는 동안 붙들어 둡니다.
- **순서** — 표면이 열 때 선언한 것 중 앞의 41개를 먼저 시작하고, 나머지는 코어 수의 절반(1~4개)씩 요청합니다. 앞의 41개는 샘플의 첫 화면들이 쓰는 것입니다. 배경 캡처, 스텐실 없이 그리는 삼각형과 띠의 변형, 스텐실이 있는 패스에서 클립 없이 그리는 것 순서입니다. 컴파일 시간의 대부분은 프래그먼트 셰이더이고, 브라우저는 같은 셰이더의 결과를 다음 파이프라인에 다시 쓰지만 동시에 요청하면 저마다 컴파일합니다. 그래서 셰이더마다 첫 파이프라인 하나만 먼저 요청하고, 끝나면 같은 셰이더의 나머지를 요청합니다. 나중에 선언한 앱의 효과는 남은 것들보다 앞에 섭니다.
- **기다림** — 컴파일 중인 파이프라인으로 그리면 브라우저가 프레임 안에서 한 번 더 컴파일합니다. 그래서 선언에는 번호가 있고, 모듈은 준비한 프레임이 어느 선언의 파이프라인으로 그리는지 알립니다(`awaited`). 표면을 열 때의 선언과, 프레임이 거치는 효과·캡처·합성 패스의 선언입니다. 그 선언의 앞 41개가 컴파일 중이면 디스플레이의 `submit`이 프레임을 `busy`로 돌려보내고, 끝나면 같은 프레임을 다시 받습니다. 새로 만든 프레임은 기다리는 중에도 한 번 `stage`해서 그 프레임이 쓰는 효과의 컴파일을 시작합니다. `canBuildFrame`은 막지 않으므로 페이지는 컴파일과 나란히 위젯을 만듭니다. 5초가 지나면 기다리지 않습니다.
- **저널** — 그래도 프레임 안에서 만들어지는 파이프라인이 있습니다. 어느 선언에도 없던 것(`unseen`)과, 선언했지만 차례가 오기 전에 프레임이 먼저 온 것(`late`)입니다. 로더는 둘을 셰이더와 레이아웃의 설정과 함께 `localStorage`의 `urivf:palettev:pipelines`에 남기고, 다음에 표면을 열 때 앞의 41개와 함께 컴파일해 첫 프레임이 기다리게 합니다. 여덟 번 방문하는 동안 한 번도 그리지 않은 것은 빠지고, 256개까지 둡니다. 런타임이 바뀌면(매니페스트의 해시) 저널을 버리고, 브라우저가 거절한 파이프라인은 지웁니다. 패키지에 든 저널은 없습니다. 셰이더나 파이프라인 상태를 바꿔도 따로 기록할 것이 없습니다.
- **수** — `RenderTelemetry.pipelines`가 페이지의 표면들이 미리 요청한 수(`declared`), 그릴 때 이미 컴파일되어 있던 수(`ahead`), `late`, `unseen`을 알립니다. 뒤의 둘이 프레임 안에서 만든 수입니다.
- Chromium 계열 브라우저와 WebView, Firefox에서 켭니다. 확인하지 않은 브라우저에서는 끄고, 전처럼 그릴 때 만듭니다.

Windows의 Chromium 156에서 빈 저장소로 샘플을 열어 둘러본 결과입니다.

| 샘플 | 미리 요청 | 그린 것 | 프레임 안에서 만든 것 |
| --- | --- | --- | --- |
| Cupertino 2, 탭 여섯 개와 대화상자, 메뉴 | 101 | 58 | 0 |
| 어두운 모드의 Cupertino 2, 메뉴 | 101 | 37 | 0 |
| Testbed 3 | 101 | 34 | 0 |
| Testbed 3의 플랫폼 뷰와 장면 효과 (표면 셋) | 305 | 35 | 1 |
| Backdrop Opacity | 101 | | 0 |
| Shallow Water | 106 | | 0 |

남는 경우는 셋입니다.

- 프레임은 앞의 41개만 기다립니다. 앱을 열자마자 그 뒤 차례의 변형(스텐실이 있는 패스에서 클립 모양이나 마스크 아래에 그리는 것 등)으로 그리면 프레임 안에서 만듭니다. 샘플 넷의 첫 화면에서는 Chromium 156과 Firefox 159 모두 0개입니다.
- 플랫폼 뷰의 전경 canvas는 실행 중에 자기 device로 열립니다. 열자마자 프레임을 그리므로 위 표의 1개처럼 `late`가 생길 수 있습니다.
- `palettev-webgl2`는 미리 만들지 않습니다. WebGL2는 파이프라인을 만들 때 프로그램을 링크하는데, wgpu 31은 셰이더가 같아도 파이프라인마다 프로그램을 따로 링크합니다. 목록이 87개일 때 미리 만들면 Cupertino 2가 첫 프레임 전에 프로그램 90개를 링크했고, 만들지 않으면 13개였습니다.

`node Urivf/tests/palettev-apps.browser.mjs pipelines`는 샘플마다 첫 화면이 프레임 안에서 파이프라인을 만들지 않는지, 효과의 파이프라인이 처음 그릴 때 만들어지지 않는지, 첫 방문이 프레임 안에서 만든 것을 두 번째 방문은 만들지 않는지, GPU가 거절한 파이프라인이 없는지 확인하고 위 표의 수를 출력합니다.

## 프레임

표면은 `encodeFrame(frame, resolve, { format: 'web' })`의 바이트를 읽고 `decodeWebFrame`과 같은 구조를 검사합니다. 헤더와 길이, 최대 4096개 레코드, 유한수, 그리는 명령 앞의 paint, 각 명령이 선언한 연속 행, 자원 식별자, 플래그 마스크, save 균형과 최대 32단계 레이어 중첩입니다. 등록한 picture는 합쳐서 96 MiB 분량의 레코드까지 보관합니다.

## 뷰 자원

`runtime.openResources()`는 뷰 하나의 자원 저장소를 엽니다. canvas와 GPU가 필요 없으므로 표면을 열기 전에도 쓰고, 장치를 잃어 표면을 다시 열어도 내용이 남습니다. 저장소는 이미지 픽셀을 premultiplied sRGB RGBA8로 보관하고, 이미지 코덱을 열고, 경로 질의에 답하고, 폰트와 문단 레이아웃을 가집니다. 뷰 하나가 이미지 1024개와 256 MiB, 폰트 64개까지 가집니다.

- **이미지** — `decodeImage`는 정지 이미지나 애니메이션의 첫 프레임을 원래 크기로 바로 디코딩합니다. `openCodec`은 헤더만 읽어 크기, 미디어 형식, 프레임 수, 반복 횟수와 프레임별 지속 시간을 알리고 `nextFrame`을 부를 때마다 한 프레임을 디코딩합니다. 목표 크기를 주면 선형 필터로 줄이거나 늘립니다. 인코딩된 입력은 16 MiB, 한 변 8192픽셀, 16,777,216픽셀, 4096프레임까지 받습니다. EXIF 방향은 바로 세우고, ICC 프로필이 있는 RGB 이미지는 sRGB로 옮깁니다. 읽지 못한 입력은 `image-decode`, 한도를 넘은 입력은 `image-size`, 저장소 한도는 `image-budget`으로 실패합니다.
- **픽셀** — `addImage`는 straight 또는 premultiplied RGBA 행을 받습니다. SDK는 브라우저의 `ImageDecoder`가 디코딩한 프레임을 이 경로로 넣습니다. `imagePixels`와 `imagePng`는 보관한 픽셀을 돌려줍니다.
- **경로 질의** — `contains`는 프레임에 실리는 것과 같은 경로 행을 받아 [`geometry.rs`](rust/geometry.rs)의 도형 변환으로 kurbo 경로를 만들고 winding 수로 판정합니다. 닫히지 않은 윤곽은 채울 때처럼 닫고, 윤곽선 위의 점은 안쪽으로 봅니다.
- **텍스트** — `addFont`는 TrueType, OpenType, 컬렉션, WOFF와 WOFF2 파일을 16 MiB까지 받습니다. 시스템 폰트는 쓰지 않습니다. `openFontSet`은 카탈로그 하나가 쓰는 폰트를 순서대로 묶습니다. `shapeText`는 SDK가 쓴 텍스트 설명을 한 번 shaping하고, 집합의 어느 폰트에도 없는 코드 포인트를 돌려줍니다. `layoutParagraph`는 그 결과를 폭에 맞춰 줄로 나누고 높이, 기준선, 고유 너비, 줄과 인라인 요소의 상자를 돌려줍니다. 폭만 다른 문단은 shaping을 함께 씁니다. `paragraphBoxes`, `paragraphPosition`, `paragraphGrapheme`, `paragraphWord`, `paragraphLine`은 그 레이아웃에 UTF-16 오프셋으로 답합니다. 줄 높이, 기준선, 말줄임표와 상자는 SkParagraph가 보고하는 값을 따릅니다. 폰트를 놓아도 그것으로 조판한 텍스트가 바이트를 보유합니다.

표면은 텍스처만 가집니다. `registerStoredImage`는 저장소의 이미지를 식별자로 받아 그 표면의 텍스처로 올립니다. 손실 뒤에 연 표면도 같은 호출로 저장소에서 다시 올립니다. `registerStoredParagraph`는 저장소의 문단을 참조로 받습니다. 복사도 업로드도 없습니다.

## 캡처

`renderImage`는 기록한 프레임을 표면이 따로 가진 텍스처에 프레임 단위 하나를 한 픽셀로 그리고, 그 텍스처를 이미지로 등록합니다. 뒤의 프레임은 식별자로 그 텍스처를 그리므로 픽셀을 읽어 다시 올리지 않습니다. 기록은 표면이 가진 picture, 이미지, 문단, 프로그램으로 그리고, `stage`와 같은 단계로 실패합니다. 실패하면 텍스처를 남기지 않습니다.

`readImage`는 그 텍스처를 `copy_texture_to_buffer`로 버퍼에 복사하고 `map_async`로 읽어 premultiplied RGBA 행을 위에서부터 돌려줍니다. 버퍼의 행은 256바이트 단위이므로 패딩을 걷어 내고, WebGPU의 BGRA 대상은 RGBA로 바꿉니다. 메인 스레드는 기다리지 않습니다. WebGL2에서는 뒤따르는 `poll`이 결과를 내보냅니다. 표면을 잃거나 닫으면 읽기는 실패합니다. 텍스처는 표면마다 따로 있으므로 다른 표면과 손실 뒤의 표면은 같은 기록으로 다시 그립니다. `encodePng`는 읽은 행을 PNG로 만듭니다.

`drawNow`는 프레임의 한 구역을 그려, 돌아오기 전에 그 픽셀을 같은 형식의 행으로 돌려줍니다. Android의 배경 흐림처럼 프레임의 일부를 네이티브 뷰 위에 직접 보여 주는 호스트는 픽셀을 프레임과 함께 받아야 합니다. GPU를 기다리는 호출은 이것뿐입니다. WebGPU 버퍼의 map은 뒤의 태스크에서야 끝나므로, WebGPU에서는 같은 장치의 `OffscreenCanvas`에 그리고 2D 캔버스로 복사해 읽습니다. WebGL2에서는 텍스처에 그리고 `readPixels`로 읽습니다. 표면의 canvas는 보이던 것을 그대로 유지합니다.

## 이미지와 문단

`registerImage`는 premultiplied RGBA8 픽셀을 표면마다 한 번 올립니다. 표면의 이미지 텍스처는 캡처를 포함해 합쳐서 256 MiB까지입니다.

문단은 픽셀로 받지 않습니다. 프레임의 문단 명령은 표면이 `registerStoredParagraph`로 받은 레이아웃을 ID와 세대로 가리킵니다. 장면은 레이아웃이 고른 폰트, 크기, 가변 좌표와 글리프 위치를 받습니다. 줄마다 배경, 그림자, 글리프, 장식 순서이고 클립과 대상 밖의 줄은 건너뜁니다. 없는 문단이나 다른 세대는 GPU에 보내기 전에 `frame-scene`으로 실패합니다. 전경 paint에 블렌드 모드가 있으면 글리프를 run마다 그 모드의 레이어로 그리고, `hardLight`처럼 아래 픽셀을 읽는 모드는 오프스크린 텍스처를 하나 씁니다. 전경이나 배경 paint에 셰이더나 필터가 있는 문단, 배경 paint에 블렌드 모드가 있는 문단, 전경 paint가 `srcIn` 같은 파괴적 블렌드 모드인 문단, 원근 변환 아래의 문단은 `frame-unsupported`입니다.

글리프는 SkParagraph가 그리는 자리에 놓습니다. 기준선은 줄 위쪽에서 ascent를 반올림한 만큼 내려온 위치입니다. 줄이 대상의 가로나 세로 축을 따르면 줄에 수직인 방향은 정수 픽셀, 줄 방향은 1/4픽셀에 맞추고, 그 밖에는 두 방향 모두 1/4픽셀에 맞춥니다. CanvasKit이 쓰는 FreeType의 light 힌팅처럼 자동 힌터만 쓰도록, 저장소는 폰트 사본에서 힌트 프로그램을 비워 둡니다. 밑줄은 descender를 피하지 않습니다.

- **똑바로 선 글자**는 글자 크기가 기기 픽셀로 92 이하이면 palettev의 글리프 아틀라스에서 그립니다. 아틀라스는 1 MiB짜리 장으로 늘고, 64 MiB를 넘으면 새로 만듭니다. 새로 만든 캔버스도 표면을 열 때 정한 방식으로 제출합니다.
- **그 밖의 글자**는 경로로 그립니다. 회전하거나 기울어지거나 한쪽으로 늘어난 글자, 외곽선 글자, 더 큰 글자, 합성 굵게와 기울임입니다. [`outline.rs`](rust/outline.rs)가 Skia와 같은 폭과 기울기로 윤곽선을 만듭니다. 축을 따르는 글자는 경로로 그릴 때도 픽셀 행에 맞추고, 합성 기울임과 글자 크기가 162픽셀 이상인 글자는 맞추지 않습니다.
- **색 글리프**는 표면의 텍스처이고 합쳐서 64 MiB까지 가집니다. 비트맵 이모지는 절반씩 줄인 크기와 함께 올립니다. COLR 버전 0과 1의 글리프는 장면 변환기가 GPU에서 한 번 그립니다([`colr.rs`](rust/colr.rs)). 이때 반복·대칭 그라디언트는 끝 색을 늘여 그립니다.

palettev는 글리프의 커버리지를 그대로 칠하고, Skia는 글자 색에 맞춰 조정합니다. 그래서 어두운 글자는 Ganesh보다 진하고, 어두운 바탕의 밝은 글자는 옅습니다. 글자가 작을수록 차이가 큽니다. 검은 글자의 잉크는 기기 픽셀 12에서 26%, 40에서 7% 많습니다.

`takeTextureStats`는 이미지 수와 바이트, 표면이 받은 문단 수, 글리프 텍스처 수와 바이트, 글리프 아틀라스의 바이트를 알려 줍니다. 조판이 SkParagraph와 다른 경우는 [work7](../../../history/26/12/20/work7-summary.md#skparagraph와-다른-경우)에 있습니다.

## 도형, 클립, 레이어

도형, `clamp` 그라디언트, 사각형 클립과 둥근 클립만 있는 프레임은 렌더 패스 하나로 그립니다. 그룹으로 합쳐야 하는 레이어, `multiply`처럼 palettev가 그리기 하나에 줄 수 없는 블렌드 모드, blur에는 오프스크린 텍스처가 하나씩 더 듭니다. WebGPU에서는 이 텍스처를 다음 패스와 프레임이 다시 씁니다. 브라우저는 버린 텍스처를 가비지 컬렉션 때에야 회수하므로, 프레임마다 새로 만들면 그리는 일보다 GPU를 더 오래 붙잡습니다. palettev는 밖에서 만든 텍스처를 받지 않으므로, 장면 패스를 기록하는 동안 표면이 연 device의 `createTexture`에 [`passes.rs`](rust/passes.rs)가 대신 답합니다.

한 프레임의 명령 버퍼는 모아서 제출하되, WebGPU에서는 제출 하나에 장면을 하나까지만 넣습니다. palettev는 장면마다 정점, 인덱스, 유니폼을 같은 버퍼에 복사하고, 그 복사를 돌려주는 명령 안에 넣습니다. 갤럭시 S25(Adreno 8xx, WebView 159)의 WebGPU에서는 여러 장면을 함께 제출하면 글자와 도형의 삼각형이 빠졌고, 하나씩 제출하거나 버퍼를 따로 주면 온전했습니다.

- **가장자리** — palettev가 안티앨리어싱하고, Ganesh와는 가장자리가 지나는 픽셀 안에서 다릅니다. 스스로 교차하는 `evenOdd` 경로는 안쪽 가장자리가 최대 한 픽셀 넓습니다. 폭이 약 2픽셀보다 좁은 채우기는 CPU에서 만든 커버리지 마스크로 그려 가는 선의 농도를 지킵니다.
- **그라디언트** — `clamp` 타일 모드로 그립니다. `repeat`, `mirror`, `decal`은 거절합니다.
- **이미지** — 두 방향으로 반복할 수 있습니다. `mirror`와 `decal` 타일 모드는 거절하고, cubic 샘플링은 linear로 그립니다. nine-patch 조각처럼 이미지의 일부만 쓰는 그리기는 처음 그리는 프레임에 그 부분을 별도 텍스처로 복사하고, 그리는 동안 다시 씁니다.
- **클립** — 사각형, 타원, 반경이 하나인 둥근 사각형은 셰이더가 계산합니다. 그 밖의 경로, 네 모서리 반경이 다른 사각형, 겹친 둥근 클립은 CPU에서 만든 커버리지 마스크를 거칩니다. 클립이 멈춰 있거나 정수 픽셀만큼 움직이면 마스크를 다시 쓰고, 픽셀의 일부만큼 움직이거나 모양이 바뀌면 텍스처까지 다시 만듭니다. 곡선 클립은 명령이 딱딱한 가장자리를 요청해도 안티앨리어싱합니다.
- **레이어** — 투명도 1, `srcOver`, 필터 없음이고 안의 그리기가 모두 `srcOver`이면 결과가 같으므로 레이어를 열지 않습니다. 그리기 하나만 감싼 레이어는 그 그리기에 합칩니다.
- **그림자** — 둥근 사각형과 원의 그림자는 Ganesh의 감쇠에 맞춘 상자 그라디언트 두 개로 그리고 오프스크린 텍스처를 쓰지 않습니다. 다른 모양의 그림자와 모든 `MaskFilter.blur`는 가우시안 blur 레이어에 그립니다. 이런 blur 하나가 메인 스레드 시간 0.05–0.15 ms를 쓰며, Ganesh의 몇 배입니다. 시그마가 기기 픽셀로 8 이상이고 레이어에 단색 도형 하나만 있으면, 시그마가 4~6픽셀이 되도록 줄인 텍스처에 도형을 그려 거기서 흐리고, 채우기 색으로 다시 늘려 그립니다. 도형 클립 안에 이런 blur 하나만 있으면 커버리지 마스크를 만들지 않고 클립의 윤곽을 blur로 채웁니다. Cupertino 메뉴의 그림자는 열리는 동안 매 프레임 이렇게 그립니다.

## 효과

레이어와 배경에서 `dilate`와 `erode`는 반경에 기기 배율을 곱하고 반올림해 축마다 채널별 최댓값과 최솟값을 구합니다. 반경이 0인 축은 건너뛰며 입력 밖은 투명한 검정입니다. `linearToSrgb`와 `srgbToLinear`는 알파를 나눠 색을 변환한 뒤 다시 곱합니다. `colorMode`는 지정색을 입력 위에 얹는 `srcOver`만 지원합니다. `compose`는 안쪽부터 실행합니다. 공통 패스는 회전과 반전이 없는 양의 균일 배율에서 동작합니다.

`WgslEffectAsset`에는 컴파일러의 `effect.json`에서 `webgl2`를 제외한 필드와 `bindings: webgl2.bindings`를 넣습니다. 기존 `effect.json`도 그대로 쓸 수 있습니다. 등록할 때 WGSL 진입점과 실제 바인딩을 확인합니다. GPU 파이프라인 생성은 첫 사용 시점입니다.

경계 없는 blur, 색 행렬, 위 필터와 이들의 compose는 반투명일 때 필터 결과와 자식을 한 레이어로 합성합니다. 자식이 배경을 읽거나 부모의 픽셀이 필요한 합성에서는 격리 표면을 씁니다. 경계가 있는 blur, variableBlur, WGSL 장면 효과는 필터 결과만 섞은 뒤 자식을 그립니다. 레이어를 복원할 때 파괴적 합성은 레이어 경계와 현재 클립 안에서 적용합니다.

- 이미지와 nine-patch, 이미지 셰이더는 별도 텍스처에 paint 알파와 색 필터를 적용하고, 요청한 경우 마지막에 색을 반전합니다. nine-patch 조각은 같은 결과를 참조합니다.
- 런타임 셰이더 paint는 보이는 영역을 역변환해 로컬 축으로 그린 뒤 원래 변환으로 샘플링합니다. 회전해도 셰이더의 기준점은 도형을 따라갑니다. 역행렬이 없는 변환은 거절합니다.
- 경로 차집합은 단순 도형과 `evenOdd`에서는 바깥 사각형을 추가합니다. 일반 `nonZero` 경로에서는 원래 픽셀과 경로 마스크를 보관하고 배경을 읽거나 클립을 닫을 때 제외 영역을 복원합니다.
- `clear`, `src`, `srcIn`, `dstIn`, `srcOut`, `dstATop`, `modulate`는 기존 화면, 도형을 그린 색, 도형의 픽셀별 커버리지를 따로 읽습니다. 투명한 `src`도 도형 안쪽만 지웁니다. 이 패스는 상하 반전이나 CPU 픽셀 읽기를 하지 않습니다.

행렬 배경 필터는 프로그램을 실행하지 않습니다. 그때까지 그린 프레임을 행렬로 변환해 그 위에 다시 그립니다. 가변 blur는 sigma가 변하는 축 방향으로 먼저, 그다음 수직 방향으로 가우시안 패스를 실행합니다. `full`은 캡처한 픽셀을, `quarter`는 1/4 크기 사본을 흐립니다. 나머지 품질은 둘 다 흐린 뒤 기기 sigma가 4에서 8로 넘어가는 구간에서 각자의 비중을 곱해 더하므로 선명한 쪽 끝의 디테일이 남습니다. `dualKawase`는 피라미드 대신 이 가우시안 단계로 그립니다. [네 패널 비교](../../../sample/urivf-backdrop-opacity-app/README.ko.md)

행렬 필터가 걸린 레이어는 자기 텍스처에 그린 뒤 행렬이 정한 샘플링 품질로 변환해 되돌려 그립니다. 텍스처는 행렬이 클립 안으로 들여오는 범위를 덮으므로 클립이나 캔버스 밖의 내용도 담습니다. 사방에 2픽셀을 더하고, 레이어에 경계가 있으면 그 안으로 줄입니다. 대상의 두 배와 2048픽셀보다 큰 레이어는 줄여서 그립니다. 역행렬이 없는 행렬은 아무것도 그리지 않습니다.

프로그램은 `registerProgram`으로 표면마다 한 번 등록합니다. `urivf-wgsl`이 쓰는 그대로 WGSL, 진입점, 두 바인딩 배치를 받습니다. 프레임에는 프로그램 ID와 매개변수만 들어갑니다. 장면 빌더는 효과마다 중간 텍스처 위의 패스를 계획합니다. 배경 필터는 이미 그린 내용을, 레이어 필터는 레이어를 읽습니다. 런타임 셰이더 paint는 별도 패스에서 색을 만들고, 그리기 명령이 그 결과로 채웁니다. 두 경로 모두 WGSL을 실행하고, WebGL2에서는 wgpu가 GLSL로 옮깁니다. 프로그램의 GLSL 산출물은 쓰지 않으므로 WGSL 없이 GLSL만 가진 효과는 두 프로필에서 거절합니다. wgpu가 만든 GLSL은 유니폼 구조체를 std140 블록에 둡니다. std140은 행이 둘인 행렬의 열마다 16바이트를 쓰고 블록을 16바이트 단위로 끝내므로 WGSL 배치와 크기·위치가 다를 수 있습니다. 그래서 WebGL2 장치에서는 프레임이 싣고 온 std140 매개변수 바이트를 그대로 묶고, 모듈의 유니폼 구조체 크기를 std140 크기에 맞춰 넘깁니다. WebGPU에서는 같은 바이트를 WGSL 배치로 옮겨 묶습니다. `submit`은 프레임마다 필요했던 배경, 레이어, 셰이더 paint, 내장·앱 프로그램, 패스 수를 알려 줍니다.

## 한 프레임에 여러 표면

`stage`는 프레임을 보여 주지 않고 만들어 검사하고, `present`는 준비된 프레임을 보여 주며, `discard`는 버립니다. `submit`은 두 단계를 한 번에 합니다. 호스트 뷰가 프레임의 부분 사이에 있으면 SDK는 모든 부분을 각자의 표면에 준비한 뒤에야 보여 줍니다. 한 부분이라도 준비에 실패하면 모든 표면이 이전 프레임에 머뭅니다.

SDK가 크기 변경 동안 더 큰 backing을 유지하면 프레임은 backing의 일부에 그려집니다. `submit`은 backing 크기, 프레임이 덮는 `left..right`와 `0..bottom`, 배율을 받고 나머지를 투명하게 둡니다. `maxDimension`은 GPU가 받는 최대 너비·높이입니다. WebGPU는 adapter가 지원하는 텍스처 크기 전체를 요청합니다. WebGL2는 `Limits::downlevel_webgl2_defaults()`에서 출발해 context의 텍스처·버퍼 한계를 받고, drawing buffer 한계도 함께 적용합니다.

`submit`이 GPU에 아무것도 보내기 전에 실패하면 `frame-decode`, `frame-scene`, `frame-unsupported`, `frame-glyphs`, `frame-size`, `frame-render`, `surface-lost` 중 하나입니다. 프레임 상태를 알 수 없는 경우는 `panic`뿐입니다. 프레임의 완료는 두 경로 모두 `Queue::on_submitted_work_done`으로 받습니다. `poll`은 장치를 기다리지 않고 한 번 진행시킨 뒤 끝난 프레임을 한 번씩 돌려주므로, WebGL2에서는 새 프레임이 없어도 불러야 완료가 나옵니다. 유실된 장치나 context의 프레임은 돌려주지 않습니다. 표면에는 GPU를 기다리는 `finish`가 없습니다. SDK는 자기 device를 `GPUDevice.destroy()`로 없애지 않습니다.

## 빌드와 테스트

저장소 루트에서 `npm run build:sdk`를 실행하면 잠긴 의존성으로 crate를 컴파일하고, 고정한 wasm-bindgen CLI를 실행하고, 로더를 컴파일합니다. crate 단위 테스트는 저장소 루트에서 실행합니다.

```powershell
cargo test --locked --manifest-path Urivf/engine/palettev-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/palettev-wire.test.mjs Urivf/tests/palettev-pipelines.test.mjs Urivf/tests/engine-display.test.mjs Urivf/tests/engine-resources.test.mjs Urivf/tests/engine-text.test.mjs
node Urivf/tests/palettev-surfaces.browser.mjs
node Urivf/tests/palettev-ganesh.browser.mjs
```

[`palettev-wire.test.mjs`](../../tests/palettev-wire.test.mjs)는 빌드한 모듈을 Node에서 실행해 TypeScript decoder와 같은 프레임을 받고 거절하는지 확인합니다. [`palettev-pipelines.test.mjs`](../../tests/palettev-pipelines.test.mjs)는 호출만 세는 device로 파이프라인의 선언과 기다림, 저널의 기록과 방문마다의 정리, 컴파일 순서를 확인합니다. [`engine-resources.test.mjs`](../../tests/engine-resources.test.mjs)는 같은 모듈로 [이미지 자료](../../tests/images)를 디코딩하고 경로 질의와 캡처의 참조 수명을 확인합니다. [`engine-text.test.mjs`](../../tests/engine-text.test.mjs)는 고정 폰트로 한글·영문 조판, 폭 변경, 커서 왕복, 오른쪽에서 왼쪽으로 쓰는 글, 이모지, 나중에 등록한 대체 폰트와 WOFF·WOFF2를 확인합니다. `engine-*` 검사는 [Graphite 모듈](../graphite-web/README.ko.md)이 빌드되어 있으면 같은 항목을 그 모듈로도 실행합니다. [`palettev-surfaces.browser.mjs`](../../tests/palettev-surfaces.browser.mjs)는 headless Chromium이 쓸 수 있는 GPU가 필요합니다. 같은 프레임을 WebGPU와 WebGL2에 그려 픽셀을 비교하고, 각 표면이 프로필의 wgpu 백엔드로 그리는지 확인하고, 체크무늬 DOM 위에서 투명·반투명·불투명 영역을 오프스크린 픽셀과 화면 캡처로 따로 비교한 뒤, SDK display를 크기 변경, GPU 프로세스 충돌이나 WebGL2 context 유실, 진행 중인 프레임이 있는 종료까지 실행합니다. 브라우저 디코더와 모듈 코덱의 픽셀을 비교하고, 캡처를 본 표면과 전경 표면에 그리고 읽는 검사도 여기서 합니다. 거절된 프레임이 canvas를 그대로 두는지도 확인합니다. [`palettev-ganesh.browser.mjs`](../../tests/palettev-ganesh.browser.mjs)도 같은 GPU가 필요합니다. 도형, 그라디언트, 이미지, 블렌드 모드, 클립, 레이어, blur, 그림자, 글자, 이모지 프레임 728개를 Ganesh, WebGPU, WebGL2로 그려 묶음마다 Ganesh와의 차이가 한도 안인지, 도형과 일반 글자 프레임이 패스 하나로 그려지는지 확인합니다. 인자로 묶음 이름을 주면 그 묶음만 돌리고, `--save <폴더>`는 그림을 저장합니다.

`node Urivf/tests/palettev-apps.browser.mjs <묶음>`은 빌드한 샘플을 Ganesh와 비교합니다. 묶음은 `panels`, `testbed`, `cupertino`, `effects`, `magnifier`, `paths`입니다. `frames`는 그린 프레임 하나에 드는 메인 스레드 시간을 잽니다. `pipelines`는 위의 미리 컴파일을 확인합니다. 먼저 샘플을 웹으로 빌드하고, 시간을 재는 동안에는 다른 작업을 돌리지 않습니다.

## 라이선스

Urivf가 작성한 코드는 BSD-3-Clause입니다. 모듈에 링크된 palettev, wgpu, Parley, 이미지 코덱과 그 의존성은 각자의 라이선스를 따르며, 생성된 `THIRD_PARTY_LICENSES.txt`에 나열됩니다. [Urivf 라이선스](LICENSE.md)
