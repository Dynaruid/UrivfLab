# Urivf WebView·CanvasKit 제품 경로 정리

원문 `work.md` · 2026-12-02 작성·완료, 12-03 갱신 (KST) · 분석 기준 `108de1c` · 원문 조회 `git show 2fac5c38:work.md`

## 정리한 제품 경로

- Web과 Tauri WebView의 화면·문단은 CanvasKit을 사용한다. 문단을 그린 레이아웃에서 UTF-16 범위 상자와 히트 위치를 조회한다. 일반 입력과 한글 조합, 접근성은 SDK의 브라우저 편집 서비스와 DOM 접근성 트리에서 Core로 연결한다. [WebView 진입점](../../../../Urivf/sdk/src/frontend/dom/application.ts) · [CanvasKit 문단 구현](../../../../Urivf/engine/skia-web/src/library.ts)
- 네이티브 플랫폼 뷰는 Win32 EDIT, Android EditText, GTK, Apple 시스템 편집기를 사용한다. 플랫폼 뷰 위의 도형은 Tauri 호스트가 타깃에 맞게 연결한 CPU Skia 전경에서 그린다. [전경 크레이트](../../../../packages/skia-foreground/urivf/Cargo.toml)
- 기준 트리의 자체 C++ 26개 중 5개는 앞선 작업에서 정리했다. 이번에는 실제 빌드·호출 경로를 추적해 나머지 21개를 제거했다. Windows 상호운용 11개, 네이티브 문단 질의 2개, Vulkan·Graphite 8개다. 구형 Android 입력 Java 2개와 투영 항목, Vulkan 전용 모듈·Graphite 조사 명령과 호출자가 없는 Core·SDK 변환기 2개도 후속 정리했다. [파일별 호출자와 대응 경로](../../../../Urivf/engine/coverage.md)
- CLI 템플릿에 들어 있던 독립 Rust 검사 크레이트 23개 파일을 라이선스와 함께 SDK 배포 밖으로 옮겼다. 당시 Testbed 3에 새 CLI를 설치해 공급본을 비교했다. 독립 크레이트와 정밀 트랙패드 프로브는 12월 3일 후속 정리에서 제거했다. [SDK 공급과 독립 도구](../../../../Urivf/engine/coverage.md#sdk-공급과-독립-도구)

## 당시 검증

| 범위 | 기록 |
| --- | --- |
| 정리 후 제품 경로 | 제거한 파일로 이어지는 활성 빌드·패키지 경로를 검사했다. 새 CLI로 Testbed 3 Web·Windows를 빌드해 실행했고, CanvasKit 문단 재조판·해제, frame wire와 시맨틱스 게시를 확인했다. Android·Linux·macOS·iOS는 이 정리 단계에서 호스트 생성과 전경 의존성 연결까지 확인했다. |
| 앞선 Web·Windows 실행 | Web은 PWA의 `/`와 `/demo/`에서 Wasm이 기동했다. Windows는 EXE·NSIS를 빌드했고 실제 HWND에서 65,536 UTF-16 단위의 한글·이모지 입력과 변경 통지, 초과·NUL 거부 및 원래 값 보존을 확인했다. |
| 앞선 Android·Linux 실행 | Galaxy S25 ARM64와 x64 에뮬레이터의 Debug APK에서 EditText·키보드·모달·복원과 이전 소유자 해제를 확인했다. WSL Ubuntu x64의 ELF·DEB와 X11/Xvfb에서는 GTK 편집기의 크기 변경, 해제, 재생성을 확인했다. |
| 앞선 패키지·계약 검사 | 설치본의 검사 크레이트 23개 파일 해시, 선택 기능을 켠 Rust 테스트 13개, Windows 전경 테스트 4개를 확인했다. 앞선 Windows·Android·Linux 공통 프런트엔드 빌드 ID는 `2b684f9ae36c…`, Web은 `0fd360e7650d…`이다. |
| Apple | macOS·iOS 빌드·실기기 표시와 해제는 당시 `PARTIAL`로 기록했다. 12월 3일의 Apple 앱 확인은 [플랫폼 폴더와 SDK 호스트 개편](../03/work3-summary.md#당시-검증)에 있다. |

정리 시점의 설치본, 빌드 ID와 타깃별 상세 결과는 엔진 대응표에 있다. [정리 후 검증](../../../../Urivf/engine/coverage.md#정리-후-검증-2026-12-02)
