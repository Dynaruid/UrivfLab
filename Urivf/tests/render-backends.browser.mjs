// SPDX-License-Identifier: BSD-3-Clause
// App start with one renderer supplied, through the SDK's own `openApplication`.
//
//   node Urivf/tests/render-backends.browser.mjs
//
// Needs `npm run build:sdk` first and a GPU that Chromium can use headless.
//
// - A build that supplies the Vello runtime and no CanvasKit opens a view of shapes on both
//   Vello profiles, resizes it and opens a second view, while every CanvasKit request is
//   blocked and counted: there must be none. Without a font the view decodes an image, captures
//   a picture, reads the capture back and asks a path query, and draws the image and the
//   capture; asking it for text fails with the name of the service. Each profile draws with
//   the wgpu backend of its own API, and with one API taken from the browser the other profile
//   still opens while the profile that needs it fails at its own stage.
// - A build that supplies CanvasKit alone opens the Ganesh profile without one request for
//   Vello, and refuses a Vello profile before it reads any manifest.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const urivf = path.join(root, 'Urivf');
const load = createRequire(path.join(root, 'package.json'));
const { chromium } = load('playwright');
const { PNG } = load('playwright-core/lib/utilsBundle');

function importMap() {
  const imports = {
    '@urivf/skia-web/library': '/Urivf/engine/skia-web/dist/library.js',
    '@urivf/vello-web/loader': '/Urivf/engine/vello-web/dist/loader.js',
    '@noble/hashes/': '/node_modules/@noble/hashes/',
    // App start imports React for `registerApplication` only, which this page never calls.
    react: '/stub/react.js',
    'react-dom/client': '/stub/react-dom-client.js',
  };
  const { exports } = JSON.parse(fs.readFileSync(path.join(urivf, 'package.json'), 'utf8'));
  for (const [key, value] of Object.entries(exports))
    if (typeof value === 'string' && value.endsWith('.js'))
      imports['@urivf/core' + key.slice(1)] = '/Urivf/' + value.slice(2);
  return { imports };
}

// CanvasKit as a build serves it: the manifest of `@urivf/skia-web` next to the pinned files.
const skiaManifest = path.join(urivf, 'engine/skia-web/native-manifest.json');
const canvasKitBin = path.join(
  path.dirname(createRequire(skiaManifest).resolve('canvaskit-wasm/package.json')),
  'bin',
);
const stubs = {
  '/stub/react.js': 'export const createElement = () => null; export default {};',
  '/stub/react-dom-client.js': 'export const createRoot = () => ({ render() {}, unmount() {} });',
};
const types = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
};
const html = `<!doctype html><meta charset="utf-8">
<style>html,body{margin:0;background:#fff}</style>
<script type="importmap">${JSON.stringify(importMap())}</script>
<script type="module" src="/Urivf/tests/render-backends.page.mjs"></script>`;

