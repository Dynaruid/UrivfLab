# Android 모바일 웹에서 텍스트 선택을 브라우저에 맡기는 계획

**상태** 계획 작성 · 2026-12-04 · 구현 대기

**기준** `c78c383`과 현재 작업 트리의 Android 앱용 선택 메뉴·확대경 변경분

Android 브라우저에서 기본 Material·Cupertino 입력란과 여러 문단으로 구성된 기본 `SelectionArea`의 텍스트 선택을 브라우저에 맡긴다. 입력란에서는 HTML `input`·`textarea`가, 읽기 전용 본문에서는 같은 DOM 컨테이너에 들어 있는 문단들이 터치를 받는다. 첫 문단 중간부터 다음 문단 중간까지 한 번에 선택하고 복사할 수 있어야 한다. Urivf는 텍스트를 그리고 DOM의 선택을 위젯 상태에 반영한다. 선택 손잡이·메뉴와 지원되는 제스처의 확대경은 브라우저가 표시한다.

## 1. 현재 코드와 변경 지점

| 경로 | 코드에서 확인한 동작 | 구현할 변경 |
| --- | --- | --- |
| 웹 서비스 구성 | 편집기에 메뉴 정책을 넘기는 조건은 iOS 또는 데스크톱 웹이다. Android 웹과 Android Tauri는 모두 OS 값이 `android`다. [서비스 구성](Urivf/sdk/src/backends/browser/services.ts) | `host.target === 'web' && host.os === 'android'`일 때 HTML 편집기의 터치 선택을 허용한다. 데스크톱의 `supportsNativeBrowserContextMenu`는 문단 우클릭에도 쓰이므로 편집기용 조건을 별도로 둔다. |
| 터치 전달 | 현재 iOS 분기에서만 `pointerdown` 때 `beginNativeTouchSelection`을 호출한다. 일반 캔버스 경로는 기본 동작을 취소하거나 포인터를 캡처한다. [입력 라우팅](Urivf/sdk/src/backends/browser/input.ts) | Android 웹에서도 현재 편집기가 받아들인 터치는 브라우저가 처음부터 처리하게 한다. 일반 탭, 바깥 영역 스크롤, 마우스 입력은 각자의 기존 경로로 보낸다. |
| HTML 편집기 | 텍스트 컨트롤을 이미 생성하지만 터치 대상 등록과 글꼴·행 높이 적용은 iOS 조건에 묶여 있다. 기본 스타일은 투명하고 포인터를 받지 않는다. [DOM 편집기](Urivf/sdk/src/backends/browser/interaction.ts) | 편집기 등록, 스타일, 선택 이벤트 관찰을 재사용한다. WebKit 전용 캐럿 색과 선택 손잡이의 터치 범위 보정은 iOS 분기에 둔다. |
| 위젯과 샘플 | 기본 입력란은 메뉴·선택 컨트롤·확대경을 앱이 지정했는지 보고 `preferNativeTouchSelection`을 정한다. Demo의 Material 필드 헬퍼는 기본 예제에도 확대경 설정을 명시해서 이 조건이 꺼진다. [Material 입력란](packages/material/src/text-field.ts) · [Cupertino 입력란](packages/cupertino/src/text-field.ts) · [Demo 선택 화면](sample/urivf-demo-app/src/text-selection-screen.ts) | 위젯의 사용자 지정 판정은 유지한다. Demo의 기본 예제는 옵션을 생략하고, 수동 설정 및 관찰용 예제에서만 명시적으로 전달한다. |
| 여러 문단 선택 | `MultiSelectableSelectionContainerDelegate`가 자식의 선택 순서와 범위를 관리한다. 현재 데스크톱 DOM 요소에는 우클릭한 단어만 들어간다. [문단 선택 위임](Urivf/src/framework/widgets/selectable-region.ts) · [브라우저 문단 메뉴](Urivf/sdk/src/backends/browser/selection-context-menu.ts) | Android 웹 전용으로 영역에 등록된 문단의 텍스트와 위치를 DOM에 제공하고, 서로 다른 문단에 놓인 선택 양 끝을 Core에 반영한다. |

## 2. 구현 순서

