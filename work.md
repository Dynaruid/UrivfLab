# work. Urivf 셰이더를 WGSL로 통일하고 빌드 전에 자동 컴파일하기

2026-12-31 KST · UrivfLab · 검토 기준 `main`의 `b6c61cf` · **w1~w5 구현·검증 완료**

**개발자는 효과당 WGSL 원본과 효과 정의만 관리한다.** SDK와 앱의 기존 빌드 명령을 실행하면 필요한 셰이더와 바인딩을 먼저 생성한다. 셰이더를 고친 뒤 개발자가 변환 명령을 따로 실행하거나 SkSL과 WGSL 양쪽에 같은 수식을 반영할 일이 없어야 한다.

**변환기 수정 범위** — w1~w5 전 과정에서 WGSL 전환에 필요하면 [Urivf.Wgsl](tools/Urivf.Wgsl)과 [Urivf.FrameworkToTypeScript](tools/Urivf.FrameworkToTypeScript) 자체를 수정할 수 있다. 변환 규칙, 코드 생성기, 템플릿, 바인딩·자산 매핑, 생성물 검사와 관련 테스트까지 포함한다. 기존 변환 결과가 전환을 가로막으면 원인이 되는 생성 규칙을 고치고 해당 산출물을 다시 만든다.

| 단계 | 작업 | 완료를 판단할 결과 | 상태 |
| --- | --- | --- | --- |
| w1 | WGSL에서 SkSL을 생성하는 경로 구현 | Graphite 그림자와 두 Skia 렌더러의 필터·합성 확인 | 완료 |
| w2 | SDK·패키지·앱 빌드에 자동 생성 연결 | 초기 빌드, 변경분 재생성, 설치형 CLI, 개발 서버 갱신 확인 | 완료 |
| w3 | Core와 렌더러 전환 | 공용 블러·합성·Graphite 그림자가 생성물 사용 | 완료 |
| w4 | Flutter 변환기·Material·샘플·테스트 전환 | 재생성 후에도 WGSL 단일 원본 유지 | 완료 |
| w5 | 기존 생성 경로 정리와 제품 검증 | 패키지 공급, 네 렌더 프로필, 화면 회귀 결과 기록 | 완료 |

