# Urivf WGSL 컴파일러

WGSL 효과에서 WebGL2용 GLSL ES 3.00, WebGPU용 바인딩, Skia RuntimeEffect용 SkSL을 생성한다. Node.js 26 이상에서 TypeScript를 직접 실행한다. GLSL은 루트 npm lock의 `naga-wasi-cli`로 만든다. [SkSL 출력기](sksl/src/writer.rs)는 Naga가 검증한 중간 표현을 읽는 빌드 전용 WASM이다.

## 실행

저장소 루트에서 실행한다. 의존성을 처음 설치할 때 `npm ci`를 사용한다. 소스 체크아웃에서 schema 2를 쓰려면 Rust와 `rustup target add wasm32-unknown-unknown`이 필요하다. Node가 [Cargo.lock](sksl/Cargo.lock)을 사용해 출력기를 빌드한다. 설치된 앱은 `@urivf/cli`에 든 컴파일러를 쓰므로 이 폴더와 Rust가 필요 없다.

```powershell
npm run wgsl "--" validate tools/Urivf.Wgsl/examples/tint.wgsl tools/Urivf.Wgsl/examples/tint.effect.json
npm run wgsl "--" compile tools/Urivf.Wgsl/examples/tint.wgsl tools/Urivf.Wgsl/examples/tint.effect.json .tmp/tint-webgl2
npm run typecheck --workspace @urivf/wgsl-tool
node tools/Urivf.Wgsl/check-webgl2.ts
node --test --test-timeout=1200000 tools/Urivf.Wgsl/compiler.test.mjs tools/Urivf.Wgsl/generate.test.mjs
```

`validate`는 선택한 대상의 컴파일과 바인딩 검사를 수행한다. `compile`은 `effect.json`과 `manifest.json`을 쓴다. WebGL2를 요청하면 `vertex.glsl`, `fragment.glsl`, `webgl2-bindings.json`도 쓴다. `module SOURCE.wgsl DEFINITION.effect.json OUTPUT.ts`는 같은 자산을 TypeScript 모듈로 쓴다. 변환 오류가 나면 파일, 위치, 대상과 사유를 출력하고 실패한다.

## 자동 생성

위 명령은 효과 하나를 검사하거나 살펴볼 때 쓴다. 평소에는 빌드가 [generate.ts](generate.ts)로 모듈을 만든다.

| 소유자 | 생성 위치 | 만드는 시점 |
| --- | --- | --- |
| `@urivf/core` | `src/ui/effects/*.effect.ts` | `npm run build:sdk`, 패키지의 `build`·`prepack` |
| 다른 패키지 | `src/effects/*.effect.ts` | 위와 같음 |
| 앱 | `src/effects/*.effect.ts` | `urivf prepare`·`dev`·`build`·`types` |

- 소유자의 `assets/shaders/<이름>.effect.json`마다 모듈 하나를 만든다. 이름의 `_`는 `-`로 바뀐다. 하위 폴더에는 공통 WGSL만 둔다.
- 정의, 원본, 공통 파일, 컴파일러와 그 바이너리의 해시를 `effects.json`에 기록한다. 입력이 같으면 컴파일도 파일 쓰기도 하지 않는다. 빌드 로그의 `"stage":"effects"`에서 `compiled`와 `written`을 확인한다.
- 모든 효과가 성공해야 모듈을 교체한다. 정의가 사라진 모듈은 지운다. 생성 머리말이 없는 파일은 바꾸지 않고 실패한다.
- 생성된 모듈은 모두 git에서 제외한다. 새로 받은 저장소에서는 첫 빌드가 만든다. npm 패키지에는 포함된다.
- 빌드를 생략하는 `npm run prepare:sample`과 `npm run pack:sdk`는 원본보다 오래된 모듈이 있으면 실패한다.

[build.ts](build.ts)는 타입 검사를 통과한 TypeScript를 JavaScript로 바꾸고 SkSL 출력기 WASM, 라이선스와 함께 `Urivf/sdk/tooling/cli/compiler`에 넣는다. Node가 `node_modules`의 TypeScript를 실행하지 않기 때문이다. SDK 빌드도 이 복사본으로 효과를 만든다. 이 폴더는 직접 고치지 않는다.

