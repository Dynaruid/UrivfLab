# Urivf rendering engine

Browsers and Tauri WebViews share the CanvasKit renderer in `skia-web/`. The SDK frontend loads `@urivf/skia-web/library` for text layout and frame rendering. The direct and worker paths use the same implementation. [SDK entry point](../sdk/src/frontend/dom/application.ts) · [Renderer source](skia-web/src/library.ts)

Run `npm run build:skia` from the repository root to build the renderer.

For native platform views, the Tauri host builds and composites the foreground above OS controls. The CLI resolves the installed [Urivf foreground feature package](../../packages/skia-foreground/urivf/).

Standalone Rust checks live under `Urivf/eng/`. [Contract tests](../eng/engine-contracts/) · [Windows precision trackpad probe](../eng/precision-probe/)
