# Urivf SDK

**English** | [한국어](README.ko.md)

`src/index.tsx` exports the React component `App`. Vite loads it while preparing the backend and CanvasKit. The component passes its widget definition and the supplied options to `ApplicationSurface` from `@urivf/sdk/frontend/dom/surface`. The frontend validates the Rust backend before mounting. The shared DOM implementation handles canvas resources, pointer and keyboard input, IME, selection and accessibility.

`getFrontendHost()` reports the target, OS, backend identity and window features. In a native app its `backend` also has the system version (`osVersion`), the architecture of the host (`arch`) and the version of its web engine (`webviewVersion`). Use `invokeAppBackend('app.example', 10)` from `@urivf/sdk/frontend/dom/environment` to call a command registered in the app's Rust library. CanvasKit rendering and frame scheduling run in the DOM.

Set `macosAcrylic: true` or `windowsAcrylic: true` on a window in `urivf.targets.native.windows` to allow a native backdrop. The effect starts off. On a supported window, call `await windowAcrylicFor()?.setEnabled(true)` from the same module and use transparent page and canvas backgrounds to reveal the material. [Testbed 3 implementation](../../sample/urivf-testbed-app-3/src/index.tsx)

Widgets use the standard `Clipboard` and `HapticFeedback` APIs. On web and PWA, the app backend Wasm binds browser clipboard, permission changes and vibration to the canvas owner's window. Clipboard menus only pre-read text on a desktop browser with a confirmed read grant. On Android and iOS, apps can opt into the Tauri haptics plugin per window. Android windows can also opt into dispatching system Back through the active navigator. The CLI guide shows the window settings and fallback behavior.

Use `deviceServicesFor(context.services)` from `@urivf/sdk/devices` in a widget, or pass the context received by `AppDefinition.startup`. Each service is exposed as an optional property. For example, call `devices?.location?.current()` from a user action or begin a location watch and dispose of its subscription when the widget no longer needs updates.

A selected file handle exposes its name and byte-reading method. Camera streams and Bluetooth connections have a `dispose()` method. Closing the view releases its subscriptions and device handles. WebAuthn returns an assertion for the server that issued the challenge. For native NFC, the OS reader controls the active tag session.

Device bindings use backend protocol 3. Refresh the SDK supply and regenerate the app's platform locks together. SDK contributors can run `npm run generate:backend-bindings` to refresh the wasm-bindgen and Specta declarations. The Wasm supply build and `npm run check:backend-bindings` compare the generated contracts.

Declare `urivf.app/v4` in the app's package.json with `appEntry`, optional `backend.manifest`, `targets.web` and/or `targets.native`. Bundled font and image references are app-relative. The CLI verifies the bytes and includes declared notices. [CLI guide](tooling/cli/README.md) · [Core](../README.md) · [Renderer](../engine/skia-web/README.md)