const server = http.createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (pathname === '/favicon.ico') return response.writeHead(204).end();
  if (pathname === '/') {
    response.writeHead(200, { 'content-type': 'text/html' });
    return response.end(html);
  }
  if (stubs[pathname]) {
    response.writeHead(200, { 'content-type': 'text/javascript' });
    return response.end(stubs[pathname]);
  }
  const file = pathname.startsWith('/canvaskit/')
    ? pathname === '/canvaskit/native-manifest.json'
      ? skiaManifest
      : path.join(canvasKitBin, path.basename(pathname))
    : path.join(root, decodeURIComponent(pathname));
  if (
    !(file.startsWith(root + path.sep) || file.startsWith(canvasKitBin + path.sep)) ||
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

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const colors = { ground: [16, 32, 64], first: [255, 0, 0], last: [0, 255, 0] };
const canvasKitRequest = /canvaskit|native-manifest|skia-web|\/browser\/ganesh\/|borrowed/;
const velloRequest = /vello/;

/** A page of one build, with every request it makes recorded. */
async function openPage(browser, build, blocked, init) {
  const tab = await browser.newPage({ viewport: { width: 700, height: 600 } });
  if (init) await tab.addInitScript(init);
  const state = { tab, requests: [], blocked: [], errors: [] };
  tab.on('request', (request) => state.requests.push(new URL(request.url()).pathname));
  tab.on('pageerror', (error) => state.errors.push(error.message));
  tab.on('console', (message) => {
    if (message.type() === 'error')
      state.errors.push(message.text() + ' ' + (message.location().url ?? ''));
  });
  if (blocked)
    await tab.route(blocked, (route) => {
      state.blocked.push(new URL(route.request().url()).pathname);
      return route.abort();
    });
  await tab.goto(origin + '?build=' + build);
  for (let attempt = 0; attempt < 100 && !(await tab.evaluate(() => window.pageReady)); attempt++)
    await delay(100);
  assert.deepEqual(state.errors, [], build + ' page loads');
  return state;
}

/** Waits until the view shows its shapes where its present size puts them. */
async function drawn({ tab }, name, label) {
  let found;
  for (let attempt = 0; attempt < 80; attempt++) {
    const { bounds } = await tab.evaluate((view) => window.viewState(view), name);
    const image = PNG.sync.read(await tab.screenshot());
    const pixel = (x, y) => {
      const at = (Math.round(bounds.y + y) * image.width + Math.round(bounds.x + x)) * 4;
      return Array.from(image.data.subarray(at, at + 3));
    };
    found = {
      ground: pixel(bounds.width / 2, 5),
      first: pixel(30, 30),
      last: pixel(bounds.width - 30, bounds.height - 30),
    };
    if (JSON.stringify(found) === JSON.stringify(colors)) return;
    await delay(100);
  }
  assert.deepEqual(found, colors, label + ' draws its shapes');
}

const state = ({ tab }, name) => tab.evaluate((view) => window.viewState(view), name);

/** The surface description of each profile names the wgpu backend that draws it. */
const wgpuBackend = { 'vello-webgpu': /^wgpu BrowserWebGpu /, 'vello-webgl2': /^wgpu Gl / };
/** A browser without one of the two APIs. */
const without = {
  WebGPU: () => {
    delete Navigator.prototype.gpu;
  },
  WebGL2: () => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      return type === 'webgl2' ? null : getContext.call(this, type, ...rest);
    };
  },
};

