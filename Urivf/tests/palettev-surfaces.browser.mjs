// SPDX-License-Identifier: BSD-3-Clause
// Draws the same Web frames with palettev on the browser's WebGPU and WebGL2 and compares them, or
// draws them with Skia Graphite on WebGPU.
//
//   node Urivf/tests/palettev-surfaces.browser.mjs [--renderer graphite] [--steps a,b]
//
// `--steps` runs the named steps of the page alone and prints what they gave: it compares
// nothing, so it is no run of the test.
//
// Needs `npm run build:sdk` first and a GPU that Chromium can use headless. It checks which
// wgpu backend each API opened, pixels, partial targets, refusals before the GPU, paragraphs
// laid out with fixed fonts and drawn as glyphs, the textures a surface keeps of pictures that
// do not change and where it puts them and their clips, and the display's submission lifetime
// through continuous frames, resizes, a device or context loss and closing with frames in flight. Last
// it takes a screenshot of canvases on a checkered page, for the alpha the browser composites:
// transparent, half and opaque pixels drawn straight to the canvas and through textures, a
// resized backing and a platform-view foreground.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { effectRequests } from './effects/compile.ts';

const at = process.argv.indexOf('--renderer');
const renderer = at < 0 ? 'palettev' : process.argv[at + 1];
assert.ok(['palettev', 'graphite'].includes(renderer), 'unknown renderer ' + renderer);
const stepsAt = process.argv.indexOf('--steps');
const steps = stepsAt < 0 ? undefined : process.argv[stepsAt + 1];
// Skia plans its own passes and counts neither them nor glyphs. It draws what palettev refuses.
const graphite = renderer === 'graphite';
const apis = graphite ? ['webgpu'] : ['webgpu', 'webgl2'];
const root = path.resolve(import.meta.dirname, '../..');
const urivf = path.join(root, 'Urivf');
const load = createRequire(path.join(root, 'package.json'));
const { chromium } = load('playwright');
const { PNG } = load('playwright-core/lib/utilsBundle');

