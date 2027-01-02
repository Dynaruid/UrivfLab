# Urivf widget tests

Add `@urivf/widget-test` as a development dependency from your SDK supply. The app template includes it. Run `.test.mjs` files with `npm test`.

```js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SizedBox } from '@urivf/core/framework/widgets/basic';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { mountWidget } from '@urivf/widget-test';

test('the content is accessible', { timeout: 1_200_000 }, async (t) => {
  const view = await mountWidget(new Semantics({
    identifier: 'content', label: 'Content', child: new SizedBox(80, 32),
  }));
  t.after(() => view.dispose());
  assert.equal(view.findSemantics('content').length, 1);
});
```

`pump(milliseconds)` advances the test clock, runs the next scheduled frame and waits for layout publication. `pumpAndSettle()` continues while the widgets request frames. Use `findByKey`, `findSemantics`, `tap`, `pointer` and `key` to interact with the mounted view. Pass a font with `mountWidget(widget, { font: { family, bytes } })` for tests that shape text. Text is shaped without a display by the renderer the app installs: CanvasKit when it lists a Ganesh profile or none, the palettev module (Parley) when it lists palettev profiles and no Ganesh one, and the Graphite module (SkParagraph) when it lists `graphite-webgpu` alone. Semantics come from the actual framework tree.

An error that ends the view, such as a closed renderer, makes the next `pump` throw. So does an error the framework recovered from, such as a failed `build` that became an error widget. Pass `reportError` to receive recovered errors instead and keep pumping.

The test device speaks `en-US`; pass `locales` to change that. An app still answers in a language of its own `supportedLocales`, and those of a `MaterialApp` default to `['ko-KR']`, so give it `supportedLocales: ['en-US']` to test English text. `view.clipboard` holds the text clipboard. Images decode, but a test has no asset bundle or network: serve asset bytes with `loadAsset`.

A widget built before `mountWidget` sees the default platform, a browser on an unknown operating system. When its constructor reads the platform and the test sets another one, pass a function: `mountWidget(() => new MaterialApp({ … }), { platform })`.

`view.setEnvironment(environment)` changes the safe area or the keyboard of a mounted view without changing its size, as a browser does when its toolbar moves. `view.view` is the `ViewRuntime` that a host holds, for calls that the tester has no method for.

Use `backGesture` to drive the SDK's back-gesture channel. Set `platform: { kind: 'native', operatingSystem: 'android' }` to exercise Android route handling. The test clock controls layout and transitions. A device run is needed to observe Android system gestures, IME behavior or screen-reader speech.
