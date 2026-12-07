# Urivf WGSL 컴파일러

WGSL fragment 효과를 WebGL2용 GLSL ES 3.00으로 변환하는 빌드 도구다. Node.js 24.3 이상에서 TypeScript 소스를 직접 실행하고, 루트 npm lock에 고정한 `naga-wasi-cli`의 WASM 바이너리로 변환한다. [Node.js TypeScript 지원](https://nodejs.org/docs/latest-v24.x/api/typescript.html#type-stripping) · [naga-wasi-cli](https://www.npmjs.com/package/naga-wasi-cli)

## 실행

저장소 루트에서 실행한다. 의존성을 처음 설치할 때 `npm ci`를 사용한다.

```powershell
npm run wgsl "--" validate tools/Urivf.Wgsl/examples/tint.wgsl tools/Urivf.Wgsl/examples/tint.effect.json
npm run wgsl "--" compile tools/Urivf.Wgsl/examples/tint.wgsl tools/Urivf.Wgsl/examples/tint.effect.json .tmp/tint-webgl2
npm run typecheck --workspace @urivf/wgsl-tool
node tools/Urivf.Wgsl/check-webgl2.ts
```

`validate`는 WGSL 검증, GLSL 변환과 바인딩 생성을 실행한다. `compile`은 `vertex.glsl`, `fragment.glsl`, `webgl2-bindings.json`, `manifest.json`을 쓴다. 같은 경로에서 재컴파일하면 도구가 만든 디렉터리를 갱신한다. 매니페스트에는 원본, 정의와 결과물의 SHA-256이 들어간다. 검사 스크립트는 설치된 Chrome에서 결과를 링크하고, 텍스처와 두 uniform 블록으로 2×2 픽셀을 그려 비교한다.

## 효과 계약

정의 파일에서 `schema: 1`, `assetId`, `entryPoint`, `requiredBackends`를 지정한다. `requiredBackends`에 `webgl2-fragment`가 들어간 Doroti 정의도 사용할 수 있다. Urivf는 WebGL2 결과를 생성한다.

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

디스플레이 표면에서는 기존 프레임버퍼의 지정 영역을 GPU 텍스처로 복사하고 같은 WebGL2 컨텍스트에서 효과를 실행한다. 효과가 성공하면 CanvasKit이 출력 텍스처의 수명을 관리한다. `ImageFiltered`의 자식이나 격리된 레이어 표면에서는 옵션의 `fallback` SkSL을 사용한다. 기본 대체 동작은 입력 색상을 유지한다. [CanvasKit 합성 경로](../../Urivf/engine/skia-web/src/scene-effects.ts)

`resolutionScale`은 입력 캡처에 대한 출력 텍스처의 가로·세로 배율이다. 기본값은 1이며 0보다 크고 1 이하인 값을 받는다. 예를 들어 0.5이면 `frame.input_size`는 캡처 크기, `frame.output_size`는 절반 크기가 된다. `frame.scale`은 입력 캡처의 논리 픽셀당 배율이며, 출력은 캡처 영역에 맞춰 선형 보간한다.
