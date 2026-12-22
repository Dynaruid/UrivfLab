// SPDX-License-Identifier: BSD-3-Clause
// An icon glyph is a fixed-size leaf: the engine sizes it without a callback
// and its glyph is laid out after the placement. The result must equal the
// callback path and the icon_box rule.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import CanvasKitInit from 'canvaskit-wasm';
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { webTaffySession } from '@urivf/core/hosting/taffy-web';
import { PipelineOwner } from '@urivf/core/framework/rendering/object';
import { RenderFlex, RenderPadding } from '@urivf/core/framework/rendering/boxes';
import { RenderIconGlyph } from '../dist/framework/rendering/icon-glyph.js';
import { BoxConstraints } from '../dist/framework/rendering/constraints.js';
import { TextSpan } from '@urivf/core/framework/painting/text-span';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import { TextScaler } from '@urivf/core/framework/painting/text-scaler';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';

const module = new WebAssembly.Module(
  fs.readFileSync(new URL(import.meta.resolve('@urivf/core/hosting/taffy.wasm'))),
);
const sizes = [24, 18, 40, 0, 96.5];

function row(context, fixed) {
  const style = new TextStyle({ fontFamily: 'Noto Sans KR', fontSize: 20 });
  const icons = sizes.map(
    (size, index) =>
      new RenderIconGlyph(
        {
          size,
          mirror: false,
          label: null,
          labelDirection: null,
          paragraph: {
            span: new TextSpan({ text: 'AgW한'[index] }),
            style,
            scaler: TextScaler.noScaling,
            placeholderCount: 0,
            font: context.font,
            scale: 1,
          },
        },
        context,
      ),
  );
  // An own layout hook keeps a box a measurement boundary.
  if (!fixed)
    for (const icon of icons) {
      const { performLayout } = icon;
      icon.performLayout = performLayout;
    }
  const padded = icons.map((icon) => new RenderPadding(EdgeInsets.all(3), icon));
  const flex = new RenderFlex(
    'vertical',
    0,
    icons.map((_, index) => ({ flex: index === 2 ? 1 : 0, fit: 'loose' })),
    'min',
    'start',
    { textDirection: 'ltr' },
  );
  flex.setChildren(padded);
  const engine = webTaffySession(module);
  const demands = [];
  const record = (result) => {
    demands.push(...result.demands.map((demand) => demand.kind));
    return result;
  };
  const owner = new PipelineOwner({
    taffy: {
      ...engine,
      layoutTree: (q) => record(engine.layoutTree(q)),
      layoutPreparedTree: (q) => record(engine.layoutPreparedTree(q)),
      resumeTree: (q) => record(engine.resumeTree(q)),
      resumePreparedTree: (q) => record(engine.resumePreparedTree(q)),
    },
  });
  owner.setRoot(flex);
  return {
    engine,
    flex,
    icons,
    owner,
    takeDemands: () => demands.splice(0),
    dispose() {
      owner.setRoot(undefined);
      owner.dispose();
      flex.setChildren([]);
      for (const box of padded) box.dispose();
      engine.close();
    },
  };
}
const snapshot = (icon) => ({
  size: { width: icon.size.width, height: icon.size.height },
  offset: { x: icon.layoutOffset.x, y: icon.layoutOffset.y },
  glyph: { width: icon.children[0].size.width, height: icon.children[0].size.height },
  glyphOffset: { x: icon.children[0].layoutOffset.x, y: icon.children[0].layoutOffset.y },
});

test('an icon glyph sized by the engine matches the callback path and the icon rule', async (t) => {
  const ck = await CanvasKitInit();
  const resources = new ResourceRegistry();
  t.after(() => resources.dispose());
  const library = new WebSkiaLibrary(
    ck,
    () => {
      throw new Error('Unexpected drawing surface allocation');
    },
    { id: 'fixed-leaf', generation: 1 },
  );
  library.bind(resources);
  const font = library.registerFont(
    'Noto Sans KR',
    fs.readFileSync(
      new URL('../sdk/tooling/cli/templates/urivf-app/assets/NotoSansKR.ttf', import.meta.url),
    ),
  );
  const context = { resources, font, text: library, scale: 1 };
  const fixed = row(context, true);
  const measured = row(context, false);
  t.after(() => (fixed.dispose(), measured.dispose()));
  for (const view of [
    { width: 320, height: 600 },
    { width: 20, height: 600 },
    { width: 320, height: 90 },
    { width: 0, height: 0 },
    { width: 33.3, height: 251.7 },
    { width: 320, height: 600 },
  ]) {
    await fixed.owner.flushLayout(view);
    await measured.owner.flushLayout(view);
    for (const [index, icon] of fixed.icons.entries()) {
      assert.deepEqual(
        snapshot(icon),
        snapshot(measured.icons[index]),
        `icon ${sizes[index]} in ${view.width}x${view.height}`,
      );
      const c = icon.constraints;
      const rule = fixed.engine.iconBox({
        bounds: {
          min_width: c.minWidth,
          max_width: c.maxWidth,
          min_height: c.minHeight,
          max_height: c.maxHeight,
        },
        preferred: {
          min_width: sizes[index],
          max_width: sizes[index],
          min_height: sizes[index],
          max_height: sizes[index],
        },
        glyph: null,
      });
      assert.deepEqual({ width: icon.size.width, height: icon.size.height }, rule.size);
    }
    assert.deepEqual(fixed.takeDemands(), [], 'the engine asks for no icon measurement');
    assert.ok(measured.takeDemands().length <= sizes.length);
  }
  assert.ok(
    BoxConstraints.tightFor(24, 24).isTight,
    'an icon prefers a tight square of its configured size',
  );
  // A baseline is the glyph's own, read after the engine has placed the icon.
  for (const baseline of ['alphabetic', 'ideographic'])
    assert.equal(
      await fixed.flex.getDistanceToActualBaseline(baseline),
      await measured.flex.getDistanceToActualBaseline(baseline),
    );
  for (const kind of ['getMinIntrinsicWidth', 'getMaxIntrinsicWidth'])
    assert.equal(await fixed.flex[kind](Infinity), await measured.flex[kind](Infinity));
  for (const kind of ['getMinIntrinsicHeight', 'getMaxIntrinsicHeight'])
    assert.equal(await fixed.flex[kind](Infinity), await measured.flex[kind](Infinity));
});
