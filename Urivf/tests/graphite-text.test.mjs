// SPDX-License-Identifier: BSD-3-Clause
// SkParagraph in the Graphite module against SkParagraph in CanvasKit: the same text, styles and
// fonts give the same lines, boxes, positions and words, so a view keeps its layout when an app
// moves between the two profiles.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import CanvasKitInit from 'canvaskit-wasm';
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { ganeshBackend } from '../sdk/dist/backends/browser/ganesh/backend.js';
import { engines } from './engine-node-runtime.mjs';

const graphite = engines.find(({ engine }) => engine.name === 'Graphite');
const template = new URL('../sdk/tooling/cli/templates/urivf-app/assets/', import.meta.url);
const testbed = new URL('../../sample/urivf-testbed-app-3/assets/fonts/', import.meta.url);
const files = {
  Roboto: new URL('Roboto-regular.ttf', testbed),
  'Noto Sans KR': new URL('NotoSansKR.ttf', template),
  'Noto Sans Hebrew': new URL('NotoSansHebrew.ttf', template),
  'Noto Color Emoji': new URL('NotoColorEmoji.ttf', template),
};
const cases = {
  'Korean and English': [
    '한글과 English를 섞은 문단은 폭이 바뀌면 줄을 다시 나눈다. The same fonts draw it.',
    {},
  ],
  'soft hyphens': [
    'An extra\u00adordi\u00adnary inter\u00adnation\u00adali\u00adzation of words.',
    {},
  ],
  'right to left': [
    'שלום עולם, זהו טקסט ארוך בעברית שנועד לבדוק שבירת שורות.',
    { direction: 'rtl' },
  ],
  'both directions': ['abc שלום def 123', {}],
  emoji: ['a\u{1f44d}\u{1f3fd}e\u0301\u{1f468}\u200d\u{1f469}\u200d\u{1f467} go', {}],
  'an ellipsis': [
    'The quick brown fox jumps over the lazy dog, and then keeps running.',
    { maxLines: 2, ellipsis: '…' },
  ],
  styles: [
    'Small text then BIG words here and 한글 중간 크기 back.',
    {
      runs: [
        { start: 16, end: 31, style: { fontSize: 28, letterSpacing: 1.5 } },
        { start: 31, end: 48, style: { fontSize: 18, height: 1.8, wordSpacing: 3 } },
      ],
    },
  ],
  'a strut': [
    'one\ntwo\nthree',
    { strutStyle: { fontSize: 20, height: 2, forceStrutHeight: true } },
  ],
  'line heights': [
    'Line one here\nline two',
    {
      style: { height: 1.7 },
      textHeightBehavior: {
        applyHeightToFirstAscent: false,
        applyHeightToLastDescent: false,
        leadingDistribution: 'even',
      },
    },
  ],
  'centered text': ['centre me please now', { textAlign: 'center' }],
  'justified text': ['justify these words across the lines of it all', { textAlign: 'justify' }],
  'no text': ['', {}],
  'tabs and spaces': ['a\tb  c \n', {}],
  // Hangul beside letters, digits and marks, and the marks that part or join English letters.
  'words and marks': [
    "English를 한글3과 a한b 한_x 한'글 가\u2019나 다\u00b7라 마.바 a.b c:d can't 3.14",
    {},
  ],
  // Syllables, the same two as leading, vowel and trailing letters, and letters that stand alone.
  'Hangul letters': ['한글 \u1112\u1161\u11ab\u1100\u1173\u11af 조합 \u3131\u314f', {}],
  'a placeholder': [
    'ab\ufffccd',
    {
      placeholders: [
        {
          offset: 2,
          width: 30,
          height: 40,
          alignment: 'middle',
          baseline: 'ideographic',
          baselineOffset: 0,
        },
      ],
    },
  ],
  'placeholders on two lines': [
    'ab\ufffccd efgh ij\ufffckl mn',
    {
      placeholders: [
        {
          offset: 2,
          width: 24,
          height: 30,
          alignment: 'baseline',
          baseline: 'alphabetic',
          baselineOffset: 20,
        },
        {
          offset: 13,
          width: 40,
          height: 12,
          alignment: 'top',
          baseline: 'alphabetic',
          baselineOffset: 0,
        },
      ],
    },
  ],
};
/**
 * The two modules may differ in the last bits of a number. A box is compared by its four edges:
 * skia-wasm 0.3.0 keeps the rounding of SkParagraph that the SDK turns off in CanvasKit and has
 * no way to turn it off, so each edge of its boxes is a multiple of 0.01 and the difference of two
 * edges is not the rounded width of the box.
 */
