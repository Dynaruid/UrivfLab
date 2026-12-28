# work6b. Graphite 프레임 비용 줄이기와 Skia 바이너리 공급

2026-12-29 KST · UrivfLab `main` · 검토 기준 `c5ffa11` · **기획 · 구현 전** · [검토 결과](#검토-결과) · [Graphite 도입](work5.md) · [스크롤 성능](work2.md)

**두 가지를 한다.** `graphite-webgpu`의 프레임 비용을 Ganesh에 가깝게 줄이고, Skia를 소스에서 컴파일하는 약 11분을 검증된 바이너리로 대체한다.

- **성능.** Cupertino 홈 스크롤에서 Graphite는 그린 프레임당 메인 스레드를 5.04 ms 쓴다. Ganesh는 3.18 ms다. Graphite는 165 Hz에서 rAF의 93.7%만 그렸다. 원인 둘은 소스에서 확인했다. Skia가 프레임마다 글리프 아틀라스를 비우고 다시 채우며, 모듈 전체가 Wasm SIMD 없이 빌드된다. 나머지 차이는 WebGPU 호출 수에 있다.
- **바이너리.** 이 타깃(`wasm32-unknown-unknown`, WASI SDK 33, Graphite + wgpu)에 맞는 Skia를 배포하는 곳은 없다. rust-skia 공식 바이너리를 포함해 조사한 Wasm 빌드는 모두 Emscripten용이다. **직접 빌드한 것을 rust-skia의 바이너리 형식으로 보관하고, 이 저장소의 GitHub Actions에서 출처 증명과 함께 배포하기를 권한다.** 받는 쪽은 저장소에 고정한 SHA-256으로 검증한다. [네이티브 앞 그림](Urivf/sdk/tooling/cli/src/native-skia-supply.mjs)이 이미 쓰는 방식이다.

| 순서 | 작업 | 완료를 판단할 결과 |
| --- | --- | --- |
| [w6.1](#w61) | 세 장면의 기준선과 함수별 측정 방법을 고정한다. | 같은 실행 안에서 전후를 비교하는 명령과 기준 수치가 있다. Graphite 프로필에서만 SDK의 JS가 무거운 이유를 안다. |
| [w6.2](#w62) | 아틀라스를 프레임 사이에 유지하고 Graphite 옵션을 연다. | 스크롤 중 글리프를 아틀라스에 다시 넣는 함수가 프로파일에서 사라진다. 화면 비교가 기존 허용치 안이다. |
| [w6.3](#w63) | Skia와 Rust를 Wasm SIMD로 빌드한다. | 모듈이 `simd128`을 선언한다. 세 장면의 Wasm 시간이 줄거나, 줄지 않아 되돌린 근거가 있다. |
| [w6.4](#w64) | 패스, 바인드 그룹, 버퍼 매핑, 그림자의 비용을 측정 순서대로 줄인다. | 프레임당 WebGPU 호출 시간과 패스 수가 줄고 그린 프레임 비율이 Ganesh와 1%p 안이다. |
| [w6.5](#w65) | Skia 빌드 결과를 아카이브로 묶어 `cleanup` 밖에 둔다. | `npm run cleanup` 뒤의 Graphite 빌드가 Skia를 컴파일하지 않는다. |
| [w6.6](#w66) | CI에서 같은 아카이브를 빌드, 증명, 배포하고 빌드가 받아 쓴다. | Skia를 빌드한 적 없는 Windows에서 증명을 확인한 아카이브로 모듈이 빌드되고 테스트를 통과한다. |

w6.2는 Skia를 다시 컴파일하지 않는다. w6.3은 Skia 빌드 구성을 바꾸므로 w6.5와 w6.6의 아카이브보다 먼저 확정한다.

<a id="검토-결과"></a>

## 검토 결과

### 프레임 비용

`node Urivf/tests/femtovg-apps.browser.mjs frames home --profiles ganesh-webgl2,graphite-webgpu --top 60`의 결과다. 1280×800, DPR 2, rAF 간격 6.06 ms(165 Hz), 프로필을 번갈아 4초씩 3회 잰 중앙값이고 단위는 그린 프레임당 ms다.

| | Ganesh | Graphite |
| --- | ---: | ---: |
| 그린 프레임 / rAF | 99.5% | 93.7% |
| 메인 스레드 합계 | 3.18 | 5.04 |
| JavaScript | 1.50 | 2.60 |
| WebAssembly | 1.06 | 1.49 |
| 브라우저 내부 `(program)` | 0.63 | 0.93 |

[work5의 측정](work5.md#w55-결과)(137 Hz, 2.88과 3.51)보다 차이가 크다. 주사율과 날짜가 달라 두 측정을 직접 비교할 수 없다. 이번 측정도 한 장면, 3회다.

함수 이름을 남긴 Graphite 모듈로 같은 장면을 쟀다. 릴리스 모듈은 [`--remove-name-section`](Urivf/eng/rust-wasm.mjs#L29)으로 이름을 지우므로, 같은 Cargo 출력을 이 옵션 없이 바인딩해 샘플 사본에 넣었다. 아래는 상위 60개 함수 안에서 합산한 값이라 실제보다 작다.

| Graphite에서 쓰는 곳 | ms | 보이는 함수 |
| --- | ---: | --- |
| WebGPU 호출과 wasm-bindgen 글루 | 0.55 | `createBindGroup` 0.16, `submit` 0.08, `beginRenderPass` 0.07, `getCurrentTexture` 0.05, `mapAsync`·`getMappedRange`·`unmap` 약 0.1 |
| 글리프를 아틀라스에 다시 넣기 | 0.15 | `RectanizerSkyline::addRect`, `DrawAtlas::Plot::copySubImage`, `TextAtlasManager::addGlyphToAtlas`, `SkStrike::prepareImages` |
| 메모리 할당 | 0.07 | `dlmalloc::malloc`, `free` |

같은 실행에서 Ganesh의 WebGL 호출은 0.15 ms다.

**확인한 원인.**

| 사실 | 근거 | 영향 |
| --- | --- | --- |
| Skia가 `snap()`마다 글리프, 경로, 클립 아틀라스를 비운다. | `fRequireOrderedRecordings`의 기본값이 `false`이고, 이때 `Recorder::snap`이 `AtlasProvider::invalidateAtlases()`를 부른다(Skia m159 `src/gpu/graphite/Recorder.cpp` 293행). [`Gpu::flush`](Urivf/engine/graphite-web/rust/gpu.rs#L319)는 프레임마다 한 번, WGSL 효과가 있으면 [그 앞에서도](Urivf/engine/graphite-web/rust/painter.rs#L594) `snap`한다. | 화면의 글리프를 프레임마다 다시 배치하고 GPU로 다시 올린다. 위 표의 0.15 ms와 버퍼 매핑, 텍스처 복사 호출의 일부가 여기서 나온다. |
| 모듈에 Wasm SIMD가 없다. | Cargo 출력의 `target_features`에 `simd128`이 없다. Skia의 `skia_wasm_simd` 기본값은 `false`이고, 빌드가 남긴 `args.gn`에도 `-msimd128`이 없다. Skia의 래스터 파이프라인에는 `__wasm_simd128__` 경로가 있다. | 글리프와 이미지 변환, CPU에서 만드는 경로 마스크가 스칼라로 실행된다. 이 장면에서 차지하는 몫은 재지 않았다. |
| rust-skia 0.159.0은 Graphite 옵션을 거의 노출하지 않는다. | `ContextOptions`에는 `use_draw_list_layer`만, `RecorderOptions`에는 이미지 공급자만 있다. `make_wgpu`는 `Option<&ContextOptions>`를 받는다. | 첫 원인을 고치려면 네이티브 구조체의 필드를 직접 쓰거나 업스트림에 설정 함수를 추가해야 한다. |
| 그림자의 외곽선을 그릴 때마다 새로 만든다. | [`path::flat`](Urivf/engine/graphite-web/rust/path.rs#L107)이 매번 새 경로를 만들고 volatile로 표시한다. | Skia가 그림자 테셀레이션을 캐시하지 못한다. 홈 스크롤의 상위 60개에는 그림자 함수가 없었다. 그림자가 많은 장면에서 잰 뒤 판단한다. |

**아직 모르는 것.** SDK 자체의 JS(`hitTest` 등)가 Graphite 프로필에서 1.5~1.8배로 잡혔다. 두 프로필에서 같은 코드다. 원인을 모르는 채로 JavaScript 1.1 ms 차이를 전부 WebGPU 호출로 설명할 수 없다. Variable Blur와 Testbed 3은 이번에 재지 않았다.

### 첫 빌드 시간

2026-12-28의 전체 빌드를 Cargo 캐시의 파일 시각으로 나눴다. 다른 작업이 함께 돌던 16스레드 노트북이다.

| 단계 | 시간 |
| --- | ---: |
| `skia-bindings` 빌드 스크립트 | 10분 34초 |
| 그 안의 ninja (Skia 컴파일) | 8분 41초 |
| 그 안의 바인딩 컴파일과 bindgen | 약 1분 48초 |
| 이후 Rust 크레이트와 링크 | 22초 |
| 합계 | 11분 16초 |

빌드 스크립트의 산출물은 정적 라이브러리 다섯 개, `libskia-bindings.a`, `bindings.rs`이고 합쳐 약 32 MB다. 이것만 있으면 남는 일은 1분 안쪽이다. 실제 시간은 w6.5에서 잰다.

### 바이너리 배포처

각 저장소의 릴리스와 빌드 설정을 열어 확인했다.

| 배포처 | 운영 | Wasm 빌드 | 출처 증명 | 이 타깃에 |
| --- | --- | --- | --- | --- |
| [rust-skia/skia-binaries](https://github.com/rust-skia/skia-binaries/releases/tag/0.159.0) | rust-skia | `wasm32-unknown-emscripten` 5종. Graphite는 네이티브(Vulkan, Metal)만 | 공개 Actions. 증명 없음, 체크섬 검증 없음 | 못 쓴다 |
| [JetBrains/skia](https://github.com/JetBrains/skia/releases) | JetBrains (Skiko) | Emscripten, Graphite + Dawn, m159 | 공개 Actions. 증명 없음 | 못 쓴다 |
| [canvaskit-wasm](https://www.npmjs.com/package/canvaskit-wasm) | Google Skia 팀 | 링크된 CanvasKit 0.42.0. Ganesh와 WebGL만 | npm 서명 | 못 쓴다. 정적 라이브러리가 아니다 |
| [Shopify/react-native-skia](https://github.com/Shopify/react-native-skia/releases) | Shopify | Emscripten 4.0.7, Graphite, m158 | 변경 불가 릴리스와 증명. 릴리스 노트에 로컬 빌드라고 적혀 있다 | 못 쓴다 |
| [olilarkin/skia-builder](https://github.com/olilarkin/skia-builder/releases) | 개인 (iPlug2) | Emscripten, Graphite, m158 | 공개 Actions. 증명 없음 | 못 쓴다 |
| [SkiaSharp](https://www.nuget.org/packages/SkiaSharp.NativeAssets.WebAssembly) | Microsoft | Emscripten용 `libSkiaSharp.a` | NuGet 서명(미확인) | 못 쓴다 |
| HumbleUI/SkiaBuild, aseprite/skia, skia-python | | 없음 | | 못 쓴다 |
| Google skia.org, vcpkg, xmake | | 소스와 빌드 레시피만 | | 바이너리가 아니다 |

**맞는 곳이 없는 이유.** 이 모듈은 WASI SDK의 libc와 libc++, 표준 Wasm 예외 처리, tail call로 컴파일한 객체끼리 링크한다. Emscripten으로 만든 라이브러리는 런타임과 호출 규약이 달라 섞을 수 없다. rust-skia의 [README](https://github.com/rust-skia/rust-skia/blob/0.159.0/README.md)도 이 타깃은 실험적이고 바이너리를 제공하지 않는다고 적는다. 같은 요청인 [#1161](https://github.com/rust-skia/rust-skia/issues/1161)은 2025년에 닫혔고, 자체 호스팅을 다루는 [#1259](https://github.com/rust-skia/rust-skia/issues/1259)는 열려 있다.

**직접 배포할 때 쓸 수 있는 것.** 로컬 cargo 레지스트리의 `skia-bindings` 0.159.0 빌드 스크립트에서 확인했다.

- `SKIA_BINARIES_URL`이 받을 주소를 바꾼다. `file://` 뒤는 그대로 파일 경로로 읽는다. 키는 `<저장소 해시 20자>-<타깃>-<기능>`이고 빌드 호스트는 들어가지 않는다. 업스트림도 Linux에서 만든 Emscripten 아카이브 하나를 모든 호스트에 준다.
- **받은 파일을 검증하지 않는다.** 코드에 `TODO: verify key`만 있다. 주소를 직접 넘기지 않고, 우리 빌드가 받아 검증한 파일의 경로를 넘긴다.
- **키에 빌드 구성이 다 들어가지 않는다.** WASI SDK 버전, `SKIA_GN_ARGS`, wgpu 버전이 빠져 있다. 아카이브 이름에 우리 입력의 지문을 따로 넣는다.
- **바이너리가 있어도 WASI SDK는 필요하다.** `prepare_build`가 SDK의 libc, libc++를 링크하고 SDK를 못 찾으면 멈춘다. Python과 ninja는 필요 없어진다.
- [`build-graphite.mjs`](Urivf/eng/build-graphite.mjs#L138)가 `FORCE_SKIA_BUILD`를 켜고 있어 지금은 받기를 시도하지 않는다.
- 크레이트 빌드는 아카이브를 내보내지 않는다. 내보내기는 git 저장소 안에서만 동작한다. 로컬에서는 `OUT_DIR/skia`의 파일을 우리가 직접 묶는다.

**GitHub에서의 증명.** 저장소가 공개라서 [아티팩트 증명](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)을 무료로 쓴다. `actions/attest`가 Sigstore 서명을 남기고 `gh attestation verify <파일> -R Dynaruid/UrivfLab`로 확인한다. SLSA Build L2이고 재사용 워크플로를 쓰면 L3이다. 릴리스 자산은 2 GiB까지다. 업스트림이 같은 타깃을 `ubuntu-24.04`에서 빌드하는 작업은 최근 13~18분 걸렸다. 변경 불가 릴리스의 제공 범위는 확인하지 못했다.

<a id="w61"></a>

## w6.1. 기준선과 측정 방법

고치기 전에 무엇을 얼마나 줄일지 정한다. 측정이 흔들리는 폭을 먼저 안다.

1. **이름이 남는 모듈을 빌드 옵션으로 만든다.** [`bindModule`](Urivf/eng/rust-wasm.mjs#L147)에 이름 섹션을 남기는 경로를 추가하고, 출력은 `runtime/`이 아닌 측정용 폴더에 쓴다. 릴리스 런타임과 매니페스트는 바뀌지 않아야 한다. `frames --against <폴더>`가 이 사본을 연다.
2. **세 장면의 기준선을 잰다.** `frames home`, `frames blur`, `frames testbed`를 `--profiles ganesh-webgl2,graphite-webgpu --top 60`으로 돌린다. 3회 중앙값이 7%까지 어긋난 적이 있으므로 판단에 쓸 수치는 8회 반복한다. `gpu`로 패스 수, 제출 수와 큐 완료 시간도 기록한다.
3. **SDK JS가 Graphite에서만 무거운 이유를 찾는다.** `hitTest`처럼 렌더러와 무관한 함수를 골라 두 프로필에서 호출 횟수를 센다. 횟수가 같으면 프로파일러의 귀속 문제인지, 메인 스레드가 밀려 생긴 차이인지 `Profiler.setSamplingInterval`을 바꿔 다시 본다. 원인에 따라 w6.4의 목표를 고친다.
4. **그리지 못한 rAF의 이유를 나눈다.** [RendererEvents](Urivf/src/hosting/renderer-events.ts)의 동시 제출 한도 2에 걸린 횟수와 큐 완료 지연을 프레임마다 기록한다. 93.7%가 CPU 시간 때문인지 GPU 완료를 기다려서인지 구분한다.

**완료 기준.** 세 장면의 기준 수치와 재현 명령이 [결과](#결과)에 있다. 3번과 4번의 답이 있다.

<a id="w62"></a>

## w6.2. 아틀라스 유지와 Graphite 옵션

`fRequireOrderedRecordings`를 켠다. 이 엔진은 `Recorder` 하나에서 `snap`한 순서대로 바로 `insert_recording`하므로 조건을 이미 지킨다.

1. **옵션을 설정한다.** [`Gpu::new`](Urivf/engine/graphite-web/rust/gpu.rs#L192)에서 `ContextOptions`를 만들어 `make_wgpu`에 넘긴다. 0.159.0에는 설정 함수가 없다. `Handle`이 `#[repr(transparent)]`이므로 `skia_bindings::skgpu_graphite_ContextOptions`로 바꿔 필드를 쓴다. `skia-bindings`를 `=0.159.0`으로 직접 의존에 추가하고, 이 `unsafe`는 한 함수에 가둔다.
2. **업스트림에 설정 함수를 제안한다.** rust-skia에 `ContextOptions`와 `RecorderOptions`의 `require_ordered_recordings`, `internal_multisample_count`, `gpu_budget`을 추가하는 PR을 낸다. 받아들여진 버전으로 올릴 때 1번의 `unsafe`를 지운다.
3. **순서가 깨지는 경로를 확인한다.** 순서 요구를 켜면 넣지 않고 버린 기록 뒤의 기록이 거절될 수 있다. [`retire`](Urivf/engine/graphite-web/rust/gpu.rs#L405)의 `drop(recorder.snap())`은 표면을 닫을 때만 실행된다. `insert_recording`이나 `submit`이 실패한 뒤 같은 `Recorder`로 다시 그리는 경로가 있는지 [`web.rs`](Urivf/engine/graphite-web/rust/web.rs#L874)에서 확인한다. 지금은 실패하면 표면을 `surface-lost`로 닫으므로 없을 것으로 본다.
4. **같은 방법으로 다른 옵션을 하나씩 잰다.** `fUseDrawListLayer`(이미 노출됨), `fInternalMultisampleCount`, `fMinimumPathSizeForMSAA`다. 화면이 달라질 수 있는 옵션이므로 `femtovg-ganesh --renderer graphite`의 그룹별 수치가 나빠지면 채택하지 않는다.

**완료 기준.** 이름 남긴 모듈의 홈 스크롤 상위 60개에 `addGlyphToAtlas`, `RectanizerSkyline::addRect`, `copySubImage`가 없다. 글자 크기가 바뀌는 장면과 아틀라스가 가득 차는 긴 스크롤에서 글자가 빠지거나 깨지지 않는다. `femtovg-surfaces --renderer graphite`(유실 뒤 복구, 그리는 도중 닫기)와 `render-backends`가 통과한다. 같은 실행 안의 전후 비교에서 프레임 비용이 줄었다.

<a id="w63"></a>

## w6.3. Wasm SIMD 빌드

브라우저 하한이 이미 Chrome 137, Firefox 131, Safari 18.4다. 이 브라우저는 모두 Wasm SIMD를 지원하므로 요건은 높아지지 않는다.

1. **Skia.** [`build-graphite.mjs`](Urivf/eng/build-graphite.mjs#L135)의 환경에 `SKIA_GN_ARGS=skia_wasm_simd=true`를 넣는다. rust-skia가 GN 인자 뒤에 그대로 붙인다. 빌드 뒤 `args.gn`과 컴파일 명령에 `-msimd128`이 있는지 본다.
2. **Rust와 바인딩.** `-C target-feature=+simd128`을 이 크레이트의 빌드에만 준다. femtovg와 taffy 모듈의 캐시 키와 출력이 바뀌지 않아야 한다. femtovg 모듈에 SIMD가 없음은 [`render-profiles.test.mjs`](Urivf/tests/render-profiles.test.mjs#L466)가 이미 검사한다. Graphite 모듈에는 반대로 `simd128`이 있음을 검사한다. rust-skia가 `cc`로 컴파일하는 바인딩에는 플래그가 가지 않는다. 링크가 되는지와 모듈의 `target_features`에 `simd128`이 들어가는지 확인한다.
3. **캐시 키와 로더.** `SKIA_GN_ARGS`와 Rust 플래그를 [`sources()`](Urivf/eng/build-graphite.mjs#L64)에 넣는다. [로더의 사전 검사](Urivf/engine/graphite-web/src/loader.ts)에 SIMD를 추가해 지원하지 않는 브라우저가 9 MB를 받기 전에 이유를 알린다.
4. **잰다.** 세 장면의 Wasm 시간, 첫 GPU 프레임, 이미지 디코드와 캡처 시간, 모듈 크기를 전후로 비교한다.

**완료 기준.** 화면 비교가 기존 허용치 안이다. 세 장면 중 하나 이상에서 Wasm 시간이 측정 오차(5%)보다 크게 줄었으면 채택한다. 아니면 되돌리고 수치를 남긴다. 이후 w6.5와 w6.6은 여기서 정한 구성을 쓴다.

<a id="w64"></a>

## w6.4. 패스, 바인드 그룹, 버퍼, 그림자

w6.2와 w6.3 뒤에 다시 잰 프로파일에서 큰 것부터 한다. 지금 아는 후보는 다음과 같다.

| 후보 | 지금 | 볼 것 |
| --- | --- | --- |
| 패스 수 | 홈 스크롤에서 프레임당 16개([work5](work5.md#w55-결과)). femtovg는 8개다. | 배경 효과마다 [`as_image_copy`](Urivf/engine/graphite-web/rust/painter.rs#L510)로 대상을 복사한다. 불투명도만 있는 레이어를 paint 알파로 바꿀 수 있는지, 겹치지 않는 배경 효과가 복사 하나를 나눠 쓸 수 있는지 `gpu --targets`로 패스별 크기와 함께 본다. |
| 프레임 중간 제출 | WGSL 효과 하나마다 [`flush`](Urivf/engine/graphite-web/rust/painter.rs#L594)한다. 방향이 다르면 두 번이다. | 같은 프레임의 효과가 서로를 읽지 않으면 제출을 묶는다. w6.2 뒤에는 아틀라스를 비우지 않으므로 먼저 남은 비용을 잰다. |
| `createBindGroup` | 프레임마다 0.16 ms다. | Skia Dawn 백엔드의 바인드 그룹 캐시가 왜 빗나가는지 본다. 유니폼 버퍼를 프레임마다 새로 잡으면 캐시 키가 달라진다. w6.2의 순서 보장이 이를 바꾸는지 먼저 확인한다. |
| 버퍼 매핑 | 프레임마다 `mapAsync`, `getMappedRange`, `unmap`을 부른다. | 업로드 버퍼를 매핑해 재사용하는 경로다. 아틀라스 업로드가 사라진 뒤 남는 양을 잰다. `skia-wgpu`가 `writeBuffer`로 바꿀 수 있는 지점인지는 업스트림 코드를 읽고 판단한다. |
| 그림자 | 그릴 때마다 외곽선을 직선으로 나누고 Skia가 다시 테셀레이션한다. | 경로와 배율로 평탄화 결과를 캐시해 Skia의 그림자 캐시가 맞게 한다. 스크롤처럼 이동만 바뀌는 프레임에서 테셀레이션 함수가 사라지는지 Testbed 3에서 본다. |
| 시작 비용 | 첫 GPU 프레임 209~215 ms. Ganesh는 76~87 ms다. | 모듈 컴파일, ICU와 폰트 등록, 첫 파이프라인 생성으로 나눠 잰다. 줄일 수 있는 항목이 있을 때만 다룬다. |

Skia 안쪽이 원인이면 고치지 않고 rust-skia나 Skia에 보고한다. 포크는 만들지 않는다.

**완료 기준.** 홈 스크롤의 그린 프레임 비율이 Ganesh와 1%p 안이다. 프레임당 메인 스레드 시간의 차이는 지금의 +58%에서 +20% 안이 목표다. 목표는 w6.1의 결과로 고칠 수 있다. 채택한 변경마다 같은 실행 안의 전후 수치가 있다. 네 샘플의 앱 비교와 `femtovg-ganesh --renderer graphite`가 통과한다.

<a id="w65"></a>

## w6.5. Skia 아카이브를 로컬에 보관

직접 빌드한 결과를 다시 쓰는 일이라 신뢰 문제가 없다. w6.6과 같은 형식과 코드를 쓴다.

1. **지문.** 아카이브가 어떤 입력에서 나왔는지 한 값으로 만든다. `skia-bindings` 버전과 저장소 해시, Skia 리비전, 기능 목록, `SKIA_GN_ARGS`, 최적화 수준, WASI SDK 릴리스가 들어간다. 빌드 호스트와 경로는 넣지 않는다.
2. **묶기.** 소스 빌드가 성공하면 `OUT_DIR/skia`에서 `libskia.a`, `libskparagraph.a`, `libskshaper.a`, `libskunicode_core.a`, `libskunicode_icu.a`, `libskia-bindings.a`, `bindings.rs`를 `skia-binaries/` 아래에 넣어 `tar.gz`로 만든다. 이름은 `skia-binaries-<rust-skia 키>-<지문>.tar.gz`다. rust-skia 키는 빌드 로그의 `TRYING TO DOWNLOAD AND INSTALL SKIA BINARIES` 줄에서 읽어 맞춘다.
3. **라이선스 파일을 함께 넣는다.** [`libraries()`](Urivf/eng/build-graphite.mjs#L166)는 Skia 소스 폴더에서 고지 파일을 읽는데, 바이너리로 빌드하면 그 폴더가 없다. 필요한 파일을 아카이브에 넣고 고지 생성이 거기서 읽게 한다.
4. **보관 위치.** `cleanup`의 기본 범위(`Project`)가 지우지 않는 곳에 둔다. `%LOCALAPPDATA%\Urivf\skia-binaries`와 다른 OS의 같은 캐시 폴더를 제안한다. `URIVF_SKIA_BINARIES`로 바꿀 수 있게 한다. `cleanup --scope All`은 지운다.
5. **쓰기.** 지문이 같은 아카이브가 있으면 `FORCE_SKIA_BUILD`를 빼고 `SKIA_BINARIES_URL=file://<경로>`를 준다. 이때 Python과 ninja 검사를 건너뛴다. 없거나 풀기에 실패하면 지금처럼 소스에서 빌드한다. 빌드가 멈추고 명령을 안내하는 경우는 만들지 않는다.

**완료 기준.** `npm run cleanup` 뒤 `npm run build --workspace @urivf/graphite-web`이 Skia를 컴파일하지 않고 끝난다. 걸린 시간을 기록한다. 결과 런타임이 소스 빌드의 것과 같은 테스트를 통과한다. 지문 입력 하나를 바꾸면 소스 빌드로 돌아간다. 고지 파일의 내용이 소스 빌드와 같다.

WASI SDK(Windows 655 MB)는 계속 받는다. 같은 폴더에 두어 `cleanup` 뒤에도 남길지는 이 단계에서 시간을 잰 뒤 정한다.

<a id="w66"></a>

## w6.6. CI 빌드, 증명, 내려받기

1. **워크플로.** `.github/workflows/skia-binaries.yml`을 추가한다. 수동 실행과 지문 입력 파일의 변경에서 돈다. `ubuntu-24.04`에서 WASI SDK 33을 [고정된 다이제스트](Urivf/eng/wasi-sdk.mjs#L27)로 받고 `build-graphite.mjs`와 같은 코드로 빌드해 w6.5의 아카이브를 만든다. 액션은 커밋 해시로 고정하고 권한은 `contents: write`, `id-token: write`, `attestations: write`만 준다.
2. **증명과 릴리스.** `actions/attest`로 아카이브의 출처 증명을 만든다. 제품 릴리스(`Urivf v0.21.0`)와 섞이지 않게 `skia-binaries-0.159.0-<n>` 태그의 사전 릴리스에 올린다. 변경 불가 릴리스를 쓸 수 있으면 켠다.
3. **고정.** 릴리스 뒤 `gh attestation verify`로 확인한 아카이브의 주소, 크기, SHA-256을 지문과 함께 저장소에 커밋한다. [`foregroundSupply`](Urivf/sdk/tooling/cli/src/native-skia-supply.mjs)와 같은 모양이다. 이 커밋이 어느 바이너리를 믿을지 정한다.
4. **내려받기.** 로컬에 아카이브가 없고 지문이 고정 목록에 있으면 받아서 [`installArchive`](Urivf/eng/wasi-sdk.mjs#L105)처럼 크기와 다이제스트를 대조한 뒤 w6.5의 보관 위치에 둔다. 대조에 실패하면 파일을 버리고 소스에서 빌드하며 이유를 알린다. 빌드에 `gh`는 필요 없다.
5. **호스트 교차 확인.** Linux에서 만든 아카이브로 Windows에서 모듈을 빌드해 Node 테스트와 `femtovg-surfaces`, `femtovg-ganesh --renderer graphite`를 돌린다. `bindings.rs`가 호스트에 따라 달라지지 않는지는 Windows 소스 빌드의 것과 비교해 확인한다. 업스트림은 이 타깃의 내보내기와 가져오기를 검사하지 않는다.
6. **완성된 런타임도 배포할지 정한다.** 5번까지 하면 엔진을 고치지 않는 사람도 WASI SDK와 Rust가 있어야 한다. `graphite-web.wasm`을 포함한 `runtime/`을 같은 방식으로 배포하면 둘 다 필요 없다. 키는 [`sources()`](Urivf/eng/build-graphite.mjs#L64)의 지문이고 `.gitattributes`가 줄 끝을 LF로 고정하므로 호스트가 달라도 같다. w6.5 뒤에 남은 시간이 문제일 때만 한다.

**완료 기준.** Skia를 빌드한 적 없는 Windows 환경에서 `npm run build --workspace @urivf/graphite-web`이 고정된 아카이브를 받아 끝난다. 받은 파일의 증명이 이 저장소의 워크플로와 커밋을 가리킨다. 한 바이트를 바꾼 아카이브는 거절되고 소스 빌드로 넘어간다. 고정 목록에 없는 지문은 네트워크 요청 없이 소스에서 빌드한다.

rust-skia [#1259](https://github.com/rust-skia/rust-skia/issues/1259)에 이 타깃의 바이너리 배포를 요청하는 의견을 남긴다. 업스트림이 배포하면 고정 목록의 주소만 바꾼다.

## 범위 밖

- Ganesh와 femtovg 프로필, 기본 프로필, 프레임 wire 형식은 바꾸지 않는다.
- Graphite를 worker로 옮기지 않는다. 메인 스레드 시간을 줄이는 다른 방법이지만 표면과 자원 수명을 다시 설계해야 한다. w6.4 뒤에도 목표에 못 미치면 별도 기획으로 다룬다.
- rust-skia와 Skia의 포크, sccache 도입은 하지 않는다. sccache는 소스 빌드를 반복하는 사람에게만 이득이고 bindgen 단계는 줄이지 못한다.
- Apple, Linux, Firefox, Safari 확인은 [work5의 남은 것](work5.md#남은-것)에 그대로 둔다.

<a id="진행-상태"></a>

## 진행 상태

- [ ] w6.1 기준선, 이름 남긴 모듈, 두 의문의 답
- [ ] w6.2 순서 보장과 Graphite 옵션
- [ ] w6.3 Wasm SIMD
- [ ] w6.4 패스, 바인드 그룹, 버퍼, 그림자
- [ ] w6.5 로컬 Skia 아카이브
- [ ] w6.6 CI 빌드, 증명, 내려받기

<a id="결과"></a>

## 결과

구현 뒤에 적는다.
