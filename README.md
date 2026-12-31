# UrivfLab

**URIVF** · Unified Rendering & Interactive View Framework

**English** | [한국어](README.ko.md)

Urivf brings Flutter's widget and rendering model to TypeScript. React DOM hosts the shared widget tree and CanvasKit/Ganesh renders it by default. An app uses `src/index.tsx` for its UI and `backend/src/lib.rs` for shared Rust commands. The Web target calls Rust through Wasm. The Tauri target links it into the generated native host.

Select app platforms with `--platforms web,android,windows` at creation. See the [CLI guide](Urivf/sdk/tooling/cli/README.md) for v4 migration and IDE builds.

## Run Testbed 3

Use Node.js 26 or later, npm 11 and Rust 1.97 or later. `npm install` installs the pinned CanvasKit runtime. Install the Rust Wasm target when building the SDK from source. If the SDK needs new Wasm bindings, the build uses wasm-bindgen-cli 0.2.130 from the repository tool cache or PATH and installs it into the tool cache when needed. [CanvasKit runtime](Urivf/engine/skia-web/README.md)

From the repository root in PowerShell, select the sample with `--app` and the platform with `--target`. The build runs `npm ci` at the root if a required workspace package is missing. It then supplies the SDK and runs `npm install` in the app directory when an update is needed.

When passing arguments to an npm script, write `"--"` so PowerShell passes the separator to npm. If you prefer to type `npm run build -- ...` with an unquoted separator, run `Set-Alias npm npm.cmd` once in that Windows PowerShell session.

```powershell
rustup target add wasm32-unknown-unknown
npm run build "--" --app sample/urivf-testbed-app-3 --target web
npm run build "--" --app sample/urivf-testbed-app-3 --target windows
```

The app root owns the development commands. Run the one for the target you want to open.

```powershell
Set-Location sample/urivf-testbed-app-3
npm run dev:web
npm run dev "--" --target windows
npm run run:web "--" --base /testbed/
npm run run "--" --target windows
```

