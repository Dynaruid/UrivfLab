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

`pump(milliseconds)` advances the test clock, runs the next scheduled frame and waits for layout publication. `pumpAndSettle()` continues while the widgets request frames. Use `findByKey`, `findSemantics`, `tap`, `pointer` and `key` to interact with the mounted view. Pass a font with `mountWidget(widget, { font: { family, bytes } })` for tests that shape text. Text is shaped without a display by the renderer the app installs: CanvasKit when it lists a Ganesh profile or none, the Vello module (Parley) when it lists only Vello profiles. Semantics come from the actual framework tree.

Use `backGesture` to drive the SDK's back-gesture channel. Set `platform: { kind: 'native', operatingSystem: 'android' }` to exercise Android route handling. The test clock controls layout and transitions. A device run is needed to observe Android system gestures, IME behavior or screen-reader speech.
