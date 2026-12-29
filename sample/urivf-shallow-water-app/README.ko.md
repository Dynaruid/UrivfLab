# Shallow water

**한국어** | [English](README.md)

모래사장과 얕은 바다를 체험할 수 있는 Urivf 샘플입니다. 긴 파도의 비탈을 따라 햇빛이 반짝이고, 물가에서 파도가 부서지며 포말을 남깁니다. 맑은 물 아래로 모래결과 조개가 보입니다.

저장소 루트에서 대상 플랫폼을 골라 실행합니다. 브라우저와 네이티브 앱 모두 WebGL2 기반 Skia Ganesh로 시작합니다. 설정의 **Renderer**에서 다른 렌더러를 고를 수 있습니다.

```powershell
npm run deploy "--" --target web --app ShallowWater --mode release
npm run deploy "--" --target windows --app ShallowWater --mode release
npm run deploy "--" --target linux --app ShallowWater --mode release
npm run deploy "--" --target android --app ShallowWater --mode release
npm run deploy "--" --target macos --app ShallowWater --mode release
npm run deploy "--" --target ios --app ShallowWater --mode release --destination simulator
```

Linux는 Linux 호스트나 Windows의 WSLg에서 실행합니다. macOS와 iOS는 Xcode가 설치된 Mac에서 빌드합니다. Android 기기와 iOS 시뮬레이터가 여러 대면 `--list`로 대상을 조회한 뒤 `--device`로 선택할 수 있습니다. [플랫폼별 준비 절차](../../helpers/deploy-helper/README.ko.md)

- 물을 누르면 손끝 주변이 살짝 패입니다. 마우스나 터치로 수면을 쓸면 부표를 끌 때처럼 항적이 생깁니다. 빠르게 쓸수록 파도가 커지고 양옆으로 퍼집니다. 손을 떼면 파동은 퍼지면서 잦아들고, 마른 모래에 그린 고랑은 밀물이 닿을 때까지 남습니다.
- 구명환과 랜턴을 끌다가 놓아 보세요. 물에서는 관성으로 더 멀리 미끄러지고, 모래에서는 빨리 멈춥니다. 두 물체는 서로 부딪히고 화면 가장자리에서 튕깁니다.
- 수면에서 방향을 바꿔 끌면 지나온 경로마다 항적이 남습니다. 천천히 밀면 앞쪽에 물이 모이고, 빠르게 던지면 양옆으로 갈라지는 파도가 퍼집니다. 다른 부표도 이 파도가 도착하면 밀립니다.
- 물 위의 구명환을 누르면 큰 파문이 생깁니다. 랜턴을 누르면 불이 켜지거나 꺼지고, 옮기면 주위 파도에 비친 불빛도 따라옵니다.
- 해저의 **굴조개**를 누르면 껍데기가 열려 진주가 보이고, 다시 누르면 닫힙니다. 오른쪽의 **기포 밸브**를 열면 물에 잠긴 동안 기포가 올라오고, 닫으면 멈춥니다.
- 장면 하단의 모래 위에 **Water**, **Rendering**, **Actions**, **Renderer** 설정이 있습니다. 물이 닿으면 설정 위로도 물결이 지나갑니다. 설정 영역을 스크롤해 각 섹션을 볼 수 있고, 넓은 화면에서는 섹션이 가로로 놓입니다.
- **Water level** 슬라이더로 해안선을 옮깁니다. 0%에서는 해저 전체가 드러나고 100%에서는 해변 전체가 잠깁니다. 정지 상태에서도 바뀌며 키보드 방향키로도 조절할 수 있습니다.
- **Wave spacing**의 시작값과 슬라이더 중앙은 260px입니다. 왼쪽 끝은 141px, 오른쪽 끝은 480px입니다. 손잡이를 오른쪽으로 옮길수록 마루 사이가 벌어집니다.
- **Rendering → Presets**에서 효과를 한꺼번에 설정합니다. **Low**는 거품과 잔물결 반사를 단순화하고 항적을 4개까지 그립니다. **Medium**은 거품과 반사를 자세히 표현하고 항적을 16개까지 그립니다. **High**는 모래에 모이는 햇빛도 별도 패스에서 계산합니다. 첫 실행은 Android·iOS에서 Low, 그 외에는 High입니다.
- **Rendering → Effects**에서 거품 디테일, 잔물결 반사, 표시할 항적 수를 각각 조절합니다. **Refracted sand light**를 켜면 모래 조명을 별도 패스에서 계산합니다. 끄면 수면 패스에서 파도의 곡률로 모래 조명을 근사합니다. **Sand light intensity**의 기본값은 55%입니다. 파도를 멈추고 0%와 100%를 오가면 빛이 모이는 곳과 흩어지는 곳을 비교할 수 있습니다.
- **Rendering → Resolution**에서 수면, 모래 조명 패스, 터치 파문의 출력 해상도를 각각 25%, 50%, 75%, 100% 중에서 고릅니다. 50%에서는 가로·세로를 절반으로 그려 처리하는 픽셀이 약 ¼이 됩니다. 모래 조명 해상도는 **Refracted sand light**를 켰을 때 적용됩니다. Android·iOS 기본값은 50%, 그 외는 100%입니다. 앱은 효과의 켜짐 상태, 항적 수, 해상도를 저장합니다.
- **Renderer** 드롭다운에는 빌드에 담긴 렌더 프로필 `ganesh-webgl2`, `femtovg-webgpu`, `femtovg-webgl2`, `graphite-webgpu`가 나옵니다. 하나를 고르면 그 렌더러로 앱을 다시 엽니다. 장면은 처음부터 시작하고, 저장된 렌더링 설정은 그대로입니다. 웹 엔진에 WebGPU가 없으면 WebGPU 프로필은 고를 수 없습니다. 선택은 앱을 새로 열 때까지 유지되고, 새로 열면 `ganesh-webgl2`로 돌아갑니다. 렌더러가 시작하지 못하면 오류 메시지에 기본 렌더러로 돌아가는 링크가 나옵니다.
- 첫 화면의 수위는 65%입니다. 구명환과 랜턴은 수면 위에 뜨고 두 물체의 그림자는 모래 바닥에 드리웁니다. 제목과 해저 버튼은 물결을 통해 보입니다.
- **Reset sand**로 모래에 남긴 자국을 지웁니다. 수위, 조개 수, 굴조개와 밸브의 상태, 부표 위치는 그대로입니다.
- **Collect shell**을 누르면 조개가 하나 늘어납니다. Tab과 Enter로 조개 버튼과 두 부표의 누르기 동작을 사용할 수 있습니다.
- **Pause waves**로 물결과 물체를 멈추고 **Play waves**로 이어서 재생합니다. 동작 줄이기 설정에서는 정지 상태로 시작하며, 이때도 모래에 그리거나 부표를 직접 옮길 수 있습니다.
- **Turn water off**를 누르면 해변 전체가 모래사장이 됩니다. **Turn water on**으로 물을 다시 켜도 조개 수와 부표 위치가 유지됩니다.

