// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { TextPainter } from '@urivf/core/framework/painting/text-painter';
import { TextSpan } from '@urivf/core/framework/painting/text-span';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { Canvas } from '@urivf/core/ui/canvas';
import { Offset } from '@urivf/core/ui/offset';

test(
  'only the range painted by the DOM is omitted from the shaped paragraph',
  { timeout: 1_200_000 },
  () => {
    const resources = new ResourceRegistry();
    function resource(kind) {
      const id = resources.allocateId(kind);
      resources.register({ ...id, kind }, () => {});
      return id;
    }
    const font = resource('font');
    const text = {
      layout(input) {
        return {
          input,
          resource: resource('paragraph'),
          indexUnit: 'utf16',
          width: 40,
          height: 20,
          minIntrinsicWidth: 40,
          maxIntrinsicWidth: 40,
          longestLine: 40,
          alphabeticBaseline: 15,
          ideographicBaseline: 16,
          overflow: false,
          unresolvedGlyphs: 0,
          lines: [],
        };
      },
      boxes(_layout, start, end) {
        assert.deepEqual([start, end], [1, 3]);
        return [
          { rect: { x: 10, y: 0, width: 10, height: 20 }, direction: 'ltr' },
          { rect: { x: 30, y: 0, width: 10, height: 20 }, direction: 'rtl' },
        ];
      },
    };
    const painter = new TextPainter(
      { text: new TextSpan({ text: 'abאב' }), textDirection: 'ltr' },
      { font, resources, text, scale: 1 },
    );
    const paint = () => {
      const canvas = new Canvas();
      painter.paint(canvas, new Offset(7, 9));
      return canvas.commands;
    };
    try {
      painter.layout({ maxWidth: 40 });
      const original = paint();
      assert.deepEqual(
        original.map((c) => c.op),
        ['paragraph'],
      );
      assert.ok(painter._setDomPaintedSelection({ anchor: 3, focus: 1 }));
      assert.equal(painter._setDomPaintedSelection({ anchor: 1, focus: 3 }), false);
      const partial = paint();
      assert.deepEqual(
        partial.map((c) => c.op),
        ['save', 'clipRect', 'clipRect', 'paragraph', 'restore'],
      );
      assert.deepEqual(
        partial.slice(1, 3).map((c) => [c.rect.x, c.rect.y, c.rect.width, c.clipOp]),
        [
          [17, 9, 10, 'difference'],
          [37, 9, 10, 'difference'],
        ],
      );
      assert.deepEqual(partial[3], original[0]);
      painter._setDomPaintedSelection({ anchor: 0, focus: 4 });
      assert.deepEqual(paint(), []);
      painter._setDomPaintedSelection({ anchor: 2, focus: 2 });
      assert.deepEqual(paint(), original);
      painter._setDomPaintedSelection({ anchor: 1, focus: 3 });
      painter._setDomPaintedSelection(null);
      assert.deepEqual(paint(), original);
    } finally {
      painter.dispose();
      resources.releaseProducer(font);
    }
  },
);
