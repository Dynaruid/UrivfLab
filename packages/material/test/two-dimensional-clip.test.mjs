// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { ValueKey } from '@urivf/core/foundation/key';
import { Align, SizedBox, Text } from '@urivf/core/framework/widgets/basic';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import {
  TwoDimensionalScrollController,
  TwoDimensionalScrollView,
} from '@urivf/core/framework/widgets/two-dimensional-scroll-view';
import { Alignment } from '@urivf/core/framework/painting/alignment';
import { Offset } from '@urivf/core/ui/offset';
import { mountApp } from './support.mjs';

const key = new ValueKey('grid');

class Grid extends StatefulWidget {
  constructor(controller) {
    super();
    this.controller = controller;
  }
  createState() {
    return (Grid.state = new GridState());
  }
}
class GridState extends State {
  size = 200;
  build() {
    const grid = new TwoDimensionalScrollView({
      key,
      rowCount: 2,
      columnCount: 2,
      rowExtent: 100,
      columnExtent: 100,
      controller: this.widget.controller,
      cellBuilder: (_context, row, column) => new Text(`${row}:${column}`),
    });
    return new Align(new SizedBox(this.size, this.size, grid), { alignment: Alignment.topLeft });
  }
  resize(size) {
    this.setState(() => (this.size = size));
  }
}

/** Whether the grid paints its cells in a clip layer. */
function clips(view) {
  let found;
  const visit = (element) => {
    const render = element.findRenderObject();
    if (render && 'sourceCurrentVicinities' in render) found = render;
    else element.visitChildren(visit);
  };
  visit(view.findByKey(key)[0]);
  assert.ok(found, 'The grid has a viewport');
  const name = Object.keys(found).find((name) => name.endsWith('_clipRectLayer'));
  return found[name].layer !== null;
}

test('a grid that fits has no clip layer and gets one only while a cell is cut', async (t) => {
  const controller = new TwoDimensionalScrollController();
  const view = await mountApp(t, new Grid(controller), { width: 400, height: 400 });
  t.after(() => controller.dispose());
  assert.equal(clips(view), false);

  Grid.state.resize(150);
  await view.pumpAndSettle();
  assert.equal(clips(view), true);
  controller.jumpTo(new Offset(50, 50));
  await view.pumpAndSettle();
  assert.equal(clips(view), true);

  Grid.state.resize(200);
  await view.pumpAndSettle();
  assert.equal(clips(view), false);

  // The second row and column are laid out for the cache but not painted.
  Grid.state.resize(100);
  await view.pumpAndSettle();
  assert.deepEqual([controller.offset.dx, controller.offset.dy], [0, 0]);
  assert.equal(clips(view), false);
  controller.jumpTo(new Offset(0, 30));
  await view.pumpAndSettle();
  assert.equal(clips(view), true);
});
