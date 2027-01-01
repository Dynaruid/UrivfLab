# Urivf palettev for Web

**English** | [한국어](README.ko.md)

`@urivf/palettev-web` draws Urivf Web frames with [palettev](../../../packages/palettev/README.md) on a browser canvas, through WebGPU or WebGL2; one wgpu executor draws both. The [SDK](../../sdk/README.md) selects it with the `palettev-webgpu` and `palettev-webgl2` render profiles. The module decodes images, answers path queries and lays paragraphs out itself. A palettev view loads no CanvasKit.

The renderer is optional; `ganesh-webgl2` is the default profile. It draws shapes, gradients, images, blend modes, clips, layers, shadows, blurs, text, effects and captures, and each kind has been compared with Ganesh pixel by pixel. What it draws differently or not at all is listed under [text](#images-and-paragraphs), [shapes](#shapes-clips-and-layers) and [effects](#effects).

A frame passes two checks before the GPU receives any of it, so no frame is drawn with parts missing:

- The scene builder reads every command. It takes all the kinds above and refuses what no part of the engine draws, such as an SkSL program without WGSL or a destructive blend with a blur mask. The error names the first such command, the pictures around it, the effect and the opcodes of all of them. The SDK keeps this classification in [`palettev/support.ts`](../../sdk/src/backends/browser/palettev/support.ts), and the crate tests check the module against it.
- The draws of a scene are recorded in a list ([`draws.rs`](rust/draws.rs)) and reach palettev only when the frame is presented, because palettev cannot take a draw back. A frame whose layers would need more texture memory than palettev is allowed is refused there with `frame-size`.

## Contents

- [`rust/`](rust/lib.rs) is the crate. One `wasm32-unknown-unknown` module holds both GPU paths: palettev with its `wgpu` and `swash` features, and wgpu 31 with its `webgpu` and `webgl` backends. palettev draws on the device a surface opened, into the textures the engine gives it; the engine owns the textures, the order of the passes and the submission. Opening a surface creates an `Instance` with the one backend of its profile, and an adapter that draws with another stops with `backend-mismatch`. A surface's `backend` is the backend that draws it, and its `api` the API of the profile that asked. The module is compiled with `opt-level = 3`. The image codecs are the PNG, JPEG, GIF, WebP, BMP and ICO decoders of `image` 0.25, with `moxcms` to bring color profiles to sRGB. Skia is not linked.
- [`src/loader.ts`](src/loader.ts) is the loader, exported as `@urivf/palettev-web/loader`. It fetches the runtime, checks each file against the manifest, starts the module once per page and opens surfaces and view resource stores.

## Runtime

The package build writes these files to `dist/runtime`. Only an app that lists a palettev profile in `urivf.renderProfiles` installs this package and serves them from `runtime/palettev/`; other apps receive none of them. The build checks that palettev, wgpu's GL backend (glow, naga) and Parley are linked into the module and that the lock file holds one wgpu and one naga, both 31.

| File | Content |
| --- | --- |
| `manifest.json` | Schema `urivf.palettev/v1`, loader ABI, package version, pinned engine versions (`palettev`, `wgpu`, `parley`, `wasmBindgen`) and the SHA-256 of both files below |
| `palettev-web.mjs` | wasm-bindgen JavaScript bindings |
| `palettev-web.wasm` | The module |
| `THIRD_PARTY_LICENSES.txt` | Every Rust crate linked into the module, with its license expression and license texts |

The module needs no WebAssembly SIMD. With SIMD a frame of the sample apps cost within 3% of the same, so the build leaves it off. Of the features Rust turns on for `wasm32-unknown-unknown`, reference types came to browsers last. A browser without one of them fails at `module`.

`loadPalettev` rejects with a `PalettevError` whose `stage` separates a bad manifest (`manifest`), a file that cannot be fetched (`missing-file`), a size or hash mismatch (`integrity`), a module that does not start (`module`) and a GPU the browser does not offer (`webgpu-unavailable`, `webgpu-adapter`, `webgpu-device`, `webgpu-surface`, `webgl2-context`, `webgl2-adapter`, `webgl2-device`, `webgl2-surface`). A missing API never opens the other one in its place, and `palettev-webgl2` opens in a browser without `navigator.gpu`.

The WebGL2 path needs a canvas created by the window that loaded the runtime. A canvas from another window is rejected with `canvas-realm`. The module creates the WebGL2 context before wgpu does, with `alpha` and `premultipliedAlpha` on, and wgpu receives that context. wgpu's GL surface reports `Opaque` as its only composite mode, but it draws into an RGBA8 texture and copies it to the drawing buffer with its alpha, so the canvas composites over the DOM behind it as the premultiplied WebGPU surface does.

## Render pipelines compiled ahead

On WebGPU a browser compiles a render pipeline when a device first makes it, and shows no frame until that is done. On a Galaxy S25 (Adreno, WebView 159) one takes about 150 ms: made where they are drawn, the 17 pipelines of the Profile tab of Cupertino 2 stop the frames for 0.9 to 1.3 s the first time the tab is opened. A pipeline asked for with `createRenderPipelineAsync` is compiled beside the frames.

[palettev](../../../packages/palettev/README.md#render-pipelines) names its pipelines in code, as 25 kinds and their variants, and asks for 92 when a surface opens: the default variant of every kind and the variants apps draw with most. The module adds those of its capture and composite passes and of the seven built-in effects, so a surface asks for 101 ahead; the pipeline of an effect program of the app is asked for when the app registers it. [`src/pipelines.ts`](src/pipelines.ts) of the loader takes these requests.

- **Declarations** — Opening a surface, the module hands its device to the loader and is given a function that opens and closes a declaration. While one is open, a `createRenderPipeline` asked of the device is asked of the browser with `createRenderPipelineAsync`, and the caller is handed an object nothing draws with. A draw that later asks for a pipeline of the same content is handed the compiled one. Nothing relies on the browser keeping one pipeline for each content. The compiled pipelines are held for as long as the device is.
- **Order** — Of what a surface opens with, the first 41 start first and the rest are asked for half as many at a time as there are cores (1 to 4). The first 41 are what the first screens of the samples draw with: the capture of a backdrop, the variants of triangles and strips in a pass without a stencil, then what is drawn under no clip in a pass with one. The fragment shader is most of what a pipeline takes to compile. A browser uses its result again for the next pipeline of the same shader, but of several asked for together each compiles it. So one pipeline of each shader is asked for first, and the others of that shader when it is done. An effect of the app, declared later, goes ahead of what is left.
- **Waiting** — A frame that draws with a pipeline still being compiled has the browser compile it again, inside the frame. So a declaration has a number, and the module tells which declarations a staged frame draws with (`awaited`): the one the surface opened with, and those of the effect, capture and composite passes the frame runs. While the first 41 of one are being compiled `submit` of the display returns the frame as `busy`, and takes the same frame again when they are done. A newly built frame is staged once while it waits, which starts the pipelines of the effects it runs. `canBuildFrame` holds nothing back, so the page builds its widgets beside the compiling. It waits 5 s at most.
- **Journal** — Some pipelines are still made inside a frame: one no declaration named (`unseen`), and one that was declared but whose turn had not come when the frame did (`late`). The loader keeps both, with the descriptors of their shaders and layouts, in `localStorage` under `urivf:palettev:pipelines`, and the next surface compiles them with its first 41, so the first frame waits for them. One that no visit draws with for eight visits leaves, and a journal holds 256 at most. Another runtime (the hashes of the manifest) drops the journal, and a pipeline the browser refuses is removed. The package holds no journal of its own: nothing is recorded after a change to a shader or to the state of a pipeline.
- **Counts** — `RenderTelemetry.pipelines` tells how many pipelines the surfaces of the page asked for ahead (`declared`), how many a draw found compiled (`ahead`), and `late` and `unseen`. The last two were made inside a frame.
- This is on in Chromium-based browsers and WebViews and in Firefox. A browser it was not checked in makes each pipeline where it is drawn, as before.

A tour of each sample in Chromium 156 on Windows, with empty storage:

| Sample | Asked ahead | Drawn | Made inside a frame |
| --- | --- | --- | --- |
| Cupertino 2, six tabs, a dialog and a menu | 101 | 58 | 0 |
| Cupertino 2 in the dark, a menu | 101 | 37 | 0 |
| Testbed 3 | 101 | 34 | 0 |
| Testbed 3, platform views and scene effects (three surfaces) | 305 | 35 | 1 |
| Backdrop Opacity | 101 | | 0 |
| Shallow Water | 106 | | 0 |

Three cases remain.

- A frame waits for the first 41 only. An app that draws at once with a variant further down, such as one under a clip shape or a mask in a pass with a stencil, makes it inside a frame. The first screens of the four samples make none, in Chromium 156 and in Firefox 159.
- The foreground canvas of a platform view opens with a device of its own while the app runs, and draws a frame at once: some may be `late`, as the 1 above.
- `palettev-webgl2` makes nothing ahead. WebGL2 links a program where its pipeline is made, and wgpu 31 links one for every pipeline, also of the same shaders. With the list made ahead, 87 pipelines then, Cupertino 2 linked 90 programs before its first frame, and without it 13.

`node Urivf/tests/palettev-apps.browser.mjs pipelines` checks for each sample that the first screen makes no pipeline inside a frame, that no pipeline of an effect is made where it is first drawn, that a second visit makes none of those the first one made inside a frame, and that the GPU refused none. It prints the counts of the table above.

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

- **Upright text** up to 92 device pixels an em comes from palettev's glyph atlas, which grows by pages of 1 MiB and is made again once it passes 64 MiB. The canvas made then submits its frames as the surface was opened to.
- **Everything else** is a path: turned, slanted, unevenly stretched, stroked and larger text, and synthetic bold and italic. [`outline.rs`](rust/outline.rs) cuts those outlines, with Skia's widths for the bold and its slant for the italic. Text along an axis is still fitted to the pixel rows, except synthetic italic and text from 162 device pixels an em.
- **Color glyphs** are textures of the surface, 64 MiB in all. Bitmap emoji are uploaded with their halved sizes. COLR glyphs, version 0 and 1, are drawn once on the GPU by the scene converter ([`colr.rs`](rust/colr.rs)); their repeating and mirrored gradients are drawn with clamped ends.

palettev paints the coverage of a glyph as it is, while Skia adjusts it to the color of the text. Dark text is therefore heavier than on Ganesh, and light text on a dark ground lighter. The smaller the text, the more it shows: black text has 26% more ink at 12 device pixels and 7% more at 40.

`takeTextureStats` reports the images and their bytes, the paragraphs the surface took, the glyph textures and their bytes, and the bytes of the glyph atlas. [work7](../../../history/26/12/20/work7-summary.md#skparagraph와-다른-경우) lists where the layout differs from SkParagraph.

## Shapes, clips and layers

A frame of shapes, clamped gradients, rectangle clips and rounded clips takes one render pass. An offscreen texture is added for each layer that has to stay a group, for a draw with a blend mode palettev cannot give a single draw, such as `multiply`, and for a blur. On WebGPU these textures are used again by the next passes and frames: a browser frees a dropped texture only when it collects garbage, and new ones in every frame kept the GPU busy longer than the drawing did. palettev takes no textures from outside, so [`passes.rs`](rust/passes.rs) answers `createTexture` of the surface's own device while a scene pass is recorded.

The command buffers of a frame go to the queue together, but on WebGPU a submission holds at most one scene. palettev copies the vertices, indices and uniforms of every scene into the same buffers, inside the commands it returns. Submitted together, scenes lost triangles of glyphs and shapes on the WebGPU of a Galaxy S25 (Adreno 8xx, WebView 159). Submitted one at a time, or given buffers of their own, they were whole.

- **Edges** are antialiased by palettev and differ from Ganesh within the pixel an edge crosses. The inner edges of a self-intersecting `evenOdd` path are up to a pixel wider. Fills narrower than about two pixels are drawn from a coverage mask made on the CPU, which keeps the weight of thin lines.
- **Gradients** are drawn with the clamp tile mode. `repeat`, `mirror` and `decal` are refused.
- **Images** repeat in both directions. The mirror and decal tile modes are refused, and cubic sampling is drawn as linear. A part of an image, such as a piece of a nine-patch, is copied into a texture of its own in the first frame that draws it and kept while it is drawn.
- **Clips** to a rectangle, an oval or a rounded rectangle with one radius are computed in the shader. Any other path, four different radii and nested rounded clips go through a coverage mask made on the CPU. It is kept while the clip stands still or moves by whole pixels, and made again, texture included, when it moves by part of a pixel or changes shape. A curved clip is antialiased even when the command asks for a hard edge.
- **Layers** are dropped when nothing in them can tell: opacity 1, `srcOver`, no filter, and only `srcOver` draws inside. A layer around a single draw is folded into it.
- **Shadows** of rounded rectangles and circles are two box gradients each, fitted to Ganesh's falloff, with no offscreen texture. Other casters draw their shape in a Gaussian blur layer, and so does every `MaskFilter.blur`. One such blur costs 0.05 to 0.15 ms of the main thread, several times what it costs Ganesh. Where the sigma is 8 device pixels or more and the layer holds one solid fill, the shape is drawn into a texture reduced until the sigma is 4 to 6 of its pixels, blurred there, and stretched back in the color of the fill. A shape clip around nothing but such a blur needs no coverage mask: the outline of the clip is filled with the blur. The shadow of a Cupertino menu is drawn this way in every frame of its opening.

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
cargo test --locked --manifest-path Urivf/engine/palettev-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/palettev-wire.test.mjs Urivf/tests/palettev-pipelines.test.mjs Urivf/tests/engine-display.test.mjs Urivf/tests/engine-resources.test.mjs Urivf/tests/engine-text.test.mjs
node Urivf/tests/palettev-surfaces.browser.mjs
node Urivf/tests/palettev-ganesh.browser.mjs
```

[`palettev-wire.test.mjs`](../../tests/palettev-wire.test.mjs) runs the built module in Node and checks that it accepts and refuses the same frames as the TypeScript decoder. [`palettev-pipelines.test.mjs`](../../tests/palettev-pipelines.test.mjs) checks the pipelines compiled ahead with a device that only counts its calls: declarations and what a frame waits for, what the journal keeps, what leaves with each visit, and the order of compiling. [`engine-resources.test.mjs`](../../tests/engine-resources.test.mjs) decodes the [image fixtures](../../tests/images) with the same module and checks path queries and the references a capture holds. [`engine-text.test.mjs`](../../tests/engine-text.test.mjs) lays out Korean and English with fixed fonts and checks width changes, the cursor from an offset to a point and back, right-to-left text, emoji, a fallback font registered later, and WOFF and WOFF2 files. The `engine-*` tests run each case on the [Graphite module](../graphite-web/README.md) too, when it is built. [`palettev-surfaces.browser.mjs`](../../tests/palettev-surfaces.browser.mjs) needs a GPU that headless Chromium can use: it draws the same frames on WebGPU and WebGL2 and compares their pixels, checks that each surface draws with the wgpu backend of its profile, compares transparent, translucent and opaque areas over a checkered DOM in offscreen pixels and in a screenshot separately, then runs the SDK display through resizes, a GPU process crash or a lost WebGL2 context, and closing with frames in flight. It also compares the pixels of the browser decoder with those of the module codec, and draws and reads captures on the main surface and on a foreground surface. It checks that a refused frame leaves the canvas as it was. [`palettev-ganesh.browser.mjs`](../../tests/palettev-ganesh.browser.mjs) needs the same GPU: it draws 728 frames of shapes, gradients, images, blend modes, clips, layers, blurs, shadows, text and emoji with Ganesh, WebGPU and WebGL2, holds each group to a limit on its difference from Ganesh, and checks that frames of shapes and plain text take one pass. A group name as the argument runs that group alone, and `--save <folder>` writes the pictures.

`node Urivf/tests/palettev-apps.browser.mjs <suite>` compares the built samples with Ganesh: `panels`, `testbed`, `cupertino`, `effects`, `magnifier` and `paths`. `frames` measures the main-thread time of a drawn frame. `pipelines` checks the pipelines compiled ahead, as above. Build the samples for the Web first, and run nothing else while measuring.

## License

Urivf-authored code uses BSD-3-Clause. The module links palettev, wgpu, Parley, the image codecs and their dependencies under their own licenses, listed in the generated `THIRD_PARTY_LICENSES.txt`. [Urivf license](LICENSE.md)
