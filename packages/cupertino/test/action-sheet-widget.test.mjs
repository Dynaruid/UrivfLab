// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Directionality, MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { SizedBox } from '@urivf/core/framework/widgets/basic';
import { CupertinoActionSheet } from '@urivf/cupertino/action-sheet';
import { mountWidget } from '@urivf/widget-test';

test(
  'cancel-only sheet shrink-wraps without an empty main section',
  { timeout: 1_200_000 },
  async (t) => {
    const media = {
      width: 400,
      height: 320,
      scale: 1,
      safeArea: { left: 0, top: 0, right: 0, bottom: 10 },
      keyboardInset: 0,
      textScale: 1,
    };
    const view = await mountWidget(
      new MediaQuery(
        media,
        new Directionality('ltr', new CupertinoActionSheet({ cancelButton: new SizedBox(10, 60) })),
      ),
    );
    t.after(() => view.dispose());
    const [dialog] = view.findSemantics((node) => node.sourceRole === 'dialog');
    assert.ok(dialog);
    assert.equal(dialog.bounds.height, 60);
  },
);
