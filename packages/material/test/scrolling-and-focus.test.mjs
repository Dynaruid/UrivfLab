// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { Column, SizedBox, SliverToBoxAdapter, Text } from '@urivf/core/framework/widgets/basic';
import {
  AnimatedItemsController,
  AnimatedList,
} from '@urivf/core/framework/widgets/animated-scroll-view';
import {
  DraggableScrollableController,
  DraggableScrollableSheet,
} from '@urivf/core/framework/widgets/draggable-scrollable-sheet';
import { FocusNode } from '@urivf/core/framework/widgets/focus';
import { GlobalKey } from '@urivf/core/framework/widgets/global-key';
import { Navigator } from '@urivf/core/framework/widgets/navigation';
import {
  NestedScrollController,
  NestedScrollView,
} from '@urivf/core/framework/widgets/nested-scroll-view';
import { CustomScrollView, ListView } from '@urivf/core/framework/widgets/scroll-view';
import { Scrollable } from '@urivf/core/framework/widgets/scrollable';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { SelectionArea } from '@urivf/material/selection-area';
import {
  AlertDialog,
  MaterialPageRoute,
  Scaffold,
  showDialog,
  TextButton,
  TextField,
} from '@urivf/material/widgets';
import { Capture, mountApp, node, tap } from './support.mjs';

const timeout = 1_200_000;
/** A box of one semantics node, so that its bounds are those of the row. */
const row = (label, height = 50, key = null) =>
  new SizedBox(undefined, height, new Semantics({ container: true, child: new Text(label) }), key);
/** Lays out every child, so that a target below the fold has a context. */
const page = (...children) =>
  new CustomScrollView({ slivers: [new SliverToBoxAdapter({ child: new Column(children) })] });
const rows = (count, prefix = 'Row') =>
  Array.from({ length: count }, (_, index) => row(`${prefix} ${index}`));
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 0.5, `${message}: ${actual}, expected ${expected}`);
const top = (view, name) => node(view, name).bounds.y;

/** Drags by `distance` in steps of 20 and stops before release, so nothing is flung. */
async function drag(view, x, y, distance) {
  const steps = Math.ceil(Math.abs(distance) / 20);
  view.pointer('down', x, y);
  for (let step = 1; step <= steps; step++) {
    view.pointer('move', x, y + (distance * step) / steps);
    await view.pump(16);
  }
  await view.pump(500);
  view.pointer('move', x, y + distance);
  await view.pump(500);
  view.pointer('up', x, y + distance);
  await view.pumpAndSettle(16, 200);
}

test(
  'a nested scroll view hands a drag from the header to the body and back',
  { timeout },
  async (t) => {
    const controller = new NestedScrollController();
    const view = await mountApp(
      t,
      new Scaffold({
        body: new NestedScrollView({
          controller,
          headerSlivers: [new SliverToBoxAdapter({ child: row('Header', 200) })],
          bodyBuilder: (_context, inner) => new ListView({ controller: inner, children: rows(40) }),
        }),
      }),
      { width: 400, height: 600 },
    );
    const { outerController: outer, innerController: inner } = controller;
    assert.deepEqual([outer.offset, inner.offset], [0, 0]);
    await drag(view, 200, 550, -400);
    near(outer.offset, 200, 'the header is gone');
    assert.ok(inner.offset > 100 && inner.offset <= 200, `the body moved ${inner.offset}`);
    assert.equal(view.findSemantics('Header').length, 0);
    const moved = inner.offset;
    await drag(view, 200, 100, moved);
    assert.ok(inner.offset < moved, 'the body comes back');
    await drag(view, 200, 100, 450);
    assert.deepEqual([outer.offset, inner.offset], [0, 0]);
    near(top(view, 'Header'), 0, 'the header is back');
    near(top(view, 'Row 0'), 200, 'the body follows the header');
  },
);

