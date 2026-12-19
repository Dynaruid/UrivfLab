# Urivf rendering engine

Browsers and Tauri WebViews share the CanvasKit renderer in `skia-web/`. The SDK frontend loads `@urivf/skia-web/library` for text layout and frame rendering. The direct and worker paths use the same implementation. [SDK entry point](../sdk/src/frontend/dom/application.ts) · [Renderer source](skia-web/src/library.ts)

The SDK build compiles the TypeScript renderer. Sample builds run this step automatically.

For native platform views, the Tauri host builds and composites the foreground above OS controls. The CLI resolves the installed [Urivf foreground feature package](../../packages/skia-foreground/urivf/).

To run the standalone Windows foreground tests from the repository root, use `node packages/skia-foreground/eng/build-native-foreground.mjs test`. The script checks the pinned Skia archive and runs Cargo with the crate's lockfile. [Foreground supply](../../packages/skia-foreground/urivf/supply.json)

## Vello

`vello-web/` draws the same frames with Vello GPU on a WebGPU or WebGL2 canvas. An app opts in by listing `vello-webgpu` or `vello-webgl2` in `urivf.renderProfiles`; other apps ship no Vello binary. `npm run build:sdk` compiles the crate to one WASM module, runs the pinned wasm-bindgen and writes the runtime with its manifest and license notices into the package. The SDK opens it from `BrowserRenderer` through the package's loader, and CanvasKit keeps measuring text and decoding resources. The renderer is not qualified yet; it refuses a frame with commands it cannot draw before the GPU sees it. [Package](vello-web/README.md) · [Engine build](../eng/build-vello.mjs) · [SDK display](../sdk/src/backends/browser/vello-display.ts)

## Taffy layout

Every target runs the engine as `runtime/taffy.wasm` inside the browser or the native WebView. Web and native builds install it relative to the application base URL, and the SDK opens a separate layout session for each view. Each call returns its answer in the caller's stack. If the module cannot be loaded, the app stops with an error that names its URL and the cause. [Engine](taffy/src/lib.rs) · [WebView session](../src/hosting/taffy-web.ts)

Declare an operation in `taffy/src/urivf_commands.rs` and implement its calculation in the crate. From the repository root run `npm run generate:backend-bindings`, then `npm run check:backend-bindings`. These commands generate and check the packet codecs, session methods and WASM exports. Requests and replies use a versioned little-endian packet. [Rust declarations](taffy/src/urivf_commands.rs) · [Generator](../sdk/bindings/taffy.mjs)

To check an engine change without building the SDK, run `npm run test:taffy`. It runs the crate's tests on the host and type-checks the WASM exports. When only the engine changed, `npm run build:sdk` recompiles the module and replaces `hosting/taffy.wasm` in the core output without emitting TypeScript again. [Engine build](../eng/build-taffy.mjs)

The persistent box tree receives changed nodes and returns changed geometry. When a child needs external measurement, the engine returns its node ID and constraints. The frontend lays it out and resumes the originating request with the measured size. CanvasKit owns paragraph shaping and fonts. Regular grid requests return bounded pages of tile offsets while the element owns child creation, reuse and removal.

To verify the adopted calendar grid delegates, install the locked analyzer dependencies in `tools/Urivf.FrameworkToTypeScript/dart` and run `bun tools/Urivf.FrameworkToTypeScript/generate-date-picker.ts --source <pinned-flutter-tree> --dart <dart-executable> --calendar-layouts --check` from the repository root. Use `--write` to update the two layout members. The source revision and hashes are in the [date picker manifest](../../tools/Urivf.FrameworkToTypeScript/data/material-date-picker.json).
