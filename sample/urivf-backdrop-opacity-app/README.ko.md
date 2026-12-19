# Backdrop opacity

[English](README.md) | **한국어**

반투명 배경 blur 아래의 자식을 렌더 프로필마다 어떻게 그리는지 비교하는 웹 앱입니다. 패널 네 개가 색 줄무늬 위에 blur 배경을 깔고 그 안에 불투명한 흰 카드를 그립니다. **Backdrop alpha**를 누르면 배경 투명도가 50, 25, 100, 75% 순으로 바뀝니다. [화면 코드](src/backdrop-opacity.ts)

| 패널 | 보여 주는 것 | Ganesh와 Vello |
| --- | --- | --- |
| Opaque blur, child | 기준: 배경 투명도 1 | 같음 |
| Translucent blur, no child | blur가 섞이는 부분만 | 같음 |
| Translucent blur, child | 경계 없는 blur | 다름: 카드가 Ganesh에서는 반투명, Vello에서는 불투명 |
| Translucent bounded blur, child | `bounds`가 있는 blur | 같음: 카드가 불투명 |

Ganesh는 경계 없는 blur를 Skia 배경 레이어로 그립니다. 자식이 그 레이어 안에 그려지므로 blur와 함께 레이어 투명도를 받습니다. 경계 있는 blur는 장면 효과로 실행합니다. blur만 투명도로 섞고 자식은 그 뒤에 그립니다. Vello는 두 경우 모두 뒤의 방식으로 그립니다. 50%에서 카드의 흰 면은 Ganesh에서 (150,210,196), 두 Vello 프로필에서 (255,255,255)입니다.

공개 위젯으로는 반투명 blur 배경을 만들 수 없습니다. 배경 레이어에 투명도를 넣는 위젯은 `RawMagnifier`뿐이고, 행렬 필터를 사용합니다. 이 화면의 `TranslucentBackdrop`이 같은 방식으로 레이어 투명도를 지정합니다.

저장소 루트에서 빌드하고 실행한 뒤 프로필별 주소를 엽니다.

```powershell
npm run build "--" --app sample/urivf-backdrop-opacity-app --target web
Set-Location sample/urivf-backdrop-opacity-app
npm run run:web "--" --port 5393
```

| 프로필 | 주소 |
| --- | --- |
| Ganesh WebGL2 | `http://127.0.0.1:5393/?profile=ganesh-webgl2` |
| Vello WebGPU | `http://127.0.0.1:5393/?profile=vello-webgpu&renderMode=direct` |
| Vello WebGL2 | `http://127.0.0.1:5393/?profile=vello-webgl2&renderMode=direct` |

## 차이가 생기는 이유

아래 식에서 `B`는 배경 필터가 읽는 원래 내용, `F`는 `B`를 blur한 결과, `C`는 자식, `α`는 배경 투명도입니다. `C over X`는 `X` 위에 자식을 그린 결과입니다.

### Ganesh, 경계 없는 blur: Skia 배경 레이어

Ganesh는 `saveBackdropFilter`를 Skia의 `saveLayer(paint, null, backdrop)`로 옮깁니다. Skia는 이 호출을 다음 순서로 처리합니다. [replay.ts](../../Urivf/engine/skia-web/src/replay.ts)

1. 새 레이어를 만들고 `F`로 채웁니다.
2. 자식을 그 레이어 안에 그립니다. 레이어 내용은 `C over F`가 됩니다.
3. `restore`에서 레이어 전체를 paint의 투명도 `α`로 원래 내용 위에 합성합니다.

결과는 `α·(C over F) + (1−α)·B`입니다. 투명도가 레이어 전체에 걸리므로 blur와 자식이 함께 옅어집니다. 불투명한 흰 카드 자리는 `α·흰색 + (1−α)·B`가 되어 뒤의 줄무늬가 비칩니다.

### Ganesh, 경계 있는 blur: 장면 효과

`bounds`가 있는 blur는 Skia 필터가 아니라 SkSL 프로그램으로 실행하는 장면 효과입니다. 표시 표면의 최상위에서 다음 순서로 그립니다. [scene-effects.ts](../../Urivf/engine/skia-web/src/scene-effects.ts)

