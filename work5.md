# work5. rust-skia로 WebGPU 렌더러 추가하기

2026-12-28 KST · UrivfLab `main` · 검토 기준 `430364f` · **w5.1~w5.5 구현, Windows와 Galaxy S25에서 확인 · 커밋 전** · [결과](#결과) · [기존 렌더러](work.md) · [스크롤 성능](work2.md) · [갤럭시 오류](work3.md) · [네이티브 뷰](work4.md)

**브라우저와 Tauri WebView에 `graphite-webgpu`를 네 번째 프로필로 추가한다.** Rust에서 Skia Graphite가 앱의 WebGPU 텍스처에 직접 그린다. 문단과 글리프는 SkParagraph, 도형과 필터는 Skia, 앱이 준 WGSL은 같은 장치의 wgpu가 처리한다. 앱이 이 프로필 하나만 선언해도 텍스트 입력부터 화면 캡처까지 동작하는 것이 목표다.

**선택형으로 도입을 권한다.** [rust-skia 0.159.0](https://github.com/rust-skia/rust-skia/releases/tag/0.159.0)에서 Urivf가 이미 쓰는 Wasm 타깃과 wgpu 31 조합을 지원하기 시작했다. [기존에 관찰한 글자 농도 차이](work.md#글자의-농도)와 효과별 구현 차이를 Skia로 얼마나 줄일 수 있는지, WebGPU에서 그 비용이 얼마인지 같은 앱으로 비교할 수 있다. 업스트림의 지원은 아직 실험적이다. Ganesh와의 화질 일치나 femtovg보다 빠른 실행은 확인할 항목이다.

| 순서 | 작업 | 완료를 판단할 결과 |
| --- | --- | --- |
| [w5.1](#w51) | 선택한 앱에만 패키지를 공급하고 실제 SDK에서 첫 프레임을 낸다. | Graphite 단독 빌드가 WebGPU로 도형과 이미지를 그린 뒤 안전하게 닫힌다. 기존 앱은 WASI SDK 없이 빌드된다. |
| [w5.2](#w52) | Web 프레임을 Skia에 재생하고 GPU 제출과 자원 수명을 연결한다. | 명령·그림·클립·레이어를 재생한다. 거절, 크기 변경, 장치 유실, 종료 때 프레임과 자원이 남지 않는다. |
| [w5.3](#w53) | 조판·폰트·이미지·경로 질의·캡처를 한 뷰에서 제공한다. | 한글 입력과 선택, 이미지 크기 지정, 중첩 그림 캡처가 CanvasKit 없이 동작한다. |
| [w5.4](#w54) | SkSL·WGSL 효과와 플랫폼 뷰를 연결한다. | 흐림, 오버스크롤, 물 효과, 네이티브 입력 상자 위아래의 합성이 맞는다. |
| [w5.5](#w55) | 배포와 네 샘플을 확인하고 같은 조건에서 비교한다. | 실행 환경별 지원 범위, 화면 차이, 프레임 비용, 시작 비용과 용량을 기록한다. |

## 선택과 범위

[현재 프로필 표](Urivf/sdk/src/runtime/render-profiles.ts)의 순서와 기본값을 유지한다. [코어](Urivf/src/hosting/platform.ts#L18)에 이미 `skia-graphite`가 있으므로 이 식별자를 쓴다. 다음 이름과 실행 범위는 이번 제안이다.

| 프로필 | renderer | GPU 구현 | 실행 | 앱이 설치할 패키지 |
| --- | --- | --- | --- | --- |
| `ganesh-webgl2` | `skia-ganesh` | `browser-webgl2` | 기존 direct·worker 유지 | `@urivf/skia-web` |
| `femtovg-webgpu` | `femtovg-wgpu` | `browser-webgpu` | direct | `@urivf/femtovg-web` |
| `femtovg-webgl2` | `femtovg-wgpu` | `browser-webgl2` | direct | `@urivf/femtovg-web` |
| **`graphite-webgpu`** | **`skia-graphite`** | **`browser-webgpu`** | **direct** | **`@urivf/graphite-web`** |

앱의 `package.json`에서 네 프로필을 함께 공급하는 예다.

```json
{
  "urivf": {
    "renderProfiles": ["ganesh-webgl2", "femtovg-webgpu", "femtovg-webgl2", "graphite-webgpu"]
  }
}
```

- 생략하면 지금처럼 Ganesh만 공급한다. 목록이 있으면 첫 항목이 기본이다. `["graphite-webgpu"]`도 허용한다. 여러 개를 선언하면 해당 패키지를 모두 넣고 뷰마다 한 구현을 연다. 명시한 SDK `profile`, 브라우저의 `?profile=graphite-webgpu`, Tauri의 `--profile graphite-webgpu`는 앱이 공급한 범위 안에서 선택한다.
- Graphite에서 `auto`는 `direct`로 푼다. `worker-transfer`·`worker-shared`는 매니페스트를 읽기 전에 거절한다. WebGPU를 쓸 수 없거나 파일·장치·프레임에 오류가 나면 프로필, 실패 단계, 원인과 이 빌드에 있는 다른 선택지를 알린다. 자동 전환은 없다.
- Graphite WebGL2, 별도 네이티브 창 렌더러, Ganesh worker 변경, 기존 프로필 삭제·기본값 변경은 범위 밖이다. [네이티브 앞 그림](packages/skia-foreground/urivf/Cargo.toml)의 `skia-safe = 0.99.0`과 바이너리 공급은 그대로 둔다. WebView 안의 Wasm은 별도 Cargo 그래프에서 빌드한다.

## 도입 근거와 제약

| 확인한 사실 | 설계에 미치는 영향 |
| --- | --- |
| [0.159.0의 기능 구성](https://github.com/rust-skia/rust-skia/blob/0.159.0/skia-safe/Cargo.toml)과 [Graphite 바인딩](https://github.com/rust-skia/rust-skia/blob/0.159.0/skia-safe/src/gpu/graphite/wgpu.rs)에서 `wgpu-31`은 Graphite와 `skia-wgpu`를 연결한다. Skia의 Dawn 백엔드가 부르는 WebGPU 함수를 이 크레이트가 wgpu로 구현한다. | `skia_safe::wgpu`로 만든 Device·Queue·Texture를 그대로 건넨다. 별도 Dawn 배포물이나 직접 작성한 C++ 브리지는 필요 없다. 기존 [femtovg 크레이트](Urivf/engine/femtovg-web/Cargo.toml)와는 버전 계열만 맞춘다. 서로 다른 Wasm 모듈 사이에서 GPU 핸들을 넘기지 않는다. |
| [공식 빌드 설명](https://github.com/rust-skia/rust-skia/blob/0.159.0/README.md#for-webassembly)과 [Wasm 빌드 코드](https://github.com/rust-skia/rust-skia/blob/0.159.0/skia-bindings/build_support/platform/wasm32_unknown_unknown.rs)상 이 타깃은 Skia 소스 빌드가 필요하다. | Rust 출력은 `wasm32-unknown-unknown`이다. WASI SDK 33은 C/C++ 컴파일에 쓴다. 브라우저에서 WASI 호스트와 Emscripten을 요구하지 않는다. 검토한 셸에는 `WASI_SDK_PATH`가 설정돼 있지 않았다. Windows에서의 첫 빌드 성공 여부와 시간은 w5.1에서 확인한다. |
| [공식 브라우저 예제의 제약](https://github.com/rust-skia/rust-skia/blob/0.159.0/wasm-wgpu-example/README.md#notes)에 단일 스레드 환경의 비동기 완료, Wasm 꼬리 호출과 표준 예외 처리가 있다. 예제가 제시한 Wasm 하한은 Chrome 137, Firefox 131, Safari 18.4다. | 버전만으로 허용하지 않는다. 선택된 모듈의 컴파일·초기화, 보안 컨텍스트, WebGPU API, 호환 어댑터와 장치를 각각 확인한다. WebView는 실제 호스트에서 따로 확인한다. 이 요구 조건을 기존 프로필에 적용하지 않는다. |
| [공식 예제](https://github.com/rust-skia/rust-skia/blob/0.159.0/wasm-wgpu-example/README.md#status)는 읽기 가능한 대상 텍스처와 움직이는 그림자의 깜빡임을 지적한다. [RecorderOptions](https://github.com/rust-skia/rust-skia/blob/0.159.0/skia-safe/src/gpu/graphite/recorder.rs)는 이미지 공급자가 없을 때 일반 래스터 이미지가 빠질 수 있다고 명시한다. | 첫 화면부터 반투명 겹침과 실제 이미지의 픽셀을 본다. 이후 움직이는 둥근 사각형의 그림자와 배경 흐림을 연속 프레임으로 확인한다. 초기화 성공만으로 판정하지 않는다. |

<a id="w51"></a>

## w5.1. 공급을 분리하고 SDK에서 첫 프레임 그리기

먼저 [DOM 앱의 준비와 열기](Urivf/sdk/src/frontend/dom/application.ts#L310)에서 새 엔진으로 이어지는 경로를 만든다. [선택](Urivf/sdk/src/backends/browser/render-selection.ts)과 [동적 import](Urivf/sdk/src/backends/browser/render-backends.ts)는 현재 femtovg 이외의 선택을 Ganesh로 보낸다. 프로필 이름만 추가하면 CanvasKit을 찾게 된다.

```text
urivf.renderProfiles → Vite / Tauri WebView → selectWebRender → importWebBackend
  → browser/graphite/backend.ts  prepare / load → @urivf/graphite-web/loader
  → WebRenderBackend → BrowserRenderer → GraphiteDisplay.submit
  → encodeFrame(format: 'web') → Rust → Skia Graphite → wgpu → GPUCanvasContext
```

### 패키지와 빌드 순서

1. `Urivf/engine/graphite-web/`에 `Cargo.toml`, `Cargo.lock`, `rust/lib.rs`, `src/loader.ts`와 패키지 설정을 둔다. [루트 workspace](package.json), [SDK의 선택적 peer](Urivf/sdk/package.json), lockfile을 갱신한다. [기존 방식](Urivf/engine/femtovg-web/public-entries.json)대로 `public-entries.json`에 소스 진입점과 매니페스트를 선언하고 exports는 생성한다.
2. `skia-safe`를 `=0.159.0`으로 고정한다. `default-features = false`에 `wgpu-31`, `textlayout`, `embed-icudtl`, `freetype-woff2`, `jpeg`, `webp-decode`를 첫 제품 구성으로 잡는다. [공식 예제](https://github.com/rust-skia/rust-skia/blob/0.159.0/wasm-wgpu-example/Cargo.toml)의 기본 WebGL 경로와 SVG·Skottie, skia-safe의 기본 PDF 기능은 켜지 않는다. wgpu 31.0.1과 [저장소의 wasm-bindgen 0.2.130](Urivf/sdk/tooling/contracts/src/supply-versions.mjs)을 기준으로 실제 해석된 의존성과 CLI 버전을 잠근다.
3. [build-femtovg.mjs](Urivf/eng/build-femtovg.mjs)를 참고해 `Urivf/eng/build-graphite.mjs`에서 WASI SDK 33의 clang·sysroot, libclang, Python, Ninja, Rust 타깃을 확인하고 `cargo build --locked --release --lib --target wasm32-unknown-unknown`, `wasm-bindgen --target web`을 실행한다. lockfile, 공통 Rust 소스, 빌드 도구·옵션과 Skia 리비전을 캐시 키에 넣는다. Windows 빌드만 막히면 동일 입력의 Linux 빌드가 낸 Wasm을 Windows 앱에서 확인하고 빌드 호스트별 결과를 나눈다.
4. **일반 SDK 빌드에서 Skia 컴파일을 분리한다.** [prepareSample](Urivf/eng/prepare-sample.mjs#L179)은 앱 설정을 읽기 전에 [buildSdk](Urivf/eng/build-sdk.mjs)를 호출하고, [buildPackage](Urivf/eng/build-packages.mjs)는 등록된 엔진을 TypeScript와 함께 빌드한다. SDK가 타입을 읽도록 로더 JS와 선언 파일은 먼저 만든다. 설정 검증 후 Graphite가 포함된 앱만 SDK 잠금 안에서 Wasm을 준비하고, 그 뒤 패키지 입력을 계산해 pack한다. TS와 런타임의 캐시·출력 목록을 구분해 다음 TS 빌드가 Wasm 추가를 변조로 오인하지 않게 한다.
5. 전체 SDK를 배포할 때는 `npm run build:sdk` 다음에 새 패키지의 `npm run build --workspace @urivf/graphite-web`으로 같은 런타임 빌드 함수를 호출한다. [pack:sdk](Urivf/eng/prepare-sample.mjs#L251)는 전체 공급 목록을 검사한다. 빌드 없이 실행하는 `prepare:sample`은 앱이 선언한 패키지만 검사한다. 두 경우 모두 필요한 런타임이 없거나 오래됐으면 다시 빌드할 명령을 안내한다. 앱 개발자가 완성된 패키지를 설치할 때 Skia 소스를 빌드하지 않는다.

### 런타임과 선택

| 변경 지점 | 할 일 |
| --- | --- |
| [provider](Urivf/sdk/src/runtime/providers.ts#L186) · [생성기](Urivf/eng/generate-providers.mjs) | 렌더러별 ABI 키와 허용 패키지, 필수 파일을 명시한다. 새 `nativeAbi`는 `{ host: null, graphite: 1 }`로 시작한다. 프로필 표를 생성 캐시 입력에 포함하고 [web.json](Urivf/sdk/providers/web.json)과 [schema.json](Urivf/sdk/providers/schema.json)을 재생성한다. 플랫폼 검증 상태는 `notVerified`로 시작한다. |
| [공급 계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs) · [샘플](Urivf/eng/prepare-sample.mjs) · [CLI 공급](Urivf/sdk/tooling/cli/src/supply-runner.mjs) | 프로필과 패키지 대응, 아카이브 이름, 선택·제거와 검증을 추가한다. [앱 템플릿](Urivf/sdk/tooling/cli/templates/urivf-app/package.json.template), [create](Urivf/sdk/tooling/cli/src/create-app.mjs), [도움말](Urivf/sdk/tooling/cli/src/main.mjs)에서도 단독·복수 선언을 지원한다. |
| [Vite runner](Urivf/sdk/tooling/vite/src/runner.mjs) · [config](Urivf/sdk/tooling/vite/src/config.mjs#L97) · [client](Urivf/sdk/tooling/vite/src/client.mjs) | 공급 계약의 목록으로 패키지를 해석하고 미선언 백엔드를 모듈 그래프에서 제외한다. 앱 base URL 아래 `runtime/graphite/`를 게시하고 `graphiteRoot`를 전달한다. SDK 옵션·사전 준비·실제 열기에 같은 선택 결과를 쓴다. |
| [release](Urivf/sdk/tooling/vite/src/release.mjs#L139) · [서비스 워커 테스트](Urivf/sdk/tooling/vite/tests/service-worker.test.mjs) | 두 렌더러 중 하나만 제외하던 `optionalRuntime`을 기본 렌더러 이외의 런타임 전체에 적용한다. 릴리스 식별 정보·해시·고지·번들 누락 및 잔존 검사를 추가한다. 기본 런타임을 먼저 저장하고 나머지는 첫 사용 뒤 오프라인에서 연다. |
| [SDK 백엔드 계약](Urivf/sdk/src/backends/browser/render-backend.ts) · [표시 경로](Urivf/sdk/src/backends/browser/renderer.ts) | `browser/graphite/backend.ts`와 `display.ts`를 추가한다. `importWebBackend`에서 세 렌더러의 리터럴 동적 import를 분기한다. 선택한 매니페스트만 읽고 `prepare`와 `load`가 같은 로드 요청을 공유한다. Graphite의 오류를 [실패 단계](Urivf/sdk/src/backends/browser/render-common.ts)와 진단에 연결한다. |

매니페스트는 `@urivf/graphite-web/runtime/manifest.json`에 둔다. 제안한 스키마는 `urivf.graphite/v1`이다. 로더 ABI, 패키지와 엔진 버전, `graphite-web.mjs`·`graphite-web.wasm`의 이름과 SHA-256을 담는다. 빌드와 [브라우저 로더](Urivf/engine/femtovg-web/src/loader.ts) 양쪽에서 검사하고 모듈이 반환한 ABI도 대조한다. 라이선스에는 Rust 의존성과 함께 Skia, ICU, HarfBuzz, FreeType, 코덱, 실제 링크한 WASI 라이브러리의 고지도 포함한다.

**첫 실행.** 아래 w5.2의 제출·종료와 w5.3의 이미지 업로드를 최소 범위로 먼저 연결한다. 실제 SDK에서 배경, 반투명 사각형, 색상표 이미지를 그리고 Chromium에서 픽셀과 `BrowserWebGpu`를 확인한다. 닫은 뒤 다시 열어 본다. Graphite 단독 앱이 CanvasKit·femtovg·WebGL2를 열거나, 기본 앱이 Graphite 도구를 요구하면 공급 단계부터 고친다. 공식 예제만 실행한 결과는 Urivf 지원 근거로 세지 않는다.

<a id="w52"></a>

## w5.2. 프레임 재생과 GPU 수명

### 프레임을 읽고 그리는 경계

[encodeFrame](Urivf/src/ui/frame-wire.ts#L57)의 `format: 'web'`을 쓴다. [Web wire v2](Urivf/src/ui/web-frame-wire-format.ts)는 헤더 104바이트, 레코드 72바이트다. provider의 `wireAbi: 10`, 일반 `frameWireVersion = 11`, Graphite 로더 ABI는 서로 다른 계약이다. 이번에는 기존 포맷과 버전을 유지한다.

- 현재 [Rust 디코더](Urivf/engine/frame-wire/rust/lib.rs)는 표준 라이브러리만 쓴다. 두 엔진이 쓰는 시점에 구조 검증·레코드·명령만 공통 Rust 크레이트로 옮긴다. 양쪽 경로 의존성, lockfile, 빌드 입력과 기존 `wire::tests` 도우미도 함께 정리한다. femtovg의 장면 구성·Parley·아틀라스·패스는 가져오지 않는다.
- [자원 등록](Urivf/sdk/src/backends/browser/render-resources.ts)과 같은 순서로 그림의 의존 자원을 먼저 등록한다. 뷰 소유자, 자원 ID와 세대, 그림 순환, 저장 스택, [프레임 한도](Urivf/src/ui/frame.ts#L150), 화면 배율과 backing 예산을 검사한다. 배경·전경·중첩 그림까지 해석한 뒤에 GPU로 넘긴다.
- [Ganesh 재생 코드](Urivf/engine/skia-web/src/replay.ts)를 동작 기준으로 삼는다. `clear`, 변환, 저장·복원, 사각형·모서리별 둥근 사각형·타원·선·경로·그림자, 교집합·차집합 클립, 채우기·선·그라디언트·블렌드, 그림 재생을 SkCanvas에 대응시킨다. 경로의 채움 규칙, 폭 0으로 지정한 1픽셀 선, 원근 행렬과 반투명 지우기를 별도 비교한다.
- [기존 지원 표](Urivf/sdk/src/backends/browser/femtovg/support.ts)처럼 명령과 효과의 모든 종류를 직접 지원·조건부·거절로 분류한다. 누락을 타입 검사에서 잡는다. 거절할 때는 첫 명령, opcode, 그림 경로, 이유와 총개수를 알리고 화면을 일부만 갱신하지 않는다.

### 한 프레임의 수명

1. **열기.** [공식 구현](https://github.com/rust-skia/rust-skia/blob/0.159.0/wasm-wgpu-example/src/view.rs)처럼 `Backends::BROWSER_WEBGPU`만 요청한다. 실제 어댑터를 확인한 뒤 `graphite::wgpu::context_factory::make_wgpu`로 Context를 만들고 뷰의 Recorder와 Queue를 유지한다. 표면은 크기 변경 때 재설정하며 0 크기에는 텍스처를 얻지 않는다.
2. **기록.** 매 프레임 현재 텍스처를 `graphite::wgpu::surfaces::wrap_texture`로 감싼다. BGRA/RGBA와 Skia ColorType, premul 알파, sRGB 변환을 맞춘다. 배경 읽기와 일부 블렌드에 `RENDER_ATTACHMENT | COPY_SRC | TEXTURE_BINDING`이 필요하다. 직접 읽을 수 없는 표면은 같은 장치의 읽기 가능한 중간 텍스처에 그리고 마지막에 합성한다. 일반 화면에서는 CPU로 픽셀을 읽지 않는다.
3. **제출.** `Recorder::snap → Context::insert_recording → Context::submit(None)`의 결과를 각각 확인한다. 표면 래퍼를 놓고 `queue.present(frame)`을 호출한다. 한 논리 프레임이 여러 GPU 제출로 나뉘어도 [RendererEvents](Urivf/src/hosting/renderer-events.ts)의 기본 한도 2를 지킨다. 제출 전 거절은 호출자가 lease를 보유한다. 첫 제출 이후 실패는 같은 프레임 재시도를 막고, 이미 받은 lease를 한 번만 반환한다.
4. **완료.** 마지막 작업 뒤 같은 큐의 `on_submitted_work_done`을 제출 번호에 연결하고, [DirectDisplay](Urivf/sdk/src/backends/browser/direct-display.ts)의 `pollCompletedFrames`에서 Graphite의 `check_async_work_completion`도 호출한다. 관련 표면이 모두 끝나면 `retired`를 한 번 보낸다. `has_unfinished_gpu_work`는 컨텍스트 전체 상태다. 개별 프레임 완료에는 쓰지 않는다. 제출, GPU 완료, 실제 화면 표시는 구분한다.
5. **종료·복구.** 새 요청을 막고 숨김·종료로 다음 rAF가 없어도 비동기 완료를 처리한다. [업스트림 경고](https://github.com/rust-skia/rust-skia/blob/0.159.0/wasm-wgpu-example/README.md#notes)대로 **미완료 작업이 있는 Context를 drop하면 모듈이 중단될 수 있다.** 동기 대기 없이 남은 작업이 없음을 확인하고 종속 이미지·표면, Recorder, Context, 장치를 해제한다. 장치 유실 시 이전 세대 콜백을 격리하고 보관한 폰트·이미지·그림으로 새 장치에서 다시 그린다. 안전한 종료나 복구가 성립하지 않으면 해당 경로를 미완료로 기록한다.

**완료 기준.** 잘못된 레코드·오래된 자원·세 번째 동시 제출을 거절한다. 연속 resize, 숨긴 직후 닫기, GPU 작업 중 닫기, 유실 후 재열기와 두 뷰 중 하나만 닫기를 확인한다. 중복 알림·미반환 lease·Wasm trap·이전 세대의 화면 덮어쓰기가 없어야 한다.

<a id="w53"></a>

## w5.3. 뷰 서비스와 캡처

[WebRenderBackend](Urivf/sdk/src/backends/browser/render-backend.ts#L197)의 서비스는 표면을 열기 전에도 호출된다. 뷰가 폰트·문단·원본 이미지·그림 기록을 소유하고, GPU에 올린 사본은 장치 세대에 묶는다. `wasmMemory`는 `compatible`이고 빌린 서비스와 미제공 서비스가 모두 비어야 한다.

| 서비스 | 구현과 확인 기준 |
| --- | --- |
| 텍스트·폰트 | 시스템 폰트가 없는 타깃이다. 앱과 대체 폰트 바이트를 FontCollection에 등록한다. [Paragraph](https://github.com/rust-skia/rust-skia/blob/0.159.0/skia-safe/src/modules/paragraph/paragraph.rs) 하나로 조판, 그리기, 기준선, 줄·단어 경계, 자리표시자, 선택 상자와 좌표 질의를 처리한다. UTF-8 바이트와 UTF-16 오프셋을 API별로 구별한다. 한글 조합, 영문, RTL, 이모지, 잘림표, 누락 글리프 보고와 폰트 추가 후 재배치를 비교한다. |
| 이미지 | [기존 이미지 계약](Urivf/sdk/src/backends/browser/engine/resources.ts)을 따라 정지·애니메이션 코덱, 대상 크기 디코드, 캐시, premul sRGB RGBA, 이미지 붓과 nine-patch를 구현한다. Recorder에 `ImageProvider`를 두고 `texture_from_image`로 변환한다. 자원 세대와 mipmap 요구를 구별하고 예산 내에서 재사용한다. 업로드 실패를 빈 그림으로 넘기지 않는다. |
| 그림·캡처 | 동기 `rasterize`는 기록과 의존 자원을 보유하고 `rasterizeAsync`는 그릴 수 있는지 확인해 GPU 텍스처로 만든다. 다시 그릴 때 GPU 안에서 사용한다. `toByteData` 요청 때만 복사 버퍼와 `map_async`로 읽고 행 패딩·색 순서·알파를 맞춘다. [Context의 동기 read_pixels](https://github.com/rust-skia/rust-skia/blob/0.159.0/skia-safe/src/gpu/graphite/context.rs)에 의존하지 않는다. |
| 경로 | 그리기와 `contains`가 같은 경로 변환과 채움 규칙을 쓴다. 비어 있는 경로, 곡선, 구멍과 교차 부분에서 그린 영역과 질의를 대조한다. |
| 위젯 테스트 | [widget-test](packages/widget-test/index.js#L47)는 CanvasKit이 없으면 femtovg를 연다. Graphite 단독 설치에서는 같은 Wasm의 폰트·문단·경로 서비스를 Node에서 표면 없이 열게 한다. 이 결과는 WebGPU 실행 근거와 분리한다. |

**완료 기준.** Ganesh와 같은 폰트·너비에서 줄바꿈, 선택 범위와 커서 위치를 비교하고 농도 차이를 별도로 잰다. [WebP 크기 지정](Urivf/tests/webp-resize.test.mjs), 투명 이미지, 캡처 안의 캡처, 원본 폐기 뒤 재생과 최종 해제를 확인한다. Graphite 단독 앱에서 다른 렌더러의 패키지나 보조 WebGL2 컨텍스트에 의존하지 않는다.

<a id="w54"></a>

## w5.4. 효과와 플랫폼 뷰

### SkSL과 WGSL을 고르는 지점

[현재 인코더](Urivf/src/ui/paint-effects-wire.ts#L34)는 `programs`가 있고 효과에 `gpu`가 있으면 프로그램 ID와 입력만 보낸다. 이때 SkSL 소스는 빠진다. 반대로 `programs`를 생략하면 WGSL만 있는 효과를 보낼 수 없다. [ImageFilter.webGL2Backdrop](Urivf/src/ui/image-filter.ts#L108)은 WebGL2 자산에 대체 SkSL이 없으면 통과용 셰이더도 채워 둔다. 소스가 비어 있는지만 검사하면 효과가 사라질 수 있다.

Graphite에 한해 **효과마다** 다음 순서로 고른다. 인코더에 선택 함수를 받을 수 있게 하고 레코드 수 계산과 기록에 같은 판정을 쓴다. 일반 프레임, 그림, 캡처와 분할 화면 전체에 적용한다. 기존 두 인코딩과 다른 프로필의 기본 동작을 보존한다.

| 입력 | 실행 경로 | 확인할 장면 |
| --- | --- | --- |
| `gpuInput`이 있는 배경 효과 | WGSL 프로그램 참조를 우선한다. 실제 WGSL이 없는 WebGL2 전용 자산은 명시적으로 거절한다. 통과용 SkSL로 성공 처리하지 않는다. | [Testbed 3의 WGSL backdrop](sample/urivf-testbed-app-3/src/scene-effects.ts) |
| SkSL이 있는 일반 `RuntimeShader`·`ImageFilter.shader` | WGSL 짝이 있어도 SkSL을 인라인으로 보낸다. Skia RuntimeEffect로 컴파일하고 float 유니폼 개수·순서, 필터 입력과 로컬 좌표를 검사한다. | [Shallow Water](sample/urivf-shallow-water-app/src/beach-paint.ts)의 회전과 Testbed 3의 tint |
| WGSL만 있는 붓·필터 | 기존 프로그램 참조를 쓴다. 표면에 프로그램을 등록하고 바인딩 배치에 맞춰 std140 입력을 WGSL 오프셋으로 옮긴다. | 회전한 붓, 입력 이미지가 있는 레이어, 동일 그림 안의 SkSL·WGSL 혼용 |
| 내장 효과 | 일반 저장 레이어·색·행렬·마스크 필터는 Skia API로 대응한다. 영역이 정해진 흐림과 품질별 Variable Blur는 [기존 장면 처리](Urivf/engine/skia-web/src/scene-effects.ts)와 [내장 프로그램](Urivf/src/ui/builtin-effects.ts)의 영역·배율·샘플 규칙을 맞춘다. | 오버스크롤의 행렬 필터, Cupertino 2 위아래 바, Backdrop Opacity |

WGSL로 넘어갈 때는 필요한 영역과 여백을 계산해 읽을 수 있는 텍스처에 앞 장면을 기록하고 제출한다. 같은 Queue에서 별도 출력 텍스처에 WGSL을 실행한 뒤 `graphite::wgpu::images::wrap_texture`로 감싸 다음 장면에 합성한다. 같은 패스에서 입력과 출력을 겹치지 않는다. 레이어 필터는 자식 결과를, 배경 필터는 그 시점까지 그린 배경을 읽는다. 중첩된 저장 레이어, 차집합 클립, 투명도와 파괴적 블렌드에서 읽는 대상과 복원 순서를 대조한다. 비동기로 보고되는 WebGPU 오류도 프로그램과 프레임에 연결한다.

### 브라우저와 네이티브 뷰

- **DOM 뷰.** 배경과 각 전경 캔버스를 함께 준비한다. 준비 중 한 부분이 실패하면 전부 버린다. 일부가 이미 제출된 뒤의 실패는 `takeCompositionFailure` 등 기존 계약으로 알리고 완료를 기다린다. 뷰 제거와 캔버스 재사용 때 세대를 확인한다.
- **Tauri.** [feature-packages.mjs](Urivf/sdk/tooling/contracts/src/feature-packages.mjs#L29)의 `nativeForegroundRefusal`과 `featureNames`는 Ganesh 유무로 OS 컨트롤 지원을 판정한다. 그대로 두면 Graphite 단독 앱도 femtovg 전용이라는 이유로 거절된다. 두 함수에서 같은 조건을 사용해 네이티브 뷰가 있고 Ganesh 또는 Graphite를 공급하면 기존 `@urivf/skia-foreground`를 연결한다. femtovg 단독의 현행 제한은 유지한다. Web 전용 빌드에는 네이티브 패키지를 넣지 않는다.
- **동기 픽셀이 필요한 경우.** [네이티브 합성](Urivf/sdk/src/backends/browser/native-platform-views.ts#L275)의 `rasterPlatformView`는 즉시 RGBA를 요구한다. 이 범위만 [기존 WebGPU의 draw_now](Urivf/engine/femtovg-web/rust/web.rs#L1379)처럼 별도 OffscreenCanvas에 그려 같은 작업 안에서 2D 캔버스로 읽고 premul로 변환한다. 지원하지 않는 환경은 그 한계를 알린다. 일반 캡처에는 이 경로를 쓰지 않는다.
- **Android.** [work4의 도형·가림 영역 처리](work4.md#결과)를 유지한다. Testbed 3에서 흐림을 켜고 끈 채 입력 상자가 앱 바와 목록 경계를 지날 때를 본다. 이 장면에서 픽셀 읽기와 대용량 Tauri 전송이 다시 생기면 회귀다. [work3](work3.md)의 삼각형 누락과 배경 흐림 소실도 확인한다. 기존 기기의 우회 코드를 Graphite에 미리 적용하지 않는다.

**완료 기준.** 네 샘플의 대상 장면에서 빠진 명령과 무시한 오류가 없어야 한다. 효과 하나가 실패해도 이전 화면과 자원 소유권을 보전한다. WebGL2 전용 프로그램과 잘못된 유니폼은 원인이 드러나는 오류로 확인한다.

<a id="w55"></a>

## w5.5. 배포와 실제 앱 비교

[Cupertino 2](sample/urivf-cupertino-app-2/package.json) · [Testbed 3](sample/urivf-testbed-app-3/package.json) · [Backdrop Opacity](sample/urivf-backdrop-opacity-app/package.json) · [Shallow Water](sample/urivf-shallow-water-app/package.json)는 현재 세 프로필을 선언한다. 비교할 때만 맨 뒤에 Graphite를 더한다. 검증 후 원래 설정과 그에 맞는 공급 상태로 되돌려 평소 샘플 빌드에 WASI SDK를 요구하지 않는다.

| 구분 | 합격 기준과 기록 |
| --- | --- |
| 공급·선택 | [프로필](Urivf/tests/render-profiles.test.mjs), [공급](Urivf/tests/render-supply.test.mjs), [import 경계](Urivf/tests/render-import-boundary.test.mjs)를 확장한다. 생략, 기존 단독, Graphite 단독, 네 개 동시 선언, Graphite가 첫 항목인 경우를 확인한다. 미공급·중복·잘못된 ABI·해시·파일 누락·worker 지정·WebGPU 부재는 해당 단계에서 실패해야 한다. |
| 설치·배포 | 깨끗한 앱에서 create → supply → dev·release → 실행을 확인한다. 기본 프로필을 바꿔 PWA 재방문·오프라인 실행, 하위 URL과 Tauri 로컬 자산 경로를 본다. 다른 렌더러를 목록에서 빼고 다시 빌드하면 해당 패키지와 배포 파일이 남지 않아야 한다. |
| 화면 | [픽셀 비교](Urivf/tests/femtovg-ganesh.browser.mjs)의 동일 입력을 DPR 1·2로 그린다. 그룹별 기존 허용치를 첫 기준으로 삼아 평균 채널 차이와 한 채널이라도 32를 초과한 픽셀 수를 기록한다. 누락, 잘못된 클립·순서, 글자 위치 변화, 움직이는 그림자의 깜빡임은 평균과 별도로 판정한다. |
| 플랫폼 | Windows Chromium과 Tauri WebView2에서 실제 SDK·샘플로 먼저 확인하고 Galaxy S25의 Android WebView에서 다시 본다. [WebView 109 에뮬레이터](work4.md#결과)는 지원 불가 오류와 기존 경로 회귀만 확인한다. 환경마다 브라우저·WebView 버전, GPU, 실행 플래그와 실제 백엔드를 남긴다. 강제 활성화나 소프트웨어 어댑터 결과는 기본 설정의 하드웨어 실행과 나눈다. Apple·Linux 등 실행하지 못한 환경은 미검증으로 남긴다. |
| 속도 | [기존 측정기](Urivf/tests/femtovg-apps.browser.mjs)의 고정 프로필 목록과 WebGPU 계측 대상을 확장한다. [work2](work2.md)와 같은 홈 스크롤, Variable Blur, Testbed 3 홈을 같은 장치·해상도·배율·입력으로 프로필별 3회 번갈아 재고 중앙값을 쓴다. 4초간 그린 장수와 rAF 대비 비율, 그린 프레임당 메인 스레드 시간, 큐 완료 지연을 분리한다. GPU 패스·업로드 계측은 별도 실행한다. |
| 시작·자원 | 최초 전송량과 gzip 크기, Wasm 초기화·첫 유효 프레임 시간, 첫 빌드와 캐시 재빌드 시간, Wasm 메모리와 추적 가능한 GPU 자원량을 적는다. 닫고 다시 열 때 증가가 계속되는지 확인한다. 전체 GPU 메모리로 추정하지 않는다. |

### 구현 후 실행 예

w5.1~w5.4를 구현하고 샘플 설정과 측정기에 프로필을 추가한 뒤 저장소 루트의 PowerShell에서 쓴다. 아래 명령은 이번 검토에서 실행하지 않았다.

```powershell
npm run build:sdk
npm run build "--" --app sample/urivf-cupertino-app-2 --target web --mode release
npm run build "--" --app sample/urivf-testbed-app-3 --target web --mode release
npm run build "--" --app sample/urivf-backdrop-opacity-app --target web --mode release
npm run build "--" --app sample/urivf-shallow-water-app --target web --mode release
node Urivf/tests/femtovg-apps.browser.mjs frames home
node Urivf/tests/femtovg-apps.browser.mjs frames blur
node Urivf/tests/femtovg-apps.browser.mjs frames testbed
```

[저장소 지침](.github/copilot-instructions.md)에 따라 테스트 제한 시간은 20분으로 두고 일반 반복은 30회 안에서 마친다. 검증용 임시 파일·프로필·staging은 성공·실패·중단 시 정리하고 현재 dist만 남긴다. 결과는 이 문서의 각 단계에 기록한다.

**최종 판정.** 단독 설치와 실제 WebGPU 출력, 안전한 종료, 네 샘플의 기능, 기존 세 프로필의 회귀 여부를 각각 판정한다. 확인하지 못한 플랫폼과 알려진 차이는 [엔진 문서](Urivf/engine/README.md)와 [사용 안내](README.ko.md)에 함께 적는다. 성능 비교는 채택 판단을 위한 자료로 남기고 이 작업에서 기본 프로필을 바꾸지 않는다.

<a id="진행-상태"></a>

## 진행 상태

- [x] w5.1 패키지, 빌드, 선택과 첫 프레임 ([결과](#w51-결과))
- [x] w5.2 프레임 재생, 제출과 종료 ([결과](#w52-결과))
- [x] w5.3 텍스트·이미지·캡처·경로 서비스 ([결과](#w53-결과))
- [x] w5.4 SkSL·WGSL 효과와 플랫폼 뷰 ([결과](#w54-결과))
- [x] w5.5 설치·배포, Windows Chromium과 WebView2, WebView 109 에뮬레이터, 비교 측정 ([결과](#w55-결과))
- [x] w5.5 Galaxy S25에서 Graphite 확인 ([결과](#galaxy-결과))

<a id="결과"></a>

## 결과

`graphite-webgpu`가 네 번째 프로필로 동작한다. 기본 프로필은 그대로 `ganesh-webgl2`다.

| 판정 | 결과 | 근거 |
| --- | --- | --- |
| 단독 설치와 실제 WebGPU 출력 | **합격** | `create --render-profiles graphite-webgpu`로 만든 앱이 `@urivf/graphite-web`만 설치한다. 열린 GPU는 `Skia Graphite on wgpu BrowserWebGpu Bgra8Unorm`이고 다른 렌더러의 파일 요청과 WebGL2 컨텍스트는 없다. |
| 안전한 종료 | **합격** | GPU 작업 중 닫기, 숨긴 직후 닫기, 두 뷰 중 하나만 닫기, 장치 유실 뒤 복구를 통과했다. 12번 열고 닫은 뒤 남은 GPU 텍스처와 버퍼는 0바이트다. |
| 네 샘플의 기능 | **합격** | Windows에서 네 샘플, Galaxy S25에서 Testbed 3을 Ganesh와 비교했다. 빠진 내용, 잘못된 순서나 클립이 없다. |
| 기존 세 프로필의 회귀 | **없음** | 네 프로필을 넣은 빌드와 원래 세 프로필로 되돌린 빌드에서 검사했다. |

**채택 판단에 쓸 비교.** 글자는 Ganesh와 사실상 같아서 femtovg에서 보이는 농도 차이가 없고, SkSL 효과를 그대로 쓴다. 도형 가장자리는 femtovg와 비슷한 만큼 Ganesh와 다르다. 속도에서는 일관된 이점을 찾지 못했다. 메인 스레드 시간은 Windows의 세 장면에서 모두 Ganesh보다 길고(2~22%), Galaxy S25에서는 한 장면에서 약 11% 짧고 두 장면에서 비슷하거나 길다. femtovg-webgpu와는 장면마다 우열이 다르다. 모듈은 gzip으로 3.6 MB이고, 브라우저 요건이 가장 높다.

<a id="w51-결과"></a>

### w5.1. 패키지와 첫 프레임

- **패키지.** [`Urivf/engine/graphite-web`](Urivf/engine/graphite-web/README.ko.md)에 rust-skia 0.159.0(Skia m159), wgpu 31.0.1을 고정했다. 계획한 기능 구성과 매니페스트 `urivf.graphite/v1`, `nativeAbi` `{ host: null, graphite: 1 }`을 그대로 썼다. 라이선스 고지에는 Skia, ICU, HarfBuzz, FreeType, libwebp, wasi-libc, libc++가 들어간다.
- **빌드.** [`build-graphite.mjs`](Urivf/eng/build-graphite.mjs)가 Windows에서 Skia를 직접 컴파일한다. 첫 빌드 약 5분 54초, 캐시가 있으면 5~9초다. `npm run build:sdk`는 로더만 만들고 Skia를 빌드하지 않는다. Graphite를 선언하지 않은 샘플의 빌드에는 `graphite-wasm` 단계가 없다.
- **공용 코드.** femtovg와 Graphite의 로더는 [`engine-module.ts`](Urivf/src/hosting/engine-module.ts)를, SDK 백엔드는 [`backends/browser/engine`](Urivf/sdk/src/backends/browser/engine/backend.ts)을 함께 쓴다. 두 렌더러는 각자의 `support.ts`와 엔진 정의만 가진다.
- **브라우저 요건.** WASI SDK로 빌드한 Skia는 WebAssembly tail call과 `exnref` 예외 처리를 쓴다. Chrome·Edge 137, Firefox 131, Safari 18.4부터다. WebView 109에서는 9.4 MB 모듈을 세 번 받은 뒤 `Invalid opcode 0x13`으로 실패했다. 이제 로더가 [받기 전에 검사하고](Urivf/engine/graphite-web/src/loader.ts) 필요한 기능의 이름을 알린다. 고친 문구는 단위 테스트로 확인했고, WebView 109에서는 검사가 `false`를 내는 것까지 봤다.

<a id="w52-결과"></a>

### w5.2. 프레임과 GPU 수명

- 디코더를 [`frame-wire`](Urivf/engine/frame-wire/rust/lib.rs) 크레이트로 옮겨 두 엔진이 같이 쓴다. 포맷과 버전은 바꾸지 않았다.
- **거절은 `stage`에서 끝낸다.** 브라우저는 작업이 끝날 때 텍스처에 있는 것을 화면에 보인다. 그래서 명령 해석, Skia 객체 생성, 이미지 업로드, WGSL 파이프라인 준비를 텍스처를 받기 전에 마친다. 거절된 프레임은 이전 화면을 유지한다.
- **닫은 표면은 큐가 끝날 때까지 Context를 보관한다.** [`gpu.rs`](Urivf/engine/graphite-web/rust/gpu.rs#L405)의 목록이 `on_submitted_work_done` 뒤에 해제한다.
- [`femtovg-surfaces --renderer graphite`](Urivf/tests/femtovg-surfaces.browser.mjs)가 크기 변경, GPU 프로세스 강제 종료 뒤 복구, 프레임과 캡처 읽기가 끝나기 전에 닫기를 확인한다.
- [`render-backends`](Urivf/tests/render-backends.browser.mjs)가 12번 열고 닫은 뒤 남는 GPU 자원, 프레임을 낸 직후 숨겨져 다음 rAF가 오지 않는 상태에서 닫기, 두 뷰 중 하나만 닫은 뒤 나머지가 계속 그리는지를 확인한다.
- [`engine-display.test.mjs`](Urivf/tests/engine-display.test.mjs)가 lease를 한 번만 돌려주는지, 유실이 되풀이되면 그만 여는지, 다시 여는 도중에 닫아도 되는지, 분할 화면을 전부 그리거나 전부 버리는지 본다.

<a id="w53-결과"></a>

### w5.3. 텍스트, 이미지, 캡처

- 조판, 기준선, 줄·단어 경계, 선택 상자와 좌표 질의를 모듈의 SkParagraph가 답한다. [`graphite-text.test.mjs`](Urivf/tests/graphite-text.test.mjs)가 CanvasKit과 비교한다. 다른 곳은 `fi` 합자 안의 커서와 말줄임표 옆 위치뿐이다.
- 이미지 디코드, 크기 지정, 애니메이션, 캡처 안의 캡처와 `toByteData`는 femtovg와 같은 [공용 서비스](Urivf/sdk/src/backends/browser/engine/resources.ts)를 쓴다.
- `@urivf/widget-test`는 Graphite만 설치된 앱에서 같은 모듈로 조판한다. 화면은 열지 않는다.
- **찾은 회귀 하나를 고쳤다.** 너비 제한이 없는 텍스트를 무한대로 보내면서 femtovg가 Testbed 3을 거절했다. 제한 없음을 `NaN`으로 보내고 [검사](Urivf/tests/engine-text.test.mjs)를 넣었다.

<a id="w54-결과"></a>

### w5.4. 효과와 플랫폼 뷰

- 인코더가 [효과마다](Urivf/src/ui/paint-effects-wire.ts) SkSL과 WGSL을 고른다. SkSL이 있으면 소스를 보내고, WGSL만 있으면 프로그램을 참조한다. WebGL2 프로그램만 있는 효과는 오류다. 통과용 셰이더로 넘어가지 않는다.
- 경계가 있는 흐림과 Variable Blur는 Ganesh의 영역, 배율과 단계를 따른다.
- **거절하는 것.** 레이어를 만들지 않는 명령(`drawImageRect` 등)의 장면 필터, 레이어와 글자 paint의 WGSL 전용 셰이더, 캡처를 paint로 쓰는 문단이다. [명령별 지원](Urivf/sdk/src/backends/browser/graphite/support.ts)
- 네이티브 뷰가 있는 Tauri 앱은 Graphite만 있어도 `@urivf/skia-foreground`를 연결한다. femtovg만 있는 앱의 제한은 그대로다.

<a id="w55-결과"></a>

### w5.5. 비교

**환경.** 확인하지 못한 곳은 통과로 세지 않는다.

| 환경 | 렌더러와 GPU | 결과 |
| --- | --- | --- |
| Windows 11, Playwright Chromium 156 | AMD Radeon 780M, `--enable-gpu --ignore-gpu-blocklist --enable-unsafe-webgpu` | 네 프로필 통과 |
| Windows 11, Tauri WebView2 159.0.4402.78 | AMD rdna-3 하드웨어 어댑터. GPU 플래그 없이 DevTools 포트만 열었다. | Graphite만 넣은 Testbed 3 통과. Win32 입력 상자와 버튼 위의 전경, 흐림, 모달을 창째로 캡처해 Ganesh와 비교했다. 네 장면의 채널 차이가 최대 6이다. |
| Android 13 x64 에뮬레이터, WebView 109.0.5414.123 | WebGPU 없음 | Graphite와 femtovg-webgpu는 이유를 알리고 멈춘다. Ganesh와 femtovg-webgl2는 열린다. |
| Galaxy S25(Android 17), WebView 159.0.8154.107 | Qualcomm Adreno 8xx 하드웨어 어댑터. 네 프로필을 담은 DevTools 허용 Release이고 GPU 플래그는 없다. | Testbed 3 통과. [자세한 결과](#galaxy-결과) |
| Apple, Linux, Firefox, Safari | | 미확인 |

**설치와 배포.** 새 앱에서 create, supply, dev, release, 실행을 확인했다. 하위 URL `/demo/`와 오프라인 재방문이 되고, 두 프로필을 넣은 앱의 서비스 워커는 기본 렌더러만 먼저 저장한다. 프로필을 Ganesh로 바꿔 다시 빌드하면 Graphite 패키지와 파일이 남지 않는다. Tauri는 `https://tauri.localhost`의 로컬 자산으로 열었다.

**화면, 같은 입력.** [`femtovg-ganesh --renderer graphite`](Urivf/tests/femtovg-ganesh.browser.mjs)의 그룹별 최악 프레임이다. "32 초과"는 한 채널이라도 32를 넘게 다른 픽셀 수, 평균은 채널 차이의 평균이다.

| 그룹 | DPR 1, 32 초과 | DPR 1, 평균 | DPR 2, 32 초과 | DPR 2, 평균 |
| --- | ---: | ---: | ---: | ---: |
| 도형 | 273 | 2.03 | 384 | 0.59 |
| 그라디언트 | 0 | 0.01 | 0 | 0.00 |
| 이미지 | 0 | 0.19 | 0 | 0.18 |
| 블렌드 | 0 | 0.14 | 0 | 0.14 |
| 사각형 클립 | 42 | 0.21 | 88 | 0.11 |
| 경로 클립 | 104 | 0.45 | 220 | 0.24 |
| 레이어 | 2 | 0.21 | 12 | 0.11 |
| 행렬 레이어 | 0 | 0.03 | 0 | 0.03 |
| 흐림 | 0 | 0.78 | 0 | 0.36 |
| 그림자 | 0 | 0.19 | 0 | 0.15 |
| 텍스트 | 37 | 0.24 | 44 | 0.05 |
| 색 입힌 글자, 회전한 글자, 이모지, 색 레이어 | 0 | 0.00 | 0 | 0.00 |
| 텍스트 레이어 | 0 | 0.01 | 0 | 0.01 |
| 원근 | 78 | 1.23 | 23 | 0.34 |
| 반투명 창 | 0 | 0.12 | 0 | 0.12 |

- **허용치를 셋 올렸다.** 도형은 400픽셀에 평균 2.1, 흐림은 4픽셀에 0.9, 원근은 100픽셀에 1.4다. 차이는 기울어진 선과 곡선의 가장자리에 모여 있다. Graphite는 안티에일리어싱을 꺼도 이런 가장자리를 부드럽게 그린다. 누락, 클립이나 순서 오류, 글자 이동은 없다.
- **femtovg와 비교.** 같은 장면을 femtovg로 그리면 글자가 더 다르다. 색 입힌 글자는 1627픽셀에 평균 5.53, 텍스트는 427픽셀에 1.01, 이모지는 94픽셀에 0.43이다. 도형은 282픽셀에 2.27로 Graphite와 비슷하다. DPR 1과 2 가운데 나쁜 값이다.
- 기존 허용치는 DPR 1.25와 2에 맞춘 것이다. DPR 1에서는 femtovg도 도형, 흐림, 글자 그룹의 허용치를 넘는다. 원래 배율에서는 통과한다.

**화면, 네 샘플.** Ganesh와 비교해 32를 넘게 다른 픽셀의 비율이다. DPR 1, 1.25, 2 가운데 가장 나쁜 값을 적었다.

| 장면 | 차이 |
| --- | --- |
| Cupertino 2 | 홈 0.0059%, 카드 0.0034%, 대화상자 0.0018%, 위아래 바와 흐림 방식은 0 |
| Testbed 3 | 스크롤 0.0195%, 나머지 0.005% 이하 |
| Backdrop Opacity | 최대 채널 차이 3 이하 |
| Shallow Water, DPR 2 | 6픽셀(0.0008%) |
| 돋보기 / 오버스크롤 | 7픽셀 / 1픽셀 이하 |

**속도.** 1280×800, DPR 2, 약 137 Hz에서 4초씩 프로필을 번갈아 3회 재고 중앙값을 썼다. 셀은 그린 프레임당 메인 스레드 시간(ms)이고, 괄호는 그린 장수다. rAF는 약 545회다.

| 장면 | Ganesh | femtovg WebGPU | femtovg WebGL2 | Graphite |
| --- | ---: | ---: | ---: | ---: |
| Cupertino 2 홈 스크롤 | 2.88 (549) | 4.30 (534) | 4.05 (540) | 3.51 (540) |
| Variable Blur | 7.09 (약 131) | 7.38 (약 131) | 8.07 (약 131) | 8.25 (약 131) |
| Testbed 3 홈 | 6.42 (272) | 5.48 (273) | 5.90 (273) | 6.57 (266) |

두 WebGPU 프로필의 큐 완료 지연과 GPU 계측이다. 속도와 따로 실행했다.

| 장면 | 패스, femtovg → Graphite | 제출, femtovg → Graphite | 완료 중앙값 / p95 ms, femtovg → Graphite |
| --- | ---: | ---: | ---: |
| 홈 스크롤 | 8 → 16 | 2 → 1 | 8.1 / 9.5 → 7.8 / 8.9 |
| Variable Blur | 15 → 24 | | 10.6 / 12.3 → 4.8 / 7.7 |
| Testbed 3 홈 | 1 → 2 | | 6.7 / 10.3 → 7.5 / 13.1 |

**시작과 자원.** Testbed 3, 로컬 서버(압축 없음)에서 쟀다.

| | Ganesh | femtovg WebGPU | femtovg WebGL2 | Graphite |
| --- | ---: | ---: | ---: | ---: |
| 첫 GPU 프레임, ms | 76~87 | 198~209 | 124~129 | 209~215 |
| 전체 전송량, MB | 18.73 | 19.75 | 19.75 | 20.83 |
| 렌더러 Wasm 메모리, MB | 134.2 | 8.2 | 10.7~11.0 | 10.6~10.9 |

- `graphite-web.wasm`은 9.41 MB, gzip으로 3.60 MB다. JS 바인딩은 137 KB, gzip으로 22 KB다. CanvasKit의 Wasm은 7.32 MB, gzip으로 2.96 MB다.
- 샘플 웹 빌드는 Graphite를 처음 넣을 때 64초, 다시 할 때 약 12초다. Skia 컴파일은 들어 있지 않다.
- 닫고 열기를 12번 반복했다. 열린 뷰가 쓰는 GPU 텍스처와 버퍼는 Graphite 0.49 MB, femtovg-webgpu 2.14 MB이고 닫으면 0이 된다. Wasm 메모리는 Graphite 35.0 MB, femtovg 23.7 MB에서 더 늘지 않는다. 브라우저 전체의 GPU 메모리는 아니다.

<a id="galaxy-결과"></a>

**Galaxy S25, Testbed 3.** `graphite-webgpu`와 `ganesh-webgl2`를 같은 조작으로 돌려 화면을 비교했다. 표면은 `Rgba8Unorm`이다. 앱 오류, GPU 검증 오류, 장치 유실, 픽셀 읽기, GPU 역읽기(`mapAsync`)는 0회다.

| 본 것 | 결과 |
| --- | --- |
| 화면마다 비교 | Urivf가 그리는 탭에서 스크롤 위치가 같은 화면은 최대 채널 차이가 19 이하다. 예외는 진행 표시의 원호에서 다른 150픽셀(최대 111)이다. WebView 탭은 문서 안의 애니메이션이 같은 순간끼리 최대 5다. Texture 탭은 HTML 패널이라 Urivf 캔버스를 쓰지 않는다. |
| 삼각형 누락([w3.2](work3.md#w32-결과)) | 없다. Platform views를 열 위치에서 흐림을 켜고 끈 채 봤다. |
| 늘어나는 오버스크롤([w3.1](work3.md#w31-결과)) | Components, Color, 탭 막대에서 멈추지 않는다. 늘어난 정도가 같은 순간끼리는 32를 넘게 다른 픽셀이 0이다. |
| 입력 상자가 앱 바에 걸린 장면 | 최대 차이는 흐림을 켜면 6, 끄면 2다. |
| 그때의 전송 | 모두 메시지 포트로 간다. 흐림을 켜면 89번에 최대 791자, 끄면 92번에 최대 614자다. Ganesh와 같은 크기다. 픽셀 없는 290자 안팎의 Tauri 명령이 많아야 하나 섞인다. |
| 움직이는 동안 상자의 어긋남 | [work4의 방법](work4.md)으로 쟀다. 10픽셀을 넘긴 프레임이 흐림을 켜면 486개 중 1개(11픽셀), 끄면 484개 중 0개다. Ganesh는 473개 중 2개(최대 21픽셀), 430개 중 10개(최대 16픽셀)다. |
| 모달, 밝은 테마 | 최대 차이 17 이하다. |
| 글자 입력, 백그라운드에서 복귀 | 네이티브 상자와 Urivf 입력 상자에 입력된다. 홈으로 나갔다 돌아와도 이어서 그린다. |

같은 스크롤을 두 번씩 돌린 프레임당 메인 스레드 시간(ms)이다. rAF 간격의 중앙값은 모두 8.3 ms(120 Hz)다. 두 번의 차이가 큰 칸이 있어 작은 차이는 의미가 없다.

| 장면 | Ganesh | Graphite |
| --- | ---: | ---: |
| Components | 5.34, 5.19 | 4.67, 4.73 |
| Document | 4.13, 3.81 | 4.23, 5.36 |
| Platform views | 3.13, 2.39 | 2.91, 2.88 |

**검사.** 모두 통과했다.

- `npm test`(Node 테스트 445개와 바인딩 검사), 린트, 형식 검사. Rust 단위 테스트는 `frame-wire` 4개, `femtovg-web` 150개, `graphite-web` 16개다.
- 네 프로필: `render-backends`, `app-errors`(앱을 멈추면 안 되는 오류와 크기). 두 렌더러: `femtovg-surfaces`, `femtovg-ganesh`.
- 앱 비교 `testbed`, `effects`, `panels`, `magnifier`, `cupertino`, `overscroll`, `paths`. Graphite를 넣은 빌드에서 네 프로필로, 되돌린 빌드에서 원래 세 프로필로 돌렸다.
- WebView 109의 Ganesh에서 Testbed 3의 입력 상자가 앱 바를 오가게 했다. 흐림을 켠 152프레임과 끈 197프레임이 모두 포트로 갔고(최대 810자), 픽셀 읽기는 0회다. [work4의 결과](work4.md#w43-결과)와 같다.

**샘플은 원래 세 프로필로 되돌렸다.** 네 샘플의 `package.json`은 바뀌지 않았다. `package-lock.json`에는 새로 묶은 SDK 패키지의 해시와 선택적 peer 항목만 다르다.

### 남은 것

- Galaxy S25에서는 Testbed 3만 열었다. 나머지 세 샘플은 이 기기에서 Graphite로 열지 않았고, GPU 시간과 발열도 재지 않았다.
- Galaxy에서 본 다른 문제 둘(Platform views 입력 상자의 잘린 이름표, 밝은 테마에서 어두운 채로 남는 상태 표시줄)은 Ganesh에서도 같은 별개의 문제였고, 이후 앱이 화면 전체를 차지하도록 바꾸면서 고쳤다. Android 13과 17 에뮬레이터에서 Ganesh로 확인했고 Galaxy에서는 아직 확인하지 않았다.
- Android의 Platform views에서 화면이 이동하거나 키보드가 열린 뒤 반투명 상자의 색조만 가끔 사라진다(흐림은 남는다). 위 수정 전 빌드에서도 같으며 원인은 찾지 않았다.
- Apple과 Linux, Firefox와 Safari에서는 실행하지 않았다.
- WebView2에서는 Testbed 3만 열었다. 나머지 세 샘플은 Chromium에서 확인했다.
- 메인 스레드 시간의 차이가 어디서 오는지는 함수별로 나눠 보지 않았다.