1. **입력란별로 선택 처리 대상을 정한다.** 현재 View의 메뉴 정책, `preferNativeTouchSelection`, 활성·포커스 가능 상태, 현재 라우트, 실제 터치 위치를 함께 확인한다. `canStartNativeTouchSelection`과 `nativeTouchSelectionActive`를 재사용한다. 일반 텍스트의 단일 행·다중 행·읽기 전용 입력란을 대상으로 한다. 비밀번호의 복사·잘라내기 제한, 선택 비활성화, 맞춤 메뉴·확대경 및 명시적인 메뉴 해제는 해당 위젯의 정책을 따른다. Material `SelectableText.rich`도 내부적으로 `EditableText`를 사용하므로 Android 웹의 대상 판정에서 서식 있는 본문이 함께 활성화되지 않게 한다. [Core 편집기](Urivf/src/framework/widgets/editable-text.ts) · [Material SelectableText](packages/material/src/selectable-text.ts)
2. **첫 터치부터 HTML 요소가 입력을 받게 한다.** 포커스 전에도 보이는 편집기의 위치와 클리핑을 DOM에 반영한다. 선택이 허용된 요소에서는 `preventDefault()`, 캔버스 포커스 이동, `setPointerCapture()`가 브라우저 제스처를 빼앗지 않게 한다. DOM이 선택 중일 때에는 Core의 길게 누르기·드래그·메뉴·확대경과 선택 강조가 겹치지 않게 하고, 위젯의 포커스와 탭 콜백은 정상 전달한다. 메뉴 정책이나 옵션이 바뀌면 다음 터치에서 새 정책을 적용한다. [입력 라우팅](Urivf/sdk/src/backends/browser/input.ts) · [편집 연결 계약](Urivf/src/hosting/interaction.ts)
3. **선택 위치와 값을 맞춘다.** 기존 `editorStyle`의 글꼴, 크기, 자간, 행 높이, 정렬, 쓰기 방향을 사용한다. `textarea`의 줄바꿈 폭과 내부 스크롤을 CanvasKit의 보이는 줄에 맞춘다. 선택 변경은 기존 DOM 이벤트에서 UTF-16 시작·끝·방향을 읽어 컨트롤러에 반영한다. 브라우저 메뉴의 잘라내기·붙여넣기는 기존 `input` 경로에서 한 번만 적용하고, 한글 조합 중에는 프로그램에서 값을 다시 써서 조합을 끊지 않게 한다. 포커스 이동, 편집 요소 교체, 화면 이탈 시에는 이전 요소의 이벤트와 선택 상태를 정리한다. [DOM 편집기](Urivf/sdk/src/backends/browser/interaction.ts)
4. **여러 문단을 하나의 읽기 전용 HTML 선택 영역으로 연결한다.** 아래 절차를 기본 `SelectionArea`에 적용한다. 독립적인 Core `SelectableText`와 앱이 메뉴를 직접 지정하거나 끈 영역은 기존 선택 정책을 따른다. [SelectionArea](packages/material/src/selection-area.ts) · [영역 상태](Urivf/src/framework/widgets/selectable-region-state.ts)
5. **Demo에서 기본 위젯과 사용자 지정 사례를 구분한다.** `Text selection` 화면의 기본 필드와 `SelectionArea paragraphs` 예제는 기본 옵션으로 동작하게 한다. 관찰용 확대경 설정을 항상 전달하면 사용자 지정으로 판정되므로 선택 문자열은 기존 `onSelectionChanged`로 관찰한다. 메뉴를 끈 문단 예제와 맞춤 컨트롤은 비교 사례로 둔다. Android 앱과 데스크톱 웹은 기존 호스트 분기를 사용한다. [Demo 선택 화면](sample/urivf-demo-app/src/text-selection-screen.ts)

### 여러 문단의 DOM 구성과 선택 동기화

