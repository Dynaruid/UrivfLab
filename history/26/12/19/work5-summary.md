# Vello WebGPU·WebGL2 렌더링 백엔드 추가

원문 `work5.md` · 2026-12-19 작성 / 12-20 구현·비교 완료 (KST) · **w5.1~w5.5 완료. Android 실기기와 Android WebGPU 미확인** · 검토 기준 `abbb907` → w5.1 `e33d717` → w5.2 `9ee14bd` → w5.3 `85af901` → w5.4 `6ab609c` → w5.5 `f7d1bb9` · 원문 조회 `git show 7d79d95:work5.md`

이 문서의 Vello는 텍스트·이미지·캡처를 CanvasKit에서 빌리고, WebGL2에서는 `vello_gpu`의 전용 `WebGlRenderer`를 썼다. 두 구조 모두 [work7](../20/work7-summary.md)에서 교체됐으므로 아래 수치는 당시 구조의 값이다.

## 결정

- `vello_gpu` 0.5.0 하나로 두 백엔드를 만든다. Urivf의 `PaintFrame`을 Rust/WASM에서 공통 장면으로 바꾸고 마지막 GPU 제출만 나눈다. compute 기반 `vello`는 WebGL2에서 쓸 수 없어 제외했다.
- 프로필은 `ganesh-webgl2`(기본), `vello-webgpu`, `vello-webgl2`다. 앱은 `urivf.renderProfiles`로 공급할 프로필을 적고, 첫 항목이 기본값이다. 같은 빌드에서 `?profile=`로 고른다. Vello의 `auto`는 direct로 정해지고 명시적 worker 요청은 거절한다.
- GPU가 열리지 않으면 요청 프로필, 실패 단계와 원인을 알리고 멈춘다. 다른 렌더러나 GPU API로 자동 전환하지 않는다.
- 지원하지 않는 명령은 제출 전에 명령, picture 경로와 효과 이름을 담아 거절한다. [지원 표](../../../../Urivf/sdk/src/backends/browser/vello/support.ts)

## 단계별 결과

| 단계 | 결과 |
| --- | --- |
| w5.1 빌드·선택 연결 | [`@urivf/vello-web`](../../../../Urivf/engine/vello-web/README.ko.md) 패키지와 `runtime/vello/` 공급. 한 WASM에 두 경로가 들어갔다. 해시 불일치, 파일 누락, WebGPU 없음, adapter 없음, WebGL2 context 실패, 미공급 프로필을 다른 단계 이름으로 구분한다. 설정이 없는 앱에는 Vello 파일과 요청이 없다. |
| w5.2 장면 변환·수명 | TS와 Rust 해석기에 프레임 변형 1,200여 개를 넣어 판정이 모두 같았다. 두 표면의 픽셀 차이는 0이다. GPU 프로세스 충돌과 WebGL2 context 유실 뒤 복구했고, 미회수 lease와 중복 반환은 0건이다. WebGPU device는 60초에 3번을 넘게 잃으면 다시 열지 않는다. |
| w5.3 위젯·자원 | 이미지, 경로, 그라디언트, 그림자, 문단을 그린다. 문단은 CanvasKit CPU 래스터를 타일로 올렸다(work7에서 글리프 직접 그리기로 교체). WebGL을 막은 페이지에서도 WebGPU로 화면과 캡처가 동작했다. |
| w5.4 효과·플랫폼 뷰 | WGSL 원본과 WebGL2 결과를 함께 담는 `effect.json` 자산과 Web wire 버전 2를 도입했다. planner가 배경 필터와 효과 레이어 위치에서 프레임을 나눠 패스로 실행한다. 플랫폼 뷰의 앞뒤 표면은 모두 준비된 뒤에만 표시한다. 긴 문단은 보이는 타일만 래스터했다. |
| w5.5 비교·인수 | 반투명 배경 필터의 자식 투명도를 Skia의 `α·(자식 over F) + (1−α)·B`에 맞췄다. 경계 있는 blur의 경계 판정을 좌·상 포함, 우·하 제외로 통일했다. Windows 네이티브 전경이 Web wire v1만 받아 대체 위젯이 나오던 문제를 v2로 맞춰 고쳤다. |

## 플랫폼별 확인 결과

2026-12-20, Windows 11, AMD Radeon 780M. 숫자는 GPU가 완료한 프레임/수락한 프레임이다.