const rounded = (value, edges = false) =>
  JSON.parse(
    JSON.stringify(value, (_, part) => {
      if (typeof part === 'number') return Math.round(part * 100) / 100;
      if (!edges || part === null || typeof part !== 'object' || !('x' in part && 'width' in part))
        return part;
      const { x, y, width, height, ...rest } = part;
      return { ...rest, left: x, top: y, right: x + width, bottom: y + height };
    }),
  );

/**
 * Everything the SDK asks a layout, at every offset and over a grid of points, and then the
 * boxes of the other height and width styles.
 */
function answers(service, font, content, width, options) {
  const paragraph = service.layout({
    text: content,
    width,
    font,
    fontSize: 16,
    locale: 'en',
    direction: 'ltr',
    scale: 1,
    ...options,
  });
  // Each service names its layouts and its fonts itself.
  const { resource, input, ...layout } = paragraph;
  assert.equal(input.text, content);
  assert.equal(typeof resource.id, 'string');
  const offsets = [0];
  for (const character of content) offsets.push(offsets.at(-1) + character.length);
  const spans = offsets.flatMap((start, index) =>
    [1, 3].map((count) => [start, offsets[Math.min(index + count, offsets.length - 1)]]),
  );
  const hits = [];
  // CanvasKit 0.42 gives the start of a placeholder after the first for a point on its far half
  // too. Skia m158 gives its end, as both do for the first; those points are asked of Graphite
  // alone, in the test after this one.
  const later = layout.placeholderBoxes.slice(1);
  const hit = (x, y) => {
    if (!later.some((box) => x > box.x + box.width / 2 - 0.5 && x < box.x + box.width))
      hits.push([x, y, service.hit(paragraph, x, y)]);
  };
  for (const y of [...layout.lines.map((line) => line.baseline - 2), -5, 999])
    // Skia moved the position beside an ellipsis between the two versions.
    for (let x = -5; x < (options.ellipsis ? 90 : width + 10); x += 7.3) hit(x, y);
  // Both sides of the two ends of each line. The edges of a line differ in their last digit
  // between the modules, so the points are set off whole numbers.
  if (!options.ellipsis)
    for (const line of layout.lines)
      for (const edge of [line.bounds.x, line.bounds.x + line.bounds.width])
        for (const x of [Math.round(edge) - 1.5, Math.round(edge) + 1.5]) hit(x, line.baseline - 2);
  const boxes = {};
  for (const [heightStyle, widthStyle] of [
    ['max', 'tight'],
    ['strut', 'tight'],
    ['tight', 'max'],
    ['max', 'max'],
    ['strut', 'max'],
  ])
    boxes[`${heightStyle} high, ${widthStyle} wide`] = [
      ...spans,
      [0, content.length],
      [Math.min(2, content.length), content.length],
    ].map(([start, end]) => [
      start,
      end,
      service.boxes(paragraph, start, end, { heightStyle, widthStyle }),
    ]);
  return {
    same: {
      ...rounded({
        layout,
        words: offsets.map((offset) => service.wordBoundary(paragraph, offset)),
        lines: offsets.map((offset) => service.lineNumberAt(paragraph, offset)),
      }),
      ...rounded(
        {
          ranges: spans.map(([start, end]) => [start, end, service.range(paragraph, start, end)]),
          hits,
          glyphs: offsets.map((offset) => service.glyphAt(paragraph, offset)),
        },
        true,
      ),
    },
    boxes: rounded(boxes, true),
  };
}

/**
 * The boxes of the other styles are the same boxes in the same order, with edges no more than
 * 0.01 apart. skia-wasm 0.3.0 gives the text's own boxes alone, so the module makes the others
 * of those and of the lines as SkParagraph does, and Skia rounds each edge to 0.01 there and not
 * in CanvasKit: an edge that is a half of that in one is rounded either way in the other.
 */
