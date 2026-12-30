// SPDX-License-Identifier: BSD-3-Clause
// Page half of graphite-text.browser.mjs. Publishes its findings on `window.textResults`.
//
// Each text is drawn in black with one grapheme in red, through the SDK's text service and a
// Graphite surface. What changes between the two frames is where Skia drew that grapheme, so its
// place is compared with the box the service selects for the grapheme's UTF-16 range, and a point
// on it must be given that grapheme. Emoji keep their colors in any style: theirs are the pixels
// with a hue.
import { Canvas } from '@urivf/core/ui/canvas';
import { freezeFrame } from '@urivf/core/ui/frame';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { loadGraphite } from '@urivf/graphite-web/loader';
import { EngineViewResources } from '/Urivf/sdk/dist/backends/browser/engine/resources.js';
import { EngineTextService } from '/Urivf/sdk/dist/backends/browser/engine/text.js';
import { graphite } from '/Urivf/sdk/dist/backends/browser/graphite/backend.js';

const width = 360,
  height = 150,
  scale = 2,
  left = 8,
  top = 8;
const owner = Object.freeze({ id: 'graphite-text', generation: 1 });
const metrics = Object.freeze({
  logicalWidth: width,
  logicalHeight: height,
  physicalWidth: width * scale,
  physicalHeight: height * scale,
  scale,
  viewportGeneration: 1,
  rendererGeneration: 1,
  nativeContextGeneration: null,
  nativeSurfaceGeneration: null,
});
const black = 0xff000000,
  red = 0xffff0000,
  white = 0xffffffff;
const template = '/Urivf/sdk/tooling/cli/templates/urivf-app/assets/';
const fontFiles = {
  Roboto: '/sample/urivf-testbed-app-3/assets/fonts/Roboto-regular.ttf',
  'Noto Sans KR': template + 'NotoSansKR.ttf',
  'Noto Sans Hebrew': template + 'NotoSansHebrew.ttf',
  'Noto Color Emoji': template + 'NotoColorEmoji.ttf',
};

