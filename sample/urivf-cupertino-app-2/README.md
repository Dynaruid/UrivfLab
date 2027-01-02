# Urivf Cupertino App 2

**English** | [한국어](README.ko.md)

A Urivf sample based on `DorotiLab/samples/DorotiCupertinoApp2`. The six tabs share a Cupertino widget tree across Web and Tauri.

- **Components** demonstrates buttons, a switch, a slider, an activity indicator, and an alert.
- **Profile** keeps the name and greeting when switching tabs.
- **Variable Blur** overlays a fixed 180-pixel region on a 60-row list. Change the strength or choose full-resolution Gaussian, adaptive, fast adaptive, fixed quarter-resolution, or Dual Kawase while scrolling.
- **Fonts** compares SUITE Variable, Roboto, and Galmuri11 with a continuous `wght` control and a multiline editor. Urivf loads SUITE Variable from the jsDelivr stylesheet in `web/index.html`. Roboto is the bundled default when the CDN is unavailable. Galmuri11 uses bundled TrueType files decompressed from the reference WOFF2 files.
- **Upload** previews up to eight selected or dropped files. Images are limited to 10 MiB each and UTF-8 or BOM-marked UTF-16 text to 1 MiB each. Desktop hosts with file-drop support also accept drops on the Upload tab. The preview list stays in the current app session.
- **Settings** follows the system appearance or uses a light or dark theme for the current session. It also shows the current runtime (host, operating system, web engine, architecture, and Urivf backend), isolation (cross-origin isolation, secure context, and `SharedArrayBuffer`), and rendering (the requested and active renderer and mode, the GPU when the renderer reports it, worker isolation, and CanvasKit memory). The Renderer menu holds the render profiles that `urivf.renderProfiles` in `package.json` put into the build, and the Render mode menu holds `auto`, `direct` and `worker-shared`. Each row shows the choice in use and opens its menu when tapped. Choosing another opens the app again with `?profile=` or `?renderMode=` in its address. Only the address holds the choice, so an app opened anew returns to the first profile and `auto`. A web engine without WebGPU cannot pick a WebGPU profile, and a renderer other than Ganesh cannot pick a worker mode.

The bottom tab bar is a horizontally scrolling row with a small gap between tabs. The tabs are centered while they fit. On a narrow screen you can drag the row, and the selected tab scrolls into view. [Tab bar code](src/scrollable-tab-bar.ts)

`targets.web.expandableView` is on in `package.json`. In Safari on an iPhone the toolbar collapses with the lists, and the app goes on behind it. Set it to `false` to turn this off without a change to the app's code. Add `?scrollLab` to the address for a Scroll Lab tab that tries this out. It has a long list with text fields and a slider, and opens a scroll view under a navigation bar, a short list, a sheet, a menu and a dialog. `&ruler=1` adds a ruler that shows whether the view leaves its place. [About the setting](../../Urivf/sdk/tooling/cli/README.md#expanding-the-view-behind-the-toolbar-of-a-mobile-browser) · [Code of the test page](src/expandable-view-page.ts)

## Run

Use the repository root after installing the [SDK prerequisites](../../README.md#run-testbed-3).

```powershell
npm run deploy "--" --target web --app Cupertino2
npm run deploy "--" --target windows --app Cupertino2
```

After supplying and installing the app, run `npm run dev:web` from this folder for development. Use `npm run dev "--" --target windows` for a Windows development window. [Platform commands](../../Urivf/sdk/tooling/cli/README.md)

To open it on a phone, use `npm run dev:web "--" --host <network address of the computer> --https`. Over `http://` it is very slow on an iPhone. [Opening the app in the browser of a phone](../../Urivf/sdk/tooling/cli/README.md#opening-the-app-in-the-browser-of-a-phone)

## Licenses

The reference sample uses the [Doroti BSD license](LICENSE.doroti). The font licenses cover bundled [Roboto](assets/fonts/LICENSE.roboto.txt) and [Galmuri](assets/fonts/LICENSE.Galmuri), and CDN-hosted [SUITE](assets/fonts/LICENSE.SUITE). The Cupertino package supplies the icon font and its notice.

See `package.json#urivf.platforms` for selected platforms. After SDK installation and initial `prepare`, open `android/` in Android Studio or `ios/App.xcodeproj` in Xcode.
