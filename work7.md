# work7. Graphite를 npm의 skia-wasm으로 교체하기

2026-12-29 KST · UrivfLab `main` · 검토 기준 `b6185be` · **기획 완료 · 구현 전** · [진행 상태](#진행-상태) · [기존 Graphite](history/26/12/28/work5-summary.md#결과) · [성능과 바이너리 공급](history/26/12/29/work6b-summary.md#결과)

**`graphite-webgpu`의 Skia를 [`skia-wasm@0.3.0`](https://github.com/wcandillon/skia-wasm/releases/tag/v0.3.0)으로 교체한다.** Urivf가 프레임을 TypeScript로 재생하고, npm에 빌드되어 있는 Skia Graphite가 브라우저의 WebGPU 장치에 그린다. 새 PC에서도, `cleanup` 직후에도 Skia를 컴파일하지 않는다. 자체 바이너리 배포와 로컬 Skia 아카이브가 모두 필요 없어진다.

앱의 선언과 선택 방법은 그대로다. `@urivf/graphite-web` 안에서 교체한다. 기본 프로필은 `ganesh-webgl2`이고 여러 프로필을 함께 선언할 수 있다. Graphite 하나만 설치한 앱에서 글자 입력, 이미지, 효과, 캡처, 플랫폼 뷰와 위젯 테스트가 계속 동작해야 한다.

| 순서 | 작업 | 완료를 판단할 결과 |
| --- | --- | --- |
| [w7.1](#w71) | npm 배포물을 고정하고 SDK에서 첫 프레임을 그린다. | 새 로더로 실제 앱의 WebGPU 캔버스에 색상표가 그려진다. Skia 빌드와 외부 런타임 요청이 없다. |
| [w7.2](#w72) | 장치, 뷰, 표면의 수명과 제출을 연결한다. | 두 뷰, 분할 화면, 장치 유실과 종료에서 프레임과 자원이 정확히 한 번씩 반환된다. |
| [w7.3](#w73) | SkParagraph, 폰트와 편집 질의를 옮긴다. | 한글, 혼합 방향 텍스트, 이모지와 인라인 위젯을 그린 위치에서 선택하고 편집한다. GPU 없는 Node에서도 조판한다. |
| [w7.4](#w74) | 이미지, 경로, 그림과 캡처를 옮긴다. | 동기 디코딩과 애니메이션을 유지하고, 캡처를 GPU 안에서 다시 그린다. |
| [w7.5](#w75) | 그리기 명령과 SkSL·WGSL 효과를 완성한다. | 한 프레임에서 Skia → WGSL → Skia로 이어 그린다. 기존에 지원한 명령과 네 샘플에서 누락이 없다. |
| [w7.6](#w76) | 공급, 화면과 성능을 비교하고 기존 구현을 제거한다. | 설치부터 배포까지 npm의 Skia만 쓰고 다른 프로필과 네이티브 앞 그림이 정상이다. |

**[작업 중 확인](#검증)은 Windows 타깃(`--target windows`)으로 한다.** 각 단계에서 바뀐 화면, 입력과 GPU 동작은 Tauri 앱의 WebView2에서 확인한다. Web 타깃과 독립 Chromium 검사는 w7.6의 최종 회귀 검사로 분리한다.

먼저 w7.1에서 로더와 한 장면을 끝까지 연결한다. 이때 기존 Windows 샘플을 실행할 수 있다면 w7.6에서 같은 호스트와 비교할 기준 수치도 남긴다. w7.2에서 WGSL 앞뒤의 중간 제출도 작은 장면으로 확인한다. w7.3과 w7.4는 같은 뷰 저장소를 쓰며, w7.5에서 그 자원들을 함께 그린다. 기존 구현은 비교 근거로 쓰고 새 프로필이나 런타임 전환 스위치를 추가하지 않는다.

<a id="선택과-범위"></a>

## 선택과 범위

[work6b의 공급 조사](history/26/12/29/work6b-summary.md#바이너리-배포처)는 `wasm32-unknown-unknown`, WASI SDK 33, rust-skia와 wgpu 31에 링크할 정적 라이브러리를 찾았다. 이번에는 이미 링크가 끝난 모듈을 로드하므로 Emscripten과 WASI의 객체 파일을 섞을 일이 없다.

| 배포물 | 확인한 내용 | 결정 |
| --- | --- | --- |
| [react-native-skia](https://wcandillon.github.io/react-native-skia/docs/webgpu/) | React Native의 장치 공유 API는 네이티브용이다. 웹은 CanvasKit과 WebGL을 쓴다. | 앱과 SDK에 React Native를 추가하지 않는다. |
| [skia-graphite-wasm.zip](https://github.com/wcandillon/react-native-skia/releases/tag/skia-wasm-m158b) | Skia m158b 정적 라이브러리, 헤더, emdawnwebgpu다. Emscripten 4.0.7로 링크해야 한다. | [업스트림이 쓰는 입력](https://github.com/wcandillon/skia-wasm/blob/v0.3.0/binaries.json)이다. Urivf에서 내려받거나 다시 링크하지 않는다. |
| [skia-wasm](https://github.com/wcandillon/skia-wasm/tree/v0.3.0) | JS API, Emscripten 로더와 완성된 Wasm을 함께 제공한다. 호출자가 준 `GPUDevice`와 `GPUTexture`를 사용한다. 0.x 실험 단계다. | **이 배포물을 채택한다.** 정확한 버전을 고정하고 업그레이드 때 사용 중인 함수와 출력 차이를 검사한다. |

**빌드에서 없애는 범위.** Graphite용 rust-skia, wgpu, WASI SDK, Python, ninja, libclang과 Skia 아카이브다. `@urivf/core`의 Bento, femtovg, Tauri의 [네이티브 앞 그림](Urivf/sdk/tooling/cli/src/native-skia-supply.mjs)은 독립된 소비자다. 이들의 빌드와 공급은 유지한다. 이미지 코덱은 [w7.4](#w74)에서 기존 순수 Rust 코드를 공유한다. 따라서 SDK 전체에서 Rust 도구가 없어지는 것은 아니다.

**동작 기준.** [기존 Graphite의 지원 범위](Urivf/sdk/src/backends/browser/graphite/support.ts)와 [실제 결과](history/26/12/28/work5-summary.md#결과)를 유지한다. Ganesh는 픽셀과 조판 비교에 쓴다. WebGPU가 없거나 모듈이 잘못된 경우 해당 단계의 오류를 반환한다. CanvasKit, WebGL2, femtovg, 이전 Graphite를 대신 열지 않는다. `auto`는 지금처럼 `direct`로 열고 `worker-shared`는 거절한다.

<a id="연결"></a>

## SDK에서 그리기까지

```text
앱의 renderProfiles → render-selection → graphite/backend → @urivf/graphite-web/loader
  ├─ EngineViewResources · EngineTextService → openResources() → 폰트, 문단, 경로, 이미지
  └─ EngineDisplay → open(canvas, webgpu) → EngineSurface
       └─ encodeFrame(web v2) → stage → decodeWebFrame → present → poll
                                     ├─ skia-wasm → Graphite / Dawn
                                     └─ 앱의 WGSL → 같은 GPUDevice와 queue
```

- [`graphite/backend.ts`](Urivf/sdk/src/backends/browser/graphite/backend.ts)와 [`engine/backend.ts`](Urivf/sdk/src/backends/browser/engine/backend.ts)의 SDK 진입점을 유지한다. [`EngineRuntime`, `EngineResources`, `EngineSurface`](Urivf/src/hosting/engine-module.ts)를 `graphite-web/src`에서 TypeScript로 구현한다. SDK가 npm 모듈의 포인터나 JS 객체를 보관하지 않는다.
- [`EngineDisplay`](Urivf/sdk/src/backends/browser/engine/display.ts)가 자원을 등록하고, 분할 화면을 준비하며, 제출과 완료를 추적한다. [`decodeWebFrame`](Urivf/src/ui/web-frame-wire.ts)이 명령을 읽는다. 같은 프레임을 읽는 세 번째 디코더를 만들지 않는다. 최초 열기, 앞 그림과 복구 경로의 `open`에 뷰의 실제 `ViewOwner`를 전달해 디코더가 세대를 확인하게 한다. 글자 paint 전용 프레임에는 `text-inks.ts`가 사용하는 별도 소유자를 전달한다. 패킷 안의 세대 값을 정답으로 쓰지 않는다.
- Ganesh의 [`replay.ts`](Urivf/engine/skia-web/src/replay.ts), [`scene-effects.ts`](Urivf/engine/skia-web/src/scene-effects.ts), [`variable-blur.ts`](Urivf/engine/skia-web/src/variable-blur.ts)를 대조한다. 레이어 범위, 좌표 계산, 흐림 단계처럼 양쪽이 쓰는 순수 계산과 셰이더 원문을 공유한다. 지금 Rust에서 `include_str!`로 읽는 [SkSL 원문](Urivf/engine/skia-web/assets/shaders)은 빌드 입력에 포함해 Graphite 단독 설치에도 들어가게 한다. CanvasKit 타입, Embind 객체, WebGL 상태를 Graphite로 가져오지 않는다. 공용 코드로 옮길 때에는 두 제품 경로에서 실제로 호출한다.

<a id="w71"></a>

## w7.1. npm 공급과 첫 프레임

### 고정할 입력

[0.3.0 npm 배포본](https://registry.npmjs.org/skia-wasm/-/skia-wasm-0.3.0.tgz)의 무결성 값을 레지스트리와 대조하고 압축을 풀어 메모리에서 읽었다. 다음 값은 그 안의 `dist/lib` 파일 기준이다. 아래 세 파일의 합계는 6,800,961바이트다. 앱의 어댑터, 이미지 코덱과 압축 전송량은 별도로 잰다.

| 원본 | 바이트 | SHA-256 |
| --- | ---: | --- |
| `index.js` | 75,314 | `b33de410e3454847603537a18ade13663b7375933605702b760d0ca6e2328aba` |
| `skia-wasm.js` | 139,024 | `fecccfd28dcb1d0e58ddc825dd14ccccec57a82e838ef21b151ce26796a091a0` |
| `skia-wasm.wasm` | 6,586,623 | `75fa756c365c91ce3c738cf93093f317ea1bf55ee7cd407c79cb5e77a8198de2` |

1. [`@urivf/graphite-web`](Urivf/engine/graphite-web/package.json)의 빌드 의존성에 `skia-wasm`을 정확히 `0.3.0`으로 넣고 루트 lockfile을 갱신한다. 배포할 때에는 세 파일을 원본 그대로 `runtime/`에 넣는다. 앱의 설치본에는 이 파일을 포함한 Urivf 패키지 한 벌만 필요하다. 외부에 공개하는 선언 파일에 업스트림 타입을 노출하지 않는다.
2. [`build-graphite.mjs`](Urivf/eng/build-graphite.mjs)를 패키지 조립과 검증으로 바꾼다. 빌드 입력에 버전과 위 해시를 고정한다. 설치된 파일을 읽어서 새 해시를 무조건 신뢰하지 않는다. 고지가 빠지거나 파일이 다르면 공급을 중단한다. npm의 `LICENSE.md`, `dist/lib/THIRD_PARTY_LICENSES.txt`(Skia와 Dawn), 실제 사용하는 의존성의 고지를 묶고 기존 WASI용 고지는 정리한다.
3. `@urivf/graphite-web/runtime/manifest.json`과 앱의 `runtime/graphite/` 위치는 유지한다. 새 스키마는 `urivf.graphite/v2`, 로더 ABI와 `nativeAbi.graphite`는 2로 한다. `engine.skiaWasm`에 `0.3.0`을 넣고 `m158b`는 출처 정보로 따로 기록한다. 기존 숫자 버전 검사를 느슨하게 하지 않는다. 위 세 파일과 w7.4의 코덱 파일을 이름과 해시로 식별한다. w7.1의 세 파일로 첫 화면을 연결하고 w7.4에서 다섯 파일로 완성한 뒤 v2를 배포한다. `wireAbi` 10, `frameWireVersion` 11, `webFrameWireVersion` 2는 바뀌지 않는다.
4. [`providers.ts`](Urivf/sdk/src/runtime/providers.ts)의 버전·필수 파일·제약, [공급 계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs), [로더](Urivf/engine/graphite-web/src/loader.ts)와 테스트를 함께 바꾼다. [생성기](Urivf/eng/generate-providers.mjs)로 provider와 스키마를 갱신한다. v1 파일과 섞이면 `manifest`에서 실패한다. 기존 결과 폴더에 파일을 덧씌우지 않는다.

### 로더와 첫 화면

- [`engine-module.ts`](Urivf/src/hosting/engine-module.ts)의 파일 목록 2개 가정과 `module_or_path` 초기화를 분리한다. 해시, 크기, 경로, 리디렉션 거절과 동일 런타임 중복 시작 방지는 재사용한다. femtovg는 현재의 두 파일과 wasm-bindgen 초기화를 그대로 쓴다. Graphite는 검증된 바이트를 이름으로 찾아 두 JS 모듈을 로드한다.
- [Emscripten 팩터리](https://github.com/wcandillon/skia-wasm/blob/v0.3.0/src/ts/module.ts)에 `wasmBinary`를 넘긴다. 0.3.0 글루는 바이트가 있어도 Wasm URL을 계산한다. `blob:`에 상대 URL을 붙이지 않도록 `locateFile`도 앱의 검증된 파일 URL로 지정한다. `Skia.init`에는 같은 모듈을 반환하는 팩터리를 준다. 기본 동적 import와 중복 fetch를 피하고 임시 URL은 `finally`에서 해제한다.
- 예전 WASI 모듈의 tail call·`exnref` 사전 검사는 제거한다. 새 모듈의 컴파일 실패와 WebGPU 미지원, 어댑터·장치·표면 오류를 분리한다. 브라우저 최저 버전은 새 배포물에서 확인한 범위만 적는다.
- **첫 화면은 SDK로 그린다.** `graphite-webgpu`만 선언한 Windows Tauri 앱에서 WebView2 뷰를 열고 `clear`, 반투명 사각형, RGBA 색상표를 `stage → present → poll`까지 보낸다. DPR 1과 2에서 색과 위치, 요청 파일, 실제 WebGPU 제출을 확인한다. `index.js` 예제만 실행한 결과로 완료 처리하지 않는다.

<a id="w72"></a>

## w7.2. 장치와 표면, 프레임의 수명

[업스트림 Context](https://github.com/wcandillon/skia-wasm/blob/v0.3.0/src/cpp/context.cpp)는 Wasm 인스턴스마다 하나다. 이미 초기화한 인스턴스에 두 번째 장치를 넣을 수 없다. [SDK의 뷰 저장소](Urivf/sdk/src/backends/browser/engine/resources.ts)는 화면이 열리기 전에 생기고 장치를 잃어도 남는다. 이 두 수명을 분리한다.

| 소유 범위 | 보유하는 것 | 수명 관리 |
| --- | --- | --- |
| 페이지의 런타임 | 검증한 파일과 팩터리, 현재 모듈과 초기화 중인 Promise | 로드 실패 시 같은 실패를 영구 보관하지 않는다. 다른 해시의 모듈과 객체를 섞지 않는다. |
| 뷰 | 폰트 바이트와 순서, 문단 입력과 너비, 이미지 픽셀, 그림과 캡처 재생에 필요한 참조 | 뷰 또는 마지막 참조가 사라질 때. 다른 뷰의 폰트와 ID를 공유하지 않는다. |
| 장치 세대 | `GPUDevice`, queue, Graphite Context·Recorder, 파이프라인과 그 세대의 객체 | 장치 유실 때 전부 무효화한다. 새 모듈과 장치로 살아 있는 뷰의 자원을 다시 만든다. |
| 표면 | 캔버스 설정, 대상 크기, 명령 계획, 보류 중인 프레임과 임시 텍스처 | 닫히거나 교체된 표면으로 완료 콜백을 보내지 않는다. 같은 장치의 다른 표면은 계속 그린다. |

1. 런타임을 열 때 Wasm 팩터리로 CPU에서 쓸 수 있는 모듈을 시작한다. 첫 `open`에서만 어댑터와 장치를 요청하고 `Skia.init({ device, module: () => Promise.resolve(instance) })`를 한 번 호출한다. 동시에 여는 주 화면과 앞 그림도 한 번만 초기화한다. 같은 장치의 캔버스는 한 Recorder에 순서대로 기록·제출하고 다른 표면의 미제출 기록을 섞지 않는다.
2. `openResources()`는 동기다. 장치를 열기 전에는 Context를 읽지 않는 경로·폰트·조판 함수만 부른다. `Skia.init`을 호출해야 만드는 이미지·효과는 원본과 그리기 설명을 보관했다가 표면의 자원을 만들 때 연결한다. 장치 유실 시 이전 포인터를 새 인스턴스에 넘기지 않는다. 비동기 복구 중에도 조판 질의를 처리하고, 새 세대가 준비되면 참조 중인 논리 ID를 다시 연결한다.
3. `stage`에서 헤더, 크기, 소유자, 자원 종류·세대, 명령, 프로그램 입력, 저장과 복원의 균형을 확인한다. 이전 계획을 먼저 비운다. 거절 가능한 작업은 `getCurrentTexture()` 전에 마친다. `discard`와 자원 해제 때 계획이 붙잡은 임시 객체도 놓는다. 분할 화면은 모든 표면이 준비된 뒤에만 `present`한다.
4. `present`에서만 대상 텍스처에 그린다. SDK가 정한 물리 크기와 배율을 써서 `pixelRatio`가 중복 적용되지 않게 한다. 마지막 제출 뒤 `queue.onSubmittedWorkDone()`으로 완료된 번호를 모으고 `poll`은 한 번만 돌려준다. `sk.tick()`은 Graphite 내부 작업을 정리한다. `flush()`의 반환이나 `tick()` 전체 상태를 개별 프레임 완료로 세지 않는다.
5. 미완료 2건, 완료 제한 5초와 60초 내 복구 한도 3회를 유지한다. `device.lost`, 비동기 검증 오류, 캔버스 크기 변경, 제출 직후 숨김·종료, 일부 표면만 제출된 실패를 구분한다. 이미 제출한 프레임은 완료 또는 안전한 폐기까지 GPU 참조를 유지한다. `EngineDisplay`와 런타임이 같은 lease를 각각 반환하지 않는다. 닫은 뒤 rAF가 없어도 정리한다.

**먼저 확인할 중간 제출.** [`Surface.getCanvas()`](https://github.com/wcandillon/skia-wasm/blob/v0.3.0/src/ts/skia.ts)는 `flush()` 다음 호출에서 [텍스처를 지운다](https://github.com/wcandillon/skia-wasm/blob/v0.3.0/src/cpp/canvas.cpp). 배경을 그리고 `flush → getCanvas`를 반복하면 WGSL 앞의 그림을 잃는다. 한 텍스처에 배경, 배경을 읽는 효과, 앞 글자 순으로 그려 [w7.5](#w75)의 제출 방법을 먼저 확정한다. 배경 바깥의 투명도, 클립과 변환이 유지되어야 한다.

<a id="w73"></a>

## w7.3. 글자와 위젯 테스트

[기존 조판 입력](Urivf/sdk/src/backends/browser/engine/text-spec.ts)과 [글자 paint](Urivf/sdk/src/backends/browser/graphite/text-inks.ts)를 그대로 받는다. 업스트림의 [공개 TypeScript API](https://github.com/wcandillon/skia-wasm/blob/v0.3.0/src/ts/text.ts)에는 빠진 기능이 있지만 npm 배포본에는 [RN용 문단 함수](https://github.com/wcandillon/skia-wasm/blob/v0.3.0/src/cpp/rn_paragraph.cpp)도 들어 있다. 이 함수는 Wasm의 C export이며 React Native 설치가 필요 없다.

**버전에 묶인 코드는 `graphite-web/src`의 어댑터에 모은다.** 공개 API로 가능한 그리기는 그대로 호출한다. 직접 쓰는 `_sk_*` 함수 목록, 인수·반환 타입, 참조 소유권, 오류 처리와 해제를 한곳에서 관리한다. 시작할 때 필요한 함수가 없으면 이름과 버전을 담아 `module`로 실패한다. 포인터 0, 메모리 성장으로 교체된 typed array, 다음 호출이 덮어쓰는 결과 버퍼를 처리한다. `_sk_unref`, 전용 delete, `dispose()`의 대상이 다르므로 이중 해제를 검사한다.

| 현행 동작 | 구현 방법과 확인할 차이 |
| --- | --- |
| 폰트와 대체 글꼴 | 뷰의 폰트 집합마다 `_sk_typeface_font_provider_*`로 별도 provider를 만든다. 폰트 64개·파일당 16 MiB 한도와 등록 순서, 가족명, WOFF·WOFF2 입력, 누락 글리프 알림과 폰트 추가 후 재조판을 본다. 전역 등록 하나로 뷰를 합치지 않는다. |
| 문단과 인라인 위젯 | `_sk_rn_paragraph_builder_*` 계열로 스타일, strut, locale, 가변 글꼴, 글자 간격, 그림자, 전경·배경 paint와 placeholder를 넣는다. 같은 계열의 layout, metrics, paint와 delete를 짝지어 쓴다. 기본 `Paragraph`와 RN 문단의 포인터 타입을 섞지 않는다. |
| 위치와 선택 | `position_at`은 위치만 주고 범위 상자는 tight로 고정된다. 줄 정보, placeholder 상자, `visit`의 글리프 위치와 클러스터를 조합해 줄 경계의 affinity, RTL, 넓은 선택 상자와 말줄임표를 계산한다. SDK의 [grapheme 경계](Urivf/src/foundation/grapheme-boundaries.ts)와 UTF-8 바이트 ↔ UTF-16 위치표를 사용한다. `visit_fonts`가 넘긴 폰트도 해제한다. |
| 단어와 줄바꿈 | 기존 ICU와 새 libgrapheme의 차이를 분리한다. 단어 경계는 `Intl.Segmenter`의 word 결과를 후보로 삼아 기존 편집 질의와 비교한다. 줄바꿈·합자·부드러운 하이픈·끝 공백·빈 줄·말줄임에서 같은 문단의 실제 배치와 커서가 맞아야 한다. |
| GPU 없는 조판 | [`widget-test`](packages/widget-test/index.js)와 [Node 런타임](Urivf/tests/engine-node-runtime.mjs)의 wasm-bindgen 전용 시작 코드를 나눈다. 검증된 npm Wasm을 CPU 모드로 열어 표면 없이 경로, 폰트, 문단과 이미지 질의를 처리한다. GPU 효과가 있는 글자도 조판에 필요한 값과 실제 그릴 자원을 분리한다. |

**완료 기준.** [`graphite-text.test.mjs`](Urivf/tests/graphite-text.test.mjs)와 [`engine-text.test.mjs`](Urivf/tests/engine-text.test.mjs)에 한글 조합 중 선택, 영문 합자, 히브리어 혼합, ZWJ 이모지, 줄 경계 양쪽과 인라인 위젯을 넣는다. 좌표 → UTF-16 위치 → 선택 상자와 실제 그린 픽셀을 대조한다. 기존 `fi`와 말줄임표 예외도 다시 확인한다. 근거 없이 항상 같은 방향·빈 범위·기본 폰트를 반환하거나 비교 허용치를 넓히지 않는다. 누락된 API를 배포본에서 구현할 수 없으면 실패 입력과 필요한 export를 기록하고 해당 단계는 미완료로 둔다.

<a id="w74"></a>

## w7.4. 이미지와 경로, 그림과 캡처

**이미지 코덱은 별도로 유지한다.** [`sk_image_decode`](https://github.com/wcandillon/skia-wasm/blob/v0.3.0/src/cpp/api.cpp)는 디코딩 뒤 사용 중인 Recorder의 GPU 이미지로 만든다. [`EngineResources`](Urivf/src/hosting/engine-module.ts)의 동기 에셋 디코드, 픽셀·PNG 반환, 애니메이션 프레임과 장치 유실 뒤 재업로드에 필요한 CPU 픽셀을 이 함수 하나로 얻을 수 없다.

1. [femtovg의 `codec.rs`](Urivf/engine/femtovg-web/rust/codec.rs)에서 `image`와 `moxcms`에 의존하는 부분을 공용 크레이트로 분리한다. femtovg는 같은 코드를 계속 링크한다. Graphite는 뷰 저장소에서 호출하는 작은 wasm-bindgen 진입점으로 `image-codec.mjs`와 `image-codec.wasm`을 만든다. SDK 패키지를 만들 때 기존 `wasm32-unknown-unknown` 도구로 한 번 빌드하고 배포물에 포함한다. Skia, wgpu, femtovg 렌더러와 WASI SDK가 따라오지 않는지 의존성을 확인한다. 앱 설치와 실행에는 Rust가 필요 없다.
2. `decodeImage`, `openCodec`, `nextFrame`, `addImage`, `imagePixels`와 PNG 인코딩을 연결한다. PNG·JPEG·GIF·WebP·BMP·ICO, 애니메이션 지연과 반복, EXIF 방향, ICC, premultiplied sRGB, 투명 가장자리와 [목표 크기 디코딩](Urivf/tests/webp-resize.test.mjs)을 비교한다. SDK의 기존 브라우저 디코더 선택과 캐시를 유지한다. 뷰당 이미지 1,024개·256 MiB와 기존 입력 크기 제한을 지킨다.
3. `queue.writeTexture`로 필요한 이미지부터 올리고 `sk.texture`로 그린다. 그림이나 문단이 보유한 이미지가 원본 폐기 뒤에도 유효해야 한다. 경로 생성과 `contains`는 동일한 명령, 채움 규칙, 곡선과 모서리 값을 사용한다. 장치 없이도 경로 질의가 가능해야 한다.
4. [`EnginePictureFrames`](Urivf/sdk/src/backends/browser/engine/pictures.ts)의 등록 시점에 그림을 해석한다. 바뀌지 않은 그림은 매 프레임 디코딩하지 않는다. 대상 배경과 무관한 그림은 `pictureRecorder`로 기록할 수 있다. 배경 읽기·WGSL·현재 배율에 의존하는 부분은 재생할 명령으로 남긴다. 그림 ID와 세대, 중첩 깊이 32, 펼친 레코드 1,048,576개와 그림 96 MiB 한도를 적용한다.
5. `renderImage`는 별도 텍스처에 그린다. 캡처 안의 캡처와 원본 폐기 뒤 재생에는 CPU 읽기가 없어야 한다. `readImage`는 요청한 때에만 비동기로 읽고 RGBA 순서, 행 정렬과 알파를 맞춘다. 플랫폼 뷰가 동기 픽셀을 요구하는 `drawNow`는 기존처럼 별도 OffscreenCanvas에 해당 영역만 그려 복사한다. 표시 중인 캔버스를 건드리지 않는다.

**완료 기준.** 장치 유실 전후의 이미지와 중첩 캡처, 투명 픽셀, 회전한 경로와 애니메이션이 같다. 재사용 시 업로드 횟수가 늘지 않고, 캡처 읽기 도중 닫아도 Promise가 끝나며 보류한 자원이 해제된다. Graphite 단독 앱에서 femtovg 패키지를 설치하거나 시작하지 않는다.

<a id="w75"></a>

## w7.5. 명령과 효과

[`support.ts`](Urivf/sdk/src/backends/browser/graphite/support.ts)의 각 항목을 `stage`와 그리기 구현에 대응시킨다. 현재 지원하는 경우를 새로 `partial`이나 `refused`로 내려서 끝내지 않는다. 명령 종류, 효과, 중첩 그림의 경로와 프로필이 실패 정보에 들어가야 한다.

| 항목 | 할 일 |
| --- | --- |
| 도형과 클립 | 좌표와 행렬 순서, 모서리별 반경, 타원·경로, 차집합 클립, 선 끝과 이음, 블렌드, 안티앨리어싱과 중첩 save/restore를 맞춘다. |
| 이미지와 그림자 | 샘플링 품질과 중심 영역을 보존한다. 공개 함수로 부족한 nine-patch에는 `_sk_canvas_draw_image_nine`을 쓴다. `drawShadow`에 해당하는 export는 확인되지 않았다. 방향광과 ambient·spot 색, 가림 여부와 외곽선은 [기존 명령](Urivf/engine/graphite-web/rust/scene.rs#L867)과 [그림자 계산](Urivf/engine/femtovg-web/rust/shadow.rs)을 대조해 구현하고, 곡선과 투명한 도형을 따로 비교한다. |
| 레이어와 필터 | `saveLayer`, `saveBackdropFilter`의 읽기 범위와 패딩, 색·행렬·팽창·침식·합성, bounded blur와 Variable Blur의 배율·단계·타일 모드를 보존한다. 배경을 읽는 필터는 대상의 변경 전 내용을 읽는다. |
| SkSL | [효과 인코더](Urivf/src/ui/paint-effects-wire.ts)의 선택을 따른다. SkSL 원문이 있고 바이트 입력이 필요 없으면 `sk.effect`로 컴파일한다. uniform 이름·타입·오프셋·배열과 자식 shader 순서를 검증하고 효과 객체를 장치 세대별로 재사용한다. |
| WGSL | WGSL 전용 또는 `gpuInput`이 있는 프로그램은 [기존 패스](Urivf/engine/graphite-web/rust/passes.rs)처럼 처리한다. 프로그램 ID에서 `decodeWebFrame`이 요구하는 `{ source, gpu }`를 복원한다. `EngineDisplay`가 `registerProgram`에 원본 GPU 설명도 넘기게 해 프레임마다 JSON을 다시 만들지 않는다. `std140`에서 WGSL로 옮기는 `spans`, float 오프셋, 시간과 해상도 배율을 유지한다. |

### 한 프레임에서 Skia와 WGSL을 함께 쓰는 방법

1. [`sk_surface_from_texture`](https://github.com/wcandillon/skia-wasm/blob/v0.3.0/src/cpp/rn_surface.cpp)로 대상 텍스처를 감싸고 [`sk_offscreen_canvas`](https://github.com/wcandillon/skia-wasm/blob/v0.3.0/src/cpp/canvas.cpp)로 캔버스를 얻는다. 최초 그리기에서만 필요한 범위를 지운다. 대상은 용도에 맞게 `RENDER_ATTACHMENT`, `TEXTURE_BINDING`과 복사 플래그를 갖춘다.
2. [`Painter::program`](Urivf/engine/graphite-web/rust/painter.rs#L585)처럼 지금까지의 그림을 읽는 효과 직전에 `_sk_submit()`으로 기록을 제출한다. 표면과 캔버스는 보존한다. 변환과 잘린 영역에 맞춰 별도 입력 텍스처에 담는다. 같은 패스에서 쓰는 텍스처를 동시에 샘플링하지 않는다.
3. 같은 `device.queue`에서 WGSL을 실행한다. 그룹 0의 0·1·2는 입력 텍스처, sampler, 프레임 정보이고 그룹 1의 0은 매개변수다. 프로그램이 쓰는 항목만 바인딩한다. 출력은 `sk.texture`로 감싸 원래 좌표계에서 합성한다. 중간에 큐 완료나 CPU 읽기를 기다리지 않는다.
4. 마지막 그림을 제출하고 완료 시점까지 참조를 보유한다. 텍스처 형식, 크기와 용도가 맞는 임시 자원만 다시 사용한다. 예외가 나도 대상과 이미지의 참조를 각각 한 번만 놓는다. 중간 제출에서 열린 레이어의 내용이 유지되지 않는 경우 해당 레이어를 먼저 독립 표면에 기록해 같은 순서로 합성한다.

**완료 기준.** SkSL만 있는 장면, WGSL만 있는 장면, 두 종류가 섞인 회전·클립·중첩 레이어를 비교한다. WebGL2 전용 효과, 기존에 거절하던 레이어·글자 paint의 WGSL 전용 셰이더, 잘못된 uniform과 사라진 자원을 보낸 뒤에도 직전 화면이 남아야 한다. 비동기 GPU 오류는 `takeFault`로 관찰하고 초기 검증 실패와 구분한다.

<a id="w76"></a>

## w7.6. 공급과 비교, 교체 마무리

### 설치와 배포

- [`build-packages.mjs`](Urivf/eng/build-packages.mjs), [`build-sdk.mjs`](Urivf/eng/build-sdk.mjs), [`prepare-sample.mjs`](Urivf/eng/prepare-sample.mjs), `prepack`이 같은 조립 함수를 사용하게 한다. 빌드 없이 공급할 때도 버전·입력과 출력 해시를 확인한다. `@urivf/graphite-web`은 `0.2.0`으로 올리고 SDK·widget-test의 선택적 peer, CLI 템플릿, 네 샘플과 lockfile을 맞춘다. 앱 개발자는 프로필 선언 외에 Wasm 복사나 URL 설정을 하지 않는다.
- [CLI 공급](Urivf/sdk/tooling/cli/src/supply-runner.mjs), [Vite 게시](Urivf/sdk/tooling/vite/src/runner.mjs), [릴리스 검사](Urivf/sdk/tooling/vite/src/release.mjs)와 [서비스 워커](Urivf/sdk/tooling/vite/tests/service-worker.test.mjs)에서 새 파일 전체를 처리한다. 설치된 패키지에서만 파일을 읽고 개발 서버와 릴리스가 같은 파일을 제공한다. 루트·하위 URL, Tauri 로컬 자산, 오프라인 재방문, 이전 버전에서 업데이트를 확인한다.
- `graphite-webgpu` 단독, Ganesh와 동시 선언해 각 프로필을 먼저 둔 경우, Graphite를 뺀 경우를 확인한다. 기본 프로필만 먼저 캐시하고 다른 프로필은 첫 사용 뒤에 오프라인으로 연다. Graphite를 뺀 새 빌드에는 Graphite 패키지·청크·런타임과 고지가 남지 않아야 한다. 설치와 실행에서의 요청을 구분한다.
- [`render-backends`](Urivf/tests/render-backends.browser.mjs)의 `wgpu BrowserWebGpu` 문자열과 파일 이름, [표면 검사](Urivf/tests/femtovg-surfaces.page.mjs)의 마지막 Wasm 메모리 하나를 보는 가정을 고친다. 실제 WebGPU 장치·표면·제출과 픽셀을 검사하고 Skia와 코덱 메모리를 따로 센다. 측정할 수 없는 내부 수치를 0으로 보고하지 않는다.

### 화면과 성능을 판단할 기준

[work6b의 PC 홈](history/26/12/29/work6b-summary.md#결과)에서 그린 프레임당 메인 스레드 시간은 기존 Graphite 3.91 ms, Ganesh 2.90 ms였고 그린 프레임 비율은 97.7%, 99.8%였다. 이 값은 당시 기록이다. 새 패키지의 [storage buffer와 immediates](https://wcandillon.github.io/skia-wasm/docs/performance/)가 [바인드 그룹 생성 비용](history/26/12/29/work6b-summary.md#바인드-그룹-생성-비용)을 줄일 가능성이 있다. 반면 기존의 [`fRequireOrderedRecordings`](Urivf/engine/graphite-web/rust/gpu.rs#L392)는 새 [Context 초기화](https://github.com/wcandillon/skia-wasm/blob/v0.3.0/src/cpp/context.cpp)에서 명시하지 않는다. 글리프를 매 프레임 다시 올리는지는 따로 측정한다.

| 확인할 것 | 방법과 판정 |
| --- | --- |
| 공급 비용 | 깨끗한 패키지 빌드, 일반 `cleanup` 뒤, 같은 입력 재빌드를 구분한다. Skia 소스 컴파일, WASI SDK 다운로드, 로컬 Skia 아카이브 조회가 모두 0이어야 한다. npm 설치, 코덱 빌드, 패키지 조립과 앱 빌드 시간을 구분한다. |
| 화면과 입력 | [work5 화면 비교](history/26/12/28/work5-summary.md#화면-비교)와 같은 그룹, 네 샘플, DPR 1·1.25·2에서 픽셀 차이와 빠진 명령을 확인한다. 글자·그림자·효과의 새 차이는 원인과 영향 범위를 적는다. 기존 허용치를 바꾸어 통과시키지 않는다. |
| 프레임 | Windows Chromium에서 Cupertino 홈, Variable Blur, Testbed 3을 1280×800, DPR 2로 각 4초씩 3회 번갈아 재고 중앙값을 쓴다. 같은 실행의 Ganesh와 비교한다. 교체 직전 실행 가능한 기존 Graphite가 있으면 해당 장면의 웹 출력만 임시로 두고 `--against`로 대조한다. 과거 수치와 당일 측정을 구분한다. |
| 비용의 원인 | 그린 장수/rAF, 메인 스레드 ms/그린 프레임, 긴 프레임과 큐 완료 p50·p95를 나눠 적는다. 호출 수는 별도 실행으로 `createBindGroup`, draw, pass, submit, R8 업로드, `mapAsync`와 프레임 디코딩 비용을 본다. 시작 시간, 전체 런타임 raw·gzip 크기와 두 Wasm의 메모리도 비교한다. |
| 실제 호스트 | Windows Tauri WebView2에서 프로필 선택, 팝업, DOM과 네이티브 앞 그림, 숨김·복구를 본다. 최종 Chromium 비교와 다른 호스트의 결과는 Windows 앱과 구분해 실제로 확인한 조합만 기록한다. |

[work6b의 성능 목표](history/26/12/29/work6b-summary.md#결과)인 Ganesh 대비 메인 스레드 시간 +20% 이내, 그린 비율 차이 1%p 이내는 별도 판정한다. 공급 개선, 기능 동등성, 성능 목표 달성을 각각 보고한다. 성능 회귀는 어느 장면에서 무엇이 늘었는지 먼저 좁힌다. 업스트림의 벤치마크를 Urivf의 개선 수치로 쓰지 않는다.

### 제거할 것

단독 설치와 기존 기능을 확인한 뒤 `Urivf/engine/graphite-web`의 기존 `rust/`, `Cargo.toml`·`Cargo.lock`, Graphite 전용 [WASI 설치기](Urivf/eng/wasi-sdk.mjs)와 [아카이브 관리](Urivf/eng/skia-binaries.mjs), [관련 테스트](Urivf/tests/skia-binaries.test.mjs)와 [cleanup 항목](cleanup-plan-all.mjs#L336)을 정리한다. 코덱에는 독립된 공용 입력만 남긴다. [측정 도구](Urivf/eng/named-runtime.mjs)에서 Graphite의 Cargo 출력에 의존하는 경로만 제거한다. femtovg의 `frame-wire`, 공용 wasm-bindgen 도구와 네이티브 Skia 공급을 보존한다. 사용자 캐시나 외부 `WASI_SDK_PATH`를 일괄 삭제하지 않는다.

[엔진 개요](Urivf/engine/README.md), [패키지 안내](Urivf/engine/graphite-web/README.ko.md), CLI와 루트 안내의 한영 문서를 갱신한다. 기존 작업 문서는 당시의 결과로 남긴다. 마지막에 새 앱을 공급해 현재 코드가 이전 캐시와 옛 파일 이름에 기대지 않는지 확인한다.

<a id="검증"></a>

## 검증

아래 명령은 저장소 루트의 PowerShell에서 실행한다. 테스트별 제한 시간은 20분이며 실행 도구에도 명령당 1,200,000 ms를 지정한다. 반복은 기본 3회로 하고 차이가 흔들리는 항목만 늘린다. 비교용 임시 폴더와 실행한 프로세스는 성공·실패·중단 모두 `finally`에서 정리한다. 수치와 미확인 항목은 이 문서에 요약한다.

### 작업 중 Windows 앱 확인

코드와 호출 경로를 먼저 검토하고 변경한 장면만 실행한다. w7.1의 Graphite 단독 앱과 별개로, 샘플을 확인할 때는 [배포 도구](helpers/deploy-helper/deploy.mjs)로 해당 앱 하나를 빌드하고 실행한다.

```powershell
npm run deploy "--" --target windows --app Testbed3 --mode release --profile graphite-webgpu
```

장면에 따라 `--app`을 `Cupertino2` 또는 `ShallowWater`로 바꾼다. Ganesh와 비교할 때는 같은 Windows 명령에서 `--profile`만 `ganesh-webgl2`로 바꾼다. 실제 창에서 선택된 렌더러와 실행 모드(Graphite는 `direct`)를 확인한다. 빌드만 성공했거나 WebView2에서 WebGPU를 열지 못했다면 해당 화면은 미확인으로 남긴다.

### 빌드와 단위 검사

작업 중에는 변경한 부분에 해당하는 검사만 실행한다. GPU 없는 Node 조판 등은 Windows 앱 실행과 구분해 기록한다.

```powershell
npm run build:sdk
npm run build --workspace @urivf/graphite-web
node --test --test-timeout=1200000 Urivf/tests/render-profiles.test.mjs Urivf/tests/render-supply.test.mjs Urivf/tests/render-import-boundary.test.mjs Urivf/sdk/tooling/vite/tests/service-worker.test.mjs
node --test --test-timeout=1200000 Urivf/tests/engine-display.test.mjs Urivf/tests/graphite-text.test.mjs Urivf/tests/engine-text.test.mjs Urivf/tests/webp-resize.test.mjs
```

### w7.6 최종 Web 회귀 검사

Windows 앱 확인을 마친 뒤 [Web 전용 BackdropOpacity](sample/urivf-backdrop-opacity-app/package.json)를 포함한 네 샘플과 기존 Chromium 성능 기준을 비교한다. 아래 결과로 Windows 앱 확인을 대신하지 않는다.

```powershell
node Urivf/tests/femtovg-surfaces.browser.mjs --renderer graphite
node Urivf/tests/femtovg-ganesh.browser.mjs --renderer graphite --scales 1,1.25,2
node Urivf/tests/render-backends.browser.mjs

npm run build "--" --app sample/urivf-cupertino-app-2 --target web --mode release
npm run build "--" --app sample/urivf-testbed-app-3 --target web --mode release
npm run build "--" --app sample/urivf-backdrop-opacity-app --target web --mode release
npm run build "--" --app sample/urivf-shallow-water-app --target web --mode release
$profiles = "ganesh-webgl2,graphite-webgpu"
foreach ($suite in "paths", "panels", "testbed", "cupertino", "effects", "screen") {
  node Urivf/tests/femtovg-apps.browser.mjs $suite --profiles $profiles
}
foreach ($scene in "home", "blur", "testbed") {
  node Urivf/tests/femtovg-apps.browser.mjs frames $scene --profiles $profiles --runs 3
  node Urivf/tests/femtovg-apps.browser.mjs gpu $scene --profiles $profiles --targets
}
```

여기에 새 어댑터의 export·해제·장치 복구 검사, 코덱 단위 테스트, Graphite만 설치한 앱의 `widget-test`와 실제 배포 검사를 추가한다. 기존 테스트에서 Graphite가 `skip`된 경우 통과로 세지 않는다.

<a id="진행-상태"></a>

## 진행 상태

| 단계 | 상태 | 남은 확인 |
| --- | --- | --- |
| 기획 | 완료 | `b6185be`의 SDK·엔진·공급 코드와 npm 0.3.0 배포 파일·타입·업스트림 소스를 대조했다. |
| w7.1 | 미착수 | 버전 고정, 새 매니페스트, Windows WebView2에서 SDK 첫 화면 |
| w7.2 | 미착수 | 제출과 반환, 다중 뷰, 장치 복구 |
| w7.3 | 미착수 | 글자 그리기·편집, GPU 없는 조판 |
| w7.4 | 미착수 | 이미지 코덱과 경로, 그림·캡처 수명 |
| w7.5 | 미착수 | 명령과 효과, 중간 제출의 픽셀 |
| w7.6 | 미착수 | 독립 설치, 호스트별 비교, 기존 구현 정리 |

**다음 작업은 w7.1이다.** 이번 기획에서는 npm 의존성, 엔진과 SDK를 변경하지 않았다. 새 런타임으로 빌드하거나 화면·성능을 측정한 결과는 아직 없다.
