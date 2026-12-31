// SPDX-License-Identifier: BSD-3-Clause
// Draws the same frames with Ganesh and with palettev on WebGPU and WebGL2, or with Graphite, on a
// light and a dark ground and at two pixel ratios, and compares the pixels. With palettev, frames
// of shapes, shadows, pad gradients, rounded clips and text must take one pass, straight to the
// canvas. Core's blurs are drawn twice: the second time must compile nothing and read nothing back.
//
//   node Urivf/tests/palettev-ganesh.browser.mjs [group] [--renderer graphite] [--scales 1,2]
//     [--verbose] [--save <folder>]
//
// Needs `npm run build:sdk` first, for Graphite `npm run build --workspace @urivf/graphite-web`,
// and a GPU that Chromium can use headless. `--save` writes a picture of each frame there: Ganesh,
// WebGPU, WebGL2 with palettev, and eight times the first difference.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { effectRequests } from './effects/compile.ts';

const root = path.resolve(import.meta.dirname, '../..');
const urivf = path.join(root, 'Urivf');
const load = createRequire(path.join(root, 'package.json'));
const { chromium } = load('playwright');
const { PNG } = load('playwright-core/lib/utilsBundle');
const canvasKitBin = path.join(
  path.dirname(
    createRequire(path.join(urivf, 'engine/skia-web/package.json')).resolve(
      'canvaskit-wasm/package.json',
    ),
  ),
  'bin',
);
const parameters = process.argv.slice(2);
const option = (name) => {
  const at = parameters.indexOf(name);
  return at < 0 ? undefined : parameters.splice(at, 2)[1];
};
const save = option('--save');
const scales = option('--scales');
const renderer = option('--renderer') ?? 'palettev';
const verbose = parameters.includes('--verbose');
const [group] = parameters.filter((parameter) => parameter !== '--verbose');
/**
 * What the pixels of a frame may differ from Ganesh by: how many by more than 32 in a channel,
 * of 24,576 at the larger ratio, and the mean of all. Edges are what differs. Those of slopes
 * and thin strokes are the largest part, and a path that crosses itself has its inner edges up
 * to a pixel wider.
 */
const palettevAllowed = {
  shapes: [320, 1.6],
  gradients: [0, 0.3],
  images: [0, 0.3],
  blends: [0, 0.3],
  'box clips': [100, 0.3],
  'path clips': [100, 0.5],
  layers: [10, 0.3],
  'matrix layers': [10, 0.3],
  blurs: [2, 0.7],
  shadows: [0, 1.2],
  text: [460, 1],
  // Skia thickens dark text and thins light text, which palettev does not.
  'text in ink': [1700, 5.3],
  'turned text': [12, 0.15],
  'text layers': [2, 0.6],
  'blended text': [2, 0.6],
  emoji: [110, 0.5],
  'color layers': [120, 0.7],
  'bounded blurs': [90, 1],
  // It adds up levels where Skia blends them, and draws a Dual Kawase blur as Gaussian ones. The
  // third value is what WebGPU and WebGL2 may differ by, 2 elsewhere: a column of pixels whose
  // centers lie on the border of two levels falls to either.
  'variable blurs': [350, 2.6, 5],
  // The pass is blended over the frame, which rounds a level away from Skia's draw at most.
  'ink wave': [0, 0.6],
  // Sparkles fall on other pixels in each renderer and API; the page holds their light instead.
  'ink sparkle': [1800, 3, 96],
};
/**
 * Graphite is Skia as Ganesh is: text, images, colors and shadows are the same to rounding. The
 * edges of slopes, thin curves and path clips are sampled at other places.
 */
const graphiteAllowed = {
  'generated effects': [0, 0.3],
  shapes: [400, 2.1],
  gradients: [0, 0.1],
  images: [0, 0.3],
  blends: [0, 0.3],
  'box clips': [100, 0.3],
  'path clips': [230, 0.5],
  layers: [20, 0.3],
  'matrix layers': [0, 0.1],
  blurs: [4, 0.9],
  shadows: [0, 0.3],
  text: [60, 0.3],
  'text in ink': [0, 0.05],
  'turned text': [0, 0.05],
  'text layers': [0, 0.05],
  'blended text': [0, 0.1],
  emoji: [0, 0.05],
  'color layers': [0, 0.05],
  perspective: [100, 1.4],
  'see-through': [20, 0.3],
  'bounded blurs': [0, 0.1],
  'variable blurs': [0, 0.1],
  'turned blurs': [20, 0.1],
  'ink wave': [0, 0.1],
  // The same SkSL as Ganesh, and yet WebGPU rounds the noise of the sparkles to other pixels.
  'ink sparkle': [1800, 3],
};
const allowed = { palettev: palettevAllowed, graphite: graphiteAllowed }[renderer];
assert.ok(allowed, 'unknown renderer ' + renderer);

