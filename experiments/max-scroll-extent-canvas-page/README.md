# 뷰 확장 실험 페이지

Urivf 없이 모바일 브라우저의 문서 스크롤, 주소창, 툴바 뒤 배경을 비교하는 페이지다. 목적과 판정 기준은 [작업 계획의 0단계](../../safari-scroll-plan.md#0단계-구현-방식-연구)에 있다.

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
| `mode` | `inner-canvas`, **`fixed-canvas`**, `sticky-canvas`, `fixed-html`, `flow-html`, `window-canvas`, `underlay` |
| `extent` | `0`, **`1200`**, `4800` |
| `height` | **`dvh`**, `lvh`, `svh` |
| `extra` | **`0`**, `96` |
| `paint` | **`surface`**, `clip` |
| `controls` | 안전 영역 안에 놓은 고정 제목과 탭 바. **`none`**, `canvas`(화면 전체를 덮는 투명 Canvas 한 장), `split`(바마다 Canvas 한 장) |
| `safe` | `1`이면 안전 영역(분홍 실선)과 viewport(하늘색 점선)의 테두리, 크기를 고정 Canvas에 그린다. 두 선이 겹치면 안전 영역의 여백이 0이다. 키보드가 열리면 남은 영역을 연두색으로 더 그린다 |
| `field` | Canvas에 그린 텍스트 필드의 자리. **`none`**, `list`(목록과 함께 스크롤), `fixed`(하단 고정, 탭 바를 대신함) |
| `margin` | `window-canvas` 전용. 창이 화면 위아래로 더 그려 두는 높이. `100`, **`400`**, `800` |
| `buffers` | `window-canvas` 전용. 번갈아 쓰는 Canvas 수. `1`, **`2`** |
| `lead` | `window-canvas` 전용. `1`이면 창을 스크롤 방향 앞쪽에 치우쳐 놓는다 |
| `ruler` | `1`이면 문서 흐름에 둔 눈금을 그린 눈금 옆에 겹친다. 두 눈금의 차이가 장면의 지연이다 |
| `at` | 처음 열리는 위치. **`start`**, `middle`, `end` |
| `panel` | `0`이면 패널을 접고 연다 |

- `window-canvas`는 목록을 문서 좌표로 그린 Canvas를 문서 안에 둔다. 스크롤은 브라우저가 Canvas를 밀어서 처리하고, 화면이 여유를 1/4 넘게 쓰면 창을 옮겨 다시 그린다. 창 높이는 `100lvh + 여유 × 2`로 고정이다.
- `underlay`는 `flow-html` 위에 불투명한 고정 Canvas를 덮는다.
- 텍스트 필드는 상자, 글자, 선택, 커서를 Canvas에 그리고 같은 자리에 투명한 `<input>`을 겹친다. 탭, 포커스, 키보드, 한글 조합은 `<input>`이 받는다. `list`는 문서를 그리는 Canvas 모드(`fixed-canvas`, `sticky-canvas`, `underlay`, `window-canvas`)에서 쓴다.
- `flow-html`과 `window-canvas`는 문서 자체가 장면이라 `height`, `extra`, `ruler`를 쓰지 않는다. 클립은 고정 요소 두 개로 위아래를 가려 만든다.
- 눈금은 툴바 뒤로도 지나가므로 툴바 뒤를 판정할 때는 끈다.
- 페이지 배경은 띠에 없는 청록색이다. 툴바 뒤가 청록색이면 장면이 아니라 배경색이 보이는 것이다.

계측값은 패널과 `window.scrollLab.metrics`에 있다. `빈 px`는 스크립트가 아는 위치로 계산한 값이라, 화면이 더 앞서 나간 순간의 빈 곳은 녹화나 캡처로 확인한다. 녹화 전에 `계측 초기화`나 `window.scrollLab.reset()`으로 비운다.

## 소스

| 파일 | 역할 |
| --- | --- |
| `src/conditions.ts` | 쿼리와 조건 |
| `src/document-scroll.ts` | 문서 높이, 이벤트, 프레임. React와 그리기에 의존하지 않는다 |
| `src/scene.ts` | 모든 모드가 함께 쓰는 Canvas·HTML 장면 |
| `src/surface.ts` | 모드별 표면 배치 |
| `src/window-canvas.ts` | 문서와 함께 움직이는 창 Canvas |
| `src/environment.ts` | 안전 영역과 키보드 높이 읽기 |
| `src/text-field.ts` | Canvas에 그리는 텍스트 필드와 그 위의 `<input>` |
| `src/controls.ts` | 고정 제목과 탭 바, 안전 영역 테두리 |
| `src/metrics.ts` | 계측 |
| `src/stage.ts` | 문서, 표면, 계측의 연결과 Canvas 내부 스크롤 |
| `src/App.tsx` | 조건 패널 |
