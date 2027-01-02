# Urivf CLI

**English** | [한국어](README.ko.md)

## Create and supply an app

Rust 1.97 or later is required. Build the SDK with the pinned CanvasKit and Wasm toolchains, then run these commands from the Urivf checkout.

```powershell
npm install
npm run build:sdk
npm run pack:sdk "--" C:/dev/urivf-packages
node Urivf/sdk/tooling/cli/src/main.mjs create C:/dev/MyApp --name MyApp --platforms web,android,windows --packages C:/dev/urivf-packages
Set-Location C:/dev/MyApp
npm install --workspaces=false
npx.cmd --no-install urivf prepare --app . --target web
npm run typecheck
npx.cmd --no-install urivf dev --app . --target web
```

Create an app with `urivf create MyApp --platforms web,android,windows`. The default selects all six platforms. The legacy `--target windows` form selects all five native platforms. Use `--platforms windows` for Windows alone.

```sh
npx --no-install urivf platform migrate --app . --dry-run
npx --no-install urivf platform migrate --app .
npx --no-install urivf platform add ios --app . --packages /path/to/sdk-packages
```

The preview lists files and conflicts. Resolve each conflict before applying the migration. After adding dependencies, run `npm install --workspaces=false` and `urivf prepare --target <os>`. Native targets share `backend/locks/native/Cargo.lock`. Set `urivf.backend.manifest` to keep a shared Rust crate at a custom location such as `./shared/Cargo.toml`.

Open `android/` in Android Studio or `ios/App.xcodeproj` in Xcode after SDK installation and initial preparation. Both IDEs call the installed CLI to compile the host. Edit `web/index.html` for the browser. Set `targets.native.html` to an app-relative HTML path to customize the native WebView.

For an iPhone, run `urivf prepare --app . --target ios --architecture arm64`, then select the `App` scheme and the connected device in Xcode. The default project targets iOS 15 or later. Before the build, Xcode merges the declared device features with `ios/Info.plist` and `ios/App.entitlements`. An app that uses NFC needs a provisioning profile with NFC Tag Reading for its bundle ID. Local macOS builds with `macos/App.entitlements` use an ad hoc signature to embed those entitlements when no signing identity is configured.

Use `urivf supply --app . --packages C:/dev/urivf-packages` followed by `npm install --workspaces=false` to update the SDK. Commit the app's npm lock and the `backend/locks/{web,native}/Cargo.lock` files produced by `prepare`. When Cargo dependencies change, run `prepare --update-lock` for each affected target. The build restores the selected lock and invokes Cargo with `--locked`.

The platform SDK ships as `@urivf/platform-core`, `@urivf/platform-web` and `@urivf/platform-tauri`. Running `supply` with the new CLI replaces the previous packages according to the app's declared targets. In apps or feature packages with custom Rust commands, change the `urivf-backend-core` dependency and its path in `Cargo.toml` to `urivf-platform-core`, update Rust imports to `urivf_platform_core`, then refresh the target locks. Use the `urivf-platform` plugin ID in custom Tauri invocations and permissions.

## Urivf feature packages

Build and run commands take one destination through `--target web|windows|linux|macos|android|ios`. The app configures its browser and native host through `urivf.targets.web` and `urivf.targets.native`. When updating an existing app, rename `urivf.targets.tauri` to `native` and move `backend/locks/tauri/Cargo.lock` to `backend/locks/native/Cargo.lock`. Keep the installed application identifier.

