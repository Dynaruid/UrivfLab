# Backdrop opacity

**English** | [한국어](README.ko.md)

A Web app that compares how the render profiles draw the children of a translucent backdrop blur. Four panels draw an opaque white card inside a blur backdrop over colored stripes. **Backdrop alpha** cycles the backdrop's opacity through 50, 25, 100 and 75%. [Screen code](src/backdrop-opacity.ts)

| Panel | What it shows | Ganesh and Vello |
| --- | --- | --- |
| Opaque blur, child | The reference: backdrop opacity 1 | Same |
| Translucent blur, no child | Only the blur mixing in | Same |
| Translucent blur, child | A blur without bounds | Differ: the card is translucent on Ganesh and opaque on Vello |
| Translucent bounded blur, child | A blur with `bounds` | Same: the card is opaque |

Ganesh draws a blur without bounds as a Skia backdrop layer. The children draw inside that layer, so they take its opacity together with the blur. A blur with bounds runs as a scene effect: only the blur mixes in by the opacity, and the children draw after it. Vello draws both kinds the second way. At 50% the card's white face reads (150,210,196) on Ganesh and (255,255,255) on both Vello profiles.

No public widget makes a translucent blur backdrop. `RawMagnifier` alone folds an opacity into its backdrop layer, and it uses a matrix filter. The screen's `TranslucentBackdrop` sets the layer's opacity the same way.

Build and serve the app from the repository root, then open each profile.

```powershell
npm run build "--" --app sample/urivf-backdrop-opacity-app --target web
Set-Location sample/urivf-backdrop-opacity-app
npm run run:web "--" --port 5393
```

| Profile | Address |
| --- | --- |
| Ganesh WebGL2 | `http://127.0.0.1:5393/?profile=ganesh-webgl2` |
| Vello WebGPU | `http://127.0.0.1:5393/?profile=vello-webgpu&renderMode=direct` |
| Vello WebGL2 | `http://127.0.0.1:5393/?profile=vello-webgl2&renderMode=direct` |

## Why the results differ

In the formulas below, `B` is the content the backdrop filter reads, `F` is `B` blurred, `C` is the child and `α` is the backdrop's opacity. `C over X` is the child drawn over `X`.

### Ganesh, a blur without bounds: a Skia backdrop layer

Ganesh passes `saveBackdropFilter` to Skia as `saveLayer(paint, null, backdrop)`. Skia handles the call in this order. [replay.ts](../../Urivf/engine/skia-web/src/replay.ts)

1. It makes a new layer and fills it with `F`.
2. It draws the children into that layer, which then holds `C over F`.
3. On `restore` it composites the whole layer over the original content at the paint's opacity `α`.

The result is `α·(C over F) + (1−α)·B`. The opacity applies to the whole layer, so the blur and the children fade together. Where the opaque white card is, the result is `α·white + (1−α)·B`, and the stripes behind it show through.

### Ganesh, a blur with bounds: a scene effect

A blur with `bounds` is not a Skia filter. It is a scene effect that an SkSL program runs. At the top level of the display surface it is drawn in this order. [scene-effects.ts](../../Urivf/engine/skia-web/src/scene-effects.ts)

1. The area is captured from the surface and the effect runs on it.
2. The [`backdrop_mix`](../../Urivf/engine/skia-web/assets/shaders/backdrop_mix.sksl) shader computes `mix(B, F, α)`.
3. That result is drawn over the area with the `Src` blend.
4. A plain `save` follows, with no layer, and the children draw.

The result is `C over ((1−α)·B + α·F)`. The opacity was already used by the mix in step 2, and no layer wraps the children, so they draw opaque.

### Vello: an effect pass in both cases

Vello has no counterpart of Skia's backdrop layer, because a scene cannot read the pixels it has already drawn while it is still being drawn. The planner therefore cuts the frame at the backdrop filter and draws in this order. [plan.rs](../../Urivf/engine/vello-web/rust/plan.rs)

1. The scene up to the backdrop filter is drawn to an intermediate texture. This is `B`.
2. The clip area, widened by the blur radius (3σ), is captured, and two gaussian blur passes make the `F` texture.
3. The next scene starts with `B` as its first image. Within the clip, a solid color of alpha `α` drawn with `DestOut` reduces the content to `(1−α)·B`, and `F` is added at alpha `α` with `Plus`. The area now holds `(1−α)·B + α·F`.
4. Only a `save` is recorded, with no layer, and the children's draw commands continue in the same scene.

The scene builder turns a blur without bounds into the same effect with no `bounds`, and opens no layer around the children. `save_backdrop` in [scene.rs](../../Urivf/engine/vello-web/rust/scene.rs) does this conversion. So `α` is used only by the mix in step 3 and never reaches the children. The result is `C over ((1−α)·B + α·F)`, the same as Ganesh's scene effect.

Vello's effect path was modeled on Ganesh's scene effect path, and a blur without bounds was put on that same path. The backdrop layer that Skia handles itself was not carried over separately, so this is the one case where the results part.

### The panels in formulas

| Place | Skia backdrop layer | Scene effect and Vello |
| --- | --- | --- |
| Where there is no child | `(1−α)·B + α·F` | `(1−α)·B + α·F` |
| Over an opaque child | `α·C + (1−α)·B` | `C` |

Where there is no child the two formulas are the same, so the "Translucent blur, no child" panel matches. The stripe under the sampled point of the card is `B` = (44,165,137). With `α` = 0.5 the Skia formula gives 0.5·(255,255,255) + 0.5·(44,165,137) = (150,210,196), the value measured on Ganesh. With `α` = 0.25 it gives (97,188,167), also the measured value. With `α` = 1 both formulas give `C`, so the "Opaque blur, child" panel matches.

### Matching Skia on Vello

This approach is neither implemented nor tested. In place of the mix in step 3, open a Vello layer of opacity `α` within the clip, draw `F` into it as it is, draw the children, and close the layer on `restore`. That gives `α·(C over F) + (1−α)·B`. For now a backdrop filter inside a Vello layer is refused with `backdrop inside a layer drawn in place`, so a child with a backdrop filter of its own could not be drawn.
