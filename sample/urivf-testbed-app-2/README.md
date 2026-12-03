# Urivf Testbed

**English** | [한국어](README.ko.md)

A gallery for exercising Core, Material and Cupertino widgets, including lists, editors and accessibility.

## Prepare and develop

Prepare Node.js 24.x and the pinned CanvasKit and Rust Wasm toolchains. Run from the Urivf root, then change to this app directory. [SDK setup](../../README.md#run-testbed-or-demo)

```powershell
npm install
npm run build:sdk
npm run prepare:sample "--" --app sample/urivf-testbed-app-2
Set-Location sample/urivf-testbed-app-2
npm install --workspaces=false
npm run prepare:web
npm run typecheck
npm run dev:web
```

## Web and Tauri

From the repository root, use `npm run deploy "--" --app Testbed` to build and run this sample. [Deployment helper](../../helpers/deploy-helper/README.md)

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

See `package.json#urivf.platforms` for selected platforms. After SDK installation and initial `prepare`, open `android/` in Android Studio or `ios/App.xcodeproj` in Xcode.
