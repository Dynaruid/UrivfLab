# work8. 오류에 견디는 앱과 가벼운 웹 시작

2026-12-22 KST · UrivfLab · **구현과 로컬 검증 완료(미커밋). GitHub에서 CI를 돌려 보는 일과 Cloudflare 배포 확인이 남았다** · 검토 기준 `c01e62a` · [결과](#결과) · [근거](#0-근거) · [1 결함](#1-먼저-고칠-결함) · [2 비용](#2-작은-변경으로-줄이는-비용) · [3 웹 시작](#3-웹-시작과-전송량) · [4 시험과 CI](#4-시험과-ci) · [하지 않을 것](#하지-않을-것) · [순서](#순서와-완료-기준)

**가장 급한 문제는 작은 오류 하나가 앱 전체를 닫는 것이다.** 당겨서 새로고침이 네트워크 오류로 실패하거나, 입력란에 130줄을 붙여 넣거나, 표에 글자 칸이 많으면 앱이 사라지거나 입력에 반응하지 않는다. 일부는 한 줄을 바꾸면 해결되는 것을 확인했다. 그다음으로 효과가 큰 것은 압축 없이 보내는 첫 전송량이다.

work5~7에서 렌더러의 GPU 비용을 다뤘으므로, 이 문서는 프레임워크, 웹 시작, 시험을 본다. DorotiLab의 `work3.md`와 같은 방식으로 검토했다. 변환 도구는 동결됐으므로 `*.generated.ts`도 제품 파일로 보고 직접 고친다.

## 결과

아래 1~4절은 구현 전에 쓴 검토다. 끝난 항목은 체크하고 정한 값을 덧붙였다. 줄 번호가 붙은 링크는 고치기 전 코드의 위치다.

| 순서 | 결과 | 확인한 방법 |
| --- | --- | --- |
| 1 | 복구한 오류는 `reportError`로만 알리고 앱은 계속 동작한다. 바인딩 빌드도 `wasm-bindgen`을 도구 캐시에서 찾는다. | [recovered-errors](packages/material/test/recovered-errors.test.mjs), [app-errors](Urivf/tests/app-errors.browser.mjs) |
| 2 | `npm test`가 Node 시험 349개, Taffy의 Rust 시험, 바인딩 검사를 약 1분에 돌린다. [CI](.github/workflows/ci.yml)는 작성했지만 GitHub에서 돌려 보지 않았다. | 로컬 실행 |
| 3 | 1-2 표의 모든 경우를 세 렌더 프로필의 브라우저에서 열어도 앱이 닫히지 않는다. 16열 표와 130줄 입력은 정상으로 그려진다. | app-errors: 프로필마다 19가지, 57개 모두 통과 |
| 4 | 객체 값 Radio를 고를 수 있다. 내용이 다 들어간 2차원 뷰포트에는 clip 레이어가 없다. | [radio-values](packages/material/test/radio-values.test.mjs), [two-dimensional-clip](packages/material/test/two-dimensional-clip.test.mjs) |
| 5 | 20 Mbps·지연 50 ms의 첫 방문이 9.6초에서 3.4~3.8초로, 받는 양이 49 MB에서 8.5 MB로 줄었다. | [3절의 표](#3-웹-시작과-전송량) |
| 6 | 인코더 출력은 바이트까지 같다. 브라우저의 프레임 시간은 [2절](#2-작은-변경으로-줄이는-비용)에 적었다. | [frame-recording](Urivf/tests/frame-recording.test.mjs) |

**남은 일**

- GitHub에 올려 CI가 실제로 도는지 본다.
- Cloudflare를 거친 뒤에도 `Content-Encoding: gzip`이 남는지 실제 배포에서 본다. 로컬 Docker의 nginx에서는 압축, `Vary`, `immutable`, 404 응답, 하위 경로가 모두 맞았다.

**알아 둘 점**

- 대화상자나 페이지가 닫히는 애니메이션(대화상자는 약 180 ms) 동안에는 포커스가 아무 데도 없고 끝나면 돌아온다. Flutter는 닫히기 시작할 때 돌려준다. 이 저장소는 닫히는 동안 터치와 포커스를 함께 막도록 [설계했으므로](Urivf/src/framework/widgets/navigation.ts) 그대로 두었다. 그 사이에 누른 키는 버려진다.
- 웹에서 `label: new Text(...)`를 준 `DropdownMenu`는 접근성 이름이 비어 있고, 툴팁만 있는 아이콘 버튼은 툴팁이 이름이 아니라 설명(`aria-description`)으로 나간다. 이 문서의 범위 밖이라 고치지 않았다.

## 0. 근거

저장소를 임시로 복제해 SDK와 샘플 두 개를 새로 빌드하고 확인했다. 복제본은 지웠고 제품 코드는 바꾸지 않았다. 환경은 Windows 11, Radeon 780M, Node 24.15, Playwright 1.64의 Chromium이다.

| 확인한 것 | 방법 | 결과 |
| --- | --- | --- |
| 기존 시험 | Node 시험 229개 | 225개 통과, 1개 건너뜀. 3개는 `bun:test`를 쓰는 변환 도구 시험이라 Node에서 실행되지 않는다. |
| 앱이 멈추는 조건 | 샘플 하나를 고친 재현용 앱을 1920×1080 Chromium에서 조작 | [1-1](#1-1-복구할-수-있는-오류가-앱을-닫는다), [1-2](#1-2-고정-한도를-넘으면-앱이-닫힌다)의 표 |
| 배치·그리기 예외 | `@urivf/widget-test`로 Node에서 재현 | 예외 뒤로 입력을 처리하지 않는다. |
| 프레임 비용 | Node에서 Material 목록을 스크롤하며 CPU와 할당을 표본 조사 | 프레임당 약 4~5 ms, 할당 1,575 KB |
| 웹 시작 | Testbed 3 릴리스 출력, `nginx.conf`와 같은 헤더 | 첫 방문에 페이지가 18.7 MB, 서비스 워커가 30.3 MB를 받는다. |

- 프레임 비용은 Node에서 쟀다. GPU와 React DOM 작업이 빠져 있고 실행마다 20% 넘게 흔들리므로 크기만 본다.
- Rust 시험(`cargo test`), Tauri 앱, Firefox와 Safari, 모바일 기기에서는 확인하지 않았다.

## 1. 먼저 고칠 결함

### 1-1. 복구할 수 있는 오류가 앱을 닫는다

[runtime.ts:263](Urivf/src/hosting/runtime.ts#L263)은 위젯에 넘기는 `reportError`에 치명 오류용 `onError`를 그대로 넣는다. `onError`는 [앱을 dispose한다](Urivf/sdk/src/runtime/bootstrap.ts#L425-L427). 그래서 [BuildOwner.reportError](Urivf/src/framework/widgets/framework.ts#L1329-L1332)가 `ErrorWidget`으로 이미 대체한 build 예외를 알리기만 해도 앱이 닫힌다. `FlutterError.onError`를 바꿔도 막을 수 없다. 이 콜백을 쓰는 곳은 새로고침, 스크롤, 선택, 시트 등 20곳이 넘는다.

| 상황 | 지금 |
| --- | --- |
| `RefreshIndicator`의 `onRefresh`가 실패 | 두 렌더러 모두 앱이 사라지고 오류 문구만 남는다. |
| 위젯의 `build`에서 예외 | 화면은 남지만 이후 입력에 반응하지 않는다. |
| `LayoutBuilder`의 `builder`에서 예외 (Node에서 확인) | 이후 입력을 처리하지 않는다. |

- [x] `reportError`와 `onError`를 나눈다. `reportError`는 기록만 하고 앱을 닫지 않는다. 앱이 받을 수 있도록 `onError`와 별도의 선택 옵션으로 공개한다. 쓰는 방법은 [SDK README의 오류 처리](Urivf/sdk/README.ko.md)에 있다.
- 빌드 결과물에서 이 연결만 끊어 보니 위 세 경우 모두 앱이 계속 동작했다.

### 1-2. 고정 한도를 넘으면 앱이 닫힌다

프레임과 문단에는 고정 한도가 있고, 넘으면 예외가 난다. 이 예외가 프레임 밖으로 나가면 [failFrameCallback](Urivf/src/hosting/runtime.ts#L1254)이 뷰를 실패 상태로 만들고 앱이 닫힌다. Flutter에는 이런 한도가 없다.

| 한도 | 정의 | 브라우저에서 확인한 경계 |
| --- | --- | --- |
| 문단 하나에 128줄 | [text.ts:34](Urivf/src/ui/text.ts#L34) | 여러 줄 `TextField`에 130줄을 붙여 넣으면 앱이 닫힌다. |
| 문단 하나에 4,096자 | [inline-span.ts:231](Urivf/src/framework/painting/inline-span.ts#L231) | `Text` 4,000자는 되고 5,000자는 앱이 반응하지 않는다. |
| 살아 있는 문단 1,024개 | [text.ts:29](Urivf/src/ui/text.ts#L29) | 높이 20 px인 행의 표가 15열까지 되고 16열에서 닫힌다. 화면 밖에 미리 만든 행도 센다. |
| repaint boundary 하나에 명령 4,096개 | [frame.ts:150](Urivf/src/ui/frame.ts#L150), [context.ts:369](Urivf/src/framework/painting/context.ts#L369) | `Text` 400개는 되고 500개는 닫힌다. `drawRect`는 4,000번까지 되고 4,090번에서 닫힌다. |
| 경로 하나에 연산 4,096개 | [path.ts:59](Urivf/src/ui/path.ts#L59) | Node에서만 확인했다. |

`TextField`에 4,096자 넘게 붙여 넣으면 앱은 살아 있지만 [입력이 거부되고](Urivf/src/ui/editing.ts#L102) 잡히지 않은 예외가 콘솔에 남는다.

- [x] **명령 한도는 나눠서 넘긴다.** 합성 단계는 이미 [한도마다 묶음을 나눈다](Urivf/src/framework/painting/context.ts#L525). 레이어 기록도 한도에 닿으면 새 picture로 나눈다. `save`와 `saveLayer` 안에서는 나눌 수 없으므로 그 경우의 처리를 정한다. Rust 해석기의 [4,096 레코드](Urivf/engine/vello-web/rust/wire.rs#L18)는 프레임 하나의 한도로 그대로 둔다.
  - `save`와 `saveLayer` 안에서도 나눈다. 그때까지의 변환과 clip을 다음 picture 앞에 되풀이하고, 그래도 길면 picture를 묶은 picture로 다시 나눈다([command-splitting.ts](Urivf/src/ui/command-splitting.ts)).
  - 네이티브 플랫폼 뷰가 있는 장면은 나누지 않는다. 한도를 넘으면 1-3의 방식으로 처리한다.
- [x] **줄 수와 글자 수 한도를 올린다.** 문단 비용은 이미 전체 글자 수와 바이트 합계로도 제한된다. 128줄과 4,096자를 올렸을 때의 조판 시간과 메모리를 재고 값을 정한다. **문단 하나에 65,536자, 16,384줄로 정했다.** 아래는 Node에서 폭 400 px, 14 px 글자로 잰 첫 조판 시간이다.

  | 문단 | Skia | Vello(Parley) |
  | --- | ---: | ---: |
  | 라틴 문자 65,536자 | 23 ms | 49 ms |
  | 한글 65,536자 | 43 ms | 40 ms |
  | 빈 줄 16,384개 | 91 ms | 35 ms |
  | 띄어쓰기 없는 한 단어 65,536자 | 319 ms | 40 ms |

  폭만 바꿔 다시 배치하면 8~16 ms다. 131,072자는 약 두 배가 걸린다. Vello의 배치 하나는 최대 약 4.5 MB를 쓴다. `TextField`에 이보다 긴 글을 붙여 넣으면 들어갈 만큼만 넣고 커서를 그 뒤에 둔다.
- [x] **문단 개수는 예외 대신 화면 밖부터 비운다.** 화면에 보이는 문단만으로 한도를 넘으면 한도를 넘겨 배치한다. 끝없이 늘어나는 경우를 막기 위해 한도의 8배에서는 예외를 낸다.
- [x] 그래도 넘는 경우는 1-3의 방식으로 해당 위젯만 실패하게 한다. 경로 하나의 연산 4,096개는 올리지 않았으므로 여기에 해당한다.

### 1-3. 배치·그리기 예외가 뷰를 끝낸다

Flutter는 render object마다 배치와 그리기 예외를 잡아 알리고 나머지를 계속 그린다. URIVF는 [배치](Urivf/src/framework/rendering/object.ts#L1967)와 [paintChild](Urivf/src/framework/painting/context.ts#L237)에서 예외를 다시 던진다. 흔한 실수인 `Column` 안의 `ListView`, 높이가 정해지지 않은 `Column` 안의 `Expanded`도 앱을 멈춘다. 1-1을 고쳐도 이 둘은 남는 것을 확인했다.

- [x] 배치 예외는 그 render object를 오류 상자로 바꾸고 `reportError`로 알린다. Taffy 배치 안에서 난 예외도 세션이 다음 배치에 쓸 수 있는 상태로 돌아오게 한다.
- [x] 그리기 예외는 그 자식의 기록을 버리고 오류 상자를 그린다. `save` 짝이 맞는 지점까지 되돌린다.
- GPU 장치 손실, Wasm trap, 자원 소유권 오류처럼 상태를 믿을 수 없는 오류는 지금처럼 뷰를 끝낸다.

### 1-4. Radio가 객체 값을 받지 못한다

[dartValueEquals](Urivf/src/foundation/dart-value.ts#L73)는 등록되지 않은 객체에 예외를 던진다. [RadioGroup](Urivf/src/framework/widgets/radio-group.ts#L77)과 [RadioListTile](packages/material/src/internal/list/radio-list-tile-state.ts#L72)이 앱의 값을 이 함수로 비교한다. 문자열과 숫자는 되지만 일반 객체, 배열, 클래스 인스턴스, symbol, bigint는 모두 실패했다. `DropdownButton`은 객체 값으로도 동작한다.

- [x] 앱이 넘긴 값은 등록된 형식이면 그 규칙으로, 아니면 `Object.is`로 비교한다. Dart의 기본 `==`도 같은 객체인지를 본다. 내부 값의 표현을 검사하는 지금의 `dartValueEquals`는 그대로 둔다.

### 1-5. 2차원 뷰포트가 항상 clip을 만든다

[_hasVisualOverflow](Urivf/src/framework/widgets/two-dimensional-viewport.generated.ts#L2047-L2048)는 `Offset`인 `layoutOffset`을 `Size`인 `_paintExtent`와 비교하므로 늘 "다르다"가 된다. 배치할 때 `false`로 되돌리는 코드도 없다. 2×2 칸이 화면에 다 들어가도 clip 레이어가 만들어졌다. Doroti에서 고친 것과 같은 결함이다.

- [x] [배치를 시작할 때](Urivf/src/framework/widgets/two-dimensional-viewport.generated.ts#L1685) `false`로 두고, 보이는 자식의 `_paintExtent`가 자식 크기와 다를 때만 켠다.
- 내용이 다 들어가면 자식이 자기 크기 밖에 그린 그림자가 뷰포트 경계에서 잘리지 않게 된다. Flutter와 달라지는 점이므로 코드 주석에 남긴다.

### 1-6. 정리한 뒤 바인딩 빌드가 실패한다

[build-bindings.mjs:49](Urivf/eng/build-bindings.mjs#L49)는 PATH의 `wasm-bindgen`만 본다. 다른 빌드 단계는 [wasm-bindgen.mjs](Urivf/eng/wasm-bindgen.mjs)로 도구 캐시를 찾고 없으면 고정 버전을 설치한다. PATH에 0.2.128이 있는 이 컴퓨터에서는 `npm run cleanup` 뒤의 `build:sdk`가 `wasm-bindgen-cli 0.2.130`을 요구하며 멈췄다.

- [x] `build-bindings.mjs`도 `wasm-bindgen.mjs`를 쓴다.

## 2. 작은 변경으로 줄이는 비용

1. **`encodeFrame`이 레코드마다 배열을 만든다.** Vello와 Ganesh worker가 프레임마다 부른다. [record](Urivf/src/ui/frame-wire.ts#L81)는 레코드마다 `Array.from`과 배열 펼침으로 배열을 만들고, 나중에 그 배열을 바이트로 옮긴다. 숫자 버퍼 하나에 바로 쓰는 방식으로 바꿔 쟀다.

   | | 지금 | 버퍼에 바로 쓰기 |
   | --- | --- | --- |
   | `encodeFrame` | 0.39~0.56 ms | 0.13 ms |
   | 프레임당 할당 | 1,575 KB | 1,084 KB (−31%) |

   600프레임의 출력 바이트는 같았다. 브라우저에서는 그림을 자원으로 나눠 명령 수가 적으므로 절대값은 이보다 작을 수 있다. 자원을 준비하다가 `encodeFrame`을 다시 부르는 경로가 있으면 버퍼를 호출마다 나눈다.
2. **`Offset`과 `Size`를 만들 때 `defineProperty`를 두 번 부른다.** [offset-base.ts:13](Urivf/src/ui/offset-base.ts#L13). `Object.freeze(this)`로 바꾸면 하나 만드는 데 497 ns에서 38 ns로 줄고 불변 검사도 통과한다. CPU 표본에서 `protect`가 5.5%였지만 프레임 시간의 차이는 측정 편차보다 작았다. 같은 헬퍼를 쓰는 곳이 260곳이므로 `Offset`과 `Size`부터 바꾼다. 필드를 더하는 하위 클래스가 없는지 먼저 확인한다.
3. **`PictureRecorder`의 `restore`가 기록 전체를 다시 센다.** [restore](Urivf/src/ui/canvas.ts#L93)는 매번 [getSaveCount](Urivf/src/ui/canvas.ts#L204)로 모든 명령을 훑는다. `save`·`drawRect`·`restore` 1,000번에 3.0 ms가 들었고, `drawRect`만 1,000번이면 0.17 ms다. 깊이를 숫자 하나로 세면 된다. 일반 위젯의 그리기는 이 경로를 쓰지 않는다.

- [x] 세 항목을 모두 고쳤다. **Node에서 잰 각 연산은 빨라졌지만 브라우저의 프레임 시간은 달라지지 않았다.**

| Node에서 잰 값 | 고치기 전 | 고친 뒤 |
| --- | ---: | ---: |
| `encodeFrame`, 레코드 2,560개 | 1.35~1.65 ms | 0.29~0.31 ms |
| `Offset` 하나 만들기 | 497 ns | 53 ns |
| `save`·`drawRect`·`restore` 1,000번 | 3.0 ms | 0.48 ms |

위젯 시험의 9,195프레임을 세 형식으로 인코딩해 비교하니 62.6 MB가 바이트까지 같았다. `OffsetBase`에 필드를 더하는 하위 클래스는 저장소에 없다. `encodeFrame`이 도중에 다시 불리면 안쪽 호출은 자기 버퍼를 쓴다.

브라우저에서는 이 세 항목만 되돌린 빌드와 새 빌드를 옛·새·새·옛 순서로 번갈아 쟀다. 값은 `frames` 시험의 그린 프레임 한 장당 메인 스레드 시간이고, 괄호 안은 그중 JS다. 두 값은 각각 한 번씩 잰 것이다.

| 장면 | 프로필 | 고치기 전 | 고친 뒤 |
| --- | --- | --- | --- |
| Cupertino 2 홈 | Ganesh WebGL2 | 2.68, 2.97 ms (1.23, 1.38) | 2.74, 2.68 ms (1.30, 1.25) |
| | Vello WebGPU | 5.21, 5.35 ms (1.97, 2.08) | 5.16, 5.11 ms (1.92, 1.89) |
| | Vello WebGL2 | 4.96, 4.92 ms (1.56, 1.57) | 5.04, 5.00 ms (1.57, 1.58) |
| Testbed 3 홈 | Ganesh WebGL2 | 6.29, 6.96 ms (3.61, 3.49) | 6.40, 6.09 ms (3.61, 3.30) |
| | Vello WebGPU | 9.18, 9.38 ms (3.74, 3.72) | 10.17, 9.20 ms (4.24, 3.56) |
| | Vello WebGL2 | 9.31, 9.41 ms (3.72, 3.72) | 10.10, 9.41 ms (4.11, 3.69) |

차이는 같은 빌드를 두 번 잰 차이보다 작다. 검토에서 예상한 대로 브라우저에서는 그림을 자원으로 나눠 프레임의 명령 수가 적기 때문으로 보인다. 명령이 많은 프레임과 메모리 할당에는 도움이 되고 잃는 것이 없으므로 변경은 남긴다.

## 3. 웹 시작과 전송량

Testbed 3의 `ganesh-webgl2`를 새 브라우저에서 열었다. 내용이 보인 시각은 접근성 노드가 처음 나온 때다.

| | 내용이 보임 | 페이지가 받은 양 | 서비스 워커가 받은 양 |
| --- | --- | --- | --- |
| 첫 방문, 로컬 | 1.4초 | 18.7 MB | 30.3 MB |
| 첫 방문, 20 Mbps·지연 50 ms | 8.8초 | 18.7 MB | 30.3 MB |
| 다시 방문, 20 Mbps·지연 50 ms | 0.9초 | 0 | 0 |

고친 뒤에는 이렇게 됐다. 앞뒤 모두 같은 20 Mbps·50 ms 프록시와 새 프로필에서 다시 쟀다.

| | 고치기 전 | 고친 뒤 |
| --- | --- | --- |
| 첫 방문, 내용이 보임 | 9.6초 | 3.4~3.8초 |
| 첫 방문, 페이지가 받은 양 | 18.7 MB | 5.8 MB |
| 첫 방문, 서비스 워커가 받은 양 | 30.4 MB | 2.7 MB |
| 첫 방문, 로컬 | 1.4~1.5초 | 1.2~1.3초 |
| 다시 방문 | 0.8~1.0초, 0 B | 0.8초, 0 B |
| 오프라인에서 다시 방문 | 열림 | 열림 |

- [x] **3-1. 미리 압축해 보낸다.** [nginx.conf](helpers/deploy-helper/cloudflared/nginx.conf#L16)와 [web-runner](Urivf/sdk/tooling/cli/src/web-runner.mjs#L441)는 압축하지 않는다. 첫 전송 18.7 MB는 gzip으로 5.8 MB, brotli로 5.0 MB가 된다. 20 Mbps에서 시작 시간 대부분은 이 전송이므로 효과가 가장 크다. 빌드가 `.gz`를 만들고 nginx가 `gzip_static`으로 보낸다. brotli는 nginx에 모듈을 더해야 하므로 그다음에 정한다. 서비스 워커는 압축을 푼 바이트로 SHA-256을 비교하므로 검증은 그대로 통과한다. `no-transform`이 있어 Cloudflare가 대신 압축할 것으로 기대하지 않는다. 이 부분은 실제 배포에서 확인한다. **아직 확인하지 않았다.**
- [x] **3-2. 서비스 워커가 이미 받은 파일을 다시 받지 않는다.** [설치 단계](Urivf/sdk/tooling/vite/src/service-worker.mjs#L54-L64)는 `cache: 'reload'`로 전체 파일을 새로 받는다. 첫 방문 합계 49 MB 중 18.7 MB는 같은 파일을 두 번 받은 것이다. 해시를 확인하므로 HTTP 캐시를 쓰고 해시가 다를 때만 다시 받는다. 고르지 않은 렌더러의 런타임(Vello Wasm 7.9 MB 등)은 처음 쓸 때 저장한다. 오프라인에서 프로필을 바꿀 수 없게 되므로 [문서](Urivf/sdk/tooling/cli/README.ko.md#웹-배포)에 적었다. 한 번 연 프로필은 오프라인에서도 열린다.
- [x] **3-3. 내용이 바뀌지 않는 파일은 다시 묻지 않는다.** nginx는 이름에 해시가 있는 `chunks/`에도 `no-cache`를 보낸다. `web-runner`처럼 `immutable`로 바꾼다. `runtime/`과 폰트는 이름이 고정이므로 `no-cache`를 유지한다. PWA가 아닌 샘플에서 효과가 있다.
- [x] **3-4. 첫 요청을 앞당긴다. → 넣지 않기로 했다.** 지금은 진입 JS, 앱 JS와 CanvasKit, 폰트를 차례로 요청한다. 느린 회선에서 폰트 요청은 7.1초에 시작했다. 앱 청크와 선택된 렌더러의 Wasm을 `modulepreload`와 `preload`로 알린다. 회선이 이미 차 있어 지금은 줄어드는 시간이 1초 안쪽이다. 3-1을 끝낸 뒤 다시 재고 정한다.
  - 3-1 뒤에 번갈아 세 번씩 재니 3.5~3.7초가 3.1~3.5초가 되어 약 0.3초 줄었다. 대신 URL로 다른 프로필을 고른 방문자는 쓰지 않을 Wasm 3 MB를 받는다. 이득이 작아 넣지 않았다.

앱 JS에는 쓰지 않는 표도 들어간다. 재현용 앱은 아이콘을 쓰지 않는데도 Material 아이콘 8,800개(gzip 62 KB), Material 번역(107 KB), Cupertino 날짜 선택 번역(45 KB)을 실었다. 애니메이션 아이콘(168 KB)은 쓰는 앱에만 실린다. 압축하면 합쳐서 약 214 KB이고 20 Mbps에서 0.09초이므로 그대로 두었다.

## 4. 시험과 CI

- **CI가 없다.** `.github`에는 지침 파일만 있고, 전체 시험을 한 번에 돌리는 npm 명령도 없다. 도구가 준비된 상태에서 처음부터 하는 SDK 빌드는 3분 36초, Node 시험은 네 묶음을 동시에 돌려 20초였다.
- **Material 시험이 2개뿐이다.** 소스 371개에 시험 파일 2개, Cupertino는 99개에 7개다. 이번에 찾은 결함은 모두 위젯을 띄우고 한 번 조작하면 드러난다.
- **시험 도구가 Material 위젯을 다 띄우지 못한다.** [widget-test](packages/widget-test/index.js#L118)에서 네 가지가 막혔다.
  - Android로 설정하고 버튼을 누르면 `SystemSound.play`를 지원하지 않는다는 오류가 난다. 1-1 때문에 이 오류가 앱까지 닫는다.
  - 이미지 서비스가 없어 `Ink`를 쓰는 `ListTile`이 실패한다. `DefaultAssetBundle`로 감싸야 한다.
  - `new MaterialApp(...)`을 `mountWidget` 밖에서 만들면 `Unknown platform`이 난다. 플랫폼 설정이 위젯 생성보다 늦기 때문이다.
  - 언어를 `en-US`로 알리지만 날짜 선택 화면은 PC 언어인 한국어로 나왔다. 시험 결과가 컴퓨터에 따라 달라질 수 있다.

- [x] `npm test`를 만들고 Node 시험, `test:taffy`, `check:backend-bindings`를 묶는다. 변환 도구 시험은 bun이 있을 때만 돌린다.
- [ ] GitHub Actions에서 SDK 빌드, `npm test`, oxlint와 oxfmt 검사를 돌린다. GPU가 필요한 브라우저 시험은 로컬에 둔다. [ci.yml](.github/workflows/ci.yml)을 썼고 같은 명령이 로컬에서 통과했다. GitHub에서 한 번 통과하면 체크한다.
- [x] `widget-test`의 네 문제를 고치고, 1절의 결함마다 시험을 하나씩 추가한다. 네 문제의 시험은 [widget-test.test.mjs](packages/material/test/widget-test.test.mjs)에 있다.
  - 날짜 선택이 한국어로 나온 원인은 PC 언어가 아니었다. `MaterialApp`의 `supportedLocales` 기본값이 `['ko-KR']`이어서 어느 컴퓨터에서나 한국어다. 기본값은 그대로 두고 [README](packages/widget-test/README.md)에 적었다. 시험 기기의 언어는 `locales`로 바꾼다.
- [x] 메뉴, 드롭다운, 대화상자, 시트, 서랍, 날짜·기간·시간 선택을 열고 고르는 [시험](packages/material/test/open-and-select.test.mjs)을 추가한다. 이번에 한 번씩 조작했을 때는 모두 정상이었다.

## 하지 않을 것

| 후보 | 이유 |
| --- | --- |
| 한도를 모두 없애기 | 손상된 입력과 끝없는 재귀를 막는 역할이 있다. 넘었을 때 앱이 닫히지 않게 하고 실제 앱이 닿는 값만 올린다. |
| retained 레이어와 장면 합성 다시 쓰기 | 이미 재사용이 촘촘하고, 표본에서 한 곳에 몰린 비용이 없었다. |
| 렌더러의 GPU 패스 줄이기 | [work7 부록](work7.md#부록)에 후보와 수치가 있다. 이 문서와 섞지 않는다. |
| 변환 도구 되살리기 | 동결하기로 한 결정을 따른다. |
| `Path.combine`, `computeMetrics`, `Canvas.drawVertices` 등 없는 API 추가 | 조용히 틀리는 것이 아니라 없는 것이다. 쓰는 앱이 생기면 추가한다. |
| 큰 파일 나누기(`semantics.ts` 5,041줄 등) | 동작이 바뀌지 않는다. 그 파일을 고칠 때 별도 커밋으로 한다. |

확인하지 않은 것: `NestedScrollView`, `AnimatedList`, `SelectionArea` 복사, `DraggableScrollableSheet`, 라우트가 닫히는 동안의 포커스. `Scrollable.ensureVisible`은 오류 없이 끝났지만 위치를 재지 못했다. 이 부분에서는 Doroti에서 결함이 나왔으므로 4절의 시험을 만들 때 함께 본다.

→ [시험](packages/material/test/scrolling-and-focus.test.mjs)을 만들어 모두 확인했다. 결함은 하나였다. 스크롤 뷰 안에 같은 방향의 스크롤 뷰가 있으면 `Scrollable.ensureVisible`이 바깥쪽을 너무 멀리 옮겨 대상이 화면 밖으로 나갔다. 안쪽이 옮겨질 거리를 바깥쪽 계산에 더해 고쳤다. 닫히는 동안의 포커스는 [결과](#결과)에 적었다.

## 순서와 완료 기준

| 순서 | 작업 | 끝났다고 보는 조건 |
| --- | --- | --- |
| 1 | 1-1 오류 통로 분리, 1-6 | 새로고침 실패, build 예외, `LayoutBuilder` 예외 뒤에도 버튼이 동작한다. 정리한 저장소에서 `build:sdk`가 끝난다. |
| 2 | 4의 `npm test`, `widget-test` 수정, CI | 새 커밋마다 CI가 돌고, 1의 시험이 고치기 전 코드에서 실패한다. |
| 3 | 1-3 배치·그리기 예외, 1-2 한도 | 1-2 표의 모든 경우를 두 렌더러의 브라우저에서 열어도 앱이 닫히지 않는다. 16열 표와 130줄 입력은 정상으로 그려진다. |
| 4 | 1-4, 1-5 | 객체 값 Radio를 고를 수 있다. 내용이 다 들어간 2차원 뷰포트에 clip 레이어가 없다. |
| 5 | 3-1 → 3-2 → 3-3, 다시 재고 3-4 | 첫 방문의 전송량과 시작 시간을 같은 조건에서 비교한다. 오프라인 재방문이 계속 된다. |
| 6 | 2의 세 항목 | 인코더 출력 바이트가 같다. 브라우저 `frames` 시험에서 전후를 비교한다. |

1과 3은 앱이 멈추는 문제라서 먼저 한다. 2를 사이에 두는 이유는 3이 배치와 그리기의 중심 코드를 바꾸기 때문이다.
