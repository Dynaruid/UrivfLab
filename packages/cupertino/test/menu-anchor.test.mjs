// SPDX-License-Identifier: BSD-3-Clause
// A pull-down menu opens from its anchor, answers the page and closes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Center, Column, Text } from '@urivf/core/framework/widgets/basic';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import {
  CupertinoApp,
  CupertinoButton,
  CupertinoMenuAnchor,
  CupertinoMenuItem,
  CupertinoPageScaffold,
} from '@urivf/cupertino/widgets';
import { mountWidget } from '@urivf/widget-test';

const timeout = 1_200_000;
const font = {
  family: 'UrivfSample',
  bytes: readFileSync(
    new URL(
      '../../../Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoSansKR.ttf',
      import.meta.url,
    ),
  ),
};

class Page extends StatefulWidget {
  createState() {
    return new PageState();
  }
}
class PageState extends State {
  answer = 'none';
  build() {
    const item = (label, enabled = true) =>
      new CupertinoMenuItem({
        child: new Text(label),
        onPressed: enabled ? () => this.setState(() => (this.answer = label)) : null,
      });
    return new CupertinoPageScaffold({
      child: new Center(
        new Column(
          [
            new Text('Answer ' + this.answer),
            new CupertinoMenuAnchor({
              menuChildren: [item('Copy'), item('Paste'), item('Delete', false)],
              builder: (_context, controller) =>
                new CupertinoButton({
                  child: new Text('Edit'),
                  onPressed: () => (controller.isOpen ? controller.close() : controller.open()),
                }),
            }),
          ],
          { mainSize: 'min' },
        ),
      ),
    });
  }
}

test('a pull-down menu opens, answers and closes', { timeout }, async (t) => {
  const view = await mountWidget(
    () => new CupertinoApp({ supportedLocales: ['en-US'], home: new Page() }),
    { font, width: 400, height: 600 },
  );
  t.after(() => view.dispose());
  await view.pumpAndSettle();
  const one = (name) => {
    const found = view.findSemantics(name);
    assert.equal(found.length, 1, `Expected one "${name}", found ${found.length}`);
    return found[0];
  };
  const tap = async (name) => {
    view.tap(one(name));
    await view.pumpAndSettle(16, 120);
  };
  assert.equal(view.findSemantics('Paste').length, 0);

  await tap('Edit');
  // The menu grows from the anchor to its full size, where its items can be tapped.
  assert.ok(one('Copy').bounds.height > 0);
  await tap('Delete');
  one('Answer none');
  one('Paste');

  await tap('Paste');
  one('Answer Paste');
  assert.equal(view.findSemantics('Copy').length, 0, 'the menu should be closed');

  // It opens again after a close.
  await tap('Edit');
  await tap('Copy');
  one('Answer Copy');
  assert.equal(view.findSemantics('Paste').length, 0, 'the menu should be closed');
});
