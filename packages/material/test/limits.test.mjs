// SPDX-License-Identifier: BSD-3-Clause
// Sizes that real apps reach are drawn and laid out. Past the remaining limits only the widget
// that exceeds them fails.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Builder,
  Column,
  Expanded,
  Row,
  SizedBox,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { CustomPainter } from '@urivf/core/framework/rendering/custom-paint';
import { CustomPaint } from '@urivf/core/framework/widgets/custom-paint';
import { Offstage } from '@urivf/core/framework/widgets/offstage';
import { RepaintBoundary } from '@urivf/core/framework/widgets/repaint-boundary';
import { ScrollController } from '@urivf/core/framework/widgets/scroll-controller';
import { ListView, SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { editingLimits, shortenEdit } from '@urivf/core/ui/editing';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import { textLimits } from '@urivf/core/ui/text';
import { TextEditingController } from '@urivf/core/framework/widgets/editable-text';
import { TextField } from '@urivf/material/text-field';
import { mountApp, node, trial } from './support.mjs';

const timeout = 1_200_000;
const list = (count, build) => Array.from({ length: count }, (_, index) => build(index));

class Painter extends CustomPainter {
  constructor(paint) {
    super();
    this.draw = paint;
  }
  paint(canvas, size) {
    this.draw(canvas, size);
  }
  shouldRepaint() {
    return true;
  }
}
const paint = new Paint({ color: 0xff336699 });
const box = (index) => ({ x: index % 300, y: index % 200, width: 2, height: 2 });
const painted = (draw) => new CustomPaint(new SizedBox(300, 200), { painter: new Painter(draw) });
const polyline = (points) => {
  const path = new Path();
  path.moveTo(0, 0);
  for (let index = 1; index < points; index++) path.lineTo(index / 20, index % 50);
  return path;
};
const lines = (count) => list(count, (index) => 'line ' + index).join('\n');

const sizes = {
  '1,000 texts in one repaint boundary': () =>
    new SingleBoxScrollView({
      child: new Column(list(1000, (index) => new Text('Text ' + (index % 40)))),
    }),
  '20,000 rectangles': () =>
    painted((canvas) => list(20_000, (index) => canvas.drawRect(box(index), paint))),
  '20,000 rectangles in a clip': () =>
    painted((canvas) => {
      canvas.save();
      canvas.clipRect({ x: 0, y: 0, width: 300, height: 200 });
      list(20_000, (index) => canvas.drawRect(box(index), paint));
      canvas.restore();
    }),
  'a text of 20,000 characters': () =>
    new SingleBoxScrollView({ child: new Text('A long text. '.repeat(1539)) }),
  'a text of 1,000 lines': () => new SingleBoxScrollView({ child: new Text(lines(1000)) }),
};
for (const [name, build] of Object.entries(sizes))
  test(name + ' work', { timeout }, async (t) => {
    const {
      errors,
      answers,
      switch: toggle,
    } = await trial(t, (big) => (big ? build() : new Text('Small')));
    await toggle();
    await answers();
    await toggle();
    await answers();
    assert.deepEqual(errors, []);
  });

const excesses = {
  'a text over the character limit': [
    () => new Text('x'.repeat(textLimits.units + 1)),
    /text budget/i,
  ],
  'a path over the operation limit': [
    () => painted((canvas) => canvas.drawPath(polyline(5000), paint)),
    /path/i,
  ],
};
for (const [name, [build, message]] of Object.entries(excesses))
  test(name + ' fails alone', { timeout }, async (t) => {
    const {
      view,
      errors,
      answers,
      switch: toggle,
    } = await trial(t, (big) =>
      big ? new Column([new SizedBox(300, 200, build()), new Text('Beside')]) : new Text('Small'),
    );
    await toggle();
    assert.ok(errors.length > 0);
    for (const error of errors) assert.match(String(error), message);
    assert.equal(view.findSemantics('Beside').length, 1);
    await answers();
    await toggle();
    await answers();
  });

test('a text field shows 130 lines and keeps answering', { timeout }, async (t) => {
  const controller = new TextEditingController(lines(130));
  const { errors, answers, view } = await trial(
    t,
    () => new TextField({ id: 'field', controller, maxLines: null, minLines: 5 }),
  );
  t.after(() => controller.dispose());
  await answers();
  controller.text = lines(5000);
  await view.pumpAndSettle();
  await answers();
  assert.deepEqual(errors, []);
});

test('an edit that is too long keeps what fits', () => {
  const most = editingLimits.units,
    before = 'ab';
  assert.equal(shortenEdit(before, 'a' + 'x'.repeat(most - 2) + 'b'), null);
  const cut = shortenEdit(before, 'a' + 'x'.repeat(most * 2) + 'b');
  assert.equal(cut.text, 'a' + 'x'.repeat(most - 2) + 'b');
  assert.equal(cut.caret, most - 1);
  const pair = shortenEdit(before, 'a' + '\u{1f600}'.repeat(most) + 'b');
  assert.equal(pair.text, 'a' + '\u{1f600}'.repeat(most / 2 - 1) + 'b');
  assert.equal(shortenEdit('', 'x'.repeat(most + 9)).text.length, most);
});

/** A list joins the texts of its rows in one label. */
const shows = (view, text) =>
  view.findSemantics((item) => item.name?.split('\n').includes(text)).length > 0;
/** Live engine paragraphs of the view, read from its resource registry. */
const watched = (watch, child) =>
  new Builder((context) => {
    watch.totals = () => context.services.resources.accountedTotals;
    return child;
  });

test('a table with more texts than the budget releases rows off screen', { timeout }, async (t) => {
  const columns = 16,
    watch = {},
    controller = new ScrollController();
  const errors = [];
  const view = await mountApp(
    t,
    watched(
      watch,
      ListView.builder({
        controller,
        itemExtent: 20,
        itemCount: 1000,
        itemBuilder: (_context, row) =>
          new Row(list(columns, (column) => new Expanded(new Text(`${row}:${column}`)))),
      }),
    ),
    { width: 1920, height: 1040, reportError: ({ exception }) => errors.push(exception) },
  );
  const visible = (1040 / 20) * columns;
  assert.ok(visible < textLimits.retainedResources);
  assert.ok(shows(view, '0:15') && shows(view, '51:15'));
  await view.pump(16);
  assert.ok(watch.totals().resident <= textLimits.retainedResources, 'rows ahead are released');
  // Rows that were released come back with their text.
  for (const offset of [100, 1000, 1500, 1200, 0]) {
    controller.jumpTo(offset);
    await view.pump(16);
    await view.pump(16);
    assert.ok(shows(view, `${Math.ceil(offset / 20)}:15`), `row at ${offset}`);
    assert.ok(watch.totals().resident <= textLimits.retainedResources + 2 * columns);
  }
  assert.deepEqual(errors, []);
});

test('texts on screen may exceed the budget', { timeout }, async (t) => {
  const watch = {},
    errors = [],
    rows = 104,
    columns = 16;
  const view = await mountApp(
    t,
    watched(
      watch,
      new Column(
        list(
          rows,
          (row) =>
            new SizedBox(
              1920,
              10,
              new Row(list(columns, (column) => new Expanded(new Text(`${row}:${column}`)))),
            ),
        ),
      ),
    ),
    { width: 1920, height: 1040, reportError: ({ exception }) => errors.push(exception) },
  );
  node(view, '103:15');
  assert.ok(watch.totals().resident >= rows * columns);
  assert.deepEqual(errors, []);
});

test('a hidden page gives its texts to the page on screen', { timeout }, async (t) => {
  const watch = {},
    errors = [];
  const page = (name, shown) =>
    new Offstage(
      new RepaintBoundary(
        new SizedBox(
          1000,
          1000,
          new Column(
            list(40, (row) => new Row(list(20, (column) => new Text(`${name} ${row}:${column} `)))),
          ),
        ),
      ),
      { offstage: !shown },
    );
  const {
    view,
    answers,
    switch: toggle,
  } = await trial(
    t,
    (second) => watched(watch, new Column([page('One', !second), page('Two', second)])),
    {
      width: 1920,
      height: 1400,
      subject: { width: 1000, height: 1000 },
      reportError: ({ exception }) => errors.push(exception),
    },
  );
  for (const name of ['Two', 'One', 'Two']) {
    await toggle();
    node(view, `${name} 39:19 `);
    await answers();
    assert.ok(watch.totals().resident <= textLimits.retainedResources + 64);
  }
  assert.deepEqual(errors, []);
});
