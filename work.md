# work. femtovg-wgpu 렌더러 선택지 추가

2026-12-26 KST · UrivfLab · **설계안. femtovg 0.29.1의 소스와 변경 기록, wgpu 31의 변경 기록, 지금의 Vello 엔진 코드를 읽고 썼다. 빌드하거나 실행한 것은 없다** · 검토 기준 `c373d65` · [check.md](check.md)의 권장을 소스와 대조해 반영했다 · [근거](#0-근거) · [1 프로필](#1-프로필과-선택) · [2 구조](#2-구조-공통-엔진-하나와-렌더러-모듈-둘) · [3 명령 대응](#3-명령-대응) · [4 텍스트](#4-텍스트) · [5 효과](#5-효과와-패스) · [6 공급](#6-공급과-빌드) · [7 한계](#7-예상-한계) · [하지 않을 것](#하지-않을-것) · [순서](#순서와-완료-기준) · [정할 것](#정할-것)

**렌더 프로필 `femtovg-webgpu`와 `femtovg-webgl2`를 추가한다.** 도형과 글리프는 [femtovg](https://github.com/femtovg/femtovg) 0.29.1의 wgpu 렌더러가 wgpu 31 위에서 그린다. 프레임 해석, 효과 패스, 문단 조판, 이미지, 캡처는 Vello 프로필과 같은 코드를 쓴다. 기본 프로필은 `ganesh-webgl2` 그대로이고 Vello 프로필도 그대로 남는다.

**먼저 재 보고 진행한다.** femtovg가 Vello보다 나은지는 읽어서는 알 수 없다. w0에서 임시 페이지로 재고, 기준에 못 미치면 여기서 멈춘다.

## 0. 근거

### 왜 선택지를 하나 더 두는가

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
- **모듈은 거의 줄지 않는다.** `vello-web.wasm` 7,863,701 B 가운데 wgpu GL·naga(약 3.0 MB), 이미지 코덱(약 1.2 MB), Parley·폰트·WOFF2(약 2.7 MB)는 femtovg 모듈에도 그대로 필요하다. 바꿀 수 있는 부분은 최대 약 0.98 MB이고, femtovg와 글리프 래스터라이저가 그 자리에 들어온다.

따라서 이 선택지의 가치는 크기가 아니라 프레임 비용과 글자 품질에서 나와야 한다.

### femtovg 0.29.1에서 확인한 것

crates.io에서 받은 0.29.1(2026-12-05)의 소스와 `CHANGELOG.md`를 읽었다. 실행하지 않았다.

| 항목 | 확인한 것 | 영향 |
| --- | --- | --- |
| wgpu 렌더러 | `WGPURenderer::new(device, queue)`로 만들고 `flush_to_output`이 주어진 `wgpu::TextureView`에 그린 뒤 명령 버퍼를 돌려준다. | Urivf가 연 device와 텍스처에 그리고, 제출 순서를 Urivf가 정할 수 있다. |
| 텍스처 주고받기 | `create_image_from_native_texture`와 `get_native_texture`가 있다. | 효과 패스의 텍스처를 복사 없이 femtovg의 이미지로 쓴다. |
| wgpu 버전 | 0.29.1은 wgpu 31.0.1, 0.26~0.28은 wgpu 30이다. `vello_gpu`는 최신 0.5.0이 wgpu 30이고, 2026-12-26의 Vello main도 wgpu 30.0.0이다. | **femtovg 모듈은 0.29.1과 wgpu 31로 정했다.** Vello 모듈은 wgpu 30에 남으므로 공통 코드가 두 버전에서 컴파일되어야 한다. [2절](#wgpu-두-버전) |
| wgpu 31의 요구 | Rust 1.87, wasm-bindgen 0.2.127 이상, js-sys·web-sys 0.3.104 이상. `naga-ir`, `webgl`, `webgpu`, `wgsl` 기능이 그대로 있다. | 지금 고정한 wasm-bindgen 0.2.130과 web-sys 0.3.107을 두 모듈이 같이 쓴다. femtovg crate의 `rust-version`은 femtovg가 요구하는 1.92다. |
| 도형 | 경로 채우기·선, 끝 모양·이음·점선, `nonZero`·`evenOdd`, 안티앨리어싱 끄기 | 지금 Vello가 그리는 도형을 모두 옮길 수 있다. |
| 그라디언트 | 선형, 2점 방사형, 원뿔형(시작 각), 그라디언트 변환. 끝은 **pad만** 있다. | `repeat`와 `mirror` 타일 모드는 직접 그릴 수 없다. |
| 이미지 | x·y 반복, nearest, mipmap. mirror와 텍스처 일부만 샘플링하는 기능은 없다. | nine-patch 조각과 mirror 이미지 셰이더에 우회가 필요하다. |
| 클립 | scissor는 사각형과 반경이 하나인 둥근 사각형이고, 둥근 scissor의 교차를 정확히 표현할 수 없으면 사각형으로 바뀐다. `clip_path`는 경로가 사각형, 둥근 사각형, 한 변의 두 모서리만 둥근 사각형, 타원이면 그리기마다 fragment shader가 덮임을 계산한다. 그 밖의 경로는 **CPU에서 픽셀당 1바이트 마스크를 만들어 올리고**, 경로가 그대로이거나 정수 픽셀만큼만 움직이면 다시 쓴다. 예산을 넘으면 스텐실로 가서 가장자리가 계단이 된다. | 둥근 클립은 scissor가 아니라 `clip_path`로 보내면 중간 텍스처 없이 그려진다. 모양이 매 프레임 바뀌는 경로 클립만 CPU 비용이 든다. |
| 얇은 채우기 | 평균 폭이 2픽셀(볼록하면 1픽셀)보다 작은 채우기는 CPU에서 덮임을 계산해 아틀라스에 올리고 사각형으로 그린다. | 가는 선과 작은 아이콘의 농도는 맞는다. 그런 도형이 많은 화면의 CPU 비용은 w0에서 잰다. |
| 출력 패스 | `flush_to_output`의 패스는 대상을 지우지 않고 이어 그린다. 대상 전체를 덮는 `clear_rect`만 지우기로 바뀐다. | femtovg의 그리기 사이에 Urivf의 WGSL 그리기를 끼울 수 있다. 끼울 때마다 렌더 패스가 나뉜다. |
| 레이어 | `begin_layer`·`end_layer`에 투명도, 필터 체인(축별 가우시안, 색 행렬, 팽창·침식, sRGB 전달), 블렌드 모드, 마스크 | 반투명 레이어와 레이어 blur를 옮길 수 있다. |
| 합성 | Porter-Duff 11종은 그리기마다. `multiply` 같은 블렌드 모드는 레이어에만 있다. | 블렌드 모드가 붙은 그리기는 레이어로 감싼다. |
| 글리프 | `fill_glyph_run(font, 가변 좌표, [글리프, x, y])`. 문서가 Parley 같은 외부 조판기의 결과를 받는 용도라고 적는다. 아틀라스에 올릴 때 `swash`로 힌팅을 켜고(`hint(true)`) 래스터하며, y는 반올림하고 x는 0.1픽셀 단위로 나눈다. 아틀라스에 못 올리는 큰 글리프는 힌팅 없는 윤곽선으로 그린다. | 조판은 지금 것을 그대로 쓴다. 글자 모양이 Ganesh·Vello와 얼마나 다른지는 w3에서 잰다. |
| 색 이모지 | PNG 글리프와 COLR을 그린다. | 표면이 글리프마다 텍스처로 올리던 코드를 대체할 수 있다. |
| 지원하지 않는 것 | README가 custom shader와 3D 변환을 든다. | 런타임 셰이더는 지금처럼 Urivf의 WGSL 패스가 맡는다. 원근 변환은 Vello처럼 거절한다. |
| 대상 텍스처 | 대상마다 `Stencil8`을 붙인다. | 중간 텍스처마다 픽셀당 1바이트가 는다. |
| 라이선스·MSRV | MIT OR Apache-2.0, Rust 1.92 | 저장소 요구(1.97)에 맞는다. |
| wgpu의 WebGL2 | wasm용 개발 의존성에 wgpu의 `webgl` 기능이 있다. | 예제가 그 경로로 도는 것으로 보인다. **직접 확인하지 않았고 w0의 첫 항목이다.** |

### 지금 코드에서 확인한 것

- 장면 변환기는 이미 [`Sink`](Urivf/engine/vello-web/rust/scene.rs#L131)와 [`Composer`](Urivf/engine/vello-web/rust/scene.rs#L175) trait에 그린다. Vello API를 직접 부르는 곳은 [`impl Sink for vello_gpu::Scene`](Urivf/engine/vello-web/rust/scene.rs#L2204)과 [`draw_glyphs`](Urivf/engine/vello-web/rust/scene.rs#L2349)를 합쳐 약 200줄이다. crate 전체는 약 15,300줄이다.
- 그래도 그대로 끼울 수는 없다. planner가 패스에 [`vello_gpu::Scene`](Urivf/engine/vello-web/rust/plan.rs#L21)을 직접 담고, 실행기가 [`vello_gpu::Renderer`](Urivf/engine/vello-web/rust/passes.rs#L18)로 그리며, `kurbo`와 `peniko`를 모든 파일이 `vello_gpu`의 재수출로 쓴다.
- 렌더러가 직접 못 그리는 것을 공통 패스로 보내는 길이 이미 둘 있다. 런타임 셰이더는 [`generate`](Urivf/engine/vello-web/rust/scene.rs#L203)가 WGSL 프로그램을 텍스처에 돌린 뒤 그 텍스처를 붓으로 돌려준다. 차집합 클립은 planner가 마스크 장면을 따로 그리고 [커버리지 합성 패스](Urivf/engine/vello-web/rust/passes.rs#L779)가 합친다.
- 프레임 해석([wire.rs](Urivf/engine/vello-web/rust/wire.rs)), 이미지 코덱([codec.rs](Urivf/engine/vello-web/rust/codec.rs)), 조판([text.rs](Urivf/engine/vello-web/rust/text.rs))에는 Vello 참조가 없다.
- SDK의 [`vello/`](Urivf/sdk/src/backends/browser/vello/) 폴더(약 3,000줄)와 [로더](Urivf/engine/vello-web/src/loader.ts)(1,137줄)는 Vello가 아니라 모듈의 로더 API에 의존한다. femtovg 모듈이 같은 API를 내면 함께 쓸 수 있다.
- 렌더러를 고르는 곳은 `renderer === 'vello-gpu'`나 `vello` 불리언으로 둘 중 하나를 가른다. [프로필 표](Urivf/sdk/src/runtime/render-profiles.ts), [백엔드 import](Urivf/sdk/src/backends/browser/render-backends.ts), [선택](Urivf/sdk/src/backends/browser/render-selection.ts), [공급 계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs), [Vite 러너](Urivf/sdk/tooling/vite/src/runner.mjs), [릴리스 검사](Urivf/sdk/tooling/vite/src/release.mjs), [provider 생성](Urivf/eng/generate-providers.mjs), [CLI 공급](Urivf/sdk/tooling/cli/src/supply-runner.mjs)이 그렇다.

## 1. 프로필과 선택

| 프로필 | 렌더러 | GPU API | 실행 방식 |
| --- | --- | --- | --- |
| `ganesh-webgl2` (기본) | `skia-ganesh` | WebGL2 | direct, auto, worker |
| `vello-webgpu` | `vello-gpu` | WebGPU | direct |
| `vello-webgl2` | `vello-gpu` | WebGL2 | direct |
| `femtovg-webgpu` (추가) | `femtovg-wgpu` | WebGPU | direct |
| `femtovg-webgl2` (추가) | `femtovg-wgpu` | WebGL2 | direct |

앱은 지금처럼 `urivf.renderProfiles`에 적고 `?profile=femtovg-webgpu`로 고른다. Vello 프로필의 규칙을 그대로 따른다.

- `auto`는 direct로 정해지고 명시적 worker 요청은 거절한다.
- 열지 못하면 요청한 프로필, 실패 단계, 원인을 알리고 멈춘다. 다른 렌더러나 다른 GPU API로 바꿔 열지 않는다.
- 그리지 못하는 명령이 있는 프레임은 GPU에 보내기 전에 거절한다.
- femtovg 프로필만 선언한 앱은 CanvasKit·Skia도 Vello도 설치하거나 배포하지 않는다. 그래서 Vello 전용 앱처럼 Tauri의 OS 컨트롤을 쓸 수 없다.
- `femtovg-webgl2`도 다른 창의 canvas를 열 수 없으므로 대화상자를 앱 안에서 연다.

## 2. 구조: 공통 엔진 하나와 렌더러 모듈 둘

```text
Urivf/engine/
  wgpu-web/      @urivf/wgpu-web      공통 Rust crate 둘과 로더
  vello-web/     @urivf/vello-web     Vello로 그리는 부분 + vello-web.wasm      wgpu 30
  femtovg-web/   @urivf/femtovg-web   femtovg로 그리는 부분 + femtovg-web.wasm  wgpu 31
```

WASM 모듈은 렌더러마다 하나다. 한 모듈에 둘을 넣으면 선언하지 않은 렌더러까지 내려받게 되어 work7의 공급 원칙과 어긋난다.

| 위치 | 갖는 것 |
| --- | --- |
| 공통 crate 둘 | 프레임 해석, 장면 변환기와 `Sink`·`Composer`, planner, 효과 실행기와 텍스처 풀, 자원 저장소, 이미지 코덱, 조판, 경로 질의, 캡처, 표면 수명 |
| 렌더러 crate | `Sink` 구현, 장면 패스 하나를 텍스처에 그리는 코드, 글리프 그리기, wasm-bindgen 진입점 |

필요한 변경은 다음과 같다.

- **planner를 장면 타입에 대해 일반화한다.** `Pass::Scene`이 `vello_gpu::Scene` 대신 렌더러가 정한 타입을 담는다.
- **femtovg의 장면은 재생 목록으로 둔다.** femtovg의 `Canvas`는 그리는 즉시 명령을 쌓는데, 쌓인 명령을 제출 없이 버리는 공개 API는 찾지 못했다. 거절할 프레임을 GPU에 보내지 않고 `stage`·`present`·`discard`를 지키려면, 패스마다 Urivf의 그리기 목록을 만들고 `present`에서 `Canvas`로 재생한다. 삼각형 분할은 그때 일어난다.
- **`kurbo`와 `peniko`를 직접 의존한다.** 공통 crate가 `vello_gpu`를 거치지 않게 한다. 버전은 `vello_gpu` 0.5.0이 쓰는 것과 맞춘다.
- **로더 ABI는 하나다.** 두 모듈이 같은 진입점을 내고, 로더는 런타임 위치와 파일 이름만 다르게 받는다. SDK의 `vello/` 폴더는 공통 폴더로 옮기고, 렌더러마다 다른 것은 지원 표와 진단 이름뿐이게 한다.

Vello 프로필의 화면과 동작은 이 분리로 바뀌지 않아야 한다. w1의 완료 기준이다.

### 책임과 그리기 경로

wgpu의 device, 텍스처 풀, 패스 순서, 제출은 공통 엔진이 갖는다. femtovg는 공통 엔진이 준 텍스처에 장면 패스 하나를 그리는 부품이다. Vello도 같은 자리에 선다.

| 일 | 맡는 곳 |
| --- | --- |
| 프레임 해석, planner, 조판, 질의 | wgpu를 모르는 공통 crate |
| device, 텍스처 풀, 효과와 합성 패스, 캡처, 표면 수명 | 공통 wgpu crate |
| 도형, 글리프, 상자 모양 클립, 이미지 붓 | 렌더러(femtovg 또는 Vello) |
| 렌더러가 못 그리는 붓과 클립 | 공통 wgpu crate. 지금 있는 `generate`와 커버리지 합성 패스를 쓴다. |

그리기 하나가 가는 길은 셋이고, 위에서부터 고른다.

| 경로 | 방식 | 대상 |
| --- | --- | --- |
| 직접 | femtovg가 대상 텍스처에 바로 그린다. 중간 텍스처가 없다. | 도형, 글자, pad 그라디언트, 사각형과 상자 모양 클립, 바뀌지 않는 경로 클립 |
| 텍스처 하나 | 공통 패스가 텍스처를 만들고 femtovg가 그것을 이미지 붓으로 그린다. | 런타임 셰이더(지금의 `generate`), `repeat`·`mirror` 그라디언트를 넣을 때 |
| 패스 분할 | planner가 프레임을 나누고 공통 패스가 합성한다. | 배경 필터, 효과 레이어, 차집합 클립, w0에서 CPU 마스크가 비싸다고 나온 경로 클립 |

버튼, 카드, 배경, 글자만 있는 프레임은 직접 경로만 써야 한다. w2의 완료 기준에 넣는다.

### wgpu 두 버전

femtovg 모듈은 femtovg 0.29.1과 wgpu 31.0.1로 만든다. Vello 모듈은 `vello_gpu` 0.5.0이 요구하는 wgpu 30에 남는다. 두 모듈은 따로 링크되므로 한 모듈에는 wgpu가 한 버전만 들어간다. 같은 소스가 두 버전에서 컴파일되어야 하는 것은 공통 코드뿐이다.

- **공통 Rust 코드를 crate 둘로 나눈다.** `@urivf/wgpu-web` 패키지 안에 wgpu를 모르는 crate와 wgpu crate를 둔다. npm 패키지 수는 그대로 셋이다. 지금 `wgpu::`를 쓰는 파일은 [passes.rs](Urivf/engine/vello-web/rust/passes.rs), [web.rs](Urivf/engine/vello-web/rust/web.rs), [effect.rs](Urivf/engine/vello-web/rust/effect.rs)뿐이라 경계는 이미 있다. 프레임 해석, planner, 조판의 테스트는 wgpu 없이 컴파일된다. [정할 것 7](#정할-것)
- **wgpu crate는 기능으로 버전을 고른다.** `wgpu-30`과 `wgpu-31` 기능이 각각 그 버전의 wgpu를 선택 의존성으로 켜고, 정확히 하나가 켜져 있지 않으면 컴파일을 멈춘다. Vello crate는 `wgpu-30`을, femtovg crate는 `wgpu-31`을 켠다.
- **버전에 따라 다른 코드는 한 모듈에 모은다.** wgpu 31의 변경 기록에서 지금 코드에 닿는 것은 다음이고, 읽어서 센 자리는 약 10곳이다. 컴파일로 확인한 것은 아니다.

| wgpu 31의 변경 | 지금 코드에서 닿는 곳 |
| --- | --- |
| `Queue::submit`이 `Option<SubmissionIndex>`를 돌려준다. WebGPU에서는 항상 `None`이다. | 제출 2곳 |
| `DeviceDescriptor`에 `default_queue`, `TextureDescriptor`에 `texture_binding_view_dimension`, `TextureViewDescriptor`에 `swizzle` 필드가 생겼다. | device 1곳, 텍스처 3곳. 뷰는 모두 기본값으로 만들어 닿지 않는다. |
| WebGPU에서 `PollType::Wait`가 항상 `CantWait`로 끝난다. | `poll` 1곳. 캡처의 읽기 경로를 w1에서 확인한다. |
| `BufferView`가 살아 있는 동안 버퍼와 device를 없애면 panic이다. `get_mapped_range`는 읽기 매핑에서만 된다. | 캡처 1곳 |
| naga의 검증 오류가 boxed로 바뀌고 IR의 `Expression::As`가 바뀌었다. | 효과 WGSL을 검증하고 std140으로 고치는 [effect.rs](Urivf/engine/vello-web/rust/effect.rs#L64)와 [passes.rs](Urivf/engine/vello-web/rust/passes.rs#L393). `Expression::As`는 쓰지 않는다. |

`vello_gpu`가 wgpu 31로 올라오면 Vello 모듈도 올리고 `wgpu-30` 기능과 버전별 모듈을 지운다. 그때까지 효과 패스는 두 wgpu 버전에서 따로 도므로, 같은 효과의 두 렌더러 결과를 w4에서 픽셀로 비교한다.

## 3. 명령 대응

`Sink`와 `Composer`의 각 항목을 femtovg로 그리는 방법이다. 표에 없는 `backdrop`, `resample`, `push_isolated`, `generate`는 planner의 패스이므로 [5절](#5-효과와-패스)대로 공통 코드가 맡는다.

| 항목 | femtovg | 차이와 위험 |
| --- | --- | --- |
| 도형 채우기·선 | `fill_path`, `stroke_path` | 가장자리가 스텐실과 띠로 만들어져 작은 둥근 모서리의 농도가 다를 수 있다. 얇은 채우기는 femtovg가 CPU 마스크로 바꿔 그린다. |
| 단색, 그라디언트 | `Paint::color`, `linear_gradient_stops`, `two_point_radial_gradient_stops`, `conic_gradient_stops_with_angle` | 여러 색 그라디언트는 256칸 색 표를 샘플링한다. `repeat`·`mirror`는 처음에는 거절하고, 넣을 때는 WGSL 그라디언트 프로그램을 `generate` 패스로 돌려 이미지 붓으로 그린다. [정할 것 6](#정할-것) |
| 이미지 붓 | `Paint::image`와 `REPEAT_X`·`REPEAT_Y`·`NEAREST`·mipmap | 붓 변환은 canvas 변환에 곱하고 경로를 역변환해 맞춘다. 텍스처 일부 영역은 클립으로 자른다. 가장자리 번짐을 w2에서 확인한다. mirror는 거절한다. |
| 블렌드 | Porter-Duff는 `global_composite_operation`, 나머지는 `LayerEffects::with_blend`로 감싼 레이어 | 블렌드 모드가 붙은 그리기마다 오프스크린 하나가 든다. |
| 흐린 둥근 사각형(그림자) | `box_gradient` 또는 가우시안 필터 레이어 | `box_gradient`는 가우시안이 아닌 근사다. 레이어는 그림자마다 오프스크린 blur가 든다. w0에서 픽셀 차이와 시간을 재서 고른다. |
| 사각형 클립 | `intersect_scissor` | — |
| 둥근 사각형·타원 클립 | 그 모양의 경로로 `clip_path` | femtovg가 상자 모양으로 알아보면 shader가 계산한다. `intersect_rounded_scissor`는 조용히 사각형이 될 수 있어 쓰지 않는다. 네 모서리 반경이 제각각인 경우와 둥근 클립이 겹친 경우에 마스크로 가는지는 w2에서 확인한다. |
| 경로 클립 | `clip_path`, `clip_paths` | CPU 마스크. 경로가 그대로이거나 정수 픽셀만 움직이면 다시 만들지 않는다. 모양이 매 프레임 바뀔 때의 비용을 w0에서 재고, 비싸면 그 클립만 지금의 커버리지 합성 패스로 보낸다. |
| 경로 차집합 클립 | 바깥 사각형을 더한 `evenOdd`의 `clip_path`. 일반 `nonZero`는 지금의 커버리지 마스크 패스 | — |
| 레이어 | `begin_layer`(투명도, 블렌드) | 레이어 풀의 기본 한도는 256 MiB다. Urivf의 표면 한도에 맞춘다. |
| 레이어 blur | `LayerEffects::with_filters`의 축별 가우시안 | sigma 8 장치 픽셀을 넘으면 femtovg가 줄인 크기에서 흐린다. Vello와의 차이를 w4에서 본다. |
| 대상 지우기 | `clear_rect` | — |
| 글리프 | `fill_glyph_run`, `stroke_glyph_run` | [4절](#4-텍스트) |

Vello가 거절하는 것은 femtovg도 거절한다. 원근 변환, WGSL이 없는 SkSL·GLSL 효과, 파괴적 합성과 blur 마스크의 조합이 그렇다. 지원 표는 [`vello/support.ts`](Urivf/sdk/src/backends/browser/vello/support.ts)와 같은 형식으로 따로 두고 crate 테스트가 대조한다.

## 4. 텍스트

조판과 질의는 바꾸지 않는다. Parley가 조판하고 `hit`·`range`·`boxes`가 같은 레이아웃을 읽는다. 줄과 상자는 지금처럼 SkParagraph의 값에 맞는다. 바뀌는 것은 글리프를 그리는 방법뿐이다.

- 저장소가 가진 폰트 바이트를 femtovg의 폰트로 등록한다(`add_shared_font_with_index`). 복사하지 않는다.
- femtovg는 `swash` 기능만 켠다. `textlayout`은 rustybuzz 조판기를 끌어오는데 Parley와 겹친다.
- 글리프는 아틀라스에 한 번 올리고 다시 쓴다. 아틀라스는 512×512 RGBA 텍스처(1 MiB) 단위로 늘어난다. Vello의 아틀라스는 한 장이 64 MiB다. 장 수와 첫 프레임 시간은 w0에서 잰다.

예상되는 차이는 다음과 같다.

| 경우 | 예상 |
| --- | --- |
| 힌팅 | 아틀라스 글리프는 `swash`의 힌팅을 켜고 래스터한다. Ganesh·Vello의 힌팅과 같은 결과인지는 읽어서는 알 수 없다. 작은 글자의 가로 획을 w3에서 비교한다. |
| 가로 위치 | 0.1픽셀 단위로 나눠 아틀라스에 올린다. 조판한 폭과 최대 0.05픽셀 어긋난다. |
| 합성 굵게·기울임 | 글리프 묶음에 기울임과 굵게를 주는 인자를 찾지 못했다. 없으면 그런 글자만 경로로 그린다. w3에서 확인한다. |
| 큰 글자, 회전·기울인 글자 | femtovg가 아틀라스 대신 윤곽선으로 그린다. |
| 색 이모지 | femtovg가 PNG와 COLR을 그린다. 표면의 글리프 텍스처 코드와 어느 쪽이 맞는지 w3에서 비교한다. |

글리프를 Urivf가 직접 래스터해 아틀라스와 인스턴스 사각형으로 그리는 방법도 있다. 힌팅, 위치 나눔, 캐시를 Urivf가 정할 수 있고 Vello 프로필도 같이 쓸 수 있다. 그러나 글자는 도형 사이에 순서대로 끼어 있어서, 따로 그리면 글자 묶음마다 렌더 패스가 나뉘거나 planner가 겹치지 않는 그리기의 순서를 바꿔야 한다. 이 작업에서는 하지 않는다. w0과 w3에서 femtovg의 글리프가 시간이나 모양의 기준에 못 미칠 때 별도 작업으로 다시 본다.

밑줄의 skip-ink가 없는 것 같은 [지금의 차이](history/26/12/20/work7-summary.md#skparagraph와-다른-경우)는 조판 쪽이라 그대로 남는다.

## 5. 효과와 패스

효과는 공통 실행기가 지금처럼 WGSL로 실행한다. planner가 배경 필터와 효과 레이어에서 프레임을 나누고, femtovg는 그 사이의 장면 패스만 그린다.

- 장면 패스의 대상은 텍스처 풀의 텍스처다. femtovg는 패스마다 재생하고 `flush_to_output`으로 명령 버퍼를 만든다. 제출은 지금처럼 다음 패스와 묶는다.
- 앞 패스의 결과는 `create_image_from_native_texture`로 등록해 이미지 붓으로 그린다. 프레임이 끝나면 등록을 지운다.
- **femtovg의 `blur_rect`, 팽창·침식, 색 행렬 필터는 쓰지 않는다.** 쓰면 같은 효과가 렌더러마다 다른 코드로 돌아 결과가 갈리고 지원 표도 둘이 된다. 레이어의 가우시안 blur만 예외다. Vello도 그 자리에서는 자기 필터를 쓴다.
- 장치를 잃으면 `Canvas`와 `WGPURenderer`를 버리고 새 표면에서 다시 만든다. 이미지와 문단은 지금처럼 저장소에서 다시 올린다.

## 6. 공급과 빌드

- `@urivf/femtovg-web`이 `femtovg-web.mjs`, `femtovg-web.wasm`, 매니페스트, 라이선스 고지를 내고 앱은 `runtime/femtovg/`에서 제공한다. femtovg 프로필을 선언한 앱에만 들어간다.
- 매니페스트는 공통 로더 ABI와 고정한 엔진 버전(`femtovg`, `wgpu`, `parley`, `wasmBindgen`)을 적는다.
- [build-vello.mjs](Urivf/eng/build-vello.mjs)를 두 모듈을 만드는 스크립트로 바꾼다. 링크 검사는 Vello 모듈에 femtovg가 없고, femtovg 모듈에 `vello_*`가 없고, 둘 다 Skia와 `vello_cpu`가 없음을 본다. 각 모듈의 Cargo lock에 wgpu와 naga가 한 버전씩만 있는지도 본다(Vello 30, femtovg 31).
- SDK와 도구에서 `vello` 불리언을 렌더러별 표로 바꾼다. 대상은 [0절의 마지막 항목](#지금-코드에서-확인한-것)에 적은 파일들이다. `urivf create --render-profiles`와 `doctor`의 안내도 포함한다.
- 테스트는 [공급](Urivf/tests/render-supply.test.mjs), [import 경계](Urivf/tests/render-import-boundary.test.mjs), [프로필](Urivf/tests/render-profiles.test.mjs), [GPU 표면](Urivf/tests/vello-surfaces.browser.mjs), [샘플 비교](Urivf/tests/vello-apps.browser.mjs)에 femtovg 프로필을 더한다.

## 7. 예상 한계

- 기본 프로필이 아니다. 검증을 마치지 않은 선택형 렌더러로 낸다.
- 글자와 도형의 가장자리가 Ganesh와 다르다. 얼마나 다른지는 w2와 w3에서 잰다.
- `repeat`·`mirror` 그라디언트와 mirror 이미지 셰이더는 거절한다.
- Vello 프로필의 [지원하지 않는 조합](history/26/12/20/work7-summary.md#지원하지-않는-조합)은 그대로 적용된다.
- 확인 범위는 Windows Chromium과 WebView2다. Android WebView, Chromium 밖의 브라우저, macOS·Linux·iOS는 이 작업에서 다루지 않는다.

## 하지 않을 것

- **기본 프로필 변경과 자동 전환.** 결과가 좋아도 별도 결정이다.
- **Vello 프로필 제거.** 두 선택지를 나란히 두고 비교한다.
- **femtovg의 OpenGL 렌더러.** WebGL2에서 wgpu 없이 그릴 수 있어 모듈이 약 3 MB 작아질 수 있다. 그러나 효과 실행기가 wgpu라서 work7에서 지운 GLSL 실행 코드를 다시 만들어야 한다.
- **femtovg의 조판(`fill_text`).** SkParagraph에 맞춘 조판을 잃는다.
- **femtovg 포크.** 셰이더에 `repeat`·`mirror`나 클립을 더하면 femtovg와 wgpu를 올릴 때마다 다시 맞춰야 한다. 못 그리는 것은 공통 패스로 보낸다.
- **자체 글리프 렌더러와 범용 렌더 그래프.** 글리프는 [4절](#4-텍스트)의 이유로 미룬다. 패스 순서와 텍스처 자리는 지금의 planner가 이미 정한다.
- **worker 렌더링과 네이티브 전경.** Vello와 같은 상태로 둔다.

## 순서와 완료 기준

| 단계 | 내용 | 완료 기준 |
| --- | --- | --- |
| w0 실현성 | 저장소 밖 임시 crate와 페이지. 같은 장면을 `vello_gpu` 0.5.0(wgpu 30)과 femtovg 0.29.1(wgpu 31)로 그린다. 지금 crate의 wgpu 파일 셋을 wgpu 31로 컴파일해 고칠 자리를 센다. 장면은 둥근 사각형·선·그라디언트 300개, 둥근 클립과 경로 클립, 그림자 20개, [work7의 24줄 436글리프](history/26/12/20/work7-summary.md#글리프-아틀라스)다. | 아래 [진행 기준](#w0의-진행-기준)을 판정하고 수치를 이 문서에 적는다. |
| w1 공통 엔진 분리 | 2절의 구조로 나누고 planner를 일반화한다. femtovg 코드는 아직 없다. | 공통 wgpu crate가 `wgpu-30`과 `wgpu-31` 양쪽으로 컴파일되고 그 테스트가 양쪽에서 통과한다. Vello crate·Node·브라우저 테스트가 모두 통과한다. 두 표면의 픽셀 차이 0이 유지된다. `vello-web.wasm`의 크기 변화가 1% 이내다. |
| w2 도형과 공급 | femtovg `Sink`, 이미지, 클립, 레이어. 프로필 선택과 6절의 공급. | 글자와 효과가 없는 프레임을 두 API에서 그린다. 도형, pad 그라디언트, 사각형·둥근 클립만 있는 프레임의 패스 수가 1이다. femtovg 전용 앱의 `node_modules`, Cargo lock, 배포물에 Skia·CanvasKit·Vello가 없다. Vello 전용과 Ganesh 전용 앱의 배포물은 바뀌지 않는다. |
| w3 텍스트 | 글리프 묶음, 장식, 그림자, 이모지 | Testbed 3과 Cupertino 2의 글자 화면이 나온다. 4절 표의 각 항목에 잰 값이나 확인한 동작을 적는다. |
| w4 효과와 수명 | 효과 패스 연결, 캡처, 플랫폼 뷰의 앞뒤 표면, 손실 복구 | [Backdrop opacity](sample/urivf-backdrop-opacity-app/README.ko.md) 네 패널과 효과 미리보기가 Vello 프로필과 같은 판정을 받는다. 리사이즈, GPU 손실, 종료 뒤 미반납과 중복 반납이 0건이다. |
| w5 비교와 문서 | [work6의 방법](history/26/12/20/work6-summary.md#측정-방법)으로 세 장면을 다섯 프로필로 잰다. Ganesh와의 화면 비교, README와 CLI 문서 | 수치와 판정을 요약으로 남긴다. WebView2에서 한 번 실행한다. |

### w0의 진행 기준

기준 값은 제안이다. 같은 날 같은 기기에서 이어서 잰다.

| 확인 | 진행 조건 |
| --- | --- |
| wgpu의 WebGPU와 GL 백엔드 모두에서 그려지는가 | 둘 다 그려져야 한다. GL에서 안 되면 `femtovg-webgpu`만 낼지 다시 정한다. |
| 글자 436글리프의 반복 프레임과 스크롤 | `submit`이 돌아올 때까지의 시간이 함께 잰 Vello의 경로 그리기보다 짧다. work7에서 Vello의 반복 프레임은 WebGPU 1.8 ms, WebGL2 1.5 ms였다. |
| 도형 장면의 제출부터 GPU 완료까지 | 두 API 모두 Vello보다 길지 않다. |
| 모듈 크기 | 같은 구성의 Vello 임시 모듈보다 10% 넘게 크지 않다. wgpu 30과 31의 차이가 섞이므로 렌더러를 뺀 빈 모듈의 크기도 두 버전에서 적는다. |
| 그림자 | `box_gradient`와 가우시안 레이어 각각의 픽셀 차이와 시간을 적고 하나를 고른다. |
| 경로 클립 | 고정된 클립, 정수가 아닌 거리로 움직이는 클립, 모양이 바뀌는 클립 각각에서 마스크를 다시 만드는지와 그 시간을 적는다. 모양이 바뀌는 클립은 femtovg로 마스크 텍스처를 그려 합성하는 방법과 나란히 잰다. |
| 얇은 채우기 | 1픽셀 선 100개의 CPU 시간을 적는다. |

글자와 도형 가운데 어느 쪽도 Vello보다 빠르지 않으면 멈추고 수치만 이력에 남긴다.

## 정할 것

1. **femtovg 버전과 wgpu. 정했다(2026-12-26): femtovg 0.29.1과 wgpu 31.0.1.** 0.28.0은 재지 않는다. Vello 모듈은 `vello_gpu`가 wgpu 31로 올라올 때까지 wgpu 30에 남고, 공통 wgpu crate가 두 버전을 받친다. [2절](#wgpu-두-버전)
2. **패키지 구조.** 2절의 세 패키지와, 지금 crate에 cargo 기능으로 femtovg를 넣어 두 번 빌드하는 방법이 있다. **추천: 세 패키지.** 설치할 패키지가 선언한 프로필과 일대일로 맞는다. 대신 w1의 이동 범위가 크다.
3. **이름.** 프로필 `femtovg-webgpu`·`femtovg-webgl2`, 렌더러 `femtovg-wgpu`, 패키지 `@urivf/femtovg-web`, 공통 패키지 `@urivf/wgpu-web`.
4. **SDK 폴더.** `vello/`를 공통 이름으로 옮기면 `@urivf/sdk/testing/vello-backend` 같은 경로가 바뀐다. **추천: 옮기고 기존 export 이름은 유지한다.**
5. **SIMD 요구.** Vello 모듈은 스트립 때문에 `simd128`로 빌드하고 SIMD 없는 브라우저에서 멈춘다. femtovg에는 그 이유가 없다. **추천: w0에서 SIMD 없이도 재고, 차이가 5% 미만이면 femtovg 모듈은 SIMD를 요구하지 않는다.** 그러면 `vello-webgl2`가 못 도는 브라우저에서 `femtovg-webgl2`가 돈다.
6. **`repeat`·`mirror` 그라디언트.** 거절로 시작할지, 처음부터 `generate` 패스로 그릴지. 저장소의 샘플 가운데 이 타일 모드를 쓰는 곳은 찾지 못했다. `generate`로 그리면 그런 그리기마다 텍스처 하나와 패스 하나가 든다. **추천: 거절로 시작하고, w4에서 효과 패스를 연결할 때 그라디언트 프로그램을 더할지 정한다.**
7. **공통 엔진을 crate 둘로 쪼갤지.** wgpu를 모르는 crate와 wgpu crate로 나누면 경계를 컴파일러가 지키고, wgpu 30과 31에 따라 달라지는 코드와 기능 선택이 한 crate에 갇힌다. 대신 Rust crate가 하나 늘고 w1의 이동 범위가 커진다. **추천: 쪼갠다.** 1번에서 wgpu 두 버전을 받치기로 했기 때문이다. 한 crate에 두고 모듈과 테스트로 지키는 방법도 되지만, 그러면 프레임 해석과 planner의 테스트까지 wgpu 기능을 골라 컴파일해야 한다.
8. **Vello 모듈을 wgpu 31로 올리는 때.** `vello_gpu`의 새 릴리스를 기다릴지, main의 git 의존성이나 패치로 앞당길지. 2026-12-26의 main은 wgpu 30이라 지금은 앞당길 방법이 없다. **추천: crates.io 릴리스를 기다린다.**
