// SPDX-License-Identifier: BSD-3-Clause
// A tab that is not seen is left alone while a keyboard opens or the toolbar of a browser moves.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Builder, SizedBox } from '@urivf/core/framework/widgets/basic';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { freezeEnvironment } from '@urivf/core/ui/frame';
import {
  BottomNavigationBarItem,
  CupertinoApp,
  CupertinoTabBar,
  CupertinoTabController,
  CupertinoTabScaffold,
} from '@urivf/cupertino/widgets';
import { mountWidget } from '@urivf/widget-test';

const timeout = 1_200_000;
const BAR = 50;
const environment = ({ bottom, keyboard = 0, textScale = 1 }) =>
  freezeEnvironment({
    safeArea: { top: 0, right: 0, bottom, left: 0 },
    safeAreaSource: 'css',
    keyboardInset: keyboard,
    keyboardSource: 'unavailable',
    textScale,
    textScaleSource: 'application',
  });

test('a hidden tab takes new insets when it is shown', { timeout }, async (t) => {
  const controller = new CupertinoTabController();
  /** The bottom padding and the text scale that each tab was built with, in order. */
  const built = [[], []];
  const view = await mountWidget(
    () =>
      new CupertinoApp({
        home: new CupertinoTabScaffold({
          controller,
          tabBar: new CupertinoTabBar({
            height: BAR,
            items: [0, 1].map(() => new BottomNavigationBarItem({ icon: new SizedBox(20, 20) })),
          }),
          tabBuilder: (_context, index) =>
            new Builder((context) => {
              const { bottom } = MediaQuery.paddingOf(context);
              built[index].push([bottom, MediaQuery.textScalerOf(context).scale(1)]);
              return SizedBox.expand();
            }),
        }),
      }),
    {
      platform: { kind: 'web', operatingSystem: 'iOS', isTest: true },
      width: 400,
      height: 600,
      environment: environment({ bottom: 160 }),
    },
  );
  t.after(async () => {
    await view.dispose();
    controller.dispose();
  });
  const take = () => built.map((tab) => tab.splice(0));
  const set = async (values) => {
    view.setEnvironment(environment(values));
    await view.pump();
  };
  const show = async (index) => {
    controller.index = index;
    await view.pumpAndSettle();
  };
  await view.pumpAndSettle();
  await show(1);
  await show(0);
  take();

  for (const bottom of [150, 135, 120]) await set({ bottom });
  let [shown, hidden] = take();
  assert.deepEqual(
    shown.map(([bottom]) => bottom),
    [150, 135, 120].map((bottom) => bottom + BAR),
  );
  assert.deepEqual(hidden, []);

  await show(1);
  [hidden, shown] = take();
  assert.deepEqual(shown.at(-1), [120 + BAR, 1]);
  assert.ok(
    shown.every(([bottom]) => bottom === 120 + BAR),
    'never built with the old insets',
  );

  await set({ bottom: 120, textScale: 2 });
  [hidden, shown] = take();
  assert.deepEqual(hidden.at(-1), [120 + BAR, 2], 'anything else reaches it at once');
  assert.deepEqual(shown.at(-1), [120 + BAR, 2]);
});
