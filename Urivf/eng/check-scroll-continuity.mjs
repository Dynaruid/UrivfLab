// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FoundationBuildMode } from '../dist/foundation/constants.js';
import { Cubic, Curves, ThreePointCubic } from '../dist/framework/animation/curves.js';
import { BoxConstraints } from '../dist/framework/rendering/constraints.js';
import { AxisDirection } from '../dist/framework/painting/basic-types.js';
import { RenderBox } from '../dist/framework/rendering/object.js';
import {
  GrowthDirection,
  RenderSliverToBoxAdapter,
  SliverPhysicalParentData,
} from '../dist/framework/rendering/sliver.js';
import {
  RenderShrinkWrappingViewport,
  RenderViewport,
} from '../dist/framework/rendering/viewport.js';
import { ViewportOffset } from '../dist/framework/rendering/viewport-offset.js';
import { Offset } from '../dist/ui/offset.js';

const timeout = 1_200_000;

test(
  'Bezier inversion preserves progress near the endpoints, flat slopes and the join',
  { timeout },
  () => {
    const coordinate = (u, a, b) => u * (3 * a + u * (3 * b - 6 * a + u * (1 + 3 * a - 3 * b)));
    for (const curve of [Curves.easeIn, new Cubic(0, 0.8, 0, 1.2), new Cubic(1, -0.2, 0, 1.3)]) {
      for (const u of [0.0001, 0.198, 0.5, 0.87321, 0.87322, 0.9999]) {
        const input = coordinate(u, curve.a, curve.c);
        const expected = coordinate(u, curve.b, curve.d);
        assert.ok(Math.abs(curve.transform(input) - expected) < 1e-8, `${curve} at ${u}`);
      }
    }
    const stationary = new Cubic(1, 1 / 3, 0, 2 / 3);
    const adjacent = [0.5 - Number.EPSILON / 4, 0.5, 0.5 + Number.EPSILON / 2];
    for (const input of adjacent)
      assert.ok(
        Math.abs(stationary.transform(input) - (0.5 + Math.cbrt((input - 0.5) / 4))) < 1e-8,
      );
    assert.ok(Curves.easeIn.transform(0.6574) < Curves.easeIn.transform(0.6576));
    const identity = new ThreePointCubic(
      new Offset(0.05, 0.05),
      new Offset(0.16, 0.16),
      new Offset(0.2, 0.2),
      new Offset(0.35, 0.35),
      new Offset(0.6, 0.6),
    );
    for (const input of [0, 0.19999, 0.2, 0.20001, 0.9444, 0.94441, 1])
      assert.ok(Math.abs(identity.transform(input) - input) < 1e-8);
    for (const curve of [Curves.easeIn, identity]) {
      assert.ok(Object.is(curve.transform(-0), -0));
      assert.equal(curve.transform(1), 1);
      assert.throws(() => curve.transform(NaN), RangeError);
    }
    assert.ok(new Cubic(0, 2, 1, 2).transform(0.5) > 1);
    assert.throws(() => new Cubic(NaN, 0, 1, 1).transform(0.25), /did not converge/);
    const mode = FoundationBuildMode.mode;
    try {
      FoundationBuildMode.mode = 'debug';
      assert.throws(() => identity.transform(NaN), /outside \[0,1\]/);
    } finally {
      FoundationBuildMode.mode = mode;
    }
  },
);

test(
  'ThreePointCubic reads live custom offsets without creating Cubic instances',
  { timeout },
  () => {
    let y = 0.05;
    class DynamicOffset extends Offset {
      get dy() {
        return y;
      }
    }
    const curve = new ThreePointCubic(
      new DynamicOffset(0.05, 0),
      new Offset(0.16, 0.16),
      new Offset(0.2, 0.2),
      new Offset(0.35, 0.42),
      new Offset(0.6, 0.8),
    );
    const defineProperty = Object.defineProperty;
    let definitions = 0;
    const outputs = [];
    try {
      Object.defineProperty = (...args) => {
        if (args[0] instanceof Cubic) definitions++;
        return defineProperty(...args);
      };
      outputs.push(curve.transform(0.1));
      y = 0.19;
      outputs.push(curve.transform(0.1), curve.transform(0.5));
    } finally {
      Object.defineProperty = defineProperty;
    }
    assert.equal(definitions, 0);
    assert.ok(outputs[1] > outputs[0]);
    assert.equal(
      outputs[1],
      new Cubic(0.05 / 0.2, y / 0.2, 0.16 / 0.2, 0.16 / 0.2).transform(0.5) * 0.2,
    );
  },
);