Compatible `build()` edits in app-owned TypeScript widgets reload in the current Web or Tauri view. The CLI reports the reason for a document or host restart and records which build stages ran or reused verified output. [Urivf CLI development guide](Urivf/sdk/tooling/cli/README.md#develop-the-app)

### Compare render profiles

Append `?profile=palettev-webgpu&renderMode=direct`, `?profile=palettev-webgl2&renderMode=direct` or `?profile=graphite-webgpu&renderMode=direct` to the Testbed 3 Web URL. Clear the query and reload to return to Ganesh. In another app, set `urivf.renderProfiles` in package.json and rebuild. The first entry is the default. Omitting the list ships Ganesh alone. The samples list all four profiles, and an app made by `urivf create` lists `ganesh-webgl2` and `graphite-webgpu`. Building a sample that lists `graphite-webgpu` compiles Skia. The build downloads the WASI SDK when it is absent and needs [a few other tools](Urivf/engine/graphite-web/README.md#build-and-test). Remove `graphite-webgpu` from the sample's list to build without them.

```json
{ "renderProfiles": ["ganesh-webgl2", "palettev-webgpu", "palettev-webgl2", "graphite-webgpu"] }
```

| Profile | Execution | Browser requirement | Tested scope |
| --- | --- | --- | --- |
| ganesh-webgl2 | direct, auto, worker | WebGL2 | Existing default |
| palettev-webgpu | direct, auto resolves to direct | WebGPU | Windows Chromium and WebView2. Requires a secure context and adapter |
| palettev-webgl2 | direct, auto resolves to direct | WebGL2 | Windows Chromium and WebView2. Dialogs stay in the app |
| graphite-webgpu | direct, auto resolves to direct | WebGPU, WebAssembly exception handling | Windows Chromium and WebView2. Requires a secure context and adapter |

`ganesh-webgl2` and `palettev-webgl2` have run in WebView 109 of an Android 13 x64 emulator, where WebGPU is unavailable. One physical Android device, a Galaxy S25 with WebView 159, has run `ganesh-webgl2` and both palettev profiles. Graphite, since 0.2.0 replaced its Skia with `skia-wasm`, has run in Chromium and WebView2 on Windows alone. Neither palettev nor Graphite has been tested on Apple platforms or Linux.

A palettev view loads no CanvasKit. The palettev runtime decodes images, draws captures, answers path queries and lays out paragraphs, and it draws text as glyphs. It reads TrueType, OpenType, WOFF and WOFF2 fonts. Text stands and breaks where Ganesh puts it. Small dark text comes out heavier than with Ganesh, and small light text on a dark ground thinner. Over an OS control in Tauri, a palettev profile shows only the foreground that can be sent as shapes. An app that lists only palettev profiles neither installs nor ships CanvasKit or any Skia package, and therefore cannot place OS controls in Tauri. An effect that has SkSL or GLSL and no WGSL stops the view, and so does a gradient that repeats or mirrors. There is no automatic profile switch, and a profile whose API is missing does not open on the other API. [Configuration](Urivf/sdk/tooling/cli/README.md) · [Device results](history/26/12/19/work5-summary.md#플랫폼별-확인-결과)

Graphite is optional as well. Without CanvasKit or palettev, it handles text, images, captures and effects with Skia, and it can place OS controls in Tauri. Glyphs and line breaks match Ganesh, while the edges of slanted lines and curves differ slightly. It refuses a bounded blur on a command that saves no layer, a WGSL-only shader on a layer or on text, and an effect with only a WebGL2 program. Its Skia is the one built in the npm package `skia-wasm`, so no build of an app or of the SDK compiles Skia. It does not open in a browser without WebGPU, and no other profile opens in its place. [Differences from Ganesh](Urivf/engine/graphite-web/README.md#differences-from-ganesh) · [Comparison, in Korean](history/26/12/28/work5-summary.md#결과)

### Sample deployment helper

Run `npm run deploy` to choose a platform (Web, Windows, Linux, macOS, Android, or iOS), a sample (Testbed3, Cupertino2, or ShallowWater), and a build mode (Debug or Release). To install an Android Release build from PowerShell, run `npm run deploy "--" --target android --app Testbed3 --mode release`. On Windows with WSL, select `linux (WSL)` to open the GTK app. Use a Mac with Xcode to build a macOS app or install on an iPhone. [Deployment options and prerequisites](helpers/deploy-helper/README.md)

Both modes consume the same Urivf ESM packages. When bundling the app, Debug keeps framework diagnostics and Release tree-shakes debug-only branches and unused exports. Apps can use `kDebugMode` to apply the same optimization to their own code. [Build modes](Urivf/sdk/tooling/cli/README.md#build-and-run-tauri)

To open a Web Release build on another device over HTTPS, run `npm run deploy "--" web --app Testbed3 --tunnel`. Pass `--ngrok` instead of `--tunnel` to use ngrok. [Public HTTPS tunnel](helpers/deploy-helper/README.md#public-https-tunnel)

### Run Testbed 3 on Android

Install the Android prerequisites. Use `--architecture x64` for an x86_64 emulator and `arm64` for an ARM64 phone. Pass the ADB serial to `run`. [CLI guide for Android builds](Urivf/sdk/tooling/cli/README.md#build-and-run-tauri)

## Create a package

```powershell
npx.cmd --no-install urivf create-package packages/greetings --name @demo/greetings
```

Write shared Rust functions in the new package's `urivf/src/urivf_commands.rs`. Urivf generates registration code and a typed client that `src/index.ts` exposes to apps. To distribute the package independently, follow the generated README's `npm pack` instructions. To include it in the repository SDK supply, add its directory to the root `package.json` workspaces and run `npm install`. Register its name in the consuming app's `urivf.packages`. [Rust command bindings](Urivf/sdk/README.md#rust-command-bindings)

For SDK workspaces with a `public-entries.json`, add each public TypeScript file once to `modules`, relative to `src/`. For example, `"filled-button.ts"` exposes `@urivf/material/filled-button`. An alias such as `{ "./desktop-text-selection": "text-selection.ts" }` gives the same source a second import path. List assets such as JSON and fonts under `exports` in the same file. The workspace build and `npm pack` generate the Node `exports` in `package.json`. Commit the updated manifest with the source list. [Material public entries](packages/material/public-entries.json)

## Project layout

| Path                                                                                                                                                                                                     | Purpose                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| [Urivf](Urivf/README.md)                                                                                                                                                                                 | Core TypeScript framework                      |
| [Urivf/sdk](Urivf/sdk/README.md)                                                                                                                                                                         | DOM frontend, host services and assets         |
| [Urivf/platform](Urivf/platform/) | [Shared Rust API](Urivf/platform/core/), [Web adapter](Urivf/platform/web/), [default SDK Wasm](Urivf/platform/web/default/) and [shared Tauri host](Urivf/platform/tauri/). Windows, Android, Linux, macOS and iOS implementations live in `Urivf/platform/<os>/`, with shared Apple code in `Urivf/platform/apple/`. |
| [Urivf/engine](Urivf/engine/) and [Urivf/eng](Urivf/eng/)                                                                                                                                               | Shared CanvasKit renderer for browsers and Tauri WebViews, and SDK and sample build scripts |
| [Urivf/engine/skia-web](Urivf/engine/skia-web/README.md)                                                                                                                                                 | Pinned CanvasKit supply and rendering          |
| [Urivf/engine/palettev-web](Urivf/engine/palettev-web/README.md)                                                                                                                                               | Optional palettev WebGPU and WebGL2 rendering     |
| [Urivf/engine/graphite-web](Urivf/engine/graphite-web/README.md)                                                                                                                                             | Optional Skia Graphite WebGPU rendering          |
| [CLI](Urivf/sdk/tooling/cli/README.md)                                                                                                                                                                   | Starter, supply and platform commands          |
| [Material](packages/material/README.md) and [Cupertino](packages/cupertino/README.md)                                                                                                                    | Design packages                                |
| [Testbed 3](sample/urivf-testbed-app-3/README.md), [Cupertino App 2](sample/urivf-cupertino-app-2/README.md), [Shallow water](sample/urivf-shallow-water-app/README.md), [Backdrop opacity](sample/urivf-backdrop-opacity-app/README.md) | Sample applications                            |
| [Web and Tauri build migration](history/26/11/23/work-summary.md)                                                                                                                                        | Build changes and platform results             |
| [Development history](history/README.md)                                                                                                                                                                 | Previous changes                               |

Urivf code uses BSD 3-Clause. Imported code retains its notices. [License](Urivf/LICENSE) · [Skia notices](Urivf/engine/skia-web/licenses/THIRD_PARTY_NOTICES.md)
