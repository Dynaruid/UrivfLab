// SPDX-License-Identifier: BSD-3-Clause
// node Urivf/tests/femtovg-apps.browser.mjs panels|testbed|effects|paths|benchmark|cupertino|magnifier|frames|simd
// The samples show text, images and effects: a femtovg profile draws none of them until
// femtovg-draws.mjs says so. Build the corresponding release Web samples first (see history/26/12/19/work5-summary.md).
// Cupertino must be built with all three profiles for its comparison. Images and counters stay
// in memory.
// `frames [home|blur|testbed]` prints the cost of a drawn frame (see
// history/26/12/20/work6-summary.md).
// `paths ganesh` is for a Testbed built with `renderProfiles: ["ganesh-webgl2"]` alone: it
// runs the four render modes and sees that no view asks for anything of femtovg.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
const { PNG, mime } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle');
const profiles = ['ganesh-webgl2', 'femtovg-webgpu', 'femtovg-webgl2'];
const apps = {
  test: 'testbed-app-3',
  cupertino: 'cupertino-app-2',
  alpha: 'backdrop-opacity-app',
  sea: 'shallow-water-app',
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const browser = await chromium.launch({
  channel: 'chromium',
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
const viewport = { width: 960, height: 800 };
const servers = new Map();
/** Serves a built sample and returns where. */
async function origin(key) {
  if (!servers.has(key)) {
    const root = path.resolve('sample/urivf-' + apps[key] + '/.urivf/web');
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/favicon.ico') return res.writeHead(204).end();
      const file = path.resolve(
        root,
        '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname),
      );
      if (
        !file.startsWith(root + path.sep) ||
        !fs.statSync(file, { throwIfNoEntry: false })?.isFile()
      )
        return res.writeHead(404).end();
      res.writeHead(200, {
        'Content-Type': mime.getType(file) || 'application/octet-stream',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      });
      fs.createReadStream(file).pipe(res);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.set(key, server);
  }
  return 'http://127.0.0.1:' + servers.get(key).address().port + '/';
}
async function open(key, profile = '', dpr = 1, extra = '', init, device = {}) {
  const p = await browser.newPage({
    viewport,
    deviceScaleFactor: dpr,
    serviceWorkers: 'block',
    ...device,
  });
  p.on('pageerror', (e) => console.error(key, profile, e.message.slice(0, 240)));
  p.on('console', (m) => {
    if (m.type() === 'error') console.error(key, profile, m.text().slice(0, 240));
  });
  await p.addInitScript(() => {
    window.urivfTestbedMetricsProbe = (metrics, read) => {
      window.metrics = metrics;
      window.stats = read;
    };
  });
  if (init) await p.addInitScript(init);
  await p.goto((await origin(key)) + '?' + (profile ? 'profile=' + profile + '&' : '') + extra);
  await p.waitForFunction(
    (test) => (test ? window.stats?.().gpuRetired > 0 : !!document.querySelector('canvas')),
    key === 'test',
    { timeout: 12000 },
  );
  if (key !== 'test')
    await p
      .locator(
        '[aria-label="' +
          { cupertino: 'Tap me', alpha: 'Backdrop alpha: 50%', sea: 'Water' }[key] +
          '"]',
      )
      .first()
      .waitFor({ state: 'attached', timeout: 12000 });
  await delay(500);
  return p;
}
const labels = (p) =>
  p.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-label]'))
      .map((x) => {
        let r = x.getBoundingClientRect();
        return [
          x.getAttribute('aria-label')?.slice(0, 55),
          Math.round(r.x + r.width / 2),
          Math.round(r.y + r.height / 2),
        ];
      })
      .filter((x) => x[2] > 0 && x[2] < innerHeight),
  );
const shot = async (p) => PNG.sync.read(await p.screenshot());
/** Counts the pixels of a region that differ by more than `level` in a channel. */
function diff(a, b, region = { x: 0, y: 0, width: a.width, height: a.height }, level = 32) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let max = 0,
    changed = 0;
  for (let y = Math.round(region.y); y < Math.round(region.y + region.height); y++)
    for (let x = Math.round(region.x); x < Math.round(region.x + region.width); x++) {
      const i = (y * a.width + x) * 4;
      let delta = 0;
      for (let k = 0; k < 3; k++) delta = Math.max(delta, Math.abs(a.data[i + k] - b.data[i + k]));
      max = Math.max(max, delta);
      if (delta > level) changed++;
    }
  return { max, changed, percent: +((changed * 100) / region.width / region.height).toFixed(4) };
}
const state = (p) => p.evaluate(() => window.stats?.());
async function click(p, x, y, ms = 410) {
  await p.mouse.click(x, y);
  await delay(ms);
}
async function wheel(p, dy) {
  await p.mouse.move(460, 480);
  await p.mouse.wheel(0, dy);
  await delay(440);
}

