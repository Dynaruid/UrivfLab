# Urivf 웹 Vello 렌더러

[English](README.md) | **한국어**

`@urivf/vello-web`은 Urivf Web 프레임을 [Vello GPU](https://github.com/linebender/vello)로 브라우저 canvas에 그립니다. WebGPU와 WebGL2 두 경로가 있고, 둘 다 wgpu의 같은 실행기로 그립니다. [SDK](../../sdk/README.ko.md)는 렌더 프로필 `vello-webgpu`, `vello-webgl2`로 이 렌더러를 선택합니다. 이미지 디코딩, 캡처, 경로 질의, 문단 조판과 글리프 그리기를 모두 이 모듈이 합니다. Vello 뷰는 CanvasKit을 불러오지 않습니다.

아직 검증을 마치지 않은 렌더러입니다. clear, save·restore, affine 변환, 사각형·둥근 사각형·경로 클립, 사각형, 둥근 사각형, 타원, 선, 경로, `drawPaint`, 단색과 그라디언트, 일반·반투명 레이어, 그림자, 모든 스타일의 blur 마스크 필터, 이미지, nine-patch, 중첩 picture를 그립니다. 이미지 필터와 배경 필터로 쓰인 blur, 가변 blur, 색 행렬, WGSL 효과와, 돋보기에 필요한 행렬 배경 필터, WGSL 대응이 있는 런타임 셰이더 paint도 그립니다. 문단은 [Parley](https://github.com/linebender/parley)가 조판한 레이아웃의 글리프로 그립니다. WGSL 없는 SkSL 프로그램, 파괴적 합성과 blur 마스크의 조합처럼 다른 것이 필요한 프레임은 GPU에 보내기 전에 거절합니다. 오류에 첫 미지원 명령, 그 명령을 감싼 picture, 효과, 미지원 명령 전체의 opcode가 들어가므로 일부가 빠진 프레임을 그리지 않습니다. SDK는 모든 명령과 효과의 분류를 [`vello/support.ts`](../../sdk/src/backends/browser/vello/support.ts)에 두고, crate 테스트가 모듈을 이 표와 대조합니다.

## 구성

- [`rust/`](rust/lib.rs)는 crate입니다. `wasm32-unknown-unknown` 모듈 하나에 두 GPU 경로가 들어 있습니다. `vello_gpu` 0.5.0은 `wgpu` 기능만 켜고, wgpu 30은 `webgpu`와 `webgl` 백엔드를 함께 켭니다. 표면을 열 때 프로필의 백엔드 하나만 가진 `Instance`를 만들고, adapter가 다른 백엔드를 쓰면 `backend-mismatch`로 멈춥니다. 표면의 `backend`가 실제로 그리는 백엔드이고 `api`가 요청한 프로필의 API입니다. 모듈은 `opt-level = 3`과 WebAssembly SIMD(`simd128`)로 컴파일합니다. Vello가 프레임마다 CPU에서 만드는 안티앨리어싱 스트립이 SIMD 구현을 쓰기 때문입니다. 이미지 코덱은 `image` 0.25의 PNG, JPEG, GIF, WebP, BMP, ICO 디코더와 색 프로필을 sRGB로 옮기는 `moxcms`입니다. Skia와 `vello_cpu`는 링크하지 않습니다.
- [`src/loader.ts`](src/loader.ts)는 `@urivf/vello-web/loader`로 내보내는 로더입니다. 브라우저에 WebAssembly SIMD가 있는지 확인하고, 런타임을 내려받아 파일마다 매니페스트와 대조하고, 페이지당 모듈을 한 번 시작한 뒤 표면과 뷰 자원 저장소를 엽니다.

## 런타임

패키지 빌드가 아래 파일을 `dist/runtime`에 씁니다. `urivf.renderProfiles`에 Vello 프로필을 넣은 앱만 이 패키지를 설치하고 이 파일을 `runtime/vello/`에서 제공합니다. 다른 앱에는 들어가지 않습니다. 빌드는 모듈에 `vello_gpu`, wgpu의 GL 백엔드(glow, naga)와 Parley가 링크됐는지, `vello_cpu`나 Skia crate가 링크되지 않았는지 확인합니다.

| 파일 | 내용 |
| --- | --- |
| `manifest.json` | 스키마 `urivf.vello/v1`, 로더 ABI, 패키지 버전, 고정한 엔진 버전(`velloGpu`, `wgpu`, `parley`, `wasmBindgen`), 아래 두 파일의 SHA-256 |
| `vello-web.mjs` | wasm-bindgen JavaScript 바인딩 |
| `vello-web.wasm` | 모듈 |
| `THIRD_PARTY_LICENSES.txt` | 모듈에 링크된 모든 Rust crate의 라이선스 표기와 라이선스 본문 |

모듈은 WebAssembly SIMD가 있는 브라우저에서만 컴파일됩니다. Chrome 91, Firefox 89, Safari 16.4가 SIMD를 처음 제공한 버전입니다. WebGPU를 제공하는 브라우저에는 모두 SIMD가 있으므로, 대상이 줄어드는 것은 `vello-webgl2`입니다. `loadVello`는 파일을 받기 전에 SIMD를 확인하고, 없으면 `wasm-simd`로 실패합니다. 다시 불러도 같은 오류를 내며 아무 파일도 받지 않습니다.

`loadVello`는 `stage`가 든 `VelloError`로 실패합니다. SIMD가 없는 브라우저(`wasm-simd`), 잘못된 매니페스트(`manifest`), 받을 수 없는 파일(`missing-file`), 크기나 해시 불일치(`integrity`), 시작하지 못한 모듈(`module`), 브라우저가 제공하지 않는 GPU(`webgpu-unavailable`, `webgpu-adapter`, `webgpu-device`, `webgpu-surface`, `webgl2-context`, `webgl2-adapter`, `webgl2-device`, `webgl2-surface`)를 구별합니다. 한 API가 없다고 다른 API로 바꿔 열지 않습니다. `vello-webgl2`는 `navigator.gpu`가 없는 브라우저에서도 열립니다.

WebGL2 경로는 런타임을 불러온 창이 만든 canvas가 필요합니다. 다른 창의 canvas는 `canvas-realm`으로 거절합니다. 모듈은 wgpu보다 먼저 `alpha`와 `premultipliedAlpha`를 켠 WebGL2 context를 만들고, wgpu는 같은 context를 받습니다. wgpu의 GL 표면은 합성 방식을 `Opaque`로만 알리지만 RGBA8 텍스처에 그려 alpha째 drawing buffer로 옮기므로, canvas는 WebGPU의 premultiplied 표면과 같이 뒤의 DOM 위에 합성됩니다.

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

## 이미지와 문단

`registerImage`는 premultiplied RGBA8 픽셀을 표면마다 한 번 올립니다. 표면의 이미지 텍스처는 캡처를 포함해 합쳐서 256 MiB까지입니다.

문단은 픽셀로 받지 않습니다. 프레임의 문단 명령은 표면이 `registerStoredParagraph`로 받은 레이아웃을 ID와 세대로 가리킵니다. 표면은 레이아웃이 고른 폰트, 크기, 가변 좌표와 글리프 위치로 `vello_gpu`의 글리프 묶음을 그립니다. 줄마다 배경, 그림자, 글리프, 장식 순서이고 클립과 대상 밖의 줄은 건너뜁니다. 없는 문단이나 다른 세대는 `frame-scene`, 글리프를 만들지 못하면 `frame-glyphs`로 GPU에 보내기 전에 실패합니다. 전경이나 배경 paint에 셰이더, 필터, 블렌드 모드가 있는 문단과 원근 변환 아래의 문단은 `frame-unsupported`입니다.

글리프는 SkParagraph가 그리는 자리에 놓습니다. 기준선은 줄 위쪽에서 ascent를 반올림한 만큼 내려온 위치이고, 회전과 기울임이 없는 변환에서는 가장 가까운 장치 행으로 옮깁니다. 글리프 높이는 장치 행에 맞춰 힌팅하고 폭은 조판한 값 그대로입니다. CanvasKit이 쓰는 FreeType의 light 힌팅처럼 자동 힌터만 쓰도록, 저장소는 폰트 사본에서 힌트 프로그램을 비워 둡니다. Skia의 글자 감마 보정은 하지 않아서 밝은 배경의 어두운 글자가 Ganesh보다 조금 진합니다. 밑줄은 descender를 피하지 않습니다.

비트맵 색 이모지는 표면이 글리프마다 텍스처로 올려 그리고 합쳐서 64 MiB까지 가집니다. `setGlyphAtlas(true)`는 글리프를 Vello의 글리프 아틀라스에서 그립니다. 기본은 매 프레임 경로로 그리는 쪽입니다. 아틀라스는 반복 프레임의 준비 시간을 줄이지만 한 장이 64 MiB이고 글리프를 처음 올리는 프레임이 깁니다. 패스가 32개를 넘는 프레임은 아틀라스를 켜도 경로로 그립니다. `takeTextureStats`는 이미지 수와 바이트, 표면이 받은 문단 수, 글리프 텍스처 수와 바이트를 알려 줍니다. 측정값과 SkParagraph와 다른 경우는 [work7](../../../history/26/12/20/work7-summary.md#w74-텍스트-결과)에 있습니다.

## 효과

레이어와 배경에서 `dilate`와 `erode`는 반경에 기기 배율을 곱하고 반올림해 축마다 채널별 최댓값과 최솟값을 구합니다. 반경이 0인 축은 건너뛰며 입력 밖은 투명한 검정입니다. `linearToSrgb`와 `srgbToLinear`는 알파를 나눠 색을 변환한 뒤 다시 곱합니다. `colorMode`는 지정색을 입력 위에 얹는 `srcOver`만 지원합니다. `compose`는 안쪽부터 실행합니다. 공통 패스는 회전과 반전이 없는 양의 균일 배율에서 동작합니다.

`WgslEffectAsset`에는 컴파일러의 `effect.json`에서 `webgl2`를 제외한 필드와 `bindings: webgl2.bindings`를 넣습니다. 기존 `effect.json`도 그대로 쓸 수 있습니다. 등록할 때 WGSL 진입점과 실제 바인딩을 확인합니다. GPU 파이프라인 생성은 첫 사용 시점입니다.

경계 없는 blur, 색 행렬, 위 필터와 이들의 compose는 반투명일 때 필터 결과와 자식을 한 레이어로 합성합니다. 자식이 배경을 읽거나 부모의 픽셀이 필요한 합성에서는 격리 표면을 씁니다. 경계가 있는 blur, variableBlur, WGSL 장면 효과는 필터 결과만 섞은 뒤 자식을 그립니다. 레이어를 복원할 때 파괴적 합성은 레이어 경계와 현재 클립 안에서 적용합니다.

- 이미지와 nine-patch, 이미지 셰이더는 별도 텍스처에 paint 알파와 색 필터를 적용하고, 요청한 경우 마지막에 색을 반전합니다. nine-patch 조각은 같은 결과를 참조합니다.
- 런타임 셰이더 paint는 보이는 영역을 역변환해 로컬 축으로 그린 뒤 원래 변환으로 샘플링합니다. 회전해도 셰이더의 기준점은 도형을 따라갑니다. 역행렬이 없는 변환은 거절합니다.
- 경로 차집합은 단순 도형과 `evenOdd`에서는 바깥 사각형을 추가합니다. 일반 `nonZero` 경로에서는 원래 픽셀과 경로 마스크를 보관하고 배경을 읽거나 클립을 닫을 때 제외 영역을 복원합니다.
- `clear`, `src`, `srcIn`, `dstIn`, `srcOut`, `dstATop`, `modulate`는 기존 화면, 도형을 그린 색, 도형의 픽셀별 커버리지를 따로 읽습니다. 투명한 `src`도 도형 안쪽만 지웁니다. 이 패스는 상하 반전이나 CPU 픽셀 읽기를 하지 않습니다.

행렬 배경 필터는 프로그램을 실행하지 않습니다. 그때까지 그린 프레임을 행렬로 변환해 그 위에 다시 그립니다. 가변 blur는 sigma가 변하는 축 방향으로 먼저, 그다음 수직 방향으로 가우시안 패스를 실행합니다. `full`은 캡처한 픽셀을, `quarter`는 1/4 크기 사본을 흐립니다. 나머지 품질은 둘 다 흐린 뒤 기기 sigma가 4에서 8로 넘어가는 구간에서 각자의 비중을 곱해 더하므로 선명한 쪽 끝의 디테일이 남습니다. `dualKawase`는 피라미드 대신 이 가우시안 단계로 그립니다. [네 패널 비교](../../../sample/urivf-backdrop-opacity-app/README.ko.md)

프로그램은 `registerProgram`으로 표면마다 한 번 등록합니다. `urivf-wgsl`이 쓰는 그대로 WGSL, 진입점, 두 바인딩 배치를 받습니다. 프레임에는 프로그램 ID와 매개변수만 들어갑니다. 장면 빌더는 효과마다 중간 텍스처 위의 패스를 계획합니다. 배경 필터는 이미 그린 내용을, 레이어 필터는 레이어를 읽습니다. 런타임 셰이더 paint는 별도 패스에서 색을 만들고, 그리기 명령이 그 결과로 채웁니다. 두 경로 모두 WGSL을 실행하고, WebGL2에서는 wgpu가 GLSL로 옮깁니다. 프로그램의 GLSL 산출물은 쓰지 않으므로 WGSL 없이 GLSL만 가진 효과는 두 프로필에서 거절합니다. wgpu가 만든 GLSL은 유니폼 구조체를 std140 블록에 둡니다. std140은 행이 둘인 행렬의 열마다 16바이트를 쓰고 블록을 16바이트 단위로 끝내므로 WGSL 배치와 크기·위치가 다를 수 있습니다. 그래서 WebGL2 장치에서는 프레임이 싣고 온 std140 매개변수 바이트를 그대로 묶고, 모듈의 유니폼 구조체 크기를 std140 크기에 맞춰 넘깁니다. WebGPU에서는 같은 바이트를 WGSL 배치로 옮겨 묶습니다. `submit`은 프레임마다 필요했던 배경, 레이어, 셰이더 paint, 내장·앱 프로그램, 패스 수를 알려 줍니다.

## 한 프레임에 여러 표면

`stage`는 프레임을 보여 주지 않고 만들어 검사하고, `present`는 준비된 프레임을 보여 주며, `discard`는 버립니다. `submit`은 두 단계를 한 번에 합니다. 호스트 뷰가 프레임의 부분 사이에 있으면 SDK는 모든 부분을 각자의 표면에 준비한 뒤에야 보여 줍니다. 한 부분이라도 준비에 실패하면 모든 표면이 이전 프레임에 머뭅니다.

SDK가 크기 변경 동안 더 큰 backing을 유지하면 프레임은 backing의 일부에 그려집니다. `submit`은 backing 크기, 프레임이 덮는 `left..right`와 `0..bottom`, 배율을 받고 나머지를 투명하게 둡니다. `maxDimension`은 GPU가 받는 최대 너비·높이입니다. WebGPU는 adapter가 지원하는 텍스처 크기 전체를 요청합니다. WebGL2는 `Limits::downlevel_webgl2_defaults()`에서 출발해 context의 텍스처·버퍼 한계를 받고, drawing buffer 한계도 함께 적용합니다.

`submit`이 GPU에 아무것도 보내기 전에 실패하면 `frame-decode`, `frame-scene`, `frame-unsupported`, `frame-glyphs`, `frame-size`, `frame-render`, `surface-lost` 중 하나입니다. 프레임 상태를 알 수 없는 경우는 `panic`뿐입니다. 프레임의 완료는 두 경로 모두 `Queue::on_submitted_work_done`으로 받습니다. `poll`은 장치를 기다리지 않고 한 번 진행시킨 뒤 끝난 프레임을 한 번씩 돌려주므로, WebGL2에서는 새 프레임이 없어도 불러야 완료가 나옵니다. 유실된 장치나 context의 프레임은 돌려주지 않습니다. 표면에는 GPU를 기다리는 `finish`가 없습니다. `GPUDevice.destroy()`가 Vello의 매핑 버퍼를 해제하면 wgpu staging belt 안에서 trap이 납니다. SDK는 자기 device를 destroy하지 않고, GPU 프로세스 충돌은 이 버퍼를 해제하지 않습니다.

## 빌드와 테스트

저장소 루트에서 `npm run build:sdk`를 실행하면 잠긴 의존성으로 crate를 컴파일하고, 고정한 wasm-bindgen CLI를 실행하고, 로더를 컴파일합니다. 빌드는 cargo의 `--config`로 `simd128`을 켭니다. 환경 변수 `RUSTFLAGS`나 `CARGO_ENCODED_RUSTFLAGS`가 설정돼 있으면 cargo가 그 값만 쓰므로 빌드를 멈춥니다. crate 단위 테스트는 저장소 루트에서 실행합니다.

```powershell
cargo test --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/vello-wire.test.mjs Urivf/tests/vello-display.test.mjs Urivf/tests/vello-resources.test.mjs Urivf/tests/vello-text.test.mjs
node Urivf/tests/vello-surfaces.browser.mjs
```

[`vello-wire.test.mjs`](../../tests/vello-wire.test.mjs)는 빌드한 모듈을 Node에서 실행해 TypeScript decoder와 같은 프레임을 받고 거절하는지 확인합니다. [`vello-resources.test.mjs`](../../tests/vello-resources.test.mjs)는 같은 모듈로 [이미지 자료](../../tests/images)를 디코딩하고 경로 질의와 캡처의 참조 수명을 확인합니다. [`vello-text.test.mjs`](../../tests/vello-text.test.mjs)는 고정 폰트로 한글·영문 조판, 폭 변경, 커서 왕복, 오른쪽에서 왼쪽으로 쓰는 글, 이모지, 나중에 등록한 대체 폰트와 WOFF·WOFF2를 확인합니다. [`vello-surfaces.browser.mjs`](../../tests/vello-surfaces.browser.mjs)는 headless Chromium이 쓸 수 있는 GPU가 필요합니다. 같은 프레임을 WebGPU와 WebGL2에 그려 픽셀을 비교하고, 각 표면이 프로필의 wgpu 백엔드로 그리는지 확인하고, 체크무늬 DOM 위에서 투명·반투명·불투명 영역을 오프스크린 픽셀과 화면 캡처로 따로 비교한 뒤, SDK display를 크기 변경, GPU 프로세스 충돌이나 WebGL2 context 유실, 진행 중인 프레임이 있는 종료까지 실행합니다. 브라우저 디코더와 모듈 코덱의 픽셀을 비교하고, 캡처를 본 표면과 전경 표면에 그리고 읽는 검사도 여기서 합니다. 문단은 글리프 아틀라스를 켠 경우와 끈 경우로 그려 잉크의 위치, 장치 행, 첫 프레임과 반복 프레임의 시간을 봅니다.

빌드한 샘플에서 프레임 하나의 메인 스레드 비용을 Ganesh와 비교하려면 `node Urivf/tests/vello-apps.browser.mjs frames`를 실행합니다. 측정 방법과 값은 [work6](../../../history/26/12/20/work6-summary.md)에 있습니다.

## 라이선스

Urivf가 작성한 코드는 BSD-3-Clause입니다. 모듈에 링크된 Vello, wgpu, Parley, 이미지 코덱과 그 의존성은 각자의 라이선스를 따르며, 생성된 `THIRD_PARTY_LICENSES.txt`에 나열됩니다. [Urivf 라이선스](LICENSE.md)
