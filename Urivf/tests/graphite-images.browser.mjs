// SPDX-License-Identifier: BSD-3-Clause
// Draws decoded images, an animation, a picture and a capture of a capture with Skia Graphite
// and compares the canvas with the rows the view's store holds.
//
//   node Urivf/tests/graphite-images.browser.mjs [--verbose]
//
// Needs `npm run build:sdk` and `npm run build --workspace @urivf/graphite-web` first, and a GPU
// that Chromium can use headless. It checks that the store decodes before any device, that an
// image no frame draws is not uploaded and one drawn again is not uploaded again, that a capture
// inside a capture is drawn without reading the GPU, what a surface refuses of pictures, that a
// read ends when its surface closes, and that the frame is the same on the device that follows a
// loss.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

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

const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const page = `<!doctype html><meta charset="utf-8">
<script type="importmap">${JSON.stringify(importMap())}</script>
<script type="module" src="/Urivf/tests/graphite-images.page.mjs"></script>`;

const requested = [];
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/favicon.ico') return response.writeHead(204).end();
  if (url.pathname === '/') {
    response.writeHead(200, { 'content-type': 'text/html' });
    return response.end(page);
  }
  requested.push(url.pathname);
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
  // A real device loss: the GPU process crashes, as a driver reset would take it down.
  const cdp = await browser.newBrowserCDPSession();
  await tab.exposeFunction('crashGpu', () => cdp.send('Browser.crashGpuProcess'));
  const errors = [];
  tab.on('pageerror', (error) => errors.push(error.stack ?? error.message));
  await tab.goto(`http://localhost:${server.address().port}/`);
  let results;
  for (let attempt = 0; attempt < 1200 && !results; attempt++) {
    results = await tab.evaluate(() => window.imageResults);
    if (!results) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!results)
    assert.fail(
      'the page did not finish; its last step was ' + (await tab.evaluate(() => window.imageStep)),
    );
  if (verbose) console.log(JSON.stringify(results, null, 2));
  assert.equal(results.error, undefined, results.error);
  assert.deepEqual(errors, []);

  // The page starts Graphite alone: nothing of the palettev renderer or of CanvasKit is asked for.
  assert.deepEqual(
    requested.filter((name) => /palettev|skia-web|canvaskit/i.test(name)),
    [],
    'a Graphite page asks for no other renderer',
  );
  assert.ok(requested.includes('/Urivf/engine/graphite-web/runtime/image-codec.wasm'));

  const { store, first, again, read, keptByPicture, limits, closedWhileReading, loss } = results;
  // ---- The store decodes with no device: an 8 by 6 still and three frames of an animation.
  assert.deepEqual(store.sizes, { still: { width: 8, height: 6 }, frame: { width: 8, height: 6 } });
  assert.deepEqual(store.animation, [3, 2, [100, 200, 300]]);
  // The still has opaque pixels and pixels that are half transparent.
  assert.deepEqual(store.alphas, [128, 255]);
  assert.equal(store.framesDiffer, true);
  assert.deepEqual(store.stats, { images: 6, bytes: 5 * 8 * 6 * 4 + 16 });
  assert.equal(store.devices, 0, 'decoding opens no device');

  // ---- What the canvas shows is what the store holds: premultiplied, pixel for pixel.
  const exact = 1;
  const within = (blocks, what) => {
    for (const [name, difference] of Object.entries(blocks))
      for (const value of [difference].flat())
        assert.ok(value <= exact, `${what}, ${name}: ${value} from the rows of the store`);
  };
  within(first.blocks, 'first frame');
  assert.deepEqual(first.transparent, [0, 0, 0, 0]);
  assert.deepEqual(first.marker, [0, 255, 0, 255]);
  assert.deepEqual(first.star, [
    [32, 96, 224, 255],
    [0, 0, 0, 0],
  ]);
  // The capture of the capture, drawn from its texture: red, half blue, and both turned.
  const red = [255, 0, 0, 255],
    halfBlue = [0, 0, 128, 128];
  assert.deepEqual(first.capture, [red, halfBlue, red, halfBlue, [0, 0, 0, 0]]);
  assert.equal(first.cpuReads, 0, 'a capture in a capture is drawn without reading the GPU');
  // Four images were drawn, and four were uploaded: not the one no frame draws, nor the one of
  // a picture the frame does not draw. The captures are drawn, not uploaded.
  assert.equal(first.stats.images, 7);
  assert.deepEqual([first.stats.uploads, first.stats.uploadBytes], [4, 4 * 8 * 6 * 4]);
  assert.deepEqual(
    [first.textures.imageTextures, first.textures.captureTextures, first.textures.destroyed],
    [4, 2, 1],
    'textures of the first frame, and the inner capture given up',
  );
  assert.deepEqual(again, { differing: 0, uploads: 4, imageTextures: 4 }, 'the frame again');

  // ---- Reading a capture: 60 by 40 pixels in rows the copy pads to 256 bytes.
  assert.equal(read.length, 60 * 40 * 4);
  assert.deepEqual(read.wrong, [], 'capture rows');
  assert.equal(read.unknown, 'rejected at image-read');
  assert.equal(read.notACapture, 'rejected at image-read');
  assert.deepEqual(read.buffers, [1, 1], 'the buffer of a read is freed');

  // ---- A picture keeps the image it was recorded with.
  assert.ok(keptByPicture.inPicture <= exact);
  assert.equal(keptByPicture.differing, 0, 'the picture after its image was given up');
  assert.equal(keptByPicture.texturesFreedWhileRecorded, 0);
  assert.equal(keptByPicture.texturesFreedWithThePicture, 1);
  assert.equal(keptByPicture.direct, 'frame-scene');
  assert.equal(keptByPicture.afterwards, 0);

  // ---- Limits of pictures, each told before the GPU, and the surface draws on.
  assert.deepEqual(limits, {
    twice: 'picture-budget',
    deep: ['accepted', 'picture-budget'],
    expanded: ['accepted', 'picture-budget'],
    afterwards: 0,
  });

  assert.deepEqual(closedWhileReading, {
    read: 'rejected at surface-lost',
    buffers: [1, 1],
    captureFreed: 1,
    afterwards: 'rejected at surface-lost',
  });

  // ---- After the loss of the device.
  console.log('after the loss of the device:', JSON.stringify(loss));
  assert.equal(results.lossError, undefined);
  assert.equal(loss.drawn, true, 'a surface draws after the loss');
  assert.equal(loss.differing, 0, 'the frame after the loss');
  within(loss.blocks, 'after the loss');
  assert.notEqual(loss.instances[0], loss.instances[1], 'a new instance of Skia');
  assert.equal(loss.sameStore, true, 'the store holds what it held');
  assert.deepEqual(loss.nextFrame, [100, 0], 'the animation goes on with its first frame');
  assert.deepEqual(loss.capture, [], 'the capture drawn again');
  assert.equal(loss.captureDiffering, 0);

  assert.equal(results.fault, undefined, 'no GPU error');
  assert.deepEqual(results.closed.readBuffers, [3, 3], 'every read buffer is freed');
  assert.ok(results.closed.texturesFreed >= 5, 'closing frees the textures of the surface');
  console.log('Graphite images: passed');
} finally {
  await browser.close();
  server.close();
}
