# work3. 갤럭시에서 femtovg-webgpu로 Testbed 3을 쓸 때 나는 오류

2026-12-27 KST · UrivfLab `main` · 기준 `11e552a` · **w3.1·w3.2·w3.3 수정, 갤럭시에서 확인 · 커밋 전** · [결과](#결과) · [이전 작업](work2.md#결과)

갤럭시 S25에서 문제 두 가지를 확인해 엔진에서 고쳤고, 고친 앱을 확인하다가 찾은 세 번째 문제도 고쳤다. `환경`부터 `w3.2`까지는 고치기 전에 쓴 기록이다.

| | 문제 | 상태 |
| --- | --- | --- |
| [w3.1](#w31) | `ImageFilter.matrix`가 걸린 레이어를 femtovg가 거부해 앱 화면이 멈춘다. | [고침](#w31-결과). 늘어나는 오버스크롤이 부른다 |
| [w3.2](#w32) | 일부 글자와 도형이 삼각형 단위로 빠진 채 그려진다. | [고침](#w32-결과). 장면 여러 개를 한 번에 제출할 때 이 기기의 WebGPU에서만 난다 |
| [w3.3](#w33-결과) | 네이티브 입력 상자 위의 배경 흐림이 앱 바를 지날 때 사라진다. | [고침](#w33-결과). Android의 femtovg 두 프로필에서 난다 |

## 환경

- 기기: Galaxy S25(SM-S931N), Android 17, Adreno, 1080×2340, 480 dpi, WebView 159.0.8154.107
- 앱: `dev.urivf.urivftestbed3.tauri`, arm64 Release, 프로필 `femtovg-webgpu`, 11:02 빌드, 11:03 설치. work2의 변경이 들어간 커밋 `11e552a`(10:57) 뒤에 빌드했다.

<a id="w31"></a>

## w3.1. 행렬 필터 레이어를 그리지 못한다

화면 위쪽에 나온 오류다.

```
Error: femtovg-webgpu cannot draw this frame: saveLayer (image filter matrix on a layer, opcode 15)
is not drawn yet; the frame has 1 such commands: saveLayer (15); reasons: image filter matrix on a layer
```

**확인한 것**

- `save_layer`가 `Filter::Matrix`를 만나면 프레임 전체를 거부한다. 두 femtovg 프로필이 같은 코드를 쓰므로 `femtovg-webgl2`에서도 같은 오류가 날 것이다(실행해 보지는 않음). `BackdropFilter`의 행렬은 `Resample`로 이미 그린다.
- 거부된 뒤에는 [`display.ts`](Urivf/sdk/src/backends/browser/femtovg/display.ts#L872)가 `failed`를 세우고 화면을 멈춘다. 오류가 뜬 상태에서 두 번 스크롤해 봤고, 전후 화면 캡처 세 장이 완전히 같았다.
- 앱이 이 레이어를 만드는 곳은 [`RenderTransform.paint`](Urivf/src/framework/rendering/boxes.ts#L2596)다. `Transform`에 `filterQuality`를 주면 `ImageFilter.matrix` 레이어가 된다.

**이번 오류를 부른 조작: 늘어나는 오버스크롤로 추정**

- Material은 Android에서만 [`StretchingOverscrollIndicator`](packages/material/src/internal/scroll/scroll-behavior.generated.ts#L84)를 쓴다. 이 위젯은 [늘어나는 동안에만 `filterQuality: 'medium'`](Urivf/src/framework/widgets/stretch-effect.generated.ts#L136)을 준다. 목록 끝에서 더 당길 때 오류가 난다는 뜻이고, Windows 검사에서 드러나지 않은 것과도 맞는다.
- 다만 멈춘 화면은 목록 중간이고, 오류 직전의 조작은 로그로 가려낼 수 없었다. 기기에서 재현해 확정해야 한다.

**같은 거부에 걸릴 수 있는 다른 곳** (코드로만 확인)

- [Material 확대 페이지 전환](packages/material/src/internal/route/zoom-transition.ts#L553)의 캐시 없는 경로. Windows와 Linux의 기본 전환이고, Android 기본값은 다른 전환이다.
- [Cupertino 시트](packages/cupertino/src/sheet.ts#L259)에 덮인 화면이 줄어드는 동안
- 앱이 `ScaleTransition` 등에 `filterQuality`를 직접 준 경우

그래서 오버스크롤 쪽에서 `filterQuality`를 빼는 우회보다 엔진에서 그리는 편이 맞다.

**고칠 방향**

1. `save_layer`에서 행렬 레이어를 `push_isolated`로 따로 그리고, `Composite`에 행렬과 샘플링 품질을 넣어 `pop_isolated`에서 그 행렬을 거쳐 되돌려 그린다. 행렬은 배경 쪽과 같이 `transform * matrix * transform⁻¹`이다. 역행렬이 없으면 아무것도 그리지 않는다.
2. 따로 그릴 범위는 현재 클립이 아니라 **클립을 행렬의 역으로 옮긴 범위**에 샘플링 여유를 더한 것이다. 지금 `push_isolated`는 범위를 캔버스 안으로 자른다. 축소하는 행렬은 캔버스 밖 내용을 안으로 들여오므로, 그대로 쓰면 가장자리가 빌 수 있다.
3. 레이어에 bounds가 있을 때의 동작은 Ganesh와 비교해 맞춘다. `pushImageFilter`는 bounds를 주지 않으므로 위 사례에는 해당하지 않는다.

**검사**

- `scene.rs`의 단위 테스트가 지금의 거부를 기대한다. 그리는 동작을 확인하도록 바꾼다.
- `femtovg-ganesh`의 `layers` 그룹에 확대, 축소, 회전, 클립 안, 반투명 부모, 안쪽 `BackdropFilter`를 추가해 두 API를 Ganesh와 비교한다.
- Android로 인식되는 페이지에서 목록 끝을 당기는 앱 검사를 추가하고, 갤럭시에서 위아래 끝을 모두 당겨 본다.

<a id="w32"></a>

## w3.2. 글자와 도형이 일부 빠진다

같은 화면에서 본 것이다. 멈춘 화면은 거부되기 전에 마지막으로 그린 프레임으로 보이므로, w3.1을 고쳐도 남을 수 있다.

- `Blur strength …%`는 글자마다 사각형의 대각선 한쪽이 비어 있다. 글자 사각형을 이루는 삼각형 둘 중 하나가 빠진 모양이다. 통째로 없는 글자도 있다.
- `Open Host services`는 `O`가 없고 `p`는 오른쪽 위가 비었다. 나머지는 정상이다.
- 슬라이더 손잡이의 가장자리가 톱니 모양이고, 트랙 가장자리 선은 중간에서 끊긴다. 아래쪽 상자는 테두리 일부만 보인다.
- 앱 바의 제목과 아이콘, 체크무늬와 흐림 영역은 정상으로 보인다.

글자 모양 자체보다는 정점이나 그리기 범위의 일부가 빠진 쪽으로 보이지만, 확인한 원인은 없다. 아래를 순서대로 가려야 한다.

1. 오류가 나기 전, 막 켠 앱에서도 빠지는가. 스크롤 중에만 빠지는가.
2. 같은 기기의 `femtovg-webgl2`와 `ganesh-webgl2`에서는 정상인가.
3. work2 이전 엔진(`6b75d27`)에서도 빠지는가. work2는 Android에서 확인하지 않았으므로 w2.1과 w2.2의 회귀 여부를 먼저 가린다.
4. WebGPU 검증 오류나 장치 오류가 있는가. Release 앱의 logcat에서는 관련 줄을 찾지 못했다. `URIVF_WEBVIEW_DEVTOOLS=1`로 빌드하면 WebView 콘솔을 볼 수 있다.

## 진행 상태

- [x] w3.1 재현 조작 확정
- [x] w3.1 엔진에서 행렬 레이어 그리기, 검사 추가
- [x] w3.2 발생 조건 확인(위 1~4)
- [x] w3.2 엔진에서 고치기
- [x] 갤럭시에서 두 문제 재확인
- [x] w3.3 원인 확인, 고치기, 갤럭시에서 확인

<a id="결과"></a>

## 결과

<a id="w31-결과"></a>

### w3.1. 행렬 필터 레이어를 그린다

**부른 조작은 늘어나는 오버스크롤이 맞다.** 고치기 전 빌드를 Android로 인식되는 페이지로 열어 Testbed 3의 목록을 맨 위에서 더 당기면 같은 오류가 나고 멈춘다. 갤럭시에서도 고치기 전 앱의 Host services 페이지를 쓸다가 같은 오류를 봤다. 멈춘 화면이 목록 중간이었던 것도 설명된다. Platform views 페이지의 목록은 [늘어남을 꺼 두었지만](sample/urivf-testbed-app-3/src/platform-views-gallery.ts#L277) 아래 탐색 바는 따로 가로로 스크롤된다. 이 페이지에서 탐색 바를 끝까지 당기기만 해도 같은 오류가 난다. 처음 기록한 오류가 바로 그 조작이었는지는 알 수 없다.

- [`matrix_layer`](Urivf/engine/femtovg-web/rust/scene.rs#L1364)가 클립을 행렬의 역으로 옮긴 범위에 2픽셀을 더해 레이어를 따로 그리고, [`pop_isolated`](Urivf/engine/femtovg-web/rust/plan.rs#L1078)가 행렬과 샘플링 품질을 적용해 되돌려 그린다. 이 레이어는 캔버스 밖 내용도 담는다.
- bounds는 Skia처럼 레이어 내용을 정수 픽셀로 자른다. 바깥 픽셀도 바꾸는 합성이면 레이어가 아니라 내용만 자른다.
- 크게 축소하는 행렬은 레이어가 텍스처 한도를 넘을 수 있어, 한 변이 대상의 두 배와 2048픽셀 가운데 큰 쪽을 넘으면 내용을 줄여서 그린다. Skia와 같은 한도다.
- 역행렬이 없으면 아무것도 그리지 않는다. 배율이 0인 행렬에서 Ganesh는 내용을 변환하지 않고 그대로 그려서, 이 경우만 두 렌더러가 다르다. Ganesh 비교에서는 빼고 단위 테스트로 확인한다.

<a id="w32-결과"></a>

### w3.2. WebGPU에서는 장면을 하나씩 제출한다

엔진은 한 프레임의 명령 버퍼를 모아 한 번에 제출한다. femtovg는 장면마다 정점, 인덱스, 유니폼을 **같은 버퍼**에 복사하고, 그 복사를 명령 버퍼 안에 넣는다. 순서대로 실행되면 문제가 없지만, 이 기기에서는 배경 흐림 때문에 장면이 둘 이상인 프레임에서 삼각형이 빠졌다.

| 물음 | 답 |
| --- | --- |
| 1. 막 켠 앱에서도 빠지는가 | 스크롤 위치에 달렸다. Platform views를 처음 연 화면은 온전하고, 내려가다 특정 위치에서 깨지며 멈춰 있어도 그대로다. |
| 2. 다른 두 프로필은 정상인가 | 정상이다. 같은 앱을 `femtovg-webgl2`와 `ganesh-webgl2`로 열어 같은 여섯 위치를 봤다. |
| 3. work2의 회귀인가 | 아닌 것으로 본다. 모아서 제출하는 코드는 w1(`efe2939`)부터 있었고 `6b75d27`에도 똑같이 있다. 그 엔진을 기기에서 돌려 보지는 않았다. |
| 4. 검증 오류나 장치 오류가 있는가 | 없다. |

갤럭시의 실제 앱에서 WebGPU 호출만 바꿔 비교했다.

| 바꾼 것 | 결과 |
| --- | --- |
| 그대로 | 매번 깨진다. 아래 비교의 앞뒤로 다시 확인했다. |
| `cullMode: none` / 깊이 범위 0..1 | 여전히 깨진다. |
| 명령 버퍼마다 따로 제출 | 온전하다. |
| 장면마다 정점 버퍼만, 또는 인덱스 버퍼만 새로 만들기 | 둘 다 온전하다. |
| 한 번의 제출에 장면을 하나까지만 | 온전하다(두 번 실행, 여섯 위치씩). **이 방식을 넣었다.** |

- [`GpuFrame::scene`](Urivf/engine/femtovg-web/rust/passes.rs#L1466)이 장면을 추가하기 전에, 이미 모아 둔 장면이 있으면 먼저 제출한다. 장면이 하나인 프레임은 전과 같이 한 번 제출한다.
- WebGL2는 원래 온전해서 그대로 두었다.
- 늘어난 제출의 비용은 재지지 않았다. `frames --against`로 고치기 전 빌드와 번갈아 잰 3회 중앙값이다. 환경은 [work2](work2.md#결과)와 같다.

  | 장면 | 프로필 | 프레임당 제출 | 메인 스레드 ms/장 | drawn / rAF |
  | --- | --- | ---: | ---: | ---: |
  | Cupertino 2 홈 | femtovg WebGPU | 1 → 2 | 3.77 → 3.78 | 96.4 → 97.4% |
  | | Ganesh (전후 같은 코드) | | 2.32 → 2.32 | 99.8 → 100% |
  | Variable Blur | femtovg WebGPU | 1 → 2 | 8.27 → 7.70 | 19.8 → 19.7% |
  | | Ganesh (전후 같은 코드) | | 7.24 → 7.99 | 19.8 → 19.8% |

  Testbed 3 홈은 장면이 하나라 제출이 1번 그대로다.
- 드라이버나 브라우저의 결함으로 보이지만 증명하지는 못했다. 같은 버퍼 배치를 흉내 낸 작은 WebGPU 예제에서는 재현되지 않았다. Adreno만 골라 적용하지 않은 것은 wgpu가 브라우저 어댑터의 제조사를 알려 주지 않기 때문이다.

<a id="w33-결과"></a>

### w3.3. 네이티브 뷰 앞의 그림을 프레임 안에서 돌려준다

Platform views를 내려 `Edit text…` 상자가 앱 바 아래로 들어가기 시작하면, 그 위 흐림 상자에 비친 글자가 선명해지고 색만 입혀졌다. femtovg 두 프로필에서만 났다.

**원인.** Android에서 이 상자는 네이티브 뷰(`urivf.android.edit`)이고, 흐림도 Android 호스트가 직접 그린다. 호스트는 흐림보다 위에 오는 앱의 그림을 프레임과 함께 받아야 한다. 단순한 사각형은 도형으로 넘기지만, 흐림이 읽는 범위가 앱 바에 닿으면 아이콘이 들어와 픽셀이 필요하다. Ganesh는 픽셀을 바로 돌려주는데 femtovg는 오류를 던졌다. [`prepare`](Urivf/sdk/src/backends/browser/native-platform-views.ts#L306)가 그 오류를 받아 흐림 없는 방식으로 조용히 넘어갔다. 데스크톱 브라우저에서는 이 상자가 네이티브 뷰가 아니라서 나지 않았다.

**고친 것**

- 엔진에 [`draw_now`](Urivf/engine/femtovg-web/rust/web.rs#L861)를 넣었다. 프레임의 한 구역을 화면과 따로 그리고 그 픽셀을 바로 돌려준다. SDK의 [`drawNow`](Urivf/sdk/src/backends/browser/femtovg/display.ts#L351)가 이것을 네이티브 호스트에 넘긴다.
- WebGPU는 버퍼를 바로 읽을 수 없어서, 같은 장치의 `OffscreenCanvas`에 그리고 2D 캔버스로 읽는다. WebGL2는 텍스처에 그리고 `readPixels`로 읽는다.
- 엔진 ABI가 8에서 9로 올랐다.

**비용.** 상자가 앱 바를 지나는 동안에만 프레임마다 한 번 읽고, 그때 메인 스레드가 GPU를 기다린다. 갤럭시에서 위아래로 1.5초씩 쓸며 쟀다. 구역은 폭 492픽셀, 높이 300~430픽셀쯤이다.

| 프로필 | 한 번 읽기, 중앙값 | rAF 간격 p95 |
| --- | ---: | ---: |
| femtovg WebGPU (5회) | 8~13 ms | 27~34 ms |
| femtovg WebGL2 (1회) | 4.0 ms | 25 ms |
| Ganesh (1회) | 3.5 ms | 29 ms |

WebGPU는 읽기가 두세 배 느리지만 프레임 간격은 Ganesh와 비슷했다. 2D 캔버스의 `willReadFrequently`를 꺼도 빨라지지 않았다.

### 검사

모두 통과했다.

- 엔진 단위 테스트 154개. 거부를 기대하던 단언을 지우고, 행렬 레이어 테스트 다섯 개를 넣었다.
- [`femtovg-ganesh`](Urivf/tests/femtovg-ganesh.page.mjs#L530)에 `matrix layers` 그룹을 넣었다. 확대, 축소, 회전, 클립 안, 반투명 부모, 안쪽 `BackdropFilter` 등 17개 장면이고, 두 API의 68프레임에서 채널 차이가 32를 넘는 픽셀은 프레임마다 많아야 하나다.
- [`femtovg-apps.browser.mjs overscroll`](Urivf/tests/femtovg-apps.browser.mjs#L435)을 넣었다. Android로 인식되는 Testbed 3에서 목록 위아래 끝을 당겨 Ganesh와 비교하고, 놓으면 처음 화면과 완전히 같아지는지 본다. 고치기 전 빌드에서는 실패한다.
- `femtovg-surfaces`, 앱 비교(`panels`, `testbed`, `cupertino`, `magnifier`, `effects`, `paths`), `npm test`, 린트, 형식 검사. `testbed`는 다른 작업과 함께 돌리면 글 입력 단계의 좌표 비교에서 실패할 때가 있다. 고치기 전 빌드도 그렇고, 따로 돌리면 통과한다.
- 갤럭시 S25에 일반 Release를 설치해 확인했다. Platform views를 조금씩 내리며 본 열 위치가 모두 온전했다. 탐색 바 왼쪽 끝, Components 맨 위, Color 맨 아래를 당기면 늘어났다가 처음 화면으로 돌아왔다.
- w3.3: [`femtovg-surfaces`](Urivf/tests/femtovg-surfaces.page.mjs#L346)에 `drawNow` 검사를 넣었다. 두 API에서 바로 돌려받은 구역이 나중에 읽은 화면과 같은지, 배율이 다른 프레임과 빈 구역, 크기가 맞지 않는 요청, 그 뒤의 화면을 본다. 글자가 구역 왼쪽에 걸친 한 곳만 채널 차이 26까지 허용하고 나머지는 완전히 같아야 한다. 네이티브 뷰 앞 그림이 프레임과 함께 호스트로 가는지도 본다.
- w3.3: [`femtovg-resources.test.mjs`](Urivf/tests/femtovg-resources.test.mjs#L691)가 화면이 열려 있을 때만 앞 그림을 돌려주고, 닫히면 다시 거부하는지 본다.
- w3.3: 갤럭시에서 DevTools 빌드로 세 프로필을 비교했다. femtovg 두 프로필 모두 멈춘 위치마다, 그리고 움직이는 동안 녹화한 프레임마다 흐림이 남았고 Ganesh와 같았다. 그 뒤 일반 Release(`femtovg-webgpu`)로 Platform views를 16단계 내리며 다시 봤다. 상자가 앱 바를 지나는 네 단계에서 흐림이 남았고 로그에 오류가 없었다.
- `femtovg-surfaces`의 `readAtLoss`는 다른 검사와 함께 돌리면 5초 제한에 걸릴 때가 있다. 전부터 있던 동작이고, 따로 돌리면 통과한다.

### 남은 것

- 다른 기기의 WebGPU는 확인하지 않았다.
- Android에서 네이티브 뷰가 앱 바 같은 다른 그림과 겹치는 프레임은 CPU를 거친다. 흐림이 앱 바에 닿으면 w3.3의 읽기와 Tauri 전달을, 흐림이 없으면 화면 전체 크기의 CPU Skia 그리기를 거친다. 위치만 바뀌는 프레임은 빠른 경로로 간다. 녹화에서 상자가 튀는 것은 이 CPU 프레임뿐이었고(최대 약 56픽셀), 나머지는 201프레임 가운데 185프레임이 1픽셀 안에서 맞았다. WebView 아래에 네이티브 뷰를 두고 앱 화면에 구멍을 내는 방식을 검토했지만, WebView·네이티브 뷰·그 위 `TextureView`로 된 지금 구조를 유지하기로 했다. 구조 안에서 줄일 여지는 있다. 네이티브 뷰 위의 그림이 바뀌지 않는 동안에는 다시 그리지 않고 위치만 보내는 것이다.