/** The texts: what each is laid out with, and whether its graphemes keep their own colors. */
const cases = {
  'Korean and English over lines': [
    '한글과 English를 섞은 문단은 폭이 바뀌면 줄을 다시 나눈다.',
    { width: 150 },
  ],
  'Hangul in letters': ['한글 \u1112\u1161\u11ab\u1100\u1173\u11af 조합', {}],
  ligatures: ['office fifi affluent final', {}],
  'ligatures over lines': ['office fifi affluent final', { width: 70 }],
  'Hebrew in English': ['abc שלום def 123', {}],
  'English in Hebrew': ['שלום עולם abc זהו טקסט', { direction: 'rtl', width: 110 }],
  emoji: [
    'a\u{1f44d}\u{1f3fd}b \u{1f468}\u200d\u{1f469}\u200d\u{1f467} c',
    { fontSize: 24 },
    { colored: true },
  ],
  'soft hyphens': [
    'An extra\u00adordi\u00adnary inter\u00adnation\u00adali\u00adzation.',
    { width: 96 },
  ],
  'an ellipsis': [
    'The quick brown fox jumps over the lazy dog, and then keeps running.',
    { width: 120, maxLines: 2, ellipsis: '…' },
  ],
  'inline widgets': [
    'ab\ufffccd efgh ij\ufffckl mn',
    {
      width: 110,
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

const copy = document.createElement('canvas');
const context = copy.getContext('2d', { willReadFrequently: true });
function read(canvas) {
  if (copy.width !== canvas.width || copy.height !== canvas.height)
    [copy.width, copy.height] = [canvas.width, canvas.height];
  context.clearRect(0, 0, copy.width, copy.height);
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, copy.width, copy.height);
}

/** The box of the pixels `marked` is true of, in the units of the layout, and how many. */
function extent({ data, width: columns, height: rows }, marked) {
  let [minX, minY, maxX, maxY, count] = [Infinity, Infinity, -Infinity, -Infinity, 0];
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < columns; x++)
      if (marked((y * columns + x) * 4, data, x, y)) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
  return {
    count,
    left: minX / scale - left,
    top: minY / scale - top,
    right: (maxX + 1) / scale - left,
    bottom: (maxY + 1) / scale - top,
  };
}

const hue = (at, data) =>
  Math.max(data[at], data[at + 1], data[at + 2]) - Math.min(data[at], data[at + 1], data[at + 2]) >
  64;

let sequence = 0;
/** A surface on `canvas`, and a way to draw a layout of `service` on it and read it back. */
async function opened(runtime, service) {
  const canvas = Object.assign(document.createElement('canvas'), {
    width: metrics.physicalWidth,
    height: metrics.physicalHeight,
  });
  const surface = await runtime.open(canvas, 'webgpu', owner);
  let ids = 0;
  return {
    surface,
    draw(layout) {
      const id = ++ids;
      const { resources, stored } = service.source(layout.resource);
      surface.registerStoredParagraph(id, 1, resources, stored);
      const commands = new Canvas();
      commands.addCommands([{ op: 'paragraph', resource: layout.resource, x: left, y: top }]);
      const frame = freezeFrame({ owner, sequence: ++sequence, metrics }, [
        { op: 'clear', color: white },
        ...commands.commands,
      ]);
      const bytes = encodeFrame(frame, () => ({ id, generation: 1 }), {
        format: 'web',
        sksl: graphite.sksl,
      });
      surface.submit(bytes, {
        width: canvas.width,
        height: canvas.height,
        scale,
        left: 0,
        right: canvas.width,
        bottom: canvas.height,
      });
      const pixels = read(canvas);
      surface.poll();
      surface.releaseParagraph(id);
      return pixels;
    },
  };
}

const results = { cases: {}, images: {} };
const step = (name) => (window.textStep = name);
try {
  step('start');
  const root = new URL('/Urivf/engine/graphite-web/runtime/', location.href);
  const manifest = await (await fetch(new URL('manifest.json', root))).json();
  const runtime = await loadGraphite(root, manifest);
  const viewResources = new EngineViewResources(graphite, owner, () =>
    runtime.openResources(graphite.textInkOwner),
  );
  const service = new EngineTextService(graphite, owner, viewResources.shared, (image) =>
    viewResources.storedImage(image),
  );
  const registry = new ResourceRegistry();
  service.bind(registry);
  const fonts = {};
  for (const [family, file] of Object.entries(fontFiles))
    fonts[family] = service.registerFont(
      family,
      new Uint8Array(await (await fetch(file)).arrayBuffer()),
    );
  const input = (text, options, runs) => ({
    text,
    width: 320,
    font: fonts.Roboto,
    fontSize: 16,
    color: black,
    locale: 'en',
    direction: 'ltr',
    scale: 1,
    ...options,
    ...(runs && { runs }),
  });
  let view = await opened(runtime, service);
  const save = new URL(location.href).searchParams.has('images');
  const url = (pixels) => {
    context.putImageData(pixels, 0, 0);
    return copy.toDataURL('image/png');
  };

  for (const [name, [text, options, { colored = false } = {}]] of Object.entries(cases)) {
    step(name);
    const plain = service.layout(input(text, options));
    const whole = view.draw(plain);
    if (save) results.images[name] = url(whole);
    const found = (results.cases[name] = { lines: plain.lines.length, graphemes: [], wrong: [] });
    const wrong = (message) => found.wrong.push(message);
    const lines = JSON.stringify(plain.lines);
    // No pixel of an emoji is outside the boxes of the emoji.
    const emoji = [];
    for (let offset = 0; offset < text.length;) {
      const glyph = service.glyphAt(plain, offset);
      const end = glyph ? glyph.end : offset + 1;
      const label = JSON.stringify(text.slice(offset, end)) + ' at ' + offset;
      // Text an ellipsis hides is on no line; spaces and hidden hyphens leave no ink.
      if (!glyph || !/[^\s\u00ad\ufffc]/u.test(text.slice(offset, end))) {
        offset = end;
        continue;
      }
      const { start, bounds: box } = glyph;
      let pixels = whole,
        marked = hue;
      let layout = plain;
      if (colored) {
        // Only the pixels about its box are asked: the others are those of the other emoji.
        if (!/\p{Extended_Pictographic}/u.test(text.slice(start, end))) {
          offset = end;
          continue;
        }
        emoji.push(box);
        marked = (at, data, x, y) =>
          hue(at, data) &&
          x / scale - left > box.x - 2 &&
          x / scale - left < box.x + box.width + 2 &&
          y / scale - top > box.y - 4 &&
          y / scale - top < box.y + box.height + 4;
      } else {
        layout = service.layout(input(text, options, [{ start, end, style: { color: red } }]));
        if (JSON.stringify(layout.lines) !== lines) wrong(label + ': a color moved the lines');
        pixels = view.draw(layout);
        const before = whole.data;
        marked = (at, data) =>
          Math.abs(data[at + 1] - before[at + 1]) > 48 || Math.abs(data[at] - before[at]) > 48;
      }
      const ink = extent(pixels, marked);
      const boxes = service.range(layout, start, end);
      const entry = { text: text.slice(start, end), start, end, pixels: ink.count };
      found.graphemes.push(entry);
      if (!ink.count) wrong(label + ': nothing was drawn');
      else if (boxes.length !== 1) wrong(`${label}: ${boxes.length} boxes for one grapheme`);
      else {
        const [selected] = boxes;
        // How far the ink is outside the box that selects it, to each side.
        entry.outside = [
          selected.x - ink.left,
          ink.right - (selected.x + selected.width),
          selected.y - ink.top,
          ink.bottom - (selected.y + selected.height),
        ].map((by) => Math.round(Math.max(0, by) * 100) / 100);
        const x = (ink.left + ink.right) / 2,
          y = (ink.top + ink.bottom) / 2;
        if (!(x > selected.x && x < selected.x + selected.width))
          wrong(`${label}: the middle of its ink, ${x}, is outside its box`);
        const hit = service.hit(layout, x, y);
        if (hit.start !== start || hit.end !== end)
          wrong(`${label}: a point on its ink gives ${hit.start} to ${hit.end}`);
        // The nearer end of the grapheme; either where the ink is centered in its box.
        const middle = selected.x + selected.width / 2,
          nearer = x < middle === (glyph.direction === 'ltr');
        if (
          Math.abs(x - middle) < 0.25
            ? hit.position !== start && hit.position !== end
            : hit.position !== (nearer ? start : end)
        )
          wrong(`${label}: a point on its ink gives the position ${hit.position}`);
      }
      offset = end;
    }
    if (colored) {
      const stray = extent(
        whole,
        (at, data, x, y) =>
          hue(at, data) &&
          !emoji.some(
            (box) =>
              x / scale - left > box.x - 1 &&
              x / scale - left < box.x + box.width + 1 &&
              y / scale - top > box.y - 4 &&
              y / scale - top < box.y + box.height + 4,
          ),
      );
      if (stray.count) wrong(`${stray.count} colored pixels are outside the boxes of the emoji`);
    }
    // Where a widget goes nothing is drawn.
    for (const box of plain.placeholderBoxes) {
      const inside = extent(
        whole,
        (at, data, x, y) =>
          data[at] < 200 &&
          x / scale - left > box.x + 1 &&
          x / scale - left < box.x + box.width - 1 &&
          y / scale - top > box.y + 1 &&
          y / scale - top < box.y + box.height - 1,
      );
      if (inside.count) wrong(`${inside.count} pixels are drawn where a widget goes`);
    }
  }

  // The GPU process crashes: the texts are laid out and drawn as before on the next device.
  step('loss');
  if (window.crashGpu) {
    const [text, options] = cases['Korean and English over lines'];
    const layout = service.layout(
      input(text, options, [{ start: 4, end: 11, style: { color: red } }]),
    );
    const ask = () =>
      JSON.stringify([
        layout.lines,
        service.range(layout, 0, text.length),
        service.hit(layout, 40, 30),
        service.wordBoundary(layout, 5),
      ]);
    const before = {
      pixels: view.draw(layout),
      answers: ask(),
      instance: runtime.cpu().generation,
    };
    await window.crashGpu();
    // The loss reaches the page a while after the crash. Until then a surface still opens on
    // the lost device and shows nothing; the first that shows the white ground is on the next.
    let pixels;
    for (let attempt = 0; attempt < 100 && !pixels; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      try {
        const next = await opened(runtime, service);
        const drawn = next.draw(layout);
        if (drawn.data[3] === 255) {
          pixels = drawn;
          view = next;
        } else next.surface.dispose();
      } catch (error) {
        results.lossError = `${error?.stage ?? ''} ${error?.message ?? error}`;
      }
    }
    let differing = 0;
    if (pixels)
      for (let at = 0; at < pixels.data.length; at++)
        if (Math.abs(pixels.data[at] - before.pixels.data[at]) > 2) differing++;
    const fresh = service.layout(input('after the loss 한글', {}));
    results.loss = {
      drawn: Boolean(pixels),
      differing,
      sameAnswers: ask() === before.answers,
      instances: [before.instance, runtime.cpu().generation],
      inked: extent(before.pixels, hue).count,
      freshLines: fresh.lines.length,
      freshInk: pixels ? extent(view.draw(fresh), (at, data) => data[at] < 128).count : 0,
    };
  }
  step('close');
  view.surface.poll();
  results.fault = view.surface.takeFault();
  view.surface.dispose();
} catch (error) {
  results.error = `${error?.stage ?? ''} ${error?.stack ?? error}`;
}
window.textResults = results;
