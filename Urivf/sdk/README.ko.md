# Urivf SDK

[English](README.md) | **한국어**

`src/index.tsx`는 React 컴포넌트 `App`을 내보냅니다. Vite는 백엔드와 CanvasKit을 준비하는 동안 이 컴포넌트를 불러옵니다. 컴포넌트는 위젯 정의와 전달받은 옵션을 `@urivf/sdk/frontend/dom/surface`의 `ApplicationSurface`에 넘깁니다. 백엔드 식별값을 확인한 뒤 화면을 마운트합니다. 공용 DOM 구현이 캔버스 리소스, 포인터·키보드, IME, 선택과 접근성을 처리합니다.

`getFrontendHost()`는 타깃, OS, 백엔드 식별값과 창 기능을 돌려줍니다. 네이티브 앱에서는 `backend`에 운영체제 버전(`osVersion`), 호스트 아키텍처(`arch`), 웹 엔진 버전(`webviewVersion`)도 들어 있습니다. `@urivf/sdk/frontend/dom/environment`의 `invokeAppBackend('app.example', 10)`으로 앱 Rust 라이브러리에서 등록한 명령을 호출할 수 있습니다. CanvasKit 렌더링과 프레임 스케줄링은 DOM에서 처리합니다.

`urivf.targets.native.windows`의 해당 창에 `macosAcrylic: true` 또는 `windowsAcrylic: true`를 지정하면 창 배경에 아크릴 효과를 사용할 수 있습니다. 처음에는 꺼져 있습니다. 지원되는 창에서 같은 모듈의 `await windowAcrylicFor()?.setEnabled(true)`를 호출한 뒤 페이지와 캔버스 배경을 투명하게 하면 창 뒤의 흐림 효과가 보입니다. [Testbed 3 구현](../../sample/urivf-testbed-app-3/src/index.tsx)

위젯에서는 `Clipboard`와 `HapticFeedback`을 사용합니다. 웹과 PWA에서 앱 백엔드 Wasm은 클립보드·권한 변경·진동을 캔버스가 속한 창에 연결합니다. 데스크톱 브라우저의 편집 메뉴는 읽기 권한을 확인한 경우에만 텍스트를 미리 읽습니다. Tauri의 Android·iOS 창은 햅틱 플러그인을 선택적으로 사용하고, Android 창은 시스템 뒤로 가기를 현재 내비게이터에 연결할 수 있습니다. 창 설정과 대체 동작은 CLI 가이드를 참고하세요.

위젯에서는 `@urivf/sdk/devices`의 `deviceServicesFor(context.services)`로 뷰의 서비스에 접근합니다. 앱의 `startup`에서는 받은 컨텍스트를 그대로 넘깁니다. 서비스는 `devices?.location`처럼 확인합니다. 사용자 동작에서 `current()`로 위치를 읽거나 `watch()`로 구독하고 위젯에서 관찰이 끝나면 구독의 `dispose()`를 호출합니다.

선택한 파일 핸들은 이름과 바이트 읽기 메서드를 제공합니다. 카메라 스트림과 Bluetooth 연결에는 `dispose()`가 있습니다. 뷰를 닫으면 해당 구독과 디바이스 핸들을 해제합니다. WebAuthn은 챌린지를 발급한 서버에서 검증할 자격증명 서명을 반환합니다. 네이티브 NFC의 활성 태그 세션은 OS 리더가 제어합니다.

디바이스 바인딩은 백엔드 프로토콜 3을 사용합니다. SDK 공급본과 앱의 플랫폼별 잠금 파일을 함께 갱신합니다. SDK를 개발할 때 `npm run generate:backend-bindings`로 wasm-bindgen 선언과 Specta 바인딩을 갱신합니다. Wasm 공급 빌드와 `npm run check:backend-bindings`는 각각 생성 결과가 소스와 일치하는지 검사합니다.

앱의 package.json에 `urivf.app/v4`, `appEntry`, 선택적인 `backend.manifest`와 `targets.web` 또는 `targets.native`를 선언합니다. 번들 폰트와 이미지에는 앱 상대 경로를 사용합니다. CLI가 자산을 검증하고 선언된 고지를 포함합니다. [CLI 가이드](tooling/cli/README.ko.md) · [Core](../README.ko.md) · [렌더러](../engine/skia-web/README.ko.md)

