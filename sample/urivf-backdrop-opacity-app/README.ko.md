# Backdrop opacity

[English](README.md) | **한국어**

반투명 배경 blur 아래의 자식을 렌더 프로필마다 어떻게 그리는지 비교하는 웹 앱입니다. 패널 네 개가 색 줄무늬 위에 blur 배경을 깔고 그 안에 불투명한 흰 카드를 그립니다. **Backdrop alpha**를 누르면 배경 투명도가 50, 25, 100, 75% 순으로 바뀝니다. [화면 코드](src/backdrop-opacity.ts)

| 패널 | 보여 주는 것 | 카드 |
| --- | --- | --- |
| Opaque blur, child | 기준: 배경 투명도 1 | 불투명 |
| Translucent blur, no child | blur가 섞이는 부분만 | 없음 |
| Translucent blur, child | 경계 없는 blur | 배경 투명도가 함께 적용됨 |
| Translucent bounded blur, child | `bounds`가 있는 blur | 불투명 |

경계 없는 blur와 자식은 한 레이어에 그리고 함께 합성합니다. 경계 있는 blur는 필터 결과에만 투명도를 적용한 뒤 자식을 그립니다.

공개 위젯으로는 반투명 blur 배경을 만들 수 없습니다. 배경 레이어에 투명도를 넣는 위젯은 `RawMagnifier`뿐이고, 행렬 필터를 사용합니다. 이 화면의 `TranslucentBackdrop`이 같은 방식으로 레이어 투명도를 지정합니다.

저장소 루트에서 빌드하고 실행한 뒤 프로필별 주소를 엽니다.

```powershell
npm run build "--" --app sample/urivf-backdrop-opacity-app --target web
Set-Location sample/urivf-backdrop-opacity-app
npm run run:web "--" --port 5393
```

[femtovg 렌더러](../../Urivf/engine/femtovg-web/README.ko.md)는 아직 글자, 레이어, 효과를 그리지 못합니다. 그래서 두 femtovg 프로필은 첫 프레임에서 멈추고 무엇이 없는지 오류로 알립니다.

| 프로필 | 주소 |
| --- | --- |
| Ganesh WebGL2 | `http://127.0.0.1:5393/?profile=ganesh-webgl2` |
| femtovg WebGPU | `http://127.0.0.1:5393/?profile=femtovg-webgpu&renderMode=direct` |
| femtovg WebGL2 | `http://127.0.0.1:5393/?profile=femtovg-webgl2&renderMode=direct` |

## 레이어 합성과 확인값

기존 배경을 B, 필터 결과를 F, 자식을 C, 배경 레이어의 불투명도를 α로 두면 기본 srcOver에서 불투명 배경 위의 결과는 다음과 같습니다.

| 방식 | 합성식 | 불투명 카드 자리 |
| --- | --- | --- |
| 경계 없는 blur, 색 행렬, 이들의 compose | α·(C over F) + (1−α)·B | α·C + (1−α)·B |
| 경계 있는 blur, variableBlur, WGSL 장면 효과 | C over (α·F + (1−α)·B) | C |

[Ganesh](../../Urivf/engine/skia-web/src/replay.ts)는 첫 경우에 Skia 배경 레이어를 엽니다. [femtovg](../../Urivf/engine/femtovg-web/rust/scene.rs)는 반투명 레이어를 열기 전에 배경을 캡처합니다. 레이어 안에 F와 자식을 순서대로 그려 restore에서 한 번 합성합니다. 자식이 다시 배경을 읽으면 별도 텍스처에 F부터 그려 안쪽 필터가 그 결과를 읽도록 합니다.

Chromium, 960×800, DPR 1에서 세 번째 패널의 왼쪽 위 기준 (110, 44)를 측정했습니다. 배경 RGB (44, 165, 137) 위의 흰 카드는 Ganesh에서 25%일 때 (97, 188, 167), 50%일 때 (150, 210, 196), 75%일 때 (202, 232, 225), 100%일 때 (255, 255, 255)였습니다.
