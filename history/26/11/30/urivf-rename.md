# UrivfLab 이름 변경

2026-11-30 KST

프로젝트 이름을 `NelyxLab`에서 `UrivfLab`으로, 프레임워크 이름을 `Nelyx`에서 **Urivf**로 바꿨다. **URIVF(유리브)**는 **Unified Rendering & Interactive View Framework**의 약자다. [한국어 README](../../../../README.ko.md) · [English README](../../../../README.md)

## 변경 범위

- 프레임워크 소스는 `Urivf/`로, 샘플 네 개는 `sample/urivf-*`로 옮겼다. 루트 npm 워크스페이스 이름은 `urivf-lab`이다.
- npm 패키지 범위, TypeScript 공개 API와 import, CLI와 앱 템플릿을 새 이름에 맞췄다. CLI는 `urivf`이고, 환경 변수와 생성 경로는 각각 `URIVF_*`와 `.urivf/`를 사용한다.
- Rust 크레이트, Tauri 플러그인과 권한, Android 소스 패키지와 앱 ID, 웹과 네이티브 간 메시지, PWA와 딥 링크를 함께 갱신했다.
- Skia 소스 패치와 바뀐 파일의 체크섬을 맞췄다. 현재 Web 빌드는 SHA-256으로 검증하는 기존 npm CanvasKit 배포물을 사용한다.

기존 날짜별 이력 79개와 저작권 고지를 보존했다. 동결된 변환 데이터와 Skia 출처 기록에는 당시 이름이 남아 있다. 모듈 인벤토리는 기록에 있는 코어 경로를 현재 경로로 연결한다. Demo의 프로젝트 링크는 현재 GitHub에 게시된 저장소를 가리킨다.

## 검증

- 루트에서 `npm ci`와 SDK 빌드에 성공했다. Core, Material, Cupertino, 도구 계약, Skia Web, SDK의 TypeScript 출력과 Rust/Wasm 공급본을 생성했다.
- 샘플 네 개의 npm 잠금 파일을 실제 공급본으로 갱신했다. 각 tarball의 SHA-256과 잠금 파일의 SHA-512를 확인했다. 새 `urivf` CLI로 독립 샘플을 만들어 npm 설치와 Web 빌드까지 확인했다.
- Demo의 Web/PWA를 빌드했다. Chrome으로 루트와 `/demo/`에서 렌더링과 Rust/Wasm 호출을 확인했다. 루트에서는 서비스 워커 알림, 파일 선택과 설정 저장도 확인했다.
- Demo의 Windows x64 Tauri 실행 파일과 NSIS 설치 파일에서 새 제품명과 체크섬을 확인했다. 실행 파일을 임시 프로필에서 열어 WebView2 제목, 내장 자산, Rust IPC, 시작 시점과 실행 중 딥 링크를 확인했다.
- CanvasKit, Web 프레임 와이어, 시맨틱스 검사 5개를 통과했다. WGSL 도구의 타입 검사와 Chrome WebGL2 픽셀 검사도 통과했다.
- CanvasKit 패치를 고정된 입력에 적용해 결과 파일 9개의 SHA-256을 확인했다. 네이티브 Skia 참조 패치를 보관된 원본에 적용해 33개 경로를 확인했다.
