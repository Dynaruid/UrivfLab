# Urivf Skia Graphite for Web

**English** | [한국어](README.ko.md)

`@urivf/graphite-web` draws Urivf Web frames with [Skia Graphite](https://skia.org/) on a browser canvas, through WebGPU alone. The [SDK](../../sdk/README.md) selects it with the `graphite-webgpu` render profile. The module lays text out with SkParagraph, decodes images, draws captures and answers path queries itself. A Graphite view loads no CanvasKit and no femtovg, and opens no WebGL2 context.

The renderer is optional; `ganesh-webgl2` is the default profile. The Ganesh renderer ([`replay.ts`](../skia-web/src/replay.ts)) is its reference, and each kind of frame has been compared with it pixel by pixel. What it draws differently is listed under [differences from Ganesh](#differences-from-ganesh), and what it refuses in [`graphite/support.ts`](../../sdk/src/backends/browser/graphite/support.ts).

## Browsers

The module needs WebGPU, WebAssembly tail calls and WebAssembly exception handling with `exnref`: Chrome and Edge 137, Firefox 131 with WebGPU, Safari 18.4 with WebGPU, or later. An older browser fails at `module` before it downloads the module, and one without WebGPU fails at `webgpu-unavailable`. The SDK never opens another profile in its place. An app that must open there lists `ganesh-webgl2` too and chooses the profile itself.

## Contents

- [`rust/`](rust/lib.rs) is the crate: rust-skia 0.159.0 (Skia m159) with its `wgpu-31` feature, wgpu 31.0.1 with its `webgpu` backend, and SkParagraph with ICU's data. Skia draws on the device wgpu opened and straight into the texture of the canvas; no pixels are copied between the two. `curve`, `effect`, `program` and `spec` read what the SDK writes and do not know Skia, so `cargo test` runs them on the host without building it.
- [`../frame-wire/`](../frame-wire/rust/lib.rs) reads Web wire v2. This crate and [`@urivf/femtovg-web`](../femtovg-web/README.md) compile the same reader.
- [`src/loader.ts`](src/loader.ts) is the loader, exported as `@urivf/graphite-web/loader`. It fetches the runtime, checks each file against the manifest, starts the module once per page and opens surfaces and view resource stores. Its functions are those of the femtovg loader, and [one set of SDK classes](../../sdk/src/backends/browser/engine/backend.ts) drives either.

## Runtime

The build writes these files to `runtime/`. An app that lists `graphite-webgpu` in `urivf.renderProfiles` serves them from `runtime/graphite/`; other apps receive none of them.

| File | Content |
| --- | --- |
| `manifest.json` | Schema `urivf.graphite/v1`, loader ABI, package version, pinned engine versions (`skia`, `skiaSafe`, `wgpu`, `wasmBindgen`) and the SHA-256 of both files below |
| `graphite-web.mjs` | wasm-bindgen JavaScript bindings |
| `graphite-web.wasm` | The module, 9.4 MB (3.6 MB with gzip) |
| `THIRD_PARTY_LICENSES.txt` | Skia, the libraries built with it, the C and C++ runtime and every Rust crate linked into the module |

`loadGraphite` rejects with a `GraphiteError` whose `stage` is one of `manifest`, `missing-file`, `integrity`, `module`, `webgpu-unavailable`, `webgpu-adapter`, `webgpu-device` and `webgpu-surface`.

## Frames

A surface reads the bytes of `encodeFrame(frame, resolve, { format: 'web', sksl: true })`: the femtovg wire, in which an SkSL effect keeps its source.

1. `stage` reads every command, builds the Skia objects and prepares what needs the GPU: images, captures and WGSL pipelines. A command the renderer does not draw fails here with `frame-unsupported`, which names the commands, their pictures and the profile. The canvas keeps what it shows.
2. `present` takes the texture of the canvas, records the scene and submits it. A canvas shows whatever its texture holds when the task ends, so nothing that can be refused is left for this step. If Skia still refuses a recording, the surface reports `surface-lost` and the SDK opens another.
3. `poll` returns each frame once its work on the queue is done.

`submit` does the first two. A closed surface keeps its Skia context until the queue has finished with it, as Skia ends the module when a context goes while work is outstanding.

The limits and the capture calls are those of the femtovg module. The image textures of a surface share 256 MiB; a view holds at most 1024 images, 256 MiB of them, and 64 fonts. [View resources](../femtovg-web/README.md#view-resources) · [Captures](../femtovg-web/README.md#captures)

## Effects

- **SkSL** runs in Skia: shaders of a paint with float uniforms and child images, and layer or backdrop effects of the SDK and of an app.
- **WGSL** runs in a render pass of its own on the same queue. What Skia recorded so far is submitted, the pass reads it, and the recording goes on with the result as an image. An effect that has both runs its SkSL.
- An effect that has only a WebGL2 program is refused before the frame reaches the GPU.
- `blur`, bounded `blur`, `variableBlur`, color, matrix, morphology and composed filters draw as in Ganesh, the variable blur with the same SkSL and levels.

## Differences from Ganesh

Text, emoji, color layers and turned text have the same pixels. The rest differs by rounding, apart from these:

- **Edges** — Graphite smooths the edge of every slanted line and curve, also when `isAntiAlias` is false. The coverage of slopes, thin curves, hairlines and path clips differs slightly.
- **Scene filters** — A bounded blur, a variable blur or a runtime filter on a command that saves no layer, such as `drawImageRect`, is refused. Ganesh draws the command without the filter.
- **WGSL paints** — A shader that has only WGSL is refused on the paint of a layer and of a text.
- **Text** — This module carries a newer Skia than CanvasKit 0.42. The caret inside an `fi` ligature and the position beside an ellipsis differ. A text whose paint samples a capture fails when it is laid out.
- **Shadows** — The module cuts the curves of an outline into lines before Skia draws its shadow. Without its GL code Skia takes the control points of a curve for points of the outline, which made shadows darker.

## Build and test

Skia takes about ten minutes to compile, so `npm run build:sdk` leaves the module alone. An app that lists `graphite-webgpu` builds it through `npm run build` or `npm run prepare:sample`. Every sample in this repository lists it, so building a sample needs the tools below. To build the module alone, run at the repository root:

```powershell
npm run build --workspace @urivf/graphite-web
```

When [WASI SDK 33](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-33) is absent, the build downloads it into `Urivf/.cache/wasi-sdk`: 655 MB on Windows, about 190 MB on Linux and macOS. `npm run cleanup -- --execute` deletes that folder. To keep one SDK across cleanups, unpack it outside the repository and set `WASI_SDK_PATH` to its folder. The build also needs, and names when absent, libclang (the one of the WASI SDK does) and the `wasm32-unknown-unknown` target of Rust.

### Skia

The build takes Skia from the first of these it finds:

1. **An archive on this machine.** A build that compiles Skia keeps the libraries, the bindings and Skia's license texts as one archive of about 10 MB. The folder is `%LOCALAPPDATA%\Urivf\skia-binaries` on Windows, `~/Library/Caches/Urivf/skia-binaries` on macOS and `$XDG_CACHE_HOME/Urivf/skia-binaries` (`~/.cache` by default) on Linux; `URIVF_SKIA_BINARIES` names another. The cleanup leaves it unless it runs with `--scope DeveloperCaches` or `--scope All`.
2. **The archive this repository pins.** [`skia-binaries.json`](../../eng/skia-binaries.json) lists an address, a size and a SHA-256 for each build of Skia that was [published](#publishing-a-skia-archive). The build downloads the one for its inputs, keeps it only if its bytes are the pinned ones, and compiles Skia if they are not. `URIVF_SKIA_DOWNLOAD=0` turns the download off.
3. **The source.** This needs Python 3 and ninja as well, and takes about ten minutes on a 16-thread laptop. `FORCE_SKIA_BUILD=1` chooses it whatever is kept.

With an archive, a build that has nothing else of Skia takes about a minute. Later builds take seconds.

An archive is named for a fingerprint of what decides the libraries: the versions and checksums of `skia-bindings`, `skia-safe` and `bindgen` in [`Cargo.lock`](Cargo.lock), the features of the crate, its optimization level, the release of the WASI SDK with its LLVM and libc revisions, and what the environment adds to them (`SKIA_GN_ARGS`, `CXXFLAGS` and the like). No path and no host is in it: an archive made on Linux builds the module on Windows. When one of these changes, no archive has the name and Skia is compiled. `node Urivf/eng/skia-binaries.mjs` prints the inputs, the fingerprint and the archive the build would use.

### Publishing a Skia archive

[`skia-binaries.yml`](../../../.github/workflows/skia-binaries.yml) compiles Skia on `ubuntu-24.04` with the same script, builds the module once more from the archive alone, signs a provenance attestation for the archive and attaches it to a prerelease named `skia-binaries-<rust-skia version>-<run>`. It runs when it is started by hand and when a file the fingerprint comes from changes on `main`. A fingerprint that is already pinned builds nothing.

A published archive is used only once this repository pins it:

```powershell
gh release download <tag> -R Dynaruid/UrivfLab -p "skia-binaries-*.tar.gz"
gh attestation verify <file> -R Dynaruid/UrivfLab
```

The attestation names the workflow and the commit that built the file. Then copy the entry in the release notes into `archives` of `skia-binaries.json` and commit it. That commit decides which binary a build trusts; a build checks the size and the digest and needs neither `gh` nor a GitHub account.

### Tests

```powershell
cargo test --locked --manifest-path Urivf/engine/graphite-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
node --test Urivf/tests/engine-display.test.mjs Urivf/tests/engine-resources.test.mjs Urivf/tests/engine-text.test.mjs Urivf/tests/graphite-text.test.mjs
node Urivf/tests/femtovg-surfaces.browser.mjs --renderer graphite
node Urivf/tests/femtovg-ganesh.browser.mjs --renderer graphite
node Urivf/tests/render-backends.browser.mjs
node Urivf/tests/femtovg-apps.browser.mjs cupertino --profiles ganesh-webgl2,graphite-webgpu
```

The Node tests start the built module without a GPU and are skipped when it is not built; [`graphite-text.test.mjs`](../../tests/graphite-text.test.mjs) compares paragraph layouts with those of CanvasKit. The browser checks need a GPU that headless Chromium can use. The last one needs samples built with both profiles.

## License

Urivf-authored code uses BSD-3-Clause. The module links Skia, wgpu and their dependencies under their own licenses, listed in the generated `THIRD_PARTY_LICENSES.txt`. [Urivf license](LICENSE.md)
