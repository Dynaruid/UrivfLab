// SPDX-License-Identifier: BSD-3-Clause
// On the web a view can go on behind the bars of the browser. Modals stay in the part that is seen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Align, Builder, SizedBox } from '@urivf/core/framework/widgets/basic';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { freezeEnvironment } from '@urivf/core/ui/frame';
import {
  CupertinoApp,
  CupertinoMenuAnchor,
  CupertinoMenuItem,
  CupertinoPageScaffold,
  showCupertinoSheet,
} from '@urivf/cupertino/widgets';
import { mountWidget } from '@urivf/widget-test';

const timeout = 1_200_000;
const HEIGHT = 994;
/** A menu of its own keeps this far from the edges. */
const MARGIN = 8;

async function mount(t, { kind, top, bottom, x = 0, y = 0 }) {
  let context;
  let menu;
  const view = await mountWidget(
    () =>
      new CupertinoApp({
        home: new Builder((home) => {
          context = home;
          return new CupertinoPageScaffold({
            child: new Align(
              new CupertinoMenuAnchor({
                menuChildren: Array.from(
                  { length: y === 0 ? 40 : 3 },
                  () =>
                    new CupertinoMenuItem({ child: new SizedBox(undefined, 20), onPressed() {} }),
                ),
                builder: (_context, controller) => {
                  menu = controller;
                  return new SizedBox(100, 40);
                },
              }),
              x,
              y,
            ),
          });
        }),
      }),
    {
      platform: { kind, operatingSystem: kind === 'web' ? 'iOS' : 'ios', isTest: true },
      width: 400,
      height: HEIGHT,
      environment: freezeEnvironment({
        safeArea: { top, right: 0, bottom, left: 0 },
        safeAreaSource: 'css',
        keyboardInset: 0,
        keyboardSource: 'unavailable',
        textScale: 1,
        textScaleSource: 'application',
      }),
    },
  );
  t.after(() => view.dispose());
  await view.pumpAndSettle();
  /** The top and the bottom of the one thing found. */
  const place = (query) => {
    const found = view.findSemantics(query);
    assert.equal(found.length, 1);
    const { y, height } = found[0].bounds;
    return [Math.round(y), Math.round(y + height)];
  };
  return {
    async openMenu() {
      menu.open();
      await view.pumpAndSettle(16, 120);
      return place(({ sourceRole }) => sourceRole === 'menu');
    },
    async openSheet(options) {
      let padding;
      void showCupertinoSheet({
        context,
        ...options,
        builder: () =>
          new Builder((sheet) => {
            padding = MediaQuery.paddingOf(sheet);
            return new Semantics({ label: 'sheet', container: true, child: SizedBox.expand() });
          }),
      });
      await view.pumpAndSettle(16, 120);
      return { place: place('sheet'), padding: [padding.top, padding.bottom] };
    },
  };
}

test('a menu opens between the bars of the browser', { timeout }, async (t) => {
  const bars = { kind: 'web', top: 120, bottom: 160 };
  const long = await (await mount(t, bars)).openMenu();
  assert.deepEqual(long, [120 + MARGIN, HEIGHT - 160 - MARGIN]);
  const low = await (await mount(t, { ...bars, y: 1 })).openMenu();
  assert.ok(low[1] <= HEIGHT - 160 - MARGIN, `it ends at ${low[1]}`);
  // Without an expanded view there is nothing to keep clear of, and an app keeps its own way.
  const plain = await (await mount(t, { kind: 'web', top: 0, bottom: 0 })).openMenu();
  assert.deepEqual(plain, [MARGIN, HEIGHT - MARGIN]);
  const native = await (await mount(t, { kind: 'native', top: 59, bottom: 34 })).openMenu();
  assert.deepEqual(native, [MARGIN, HEIGHT - MARGIN]);
});

test('a sheet begins below the status bar', { timeout }, async (t) => {
  const gap = Math.round(HEIGHT * 0.08);
  const expanded = await mount(t, { kind: 'web', top: 120, bottom: 160 });
  assert.deepEqual(await expanded.openSheet(), { place: [128, HEIGHT], padding: [0, 160] });
  const handle = await mount(t, { kind: 'web', top: 120, bottom: 160 });
  assert.deepEqual(await handle.openSheet({ showDragHandle: true }), {
    place: [128, HEIGHT],
    padding: [15, 160],
  });
  const plain = await mount(t, { kind: 'web', top: 0, bottom: 0 });
  assert.deepEqual(await plain.openSheet(), { place: [gap, HEIGHT], padding: [0, 0] });
  const native = await mount(t, { kind: 'native', top: 59, bottom: 34 });
  assert.deepEqual(await native.openSheet(), { place: [gap, HEIGHT], padding: [0, 34] });
});
