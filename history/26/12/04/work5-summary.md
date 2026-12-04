# Urivf 네이티브 텍스트 선택 메뉴

원문 `work5.md` · 2026-12-04 작성, 12-05 구현·검증 갱신 (KST) · 설계 기준 Urivf `5d9eb59`, Flutter `71e4717a` · 원문 조회 `git show 2fac5c38:work5.md`

## 구현과 메뉴 구성

- **Android.** Urivf가 선택을 처리하고 Android의 기본 플로팅 메뉴가 현재 편집 상태에 맞는 버튼을 표시한다. 공유는 선택 원문으로 시스템 공유 시트를 연다. 설치 앱의 `ACTION_PROCESS_TEXT` 처리기와 Android 9(API 28) 이상의 `TextClassifier` 작업을 추가한다. 사용 가능한 처리 앱과 분류 결과는 기기·언어·선택 내용에 따라 달라진다. [Android 메뉴](../../../../Urivf/platform/android/src/main/java/dev/urivf/platform/TextSelectionController.kt) · [텍스트 처리 앱](../../../../Urivf/platform/android/src/main/java/dev/urivf/platform/ProcessTextController.kt)
- **처리 결과.** 편집 가능한 동일 필드와 선택이 여전히 유효하면 원래 범위만 치환한다. 읽기 전용에선 원문을 전달하는 데 그치고 취소·지연 응답과 유효한 빈 문자열 치환을 구별한다. 빈 선택과 비밀번호는 외부 처리·분류 대상에서 제외한다. 맞춤 빌더는 `state.contextMenuButtonItems`를 필터링·재정렬할 수 있다. [선택 작업 구성](../../../../Urivf/src/framework/widgets/selection-text-actions.ts)
- **iPhone.** iOS 16 이상 기본 빌더는 편집란, 읽기 전용 본문과 여러 문단 선택 영역에 UIKit 메뉴를 연다. 선택 강조와 손잡이는 Urivf가 그리고 입력 포커스는 기존 편집기가 유지한다. UIKit 제안은 현재 선택에 사용할 수 있는 항목을 제공한다. 공유는 창의 `share` 권한을 따른다. iOS 15와 UIKit 요청 실패 시 CanvasKit으로 대체한다. [UIKit 메뉴 구현](../../../../Urivf/platform/ios/selection_menu.m)
- **Mac과 맞춤 빌더.** Mac 기본값은 CanvasKit이며 `contextMenuBuilder: AdaptiveTextSelectionToolbar.system`으로 AppKit을 선택할 수 있다. `system(context, { contextMenuAnchors, contextMenuButtonItems })`로 UIKit·AppKit에 앱 항목과 순서를 지정한다. `contextMenuBuilder: null`은 메뉴를 끈다. 기본 선택 UI를 사용하는 `'auto'`에서는 HTML 선택과 메뉴를 WebKit이 맡는다. [AppKit 메뉴 구현](../../../../Urivf/platform/macos/selection_menu.m) · [선택 기본 정책](work4-summary.md)
- Flutter 소스 비교에서는 Android가 앱의 텍스트 처리기 목록을 받아 프레임워크에서 버튼을 만든다는 점과 iOS 엔진이 실제 responder의 UIKit 제안을 다룬다는 점을 확인했다. Urivf의 iOS 기본 메뉴는 읽기 전용 입력란과 여러 문단까지 대상으로 삼았다. Windows WebView2·WebKitGTK의 시스템 제안 목록은 실제 뷰의 메뉴 이벤트에 속한다.

## 당시 검증

| 실행 환경 | 기록 |
| --- | --- |
| Android 13(API 33) x86_64 에뮬레이터 | 패키징한 Demo의 Cupertino에서 한글·이모지를 선택해 Google 번역을 열었고, 테스트 처리기는 선택 범위만 `REPLACED`로 바꿨다. Material 전화번호의 Call·Add·Message 제안과 연락처 선택 화면을 확인했다. 앱 복귀 시 키보드가 닫히며 스크롤 접근성 노드 갱신이 빠지는 오류를 수정했다. 읽기 전용의 읽어주기·공유, 여러 문단 공유, 비밀번호의 제한된 메뉴와 CanvasKit 대체 경로도 확인했다. |
| 패키징한 macOS Demo | 보조 클릭·Control+클릭의 AppKit 메뉴, Material→Cupertino 선택 범위 붙여넣기, Escape 닫기, 읽기 전용·비밀번호 항목과 두 문단 원문 복사를 확인했다. |
| iPhone 17e 시뮬레이터(iOS 27.2) | UIKit에서 복사·붙여넣기와 손잡이 재드래그, 읽기 전용 공유와 여러 문단 복사, 한글 조합을 확인했다. 스크롤 후 필드와 메뉴가 함께 이동했다. 메뉴 끄기, WebKit의 명시적 HTML 메뉴와 맞춤 CanvasKit 빌더도 확인했다. |
| iPhone 12 실기기(iOS 27.2.1) | 선택 범위 붙여넣기, 손잡이 이동 후 `Urivf 👋` 복사, 키보드 없이 네 문단 복사, 사전·공유·번역, 한글 조합을 확인했다. 스크롤 후 필드와 메뉴가 약 166.5포인트 함께 이동했다. 반투명 강조와 손잡이는 한 번씩 표시됐고 UIKit 더보기와 공유 시트에서 선택한 단어를 복사했다. 독립 메뉴의 ‘웹 검색’ 항목은 미제공으로 기록했다. |
| 하위 버전과 검증 범위 | 최소 배포 버전은 iOS 15.0이다. 시스템 메뉴 사용 불가 시 CanvasKit으로 대체하는 동작은 자동 테스트를 통과했다. iOS 15의 실제 화면은 미검증이었다. Android의 결과 취소·빈 문자열·읽기 전용·선택 변경 후 도착한 응답도 자동 검사로 확인했다. |
