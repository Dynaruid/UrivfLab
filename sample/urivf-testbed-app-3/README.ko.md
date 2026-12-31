# Urivf Testbed 3

[English](README.md) | **한국어**

`DorotiLab/samples/DorotiTestbedApp`의 기본 Material 3 샘플을 Urivf 위젯으로 옮겼습니다. 처음 실행하면 **Components**에서 시작합니다. 너비가 1000 논리 픽셀을 넘으면 탐색 레일과 따로 스크롤할 수 있는 두 열의 갤러리가 나타납니다. 1500을 넘으면 레일이 확장됩니다. 9개 시드 색상이나 앱에 포함된 6개 이미지로 테마를 바꿀 수 있습니다.

**Settings** 탭에서 현재 창의 실행 환경을 확인할 수 있습니다. **Native runtime**(브라우저에서는 **Web runtime**)에는 호스트, 운영체제, 웹 엔진, 아키텍처, Urivf 백엔드가 표시됩니다. 네이티브 앱은 운영체제 버전, 웹 엔진 버전, 아키텍처를 Rust 호스트에서 읽습니다. 브라우저에서는 브라우저가 아키텍처를 알려 주지 않으면 `Not reported`로 나옵니다. **Isolation**에는 교차 출처 격리 상태, 보안 컨텍스트 여부, `SharedArrayBuffer` 사용 가능 여부가 표시됩니다. **Rendering**에는 요청한 렌더러와 실제 렌더러, 요청한 모드와 실제 모드, 렌더러가 알려 주는 GPU, 활성 워커의 격리 상태가 표시됩니다. 웹에서는 주소에 `?renderMode=direct`를 붙여 메인 스레드에서 그린 결과와 비교할 수 있습니다. 이 앱은 네 렌더 프로필을 모두 빌드에 넣으므로 `?profile=palettev-webgpu&renderMode=direct`나 `?profile=palettev-webgl2&renderMode=direct`로 같은 빌드를 [palettev 렌더러](../../Urivf/engine/palettev-web/README.ko.md)로, `?profile=graphite-webgpu&renderMode=direct`로 [Graphite 렌더러](../../Urivf/engine/graphite-web/README.ko.md)로 열 수 있습니다.

웹과 Tauri 패키지는 문서와 워커에 격리 헤더를 적용합니다. Android 패키지는 번들 앱 출처에 WebView의 격리 API도 허용합니다. 렌더 모드의 기본값은 `auto`이고 메인 스레드에서 그립니다. **SharedArrayBuffer**는 버퍼를 복제한 뒤 같은 메모리를 읽을 수 있는지 검사합니다. **Active mode**에는 `direct`가 표시됩니다. 주소에 `?renderMode=worker-shared`를 붙여 Ganesh 렌더러를 열고 워커와의 왕복까지 성공하면 `worker-shared`가 표시됩니다.

**CanvasKit memory (app)**는 실행 중인 엔진의 힙을 표시합니다. 공유 Wasm 메모리를 사용하면 `shared`, 전용 Wasm 메모리를 사용하면 `compatible`이며, 두 경우 모두 `direct`로 그릴 수 있습니다.

Texture는 Canvas에 실시간 프레임을 표시합니다. 카메라와 WebCodecs는 호스트에서 지원하고 필요한 권한을 허용할 때 사용할 수 있습니다. macOS와 지원되는 Windows 11 Tauri 창에서는 **Acrylic window**로 창 뒤의 흐림 효과를 켜고 끌 수 있습니다.

**Document**는 좁은 열에 짧은 문단과 긴 문단을 표시합니다. [문서 화면 코드](src/document-viewer.ts)

## Platform views

**Platform views**에서 호스트 버튼과 편집기 위에 Urivf 레이어를 겹쳐 볼 수 있습니다. **Next overlap case**로 전체 가림, 레이어 교차 배치, 포인터 통과, 순서 반전, 편집기 이동 등 10개 사례를 전환합니다. **Dispose controls**와 **Create controls**로 컨트롤을 제거하고 다시 생성합니다. **Open modal**과 **Urivf IME / native focus return** 입력란에서 포커스와 키보드 동작을 확인할 수 있습니다. 좁은 창에서는 장면을 가로로 스크롤할 수 있습니다.

