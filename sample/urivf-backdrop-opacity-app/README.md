# Backdrop opacity

**English** | [한국어](README.ko.md)

A Web app that compares how the render profiles draw the children of a translucent backdrop blur. Four panels draw an opaque white card inside a blur backdrop over colored stripes. **Backdrop alpha** cycles the backdrop's opacity through 50, 25, 100 and 75%. [Screen code](src/backdrop-opacity.ts)

| Panel | What it shows | The card |
| --- | --- | --- |
| Opaque blur, child | The reference: backdrop opacity 1 | Opaque |
| Translucent blur, no child | Only the blur mixing in | None |
| Translucent blur, child | A blur without bounds | Takes the layer opacity |
| Translucent bounded blur, child | A blur with `bounds` | Opaque |

An unbounded blur and its children are composited together. A bounded blur applies opacity to the filtered pixels first, and the children are drawn afterwards.

No public widget makes a translucent blur backdrop. `RawMagnifier` alone folds an opacity into its backdrop layer, and it uses a matrix filter. The screen's `TranslucentBackdrop` sets the layer's opacity the same way.

Build and serve the app from the repository root, then open each profile.

```powershell
npm run build "--" --app sample/urivf-backdrop-opacity-app --target web
Set-Location sample/urivf-backdrop-opacity-app
npm run run:web "--" --port 5393
```

The [femtovg renderer](../../Urivf/engine/femtovg-web/README.md) draws no text, layers or effects yet, so its two profiles stop at the first frame with an error that names what is missing.

| Profile | Address |
| --- | --- |
| Ganesh WebGL2 | `http://127.0.0.1:5393/?profile=ganesh-webgl2` |
| femtovg WebGPU | `http://127.0.0.1:5393/?profile=femtovg-webgpu&renderMode=direct` |
| femtovg WebGL2 | `http://127.0.0.1:5393/?profile=femtovg-webgl2&renderMode=direct` |

## Compositing and measured colors

For an opaque background B, filtered pixels F, child C and opacity α, the default srcOver blend gives these results.

| Filter | Composition | Opaque card |
| --- | --- | --- |
| Unbounded blur, color matrix or their composition | α·(C over F) + (1−α)·B | α·C + (1−α)·B |
| Bounded blur, variableBlur or WGSL scene effect | C over (α·F + (1−α)·B) | C |

[Ganesh](../../Urivf/engine/skia-web/src/replay.ts) uses a Skia backdrop layer in the first case. [femtovg](../../Urivf/engine/femtovg-web/rust/scene.rs) captures the background before opening the translucent layer. It draws F and the children in that order and composites once on restore. If a child reads the backdrop again, a separate target starts with F so the inner filter can sample it.

In Chromium at 960×800 and DPR 1, pixel (110, 44) from the third panel's top left showed the white card over RGB (44, 165, 137). Ganesh produced (97, 188, 167) at 25%, (150, 210, 196) at 50%, (202, 232, 225) at 75% and (255, 255, 255) at 100%.
