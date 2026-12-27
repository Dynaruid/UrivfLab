# work2. femtovg에서 스크롤할 때 다시 만드는 마스크와 그림자 줄이기

2026-12-27 KST · UrivfLab `main` · 검토 기준 `6b75d27` · **w2.1·w2.2 구현, w2.3 판단, w2.4 측정 완료 · 커밋 전** · [결과](#결과) · [이전 작업](work.md#결과)

**결과.** 두 바가 흐려진 홈은 프레임당 장면 3 → 2, 실제 렌더 패스 33 → 8, 큰 R8 신규 생성 3 → 0장이 됐다. 같은 실행에서 수정 전후 빌드를 번갈아 잰 홈 WebGPU는 4초에 471 → 622장(`drawn / rAF` 71.0 → 93.7%), 홈 WebGL2는 5.83 → 4.35 ms/장이다. 1차 목표 90%와 WebGL2 0.4 ms는 채웠고 다음 목표 95%는 못 채웠다. Testbed 3의 femtovg 두 프로필은 수정 전후 차이가 같은 코드의 Ganesh 편차 안이라 미확정이다. 아래 1~3장은 구현 전에 쓴 검토와 계획이고, 달라진 점은 [결과](#결과)에 적었다.

**먼저 위아래 바가 서로 영향을 주지 않을 때 같은 배경을 읽게 한다.** Cupertino 2 홈에서 상단과 하단 바의 배경 흐림이 동시에 켜지면 한 프레임을 세 장면으로 나누는 것을 확인했다. 이때 첫 장면에서 쓴 카드 마스크를 다음 프레임이 오기 전에 femtovg가 버린다. 두 장면으로 줄여 전체 화면을 한 번 덜 그리고 기존 마스크 텍스처도 다시 쓰는 것이 첫 목표다. 그다음 스위치와 슬라이더의 그림자 다섯 개를 매번 흐리는 비용을 줄인다.

| 순서 | 바꿀 곳 | 우선 확인할 결과 |
| --- | --- | --- |
| [w2.1](#w21) | planner가 배경을 다시 떠야 하는 범위를 판정한다. | 두 바의 배경을 흐리는 홈에서 장면 3 → 2, 같은 크기로 움직일 때 큰 단일 채널(R8) 텍스처 신규 생성 3 → 0장. WebGPU가 그린 프레임 비율이 오른다. |
| [w2.2](#w22) | 작은 단색 `MaskFilter.blur` 결과를 표면별로 재사용한다. | 같은 그림자 다섯 개가 모두 적중하면 작은 렌더 패스 19개를 건너뛴다. WebGL2의 프레임당 시간이 줄어든다. |
| [w2.3](#w23) | 앞의 두 변경 뒤에도 남는 비용을 기준으로 추가 작업을 고른다. | 마스크 **업로드**와 효과용 **버퍼 생성**을 따로 판단한다. 이득이 작은 코드는 남기지 않는다. |
| [w2.4](#w24) | 기존 세 장면을 다시 재고 화면과 수명을 확인한다. | 단계별 채택 여부와 목표 달성 여부를 이 문서에 기록한다. |

`ganesh-webgl2` 기본값, 앱의 프로필 조합과 선택 순서, 두 femtovg 프로필의 direct 실행, 실패 시 보고 방식은 유지한다. femtovg 0.29.1과 wgpu 31.0.1을 그대로 쓴다. `vello` 브랜치, 샘플의 모양과 스크롤 동작, 글자 농도, 배율, 효과 품질은 바꾸지 않는다.

## 1. 어디가 느린가

[work.md의 w5](work.md#프레임-비용)에서 잰 값이다. Windows 11, Radeon 780M, Chromium, 1280×800, DPR 2, 165 Hz, direct, 프로필별 3회 중앙값이다. 각 칸은 **그린 프레임당 메인 스레드 ms / 4초 동안 그린 장수**다.

| 장면 | Ganesh WebGL2 | femtovg WebGPU | femtovg WebGL2 |
| --- | ---: | ---: | ---: |
| Cupertino 2 홈 | 2.66 / 664 | **4.70 / 493** | **4.29 / 644** |
| Variable Blur | 7.84 / 131 | 8.84 / 131 | 10.23 / 131 |
| Testbed 3 홈 | 6.38 / 279 | 6.61 / 285 | 6.91 / 280 |

- **홈 WebGPU**는 `stage` 0.27 ms, `present` 2.22 ms다. 화면 주기 6.06 ms 안에 메인 스레드가 일을 끝내도 이전 작업 두 건이 남으면 다음 제출이 막힌다. [RendererEvents](Urivf/src/hosting/renderer-events.ts#L11)의 기본 한도는 2이고 [display](Urivf/sdk/src/backends/browser/femtovg/display.ts#L526)가 이를 확인한다. 완료 확인은 [프레임 콜백 직전](Urivf/sdk/src/backends/browser/services.ts#L256)과 [5 ms 타이머](Urivf/sdk/src/backends/browser/femtovg/display.ts#L880) 양쪽에서 한다. 대기열을 늘리거나 타이머를 더 자주 돌리는 일은 보류한다.
- **홈 WebGL2**는 이미 644장을 그린다. [그림자를 뺀 실험](work.md#그림자의-비용)에서 0.73~0.77 ms가 줄었다. 이 수치는 다섯 개를 통째로 없앤 경우의 절감 폭이다. 캐시에도 조회와 합성 비용이 든다.
- **Variable Blur와 Testbed 3**는 Ganesh도 그린 장수가 비슷하다. Variable Blur WebGPU의 `stage + present`는 1.95 ms다. 나머지 약 6.89 ms에는 입력, 배치, 페인트, 인코딩과 브라우저 작업이 함께 들어 있다. 세 장면 모두 같은 FPS를 목표로 하면 그 차이를 놓친다.

## 2. 현재 코드와 실행 경로에서 확인한 것

### 장면이 셋이면 마스크를 다시 만드는 이유

[홈](sample/urivf-cupertino-app-2/src/app.ts#L133)은 [섹션마다 RepaintBoundary](sample/urivf-cupertino-app-2/src/layout.ts#L50)를 둔다. [목록 구성](packages/cupertino/src/internal/list/list-build.ts#L177)은 `RoundedSuperellipseBorder`로 만든 배경과 행 전체를 `ClipPath`로 감싸고, [배경 자체도 경로로 칠한다](Urivf/src/framework/painting/rounded-superellipse-border.ts#L259). 경계가 보관한 picture를 다시 그릴 때도 [DrawList](Urivf/engine/femtovg-web/rust/draws.rs#L861)의 `Step::Clip`을 [Replay](Urivf/engine/femtovg-web/rust/passes.rs#L223)가 `canvas.clip_path`로 보낸다. 따라서 [이전 문서의 단색 사각형 한 개 치환](work.md#결과)만으로 이 카드의 마스크가 없어진다고 보기 어렵다.

[상단 내비게이션 바](packages/cupertino/src/internal/navigation-bar-layout.ts#L109)와 [하단 탭 바](sample/urivf-cupertino-app-2/src/scrollable-tab-bar.ts#L105)는 배경을 흐릴 때 각자 `ClipRect` 안에 `BackdropFilter`를 둔다.

1. [`capture_backdrop`](Urivf/engine/femtovg-web/rust/plan.rs#L538)는 이전 효과와 새 읽기가 겹치지 않아도 중간에 일반 그리기가 하나만 있으면 `target.drew` 때문에 다시 `cut`한다. [`snapshot → resume`](Urivf/engine/femtovg-web/rust/plan.rs#L305)은 대상 전체를 텍스처에 그리고 다음 장면의 첫 그리기로 그 텍스처 전체를 다시 읽는다.
2. [`GpuFrame::scene`](Urivf/engine/femtovg-web/rust/passes.rs#L1290)은 `Pass::Scene` 하나마다 `flush_to_output`을 호출한다. [`execute`](Urivf/engine/femtovg-web/rust/passes.rs#L821)가 명령 버퍼를 모아서 한꺼번에 제출해도 장면별 flush 횟수는 그대로다.
3. [고정한 femtovg](Urivf/engine/femtovg-web/Cargo.toml#L16) 0.29.1의 `src/lib.rs` 718~742행에서 flush마다 `clip_masks.end_frame()`을 부른다. `src/clip/mask.rs` 294~308, 460~490행에서 기존 여분 이미지를 먼저 비우고, 마지막 사용에서 두 번의 flush가 지난 마스크를 여분으로 돌린다. 64픽셀 단위로 크기를 맞춰 최대 8장을 둔다.

첫 장면에서만 쓰고 클립을 닫은 카드 하나를 예로 들면 다음과 같다. 다른 클립과 이미지 자리를 다투지 않고 카드가 같은 크기로 유지된다고 가정한다.

| 같은 카드를 다시 그릴 때까지 지난 flush | 마스크 상태 | 같은 모양을 정수 픽셀만큼 옮긴 경우 |
| ---: | --- | --- |
| 1 | 마스크 키와 내용이 남아 있다. | 잘린 범위와 부모 마스크까지 같으면 업로드도 생략할 수 있다. |
| 2 | 키는 사라지고 빈 이미지가 남아 있다. | 픽셀을 다시 만들어 기존 이미지에 올린다. |
| 3 | 빈 이미지도 사라진다. | 새 텍스처를 만들어 전체를 올린다. |

[기존 레이어 풀](Urivf/engine/femtovg-web/rust/passes.rs#L480)은 수명이 다른 단일 채널 마스크를 받지 않는다. `layer_size`에 `r8unorm`을 추가하면 femtovg가 아직 참조하는 이미지를 덮어쓸 수 있다.

### 기존 Release 앱에서 관찰한 GPU 작업

2026-12-27에 현재 워크스페이스의 Cupertino 2 `.urivf/web`을 Chromium 156.0.8078.4, 1280×800, DPR 2, `femtovg-webgpu` direct로 열었다. 앱의 WASM은 엔진 `dist`와 해시가 같고 8,239,041 B였다. 새로 빌드하지 않았다. [샘플 테스트의 서버와 입력 코드](Urivf/tests/femtovg-apps.browser.mjs#L59)를 사용하고 메모리에서만 WebGPU 호출을 셌다. 아래는 **구조를 확인한 짧은 관찰**이다. w5의 시간 측정과 분리한다.

| 구간 | 제출 한 번에 들어간 명령 버퍼 | 그중 장면으로 본 버퍼 | 실제 `beginRenderPass` | 폭 1,000 초과 R8 신규 / 업로드 |
| --- | ---: | ---: | ---: | ---: |
| 홈 맨 위, 입력 없음 | 5 | 2 | 29 | 0 / 3 |
| 홈 스크롤, 두 바가 흐려진 구간 | 9 | 3 | 33 | 3 / 3 |
| 홈에서 휠 한 번 후 추가 입력 없이 관찰 | 9 | 3 | 33 | 3 / 3 |
| Variable Blur, 기본 fastAdaptive 스크롤 | 16 | 3 | 40 | 0 / 0 |

- `GPUQueue.submit`에 전달한 버퍼를 세고 `GPUCommandEncoder.finish`에서 Urivf의 이름 있는 capture·effect 버퍼와 나머지 장면 버퍼를 구분했다. 큰 R8은 `createTexture`와 `copyBufferToTexture`의 대상을 따로 셌다. 폭 조건은 이 샘플의 카드 크기를 구분하는 관찰 기준이다.
- 첫 관찰에서 홈 상단 77건 모두 신규 0장이었다. 1초간 스크롤 중 106건 가운데 94건이 신규 3장이었다. 별도 확인에서 `(640, 560)`에 휠 `deltaY=181`을 보내고 1.2초 뒤부터 380 ms 동안 38건 모두 신규 3장이었다. [활동 표시기](sample/urivf-cupertino-app-2/src/app.ts#L204)가 있어 추가 입력 없이도 그린다.
- 대표 제출에서 새 R8은 `1344×384` 한 장과 `1344×320` 두 장이다. 합계 1,376,256 B이고 행 정렬까지 포함한 `bytesPerRow × height` 합은 1,572,864 B다. [capture의 좌표](Urivf/engine/femtovg-web/rust/passes.rs#L1484)와 출력 높이로 본 두 읽기 범위는 전체 폭에서 `y=[0,148)`과 `[1440,1600)`이다. Variable Blur의 추가 읽기는 `[486,1086)`이었다. **읽기끼리 떨어진 것만으로 공유를 결정할 수 없다.** 다음 읽기에 그 사이의 그리기가 닿는지가 조건이다.

### Variable Blur의 131장을 해석할 때

[`scrollFor`](Urivf/tests/femtovg-apps.browser.mjs#L714)는 CDP 입력 전송이 끝난 뒤에 8 ms를 더 기다린다. [휠 처리](Urivf/src/framework/widgets/scroll-position-with-single-context.ts#L176)는 유효한 이동을 바로 반영한다. 별도 관찰에서 1.6초 예열 후 2.2초간 같은 루프를 돌려 실제 이벤트와 이미 등록된 `onSubmittedWorkDone` 콜백을 셌다. 프로필은 WebGPU이고 시간은 ms다.

| 장면 | 보낸 휠 / 받은 휠 | drawn / rAF | CDP 응답 중앙값 | 완료 통지 p50 / p95 | 동시 미완료 최대 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 홈 | 70 / 70 | 251 / 353 | 11.7 | 8.2 / 19.1 | 2 |
| Variable Blur | 71 / 71 | 71 / 363 | 11.8 | 12.1 / 15.1 | 1 |
| Testbed 3 | 70 / 70 | 146 / 363 | 12.7 | 5.6 / 8.9 | 2 |

Variable Blur에서는 들어온 휠 수와 그린 장수가 같았다. 이 입력에서 4초에 약 130장이 나온다는 사실만으로 렌더러의 최대 처리량을 정할 수 없다. 완료 통지는 등록부터 Promise가 풀릴 때까지의 경과 시간이며 브라우저와 큐 대기가 섞인다. 화면에 실제로 표시된 시각은 관측하지 않았다.

## 3. 구현 순서

<a id="w21"></a>

### w2.1. 떨어진 두 바가 같은 배경을 읽게 하기

**첫 수정은 [`plan.rs`](Urivf/engine/femtovg-web/rust/plan.rs#L205)의 `Target`과 `capture_backdrop`이다.** 먼저 `backdrops_with_nothing_between_share_a_part_unless_one_reads_the_other` 옆에 중간에 글자와 배경색이 있는 경우를 추가하고, 같은 변경에서 판정을 구현한다. 별도 측정 도구를 먼저 만드는 단계는 두지 않는다.

현재와 제안하는 순서다. `A`와 `B`는 각각 전체 화면 크기의 중간 텍스처다.

```text
현재    내용 → A → 상단 필터(A) → A 위에 상단 결과와 제목 그리기 → B
                → 하단 필터(B) → B 위에 하단 결과와 탭 그리기 → 화면

변경    내용 → A → 상단 필터(A) → 하단 필터(A)
                → A 위에 상단 결과와 제목, 하단 결과와 탭을 원래 순서로 그리기 → 화면
```

1. **읽기 범위는 유지한다.** `capture_backdrop`이 이미 계산한 `read`를 쓴다. `effect.bounds`, `padding`, `read_padding`과 대상 경계까지 적용한 기기 픽셀 범위다. 아래 바에서 실제로 보이는 `write`만 비교하면 커널이 위쪽 픽셀을 읽는 경우를 놓친다.
2. **직전 `resume` 뒤 바뀔 수 있는 영역을 같은 좌표계로 기록한다.** `Target`마다 기존 `pending.write`와 별도로 일반 그리기의 누적 범위를 둔다. 처음은 비어 있고, `resume`이 넣는 전체 화면 복사 자체는 제외한다. 첫 구현은 `draw`, `glyphs`, `shadow`, `blurred`가 실행될 때 열려 있는 축 정렬 사각형 클립을 보수적으로 사용한다. 클립이 좁지 않으면 대상 전체로 잡는다. 왼쪽·위쪽 경계는 내림하고 오른쪽·아래쪽은 올림한 다음 안티앨리어싱에 1픽셀 여유를 둔다. 글자 폭을 추정해서 자르지 않는다.
3. **겹치면 기존처럼 자른다.** 새 조건은 같은 루트 대상의 `BackdropMode::Mix` 두 개에 먼저 적용한다. `backdrop`이 `capture_backdrop`에 현재 모드를 넘겨 주도록 한다. `base`와 앞선 `pending`이 있고, 모든 앞선 효과의 쓰기와 일반 그리기의 누적 범위가 새 `read`에 닿지 않을 때만 `base`를 다시 읽는다. 중간에 그린 영역을 모두 감싸는 사각형 하나로 시작한다. 실제 앱에서 범위가 지나치게 넓으면 어떤 그리기가 넓혔는지 확인한 뒤, 경계를 증명할 수 있는 단순 채우기만 더 좁힌다.
4. **증명하기 어려운 경우는 공유를 막는다.** 필터가 붙은 그룹, 열린 레이어, 차집합, 파괴적 합성, 격리 레이어 복귀, 행렬 재샘플링과 알 수 없는 변환은 다음 `resume`까지 보수적으로 처리한다. `drew`를 무조건 지우면 [`resample`](Urivf/engine/femtovg-web/rust/plan.rs#L962)의 조건도 바뀐다. 기존 빠른 경로와 `clipped_input`은 살리고 새 허용 조건만 좁게 추가한다.
5. **합성 순서와 자원 수명을 유지한다.** `run_effect`의 입력만 공유한다. 두 결과와 `DestOut → Plus`, 중간 제목과 버튼은 원래 순서대로 그린다. `reads`와 [`last_uses`](Urivf/engine/femtovg-web/rust/plan.rs#L175)에 두 결과와 공통 배경이 마지막 사용까지 남아야 한다. 풀의 동시 사용량과 한 프레임의 최대 바이트도 확인한다.

**판정**

- 상단 바의 필터 뒤에 상단 클립 안의 제목과 배경색을 그리고 하단 필터를 적용하는 고정 사례에서 `Scene` 3 → 2, `Capture` 2와 가우시안 `Effect` 4는 그대로, 총 계획 패스는 9 → 8이다. 2560×1600 RGBA8 텍스처 한 장의 색상 데이터는 15.625 MiB다. 실제 대역폭과 메모리 절감량은 따로 잰다.
- 중간에 하단을 칠하거나 패딩으로만 1픽셀 겹치면 반드시 다시 자른다. 평행이동, 중첩 클립, 반투명 바, 차집합과 확대경의 결과를 확인한다. 같은 백엔드에서 기존 경로와 새 경로의 고정 장면 픽셀이 같아야 한다.
- 실제 홈에서 두 바가 흐려지는 동안 장면 수, 신규 R8 수, R8 업로드 수를 함께 본다. 크기가 일정한 고정 사례는 예열 후 신규 0장, 실제 스크롤은 같은 구간에서 프레임당 신규 중앙값 0장이 목표다. 화면 밖으로 잘려 64픽셀 단위 크기가 바뀐 경우는 별도 집계한다. 업로드가 3회 남아도 캐시의 동작과 일치한다.

<a id="w22"></a>

### w2.2. 작은 단색 그림자는 한 번만 흐리기

[슬라이더](packages/cupertino/src/slider.ts#L122)는 [그림자 세 개](packages/cupertino/src/thumb-painter.ts#L14), 스위치는 [두 개](packages/cupertino/src/internal/switch/switch-values.ts#L31)를 [둥근 사각형으로 그린다](Urivf/src/framework/widgets/switch-painter.ts#L372). [`Builder::masked`](Urivf/engine/femtovg-web/rust/scene.rs#L897) → [`DrawList::blurred`](Urivf/engine/femtovg-web/rust/draws.rs#L816) → [`Replay::layer`](Urivf/engine/femtovg-web/rust/passes.rs#L247)에서 매번 가우시안 필터를 건다. 일반 `drawShadow`의 `box_gradient` 경로와 다르다.

대표 홈 제출의 첫 장면에서 작은 대상에 그리는 패스가 `5 + 3 + 5 + 3 + 3 = 19`개였고, 그 사이에 큰 화면으로 복귀했다. Variable Blur의 [고정 컨트롤](sample/urivf-cupertino-app-2/src/variable-blur-page.ts#L95)에서도 같은 패턴이 있었다. [w4의 풀](work.md#webgpu의-레이어-텍스처)은 빈 저장 공간을 재사용한다. 여기서는 **흐려진 픽셀**을 유지해 적중한 프레임에서 필터 실행과 대상 전환을 생략한다.

| 결정 | 첫 구현 |
| --- | --- |
| 대상 | `BlurStyle::Normal`, 단색 채우기, 기본 `srcOver`, 축에 맞는 양의 균일 배율과 이동, `shadow::caster`가 인식한 작은 원·둥근 사각형. 일반 경로, 선, 색 필터, `inner/outer/solid`, 텍스트 및 배경·레이어 blur는 기존 경로를 쓴다. |
| 식별 | `masked`에서 대상임을 명시하고 `Planner::blurred`를 거쳐 그리기 목록에 표시한다. 기존 `Layer / Draw / EndLayer`와 경계·메모리 계산을 보존해 캐시를 쓰지 않아도 같은 장면이 그려지게 한다. 임의의 세 명령을 보고 종류를 추정하지 않는다. |
| 키 | 기기 픽셀로 정규화한 폭·높이·반경·실제 sigma, ARGB, 실제 래스터 위치의 x·y 소수부와 결과에 영향을 주는 샘플링 정렬을 구분한다. 크기와 좌표는 실제 그리기 정밀도에서 비교한다. 절대 정수 이동은 결과가 동일한 경우만 제외한다. 위치를 임의로 반올림하지 않는다. |
| 경계 | 전체 도형에 필터 도달 거리와 가장자리 여유를 더한 원본을 만든다. 이전 화면에서 잘린 결과를 보관하면 아래로 움직일 때 그림자 끝이 사라진다. 첫 구현은 잘리지 않은 입력만 허용하고 최종 scissor와 경로 클립을 원래 합성 위치에서 한 번 적용한다. |
| 한도 제안 | 표면마다 최대 32항목, 합계 4 MiB, 패딩 포함 한 변 256픽셀 이하로 시작한다. 실제 할당 크기와 필요한 스텐실까지 센다. 가장 오래 안 쓴 항목부터 회수하고 제출 대기 중인 명령이 참조하는 자리는 덮어쓰지 않는다. 초과하면 기존 경로로 그린다. |

**실행기에서 주의할 점**

- [`GpuFrame::scene`](Urivf/engine/femtovg-web/rust/passes.rs#L1290)의 이미지 준비 시점에 대상을 결정한다. `stage`와 `discard`는 GPU 캐시를 바꾸지 않는다. 처음 한 번은 기존대로 그리고, 같은 키가 다시 필요해지면 장면 시작 전에 캐시를 채워 그 장면부터 쓴다. 매번 바뀌는 크기나 소수부 때문에 생성만 계속되는 키는 승격하지 않는다.
- 프레임을 넘어 보관할 이미지는 **`LayerTextures::record` 바깥에서** 확보한다. 엔진이 이름을 붙여 소유한 RGBA 텍스처를 femtovg에 등록하고 `with_render_target`으로 기존 가우시안 레이어를 그리는 방식을 우선한다. 이 함수는 렌더 대상만 되돌리므로 호출 전후에 canvas 상태를 따로 저장하고 복원한다. 대상 전체 투명 지우기, 변환·scissor·합성 상태 복원, `PREMULTIPLIED`와 상하 방향을 확인한다. 캐시를 채울 때도 기존 장면의 flush를 사용한다. 새 `flush_to_output`은 w2.1의 마스크 수명에 영향을 준다.
- 적중하면 원래 순서에서 이미지 한 번으로 합성한다. [`Replay::paint`](Urivf/engine/femtovg-web/rust/passes.rs#L358)의 일반 이미지 순번을 소비하지 않도록 캐시 참조를 별도로 매핑한다. 같은 프레임에 이미지, 글자, 캐시 적중과 실패가 섞인 경우를 확인한다.
- 성공한 제출 뒤에만 새 항목을 확정한다. 준비 실패나 프레임 오류로 덜 그린 항목은 다음 프레임에 쓰지 않는다. `execute`의 마지막 제출 뒤 회수하고 [`Images::forget`](Urivf/engine/femtovg-web/rust/passes.rs#L595)과 실제 텍스처 파기를 짝짓는다. [`renew`](Urivf/engine/femtovg-web/rust/passes.rs#L954)로 canvas가 바뀔 때 이전 `ImageId`를 버린다. 표면 크기·배율 변경, 손실·복구, 종료 때 정리한다.

**판정**은 같은 그림자가 있는 반복 장면, 정수·소수 이동, 부분 노출, 토글·드래그 중 크기 변경, 색·sigma 변경에서 한다. 적중한 키는 같은 백엔드에서 캐시를 비운 결과와 픽셀이 같아야 한다. 5개 모두 적중하는 고정 장면에서 19개 패스가 빠지는지와 홈과 Variable Blur 화면의 적중률·보관 바이트·시간을 함께 본다. 홈 스크롤에서 적중률이 낮아도 움직임을 양자화하지 않는다.

<a id="w23"></a>

### w2.3. 남은 비용에 따라 고를 작업

우선순위는 w2.1과 w2.2의 실제 결과로 정한다. 관찰과 일치하는 항목만 진행하고, 나머지는 생략한 이유를 적는다.

| 관찰 | 다음 조치와 중단 기준 |
| --- | --- |
| 큰 R8 신규 생성은 사라졌는데 홈 WebGPU의 완료 통지가 여전히 늦다. | 한 장면, 두 장면, 세 장면에서 같은 카드의 고정·정수 이동·소수 이동을 비교한다. 새 할당과 업로드를 구분한다. 업로드가 지배적일 때만 `Clip → 단일 불투명 단색 사각형 → Unclip`을 경로 채우기로 줄일 후보를 센다. 실제 빈도가 낮으면 여기서 끝낸다. |
| 단일 사각형 후보가 많다. | [`pop_clip`](Urivf/engine/femtovg-web/rust/draws.rs#L905)에서 닫히는 구간 전체가 한 번의 `srcOver` 채우기이고, 정수 경계 사각형이 변환된 경로와 AA 여유까지 완전히 덮는 경우부터 본다. 기존 scissor와 클립의 fill rule을 보존한다. 중첩, 부분 교차, 차집합, 구멍과 자기 교차, 이미지, 글자와 레이어는 제외한다. 경로 채우기와 CPU 마스크의 가장자리 오차가 커지면 채택하지 않는다. |
| Variable Blur의 `present`가 여전히 비싸다. | 대표 제출에서 `Urivf effect uniforms`에 쓰기가 23번이었다. 두 바의 배경을 흐리는 홈은 10번이다. [`uniform`](Urivf/engine/femtovg-web/rust/passes.rs#L1076)은 호출마다 버퍼를 만들고 [`effect`](Urivf/engine/femtovg-web/rust/passes.rs#L1594)는 바인드 그룹을 만든다. 생성 횟수와 CPU 시간을 분리해서 본다. [과거 구현](history/26/12/20/work6-summary.md#재고-넣지-않은-것)에서는 이 비용이 0.08 ms 이하였다. 이번에도 0.2 ms/장 미만이면 생략한다. |
| 버퍼 재사용이 유효하다. | 표면별로 정렬된 크기가 같은 버퍼를 재사용한다. `held`에 모은 명령은 아직 제출 전이므로 한 번의 제출에서 서로 다른 값에 같은 슬롯을 쓰지 않는다. 제출 후에만 반납하고 유휴·총량 상한을 둔다. std140과 WGSL의 서로 다른 패킹, time·sigma·색·입력 텍스처 변경을 교차 검증한다. |
| Variable Blur나 Testbed 3의 병목이 `stage/present` 바깥에 남는다. | [`profileCost`](Urivf/tests/femtovg-apps.browser.mjs#L725)의 분류를 확장해 입력 전달, [배치](Urivf/src/framework/widgets/root.ts#L752), [페인트](Urivf/src/framework/widgets/root.ts#L839), 브라우저 구간을 분리한다. 별도 WebGPU CPU 프로필 한 번에서 Variable Blur 72장에 대해 `buildPending`은 2.79 ms/장, `flushLayout`은 0.97 ms/장이었다. 포함 관계가 있는 시간을 합산하지 않는다. 공통 프레임워크 변경은 같은 입력으로 원인이 좁혀질 때 별도 범위로 남긴다. |

<a id="w24"></a>

### w2.4. 결과를 판단하는 방법

**아래 수치는 제안 목표다.** 구현 전후를 같은 날 같은 장비에서 비교한다. 첫 코드를 수정하기 전 기존 Release의 `frames` 기준값을 한 번 남기고, 수정 후에는 바뀐 SDK를 반영해 다시 빌드한다. [w5](work.md#w5-결과)의 값은 참고선으로만 쓴다. w2.1 직후와 w2.2 직후에 각각 홈을 재면 어느 변경이 효과가 있었는지 구분할 수 있다.

| 대상 | 채택 기준과 기록할 값 |
| --- | --- |
| 홈 WebGPU | 165 Hz에서 `drawn / rAF` 90% 이상을 1차 목표, 95%를 다음 목표로 한다. 660회라면 각각 594장, 627장이다. 제출 수, rAF 수와 간격, `late`, 완료 통지 p50·p95, 동시에 기다리는 수를 같이 적는다. 비율만 오르고 실제 장수가 줄면 개선으로 판정하지 않는다. |
| 홈 WebGL2 | 누적 목표는 메인 스레드 0.4 ms/장 이상 단축이다. w5 기준으로는 4.29 → 3.89 ms다. 그린 장수와 늦은 콜백 비율이 악화되지 않아야 한다. |
| Variable Blur·Testbed 3 | 세 프로필에서 받은 휠 수, 이동 구간, `drawn`, CPU/장을 비교하고 femtovg는 `stage`와 `present`도 적는다. 특히 Variable Blur는 입력부터 제출까지의 지연과 `present`를 우선한다. 유휴 상태에서 더 자주 그리도록 바꾸지 않는다. |
| 공통 | 같은 입력에서 CPU/장 또는 그린 장수가 5% 넘게 나빠지거나 p95 지연이 악화되면 해당 변경만 빼고 다시 비교한다. 편차 안이면 미확정으로 남긴다. 목표에 미달해도 재현되는 이득과 미달 폭을 구분해 적는다. |

**측정과 테스트**

1. [`femtovg-apps.browser.mjs frames`](Urivf/tests/femtovg-apps.browser.mjs#L775)의 4초 예열, 4초 측정, 200 µs CDP 샘플, 프로필 순서를 바꾼 3회 중앙값은 유지한다. `drawn`은 rAF 사이에 GL draw 또는 WebGPU submit이 한 번 이상 있던 구간 수다. 휠을 보내기 전 `home`의 프레임이 계속 나오는지와 `blur`에서 목록이 실제로 움직이는지도 본다. 실제 휠 수와 매 실행의 `drawn / raf`를 먼저 구하고 그 비율의 중앙값을 낸다.
2. 무거운 진단은 시간 측정과 나눈다. [`layerTextures`](Urivf/tests/femtovg-surfaces.page.mjs#L418) 방식으로 브라우저 테스트에서 생성·업로드·패스 수를 세고 `finally`에서 원래 함수를 복구한다. [`framePasses`](Urivf/sdk/src/backends/browser/render-telemetry.ts#L69)는 planner의 패스 수다. femtovg 내부 필터의 실제 패스 수는 `beginRenderPass`로 센다. `queue.submit`마다 새 완료 대기를 걸지 않는다.
3. 현재 `frames`의 앱 통계 조회와 `stageP95/presentP95` 출력은 Testbed에만 있다. Cupertino에도 필요하면 [기존 앱 준비 콜백](sample/urivf-cupertino-app-2/src/index.tsx#L29)과 [Testbed의 테스트 훅](sample/urivf-testbed-app-3/src/index.tsx#L40)을 이용한다. [SDK의 `fence`](Urivf/sdk/src/backends/browser/renderer.ts#L138)는 완료 통지를 SDK가 처리한 시점까지 포함한다. WebGPU Promise 도착과 나눠 기록하고 제공되지 않는 값은 공란으로 둔다.
4. Rust 단위 테스트는 해당 모듈 `#[cfg(test)]`에 둔다. [`passes.rs`와 `web.rs`](Urivf/engine/femtovg-web/rust/lib.rs#L25)는 wasm32 전용이므로 실제 두 프로필에서 [표면](Urivf/tests/femtovg-surfaces.browser.mjs#L261)과 [Ganesh 비교](Urivf/tests/femtovg-ganesh.browser.mjs#L40) 한도를 그대로 통과해야 한다. 그림자 캐시의 적중·실패와 잔상, 캡처, 크기 변경, 손실 복구와 종료를 검사한다. [분할 표면의 stage 실패](Urivf/sdk/src/backends/browser/femtovg/display.ts#L748) 때 기존 화면을 보존하고 자원 반납 누락·중복이 0건인지 확인한다.
5. [Cupertino 비교](Urivf/tests/femtovg-apps.browser.mjs#L252)에 두 바가 동시에 흐려진 홈을 추가한다. DPR 1·1.25·2에서 카드 모서리, 그림자 끝, 바의 안쪽 경계와 변화하는 배경을 따로 본다. 움직이는 표시기는 같은 시점으로 맞추거나 고정 사례로 분리한다. Variable Blur의 다섯 품질, Backdrop opacity, 효과 미리보기와 확대경도 기존 한도를 유지한다.

저장소 루트 PowerShell에서 관련 단계만 실행한다. [저장소 지침](.github/copilot-instructions.md)에 따라 테스트마다 20분 제한을 적용하고 반복은 통상 30회 이내로 한다. 빌드·검증 중간 파일은 실행 종료 시 정리하고 별도 SDK 복사본, 브라우저 프로필, 로그와 스크린샷을 쌓지 않는다.

```powershell
# w2.1과 w2.2에서 해당 Rust 모듈과 WebGPU·WebGL2 경로 확인
cargo test --locked --manifest-path Urivf/engine/femtovg-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
npm run build:sdk
node Urivf/tests/femtovg-surfaces.browser.mjs
node Urivf/tests/femtovg-ganesh.browser.mjs
npm run build "--" --app sample/urivf-cupertino-app-2 --target web --mode release
node Urivf/tests/femtovg-apps.browser.mjs frames home

# 최종 비교 전에 나머지 앱도 같은 SDK로 갱신
npm run build "--" --app sample/urivf-testbed-app-3 --target web --mode release
npm run build "--" --app sample/urivf-backdrop-opacity-app --target web --mode release
npm run build "--" --app sample/urivf-shallow-water-app --target web --mode release
node Urivf/tests/femtovg-apps.browser.mjs frames
node Urivf/tests/femtovg-apps.browser.mjs cupertino
node Urivf/tests/femtovg-apps.browser.mjs panels
node Urivf/tests/femtovg-apps.browser.mjs effects
node Urivf/tests/femtovg-apps.browser.mjs magnifier
node Urivf/tests/femtovg-apps.browser.mjs testbed
node Urivf/tests/femtovg-apps.browser.mjs paths
npm test
```

## 4. 진행 상태

| 단계 | 상태 | 결과 |
| --- | --- | --- |
| w2.1 | **채택** | 홈 장면 3 → 2, 큰 R8 신규 3 → 0장(업로드 3회는 그대로), 홈 WebGPU 완료 통지 p95 17.7~19.1 → 9.7~9.8 ms. [w2.1 결과](#w21-결과) |
| w2.2 | **채택**, 계획과 한 곳 다름 | 잰 구간 적중률 100%(그림자 5개), 보관 172,485 B, 패스 32~33 → 8, 캐시 유무의 픽셀 차이 0. 잘린 레이어도 보관한다. [w2.2 결과](#w22-결과) |
| w2.3 | **추가 구현 없음** | 마스크 업로드 후보 0건, 효과 버퍼 생성 약 0.11 ms/장으로 기준 미만. [w2.3 판단](#w23-판단) |
| w2.4 | **완료** | 90% 달성, 95% 미달, WebGL2 0.4 ms 달성, Testbed 미확정. [w2.4 결과](#w24-결과) |

<a id="결과"></a>

## 5. 결과

2026-12-27, Windows 11, Radeon 780M, Chromium 156, 1280×800, DPR 2, 165 Hz, direct에서 쟀다. 모두 작업 트리 상태이고 커밋하지 않았다.

**수정 전후는 한 실행 안에서 번갈아 쟀다.** 이날 코드가 같은 Ganesh의 홈 값이 실행 사이에 2.42 → 3.20 → 3.44 ms로 움직였다. 그래서 `femtovg-apps.browser.mjs`의 `frames`와 `gpu`에 `--against <폴더>`를 넣어, 수정 전 엔진으로 빌드한 샘플과 수정 후 샘플을 같은 실행에서 프로필별로 번갈아 열게 했다. 아래 "전"은 작업 트리의 변경을 뺀 엔진으로 같은 날 빌드한 샘플이다. `frames`는 계획대로 4초 예열, 4초 측정, 3회 중앙값이다. 서로 다른 실행의 값은 직접 비교하지 않는다.

<a id="w21-결과"></a>

### w2.1. 떨어진 두 바가 같은 배경을 읽는다

[`plan.rs`](Urivf/engine/femtovg-web/rust/plan.rs)의 `Target`이 직전 `resume` 뒤에 그린 범위를 사각형 하나(`touched`)로 모은다. `capture_backdrop`은 새 읽기가 그 범위와 겹치지 않으면 앞선 배경을 다시 읽는다. 허용 조건은 계획보다 넓히지 않았다. 루트 대상, `BackdropMode::Mix`, 축에 맞는 양의 배율, 차집합 클립 없음일 때만이다. 일반 그리기·그림자·글자는 열린 클립 범위에 1픽셀을 더해 기록하고, 레이어·blur·필터 그룹·`Mix` 아닌 배경·재샘플링은 대상 전체를 건드린 것으로 본다. 단위 테스트 4개를 추가했다. 각 바가 자기 클립 안에서 그리는 경우는 공유하고, 읽기가 그린 범위와 만나는 경우, 그룹이나 클립이 범위를 좁히지 못하는 경우, 루트·`Mix`·바로 선 변환이 아닌 경우는 다시 자른다.

WebGPU 호출을 센 `gpu` 스위트 결과다(2회, 전 → 후). 후의 값은 w2.2까지 들어간 빌드다. 장면 수와 R8은 w2.1, 패스 수는 두 변경이 함께 만든 값이다.

| 구간 | 장면 | 명령 버퍼 | `beginRenderPass` | 큰 R8 신규 / 업로드 | drawn / rAF | 완료 통지 p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 홈 스크롤, 전 | 2 또는 3 | 5 또는 9 | 29 또는 33 | 0 또는 3 / 3 | 262/369, 255/348 | 7.9 / 19.1, 8.5 / 17.7 |
| 홈 스크롤, 후 | 2 | 8 | 8 | 0 / 3 | 343/365, 351/369 | 6.8 / 9.7, 6.7 / 9.8 |
| 홈, 휠 한 번 뒤 입력 없음, 전 | 3 | 9 | 33 | 3 / 3 | 61/101 | 13.1 / 16.3~17.1 |
| 홈, 휠 한 번 뒤 입력 없음, 후 | 2 | 8 | 8 | 0 / 3 | 95/100, 99/102 | 6.7 / 9.5, 6.7 / 8.3 |
| Variable Blur, 전 → 후 | 3 → 2 | 16 → 15 | 40 → 15 | 0 / 0 | 72/367 → 72/367 | 11.6~11.8 / 13.8 → 10.2~10.6 / 12.3~12.9 |
| Testbed 3, 전 → 후 | 1 → 1 | 같음 | 1 → 1 | 0 / 0 | 같음 | 5.0~5.3 / 8.8~8.9 → 5.0~5.1 / 8.6~8.8 |

- 홈 스크롤의 "전"은 세 장면짜리 프레임이 112~118건, 두 장면짜리가 137~151건이었다. "후"는 모든 프레임이 두 장면이다. 상단 바가 배경을 읽지 않는 맨 위에서는 명령 버퍼 5, 패스 5다.
- 동시에 기다리는 완료 통지의 최대는 전후 모두 2다. 대기열 한도와 타이머는 바꾸지 않았다.
- 남은 R8 업로드 3회는 카드 세 장의 마스크다(`--targets` 기준 1282×368, 1282×285, 1282×261, 합계 약 1.17 MB). 프레임마다 장면이 둘이라 마스크 키가 두 flush 뒤에 사라지고, 이미지는 남아 다시 채워 올린다. 계획의 표에서 "2" 행에 해당한다.
- 화면은 표면 테스트의 고정 장면 `bars`에서 확인했다. 배경을 공유하는 프레임(계획 패스 10)과 다시 자르는 프레임(12)의 픽셀이 두 API 모두 같다.

w2.1만 넣고 잰 홈 `frames`(이날 첫 실행, 순차): WebGPU 4.68 ms·492/643(76.5%) → 4.21 ms·625/664(93.8%), WebGL2 4.25 ms·648/665 → 4.07 ms·650/665(97.7%), Ganesh 2.42 → 2.44 ms.

<a id="w22-결과"></a>

### w2.2. 작은 단색 그림자는 한 번만 흐린다

[`draws.rs`](Urivf/engine/femtovg-web/rust/draws.rs)의 `blurred`가 대상 레이어에 `Stamp`(키)를 붙이고, [`stamps.rs`](Urivf/engine/femtovg-web/rust/stamps.rs)의 `Stamps`가 표면별 보관과 회수를 맡고, [`passes.rs`](Urivf/engine/femtovg-web/rust/passes.rs)의 `GpuFrame::stamps`와 `Replay::fill`·`Replay::stamp`가 그림을 만들고 쓴다.

| 결정 | 구현한 것 |
| --- | --- |
| 대상 | 계획과 같다. 회전·기울임·비균일 배율, 그룹 안, 기본이 아닌 합성, 불투명도 1 미만, 단색이 아닌 채우기는 기존 경로다. |
| 식별 | 세 명령을 만드는 `DrawList::blurred`가 `Layer`에 키를 직접 붙인다. 실행기는 키가 있는 레이어만 본다. `Layer / Draw / EndLayer`와 경계 계산은 그대로라 캐시를 꺼도 같은 장면이다. |
| 키 | 도형 왼쪽 위가 속한 정수 픽셀을 기준으로 한 사각형 네 변과 반경(f32 비트), sigma(f32 비트), ARGB, 같은 기준의 레이어 경계, 안티앨리어싱 여부다. 위치는 반올림하지 않는다. 소수부가 다르면 다른 키다. |
| 그리기 | 대상 도형은 캐시 유무와 관계없이 "정수 픽셀 이동 + 그 픽셀 기준 좌표"로 그린다. 같은 키면 femtovg가 받는 숫자가 같아진다. 그림은 레이어 경계와 같은 크기의 텍스처에 같은 가우시안 레이어로 만들고, 적중하면 `NEAREST`로 원래 자리에 원래 scissor와 클립 아래에서 한 번 그린다. |
| 승격 | 처음 본 키는 기존대로 흐린다. 앞선 8프레임 안에 본 키가 다시 오면 장면 시작 전에 그림을 만들어 그 프레임부터 쓴다. |
| 한도 | 표면마다 32장, 4 MiB(픽셀당 색 4 B + 스텐실 1 B로 계산), 레이어 한 변 256픽셀 이하. 이번 프레임에 안 쓴 것 중 가장 오래된 것부터 회수하고, 자리가 없으면 기존 경로로 그린다. 120프레임 동안 안 쓴 그림은 지운다. |
| 수명 | 제출까지 성공한 프레임 뒤에만 새 그림을 확정한다. 회수는 `execute`의 제출 뒤에 한다. `renew`, 표면 크기 변경, `GpuPasses`의 `Drop`에서 모두 버린다. `stage`와 `discard`는 캐시를 건드리지 않는다. |

**계획과 다른 점: 잘린 레이어도 보관한다.** 계획은 "첫 구현은 잘리지 않은 입력만 허용"이었다. 그렇게 만든 첫 빌드에서 홈의 그림자 5개 중 2개가 매 프레임 다시 흐려졌다(패스 32 → 18에서 멈춤). 스위치 손잡이의 그림자 두 개는 항상 트랙 클립의 경계 상자에 잘리기 때문이다. 그래서 잘리지 않은 원본을 따로 만드는 대신, **레이어 경계를 키에 넣어 "그렇게 잘린 그림"으로 보관**한다. 같은 모양이 같은 자리에서 잘린 레이어에만 다시 쓴다. 계획이 걱정한 "잘린 결과를 보관하면 움직일 때 그림자 끝이 사라지는" 경우는 잘린 위치가 바뀌면 키가 달라져 생기지 않는다. 대신 화면 가장자리나 클립 밑으로 미끄러지는 동안은 매번 다른 키라 기존 경로로 그린다(이전보다 나빠지지 않는다).

**판정**

- 픽셀: 표면 테스트 `shadows`가 23단계(반복, 정수·소수 이동, 가장자리 밖, 클립에 잘림, 크기·색·sigma 변경, 레이어 안, 40개, 큰 것 16개, 캔버스 크기 변경)를 그릴 때마다 캐시 없는 새 표면의 결과와 비교한다. WebGPU와 WebGL2 모두 다른 픽셀 0개다.
- 한도: 40개를 그리면 32장만 보관하고 8개는 기존 경로다. 큰 그림 16개에서는 `(18×34×34 + 14×238×238)×5 = 4,069,120 B`로 4 MiB 아래에서 멈춘다. WebGPU에서 만든 텍스처 75장이 각각 정확히 한 번 파기됐고 남은 것은 0장이다. 버린 프레임(`stage` 뒤 `discard`)은 아무것도 만들지 않는다.
- 실제 화면: 홈 스크롤, 홈 입력 없음, Variable Blur의 측정 구간에서 모든 프레임이 그림자 5개를 그림에서 그렸다(새로 만든 것 0, 파기 0). 보관량은 172,485 B다. Testbed 3은 대상이 없어 0장이다. 패스는 위 표대로 홈 32~33 → 8, Variable Blur 40 → 15다. 계획이 센 19개보다 많이 빠진 것은 세 장면째와 그 장면의 그림자 패스가 w2.1로 함께 없어졌기 때문이다.
- 시간: w2.2만 끈 빌드(보관 한도 0)와 최종 빌드를 번갈아 잰 홈 `frames`에서 WebGPU 5.24 ms·579/663(87.2%) → 4.67 ms·610/663(92.0%), WebGL2 5.48 ms·519/666(77.9%) → 4.87 ms·641/663(96.5%), Ganesh 3.44 → 3.42 ms다.

<a id="w23-판단"></a>

### w2.3. 추가 작업 판단

| 후보 | 판단 | 근거 |
| --- | --- | --- |
| 마스크 업로드를 줄이는 `Clip → 단일 불투명 사각형 → Unclip` 치환 | **하지 않음** | 홈에서 프레임마다 올라가는 단일 채널 텍스처는 카드 마스크 세 장뿐이고, 세 클립 모두 행 여러 개를 감싼다. 치환 후보는 0건이다. WebGL2 홈에서 `texSubImage2D` 자체 시간은 그린 프레임당 0.150 ms다. |
| 효과용 uniform 버퍼 재사용 | **하지 않음** | Variable Blur WebGPU에서 `createBuffer` 0.034 + `writeBuffer` 0.025 + `createBindGroup` 0.047 ≈ 0.11 ms/장으로 기준 0.2 ms 미만이다. |
| `stage/present` 바깥 비용 분리 | **도구만 추가** | `frames --top <개수>`가 함수별 자체 시간을 그린 프레임당 ms로 낸다. Variable Blur WebGPU 8.04 ms/장 가운데 `(program)` 약 3.07 ms, 프레임워크 JS 약 4.06 ms이고 엔진의 `stage + present`는 1.43 ms다. 남은 비용은 엔진 밖이라 이번 범위에서 손대지 않았다. |

홈 WebGPU에서 남은 상위 항목은 wasm-bindgen 경계(`__wbg_prototypesetcall` 0.169 ms, `__wbg_set` 0.111 ms), `createBindGroup` 0.086 ms, `submit` 0.053 ms다.

<a id="w24-결과"></a>

### w2.4. 세 장면의 전후

`frames --against`로 같은 실행에서 번갈아 잰 3회 중앙값이다. 각 칸은 **전 → 후**이고, 보낸 휠과 받은 휠은 모든 실행에서 같았다(130~132).

| 장면 | 프로필 | 메인 스레드 ms/장 | drawn / rAF | late % | `present` ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Cupertino 2 홈 | Ganesh | 3.20 → 3.17 | 663/664 → 662/665 | 0 → 0 | |
| | femtovg WebGPU | **5.44 → 4.58** | **471/663 (71.0%) → 622/664 (93.7%)** | 0 → 0 | |
| | femtovg WebGL2 | **5.83 → 4.35** | **478/665 (72.0%) → 647/664 (97.6%)** | 0.2 → 0 | 2.61 → 1.94 |
| Variable Blur | Ganesh | 9.38 → 9.38 | 132/662 → 132/662 | 0.2 → 0.2 | |
| | femtovg WebGPU | 9.25 → 9.10 | 131/663 → 131/662 | 0.2 → 0 | 1.83 → 1.52 |
| | femtovg WebGL2 | 10.51 → 9.27 | 132/662 → 132/662 | 0.5 → 0.2 | 2.64 → 1.97 |

Testbed 3은 세 번 실행했다(실행마다 3회 중앙값, 전 → 후, 그린 장수는 양쪽 모두 275~283/약 660).

| 프로필 | 실행 1 | 실행 2 | 실행 3 |
| --- | ---: | ---: | ---: |
| Ganesh (전후 같은 코드) | 7.09 → 7.16 | 6.32 → 6.14 | 6.50 → 6.04 |
| femtovg WebGPU | 7.49 → 7.96 | 6.54 → 6.74 | 6.65 → 6.78 |
| femtovg WebGL2 | 8.43 → 8.50 | 6.88 → 7.04 | 7.02 → 7.24 |

| 목표 | 판정 | 값 |
| --- | --- | --- |
| 홈 WebGPU `drawn / rAF` 90% | **달성** | 번갈아 잰 두 실행의 중앙값 93.7%, 92.0%, 후만 잰 실행 94.4%. 개별 실행 90.7~94.7%. 장수도 471 → 622로 늘었다. |
| 홈 WebGPU 95% | **미달** | `frames`에서 92.0~94.4%다. 1~3%p 모자란다. 짧은 `gpu` 관찰(343/365, 351/369)에서만 94~95%였다. |
| 홈 WebGL2 0.4 ms/장 단축 | **달성** | 같은 실행에서 5.83 → 4.35 ms(−1.48), w2.2만으로 5.48 → 4.87 ms(−0.61). 그린 장수 478 → 647, late 0.2 → 0%. |
| 5% 넘는 악화 없음 | **미확정 1건** | Testbed 3 WebGPU가 +6.3%, +3.1%, +2.0%, WebGL2가 +0.8%, +2.3%, +3.1%다. 같은 세 실행에서 코드가 같은 Ganesh가 +1.0%, −2.8%, −7.1% 움직였다. Testbed는 전후 모두 장면 1개·패스 1개·그림 0장이라 실행되는 GPU 작업이 같고, femtovg wasm 자체 시간도 1.52 → 1.49, 1.21 → 1.22, 1.27 → 1.26 ms로 같다. 세 번 모두 같은 방향이라 악화가 없다고 단정하지 않고 미확정으로 둔다. |

- Variable Blur는 휠 한 번에 한 장을 그리는 입력이라 그린 장수는 전후 같다. 줄어든 것은 `present`와 완료 통지 시간이다.
- 홈 WebGPU의 `present` 분류값은 수정 후 빌드에서 0~0.46 ms로 나왔다. 수정 전 2.44 ms와 같은 기준으로 분류된 값인지 확인하지 못해 표에서 뺐다. 판정에는 전체 ms/장과 장수만 썼다.
- 이날 첫 실행의 수정 전 값은 홈 WebGL2 4.25 ms·648/665, WebGPU 4.68 ms·492/643이었다. 나중 실행에서 수정 전 WebGL2가 478장으로 떨어진 것은 장비 상태 차이로 본다. 그래서 절대값이 아니라 같은 실행 안의 차이를 판정에 썼다.

**화면과 수명**

- `cupertino` 스위트에 두 바가 흐려진 홈(`bars`)을 추가했다. 휠 181 뒤의 화면을 상단 바, 하단 바, 스위치·슬라이더 주변, 카드, 아래쪽 카드로 나눠 본다. Ganesh와 다른 픽셀(차이 32 초과)은 DPR 1에서 0.44 / 0 / 0.35 / 0.46 / 0%, DPR 1.25에서 0.32 / 0 / 0.28 / 0.50 / 0%, DPR 2에서 0.18 / 0 / 0.17 / 0.21 / 0%로 모두 한도 1% 아래다. WebGPU와 WebGL2 사이는 세 DPR의 모든 구역에서 0%다. 이 홈은 최대 10 CSS px만 스크롤된다.
- 통과한 검사: `cargo test` 149개, `femtovg-surfaces.browser.mjs`(기존 손실·복구·크기 변경·종료 검사 포함), `femtovg-ganesh.browser.mjs`, `femtovg-apps.browser.mjs`의 `cupertino`·`panels`·`effects`·`magnifier`·`testbed`·`paths`, `npm test`.
- `ABI_VERSION`은 8 그대로다. `take_texture_stats`가 값 5개(보관 수, 바이트, 그림에서 그린 수, 만든 수, 새로 흐린 수)를 더 돌려주고 [loader](Urivf/engine/femtovg-web/src/loader.ts)가 `shapePictures` 등으로 읽는다.

**확인하지 못한 것**

- WebView2(Tauri Windows), Android WebView, 다른 GPU와 브라우저에서는 재지 않았다. 위 값은 모두 Windows Chromium 한 대의 결과다.
- 장치 손실 뒤 그림이 다시 만들어지는지를 직접 세는 검사는 없다. 기존 손실·복구 검사는 통과하고, 그림은 `renew`와 `Drop`에서 버린다. 제출이 실패한 프레임의 새 그림을 버리는 동작은 `stamps.rs`의 단위 테스트로만 확인했다.
- 토글·드래그 중처럼 크기가 매 프레임 바뀌는 그림자는 키가 매번 달라 기존 경로로 그린다. 이 구간의 시간은 따로 재지 않았다.
- 95% 목표와 Testbed 3 미확정 건은 위 [w2.3](#w23-판단)의 남은 비용(브라우저와 프레임워크 쪽)과 함께 다음 범위로 남긴다. Testbed는 8회 이상 반복해야 5% 기준으로 판정할 수 있다.
