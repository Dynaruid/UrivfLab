# Urivf Taffy 레이아웃 엔진 이관과 Android 스크롤 개선

원문 `work.md` · 2026-12-05 작성, 12-06 Android 후속 측정, 12-07 갱신 (KST) · 설계 검토 기준 `4a3c688` · 원문 조회 `git show 121dd08:work.md`

**T1~T7 구현·배포 확인 완료. 기존 TypeScript 대비 종합 성능 기준 미달. macOS·iOS 앱 링크와 실행 미검증.**

## 제품 경로와 이관 범위

- 공통 Rust 엔진 `urivf-taffy`를 Web에서는 `taffy.wasm`으로 제공하고, 네이티브에서는 Tauri 앱 바이너리에 링크했다. WebView는 창 권한이 적용된 SDK 내장 명령을 `invoke`로 호출한다. 하나의 Rust 계약에서 TS·Rust 코덱과 타깃별 어댑터를 생성한다. 리틀엔디언 바이너리 패킷은 길이·버전·세대를 검사하고 `f64`의 `+Infinity`를 보존한다. 기존 Flex 서비스와 공개 엔트리를 제거하고 저장소의 호출부를 함께 갱신했다. [엔진과 바인딩](../../../../Urivf/engine/README.md#taffy-layout)
- T1에서 Wrap의 실제 배치와 dry 질의를 연결했다. T2~T3에서 뷰별 지속 트리·변경분·재배치 경계와 Box·Flex·Stack·Table·Flow를 이관했다. 자식 측정과 사용자 delegate는 프런트엔드에서 호출 순서대로 실행하며, 새 계산은 `await`하고 게시된 크기와 좌표는 동기로 읽는다. 늦은 응답을 폐기하고 완료된 배치의 좌표를 paint·hit test·semantics·IME에서 읽는다. [레이아웃 세션과 사용자 delegate](../../../../Urivf/sdk/README.md#layout-sessions-and-custom-delegates)
- T4는 CanvasKit 문단·편집, 이미지·플랫폼 뷰의 측정을 연결했다. T5는 뷰포트·Sliver·Grid·가변 높이 섹션·2차원 범위 계산과 기존 자식 생성·회수 순서를 연결했다. T6은 Core·Material·Cupertino의 전용 배치 정책을 이관했다. 날짜 선택기의 일·연도 배치와 Dart→TS 생성기가 같은 `calendar_grid`를 사용한다. T7은 설치 SDK와 타깃별 빌드에서 엔진과 계약을 확인했다. [Rust 명령 계약](../../../../Urivf/engine/taffy/src/urivf_commands.rs)

## 당시 배포본 검증

| 환경 | 확인 결과 |
| --- | --- |
| Web Release | Testbed 2 `435f46e8`와 Testbed 3 `2cb895ef`. 설치 Core·WASM·Rust 공급본의 계약 버전 `961033085`, WASM 568,969바이트, 구형 Flex 진입점의 `ERR_PACKAGE_PATH_NOT_EXPORTED`를 확인했다. |
| Windows x64 Release | WebView2에서 Mixed Scroll과 폭 1200→375, 뷰 간 노드 재등록, Flex와 비동기 delegate 순서를 확인했다. 호스트의 viewport 응답 64바이트가 WASM 응답과 일치했고 Taffy WASM 로드는 0회였다. |
| Linux x64 Release | WSL에서 빌드한 설치 패키지를 Xvfb·WebKitGTK로 실행했다. 첫 화면의 Taffy 호스트 호출 236건과 첫 트리 요청·응답 284/108바이트를 확인했다. |
| Android x86_64 Release | Pixel 5 API 33 에뮬레이터에서 두 Testbed APK를 실행했다. APK의 Taffy WASM은 0개였다. 한글 조합을 확정한 뒤 폭을 281→249로 줄여도 포커스와 커서 위치 5가 유지됐다. |
| macOS·iOS ARM64 | Rust 엔진 `cargo check` 통과. Apple SDK·Xcode가 필요한 앱 링크와 실행은 미검증 상태였다. |

최종 배포 확인 단계의 바인딩 재생성·일치 검사와 Node 회귀 테스트 89개, Rust 패킷 통합 테스트 2개가 통과했다. Testbed 2의 샘플과 전용 스크롤 측정 스크립트는 `670f036`에서 조회할 수 있다.

## 기존 TypeScript와의 성능 비교

같은 콘텐츠·폰트·직접 렌더링 경로에서 장면마다 폭을 8회 바꿨다. Web과 Android 에뮬레이터 모두 네 장면의 layout p95가 늘었다. Android의 네 장면 모두 Taffy에서 8/8회 배치 예산을 초과했다. [Web 측정 도구](../../../../Urivf/tests/taffy-scenes.mjs) · [Android 측정 도구](../../../../Urivf/tests/taffy-android-scene.mjs)

| 장면 | Web layout p95, TS → Taffy | Android layout p95, TS → Taffy | Android IPC 횟수 (8회 합계) |
| --- | ---: | ---: | ---: |
| Gallery | 6.38 → 13.53ms | 23.0 → 487.6ms | 57 |
| Mixed Scroll | 6.21 → 23.22ms | 35.5 → 327.4ms | 62 |
| Grid | 8.36 → 19.94ms | 21.1 → 190.7ms | 130 |
| 버튼 Wrap | 13.63 → 27.19ms | 43.9 → 428.4ms | 89 |

Android 네 장면의 호스트 왕복 합계는 장면당 307.3~723.5ms였다. 별도 추적에서 Rust 계산은 5.54~14.4ms, WebView의 Box 결과 반영은 79.1~142ms였다. Testbed 2에서 문서 시작부터 첫 프레임 관측까지 Web은 1,013.06→1,035.88ms, Android는 2,725.1→5,904.7ms였다.

## Android 스크롤 후속 작업

- 프레임 대기 중 포인터 입력은 마지막 게시 좌표로 처리하고, 유효한 완성 장면은 렌더러가 받을 수 있을 때 즉시 제출했다. `scroll_plan`에 첫 Sliver 제약을 묶고 섹션 순위·앵커와 패딩·목록 계산을 통합했다. 입력 직후 선행 계산과 Gallery의 유휴 위젯 준비를 연결했다. Galaxy S25의 화면 녹화에서 Gallery 평균은 92.1~103.4→110.5~113.3 FPS, 간격 p95는 16.8~23.4→8.7~8.9ms였다. 최장 간격은 50.2~59.0ms였고, 에뮬레이터 Gallery의 지속 60fps는 미확인이었다.
- 12월 6일 가변 높이 목록의 동일 행 배치 응답을 재사용하고 Android의 1,024~2,047바이트 응답을 한 WebView 콜백으로 전달했다. Galaxy S25 ARM64 Release의 WebView 합성 제출에서 Testbed 3 Typography 드래그는 57.8→120.0 FPS, p95는 33.38→8.64ms였다. 같은 최종 APK에서 행 배치 재사용을 끈 대조는 55.6 FPS였다. Cupertino2의 블러 없는 목록에서 관성 구간의 추가 응답 fetch는 초당 중앙값 132→0회였다. [WebView 합성 측정 도구](../../../../Urivf/tests/android-webview-scroll.mjs)

### Testbed 3 Elevation 및 Color 후속 측정

Elevation은 제목과 패딩된 그리드 세 쌍을 화면 폭에 따라 3열·6열로 나뉘는 목록 섹션으로 바꿨다. Galaxy S25에서 예열 후 다섯 번 측정한 드래그의 합성 FPS 중앙값은 40→120, p95는 25.23→8.66ms였다. 별도 450ms 추적의 Taffy 호출은 582→71회였다. 이후 원형 그리드를 복원해 같은 APK에서 레이아웃 경로만 바꾼 비교를 수행했다. [Elevation 프레임 예약 결과](../06/work2-summary.md#galaxy-s25-arm64-release)

Color는 좁은 화면의 21개 항목을 한 스크롤 자식으로 배치하고 그리기 결과를 재사용했다. 관성 스크롤은 114→120 FPS, 합성 간격 p95는 16.27→8.68ms였다. 화면 선택부터 색상 항목이 접근성 트리에 나타날 때까지의 중앙값은 99.1→155.0ms였다. Color·Elevation 확인 뒤 프레임·레이아웃 회귀 테스트 66개, Rust 패킷 테스트 2개와 바인딩 일치 검사가 통과했다. 당시 Testbed 3 ARM64 Release APK SHA-256은 `b682898ccc6ed0c93802650b447cdc77c048c538a47081a2f6db307912e2fd71`이다.
