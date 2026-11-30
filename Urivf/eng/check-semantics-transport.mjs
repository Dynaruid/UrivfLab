// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PipelineOwner } from '@urivf/core/framework/rendering/object';
import {
  SemanticsConfiguration,
  SemanticsNode,
  flattenSemantics,
} from '@urivf/core/framework/semantics/semantics';
import { SemanticsTransportSnapshot } from '@urivf/core/internal/framework/rendering/semantics-transport';
import { Matrix4 } from '@urivf/core/math/matrix4';
import { Rect } from '@urivf/core/ui/rect';

test(
  'retained semantics publish geometry, preserve actions and recover a discarded capture',
  { timeout: 1_200_000 },
  () => {
    const pipeline = new PipelineOwner({ onSemanticsUpdate() {} });
    const handle = pipeline.ensureSemantics();
    const root = SemanticsNode.root({ owner: pipeline.semanticsOwner });
    const branch = new SemanticsNode();
    const target = new SemanticsNode();
    const sibling = new SemanticsNode();
    root.rect = Rect.fromLTWH(0, 0, 400, 200);
    branch.rect = Rect.fromLTWH(0, 0, 140, 60);
    target.rect = Rect.fromLTWH(10, 10, 35, 20);
    sibling.rect = Rect.fromLTWH(220, 0, 80, 50);
    let activations = 0;
    const config = (label) => {
      const result = new SemanticsConfiguration();
      result.label = label;
      result.textDirection = 'ltr';
      return result;
    };
    const targetConfig = config('Target');
    targetConfig.onTap = () => {
      activations++;
    };
    target.updateWith({ config: targetConfig });
    sibling.updateWith({ config: config('Sibling') });
    branch.updateWith({ config: config('Branch'), childrenInInversePaintOrder: [target] });
    root.updateWith({ config: config('Root'), childrenInInversePaintOrder: [sibling, branch] });

    const transport = new SemanticsTransportSnapshot(pipeline, () => true);
    const render = { semanticBounds: root.rect };
    const capture = () => transport.capture(render, undefined, undefined, true);
    const read = (capture, node) =>
      flattenSemantics(capture.nodes).find(({ sourceNodeId }) => sourceNodeId === node.id);
    const data = (capture) =>
      flattenSemantics(capture.nodes).map(
        ({ sourceNodeId, name, bounds, scrollPosition, actions }) => ({
          sourceNodeId,
          name,
          bounds,
          scrollPosition,
          actions: Object.keys(actions ?? {}),
        }),
      );
    try {
      const original = capture();
      assert(original.commit());
      branch.transform = Matrix4.translationValues(4, 0, 0);
      const patch = capture();
      assert(patch.changes?.length);
      assert(patch.visited < original.visited);
      assert.equal(read(patch, target).bounds.x, 14);
      assert.equal(read(patch, sibling), read(original, sibling));
      assert.equal(read(patch, target).actions.activate, read(original, target).actions.activate);
      assert(patch.commit());
      read(patch, target).actions.activate();
      assert.equal(activations, 1);

      const full = new SemanticsTransportSnapshot(pipeline, () => true).capture(render);
      assert.deepEqual(data(patch), data(full));

      branch.transform = Matrix4.translationValues(13, 0, 0);
      const discarded = capture();
      assert(discarded.changes?.length);
      const recovered = capture();
      assert.equal(recovered.changes, undefined);
      assert.equal(discarded.commit(), false);
      assert(recovered.commit());
      assert.equal(read(recovered, target).bounds.x, 23);

      target.updateWith({ config: config('Renamed') });
      const replaced = capture();
      assert.equal(replaced.changes, undefined);
      assert(replaced.commit());
      assert.equal(read(replaced, target).name, 'Renamed');
      read(patch, target).actions.activate();
      assert.equal(activations, 1);
    } finally {
      transport.invalidate();
      handle.dispose();
      pipeline.dispose();
    }
  },
);
