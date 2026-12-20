# work7. 배경 효과 프레임의 GPU 비용 줄이기와 vello_gpu·wgpu 층 검토

2026-12-20 KST · UrivfLab · **검토와 측정 완료, 구현 전. vello_gpu를 패치할지는 w7.4에서 결정**

## 결론

**[work6](work6.md) 뒤에 남은 격차의 대부분은 `vello_gpu`나 wgpu 안이 아니라, 배경 효과가 있는 프레임을 우리 planner가 나누는 방식에 있다.** Cupertino 2 홈 화면의 하단 탭 막대 blur 하나가 렌더 패스를 1개에서 23개로, GPU 사용률을 51%에서 74%로 올린다. 그래서 렌더러를 `vello_gpu` + wgpu 한 구조로 바꾸거나 `vello_gpu`를 고치는 일은 첫 순서가 아니다.

| 검토한 방향 | 판정 | 근거 |
| --- | --- | --- |
| WebGL2도 wgpu로 그려 렌더러를 하나로 합친다 | **하지 않는다** | `vello_gpu`의 문서가 WebGL2에서 wgpu를 쓰면 바이너리가 약 3 MB 늘고 전용 WebGL 렌더러가 더 빠르다고 적는다. 지금 모듈은 0.98 MB이고, 지금도 WebGL2가 더 빠른 프로필이다. 여기서 직접 재지는 않았다. |
| `vello_gpu`의 wgpu 백엔드를 패치한다 | **뒤로 미룬다**(w7.4) | 패치로 줄일 수 있는 것으로 확인한 메인 스레드 시간은 홈에서 0.2 ms 안팎이다. planner 쪽은 1.4 ms와 GPU 23%p다. |
| wgpu 31로 올린다 | **하지 않는다** | `vello_gpu` 0.5.0(2026-12-07, 최신)이 wgpu 30에 묶여 있다. crates.io에 wgpu 31용 제3자 포크가 있지만 쓰지 않는다. |
| planner가 배경 효과에서 프레임을 나누는 방식을 고친다 | **먼저 한다**(w7.2) | 아래 표. 두 프로필이 함께 받는다. |
| `vello_gpu`의 depth buffer를 WebGPU에서 켠다 | **한다**(w7.3) | Testbed 3에서 GPU 사용률 27.5% → 22.5%. API만 쓰면 된다. |

홈 스크롤(1280×800, DPR 2, rAF 6.06 ms)에서 잰 값이다. "효과 없음"은 배경 효과를 건너뛰게 한 실험 빌드이고 화면은 틀리다. 줄일 수 있는 한도를 보려고 쟀다.

| 프로필 | 메인 스레드 ms/프레임 | 그린 프레임 / rAF | GPU 사용률 | 렌더 패스/프레임 |
| --- | ---: | --- | ---: | ---: |
| Ganesh WebGL2 | 2.4 | 670 / 670 | 30% | 해당 없음 |
| Vello WebGPU, 지금 | 4.4 | 623~629 / 663~668 | 74% | 23.1 |
| Vello WebGPU, 효과 없음 | 3.0 | 661~665 / 667~669 | 51% | 1 |
| Vello WebGL2, 지금 | 3.1 | 653~654 / 669 | 71% | framebuffer 바인딩 30.2 |
| Vello WebGL2, 효과 없음 | 2.6 | 667 / 667, 670 / 670 | 34% | framebuffer 바인딩 4 |

- Ganesh의 30%는 같은 blur를 그린 값이다. Vello WebGL2는 blur 없이 34%이므로, 효과 경로를 빼면 GPU 비용은 Ganesh와 비슷하다.
- work6에서 경계선이던 WebGPU의 그린 프레임 95%는 효과가 없으면 99%를 넘는다. 건너뛴 프레임은 이 경로의 GPU 시간에서 나온다.

**첫 인수 목표**는 같은 화면에서 프레임당 렌더 패스 8개 이하, GPU 사용률 Vello WebGPU 60% 이하·Vello WebGL2 45% 이하, 두 프로필 모두 rAF의 98% 이상에서 프레임을 그리는 것이다.

## 측정