| 대상 | Ganesh WebGL2 | Vello WebGPU | Vello WebGL2 |
| --- | --- | --- | --- |
| Chromium 156, Windows, release | direct, `auto`→worker-shared, worker-transfer. Worker를 막으면 이유를 기록하고 direct | AMD RDNA 3. WebGL을 막아도 WebGL 요청 0회로 표시 | ANGLE D3D11. `navigator.gpu`를 지워도 동작 |
| Chromium 소프트웨어 GPU | 미확인 | 미확인 | SwiftShader 명시 시 11/11. `--disable-gpu`는 `webgl2-context`로 실패 |
| Windows x64 release EXE, WebView2 159 | Win32 화면 4/4 | Bgra8Unorm 3/3 | 4/4 |
| Android 13 Pixel 5 x86_64 에뮬레이터, WebView 109, Debug APK | 4/4, 스와이프와 홈 복귀 뒤 8/8 | `navigator.gpu`가 없어 `webgpu-unavailable`로 중단 | 4/4, 스와이프와 홈 복귀 뒤 8/8 |
| Android 물리 기기 | 연결 없음 | 미확인 | 미확인 |

- WebView2에서는 세 프로필 모두 Win32 편집기와 버튼 위에 전경을 합성했고 앞쪽 버튼과 네이티브 버튼의 클릭이 따로 전달됐다. OS 전경은 Skia/DirectComposition이다.
- Android 결과는 host GPU를 쓴 에뮬레이터의 값이며 실기기나 Release 결과가 아니다. Apple과 Linux는 검사하지 않았다.
- WebGL2 열은 전용 렌더러의 결과다. wgpu로 통합한 뒤의 확인 범위는 [work7](../20/work7-summary.md#확인하지-않은-것)에 있다.

## 화면 비교

Ganesh와 채널 차이가 32를 넘는 픽셀의 최대 비율이다. 레이아웃, 입력, 선택, 대화상자, 스크롤과 리사이즈를 함께 확인했다.

| 앱 | DPR 1 | DPR 1.25 | DPR 2 |
| --- | --- | --- | --- |
| Testbed 3 | 0.179% | 0.236% | 0.069% |
| Cupertino 2 | 0.049% | 0.486% | 0.027% |

[Backdrop opacity](../../../../sample/urivf-backdrop-opacity-app/README.ko.md)의 네 패널은 투명도 25·50·75·100%에서 32 초과 픽셀이 0개다. 시각을 고정한 Shallow Water는 WebGPU 32픽셀(0.0042%), WebGL2 27픽셀(0.0035%)이고, 움직이는 파동 전체의 동일성은 판정하지 않았다.

## 성능

Testbed 3 release, 960×800, DPR 1, direct, 프로필당 3회 중앙값이다. 화면 표시 지연을 잰 값이 아니다.

| 프로필 | 초기 전송 | 첫 GPU 완료 3회 | 스크롤 p50/p95 | 제출 p95 | WASM 메모리 CanvasKit / Vello |
| --- | ---: | --- | --- | ---: | --- |
| Ganesh | 18,728,984 B | 90 / 78 / 83 ms | 6.08 / 24.24 ms | 1.67 ms | 128 MiB / 없음 |
| Vello WebGPU | 19,735,933 B | 454 / 470 / 424 ms | 6.20 / 24.13 ms | 5.19 ms | 128 / 2.56 MiB |
| Vello WebGL2 | 19,735,933 B | 427 / 90 / 82 ms | 6.07 / 18.32 ms | 4.89 ms | 128 / 2.75 MiB |

제출 비용은 [work6](../20/work6-summary.md)에서 줄였다.

## 당시 검증과 남은 항목

Rust Vello 56개, Skia 전경 4개, Node 113개 테스트와 [표면 검사](../../../../Urivf/tests/vello-surfaces.browser.mjs), [샘플 비교](../../../../Urivf/tests/vello-apps.browser.mjs)가 통과했다. 샘플 비교는 release Web 샘플을 먼저 빌드해야 한다(`npm run build "--" --app sample/<이름> --target web`). `cupertino` 비교는 Cupertino 2의 `package.json`에 세 프로필을 임시로 적고 빌드한 뒤 되돌린다.

- Android 실기기의 GPU별 지원과 Android WebGPU는 확인하지 않았다.
- Vello WebGL2는 다른 창의 canvas를 열 수 없어 대화상자를 앱 안에서 연다.
- Vello worker, 자동 프로필 전환, 기본값 변경은 별도 결정으로 남겼다. CanvasKit 제거와 거절하던 필터·합성은 work7에서 다뤘다.