정의의 `common`에는 정의 파일 기준 상대 경로로 공통 WGSL을 적는다. 순서대로 원본 뒤에 이어 붙이며 오류는 원래 파일과 줄로 표시한다. schema 1에서도 `common`과 `source`를 쓸 수 있다. schema 1의 `source`를 생략하면 정의와 이름이 같은 `.wgsl`을 읽는다.

## schema 2와 Skia

`source`는 정의 파일을 기준으로 한 WGSL 상대 경로다. `requiredBackends`에서 `webgl2-fragment`, `webgpu-fragment`, `skia-runtime`을 선택한다. GPU 패스가 있으면 `entryPoint`는 fragment 함수이고 `skia.entryPoint`는 Skia가 실행할 로컬 함수다. fragment는 이 함수를 호출하거나, 이 함수가 호출하는 함수 중 모든 자식을 읽는 것을 호출해야 한다. 둘 다 아니면 계산이 두 벌이 되므로 거절한다. Skia만 쓰면 `entryPoint`가 로컬 또는 메시 함수다. Skia 함수는 `fn name(point: vec2f) -> vec4f` 형태로 미리 곱한 RGBA를 반환한다.

| 예제 | 좌표와 입력 | 생성물 |
| --- | --- | --- |
| [shadow_falloff](../../Urivf/engine/graphite-web/assets/shaders/shadow_falloff.effect.json) | `mesh`의 보간 좌표를 그대로 전달한다. | SkSL과 float 6개 |
| [probe](../../Urivf/tests/effects/probe.effect.json) | `local`과 자식 하나를 사용한다. GPU 패스는 아래에서 위로 증가하는 UV를 픽셀 중심에 맞춰 로컬 좌표로 변환한다. | WGSL, GLSL, SkSL과 행렬·배율 배치 |
| [bounded_blur](../../Urivf/assets/shaders/bounded_blur.effect.json) | `local`과 자식 하나를 사용한다. 두 진입점이 `blur_at`을 함께 호출하고 경계 판정의 보정값만 다르게 넘긴다. | WGSL, SkSL과 float 9개 |
| [backdrop_mix](../../Urivf/assets/shaders/backdrop_mix.effect.json) | `local`과 자식 둘을 사용한다. 원본이 먼저, 필터 결과가 다음이다. | SkSL과 불투명도 float 1개 |
| [ink_sparkle](../../packages/material/assets/shaders/ink_sparkle.effect.json) | `local`만 쓰는 페인트다. WGSL은 [Flutter 변환기](../Urivf.FrameworkToTypeScript/generate-ink-sparkle-shader.ts)가 쓴다. | WGSL, SkSL과 Flutter 순서의 float 28개 |
| [tint](../../sample/urivf-testbed-app-3/assets/shaders/tint.effect.json) | `local`과 자식 하나를 쓰는 레이어 필터다. | WGSL, SkSL과 float 1개 |

`skia.children`의 각 원소는 입력 텍스처 이름 `name`과 그 이미지 전용 샘플 함수 `sample`을 지정한다. 함수는 로컬 좌표를 받아 이미지별 UV 변환과 경계 처리를 거쳐 원래 샘플 또는 투명색을 돌려준다. 색상 계산은 호출자에 둔다. SkSL은 이 함수의 호출을 해당 자식의 `eval(point)`로 옮긴다. 자식 셰이더가 로컬 행렬과 타일 모드를 적용한다. 두 번째 텍스처의 슬롯은 `0/3`이고 두 자식 합성은 Skia 전용이다.

SkSL은 선택한 함수와 그 하위 함수만 출력한다. f32 벡터·행렬, i32, bool, 분기와 정수 상수 범위에서 `++` 또는 `--`로 진행하는 `for`를 지원한다. `1/0` 구조체의 f32 스칼라·벡터·행렬을 선언 순서와 열 순서로 펼친다. `skia.source`가 SkSL이며 `skia.bindings`에 자식 순서, WGSL 바이트 오프셋, float 시작 인덱스와 개수가 들어 있다. GPU와 공유하는 효과는 바이트와 float 직렬화를 각각 검사한다.

