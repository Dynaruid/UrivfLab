# Urivf femtovg for Web

**English** | [한국어](README.ko.md)

`@urivf/femtovg-web` draws Urivf Web frames with [femtovg](https://github.com/femtovg/femtovg) on a browser canvas, through WebGPU or WebGL2; one wgpu executor draws both. The [SDK](../../sdk/README.md) selects it with the `femtovg-webgpu` and `femtovg-webgl2` render profiles. The module decodes images, answers path queries and lays paragraphs out itself. A femtovg view loads no CanvasKit.

The renderer is optional; `ganesh-webgl2` is the default profile. It draws shapes, gradients, images, blend modes, clips, layers, shadows, blurs, text, effects and captures, and each kind has been compared with Ganesh pixel by pixel. What it draws differently or not at all is listed under [text](#images-and-paragraphs), [shapes](#shapes-clips-and-layers) and [effects](#effects).

A frame passes two checks before the GPU receives any of it, so no frame is drawn with parts missing:

- The scene builder reads every command. It takes all the kinds above and refuses what no part of the engine draws, such as an SkSL program without WGSL or a destructive blend with a blur mask. The error names the first such command, the pictures around it, the effect and the opcodes of all of them. The SDK keeps this classification in [`femtovg/support.ts`](../../sdk/src/backends/browser/femtovg/support.ts), and the crate tests check the module against it.
- The draws of a scene are recorded in a list ([`draws.rs`](rust/draws.rs)) and reach femtovg only when the frame is presented, because femtovg cannot take a draw back. A frame whose layers would need more texture memory than femtovg is allowed is refused there with `frame-size`.

## Contents

- [`rust/`](rust/lib.rs) is the crate. One `wasm32-unknown-unknown` module holds both GPU paths: femtovg 0.29.1 with its `wgpu` and `swash` features, and wgpu 31 with its `webgpu` and `webgl` backends. femtovg draws on the device a surface opened, into the textures the engine gives it; the engine owns the textures, the order of the passes and the submission. Opening a surface creates an `Instance` with the one backend of its profile, and an adapter that draws with another stops with `backend-mismatch`. A surface's `backend` is the backend that draws it, and its `api` the API of the profile that asked. The module is compiled with `opt-level = 3`. The image codecs are the PNG, JPEG, GIF, WebP, BMP and ICO decoders of `image` 0.25, with `moxcms` to bring color profiles to sRGB. Skia is not linked.
- [`src/loader.ts`](src/loader.ts) is the loader, exported as `@urivf/femtovg-web/loader`. It fetches the runtime, checks each file against the manifest, starts the module once per page and opens surfaces and view resource stores.

## Runtime

The package build writes these files to `dist/runtime`. Only an app that lists a femtovg profile in `urivf.renderProfiles` installs this package and serves them from `runtime/femtovg/`; other apps receive none of them. The build checks that femtovg, wgpu's GL backend (glow, naga) and Parley are linked into the module and that the lock file holds one wgpu and one naga, both 31.

| File | Content |
| --- | --- |
| `manifest.json` | Schema `urivf.femtovg/v1`, loader ABI, package version, pinned engine versions (`femtovg`, `wgpu`, `parley`, `wasmBindgen`) and the SHA-256 of both files below |
| `femtovg-web.mjs` | wasm-bindgen JavaScript bindings |
| `femtovg-web.wasm` | The module |
| `THIRD_PARTY_LICENSES.txt` | Every Rust crate linked into the module, with its license expression and license texts |

The module needs no WebAssembly SIMD. With SIMD a frame of the sample apps cost within 3% of the same, so the build leaves it off. Of the features Rust turns on for `wasm32-unknown-unknown`, reference types came to browsers last. A browser without one of them fails at `module`.

`loadFemtovg` rejects with a `FemtovgError` whose `stage` separates a bad manifest (`manifest`), a file that cannot be fetched (`missing-file`), a size or hash mismatch (`integrity`), a module that does not start (`module`) and a GPU the browser does not offer (`webgpu-unavailable`, `webgpu-adapter`, `webgpu-device`, `webgpu-surface`, `webgl2-context`, `webgl2-adapter`, `webgl2-device`, `webgl2-surface`). A missing API never opens the other one in its place, and `femtovg-webgl2` opens in a browser without `navigator.gpu`.

The WebGL2 path needs a canvas created by the window that loaded the runtime. A canvas from another window is rejected with `canvas-realm`. The module creates the WebGL2 context before wgpu does, with `alpha` and `premultipliedAlpha` on, and wgpu receives that context. wgpu's GL surface reports `Opaque` as its only composite mode, but it draws into an RGBA8 texture and copies it to the drawing buffer with its alpha, so the canvas composites over the DOM behind it as the premultiplied WebGPU surface does.

## Render pipelines compiled ahead

On WebGPU a browser compiles a render pipeline when a device first makes it, and shows no frame until that is done. femtovg keeps one pipeline for each combination of blend, stencil and clip state and makes it when a frame first draws with that combination, so a page that shows for the first time makes several at once. On a Galaxy S25 (Adreno, WebView 159) one takes about 150 ms: the Profile tab of Cupertino 2 made 17 the first time it was opened, and no frame was shown for 0.9 to 1.3 s. The second time nothing stops.

A pipeline asked for with `createRenderPipelineAsync` is compiled beside the frames, and Chromium keeps one pipeline for each content. The loader uses both in the journal of [`src/pipelines.ts`](src/pipelines.ts).

- Opening a surface, the module hands its device to the loader, which notes the descriptors that the device's `createShaderModule`, `createBindGroupLayout`, `createPipelineLayout` and `createRenderPipeline` receive. A shader or a layout is named by its kind and a hash of its descriptor. A surface draws the same with a journal and without one.
- The journal lasts in `localStorage` under `urivf:femtovg:pipelines`. It holds the shader sources and is about 60 KB. The next surface makes the journal's shaders and layouts again and asks for its pipelines with `createRenderPipelineAsync`: the first 20 at once, because the first frame waits for them, and the rest half as many at a time as there are cores (1 to 4). The compiled pipelines are held for as long as the device is, since the browser drops one that nothing holds.
- A first visit, with no journal kept, starts with the one the package holds, [`src/pipeline-seed.generated.ts`](src/pipeline-seed.generated.ts): the 63 pipelines a tour of the samples draws with. The canvas format it was recorded with is read as that of the browser that opens it.
- A pipeline that no surface makes for eight visits leaves the journal, and one of the seed after three. A journal holds at most 256, those the last visit made first, in the order it made them. Another runtime (the hashes of the manifest) drops the kept journal and starts from the seed. A pipeline the browser refuses is removed.
- The journal is on in Chromium-based browsers and WebViews only. A browser not known to keep one pipeline for each content might compile each twice.

On the same phone the frame time lost on the first visits of six tabs went from 1.3–3.6 s to 0.45–0.55 s (0.25 s on later visits), and the first frame was done 1.2 to 1.3 s after the page opened instead of 2.1 to 3.6 s. A new installation, with the seed alone, does the same.

Three cases remain. A page of an app that draws with a combination the seed lacks stops as before the first time, and is compiled ahead from the next visit on. A page entered before the journal is compiled (about 4 s after the app opens on that phone) waits for the pipelines that are not. `femtovg-webgl2` has no journal: WebGL2 links a program when it is first used, and the first visit of the same Profile tab has one frame of about 0.2 s.

Record the seed again after a change to a shader or to the state of a pipeline: build the samples Cupertino 2 and Testbed 3 for the Web, run `node Urivf/tests/femtovg-apps.browser.mjs pipelines --record`, then build the SDK and the samples again. Without `--record` it checks that the seed holds every pipeline the tour makes and that a second visit compiles ahead the journal the first one kept.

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

`drawNow` draws a region of a frame and returns its pixels before it returns, in the same rows. A host that shows part of a frame above a native view, as Android does with a blurred backdrop, needs them with the frame. This is the one call that waits for the GPU. A mapped WebGPU buffer settles only in a later task, so on WebGPU the region is drawn on an `OffscreenCanvas` of the same device, which a 2D canvas copies and reads; on WebGL2 it is a texture read with `readPixels`. The canvas of the surface keeps what it shows.

## Images and paragraphs

`registerImage` uploads premultiplied RGBA8 pixels once per surface; the image textures of a surface, captures included, share 256 MiB.

A paragraph never arrives as pixels. The paragraph command of a frame names, by id and generation, a layout the surface took with `registerStoredParagraph`. The scene takes the font, size, variation coordinates and glyph positions the layout chose: for each line the backgrounds, the shadows, the glyphs and the decorations, skipping the lines the clips and the target leave out. A missing paragraph or another generation fails with `frame-scene` before the GPU receives anything. The glyphs of a foreground paint with a blend mode are drawn run by run in a layer of that mode, which takes an offscreen texture when the mode reads what is under it, as `hardLight` does. A paragraph whose foreground or background paint has a shader or a filter, whose background paint has a blend mode, or whose foreground paint has a destructive blend mode such as `srcIn`, and a paragraph under a perspective transform, fail with `frame-unsupported`.

Glyphs are placed where SkParagraph draws them. The baseline is the rounded ascent below the top of the line. When the line follows an axis of the target, glyphs stand on whole device rows across the line and on quarter pixels along it; otherwise they stand on quarter pixels both ways. The store empties the hint programs in its copy of a font so that only the automatic hinter runs, as in the light FreeType hinting CanvasKit uses. An underline does not skip descenders.

- **Upright text** up to 92 device pixels an em comes from femtovg's glyph atlas, which grows by pages of 1 MiB and is made again once it passes 64 MiB. The canvas made then submits its frames as the surface was opened to.
- **Everything else** is a path: turned, slanted, unevenly stretched, stroked and larger text, and synthetic bold and italic. [`outline.rs`](rust/outline.rs) cuts those outlines, with Skia's widths for the bold and its slant for the italic. Text along an axis is still fitted to the pixel rows, except synthetic italic and text from 162 device pixels an em.
- **Color glyphs** are textures of the surface, 64 MiB in all. Bitmap emoji are uploaded with their halved sizes. COLR glyphs, version 0 and 1, are drawn once on the GPU by the scene converter ([`colr.rs`](rust/colr.rs)); their repeating and mirrored gradients are drawn with clamped ends.

femtovg paints the coverage of a glyph as it is, while Skia adjusts it to the color of the text. Dark text is therefore heavier than on Ganesh, and light text on a dark ground lighter. The smaller the text, the more it shows: black text has 26% more ink at 12 device pixels and 7% more at 40.

`takeTextureStats` reports the images and their bytes, the paragraphs the surface took, the glyph textures and their bytes, and the bytes of the glyph atlas. [work7](../../../history/26/12/20/work7-summary.md#skparagraph와-다른-경우) lists where the layout differs from SkParagraph.

## Shapes, clips and layers

A frame of shapes, clamped gradients, rectangle clips and rounded clips takes one render pass. An offscreen texture is added for each layer that has to stay a group, for a draw with a blend mode femtovg cannot give a single draw, such as `multiply`, and for a blur. On WebGPU these textures are used again by the next passes and frames: a browser frees a dropped texture only when it collects garbage, and new ones in every frame kept the GPU busy longer than the drawing did. femtovg takes no textures from outside, so [`passes.rs`](rust/passes.rs) answers `createTexture` of the surface's own device while a scene pass is recorded.

The command buffers of a frame go to the queue together, but on WebGPU a submission holds at most one scene. femtovg copies the vertices, indices and uniforms of every scene into the same buffers, inside the commands it returns. Submitted together, scenes lost triangles of glyphs and shapes on the WebGPU of a Galaxy S25 (Adreno 8xx, WebView 159). Submitted one at a time, or given buffers of their own, they were whole.

- **Edges** are antialiased by femtovg and differ from Ganesh within the pixel an edge crosses. The inner edges of a self-intersecting `evenOdd` path are up to a pixel wider. Fills narrower than about two pixels are drawn from a coverage mask made on the CPU, which keeps the weight of thin lines.
- **Gradients** are drawn with the clamp tile mode. `repeat`, `mirror` and `decal` are refused.
- **Images** repeat in both directions. The mirror and decal tile modes are refused, and cubic sampling is drawn as linear. A part of an image, such as a piece of a nine-patch, is copied into a texture of its own in the first frame that draws it and kept while it is drawn.
- **Clips** to a rectangle, an oval or a rounded rectangle with one radius are computed in the shader. Any other path, four different radii and nested rounded clips go through a coverage mask made on the CPU. It is kept while the clip stands still or moves by whole pixels, and made again, texture included, when it moves by part of a pixel or changes shape. A curved clip is antialiased even when the command asks for a hard edge.
- **Layers** are dropped when nothing in them can tell: opacity 1, `srcOver`, no filter, and only `srcOver` draws inside. A layer around a single draw is folded into it.
- **Shadows** of rounded rectangles and circles are two box gradients each, fitted to Ganesh's falloff, with no offscreen texture. Other casters draw their shape in a Gaussian blur layer, and so does every `MaskFilter.blur`. One such blur costs 0.05 to 0.15 ms of the main thread, several times what it costs Ganesh.

## Effects

On layers and backdrops, `dilate` and `erode` round scaled radii to device pixels and take per-channel maxima and minima along each nonzero axis. Pixels outside the input are transparent black. `linearToSrgb` and `srgbToLinear` convert straight RGB and premultiply the result. `colorMode` supports the supplied color over the input with `srcOver`. Composition runs the inner filter first. These WGSL passes require a positive uniform scale without rotation.

A `WgslEffectAsset` keeps the fields of the compiler's `effect.json` except `webgl2`, with `bindings: webgl2.bindings` at the top level. The full asset also works. Registration checks the WGSL entry point and bindings. The GPU builds the pipeline on first use.

A translucent unbounded blur, color matrix, filter above or composition of them groups the filtered result with its children. A nested backdrop read requires an isolated target. Bounded blur, variableBlur and WGSL scene effects mix only the filter, then draw the children. Destructive restores apply within the layer bounds and active clip.

- Image draws, nine-patches and image shaders apply paint alpha, color filtering and optional inversion on an offscreen texture. All nine patches share the filtered result.
- Runtime shader paints inverse-map the visible bounds to local axes and sample the result through the original affine transform. Rotation preserves the local origin. Singular transforms are refused.
- Difference clips use an enclosing contour for simple shapes and even-odd paths. General nonzero paths preserve winding through a coverage mask. Backdrop reads and clip restoration recover the excluded pixels from a saved texture.
- `clear`, `src`, `srcIn`, `dstIn`, `srcOut`, `dstATop` and `modulate` use a common WGSL pass with separate destination, painted geometry and coverage inputs. Transparent `src` clears only the shape. The pass preserves top-down rows and requires no CPU readback.

A matrix backdrop filter runs no program: the part of the frame drawn so far is drawn again through the matrix, over itself. A variable blur runs Gaussian passes along its ramp and then across it. `full` blurs the captured pixels and `quarter` a quarter-size copy. The other qualities blur both and add them where the device sigma passes from 4 to 8, each weighted by its share, so detail stays near the clear end; `dualKawase` draws these Gaussian levels in place of its pyramid. [Panel comparison](../../../sample/urivf-backdrop-opacity-app/README.md)

A layer with a matrix filter is drawn into a texture of its own and drawn back through the matrix, with the matrix's sampling quality. The texture covers what the matrix brings into the clip, so it also holds content outside the clip or the canvas, two pixels more on each side, and no more than the layer's bounds when it has them. A layer larger than twice the target, and than 2048 pixels, is drawn smaller. A matrix without an inverse draws nothing.

A program is registered once per surface with `registerProgram`: its WGSL, entry point and both binding layouts, as `urivf-wgsl` writes them. Frames carry only the program's ID and parameters. The scene builder plans a pass for each effect over intermediate textures: backdrop filters read what is already drawn, layer filters read the layer, and runtime shader paints render their colors in a pass of their own, which the draw then fills with. Both paths run the WGSL, which wgpu translates to GLSL on WebGL2. A program's GLSL artifact is not used, so an effect that has GLSL and no WGSL is refused on both profiles. The GLSL wgpu writes puts each uniform struct in a std140 block. std140 gives every column of a two-row matrix 16 bytes and ends a block on a 16-byte step, so sizes and offsets can differ from the WGSL layout. On the WebGL2 device the surface therefore binds the std140 parameter bytes a frame carries as they are, and hands wgpu the module with its uniform structs sized as std140 sizes them. On WebGPU the same bytes are copied into the WGSL layout. `submit` reports how many backdrops, layers, shader paints, built-in and app programs, and passes each frame needed.

## Several surfaces for one frame

`stage` builds and checks a frame without showing it, `present` shows the staged frame, and `discard` drops it. `submit` does both. When host views sit between parts of a frame, the SDK stages every part on its own surface before presenting any: a part that fails to stage leaves all surfaces on the previous frame.

A frame lands in part of the backing when the SDK keeps a larger backing across resizes: `submit` takes the backing size, the covered `left..right` and `0..bottom`, and the scale, and leaves the rest transparent. `maxDimension` is the largest width or height the GPU accepts; WebGPU asks the adapter for its full texture size. WebGL2 starts from `Limits::downlevel_webgl2_defaults()`, takes the context's texture and buffer limits, and applies the drawing buffer's limit as well.

`submit` fails before the GPU receives anything with `frame-decode`, `frame-scene`, `frame-unsupported`, `frame-glyphs`, `frame-size`, `frame-render` or `surface-lost`. Only `panic` leaves the frame's state unknown. Both paths learn that a frame is done from `Queue::on_submitted_work_done`. `poll` advances the device once without waiting and returns each finished frame once, so on WebGL2 it must be called for completions to arrive even when no new frame is submitted. A lost device or context reports none. A surface has no `finish` that waits for the GPU. The SDK never calls `GPUDevice.destroy()` on its device.

## Build and test

`npm run build:sdk` at the repository root compiles the crate with the locked dependencies, runs the pinned wasm-bindgen CLI and compiles the loader. Run the crate's unit tests from the repository root:

```powershell
cargo test --locked --manifest-path Urivf/engine/femtovg-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/femtovg-wire.test.mjs Urivf/tests/femtovg-pipelines.test.mjs Urivf/tests/engine-display.test.mjs Urivf/tests/engine-resources.test.mjs Urivf/tests/engine-text.test.mjs
node Urivf/tests/femtovg-surfaces.browser.mjs
node Urivf/tests/femtovg-ganesh.browser.mjs
```

[`femtovg-wire.test.mjs`](../../tests/femtovg-wire.test.mjs) runs the built module in Node and checks that it accepts and refuses the same frames as the TypeScript decoder. [`femtovg-pipelines.test.mjs`](../../tests/femtovg-pipelines.test.mjs) checks the journal of pipelines with a device that only counts its calls: what it keeps, what leaves with each visit, the order of compiling and the seed. [`engine-resources.test.mjs`](../../tests/engine-resources.test.mjs) decodes the [image fixtures](../../tests/images) with the same module and checks path queries and the references a capture holds. [`engine-text.test.mjs`](../../tests/engine-text.test.mjs) lays out Korean and English with fixed fonts and checks width changes, the cursor from an offset to a point and back, right-to-left text, emoji, a fallback font registered later, and WOFF and WOFF2 files. The `engine-*` tests run each case on the [Graphite module](../graphite-web/README.md) too, when it is built. [`femtovg-surfaces.browser.mjs`](../../tests/femtovg-surfaces.browser.mjs) needs a GPU that headless Chromium can use: it draws the same frames on WebGPU and WebGL2 and compares their pixels, checks that each surface draws with the wgpu backend of its profile, compares transparent, translucent and opaque areas over a checkered DOM in offscreen pixels and in a screenshot separately, then runs the SDK display through resizes, a GPU process crash or a lost WebGL2 context, and closing with frames in flight. It also compares the pixels of the browser decoder with those of the module codec, and draws and reads captures on the main surface and on a foreground surface. It checks that a refused frame leaves the canvas as it was. [`femtovg-ganesh.browser.mjs`](../../tests/femtovg-ganesh.browser.mjs) needs the same GPU: it draws 728 frames of shapes, gradients, images, blend modes, clips, layers, blurs, shadows, text and emoji with Ganesh, WebGPU and WebGL2, holds each group to a limit on its difference from Ganesh, and checks that frames of shapes and plain text take one pass. A group name as the argument runs that group alone, and `--save <folder>` writes the pictures.

`node Urivf/tests/femtovg-apps.browser.mjs <suite>` compares the built samples with Ganesh: `panels`, `testbed`, `cupertino`, `effects`, `magnifier` and `paths`. `frames` measures the main-thread time of a drawn frame. `pipelines` checks or records the seed above. Build the samples for the Web first, and run nothing else while measuring.

## License

Urivf-authored code uses BSD-3-Clause. The module links femtovg, wgpu, Parley, the image codecs and their dependencies under their own licenses, listed in the generated `THIRD_PARTY_LICENSES.txt`. [Urivf license](LICENSE.md)
