# Urivf 공통 Rust 바인딩 확대 계획

**상태** COMPLETE · 2026-12-03 · 기준 커밋 `34d790a`

앱·기능 패키지·SDK가 Rust 기능을 TypeScript에 공개하는 기본 경로를 `Urivf/sdk/bindings/`로 통일한다. 기능 작성자는 소유한 크레이트에 명령과 타입을 한 번 선언하고, 앱은 웹과 네이티브에서 같은 타입의 클라이언트를 사용한다. 이번 작업은 Demo와 Testbed 2의 앱 명령, 그리고 SDK 내장 기능인 클립보드 정책 판단까지 제품 경로에 적용한다. 이후 기능은 아래 이관 기준에 따라 확대한다.

## 기준 커밋의 구현과 이관 기준

| 대상 | 기준 커밋의 제품 경로 | 적용 방향 |
| --- | --- | --- |
| 앱·패키지의 일반 명령 | 새 앱·패키지 템플릿과 카운터는 Rust 선언에서 등록 코드와 클라이언트를 생성한다. Demo와 Testbed 2는 각각 `app.example`을 문자열로 등록한다. | 두 샘플을 기존 생성 경로로 옮긴다. [카운터 선언](packages/example-counter/urivf/src/urivf_commands.rs) · [Demo](sample/urivf-demo-app/backend/src/lib.rs) · [Testbed 2](sample/urivf-testbed-app-2/backend/src/lib.rs) |
| SDK 내장 요청·응답 | 클립보드 정책 함수는 이미 공통 Rust에 있다. 웹은 Wasm 호출 전에 JSON을 직렬화하고 결과 타입을 단언한다. Tauri는 Specta가 생성한 별도 메서드로 같은 함수를 호출한다. | 공통 함수의 입력·결과에서 타입과 호출 코드를 생성한다. [정책 원본](Urivf/platform/core/src/lib.rs) · [웹 호출자](Urivf/sdk/src/backends/web-wasm.ts) · [Tauri 호출자](Urivf/sdk/src/backends/tauri.ts) |
| 이벤트·바이너리·플랫폼 뷰 | 위치 구독은 브라우저 콜백과 해제 ID를 쓴다. 파일 범위 읽기는 창별 권한과 바이트 응답을 사용한다. 플랫폼 뷰는 호스트 객체의 수명을 관리한다. | 후속 이관에서는 공개 타입·메서드 계약을 공유하고, 구독 해제·바이너리 전달·뷰 생성과 해제는 기존 어댑터가 수행한다. [위치 구독](Urivf/platform/web/src/lib.rs) · [파일 읽기](Urivf/platform/tauri/picked_files.rs) · [플랫폼 뷰](Urivf/sdk/src/backends/native-platform-views.ts) |

## 1. Demo와 Testbed 2의 앱 명령 이관

- [x] 두 앱의 `backend/src/urivf_commands.rs`에 네임스페이스 `app`과 `example` 함수를 선언한다. 각 `lib.rs`는 새 앱 템플릿과 같은 방식으로 생성된 레지스트리를 연결한다. [앱 템플릿](Urivf/sdk/tooling/cli/templates/urivf-app/backend/src/lib.rs)
- [x] 기존 명령 이름 `app.example`, 계산식 `2 × 입력 + 1`, Rust 계산 오버플로 오류 `invalid-arguments`를 보존한다. 기존 수동 경로는 Rust `i64`를 받으므로, 이관 후 JS 안전 정수 범위를 벗어나는 입력·결과의 처리는 생성 바인딩 규약에 맞춰 검증한다. [값 범위 규약](Urivf/platform/core/src/binding_value.rs)
- [x] 두 샘플의 웹·네이티브 빌드가 같은 Rust 함수를 등록하고, 생성 클라이언트 호출과 기존 문자열 호출이 정상 입력 `10`에 모두 `21`을 반환하는지 확인한다. 샘플 화면에 검증 전용 UI를 추가할 필요는 없다.

## 2. Rust 구조체·열거형에서 바인딩 생성