schema 2의 WebGL2 GLSL은 [glsl.ts](glsl.ts)가 줄여서 쓴다. `main`에서 닿지 않는 함수를 지우고, uniform 블록의 인스턴스 이름을 짧게 바꾸고, 공백을 뺀다. 한 원본에 진입점이 여럿이거나 Skia 함수가 따로 있어도 각 효과에는 자기가 쓰는 코드만 남는다. 프레임에 실리는 WebGL2 효과의 한도 16,384자는 이 결과로 잰다. 블록과 sampler의 이름·슬롯은 `webgl2-bindings.json`에 적힌 그대로다. schema 1의 출력은 바꾸지 않는다. `check-webgl2.ts`는 두 출력이 같은 픽셀을 그리는지 Chromium에서 확인한다.

## 엔진 내부 모듈

`requiredBackends`가 `webgpu-module` 하나이면 WGSL 전체를 렌더러가 직접 쓰는 모듈로 다룬다. 효과가 아니므로 `entryPoint`와 `skia` 대신 원본에 있는 진입점을 모두 `entryPoints`에 적는다. 바인딩 계약은 적용하지 않는다. 생성물의 `profile`은 `urivf-shader-module`이며 WGSL과 진입점 이름만 담는다. [effect_vertex](../../Urivf/assets/shaders/effect_vertex.effect.json)와 [effect_capture](../../Urivf/assets/shaders/effect_capture.effect.json)를 Graphite는 생성 모듈로, palettev는 Rust의 `include_str!`로 읽는다.

## 기존 schema 1과 GPU 패스 계약

정의 파일에서 `schema: 1`, `assetId`, `entryPoint`, `requiredBackends`를 지정한다. `requiredBackends`에는 `webgl2-fragment`가 들어가야 하며 `webgpu-fragment`, `metal-fragment`, `vulkan-fragment`를 함께 적을 수 있다. 같은 형식의 Doroti 정의도 사용할 수 있다. Urivf는 WebGL2 결과를 생성하고, WebGPU 렌더러는 원본 WGSL을 그대로 실행한다.

fragment 함수는 기본 perspective/center 보간의 `@location(0) vec2<f32>`를 받아 `@location(0) vec4<f32>`를 반환한다. 생성한 vertex shader는 정점 속성 없이 삼각형 하나를 그린다. 이 패스의 UV 원점은 GL 뷰포트의 왼쪽 아래다.

| WGSL 그룹/바인딩 | 용도                                                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `0/0`            | 입력 이미지 한 개 `texture_2d<f32>`                                                                                              |
| `0/1`            | 입력 이미지를 샘플링할 `sampler`                                                                                                 |
| `0/2`            | 32바이트 프레임 uniform. 순서대로 입력 크기 `vec2<u32>`, 출력 크기 `vec2<u32>`, 원점 `vec2<f32>`, 배율 `f32`, 시간 `f32`를 둔다. |
| `1/0`            | 사용자 uniform 구조체                                                                                                            |