class Row extends RenderBox {
  performLayout(constraints) {
    return constraints.constrain({ width: 80, height: 10 });
  }
  hitTestSelf() {
    return true;
  }
}

test(
  'viewport sibling traversal follows insertion, movement and a centered layout',
  { timeout },
  () => {
    class CustomViewport extends RenderViewport {
      setupParentData(child) {
        child.parentData = new SliverPhysicalParentData();
      }
    }
    for (const Viewport of [RenderViewport, RenderShrinkWrappingViewport, CustomViewport]) {
      const rows = Array.from({ length: 24 }, () => new Row());
      const children = rows.map((child) => new RenderSliverToBoxAdapter({ child }));
      const centered = Viewport !== RenderShrinkWrappingViewport;
      const viewport = new Viewport({
        children,
        offset: ViewportOffset.fixed(0),
        crossAxisDirection: AxisDirection.right,
        ...(centered ? { center: children[12], anchor: 0.5 } : {}),
      });
      const traverse = (direction) => {
        const forward = direction === 'forward';
        const result = [];
        const advance = forward ? viewport.childAfter : viewport.childBefore;
        for (
          let child = forward ? viewport.firstChild : viewport.lastChild;
          child;
          child = advance(child)
        )
          result.push(child);
        return result;
      };
      const check = (expected) => {
        const snapshot = viewport.children;
        let scans = 0;
        const indexOf = Array.prototype.indexOf;
        let forward, reverse;
        try {
          Array.prototype.indexOf = function (...args) {
            if (this === snapshot) scans++;
            return indexOf.apply(this, args);
          };
          forward = traverse('forward');
          reverse = traverse('reverse');
        } finally {
          Array.prototype.indexOf = indexOf;
        }
        assert.deepEqual(forward, expected);
        assert.deepEqual(reverse, [...expected].reverse());
        assert.equal(scans, Viewport === CustomViewport ? expected.length * 2 : 0);
      };
      try {
        check(children);
        const constraints = BoxConstraints.loose({ width: 80, height: 260 });
        viewport.layout(constraints);
        if (centered) {
          assert.equal(children[11].constraints.growthDirection, GrowthDirection.reverse);
          assert.equal(children[12].constraints.growthDirection, GrowthDirection.forward);
          assert.ok(
            viewport.paintOffsetOf(children[11]).dy < viewport.paintOffsetOf(children[12]).dy,
          );
        }
        viewport.remove(children[23]);
        assert.throws(() => viewport.childBefore(children[23]), /must belong/);
        viewport.move(children[2], children[13]);
        viewport.insert(children[23], children[0]);
        let expected = [
          children[0],
          children[23],
          children[1],
          ...children.slice(3, 14),
          children[2],
          ...children.slice(14, 23),
        ];
        check(expected);
        expected = [...expected].reverse();
        viewport.setChildren(expected);
        check(expected);
        viewport.layout(constraints);
        assert.deepEqual(
          viewport.childrenInHitTestOrder,
          [...viewport.childrenInPaintOrder].reverse(),
        );
        const semanticOrder = [];
        viewport.visitChildrenForSemantics((child) => semanticOrder.push(child));
        assert.deepEqual(
          semanticOrder,
          viewport.childrenInPaintOrder.filter(
            (child) => child.geometry.visible || child.geometry.cacheExtent > 0,
          ),
        );
      } finally {
        viewport.setChildren([]);
        viewport.dispose();
        children.forEach((child) => child.dispose());
        rows.forEach((row) => row.dispose());
      }
    }
  },
);
