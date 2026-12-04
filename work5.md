# 네이티브 앱의 텍스트 선택 메뉴 조회와 구성

**상태** 2026-12-05. 이 문서의 설계 기준은 Urivf `5d9eb59`와 Flutter `71e4717a`다. Android와 iPhone 네이티브 앱은 기본 빌더에서 Urivf가 선택을 처리하고 OS가 메뉴를 표시한다. Mac은 앱에서 시스템 메뉴 빌더를 지정할 수 있다.

## Android에서 사용하기

Material·Cupertino 입력란과 읽기 전용 선택 위젯에서 텍스트를 길게 누르면 Android의 플로팅 메뉴가 열린다. 짧은 메뉴에 모두 표시되지 않는 작업은 더보기에서 찾을 수 있다. 복사·잘라내기·붙여넣기·전체 선택은 현재 Urivf 위젯의 편집 상태를 따른다. [Android 메뉴 구현](Urivf/platform/android/src/main/java/dev/urivf/platform/TextSelectionController.kt)

- **공유**를 누르면 선택한 원문을 담은 Android 공유 시트가 열린다.
- **번역·읽어주기 등**은 기기에 설치된 앱이 `ACTION_PROCESS_TEXT` 처리기로 등록한 이름으로 표시된다. 편집 필드가 처리 결과를 받으면 기존 필드와 선택 범위가 유효한 경우에만 치환한다. 읽기 전용 본문에서는 원문을 전달하고 결과를 적용하지 않는다. [처리 앱 조회와 실행](Urivf/platform/android/src/main/java/dev/urivf/platform/ProcessTextController.kt)
- 기본 메뉴는 Android 9(API 28) 이상에서 선택 문자열을 시스템 `TextClassifier`에 전달한다. 전화번호·주소 등으로 인식한 경우 분류기가 돌려준 작업을 추가한다. 표시되는 작업은 기기, 언어, 선택 내용에 따라 달라진다. 비밀번호와 빈 선택은 처리 앱이나 분류기에 보내지 않는다. [Android 텍스트 분류](https://developer.android.com/reference/android/view/textclassifier/TextClassification#getActions())
- 맞춤 빌더는 `state.contextMenuButtonItems`에서 처리 앱을 포함한 버튼을 필터링하거나 재정렬할 수 있다. `contextMenuBuilder: null`은 메뉴를 끈다. [선택 작업 구성](Urivf/src/framework/widgets/selection-text-actions.ts)

### Android 검증 기록

Android 13(API 33) x86_64 에뮬레이터에 패키징한 Demo를 설치하고 `Text selection` 화면에서 확인했다.

| 선택 대상 | 실행 결과 |
| --- | --- |
| Cupertino 필드의 `안녕하세요 Urivf 👋` | Urivf 손잡이로 이모지까지 선택하고 Android 더보기의 **Translate**를 눌렀다. Google 앱이 선택 문구의 영어 번역을 표시했다. 같은 범위를 테스트용 텍스트 처리기에 보내자 선택한 부분만 `REPLACED`로 바뀌고 뒤의 히브리어가 유지됐다. |
| Material 필드의 전화번호 | 분류기가 **Call**, **Add**, **Message**를 제안했다. **Add**가 Android 연락처 선택 화면을 열었다. 이 화면에서 돌아와 키보드가 닫히면서 스크롤 영역의 접근성 노드 갱신이 누락되던 오류도 수정하고 같은 전환을 다시 확인했다. |
| 읽기 전용 필드의 `Urivf` | Android 접근성 앱의 **Read aloud**가 선택한 단어를 열었고, 공유 시트에도 같은 단어가 표시됐다. 테스트 처리기는 읽기 전용 플래그를 받았고 반환값이 본문을 바꾸지 않았다. |
| 여러 문단과 비밀번호 | `SelectionArea`에서 전체 선택 후 공유 시트에 여러 문단이 전달됐다. 비밀번호 필드에서는 붙여넣기·전체 선택만 표시됐다. |

자동 테스트에서는 선택 변경 후 도착한 처리 결과, 읽기 전용 응답, 취소와 빈 문자열 치환을 구분했다. 시스템 메뉴를 열 수 없는 경우의 CanvasKit 대체 경로도 확인했다. 제조사별 추가 메뉴는 기기에서 제공하는 텍스트 처리기와 분류 결과에 따라 달라진다.

## iPhone과 Mac에서 사용하기

iOS 16 이상 네이티브 앱의 기본 텍스트 선택 메뉴는 UIKit이다. Material·Cupertino 입력란, 읽기 전용 `SelectableText`, 여러 문단의 `SelectionArea` 모두 별도 설정 없이 사용한다. Urivf가 선택 강조와 손잡이를 그리고 기존 입력기가 편집 포커스를 유지한다. iOS 15와 UIKit 표시 요청이 실패한 경우에는 CanvasKit 툴바가 열린다. [메뉴 선택 구현](Urivf/src/framework/widgets/context-menu-controller.ts) · [Demo](sample/urivf-demo-app/src/text-selection-screen.ts)

```ts
// iPhone · 기본 UIKit 메뉴
new TextField({ id: 'note', controller });

// Mac · AppKit 메뉴를 명시적으로 선택
new TextField({ id: 'note', controller, contextMenuBuilder: AdaptiveTextSelectionToolbar.system });
```

앱이 맞춤 빌더를 지정하면 그 빌더가 메뉴를 결정한다. UIKit·AppKit에 직접 구성한 항목을 표시하려면 `AdaptiveTextSelectionToolbar.system(context, { contextMenuAnchors, contextMenuButtonItems })`에 원하는 순서의 버튼을 전달한다. Mac의 기본 빌더는 CanvasKit을 사용한다. `contextMenuBuilder: null`은 메뉴를 끄고, `selectionInteractionMode: 'auto'`와 기본 UI를 함께 지정하면 실제 HTML 선택은 WebKit이 처리한다.

- iPhone의 기본 UIKit 메뉴는 선택한 텍스트에 대해 시스템이 실행할 수 있는 ‘찾아보기’, ‘번역’ 등의 명령을 제공한다. 버튼이 한 줄에 다 들어가지 않으면 UIKit의 화살표를 눌러 나머지 항목을 연다. 공유는 창의 `share` 서비스가 허용할 때 표시한다. CanvasKit 툴바에서도 사전 정의가 있으면 조회할 수 있다. 비밀번호와 빈 선택에는 텍스트 서비스를 제공하지 않는다. [iOS 구현](Urivf/platform/ios/selection_menu.m)
- Mac에서는 보조 클릭·Control+클릭으로 연 시스템 메뉴가 현재 위젯의 콜백을 실행한다. AppKit의 `NSMenu`에는 앱이 전달한 항목을 표시한다. WebKit의 서비스와 시스템 제안은 WebKit이 실제 HTML 선택과 이벤트를 소유할 때 그 메뉴에서 제공한다. [AppKit 구현](Urivf/platform/macos/selection_menu.m)

### Apple 앱 검증 기록

| 실행 대상 | 확인한 동작 |
| --- | --- |
| macOS · 패키징된 Demo | 보조 클릭과 Control+클릭으로 AppKit 메뉴를 열었다. Material 필드의 `Urivf`를 복사해 Cupertino 필드의 `안녕하세요`만 교체했고, Escape로 메뉴를 닫은 뒤 같은 화면에 머물렀다. 읽기 전용 필드에는 복사만, 비밀번호 필드에는 붙여넣기만 표시됐다. 두 문단을 드래그한 뒤에는 선택한 원문이 이어서 복사됐다. |
| iPhone 17e 시뮬레이터 · iOS 27.2 | UIKit에서 Material 필드의 `Urivf`를 복사해 Cupertino 필드의 선택 범위만 교체했다. 끝 손잡이를 다시 드래그하면 이모지까지 복사됐다. 읽기 전용 필드의 공유 시트를 열었고, 여러 문단을 키보드 없이 전체 선택한 뒤 첫 문단과 마지막 문단이 모두 복사됐는지 확인했다. 메뉴를 끈 본문에서는 길게 눌러도 메뉴가 열리지 않았고, HTML 선택에서는 WebKit의 ‘Replace…’가 있는 메뉴가 열렸다. |
| iPhone 17e 시뮬레이터 · 기본값과 맞춤 빌더 | 기본 편집란과 본문에서 UIKit 메뉴가 열렸다. 한글 자판으로 ‘한’을 조합하고 UIKit 메뉴에서 복사한 뒤 같은 필드에 ‘글’을 더해 ‘한글’이 됐다. 스크롤한 뒤 메뉴를 다시 열자 필드와 복사 버튼이 모두 161.5포인트 위로 이동했다. 별도 빌더를 지정한 RTL 필드에서는 CanvasKit 메뉴의 ‘문장 선택’ 버튼을 확인했다. |
| iPhone 12 · iOS 27.2.1 | Material 필드에서 복사한 단어가 Cupertino 필드의 선택 범위만 교체했다. 끝 손잡이를 드래그하고 다시 눌러 복사한 결과는 이모지를 포함한 `Urivf 👋`였다. 읽기 전용 본문에서 키보드 없이 네 문단을 복사했다. 같은 본문의 `Select`를 길게 눌러 한영·영영 사전의 정의를 열고 닫았고, 읽기 전용 필드에서 공유 시트도 열고 닫았다. 스크롤 후 다시 연 메뉴와 필드는 약 166.5포인트 함께 이동했다. 한글 자판으로 ‘한’을 조합해 복사한 다음 같은 필드에서 ‘한글’을 완성했다. 메뉴를 끈 본문과 WebKit의 명시적 HTML 선택도 확인했다. |

iPhone 12의 `Read-only field`에서 `Urivf`를 길게 눌러 화면을 비교했다. 수정 후에는 지정한 반투명 선택 색이 한 번만 그려지고 손잡이도 한 쌍만 보였다. 키보드는 닫힌 상태에서 UIKit의 복사가 선택한 단어를 반환했다.

2026-12-05 같은 iPhone 12에서 읽기 전용 필드의 UIKit 화살표를 눌러 복사·전체 선택·찾아보기·번역·공유를 확인했다. 번역은 iOS 번역 화면을 열었다. 공유 시트는 폭 390포인트 화면의 하단 중앙에 폭 374포인트로 열렸고, 시트에서 복사를 누르면 선택한 단어만 복사되고 본문으로 돌아왔다. 기기에서 비교한 UIKit 기본 텍스트 뷰의 ‘웹 검색’은 Demo의 독립 메뉴 항목에는 없었다.

iOS 앱 바이너리의 최소 버전은 15.0이다. 시스템 메뉴를 지원하지 않는 호스트의 CanvasKit 대체 경로는 자동 테스트로 확인했다. iOS 15 런타임에서 화면을 직접 확인하지는 못했다.

## 설계 당시 검토한 범위

**Android에서는 설치된 텍스트 처리 앱을 조회해 지금 쓰는 CanvasKit 메뉴에 넣을 수 있다. iOS에서는 UIKit이 실제 편집 메뉴를 구성하는 순간에 제안 항목을 받아 그 메뉴 안에서 조합할 수 있다.** 앱이 선택한 한글을 번역한다는 같은 기능도 Android에서는 설치된 처리 앱이 버튼으로 나타날 수 있고, iOS에서는 현재 입력 뷰와 OS가 제공하는 메뉴에 따라 달라진다. [Android 텍스트 처리 인텐트](https://developer.android.com/reference/android/content/Intent#ACTION_PROCESS_TEXT) · [Apple 편집 메뉴 델리게이트](https://developer.apple.com/documentation/uikit/uieditmenuinteractiondelegate/editmenuinteraction%28_%3Amenufor%3Asuggestedactions%3A%29)

| 원하는 동작 | Android | iOS |
| --- | --- | --- |
| 기존 CanvasKit 메뉴에서 항목 추가·제거·재정렬 | 지금도 `contextMenuBuilder`로 가능. 설치된 처리 앱 목록은 네이티브 연결이 필요하다. | 같은 빌더를 쓸 수 있다. 사전·공유처럼 공개 API로 직접 실행할 수 있는 기능은 개별 연결이 가능하다. |
| 이번 선택에 쓸 수 있는 외부·시스템 작업 조회 | API 23+에서 `ACTION_PROCESS_TEXT`와 `text/plain`을 처리하는 Activity를 조회할 수 있다. 복사·붙여넣기는 필드·클립보드 상태로 판단한다. 전화번호 등의 스마트 제안은 `TextClassifier`의 별도 기능이다. [Android 인텐트](https://developer.android.com/reference/android/content/Intent#ACTION_PROCESS_TEXT) · [분류 결과의 작업 목록](https://developer.android.com/reference/android/view/textclassifier/TextClassification#getActions()) | iOS 16+에서 앱이 소유한 `UIEditMenuInteraction`의 델리게이트가 현재 responder 체인의 `suggestedActions`를 받는다. 임의 문자열만 전달해 모든 앱의 편집 명령을 사전에 열거하고 CanvasKit에서 실행하는 공개 계약은 확인되지 않았다. [UIKit 편집 메뉴](https://developer.apple.com/documentation/uikit/uieditmenuinteraction) |
| OS가 제공하는 항목에 앱 버튼 추가 | 실제 WebView가 HTML 선택을 맡으면 그 WebView가 메뉴를 연다. CanvasKit이 선택을 맡을 때는 조회 결과와 앱 버튼을 기존 툴바에서 합칠 수 있다. | 앱이 소유한 편집 메뉴에서는 받은 `UIMenuElement`와 앱의 `UIAction`으로 `UIMenu`를 반환한다. WebKit이 소유한 HTML 선택 메뉴에는 다른 경로가 적용된다. [UIKit 메뉴 구성](https://developer.apple.com/documentation/uikit/uieditmenuinteractiondelegate/editmenuinteraction%28_%3Amenufor%3Asuggestedactions%3A%29) · [WKUIDelegate](https://developer.apple.com/documentation/webkit/wkuidelegate) |

## Flutter는 어떻게 했나

| 경로 | Flutter의 동작 |
| --- | --- |
| Android 편집 필드 | `EditableTextState`가 초기화 때 `DefaultProcessTextService.queryTextActions()`를 호출한다. 엔진의 `ProcessTextPlugin`이 `PackageManager.queryIntentActivities`로 Activity를 찾아 ID와 기기 언어의 표시명을 돌려준다. 유효한 선택이 있고 비밀번호가 아니면 프레임워크가 기본 편집 버튼 뒤에 결과를 붙여 툴바를 그린다. 앱 작성자는 `contextMenuBuilder`에서 `state.contextMenuButtonItems`를 가공할 수 있다. [Flutter EditableText](https://github.com/flutter/flutter/blob/71e4717a61786faab4c7aa39825989305ed29e8a/packages/flutter/lib/src/widgets/editable_text.dart#L3297-L3353) · [Android 엔진 플러그인](https://github.com/flutter/flutter/blob/71e4717a61786faab4c7aa39825989305ed29e8a/engine/src/flutter/shell/platform/android/io/flutter/plugin/text/ProcessTextPlugin.java) |
| Android 실행과 읽기 전용 본문 | 버튼을 누르면 엔진이 해당 Activity를 명시해 선택 문자열과 `EXTRA_PROCESS_TEXT_READONLY`를 넘긴다. 처리기가 성공 결과로 문자열을 돌려주고 편집이 허용되면 필드에 반영한다. `SelectableRegion`은 `readOnly: true`로 보내고 본문을 수정하지 않는다. Flutter 앱 템플릿에는 이 조회용 `<queries>`가 있다. [Flutter SelectableRegion](https://github.com/flutter/flutter/blob/71e4717a61786faab4c7aa39825989305ed29e8a/packages/flutter/lib/src/widgets/selectable_region.dart#L1769-L1789) · [Flutter Android 매니페스트](https://github.com/flutter/flutter/blob/71e4717a61786faab4c7aa39825989305ed29e8a/packages/flutter_tools/templates/app/android.tmpl/app/src/main/AndroidManifest.xml.tmpl#L34-L45) |
| iOS 16+ 편집 가능한 Material·Cupertino 입력란 | 기본 빌더가 `SystemContextMenu.isSupportedByField`를 보고 `SystemContextMenu.editableText`를 선택한다. Dart가 현재 상태에 맞는 항목 종류와 선택 사각형을 보낸다. 엔진은 실제 first responder인 `FlutterTextInputView`에서 `UIEditMenuInteraction`을 열고, 받은 제안에서 복사·붙여넣기 같은 명령을 찾아 요청된 순서대로 구성한다. 사전·공유 등은 별도 핸들러로 연결하고 앱의 맞춤 항목은 콜백 ID가 있는 `UIAction`으로 만든다. UIKit 제안 목록 전체를 Dart로 보내는 단계는 없다. [Flutter 시스템 메뉴](https://github.com/flutter/flutter/blob/71e4717a61786faab4c7aa39825989305ed29e8a/packages/flutter/lib/src/widgets/system_context_menu.dart#L69-L189) · [iOS 엔진 메뉴 구성](https://github.com/flutter/flutter/blob/71e4717a61786faab4c7aa39825989305ed29e8a/engine/src/flutter/shell/platform/darwin/ios/framework/Source/FlutterTextInputPlugin.mm#L965-L1053) |
| iOS 읽기 전용 입력란·본문 | 읽기 전용 입력란은 시스템 메뉴 대상에서 제외한다. Material `SelectableText`와 `SelectionArea`도 기본 빌더에서 Flutter의 적응형 툴바를 연다. 따라서 같은 iPhone에서도 편집란과 여러 문단의 본문은 메뉴가 다를 수 있다. [지원 조건](https://api.flutter.dev/flutter/widgets/SystemContextMenu/isSupportedByField.html) · [SelectableText 기본 빌더](https://github.com/flutter/flutter/blob/71e4717a61786faab4c7aa39825989305ed29e8a/packages/flutter/lib/src/material/selectable_text.dart#L446-L451) · [SelectionArea 기본 빌더](https://github.com/flutter/flutter/blob/71e4717a61786faab4c7aa39825989305ed29e8a/packages/flutter/lib/src/material/selection_area.dart#L102-L110) |

Flutter 앱에서 **iOS 시스템 메뉴를 직접 구성**하는 진입점은 `SystemContextMenu.getDefaultItems(state)`와 `SystemContextMenu.editableText(items: …)`다. 앱은 기본 항목 목록을 필터링하거나 순서를 바꾸고 `IOSSystemContextMenuItemCustom`을 추가할 수 있다. 여기서 읽는 목록은 Flutter가 필드 상태로 계산한 기본값이다. UIKit이 현재 responder에 대해 제안한 명령 객체는 네이티브 델리게이트 안에서 다룬다. [Flutter 시스템 메뉴 위젯](https://api.flutter.dev/flutter/widgets/SystemContextMenu-class.html) · [Flutter iOS 구현](https://github.com/flutter/flutter/blob/71e4717a61786faab4c7aa39825989305ed29e8a/engine/src/flutter/shell/platform/darwin/ios/framework/Source/FlutterTextInputPlugin.mm#L965-L1053)

## 설계 기준 시점의 Urivf 구현

1. **선택과 메뉴 표시.** 현재 네이티브 앱 기본값은 CanvasKit 선택·손잡이·확대경·메뉴다. 명시적 `selectionInteractionMode: 'auto'`와 기본 UI 조합에서는 WebView에 HTML 선택을 위임할 수 있다. Android에는 `text_selection` 명령과 floating `ActionMode`가 있지만, Kotlin의 `onPrepareActionMode`는 메뉴를 비우고 TS가 전달한 표시명과 활성 상태만 채운다. 기본 Material·Cupertino 빌더는 CanvasKit 툴바를 만든다. [현재 기본 정책](work4.md) · [선택 모드 판정](Urivf/src/hosting/interaction.ts) · [Android 툴바](Urivf/platform/android/src/main/java/dev/urivf/platform/TextSelectionController.kt)
2. **조회 계약은 이미 있다.** Core에 `ProcessTextAction(id, label)`, `queryTextActions()`, `processTextAction(id, text, readOnly)`와 선택적 메서드 채널 `flutter/processtext`가 있다. SDK가 이 채널의 호스트 핸들러를 등록하지 않아 기본 조회는 빈 배열로 끝난다. Android 플랫폼 라이브러리 매니페스트도 비어 있다. [Core 서비스](Urivf/src/services/process-text.ts) · [SDK 메시지 등록](Urivf/sdk/src/backends/browser/platform-messages.ts) · [플랫폼 매니페스트](Urivf/platform/android/src/main/AndroidManifest.xml)
3. **위젯별로 채울 곳이 다르다.** `SelectableRegionState`에는 조회 결과를 읽기 전용 버튼으로 붙이는 코드가 있지만, 비동기 조회 완료 시 열린 툴바를 갱신하지 않는다. `EditableTextState`는 처리 앱을 조회하지 않고 사전·웹 검색·공유·Live Text 콜백도 `null`이다. Material `SelectableText`는 읽기 전용 `EditableText`를 쓰고 Core `SelectableText`는 복사·전체 선택을 직접 구성한다. 영역의 Android 공유 버튼은 `Share.invoke`를 호출하지만 현재 SDK에 대응 핸들러가 없다. [EditableText](Urivf/src/framework/widgets/editable-text.ts) · [SelectableRegion](Urivf/src/framework/widgets/selectable-region-state.ts) · [Material SelectableText](packages/material/src/selectable-text.ts) · [Core SelectableText](Urivf/src/framework/widgets/selectable-text.ts) · [호스트 명령 처리](Urivf/sdk/src/runtime/os-services.ts)
4. **iOS의 편집기 소유권.** 일반 입력란의 입력·IME는 WKWebView의 DOM 편집기가 맡는다. 플랫폼 뷰에서 쓰는 UIKit 편집기는 별개다. 현재 Tauri 어댑터는 Android에서만 네이티브 선택 UI를 연결하고, iOS 앱 템플릿의 최소 버전은 15.0이다. Flutter 엔진처럼 앱이 활성 네이티브 텍스트 입력 뷰를 소유한다고 가정하면 안 된다. [DOM 편집기](Urivf/sdk/src/backends/browser/interaction.ts) · [Tauri 연결](Urivf/sdk/src/backends/tauri.ts) · [iOS 플랫폼 뷰](Urivf/platform/ios/platform_views.rs) · [Xcode 템플릿](Urivf/sdk/tooling/cli/templates/platforms/ios/App.xcodeproj/project.pbxproj)

## 최초 구현 계획

### 1. Android 처리 앱을 기본 메뉴와 맞춤 빌더에 제공

1. 플랫폼 라이브러리 매니페스트에 `<queries><intent>`로 `android.intent.action.PROCESS_TEXT`와 MIME `text/plain`을 선언한다. 라이브러리 매니페스트 병합을 사용하면 기존 앱과 신규 앱이 같은 선언을 받는다. 앱은 최소 API 24이며 Android 11 이상 패키지 가시성에 맞게 조회 범위를 한정한다. [Android 라이브러리의 조회 선언](https://developer.android.com/training/package-visibility/declaring)
2. 앱의 `BinaryMessenger` → SDK의 `flutter/processtext` 핸들러(`StandardMethodCodec`) → Android Tauri 명령 → Kotlin 처리기로 연결한다. 기존 `text_selection` 명령, 호스트 창 권한 검사, 플러그인 등록을 재사용할 수 있다. 조회 결과를 SDK에서 `Map<string, string>`으로 변환한다. Kotlin은 실행 가능한 Activity만 제공하고, 같은 표시명의 앱도 구분되도록 패키지와 클래스에 대응하는 ID를 사용한다. 조회에는 선택 문자열이 필요 없다. 실행할 때 유효한 ID의 명시적 인텐트에만 선택 문자열과 읽기 전용 여부를 담는다. [Rust 명령](Urivf/platform/android/commands.rs) · [Tauri 권한 생성](Urivf/sdk/tooling/cli/src/tauri-host.mjs) · [Kotlin 진입점](Urivf/platform/android/src/main/java/dev/urivf/platform/SafeAreaPlugin.kt)
3. `EditableTextState`, `SelectableRegionState`, 독립 Core `SelectableTextState`의 `contextMenuButtonItems`에 처리 앱을 합친다. 먼저 기본 항목을 보여주고 조회가 끝나면 같은 선택의 열린 메뉴만 갱신한다. 빈 선택·비밀번호·선택 비활성 필드는 외부 처리 대상에서 제외한다. 앱은 기존 `contextMenuBuilder`와 `AdaptiveTextSelectionToolbar.buttonItems`를 사용한다. 앱별 필터·정렬에 필요한 경우 기존 버튼 모델에 선택적인 처리 앱 ID를 노출하고, 표시명은 화면 출력에만 쓴다. `contextMenuBuilder: null`과 맞춤 빌더가 지정한 항목 구성을 존중한다. [버튼 모델](Urivf/src/framework/widgets/context-menu-button-item.ts) · [적응형 메뉴](packages/material/src/adaptive-text-selection-toolbar.ts)
4. 외부 Activity가 열리면 메뉴는 닫히지만 결과 요청은 복귀할 때까지 유지한다. 실행 당시의 필드·컨트롤러·revision·UTF-16 선택 범위를 저장한다. 복귀 시 같은 편집 대상과 선택이 유효하고 읽기 전용·비밀번호·IME 조합 중이 아닐 때만 `userUpdateTextEditingValue`를 통해 원래 범위를 한 번 치환한다. 취소·응답 없음(`null`)과 유효한 빈 문자열(`''`, 선택 삭제)을 구분한다. 화면 전환·필드 교체·Activity 파괴·처리 앱 제거 시 요청을 정리한다. 조회 전용 본문은 결과가 와도 수정하지 않는다. [기존 편집 적용 경로](Urivf/src/framework/widgets/editable-text.ts)

Android의 **공유**는 선택 문자열을 `ACTION_SEND`로 시스템 Sharesheet에 보낼 수 있는 경우 하나의 버튼으로 제공한다. 공유 대상 앱을 처리 앱 목록에 섞으면 같은 서비스가 중복 표시될 수 있다. **스마트 선택**은 전화·지도 같은 문맥 제안까지 필요할 때 별도로 추가한다. API 28+에서는 `TextClassification.getActions()`의 `RemoteAction`을 현재 선택에 한해 실행할 수 있다. 이 기능은 선택 내용을 분류기에 전달하므로 일반 처리 앱 목록 조회와 실행 시점을 구분한다. [Android 공유](https://developer.android.com/training/sharing/send) · [TextClassification](https://developer.android.com/reference/android/view/textclassifier/TextClassification#getActions())

### 2. iOS에서 선택은 Urivf가 그리고 메뉴만 UIKit으로 표시

iOS 16 이상에서 가능한 조합이다. Urivf가 길게 누르기와 손잡이 드래그를 처리하고 선택 범위·강조·캐럿·손잡이·확대경을 CanvasKit으로 그린다. 사용자가 손을 떼고 기존 `SelectionOverlay.showToolbar` 경로가 열릴 때 UIKit 메뉴를 선택한 빌더가 현재 선택 위치와 항목을 iOS 호스트로 보낸다. `UIEditMenuInteraction`은 WKWebView에 붙인다. 텍스트 서비스에는 해당 메뉴의 선택 문자열을 담은 읽기 전용 `UITextView`를 명령 대상으로 전달한다. 이 뷰는 터치를 받거나 편집 포커스를 요청하지 않으며 메뉴가 닫힐 때 제거된다. [Urivf 선택 오버레이](Urivf/src/framework/widgets/selection-overlay.ts) · [Apple 편집 메뉴](https://developer.apple.com/documentation/uikit/uieditmenuinteraction)

메뉴 앵커는 선택 끝점과 보이는 영역으로 계산해 interaction을 설치한 뷰의 **UIKit 포인트**로 변환한다. 스크롤로 위치만 바뀌면 `updateVisibleMenuPosition(animated:)`으로 옮긴다. 손잡이를 다시 잡으면 메뉴를 닫고 Urivf가 드래그와 확대경을 처리한다. 시스템이 메뉴를 닫았다는 알림은 편집 필드의 `hideToolbar(false)`처럼 메뉴만 정리하는 경로로 돌려 선택과 손잡이를 보존한다. [Urivf 편집 필드](Urivf/src/framework/widgets/editable-text.ts) · [UIKit 메뉴 위치 지정](https://developer.apple.com/documentation/uikit/uieditmenuinteractiondelegate/editmenuinteraction%28_%3Atargetrectfor%3A%29)

- **현재 기본 메뉴에서 쓸 항목.** 공개 API로 실행할 기능부터 연결한다. 예를 들어 선택한 단어에 `dictionaryHasDefinition(forTerm:)`이 참이면 ‘사전’을 표시하고 `UIReferenceLibraryViewController`로 정의를 연다. ‘공유’는 사용자가 눌렀을 때 선택 문자열로 `UIActivityViewController`를 연다. 읽기 전용 본문도 사용할 수 있고, 두 항목 모두 비밀번호·빈 선택에서는 숨긴다. 사전의 제공 여부와 UIKit이 편집 메뉴에 추천하는 ‘찾아보기’의 의미는 다를 수 있다. [Apple 사전 조회](https://developer.apple.com/documentation/uikit/uireferencelibraryviewcontroller/dictionaryhasdefinition%28forterm%3A%29) · [Apple 공유 시트](https://developer.apple.com/documentation/uikit/uiactivityviewcontroller)
- **명령을 실행할 대상.** 빌더는 현재 선택에서 허용된 항목 ID·제목·순서를 보낸다. ‘복사’ 등은 UIKit의 `UIAction`에서 해당 세션의 Urivf 콜백을 호출할 수 있다. 따라서 여러 문단의 읽기 전용 본문에도 키보드를 띄우지 않고 같은 모양의 UIKit 메뉴를 제공할 수 있다. 편집 필드의 잘라내기·붙여넣기는 현재 선택·읽기 전용 상태·클립보드 권한을 기존 편집 경로에서 확인한다. UIKit 표준 명령이 같은 선택에 올바르게 작동하는 경우에는 해당 명령을 한 번만 넣는다. [Apple 델리게이트 계약](https://developer.apple.com/documentation/uikit/uieditmenuinteractiondelegate/editmenuinteraction%28_%3Amenufor%3Asuggestedactions%3A%29)
- **시스템 제안의 조건.** 메뉴를 띄우는 데는 Urivf의 앵커와 앱이 제공하는 액션으로 충분하다. ‘번역’이나 ‘찾아보기’ 같은 UIKit 고유 제안은 현재 뷰·responder 체인과 실제 선택에 따라 달라진다. 캔버스의 범위와 네이티브 명령이 참조하는 선택의 일치를 확인한 제안만 포함한다. 편집 중에는 WKWebView의 기존 입력 포커스와 한글 조합을 유지한다. iOS 15 또는 UIKit 메뉴를 표시할 수 없는 호스트에서는 CanvasKit 메뉴를 쓰고, 명시적으로 HTML에 선택을 맡긴 경우에는 WebKit이 메뉴를 연다. [Urivf의 UIKit 접근 예](Urivf/platform/ios/viewport.rs) · [UIKit 메뉴 제안](https://developer.apple.com/documentation/uikit/uieditmenuinteractiondelegate/editmenuinteraction%28_%3Amenufor%3Asuggestedactions%3A%29)

구현 시 현재 Android 전용인 Tauri 선택 명령의 OS 분기와 CLI가 생성하는 창별 capability에 iOS를 연결한다. UIKit 버전·호스트 지원은 SDK가 노출하고, 해당 시점의 편집 대상·화면 좌표를 확인한 네이티브 응답으로 메뉴 표시 성공을 결정한다. UIKit과 CanvasKit 중 선택한 쪽만 열고 세션 종료·필드 교체 시 네이티브 콜백을 해제한다. [현재 Rust 명령](Urivf/platform/android/commands.rs) · [Capability 생성](Urivf/sdk/tooling/cli/src/tauri-host.mjs)

### 3. 앱에서 메뉴를 구성하는 예

Android 호스트 연결 후에는 아래처럼 **현재 선택에 쓸 수 있는 기본·처리 앱 항목을 유지하면서** 앱 버튼을 앞에 둘 수 있다. 사용 중인 Urivf의 빌더 형태이며 `saveSelection`은 앱이 제공하는 콜백이다. 필터나 재정렬도 이 배열에서 한다. Apple 앱에서 이 항목들을 시스템 메뉴로 표시하는 호출 예는 위의 ‘iPhone과 Mac에서 사용하기’에 있다. [현재 Demo의 맞춤 메뉴](sample/urivf-demo-app/src/text-selection-screen.ts)

```ts
contextMenuBuilder: (_context, state) =>
  AdaptiveTextSelectionToolbar.buttonItems({
    anchors: state.contextMenuAnchors,
    buttonItems: [
      ...(state.copyEnabled
        ? [new ContextMenuButtonItem({ label: '메모에 저장', onPressed: saveSelection })]
        : []),
      ...state.contextMenuButtonItems,
    ],
  })
```

## 데스크톱 네이티브 앱

Windows WebView2는 실제 우클릭 시 `ContextMenuRequested.MenuItems`를 전달하고 WebKitGTK는 `context-menu` 시그널에서 제안 메뉴를 편집하게 한다. macOS AppKit은 뷰에 발생한 이벤트의 `menu(for:)`로 문맥 메뉴를 요청한다. 세 경로 모두 실제 뷰·이벤트에 종속되므로 CanvasKit의 선택 문자열만으로 조회 가능한 공통 OS 목록으로 간주할 수 없다. 기본 데스크톱 빌더는 기존 항목을 계속 제공한다. Mac에서 시스템 메뉴 빌더를 선택하면 같은 위젯의 항목으로 AppKit 메뉴를 구성한다. 다른 responder의 선택을 참조할 수 있는 명령은 이 메뉴에서 제외한다. [Windows WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/context-menus) · [WebKitGTK](https://webkitgtk.org/reference/webkit2gtk/stable/signal.WebView.context-menu.html) · [macOS AppKit](https://developer.apple.com/documentation/appkit/nsview/menu%28for%3A%29)

## 구현 후 완료 기준

| 실제 Demo에서 확인할 조건 | 통과 기준 |
| --- | --- |
| Android에 텍스트 처리 앱이 0개 또는 1개 이상 설치된 경우 | 병합된 앱 매니페스트에 조회 선언이 있고, 0개면 기본 버튼만 보인다. 처리기가 있으면 기기의 실제 표시명이 기본·맞춤 메뉴에 한 번씩 나타난다. 앱 버튼과 순서를 바꿔도 올바른 처리기가 실행된다. |
| Android 편집·읽기 전용·취소·앱 복귀 | Material·Cupertino 편집 필드에서 선택한 한글·이모지 범위만 한 번 교체된다. Material·Core `SelectableText`와 여러 문단 `SelectionArea`는 선택 원문만 전달한다. 빈 결과·취소·선택 변경·다른 필드로 이동·늦은 결과를 구별하고 비밀번호가 외부로 전달되지 않는다. |
| iOS 16+ iPhone의 편집 필드와 읽기 전용 본문 | 시스템 메뉴 빌더에서는 Urivf의 강조와 손잡이 위에 실제 UIKit 메뉴 하나가 뜬다. 다른 필드에 다른 문자열을 두고 복사가 현재 선택만 반환하는지, 붙여넣기가 해당 편집 필드만 바꾸는지 확인한다. 본문은 키보드 없이 여러 문단을 복사한다. 손잡이 재드래그·메뉴 해제·스크롤 후 앵커·한글 조합과 포커스를 확인한다. 기기가 제공한 시스템 제안은 해당 선택에서 한 번 실행된다. |
| 하위 버전·읽기 전용·명시적 HTML 선택 | iOS 15 또는 시스템 메뉴를 열 수 없는 편집기에서 CanvasKit 메뉴로 계속 작업한다. `'auto'`로 HTML이 선택을 소유한 필드에는 툴바가 겹치지 않고, 메뉴를 끈 필드에서는 열리지 않는다. |

검증은 패키징된 Demo의 `Text selection` 화면에서 수행한다. Android는 결과를 돌려주는 처리기를 포함해 에뮬레이터 또는 기기에서 확인하고, iOS는 실제 WKWebView가 있는 iPhone에서 확인한다. 각 테스트의 제한 시간은 20분이다. [Demo 선택 화면](sample/urivf-demo-app/src/text-selection-screen.ts)