- [x] 현재 선언 분석기가 처리하는 기본 타입·`Option<T>`·`Vec<T>`에 이름 있는 필드의 `struct`와 값 없는 변형으로 구성된 `enum`을 추가한다. 명령 시그니처가 참조하는 타입을 실제 정의까지 추적한다. SDK가 별도 모듈에 둔 기존 정책 타입도 입력으로 사용할 수 있게 한다. [Rust 분석기](Urivf/sdk/bindings/src/lib.rs)
- [x] Serde의 필드·변형 이름을 그대로 적용한다. 이번 사례의 `read_api → readApi`, `NativeDesktop → "native-desktop"`, `PermissionRequired → "permission-required"`를 기준으로 `rename_all`과 개별 `rename`의 우선순위를 검증한다. 해석할 수 없는 타입이나 직렬화 속성이 있으면 해당 타입·필드를 가리키는 생성 오류를 낸다.
- [x] 동일한 선언에서 TS 객체 타입·문자열 유니언, JS 입력·결과 검사, Rust 등록에 필요한 값 검사를 생성한다. 중첩 필드에도 현재 정수 범위와 유한 실수 규칙을 적용한다. 선언 변경이 등록 코드와 클라이언트에 함께 반영되고, 설치 패키지의 낡은 생성물이 소비 앱 빌드에서 검출되어야 한다. [생성기](Urivf/sdk/bindings/generate.mjs) · [클라이언트 검사](Urivf/sdk/bindings/client.js) · [기존 회귀 검사](Urivf/sdk/bindings/bindings.test.mjs)

## 3. SDK 내장 명령과 앱 명령의 호출 권한 구성

- [x] 앱·패키지 명령은 기존 `Registry`와 Tauri 창별 `commands` 허용 목록을 사용한다. SDK 내장 명령은 SDK 빌드가 소유하는 선언에서만 생성하고, 플랫폼별 진입점에 연결된 호출 함수를 생성 클라이언트에 전달한다. 앱이나 패키지가 같은 명령 이름을 등록해도 내장 호출의 대상과 권한이 바뀌지 않아야 한다. [앱 IPC와 내장 핸들러](Urivf/platform/tauri/lib.rs) · [호스트 권한 생성](Urivf/sdk/tooling/cli/src/tauri-host.mjs)
- [x] 첫 내장 기능은 기존 Wasm `clipboard_policy`와 Tauri 플러그인의 `clipboard_policy` 진입점을 사용한다. Tauri에서는 앱 WebView 검사와 기존 capability를 적용한다. 정책 조회, 실제 읽기, 실제 쓰기 각각의 권한 결정은 현재 동작과 대조한다. [Tauri 명령 등록](Urivf/platform/build.rs) · [클립보드 서비스](Urivf/sdk/src/backends/browser/clipboard.ts)
- [x] SDK 바인딩 산출물을 SDK 빌드·npm 공급·생성물 일치 검사에 연결한다. 앱 Rust가 없는 웹은 SDK 기본 Wasm을, 앱 Rust가 있는 웹은 생성된 앱 Wasm을 사용하므로 두 경로에서 같은 내장 계약을 공급한다. [SDK 빌드](Urivf/eng/build-sdk.mjs) · [기본 Wasm](Urivf/platform/web/default/lib.rs) · [앱 Wasm 호스트](Urivf/sdk/tooling/cli/src/backend-project.mjs)

## 4. 클립보드 정책을 공통 바인딩으로 이관

- [x] `ClipboardInput`, `ClipboardPolicy`, `ClipboardHost`, `Permission`, `Preflight`와 기존 정책 함수를 단일 원본으로 사용한다. 현재 정책 함수는 값을 직접 반환하므로 바인딩에 필요한 `Result` 변환은 얇은 등록부에서 처리한다. [공통 Rust 정책](Urivf/platform/core/src/lib.rs)
- [x] 웹과 Tauri의 SDK 호출자가 생성된 정책 클라이언트를 사용하도록 교체한다. 웹의 수동 JSON 변환·타입 단언과 브라우저 서비스의 중복 타입을 정리한다. Specta의 해당 명령은 남은 소비자와 SDK 공급 호환성을 확인한 뒤 정리한다. 브라우저 권한 관찰 및 해제, 사용자 동작에서의 읽기·쓰기, DOM 대체 정책은 각 서비스의 기존 호출 순서를 보존한다. [웹 서비스](Urivf/sdk/src/backends/browser/clipboard.ts) · [Tauri 바인딩 생성](Urivf/eng/specta-bindings.mjs)

## 완료 기준

