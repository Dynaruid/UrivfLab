# Urivf 다음 버전 계획과 1차 구현

원문 `plan.md` · 2026-12-09 작성·구현, 23:39 중간 마무리 (KST) · **PAUSED / PARTIAL — 2·5번 통과, 1·3·4·6번은 인수 조건 남음** · 원문 조회 `git show 9ee14bd:plan.md`

## 계획

기준은 UrivfLab `121dd08`, Core 0.17.0, SDK 0.21.0이다. Flutter stable 3.50.2(Dart 3.14.2)를 위젯 시험·프레임 처리의 기준으로, Tauri 2.13.0을 호스트 기능·배포의 기준으로 삼아 다음 버전의 우선순위를 정했다. Android 측정·인수는 기존 Pixel 5 AVD를 쓰기로 했다.

| 우선순위 | 작업 | 채택 기준 |
| --- | --- | --- |
| P0 | 1. 레이아웃 왕복과 프레임 진단 | Testbed 3 3열↔6열 폭 변경 8회의 layout p95를 Web·Android에서 각각 20% 이상 감소, 타일 좌표·접근성 순서 일치. S25 Elevation 드래그 합성 FPS 중앙값 ≥100, 재측정 없는 프레임 왕복 p95 ≤1회 유지 |
| P0 | 2. 첫 화면 자산과 지연 로딩 | 이미지 100개를 선언한 생성 앱에서 첫 화면에 쓰지 않는 이미지의 SDK 선행 읽기 0건, 다른 화면은 첫 사용 시 표시. 64개 자산 제한 해소 |
| P0 | 3. 호스트·프런트엔드 의존성 갱신 | Tauri 2.12 → 2.13, React 19.2.0 → 19.3.1, Vite 8.3.8 → 8.4.2, wasm-bindgen 0.2.128 → 0.2.130, Specta rc 갱신. 버전 원본을 도구용 계약 패키지에 두고 선언·잠금 파일 일치 검사 |
| P1 | 4. 공개 위젯 테스트 도구와 Android 예측 뒤로 가기 | 저장소 내부 import 없는 테스트. 실제 Android에서 반쯤 밀고 취소하면 route·입력값·포커스 유지, 완료하면 1회 pop |
| P1 | 5. 외부 Tauri 플러그인 등록과 파일 내보내기 | 독립 앱에서 일반 CLI로 빌드해 Windows 저장·취소·보조 창 권한 거부, 패키지 제거 시 등록·권한 제거. Web은 다운로드 |
| P1 | 6. 플랫폼 뷰 정렬과 접근성 인수 | S25·에뮬레이터의 편집기 위치 오차, TalkBack·VoiceOver 실제 발화, iPhone 한글 조합 |

CanvasKit 0.42.0과 TypeScript 6.0.2 / 네이티브 tsc 7.0.2는 유지하고, 선택형 Skia 전경(skia-safe 0.158.0)과 Node 26은 별도 후보로 남겼다.

## 결과

Android Release 계측본은 WebView 디버깅을 켜서 측정했다.