async function tap(p, label, ms = 450) {
  const button = (await labels(p)).find((x) => x[0] === label);
  assert.ok(button, label);
  await click(p, button[1], button[2], ms);
}

async function panels() {
  const references = new Map();
  for (const profile of profiles) {
    const p = await open('alpha', profile);
    for (const percent of [50, 25, 100, 75]) {
      assert.ok((await labels(p)).some((x) => x[0] === 'Backdrop alpha: ' + percent + '%'));
      const panels = await p
        .locator('[aria-label$=preview]')
        .evaluateAll((list) => list.map((el) => el.getBoundingClientRect().toJSON()));
      assert.equal(panels.length, 4);
      const image = await shot(p);
      const i = ((panels[2].y + 44) * image.width + panels[2].x + 110) * 4;
      const rgb = [...image.data.subarray(i, i + 3)];
      const card = {
        25: [97, 188, 167],
        50: [150, 210, 196],
        75: [202, 232, 225],
        100: [255, 255, 255],
      };
      assert.ok(
        rgb.every((channel, i) => Math.abs(channel - card[percent][i]) <= 2),
        'card ' + percent + '%',
      );
      if (!references.has(percent)) references.set(percent, image);
      const errors = panels.map((r) => diff(references.get(percent), image, r));
      console.log(
        profile,
        percent,
        rgb,
        errors.map((e) => e.max),
        errors.map((e) => e.changed),
      );
      assert.ok(errors.every((e) => e.changed === 0));
      if (percent !== 75) await tap(p, 'Backdrop alpha: ' + percent + '%', 480);
    }
    await p.close();
  }
}
// EditableText reveals the caret and the selection after layout. Testbed publishes
// motion-only semantics at 100 ms intervals, so wait across two complete intervals.
async function settleGeometry(p) {
  let last = await labels(p);
  let stable = 0;
  for (let i = 0; i < 12; i++) {
    await delay(130);
    const next = await labels(p);
    stable = JSON.stringify(next) === JSON.stringify(last) ? stable + 1 : 0;
    if (stable === 2) return;
    last = next;
  }
  assert.fail('Accessibility bounds still moving');
}

