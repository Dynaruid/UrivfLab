# Urivf Taffy 프레임 단위 레이아웃 예약

2026-12-06 · **구현 완료 · Galaxy S25 채택 기준 통과**

첫 적용 대상은 Testbed 3의 Elevation이다. 제목 세 개와 패딩된 그리드 세 개를 원래의 `CustomScrollView`에 배치하고, 제목 높이와 타일 제약이 유효한 스크롤 프레임에서는 Rust가 여섯 Sliver를 한 요청으로 계산하게 한다. **첫 작업은 원형 화면 복원과 이 화면이 실제로 호출할 Rust 명령 구현이다.**

## 1. 현재 코드에서 줄일 왕복

`RenderViewport._attemptLayout`은 중앙 Sliver 하나에 대해 스크롤을 준비한다. `layoutChildSequence`는 첫 자식 뒤에 `prepared = undefined`로 준비 결과를 비운다. 이후에는 자식의 geometry를 읽을 때마다 `viewportStep`으로 다음 제약을 받고, 순회가 끝나면 `performLayout`에서 `contentExtents`도 요청한다. 그리드 내부에는 이미 타일 배치를 재사용하는 코드가 있지만, 내장 delegate의 `getLayout`, 페이지 조회, 전체 길이 추정은 여전히 각각 호스트를 호출할 수 있다. 네이티브 세션은 이 호출들을 순서대로 실행한다. 따라서 예약할 위치는 **첫 자식의 결과를 기다리기 전인 뷰포트**다. [뷰포트 순회](Urivf/src/framework/rendering/viewport.ts) · [그리드 배치](Urivf/src/framework/rendering/sliver-grid.ts) · [그리드 길이 추정](Urivf/src/framework/widgets/sliver.ts) · [세션 호출 순서](Urivf/src/hosting/taffy.ts)

