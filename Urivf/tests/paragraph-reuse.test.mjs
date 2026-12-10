// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import CanvasKitInit from 'canvaskit-wasm';
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import { ResourceRegistry } from '@urivf/core/hosting/resources';

const asset = (name) =>
  fs.readFileSync(
    new URL('../sdk/tooling/cli/templates/urivf-app/assets/' + name, import.meta.url),
  );

function open(ck, id) {
  const resources = new ResourceRegistry();
  const library = new WebSkiaLibrary(
    ck,
    () => {
      throw new Error('Unexpected drawing surface allocation');
    },
    { id, generation: 1 },
  );
  library.bind(resources);
  const font = library.registerFont('Noto Sans KR', asset('NotoSansKR.ttf'));
  library.registerFont('Noto Sans Hebrew', asset('NotoSansHebrew.ttf'));
  return { library, resources, font };
}
const geometry = (layout) => ({
  width: layout.width,
  height: layout.height,
  alphabeticBaseline: layout.alphabeticBaseline,
  ideographicBaseline: layout.ideographicBaseline,
  minIntrinsicWidth: layout.minIntrinsicWidth,
  maxIntrinsicWidth: layout.maxIntrinsicWidth,
  longestLine: layout.longestLine,
  overflow: layout.overflow,
  unresolvedGlyphs: layout.unresolvedGlyphs,
  lines: layout.lines,
});

const paragraphs = {
  korean: {
    text: '다람쥐 헌 쳇바퀴에 타고파. 폭 변경 한 번에 필요한 왕복을 줄이고 측정 대상을 옮긴다.',
  },
  softHyphen: {
    text: 'An extra­ordi­nary inter­nation­ali­zation of charac­ter­istic words.',
  },
  rtl: {
    text: 'שלום עולם, זהו טקסט ארוך בעברית שנועד לבדוק שבירת שורות מימין לשמאל.',
    direction: 'rtl',
  },
  ellipsis: {
    text: 'The quick brown fox jumps over the lazy dog, and then keeps running until nightfall.',
    maxLines: 2,
    ellipsis: '…',
  },
  mixedStyles: {
    text: 'Small text then BIG words here and 한글 중간 크기 back to small again.',
    runs: [
      { start: 16, end: 31, style: { fontSize: 28 } },
      { start: 31, end: 48, style: { fontSize: 18 } },
    ],
  },
};
const widths = [320, 180, 320, 96, 180, 250, 96, 320];

test('a width change repeats line breaking on the shaped paragraph and matches a fresh layout', async (t) => {
  const ck = await CanvasKitInit();
  for (const [name, options] of Object.entries(paragraphs)) {
    const reused = open(ck, 'reuse-' + name);
    t.after(() => reused.resources.dispose());
    const input = (session, width) => ({
      width,
      font: session.font,
      fontSize: 14,
      locale: 'ko',
      direction: 'ltr',
      scale: 1,
      ...options,
    });
    const held = [];
    for (const [index, width] of widths.entries()) {
      const fresh = open(ck, 'fresh-' + name + '-' + index);
      const expected = fresh.library.layout(input(fresh, width));
      const actual = reused.library.layout(input(reused, width));
      held.push(actual);
      assert.deepEqual(geometry(actual), geometry(expected), name + ' at ' + width);
      // Queries on an earlier width use that width again.
      const first = held[0];
      assert.deepEqual(
        reused.library.range(first, 0, 4),
        fresh.library.range(fresh.library.layout(input(fresh, widths[0])), 0, 4),
        name + ' range at the first width after ' + width,
      );
      fresh.resources.dispose();
    }
    const stats = reused.library.debugTextStats;
    assert.equal(stats.shaping.builds, 1, name + ' shaping count');
    assert.equal(stats.shaped, 1, name + ' shared paragraphs');
  }
});

test('the shaped paragraph is retired with its last layout and after a font catalog change', async () => {
  const ck = await CanvasKitInit();
  const session = open(ck, 'retire');
  const input = (width) => ({
    text: '폭이 달라져도 같은 문단',
    width,
    font: session.font,
    fontSize: 14,
    locale: 'ko',
    direction: 'ltr',
    scale: 1,
  });
  const a = session.library.layout(input(200));
  const b = session.library.layout(input(60));
  assert.equal(session.library.debugTextStats.shaping.builds, 1);
  session.library.registerFont('Another', asset('NotoSansHebrew.ttf'));
  const c = session.library.layout(input(60));
  assert.notDeepEqual(c.resource, b.resource);
  assert.equal(session.library.debugTextStats.shaping.builds, 2);
  assert.ok(a.lines.length < b.lines.length);
  session.resources.dispose();
  assert.equal(session.library.debugTextStats.shaped, 0);
});