function assertBoxes(actual, expected, message) {
  const flat = (boxes) =>
    Object.entries(boxes).flatMap(([style, spans]) =>
      spans.flatMap(([start, end, found]) =>
        found.map(({ rect, direction }, index) => ({
          name: `${style}, ${start} to ${end}, box ${index}`,
          direction,
          edges: [rect.left, rect.top, rect.right, rect.bottom],
        })),
      ),
    );
  const mine = flat(actual),
    theirs = flat(expected);
  assert.deepEqual(
    mine.map(({ name, direction }) => [name, direction]),
    theirs.map(({ name, direction }) => [name, direction]),
    message,
  );
  mine.forEach(({ name, edges }, index) =>
    edges.forEach((edge, side) =>
      assert.ok(
        Math.abs(edge - theirs[index].edges[side]) < 0.0101,
        `${message}: ${name}: ${edges} is not ${theirs[index].edges}`,
      ),
    ),
  );
}

/** A view of each module with the fonts of the cases; the first is the font of its texts. */
async function views(t) {
  const ck = await CanvasKitInit();
  const runtime = await graphite.runtime();
  const open = (factory, id) => {
    const backend = factory({
      owner: { id, generation: 1 },
      createCanvas: () => assert.fail('no canvas is asked for'),
    });
    const resources = new ResourceRegistry();
    backend.bind(resources);
    t.after(async () => {
      resources.dispose();
      await backend.dispose();
    });
    const [font] = Object.entries(files).map(([family, file]) =>
      backend.fonts.registerFont(family, new Uint8Array(fs.readFileSync(file))),
    );
    return { text: backend.text, font };
  };
  return {
    ganesh: open(
      ganeshBackend(
        {
          manifest: { initialMemoryBytes: 0 },
          open: (request) => ({
            library: new WebSkiaLibrary(ck, request.createCanvas, request.owner, {}),
            options: {},
          }),
        },
        new URL('https://app.example/runtime/'),
      ),
      'graphite-text-ganesh-' + t.name.length,
    ),
    own: open(graphite.backend({ runtime }), 'graphite-text-' + t.name.length),
  };
}

test('Graphite lays text out as Ganesh does', { skip: graphite.skip }, async (t) => {
  const { ganesh, own } = await views(t);
  for (const [name, [content, options]] of Object.entries(cases))
    for (const width of [320, 120]) {
      const mine = answers(own.text, own.font, content, width, options),
        theirs = answers(ganesh.text, ganesh.font, content, width, options);
      assert.deepEqual(mine.same, theirs.same, `${name} at ${width}`);
      assertBoxes(mine.boxes, theirs.boxes, `${name} at ${width}`);
    }
});

const input = (font, text, width, options = {}) => ({
  text,
  width,
  font,
  fontSize: 16,
  locale: 'en',
  direction: 'ltr',
  scale: 1,
  ...options,
});

/** The lines of a layout: the text of each, and where it stands. */
const lineShapes = (layout) =>
  layout.lines.map(({ start, end, baseline, bounds }) => ({ start, end, baseline, bounds }));

/** Lines of the same text, no edge more than `slack` apart. */
function assertLines(mine, theirs, slack, message) {
  assert.deepEqual(
    mine.map(({ start, end }) => [start, end]),
    theirs.map(({ start, end }) => [start, end]),
    message,
  );
  mine.forEach((line, index) => {
    const other = theirs[index];
    for (const [name, a, b] of [
      ['left', line.bounds.x, other.bounds.x],
      ['right', line.bounds.x + line.bounds.width, other.bounds.x + other.bounds.width],
      ['baseline', line.baseline, other.baseline],
    ])
      assert.ok(Math.abs(a - b) <= slack, `${message}: line ${index} ${name} ${a} is not ${b}`);
  });
}

/**
 * skia-wasm 0.3.0 breaks lines at the whole number under the width it is given, and sets
 * centred text by that number. The SDK lays a text out again at its own width, which is
 * seldom whole: a label then lost its last word to a second line, or its last letter where it
 * has one line. The module gives Skia a whole width and moves the lines back.
 */
