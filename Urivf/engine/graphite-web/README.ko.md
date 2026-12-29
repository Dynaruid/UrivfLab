# Urivf 웹 Skia Graphite 렌더러

[English](README.md) | **한국어**

`@urivf/graphite-web`은 Urivf Web 프레임을 [Skia Graphite](https://skia.org/)로 브라우저 canvas에 그립니다. GPU API는 WebGPU 하나만 씁니다. [SDK](../../sdk/README.ko.md)는 렌더 프로필 `graphite-webgpu`로 이 렌더러를 선택합니다. SkParagraph 문단 조판, 이미지 디코딩, 캡처와 경로 질의를 모듈이 직접 합니다. Graphite 뷰는 CanvasKit과 femtovg를 불러오지 않고 WebGL2 context도 열지 않습니다.

선택해서 쓰는 렌더러이고 기본 프로필은 `ganesh-webgl2`입니다. Ganesh 렌더러([`replay.ts`](../skia-web/src/replay.ts))가 동작 기준이며 프레임 종류마다 픽셀로 비교했습니다. 다르게 그리는 것은 [Ganesh와 다른 점](#ganesh와-다른-점)에, 거절하는 것은 [`graphite/support.ts`](../../sdk/src/backends/browser/graphite/support.ts)에 있습니다.

## 브라우저

모듈에는 WebGPU, WebAssembly tail call, `exnref` 방식 WebAssembly 예외 처리가 필요합니다. Chrome과 Edge는 137, WebGPU를 쓸 수 있는 Firefox는 131, Safari는 18.4부터입니다. 더 오래된 브라우저는 모듈을 내려받기 전에 `module`로, WebGPU가 없는 브라우저는 `webgpu-unavailable`로 실패합니다. SDK는 다른 프로필로 바꿔 열지 않습니다. 그런 브라우저에서도 열어야 하는 앱은 `ganesh-webgl2`를 함께 선언하고 프로필을 직접 고릅니다.

## 구성

- [`rust/`](rust/lib.rs)는 crate입니다. `wgpu-31` 기능을 켠 rust-skia 0.159.0(Skia m159), `webgpu` 백엔드만 켠 wgpu 31.0.1, ICU 데이터를 포함한 SkParagraph를 씁니다. Skia는 wgpu가 연 device에서 canvas의 텍스처에 바로 그리고, 둘 사이에 픽셀을 복사하지 않습니다. `curve`, `effect`, `program`, `spec`은 SDK가 쓴 값만 읽고 Skia를 모르므로 `cargo test`가 Skia를 빌드하지 않고 호스트에서 검사합니다.
- [`../frame-wire/`](../frame-wire/rust/lib.rs)는 Web wire v2를 읽습니다. 이 crate와 [`@urivf/femtovg-web`](../femtovg-web/README.ko.md)이 같은 코드를 컴파일합니다.
- [`src/loader.ts`](src/loader.ts)는 `@urivf/graphite-web/loader`로 내보내는 로더입니다. 런타임을 내려받아 파일마다 매니페스트와 대조하고, 페이지당 모듈을 한 번 시작한 뒤 표면과 뷰 자원 저장소를 엽니다. 함수가 femtovg 로더와 같아서 [SDK 클래스 한 벌](../../sdk/src/backends/browser/engine/backend.ts)이 둘 다 다룹니다.

## 런타임

빌드가 아래 파일을 `runtime/`에 씁니다. `urivf.renderProfiles`에 `graphite-webgpu`를 넣은 앱만 이 파일을 `runtime/graphite/`에서 제공합니다. 다른 앱에는 들어가지 않습니다.

| 파일 | 내용 |
| --- | --- |
| `manifest.json` | 스키마 `urivf.graphite/v1`, 로더 ABI, 패키지 버전, 고정한 엔진 버전(`skia`, `skiaSafe`, `wgpu`, `wasmBindgen`), 아래 두 파일의 SHA-256 |
| `graphite-web.mjs` | wasm-bindgen JavaScript 바인딩 |
| `graphite-web.wasm` | 모듈. 9.4 MB, gzip으로 3.6 MB |
| `THIRD_PARTY_LICENSES.txt` | Skia, 함께 빌드한 라이브러리, C·C++ 런타임, 모듈에 링크된 모든 Rust crate의 라이선스 |

`loadGraphite`는 `stage`가 든 `GraphiteError`로 실패합니다. 단계는 `manifest`, `missing-file`, `integrity`, `module`, `webgpu-unavailable`, `webgpu-adapter`, `webgpu-device`, `webgpu-surface`입니다.

## 프레임

표면은 `encodeFrame(frame, resolve, { format: 'web', sksl: true })`의 바이트를 읽습니다. femtovg와 같은 wire이고 SkSL 효과의 소스가 그대로 들어 있습니다.

1. `stage`는 모든 명령을 읽어 Skia 객체를 만들고 이미지, 캡처, WGSL 파이프라인처럼 GPU가 필요한 것을 준비합니다. 그리지 않는 명령은 여기서 `frame-unsupported`로 실패하고, 오류에 명령, 명령을 감싼 picture와 프로필이 들어갑니다. canvas는 보이던 화면을 유지합니다.
2. `present`는 canvas의 텍스처를 받아 장면을 기록하고 제출합니다. canvas는 작업(task)이 끝날 때 텍스처에 있는 것을 그대로 보여 주므로, 거절할 수 있는 일은 이 단계에 남기지 않습니다. 그래도 Skia가 기록을 거절하면 표면은 `surface-lost`를 알리고 SDK가 새 표면을 엽니다.
3. `poll`은 큐의 작업이 끝난 프레임을 한 번씩 돌려줍니다.

`submit`은 앞의 두 단계를 한 번에 합니다. 작업이 남은 Skia context를 없애면 모듈이 끝나므로, 닫은 표면은 큐가 끝날 때까지 context를 갖고 있습니다.

한도와 캡처 함수는 femtovg 모듈과 같습니다. 이미지 텍스처는 표면 하나에 모두 256 MiB, 이미지는 뷰 하나에 1024개와 256 MiB, 폰트는 64개까지입니다. [뷰 자원](../femtovg-web/README.ko.md#뷰-자원) · [캡처](../femtovg-web/README.ko.md#캡처)

## 효과

- **SkSL**은 Skia가 실행합니다. float uniform과 자식 이미지를 쓰는 paint 셰이더, SDK와 앱의 레이어·배경 효과가 여기에 듭니다.
- **WGSL**은 같은 큐의 별도 렌더 패스에서 실행합니다. 그때까지 기록한 것을 제출하고, 패스가 그 결과를 읽고, 출력을 이미지로 받아 기록을 이어 갑니다. SkSL도 있는 효과는 SkSL로 그립니다.
- WebGL2 프로그램만 있는 효과는 GPU로 가기 전에 거절합니다.
- `blur`, 범위가 있는 `blur`, `variableBlur`, 색, 행렬, morphology, 합성 필터는 Ganesh처럼 그립니다. 가변 흐림은 SkSL과 단계가 같습니다.

## Ganesh와 다른 점

글자, 이모지, 색 레이어와 회전한 글자는 픽셀이 같습니다. 나머지는 아래를 빼면 반올림 차이입니다.

- **가장자리** — Graphite는 `isAntiAlias`가 false여도 기울어진 선과 곡선의 가장자리를 부드럽게 그립니다. 경사, 가는 곡선, 1픽셀 선과 path 클립의 가장자리 값이 조금 다릅니다.
- **장면 필터** — `drawImageRect`처럼 레이어를 만들지 않는 명령에 범위가 있는 blur, 가변 흐림, 런타임 필터를 쓰면 거절합니다. Ganesh는 필터 없이 그립니다.
- **WGSL paint** — WGSL만 있는 셰이더를 레이어나 글자의 paint에 쓰면 거절합니다.
- **글자** — CanvasKit 0.42보다 새 Skia를 씁니다. `fi` 합자 안의 커서와 말줄임표 옆의 위치가 다릅니다. paint가 캡처를 쓰는 문단은 조판할 때 실패합니다.
- **그림자** — 외곽선의 곡선을 직선으로 나눈 뒤 Skia에 넘깁니다. GL 코드 없이 빌드한 Skia는 곡선의 제어점을 외곽선의 점으로 써서 그림자가 진해졌습니다.

## 빌드와 테스트

Skia 컴파일에 약 10분이 걸리므로 `npm run build:sdk`는 이 모듈을 빌드하지 않습니다. `graphite-webgpu`를 선언한 앱은 `npm run build`나 `npm run prepare:sample`에서 함께 빌드합니다. 저장소의 샘플은 모두 이 프로필을 선언하므로 샘플을 빌드하려면 아래 도구가 필요합니다. 모듈만 빌드하려면 저장소 루트에서 실행합니다.

```powershell
npm run build --workspace @urivf/graphite-web
```

[WASI SDK 33](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-33)이 없으면 빌드가 `Urivf/.cache/wasi-sdk`에 내려받습니다. Windows용은 655 MB, Linux와 macOS용은 약 190 MB입니다. `npm run cleanup -- --execute`는 이 폴더를 지웁니다. 정리 후에도 계속 쓰려면 저장소 밖에 풀고 `WASI_SDK_PATH`로 그 폴더를 지정합니다. libclang(WASI SDK에 든 것을 씁니다)과 Rust의 `wasm32-unknown-unknown` 타깃도 필요하며, 없으면 빌드가 이름을 알려 줍니다.

### Skia

빌드는 다음 순서로 Skia를 찾아 처음 찾은 것을 씁니다.

1. **이 컴퓨터에 보관한 아카이브.** Skia를 컴파일한 빌드는 라이브러리, 바인딩, Skia의 라이선스 문서를 약 10 MB의 아카이브 하나로 보관합니다. 위치는 Windows에서 `%LOCALAPPDATA%\Urivf\skia-binaries`, macOS에서 `~/Library/Caches/Urivf/skia-binaries`, Linux에서 `$XDG_CACHE_HOME/Urivf/skia-binaries`(기본값 `~/.cache`)입니다. `URIVF_SKIA_BINARIES`로 다른 폴더를 지정할 수 있습니다. cleanup은 `--scope DeveloperCaches`나 `--scope All`로 실행할 때만 이 폴더를 지웁니다.
2. **저장소가 고정한 아카이브.** [`skia-binaries.json`](../../eng/skia-binaries.json)에는 [배포한](#skia-아카이브-배포) Skia 빌드마다 주소, 크기, SHA-256이 있습니다. 빌드는 자기 입력에 맞는 것을 내려받아 바이트가 고정된 값과 같을 때만 보관하고, 다르면 Skia를 컴파일합니다. `URIVF_SKIA_DOWNLOAD=0`은 내려받기를 끕니다.
3. **소스.** Python 3와 ninja도 필요하며 16스레드 노트북에서 약 10분 걸립니다. `FORCE_SKIA_BUILD=1`을 주면 보관한 것이 있어도 소스에서 컴파일합니다.

아카이브가 있으면 Skia의 다른 산출물이 전혀 없는 빌드도 약 1분에 끝납니다. 그다음 빌드는 몇 초면 끝납니다.

아카이브 이름에는 라이브러리를 결정하는 입력의 지문이 들어갑니다. [`Cargo.lock`](Cargo.lock)의 `skia-bindings`, `skia-safe`, `bindgen` 버전과 체크섬, 크레이트의 기능 목록과 최적화 수준, WASI SDK 릴리스와 그 LLVM, libc 리비전, 환경 변수가 더하는 값(`SKIA_GN_ARGS`, `CXXFLAGS` 등)입니다. 경로와 호스트는 들어가지 않으므로 Linux에서 만든 아카이브로 Windows에서 모듈을 빌드합니다. 이 중 하나가 바뀌면 같은 이름의 아카이브가 없으므로 Skia를 컴파일합니다. `node Urivf/eng/skia-binaries.mjs`는 입력, 지문, 빌드가 쓸 아카이브를 출력합니다.

### Skia 아카이브 배포

[`skia-binaries.yml`](../../../.github/workflows/skia-binaries.yml)은 `ubuntu-24.04`에서 같은 스크립트로 Skia를 컴파일하고, 아카이브만으로 모듈을 한 번 더 빌드한 뒤, 아카이브의 출처 증명에 서명해 `skia-binaries-<rust-skia 버전>-<실행 번호>` 사전 릴리스에 올립니다. 직접 실행할 때와, 지문의 입력 파일이 `main`에서 바뀔 때 실행됩니다. 이미 고정된 지문이면 아무것도 빌드하지 않습니다.

배포한 아카이브는 저장소가 고정해야 쓰입니다.

```powershell
gh release download <태그> -R Dynaruid/UrivfLab -p "skia-binaries-*.tar.gz"
gh attestation verify <파일> -R Dynaruid/UrivfLab
```

증명은 파일을 빌드한 워크플로와 커밋을 알려 줍니다. 확인한 뒤 릴리스 노트의 항목을 `skia-binaries.json`의 `archives`에 넣고 커밋합니다. 어느 바이너리를 믿을지는 이 커밋이 정합니다. 빌드는 크기와 다이제스트만 대조하므로 `gh`도 GitHub 계정도 필요 없습니다.

### 테스트

```powershell
cargo test --locked --manifest-path Urivf/engine/graphite-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/engine-display.test.mjs Urivf/tests/engine-resources.test.mjs Urivf/tests/engine-text.test.mjs Urivf/tests/graphite-text.test.mjs
node Urivf/tests/femtovg-surfaces.browser.mjs --renderer graphite
node Urivf/tests/femtovg-ganesh.browser.mjs --renderer graphite
node Urivf/tests/render-backends.browser.mjs
node Urivf/tests/femtovg-apps.browser.mjs cupertino --profiles ganesh-webgl2,graphite-webgpu
```

Node 테스트는 빌드한 모듈을 GPU 없이 시작하며, 모듈이 없으면 건너뜁니다. [`graphite-text.test.mjs`](../../tests/graphite-text.test.mjs)는 문단 조판을 CanvasKit과 비교합니다. 브라우저 검사에는 headless Chromium이 쓸 수 있는 GPU가 필요하고, 마지막 검사에는 두 프로필로 빌드한 샘플이 필요합니다.

## 라이선스

Urivf가 작성한 코드는 BSD-3-Clause를 따릅니다. 모듈은 Skia, wgpu와 그 의존성을 각자의 라이선스로 링크하며, 목록은 생성되는 `THIRD_PARTY_LICENSES.txt`에 있습니다. [Urivf 라이선스](LICENSE.md)
