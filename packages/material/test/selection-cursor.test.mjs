// SPDX-License-Identifier: BSD-3-Clause
// The mouse cursor while a drag selects text: it stays the cursor of the text wherever the
// drag goes, and the release brings back the cursor under the pointer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Column, SizedBox, Text } from '@urivf/core/framework/widgets/basic';
import { TextEditingController } from '@urivf/core/framework/widgets/editable-text';
import { SelectableText as CoreSelectableText } from '@urivf/core/framework/widgets/selectable-text';
import { SystemMouseCursors } from '@urivf/core/services/mouse-cursor';
import { CupertinoTextField } from '@urivf/cupertino/text-field';
import { SelectableText } from '@urivf/material/selectable-text';
import { SelectionArea } from '@urivf/material/selection-area';
import { TextField } from '@urivf/material/text-field';
import { Scaffold } from '@urivf/material/widgets';
import { Capture, mountApp } from './support.mjs';

const timeout = 1_200_000;
const words = 'alpha beta gamma delta';
const editor = () => ({ id: 'field', controller: new TextEditingController(words) });

/** Drags from `start`, inside the subject, to the empty lower part of the page. */
async function drag(t, subject, start) {
  let owner;
  const view = await mountApp(
    t,
    new Scaffold({
      body: new Column([new Capture((context) => (owner = context.owner)), subject]),
    }),
  );
  // What the platform is told to show.
  let shown;
  t.mock.method(
    owner.services.platformServices.channels.mouseCursor,
    'invokeMethod',
    async (_method, args) => (shown = args.get('kind')),
  );
  const cursor = async () => {
    await view.pump(16);
    return shown;
  };
  const seen = {};
  view.pointer('down', 180, start, 1, 'mouse');
  seen.down = await cursor();
  for (const x of [190, 210, 240]) view.pointer('move', x, start, 1, 'mouse');
  seen.inside = await cursor();
  for (const y of [100, 200, 300]) {
    view.pointer('move', 240, y, 1, 'mouse');
    seen.moved = shown;
    assert.equal(await cursor(), seen.moved, 'A frame does not change the cursor');
  }
  view.pointer('up', 240, 300, 1, 'mouse');
  seen.released = await cursor();
  return seen;
}

const held = (kind) => ({ down: kind, inside: kind, moved: kind, released: 'basic' });
for (const [name, subject, start] of [
  ['a Material text field', () => new TextField(editor()), 24],
  ['a Cupertino text field', () => new CupertinoTextField(editor()), 16],
  ['a selectable text', () => new SelectableText(words), 10],
  ['a selectable text of the core', () => new CoreSelectableText(words), 10],
  ['a selection area', () => new SelectionArea({ child: new Text(words) }), 10],
])
  test(`${name} keeps the text cursor`, { timeout }, async (t) =>
    assert.deepEqual(await drag(t, subject(), start), held('text')),
  );

test('a text field keeps its own cursor', { timeout }, async (t) => {
  const field = new TextField({ ...editor(), mouseCursor: SystemMouseCursors.help });
  assert.deepEqual(await drag(t, field, 24), held('help'));
});

test('a selection that starts between two texts shows the text cursor', { timeout }, async (t) => {
  const area = new SelectionArea({
    child: new Column([new Text(words), new SizedBox(400, 40), new Text(words)]),
  });
  assert.deepEqual(await drag(t, area, 45), { ...held('text'), down: 'basic' });
});

test('a disabled text field has no text cursor', { timeout }, async (t) => {
  for (const field of [TextField, CupertinoTextField])
    assert.deepEqual(await drag(t, new field({ ...editor(), enabled: false }), 16), held('basic'));
});