test('an animated list matches its data after overlapping changes', { timeout }, async (t) => {
  const list = new AnimatedItemsController();
  const data = ['A', 'B', 'C'];
  const view = await mountApp(
    t,
    new Scaffold({
      body: new AnimatedList({
        controller: list,
        initialItemCount: data.length,
        itemBuilder: (_context, index) => row('Item ' + data[index]),
      }),
    }),
    { width: 400, height: 600 },
  );
  const shown = () =>
    view
      .findSemantics((found) => found.name.startsWith('Item '))
      .sort((a, b) => a.bounds.y - b.bounds.y)
      .map((found) => found.name.slice(5));
  const insert = (index, name) => {
    data.splice(index, 0, name);
    list.insertItem(index);
  };
  const remove = (index) => {
    const [name] = data.splice(index, 1);
    list.removeItem(index, () => row('Item ' + name + ' leaving'));
  };
  assert.deepEqual(shown(), data);
  insert(0, 'New');
  await view.pump(16);
  await view.pump(100);
  remove(2);
  await view.pump(16);
  await view.pump(100);
  assert.deepEqual(shown(), ['New', 'A', 'B leaving', 'C']);
  insert(2, 'Middle');
  remove(0);
  await view.pump(16);
  remove(data.length - 1);
  await view.pumpAndSettle(16, 120);
  assert.deepEqual(data, ['A', 'Middle']);
  assert.deepEqual(shown(), data);
  while (data.length) remove(0);
  await view.pumpAndSettle(16, 120);
  assert.deepEqual(shown(), []);
  insert(0, 'Again');
  await view.pumpAndSettle(16, 120);
  assert.deepEqual(shown(), ['Again']);
});

test('a selection over two texts is copied', { timeout }, async (t) => {
  const changes = [];
  const view = await mountApp(
    t,
    new Scaffold({
      body: new SelectionArea({
        onSelectionChanged: (content) => changes.push(content?.plainText ?? null),
        child: new Column([new Text('First line'), new Text('Second line')], {
          crossAlign: 'start',
        }),
      }),
    }),
    { platform: { kind: 'native', operatingSystem: 'windows' }, width: 400, height: 300 },
  );
  const first = node(view, 'First line').bounds;
  const second = node(view, 'Second line').bounds;
  const y = (bounds) => bounds.y + bounds.height / 2;
  view.pointer('down', first.x + 1, y(first), 1, 'mouse');
  await view.pump(16);
  view.pointer('move', first.x + 40, y(first), 1, 'mouse');
  await view.pump(16);
  view.pointer('move', second.x + second.width + 20, y(second), 1, 'mouse');
  await view.pump(16);
  view.pointer('up', second.x + second.width + 20, y(second), 1, 'mouse');
  await view.pumpAndSettle(16, 60);
  assert.match(changes.at(-1) ?? '', /^First line\n?Second line$/);
  view.key('c', { control: true });
  await view.pumpAndSettle(16, 60);
  assert.equal(view.clipboard, changes.at(-1));
});

test(
  'a draggable sheet grows before its list scrolls and shrinks after it',
  { timeout },
  async (t) => {
    const controller = new DraggableScrollableController();
    let list;
    const view = await mountApp(
      t,
      new Scaffold({
        body: new DraggableScrollableSheet({
          controller,
          initialChildSize: 0.5,
          minChildSize: 0.25,
          maxChildSize: 0.75,
          builder: (_context, scroll) => {
            list = scroll;
            return new ListView({ controller: scroll, children: rows(40) });
          },
        }),
      }),
      { width: 400, height: 800 },
    );
    near(top(view, 'Row 0'), 400, 'the sheet starts at half the height');
    await drag(view, 200, 700, -100);
    assert.ok(controller.size > 0.55 && controller.size < 0.65, `sheet ${controller.size}`);
    assert.equal(list.offset, 0);
    await drag(view, 200, 700, -300);
    near(controller.size * 800, 600, 'the sheet stops at its largest size');
    assert.ok(list.offset > 100, `the list scrolled ${list.offset}`);
    await drag(view, 200, 300, 450);
    near(list.offset, 0, 'the list is back at its start');
    assert.ok(controller.size < 0.75, `the sheet shrank to ${controller.size}`);
    await drag(view, 200, 700 - 100, 190);
    await drag(view, 200, 700, 90);
    near(controller.size * 800, 200, 'the sheet stops at its smallest size');
  },
);

