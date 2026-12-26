// SPDX-License-Identifier: BSD-3-Clause
// Draws the same Web frames with femtovg on the browser's WebGPU and WebGL2 and compares them.
//
//   node Urivf/tests/femtovg-surfaces.browser.mjs
//
// Needs `npm run build:sdk` first and a GPU that Chromium can use headless. It checks which
// wgpu backend each API opened, pixels, partial targets, refusals before the GPU, paragraphs
// laid out with fixed fonts and drawn as glyphs, and the display's submission lifetime through
// continuous frames, resizes, a device or context loss and closing with frames in flight. Parts
// that need what femtovg-draws.mjs says is not drawn yet are left out. Last it takes a screenshot of canvases on a checkered
// page, for the alpha the browser composites: transparent, half and opaque pixels drawn
// straight to the canvas and through textures, a resized backing and a platform-view
// foreground.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { femtovgDraws, leftOut } from './femtovg-draws.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const urivf = path.join(root, 'Urivf');
const load = createRequire(path.join(root, 'package.json'));
const { chromium } = load('playwright');
const { PNG } = load('playwright-core/lib/utilsBundle');

function importMap() {
  const imports = {
    '@urivf/skia-web/library': '/Urivf/engine/skia-web/dist/library.js',
    '@urivf/femtovg-web/loader': '/Urivf/engine/femtovg-web/dist/loader.js',
    '@noble/hashes/': '/node_modules/@noble/hashes/',
  };
  const { exports } = JSON.parse(fs.readFileSync(path.join(urivf, 'package.json'), 'utf8'));
  for (const [key, value] of Object.entries(exports))
    if (typeof value === 'string' && value.endsWith('.js'))
      imports['@urivf/core' + key.slice(1)] = '/Urivf/' + value.slice(2);
  return { imports };
}

const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const page = `<!doctype html><meta charset="utf-8">
<script type="importmap">${JSON.stringify(importMap())}</script>
<script type="module" src="/Urivf/tests/femtovg-surfaces.page.mjs"></script>`;

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/') {
    response.writeHead(200, { 'content-type': 'text/html' });
    return response.end(page);
  }
  const file = path.join(root, decodeURIComponent(url.pathname));
  if (
    !file.startsWith(root + path.sep) ||
    !fs.existsSync(file) ||
    fs.statSync(file).isDirectory()
  ) {
    response.writeHead(404);
    return response.end();
  }
  response.writeHead(200, {
    'content-type': types[path.extname(file)] ?? 'application/octet-stream',
  });
  fs.createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://localhost:${server.address().port}/`;

