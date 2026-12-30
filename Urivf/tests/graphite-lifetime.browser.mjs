// SPDX-License-Identifier: BSD-3-Clause
// Who owns what on the Graphite runtime, counted through the SDK's display: two views of one
// page, a frame split over two canvases, a resize, a GPU process that crashes with frames in
// flight, and a view closed right after a submit.
//
//   node Urivf/tests/graphite-lifetime.browser.mjs
//
// Needs `npm run build:sdk`, the Graphite runtime (`npm run build --workspace
// @urivf/graphite-web`) and a GPU that Chromium can use headless. It checks that the page opens
// one device for all its surfaces and one more after the loss, that the instance of Skia
// changes with the device, that every lease returns exactly once, that the views draw the
// images their stores hold on the surfaces after the loss, and that no Skia object outlives the
// surfaces that made it.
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
<script type="module" src="/Urivf/tests/graphite-lifetime.page.mjs"></script>`;

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/favicon.ico') return response.writeHead(204).end();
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

const browser = await chromium.launch({
  channel: 'chromium',
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const context = await browser.newContext({
    viewport: { width: 640, height: 480 },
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
    results = await tab.evaluate(() => window.lifetimeResults);
    if (!results) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!results)
    assert.fail(
      'the page did not finish; its last step was ' +
        (await tab.evaluate(() => window.lifetimeStep)),
    );
  console.log(JSON.stringify(results, null, 2));
  assert.equal(results.error, undefined, results.error);
  assert.deepEqual(errors, []);

  const description = /^Skia Graphite on Dawn \(skia-wasm 0\.3\.0\) WebGPU /;
  assert.equal(results.liveAtStart, 0);
  assert.equal(results.devicesForTwoViews, 1, 'two views open one device');
  assert.match(results.description, description);
  assert.deepEqual(results.twoViews, { a: [], b: [] }, 'each view shows its own frames');

  const { split } = results;
  assert.equal(split.status, 'accepted');
  assert.deepEqual([split.main, split.foreground], [[], []], 'both parts of a split frame');
  assert.equal(split.devices, 1, 'the foreground canvas draws on the device of the page');
  assert.equal(split.retired, 1, 'the two parts complete one frame');
  assert.equal(split.leaseReturned, 1, 'the lease of a split frame returns once');
  assert.deepEqual(split.wholeAgain, [], 'the whole frame after a split one');

  assert.deepEqual(results.resized, { shown: [], backing: [240, 140] });

  const { afterLoss } = results;
  assert.deepEqual([afterLoss.a, afterLoss.b], [[], []], 'both views draw after the loss');
  assert.deepEqual(afterLoss.recovered, [1, 1], 'each view recovers once');
  assert.equal(afterLoss.devices, 1, 'the views share the device after the loss too');
  assert.notEqual(afterLoss.instances[0], afterLoss.instances[1], 'a new instance of Skia');
  assert.match(afterLoss.description, description);
  assert.equal(afterLoss.liveOnLostInstance, 0, 'nothing is left on the lost instance');

  assert.ok(results.pendingAtClose >= 1, 'a view closes with a frame in flight');
  for (const name of ['a', 'b']) {
    const life = results[name];
    assert.deepEqual(life.failures, [], name + ' failures');
    assert.equal(life.outstanding, 0, name + ' leases outstanding after closing');
    assert.equal(life.returnedTwice, 0, name + ' leases returned twice');
    // Closing stops the observers before it drains, so only frames in flight then go unseen.
    assert.equal(
      life.submitted,
      life.retired + (name === 'b' ? results.pendingAtClose : 0),
      name + ' retirements',
    );
    assert.ok(life.gpuRetired >= 20, name + ' frames completed');
    assert.equal(life.generation, 2, name + ' second surface');
    assert.equal(life.leases.twice, 0, name + ' resource leases returned twice');
    assert.equal(life.leases.leases, life.leases.returned, name + ' resource leases');
  }
  assert.equal(results.liveAtEnd, 0, 'closing gives back every Skia object without a frame');
  // The image texture of each view on the device in use.
  assert.ok(results.texturesDestroyedAtClose >= 2, 'closing destroys the image textures');
  console.log('Graphite lifetime: passed');
} finally {
  await browser.close();
  server.close();
}