test('a closing dialog takes no more keys and gives focus back', { timeout }, async (t) => {
  const pressed = [];
  const field = new FocusNode();
  let context;
  const view = await mountApp(
    t,
    new Scaffold({
      body: new Column([
        new TextField({ id: 'field', focusNode: field, autofocus: true }),
        new TextButton({
          child: new Text('Open'),
          onPressed: () => {
            void showDialog(context, {
              builder: (dialog) =>
                new AlertDialog({
                  title: new Text('Question'),
                  actions: [
                    new TextButton({
                      child: new Text('Close'),
                      autofocus: true,
                      onPressed: () => {
                        pressed.push('close');
                        Navigator.of(dialog).pop();
                      },
                    }),
                  ],
                }),
            });
          },
        }),
        new Capture((value) => (context = value)),
      ]),
    }),
    { width: 600, height: 500 },
  );
  assert.equal(field.hasFocus, true);
  await tap(view, 'Open');
  node(view, 'Question');
  assert.equal(field.hasFocus, false);
  view.key('Enter');
  await view.pump(16);
  await view.pump(16);
  assert.deepEqual(pressed, ['close']);
  // The dialog is still on screen. A second Enter must reach neither it nor the page.
  view.key('Enter');
  await view.pumpAndSettle(16, 120);
  assert.deepEqual(pressed, ['close']);
  assert.equal(view.findSemantics('Question').length, 0);
  assert.equal(field.hasFocus, true);
});

test('a page that closes under focus gives it back to the page below', { timeout }, async (t) => {
  const below = new FocusNode(),
    above = new FocusNode();
  let context;
  const view = await mountApp(
    t,
    new Scaffold({
      body: new Column([
        new TextField({ id: 'below', focusNode: below, autofocus: true }),
        new Capture((value) => (context = value)),
      ]),
    }),
    { width: 600, height: 500 },
  );
  void Navigator.of(context).push(
    new MaterialPageRoute({
      builder: () =>
        new Scaffold({
          body: new Column([new TextField({ id: 'above', focusNode: above, autofocus: true })]),
        }),
    }),
  );
  await view.pumpAndSettle(16, 120);
  assert.deepEqual([below.hasFocus, above.hasFocus], [false, true]);
  Navigator.of(context).pop();
  await view.pump(16);
  await view.pump(16);
  assert.equal(above.hasFocus, false, 'the closing page lost focus');
  await view.pumpAndSettle(16, 120);
  assert.equal(below.hasFocus, true);
});

for (const [alignment, y] of [
  [0, 0],
  [0.5, 275],
  [1, 550],
])
  test(`ensureVisible places its target at alignment ${alignment}`, { timeout }, async (t) => {
    const target = new GlobalKey('target');
    const view = await mountApp(
      t,
      new Scaffold({
        body: page(...rows(30, 'Before'), row('Target', 50, target), ...rows(30, 'After')),
      }),
      { width: 400, height: 600 },
    );
    const moved = Scrollable.ensureVisible(target.currentContext, { alignment, duration: 200 });
    await view.pumpAndSettle(16, 120);
    await moved;
    near(top(view, 'Target'), y, 'the target');
  });

for (const [alignment, y] of [
  [0, 0],
  [0.5, 275],
  [1, 550],
])
  for (const duration of [0, 200])
    test(
      `ensureVisible places a nested target at alignment ${alignment} in ${duration} ms`,
      { timeout },
      async (t) => {
        const target = new GlobalKey('target');
        const inner = page(...rows(20, 'Inner'), row('Target', 50, target), ...rows(20, 'Rest'));
        const view = await mountApp(
          t,
          new Scaffold({
            body: page(
              ...rows(20, 'Before'),
              new SizedBox(undefined, 200, inner),
              ...rows(20, 'After'),
            ),
          }),
          { width: 400, height: 600 },
        );
        const moved = Scrollable.ensureVisible(target.currentContext, { alignment, duration });
        await view.pumpAndSettle(16, 120);
        await moved;
        near(top(view, 'Target'), y, 'the target');
      },
    );