const browser = await chromium.launch({
  channel: 'chromium',
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  // A build that supplies no CanvasKit.
  for (const profile of ['vello-webgpu', 'vello-webgl2']) {
    const page = await openPage(browser, 'vello', canvasKitRequest);
    const { tab } = page;
    assert.deepEqual(
      await tab.evaluate((id) => window.openView('first', 300, 200, id), profile),
      {},
      profile + ' opens without CanvasKit',
    );
    await drawn(page, 'first', profile);
    const first = await state(page, 'first');
    assert.equal(first.rendering.profile, profile);
    assert.equal(first.rendering.path, 'direct');
    assert.equal(first.canvas.urivfRenderProfile, profile);
    assert.match(first.rendering.gpu, wgpuBackend[profile], profile + ' draws with its own API');
    assert.deepEqual(first.rendering.borrowedServices, []);
    // Text and fonts are all a build without CanvasKit lacks.
    assert.deepEqual(first.rendering.unavailableServices, ['text-fonts']);
    assert.ok(first.rendering.gpuRetired > 0 && first.rendering.drawnCommands === 3);

    await tab.evaluate(() => window.resizeView('first', 420, 260));
    await drawn(page, 'first', profile + ' resized');
    await tab.evaluate((id) => window.openView('second', 200, 150, id), profile);
    await drawn(page, 'second', profile + ' second view');
    await drawn(page, 'first', profile + ' beside a second view');
    for (const name of ['first', 'second']) {
      const view = await state(page, name);
      assert.deepEqual(view.rendering.failures, [], profile + ' ' + name);
      assert.deepEqual(view.errors, []);
      assert.equal(view.rendering.unsupportedCommands, 0);
    }

    // Text fails with the name of its service; images and path queries are Vello's own. None
    // of it asks anything of CanvasKit.
    const services = await tab.evaluate(() => window.requestServices('second'));
    assert.equal(services.text.name, 'WebBackendServiceError', profile + ' text');
    assert.equal(services.text.service, 'text-fonts');
    assert.equal(services.text.profile, profile);
    assert.match(services.text.message, new RegExp(`${profile} has no text-fonts service`));
    assert.deepEqual(services.image, { ok: true }, profile + ' image');
    assert.deepEqual(services.path, { ok: true }, profile + ' path query');
    // The view goes on drawing after the refusal.
    await tab.evaluate(() => window.resizeView('second', 240, 180));
    await drawn(page, 'second', profile + ' after a refused service');

    // Without a font: an image from a file, captures of a picture, their bytes and a path
    // query, then a frame that draws the image and a capture.
    const used = await tab.evaluate(() => window.useResources('first'));
    const blue = [0, 0, 255, 255],
      halfWhite = [128, 128, 128, 128];
    assert.deepEqual(used.image, [8, 6, halfWhite], profile + ' decoded image');
    assert.deepEqual(used.capture, [40, 50, 40 * 50 * 4], profile + ' capture');
    // Premultiplied rows, top first: blue, half white, the image's red and its half white.
    assert.deepEqual(used.pixels, [blue, halfWhite, [255, 0, 0, 255], halfWhite]);
    assert.deepEqual(used.png, [40, 50, [80, 78, 71]], profile + ' capture as PNG');
    assert.deepEqual(used.path, [true, false], profile + ' path query');
    await drawn(page, 'first', profile + ' with an image and a capture');
    {
      const { bounds } = await state(page, 'first');
      let found;
      for (let attempt = 0; attempt < 80; attempt++) {
        const image = PNG.sync.read(await tab.screenshot());
        const pixel = (x, y) => {
          const at = (Math.round(bounds.y + y) * image.width + Math.round(bounds.x + x)) * 4;
          return Array.from(image.data.subarray(at, at + 3));
        };
        // The capture at (70, 10): blue, then half white over the ground, then the image.
        found = [pixel(75, 15), pixel(100, 15), pixel(75, 35), pixel(125, 15), pixel(150, 15)];
        if (JSON.stringify(found[0]) === JSON.stringify([0, 0, 255])) break;
        await delay(100);
      }
      const near = (actual, expected, what) =>
        assert.ok(
          actual.every((value, index) => Math.abs(value - expected[index]) <= 2),
          `${profile} ${what}: ${actual} is not ${expected}`,
        );
      near(found[0], [0, 0, 255], 'capture');
      near(found[1], [136, 144, 160], 'capture with alpha over the view');
      near(found[2], [255, 0, 0], 'image inside the capture');
      near(found[3], [255, 0, 0], 'decoded image');
      near(found[4], [0, 255, 0], 'decoded image, second quarter');
    }
    const after = await state(page, 'first');
    assert.deepEqual(after.rendering.failures, [], profile + ' after images and captures');
    assert.deepEqual(after.errors, []);
    assert.equal(after.rendering.unsupportedCommands, 0);

    await tab.evaluate(() => window.closeViews());
    assert.deepEqual(page.blocked, [], profile + ' asks nothing of CanvasKit');
    assert.deepEqual(
      page.requests.filter((url) => canvasKitRequest.test(url)),
      [],
    );
    assert.ok(
      page.requests.some((url) => url.endsWith('/vello/backend.js')) &&
        page.requests.some((url) => url.endsWith('/runtime/vello-web.wasm')),
      'the Vello backend and runtime were fetched',
    );
    assert.deepEqual(page.errors, [], profile);
    console.log(profile, 'without CanvasKit:', {
      gpu: first.rendering.gpu,
      views: 2,
      canvasKitRequests: page.blocked.length,
    });
    await tab.close();
  }

  // The same build in a browser that lacks one API. The profile of the other API opens, and
  // the profile that needs the missing one fails there: it never draws with the API left.
  for (const [missing, opens, fails, stage] of [
    ['WebGPU', 'vello-webgl2', 'vello-webgpu', 'webgpu-unavailable'],
    ['WebGL2', 'vello-webgpu', 'vello-webgl2', 'webgl2-context'],
  ]) {
    const page = await openPage(browser, 'vello', canvasKitRequest, without[missing]);
    const { tab } = page;
    assert.deepEqual(
      await tab.evaluate((id) => window.openView('first', 300, 200, id), opens),
      {},
      opens + ' opens without ' + missing,
    );
    await drawn(page, 'first', opens + ' without ' + missing);
    const first = await state(page, 'first');
    assert.equal(first.rendering.profile, opens);
    assert.match(first.rendering.gpu, wgpuBackend[opens]);
    assert.deepEqual(first.rendering.failures, []);
    const refused = await tab.evaluate((id) => window.openView('second', 200, 150, id), fails);
    assert.equal(refused.error?.name, 'WebRenderProfileError');
    assert.equal(refused.error.stage, stage, fails + ' without ' + missing);
    assert.equal(refused.error.profile, fails);
    // The refusal leaves the view that opened as it was.
    await tab.evaluate(() => window.resizeView('first', 420, 260));
    await drawn(page, 'first', opens + ' after the refusal');
    assert.equal((await state(page, 'first')).rendering.profile, opens);
    await tab.evaluate(() => window.closeViews());
    assert.deepEqual(page.blocked, []);
    console.log(opens, 'without ' + missing + ':', {
      gpu: first.rendering.gpu,
      refused: fails + ' at ' + refused.error.stage,
    });
    await tab.close();
  }

  // A build that supplies CanvasKit alone.
  {
    const page = await openPage(browser, 'ganesh');
    const { tab } = page;
    assert.deepEqual(await tab.evaluate(() => window.openView('first', 300, 200)), {});
    await drawn(page, 'first', 'ganesh-webgl2');
    const first = await state(page, 'first');
    assert.equal(first.rendering.profile, 'ganesh-webgl2');
    assert.equal(first.rendering.path, 'direct');
    assert.deepEqual(first.rendering.borrowedServices, []);
    assert.deepEqual(first.rendering.unavailableServices, []);
    assert.deepEqual(first.rendering.failures, []);
    await tab.evaluate(() => window.resizeView('first', 420, 260));
    await drawn(page, 'first', 'ganesh-webgl2 resized');
    // Its services are CanvasKit's own.
    const services = await tab.evaluate(() => window.requestServices('first'));
    assert.deepEqual(services.path, { ok: true });
    assert.deepEqual(services.image, { ok: true });

    // A profile the build does not supply is refused before any manifest is read.
    const before = page.requests.length;
    const refused = await tab.evaluate(() => window.openView('vello', 200, 150, 'vello-webgpu'));
    assert.equal(refused.error.name, 'WebRenderProfileError');
    assert.equal(refused.error.stage, 'selection');
    assert.match(refused.error.message, /does not supply its runtime files/);
    assert.deepEqual(page.requests.slice(before), []);

    await tab.evaluate(() => window.closeViews());
    assert.deepEqual(
      page.requests.filter((url) => velloRequest.test(url)),
      [],
      'a Ganesh build asks nothing of Vello',
    );
    assert.deepEqual(page.errors, []);
    console.log('ganesh-webgl2 without Vello:', {
      gpu: first.rendering.gpu,
      velloRequests: 0,
      fetched: page.requests.length,
    });
    await tab.close();
  }
  console.log('Render backends: each build starts with its own renderer alone');
} finally {
  await browser.close();
  server.close();
}