Windows 11, AMD Radeon 780M, Chromium 156 headless, 1280×800, DPR 2, direct. 대상은 work6을 커밋한 HEAD(`f588881`)의 빌드다.

- 메인 스레드 시간과 그린 프레임은 work6과 같은 방법이다. 4초 예열 뒤 4초를 쟀다. 값은 스위트의 3회 중앙값이 아니라 임시 스크립트로 2회씩 잰 값이다.
- **GPU 사용률**은 Windows 성능 카운터 `\GPU Engine(*engtype_3D)\Utilization Percentage`를 스크롤 중 1초 간격으로 6번 읽어 모든 프로세스를 더한 값이다. 브라우저의 합성 비용이 들어 있고, 표에는 6번의 가운데 값을 적었다. 측정 중 CPU 클럭 수준(`% Processor Performance`)은 세 프로필 모두 약 102%로 같았다.
- **호출 수**는 페이지에서 `GPUCommandEncoder`, `GPUDevice`, `GPUQueue`, `WebGL2RenderingContext`의 메서드를 감싸 세고 그린 프레임 수로 나눴다.
- 실험 빌드 세 개는 소스를 임시로 고쳐 저장소 밖에서 빌드하고 work6의 방법대로 `runtime/vello/` 자리에 대신 제공했다. 소스는 되돌렸다. 스크립트도 저장소 밖 임시 파일이다.

### 배경 효과가 프레임에 더하는 것

홈 화면의 배경 효과는 [하단 탭 막대](packages/cupertino/src/bottom-tab-bar.ts) 하나다. [planner](Urivf/engine/vello-web/rust/plan.rs)는 효과 앞에서 프레임을 자른다. 그때까지의 장면을 프레임 크기 텍스처에 그리고, 효과가 읽는 영역을 복사해 효과 프로그램을 돌린 뒤, 다음 부분을 그 텍스처를 다시 그리는 것으로 시작해 효과 결과를 얹는다.

| 프레임당 호출, Vello WebGPU | 지금 | 효과 없음 |
| --- | ---: | ---: |
| `beginRenderPass` | 23.1 | 1 |
| `draw` | 44.6 | 24 |
| `createBindGroup` | 35.1 | 24 |
| `createBuffer` | 19.0 | 0 |
| `createCommandEncoder` | 7.3 | 1 |
| `getMappedRange` / `unmap` | 13.7 | 1 |
| `queue.submit` | 2.6 | 1 |

- 명령 인코더 7.3개는 장면 2개와 캡처 1개, 효과 패스 약 4.3개다. 그러면 Vello 장면 2개가 렌더 패스 약 18개를 쓴다. 효과가 없는 장면은 1개다.
- **패스가 늘어나는 이유는 아직 가르지 않았다.** 경로 clip을 전부 사각형 clip으로 바꾼 실험에서 패스 수와 GPU 사용률이 그대로였으므로 clip 레이어는 아니다(WASM 시간만 WebGPU 1.47 → 1.25 ms, WebGL2 1.18 → 1.05 ms). 코드를 읽은 가설은 효과 결과의 합성이다. planner는 결과를 넣을 자리를 `DestOut`으로 비우고 결과를 `Plus`로 더하는데, `vello_gpu`는 기본이 아닌 합성 모드를 대상을 복사해 읽는 blend 패스로 처리한다. 프로파일의 `present`에도 `blend_pass`와 `encode_copy_pass`가 보인다.
- `createBuffer` 19개에는 우리 효과 패스가 패스마다 만드는 uniform buffer와 `vello_gpu`의 blend·copy 패스가 만드는 buffer가 섞여 있다. 나누어 세지 않았다.
- WebGL2도 같은 모양이다. framebuffer 바인딩 30.2 → 4, `drawElementsInstanced` 35.2 → 25, `bufferData` 22.2 → 2, `clear` 8.4 → 2.

### depth buffer

`vello_gpu`는 대상에 depth buffer를 주면 불투명한 스트립을 먼저 그리고 가려진 픽셀을 건너뛴다. [passes.rs](Urivf/engine/vello-web/rust/passes.rs)는 WebGPU에서 `depth_view: None`을 넘기고, WebGL2에서는 캔버스만 depth를 쓰며 중간 텍스처에는 주지 않는다.

