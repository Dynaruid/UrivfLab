// SPDX-License-Identifier: BSD-3-Clause
// Failures and sizes that must not close an app, in a browser and on every render profile.
//
//   node Urivf/tests/app-errors.browser.mjs [profile]
//
// Needs `npm run build:sdk` first and a GPU that Chromium can use headless. One app shows each
// case of app-errors.page.mjs in turn. After every case its button must still answer, no error
// may escape to the page, and what the case draws must be on the screen.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(import.meta.dirname, '../..');
const load = createRequire(path.join(root, 'package.json'));
const { chromium } = load('playwright');
const { PNG } = load('playwright-core/lib/utilsBundle');
const { createServer } = await import('vite');

// What a build copies next to an app: the backend with its layout engine, and CanvasKit.
const platform = path.join(root, 'Urivf/platform/web/npm/dist');
const manifest = path.join(root, 'Urivf/engine/skia-web/native-manifest.json');
const canvasKit = createRequire(manifest).resolve('canvaskit-wasm/package.json');
const files = {
  '/runtime/backend/backend.js': path.join(platform, 'default/backend.js'),
  '/runtime/backend/backend_bg.wasm': path.join(platform, 'default/backend_bg.wasm'),
  '/runtime/bento.wasm': fileURLToPath(import.meta.resolve('@urivf/core/hosting/bento.wasm')),
  '/canvaskit/native-manifest.json': manifest,
  '/canvaskit/canvaskit.js': path.join(canvasKit, '../bin/canvaskit.js'),
  '/canvaskit/canvaskit.wasm': path.join(canvasKit, '../bin/canvaskit.wasm'),
};
// Vite would rewrite the script of these runtimes, whose bytes the SDK verifies.
const runtimes = {
  palettev: path.join(root, 'Urivf/engine/palettev-web/dist/runtime'),
  graphite: path.join(root, 'Urivf/engine/graphite-web/runtime'),
};
for (const [engine, directory] of Object.entries(runtimes)) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  for (const name of ['manifest.json', ...manifest.files.map((file) => file.path)])
    files[`/${engine}/${name}`] = path.join(directory, name);
}
const types = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
};
const backend = {
  identity: JSON.parse(fs.readFileSync(path.join(platform, 'supply.json'), 'utf8')).defaultBackend,
  sha256: createHash('sha256')
    .update(fs.readFileSync(files['/runtime/backend/backend_bg.wasm']))
    .digest('hex'),
};
const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0}</style>
<script>window.backend=${JSON.stringify(backend)}</script>
<div id="app"></div><script type="module" src="/Urivf/tests/app-errors.page.mjs"></script>`;
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-app-errors-'));
const server = await createServer({
  configFile: false,
  root,
  cacheDir,
  logLevel: 'error',
  appType: 'custom',
  server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, forwardConsole: false },
  optimizeDeps: {
    noDiscovery: true,
    include: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
  },
  plugins: [
    {
      name: 'app-errors-page',
      configureServer({ middlewares }) {
        middlewares.use((request, response, next) => {
          const { pathname } = new URL(request.url, 'http://localhost');
          if (pathname === '/') {
            response.writeHead(200, { 'content-type': 'text/html' });
            return response.end(html);
          }
          if (pathname === '/favicon.ico') return response.writeHead(204).end();
          const file = files[pathname];
          if (!file) return next();
          response.writeHead(200, { 'content-type': types[path.extname(file)] });
          fs.createReadStream(file).pipe(response);
        });
      },
    },
  ],
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const subject = { top: 0, left: 0, width: 400, height: 400 };
/** What each case reports, and what must be on the screen. Unlisted cases report nothing. */
const expected = {
  'failed refresh': { reports: /Expected failure/, act: pull },
  'build exception': { reports: /Expected failure/ },
  'LayoutBuilder exception': { reports: /Expected failure/ },
  'ListView in a Column': { reports: /bounded dimensions/, label: 'Beside' },
  'painter exception': { reports: /Expected failure/, label: 'Beside' },
  'path over the limit': { reports: /Path operation budget/, label: 'Beside' },
  'text over the limit': { reports: /text budget/, label: 'Beside' },
  '500 texts': { rows: 10 },
  'text of 5,000 characters': { rows: 10 },
  'text of 1,000 lines': { rows: 10, act: scroll },
  '20,000 rectangles': { mark: 45 },
  '20,000 rectangles in a clip': { mark: 25, clipped: 45 },
  'table of 15 columns': { columns: 15, act: scroll },
  'table of 16 columns': { columns: 16, act: scroll },
  'table of 40 columns': { columns: 40, act: scroll },
  'text field': { act: edit },
  'text field without a menu': { act: edit },
};

/** Only a touch pulls a list past its edge. */
const touchCases = ['failed refresh', 'text field'];

async function find(tab, label) {
  const target = tab.locator(`[aria-label="${label}"]`).first();
  await target.waitFor({ state: 'attached', timeout: 15_000 });
  return target.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2, bottom: y + height };
  });
}
async function scroll({ tab }) {
  await tab.mouse.move(200, subject.top + 200);
  for (let step = 0; step < 5; step++) {
    await tab.mouse.wheel(0, 300);
    await delay(60);
  }
}
async function pull({ tab }) {
  const cdp = await tab.context().newCDPSession(tab);
  const touch = (type, ...touchPoints) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const y = subject.top + 40;
  await touch('touchStart', { x: 200, y });
  for (let step = 1; step <= 12; step++) {
    await touch('touchMove', { x: 200, y: y + step * 25 });
    await delay(16);
  }
  await touch('touchEnd');
  await cdp.detach();
  await delay(600);
}
async function edit({ tab }, name) {
  const lines = (count) => Array.from({ length: count }, (_, line) => 'line ' + line).join('\n');
  await tab.mouse.click(200, subject.top + 60);
  await delay(300);
  const editContext = await tab.evaluate((text) => window.paste(text), lines(130));
  assert.equal(editContext, name === 'text field without a menu');
  await delay(500);
  assert.equal(await tab.evaluate(() => window.fieldText()), lines(130));
  const drawn = await screen(tab);
  assert.ok(inkRows(drawn) >= 10, 'The lines are drawn');
  // Over the limit the edit keeps what fits.
  await tab.evaluate(() => window.paste('x'.repeat(80_000)));
  await delay(1500);
  assert.equal((await tab.evaluate(() => window.fieldText())).length, 65_536);
  await tab.keyboard.press('Control+A');
  await tab.keyboard.press('Delete');
  await delay(500);
  assert.equal(await tab.evaluate(() => window.fieldText()), '');
}

async function screen(tab) {
  const image = PNG.sync.read(await tab.screenshot());
  return (x, y) => {
    const at = ((subject.top + y) * image.width + x) * 4;
    return image.data.subarray(at, at + 3);
  };
}
const dark = (pixel) => pixel[0] < 140 && pixel[1] < 140 && pixel[2] < 140;
/** Counts the separate text rows of the subject. */
function inkRows(pixel) {
  let rows = 0,
    inside = false;
  for (let y = 0; y < subject.height; y++) {
    let ink = false;
    for (let x = 0; x < subject.width && !ink; x++) ink = dark(pixel(x, y));
    if (ink && !inside) rows++;
    inside = ink;
  }
  return rows;
}
/** The cells of a table with 20 px rows that show no ink, away from the edges it is cut at. */
function emptyCells(pixel, columns) {
  const empty = [],
    width = subject.width / columns;
  for (let row = 1; row < 19; row++)
    for (let column = 0; column < columns; column++) {
      let ink = false;
      for (let y = row * 20; y < row * 20 + 20 && !ink; y++)
        for (let x = Math.ceil(column * width); x < (column + 1) * width && !ink; x++)
          ink = dark(pixel(x, y));
      if (!ink) empty.push([row, column]);
    }
  return empty;
}

async function check(page, name) {
  const { tab, errors } = page;
  const { reports, act, label, rows, columns, mark, clipped } = expected[name] ?? {};
  await tab.evaluate((name) => window.show(name), name);
  await delay(300);
  await act?.(page, name);
  await delay(200);
  assert.equal(await tab.locator('[role=alert]').count(), 0, 'The app stays open');
  if (label) await find(tab, label);
  const pixel = await screen(tab);
  if (rows) assert.ok(inkRows(pixel) >= rows, `${inkRows(pixel)} rows of text`);
  if (columns) assert.deepEqual(emptyCells(pixel, columns), [], 'Every cell is drawn');
  if (mark) assert.deepEqual([...pixel(mark, 45)], [255, 0, 0], 'The last box is drawn');
  if (clipped) assert.notDeepEqual([...pixel(clipped, 45)], [255, 0, 0], 'The clip holds');

  const { x, y } = await find(tab, 'Add');
  await tab.mouse.click(x, y);
  await find(tab, 'Count ' + ++page.count);
  const recovered = await tab.evaluate(() => window.recovered());
  if (reports) {
    assert.ok(recovered.length > 0, 'The error is reported');
    for (const error of recovered) assert.match(error, reports);
  } else assert.deepEqual(recovered, []);
  await tab.evaluate(() => window.show('empty'));
  await find(tab, 'Empty');
  assert.deepEqual(errors.splice(0), [], 'Nothing escapes to the page');
}

const profiles = process.argv[2]
  ? [process.argv[2]]
  : ['ganesh-webgl2', 'palettev-webgpu', 'palettev-webgl2', 'graphite-webgpu'];
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}/`;
  browser = await chromium.launch({
    channel: 'chromium',
    headless: true,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
  });
  const failures = [];
  await Promise.all(
    profiles.map(async (profile) => {
      const open = async (touch) => {
        const tab = await browser.newPage({
          hasTouch: touch,
          viewport: { width: 500, height: 520 },
        });
        const page = { tab, errors: [], count: 0 };
        tab.on('pageerror', (error) => page.errors.push(error.message));
        await tab.goto(origin + '?profile=' + profile);
        await tab
          .locator('[aria-label="Count 0"], [role=alert]')
          .first()
          .waitFor({ state: 'attached' });
        assert.deepEqual(await tab.locator('[role=alert]').allTextContents(), [], profile);
        subject.top = Math.round((await find(tab, 'Count 0')).bottom);
        await find(tab, 'Empty');
        return page;
      };
      for (const touch of [false, true]) {
        let page = await open(touch);
        const names = touch ? touchCases : await page.tab.evaluate(() => window.cases);
        for (const name of names) {
          const label = `${profile} ${name}${touch ? ' (touch)' : ''}`;
          try {
            await check(page, name);
            console.log('ok  ', label);
          } catch (error) {
            failures.push(`${label}: ${error.message.split('\n').slice(0, 6).join(' ')}`);
            console.error('FAIL', failures.at(-1));
            await page.tab.close();
            page = await open(touch);
          }
        }
        await page.tab.close();
      }
    }),
  );
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  await server.close();
  fs.rmSync(cacheDir, { recursive: true, force: true });
}