1. 표면에서 해당 영역을 캡처해 효과를 실행합니다.
2. [`backdrop_mix`](../../Urivf/engine/skia-web/assets/shaders/backdrop_mix.sksl) 셰이더가 `mix(B, F, α)`를 계산합니다.
3. 그 결과를 `Src` 블렌드로 영역에 덮어 그립니다.
4. 레이어 없이 일반 `save`만 하고 자식을 그립니다.

결과는 `C over ((1−α)·B + α·F)`입니다. 투명도는 2단계의 혼합에서 이미 쓰였고, 자식을 감싸는 레이어가 없으므로 자식은 불투명하게 그려집니다.

### Vello: 두 경우 모두 효과 패스

Vello에는 Skia의 배경 레이어에 해당하는 기능이 없습니다. 한 장면을 그리는 도중에는 이미 그린 픽셀을 읽을 수 없기 때문입니다. 그래서 planner가 배경 필터 위치에서 프레임을 잘라 다음 순서로 그립니다. [plan.rs](../../Urivf/engine/vello-web/rust/plan.rs)

1. 배경 필터 앞까지의 장면을 중간 텍스처에 그립니다. 이것이 `B`입니다.
2. 클립 영역을 blur 반경(3σ)만큼 넓혀 캡처하고, gaussian blur를 두 패스로 실행해 `F` 텍스처를 만듭니다.
3. 다음 장면은 `B`를 첫 이미지로 깔고 시작합니다. 클립 안에서 알파 `α`인 단색을 `DestOut`으로 그려 기존 내용을 `(1−α)·B`로 줄이고, `F`를 알파 `α`로 `Plus` 합성합니다. 이 영역은 `(1−α)·B + α·F`가 됩니다.
4. 레이어 없이 `save`만 기록하고, 자식 그리기 명령을 같은 장면에 이어서 그립니다.

장면 빌더는 경계 없는 blur를 `bounds`가 없는 같은 효과로 바꿀 뿐, 자식을 감싸는 레이어를 열지 않습니다. [scene.rs](../../Urivf/engine/vello-web/rust/scene.rs)의 `save_backdrop`이 이 변환을 합니다. 따라서 `α`는 3단계의 혼합에만 쓰이고 자식에는 닿지 않습니다. 결과는 Ganesh의 장면 효과와 같은 `C over ((1−α)·B + α·F)`입니다.

Vello의 효과 경로는 Ganesh의 장면 효과 경로를 기준으로 만들었고, 경계 없는 blur도 같은 경로에 얹었습니다. Skia가 직접 처리하는 배경 레이어는 따로 옮기지 않았기 때문에 이 경우만 결과가 갈립니다.

### 식으로 본 패널별 결과

| 위치 | Skia 배경 레이어 | 장면 효과와 Vello |
| --- | --- | --- |
| 자식이 없는 곳 | `(1−α)·B + α·F` | `(1−α)·B + α·F` |
| 불투명한 자식 위 | `α·C + (1−α)·B` | `C` |

자식이 없는 곳은 두 식이 같아서 "Translucent blur, no child" 패널이 일치합니다. 카드를 잰 자리의 줄무늬 색은 `B` = (44,165,137)입니다. `α` = 0.5이면 Skia 식은 0.5·(255,255,255) + 0.5·(44,165,137) = (150,210,196)으로, Ganesh에서 잰 값과 같습니다. `α` = 0.25이면 (97,188,167)이고 이것도 잰 값과 같습니다. `α` = 1이면 두 식이 모두 `C`라서 "Opaque blur, child" 패널이 일치합니다.

### Vello를 Skia 방식에 맞추려면

구현하거나 검증하지 않은 방안입니다. 3단계의 혼합 대신 클립 안에 투명도 `α`인 Vello 레이어를 열고, 그 안에 `F`를 그대로 그린 뒤 자식을 그리고, `restore`에서 레이어를 닫으면 `α·(C over F) + (1−α)·B`가 됩니다. 다만 지금은 Vello 레이어 안의 배경 필터를 `backdrop inside a layer drawn in place`로 거절하므로, 그 자식에 또 다른 배경 필터가 있으면 그리지 못합니다.
