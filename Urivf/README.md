# Urivf Core

**English** | [한국어](README.ko.md)

Consumer projects require **TypeScript >=7.0.0**; generated runners pin **7.0.2**. The compiler helper resolves the installed compiler through its public package metadata and checks the executable version. Generated configuration uses relative paths and an explicit app root without the removed `baseUrl` option.

Workspace `tsc` uses native TypeScript 7.0.2 through the `@typescript/native` alias. Shader/declaration AST transforms and original API inventory retain Microsoft's TypeScript 6 compatibility API. Package builds require the native 7.x project check before compatibility-API emit. See [Microsoft's API transition guidance](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/).

`@urivf/core` is Urivf's platform-independent TypeScript UI framework. It owns the Widget/Element/RenderObject trees, state, layout, painting, gestures, and application contracts. The [SDK](sdk/README.md) supplies platform integration, and [Skia](skia/README.md) supplies rendering.

For installation and the sample, start with the [project guide](../README.md).

## Source framework and breaking migration

Core 0.17.0 executes one Source Widget/Element/RenderObject tree through FrameworkRoot. The pipeline owns build, layout, compositing bits, paint, hit testing, gesture recognition and semantics. The backend supplies drawing, text/image resources and platform transport. Custom render/painter/recognizer hooks execute in the Source framework without native widget registration.

The native-configuration widget host, its widget interception registry, the separate v2 Widget/State model and their exports have been removed. Use canonical framework imports and the Source application definition from @urivf/sdk/app. There are no deprecated aliases or automatic renderer substitutions. PageScrollPhysics no longer accepts a viewportFraction override; PageController owns that value. PageController.page requires one attached PageView. PageView.builder accepts an optional itemCount and findChildIndexCallback; PageView.custom accepts a Source child delegate.

