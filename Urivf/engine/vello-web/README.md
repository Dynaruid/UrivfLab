# Urivf Vello for Web

**English** | [한국어](README.ko.md)

`@urivf/vello-web` draws Urivf Web frames with [Vello GPU](https://github.com/linebender/vello) on a browser canvas, through WebGPU or WebGL2. The [SDK](../../sdk/README.md) selects it with the `vello-webgpu` and `vello-webgl2` render profiles and keeps using [`@urivf/skia-web`](../skia-web/README.md) for text and resources.

The renderer is not qualified yet. It draws clear, save and restore, affine transforms, rectangle, rounded rectangle and path clips, rectangles, rounded rectangles, ovals, lines, paths, `drawPaint`, solid colors and gradients, plain and translucent layers, shadows, normal mask blurs, images, nine-patches and nested pictures. Paragraphs arrive as images: [`@urivf/skia-web`](../skia-web/README.md) renders them on the CanvasKit CPU surface and the SDK registers them. A frame that needs anything else, such as an image filter, a backdrop filter, a runtime shader or a destructive blend mode, is refused before the GPU receives it. The error names the first such command, the pictures around it, the effect and the opcodes of all of them, so no frame is drawn with parts missing. The SDK keeps the classification of every command and effect in [`vello-support.ts`](../../sdk/src/backends/browser/vello-support.ts), and the crate tests check the module against it.

## Contents

- [`rust/`](rust/lib.rs) is the crate. One `wasm32-unknown-unknown` module holds both GPU paths: `vello_gpu` 0.5.0 with its `wgpu` and `webgl` features, and wgpu 30 with only its browser WebGPU backend.
- [`src/loader.ts`](src/loader.ts) is the loader, exported as `@urivf/vello-web/loader`. It fetches the runtime, checks each file against the manifest, starts the module once per page and opens surfaces.

## Runtime

The package build writes these files to `dist/runtime`. An app that lists a Vello profile in `urivf.renderProfiles` serves them from `runtime/vello/`; other apps receive none of them.

| File | Content |
| --- | --- |
| `manifest.json` | Schema `urivf.vello/v1`, loader ABI, package version, pinned engine versions and the SHA-256 of both files below |
| `vello-web.mjs` | wasm-bindgen JavaScript bindings |
| `vello-web.wasm` | The module |
| `THIRD_PARTY_LICENSES.txt` | Every Rust crate linked into the module, with its license expression and license texts |

`loadVello` rejects with a `VelloError` whose `stage` separates a bad manifest (`manifest`), a file that cannot be fetched (`missing-file`), a size or hash mismatch (`integrity`), a module that does not start (`module`) and a GPU the browser does not offer (`webgpu-unavailable`, `webgpu-adapter`, `webgpu-device`, `webgl2-context`).

The WebGL2 path needs a canvas created by the window that loaded the runtime. A canvas from another window is rejected with `canvas-realm`.

## Frames

A surface reads the bytes of `encodeFrame(frame, resolve, { format: 'web' })` and checks the structure that `decodeWebFrame` checks: the header and length, at most 4096 records, finite values, the paint before each painted command, the rows each command declares, resource identities, flag masks, and balanced saves with at most 32 nested layers. Registered pictures share a budget of 96 MiB of records.

## Images and paragraphs

`registerImage` uploads premultiplied RGBA8 pixels once per surface; images share 256 MiB. A paragraph is drawn from a raster registered with `registerParagraph` at a scale and a quarter-pixel horizontal phase. When a frame draws a paragraph without a matching raster, `submit` fails with `frame-rasters` before the GPU receives anything, and the error lists the paragraph, scale and phase each missing raster needs. The SDK renders them and submits again. Rasters share 128 MiB; when that fills up, rasters the current frame does not draw are evicted, oldest first. A frame whose own rasters exceed 128 MiB fails with `raster-budget`. One raster holds at most 32 MiB, so a long paragraph at a high scale cannot be drawn yet. `takeTextureStats` reports the bytes held and the bytes uploaded since the previous call.

A frame lands in part of the backing when the SDK keeps a larger backing across resizes: `submit` takes the backing size, the covered `left..right` and `0..bottom`, and the scale, and leaves the rest transparent. `maxDimension` is the largest width or height the GPU accepts; WebGPU asks the adapter for its full texture size.

`submit` fails before the GPU receives anything with `frame-decode`, `frame-scene`, `frame-unsupported`, `frame-size`, `frame-render` or `surface-lost`. Only `frame-fence` (WebGL2 took the commands but could not fence them) and `panic` leave the frame's state unknown. `poll` returns each finished frame once; a lost context reports none. A WebGPU device whose buffers are unmapped by `GPUDevice.destroy()` traps inside wgpu's staging belt; the SDK never destroys its device, and a GPU process crash does not unmap them.

## Build and test

`npm run build:sdk` at the repository root compiles the crate with the locked dependencies, runs the pinned wasm-bindgen CLI and compiles the loader. Run the crate's unit tests from the repository root:

```powershell
cargo test --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/vello-wire.test.mjs Urivf/tests/vello-display.test.mjs
node Urivf/tests/vello-surfaces.browser.mjs
```

[`vello-wire.test.mjs`](../../tests/vello-wire.test.mjs) runs the built module in Node and checks that it accepts and refuses the same frames as the TypeScript decoder. [`vello-surfaces.browser.mjs`](../../tests/vello-surfaces.browser.mjs) needs a GPU that headless Chromium can use: it draws the same frames on WebGPU and WebGL2 and compares their pixels, then runs the SDK display through resizes, a GPU process crash or a lost WebGL2 context, and closing with frames in flight.

## License

Urivf-authored code uses BSD-3-Clause. The module links Vello, wgpu and their dependencies under their own licenses, listed in the generated `THIRD_PARTY_LICENSES.txt`. [Urivf license](LICENSE.md)
