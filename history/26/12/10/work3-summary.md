# 네이티브 타깃의 레이아웃 엔진을 호스트 네이티브로 실행하기

원문 `work3.md` · 2026-12-10 작성·진행 (KST) · **중단 / PARTIAL — 동기 브리지로도 40fps 최소선 미달, [work4](work4-summary.md)에서 방향 철회** · 기준 `a5cb263`, 작업 트리 스냅샷 `bf2ea3b` · 원문 조회 `git show 9ee14bd:work3.md`

## 계획

[work2](work2-summary.md)가 WebView 안 WASM으로 옮긴 엔진을 호스트 프로세스의 네이티브 Rust로 되돌리면서 같은 프레임 성능을 내는 것이 목표였다. 12월 10일 결정은 세 가지였다.

- 기본 엔진을 `'host'`로 전환한다. 성능 수치는 전환 조건이 아니라 평가 기준이다.
- 네이티브 타깃은 모두 같다고 보고 Windows·Android에서만 측정한다.
- 브리지는 공통 구현 하나만 둔다. WebView2 공유 버퍼, Android `@JavascriptInterface` 같은 플랫폼 전용 전송은 쓰지 않는다.

도달 목표는 같은 빌드 WASM 경로와 동등(경계 비용 p50 ≤ 2ms), 최소선은 Windows Components 40fps였다.

### 검토 시점 실측 (Windows Components, `def59d3d…`)

| 엔진 경로 | fps | layout p50 | 프레임당 호출 p50 | 호출당 비용 |
| --- | --- | --- | --- | --- |
| WebView WASM | 40.5~49 | 8.8~10.1 ms | 37 | 약 0.03 ms |
| 호스트 + Tauri IPC | 5.0~5.5 | 148~160 ms | 42 | 약 3.1 ms |

호출 수는 같고 차이는 전부 전송 비용이었다. Windows에서는 호출 한 번이 `fetch` → UI 스레드 → tokio 작업 → `verify_app_webview`의 `webview.url()` 왕복 → `PostMessageW`로 UI 스레드를 세 번 거쳤다. Android는 요청 본문을 못 읽어 JSON 숫자 배열로 보냈다.

## 결과

| 단계 | 상태 |
| --- | --- |
| 1. 엔진 스위치·기준선 | `targets.native.layoutEngine`, 실행 중 전환, 측정 도구 `--engine`. Windows만 측정 |
| 2. 동기 브리지 PoC | 커스텀 프로토콜 동기 XHR이 Windows에서 동작했다. 요청 헤더 base64, 바이트 응답으로 정했다. Android 미측정 |
| 3. 동기 세션 제품화 | 호스트 `execute`와 생성된 명령 표, `taffy_open` 토큰, 페이지 이동 시 폐기, 토큰 없는 호출 거부, `deferred`/`remote` 분리, IPC 폴백 경고, `'host'` 빌드의 `taffy.wasm` 생략. 화면 대조·거부 테스트는 미실시 |
| 4. 호출 수 줄이기 | 1~3번 완료, 4~6번 미착수 |
| 5. 비동기 IPC 정리 | 호출마다 하던 페이지 검증 제거, 동기 `fn`, Android base64. Windows 호출당 약 3.0 → 2.2 ms |
| 6. 기본값 전환 | 미착수. 기본값은 `'webview'` 그대로였다 |

동기 브리지 echo는 정지 상태 p50 0.88 ms(100B)~1.5 ms(8KB), 리사이즈 중 p95 3.7~4.3 ms였다. 실제 리사이즈 프레임 안에서는 UI 스레드 경합으로 호출당 2.1~2.5 ms가 들어, 경계 비용 2 ms는 프레임당 1회, 40fps는 약 5회가 한계였다.

| Components 동기 host, 4단계 누적 | fps | layout p50 | 프레임당 호출 | 왕복 p50 |
| --- | --- | --- | --- | --- |
| 1. 범용 명령 네 개(`compare_box` 등)를 TS로 | 7.9~8.9 | 107~111 ms | 40 | 88~89 ms |
| 2. 아이콘 고정 크기 잎 | 7.9~8.4 | 118~125 ms | 40 | — |
| 3. 프레임워크 소유 경계(Overlay, Scaffold, NavigationToolbar)를 Rust 정책으로 | 13.8 | 65.7~66.4 ms | 26 | 54~56 ms |

같은 빌드의 WASM 경로는 52.9~61.2 fps, layout p50 7.5~8.4 ms였다. 3번 뒤 `RenderTheater`, `RenderCustomMultiChildLayoutBox`, `RenderCustomSingleChildLayoutBox`, `RenderIconGlyph`의 측정 콜백은 0이었다. 남은 호출의 3분의 2는 뷰포트의 sliver 측정(sliver 셋에 19회)이었다.

## 당시 판정과 이후

최소선 40fps(13.8 fps)와 경계 비용 2 ms(54~56 ms) 모두 미달이었다. 정확성은 규칙 대조를 포함한 노드 테스트 110개까지만 확인했다. 아무것도 커밋하지 않은 한 덩어리 변경이었고, work4가 이를 `bf2ea3b`로 스냅샷한 뒤 호스트 엔진 경로를 모두 지웠다. 엔진 위치와 무관한 4단계 1~3번은 work4에서 WASM 경로로 다시 재서 남겼다. 4단계 4~6번(LayoutBuilder 프로토콜, 묶음 호출, RenderViewport 폭 변경)은 넘겨받지 않았다.

work2의 로컬 규칙 실험(`721fffa1`)을 제거한 이유는 저장소와 이력에서 찾지 못했고, 4단계 1번은 명령마다 무작위 입력 20,000개의 비트 대조 테스트를 붙여 다시 넣었다. [TS 계산](../../../../Urivf/src/hosting/taffy-local.ts)