**Platform views**의 첫 장면은 패널 아래 체크무늬와 편집기 글자를 흐립니다. **Disable backdrop blur**와 **Enable backdrop blur**로 같은 위치에서 비교할 수 있습니다. 웹은 DOM 컨트롤 위에 HTML 요소의 `backdrop-filter`를 사용합니다. Windows Tauri에서는 패널 안에서 Win32 편집기의 아래쪽 경계도 체크무늬와 함께 흐려집니다. macOS와 iOS에서는 패널 아래 편집기 배경과 바깥 체크무늬가 경계를 가로질러 함께 흐려집니다. **Blur strength** 슬라이더로 강도를 0~100% 사이에서 조절할 수 있습니다. 하드웨어 가속을 사용하는 Android 12 이상에서는 패널 아래의 실제 편집기와 체크무늬를 함께 흐립니다. Linux Tauri도 GTK 편집기와 체크무늬를 함께 합성한 뒤 블러를 적용합니다. 이전 Android 버전에서는 편집기에 틴트를 적용합니다. [장면 코드](src/platform-views-gallery.ts)

**Open editor and iframe demo**에서 기존 `+` 오버레이, 블러 전환, 순서 변경, 모달을 시험할 수 있습니다. Web의 `platformFrame` 쿼리 매개변수는 검증 가능한 준비 메시지를 보내는 HTTP(S) 문서를 받습니다. Tauri는 앱에 포함된 iframe 문서를 사용합니다. 네이티브 호스트에서는 이 화면에서 전용 OS 편집기 데모도 열 수 있습니다. **Open Host services**에서 창, 파일, 복원, 장면 예제를 실행합니다. [편집기와 iframe 코드](src/platform-views.ts)

## WebView

문서 위에 탐색 도구 모음을 배치했습니다. 처음부터 표시되는 플로팅 패널은 제목 표시줄을 끌어 옮길 수 있습니다. **Blur settings**에서 블러 강도, 색조 투명도, 색상을 조절합니다. **Follow theme**는 밝은 테마와 어두운 테마에 맞춰 색상을 선택합니다. 패널을 움직이거나 설정을 바꿔도 열린 문서의 상태가 유지됩니다.

**WebView** 탭은 실제 문서에 블러를 적용하는 HTML WebView로 시작합니다. 앱에 포함된 대화형 페이지, 탐색 기록, **Read title with JS**를 사용할 수 있습니다. Web 타깃에서는 주소 입력란에 임베딩을 허용하는 HTTP(S) 페이지를 열 수 있습니다. Windows Tauri의 **Use WebView2**는 앱에 포함된 도움말을 별도 네이티브 표면에 열고 패널에 **Tint settings**를 제공합니다. [WebView 코드](src/webview-gallery.ts)

## 실행

저장소 루트에서 실행합니다. [SDK 준비](../../README.ko.md#testbed-3-실행)

```powershell
npm run deploy "--" --target web --app Testbed3
npm run deploy "--" --target windows --app Testbed3
```

앱 디렉터리에서 개발 모드로 실행하려면 SDK를 먼저 공급합니다.

```powershell
npm run build:sdk
npm run prepare:sample "--" --app sample/urivf-testbed-app-3
Set-Location sample/urivf-testbed-app-3
npm install --workspaces=false
npm run prepare:web
npm run typecheck
npm run dev:web
```

Windows에서는 같은 앱 디렉터리에서 `npm run dev "--" --target windows`를 실행할 수 있습니다. GTK 3와 WebKitGTK 4.1 개발 패키지가 설치된 Linux에서는 SDK를 공급한 앱 디렉터리에서 다음 명령을 실행합니다.

```sh
npm run prepare:app -- --target linux
npm run build -- --target linux
npm run run -- --target linux
```

Windows, Android, Linux, iOS, macOS 앱은 시스템에 설치된 한글 글꼴을 폴백으로 사용합니다. Windows에서는 맑은 고딕을 사용합니다. Web에서 한글 글리프가 처음 필요해지면 Google Fonts에서 Noto Sans KR을 자동으로 내려받습니다. 첫 다운로드에는 네트워크 연결이 필요합니다.

## 출처

- Material 3 샘플은 DorotiTestbedApp과 Flutter 샘플을 바탕으로 만들었습니다. [Flutter 라이선스](LICENSE.flutter)
- 로컬 사진은 Mae Mu의 Unsplash 사진입니다. [원본 사진](https://unsplash.com/photos/9002s2VnOAY)
- 테마 이미지 여섯 장은 Flutter API 문서의 에셋입니다. [이미지 출처](https://github.com/flutter/assets-for-api-docs/tree/main/assets/material) · [에셋 라이선스](assets/theme/LICENSE.txt)
- Roboto는 Doroti 샘플에 포함된 글꼴을 사용합니다. Texture 테스트 영상도 Doroti 샘플에서 가져왔으며, FFmpeg의 `testsrc2`로 생성한 테스트 패턴입니다. [Roboto 라이선스](assets/fonts/LICENSE.roboto.txt)

선택한 플랫폼은 `package.json#urivf.platforms`에서 확인합니다. SDK 설치와 최초 `prepare` 후 Android Studio에서 `android/`, Xcode에서 `ios/App.xcodeproj`를 열 수 있습니다.
