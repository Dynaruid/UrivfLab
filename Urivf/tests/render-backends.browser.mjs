// SPDX-License-Identifier: BSD-3-Clause
// App start with one renderer supplied, through the SDK's own `openApplication`.
//
//   node Urivf/tests/render-backends.browser.mjs
//
// Needs `npm run build:sdk` first and a GPU that Chromium can use headless.
//
// - A build that supplies the femtovg runtime and no CanvasKit opens a view of shapes on both
//   femtovg profiles, resizes it and opens a second view, while every CanvasKit request is
//   blocked and counted: there must be none. The view decodes an image, captures a picture,
//   reads the capture back and asks a path query, and draws the image and the capture; it
//   lays out Korean and English with the fonts of the build, draws the lines as glyphs, and
//   breaks them again at another width. Each profile draws with the wgpu backend of its own
//   API, and with one API taken from the browser the other profile still opens while the
//   profile that needs it fails at its own stage. What femtovg-draws.mjs says is not drawn yet
//   is laid out and decoded all the same, and a view that draws it stops with the reason.
// - A build that supplies both renderers opens a femtovg view with text and asks nothing of
//   CanvasKit for it, though nothing blocks the request.
// - A build that supplies CanvasKit alone opens the Ganesh profile without one request for
//   femtovg, and refuses a femtovg profile before it reads any manifest.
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
const femtovgRequest = /femtovg/;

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

/**
 * Lays out the page's text at `width` in a view, waits until every line shows white ink
 * inside its box and none beyond the width, and checks the answers of the layout.
 */
async function words({ tab }, name, width, label) {
  const laid = await tab.evaluate(([view, wide]) => window.useText(view, wide), [name, width]);
  assert.equal(laid.unresolved, 0, label + ' finds every glyph in the fonts of the build');
  assert.deepEqual(laid.returned, [], label + ' cursor positions lead back to their graphemes');
  // The first three graphemes are Korean, of one font: one box from the start of the line.
  assert.equal(laid.selection.length, 1, label + ' selection');
  assert.ok(laid.selection[0].x === 0 && laid.selection[0].width > 30);
  for (const { bounds } of laid.lines)
    assert.ok(bounds.width <= width + 0.01, `${label} line of ${bounds.width} in ${width}`);
  const white = (image, view, [left, top, right, bottom]) => {
    let count = 0;
    for (let y = Math.floor(view.y + top); y < view.y + bottom; y++)
      for (let x = Math.floor(view.x + left); x < view.x + right; x++) {
        const at = (y * image.width + x) * 4;
        if (image.data[at] > 200 && image.data[at + 1] > 200 && image.data[at + 2] > 200) count++;
      }
    return count;
  };
  const [x, y] = laid.origin;
  let inked, beyond;
  for (let attempt = 0; attempt < 80; attempt++) {
    const { bounds: view } = await tab.evaluate((id) => window.viewState(id), name);
    const image = PNG.sync.read(await tab.screenshot());
    inked = laid.lines.map(({ bounds }) =>
      white(image, view, [
        x + bounds.x,
        y + bounds.y,
        x + bounds.x + bounds.width,
        y + bounds.y + bounds.height,
      ]),
    );
    const last = laid.lines.at(-1).bounds;
    // Right of the width and under the last line, short of the square in the corner.
    beyond =
      white(image, view, [x + width + 8, y, view.width - 60, y + last.y + last.height]) +
      white(image, view, [0, y + last.y + last.height + 8, view.width - 60, view.height]);
    if (inked.every((count) => count > 20) && beyond === 0) return laid;
    await delay(100);
  }
  assert.fail(`${label} draws its lines: ink ${inked}, beyond ${beyond}`);
}

/** Waits until `view` stops for something the renderer does not draw, and checks its report. */
async function stops(page, name, label, reasons) {
  let view;
  for (let attempt = 0; attempt < 80; attempt++) {
    view = await state(page, name);
    if (view.errors.length) break;
    await delay(100);
  }
  assert.match(JSON.stringify(view.errors), /is not drawn yet/, label + ' says why it stops');
  assert.deepEqual(view.rendering.unsupportedReasons, reasons, label);
  assert.equal(view.rendering.unsupportedCommands, reasons.length, label);
}