const browser = await chromium.launch({
  channel: 'chromium',
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  const tab = await context.newPage();
  // A real device loss: the GPU process crashes, as a driver reset would take it down.
  const cdp = await browser.newBrowserCDPSession();
  await tab.exposeFunction('crashGpu', () => cdp.send('Browser.crashGpuProcess'));
  const errors = [];
  tab.on('pageerror', (error) => errors.push(error.message));
  await tab.goto(origin);
  let results;
  for (let attempt = 0; attempt < 600 && !results; attempt++) {
    results = await tab.evaluate(() => window.femtovgResults);
    if (!results) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(errors, []);
  assert.ok(results, 'the page finished');
  console.log(
    JSON.stringify(
      results,
      (key, value) => (key === 'data' || key === 'samples' ? undefined : value),
      2,
    ),
  );
  assert.equal(results.error, undefined, results.error);
  // The canvases of `composite` as the browser shows them over the page behind.
  await tab.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  const shown = PNG.sync.read(await tab.screenshot({ clip: { x: 0, y: 0, ...results.stage } }));
  const wgpuBackend = { webgpu: /^wgpu BrowserWebGpu /, webgl2: /^wgpu Gl / };
  for (const api of ['webgpu', 'webgl2']) {
    const result = results[api];
    // The surface opened the API it was asked for, and says so apart from what it was asked.
    assert.equal(result.pixels.adapter.api, api);
    assert.equal(result.pixels.adapter.backend, api, api + ' adapter backend');
    assert.match(result.pixels.adapter.description, wgpuBackend[api]);
    const { samples, offscreen } = result.composite;
    assert.equal(offscreen.failure, undefined, api + ' composite');
    for (const name of ['direct', 'resized', 'foreground'])
      assert.deepEqual(offscreen[name], [], `${api} ${name} canvas pixels`);
    if (femtovgDraws.effects) {
      assert.deepEqual(offscreen.layers, [], api + ' layers canvas pixels');
      assert.ok(offscreen.layerPasses > 1, api + ' draws the filtered frame through textures');
    }
    assert.deepEqual(offscreen.resizedBacking, [160, 100]);
    assert.equal(offscreen.foregroundStatus, 'accepted');
    const composited = [];
    for (const { case: name, x, y, expected } of samples) {
      const at = (y * shown.width + x) * 4;
      const actual = Array.from(shown.data.subarray(at, at + 3));
      if (actual.some((value, index) => Math.abs(value - expected[index]) > 3))
        composited.push({ name, x, y, expected, actual });
    }
    assert.deepEqual(composited, [], api + ' pixels the browser composites');
    assert.equal(samples.length, femtovgDraws.effects ? 31 : 23);
    assert.equal(result.pixels.error, undefined, api + ' pixels');
    assert.deepEqual(result.pixels.mismatches, [], api + ' pixels');
    const solid = result.solid;
    assert.equal(solid.fault, undefined, api + ' solid shapes raise no GPU error');
    assert.equal(solid.adapter.backend, api);
    assert.deepEqual(solid.mismatches, [], api + ' solid shapes');
    // Shapes of one color need no texture between them and the canvas.
    assert.equal(solid.passes, 1);
    const [half, full, below] = solid.edge;
    assert.ok(half > 96 && half < 160, `${api} edge in the middle of a row: ${half}`);
    assert.equal(full, 0, api + ' row under the edge');
    assert.ok(below > 96 && below < 160, `${api} lower edge in the middle of a row: ${below}`);
    const [hard, soft] = solid.slopes;
    assert.equal(hard, 0, api + ' slope without anti-aliasing');
    assert.ok(soft > 5, `${api} anti-aliased slope: ${soft}`);
    assert.deepEqual([solid.repeated, solid.after], [0, 0], api + ' draws a frame the same again');
    assert.deepEqual(solid.plain, { clear: [1, []], translucent: [1, []], nothing: [1, []] });
    assert.deepEqual(
      result.readBack,
      {
        drawn: 2,
        passes: 1,
        images: 1,
        length: 30 * 20 * 4,
        mismatches: [],
        released: 0,
        fault: undefined,
      },
      api + ' reads a texture of solid shapes back',
    );
    if (result.undrawn) {
      const { reasons, changed, fault } = result.undrawn;
      assert.equal(fault, undefined, api + ' refusals raise no GPU error');
      assert.deepEqual(changed, [], api + ' refused frames leave the frame before');
      const refused = (...names) => ['frame-unsupported', names];
      const texture = 'image or effect texture';
      const blurred = 'shadow or blurred shape';
      for (const [name, need, expected] of [
        ['gradient', 'brushes', refused('gradient')],
        ['image', 'brushes', refused(texture)],
        ['blend', 'brushes', refused('blend mode')],
        ['clip', 'brushes', refused('clip')],
        ['layer', 'brushes', refused('layer')],
        ['blurred layer', 'effects', refused('layer blur')],
        ['blurred shape', 'brushes', refused(blurred)],
        ['text', 'text', refused('text')],
        ['several', 'text', refused('gradient', 'text')],
      ])
        if (!femtovgDraws[need]) assert.deepEqual(reasons[name], expected, `${api} ${name}`);
    }
    if (femtovgDraws.effects) {
      const filters = result.filters;
      assert.equal(filters.fault, undefined, api + ' filter GPU error');
      assert.deepEqual(filters.mismatches, [], api + ' image filter pixels');
      assert.equal(filters.readbacks, 0, api + ' filters stay on the GPU');
      assert.deepEqual(filters.counts, {
        image: 1,
        nine: 1,
        imageShader: 2,
        rotation: 0,
        diagonal: 0,
        imageGamma: 1,
        nonZero: 0,
        evenOdd: 0,
        clear: 0,
        src: 0,
        srcIn: 0,
        dstIn: 0,
        srcOut: 0,
        dstATop: 0,
        modulate: 0,
        tintedCopy: 0,
        pathBackdrop: 1,
        lateClear: 0,
        stroke: 0,
        fractional: 0,
        restore: 0,
        dilate: 2,
        erode: 4,
        identity: 0,
        edge: 2,
        channels: 1,
        bounds: 2,
        dpr: 2,
        clipped: 2,
        backdrop: 2,
        linearToSrgb: 1,
        srgbToLinear: 1,
        compose: 2,
        wgsl: 0,
      });
      assert.deepEqual(filters.invalid, Array(3).fill('program-invalid'));
      assert.deepEqual(filters.picture, ['frame-unsupported', [2], [15], ['effect without WGSL']]);
      assert.deepEqual(filters.refused, [
        ['frame-unsupported', ['image filter colorMode requires srcOver']],
        ['frame-unsupported', ['runtime filter without a GPU program']],
        ['frame-unsupported', ['effect without WGSL']],
      ]);
      assert.deepEqual(filters.previous, [], api + ' refused stages preserve the previous frame');
      const effects = result.effects;
      assert.equal(effects.fault, undefined, api + ' effect passes raise no GPU error');
      for (const name of ['backdrops', 'opacity', 'layers', 'shaders', 'lens']) {
        assert.equal(effects[name].error, undefined, api + ' ' + name);
        assert.deepEqual(effects[name].mismatches, [], api + ' ' + name + ' pixels');
      }
      assert.deepEqual(effects.backdrops.effects, {
        backdrops: 3,
        filteredLayers: 0,
        isolatedLayers: 0,
        appPrograms: 1,
        counterparts: 0,
        builtins: 2,
        femtovgBlurs: 0,
        shaderPaints: 0,
      });
      const [red, green] = effects.backdrops.blurred;
      assert.ok(red > 30 && red < 225 && green > 30 && green < 225, api + ' blurred edge');
      assert.equal(effects.opacity.effects.isolatedLayers, 1);
      assert.equal(effects.layers.effects.filteredLayers, 1);
      assert.equal(effects.layers.effects.isolatedLayers, 1);
      // Two generator passes and the canvas scene that fills with them.
      assert.equal(effects.shaders.effects.shaderPaints, 2);
      assert.equal(effects.shaders.effects.counterparts, 2);
      assert.equal(effects.shaders.passes, 3);
      // The magnifier runs no program; the ramp runs two passes of its full-size level and four
      // of its quarter-size one.
      assert.deepEqual(effects.lens.effects, {
        backdrops: 2,
        filteredLayers: 0,
        isolatedLayers: 0,
        appPrograms: 0,
        counterparts: 0,
        builtins: 6,
        femtovgBlurs: 0,
        shaderPaints: 0,
      });
      const [outer, inner, ramp] = effects.lens.shaded;
      assert.ok(outer[1] > 100 && outer[1] < 235 && outer[0] === 0, api + ' outer blur');
      assert.ok(inner[1] < 80 && inner[0] === 0, api + ' inner blur');
      assert.ok(ramp[0] > 60 && ramp[0] < 200 && ramp[2] > 60 && ramp[2] < 200, api + ' ramp');
    }
    assert.deepEqual(result.partial.mismatches, [], api + ' partial target');
    assert.equal(result.unsupported.stage, 'frame-unsupported');
    assert.deepEqual(result.unsupported.opcodes, [11]);
    assert.deepEqual(result.unsupported.reasons, ['runtime shader without a GPU program']);
    assert.equal(result.unsupported.afterwards, 'drawn');
    assert.deepEqual(result.sizes, ['frame-size', 'frame-size']);
    if (femtovgDraws.text) {
      const textures = result.textures;
      // No surface takes paragraph pixels: a frame names a layout the surface was given.
      assert.equal(textures.registerParagraph, 'undefined');
      assert.match(textures.first, /^frame-scene: .*paragraph 2 generation 1 is not registered/);
      assert.deepEqual(textures.mismatches, [], api + ' image and paragraph pixels');
      assert.deepEqual([textures.drawn.paragraphs, textures.drawn.glyphs], [1, 1]);
      assert.deepEqual([textures.stats.images, textures.stats.paragraphs], [1, 1]);
      // Text adds no texture bytes, and the same frame again registers nothing.
      assert.equal(textures.stats.imageBytes, 4 * 4 * 4, api + ' texture bytes are the image');
      assert.deepEqual(textures.again, textures.stats);
      // The surface keeps the layout after the view's store let it go, until it is released.
      assert.equal(textures.afterStore, 'accepted');
      assert.match(textures.released, /^frame-scene: .*is not registered/);

      const glyphs = result.glyphs;
      assert.equal(glyphs.fault, undefined, api + ' glyph passes raise no GPU error');
      // One paragraph at two places: one layout, the same pixels, ink in every grapheme's box.
      assert.equal(glyphs.outcome[0], 1);
      assert.ok(glyphs.outcome[1] >= 26, api + ' draws the glyphs twice');
      assert.equal(glyphs.lines, 1);
      assert.ok(glyphs.places <= 2, `${api} the two places differ by ${glyphs.places}`);
      assert.deepEqual(glyphs.empty, [], api + ' graphemes without ink');
      assert.ok(glyphs.ink > 300, api + ' glyph ink');
      assert.equal(glyphs.stray, 0, api + ' ink outside the line boxes');
      // A narrower width breaks the shaped text again, and each line start takes the cursor.
      assert.ok(glyphs.narrow.lines >= 3);
      assert.equal(glyphs.narrow.inked, glyphs.narrow.lines, api + ' lines with ink');
      assert.equal(glyphs.narrow.beyond, 0, api + ' ink past the width');
      assert.equal(glyphs.narrow.shaped, 1, api + ' shapes the text once for both widths');
      assert.deepEqual(glyphs.cursors, Array(glyphs.narrow.lines).fill(0));
      assert.deepEqual(glyphs.styled.background, [], api + ' text background');
      assert.equal(glyphs.styled.glyphs, true);
      // The letters are fitted to the rows of the target and stand on a whole one: half a row
      // further down the page is the same row or the next, never a blurred edge.
      const [high, middle, low] = glyphs.rows;
      for (const rows of glyphs.rows)
        assert.ok(rows.top > 0.9 && rows.foot > 0.9, api + ' glyph rows ' + JSON.stringify(rows));
      assert.deepEqual([middle.first, middle.last], [low.first, low.last], api + ' same rows');
      assert.deepEqual([high.first, high.last], [low.first - 1, low.last - 1], api + ' row above');
      assert.ok(glyphs.styled.underline > 1, api + ' underline rows ' + glyphs.styled.underline);
      assert.ok(glyphs.styled.shadow > 50, api + ' shadow ink ' + glyphs.styled.shadow);
      assert.equal(glyphs.emoji.unresolved, 0);
      assert.ok(glyphs.emoji.colored > 200, api + ' emoji pixels ' + glyphs.emoji.colored);
      // Bitmap emoji are textures of the surface, one a glyph, never a paragraph raster.
      assert.deepEqual(glyphs.emoji.pictures, [2, true], api + ' emoji pictures');
      assert.ok(glyphs.emoji.glyphs > 2, api + ' emoji and Hebrew glyphs');
      assert.ok(Math.abs(glyphs.rtl.right - 120) < 0.01, api + ' right-to-left line edge');
      assert.ok(glyphs.rtl.ink > 0);
      assert.equal(glyphs.rtl.left, 0, api + ' ink left of a right-to-left line');
      const [outlined, filled] = glyphs.stroke;
      assert.ok(outlined > 0 && outlined < filled, `${api} stroked ${outlined} of ${filled}`);
      assert.deepEqual(glyphs.refused, [
        'frame-unsupported',
        ['paragraph paint with a blend mode'],
      ]);
      const { ink } = glyphs.page;
      assert.ok(ink > 5000 && ink < 80000, `${api} page ink ${ink}`);
      assert.equal(glyphs.textStats.fonts, 4);
    }
    if (femtovgDraws.effects) {
      // A capture is an image at once and is drawn by the surface that first shows it.
      const captured = result.captures;
      assert.deepEqual(captured.failures, [], api + ' capture');
      assert.deepEqual(
        captured.deferred,
        {
          leases: 1,
          returned: 0,
          retained: 1,
          disposed: 0,
          twice: 0,
          ids: 2,
          images: 2,
          sources: 0,
        },
        api + ' capture defers its drawing',
      );
      assert.equal(captured.status, 'accepted');
      assert.deepEqual(captured.shown, [], api + ' capture pixels in the frame');
      assert.deepEqual(captured.moved, [], api + ' capture texture drawn elsewhere');
      // The first frame gave the surface the stored image, the picture and the recording; the
      // frames after it gave nothing. The paragraph of the recording was laid out once and each
      // of the two surfaces took that layout once.
      assert.ok(captured.uploads[0] > 8 * 6 * 4, api + ' first upload');
      assert.deepEqual(captured.uploads.slice(1, 3), [0, 0], api + ' reuses the texture');
      assert.deepEqual(captured.paragraph, [2, 1, 1], api + ' paragraph of the capture');
      // Read back: 30x20 pixels in rows the GPU padded, top row first, premultiplied.
      assert.equal(captured.rawLength, 30 * 20 * 4);
      assert.deepEqual(captured.raw, [], api + ' capture bytes');
      assert.deepEqual(captured.straight, [], api + ' capture bytes with straight alpha');
      assert.deepEqual(captured.pngSignature, [137, 80, 78, 71]);
      assert.deepEqual(captured.png, [30, 20, 0], api + ' capture as PNG');
      assert.deepEqual(captured.laterRaw, [], api + ' asynchronous capture');
      assert.equal(captured.refused, 'frame-unsupported');
      assert.deepEqual(captured.refusedKept, [0, 0, true], api + ' refused capture keeps nothing');
      assert.equal(captured.foregroundStatus, 'accepted');
      assert.deepEqual(captured.foreground, [], api + ' capture on a foreground surface');
      assert.equal(captured.resizedStatus, 'accepted');
      assert.deepEqual(captured.resized, [200, 120], api + ' capture after a resize');
      assert.match(captured.closing, /closed before the capture was read/);
      assert.match(captured.afterClose, /surface of its view, not open/);
      assert.deepEqual(
        captured.held,
        {
          leases: 3,
          returned: 3,
          retained: 3,
          disposed: 3,
          twice: 0,
          ids: 5,
          images: 0,
          bytes: 0,
          codecBytes: 0,
        },
        api + ' capture references go once',
      );
    }
    const life = result.lifetime;
    // A frame may meet the loss before the display hears of it, and nothing else fails.
    for (const failure of life.failures) assert.match(failure, /lost/, api + ' lifetime');
    if (femtovgDraws.effects) {
      // The capture every frame draws: read before the loss, drawn and read again after it.
      assert.equal(life.read, '255,0,255,255', api + ' capture read');
      assert.match(
        life.readAtLoss,
        /^(255,0,255,255|rejected: .*lost before the capture was read)$/,
      );
      assert.equal(life.readAfter, '255,0,255,255', api + ' capture read after recovery');
      assert.match(life.readAtClose, /closed before the capture was read/);
      assert.deepEqual(
        life.capture,
        {
          leases: 1,
          returned: 1,
          retained: 1,
          disposed: 1,
          twice: 0,
          ids: 2,
          images: 0,
          bytes: 0,
          codecBytes: 0,
        },
        api + ' capture after closing',
      );
    }
    assert.equal(life.outstanding, 0, api + ' leases outstanding after closing');
    assert.equal(life.returnedTwice, 0);
    // Closing stops the observers before it drains, so only frames in flight then go unseen.
    assert.ok(life.pendingAtClose >= 1, api + ' closes with a frame in flight');
    assert.equal(life.submitted, life.retired + life.pendingAtClose, api + ' retirements');
    assert.equal(life.recovered, 1, api + ' surface recovered');
    assert.equal(life.generation, 2, api + ' second surface');
    assert.match(life.opened, wgpuBackend[api], api + ' lifetime surface');
    assert.equal(life.reopened, life.opened, api + ' recovers on the same backend');
    assert.ok(life.gpuRetired > 100, api + ' frames completed');
    assert.equal(life.lastColor, 'ok', api + ' draws after recovery');
    if (femtovgDraws.text) {
      // The surface after the loss drew the paragraph from the layout the view still held.
      assert.deepEqual(life.lastText, [0, true], api + ' paragraph after recovery');
      assert.deepEqual(life.text, [1, 1], api + ' lays the paragraph out once');
      assert.equal(life.paragraphSources, 2, api + ' gives each surface the layout once');
    }
  }
  assert.ok(results.maxDifference <= 2, 'WebGPU and WebGL2 differ by ' + results.maxDifference);
  // The browser's decoders and the module's codec agree on each test image.
  const still = { frames: [1, 0], durations: [0, 0], size: [4, 3] };
  const animated = (repetitions) => ({
    frames: [3, repetitions],
    durations: [100, 200, 300, 100],
    size: [4, 3],
  });
  for (const [name, browser, decoded, tolerance] of [
    ['quad.png', true, still, 0],
    ['quad.jpg', true, still, 8],
    ['quad.webp', true, still, 0],
    ['frames.gif', true, animated(2), 0],
    ['once.gif', true, animated(0), 0],
    ['frames.webp', true, animated(2), 0],
    // A picture stored turned is the module's to stand upright.
    ['turned.jpg', false, { ...still, size: [4, 3] }, 0],
  ]) {
    const codec = results.codecs[name];
    assert.equal(codec.browser, browser, name + ' browser decoder');
    assert.deepEqual(codec.decoded, decoded, name);
    assert.ok(codec.same, name + ' reads the same either way');
    assert.ok(codec.difference <= tolerance, `${name} pixels differ by ${codec.difference}`);
  }
  assert.ok(results.codecs['cut.png'].decoded.error, 'a file cut short fails to decode');
  assert.equal(results.codecs.cancelled, 'rejected');
  assert.deepEqual(results.codecs.held, [
    { images: 0, bytes: 0, codecBytes: 0 },
    { images: 0, bytes: 0, codecBytes: 0 },
  ]);
  leftOut('femtovg surfaces', {
    'effect passes': 'effects',
    'image filters': 'effects',
    captures: 'effects',
    'images beside a paragraph': 'text',
    glyphs: 'text',
  });
  console.log('femtovg surfaces: both GPU paths agree');
} finally {
  await browser.close();
  server.close();
}
