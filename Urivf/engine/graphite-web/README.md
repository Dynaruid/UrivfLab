# Urivf Skia Graphite for Web

**English** | [한국어](README.ko.md)

`@urivf/graphite-web` draws Urivf Web frames with [Skia Graphite](https://skia.org/) on a browser canvas, through WebGPU alone. The [SDK](../../sdk/README.md) selects it with the `graphite-webgpu` render profile. Skia is the one built in the npm package [`skia-wasm`](https://github.com/wcandillon/skia-wasm) 0.3.0 (Skia m158), shipped as it is: this repository compiles no Skia. The package lays text out with SkParagraph, decodes images, draws captures and answers path queries itself. A Graphite view loads no CanvasKit and no palettev, and opens no WebGL2 context.

The renderer is optional; `ganesh-webgl2` is the default profile. The Ganesh renderer ([`replay.ts`](../skia-web/src/replay.ts)) is its reference, and each kind of frame has been compared with it pixel by pixel. What it draws differently is listed under [differences from Ganesh](#differences-from-ganesh), and what it refuses in [`graphite/support.ts`](../../sdk/src/backends/browser/graphite/support.ts).

## Browsers

The renderer needs WebGPU and WebAssembly exception handling; `skia-wasm.wasm` uses the earlier instructions of exception handling (`try` and `catch`). No minimum browser version was measured: it has run in Chromium 156 and WebView2 (Edge 159) on Windows. A browser that cannot compile the module fails at `module`, and one without WebGPU at `webgpu-unavailable`. The SDK never opens another profile in its place. An app that must open there lists `ganesh-webgl2` too and chooses the profile itself.

Skia draws a part of a target that needs multisampling with a viewport that reaches outside its attachment. WebGPU allows that, but WebKit (Safari 27.2 on iOS 18.7) refuses it and drops the whole frame, so the canvas shows an older one: a selection toolbar seemed to flicker as it appeared. The package asks the device once when it opens. On a device that refuses such a viewport, [`viewport.ts`](src/viewport.ts) encodes those passes on a texture large enough for the viewport, and the description of the renderer ends with `viewports kept inside attachments`. Other browsers draw as Skia encodes.

## Contents

- [`src/loader.ts`](src/loader.ts) is the loader, exported as `@urivf/graphite-web/loader`. It fetches the runtime, checks each file against the manifest, compiles the Wasm once per page and opens surfaces and view resource stores. Its functions are those of the palettev loader, and [one set of SDK classes](../../sdk/src/backends/browser/engine/backend.ts) drives either.
- [`src/skia.ts`](src/skia.ts) is the adapter that calls the C exports (`_sk_*`) of `skia-wasm.wasm`. It lists every export the package uses, and a module that lacks one fails at `module` when it starts. No pointer of a Skia object leaves this package.
- [`src/runtime.ts`](src/runtime.ts) keeps the WebGPU device and the instances of Skia. The views of a page share one device; after a lost device, the next surface to open makes a new instance and device. Layout and path queries run in an instance without a GPU, and so in Node.
- [`src/surface.ts`](src/surface.ts) and [`src/painter.ts`](src/painter.ts) replay on a Skia canvas the commands the SDK's [`decodeWebFrame`](../../src/ui/web-frame-wire.ts) reads. [`src/text.ts`](src/text.ts) holds layout and the editing queries, [`src/shadow.ts`](src/shadow.ts) the shadows and [`src/passes.ts`](src/passes.ts) the WGSL passes.
- [`../image-codec/`](../image-codec/rust/lib.rs) is the Rust crate of the image codecs and of WOFF2 unpacking, which the module of `skia-wasm` lacks. It is built as a small Wasm module of its own. [`@urivf/palettev-web`](../palettev-web/README.md) links the same crate.

## Runtime

The build writes these files to `runtime/`. An app that lists `graphite-webgpu` in `urivf.renderProfiles` serves them from `runtime/graphite/`; other apps receive none of them. Listing the profile is all an app does: it copies no file and sets no address.

| File                                  | Content                                                                                                                                                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json`                       | Schema `urivf.graphite/v3`, loader ABI 3, package version, engine versions (`skiaWasm`, `image`, `wasmBindgen`), origin (`skia-wasm`, `m158b`) and the SHA-256 of the five files below |
| `index.js`, `skia-wasm.js`            | The two scripts of `skia-wasm` 0.3.0, as npm has them                                                                                                                                  |
| `skia-wasm.wasm`                      | The module of `skia-wasm` 0.3.0, 6.6 MB (2.4 MB with gzip)                                                                                                                             |
| `image-codec.mjs`, `image-codec.wasm` | Image codecs and WOFF2, 1.5 MB (0.6 MB with gzip)                                                                                                                                      |
| `THIRD_PARTY_LICENSES.txt`            | `skia-wasm`, Skia and Dawn, the libraries linked into the module, the C and C++ runtime of Emscripten and every Rust crate of the codec module                                         |

The size and SHA-256 of the three npm files are pinned in the [supply contract](../../sdk/tooling/contracts/src/web-runtime.mjs). The build, the supply of an app and the loader in the browser check against the same values, and a manifest of an earlier schema is refused before any file is fetched.

`loadGraphite` rejects with a `GraphiteError` whose `stage` is one of `manifest`, `missing-file`, `integrity`, `module`, `webgpu-unavailable`, `webgpu-adapter`, `webgpu-device` and `webgpu-surface`.

## Frames

A surface reads the bytes of `encodeFrame(frame, resolve, { format: 'web', sksl: true })`: the palettev wire, in which an SkSL effect keeps its source.

1. `stage` reads every command and records a Skia picture (`SkPicture`). A command the renderer does not draw fails here with `frame-unsupported`, and a missing resource or a uniform that does not fit with `frame-scene`. The error names the command, the effect, the path of the pictures around it and the profile. The canvas keeps what it shows.
2. `present` takes the texture of the canvas, draws the recording and submits it. A frame with an effect that reads what is drawn so far is drawn on the texture command by command instead; `stage` has run the same commands first to check them.
3. `poll` returns each frame once its work on the queue is done.

`submit` does the first two. A validation error the GPU reports later comes through `takeFault`.

The image textures of a surface share 256 MiB; a view holds at most 1024 images, 256 MiB of them, and 64 fonts of at most 16 MiB each. Pictures nest 32 deep and expand to at most 1,048,576 commands. A capture stays a GPU texture and is read back only by `readImage`. [View resources](../palettev-web/README.md#view-resources) · [Captures](../palettev-web/README.md#captures)

## Effects

- **SkSL** runs in Skia: shaders of a paint with float uniforms and child images, and layer or backdrop effects of the SDK and of an app.
- **WGSL** runs in a render pass of its own on the same queue. What is drawn so far is submitted, the pass reads it, and drawing goes on with the result as an image. An effect that has both runs its SkSL.
- An effect that has only a WebGL2 program is refused before the frame reaches the GPU.
- `blur`, bounded `blur`, `variableBlur`, color, matrix, morphology and composed filters draw as in Ganesh, the variable blur with the same SkSL and levels.
- A WGSL program is checked when it is registered: its groups, bindings and parameter structure are read from the source (`program-invalid`). An error in its body is reported by the device and comes through `takeFault`.

## Differences from Ganesh

Text, emoji, color layers and turned text have the same pixels. The rest differs by rounding, apart from these:

- **Edges** — Graphite smooths the edge of every slanted line and curve, also when `isAntiAlias` is false. The coverage of slopes, thin curves, hairlines and path clips differs slightly.
- **Scene filters** — A bounded blur, a variable blur or a runtime filter on a command that saves no layer, such as `drawImageRect`, is refused. Ganesh draws the command without the filter.
- **WGSL paints** — A shader that has only WGSL is refused on the paint of a layer and of a text. A turned WGSL effect differs from the same effect in SkSL in the pixels of its edges; inside the shapes they are equal.
- **Text** — The module carries a newer Skia than CanvasKit 0.42. The widths of the letters inside an `fi` ligature, the right half of an inline widget after the first and the position beside an ellipsis differ. The widths of a paragraph and of its lines and the sides of a selection box come rounded to 0.01. This Skia breaks lines at the whole number under the width it is given, and that cannot be turned off. So the package lays a text out at the whole number above the width and moves the lines of a centred or right-aligned text to where the width asked for puts them. Where a line then is wider than was asked, it lays the text out at the whole number under the width. Justified lines end at that number, less than a pixel short. In a centred or right-aligned text of several lines, a line that fills the width stands half a letter space to the left. Word boundaries in Han and kana follow the browser's `Intl.Segmenter`. A text whose paint samples a capture fails when it is laid out.
- **Shadows** — `skia-wasm` exports no shadow call, so the package draws shadows as triangles with Skia's own geometry. Rectangles, rounded rectangles, circles and convex outlines have the shape Ganesh gives them. The shadow of a concave outline, and any shadow under a perspective transform, is drawn as a blur.
- **Statistics** — Skia tells neither the size of its glyph textures nor how many glyphs it drew. `glyphAtlasBytes` of the texture statistics and `glyphs` of a frame result are `undefined`, not 0, and `textureBytes` of the diagnostics holds the images alone. The `passes` of a frame count WGSL passes only.

## Build and test

`npm run build:sdk` builds the package and its runtime. The runtime is assembled from the three files of the installed `skia-wasm` 0.3.0, checked and copied, and the codec module, compiled. Nothing is assembled again while the inputs are the same. To build the package alone, run at the repository root:

```powershell
npm run build --workspace @urivf/graphite-web
```

This needs `npm ci` at the repository root (`skia-wasm` is one of the `devDependencies` of this package) and the `wasm32-unknown-unknown` target of Rust. The build installs the pinned wasm-bindgen itself. No WASI SDK, Python, ninja or Skia archive is used.

```powershell
node --test Urivf/tests/engine-display.test.mjs Urivf/tests/engine-resources.test.mjs Urivf/tests/engine-text.test.mjs Urivf/tests/graphite-text.test.mjs Urivf/tests/graphite-viewport.test.mjs
node Urivf/tests/graphite-lifetime.browser.mjs
node Urivf/tests/graphite-text.browser.mjs
node Urivf/tests/graphite-images.browser.mjs
node Urivf/tests/graphite-effects.browser.mjs
node Urivf/tests/palettev-surfaces.browser.mjs --renderer graphite
node Urivf/tests/palettev-ganesh.browser.mjs --renderer graphite
node Urivf/tests/render-backends.browser.mjs
node Urivf/tests/palettev-apps.browser.mjs cupertino --profiles ganesh-webgl2,graphite-webgpu
```

The Node tests start the built runtime without a GPU; [`graphite-text.test.mjs`](../../tests/graphite-text.test.mjs) compares paragraph layouts with those of CanvasKit. The browser checks need a GPU that headless Chromium can use. The last one needs samples built with both profiles.

## License

Urivf-authored code uses BSD-3-Clause. `index.js`, `skia-wasm.js` and `skia-wasm.wasm` of the runtime are files of `skia-wasm`, which is MIT; its module links Skia and Dawn (BSD-3-Clause) and FreeType, HarfBuzz, ICU, libpng, libjpeg-turbo, libwebp and others under their own licenses. The codec module links Rust crates, most of them `MIT OR Apache-2.0`. The `license` of `package.json` names these three as `BSD-3-Clause AND MIT AND (Apache-2.0 OR MIT)`; the whole list of what is linked, with the texts, is the generated `THIRD_PARTY_LICENSES.txt`. [Urivf license](LICENSE.md)
