# 뷰 확장 실험 페이지

Urivf 없이 모바일 브라우저의 문서 스크롤, 주소창, 툴바 뒤 배경을 비교하는 페이지다. 목적과 판정 기준은 [work1의 0단계](../../work1.md#0단계-구현-방식-연구)에 있다.

## 실행

Node 26 이상에서 실행한다. 검사는 저장소 루트에 설치된 Playwright를 쓰므로 루트에서도 `npm ci`가 되어 있어야 한다.

```sh
npm run dev -- --host 0.0.0.0   # iPhone에서 http://<Mac의 LAN 주소>:5173/ 로 연다
npm run build
npm run lint
npm test                        # Playwright WebKit
```

## 조건

패널에서 바꾸면 주소에 반영된다. 모르는 값은 기본값으로 바뀌고 주소도 함께 고쳐지므로, 결과에는 주소창의 쿼리를 적는다.

| 쿼리 | 값 (굵은 글씨가 기본값) |
| --- | --- |
| `mode` | `inner-canvas`, **`fixed-canvas`**, `sticky-canvas`, `fixed-html`, `flow-html`, `window-canvas`, `underlay`, `split-scroll`, `pinned-canvas` |
| `extent` | `0`, **`1200`**, `4800` |
| `height` | **`dvh`**, `lvh`, `svh` |
| `extra` | **`0`**, `96` |
| `paint` | **`surface`**, `clip` |
| `layer` | 화면에 놓는 Canvas의 종류. **`2d`**, `webgl`(WebGL2). 그리는 내용은 같다 |
| `controls` | 안전 영역 안에 놓은 고정 제목과 탭 바. **`none`**, `canvas`(화면 전체를 덮는 투명 Canvas 한 장), `split`(바마다 Canvas 한 장) |
| `safe` | `1`이면 안전 영역(분홍 실선)과 viewport(하늘색 점선)의 테두리, 크기를 고정 Canvas에 그린다. 두 선이 겹치면 안전 영역의 여백이 0이다. 키보드가 열리면 남은 영역을 연두색으로 더 그린다 |
| `field` | Canvas에 그린 텍스트 필드의 자리. **`none`**, `list`(목록과 함께 스크롤), `fixed`(하단 고정, 탭 바를 대신함) |
| `gestures` | `1`이면 화면 전체를 덮는 투명 Canvas가 터치를 받아 탭, 길게 누르기, 가로 드래그, 핀치, 세로 슬라이더를 구분하고 횟수를 그린다. `inner-canvas`에서는 쓰지 않는다 |
| `touch` | `gestures` 전용. 터치 시작을 다루는 방식. **`pass`**, `prevent`(Urivf처럼 `preventDefault()`), `shield`(`prevent`에 더해 `window`에서 전파를 막음) |
| `after` | 손가락을 뗀 150ms 뒤, 관성이 남아 있을 때 앱이 하는 일. **`none`**, `jump`, `animate`(매 프레임 `scrollTop` 쓰기), `smooth`(브라우저에 맡김), `grow`·`shrink`(목록 길이 ±1200) |
| `margin` | `window-canvas` 전용. 창이 화면 위아래로 더 그려 두는 높이. `100`, **`400`**, `800` |
| `buffers` | `window-canvas` 전용. 번갈아 쓰는 Canvas 수. `1`, **`2`** |
| `lead` | `window-canvas` 전용. `1`이면 창을 스크롤 방향 앞쪽에 치우쳐 놓는다 |
| `home` | `split-scroll`, `pinned-canvas` 전용. 장면이 맨 위일 때 문서가 쉬는 자리. **`top`**(문서도 맨 위. 당기면 문서가 튕기고 페이지를 새로 고친다), `middle`(항상 가운데) |
| `overscroll` | 문서의 `overscroll-behavior-y`. **`auto`**, `none`(문서가 튕기지 않고, 맨 위에서 당겨도 페이지를 새로 고치지 않는다) |
| `ruler` | `1`이면 문서 흐름에 둔 눈금을 그린 눈금 옆에 겹친다. 두 눈금의 차이가 장면의 지연이다. `pinned-canvas`에서는 움직이지 않는 눈금을 Canvas와 고정 요소에 나란히 둔다. 두 눈금의 차이가 Canvas의 떨림이다 |
| `at` | 처음 열리는 위치. **`start`**, `middle`, `end` |
| `panel` | `0`이면 패널을 접고 연다 |

- `window-canvas`는 목록을 문서 좌표로 그린 Canvas를 문서 안에 둔다. 스크롤은 브라우저가 Canvas를 밀어서 처리하고, 화면이 여유를 1/4 넘게 쓰면 창을 옮겨 다시 그린다. 창 높이는 `100lvh + 여유 × 2`로 고정이다.
- `underlay`는 `flow-html` 위에 불투명한 고정 Canvas를 덮는다.
- `split-scroll`은 장면의 위치와 관성을 앱이 맡고, 문서에는 주소창을 움직일 공간 40,000px만 둔다. 두 위치를 맞추지 않으므로 `scrollTop`과 그린 위치가 다르다.
- 두 위치를 따로 두는 모드(`split-scroll`, `pinned-canvas`)는 툴바가 접히거나 펼쳐질 때만 문서를 움직인다. 손가락이 3px 움직였을 때 방향과 툴바 상태를 보고 정하며, 나머지 제스처에서는 장면만 움직인다. 문서를 움직였으면 손을 뗄 때 관성을 멈춘다. 문서가 미끄러지는 동안에는 iOS가 터치 이벤트를 보내지 않아 다음 제스처가 무시되기 때문이다. 브라우저의 스크롤바도 숨긴다. 장면이 아니라 문서의 위치를 가리키고, 끌면 문서만 움직이기 때문이다.
- `pinned-canvas`는 스크롤을 `split-scroll`과 똑같이 앱이 맡는다. Canvas는 문서 안에 두고, 스크롤된 만큼 CSS 스크롤 연결 애니메이션으로 되돌려 화면에 머물게 한다. Canvas는 viewport보다 위아래로 120px 커서 상태 막대와 툴바 뒤까지 닿는다. 애니메이션이 메인 스레드와 따로 도는 Safari 26.4 이상에서 쓴다.
- `home=middle`은 페이지를 열 때부터 문서를 가운데에 둔다. 상태 막대를 탭해 Safari가 문서를 맨 위로 보내기 시작하면 바로 멈추고, 장면만 맨 위로 옮긴 뒤 문서를 가운데로 되돌린다. 문서가 맨 위에 닿으면 상태 막대 뒤가 배경색이 되기 때문이다. 연달아 빠르게 튕기면 여유를 다 써서 맨 위에 닿을 수 있으므로 `overscroll=none`과 함께 쓴다.
- `layer=webgl`은 2D로 그린 장면을 WebGL2 Canvas로 복사한다. 툴바 뒤에 보이는지를 가리는 용도이며, 복사 비용 때문에 프레임 시간은 WebGL로 직접 그리는 앱과 비교할 수 없다.
- `extent`를 바꾸면 표면을 다시 만들지 않고 문서 높이만 바꾼다.
- 텍스트 필드는 상자, 글자, 선택, 커서를 Canvas에 그리고 같은 자리에 투명한 `<input>`을 겹친다. 탭, 포커스, 키보드, 한글 조합은 `<input>`이 받는다. `list`는 문서를 그리는 Canvas 모드(`fixed-canvas`, `sticky-canvas`, `underlay`, `window-canvas`)에서 쓴다.
- `flow-html`과 `window-canvas`는 문서 자체가 장면이라 `height`, `extra`, `ruler`를 쓰지 않는다. 클립은 고정 요소 두 개로 위아래를 가려 만든다.
- `pinned-canvas`도 `height`와 `extra`를 쓰지 않는다. `controls`와 `safe`는 다른 모드처럼 별도의 고정 Canvas에 그린다.
- 눈금은 툴바 뒤로도 지나가므로 툴바 뒤를 판정할 때는 끈다.
- 페이지 배경은 띠에 없는 청록색이다. 툴바 뒤가 청록색이면 장면이 아니라 배경색이 보이는 것이다.

계측값은 패널과 `window.scrollLab.metrics`에 있다. `setExtent`, `scrollTo`, `animateTo`로 앱이 하는 이동과 범위 변경을 흉내 낼 수 있다. `빈 px`는 스크립트가 아는 위치로 계산한 값이라, 화면이 더 앞서 나간 순간의 빈 곳은 녹화나 캡처로 확인한다. 녹화 전에 `계측 초기화`나 `window.scrollLab.reset()`으로 비운다.

## 소스

| 파일 | 역할 |
| --- | --- |
| `src/conditions.ts` | 쿼리와 조건 |
| `src/document-scroll.ts` | 문서 높이, 이벤트, 프레임. React와 그리기에 의존하지 않는다 |
| `src/scene.ts` | 모든 모드가 함께 쓰는 Canvas·HTML 장면 |
| `src/surface.ts` | 모드별 표면 배치 |
| `src/split-scroll.ts` | 앱이 맡는 스크롤 위치와 관성 (후보 C, D) |
| `src/layer.ts` | 화면에 놓는 Canvas 2D 또는 WebGL2 |
| `src/window-canvas.ts` | 문서와 함께 움직이는 창 Canvas |
| `src/pinned-canvas.ts` | 문서 안에 두고 화면에 붙잡은 Canvas (후보 D). 애니메이션은 `src/index.css`에 있다 |
| `src/environment.ts` | 안전 영역과 키보드 높이 읽기 |
| `src/text-field.ts` | Canvas에 그리는 텍스트 필드와 그 위의 `<input>` |
| `src/gestures.ts` | 터치를 받는 투명 Canvas와 세로 슬라이더 |
| `src/after-touch.ts` | 관성 중에 앱이 하는 변경과 그 결과 |
| `src/controls.ts` | 고정 제목과 탭 바, 안전 영역 테두리 |
| `src/metrics.ts` | 계측 |
| `src/stage.ts` | 문서, 표면, 계측의 연결과 Canvas 내부 스크롤 |
| `src/App.tsx` | 조건 패널 |