`urivf create-package ./greetings --name @demo/greetings` creates a Rust function in `urivf/src/urivf_commands.rs` and exposes its generated client through `src/index.ts`. Run `urivf bindings ./urivf` in the package after changing a signature. Omitting `--name` uses the directory name as the npm package name. [Writing and calling bindings](../../README.md#rust-command-bindings)

For an app declaration such as `pub fn example(input: i64) -> Result<i64, BackendError>`, call `await commands.example(10)` from the generated app client. SDK contributors register built-ins in platform-core, then run `npm run generate:backend-bindings`. For example, the native SDK backend uses `tauriBuiltins((name, args) => request(() => invoke(name, args))).clipboard_policy(input)`. The generated client targets the plugin endpoint and uses the calling window's capabilities. [SDK built-in example](../../README.md#sdk-built-in-commands)

List installed package names in the app's `urivf.packages`. TypeScript libraries such as Material and Cupertino declare `"urivf": { "schema": "urivf.package/v1" }` alongside standard npm `exports` for JavaScript and type declarations. Import the same subpaths on Web and native, for example `@urivf/material/widgets`. Vite bundles the imported modules in each frontend. A package can also declare a shared Rust implementation in its `package.json`.

```json
{
  "urivf": {
    "schema": "urivf.package/v1",
    "shared": {
      "adapter": "./adapter.js",
      "crate": { "manifest": "./urivf/Cargo.toml", "kind": "registry" }
    }
  }
}
```

The CLI links the same crate's `register(&mut Registry)` into the app's `backend_bg.wasm` on Web and the host binary on native targets. Features also build in apps without an app-owned Rust crate. The adapter is an ES module with an `AppPlugin` default export. It can call the same Rust command on both targets through `host.invokeBackend(command, input)`.

A target can override the shared adapter or crate in `urivf.targets.web` or `urivf.targets.native`. A native-only library used directly by its host, such as the platform-view foreground, declares `targets.native.crate.kind` as `library`. Ship the declared files in the npm package. Window permissions remain under app control.

[Example counter package](../../../../packages/example-counter/package.json) · [Native platform-view foreground](../../../../packages/skia-foreground/package.json)

## Develop the app

In Web and Tauri development, changes inside a supported TypeScript widget's `build()` method reuse the mounted `State`, controllers and view. CSS uses Vite HMR. Changes to an entry, class fields, constructors, app assets or unsupported method syntax trigger a document restart after the app releases its resources. The error overlay shows failed changes and the last working screen remains available for syntax or asset errors.

Rust changes publish verified Wasm in Web development. Tauri rebuilds the host and verifies its backend description in the WebView. After a Rust build error, edit and save again in the same development session. `urivf.dev.connected` reports the actual HMR socket, and `/__urivf/status` reports its connection and backend readiness.

Build output lines prefixed with `[urivf:build]` report timings and reuse decisions. The standard Vite configuration can reuse a verified release for the same inputs. Configurations with custom plugins run Vite.

### Opening the app in the browser of a phone

```sh
npx --no-install urivf dev --app . --target web --host 192.168.0.5 --https
```

Pass the network address of the computer to `--host`, and open `https://192.168.0.5:8081/` on a phone in the same network. The CLI makes the certificate and signs it with itself, so the browser shows a warning at first. Check that the address is the one of your computer and go on. The certificate stays in `.urivf/dev-https.pem` and is used again for 90 days. A new one is made when it does not name the address in `--host`.

Without `--https` the app is very slow on an iPhone. Safari on iOS 27 runs a page that another computer serves over `http://` without JIT compilation. On an iPhone 12 with iOS 27.2.1 the same computation took 160 ms over `http://` and 9 ms over `https://`. Use HTTPS when you judge the speed on a phone. Features that need a secure context, such as cross-origin isolation, work only over HTTPS too.

### Shader effects

Put WGSL in `assets/shaders` with one `<name>.effect.json` for each effect.

```json
{
  "schema": 2,
  "source": "ripple.wgsl",
  "common": ["common/color.wgsl"],
  "assetId": "Ripple",
  "entryPoint": "ripple",
  "requiredBackends": ["webgl2-fragment", "webgpu-fragment"]
}
```

`prepare`, `dev`, `build` and `urivf types` write `src/effects/<name>.effect.ts` from it, with underscores in the name as hyphens. A native `pack` or `run` uses the frontend already built. Import the module as an `EffectAsset`:

```ts
import ripple from './effects/ripple.effect.ts';
```

`source` and `common` are relative to the definition and stay inside `assets/shaders`. Common files are appended to the source, and several definitions may share one source. Only effects with changed inputs are compiled. If one fails, the build stops with its file and line, and every module stays as it was. `dev` shows the error on the page until the file is repaired.

Deleting a definition deletes its module. The CLI replaces only files that begin with its own header. Leave `src/effects/*.effect.ts` out of Git, as the app template does. `npm run typecheck` runs `urivf types --app .` first, so a fresh checkout needs no earlier build. The compiler comes with the CLI and needs no Rust.

## Publish Web

```powershell
npx.cmd --no-install urivf build --app . --target web
npx.cmd --no-install urivf run --app . --target web --base /demo/
```

Pass `--port 0` to `run` to have the preview server bind a free port.

Deploy the full `.urivf/web/` directory. Set the Wasm MIME type to `application/wasm`. For application route fallback use the deployment directory as the HTML base, and return 404 for missing assets. A `targets.web.pwa` declaration adds the manifest and service worker. The worker verifies all cached files, including the app backend Wasm. Refresh fixed-name assets and `sw.js` through cache revalidation.

A release build writes a `.gz` file beside each JS, Wasm, font and text file that gzip makes more than 10% smaller. Send that file with `Content-Encoding: gzip` and `Vary: Accept-Encoding` when the request accepts gzip, and keep the MIME type of the original file. In nginx, `gzip_static on` does this, and [nginx.conf](../../../../helpers/deploy-helper/tunnel/nginx.conf) is a complete example. The service worker checks hashes on the unpacked bytes. `urivf run` serves the files the same way.

Files under `chunks/` have a content hash in their names. Send them with `Cache-Control: public, max-age=31536000, immutable`, but leave that header off error responses such as 404. `runtime/`, `assets/`, `index.html`, `build.json` and `sw.js` have fixed names, so send them with `no-cache`.

On installation the service worker stores the files that the first render profile needs. When the build also ships another renderer, its runtime is stored the first time it is used. A profile of a renderer that was never opened online cannot be opened offline.

### Expanding the view behind the toolbar of a mobile browser

With the setting below in the app's `package.json`, the toolbar of a mobile browser collapses while a list scrolls, and the app goes on behind the status bar and the toolbar. It is `false` by default and has no effect on native builds.

```json
{ "urivf": { "targets": { "web": { "expandableView": true } } } }
```

| Browser | Toolbar | Behind the status bar and the toolbar |
| --- | --- | --- |
| Safari on iOS 26.4 and later | Collapses and expands with the list | The app |
| Safari on earlier iOS, Chrome on Android | The same | The background color of the page |
| Desktop browsers, apps added to the Home Screen | As without the setting | As without the setting |

This was checked on iOS 27.2. It has not been checked on a device with Android or an iOS before 26.4.

**What the app has to do**

- `MediaQuery.padding` holds the height that the bars cover. A `ListView` without a `padding` uses it by itself. Pass it to a `SingleBoxScrollView` as its `padding`. A `SafeArea` around a list leaves an empty background behind the bars.
- Give `body` the background color of the app. It is seen before the first frame, and in browsers that do not show the app behind their bars.
- A tap on the status bar scrolls the `PrimaryScrollController` of the front route to its top. An app that keeps several tabs alive needs a `PrimaryScrollController` for each tab.

**Behavior and limits**

- The toolbar moves only with the vertical lists of a page. Pickers, sheets, dialogs, menus and lists shorter than the screen leave it where it is.
- The toolbar does not follow a drag that turns around before the finger is lifted. While the toolbar is collapsed, the first tap on the status bar only expands it, and the second one scrolls to the top.
- The browser's pull-to-refresh and its scrollbar are turned off. Use `CupertinoSliverRefreshControl` and `CupertinoScrollbar` where you need them.
- It works only for an app that owns the whole document, and not for a view embedded in another page.
- The view becomes 240 px higher than the part that is seen, so drawing takes more memory.

### Web rendering and cross-origin isolation

Web rendering defaults to `auto`, which draws on the main thread (`direct`) with every render profile. `ganesh-webgl2` can also draw in a dedicated worker (`worker-shared`). To use the worker, add `?renderMode=worker-shared` to the app URL, or set `renderMode` in the SDK's `ApplicationSurface` options. The view draws in the worker when the document and worker are isolated, the worker passes its WebGL2 probe and the shared-memory round trip succeeds. Otherwise it records why and draws on the main thread, and a document that is not isolated starts no worker. One view of a page draws in a worker at a time, and a device that reports less than 4 GB of memory draws on the main thread.

A render profile selects the renderer and the GPU API. List the profiles a build ships in `urivf.renderProfiles` in the app's `package.json`, from `ganesh-webgl2`, `palettev-webgpu`, `palettev-webgl2` and `graphite-webgpu`. The first entry is the app default, and an app that omits the list ships `ganesh-webgl2` alone. Only a build that lists a palettev profile carries the [palettev runtime](../../../engine/palettev-web/README.md) under `runtime/palettev/`, and only one that lists `graphite-webgpu` the [Graphite runtime](../../../engine/graphite-web/README.md) under `runtime/graphite/`. `?profile=palettev-webgpu` in the URL or the SDK option `profile` picks one of the shipped profiles, and a profile the build does not ship is an error. The palettev and Graphite profiles draw on the main thread, so they accept only `direct` or `auto` as `renderMode`. When the GPU surface does not open, the error names the requested profile, the failed stage, the cause and the other shipped profiles, and the SDK does not switch to another renderer. Remove explicit URL and SDK selections and reopen the view to restore the app default. Remove the list and rebuild to distribute Ganesh alone. For a Tauri app, `urivf build|pack --target <os> --profile palettev-webgpu` opens every window of the package at `index.html?profile=palettev-webgpu` and records the profile in the package's `package.json`. `urivf run` requires the same `--profile`, or none for a package built without one.

An app installs the renderer packages of the profiles it lists and no other: `@urivf/skia-web`, which brings CanvasKit, for Ganesh, `@urivf/palettev-web` for palettev, and `@urivf/graphite-web` for Graphite. `urivf supply` adds and removes them to match. An app made by `urivf create` lists `ganesh-webgl2` and `graphite-webgpu`, and `urivf create --render-profiles palettev-webgpu,palettev-webgl2` or `--render-profiles graphite-webgpu` starts an app without Ganesh. A build that lists no Ganesh profile ships no `canvaskit.js`, `canvaskit.wasm`, `runtime/native-manifest.json`, Ganesh render worker or SDK Ganesh backend code, and its `build.json` has no CanvasKit entry. A build that lists only Ganesh ships nothing of palettev or Graphite. Importing the package of an undeclared renderer from app code fails the build. `@urivf/widget-test` shapes text with whichever renderer the app installs. An app that lists only palettev profiles cannot place OS controls in Tauri (`windowsPlatformViews`, `androidPlatformViews`, `linuxPlatformViews`, `applePlatformViews`): the foreground over them is drawn by `@urivf/skia-foreground`, which links Skia, and there is no palettev foreground yet. `urivf doctor|prepare|build` reports why. Listing `ganesh-webgl2` or `graphite-webgpu` as well allows OS controls.

| Profile | Tested on Windows | Constraints |
| --- | --- | --- |
| ganesh-webgl2 | direct and browser workers, in Chromium and WebView2 | Workers require runtime checks |
| palettev-webgpu | direct, in Chromium and WebView2 | Secure context and WebGPU adapter |
| palettev-webgl2 | direct, in Chromium and WebView2 | HTML canvas and in-app dialogs |
| graphite-webgpu | direct, in Chromium and WebView2 | Secure context, WebGPU adapter, WebAssembly exception handling |

`ganesh-webgl2` and `palettev-webgl2` have run in WebView 109 of an Android 13 x64 emulator, where WebGPU is unavailable. One physical Android device, a Galaxy S25 with WebView 159, has run `ganesh-webgl2` and both palettev profiles. Graphite, since 0.2.0 replaced its Skia with `skia-wasm`, has run in Chromium and WebView2 on Windows alone. Neither palettev nor Graphite has been tested on Apple platforms or Linux.

A palettev view does not use CanvasKit. The palettev runtime decodes images, draws `toImage` and `toImageSync` captures, answers `Path.contains` and lays out paragraphs, and it draws text as glyphs. Font assets and fallback fonts may be TrueType, OpenType, WOFF or WOFF2 files of at most 16 MiB, 64 to a view. Line breaks, baselines and cursor positions match Ganesh; small dark text comes out heavier and small light text thinner. A paragraph whose foreground or background paint has a shader, a filter or a blend mode is refused before submission, and an underline does not skip descenders. A capture stays a GPU texture and is read back only for `toByteData()`; a read fails when the view closes or loses its GPU surface first. The foreground of a native platform view needs pixels within the frame, and palettev reads back from the GPU later, so a foreground that cannot be sent as shapes is unsupported on the palettev profiles. `ImageFilter.shader({ effect, uniforms }, { bounds })` and `new RuntimeShader(effect, uniforms)` take an effect compiled from the app's `assets/shaders`. One that is compiled for `webgpu-fragment` and `skia-runtime` draws with every profile: palettev runs its WGSL, Ganesh and Graphite its SkSL. An app that uses palettev alone needs no `skia-runtime`. The palettev profiles refuse before submission: SkSL or GLSL without WGSL, gradients with the `repeated`, `mirror` or `decal` tile mode, image shaders with `mirror` or `decal`, destructive blends combined with blur masks, and perspective transforms. A profile whose API is missing fails at the stage that names it and does not open on the other API. [What palettev draws](../../../engine/palettev-web/README.md) · [Command support](../../src/backends/browser/palettev/support.ts)

A Graphite view uses Skia for text, images, captures and path queries and loads neither CanvasKit nor palettev. It runs SkSL effects as they are, and draws an effect that has only WGSL with its WGSL. Glyphs and line breaks match Ganesh, while the edges of slanted lines and curves differ slightly. It refuses before submission: effects with only a WebGL2 program, WGSL-only shaders on the paint of a layer or of text, and a bounded blur on a command that saves no layer, such as `drawImageRect`. A browser that cannot compile the module fails at `module`, and one without WebGPU at `webgpu-unavailable`. [Differences from Ganesh](../../../engine/graphite-web/README.md#differences-from-ganesh) · [Command support](../../src/backends/browser/graphite/support.ts)


Set `urivf.crossOriginIsolated` in the app's `package.json`. The default, `true`, adds `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` to web development and preview responses and to the Tauri app. Set it to `false` and restart the server or rebuild Tauri to disable the policy. With the setting disabled, pass `--cross-origin-isolated` to `urivf dev` or `urivf run` for a web session to enable it. The renderer checks shared-memory support separately at runtime.

Android WebView does not isolate a page from those two headers. With `urivf.crossOriginIsolated` enabled, the Android Tauri host therefore also sends `Document-Isolation-Policy: isolate-and-require-corp` on app responses and, on supported WebView profiles, allows isolated APIs for the bundled `https://tauri.localhost` origin. Android WebView can still share a renderer process with other origins. To turn isolation off on Android alone, set `urivf.targets.native.androidCrossOriginIsolated` to `false` and rebuild. [Android WebView profile API](https://developer.android.com/reference/androidx/webkit/Profile#setCrossOriginIsolatedAllowlist(java.util.Set))

In a native app, isolation and the CSP do not affect `@urivf/sdk/fetch` and `NetworkImage`, which need no configuration. [Calling other servers](../../README.md#calling-other-servers)

An iframe in `platformViews` whose page isolation or the CSP blocks is covered with an HTML notice that shows the address and the reason. The rest of the app keeps running, and the notice goes away when the app gives the iframe another address. The notice has an **Open in browser** button when the `openUrl` device service is available, which a native window enables with `deviceServices`. To use your own text or design, return an element from `createBlockedNotice({ document, resource, openUrl })` in the view factory. Every blocked external resource also reaches the app's `reportError` once, with a `BlockedResourceError` as the exception, and a debug build lists the ones without a notice at the bottom of the page. For resources outside `platformViews` this applies when the app owns the document, as apps started by `urivf` do. Firefox gives no signal for an iframe that isolation blocks, and no browser gives one for a site that refuses embedding with `X-Frame-Options` or `frame-ancestors`. In Chromium, an iframe with the `credentialless` attribute loads such a page without its cookies.

For static web deployment, serve these headers on documents and worker scripts over HTTPS. Cross-origin assets need CORS or CORP according to how they are requested. Check embedding documents and iframe permissions. COOP `same-origin` severs the `window.opener` relationship with popups on other origins. [Cross-origin isolation deployment](https://web.dev/articles/coop-coep)

If the deployment uses CSP, check that it allows the same-origin render worker and the verified blob script used to initialize CanvasKit. PWAs revalidate the cached release's documents and render worker to pick up policy changes. Read the selected path, isolation, fallback reasons and frame metrics in `readWebApplicationDiagnostics()` or the application's `rendering` property.

In isolated WebViews that hide the global `SharedArrayBuffer` constructor, the SDK obtains it from shared `WebAssembly.Memory` and runs the same round-trip probe. The iOS Tauri Demo requests `auto` by default in an isolated context and honors the rendering preference saved by the app's toggle.

## Build and run Tauri

```powershell
npx.cmd --no-install urivf prepare --app . --target windows
npx.cmd --no-install urivf doctor --app . --target windows
npx.cmd --no-install urivf build --app . --target windows
npx.cmd --no-install urivf run --app . --target windows
```

Use `dev --target windows` for a WebView attached to Vite. For CI, use `build --target windows --frontend-only` to publish `.urivf/tauri/frontend/` and `pack --target <os> --frontend <directory>` from the same app source and SDK supply. The CLI generates `.urivf/tauri/host/`, restores Cargo.lock, invokes the app's installed Tauri CLI and publishes packages under `.urivf/tauri/<os>-<architecture>/`. The package metadata records the embedded frontend build ID and Rust target.

Set the identifier, window sizes and app capabilities in `targets.native`. This entry in `targets.native.windows` enables text clipboard, mobile haptics and Android system Back for the `main` WebView.

```json
{
  "label": "main",
  "clipboard": { "read": true, "write": true },
  "haptics": true,
  "androidBack": true
}
```

Omit `clipboard` to use the WebView clipboard. Each explicit `false` disables that action. Omit `haptics` to use WebView vibration, or set it to `false` to disable feedback. With `haptics: true`, Android and iOS use the native plugin and desktop calls complete quietly. Android registers a system Back listener while a framework owner requests it. The generated ACL is scoped to the declared WebView labels. Re-run `prepare --target <os> --update-lock` when adopting the plugin.

On Android and iOS the app fills the whole screen and the status and navigation bars lie over it, with nothing to set up. `MediaQuery` carries the size of the overlap. Material widgets such as `AppBar` and `NavigationBar` paint their background behind the system bars and keep their content clear of them. In a screen of your own, paint the background first and wrap the content in `SafeArea`. The icons in the system bars follow the brightness of the theme and the `AppBar`; change them with `SystemChrome` or the `systemOverlayStyle` of the `AppBar`. With `systemChrome: false` on a window, the app leaves the system bars alone. With `safeArea: false`, Android uses the WebView's `env(safe-area-inset-*)` values, which are 0 in older WebViews. To draw only inside the system bars, give `#app` in `src/style.css` a `padding: env(safe-area-inset-top) …`. Apps created from an earlier template already have that padding; remove it to use the full screen.

Android WebView's own long-press feedback is separate from widget haptics and is off by default. Set `targets.native.androidWebViewHaptics` to `true` and rebuild the Android app to enable it.

Set `windowsRetainedViewport: true` on a Windows window whose Urivf canvas fills the document. The host keeps a WebView2 surface large enough for the monitor work area and updates the document root to the current client size. Use the app container's dimensions for responsive layout. `window.innerWidth`, `window.innerHeight`, and CSS viewport units use the retained WebView2 size. Re-run `prepare --target windows --update-lock` when changing this option.

Set `windowsMenu: false` on a window to omit its declared native menu and accelerators on Windows. Linux and macOS use the window's `menu` declaration.

When the left border moves, the visible client can shift horizontally inside the retained surface. Use `getBoundingClientRect()` for the app container's position within the WebView. To position a top-layer dialog relative to the client, include the horizontal offset `var(--urivf-viewport-left, 0px)`.

Use `deviceServices` on each `targets.native.windows[]` entry to enable services, for example `["location", "files", "store"]`. The host adds the required plugins and permissions for those WebViews. For iOS add app-authored `targets.native.deviceUsage` descriptions for the selected `location`, `camera` or `barcode`, `nfc` and `biometrics` services. Use the `camera` description for barcode. For incoming links, enable `deepLinks` on the window and set `targets.native.deepLinks.schemes`. Optional `domains` entries have `host` and `pathPrefix` fields. Associated HTTPS domains need the platform association files and signing configuration. [Tauri Deep Linking](https://v2.tauri.app/plugin/deep-linking/)

Store shared bundle icons in `assets/icons/` and platform configuration in `<os>/tauri.conf.json`. Bundle resource paths are relative to that OS directory.

For Android and iOS, `run --no-launch` installs the published app and exits.

Use the same `--mode debug` or `--mode release` for build, pack and run. On Android, selecting a mode builds an installable APK under `.urivf/tauri/android-<architecture>-<mode>/`. With no mode, `--apk-only` selects a Debug APK, and the regular Android build and pack commands publish the Debug APK and Release AAB together.

Debug builds and the development server enable Urivf framework diagnostics. Release bundles strip debug-only branches and unused ESM code from the app and renderer worker, and minify JavaScript and CSS. Apps and feature packages can use `kDebugMode` from `@urivf/core/foundation/constants` to let the bundler drop diagnostics and imports used only by those diagnostics. Keep required validation outside the guard.

```ts
import { kDebugMode } from '@urivf/core/foundation/constants';

if (kDebugMode) console.debug('Widget tree', root.toStringDeep());
```

The framework mode stays fixed when a Release app runs. Native Release hosts use ThinLTO across Rust crates and strip debug information.

Use `--architecture x64` for an Android x86_64 emulator and `arm64` for a physical ARM64 device. For `dev` and `run`, pass the ADB serial in `--device`. Android dev also uses the unique AVD or phone name to select a device. For iOS use `arm64-sim` or `x64-sim` on a simulator. For a v5 app on a USB-connected iPhone, use the identifier of the device paired in Xcode. Run `urivf dev --app . --target ios --architecture arm64 --device <device-id>` to serve Vite on Mac loopback and forward the page and HMR over that device’s CoreDevice connection. For wireless development, pass a reachable hostname with trusted HTTPS via `--host`. [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)
