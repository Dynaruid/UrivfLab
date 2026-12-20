# Urivf Vello for Web

**English** | [한국어](README.ko.md)

`@urivf/vello-web` draws Urivf Web frames with [Vello GPU](https://github.com/linebender/vello) on a browser canvas, through WebGPU or WebGL2. The [SDK](../../sdk/README.md) selects it with the `vello-webgpu` and `vello-webgl2` render profiles and keeps using [`@urivf/skia-web`](../skia-web/README.md) for text and resources.

The renderer is not qualified yet. It draws clear, save and restore, affine transforms, rectangle, rounded rectangle and path clips, rectangles, rounded rectangles, ovals, lines, paths, `drawPaint`, solid colors and gradients, plain and translucent layers, shadows, blur mask filters of every style, images, nine-patches and nested pictures. It also draws blur, variable blur, color-matrix and WGSL effects as image and backdrop filters, a backdrop through a matrix as a magnifier needs, and runtime shader paints that ship a WGSL counterpart. Paragraphs arrive as images: [`@urivf/skia-web`](../skia-web/README.md) renders them on the CanvasKit CPU surface and the SDK registers them. A frame that needs anything else, such as an SkSL program without WGSL, a morphology filter or a destructive blend mode, is refused before the GPU receives it. The error names the first such command, the pictures around it, the effect and the opcodes of all of them, so no frame is drawn with parts missing. The SDK keeps the classification of every command and effect in [`vello-support.ts`](../../sdk/src/backends/browser/vello-support.ts), and the crate tests check the module against it.

## Contents

- [`rust/`](rust/lib.rs) is the crate. One `wasm32-unknown-unknown` module holds both GPU paths: `vello_gpu` 0.5.0 with its `wgpu` and `webgl` features, and wgpu 30 with only its browser WebGPU backend. The module is compiled with `opt-level = 3` and WebAssembly SIMD (`simd128`), because the anti-aliased strips Vello builds on the CPU for each frame use its SIMD code.
- [`src/loader.ts`](src/loader.ts) is the loader, exported as `@urivf/vello-web/loader`. It checks that the browser has WebAssembly SIMD, fetches the runtime, checks each file against the manifest, starts the module once per page and opens surfaces.

## Runtime

The package build writes these files to `dist/runtime`. An app that lists a Vello profile in `urivf.renderProfiles` serves them from `runtime/vello/`; other apps receive none of them.

| File | Content |
| --- | --- |
| `manifest.json` | Schema `urivf.vello/v1`, loader ABI, package version, pinned engine versions and the SHA-256 of both files below |
| `vello-web.mjs` | wasm-bindgen JavaScript bindings |
| `vello-web.wasm` | The module |
| `THIRD_PARTY_LICENSES.txt` | Every Rust crate linked into the module, with its license expression and license texts |

The module compiles only in a browser with WebAssembly SIMD. Chrome 91, Firefox 89 and Safari 16.4 are the first versions with it. Every browser that offers WebGPU has SIMD, so the profile that reaches fewer browsers is `vello-webgl2`. `loadVello` checks for SIMD before it fetches a file and rejects with `wasm-simd` without it. Calling it again gives the same error and fetches nothing.

`loadVello` rejects with a `VelloError` whose `stage` separates a browser without SIMD (`wasm-simd`), a bad manifest (`manifest`), a file that cannot be fetched (`missing-file`), a size or hash mismatch (`integrity`), a module that does not start (`module`) and a GPU the browser does not offer (`webgpu-unavailable`, `webgpu-adapter`, `webgpu-device`, `webgl2-context`).

The WebGL2 path needs a canvas created by the window that loaded the runtime. A canvas from another window is rejected with `canvas-realm`.

## Frames

A surface reads the bytes of `encodeFrame(frame, resolve, { format: 'web' })` and checks the structure that `decodeWebFrame` checks: the header and length, at most 4096 records, finite values, the paint before each painted command, the rows each command declares, resource identities, flag masks, and balanced saves with at most 32 nested layers. Registered pictures share a budget of 96 MiB of records.

## Images and paragraphs

`registerImage` uploads premultiplied RGBA8 pixels once per surface; images share 256 MiB. A paragraph is drawn from a raster registered with `registerParagraph` at a scale and a quarter-pixel horizontal phase. When a frame draws a paragraph without a matching raster, `submit` fails with `frame-rasters` before the GPU receives anything, and the error lists the paragraph, scale and phase each missing raster needs. The SDK renders them and submits again. Rasters share 128 MiB; when that fills up, rasters the current frame does not draw are evicted, oldest first. A frame whose own rasters exceed 128 MiB fails with `raster-budget`.

A raster is a grid of square tiles, at most 2048 pixels or `maxDimension` on a side. A need lists the part of the paragraph the frame shows and the cells it lacks. The SDK renders only those cells, so a paragraph taller than one tile is drawn as it scrolls into view. Tiles registered for the same paragraph, scale, phase and grid join the raster; any other registration replaces it. Eviction works per tile, and the tiles a frame shows are kept. `takeTextureStats` reports the bytes held and the bytes uploaded since the previous call.

## Effects

A translucent unbounded blur, color matrix or composition of the two groups the filtered result with its children. A nested backdrop read requires an isolated target. Bounded blur, variableBlur and WGSL scene effects mix only the filter, then draw the children. Translucent groups reject destructive restore blends such as src.

A matrix backdrop filter runs no program: the part of the frame drawn so far is drawn again through the matrix, over itself. A variable blur runs Gaussian passes along its ramp and then across it. `full` blurs the captured pixels and `quarter` a quarter-size copy. The other qualities blur both and add them where the device sigma passes from 4 to 8, each weighted by its share, so detail stays near the clear end; `dualKawase` draws these Gaussian levels in place of its pyramid. [Panel comparison](../../../sample/urivf-backdrop-opacity-app/README.md)

A program is registered once per surface with `registerProgram`: its WGSL, entry point, WebGL2 GLSL and both binding layouts, as `urivf-wgsl` writes them. Frames carry only the program's ID and parameters. The scene builder plans a pass for each effect over intermediate textures: backdrop filters read what is already drawn, layer filters read the layer, and runtime shader paints render their colors in a pass of their own, which the draw then fills with. WebGPU runs the WGSL, and WebGL2 runs the GLSL. `submit` reports how many backdrops, layers, shader paints, built-in and app programs, and passes each frame needed.

## Several surfaces for one frame

`stage` builds and checks a frame without showing it, `present` shows the staged frame, and `discard` drops it. `submit` does both. When host views sit between parts of a frame, the SDK stages every part on its own surface before presenting any: a part that fails to stage leaves all surfaces on the previous frame.

A frame lands in part of the backing when the SDK keeps a larger backing across resizes: `submit` takes the backing size, the covered `left..right` and `0..bottom`, and the scale, and leaves the rest transparent. `maxDimension` is the largest width or height the GPU accepts; WebGPU asks the adapter for its full texture size.

`submit` fails before the GPU receives anything with `frame-decode`, `frame-scene`, `frame-unsupported`, `frame-size`, `frame-render` or `surface-lost`. Only `frame-fence` (WebGL2 took the commands but could not fence them) and `panic` leave the frame's state unknown. `poll` returns each finished frame once; a lost context reports none. A WebGPU device whose buffers are unmapped by `GPUDevice.destroy()` traps inside wgpu's staging belt; the SDK never destroys its device, and a GPU process crash does not unmap them.

## Build and test

`npm run build:sdk` at the repository root compiles the crate with the locked dependencies, runs the pinned wasm-bindgen CLI and compiles the loader. The build turns `simd128` on with cargo's `--config`. It stops when the environment sets `RUSTFLAGS` or `CARGO_ENCODED_RUSTFLAGS`, because cargo would use only those. Run the crate's unit tests from the repository root:

```powershell
cargo test --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/vello-wire.test.mjs Urivf/tests/vello-display.test.mjs
node Urivf/tests/vello-surfaces.browser.mjs
```

[`vello-wire.test.mjs`](../../tests/vello-wire.test.mjs) runs the built module in Node and checks that it accepts and refuses the same frames as the TypeScript decoder. [`vello-surfaces.browser.mjs`](../../tests/vello-surfaces.browser.mjs) needs a GPU that headless Chromium can use: it draws the same frames on WebGPU and WebGL2 and compares their pixels, then runs the SDK display through resizes, a GPU process crash or a lost WebGL2 context, and closing with frames in flight.

To compare the main-thread cost of a frame with Ganesh on the built samples, run `node Urivf/tests/vello-apps.browser.mjs frames`. [work6](../../../work6.md) has the method and the values.

## License

Urivf-authored code uses BSD-3-Clause. The module links Vello, wgpu and their dependencies under their own licenses, listed in the generated `THIRD_PARTY_LICENSES.txt`. [Urivf license](LICENSE.md)
