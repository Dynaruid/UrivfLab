// SPDX-License-Identifier: BSD-3-Clause
// A browser moves its toolbar with a list of the page, and not with other vertical drags.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Builder, Column, SizedBox } from '@urivf/core/framework/widgets/basic';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { GestureDetector } from '@urivf/core/framework/widgets/gesture-detector';
import { Navigator } from '@urivf/core/framework/widgets/navigation';
import { ScrollController } from '@urivf/core/framework/widgets/scroll-controller';
import { ListView } from '@urivf/core/framework/widgets/scroll-view';
import { HitTestBehavior } from '@urivf/core/framework/rendering/pointer-listener';
import { freezeEnvironment } from '@urivf/core/ui/frame';
import {
  CupertinoApp,
  CupertinoMenuAnchor,
  CupertinoMenuItem,
  CupertinoPageRoute,
  CupertinoPageScaffold,
  CupertinoPicker,
  CupertinoSheetRoute,
  CupertinoSlider,
} from '@urivf/cupertino/widgets';
import { PrimaryScrollController } from '@urivf/core/framework/widgets/primary-scroll-controller';
import { mountWidget } from '@urivf/widget-test';

const timeout = 1_200_000;
const platform = { kind: 'web', operatingSystem: 'iOS', isTest: true };
const environment = (bottom) =>
  freezeEnvironment({
    safeArea: { top: 0, right: 0, bottom, left: 0 },
    safeAreaSource: 'css',
    keyboardInset: 0,
    keyboardSource: 'unavailable',
    textScale: 1,
    textScaleSource: 'application',
  });
const row = (child) => new SizedBox(400, 100, child);
const gestures = (callbacks) =>
  row(new GestureDetector(row(), { behavior: HitTestBehavior.opaque, ...callbacks }));
const rows = (count) => Array.from({ length: count }, () => row());

/** Rows of 100 px under each other, each with its own way to take a drag. */
async function mount(t, children, options = {}) {
  let navigator;
  const view = await mountWidget(
    () =>
      new CupertinoApp({
        home: new Builder((context) => {
          navigator = Navigator.of(context);
          return new CupertinoPageScaffold({ child: children(context) });
        }),
      }),
    { platform, width: 400, height: 600, ...options },
  );
  t.after(() => view.dispose());
  await view.pumpAndSettle();
  let contact = 0;
  return {
    view,
    get navigator() {
      return navigator;
    },
    /** Whether the toolbar may follow a finger that has just come down here. */
    press(y) {
      contact++;
      view.pointer('down', 200, y, contact);
      const moves = view.view.scrollsPage(contact);
      view.pointer('cancel', 200, y, contact);
      assert.equal(view.view.scrollsPage(contact), false, 'forgotten once it is up');
      return moves;
    },
  };
}

test('only a list that can move takes the toolbar along', { timeout }, async (t) => {
  const { press } = await mount(
    t,
    () =>
      new ListView({
        children: [
          row(),
          gestures({ onTap() {}, onLongPress() {} }),
          row(new CupertinoSlider({ value: 0.5, onChanged() {} })),
          gestures({ onVerticalDragUpdate() {} }),
          gestures({ onPanUpdate() {} }),
          row(
            new CupertinoPicker({
              itemExtent: 32,
              onSelectedItemChanged() {},
              children: rows(20),
            }),
          ),
          ...rows(20),
        ],
      }),
  );
  assert.deepEqual(
    [50, 150, 250, 350, 450, 550].map((y) => press(y)),
    // an empty row, a button, a slider, a vertical drag, a pan and a picker
    [true, true, true, false, false, false],
  );
});

test('a gesture that wins later takes the finger from the list', { timeout }, async (t) => {
  let held = false;
  const { view } = await mount(
    t,
    () =>
      new ListView({
        children: [
          gestures({
            onLongPress() {
              held = true;
            },
          }),
          ...rows(20),
        ],
      }),
  );
  view.pointer('down', 200, 50);
  assert.equal(view.view.scrollsPage(1), true);
  // The press is timed by the clock of the host, and not by the one of the test.
  const limit = Date.now() + 10_000;
  while (!held && Date.now() < limit) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(held, true);
  assert.equal(view.view.scrollsPage(1), false);
  view.pointer('up', 200, 50);
});

test('a list that fits and a page without one leave the toolbar', { timeout }, async (t) => {
  const short = await mount(t, () => new ListView({ children: rows(3) }));
  assert.equal(short.press(50), false);
  const plain = await mount(t, () => new Column(rows(3)));
  assert.equal(plain.press(50), false);
});

test('a page over another one moves the toolbar, and a sheet does not', { timeout }, async (t) => {
  const list = () => new ListView({ children: rows(30) });
  const shown = await mount(t, list);
  assert.equal(shown.press(300), true);
  void shown.navigator.push(
    new CupertinoPageRoute({ builder: () => new CupertinoPageScaffold({ child: list() }) }),
  );
  await shown.view.pumpAndSettle(16, 120);
  assert.equal(shown.press(300), true, 'a page');
  shown.navigator.pop();
  await shown.view.pumpAndSettle(16, 120);
  void shown.navigator.push(new CupertinoSheetRoute({ builder: list }));
  await shown.view.pumpAndSettle(16, 120);
  assert.equal(shown.press(300), false, 'a sheet');
});

test('the list of a menu leaves the toolbar', { timeout }, async (t) => {
  let menu;
  const shown = await mount(
    t,
    () =>
      new ListView({
        children: [
          new CupertinoMenuAnchor({
            menuChildren: Array.from(
              { length: 40 },
              () => new CupertinoMenuItem({ child: row(), onPressed() {} }),
            ),
            builder: (_context, controller) => {
              menu = controller;
              return row();
            },
          }),
          ...rows(30),
        ],
      }),
  );
  assert.equal(shown.press(300), true);
  menu.open();
  await shown.view.pumpAndSettle(16, 120);
  assert.equal(shown.press(300), false, 'the menu is open');
  menu.close();
  await shown.view.pumpAndSettle(16, 120);
  assert.equal(shown.press(300), true, 'the menu is closed');
});

test('a finger keeps its list while the safe area changes', { timeout }, async (t) => {
  const controller = new ScrollController();
  let bottom;
  const { view } = await mount(
    t,
    (context) => {
      bottom = MediaQuery.paddingOf(context).bottom;
      return new ListView({ controller, children: rows(30) });
    },
    { environment: environment(160) },
  );
  view.pointer('down', 200, 500);
  for (const y of [480, 460, 440]) view.pointer('move', 200, y);
  const before = controller.offset;
  assert.ok(before > 0);
  // A move can come before the next frame, and one after it.
  view.setEnvironment(environment(120));
  view.pointer('move', 200, 420);
  assert.equal(controller.offset, before + 20);
  await view.pump();
  assert.equal(bottom, 120);
  view.pointer('move', 200, 400);
  assert.equal(controller.offset, before + 40);
  view.pointer('up', 200, 400);
  await view.pumpAndSettle(16, 300);
  controller.dispose();
});

test('a tap on the status bar scrolls the primary list to its top', { timeout }, async (t) => {
  let controller;
  const { view } = await mount(
    t,
    () =>
      new Builder((context) => {
        controller = PrimaryScrollController.of(context);
        return new ListView({ children: rows(30) });
      }),
  );
  controller.jumpTo(900);
  await view.pump();
  view.view.handleStatusBarTap();
  await view.pumpAndSettle(16, 120);
  assert.equal(controller.offset, 0);
});