| 장면 | 프로필 | GPU 사용률, 지금 | depth를 모든 대상에 | 메인 스레드 |
| --- | --- | ---: | ---: | --- |
| Testbed 3 홈 | Vello WebGPU | 27.5% | 22.5% | 8.7 ms 그대로 |
| Cupertino 2 홈 | Vello WebGPU | 74% | 74% | 4.4 ms 그대로 |
| Cupertino 2 홈 | Vello WebGL2 | 71% | 71% | 3.0 ms 그대로 |

- Testbed 3에서 WebGPU는 WebGL2(20%)에 가까워진다. Ganesh는 11%다.
- Cupertino 2 홈에서 효과가 없는 까닭은 확인하지 않았다. 효과 경로의 비용이 덧칠보다 훨씬 커서 가려진 것으로 본다. w7.2 뒤에 다시 잰다.

### WebGPU의 `present` 안

이름을 남긴 사본으로 본 홈 스크롤의 `present`는 프레임당 1.06 ms다. 큰 덩어리 하나가 없고 작은 호출이 흩어져 있다.

| 구간 | ms | 내역 |
| --- | ---: | --- |
| `Renderer::render` | 0.72 | 스케줄 실행 0.37, 자원 준비 0.24, 스케줄 작성 0.10 |
| 자원 준비 가운데 `upload_texture` | 0.18 | `StagingBelt`에 매핑한 buffer로 올린다. 웹에서는 매핑 범위를 WASM 메모리로 한 번 복사했다가 되쓰는 0.07 ms가 든다 |
| 스케줄 실행 가운데 `create_external_texture_bind_group` | 0.12 | 렌더마다 빈 캐시로 시작해 외부 텍스처 묶음마다 bind group을 새로 만든다 |
| 우리 효과·캡처 패스 | 0.13 | |
| `getCurrentTexture`, `createView`, `submit`, `mapAsync` | 0.14 | |

- Testbed 3는 렌더 패스가 1개인데 `draw` 88회, `createBindGroup` 72.5회다. 문단 래스터가 저마다 텍스처여서 텍스처가 바뀔 때마다 draw가 끊긴다. WebGL2도 `drawElementsInstanced` 89회, `bindTexture` 101회다. Ganesh는 `drawElements` 39.5회다.
- **같은 JS가 WebGPU에서 더 느리다.** 프레임워크의 `buildPending`이 WebGL2에서 0.70 ms, WebGPU에서 0.90~0.95 ms이고, 같은 WASM인 `stage`도 1.03 / 1.13 ms다. CPU 클럭은 같았다. 원인은 모른다. 효과가 없는 빌드에서는 전체 차이가 0.4 ms로 줄어든다.

### vello_gpu와 wgpu의 상태

- `vello_gpu` 0.5.0이 crates.io의 최신이다. README는 "렌더링 파이프라인의 일부, 특히 wgpu 백엔드가 아직 충분히 최적화되지 않았다"고 적는다. 0.3.0과 0.4.0의 변경 기록에는 wgpu 쪽 업로드·할당 감소가 이어진다. 상류가 고칠 가능성이 큰 영역이다.
- WebGL 백엔드의 모듈 문서는 "wgpu를 빼면 WebGL2 대상에서 약 3 MB가 준다"고 적고, 두 기능을 함께 켜고 wgpu의 GL 백엔드까지 쓰면 "웹에서는 전용 WebGL 렌더러만 쓰라"고 경고한다.
- `Renderer::render`는 호출자의 인코더에 명령을 적고, 그 인코더를 제출해야 다음 렌더가 올바르다고 문서에 적는다. 장면마다 한 번 제출하는 지금 구조는 이 계약 때문이다.

## 구현 순서

### w7.1 측정을 저장소에 넣기

