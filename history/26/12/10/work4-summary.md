# Taffy 엔진을 WebView 안 WASM 하나로 통일

원문 `work4.md` · 2026-12-10 작성 / 12-11 실행·완료 (KST) · **완료 — S25 Elevation 드래그만 기기 미연결로 미확인** · 스냅샷 `bf2ea3b` → 휴리스틱 정리 `9e5696f` → 문서 `17c4769` · 원문 조회 `git show 9ee14bd:work4.md`

## 결정

[work3](work3-summary.md)의 "기본 엔진을 `'host'`로" 결정을 철회하고 모든 타깃의 Taffy 엔진을 WebView·브라우저 안 WASM 하나로 두기로 했다. 같은 빌드(`c5b03122…`)의 Windows Components에서 WASM은 52.9~61.2 fps, 호스트+동기 브리지는 13.8 fps였다. 네이티브 계산으로 아낄 수 있는 시간은 프레임당 1 ms 안팎인데 커스텀 프로토콜 호출은 정지 상태에서도 약 0.9 ms였고, work3의 남은 항목을 마쳐도 호출이 8~9회 남는다고 봤다.

원칙은 지우기 전에 Android WASM 경로를 확인하고, 단계마다 Windows 기준선 ±10% 이내를 재고, 단계마다 커밋하는 것이었다.

## 단계별 결과

| 단계 | 결과 |
| --- | --- |
| 1. 스냅샷·기준선 | 작업 트리를 `bf2ea3b`로 커밋했다. **Android에서 WASM 경로가 처음 동작을 확인받았다.** Pixel 5 AVD Elevation 첫 폭 변경이 작업 전 호스트 IPC APK 164~180 ms에서 38~48 ms가 됐고 타일 좌표·시맨틱이 같았다. 애니메이션 프레임 간격 p95는 50 → 67~100 ms로 늘었으나 레이아웃 밖의 원인으로 기록만 했다. Windows Components 기준은 layout p50 10.4 ms로 정했다. |
| 2. work3 변경분 선별 | 같은 빌드에서 켜고 꺼서 쟀다. 프레임워크 소유 경계의 Rust 정책 −17%(호출 27 → 13), 범용 명령 네 개의 TS 계산 −23%(예상 0.3 ms보다 훨씬 커서 남김, [비트 대조 테스트](../../../../Urivf/tests/taffy-local.test.mjs) 유지), 아이콘 고정 잎은 차이 없지만 구조상 남겼다. `URIVF_POC_*` 등 임시 토글을 지웠다. |
| 3. 호스트 엔진 제거 | SDK `openTaffy`는 WASM 세션만 열고 로드 실패 시 `Urivf layout engine initialization failed at <URL>`로 시작을 멈춘다. 동기 브리지, IPC 어댑터, 패킷 인코딩, 플러그인 crate의 `taffy_session.rs`·`taffy_generated.rs`·`taffy_permissions.rs`, 커스텀 프로토콜, `urivf-taffy` 의존, `layoutEngine` 설정, CSP의 `urivf.localhost`를 지웠다. Windows exe −2.95 MB, Android x64 APK −1.92 MB. |
| 4. `deferred`·`remote` 제거 | 세션 계약에서 두 플래그와 `Reply<A, T>`를 빼 모든 명령이 값을 바로 돌려준다. 원격 전용 경로(scroll plan, `ScrollLookahead`, `taffy-batch.ts`, 합친 sliver 요청 등)와 Rust 명령 8개(`publish_box_transition`, `restore_box_transition`, `scroll_plan`, `padded_scroll_start`, `padded_list_finish`, `section_scroll`, `finish_prepared_scroll_list`, `compute_stats`)를 지웠다. 패킷 버전 2073146735 → 3357346611. 지연 응답 전제 테스트 16개 삭제. `taffy.wasm` −31,600 B. |
| 5. 단순화 | CPU 프로파일에서 레이아웃은 바쁜 시간의 약 47%였고, 그 안에서 렌더 객체 코드 27.6%, LayoutBuilder 빌드 21.1%, WASM 엔진 13.7%, Taffy 어댑터 13.1%, 제너레이터 보조 3.1%였다. 제너레이터를 직접 호출로 바꾼 측정은 −0.6~−2.5%로 기준 10%에 못 미쳐 **유지**하고 주석만 고쳤다. 왕복 회피 휴리스틱 중 forecast wave, 형제 측정 순서 재사용, `linearPlacements`는 끈 쪽이 빨라 **지웠고**, 제목 크기 재사용은 스크롤 프레임 등록의 일부여서 **유지**했다. |
| 6. 문서 | 엔진·SDK README를 "모든 타깃이 `runtime/taffy.wasm`을 실행하고 로드 실패는 원인을 밝힌 오류로 멈춘다"로 고쳤다. [엔진 문서](../../../../Urivf/engine/README.md) · [SDK 문서](../../../../Urivf/sdk/README.md) |