| 항목 | 구현과 확인 | 남은 조건 |
| --- | --- | --- |
| 1. 레이아웃·진단 | 뷰·프레임별 layout 대기, Taffy 요청·응답 크기, 결과 반영, paint·제출을 공개 프레임 버퍼로 수집했다. 제목 크기와 같은 폭·정책을 가진 형제의 텍스트 측정 순서를 재사용했다. 3열·6열 타일 좌표와 Android 시맨틱 순서는 기존 경로와 일치했다. [관측자 계약](../../../../Urivf/src/framework/widgets/app-diagnostics-data.ts) | **20% 감소 기준 미달.** 기준 `ed31daa`(Web `6d5f3691…`, Android `b2840aa2…`)와 후보(Web `236ec1fa…`)의 빌드 부하 없는 A/B가 남았다. [work2](../10/work2-summary.md)로 이어졌다. |
| 2. 시작 자산 | 이미지 100개·폰트 1개 앱에서 Web·Android Release 냉간 시작 각 5회 동안 이미지 선행 요청 0건. 초기 폰트 503 뒤 새로 고침 복구, 지연 이미지 503 뒤 재시도, PWA 사전 캐시 100건과 오프라인 표시를 확인했다. [이미지 매니페스트](../../../../Urivf/sdk/src/runtime/image-loading.ts) | 통과 |
| 3. 의존성 공급 | 후보 버전 적용, 생성기·잠금 파일 일치 검사 추가. 기존 Cupertino 앱에서 위젯 변경·소켓 재연결 뒤 상태 유지와 Vite 재시작 시 이전 세션 해제를 확인했다. Windows 배포에서 전역 `wasm-bindgen` 의존을 없애고, 빌드 폴더 이동이 잠기면 원래 산출물이 복구된 경우에만 재시도하게 했다. 실행 파일·NSIS 설치 프로그램 생성과 창 실행을 확인했다. | Apple 링크, 설치 프로그램 실행, 최신 트리의 Windows 재배포 미확인 |
| 4. 위젯 테스트·뒤로 가기 | [`@urivf/widget-test`](../../../../packages/widget-test/README.md)로 생성 앱의 팝업, Cupertino 시트, Material 페이지 테스트 통과. API 37 에뮬레이터에서 `start → progress → cancel`은 화면 유지, `commit`은 한 단계 복귀. 편집기 모달의 첫 Back은 IME를 닫았다. [Android 어댑터](../../../../Urivf/sdk/src/backends/tauri-android-back.ts) | 선택 메뉴가 열린 상태의 가장자리 제스처가 모달까지 닫는 문제를 재현했다. 시작 시점의 메뉴 처리권을 유지하는 Kotlin은 Release 컴파일까지만 통과했고, APK 반영·재검증과 S25 OS 진행 이벤트가 남았다. |
| 5. 외부 플러그인·내보내기 | [`@urivf/file-export`](../../../../packages/file-export/README.md)를 일반 CLI로 빌드했다. Windows 저장 파일과 Web 다운로드가 원본 13바이트와 일치, 취소 시 파일 미생성, 보조 창 권한 거부, 패키지 제거 후 Cargo 등록·창 권한 제거를 확인했다. | 통과 |
| 6. 플랫폼 뷰·접근성 | Android UI에서 적용한 배치만 확정하고 ACK보다 먼저 온 터치는 그 프레임 위치로 검증한다. API 37 WebView 재연결을 보완했다. S25와 API 33에서 탭 1회 전달과 IME 표시를 확인했다. TalkBack 17에서 모달을 닫으면 포커스가 `Open modal`이 아닌 WebView 전체로 돌아가는 것을 확인하고 DOM 포커스 복원을 추가했다. Chromium 회귀는 통과했지만 실제 Testbed 3 Web에서는 활성 요소가 `body`에 남았다. [DOM 입력·semantics](../../../../Urivf/sdk/src/backends/browser/interaction.ts) | 모달 표시 전 시맨틱 갱신과 시작 버튼 ID 수명 추적, TalkBack 재확인. macOS·iOS 링크, iPhone 한글 조합·회전·VoiceOver는 Apple 장비가 없어 미확인 |

### 수치

| 장면 | 비교 전 | 후보 |
| --- | --- | --- |
| Elevation 폭 변경 8회 layout p95, Chromium/Windows | `db3a1950…` 22.72 ms | `f3dfbfe0…` 26.71 ms (재측정 38.98, 30.17 ms) |
| 같은 장면, Android 17 API 37 x64 | 중간 빌드 `83868cc1…` 499.0 ms | `2c264983…` 1,017.6 ms (빌드 종료 뒤 368.9 ms). 첫 폭 변경 IPC 101회, 이후 후보는 매회 4회. 호스트 부하가 달라 판정 근거로 쓰지 않았다. |
| S25 ARM64 Release Elevation 드래그 | 12-06 115.56 FPS | `83868cc1…` 113.33 FPS, IPC p95 1회 |
| 독립 앱 첫 화면, Web Release | — | 첫 제출 중앙값 687.12 ms, 초기 자산 10,414,588 B, 브라우저 전송 24,188,599 B, 지연 이미지 표시 45.18 ms |
| 독립 앱 첫 화면, API 37 Release | — | 첫 제출 중앙값 2,426.20 ms, 지연 이미지 표시 120.90 ms |
| Interleaved layers 편집기 위치 오차 p95·최대 | — | S25 2.67·2.67, API 33·37 0.73·0.73 논리 px |

## 당시 검증

자동 회귀 102개가 통과했고 macOS 전용 iOS 유선 중계 테스트 1개는 Windows에서 건너뛰었다. Windows 배포 산출물의 실행 파일 SHA-256은 `f5fd79ce…`, 설치 프로그램은 `3ed2fd90…`이다. 변경분은 커밋 없이 작업 트리에 보존했고, Android 검증에는 임시 에뮬레이터 `emulator-5556`을 썼다.
