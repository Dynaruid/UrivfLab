# Urivf application

Run `npm install --workspaces=false` in this directory after supplying the SDK. The UI entry is `src/index.ts`. Register shared Rust commands in `backend/src/lib.rs` when the app has a backend directory.

For a declared Web target use `npm run prepare:web`, `npm run dev:web`, `npm run build:web` and `npm run run:web`. For a declared Tauri target on Windows use `npm run prepare:app "--" --target windows`, `npm run build "--" --target windows` and `npm run run "--" --target windows`. Select the platform that matches your toolchain. Commit the generated Cargo locks in `backend/locks/`.

The starter sets `urivf.targets.native.androidWebViewHaptics` to `false` in `package.json` to disable Android WebView's default long-press feedback. Set it to `true` and rebuild the Android app to enable that feedback.

The starter enables native widget haptics on Android and iOS with `haptics: true` on the main window. Set this to `false` to mute widget feedback. To enable Android system Back handling, add `androidBack: true` to the same window. Update the Cargo lock with `npm run prepare:app "--" --target android --update-lock`. The starter's Copy and Paste buttons use the standard widget clipboard API. Set the window's `clipboard.read` or `clipboard.write` to `false` to disable that native action, or omit the clipboard setting to use the WebView clipboard.