## 최종 수치

1단계 빌드(`c2c974b9…`, `bf2ea3b`)와 5단계 빌드(`2ab3312e…`, `9e5696f`)를 빌드 부하 없이 ABBA 3라운드로 잰 중앙값이다. Windows 창 크기 조절은 900↔1400px, 16ms마다 8px다. [측정 도구](../../../../Urivf/tests/taffy-windows-resize.mjs)

| 화면 | 1차 스윕 fps / layout p50 | 2차 스윕 layout p50 | 프레임당 호출 |
| --- | --- | --- | --- |
| Components | 37.6 / 10.43 → 41.6 / 8.42 ms (+11% / −19%) | 8.89 → 7.78 ms (−12%) | 13 → 13 |
| Color | 67.5 / 4.25 → 65.1 / 4.16 ms (차이 없음) | 3.72 → 3.48 ms (−6%) | 19 → 20 |
| Elevation | 55.3 / 8.57 → 59.1 / 7.28 ms (+7% / −15%) | 7.70 → 6.08 ms (−21%) | 26 → 36 |

엔진 호출당 왕복 p50은 Components 1.6~1.8 → 0.9~1.1 ms였다. Elevation은 forecast 계산이 빠져 호출 수가 늘어도 빨라졌다.

| Pixel 5 AVD Elevation | 작업 전 APK `721fffa1…`(호스트 IPC) | 1단계 `d2c0a53c…`(WASM) | 최종 `2ab3312e…` |
| --- | --- | --- | --- |
| 첫 폭 변경 | 164 / 180 / 173 ms | 38 / 44 / 48 ms | 중앙값 34.2 ms (5회) |
| layout p50 | 56.1~65.2 ms | 21.7~28.3 ms | 중앙값 21.5 ms |

| 산출물 | 시작 | 최종 |
| --- | --- | --- |
| Windows `urivf-tauri.exe` | 29,467,136 B | 26,494,976 B (−2.97 MB) |
| Android x64 APK | 26,549,691 B | 24,606,375 B (−1.94 MB) |
| `runtime/taffy.wasm` | 662,183 B (3단계) | 609,645 B (−52,538 B) |

## 채택 기준 대조

엔진 경로 단일화, Windows 창 크기 조절, Android 폭 변경, 정확성(타일·시맨틱 일치, 텍스트 모델 불일치 0건, 노드 테스트·바인딩 일치 검사 통과), 실패 처리는 충족했다. 마지막 노드 테스트는 Urivf 84개와 SDK·CLI·패키지 50개(건너뜀 1개)이고 `cargo test`도 통과했다. **S25 Elevation 드래그(합성 FPS ≥100)는 작업 중 연결된 기기가 `emulator-5554`뿐이라 확인하지 못했다.** work2부터 미뤄진 항목이다.

work2의 남은 순수 규칙 노드 이전(Baseline, Intrinsic\*, FittedBox 등), Testbed 2 장면 측정, Components 80~100 ms 프레임 원인, work3 4단계 4~6번과 결과 반영(`taffy-result-apply`) 비용 절감은 이어받지 않고 새 기획으로 넘겼다.
