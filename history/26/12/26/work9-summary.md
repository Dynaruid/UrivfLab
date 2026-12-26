# 네이티브 앱에서 CORS와 격리에 막히지 않는 fetch

원문 `work9.md` · 2026-12-26 작성·구현 (KST) · **w9.0~w9.3 완료. Windows와 Android 에뮬레이터 확인, iOS·macOS·Linux와 실제 Android 휴대폰 미실행** · 검토 기준 `c96e2c7` → 설계 `a67d679` → 구현 `1b8daa3` · 원문 조회 `git show 7d79d95:work9.md`

## 결정

`@urivf/sdk/fetch`를 추가했다. 웹 빌드는 브라우저의 `fetch`를 그대로 부르고, 네이티브 빌드는 Rust가 요청해 표준 `Response`로 돌려준다. `Image.network`도 네이티브에서는 이 경로를 쓴다. 사용법과 한계는 [SDK README](../../../../Urivf/sdk/README.ko.md#외부-서버와-통신)에 있다.

- **앱이 설정할 것은 없다.** CSP도 주소 목록도 요구하지 않는다. 대신 앱 안에서 실행된 나쁜 스크립트도 모든 HTTPS 서버를 부를 수 있다. 앱의 코드를 믿는다는 전제다.
- **프레임워크가 항상 지키는 것.** 명령은 앱 자신의 페이지만 부를 수 있다. 릴리스 앱은 HTTPS만 부르고 HTTP로 옮겨 가는 리다이렉트도 거부한다. 인증서 검사는 끌 수 없다.
- **쿠키는 앱이 직접 다룬다.** 저장하지도 자동으로 보내지도 않는다. 응답의 `Set-Cookie`를 읽고 요청에 `Cookie`를 적는다. 웹에서는 이 방법을 쓸 수 없어 `credentials: 'include'`를 쓴다.
- 전역 `fetch`는 바꾸지 않는다. Tauri IPC와 SDK 내부가 쓴다.
- `tauri-plugin-http`는 요청마다 클라이언트를 새로 만들고, `redirect`·`credentials`를 넘기지 않으며, 주소를 권한 파일에 적어야 해서 쓰지 않았다.

## 구현

- Rust 명령은 `fetch_send`, `fetch_read`, `fetch_cancel` 세 개다. `reqwest` 0.13 클라이언트 하나를 앱 전체가 함께 쓰고 HTTP/2, gzip, brotli를 켠다. 창을 닫거나 페이지를 다시 불러오면 요청을 멈춘다. [exchange.rs](../../../../Urivf/platform/tauri/exchange.rs)
- TLS는 `rustls`와 `ring`이다. `aws-lc-rs`는 작은 실행 파일 기준 Windows에서 0.89 MB, Android arm64에서 1.47 MB 더 커서 쓰지 않았다.
- Android는 Flutter처럼 시스템 인증서 폴더를 읽는다(14 이상 `/apex/com.android.conscrypt/cacerts`, 13 이하 `/system/etc/security/cacerts`). `rustls-platform-verifier`는 폐기 조회에 평문 HTTP가 필요해 릴리스 앱에서 정상 사이트를 거부할 수 있다고 판단했다. 소스를 읽고 내린 판단이며 재현하지는 않았다.
- 동시 요청은 32개, 응답 조각은 최대 512 KiB다. 64개로 늘려도 약 20%만 빨라지고 1 MiB 조각은 Windows에서 이득이 없었다.
- Android에서 파일이 아닌 본문은 16 MiB까지 보낸다. 이 크기에서 화면이 0.68초 멈췄고 32 MiB에서는 1.3초였다.

## 확인 결과

| 단계 | 결과 |
| --- | --- |
| w9.0 Android HTTPS | Android 13, 16, 17.2의 릴리스 앱이 정상 사이트 10곳을 읽고 만료, 이름 불일치, 자체 서명 등 잘못된 인증서를 모두 거부했다. |
| w9.1 API와 안전장치 | 설정하지 않은 새 앱이 Windows와 Android에서 CORS 헤더 없는 서버를 읽었다. 외부 iframe은 Windows에서 호출 키를 읽은 경우까지 명령을 부르지 못했다. 취소하면 서버 쪽 연결도 닫힌다. 읽지 않은 600 MiB 응답은 서버에서 4 MiB(Windows)나 8 MiB(Android)만 나갔다. |
| w9.2 이미지 | CORS와 CORP 헤더가 없는 이미지가 격리된 Windows와 Android 릴리스에 나왔다. Testbed 3의 Image URL 예제도 CSP 설정 없이 나온다. |
| w9.3 큰 파일 | 파일 선택 창에서 고른 300 MiB 파일을 Rust가 직접 읽어 보냈다. Windows 0.6초, Android 에뮬레이터 4.0초이고 서버의 SHA-256이 원본과 같다. |

| Testbed 3 릴리스 | 전 | 후 | 증가 |
| --- | ---: | ---: | --- |
| Windows 실행 파일 | 28,804,608 B | 32,785,408 B | 3,980,800 B (13.8%) |
| Windows 설치 파일 | 13,923,504 B | 15,133,340 B | 1,209,836 B (8.7%) |
| Android arm64 APK | 27,396,050 B | 32,779,610 B | 5,383,560 B (19.7%) |

자동 시험은 [native-fetch](../../../../Urivf/sdk/tests/native-fetch.test.mjs) 11개, [fetch-module](../../../../Urivf/sdk/tooling/vite/tests/fetch-module.test.mjs) 5개, [Rust](../../../../Urivf/platform/tauri/fetch_tests.rs) 9개를 더했다. Rust 시험은 `npm test`에 들어 있지 않아 따로 돌려야 한다.

## 구현하면서 찾은 것

- 휴대폰의 개발 실행에서는 Tauri도 `reqwest` 클라이언트를 만든다. `rustls`의 암호화 구현이 정해져 있지 않으면 시작하자마자 패닉이 나므로 플러그인이 시작할 때 `ring`을 등록한다.
- 설치된 Android 17과 17.2 이미지의 WebView 145와 149는 격리를 지원하지 않았다. 격리 시험은 Chromium 스냅샷의 WebView 162를 설치해 했다. 몇 버전부터 지원하는지는 찾지 않았다.
- 중간 인증서를 빠뜨린 서버는 Windows에서는 열리고 Android에서는 거부된다.

## 한계와 남은 항목

- iOS, macOS, Linux에서 같은 시험을 돌리지 않았다. iOS는 Rust 타입 검사만 통과했다. 실제 Android 휴대폰에서도 돌리지 않았다.
- iframe과 HTML의 `<img>`, `<video>`, `<script>`, `<link>` 웹 글꼴은 WebView가 직접 받으므로 그대로 막힌다. 워커에서는 쓸 수 없다. WebView와 쿠키·캐시를 공유하지 않고 개발자 도구의 네트워크 탭에도 나오지 않는다.
- Android에서는 사용자가 설치한 인증서를 믿지 않고 인증서 폐기도 확인하지 않는다.
- 고른 파일은 `body`에 직접 넣을 때만 보낼 수 있다. `FormData`에는 넣을 수 없고 307·308 리다이렉트에서는 실패한다.
- 인증서가 없는 기기를 HTTP로 부르는 앱이나 사설 인증서가 필요한 앱이 생기면 앱이 직접 켜는 설정을 검토한다.
