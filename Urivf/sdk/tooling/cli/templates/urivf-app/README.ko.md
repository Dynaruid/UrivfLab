# Urivf 앱

네이티브 앱을 빌드하려면 Rust 1.97 이상이 필요합니다. SDK 공급 후 이 디렉터리에서 `npm install --workspaces=false`를 실행합니다. UI 진입점은 `src/index.tsx`입니다. 백엔드가 있는 앱은 `backend/src/urivf_commands.rs`에 공통 Rust 함수를 작성하고 UI에서 `../backend/bindings/index.js`의 `commands`를 가져옵니다. 웹과 네이티브 빌드가 클라이언트를 갱신합니다.

웹 타깃은 `npm run prepare:web`, `npm run dev:web`, `npm run build:web`, `npm run run:web`를 사용합니다. Windows Tauri 타깃은 `npm run prepare:app "--" --target windows`, `npm run build "--" --target windows`, `npm run run "--" --target windows`를 사용합니다. 다른 OS는 준비된 도구에 맞게 플랫폼을 지정합니다. `backend/locks/`에 생성한 Cargo 잠금을 버전 관리합니다.

Android WebView를 길게 눌렀을 때 WebView가 내는 햅틱은 기본적으로 꺼져 있습니다. 이 햅틱을 켜려면 `package.json`의 `urivf.targets.native.androidWebViewHaptics`를 `true`로 설정하고 Android 앱을 다시 빌드합니다.

스타터의 기본 창은 `haptics: true`로 Android와 iOS에서 위젯이 요청한 햅틱을 재생합니다. 위젯 햅틱을 끄려면 이 값을 `false`로 설정합니다. Android 시스템 뒤로 가기를 사용하려면 같은 창에 `androidBack: true`를 추가합니다. `npm run prepare:app "--" --target android --update-lock`으로 Cargo 잠금을 갱신합니다. 스타터의 Copy·Paste 버튼은 표준 위젯 클립보드 API를 사용합니다. 창 설정에서 `clipboard.read`나 `clipboard.write`를 `false`로 지정하면 해당 네이티브 작업을 끕니다. `clipboard`를 생략하면 WebView 클립보드를 사용합니다.

선택한 플랫폼은 `package.json#urivf.platforms`에서 확인합니다. SDK 설치와 최초 `prepare` 후 Android Studio에서 `android/`, Xcode에서 `ios/App.xcodeproj`를 열 수 있습니다.