test(
  'Graphite lays text out at widths between whole numbers',
  { skip: graphite.skip },
  async (t) => {
    const { ganesh, own } = await views(t);
    // Skia rounds the widths it tells to 0.01, and the place of a line with them.
    const slack = 0.011;
    const labels = [
      'Icon',
      'Filled tonal',
      'Components',
      'Typography',
      '한글 English',
      'a b c d e',
    ];
    for (const content of labels)
      for (const textAlign of ['left', 'center', 'right'])
        for (const maxLines of [undefined, 1]) {
          const options = {
            textAlign,
            fontSize: 14,
            style: { letterSpacing: 0.1, fontWeight: 500 },
            ...(maxLines ? { maxLines, ellipsis: '…' } : {}),
          };
          const name = `${content}, ${textAlign}${maxLines ? ', one line' : ''}`;
          const at = (view, width, more = {}) =>
            view.text.layout(input(view.font, content, width, { ...options, ...more }));
          // With no width to align in, a line has no place unless it starts at the left.
          const free = at(own, Infinity, { textAlign: 'left' }),
            width = free.maxIntrinsicWidth;
          assert.ok(width % 1 > 0.02 && width % 1 < 0.98, `${name} is ${width} wide`);
          const tight = at(own, width);
          assert.equal(tight.lines.length, 1, `${name} keeps one line at its own width`);
          assert.equal(tight.overflow, false, `${name} is whole at its own width`);
          assert.deepEqual(
            [tight.lines[0].start, tight.lines[0].end],
            [free.lines[0].start, free.lines[0].end],
            name,
          );
          // A line that fills its width stays where its letter spacing starts it, half a space
          // in, and Skia moves a line with any room at all to where that room puts it. Each
          // module tells its own width to 0.01 or to all its digits, so each is asked at its own.
          const theirs = at(ganesh, at(ganesh, Infinity, { textAlign: 'left' }).maxIntrinsicWidth);
          assertLines(lineShapes(tight), lineShapes(theirs), 2 * slack, name);
          assert.ok(Math.abs(tight.longestLine - width) <= slack, `${name} is as wide`);
          // Every letter is where its box says: the point in each gives the letter.
          for (let offset = 0; offset < content.length; offset++) {
            const [box] = own.text.range(tight, offset, offset + 1);
            if (!box || !(box.width > 1)) continue;
            const found = own.text.hit(tight, box.x + box.width / 2, box.y + box.height / 2);
            assert.deepEqual(
              [found.start, found.end],
              [offset, offset + 1],
              `${name} at ${offset}`,
            );
          }
          // Half a unit wider, where the room goes to the left of a centred line.
          const wider = width + 0.5;
          assertLines(
            lineShapes(at(own, wider)),
            lineShapes(at(ganesh, wider)),
            // The two modules measure the same letters to within the rounding of each.
            2 * slack,
            `${name} at ${wider}`,
          );
        }
    for (const [name, [content, options]] of Object.entries(cases)) {
      if (options.textAlign === 'justify') {
        // Skia stretches a justified line to the width it is given, which is whole: the one
        // above would pass the width asked for, so the lines end at the one under it.
        for (const width of [120.62, 99.5]) {
          const { lines } = own.text.layout(input(own.font, content, width, options));
          assert.ok(lines.length > 1, `${name} has lines to justify at ${width}`);
          const ends = lines.map(({ bounds }) => bounds.x + bounds.width);
          assert.ok(
            ends.every((end) => end <= Math.floor(width) + slack),
            `${name} stays within ${Math.floor(width)}: ${ends}`,
          );
          assert.ok(
            ends.some((end) => Math.abs(end - Math.floor(width)) <= slack),
            `${name} has a line stretched to ${Math.floor(width)}: ${ends}`,
          );
        }
        continue;
      }
      for (const width of [319.37, 120.62])
        for (const textAlign of [options.textAlign ?? 'left', 'right', 'center']) {
          const aligned = { ...options, textAlign };
          assertLines(
            lineShapes(own.text.layout(input(own.font, content, width, aligned))),
            lineShapes(ganesh.text.layout(input(ganesh.font, content, width, aligned))),
            2 * slack,
            `${name}, ${textAlign}, at ${width}`,
          );
        }
    }
  },
);

