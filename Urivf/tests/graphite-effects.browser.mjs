// SPDX-License-Identifier: BSD-3-Clause
// Draws one scene of effects with Skia Graphite, written in SkSL, in WGSL and in both, and
// compares the canvases with each other and with the colors the scene must show.
//
//   node Urivf/tests/graphite-effects.browser.mjs [--verbose]
//
// Needs `npm run build:sdk` and `npm run build --workspace @urivf/graphite-web` first, and a GPU
// that Chromium can use headless. It checks a layer filter, a backdrop filter and a shader paint
// upright and then turned, clipped and inside layers of the other kind; the same inside a
// picture and in a region drawn at once; that a frame the surface refuses leaves the canvas as
// it was and nothing to present; and that what only the device finds wrong with a program is
// told by `takeFault` after the frame, apart from what is checked when a program is registered.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { effectRequests } from './effects/compile.ts';

const root = path.resolve(import.meta.dirname, '../..');
const urivf = path.join(root, 'Urivf');
const { chromium } = createRequire(path.join(root, 'package.json'))('playwright');
const verbose = process.argv.includes('--verbose');

function importMap() {
  const imports = {
    '@urivf/graphite-web/loader': '/Urivf/engine/graphite-web/dist/loader.js',
    '@noble/hashes/': '/node_modules/@noble/hashes/',
  };
  const { exports } = JSON.parse(fs.readFileSync(path.join(urivf, 'package.json'), 'utf8'));
  for (const [key, value] of Object.entries(exports))
    if (typeof value === 'string' && value.endsWith('.js'))
      imports['@urivf/core' + key.slice(1)] = '/Urivf/' + value.slice(2);
  return { imports };
}

const types = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
};
const page = `<!doctype html><meta charset="utf-8">
<script type="importmap">${JSON.stringify(importMap())}</script>
<script type="module" src="/Urivf/tests/graphite-effects.page.mjs"></script>`;

const requested = [];
const serveEffect = await effectRequests();
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/favicon.ico') return response.writeHead(204).end();
  if (url.pathname === '/') {
    response.writeHead(200, { 'content-type': 'text/html' });
    return response.end(page);
  }
  requested.push(url.pathname);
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