`targets.web.expandableView`를 `true`로 두면 모바일 브라우저의 툴바가 목록을 따라 접히고 그 뒤로 앱 화면이 이어집니다. CLI는 이 값을 `ApplicationSurface`의 `options`로 넘깁니다. `openWebApplication()`을 직접 부르는 앱은 `ownsDocument`, `canvasViewport`와 함께 `expandableView: true`를 넘깁니다. [지원 범위와 앱에서 맞출 것](tooling/cli/README.ko.md#모바일-브라우저의-툴바-뒤까지-뷰-확장)

## Rust 명령 바인딩

앱의 `backend/src/urivf_commands.rs` 또는 기능 패키지의 `urivf/src/urivf_commands.rs`에 네임스페이스와 공개 함수를 작성합니다. 다음 예시는 웹과 네이티브에 같은 `app.notes.greet` 명령을 등록합니다.

```rust
use urivf_platform_core::BackendError;

pub const NAMESPACE: &str = "app.notes";

pub fn greet(name: String) -> Result<String, BackendError> {
    Ok(format!("Hello, {name}!"))
}
```

크레이트의 `src/lib.rs`에 `mod urivf_commands;`와 `include!("../bindings/registry.rs");`를 넣습니다. 앱에서 `urivf prepare --target web` 또는 `urivf prepare --target windows`를 실행하면 CLI가 `bindings/`에 Rust 등록 함수와 JS 클라이언트, TS 타입 선언을 생성합니다. 이후 앱 빌드에서 자동 갱신합니다. 앱의 `src/`에서는 다음처럼 호출합니다.

```ts
import { commands } from '../backend/bindings/index.js';
const greeting = await commands.greet('Urivf');
```

공개 함수는 인수를 0개 또는 1개 받고 `Result<T, BackendError>`를 반환합니다. 지원 타입은 `String`, `bool`, `()`, `i8/i16/i32/i64`, `u8/u16/u32/u64`, 유한한 `f64`, 이들을 감싸는 `Option<T>`와 `Vec<T>`입니다. JS에서 64비트 정수는 안전한 정수 범위, 빈 값은 `null`, 백엔드 오류는 코드와 메시지를 가진 Promise 거부로 전달됩니다.

`urivf create-package`는 이 구조를 생성합니다. 독립 패키지의 함수 시그니처를 바꾸면 `urivf bindings ./urivf`로 갱신한 뒤 `npm pack`을 실행합니다. 앱 빌드는 설치한 패키지의 바인딩이 Rust 선언과 일치하는지 검사합니다. 네이티브 창의 `commands`를 지정했다면 호출할 명령의 전체 이름을 추가합니다. [카운터 Rust 선언](../../packages/example-counter/urivf/src/urivf_commands.rs)

이름 있는 필드의 구조체와 값 없는 변형의 enum도 입력·결과로 사용할 수 있습니다. 명령 모듈에 선언하거나 `use crate::models::Note;`처럼 명시적인 크레이트 내부 경로로 가져옵니다. 생성 레지스트리에서 타입과 필드를 읽을 수 있도록 `pub(crate)` 등의 가시성을 지정합니다. 입력은 Serde `Deserialize`를, 결과는 `Serialize`를 파생합니다. 타입의 `rename_all`이 직렬화 이름을 정하고, 필드·변형의 `rename`이 그 이름을 덮어씁니다. 예를 들어 `#[serde(rename_all = "kebab-case")] enum Host { NativeDesktop }`의 값은 `"native-desktop"`입니다. 벡터와 옵션 안에 중첩된 필드도 검사합니다.

### SDK 내장 명령

SDK 기여자는 platform-core 크레이트에 내장 명령을 선언합니다. 다음 등록 함수는 기존 정책 함수의 반환값을 명령의 결과 타입으로 감쌉니다.

```rust
use crate::{BackendError, ClipboardInput, ClipboardPolicy};

pub const NAMESPACE: &str = "sdk";
pub fn clipboard_policy(input: ClipboardInput) -> Result<ClipboardPolicy, BackendError> {
    Ok(crate::clipboard_policy(input))
}
```

선언을 변경하면 `npm run generate:backend-bindings`로 생성하고 `npm run check:backend-bindings`로 일치 여부를 확인합니다. SDK 백엔드는 Wasm 내보내기 함수 또는 Tauri 플러그인 메서드에 연결된 생성 클라이언트로 정책을 조회합니다. 네이티브 창의 `commands`가 앱 명령을 제어하며, 클립보드 플러그인의 실제 읽기와 쓰기는 각각 `clipboard.read`와 `clipboard.write` 권한을 적용합니다. [SDK 선언](../platform/core/src/urivf_commands.rs) · [플랫폼 클라이언트](src/backends/generated/builtins.ts)

## 스타일시트로 웹 폰트 사용

`index.html`에 스타일시트 `<link>`를 추가하고 위젯의 `TextStyle`에서 `@font-face`의 글꼴 이름을 사용합니다. DOM 프런트엔드는 시작할 때 해당 URL의 폰트를 CanvasKit에 등록합니다. CDN은 스타일시트와 폰트 파일에 CORS를 허용해야 합니다. 앱에서 `defaultFont`를 생략하면 로드에 성공한 첫 번째 스타일시트 폰트가 기본이 됩니다. 스타일시트 폰트를 불러오지 못하면 첫 번째 번들 폰트를 사용합니다.

Tauri에서는 `urivf.targets.native.webFontOrigins`에 스타일시트와 폰트 파일을 제공하는 HTTPS 출처를 적습니다. 생성되는 스타일·폰트·연결 정책에 해당 출처가 추가됩니다. [Cupertino App 2 예시](../../sample/urivf-cupertino-app-2/README.ko.md)

## 외부 서버와 통신

`@urivf/sdk/fetch`의 `fetch`는 표준 `fetch`와 똑같이 씁니다. 웹 빌드에서는 브라우저의 `fetch`를 부르고, 네이티브 앱에서는 Rust가 요청을 보내 표준 `Response`로 돌려줍니다. 그래서 네이티브 앱은 CSP나 주소 목록을 설정하지 않아도 CORS를 허용하지 않는 서버의 응답을 읽을 수 있습니다. `NetworkImage`도 네이티브 앱에서는 같은 경로로 이미지를 받습니다.

```ts
import { fetch } from '@urivf/sdk/fetch';

const response = await fetch('https://api.example.com/items', { signal });
const items = await response.json();
```

**웹에서는 서버의 CORS 허용이 여전히 필요합니다.** 네이티브에서만 시험하면 웹에서 막히는 것을 놓칠 수 있습니다. 네이티브 앱에서 웹과 다른 점은 다음과 같습니다.

- **HTTPS.** 릴리스 앱은 HTTPS 주소만 부르며, HTTPS 서버가 HTTP로 리다이렉트해도 거부합니다. 개발 실행에서는 HTTP도 허용합니다. 인증서 검사는 끌 수 없습니다.
- **쿠키.** 프레임워크는 쿠키를 저장하거나 자동으로 보내지 않습니다. `response.headers.getSetCookie()`로 읽어 다음 요청의 `Cookie` 헤더에 적습니다. 로그인 뒤 다른 페이지로 옮겨 가는 서버에서는 `redirect: 'manual'`로 중간 응답을 받습니다. 웹에서는 브라우저가 쿠키를 관리하므로 `credentials: 'include'`를 쓰며, 이 옵션은 네이티브에서 오류입니다.
- **헤더.** `Cookie`, `Referer`, `User-Agent`도 적은 그대로 보냅니다. `User-Agent`를 적지 않으면 WebView의 값을 보내고, `Origin`은 적을 때만 보냅니다. `Host`와 `Content-Length`처럼 연결이 정하는 헤더는 오류입니다.
- **옵션.** `integrity`, `keepalive`, `referrer`는 오류입니다. `mode`와 `cache`는 영향이 없습니다.
- **오류.** 네트워크 실패는 `TypeError`이고 `error.cause.code`는 `insecure-url`, `tls`, `network` 중 하나입니다.
- **동시 요청.** 창 하나가 32개까지 동시에 보내고 나머지는 차례를 기다립니다. 읽지 않을 응답은 `response.body.cancel()`이나 `signal`로 닫아 자리를 돌려주세요.

`deviceServices`의 `files`로 고른 파일은 `body`에 그대로 넣습니다. 네이티브 앱에서는 Rust가 파일을 읽으면서 보내므로 큰 파일도 메모리에 올리지 않습니다. 이때 `Content-Type`은 자동으로 정해지지 않으니 필요하면 직접 적습니다. 서버가 307이나 308로 다른 주소를 알려 주면 실패합니다. 고른 파일은 `body`에 직접 넣을 때만 보낼 수 있고 `FormData`에는 넣을 수 없습니다.

```ts
const [file] = await devices.files.pick();
await fetch(uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': 'video/mp4' } });
```

Android에서는 파일이 아닌 본문을 16 MiB까지 보낼 수 있습니다. 다음은 이 API로 해결되지 않습니다.

- iframe과 HTML의 `<img>`, `<video>`, `<script>`는 WebView가 직접 받으므로 CORS, CSP, 격리의 제한을 그대로 받습니다.
- WebView와 쿠키나 캐시를 공유하지 않으며, 개발자 도구의 네트워크 탭에 나오지 않습니다.
- 워커에서는 외부 서버를 부를 수 없습니다.
- Android에서는 사용자가 직접 설치한 인증서를 믿지 않고, 인증서가 폐기됐는지 확인하지 않습니다. 중간 인증서를 빠뜨린 서버도 거부합니다.

Windows와 Android 에뮬레이터에서 확인했습니다. iOS, macOS, Linux에서는 아직 실행해 보지 않았습니다. [네이티브 구현](src/backends/tauri-fetch.ts) · [Rust 구현](../platform/tauri/fetch.rs)

## 오류 처리

`ApplicationSurface`와 `openApplication`은 오류 콜백을 두 개 받습니다.

- `onError`: 앱이 시작하지 못했거나 오류로 닫혔습니다. GPU 장치 손실이나 Wasm trap처럼 상태를 믿을 수 없는 오류가 여기로 옵니다. 앱 자리에 안내 문구를 보여 주세요.
- `reportError`: 프레임워크가 오류에서 복구했고 앱은 계속 동작합니다. 위젯의 `build`·배치·그리기 예외와 실패한 `onRefresh`가 여기로 옵니다. 배치나 그리기에 실패한 위젯 자리에는 오류 상자가 나타나고 나머지 화면은 그대로입니다. 수집 도구에 보내는 용도이며, 여기서 앱을 닫을 필요는 없습니다.

```tsx
<ApplicationSurface
  definition={definition}
  options={options}
  onError={(error) => setMessage(describeError(error))}
  reportError={({ exception, context }) => telemetry.record(exception, String(context ?? ''))}
/>
```

`reportError`를 생략해도 앱은 계속 동작합니다. 복구한 오류는 먼저 `FlutterError.onError`를 거치며, 기본 동작은 콘솔 출력입니다. 문단 하나에는 65,536자와 16,384줄까지, 경로 하나에는 연산 4,096개까지 담을 수 있고, 이를 넘으면 그 위젯만 실패합니다. [옵션 선언](src/frontend/dom/surface.tsx) · [문단 한도](../src/ui/text.ts)

## 레이아웃 세션과 사용자 delegate

SDK는 뷰를 빌드하기 전에 Bento 세션을 연다. 웹에서는 WASM 호출이 동기로 끝날 수 있고 네이티브 뷰는 Tauri 호스트의 Rust 응답을 기다린다. 단독 Core에서는 `new PipelineOwner({ bento: session })`으로 세션을 전달하거나 분리된 렌더 트리의 루트에 `root.setLayoutSession(session)`을 호출한다. 게시된 크기와 좌표는 `await owner.flushLayout(size)` 이후 읽는다. 뷰 사용을 마치면 세션을 닫는다. [파이프라인](../src/framework/rendering/object.ts) · [웹 세션 생성](../src/hosting/bento-web.ts)

다중 자식 delegate에는 `async performLayout(size)`를 구현할 수 있다. 다음 자식의 제약이나 위치가 앞 자식의 크기에 의존하면 `await this.layoutChild(id, constraints)`로 측정을 마친 뒤 `this.positionChild(id, offset)`을 호출한다. 필요한 각 자식은 한 번씩 측정한다. Rust 내장 연산을 추가한 뒤에는 저장소 루트에서 `npm run generate:backend-bindings`와 `npm run check:backend-bindings`를 실행한다. [Delegate 계약](../src/framework/rendering/custom-layout.ts) · [엔진과 바인딩 생성](../engine/README.md#bento-layout)

단일 자식 delegate의 `getSize`, `getConstraintsForChild`, `getPositionForChild`와 Flow의 크기·제약 콜백은 값 또는 Promise를 반환할 수 있다. `RenderBox` 하위 클래스에서 여러 비동기 자식의 크기·좌표를 읽고 쓸 때는 `layoutSteps`와 `readLayout`을 사용해 각 재개 시점에 같은 배치 문맥을 복원한다. 테이블 밖에서 내장 열 너비 정책을 직접 호출할 때는 `minIntrinsicWidth(cells, width, session)`, `maxIntrinsicWidth(cells, width, session)` 또는 `flex(cells, session)`로 뷰 세션을 전달한다. [배치 결과와 순차 실행](../src/framework/rendering/layout-result.ts) · [테이블 열 정책](../src/framework/rendering/table.ts)

단독 섹션 인덱스에서 행을 찾을 때는 `await index.indexAtOffset(offset, session)`을 사용한다. 여러 오프셋은 `index.ranks(offsets, session)`으로 한 번에 조회할 수 있다. [섹션 인덱스](../src/framework/rendering/section-extent-index.ts)
