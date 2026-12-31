// SPDX-License-Identifier: BSD-3-Clause
// Text of a view whose renderer is a Wasm module: Parley lays paragraphs out for palettev and
// SkParagraph for Graphite, with fixed fonts, and the backend answers the SDK's text queries from
// that layout. No GPU and no CanvasKit is here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { Paint } from '@urivf/core/ui/paint';
import { palettevTextInks } from '../sdk/dist/backends/browser/palettev/text-inks.js';
import { textSpec } from '../sdk/dist/backends/browser/engine/text-spec.js';
import { engineTest } from './engine-node-runtime.mjs';

const template = new URL('../sdk/tooling/cli/templates/urivf-app/assets/', import.meta.url);
const testbed = new URL('../../sample/urivf-testbed-app-3/assets/fonts/', import.meta.url);
const files = {
  Roboto: new URL('Roboto-regular.ttf', testbed),
  'Roboto Bold': new URL('Roboto-bold.ttf', testbed),
  'Noto Sans KR': new URL('NotoSansKR.ttf', template),
  'Noto Sans Hebrew': new URL('NotoSansHebrew.ttf', template),
  'Noto Color Emoji': new URL('NotoColorEmoji.ttf', template),
  // Roboto with the glyphs of "Urivf abc" alone, packed as web fonts are served.
  'Packed WOFF2': new URL('fonts/Roboto-subset.woff2', import.meta.url),
  'Packed WOFF': new URL('fonts/Roboto-subset.woff', import.meta.url),
};
const bytes = (family) => new Uint8Array(fs.readFileSync(files[family]));