### 거품과 빛

긴 파도가 해안선을 따라 비스듬하게 들어옵니다. 서로 비슷한 방향으로 진행하는 네 파장에 2차 조화 성분을 더해 골은 넓고 마루는 좁게 그립니다. 마우스·터치와 부표가 만든 파동도 수면의 굴절과 반사, 부표의 움직임에 반영합니다. [Crest의 보트 상호작용 예제](https://crest.readthedocs.io/en/4.9/user/ocean-simulation.html#dynamic-waves) · [Wave Particles 연구와 영상](https://www.cemyuksel.com/research/waveparticles/)

드래그하면 손끝이 누르는 작은 영역이 수면을 따라 이동합니다. 압력 차이로 이웃한 격자 사이에서 물이 밀려나고, 물이 모인 곳에서 솟은 파도는 손끝이 지나간 뒤에도 전파됩니다. 얕은 곳에서는 파도가 더 천천히 이동하며 근처 부표도 이 파도에 밀립니다. [이동하는 압력과 파동에 관한 연구](https://doi.org/10.1063/1.4935961) · [입력 수면 시뮬레이션](src/pointer-water.ts) · [수면 굴절 셰이더](assets/shaders/pointer-water.wgsl)

모래 쪽으로 밀려드는 얇은 물층 위에 흰 거품이 넓게 깔립니다. 가장자리에는 거품이 촘촘하게 모이고 뒤쪽에서는 성긴 기포 사이로 모래와 물빛이 드러납니다. [Cyanilux의 해안선 셰이더 해설](https://www.cyanilux.com/tutorials/shoreline-shader-breakdown/)

햇빛을 관찰자 쪽으로 반사하는 파도 비탈이 밝게 보입니다. 같은 수면의 높이와 기울기로 햇빛의 굴절 방향을 계산한 뒤, 수심을 따라 모래에 도달하는 광선의 양을 합산합니다. 파도나 부표의 항적이 지나가면 모래의 밝은 부분도 함께 움직입니다. [수면과 모래 조명 셰이더](assets/shaders/shallow-water.wgsl)

모래, 부표, 해저 페인트는 Ganesh용 SkSL 런타임 셰이더입니다. femtovg 프로필에서 같은 색을 그리는 WGSL 대응 셰이더가 함께 있습니다. [모래](assets/shaders/sand.wgsl) · [부표](assets/shaders/float.wgsl) · [해저](assets/shaders/seabed.wgsl)

WGSL을 수정한 뒤 저장소 루트에서 WebGL2 셰이더와 바인딩을 갱신합니다. [수면 셰이더](assets/shaders/shallow-water.wgsl) · [장면 위젯](src/shallow-water.ts)

```powershell
$shaders = 'sample/urivf-shallow-water-app/assets/shaders'
npm run wgsl "--" compile "$shaders/shallow-water.wgsl" "$shaders/shallow-water.effect.json" "$shaders/shallow-water-webgl2"
npm run wgsl "--" compile "$shaders/shallow-water.wgsl" "$shaders/sand-light.effect.json" "$shaders/sand-light-webgl2"
npm run wgsl "--" compile "$shaders/pointer-water.wgsl" "$shaders/pointer-water.effect.json" "$shaders/pointer-water-webgl2"
npm run wgsl "--" compile "$shaders/sand.wgsl" "$shaders/sand.effect.json" "$shaders/sand"
npm run wgsl "--" compile "$shaders/float.wgsl" "$shaders/float.effect.json" "$shaders/float"
npm run wgsl "--" compile "$shaders/seabed.wgsl" "$shaders/seabed.effect.json" "$shaders/seabed"
```
