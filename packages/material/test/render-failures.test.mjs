// SPDX-License-Identifier: BSD-3-Clause
// A render object that throws in layout or paint is replaced by an error box. The error is
// reported and everything around the box keeps its layout and its input.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Column,
  Expanded,
  IntrinsicHeight,
  Padding,
  SizedBox,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { CustomPainter } from '@urivf/core/framework/rendering/custom-paint';
import { SingleChildLayoutDelegate } from '@urivf/core/framework/rendering/custom-layout';
import { CustomSingleChildLayout } from '@urivf/core/framework/widgets/custom-layout';
import { CustomPaint } from '@urivf/core/framework/widgets/custom-paint';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import { LayoutBuilder } from '@urivf/core/framework/widgets/layout-builder';
import { CustomScrollView, ListView } from '@urivf/core/framework/widgets/scroll-view';
import { RepaintBoundary } from '@urivf/core/framework/widgets/repaint-boundary';
import { SliverToBoxAdapter } from '@urivf/core/framework/widgets/basic';
import { Offset } from '@urivf/core/ui/offset';
import { Size } from '@urivf/core/ui/size';
import { trial } from './support.mjs';

const timeout = 1_200_000;

class Delegate extends SingleChildLayoutDelegate {
  constructor(where) {
    super();
    this.where = where;
  }
  getSize(constraints) {
    if (this.where === 'size') throw new Error('delegate broke');
    return constraints.constrain(new Size(50, 50));
  }
  getPositionForChild() {
    if (this.where === 'position') throw new Error('delegate broke');
    return Offset.zero;
  }
  shouldRelayout(old) {
    return old.where !== this.where;
  }
}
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
const beside = (child) => new Column([child, new Text('Beside')]);
const painted = (paint) =>
  beside(new CustomPaint(new Text('Inside'), { painter: new Painter(paint) }));
const cases = {
  'a ListView in a Column': {
    build: () => beside(new ListView({ children: [new Text('Row')] })),
    message: /bounded dimensions/,
  },
  'an Expanded in an unbounded Column': {
    build: () =>
      new CustomScrollView({
        slivers: [
          new SliverToBoxAdapter({
            child: beside(
              new Padding(EdgeInsets.all(8), new Column([new Expanded(new Text('Inside'))])),
            ),
          }),
        ],
      }),
    message: /unbounded/,
  },
  'a layout delegate that throws for its size': {
    build: () => beside(new CustomSingleChildLayout(new Text('Inside'), new Delegate('size'))),
    message: /delegate broke/,
  },
  'a layout delegate that throws for its child': {
    build: () => beside(new CustomSingleChildLayout(new Text('Inside'), new Delegate('position'))),
    message: /delegate broke/,
  },
  'a LayoutBuilder under IntrinsicHeight': {
    build: () => beside(new IntrinsicHeight(new LayoutBuilder(() => new Text('Inside')))),
    message: /intrinsic/i,
  },
  'a sliver that throws': {
    build: () =>
      new CustomScrollView({
        slivers: [
          new SliverToBoxAdapter({ child: new Text('Beside') }),
          new SliverToBoxAdapter({
            child: new CustomSingleChildLayout(new Text('Inside'), new Delegate('size')),
          }),
        ],
      }),
    message: /delegate broke/,
  },
  'a sliver list that throws for its extents': {
    build: () =>
      beside(
        new SizedBox(
          200,
          100,
          new ListView({
            children: [new Text('Row')],
            itemExtentBuilder: () => {
              throw new Error('extent broke');
            },
          }),
        ),
      ),
    message: /extent broke/,
  },
  'a painter that throws': {
    build: () =>
      painted(() => {
        throw new Error('painter broke');
      }),
    message: /painter broke/,
  },
  'a painter that throws inside a save': {
    build: () =>
      painted((canvas) => {
        canvas.save();
        canvas.translate(500, 500);
        throw new Error('painter broke');
      }),
    message: /painter broke/,
  },
  'a painter that throws inside a repaint boundary': {
    build: () =>
      beside(
        new RepaintBoundary(
          new CustomPaint(new SizedBox(20, 20), {
            painter: new Painter((canvas) => {
              canvas.save();
              throw new Error('painter broke');
            }),
          }),
        ),
      ),
    message: /painter broke/,
  },
};
for (const [name, { build, message }] of Object.entries(cases))
  test(`${name} fails alone`, { timeout }, async (t) => {
    const {
      view,
      errors,
      answers,
      switch: toggle,
    } = await trial(t, (failing) => (failing ? build() : new Text('Working')));
    await toggle();
    assert.ok(errors.length > 0, 'reported');
    for (const error of errors) assert.match(String(error), message);
    assert.equal(view.findSemantics('Beside').length, 1);
    await answers();
    await toggle();
    assert.equal(view.findSemantics('Working').length, 1);
    await answers();
  });

test('a failed box is laid out again when what it holds changes', { timeout }, async (t) => {
  let inner;
  class Inner extends StatefulWidget {
    createState() {
      return new InnerState();
    }
  }
  class InnerState extends State {
    fails = true;
    build() {
      inner = this;
      return new CustomSingleChildLayout(
        new Text('Inside'),
        new Delegate(this.fails ? 'size' : null),
      );
    }
  }
  const { view, errors, answers } = await trial(t, () =>
    beside(new Padding(EdgeInsets.all(4), new Inner())),
  );
  assert.equal(errors.length, 1);
  assert.equal(view.findSemantics('Inside').length, 0);
  inner.setState(() => (inner.fails = false));
  await view.pumpAndSettle();
  assert.equal(view.findSemantics('Inside').length, 1);
  assert.equal(errors.length, 1);
  await answers();
});

test('a change below a failed parent is laid out with it', { timeout }, async (t) => {
  let label;
  class Label extends StatefulWidget {
    createState() {
      return new LabelState();
    }
  }
  class LabelState extends State {
    text = 'Before';
    build() {
      label = this;
      return new Text(this.text);
    }
  }
  const delegate = new Delegate('size');
  const { view, errors, answers } = await trial(t, () =>
    beside(new CustomSingleChildLayout(new Label(), delegate)),
  );
  assert.equal(errors.length, 1);
  delegate.where = null;
  label.setState(() => (label.text = 'After'));
  await view.pumpAndSettle();
  assert.equal(view.findSemantics('After').length, 1);
  await answers();
});

test('a repaint boundary that failed paints again', { timeout }, async (t) => {
  let fails = true,
    drawn = 0;
  const { errors, answers } = await trial(t, () =>
    beside(
      new RepaintBoundary(
        new CustomPaint(new SizedBox(20, 20), {
          painter: new Painter(() => {
            if (fails) throw new Error('painter broke');
            drawn++;
          }),
        }),
      ),
    ),
  );
  assert.equal(errors.length, 1);
  fails = false;
  await answers();
  assert.ok(drawn > 0);
  assert.equal(errors.length, 1);
});

test('a Wasm trap ends the view', { timeout }, async (t) => {
  await assert.rejects(async () => {
    const { switch: toggle } = await trial(t, (failing) =>
      failing
        ? painted(() => {
            throw new WebAssembly.RuntimeError('unreachable');
          })
        : new Text('Working'),
    );
    await toggle();
  }, /unreachable/);
});
