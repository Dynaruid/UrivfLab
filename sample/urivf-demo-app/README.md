# Urivf Demo

**English** | [한국어](README.ko.md)

Switch between the Material and Cupertino galleries using the bottom tabs. The galleries include selection and editors, sliders, menus, an action sheet and dialogs.

Use **Settings → Render path** to switch between **Direct** and **Worker (automatic)**. The demo reopens Settings after a switch and shows the render path in use. The selection is saved for the next launch.

## Prepare and develop

Prepare Node.js 24.x and the pinned CanvasKit and Rust Wasm toolchains. Run from the Urivf root, then change to this app directory. [SDK setup](../../README.md#run-testbed-or-demo)

```powershell
npm install
npm run build:sdk
npm run prepare:sample "--" --app sample/urivf-demo-app
Set-Location sample/urivf-demo-app
npm install --workspaces=false
npm run prepare:web
npm run typecheck
npm run dev:web
```

## Web and Tauri

From the repository root, use `npm run deploy "--" --app Demo` to build and run this sample. [Deployment helper](../../helpers/deploy-helper/README.md)

Run the commands for the delivery target from the app root.

```powershell
npm run build:web
npm run run:web "--" --base /demo/
```

The browser release is published under `.urivf/web/` with installation and offline support configured by `targets.web.pwa`.

```powershell
npm run prepare:app "--" --target windows
npm run build "--" --target windows
npm run run "--" --target windows
```

`dev` runs the app in a WebView connected to Vite. `build` creates its own frontend and generates the native host. Use the corresponding OS and toolchain for other platforms. The app owns `src/`, `backend/`, assets and `web/`, `android/`, `ios/`, `windows/`, `macos/`, `linux/`. [CLI commands](../../Urivf/sdk/tooling/cli/README.md#build-and-run-tauri)

## Run on Android

Complete SDK supply and npm installation above, then use the app directory. Install JDK 21, Android Platform 36 for the SDK plugin, Android SDK Platform and Build-Tools 37.0, platform-tools and NDK 30.0.14904198.

```powershell
$env:JAVA_HOME = 'C:\path\to\jdk-21'
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:NDK_HOME = Join-Path $env:ANDROID_HOME 'ndk\30.0.14904198'
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
adb devices -l
rustup target add x86_64-linux-android
npm run prepare:app "--" --target android --architecture x64
npm run build "--" --target android --architecture x64
npm run run "--" --target android --device emulator-5554
```

On an ARM64 phone use `rustup target add aarch64-linux-android`, change `x64` to `arm64` and pass the phone's serial from `adb devices -l`. USB uses the phone's USB debugging prompt. Wi-Fi pairing is available from Android Studio. [Android wireless debugging](https://developer.android.com/studio/run/device#wireless)

`run` installs and launches the published debug APK. The architecture-specific directory contains the APK, AAB and signing status.

See `package.json#urivf.platforms` for selected platforms. After SDK installation and initial `prepare`, open `android/` in Android Studio or `ios/App.xcodeproj` in Xcode.
