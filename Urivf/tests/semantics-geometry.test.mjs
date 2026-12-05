// SPDX-License-Identifier: BSD-3-Clause
import { testLayoutSession } from './taffy-test-session.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { FoundationBuildMode } from '../dist/foundation/constants.js';
import { RenderProxyBox } from '../dist/framework/rendering/boxes.js';
import { BoxConstraints } from '../dist/framework/rendering/constraints.js';
import { PipelineOwner } from '../dist/framework/rendering/object.js';
import { Rect } from '../dist/ui/rect.js';

test(
  'a changed child boundary also assembles the ancestor that updated its geometry',
  { timeout: 1_200_000 },
  (t) => {
    const mode = FoundationBuildMode.mode;
    FoundationBuildMode.mode = 'debug';
    t.after(() => {
      FoundationBuildMode.mode = mode;
    });
    class Boundary extends RenderProxyBox {
      height = 52;
      assemblies = 0;
      get semanticBounds() {
        return Rect.fromLTWH(0, 0, 100, this.height);
      }
      describeSemanticsConfiguration(config) {
        super.describeSemanticsConfiguration(config);
        config.isSemanticBoundary = true;
      }
      assembleSemanticsNode(node, config, children) {
        this.assemblies++;
        super.assembleSemanticsNode(node, config, children);
      }
    }
    const pipeline = new PipelineOwner({ taffy: testLayoutSession() }),
      child = new Boundary(),
      parent = new Boundary(child);
    pipeline.rootNode = parent;
    try {
      parent.layout(BoxConstraints.tightFor(100, 52));
      pipeline.enableSemantics({ onSemanticsUpdate: (update) => update.dispose() });
      pipeline.flushSemantics();
      const initial = parent.assemblies;
      child.height = 36;
      child.markNeedsSemanticsUpdate();
      pipeline.flushSemantics();
      assert.equal(child.debugSemantics.rect.height, 36);
      assert.equal(parent.assemblies, initial + 1);
    } finally {
      pipeline.disableSemantics();
      pipeline.rootNode = null;
      parent.dispose();
      child.dispose();
      pipeline.dispose();
    }
  },
);
