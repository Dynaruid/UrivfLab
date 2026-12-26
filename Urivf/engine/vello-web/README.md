# Urivf Vello for Web

**English** | [한국어](README.ko.md)

`@urivf/vello-web` draws Urivf Web frames with [Vello GPU](https://github.com/linebender/vello) on a browser canvas, through WebGPU or WebGL2; one wgpu executor draws both. The [SDK](../../sdk/README.md) selects it with the `vello-webgpu` and `vello-webgl2` render profiles. The module decodes images, draws captures, answers path queries, lays paragraphs out and draws their glyphs itself. A Vello view loads no CanvasKit.

The renderer is not qualified yet. It draws clear, save and restore, affine transforms, rectangle, rounded rectangle and path clips, rectangles, rounded rectangles, ovals, lines, paths, `drawPaint`, solid colors and gradients, plain and translucent layers, shadows, blur mask filters of every style, images, nine-patches and nested pictures. It also draws blur, variable blur, color-matrix and WGSL effects as image and backdrop filters, a backdrop through a matrix as a magnifier needs, and runtime shader paints that ship a WGSL counterpart. Paragraphs are drawn as the glyphs of a layout [Parley](https://github.com/linebender/parley) made. A frame that needs anything else, such as an SkSL program without WGSL or a destructive blend with a blur mask, is refused before the GPU receives it. The error names the first such command, the pictures around it, the effect and the opcodes of all of them, so no frame is drawn with parts missing. The SDK keeps the classification of every command and effect in [`vello/support.ts`](../../sdk/src/backends/browser/vello/support.ts), and the crate tests check the module against it.

## Contents

- [`rust/`](rust/lib.rs) is the crate. One `wasm32-unknown-unknown` module holds both GPU paths: `vello_gpu` 0.5.0 with its `wgpu` feature alone, and wgpu 30 with its `webgpu` and `webgl` backends. Opening a surface creates an `Instance` with the one backend of its profile, and an adapter that draws with another stops with `backend-mismatch`. A surface's `backend` is the backend that draws it, and its `api` the API of the profile that asked. The module is compiled with `opt-level = 3` and WebAssembly SIMD (`simd128`), because the anti-aliased strips Vello builds on the CPU for each frame use its SIMD code. The image codecs are the PNG, JPEG, GIF, WebP, BMP and ICO decoders of `image` 0.25, with `moxcms` to bring color profiles to sRGB. Neither Skia nor `vello_cpu` is linked.
- [`src/loader.ts`](src/loader.ts) is the loader, exported as `@urivf/vello-web/loader`. It checks that the browser has WebAssembly SIMD, fetches the runtime, checks each file against the manifest, starts the module once per page and opens surfaces and view resource stores.

## Runtime

The package build writes these files to `dist/runtime`. Only an app that lists a Vello profile in `urivf.renderProfiles` installs this package and serves them from `runtime/vello/`; other apps receive none of them. The build checks that `vello_gpu`, wgpu's GL backend (glow, naga) and Parley are linked into the module and that neither `vello_cpu` nor a Skia crate is.

| File | Content |
| --- | --- |
| `manifest.json` | Schema `urivf.vello/v1`, loader ABI, package version, pinned engine versions (`velloGpu`, `wgpu`, `parley`, `wasmBindgen`) and the SHA-256 of both files below |
| `vello-web.mjs` | wasm-bindgen JavaScript bindings |
| `vello-web.wasm` | The module |
| `THIRD_PARTY_LICENSES.txt` | Every Rust crate linked into the module, with its license expression and license texts |

The module compiles only in a browser with WebAssembly SIMD. Chrome 91, Firefox 89 and Safari 16.4 are the first versions with it. Every browser that offers WebGPU has SIMD, so the profile that reaches fewer browsers is `vello-webgl2`. `loadVello` checks for SIMD before it fetches a file and rejects with `wasm-simd` without it. Calling it again gives the same error and fetches nothing.

`loadVello` rejects with a `VelloError` whose `stage` separates a browser without SIMD (`wasm-simd`), a bad manifest (`manifest`), a file that cannot be fetched (`missing-file`), a size or hash mismatch (`integrity`), a module that does not start (`module`) and a GPU the browser does not offer (`webgpu-unavailable`, `webgpu-adapter`, `webgpu-device`, `webgpu-surface`, `webgl2-context`, `webgl2-adapter`, `webgl2-device`, `webgl2-surface`). A missing API never opens the other one in its place, and `vello-webgl2` opens in a browser without `navigator.gpu`.

The WebGL2 path needs a canvas created by the window that loaded the runtime. A canvas from another window is rejected with `canvas-realm`. The module creates the WebGL2 context before wgpu does, with `alpha` and `premultipliedAlpha` on, and wgpu receives that context. wgpu's GL surface reports `Opaque` as its only composite mode, but it draws into an RGBA8 texture and copies it to the drawing buffer with its alpha, so the canvas composites over the DOM behind it as the premultiplied WebGPU surface does.

## Frames

A surface reads the bytes of `encodeFrame(frame, resolve, { format: 'web' })` and checks the structure that `decodeWebFrame` checks: the header and length, at most 4096 records, finite values, the paint before each painted command, the rows each command declares, resource identities, flag masks, and balanced saves with at most 32 nested layers. Registered pictures share a budget of 96 MiB of records.

## View resources

`runtime.openResources()` opens the resource store of one view. It needs no canvas and no GPU, so it works before a surface opens and keeps its content when a lost device makes the view open another surface. The store keeps image pixels as premultiplied sRGB RGBA8, opens image codecs, answers path queries and holds fonts and paragraph layouts. A view holds at most 1024 images, 256 MiB of them, and 64 fonts.

- **Images** — `decodeImage` decodes a still image, or the first frame of an animation, at its own size and at once. `openCodec` reads only the header, which gives the size, media type, frame count, repetition count and the duration of each frame, and decodes one frame per `nextFrame` call. A target size resizes the frame with a linear filter. An encoded input may have 16 MiB, 8192 pixels a side, 16,777,216 pixels and 4096 frames. An EXIF orientation is applied, and an RGB image with an ICC profile is brought to sRGB. Input that cannot be read fails with `image-decode`, input past the limits with `image-size`, and a full store with `image-budget`.
- **Pixels** — `addImage` takes RGBA rows with straight or premultiplied alpha. The SDK passes the frames the browser's `ImageDecoder` decoded this way. `imagePixels` and `imagePng` return what the store holds.
- **Path queries** — `contains` takes the path rows a frame would carry, builds a kurbo path with the shape conversion of [`geometry.rs`](rust/geometry.rs) and decides by winding number. An open contour is closed as filling closes it, and a point on the outline counts as inside.
- **Text** — `addFont` takes a TrueType, OpenType, collection, WOFF or WOFF2 file of at most 16 MiB. No system font is used. `openFontSet` groups the fonts one catalog names, in its order. `shapeText` shapes a text once from the description the SDK writes and returns the code points no font of the set draws. `layoutParagraph` breaks that into lines for a width and returns the height, the baselines, the intrinsic widths and the boxes of lines and placeholders. Paragraphs that differ only in width share one shaping. `paragraphBoxes`, `paragraphPosition`, `paragraphGrapheme`, `paragraphWord` and `paragraphLine` answer from that layout in UTF-16 offsets. Line heights, baselines, ellipses and boxes follow what SkParagraph reports. A released font stays in memory while a text shaped with it is held.

A surface holds textures alone. `registerStoredImage` takes an image of the store by identity and uploads it as a texture of that surface; the surface opened after a loss uploads it from the store again with the same call. `registerStoredParagraph` takes a paragraph of the store by reference: nothing is copied or uploaded.

## Captures

`renderImage` draws a recorded frame into a texture of its own, one pixel a frame unit, and registers that texture as an image. Later frames draw the texture by identity, so no pixels are read back and uploaded again. The recording draws with the pictures, images, paragraphs and programs the surface holds and fails with the stages of `stage`. A failure keeps no texture.

`readImage` copies that texture into a buffer with `copy_texture_to_buffer`, maps it with `map_async` and returns premultiplied RGBA rows, top row first. Buffer rows come in steps of 256 bytes, so the padding is dropped, and a BGRA target on WebGPU is turned into RGBA. Nothing waits on the main thread; on WebGL2 a later `poll` settles the read. A read fails when the surface is lost or closed. Each surface has its own textures, so another surface, or the one opened after a loss, draws the same recording again. `encodePng` turns the rows read into a PNG.

## Images and paragraphs

`registerImage` uploads premultiplied RGBA8 pixels once per surface; the image textures of a surface, captures included, share 256 MiB.

A paragraph never arrives as pixels. The paragraph command of a frame names, by id and generation, a layout the surface took with `registerStoredParagraph`. The surface draws `vello_gpu` glyph runs with the font, size, variation coordinates and glyph positions the layout chose: for each line the backgrounds, the shadows, the glyphs and the decorations, skipping the lines the clips and the target leave out. A missing paragraph or another generation fails with `frame-scene`, and glyphs Vello cannot build fail with `frame-glyphs`, both before the GPU receives anything. A paragraph whose foreground or background paint has a shader, a filter or a blend mode, and a paragraph under a perspective transform, fail with `frame-unsupported`.

Glyphs stand where SkParagraph draws them. The baseline is the rounded ascent below the top of the line, and under a transform without rotation or skew it moves to the nearest device row. Glyph heights are hinted to the device rows; widths stay as laid out. The store empties the hint programs in its copy of a font so that only the automatic hinter runs, as in the light FreeType hinting CanvasKit uses. Skia's gamma correction of text is not applied, so dark text on a light ground is slightly heavier than on Ganesh. An underline does not skip descenders.

A surface uploads each bitmap color emoji as a texture of its own, 64 MiB in all. `setGlyphAtlas(true)` draws glyphs from Vello's glyph atlas; by default they are drawn as paths every frame. The atlas shortens the preparation of repeated frames, but one page takes 64 MiB and a frame that uploads new glyphs takes longer. A frame of more than 32 passes is drawn from paths either way. `takeTextureStats` reports the images and their bytes, the paragraphs the surface took, and the glyph textures and their bytes. [work7](../../../history/26/12/20/work7-summary.md#w74-텍스트-결과) has the measurements and the cases that differ from SkParagraph.

## Effects

On layers and backdrops, `dilate` and `erode` round scaled radii to device pixels and take per-channel maxima and minima along each nonzero axis. Pixels outside the input are transparent black. `linearToSrgb` and `srgbToLinear` convert straight RGB and premultiply the result. `colorMode` supports the supplied color over the input with `srcOver`. Composition runs the inner filter first. These WGSL passes require a positive uniform scale without rotation.

A `WgslEffectAsset` keeps the fields of the compiler's `effect.json` except `webgl2`, with `bindings: webgl2.bindings` at the top level. The full asset also works. Registration checks the WGSL entry point and bindings. The GPU builds the pipeline on first use.

A translucent unbounded blur, color matrix, filter above or composition of them groups the filtered result with its children. A nested backdrop read requires an isolated target. Bounded blur, variableBlur and WGSL scene effects mix only the filter, then draw the children. Destructive restores apply within the layer bounds and active clip.

- Image draws, nine-patches and image shaders apply paint alpha, color filtering and optional inversion on an offscreen texture. All nine patches share the filtered result.
- Runtime shader paints inverse-map the visible bounds to local axes and sample the result through the original affine transform. Rotation preserves the local origin. Singular transforms are refused.
- Difference clips use an enclosing contour for simple shapes and even-odd paths. General nonzero paths preserve winding through a coverage mask. Backdrop reads and clip restoration recover the excluded pixels from a saved texture.
- `clear`, `src`, `srcIn`, `dstIn`, `srcOut`, `dstATop` and `modulate` use a common WGSL pass with separate destination, painted geometry and coverage inputs. Transparent `src` clears only the shape. The pass preserves top-down rows and requires no CPU readback.

A matrix backdrop filter runs no program: the part of the frame drawn so far is drawn again through the matrix, over itself. A variable blur runs Gaussian passes along its ramp and then across it. `full` blurs the captured pixels and `quarter` a quarter-size copy. The other qualities blur both and add them where the device sigma passes from 4 to 8, each weighted by its share, so detail stays near the clear end; `dualKawase` draws these Gaussian levels in place of its pyramid. [Panel comparison](../../../sample/urivf-backdrop-opacity-app/README.md)

A program is registered once per surface with `registerProgram`: its WGSL, entry point and both binding layouts, as `urivf-wgsl` writes them. Frames carry only the program's ID and parameters. The scene builder plans a pass for each effect over intermediate textures: backdrop filters read what is already drawn, layer filters read the layer, and runtime shader paints render their colors in a pass of their own, which the draw then fills with. Both paths run the WGSL, which wgpu translates to GLSL on WebGL2. A program's GLSL artifact is not used, so an effect that has GLSL and no WGSL is refused on both profiles. The GLSL wgpu writes puts each uniform struct in a std140 block. std140 gives every column of a two-row matrix 16 bytes and ends a block on a 16-byte step, so sizes and offsets can differ from the WGSL layout. On the WebGL2 device the surface therefore binds the std140 parameter bytes a frame carries as they are, and hands wgpu the module with its uniform structs sized as std140 sizes them. On WebGPU the same bytes are copied into the WGSL layout. `submit` reports how many backdrops, layers, shader paints, built-in and app programs, and passes each frame needed.

## Several surfaces for one frame

`stage` builds and checks a frame without showing it, `present` shows the staged frame, and `discard` drops it. `submit` does both. When host views sit between parts of a frame, the SDK stages every part on its own surface before presenting any: a part that fails to stage leaves all surfaces on the previous frame.

A frame lands in part of the backing when the SDK keeps a larger backing across resizes: `submit` takes the backing size, the covered `left..right` and `0..bottom`, and the scale, and leaves the rest transparent. `maxDimension` is the largest width or height the GPU accepts; WebGPU asks the adapter for its full texture size. WebGL2 starts from `Limits::downlevel_webgl2_defaults()`, takes the context's texture and buffer limits, and applies the drawing buffer's limit as well.

`submit` fails before the GPU receives anything with `frame-decode`, `frame-scene`, `frame-unsupported`, `frame-glyphs`, `frame-size`, `frame-render` or `surface-lost`. Only `panic` leaves the frame's state unknown. Both paths learn that a frame is done from `Queue::on_submitted_work_done`. `poll` advances the device once without waiting and returns each finished frame once, so on WebGL2 it must be called for completions to arrive even when no new frame is submitted. A lost device or context reports none. A surface has no `finish` that waits for the GPU. A WebGPU device whose buffers are unmapped by `GPUDevice.destroy()` traps inside wgpu's staging belt; the SDK never destroys its device, and a GPU process crash does not unmap them.

## Build and test

`npm run build:sdk` at the repository root compiles the crate with the locked dependencies, runs the pinned wasm-bindgen CLI and compiles the loader. The build turns `simd128` on with cargo's `--config`. It stops when the environment sets `RUSTFLAGS` or `CARGO_ENCODED_RUSTFLAGS`, because cargo would use only those. Run the crate's unit tests from the repository root:

```powershell
cargo test --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/vello-wire.test.mjs Urivf/tests/vello-display.test.mjs Urivf/tests/vello-resources.test.mjs Urivf/tests/vello-text.test.mjs
node Urivf/tests/vello-surfaces.browser.mjs
```

[`vello-wire.test.mjs`](../../tests/vello-wire.test.mjs) runs the built module in Node and checks that it accepts and refuses the same frames as the TypeScript decoder. [`vello-resources.test.mjs`](../../tests/vello-resources.test.mjs) decodes the [image fixtures](../../tests/images) with the same module and checks path queries and the references a capture holds. [`vello-text.test.mjs`](../../tests/vello-text.test.mjs) lays out Korean and English with fixed fonts and checks width changes, the cursor from an offset to a point and back, right-to-left text, emoji, a fallback font registered later, and WOFF and WOFF2 files. [`vello-surfaces.browser.mjs`](../../tests/vello-surfaces.browser.mjs) needs a GPU that headless Chromium can use: it draws the same frames on WebGPU and WebGL2 and compares their pixels, checks that each surface draws with the wgpu backend of its profile, compares transparent, translucent and opaque areas over a checkered DOM in offscreen pixels and in a screenshot separately, then runs the SDK display through resizes, a GPU process crash or a lost WebGL2 context, and closing with frames in flight. It also compares the pixels of the browser decoder with those of the module codec, and draws and reads captures on the main surface and on a foreground surface. It draws paragraphs with the glyph atlas and without, and checks where the ink is, the device rows the letters stand on, and the times of first and repeated frames.

To compare the main-thread cost of a frame with Ganesh on the built samples, run `node Urivf/tests/vello-apps.browser.mjs frames`. [work6](../../../history/26/12/20/work6-summary.md) has the method and the values.

## License

Urivf-authored code uses BSD-3-Clause. The module links Vello, wgpu, Parley, the image codecs and their dependencies under their own licenses, listed in the generated `THIRD_PARTY_LICENSES.txt`. [Urivf license](LICENSE.md)
