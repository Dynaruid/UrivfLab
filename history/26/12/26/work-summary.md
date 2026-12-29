# main의 wgpu 렌더러를 Vello에서 femtovg로 교체

원문 `work.md` · 2026-12-26 작성 / 12-27 완료 (KST) · **w1~w5 완료, Windows Chromium·WebView2 확인** · 검토 기준 `a303442` · 원문 조회 `git show b6185be:work.md`

## 결과

`main`에서 Vello를 빼고 `femtovg-webgpu`와 `femtovg-webgl2`를 넣었다. 기본값은 `ganesh-webgl2`로 유지했다. 네 샘플이 두 새 프로필에서 동작했다. 세 장면 모두 그린 프레임당 메인 스레드 시간은 같은 API의 Vello보다 짧고 Ganesh보다 길었다.

Windows 11, Radeon 780M, 1280×800, DPR 2, 165 Hz에서 같은 날 빌드한 프로필을 번갈아 세 번 측정한 중앙값이다. 단위는 ms/장이다.

| 장면 | Ganesh | femtovg WebGPU | femtovg WebGL2 | Vello WebGPU | Vello WebGL2 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Cupertino 2 홈 | 2.66 | 4.70 | 4.29 | 5.17 | 4.90 |
| Variable Blur | 7.84 | 8.84 | 10.23 | 11.16 | 11.47 |
| Testbed 3 홈 | 6.38 | 6.61 | 6.91 | 9.60 | 9.04 |

장면 변환은 2.0~3.5 → 0.3~0.5 ms, 제출은 0.7~1.9 → 1.2~2.3 ms였다. **Cupertino 2 홈 WebGPU에서는 실제 그린 장수가 4초에 623 → 493장으로 줄었다.** GPU 완료가 늦었고, 카드 클립에 쓰는 마스크를 반복 생성하는 비용이 원인 중 하나였다. [후속 스크롤 개선](../27/work2-summary.md)

## 교체 범위

- **w1 전환.** [이전 Vello 구현](../20/work7-summary.md)은 `vello` 브랜치(`a303442`)로 보존했다. Vello의 wgpu 30과 femtovg의 31을 함께 유지하는 비용을 피하려고 `@urivf/femtovg-web`에 femtovg 0.29.1과 wgpu 31.0.1을 사용했다. 프레임 해석, 장면 계획, Parley 조판, 이미지와 효과 처리를 재사용했다.
- **w2 도형.** 둥근 사각형과 원의 그림자는 `box_gradient` 두 개를 겹쳤다. 경로 클립과 얇은 채우기에는 CPU 마스크를 유지했다. 두 API에서 도형 등 520프레임을 비교해 기준을 통과했다. `repeat`·`mirror` 그라디언트는 거절한다.
- **w3 글자.** 회전하지 않은 글자는 기기 픽셀 기준 92픽셀까지 아틀라스를 썼다. 나머지는 윤곽선으로, 색 글리프는 텍스처로 그렸다. 배치와 줄바꿈은 Ganesh와 같았다. 검은 글자는 12픽셀에서 26%, 40픽셀에서 7% 진했고 어두운 바탕의 흰 글자는 그만큼 옅었다.
- **w4 효과와 수명.** Backdrop Opacity 네 패널과 효과 미리보기에서 Ganesh와의 채널 차이가 32를 넘는 픽셀은 없었다. 크기 변경, GPU 손실·복구, 종료 때 자원 누락과 중복 반납도 없었다.
- **w5 배포.** femtovg 단독 앱에는 Skia·CanvasKit 패키지와 바이너리가 없었다. Wasm은 8,239,041 B(gzip 2,927,264 B)로 Vello 대비 4.8% 커졌다. SIMD 유무에 따른 시간 차이가 3% 이내여서 `simd128` 요구를 없앴다. 전환 직후 Ganesh 전용 배포물은 공용 코드와 ABI 변경으로 92 B 늘었다.

## 검증 범위

Rust 136개, Node 375개, 린트·형식 검사, 브라우저 검사와 샘플 비교 여섯 묶음이 통과했다. WebView2 159에서 Testbed 3을 세 프로필로 열었고 거절된 프레임이 없었다. OS 컨트롤 위 전경 창은 페이지 캡처에서 빠졌다.

이때 Android·Apple·Linux와 SIMD 없는 브라우저는 실행하지 않았다. [Galaxy S25의 오류 수정](../27/work3-summary.md)과 [프레임 비용 추가 개선](../29/work6a-summary.md)은 이후 작업이다.
