# Testbed 3 · 얕은 바닷물 아래의 모래와 UI

2026-12-07 · **작업 기획 완료, 구현 대기** · 소스 검토 기준 `20ae9aa`

모래 위에 놓인 버튼을 얕은 파도가 비스듬히 덮었다가 빠지는 WGSL 예제를 만든다. 한 화면에서 마른 쪽 글자는 선명하게 서 있고, 물에 잠긴 쪽은 글자 획과 모래알이 함께 일렁인다. 햇빛이 물을 통과해 바닥에 모이는 가느다란 밝은 무늬와 물결 마루의 짧은 반짝임을 구분해 표현한다. 첫 구현 대상은 Testbed 3의 Web 화면이다.

## 1. 참고 장면과 Urivf 적용 경로

- TDM(Alexander Alekseev)의 *Seascape*는 수평선까지 이어지는 큰 너울 위에 작은 물결과 밝은 반사를 겹친다. 공개 GLSL은 시선과 파도 높이장의 교점을 구하고, 수면 법선으로 하늘 반사와 물색을 섞는다. 여기서 보이는 물속 색은 셰이더 안에서 계산한다. 이번 예제는 위에서 내려다본 구도로 잡고, 그 자리에 **이미 그린 모래와 위젯의 실제 픽셀**을 읽어 넣는다. 원본 페이지의 실시간 재생은 확인하지 못해 공개 소스 사본과 원본 장면 캡처를 대조했다. 사본에는 CC BY-NC-SA 3.0이 표기되어 있으며, 샘플의 WGSL과 모래 무늬는 새로 작성한다. [Shadertoy 원작](https://www.shadertoy.com/view/Ms2SD1) · [공개 GLSL](https://gist.github.com/matthewjberger/868a0c2596cbb2ba1e72bfdc64dfb6f1) · [장면 캡처](https://www.cs.sjsu.edu/~bruce/images/fall_2016_cs116a/lectures/glsl_opengl_shading_language_part_2_of_2/screenshot_glsl_seascape.png)
- Evan Wallace의 *WebGL Water*는 **같은 햇빛이 바닥에서 차지하는 면적**으로 집광을 계산한다. 수면 격자의 각 꼭짓점에서 평평한 수면과 물결치는 수면을 통과한 광선의 도착점을 각각 구한다. 물결이 있는 쪽 도착점으로 삼각형을 그리면서 두 위치의 화면 미분으로 면적 비를 추정한다. 좁아진 곳은 밝고 넓어진 곳은 어두워진다. 저자의 데모는 이 밝기를 텍스처에 그린 뒤 수영장 장면에 입힌다. 해변 예제에서는 이 원리를 모래 위에 비치는 햇빛에 적용한다. [저자의 설명](https://medium.com/@evanwallace/rendering-realtime-caustics-in-webgl-2a99a29a0b2c) · [저자의 렌더러](https://github.com/evanw/webgl-water/blob/master/renderer.js#L224-L298) · [WebGL Water 데모](https://madebyevan.com/webgl-water/)
- Testbed 3의 **Platform views → Open Host services → Open scene effects**에는 두 색의 배경을 WGSL로 변환하는 예제가 있다. 같은 화면에서 **Shallow water**를 눌러 전용 장면을 여는 구성을 채택한다. 기존 예제의 `ImageFilter.webGL2Backdrop`과 `BackdropFilter`를 그대로 쓸 수 있다. 버튼과 글자는 같은 CanvasKit 장면에 그리는 Urivf 위젯으로 구성한다. [갤러리 진입점](sample/urivf-testbed-app-3/src/app.ts) · [장면 라우팅](sample/urivf-testbed-app-3/src/host-services.ts) · [기존 WGSL 예제](sample/urivf-testbed-app-3/src/scene-effects.ts)
- 저장소의 WGSL 컴파일러는 Naga로 GLSL ES 3.00과 바인딩 메타데이터를 생성한다. 런타임은 디스플레이 프레임버퍼의 지정 사각형을 GPU 텍스처로 복사하고 같은 WebGL2 컨텍스트에서 효과를 그린다. 기본 캡처 단위는 패널 한 개로 잡는다. [컴파일러 계약](tools/Urivf.Wgsl/README.md) · [텍스처 복사와 그리기](Urivf/engine/skia-web/src/webgl2-backdrop.ts) · [디스플레이 표면 판정](Urivf/engine/skia-web/src/surface.ts)

## 2. 화면과 합성 순서

| 그리는 순서 | 구성 | 화면에서 보여야 할 동작 |
| --- | --- | --- |
| 1 | 모래 바닥 | 따뜻한 베이지색 위에 넓고 옅은 사질 얼룩과 작은 밝고 어두운 낟알이 섞인다. 무늬는 패널에 붙어 있고 마른 모래는 시간이 지나도 그대로다. |
| 2 | 실제 UI | 모래 위에 `Shells 0`과 `Collect shell` 버튼을 둔다. 해안선이 숫자와 버튼 테두리 일부를 지나도록 배치해 어느 쪽이 물속인지 바로 읽을 수 있게 한다. |
| 3 | WGSL 수면 | 오른쪽 아래에서 물이 차올랐다가 빠진다. 물 아래의 낟알과 글자가 같은 방향으로 살짝 휘고, 청록빛 아래로 밝은 빛무늬가 움직인다. 왼쪽 위에는 비교할 마른 면을 남긴다. |
| 4 | 장면 조작 | 패널 밖에 물 효과 켜기·끄기와 일시정지·재생을 둔다. 정지는 현재 물결을 고정하고, 끄기는 원래 모래와 UI를 보여 준다. 두 상태 모두 조개 수를 보존한다. |

`LayoutBuilder`로 실제 가능한 폭과 높이를 받아 패널 전체가 보이게 맞춘다. 패널의 `Stack`에는 모래, UI, `Positioned.fill → IgnorePointer → ClipRect → BackdropFilter` 순서로 쌓고 필터의 자식은 빈 `SizedBox`로 둔다. 렌더러는 해당 필터에 자식이 있을 때 backdrop 명령을 기록한다. 수면은 포인터를 통과시키고 실제 버튼이 클릭·터치·키보드 포커스와 접근성 이름을 소유한다. [BackdropFilter 구현](Urivf/src/framework/widgets/backdrop-filter.ts) · [IgnorePointer](Urivf/src/framework/widgets/pointer-blocking.ts)

## 3. 셰이더 설계

**모래.** 정적 `CustomPainter`가 패널 크기의 사각형 하나에 로컬 좌표를 사용하는 SkSL `RuntimeShader`를 칠한다. 큰 색 변화와 입자 명암의 공간 주파수를 나누고, 같은 좌표에서 항상 같은 무늬가 나오게 한다. 글자 뒤에서도 획이 묻히지 않도록 가장 어두운 모래알의 대비를 제한한다. 시간값은 수면에만 전달한다. [RuntimeShader](Urivf/src/ui/shader.ts) · [제품 내 페인트 사용 예](packages/material/src/ink-sparkle.ts)

**물의 범위와 굴절.** WGSL fragment 한 번에 다음 연산을 수행한다.

1. 패널 안에서 해안선까지의 부호 있는 거리를 구한다. 긴 주기의 밀물·썰물과 해안선을 따라 흐르는 작은 물결을 합쳐 얇고 부드러운 경계를 만든다. 잠긴 쪽에서는 거리와 함께 수심을 늘린다.
2. 방향·파장·속도가 다른 완만한 파 2~3개의 높이와 기울기를 같은 식에서 구한다. 기울기와 수심으로 원본 텍스처를 읽는 좌표를 옮긴다. 첫 조정값은 최대 약 2 논리 픽셀로 잡는다. 버튼 테두리에서 굴절이 보이고 작은 숫자도 읽을 수 있는지가 강도 판정 기준이다.
3. 시선 굴절로 찾은 바닥점에서 모래와 UI의 색을 읽고, 아래의 햇빛 집광 배율을 곱한다. 그 위에 수심에 따른 옅은 청록빛을 섞는다. 수면 반짝임은 수면 법선과 햇빛·시선 방향으로 계산해 물결 마루에 얹는다. 그러면 같은 물결이 지나갈 때 글자 획이 휘는 위치와 바닥의 밝은 띠가 서로 어긋날 수 있다.
4. 마른 영역에서는 입력 텍셀을 그대로 반환한다. 패널 가장자리에서는 변위를 서서히 줄이고, 샘플 좌표를 반 텍셀 안쪽으로 제한해 테두리 번짐을 막는다. 수면 합성 결과는 입력 알파를 보존한 premultiplied RGBA로 출력한다.

**바닥에 닿는 햇빛.** Urivf의 backdrop은 입력 텍스처 하나와 패널을 덮는 삼각형 하나를 그린다. 이 계약에 맞춰 바닥 픽셀마다 면적 비를 계산하는 단일 패스로 설계한다. 완만한 파도에서 한 바닥점에 대응하는 수면점 하나를 찾는 근사다. 강한 파도에서 여러 광선이 교차해 한 점에 모이는 경우는 이 근사의 범위 밖이다. [Urivf 정점 셰이더](tools/Urivf.Wgsl/assets/shaders/fullscreen.vert.glsl) · [입력 텍스처 계약](Urivf/src/ui/webgl2-effect.ts)

1. 수면의 한 지점 `p`에서 출발한 햇빛이 모래 평면에 닿는 좌표를 구한다. 평평한 수면을 가정한 도착점을 `Bflat(p)`, 같은 파도의 높이와 법선으로 `refract`한 도착점을 `Bwave(p)`로 둔다. 양쪽 모두 같은 비스듬한 햇빛과 공기·물 굴절률 비를 사용한다. 높이와 수평 거리는 같은 단위로 계산한다.
2. 현재 보이는 바닥점 `b`에 햇빛을 보낸 수면점을 찾는다. 해당 위치의 얕은 수심을 국소적으로 일정하다고 두고, 평평한 수면에서 `b`로 오는 광선의 출발점을 초기값으로 쓴다. `p ← p + (b − Bwave(p))`로 두 번 보정한다. 글자를 읽을 때 쓴 시선 방향과 햇빛 방향은 독립적이다.
3. 보정한 `p`에서 두 도착점의 2차원 면적을 각각 `A(B) = abs(det(dpdx(B), dpdy(B)))`로 구한다. 여기서 `det(u, v) = u.x * v.y − u.y * v.x`이다. 저자의 공개 셰이더는 두 미분 벡터의 길이 곱으로 면적을 추정한다. 이 샘플은 평면에서 두 벡터가 비스듬히 만나는 경우까지 반영한다. 집광 배율은 `A(Bflat) / A(Bwave)`이고, 평평한 수면의 기준값은 1이다. [원본 면적 계산](https://github.com/evanw/webgl-water/blob/master/renderer.js#L251-L265)
4. 화면 미분은 마른 영역을 포함해 모든 프래그먼트가 같은 흐름에서 계산하고 해안선 마스크는 마지막에 적용한다. 기준 면적이 퇴화하면 배율 1을 쓰고, 분모에는 기준 면적에 비례한 하한을 둔다. 압축된 곳의 밝기는 부드럽게 제한하고 퍼진 곳은 조금 어둡게 둔다. 물가에서는 수심에 따라 배율을 1로 되돌려 모래 위에 흰 경계선이 생기지 않게 한다.

**좌표와 입력.** `@group(0)`의 바인딩 0·1은 모래와 UI가 담긴 입력 이미지와 sampler, 2는 32바이트 프레임 블록이다. 원본을 읽는 UV는 GL의 왼쪽 아래가 원점이다. 해안선과 바닥 투영에는 패널 왼쪽 위 기준의 논리 좌표를 쓰고, 논리 픽셀 변위를 샘플 UV로 바꿀 때 Y 방향과 `frame.scale / input_size`를 반영한다. 패널 전체를 `bounds`로 넘기고 `samplingRadius`는 0으로 둔다. 파도 속도는 초 단위 `frame.time`에 연결한다. 첫 버전의 파라미터는 상수로 두어 별도 사용자 uniform 블록 없이 재현할 수 있게 한다. [WGSL 입력 예제](tools/Urivf.Wgsl/examples/tint.wgsl) · [프레임 블록 작성](Urivf/engine/skia-web/src/webgl2-backdrop.ts)

## 4. 구현 순서

| 단계 | 변경할 곳과 작업 | 단계 완료 기준 |
| --- | --- | --- |
| 1. 모래와 버튼 | Testbed 3의 `src/scene-effects.ts`에 진입 버튼을 추가한다. 새 `src/shallow-water.ts`에 패널과 조개 수 상태를, `assets/shaders/sand.sksl`에 모래 재질을 둔다. | 좁은 창과 넓은 창에서 입자가 보이고 버튼을 누를 때마다 숫자가 한 번씩 오른다. |
| 2. 수면 패스 | 같은 앱의 `assets/shaders/shallow-water.wgsl`과 `shallow-water.effect.json`을 작성한다. 컴파일러 출력 전용 폴더 `assets/shaders/shallow-water-webgl2/`에 생성한 두 GLSL을 `?raw`로, `webgl2-bindings.json`을 JSON으로 가져와 필터에 전달한다. 이 폴더의 배포용 결과를 원본과 함께 관리하고 WGSL 변경 시 아래 명령으로 갱신한다. | 시간값을 고정해도 마른 쪽과 젖은 쪽이 구별되고, 버튼 테두리가 물속에서만 휜다. |
| 3. 움직임과 조작 | 수면 위젯이 프레임 ticker 하나를 소유하고 경과 밀리초를 초로 변환한다. 수면 필터만 갱신하고 모래 painter와 버튼 상태는 재사용한다. 수면을 끄거나 정지하면 ticker를 멈추고, 재생은 저장한 위상에서 이어간다. 화면 이탈 시 ticker를 해제한다. 시스템의 동작 줄이기 설정에서는 정지 상태로 연다. | 정지한 물 아래에서도 조개 수와 포커스 표시가 즉시 갱신된다. 재생 후 물결이 이어지고 화면을 닫으면 해당 ticker가 종료된다. [Ticker 수명 관리](Urivf/src/framework/widgets/ticker-provider.ts) |
| 4. 앱 확인과 사용법 | Web의 기본 `direct` 렌더러에서 아래 완료 기준을 확인하고 Testbed 3의 한·영 README에 진입 경로와 조작법을 기록한다. | 실제 확인한 브라우저·렌더러·패널 크기와 판정 결과를 이 문서에 남긴다. |

셰이더 재생성 및 장면 실행 명령은 구현 후 저장소 루트에서 사용한다. `compile`은 WGSL 검증과 바인딩 생성을 포함한다. [컴파일러 CLI](tools/Urivf.Wgsl/cli.ts) · [Testbed 3 실행법](sample/urivf-testbed-app-3/README.ko.md)

```powershell
$shaders = 'sample/urivf-testbed-app-3/assets/shaders'
npm run wgsl "--" compile "$shaders/shallow-water.wgsl" "$shaders/shallow-water.effect.json" "$shaders/shallow-water-webgl2"
npm run deploy "--" --target web --app Testbed3
```

## 5. 렌더러 제약과 완료 판정

- **디스플레이 표면.** 수면 전체를 격리하는 `Opacity`나 `ImageFiltered` 안에 넣으면 WebGL2 backdrop을 사용할 수 없는 경로가 생긴다. 패널은 디스플레이 표면에 직접 합성하고 물의 투명도는 WGSL 안에서 계산한다. 경로 전환 등으로 격리되는 순간의 기본 SkSL 대체 동작은 원본 모래와 UI를 보여 준다. WGSL 합성 여부는 전환이 끝난 실제 화면에서 판정한다. [필터 기본값](Urivf/src/ui/image-filter.ts) · [합성 및 대체 경로](Urivf/engine/skia-web/src/scene-effects.ts)
- **비용과 크기.** 엔진은 프로그램을 캐시하지만 효과를 그릴 때마다 입력 복사, 출력 텍스처와 프레임버퍼 할당이 발생한다. 재생 중인 한 패널에 한 패스만 쓴다. 현재 캡처 한도는 4,194,304 물리 픽셀이므로 고밀도 화면에서는 배율을 반영해 패널 면적을 제한한다. 컴파일된 프로그램·파라미터·시간을 담은 호출 문자열도 16,384 ASCII 문자 안에 들어야 한다. [캡처 한도](Urivf/engine/skia-web/src/scene-effects.ts) · [효과 직렬화 한도](Urivf/src/ui/webgl2-effect.ts)

| 구현 후 확인할 항목 | 관찰 방법과 통과 기준 |
| --- | --- |
| 모래, 굴절, 집광 | 같은 패널에서 효과를 끈 원본과 수면에 서로 다른 두 고정 시간값을 준 프레임을 비교한다. 계속 마른 영역의 같은 모래알과 글자는 일치하고, 젖은 영역에서는 버튼의 직선 테두리가 휘며 밝은 무늬의 위치가 바뀐다. 패널 바깥 픽셀과 위·아래 방향도 확인한다. |
| 집광의 원인과 위치 | 고정 시각에서 파도 진폭을 0으로 두면 수심에 따른 물색은 남고 바닥의 집광 배율은 1이 된다. 진폭을 복원하고 햇빛 방향만 바꾸면 모래 위의 밝은 띠는 이동하고 시선 굴절로 휜 버튼 윤곽의 위치는 유지된다. 해안선에 흰 선이 생기거나 마른 모래가 밝아지면 실패다. 두 대조는 셰이더 상수로 확인한다. |
| 실제 UI | 일부 잠긴 버튼을 포인터와 키보드로 한 번씩 작동시켜 숫자가 정확히 2 증가하는지 본다. 효과를 끄고 켜거나 물결을 정지해도 숫자와 버튼의 접근성 이름이 유지되어야 한다. |
| 크기와 프레임 비용 | 좁은 고밀도 화면과 넓은 데스크톱 화면에서 해안선 위치, 글자 가독성, 가장자리 번짐을 본다. 각 크기에서 재생 중 실제 캔버스에 제출된 프레임의 간격 p95를 패널 크기·배율과 함께 기록한다. 정지하거나 효과를 끄면 수면이 요청하는 프레임이 멎어야 한다. |

테스트 타임아웃은 저장소 기준인 20분으로 둔다. 현재 완료 범위는 참고 작품 및 제품 코드 검토와 이 계획 작성까지다. 렌더링 결과와 성능 수치는 구현 후 기록한다.