function importMap() {
  const imports = {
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
<script src="/canvaskit/canvaskit.js"></script>
<script type="module" src="/Urivf/tests/palettev-ganesh.page.mjs"></script>`;

const serveEffect = await effectRequests();
const server = http.createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (pathname === '/') {
    response.writeHead(200, { 'content-type': 'text/html' });
    return response.end(page);
  }
  if (serveEffect(pathname, response)) return;
  const file = pathname.startsWith('/canvaskit/')
    ? path.join(canvasKitBin, path.basename(pathname))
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

/** Ganesh, what each API drew, and the difference of the first two, eight times as strong. */
function sideBySide(urls) {
  const parts = urls.map((url) => PNG.sync.read(Buffer.from(url.split(',')[1], 'base64')));
  const { width, height } = parts[0];
  const sheet = new PNG({ width: (width + 4) * (parts.length + 1) - 4, height });
  sheet.data.fill(128);
  parts.forEach((part, index) =>
    PNG.bitblt(part, sheet, 0, 0, width, height, index * (width + 4), 0),
  );
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4,
        to = (y * sheet.width + parts.length * (width + 4) + x) * 4;
      for (let channel = 0; channel < 3; channel++)
        sheet.data[to + channel] = Math.min(
          255,
          8 * Math.abs(parts[0].data[from + channel] - parts[1].data[from + channel]),
        );
      sheet.data[to + 3] = 255;
    }
  return PNG.sync.write(sheet);
}

const browser = await chromium.launch({
  channel: 'chromium',
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const tab = await browser.newPage();
  const errors = [];
  tab.on('pageerror', (error) => errors.push(error.message));
  const query = new URLSearchParams({
    renderer,
    ...(group && { group }),
    ...(scales && { scales }),
    ...(save && { images: '1' }),
  });
  await tab.goto(`http://localhost:${server.address().port}/?${query}`);
  let results;
  for (let attempt = 0; attempt < 1200 && !results && !errors.length; attempt++) {
    results = await tab.evaluate(() => window.ganeshResults);
    if (!results) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(errors, []);
  assert.ok(results, 'the page finished');
  assert.equal(results.error, undefined, results.error);
  if (group) assert.ok(results.frames.length, 'no frames for ' + group);
  if (save) {
    fs.mkdirSync(save, { recursive: true });
    for (const [name, urls] of Object.entries(results.images))
      fs.writeFileSync(path.join(save, name.replace(/[^\w.-]+/g, '-') + '.png'), sideBySide(urls));
  }
  const table = {};
  const wrong = [];
  for (const frame of results.frames) {
    const { group, name, ground, scale, once, passes, rendered, by: measured, apis } = frame;
    const label = `${group} / ${name} / ${ground} ×${scale}`;
    if (frame.error) {
      wrong.push(`${label}: ${frame.error}`);
      continue;
    }
    const [past32, mean, between = 2] = allowed[group];
    for (const [api, by] of Object.entries(measured)) {
      const measure = `max ${by.max}, ${by.past8} past 8, ${by.past32} past 32, mean ${by.mean.toFixed(2)}`;
      if (verbose) console.log(`${label} ${api}: passes ${passes} (${rendered}), ${measure}`);
      if (by.past32 > past32 || by.mean > mean) wrong.push(`${label} ${api}: ${measure}`);
    }
    if (frame.again && (frame.again.programs || frame.again.reads))
      wrong.push(`${label}: drawn again, ${JSON.stringify(frame.again)}`);
    if (apis > between) wrong.push(`${label}: WebGPU and WebGL2 differ by ${apis}`);
    if (renderer === 'palettev' && once && (passes.some((count) => count !== 1) || rendered !== 1))
      wrong.push(`${label}: ${passes} passes, ${rendered} on WebGPU`);
    // One small layer, two blur passes and the destination. Allow an extra pass for AA.
    if (
      renderer === 'graphite' &&
      name === 'wide shadow outside a scaled menu' &&
      scale >= 1 &&
      rendered > 5
    )
      wrong.push(`${label}: ${rendered} passes for a wide path shadow`);
    const row = (table[group] ??= { frames: 0, max: 0, 'past 32': 0, mean: 0, passes: 0 });
    row.frames++;
    const { webgpu } = measured;
    row.max = Math.max(row.max, webgpu.max);
    row['past 32'] = Math.max(row['past 32'], webgpu.past32);
    row.mean = Math.max(row.mean, Number(webgpu.mean.toFixed(2)));
    row.passes = Math.max(row.passes, rendered);
  }
  console.log(renderer + ' against Ganesh, the worst frame of each group:');
  console.table(table);
  assert.deepEqual(wrong, []);
  assert.equal(results.fault, undefined);
} finally {
  await browser.close();
  server.close();
}
