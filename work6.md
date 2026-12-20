# work6. Vello 프레임 비용 줄이기

2026-12-20 KST · UrivfLab · **w6.1~w6.4 구현과 검증 완료(미커밋). 인수 기준 가운데 Vello WebGPU의 그린 프레임 95%만 경계선이다**

## 결과

SIMD 모듈 하나만 배포하기로 정했다. GL 상태 조회를 없애고 빌드 옵션을 바꾼 뒤, [`frames` 스위트](Urivf/tests/vello-apps.browser.mjs)로 잰 그린 프레임 1장당 메인 스레드 시간(3회 중앙값)은 아래와 같다. 수정 전 값은 같은 날 같은 스위트로 HEAD 빌드를 잰 것이다.

| 장면 | 프로필 | 수정 전 | 수정 후 | 4초간 그린 프레임 / rAF, 수정 후 |
| --- | --- | ---: | ---: | --- |
| Cupertino 2 홈 스크롤 | Ganesh WebGL2 | 2.83 ms | 2.57 ms | 664 / 664 |
| | Vello WebGPU | 7.85 ms | 4.49 ms | 624 / 659 (수정 전 410 / 659) |
| | Vello WebGL2 | 8.78 ms | 3.09 ms | 652 / 667 (수정 전 437 / 538) |
| Variable Blur | Ganesh WebGL2 | 8.04 ms | 8.91 ms | 135 / 662 |
| | Vello WebGPU | 10.77 ms | 10.33 ms | 137 / 661 |
| | Vello WebGL2 | 20.07 ms | 9.18 ms | 136 / 662 |
| Testbed 3 홈 스크롤 | Ganesh WebGL2 | 6.41 ms | 6.56 ms | 281 / 661 |
| | Vello WebGPU | 12.12 ms | 8.68 ms | 285 / 653 |
| | Vello WebGL2 | 11.14 ms | 8.23 ms | 283 / 656 |

