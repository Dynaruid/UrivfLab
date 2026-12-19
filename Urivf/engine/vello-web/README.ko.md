# Urivf 웹 Vello 렌더러

[English](README.md) | **한국어**

`@urivf/vello-web`은 Urivf Web 프레임을 [Vello GPU](https://github.com/linebender/vello)로 브라우저 canvas에 그립니다. WebGPU와 WebGL2 두 경로가 있습니다. [SDK](../../sdk/README.ko.md)는 렌더 프로필 `vello-webgpu`, `vello-webgl2`로 이 렌더러를 선택하고, 텍스트와 자원은 계속 [`@urivf/skia-web`](../skia-web/README.ko.md)에서 가져옵니다.

아직 검증을 마치지 않은 렌더러입니다. clear, save·restore, affine 변환, 교차 사각 클립, 단색 사각형, 중첩 picture를 그립니다. 모서리가 모두 직각인 둥근 사각형은 사각형으로 처리합니다. 나머지 명령은 건너뛰고 프레임마다 Web frame wire opcode와 함께 보고합니다.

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

## 빌드와 테스트

저장소 루트에서 `npm run build:sdk`를 실행하면 잠긴 의존성으로 crate를 컴파일하고, 고정한 wasm-bindgen CLI를 실행하고, 로더를 컴파일합니다. crate 단위 테스트는 저장소 루트에서 실행합니다.

```powershell
cargo test --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
```

## 라이선스

Urivf가 작성한 코드는 BSD-3-Clause입니다. 모듈에 링크된 Vello, wgpu와 그 의존성은 각자의 라이선스를 따르며, 생성된 `THIRD_PARTY_LICENSES.txt`에 나열됩니다. [Urivf 라이선스](LICENSE.md)