With `targets.web.expandableView` set to `true`, the toolbar of a mobile browser collapses with the lists of the app, which goes on behind it. The CLI passes the value in the `options` of `ApplicationSurface`. An app that calls `openWebApplication()` itself passes `expandableView: true` together with `ownsDocument` and `canvasViewport`. [Supported browsers and what the app has to do](tooling/cli/README.md#expanding-the-view-behind-the-toolbar-of-a-mobile-browser)

## Rust command bindings

Declare a namespace and public Rust functions in the app's `backend/src/urivf_commands.rs` or a feature package's `urivf/src/urivf_commands.rs`. This example registers the same `app.notes.greet` command on Web and native.

```rust
use urivf_platform_core::BackendError;

pub const NAMESPACE: &str = "app.notes";

pub fn greet(name: String) -> Result<String, BackendError> {
    Ok(format!("Hello, {name}!"))
}
```

Add `mod urivf_commands;` and `include!("../bindings/registry.rs");` to the crate's `src/lib.rs`. Run `urivf prepare --target web` or `urivf prepare --target windows` in the app. The CLI generates the Rust registry, JS client and TS declarations in `bindings/` and refreshes them during subsequent app builds. Call the client from the app's `src/` directory.

```ts
import { commands } from '../backend/bindings/index.js';
const greeting = await commands.greet('Urivf');
```

Public functions take zero or one input and return `Result<T, BackendError>`. Supported types are `String`, `bool`, `()`, `i8/i16/i32/i64`, `u8/u16/u32/u64`, finite `f64`, and nested `Option<T>` and `Vec<T>`. JavaScript uses safe integers for 64-bit values and `null` for empty values. Backend errors reject the promise with their code and message.

`urivf create-package` scaffolds this layout. After changing a standalone feature's signatures, run `urivf bindings ./urivf` before `npm pack`. The app build checks the installed bindings against the package's Rust declarations. Include each full command name in the calling native window's `commands` list when configured. [Counter declaration](../../packages/example-counter/urivf/src/urivf_commands.rs)

Named-field structs and unit enums can also be command inputs or results. Define them in the command module or import them with an explicit crate-local path, such as `use crate::models::Note;`. Make the types and fields visible to the generated registry (for example, `pub(crate)`). Derive Serde `Deserialize` for inputs and `Serialize` for results. A Serde `rename_all` on a type sets the wire names, and a field or variant `rename` takes precedence. For example, `#[serde(rename_all = "kebab-case")] enum Host { NativeDesktop }` produces the value `"native-desktop"`. Validation includes fields nested inside vectors and optional values.

### SDK built-in commands

SDK contributors declare built-ins in the platform-core crate. Its registration module adapts the existing policy function to the command result type.

```rust
use crate::{BackendError, ClipboardInput, ClipboardPolicy};

pub const NAMESPACE: &str = "sdk";
pub fn clipboard_policy(input: ClipboardInput) -> Result<ClipboardPolicy, BackendError> {
    Ok(crate::clipboard_policy(input))
}
```

Run `npm run generate:backend-bindings` after editing this declaration and `npm run check:backend-bindings` to compare the generated files. The SDK backend calls the generated client through the Wasm export or Tauri plugin method. Both return a typed policy. The native window's `commands` list controls app commands. Its `clipboard.read` and `clipboard.write` grants control the clipboard plugin operations independently of policy queries. [SDK declaration](../platform/core/src/urivf_commands.rs) · [Platform clients](src/backends/generated/builtins.ts)

## Linked web fonts

Add a stylesheet `<link>` in `index.html` and use its `@font-face` family in a widget's `TextStyle`. The DOM frontend loads font URLs into CanvasKit at startup. The CDN must allow CORS for the stylesheet and font files. When the app omits `defaultFont`, the first linked face that loads becomes the default. The first bundled font serves as the fallback.

For Tauri, list the HTTPS origins serving the stylesheets and font files in `urivf.targets.native.webFontOrigins`. This adds those origins to the generated style, font, and connection policies. [Cupertino App 2 example](../../sample/urivf-cupertino-app-2)

## Calling other servers

`fetch` from `@urivf/sdk/fetch` is used exactly like the standard `fetch`. A web build calls the browser's `fetch`. In a native app Rust sends the request and returns a standard `Response`, so the app can read servers that do not allow CORS without configuring a CSP or a list of addresses. `NetworkImage` loads its images the same way in a native app.

```ts
import { fetch } from '@urivf/sdk/fetch';

const response = await fetch('https://api.example.com/items', { signal });
const items = await response.json();
```

**On the web the server must still allow CORS.** Testing only the native app can hide a request that fails on the web. A native app differs from the web as follows.

- **HTTPS.** A release app calls only HTTPS addresses, and refuses an HTTPS server that redirects to HTTP. Development runs also allow HTTP. Certificate checks cannot be turned off.
- **Cookies.** The framework neither stores cookies nor sends them by itself. Read them with `response.headers.getSetCookie()` and set the `Cookie` header of the next request. If a server redirects after a login, use `redirect: 'manual'` to receive the response in between. On the web the browser manages cookies, so use `credentials: 'include'` there. That option is an error in a native app.
- **Headers.** `Cookie`, `Referer` and `User-Agent` are sent as written. Without a `User-Agent` the request carries the WebView's, and `Origin` is sent only when the app sets it. Headers that belong to the connection, such as `Host` and `Content-Length`, are an error.
- **Options.** `integrity`, `keepalive` and `referrer` are errors. `mode` and `cache` have no effect.
- **Errors.** A network failure is a `TypeError` whose `error.cause.code` is `insecure-url`, `tls` or `network`.
- **Concurrency.** One window sends up to 32 requests at a time, and the rest wait. Close a response you will not read with `response.body.cancel()` or its `signal` to free its place.

Pass a file picked with the `files` device service directly as the `body`. In a native app Rust reads the file while it sends it, so a large file is never held in memory. `Content-Type` is not chosen automatically here, so set it when the server needs it. The upload fails if the server redirects it with status 307 or 308. A picked file can only be sent as the `body` itself, not inside a `FormData`.

```ts
const [file] = await devices.files.pick();
await fetch(uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': 'video/mp4' } });
```

On Android a body that is not a picked file can be up to 16 MiB. This API does not solve the following.

- The WebView itself loads iframes and HTML `<img>`, `<video>` and `<script>` elements, so CORS, the CSP and isolation still apply to them.
- Requests do not share cookies or a cache with the WebView, and the Network tab of the developer tools does not show them.
- A worker cannot call other servers.
- On Android, certificates that the user installed are not trusted and revocation is not checked. A server that leaves out its intermediate certificate is refused.

This was checked on Windows and on Android emulators. It has not been run on iOS, macOS or Linux yet. [Native implementation](src/backends/tauri-fetch.ts) · [Rust implementation](../platform/tauri/fetch.rs)

## Error handling

`ApplicationSurface` and `openApplication` take two error callbacks.

- `onError`: the app did not start, or an error closed it. Errors after which the state cannot be trusted, such as a lost GPU device or a Wasm trap, arrive here. Show a message in place of the app.
- `reportError`: the framework recovered from an error and the app keeps running. Exceptions from a widget's `build`, layout or painting and a rejected `onRefresh` arrive here. A widget that failed to lay out or paint shows an error box and the rest of the screen stays as it was. Use it for telemetry; it never needs to close the app.

```tsx
<ApplicationSurface
  definition={definition}
  options={options}
  onError={(error) => setMessage(describeError(error))}
  reportError={({ exception, context }) => telemetry.record(exception, String(context ?? ''))}
/>
```

The app keeps running without `reportError` too. A recovered error first passes through `FlutterError.onError`, which prints it to the console by default. A paragraph holds up to 65,536 characters and 16,384 lines, and a path up to 4,096 operations; past that only the widget itself fails. [Options](src/frontend/dom/surface.tsx) · [Paragraph limits](../src/ui/text.ts)

## Layout sessions and custom delegates

The SDK prepares a Bento session before building each view. Web and native views both run `runtime/bento.wasm` in the browser or WebView, and each layout call returns immediately. For standalone Core, pass the session in `new PipelineOwner({ bento: session })`, or call `root.setLayoutSession(session)` on a detached render tree. Await `owner.flushLayout(size)` before reading published geometry and close the session when its owner is finished. [Pipeline](../src/framework/rendering/object.ts) · [Web session factory](../src/hosting/bento-web.ts)

A custom multi-child delegate may implement `async performLayout(size)`. Await each `this.layoutChild(id, constraints)` whose result determines a later child's constraints or position, then call `this.positionChild(id, offset)`. Measure each required child exactly once. To add a built-in Rust operation, regenerate and check its bindings using the repository commands in the engine documentation. [Delegate contract](../src/framework/rendering/custom-layout.ts) · [Engine and binding generation](../engine/README.md#bento-layout)

Single-child delegate size, constraint and position callbacks can return values or promises. Flow also awaits its size and child constraint callbacks. RenderBox subclasses that read and write geometry across asynchronous child layouts can use `layoutSteps` and `readLayout` to resume each step in its original layout context. When calling a built-in table column policy outside a table, pass the view session to `minIntrinsicWidth(cells, width, session)`, `maxIntrinsicWidth(cells, width, session)` or `flex(cells, session)`. [Layout results and ordered steps](../src/framework/rendering/layout-result.ts) · [Table column policies](../src/framework/rendering/table.ts)

For a standalone section index, await `index.indexAtOffset(offset, session)` to look up a row. Pass multiple offsets to `index.ranks(offsets, session)` to resolve them in a single request. [Section extent index](../src/framework/rendering/section-extent-index.ts)