function importMap() {
  const imports = {
    '@urivf/skia-web/library': '/Urivf/engine/skia-web/dist/library.js',
    '@urivf/palettev-web/loader': '/Urivf/engine/palettev-web/dist/loader.js',
    '@urivf/graphite-web/loader': '/Urivf/engine/graphite-web/dist/loader.js',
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
<script type="module" src="/Urivf/tests/palettev-surfaces.page.mjs"></script>`;

const serveEffect = await effectRequests();
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/') {
    response.writeHead(200, { 'content-type': 'text/html' });
    return response.end(page);
  }
  if (serveEffect(url.pathname, response)) return;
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
  await tab.goto(origin + '?renderer=' + renderer + (steps ? '&steps=' + steps : ''));
  let results;
  for (let attempt = 0; attempt < 600 && !results; attempt++) {
    results = await tab.evaluate(() => window.engineResults);
    if (!results) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(errors, []);
  if (!results)
    assert.fail(
      'the page did not finish; its last step was ' + (await tab.evaluate(() => window.engineStep)),
    );
  console.log(
    JSON.stringify(
      results,
      (key, value) => (key === 'data' || key === 'samples' ? undefined : value),
      2,
    ),
  );
  assert.equal(results.error, undefined, results.error);
  if (results.partial) {
    console.log(`${renderer}: steps ${steps} ran; nothing was compared`);
    await browser.close();
    server.close();
    process.exit(0);
  }
  // The canvases of `composite` as the browser shows them over the page behind.
  await tab.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  const shown = PNG.sync.read(await tab.screenshot({ clip: { x: 0, y: 0, ...results.stage } }));
  const wgpuBackend = graphite
    ? { webgpu: /^Skia Graphite on Dawn \(skia-wasm 0\.3\.0\) WebGPU / }
    : { webgpu: /^wgpu BrowserWebGpu /, webgl2: /^wgpu Gl / };
  for (const api of apis) {
    const result = results[api];
    // The surface opened the API it was asked for, and says so apart from what it was asked.
    assert.equal(result.pixels.adapter.api, api);
    assert.equal(result.pixels.adapter.backend, api, api + ' adapter backend');
    assert.match(result.pixels.adapter.description, wgpuBackend[api]);
    const { samples, offscreen } = result.composite;
    assert.equal(offscreen.failure, undefined, api + ' composite');
    for (const name of ['direct', 'resized', 'foreground'])
      assert.deepEqual(offscreen[name], [], `${api} ${name} canvas pixels`);
    assert.deepEqual(offscreen.layers, [], api + ' layers canvas pixels');
    assert.ok(
      graphite || offscreen.layerPasses > 1,
      api + ' draws the filtered frame through textures',
    );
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
    assert.equal(samples.length, 31);
    assert.equal(result.pixels.error, undefined, api + ' pixels');
    assert.deepEqual(result.pixels.mismatches, [], api + ' pixels');
    const solid = result.solid;
    assert.equal(solid.fault, undefined, api + ' solid shapes raise no GPU error');
    assert.equal(solid.adapter.backend, api);
    assert.deepEqual(solid.mismatches, [], api + ' solid shapes');
    // Shapes of one color need no texture between them and the canvas.
    const once = graphite ? 0 : 1;
    assert.equal(solid.passes, once);
    const [half, full, below] = solid.edge;
    assert.ok(half > 96 && half < 160, `${api} edge in the middle of a row: ${half}`);
    assert.equal(full, 0, api + ' row under the edge');
    assert.ok(below > 96 && below < 160, `${api} lower edge in the middle of a row: ${below}`);
    const [hard, soft] = solid.slopes;
    // Graphite smooths every slope; only upright rectangles can be asked to keep hard edges.
    if (!graphite) assert.equal(hard, 0, api + ' slope without anti-aliasing');
    assert.ok(soft > 5, `${api} anti-aliased slope: ${soft}`);
    assert.deepEqual([solid.repeated, solid.after], [0, 0], api + ' draws a frame the same again');
    assert.deepEqual(solid.plain, {
      clear: [once, []],
      translucent: [once, []],
      nothing: [once, []],
    });
    assert.deepEqual(
      result.readBack,
      {
        drawn: 2,
        passes: once,
        images: 1,
        length: 30 * 20 * 4,
        mismatches: [],
        released: 0,
        fault: undefined,
      },
      api + ' reads a texture of solid shapes back',
    );
    // Pixels in the task that asks for them are the pixels a later read gives.
    const now = result.drawnNow;
    // palettev places a glyph at a tenth of a pixel and rounds a half away from zero, so one that
    // starts left of the region can be a tenth off, as one left of the canvas can.
    const { 'across a glyph': across, ...exact } = now.differ;
    for (const [name, differ] of Object.entries(exact))
      assert.equal(differ, 0, `${api} region drawn at once, ${name}: ${differ}`);
    assert.ok(across <= 26, `${api} region drawn at once, across a glyph: ${across}`);
    for (const [name, ink] of Object.entries(now.ink))
      assert.ok(ink > 0, `${api} region with ink, ${name}`);
    assert.deepEqual(now.canvas, [], api + ' canvas beside a region drawn at once');
    assert.deepEqual(now.scaled, [], api + ' region at the scale of its frame');
    assert.equal(now.empty, true, api + ' empty region');
    assert.deepEqual(now.refused, { size: 'frame-size', scale: 'frame-size' });
    assert.deepEqual(now.after, [], api + ' canvas after a region drawn at once');
    assert.equal(now.images, 0, api + ' region keeps no image');
    assert.equal(now.fault, undefined, api + ' region raises no GPU error');
    if (!graphite) {
      const { reasons, changed, fault } = result.undrawn;
      assert.equal(fault, undefined, api + ' refusals raise no GPU error');
      assert.deepEqual(changed, [], api + ' refused frames leave the frame before');
      // A paint is refused with its command, text by the list the renderer would draw.
      const drawRect = [11];
      assert.deepEqual(
        reasons,
        {
          'repeated gradient': ['frame-unsupported', ['repeated gradient'], drawRect],
          'mirrored gradient': ['frame-unsupported', ['mirrored gradient'], drawRect],
          'mirrored image': ['frame-unsupported', ['mirrored image'], drawRect],
        },
        api + ' refusals',
      );
    }
    const filters = result.filters;
    assert.equal(filters.fault, undefined, api + ' filter GPU error');
    assert.deepEqual(filters.mismatches, [], api + ' image filter pixels');
    assert.equal(filters.readbacks, 0, api + ' filters stay on the GPU');
    const counts = {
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
    };
    assert.deepEqual(
      filters.counts,
      graphite ? Object.fromEntries(Object.keys(counts).map((name) => [name, 0])) : counts,
    );
    assert.deepEqual(filters.invalid, Array(3).fill('program-invalid'));
    const absent = graphite ? 'backdrop effect without WGSL' : 'effect without WGSL';
    assert.deepEqual(filters.picture, ['frame-unsupported', [2], [15], [absent]]);
    assert.deepEqual(filters.refused, [
      ...(graphite
        ? []
        : [
            ['frame-unsupported', ['image filter colorMode requires srcOver']],
            ['frame-unsupported', ['runtime filter without a GPU program']],
          ]),
      ['frame-unsupported', [absent]],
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
      builtins: graphite ? 1 : 2,
      engineBlurs: 0,
      shaderPaints: 0,
    });
    const [red, green] = effects.backdrops.blurred;
    assert.ok(red > 30 && red < 225 && green > 30 && green < 225, api + ' blurred edge');
    // Skia keeps a layer in place where the effect inside it reads the layer alone.
    assert.equal(effects.opacity.effects.isolatedLayers, graphite ? 0 : 1);
    assert.equal(effects.layers.effects.filteredLayers, 1);
    assert.equal(effects.layers.effects.isolatedLayers, graphite ? 0 : 1);
    // Two generator passes and the canvas scene that fills with them.
    assert.equal(effects.shaders.effects.shaderPaints, 2);
    if (!graphite) {
      assert.equal(effects.shaders.effects.counterparts, 2);
      assert.equal(effects.shaders.passes, 3);
    }
    // The magnifier runs no program; the ramp runs two passes of its full-size level and four
    // of its quarter-size one.
    assert.deepEqual(effects.lens.effects, {
      backdrops: 2,
      filteredLayers: 0,
      isolatedLayers: 0,
      appPrograms: 0,
      counterparts: 0,
      // Skia blurs the ramp's levels itself and one program mixes them.
      builtins: graphite ? 1 : 6,
      engineBlurs: 0,
      shaderPaints: 0,
    });
    const [outer, inner, ramp] = effects.lens.shaded;
    assert.ok(outer[1] > 100 && outer[1] < 235 && outer[0] === 0, api + ' outer blur');
    assert.ok(inner[1] < 80 && inner[0] === 0, api + ' inner blur');
    assert.ok(ramp[0] > 60 && ramp[0] < 200 && ramp[2] > 60 && ramp[2] < 200, api + ' ramp');
    if (!graphite) {
      const shadows = result.shadows;
      assert.equal(shadows.error, undefined, api + ' shadows');
      assert.equal(shadows.fault, undefined, api + ' shadows raise no GPU error');
      // A picture is what palettev composites for the layer, so no pixel tells the two apart.
      assert.deepEqual(shadows.differing, {}, api + ' a kept picture draws what a new blur draws');
      // Shapes drawn from a picture, pictures made, shapes blurred anew.
      assert.deepEqual(
        shadows.steps,
        {
          first: [0, 0, 6],
          second: [0, 6, 0],
          third: [6, 0, 0],
          'whole pixels away': [6, 0, 0],
          'part of a pixel away': [0, 0, 6],
          'part of a pixel away again': [0, 6, 0],
          // What the target or a clip cuts is the picture of a shape cut there.
          'past the edge': [4, 0, 2],
          'past the edge again': [4, 2, 0],
          'past the edge once more': [6, 0, 0],
          'cut by a clip': [5, 0, 1],
          // Another size, another color and another blur are other shapes.
          changed: [3, 0, 3],
          'changed again': [3, 3, 0],
          // A scene palettev draws in a layer of its own puts the pictures into that layer.
          'in a layer': [6, 0, 0],
          'in a layer elsewhere': [0, 0, 6],
          'in a layer elsewhere again': [0, 6, 0],
          // A surface keeps 32 pictures, and none makes room in the frame that draws it.
          many: [0, 0, 40],
          'many again': [0, 32, 8],
          'many once more': [32, 0, 8],
          // And 4 MiB: fourteen of 238 pixels a side beside the eighteen small ones left.
          large: [0, 0, 16],
          'large again': [0, 14, 2],
          resized: [0, 0, 6],
          'resized again': [0, 6, 0],
          'resized once more': [6, 0, 0],
        },
        api + ' shapes drawn from a picture, pictures made and shapes blurred',
      );
      assert.deepEqual(shadows.staged, [0, 0, 0], api + ' a dropped frame keeps no picture');
      assert.equal(shadows.kept[0], 23, api + ' pictures kept');
      assert.deepEqual(shadows.most.slice(0, 1), [32], api + ' pictures kept at most');
      assert.deepEqual(
        shadows.heavy,
        [32, (18 * 34 * 34 + 14 * 238 * 238) * 5],
        api + ' bytes of pictures kept at most',
      );
      assert.ok(shadows.heavy[1] <= 4 * 1024 * 1024, api + ' pictures stay within 4 MiB');
      assert.equal(shadows.resized[0], 0, api + ' a canvas of another size keeps no picture');
      if (api === 'webgpu') {
        assert.deepEqual(shadows.textures, shadows.kept, api + ' textures of the pictures kept');
        assert.equal(shadows.most[1], 23, api + ' pictures that made room are destroyed');
        assert.equal(shadows.resized[1], 0, api + ' every picture went with the old size');
        assert.deepEqual(shadows.left, [23 + 32 + 14 + 6, 0], api + ' each picture destroyed once');
      }
      {
        const [thumb, knob, clipped, corner, round] = shadows.ink;
        assert.ok(thumb[0] > 140 && thumb[0] < 180, api + ' shadow of the thumb ' + thumb);
        assert.ok(knob[0] > 150 && knob[0] < 190, api + ' shadows of the knob ' + knob);
        assert.ok(
          clipped[0] < 90 && clipped[2] > 130,
          api + ' blurred square in a clip ' + clipped,
        );
        // The square's corner lies on the round corner of the clip, which leaves little of it.
        assert.ok(corner[0] > 150 && corner[0] < 208, api + ' the clip cuts the picture ' + corner);
        assert.ok(round[0] > 150 && round[0] < 175, api + ' blurred circle in a clip ' + round);
      }
      const pictures = result.pictures;
      assert.equal(pictures.error, undefined, api + ' pictures');
      assert.equal(pictures.fault, undefined, api + ' pictures raise no GPU error');
      // Pictures put in place from a texture, textures made, pictures put off their place.
      assert.deepEqual(
        pictures.steps,
        {
          first: [0, 0, 0],
          second: [0, 1, 0],
          third: [1, 0, 0],
          'whole pixels away': [1, 0, 0],
          'part of a pixel away': [1, 0, 1],
          'at rest there': [0, 1, 0],
          'at rest there again': [1, 0, 0],
          'past the edge': [1, 0, 0],
          twice: [2, 0, 0],
          'under a clip and a layer': [2, 0, 0],
          'a curved clip': [1, 0, 0],
          'a curved clip again': [1, 0, 0],
          'a curved clip whole pixels away': [1, 0, 0],
          'a curved clip a part of a pixel away': [1, 0, 0],
          'a curved clip at rest there': [1, 0, 0],
          // Another size is drawn anew, then kept in place of the size before.
          larger: [0, 0, 0],
          'larger again': [0, 1, 0],
          'larger once more': [1, 0, 0],
          'another picture': [0, 0, 0],
          'another picture again': [0, 1, 0],
          'another picture once more': [1, 0, 0],
          'with its paragraph back': [1, 0, 0],
          // Nine of the sixteen fit beside the card, and the others are drawn as before.
          many: [1, 0, 0],
          'many again': [1, 4, 0],
          'many once more': [5, 4, 0],
          'many yet again': [9, 1, 0],
          'many at last': [10, 0, 0],
          few: [3, 0, 0],
          wide: [1, 0, 0],
          'wide again': [1, 0, 0],
          resized: [0, 0, 0],
          'resized again': [0, 1, 0],
          'resized once more': [1, 0, 0],
        },
        api + ' pictures put in place, textures made and pictures put off their place',
      );
      for (const [name, [most, pixels]] of Object.entries(pictures.unlike)) {
        // Half a pixel off, an edge is another pixel; in place, a texture is the same picture
        // rounded to eight bits once more, which a few pixels of 120 000 show by two levels.
        if (name.endsWith('part of a pixel away'))
          assert.ok(pixels > 100, api + ' moved ' + pixels);
        else assert.ok(most <= 2 && pixels <= 40, `${api} ${name} differs by ${most}, ${pixels}`);
      }
      for (const name of ['first', 'larger', 'another picture', 'many', 'resized'])
        assert.deepEqual(pictures.unlike[name], [0, 0], api + ' draws without a texture: ' + name);
      {
        const [ground, clipped, beside] = pictures.ink;
        assert.ok(ground[2] > 240 && ground[0] > 225, api + ' ground of the card ' + ground);
        assert.ok(clipped[2] > 240 && clipped[0] < 110, api + ' blue in the clip ' + clipped);
        assert.deepEqual(beside, [255, 224, 192, 255], api + ' beside the card');
      }
      // Clips put off their place: only the one that moved by a part of a pixel.
      assert.deepEqual(
        Object.values(pictures.clips),
        [0, 0, 0, 1, 0],
        api + ' a curved clip is put whole pixels from where it was',
      );
      assert.equal(pictures.kept[0], 1, api + ' one texture for the picture kept');
      assert.deepEqual(pictures.staged, [0, 0, 0], api + ' a dropped frame keeps no texture');
      assert.equal(pictures.released[0], 0, api + ' a released picture keeps no texture');
      assert.equal(pictures.refused, 'frame-scene', api + ' a picture without its paragraph');
      // 400 by 300 pixels let the textures take 2 400 000 bytes, and three quarters of that
      // once a frame leaves some of them out.
      assert.equal(pictures.most[0], 10, api + ' textures kept at most');
      assert.ok(pictures.most[1] <= 2_400_000, api + ' bytes of textures ' + pictures.most[1]);
      assert.equal(pictures.few[0], 7, api + ' textures kept beside those drawn');
      assert.ok(pictures.few[1] <= 1_800_000, api + ' bytes of textures ' + pictures.few[1]);
      assert.equal(pictures.resized[0], 0, api + ' a canvas of another size keeps no texture');
      // Seen, seen before, put in place, made, off their place, then by why not: one blends
      // with what is under it and one is a single shape.
      assert.deepEqual(
        [...pictures.last.slice(0, 5), ...pictures.last.slice(7)],
        [3, 3, 1, 0, 0, 0, 0, 0, 1, 1, 0],
        api + ' pictures of the last frame',
      );
      if (api === 'webgpu') {
        assert.deepEqual(pictures.textures, pictures.kept, api + ' textures of the pictures kept');
        assert.equal(pictures.released[1], 0, api + ' the texture goes with its picture');
        assert.equal(pictures.resized[1], 0, api + ' every texture went with the old size');
        assert.deepEqual(pictures.left, [14, 0], api + ' each texture destroyed once');
      }
    }
    // Bars apart read one part of the frame: a scene pass fewer for each bar after the first,
    // and the pixels of the frame cut for each.
    const bars = result.bars;
    assert.equal(bars.error, undefined, api + ' bars');
    assert.equal(bars.fault, undefined, api + ' bars raise no GPU error');
    if (!graphite)
      assert.deepEqual(bars.passes, [10, 12], api + ' passes of bars sharing a part, and cut');
    assert.equal(bars.differing, 0, api + ' bars sharing a part draw what the cut frame draws');
    assert.deepEqual(bars.mismatches, [], api + ' bar pixels');
    const [strip, edge] = bars.blurred;
    // Half of the red above the edge stays, under half of its blur with the blue below.
    assert.ok(strip[0] > 200 && strip[0] < 250 && strip[2] > 10 && strip[2] < 60, api + ' strip');
    assert.ok(edge[0] > 60 && edge[0] < 200 && edge[2] > 60 && edge[2] < 200, api + ' bar edge');
    assert.deepEqual(result.partial.mismatches, [], api + ' partial target');
    const { made, kept, ink: blurred, ...held } = result.layerTextures;
    assert.ok(blurred > 500, `${api} ink of blurred shapes: ${blurred}`);
    if (!graphite) {
      // Layers draw into the textures of the frame before and show nothing of it, and a surface
      // lets them go. WebGL2 leaves its textures to the driver.
      assert.deepEqual(
        held,
        { left: 0, afterClose: 0, repeated: 0, stale: 0, fault: undefined },
        api + ' textures of layers',
      );
      assert.deepEqual(made.slice(1), [0, 0], api + ' textures made again');
      assert.equal(made[0] > 0, api === 'webgpu', api + ' textures of the first frame');
      assert.equal(kept, made[0]);
    }
    assert.equal(result.unsupported.stage, 'frame-unsupported');
    assert.deepEqual(result.unsupported.opcodes, [graphite ? 15 : 11]);
    assert.deepEqual(result.unsupported.reasons, [
      graphite
        ? 'backdrop effect written with its WebGL2 program'
        : 'runtime shader without a GPU program',
    ]);
    assert.equal(result.unsupported.afterwards, 'drawn');
    assert.deepEqual(result.sizes, ['frame-size', 'frame-size']);
    const textures = result.textures;
    // No surface takes paragraph pixels: a frame names a layout the surface was given.
    assert.equal(textures.registerParagraph, 'undefined');
    assert.match(textures.first, /^frame-scene: .*paragraph 2 generation 1 is not registered/);
    assert.deepEqual(textures.mismatches, [], api + ' image and paragraph pixels');
    // Skia does not count the glyphs it draws: Graphite tells no number, and not zero.
    assert.deepEqual(
      [textures.drawn.paragraphs, textures.drawn.glyphs],
      [1, graphite ? undefined : 1],
    );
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
    assert.equal(glyphs.outcome[0], graphite ? 2 : 1);
    assert.ok(graphite || glyphs.outcome[1] >= 26, api + ' draws the glyphs twice');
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
    if (!graphite) {
      assert.deepEqual(glyphs.emoji.pictures, [2, true], api + ' emoji pictures');
      assert.ok(glyphs.emoji.glyphs > 2, api + ' emoji and Hebrew glyphs');
    }
    assert.ok(Math.abs(glyphs.rtl.right - 120) < 0.01, api + ' right-to-left line edge');
    assert.ok(glyphs.rtl.ink > 0);
    assert.equal(glyphs.rtl.left, 0, api + ' ink left of a right-to-left line');
    const [outlined, filled] = glyphs.stroke;
    assert.ok(outlined > 0 && outlined < filled, `${api} stroked ${outlined} of ${filled}`);
    assert.deepEqual(glyphs.refused, [
      ['accepted'],
      graphite
        ? ['accepted']
        : ['frame-unsupported', ['paragraph paint with a destructive blend mode']],
    ]);
    const { ink } = glyphs.page;
    assert.ok(ink > 5000 && ink < 80000, `${api} page ink ${ink}`);
    assert.equal(glyphs.textStats.fonts, 4);
    // After frames of more glyphs than a surface keeps, it draws as one that drew nothing else.
    const { checks } = result.atlas;
    assert.equal(result.atlas.fault, undefined, api + ' text of many sizes raises no GPU error');
    assert.ok(result.atlas.frames > 200 && checks.length >= 6, api + ' frames of many sizes');
    // Skia keeps its glyphs itself and tells no size of them: what such frames leave behind
    // is seen in the pixels below alone.
    assert.ok(graphite || result.atlas.renewed >= 1, api + ' glyphs outgrew the atlas of a canvas');
    for (const { frames, ink, differing, most, asked } of checks) {
      // The canvas a surface goes on with submits its frames as the first one did.
      assert.deepEqual(
        asked[0],
        asked[1],
        `${api} after ${frames} frames a surface asks of the queue what a new one does`,
      );
      assert.ok(ink > 2000, `${api} text after ${frames} frames has ink ${ink}`);
      assert.ok(
        most <= 2 && differing < 4000,
        `${api} after ${frames} frames ${differing} values differ from a new surface, by ${most}`,
      );
    }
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
    assert.deepEqual(captured.native, [64 * 44 * 4], api + ' foreground of a native view');
    assert.equal(captured.nativeStatus, 'accepted');
    assert.deepEqual(captured.nativeShown, [], api + ' frame after its native foreground');
    assert.equal(captured.resizedStatus, 'accepted');
    assert.deepEqual(captured.resized, [200, 120], api + ' capture after a resize');
    assert.match(captured.closing, /closed before the capture was read/);
    assert.match(captured.afterClose, /surface of its view, not open/);
    assert.deepEqual(
      captured.held,
      {
        leases: 4,
        returned: 4,
        retained: 4,
        disposed: 4,
        twice: 0,
        ids: 6,
        images: 0,
        bytes: 0,
        codecBytes: 0,
      },
      api + ' capture references go once',
    );
    const life = result.lifetime;
    // A frame may meet the loss before the display hears of it, and nothing else fails.
    for (const failure of life.failures) assert.match(failure, /lost/, api + ' lifetime');
    // The capture every frame draws: read before the loss, drawn and read again after it.
    assert.equal(life.read, '255,0,255,255', api + ' capture read');
    assert.match(life.readAtLoss, /^(255,0,255,255|rejected: .*lost before the capture was read)$/);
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
    // The surface after the loss drew the paragraph from the layout the view still held.
    assert.deepEqual(life.lastText, [0, true], api + ' paragraph after recovery');
    assert.deepEqual(life.text, [1, 1], api + ' lays the paragraph out once');
    assert.equal(life.paragraphSources, 2, api + ' gives each surface the layout once');
  }
  if (!graphite)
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
  console.log(graphite ? 'Graphite surfaces: passed' : 'palettev surfaces: both GPU paths agree');
} finally {
  await browser.close();
  server.close();
}
