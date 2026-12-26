# work9. 네이티브 앱에서 CORS와 격리에 막히지 않는 fetch

2026-12-26 KST · UrivfLab · **w9.0~w9.3 구현과 Windows·Android 에뮬레이터 확인 완료(미커밋). iOS, macOS, Linux에서는 실행하지 않았다** · 검토 기준 `c96e2c7`에 미커밋 변경(Android 격리 기본값, 막힌 iframe 안내)을 더한 상태 · [결과](#결과) · [근거](#0-근거) · [1 공개 API](#1-공개-api) · [2 안전장치](#2-설정-없이-쓰기와-안전장치) · [3 빌드 분기](#3-빌드에서-나누기) · [4 Rust](#4-rust-쪽) · [5 이미지](#5-imagenetwork-연결) · [6 한계](#6-한계) · [하지 않을 것](#하지-않을-것) · [순서](#순서와-완료-기준) · [정한 것](#정한-것)

**`@urivf/sdk/fetch`를 추가한다.** 앱 코드는 표준 `fetch`와 같은 모양으로 쓴다. 웹 빌드에서는 브라우저의 `fetch`를 그대로 부르고, 네이티브 빌드에서는 Rust가 요청해 표준 `Response`로 돌려준다. 네이티브 앱은 **CSP도 주소 목록도 설정하지 않고** 모든 HTTPS 서버의 데이터와 이미지를 받는다. 웹의 제한은 그대로 남는다.

## 결과

아래 0~6절은 구현 전에 쓴 설계다. 구현하면서 달라진 곳은 고쳤고, 줄 번호가 붙은 링크는 고치기 전 코드의 위치다. 쓰는 방법과 한계는 [SDK README](Urivf/sdk/README.ko.md#외부-서버와-통신)에 있다.

| 순서 | 결과 | 확인한 방법 |
| --- | --- | --- |
| w9.0 | Android 13, 16, 17.2의 릴리스 앱이 정상 사이트 10곳을 읽고 잘못된 인증서를 모두 거부한다. | 시험용 앱을 릴리스로 빌드해 에뮬레이터에서 실행 |
| w9.1 | 설정하지 않은 새 앱이 Windows와 Android에서 CORS 헤더가 없는 서버를 읽는다. 외부 iframe은 명령을 부르지 못한다. | 개발 실행에서 13가지 시험, 릴리스에서 인증서와 HTTP 거부 시험, iframe 공격 시험 |
| w9.2 | CORS와 CORP 헤더가 없는 이미지가 격리된 Windows와 Android 릴리스에 나온다. Testbed 3의 Image URL도 CSP 설정을 지운 상태로 나온다. | 화면 확인. 같은 페이지의 `fetch`와 `<img>`는 그 이미지를 받지 못한다. |
| w9.3 | 파일 선택 창에서 고른 300 MiB 파일을 Rust가 읽어 보낸다. 서버가 받은 SHA-256이 원본과 같다. | Windows 0.6초, Android 에뮬레이터 4.0초. JavaScript 힙은 거의 늘지 않았다. |

자동 시험은 [native-fetch](Urivf/sdk/tests/native-fetch.test.mjs) 11개, [fetch-module](Urivf/sdk/tooling/vite/tests/fetch-module.test.mjs) 5개, [Rust](Urivf/platform/tauri/fetch_tests.rs) 9개를 더했다. `npm test`, lint, 포맷 검사가 통과한다. Rust 시험은 `npm test`에 들어 있지 않아 따로 돌렸다.

### 앱 크기

Testbed 3 릴리스를 바꾸기 전과 후로 빌드해 비교했다.

| 파일 | 전 | 후 | 증가 |
| --- | --- | --- | --- |
| Windows 실행 파일 | 28,804,608 | 32,785,408 | 3,980,800 (13.8%) |
| Windows 설치 파일 | 13,923,504 | 15,133,340 | 1,209,836 (8.7%) |
| Android arm64 APK | 27,396,050 | 32,779,610 | 5,383,560 (19.7%) |

APK는 네이티브 라이브러리를 압축하지 않고 담으므로 늘어난 만큼 그대로 커진다.

`ring`을 `aws-lc-rs`로 바꾸면 HTTPS 요청 하나를 보내는 작은 실행 파일이 Windows에서 0.89 MB, Android arm64에서 1.47 MB 더 커진다. C 컴파일러만으로 빌드됐고, Windows에서는 NASM이 없다는 경고가 나왔다. 그래서 `ring`을 유지한다.

### 측정

최적화한 Rust를 개발 실행으로 쟀다. 에뮬레이터는 Android 16이고, 속도는 실제 휴대폰과 다르므로 크기를 비교하는 데만 썼다.

| 조각의 최대 크기 | Windows | 에뮬레이터 |
| --- | --- | --- |
| 32~256 KiB | 86 MiB/s | 36 MiB/s |
| **512 KiB** | 107 MiB/s | 51 MiB/s |
| 1 MiB | 108 MiB/s | 60 MiB/s |

| 동시에 보내는 수 (60 ms 걸리는 요청 96개) | Windows | 에뮬레이터 |
| --- | --- | --- |
| 16 | 466 ms | 558 ms |
| **32** | 278 ms | 323 ms |
| 64 | 219 ms | 262 ms |

| Android에서 올리는 본문 | 걸린 시간 | 화면이 멈춘 최대 시간 |
| --- | --- | --- |
| 1 MiB | 0.11초 | 기록하지 않음 |
| 8 MiB | 0.62초 | 0.34초 |
| **16 MiB** | 1.2초 | 0.68초 |
| 32 MiB | 2.3초 | 1.3초 |
| 64 MiB | 4.9초 | 2.8초 |
| 128 MiB | 11.3초 | 5.8초. 앱 메모리가 약 200 MiB에서 667 MiB로 늘었다. |

Windows에서는 128 MiB를 1.7초에 보냈고 멈춘 시간은 0.13초였다.

### 구현하면서 찾은 것

- **TLS를 넣으면 휴대폰의 개발 실행이 시작하자마자 죽는다.** Tauri도 휴대폰의 개발 실행에서 `reqwest` 클라이언트를 만드는데, 이때 `rustls`의 암호화 구현이 정해져 있지 않으면 패닉이 난다. 플러그인이 시작할 때 `ring`을 등록해 해결했다([install_tls](Urivf/platform/tauri/exchange.rs)).
- **WebView 145와 149는 격리를 지원하지 않는다.** 설치된 Android 17과 17.2 이미지에 들어 있는 버전이다. Google의 Chromium 스냅샷에서 받은 WebView 162를 에뮬레이터에 설치해 격리된 상태를 시험했다. 몇 버전부터 지원하는지는 찾지 않았다.
- **중간 인증서를 빠뜨린 서버는 Windows에서는 열리고 Android에서는 거부된다.**
- `plus.unsplash.com`은 CORS와 CORP 헤더를 보낸다. 그래서 두 헤더가 없는 조건은 `python.org`의 로고로 확인했다.

### 남은 일

- iOS, macOS, Linux에서 같은 시험을 돌린다. iOS는 Rust 타입 검사만 통과했고 빌드하지 않았다.
- 실제 Android 휴대폰에서는 돌려 보지 않았다.

## 0. 근거

### 무엇이 요청을 막는가

`fetch`를 막는 것은 격리가 아니라 CORS와 앱의 CSP다. 데스크톱 Chromium에서 임시 스크립트로 쟀다. 격리는 `COOP: same-origin`과 `COEP: require-corp`로 켰고, CSP는 네이티브 앱의 기본값([tauri.conf.json](Urivf/sdk/tooling/cli/templates/tauri/tauri.conf.json#L26))처럼 `connect-src`와 `img-src`에 외부 주소가 없게 했다.

| 외부 주소로 보낸 요청 | 둘 다 끔 | 격리만 켬 | CSP만 켬 |
| --- | --- | --- | --- |
| `fetch`, 서버가 CORS 허용 | 통과 | 통과 | 차단 |
| `fetch`, 서버가 CORS 미허용 | 차단 | 차단 | 차단 |
| `fetch`의 `no-cors` 모드, CORP 헤더 없음 | 통과(내용은 못 읽음) | 차단 | 차단 |
| `<img>`, CORP 헤더 없음 | 통과 | 차단 | 차단 |
| 이미 받은 바이트로 만든 `blob:` 이미지 | 통과 | 통과 | 통과 |

마지막 줄 때문에 네이티브로 바이트를 받아 오면 세 제한을 모두 피할 수 있다.

### 지금 코드에서 확인한 것

- `NetworkImage`는 [readImageUrl](Urivf/sdk/src/runtime/image-loading.ts#L57)에서 브라우저 `fetch`를 쓴다. 따라서 CSP를 바꾸지 않은 네이티브 앱에서는 외부 이미지가 막힌다. Testbed 3의 [Image URL](sample/urivf-testbed-app-3/src/component-image.ts#L36) 예제도 생성된 CSP에 그 주소가 없다. 코드와 CSP로 판단한 것이고 기기에서 눌러 보지는 않았다.
- Tauri 2.13은 응답 바이트가 1,024바이트 이상이면 바이너리로 넘긴다. 요청 본문은 Android에서만 숫자 배열 JSON으로 바뀐다. 무작위 바이트라면 약 3.6배로 커진다.
- 데스크톱 호스트에는 HTTP 클라이언트가 없고, 모바일에는 Tauri가 쓰는 `reqwest` 0.13이 TLS 없이 들어 있다. 어느 쪽이든 TLS는 새 의존성이다.

### 공식 플러그인을 그대로 쓰지 않는 이유

`tauri-plugin-http` 2.10.0의 소스를 읽었다.

| 확인한 것 | 영향 |
| --- | --- |
| 요청마다 `ClientBuilder::new()`로 클라이언트를 새로 만든다. | 연결을 재사용하지 못한다. 한 서버에서 이미지를 많이 받는 목록에 불리하다. |
| `redirect`와 `credentials`를 Rust로 넘기지 않는다. | `redirect: 'error'`가 듣지 않고, `omit`이어도 쿠키 저장소를 쓴다. |
| 부를 주소를 권한 파일에 적어야 한다. | 설정 없이 쓰려는 목표와 맞지 않는다. 모두 허용하는 패턴을 적을 수는 있지만, 리다이렉트 검사가 기본으로 꺼져 있어 HTTPS에서 HTTP로 옮겨 가는 것을 막지 못한다. |
| `reqwest` 0.12를 쓴다. | Tauri의 0.13과 함께 모바일 앱에 두 벌이 들어간다. |

본문을 한 조각씩 읽고, 취소를 따로 알리고, 페이지가 바뀌면 요청을 정리하는 구조는 참고한다.

## 1. 공개 API

```ts
import { fetch } from '@urivf/sdk/fetch';

const response = await fetch('https://api.example.com/items', { signal });
const items = await response.json();
```

- 전역 `fetch`는 바꾸지 않는다. Tauri의 IPC, 앱 자산, CanvasKit 로딩이 전역 `fetch`를 쓴다.
- 상대 주소, 앱 자신의 주소, `blob:`, `data:`는 네이티브에서도 브라우저 `fetch`로 보낸다.
- 지원하지 않는 옵션은 조용히 무시하지 않고 오류로 알린다.

네이티브에서의 동작은 다음과 같다.

| 항목 | 동작 |
| --- | --- |
| `method`, `body` | 브라우저의 `Request`를 만들어 읽는다. `FormData`의 경계 문자열이 웹과 같아진다. |
| `headers` | 앱이 옵션에 적은 헤더를 `Cookie`, `Referer`, `User-Agent`까지 그대로 보낸다. 브라우저의 `Request`는 이 헤더들을 지우므로 옵션에서 직접 읽는다. `Host`, `Content-Length`처럼 연결이 정하는 헤더는 오류. |
| `signal` | 연결 중에도, 본문을 받는 중에도 멈춘다. `signal.reason`으로 실패한다. |
| `response.body` | `ReadableStream`. 앱이 읽는 만큼만 Rust에서 가져온다. |
| `response.url`, `redirected` | 마지막 주소를 반영한다. `clone()`한 응답에서도 유지한다. |
| `redirect` | `follow`(최대 20번), `error`, `manual`을 지원한다. `manual`은 3xx 응답을 그대로 돌려준다. 웹에서는 상태가 0이고 헤더를 볼 수 없는 응답이 온다. |
| `credentials` | 쿠키를 저장하지 않으므로 기본값과 `omit`은 차이가 없다. `include`는 [쿠키를 직접 다루라는](#쿠키는-앱이-직접-다룬다) 오류. |
| `mode`, `cache` | 영향이 없다. CORS 검사와 HTTP 캐시가 없기 때문이다. `integrity`는 오류. |
| 실패 | 네트워크 오류는 웹처럼 `TypeError`. `cause.code`에 `insecure-url`, `tls`, `network` 중 하나를 담는다. |
| `Origin` 헤더 | 앱이 적지 않으면 보내지 않는다. |

### 쿠키는 앱이 직접 다룬다

Flutter의 `http` 패키지처럼 프레임워크는 쿠키를 저장하지도, 자동으로 보내지도 않는다. 앱이 응답에서 읽어 다음 요청에 적는다. `Authorization` 토큰을 쓰는 앱은 신경 쓸 것이 없다.

```ts
const login = await fetch('https://example.com/login', { method: 'POST', body, redirect: 'manual' });
const session = login.headers.getSetCookie()[0]?.split(';')[0];
await fetch('https://example.com/me', { headers: { Cookie: session } });
```

- 브라우저의 `Response`는 `Set-Cookie`를 지운다. 응답의 `headers`를 따로 만들어 읽을 수 있게 한다.
- 로그인 뒤 다른 페이지로 옮겨 가는 서버는 중간 응답에 쿠키를 담는다. `follow`로는 그 응답을 볼 수 없으므로 `manual`이 필요하다.
- 다른 서버로 리다이렉트되면 `Cookie`와 `Authorization`을 뺀다. `reqwest`가 이미 그렇게 한다.
- **웹에서는 이 방법을 쓸 수 없다.** 브라우저가 두 헤더를 막고 쿠키를 직접 관리하므로 `credentials: 'include'`를 쓴다. 쿠키로 로그인하는 서버를 웹과 네이티브에서 함께 쓰는 앱은 이 부분만 나눠 적어야 한다.

## 2. 설정 없이 쓰기와 안전장치

앱이 설정할 것은 없다. 요청이 WebView를 거치지 않으므로 CSP가 관여하지 않고, 부를 수 있는 주소의 목록도 두지 않는다. Flutter와 React Native의 앱이 서버를 부르는 방식과 같다.

**대신 잃는 것이 있다.** 지금은 앱 안에서 나쁜 스크립트가 실행돼도(예: 오염된 npm 패키지) CSP의 `connect-src`가 다른 서버와의 통신을 막는다. 이 기능이 생기면 그 스크립트도 모든 HTTPS 서버를 부를 수 있다. 앱의 코드를 믿는다는 전제이며, 앱의 CSP는 외부 스크립트 로딩을 계속 막는다.

설정 대신 프레임워크가 항상 지키는 것은 다음과 같다.

- **앱 자신의 페이지만 부를 수 있다.** 명령의 권한은 앱의 로컬 페이지에만 준다. 지금 생성하는 권한 파일도 모두 그렇다. 외부 페이지를 iframe으로 여는 앱이 있으므로 이것이 가장 중요하다.
- **릴리스 앱은 HTTPS만 부른다.** 리다이렉트로 HTTP로 옮겨 가는 것도 막는다. Rust의 요청에는 Android의 [평문 통신 차단](Urivf/sdk/tooling/cli/templates/platforms/android/app/build.gradle.kts#L20)이 걸리지 않으므로 Rust에서 직접 검사한다. 개발 실행에서는 로컬 서버를 쓰도록 HTTP도 허용한다.
- **인증서 검사를 끌 수 없다.**

Tauri 2.13과 wry 0.58의 소스에서 외부 iframe을 막는 장치를 확인했다.

| 장치 | 확인한 것 |
| --- | --- |
| 호출 키 | 모든 IPC 호출에 실행마다 새로 만드는 키가 필요하다. 이 키는 메인 프레임에만 넣는다. 단, wry 문서에 따르면 **Windows에서는 iframe에도 들어간다.** |
| 출처 검사 | Windows와 Android는 메시지를 보낸 문서의 출처를 보고, 외부 출처면 권한을 주지 않는다. Linux는 메인 페이지의 주소를 보므로 호출 키에 의존한다. |

플랫폼마다 하나만 남는 경우가 있으므로, 소스만 믿지 않고 w9.1에서 실제 iframe으로 시험한다.

## 3. 빌드에서 나누기

프런트엔드는 이미 `web`과 `native`로 따로 빌드되고, [Vite 플러그인](Urivf/sdk/tooling/vite/src/config.mjs#L300)이 대상에 따라 다른 백엔드를 연결한다. 같은 자리에서 `@urivf/sdk/fetch`를 고른다.

- 패키지의 기본 구현은 브라우저 `fetch`를 부르는 한 줄이다. Vite를 거치지 않는 Node 시험에서도 동작한다.
- 네이티브 빌드에서만 플러그인이 Tauri 구현으로 바꾼다. Vite의 기본 해석이 일반 플러그인보다 먼저 돌기 때문에, 먼저 실행되는 `verifyModules`에서 고른다. 웹 번들에는 네이티브 코드가 들어가지 않는다.
- 개발 서버와 릴리스 모두 같은 구현을 고르는 것을 [시험](Urivf/sdk/tooling/vite/tests/fetch-module.test.mjs)으로 확인한다.
- 새 진입점은 `Urivf/sdk/public-entries.json`에 넣는다. `package.json`의 `exports`는 빌드가 만든다.

## 4. Rust 쪽

`tauri-plugin-urivf-platform`에 명령 세 개를 둔다. `Image.network`도 이 경로를 쓰므로 모든 네이티브 앱에 항상 넣는다. 앱마다 커지는 크기는 [위의 표](#앱-크기)에 있다.

| 명령 | 하는 일 |
| --- | --- |
| `fetch_send` | JavaScript가 만든 요청 번호, 방법, 주소, 헤더, 본문을 받아 상태와 헤더를 돌려준다. |
| `fetch_read` | 다음 본문 조각을 바이너리로 돌려준다. 작은 조각은 최대 512 KiB까지 모은다. 빈 응답이 끝을 뜻한다. |
| `fetch_cancel` | 요청 번호로 멈춘다. 응답 헤더가 오기 전에도 쓸 수 있다. |

- `reqwest::Client` 하나를 앱 전체에서 함께 써서 연결을 재사용한다. HTTP/2, gzip, brotli를 켠다.
- 창이 닫히거나 페이지를 다시 불러오면 그 WebView의 요청을 모두 멈춘다.
- 한 WebView가 동시에 여는 요청은 32개까지다. 넘으면 차례를 기다린다.
- Android에서는 요청 본문을 Base64로 담아 보낸다. 숫자 배열이면 약 3.6배로 커지지만 Base64는 약 1.3배다.
- `reqwest`는 Tauri와 같은 0.13을 쓰고, TLS는 `rustls`에 운영체제의 인증서 저장소를 쓰는 방식으로 한다.
- Cargo 의존성이 늘어나므로 샘플 세 개의 `backend/locks/native/Cargo.lock`도 `urivf prepare --update-lock`으로 함께 갱신한다.

### Android의 HTTPS: 시스템 인증서 폴더를 읽는다

Android에서는 Flutter와 같은 방법을 쓴다. [Dart의 구현](https://github.com/dart-lang/sdk/blob/main/runtime/bin/security_context_linux.cc)처럼 기기의 인증서 폴더를 읽어 `reqwest`의 `tls_certs_only`에 넘긴다. Kotlin 코드, JVM 초기화, ProGuard 규칙이 필요 없다. 다른 플랫폼은 `reqwest`의 기본 방식인 `rustls-platform-verifier`를 그대로 쓴다.

| Android 버전 | 읽는 폴더 |
| --- | --- |
| 14 이상 | `/apex/com.android.conscrypt/cacerts`. 없거나 비어 있으면 아래 폴더 |
| 13 이하 | `/system/etc/security/cacerts` |

이 방식의 Rust 코드를 작은 실행 파일로 만들어 Android 13 x86_64 에뮬레이터에서 돌렸다.

| 시험한 주소 | 결과 |
| --- | --- |
| example.com, Let's Encrypt, Google, GitHub와 GitHub API, jsDelivr, Unsplash, pub.dev, 네이버, 카카오 | 10곳 모두 HTTP/2로 통과 |
| 만료, 이름 불일치, 자체 서명, 모르는 발급자, 중간 인증서 누락, TLS 1.1, `http://` | 모두 거부 |
| 인증서 125개 읽기 | 1~2 ms |

**`rustls-platform-verifier`를 Android에서 쓰지 않는 이유.** 처음 안은 이 크레이트였다. 앱에 Kotlin 구성 요소를 넣고 JVM으로 초기화해야 하는 데다, 최신 0.7.1도 인증서가 폐기됐는지 온라인으로 조회한다. Google, Let's Encrypt, Unsplash의 인증서에는 OCSP 주소가 없고 `http://`로 받는 CRL만 있다. 릴리스 앱은 평문 통신을 막으므로 정상 사이트를 거부할 수 있다. 소스를 읽고 판단한 것이고 앱에서 재현하지는 않았다.

암호화 구현은 Tauri의 선택과 같은 `ring`을 쓴다. `rustls` 0.23.49는 양자 내성 알고리즘이 없다는 이유로 `ring`에 사용 중단 경고를 낸다. `aws-lc-rs`와 [비교한 결과](#앱-크기) `ring`을 유지한다.

## 5. Image.network 연결

[loadNetwork](Urivf/sdk/src/backends/browser/services.ts#L636)가 `fetch` 구현을 받게 한다. 응답을 읽는 [크기 제한과 진행률](Urivf/sdk/src/runtime/image-loading.ts#L89)은 그대로 쓴다.

- 네이티브에서는 외부 이미지를 항상 Rust로 받는다. 앱이 고칠 것은 없다.
- CSP에 이미지 주소를 직접 추가해 쓰던 앱도 이 경로로 바뀐다. 그 설정은 지워도 된다. WebView의 HTTP 캐시를 쓰지 않게 되므로 앱을 다시 켜면 이미지를 다시 받는다.
- 앱에 포함된 이미지와 웹 빌드는 바뀌지 않는다.

## 6. 한계

- **iframe은 해결되지 않는다.** 페이지를 통째로 보여 주는 일은 WebView가 해야 한다. 막힌 iframe 안내가 계속 필요하다.
- **HTML의 `<img>`, `<video>`, `<script>`는 그대로 막힌다.** 이미지는 이 API로 받은 바이트를 `blob:`으로 넘기면 된다. `<link>`로 거는 웹 글꼴도 WebView가 직접 받으므로 [webFontOrigins](Urivf/sdk/src/runtime/config.ts#L534)가 계속 필요하다.
- **웹에서는 서버의 CORS 허용이 여전히 필요하다.** 네이티브에서만 시험하면 웹에서 깨지는 것을 놓친다. README에 적는다.
- **WebView와 쿠키, 캐시를 공유하지 않는다.** iframe이나 WebView에서 로그인한 상태가 이어지지 않는다.
- **개발자 도구의 네트워크 탭에 나오지 않는다.** 디버그 빌드에서 요청을 볼 방법은 필요해지면 만든다.
- **Android에서는 사용자가 직접 설치한 인증서를 믿지 않는다.** 시스템 폴더에 없기 때문이다. Android 7 이상의 앱 기본값과 같다. 회사 내부 인증서나 디버깅 프록시를 쓰는 앱은 걸린다.
- **Android에서는 인증서가 폐기됐는지 확인하지 않는다.** 읽어 본 Dart 구현에도 폐기 검사가 없다.
- **Android에서는 중간 인증서를 빠뜨린 서버를 거부한다.** 브라우저에서는 열리던 서버가 막힐 수 있다. 서버 설정을 고쳐야 한다.
- **워커에서는 쓸 수 없다.** Tauri IPC가 메인 스레드에만 있다.
- **Android에서는 파일이 아닌 본문을 16 MiB까지 보낸다.** 본문이 문자열로 바뀌어 메인 스레드를 막기 때문이다. 큰 데이터는 `files`로 고른 파일을 `body`에 넣는다.
- **고른 파일은 `body`에 직접 넣을 때만 보낼 수 있다.** `FormData`에는 넣을 수 없고, 서버가 307이나 308로 다른 주소를 알려 주면 실패한다.

## 하지 않을 것

| 후보 | 이유 |
| --- | --- |
| 부를 주소의 목록(`fetchOrigins`)을 요구하기 | 처음 안이었다. 앱마다 설정이 늘고, 피드나 링크 미리보기처럼 주소를 미리 알 수 없는 앱은 쓸 수 없다. 범위를 좁히고 싶은 앱이 생기면 선택 설정으로 추가한다. 없으면 모두 허용하므로 기존 앱이 깨지지 않는다. |
| 쿠키 자동 저장 | 저장 위치, 만료, 로그아웃 때 지우기, 창 사이의 공유까지 프레임워크가 맡게 된다. 필요한 앱은 이 API 위에 만들 수 있다. |
| 전역 `fetch` 바꾸기 | Tauri IPC와 SDK 내부가 쓴다. 외부 라이브러리의 동작도 모르는 사이에 바뀐다. |
| CSP의 `connect-src`만 열기 | 서버가 CORS를 허용하면 이것으로 충분하고, 지금도 앱 설정으로 할 수 있다. CORS를 허용하지 않는 서버와 이미지는 해결하지 못한다. |
| 격리 끄기 | `SharedArrayBuffer`를 잃고, CORS와 CSP는 그대로 남는다. |
| 앱 안에 로컬 프록시 서버 두기 | 기기의 다른 앱이 접근할 수 있는 포트가 생긴다. |
| `XMLHttpRequest`, `WebSocket`, `EventSource` | 범위가 다르다. 쓰는 앱이 생기면 따로 검토한다. |
| 인증서 검사 끄기 옵션 | 릴리스에 남기 쉽다. 사설 인증서가 필요한 앱이 생기면 그 인증서만 추가로 믿는 설정을 검토한다. |

## 순서와 완료 기준

| 순서 | 작업 | 끝났다고 보는 조건 |
| --- | --- | --- |
| w9.0 | Android HTTPS 확인. GET 하나만 보내는 최소 구현 | 아래 목록 |
| w9.1 | 공개 API, 빌드 분기, 안전장치, Rust 명령 | 아래 시험이 통과하고, 아무 설정도 하지 않은 앱이 Windows와 Android 에뮬레이터에서 외부 서버의 응답을 읽는다. |
| w9.2 | `NetworkImage` 연결 | CORS와 CORP 헤더가 없는 이미지가 격리된 네이티브 앱에 설정 없이 나온다. Testbed 3의 Image URL 예제로 확인한다. Android는 격리를 지원하는 WebView가 있는 에뮬레이터를 쓴다. |
| w9.3 | 큰 파일 올리기 | 선택한 파일을 JavaScript를 거치지 않고 Rust가 직접 읽어 보낸다. |

Android 시험은 갤럭시 대신 에뮬레이터에서 한다. 이미지에 들어 있는 WebView는 격리를 지원하지 않으므로, 격리가 필요한 시험은 [더 새 WebView를 설치해서](#구현하면서-찾은-것) 한다.

**w9.0 확인**

- [x] Android 13에서 정상 인증서는 통과하고 잘못된 인증서는 거부한다. 앱이 아니라 `adb shell`로 돌린 실행 파일에서 확인했다.
- [x] Android 14 이상에서 `/apex` 폴더를 읽어 같은 결과가 나온다. Android 16과 17.2에서 확인했다.
- [x] 릴리스로 빌드한 앱 안에서도 같은 결과가 나온다.
- [x] 앱 크기의 증가량을 [적는다](#앱-크기).

**w9.1 시험**

- [x] 웹 번들에 Tauri 구현이 없고, 네이티브 번들은 개발 서버와 릴리스 모두에서 Tauri 구현을 쓴다.
- [x] CORS 헤더가 없는 서버의 응답을 읽는다. 상태, 헤더, 마지막 주소, `clone()`이 맞다.
- [x] `platformViews`의 외부 iframe에서는 이 명령을 부를 수 없다. Windows에서는 iframe이 호출 키를 읽은 경우까지 시험한다. Windows는 권한 오류로 거부하고, Android에서는 호출이 실행되지 않는다.
- [x] 릴리스 앱은 `http://` 주소와, HTTPS 서버가 HTTP로 보내는 리다이렉트를 거부한다. 거부한 서버에는 요청이 가지 않는다.
- [x] `Set-Cookie`를 여러 개 읽고, 앱이 적은 `Cookie`를 보낸다. 앱이 적지 않으면 같은 서버에도 쿠키가 가지 않는다. 다른 서버로 리다이렉트될 때도 가지 않는다.
- [x] 연결 중과 본문 수신 중에 취소하면 서버 쪽 연결도 닫힌다. 페이지를 다시 불러와도 같다.
- [x] 앱이 본문을 읽지 않으면 큰 응답도 메모리에 쌓이지 않는다. 600 MiB 응답을 읽지 않고 두면 서버에서 4 MiB(Windows)나 8 MiB(Android)만 나간다.
- [x] 같은 서버에 이어서 보낸 요청이 연결을 재사용한다.

**w9.3 시험**

- [x] 파일 선택 창에서 고른 300 MiB 파일의 크기와 SHA-256이 서버에서 같다. 앱 프로세스(WebView 프로세스 제외)의 메모리 최댓값은 Windows에서 86 MiB, Android에서 254 MiB였다.
- [x] 보내는 중에 취소하면 `signal.reason`으로 실패하고, 그 뒤에도 파일을 다시 읽을 수 있다.

Windows와 Android 외의 플랫폼은 빌드 환경이 준비되면 같은 시험으로 확인한다. 그 전까지 README에 확인하지 않았다고 적는다.

## 정한 것

1. **릴리스 앱의 HTTP는 막아 둔다.** 공유기나 NAS처럼 인증서가 없는 기기를 부르는 앱이 생기면, 앱이 직접 켜는 설정을 추가한다.
2. **동시 요청은 32개, 조각은 최대 512 KiB다.** 64개로 늘려도 약 20%만 빨라진다. 1 MiB는 Windows에서 이득이 없었다.
3. **Android에서 파일이 아닌 본문은 16 MiB까지다.** 이 크기에서 화면이 0.68초 멈췄고, 두 배로 키우면 1초를 넘는다.