Galaxy S25의 기존 기록은 원형 그리드 **40 FPS / p95 25.23ms**, 현재 세 섹션 목록 **120 FPS / p95 8.66ms**다. 별도 450ms 추적에서 Taffy 호출은 각각 582회와 71회였다. 기획 당시 WASM에서는 3열·6열의 개별 연산과 결합한 연산의 좌표·geometry·다음 커서가 일치했다. 화면 구조도 함께 바뀐 기기 기록이므로 예약의 효과는 구현 후 같은 그리드에서 비교한다. [기존 실기기 측정](work.md#testbed-3-elevation-및-color-후속-측정)

## 2. 구현 순서

### 1단계. 원형 화면과 Rust의 연속 배치

- `84a2367`의 `ElevationScreen`에서 제목과 `SliverPadding(SliverGrid.count)`을 교대로 배치하는 부분을 복원한다. 각 그룹의 타일 여섯 개, 기존 그림자와 tint, `maxWidth - 16 < 450`에 따른 3열·6열 전환을 유지한다. 현재 목록은 타일에 접근성 인덱스 0~17을 부여하지만 `SliverGrid.count`는 그룹마다 0부터 시작한다. `count`에 선택적인 `semanticIndexOffset`을 받아 기존 `SliverChildListDelegate`에 전달하고, 샘플은 그룹별로 0·6·12와 전체 개수 18을 지정한다. [샘플 화면](sample/urivf-testbed-app-3/src/theme-screens.ts) · [그리드 생성자](Urivf/src/framework/widgets/sliver.ts) · [접근성 인덱스 처리](Urivf/src/framework/widgets/scroll-delegate.ts)
- Rust 명령의 입력은 뷰포트 제약·오프셋과 순서 있는 Sliver 구성이다. 첫 구현이 받는 구성은 **실측 높이가 있는 제목**과 **자식 수가 알려진 패딩된 고정 열 그리드** 두 가지다. Rust에서 현재 커서로 패딩 안쪽 제약을 구하고 타일 크기·페이지·Sliver geometry를 계산한다. 그 결과로 다음 커서를 전진시키고 마지막에 스크롤 한계를 구한다. 기존 Rust 함수를 조합하고, 응답에는 공통 제약을 한 번만 싣고, Sliver별 변경분과 화면·캐시 안에서 쓸 타일 범위·좌표를 담는다. Android에서는 2,048바이트 이상인 바이너리 응답에 추가 fetch가 생기므로 이전 배치와 같은 좌표는 재사용한다. [뷰포트 및 패딩 연산](Urivf/engine/taffy/src/viewport.rs) · [그리드 연산](Urivf/engine/taffy/src/grid.rs) · [Android 응답 전송](Urivf/platform/tauri/taffy_session.rs)
- 명령을 `urivf_commands.rs`에 정의하고 `node Urivf/eng/build-bindings.mjs`로 패킷과 Web WASM·Tauri 바인딩을 함께 생성한다. **이 단계의 산출물**은 복원된 그리드와, 실측값을 주면 최종 스크롤 한계까지 반환하는 공통 명령이다. [Rust 계약](Urivf/engine/taffy/src/urivf_commands.rs) · [바인딩 생성기](Urivf/sdk/bindings/generate.mjs)

### 2단계. 실제 스크롤에서 준비 결과 소비

- 표준 `RenderViewport`의 정방향 Sliver 순회에서 지원 구성을 수집해 기존 `ScrollLookahead.take`보다 먼저 경로를 선택한다. 같은 뷰포트에 대한 선행 요청과 예약은 한쪽만 발행한다. 최초 배치에서 기존 자식 배치로 얻은 제목 크기와 그리드 정책을 저장하고, 다음 드래그부터는 같은 구성을 재사용한다. Rust 세션에 구성 리비전을 등록해 오프셋만 바뀐 프레임은 그 리비전과 새 뷰포트 입력만 보낸다. [뷰포트](Urivf/src/framework/rendering/viewport.ts) · [스크롤 선행 요청](Urivf/src/framework/rendering/taffy-scroll.ts)
- 준비된 제약과 결과를 각 자식의 기존 `layout`에 전달한다. 제목은 Box 실측과 일치할 때 geometry를 쓰고, 패딩은 안쪽 제약을 전달하며, 그리드는 타일 범위·좌표·전체 길이를 기존 자식 재사용 및 생성 루프에서 소비한다. Sliver 제약 검사, 자식 위치, 마지막 `contentExtents`까지 같은 응답을 사용해야 개별 호출이 다시 생기지 않는다. builder와 delegate 호출, keep-alive, 자식 정리 순서는 기존 구현이 담당한다. [Sliver 제약과 제목](Urivf/src/framework/rendering/sliver.ts) · [패딩](Urivf/src/framework/rendering/sliver-padding.ts) · [그리드 자식 배치](Urivf/src/framework/rendering/sliver-grid.ts)
- **이 단계의 완료 조건**은 실제 Elevation 드래그에서 측정값과 자식 범위가 그대로인 프레임의 레이아웃 호스트 왕복이 1회 이내이고, 레이아웃할 변경이 없는 뷰는 0회인 것이다. 너비·텍스트 배율·내용·자식 순서가 바뀌거나 사용자 정의 delegate·보정값을 만나면 그 지점부터 기존 배치를 실행한다. 이미 실행한 자식 콜백은 다시 호출하지 않는다.

### 3단계. 실측 재개와 프레임 게시

- 처음 만나는 타일이나 줄바꿈된 제목은 WebView가 기존 순서로 생성·측정한다. Rust는 처음 막힌 Sliver의 커서와 필요한 제약을 보관하고 재개 핸들을 돌려준다. 같은 커서에서 확정할 수 있는 실측값만 묶어 보내고, 이어지는 구간은 갱신된 geometry로 계산한다. 패킷과 대기 상태에 상한을 두고, 큰 범위는 같은 커서에서 나누어 처리한다. [트리 측정·재개](Urivf/engine/taffy/src/tree.rs)
- `PipelineOwner.flushLayout`의 기존 `LayoutDraft`에 예약의 수명을 연결한다. 시작·재개는 같은 뷰와 초안에 귀속시키되 전송마다 세션의 다음 세대를 쓴다. 전송 전에는 최신 스크롤 입력으로 순수 계산을 교체할 수 있다. 취소·예외·뷰 종료 시 핸들을 해제하고 늦거나 중복된 응답은 폐기한다. 준비된 Box 배치가 있으면 같은 전송에서 승인하고, 응답 유실 시에는 기존 트리 재등록과 네이티브 배치 동기화 경로로 복구한다. [프레임 초안](Urivf/src/framework/rendering/layout-context.ts) · [준비 배치 복구](Urivf/src/framework/rendering/taffy-tree.ts) · [네이티브 배치 동기화](Urivf/src/hosting/taffy-batch.ts)
- **이 단계의 완료 조건**은 크기 변경이나 역방향 입력이 측정 도중 들어와도 마지막으로 확정한 배치로 hit test가 동작하고, 다음 유효한 배치가 paint·hit test·semantics에 함께 반영되는 것이다. 새 자식을 실측하는 프레임에는 필요한 추가 왕복을 허용한다.

## 3. 구현 후 확인과 채택

**로컬 통합 후.** `npm run build --workspace @urivf/core`로 코어와 WASM을 갱신하고 `npm run check:backend-bindings`를 실행한다. 기존 테스트에 두 사례를 추가해 함께 실행한다. 테스트 제한 시간은 20분이다. [Taffy 레이아웃 테스트](Urivf/tests/taffy-wrap.test.mjs) · [비동기 프레임 테스트](Urivf/tests/async-frame.test.mjs)

1. 3열·6열 원형 그리드에서 기존/예약 경로의 활성 타일과 좌표, paint/cache 범위, 스크롤 한계를 비교한다.
2. 제목을 재측정하는 도중 초안을 교체해 늦은 응답을 버리고 다음 배치를 게시하는지 확인한다.

**제품 샘플 채택 전.** 같은 소스의 원형 그리드에서 내부 경로 선택만 바꿔 Galaxy S25 ARM64 Release A/B를 한 번 수행한다. 120Hz 세로 화면에서 같은 테마·배율로 x=780, y=1900→1540을 650ms 드래그한다. 기존 도구의 예열 1회·측정 5회 및 접촉 후 100~550ms 집계를 따른다. 채택 기준은 합성 FPS 중앙값 **100 이상**과 실측이 필요 없는 프레임의 레이아웃 왕복 p95 **1회 이하**다. 사용자 조정에 따라 프레임 간격 p95는 참고 수치로 함께 기록한다. 측정 도구에는 기존 `measureHost`를 레이아웃 프레임별로 연결하고 해당 응답의 추가 fetch도 합산한다. [스크롤 측정 도구](Urivf/tests/android-webview-scroll.mjs) · [호스트 호출 계측](Urivf/sdk/src/backends/taffy-bytes.ts)

수치가 목표에 못 미치면 남은 호스트 명령부터 본다. 왕복이 이미 줄었다면 느린 프레임에서 자식 생성·문단 측정과 paint 중 어디에 시간이 들었는지 추적하고 그 경로를 수정한다. 신규 타일을 만날 때만 끊기면 그 프레임의 실측·생성 비용을 확인한다. Elevation 채택 후에는 가변 높이 목록의 `finishInnerList`와 여러 Box 트리의 준비 배치를 차례로 연결한다. Color·Typography 실기기 비교는 이 공통 경로를 바꿀 때 수행한다.

## 4. 구현 및 검증 기록

- Elevation의 제목과 패딩된 그리드를 세 쌍으로 복원했다. 3열·6열 전환, 18개 타일의 스타일과 그룹 간 접근성 인덱스 0–17을 유지한다.
- Rust 세션이 뷰포트별 구성 리비전과 이전 타일 페이지를 보관한다. `scroll_frame`은 공통 뷰포트 입력을 한 번 받고 Sliver마다 달라진 커서 필드, 화면·캐시 범위, 행별 위치, 최종 스크롤 한계를 반환한다. 같은 페이지의 타일 좌표는 WebView가 재사용한다. [Rust 계산](Urivf/engine/taffy/src/scroll_frame.rs) · [프레임 소비](Urivf/src/framework/rendering/taffy-scroll-frame.ts)
- 새 타일 범위와 미확정 제목은 원래의 자식 생성·배치 루프에서 처리하고 `resume_scroll_frame`으로 같은 커서를 전진시킨다. 한 구성은 최대 128 Sliver, 한 응답은 최대 8개의 완료 Sliver를 담는다. 128개를 넘는 활성 타일은 해당 그리드에서 기존 페이지 조회를 나눠 사용한다. 세션은 최대 32개 구성과 16개 재개 커서를 보관한다.
- 뷰포트가 현재 `LayoutDraft` 안에서 예약을 시작하고, 전송 대기 중에는 최신 스크롤 오프셋을 읽는다. 초안 폐기, 구성 불일치, 세션 종료 시점에 늦은 응답이 게시되지 않도록 했다. 준비된 Box 트리는 시작·재개 또는 가변 높이 목록의 `finishInnerList` 요청에 함께 실어 승인한다. [초안 수명](Urivf/src/framework/rendering/layout-context.ts) · [Box 트리 승인](Urivf/src/framework/rendering/taffy-tree.ts)
- 실제 위젯을 거친 3열·6열 비교에서 활성 타일 인덱스·크기·좌표, Sliver geometry 및 스크롤 한계가 일치했다. 별도 테스트에서 제목 재측정 중 기존 위치의 hit test와 접근성 트리가 유지되고, 다음 유효한 너비·오프셋이 함께 게시되는 것을 확인했다. 커서 중복 재개, 응답 유실 후 같은 뷰포트의 재시작, 여러 Box 트리의 결합 승인도 검사했다.

### Galaxy S25 ARM64 Release

Testbed 3의 같은 APK에서 레이아웃 경로만 바꿨다. 세로 1080×2340, 논리 배율 3, 글꼴 배율 1.0으로 각 경로를 한 번 예열한 뒤 5회 측정했다. FPS는 WebView 합성 프레임 기준이다. p95는 회차별 95백분위수의 중앙값이다. [측정 도구](Urivf/tests/android-webview-scroll.mjs)

| Elevation 드래그 | 합성 FPS 중앙값 | 프레임 간격 p95 | 재실측 없는 레이아웃 왕복 p95 | 450ms 구간 추가 fetch 중앙값 |
| --- | ---: | ---: | ---: | ---: |
| 기존 개별 호출 | 35.56 | 41.25ms | 33회 | 0회 |
| 프레임 예약 | **115.56** | **9.76ms** | **1회** | **0회** |

예약 경로의 5회 합성 FPS는 111.11, 108.89, 115.56, 117.78, 120.00이었다. 재사용 프레임에서 받은 응답은 최대 884바이트였다. 변경 없는 뷰의 왕복 0회는 로컬 통합 테스트에서 확인했다.

가변 높이 목록에서 준비된 Box 트리를 함께 승인하는 경로를 연결하기 전후에도 같은 기기에서 측정했다.

| 화면 | 동작 | 변경 전 → 최종 합성 FPS | 변경 전 → 최종 프레임 간격 p95 |
| --- | --- | ---: | ---: |
| Color | y=1900→940, 85ms 관성 | 120.00 → 120.00 | 8.79 → 8.66ms |
| Typography | y=1900→1540, 650ms 드래그 | 120.00 → 117.78 | 9.27 → 9.32ms |

코어·WASM 빌드, `npm run check:backend-bindings`, 레이아웃·프레임·접근성·바인딩 Node 테스트 74개, Rust 패킷 테스트 2개가 통과했다. 최종 설치한 Testbed 3 ARM64 Release APK의 SHA-256은 `4e632506023d990893076b0ec22a96774914ab248fb4f9c8e75af8acee97cafa`다.
