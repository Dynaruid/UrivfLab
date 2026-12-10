// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import CanvasKitInit from 'canvaskit-wasm';
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { webTaffySession } from '@urivf/core/hosting/taffy-web';
import { PipelineOwner } from '@urivf/core/framework/rendering/object';
import { RenderFlex } from '@urivf/core/framework/rendering/boxes';
import { RenderParagraph } from '@urivf/core/framework/rendering/paragraph';
import { taffyTextLeafStats } from '../dist/framework/rendering/taffy-tree.js';
import { TextSpan } from '@urivf/core/framework/painting/text-span';
import { TextStyle } from '@urivf/core/framework/painting/text-style';

const asset = (name) =>
  fs.readFileSync(
    new URL('../sdk/tooling/cli/templates/urivf-app/assets/' + name, import.meta.url),
  );
const module = new WebAssembly.Module(
  fs.readFileSync(new URL(import.meta.resolve('@urivf/core/hosting/taffy.wasm'))),
);
const hebrew = new TextStyle({ fontFamily: 'Noto Sans Hebrew' });
const paragraphs = {
  korean: [
    new TextSpan({
      text: '다람쥐 헌 쳇바퀴에 타고파. 폭 변경 한 번에 필요한 왕복을 줄이고 측정 대상을 옮긴다.',
    }),
  ],
  softHyphen: [
    new TextSpan({
      text: 'An extra­ordi­nary inter­nation­ali­zation of charac­ter­istic words.',
    }),
  ],
  rtl: [
    new TextSpan({
      text: 'שלום עולם, זהו טקסט ארוך בעברית שנועד לבדוק שבירת שורות מימין לשמאל.',
      style: hebrew,
    }),
    { textDirection: 'rtl' },
  ],
  bidi: [
    new TextSpan({
      children: [
        new TextSpan({ text: 'Mixed direction ' }),
        new TextSpan({ text: 'שלום עולם ', style: hebrew }),
        new TextSpan({ text: '한글 줄바꿈 확인 and back to Latin text.' }),
      ],
    }),
  ],
  ellipsis: [
    new TextSpan({
      text: 'The quick brown fox jumps over the lazy dog, and then keeps running until nightfall.',
    }),
    { maxLines: 2, overflow: 'ellipsis' },
  ],
  maxLines: [
    new TextSpan({
      text: 'The quick brown fox jumps over the lazy dog, and then keeps running until nightfall.',
    }),
    { maxLines: 2 },
  ],
  mixedStyles: [
    new TextSpan({
      children: [
        new TextSpan({ text: 'Small text then ' }),
        new TextSpan({
          text: 'BIG words here ',
          style: new TextStyle({ fontSize: 28 }),
        }),
        new TextSpan({
          text: 'and 한글 중간 크기 ',
          style: new TextStyle({ fontSize: 18 }),
        }),
        new TextSpan({ text: 'back to small again.' }),
      ],
    }),
  ],
  label: [new TextSpan({ text: 'Level 3' })],
  centered: [
    new TextSpan({ text: '가운데 정렬한 두 줄짜리 설명 문장입니다.' }),
    { textAlign: 'center' },
  ],
  unwrapped: [
    new TextSpan({
      text: 'One line that never wraps however narrow the column becomes.',
    }),
    { softWrap: false },
  ],
  longestLine: [
    new TextSpan({
      text: 'Width follows the longest line of this wrapped sentence.',
    }),
    { textWidthBasis: 'longestLine' },
  ],
};
const widths = [320, 180, 320, 96, 180, 250, 96, 320, 251, 133, 40, 500];

function column(context, shared) {
  const leaves = Object.values(paragraphs).map(
    ([span, options = {}]) =>
      new RenderParagraph(
        span,
        {
          textDirection: 'ltr',
          baseStyle: new TextStyle({
            fontFamily: 'Noto Sans KR',
            fontSize: 14,
          }),
          ...options,
        },
        context,
      ),
  );
  if (!shared) for (const leaf of leaves) leaf._disableTextModel();
  const flex = new RenderFlex(
    'vertical',
    0,
    leaves.map(() => ({ flex: 0, fit: 'loose' })),
    'min',
    'start',
    { textDirection: 'ltr' },
  );
  flex.setChildren(leaves);
  const engine = webTaffySession(module);
  let demands = 0;
  const count = (result) => {
    demands += result.demands.length;
    return result;
  };
  const owner = new PipelineOwner({
    taffy: {
      ...engine,
      layoutTree: (q) => count(engine.layoutTree(q)),
      layoutPreparedTree: (q) => count(engine.layoutPreparedTree(q)),
      resumeTree: (q) => count(engine.resumeTree(q)),
      resumePreparedTree: (q) => count(engine.resumePreparedTree(q)),
    },
  });
  owner.setRoot(flex);
  return {
    leaves,
    owner,
    takeDemands: () => [demands, (demands = 0)][0],
    dispose() {
      owner.setRoot(undefined);
      owner.dispose();
      flex.setChildren([]);
      for (const leaf of leaves) leaf.dispose();
      engine.close();
    },
  };
}
const snapshot = (leaf) => ({
  size: { width: leaf.size.width, height: leaf.size.height },
  offset: { x: leaf.layoutOffset.x, y: leaf.layoutOffset.y },
  alphabetic: leaf.paragraph.alphabeticBaseline,
  ideographic: leaf.paragraph.ideographicBaseline,
  longestLine: leaf.paragraph.longestLine,
  overflow: leaf.paragraph.overflow,
  lines: leaf.paragraph.lines,
});

test('paragraphs sized from shared width rows match paragraphs measured by callback', async (t) => {
  const ck = await CanvasKitInit();
  const resources = new ResourceRegistry();
  t.after(() => resources.dispose());
  const library = new WebSkiaLibrary(
    ck,
    () => {
      throw new Error('Unexpected drawing surface allocation');
    },
    { id: 'width-rows', generation: 1 },
  );
  library.bind(resources);
  const font = library.registerFont('Noto Sans KR', asset('NotoSansKR.ttf'));
  library.registerFont('Noto Sans Hebrew', asset('NotoSansHebrew.ttf'));
  const context = { resources, font, text: library, scale: 1 };
  const shared = column(context, true);
  const measured = column(context, false);
  t.after(() => (shared.dispose(), measured.dispose()));
  const names = Object.keys(paragraphs);
  const before = taffyTextLeafStats();
  const asked = [];
  for (const width of widths) {
    await shared.owner.flushLayout({ width, height: 4000 });
    await measured.owner.flushLayout({ width, height: 4000 });
    for (const [index, name] of names.entries())
      assert.deepEqual(
        snapshot(shared.leaves[index]),
        snapshot(measured.leaves[index]),
        `${name} at width ${width}`,
      );
    asked.push([shared.takeDemands(), measured.takeDemands()]);
  }
  const after = taffyTextLeafStats();
  assert.equal(after.mismatches, before.mismatches);
  assert.ok(after.answered > before.answered);
  // A width seen before needs no measurement request at all.
  for (const index of [2, 4, 6, 7]) assert.equal(asked[index][0], 0, `revisit ${widths[index]}`);
  // A new width asks only for the paragraphs whose lines may break differently there.
  for (const [index, [rows, callbacks]] of asked.entries())
    if (index) assert.ok(rows < callbacks, `width ${widths[index]}: ${rows} of ${callbacks}`);
});