- [ ] [`frames` 스위트](Urivf/tests/vello-apps.browser.mjs)에 프레임당 렌더 패스(WebGPU `beginRenderPass`, WebGL2 `bindFramebuffer`), draw 호출, `createBindGroup`, `createBuffer`, `submit` 수를 더한다. 지금 세는 `queries`와 같은 방식이다.
- [ ] GPU 사용률은 Windows 카운터라 스위트에 넣지 않고 [eng](Urivf/eng/) 아래 별도 스크립트로 둔다. 다른 OS에서는 건너뛴다고 출력한다.
- [ ] work6에서 임시 스크립트로 잰 WebGPU의 제출부터 완료까지 시간을 `frames`의 WebGPU 실행에 넣는다. 그린 프레임 비율의 원인 지표다.
- [ ] 수정 전 값을 위 표와 같은 조건으로 한 번 더 기록한다.

**완료 조건**은 한 명령으로 세 프로필의 패스·호출 수가 나오고 위 표와 맞는 것이다.

### w7.2 배경 효과에서 프레임을 나누는 방식

- [ ] Vello 장면 2개가 쓰는 렌더 패스 약 18개를 종류별로 센다. 이름을 남긴 사본에서 `blend_pass`·`clear_pass`·`filter_pass`·strip 패스의 호출 수를 본다. 합성 가설이 맞는지 여기서 가른다.
- [ ] 합성이 원인이면 흔한 경우의 길을 따로 둔다. 불투명도가 1이고 효과 영역이 사각형이면 `DestOut` + `Plus` 대신 결과를 그 자리에 한 번 그린다. 결과의 알파가 1이 아닌 경우와 결과가 여러 장인 경우는 지금 방식을 유지한다.
- [ ] 다음 부분이 앞부분의 텍스처를 프레임 전체에 다시 그리는 것을 없앨 수 있는지 본다. `vello_gpu`의 `TargetInit::SrcOver`는 대상의 내용을 남기고 이어 그린다. 앞부분을 캔버스에 직접 그리고 영역만 복사하면 프레임 크기 중간 텍스처와 전체 복사가 사라진다. WebGPU는 캔버스 텍스처를 복사 원본으로 쓸 수 있게 설정해야 하고, WebGL2는 캔버스에서 blit해야 한다. 두 API에서 되는지와 위아래 방향을 먼저 확인한다.
- [ ] 효과·캡처 패스의 uniform buffer를 프레임 사이에 다시 쓴다. work6에서는 메인 스레드 0.05 ms라 넘겼지만 `createBuffer` 수로 다시 본다.
- [ ] 각 항목을 넣을 때마다 패스 수, GPU 사용률, 메인 스레드 시간을 잰다. 패스 수와 GPU 사용률이 모두 그대로인 항목은 되돌린다.

**완료 조건**은 홈 스크롤에서 프레임당 렌더 패스 8개 이하(장면 2 + 캡처 1 + 효과 약 4.3)이고, [표면 검사](Urivf/tests/vello-surfaces.browser.mjs)와 `cupertino`·`magnifier`·`effects`·`panels` 스위트가 한도 변경 없이 통과하는 것이다.

### w7.3 depth buffer

