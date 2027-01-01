# palettev

The crate the `palettev-webgpu` and `palettev-webgl2` render profiles of Urivf fill and stroke with
([Urivf/engine/palettev-web](../../Urivf/engine/palettev-web)). It is
[femtovg](https://github.com/femtovg/femtovg), kept here so that its render pipelines can be made
before the first frame needs them.

## Source

| | |
| --- | --- |
| Repository | <https://github.com/femtovg/femtovg> |
| Commit | `117d34e312be2e9fd70dfe85d67fa9000adae26f` ("Prepare for 0.29.1 release") |
| Same as | `femtovg 0.29.1` on crates.io: `src` and `build.rs` are byte for byte the same |
| License | MIT or Apache-2.0, as femtovg: [LICENSE-MIT](LICENSE-MIT), [LICENSE-APACHE](LICENSE-APACHE) |

Taken from that commit: `src`, `build.rs`, `Cargo.toml`, `rustfmt.toml` and the two license
files. Not taken: the examples, the book, the tools and `tests/` (56 tests that need a native
GPU and a window library).

The unit tests inside `src` came along. For them to compile, two of femtovg's development
dependencies stay (`rand`, and `image` with PNG) and so does one file of the examples,
`examples/assets/RobotoFlex-VariableFont.ttf`, with its license `LICENSE-Roboto`. The tests
that read the other example font are behind the `textlayout` feature, which nothing here
builds.

## Changes

Only what is listed here differs from the commit above.

| File | Change |
| --- | --- |
| `Cargo.toml` | The package is named `palettev`. No examples or workspace, and only the development dependencies named above. Documentation tests are off, since the examples in the source name the crate `femtovg` |
| `src/renderer/wgpu/pipelines.rs` | New. The render pipelines of the wgpu renderer, see below |
| `src/renderer/wgpu.rs` | The draws ask `PipelineLibrary` for a pipeline by kind and options, where they filled in a key of states before. `WGPURenderer::warm` is new |

## Render pipelines

femtovg makes a render pipeline when a draw first needs one, and names it by the states of
that draw. Here a pipeline is named by its kind and its options, as the pipelines of
Impeller's `ContentContext` are (`src/renderer/wgpu/pipelines.rs`).

- **Kinds** (`PipelineKind`, 25) are the steps of a draw: what it tests and writes of the
  stencil, its topology and culling, and whether it writes color. They are fixed in code.
- **Options** (`PipelineOptions`) are what the pass and the draw command choose: the format
  of the target, whether the pass has a stencil, the blend, and whether the draw is under a
  clip shape or a coverage mask.
- `PipelineLibrary` keeps the pipelines made so far by kind and options, 512 at most, and
  lets go of those not drawn with for the longest.
- `made_ahead` lists 92 pipelines for the format of a screen: the default variant of every
  kind, and the variants apps draw with most. The forty at the head are what the first screen
  of an app draws with, and the engine holds the first frame until those are compiled.
  `WGPURenderer::warm` asks the device for each in that order and keeps none. It is for a
  device whose owner has the pipelines compiled beside the frames and hands the compiled one
  back when a draw asks, as the engine does on WebGPU. On WebGL2 wgpu 31 links one program for
  each pipeline, so the engine does not call it there.

What a frame draws is the same as with femtovg: the same pipelines are made, with the same
states.

## Following femtovg

When femtovg publishes a new version, read its changes since `117d34e` and carry over by hand
the ones that are needed. The changes of this crate are kept to the files in the table above so
that this stays possible.

## Tests

```sh
cargo test --lib --no-default-features --features wgpu,swash,debug_inspector
```

These are the features the engine builds the crate with. The tests run without a GPU.
`Cargo.lock` began as the engine's, so they run with the versions the engine links.
