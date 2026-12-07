# @urivf/vite

Configure Vite in the app root.

```ts
import { defineAppConfig } from '@urivf/vite/config';

export default defineAppConfig(import.meta.dirname);
```

Set `urivf.appEntry` to `./src/index.tsx` and `urivf.appEntryExport` to `App` in the app's `package.json`. Import the app stylesheet in that module and export a React component named `App` accepting `FrontendProps` from `@urivf/vite/client`. The SDK loads the component in parallel with the backend and CanvasKit, then mounts it. The same entry runs on Web and Tauri.

Place this marker in a custom HTML page alongside the `#app` element. Vite supplies the module from the app configuration.

```html
<script type="module" data-urivf-entry></script>
```

A module script pointing directly to the configured entry is also supported. Apps that call `startFrontend` or `startLazyFrontend` themselves omit `appEntryExport`.

With a component export configured, `defineAppConfig` enables React Fast Refresh for component edits, including edits to `App`. CSS uses Vite HMR. Compatible `build()` body edits in app-owned `.ts` classes derived from `State` or `StatelessWidget` use the existing view and widget tree. `super`, JavaScript private fields, changed imports and class structure trigger a controlled reload. The development client closes owned roots and their resources before navigation. [CLI development guide](../cli/README.md#develop-the-app)
