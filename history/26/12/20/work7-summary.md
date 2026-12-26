# Parley·vello_gpu·wgpu로 Vello를 CanvasKit에서 독립

원문 `work7.md` · 2026-12-20 작성 / 12-21 완료 (KST) · **w7.1~w7.6 구현과 Windows Chromium 검증 완료. Android WebView와 Apple·Linux 미확인** · 검토 기준 `fadb88d` → w7.1 `47ae352` → w7.2·w7.3 `103e3fe` → w7.5 `e251ba3` → w7.4 `00337b0` → w7.6 `626a967` · 원문 조회 `git show 7d79d95:work7.md`

## 결과

Vello 프로필만 선언한 앱은 CanvasKit과 Skia 패키지 없이 설치·빌드·실행된다. Ganesh만 선언한 앱에는 Vello가 들어가지 않는다. 기본 프로필은 `ganesh-webgl2` 그대로다.

- 두 Vello 프로필은 같은 WASM과 wgpu 실행기를 쓴다. `vello-webgpu`는 WebGPU, `vello-webgl2`는 wgpu의 GL 백엔드만 연다. 실제 백엔드가 프로필과 다르면 `backend-mismatch`로 멈춘다.
- Parley가 문단을 조판하고 `vello_gpu`가 글리프와 도형을 그린다. Vello가 직접 못 하는 효과는 Urivf의 공통 WGSL 패스가 맡는다.
- 이미지 디코딩, 캡처와 경로 질의도 Vello 모듈이 한다. `vello_cpu`는 쓰지 않는다.
- 얻은 대신 잃은 것이 있다. 모듈은 984,910 B에서 7,863,701 B가 됐고 `vello-webgl2`의 프레임 비용은 전용 렌더러보다 늘었다.

## 단계별 결과

w7.5를 w7.4보다 먼저 구현했다.

