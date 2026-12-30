// SPDX-License-Identifier: BSD-3-Clause
// The pixels Graphite draws a text with against what the SDK's text service says of the text:
// each grapheme is drawn where its UTF-16 range is selected, and a point on it gives that range
// back. Hangul in syllables and in letters, English ligatures, Hebrew and English in one line,
// emoji joined by zero-width joiners, both sides of line breaks, soft hyphens, an ellipsis and
// inline widgets. Then the GPU process crashes, and a text laid out before it is drawn the same
// on the next device.
//
//   node Urivf/tests/graphite-text.browser.mjs [--verbose] [--save <folder>]
//
// Needs `npm run build:sdk`, the Graphite runtime (`npm run build --workspace
// @urivf/graphite-web`) and a GPU that Chromium can use headless. `--save` writes a picture of
// each text there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const urivf = path.join(root, 'Urivf');
const { chromium } = createRequire(path.join(root, 'package.json'))('playwright');
const parameters = process.argv.slice(2);
const verbose = parameters.includes('--verbose');
const save = parameters.includes('--save')
  ? parameters[parameters.indexOf('--save') + 1]
  : undefined;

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
<script type="module" src="/Urivf/tests/graphite-text.page.mjs"></script>`;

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

/**
 * How far the ink of a grapheme may reach outside the box that selects it, in the units of the
 * layout. A box is as wide as the advance of its glyph and as high as its font: a letter such
 * as "f" or "j" leans over its neighbor by a part of a pixel, and an edge takes half a pixel of
 * the display to fade.
 */
const overhang = 1.5;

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
  await tab.goto(`http://localhost:${server.address().port}/${save ? '?images=1' : ''}`);
  let results;
  for (let attempt = 0; attempt < 1200 && !results; attempt++) {
    results = await tab.evaluate(() => window.textResults);
    if (!results) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!results)
    assert.fail(
      'the page did not finish; its last step was ' + (await tab.evaluate(() => window.textStep)),
    );
  assert.equal(results.error, undefined, results.error);
  assert.deepEqual(errors, []);
  if (save) {
    fs.mkdirSync(save, { recursive: true });
    for (const [name, url] of Object.entries(results.images))
      fs.writeFileSync(
        path.join(save, name.replace(/[^\w.-]+/g, '-') + '.png'),
        Buffer.from(url.split(',')[1], 'base64'),
      );
  }

  const table = {};
  const wrong = [];
  for (const [name, { lines, graphemes, wrong: found }] of Object.entries(results.cases)) {
    wrong.push(...found.map((message) => `${name}: ${message}`));
    let most = 0;
    for (const { text, start, outside } of graphemes) {
      if (!outside) continue;
      if (verbose) console.log(`${name}: ${JSON.stringify(text)} at ${start}: outside ${outside}`);
      most = Math.max(most, ...outside);
      if (outside.some((by) => by > overhang))
        wrong.push(
          `${name}: ${JSON.stringify(text)} at ${start} is drawn ${outside} outside its box`,
        );
    }
    table[name] = { lines, graphemes: graphemes.length, 'most outside': most };
  }
  console.log('Graphite, the ink of each grapheme against the box that selects it:');
  console.table(table);
  assert.deepEqual(wrong, []);
  // Each text must have been looked at: a case without graphemes checks nothing.
  for (const [name, { graphemes }] of Object.entries(table))
    assert.ok(graphemes >= 2, name + ' has graphemes that were drawn');
  assert.ok(table['Korean and English over lines'].lines > 2);
  assert.ok(table['ligatures over lines'].lines > 1);
  assert.ok(table['English in Hebrew'].lines > 1);
  assert.equal(table['an ellipsis'].lines, 2);
  assert.equal(table.emoji.graphemes, 2);

  const { loss } = results;
  console.log('after the loss of the device:', JSON.stringify(loss));
  assert.ok(loss, 'the device was lost');
  assert.equal(loss.drawn, true, 'a text draws on the next device: ' + results.lossError);
  assert.notEqual(loss.instances[0], loss.instances[1], 'a new instance of Skia');
  assert.ok(loss.inked > 100, 'the text before the loss has its red run');
  assert.equal(loss.differing, 0, 'the text is drawn the same after the loss');
  assert.equal(loss.sameAnswers, true, 'the text answers the same after the loss');
  assert.ok(loss.freshLines === 1 && loss.freshInk > 100, 'a text laid out after the loss draws');
  assert.equal(results.fault, undefined);
  console.log('Graphite text in pixels: passed');
} finally {
  await browser.close();
  server.close();
}