각 바인딩은 선택 사항이다. 사용자 uniform은 `f32`·`i32`·`u32`, 해당 벡터, `f32` 행렬, 구조체와 GLSL ES 3.00으로 변환 가능한 고정 길이 배열을 사용할 수 있다. [WGSL 메모리 배치](https://www.w3.org/TR/WGSL/#memory-layout)

`webgl2-bindings.json`은 선택한 진입점에서 Naga가 출력한 결합 sampler와 uniform 블록을 나열한다. sampler의 `name`과 `textureUnit`은 `gl.uniform1i`에, 블록의 `name`과 `slot`은 `gl.getUniformBlockIndex`와 `gl.uniformBlockBinding`에 사용한다. sampler 없이 텍셀을 읽는 경우 `sampler` 참조는 `null`이다.

블록의 `layout.size`는 GLSL `std140`의 크기다. 각 멤버의 `offset`과 `wgslOffset`은 각각 WebGL2와 WGSL에서 상위 구조체 시작점으로부터의 바이트 위치다. 배열은 원소 간격을, 행렬은 열 간격을 `stride`와 `wgslStride`에 기록한다. `wgslSize`는 WGSL 블록의 바이트 크기다. [WebGL2 명세](https://registry.khronos.org/webgl/specs/latest/2.0/)

## CanvasKit 장면에서 사용

`ImageFilter.webGL2Backdrop({ vertex, fragment, bindings }, { bounds, parameters })`에 컴파일 결과 세 개를 전달하고 `BackdropFilter`에 지정한다. `parameters`는 `webgl2-bindings.json`의 사용자 블록 크기와 오프셋으로 채운 `Uint8Array`다. 프레임 블록에는 캡처 크기, 논리 원점, 배율과 옵션의 `time`을 넣는다. 출력 색상은 premultiplied RGBA다. [Testbed 3 예제](../../sample/urivf-testbed-app-3/src/scene-effects.ts)

`effect.json`은 효과 자산 하나다. 원본 WGSL, 진입점, WebGL2 결과와 결합 정보를 함께 담는다. `ImageFilter.webGL2Backdrop`은 세 파일 대신 이 자산도 받는다. 이때 Ganesh는 WebGL2 결과를 실행하고, palettev는 두 프로필 모두, Graphite는 WebGPU에서 WGSL을 wgpu로 실행한다. palettev WebGL2에서는 wgpu가 WGSL을 GLSL로 옮기며 이 도구의 GLSL 결과는 쓰지 않는다. 두 바인딩 배치 중 어느 쪽에서도 사용자 블록은 같은 바이트를 받는다.

디스플레이 표면에서는 기존 프레임버퍼의 지정 영역을 GPU 텍스처로 복사하고 같은 WebGL2 컨텍스트에서 효과를 실행한다. 효과가 성공하면 CanvasKit이 출력 텍스처의 수명을 관리한다. `ImageFiltered`의 자식이나 격리된 레이어 표면에서는 옵션의 `fallback` SkSL을 사용한다. 기본 대체 동작은 입력 색상을 유지한다. [CanvasKit 합성 경로](../../Urivf/engine/skia-web/src/scene-effects.ts)

`resolutionScale`은 입력 캡처에 대한 출력 텍스처의 가로·세로 배율이다. 기본값은 1이며 0보다 크고 1 이하인 값을 받는다. 예를 들어 0.5이면 `frame.input_size`는 캡처 크기, `frame.output_size`는 절반 크기가 된다. `frame.scale`은 입력 캡처의 논리 픽셀당 배율이며, 출력은 캡처 영역에 맞춰 선형 보간한다.

## 페인트와 레이어 필터에서 사용

`new RuntimeShader(effect, uniforms)`와 `ImageFilter.shader({ effect, uniforms }, options)`에 생성한 효과 하나를 넘긴다. Ganesh와 Graphite는 효과의 SkSL을, palettev는 WGSL을 실행한다. `uniforms`는 사용자 블록 `1/0`의 `f32` 멤버를 선언 순서대로 채운 값이다. 개수가 다르거나, 좌표가 `local`이 아니거나, 자식 수가 페인트 0개·필터 1개와 다르면 생성할 때 오류가 난다.

효과에 한쪽 출력만 있어도 된다. SkSL이 없으면 Ganesh는 거절하고 Graphite는 WGSL 패스로 그린다. WGSL이 없으면 palettev가 거절한다.

직접 작성한 SkSL은 `new RuntimeShader(sksl, uniforms, effect)`와 `ImageFilter.shader({ source, uniforms, effect }, options)`로 계속 쓸 수 있다. 이때 Skia는 효과의 SkSL 대신 넘겨받은 문자열을 실행하고, `effect`는 palettev가 실행할 WGSL만 제공한다.

`RuntimeShader`의 WGSL 패스는 입력 이미지 없이 색을 만든다. 따라서 `0/0` 텍스처와 `0/1` sampler를 읽으면 거부된다. 프레임 블록의 `origin`은 출력 왼쪽 위의 로컬 좌표, `scale`은 로컬 단위당 출력 픽셀 수다. 로컬 좌표는 `frame.origin + vec2f(uv.x, 1.0 - uv.y) * vec2f(frame.output_size) / frame.scale`이다. [Shallow Water 예제](../../sample/urivf-shallow-water-app/assets/shaders/sand.wgsl)
