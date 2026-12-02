# Doroti Record Box 최적화 이식과 Urivf 자체 개선 검토

2026-12-02 KST · Urivf 기준 커밋 `b87b4e1` · [구현 및 검증 결과](#구현-및-검증-결과)

**Doroti에서 가져올 첫 작업은 공용 `Cubic`의 정밀도 개선이다.** Urivf에서도 서로 다른 입력이 같은 출력으로 뭉치며, Cupertino 화면 전환이 해당 곡선을 사용한다. 이미지 크기 최적화는 Testbed 3 테마 메뉴의 40 논리 픽셀 썸네일에서 비교한다. Material 캐러셀 샘플은 텍스트 20개를 표시하므로 앨범 표지 아홉 장을 위한 최적화는 해당 구성이 생길 때 적용한다. [Urivf 곡선](Urivf/src/framework/animation/curves.ts) · [Cupertino 전환](packages/cupertino/src/route.ts) · [테마 메뉴](sample/urivf-testbed-app-3/src/app.ts) · [캐러셀 샘플](sample/urivf-testbed-app-3/src/components.ts)

**Urivf 자체 검토에서는 이미지 재시도와 긴 이미지의 팔레트 추출을 우선 수정한다.** 두 경우 모두 유효한 요청을 잃거나 처리하지 못하는 현상을 재현했다. 슬리버 탐색, 곡선 객체 생성, 팔레트 중복 추출, 중첩 효과 재생, 이미지 캐시 조회도 줄일 여지가 있다. [추가 7개 항목의 근거와 완료 기준](#urivf-자체-개선-후보)

## 적용 판단

| 순서 | Doroti에서 바꾼 부분 | Urivf에서 할 일 |
| --- | --- | --- |
| P0 | 감속 말단의 `Cubic` 역산 정밀도 | 공용 구현을 수정하고 `ThreePointCubic`을 쓰는 화면까지 확인한다. |
| P1 | 표시 크기·DPR에 맞는 디코딩과 안정된 이미지 키 | 기존 `ResizeImage`로 테마 썸네일에 먼저 적용해 본다. 디코딩의 최대 메모리와 캐시에 남는 메모리를 따로 비교한다. |
| 조건부 | 그룹 `srcATop` 틴트의 중간 표면 축소 | Urivf에도 경계 없는 그룹 경로가 있다. 실제 사용 장면에서 면적·시간이 줄어들 때 공용 변경을 채택한다. |
| 보류 | 짧은 Picture의 래스터 캐시 후보를 물리 픽셀로 판정 | 현재 프레임 경로는 주로 그리기 명령을 재사용한다. 픽셀 캐시를 새로 도입할 근거가 생기면 이 판정을 쓴다. |
| 화면별 | 고정 홈 미리보기 한 장, 구독 범위 축소, 한 행렬과 전경 틴트 | 기존 갤러리의 재사용 구조를 활용한다. 고정 미리보기와 움직이는 표지를 각각 실제로 표시하는 화면에 한해 적용한다. |

## Doroti에서 확인한 효과와 측정 범위

| 변경 | Galaxy S25에서 기록한 결과 | 해석할 때 지킬 조건 |
| --- | --- | --- |
| 12/01 공용 Skia 렌더러 | 드래그 중 표시 간격 p95가 홈 재진입 58.31 → 16.67ms, 상세 41.65 → 33.32ms | 캐시 후보 판정과 틴트 표면 축소를 함께 적용했다. [이미지·래스터 기록](../DorotiLab/history/26/12/01/record-box-image-raster.md) |
| 12/01 홈 미리보기 | Digital Wallet에서 첫 진입 p95 41.7 → 8.3ms. Cover Slider에서 첫 진입의 최장 간격은 74.9ms | 고정 표지를 투명 WebP로 합치고 구독 위치를 옮겼다. 드래그 시작부터 종료 후 400ms까지 집계했다. [홈 미리보기 후속 작업](../DorotiLab/history/26/12/01/record-box-image-raster.md#홈-미리보기-첫-등장-후속-작업) |
| 12/01 곡선 | 같은 스크롤 좌표 재생 시 마지막 4 논리 픽셀 구간의 표지 경계 최대 이동 5.19 → 1.33 물리 픽셀 | 630px 상향 드래그의 위치 정밀도 측정이다. 스프링 종료 오차를 좁힌 실험은 정착 시간이 늘어 최종 빌드에서 제외했다. [정착 기록](../DorotiLab/history/26/12/01/carousel-settling.md) |
| 12/02 상세 표지·구독 | 980px/220ms 상향 플링 후 첫 600ms의 표시 간격 p95 33.3 → 8.3ms | 구독, 변환, 명암 그리기를 함께 변경했다. 최종 앱과 변경 전 엔진을 조합한 측정은 없다. [빠른 플링 기록](../DorotiLab/history/26/12/02/record-box-fast-release.md) · [단계별 요약](../DorotiLab/history/26/12/02/record-box-performance-summary.md) |

위 수치는 Doroti Android ARM64 Release의 단계별 전후 비교다. Urivf에서는 곡선 출력과 아래에 명시한 실패 조건·반복 횟수를 로컬에서 확인했다. 프레임 시간·기기 표시 간격·GPU 메모리는 후속 구현에서 측정한다.

## P0 · 공용 베지어 곡선의 계단식 출력

Urivf의 `Cubic.transformInternal`은 이분 탐색 중 x 오차가 `0.001`보다 작으면 같은 중간점에서 y를 반환한다. `Curves.easeIn`은 첫 중간점 `u = 0.5`에서 `x = 0.6575`, `y = 0.5`다. 현재 TypeScript 소스를 Node로 직접 호출하고, 같은 제어점을 독립적으로 이분 탐색한 결과는 다음과 같다. [Urivf 구현과 제어점](Urivf/src/framework/animation/curves.ts)

| 입력 x | 현재 Urivf 출력 | 참조 y |
| ---: | ---: | ---: |
| 0.6574 | 0.5 | 0.4998734234 |
| 0.6576 | 0.5 | 0.5001265880 |

1. Doroti처럼 해를 포함하는 구간을 유지한다. x 제어점이 단위 구간에 있고 기울기가 양수이면 제한된 횟수의 뉴턴 단계를 시도한다. 기울기가 평평하거나 다음 값이 구간 밖이면 이분 탐색한다. Doroti의 매개변수 허용 오차 `1e-9`를 출발점으로 삼고, Urivf 코드에 명시된 유한 반복 상한과 끝점·NaN 처리 계약을 보존한다. y의 오버슈트도 허용한다. [Doroti 구현](../DorotiLab/Doroti/src/Doroti.Framework.Animation/curves.cs) · [Urivf 구현](Urivf/src/framework/animation/curves.ts)
2. 베지어 매개변수에서 직접 만든 참조 `(x, y)` 쌍으로 정상 곡선, 인접 입력, 수평 기울기, 오버슈트, 양 끝과 `ThreePointCubic` 접합부를 검사한다. Doroti 회귀 입력에서 절대 y 오차 목표는 `1e-8` 미만이다. 위 두 입력의 출력 순서도 확인한다. [참조 입력과 판정식](../DorotiLab/Doroti/tests/Doroti.Scroll.Tests/ScrollContinuityRegression.cs)
3. 실제 소비 경로인 Cupertino 화면의 진입·역방향 전환과 시트에서 같은 진행률을 재생해 위치 연속성, 완료 시각, 콜백 순서를 확인한다. Material 캐러셀의 손을 뗀 뒤 스냅은 목표 항목을 반올림하고 `ScrollSpringSimulation`을 구동한다. 이 스냅의 목표와 허용 오차는 별개이며, 기존 동작을 회귀 기준으로 쓴다. [Cupertino 전환](packages/cupertino/src/route.ts) · [시트](packages/cupertino/src/sheet.ts) · [Material 스냅](packages/material/src/carousel.ts)

## P1 · 작은 테마 썸네일의 출력 크기

Testbed 3의 두 메뉴는 `themeImage(index, 40)`에서 `Image.asset`의 표시 폭만 지정한다. 여섯 PNG의 실제 폭은 372~500px다. 예를 들어 500×500 원본을 DPR 3에서 40 논리 픽셀로 표시하면 목표 폭은 120px다. 선택 시 팔레트를 추출하는 `selectImage`도 현재 같은 원본 `AssetImage`를 얻으므로, 썸네일 키를 분리하면 선택한 이미지에 두 크기가 함께 남을 수 있다. [메뉴와 선택 처리](sample/urivf-testbed-app-3/src/app.ts) · [원본 PNG](sample/urivf-testbed-app-3/assets/theme) · [팔레트 추출](packages/material/src/internal/color-scheme/image-provider-colors.ts)

1. 표시용 호출에만 기존 `cacheWidth`를 전달한다. 기본 후보는 `min(원본 폭, 64 × ceil(표시 폭 × 고정 배치 배율 × DPR / 64))`로, 위 예에서는 128px다. 한 축을 지정해 종횡비를 보존한다. 물리 폭을 계산했으면 `useLogicalCacheSize`를 끈다. 같은 자산의 해상도 교체에는 `gaplessPlayback`을 쓸 수 있다. 자산을 바꿀 때는 이전 그림을 이어 보이지 않게 한다. [Image 옵션과 교체](Urivf/src/framework/widgets/image.ts) · [ResizeImage 키와 크기 정책](Urivf/src/framework/painting/image-provider.ts)
2. `ResizeImageKey`는 공급자 키, 크기, 정책, 확대 허용 여부를 이미 포함한다. DPR·레이아웃 변경으로 물리 폭 구간이 바뀔 때 키를 갱신한다. 위치·불투명도·매 프레임의 기울기는 키에서 제외한다. 원근 표지가 있는 화면에서는 레이아웃상 최대 확대율을 한 번 반영한다. 팔레트 추출은 원래 입력과 색 결과를 기준으로 비교한다. [이미지 캐시](Urivf/src/framework/painting/image-cache.ts) · [Testbed 팔레트 요청](sample/urivf-testbed-app-3/src/image-palette.ts)
3. 현재 브라우저 서비스는 크기 지정 요청을 CanvasKit 코덱으로 전달한다. 이 경로는 원본 크기로 코덱 예산을 잡고 원본 프레임을 목표 크기의 `MakeSurface`에 그려 스냅숏을 만든다. 따라서 작은 반환 이미지가 최초 디코딩의 최대 비용 절감까지 보장하지 않는다. 별도 브라우저 WebP 경로도 크기 지정 없는 제한된 불투명 VP8을 대상으로 한다. 투명 WebP나 축소 요청에는 해당 경로의 이득을 전제할 수 없다. [서비스 연결](Urivf/sdk/src/backends/browser/services.ts) · [코덱과 크기 변환](Urivf/skia/packages/web/src/library.ts) · [WebP 조건](Urivf/skia/packages/web/src/webp-decode.ts)
4. 메뉴 첫 열기·재열기·이미지 선택·DPR 변경 후 복귀에서 출력 크기, 키별 디코드 횟수, `ImageCache.currentSizeBytes`, 코덱·임시 표면의 최대 바이트, 썸네일 가장자리와 선택 팔레트를 비교한다. 전체 비용이 줄면 샘플 변경을 채택한다. 원본 디코딩이 계속 병목이면 고정 메뉴용 소형 에셋과 지원 코덱의 목표 크기 디코딩을 후속 대안으로 비교한다. [캐시 계측](Urivf/src/framework/painting/image-cache.ts) · [코덱 자원 수명](Urivf/skia/packages/web/src/library.ts)

## 조건부 · 그룹 틴트와 Picture 캐시

**그룹 틴트.** `ColorFilterLayer`가 `SceneBuilder.pushColorFilter`를 호출하면 `saveLayer(null, paint)`을 기록한다. CanvasKit 일반 재생은 경계를 넘겨받지 못하면 그대로 `canvas.saveLayer(styled, null)`을 호출한다. 이는 Urivf가 자식 범위를 제공하지 않는다는 뜻이다. Skia가 실제로 할당한 크기는 별도 측정 대상이다. 단일 이미지의 tint는 이미지 paint에 붙고, Material Chip의 `srcATop`은 아바타 앞에 직접 그리는 명령이다. 두 경로는 그룹 표면 최적화의 대상에서 제외한다. [그룹 기록](Urivf/src/ui/scene.ts) · [CanvasKit 재생](Urivf/skia/packages/web/src/replay.ts) · [이미지 색 필터](Urivf/src/framework/rendering/image.ts) · [Chip 아바타](packages/material/src/internal/chip/chip-render.ts)

- 실제 그룹 사용 장면에서 클립이 자식보다 크고 표면 비용이 반복될 때 진행한다. 투명 영역의 알파를 보존하는 `ColorFilter.mode(…, 'srcATop')`부터 대상으로 삼는다. 이미지 목적 사각형·채움 도형의 보수적 경계를 구하고, 현재 변환과 실제 backing 배율로 투영한 뒤 AA 여유 2 물리 픽셀을 더해 기기 클립과 교차한다. 기기 좌표 경계를 로컬 좌표용 `saveLayer`에 바로 넘기면 변환이 중복된다. 로컬 경계는 Picture 수명에 묶고 기기 투영은 해당 프레임에서 계산한다. [Doroti 경계 계산](../DorotiLab/Doroti/src/Doroti.Skia.Rendering/SkiaSceneRenderer.TintBounds.cs) · [Urivf backing 배율](Urivf/skia/packages/web/src/surface.ts)
- 블러·그림자·무한 채우기·범위를 알 수 없는 자식·투영면을 지나는 원근과 배경을 읽는 하위 효과에는 기존 합성을 사용한다. 투명 이미지와 겹치는 테두리, 둥근 AA 경계, 중첩 클립, 회전·반전·원근을 기준 경로와 픽셀 비교한다. 같은 출력에서 표면 면적과 프레임 비용이 줄어야 채택한다. 별도 표면을 사용하는 배경 효과도 회귀 검사에 포함한다. [Urivf 배경 효과](Urivf/skia/packages/web/src/scene-effects.ts) · [CanvasKit 검사](Urivf/eng/check-web-canvaskit.mjs)

**Picture 캐시.** Urivf의 `FramePictureService`는 Picture와 자원을 보관하고 CanvasKit은 일반 프레임용 `SkPicture`를 컴파일해 다시 그린다. `Picture.toImage`용 명시적 래스터화는 별도 경로다. Doroti에서 수정한 것은 짧은 Picture를 **픽셀 텍스처로 저장할지** 결정하는 규칙이다. Urivf의 명령 캐시 입장 조건을 그 규칙으로 바꾸면 서로 다른 비용을 최적화하게 된다. `drawImageRect`의 중간 필터 품질은 이미 선형 필터와 선형 밉맵을 요청한다. [프레임 Picture 수명](Urivf/src/hosting/pictures.ts) · [CanvasKit 컴파일과 래스터화](Urivf/skia/packages/web/src/library.ts) · [이미지 샘플링](Urivf/skia/packages/web/src/replay.ts)

- 재사용 중인 Picture의 **재생**이 병목인 장면을 확보하면 픽셀 캐시를 비교한다. Doroti의 판정은 실제 샘플링하는 소스 사각형의 어느 한 변이 변환 후 목적 변의 물리 길이보다 두 배를 초과하는지 본다. 예를 들어 300px를 100dp에 실제 배율 3으로 그리면 300px 대 300px다. 회전·반전·비균일 배율·Picture 내부 변환을 포함하고 원근 애니메이션은 직접 샘플링한다. 히트율, 재생 시간, 추가 텍스처 바이트를 함께 보고, 이미지 교체·Picture 폐기·배율 변경·컨텍스트 복구 후 오래된 픽셀이 재사용되지 않는지 확인한다. [Doroti 판정식](../DorotiLab/Doroti/src/Doroti.Skia.Rendering/SkiaSceneRenderer.cs) · [Urivf 표면](Urivf/skia/packages/web/src/surface.ts)

## 화면별 · 고정 미리보기와 빠른 플링

- **홈.** 여러 이미지의 상대 위치·명암이 고정되고 바깥 카드만 움직이는 화면이면 공통 배치 함수로 투명 미리보기 한 장을 미리 생성한다. 선택 알림은 배경과 조작부에서 받고, 에셋·배치·테마가 픽셀을 바꾸는 조건을 생성 기준에 포함한다. 실시간 내용, 입력 대상, 접근성 의미를 갖는 개별 위젯은 그대로 둔다. Urivf Testbed 3의 텍스트 캐러셀에는 합칠 앨범 표지가 없다. [Doroti 생성 도구](../DorotiLab/samples/DorotiCarouselApp/tools/RecordPreview/Program.cs) · [Testbed 캐러셀](sample/urivf-testbed-app-3/src/components.ts)
- **상세.** Urivf Demo는 이미 그룹 위젯을 재사용하고 카드별 `ListenableBuilder`로 갱신한다. 중첩 이미지 화면을 만들 때는 제약·DPR·데이터 변경에서 표지와 사전 로드를 갱신하고, 선택 알림은 번호·버튼에서 받는다. 스크롤 중에는 정적 표지를 `ListenableBuilder.child`로 넘겨 위치·크기·기울기만 갱신한다. 선택 변경 횟수와 표지 build·디코드 횟수를 함께 세어 중복 작업을 찾는다. [Demo 갤러리](sample/urivf-demo-app/src/components.ts) · [재사용 가능한 child](Urivf/src/framework/widgets/listenable-builder.ts) · [스크롤 중 이미지 로드 정책](Urivf/src/framework/widgets/scroll-aware-image-provider.ts)
- **표지 그리기.** 같은 중심을 쓰는 이동·확대·원근 회전은 원래 곱셈 순서를 보존해 하나의 `Transform`으로 표현할 수 있다. 완전히 불투명한 표지와 그 위의 테두리가 같은 둥근 윤곽이면 전경 틴트를 한 번 그린다. 투명한 구멍이나 반투명 자식이 있는 그룹에는 이 치환을 적용하지 않는다. 경계 픽셀·겹침 순서·탭 좌표·선택 상태를 확인한다. Material 캐러셀의 fixed/weighted 슬리버와 기존 스냅을 유지하며, 별도 효과 API는 기존 `work.md` 10번의 도입 조건을 따른다. [Doroti 상세 변환](../DorotiLab/samples/DorotiCarouselApp/src/Views/Components/CarouselArtwork.cs) · [Urivf Transform](Urivf/src/framework/widgets/basic.ts) · [Material 캐러셀](packages/material/src/carousel.ts) · [기존 계획](work.md)

## Urivf 자체 개선 후보

### P0 · 이미지 요청이 실패한 직후 재시도하면 새 캐시 항목이 사라진다

`ImageProvider.resolveStreamForKey`는 오류가 난 프레임의 다음 콜백에 `cache.evict(key)`를 예약한다. 그 사이 앱이 명시적으로 같은 키를 비우고 재시도하면 콜백이 새 요청까지 지운다. 실제 공급자·캐시에 프레임 콜백을 수동 진행하는 시계를 연결해 **실패 → 명시적 evict → 같은 키 재요청 → 이전 콜백 실행** 순서로 확인했다. 새 요청의 `pending`이 `true`에서 `false`로 바뀌었다. 이후 추가 구독자가 같은 로드를 공유할 기회를 잃는다. [오류 정리 예약](Urivf/src/framework/painting/image-provider.ts) · [캐시 수명](Urivf/src/framework/painting/image-cache.ts) · [Demo 재시도](sample/urivf-demo-app/src/image-demo.ts)

오류가 난 `ImageStreamCompleter`를 예약 시점에 캡처하고, 정리 시에는 같은 키의 pending·live·keepAlive 중 그 객체에 속한 항목만 제거한다. 사용자가 명시적으로 호출하는 `evict`의 의미는 유지한다. **완료 기준**은 이전 콜백 뒤에도 새 요청이 pending으로 남고, 세 번째 구독자가 같은 completer를 받으며, 성공·재실패·화면 종료에서 각 핸들이 한 번씩 해제되는 것이다.

### P0 · 가늘고 긴 이미지에서 팔레트 추출이 실패한다

`scaledPixels`는 긴 변을 112px로 축소한 뒤 두 축을 버림한다. 2048×8 유효 이미지 핸들로 실제 팔레트 경로를 호출하니 `Picture.toImage(112, 0)`에서 `image-pixel-budget` 오류가 발생했다. 짧은 변이 1px 미만이 된 것이 원인이며, 네이티브 래스터 호출 전에 실패한다. 출력 표면의 각 축을 기존 방식으로 버린 뒤 최소 1px로 제한한다. 그리기 목적 사각형도 1px 미만인 축만 넓혀 첫 픽셀을 채운다. 일반 사진의 소수점 샘플링 좌표는 보존한다. **완료 기준**은 2048×8과 8×2048이 각각 112×1과 1×112의 채워진 샘플에서 seed를 생성하고, 1×1 및 기존 일반 사진의 색상 역할 값이 유지되는 것이다. [팔레트 축소](packages/material/src/internal/color-scheme/image-provider-colors.ts) · [래스터 요청](Urivf/src/hosting/rasterization.ts) · [크기 계약](Urivf/src/hosting/images.ts)

### P1 · 여러 슬리버를 순회할 때 이미 연결된 이웃을 사용한다

`RenderViewportBase.layoutChildSequence`는 다음 슬리버로 갈 때마다 `childAfter` 또는 `childBefore`를 부른다. 두 함수 모두 `children.indexOf(child)`로 처음부터 찾는다. 현재 소스의 실제 뷰포트에 슬리버 24개를 넣어 정방향으로 한 번 순회했을 때 `indexOf`는 24회 호출됐고 검색 위치 수의 합은 300이었다. 각 결과는 이미 유지 중인 `parentData.nextSibling`과 일치했다. Demo의 Text Selection 화면은 예제마다 `SliverToBoxAdapter`를 두므로 이 경로를 사용한다. [뷰포트 순회와 링크 동기화](Urivf/src/framework/rendering/viewport.ts) · [슬리버 부모 데이터](Urivf/src/framework/rendering/sliver.ts) · [Demo 화면](sample/urivf-demo-app/src/text-selection-screen.ts)

현재 부모에 속하는지 확인한 뒤 기본 뷰포트와 shrink-wrap 뷰포트가 각각 관리하는 물리·논리 형제 링크를 읽는다. 다른 부모 데이터 형식을 사용하는 확장에는 기존 탐색 경로를 제공한다. 첫 변경에서는 삽입·이동·제거 뒤의 링크 동기화를 유지한다. **완료 기준**은 양방향 전체 순회의 배열 검색 0회, 가운데 `center`의 앞뒤 배치와 재정렬 후 순서 일치, Demo 스크롤 중 선택·히트 테스트·시맨틱스 순서 유지다.

### P1 · 라이트·다크 팔레트가 같은 사진을 두 번 래스터화한다

Demo는 라이트·다크 `ColorScheme.fromImageProvider`를 순차 호출하고 Testbed 3은 두 호출을 `Promise.all`로 시작한다. 두 경우 모두 한 번의 추출 버튼 동작에서 같은 공급자에 대해 `PictureRecorder → toImage → toByteData → materialImageSeed`가 두 번 실행될 수 있다. 원본 디코딩을 캐시해도 각 추출이 새 Picture를 만들며, 명시적 래스터 캐시는 recording 객체와 픽셀 크기로 식별한다. 밝기는 seed가 결정된 뒤 `fromSeed`에서 사용한다. [Demo 호출](sample/urivf-demo-app/src/image-demo.ts) · [Testbed 호출](sample/urivf-testbed-app-3/src/component-image.ts) · [Material 색상 생성](packages/material/src/color-scheme.ts) · [래스터 캐시 키](Urivf/src/hosting/bitmap-cache.ts)

한 추출 동작에서 원본 프레임의 seed를 한 번 얻고 양쪽 밝기의 `fromSeed`를 각각 호출한다. 단일 팔레트를 요청하는 기존 API는 같은 추출 로직을 사용한다. **완료 기준**은 정지 사진 한 장에서 래스터·픽셀 읽기·양자화가 각각 2회에서 1회가 되고 두 팔레트의 모든 역할 색상이 일치하는 것이다. 애니메이션 이미지는 같은 프레임에서 두 팔레트를 만들고, 추출 중 선택 전환·화면 폐기 시 이전 결과가 표시되지 않는지도 확인한다. [샘플링과 수명](packages/material/src/internal/color-scheme/image-provider-colors.ts) · [양자화와 seed 선택](packages/material/src/internal/color-scheme/image-colors.ts)

### P1 · 두 구간 곡선의 중간 객체 생성을 줄인다

`ThreePointCubic.transformInternal`은 내부 입력마다 구간 제어점을 정규화하고 `new Cubic`을 만든다. `fastEaseInToSlowEaseOut`에 내부 입력 4개와 양 끝값을 넣었을 때 내부 `Cubic` 4개에 대해 필드 보호용 `Object.defineProperty`가 합계 16회 호출됐다. P0 정밀도 변경과 같은 역산 함수를 사용하되, 표준 불변 제어점에서는 구간 계수를 재사용하거나 숫자로 직접 전달해 중간 객체를 없앤다. 사용자 정의 `Offset`의 getter가 호출 시점에 값을 정하는 경우도 고려한다. **완료 기준**은 같은 역산 구현에서 출력·끝점·접합부·예외 처리가 일치하고 타이밍 샘플당 임시 `Cubic` 생성이 0개인 것이다. [두 구간 곡선](Urivf/src/framework/animation/curves.ts) · [필드 보호](Urivf/src/ui/value-math.ts) · [Cupertino 사용처](packages/cupertino/src/route.ts)

### P2 · 중첩된 CanvasKit 효과에서 같은 자식 Paint를 여러 번 준비한다

`WebSkiaReplay.draw`는 명령 전체의 styled Paint를 먼저 준비한다. 필터가 자식 표면을 요청하면 같은 범위를 `commands.slice`로 잘라 재귀적으로 `draw`하며 내부 Paint를 다시 준비한다. 16×16 CanvasKit CPU 표면에 사각형 하나를 그려 자식 Paint의 `configurePaint` 호출을 셌다. 효과가 0·1·2겹일 때 각각 1·2·3회였다. 이는 픽셀을 그린 횟수와 별개인 준비 비용이다. [명령 준비와 재생](Urivf/skia/packages/web/src/replay.ts) · [자식 표면 생성](Urivf/skia/packages/web/src/scene-effects.ts)

같은 최상위 재생 안에서는 절대 명령 인덱스 범위와 이미 준비된 Paint·리소스 참조를 전달하는 방안을 비교한다. 자식 표면의 변환·클립·별도 저장 스택과 리소스의 사전 유효성 검사는 보존한다. **완료 기준**은 같은 사각형 Paint 준비가 각 깊이에서 1회이고, 중첩 효과·대체 그리기·오류 처리에서 출력 픽셀과 네이티브 객체 해제 수가 맞는 것이다. Testbed 장면에서 제출 비용도 비교해 채택한다. [Testbed 효과 화면](sample/urivf-testbed-app-3/src/scene-effects.ts) · [CanvasKit 회귀 검사](Urivf/eng/check-web-canvaskit.mjs)

### P2 · 이미지 캐시에서 없는 키를 찾을 때 전체 항목을 비교한다

`ImageCache.key`는 pending, keepAlive, live 맵을 순회하며 저장된 키의 `equals`를 호출한다. `ScrollAwareImageProvider`도 미스·지연 로드를 판정할 때 이 조회를 사용한다. 24개 요청이 pending과 live에 함께 있는 상태에서 존재하지 않는 키 하나를 조회하니 `equals`가 48회 호출됐다. 여섯 장짜리 테마 메뉴의 영향은 따로 측정해야 한다. [캐시 조회](Urivf/src/framework/painting/image-cache.ts) · [플링 중 조회](Urivf/src/framework/widgets/scroll-aware-image-provider.ts)

캐시가 큰 장면에서 조회 비용이 보이면 안정된 내장 키에 한정해 원래 저장 키를 찾는 색인을 비교한다. 충돌 시 저장 키의 `equals` 방향, 사용자 정의 키의 동등성, LRU 순서, 세 맵의 수명은 유지한다. 같은 키를 여러 맵이 참조할 때 마지막 참조가 사라져야 색인에서도 빠진다. **완료 기준**은 동등한 별도 키로 같은 completer를 얻고, 해시 충돌·`clear`·live만 남은 상태·evict 뒤에도 결과와 해제 횟수가 일치하며, 큰 캐시의 히트·미스 비용이 줄어드는 것이다. [키 동등성과 해시](Urivf/src/framework/painting/value-equality.ts) · [이미지 공급자 키](Urivf/src/framework/painting/image-provider.ts)

## 후속 구현의 검증 순서

1. P0 두 오류는 위의 재현 순서로 수정 전 실패와 수정 후 정상 동작을 확인한다. 곡선 정밀도는 독립 변경으로 검증하고, 같은 진행률에서 마지막 이동량·최종 위치·정착 시각을 기록한다. 이후 P1은 슬리버 탐색 횟수, 팔레트 추출 횟수, 곡선 객체 생성 수, 썸네일 메뉴 비용을 각각 비교한다. P2는 대표 장면에서 비용을 계측한 뒤 착수한다.
2. 공용 재생 경로를 변경한다면 같은 장면을 direct, worker-transfer, worker-shared에서 비교한다. DPR 1과 3, 컨텍스트 손실·복구에서 픽셀과 자원 회수를 확인한다. 테스트별 제한 시간은 20분이다. [렌더 모드 검사](Urivf/eng/check-web-renderers.mjs) · [저장소 지침](.github/copilot-instructions.md)
3. 표시 성능은 같은 Galaxy ARM64 Release 기기·배율·주사율·렌더 모드와 동일 입력으로 전후를 비교하고 설치 빌드 ID를 기록한다. 첫 진입, 재진입, 드래그 중, 손을 뗀 뒤 첫 600ms를 따로 집계한다. 앱 레이어의 표시 간격 수·p95·최장값과 build/디코드/표면 비용을 함께 기록한다. 경계 이동용 화면 녹화는 성능 측정과 별도로 수집한다. 기존 Demo 계측의 기기 시계·표시 시각 매칭을 재사용하되, Testbed 장면은 해당 앱·레이어에 맞춰 연결한다. [Android 표시 구간 계측](sample/urivf-demo-app/eng/check-android-scroll.mjs)

## 구현 및 검증 결과

**구현과 로컬 검증 완료 · Galaxy ARM64 Release 표시 검증 대기.**

| 항목 | 결과 |
| --- | --- |
| 베지어 역산과 전환 | `easeIn(0.6574)`와 `easeIn(0.6576)`이 각각 `0.4998734234`, `0.5001265887`로 구분된다. Doroti 참조 입력의 절대 오차는 모두 `1e-8` 미만이다. `ThreePointCubic`의 중간 `Cubic` 생성은 0회이며 사용자 정의 `Offset`은 호출 시 값을 읽는다. [곡선 검사](Urivf/eng/check-scroll-continuity.mjs) |
| Cupertino와 Material 동작 | Navigator에서 페이지와 시트를 왕복시켰다. 1ms 간격의 마지막 표본에서 500ms에 끝 위치에 도달했고, 다음 501ms 틱에 완료 상태가 전달됐다. 동일 진행률의 마지막 5ms에서 최대 이동은 DPR 3 기준 페이지 0.077→0.058px, 시트 0.142→0.107px였다. Material fixed·weighted 캐러셀은 242dp에서 시작한 세 속도 사례에서 200·300·200dp로 스냅했다. 거리 허용 오차는 DPR 3에서 `1/3`dp였다. [Cupertino 전환 검사](packages/cupertino/test/route-transitions.test.mjs) |
| 이미지 재시도 | 실패 후 명시적 evict와 재요청을 수행하고 이전 프레임 콜백을 실행해도 새 요청이 pending에 남는다. 세 번째 구독자가 새 요청을 공유했다. 성공·재실패·종료 후 각 이미지와 completer 핸들의 반환 횟수를 확인했다. [캐시 검사](Urivf/eng/check-image-cache.mjs) |
| 이미지 팔레트 | 2048×8, 8×2048, 1×1의 샘플을 각각 112×1, 1×112, 1×1로 채웠다. 사진 한 장에서 두 팔레트의 래스터화·픽셀 읽기·seed 계산을 각각 한 번 수행한다. 일반 사진의 라이트·다크 역할 색상은 기준 빌드와 모두 일치했고 두 프레임을 내보내는 공급자는 첫 프레임으로 두 팔레트를 계산했다. [팔레트 검사](packages/material/eng/check-image-colors.mjs) |
| 슬리버 | 일반·shrink-wrap 뷰포트의 24개 슬리버 양방향 순회에서 배열 검색은 48→0회였다. 가운데 `center`의 앞뒤 배치와 삽입·이동·삭제 후 순서, 히트 테스트와 시맨틱스 순서를 검사했다. Demo Web의 텍스트 선택 검사도 통과했다. [뷰포트 검사](Urivf/eng/check-scroll-continuity.mjs) · [Demo 검사](sample/urivf-demo-app/eng/check-text-selection.mjs) |
| 테마 썸네일 | Testbed 3의 팝업과 넓은 화면 설정에 64px 단위의 물리 폭을 적용했다. 실제 PNG 여섯 장을 CanvasKit CPU 경로에서 열었을 때 DPR 3의 출력은 128×128, 캐시 사용량은 5,179,312→393,216바이트였다. 원본 코덱의 최대 예산은 5,179,312바이트로 같았고 임시 축소 표면 한 장의 최대 크기는 1,000,000→65,536바이트였다. 첫 열기 디코드 여섯 건, 재열기 추가 0건, 선택용 원본 추가 한 건, DPR 1 전환 추가 여섯 건, DPR 3 복귀 추가 0건을 확인했다. 둥근 썸네일 모서리의 알파는 전후 동일했다. [테마 메뉴](sample/urivf-testbed-app-3/src/app.ts) |
| CanvasKit 중첩 효과 | 최상위 재생이 준비한 Paint와 리소스를 자식 표면이 공유한다. 효과 0·1·2겹에서 같은 자식 Paint 준비가 1·2·3회에서 각각 1회가 됐다. Testbed 줄무늬와 SkSL을 사용한 CPU 재생·flush의 20개 대응 표본 중앙값은 1겹에서 6.96→6.49ms, 2겹에서 10.17→10.06ms였다. 각 깊이의 전후 픽셀이 일치했고 대체 렌더와 오류 종료의 Paint 해제 횟수도 일치했다. [CanvasKit 검사](Urivf/eng/check-web-canvaskit.mjs) |
| 이미지 캐시 조회 | 공급자에서 생성한 불변 자산 키와 해당 리사이즈 키를 자산명으로 색인했다. 동명 충돌과 사용자 정의 `equals`를 검사했고, LRU·`clear`·live 단독 상태와 정리를 확인했다. 256개 자산의 히트·미스 비교 횟수는 256·512회에서 1·0회로 줄었다. 여섯 장 장면에서는 조회 시간 차이가 작았다. [캐시 검사](Urivf/eng/check-image-cache.mjs) |

- Testbed 3 Web `bcfffbd025f0`와 Demo Web `0ec5a7130414`를 빌드했고 두 샘플의 타입 검사를 통과했다. Testbed 3의 팝업 첫 열기·재열기·선택·DPR 전환·복귀와 넓은 화면 설정에서 이미지 선택을 확인했다. Image demo에서 로컬 사진의 두 팔레트를 표시했고, 원격 응답을 지연시킨 뒤 이미지 소스를 바꾸거나 화면을 닫으면 이전 팔레트가 표시되지 않았다. DPR 1·3의 direct, worker-transfer, worker-shared에서 중첩 효과 영역의 픽셀이 일치했다. 컨텍스트 복구 후 새 프레임의 픽셀과 제출 프레임의 완료·폐기 집계를 확인했다.
- 확대 Node 검사 37개 중 34개가 통과했다. `refresh.test.mjs`의 보이지 않는 인디케이터와 `segmented-control.test.mjs`의 페인트 모의 객체 관련 세 실패는 변경한 Core 파일을 `b87b4e1` 버전으로 실행했을 때도 재현됐다.
- 현재 샘플에서 그룹 `srcATop` 표면 축소를 채택할 장면과 Picture 재생이 병목인 장면은 확인되지 않았다. 고정 표지 미리보기와 상세 표지 최적화는 해당 구성의 화면이 생길 때 적용한다.

### Android 실기기 계측 준비

| 비교용 빌드 | 기준 프런트엔드 ID | 변경 프런트엔드 ID |
| --- | --- | --- |
| Testbed 3 테마·목록 | [`44a5fb712c45`](sample/urivf-testbed-app-3/.urivf/tauri/testbed3-arm64-benchmark-baseline.apk) | [`20b117ef72f6`](sample/urivf-testbed-app-3/.urivf/tauri/testbed3-arm64-benchmark-release.apk) |
| Testbed 2 Cupertino 전환 | [`da730d46aa44`](sample/urivf-testbed-app-2/.urivf/tauri/testbed2-arm64-boundary-baseline.apk) | [`2b35a670103c`](sample/urivf-testbed-app-2/.urivf/tauri/testbed2-arm64-boundary-release.apk) |

- 각 앱의 `b87b4e1` 기준본과 변경본에 같은 WebView DevTools 옵션을 적용했다. Testbed 3 기준본에는 변경본과 동일한 프레임 계측 훅을 추가했다. APK 네 개의 ARM64 Release 매니페스트, v2·v3 서명, 내장 빌드 ID를 확인했다. Testbed 3의 일반 Release AAB도 빌드했다. [Testbed 3 계측 훅](sample/urivf-testbed-app-3/src/app-surface.tsx)
- Testbed 3의 `--testbed-theme` 모드는 테마 메뉴를 처음 열고 닫은 뒤 다시 연다. 메뉴를 닫은 상태에서 Components 목록에 220ms 플링을 입력한다. Android 터치 시계로 입력과 표시 시각을 맞추고 앱 레이어의 표시 간격을 플링 중과 손을 뗀 뒤 600ms로 집계한다. 앱 빌드 ID, 모델, ABI, 표시 크기, 밀도, DPR, 주사 주기와 렌더 경로도 함께 기록한다. [Android 검사](sample/urivf-demo-app/eng/check-android-scroll.mjs) · [입력 경로](sample/urivf-demo-app/eng/android-testbed-theme.mjs)
- 주 측정은 `ANDROID_SERIAL`과 `URIVF_TRACE_PROCESSOR`를 지정하고 `node sample/urivf-demo-app/eng/check-android-scroll.mjs --testbed-theme --timeline`으로 실행한다. 비용은 같은 입력으로 `--cpu`를 추가한 별도 실행에서 수집한다. build·layout·paint·재생·제출 시간과 코덱·표면 이벤트를 기록하며, 드라이버가 제공하는 앱 프로세스 GPU 메모리 표본으로 시작값과 최대값을 집계한다. 두 쿼리를 Windows Perfetto 59.1에서 확인했다. [Trace Processor 배포](https://get.perfetto.dev/trace_processor) · [GPU 메모리 이벤트](https://perfetto.dev/docs/data-sources/gpu#gpu-memory)
- 실제 Testbed 3 Web 계측 빌드 `931a97eec955`에서 메뉴 첫 열기·재열기와 Components 플링을 실행했다. 첫 열기에 128×128 썸네일 표면 6개가 잡혔고 이후 두 구간의 추가 썸네일 표면은 0개였다. 입력 종료 뒤 600ms에 해당하는 CPU 표본이 따로 집계되는 것도 확인했다.
- Cupertino 경계 영상은 Testbed 2의 Cupertino 탐색 화면에서 `Open named route` 진입·복귀와 `Open Cupertino sheet` 진입·드래그 닫기를 같은 입력으로 녹화한다. 플링 표시 간격 계측과 분리한 실행에서 경계 좌표를 비교한다. [실제 페이지와 시트](sample/urivf-testbed-app-2/src/cupertino-gallery.ts) · [기존 탐색 검증](sample/urivf-testbed-app-2/eng/check-w11-design-demos.mjs)
- ADB에서 Galaxy S25가 확인되면 기준·변경 APK를 순서대로 실행하고 같은 표시 설정과 입력으로 결과를 대조한다. Galaxy의 빌드 실행, 표시 간격, GPU 비용 및 경계 영상은 기기 연결을 기다리고 있다.
