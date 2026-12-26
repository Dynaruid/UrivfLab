# Vello 프레임 비용 줄이기

원문 `work6.md` · 2026-12-20 작성·완료 (KST) · **w6.1~w6.4 완료. Vello WebGPU의 "rAF 95% 이상 그리기"만 경계선** · 구현 `f588881` · 원문 조회 `git show 7d79d95:work6.md`

[work5](../19/work5-summary.md)의 Vello가 Ganesh보다 느린 원인은 대부분 렌더러 구조가 아니라 WASM 빌드 설정과 WebGL2 효과 패스의 GL 상태 조회였다. 아래 WebGL2 값은 `vello_gpu` 전용 렌더러의 것이다. [work7](work7-summary.md)에서 wgpu로 통합한 뒤의 값은 그 문서에 있다.

## 결과

그린 프레임 1장당 메인 스레드 시간이다(3회 중앙값, ms).

| 장면 | 프로필 | 수정 전 | 수정 후 | 4초간 그린 프레임 / rAF, 수정 후 |
| --- | --- | ---: | ---: | --- |
| Cupertino 2 홈 스크롤 | Ganesh WebGL2 | 2.83 | 2.57 | 664 / 664 |
| | Vello WebGPU | 7.85 | 4.49 | 624 / 659 (수정 전 410 / 659) |
| | Vello WebGL2 | 8.78 | 3.09 | 652 / 667 (수정 전 437 / 538) |
| Variable Blur | Ganesh WebGL2 | 8.04 | 8.91 | 135 / 662 |
| | Vello WebGPU | 10.77 | 10.33 | 137 / 661 |
| | Vello WebGL2 | 20.07 | 9.18 | 136 / 662 |
| Testbed 3 홈 스크롤 | Ganesh WebGL2 | 6.41 | 6.56 | 281 / 661 |
| | Vello WebGPU | 12.12 | 8.68 | 285 / 653 |
| | Vello WebGL2 | 11.14 | 8.23 | 283 / 656 |

## 측정 방법

`node Urivf/tests/vello-apps.browser.mjs frames`가 세 장면을 잰다. `frames home`, `frames blur`, `frames testbed`는 한 장면만 잰다. [스크립트](../../../../Urivf/tests/vello-apps.browser.mjs)

- 환경은 Windows 11, AMD Radeon 780M, Chromium 156 headless, 1280×800, DPR 2, direct, rAF 간격 6.06 ms(165 Hz)다.
- 4초 예열 뒤 4초 동안 약 8 ms마다 휠 이벤트를 보내고 CDP `Profiler`(200 µs)로 메인 스레드를 기록한다. 프로필마다 새 컨텍스트로 3회 재고 순서를 순환한다.
- 그린 프레임은 rAF 한 번 사이에 WebGL2 draw나 `GPUQueue.submit`이 있었던 횟수다. 유휴를 뺀 시간을 이 수로 나눈다. GPU 프로세스 시간과 화면 표시 지연은 들어 있지 않다.
- `js`·`wasm`·`browser`, `stage`(장면 변환)와 `present`(GPU 제출), 늦은 rAF 비율, 프레임당 GL 조회 수를 함께 낸다.
- 실행 사이에 홈은 0.1~0.3 ms, Variable Blur와 Testbed 3는 1 ms 안팎까지 달라진다. 수정 전후는 같은 날 이어서 재야 한다.

## 바꾼 것

| 항목 | 내용과 효과 |
| --- | --- |
| GL 상태 조회 제거 (w6.2) | 효과·캡처 패스마다 하던 저장과 복원을 없앴다. `vello_gpu`가 그리기 전에 필요한 상태를 스스로 설정하는 것을 소스에서 확인했다. 프레임당 조회가 홈 76.8회, Variable Blur 208회에서 0회가 됐다. |
| WASM 빌드 옵션 (w6.3) | `opt-level = 3`과 `simd128`. 홈의 Vello WASM 시간이 WebGPU 3.93 → 1.48 ms, WebGL2 3.65 → 1.16 ms가 됐다. 모듈은 909,704 → 984,910 B(+8.3%, gzip +6.3%)다. |
| WebGPU 제출 묶기 (w6.4) | 패스마다 부르던 `queue.submit`을 다음 장면 패스와 함께 보내 홈에서 프레임당 약 7회를 2.5회로 줄였다. 홈 약 −0.18 ms. |

**SIMD 결정.** SIMD 모듈 하나만 배포한다. 없는 브라우저에서 Vello 프로필은 런타임을 받기 전에 `wasm-simd` 단계의 오류로 멈추고 Ganesh로 바꾸지 않는다. 대략 Chrome 91, Firefox 89, Safari 16.4부터 지원한다. 빌드 환경에 `RUSTFLAGS`나 `CARGO_ENCODED_RUSTFLAGS`가 있으면 빌드를 실패시켜 다른 모듈이 같은 캐시에 남지 않게 했다.

## 재고 넣지 않은 것

기준은 프레임당 0.2 ms 이상 감소였다.

| 후보 | 잰 값 |
| --- | --- |
| 장면 재사용(`Scene::reset`) | 줄일 수 있는 상한이 약 0.1 ms |
| bind group·uniform buffer 재사용 | Urivf 코드의 몫이 0.08 ms 이하 |
| 바뀌지 않은 picture의 스트립 재사용 | `vello_gpu` 0.5.0에 해당 API가 없음 |
| 캡처 영역만 그리기 | 메인 스레드 비용 0.08 ms. GPU 이득은 재지 않음 |
| `wasm-opt` | WASM 시간 차이 0.1 ms 미만, gzip 크기는 1.3~2.4% 증가 |

## 판정과 남은 항목

- 목표는 홈에서 WebGPU 4.5 ms 이하, WebGL2 3.5 ms 이하였고 둘 다 통과했다. 모듈 증가 10% 이내, 화면 비교 한도, 실패 표시도 통과했다. Rust 63개, Node 115개 테스트가 통과했다.
- WebGPU가 그린 프레임 비율은 첫 측정 96.7 / 94.4 / 95.0%, 다시 재서 96.1 / 95.5 / 95.6%였다. 제출부터 GPU 완료까지 중앙값이 6.9~7.2 ms로 rAF 간격보다 길고 진행 중 프레임은 2장까지여서 가끔 한 장을 건너뛴다.
- Variable Blur에서 세 프로필 모두 4초에 약 136프레임만 그리는 이유는 확인하지 않았다.
- SIMD 없는 상황은 `WebAssembly.validate`를 바꾼 페이지로만 확인했다. Android WebView와 WebView2에서는 재지 않았다.
