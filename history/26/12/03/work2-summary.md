# Urivf 공통 Rust·TypeScript 바인딩 확대

원문 `work2.md` · 2026-12-03 작성·완료 (KST) · 구현 비교 기준 `34d790a` · 원문 조회 `git show 2fac5c38:work2.md`

## 구현

- Demo와 Testbed 2의 `app.example`을 공통 생성기로 이관했다. 두 앱은 같은 Rust 선언에서 Web Wasm과 Tauri용 등록 코드와 클라이언트를 만든다. 기존 명령 이름과 계산식 `2 × 입력 + 1`, Rust 오버플로 오류 `invalid-arguments`를 유지했다.
- 바인딩 생성기가 이름 있는 Rust 구조체와 값 없는 열거형을 읽어 TS 타입, JS 입력·결과 검사, Rust 등록 검사를 생성한다. 별도 모듈의 타입과 중첩 필드, Serde `rename_all`·개별 `rename`, JS 안전 정수·유한 실수 규칙을 반영한다. [바인딩 생성기](../../../../Urivf/sdk/bindings/generate.mjs) · [회귀 검사](../../../../Urivf/sdk/bindings/bindings.test.mjs)
- 첫 SDK 내장 명령인 `clipboard_policy`는 기존 공통 Rust 정책과 플랫폼별 진입점을 쓴다. 앱 Wasm과 SDK 기본 Wasm이 같은 생성 클라이언트 규약을 사용한다. Tauri 내장 호출은 SDK가 등록하며 앱·패키지 명령에는 창별 `commands` 허용 목록을 적용한다. 정책 조회와 실제 읽기·쓰기는 각각 기존 권한을 따른다. 이관 뒤 해당 Specta 메서드를 제거하고 기존 Wasm JSON과 Tauri IPC 계약을 이어 썼다. [공통 Rust 정책](../../../../Urivf/platform/core/src/lib.rs) · [브라우저 클립보드 서비스](../../../../Urivf/sdk/src/backends/browser/clipboard.ts)

## 당시 검증

| 범위 | 기록 |
| --- | --- |
| 생성기와 정책 | Node 바인딩 검사, `urivf-platform-core`의 정책·값 범위 검사, SDK 빌드와 생성물 일치 검사, 두 샘플 타입 검사를 통과했다. 설치된 CLI는 필드 변경 전 생성물을 담은 패키지의 `bindings/index.js` 불일치를 발견해 빌드를 중단했다. |
| 정수 경계 | Rust `i64` 양 끝의 계산 오버플로는 `invalid-arguments`였다. JS 안전 정수 범위를 넘는 입력은 생성 클라이언트에서 `RangeError`, 문자열 IPC에서 `invalid-arguments`였고, 안전 범위를 벗어난 계산 결과는 `invalid-result`였다. |
| Web | 설치 SDK의 기본 Wasm과 두 샘플의 앱 Wasm을 Edge에서 확인했다. 클립보드 사전 판단은 읽기 API 부재, 권한 거부, 브라우저 허용, 모바일 사용자 동작 필요 조건에서 각각 `unsupported`, `permission-denied`, `read`, `permission-required`였다. |
| Windows x64 | 설치 SDK 소비 앱의 EXE·NSIS와 WebView2 실행을 확인했다. 허용 창의 `app.example(10)`은 `21`이었다. `commands: []`이고 클립보드 권한이 없는 창도 내장 정책을 조회했으며 앱 명령, 읽기, 쓰기는 거부됐다. 앱에 등록한 동명 명령은 앱 결과를 반환했고 내장 클라이언트는 계속 SDK 정책 객체를 받았다. |
| 샘플 실행 | Demo의 Web·Windows 빌드 ID는 `ec01ba251d42…`, `175ada65fccf…`, Testbed 2는 `84d20e0c12a1…`, `4ad1b9a30b08…`다. 두 샘플 모두 생성 클라이언트와 문자열 IPC가 입력 `10`에 `21`을 반환했다. |

## 후속 이관 후보

일반 요청은 네이티브 전용 `preferred_locales`부터 검토한다. `describe`에는 빌드 ID와 Serde `flatten`·필드 생략, 시스템 UI와 저장소에는 태그가 붙은 요청 또는 동적 JSON 지원이 필요하다. 구독은 시작·이벤트 타입을 공유하고 어댑터가 채널과 취소를 맡는다. 바이너리는 파일 범위 요청부터 다루며 창별 핸들과 바이트 응답을 보존한다. 플랫폼 뷰는 생성·갱신·제거 요청 타입부터 공유하고 세션 수명과 프레임 전송은 호스트가 맡는다.
