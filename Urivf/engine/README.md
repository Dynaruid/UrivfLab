# Urivf rendering engine

Browsers and Tauri WebViews share the CanvasKit renderer in `skia-web/`. The SDK frontend loads `@urivf/skia-web/library` for text layout and frame rendering. The direct and worker paths use the same implementation. [SDK entry point](../sdk/src/frontend/dom/application.ts) · [Renderer source](skia-web/src/library.ts)

The SDK build compiles the TypeScript renderer. Sample builds run this step automatically.

For native platform views, the Tauri host builds and composites the foreground above OS controls. The CLI resolves the installed [Urivf foreground feature package](../../packages/skia-foreground/urivf/).

To run the standalone Windows foreground tests from the repository root, use `node packages/skia-foreground/eng/build-native-foreground.mjs test`. The script checks the pinned Skia archive and runs Cargo with the crate's lockfile. [Foreground supply](../../packages/skia-foreground/urivf/supply.json)

## palettev

`palettev-web/` reads the same frames and draws them with palettev on a WebGPU or WebGL2 canvas. An app opts in by listing `palettev-webgpu` or `palettev-webgl2` in `urivf.renderProfiles`; other apps ship no palettev binary. `npm run build:sdk` compiles the crate to one WASM module, runs the pinned wasm-bindgen and writes the runtime with its manifest and license notices into the package. The SDK imports its palettev backend only for a view on a palettev profile, and that backend opens the runtime through the package's loader. The runtime lays out text and draws its glyphs, decodes images, draws captures and answers path queries itself, so a palettev view loads no CanvasKit. The SDK rejects unsupported frames before submission. [Package](palettev-web/README.md) · [Engine build](../eng/build-palettev.mjs) · [SDK display](../sdk/src/backends/browser/engine/display.ts)

## Skia Graphite

`graphite-web/` draws the same frames with Skia Graphite on a WebGPU canvas. An app opts in with `graphite-webgpu`. Its module holds SkParagraph and Skia's image codecs, so a view needs neither CanvasKit nor palettev. It is driven by the SDK classes that drive palettev, replays in TypeScript the commands the SDK's frame decoder reads, and runs the SkSL of an effect where palettev needs WGSL. Skia is not compiled here: its module and two scripts are the files of the npm package `skia-wasm` 0.3.0, shipped unchanged. `npm run build:sdk` checks them against pinned hashes and assembles the runtime with a small module of image codecs built from [`image-codec`](image-codec/rust/lib.rs), the crate palettev links too. [Package](graphite-web/README.md) · [Engine build](../eng/build-graphite.mjs) · [Differences from Ganesh](graphite-web/README.md#differences-from-ganesh)

## Comparing profiles

Set `urivf.renderProfiles` to `["ganesh-webgl2", "palettev-webgpu", "palettev-webgl2", "graphite-webgpu"]` and rebuild. Open with `?profile=palettev-webgpu`, `?profile=palettev-webgl2` or `?profile=graphite-webgpu`. Remove the query and any SDK override to return to the first profile. Omitting the setting restores a Ganesh-only build.

| Profile | Execution | Constraints |
| --- | --- | --- |
| Ganesh WebGL2 | direct and browser workers | Default |
| palettev WebGPU | direct | Secure context and adapter |
| palettev WebGL2 | direct | HTML canvas, in-app dialogs |
| Graphite WebGPU | direct | Secure context and adapter, WebAssembly exception handling |

All four profiles have run in Windows Chromium and WebView2. `ganesh-webgl2` and `palettev-webgl2` have run in WebView 109 of an Android 13 x64 emulator, which has no WebGPU. One physical Android device, a Galaxy S25 with WebView 159, has run `ganesh-webgl2` and both palettev profiles. Graphite, since 0.2.0 replaced its Skia with `skia-wasm`, has run in Chromium and WebView2 on Windows alone. Neither palettev nor Graphite has been tested on Apple platforms or Linux. [Comparison of the four profiles, in Korean](../../history/26/12/28/work5-summary.md#결과)

palettev and Graphite resolve auto to direct and reject explicit worker requests. palettev refuses effects without WGSL, and each refuses what its support table names. No automatic renderer switching occurs. Native control overlays still use the Skia foreground package, which consumes the shape subset of Web wire v2. See [platform results](../../history/26/12/19/work5-summary.md#플랫폼별-확인-결과) and the support tables of [palettev](../sdk/src/backends/browser/palettev/support.ts) and [Graphite](../sdk/src/backends/browser/graphite/support.ts).

## Bento layout

Every target runs the engine as `runtime/bento.wasm` inside the browser or the native WebView. Web and native builds install it relative to the application base URL, and the SDK opens a separate layout session for each view. Each call returns its answer in the caller's stack. If the module cannot be loaded, the app stops with an error that names its URL and the cause. [Engine](bento/src/lib.rs) · [WebView session](../src/hosting/bento-web.ts)

Declare an operation in `bento/src/urivf_commands.rs` and implement its calculation in the crate. From the repository root run `npm run generate:backend-bindings`, then `npm run check:backend-bindings`. These commands generate and check the packet codecs, session methods and WASM exports. Requests and replies use a versioned little-endian packet. [Rust declarations](bento/src/urivf_commands.rs) · [Generator](../sdk/bindings/bento.mjs)

To check an engine change without building the SDK, run `npm run test:bento`. It runs the crate's tests on the host and type-checks the WASM exports. When only the engine changed, `npm run build:sdk` recompiles the module and replaces `hosting/bento.wasm` in the core output without emitting TypeScript again. [Engine build](../eng/build-bento.mjs)

The persistent box tree receives changed nodes and returns changed geometry. When a child needs external measurement, the engine returns its node ID and constraints. The frontend lays it out and resumes the originating request with the measured size. CanvasKit owns paragraph shaping and fonts. Regular grid requests return bounded pages of tile offsets while the element owns child creation, reuse and removal.

To verify the adopted calendar grid delegates, install the locked analyzer dependencies in `tools/Urivf.FrameworkToTypeScript/dart` and run `bun tools/Urivf.FrameworkToTypeScript/generate-date-picker.ts --source <pinned-flutter-tree> --dart <dart-executable> --calendar-layouts --check` from the repository root. Use `--write` to update the two layout members. The source revision and hashes are in the [date picker manifest](../../tools/Urivf.FrameworkToTypeScript/data/material-date-picker.json).
