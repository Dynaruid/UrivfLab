# Galaxy S25의 femtovg 멈춤·화면 누락·배경 흐림 수정

원문 `work3.md` · 2026-12-27 작성·수정 (KST) · **w3.1~w3.3 수정 후 Galaxy S25에서 확인** · 기준 `11e552a` · 원문 조회 `git show b6185be:work3.md`

## 결과

Galaxy S25(SM-S931N, Android 17, Adreno, WebView 159)에서 Testbed 3 arm64 Release를 확인했다. [스크롤 개선](work2-summary.md) 뒤 발견한 세 문제의 발생 조건과 수정 범위가 달랐다.

### w3.1 목록 끝을 당기면 화면이 멈춤

Android의 늘어나는 오버스크롤이 `ImageFilter.matrix` 레이어를 요청했는데 femtovg가 거절했다. 세로 목록에서 늘어남을 꺼도 아래의 가로 탐색 바에서 재현됐다.

[엔진](../../../../Urivf/engine/femtovg-web/rust/scene.rs)이 클립을 역변환한 범위에 여유 2픽셀을 더해 별도 레이어를 그리고, 원래 행렬과 샘플링 품질로 합성하도록 바꿨다. 역행렬이 없으면 그리지 않는다. 배율 0에서 원본을 그리는 Ganesh와 차이가 남는다.

### w3.2 글자와 도형에서 삼각형이 빠짐

`femtovg-webgpu`에서 배경 흐림으로 장면이 여럿 생기면 각 장면의 정점·인덱스 등이 같은 버퍼를 사용했다. 한꺼번에 제출할 때 특정 위치에서 그림이 깨졌고, 버퍼를 나누거나 제출을 분리하면 정상으로 돌아왔다. **WebGPU의 한 제출에 femtovg 장면을 하나만 담도록 변경했다.** 단일 장면과 WebGL2는 그대로다.

GPU 검증 오류는 없었다. 작은 WebGPU 예제에서는 재현되지 않아 드라이버·브라우저 결함 여부는 확정하지 않았다. Windows에서 Cupertino 2 홈의 제출은 1 → 2회, 시간은 3.77 → 3.78 ms/장이었다.

### w3.3 입력 상자가 앱 바를 지날 때 흐림이 사라짐

앱 바 아이콘이 흐림 범위에 들어오면 Android 호스트가 같은 프레임의 전경 픽셀을 요청했다. femtovg가 거절하면 SDK가 흐림을 생략했다. 두 API에 `draw_now`와 SDK `drawNow`를 연결하고 ABI를 8에서 9로 올렸다. WebGPU는 `OffscreenCanvas`와 2D 캔버스, WebGL2는 `readPixels`로 해당 구역을 읽었다.

동기 읽기 한 번의 중앙값은 S25에서 WebGPU 8~13 ms, WebGL2 4.0 ms, Ganesh 3.5 ms였다. 이때 CPU가 GPU를 기다렸다. 겹치는 구간에서 상자가 튀는 문제는 [Android 전경 처리 개선](work4-summary.md)에서 따로 추적했다.

## 검증 범위

- 일반 Release에서 Platform views를 스크롤하며 확인한 10개 위치 모두 그림이 온전했다. 탐색 바·Components·Color를 끝까지 당겼다 놓으면 원래 화면으로 돌아왔다.
- DevTools 빌드에서 세 프로필의 흐림을 비교했다. 일반 Release의 WebGPU로 16단계 스크롤할 때 앱 바와 겹치는 네 단계 모두 흐림이 유지됐다.
- Rust 154개, 행렬 레이어 17장면·68프레임, 오버스크롤·동기 읽기·표면 수명·샘플 비교와 `npm test`, 린트·형식 검사가 통과했다. 입력 좌표 비교와 `readAtLoss`는 다른 검사와 동시에 실행할 때 간헐적으로 실패해 따로 확인했다.
- 다른 기기의 WebGPU는 미확인이다. 이후 같은 기기에서 그림 텍스처를 사용할 때 생긴 누락은 [패스별 제출과 캔버스 교체 수정](../29/work6a-summary.md#galaxy-s25-후속-수정)에서 다뤘다.
