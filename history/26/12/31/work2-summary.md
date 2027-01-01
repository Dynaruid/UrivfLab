# femtovg를 palettev로 교체하고 WebGPU 파이프라인 예열

원문 `work2.md` · 2026-12-31 작성, 2027-01-01 구현·검증 (KST) · 검토 기준 `2d0eb5b` · 원문 조회 `git show 47b7831:work2.md`

femtovg 0.29.1(`117d34e`)을 출처와 라이선스 고지와 함께 `packages/palettev`로 가져와 기존 Urivf 렌더러의 경로 의존성으로 연결했다. 동일 엔진을 `@urivf/palettev-web`으로 전환하고 프로필을 `palettev-webgpu`, `palettev-webgl2`로 바꿨다. 옛 프로필 이름의 별칭은 없고 로더는 옛 저널 저장 키를 정리한다. **w1~w4를 마쳤고 w5는 Galaxy S25 비교 측정이 남았다.** 전환은 SDK 0.22.0 커밋 `47b7831`에 포함됐다.

## 파이프라인 예열

- 그리기 파이프라인을 `PipelineKind` 25종과 `PipelineOptions`로 나눴다. WebGPU 렌더러는 화면 형식마다 기본 25개와 고른 변형 62개를 요청한다. 표면당 요청은 캡처·합성·기본 효과를 포함해 96개이며, Shallow Water는 앱 효과까지 101개다.
- 기본 저널 63개와 수동 기록 명령을 없앴다. JS 로더가 `createRenderPipelineAsync`로 선언을 컴파일하고 준비된 파이프라인 객체를 그리기에 제공한다. 앱 효과는 등록할 때 예열을 요청한다. 실행 중 저널은 `unseen`과 `late`를 기록해 재방문에서 먼저 예열한다. `RenderTelemetry.pipelines`는 `declared`, `ahead`, `late`, `unseen`을 보고한다.
- 프레임 준비와 예열을 겹치고 같은 셰이더의 첫 파이프라인을 먼저 컴파일한다. 제출할 프레임이 필요로 하는 선언의 앞 41개가 준비 중이면 제출을 보류한다. 이 계약을 반영해 엔진 ABI를 9에서 10으로 올렸다.
- WebGL2 예열은 적용을 철회했다. wgpu 31에서 예열하면 첫 그리기 전에 GL 프로그램을 90개 링크했다. 기존 시점에 링크하는 Cupertino 2는 첫 그리기까지 13개였다.

[palettev 포크 출처와 수정 범위](../../../../packages/palettev/README.md)

## 2027-01-01 측정

Windows 11, Radeon 780M, Chromium 156, 165 Hz에서 직전 커밋 `d672094`와 비교했다. 표는 콘텐츠가 있는 첫 GPU 프레임까지의 시간이며, 각 값은 3회 중앙값이다. 첫 방문은 저장소와 셰이더 캐시를 비웠다.

| 샘플 | 첫 방문 | 재방문 | 첫 방문의 첫 화면에서 프레임 내 생성 |
| --- | ---: | ---: | ---: |
| Cupertino 2 | 1,122 → 1,009 ms | 714 → 733 ms | 13 → 0회 |
| Testbed 3 | 1,232 → 977 ms | 849 → 861 ms | 10 → 0회 |
| Backdrop Opacity | 1,140 → 799 ms | 582 → 604 ms | 10 → 0회 |
| Shallow Water | 1,267 → 1,073 ms | 725 → 779 ms | 24 → 0회 |

- 네 샘플의 첫 화면은 재방문에서도 프레임 내 생성 0회였다. 화면을 둘러보는 동안 `unseen`은 0회였고 Testbed 3에서 런타임에 여는 플랫폼 뷰 전경 표면은 두 방문 모두 `late` 1회였다. GPU 검증 오류는 0건이었다.
- Windows WebView2(Edge 159)의 Cupertino 2 패키지는 첫 GPU 프레임 413 ms, 여섯 탭의 프레임 내 생성 0회였다. Firefox 159에서는 네 샘플 첫 화면의 프레임 내 생성 0회를 확인했다. 두 환경에서 WebGPU 예열을 활성화했다.
- `npm test`, 린트·형식 검사, 엔진 Rust 테스트 164개, palettev Rust 라이브러리 테스트 324개와 브라우저 앱·표면·Ganesh 비교 검사를 통과했다. WGSL 수정 뒤 일반 SDK·샘플 빌드만으로 Cupertino 2 첫 화면의 프레임 내 생성이 0회인 것도 확인했다.

## 남은 검증

- Galaxy S25의 잠금으로 첫 GPU 프레임과 Cupertino 2 여섯 탭의 첫 진입 손실을 비교하지 못했다. 당시 기준 APK와 측정 스크립트를 준비했고, 예열 변경을 반영한 비교용 APK는 다시 빌드해야 한다. [이전 Galaxy S25 측정](../29/work6a-summary.md)
- Android Firefox와 macOS·Linux Chromium은 예열이 활성화되지만 미검증이다. Safari와 그 밖의 브라우저는 당시 예열 비활성 상태였다.
