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
};
/** The two modules may differ in the last bits of a number. */
const rounded = (value) =>
  JSON.parse(
    JSON.stringify(value, (_, part) =>
      typeof part === 'number' ? Math.round(part * 100) / 100 : part,
    ),
  );

/** Everything the SDK asks a layout, at every offset and over a grid of points. */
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
  const ranges = offsets.flatMap((start, index) =>
    [1, 3].map((count) => {
      const end = offsets[Math.min(index + count, offsets.length - 1)];
      return [start, end, service.range(paragraph, start, end)];
    }),
  );
  const hits = [];
  for (const y of [...layout.lines.map((line) => line.baseline - 2), -5, 999])
    // Skia moved the position beside an ellipsis between the two versions.
    for (let x = -5; x < (options.ellipsis ? 90 : width + 10); x += 7.3)
      hits.push([x, y, service.hit(paragraph, x, y)]);
  return rounded({
    layout,
    ranges,
    hits,
    glyphs: offsets.map((offset) => service.glyphAt(paragraph, offset)),
    words: offsets.map((offset) => service.wordBoundary(paragraph, offset)),
    lines: offsets.map((offset) => service.lineNumberAt(paragraph, offset)),
  });
}

test('Graphite lays text out as Ganesh does', { skip: graphite.skip }, async (t) => {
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
    return (...input) => answers(backend.text, font, ...input);
  };
  const ganesh = open(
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
    'graphite-text-ganesh',
  );
  const own = open(graphite.backend({ runtime }), 'graphite-text');
  for (const [name, [content, options]] of Object.entries(cases))
    for (const width of [320, 120])
      assert.deepEqual(
        own(content, width, options),
        ganesh(content, width, options),
        `${name} at ${width}`,
      );
});