- **문단 순서와 배치.** 영역마다 편집 불가능한 DOM 컨테이너 하나를 두고, 등록된 문단을 Core의 선택 순서대로 배치한다. `Text.rich`의 서식 구간은 같은 문단의 하위 `span`으로 표현한다. 화면에 보이는 글자는 CanvasKit이 그리고, DOM은 선택 강조와 손잡이를 맡는다. 글꼴·행간·줄바꿈·쓰기 방향·클리핑을 맞춰 손가락 아래 글자와 실제 선택된 글자가 일치하게 한다. 접근성 트리에는 각 문단이 한 번만 노출되어야 한다. [문단 조각과 원문 범위](Urivf/src/framework/rendering/paragraph-fragment.ts)
- **선택 범위와 복사.** 해당 영역에서 시작한 `selectionchange`를 받아 `anchorNode/anchorOffset`과 `focusNode/focusOffset`을 각각 문단 조각과 원문 UTF-16 위치로 변환한다. 양 끝이 다른 문단에 있거나 역방향으로 드래그해도 시작 방향을 보존한다. 같은 범위로 Core 선택과 `onSelectionChanged`를 갱신하고 복사도 한 번만 처리한다. 현재 Core는 자식 선택 문자열을 `join('')`으로 결합한다. DOM 블록 경계에서 추가되는 줄바꿈과 원문에 있던 개행을 구분하고, 필요하면 해당 영역의 `copy` 이벤트에서 `text/plain`을 Core의 선택 문자열과 맞춘다. [선택 문자열 조립](Urivf/src/framework/widgets/selectable-region.ts) · [W3C Selection API](https://www.w3.org/TR/selection-api/)
- **스크롤과 영역 경계.** 일반 스와이프는 기존 목록을 스크롤하고, 선택 손잡이를 화면 가장자리로 끌면 새로 보이는 문단까지 범위가 이어져야 한다. 스크롤이나 재조판 때 같은 문단의 DOM 노드를 재사용하고, 선택 중인 양 끝과 그 사이 텍스트는 가상 목록에서 화면 밖으로 나가도 유지한다. 중첩 영역, 버튼·링크, 선택이 비활성인 자식의 터치 처리를 보존한다. DOM으로 동일한 위치나 동작을 표현하기 어려운 영역은 터치를 받기 전에 영역 단위로 기존 선택 처리를 사용한다. 화면에서 영역이 제거되면 그 영역이 소유한 선택과 리스너를 정리한다. [선택 컨테이너](Urivf/src/framework/widgets/selection-container.ts)

### CanvasKit 조판 결과로 HTML 선택 위치 맞추기

읽기 전용 본문에서는 CanvasKit이 확정한 줄의 원문 범위·위치·기준선과 글자 묶음의 UTF-16 범위·경계 상자·쓰기 방향을 사용한다. 같은 글꼴과 스타일을 적용한 투명 HTML 텍스트를 원문 순서로 유지하고, 각 줄을 CanvasKit 위치에 놓는다. DOM에서 잰 줄 폭이 다르면 가로 배율을 조정한다. 원문에 없는 줄바꿈 문자를 삽입하면 복사 결과가 달라지므로 자동 줄바꿈은 배치로만 표현한다. [TextPainter](Urivf/src/framework/painting/text-painter.ts) · [CanvasKit 글자 범위 조회](Urivf/engine/skia-web/src/library.ts)

조판이 바뀔 때 DOM `Range.getClientRects()`로 줄 내부의 경계도 비교한다. 줄 끝은 맞아도 중간 글자의 위치 차이로 옆 글자가 선택되면, 서식이나 쓰기 방향이 달라지는 구간 단위로 위치와 폭을 보정한다. 결합 문자·이모지·연결형 문자 안에서 텍스트 노드를 쪼개면 브라우저가 글자를 조합하는 방식이 달라질 수 있다. 단순 스크롤은 상위 요소의 위치만 갱신하고 선택 중인 텍스트 노드는 재사용한다. 이 배치 방식은 읽기 전용 DOM에 적용하며, 편집용 `input`·`textarea`는 기존 입력 요소에서 글꼴·행 높이·스크롤을 맞춘다. [DOM 범위 사각형](https://drafts.csswg.org/cssom-view/#dom-range-getclientrects)

**타당성 확인 · 2026-12-04.** Windows Edge 158에서 Demo의 Noto 글꼴 파일을 CanvasKit과 DOM에 동일하게 로드했다. 24px 텍스트를 한 줄씩 배치하고 줄 전체의 가로 배율만 맞춘 뒤, 각 글자 묶음의 좌우 경계 차이 중 최댓값을 구했다. `한글 ABC`는 1.52 CSS px, `ABC אבג 12`는 0.96 CSS px, `가족 👨‍👩‍👧‍👦 끝`은 1.17 CSS px였다. 이 측정은 가로 배치 실험이다. 제품 완료 판정은 Android Chrome에서 실제 터치로 같은 원문 범위가 선택되는지, 여러 줄의 손잡이와 확대경이 올바른 글자를 가리키는지로 한다.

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

**제품에 반영할 순서.** 현재 `editorStyle`과 CanvasKit에 실제 전달하는 서식 정보의 차이를 확인하고, 본문에는 문단의 원문·방향·글꼴 구간과 조판 결과를 함께 전달한다. 폰트 로드와 재조판 후 보이는 줄을 묶어 측정하고 CSS 위치·배율을 한꺼번에 갱신한다. 스크롤 중에는 기존 노드를 이동시켜 선택을 유지한다. Android Chrome 109의 작은 독립 실험에서 성공한 범위는 두 줄 선택과 네이티브 메뉴·확대경·복사다. 최신 Android Chrome, 실제 Urivf의 가상 목록과 중첩 스크롤, 양방향 경계에서의 손잡이 드래그는 아래 제품 검증에 포함한다. [현재 편집기 스타일 계약](Urivf/src/hosting/editor-style.ts)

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

## 3. 실행 검증과 완료 기준

구현 후 저장소 루트에서 Demo를 웹 타깃으로 빌드해 제공한다. 다음 명령은 로컬 SDK와 샘플 공급본을 갱신하고 미리보기 서버를 실행한다. [배포 도우미](helpers/deploy-helper/README.md)

```powershell
npm run deploy "--" --target web --app Demo --port 4173 --no-launch
```

별도 PowerShell에서 아래와 같이 포트를 연결하고 Android **Chrome 탭**에서 `http://127.0.0.1:4173/`을 연다. 다른 기기에서는 `adb devices`에 표시된 일련번호를 사용한다.

```powershell
adb -s emulator-5554 reverse tcp:4173 tcp:4173
```

| 확인할 동작 | 완료 판정 |
| --- | --- |
| 처음 길게 누르기와 손잡이 드래그 | 포커스가 없는 기본 필드에서도 단어가 선택된다. 손잡이를 움직이면 선택 범위가 따라오고 메뉴는 한 벌만 열린다. 같은 Chrome의 일반 HTML 입력란과 비교해 확대경이 나타나고 닫히는 시점이 일치한다. |
| 편집과 선택 범위 | Material에서 복사한 한글·이모지가 Cupertino에 한 번만 붙여넣어진다. 잘라내기·전체 선택 후 DOM과 컨트롤러의 텍스트 및 선택 범위가 일치하고 한글 조합을 이어갈 수 있다. 읽기 전용 입력란은 선택·복사를 허용하고 원문을 보존한다. |
| 여러 줄·방향·수명 | 여러 줄을 스크롤하거나 RTL 텍스트의 손잡이를 반대로 끌어도 강조된 글자와 복사된 문자열이 일치한다. 키보드로 화면 높이가 바뀌거나 다른 필드·라우트로 이동했을 때 이전 메뉴나 확대경이 다시 열리지 않는다. |
| 문단 사이의 선택과 복사 | Demo에서 첫 문단 중간부터 둘째 문단의 RTL 텍스트까지 선택한 뒤, 손잡이를 반대로 끌고 목록을 스크롤해 셋째 문단의 원문 개행까지 포함한다. DOM 선택 양 끝이 서로 다른 문단에 있고 브라우저 손잡이와 메뉴가 한 벌만 보인다. 복사한 내용을 입력란에 붙여넣었을 때 `onSelectionChanged`가 받은 원문과 개행까지 일치한다. 읽기 전용 문단에는 키보드가 열리지 않는다. |
| 조판 보정의 정확도 | 혼합 RTL 경계·가족 이모지·결합 부호가 있는 아랍어와 태국어에서 대표 위치를 누르고 손잡이를 양방향으로 움직인다. 글자 묶음의 경계, 실제 강조된 글자, 복사된 원문을 대조한다. 폰트 로드나 화면 너비 변경으로 다시 조판된 뒤에도 같은 원문 범위를 유지하고, 인접 줄의 글자가 확대되거나 선택되지 않아야 한다. |
| 영역 경계와 정리 | 기본 문단의 일반 스와이프로 목록이 스크롤된다. 인접한 `SelectionArea with menu disabled`에는 기본 영역의 메뉴가 뜨지 않는다. 선택 중 다른 화면으로 이동하고 돌아왔을 때 이전 선택이나 중복 문단이 보이지 않는다. |
| 사용자 지정과 플랫폼 경계 | 선택 비활성화·비밀번호·맞춤 메뉴·확대경 설정이 각각 적용된다. 데스크톱 우클릭이 기존 방식으로 동작한다. 공유 분기를 변경했다면 iOS 웹 편집기와 Android Tauri 앱의 해당 입력 경로도 점검한다. |

최종 기록에는 사용한 브라우저와 Android 버전, 확인한 제스처, 실제 화면 및 편집 결과를 적는다. DOM 이벤트는 선택값 확인에 사용하고 시스템 메뉴와 확대경 표시는 기기 화면에서 판정한다. 자동 검사는 20분 타임아웃을 사용하며, 검증 후 임시 포트 연결과 서버를 정리한다.
