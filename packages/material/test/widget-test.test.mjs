// SPDX-License-Identifier: BSD-3-Clause
// What @urivf/widget-test itself provides to a Material app.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Text } from '@urivf/core/framework/widgets/basic';
import { Ink } from '@urivf/material/ink-decoration';
import {
  DateTime,
  ListTile,
  MaterialApp,
  Scaffold,
  showDatePicker,
  TextButton,
} from '@urivf/material/widgets';
import { mountWidget } from '@urivf/widget-test';
import { Capture, font, mountApp, node, tap } from './support.mjs';

const timeout = 1_200_000;

test('a button that plays the Android click sound', { timeout }, async (t) => {
  let pressed = 0;
  const view = await mountApp(
    t,
    new Scaffold({ body: new TextButton({ child: new Text('Go'), onPressed: () => pressed++ }) }),
    { platform: { kind: 'native', operatingSystem: 'android' } },
  );
  await tap(view, 'Go');
  assert.equal(pressed, 1);
});

test('a list tile on Ink, without an asset bundle', { timeout }, async (t) => {
  let tapped = 0;
  const view = await mountApp(
    t,
    new Scaffold({
      body: new Ink({ child: new ListTile({ title: new Text('Tile'), onTap: () => tapped++ }) }),
    }),
  );
  await tap(view, 'Tile');
  assert.equal(tapped, 1);
});

test('an app built before mountWidget', { timeout }, async (t) => {
  const app = new MaterialApp({ home: new Scaffold({ body: new Text('Early') }) });
  const view = await mountWidget(app, { font });
  t.after(() => view.dispose());
  await view.pumpAndSettle();
  node(view, 'Early');
});

for (const [locales, cancel] of [
  [undefined, 'Cancel'],
  [['ko-KR'], '취소'],
])
  test(
    `a date picker on a device that speaks ${locales ?? 'the default'}`,
    { timeout },
    async (t) => {
      let context;
      const view = await mountApp(
        t,
        new Scaffold({ body: new Capture((value) => (context = value)) }),
        {
          app: { supportedLocales: ['en-US', 'ko-KR'] },
          width: 800,
          height: 700,
          ...(locales ? { locales } : {}),
        },
      );
      const answer = showDatePicker({
        context,
        firstDate: new DateTime(2026, 1, 1),
        lastDate: new DateTime(2026, 12, 31),
      });
      await view.pumpAndSettle(16, 120);
      await tap(view, cancel);
      assert.equal(await answer, null);
    },
  );