**w1~w5를 마쳤다.** 직접 작성한 SkSL은 0개, 수동 셰이더 빌드 단계는 0개다. 결과는 [완료 보고](#완료-보고--2026-12-31)에 있다. 효과 정의와 WGSL을 소유 패키지나 앱의 `assets/shaders`에 추가하면 [generate.ts](tools/Urivf.Wgsl/generate.ts)가 모듈을 만든다. 한 정의에 `webgpu-fragment`와 `skia-runtime`을 함께 요청하고, 생성된 효과 하나를 `RuntimeShader`나 `ImageFilter.shader`에 넘기면 네 프로필에서 그려진다. [정의 형식과 생성 규칙](tools/Urivf.Wgsl/README.md)

## 1. 전환 범위와 실행 방식

직접 작성한 `.sksl`은 w1 전 17개에서 **8개**로 줄었다. Material에 1개, 샘플에 4개, 테스트에 3개가 남았고 Core와 렌더러에는 없다. [Core의 공용 모듈](Urivf/src/ui/skia-shaders.ts)을 계속 사용하고, 두 Skia 패키지에 같은 효과를 따로 생성하지 않는다.

| 프로필 | 전환 후 실행 경로 |
| --- | --- |
| `ganesh-webgl2` | CanvasKit의 페인트·레이어·내장 효과는 생성된 SkSL을 `RuntimeEffect.Make`에 전달한다. 디스플레이 배경의 기존 WebGL2 효과는 생성된 GLSL ES 3.00을 쓴다. |
| `graphite-webgpu` | Skia의 그림자 메시·페인트·자식 셰이더 합성에는 생성한 SkSL을 쓴다. 독립 WGSL 효과는 기존 [WebGPU 패스](Urivf/engine/graphite-web/src/passes.ts)에서 실행한다. |
| `femtovg-webgpu` | WGSL과 생성된 바인딩 정보를 wgpu에 전달한다. |
| `femtovg-webgl2` | 같은 WGSL을 wgpu의 WebGL2 경로로 전달한다. Ganesh용 GLSL을 이 경로에 넣지 않는다. |

- 기본 `ganesh-webgl2`, 앱의 `renderProfiles` 선택과 복수 프로필 구성을 유지한다. 사용하지 않는 렌더러를 새로 설치하거나 효과가 실패했을 때 렌더러를 바꾸지 않는다.
- [Skia RuntimeEffect](https://skia.org/docs/user/sksl/)는 도형의 로컬 좌표와 다른 셰이더를 받아 Skia의 그리기 과정에 참여한다. 이 동작을 유지하기 위해 SkSL은 **자동 생성된 런타임 입력**으로 남긴다. [Ganesh의 레이어 처리](Urivf/engine/skia-web/src/scene-effects.ts)와 [Graphite의 텍스트·레이어 제약](Urivf/sdk/src/backends/browser/graphite/support.ts)을 고려해 기존 그리기를 일괄적으로 화면 전체 패스로 바꾸지 않는다.
- 빌드 시 WGSL 검사, 대상별 소스 생성, 입출력 배치 계산과 패키징을 완료한다. 실제 기기의 [WebGPU 모듈·파이프라인 생성](https://www.w3.org/TR/webgpu/#shader-module-creation), WebGL2 링크, Skia 효과 컴파일과 캐시는 실행 시 남는다. 첫 프레임 지연 해소는 별도로 측정해야 한다.

## 2. w1 — 빌드 컴파일러와 효과 정의

### 컴파일러

[Urivf.Wgsl CLI](tools/Urivf.Wgsl/cli.ts)의 `validate`, `compile`, `module`은 기존 schema 1과 대상별 schema 2를 구분한다. 기존 WebGL2 출력은 `naga-wasi-cli`를 사용한다. schema 2는 [빌드용 WASM](tools/Urivf.Wgsl/sksl/src/lib.rs)에서 WGSL을 검증하고 `skia-runtime`을 요청할 때 [SkSL 출력기](tools/Urivf.Wgsl/sksl/src/writer.rs)를 실행한다.

1. `tools/Urivf.Wgsl` 아래에 Naga의 WGSL 파서와 검증된 중간 표현을 사용하는 **빌드 전용 SkSL 출력기**를 둔다. 현재 `naga-wasi-cli`는 변환 결과 파일만 주므로 중간 표현이 필요한 부분은 Rust의 `naga` 라이브러리를 직접 사용하고 Node가 호출하는 WASM으로 배포한다. 빌드 도구와 앱 런타임의 의존성을 분리한다.
2. 최초 지원 범위는 저장소 효과에 필요한 벡터·행렬·함수·분기·범위가 정해진 반복문·수학 함수·색상·자식 샘플링이다. 타입과 평가 순서를 보존하고, 선택한 진입점에서 쓰는 함수와 자원만 내보낸다. GLSL 문자열의 정규식 치환이나 효과 이름별 SkSL 본문 삽입에 의존하지 않는다.
3. 기존 WGSL → WebGL2 경로와 CLI 사용법을 유지한다. SkSL이 필요한 진입점에만 변환 가능한 문법을 적용한다. 지원하지 않는 연산, 바인딩 누락, 잘못된 진입점은 파일·위치·대상·사유를 포함한 빌드 오류로 돌려준다. 자동으로 원본 이미지를 통과시키거나 지난 생성물을 채택하지 않는다.

### 원본과 생성물

- 소유 패키지 또는 앱의 `assets/shaders`에 `*.wgsl`과 `*.effect.json`을 둔다. 기존 `assetId`, `entryPoint`, `requiredBackends`를 유지하고, 새 정의에는 원본 상대 경로, Skia 출력 여부, 좌표 종류, 순서가 있는 자식 입력을 명시할 수 있게 한다. 동일 WGSL의 여러 진입점은 정의별로 독립 컴파일한다. 기존 정의 해석과 새 형식을 구분한다.
- **페인트·필터**는 로컬 좌표를 받는 WGSL 함수에 계산을 둔다. WGSL 패스는 UV와 프레임 정보로 로컬 좌표를 만들고 SkSL은 `main`이 받는 좌표를 쓴다. 입력 이미지의 로컬 좌표 샘플은 WGSL에서 해당 이미지의 UV로, SkSL에서 해당 자식의 `eval(point)`로 변환한다. 이미지별 변환, 위아래 방향, 픽셀 중심, 경계 처리와 미리 곱한 알파를 명시한다.
- **메시**는 보간된 정점 좌표를 그대로 사용한다. **합성**은 `original/filtered` 또는 `fine/coarse` 순서로 자식 둘을 받는다. 자식은 또 다른 Skia 셰이더일 수 있다. 이를 임시 텍스처로 강제 변환하지 않는다. 두 입력은 우선 Skia 출력에만 필요하다. 기존 단일 입력 WGSL·WebGL2 실행 경로에는 지원하지 않는 다중 입력 프로그램을 보내지 않는다.1
- WGSL 구조체 오프셋, GLSL `std140` 오프셋·행렬 간격, SkSL의 평탄화한 float 순서·개수와 자식 순서를 같은 정의에서 산출한다. 실제로 필요한 대상만 생성한다. Skia 전용 효과에도 GLSL 출력을 강제하는 현재 검사를 분리한다.
- 출력 모듈은 필요한 WGSL·GLSL·SkSL, 진입점과 바인딩을 묶는다. 기존 `EffectAsset`과 `WgslEffectAsset`의 해석을 유지하고 Skia 출력은 별도 필드로 구분한다. 스칼라 배열과 파라미터 바이트를 구분하며 기존 [효과 직렬화](Urivf/src/ui/webgl2-effect.ts)의 오프셋과 길이 제한을 검사한다.

**w1 완료 기준** — `shadow_falloff`의 6개 float와 메시 좌표, `probe`의 2×2 행렬과 녹색 채널 배율 1개, `backdrop_mix`의 두 자식과 투명도 1개를 검증한다. 공용 효과는 Ganesh와 Graphite에서 각각 컴파일하고, 그림자는 Graphite의 실제 메시로 그려 Ganesh의 `drawShadow`와 비교한다. 지원하지 않는 WGSL 예제는 지정한 대상에서만 명확히 실패해야 한다.

**변환기가 지원하지 않는 효과** — 좌표 변환이나 자식 입력이 보존되지 않으면 파서·중간 표현·출력기·바인딩 중 의미가 달라지는 지점을 찾아 수정하고 해당 효과를 다시 생성해 검증한다. 두 입력 합성에 별도 GPU 패스가 필요해지는 경우에는 패스 수와 픽셀 차이를 확인한다. 실제 제약이 남은 효과만 기존 경로를 유지하고 미완료 사유를 기록한다.

### w1 검증 결과 · 2026-12-31

- [Graphite 그림자](Urivf/engine/graphite-web/src/shadow.ts)는 메시 보간 좌표와 색상 4개·보정 계수·테이블 선택값을 생성한 SkSL에 전달한다. [Core 합성](Urivf/src/ui/skia-shaders.ts)은 두 렌더러가 공유한다. [probe](Urivf/tests/effects/probe.wgsl)는 행렬과 녹색 배율을 같은 함수에서 계산한다. 배율은 WGSL 16바이트, std140 32바이트, Skia float 인덱스 4에 있다.
- Core·Graphite·Ganesh 개별 빌드, `npm run build:sdk`, WGSL 도구 타입 검사, Rust Clippy와 변경 코드 lint 통과. [컴파일러](tools/Urivf.Wgsl/compiler.test.mjs)와 `render-supply`, `variable-blur`, `femtovg-wire`, `web-resource-service`의 Node 테스트 22개 통과. 중첩 반복문과 변수 갱신 전후 값을 CanvasKit 픽셀로 확인했다. 미분 연산은 WebGL2에서 성공하고 Skia에서 위치와 사유를 출력하며 실패했다.
- Windows Chromium의 [렌더러 비교](Urivf/tests/femtovg-ganesh.browser.mjs)에서 `shadows --renderer graphite` 64프레임의 Ganesh 대비 최대 채널 차이는 3, 최악 프레임의 평균 차이는 0.17이었다. `"generated effects" --renderer graphite`는 1.25배·2배, 밝고 어두운 배경의 4프레임에서 최대 차이 1이었다. 비대칭 행렬과 불투명도 0·64/255·1을 각각 예상 색상과 대조했다.
- `graphite-effects.browser.mjs`의 SkSL·WGSL float·바이트 경로와 오류 복구, `femtovg-surfaces.browser.mjs` 기본 실행과 `--renderer graphite`가 통과했다. `check-webgl2.ts`의 Chrome 2×2 픽셀도 일치했다.
- 생성 모듈과 테스트 자산은 w1에서 CLI로 갱신했다. 일반 빌드의 셰이더 자동 생성·캐시·설치형 CLI는 w2 범위다. Windows WebView2와 Android 앱은 이번에 실행하지 않았다.

## 3. w2 — 빌드 전 작업과 공급

공통 생성 함수를 SDK 빌드와 설치된 앱 CLI 양쪽에서 호출한다. 일반 빌드에 별도의 수동 명령이 필요하지 않아야 한다.

| 진입점 | 연결할 위치와 동작 |
| --- | --- |
| `npm run build:sdk`, 개별 패키지 `build`·`prepack` | [build-sdk.mjs](Urivf/eng/build-sdk.mjs)와 개별 빌드가 만나는 [buildWorkspacePackage](Urivf/eng/build-packages.mjs)에서 `buildPackage`가 입력을 계산하기 전에 소유 패키지의 효과를 생성한다. |
| SDK 공급·샘플 준비 | [prepare-sample.mjs](Urivf/eng/prepare-sample.mjs)는 `npm pack --ignore-scripts`를 사용한다. 빌드를 생략하는 경로도 원본과 생성물의 일치를 확인한 뒤 압축한다. |
| 앱 `prepare`·`build`·`pack`·`run` | [web-runner.mjs](Urivf/sdk/tooling/cli/src/web-runner.mjs)의 준비 단계와 `publishFrontend`에서 `frontendInputs`와 캐시 판정 전에 처리한다. [Tauri](Urivf/sdk/tooling/cli/src/tauri-runner.mjs)가 공유하는 native 경로와 기존 산출물만 사용하는 경로를 구분한다. |
| 앱 `dev` | `openVite` 전에 최초 생성하고 [Vite 감시 경로](Urivf/sdk/tooling/vite/src/config.mjs)에 원본·정의·공통 함수의 추가·변경·삭제를 연결한다. 생성물 변경으로 다시 컴파일되는 순환을 막고 오류 수정 후 화면을 갱신한다. |
| 테스트·직접 타입 검사 | 생성물이 없는 체크아웃에서도 테스트용 효과와 타입을 준비한다. 브라우저 테스트의 직접 진입점과 앱 `typecheck`에서도 수동 사전 생성이 필요 없는지 확인한다. |

**배포 방식.** 현재 CLI는 저장소 상대 경로로 `publication.mjs`를 불러온다. 컴파일 라이브러리를 분리하고 설치형 `@urivf/cli`에 실행 가능한 JS와 컴파일러 WASM, 필요한 의존성·라이선스를 함께 공급한다. 설치한 앱에서 저장소의 `tools`, Rust 툴체인 또는 전역 명령을 찾지 않게 한다. 셰이더가 없는 앱은 컴파일러를 로드하지 않는다. 브라우저·WebView 번들에는 컴파일러가 들어가지 않는다.

**생성물과 캐시.**

예를 들어 Core의 `assets/shaders/bounded_blur.wgsl`과 `bounded_blur.effect.json`을 읽어 `src/ui/effects/bounded-blur.effect.ts` 하나를 생성한다. [기본 프로그램 등록](Urivf/src/ui/builtin-effects.ts)은 여기서 WGSL과 배치를, [이미지 필터](Urivf/src/ui/image-filter-shaders.ts)는 같은 모듈에서 SkSL을 읽는다. 이 경로가 전환된 뒤에는 `bounded_blur.sksl`을 별도로 배포하지 않는다.

1. SDK는 기존 `src/ui/effects/*.effect.ts` 방식을 활용하고 패키지·앱은 소유자별 생성 디렉터리에서 정적 import할 수 있게 한다. 생성 경로는 효과 정의에서 결정한다. 개발자가 `dist/*.js` 경로를 관리하지 않는다. 자동 생성 파일은 원본 탐색에서 제외한다.
2. [패키지 입력](Urivf/eng/package-build-inputs.mjs)과 [앱 입력](Urivf/sdk/tooling/cli/src/frontend-inputs.mjs)에 원본·공통 함수·정의·진입점·대상·컴파일러 버전과 실제 바이너리·변환 규칙을 반영한다. 변경이 없으면 컴파일과 파일 쓰기를 생략한다. 한 원본을 공유하는 효과는 함께 무효화한다.
3. [공급 검사](Urivf/eng/package-source-inputs.mjs)를 확장해 원본 → 생성 모듈 → 배포 JS의 일치를 확인한다. 삭제한 효과의 소유 생성물만 정리한다. 경로 이탈, 심볼릭 링크 우회, 출력 충돌과 수동 파일 덮어쓰기를 차단한다.
4. 기존 빌드 잠금 안에서 임시 위치에 생성해 검증 후 교체한다. 실패·취소 시 불완전한 결과를 배포하지 않는다. 임시 파일과 이전 출력은 `finally`에서 정리한다.

**w2 완료 기준** — 최초 빌드 성공, 같은 입력으로 재빌드 시 셰이더 컴파일 0회, WGSL만 수정해도 재생성, 정의·공통 함수 변경과 원본 삭제 반영, 오류 후 정상 복구를 확인한다. SDK를 설치한 샘플에서 Web과 Tauri 프런트엔드가 같은 생성 절차를 사용해야 한다.

### w2 구현과 검증 결과 · 2026-12-31

**구현**

- 생성·캐시·감시는 [generate.ts](tools/Urivf.Wgsl/generate.ts), 설치형 컴파일러 조립은 [build.ts](tools/Urivf.Wgsl/build.ts)가 맡는다. 원본은 모두 TypeScript와 Rust다. Node가 `node_modules`의 TypeScript를 실행하지 않으므로 타입 검사를 통과한 뒤 JS로 바꿔 `@urivf/cli`의 `compiler/`에 넣는다. SDK 빌드도 이 복사본을 사용한다.
- Core는 `src/ui/effects`, 다른 패키지와 앱은 `src/effects`에 `<이름>.effect.ts`를 만든다. 앱의 생성물은 git에서 제외했다. Core·Graphite 생성물도 뒤이어 git에서 제외했다. Ganesh의 WebGL2 경로가 쓰지 않는 Core 효과 7개는 schema 2의 `webgpu-fragment` 전용으로 바꿔 GLSL을 뺐다.
- 정의에 `common`을 추가했다. 공통 파일은 원본 뒤에 붙이고 오류는 원래 파일과 줄로 표시한다. schema 1에서도 `source`를 지정할 수 있다.
- `urivf types --app .`을 추가하고 앱 템플릿과 네 샘플의 `typecheck`에 연결했다.
- Shallow Water의 효과 6개와 Testbed 3의 `tint-counterpart`를 자동 생성으로 바꾸고 수동 산출물 폴더를 지웠다. 테스트의 `probe`·`quadrants`는 [실행할 때 컴파일](Urivf/tests/effects/compile.ts)한다. Testbed 3의 `tint`는 원본이 `tools`에 있어 w4까지 기존 산출물을 쓴다.

**확인한 결과**

| 항목 | 결과 |
| --- | --- |
| 최초 생성 | Core 8개, Graphite 1개, 샘플 7개, 테스트 2개의 값이 기존 산출물과 모두 같다. 컴파일러와 생성 모듈을 지운 상태에서도 `npm run build:sdk`가 성공했다. |
| 같은 입력으로 재빌드 | SDK와 Shallow Water Web 모두 셰이더 컴파일 0회, 파일 쓰기 0회 |
| 변경 반영 | WGSL·정의·공통 함수 변경, 원본 공유, 삭제, 실패 후 복구, 취소, 수동 파일 보호, 이름 충돌, 경로 이탈과 폴더 링크를 [생성기 테스트](tools/Urivf.Wgsl/generate.test.mjs)로 확인했다. |
| 공급 검사 | Core의 WGSL만 바꾸고 빌드 없이 `prepare:sample`을 실행하면 실패한다. Core 개별 빌드는 바뀐 효과 1개만 다시 만든다. |
| 앱 빌드 | Shallow Water Web, Testbed 3·Cupertino 2의 Windows 프런트엔드가 같은 생성 함수로 빌드된다. Shallow Water의 Web·Windows 결과물에 컴파일러가 들어가지 않았다. |
| 설치형 CLI | 저장소 밖에서 Cargo를 뺀 환경으로 Shallow Water의 Windows 프런트엔드를 빌드했다. `urivf create`로 만든 새 앱에 효과를 추가하고 `npm run typecheck`까지 통과했다. 효과가 없는 앱은 컴파일러를 불러오지 않는다. |
| 개발 서버 | Shallow Water를 Chromium에서 열고 WGSL 수정, 오류 표시, 복구, 효과 추가·삭제를 확인했다. 수정 한 번에 생성 한 번이며 대기 중에는 실행되지 않는다. |
| 테스트 | `npm run test:node` 501개, 린트, 형식 검사, `graphite-effects`, `femtovg-ganesh "generated effects" --renderer graphite`, `femtovg-surfaces` 기본·Graphite 통과 |

**남은 사항**

- Shallow Water의 개발 모드는 스크롤 시맨틱스의 디버그 검사(`All viewport semantics children must have the two-pane tag`)에 걸려 화면이 뜨지 않는다. 릴리스 빌드는 정상이다. w2에서 바꾸지 않은 코드에서 발생하며, 전환 전 커밋으로 재현해 보지는 않았다. 위 개발 서버 확인은 테스트 브라우저에서 이 검사만 건너뛰고 진행했다.
- Windows 앱 창과 Tauri `dev`, Android·iOS·macOS·Linux는 실행하지 않았다. Tauri `dev`는 Web과 같은 `openVite`를 거친다.
- Shallow Water는 schema 1을 유지한다. schema 2의 WebGL2 16,384자 제한을 넘기 때문이며, 앱의 `compactFragment`를 빌드로 옮기는 w4에서 함께 정리한다.

## 4. w3 — Core와 렌더러 전환

[공용 모듈](Urivf/src/ui/skia-shaders.ts)과 [이미지 필터 모듈](Urivf/src/ui/image-filter-shaders.ts)의 내부 진입점은 유지한다. 각 렌더러의 리소스 수명, 캡처 범위와 패스 순서를 유지하면서 직접 읽던 SkSL을 생성된 값으로 교체한다.

| 기존 SkSL 원본 | WGSL 전환 시 보존할 동작 |
| --- | --- |
| `bounded_blur` | [기존 WGSL](Urivf/assets/shaders/bounded_blur.wgsl)의 25개 샘플과 9개 float를 사용한다. Skia의 경계 판정 보정과 WGSL의 픽셀 중심 복원을 각각 유지한다. 보정값이 실제 샘플 위치를 옮기면 안 된다. |
| `passthrough`, `backdrop_mix` | 한 자식의 원본 반환과 두 자식의 투명도 혼합을 구분한다. 배경 불투명도 0·중간·1, 격리 레이어, 기존 명시적 대체 동작을 확인한다. |
| `variable_blur_ramp`, `variable_blur`, `variable_blur_mix` | 위치별 sigma 계산을 공통 WGSL 함수로 둔다. 방향별 Gaussian, 빠른 샘플 쌍, sigma 상한, 선형·분산 보간을 각각 보존한다. 문자열로 공통 코드를 이어 붙이는 부분을 제거한다. |
| `blur_resample` | Skia의 축소·확대 탭과 가중치, 홀수 크기 반올림, Dual Kawase 복원 단계를 보존한다. 기존 femtovg의 가중 리샘플링과 다른 연산에는 별도 WGSL 진입점을 둔다. |
| Graphite `shadow_falloff` | Graphite 패키지가 소유한다. 색상 4개, 보정 계수와 테이블 선택값을 순서대로 바인딩한다. 128단계 감쇠 계산, 주변광·직사광 메시, 복잡한 경로의 블러 처리, Ganesh의 기존 `drawShadow` 호출은 유지한다. |

**가변 블러에서 특히 주의할 점.** [Ganesh](Urivf/engine/skia-web/src/variable-blur.ts)와 [Graphite](Urivf/engine/graphite-web/src/variable-blur.ts)는 서로 다른 레벨을 자식으로 혼합한다. [femtovg](Urivf/engine/femtovg-web/rust/effect.rs)는 각 레벨에 가중치를 곱해 더하며 `dualKawase`도 Gaussian 레벨로 처리한다. 따라서 파일 이름이 같은 WGSL을 그대로 연결하면 결과가 달라진다. 공통 수식은 공유하되 실제 연산이 다른 패스는 각자의 입력과 알고리즘을 보존한다. 동일한 float 개수만으로 호환성을 판단하지 않는다.

### 런타임 연결

- [RuntimeShader](Urivf/src/ui/shader.ts)와 [ImageFilter](Urivf/src/ui/image-filter.ts)가 생성한 효과 하나에서 필요한 SkSL·GPU 프로그램·uniform 정보를 가져오게 한다. 저장소 안의 호출자는 SkSL 문자열과 대응 WGSL 자산을 각각 전달하지 않는다. 기존 외부 호출 형식과 WGSL 전용 효과의 작동은 유지한다.
- [프레임 인코딩](Urivf/src/ui/paint-effects-wire.ts)의 레코드 수 계산과 실제 기록에 같은 선택 조건을 사용한다. SkSL 가능 여부와 `gpuInput` 바이트 경로를 구분한다. WebGL2 배경, 격리 자식, 텍스트·레이어 페인트, 네이티브 뷰 전경을 확인한다.
- [기본 프로그램](Urivf/src/ui/builtin-effects.ts)의 ID 1~7과 앱 시작 ID 16, [SkSL 길이 제한](Urivf/src/ui/paint-effects-data.ts) 16,384자, WebGL2 직렬화 16,384자, GPU 프로그램 65,536자 제한을 유지한다. 변환 결과를 프레임마다 다시 조립하지 않는다.
- 이미 WGSL인 내장 Gaussian·색상·행렬·형태학 효과도 w2의 생성 절차에 넣는다. [Graphite](Urivf/engine/graphite-web/src/passes.ts)와 [femtovg](Urivf/engine/femtovg-web/rust/passes.rs)의 인라인 WGSL 중 동일한 전체 화면 정점·캡처 코드는 공통 `.wgsl` 원본으로 빼고, femtovg 합성은 전용 파일로 둔다. 이들은 엔진 내부 정점·캡처 프로그램이므로 일반 단일 입력 효과 정의와 구분한다. TS 임베딩과 Rust `include_str!` 양쪽의 변경 감지에 넣고 [WASM 빌드 입력](Urivf/eng/build-femtovg.mjs)에도 포함한다.

**w3 완료 기준** — 기본 블러와 `full`, `adaptive`, `fastAdaptive`, `quarter`, `dualKawase`가 전환 전 각 프로필의 결과를 유지한다. 수평·수직·역방향, 경계, 회전과 배율 변화에서 기존 픽셀 검사를 통과한다. 셰이더 전환만으로 추가된 화면 전체 패스, CPU 픽셀 읽기, 프레임당 재컴파일이 없어야 한다.

### w3 구현과 검증 결과 · 2026-12-31

**구현**

- Core의 SkSL 6개를 지우고 WGSL에서 생성한다. [bounded_blur](Urivf/assets/shaders/bounded_blur.wgsl)는 WGSL 패스와 Skia가 `blur_at`을 함께 쓰며 경계 판정 보정값만 다르다. 보정값은 판정에만 더하고 샘플 위치에는 더하지 않는다.
- 이름이 같아도 연산이 다른 두 패스는 원본을 나눴다. Skia는 [skia_variable_blur](Urivf/assets/shaders/skia_variable_blur.wgsl)와 [skia_blur_resample](Urivf/assets/shaders/skia_blur_resample.wgsl)을, femtovg는 기존 `variable_blur`와 `blur_resample`을 쓴다. sigma 계산과 Gaussian 탭은 [common](Urivf/assets/shaders/common)의 함수 두 개로 합쳤다. 문자열로 이어 붙이던 코드는 없앴다.
- `RuntimeShader`와 `ImageFilter.shader`가 [효과 하나](Urivf/src/ui/webgl2-effect.ts)에서 SkSL, GPU 프로그램과 float 개수를 읽는다. 개수, 좌표 종류, 자식 수가 맞지 않으면 만들 때 거절한다. 직접 작성한 SkSL 문자열을 넘기는 기존 형식과 WGSL 전용 효과도 그대로 작동한다. `boundedBlur`는 효과만 넘긴다. Shallow Water와 Testbed 3의 호출자는 w4에서 바꾼다.
- 레코드 수 계산과 기록은 이미 같은 함수로 선택하고 있어 [프레임 인코딩](Urivf/src/ui/paint-effects-wire.ts)은 바꾸지 않았다. 수신자 3종과 페인트 13종의 조합으로 두 값이 같은지 [테스트](Urivf/tests/runtime-effects.test.mjs)를 추가했다.
- Graphite와 femtovg의 전체 화면 정점·캡처 WGSL을 Core의 [effect_vertex](Urivf/assets/shaders/effect_vertex.wgsl)와 [effect_capture](Urivf/assets/shaders/effect_capture.wgsl)로 합쳤다. femtovg 합성은 [composite.wgsl](Urivf/engine/femtovg-web/rust/composite.wgsl)로 뺐다.
- 변환기에 규칙 두 가지를 추가했다. fragment가 Skia 함수를 직접 부르지 않아도 모든 자식을 읽는 함수를 함께 쓰면 받아들인다. 효과가 아닌 엔진 내부 모듈은 `webgpu-module`로 정의한다.
- 셰이더 원문이 바뀌어 femtovg의 [파이프라인 시드](Urivf/engine/femtovg-web/src/pipeline-seed.generated.ts)를 다시 기록했다. 파이프라인은 전과 같은 63개다.

**확인한 결과** — Windows 11, Chromium

| 항목 | 결과 |
| --- | --- |
| 전환 전후 픽셀 | [렌더러 비교](Urivf/tests/femtovg-ganesh.browser.mjs)에 블러 그룹 3개를 추가해 전환 전후를 각각 그렸다. 경계 블러 12프레임과 가변 블러 5종 60프레임은 네 프로필 모두 차이 0이다. 회전 24프레임은 Graphite가 차이 0, Ganesh가 `full` 2프레임에서 1픽셀이 1단계 다르다. |
| 조건 | 1.25배·2배, 밝고 어두운 배경, 세로, 가로 역방향, 영역 밖 경계. femtovg는 회전한 효과를 전환 전부터 거절하므로 회전은 Ganesh와 Graphite만 비교했다. |
| 비용 | 패스 수가 전환 전과 같다. 같은 프레임을 다시 그릴 때 새 셰이더·파이프라인과 CPU 픽셀 읽기는 0회다. |
| 실제 앱 | Cupertino 2의 가변 블러 다섯 품질은 1·1.25·2배에서 Ganesh와의 차이가 femtovg 0.24%, Graphite 0.004% 이하다. Testbed 3의 Scene Effects와 Shallow Water도 네 프로필에서 통과했다. |
| 변경 감지 | `effect_vertex.wgsl`에 주석을 넣고 `npm run build:sdk`를 실행하면 효과 1개만 다시 컴파일하고 femtovg WASM도 다시 빌드한다. 되돌리면 전과 같은 WASM이 나오고, 이어서 빌드하면 셰이더 컴파일과 파일 쓰기가 0회다. |
| 테스트 | `npm run test:node` 508개(컴파일러 테스트 포함), femtovg Rust 164개, 변환기 Clippy, 린트, 형식 검사, `graphite-effects`, `femtovg-ganesh` 전체 그룹(femtovg·Graphite), `femtovg-surfaces` 기본·Graphite, `femtovg-apps pipelines` 통과 |

**참고와 남은 사항**

- 기존 `bounded_blur.sksl`은 합을 `half`로 더했고 생성된 SkSL은 `float`를 쓴다. 이 PC에서는 결과가 같다. `half`를 16비트로 계산하는 휴대폰 GPU의 화면과 속도는 측정하지 않았다.
- 가변 블러에서 femtovg의 WebGPU와 WebGL2는 단계가 바뀌는 열 하나(23픽셀)가 최대 5단계 다르다. 전환 전에도 같았으므로 이 그룹의 허용치에 반영했다.
- `femtovg-apps effects`의 Shallow Water 비교는 화면에 적힌 프로필 이름까지 세어 한도 0.1%를 0.0018%p 넘었다. 이름 칸을 뺀 차이는 21픽셀 이하이며 검사도 그렇게 고쳤다.
- Windows WebView2, Android 앱, iOS·macOS·Linux는 실행하지 않았다.
- `*.sksl` 모듈 선언과 `eng/shader-assets.mjs`는 Material이 아직 쓰므로 계획대로 w5에서 정리한다.

## 5. w4 — Flutter 변환기·Material·샘플·테스트 전환

Flutter 원본을 갱신할 때는 [InkSparkle 생성기](tools/Urivf.FrameworkToTypeScript/generate-ink-sparkle-shader.ts)가 WGSL과 효과 정의를 출력하도록 바꾼다. [디자인 패키지 매핑](tools/Urivf.FrameworkToTypeScript/design-package-plan.mjs)과 [생성물 목록](tools/Urivf.FrameworkToTypeScript/design-inventory.mjs)도 새 경로를 참조하도록 맞춘다. 일반 SDK·앱 빌드는 저장소의 WGSL을 입력으로 사용하며 Flutter 변환기를 매번 실행하지 않는다.

| 대상 | 작업 | 확인할 결과 |
| --- | --- | --- |
| [Material InkSparkle](packages/material/src/ink-sparkle.ts) | `ink_sparkle`을 WGSL로 옮긴다. [기존 변환기](tools/Urivf.FrameworkToTypeScript/generate-ink-sparkle-shader.ts)와 [출처 기록](tools/Urivf.FrameworkToTypeScript/data/work8/w11-sparkle-shader-ownership.json)의 소유 관계를 함께 갱신한다. Flutter 원본 리비전·저작권·라이선스를 유지한다. | 임시 Flutter 체크아웃 없이 빌드된다. 28개 float 순서와 고정 시드에서 터치 반경, 파동, 반짝임과 종료 시점이 유지된다. 테스트는 `InkSparkle`을 직접 선택한다. |
| [Shallow Water](sample/urivf-shallow-water-app/assets/shaders) | `sand`, `float`, `seabed`의 WGSL을 기준으로 Skia 출력을 만든다. `sksl-counterparts.ts`와 `?raw` 이중 import를 제거한다. 수면·모래 조명은 `shallow-water.wgsl`의 서로 다른 진입점으로, 포인터 효과는 별도 원본으로 등록한다. | 모래·튜브·조명·조개·밸브·굴절을 확인한다. [앱의 compactFragment](sample/urivf-shallow-water-app/src/shallow-water.ts)가 하던 불필요한 코드 제거를 빌드로 옮겨 프레임 용량을 지킨다. |
| [Testbed 3](sample/urivf-testbed-app-3/src/scene-effects.ts) | `tint.sksl`과 `tint-counterpart.wgsl`을 하나로 통합한다. 별도의 배경용 `tint`는 파라미터가 다르므로 독립 효과로 유지하고 앱 소유 원본에서 빌드한다. | 격리된 자식의 색 변환, 가변 블러, 디스플레이 배경 효과가 각각 동작한다. 앱 설치본에서 저장소의 `tools` 경로에 의존하지 않는다. |
| [테스트 효과 4개](Urivf/tests/effects) | `probe`, `quadrants`, `white`를 WGSL에서 생성한다. `invalid.sksl`은 테스트에서 정상 생성물을 의도적으로 손상시켜 대체한다. | 잘못된 WGSL의 빌드 실패와 잘못된 SkSL의 실행 시 거절을 각각 검사한다. 직전 프레임 보존과 다음 정상 프레임 복구를 확인한다. |

**w4 완료 기준** — 동일한 Flutter 입력으로 재생성한 뒤 생성기의 `--check`가 통과하고 `.sksl` 원본이나 과거 import가 다시 생기지 않는다. 각 앱은 WGSL과 효과 정의만 있는 상태에서 빌드된다. 생성한 GLSL, 바인딩 JSON, 효과 TS와 매니페스트의 수동 동기화가 필요 없다.

### w4 구현과 검증 결과 · 2026-12-31

**구현**

- [InkSparkle 생성기](tools/Urivf.FrameworkToTypeScript/generate-ink-sparkle-shader.ts)를 TypeScript로 다시 썼다. Flutter의 `ink_sparkle.frag`를 [WGSL](packages/material/assets/shaders/ink_sparkle.wgsl)과 [효과 정의](packages/material/assets/shaders/ink_sparkle.effect.json)로 출력한다. uniform 13개는 location 순서 그대로 `Parameters` 구조체가 된다. Skia는 `ink_sparkle_local`에서, GPU 패스는 `ink_sparkle`에서 시작한다. 출력한 WGSL을 바로 컴파일해 float 28개의 이름·순서·개수를 확인하고, 다르면 파일을 쓰지 않는다. WGSL 도구의 타입 검사에 포함했다.
- [출처 기록](tools/Urivf.FrameworkToTypeScript/data/work8/w11-sparkle-shader-ownership.json)에는 Flutter 리비전, 원본의 git blob과 LF 기준 sha256, 생성기와 출력 두 개의 해시를 적는다. 이전 기록의 원본 해시는 같은 파일을 CRLF로 읽은 값이었다. 저작권과 라이선스 머리말은 WGSL에 그대로 있다. [디자인 패키지 매핑 기록](tools/Urivf.FrameworkToTypeScript/data/work8/w11-design-package-plan.json)의 자산 항목도 WGSL과 정의로 바꿨다. `design-package-plan.mjs`와 `design-inventory.mjs`는 셰이더 경로를 직접 적지 않아 고칠 곳이 없었다.
- [ink-sparkle.ts](packages/material/src/ink-sparkle.ts)는 생성된 효과 하나를 `RuntimeShader`에 넘긴다. uniform 계산은 바꾸지 않았다. 전에는 SkSL뿐이어서 femtovg가 거절하던 스플래시가 이제 femtovg 두 프로필에서도 그려진다.
- Shallow Water의 `sand`·`float`·`seabed`는 원본 하나에 Skia 함수(`*_local`)와 fragment를 함께 둔다. 정의 6개를 schema 2로 바꾸고 `.sksl` 3개, `sksl-counterparts.ts`, `?raw` import, 앱의 `compactFragment`를 지웠다.
- 앱이 하던 GLSL 축약은 컴파일러의 [glsl.ts](tools/Urivf.Wgsl/glsl.ts)로 옮겼다. schema 2의 WebGL2 출력에서 `main`이 닿지 않는 함수를 지우고 uniform 블록 인스턴스 이름을 줄이고 공백을 뺀다. schema 1 출력은 그대로다.
- Testbed 3는 `tint.sksl`과 `tint-counterpart.wgsl`을 [tint.wgsl](sample/urivf-testbed-app-3/assets/shaders/tint.wgsl) 하나로 합쳤다. 배경용 효과는 앱 소유의 [backdrop_tint](sample/urivf-testbed-app-3/assets/shaders/backdrop_tint.wgsl)로 두고 `tools`의 예제 경로와 수동 산출물 폴더를 쓰지 않는다. Scene Effects에 시드를 고정한 InkSparkle 칸을 추가했다.
- 테스트 효과 `quadrants`와 `white`는 WGSL에서 만든다. `invalid.sksl`은 지우고, 생성된 `quadrants` SkSL의 반환문을 테스트에서 망가뜨려 쓴다. 장치만 거절하는 WGSL도 같은 원본을 고쳐 만든다.
- SkSL 출력기(Rust)는 Skia 출력을 내는 새 원본 7개에 대해 고칠 것이 없었다.

**확인한 결과** — Windows 11, Chromium

| 항목 | 결과 |
| --- | --- |
| 생성기 | 고정 리비전의 `ink_sparkle.frag`로 다시 생성한 뒤 `--check`가 통과한다. Flutter 체크아웃 없이 `npm run build:sdk`가 성공했다. Core 14개와 Graphite 1개는 쓰기 0회, Material은 1개를 만들었다. 입력은 저장소 전체가 아니라 그 리비전의 파일 하나를 받아 썼고 git blob이 기록과 같다. |
| InkSparkle 값 | [위젯 테스트](packages/material/test/ink-sparkle.test.mjs)가 `InkWell`에 `InkSparkle.constantTurbulenceSeedSplashFactory`를 직접 지정한다. 96×64 상자의 (24, 20)을 누른 뒤 16·100·200·400·600 ms의 float 28개가 [기록한 값](packages/material/test/ink-sparkle-frames.mjs)과 같다. 누른 순간에는 반경과 불투명도가 0이고 노이즈 위상은 시드 1337에서 나온 1.337이다. 반경은 1까지 커지고 중심은 상자 가운데로 옮겨 간다. 617 ms의 마지막 프레임은 투명하고 그 뒤로는 그리지 않는다. |
| InkSparkle 전환 전후 | 직접 작성했던 SkSL과 생성한 SkSL을 같은 렌더러에서 그렸다. 5개 시점, 밝고 어두운 배경, 1.25배·2배의 20프레임이 Ganesh와 Graphite 모두 차이 0이다. |
| InkSparkle 렌더러 비교 | [렌더러 비교](Urivf/tests/femtovg-ganesh.browser.mjs)에 `ink wave`와 `ink sparkle` 그룹을 추가했다. 반짝임을 끈 파동은 Ganesh 대비 Graphite와 femtovg 모두 최대 1단계다. 반짝임 점은 네 경로가 서로 다른 픽셀에 찍는다. 같은 SkSL을 쓰는 Ganesh와 Graphite 사이도 그렇다. 밝기 총량은 0.1단계 안에서 같다. |
| Shallow Water | 전환 전 빌드와 같은 프로필끼리 비교하면 네 프로필 모두 차이 0이다. 프로필 사이의 차이도 전과 같은 6~21픽셀이다. 튜브 끌기와 조개 줍기가 네 프로필에서 통과했다. |
| Testbed 3 | Scene Effects의 미리보기 4개가 전환 전 빌드와 네 프로필 모두 차이 0이다. 화면 전체에서는 문구를 바꾼 라벨 554~575픽셀만 다르다. |
| 실제 앱의 InkSparkle | Testbed 3의 칸을 누르고 프레임 시간을 100 ms에 멈췄다. 네 프로필 모두 칸의 47.8~48.0%가 파동으로 바뀐다. Ganesh와 다른 픽셀은 3.5~3.6%(최대 61단계)로 반짝임의 위치다. 끝난 뒤 칸은 누르기 전과 같고 실패한 프레임은 없다. |
| 프레임 용량 | WebGL2 효과의 한도는 16,384자다. `shallow-water`는 16,961자에서 11,861자, `sand-light`는 13,886자에서 7,209자, `pointer-water`는 3,142자에서 2,367자가 됐다. 파라미터까지 더한 최대 크기는 13,857자다. `check-webgl2.ts`에서 schema 1과 줄인 schema 2가 같은 픽셀을 그린다. |
| 빌드 | Shallow Water, Testbed 3, Cupertino 2의 Web 빌드와 앞의 두 앱의 `typecheck`가 통과했다. Testbed 3에서는 정의가 사라진 `tint-counterpart` 모듈 1개가 지워졌다. 빌드 결과물에 `.wgsl`·정의·컴파일러는 없다. |
| 캐시 | 입력이 같으면 SDK 세 소유자와 앱 모두 컴파일 0회, 쓰기 0회다. `sand.wgsl`에 주석 한 줄을 넣으면 `sand` 1개만 다시 컴파일하고, 되돌린 뒤 한 번 더 실행하면 다시 0회다. |

**참고와 남은 사항**

- 반짝임은 좌표에 큰 수를 곱해 소수부를 쓰는 노이즈라 float의 마지막 비트가 점의 위치를 정한다. 셰이더 번역이 아니라 GPU API마다 다른 반올림에서 나오는 차이이며 전환 전에도 Ganesh와 Graphite가 달랐다. 그래서 이 그룹은 픽셀 위치 대신 밝기 총량과 느슨한 한도로 검사한다.
- 직접 작성했던 SkSL 5개는 `half`를 썼고 생성물은 `float`를 쓴다. 이 PC에서는 픽셀이 같다. `half`를 16비트로 계산하는 휴대폰 GPU의 화면과 속도는 측정하지 않았다.
- Material의 기본 테마는 Android 앱에서만 InkSparkle을 고른다. Web에서는 위 테스트처럼 직접 지정해야 나오며, 기본값으로 쓰이는 Android 앱은 실행하지 않았다.
- `femtovg-apps effects`에 `--against <폴더>`를 추가했다. 같은 프로필의 다른 빌드와 달라진 픽셀을 출력한다.

## 6. w5 — 정리와 최종 판정

### 기존 경로 제거

- 전환한 효과의 `.sksl` 원본이 남지 않았는지 확인하고 `*.sksl` 모듈 선언, `.sksl?raw` import, SkSL 전용 [임베딩 도구](Urivf/eng/shader-assets.mjs)와 남은 호출을 정리한다. 생성한 SkSL을 사용하는 런타임과 진단은 유지한다.
- [공급 테스트](Urivf/tests/render-supply.test.mjs)는 WGSL 원본 소유자, 실제 생성물, 렌더러별 의존성, 중복 방지를 검증하게 바꾼다. 패키지 `files`, `public-entries.json`, 생성된 exports, 배포 도구 및 사용 문서를 동기화한다. 이전 생성 디렉터리는 도구 소유가 확인된 항목만 제거한다.
- SDK·앱의 git 추적 대상에서 수동 재생성하던 결과물을 정리한다. 필요한 생성 모듈은 패키지 소스맵 검사와 배포에 포함한다. 빌드한 앱의 자산 목록에는 원본·중간 파일·컴파일 도구가 불필요하게 실리지 않도록 한다.

### 검증 순서

구현한 단계에 해당하는 검사부터 실행한다. 코드와 호출 경로를 먼저 분석하고 실패 원인을 좁힌 뒤 필요한 사례만 재실행한다.

| 구분 | 확인 방법 | 통과 기준 |
| --- | --- | --- |
| 컴파일러·빌드 | `npm run build:sdk`, 개별 Core·Graphite·Ganesh·Material 빌드, 설치된 앱의 개발·릴리스 빌드 | w1~w2의 생성·캐시·실패 복구 조건을 충족한다. SDK 압축 파일과 설치본에서 올바른 생성물이 로드된다. |
| Node | `node --test --test-timeout=1200000 Urivf/tests/render-supply.test.mjs Urivf/tests/variable-blur.test.mjs Urivf/tests/femtovg-wire.test.mjs`와 추가한 컴파일러 테스트 | 정의 오류·바인딩·직렬화·블러·패키지 검사 통과 |
| Chromium | `Urivf/tests/graphite-effects.browser.mjs`, `femtovg-ganesh.browser.mjs shadows --renderer graphite`, `femtovg-surfaces.browser.mjs`의 기본 실행과 `--renderer graphite` 실행 | 기존 허용 오차 유지, SkSL과 WGSL 각각의 실행 확인, 잘못된 프로그램 거절 후 복구 |
| 실제 앱 | Testbed 3의 Scene Effects, Cupertino 2의 Variable Blur와 메뉴 그림자, Shallow Water, 고정 시드 InkSparkle | Windows Chromium에서 네 프로필을 확인한다. Windows WebView2와 Android 앱은 실행한 프로필·장면과 미확인 항목을 별도로 기록한다. |
| 비용 | 같은 기기·프로필·배율에서 전환 전후 첫 표시, 반복 프레임의 프로그램 생성 횟수·패스 수, 번들 크기와 재빌드 횟수 비교 | 반복 프레임에 새 컴파일이나 GPU에서 CPU로의 픽셀 복사가 없고, 크기·시간 변화는 수치와 원인을 남긴다. |

테스트별 제한 시간은 20분으로 두고 반복은 통상 30회 이내로 한다. 현재 출력만 보관하며 임시 검증 폴더, 브라우저 프로필, 이전 패키지와 로그를 누적하지 않는다. 기기를 사용할 수 없으면 해당 검증을 미확인으로 표시한다. 독립 도구 검사 결과와 실제 앱 결과를 구분한다.

**완료 보고**에는 w1~w5 상태, 남은 직접 작성 SkSL 수, 캐시 적중·재생성 사례, 프로필별 화면 결과와 미확인 기기를 기록한다. 최종 목표는 직접 관리하는 SkSL **0개**, 수동 셰이더 빌드 단계 **0개**다.

### w5 구현과 검증 결과 · 2026-12-31

**구현**

- `*.sksl` 모듈 선언 3개(Core, Graphite, Material)와 SkSL을 문자열로 심던 `Urivf/eng/shader-assets.mjs`를 지웠다. [패키지 빌드](Urivf/eng/build-packages.mjs)의 호출과 입력 해시, 원본 검사의 관련 항목도 뺐다. 생성한 SkSL을 실행하는 런타임과 진단은 그대로다.
- [공급 테스트](Urivf/tests/render-supply.test.mjs)에 검사를 추가했다. 소유자의 `assets/shaders`에는 `.wgsl`과 정의만 있다. 어떤 소스도 `.sksl`을 가져오지 않는다. SDK에서 효과를 가진 소유자는 Core, Graphite, Material 셋이다. 정의마다 그 원본에서 만든 모듈이 있고 자산 ID는 겹치지 않는다.
- Material 패키지는 `assets`의 WGSL·정의와 `src`·`dist`의 생성 모듈을 싣는다. 공개 진입점은 바뀌지 않았다. [컴파일러 문서](tools/Urivf.Wgsl/README.md)에 GLSL 축약과 새 예제를, Shallow Water 문서에 바뀐 구조를 적었다.
- 수동으로 다시 만들던 산출물은 w2~w4에서 모두 git에서 뺐다. 남은 `.glsl`은 컴파일러가 쓰는 전체 화면 정점 셰이더 하나다.

### 완료 보고 · 2026-12-31

| 단계 | 상태 |
| --- | --- |
| w1 변환 경로 | 완료 |
| w2 빌드 연결 | 완료 |
| w3 Core와 렌더러 | 완료 |
| w4 Material·샘플·테스트 | 완료 |
| w5 정리와 검증 | 완료 |

**직접 작성한 SkSL은 0개다.** w4 전에 남아 있던 8개(Material 1, Shallow Water 3, Testbed 3 1, 테스트 3)를 모두 지웠다. **수동 셰이더 빌드 단계도 0개다.** `ink_sparkle.wgsl`만은 Flutter 원본을 갱신할 때 생성기를 실행해 만들며 평소 빌드는 이를 실행하지 않는다.

**확인한 결과** — Windows 11, Chromium

| 구분 | 결과 |
| --- | --- |
| 빌드 | `npm run build:sdk`와 세 샘플의 Web 빌드 성공. 샘플은 설치된 `@urivf/cli`의 컴파일러로 효과를 만든다. |
| 캐시 적중 | 같은 입력으로 다시 빌드하면 Core·Graphite·Material과 앱 모두 컴파일 0회, 쓰기 0회(`verified modules reused`). TypeScript만 고친 Testbed 3의 재빌드도 0회다. |
| 재생성 | 생성기를 바꾼 뒤 Material 1개, 정의를 바꾼 Shallow Water 6개와 Testbed 3 2개(고아 1개 삭제), 주석 한 줄을 넣은 `sand` 1개. 바꾼 것만 다시 컴파일했다. |
| Node | `npm run test:node` 512개 통과(Core 285, SDK·도구 91, Material 110, Cupertino 26). 린트와 형식 검사, WGSL 도구 타입 검사 통과. |
| Chromium | `graphite-effects`(SkSL·WGSL float·바이트 경로, 망가뜨린 SkSL과 WGSL의 거절, 다음 프레임 복구), `femtovg-ganesh` 전체 그룹(femtovg 21개, Graphite 25개), `femtovg-surfaces` 기본·Graphite, `check-webgl2` 통과. 기존 그룹의 허용 오차는 바꾸지 않았다. |
| 비용 | 새 그룹을 포함해 같은 프레임을 다시 그릴 때 새 셰이더·파이프라인과 CPU 픽셀 읽기는 0회다. InkSparkle은 Graphite에서 패스 1개, femtovg에서 효과 패스를 더한 2개로 그린다. |
| 번들 크기 | JS 합계가 Shallow Water는 6,991,264에서 6,982,445바이트(−8,819), Testbed 3는 9,271,596에서 9,281,479바이트(+9,883)다. 늘어난 것은 InkSparkle 효과가 SkSL 3,449자에서 WGSL과 바인딩을 더한 13,281자가 됐기 때문이다. Cupertino 2는 파일 241개가 전환 전과 모두 같아 다시 검사하지 않았다. |

| 프로필 | Shallow Water | Testbed 3 Scene Effects | InkSparkle |
| --- | --- | --- | --- |
| `ganesh-webgl2` | 전환 전과 차이 0 | 미리보기 차이 0 | 전환 전 SkSL과 차이 0, 기준 화면 |
| `graphite-webgpu` | 전환 전과 차이 0 | 미리보기 차이 0 | 전환 전 SkSL과 차이 0, 파동은 Ganesh와 최대 1단계 |
| `femtovg-webgpu` | 전환 전과 차이 0 | 미리보기 차이 0 | 새로 그려짐, 파동은 Ganesh와 최대 1단계 |
| `femtovg-webgl2` | 전환 전과 차이 0 | 미리보기 차이 0 | 새로 그려짐, 파동은 Ganesh와 최대 1단계 |

**확인하지 않은 것**

- Windows WebView2(Tauri 앱 창), Android 앱, iOS·macOS·Linux는 실행하지 않았다. InkSparkle이 기본 스플래시인 Android 앱과 `half`를 16비트로 계산하는 휴대폰 GPU가 여기에 든다.
- 개발 서버와 저장소 밖 설치형 CLI는 w2에서 확인한 뒤 그 경로를 바꾸지 않아 다시 실행하지 않았다. Rust 코드도 w4~w5에서 바꾸지 않아 Rust 테스트를 다시 돌리지 않았다.
- 첫 표시 시간과 프레임 시간은 재지 않았다. 앱 화면의 픽셀이 전환 전과 같고 반복 프레임의 컴파일·읽기 횟수가 0이라는 것까지 확인했다.