/** The surface description of each profile names the wgpu backend that draws it. */
const wgpuBackend = { 'femtovg-webgpu': /^wgpu BrowserWebGpu /, 'femtovg-webgl2': /^wgpu Gl / };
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
  for (const profile of ['femtovg-webgpu', 'femtovg-webgl2']) {
    const page = await openPage(browser, 'femtovg', canvasKitRequest);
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
    // Every service is femtovg's own: a build without CanvasKit lacks none.
    assert.deepEqual(first.rendering.borrowedServices, []);
    assert.deepEqual(first.rendering.unavailableServices, []);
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

    // Text, images and path queries are femtovg's own. None of it asks anything of CanvasKit.
    const services = await tab.evaluate(() => window.requestServices('second'));
    assert.deepEqual(services.text, { ok: true }, profile + ' text');
    assert.deepEqual(services.image, { ok: true }, profile + ' image');
    assert.deepEqual(services.path, { ok: true }, profile + ' path query');
    await tab.evaluate(() => window.resizeView('second', 240, 180));
    await drawn(page, 'second', profile + ' after its services were asked');

    // An image from a file, captures of a picture, their bytes and a path query, then a frame
    // that draws the image and a capture.
    if (femtovgDraws.effects) {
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
    }
    // Korean and English in one line, then the same text broken at a narrower width.
    if (femtovgDraws.text) {
      const wide = await words(page, 'first', 300, profile);
      assert.equal(wide.lines.length, 1, profile + ' one line');
      const narrow = await words(page, 'first', 90, profile + ' narrow');
      assert.ok(narrow.lines.length > 1, profile + ' breaks at a narrower width');
      const written = await state(page, 'first');
      assert.ok(written.rendering.glyphs > 0 && written.rendering.paragraphRequests > 0);
      assert.deepEqual(written.rendering.failures, [], profile + ' after text');
      assert.equal(written.rendering.unsupportedCommands, 0);
    } else {
      const laid = await tab.evaluate(() => window.useText('first', 300));
      assert.equal(laid.lines.length, 1, profile + ' lays the text out');
      assert.equal(laid.unresolved, 0);
      await stops(page, 'first', profile + ' with text', ['text']);
      // The view beside it draws on.
      await tab.evaluate(() => window.resizeView('second', 200, 150));
      await drawn(page, 'second', profile + ' beside a view that stopped');
    }

    await tab.evaluate(() => window.closeViews());
    assert.deepEqual(page.blocked, [], profile + ' asks nothing of CanvasKit');
    assert.deepEqual(
      page.requests.filter((url) => canvasKitRequest.test(url)),
      [],
    );
    assert.ok(
      page.requests.some((url) => url.endsWith('/femtovg/backend.js')) &&
        page.requests.some((url) => url.endsWith('/runtime/femtovg-web.wasm')),
      'the femtovg backend and runtime were fetched',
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
    ['WebGPU', 'femtovg-webgl2', 'femtovg-webgpu', 'webgpu-unavailable'],
    ['WebGL2', 'femtovg-webgpu', 'femtovg-webgl2', 'webgl2-context'],
  ]) {
    const page = await openPage(browser, 'femtovg', canvasKitRequest, without[missing]);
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

  // A build that supplies both renderers: a femtovg view takes nothing from CanvasKit, with
  // nothing in its way.
  for (const profile of ['femtovg-webgpu', 'femtovg-webgl2']) {
    const page = await openPage(browser, 'both');
    const { tab } = page;
    assert.deepEqual(
      await tab.evaluate((id) => window.openView('first', 300, 200, id), profile),
      {},
      profile + ' opens beside CanvasKit',
    );
    await drawn(page, 'first', profile + ' beside CanvasKit');
    const laid = femtovgDraws.text
      ? await words(page, 'first', 300, profile + ' beside CanvasKit')
      : undefined;
    const first = await state(page, 'first');
    assert.equal(first.rendering.profile, profile);
    assert.deepEqual(first.rendering.borrowedServices, []);
    assert.deepEqual(first.rendering.unavailableServices, []);
    assert.deepEqual(first.rendering.failures, []);
    if (laid) assert.ok(first.rendering.glyphs > 0);
    await tab.evaluate(() => window.closeViews());
    const asked = page.requests.filter((url) => canvasKitRequest.test(url));
    assert.deepEqual(asked, [], profile + ' asks nothing of the CanvasKit its build supplies');
    assert.deepEqual(page.errors, [], profile);
    console.log(profile, 'beside CanvasKit:', {
      ...(laid ? { lines: laid.lines.length } : {}),
      glyphs: first.rendering.glyphs,
      canvasKitRequests: asked.length,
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
    const refused = await tab.evaluate(() =>
      window.openView('femtovg', 200, 150, 'femtovg-webgpu'),
    );
    assert.equal(refused.error.name, 'WebRenderProfileError');
    assert.equal(refused.error.stage, 'selection');
    assert.match(refused.error.message, /does not supply its runtime files/);
    assert.deepEqual(page.requests.slice(before), []);

    await tab.evaluate(() => window.closeViews());
    assert.deepEqual(
      page.requests.filter((url) => femtovgRequest.test(url)),
      [],
      'a Ganesh build asks nothing of femtovg',
    );
    assert.deepEqual(page.errors, []);
    console.log('ganesh-webgl2 without femtovg:', {
      gpu: first.rendering.gpu,
      femtovgRequests: 0,
      fetched: page.requests.length,
    });
    await tab.close();
  }
  leftOut('render backends', {
    'an image and a capture in a view': 'effects',
    'the ink of a paragraph': 'text',
  });
  console.log('Render backends: each build starts with its own renderer alone');
} finally {
  await browser.close();
  server.close();
}