const browser = await chromium.launch({
  channel: 'chromium',
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const context = await browser.newContext({
    viewport: { width: 800, height: 600 },
    deviceScaleFactor: 1,
  });
  const tab = await context.newPage();
  const errors = [];
  tab.on('pageerror', (error) => errors.push(error.stack ?? error.message));
  await tab.goto(`http://localhost:${server.address().port}/`);
  let results;
  for (let attempt = 0; attempt < 1200 && !results; attempt++) {
    results = await tab.evaluate(() => window.effectResults);
    if (!results) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!results)
    assert.fail(
      'the page did not finish; its last step was ' + (await tab.evaluate(() => window.effectStep)),
    );
  if (verbose) console.log(JSON.stringify(results, null, 2));
  assert.equal(results.error, undefined, results.error);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    requested.filter((name) => /palettev|skia-web|canvaskit/i.test(name)),
    [],
    'a Graphite page asks for no other renderer',
  );

  // ---- Each scene shows its colors in every writing, and the writings show the same.
  /**
   * The furthest an edge of a scene lies from where the SkSL writing draws it, in pixels: of
   * the edges a filter draws of its input, and of the steps the paint of the quadrants makes.
   */
  const moved = (name) => {
    const reference = results.scenes[name.split(' ')[0] + ' sksl'].edges;
    const most = { filtered: 0, made: 0 };
    for (const [edge, place] of Object.entries(results.scenes[name].edges)) {
      assert.notEqual(place, null, `${name}: no edge found at ${edge}`);
      assert.notEqual(reference[edge], null, `SkSL: no edge found at ${edge}`);
      const kind = edge.startsWith('quadrants') ? 'made' : 'filtered';
      most[kind] = Math.max(most[kind], Math.round(Math.abs(place - reference[edge]) * 100) / 100);
    }
    return most;
  };
  const table = {};
  for (const [name, scene] of Object.entries(results.scenes)) {
    const { effects, against } = scene;
    table[name] = {
      passes: scene.passes,
      SkSL: effects.builtins,
      'WGSL, floats': effects.counterparts,
      'WGSL, bytes': effects.appPrograms,
      'shader paints': effects.shaderPaints,
      'differing from SkSL': against?.differing ?? '',
      'inside a shape': against?.inside ?? '',
      'edges moved': against ? moved(name).filtered : '',
      'steps moved': against ? moved(name).made : '',
    };
    assert.deepEqual(scene.misplaced, [], name + ' shows its colors');
  }
  console.log('Graphite, one scene of effects in each writing:');
  console.table(table);
  for (const [name, scene] of Object.entries(results.scenes)) {
    const { effects, against } = scene;
    const [sceneName, flavor] = name.split(' ');
    // The effects of the scene, by the kind that ran each.
    const filters = sceneName === 'upright' ? 2 : 3;
    const expected = {
      sksl: [filters, 0, 0],
      wgsl: [0, filters, 0],
      bytes: [0, 0, filters],
      mixed: [1, sceneName === 'upright' ? 0 : 1, 1],
      crossed: [filters - 1, 1, 0],
    }[flavor];
    assert.deepEqual(
      [effects.builtins, effects.counterparts, effects.appPrograms],
      expected,
      name + ' runs each effect as it is written',
    );
    assert.equal(effects.shaderPaints, 1, name);
    assert.equal(effects.backdrops, 1, name);
    assert.equal(effects.isolatedLayers, filters - 1, name + ' layers with an effect');
    // A filter of WGSL is a copy of its input and a pass over it; a paint is one pass.
    const programs = effects.counterparts + effects.appPrograms;
    const painted = flavor === 'sksl' || flavor === 'crossed' ? 0 : 1;
    assert.equal(scene.passes, 2 * programs + painted, name + ' passes');
    if (!against) continue;
    // On the pixels of the target a pass reads and writes what Skia's own shader does.
    if (sceneName === 'upright')
      assert.equal(
        against.differing,
        0,
        `${name} differs from SkSL in ${against.differing} pixels`,
      );
    // Turned, a pass of floats runs along the axes of the effect and is drawn turned again:
    // the edges of the shapes are sampled once more. No shape changes inside, and no edge
    // lies elsewhere.
    assert.equal(against.inside, 0, `${name} differs from SkSL inside the shapes of the scene`);
    const { filtered, made } = moved(name);
    assert.ok(filtered <= 0.25, `${name} draws an edge ${filtered} pixels from SkSL's`);
    // The paint itself makes a step from one color to another, which each writing puts at
    // the middle of a pixel of the grid it runs on: half a pixel of each from where it lies.
    assert.ok(made <= 1, `${name} draws a step of the quadrants ${made} pixels from SkSL's`);
  }
  for (const name of ['upright mixed', 'turned mixed'])
    assert.equal(results.scenes[name].again, 0, name + ' is the same canvas when drawn again');
  assert.equal(results.fault, undefined, 'the scenes raise no GPU error');

  // ---- Inside a picture and in a region drawn at once.
  assert.deepEqual(results.picture.misplaced, [], 'a picture of the turned scene');
  assert.equal(results.picture.against.differing, 0, 'a picture draws what its commands draw');
  assert.deepEqual(
    [
      results.picture.effects.builtins,
      results.picture.effects.counterparts,
      results.picture.effects.appPrograms,
    ],
    [1, 1, 1],
    'the effects of a picture are counted in its frame',
  );
  assert.deepEqual(results.drawnNow, [], 'a region drawn at once');

  // ---- Refused frames.
  assert.deepEqual(results.refusedOver, []);
  const refused = {
    'an effect of WebGL2 alone': ['frame-unsupported', /backdrop effect without WGSL/],
    'a shader of WGSL in the paint of a layer': [
      'frame-unsupported',
      /WGSL shader in the paint of a layer/,
    ],
    'a shader of WGSL in the paint of a text': [
      'frame-unsupported',
      /runtime shader without SkSL in the paint of a text/,
    ],
    'SkSL given fewer floats than it takes': ['frame-scene', /expects 5 float values, received 2/],
    'SkSL that does not compile': ['frame-scene', /nothing/],
    'a program given the floats of another': [
      'frame-scene',
      /effect program \d+: effect uniforms do not match the program/,
    ],
    'a program the surface was not given': ['frame-scene', /effect program 250 is not registered/],
    'an image the surface was not given': [
      'frame-scene',
      /image 77 generation 1 is not registered/,
    ],
    'a picture the surface was not given': [
      'frame-scene',
      /picture 78 generation 1 is not registered/,
    ],
  };
  assert.deepEqual(Object.keys(results.refused), Object.keys(refused));
  for (const [name, [stage, message]] of Object.entries(refused)) {
    const found = results.refused[name];
    assert.equal(found.stage, stage, `${name}: ${found.message}`);
    assert.match(found.message, message, name);
    assert.equal(found.present, 'frame-scene', name + ' leaves nothing to present');
    assert.equal(found.canvas, 0, name + ' leaves the canvas as it was');
  }
  assert.equal(results.refusedFault, undefined, 'a refused frame reaches no GPU');
  assert.deepEqual(results.afterRefusals, [], 'the frame after refused ones');

  // ---- What the device finds.
  const { faults } = results;
  assert.equal(faults.checked, 'program-invalid', 'a missing entry point is found at once');
  assert.equal(faults.checkedFault, undefined, 'what is found at once is no fault of the GPU');
  assert.equal(faults.changed, true);
  assert.equal(faults.staged, 'accepted', 'a program only the device refuses is staged');
  assert.equal(faults.before, undefined, 'the device has not answered in the task of the frame');
  assert.equal(typeof faults.fault, 'string', 'the device tells of the WGSL afterwards');
  assert.ok(faults.fault.length > 0);
  assert.equal(faults.faultAgain, undefined, 'a fault is taken once');
  assert.equal(faults.lost, undefined, 'the surface is not lost by it');
  assert.deepEqual(faults.afterwards, [], 'the surface draws after the fault');
  assert.equal(faults.afterwardsFault, undefined);
  console.log('the device, of a program it does not compile:', faults.fault.split('\n')[0]);
  console.log('Graphite effects: passed');
} finally {
  await browser.close();
  server.close();
}
