// SPDX-License-Identifier: BSD-3-Clause
// A control with a label around it is one of the nodes of the list that scrolls it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FoundationBuildMode } from '@urivf/core/foundation/constants';
import { Column, SizedBox, SliverToBoxAdapter } from '@urivf/core/framework/widgets/basic';
import { CustomScrollView, SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import {
  CupertinoApp,
  CupertinoButton,
  CupertinoPageScaffold,
  CupertinoSlider,
} from '@urivf/cupertino/widgets';
import { mountWidget } from '@urivf/widget-test';

const timeout = 1_200_000;
const button = () => new CupertinoButton({ child: new SizedBox(40, 40), onPressed() {} });
const slider = () =>
  new Semantics({
    label: 'Weight',
    child: new CupertinoSlider({ value: 0.25, onChanged() {} }),
  });
const scrolls = {
  SingleBoxScrollView: (child) => new SingleBoxScrollView({ child }),
  CustomScrollView: (child) =>
    new CustomScrollView({ slivers: [new SliverToBoxAdapter({ child })] }),
};

for (const [name, scroll] of Object.entries(scrolls))
  for (const [order, children] of Object.entries({
    'after a button': () => [button(), slider()],
    'before a button': () => [slider(), button()],
  }))
    test(`${name} holds a labeled slider ${order}`, { timeout }, async (t) => {
      const { mode } = FoundationBuildMode;
      // The check that failed is left out of a release.
      FoundationBuildMode.mode = 'debug';
      t.after(() => {
        FoundationBuildMode.mode = mode;
      });
      const view = await mountWidget(
        () =>
          new CupertinoApp({
            home: new CupertinoPageScaffold({
              child: scroll(new Column([...children(), new SizedBox(10, 900)])),
            }),
          }),
        {
          platform: { kind: 'web', operatingSystem: 'iOS', isTest: true },
          width: 400,
          height: 600,
        },
      );
      t.after(() => view.dispose());
      await view.pumpAndSettle();
      // The list is a node of its own inside the node of the scroll view.
      const lists = view.findSemantics(({ role }) => role === 'list');
      assert.equal(lists.length, 1);
      assert.match(lists[0].id, /-scrolling$/);
      assert.equal(lists[0].children.length, 2);
    });
