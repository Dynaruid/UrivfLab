# Urivf 텍스트 선택 기본값과 HTML 선택 구현

원문 `work4.md` · 2026-12-04 작성, 12-05 갱신 (KST) · HTML 구현 기록의 코드 기준 `8b408a9` · 원문 조회 `git show 2fac5c38:work4.md`

## 기본 정책과 공개 옵션

- 12월 4일 기본 선택을 CanvasKit으로 정했다. 웹과 앱에서 선택·캐럿·손잡이·확대경을 CanvasKit이 처리한다. 데스크톱 브라우저는 기본 우클릭 메뉴에 선택 문자열을 전달하고, 모바일 브라우저는 CanvasKit의 길게 누르기·손잡이 제스처를 사용한다.
- Material·Cupertino `TextField`, Material·Core `SelectableText`와 `.rich`, `SelectionArea`에서 `selectionInteractionMode: 'auto'`를 명시하면 맞춤 선택 UI가 없는 경우에 HTML 선택을 사용할 수 있다. `'framework'`와 웹의 `BrowserContextMenu.disableContextMenu()`는 CanvasKit 메뉴를 사용한다. 메뉴·손잡이·확대경 설정과 편집 제한은 위젯에서 판정하며 입력·한글 조합·키보드 연결은 호스트 편집 서비스가 맡는다. [선택 모드 구현](../../../../Urivf/src/hosting/interaction.ts) · [Demo 예제](../../../../sample/urivf-demo-app/src/text-selection-screen.ts)
- 12월 4일 기본 정책 검증에서 Android 13 에뮬레이터는 CanvasKit 확대경과 복사 메뉴를 표시했고 한글 획의 세로 이동은 0물리 픽셀이었다. Windows 앱에서 CanvasKit 복사 메뉴가 열렸고 Edge에서는 입력란과 읽기 전용 여러 문단의 선택이 브라우저 기본 메뉴에 전달됐다. iOS 16 이상의 UIKit 기본 메뉴와 이후 Android 플로팅 메뉴는 [네이티브 메뉴 후속 기록](work5-summary.md)에 있다.

## HTML 선택 구현과 당시 검증

HTML 선택을 기본값으로 제공한 단계에서는 입력란에 `input`·`textarea`를 연결하고 읽기 전용 문단을 DOM 선택 영역에 배치했다. DOM의 앵커와 포커스를 Core의 UTF-16 위치·선택 방향·콜백에 반영했다. CanvasKit의 줄 기준선과 글꼴에 DOM을 맞추고, 자동 줄바꿈은 배치로 표현해 원문 개행을 보존했다. 스크롤과 모드 전환에서는 선택 범위와 편집 연결을 유지했다.

선택 중 CanvasKit과 WebView 글자가 겹쳐 보이는 문제는 HTML이 선택한 범위의 CanvasKit 획을 잠시 그리지 않는 방식으로 수정했다. WebView는 그 범위의 글자와 `::selection`을 표시하고, 선택을 해제하면 CanvasKit 획이 돌아왔다. Android 13에서 HTML 선택 전후 한글 획의 세로 위치 차이는 약 1~2기기 픽셀이었다. [DOM 편집기와 선택 처리](../../../../Urivf/sdk/src/backends/browser/interaction.ts)

| 실제 호스트 | 확인한 동작 |
| --- | --- |
| Edge 158·Firefox 159 | 첫 드래그, 역방향·Shift 선택, 한글·이모지·RTL 복사와 편집 명령을 확인했다. 여러 문단의 원래 개행이 유지됐고 Edge에서는 내부 목록을 스크롤해 마지막 문단까지 선택했다. 창 크기 변경·모드 전환에서도 범위 또는 확정 문자열이 유지됐다. Firefox는 DOM에서 번들의 비트맵 이모지 폰트 대신 대체 글꼴을 사용했으며 복사 원문은 유지됐다. |
| Windows WebView2 158 | 양방향 입력란 선택과 Material→Cupertino 붙여넣기, 여러 문단의 DOM 범위와 Core 콜백 일치, 우클릭 시 WebView2 텍스트 메뉴 표시를 확인했다. |
| Android 13 Chrome·System WebView 109 | 길게 누르기, 문단을 넘는 손잡이 드래그 중 확대경, 드래그 후 메뉴, 복사·붙여넣기 각 1회를 확인했다. Demo 앱에서는 읽기 전용 한글 첫 선택, 맞춤 CanvasKit 확대경과 실제 한글 IME 조합도 확인했다. |
| WSLg/X11 WebKitGTK 2.52.6 | Material→Cupertino 붙여넣기, GTK의 Cut·Copy·Paste 메뉴와 두 문단의 양방향 복사 결과를 확인했다. |
| 회귀 검사와 검증 범위 | Demo 타입 검사와 Node 테스트 14개가 통과했다. Safari, Apple 앱 실행과 macOS 전용 iOS 릴레이 테스트는 이 단계에서 미검증이었다. |

## 독립 조판 실험

- 채택한 방식은 동일 폰트 바이트·가변 축을 로드하고 CanvasKit 기준선에 DOM을 맞추는 것이다. 줄 폭 보정과 방향 구간 보정은 실제 UTF-16 위치와 복사 원문을 함께 검사한다. Android Chrome의 혼합 히브리어에서는 줄 보정에서 구간 보정으로 바꾸자 가로 경계 오차가 0.59→0.11 CSS px, 위치 불일치는 4→0/30이었다. 아랍어 결합 부호의 불일치는 11/24, 태국어는 3/24로 남았다.
- 독립 HTML 페이지에서 Android Chrome의 실제 길게 누르기·손잡이·확대경·복사를 확인했다. 시각적으로 다음 줄에 이어 배치된 두 텍스트 노드에서 원문에 없는 개행은 복사되지 않았다.
- CanvasKit 조판 폭으로 작은 OpenType 폰트를 만든 대안도 시험했다. 커닝과 ZWJ 치환을 넣은 두 문장에서 최대 가로 오차는 Edge·Android Chrome 모두 0.03 CSS px 미만이었다. Android에서 한글 복사와 범위로 지정한 가족 이모지의 ZWJ 원문을 확인했다. 일반 문단 정확도·생성 비용, 아랍어 문맥형과 합자 내부 캐럿은 미검증이었다. CanvasKit run offset의 UTF-8과 DOM UTF-16 변환도 적용 조건으로 기록했다.
