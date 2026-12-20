# work6. Vello 프레임 비용 줄이기

2026-12-20 KST · UrivfLab · **측정 완료, 구현 전. SIMD 사용 여부는 결정 필요**

## 결론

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
- 측정 스크립트는 저장소 밖 임시 파일이다. w6.1에서 저장소로 옮긴다.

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

- [ ] [브라우저 비교 스크립트](Urivf/tests/vello-apps.browser.mjs)에 프레임 비용 스위트를 넣는다. 위 방법대로 프로필마다 그린 프레임 수, rAF 지연 비율, 프레임당 메인 스레드 시간을 JS·WASM·브라우저 내부로 나눠 출력한다. 장면은 Cupertino 2의 홈 스크롤과 Variable Blur, Testbed 3의 홈 스크롤이다.
- [ ] 프로필당 새 컨텍스트로 3회 돌려 중앙값을 낸다. 순서는 [work5의 benchmark](work5.md#성능)처럼 순환한다. 실행 제한 시간과 `finally` 정리도 같은 규칙을 따른다.
- [ ] `stage`와 `present`는 [Vello 표시 구현](Urivf/sdk/src/backends/browser/vello-display.ts)이 이미 재는 `timing`을 읽는다. 배포 런타임에는 함수 이름이 없으므로 이름별 분해는 이 스위트에 넣지 않는다.
- [ ] 수정 전 값을 이 문서의 표와 같은 조건으로 한 번 더 기록해 기준으로 삼는다.

**완료 조건**은 한 명령으로 세 프로필의 값이 나오고, 지금 빌드에서 위 표와 0.5 ms 이내로 맞는 것이다.

### w6.2 WebGL2의 GL 상태 조회 없애기

`GlState`는 효과 패스가 바꾼 GL 상태를 Vello가 남긴 대로 돌려놓으려고 둔 것이다. 저장할 때 상태를 GL에 물어보는 것이 비용이다.

- [ ] `vello_gpu` 0.5.0의 `render/webgl`을 읽어 `WebGlRenderer::render`가 시작할 때 스스로 다시 설정하는 상태와 이전 호출에서 이어받는 상태를 나눈다.
- [ ] 이어받는 상태가 없으면 저장을 없애고, 패스가 끝날 때 정해진 값으로만 되돌린다. 있으면 그 항목만 crate가 직접 기억한다. 이 context를 건드리는 것은 `vello_gpu`와 [passes.rs](Urivf/engine/vello-web/rust/passes.rs)뿐이므로 GL에 묻지 않아도 값을 알 수 있다.
- [ ] 위 판정이 어려우면, 장면 패스 사이에 이어지는 캡처·효과 묶음마다 한 번만 저장하고 다음 장면 패스 전에 복원한다. 가변 blur의 7회가 1회가 된다.
- [ ] 텍스처를 만들 때의 `TEXTURE_BINDING_2D` 조회(`passes.rs`, [web.rs](Urivf/engine/vello-web/rust/web.rs))가 프레임마다 불리는지 확인하고, 불리면 같은 방법으로 없앤다.

**완료 조건**은 정지 상태가 아닌 프레임에서 `getParameter`·`getIndexedParameter` 호출이 0회(묶음 방식이면 장면 패스 사이 묶음당 한 벌)이고, [표면 검사](Urivf/tests/vello-surfaces.browser.mjs)와 앱 스위트가 WebGL2에서 그대로 통과하는 것이다. Variable Blur 페이지에서 Vello WebGL2의 프레임당 시간이 Vello WebGPU와 1.5 ms 이내여야 한다.

### w6.3 WASM 빌드 옵션

- [ ] [Cargo.toml](Urivf/engine/vello-web/Cargo.toml)의 release 프로필을 `opt-level = 3`으로 바꾼다. 이것만으로 WASM 시간이 3.75 → 2.26 ms이고 브라우저 요구 사항은 그대로다.
- [ ] `simd128`을 켠다. [build-vello.mjs](Urivf/eng/build-vello.mjs)의 cargo 인수에 `--config`로 `target.wasm32-unknown-unknown.rustflags`를 넣으면 인수 배열이 이미 빌드 입력 해시에 들어 있어 캐시가 맞게 갱신된다. 환경 변수 `RUSTFLAGS`가 설정돼 있으면 cargo가 이 값을 무시하므로, 그 경우 빌드를 실패시키거나 값을 합친다.
- [ ] SIMD 없는 브라우저에서 모듈 컴파일이 실패한다. [로더](Urivf/engine/vello-web/src/loader.ts)가 인스턴스화 전에 `WebAssembly.validate`로 SIMD를 확인하고, 없으면 원인이 드러나는 `VelloError`로 실패한다. 자동으로 Ganesh로 바꾸지 않는다([work5의 선택 계약](work5.md#선택과-배포-계약)).
- [ ] manifest에 요구 기능을 적을지 정한다. 적으면 [배포 계약](Urivf/sdk/tooling/contracts/src/web-runtime.mjs)의 검사와 ABI 번호를 함께 바꾼다.
- [ ] [vello-web README](Urivf/engine/vello-web/README.ko.md)와 영문판, [루트 README](README.ko.md)의 지원 표에 브라우저 최소 버전을 적는다.

**SIMD 결정.** WebAssembly SIMD는 대략 Chrome 91, Firefox 89, Safari 16.4부터 있다. `vello-webgpu`는 WebGPU가 있는 브라우저에서만 열리므로 사실상 영향이 없고, 범위가 줄어드는 것은 `vello-webgl2`다. 기본 프로필은 Ganesh이고 Vello는 앱이 고르는 선택형이므로 SIMD 모듈 하나만 배포하는 쪽을 권한다. 대안은 SIMD·비SIMD 두 모듈을 빌드해 로더가 고르는 것으로, 배포물이 약 1 MB 늘고 crate를 두 번 컴파일한다.

**완료 조건**은 w6.1 스위트에서 홈 스크롤의 Vello WASM 시간이 1.6 ms 이하이고, 모듈 크기 증가가 10% 이내이며, Rust·Node 테스트와 표면 검사, 앱 스위트가 통과하는 것이다. SIMD에서 안티앨리어싱 값이 달라질 수 있으므로 Ganesh 대비 픽셀 비교가 기존 한도 안인지 따로 확인한다.

### w6.4 남은 비용 조사

w6.2와 w6.3 뒤에 다시 측정하고, 프레임당 0.2 ms 이상 줄어드는 것만 구현한다. 아래는 후보이며 효과는 재지 않았다.

- [ ] [planner](Urivf/engine/vello-web/rust/plan.rs)가 프레임과 프레임 조각마다 `Scene::new`로 장면을 새로 만든다. `vello_gpu`의 `Scene::reset`으로 크기별 장면을 재사용한다.
- [ ] WebGPU 효과 패스가 프레임마다 만드는 bind group과 uniform buffer를 텍스처·프로그램별로 재사용한다.
- [ ] `stage`는 프레임 전체를 매번 스트립으로 다시 만든다. 바뀌지 않은 picture의 결과를 재사용할 방법이 `vello_gpu` 0.5.0에 있는지 확인한다.
- [ ] 배경 효과 하나마다 프레임 전체를 중간 텍스처에 그렸다가 다시 그린다. 캡처 영역만 그리는 방법과 GPU 쪽 비용을 함께 본다. 이 항목은 메인 스레드 프로파일로는 판정할 수 없으므로 GPU 완료 시각을 따로 잰다.
- [ ] `wasm-opt`를 빌드에 넣었을 때의 크기와 시간을 잰다. 이 기기에는 설치돼 있지 않다.

## 인수 기준

| 확인 대상 | 기준 |
| --- | --- |
| 홈 스크롤, 1280×800, DPR 2 | 3회 중앙값으로 Vello WebGPU 4.5 ms 이하, Vello WebGL2 3.5 ms 이하. 두 프로필 모두 rAF의 95% 이상에서 프레임을 그린다. |
| Variable Blur | Vello WebGL2의 프레임당 시간이 Vello WebGPU와 1.5 ms 이내, rAF 지연 5% 미만. |
| Ganesh | 프레임당 시간과 배포물이 바뀌지 않는다. Vello를 고르지 않은 앱에 추가 요청이 없다. |
| 화면 | [work5의 Web 화면 비교](work5.md#web-화면과-입력)와 같은 스위트가 같은 한도로 통과한다. `cupertino`, `magnifier`, `testbed`, `panels`, `effects`와 표면 검사를 포함한다. |
| 크기 | `vello-web.wasm` 증가 10% 이내. 초기 전송량을 수정 전후로 적는다. |
| 실패 표시 | SIMD 없는 환경에서 Vello 프로필이 원인을 알리고 멈춘다. 재시도 루프가 없다. |

## 범위 밖

- Vello worker, 자동 프로필 전환, 기본값 변경. work5에서 별도 결정으로 둔 항목이다.
- 문단을 CanvasKit CPU 래스터로 받는 구조. 이번 측정 장면에서는 병목으로 나타나지 않았다.
- GPU 프로세스 시간과 전력. w6.4에서 필요한 항목만 잰다.
- Android WebView와 WebView2에서의 수치. 브라우저에서 기준을 맞춘 뒤 같은 스위트로 잰다.
