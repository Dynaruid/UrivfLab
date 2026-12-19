# Urivf Vello for Web

**English** | [한국어](README.ko.md)

`@urivf/vello-web` draws Urivf Web frames with [Vello GPU](https://github.com/linebender/vello) on a browser canvas, through WebGPU or WebGL2. The [SDK](../../sdk/README.md) selects it with the `vello-webgpu` and `vello-webgl2` render profiles and keeps using [`@urivf/skia-web`](../skia-web/README.md) for text and resources.

The renderer is not qualified yet. It draws clear, save and restore, affine transforms, intersecting rectangle clips, solid rectangles and nested pictures. A rounded rectangle whose corners are all square counts as a rectangle. Every other command is skipped and reported per frame with its Web frame wire opcode.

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

## Build and test

`npm run build:sdk` at the repository root compiles the crate with the locked dependencies, runs the pinned wasm-bindgen CLI and compiles the loader. Run the crate's unit tests from the repository root:

```powershell
cargo test --locked --manifest-path Urivf/engine/vello-web/Cargo.toml --target-dir Urivf/platform/.cache/cargo
```

## License

Urivf-authored code uses BSD-3-Clause. The module links Vello, wgpu and their dependencies under their own licenses, listed in the generated `THIRD_PARTY_LICENSES.txt`. [Urivf license](LICENSE.md)