async function testbed() {
  for (const dpr of [1, 1.25, 2]) {
    const ref = new Map();
    for (const profile of profiles) {
      const p = await open('test', profile, dpr, dpr === 1 ? 'dialogWindows' : '');
      const differences = {};
      async function compare(name) {
        const a = await shot(p);
        const hit = await labels(p);
        if (!ref.has(name)) ref.set(name, { a, hit });
        const first = ref.get(name);
        assert.deepEqual(hit, first.hit, name);
        differences[name] = diff(first.a, a).percent;
      }
      await compare('home');
      await wheel(p, 1990 * dpr);
      await compare('scroll');
      await tap(p, 'Show dialog', 650);
      const dialog = p.context().pages().at(-1);
      await dialog.locator('[aria-label=Dismiss]').waitFor({ state: 'attached', timeout: 5000 });
      assert.equal(dialog !== p, dpr === 1 && profile !== 'femtovg-webgl2');
      if (dpr !== 1) await compare('dialog');
      await tap(dialog, 'Dismiss');
      await delay(230);
      for (let i = 0; i < 3; i++) await wheel(p, 3800 * dpr);
      await settleGeometry(p);
      assert.ok((await labels(p)).some((x) => x[0].includes('Unsplash')));
      await compare('image');
      const text = (await labels(p)).find((x) => x[0] === 'Outlined');
      assert.ok(text);
      await click(p, text[1], text[2], 320);
      await p.keyboard.insertText('Urivf 한글🙂');
      await settleGeometry(p);
      assert.equal(await p.evaluate(() => document.activeElement.value), 'Urivf 한글🙂');
      await p.keyboard.press('Control+a');
      await settleGeometry(p);
      await compare('text');
      await tap(p, 'Typography');
      await compare('type');
      await p.setViewportSize({ width: 740, height: 660 });
      await delay(450);
      await compare('resize');
      const info = await state(p);
      console.log(
        dpr,
        profile,
        info.accepted,
        info.gpuRetired,
        JSON.stringify(differences),
        info.failures,
      );
      assert.deepEqual(info.failures, []);
      assert.equal(info.unsupportedCommands, 0);
      await p.close();
    }
  }
}
async function cupertino() {
  for (const dpr of [1, 1.25, 2]) {
    const ref = new Map();
    for (const profile of profiles) {
      const p = await open('cupertino', profile, dpr);
      const differences = {};
      async function compare(name) {
        const a = await shot(p);
        if (!ref.has(name)) ref.set(name, a);
        differences[name] = diff(ref.get(name), a).percent;
      }
      await compare('home');
      await tap(p, 'Tap me');
      assert.ok((await labels(p)).some((x) => x[0].includes('Button taps: 1')));
      await tap(p, 'Show dialog');
      await compare('dialog');
      await tap(p, 'Close');
      await tap(p, 'Profile');
      await tap(p, 'Your name');
      await p.keyboard.insertText('Urivf 한글');
      await delay(220);
      assert.equal(await p.evaluate(() => document.activeElement.value), 'Urivf 한글');
      await tap(p, 'Done');
      await compare('input');
      // Every quality of the variable blur draws the same ramp.
      await tap(p, 'Variable Blur', 700);
      await wheel(p, 330);
      for (const mode of [
        'Full quality',
        'Adaptive',
        'Fixed 1/4',
        'Dual Kawase',
        'Fast adaptive',
      ]) {
        await tap(p, mode, 600);
        await compare(mode);
        assert.ok(differences[mode] < 1, profile + ' ' + mode + ' ' + differences[mode]);
      }
      await tap(p, 'Fonts');
      await wheel(p, 320);
      await compare('scroll');
      await p.setViewportSize({ width: 730, height: 660 });
      await delay(450);
      await compare('resize');
      console.log(profile, dpr, differences);
      await p.close();
    }
  }
}
// A long press on an Android text field shows the Cupertino magnifier: the backdrop through a
// matrix, inside an outer blur.
async function magnifier() {
  const device = {
    viewport: { width: 412, height: 800 },
    hasTouch: true,
    isMobile: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36',
  };
  let reference;
  for (const profile of profiles) {
    const p = await open('cupertino', profile, 2, '', undefined, device);
    const cdp = await p.context().newCDPSession(p);
    const touch = (type, touchPoints) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
    const fonts = (await labels(p)).find((x) => x[0] === 'Fonts');
    await touch('touchStart', [{ x: fonts[1], y: fonts[2] }]);
    await delay(60);
    await touch('touchEnd', []);
    await delay(900);
    const field = await p.locator('textarea').boundingBox();
    const x = field.x + 80;
    const y = field.y + 30;
    await touch('touchStart', [{ x, y }]);
    await delay(900);
    for (let step = 1; step <= 6; step++) {
      await touch('touchMove', [{ x: x + step * 12, y }]);
      await delay(60);
    }
    await delay(300);
    const image = await shot(p);
    reference ??= image;
    // The lens sits above the finger.
    const lens = { x: (x + 7) * 2, y: (y - 55) * 2, width: 260, height: 150 };
    const delta = diff(reference, image, lens);
    console.log(profile, 'magnifier', delta);
    // Each renderer draws its own glyphs. Skia lightens the edges of dark text and femtovg
    // blends the coverage as it is, so the edges of the magnified text differ. No stroke is
    // in one lens and missing from the other.
    assert.ok(delta.percent < 5, profile + ' magnifier');
    assert.equal(diff(reference, image, lens, 128).changed, 0, profile + ' magnifier strokes');
    await touch('touchEnd', []);
    await delay(900);
    // A frame the renderer refused would have stopped the display and its semantics.
    assert.ok(
      (await labels(p)).some((label) => label[0] === 'Select All'),
      profile + ' toolbar',
    );
    await p.close();
  }
}
async function effects() {
  const refs = new Map();
  for (const profile of profiles) {
    const p = await open('test', profile);
    async function check(name) {
      const a = await shot(p);
      if (!refs.has(name)) refs.set(name, a);
      const delta = diff(refs.get(name), a);
      console.log(profile, name, delta);
      if (name === 'scene') {
        // What the effects draw is the same pixel for pixel. The labels beside them are each
        // renderer's own glyphs, which differ at their edges and nowhere by a whole stroke.
        const previews = await p.evaluate(() =>
          Array.from(document.querySelectorAll('[aria-label$=" preview"]'), (preview) => {
            const { x, y, width, height } = preview.getBoundingClientRect();
            return { x, y, width, height };
          }),
        );
        assert.ok(previews.length >= 4, profile + ' previews');
        for (const preview of previews)
          assert.equal(diff(refs.get(name), a, preview).changed, 0, profile + ' preview');
        assert.ok(delta.percent < 0.5, profile + ' scene');
        assert.equal(diff(refs.get(name), a, undefined, 128).changed, 0, profile + ' strokes');
      }
    }
    await tap(p, 'Platform views', 900);
    await check('dom');
    const button = p.getByRole('button', { name: 'Host button' });
    await button.click({ position: { x: 75, y: 30 } });
    await button.click({ position: { x: 90, y: 40 } });
    await tap(p, 'Platform effect overlay');
    await p
      .locator('[aria-label*="Foreground taps: 1 · Host clicks: 2"]')
      .waitFor({ state: 'attached', timeout: 3000 });
    await tap(p, 'Open Host services');
    await tap(p, 'Open scene effects', 850);
    await check('scene');
    console.log((await state(p)).effects, (await state(p)).failures);
    await p.close();
    const s = await open('sea', profile, 1, '', () => {
      const raf = requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (fn) => raf(() => fn(1000));
    });
    await delay(420);
    const image = await shot(s);
    if (!refs.has('water')) refs.set('water', image);
    console.log(profile, 'water', diff(refs.get('water'), image));
    assert.ok(diff(refs.get('water'), image).percent < 0.1);
    await s.close();
  }
  for (const profile of profiles) {
    const p = await open('sea', profile);
    const ring = async () => (await labels(p)).find((x) => x[0].includes('life ring'));
    const [, x, y] = await ring();
    await p.mouse.move(x, y);
    await p.mouse.down();
    await delay(120);
    for (let step = 1; step <= 9; step++) {
      await p.mouse.move(x - 10 * step, y - 10 * step);
      await delay(32);
    }
    console.log(profile, 'ring', x, y, await ring());
    await p.waitForFunction(
      ([x, y]) => {
        const r = document.querySelector('[aria-label*="life ring"]')?.getBoundingClientRect();
        return r && r.x + r.width / 2 < x - 30 && r.y + r.height / 2 < y - 30;
      },
      [x, y],
      { timeout: 5000 },
    );
    console.log(profile, 'drag', [x, y], await ring());
    await p.mouse.up();
    await tap(p, 'Collect shell');
    await p.locator('[aria-label="Shells 1"]').waitFor({ state: 'attached', timeout: 5000 });
    await p.close();
  }
}
async function paths() {
  // Script chunks each renderer's runs fetched, to see that neither fetches the other's code.
  const chunks = { ganesh: new Set(), femtovg: new Set() };
  const alone = process.argv[3] === 'ganesh';
  for (const [profile, mode, init] of [
    ['', 'direct'],
    ['', 'auto'],
    ['', 'worker-transfer'],
    [
      '',
      'worker-shared',
      () => {
        window.Worker = class {
          constructor() {
            throw Error('blocked worker');
          }
        };
      },
    ],
    [
      profiles[1],
      'direct',
      () => {
        for (const c of [HTMLCanvasElement, OffscreenCanvas]) {
          const original = c.prototype.getContext;
          c.prototype.getContext = function (type, ...args) {
            if (type.includes('webgl')) {
              window.glRequests = (window.glRequests ?? 0) + 1;
              return null;
            }
            return original.call(this, type, ...args);
          };
        }
      },
    ],
    [profiles[2], 'auto', () => Object.defineProperty(navigator, 'gpu', { value: undefined })],
  ].filter(([profile]) => !alone || !profile)) {
    const p = await open('test', profile, 1, 'renderMode=' + mode, init);
    let s = await state(p);
    const requests = await p.evaluate(() => [
      window.glRequests ?? 0,
      performance.getEntriesByType('resource').filter((e) => e.name.includes('femtovg')).length,
      performance
        .getEntriesByType('resource')
        .filter((e) => /canvaskit|native-manifest/.test(e.name)).length,
    ]);
    assert.equal(s.profile, profile || profiles[0]);
    assert.equal(requests[0], 0);
    if (!profile) assert.equal(requests[1], 0);
    // A femtovg view asks nothing of the CanvasKit its build supplies, text and fonts included.
    else assert.equal(requests[2], 0, profile + ' requests of CanvasKit');
    assert.equal(
      s.path,
      profile || mode === 'worker-shared' ? 'direct' : mode === 'auto' ? 'worker-shared' : mode,
    );
    if (mode === 'worker-shared') assert.equal(s.failures[0].stage, 'worker-script');
    console.log(profile, mode, s.path, s.profile, s.failures, requests);
    // Every service of a view is its own renderer's: femtovg takes nothing from the CanvasKit
    // this build supplies.
    assert.deepEqual(s.borrowedServices, []);
    assert.deepEqual(s.unavailableServices, []);
    for (const name of await p.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .map((entry) => new URL(entry.name).pathname)
        .filter((name) => name.endsWith('.js')),
    ))
      chunks[profile ? 'femtovg' : 'ganesh'].add(name);
    if (profile) {
      const cdp = await p.context().newCDPSession(p);
      await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
      await delay(240);
      await cdp.send('Page.setWebLifecycleState', { state: 'active' });
      await p.bringToFront();
      await p.waitForFunction(() => document.visibilityState === 'visible');
      await delay(550);
      await tap(p, 'Typography');
      await p.waitForFunction((n) => window.stats().gpuRetired > n, s.gpuRetired, {
        timeout: 5000,
      });
      const after = await state(p);
      assert.deepEqual(after.failures, []);
      console.log('resumed', after.accepted, after.gpuRetired, after.failures);
    }
    await p.close();
  }
  if (alone) return;
  const only = (from, other) => [...chunks[from]].filter((name) => !chunks[other].has(name));
  // Each renderer's backend is a chunk of its own, fetched only by the views that draw with it.
  assert.ok(only('femtovg', 'ganesh').length > 0, 'the femtovg backend is its own chunk');
  assert.ok(only('ganesh', 'femtovg').length > 0, 'the Ganesh display is its own chunk');
  console.log('chunks only femtovg views fetched', only('femtovg', 'ganesh').length);
  console.log('chunks only Ganesh views fetched', only('ganesh', 'femtovg').length);
}
async function benchmark() {
  function measure() {
    window.memories = [];
    for (const key of ['instantiate', 'instantiateStreaming']) {
      const original = WebAssembly[key];
      WebAssembly[key] = async function (...args) {
        const v = await original.apply(this, args);
        const e = (v.instance ?? v).exports;
        const memory =
          Object.values(e).find((x) => x instanceof WebAssembly.Memory) ??
          Object.values(args[1] ?? {})
            .flatMap((x) => Object.values(x))
            .find((x) => x instanceof WebAssembly.Memory);
        if (memory) window.memories.push([Object.keys(e).slice(0, 5), memory]);
        return v;
      };
    }
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      const gl = get.apply(this, args);
      if (gl && args[0] === 'webgl2') {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        window.glName = gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
      }
      return gl;
    };
    if (navigator.gpu) {
      const request = navigator.gpu.requestAdapter.bind(navigator.gpu);
      navigator.gpu.requestAdapter = async (...args) => {
        const a = await request(...args);
        if (a)
          window.adapter = [
            a.info.vendor,
            a.info.architecture,
            a.info.description,
            a.info.isFallbackAdapter,
          ];
        return a;
      };
    }
  }
  async function bench(profile) {
    const p = await open('test', profile, 1, 'renderMode=direct', measure);
    try {
      const start = await p.evaluate(() => ({
        gpu: window.glName ?? window.adapter,
        bytes: performance
          .getEntriesByType('resource')
          .concat(performance.getEntriesByType('navigation'))
          .reduce((n, e) => n + e.transferSize, 0),
        ms: window.stats().firstGpuFrameMs,
      }));
      // Observe distinct accepted frames once per animation callback, not GPU fence times.
      async function intervals(run) {
        await p.evaluate(() => {
          window.times = [];
          let seq = window.stats().accepted;
          const sample = (t) => {
            const next = window.stats().accepted;
            if (seq !== next) {
              window.times.push(t);
              seq = next;
            }
            window.tick = requestAnimationFrame(sample);
          };
          window.tick = requestAnimationFrame(sample);
        });
        await run();
        await delay(340);
        return p.evaluate(() => {
          cancelAnimationFrame(window.tick);
          const times = window.times;
          const gaps = times
            .slice(1)
            .map((x, i) => x - times[i])
            .sort((a, b) => a - b);
          if (gaps.length < 5) throw new Error('Too few frames');
          return [
            gaps.length,
            ...[0.5, 0.95].map((q) => +gaps[Math.ceil(q * gaps.length) - 1].toFixed(2)),
          ];
        });
      }
      const scroll = await intervals(async () => {
        await p.mouse.move(440, 460);
        for (let i = 0; i < 12; i++) {
          await p.mouse.wheel(0, 80);
          await delay(40);
        }
      });
      const resize = await intervals(async () => {
        for (let i = 1; i <= 16; i++) {
          await p.setViewportSize({ width: 960 - 8 * Math.min(i, 16 - i), height: 800 });
          await delay(45);
        }
      });
      await p.waitForFunction(
        () => {
          const s = window.stats();
          return s.accepted === s.gpuRetired;
        },
        null,
        { timeout: 5000 },
      );
      const info = await state(p);
      assert.equal(info.profile, profile);
      assert.deepEqual(info.failures, []);
      const memory = await p.evaluate(() =>
        Object.fromEntries(
          window.memories.map(([keys, m]) => [
            keys.includes('open_webgl2')
              ? 'femtovg'
              : keys.includes('bind_browser_devices')
                ? 'host'
                : 'ck',
            m.buffer.byteLength,
          ]),
        ),
      );
      const result = {
        profile,
        ...start,
        scroll,
        resize,
        memory,
        p95: info.p95Ms,
        frames: [info.accepted, info.gpuRetired],
        requests: info.paragraphRequests,
        glyphs: info.glyphs,
        resource: info.resourceUploadBytes,
        textures: info.textureBytes,
      };
      console.log(JSON.stringify(result));
    } finally {
      await p.close();
    }
  }
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) await bench(profiles[(i + k) % 3]);
}
// Main-thread time of one drawn frame while the page scrolls: `frames [scene]`.
//
// A drawn frame is an animation callback since whose predecessor a WebGL2 draw call or a
// `GPUQueue.submit` ran. The time is the main thread's profile without its idle samples, over
// the drawn frames; the GPU process is not in it. `late` is the share of animation callbacks
// that came more than 1.5 intervals after the one before.
const frameScenes = {
  home: ['cupertino', async () => {}],
  blur: ['cupertino', (p) => tap(p, 'Variable Blur', 700)],
  testbed: ['test', async () => {}],
};
function countFrames() {
  const counts = (window.frameCost = { on: false, raf: [], drawn: 0, queries: 0 });
  let drew = false;
  const wrap = (type, names, hit) => {
    for (const name of type ? names : []) {
      const original = type.prototype[name];
      type.prototype[name] = function () {
        hit();
        return original.apply(this, arguments);
      };
    }
  };
  const draw = () => (drew = true);
  wrap(
    globalThis.WebGL2RenderingContext,
    [
      'drawArrays',
      'drawElements',
      'drawArraysInstanced',
      'drawElementsInstanced',
      'drawRangeElements',
    ],
    draw,
  );
  wrap(globalThis.GPUQueue, ['submit'], draw);
  // State read back from the GPU process, which waits for it.
  const queries = ['getParameter', 'getIndexedParameter', 'isEnabled'];
  wrap(globalThis.WebGL2RenderingContext, queries, () => {
    if (counts.on) counts.queries++;
  });
  const tick = (time) => {
    if (counts.on) {
      counts.raf.push(time);
      if (drew) counts.drawn++;
    }
    drew = false;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
/** Wheel steps about every 8 ms, turning round so the page never rests at an end. */
async function scrollFor(p, cdp, ms) {
  const [x, y] = [640, 560];
  await p.mouse.move(x, y);
  const end = Date.now() + ms;
  for (let step = 0; Date.now() < end; step++) {
    const deltaY = Math.floor(step / 40) % 2 ? -14 : 14;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
    await delay(8);
  }
}
/** Milliseconds of a CPU profile by kind, and under the femtovg module's `stage` and `present`. */
function profileCost(profile) {
  const self = new Map();
  profile.samples.forEach((id, index) =>
    self.set(id, (self.get(id) ?? 0) + profile.timeDeltas[index] / 1000),
  );
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const named = (node, pattern) => pattern.test(node.callFrame.functionName);
  // CanvasKit's module comes from a blob and has that URL; femtovg's is compiled from bytes.
  const wasm = (node) =>
    /^wasm:|\.wasm$/.test(node.callFrame.url) ||
    named(node, /^wasm-function\[|^wasm-to-js|^js-to-wasm/);
  // V8 shares the wrappers between modules, so their URL may be another module's.
  const wrapper = (node) => named(node, /^wasm-to-js|^js-to-wasm/);
  // The loader imports the femtovg glue from a blob too; `stage` in it calls into femtovg's module.
  const glueUrl = profile.nodes.find(
    (node) =>
      !wasm(node) &&
      node.callFrame.url.startsWith('blob:') &&
      named(node, /^stage$/) &&
      (node.children ?? []).some((id) => wasm(nodes.get(id))),
  )?.callFrame.url;
  const cost = { total: 0, js: 0, wasm: 0, femtovgWasm: 0, browser: 0, stage: 0, present: 0 };
  const modules = new Map();
  const called = new Map();
  const add = (map, key, ms) => map.set(key, (map.get(key) ?? 0) + ms);
  const visit = (node, call) => {
    if (!wasm(node) && node.callFrame.url === glueUrl && named(node, /^(stage|present)$/))
      call ??= node.callFrame.functionName;
    const ms = self.get(node.id) ?? 0;
    if (!named(node, /^\(idle\)$/)) {
      cost.total += ms;
      if (call) cost[call] += ms;
      if (wasm(node)) {
        cost.wasm += ms;
        if (!wrapper(node)) {
          add(modules, node.callFrame.url, ms);
          if (call) add(called, node.callFrame.url, ms);
        }
      } else if (named(node, /^\((program|root)\)$/)) cost.browser += ms;
      else cost.js += ms;
    }
    for (const id of node.children ?? []) visit(nodes.get(id), call);
  };
  visit(profile.nodes[0]);
  // femtovg's module is the one `stage` and `present` spend their time in.
  const [femtovg] = [...called].sort((a, b) => b[1] - a[1])[0] ?? [];
  cost.femtovgWasm = modules.get(femtovg) ?? 0;
  return cost;
}
async function frames() {
  const chosen = process.argv[3];
  assert.ok(!chosen || Object.hasOwn(frameScenes, chosen), 'Choose ' + Object.keys(frameScenes));
  const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];
  async function measure(scene, profile) {
    const [key, go] = frameScenes[scene];
    const p = await open(key, profile, 2, 'renderMode=direct', countFrames, {
      viewport: { width: 1280, height: 800 },
    });
    try {
      await go(p);
      const cdp = await p.context().newCDPSession(p);
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
      await scrollFor(p, cdp, 4000);
      await cdp.send('Profiler.start');
      await p.evaluate(() => (window.frameCost.on = true));
      await scrollFor(p, cdp, 4000);
      const counts = await p.evaluate(() => ((window.frameCost.on = false), window.frameCost));
      const cost = profileCost((await cdp.send('Profiler.stop')).profile);
      assert.ok(counts.drawn > 20, scene + ' ' + profile + ' drew ' + counts.drawn + ' frames');
      const gaps = counts.raf.slice(1).map((time, index) => time - counts.raf[index]);
      const interval = median(gaps);
      const result = {
        drawn: counts.drawn,
        raf: counts.raf.length,
        interval: +interval.toFixed(2),
        late: +((gaps.filter((gap) => gap > interval * 1.5).length * 100) / gaps.length).toFixed(1),
        queries: +(counts.queries / counts.drawn).toFixed(1),
      };
      for (const [name, ms] of Object.entries(cost)) result[name] = +(ms / counts.drawn).toFixed(2);
      if (key === 'test') {
        const info = await state(p);
        assert.equal(info.profile, profile);
        assert.equal(info.path, 'direct');
        assert.deepEqual(info.failures, []);
        // What the display measured itself, where the app shows it.
        result.stageP95 = info.p95Ms.femtovgStage && +info.p95Ms.femtovgStage.toFixed(2);
        result.presentP95 = info.p95Ms.femtovgPresent && +info.p95Ms.femtovgPresent.toFixed(2);
      }
      return result;
    } finally {
      await p.close();
    }
  }
  for (const scene of chosen ? [chosen] : Object.keys(frameScenes)) {
    const runs = new Map(profiles.map((profile) => [profile, []]));
    for (let i = 0; i < 3; i++)
      for (let k = 0; k < 3; k++) {
        const profile = profiles[(i + k) % 3];
        const result = await measure(scene, profile);
        runs.get(profile).push(result);
        console.log(scene, profile, JSON.stringify(result));
      }
    for (const [profile, results] of runs)
      console.log(
        scene,
        profile,
        'median',
        JSON.stringify(
          Object.fromEntries(
            Object.keys(results[0]).map((name) => [
              name,
              median(results.map((result) => result[name] ?? 0)),
            ]),
          ),
        ),
      );
  }
}
// A browser without WebAssembly SIMD cannot start the femtovg runtime. The view says why and
// stops: it fetches no runtime file, tries nothing again and does not draw with Ganesh.
async function simd() {
  for (const profile of profiles.slice(1)) {
    const p = await browser.newPage({ viewport, serviceWorkers: 'block' });
    try {
      await p.addInitScript(() => {
        window.probes = 0;
        const validate = WebAssembly.validate;
        // The loader's probe is the one module this small.
        WebAssembly.validate = (bytes) =>
          bytes.byteLength < 64 ? (window.probes++, false) : validate(bytes);
      });
      await p.goto((await origin('test')) + '?profile=' + profile);
      const alert = p.locator('[role=alert]');
      await alert.waitFor({ timeout: 12000 });
      const text = await alert.textContent();
      const seen = () =>
        p.evaluate(() => ({
          probes: window.probes,
          runtimeFiles: performance
            .getEntriesByType('resource')
            .filter((entry) => /\/femtovg-web\.(mjs|wasm)$/.test(entry.name)).length,
          canvases: document.querySelectorAll('canvas').length,
        }));
      const first = await seen();
      await delay(1500);
      console.log(profile, JSON.stringify(text), first);
      assert.match(text, /WebAssembly SIMD/);
      assert.deepEqual(await seen(), first);
      assert.ok(first.probes >= 1 && first.probes <= 4, 'probes ' + first.probes);
      assert.equal(first.runtimeFiles, 0);
    } finally {
      await p.close();
    }
  }
}
const timer = setTimeout(() => void browser.close(), 1_200_000);
try {
  const suites = {
    panels,
    testbed,
    cupertino,
    magnifier,
    effects,
    paths,
    benchmark,
    frames,
    simd,
  };
  const name = process.argv[2] ?? 'panels';
  assert.ok(Object.hasOwn(suites, name), 'Choose ' + Object.keys(suites).join(', '));
  await suites[name]();
} finally {
  clearTimeout(timer);
  await browser.close();
  for (const s of servers.values()) s.close();
}
