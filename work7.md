# work7. Graphite를 npm의 skia-wasm으로 교체하기

2026-12-30 KST · UrivfLab `main` · 검토 기준 `b6185be` · **w7.6까지 구현·검증 · 성능 목표는 Cupertino 홈에서 미달** · [진행 상태](#진행-상태) · [기존 Graphite](history/26/12/28/work5-summary.md#결과) · [성능과 바이너리 공급](history/26/12/29/work6b-summary.md#결과)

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
| w7.1 | 완료 | [결과](#w71-결과). 글자와 그림자가 있는 화면은 w7.3·w7.5까지 실패한다. |
| w7.2 | 완료 | [결과](#w72-결과). 정지 화면의 장치 유실은 다음 프레임에서야 복구된다(SDK의 기존 동작). |
| w7.3 | 완료 | [결과](#w73-결과). WOFF2는 w7.4의 코덱 모듈이 풀어 읽는다. |
| w7.4 | 완료 | [결과](#w74-결과). Windows 앱의 글자와 이미지는 그림자(w7.5)가 있어야 Testbed3 화면으로 볼 수 있다. |
| w7.5 | 완료 | [결과](#w75-결과). 오목한 다각형과 원근 변환의 그림자는 흐림으로 그린다. 회전한 WGSL 효과는 가장자리 픽셀이 SkSL과 다르다. |
| w7.6 | 완료 | [결과](#w76-결과). Cupertino 홈은 성능 목표에 미달한다(교체 전에도 미달). 양쪽 맞춤 줄의 끝과 폭의 0.01 반올림은 배포본에 export가 없어 남았다. Android와 다른 브라우저는 확인하지 않았다. |

**여섯 단계를 마쳤다.** 남은 것은 [w7.6 결과](#w76-결과)의 "계획과 다른 것"과 "아직 확인하지 않은 것"이다. 변경은 아직 커밋하지 않았다.

<a id="w71-결과"></a>

### w7.1 결과

2026-12-29에 Windows 11(Radeon 780M), Node 26.15.1에서 확인했다.

| 항목 | 결과 |
| --- | --- |
| 공급 | `skia-wasm` `0.3.0`을 `@urivf/graphite-web`의 `devDependencies`에 고정했다. 설치본 세 파일의 크기와 SHA-256이 위 표와 같다. [`build-graphite.mjs`](Urivf/eng/build-graphite.mjs)는 컴파일 없이 0.15초에 `runtime/`을 만들고 다시 실행하면 검증된 결과를 재사용한다. |
| 매니페스트 | `urivf.graphite/v2`, ABI 2, `engine.skiaWasm` `0.3.0`, `origin` `{ package: "skia-wasm", skia: "m158b" }`, 세 파일. 버전·출처·해시는 [공급 계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs)에 고정했고 빌드와 앱 공급이 같은 값으로 검사한다. |
| 고지 | `THIRD_PARTY_LICENSES.txt` 140,874바이트. npm의 `LICENSE.md`와 Skia·Dawn 고지에 skcms, FreeType, HarfBuzz, libgrapheme, ICU, Expat, libjpeg-turbo, libpng, libwebp, Wuffs, zlib, Emscripten과 emdawnwebgpu, musl, libc++, libc++abi, compiler-rt를 더했다. WASI 고지 네 개는 삭제했다. |
| 단위 검사 | `render-profiles`, `render-supply`, `render-import-boundary`, `service-worker` 40개 통과, skip 없음. v1 매니페스트와 v1·v2 혼합은 파일을 요청하기 전에 `manifest`에서 실패한다. |
| Windows 앱 첫 화면 | `graphite-webgpu`만 선언한 임시 Tauri 앱(`temp/work7-first-frame-app`)을 WebView2(Edge 159.0.4402.78)에서 열었다. DPR 2(640×480 창, 백킹 1280×960)와 `--force-device-scale-factor=1`의 DPR 1(1280×960, 백킹 같음)에서 배경, 반투명 사각형과 경계, 2×2 RGBA 색상표 네 칸과 경계, 구석 표시의 색·위치가 맞다. 장치 1개, `getCurrentTexture` 1회, `queue.submit` 2회, 완료 통지가 있었다. 렌더러 요청은 `runtime/graphite/`의 `manifest.json`과 세 파일뿐이다. |
| Web 빌드 첫 화면 | 같은 앱의 Web 빌드를 헤드리스 Chromium(하드웨어 WebGPU)에서 DPR 1과 2로 열어 같은 검사를 통과했다. |
| Ganesh 비교 | `femtovg-ganesh.browser.mjs --renderer graphite`의 shapes, gradients, images, blends, box clips, path clips, layers, matrix layers, blurs가 기존 허용치로 통과했다. shadows는 `frame-unsupported`(w7.5), 글자 그룹과 color layers는 `text-spec`(w7.3)으로 실패한다. |
| GPU 없는 Node | 런타임 시작 25 ms. 경로 포함 질의가 맞고, WebGPU가 없으면 `open`이 `webgpu-unavailable`로 실패한다. |

**계획과 다르게 한 것.**

- `wasmBinary` 대신 `instantiateWasm`에 한 번 컴파일한 `WebAssembly.Module`을 넘긴다. Wasm을 다시 요청하지 않고 장치를 잃은 뒤 새 인스턴스를 만들 때에도 다시 컴파일하지 않는다. `locateFile`은 호출되면 실패한다.
- 그리기에는 `index.js`의 클래스가 아니라 `_sk_*` export를 [어댑터](Urivf/engine/graphite-web/src/skia.ts)로 직접 부른다. `index.js`는 `Skia.init`과 `tick()`에만 쓴다. 0.3.0의 모듈에는 `HEAP32`가 없어 정수도 `HEAPU32`로 쓴다.
- `stage`가 프레임을 `SkPicture`로 기록하고 `present`는 그 그림을 한 번 그린다. 지원하지 않는 명령과 없는 자원은 `getCurrentTexture()` 전에 실패한다.
- 링크된 서드파티 목록은 npm의 고지가 아니라 업스트림 릴리스 아카이브(`skia-wasm-m158b/skia-graphite-wasm.zip`, `binaries.json`의 해시와 일치)의 구성과 `metadata.json`에서 확인했다. 고지 원문은 Skia `75584a96108b`의 `DEPS` 리비전과 Emscripten 4.0.7에서 가져왔다.
- 제약 문구는 "WebGPU와 WebAssembly 예외 처리"만 적었다. 모듈에 태그 섹션이 있는 것만 확인했고 최저 브라우저 버전은 재지 않았다.
- 첫 화면의 색상표는 `ImageService.createRgbaImage`로 만들었다. 앱에서 `ImmutableBuffer.fromUint8List`는 `ImmutableBuffer requires an initialized App buffer owner`로 실패했다. `bindImmutableBufferLoader`를 부르는 곳을 `Urivf/src`와 `Urivf/sdk/src`에서 찾지 못했다. 렌더러와 무관해 보이며 고치지 않았다.
- [`named-runtime.mjs`](Urivf/eng/named-runtime.mjs)에서 Graphite 경로를 미리 제거했다. npm 모듈은 이름을 붙여 다시 바인딩할 수 없다.

**w7.6에서 비교할 기존 Graphite의 수치.** 변경 전 트리의 Testbed3 Windows 릴리스 빌드는 455.8초였다. `femtovg-apps.browser.mjs frames testbed`를 같은 Tauri 앱의 WebView2에 붙여 3회 쟀다(표시 간격 6.06 ms). 실행 파일과 v1 런타임은 `temp/work7-baseline/`에 있다.

| 프로필 | 그린 프레임당 합계(중앙값) | 그린 비율 | JS | Wasm | 브라우저 | 회차별 합계 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 기존 `graphite-webgpu` | 6.74 ms | 46.3% (305/659) | 4.62 | 0.97 | 1.23 | 6.74, 5.88, 9.40 |
| `ganesh-webgl2` | 6.35 ms | 53.3% (351/658) | 4.07 | 0.70 | 1.58 | 6.35, 5.63, 8.04 |

**아직 확인하지 않은 것.** `render-backends.browser.mjs`는 Graphite 단독 빌드의 글자에서 멈춘다(w7.3). `femtovg-surfaces.browser.mjs`와 `engine-display`, `graphite-text`, `engine-text`, `webp-resize`는 w7.1 뒤에 실행하지 않았다. 샘플 앱(Testbed3 등)은 글자가 없으면 화면이 뜨지 않으므로 w7.3 뒤에 연다.

<a id="w72-결과"></a>

### w7.2 결과

2026-12-29, 같은 PC. 새 검사 [`graphite-lifetime.browser.mjs`](Urivf/tests/graphite-lifetime.browser.mjs)는 SDK의 `EngineDisplay`로 두 뷰를 그리며 장치·lease·Skia 객체를 센다(헤드리스 Chromium 156, 하드웨어 WebGPU).

| 항목 | 결과 |
| --- | --- |
| 중간 제출 | 한 텍스처에 Skia 배경 → `_sk_submit()` → 배경을 읽는 WGSL 패스 → 같은 `SkSurface`에 이어 그리기를 실험했다. WGSL이 쓴 영역, 손대지 않은 배경, 배경 바깥의 투명(0,0,0,0), 제출 전에 건 클립과 변환이 모두 유지됐고 검증 오류가 없었다. 같은 텍스처를 두 번째 `_sk_surface_from_texture`로 감싸도 내용이 남는다. **w7.5는 프레임 동안 `SkSurface` 하나를 유지하고 WGSL 패스 앞에서 `_sk_submit()`한다.** 업스트림 `Surface.getCanvas()`가 지우는 것은 `sk_frame_begin`의 `clear`이며 `_sk_surface_from_texture`는 지우지 않는다. |
| 두 뷰 | 장치 요청 1회. 뷰마다 자기 프레임만 보인다. |
| 분할 프레임 | 주 캔버스와 앞 캔버스의 픽셀이 맞고 프레임 1건으로 완료되며 lease는 한 번 반환된다. 앞 캔버스도 같은 장치를 쓴다. |
| 크기 변경 | 100×50 → 120×70(배율 2)에서 백킹 240×140과 픽셀이 맞다. |
| 장치 유실 | `Browser.crashGpuProcess` 뒤 뷰마다 복구 1회, 새 장치 1개를 둘이 공유, Skia 인스턴스 교체(1 → 2). 뷰 저장소의 이미지를 새 표면에 다시 올려 그린다. 유실된 인스턴스에 남은 Skia 객체 0. |
| 닫기 | 제출 직후 닫은 뷰와 완료 후 닫은 뷰 모두 lease 미반환 0·중복 반환 0. 프레임 콜백 없이 Skia 객체 0, 이미지 텍스처 파기. |
| Windows 앱 | 첫 화면 앱의 WebView2(Edge 159)에서 GPU 프로세스를 종료한 뒤 크기를 바꾸자 새 장치로 같은 화면(색상표 포함)을 다시 그렸다. 장치 요청 2회, 오류 없음. |
| 단위 검사 | `engine-display` 41개 통과, skip 없음. |

**구현하면서 정한 것.**

- 기록(`SkPicture`)마다 그 안에서 그린 이미지·그림의 이름을 기억한다. 자원을 해제하면 그것을 그린 기록과 준비된 프레임만 버리고, 이미지 텍스처는 바로 `destroy()`한다. 이미 제출한 작업이 읽는 텍스처는 브라우저가 완료까지 유지한다.
- GPU 검증 오류는 `present`와 이미지 업로드를 `pushErrorScope`/`popErrorScope`로 감싸 해당 표면의 `takeFault`로만 보낸다. 범위 밖의 오류는 장치의 모든 표면에 알린다.
- 완료 번호는 표면이 열려 있고 장치가 살아 있을 때만 모은다. 유실 뒤 `poll`은 비어 있다.
- 장치를 잃으면 다음 `open`이 새 Wasm 인스턴스와 장치를 만든다. `Skia.init`이 성공한 뒤에야 뷰의 CPU 질의를 새 인스턴스로 옮긴다.

**npm 배포본과 브라우저에서 찾은 문제.**

- skia-wasm 0.3.0의 Emscripten 글루는 `queue.onSubmittedWorkDone()`에 거절 처리가 없다. GPU 프로세스가 끝나면 대기 중이던 Promise가 모두 거절되어 페이지에 처리되지 않은 거절이 남는다. 배포 파일은 고치지 않고, 런타임이 만든 장치의 queue에서 이 메서드만 "거절되면 끝나지 않는 Promise"로 가렸다([`runtime.ts`](Urivf/engine/graphite-web/src/runtime.ts)의 `quietQueue`).
- Chromium 156은 GPU 프로세스와 함께 잃은 장치에 설정됐던 캔버스를 `unconfigure()` → 새 장치로 `configure()`해도 그리지 않는다. 백킹 스토어를 다시 정해야(`canvas.width` 대입) 그려진다. 표면을 열 때마다 대입한다. 기존 wgpu 엔진은 설정할 때마다 크기를 대입해 드러나지 않았다.

**고치지 않은 것.** 프레임을 그리지 않는 화면은 WebGPU 장치 유실을 다음 프레임까지 알지 못한다. `EngineDisplay`가 제출·완료 확인 때에만 `surface.lost()`를 읽기 때문이며 `femtovg-webgpu`와 기존 Graphite도 같다. 이번 범위에서는 바꾸지 않았다.

<a id="w73-결과"></a>

### w7.3 결과

2026-12-29, 같은 PC. 조판은 [`text.ts`](Urivf/engine/graphite-web/src/text.ts), 폰트·문단 저장은 [`resources.ts`](Urivf/engine/graphite-web/src/resources.ts), 그리기는 [`surface.ts`](Urivf/engine/graphite-web/src/surface.ts)와 [`painter.ts`](Urivf/engine/graphite-web/src/painter.ts)에 있다. 직접 쓰는 `_sk_*` 함수는 [`skia.ts`](Urivf/engine/graphite-web/src/skia.ts)의 목록에 있고 하나라도 없으면 시작할 때 `module`로 실패한다.

| 항목 | 결과 |
| --- | --- |
| Ganesh와 같은 조판 | [`graphite-text.test.mjs`](Urivf/tests/graphite-text.test.mjs) 2개 통과. 17개 글(한글+영문, 단어와 부호, 한글 자모 조합, 부드러운 하이픈, RTL, 히브리어 혼합, ZWJ 이모지, 말줄임표, 여러 스타일, strut, 줄 높이, 가운데·양쪽 정렬, 빈 글, 탭, 인라인 위젯 1개·2개)을 폭 320·120에서 CanvasKit 0.42와 비교한다. 줄, 기준선, 모든 offset의 범위 상자·글리프·단어·줄 번호, 격자 좌표와 줄 양 끝 안팎의 위치·affinity가 같다. |
| 높이·폭 스타일 상자 | 같은 검사에 `max`·`strut` 높이와 `max` 폭 조합 5가지를 추가했다. 상자 수·순서·방향이 같고 변은 0.01 이내다. |
| 합자와 인라인 위젯 | 같은 파일의 두 번째 검사. Roboto의 `ffi`·`fi`·`ffl` 안 글자마다 상자가 이어지고, 상자 안 어느 점이든 가까운 쪽 끝 위치를 준다. 위젯 상자의 왼쪽 절반은 앞, 오른쪽 절반은 뒤 위치다. |
| SDK 계약 | [`engine-text.test.mjs`](Urivf/tests/engine-text.test.mjs) 23개 중 22개 통과. **실패 1개는 Graphite의 WOFF2**(`the bytes are not a font`)이며 WOFF는 읽는다. `fi` 반쪽 선택과 말줄임표 검사는 그대로 통과한다. |
| 그린 픽셀과 선택 | 새 검사 [`graphite-text.browser.mjs`](Urivf/tests/graphite-text.browser.mjs) 통과(헤드리스 Chromium, 하드웨어 WebGPU). 글 10개의 grapheme 189개를 하나씩 빨갛게 그려, 바뀐 픽셀이 그 UTF-16 범위의 선택 상자 안에 있고(가장 많이 벗어난 것이 0.52, 허용 1.5) 그 픽셀 위의 점이 같은 grapheme을 주는지 본다. 합자의 반쪽, 줄 경계 양쪽, RTL, 이모지(색이 있는 픽셀), 위젯 자리의 빈 픽셀을 포함한다. |
| 장치 유실 | 같은 검사에서 GPU 프로세스를 종료한다. 유실 전에 조판한 글이 새 장치(인스턴스 1 → 2)에서 픽셀 차이 0으로 그려지고 질의 답도 같다. 유실 뒤 새로 조판한 글도 그려진다. |
| Ganesh와 같은 픽셀 | `femtovg-ganesh.browser.mjs --renderer graphite`의 글자 그룹이 기존 허용치로 통과했다. text 76장(32 초과 최대 51픽셀, 평균 0.21), text in ink 24장·turned text 16장·emoji 24장은 차이 0, text layers 16장(최대 28), blended text 24장(최대 1). |
| GPU 없는 조판 | `@urivf/skia-web`과 `@urivf/femtovg-web`을 숨긴 Node에서 Material·Cupertino 위젯 테스트 134개가 Graphite만으로 통과했다. Graphite까지 숨기면 렌더러가 없다는 오류로 실패한다. |
| 그 밖의 단위 검사 | `engine-display`, `engine-resources`, `webp-resize`, `render-*` 포함 146개 중 134개 통과. 실패 12개는 이미지 디코드·인코드 11개(w7.4)와 위의 WOFF2다. `graphite-lifetime.browser.mjs`는 통과, `render-backends.browser.mjs`는 Graphite의 이미지 디코드에서 멈춘다(w7.4). |

**구현 방식.**

- 조판용 문단은 GPU가 없는 인스턴스에서 색만으로 만든다. 전경·배경 paint가 있는 글은 프레임이 처음 그릴 때 표면의 장치에서 paint를 넣어 다시 만든다. 폰트·폰트 집합·문단은 JS 쪽에서 참조를 세고, Skia 객체는 인스턴스가 바뀌면 다시 만든다.
- 폰트 집합마다 `TypefaceFontProvider`를 따로 만든다. 폰트 64개, 파일당 16 MiB, 등록 순서와 가족명을 지킨다.
- 없는 글리프는 Skia가 고르는 타입페이스의 문자표로 찾고, 글 전체가 보일 때는 `visit`의 글리프 0과 맞춰 본다. Skia가 글리프 없이 그리는 제어 문자 범위는 m158 소스의 표를 옮겼다.
- 부드러운 하이픈에서 줄이 끊기면 `-`를 따로 그린다. 배포본의 Skia는 하이픈을 그리지 않는다(`fRenderSoftHyphens` 기본값).
- 단어 경계는 `Intl.Segmenter`를 쓰되 CanvasKit의 Chromium ICU와 다른 두 가지를 맞춘다. 한글은 붙은 글자·숫자·연결 문자, 그리고 아포스트로피·가운뎃점 너머의 글자와 한 단어다(Node의 ICU는 "English를"을 둘로 나눈다). 두 글자 사이의 마침표와 콜론은 단어를 나눈다(Node의 ICU는 "a.b"를 한 단어로 본다). 한글·영문·숫자·히브리어·태국어·이모지 표본과 부호 17가지가 Ganesh와 같다.

**배포본에 없어서 만든 것.** 아래는 SkParagraph m158 소스의 규칙을 그대로 옮겨 계산하며, 맨 위 표의 비교가 그 검증이다.

| 없는 것 | 대신한 방법 |
| --- | --- |
| 기준선, 줄 수 초과 여부 | RN 문단 객체의 첫 워드가 `Paragraph*`임을 이용해 `_sk_paragraph_metrics`를 부른다. 높이·폭·줄 수가 RN 쪽 값과 다르면 `module`로 실패한다. **"포인터 타입을 섞지 않는다"는 계획과 다르다.** 다른 방법으로는 기준선을 얻을 수 없다. |
| 상자의 방향 | 상자 양 끝을 Skia의 위치 질의에 넣어 본다. 왼쪽 끝이 더 뒤 위치면 RTL이다. 폭이 없는 grapheme은 같은 줄 앞 글자의 방향, 줄바꿈과 빈 줄은 문단 방향이다. |
| 위치의 affinity | 맞은 줄에서 위치 앞뒤 grapheme의 상자까지 거리로 정한다. |
| `max`·`strut` 높이 상자 | 줄 정보와 strut 측정용 빈 문단, 줄의 런 폰트 metrics(`_sk_font_metrics`)로 `TextLine::getRectsForRange`와 같이 만든다. 줄 간격 포함 스타일 3가지는 줄 상자를 준다(SDK 계약). |
| `max` 폭 상자 | `visit`의 런 위치로 Skia의 상자를 런 단위로 나눈 뒤 Skia와 같은 순서로 늘리고 합친다. 양쪽 정렬은 정렬하지 않은 문단을 한 번 더 조판해 가장 넓은 줄을 잰다. |
| 글리프 정보, 단어, 줄 번호 | tight 상자, `Intl.Segmenter`, 줄 정보로 답한다. |

**Skia m158과 CanvasKit 0.42가 다른 것.** 둘 다 Skia 자신의 답이며 검사에 이유를 적고 따로 다뤘다.

- 배포본은 SkParagraph의 0.01 반올림(`fApplyRoundingHack`)을 끌 수 없다. 상자의 변이 0.01 단위라 폭(오른쪽 − 왼쪽)이 Ganesh와 0.01 다를 수 있다. **`graphite-text.test.mjs`가 상자를 x·폭 대신 네 변으로 비교하도록 바꿨다.** 허용치는 그대로 0.01 반올림 후 일치다. 새로 추가한 높이·폭 스타일 상자만 변 0.01 이내로 본다(반올림 경계에서 한쪽만 올림되는 경우가 있다).
- 합자 안의 글자 폭: 0.42는 같은 폭으로, m158은 각 글자를 따로 그린 폭의 비율로 나눈다. m158의 위치 질의는 여전히 같은 폭으로 나눠 상자와 최대 0.75픽셀 어긋나므로, 점이 든 상자가 위치를 정하도록 했다.
- 두 번째 이후 인라인 위젯의 오른쪽 절반: 0.42는 위젯 앞 위치, m158은 뒤 위치(첫 위젯은 둘 다 뒤). Ganesh 비교에서 그 점들만 빼고 Graphite 단독으로 검사한다.
- 말줄임표 옆 위치는 기존 예외(x < 90만 비교)를 유지했다.

**남은 차이와 필요한 export.**

- **WOFF2.** 배포본의 FreeType에 Brotli가 없어 `_sk_typeface_from_data`가 0을 준다. [w7.4](#w74-결과)에서 femtovg가 쓰는 Rust `wuff`를 코덱 모듈에 넣어 `wOF2` 파일을 풀어서 넘기며, `engine-text.test.mjs`의 Graphite WOFF2 검사가 통과한다.
- 한자·가나의 단어 경계는 플랫폼 사전을 따른다(Ganesh는 한자·히라가나를 글자마다 한 단어로 본다).
- 업스트림에 있으면 위 계산을 없앨 수 있는 export: 반올림을 끄는 문단 스타일 태그, 높이·폭 스타일과 방향을 주는 범위 상자, affinity를 주는 위치, `getGlyphInfoAtUTF16Offset`, `getWordBoundary`, `getLineNumberAt`, `unresolvedCodepoints`, RN 문단의 기준선. `visit`의 클러스터 값은 런 중간에서 시작하는 줄에서 틀려 쓰지 않았다.

**아직 확인하지 않은 것.** Windows 앱(WebView2)의 글자, 이미지를 표본으로 쓰는 글자 paint(w7.4의 이미지 등록 뒤), 가변 글꼴 축과 OpenType feature의 픽셀.

<a id="w74-결과"></a>

### w7.4 결과

2026-12-30, 같은 PC. 코덱은 새 크레이트 [`engine/image-codec`](Urivf/engine/image-codec/rust/lib.rs)와 [`codec.ts`](Urivf/engine/graphite-web/src/codec.ts), 뷰 저장소는 [`resources.ts`](Urivf/engine/graphite-web/src/resources.ts), 텍스처·그림·캡처는 [`surface.ts`](Urivf/engine/graphite-web/src/surface.ts)와 [`painter.ts`](Urivf/engine/graphite-web/src/painter.ts)에 있다.

| 항목 | 결과 |
| --- | --- |
| 코덱 분리 | femtovg의 `codec.rs`를 `urivf-image-codec`으로 옮겼다. femtovg는 rlib로 링크하고 Rust 검사 163개가 그대로 통과한다. Graphite는 같은 크레이트를 `--features module`로 빌드해 wasm-bindgen 0.2.130으로 묶은 `image-codec.mjs`(12,538바이트)와 `image-codec.wasm`(1,488,546바이트)을 쓴다. 링크된 크레이트에 `image`·`moxcms`·`wuff`가 있고 `skia-safe`·`skia-bindings`·`wgpu`·`wgpu-core`·`naga`·`femtovg`·`parley`가 없는지 [빌드](Urivf/eng/build-graphite.mjs)가 검사한다. |
| 런타임 계약 | 파일이 다섯 개가 되어 `urivf.graphite/v3`, abi 3으로 올렸다. v1·v2 매니페스트는 파일을 받기 전에 거절한다. npm의 세 파일만 해시로 고정하고 그대로 싣는다. 코덱의 Rust 크레이트 라이선스는 `THIRD_PARTY_LICENSES.txt`에 이어 붙는다. |
| 단위 검사 | `engine-resources`, `engine-text`, `webp-resize`, `render-*`, `engine-display`, `graphite-text`, `service-worker` 155개 통과, 건너뜀 0. w7.3에서 실패하던 이미지 디코드·인코드 11개와 WOFF2가 여기에 들어 있다. |
| 디코딩 | `femtovg-surfaces.browser.mjs --renderer graphite`의 코덱 단계: PNG·JPEG·GIF·WebP·BMP·ICO, EXIF 방향, ICC, 목표 크기가 기준과 채널 차이 1 이내다. 잘린 PNG는 오류다. |
| 이미지·경로·그림·캡처 | 새 검사 [`graphite-images.browser.mjs`](Urivf/tests/graphite-images.browser.mjs) 통과(헤드리스 Chromium, 하드웨어 WebGPU). 장치 없이 디코딩한 `quad.png`(알파 128·255)와 `frames.gif` 3프레임, 그림 안의 이미지와 회전한 별, 캡처의 캡처를 그려 저장소의 행과 채널 차이 1 이내인지 본다. `cpuReads` 0. 텍스처 업로드 4회(768바이트)이고 같은 프레임을 다시 그려도 늘지 않는다. |
| 폐기 뒤 재생 | 그림이 쓰는 이미지를 표면과 저장소에서 모두 놓아도 그림은 같은 픽셀로 그려지고, 그림을 놓을 때 텍스처가 해제된다. 놓은 이미지를 프레임이 직접 그리면 `frame-scene`이다. 안쪽 캡처를 놓은 뒤에도 바깥 캡처가 그대로다. |
| 한도 | 같은 그림 ID 재등록은 `picture-budget`. 깊이 32를 넘는 그림 사슬과 펼친 명령 1,048,576개 초과도 `picture-budget`이고 한도 안쪽은 받는다. |
| 캡처 읽기 | `readImage`는 9,600바이트(60×40 RGBA)를 행 정렬 없이 준다. 캡처가 아닌 이미지는 `image-read`. 읽는 중 표면을 닫으면 `surface-lost`로 끝나고 버퍼가 해제된다. |
| 장치 유실 | GPU 프로세스를 종료한 뒤 새 장치(인스턴스 1 → 2)에서 같은 프레임의 픽셀 차이가 0이다. 저장소의 행과 애니메이션 프레임 순서는 그대로이고 캡처를 다시 그려 읽은 값도 같다. |
| 기존 검사 | `femtovg-surfaces.browser.mjs --renderer graphite --steps captures,pixels,partial,layerTextures,textures,lifetime` 통과. `render-backends.browser.mjs` 통과(Graphite만 선언한 빌드는 다른 렌더러 파일을 요청하지 않는다). `graphite-lifetime`·`graphite-text` 통과. `femtovg-ganesh.browser.mjs --renderer graphite`의 images 36장(32 초과 0픽셀), path clips 24장, perspective 24장, see-through 24장이 기존 허용치로 통과. |
| Windows 앱 | Testbed3(release, `graphite-webgpu`)가 WebView2에서 `runtime/graphite`의 다섯 파일과 매니페스트만 받아 시작한다. 첫 3프레임(명령 1,562개, 문단 96개, 이미지 행 119,392바이트)을 받아 그린 뒤 그림자 9개가 있는 프레임에서 거절되어 오류 화면이 된다. **화면의 글자와 이미지는 눈으로 확인하지 못했다.** |

**구현 방식.**

- 이미지는 등록할 때 행만 보관하고, 프레임이 처음 그릴 때 `queue.writeTexture`로 올려 `_sk_image_from_texture`로 감싼다. 그려지지 않는 이미지는 업로드하지 않는다. 저장소의 행은 복사하지 않고 공유한다.
- 캡처는 자체 `rgba8unorm` 텍스처에 `_sk_surface_from_texture`로 그리고, 그 텍스처를 이미지로 감싸 다시 그린다. `readImage`만 `copyTextureToBuffer`로 읽는다. `drawNow`는 별도 WebGPU OffscreenCanvas에 그리고 2D 캔버스를 거쳐 읽는다.
- 그림은 등록할 때 한 번 디코딩하고, 처음 그릴 때 Skia 그림으로 기록해 재사용한다. 기록이 쓰는 이미지를 표면이 놓으면 그 텍스처는 마지막 기록이 끝날 때까지 남는다. 한 번도 그려지지 않은 그림은 이미지가 없으면 실패한다(기존 Rust와 같다).
- 문단은 조판할 때 paint가 참조하는 이미지의 행을 함께 보유한다.

**계획과 다른 것.**

- 그림 96 MiB 한도는 레코드 수가 아니라 등록한 프레임의 바이트로 센다. 이 한도는 코드에만 있고 검사하지 않았다.
- 캐시한 그림을 통하면 깊이 한도를 넘을 수 있어, 그림마다 안쪽 깊이를 기록해 함께 검사한다.
- `femtovg-surfaces`에 `--steps`를 추가했다. 이름을 준 단계만 실행하고 비교 없이 끝난다. 전체 실행은 `filters` 단계에서 멈춘다(w7.5).

**w7.5로 넘긴 것.** `captures.refused`가 `frame-unsupported` 대신 `frame-decode`다(프로그램 표가 없어 WGSL 참조를 디코딩하지 못한다). `filters`·`effects`·`bars` 단계의 bounded blur, Variable Blur, 프로그램 참조. 그림자.

**아직 확인하지 않은 것.** Windows 앱의 글자와 이미지(그림자 구현 뒤), 이미지를 표본으로 쓰는 글자 paint, 가변 글꼴 축과 OpenType feature의 픽셀, 코덱을 옮긴 뒤의 femtovg 브라우저 검사(Rust 검사와 Node 단위 검사는 통과).

<a id="w75-결과"></a>

### w7.5 결과

2026-12-30, 같은 PC. 명령 재생은 [`painter.ts`](Urivf/engine/graphite-web/src/painter.ts), 그림자는 [`shadow.ts`](Urivf/engine/graphite-web/src/shadow.ts), WGSL 프로그램의 검사와 매개변수는 [`programs.ts`](Urivf/engine/graphite-web/src/programs.ts), 패스와 임시 텍스처는 [`passes.ts`](Urivf/engine/graphite-web/src/passes.ts)와 [`scene.ts`](Urivf/engine/graphite-web/src/scene.ts), Variable Blur는 [`variable-blur.ts`](Urivf/engine/graphite-web/src/variable-blur.ts)에 있다. 브라우저 검사는 헤드리스 Chromium의 하드웨어 WebGPU에서 실행했다.

| 항목 | 결과 |
| --- | --- |
| Ganesh와 같은 픽셀 | `femtovg-ganesh.browser.mjs --renderer graphite --scales 1,1.25,2` 전체가 기존 허용치 그대로 통과했다. 실패하던 shadows는 96장에서 채널 차이 최대 5, 평균 0.19다. 그 밖의 가장 나쁜 장: shapes 32 초과 384픽셀·평균 2.03, gradients 최대 5, images 15, blends 3, box clips 50, path clips 57, layers 48, matrix layers 26, blurs 34, text 112, text layers 28, blended text 1, perspective 173, see-through 3. text in ink, turned text, emoji, color layers는 차이 0이다. |
| 표면 검사 | `femtovg-surfaces.browser.mjs --renderer graphite` 전체 통과. w7.4에서 멈추던 `filters`·`effects`·`bars`(bounded blur, Variable Blur, 프로그램 참조)가 들어 있다. 잘못된 프로그램 세 개는 등록할 때 `program-invalid`, WGSL 없는 backdrop 효과는 `frame-unsupported`(`backdrop effect without WGSL`)다. |
| SkSL·WGSL·혼합 | 새 검사 [`graphite-effects.browser.mjs`](Urivf/tests/graphite-effects.browser.mjs) 통과. 같은 장면을 SkSL만, WGSL float 매개변수, WGSL 바이트 매개변수, 둘을 섞은 두 가지로 그려 SkSL 장면과 비교한다. 똑바로 놓은 장면은 네 가지 모두 차이 0픽셀이다(WGSL 패스 5·5·3·2회). 회전 0.35 + 둥근 사각형 클립 + 중첩 레이어 장면은 도형 안쪽(가장자리에서 3픽셀 안)의 차이가 0이고, 필터가 그린 가장자리의 위치는 0.08픽셀 이내, 생성 셰이더의 단계 경계는 0.78픽셀 이내다. 그림으로 등록한 경우와 `drawNow`도 같은 픽셀이다. |
| 거절 뒤의 화면 | 같은 검사에서 아홉 가지 프레임을 보낸다: WebGL2 전용 효과, 레이어 paint의 WGSL 셰이더, 글자 paint의 WGSL 셰이더, 입력을 읽는 WGSL을 paint 셰이더로, float 개수가 다른 SkSL, 매개변수 크기가 다른 WGSL, 등록하지 않은 프로그램, 해제한 이미지, 해제한 그림. 모두 `stage`에서 `frame-unsupported` 또는 `frame-scene`으로 실패하고 제출할 것이 없으며 캔버스의 픽셀이 직전 프레임과 같다. |
| 비동기 GPU 오류 | 인터페이스 검사를 통과하지만 본문이 틀린 WGSL을 등록하면 `registerProgram`과 `stage`는 성공하고, 그린 뒤 `takeFault`가 장치의 메시지(`Error while parsing WGSL: … cannot initialize 'let' of type 'f32' with value of type 'vec2<f32>'`)를 준다. 등록할 때의 `program-invalid`와 종류가 다르다. |
| 단위 검사 | `engine-resources`, `engine-text`, `webp-resize`, `render-*`, `engine-display`, `graphite-text`, `service-worker` 156개 통과, 건너뜀 0. SkSL 여섯 파일이 Ganesh 패키지의 것과 바이트까지 같은지 보는 검사 하나를 `render-supply`에 추가했다. |
| 다른 Graphite 검사 | `graphite-images`, `graphite-text`, `graphite-lifetime`, `render-backends` 브라우저 검사 통과. |
| Windows 앱 | Testbed3(release, `graphite-webgpu`, 빌드 127초)를 WebView2에서 열었다. 프로필 `graphite-webgpu`, 렌더러 `Skia Graphite on Dawn (skia-wasm 0.3.0)`, 형식 `bgra8unorm`. 받은 프레임 72장이 모두 완료됐고 실패와 미지원 명령은 0이다. 요청은 `runtime/graphite`의 다섯 파일과 매니페스트뿐이다. 홈, 버튼(FAB과 올림 버튼의 그림자), 색 구성표, Texture, 이미지 목록, 팝업 메뉴 화면에서 글자·아이콘·그림자·이미지를 눈으로 확인했다. 팝업 메뉴 화면은 같은 앱의 `?profile=ganesh-webgl2`와 같다. 준비 뒤 p95는 `stage` 0.88 ms, `present` 3.44 ms다(한 번 잰 값). |

**구현 방식.**

- **프레임 두 종류.** 지금까지의 그림을 읽는 효과가 없는 프레임은 `stage`에서 `SkPicture`로 기록하고 `present`가 한 번 그린다. 그런 효과가 있는 프레임은 `stage`에서 효과만 빼고 한 번 기록해 보며(기록은 버린다) 명령·자원·SkSL·매개변수를 모두 검사한 뒤, `present`가 대상 텍스처에 명령을 직접 그린다.
- **그림을 읽는 효과.** 배경을 읽는 필터는 그 영역을 `_sk_surface_snapshot_rect`로 뜬다. 필터가 붙은 레이어는 자식을 별도 표면에 그린 뒤 효과를 입혀 합성한다. WGSL 필터는 `_sk_submit()` 뒤에 입력을 임시 텍스처로 옮기는 패스와 프로그램 패스를 같은 `device.queue`에서 실행하고, 출력 텍스처를 `_sk_image_from_texture`로 감싸 원래 좌표계에 그린다. 큐 완료나 CPU 읽기를 기다리지 않는다. 읽는 효과가 든 일반 레이어도 별도 표면에 그린다(중간 제출 뒤에 열린 레이어를 믿지 않는다).
- **격자.** 바이트 매개변수 프로그램은 장치 픽셀 격자에서, float 매개변수 프로그램은 변환이 배율과 이동뿐이면 똑바른 격자에서, 아니면 효과의 축을 따라 돌린 격자에서 실행한다.
- **해제.** 프레임마다 Skia 객체 묶음, 임시 표면, 대상 표면, 패스의 임시 텍스처를 각각 한 번 놓는다. 그리다 실패하면 캔버스 상태를 되돌리고 제출한 뒤 같은 순서로 놓는다.
- **프로그램.** `EngineDisplay`가 `registerProgram(id, program, gpu)`에 원본 GPU 설명 문자열을 넘기고, 엔진은 그 문자열로 프로그램을 찾는다. 프레임마다 JSON을 만들지 않는다. 등록할 때 WGSL의 그룹·바인딩·구조체 배치를 원문에서 읽어 검사한다.
- **그림자.** 배포본에 `drawShadow`가 없어 `_sk_vertices_new`의 삼각형과 감쇠 셰이더로 그린다. 사각형·원·둥근 사각형은 Ganesh의 `drawFastShadow`와 `ShadowCircularRRectOp`, 볼록한 외곽선은 `SkShadowTessellator`의 계산을 옮겼다. 그림자는 장치 좌표에서 계산하므로 그림자가 든 그림의 기록은 그릴 때의 2×2 변환별로 따로 둔다.
- **통계.** `EngineFrameResult.passes`는 WGSL 패스만 센다(필터 2, 생성 셰이더 1). Skia가 안에서 만드는 패스는 알 수 없어 세지 않는다.

**찾아서 고친 것.**

- 높이가 큰 그림자에서 umbra 보정 비율을 반폭으로 자르기 전에 계산해 64장 중 15장이 허용치를 넘었다(최대 34). 자른 뒤에 계산하게 고쳐 최대 3이 됐다.
- 글자 paint가 WGSL 프로그램을 가리키면 조판에서 `text-spec`으로 실패했다. 조판은 통과시키고 프레임을 `frame-unsupported`(`… in the paint of a text`)로 거절한다.

**계획과 다른 것.**

- **오목한 다각형과 원근 변환의 그림자는 Skia의 blur로 그린다.** Skia는 오목한 단순 다각형도 삼각형으로 나눈다. 구멍이 있거나 여러 조각인 경로는 Skia도 blur를 쓴다. Ganesh 비교의 shadows 그룹은 사각형·둥근 사각형·원·볼록 경로이며 오목한 도형을 따로 비교하지 않았다.
- 회전한 WGSL 효과는 돌린 격자를 한 번 더 표본으로 읽어 가장자리 픽셀이 SkSL과 다르다(위 표의 수치). 생성 셰이더의 딱딱한 경계는 각 구현이 자기 격자에 맞추므로 1픽셀 이내로 본다. 이 한도는 새 검사에만 있고 기존 허용치는 바꾸지 않았다.
- 등록할 때의 WGSL 검사는 원문을 읽는 것이며 컴파일이 아니다. 본문의 오류는 장치가 알려 `takeFault`로 나온다.
- 배포본에 장치 클립을 읽는 export가 없어 클립 범위를 JS에서 넉넉하게 따라간다. 효과의 영역이 필요보다 커질 수 있고 픽셀은 같다.
- 직접 그리는 프레임이 `present`에서 실패하면 그때까지의 그림이 제출된다. `stage`의 사전 기록이 같은 명령을 먼저 실행해 막으며, 위 아홉 가지는 모두 `stage`에서 걸린다.
- **글리프 아틀라스의 크기를 알 수 없다.** `femtovg-surfaces`의 `atlas.renewed >= 1` 단정은 Graphite에서 건너뛰고(`glyphAtlasBytes`는 0) 그 프레임들의 픽셀만 비교한다. w7.6의 "측정할 수 없는 수치를 0으로 보고하지 않는다"에서 다시 다룬다. → [w7.6](#w76-결과)에서 `undefined`로 바꿨다.

**아직 확인하지 않은 것.** 그림 96 MiB 한도, 이미지를 표본으로 쓰는 글자 paint, 가변 글꼴 축과 OpenType feature의 픽셀, 코덱을 옮긴 뒤의 femtovg 브라우저 검사, Windows 앱의 어두운 테마와 위에 적지 않은 탭, Cupertino2·ShallowWater의 Windows 앱. `femtovg-surfaces`와 `femtovg-ganesh` 전체 실행은 글자 paint 수정 전의 것이며 w7.6의 최종 검사에서 다시 실행한다.

<a id="w76-결과"></a>

### w7.6 결과

2026-12-30, 같은 PC. 따로 적지 않은 수치는 모두 이날 잰 것이다. 브라우저 검사는 헤드리스 Chromium의 하드웨어 WebGPU, Windows 앱은 Tauri의 WebView2에서 실행했다. 세 가지 판정을 먼저 적는다.

| 판정 | 결과 |
| --- | --- |
| 공급 개선 | **달성.** Skia 컴파일, WASI SDK 다운로드, 로컬 Skia 아카이브 조회가 모두 0이다. `cleanup` 뒤 `build:sdk`에서 Graphite에 드는 시간은 12.5초다(TypeScript 1.0초, 런타임 조립 11.5초). [work6b의 기록](history/26/12/29/work6b-summary.md#결과)은 아카이브가 있을 때 패키지 빌드 187초(Graphite 모듈 47초, WASI SDK 다운로드 83초), 소스에서 641~700초였다. 이 둘은 과거 수치이며 이번에 다시 재지 않았다. |
| 기능 동등성 | **기존 허용치를 바꾸지 않고 통과했다.** Ganesh 픽셀 비교, 표면 검사, 앱 검사 여섯 묶음(DPR 1·1.25·2)이 통과했고 빠진 명령과 건너뛴 검사는 0이다. 새로 생긴 차이는 글자 조판 세 가지와 통계 두 값이다(아래 "계획과 다른 것"). |
| 성능 목표 | **세 장면 중 Variable Blur와 Testbed 3은 충족, Cupertino 홈은 미달.** Ganesh 대비 메인 스레드 시간과 그린 비율 차이는 홈 +29.4%·−1.9%p, Variable Blur +12.8%·+0.1%p, Testbed 3 +15.5%·−0.3%p다. 같은 실행에서 교체 전 Graphite도 홈은 +27%·−1.7%p로 미달이었다. |

| 항목 | 결과 |
| --- | --- |
| 조립과 확인 | 패키지의 `build`·`prepack`, [`build-packages.mjs`](Urivf/eng/build-packages.mjs), [`build-sdk.mjs`](Urivf/eng/build-sdk.mjs)가 같은 `buildWorkspacePackage`를 쓰고, 그 안에서 [`buildGraphiteRuntime`](Urivf/eng/build-graphite.mjs)이 런타임을 조립한다. 빌드 없이 공급하는 [`prepare-sample.mjs`](Urivf/eng/prepare-sample.mjs)는 `verifyGraphiteRuntime`으로 패키지 버전, 입력의 지문과 출력 파일의 해시를 확인한다. `runtime/index.js`에 1바이트를 붙이면 `The Graphite runtime differs from what its build wrote: run npm run build:sdk`로 멈추고, 되돌리면 통과한다. |
| 버전과 패키지 | `@urivf/graphite-web` 0.2.0. SDK·widget-test의 선택적 peer, CLI 템플릿, 네 샘플과 lockfile을 맞췄다. 묶은 패키지는 3,420,577 B, 117개 파일이며 Rust 소스가 없다. `license` 식은 런타임에 든 것을 다시 보고 `BSD-3-Clause AND MIT AND (Apache-2.0 OR MIT)`로 고쳤다. |
| 새 앱 공급 | `cleanup` 뒤에 묶은 패키지만으로 Graphite 단독 앱을 새로 만들었다(`temp/work7-new-app`, 하위 URL `/demo/`). 패키지 묶기 15~17초, 앱 생성 14~15초, `npm install` 10초, `prepare:web` 2초, `build:web` 21~23초. 설치된 `@urivf`에 `skia-web`과 `femtovg-web`이 없고 앱의 lockfile에 `skia-wasm`이 없다. `widget-test`는 Graphite만으로 1개 통과, 건너뜀 0. 브라우저에서 컨텍스트는 `webgpu`, 콘솔 오류 0이다. 옛 파일 이름(`graphite-web.mjs`·`.wasm`)을 요청하지 않는다. |
| 설치와 실행의 요청 | `skia-wasm`은 저장소의 `npm ci`가 lockfile의 integrity로 npm 레지스트리에서 받는다. 앱 설치는 묶은 `@urivf/graphite-web`만 받는다. 실행할 때는 같은 출처의 `runtime/graphite/`에서 다섯 파일과 `manifest.json`만 요청한다. 다른 출처로 가는 요청은 없다. |
| 프로필 조합 | 같은 새 앱에서 선언만 바꿔 다시 빌드했다. **Graphite 단독:** 첫 방문에 런타임 여섯 파일을 요청하고 서비스 워커가 166개를 저장한다. 재방문 요청 2개, 오프라인에서 열린다. **Ganesh 먼저:** 기본은 `webgl2`이고 Graphite 런타임 여섯 파일을 뺀 176개를 저장한다. Graphite를 처음 쓸 때 여섯 파일을 받아 저장하고(182개) 두 프로필 모두 오프라인에서 열린다. **Graphite 먼저:** 기본은 `webgpu`, 179개 저장. Ganesh를 처음 쓸 때 CanvasKit 두 파일을 받고 두 프로필 모두 오프라인에서 열린다. **Graphite 제외:** `@urivf/graphite-web`이 설치되지 않고 `runtime/graphite`, Graphite 고지, 로더 청크가 없다. 153개 저장, 오프라인에서 열린다. SDK의 프로필 표에 든 이름 문자열은 남는다(femtovg도 같다). |
| 이전 버전에서 업데이트 | Testbed 3을 `/demo/` 아래에서 교체 전 빌드로 열어 캐시한 뒤 새 빌드로 바꿨다. 첫 방문은 대기 중인 새 워커를 두고 옛 런타임으로 그리며, 그동안 새 캐시에 새 런타임 여섯 파일이 들어간다. 다음 방문부터 `Skia Graphite on Dawn (skia-wasm 0.3.0)`으로 그리고 옛 캐시는 지워진다. 그 뒤 오프라인에서 두 프로필이 모두 열린다. 실패 0. |
| 화면과 입력 | `femtovg-apps.browser.mjs`의 `paths`·`panels`·`testbed`·`cupertino`·`effects`·`screen`이 `ganesh-webgl2,graphite-webgpu`에서 모두 통과했다. Testbed 홈의 Ganesh 대비 차이는 DPR 1·1.25·2에서 0.0013·0.0065·0.0018이다. `femtovg-ganesh --renderer graphite --scales 1,1.25,2`의 그룹별 수치는 [w7.5의 표](#w75-결과)와 같다(글자 조판 수정으로 바뀐 값 없음). |
| 프레임 | 1280×800, DPR 2, 4초씩 3회 번갈아 잰 중앙값. 그린 프레임당 메인 스레드 ms(그린 장수/rAF %). **홈:** Ganesh 2.28(100), Graphite 2.95(98.1). 교체 전 빌드(`--against temp/work7-baseline`)는 Ganesh 2.27(99.7), Graphite 2.89(98.0). **Variable Blur:** 8.28(19.8), 9.34(19.9). 교체 전 8.18, 8.72. **Testbed 3:** 7.27(42.2), 8.40(41.9). 교체 전 7.16(42.7), 8.52(42.6). 늦은 프레임은 홈 0%·0%, Blur 0.3%·0.3%, Testbed 0.9%·1.9%(교체 전 1.1%·1.4%)다. |
| 어디서 늘었나 | 새 Graphite의 시간은 JS에서 늘고 Wasm에서 줄었다. JS ms/장은 홈 1.48(교체 전 1.40, Ganesh 1.02), Blur 5.37(4.84, 4.80), Testbed 4.83(4.67, 4.31)이다. Wasm은 홈 0.86(0.88, 0.80), Blur 1.61(1.67, 1.34), Testbed 1.78(2.01, 1.36)이다. 프레임 디코딩은 릴리스 빌드의 함수 이름이 줄어 있어 따로 떼지 못했다. 대신 디코딩이 들어가는 `stage`의 p95가 Testbed에서 0.84~0.88 ms로 교체 전 0.25 ms보다 길다. `present`의 p95는 4.63~4.92 ms(교체 전 4.56)다. |
| GPU 호출(프레임당) | **홈:** submit 1, 패스 9 또는 16, `createBindGroup` 7, `mapAsync` 4, R8 텍스처 쓰기 3회(125,688 B), draw 42 + drawIndexed 15, `setPipeline` 49. 큐 완료 p50·p95는 6.3·7.3 ms(Ganesh 4.5·5.2). **Blur:** 패스 24, `createBindGroup` 7, `mapAsync` 5, R8 3회(126,976 B), draw 45 + 9. 큐 완료 5.6·8.3(Ganesh 5.8·6.8). **Testbed:** 패스 2, `createBindGroup` 2, `mapAsync` 3, R8 1회(124,928 B), draw 32 + 19. 큐 완료 6.9·13.6(Ganesh 5.7·8.7). R8 쓰기는 2048×2048 텍스처의 일부를 모든 프레임에서 다시 쓴다. 교체 전 Graphite의 호출 수는 이번에 다시 세지 않았다. |
| 시작 시간 | Testbed 3, DPR 2, 매번 새 컨텍스트로 탐색부터 글자가 있는 첫 프레임 완료까지 5회 중앙값. Ganesh 761 ms, Graphite 1014 ms. 교체 전 빌드는 737 ms, 995 ms. |
| 런타임 크기 | 런타임 다섯 파일 8,302,045 B(gzip 3,019,442)에 어댑터 청크 128,739 B(44,684)를 더해 8,430,784 B(3,064,126)다. `skia-wasm.wasm`이 6,586,623 B(2,400,308), `image-codec.wasm`이 1,488,546 B(565,065)다. 교체 전은 두 파일 9,543,243 B(3,619,728)였다. raw 11.7%, gzip 15.3% 줄었다. |
| Wasm 메모리 | Testbed 홈을 4초 둔 뒤 Skia 21,233,664 B, 코덱 1,376,256 B다. 교체 전 Graphite는 9,633,792 B(코덱 포함 한 모듈), Ganesh의 CanvasKit은 134,217,728 B였다. 표면 검사와 `render-backends`는 두 모듈의 메모리를 따로 본다. |
| Windows 앱 | Testbed3 release(`graphite-webgpu`). 프로필 `graphite-webgpu`, 렌더러 `Skia Graphite on Dawn (skia-wasm 0.3.0) WebGPU bgra8unorm`, 요청은 `runtime/graphite`의 다섯 파일과 매니페스트, 실패와 미지원 명령 0. 눈으로 본 것: 홈(조판 수정 뒤 "Icon"·"Filled tonal" 버튼 글자가 한 줄), 색 구성표, 모달 대화상자, 팝업 메뉴, DOM 앞 그림(iframe 위의 배경 흐림 패널, 둘째 캔버스), 네이티브 앞 그림(Win32 컨트롤 위의 흐림 패널, 네이티브 WebView2 위의 패널), 어두운 테마와 밝은 테마. 최소화한 뒤 복구하면 같은 표면 세대로 계속 그린다(받은 프레임 379 → 688, 실패 0). `frames testbed --attach`는 Ganesh 7.18(43.1), Graphite 7.68(42.8)로 +7.0%·−0.3%p이고, 같은 세션의 교체 전 실행 파일은 6.94(42.7), 7.24(41.9)로 +4.3%다. |
| 공급 비용 | 같은 입력으로 `build:sdk` 2초(런타임은 185 ms 동안 검증만 하고 그대로 둔다). `dist`·`runtime`·패키지 캐시를 지운 패키지 빌드 4초(TypeScript 1.2초, 런타임 2.0초. cargo 산출물은 남아 있다). 일반 `cleanup`(100개 대상, 17.7 GiB) 뒤 `npm ci` 4초(npm 캐시 사용), `build:sdk` 149초다. 그중 Graphite는 12.5초이고 나머지는 femtovg-web 67.6초, binding-parser 19.9초, sdk-wasm 16.2초, core 14.7초 등이다. 샘플 Web 빌드는 26~32초(SDK 묶기 약 12초, npm 설치 약 11초, Vite 약 2.5초)다. Windows 앱 빌드는 `cleanup` 뒤 218초(그중 OS 번들 206.5초), 그 뒤 108~121초다. w7.1에 적은 교체 전 455.8초는 캐시 상태를 모르는 값이라 비교하지 않는다. |
| 제거 | `Urivf/engine/graphite-web`의 `rust/` 16개 파일, `Cargo.toml`, `Cargo.lock`, WASI·libc 고지 네 개, `Urivf/eng/wasi-sdk.mjs`, `Urivf/eng/skia-binaries.mjs`와 두 테스트, `cleanup`의 Skia 아카이브 항목을 지웠다. femtovg의 `frame-wire`, 공용 wasm-bindgen 도구, 네이티브 Skia 공급은 그대로다. 외부 `WASI_SDK_PATH`는 건드리지 않았다. 쓰이지 않게 된 `%LOCALAPPDATA%\Urivf\skia-binaries`(아카이브 하나, 9.7 MB)는 작업 뒤 사용자의 요청으로 지웠다. |
| 최종 회귀 검사 | `cleanup` 뒤의 빌드에서 실행했다. 단위 검사 열 파일 159개 통과, 실패 0, 건너뜀 0. 코덱 `cargo test --locked` 6개 통과. 브라우저 검사 `femtovg-surfaces --renderer graphite`, `femtovg-ganesh --renderer graphite --scales 1,1.25,2`, `render-backends`, `graphite-effects`, `graphite-images`, `graphite-text`, `graphite-lifetime`, 앱 검사 `testbed`·`paths` 통과. 통계 값을 `undefined`로 바꾼 뒤에는 `build:sdk`, 단위 검사 159개, `femtovg-surfaces`(Graphite와 femtovg), `render-backends`, `graphite-lifetime`, `graphite-effects`, 네 샘플의 Web 빌드, 앱 검사 `testbed`·`cupertino`, Windows 앱 빌드(108초)를 다시 실행해 모두 통과했다. 어느 실행에도 `skip` 줄이 없다. |

**구현 방식.**

- **런타임 확인.** 빌드는 입력의 지문과 출력 폴더의 해시를 상태 파일에 적는다. 공급은 그 둘을 다시 계산해 다르면 멈춘다. 입력에는 패키지 버전, npm 패키지의 고정 값, 고지 파일, 코덱 소스와 Rust 도구가 들어간다.
- **서비스 워커.** 기본이 아닌 프로필의 런타임은 선택적 파일이며 처음 요청될 때 저장한다. 새 버전을 설치할 때는 런타임 폴더별로, 이전 버전의 캐시에 그 폴더의 파일이 하나라도 있으면 새 파일을 함께 받는다. 파일 이름이 바뀐 버전도 이전 버전이 저장한 매니페스트로 알아본다.
- **글자 폭.** 배포본의 SkParagraph는 조판 폭을 정수로 내림하고 끌 수 없다. [`text.ts`](Urivf/engine/graphite-web/src/text.ts)는 폭 위의 정수로 조판하고, 요청한 폭을 0.01 넘는 줄이 생기면 폭 아래의 정수로 다시 조판한다. 가운데·오른쪽 맞춤 줄은 늘어난 폭에 맞춤 비율을 곱한 만큼 되돌린다. 선택 상자, 글자 위치 조회와 그리기에 같은 이동을 적용한다.
- **통계.** Skia가 알려 주지 않는 `EngineTextureStats.glyphAtlasBytes`와 `EngineFrameResult.glyphs`는 `undefined`다. 진단의 `glyphs`는 한 결과라도 값이 없으면 `undefined`가 되고 `textureBytes`는 아는 값만 더한다. 프레임 측정 도구는 wasm-bindgen 접착 코드가 없는 엔진의 `engineWasm`·`stage`·`present`를 0 대신 생략한다.

**찾아서 고친 것.**

- **글자가 다음 줄로 넘어갔다.** 위젯이 문단의 고유 폭(예: 27.44)으로 다시 조판하면 Skia가 폭을 27로 내림해 "Icon", "Filled tonal" 같은 한 줄 글자가 두 줄이 됐다. Testbed 홈에서 Ganesh와 상자가 다른 의미 노드가 45개였다. w7.5의 Windows 앱 확인에서는 이를 놓쳤다. 수정 뒤 5개가 남으며 원인은 아래의 0.01 반올림이다.
- **맞춤으로 옮긴 줄의 반 자간.** Skia는 줄을 첫 글자 자간의 절반만큼 안쪽에서 시작하고, 맞춤으로 줄을 옮기면 그 값을 덮어쓴다(`TextLine.cpp`의 `fShift`). 폭 위의 정수로 조판하면 원래 옮겨지지 않을 줄이 옮겨져 0.05픽셀 어긋났다. 한 줄 문단은 그 값을 계산해 맞춘다. 새 검사 `Graphite lays text out at widths between whole numbers`가 여섯 글자열, 세 맞춤, 정수가 아닌 폭에서 Ganesh와 0.022픽셀 이내인지 본다.
- **서비스 워커가 선택적 파일 가운데 첫 파일 하나로 전체를 판단했다.** 런타임의 파일 이름이 바뀌면 쓰던 프로필의 런타임을 업데이트할 때 미리 받지 못했고, 선택적 런타임이 둘이면 하나의 결과가 둘 다에 적용됐다. 폴더별로 판단하게 고쳤다(`usedOptionalFolders`).
- **표면 검사와 `render-backends`.** 마지막 Wasm 메모리 하나만 보던 가정, `wgpu BrowserWebGpu` 문자열과 옛 파일 이름을 고쳤다.

**계획과 다른 것.**

- **Cupertino 홈은 성능 목표에 미달한다.** 교체로 좋아지지도 나빠지지도 않았다(교체 전 +27%, 지금 +29%). 늘어난 쪽은 JS이며 후보는 TypeScript 재생과 프레임 디코딩, 프레임당 `createBindGroup` 7회와 `mapAsync` 4회다. 어느 것이 얼마인지는 나누지 못했다. 계획에서 기대한 바인드 그룹 비용 감소는 이 수치로 확인되지 않았다.
- **폭이 0.01 단위로 반올림되어 나온다.** 문단의 고유 폭이 27.4361이 아니라 27.44로 나오고, Chrome이 상자를 1/64픽셀로 맞추면서 Testbed 홈의 의미 노드 5개가 0.02픽셀 다르다. 글자 하나당 0.005픽셀 이내이며 픽셀 비교 수치는 바뀌지 않았다.
- **양쪽 맞춤 줄은 요청한 폭 아래의 정수까지만 늘어난다.** 폭이 120.62이면 줄이 120에서 끝난다(1픽셀 미만). 늘어난 줄은 옮길 수 없어 아래 정수로 조판한다.
- **가운데·오른쪽 맞춤의 여러 줄 문단에서 폭을 꽉 채운 줄은 자간의 절반만큼 왼쪽에 놓인다.** 한 줄 문단만 맞췄다. 여러 줄에서는 어느 줄이 옮겨졌을지 배포본에서 알 수 없다.
- 위 세 가지에 필요한 export는 **SkParagraph의 폭 내림을 끄는 설정**(`ParagraphStyle`의 rounding hack 해제)이다. 배포본에 없고 어댑터에서 구현할 수 없다. 실패 입력은 정수가 아닌 폭의 양쪽 맞춤 문단과, 자간이 있고 줄이 폭을 꽉 채우는 가운데·오른쪽 맞춤의 여러 줄 문단이다.
- **프레임 디코딩 비용은 따로 재지 못했다.** `stage`의 p95로만 적었다.
- 호스트는 Windows의 Chromium과 Tauri WebView2만 확인했다.

**아직 확인하지 않은 것.** Android WebView와 휴대폰의 Chrome, Safari와 Firefox, 지원하는 가장 낮은 브라우저 버전. Cupertino2·ShallowWater의 Windows 앱. 마지막 통계 변경 뒤에 다시 빌드한 Windows 실행 파일을 여는 것(빌드만 확인했다). 교체 전 Graphite의 GPU 호출 수와의 대조. 그림 96 MiB 한도, 이미지를 표본으로 쓰는 글자 paint, 가변 글꼴 축과 OpenType feature의 픽셀. 정지 화면에서 WebGPU 장치를 잃으면 다음 프레임에서야 복구되는 것(w7.2, SDK의 기존 동작)은 그대로다.