| 확인할 경로 | 통과 조건 |
| --- | --- |
| 선언 → 생성물 | 구조체 필드 이름과 열거형 값이 Rust 직렬화 결과·JS 검사·TS 선언에서 일치한다. 정상값과 잘못된 필드·열거형 값, 중첩 값, 시그니처 변경 후 낡은 패키지를 대상으로 확인한다. |
| 웹 | 앱 Wasm과 SDK 기본 Wasm에서 같은 정책 입력으로 같은 결과를 얻는다. 읽기 API 부재, 권한 거부, 브라우저 권한 허용, 모바일 사용자 동작이 필요한 경우를 기존 Rust 정책 결과와 대조한다. |
| Windows Tauri | 설치한 SDK로 패키징한 앱을 WebView2에서 실행한다. `commands: []`인 앱 창에서 내장 정책은 기존 권한으로 동작하고 `app.example`은 거부된다. 허용한 창에서는 같은 앱 명령이 성공한다. 클립보드 읽기·쓰기 권한이 없는 창은 정책 호출을 통해 실제 접근 권한을 얻을 수 없어야 한다. |
| 배포와 후속 이관 | SDK·CLI 한영 문서에 앱 명령과 내장 명령의 작성 예제를 반영한다. 남은 SDK 바인딩은 실제 호출자를 기준으로 일반 요청·응답, 구독, 바이너리, 플랫폼 뷰로 분류하고 다음 이관 대상과 필요한 전송 기능을 기록한다. |

각 단계는 소스와 실제 호출 관계를 먼저 확인하고 관련 변경을 묶어 적용한다. 생성기·Rust 정책에 대한 좁은 검사를 먼저 수행하고 마지막에 설치 SDK로 웹과 Windows를 통합 검증한다. 테스트당 제한은 20분이며 검증용 설치본과 프로필은 실행 종료 시 정리한다. 실행한 타깃과 관찰한 결과를 이 문서의 해당 완료 기준에 기록한다.

## 후속 이관 순서

| 호출 형태 | 현재 호출자와 계약 | 다음 이관과 필요한 전송 기능 |
| --- | --- | --- |
| 일반 요청·응답 | SDK 부팅의 `describe`, 선호 언어 `preferred_locales`, 창 효과, 시스템 UI, 복원 체크포인트와 기기 저장소. [Tauri 백엔드](Urivf/sdk/src/backends/tauri.ts) · [기기 서비스](Urivf/sdk/src/backends/tauri-devices.ts) | 다음 후보는 인수 없이 문자열 배열을 반환하는 `preferred_locales`다. 창 검사를 유지하고 네이티브 전용 진입점을 선택할 수 있게 한다. `describe`에는 빌드 식별자 검증과 Serde `flatten`·필드 생략이, 저장소·시스템 UI에는 태그가 붙은 요청이나 동적 JSON이 필요하다. |
| 구독 | 웹 위치·권한 변경, 네이티브 위치·safe area·파일 드롭·데스크톱 창은 여러 번 통지하고 구독을 종료한다. [웹 위치](Urivf/sdk/src/backends/browser/devices.ts) · [클립보드 관찰](Urivf/sdk/src/backends/browser/clipboard.ts) · [파일 드롭](Urivf/sdk/src/backends/tauri-file-drops.ts) · [창 이벤트](Urivf/sdk/src/backends/tauri-desktop-windows.ts) | 시작 요청과 이벤트 타입을 공유한다. 브라우저 watch ID, Tauri Channel, 취소 중의 늦은 이벤트 처리와 해제는 각 어댑터가 소유한다. |
| 바이너리 | 선택·드롭 파일의 범위 읽기와 시스템 대체 폰트가 바이트를 반환한다. [파일 읽기](Urivf/sdk/src/backends/tauri-devices.ts) · [창별 권한](Urivf/platform/tauri/picked_files.rs) · [대체 폰트](Urivf/sdk/src/backends/tauri.ts) | 다음 후보는 범위 읽기 요청의 오프셋·길이다. 창에 귀속된 핸들, 범위 검증, `ArrayBuffer` 또는 `Uint8Array` 응답을 전송 계층에서 보존한다. |
| 플랫폼 뷰 | 뷰 세션이 소유자와 세대 번호, 인스턴스 ID를 관리하고 프레임 바이트와 포인터 이벤트를 주고받는다. [네이티브 뷰 세션](Urivf/sdk/src/backends/native-platform-views.ts) | 생성·갱신·제거 요청의 타입부터 공유한다. 세션 열기·닫기, 프레임 전송, 채널 해제와 소유권 검사는 기존 호스트가 계속 처리한다. |

