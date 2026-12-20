// SPDX-License-Identifier: BSD-3-Clause
// Draws the same Web frames with Vello on the browser's WebGPU and WebGL2 and compares them.
//
//   node Urivf/tests/vello-surfaces.browser.mjs
//
// Needs `npm run build:sdk` first and a GPU that Chromium can use headless. It checks pixels,
// partial targets, refusals before the GPU, and the display's submission lifetime through
// continuous frames, resizes, a device or context loss and closing with frames in flight.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const urivf = path.join(root, 'Urivf');
const { chromium } = createRequire(path.join(root, 'package.json'))('playwright');

function importMap() {
  const imports = {
    '@urivf/skia-web/library': '/Urivf/engine/skia-web/dist/library.js',
    '@urivf/vello-web/loader': '/Urivf/engine/vello-web/dist/loader.js',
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
<script type="module" src="/Urivf/tests/vello-surfaces.page.mjs"></script>`;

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
  const context = await browser.newContext();
  const tab = await context.newPage();
  // A real device loss: the GPU process crashes, as a driver reset would take it down.
  const cdp = await browser.newBrowserCDPSession();
  await tab.exposeFunction('crashGpu', () => cdp.send('Browser.crashGpuProcess'));
  const errors = [];
  tab.on('pageerror', (error) => errors.push(error.message));
  await tab.goto(origin);
  let results;
  for (let attempt = 0; attempt < 600 && !results; attempt++) {
    results = await tab.evaluate(() => window.velloResults);
    if (!results) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(errors, []);
  assert.ok(results, 'the page finished');
  console.log(JSON.stringify(results, (key, value) => (key === 'data' ? undefined : value), 2));
  assert.equal(results.error, undefined, results.error);
  for (const api of ['webgpu', 'webgl2']) {
    const result = results[api];
    assert.deepEqual(result.pixels.mismatches, [], api + ' pixels');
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
      velloBlurs: 0,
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
      velloBlurs: 0,
      shaderPaints: 0,
    });
    const [outer, inner, ramp] = effects.lens.shaded;
    assert.ok(outer[1] > 100 && outer[1] < 235 && outer[0] === 0, api + ' outer blur');
    assert.ok(inner[1] < 80 && inner[0] === 0, api + ' inner blur');
    assert.ok(ramp[0] > 60 && ramp[0] < 200 && ramp[2] > 60 && ramp[2] < 200, api + ' ramp');
    assert.deepEqual(result.partial.mismatches, [], api + ' partial target');
    assert.equal(result.unsupported.stage, 'frame-unsupported');
    assert.deepEqual(result.unsupported.opcodes, [11]);
    assert.deepEqual(result.unsupported.reasons, ['blend mode clear']);
    assert.equal(result.unsupported.afterwards, 'drawn');
    assert.deepEqual(result.sizes, ['frame-size', 'frame-size']);
    const textures = result.textures;
    assert.equal(textures.first, 'frame-rasters', api + ' asks for the paragraph raster');
    assert.deepEqual(
      textures.needs.map(({ id, scale, phase, cells }) => ({ id, scale, phase, cells })),
      [{ id: 2, scale: 2, phase: 0, cells: [] }],
    );
    assert.deepEqual(textures.mismatches, [], api + ' image and paragraph pixels');
    assert.equal(textures.drawn.paragraphs, 1);
    assert.equal(textures.stats.images, 1);
    assert.equal(textures.stats.rasters, 1);
    assert.equal(textures.again, 0, api + ' uploads a kept raster once');
    const life = result.lifetime;
    assert.equal(life.outstanding, 0, api + ' leases outstanding after closing');
    assert.equal(life.returnedTwice, 0);
    // Closing stops the observers before it drains, so only frames in flight then go unseen.
    assert.ok(life.pendingAtClose >= 1, api + ' closes with a frame in flight');
    assert.equal(life.submitted, life.retired + life.pendingAtClose, api + ' retirements');
    assert.equal(life.recovered, 1, api + ' surface recovered');
    assert.equal(life.generation, 2, api + ' second surface');
    assert.ok(life.gpuRetired > 100, api + ' frames completed');
    assert.equal(life.lastColor, 'ok', api + ' draws after recovery');
  }
  assert.ok(results.maxDifference <= 2, 'WebGPU and WebGL2 differ by ' + results.maxDifference);
  console.log('Vello surfaces: both GPU paths agree');
} finally {
  await browser.close();
  server.close();
}