let views = 0;
/** A backend of `renderer` with `families` registered in turn; the first is the primary font. */
async function open(t, renderer, families = ['Roboto', 'Noto Sans KR']) {
  const owner = { id: 'engine-text-' + ++views, generation: 1 };
  const backend = renderer.backend({ runtime: await renderer.runtime() })({
    owner,
    createCanvas: () => assert.fail('no canvas is asked for'),
  });
  const resources = new ResourceRegistry();
  backend.bind(resources);
  t.after(async () => {
    resources.dispose();
    await backend.dispose();
  });
  const fonts = families.map((family) => backend.fonts.registerFont(family, bytes(family)));
  const input = (text, width, options = {}) => ({
    text,
    width,
    font: fonts[0],
    fontSize: 16,
    locale: 'en',
    direction: 'ltr',
    scale: 1,
    ...options,
  });
  return { backend, text: backend.text, resources, fonts, input };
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
const ranges = (layout) => layout.lines.map((line) => [line.start, line.end]);
const mixed = '한글과 English를 섞은 문단은 폭이 바뀌면 줄을 다시 나눈다. The same fonts draw it.';

engineTest('a text without a limit on its width stays on one line', async (t, renderer) => {
  const { text, input } = await open(t, renderer);
  const free = text.layout(input(mixed, Infinity));
  const wide = text.layout(input(mixed, 5000));
  assert.equal(free.lines.length, 1);
  assert.deepEqual(ranges(free), ranges(wide));
  assert.equal(free.longestLine, wide.longestLine);
  assert.equal(free.height, wide.height);
});

engineTest(
  'font assets an app resolves before its view binds a registry lay its text out',
  async (t, renderer) => {
    const backend = renderer.backend({ runtime: await renderer.runtime() })({
      owner: { id: 'engine-text-assets', generation: 1 },
      createCanvas: () => assert.fail('no canvas is asked for'),
    });
    const resources = new ResourceRegistry();
    t.after(async () => {
      resources.dispose();
      await backend.dispose();
    });
    // The order of an app start: assets are decoded, then the renderer binds the registry and
    // the session registers what was decoded.
    const assets = [
      ['roboto', 'Roboto'],
      ['korean', 'Noto Sans KR'],
    ].map(([id, fontFamily]) =>
      backend.images.decode({ id, kind: 'font', sha256: '', fontFamily }, bytes(fontFamily)),
    );
    backend.bind(resources);
    for (const { descriptor, retire } of assets) resources.register(descriptor, retire);
    const layout = backend.text.layout({
      text: '한글 text',
      width: 200,
      font: assets[0].descriptor,
      fontSize: 16,
      locale: 'ko',
      direction: 'ltr',
      scale: 1,
    });
    assert.equal(layout.unresolvedGlyphs, 0);
    assert.equal(layout.lines.length, 1);
    assert.equal(backend.text.fontFamily(assets[1].descriptor), 'Noto Sans KR');
  },
);

engineTest(
  'Korean and English lay out with the fonts that hold them, at every width',
  async (t, renderer) => {
    const { backend, text, input } = await open(t, renderer);
    const wide = text.layout(input(mixed, 600));
    const narrow = text.layout(input(mixed, 160));
    assert.equal(wide.unresolvedGlyphs, 0);
    assert.equal(wide.indexUnit, 'utf16');
    assert.ok(narrow.lines.length > wide.lines.length, 'a narrower paragraph has more lines');
    assert.ok(narrow.height > wide.height);
    // Lines cover the text in order, and none is wider than the paragraph.
    for (const layout of [wide, narrow]) {
      let cursor = 0;
      for (const line of layout.lines) {
        assert.ok(line.start >= cursor && line.end >= line.start);
        assert.ok(line.bounds.width <= layout.width + 0.01);
        assert.ok(line.baseline > line.bounds.y && line.height > 0);
        cursor = line.end;
      }
      assert.equal(cursor, mixed.length);
      assert.ok(layout.longestLine <= layout.maxIntrinsicWidth + 0.01);
      assert.ok(layout.minIntrinsicWidth <= layout.maxIntrinsicWidth);
    }
    // A line is a whole number of units high, as SkParagraph makes it, and its baseline moves
    // by what the rounding adds; the paragraph's baseline is the first line's before the move.
    for (const line of narrow.lines) assert.equal(line.height, Math.round(line.height));
    assert.equal(
      narrow.height,
      narrow.lines.reduce((sum, line) => sum + line.height, 0),
    );
    assert.ok(Math.abs(wide.alphabeticBaseline - wide.lines[0].baseline) < 0.5);

    // The text was shaped once; the second width only broke its lines again.
    const stats = backend.diagnostics.text;
    assert.deepEqual(stats.shaping, { builds: 1, reuses: 1, relayouts: 1 });
    assert.equal(stats.shaped, 1);
    assert.equal(stats.paragraphs, 2);
    assert.equal(stats.fontProviders, 1);

    // The same text, styles, fonts and width is the same layout: nothing is laid out again.
    assert.equal(text.layout(input(mixed, 160)), narrow);
    assert.deepEqual(backend.diagnostics.text.shaping, stats.shaping);
  },
);

engineTest('a width change gives what a fresh layout at that width gives', async (t, renderer) => {
  const cases = {
    korean: [mixed, {}],
    softHyphen: [
      'An extra\u00adordi\u00adnary inter\u00adnation\u00adali\u00adzation of words.',
      {},
    ],
    rtl: ['שלום עולם, זהו טקסט ארוך בעברית שנועד לבדוק שבירת שורות.', { direction: 'rtl' }],
    ellipsis: [
      'The quick brown fox jumps over the lazy dog, and then keeps running until nightfall.',
      { maxLines: 2, ellipsis: '…' },
    ],
    styles: [
      'Small text then BIG words here and 한글 중간 크기 back to small again.',
      {
        runs: [
          { start: 16, end: 31, style: { fontSize: 28 } },
          { start: 31, end: 48, style: { fontSize: 18 } },
        ],
      },
    ],
  };
  const families = ['Roboto', 'Noto Sans KR', 'Noto Sans Hebrew'];
  for (const [name, [content, options]] of Object.entries(cases)) {
    const reused = await open(t, renderer, families);
    const held = [];
    for (const width of [320, 180, 320, 96, 250, 96]) {
      const fresh = await open(t, renderer, families);
      const expected = fresh.text.layout(fresh.input(content, width, options));
      const actual = reused.text.layout(reused.input(content, width, options));
      held.push(actual);
      assert.deepEqual(geometry(actual), geometry(expected), `${name} at ${width}`);
      // Queries on an earlier width still read the layout of that width.
      assert.deepEqual(
        reused.text.range(held[0], 0, 4),
        fresh.text.range(fresh.text.layout(fresh.input(content, 320, options)), 0, 4),
        `${name} range at the first width after ${width}`,
      );
    }
    assert.equal(reused.backend.diagnostics.text.shaping.builds, 1, name + ' is shaped once');
  }
});

engineTest('a cursor goes from an offset to a point and back, by grapheme', async (t, renderer) => {
  const { text, input } = await open(t, renderer);
  const content = '한글 조합과 English text';
  const layout = text.layout(input(content, 400));
  assert.equal(layout.lines.length, 1);
  let right = 0;
  for (let offset = 0; offset < content.length; offset++) {
    const glyph = text.glyphAt(layout, offset);
    assert.deepEqual([glyph.start, glyph.end], [offset, offset + 1], 'offset ' + offset);
    assert.equal(glyph.direction, 'ltr');
    assert.equal(glyph.isEllipsis, false);
    assert.ok(glyph.bounds.x >= right - 0.01, 'graphemes go left to right');
    right = glyph.bounds.x + glyph.bounds.width;
    const y = glyph.bounds.y + glyph.bounds.height / 2;
    // The left part of a grapheme is the position before it and the right part the one after.
    const before = text.hit(layout, glyph.bounds.x + glyph.bounds.width * 0.25, y);
    const after = text.hit(layout, glyph.bounds.x + glyph.bounds.width * 0.75, y);
    assert.deepEqual([before.position, before.affinity], [offset, 'downstream']);
    assert.deepEqual([after.position, after.affinity], [offset + 1, 'upstream']);
    assert.deepEqual([before.start, before.end], [offset, offset + 1]);
    // The selection box of the grapheme is the box the cursor walked.
    const [box] = text.range(layout, offset, offset + 1);
    assert.ok(
      Math.abs(box.x - glyph.bounds.x) < 0.01 && Math.abs(box.width - glyph.bounds.width) < 0.01,
    );
    assert.deepEqual(text.closestGlyph(layout, glyph.bounds.x + 0.1, y).start, offset);
  }
  // A range over the line is one box for each run of a font, side by side across the line.
  const boxes = text.range(layout, 0, content.length);
  assert.equal(boxes.length, 4, 'Korean, a space, Korean, then the English');
  let edge = 0;
  for (const box of boxes) {
    assert.ok(Math.abs(box.x - edge) < 0.01);
    edge = box.x + box.width;
  }
  assert.ok(Math.abs(edge - layout.lines[0].bounds.width) < 0.01);
  assert.deepEqual(text.wordBoundary(layout, 8), { start: 7, end: 14 });
  assert.equal(text.lineNumberAt(layout, 3), 0);
  assert.equal(text.lineNumberAt(layout, content.length), null);
  assert.equal(text.glyphAt(layout, content.length), null);
  assert.throws(() => text.glyphAt(layout, content.length + 1), /outside UTF16 body/);
  assert.throws(() => text.hit(layout, NaN, 0), /Nonfinite/);
});

engineTest(
  'emoji, combining marks and ligatures keep UTF-16 offsets, never glyph numbers',
  async (t, renderer) => {
    const { text, input } = await open(t, renderer, ['Roboto', 'Noto Color Emoji']);
    // a, thumbs up with a skin tone (4 units), e with a combining acute (2 units), a family
    // joined by zero-width joiners (8 units), then "fi", which Roboto may draw as one glyph.
    const content = 'a\u{1f44d}\u{1f3fd}e\u0301\u{1f468}\u200d\u{1f469}\u200d\u{1f467}fi';
    const layout = text.layout(input(content, 400));
    assert.equal(layout.unresolvedGlyphs, 0);
    const expected = [
      [0, 1],
      [1, 5],
      [5, 7],
      [7, 15],
      [15, 16],
      [16, 17],
    ];
    for (const [start, end] of expected)
      for (let offset = start; offset < end; offset++) {
        const glyph = text.glyphAt(layout, offset);
        assert.deepEqual([glyph.start, glyph.end], [start, end], 'offset ' + offset);
      }
    // A hit never lands inside a surrogate pair, a combined mark or a joined emoji.
    const edges = new Set(expected.flat());
    const line = layout.lines[0];
    for (let x = -4; x < line.bounds.width + 8; x += 1.5) {
      const hit = text.hit(layout, x, line.baseline - 2);
      assert.ok(edges.has(hit.position), `x ${x} gives offset ${hit.position}`);
    }
    // Both halves of a ligature can be selected, each with a box of its own.
    const [f] = text.range(layout, 15, 16);
    const [i] = text.range(layout, 16, 17);
    assert.ok(f.width > 0 && i.width > 0 && i.x >= f.x + f.width - 0.01);
    // A range cut inside a grapheme covers the whole grapheme, or nothing where SkParagraph
    // answers, as in a Ganesh view. The SDK refuses one cut inside a surrogate pair before it
    // reaches the layout.
    const skia = renderer.engine.name === 'Graphite';
    assert.deepEqual(text.range(layout, 5, 6), skia ? [] : text.range(layout, 5, 7));
    assert.deepEqual(text.range(layout, 7, 9), skia ? [] : text.range(layout, 7, 15));
    assert.throws(() => text.range(layout, 2, 3), /splits surrogate pair/);
  },
);

engineTest(
  'right-to-left text keeps logical offsets and says its direction',
  async (t, renderer) => {
    const { text, input } = await open(t, renderer, ['Roboto', 'Noto Sans Hebrew']);
    const content = 'abc שלום def';
    const layout = text.layout(input(content, 400));
    assert.equal(layout.unresolvedGlyphs, 0);
    const boxes = text.boxes(layout, 0, content.length);
    assert.deepEqual(
      boxes.map((box) => box.direction),
      ['ltr', 'rtl', 'ltr'],
    );
    // Within the Hebrew word the first letter is the rightmost.
    const first = text.glyphAt(layout, 4),
      last = text.glyphAt(layout, 7);
    assert.equal(first.direction, 'rtl');
    assert.ok(first.bounds.x > last.bounds.x);
    // The right half of a right-to-left grapheme is the position before it.
    const y = first.bounds.y + first.bounds.height / 2;
    assert.equal(text.hit(layout, first.bounds.x + first.bounds.width * 0.75, y).position, 4);
    assert.equal(text.hit(layout, first.bounds.x + first.bounds.width * 0.25, y).position, 5);

    // A right-to-left paragraph starts at the right edge.
    const hebrew = 'שלום עולם';
    const rtl = text.layout(input(hebrew, 300, { direction: 'rtl' }));
    const line = rtl.lines[0];
    assert.ok(Math.abs(line.bounds.x + line.bounds.width - 300) < 0.01);
    assert.equal(text.hit(rtl, 299, line.baseline - 2).position, 0);
    assert.equal(text.hit(rtl, line.bounds.x + 0.5, line.baseline - 2).position, hebrew.length);
  },
);

engineTest(
  'a font registered later lays the paragraph out again with its glyphs',
  async (t, renderer) => {
    const { backend, text, input } = await open(t, renderer, ['Roboto']);
    const missing = [];
    backend.fonts.onMissingGlyphs = (codePoints) => missing.push(...codePoints);
    const before = text.layout(input('한글 Abc', 300));
    assert.equal(before.unresolvedGlyphs, 2);
    assert.deepEqual(missing, [0xae00, 0xd55c]);
    // Queries of the layout already made go on answering.
    assert.equal(text.glyphAt(before, 3).start, 3);

    assert.equal(backend.fonts.registerFallbackFont('Noto Sans KR', bytes('Noto Sans KR')), true);
    const after = text.layout(input('한글 Abc', 300));
    assert.notEqual(after, before);
    assert.notDeepEqual(after.resource, before.resource);
    assert.equal(after.unresolvedGlyphs, 0);
    assert.equal(missing.length, 2, 'nothing is missing now');
    assert.ok(after.longestLine > 0 && after.longestLine !== before.longestLine);
    // The earlier layout is still its own resource, with the fonts it was laid out with.
    assert.equal(before.unresolvedGlyphs, 2);
    assert.equal(backend.diagnostics.text.fontProviders, 2);
  },
);

engineTest(
  'a web font packed as WOFF or WOFF2 lays text out as its TrueType file does',
  async (t, renderer) => {
    const plain = await open(t, renderer, ['Roboto']);
    const wanted = plain.text.layout(plain.input('Urivf abc', 300));
    for (const family of ['Packed WOFF2', 'Packed WOFF']) {
      const { backend, text, input } = await open(t, renderer, [family]);
      const layout = text.layout(input('Urivf abc', 300));
      assert.equal(layout.unresolvedGlyphs, 0, family);
      assert.equal(layout.longestLine, wanted.longestLine, family);
      assert.deepEqual(geometry(layout), geometry(wanted), family);
      // The packed file holds nine glyphs: these three come from no other font.
      assert.equal(text.layout(input('xyz', 300)).unresolvedGlyphs, 3, family);
      // Half a file is no font, and the view goes on with the fonts it has.
      const whole = bytes(family);
      assert.throws(
        () => backend.fonts.registerFont('Damaged', whole.slice(0, whole.length >> 1)),
        /the packed font file is damaged|the bytes are not a font/,
      );
      assert.equal(text.layout(input('Urivf', 300)).unresolvedGlyphs, 0, family);
    }
  },
);

engineTest(
  'line limits, ellipses, placeholders and struts follow the SDK contract',
  async (t, renderer) => {
    const { text, input } = await open(t, renderer);
    const long =
      'The quick brown fox jumps over the lazy dog, and then keeps running until nightfall.';
    const free = text.layout(input(long, 120));
    const cut = text.layout(input(long, 120, { maxLines: 2, ellipsis: '…' }));
    assert.ok(free.lines.length > 2 && !free.overflow);
    assert.equal(cut.lines.length, 2);
    assert.equal(cut.overflow, true);
    assert.ok(cut.lines[1].bounds.width <= 120.01);
    // Text the ellipsis hides is on no line.
    assert.equal(text.lineNumberAt(cut, long.length - 1), null);
    assert.equal(text.glyphAt(cut, long.length - 1), null);

    // A placeholder takes its own box on the line and one UTF-16 unit of the text.
    const placed = text.layout(
      input('ab\ufffccd', 300, {
        placeholders: [
          {
            offset: 2,
            width: 30,
            height: 40,
            alignment: 'bottom',
            baseline: 'alphabetic',
            baselineOffset: 0,
          },
        ],
      }),
    );
    assert.equal(placed.placeholderBoxes.length, 1);
    const [box] = placed.placeholderBoxes;
    assert.deepEqual([box.width, box.height], [30, 40]);
    assert.deepEqual(placed.placeholderDirections, ['ltr']);
    assert.ok(placed.height >= 40);
    assert.ok(
      Math.abs(box.x - text.glyphAt(placed, 1).bounds.x - text.glyphAt(placed, 1).bounds.width) <
        0.01,
    );

    // A forced strut gives every line its height, whatever the runs hold.
    const strut = text.layout(
      input('one\ntwo\nthree', 300, {
        strutStyle: { fontSize: 20, height: 2, forceStrutHeight: true },
      }),
    );
    assert.deepEqual(
      strut.lines.map((line) => line.height),
      [40, 40, 40],
    );
    assert.deepEqual(ranges(strut), [
      [0, 3],
      [4, 7],
      [8, 13],
    ]);
    assert.ok(strut.lines.every((line) => line.metrics.hardBreak));

    // The text scale multiplies font sizes, and with them the lines.
    const scaled = text.layout(input('scale', 300, { textScale: 2 }));
    const plain = text.layout(input('scale', 300));
    assert.ok(Math.abs(scaled.longestLine - plain.longestLine * 2) < 0.01);
    assert.ok(Math.abs(scaled.height - plain.height * 2) < 0.01);

    // An empty text has no line and the height of its style.
    const empty = text.layout(input('', 300));
    assert.equal(empty.lines.length, 0);
    assert.ok(empty.height > 0);
    assert.equal(empty.longestLine, 0);
  },
);

engineTest(
  'a paragraph leaves the store with its layout, and the shaped text with the last width',
  async (t, renderer) => {
    const { backend, text, resources, input } = await open(t, renderer);
    const a = text.layout(input(mixed, 300));
    const b = text.layout(input(mixed, 120));
    assert.equal(backend.diagnostics.text.paragraphs, 2);
    assert.equal(backend.diagnostics.text.shaped, 1);
    resources.releaseProducer(a.resource);
    assert.throws(() => text.range(a, 0, 1), /Stale\/foreign web paragraph/);
    assert.ok(text.range(b, 0, 1).length > 0, 'the other width keeps the shaped text');
    resources.dispose();
    const stats = backend.diagnostics.text;
    assert.deepEqual([stats.paragraphs, stats.shaped, stats.fontProviders], [0, 0, 0]);
    assert.equal(stats.failed, false);
  },
);

test('a text names every style once, and a paint glyphs cannot take by its refusal', () => {
  const style = { fontSize: 20, color: 0xff112233 };
  const spec = textSpec(
    {
      text: 'abcdefgh',
      width: 100,
      fontSize: 10,
      textScale: 1.5,
      direction: 'rtl',
      textAlign: 'center',
      maxLines: 3,
      ellipsis: '…',
      style: { fontFamilies: ['Brand'] },
      runs: [
        { start: 1, end: 3, style },
        { start: 3, end: 4, style: { foreground: { ...new Paint().snapshot(), shader: {} } } },
        { start: 6, end: 8, style },
      ],
    },
    'Primary',
    ['Primary', 'Fallback'],
    palettevTextInks,
  );
  const header = Array.from(spec.numbers.subarray(0, 12));
  // Right to left, centered, three lines, the ellipsis, then three styles and five runs.
  assert.deepEqual(header.slice(0, 3), [1, 2, 3]);
  assert.equal(spec.strings[header[3]], '…');
  assert.deepEqual(header.slice(9, 12), [3, 5, 0]);
  const styles = [0, 1, 2].map((index) =>
    Array.from(spec.numbers.subarray(16 + index * 24, 40 + index * 24)),
  );
  assert.deepEqual([styles[0][2], styles[1][2]], [15, 30], 'sizes carry the text scale');
  assert.equal(styles[1][0], 0xff112233);
  assert.deepEqual([styles[0][23], styles[1][23], styles[2][23]], [0, 0, 1], 'a shader is refused');
  // A blend mode goes to the module by its index, after the codes of the refusals.
  const blended = (blendMode, more) =>
    palettevTextInks.add({ foreground: new Paint({ blendMode }).snapshot(), ...more }, 0).last[1];
  assert.deepEqual(
    ['srcOver', 'plus', 'hardLight'].map((mode) => blended(mode)),
    [0, 20, 28],
  );
  const stroked = new Paint({ style: 'stroke' }).snapshot();
  assert.equal(blended('hardLight', { background: stroked }), 4, 'a refusal comes first');
  const runs = Array.from(spec.numbers.subarray(16 + 72, 16 + 72 + 10));
  assert.deepEqual(runs, [0, 1, 1, 3, 2, 4, 0, 6, 1, 8]);
  // Every style lists its own families, the primary font, then the catalog.
  const extras = spec.numbers.subarray(16 + 72 + 10);
  const families = Array.from(extras.subarray(styles[0][14], styles[0][14] + styles[0][15]));
  assert.deepEqual(
    families.map((index) => spec.strings[index]),
    ['Brand', 'Primary', 'Fallback'],
  );
});