/** A point in a box gives the nearer end of its text, and that text is the box's. */
function assertHalves(text, layout, start, end, box, message) {
  const y = box.y + box.height / 2;
  for (const part of [0.04, 0.25, 0.46, 0.54, 0.75, 0.96]) {
    const found = text.hit(layout, box.x + box.width * part, y),
      first = part < 0.5;
    assert.deepEqual(
      [found.position, found.affinity, found.start, found.end],
      [first ? start : end, first ? 'downstream' : 'upstream', start, end],
      `${message}, ${part} of the way across`,
    );
  }
}

test(
  'Graphite puts a point at the nearer end of an inline widget and of a letter in a ligature',
  { skip: graphite.skip },
  async (t) => {
    const {
      ganesh,
      own: { text, font },
    } = await views(t);
    const near = (a, b) => Math.abs(a - b) < 0.011;

    const [content, options] = cases['placeholders on two lines'];
    for (const width of [320, 120]) {
      const layout = text.layout(input(font, content, width, options));
      assert.equal(layout.placeholderBoxes.length, 2);
      options.placeholders.forEach(({ offset }, index) => {
        const box = layout.placeholderBoxes[index],
          [selected] = text.range(layout, offset, offset + 1);
        for (const side of ['x', 'y', 'width', 'height'])
          assert.ok(near(selected[side], box[side]), `widget ${index} at ${width}: ${side}`);
        assertHalves(text, layout, offset, offset + 1, box, `widget ${index} at ${width}`);
      });
    }

    // Roboto draws "fi", "ffi" and "ffl" as one glyph each.
    const words = 'office fifi affluent final';
    const layout = text.layout(input(font, words, 400)),
      theirs = ganesh.text.layout(input(ganesh.font, words, 400));
    assert.equal(layout.lines.length, 1);
    assert.ok(near(layout.lines[0].bounds.width, theirs.lines[0].bounds.width));
    const boxes = [...words].map((_, at) => text.range(layout, at, at + 1)[0]),
      even = [...words].map((_, at) => ganesh.text.range(theirs, at, at + 1)[0]);
    // The letters stand side by side, and a point in each gives its nearer end.
    boxes.forEach((box, at) => {
      if (at) assert.ok(near(box.x, boxes[at - 1].x + boxes[at - 1].width), `letter ${at}`);
      assertHalves(text, layout, at, at + 1, box, `letter ${at} of ${words}`);
    });
    // The letters of one glyph: where the two modules part a width that both give the whole.
    const ligatures = [];
    for (let at = 0; at < words.length; at++) {
      if (near(boxes[at].width, even[at].width)) continue;
      let end = at + 1;
      while (!near(boxes[end - 1].x + boxes[end - 1].width, even[end - 1].x + even[end - 1].width))
        end++;
      ligatures.push([at, end]);
      at = end - 1;
    }
    assert.deepEqual(
      ligatures.map(([start, end]) => words.slice(start, end)),
      ['ffi', 'fi', 'fi', 'ffl', 'fi'],
    );
    const advance = (letter) => text.layout(input(font, letter, 400)).lines[0].bounds.width;
    for (const [start, end] of ligatures) {
      const letters = [...words.slice(start, end)],
        whole = boxes[end - 1].x + boxes[end - 1].width - boxes[start].x,
        alone = letters.map(advance),
        sum = alone.reduce((a, b) => a + b);
      letters.forEach((letter, index) => {
        // CanvasKit 0.42 gives each letter the same share of the glyph, Skia m158 a share by
        // the width of the letter drawn alone (`Cluster::sizeToChar`).
        assert.ok(near(even[start + index].width, whole / letters.length));
        assert.ok(
          Math.abs(boxes[start + index].width - (whole * alone[index]) / sum) < 0.02,
          `${letter} of ${letters.join('')} at ${start}`,
        );
      });
      // A selection that ends inside the glyph ends at the edge between its letters.
      const [part] = text.range(layout, start, start + 1),
        [rest] = text.range(layout, start + 1, end);
      assert.ok(near(part.x + part.width, rest.x));
      assert.ok(near(rest.x + rest.width, boxes[start].x + whole));
    }
  },
);
