# 텍스트 선택 기본값과 HTML 선택 구현 기록

## 현재 기본값 · 2026-12-04

텍스트 선택, 캐럿, 손잡이, 확대경은 웹과 앱 모두 CanvasKit에서 처리한다. iOS 16 이상 앱의 기본 텍스트 컨텍스트 메뉴는 UIKit이 표시한다. iOS 15와 Android·Windows·macOS·Linux 앱의 기본 메뉴는 CanvasKit이 그린다. 데스크톱 브라우저에서는 기본 우클릭 메뉴에 현재 선택을 전달한다. 모바일 브라우저의 길게 누르기와 손잡이 드래그는 CanvasKit 선택 제스처를 따른다. [Apple 메뉴 정책](work5.md)

옵션을 생략하면 이 기본 정책이 적용된다. `selectionInteractionMode: 'framework'`는 웹에서도 CanvasKit 메뉴를 사용한다. `selectionInteractionMode: 'auto'`를 명시하면 맞춤 선택 UI를 지정하지 않은 위젯에서 선택을 HTML에 맡길 수 있다. 데스크톱 웹에서 `BrowserContextMenu.disableContextMenu()`를 호출하면 기본 텍스트 메뉴도 CanvasKit에서 제공한다. 입력, 한글 조합, 키보드 연결은 호스트의 편집 서비스를 사용한다.

Android 13 에뮬레이터의 Demo에서 길게 누를 때 CanvasKit 확대경이 표시되고 손을 떼면 CanvasKit 복사 메뉴가 열렸다. 읽기 전용 필드의 한글 샘플에서 선택 전후 획의 세로 이동은 0물리 픽셀이었다. Windows 앱에서는 입력란을 드래그해 한글을 선택한 뒤 우클릭하면 CanvasKit 복사 메뉴가 열렸다. Edge에서는 실제 브라우저 메뉴의 잘라내기·복사·붙여넣기를 확인했고, 읽기 전용 본문과 여러 문단에서 선택한 문자열이 브라우저 메뉴에 전달됐다.

## HTML을 기본값으로 사용했던 구현 기록

이후 절은 HTML을 기본값으로 적용해 검증한 당시의 계획과 결과다. 사용자 요청에 따라 당시 Apple 플랫폼 실행 검증은 생략했다.

**코드 기준** `8b408a9`

기본 설정에서는 웹의 브라우저와 Android·iOS·Windows·macOS·Linux 앱의 주 WebView가 텍스트 선택을 처리한다. Urivf는 CanvasKit으로 글자를 그리고 선택 가능한 원문과 위치를 HTML에 제공한다. DOM이 선택을 맡으면 그 범위와 방향을 컨트롤러와 위젯 콜백에 반영한다. 앱이 선택 UI를 직접 지정하면 첫 제스처부터 해당 위젯의 선택을 Urivf가 처리한다.

