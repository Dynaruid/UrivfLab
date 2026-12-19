# 측정 대상을 Rust로 옮겨 레이아웃 왕복 줄이기

원문 `work2.md` · 2026-12-10 작성·진행 (KST) · **목표 조정 후 종료 — Windows 창 크기 조절 40fps 충족, layout p95 20% 감소 기준은 포기** · 기준 `b031cec` · 원문 조회 `git show 9ee14bd:work2.md`

## 계획

[다음 버전 계획](../09/plan-summary.md) 1번의 후속이다. 경계(external) 노드의 측정 요청은 `while (result.handle)` 루프로 처리되고 Tauri에서는 한 바퀴가 비동기 IPC 1회였다. 12월 5일 Android 기록에서 장면당 시간의 약 70%가 왕복이었다. 목표는 JS 콜백 없이 계산할 수 있는 측정을 Rust로 옮겨 폭 변경 한 번의 왕복을 1회에 가깝게 줄이는 것이었다. Rust에서 shaping 전체를 하는 것은 CanvasKit과 결과가 어긋나고 폰트·ICU 복제가 필요해 범위에서 뺐다.

1. 경계 노드별 콜백·IPC 진단
2. CanvasKit Paragraph 재사용(폭 변경 시 shaping 생략)
3. 폭 독립 텍스트 모델을 Rust로 넘겨 Rust에서 줄바꿈
4. 순수 규칙 노드 이전
5. 결과 반영 비용 분석과 휴리스틱 정리

## 결과

진행 중 채택 기준을 "Windows 앱 창 크기 조절 갱신 40fps 이상"으로 바꿨다.

| 단계 | 상태 | 내용 |
| --- | --- | --- |
| 1. 진단 | 완료 | 경계 클래스별 콜백·왕복·시간, 명령별 호출 수, Rust 계산 시간을 프레임 진단에 추가 |
| 2. Paragraph 재사용 | 완료, 효과 없음 | Web grid에서 측정 가능한 개선이 없었다 |
| 3. 텍스트 모델 | 방식 변경 후 완료 | Rust 줄바꿈 대신 실제 레이아웃에서 배운 "폭 구간 표"를 Rust가 답하고 JS가 반영 때 검증한다. 불일치 0건. 문단만으로는 왕복 목표에 못 미쳤다 |
| 4. 순수 규칙 노드 | 일부 | LimitedBox, AspectRatio, Offstage만 이전 |
| 5. 반영·정리 | 미착수 | [work4](work4-summary.md) 5단계에서 휴리스틱 정리를 이어받았다 |

**계획에 없던 변경: 네이티브 호스트의 엔진을 WebView 안 WASM으로 옮겼다.** Tauri Windows·Android 앱이 `runtime/taffy.wasm`을 WebView에서 실행하고, 로드에 실패하면 경고 없이 호스트 IPC로 돌아간다. 앱 번들이 약 650KB 커졌다. 이 변경이 40fps 충족의 주된 원인이며 이후 [work3](work3-summary.md)·[work4](work4-summary.md)의 출발점이 됐다. [WebView 엔진](../../../../Urivf/src/hosting/taffy-web.ts)

### 수치

| 장면 | 전 | 후 |
| --- | --- | --- |
| Web grid 3열↔6열 5회 layout p95 | 1단계 `d815e7cb…` 12.9~16.7 ms, 호출 109 | 최종 `42520809…` 14.3~18.9 ms, 호출 97 |
| Pixel 5 AVD Elevation 첫 폭 변경 | 기준 277~304 ms, IPC 68 | 텍스트 모델 `8f336e0b…` 241~255 ms, IPC 60. 로컬 규칙 실험 `721fffa1…`(소스에서 제거) 148~173 ms, IPC 32 |
| Windows Color 창 크기 조절(900↔1400px, 16ms마다 8px) | 약 13 fps | 80~100 fps, layout p50 3.2~3.8 ms |
| Windows Elevation | 미측정 | 56.5 / 67 fps, layout p50 8.8 / 7.1 ms |
| Windows Components | 미측정 | 40~43 / 49 fps, layout p50 9.6~10.2 / 8.2 ms |

Windows 측정 도구 `Urivf/tests/taffy-windows-resize.mjs`를 추가했다. 앱은 `URIVF_WEBVIEW_DEVTOOLS=1`로 빌드해야 한다. [측정 도구](../../../../Urivf/tests/taffy-windows-resize.mjs)

## 당시 남은 일

노드 테스트 94개가 통과했고 커밋하지 않았다. Android는 WebView 엔진으로 다시 빌드·측정하지 않아 에뮬레이터에는 실험 빌드 `721fffa1…`이 남았다. S25와 Testbed 2 장면(Gallery, Mixed Scroll)은 측정하지 못했다. Components는 40fps 경계에 붙어 있고 80~100ms 프레임이 섞였다. WASM 계산은 프레임당 1ms 미만이라 남은 비용은 JS 쪽으로 봤다. Android 측정과 로드 실패 처리는 work4가 이어받았고, 남은 순수 규칙 노드와 Testbed 2 측정은 넘겨받지 않았다.
