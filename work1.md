# work1. Urivf 모바일 웹 스크롤과 Safari 툴바 배경 작업 계획

작성일 2027-01-01 · 0단계 결론 2027-01-02 · 검토 기준 `e60593a` · **2027-01-02 종료. 0단계 연구 완료, 1~4단계는 [work2](work2.md)로 옮김**

> 이 문서는 더 갱신하지 않는다. 연구 결과와 설계 근거로 남긴다. 체크하지 않은 항목은 여기서 끝내지 못한 일이며, 진행 상태와 새 결과는 [work2](work2.md)에 적는다. 원래 이름은 `safari-scroll-plan.md`다.

## 목표

1. Urivf의 주 세로 스크롤을 손가락으로 밀면 모바일 브라우저가 문서 스크롤로 받아 주소창과 도구 막대를 접고, 반대로 밀면 다시 펼친다. iOS 상태 막대를 탭하면 현재 탭이나 화면의 목록이 맨 위로 돌아온다.
2. iPhone Safari의 플로팅 툴바가 페이지를 비춰 주는 상태에서는, Urivf 스크롤 영역의 위아래 경계를 지나서도 **움직이는 실제 장면**이 이어져 보인다. 리스트의 그림·글자나 스크롤 영역 바깥의 배경 장식이 프레임에 맞춰 움직이는 것으로 확인한다. Safari가 배경을 단색으로 합성하는 상태에서는 페이지 가장자리와 같은 색으로 잇는다.
3. 앱이 위 두 동작을 가질지 **웹 설정에서 고르게 한다.** 이 문서에서는 두 동작을 묶어 **뷰 확장**이라고 부른다. 켜지 않은 앱은 지금처럼 고정된 뷰 안에서만 스크롤한다. 설정의 이름과 모양은 [초안](#웹-설정에서-뷰-확장-선택)만 두고, 연구가 끝난 뒤 확정한다.

첫 대상은 **전체 페이지를 소유한 단일 Urivf 웹 뷰**와 **전면의 주 세로 스크롤 하나**다. iPhone Safari에서 두 목표를 확인하고, Android Chrome에서 주소창 동작을 확인한다. 인앱 브라우저의 닫기 제스처는 원 이슈처럼 별도로 관찰하고 호스트별 결과를 기록한다. 앱 안의 Cupertino 반투명 바는 렌더 경계를 재현하고 비교하는 데 쓴다.

## 단계 요약

**0단계 연구를 마쳤고, 후보 B를 골랐다.** 브라우저가 문서를 스크롤하고, 목록은 문서 안의 움직이는 창 Canvas에, 고정 컨트롤은 그 위의 투명한 고정 Canvas에 그린다. 근거와 확인하지 못한 조건은 [연구 결론](#연구-결론)에 있다. 1~4단계는 이 결론에 맞춰 고친 초안이고, 하지 않은 채로 [work2](work2.md)에 옮겼다.

| 단계 | 작업 | 완료를 판단할 결과 | 상태 |
| --- | --- | --- | --- |
| [준비](#준비) | 실행 환경, 기기, 기록 방법을 맞춘다 | iPhone Safari에서 실험 페이지가 열린다 | iPhone 12에서 열림. iOS 26 계열과 Android 기기는 없음 |
| [0](#0단계-구현-방식-연구) | 실험 페이지에서 구현 후보를 비교한다 | 고른 방식과 근거, 확인하지 못한 조건이 [연구 결론](#연구-결론)에 있다 | 마침. 후보 B. iPhone 12, iOS 27.2.1에서만 확인했다 |
| [1](#1단계-cupertino-2-기준-장면) | Cupertino 2에 비교용 장면과 계측을 넣고 변경 전 동작을 기록한다 | 네 가지 조합을 주소로 열 수 있고, 기준 기록이 있다 | 하지 않음. work2의 w1 |
| [2](#2단계-문서-스크롤-연결) | 문서와 목록의 스크롤 위치를 잇는다. 샘플 코드만 쓴다 | 드래그 한 번에 목록과 주소창이 함께 반응하고, 상태 막대 탭으로 목록이 맨 위에 간다 | 하지 않음. work2의 w3 |
| [3](#3단계-가장자리-렌더링) | 목록과 고정 컨트롤을 다른 Canvas로 나누고, 목록을 툴바 뒤까지 그린다 | 실제 픽셀이 이어지는 조건과 단색이 되는 조건이 표로 정리된다 | 하지 않음. work2의 w2, w4 |
| [4](#4단계-sdk-이관과-회귀-검사) | 검증한 경로를 SDK로 옮기고, 웹 설정으로 켜고 끄게 한다 | 설정을 끈 앱의 동작이 지금과 같고, 켠 앱의 자동 검사와 실기기 결과가 함께 있다 | 하지 않음. work2의 w5, w6 |

주소창(목표 1)과 툴바 배경(목표 2)은 따로 판정한다. 툴바 배경이 막혀도 문서 스크롤의 결론만으로 Urivf 적용을 시작할 수 있다.

## 준비

모든 단계에서 같은 환경과 기록 방법을 쓴다.

- [x] **Node 버전.** 저장소는 Node 26 이상을 요구하고 이 Mac의 기본값은 24.22.3이다. 설치돼 있는 26.13.1을 `nvm use 26`으로 선택한다.
- [x] **실험 서버.** 아래 서버를 띄우고 iPhone에서 `http://<Mac의 LAN 주소>:5173/`로 연다.

  ```sh
  cd experiments/max-scroll-extent-canvas-page && npm run dev -- --host 0.0.0.0
  ```

- [ ] **기기.** 아래 표의 빈 곳을 채우거나, 채우지 못한 범위를 결과에 "미확인"으로 적는다.

  | 대상 | 현재 상태 | 쓰임 |
  | --- | --- | --- |
  | iPhone 12, iOS 27.2.1 | 연결됨 | 판정 기준 |
  | iPhone 17·18 Pro 시뮬레이터, iOS 27.2 | 설치됨 | 조건을 미리 걸러 보는 용도. 최종 판정은 실기기에서 한다 |
  | iOS 26 계열 | 기기와 시뮬레이터 런타임 모두 없음 | 연구 결론을 내기 전에 마련한다. 없으면 "미확인"으로 남긴다 |
  | Android Chrome 실기기 | 확인되지 않음. `adb`도 설치돼 있지 않음 | 연구 결론을 내기 전에 마련한다. 없으면 "미확인"으로 남긴다 |

- [ ] **기록.** 조건은 모두 주소의 쿼리로 재현할 수 있게 하고, 결과는 이 문서의 [결과 기록](#결과-기록)에 적는다. 화면 녹화와 로그는 저장소에 넣지 않는다. 자동 검사는 제한 시간 20분, 반복 30회 이내로 한다. [작업 지침](.github/copilot-instructions.md)

## 0단계 구현 방식 연구

뷰 확장을 어떻게 구현하는 것이 좋을지 Urivf 없이 확인한다. 기존 React·TypeScript·Vite [실험 프로젝트](experiments/max-scroll-extent-canvas-page/package.json)에 후보를 만들고 같은 장면, 같은 기기에서 비교한다. 여기서 `maxScrollExtent`는 실험 페이지가 정한 이동 범위다. 배경 자료는 [링크와 현재 코드에서 확인한 내용](#링크와-현재-코드에서-확인한-내용)에 있다.

### 연구 질문

| 번호 | 질문 | 작업 | 결론으로 정할 것 |
| --- | --- | --- | --- |
| Q1 | 문서가 스크롤되면 주소창과 상태 막대 탭이 동작하는가? 스크롤 위치와 관성은 브라우저와 앱 중 누가 맡는 편이 나은가? | 0-7, 0-11 | 구현 후보 |
| Q2 | 표면을 어디에, 어떤 높이로 두어야 툴바가 움직이는 동안 장면이 흔들리거나 비지 않는가? | 0-7 | 표면 배치, 높이 단위, 문서 높이 계산식 |
| Q3 | 툴바 뒤에 움직이는 Canvas 픽셀이 보이는가? HTML, Canvas 2D, WebGL에서 결과가 다른가? | 0-7, 0-8 | 가장자리 렌더링의 가능 범위 |
| Q4 | 탭, 길게 누르기, 가로 드래그, 세로 슬라이더, 핀치, 입력창이 그대로 동작하는가? | 0-9 | 터치 정책 |
| Q5 | 앱이 위치를 옮기거나 목록 길이가 바뀌어도 문서와 장면이 맞는가? | 0-10 | 위치를 맞추는 규칙 |
| Q6 | 뷰 확장을 켜고 끌 수 있는가? 문서 스크롤과 가장자리 렌더링을 따로 켜야 할 이유가 있는가? | 0-10 | 웹 설정의 모양 |

### 구현 후보

| 후보 | 스크롤 위치와 관성 | 표면 | 만드는 시점 |
| --- | --- | --- | --- |
| 기준: 뷰 확장 꺼짐 | 앱 | 고정 Canvas. 문서 이동 범위는 0 | 처음부터 |
| A: 직접 연결 | 브라우저 | 고정 Canvas가 매 프레임 문서의 `scrollTop` 위치를 그린다 | 처음부터 |
| B: 표면 분리 (선택) | 브라우저 | 목록은 문서 좌표로 그린 **움직이는 창 Canvas**, 고정 컨트롤은 그 위의 투명한 고정 Canvas. 창은 화면보다 위아래로 400px 더 그려 두고, 여유가 줄면 옮겨 다시 그린다 | 만듦: `mode=window-canvas` |
| B의 예비안: 문서 띠 | 브라우저 | A의 고정 Canvas 아래에 같은 장면을 문서 흐름으로 깔아 툴바 뒤에서만 보이게 한다 | 만듦: `mode=underlay` |
| C: 문서 공간 분리 | 앱 | 고정 Canvas. 주소창을 움직일 스크롤 문서를 따로 둔다. Flutter의 `web_address_bar`와 같은 방식 | 만듦: `mode=split-scroll` |

후보는 아래 기준으로 고른다.

- **반드시 만족할 것.** 손가락 드래그로 주소창이 접히고 펼쳐진다. 상태 막대 탭으로 장면이 맨 위에 간다. Q4의 제스처가 한 번씩만 동작한다. 멈춘 뒤 문서 위치와 그린 위치의 차이가 1 CSS px 이내다. C처럼 문서와 장면의 위치를 따로 두는 구성에서는 위치 차이 대신 두 위치가 서로 끌어당기지 않는지 본다.
- **비교할 것.** 관성 중 장면의 지연, 툴바 뒤에 보이는 픽셀, 툴바 전환 중 빈 프레임과 백킹 리사이즈 횟수, 프레임 시간 p95, Urivf에 옮길 때 고쳐야 할 범위.

### 비교 모드

| 모드 | 구성 | 확인할 차이 |
| --- | --- | --- |
| Canvas 내부 스크롤 (기준) | 문서 이동 범위는 0으로 두고, `touch-action: none`인 고정 Canvas의 그리기 위치만 드래그·휠에 따라 바꾼다. | Canvas 안에서 장면만 움직일 때 Safari 주소창이 어떻게 반응하는지 확인한다. |
| 고정 Canvas (후보 A) | 일반 흐름의 높이 요소에 `root.clientHeight + maxScrollExtent`를 적용한다. 별도 `fixed` Canvas가 매 프레임 `clamp(root.scrollTop, 0, maxScrollExtent)` 위치를 그린다. | 문서와 장면의 1:1 이동, 주소창 접기·펼치기, 상태 막대 탭, 툴바 뒤 실제 픽셀을 확인한다. |
| Sticky Canvas | 동일한 문서 안에서 표면을 `sticky`로 붙이고, Canvas 그리기에 같은 문서 오프셋을 사용한다. | 표면 높이가 문서 viewport를 초과할 때 문서 범위가 늘어나거나 끝에서 표면이 위로 밀리는지 확인한다. |
| 고정 HTML / 문서 흐름 HTML | 같은 패턴을 고정 요소와 일반 흐름 요소에서 각각 HTML로 그린다. | 고정 HTML까지 같은 증상이면 배치나 Safari 합성을 우선 확인한다. 고정 HTML은 보이고 고정 Canvas만 가려지면 Canvas 레이어를 우선 확인한다. 문서 흐름 HTML은 Safari가 해당 설정에서 페이지 픽셀을 합성하는지 판단하는 기준이다. |
| 고정 React Native Skia Web | 고정 Canvas와 같은 DOM 호스트, 문서 범위, 콘텐츠 좌표와 클립을 사용하고, 표면 안에서 그리는 부분을 Skia의 `<Canvas>`로 교체한다. | 만들지 않았다. 대신 화면 Canvas의 종류를 `layer=webgl`로 바꿔 비교했다. [이유](#react-native-skia-web-적용-범위) |

후보 B는 `window-canvas`, 예비안은 `underlay` 모드다. 고정 컨트롤은 `controls` 쿼리로 어느 모드에나 덮는다. 후보 C는 `split-scroll` 모드다.

### 작업

- [x] **0-1 페이지 뼈대.** Vite 템플릿의 내용과 쓰지 않는 그림을 지운다. `index.html`의 viewport 메타에 `viewport-fit=cover`를 넣는다. 화면과 그리기, 문서 스크롤, 계측을 `App.tsx`, `scene.ts`, `document-scroll.ts`, `metrics.ts`로 나눈다. `document-scroll.ts`는 React와 그리기 코드에 의존하지 않게 해서, 나중에 Urivf로 옮길 부분을 한곳에 모은다. [HTML 진입점](experiments/max-scroll-extent-canvas-page/index.html) · [실험 화면 진입점](experiments/max-scroll-extent-canvas-page/src/App.tsx)
- [x] **0-2 조건 전환.** 모드, `maxScrollExtent` 0·1200·4800 CSS px, 표면 높이 `100dvh`·`100lvh`·`100svh`, 추가 높이 0·96px, **논리 viewport 클립 / 표면 전체 페인트**를 패널과 쿼리에서 바꿀 수 있게 한다. 예: `?mode=fixed-canvas&extent=1200&height=dvh&extra=0&paint=surface`. 초기값은 이 예와 같다. 상·중·하단 이동 버튼은 끝점 확인에만 쓰고, 주소창 동작은 손가락 드래그로 확인한다. 녹화할 때는 패널을 접는다. 처음 열리는 위치 `at`, 패널 접기 `panel=0`, 문서 눈금 `ruler=1`도 쿼리로 정한다. [조건 목록](experiments/max-scroll-extent-canvas-page/README.md#조건)
- [x] **0-3 공통 장면.** Canvas와 HTML에 같은 고대비 띠와 콘텐츠 좌표 번호를 그린다. 클립 모드에서는 논리 스크롤 viewport 밖의 위아래 띠를 배경색으로 표시하고, 전체 페인트에서는 같은 장면을 그 띠까지 잇는다. 양쪽의 콘텐츠 오프셋은 같게 유지한다. Canvas는 CSS 표면 크기와 DPR에 맞춰 백킹을 만들고 보이는 항목만 그린다.
- [x] **0-4 고정 Canvas와 대조 모드.** 고정 Canvas부터 만들고 Canvas 내부 스크롤, 고정 HTML, 문서 흐름 HTML, Sticky Canvas 순으로 더한다. 문서 스크롤 모드에서는 브라우저의 기본 세로 제스처를 쓴다.
- [x] **0-5 계측.** 지연과 문서 높이 계산식은 0-7의 기록으로 정했다. 문서 `scroll`, `resize`, `visualViewport` 변경을 한 번의 `requestAnimationFrame`으로 모은다. 프레임마다 아래 값을 화면에 표시하고 `window.scrollLab`으로도 읽을 수 있게 한다. 바운스는 원본 값으로 남기고 그리는 오프셋만 제한한다.
  - 목표 범위와 `scrollHeight - clientHeight`, 원본 `scrollTop`과 실제로 그린 오프셋
  - 표면 `top`·`height`, `innerHeight`, `visualViewport.height`·`offsetTop`·`scale`, 상하 safe area, DPR
  - `pointercancel` 횟수, Canvas 백킹 리사이즈 횟수, 프레임 시간 p95
  - 관성 중 지연. 문서 흐름에 둔 HTML 눈금을 Canvas 눈금 옆에 겹쳐 놓고, 녹화에서 어긋난 px를 읽는다.
  - 툴바가 펼쳐졌을 때와 접혔을 때 각각 끝까지 민 `scrollTop`. 문서 높이 계산식이 `clientHeight`를 그대로 써도 되는지 여기서 정한다.
- [x] **0-6 PC 자동 검사.** 실험 폴더에서 `npm run build`와 `npm run lint`를 실행한다. Playwright WebKit으로 길이 0과 1200px의 시작·중간·끝, `+96px`, 창 크기 변경을 확인하는 검사를 `tests/`에 둔다. 클립 전환 시에는 오프셋을 고정하고 위아래 띠의 픽셀만 비교한다. Sticky의 범위·위치 차이는 관찰값으로 남긴다.
- [ ] **0-7 기기 확인.** 시뮬레이터에서 조건을 거른 뒤 iPhone에서 녹화한다. 1~3은 iPhone 12에서 XCUITest의 드래그와 초당 30프레임 화면 녹화로 확인했다. 4는 Android 기기가 없어 미확인이다.
  1. Canvas 내부 스크롤과 고정 Canvas에서 드래그, 역방향 드래그, 상태 막대 탭을 비교한다.
  2. 고정 Canvas, Sticky Canvas, 고정 HTML, 문서 흐름 HTML의 시작·중간·끝에서 툴바 뒤에 **움직이는 띠나 좌표 번호가 이어지는지**, **단색만 보이는지**를 기록한다.
  3. 표면 높이 `dvh`·`lvh`·`svh`에서 툴바 전환 중 빈 프레임과 표면 이동을 기록한다.
  4. Android Chrome에서 문서 스크롤과 주소창 동작을 확인한다.
- [x] **0-8 Canvas 레이어 대조.** 화면 Canvas를 WebGL2로 바꿔(`layer=webgl`) Canvas 2D와 같은 조건을 iPhone에서 비교했다. 결과는 같다. 고정 Canvas는 WebGL도 단색이고, 문서 안의 창 Canvas는 WebGL도 움직이는 픽셀이 보인다. React Native Skia 모드는 만들지 않았다. [이유](#react-native-skia-web-적용-범위)
- [x] **0-9 입력과 제스처.** 입력창과 키보드, 나머지 제스처를 iPhone 12에서 확인했다. Canvas 안에 탭, 길게 누르기, 가로 드래그 영역과 세로 슬라이더를 그리고, 그 위에 HTML 입력창을 하나 둔다.
  - Canvas에 `touch-action: pan-y`를 주고, 브라우저가 세로 제스처를 가져갈 때 `pointercancel`이 한 번만 오는지 확인한다.
  - 세로 슬라이더에는 `touch-action: none`인 DOM 타깃을 겹쳐 문서가 스크롤되지 않는지 확인한다.
  - Urivf처럼 `touchstart`에서 `preventDefault()`를 부르는 리스너를 넣어 문서 스크롤이 막히는지, `window` 캡처 단계에서 전파를 멈추면 풀리는지 확인한다.
  - 키보드를 열고 닫을 때 문서 위치와 표면 크기가 어떻게 바뀌는지 기록한다.
- [x] **0-10 위치 이동, 범위 변화, 켜고 끄기.**
  - 즉시 이동과 매 프레임 `scrollTop`을 쓰는 애니메이션을 비교하고, 관성 중에 쓴 값이 적용되는지 확인한다.
  - 스크롤 중에 목록 길이를 늘리고 줄인다. 짧은 목록으로 바꿨다가 돌아왔을 때 이전 위치가 유지되는지 확인한다.
  - 새로고침과 뒤로 가기(BFCache) 뒤에 문서와 장면의 위치가 맞는지 확인한다.
  - 뷰 확장을 10번 켜고 끈 뒤 문서 스타일, 리스너, 높이 요소가 처음과 같은지 확인한다. 문서 스크롤만 켠 상태와 가장자리 렌더링까지 켠 상태도 비교한다.
- [x] **0-11 후보 비교.** 후보 B와 예비안은 Canvas 2D와 WebGL2로 만들어 iPhone 12에서 확인했다. 후보 C는 드래그, 관성, 주소창, 상태 막대 탭, 제스처까지만 만들어 같은 기기에서 비교했다. 0-7에서 고정 표면만 단색이었다면 후보 B도 만든다.
- [x] **0-12 결론.** [연구 결론](#연구-결론)을 채우고 후보를 고른다. 그 결과로 [Urivf 적용 초안](#urivf-적용-초안)의 설계안과 1~4단계, 웹 설정을 고친다.

### React Native Skia Web 적용 범위

실험에 넣지 않았다. 알고 싶은 것은 Safari가 툴바 뒤에 **WebGL로 그린 화면 Canvas**를 보여 주는지였고, 이것은 `layer=webgl`로 직접 확인했다.

- v3.15.2는 공유 WebGL 표면에서 그린 프레임을 화면의 2D Canvas에 `drawImage`로 옮긴다. 툴바 합성이 보는 것은 2D Canvas이므로, 이미 확인한 Canvas 2D와 같은 조건이다. [React Native Skia v3.15.2 표시 구현](https://github.com/wcandillon/react-native-skia/blob/v3.15.2/packages/skia/src/views/SkiaWebRenderer.ts) · [공유 WebGL 표면](https://github.com/wcandillon/react-native-skia/blob/v3.15.2/packages/skia/src/skia/web/SharedWebGLContext.ts)
- Urivf의 `ganesh-webgl2` 직접 표시 경로는 화면 Canvas의 WebGL2 컨텍스트에 그린다. `layer=webgl`은 같은 종류의 컨텍스트(`antialias: false`)를 쓴다. 다만 2D로 그린 장면을 복사하므로, CanvasKit으로 직접 그릴 때의 프레임 시간은 알 수 없다. 이것은 1-5와 3-4에서 잰다. [Urivf 표시 표면](Urivf/engine/skia-web/src/surface.ts#L112)

### 결과에 따른 적용 방향

| 연구 결과 | 스크롤 연결(2단계) | 가장자리 렌더링(3단계) |
| --- | --- | --- |
| A가 문서와 1:1로 움직이고, 툴바 뒤에도 움직이는 픽셀이 보인다 | A | 고정 표면으로 진행한다 |
| A가 1:1로 움직이지만 고정 HTML까지 단색이고, 문서 흐름 HTML만 보인다 | A 또는 B | B의 결과로 정한다 |
| A가 1:1로 움직이고 고정 HTML은 보이는데, 고정 Canvas만 단색이다 | A | 0-8에서 Canvas 레이어의 원인을 좁힌 뒤 정한다 |
| 문서 흐름 HTML도 단색이다 | A | 배경색 맞추기(3-7)로 줄인다 |
| A의 장면이 관성 중에 눈에 띄게 늦거나 기존 제스처를 지킬 수 없다 | C | C의 표면에서 툴바 뒤를 다시 확인하고 정한다 |
| 어느 후보도 반드시 만족할 기준을 채우지 못한다 | 적용하지 않는다 | 막힌 조건을 기록하고 목표를 다시 정한다 |

**0단계 완료 기준**

- Q1~Q6에 답이 있다. 확인하지 못한 항목은 "미확인"과 이유를 적는다.
- 기준, A, C의 주소창 반응 차이를 iPhone 녹화로 확인했다. 녹화는 분석한 뒤 지웠다.
- A에서 문서 범위와 목표 범위의 차이가 1 CSS px 이내이고, 같은 화면 크기에서 표면 원점이 유지된다. 그렇지 않으면 원인을 적는다.
- 위 표에서 한 행을 골랐고, 표면 높이 단위와 문서 높이 계산식이 정해져 있다.
- Urivf 적용 초안이 결론에 맞게 고쳐져 있다. 이 초안을 검토한 뒤 1단계를 시작한다.

## 결과 기록

단계를 마칠 때마다 한 조건에 한 줄씩 적는다. "툴바 뒤"에는 `픽셀`, `단색`, `미확인` 중 하나를 쓴다.

| 단계 | 기기·OS | 조건(쿼리) | 위치·툴바 상태 | 주소창 반응 | 툴바 뒤 | 비고 |
| --- | --- | --- | --- | --- | --- | --- |
| 0-6 | PC, Playwright WebKit 27.2 | `mode=fixed-canvas`·`fixed-html`, `extent=0`·`1200`, `extra=0`·`96` | 시작·중간·끝, 프로그램 이동 | 해당 없음 | 해당 없음 | 범위와 그린 위치의 오차 1px 이내, 표면 top 0. 같은 오프셋에서 `flow-html`과 같은 장면 |
| 0-6 | PC, Playwright WebKit 27.2 | `mode=sticky-canvas&extra=96` | 시작·중간·끝, 프로그램 이동 | 해당 없음 | 해당 없음 | `extent=1200`의 끝에서 표면 top −96. `extent=0`인데 문서 범위 96 |
| 0-7 사전 | iPhone 17 시뮬레이터, iOS 27.2 | `mode=fixed-canvas&extent=1200&height=dvh&extra=0&paint=surface` | 시작, 툴바 펼침 | 해당 없음 | 단색 | `clientHeight` 714, 표면 높이 714. 상태 막대 뒤도 페이지 배경색 |
| 0-7 사전 | iPhone 17 시뮬레이터, iOS 27.2 | 위와 같음 | 중간, 위로 드래그한 뒤 툴바 접힘 | 접힘 | 단색 | `innerHeight`와 표면 높이는 754로 늘고 `clientHeight`는 714 그대로. 역방향 드래그와 상태 막대 탭은 미확인 |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=inner-canvas&extent=1200&height=dvh&extra=0&paint=surface` | 시작·중간·끝 | 접히지 않음. 상태 막대 탭에도 그대로 | 단색 | 문서 `scrollTop`은 계속 0 |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=fixed-canvas&extent=1200&height=dvh&extra=0&paint=surface` | 시작·중간·끝, 펼침·접힘 | 접힘·펼침. 상태 막대 탭으로 맨 위 | 단색 | 페이지 배경색. 멈춘 뒤 오차 0px. 프레임 p95 17ms, 백킹 리사이즈 23회 |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=fixed-canvas&extent=1200&height=dvh&extra=96&paint=surface` | 위와 같음 | 위와 같음 | 단색 | 표면이 툴바 아래까지 이어져도 경계에서 잘림 |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=fixed-canvas&extent=1200&height=lvh&extra=0&paint=surface` | 위와 같음 | 위와 같음 | 단색 | 표면 높이 844로 화면 전체와 같지만 잘림. 백킹 리사이즈 1회. 끝에서 `END` 선이 툴바에 가림 |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=sticky-canvas&extent=1200&height=dvh&extra=0&paint=surface` | 위와 같음 | 위와 같음 | 단색 | 고정 Canvas와 같음 |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=fixed-html&extent=1200&height=dvh&extra=0&paint=surface` | 위와 같음 | 위와 같음 | 단색 | 페이지 배경색이 아니라 고정 요소의 띠 색(노랑)으로 칠해짐 |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=flow-html&extent=1200&height=dvh&extra=0&paint=surface` | 시작·중간, 펼침·접힘 | 위와 같음 | 픽셀 | 띠와 번호가 툴바 뒤로 이어짐. 상태 막대 뒤는 시작에서 단색, 중간에서 픽셀 |
| 0-7 | iPhone 12, iOS 27.2.1 | 위와 같음 | 끝, 펼침 | 위와 같음 | 단색 | 문서가 툴바 위에서 끝나 아래에 배경색이 보임. 상태 막대 뒤는 픽셀 |
| 0-11 | iPhone 12, iOS 27.2.1 | `mode=flow-html&extent=4800&controls=canvas`·`split` | 시작·중간, 펼침·접힘 | 접힘·펼침. 상태 막대 탭으로 맨 위 | 픽셀 | 투명한 고정 Canvas가 화면 전체를 덮어도 그대로 보임. 바마다 나눈 것과 차이 없음 |
| 0-11 | iPhone 12, iOS 27.2.1 | `mode=window-canvas&extent=4800&margin=400`, `controls=none`·`canvas` | 위와 같음, 관성 중 | 위와 같음 | 픽셀 | 띠 간격이 어긋난 캡처 없음. 프레임 p95 17ms |
| 0-11 | iPhone 12, iOS 27.2.1 | `mode=underlay&extent=4800` | 위와 같음, 관성 중 | 위와 같음 | 픽셀 | 멈추면 이어지지만 움직이는 캡처 30장 중 23장에서 툴바 경계의 띠가 어긋남 |
| 0-11 | iPhone 12, iOS 27.2.1 | `mode=window-canvas&extent=4800&controls=canvas&safe=1` | 세로, 펼침·접힘 | 접힘 | 픽셀 | 안전 영역 여백 0/0/0/0. 안전 영역이 viewport와 같고 툴바 바로 위에서 끝남 |
| 0-11 | iPhone 12, iOS 27.2.1 | `mode=window-canvas&extent=4800&controls=canvas&safe=1` | 가로, 툴바가 보이지 않는 상태 | 해당 없음 | 해당 없음 | 여백 상 0, 우 47, 하 20, 좌 47. 고정 컨트롤이 그 안에 놓임 |
| 0-9 | iPhone 12, iOS 27.2.1 | `mode=window-canvas&extent=4800&controls=canvas&safe=1&field=list` | 세로, 키보드 열림·스크롤·닫힘 | 키보드가 열리면 접힘 | 픽셀 | 필드가 키보드 위로 올라와 보임. 조합 중인 한글과 커서가 Canvas에 그려짐. 백킹 리사이즈 추가 없음 |
| 0-9 | iPhone 12, iOS 27.2.1 | `mode=window-canvas&extent=4800&controls=canvas&safe=1&field=fixed` | 위와 같음 | 위와 같음 | 픽셀 | 스크롤해도 입력창이 키보드 바로 위에 머묾 |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=fixed-canvas&extent=4800&height=dvh` | 툴바 전환 중 녹화 | 접힘·펼침. 상태 막대 탭으로 맨 위 | 단색 | 표면 아래 끝이 `innerHeight`를 따라 699~739로 움직이고 빈 프레임 없음. 제스처 다섯 번에 백킹 리사이즈 24회 |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=fixed-canvas&extent=4800&height=lvh` | 위와 같음 | 위와 같음 | 단색 | `dvh`와 같은 화면. 추가 백킹 리사이즈 없음 |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=fixed-canvas&extent=4800&height=svh` | 위와 같음 | 위와 같음 | 단색 | 툴바가 접히면 장면 아래 40px이 배경색으로 빔 |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=fixed-canvas&extent=4800&ruler=1` | 300px/s 드래그 녹화 | 위와 같음 | 단색 | 장면이 문서보다 약 10px(2프레임) 늦음. 툴바 전환 중에는 최대 46px |
| 0-7 | iPhone 12, iOS 27.2.1 | `mode=inner-canvas&extent=4800` | 드래그·튕기기 녹화 | 접히지 않음 | 단색 | 표면 높이 699 그대로 |
| 0-8 | iPhone 12, iOS 27.2.1 | `mode=fixed-canvas&extent=4800&layer=webgl` | 툴바 전환 중 녹화 | 접힘·펼침 | 단색 | Canvas 2D와 같음. 빈 프레임 없음 |
| 0-8 | iPhone 12, iOS 27.2.1 | `mode=window-canvas&extent=4800&layer=webgl&controls=canvas` | 펼침·접힘, 관성 중 | 접힘·펼침 | 픽셀 | 고정 컨트롤도 WebGL. 띠 간격이 어긋난 프레임 없음. 튕긴 직후 1프레임의 아래 끝 73px이 빔 |
| 0-9 | iPhone 12, iOS 27.2.1 | `mode=window-canvas&extent=4800&gestures=1`, `touch=pass`·`shield` | 제스처 | 세로 드래그로 접힘 | 픽셀 | 탭, 길게, 가로, 슬라이더, 핀치가 한 번씩. 세로 드래그마다 `pointercancel` 한 번 |
| 0-9 | iPhone 12, iOS 27.2.1 | `mode=window-canvas&extent=4800&gestures=1&touch=prevent` | 제스처 | 반응 없음 | 해당 없음 | 문서가 스크롤되지 않음. 나머지 제스처는 위와 같음 |
| 0-10 | iPhone 12, iOS 27.2.1 | `mode=window-canvas&extent=4800&at=middle`, `after=jump`·`animate`·`smooth`·`grow`·`shrink` | 관성 중 변경, 각 4번 | 해당 없음 | 해당 없음 | 아래 [관성 중 이동](#관성-중-이동) |
| 0-11 | iPhone 12, iOS 27.2.1 | `mode=split-scroll&extent=4800` | 드래그·튕기기 녹화 | 접힘·펼침. 상태 막대 탭으로 맨 위 | 단색 | 장면이 손가락을 바로 따라감. 멈춘 뒤 문서를 가운데로 되돌려도 툴바 상태와 장면이 그대로임. `gestures=1`에서 제스처도 한 번씩 |

iPhone 12에서 확인한 점은 다음과 같다. 세로 방향, 하단 주소창, 라이트 모드 기준이다.

- **적용 방향.** [결과에 따른 적용 방향](#결과에-따른-적용-방향)의 둘째 행에 해당한다. 고정 HTML까지 단색이고 문서 흐름 HTML만 보이므로 Canvas 레이어보다 배치(`fixed`·`sticky`)가 먼저 걸린다. 문서 흐름 안의 Canvas는 2D와 WebGL2 모두 보인다(0-8, 0-11).
- **문서 높이.** 툴바가 접히면 `innerHeight`는 699에서 739로 늘고 `clientHeight`는 699 그대로다. 끝까지 민 `scrollTop`은 펼침에서 1200, 접힘에서 1160이다. 실제 끝은 `scrollHeight - innerHeight`이며, `scrollHeight - clientHeight`는 접힌 상태의 끝과 40px 다르다. `clientHeight + 범위`로 높이를 정하려면 범위도 `clientHeight` 기준으로 재야 한다. 목록을 `clientHeight` 기준으로 배치하고 문서 높이를 `clientHeight + 범위`로 두면, 두 상태 모두 콘텐츠의 끝이 viewport의 아래 끝에 맞는다.
- **툴바 전환 중의 `scrollTop`.** 툴바가 접히거나 펼쳐지는 약 0.4~0.6초 동안, 페이지가 읽는 `scrollTop`과 `innerHeight`는 약 100ms에 한 번만 바뀐다. `requestAnimationFrame`은 그동안에도 17ms 간격으로 불린다. 그래서 `scrollTop`을 읽어 그리는 후보 A는 이 구간에서 멈췄다가 한꺼번에 따라잡는다. 브라우저가 직접 옮기는 B와 터치를 따라가는 C에는 이 현상이 없다. B의 창 여유도 이 지연을 견뎌야 한다. 3000px/s면 100ms에 300px이다.
- **표면 높이.** 고정 표면은 `dvh`와 `lvh` 모두 전환 중에 비지 않는다. `lvh`는 백킹을 다시 만들지 않는다. `svh`는 접힌 상태에서 40px이 빈다. 이번 측정에서 `100lvh`는 툴바 상태와 관계없이 739였다. 앞선 기록의 844와 다르며, 이유는 확인하지 못했다.
- **안전 영역.** 세로에서는 상태 막대와 툴바가 viewport 밖에 있어 `env(safe-area-inset-*)`가 모두 0이다. 툴바가 접히면 viewport와 안전 영역이 함께 699에서 739로 늘어난다. 툴바 뒤에 보이는 장면은 viewport 밖이므로, 그 높이를 안전 영역 값으로는 알 수 없다. 가로에서는 좌우 47, 아래 20이 들어온다. 이때 `innerHeight`는 390, `clientHeight`는 280이라 문서 높이 계산에서 생기는 차이가 110px로 커진다. 가로에서 툴바가 펼쳐진 상태는 확인하지 않았다.
- **키보드.** 키보드가 열려도 `100dvh`는 699 그대로이고 `visualViewport.height`만 396으로 줄어든다. 이때의 `innerHeight`는 재지 않았다. 줄어든 303px은 스크롤에 따라 위치가 바뀐다.
  - 포커스 직후와 아래로 스크롤한 뒤에는 Safari가 레이아웃 viewport를 303px 위로 밀어, 고정 요소의 아래 끝이 키보드 위에 맞는다(`offsetTop` 303). 아래에서 가린 높이만 재면 키보드가 없는 것으로 읽힌다.
  - 문서 시작 쪽으로 스크롤하면 `offsetTop`이 0이 되고 아래 303px이 키보드에 가려진다.
  - 그래서 고정 컨트롤은 위로 밀린 높이(`offsetTop`)와 아래로 가려진 높이(나머지)를 따로 적용해야 한다. 이 값을 쓰지 않은 하단 탭 바는 앞의 상태에서는 키보드 위에 보이고 뒤의 상태에서는 가려진다.
  - 목록 필드를 편집하고 키보드를 닫으면 문서가 원래 위치로 돌아가지 않는다. 처음 시험에서 `scrollTop`이 0에서 354가 됐다.
  - 키보드가 움직이는 동안의 프레임과 긴 글의 커서 이동은 확인하지 않았다.
- **세게 튕긴 직후의 빈 가장자리.** 위아래로 세 번씩 튕기며 관성 중에 캡처했다. Canvas가 없는 문서 흐름 HTML도 여섯 번 중 세 번 비어, 창 방식만의 문제는 아니다. 빈 곳은 대부분 튕긴 뒤 첫 캡처 한 장이다.

  | 조건 | 빈 횟수 (6번 중) | 가장 크게 빈 높이 | 스크립트가 잰 빈 px |
  | --- | --- | --- | --- |
  | `flow-html` | 3 | 236px | 해당 없음 |
  | 창, 여유 400, 2장 | 4 | 371px | 140 |
  | 창, 여유 800, 2장 | 3 | 329px | 0 |
  | 창, 여유 400, 2장, `lead=1` | 4 | 270px | 90 |
  | 창, 여유 400, 1장 | 5 | 233px | 95 |

  이후 2500px/s로 한 번씩 튕긴 녹화(초당 30프레임)에서 빈 프레임은 `flow-html` 2장(최대 122px), 창 Canvas 2D 3장(최대 240px), WebGL 창 1장(73px)이었다.

  표본이 작아 창 설정끼리의 우열은 정하지 않는다. 여유 800에서도 스크립트가 잰 값은 0인데 화면은 비었으므로, 여유를 더 늘려 없앨 수 있는 현상이 아니다. 여유 800에 `lead=1`과 `will-change: transform`을 함께 써도 여섯 번 중 세 번 비어, `will-change`는 코드에 남기지 않았다. XCUITest의 튕기기는 손가락보다 급할 수 있으므로 손으로도 확인한다.

#### 관성 중 이동

손가락을 뗀 150ms 뒤, 문서가 아직 움직일 때 앱이 위치나 범위를 바꿨다.

| 앱이 한 일 | 결과 (각 4번) |
| --- | --- |
| `scrollTop`에 한 번 쓰기 | 바로 적용되지만 **관성이 이어져** 그 자리를 떠난다. 1681에 썼는데 2261에서 멈춤 |
| 매 프레임 `scrollTop` 쓰기 (400ms) | 애니메이션이 끝난 뒤 남은 관성만큼 지나친다. 1733이 목표인데 1905에서 멈춤 |
| `scrollTo({ behavior: 'smooth' })` | 관성이 끊기고 목표에 정확히 멈춘다 |
| `smooth` 바로 다음 프레임에 `scrollTop` 쓰기 | 첫째 줄과 같다. 관성이 끊기지 않는다 |
| 루트를 두 프레임 동안 `overflow: hidden`으로 잠그고 쓰기 | 첫째 줄과 같다. 관성이 끊기지 않는다 |
| 목록을 1200px 늘리기 | 위치와 관성이 그대로 이어진다 |
| 목록을 1200px 줄이기 | 새 끝으로 제한된다 |

- **BFCache.** `scrollRestoration`이 `manual`이면 뒤로 가기로 돌아온 문서는 `pageshow`(`persisted: true`) 뒤에 맨 위로 간다. `pageshow`에서 바로 쓴 위치는 덮인다. `pagehide`에서 기억한 위치를 두 프레임 뒤에 쓰면 돌아온다.
- **켜고 끄기.** 기준 모드와 창 Canvas를 10번 오가도 문서 스타일, 리스너 수, 요소 구성이 처음과 같다. Playwright WebKit에서 확인했다.

### 연구 결론

**후보 B를 쓴다.** [결과에 따른 적용 방향](#결과에-따른-적용-방향)의 둘째 행이다. 두 목표를 함께 만족한 것은 B뿐이다.

| | 주소창·상태 막대 | 툴바 뒤 | 장면의 지연 | Urivf에서 고칠 범위 |
| --- | --- | --- | --- | --- |
| A 고정 Canvas | 동작 | 단색 | 평소 2프레임, 툴바 전환 중 최대 46px (300px/s) | 스크롤 연결, 터치 정책 |
| **B 창 Canvas + 고정 Canvas** | 동작 | **움직이는 픽셀** | 없음. 세게 튕긴 직후 가장자리가 1~3프레임 빌 수 있으며 일반 HTML도 같음 | A의 범위에 더해 표면 나누기, 목록을 화면보다 크게 그리기 |
| C 문서 공간 분리 | 동작 | 단색 | 없음 | 터치 입력 경로, 상태 막대 탭 추정. 목록의 위치와 관성은 지금처럼 앱이 맡음 |

B의 표면 나누기가 Urivf에서 막히면, 툴바 뒤를 포기하고 C를 쓴다. A는 툴바가 움직일 때마다 장면이 처져 최종 방식으로 쓰지 않는다.

| 질문 | 결론 | 근거 | 미확인 조건 |
| --- | --- | --- | --- |
| Q1 스크롤을 맡을 쪽 | 브라우저. 주소창과 상태 막대 탭이 그대로 동작하고 장면도 브라우저가 옮긴다 | 0-7, 0-11의 녹화 | Android Chrome, iOS 26 |
| Q2 표면 배치와 높이 | 목록은 문서 안의 창 Canvas 두 장. 높이는 `100lvh + 여유 400px × 2`로 고정한다. 고정 컨트롤은 `100dvh`. 문서 높이는 `clientHeight + 범위` | 0-7의 높이 비교, 0-11 | 가로에서 툴바가 펼쳐진 상태, 손으로 튕길 때의 빈 가장자리 |
| Q3 툴바 뒤 픽셀 | 문서 흐름에 있으면 HTML, Canvas 2D, WebGL2 모두 보인다. `fixed`와 `sticky`는 모두 단색이다. 문서 시작의 상태 막대 뒤는 어느 경우나 단색이다 | 0-7, 0-8 | 다크 모드, 상단 주소창 설정, CanvasKit으로 직접 그린 Canvas |
| Q4 터치 정책 | 화면을 덮는 고정 Canvas가 `touch-action: pan-y`로 모든 터치를 받는다. 세로 슬라이더에는 `none`인 DOM 타깃을 겹친다. Urivf의 `touchstart` 리스너는 `window` 캡처에서 막을 수 있다 | 0-9 | VoiceOver, 두 손가락 세로 드래그 |
| Q5 위치를 맞추는 규칙 | 멈춰 있으면 `scrollTop`에 쓰고, 관성 중이면 `smooth`로 옮긴다. 목록을 바꿀 때는 높이를 먼저, 저장한 위치를 나중에 쓴다. BFCache에서는 두 프레임 뒤에 되돌린다 | [관성 중 이동](#관성-중-이동), PC 검사 | 회전 중 위치 |
| Q6 웹 설정의 모양 | 불리언 하나. 툴바 뒤의 픽셀은 문서가 스크롤해야 보이므로 가장자리만 켤 수 없고, 스크롤만 켠 상태는 A의 지연을 남긴다 | 0-7, 0-11 | 없음 |

## Urivf 적용 초안

0단계 결론(후보 B)에 맞춰 고쳤다. **실행 순서와 상태는 [work2](work2.md)를 따른다.** 설계에서 먼저 볼 것은 [표면 나누기](#표면-나누기)다. 나머지는 연구 전의 설계를 대부분 그대로 쓴다.

### 링크와 현재 코드에서 확인한 내용

- Flutter 이슈는 캔버스 안에서만 일어나는 스크롤 때문에 모바일 브라우저가 주소창 접기, iOS 상태 막대의 맨 위 이동, 일부 인앱 브라우저의 제스처를 처리하지 못하는 현상을 기록한다. 지정 댓글의 작성자는 PoC PR을 닫은 뒤, Flutter 3.50 이상에서 `web_address_bar` 패키지로 주소창 접기와 상태 막대 탭을 지원한다고 설명한다. 패키지는 고정된 앱 뷰 아래에 스크롤 가능한 문서를 만들고, `pan-y`에서 취소되는 터치 Pointer Events를 Touch Events 등으로 이어 준다. 이 방법은 브라우저 제스처를 검증하는 비교군으로 쓸 수 있다. [지정 댓글](https://github.com/flutter/flutter/issues/69529#issuecomment-6381082068) · [PoC PR](https://github.com/flutter/flutter/pull/184281) · [패키지 설명과 데모](https://pub.dev/packages/web_address_bar)
- Urivf는 `bindCanvasInput`에서 캔버스에 `touch-action: none`을 지정한다. 터치 시작 시 편집 포커스를 보호하는 별도 처리도 있고, 포인터 좌표는 뷰의 `getBoundingClientRect()`와 논리 크기로 변환한다. Cupertino 2는 `viewport-fit=cover`를 선언하지만 `html`, `body`, `#app`을 `height: 100%`와 `overflow: hidden`으로 묶어 문서 스크롤 범위가 없다. Vite 진입점의 `ownsDocument` 값과 실제 호스트 종류를 함께 확인하면 실험 활성화 지점을 잡을 수 있다. [입력 바인딩](Urivf/sdk/src/backends/browser/input.ts#L62) · [샘플 CSS](sample/urivf-cupertino-app-2/src/style.css#L1) · [샘플 HTML](sample/urivf-cupertino-app-2/web/index.html#L5) · [Vite 진입점](Urivf/sdk/tooling/vite/src/client.mjs#L130)
- 호스트의 `ApplicationSurface`는 캔버스 래퍼를 `overflow: clip`으로 자른다. `services.ts`는 래퍼 크기로 논리 해상도와 백킹 크기를 정하고, `environment.ts`는 CSS safe area와 `VisualViewport`로 뷰 환경을 계산한다. 위젯 쪽 `RenderViewportBase`는 자기 크기로 클립하고 `geometry.visible`인 sliver를 그린다. 스크롤 경계 밖의 픽셀을 보여 주려면 sliver의 페인트 범위와 캔버스 표면에 실제로 그려지는 범위를 함께 확보해야 한다. [DOM 표면](Urivf/sdk/src/frontend/dom/surface.tsx#L106) · [표면 크기](Urivf/sdk/src/backends/browser/services.ts#L273) · [뷰 환경](Urivf/sdk/src/backends/browser/environment.ts#L25) · [viewport 페인트](Urivf/src/framework/rendering/viewport.ts#L982)
- Cupertino 2의 `scrollPage`는 `SafeArea` 안에 `SingleBoxScrollView`를 넣는다. `CupertinoTabScaffold`는 반투명 탭 바 높이를 본문 `MediaQuery.padding.bottom`에 반영하고, 샘플 탭 바는 같은 장면에서 `BackdropFilter`를 적용한다. 여기서 `SafeArea`가 잡은 바깥 패딩을 스크롤 콘텐츠의 앞뒤 여백으로 옮기면, 버튼이 가려지지 않으면서 목록이 바 뒤까지 그려지는 구성을 먼저 검증할 수 있다. [샘플 페이지 레이아웃](sample/urivf-cupertino-app-2/src/layout.ts#L22) · [탭 스캐폴드](packages/cupertino/src/tab-scaffold.ts#L281) · [샘플 탭 바](sample/urivf-cupertino-app-2/src/scrollable-tab-bar.ts#L88)
- Safari가 페이지에 허용한 영역은 `viewport-fit=cover`와 safe-area 환경 변수를 사용해 채울 수 있다. 실제 시스템 툴바의 배경 합성은 Safari 측 동작이다. WebKit에는 `fixed`·`sticky` 요소와 배경 색상 확장이 상호작용한 사례가 있으며, Safari 26의 `backdrop-filter`와 색 샘플링 문제도 보고됐다. iOS 27을 대상으로 한 WebKit 변경 기록에는 스크롤 시작 위치의 상단 가림 영역에 시스템 배경을 쓰는 변경이 있어, 중간 스크롤에서 보이는 결과와 시작 위치의 결과를 각각 확인해야 한다. [WebKit의 화면 가장자리 설계](https://webkit.org/blog/7929/designing-websites-for-iphone-x/) · [WebKit #297779](https://bugs.webkit.org/show_bug.cgi?id=297779) · [WebKit #319479](https://bugs.webkit.org/show_bug.cgi?id=319479) · [iOS 27 상단 영역 합성 변경](https://github.com/WebKit/WebKit/commit/8b5cfad939f76e35a20fbc885759fb82914843d0)

#### 단계를 나누며 추가로 확인한 점

`e60593a` 소스를 읽어 확인했다. 실행해서 확인할 항목은 해당 단계에 적었다.

| 확인한 점 | 단계에 반영한 내용 |
| --- | --- |
| iOS의 `canvasTouchStart()`는 `keySurface`에 붙은 캡처 리스너다. `window`의 캡처 리스너가 먼저 실행되므로 거기서 전파를 멈추면 `preventDefault()`를 피할 수 있다. 캔버스의 인라인 `touch-action`은 샘플 CSS의 `!important`로 덮을 수 있다. [터치 리스너](Urivf/sdk/src/backends/browser/input.ts#L259) | 2단계는 SDK를 고치지 않고 샘플 코드만으로 시험한다. SDK 수정은 4단계에 모은다. |
| core는 `scroll-controller`, `scroll-position-with-single-context`, `scroll-activity`, `scroll-physics`를 공개 모듈로 내보낸다. [공개 모듈](Urivf/public-entries.json) | 연결에 쓸 위치·활동·physics 클래스를 샘플에 만든다. |
| 휠 입력은 `canScrollBy()`가 거짓이면 브라우저 기본 동작으로 돌아간다. 이 값은 `allowUserScrolling`을 따른다. [휠 판정](Urivf/src/framework/widgets/scroll-position.ts#L594) | `allowUserScrolling = false`인 목록에서는 휠도 문서를 스크롤할 것으로 보고 2-3에서 확인한다. |
| SDK는 `window`의 `scroll`마다 표면 크기와 환경을 다시 읽는다. safe area는 래퍼의 화면 위치로 계산하므로, 표면이 문서와 함께 움직이면 스크롤할 때마다 뷰 세대가 바뀌어 레이아웃을 다시 한다. [스크롤 리스너](Urivf/sdk/src/backends/browser/services.ts#L739) · [safe area 계산](Urivf/sdk/src/backends/browser/environment.ts#L45) | 위치가 변하지 않는 `fixed` 표면을 먼저 쓴다. 스크롤마다 읽는 비용은 4-3에서 줄인다. |
| iOS 웹에서 캔버스 비트맵은 래퍼의 가운데에 맞춰진다. 툴바 전환으로 높이가 바뀌면 새 프레임이 나올 때까지 장면이 높이 변화의 절반만큼 어긋날 수 있다. [비트맵 기준점](Urivf/sdk/src/backends/browser/services.ts#L297) | 고정 Canvas에만 남는 문제다. 3-3에서 위쪽 기준으로 바꿔 비교한다. |
| 샘플 CSS의 다크 배경은 `#151518`이고, 앱 본문이 쓰는 `systemGroupedBackground`의 다크 값은 `#000000`이다. Settings에서 고른 테마도 CSS에 반영되지 않는다. [샘플 CSS](sample/urivf-cupertino-app-2/src/style.css#L17) · [앱 색상](packages/cupertino/src/internal/colors/palette.generated.ts#L304) | Safari가 단색으로 합성하면 다크 모드에서 이음새가 보일 수 있다. 3-7에서 앱 배경색을 문서에 맞춘다. |
| `ListView`는 `padding`을 주지 않으면 `MediaQuery.padding`을 앞뒤 여백으로 쓴다. `SingleBoxScrollView`에는 직접 넣어야 한다. [목록 여백](Urivf/src/framework/widgets/scroll-view.ts#L457) | 3-1에서 두 위젯의 여백을 다르게 처리한다. |
| `targets.web`은 `pwa` 외의 키를 오류로 거부한다. 샘플에 설치된 SDK 0.22.2도 같다. [설정 검증](Urivf/sdk/src/runtime/config.ts#L352) | 설정 키는 SDK를 고치는 4단계에서 추가한다. 1~3단계에서는 쿼리로 켠다. |
| `package.json`의 설정은 Vite가 만드는 `frontend` 객체와 `client.mjs`의 `options`를 거쳐 `ApplicationSurface`에 전달된다. 네이티브 빌드도 같은 진입점을 쓰고, 다이얼로그 팝업도 `ownsDocument: true`로 열린다. [설정 전달](Urivf/sdk/tooling/vite/src/config.mjs#L293) · [진입점 옵션](Urivf/sdk/tooling/vite/src/client.mjs#L128) · [팝업 옵션](Urivf/sdk/src/frontend/dom/dialog-windows.ts#L126) | 새 값도 이 경로로 보내되 웹 빌드에만 넣는다. `ownsDocument`만으로는 주 뷰를 가려낼 수 없으므로 팝업에는 값을 넘기지 않는다. |
| Variable Blur 탭의 목록은 화면 일부만 차지하고, 샘플에는 다이얼로그 외에 두 번째 라우트가 없다. | 첫 대상은 화면 전체를 쓰는 전용 실험 탭으로 하고, 라우트 전환 확인용 화면도 여기에 둔다. |
| 플랫폼 뷰가 있는 프레임은 지금도 배경 Canvas 한 장과 투명한 전경 Canvas 여러 장으로 나눠 그린다. 전경은 최대 4장이고 모두 뷰 크기다. 그 사이의 블러는 CSS `backdrop-filter` 요소로 만든다. [전경 Canvas](Urivf/sdk/src/backends/browser/platform-views.ts#L270) · [장면 나누기](Urivf/src/hosting/platform-views.ts#L312) | 표면 나누기의 바탕으로 쓸 수 있는지 3-3에서 먼저 확인한다. |
| 목록의 viewport는 `cacheExtent` 250px만큼 더 레이아웃하지만, 자기 크기 밖은 그리지 않는다. [기본값](Urivf/src/framework/rendering/viewport.ts#L353) · [viewport 페인트](Urivf/src/framework/rendering/viewport.ts#L982) | 창 Canvas를 채우려면 화면 위아래 400px을 실제로 그려야 한다. 3-2에서 방법을 정한다. |
| `keyboardInset`은 아래에서 가려진 높이만 잰다. Safari가 viewport를 위로 민 상태에서는 0이 된다. [가림 계산](Urivf/sdk/src/backends/browser/environment.ts#L61) | 0-9에서 확인한 두 상태를 3-6에서 나눠 처리한다. |

### 설계안

#### 웹 설정에서 뷰 확장 선택

앱의 `package.json`에서 고른다. 이름과 값의 개수는 연구 질문 Q6의 결론에 따라 확정한다.

```json
{
  "urivf": {
    "targets": {
      "web": { "expandableView": true }
    }
  }
}
```

| 값 | 동작 |
| --- | --- |
| 생략 또는 `false` (기본값) | 지금과 같다. 문서는 움직이지 않고 목록은 캔버스 안에서만 스크롤한다. SDK는 문서 스타일, 터치 정책, 스크롤 리스너를 바꾸지 않는다. |
| `true` | 전면의 주 목록을 문서 스크롤에 연결해, 주소창이 접히면 뷰가 그만큼 넓어진다. 장면을 페이지 가장자리까지 그리고 문서 배경색을 페이지와 맞춘다. |

- **값은 하나만 둔다.** 문서 스크롤과 가장자리 렌더링을 따로 켜는 설정은 만들지 않는다. 1~3단계의 `scroll`, `edge` 쿼리는 원인을 나눠 보기 위한 실험용이며 4단계에서 지운다.
- **적용 범위.** 브라우저에서 여는 웹 빌드의 주 뷰에만 적용한다. 네이티브 빌드와 다이얼로그 팝업에는 값을 넘기지 않는다. 다른 페이지에 끼워 넣은 뷰처럼 `ownsDocument`가 아닌데 코드에서 켜면 시작할 때 오류로 알린다.
- **앱 코드.** 설정값은 `options.expandableView`로 앱에 전달된다. 앱은 이 값으로 본문 여백 배치(3-1)를 고른다. 주 목록에 붙이는 컨트롤러는 설정이 꺼져 있으면 일반 `ScrollController`처럼 동작하므로, 앱 코드를 고치지 않고 설정만 바꿀 수 있다.
- **코드에서 덮어쓰기.** 앱이 `ApplicationSurface`에 넘기는 `options`에서 값을 바꿀 수 있다. `options` 객체가 바뀌면 앱이 다시 열리므로 렌더링할 때마다 새로 만들지 않는다. [옵션 의존성](Urivf/sdk/src/frontend/dom/surface.tsx#L89)
- **연결할 수 없는 화면.** 설정이 켜져 있어도 연결할 주 목록이 없으면 문서 이동 범위를 0으로 둔다. 목록은 있지만 문서 범위를 맞추지 못하면(2-2) 그 화면의 목록은 캔버스 안에서 스크롤하고, 이유를 기록한다.

#### 표면 나누기

한 프레임을 둘로 나눠 표시한다.

| 표면 | 놓는 곳 | 그리는 것 | 터치 |
| --- | --- | --- | --- |
| 창 Canvas 두 장 | 문서 높이를 만드는 요소 안. 브라우저가 문서와 함께 옮긴다 | 전면의 주 목록과 그 배경. 화면 위아래로 400px 더 그린다 | 받지 않음 |
| 고정 Canvas | `position: fixed`, `100dvh` | 내비게이션 바, 탭 바, 떠 있는 버튼, 모달. 나머지는 투명하다 | 모두 받음. `touch-action: pan-y` |

한 장에 모두 그릴 수는 없다. 목록과 함께 움직이는 Canvas에 고정 컨트롤을 그리면, `scrollTop`이 100ms에 한 번 바뀌는 툴바 전환 중에 컨트롤이 흔들린다.

Urivf에서 새로 풀어야 할 문제는 세 가지다.

1. **목록의 그리기 명령만 떼어 내기.** 플랫폼 뷰의 장면 나누기를 쓰면 배경 범위를 창 Canvas로, 그 뒤를 전경 Canvas로 보낼 수 있다. 창 Canvas는 뷰보다 크고 좌표의 기준도 문서여서, 모든 Canvas가 뷰 크기라는 지금의 전제를 고쳐야 한다.
2. **화면 밖을 그리기.** 목록의 viewport를 창 크기로 키우거나, viewport는 두고 위아래 그리기 범위만 늘린다. 앞의 방법은 `maxScrollExtent`, 히트 테스트, `ensureVisible`의 기준이 바뀌고, 뒤의 방법은 sliver의 페인트 범위를 고쳐야 한다.
3. **바의 블러.** Cupertino 바의 `BackdropFilter`는 같은 Canvas에 그려진 것만 흐리게 한다. 목록이 다른 Canvas에 있으면 비치지 않으므로, 플랫폼 뷰처럼 CSS `backdrop-filter`로 바꾼다.

셋 중 하나라도 풀리지 않으면 [후보 C](#연구-결론)로 바꾼다. 2단계의 연결 코드는 위치와 관성의 주인이 달라 그대로 쓸 수 없으므로, **1단계 직후에 3-2와 3-3의 시제품부터 만들어** 가능 여부를 정한다.

#### 문서 스크롤을 주 목록에 연결

문서와 Urivf가 같은 스크롤 위치를 쓴다. 브라우저가 전면 세로 목록의 사용자 스크롤과 관성을 맡으면 주소창, 상태 막대 탭, 목록을 같은 위치에서 검증할 수 있다.

| 항목 | 프로토타입에서 확인할 설계 |
| --- | --- |
| 활성화와 수명 | 실험에서는 쿼리로, 제품에서는 [웹 설정](#웹-설정에서-뷰-확장-선택)으로 켠다. 문서 최상위의 단일 브라우저 뷰인지, 기존 문서 스크롤과 소유권 충돌이 없는지, 전면에 지원하는 스크롤 위치가 하나인지 확인한다. 붙이기 전 기존 스타일·스크롤 위치·리스너를 관리하고, 해제·초기화 실패·캔버스 교체·BFCache 복귀에서 중복 연결과 상태 누수를 검사한다. |
| 문서 높이 | 첫 구현은 정방향 세로 목록으로 한다. `maxScrollExtent - minScrollExtent`만큼 문서에 실제 이동 범위를 만들고, `document.scrollingElement`의 `scrollHeight - clientHeight`로 확인한다. 높이와 콘텐츠 범위가 바뀔 때 이전 위치를 가능한 한 유지한다. 움직일 수 없는 화면의 문서 이동 범위는 0으로 둔다. 목록은 `clientHeight` 기준으로 배치한다. 툴바가 접힌 상태에서 끝까지 민 `scrollTop`은 범위보다 40px 작다. |
| 위치의 소유권 | 사용자 세로 드래그는 브라우저가 처리한다. `scrollTop`을 Urivf의 `minScrollExtent + scrollTop`으로 매핑하고, 바운스 등으로 범위를 벗어난 값은 렌더링에 넘기기 전에 제한한다. rAF마다 최신 위치와 뷰 크기를 같이 반영한다. 브라우저 주도 스크롤의 시작·갱신·종료를 한 번의 활동으로 알리고, 종료는 `scrollend` 또는 유휴 타이머로 판단한다. 기존 `jumpTo()`를 매 프레임 호출하면 시작·종료 알림과 ballistic이 반복되므로 전용 내부 연결을 검토한다. [ScrollPosition 구현](Urivf/src/framework/widgets/scroll-position-with-single-context.ts#L161) |
| 앱에서 요청한 스크롤 | `jumpTo`, `animateTo`, `ensureVisible`, 키보드·접근성 액션과 라우트 복원에서 문서와 목록 위치를 맞춘다. 브라우저에서 되돌아온 갱신과 앱 명령에 각각 출처를 두어 왕복 이벤트를 한 번으로 수렴시킨다. 탭·라우트·모달 전환 시 전면 위치만 연결하고, 이전 연결의 관성과 늦은 이벤트는 해제한다. 관성 중에는 `scrollTop`에 써도 그 자리에 멈추지 않으므로 `smooth` 이동을 쓴다. 이때 앱이 정한 기간과 곡선은 지킬 수 없다. |
| 터치와 기존 입력 | 스크롤 구간에서 `pan-y`를 허용하고, 실제 터치 타깃부터 스크롤 조상까지 `touch-action`을 확인한다. 브라우저가 세로 제스처를 가져가면 Urivf의 해당 포인터를 한 번 취소한다. 탭·롱프레스, 가로 탭 바, 슬라이더, 확대, 편집기와 DOM 플랫폼 뷰가 필요한 입력을 계속 받는지 확인한다. 캔버스 전체에 한 가지 정책을 적용했을 때 충돌하면 가로·편집 영역에 제스처 시작 전에 결정할 수 있는 DOM 타깃을 실험한다. `touch-action`은 제스처 시작 시 결정된다. [MDN `touch-action`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/touch-action) |
| iOS 상태 막대 | Safari가 문서를 `scrollTop = 0`으로 이동시키면 같은 연결로 전면 목록을 맨 위에 맞춘다. Urivf의 기존 Cupertino 상태 막대 처리에는 웹 제외 조건이 있으므로, 플랫폼 제스처를 직접 받은 것처럼 가정하기보다 실제 문서 이동을 관찰한다. 가려진 탭이나 뒤 라우트의 목록은 자기 위치를 유지한다. [기존 상태 막대 대상](Urivf/src/framework/widgets/primary-scroll-controller.ts#L26) |

표면 나누기가 막히거나 기존 제스처를 보존하기 어렵다면, Flutter 패키지와 같은 **고정 앱 표면 + 문서 스크롤 공간**(0단계의 후보 C)을 쓴다. 이 구성에서는 Urivf가 목록의 위치와 관성을 맡는다. Touch Events를 보완 스트림으로 쓰는 경우에 한해 해당 터치 접촉을 한 경로에서 처리하고, 상태 막대 탭 추정의 오탐도 검증한다. 툴바 뒤는 단색이 되므로 배경색을 맞춘다.

#### 툴바 뒤까지 렌더링

```mermaid
flowchart TD
    A[손가락 세로 스크롤] --> B[브라우저 문서 스크롤]
    B --> C[Safari 주소창과 툴바]
    B --> D[Urivf 주 목록 오프셋]
    D --> E[페이지 가장자리까지 그린 장면]
    E --> F[Safari가 보이는 페이지 배경]
    E --> G[Cupertino 반투명 바의 BackdropFilter]
```

1. **배치.** 0단계에서 정했다. 문서 흐름에 놓인 Canvas만 툴바 뒤에 보이므로 목록을 창 Canvas에 그린다. [표면 나누기](#표면-나누기)
2. **앱 장면을 가장자리까지 그리기.** Cupertino 2의 전용 실험 화면에서 본문 viewport를 허용된 페이지 표면까지 늘린다. 위·아래 safe area와 앱 바 겹침만큼 본문 시작·끝에 스크롤 여백을 넣어 첫 항목과 마지막 항목, 키보드 포커스 대상을 안전한 위치까지 이동시킨다. 고정 버튼은 safe area 안에 배치한다. 스크롤 영역 밖의 배경이나 장식도 같은 앱 장면에 넣고, Cupertino 바의 클립은 `BackdropFilter`를 표시할 영역에 적용한다. JS/DOM 쪽 플랫폼 뷰가 포함되면 동일한 장면 좌표와 기존 플랫폼 뷰 합성 순서를 비교한다. [플랫폼 뷰 백드롭](Urivf/sdk/src/backends/browser/platform-views.ts#L338)
3. **화면 밖을 그리는 범위.** 창 Canvas는 화면 위아래 400px을 더 그려야 한다. 실제 페인트 범위, sliver 가시성, 컬링, DOM 래퍼, 래스터 경계를 함께 반영한다. 추가 영역은 시각 출력에 쓰고, 히트 테스트·포커스·접근성 스크롤 위치는 논리 영역 기준으로 유지한다. `Reverse`, `center`, `pinned` sliver, `ShrinkWrappingViewport`, Bento scroll frame의 결과가 달라지는 경우 지원 범위를 명시한다. 전체 목록 길이로 캔버스를 만들지 않는다. [스크롤 뷰 위젯](Urivf/src/framework/widgets/scroll-view.ts#L324) · [sliver 제약](Urivf/src/framework/rendering/sliver.ts#L395) · [Bento scroll frame 연결](Urivf/src/framework/rendering/viewport.ts#L1190)
4. **좌표와 표시 시점 맞추기.** 문서 `scrollTop`, 캔버스의 `getBoundingClientRect()`, `visualViewport`의 크기·오프셋·배율, DPR, safe area, 키보드 상태를 같은 프레임에서 읽는다. 문서 스크롤 위치와 래퍼 이동을 좌표 변환에 중복 반영하지 않는지 확인한다. `VisualViewport.height`는 키보드와 핀치 줌에도 변하므로 툴바 높이로 단정하지 않는다. 주소창 전환에서 실제 크기가 바뀔 때만 백킹 크기를 갱신하고, 캔버스·DOM 오버레이·선택 핸들·접근성 위치를 같은 세대의 표시 좌표에 맞춘다. [MDN `VisualViewport`](https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport) · [Urivf 표면 크기 갱신](Urivf/sdk/src/backends/browser/services.ts#L322)

### 구현 상세 검토

#### 1. 스크롤 길이와 렌더 표면을 서로 독립적으로 구성

전체 페이지를 소유한 Cupertino 2 실험 모드에서 `body`에 두 형제 요소를 둔다. 하나는 일반 문서 흐름에서 높이를 제공하고 3단계부터 창 Canvas를 담는 요소이고, 다른 하나는 기존 `ApplicationSurface` 전체를 감싼 `position: fixed` 호스트다. 고정 Canvas·편집기·DOM 플랫폼 뷰는 이 호스트를 좌표의 기준으로 삼는다. `html`의 루트 세로 스크롤을 열고 `body`를 정상 흐름에 둔다. 기존 샘플의 `#app` 래퍼 크기와 `overflow` 변경은 이 실험 모드에서만 적용한다. 브라우저는 여전히 문서의 실제 스크롤 위치로 주소창을 처리한다. [문서의 스크롤 요소](https://developer.mozilla.org/en-US/docs/Web/API/Document/scrollingElement) · [샘플 진입점](sample/urivf-cupertino-app-2/src/index.tsx#L29) · [SDK 문서 소유권](Urivf/sdk/src/frontend/dom/application.ts#L226)

```html
<div id="scroll-extent" aria-hidden="true"><!-- 3단계: 목록의 창 Canvas 두 장 --></div>
<div id="app"><!-- 기존 ApplicationSurface --></div>
```

실험 모드에서 `#app`을 `position: fixed; inset: 0; height: 100dvh`로 놓고, 목록 치수가 준비되면 아래 계산으로 `#scroll-extent`의 높이를 정한다. 문서 루트가 확인된 다음 쓰는 계산식이다.

```ts
const root = document.scrollingElement;
const range = maxScrollExtent - minScrollExtent;
const documentHeight = root.clientHeight + range;
const position = minScrollExtent + clamp(root.scrollTop, 0, range);
const requestedScrollTop = clamp(requestedPosition - minScrollExtent, 0, range);
```

`documentHeight`는 높이 요소에 적용하기 위한 값이다. `scrollHeight - clientHeight`를 읽어 `range`와 실제로 맞는지 확인한다. 긴 목록은 우선 `itemCount`와 `itemExtent`가 있는 고정 높이 항목으로 시작한다. 가변 높이 lazy 목록은 끝 위치 추정이 바뀔 수 있으므로 `ScrollMetricsNotification`과 실제 문서 범위를 함께 확인한 뒤 추가한다. CSS나 브라우저의 표현 한계로 범위가 다르면 해당 구성을 기록하고 1:1 매핑을 지원한 것으로 판정하지 않는다. Safari 바운스에서 음수나 상한 초과 값이 들어오면 Urivf에 적용할 값만 clamp한다. [고정 높이 목록 진입점](Urivf/src/framework/widgets/scroll-view.ts#L589) · [Urivf 스크롤 범위 갱신](Urivf/src/framework/widgets/scroll-position.ts#L387) · [MDN `scrollTop`](https://developer.mozilla.org/en-US/docs/Web/API/Element/scrollTop)

Playwright WebKit에서 iPhone 13 화면 크기로 문서 이동 범위 0px·1200px와 표면 높이 기본·96px 추가 조합을 확인했다. 표면이 96px 더 높은 `sticky` 구성은 긴 문서 끝에서 표면 상단이 −96px로 움직였고, 짧은 화면에도 96px의 문서 이동 범위가 생겼다. `fixed`와 별도 높이 요소를 쓴 구성은 두 범위 모두 의도한 값과 일치했고 표면 상단이 0px이었다.

#### 2. 기존 스크롤 활동과 연결

- **목록과 연결.** 샘플의 명시적 `ScrollController`에 붙은 정방향 세로 `ScrollPosition` 하나를 사용한다. `onAttach` 직후에는 치수가 아직 없을 수 있으므로 `hasPixels`, `hasContentDimensions`와 첫 `ScrollMetricsNotification`을 기다린다. 목록에만 `allowUserScrolling = false`인 `ScrollPhysics`를 적용해 프레임워크의 세로 드래그·휠 소비를 끈다. 포커스 자동 이동도 막는 `NeverScrollableScrollPhysics`의 `allowImplicitScrolling` 차이를 고려한다. [컨트롤러 연결](Urivf/src/framework/widgets/scroll-controller.ts#L84) · [스크롤 physics](Urivf/src/framework/widgets/scroll-physics.ts#L384) · [metrics 알림](Urivf/src/framework/widgets/scroll-position.ts#L684)
- **브라우저에서 Urivf로.** 문서 `scroll` 리스너는 한 번의 프레임 작업만 예약한다. `ViewRuntime.requestFrameAt(0, ...)`에서 최신 `scrollTop`과 장면 크기를 가져오면 비동기 레이아웃 중 `setPixels`를 호출하는 문제를 피할 수 있다. `ScrollController.createScrollPosition`으로 연결한 위치에 브라우저 주도 `ScrollActivity`를 붙여 `isScrolling = true`와 `shouldIgnorePointer = false`로 두고, 브라우저 위치가 바뀔 때 방향과 `setPixels`를 반영한다. `document`의 `scrollend` 또는 미지원 환경의 손가락 상태를 고려한 유휴 타이머에서 `goIdle()`로 끝낸다. 상태 막대 탭으로 브라우저가 문서 맨 위에 가면 이 경로가 그대로 작동한다. [프레임 예약](Urivf/src/hosting/runtime.ts#L625) · [픽셀 변경 시점](Urivf/src/framework/widgets/scroll-position.ts#L277) · [스크롤 활동 시작·종료](Urivf/src/framework/widgets/scroll-position.ts#L605) · [MDN `Document.scrollend`](https://developer.mozilla.org/en-US/docs/Web/API/Document/scrollend_event)
- **Urivf에서 브라우저로.** 첫 실험은 `jumpTo`와 스크롤 끝점 버튼으로 역방향 연결을 검증한다. 제품 경로에서 `animateTo`의 기간과 곡선을 유지하려면 기존 `DrivenScrollActivity`가 내는 프레임 값을 문서에 즉시 반영한다. 해당 명령의 예상 오프셋과 연결 세대를 기록해, 돌아온 `scroll` 이벤트가 앱 애니메이션을 다시 시작하거나 `goIdle()`로 끊지 않게 한다. 새 사용자 스크롤이 시작되면 브라우저로 소유권을 돌린다. `ensureVisible`은 `jumpTo`와 `animateTo`를 통해 이 연결을 사용한다. 라우트·탭 교체가 끝나면 새 위치의 치수와 저장된 위치를 적용하고 이전 세대는 폐기한다. [기존 이동 명령](Urivf/src/framework/widgets/scroll-position-with-single-context.ts#L146) · [포커스 대상 이동](Urivf/src/framework/widgets/scroll-position.ts#L575)
- **iOS 입력 분기.** `input.ts`에서 캔버스의 `touch-action`뿐 아니라 iOS 캡처 단계의 `canvasTouchStart()`도 수정 대상이다. 현재 여기서 `preventDefault()`를 호출하므로 CSS만 `pan-y`로 바꾸면 문서 스크롤을 막는 경로가 남는다. 전면 목록에서 시작한 터치에만 브라우저 기본 스크롤을 허용하고, 브라우저의 `pointercancel`은 기존 포인터 정리 경로에 전달한다. 가로 탭은 `pan-y` 아래에서 먼저 동작을 확인한다. 세로 슬라이더나 편집기처럼 동일한 방향을 앱이 직접 처리해야 하는 곳은 터치 전에 별도 DOM 타깃의 정책을 지정하는 방식으로 처리한다. [캔버스 터치 정책](Urivf/sdk/src/backends/browser/input.ts#L62) · [iOS `touchstart`](Urivf/sdk/src/backends/browser/input.ts#L257) · [리스너 등록](Urivf/sdk/src/backends/browser/input.ts#L507) · [MDN `touch-action`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/touch-action)

#### 3. Safari에 보낼 픽셀의 범위 확장

- **첫 구현은 기존 viewport 레이아웃으로 해결한다.** 샘플의 `page()`가 현재 `SafeArea` 안에 놓는 세로 목록을 표면 높이까지 확장한다. `ListView.padding`이나 `SliverPadding` 앞뒤에 실제 가림 높이를 한 번만 적용한다. 목록 안의 아이템은 스크롤 중 해당 띠 뒤로 지나가고, 첫·마지막 항목은 안전한 위치까지 이동한다. `Stack`의 본문이 먼저 그려지고 그 위에 앱의 기존 반투명 탭 바가 그려지게 한다. 앱 바의 페인트 순서와 Safari가 시스템 툴바에 배경을 합성하는 결과를 같은 장면으로 비교한다. [샘플 `SafeArea` 위치](sample/urivf-cupertino-app-2/src/layout.ts#L22) · [탭 바 페인트 순서](packages/cupertino/src/tab-scaffold.ts#L318) · [WebKit safe area 설계](https://webkit.org/blog/7929/designing-websites-for-iphone-x/)
- **표면 높이와 키보드.** 창 Canvas는 `100lvh`를 바탕으로 고정하고 고정 Canvas는 `100dvh`를 쓴다. `environment.ts`는 `visualViewport` 가림을 `keyboardInset`으로 전달하고, Cupertino 스캐폴드가 그 값으로 본문을 줄인다. 실제 키보드가 열렸을 때만 편집 회피 영역을 적용하도록 뷰 환경을 보강한다. 편집 포커스, 배율, `VisualViewport`를 조합해 판단하며 기기별 로그로 검증한다. [Urivf 가림 계산](Urivf/sdk/src/backends/browser/environment.ts#L61) · [Cupertino 본문 크기 계산](packages/cupertino/src/page-scaffold.ts#L87) · [MDN 뷰포트 길이 단위](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/length)
- **툴바에 보이는 배치.** 0단계에서 문서 흐름의 Canvas만 보이는 것을 확인했다. Urivf에서는 CanvasKit이 직접 그린 창 Canvas로 같은 결과가 나오는지 3-8에서 확인한다. [WebKit 툴바 배경 관련 사례](https://bugs.webkit.org/show_bug.cgi?id=319479) · [iOS 27 상단 영역 합성 변경](https://github.com/WebKit/WebKit/commit/8b5cfad939f76e35a20fbc885759fb82914843d0)

첫 구현의 판단 기준은 **같은 드래그에서 Safari 툴바와 실제 목록이 함께 움직이는지**, **같은 프레임의 콘텐츠가 앱 페이지 경계와 Safari 툴바 뒤에 이어지는지**다. 기기에서 주소창만 움직이는 시간이 있어도 실제 문서 `scrollTop` 변화량부터 기록한다. 2단계까지는 고정 Canvas 한 장이라 0단계의 후보 A처럼 툴바 전환 중에 장면이 처진다. 이 지연은 3단계에서 목록을 창 Canvas로 옮기면 없어져야 한다.

### 1단계 Cupertino 2 기준 장면

0단계와 나란히 비교할 Urivf 장면을 만들고, 고치기 전의 동작을 남긴다. 기본 화면의 탭 구성과 동작은 바꾸지 않는다.

- [ ] **1-1 기준 실행.** 샘플에는 SDK 0.22.2가 설치돼 있다. 아래 서버(기본 포트 8081)를 iPhone에서 열어 첫 화면, 스크롤, 입력창이 동작하는지 확인한다. HTTP 주소는 보안 컨텍스트가 아니어서 WebGPU 프로필을 쓸 수 없으므로 `?profile=ganesh-webgl2&renderMode=direct`로 고정한다.

  ```sh
  cd sample/urivf-cupertino-app-2 && npm run dev:web -- --host 0.0.0.0
  ```

- [ ] **1-2 실험 탭.** `src/document-scroll-page.ts`를 만들고, 주소에 `?scrollLab`이 있을 때만 탭을 추가한다. 아래 장면을 둔다. [탭 구성](sample/urivf-cupertino-app-2/src/app.ts#L48)
  - 고정 높이 항목 200개의 `ListView.builder`(`itemExtent` 지정). 항목마다 0단계와 같은 고대비 띠와 번호를 그려 화면 밖 항목의 컬링을 확인한다.
  - 같은 모양의 `SingleBoxScrollView`, 그리고 화면보다 짧은 목록
  - 두 번째 라우트를 여는 버튼, 다이얼로그 버튼, 가로 슬라이더, 입력창, 맨 위·중간·끝 이동 버튼
- [ ] **1-3 조합 전환.** `scroll=document`는 2단계의 연결을, `edge=1`은 3단계의 렌더링을 켠다. 둘 다 없음, 연결만, 가장자리만, 둘 다의 네 조합을 주소로 구분한다. 이 단계에서는 두 값을 읽어 표시만 한다. 두 쿼리는 실험용이고, 4단계에서 웹 설정 하나로 합친다.
- [ ] **1-4 계측.** 이미 있는 `urivfTestbedMetricsProbe`로 뷰 크기, 환경, 렌더러를 읽고, 목록의 `pixels`·`minScrollExtent`·`maxScrollExtent`와 0-5의 문서 값을 같은 프레임에 기록한다. [계측 진입점](sample/urivf-cupertino-app-2/src/index.tsx#L40)
- [ ] **1-5 기준 기록.** 변경 전 상태에서 드래그, 역방향 드래그, 상태 막대 탭, 탭 전환, 입력창 포커스를 iPhone에서 기록한다. 프레임 시간 p95와 표면 재생성 횟수도 함께 적는다. 4단계의 회귀 비교에 쓴다.

**1단계 완료 기준** — 네 조합의 주소가 열린다. 쿼리가 없으면 탭과 화면이 이전과 같다. 독립 실험 페이지와 Urivf 장면을 같은 번호로 비교한 녹화가 있고, `npm run typecheck`가 통과한다.

### 2단계 문서 스크롤 연결

[문서 스크롤을 주 목록에 연결](#문서-스크롤을-주-목록에-연결)과 [기존 스크롤 활동과 연결](#2-기존-스크롤-활동과-연결)의 설계를 샘플 코드로 구현한다. 새 코드는 `src/document-scroll.ts`에 모은다.

| 만들 것 | 바탕 | 역할 |
| --- | --- | --- |
| `DocumentScrollConnection` | 없음 | 높이 요소, 문서 스타일, 리스너, 연결 세대를 소유한다. 해제하면 원래대로 되돌린다 |
| `DocumentScrollController` | `ScrollController` | `createScrollPosition()`에서 아래 위치를 만든다 |
| `DocumentScrollPosition` | `ScrollPositionWithSingleContext` | 브라우저에서 온 위치를 반영하고, 앱이 바꾼 위치를 문서에 쓴다 |
| `BrowserScrollActivity` | `ScrollActivity` | 브라우저가 스크롤하는 동안의 활동. `isScrolling = true`, `shouldIgnorePointer = false` |
| `DocumentScrollPhysics` | `ScrollPhysics` | `allowUserScrolling = false`. `allowImplicitScrolling`은 기본값 `true`를 유지한다 |

- [ ] **2-1 문서 준비.** `#scroll-extent`를 만들고 `html`·`body`·`#app`의 스타일을 [구현 상세 검토](#1-스크롤-길이와-렌더-표면을-서로-독립적으로-구성)대로 바꾼다. 이전 인라인 값과 스크롤 위치를 저장해 해제할 때 되돌린다. 새로고침 때 브라우저가 먼저 위치를 복원하지 않도록 `history.scrollRestoration`을 `manual`로 둔다.
- [ ] **2-2 범위 맞추기.** `hasPixels`와 `hasContentDimensions`가 참이 된 뒤 첫 `ScrollMetricsNotification`에서 높이를 정한다. `scrollHeight - clientHeight`가 목록 범위와 1 CSS px 이내인지 확인하고, 다르면 연결하지 않고 이유를 기록한다. 이때 `allowUserScrolling`과 터치 정책도 원래대로 두어 목록이 캔버스 안에서 스크롤되게 한다.
- [ ] **2-3 브라우저에서 목록으로.** `scroll`마다 `requestFrameAt(0, ...)`을 한 번만 예약하고, 콜백에서 최신 `scrollTop`을 제한해 `setPixels`로 넘긴다. 첫 이벤트에서 `BrowserScrollActivity`를 시작하고 `scrollend`나 유휴 타이머에서 `goIdle()`로 끝낸다. 손가락이 닿아 있으면 타이머로 끝내지 않는다. 데스크톱 휠도 이 경로로 들어오는지 확인한다.
- [ ] **2-4 터치 넘기기.** 실험 탭에서만 캔버스에 `touch-action: pan-y !important`를 적용하고, `window`의 캡처 `touchstart`에서 전파를 멈춰 `canvasTouchStart()`를 피한다. 브라우저가 제스처를 가져가면 `pointercancel`로 Urivf 포인터가 한 번만 취소되는지 확인한다. 탭, 길게 누르기, 가로 탭 바, 가로 슬라이더, 핀치가 그대로 동작하는지 본다. 입력창과 DOM 플랫폼 뷰에서 시작한 터치는 기존 경로에 둔다.
- [ ] **2-5 앱에서 문서로.** `jumpTo`와 이동 버튼부터 잇고, `animateTo`, `ensureVisible`, 접근성 스크롤, 크기 변화 뒤의 ballistic 보정을 더한다. 앱이 바꾼 `pixels`를 같은 프레임에 `scrollTop`으로 쓴다. 되돌아온 이벤트는 현재 위치와 1 CSS px 미만 차이면 무시한다. `scrollTop`이 정수로 반올림되는 경우도 이 조건으로 흡수한다. Safari의 관성 중에는 쓴 값이 적용돼도 관성이 이어지므로 `scrollTo({ behavior: 'smooth' })`로 옮긴다. 관성 중인지는 마지막 `touchend` 뒤에 `scrollend`가 왔는지로 판단한다.
- [ ] **2-6 크기 변화.** 주소창 전환, 회전, 글자 크기 변경, 목록 길이 변경에서 높이를 다시 계산하고 위치를 유지한다. 주소창이 움직이는 동안 높이 요소를 고쳐 스크롤이 끊기면 `scrollend` 뒤로 미룬다.
- [ ] **2-7 전면 목록 바꾸기.** 탭과 라우트가 바뀌면 이전 연결의 세대를 폐기하고, 새 목록의 높이를 먼저 적용한 뒤 저장된 위치를 쓴다. 짧은 목록으로 바꿀 때 브라우저가 위치를 줄이며 보내는 이벤트는 폐기한 세대로 보고 버린다. 모달이 열리면 범위와 위치는 그대로 두고 `touch-action`만 `none`으로 바꾼다. 범위를 0으로 줄이면 뒤 목록의 위치를 잃는다.
- [ ] **2-8 상태 막대와 키보드.** 상태 막대 탭이 2-3의 경로만으로 전면 목록을 맨 위로 보내는지 확인한다. 입력창에 포커스할 때 Safari가 문서를 움직여 목록이 튀지 않는지, 키보드를 닫은 뒤 위치가 유지되는지 확인한다.
- [ ] **2-9 수명 검사.** `pagehide`에서 위치를 기억하고, BFCache에서 돌아온 `pageshow`의 두 프레임 뒤에 다시 쓴다. 탭 전환 10회, 뒤로 가기 후 BFCache 복귀, 초기화 실패, HMR 뒤에도 리스너와 높이 요소가 한 벌인지 확인한다. 연결을 끄면 문서 스타일과 `scrollRestoration`이 원래 값이어야 한다.
- [ ] **2-10 방식 판정.** 0단계에서 고른 방식이 Urivf에서도 성립하는지 본다. iPhone과 Android Chrome에서 1-5의 항목을 다시 기록하고, 아래에 해당하면 [고정 앱 표면 + 문서 스크롤 공간](#문서-스크롤을-주-목록에-연결)을 같은 장면에 만들어 비교한다.
  - 1단계 직후에 만든 [표면 나누기](#표면-나누기) 시제품이 성립하지 않는다.
  - `touch-action`과 DOM 타깃을 나눠도 기존 가로·편집 제스처를 지킬 수 없다.
  - 주소창이 전환되는 동안 목록이 멈추는 구간이 길다.

**2단계 완료 기준** — iPhone Safari와 Android Chrome에서 드래그 한 번에 목록과 브라우저 UI가 함께 반응한다. iPhone 상태 막대 탭으로 전면 목록만 맨 위에 간다. 정지 후 문서와 목록의 위치 차이가 1 CSS px 이내이고, 앱이 요청한 이동에서 시작·종료 알림이 한 번씩만 온다. 짧은 화면의 문서 이동 범위는 0이다. `scroll=document`가 없으면 1단계의 기준 기록과 같다.

### 3단계 가장자리 렌더링

[표면 나누기](#표면-나누기)를 구현한다. `edge=1`에서만 켠다. 3-2와 3-3의 시제품은 2단계보다 먼저 만들어 가능 여부를 확인한다. 이 단계는 샘플 코드만으로 할 수 없고, SDK와 core의 렌더링 코드를 고친다.

- [ ] **3-1 여백을 콘텐츠로 옮기기.** `page()`에 선택값을 추가해 위아래 `SafeArea`를 빼고 좌우만 남긴다. `ListView`는 `padding`을 비워 `MediaQuery.padding`을 쓰게 하고, `SingleBoxScrollView`에는 같은 값을 `padding`으로 넣는다. 첫·마지막 항목과 키보드 포커스 대상이 내비게이션 바와 탭 바에 가려지지 않는지, 여백이 두 번 들어가지 않는지 확인한다. 4단계에서는 이 선택값에 `options.expandableView`를 넘긴다. [샘플 페이지 레이아웃](sample/urivf-cupertino-app-2/src/layout.ts#L22)
- [ ] **3-2 화면 밖을 그리기.** 목록이 화면 위아래 400px까지 실제로 그리게 한다. 목록의 viewport를 창 크기로 키우는 방법과 그리기 범위만 늘리는 방법을 200개 항목 목록으로 비교한다. `maxScrollExtent`, 히트 테스트, `ensureVisible`, 접근성 위치가 그대로인 쪽을 고른다. [viewport 페인트](Urivf/src/framework/rendering/viewport.ts#L982)
- [ ] **3-3 Canvas 나누기.** 플랫폼 뷰의 장면 나누기를 이용해 목록의 명령은 창 Canvas로, 나머지는 고정 Canvas로 보낸다. 창 Canvas의 크기와 원점을 뷰와 따로 둔다. 플랫폼 뷰가 함께 있을 때 전경 4장 제한을 넘지 않는지 확인한다. 고정 Canvas의 `object-position`은 `center top`으로 바꿔 툴바 전환 중 흔들림을 비교한다. [전경 Canvas](Urivf/sdk/src/backends/browser/platform-views.ts#L270)
- [ ] **3-4 창 옮기기.** 실험의 [창 Canvas](experiments/max-scroll-extent-canvas-page/src/window-canvas.ts)와 같이 두 장을 번갈아 쓴다. 화면이 여유의 1/4을 쓰면 뒤의 창을 새 자리에 그리고 다음 프레임에 앞으로 올린다. 스크롤만으로는 목록을 다시 그리지 않는다. CanvasKit으로 직접 그릴 때의 프레임 시간과 메모리를 재고, 여유 400px과 두 장이 과하면 줄인다.
- [ ] **3-5 앱 안의 바.** 내비게이션 바와 탭 바의 `BackdropFilter`를 CSS `backdrop-filter`로 바꿔, 다른 Canvas에 있는 목록이 비치는지 확인한다. 색과 흐림 정도를 Canvas에 그린 결과와 비교한다. DOM 플랫폼 뷰가 있는 장면에서는 합성 순서를 함께 본다.
- [ ] **3-6 키보드 구분.** 키보드가 열렸을 때 위로 밀린 높이(`visualViewport.offsetTop`)와 아래로 가려진 높이를 나눠 `keyboardInset`과 상단 바에 적용한다. 편집 포커스가 없거나 확대한 상태에서는 0으로 본다. [가림 계산](Urivf/sdk/src/backends/browser/environment.ts#L61) · [실험 구현](experiments/max-scroll-extent-canvas-page/src/environment.ts)
- [ ] **3-7 단색 구간의 배경색.** `html`과 `body`의 배경을 전면 페이지의 배경색과 같게 맞춘다. 라이트·다크와 Settings에서 고른 테마를 모두 확인한다.
- [ ] **3-8 실기기 판정.** 세로·가로, 주소창 위·아래 설정, 툴바 펼침·접힘, 시작·중간·끝·바운스, 라이트·다크를 iPhone에서 기록한다. 단색이 나오면 DOM 배치, Urivf의 클립과 sliver 컬링, Safari 합성 중 어디에서 생기는지 0단계의 같은 조건과 비교해 좁힌다.

**3단계 완료 기준** — 툴바 뒤에서 같은 콘텐츠가 이어지는 Safari 버전, 바 배치, 스크롤 위치를 표로 적을 수 있다. 단색 구간에서는 라이트·다크 모두 이음새 없이 배경색이 이어진다. 첫·마지막 항목과 포커스 대상이 바에 가려지지 않는다. 툴바에 가린 영역이 새 클릭·포커스 대상을 만들지 않는다.

### 4단계 SDK 이관과 회귀 검사

2·3단계에서 통과한 경로만 옮기고, [웹 설정](#웹-설정에서-뷰-확장-선택)의 `expandableView`를 켠 앱에서만 쓴다. 샘플의 우회 코드와 `scroll`, `edge` 쿼리는 이 설정으로 대체하고 지운다.

| 작업 | 파일 | 바꿀 내용 |
| --- | --- | --- |
| 4-1 웹 설정과 공개 범위 | [config.ts](Urivf/sdk/src/runtime/config.ts#L352), [config.mjs](Urivf/sdk/tooling/vite/src/config.mjs#L293), [runner.mjs](Urivf/sdk/tooling/vite/src/runner.mjs#L336), [client.mjs](Urivf/sdk/tooling/vite/src/client.mjs#L128), [application.ts](Urivf/sdk/src/frontend/dom/application.ts#L226), [public-entries.json](Urivf/public-entries.json) | `targets.web.expandableView`를 불리언으로 검증하고 기본값을 `false`로 둔다. 웹 빌드의 `frontend` 객체와 생성 타입에 값을 싣고, `options`를 거쳐 뷰까지 넘긴다. `ownsDocument`이고 브라우저 호스트일 때만 켠다. 위치·활동·physics는 core에, DOM 연결은 SDK에 두고 이름과 지원 범위를 정한다 |
| 4-2 터치 정책 | [input.ts](Urivf/sdk/src/backends/browser/input.ts#L70) | 캔버스의 `touch-action`을 연결 상태에 따라 정하고, 전면 목록에서 시작한 터치는 `canvasTouchStart()`가 막지 않게 한다. 캔버스가 교체돼도 유지한다 |
| 4-3 표면과 스크롤 리스너 | [services.ts](Urivf/sdk/src/backends/browser/services.ts#L739) | 문서 스크롤을 한 프레임에 한 번만 처리하고 불필요한 크기 읽기를 줄인다. 비트맵 기준점은 3-3의 결과를 따른다. 목록의 창 Canvas를 관리한다 |
| 4-4 뷰 환경 | [environment.ts](Urivf/sdk/src/backends/browser/environment.ts#L61) | 툴바 가림과 키보드를 구분한다 |
| 4-5 수명주기 | [surface.tsx](Urivf/sdk/src/frontend/dom/surface.tsx#L23) | 시작, 실패, 해제, 캔버스 교체, BFCache에서 연결을 한 벌로 유지하고 문서 스타일을 되돌린다 |
| 4-6 목록 그리기와 장면 나누기 | [viewport.ts](Urivf/src/framework/rendering/viewport.ts#L982), [platform-views.ts](Urivf/src/hosting/platform-views.ts#L312), [전경 Canvas](Urivf/sdk/src/backends/browser/platform-views.ts#L270) | 3-2, 3-3, 3-5에서 만든 경로를 `expandableView`를 켠 주 뷰에만 적용한다 |

- [ ] **4-7 자동 검사.** `Urivf/sdk/tests/document-scroll.test.mjs`를 추가해 `npm run test:node`에 포함한다. 범위, 왕복 이벤트, 크기 변경, 전면 목록 교체, 해제 후 복구를 Playwright WebKit으로 확인한다. 설정의 생략·`true`·`false`·잘못된 값은 `defineConfig` 검사에, 값이 웹 빌드에만 실리는지는 `frontendSession` 검사에 더한다. [WebKit 검사 예](Urivf/sdk/tests/ios-floating-cursor.test.mjs) · [`defineConfig` 검사](Urivf/sdk/tooling/cli/tests/platform-layout.test.mjs) · [`frontendSession` 검사](Urivf/sdk/tooling/vite/tests/dev-headers.test.mjs)
- [ ] **4-8 샘플 전환.** `npm run prepare:sample -- --app sample/urivf-cupertino-app-2`로 SDK를 공급한 뒤 샘플의 `targets.web`에 `"expandableView": true`를 넣는다. 켠 상태로 2·3단계의 기기 확인을 다시 하고, `false`로 바꿔 1-5의 기준 기록과 비교한다.
- [ ] **4-9 회귀와 성능.** 아래 [검증 표](#검증과-완료-기준)를 채운다.
- [ ] **4-10 문서.** SDK, CLI, 샘플의 README(한국어·영어)에 `expandableView` 설정, 지원 범위, 단색으로 합성되는 조건을 적는다. 이 문서의 상태와 결과를 갱신한다.

**4단계 완료 기준** — `expandableView`를 생략하거나 `false`로 둔 앱의 문서 스타일, `touch-action`, 이벤트 처리가 지금과 같다. 샘플은 앱 코드를 고치지 않고 설정값만 바꿔 두 동작을 오갈 수 있다. `npm run test:node`와 `npm run lint`가 통과한다. 자동 검사, 모바일 브라우저 결과, 기능 해제와 실패 후 복구 결과를 함께 리뷰할 수 있다.

### 검증과 완료 기준

| 검증 | 단계 | 확인할 결과 |
| --- | --- | --- |
| iPhone Safari 실기기 | 0, 2, 3, 4 | iOS 26 계열과 사용 가능한 최신 iOS에서 세로·가로, 주소창 위치 설정, 툴바 펼침·접힘·역방향, 시작·중간·끝·바운스 상태를 기록한다. 상태 막대 탭은 전면 목록만 이동한다. 실제 Safari UI를 포함한 화면 녹화에서 고대비 패턴의 이동이 툴바 밖 장면과 연속적이어야 한다. 단색 틴트만 적용된 영상은 실제 픽셀 노출과 구분한다. |
| Android Chrome 실기기 | 0, 2, 4 | 터치 드래그와 관성, 상단 복귀, 뒤로 가기·탭 복원, 페이지 끝의 pull-to-refresh 동작을 기존 웹과 비교한다. 탭·가로 드래그·슬라이더·핀치·길게 누르기에서 동작이 한 번만 발생해야 한다. |
| 입력과 접근성 | 2, 4 | 입력창 키보드 열기·닫기, 한글 IME, 읽기 전용 선택, 네이티브 DOM 입력, iframe 경계, VoiceOver/TalkBack 탐색, 포커스의 `ensureVisible` 동작을 확인한다. 툴바에 가려진 배경은 추가 클릭·포커스 대상을 만들지 않는다. 상태 막대 탭, 문서 복원, 접근성 액션이 서로의 동작으로 잘못 인식되지 않는지 확인한다. |
| 웹 설정 | 4 | `expandableView`를 생략한 빌드, `false`인 빌드, `true`인 빌드를 비교한다. 앞의 둘은 1단계의 기준 기록과 같고, `true`인 빌드에서만 뷰 확장이 동작해야 한다. 네이티브 빌드와 다이얼로그 팝업에는 적용되지 않아야 한다. 불리언이 아닌 값은 빌드 전에 오류로 알린다. |
| 호스트별 회귀 | 4 | 데스크톱 Safari·Chrome의 기본 경로, 호스트 페이지가 스크롤하는 임베드, 설치형 웹앱, WKWebView/Tauri, 인앱 브라우저를 확인한다. 각 호스트가 가진 UI와 문서 스크롤 정책을 기준으로 결과를 기록한다. |
| 자동화 | 0, 4 | `npm run test:node`로 SDK·프레임워크 회귀를 확인한다. Playwright 장면에서 문서와 목록의 최대 스크롤 범위, 오프셋 피드백 루프, resize·탭 전환·dispose, 캔버스·DOM 타깃 위치, 앱 안 백드롭 픽셀을 확인한다. Playwright의 페이지 캡처와 실기기의 시스템 툴바 화면 녹화를 각각 증거로 남긴다. [기존 렌더러 브라우저 검사](Urivf/tests/render-backends.browser.mjs) · [기존 SDK 백드롭 검사](Urivf/sdk/tests/live-backdrop.test.mjs) |
| 성능과 수명 | 1, 4 | 긴 목록의 첫·중간·끝에서 안정 후 문서와 목록의 위치 오차를 1 CSS px 이내로 확인한다. 같은 기기·렌더러·장면에서 토글 전후 10초 드래그 및 관성의 프레임 시간 p95, 누락 프레임, 표면 재생성 횟수와 메모리를 비교한다. 드래그마다 크기 재할당이나 GPU 읽기 되돌림이 반복되지 않는지, 화면 재진입 후 문서 리스너가 한 벌인지 확인한다. Ganesh WebGL2부터 계측하고 기기가 지원하는 샘플의 다른 렌더 프로필에도 같은 장면을 적용한다. |
