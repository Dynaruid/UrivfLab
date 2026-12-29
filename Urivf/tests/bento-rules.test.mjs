// SPDX-License-Identifier: BSD-3-Clause
// Single-child boxes whose sizing rule runs inside the Rust tree. Each case is
// compared with the same class measured through its own layout callback.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { RenderBox } from '@urivf/core/framework/rendering/object';
import { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import {
  RenderAspectRatio,
  RenderLimitedBox,
  RenderPadding,
} from '@urivf/core/framework/rendering/boxes';
import { RenderOffstage } from '@urivf/core/framework/rendering/offstage';
import { webTaffySession } from '@urivf/core/hosting/taffy-web';

const module = new WebAssembly.Module(
  fs.readFileSync(new URL(import.meta.resolve('@urivf/core/hosting/taffy.wasm'))),
);

class Leaf extends RenderBox {
  constructor(width, height) {
    super();
    this.preferred = { width, height };
    this.received = [];
  }
  performLayout(c) {
    this.received.push([c.minWidth, c.maxWidth, c.minHeight, c.maxHeight]);
    return c.constrain(this.preferred);
  }
  computeDryLayout(c) {
    return c.constrain(this.preferred);
  }
  computeMinIntrinsicWidth() {
    return this.preferred.width / 2;
  }
  computeMaxIntrinsicWidth() {
    return this.preferred.width;
  }
  computeMinIntrinsicHeight() {
    return this.preferred.height / 2;
  }
  computeMaxIntrinsicHeight() {
    return this.preferred.height;
  }
  computeDistanceToActualBaseline() {
    return 7;
  }
  computeDryBaseline() {
    return 7;
  }
}

// The frontend rule commands. A box laid out in the tree never calls them.
const ruleCommands = ['limitBounds', 'aspectSize', 'scaleExtent'];
function counted(engine) {
  const calls = { rules: 0, demands: 0 };
  const session = { ...engine };
  for (const name of ruleCommands)
    session[name] = (q) => {
      calls.rules++;
      return engine[name](q);
    };
  for (const name of ['layoutTree', 'resumeTree'])
    session[name] = (q) => {
      const result = engine[name](q);
      calls.demands += result.demands.length;
      return result;
    };
  return { session, calls };
}
/** The same class with its layout callback as an own property is measured by the frontend. */
function callbackOnly(box) {
  const prototype = Object.getPrototypeOf(box);
  Object.defineProperty(box, 'performLayout', {
    value: prototype.performLayout,
  });
  return box;
}
const read = async (box, constraints, calls) => {
  const child = box.children[0];
  if (child) child.received.length = 0;
  await box.layout(constraints, { parentUsesSize: true });
  calls.layout = { ...calls };
  return {
    size: { ...box.size },
    child: child && {
      size: { ...child.size },
      offset: { ...child.layoutOffset },
    },
    childConstraints: child?.received.at(-1),
    baseline: await box.getDistanceToActualBaseline('alphabetic'),
    dry: await box.getDryLayout(constraints),
    intrinsic: [
      await box.getMinIntrinsicWidth(40),
      await box.getMaxIntrinsicWidth(40),
      await box.getMinIntrinsicHeight(60),
      await box.getMaxIntrinsicHeight(60),
      await box.getMinIntrinsicWidth(Infinity),
      await box.getMaxIntrinsicHeight(Infinity),
    ],
  };
};

const bounded = new BoxConstraints(0, 200, 0, 120);
const tall = new BoxConstraints(0, 200, 0, Infinity);
const wide = new BoxConstraints(0, Infinity, 0, 120);
const open = new BoxConstraints(0, Infinity, 0, Infinity);
const tight = BoxConstraints.tightFor(90, 40);
const floor = new BoxConstraints(50, 200, 30, Infinity);

const cases = {
  'LimitedBox limits only an unbounded axis': {
    make: (child) => new RenderLimitedBox(80, 50, child),
    constraints: [bounded, tall, wide, open, tight, floor],
    children: [() => new Leaf(300, 300), () => new Leaf(30, 20), () => undefined],
    expect: [
      // A 300x300 child under an unbounded height takes the limit of 50.
      [(make) => make(new Leaf(300, 300)), tall, { width: 200, height: 50 }],
      [(make) => make(new Leaf(300, 300)), open, { width: 80, height: 50 }],
      [(make) => make(new Leaf(300, 300)), bounded, { width: 200, height: 120 }],
      [(make) => make(undefined), floor, { width: 50, height: 30 }],
    ],
  },
  'AspectRatio sizes itself from the bounded axis and gives the child that size': {
    make: (child) => new RenderAspectRatio(2, child),
    constraints: [bounded, tall, wide, tight, floor],
    children: [() => new Leaf(300, 300), () => new Leaf(30, 20), () => undefined],
    expect: [
      [(make) => make(new Leaf(30, 20)), tall, { width: 200, height: 100 }],
      [(make) => make(new Leaf(30, 20)), wide, { width: 240, height: 120 }],
      [(make) => make(new Leaf(30, 20)), tight, { width: 90, height: 40 }],
    ],
  },
  'Offstage takes the smallest size and still lays out its child': {
    make: (child) => new RenderOffstage({ offstage: true, child }),
    constraints: [bounded, tall, tight, floor],
    children: [() => new Leaf(300, 300), () => new Leaf(30, 20), () => undefined],
    expect: [
      [(make) => make(new Leaf(30, 20)), bounded, { width: 0, height: 0 }],
      [(make) => make(new Leaf(30, 20)), floor, { width: 50, height: 30 }],
    ],
  },
  'Offstage that is shown sizes itself to its child': {
    // A shown Offstage is an ordinary proxy and uses the single-child placement.
    proxy: true,
    make: (child) => new RenderOffstage({ offstage: false, child }),
    constraints: [bounded, tall, tight, floor],
    children: [() => new Leaf(300, 300), () => new Leaf(30, 20), () => undefined],
    expect: [[(make) => make(new Leaf(30, 20)), bounded, { width: 30, height: 20 }]],
  },
};

for (const [name, spec] of Object.entries(cases))
  test(name, async () => {
    const engines = [];
    const open = () => (engines.push(webTaffySession(module)), engines.at(-1));
    try {
      for (const child of spec.children)
        for (const constraints of spec.constraints) {
          const tree = counted(open());
          const box = spec.make(child());
          box.setLayoutSession(tree.session);
          const callback = counted(open());
          const reference = callbackOnly(spec.make(child()));
          reference.setLayoutSession(callback.session);
          const label = `${constraints} child ${JSON.stringify(box.children[0]?.preferred)}`;
          assert.deepEqual(
            await read(box, constraints, tree.calls),
            await read(reference, constraints, callback.calls),
            label,
          );
          // The tree lays the box out. Only its opaque leaf is measured by callback.
          assert.deepEqual(
            tree.calls.layout,
            { rules: 0, demands: spec.proxy ? 0 : box.children.length },
            label,
          );
        }
      for (const [build, constraints, size] of spec.expect) {
        const box = build(spec.make);
        box.setLayoutSession(open());
        await box.layout(constraints, { parentUsesSize: true });
        assert.deepEqual({ ...box.size }, size, `${constraints}`);
      }
    } finally {
      for (const engine of engines) engine.close();
    }
  });

test('a rule box inside a registered parent adds no measurement request of its own', async () => {
  const engine = webTaffySession(module);
  try {
    const { session, calls } = counted(engine);
    const leaf = new Leaf(300, 300);
    const root = new RenderPadding(
      { left: 4, top: 6, right: 4, bottom: 6 },
      new RenderLimitedBox(80, 50, new RenderAspectRatio(2, leaf)),
    );
    root.setLayoutSession(session);
    await root.layout(new BoxConstraints(0, Infinity, 0, Infinity), {
      parentUsesSize: true,
    });
    assert.deepEqual({ ...root.size }, { width: 88, height: 52 });
    assert.deepEqual({ ...leaf.size }, { width: 80, height: 40 });
    assert.deepEqual(leaf.received.at(-1), [80, 80, 40, 40]);
    assert.deepEqual(calls, { rules: 0, demands: 1 });
  } finally {
    engine.close();
  }
});