| 단계 | 결과 |
| --- | --- |
| w7.1 렌더러 경계 | SDK에 [백엔드 계약](../../../../Urivf/sdk/src/backends/browser/render-backend.ts)을 두고 Ganesh와 Vello를 각자 폴더로 나눴다. 선택한 백엔드만 [동적 import](../../../../Urivf/sdk/src/backends/browser/render-backends.ts)로 연다. [경계 테스트](../../../../Urivf/tests/render-import-boundary.test.mjs)가 정적 import를 따라가 확인한다. 화면과 WASM은 바뀌지 않았다. |
| w7.2 wgpu 통합 (ABI 5) | `WebGlRenderer`와 GLSL 실행 코드를 지우고 두 프로필이 [같은 실행기](../../../../Urivf/engine/vello-web/rust/passes.rs)를 쓴다. wgpu의 GL 표면은 `Opaque`만 보고하지만 alpha를 보존하므로, `alpha`와 `premultipliedAlpha`를 켠 context를 먼저 만들어 투명 합성을 유지했다. GL에서는 std140 바이트를 그대로 묶고 naga 모듈의 블록 크기를 맞춘다. |
| w7.3 이미지·경로·캡처 (ABI 6) | 뷰 단위 자원 저장소를 추가했다. 이미지 헤더는 항상 모듈이 읽고 프레임은 WebCodecs나 모듈 코덱으로 디코딩한다. `toImageSync`는 핸들만 바로 돌려주고 처음 그릴 때 GPU 작업을 한다. 픽셀은 `toByteData()`에서만 읽는다. |
| w7.4 텍스트 (ABI 7) | [아래](#w74-텍스트-결과)에 따로 적었다. |
| w7.5 효과 | `dilate`, `erode`, sRGB 양방향 변환, `colorMode`의 `srcOver`를 WGSL 패스로 추가했다. 이어서 이미지 색 필터, 회전한 런타임 셰이더, 경로 차집합 클립, `clear`·`src`·`srcIn`·`dstIn`·`srcOut`·`dstATop`·`modulate` 합성을 지원했다. 앱 효과는 SkSL 없이 WGSL만으로 등록할 수 있다. |
| w7.6 공급 | 앱이 선언한 프로필의 npm 패키지, 런타임, 라이선스와 JS 청크만 배포한다. `urivf create --render-profiles`를 추가했다. [`@urivf/widget-test`](../../../../packages/widget-test/README.md)는 설치된 렌더러로 조판한다. [공급 테스트](../../../../Urivf/tests/render-supply.test.mjs) |

## w7.4 텍스트 결과

조판은 텍스트·스타일·폰트로 한 번 하는 shaping과 폭마다 하는 줄 나누기로 나뉜다. 그리기와 `hit`·`range`·`boxes` 질의가 같은 레이아웃을 읽는다. 폰트는 TrueType, OpenType, 컬렉션, WOFF, WOFF2를 받는다. [text.rs](../../../../Urivf/engine/vello-web/rust/text.rs)

줄과 상자는 SkParagraph가 보고하는 값에 맞췄다. 같은 입력 11,340개를 임시 도구로 비교해 18개가 달랐고, 모두 말줄임표가 가장 넓은 단어를 자를 때의 최소 고유 너비였다. 글리프는 Ganesh처럼 정수 기준선에 놓고 장치 행에 맞춘다. FreeType의 light 힌팅과 같게 하려고 저장소의 폰트 사본에서 힌트 프로그램을 비운다.

### SkParagraph와 다른 경우

| 경우 | Vello의 동작 |
| --- | --- |
| 전경·배경 paint의 셰이더, 필터, 블렌드 모드, 원근 변환 아래의 문단 | `frame-unsupported`로 거절 |
| 밑줄의 skip-ink | 밑줄이 descender를 지나간다 |
| 스타일의 `textBaseline` | 글자에는 쓰지 않는다. 인라인 요소의 기준선 지정은 따른다 |
| 상자 높이 `includeLineSpacing*` | 세 값 모두 줄 전체로 답한다 |
| 말줄임표가 가장 넓은 단어를 자를 때의 최소 고유 너비 | CanvasKit 27.19, Vello 31.18 |
| RTL 문단 안의 LTR 텍스트 | 최소 고유 너비에 끝 공백이 들어간다(+3.96). 줄바꿈으로 끝난 줄 왼쪽의 hit 결과와 끝 공백의 어간이 다르다 |
| 글자 가장자리 | Skia의 감마·대비 보정을 하지 않는다. Cupertino 2 글꼴 화면에서 잉크가 3~9% 많다 |
| `halfLeading`만 다른 두 문단 | 따로 조판한다. Ganesh는 캐시가 구분하지 않아 먼저 만든 결과를 다시 쓴다 |
| 비트맵 색 이모지 | 글리프마다 텍스처로 그린다. 그림자와 외곽선은 없다 |

아랍 문자의 연결형과 세로쓰기는 확인하지 않았다. 확인한 RTL은 히브리 문자다.

### 글리프 아틀라스

기본은 끔이고 로더의 `setGlyphAtlas(true)`로 켠다. SDK 설정으로는 내놓지 않았다. 아래는 24줄 436글리프의 값이다. 앞은 `submit`이 돌아올 때까지, 뒤는 GPU 완료까지의 ms다.

| 프로필 | 방식 | 첫 프레임 | 새 글리프 329개 | 같은 프레임 반복 | 스크롤 |
| --- | --- | --- | --- | --- | --- |
| WebGPU | 경로 | 4.7 / 5.9 | 3.2 / 8.8 | 1.8 / 6.6 | 1.7 / 6.8 |
| WebGPU | 아틀라스 | 2.5 / 16.2 | 1.1 / 6.1 | 0.8 / 5.7 | 0.6 / 5.3 |
| WebGL2 | 경로 | 3.5 / 7.6 | 3.6 / 7.8 | 1.5 / 6.1 | 1.6 / 6.4 |
| WebGL2 | 아틀라스 | 1.5 / 29.1 | 1.0 / 6.0 | 0.7 / 5.3 | 0.6 / 5.3 |

끈 이유는 아틀라스 한 장이 64 MiB이고 글리프를 처음 올리는 프레임이 길기 때문이다. 패스가 32개를 넘는 프레임은 켜도 경로로 그린다.

## 비용

| `vello-web.wasm` | 크기 | gzip |
| --- | ---: | ---: |
| 시작 (ABI 4) | 984,910 B | 357,785 B |
| w7.2 wgpu GL·naga | 3,979,612 B | 1,348,575 B |
| w7.3 이미지 코덱·색 변환 | 5,171,355 B | 1,820,023 B |
| w7.4 Parley·폰트·WOFF2 | 7,863,701 B | 2,771,243 B |

`frames`의 메인 스레드 중앙값이다. 순서는 Ganesh / WebGPU / WebGL2, 단위는 ms다. w7.2와 w7.3은 두 번째 실행의 값이다. 측정 시각이 다르므로 같은 칸의 Ganesh를 기준으로 읽는다. [측정 방법](work6-summary.md#측정-방법)

| 장면 | w7.2 직전 | w7.2 | w7.3 | w7.4 |
| --- | --- | --- | --- | --- |
| Cupertino 2 홈 | 2.91 / 5.08 / 3.51 | 2.30 / 4.30 / 4.02 | 2.50 / 4.71 / 4.36 | 2.69 / 5.86 / 5.03 |
| Variable Blur | 8.81 / 10.19 / 8.72 | 8.45 / 10.16 / 10.24 | 8.43 / 10.03 / 10.46 | 8.59 / 11.31 / 12.22 |
| Testbed 3 홈 | 6.40 / 8.84 / 7.33 | 7.09 / 9.43 / 9.21 | 7.10 / 9.37 / 9.25 | 6.37 / 9.53 / 9.48 |

- w7.2에서 WebGL2의 `present`가 0.7~1.7 ms 늘었다. wgpu-core의 검증과 GLES 백엔드가 WASM 안에서 돌기 때문이다.
- w7.4에서 글자를 매 프레임 경로로 그리면서 `stage`가 0.9~1.6 ms 늘었다. 홈의 WebGPU는 4초에 그린 프레임이 616~645개에서 552~612개로 줄었고 원인은 가려내지 못했다.

같은 Material 템플릿 앱의 배포물은 Vello 전용 31,277,741 B(gzip 14,583,508 B), Ganesh 전용 30,664,712 B(gzip 14,817,375 B)다. 렌더러 런타임만 보면 Vello가 압축 전 0.58 MB 크고 gzip으로는 0.18 MB 작다.

## 당시 검증

Windows 11, AMD Radeon 780M, Chromium headless에서 확인했다. 마지막 단계에서 Node 173개, SDK 11개, 위젯 27개 테스트가 통과했고 Vello crate는 w7.4에서 108개가 통과했다. [GPU 표면](../../../../Urivf/tests/vello-surfaces.browser.mjs), [렌더러별 시작](../../../../Urivf/tests/render-backends.browser.mjs)과 [샘플 비교](../../../../Urivf/tests/vello-apps.browser.mjs)도 통과했다.

- **독립성** — 저장소 밖에서 만든 Vello 전용 앱의 `node_modules`, Cargo lock과 배포물에 Skia·CanvasKit이 없다. 요청을 가로채도 시도 0건이었다. 오프라인 재실행, 새 버전 갱신, `/demo/` 하위 경로와 dev 서버도 동작했다.
- **백엔드 선택** — 한쪽 API를 막으면 그 프로필만 원인을 알리며 실패하고 다른 API로 바꿔 열지 않는다.
- **수명** — 리사이즈, GPU 손실과 종료를 거쳐 미반납과 중복 반납이 0건이다.
- **화면** — 글자를 렌더러마다 따로 그리므로 Testbed 3에서 Ganesh와 채널 차이 32를 넘는 픽셀이 DPR 1에서 0.30~0.96%, 1.25에서 0.20~0.72%, 2에서 0.16~0.55%로 늘었다(w7.3은 0.003~0.24%). 효과 미리보기는 0픽셀이다. 글자 차이 때문에 `magnifier`와 `effects`의 판정 기준을 바꿨다.
- **Tauri** — OS 컨트롤이 없는 Vello 전용 앱이 WebView2에서 글자를 그렸고 호스트의 의존 트리에 Skia가 없다.

## 지원하지 않는 조합

- Vello 전용 앱과 Tauri OS 컨트롤. 전경을 Vello로 그리는 플랫폼이 없어 `doctor`, `prepare`, `build`가 이유를 알리고 멈춘다. Ganesh를 함께 선언하면 전과 같다.
- Vello 프로필에서 도형 명령으로 옮길 수 없는 네이티브 전경. GPU 픽셀이 프레임 안에 도착하지 못한다.
- 원근 변환, WGSL이 없는 SkSL·GLSL 효과, 파괴적 합성과 blur 마스크의 조합, 런타임 셰이더 paint에 직접 붙는 색 필터. 디자인 두 개를 고른 CLI 템플릿의 첫 화면은 원근 변환 때문에 Vello에서 멈춘다.
- 레이어와 배경의 공통 효과는 회전·반전이 없는 양의 균일 배율에서만 지원한다.
- 애니메이션 PNG는 첫 프레임만 읽는다. ICC는 RGB 프로필만 변환한다.
- `toImageSync`는 그리지 못하는 기록을 미리 거절하지 못하고, 처음 보여 주는 프레임이나 `toByteData()`에서 실패한다.

## 확인하지 않은 것

- Android WebView, Chromium 밖의 브라우저, macOS·Linux·iOS의 Tauri. [work5의 기기별 결과](../19/work5-summary.md#플랫폼별-확인-결과)에서 WebGL2 값은 통합 전 렌더러의 것이다.
- 실제 SDK·앱에서의 글리프 아틀라스 크기 축소, 첫 렌더링과 스크롤의 WASM·GPU 메모리 전후 비교, 같은 기록을 반복 캡처할 때의 비용.
- 통계에는 문단과 글리프 수만 있다. 조판 시간과 아틀라스 비용은 기록하지 않는다.

## 남겨 둔 GPU 최적화 자료

work6 직후, 통합 전 구조에서 잰 Cupertino 2 홈 스크롤이다. 새 경로의 성능이 아니라 후속 비교 자료다.

| 프로필 | GPU 사용률 | 렌더 패스 또는 framebuffer 바인딩/프레임 |
| --- | ---: | ---: |
| Ganesh WebGL2 | 30% | — |
| Vello WebGPU, 배경 효과 켬 / 없음 | 74% / 51% | 23.1 / 1 |
| Vello WebGL2, 배경 효과 켬 / 없음 | 71% / 34% | 30.2 / 4 |

하단 탭 막대의 배경 효과 하나가 패스 대부분을 만든다. 원인 후보는 효과 결과의 합성(`DestOut` 뒤 `Plus`)이다. 모든 대상에 depth buffer를 주면 Testbed 3의 WebGPU 사용률은 27.5%에서 22.5%로 줄었고 Cupertino 2에서는 변화가 없었다.

| 지표 | 당시 값 | 후속 목표 |
| --- | --- | --- |
| 홈 WebGPU 렌더 패스 | 23.1회 | 8회 이하 |
| 홈 GPU 사용률, WebGPU / WebGL2 | 74% / 71% | 60% / 45% 이하 |
| 홈 메인 스레드 | 4.49 / 3.09 ms | 3.8 / 2.9 ms 이하 |
| 홈에서 그린 프레임 비율 | 94.4~96.7% / 97.7~98.2% | 98% 이상 |
| Testbed 3 홈 WebGPU 사용률 | 27.5% | 23% 이하 |

WebGL2의 목표는 전용 렌더러를 기준으로 정한 값이라 wgpu 경로에서 다시 정해야 한다. 후보는 불투명한 사각 영역의 합성을 한 번의 그리기로 바꾸기, 영역 복사, uniform 재사용, depth, 글리프 아틀라스다.