The active Flutter source pin is 71e4717a61786faab4c7aa39825989305ed29e8a. The [W12 closing summary](../history/26/11/14/work12-summary.md#현재-구현과-확인-범위) distinguishes portable Source checks, original Dart comparisons and platform/visual/input/performance results. W12 is closed with overall acceptance still partial. This release does not claim full Flutter API or platform equivalence.

The previous packet Scene/control frontend and its engine exports are removed. Shared Vulkan, Paragraph, IME and accessibility helpers remain backend resources.

## Modules

Import APIs from explicit subpaths. Core has no aggregate root API.

| Area | Responsibility | Example import |
| --- | --- | --- |
| [Foundation](src/foundation/) | Notifications, disposal, clocks, errors, and utilities | `@urivf/core/foundation/notifier` |
| [UI](src/ui/) | Canvas, geometry, text, images, and frame contracts | `@urivf/core/ui/canvas` |
| [Hosting](src/hosting/) | Application, View, resource, and service lifetimes | `@urivf/core/hosting/runtime` |
| [Framework](src/framework/) | Widgets, rendering, scheduling, gestures, animation, and navigation | `@urivf/core/framework/widgets/basic` |
| [Services](src/services/) | Editing, platform channels, keyboard, and OS-service contracts | `@urivf/core/services/text-editing` |

Register public TS files and aliases in [public-entries.json](public-entries.json). The package build generates the public subpaths in [package.json](package.json). Core does not depend on React Native or OS APIs.

## Inline backdrop effects

`PlatformEffect` from `@urivf/core/framework/widgets/platform-effect` blurs and tints the scene behind its box before painting its child. Set `style.strength` from 0 to 1, `style.saturation` from 0 to 2, and `style.tint` to an ARGB color. Give childless effects an explicit size with `SizedBox` or `Positioned`.

CanvasKit reads pixels on the same surface. The browser uses an HTML element with CSS `backdrop-filter` over rectangular DOM controls and iframes. Windows Tauri can composite cropped CanvasKit drawing layers and live Win32 EDIT, scrollbar, and button surfaces in paint order before applying a single DirectComposition backdrop effect. The output is clipped to the effect bounds so the blur can cross control edges. Regions that include browser DOM or separate OS surfaces use the available per-surface filter and tint. [Testbed 3 Platform views](../sample/urivf-testbed-app-3/src/platform-views-gallery.ts)

## Widget applications

```ts
import {widgetApplication} from '@urivf/core/framework/widgets/root';
import {Column, Padding, Text} from '@urivf/core/framework/widgets/basic';
import {allInsets} from '@urivf/core/ui/geometry';

export function main() {
  return {
    definition: widgetApplication({
      id: 'hello',
      createRoot: () => new Padding(
        allInsets(24),
        new Column([
          new Text('Hello Urivf', {fontId: 'app-font', fontSize: 24}),
        ]),
      ),
    }),
  };
}
```

Declare `app-font` in the application's `package.json` under `urivf.assets`. Pass `main().definition` to the shared DOM `ApplicationSurface`. [Testbed integration](../sample/urivf-testbed-app-2/src/app-surface.tsx)

Each View owns its BuildOwner, PipelineOwner, scheduler, focus, and mounted State. Use `StatefulWidget` and `State.setState` from `framework/widgets/framework` for local state, and keys to preserve identity when children move. The `createRoot(context, scheduler)` callback receives View services and the host-driven frame scheduler.

## Design package imports

| UI layer | Import |
| --- | --- |
| Common widgets | `@urivf/core/framework/widgets/basic` |
| Material 3 | `@urivf/material/widgets` |
| Cupertino | `@urivf/cupertino/widgets` |

[Material](../packages/material/README.md) and [Cupertino](../packages/cupertino/README.md) own their components and canonical themes. Core's `AppTheme`/`AppThemeData` in `framework/widgets/app-data` provide the common Urivf theme adapter. All three packages share one Core instance.

## Working with the framework

| Task | Modules |
| --- | --- |
| Layout and constraints | `framework/widgets/basic`, `framework/rendering/constraints` |
| Editable text | `framework/widgets/editable-text` |
| Lists and scrolling | `framework/widgets/scroll`, `framework/widgets/scroll-view` |
| Routes and navigation | `framework/widgets/navigation` |
| Focus and keyboard actions | `framework/widgets/focus-scope`, `framework/widgets/shortcuts` |
| Drawing | `ui/canvas`, `ui/paint`, `framework/widgets/custom-paint` |
| Images and decoration | `framework/widgets/image`, `framework/painting/box-decoration` |

Controllers, FocusNodes, images, and other resources supplied by the application retain their own lifetimes. Dispose them when their owner finishes. A TextEditingController belongs to one mounted EditableText; OS composition and selection are coordinated through the SDK's editing service.

Custom render objects use the common layout, paint, hit-test, and invalidation contracts in [framework/rendering/](src/framework/rendering/). Keep drawing in `paint`, invalidate layout or paint through the render object, and release owned resources during disposal.

Each requested frame paints and submits to the renderer. Renderer admission (`accepted`) does not confirm display. Matching geometry, paint versions or previous admission cannot suppress later redraw, animation or scrolling frames. Existing resource reuse within repaint boundaries and layers remains available.

For low-level scene consumers, `FrameworkRoot.build(scene)` returns a `FrameRecording`. Respect owner gates such as first-frame deferral through `shouldSubmitFrame()`, and call `frameSubmitted(token)` after renderer admission. The capture and disposal contracts live in [ui/frame.ts](src/ui/frame.ts); recordings and submitted GPU work have separate resource lifetimes.

## Build

From the repository root, after `npm install`:

```powershell
npm run build --workspace @urivf/core
```

Use `npm run build:sdk` to build the complete package set. When consuming locally packed packages, supply and reinstall the runner after changes; see the [CLI guide](sdk/tooling/cli/README.md#generate-and-supply).

Urivf implements a subset of Flutter's APIs. Check a module's declarations and the [Testbed](../sample/urivf-testbed-app-2/README.md) for available functionality. Platform readiness is described in the [project guide](../README.md#project-status).

## License

Urivf-authored code uses [BSD-3-Clause](LICENSE.md). Imported source and assets retain their notices in [licenses/](licenses/); source pins and ownership metadata are maintained in [upstream/](upstream/).
