// SPDX-License-Identifier: BSD-3-Clause
// A tag reaches every node that ends up right below the one that assembles them, also past a label
// that has no node of its own.
import { testLayoutSession } from './bento-test-session.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { RenderProxyBox } from '../dist/framework/rendering/boxes.js';
import { BoxConstraints } from '../dist/framework/rendering/constraints.js';
import { PipelineOwner } from '../dist/framework/rendering/object.js';
import { SemanticsTag } from '../dist/framework/semantics/semantics.js';

const timeout = 1_200_000;
const tag = new SemanticsTag('pane');

/** Each box describes itself with the function it is given. */
class Box extends RenderProxyBox {
  constructor(describe, child) {
    super(child);
    this.describe = describe;
  }
  describeSemanticsConfiguration(config) {
    super.describeSemanticsConfiguration(config);
    this.describe(config);
  }
}
class Pane extends Box {
  assembleSemanticsNode(node, config, children) {
    this.tagged = children.map((child) => [child.label, child.isTagged(tag)]);
    super.assembleSemanticsNode(node, config, children);
  }
}

/** A pane that tags its children, and labels one inside the other around a control. */
function open(t, labels, container = false) {
  let name = 'control';
  const control = new Box((config) => {
    config.isSemanticBoundary = true;
    config.textDirection = 'ltr';
    config.label = name;
  });
  let child = control;
  const wraps = [];
  for (const label of labels) {
    const outermost = wraps.length === labels.length - 1;
    child = new Box((config) => {
      config.textDirection = 'ltr';
      config.label = label;
      if (outermost && container) config.isSemanticBoundary = true;
    }, child);
    wraps.push(child);
  }
  const tags = new Box((config) => config.addTagForChildren(tag), child);
  const pane = new Pane((config) => {
    config.isSemanticBoundary = true;
  }, tags);
  // Everything right below a root has a node of its own.
  const root = new RenderProxyBox(pane);
  const pipeline = new PipelineOwner({ bento: testLayoutSession() });
  pipeline.rootNode = root;
  t.after(() => {
    pipeline.disableSemantics();
    pipeline.rootNode = null;
    for (const box of [root, pane, tags, ...wraps.reverse(), control]) box.dispose();
    pipeline.dispose();
  });
  root.layout(BoxConstraints.tightFor(100, 50));
  pipeline.enableSemantics({ onSemanticsUpdate: (update) => update.dispose() });
  pipeline.flushSemantics();
  return {
    get tagged() {
      return pane.tagged;
    },
    rename(next) {
      name = next;
      control.markNeedsSemanticsUpdate();
      pipeline.flushSemantics();
    },
    /** Gives the outermost label a node of its own, or takes it away. */
    contain(value) {
      container = value;
      wraps.at(-1).markNeedsSemanticsUpdate();
      pipeline.flushSemantics();
    },
    update() {
      pane.markNeedsSemanticsUpdate();
      pipeline.flushSemantics();
    },
  };
}

for (const labels of [[], ['label'], ['inner', 'outer']])
  test(`a control inside ${labels.length} labels has the tag of its pane`, { timeout }, (t) => {
    const view = open(t, labels);
    assert.deepEqual(view.tagged, [['control', true]]);
    view.rename('renamed');
    view.update();
    assert.deepEqual(view.tagged, [['renamed', true]]);
  });

test('the tag follows a label that loses and gets a node of its own', { timeout }, (t) => {
  const view = open(t, ['label'], true);
  assert.deepEqual(view.tagged, [['label', true]]);
  view.contain(false);
  assert.deepEqual(view.tagged, [['control', true]]);
  view.contain(true);
  assert.deepEqual(view.tagged, [['label', true]]);
});
