# work2. femtovg 엔진을 palettev로 바꾸기

2026-12-31 KST · UrivfLab · 검토 기준 `main`의 `2d0eb5b` · **w1~w4 구현·검증 완료, w5는 Galaxy S25 측정만 남음** ([결과](#9-구현과-검증-결과--2027-01-01))

**지금의 femtovg 엔진이 palettev가 된다.** femtovg 0.29.1의 소스를 `packages/palettev`로 가져와 고치고, 엔진은 crates.io의 femtovg 대신 이 크레이트로 그린다. 고치는 핵심은 파이프라인이다. 처음 그릴 때 만들던 것을, Impeller처럼 종류를 코드에 나열하고 렌더러를 열 때 미리 만든다. 엔진을 한 벌 더 두지 않으므로 중복이 없다. 마지막에 엔진, 패키지, 프로필의 이름을 `femtovg`에서 `palettev`로 바꾼다.

> 앞선 안들은 폐기했다. valo 포크는 빌드 시 셰이더 컴파일의 이득이 WebGPU에서 작았다. palettev를 별도 엔진으로 두는 안은 Urivf의 엔진 코드 21,190줄이 두 벌이 된다.

| 단계 | 작업 | 완료를 판단할 결과 | 상태 |
| --- | --- | --- | --- |
| w1 | femtovg를 `packages/palettev`로 가져오고 엔진을 연결 | 지금의 검사가 고치지 않고 통과한다. 기본 저널 63개가 그대로 맞는다 | 완료 |
| w2 | 파이프라인을 종류와 변형으로 다시 짬 | 만들어지는 파이프라인이 w1과 같다. 종류의 목록이 코드에 있다 | 완료 |
| w3 | 렌더러를 열 때 미리 만들기, 기본 저널 삭제 | 빈 저장소에서 각 샘플의 첫 화면에 프레임 안 생성이 0회다 | 완료. WebGL2는 미리 만들지 않기로 함 |
| w4 | 이름을 `femtovg`에서 `palettev`로 바꿈 | 프로필이 `palettev-webgpu`, `palettev-webgl2`다. 동작은 w3과 같다 | 완료 |
| w5 | 측정과 판정 | Galaxy S25에서 w3 앞뒤의 값을 나란히 적는다 | Windows, WebView2, Firefox, WebGL2 완료. S25 측정 남음 |

## 1. 검토 결과

### 두 층

| 층 | 하는 일 | 크기 | 이 작업에서 |
| --- | --- | --- | --- |
| femtovg 크레이트 | 경로를 삼각형으로 잘라 wgpu로 그린다 | `src` 약 43,000줄. wgpu 렌더러 4,046줄, WGSL 906줄 | `packages/palettev`로 가져와 고친다 |
| Urivf의 엔진([femtovg-web](Urivf/engine/femtovg-web)) | 프레임 와이어를 읽고 장면, 텍스트, 그림, 효과를 다룬다 | Rust 21,190줄, 로더와 저널 TS 518줄 | 그 자리에서 고친다. w4에서 이름을 바꾼다 |

femtovg 크레이트의 출처는 [femtovg/femtovg](https://github.com/femtovg/femtovg) 커밋 `117d34e312be2e9fd70dfe85d67fa9000adae26f`이고, 지금 엔진이 crates.io에서 받아 쓰는 것과 같은 소스다. 라이선스는 MIT 또는 Apache-2.0이며 고지를 유지한다.

엔진이 켜는 기능은 `wgpu`, `swash`, `debug_inspector`뿐이다. femtovg 자체의 OpenGL 렌더러(약 3,400줄), 텍스트 레이아웃, 이미지 로딩은 쓰지 않는다. `femtovg-webgl2`도 wgpu의 WebGL 백엔드로 같은 `WGPURenderer`를 쓴다. 따라서 고친 렌더러는 두 프로필에 함께 적용된다.

### 파이프라인이 만들어지는 곳

femtovg의 파이프라인은 `PipelineState::materialize` 한 곳에서만 만들어진다(밉맵용 하나는 따로). 셰이더 모듈은 하나이고 진입점은 정점 2개와 fragment 4개다. 그리기 함수 8개(`convex_fill`, `concave_fill`, `stroke`, `stencil_stroke`, `triangles`, `clip_fill`, `clip_reset`, `clear_rect`)와 필터가 약 20곳에서 스텐실 상태와 토폴로지를 정해 넘긴다([wgpu.rs](https://github.com/femtovg/femtovg/blob/117d34e312be2e9fd70dfe85d67fa9000adae26f/src/renderer/wgpu.rs)).

| 정하는 곳 | 항목 |
| --- | --- |
| 그리기 단계(코드에 고정) | 스텐실 상태, 토폴로지, 컬링, 색을 쓰는지 |
| 패스 | 대상(화면이면 `vs_main`, 텍스처면 `vs_main_texture`), 색 형식, 스텐실 첨부 여부 |
| 그리기 명령 | 블렌드, 클립 모양 여부, 클립 마스크 여부(fragment 진입점 4개 중 하나) |

엔진은 따로 효과 패스의 파이프라인을 만든다([passes.rs](Urivf/engine/femtovg-web/rust/passes.rs)). 등록한 WGSL 효과는 처음 쓸 때 만든다.

### 지금 쓰는 파이프라인

엔진에는 그린 파이프라인을 기록해 다음 방문에 미리 컴파일하는 저널이 있다([pipelines.ts](Urivf/engine/femtovg-web/src/pipelines.ts)). 첫 방문에는 샘플 두 개를 둘러보며 기록한 [기본 저널](Urivf/engine/femtovg-web/src/pipeline-seed.generated.ts) 63개로 시작한다. 이것을 분해했다. 58개가 femtovg의 것이고 5개는 엔진의 효과 패스다.

| 축 | 둘러보기에서 쓰인 것 |
| --- | --- |
| 그리기 단계(스텐실·토폴로지·컬링·색 쓰기) | 12종 |
| 대상 | 화면 33개, 텍스처 25개 |
| 클립 | 없음 26, 마스크 17, 모양 11, 둘 다 4 |
| 블렌드 | `srcOver` 49, 색을 쓰지 않음 5, `lighter` 2, `dstOut` 2 |

**종류마다 하나씩(화면, `srcOver`, 클립 없음)만 만들면 58개 중 12개를 덮는다.** 텍스처 대상을 더하면 24개다. 나머지 34개는 클립 변형과 블렌드다. Impeller는 클립을 스텐실 모드 몇 개로 처리해 변형이 적지만, femtovg는 클립이 진입점을 바꾸므로 변형이 곱으로 늘어난다. 그래서 손으로 고르는 변형의 대부분은 클립이 된다.

### 지금의 저널에 남은 문제

| 문제 | 원인 |
| --- | --- |
| 기본 저널에 없는 조합은 처음 한 번 멈춘다 | 무엇을 미리 만들지를 샘플 둘러보기가 정한다. 앱의 WGSL 효과는 앱마다 달라 기본 저널에 들어갈 수 없다 |
| 셰이더나 상태를 바꾸면 기본 저널을 손으로 다시 기록해야 한다 | `femtovg-apps.browser.mjs pipelines --record` |
| Chromium 계열에서만 켜진다 | 같은 내용의 파이프라인을 브라우저가 하나로 두는 성질에 기댄다 |
| `femtovg-webgl2`에는 닿지 않는다 | 저널이 WebGPU의 device만 감싼다 |

## 2. Impeller의 구조를 옮기는 방법

Impeller는 [content_context.cc](https://github.com/flutter/flutter/blob/master/engine/src/flutter/impeller/entity/contents/content_context.cc)에서 이렇게 한다.

| Impeller | palettev |
| --- | --- |
| 파이프라인 종류를 코드에 나열한다(45~55종) | `PipelineKind`. 그리기 단계마다 하나 |
| 변형의 키 `ContentContextOptions`(9개 항목) | `PipelineOptions`. 대상, 색 형식, 스텐실 첨부, 블렌드, 클립 모양, 클립 마스크 |
| 종류마다 기본 변형 하나를 시작할 때 비동기로 만든다. 순서는 쓰일 법한 것부터 | 렌더러를 열 때 종류마다 기본 변형을 만든다 |
| 기본이 아닌 변형 몇 개는 손으로 골라 함께 만든다 | 텍스처 대상과 흔한 클립 변형을 코드에 적는다 |
| 그 밖의 변형은 처음 쓸 때 동기로 만든다(`CreateIfNeeded`) | 같다. 처음 쓸 때 만들고 횟수를 센다 |

Impeller에 없는 것 하나를 남긴다. 미리 만들지 않은 변형을 **저장소에 기록해 다음 방문에 미리 만드는 저널**이다. Impeller가 매 실행마다 멈추는 부분을 두 번째 방문부터 없앤다. 샘플을 둘러보며 기록해 두는 기본 저널은 없앤다. 그 자리를 코드의 목록이 맡는다.

### 비동기로 만드는 방법

wgpu 31에는 비동기 파이프라인 생성 API가 없고, 브라우저의 `createRenderPipelineAsync`는 JS에서만 부를 수 있다. 그래서 지금처럼 device의 생성 메서드를 JS에서 감싼다.

1. 엔진이 표면을 연 직후 **선언 구간**을 열고 `renderer.warm()`을 부른다.
2. `warm`은 미리 만들 목록을 돌며 평소의 `create_render_pipeline`을 부른다. 그릴 때와 같은 코드라 설정이 갈라지지 않는다.
3. 구간 안의 요청을 JS가 가로채 `createRenderPipelineAsync`로 넘기고 자리표시 객체를 돌려준다. 렌더러는 이 객체를 캐시에 넣지 않는다.
4. 그릴 때의 요청은 JS가 내용으로 찾아, 다 만든 것이 있으면 그 객체를 돌려준다. 브라우저의 중복 제거에 기대지 않으므로 Chromium 밖에서도 쓸 수 있다.

WebGL2에서는 선언 구간 없이 `warm`이 동기로 만들어 캐시에 둔다. wgpu의 WebGL 백엔드는 GL 프로그램을 셰이더 진입점 조합으로 캐시하므로, 프로그램 8개의 링크가 첫 프레임 앞으로 옮겨진다.

### 세는 것

| 이름 | 뜻 |
| --- | --- |
| `declared` | 미리 만들기로 한 수 |
| `ahead` | 그릴 때 이미 만들어져 있던 수 |
| `late` | 미리 만드는 중에 그리기가 먼저 온 수 |
| `unseen` | 목록에 없어 그 자리에서 만든 수 |

`late + unseen`이 프레임 안에서 만든 수이고 주된 지표다. `declared - ahead`는 만들었지만 쓰지 않은 수로, 목록을 줄이는 근거다.

## 3. w1 — 가져오기

1. femtovg의 위 커밋을 클론해 `src`, `build.rs`, `Cargo.toml`, `LICENSE-MIT`, `LICENSE-APACHE`를 `packages/palettev`에 둔다. 지금의 빈 크레이트를 대체한다. 출처, 커밋, 고친 내용을 README에 적는다.
2. 패키지 이름을 `palettev`로 바꾼다. 에디션 2021은 유지한다. 개발 의존성, 예제, `tests/`(네이티브 GPU가 필요한 56개)는 가져오지 않는다. `src` 안의 단위 테스트는 함께 온다.
3. 엔진의 [Cargo.toml](Urivf/engine/femtovg-web/Cargo.toml)이 `palettev`를 경로로 가리키게 하고 `femtovg::`를 `palettev::`로 바꾼다([passes.rs](Urivf/engine/femtovg-web/rust/passes.rs), [web.rs](Urivf/engine/femtovg-web/rust/web.rs)).
4. [build-femtovg.mjs](Urivf/eng/build-femtovg.mjs)를 고친다. 빌드 입력에 `packages/palettev`를 넣고, 링크 확인과 매니페스트의 `femtovg` 항목, 제3자 라이선스 고지가 경로 크레이트를 다루게 한다.
5. `packages/palettev/target/`을 `.gitignore`에 넣는다.

쓰지 않는 코드(OpenGL 렌더러 등)는 이 단계에서 지우지 않는다. 원본과 같다는 확인이 먼저다.

**w1 완료 기준** — `femtovg-apps.browser.mjs pipelines`가 고치지 않고 통과한다. 기본 저널은 셰이더와 설정을 내용 해시로 가리키므로, 63개가 그대로 맞으면 가져온 소스가 만드는 파이프라인이 원본과 같다는 뜻이다. `femtovg-ganesh.browser.mjs`와 `femtovg-surfaces.browser.mjs`가 통과한다. 결과물의 라이선스 고지에 femtovg의 저작권 표시가 있다.

## 4. w2 — 종류와 변형

동작을 바꾸지 않고 렌더러의 구조만 바꾼다.

1. `PipelineKind`를 만든다. 그리기 함수들이 그 자리에서 조립하던 스텐실 상태, 토폴로지, 컬링, 색 쓰기를 종류의 정의로 옮긴다. 그리기 함수는 종류의 이름만 넘긴다.
2. `PipelineOptions`를 만든다. 패스와 그리기 명령에서 오는 항목이다.
3. `PipelineState`와 캐시를 `(종류, 변형)`으로 찾는 라이브러리로 바꾼다. 지금의 LRU(512개)는 유지한다.
4. 종류의 목록과 각 종류의 기본 변형을 한 표로 둔다. 순서는 쓰임이 많은 것부터다.

**w2 완료 기준** — w1과 같은 검사가 고치지 않고 통과한다(63개가 그대로 맞는다). 단위 테스트가 종류마다 기본 변형의 설정을 확인한다. 종류의 수를 문서에 적는다.

## 5. w3 — 미리 만들기

시작하기 전에 w5의 기준값을 한 번 잰다(8절).

1. 렌더러에 `warm`을 둔다. 만드는 목록은 두 단계다.

   | 단계 | 내용 | 둘러보기 58개 중 |
   | --- | --- | --- |
   | 기본 | 종류마다 화면 대상, `srcOver`, 클립 없음 | 12 |
   | 고른 변형 | 종류마다 텍스처 대상. 클립 마스크와 클립 모양은 쓰임이 많은 종류부터 | 12 + 고른 만큼 |

2. `pipelines.ts`에 선언 구간과 "만든 객체를 직접 돌려주기"를 더한다. 로더의 `prepareDevice`가 구간을 여닫는 함수를 Rust에 넘긴다.
3. 엔진의 효과 패스도 같은 구간으로 미리 만든다. 등록한 효과는 `register_program`에서 선언해 "첫 사용 시점"이던 생성을 등록 시점으로 옮긴다.
4. 기본 저널 파일과 `pipelines --record`를 지운다. 저장되는 저널은 목록에 없는 변형만 담는다. `pipelines` 검사는 횟수를 보도록 고친다.
5. 네 개의 수를 [render-telemetry.ts](Urivf/sdk/src/backends/browser/render-telemetry.ts)로 낸다.
6. Chromium 검사(`Chrom(e|ium)/`)를 풀고 Firefox에서 확인한다. 확인하지 못한 브라우저에서는 꺼 둔다.

**w3 완료 기준** — 빈 저장소에서 네 샘플의 첫 화면에 프레임 안 생성이 0회다. 둘러보기 전체의 `unseen`과 쓰지 않은 수를 기록한다. Shallow Water와 Testbed 3의 WGSL 효과가 처음 그려질 때 프레임 안 생성이 0회다. 다시 열면 `unseen`이 0이다. 돌려준 객체로 그린 프레임에 GPU 검증 오류가 없다. WebGL2에서 `linkProgram`이 첫 프레임 전에 불린다. 셰이더를 한 줄 바꾸고 다시 빌드해도 손으로 할 일이 없다. 화면 검사의 결과는 w2와 같다.

## 6. w4 — 이름 바꾸기

기능을 바꾸지 않고 이름만 바꾼다. 다른 변경과 섞지 않는다.

| 지금 | 바꾼 뒤 |
| --- | --- |
| 프로필 `femtovg-webgpu`, `femtovg-webgl2` | `palettev-webgpu`, `palettev-webgl2` |
| 렌더러 이름 `femtovg-wgpu` | `palettev-wgpu` |
| 패키지 `@urivf/femtovg-web`, 디렉터리 `Urivf/engine/femtovg-web` | `@urivf/palettev-web`, `Urivf/engine/palettev-web` |
| 엔진 이름 `femtovg`, 스키마 `urivf.femtovg/v1` | `palettev`, `urivf.palettev/v1` |
| 저장 키 `urivf:femtovg:pipelines` | `urivf:palettev:pipelines`. 옛 키는 한 번 지운다 |
| `build-femtovg.mjs`, `femtovg-*.mjs` 테스트, `backends/browser/femtovg` | 같은 자리의 `palettev` 이름 |

엔진 밖에서 `femtovg`를 이름으로 가리키는 파일이 약 57개다. 프로필 목록([render-profiles.ts](Urivf/sdk/src/runtime/render-profiles.ts)), 런타임 계약([web-runtime.mjs](Urivf/sdk/tooling/contracts/src/web-runtime.mjs)), 빌드([build-packages.mjs](Urivf/eng/build-packages.mjs)), Vite 플러그인과 CLI, 목록을 그대로 확인하는 테스트, 샘플의 프로필 선언이 여기에 든다. 옛 이름을 받아 주는 별칭은 두지 않는다.

바꾸지 않는 것은 `history/`의 문서, femtovg의 저작권과 라이선스 표시, palettev README의 출처다.

**w4 완료 기준** — 전체 테스트와 브라우저 검사가 새 이름으로 통과한다. 저장소에서 `femtovg`를 찾으면 위의 "바꾸지 않는 것"만 나온다. 네 샘플이 `palettev-webgpu`와 `palettev-webgl2`로 w3과 같은 화면을 그린다.

## 7. 정한 것

| 항목 | 결정 | 이유 |
| --- | --- | --- |
| 엔진의 자리 | `Urivf/engine`에 둔다. `packages/palettev`는 렌더러 크레이트다 | 다른 엔진(`skia-web`, `graphite-web`)과 같은 자리다 |
| 이름을 바꾸는 때 | 기능을 끝낸 뒤(w4) | w1~w3의 "전과 같다"는 확인을 이름 변경과 섞지 않는다 |
| 고치는 범위 | 렌더러는 파이프라인 관리(`renderer/wgpu.rs`와 새 파일)만 | 고친 곳이 모여 있어야 원본의 수정을 나중에 받아오기 쉽다 |
| femtovg의 GPU 테스트 | 가져오지 않는다 | 네이티브 wgpu와 창 라이브러리가 필요하다. 화면 결과는 브라우저 검사가 본다 |

## 8. w5 — 측정과 판정

엔진이 하나이므로 w3 앞뒤를 비교한다. 횟수를 먼저 보고 시간은 한 번씩만 잰다.

| 확인 | 방법 | 정하려는 것 |
| --- | --- | --- |
| 프레임 안 생성 | Windows Chromium에서 네 샘플의 첫 방문과 두 번째 방문 | 고른 변형에 무엇을 더할지 |
| 목록의 낭비 | `declared` 대비 `ahead` | 고른 변형을 줄일지 |
| 기기 | Galaxy S25에서 Cupertino 2의 여섯 탭 첫 진입에 잃은 시간과 첫 GPU 프레임. [work6a](history/26/12/29/work6a-summary.md)와 같은 조건으로 w3 전에 한 번, 뒤에 한 번 | 기본 저널을 없앤 것이 받아들일 만한지. work6a의 값은 545 ms와 1,289 ms였다 |
| 다른 환경 | Windows WebView2, Firefox, WebGL2 프로필 | 켜 둘지 |

기기의 값이 전보다 나쁘면 고른 변형을 늘린다. 기본 저널을 되살리지 않는다.

**하지 않는 것** — 쓰지 않는 femtovg 코드 제거, Graphite 적용. Apple 플랫폼은 확인할 기기가 없다.

**원본을 따라가는 방법** — femtovg가 새 판을 내면 `117d34e`와의 차이를 보고 필요한 수정만 손으로 옮긴다.

**완료 보고**에는 단계별 상태, 종류의 수, 미리 만든 수와 쓰인 수, 프레임 안 생성 횟수, S25의 앞뒤 값, 미확인 브라우저를 적는다.

## 9. 구현과 검증 결과 · 2027-01-01

커밋하지 않은 작업 트리 기준이다. 아래에서 엔진은 [palettev-web](Urivf/engine/palettev-web), 렌더러는 [packages/palettev](packages/palettev)다.

### 만든 것

- **w1.** femtovg 0.29.1(`117d34e`)의 `src`, `build.rs`, `Cargo.toml`, `rustfmt.toml`, 라이선스를 `packages/palettev`로 가져왔다. 엔진은 경로 의존성으로 이 크레이트를 링크한다. 출처와 고친 파일은 [README](packages/palettev/README.md)에 있다.
- **w2.** 파이프라인을 종류 25개(`PipelineKind`)와 변형(`PipelineOptions`)으로 나누고 `PipelineLibrary`가 보관한다([pipelines.rs](packages/palettev/src/renderer/wgpu/pipelines.rs)). 512개 한도와 오래된 것부터 놓는 규칙은 그대로다.
- **w3.** `made_ahead`가 화면 형식 하나에 87개를 나열한다. 종류마다 기본 변형 하나(25개)와 고른 변형 62개다. `WGPURenderer::warm`이 이를 요청한다. 엔진은 캡처·합성 패스와 기본 효과 7개를 더해 표면 하나가 96개를 미리 요청하고, 앱의 효과는 `register_program`에서 요청한다. 로더의 [pipelines.ts](Urivf/engine/palettev-web/src/pipelines.ts)는 선언 구간의 요청을 `createRenderPipelineAsync`로 보내고, 그릴 때 컴파일된 객체를 돌려준다. 기본 저널 파일과 `pipelines --record`는 삭제했다. `RenderTelemetry.pipelines`가 `declared`, `ahead`, `late`, `unseen`을 낸다.
- **w4.** 6절의 표대로 이름을 바꿨다. 별칭은 없다. 로더는 옛 저장 키 `urivf:femtovg:pipelines`를 런타임을 불러올 때 한 번 지운다.

### 수

| 항목 | 값 |
| --- | --- |
| 파이프라인 종류 | 25 |
| 렌더러가 미리 요청하는 수 | 87 (기본 변형 25, 고른 변형 62) |
| 표면 하나가 미리 요청하는 수 | 96 (렌더러 87, 캡처 1, 합성 1, 기본 효과 7). Shallow Water는 앱 효과 5개를 더해 101 |

Windows 11, Radeon 780M, Chromium 156, 빈 저장소에서 샘플을 둘러본 결과다(`palettev-apps.browser.mjs pipelines`).

| 샘플 | 미리 요청 | 그린 것 | 프레임 안 생성 (첫 방문) | 두 번째 방문 |
| --- | --- | --- | --- | --- |
| Cupertino 2, 탭 여섯 개 | 96 | 56 | 0 | 0 |
| Testbed 3 | 96 | 34 | 0 | 0 |
| Testbed 3의 플랫폼 뷰와 장면 효과 (표면 셋) | 290 | 35 | 1 (`late`) | 1 (`late`) |
| Backdrop Opacity | 96 | | 0 | 0 |
| Shallow Water | 101 | | 0 | 0 |

네 샘플 모두 첫 화면의 프레임 안 생성은 0회이고, `unseen`은 어디서도 0이다. 효과의 파이프라인이 처음 그릴 때 만들어진 경우는 없다. GPU 검증 오류도 없다.

| 다른 환경 | 결과 | 판정 |
| --- | --- | --- |
| Windows WebView2 (Edge 159), Cupertino 2 패키지 | 96개 요청, 여섯 탭에서 49개 그림, 프레임 안 생성 0. 첫 GPU 프레임 413 ms | 켠다 |
| Firefox 159 (Playwright 빌드) | 네 샘플이 오류 없이 같은 화면을 그린다. 첫 화면의 프레임 안 생성은 첫 방문부터 0 | 켠다 |
| `palettev-webgl2` | 미리 만들지 않는다. Cupertino 2가 첫 그리기까지 프로그램 13개를 링크한다(w2와 같다) | 전과 같이 둔다 |
| Galaxy S25 | 재지 못했다. 아래 "남은 것" | |

### 직전 커밋과의 비교 · 2027-01-01

직전 커밋 `d672094`(브랜치 `femtovg`)와 이 작업 트리의 웹 빌드를 Windows, Radeon 780M, Chromium 156, 165 Hz에서 번갈아 쟀다. 값은 3회 중앙값이고 `앞 → 뒤`다. 방문마다 브라우저를 새로 띄웠고, 첫 방문은 저장소와 셰이더 캐시가 비어 있다.

| 확인 | Cupertino 2 | Testbed 3 | Backdrop Opacity | Shallow Water |
| --- | --- | --- | --- | --- |
| 첫 방문, 내용이 있는 첫 GPU 프레임 | 1,122 → 1,009 ms | 1,232 → 977 ms | 1,140 → 799 ms | 1,267 → 1,073 ms |
| 두 번째 방문, 같은 값 | 714 → 733 ms | 849 → 861 ms | 582 → 604 ms | 725 → 779 ms |
| 첫 방문, 첫 화면의 프레임 안 생성 | 13 → 0 | 10 → 0 | 10 → 0 | 24 → 0 |
| 두 번째 방문, 첫 화면의 프레임 안 생성 | 0 → 0 | 0 → 0 | 10 → 0 | 21 → 0 |

- **탭 첫 진입에 잃은 시간은 같다**(2회). Cupertino 2 여섯 탭 358~364 → 328~351 ms, Testbed 3 860~866 → 818~914 ms.
- **평소 프레임 비용은 같다**(3회, 아래 수정 전의 빌드). Cupertino 2 홈 스크롤의 메인 스레드 시간은 WebGPU 2.61 → 2.57 ms, WebGL2 2.45 → 2.55 ms다.

처음 비교했을 때는 첫 방문이 앞보다 0.3~1.6초 느렸다(Testbed 3 1,518 → 3,160 ms). 원인 셋을 고쳤다.

1. **컴파일을 기다리는 동안 위젯을 만들지 않았다.** `canBuildFrame`이 컴파일 중에 거짓이라 런타임이 다음 프레임을 만들지 않았다. 이제 `submit`에서만 기다린다.
2. **효과의 컴파일이 늦게 시작했다.** 첫 파이프라인이 끝난 뒤에야 `stage`했다. 이제 새 프레임은 기다리는 중에도 한 번 `stage`한다.
3. **같은 셰이더를 동시에 여러 번 컴파일했다.** 셰이더마다 첫 파이프라인 하나를 먼저 컴파일하고 나머지를 그 뒤에 요청한다. Cupertino 2의 첫 프레임에서 약 0.5초를 줄였다.

첫 프레임이 빨라지자 21번째 이후의 변형을 쓰는 화면에서 프레임 안 생성이 생겨, 함께 시작하고 기다리는 범위를 20개에서 첫 화면들이 쓰는 41개로 넓혔다.

### 판정

- **고른 변형에 더한 것.** 첫 화면에서 `unseen`으로 잡힌 것을 목록에 넣었다. 화면에 그리는 `DestinationOut`과 `Lighter` 삼각형(스텐실 있는 패스와 없는 패스), 엔진의 합성 패스다. 그 뒤로 둘러보기 전체에서 `unseen`은 0이다.
- **목록을 줄이지 않았다.** 둘러보기에서 96개 가운데 40~62개는 그리지 않는다. 이들은 프레임 옆에서 몇 개씩 컴파일되고 프레임을 기다리게 하지 않는다. 줄일지는 S25에서 시작 뒤 몇 초의 값을 보고 정할 일이다.
- **프레임이 기다린다.** 기획은 등록이 사용보다 앞서므로 프레임 안 생성이 없다고 봤다. 실제로는 효과를 등록한 프레임이 바로 그 효과로 그리고, 기본 효과는 엔진이 프레임을 읽어야 어느 것을 쓰는지 안다. 그래서 엔진이 준비한 프레임이 쓰는 선언을 알리고(`awaited`), 그 선언의 앞 41개가 컴파일 중이면 디스플레이가 프레임을 `busy`로 돌려보낸다. 엔진 ABI가 9에서 10이 됐다.
- **저널이 `late`도 남긴다.** 기획은 저널에 목록에 없는 변형만 두는 것이었다. 프레임은 선언의 앞 41개만 기다리므로, 그 뒤 차례의 변형은 프레임 안에서 만들어질 수 있다(플랫폼 뷰 전경 표면의 1개). 저널이 이것도 남기고 다음 방문에는 앞 41개와 함께 컴파일해 첫 프레임이 기다린다. 패키지에 넣는 기본 저널은 되살리지 않았다.
- **WebGL2는 미리 만들지 않는다.** 기획은 프로그램이 8개라 `linkProgram`을 첫 프레임 전에 끝낼 수 있다고 봤다. wgpu 31은 파이프라인 단계마다 셰이더 모듈을 새로 만들어 GL 프로그램 캐시가 맞지 않고, 파이프라인마다 프로그램을 링크한다. 목록을 미리 만들면 첫 프레임 전에 90개를 링크한다(전에는 13개). 그래서 w3의 WebGL2 기준은 충족하지 않은 채로 두었다.
- **셰이더를 바꾼 뒤의 수동 단계는 없다.** `shader.wgsl`의 한 줄을 바꾸고 `npm run build:sdk`와 샘플 빌드만 한 뒤 Cupertino 2의 첫 화면이 프레임 안 생성 0회였다.

### 기획과 다른 점

1. 프레임의 기다림, 저널의 `late`, WebGL2는 위 판정에 적었다.
2. w5의 "w3 전 기준값"은 재지 않고 w2 상태의 DevTools 릴리스 APK를 남겼다(`temp/work2-baseline/android/cupertino-before.apk`, git 밖). 뒤 상태의 `cupertino-after.apk`는 위 수정 전의 빌드라, 재기 전에 다시 만든다.
3. palettev의 단위 테스트를 돌리려고 femtovg의 개발 의존성 둘(`rand`, `image`)과 예제 폰트 하나를 남겼다.
4. `femtovg`라는 이름이 남은 곳은 `packages/palettev`의 원본 소스와 라이선스·README의 출처, 로더의 옛 저장 키, `history/`, 그리고 기획서인 `work.md`와 이 문서다.
5. 엔진의 SDK 쪽 ABI 선언(`providers.ts`의 `palettevAbi`)과 `providers/web.json`, `schema.json`이 10으로 바뀌었다.

### 통과한 검사

- `npm test`: core 289, sdk 91, material 110, cupertino 26, Bento, 바인딩, 변환기. `npm run lint`, `npm run format:check`
- `cargo test`(엔진) 164개, `cargo test --lib`(palettev, 엔진이 쓰는 기능) 324개
- 브라우저: `palettev-apps.browser.mjs`의 `pipelines`, `cupertino`, `testbed`, `effects`, [`palettev-surfaces`](Urivf/tests/palettev-surfaces.browser.mjs), [`palettev-ganesh`](Urivf/tests/palettev-ganesh.browser.mjs). 화면 비교의 한도는 바꾸지 않았다.
- 같은 샘플을 세 개 동시에 36번 다시 열어도 효과 파이프라인의 프레임 안 생성이 없었다(기다림을 넣기 전에는 방문마다 1~3회).

### 남은 것

1. **Galaxy S25 측정.** 기기가 잠겨 있어 재지 못했다. 앞 APK와 측정 스크립트(`temp/work2/probe.mjs`: 프레임 안 생성 횟수, 첫 GPU 프레임, 여섯 탭 첫 진입에서 잃은 프레임 시간)는 준비돼 있다. 첫 프레임이 기다리는 수가 41개로 늘었고 셰이더별 순서도 PC에서만 확인했으므로, 이 기기의 첫 프레임을 꼭 본다. work6a의 값은 545 ms와 1,289 ms였다.
2. **첫 방문의 `late`.** 실행 중에 열리는 플랫폼 뷰 전경 표면의 첫 프레임에 1개 남는다.
3. **미확인 브라우저.** Safari와 그 밖의 브라우저에서는 끈 채로 전처럼 그릴 때 만든다. Android의 Firefox, macOS와 Linux의 Chromium은 켜지지만 확인하지 않았다. Apple 플랫폼은 확인할 기기가 없다.
