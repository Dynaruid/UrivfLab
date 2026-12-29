# rust-skia로 Graphite WebGPU 렌더러 추가

원문 `work5.md` · 2026-12-28 작성·구현 (KST) · **w5.1~w5.5 완료, Windows 및 Galaxy S25 확인** · 검토 기준 `430364f` · 원문 조회 `git show b6185be:work5.md`

## 결과

`graphite-webgpu`를 네 번째 선택형 프로필로 추가했다. 기본값 `ganesh-webgl2`와 [femtovg 두 프로필](../26/work-summary.md)을 유지했다. **Graphite의 글자 모양과 줄바꿈은 Ganesh와 거의 같았다. 성능은 장면과 기기에 따라 달랐다.** 네 샘플로 비교한 뒤 샘플의 프로필 선언은 기존 세 개로 되돌렸다.

Windows 11, Radeon 780M, Chromium 156, 1280×800, DPR 2, 약 137 Hz에서 4초씩 번갈아 세 번 잰 중앙값이다. 단위는 그린 프레임당 메인 스레드 ms이며 괄호는 그린 장수다.

| 장면 | Ganesh | femtovg WebGPU | femtovg WebGL2 | Graphite |
| --- | ---: | ---: | ---: | ---: |
| Cupertino 2 홈 | 2.88 (549) | 4.30 (534) | 4.05 (540) | 3.51 (540) |
| Variable Blur | 7.09 (약 131) | 7.38 (약 131) | 8.07 (약 131) | 8.25 (약 131) |
| Testbed 3 홈 | 6.42 (272) | 5.48 (273) | 5.90 (273) | 6.57 (266) |

Graphite는 세 장면에서 Ganesh보다 2~22% 오래 걸렸다. Testbed 3 로컬 무압축 실행에서 첫 GPU 프레임은 Graphite 209~215 ms, Ganesh 76~87 ms였다. Graphite Wasm은 9.41 MB(gzip 3.60 MB), CanvasKit은 7.32 MB(gzip 2.96 MB)였다. [후속 성능·빌드 개선](../29/work6b-summary.md)

## 구현과 지원 범위

- **w5.1 설치와 선택.** [`@urivf/graphite-web`](../../../../Urivf/engine/graphite-web/README.ko.md)에 rust-skia 0.159.0(Skia m159)과 wgpu 31.0.1을 고정했다. 단독 앱에서 CanvasKit·femtovg 요청 없이 WebGPU에 그렸다. `auto`는 `direct`로 열고 워커와 자동 프로필 전환은 지원하지 않는다. WebGPU와 Wasm tail call·`exnref`를 요구하며 모듈을 받기 전에 검사한다.
- **w5.2 프레임.** 두 엔진이 `frame-wire` 디코더를 공유한다. 화면 텍스처를 받기 전 `stage`에서 오류를 처리해 이전 화면을 유지한다. 닫은 표면의 Context는 큐 작업이 끝나면 해제한다. 손실 복구와 두 뷰 중 하나만 닫기를 확인했고 12회 열고 닫은 뒤 남은 GPU 텍스처·버퍼는 0 B였다.
- **w5.3 뷰 서비스.** SkParagraph가 조판과 선택·좌표 질의를 맡았다. CanvasKit과 `fi` 합자 안의 커서, 말줄임표 옆 위치가 달랐다. 이미지 디코드·크기 지정·애니메이션·중첩 캡처는 femtovg와 공용이다.
- **w5.4 효과와 네이티브 뷰.** SkSL 우선, WGSL만 있으면 같은 장치에서 실행한다. WebGL2 전용 효과, 레이어 없는 명령의 장면 필터, 글자·레이어의 WGSL 전용 셰이더, 캡처를 paint로 쓰는 문단은 거절한다. Tauri 네이티브 뷰는 `@urivf/skia-foreground`를 연결한다. [명령별 지원](../../../../Urivf/sdk/src/backends/browser/graphite/support.ts)

## 화면 비교

w5.5에서 Ganesh와 같은 입력으로 그린 프레임을 비교했다. 아래 수치는 각 그룹에서 가장 차이가 컸던 프레임이다. 한 채널이라도 차이가 32를 넘으면 픽셀을 세었다. 비교 기준을 바꾼 세 그룹은 변경 후 한도를 함께 기록했다.

| 그룹 | DPR 1 초과 픽셀 / 평균 차이 | DPR 2 초과 픽셀 / 평균 차이 | 변경한 한도 (픽셀 / 평균) |
| --- | ---: | ---: | ---: |
| 도형 | 273 / 2.03 | 384 / 0.59 | 400 / 2.1 |
| 흐림 | 0 / 0.78 | 0 / 0.36 | 4 / 0.9 |
| 원근 | 78 / 1.23 | 23 / 0.34 | 100 / 1.4 |
| 경로 클립 | 104 / 0.45 | 220 / 0.24 | 유지 |
| 텍스트 | 37 / 0.24 | 44 / 0.05 | 유지 |

- 기울어진 선과 곡선은 안티에일리어싱을 꺼도 가장자리가 부드럽다. 그림 누락, 클립·순서 오류와 글자 이동은 없었다. 색 글자·회전 글자·이모지·색 레이어의 평균 차이는 0이었다.
- DPR 1·1.25·2 중 가장 나쁜 화면에서 Cupertino 2 홈은 0.0059%, Testbed 3 스크롤은 0.0195%가 32를 넘었다. Backdrop Opacity의 최대 차이는 3, Shallow Water(DPR 2)는 6픽셀이 32를 넘었다. 돋보기는 7픽셀, 오버스크롤은 1픽셀 이하였다.
- WebView2 159의 Graphite 단독 Testbed 3에서 Win32 컨트롤 위 전경·흐림·모달을 포함한 창 전체를 비교했다. 네 장면의 최대 차이는 6이었다.

## Galaxy S25

Android 17, WebView 159, Adreno, 120 Hz에서 **Testbed 3만** 확인했다. [삼각형 누락과 오버스크롤 멈춤](../27/work3-summary.md)은 없었다. 입력 및 백그라운드 복귀가 동작했고 GPU 검증 오류·손실·픽셀 읽기는 0회였다. Components 스크롤에서 Graphite가 약 11% 빨랐고 Document와 Platform views에서는 일관된 이점이 없었다.

[네이티브 뷰 측정법](../27/work4-summary.md)으로 10픽셀을 넘게 어긋난 프레임을 셌다. 흐림을 켜고 끈 순서로 Graphite는 1/486(11픽셀)과 0/484, Ganesh는 2/473과 10/430이었다. 키보드나 화면 이동 뒤 반투명 상자의 색조가 가끔 사라지는 현상은 원인을 찾지 못했다.

## 배포와 검증 범위

새 앱 생성부터 공급·개발·릴리스, 하위 URL과 오프라인 재방문, Ganesh로 재빌드할 때 Graphite 제거를 확인했다. Node 445개, Rust 세 크레이트 4·150·16개, 바인딩·린트·형식 검사, 네 프로필과 기존 세 프로필의 회귀 검사가 통과했다.

Android 13 에뮬레이터의 WebView 109에서는 두 WebGL2 프로필만 열렸다. 두 WebGPU 프로필은 오류를 알리고 멈췄다. WebView2와 S25에서 다른 세 샘플, S25의 GPU 시간·발열, Apple·Linux·Firefox·Safari는 확인하지 않았다.
