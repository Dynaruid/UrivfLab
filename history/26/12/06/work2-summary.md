# Urivf Taffy 프레임 단위 레이아웃 예약

원문 `work2.md` · 2026-12-06 작성·구현·검증 (KST) · **Elevation 구현 완료, Galaxy S25 채택 기준 통과** · 원문 조회 `git show 121dd08:work2.md`

## 구현

- Testbed 3 Elevation에서 제목과 `SliverPadding(SliverGrid.count)`을 세 쌍 배치하는 원형 화면을 복원했다. 3열·6열 전환, 18개 타일의 스타일, 그룹을 잇는 접근성 인덱스 0~17을 유지했다. 이전 작업에서 화면을 목록으로 바꿔 측정한 40→120 FPS 결과는 별도 기록에 있다. [Elevation 화면](../../../../sample/urivf-testbed-app-3/src/theme-screens.ts) · [그리드에서 목록으로 바꾼 측정](../05/work-summary.md#testbed-3-elevation-및-color-후속-측정)
- 뷰포트의 정방향 배치에서 실측한 제목과 자식 수가 알려진 고정 열 그리드를 예약한다. Rust 세션에 뷰포트별 구성 리비전과 이전 타일 페이지를 저장하고 `scroll_frame` 한 번으로 Sliver별 커서 변경분, 화면·캐시 범위, 타일 좌표, 최종 스크롤 한계를 받는다. 같은 페이지의 타일 좌표는 WebView가 재사용한다. [Rust 계산](../../../../Urivf/engine/taffy/src/scroll_frame.rs) · [결과 적용](../../../../Urivf/src/framework/rendering/taffy-scroll-frame.ts)
- 새 타일이나 미확정 제목은 기존 자식 생성·측정 순서로 처리한 뒤 `resume_scroll_frame`에서 같은 커서를 이어간다. 구성당 Sliver 128개, 응답당 완료 Sliver 8개로 제한하고 활성 타일 128개를 넘는 그리드는 기존 페이지 조회를 사용한다. 세션은 구성 32개와 재개 커서 16개까지 보관한다.
- `LayoutDraft`가 예약의 수명을 소유하며 전송 대기 중에는 최신 스크롤 오프셋을 읽는다. 초안 폐기·구성 불일치·세션 종료 후 응답은 폐기한다. 준비된 Box 트리는 시작·재개 또는 가변 높이 목록의 `finishInnerList` 요청에 실어 함께 승인한다. [초안 수명](../../../../Urivf/src/framework/rendering/layout-context.ts) · [Box 트리 승인](../../../../Urivf/src/framework/rendering/taffy-tree.ts)

## Galaxy S25 ARM64 Release

같은 APK의 원형 Elevation 그리드에서 기존 개별 Taffy 호출과 프레임 예약을 비교했다. 120Hz, 1080×2340 화면, 논리 배율 3, 글꼴 배율 1.0에서 각 경로를 예열 한 번 뒤 650ms씩 5회 드래그했다. 채택 기준은 WebView 합성 FPS 중앙값 100 이상과 재실측 없는 프레임의 레이아웃 왕복 p95 1회 이하였다. [Android 측정 도구](../../../../Urivf/tests/android-webview-scroll.mjs)

| 드래그 경로 | 합성 FPS 중앙값 | 합성 간격 p95 | 재실측 없는 프레임의 왕복 p95 | 450ms 구간 추가 fetch 중앙값 |
| --- | ---: | ---: | ---: | ---: |
| 기존 개별 호출 | 35.56 | 41.25ms | 33회 | 0회 |
| 프레임 예약 | **115.56** | **9.76ms** | **1회** | **0회** |

예약 재사용 프레임의 응답은 최대 884바이트였다. 가변 높이 목록의 Box 트리 결합 승인 전후에 Color 관성 스크롤은 120.00→120.00 FPS, p95 8.79→8.66ms였고 Typography 드래그는 120.00→117.78 FPS, p95 9.27→9.32ms였다. 최종 설치한 Testbed 3 ARM64 Release APK SHA-256은 `4e632506023d990893076b0ec22a96774914ab248fb4f9c8e75af8acee97cafa`다.

## 당시 통합 검증

3열·6열에서 활성 타일·크기·좌표, Sliver geometry와 스크롤 한계가 기존 경로와 일치했다. 변경 없는 뷰의 왕복 0회, 재측정 중 마지막 확정 배치의 hit test와 접근성 유지, 다음 유효 배치의 게시를 확인했다. 커서 중복 재개, 응답 유실 후 재시작, 여러 Box 트리의 결합 승인도 검사했다. Core·WASM 빌드, 바인딩 일치 검사, Node 테스트 74개와 Rust 패킷 테스트 2개가 통과했다.
