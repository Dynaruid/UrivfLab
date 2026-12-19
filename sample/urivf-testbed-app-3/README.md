# Urivf Testbed 3

**English** | [한국어](README.ko.md)

This sample ports the default Material 3 gallery from `DorotiLab/samples/DorotiTestbedApp` to Urivf widgets. It opens on **Components** on first launch. The component gallery is split into two independently scrolling columns above 1000 logical pixels, and the navigation rail expands above 1500. Change the theme with one of nine seed colors or six bundled images.

Open **Settings** to check cross-origin isolation, secure context, and `SharedArrayBuffer` availability in the current window. **Rendering** shows the requested mode, the active renderer, and the active worker’s isolation status. To compare with automatic renderer selection on the web, open the app with `?renderMode=auto`. This app ships all three render profiles, so `?profile=vello-webgpu&renderMode=direct` or `?profile=vello-webgl2&renderMode=direct` opens the same build with Vello. The Vello profiles draw the widget, text field and dialog screens; text is drawn as paragraph images that the CanvasKit CPU surface renders. The Vello WebGL2 profile opens dialogs inside the app window instead of in separate windows. Backdrop filters, image filters and runtime shaders that ship a WGSL program are drawn on the GPU. An effect with only SkSL or GLSL stops the frame, and the error names the command and effect. When host views sit between Urivf layers, each layer is drawn on its own Vello surface and all of them show the same frame.

The Web and Tauri hosts send isolation headers on documents and workers. Android also opts its bundled app origin into WebView's isolated APIs. The renderer defaults to `direct`, and shared memory is available independently on capable hosts. **SharedArrayBuffer** checks that a cloned buffer shares its backing memory. With `?renderMode=auto`, **Active renderer** shows `worker-shared` when the document and worker also pass the round-trip probe.

**CanvasKit memory (app)** shows the heap used by the running engine. It reads `shared` for shared Wasm memory or `compatible` for private Wasm memory. Both work with `direct`.

Texture displays live frames on a canvas. Camera and WebCodecs depend on host support and permissions. On macOS and supported Windows 11 Tauri windows, **Acrylic window** toggles the blur behind the window.

**Document** shows short and long paragraphs in a narrow column. On the Vello profiles, a paragraph taller than one raster tile is rasterized only where it is on screen. Scrolling adds the tiles that come into view. [Document code](src/document-viewer.ts)

## Platform views

Open **Platform views** to try a host button and editor in the same scene as Urivf layers. **Next overlap case** cycles through ten arrangements, including full cover, interleaving, pointer pass-through, reversed order, and moving the editor. **Dispose controls** and **Create controls** exercise the host view lifecycle. Use **Open modal** and the **Urivf IME / native focus return** field to test focus and keyboard behavior. The stage scrolls horizontally in narrow windows.

The first **Platform views** scene blurs the checkerboard and editor text behind the overlay. Use **Disable backdrop blur** and **Enable backdrop blur** to compare the same area. The Web app uses an HTML backdrop layer over DOM controls. Windows Tauri blends the Win32 editor into the checkerboard inside the overlay, including along the editor's lower edge. On macOS and iOS the panel blurs the live native editor and the checkerboard together across the editor’s edge. Drag **Blur strength** to adjust the effect from 0 to 100%. On hardware-accelerated Android 12 and later, the panel blurs the live editor together with the checkerboard. Linux Tauri composites the GTK editor and checkerboard before applying the blur. Earlier Android versions apply the tint to the editor. [Scene code](src/platform-views-gallery.ts)

**Open editor and iframe demo** opens the separate `+` overlay, backdrop toggle, view reordering, and modal checks. The Web app accepts a `platformFrame` query parameter for an HTTP(S) fixture that sends a verified ready message. Tauri uses the bundled iframe document. This page also links to the dedicated system editor demo on native hosts. **Open Host services** opens the window, file, restoration, and scene examples. [Editor and iframe code](src/platform-views.ts)

## WebView

The navigation toolbar sits above the document. The floating panel starts visible and moves by its title bar. **Blur settings** controls blur, tint opacity, and tint color. **Follow theme** selects the light or dark tint. Moving the panel or changing its settings preserves the loaded document.

The **WebView** tab opens in HTML mode with live document blur. It supports the bundled interactive page, browser history, and **Read title with JS**. On the Web target, the address field opens HTTP(S) pages that permit embedding. On Windows Tauri, **Use WebView2** opens the bundled help documents on a separate native surface with **Tint settings** for the panel. [WebView code](src/webview-gallery.ts)

## Run

Run from the repository root. [SDK setup](../../README.md#run-testbed-3)

```powershell
npm run deploy "--" --target web --app Testbed3
npm run deploy "--" --target windows --app Testbed3
```

Supply the SDK before running the development server from this app directory.

```powershell
npm run build:sdk
npm run prepare:sample "--" --app sample/urivf-testbed-app-3
Set-Location sample/urivf-testbed-app-3
npm install --workspaces=false
npm run prepare:web
npm run typecheck
npm run dev:web
```

On Windows, run `npm run dev "--" --target windows` in the same app directory for Tauri development. On a Linux build host with GTK 3 and WebKitGTK 4.1 development packages, run the following from the supplied app directory.

```sh
npm run prepare:app -- --target linux
npm run build -- --target linux
npm run run -- --target linux
```

The native app uses an installed Korean fallback font on Windows, Android, Linux, iOS, and macOS. Windows uses Malgun Gothic. On Web, the app automatically downloads Noto Sans KR from Google Fonts when it first encounters a missing Hangul glyph. The first download requires a network connection.

## Credits

- The Material 3 examples follow DorotiTestbedApp and the Flutter samples. [Flutter license](LICENSE.flutter)
- The local sample photograph is by Mae Mu. [Unsplash photo](https://unsplash.com/photos/9002s2VnOAY)
- The six theme images come from the Flutter API documentation. [Image source](https://github.com/flutter/assets-for-api-docs/tree/main/assets/material) · [Asset license](assets/theme/LICENSE.txt)
- Roboto and the FFmpeg `testsrc2` video pattern come from the Doroti sample. [Roboto license](assets/fonts/LICENSE.roboto.txt)

See `package.json#urivf.platforms` for selected platforms. After SDK installation and initial `prepare`, open `android/` in Android Studio or `ios/App.xcodeproj` in Xcode.