선택 강조, 캐럿, 손잡이, 텍스트 컨텍스트 메뉴, 확대경은 **같은 기기·같은 호스트에서 일반 HTML에 같은 입력을 했을 때**를 기준으로 한다. 예를 들어, 해당 WebView가 손잡이를 끄는 동안 확대경을 표시하면 Urivf에서도 같은 시점에 보이고 닫혀야 한다. 마우스로 드래그할 때 확대경을 제공하지 않는 환경에서는 선택 강조만으로 정상이다. [Tauri의 플랫폼별 WebView](https://v2.tauri.app/reference/webview-versions/)

## 1. 공개 API와 위젯별 선택 정책

Material `TextField`·`CupertinoTextField`, Material·Core `SelectableText`(일반·`.rich`), `SelectionArea`의 옵션에 `selectionInteractionMode?: 'auto' | 'framework'`를 추가한다. 기본값은 `'auto'`다. 기존 앱은 메뉴나 확대경을 지정하던 코드만으로 해당 위젯의 기본 브라우저 선택 UI를 끌 수 있다.

| 앱에서 넘긴 옵션 | 선택 제스처와 UI |
| --- | --- |
| 생략 또는 `'auto'`, 맞춤 옵션 없음 | 해당 영역에서 DOM 선택이 가능하고 View 정책이 허용하면 HTML이 맡는다. `onSelectionChanged`만 지정해도 같은 동작이다. |
| `contextMenuBuilder: buildMenu` | Urivf가 선택하고 `buildMenu`로 메뉴를 그린다. 손잡이와 확대경은 해당 위젯의 기본 설정을 쓴다. |
| `magnifierConfiguration: myLens` 또는 `selectionControls: myControls` | Urivf가 선택하고 지정한 확대경 또는 컨트롤을 사용한다. 나머지는 위젯의 기본 설정을 따른다. 맞춤 옵션을 함께 주면 모두 적용한다. |
| `contextMenuBuilder: null` 또는 `magnifierConfiguration: TextMagnifierConfiguration.disabled` | Urivf가 선택을 계속 처리하면서 명시적으로 끈 메뉴 또는 확대경만 숨긴다. |
| `selectionInteractionMode: 'framework'` | 빌더를 생략해도 Urivf가 선택을 맡는다. 기본 Material·Cupertino UI를 쓰거나 위 옵션을 조합할 수 있다. |

예를 들어 메시지 입력란의 메뉴만 바꾸는 호출은 다음과 같다.

```ts
new TextField({
  id: 'message',
  contextMenuBuilder: buildMessageMenu,
})
```

**판정 순서.** 위젯의 활성 상태와 `enableInteractiveSelection: false` 등 기존 선택 제한을 먼저 적용한다. 선택이 허용되면 명시한 `'framework'` 또는 표의 맞춤·해제 옵션이 Urivf 처리를 결정한다. 나머지 `'auto'`는 DOM에 위임하고, 호스트나 해당 영역에서 DOM 선택을 제공할 수 없으면 기존 Urivf 경로를 쓴다. 읽기 전용·비밀번호의 편집·복사·잘라내기 제한은 두 모드 모두에 적용한다. `undefined`는 생략으로 보고, 기존에 `null`이 기본값을 뜻하는 `selectionControls`나 `SelectionArea.magnifierConfiguration`은 그 의미를 유지한다. [Material 입력란](packages/material/src/text-field.ts) · [Cupertino 입력란](packages/cupertino/src/text-field.ts) · [SelectionArea](packages/material/src/selection-area.ts)

### DOM이 선택을 맡는 위젯

| 대상 | 선택을 맡는 요소와 Urivf의 역할 |
| --- | --- |
| 기본 Material·Cupertino 입력란 | 단일 행은 `input`, 여러 줄은 `textarea`가 첫 입력부터 받는다. 읽기 전용 입력란은 선택·복사를 허용하고, 편집 가능한 입력란은 입력·조합·잘라내기·붙여넣기를 기존 컨트롤러와 동기화한다. |
| 기본 `SelectionArea` | 영역에 등록된 문단들의 원문을 하나의 편집 불가능한 DOM 컨테이너에 둔다. 첫 문단 중간부터 다음 문단 중간까지 양방향으로 선택·복사할 수 있어야 한다. |
| 기본 Material·Core `SelectableText` 및 `.rich` | 독립된 읽기 전용 DOM 선택 영역으로 연결한다. Material의 내부 `EditableText`와 Core의 `TextSelectionController`에 각각 선택을 반영하고, 서식 구간과 원문 위치를 보존한다. [Material 구현](packages/material/src/selectable-text.ts) · [Core 구현](Urivf/src/framework/widgets/selectable-text.ts) |

## 2. 구현 순서

### 1단계 · 기본 입력란

1. **공개 옵션을 기본 빌더 적용 전에 해석한다.** Material·Cupertino가 내부 메뉴·컨트롤·확대경을 채우기 전에 1절의 규칙으로 처리 주체를 정해 `EditableText` 또는 읽기 전용 영역에 전달한다. 기존 `preferNativeTouchSelection`을 쓰는 호출도 호환되게 연결한다. 현재 iOS 또는 데스크톱 웹에 묶인 서비스 판정과 iOS 전용 `beginNativeTouchSelection` 분기를 웹·Tauri 공용 입력 경로에 연결한다. 웹의 `BrowserContextMenu`와 현재 View의 정책을 반영한다. [서비스 구성](Urivf/sdk/src/backends/browser/services.ts) · [메뉴 정책](Urivf/src/services/browser-context-menu.ts) · [편집 연결 계약](Urivf/src/hosting/interaction.ts)
2. **첫 포인터 입력 전에 대상을 정한다.** DOM이 맡는 필드는 포커스 전부터 보이는 범위와 클리핑을 HTML에 반영한다. 해당 요소의 터치·마우스 입력은 캔버스의 `preventDefault()`, 포커스 이동, 포인터 캡처를 건너뛴다. Urivf가 맡는 필드는 선택용 DOM을 포인터 대상에서 빼고 해당 영역의 기본 `contextmenu`를 억제한다. 길게 누르기·드래그·우클릭을 위젯에 전달해 한 제스처를 한 곳에서 처리한다. 현재 라우트와 실제 히트 영역을 기준으로 라우팅하고, 인접 필드·버튼·스크롤과 위젯 탭·포커스 콜백을 보존한다. [입력 라우팅](Urivf/sdk/src/backends/browser/input.ts)
3. **선택 제스처와 텍스트 입력을 분리한다.** DOM이 선택을 맡는 필드는 실제 `input`·`textarea`를 쓰도록 `EditContext` 선택 조건을 조정하고, 글꼴·줄바꿈·내부 스크롤을 CanvasKit과 맞춘다. Urivf가 선택을 맡아도 편집 연결을 유지해 포커스·가상 키보드·한글 IME 입력이 이어지게 한다. 두 경로 모두 키보드나 앱에서 바뀐 선택의 UTF-16 범위와 방향을 DOM과 컨트롤러에 한 번씩 반영한다. 조합 중 불필요한 값 재설정을 피하고 접근성 트리에는 편집기를 한 번만 노출한다. 편집기 생성과 위치 갱신은 접근성 트리 발행 여부와 독립적으로 동작해야 한다. [DOM 편집기](Urivf/sdk/src/backends/browser/interaction.ts) · [Core 편집기](Urivf/src/framework/widgets/editable-text.ts)
4. **한 선택에 UI가 하나만 열리게 한다.** DOM이 선택을 맡으면 Core의 캐럿·선택 강조·손잡이·툴바·확대경과 Android 브리지의 `ActionMode`·`Magnifier` 세션을 열지 않는다. Urivf가 맡으면 위젯의 빌더와 컨트롤이 표시를 결정한다. DOM 선택을 제공하는 호스트에서는 맞춤 모드의 확대경과 적응형 메뉴도 CanvasKit으로 그린다. 다른 호스트에서는 기존 확대경 구현 선택을 따른다. 선택 중 모드나 옵션이 바뀌면 진행 중인 제스처와 이전 UI를 정리하고 유효한 선택 범위를 보존한 뒤 다음 제스처부터 새 정책을 적용한다. 포커스 이동, 편집 요소 교체, 라우트 종료 시 소유한 세션과 리스너를 해제한다. [선택 오버레이](Urivf/src/framework/widgets/selection-overlay.ts) · [Android 선택 브리지](Urivf/sdk/src/backends/tauri-text-selection.ts)

### 2단계 · 읽기 전용 본문과 여러 문단

현재 데스크톱 웹은 우클릭한 단어 하나를 DOM에 복사한 뒤 선택한다. 터치로 시작하거나 마우스로 여러 문단을 드래그하려면 **포인터를 누르기 전부터 원문이 DOM에 있어야 한다.** 기본 `SelectionArea`는 `MultiSelectableSelectionContainerDelegate`의 문단 등록·순서를 사용하고, 독립 `SelectableText`는 같은 배치와 범위 변환을 한 문단에 적용한다. 각 위젯의 공개 옵션에 1절의 규칙을 적용한다. Urivf가 맡는 본문은 투명한 DOM 선택 대상을 등록하지 않고 기존 읽기 전용 컨트롤러·영역 위임을 사용한다. 영역의 포커스·키보드·메뉴 등록과 해제를 현재 View에 연결한다. DOM 소유 영역에서는 기존 우클릭용 요소와 Core 오버레이가 같은 입력을 가로채지 않게 한다. [문단 선택 위임](Urivf/src/framework/widgets/selectable-region.ts) · [영역 상태](Urivf/src/framework/widgets/selectable-region-state.ts) · [현재 우클릭 처리](Urivf/sdk/src/backends/browser/selection-context-menu.ts)

### 여러 문단의 DOM 구성과 선택 동기화

- **문단 순서와 배치.** 영역마다 편집 불가능한 DOM 컨테이너 하나를 두고, 등록된 문단을 Core의 선택 순서대로 배치한다. `Text.rich`의 서식 구간은 같은 문단의 하위 `span`으로 표현한다. 화면에 보이는 글자는 CanvasKit이 그리고, DOM은 선택 강조와 손잡이를 맡는다. 글꼴·행간·줄바꿈·쓰기 방향·클리핑을 맞춰 누르거나 클릭한 글자와 실제 선택된 글자가 일치하게 한다. 접근성 트리에는 각 문단이 한 번만 노출되어야 한다. [문단 조각과 원문 범위](Urivf/src/framework/rendering/paragraph-fragment.ts)
- **선택 범위와 복사.** 해당 영역에서 시작한 `selectionchange`를 받아 `anchorNode/anchorOffset`과 `focusNode/focusOffset`을 각각 문단 조각과 원문 UTF-16 위치로 변환한다. 양 끝이 다른 문단에 있거나 역방향으로 드래그해도 시작 방향을 보존한다. 같은 범위로 Core 선택과 `onSelectionChanged`를 갱신하고 복사도 한 번만 처리한다. 현재 Core는 자식 선택 문자열을 `join('')`으로 결합한다. DOM 블록 경계에서 추가되는 줄바꿈과 원문에 있던 개행을 구분하고, 필요하면 해당 영역의 `copy` 이벤트에서 `text/plain`을 Core의 선택 문자열과 맞춘다. [선택 문자열 조립](Urivf/src/framework/widgets/selectable-region.ts) · [W3C Selection API](https://www.w3.org/TR/selection-api/)
- **스크롤과 영역 경계.** 일반 스와이프는 기존 목록을 스크롤하고, 손잡이나 마우스로 화면 가장자리까지 선택하면 새로 보이는 문단까지 범위가 이어져야 한다. 스크롤이나 재조판 때 같은 문단의 DOM 노드를 재사용하고, 선택 중인 양 끝과 그 사이 텍스트는 가상 목록에서 화면 밖으로 나가도 유지한다. 중첩 영역, 버튼·링크, 선택이 비활성인 자식의 입력 처리를 보존한다. 인라인 위젯 등 DOM으로 원문 범위와 위치를 표현할 수 없는 자식이 포함되면 제스처 시작 전에 그 영역을 기존 Urivf 선택 처리로 연결한다. 화면에서 영역이 제거되면 그 영역이 소유한 선택과 리스너를 정리한다. [선택 컨테이너](Urivf/src/framework/widgets/selection-container.ts)

### CanvasKit 조판 결과로 HTML 선택 위치 맞추기

읽기 전용 본문에서는 CanvasKit이 확정한 줄의 원문 범위·위치·기준선과 글자 묶음의 UTF-16 범위·경계 상자·쓰기 방향을 사용한다. 같은 글꼴과 스타일을 적용한 투명 HTML 텍스트를 원문 순서로 유지하고, 각 줄을 CanvasKit 위치에 놓는다. DOM에서 잰 줄 폭이 다르면 가로 배율을 조정한다. 원문에 없는 줄바꿈 문자를 삽입하면 복사 결과가 달라지므로 자동 줄바꿈은 배치로만 표현한다. [TextPainter](Urivf/src/framework/painting/text-painter.ts) · [CanvasKit 글자 범위 조회](Urivf/engine/skia-web/src/library.ts)

조판이 바뀔 때 DOM `Range.getClientRects()`로 줄 내부의 경계도 비교한다. 줄 끝은 맞아도 중간 글자의 위치 차이로 옆 글자가 선택되면, 서식이나 쓰기 방향이 달라지는 구간 단위로 위치와 폭을 보정한다. 결합 문자·이모지·연결형 문자 안에서 텍스트 노드를 쪼개면 브라우저가 글자를 조합하는 방식이 달라질 수 있다. 단순 스크롤은 상위 요소의 위치만 갱신하고 선택 중인 텍스트 노드는 재사용한다. 이 배치 방식은 읽기 전용 DOM에 적용하며, 편집용 `input`·`textarea`는 기존 입력 요소에서 글꼴·행 높이·스크롤을 맞춘다. [DOM 범위 사각형](https://drafts.csswg.org/cssom-view/#dom-range-getclientrects)

### Demo 예제

`Text selection` 화면의 기본 필드·서식 있는 본문·여러 문단은 `onSelectionChanged`만으로 결과를 관찰한다. Material 필드 헬퍼와 문단 예제가 관찰용 확대경을 항상 넘기는 부분을 고쳐 기본 예제에서 `auto`가 동작하게 한다. 맞춤 메뉴만 지정한 필드, 확대경만 지정한 필드, 빌더 없이 `framework`를 명시한 사례에서 같은 제스처를 비교한다. 기존 맞춤 손잡이·메뉴 해제·확대경 비활성화 예제도 활용한다. [Demo 선택 화면](sample/urivf-demo-app/src/text-selection-screen.ts)

## 3. 제품 검증과 완료 기준

구현 후 Demo의 `Text selection` 화면을 각 타깃에서 연다. 같은 브라우저 또는 앱의 주 WebView에서 일반 HTML `input`·`textarea`·읽기 전용 두 문단에 같은 입력을 해 보고, 제공되는 제스처와 시스템 UI를 기준으로 삼는다. 독립 HTML에서 얻은 기존 측정 결과는 4절에 둔다.

| 검증 대상 | 실제 실행 경로 | 비교할 입력 |
| --- | --- | --- |
| Web · 모바일 | Android Chrome 탭, iOS Safari 탭 | 첫 터치, 길게 누르기, 손잡이 드래그, 가상 키보드와 문단 스크롤 |
| Web · 데스크톱 | Chromium 계열·Firefox·Safari의 Demo 탭 | 마우스 드래그·더블클릭, 우클릭, Shift 선택, 복사 단축키 |
| Android 앱 | 설치한 Demo의 Android System WebView | 터치 선택과 손잡이 드래그 중 기본 메뉴·확대경의 표시와 해제, 붙여넣기 한 번 |
| iOS 앱 | 설치한 Demo의 WKWebView | 첫 포커스부터의 터치 선택, 손잡이와 편집 메뉴, 키보드가 열리고 닫힐 때 선택 위치 |
| Windows 앱 | Demo의 주 WebView2 | 마우스 드래그·우클릭, Shift+방향키·Ctrl+C, 호스트가 지원하는 키보드 메뉴 호출 |
| macOS 앱 | Demo의 WKWebView | 드래그·더블클릭, 보조 클릭·Control+클릭, Shift 선택·Command+C |
| Linux 앱 | Demo의 WebKitGTK | 드래그·우클릭, Shift 선택·Ctrl+C, 여러 문단 복사 |

웹용 Demo를 제공하는 예시는 다음과 같다. 모바일 브라우저에서는 같은 서버의 페이지를 연다. Android 에뮬레이터라면 `adb -s emulator-5554 reverse tcp:4173 tcp:4173`으로 연결한 뒤 Chrome에서 `http://127.0.0.1:4173/`을 연다.

```powershell
npm run deploy "--" --target web --app Demo --port 4173 --no-launch
```

앱은 배포 도우미의 `--target`에 `android`, `ios`, `windows`, `macos`, `linux`를 지정해 각 앱 창에서 확인한다. 예를 들어 Android 에뮬레이터에서는 `npm run deploy "--" --target android --app Demo --destination emulator`를 사용한다. Apple 앱은 Xcode가 설치된 Mac에서 실행한다. [배포 도우미](helpers/deploy-helper/README.ko.md)

| 확인할 동작 | 완료 판정 |
| --- | --- |
| 입력란의 첫 선택 | 포커스가 없는 기본 필드에서 첫 제스처로 단어 또는 범위를 선택한다. 터치 손잡이·메뉴·확대경의 표시와 해제가 같은 호스트의 HTML과 일치한다. 데스크톱에서는 좌우 양방향 드래그와 Shift+방향키로 선택을 늘리고 줄일 수 있고 우클릭했을 때 해당 호스트의 텍스트 메뉴가 한 번 열린다. |
| 편집과 조합 | Material에서 복사한 한글·이모지가 Cupertino에 한 번만 붙는다. 잘라내기·전체 선택·실행 취소·다시 실행 후 DOM과 컨트롤러의 원문·범위·방향이 일치하고 한글 조합이 이어진다. 읽기 전용 입력란은 선택·복사가 가능하다. |
| 문단 사이의 선택과 복사 | 첫 문단 중간부터 둘째 문단의 RTL 텍스트까지 선택하고, 역방향으로도 선택한다. 스크롤해 셋째 문단의 원문 개행까지 포함시킨다. DOM의 양 끝, Core 콜백의 원문, 실제로 붙여넣은 내용이 개행까지 일치한다. 독립 Material·Core `SelectableText.rich`도 서식 구간을 가로질러 복사되며 읽기 전용 본문에 가상 키보드가 열리지 않는다. |
| 조판과 스크롤 | 여러 줄·혼합 RTL·가족 이모지·결합 부호가 있는 아랍어·태국어에서 실제 강조된 글자와 복사된 원문이 일치한다. 글꼴 로드·창 크기 변경·내부 스크롤 뒤에도 범위가 유지되고 캐럿·손잡이와 호스트가 표시한 확대경은 화면의 선택 위치를 따른다. |
| 공개 옵션과 기본값 | 모드 생략, 명시한 `auto`, `onSelectionChanged`만 지정한 경우는 같은 HTML 선택 UI를 사용한다. `framework`만 지정하면 Urivf의 기본 UI가 열린다. 메뉴만 지정하거나 확대경만 지정한 필드는 해당 설정을 사용하고, 같은 제스처에 WebView 선택 UI가 겹치지 않는다. |
| Urivf 선택과 편집 | 맞춤 필드에서 첫 길게 누르기·드래그·우클릭이 해당 위젯에 전달된다. 포커스를 유지한 채 한글을 조합하고 Shift+방향키로 범위를 바꾼 뒤 복사·붙여넣기를 하면 컨트롤러의 선택 방향과 문자열이 맞고 편집이 한 번만 적용된다. 맞춤 읽기 전용 본문에서도 첫 제스처가 Urivf에 전달된다. |
| 정책과 수명 | 메뉴 해제 시 선택·복사가 가능하고 확대경 비활성화 시 나머지 UI가 동작한다. 선택 비활성화·비밀번호 제한은 두 모드에서 동일하다. 선택 중 `auto`와 `framework`를 전환한 뒤 다음 제스처에서 새 UI만 열린다. 필드·라우트 이동 후 이전 UI가 다시 열리지 않고 인접 버튼·스크롤·선택 영역이 정상 작동한다. |

각 호스트의 OS·브라우저 또는 WebView 버전, 실제 입력 방식, 확인한 범위와 복사 결과를 기록한다. 메뉴·손잡이·확대경은 실제 화면에서 판정한다. 같은 환경의 일반 HTML에서 제공하지 않는 제스처와 아직 실행하지 못한 타깃은 각각 표시한다. 자동 검사의 타임아웃은 20분이며 확인 후 임시 서버와 포트 연결을 정리한다.

### 제품 실행 결과 · 2026-12-04

기본 모드에서는 브라우저의 실제 선택에 CSS `::selection`을 적용한다. Material·Cupertino 입력란과 독립 본문은 위젯과 테마에서 결정한 선택 색을 쓰고, `SelectionArea`는 문단별 색을 쓴다. 서식 구간별 글자색과 선택 배경의 알파값을 CSS에 전달한다. 불투명하거나 불투명에 가까운 배경에서 원래 글자색의 대비가 낮으면 선택된 글자를 흰색 또는 검은색으로 표시한다. 시스템 강제 색상 모드에서는 시스템 선택 색을 따른다.

Android에서 반투명 선택 배경을 통해 CanvasKit 글자와 WebView 글자가 겹쳐 보이던 문제를 수정했다. HTML이 실제로 선택한 범위에서는 WebView가 글자를 그리고, CanvasKit은 기존 조판을 유지하면서 해당 범위를 그리기에서 제외한다. 선택을 줄이거나 해제하면 드러난 글자를 CanvasKit이 다시 그린다. 입력란은 실제 글꼴로 측정한 HTML 기준선을 CanvasKit 첫 줄에 맞추고, 여러 줄이면 첫 줄부터 마지막 줄까지의 기준선 간격으로 CSS 행 높이를 정한다. 읽기 전용 문단은 각 줄의 첫 글자 앞에서 기준선을 측정해 원문 개행 뒤의 빈 줄이 측정에 섞이지 않게 했다.

Android 13 에뮬레이터의 Demo에서 Material·Cupertino 입력란, 두 종류의 `SelectableText.rich`, `SelectionArea`를 확인했다. 선택 중 HTML 글자와 강조를 잠시 투명하게 했을 때 검사한 화면 구간에 CanvasKit 획이 남지 않았고, 선택을 해제하면 원래 획이 돌아왔다. 한글 입력란 샘플에서 선택 전후 획의 세로 위치 차이는 약 1~2기기 픽셀이었다. 같은 필드를 `framework`로 전환한 뒤에도 선택 범위와 글자가 유지됐다.

메뉴·컨트롤·확대경을 지정하거나 `framework`를 선택한 위젯은 CanvasKit에서 강조, 손잡이, 툴바, 확대경을 표시한다. 입력란은 이때도 호스트의 텍스트 편집 연결을 유지한다. Demo의 **Read-only field**는 어두운 선택색을, **Core SelectableText.rich**는 밝은 선택색을 사용한다. **Selection mode** 아래의 버튼은 같은 필드에서 모드를 바꾼다.

| 실제 호스트 | 입력과 확인 결과 |
| --- | --- |
| Windows 11 Pro 빌드 26300 · Edge 158.0.4370.45, Firefox 159.0 | 마우스 첫 드래그·역방향 드래그·Shift 선택, 한글·가족 이모지·RTL 텍스트 복사/붙여넣기, 잘라내기·실행 취소·다시 실행을 확인했다. 어두운 입력란 선택은 `#29465c` 위에 흰 글자, 밝은 Core 본문 선택은 `#ffd980` 위에 `#1d1b20` 글자로 표시됐다. 두 브라우저의 실제 선택 화면에서 글자를 확인했다. 세 번째 문단에서 첫 문단까지 역방향으로 복사해 HTML textarea에 붙였을 때 원문의 개행만 들어갔다. Edge에서는 내부 목록 하단에 마우스를 유지해 처음에 보이지 않던 마지막 문단까지 선택했다. 별도의 창 크기 변경에서도 선택이 유지됐다. View의 메뉴 정책을 전환하고 한글 입력 도중 필드를 auto와 framework 사이에서 바꾼 뒤에도 확정한 원문이 유지됐다. |
| Windows Demo · WebView2 158.0.4370.45 | 마우스와 키보드로 기본 입력란을 양방향 선택했고, Material에서 복사한 문자열을 Cupertino에 붙여넣었다. 독립 Material·Core 본문의 서식 경계와 여러 문단을 가로지르는 범위가 콜백 원문과 일치했다. 실제 앱 입력란에서 마우스 보조 클릭으로 WebView2 텍스트 메뉴가 열린 화면을 확인했다. |
| Android 13 에뮬레이터 · Chrome 109.0.5414.123 | ADB 터치로 첫 문단의 `Select`를 길게 누르고 오른쪽 손잡이를 둘째 문단까지 끌었다. 드래그 중 확대경, 드래그 종료 후 메뉴 복귀를 실제 화면에서 확인했다. 메뉴의 Copy를 눌러 Demo 입력란에 붙여넣은 결과는 `Select across lines 👋Second paragraph — `였고 copy와 paste 이벤트는 각각 1회였다. 최종 빌드에서는 색을 지정한 기본 필드의 CSS와 맞춤 필드의 확대경 빌더 호출도 확인했다. |
| Android Demo · System WebView 109.0.5414.123 | 기본 본문의 시스템 메뉴·손잡이·확대경과 여러 문단 선택을 확인했다. 어두운 색의 읽기 전용 입력란에서 첫 길게 누르기로 `안녕하세요`가 선택됐다. 맞춤 확대경 필드에서는 위젯의 빌더가 호출되고 CanvasKit 확대경과 편집 메뉴가 표시됐다. 같은 필드에서 실제 한글 키보드로 `ㅎ → 하 → 한 → 한그 → 한글` 조합 및 확정을 확인했다. |
| Ubuntu 26.04 LTS · WSLg/X11 · WebKitGTK 2.52.6 | 설치용 패키지와 함께 빌드한 Linux 실행 파일의 창에서 X11 마우스와 키보드 입력을 사용했다. Material에서 복사한 `안녕하세요 Ur`가 Cupertino에 붙었고, 보조 클릭으로 GTK의 Cut·Copy·Paste 메뉴가 열렸다. 두 문단을 정방향과 역방향으로 선택해 GTK 클립보드에서 `단 Select across lines 👋Second paragraph — שלום`을 확인했다. |

가족 이모지·아랍어 결합 부호·태국어를 가로지르는 드래그에서 DOM Range 원문과 Core 콜백이 일치했다. Edge에서 Demo의 접근성 발행 옵션을 끈 별도 실행도 확인했다. 접근성 트리에서 숨긴 편집기가 첫 드래그로 포커스를 받고 UTF-16 범위 0~7을 선택했다. Android Chrome과 설치 앱의 같은 WebView에서 일반 HTML 원문의 Alpha를 길게 누르고 textarea에 붙여넣어 호스트 동작과 대조했다. Demo 타입 검사와 Node 테스트 14개가 통과했다. macOS에서만 실행하는 iOS 릴레이 테스트 1개는 생략됐다.

Firefox는 번들의 비트맵 이모지 폰트를 DOM용 폰트로 로드할 때 거부했다. 해당 환경에서는 브라우저 대체 글꼴을 쓰며 가족 이모지의 원문 복사 결과는 보존됐다. Safari와 Apple 앱은 이번 실행 범위에서 제외했다.

## 4. 기존 독립 HTML 실험 · Edge와 Android Chrome

**타당성 확인 · 2026-12-04.** Windows Edge 158에서 Demo의 Noto 글꼴 파일을 CanvasKit과 DOM에 동일하게 로드했다. 24px 텍스트를 한 줄씩 배치하고 줄 전체의 가로 배율만 맞춘 뒤, 각 글자 묶음의 좌우 경계 차이 중 최댓값을 구했다. `한글 ABC`는 1.52 CSS px, `ABC אבג 12`는 0.96 CSS px, `가족 👨‍👩‍👧‍👦 끝`은 1.17 CSS px였다. 이 측정이 확인한 범위는 Edge에서의 가로 배치다. 제품에서의 제스처·복사·확대경은 3절의 호스트별 기준으로 확인한다.

### CSS 보정 비교와 Android 브라우저 실험 · 2026-12-04

**결론.** 같은 폰트 파일과 가변 축을 사용하고 CanvasKit 기준선에 DOM을 정렬하는 방식을 기본으로 삼는다. 가로 배율은 측정 결과가 좋아지는 줄에 적용한다. 좌우 방향이 섞인 줄에는 CanvasKit이 결정한 방향별 구간을 배치하는 편이 효과적이었다. 채택 기준은 사각형의 모양뿐 아니라 해당 좌표를 눌렀을 때의 원문 위치다.

**실험 방법.** CanvasKit 0.42.0에서 Demo의 Noto Sans KR·Hebrew·Thai, Noto Naskh Arabic, Noto Color Emoji로 24px 문장 7개를 조판했다. Windows Edge 158과 Android 13 에뮬레이터의 Chrome 109.0.5414.123에서 같은 폰트 바이트를 `FontFace`로 로드했다. 기본 굵기 축을 400으로 맞추고, 가변 폭 사례에는 `wght=650`, `wdth=75`를 지정했다. Android의 기기 픽셀 비율은 2.75다. 아래 결과는 독립 HTML 페이지의 측정값이다. [Urivf의 폰트 축 결정](Urivf/src/ui/text-builder.ts) · [CanvasKit 스타일 전달](Urivf/engine/skia-web/src/text-style.ts)

- **경계 오차**는 CanvasKit 글자 묶음 상자와 같은 UTF-16 범위의 DOM `Range` 상자를 비교한 좌우 경계의 최대 차이이며, 단위는 CSS px다. 줄 보정은 원문을 한 노드에 두고 실제 폭의 비율로 `scaleX`를 적용했다. 구간 보정은 쓰기 방향이 같고 화면에서 연속된 원문을 묶어 각 구간의 시작 위치와 가로 배율을 적용했다. 노드는 원문 순서로 유지하고 `dir`과 `unicode-bidi: isolate`를 지정했다. [CSS Transforms](https://www.w3.org/TR/css-transforms-1/#transform-rendering) · [CSS Writing Modes](https://www.w3.org/TR/css-writing-modes-3/#unicode-bidi)
- **위치 불일치**는 글자 묶음 높이의 중앙에서 가로 25%와 75%를 각각 조회해 CanvasKit `getGlyphPositionAtCoordinate()`와 브라우저 `caretRangeFromPoint()`의 UTF-16 위치가 다른 횟수다. 83개 글자 묶음의 166개 좌표를 비교했다. 방향 경계에서는 같은 화면 위치가 서로 다른 논리 위치에 대응할 수 있으므로, 횟수만으로 복사 실패 여부를 판정할 수 없다. [Urivf 위치 조회](Urivf/engine/skia-web/src/library.ts) · [DOM 범위 사각형의 계산 규칙](https://drafts.csswg.org/cssom-view/#dom-range-getclientrects)

| Android Chrome 입력 | 원래 가로 오차 | 줄 보정 후 | 구간 보정 후 | 위치 불일치 · 줄 → 구간 |
| --- | ---: | ---: | ---: | --- |
| `한글 ABC 한글` | 0.35 | 0.17 | 0.17 | 0 → 0 / 18 |
| `ABC אבג 12 שלום` | 0.38 | 0.59 | 0.11 | 4 → 0 / 30 |
| `가족 👨‍👩‍👧‍👦 끝` | 0.47 | 0.06 | 0.06 | 0 → 0 / 12 |
| `AVATAR office affine` | 0.83 | 0.24 | 0.24 | 0 → 0 / 40 |
| 결합 부호가 있는 아랍어 `السَّلَامُ عَلَيْكُمْ` | 4.96 | 4.98 | 4.98 | 11 → 11 / 24 |
| 태국어 `ภาษาไทย กำลังดี` | 0.24 | 0.21 | 0.21 | 3 → 3 / 24 |
| 가변 폭 히브리어 `שלום עולם` | 0.29 | 0.12 | 0.12 | 0 → 0 / 18 |

혼합 RTL 문장에만 방향 구간이 네 개 생겼다. 이 문장은 Edge에서도 구간 보정 후 위치 불일치가 4/30에서 0/30으로 줄었지만, 최대 가로 오차는 0.96에서 1.18 CSS px로 늘었다. 반대로 Android의 태국어는 가로 오차가 0.21 CSS px여도 세 좌표 모두 CanvasKit이 결합 문자 내부, DOM이 묶음 끝을 반환했다. 구현에서는 DOM 원문 위치와 방향을 보존하되, 결합 문자 경계와 실제 선택·복사 문자열을 함께 검사한다. 좌표를 맞추기 위해 드래그 도중 브라우저 선택을 매번 재설정하면 손잡이 동작을 다시 검증해야 한다.

| CSS 기능 | 관찰과 적용 판단 |
| --- | --- |
| `font-variation-settings`, `font-feature-settings`, `font-synthesis` | 원본에 지정된 축·OpenType 기능·합성 정책을 DOM 스타일로 전달한다. 같은 히브리어 폰트에서 `wdth=75`를 생략하고 줄 폭만 맞추면 Android 가로 오차가 0.40, 축까지 맞추면 0.12 CSS px였다. Demo의 Noto Sans KR에는 `wght`, Hebrew와 Thai에는 `wght`와 `wdth` 축이 있다. 각 글꼴이 제공하는 축을 사용한다. [Urivf 스타일 변환](Urivf/engine/skia-web/src/text-style.ts) · [CSS Fonts 가변 축](https://www.w3.org/TR/css-fonts-4/#font-variation-settings-def) |
| `@font-face`의 `ascent-override`, `descent-override`, `line-gap-override` | 폰트별 기준선과 행 상자 보정에 쓸 수 있다. 같은 KR 폰트에 실험값 80%·20%·0%를 적용했을 때 Android의 기준선은 28.00 → 19.27, 선택 상자 높이는 34.91 → 24.00 CSS px로 바뀌었고 글자 폭은 95.27로 같았다. 이 비율은 기능을 확인한 값이다. 실제 구현은 원본 폰트 메트릭을 사용한다. `size-adjust`는 글리프의 크기와 메트릭을 함께 조정하므로 대체 폰트 보정 후보로 둔다. [CSS Fonts 메트릭 재정의](https://drafts.csswg.org/css-fonts-5/#font-metrics-override-desc) · [size-adjust](https://drafts.csswg.org/css-fonts-5/#size-adjust-desc) |
| `transform-origin: 0 0`과 `scaleX`·`scaleY` | 가로·세로를 독립적으로 맞출 수 있다. 가족 이모지 문장은 줄 가로 오차가 0.06이어도 위아래 경계가 최대 5.76 CSS px 어긋났다. 이모지를 온전한 한 묶음으로 분리해 세 구간의 높이와 위치를 각각 실측값에 맞추자 같은 문장의 세로 잔차는 0.00으로 반올림됐다. 같은 측정값에 맞춘 결과이므로, 선택 손잡이의 세로 위치와 인접 줄 터치는 별도로 확인한다. 읽기 전용 선택 레이어에 적용한다. Mozilla PDF.js도 텍스트 레이어에서 측정 폭과 목표 폭의 비로 가로 배율을 계산한다. [PDF.js 구현](https://github.com/mozilla/pdf.js/blob/v4.10.38/src/display/text_layer.js#L402-L414) |
| `letter-spacing`, `text-rendering: geometricPrecision` | 남는 폭을 글자 묶음 수로 나눠 자간으로 더하면 Android 라틴 문장의 가로 오차가 0.98이었다. 같은 문장의 줄 배율 방식은 0.24였다. `geometricPrecision`을 줄 보정에 추가해도 두 브라우저 모두 일곱 문장의 측정 결과가 소수 둘째 자리까지 같았다. 원문에서 지정한 자간을 우선하고 아랍어 연결형과 합자 내부에는 임의 간격을 추가하지 않는다. [CSS Text의 자간 규칙](https://www.w3.org/TR/css-text-3/#letter-spacing-property) |
| `::selection`, `::highlight()`, `user-select`, `touch-action` | 터치를 받는 투명한 원문에 `user-select: text`를 주고 `::selection`의 배경으로 선택을 표시한다. 두 브라우저에서 Custom Highlight에 범위를 등록해도 실제 `Selection.rangeCount`는 0이었다. 커스텀 강조는 디버그 표시 등에 쓸 수 있다. 두 버전 모두 `CSS.supports('user-select:contain')`이 거짓이므로 영역 경계는 앱에서도 관리한다. `touch-action`은 조상 스크롤 컨테이너와 함께 적용되므로 안쪽 요소와 바깥 목록의 스와이프를 함께 확인한다. [CSS Highlight API](https://www.w3.org/TR/css-highlight-api-1/) · [CSS UI 선택 경계](https://drafts.csswg.org/css-ui-4/#content-selection) · [Pointer Events](https://www.w3.org/TR/pointerevents3/#the-touch-action-css-property) |
| `text-box-trim`, `font-size-adjust: from-font`, `text-spacing-trim`, `text-autospace` | 검사한 선언은 Edge 158에서 파싱됐고 Chrome 109에서는 파싱되지 않았다. `text-box-trim`은 첫 줄·마지막 줄 가장자리, `font-size-adjust`는 대체 폰트의 상대적 글자 크기, 나머지 두 속성은 문장부호·문자 간격에 영향을 준다. 선택 위치를 결정하는 기본 경로는 이 기능 없이도 동작하게 한다. 파싱 여부와 실제 글자 배치는 따로 검증한다. [CSS Inline](https://drafts.csswg.org/css-inline-3/#text-box-trim) · [CSS Fonts](https://drafts.csswg.org/css-fonts-5/#font-size-adjust-prop) · [CSS Text](https://drafts.csswg.org/css-text-4/) |

**실제 터치와 복사.** Android Chrome 탭의 독립 페이지에 CanvasKit으로 그린 두 줄을 배경 이미지로 두고, 같은 원문을 담은 투명한 HTML 텍스트를 줄별로 배치했다. ADB 터치로 첫 줄 `한글 Alpha Beta`의 `Alpha`를 길게 눌러 기본 메뉴를 열고 오른쪽 손잡이를 둘째 줄 `둘째 Gamma Delta`의 `Gamma` 끝까지 끌었다. 드래그 중 Android 확대경이 표시되고 손을 떼면 사라지면서 메뉴가 다시 열렸다. 선택 양 끝은 첫 텍스트 노드의 3과 둘째 노드의 8이었다. 메뉴에서 복사해 같은 페이지의 `textarea`에 붙여넣은 결과는 `Alpha Beta둘째 Gamma`였고 `copy`와 `paste` 이벤트는 각 1회였다. 이 DOM 배치에서는 시각적 줄 경계에 개행이 추가되지 않았다.

**제품에 반영할 순서.** 현재 `editorStyle`과 CanvasKit에 실제 전달하는 서식 정보의 차이를 확인하고, 본문에는 문단의 원문·방향·글꼴 구간과 조판 결과를 함께 전달한다. 폰트 로드와 재조판 후 보이는 줄을 묶어 측정하고 CSS 위치·배율을 한꺼번에 갱신한다. 스크롤 중에는 기존 노드를 이동시켜 선택을 유지한다. Android Chrome 109의 작은 독립 실험에서 성공한 범위는 두 줄 선택과 네이티브 메뉴·확대경·복사다. 각 브라우저와 앱 WebView에서 실제 Urivf의 가상 목록·중첩 스크롤·양방향 경계 드래그를 확인하는 절차는 3절에 있다. [현재 편집기 스타일 계약](Urivf/src/hosting/editor-style.ts)

### 대안 실험 · CanvasKit의 조판 정보를 웹폰트로 전달

**원본 폰트는 이미 공유한다.** 번들 폰트는 같은 바이트를 `library.decode(asset, bytes)`와 `new FontFace(family, bytes)`에 전달하고, 브라우저가 읽은 폰트를 `document.fonts`에 등록한다. 동적으로 읽은 대체 폰트는 별도로 `library.registerFallbackFont()`를 호출하므로 DOM 등록 여부와 실제 선택된 폰트도 함께 확인해야 한다. 일반 HTML 텍스트에 CanvasKit의 글리프 ID와 좌표 배열을 직접 지정하는 표준 API는 없다. `FontFace`가 받는 것은 브라우저가 해석할 수 있는 폰트 데이터다. [번들 폰트 등록](Urivf/sdk/src/backends/browser/services.ts) · [대체 폰트 등록](Urivf/sdk/src/frontend/dom/application.ts) · [CSS Font Loading](https://www.w3.org/TR/css-font-loading-3/#fontface-interface)

**다른 전달 방법은 조판 결과로 작은 OpenType 폰트를 만드는 것이다.** 독립 실험에서 CanvasKit이 그린 문단을 배경에 두고, HTML에는 같은 유니코드 원문과 윤곽선이 빈 TTF를 사용했다. `cmap`은 원문을 글리프에 매핑하고, `hmtx`에는 측정한 기본 진행 폭, `GPOS`에는 특정 글자 쌍에서 달라지는 간격을 넣었다. 가족 이모지 실험에서는 `GSUB`에 해당 ZWJ 시퀀스를 한 글리프로 만드는 규칙을 넣었다. 브라우저가 이 폰트로 원문을 조판하므로 한 줄에 텍스트 노드 하나로 선택할 수 있다. 이 실험에서 실제 글자의 모양은 CanvasKit이 담당했다. [OpenType 진행 폭](https://learn.microsoft.com/en-us/typography/opentype/spec/hmtx) · [글리프 위치 조정](https://learn.microsoft.com/en-us/typography/opentype/spec/gpos) · [글리프 치환](https://learn.microsoft.com/en-us/typography/opentype/spec/gsub)

**측정 · 2026-12-04.** 24px Noto 글꼴과 CanvasKit 0.42.0을 사용했다. 기준선과 줄 시작점만 맞추고 CSS 가로 배율이나 자간 보정을 적용하지 않았다. 아래 값은 첫 문장의 DOM 글자 묶음 좌우 경계와 CanvasKit 사이의 최대 가로 오차(CSS px)다. 두 브라우저 모두 원본 폰트를 대조군으로 사용했다.

| 문장 | 브라우저 | 원본 폰트 | 생성 폰트 · 기본 폭만 | 생성 폰트 · 문맥 규칙 포함 |
| --- | --- | ---: | ---: | ---: |
| `AVA 한글 AVA` | Windows Edge 158 | 2.704 | 1.725 | 0.026 |
| `AVA 한글 AVA` | Android Chrome 109 | 0.010 | 1.725 | 0.016 |
| `가족 👨‍👩‍👧‍👦 끝` | Windows Edge 158 | 2.697 | 89.842 | 0.017 |
| `가족 👨‍👩‍👧‍👦 끝` | Android Chrome 109 | 0.013 | 89.832 | 0.010 |

커닝을 담은 TTF는 1,012바이트, 가족 이모지 치환을 담은 TTF는 1,212바이트였다. 같은 폰트를 원문 순서만 바꾼 `한글 AV AVA`와 `끝 👨‍👩‍👧‍👦 가족`에도 등록해 Android에서 각각 0.010, 0.009 CSS px를 측정했다. Android 13 에뮬레이터에서는 생성 폰트를 적용한 `한글`을 길게 눌러 기본 메뉴를 열고 복사·붙여넣기까지 확인했다. 가족 이모지 중앙을 길게 눌렀을 때에는 원본과 생성 폰트 모두 선택이 끝 위치로 접혔다. DOM 범위를 이모지 전체로 지정한 뒤 실제 복사·붙여넣기를 하면 원래 ZWJ 문자열이 보존됐다.

**제품 적용 판단.** 원본 폰트만으로 정확한 구간은 그대로 사용한다. 생성 폰트는 원본·CSS 방식으로 오차가 남는 읽기 전용 구간의 대안이다. `getShapedLines()`에서 글리프와 위치를 얻을 수 있지만, 이 버전에서 `AV 한글 👋`의 run offsets 끝값은 UTF-8 바이트 기준 14, DOM의 UTF-16 끝값은 8이었다. 매핑을 만들 때 두 단위를 명시한다. 아랍어 결합 부호와 문맥형, 양방향 줄바꿈, 합자 내부의 캐럿은 별도 검증 대상이다. 두 문자열의 수치는 해당 문맥 규칙을 가진 소형 폰트의 결과이며 일반 문단에서의 정확도·생성 비용은 아직 측정하지 않았다. [CanvasKit 글자 위치 조회](Urivf/engine/skia-web/src/library.ts) · [OpenType 합자 캐럿](https://learn.microsoft.com/en-us/typography/opentype/spec/gdef)
