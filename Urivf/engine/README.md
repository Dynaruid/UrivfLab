# Urivf rendering engine

Browsers and Tauri WebViews share the CanvasKit renderer in `skia-web/`. The SDK frontend loads `@urivf/skia-web/library` for text layout and frame rendering. The direct and worker paths use the same implementation. [SDK entry point](../sdk/src/frontend/dom/application.ts) · [Renderer source](skia-web/src/library.ts)

The SDK build compiles the TypeScript renderer. Sample builds run this step automatically.

For native platform views, the Tauri host builds and composites the foreground above OS controls. The CLI resolves the installed [Urivf foreground feature package](../../packages/skia-foreground/urivf/).

To run the standalone Windows foreground tests from the repository root, use `node packages/skia-foreground/eng/build-native-foreground.mjs test`. The script checks the pinned Skia archive and runs Cargo with the crate's lockfile. [Foreground supply](../../packages/skia-foreground/urivf/supply.json)

## Taffy layout

The SDK opens a separate layout session for each view. The web build installs `runtime/taffy.wasm` relative to the application base URL. Native builds bundle `runtime/taffy.wasm` too and run the engine in the WebView by default. Set `urivf.targets.native.layoutEngine` to `'host'` to run the same Rust crate in the Tauri host instead; that build omits `runtime/taffy.wasm`. `taffy_open` checks the page once and returns a token; the view then sends each binary request as a synchronous request to the plugin's `urivf` protocol and reads the answer before the call returns. The plugin retires the sessions and tokens of a WebView when its page navigates. If the protocol is unavailable, the view warns and awaits every request over IPC. [Engine](taffy/src/lib.rs) · [Native sessions](../platform/tauri/taffy_session.rs) · [Bridge client](../sdk/src/backends/taffy-bridge.ts)

Declare an operation in `taffy/src/urivf_commands.rs` and implement its calculation in the crate. From the repository root run `npm run generate:backend-bindings`, then `npm run check:backend-bindings`. These commands generate and check the packet codecs, session methods, WASM exports and Tauri registration. Both transports use the same versioned little-endian packet. [Rust declarations](taffy/src/urivf_commands.rs) · [Generator](../sdk/bindings/taffy.mjs)

The persistent box tree receives changed nodes and returns changed geometry. When a child needs external measurement, the engine returns its node ID and constraints. The frontend lays it out and resumes the originating request with the measured size. CanvasKit owns paragraph shaping and fonts. Regular grid requests return bounded pages of tile offsets while the element owns child creation, reuse and removal.

To verify the adopted calendar grid delegates, install the locked analyzer dependencies in `tools/Urivf.FrameworkToTypeScript/dart` and run `bun tools/Urivf.FrameworkToTypeScript/generate-date-picker.ts --source <pinned-flutter-tree> --dart <dart-executable> --calendar-layouts --check` from the repository root. Use `--write` to update the two layout members. The source revision and hashes are in the [date picker manifest](../../tools/Urivf.FrameworkToTypeScript/data/material-date-picker.json).