## 검증 기록

- `node --test --test-timeout=1200000 Urivf/sdk/bindings/bindings.test.mjs` 통과. 별도 Rust 모듈의 `Record`를 참조하는 명령으로 필드·변형의 개별 이름, 중첩 `Vec<Option<i64>>`의 범위, `Some(f64::INFINITY)` 결과를 검사했다. 실제 Serde 왕복, JS 양방향 검사, TS 선언, 지원하지 않는 필드·변형의 오류 위치, 참조한 필드 변경 후 생성물 불일치를 확인했다.
- `cargo test --locked -p urivf-platform-core` 통과. Rust 정책의 8가지 호스트·권한 조합과 값 범위 검사를 확인했다.
- 두 샘플의 Rust 함수에 `i64::MIN`과 `i64::MAX`를 직접 전달해 계산 오버플로가 `invalid-arguments`인지 확인했다. 바인딩에서는 JS 안전 정수 범위를 벗어난 입력을 JS에서 `RangeError`로, 문자열 IPC에서 `invalid-arguments`로 거부한다. 입력이 `Number.MAX_SAFE_INTEGER`이면 계산 결과가 범위를 벗어나 `invalid-result`가 된다.
- 설치 SDK로 앱 Rust가 없는 웹을 빌드했다. 빌드 명세의 `appManifest`와 `cargoLock`은 모두 `null`이었다. Edge에서 기본 Wasm과 생성 클라이언트로 읽기 API 부재, 브라우저 거부, 브라우저 허용, 모바일 사용자 동작 필요를 검사했다. `preflight`는 각각 `unsupported`, `permission-denied`, `read`, `permission-required`였고 `read`·`write`도 Rust 기준과 일치했다.
- Windows x64 소비 앱을 EXE·NSIS로 패키징하고 Release EXE를 WebView2에서 실행했다. 두 창의 실제 `describe.frontendBuildId`가 패키지 `89194ee23941…`와 일치했다. 허용 창은 `app.example(10)`의 타입·문자열 호출이 모두 `21`이었다. 앱에 등록한 동명 `sdk.clipboard_policy`는 문자열 `"app registry"`를 반환했고, 내장 클라이언트는 두 창에서 모두 정책 객체를 반환했다. `commands: []`, `clipboard: { read: false, write: false }`인 창에서는 정책 조회 후에도 앱 호출·클립보드 읽기·쓰기 IPC가 capability 단계에서 거부됐다.
- 필드 시그니처를 바꾸고 이전 생성물을 담은 기능 패키지를 `npm pack`으로 묶어 별도 소비 앱에 설치했다. 설치된 CLI의 웹 빌드가 해당 패키지의 `bindings/index.js` 불일치를 지목하고 중단했다. 검증용 설치본, 전용 Cargo 출력과 WebView2 프로필은 실행 후 삭제했다.
- `npm run build:sdk`, `npm run check:backend-bindings`와 두 샘플의 `npm run typecheck`가 통과했다. SDK의 Specta 생성 모듈은 npm 공개 진입점에 없고, 기존 정책 메서드의 저장소 내 소비자는 Tauri 백엔드 한 곳이었다. 이를 이관하고 Specta 명령 목록에서 제거했다. 기존 플러그인 IPC 이름·입력 객체와 Wasm의 JSON 문자열 입출력을 보존했다.

### 설치 SDK로 빌드한 두 샘플

| 샘플 | 웹 빌드 ID | Windows x64 빌드 ID | Edge / WebView2 실행 결과 |
| --- | --- | --- | --- |
| Demo | `ec01ba251d42…` | `175ada65fccf…` | 두 타깃 모두 생성 클라이언트와 문자열 IPC가 각각 `21`을 반환했다. |
| Testbed 2 | `84d20e0c12a1…` | `4ad1b9a30b08…` | 두 타깃 모두 생성 클라이언트와 문자열 IPC가 각각 `21`을 반환했다. |

두 샘플에서 `urivf build --target web`과 `urivf build --target windows`가 통과했다. 각 앱의 Wasm과 패키징한 Release EXE에서 정책의 네 가지 입력·결과와 정수 경계 오류도 확인했다. Windows는 WebView2가 보고한 빌드 ID를 패키지와 대조했다. 최종 npm 설치본의 분석기·생성기·정책 클라이언트가 SDK 빌드 출력과 일치하며, 설치한 생성기의 `check`도 두 샘플에서 통과했다.