- [ ] WebGPU에서 캔버스 대상에 depth view를 준다. `Renderer::create_depth_texture_view`로 대상 크기마다 하나를 만들어 두고 크기가 바뀌면 버린다.
- [ ] 중간 텍스처에도 줄지 정한다. `Depth24Plus`는 2560×1600에서 대상 하나당 약 16 MiB다. w7.2 뒤에 Cupertino 2 홈에서 효과가 있을 때만 준다.
- [ ] WebGL2의 중간 텍스처도 같은 기준으로 정한다. 주면 renderbuffer를 텍스처와 함께 풀에서 관리하고 해제한다.
- [ ] GPU 메모리 추정치([work5의 telemetry](work5.md#성능))에 depth를 더한다.

**완료 조건**은 Testbed 3 홈에서 Vello WebGPU의 GPU 사용률이 23% 이하이고 화면 스위트가 통과하는 것이다.

### w7.4 vello_gpu 패치를 둘지 결정

w7.2와 w7.3 뒤에 다시 프로파일하고 정한다. 후보는 지금 둘이다.

- [ ] 외부 텍스처 bind group을 렌더 사이에 캐시한다. 홈 0.12 ms, Testbed 3는 프레임당 72개다.
- [ ] 업로드를 `StagingBelt` 대신 `queue.write_texture`·`write_buffer`로 한다. 장면마다 제출하므로 순서는 유지된다. 홈 0.07~0.18 ms와 프레임당 `mapAsync`가 준다.

패치를 두는 조건과 방식은 아래와 같다.

- 후보 하나가 프레임당 0.2 ms 이상 또는 GPU 사용률 5%p 이상을 줄일 때만 둔다. work6의 기준을 잇는다.
- crate를 복사해 `[patch.crates-io]`로 바꿔 끼우고 버전은 `=0.5.0`에 묶어 둔다. 패치는 파일로 따로 두어 상류의 다음 버전에 다시 얹을 수 있게 한다.
- 상류에 같은 변경을 올린다. 상류가 받으면 패치를 지운다. 스케줄러나 셰이더를 고치는 패치는 두지 않는다.
- 바꿔 끼운 crate의 라이선스 고지와 [빌드 입력 해시](Urivf/eng/build-vello.mjs)를 함께 고친다.

**완료 조건**은 후보마다 잰 값과 판정을 이 문서에 적는 것이다. 둘 다 기준 미만이면 패치 없이 끝낸다.

### w7.5 문단 텍스처 묶기 조사

- [ ] 문단 래스터를 문단마다의 텍스처 대신 몇 장의 atlas에 올리면 Testbed 3의 draw 88회와 bind group 72개가 얼마나 주는지 잰다. 두 프로필이 함께 받는다.
- [ ] atlas의 빈자리 관리와 축출은 [web.rs](Urivf/engine/vello-web/rust/web.rs)의 래스터 예산과 맞물린다. 구현은 조사 결과를 보고 따로 정한다.

**완료 조건**은 줄어드는 호출 수와 메인 스레드·GPU 값을 적고 구현 여부를 정하는 것이다.

## 인수 기준

| 확인 대상 | 기준 | 지금 |
| --- | --- | --- |
| 홈 스크롤의 렌더 패스 | 프레임당 8개 이하 | 23.1 |
| 홈 스크롤의 GPU 사용률 | Vello WebGPU 60% 이하, Vello WebGL2 45% 이하 | 74% / 71%. 효과 없는 빌드 51% / 34% |
| 홈 스크롤의 메인 스레드 | 3회 중앙값으로 Vello WebGPU 3.8 ms 이하, Vello WebGL2 2.9 ms 이하 | 4.49 / 3.09 ms. 효과 없는 빌드 3.0 / 2.6 ms |
| 홈 스크롤의 그린 프레임 | 두 프로필 모두 rAF의 98% 이상 | 94.4~96.7% / 97.7~98.2% |
| Variable Blur | 두 Vello 프로필의 프레임당 시간이 지금보다 늘지 않는다. 패스 수를 수정 전후로 적는다 | 10.33 / 9.18 ms |
| Testbed 3 홈 | Vello WebGPU의 GPU 사용률 23% 이하 | 27.5% |
| Ganesh | 프레임당 시간과 배포물이 바뀌지 않는다 | |
| 화면 | work6과 같은 스위트가 같은 한도로 통과한다 | |
| 크기 | `vello-web.wasm` 증가 3% 이내 | 984,910 B |

GPU 사용률의 기준은 이 기기와 이 화면 크기에서만 뜻이 있다. 수정 전후를 같은 날 이어서 재서 비교한다.

## 범위 밖

- WebGL2를 wgpu로 그리는 것, wgpu 31, `vello_gpu`를 따로 유지하는 포크. 위 검토에서 접은 방향이다.
- `vello_gpu`의 스케줄러와 셰이더 수정. 상류의 영역으로 둔다.
- 진행 중 프레임 수(2장)와 완료 폴링 방식. GPU 비용을 줄인 뒤에도 그린 프레임이 98%에 못 미치면 따로 본다.
- Vello worker, 자동 프로필 전환, 기본값 변경, Android WebView와 WebView2에서의 수치. work5와 work6에서 미룬 그대로다.