- **남은 문제.** 홈 스크롤에서 Vello WebGPU가 rAF의 95% 이상을 그린다는 기준은 경계선이다. 첫 측정의 3회는 96.7 / 94.4 / 95.0%(중앙값 624 / 657 = 94.98%), 다시 잰 3회는 96.1 / 95.5 / 95.6%였다. 건너뛴 프레임은 메인 스레드가 아니라 GPU 완료 시각에서 나온다([w6.4](#w64-남은-비용-조사)).
- `vello-web.wasm`은 909,704 B에서 984,910 B가 됐다(+8.3%, gzip -9로 336,678 → 358,025 B, +6.3%). Testbed 3의 초기 전송량은 Vello 프로필에서 19,769,174 → 19,841,164 B(+71,990 B), Ganesh에서 18,747,110 → 18,747,122 B(+12 B)다.
- Vello 프로필은 WebAssembly SIMD가 필요하다. 없는 브라우저에서는 런타임을 받기 전에 `wasm-simd` 단계의 오류로 멈춘다.
- 항목별 판정은 [인수 기준](#인수-기준)에 있다. 아래 "수정 전 진단"과 "측정"은 구현 전에 쓴 기록이다.

## 수정 전 진단

**Vello가 Ganesh보다 느린 원인의 대부분은 렌더러 구조가 아니라 빌드 설정과 WebGL2 경로의 GL 상태 조회다.** 둘 다 [work5](work5.md)의 구조를 바꾸지 않고 고칠 수 있다. Cupertino 2 홈 화면을 스크롤할 때 그린 프레임 1장당 메인 스레드 시간은 아래와 같다.

| 프로필 | 지금 | 빌드 옵션 적용(실측) | GL 상태 조회 제거까지(추정) | 4초간 그린 프레임, 지금 |
| --- | ---: | ---: | ---: | --- |
| Ganesh WebGL2 | 2.36 ms | 해당 없음 | 해당 없음 | 667 / 667 |
| Vello WebGPU | 6.63 ms | 4.24 ms | 4.2 ms | 493 / 664 |
| Vello WebGL2 | 6.81 ms | 4.72 ms | 2.9 ms | 595 / 620, rAF 8.7% 지연 |

측정 환경의 rAF 간격은 6.06 ms(165 Hz)다. 지금의 Vello는 이 예산을 넘어 프레임을 건너뛴다. 60 Hz 화면에서는 이 페이지가 지금도 예산 안이므로, 차이는 고주사율 화면, 효과가 많은 페이지, 느린 기기에서 드러난다.

| 원인 | 위치 | 프레임당 비용 | 고치는 방법 | 대가 |
| --- | --- | --- | --- | --- |
| WASM을 크기 최적화로, SIMD 없이 빌드 | [Cargo.toml](Urivf/engine/vello-web/Cargo.toml)의 `opt-level = "s"`, [빌드](Urivf/eng/build-vello.mjs)에 target feature 없음 | WASM 3.75 ms 가운데 2.35 ms | `opt-level = 3`과 `simd128` | 모듈 +8.5%, SIMD 없는 브라우저에서 Vello 로드 불가 |
| 효과 패스마다 GL 상태를 조회 | [passes.rs](Urivf/engine/vello-web/rust/passes.rs)의 `GlState::save` | 홈 2.0 ms, Variable Blur 약 8 ms(추정) | 조회 없이 상태를 추적하거나 패스 묶음당 한 번만 저장 | 없음 |

**첫 인수 목표**는 같은 화면에서 Vello WebGPU 4.5 ms 이하, Vello WebGL2 3.5 ms 이하이고 두 프로필 모두 rAF의 95% 이상에서 프레임을 그리는 것이다.

## 측정

Windows 11, AMD Radeon 780M, Chromium 156 headless(`--enable-gpu --ignore-gpu-blocklist --enable-unsafe-webgpu`), 1280×800, DPR 2, direct. 대상은 가변 blur·행렬 배경·blur 마스크 스타일을 추가한 작업 트리(미커밋)로 빌드한 [Cupertino 2](sample/urivf-cupertino-app-2/)다.

- 4초 예열 뒤 4초 동안 약 8 ms마다 휠 이벤트를 보내 스크롤 위치를 계속 바꾸고, CDP `Profiler`(표본 간격 200 µs)로 메인 스레드를 기록했다.
- **그린 프레임**은 rAF 한 번 사이에 WebGL2 draw 호출이나 `GPUQueue.submit`이 있었던 횟수다. 프레임당 시간은 유휴를 뺀 메인 스레드 시간을 이 횟수로 나눈 값이다.
- GPU 프로세스의 시간은 들어 있지 않다. 화면 표시 지연이나 GPU 부하를 판정하는 값이 아니다.
- 각 값은 1회 실행이다. 같은 조건을 다시 돌리면 약 0.3 ms 달라졌다(SIMD + `opt-level = 3`의 두 번째 실행은 4.52 / 4.89 ms).
- 함수 이름은 배포 런타임에 없다. 같은 cargo 산출물을 `--remove-name-section` 없이 wasm-bindgen에 넣은 사본을 `runtime/vello/` 자리에 대신 제공해 얻었다. manifest의 해시만 사본에 맞췄다.
- 측정 스크립트는 저장소 밖 임시 파일이었다. w6.1에서 저장소로 옮겼다.

### 빌드 옵션

같은 소스를 옵션만 바꿔 빌드했다. 값은 Vello WebGPU / Vello WebGL2다.

| 빌드 | WASM ms/프레임 | 전체 ms/프레임 | 그린 프레임 |
| --- | --- | --- | --- |
| 지금(`s`, SIMD 없음) | 3.75 / 3.22 | 6.63 / 6.81 | 493 / 595 |
| `opt-level = 3` | 2.26 / 1.90 | 5.00 / 5.50 | 641 / 613 |
| `simd128` | 1.79 / 1.50 | 4.80 / 5.25 | 610 / 618 |
| `simd128` + `opt-level = 3` | 1.40 / 1.12 | 4.24 / 4.72 | 653 / 633 |

- 지금 빌드에서 WASM 시간의 절반 이상이 `vello_common::strip::render` 하나다(1.67 / 2.11 ms). CPU에서 안티앨리어싱 스트립을 만드는 함수이고, `fearless_simd`가 컴파일 시점의 `target_feature = "simd128"`로 SIMD 구현을 고른다. 두 옵션을 켜면 0.42 / 0.37 ms가 된다.
- wasm-bindgen 뒤 이름을 지운 모듈은 909,704 B에서 987,434 B가 된다(+8.5%). gzip -9로는 336,678 B에서 358,897 B다(+6.6%).

### 옵션을 켠 뒤 남는 시간

| 구간 | Vello WebGPU | Vello WebGL2 |
| --- | ---: | ---: |
| `stage`(wire 검사, 장면 변환, 스트립 생성) | 1.11 ms | 0.99 ms |
| `present`(패스 실행과 GPU 제출) | 1.11 ms | 2.41 ms |
| 그 가운데 `GlState::save` | 해당 없음 | 2.03 ms |

- `GlState::save`의 2.03 ms는 `getIndexedParameter` 1.67 ms와 `getParameter` 0.30 ms다. 캡처와 효과 패스가 각각 한 번씩 부른다. 홈 화면에서는 [하단 탭 막대](packages/cupertino/src/bottom-tab-bar.ts)가 배경 필터를 쓴다. 프레임당 패스 수는 세지 않았다.
- WebGPU `present`에서는 `vello_gpu`의 `Renderer::render`가 0.65 ms다. 프레임마다 bind group과 buffer를 만드는 호출이 각각 0.05~0.1 ms다.
- `submit`(`stage` + `present`) 밖의 시간은 프레임워크의 build·layout·paint·hit test와 브라우저 내부 시간이며 세 프로필이 같이 낸다.

### Variable Blur 페이지

이 페이지에서는 같은 휠 입력에 세 프로필 모두 4초간 약 134프레임만 그렸다. 이유는 확인하지 않았다. 프레임당 값만 비교한다.

| 프로필 | 전체 ms/프레임 | JS ms/프레임 | rAF 지연 |
| --- | ---: | ---: | ---: |
| Ganesh WebGL2 | 8.13 | 5.90 | 0.3% |
| Vello WebGPU | 11.94 | 6.11 | 1.4% |
| Vello WebGL2 | 19.30 | 14.14 | 28.8% |

가변 blur는 캡처 1번과 효과 패스 6번을 돈다. WebGL2의 JS 시간이 WebGPU보다 8.0 ms 많은 것을 GL 상태 조회로 본다. 이 페이지에서 조회 시간을 따로 재지는 않았다. 빌드 옵션만 켜면 11.94 → 10.46 ms, 19.30 → 17.94 ms다.

## 구현 순서

### w6.1 측정을 저장소에 넣기

- [x] [브라우저 비교 스크립트](Urivf/tests/vello-apps.browser.mjs)에 프레임 비용 스위트를 넣는다. 위 방법대로 프로필마다 그린 프레임 수, rAF 지연 비율, 프레임당 메인 스레드 시간을 JS·WASM·브라우저 내부로 나눠 출력한다. 장면은 Cupertino 2의 홈 스크롤과 Variable Blur, Testbed 3의 홈 스크롤이다.
- [x] 프로필당 새 컨텍스트로 3회 돌려 중앙값을 낸다. 순서는 [work5의 benchmark](work5.md#성능)처럼 순환한다. 실행 제한 시간과 `finally` 정리도 같은 규칙을 따른다.
- [x] `stage`와 `present`는 [Vello 표시 구현](Urivf/sdk/src/backends/browser/vello/display.ts)이 이미 재는 `timing`을 읽는다. 배포 런타임에는 함수 이름이 없으므로 이름별 분해는 이 스위트에 넣지 않는다.
- [x] 수정 전 값을 이 문서의 표와 같은 조건으로 한 번 더 기록해 기준으로 삼는다.

**완료 조건**은 한 명령으로 세 프로필의 값이 나오고, 지금 빌드에서 위 표와 0.5 ms 이내로 맞는 것이다.

**결과.** `node Urivf/tests/vello-apps.browser.mjs frames`가 세 장면을 차례로 재고, `frames home`·`frames blur`·`frames testbed`는 한 장면만 잰다. 실행마다 한 줄, 프로필마다 `median` 한 줄을 낸다.

- `total`은 유휴를 뺀 메인 스레드 시간을 그린 프레임 수로 나눈 값이고 `js`·`wasm`·`browser`로 나뉜다. `velloWasm`은 Vello 모듈만의 시간, `stage`와 `present`는 glue의 두 함수에 든 시간이다. `late`는 rAF 간격이 중앙값의 1.5배를 넘은 비율, `queries`는 그린 프레임당 `getParameter`·`getIndexedParameter`·`isEnabled` 호출 수다.
- Testbed 3에서는 telemetry의 `velloStage`·`velloPresent` p95를 `stageP95`·`presentP95`로 함께 낸다. Cupertino 2는 telemetry를 노출하지 않으므로 두 장면의 `stage`·`present`는 프로파일에서 읽는다.
- V8은 `js-to-wasm` 래퍼를 모듈 사이에 공유해 CanvasKit의 URL로 보고하기도 한다. Vello 모듈은 glue의 `stage`·`present` 아래에서 시간이 가장 많은 WASM URL로 고른다.
- **0.5 ms 조건은 Vello에서 맞지 않았다.** HEAD 빌드의 홈 스크롤은 Ganesh 2.83 / WebGPU 7.85 / WebGL2 8.78 ms로, 위 표의 2.36 / 6.63 / 6.81 ms보다 0.47 / 1.22 / 1.97 ms 높다. 같은 날 원래 임시 스크립트로 재도 2.69 / 7.69 / 8.05 ms여서 차이는 스위트가 아니라 그 사이의 기기 상태와 앱 변경에서 온 것으로 본다. 원인은 더 가르지 않았다. 이후 비교는 모두 이날의 스위트 값을 기준으로 한다.

수정 전 기준(HEAD 빌드, 3회 중앙값)은 아래와 같다. Vello WebGPU / Vello WebGL2 순이다.

| 장면 | 전체 ms | Vello WASM ms | `stage` ms | `present` ms | 그린 프레임 / rAF | rAF 지연 | 조회/프레임 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 홈 | 7.85 / 8.78 | 3.93 / 3.65 | 3.45 / 3.30 | 1.34 / 3.04 | 410 / 659, 437 / 538 | 1.1% / 22.5% | 0 / 76.8 |
| Variable Blur | 10.77 / 20.07 | 2.86 / 2.63 | 2.15 / 2.14 | 1.76 / 12.02 | 134 / 654, 135 / 474 | 1.4% / 29.4% | 0 / 208 |
| Testbed 3 | 12.12 / 11.14 | 6.06 / 5.59 | 5.40 / 5.32 (p95 6.29 / 6.27) | 1.05 / 0.58 (p95 1.51 / 1.05) | 269 / 560, 277 / 569 | 15.9% / 15.1% | 0 / 0 |

### w6.2 WebGL2의 GL 상태 조회 없애기

`GlState`는 효과 패스가 바꾼 GL 상태를 Vello가 남긴 대로 돌려놓으려고 둔 것이다. 저장할 때 상태를 GL에 물어보는 것이 비용이다.

- [x] `vello_gpu` 0.5.0의 `render/webgl`을 읽어 `WebGlRenderer::render`가 시작할 때 스스로 다시 설정하는 상태와 이전 호출에서 이어받는 상태를 나눈다.
- [x] 이어받는 상태가 없으면 저장을 없애고, 패스가 끝날 때 정해진 값으로만 되돌린다. 있으면 그 항목만 crate가 직접 기억한다. 이 context를 건드리는 것은 `vello_gpu`와 [passes.rs](Urivf/engine/vello-web/rust/passes.rs)뿐이므로 GL에 묻지 않아도 값을 알 수 있다.
- [x] 위 판정이 어려우면, 장면 패스 사이에 이어지는 캡처·효과 묶음마다 한 번만 저장하고 다음 장면 패스 전에 복원한다. 가변 blur의 7회가 1회가 된다. 판정이 됐으므로 이 방식은 쓰지 않았다.
- [x] 텍스처를 만들 때의 `TEXTURE_BINDING_2D` 조회(`passes.rs`, [web.rs](Urivf/engine/vello-web/rust/web.rs))가 프레임마다 불리는지 확인하고, 불리면 같은 방법으로 없앤다.

**완료 조건**은 정지 상태가 아닌 프레임에서 `getParameter`·`getIndexedParameter` 호출이 0회(묶음 방식이면 장면 패스 사이 묶음당 한 벌)이고, [표면 검사](Urivf/tests/vello-surfaces.browser.mjs)와 앱 스위트가 WebGL2에서 그대로 통과하는 것이다. Variable Blur 페이지에서 Vello WebGL2의 프레임당 시간이 Vello WebGPU와 1.5 ms 이내여야 한다.

**결과.** 저장과 복원을 모두 없앴다. 완료 조건 셋을 모두 만족한다.

- `vello_gpu` 0.5.0의 패스(clear, strip, blend, filter, copy)는 그리기 전에 framebuffer, viewport, program, vertex array, uniform buffer 바인딩, 쓰는 unit의 텍스처, BLEND·DEPTH_TEST·SCISSOR_TEST를 스스로 설정한다. 이어받는 것은 스스로 바꾸지 않는 값뿐이다. 생성할 때 정한 blend 함수, color mask, dithering, unit 0~3의 sampler, pixel store와 나머지 기본값이다. `text` 기능은 꺼져 있다.
- 효과와 캡처 패스는 이 가운데 dithering만 건드리고 끝날 때 다시 켠다. 그 밖에는 vertex array와 unit 0의 텍스처 바인딩을 풀어 둔다. 풀에 돌아간 텍스처가 묶인 채로 다음 패스의 대상이 되지 않게 하려는 것이다.
- `TEXTURE_BINDING_2D` 조회는 계획 텍스처를 만들 때와 문단·이미지를 올릴 때 불렸다. 둘 다 unit 0에 묶었다가 푸는 것으로 바꿨다. 프로그램을 링크할 때의 `CURRENT_PROGRAM` 조회도 없앴다.
- 홈과 Variable Blur의 그린 프레임당 조회는 76.8회와 208회에서 0회가 됐다. w6.2만 적용한 빌드에서 Vello WebGL2는 홈 8.78 → 6.23 ms(`present` 3.04 → 0.55 ms, rAF 지연 22.5 → 2.0%), Variable Blur 20.07 → 10.31 ms(rAF 지연 29.4 → 2.2%)였다. 같은 실행의 Vello WebGPU는 10.84 ms로 차이는 0.53 ms다.
- 표면 검사는 두 GPU 경로의 최대 채널 차이 0으로 통과했다.

### w6.3 WASM 빌드 옵션

- [x] [Cargo.toml](Urivf/engine/vello-web/Cargo.toml)의 release 프로필을 `opt-level = 3`으로 바꾼다. 이것만으로 WASM 시간이 3.75 → 2.26 ms이고 브라우저 요구 사항은 그대로다.
- [x] `simd128`을 켠다. [build-vello.mjs](Urivf/eng/build-vello.mjs)의 cargo 인수에 `--config`로 `target.wasm32-unknown-unknown.rustflags`를 넣으면 인수 배열이 이미 빌드 입력 해시에 들어 있어 캐시가 맞게 갱신된다. 환경 변수 `RUSTFLAGS`가 설정돼 있으면 cargo가 이 값을 무시하므로, 그 경우 빌드를 실패시키거나 값을 합친다.
- [x] SIMD 없는 브라우저에서 모듈 컴파일이 실패한다. [로더](Urivf/engine/vello-web/src/loader.ts)가 인스턴스화 전에 `WebAssembly.validate`로 SIMD를 확인하고, 없으면 원인이 드러나는 `VelloError`로 실패한다. 자동으로 Ganesh로 바꾸지 않는다([work5의 선택 계약](work5.md#선택과-배포-계약)).
- [x] manifest에 요구 기능을 적을지 정한다. 적으면 [배포 계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs)의 검사와 ABI 번호를 함께 바꾼다.
- [x] [vello-web README](Urivf/engine/vello-web/README.ko.md)와 영문판, [루트 README](README.ko.md)의 지원 표에 브라우저 최소 버전을 적는다.

**SIMD 결정.** WebAssembly SIMD는 대략 Chrome 91, Firefox 89, Safari 16.4부터 있다. `vello-webgpu`는 WebGPU가 있는 브라우저에서만 열리므로 사실상 영향이 없고, 범위가 줄어드는 것은 `vello-webgl2`다. 기본 프로필은 Ganesh이고 Vello는 앱이 고르는 선택형이므로 SIMD 모듈 하나만 배포하는 쪽을 권한다. 대안은 SIMD·비SIMD 두 모듈을 빌드해 로더가 고르는 것으로, 배포물이 약 1 MB 늘고 crate를 두 번 컴파일한다.

**완료 조건**은 w6.1 스위트에서 홈 스크롤의 Vello WASM 시간이 1.6 ms 이하이고, 모듈 크기 증가가 10% 이내이며, Rust·Node 테스트와 표면 검사, 앱 스위트가 통과하는 것이다. SIMD에서 안티앨리어싱 값이 달라질 수 있으므로 Ganesh 대비 픽셀 비교가 기존 한도 안인지 따로 확인한다.

**결정.**

- **SIMD 모듈 하나만 배포한다.** 위 권고대로다. 비SIMD 모듈은 만들지 않는다.
- **manifest에는 요구 기능을 적지 않는다.** 로더와 모듈은 한 패키지로 함께 배포되고 manifest의 해시로 묶여 있어, 로더가 아는 요구 사항과 모듈이 어긋날 수 없다. ABI는 4 그대로이고 배포 계약도 바꾸지 않았다. 대신 [Node 테스트](Urivf/tests/render-profiles.test.mjs)가 배포 모듈의 `target_features` 구역에 `+simd128`이 있는지 확인한다. 빌드 옵션과 로더의 검사가 따로 바뀌면 이 테스트가 실패한다.
- **`RUSTFLAGS`나 `CARGO_ENCODED_RUSTFLAGS`가 설정돼 있으면 빌드를 실패시킨다.** 값을 합치지 않는다. 합치면 환경에 따라 다른 모듈이 같은 입력 해시로 캐시에 남는다.
- **실패 단계 이름은 `wasm-simd`다.** 로더는 manifest를 확인한 직후, 런타임 파일을 받기 전에 검사한다. 실패는 캐시하지 않는다. 오류 화면에는 `wasm-simd`와 원인 문장이 그대로 나오고, SDK의 실패 기록에서는 다른 런타임 적재 실패와 같은 `vello-runtime`으로 분류된다. Ganesh로 바꾸지 않는다.

**결과.** 완료 조건을 모두 만족한다. 값은 Vello WebGPU / Vello WebGL2다.

| 홈 스크롤 | 수정 전 | w6.2 + w6.3 | 최종(w6.4 포함) |
| --- | --- | --- | --- |
| 전체 ms | 7.85 / 8.78 | 4.67 / 3.02 | 4.49 / 3.09 |
| Vello WASM ms | 3.93 / 3.65 | 1.52 / 1.20 | 1.48 / 1.16 |
| `stage` ms | 3.45 / 3.30 | 1.12 / 1.04 | 1.16 / 1.04 |
| `present` ms | 1.34 / 3.04 | 1.15 / 0.40 | 1.09 / 0.41 |

- 모듈은 909,704 → 984,910 B(+8.3%), gzip -9로 336,678 → 358,025 B(+6.3%)다. glue는 105,420 → 101,883 B로 줄었다. GL 상태 조회에 쓰던 import가 빠졌기 때문이다.
- Testbed 3의 `stage` p95는 6.29 / 6.27 → 2.76 / 2.72 ms다.
- Ganesh 대비 32 초과 픽셀 비율의 최댓값은 Testbed 3에서 DPR 1 / 1.25 / 2에 0.179 / 0.235 / 0.069%, Cupertino 2에서 0.051 / 0.485 / 0.028%다. Testbed 3는 [work5의 표](work5.md#web-화면과-입력)와 같은 값이다. Cupertino 2는 work5의 0.049 / 0.486 / 0.027%와 0.002%p 안에서 다른데, 그 뒤 앱에 Variable Blur 화면이 더해졌고 수정 전 빌드로 이 스위트를 다시 돌려 보지는 않았다. 스위트의 한도는 바꾸지 않았다.
- SIMD 검사가 실패하도록 `WebAssembly.validate`를 바꾼 페이지에서 두 Vello 프로필 모두 오류 화면에 "The Vello runtime needs WebAssembly SIMD…"를 보이고 멈춘다. 런타임 파일 요청은 0건이고 1.5초 뒤에도 요청과 캔버스 수가 그대로다(`simd` 스위트). 실제로 SIMD가 없는 브라우저에서는 실행하지 않았다.

### w6.4 남은 비용 조사

w6.2와 w6.3 뒤에 다시 측정하고, 프레임당 0.2 ms 이상 줄어드는 것만 구현한다. 아래는 후보이며 효과는 재지 않았다.

- [x] [planner](Urivf/engine/vello-web/rust/plan.rs)가 프레임과 프레임 조각마다 `Scene::new`로 장면을 새로 만든다. `vello_gpu`의 `Scene::reset`으로 크기별 장면을 재사용한다. **쟀고 구현하지 않았다.**
- [x] WebGPU 효과 패스가 프레임마다 만드는 bind group과 uniform buffer를 텍스처·프로그램별로 재사용한다. **쟀고 구현하지 않았다.**
- [x] `stage`는 프레임 전체를 매번 스트립으로 다시 만든다. 바뀌지 않은 picture의 결과를 재사용할 방법이 `vello_gpu` 0.5.0에 있는지 확인한다. **없다.**
- [x] 배경 효과 하나마다 프레임 전체를 중간 텍스처에 그렸다가 다시 그린다. 캡처 영역만 그리는 방법과 GPU 쪽 비용을 함께 본다. 이 항목은 메인 스레드 프로파일로는 판정할 수 없으므로 GPU 완료 시각을 따로 잰다. **GPU 완료 시각을 쟀고, 제출을 묶는 것만 구현했다. 캡처 영역만 그리기는 구현하지 않았다.**
- [x] `wasm-opt`를 빌드에 넣었을 때의 크기와 시간을 잰다. 이 기기에는 설치돼 있지 않다. **쟀고 넣지 않았다.**

**결과.** w6.2와 w6.3을 적용한 빌드를 이름을 남긴 사본으로 다시 프로파일했다. 홈 스크롤의 Vello WebGPU 기준이다.

| 구간 | 프레임당 | 내역 |
| --- | ---: | --- |
| `stage` | 약 1.1 ms | 그리기 0.61 ms(그 가운데 `strip::render` 0.43 ms), clip 0.30 ms(대부분 실제 경로 clip) |
| `present` | 약 1.2 ms | `vello_gpu`의 `Renderer::render` 0.81 ms, 효과 패스 0.12 ms, 캡처 0.08 ms |

| 후보 | 잰 값 | 판정 |
| --- | --- | --- |
| 장면 재사용 | 할당 함수의 self time 합이 약 0.1 ms(`realloc` 0.05~0.07, `malloc`·`free` 약 0.05). 재사용으로 줄일 수 있는 상한이다. | 0.2 ms 미만. 구현하지 않음 |
| bind group·uniform buffer 재사용 | 우리 코드 몫은 0.08 ms 이하(`GpuFrame::uniform` 0.05 ms). `createBindGroup` 시간의 대부분은 Vello의 `create_external_texture_bind_group`이다. | 0.2 ms 미만. 구현하지 않음 |
| 바뀌지 않은 picture의 스트립 재사용 | `vello_gpu` 0.5.0의 `Scene`에는 만든 스트립을 따로 보관했다가 다른 장면에 넣는 API가 없다. | 고정한 버전에서는 불가 |
| WebGPU 제출 묶기 | 패스마다 `queue.submit`을 불러 홈에서 프레임당 약 7회, Variable Blur에서 16회였다. 캡처·효과 패스를 다음 장면 패스와 함께 제출해 홈 2.5회로 줄였다. 번갈아 잰 세 쌍에서 홈 4.76 / 4.62 / 4.51 → 4.45 / 4.44 / 4.47 ms(평균 −0.18 ms), Variable Blur −0.86 / +0.05 / −0.55 ms. 스위트 중앙값으로는 홈 4.67 → 4.49 ms, Variable Blur 10.67 → 10.33 ms다. | **구현.** Variable Blur에서 0.2 ms를 넘고 홈에서는 0.17~0.18 ms로 기준 바로 아래다 |
| 캡처 영역만 그리기 | 메인 스레드의 캡처 비용은 0.08 ms다. GPU 쪽 이득은 재지 않았다. 중간 텍스처가 프레임 크기라는 planner의 전제를 바꿔야 한다. | 구현하지 않음 |
| `wasm-opt`(binaryen 132) | `-O3`: 933,595 B(−5.2%), gzip 366,627 B(+2.4%). `-Oz`: 911,593 B(−7.4%), gzip 362,836 B(+1.3%). 번갈아 3회 잰 WASM 시간 중앙값은 WebGPU 1.50 → 1.43 / 1.42 ms, WebGL2 1.17 → 1.15 / 1.17 ms. 실행에 12~18초. | 0.2 ms 미만이고 전송 크기는 늘어난다. 넣지 않음 |
| 사각형 clip을 픽셀에 맞춰 안티앨리어싱 없이 처리(후보 밖 실험) | 약 −0.09 ms | 0.2 ms 미만. 되돌림 |

- **GPU 완료 시각.** 홈 스크롤의 Vello WebGPU에서 프레임의 첫 `submit`부터 `onSubmittedWorkDone`까지 중앙값 6.9~7.2 ms, p90 7.8~8.4 ms이고 1.3~2.4%가 12.1 ms(rAF 2번)를 넘는다. Variable Blur에서는 중앙값 15.3 ms다. 제출을 묶어도 이 값과 그린 프레임 수는 달라지지 않았다(이 측정에서는 약 692번의 rAF 가운데 667~673). 저장소 밖 임시 스크립트로 쟀고 스위트에는 넣지 않았다.
- 완료 중앙값이 rAF 간격 6.06 ms보다 길고 진행 중 프레임은 2장까지([renderer-events.ts](Urivf/src/hosting/renderer-events.ts))이므로, 완료가 늦는 프레임 뒤에서 한 장을 건너뛴다. 인수 기준의 95%가 경계선에 걸리는 이유다. GPU 프로세스의 시간이어서 이 작업의 범위 밖이다.
- 제출을 묶어도 순서는 같다. 장면 패스는 Vello가 다음 렌더에서 버퍼를 다시 쓰기 때문에 그 자리에서 제출하고, 그 앞에 쌓인 패스를 같은 호출에 먼저 넣는다. 계획이 끝나면 남은 패스를 텍스처를 풀에 돌려주기 전에 제출한다. 효과의 uniform buffer는 패스마다 새로 만들므로 `queue.write_buffer`가 앞 패스의 값을 덮지 않는다.
- `present`에 남은 시간의 대부분(0.81 ms)과 `stage`의 스트립 생성은 버전을 고정한 `vello_gpu` 안이다. 이 crate를 바꾸지 않고 0.2 ms 넘게 줄일 항목은 찾지 못했다.

## 인수 기준

| 확인 대상 | 기준 | 결과 |
| --- | --- | --- |
| 홈 스크롤, 1280×800, DPR 2 | 3회 중앙값으로 Vello WebGPU 4.5 ms 이하, Vello WebGL2 3.5 ms 이하. 두 프로필 모두 rAF의 95% 이상에서 프레임을 그린다. | **시간은 통과, WebGPU의 95%는 경계.** WebGPU 4.49 ms(다시 재서 4.41 ms), WebGL2 3.09 ms(3.10 ms). WebGL2는 6회 모두 97.7~98.2%를 그렸다. WebGPU는 96.7 / 94.4 / 95.0%, 다시 재서 96.1 / 95.5 / 95.6%다. 첫 측정의 중앙값은 624 / 657 = 94.98%로 기준에 0.02%p 못 미친다. |
| Variable Blur | Vello WebGL2의 프레임당 시간이 Vello WebGPU와 1.5 ms 이내, rAF 지연 5% 미만. | **통과.** WebGPU 10.33 ms, WebGL2 9.18 ms(WebGL2가 1.15 ms 낮다). rAF 지연 0.5% / 0.3%. 세 프로필 모두 4초에 약 136프레임만 그리는 이유는 이번에도 확인하지 않았다. |
| Ganesh | 프레임당 시간과 배포물이 바뀌지 않는다. Vello를 고르지 않은 앱에 추가 요청이 없다. | **배포물은 12 B 달라졌다.** SDK의 실패 단계 목록에 `'wasm-simd'`가 들어가 앱 번들이 12 B 늘었다(Testbed 3 초기 전송 18,747,110 → 18,747,122 B). 달라진 파일은 이름에 해시가 든 청크와 그것을 가리키는 `index.html`·`sw.js`·`build.json`이고, CanvasKit·폰트·자산은 같다. 프레임당 시간은 홈 2.83 → 2.57 ms, Variable Blur 8.04 → 8.91 ms, Testbed 3 6.41 → 6.56 ms로, 같은 빌드 안의 실행 간 편차(Variable Blur 7.62~8.93 ms) 안이다. `paths` 스위트에서 Ganesh 프로필의 Vello 런타임 요청은 네 실행 방식 모두 0건이다. |
| 화면 | [work5의 Web 화면 비교](work5.md#web-화면과-입력)와 같은 스위트가 같은 한도로 통과한다. `cupertino`, `magnifier`, `testbed`, `panels`, `effects`와 표면 검사를 포함한다. | **통과.** 최종 빌드에서 `cupertino`, `magnifier`, `testbed`, `panels`, `effects`, `paths`, 표면 검사가 한도 변경 없이 통과했다. 픽셀 비율은 [w6.3의 결과](#w63-wasm-빌드-옵션)에 있다. |
| 크기 | `vello-web.wasm` 증가 10% 이내. 초기 전송량을 수정 전후로 적는다. | **통과.** 909,704 → 984,910 B(+8.3%). Testbed 3의 초기 전송량은 Vello 두 프로필 모두 19,769,174 → 19,841,164 B(+71,990 B, +0.36%)다. 수정 전 값은 변경분을 치우고 HEAD를 빌드해 `benchmark` 스위트로 쟀다. 압축하지 않는 loopback 서버의 값이다. |
| 실패 표시 | SIMD 없는 환경에서 Vello 프로필이 원인을 알리고 멈춘다. 재시도 루프가 없다. | **통과(검사를 흉내 낸 환경).** `simd` 스위트와 [Node 테스트](Urivf/tests/render-profiles.test.mjs)로 확인했다. 실제 SIMD 없는 브라우저에서는 실행하지 않았다. |

### 재현

Rust Vello 63개, Node 115개 테스트가 통과했다. 변경한 스크립트의 포맷(`oxfmt`)과 `git diff --check`를 확인했다. 브라우저 스위트는 [work5](work5.md#재현과-남은-범위)와 같이 빌드된 샘플을 loopback에서 연다. Cupertino 2, Testbed 3, Backdrop Opacity, Shallow Water의 Web 빌드가 먼저 있어야 한다.

```powershell
npm run build:sdk
npm run build "--" --app sample/urivf-cupertino-app-2 --target web
npm run build "--" --app sample/urivf-testbed-app-3 --target web
cargo test --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test "Urivf/tests/*.test.mjs"
node Urivf/tests/vello-apps.browser.mjs frames
node Urivf/tests/vello-apps.browser.mjs frames home
node Urivf/tests/vello-apps.browser.mjs simd
node Urivf/tests/vello-surfaces.browser.mjs
```

`frames`는 장면마다 프로필당 3회씩 9번, 한 번에 8초를 스크롤한다. 값은 기기 상태에 따라 실행 사이에 홈에서 약 0.1~0.3 ms, 그리는 프레임이 적은 Variable Blur와 Testbed 3에서 1 ms 안팎까지 달라진다. Testbed 3는 w6.3 직후 7.80 / 7.38 ms였고 최종 빌드에서 두 번 모두 8.7 / 8.1~8.2 ms였다. WebGL2 경로의 코드는 그 사이에 바뀌지 않았으므로 측정 시점의 차이로 보지만 원인을 가르지는 않았다. 수정 전후는 같은 날 이어서 재서 비교한다.

## 범위 밖

- Vello worker, 자동 프로필 전환, 기본값 변경. work5에서 별도 결정으로 둔 항목이다.
- 문단을 CanvasKit CPU 래스터로 받는 구조. 이번 측정 장면에서는 병목으로 나타나지 않았다.
- GPU 프로세스 시간과 전력. w6.4에서 필요한 항목만 잰다.
- Android WebView와 WebView2에서의 수치. 브라우저에서 기준을 맞춘 뒤 같은 스위트로 잰다.
