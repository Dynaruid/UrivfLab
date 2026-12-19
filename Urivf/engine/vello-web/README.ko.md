# Urivf 웹 Vello 렌더러

[English](README.md) | **한국어**

`@urivf/vello-web`은 Urivf Web 프레임을 [Vello GPU](https://github.com/linebender/vello)로 브라우저 canvas에 그립니다. WebGPU와 WebGL2 두 경로가 있습니다. [SDK](../../sdk/README.ko.md)는 렌더 프로필 `vello-webgpu`, `vello-webgl2`로 이 렌더러를 선택하고, 텍스트와 자원은 계속 [`@urivf/skia-web`](../skia-web/README.ko.md)에서 가져옵니다.

아직 검증을 마치지 않은 렌더러입니다. clear, save·restore, affine 변환, 교차 사각 클립, 단색 사각형, 불투명한 일반 레이어, 중첩 picture를 그립니다. 모서리가 모두 직각인 둥근 사각형은 사각형으로 처리합니다. 다른 명령이 필요한 프레임은 GPU에 보내기 전에 거절합니다. 오류에 첫 미지원 명령, 그 명령을 감싼 picture, 미지원 명령 전체의 opcode가 들어가므로 일부가 빠진 프레임을 그리지 않습니다.

## 구성

- [`rust/`](rust/lib.rs)는 crate입니다. `wasm32-unknown-unknown` 모듈 하나에 두 GPU 경로가 들어 있습니다. `vello_gpu` 0.5.0은 `wgpu`, `webgl` 기능을 켜고, wgpu 30은 브라우저 WebGPU 백엔드만 켭니다.
- [`src/loader.ts`](src/loader.ts)는 `@urivf/vello-web/loader`로 내보내는 로더입니다. 런타임을 내려받아 파일마다 매니페스트와 대조하고, 페이지당 모듈을 한 번 시작한 뒤 표면을 엽니다.

## 런타임

패키지 빌드가 아래 파일을 `dist/runtime`에 씁니다. `urivf.renderProfiles`에 Vello 프로필을 넣은 앱만 이 파일을 `runtime/vello/`에서 제공합니다. 다른 앱에는 들어가지 않습니다.

| 파일 | 내용 |
| --- | --- |
| `manifest.json` | 스키마 `urivf.vello/v1`, 로더 ABI, 패키지 버전, 고정한 엔진 버전, 아래 두 파일의 SHA-256 |
| `vello-web.mjs` | wasm-bindgen JavaScript 바인딩 |
| `vello-web.wasm` | 모듈 |
| `THIRD_PARTY_LICENSES.txt` | 모듈에 링크된 모든 Rust crate의 라이선스 표기와 라이선스 본문 |

`loadVello`는 `stage`가 든 `VelloError`로 실패합니다. 잘못된 매니페스트(`manifest`), 받을 수 없는 파일(`missing-file`), 크기나 해시 불일치(`integrity`), 시작하지 못한 모듈(`module`), 브라우저가 제공하지 않는 GPU(`webgpu-unavailable`, `webgpu-adapter`, `webgpu-device`, `webgl2-context`)를 구별합니다.

WebGL2 경로는 런타임을 불러온 창이 만든 canvas가 필요합니다. 다른 창의 canvas는 `canvas-realm`으로 거절합니다.

## 프레임

표면은 `encodeFrame(frame, resolve, { format: 'web' })`의 바이트를 읽고 `decodeWebFrame`과 같은 구조를 검사합니다. 헤더와 길이, 최대 4096개 레코드, 유한수, 그리는 명령 앞의 paint, 각 명령이 선언한 연속 행, 자원 식별자, 플래그 마스크, save 균형과 최대 32단계 레이어 중첩입니다. 등록한 picture는 합쳐서 96 MiB 분량의 레코드까지 보관합니다. paint 효과 내부 값은 효과를 그리는 단계에서 읽습니다.

SDK가 크기 변경 동안 더 큰 backing을 유지하면 프레임은 backing의 일부에 그려집니다. `submit`은 backing 크기, 프레임이 덮는 `left..right`와 `0..bottom`, 배율을 받고 나머지를 투명하게 둡니다. `maxDimension`은 GPU가 받는 최대 너비·높이입니다. WebGPU는 adapter가 지원하는 텍스처 크기 전체를 요청합니다.

`submit`이 GPU에 아무것도 보내기 전에 실패하면 `frame-decode`, `frame-scene`, `frame-unsupported`, `frame-size`, `frame-render`, `surface-lost` 중 하나입니다. 프레임 상태를 알 수 없는 경우는 `frame-fence`(WebGL2가 명령을 받았지만 fence를 만들지 못함)와 `panic`뿐입니다. `poll`은 끝난 프레임을 한 번씩 돌려주고, 유실된 context의 프레임은 돌려주지 않습니다. `GPUDevice.destroy()`가 Vello의 매핑 버퍼를 해제하면 wgpu staging belt 안에서 trap이 납니다. SDK는 자기 device를 destroy하지 않고, GPU 프로세스 충돌은 이 버퍼를 해제하지 않습니다.

## 빌드와 테스트

저장소 루트에서 `npm run build:sdk`를 실행하면 잠긴 의존성으로 crate를 컴파일하고, 고정한 wasm-bindgen CLI를 실행하고, 로더를 컴파일합니다. crate 단위 테스트는 저장소 루트에서 실행합니다.

```powershell
cargo test --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/vello-wire.test.mjs Urivf/tests/vello-display.test.mjs
node Urivf/tests/vello-surfaces.browser.mjs
```

[`vello-wire.test.mjs`](../../tests/vello-wire.test.mjs)는 빌드한 모듈을 Node에서 실행해 TypeScript decoder와 같은 프레임을 받고 거절하는지 확인합니다. [`vello-surfaces.browser.mjs`](../../tests/vello-surfaces.browser.mjs)는 headless Chromium이 쓸 수 있는 GPU가 필요합니다. 같은 프레임을 WebGPU와 WebGL2에 그려 픽셀을 비교하고, SDK display를 크기 변경, GPU 프로세스 충돌이나 WebGL2 context 유실, 진행 중인 프레임이 있는 종료까지 실행합니다.

## 라이선스

Urivf가 작성한 코드는 BSD-3-Clause입니다. 모듈에 링크된 Vello, wgpu와 그 의존성은 각자의 라이선스를 따르며, 생성된 `THIRD_PARTY_LICENSES.txt`에 나열됩니다. [Urivf 라이선스](LICENSE.md)
