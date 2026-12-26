# work. main의 wgpu 렌더러를 Vello에서 femtovg로 바꾸기

2026-12-26 KST · UrivfLab · **진행 중. w1과 w2를 마쳤다([w1 결과](#w1-결과), [w2 결과](#w2-결과)). 다음은 w3 텍스트다. 0절은 전환 전에 femtovg 0.29.1과 wgpu 31의 소스와 변경 기록, Vello 엔진 코드를 읽고 썼고, 실행해 확인한 것은 그 자리에 적었다** · 검토 기준 `a303442` · [근거](#0-근거) · [1 브랜치와 프로필](#1-브랜치와-프로필) · [2 구조](#2-구조-엔진-하나-렌더러-하나) · [3 명령 대응](#3-명령-대응) · [4 텍스트](#4-텍스트) · [5 효과](#5-효과와-패스) · [6 공급](#6-공급과-빌드) · [7 한계](#7-예상-한계) · [하지 않을 것](#하지-않을-것) · [순서](#순서와-완료-기준) · [정할 것](#정할-것)

**main의 렌더 프로필을 `ganesh-webgl2`, `femtovg-webgpu`, `femtovg-webgl2`로 한다.** Vello가 있는 지금 상태는 브랜치 `vello`에 남긴다. main에서는 Vello 엔진을 [femtovg](https://github.com/femtovg/femtovg) 0.29.1과 wgpu 31로 바꾼다. 프레임 해석, planner, 효과 패스, 문단 조판, 이미지, 캡처의 코드는 그대로 쓰고, 도형과 글리프를 그리는 부분만 바뀐다. 기본 프로필은 `ganesh-webgl2` 그대로다.

**따로 재는 단계는 두지 않는다.** 전환은 정해졌고 Vello는 브랜치에 남으므로, Vello와 견주어 진행을 가르는 단계는 필요 없다. 다만 main을 바꾸기 전에 femtovg가 wgpu의 WebGPU와 WebGL2 양쪽에서 그려지는지는 확인한다. 나머지 측정은 그 기능을 만드는 단계에서 한다.

## 0. 근거

### 왜 바꾸는가

Vello 프로필은 Ganesh보다 프레임이 비싸다. [work7](history/26/12/20/work7-summary.md#비용)의 마지막 측정에서 그린 프레임 1장당 메인 스레드 시간은 다음과 같다(Ganesh / Vello WebGPU / Vello WebGL2, ms).

| 장면 | 값 |
| --- | --- |
| Cupertino 2 홈 스크롤 | 2.69 / 5.86 / 5.03 |
| Variable Blur | 8.59 / 11.31 / 12.22 |
| Testbed 3 홈 스크롤 | 6.37 / 9.53 / 9.48 |

원인으로 확인된 것은 둘이다. `vello_gpu`는 안티앨리어싱 스트립을 프레임마다 WASM의 CPU에서 만든다. 글자는 매 프레임 경로로 그린다(글리프 아틀라스는 한 장이 64 MiB이고 첫 프레임이 길어 꺼 두었다).

femtovg는 방식이 다르다. CPU는 경로를 삼각형으로 나누기만 하고 덮임 계산은 GPU의 스텐실과 가장자리 띠가 한다. 글자는 작은 아틀라스 텍스처에서 그린다. 그래서 다음을 예상한다. 모두 예상이고 잰 값이 아니다.

- **장면 변환(`stage`)은 줄 수 있다.** 스트립 생성과 프레임마다의 글리프 경로가 없어진다.
- **GPU 제출(`present`)은 늘 수 있다.** 경로 하나가 그리기 호출 두세 번이 된다. WebGL2에서는 wgpu의 검증과 GLES 백엔드가 WASM 안에서 돌아 호출마다 비용이 붙는다. work7이 이 이유로 0.7~1.7 ms 증가를 쟀다.
- **모듈은 거의 줄지 않는다.** `vello-web.wasm` 7,863,701 B 가운데 wgpu GL·naga(약 3.0 MB), 이미지 코덱(약 1.2 MB), Parley·폰트·WOFF2(약 2.7 MB)는 그대로 필요하다. 바뀌는 부분은 최대 약 0.98 MB이고, femtovg와 글리프 래스터라이저가 그 자리에 들어온다.

따라서 이 전환의 가치는 크기가 아니라 프레임 비용과 글자 품질에서 나와야 한다.

### 왜 둘을 함께 두지 않는가

femtovg 0.29.1은 wgpu 31을 요구한다. `vello_gpu`는 최신 0.5.0이 wgpu 30이고, 2026-12-26의 Vello main도 wgpu 30.0.0이다. main에 둘을 함께 두면 효과 패스와 표면 코드가 두 wgpu 버전에서 컴파일되어야 하고, 엔진이 공통 패키지 하나와 렌더러 패키지 둘로 갈린다. wgpu 렌더러를 하나만 두면 엔진은 crate 하나, wgpu 한 버전으로 남는다.

치르는 값은 둘이다. main에서 Vello와 femtovg를 나란히 돌려 비교할 수 없다. 그리고 main은 w1부터 w4까지 완성된 wgpu 프로필이 없다([1절](#전환-중의-main)).

### femtovg 0.29.1에서 확인한 것

crates.io에서 받은 0.29.1(2026-12-05)의 소스와 `CHANGELOG.md`를 읽었다. 실행하지 않았다.

| 항목 | 확인한 것 | 영향 |
| --- | --- | --- |
| wgpu 렌더러 | `WGPURenderer::new(device, queue)`로 만들고 `flush_to_output`이 주어진 `wgpu::TextureView`에 그린 뒤 명령 버퍼를 돌려준다. | Urivf가 연 device와 텍스처에 그리고, 제출 순서를 Urivf가 정할 수 있다. |
| 출력 패스 | `flush_to_output`의 패스는 대상을 지우지 않고 이어 그린다. 대상 전체를 덮는 `clear_rect`만 지우기로 바뀐다. | femtovg의 그리기 사이에 Urivf의 WGSL 그리기를 끼울 수 있다. 끼울 때마다 렌더 패스가 나뉜다. |
| 텍스처 주고받기 | `create_image_from_native_texture`와 `get_native_texture`가 있다. | 효과 패스의 텍스처를 복사 없이 femtovg의 이미지로 쓴다. |
| 도형 | 경로 채우기·선, 끝 모양·이음·점선, `nonZero`·`evenOdd`, 안티앨리어싱 끄기 | 지금 Vello가 그리는 도형을 모두 옮길 수 있다. |
| 얇은 채우기 | 평균 폭이 2픽셀(볼록하면 1픽셀)보다 작은 채우기는 CPU에서 덮임을 계산해 아틀라스에 올리고 사각형으로 그린다. | 가는 선과 작은 아이콘의 농도는 맞는다. 그런 도형이 많은 화면의 CPU 비용은 [w2](#w2-결과)에서 쟀다. |
| 그라디언트 | 선형, 2점 방사형, 원뿔형(시작 각), 그라디언트 변환. 끝은 **pad만** 있다. | `repeat`와 `mirror` 타일 모드는 직접 그릴 수 없다. |
| 이미지 | x·y 반복, nearest, mipmap. mirror와 텍스처 일부만 샘플링하는 기능은 없다. | nine-patch 조각과 mirror 이미지 셰이더에 우회가 필요하다. |
| 클립 | scissor는 사각형과 반경이 하나인 둥근 사각형이고, 둥근 scissor의 교차를 정확히 표현할 수 없으면 사각형으로 바뀐다. `clip_path`는 경로가 사각형, 둥근 사각형, 한 변의 두 모서리만 둥근 사각형, 타원이면 그리기마다 fragment shader가 덮임을 계산한다. 그 밖의 경로는 **CPU에서 픽셀당 1바이트 마스크를 만들어 올리고**, 경로가 그대로이거나 정수 픽셀만큼만 움직이면 다시 쓴다. 예산을 넘으면 스텐실로 가서 가장자리가 계단이 된다. | 둥근 클립은 scissor가 아니라 `clip_path`로 보내면 중간 텍스처 없이 그려진다. 모양이 매 프레임 바뀌는 경로 클립만 CPU 비용이 든다. |
| 레이어 | `begin_layer`·`end_layer`에 투명도, 필터 체인(축별 가우시안, 색 행렬, 팽창·침식, sRGB 전달), 블렌드 모드, 마스크 | 반투명 레이어와 레이어 blur를 옮길 수 있다. |
| 합성 | Porter-Duff 11종은 그리기마다. `multiply` 같은 블렌드 모드는 레이어에만 있다. | 블렌드 모드가 붙은 그리기는 레이어로 감싼다. |
| 글리프 | `fill_glyph_run(font, 가변 좌표, [글리프, x, y])`. 문서가 Parley 같은 외부 조판기의 결과를 받는 용도라고 적는다. 아틀라스에 올릴 때 `swash`로 힌팅을 켜고(`hint(true)`) 래스터하며, y는 반올림하고 x는 0.1픽셀 단위로 나눈다. 아틀라스에 못 올리는 큰 글리프는 힌팅 없는 윤곽선으로 그린다. | 조판은 지금 것을 그대로 쓴다. 글자 모양이 Ganesh와 얼마나 다른지는 w3에서 잰다. |
| 색 이모지 | PNG 글리프와 COLR을 그린다. | 표면이 글리프마다 텍스처로 올리던 코드를 대체할 수 있다. |
| 지원하지 않는 것 | README가 custom shader와 3D 변환을 든다. | 런타임 셰이더는 지금처럼 Urivf의 WGSL 패스가 맡는다. 원근 변환은 지금처럼 거절한다. |
| 대상 텍스처 | 대상마다 `Stencil8`을 붙인다. | 중간 텍스처마다 픽셀당 1바이트가 는다. |
| 라이선스·MSRV | MIT OR Apache-2.0, Rust 1.92 | 저장소 요구(1.97)에 맞는다. crate의 `rust-version`을 1.89에서 1.92로 올린다. |
| wgpu의 WebGL2 | wasm용 개발 의존성에 wgpu의 `webgl` 기능이 있다. | 예제가 그 경로로 도는 것으로 보였고, w1에서 도형과 글자가 그려지는 것을 확인했다. |

### wgpu 31에서 확인한 것

wgpu 31.0.0의 변경 기록(2026-12-04)을 지금 코드와 대조했다. 닿는 자리는 읽어서 센 것으로 약 10곳이었다. w1에서 31.0.1로 올렸다. 요구는 Rust 1.87, wasm-bindgen 0.2.127 이상, js-sys·web-sys 0.3.104 이상이라 지금 고정한 wasm-bindgen 0.2.130과 web-sys 0.3.107을 그대로 쓴다. `naga-ir`, `webgl`, `webgpu`, `wgsl` 기능도 그대로 있다.

| wgpu 31의 변경 | 지금 코드에서 닿는 곳 |
| --- | --- |
| `Queue::submit`이 `Option<SubmissionIndex>`를 돌려준다. WebGPU에서는 항상 `None`이다. | 제출 2곳 |
| `DeviceDescriptor`에 `default_queue`, `TextureDescriptor`에 `texture_binding_view_dimension`, `TextureViewDescriptor`에 `swizzle` 필드가 생겼다. | device 1곳, 텍스처 3곳. 뷰는 모두 기본값으로 만들어 닿지 않는다. |
| WebGPU에서 `PollType::Wait`가 항상 `CantWait`로 끝난다. | `poll` 1곳. 캡처의 읽기 경로는 w1에서 두 API 모두 맞는 픽셀을 돌려주었다. |
| `BufferView`가 살아 있는 동안 버퍼와 device를 없애면 panic이다. `get_mapped_range`는 읽기 매핑에서만 된다. | 캡처 1곳 |
| naga의 검증 오류가 boxed로 바뀌고 IR의 `Expression::As`가 바뀌었다. | 효과 WGSL을 검증하고 std140으로 고치는 [effect.rs](Urivf/engine/femtovg-web/rust/effect.rs#L64)와 [passes.rs](Urivf/engine/femtovg-web/rust/passes.rs#L470). `Expression::As`는 쓰지 않는다. |

### 전환 전 코드에서 확인한 것

`a303442`, 곧 `vello` 브랜치의 코드를 읽은 것이다. 링크는 옮긴 뒤의 파일을 가리키고, 없어진 코드에는 링크가 없다.

- 장면 변환기는 이미 [`Sink`](Urivf/engine/femtovg-web/rust/scene.rs#L144)와 [`Composer`](Urivf/engine/femtovg-web/rust/scene.rs#L189) trait에 그린다. Vello API를 직접 부르는 곳은 `impl Sink for vello_gpu::Scene`과 `draw_glyphs`를 합쳐 약 200줄이다. crate 전체는 약 15,300줄이다.
- 그 밖에 Vello에 묶인 곳은 셋이다. planner가 패스에 `vello_gpu::Scene`을 직접 담고, 실행기가 `vello_gpu::Renderer`로 그리며, `kurbo`와 `peniko`를 9개 파일이 `vello_gpu`의 재수출로 쓴다. [그림자](Urivf/engine/femtovg-web/rust/shadow.rs)의 상수는 Vello의 흐린 둥근 사각형에 맞춘 값이다.
- 렌더러가 직접 못 그리는 것을 패스로 보내는 길이 이미 둘 있다. 런타임 셰이더는 [`generate`](Urivf/engine/femtovg-web/rust/scene.rs#L217)가 WGSL 프로그램을 텍스처에 돌린 뒤 그 텍스처를 붓으로 돌려준다. 차집합 클립은 planner가 마스크 장면을 따로 그리고 [커버리지 합성 패스](Urivf/engine/femtovg-web/rust/passes.rs#L824)가 합친다.
- 프레임 해석([wire.rs](Urivf/engine/femtovg-web/rust/wire.rs)), 이미지 코덱([codec.rs](Urivf/engine/femtovg-web/rust/codec.rs))에는 Vello 참조가 없다. `wgpu::`를 쓰는 파일은 [passes.rs](Urivf/engine/femtovg-web/rust/passes.rs), [web.rs](Urivf/engine/femtovg-web/rust/web.rs), [effect.rs](Urivf/engine/femtovg-web/rust/effect.rs)뿐이다.
- SDK의 `vello/` 폴더(지금은 [`femtovg/`](Urivf/sdk/src/backends/browser/femtovg/), 약 3,000줄)와 [로더](Urivf/engine/femtovg-web/src/loader.ts)(1,137줄)는 Vello가 아니라 모듈의 로더 API에 의존한다. 모듈이 같은 API를 내면 내용은 그대로 쓴다.
- 이름으로 Vello를 든 추적 파일은 `history/`를 빼고 106개다. 엔진 패키지 18개, SDK 소스 16개, SDK 도구 13개가 대부분이다. Vello 프로필을 선언한 곳은 샘플 넷([Testbed 3](sample/urivf-testbed-app-3/package.json), [Cupertino 2](sample/urivf-cupertino-app-2/package.json), [Backdrop opacity](sample/urivf-backdrop-opacity-app/package.json), [Shallow water](sample/urivf-shallow-water-app/package.json))과 [widget-test](packages/widget-test/package.json)다.

## 1. 브랜치와 프로필

### 브랜치

- 브랜치 `vello`를 2026-12-26에 `a303442`에서 만들었다. origin에도 올렸다. w1에서 Vello를 지울 때까지 main에서는 이 문서만 바뀌어 브랜치를 옮기지 않았다. Vello 엔진, 두 Vello 프로필, 그 테스트와 문서가 그대로 남는다.
- **`vello` 브랜치는 그 시점에서 멈춘다.** main의 변경을 따라가지 않는다. Rust 약 15,000줄과 SDK 약 3,000줄이 두 브랜치에 같이 있고 main 쪽만 바뀐다. 나중에 Vello를 다시 들이는 일은 병합이 아니라, 그때의 main에 `Sink` 구현을 새로 맞추는 일이 된다.
- Vello 프로필의 측정과 화면이 필요하면 브랜치를 체크아웃해 빌드한다. w5의 비교가 그렇게 한다.

### main의 프로필

| 프로필 | 렌더러 | GPU API | 실행 방식 |
| --- | --- | --- | --- |
| `ganesh-webgl2` (기본) | `skia-ganesh` | WebGL2 | direct, auto, worker |
| `femtovg-webgpu` | `femtovg-wgpu` | WebGPU | direct |
| `femtovg-webgl2` | `femtovg-wgpu` | WebGL2 | direct |

`vello-webgpu`와 `vello-webgl2`는 w1에서 없어졌다. 선언한 앱은 프로필 검사에서 멈춘다. 샘플 넷과 widget-test의 선언은 femtovg 프로필로 바꿨다.

femtovg 프로필은 Vello 프로필의 규칙을 그대로 따른다.

- `auto`는 direct로 정해지고 명시적 worker 요청은 거절한다.
- 열지 못하면 요청한 프로필, 실패 단계, 원인을 알리고 멈춘다. 다른 렌더러나 다른 GPU API로 바꿔 열지 않는다.
- 그리지 못하는 명령이 있는 프레임은 GPU에 보내기 전에 거절한다.
- femtovg 프로필만 선언한 앱은 CanvasKit과 Skia를 설치하거나 배포하지 않는다. 그래서 Tauri의 OS 컨트롤을 쓸 수 없다.
- `femtovg-webgl2`는 다른 창의 canvas를 열 수 없으므로 대화상자를 앱 안에서 연다.

### 전환 중의 main

w1에서 Vello를 지웠으므로 main의 wgpu 프로필은 femtovg가 그릴 수 있는 프레임만 그리고 나머지는 거절한다. w2가 끝난 지금은 글자만 빼고 그린다. 글자가 있는 프레임을 거절하므로 샘플 앱은 아직 뜨지 않는다. 글자는 w3에 들어온다. 효과와 캡처는 실행되지만 Ganesh와의 대조는 w4에서 한다. 그 사이에 wgpu 렌더러가 필요하면 `vello` 브랜치를 쓴다. `ganesh-webgl2`만 선언한 앱은 영향을 받지 않아야 하고, 이것을 w1의 완료 기준에 넣었다.

## 2. 구조: 엔진 하나, 렌더러 하나

`Urivf/engine/vello-web`을 `Urivf/engine/femtovg-web`으로 옮긴다. 파일 이력이 이어지도록 `git mv`로 옮긴다. crate는 하나로 둔다.

| 지금 | 바꾼 뒤 |
| --- | --- |
| 패키지 `@urivf/vello-web`, crate `urivf-vello-web` | `@urivf/femtovg-web`, `urivf-femtovg-web` |
| `vello-web.wasm`, 앱의 `runtime/vello/` | `femtovg-web.wasm`, `runtime/femtovg/` |
| 렌더러 이름 `vello-gpu` | `femtovg-wgpu` |
| `vello_gpu =0.5.0`, `glifo =0.6.0`, `wgpu 30` | `femtovg =0.29.1`(기능 `wgpu`, `swash`), `wgpu 31` |
| `kurbo`·`peniko`는 `vello_gpu`의 재수출 | 직접 의존. 지금 lock의 버전으로 고정한다. |
| SDK의 `backends/browser/vello/`, `./testing/vello-backend` | `backends/browser/femtovg/`, `./testing/femtovg-backend` |

Rust에서 바뀌는 곳은 다음과 같다.

- **planner의 장면 패스가 그리기 목록을 담는다.** `vello_gpu::Scene` 자리에 Urivf의 그리기 목록이 들어간다. femtovg의 `Canvas`는 그리는 즉시 명령을 쌓는데, 쌓인 명령을 제출 없이 버리는 공개 API는 찾지 못했다. 거절할 프레임을 GPU에 보내지 않고 `stage`·`present`·`discard`를 지키려면, `stage`에서 목록을 만들고 `present`에서 `Canvas`로 재생한다. 삼각형 분할은 그때 일어난다.
- **`Sink`를 그리기 목록에 구현한다.** `Sink`와 `Composer` trait, 장면 변환기는 그대로다.
- **실행기가 femtovg로 장면 패스를 그린다.** `vello_gpu::Renderer` 자리에 femtovg의 `Canvas`와 `WGPURenderer`가 들어간다. 효과와 합성 패스는 wgpu 31에 맞춰 고치기만 한다.
- **Vello에만 있던 것을 지운다.** 글리프 아틀라스 설정, `glifo`로 그리던 글리프 코드, Vello의 흐린 사각형에 맞춘 그림자 상수가 그렇다. `skrifa`는 색 이모지의 비트맵을 읽는 데 쓰므로 w3에서 femtovg의 이모지로 바꿀 수 있을 때 지운다.
- **로더 ABI 번호를 올린다.** 진입점은 그대로이고 모듈과 매니페스트의 이름이 바뀐다.

### 책임과 그리기 경로

wgpu의 device, 텍스처 풀, 패스 순서, 제출은 엔진이 갖는다. femtovg는 엔진이 준 텍스처에 장면 패스 하나를 그리는 부품이다.

| 일 | 맡는 곳 |
| --- | --- |
| 프레임 해석, planner, 조판, 질의 | 엔진의 wgpu를 모르는 모듈 |
| device, 텍스처 풀, 효과와 합성 패스, 캡처, 표면 수명 | 엔진의 wgpu 모듈 |
| 도형, 글리프, 상자 모양 클립, 이미지 붓 | femtovg |
| femtovg가 못 그리는 붓과 클립 | 엔진의 wgpu 모듈. 지금 있는 `generate`와 커버리지 합성 패스를 쓴다. |

그리기 하나가 가는 길은 셋이고, 위에서부터 고른다.

| 경로 | 방식 | 대상 |
| --- | --- | --- |
| 직접 | femtovg가 대상 텍스처에 바로 그린다. 중간 텍스처가 없다. | 도형, 글자, pad 그라디언트, 사각형과 상자 모양 클립, 경로 클립 |
| 텍스처 하나 | 엔진의 패스가 텍스처를 만들고 femtovg가 그것을 이미지 붓으로 그린다. | 런타임 셰이더(지금의 `generate`), `repeat`·`mirror` 그라디언트를 넣을 때 |
| 패스 분할 | planner가 프레임을 나누고 엔진의 패스가 합성한다. | 배경 필터, 효과 레이어, 일반 `nonZero` 차집합 클립 |

버튼, 카드, 배경, 글자만 있는 프레임은 직접 경로만 써야 한다. 글자를 뺀 나머지는 w2에서 패스 하나로 그려지는 것을 확인했다.

## 3. 명령 대응

`Sink`와 `Composer`의 각 항목을 femtovg로 그리는 방법이다. 글리프와 레이어 blur의 Ganesh 대조를 뺀 나머지는 w2에서 만들고 확인한 대로 적었다. 표에 없는 `backdrop`, `resample`, `push_isolated`, `generate`는 planner의 패스이므로 [5절](#5-효과와-패스)대로 엔진이 맡는다.

| 항목 | femtovg | 차이와 위험 |
| --- | --- | --- |
| 도형 채우기·선 | `fill_path`, `stroke_path` | Ganesh와의 차이는 가장자리가 지나는 픽셀 안이다. 스스로 교차하는 `evenOdd` 경로만 안쪽 가장자리가 최대 한 픽셀 넓다. 얇은 채우기는 femtovg가 CPU 마스크로 바꿔 그린다. |
| 단색, 그라디언트 | `Paint::color`, `linear_gradient_stops`, `two_point_radial_gradient_stops`, `conic_gradient_stops_with_angle` | 여러 색 그라디언트는 256칸 색 표를 샘플링한다. `repeat`·`mirror`는 처음에는 거절하고, 넣을 때는 WGSL 그라디언트 프로그램을 `generate` 패스로 돌려 이미지 붓으로 그린다. [정할 것 6](#정할-것) |
| 이미지 붓 | `Paint::image`와 `REPEAT_X`·`REPEAT_Y`·`NEAREST`·mipmap | 붓 변환은 canvas 변환에 곱하고 경로를 역변환해 맞춘다. 텍스처 일부 영역은 클립으로 자른다. 가운데가 1픽셀인 nine-patch에서도 가장자리가 번지지 않는다. mirror는 거절하고 cubic 샘플링은 linear로 그린다. |
| 블렌드 | Porter-Duff는 `global_composite_operation`, 나머지는 `LayerEffects::with_blend`로 감싼 레이어 | 레이어로 감싼 그리기마다 오프스크린 하나가 든다. |
| 둥근 사각형·원의 그림자 | `box_gradient` 두 개를 겹친다 | Ganesh의 감쇠는 가우시안이 아니라 가장자리 거리의 함수라서 가우시안 레이어보다 가깝다. 오프스크린이 없다. |
| 다른 모양의 그림자, `MaskFilter.blur` | 가우시안 필터 레이어 | 하나마다 오프스크린 blur가 든다. |
| 사각형 클립 | `intersect_scissor` | — |
| 둥근 사각형·타원 클립 | 그 모양의 경로로 `clip_path` | femtovg가 상자 모양으로 알아보면 shader가 계산한다. `intersect_rounded_scissor`는 조용히 사각형이 될 수 있어 쓰지 않는다. 네 모서리 반경이 제각각인 경우와 둥근 클립이 겹친 경우는 CPU 마스크로 간다. 패스는 그대로 하나이고, 멈춰 있으면 마스크를 다시 쓴다. |
| 경로 클립 | `clip_path`, `clip_paths` | CPU 마스크. 경로가 그대로이거나 정수 픽셀만 움직이면 다시 만들지 않는다. 매 프레임 바뀌어도 커버리지 합성 패스보다 싸서 그대로 둔다. 안티앨리어싱을 끈 곡선 클립도 부드럽게 그린다. |
| 경로 차집합 클립 | 바깥 사각형을 더한 `evenOdd`의 `clip_path`. 일반 `nonZero`는 지금의 커버리지 마스크 패스 | — |
| 레이어 | `begin_layer`(투명도, 블렌드) | 레이어 풀의 한도를 기본 256 MiB에서 1 GiB로 올렸고, 넘는 프레임은 `frame-size`로 거절한다. 결과를 바꾸지 않는 레이어는 열지 않고, 그리기 하나만 감싼 레이어는 그 그리기에 합친다. |
| 레이어 blur | `LayerEffects::with_filters`의 축별 가우시안 | sigma 8 장치 픽셀을 넘으면 femtovg가 줄인 크기에서 흐린다. Ganesh와의 차이를 w4에서 본다. |
| 대상 지우기 | `clear_rect` | — |
| 글리프 | `fill_glyph_run`, `stroke_glyph_run` | [4절](#4-텍스트) |

지금 거절하는 것은 그대로 거절한다. 원근 변환, WGSL이 없는 SkSL·GLSL 효과, 파괴적 합성과 blur 마스크의 조합이 그렇다. 지원 표 [`support.ts`](Urivf/sdk/src/backends/browser/femtovg/support.ts)를 femtovg의 것으로 고치고 crate 테스트가 지금처럼 대조한다.

## 4. 텍스트

조판과 질의는 바꾸지 않는다. Parley가 조판하고 `hit`·`range`·`boxes`가 같은 레이아웃을 읽는다. 줄과 상자는 지금처럼 SkParagraph의 값에 맞는다. 바뀌는 것은 글리프를 그리는 방법뿐이다.

- 저장소가 가진 폰트 바이트를 femtovg의 폰트로 등록한다(`add_shared_font_with_index`). 복사하지 않는다.
- femtovg는 `swash` 기능만 켠다. `textlayout`은 rustybuzz 조판기를 끌어오는데 Parley와 겹친다.
- 글리프는 아틀라스에 한 번 올리고 다시 쓴다. 아틀라스는 512×512 RGBA 텍스처(1 MiB) 단위로 늘어난다. 장 수와 첫 프레임 시간은 w3에서 잰다.

예상되는 차이는 다음과 같다.

| 경우 | 예상 |
| --- | --- |
| 힌팅 | 아틀라스 글리프는 `swash`의 힌팅을 켜고 래스터한다. Ganesh의 힌팅과 같은 결과인지는 읽어서는 알 수 없다. 작은 글자의 가로 획을 w3에서 비교한다. |
| 가로 위치 | 0.1픽셀 단위로 나눠 아틀라스에 올린다. 조판한 폭과 최대 0.05픽셀 어긋난다. |
| 합성 굵게·기울임 | 글리프 묶음에 기울임과 굵게를 주는 인자를 찾지 못했다. 없으면 그런 글자만 경로로 그린다. w3에서 확인한다. |
| 큰 글자, 회전·기울인 글자 | femtovg가 아틀라스 대신 윤곽선으로 그린다. |
| 색 이모지 | femtovg가 PNG와 COLR을 그린다. 표면의 글리프 텍스처 코드와 어느 쪽이 맞는지 w3에서 비교한다. |

글리프를 Urivf가 직접 래스터해 아틀라스와 인스턴스 사각형으로 그리는 방법도 있다. 힌팅, 위치 나눔, 캐시를 Urivf가 정할 수 있다. 그러나 글자는 도형 사이에 순서대로 끼어 있어서, 따로 그리면 글자 묶음마다 렌더 패스가 나뉘거나 planner가 겹치지 않는 그리기의 순서를 바꿔야 한다. 이 작업에서는 하지 않는다. w3에서 femtovg의 글리프가 시간이나 모양의 기준에 못 미칠 때 별도 작업으로 다시 본다.

밑줄의 skip-ink가 없는 것 같은 [지금의 차이](history/26/12/20/work7-summary.md#skparagraph와-다른-경우)는 조판 쪽이라 그대로 남는다.

## 5. 효과와 패스

효과는 실행기가 지금처럼 WGSL로 실행한다. planner가 배경 필터와 효과 레이어에서 프레임을 나누고, femtovg는 그 사이의 장면 패스만 그린다.

- 장면 패스의 대상은 텍스처 풀의 텍스처다. femtovg는 패스마다 재생하고 `flush_to_output`으로 명령 버퍼를 만든다. 제출은 지금처럼 다음 패스와 묶는다.
- 앞 패스의 결과는 `create_image_from_native_texture`로 등록해 이미지 붓으로 그린다. 프레임이 끝나면 등록을 지운다.
- **femtovg의 `blur_rect`, 팽창·침식, 색 행렬 필터는 쓰지 않는다.** 지금의 WGSL 패스는 work5와 work7에서 Ganesh와 픽셀로 대조해 놓은 것이다. femtovg의 필터로 바꾸면 그 대조를 다시 해야 한다. 레이어의 가우시안 blur만 예외다. Vello도 그 자리에서는 자기 필터를 썼다.
- 장치를 잃으면 `Canvas`와 `WGPURenderer`를 버리고 새 표면에서 다시 만든다. 이미지와 문단은 지금처럼 저장소에서 다시 올린다.

## 6. 공급과 빌드

- `@urivf/femtovg-web`이 `femtovg-web.mjs`, `femtovg-web.wasm`, 매니페스트, 라이선스 고지를 내고 앱은 `runtime/femtovg/`에서 제공한다. femtovg 프로필을 선언한 앱에만 들어간다.
- 매니페스트는 로더 ABI와 고정한 엔진 버전(`femtovg`, `wgpu`, `parley`, `wasmBindgen`)을 적는다.
- [build-femtovg.mjs](Urivf/eng/build-femtovg.mjs)가 모듈을 만든다. femtovg, wgpu, naga, Parley 같은 필요한 crate가 링크됐는지와 Cargo lock에 wgpu와 naga가 31 한 버전만 있는지를 본다. **다른 렌더러가 섞였는지 보는 검사는 두지 않는다**(2026-12-26에 정했다).
- SDK와 도구의 `vello` 이름을 `femtovg`로 바꾼다. [프로필 표](Urivf/sdk/src/runtime/render-profiles.ts), [백엔드 import](Urivf/sdk/src/backends/browser/render-backends.ts), [선택](Urivf/sdk/src/backends/browser/render-selection.ts), [공급 계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs), [Vite 러너](Urivf/sdk/tooling/vite/src/runner.mjs), [릴리스 검사](Urivf/sdk/tooling/vite/src/release.mjs), [provider 생성](Urivf/eng/generate-providers.mjs), [CLI 공급](Urivf/sdk/tooling/cli/src/supply-runner.mjs), [provider 표](Urivf/sdk/providers/web.json)가 대상이다. `urivf create --render-profiles`와 `doctor`의 안내도 포함한다.
- 테스트는 [공급](Urivf/tests/render-supply.test.mjs), [import 경계](Urivf/tests/render-import-boundary.test.mjs), [프로필](Urivf/tests/render-profiles.test.mjs), [GPU 표면](Urivf/tests/femtovg-surfaces.browser.mjs), [샘플 비교](Urivf/tests/femtovg-apps.browser.mjs)를 femtovg 프로필로 바꾼다. femtovg가 아직 못 그리는 것의 검사는 [femtovg-draws.mjs](Urivf/tests/femtovg-draws.mjs)의 플래그(`text`, `effects`)로 건너뛰고, 그것을 그리는 단계에서 켠다. 도형, 붓, 클립, 레이어, 그림자는 [Ganesh 비교](Urivf/tests/femtovg-ganesh.browser.mjs)가 묶음마다 정한 한도로 지킨다. 글자와 효과의 기준 값은 w3과 w4에서 Ganesh와의 비교로 다시 정한다.

## 7. 예상 한계

- 기본 프로필이 아니다. 검증을 마치지 않은 선택형 렌더러로 낸다.
- w1부터 w4까지 main에는 모든 샘플을 그리는 wgpu 프로필이 없다.
- 도형의 가장자리가 Ganesh와 최대 한 픽셀 폭 안에서 다르다([잰 값](#ganesh와의-픽셀-차이)). 글자는 w3에서 잰다.
- `repeat`·`mirror`·`decal` 그라디언트와 `mirror`·`decal` 이미지 셰이더는 거절한다.
- 안티앨리어싱을 끈 곡선 클립은 부드럽게, cubic 이미지 샘플링은 linear로 그린다. 거절하지 않고 다르게 그리는 것은 이 둘이다.
- `MaskFilter.blur`가 많은 화면은 Ganesh보다 비싸다. 20개에 1.10 ms(WebGPU), 1.9 ms(WebGL2)이고 Ganesh는 0.33~0.39 ms다.
- Vello 프로필의 [지원하지 않는 조합](history/26/12/20/work7-summary.md#지원하지-않는-조합)은 그대로 적용된다.
- Vello와의 비교는 `vello` 브랜치를 따로 빌드해야 한다. 브랜치가 오래될수록 같은 조건으로 재기 어려워진다.
- 확인 범위는 Windows Chromium과 WebView2다. Android WebView, Chromium 밖의 브라우저, macOS·Linux·iOS는 이 작업에서 다루지 않는다.

## 하지 않을 것

- **기본 프로필 변경과 자동 전환.** 결과가 좋아도 별도 결정이다.
- **main에 Vello와 femtovg를 함께 두기.** [0절](#왜-둘을-함께-두지-않는가)의 이유다.
- **`vello` 브랜치를 main에 맞춰 고치기.** 그 시점의 상태로 둔다.
- **femtovg의 OpenGL 렌더러.** WebGL2에서 wgpu 없이 그릴 수 있어 모듈이 약 3 MB 작아질 수 있다. 그러나 효과 실행기가 wgpu라서 work7에서 지운 GLSL 실행 코드를 다시 만들어야 한다.
- **femtovg의 조판(`fill_text`).** SkParagraph에 맞춘 조판을 잃는다.
- **femtovg 포크.** 셰이더에 `repeat`·`mirror`나 클립을 더하면 femtovg와 wgpu를 올릴 때마다 다시 맞춰야 한다. 못 그리는 것은 엔진의 패스로 보낸다.
- **자체 글리프 렌더러와 범용 렌더 그래프.** 글리프는 [4절](#4-텍스트)의 이유로 미룬다. 패스 순서와 텍스처 자리는 지금의 planner가 이미 정한다.
- **worker 렌더링과 네이티브 전경.** 지금의 Vello와 같은 상태로 둔다.

## 순서와 완료 기준

| 단계 | 내용 | 완료 기준 |
| --- | --- | --- |
| w1 브랜치와 전환 (**마침**, [결과](#w1-결과)) | **첫 확인:** 저장소 밖의 작은 페이지에서 femtovg 0.29.1과 wgpu 31로 도형과 글자 몇 개를 WebGPU와 WebGL2 양쪽에 그린다. 그려지면 `vello` 브랜치가 Vello를 지우기 직전의 main을 가리키는지 확인한다. main에서 2절대로 엔진을 옮기고 wgpu 31로 올리고 Vello 의존성을 지운다. planner가 그리기 목록을 담고 femtovg가 단색 도형을 그린다. 프로필 표, 6절의 공급과 도구, 샘플의 선언을 바꾼다. | 프레임 해석, planner, 조판, 효과의 crate 테스트가 통과한다. 단색 사각형 프레임을 두 API에서 그린다. main의 추적 파일(`history/`와 이 문서 제외), Cargo lock, 배포물에 Vello가 없다. Ganesh 전용 앱의 배포물이 바뀌지 않는다. `vello` 브랜치에서 Vello 테스트가 통과한다. |
| w2 도형 (**마침**, [결과](#w2-결과)) | 붓, 이미지, 클립, 레이어 | 글자와 효과가 없는 프레임을 두 API에서 그린다. 도형, pad 그라디언트, 사각형·둥근 클립만 있는 프레임의 패스 수가 1이다. femtovg 전용 앱의 `node_modules`와 배포물에 Skia와 CanvasKit이 없다. |
| w3 텍스트 | 글리프 묶음, 장식, 그림자, 이모지 | Testbed 3과 Cupertino 2의 글자 화면이 나온다. 4절 표의 각 항목에 잰 값이나 확인한 동작을 적는다. |
| w4 효과와 수명 | 효과 패스 연결, 캡처, 플랫폼 뷰의 앞뒤 표면, 손실 복구 | [Backdrop opacity](sample/urivf-backdrop-opacity-app/README.ko.md) 네 패널이 [work5](history/26/12/19/work5-summary.md)의 Vello 프로필처럼 투명도 25·50·75·100%에서 Ganesh와 채널 차이 32를 넘는 픽셀 0개다. 효과 미리보기도 [work7](history/26/12/20/work7-summary.md)처럼 0픽셀이다. 리사이즈, GPU 손실, 종료 뒤 미반납과 중복 반납이 0건이다. |
| w5 비교와 문서 | [work6의 방법](history/26/12/20/work6-summary.md#측정-방법)으로 세 장면을 main의 세 프로필로 재고, 같은 날 `vello` 브랜치를 빌드해 Vello의 두 프로필을 잰다. Ganesh와의 화면 비교, README와 엔진·CLI 문서 | 수치와 판정을 요약으로 남긴다. WebView2에서 한 번 실행한다. |

### w1 결과

2026-12-26, 커밋 `efe2939`. Windows Chromium에서 확인했다.

| 완료 기준 | 결과 |
| --- | --- |
| crate 테스트 | 113개가 통과했다. |
| 단색 사각형 프레임 | WebGPU와 WebGL2에서 그려지고 두 결과의 픽셀이 같다. 단색 채우기와 선, 정수 픽셀 사각형 클립을 그린다. |
| main에 Vello 없음 | 추적 파일(`history/`와 이 문서 제외), Cargo lock, 샘플 넷의 웹 배포물에 없다. |
| Ganesh 전용 앱의 배포물 | **바이트까지 같지는 않다.** 파일 244개 가운데 234개가 같고 모두 합쳐 92바이트 늘었다. 공용 청크의 렌더러 이름, 오류 문구, ABI 번호(7→8)와 그에 따른 파일 이름만 다르다. |
| `vello` 브랜치의 테스트 | 브랜치와 코드가 같은 전환 전 main에서 crate 108개, Node, 브라우저 테스트(`vello-surfaces`, `render-backends`, `app-errors`)가 통과했다. 샘플 비교 `vello-apps`는 돌리지 않았다. |

- 샘플 넷은 기본값인 `ganesh-webgl2`로 뜬다. femtovg 프로필을 고르면 `text, clip … is not drawn yet`처럼 못 그리는 것을 알리고 멈춘다.
- 그림자 상수는 Vello에 맞춘 값으로 남겨 두었다. w2에서 다시 맞췄다.
- `femtovg-web.wasm`은 7,281,018 B다. 글리프와 효과를 아직 femtovg에 연결하지 않았으므로 Vello 모듈과의 비교는 w5에서 한다.

### w2 결과

2026-12-26. Windows Chromium에서 확인했다.

| 완료 기준 | 결과 |
| --- | --- |
| 글자와 효과가 없는 프레임 | 9묶음 520개 프레임을 두 API에서 그려 Ganesh와 비교했고 모두 정한 한도 안이다. WebGPU와 WebGL2의 차이는 채널당 2 이하다. |
| 패스 수 1 | 도형, pad 그라디언트, 사각형·둥근 클립 프레임이 모두 패스 1이다. WebGPU에서 실제 `beginRenderPass` 호출도 1번이다. 둥근 사각형과 원의 그림자가 있어도 1이다. |
| femtovg 전용 앱 | `urivf create`로 새로 만든 웹 앱의 `node_modules`와 배포물(246개 파일)에 Skia·CanvasKit 패키지와 바이너리가 없다. SDK에 든 Ganesh 백엔드의 JS, 프로필 이름 같은 문자열, 라이선스 고지는 남는다. |

crate 테스트 124개, Node 테스트 195개, lint, 브라우저 테스트 넷(`femtovg-surfaces`, `femtovg-ganesh`, `render-backends`, `app-errors`)이 통과했다. 샘플 앱은 글자가 있어 femtovg로 돌려 보지 못했다.

#### 정한 것

- **그림자는 `box_gradient` 두 개를 겹쳐 그린다.** Ganesh의 감쇠는 가장자리까지의 거리로 정해지고 가우시안이 아니다. 그림자 상수를 이 감쇠에 다시 맞췄다. 둥근 사각형과 원이 아닌 그림자만 가우시안 레이어를 쓴다.
- **모양이 바뀌는 경로 클립도 femtovg의 CPU 마스크에 둔다.** 커버리지 합성 패스는 CPU 시간은 비슷하지만 패스가 5개로 늘고 WebGL2의 전체 시간이 두 배 가까이 된다.
- **얇은 채우기의 CPU 마스크를 그대로 둔다.** 구분선 100개에 0.25~0.28 ms가 더 들지만, 끄면 화면 배율 1.25에서 농도가 최대 98단계 틀린다. 켜면 10단계다.

#### Ganesh와의 픽셀 차이

묶음마다 가장 나쁜 프레임의 값이다. 프레임 하나는 24,576픽셀이다. 밝은 배경과 어두운 배경, 배율 2와 1.25로 그렸다.

| 묶음 | 프레임 | 최대 채널 차이 | 32를 넘는 픽셀 | 평균 차이 | 최대 패스 수 |
| --- | --- | --- | --- | --- | --- |
| 도형 | 24 | 225 | 282 | 1.51 | 1 |
| 그라디언트 | 32 | 22 | 0 | 0.18 | 1 |
| 이미지 | 36 | 18 | 0 | 0.04 | 10 |
| 블렌드 | 232 | 25 | 0 | 0.15 | 7 |
| 사각형·둥근 클립 | 44 | 52 | 88 | 0.17 | 1 |
| 경로 클립 | 24 | 151 | 69 | 0.38 | 5 |
| 레이어 | 28 | 36 | 4 | 0.18 | 7 |
| blur | 36 | 32 | 0 | 0.59 | 7 |
| 그림자 | 64 | 12 | 0 | 1.04 | 9 |

- 도형과 클립의 큰 차이는 가장자리가 지나는 픽셀에만 있다. 배율 1.25의 1픽셀 선은 femtovg의 농도가 정확하고 Ganesh가 어긋난다.
- 스스로 교차하는 `evenOdd` 경로의 안쪽 가장자리는 femtovg가 최대 한 픽셀 넓다.
- 그림자의 패스 9는 별 모양 그림자다. 이미지의 패스 10은 nine-patch를 처음 그릴 때 조각 아홉 개를 텍스처로 떼어 두는 비용이고, 다음 프레임부터 1이다.

#### 그림자

그림자 프레임 64개를 WebGPU로 그려 Ganesh와 비교했다. 시간은 그림자 20개의 CPU 시간이다.

| 방법 | 최대 채널 차이 | 8을 넘는 픽셀 | 평균 차이 | WebGPU / WebGL2, ms |
| --- | --- | --- | --- | --- |
| 가우시안 레이어 | 30 | 30,384 | 0.738 | 2.28 / 3.57 |
| `box_gradient` 하나 | 14 | 1,376 | 0.367 | 0.40 / 0.45 |
| **둘** | 12 | 436 | 0.213 | 0.42 / 0.55 |
| 셋 | 14 | 513 | 0.223 | 0.55 / 0.67 |
| 다섯 | 12 | 339 | 0.206 | 0.53 / 0.83 |

Ganesh는 같은 그림자에 0.48~0.64 ms를 쓴다.

#### 경로 클립

1600×1200 대상에 약 1000×760픽셀 클립 하나를 걸고 잰 CPU 시간이다(ms).

| 클립 | 마스크 | WebGPU | WebGL2 | Ganesh |
| --- | --- | --- | --- | --- |
| 고정 | 다시 쓴다 | 0.42~0.52 | 0.15 | 0.43~0.51 |
| 정수 픽셀만큼 이동 | 다시 쓴다 | 0.19~0.26 | 0.16 | — |
| 픽셀의 일부만큼 이동 | 매번 만든다(2.3 MB) | 0.42~0.53 | 0.47 | 0.39~0.42 |
| 모양이 바뀜 | 매번 만든다(2.1 MB) | 0.41~0.44 | 0.38~0.43 | 0.35~0.37 |

모양이 바뀌는 클립의 WebGL2 전체 시간은 마스크가 0.57~0.68 ms, 커버리지 합성 패스가 1.03~1.44 ms다. 네 모서리 반경이 다른 클립과 겹친 둥근 클립도 마스크로 가지만, 멈춰 있으면 0.13~0.16 ms다.

#### 1픽셀 선 100개와 그 밖의 CPU 시간

| 장면 | WebGPU | WebGL2 | Ganesh |
| --- | --- | --- | --- |
| 수평선 100개 | 0.23~0.26 | 0.23~0.24 | 0.51~0.69 |
| 기울인 선 100개 | 0.38~0.40 | 0.87~1.07 | 0.53~0.55 |
| 구분선(얇은 사각형) 100개 | 0.45~0.51 | 0.45~0.53 | 0.51 |
| 가는 호 | 0.58~0.65 | 1.12~1.97 | 1.05~1.13 |
| 사각형 100개와 둥근 사각형 100개 | 0.84~0.88 | 1.20 | 1.09~1.16 |
| 그라디언트 100개 | 0.65~0.71 | 0.81 | 0.87 |
| 반투명 레이어 20개 | 0.49~0.54 | 0.74~0.79 | 0.63~0.67 |
| `multiply` 20개 | 0.74~0.83 | 1.15~1.21 | 0.33 |
| `MaskFilter.blur` 20개 | 1.10 | 1.9 | 0.33~0.39 |

**`multiply`와 `MaskFilter.blur`는 Ganesh보다 비싸다.** 둘 다 그리기마다 오프스크린이 들기 때문이다. blur는 흐린 결과를 텍스처로 보관해 다시 쓰는 방법이 있다. 샘플의 장면에서 문제가 되는지는 w5에서 본다.

#### 그 밖에 알게 된 것

- **wgpu 31의 WebGL2 화면 출력 문제를 피했다.** sRGB가 아닌 형식에서 wgpu가 결과를 화면으로 복사할 때 마지막 그리기의 scissor가 남아 그 안쪽만 바뀐다. 표시하기 직전에 scissor를 끈다([web.rs](Urivf/engine/femtovg-web/rust/web.rs)). wgpu를 올릴 때 다시 확인한다.
- Vello 때부터 `srcOver`이고 불투명한 레이어를 무조건 없앴는데, 안에 `xor`나 `dstOut` 같은 블렌드 모드가 있으면 결과가 달라진다. 안의 그리기가 모두 `srcOver`일 때만 없앤다.
- 효과 검사를 WebGPU에서 한 번 켜 보니 효과와 이미지 필터 부분은 어긋난 곳이 없었고, 캡처 부분은 글자가 필요해 멈췄다. WebGL2는 돌려 보지 못했다. 정식 확인은 w4에서 한다.
- `femtovg-web.wasm`은 7,415,363 B다. w1보다 134,345 B 늘었다.

### 만들면서 잴 것

Vello와의 비교는 w5에서 한 번 한다. 아래는 구현 방법을 고르려고 재는 것이다.

| 단계 | 재는 것 | 정하는 것 |
| --- | --- | --- |
| w1 | wgpu의 WebGPU와 GL 백엔드 모두에서 그려지는가 | GL에서 안 되면 main을 바꾸지 않고 멈춘다. main에 wgpu의 WebGL2 프로필이 없어지기 때문이다. **둘 다 그려져서 main을 바꿨다.** |
| w2 | 그림자 20개를 `box_gradient`와 가우시안 레이어로 그린 픽셀 차이와 시간 | 그림자를 그리는 방법. **`box_gradient` 두 개로 정했다.** |
| w2 | 고정된 클립, 정수가 아닌 거리로 움직이는 클립, 모양이 바뀌는 클립 각각에서 마스크를 다시 만드는지와 그 시간 | 모양이 바뀌는 경로 클립을 커버리지 합성 패스로 보낼지. **보내지 않는다.** |
| w2 | 1픽셀 선 100개의 CPU 시간 | 얇은 채우기를 그대로 둘지. **그대로 둔다.** |
| w3 | [work7의 24줄 436글리프](history/26/12/20/work7-summary.md#글리프-아틀라스)의 첫 프레임, 반복 프레임, 스크롤 | work7에서 Vello의 반복 프레임은 WebGPU 1.8 ms, WebGL2 1.5 ms였다. 이보다 길면 원인을 적고 [4절](#4-텍스트)의 자체 글리프 렌더러를 다시 본다. |
| w5 | 모듈 크기 | `vello-web.wasm` 7,863,701 B와 견준다. |

## 정할 것

1. **femtovg 버전과 wgpu. 정했다(2026-12-26): femtovg 0.29.1과 wgpu 31.0.1.**
2. **Vello의 자리. 정했다(2026-12-26): Vello는 브랜치로 나누고 main은 CanvasKit과 femtovg로 간다.**
3. **브랜치. 만들었다(2026-12-26): `vello`, `a303442`. origin에 올렸다.**
4. **w5에서 femtovg가 Vello보다 느리게 나올 때.** 전환은 이미 끝난 뒤다. **추천: 수치를 요약에 적고 main은 femtovg로 둔다.** 되돌릴지는 그 수치를 보고 따로 정한다.
5. **이름.** 프로필 `femtovg-webgpu`·`femtovg-webgl2`, 렌더러 `femtovg-wgpu`, 패키지 `@urivf/femtovg-web`, SDK 폴더 `femtovg/`. 렌더러를 드러내지 않는 `wgpu-web`과 `wgpu/`로 두는 방법도 있다. **추천: femtovg를 드러낸다.** 프로필과 패키지 이름이 렌더러를 말하는 지금의 규칙과 맞는다.
6. **`repeat`·`mirror` 그라디언트.** 거절로 시작할지, 처음부터 `generate` 패스로 그릴지. 저장소의 샘플 가운데 이 타일 모드를 쓰는 곳은 찾지 못했다. `generate`로 그리면 그런 그리기마다 텍스처 하나와 패스 하나가 든다. **추천: 거절로 시작하고, w4에서 효과 패스를 연결할 때 그라디언트 프로그램을 더할지 정한다.**
7. **SIMD 요구.** Vello 모듈은 스트립 때문에 `simd128`로 빌드하고 SIMD 없는 브라우저에서 멈춘다. femtovg에는 그 이유가 없다. **추천: w5에서 SIMD 없이도 재고, 차이가 5% 미만이면 SIMD를 요구하지 않는다.**
8. **엔진을 crate 둘로 쪼갤지.** wgpu를 모르는 crate와 wgpu crate로 나누면 경계를 컴파일러가 지킨다. **추천: crate 하나로 둔다.** wgpu가 한 버전이 되어 쪼갤 이유가 약해졌다. `wgpu::`를 쓰는 파일이 셋뿐이라는 경계는 테스트로 지킨다.
