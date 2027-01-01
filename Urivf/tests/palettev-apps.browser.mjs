// SPDX-License-Identifier: BSD-3-Clause
// node Urivf/tests/palettev-apps.browser.mjs panels|testbed|effects|paths|benchmark|cupertino|magnifier|overscroll|screen|frames|gpu|pacing|pipelines
// Compares the built samples on the palettev profiles with Ganesh, or on those that
// `--profiles <id>,<id>` names: `--profiles ganesh-webgl2,graphite-webgpu`. The first is the
// reference. Build the corresponding release Web samples with those profiles first (see
// history/26/12/19/work5-summary.md). Images and counters stay in memory.
// `frames [home|blur|testbed]` prints the cost of a drawn frame (see
// history/26/12/20/work6-summary.md).
// `gpu [home|still|dialog|blur|testbed]` prints what each palettev profile asks of the GPU for a frame,
// and with `--targets` the size of the texture each render pass of WebGPU draws and of the
// part of a single-channel texture each upload fills. `gpu ... --scale <pixels a unit>` opens
// the page at another scale than two, at which a wheel moves it by parts of a pixel.
// `pacing [scene or the start of its name]` prints how evenly a profile draws while the app
// moves by itself: after a fling, through a dialog or a change of tab, and under a wheel that
// moves the page by parts of a pixel.
// `effects --against <directory>` also prints what differs from the same profile of the samples
// another build left there.
// `frames|pacing ... --runs <count>` repeats each scene, three times unless told.
// `frames ... --top <count>` also prints the functions a drawn frame spends the most time in.
// `frames ... --against <directory>`, `gpu ... --against <directory>` and
// `pacing ... --against <directory>` also measure the samples another build left in
// `<directory>/urivf-<app>`, a copy of that app's `.urivf/web`, in turns with the built ones:
// times drift between sessions, so two builds are compared within one run.
// `frames|gpu|pacing ... --attach <app.exe>` measures the WebView2 of a Windows package instead
// of a browser: the app is started with a debugging port, each profile is opened in its one
// page, and the app is closed at the end. `--attach http://127.0.0.1:<port>` takes an app that
// is running with such a port and leaves it open. Only the scenes of that app run. A browser
// with a debugging port is attached the same way, a phone's Chrome through `adb forward`: the
// sample is the page it shows from this machine (`adb reverse` of a port that serves the built
// `web` folder), and `--against http://127.0.0.1:<port>/` is the other build, served likewise.
// `paths ganesh` is for a Testbed built with `renderProfiles: ["ganesh-webgl2"]` alone: it
// runs the render modes and sees that no view asks for anything of palettev.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
const { PNG, mime } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle');
const apps = {
  test: 'testbed-app-3',
  cupertino: 'cupertino-app-2',
  alpha: 'backdrop-opacity-app',
  sea: 'shallow-water-app',
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The word after a `--name` on the command line, and the first word that is no such option.
const option = (name) => process.argv[process.argv.indexOf(name) + 1 || -1];
const against = option('--against');
const attach = option('--attach');
/** The app this run started, which it also stops. */
let started;
/** The one page of an attached app, the sample it shows and where it serves it from. */
let attached;
async function attachedPage() {
  let address = attach;
  if (!/^https?:/.test(attach)) {
    const port = 9400 + Math.floor(Math.random() * 400);
    assert.ok(fs.existsSync(attach), 'No app at ' + attach);
    started = spawn(path.resolve(attach), [], {
      stdio: 'ignore',
      env: {
        ...process.env,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
      },
    });
    address = 'http://127.0.0.1:' + port;
  }
  let connected;
  for (let i = 0; i < 120 && !connected; i++) {
    await delay(250);
    connected = await chromium.connectOverCDP(address).catch(() => undefined);
  }
  assert.ok(
    connected,
    'No WebView answers at ' + address + ': build with URIVF_WEBVIEW_DEVTOOLS=1',
  );
  // The app's own page is still loading when the port opens.
  // A browser has other pages open, which are left alone: the app is the one this machine
  // serves, as a Tauri app is (`tauri.localhost`).
  const local = (page) =>
    /^https?:\/\/(?:127\.0\.0\.1|(?:[\w-]+\.)*localhost)[:/]/.test(page.url());
  let page;
  for (let i = 0; i < 80 && !page; i++) {
    await delay(250);
    const pages = connected.contexts().flatMap((context) => context.pages());
    page = pages.find(local);
  }
  assert.ok(page, 'The app shows no page');
  await page.waitForLoadState('load');
  const base = new URL(page.url()).origin + '/';
  const { appId } = await page.evaluate(
    (url) => fetch(url).then((r) => r.json()),
    base + 'build.json',
  );
  // The samples name themselves without the `-app` of their folders, but for one.
  const named = (key) => [apps[key], apps[key].replace(/-app\b/, '')].includes(appId.slice(7));
  const key = appId.startsWith('@urivf/') && Object.keys(apps).find(named);
  assert.ok(key, 'The app is none of the samples: ' + appId);
  const cdp = await page.context().newCDPSession(page);
  // A session adds its scripts to new documents only once it listens to the page.
  await cdp.send('Page.enable');
  page.on('pageerror', (e) => console.error(key, e.message.slice(0, 240)));
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(key, m.text().slice(0, 240));
  });
  // The scenes close their page when they are through with it. This one is the app's.
  page.close = async () => {};
  attached = { page, key, base, cdp, scripts: [] };
  return connected;
}
const browser = attach
  ? await attachedPage()
  : await chromium.launch({
      channel: 'chromium',
      args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
    });
/** Whether the scenes of an app can run: an attached app shows itself and nothing else. */
const shows = (key) => !attached || attached.key === key;
const viewport = { width: 960, height: 800 };
const servers = new Map();
const profiles = option('--profiles')?.split(',') ?? [
  'ganesh-webgl2',
  'palettev-webgpu',
  'palettev-webgl2',
];
const chosenScene = () => (process.argv[3]?.startsWith('--') ? undefined : process.argv[3]);
/** The samples the pages opened from here on show: the built ones, or those of `--against`. */
let elsewhere = false;
/** Serves a built sample and returns where. */
async function origin(app) {
  const key = (elsewhere ? against + ' ' : '') + app;
  if (!servers.has(key)) {
    const root = elsewhere
      ? path.resolve(against, 'urivf-' + apps[app])
      : path.resolve('sample/urivf-' + apps[app] + '/.urivf/web');
    assert.ok(fs.existsSync(path.join(root, 'index.html')), 'No built sample in ' + root);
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
const probe = () => {
  window.urivfTestbedMetricsProbe = (metrics, read) => {
    window.metrics = metrics;
    window.stats = read;
  };
};
/**
 * Opens a sample on a profile in a page of its own. An attached app has one page, of the size
 * and scale its window has: it is opened again there, and `dpr` and `device` do not apply.
 * `init` runs in the page before anything of the app, with `initArgument`.
 */
async function open(key, profile = '', dpr = 1, extra = '', init, device = {}, initArgument) {
  const query = '?' + (profile ? 'profile=' + profile + '&' : '') + extra;
  let p;
  if (attached) {
    assert.equal(key, attached.key, 'The attached app is not ' + apps[key]);
    p = attached.page;
    const { cdp, scripts } = attached;
    for (const identifier of scripts.splice(0))
      await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    for (const [script, argument] of init ? [[probe], [init, initArgument]] : [[probe]]) {
      const source = '(' + script + ')(' + (JSON.stringify(argument) ?? '') + ')';
      const added = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source });
      scripts.push(added.identifier);
    }
    // The other build of an attached browser is the address `--against` names.
    const base = elsewhere && /^https?:/.test(against) ? against : attached.base;
    await p.goto(base + query);
  } else {
    p = await browser.newPage({
      viewport,
      deviceScaleFactor: dpr,
      serviceWorkers: 'block',
      ...device,
    });
    p.on('pageerror', (e) => console.error(key, profile, e.message.slice(0, 240)));
    p.on('console', (m) => {
      if (m.type() === 'error') console.error(key, profile, m.text().slice(0, 240));
    });
    await p.addInitScript(probe);
    if (init) await p.addInitScript(init, initArgument);
    await p.goto((await origin(key)) + query);
  }
  // The first frames of the Testbed are its background alone, and a render worker finishes them
  // while the main thread still builds the widgets: wait for the frame the labels came with.
  await p.waitForFunction(
    (test) => {
      if (!test) return !!document.querySelector('canvas');
      const { accepted, gpuRetired } = window.stats?.() ?? {};
      if (document.querySelector('[aria-label]')) window.labeledFrame ??= accepted;
      return gpuRetired > 0 && gpuRetired >= window.labeledFrame;
    },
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
/** A screenshot with every frame the page submitted: a render worker may still draw the last. */
async function shot(p) {
  const { accepted } = (await state(p)) ?? {};
  if (accepted !== undefined)
    await p.waitForFunction(
      (count) => {
        const { gpuRetired, discarded } = window.stats();
        return gpuRetired + discarded >= count;
      },
      accepted,
      { timeout: 5000 },
    );
  return PNG.sync.read(await p.screenshot());
}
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
      assert.equal(dialog !== p, dpr === 1 && profile !== 'palettev-webgl2');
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
      // The Korean font is fetched for this text, and took up to 1.4 s to show.
      await delay(2000);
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
    // What the WebGPU profile drew, for the WebGL2 profile: the same renderer on another API.
    const palettev = new Map();
    for (const profile of profiles) {
      const p = await open('cupertino', profile, dpr);
      const differences = {};
      /** Compares a screenshot with Ganesh's: all of it, or each named part of it apart. */
      async function compare(name, parts) {
        const a = await shot(p);
        if (!ref.has(name)) ref.set(name, a);
        if (!parts) return void (differences[name] = diff(ref.get(name), a).percent);
        for (const [part, region] of Object.entries(parts)) {
          differences[name + ' ' + part] = diff(ref.get(name), a, region).percent;
          if (profile === 'palettev-webgl2' && palettev.has(name))
            differences[name + ' ' + part + ' on both APIs'] = diff(
              palettev.get(name),
              a,
              region,
            ).percent;
        }
        if (profile === 'palettev-webgpu') palettev.set(name, a);
      }
      await compare('home');
      // Scrolled as far as the home goes, both bars blur what lies under them, and the shadows
      // of the switch and the slider lie between the two. The activity indicator turns, so its
      // row is left out.
      const top = (await labels(p)).find((label) => label[0] === 'Tap me')[2];
      await wheel(p, 181);
      {
        const shown = (await labels(p)).find((label) => label[0] === 'Tap me')[2];
        assert.ok(top - shown >= 5, profile + ' home scrolled ' + (top - shown));
        const box = (selector) =>
          p.evaluate((selector) => {
            const { y, height } = document.querySelector(selector).getBoundingClientRect();
            return [y, y + height];
          }, selector);
        const knob = await box(
          'button:not([role])[aria-label=""], button:not([role]):not([aria-label])',
        );
        const slider = await box('[role="slider"]');
        const dialog = await box('[aria-label="Show dialog"]');
        const [above, below] = [50, viewport.height - 56];
        assert.ok(knob[0] > above + 16 && knob[1] < slider[0] && slider[1] < dialog[0] - 24);
        const strip = (from, to) => ({
          x: 0,
          y: Math.round(from * dpr),
          width: Math.round(viewport.width * dpr),
          height: Math.round((to - from) * dpr),
        });
        await compare('bars', {
          // The bars with the edge each has toward the list.
          top: strip(0, above),
          bottom: strip(below, viewport.height),
          // The switch and the slider with their shadows, in the card around them.
          controls: strip(knob[0] - 16, slider[1] + 16),
          // The cards and their corners, on either side of the indicator's row.
          cards: strip(above, knob[0] - 16),
          'cards below': strip(dialog[0] - 8, below),
        });
        for (const [name, percent] of Object.entries(differences))
          if (name.startsWith('bars '))
            assert.ok(percent < 1, profile + ' ' + dpr + ' ' + name + ' ' + percent);
      }
      await wheel(p, -600);
      await delay(600);
      assert.equal(
        (await labels(p)).find((label) => label[0] === 'Tap me')[2],
        top,
        'home is back',
      );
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
/** A page the apps take for a phone with Android. */
const phone = {
  viewport: { width: 412, height: 800 },
  hasTouch: true,
  isMobile: true,
  userAgent:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36',
};
async function toucher(p) {
  const cdp = await p.context().newCDPSession(p);
  return (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
}
// A long press on an Android text field shows the Cupertino magnifier: the backdrop through a
// matrix, inside an outer blur.
async function magnifier() {
  let reference;
  for (const profile of profiles) {
    const p = await open('cupertino', profile, 2, '', undefined, phone);
    const touch = await toucher(p);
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
    // Each renderer draws its own glyphs. Skia lightens the edges of dark text and palettev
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
// Pulled past either end, a Material list on Android stretches: a layer drawn through a matrix.
async function overscroll() {
  const refs = new Map();
  for (const profile of profiles) {
    const p = await open('test', profile, 2, '', undefined, phone);
    const touch = await toucher(p);
    // Beside the cards: some of them hold a list of their own, which would take the drag.
    const x = 2;
    /** Drags from one height to another, and lets go unless the finger is to stay. */
    async function drag(from, to, hold = false) {
      await touch('touchStart', [{ x, y: from }]);
      for (let step = 1; step <= 10; step++) {
        await touch('touchMove', [{ x, y: from + ((to - from) * step) / 10 }]);
        await delay(20);
      }
      if (hold) return void (await delay(500));
      await touch('touchEnd', []);
      await delay(700);
    }
    /** The list between the bars, which nothing but the pull moves. */
    const list = { x: 0, y: 160, width: 824, height: 1200 };
    async function pull(end, from, to) {
      const before = await shot(p);
      await drag(from, to, true);
      const held = await shot(p);
      const moved = diff(before, held, list).percent;
      assert.ok(moved > 1, profile + ' ' + end + ' did not stretch: ' + moved);
      if (!refs.has(end)) refs.set(end, held);
      const delta = diff(refs.get(end), held, list);
      const strokes = diff(refs.get(end), held, list, 128).percent;
      await touch('touchEnd', []);
      await delay(1200);
      // A frame the renderer refused would have stopped the display as it was.
      const left = diff(before, await shot(p), list).changed;
      console.log(profile, end, { moved, ...delta, strokes, left });
      // The edges of the glyphs differ, and no stroke is in one and missing from the other.
      assert.ok(delta.percent < 0.5 && strokes === 0, profile + ' ' + end + ' differs');
      assert.equal(left, 0, profile + ' ' + end + ' went back');
      assert.deepEqual((await state(p)).failures, [], profile + ' ' + end);
    }
    await pull('top', 250, 600);
    for (let i = 0; i < 40; i++) {
      const before = await shot(p);
      for (let k = 0; k < 4; k++) await drag(650, 150);
      if (diff(before, await shot(p), list).changed === 0) break;
      assert.ok(i < 39, 'The list has no end');
    }
    await pull('bottom', 600, 250);
    await p.close();
  }
}
// A phone's system bars lie over the app, which paints behind them and keeps its content clear.
async function screen() {
  const insets = { top: 43, bottom: 24, left: 0, right: 0 };
  for (const profile of profiles) {
    const p = await open('test', profile, 2, '', undefined, phone);
    const cdp = await p.context().newCDPSession(p);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets });
    await p.evaluate(() => window.dispatchEvent(new Event('resize')));
    await delay(600);
    const { width, height } = phone.viewport;
    const canvas = await p.locator('canvas').first().locator('..').boundingBox();
    assert.deepEqual(canvas, { x: 0, y: 0, width, height }, profile + ' covers the screen');
    const tab = (await labels(p)).find((x) => x[0] === 'Color');
    assert.ok(tab[2] < height - insets.bottom, profile + ' tabs stay above the bottom bar');
    const toggle = (await labels(p)).find((x) => x[0] === 'Toggle brightness');
    assert.ok(toggle[2] > insets.top, profile + ' actions stay below the status bar');
    for (const theme of ['first', 'other']) {
      const image = await shot(p);
      const at = (x, y) => [...image.data.subarray((y * 2 * image.width + x * 2) * 4).slice(0, 3)];
      const colors = {
        status: at(4, 4),
        appBar: at(4, insets.top + 8),
        tabs: at(4, height - insets.bottom - 76),
        gestures: at(4, height - 14),
      };
      console.log(profile, 'screen', theme, JSON.stringify(colors));
      assert.deepEqual(colors.status, colors.appBar, profile + ' behind the status bar');
      assert.deepEqual(colors.gestures, colors.tabs, profile + ' behind the bottom bar');
      if (theme === 'first') await click(p, toggle[1], toggle[2], 700);
    }
    await tap(p, 'Typography');
    await delay(400);
    await tap(p, 'Platform views', 900);
    // The label of a focused field floats half above its border.
    const field = p.locator('[aria-label="Urivf IME / native focus return"]').first();
    for (let i = 0; i < 6 && !((await field.boundingBox())?.y < 500); i++) {
      await p.mouse.move(8, 400);
      await p.mouse.wheel(0, 150);
      await delay(400);
    }
    const before = await field.boundingBox();
    await click(p, before.x + before.width / 2, before.y + before.height / 2, 700);
    // The accessible box is the line of text. The border lies 16 above it, the label across that.
    const box = await field.boundingBox();
    const border = box.y - 16;
    const image = await shot(p);
    const red = (x, y) => image.data[(Math.round(y * 2) * image.width + Math.round(x * 2)) * 4];
    let above = 0;
    for (let y = border - 7; y < border - 2; y += 0.5)
      for (let x = box.x; x < box.x + 180; x += 0.5)
        if (Math.abs(red(x, y) - red(box.x - 24, y)) > 48) above++;
    console.log(profile, 'screen', 'label pixels above the border', above);
    assert.ok(above > 100, profile + ' floating label');
    await p.close();
  }
}
async function effects() {
  /** The scenes of both samples on one profile, and where in them the page says what it is. */
  async function pictures(profile) {
    // Frames take the time `heldAt` names once it is set, so that a splash stays where it is.
    const p = await open('test', profile, 1, '', () => {
      const raf = requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (fn) => raf((now) => fn(window.heldAt ?? now));
    });
    await tap(p, 'Platform views', 900);
    const dom = await shot(p);
    const button = p.getByRole('button', { name: 'Host button' });
    await button.click({ position: { x: 75, y: 30 } });
    await button.click({ position: { x: 90, y: 40 } });
    await tap(p, 'Platform effect overlay');
    await p
      .locator('[aria-label*="Foreground taps: 1 · Host clicks: 2"]')
      .waitFor({ state: 'attached', timeout: 3000 });
    await tap(p, 'Open Host services');
    await tap(p, 'Open scene effects', 850);
    const scene = await shot(p);
    const previews = await p.evaluate(() =>
      Array.from(document.querySelectorAll('[aria-label$=" preview"]'), (preview) => {
        const { x, y, width, height } = preview.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
    // Material's splash with its fixed seed, 100 ms after the press: the wave has left the touch
    // and the ring of sparkles is inside the box. A build from before the box has none.
    const tile = await p.evaluate(() => {
      const box = document.querySelector('[aria-label="Ink sparkle preview"]');
      const { x, y, width, height } = box?.getBoundingClientRect() ?? {};
      return box ? { x, y, width, height } : undefined;
    });
    let sparkle, after;
    if (tile) {
      await p.evaluate(() => (window.heldAt = performance.now()));
      await delay(100);
      await p.mouse.move(tile.x + tile.width / 4, tile.y + tile.height * 0.3);
      await p.mouse.down();
      await delay(300);
      await p.evaluate(() => (window.heldAt += 100));
      await delay(300);
      sparkle = await shot(p);
      await p.evaluate(() => (window.heldAt += 600));
      await delay(300);
      await p.mouse.up();
      await p.mouse.move(8, 400);
      await p.evaluate(() => delete window.heldAt);
      await delay(500);
      after = await shot(p);
    }
    const { effects, failures } = await state(p);
    await p.close();
    const s = await open('sea', profile, 1, '', () => {
      const raf = requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (fn) => raf(() => fn(1000));
    });
    await delay(420);
    const water = await shot(s);
    // The page names its profile in a field of its own, whose text differs with every profile.
    const field = await s.evaluate((profile) => {
      const button = document.querySelector('button[aria-label^="' + profile + '"]');
      const { x, y, width, height } = button.getBoundingClientRect();
      return { x, y, width, height };
    }, profile);
    await s.close();
    return { dom, scene, previews, tile, sparkle, after, effects, failures, water, field };
  }
  let first;
  for (const profile of profiles) {
    const now = await pictures(profile);
    first ??= now;
    console.log(profile, 'dom', diff(first.dom, now.dom));
    const delta = diff(first.scene, now.scene);
    console.log(profile, 'scene', delta);
    // What the effects draw is the same pixel for pixel. The labels beside them are each
    // renderer's own glyphs, which differ at their edges and nowhere by a whole stroke.
    assert.ok(now.previews.length >= 4, profile + ' previews');
    for (const preview of now.previews)
      assert.equal(diff(first.scene, now.scene, preview).changed, 0, profile + ' preview');
    assert.ok(delta.percent < 0.5, profile + ' scene');
    assert.equal(diff(first.scene, now.scene, undefined, 128).changed, 0, profile + ' strokes');
    if (now.tile) {
      const { tile } = now;
      const spread = diff(now.scene, now.sparkle, tile);
      const apart = diff(first.sparkle, now.sparkle, tile);
      console.log(profile, 'sparkle', spread, 'from the first profile', apart);
      // The wave covers half of the box. Each profile puts its sparkles on pixels of its own,
      // which a wave at another place or of another color would differ from by far more.
      assert.ok(spread.percent > 40, profile + ' splash');
      assert.ok(apart.percent < 8 && apart.max < 128, profile + ' sparkle');
      assert.equal(diff(now.scene, now.after, tile).changed, 0, profile + ' splash ended');
    }
    console.log(now.effects, now.failures);
    assert.deepEqual(now.failures, [], profile + ' failures');
    const all = diff(first.water, now.water);
    const changed = all.changed - diff(first.water, now.water, now.field).changed;
    console.log(profile, 'water', all, 'without the name of the profile', changed);
    assert.ok(changed < 80, profile + ' water');
    if (against) {
      // The same profile of the other build: what a change of the shaders did to its pictures.
      elsewhere = true;
      const before = await pictures(profile).finally(() => (elsewhere = false));
      const previews = now.previews.map(
        (preview) => diff(before.scene, now.scene, preview).changed,
      );
      console.log(profile, 'against the other build: scene', diff(before.scene, now.scene));
      console.log(profile, 'against the other build: previews', previews);
      console.log(profile, 'against the other build: water', diff(before.water, now.water));
    }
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
  // Script chunks each renderer's runs fetched, to see that none fetches another's code.
  const chunks = {};
  const rendererOf = (profile) => (profile || 'ganesh').split('-')[0];
  const withoutWebGl = () => {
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
  };
  const withoutWorker = () => {
    window.Worker = class {
      constructor() {
        throw Error('blocked worker');
      }
    };
  };
  // Each runs in the page by itself, so neither can call the other.
  const countWorkers = () => {
    const { Worker } = window;
    window.Worker = class extends Worker {
      constructor(...args) {
        window.workersStarted = (window.workersStarted ?? 0) + 1;
        super(...args);
      }
    };
  };
  const withoutIsolation = () => {
    Object.defineProperty(window, 'crossOriginIsolated', { value: false });
    const { Worker } = window;
    window.Worker = class extends Worker {
      constructor(...args) {
        window.workersStarted = (window.workersStarted ?? 0) + 1;
        super(...args);
      }
    };
  };
  const alone = process.argv[3] === 'ganesh';
  // The mode in the URL, none for the default, with the path it opens and the failure it records.
  for (const [profile, mode, route, failure, init] of [
    ['', 'direct', 'direct'],
    ['', '', 'direct', undefined, countWorkers],
    ['', 'auto', 'direct', undefined, countWorkers],
    ['', 'worker-shared', 'worker-shared'],
    ['', '', 'direct', undefined, withoutIsolation],
    ['', 'worker-shared', 'direct', 'shared-memory', withoutIsolation],
    ['', 'worker-shared', 'direct', 'worker-script', withoutWorker],
    ['palettev-webgpu', 'direct', 'direct', undefined, withoutWebGl],
    [
      'palettev-webgl2',
      'auto',
      'direct',
      undefined,
      () => Object.defineProperty(navigator, 'gpu', { value: undefined }),
    ],
    ['graphite-webgpu', '', 'direct', undefined, withoutWebGl],
  ].filter(([profile]) => !profile || (!alone && profiles.includes(profile)))) {
    const p = await open('test', profile, 1, mode && 'renderMode=' + mode, init);
    let s = await state(p);
    const requests = await p.evaluate(() => {
      const names = performance.getEntriesByType('resource').map((entry) => entry.name);
      const count = (pattern) => names.filter((name) => pattern.test(name)).length;
      return {
        webgl: window.glRequests ?? 0,
        ganesh: count(/canvaskit|native-manifest/),
        palettev: count(/palettev/),
        graphite: count(/graphite/),
      };
    });
    assert.equal(s.profile, profile || profiles[0]);
    // A view asks nothing of the other renderers its build supplies, text and fonts included.
    const renderer = rendererOf(profile);
    for (const [other, count] of Object.entries(requests))
      if (other !== renderer) assert.equal(count, 0, `${profile} requests of ${other}`);
    assert.equal(s.requestedMode, mode || 'auto');
    assert.equal(s.path, route);
    assert.deepEqual(
      s.failures.map(({ stage }) => stage),
      failure ? [failure] : [],
    );
    // A view that did not ask for the worker starts none, and neither does a document that
    // cannot share memory with one: its CanvasKit would go unused.
    if (init === countWorkers || init === withoutIsolation)
      assert.equal(await p.evaluate(() => window.workersStarted), undefined);
    console.log(profile, mode, s.path, s.profile, s.failures, requests);
    // Every service of a view is its own renderer's.
    assert.deepEqual(s.borrowedServices, []);
    assert.deepEqual(s.unavailableServices, []);
    for (const name of await p.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .map((entry) => new URL(entry.name).pathname)
        .filter((name) => name.endsWith('.js')),
    ))
      (chunks[renderer] ??= new Set()).add(name);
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
  // Each renderer's backend is a chunk of its own, fetched only by the views that draw with it.
  for (const [renderer, names] of Object.entries(chunks)) {
    const others = Object.entries(chunks).filter(([other]) => other !== renderer);
    const only = [...names].filter((name) => others.every(([, set]) => !set.has(name)));
    assert.ok(only.length > 0, `the ${renderer} backend is its own chunk`);
    console.log(`chunks only ${renderer} views fetched`, only.length);
  }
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
        if (memory) window.memories.push([Object.keys(e), memory]);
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
              ? 'palettev'
              : keys.includes('open_webgpu')
                ? 'graphite'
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
  for (let i = 0; i < 3; i++)
    for (let k = 0; k < profiles.length; k++) await bench(profiles[(i + k) % profiles.length]);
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
  const counts = (window.frameCost = { on: false, raf: [], drawn: 0, queries: 0, wheels: 0 });
  const wheel = () => counts.on && counts.wheels++;
  addEventListener('wheel', wheel, { capture: true, passive: true });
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
/** Where the wheel and the flings of a scene act: below the middle of the view. */
const spot = (p) => p.evaluate(() => [Math.round(innerWidth / 2), Math.round(innerHeight * 0.7)]);
/** A view as large as the measurements were taken in, which an attached app does not take. */
const desk = { viewport: { width: 1280, height: 800 } };
/**
 * Wheel steps about every 8 ms, turning round so the page never rests at an end. Returns how
 * many were sent.
 */
async function scrollFor(p, cdp, ms) {
  const [x, y] = await spot(p);
  await p.mouse.move(x, y);
  const end = Date.now() + ms;
  let step = 0;
  for (; Date.now() < end; step++) {
    const deltaY = Math.floor(step / 40) % 2 ? -14 : 14;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
    await delay(8);
  }
  return step;
}
/**
 * Milliseconds of a CPU profile by kind, and under the `stage` and `present` of a palettev
 * module. Ganesh and Graphite have no such glue: nothing is told of `engineWasm`, `stage` and
 * `present` for them, and the `wasm` of Graphite is its Skia, the one module that runs then.
 * `top` gets those of each function by itself, the ones of a WebAssembly module marked.
 * `causes` gets those under `stage` and `present` by the work they belong to, which only a
 * module that kept the names of its functions tells apart (`eng/named-runtime.mjs`): each
 * as the time in the module, in wgpu inside it, and in what the module calls outside.
 */
const workNames = [
  ['mask', /::clip::|>::clip_path|>::clip_rect|ClipMask|clip_mask/],
  ['glyphs', /::text::|>::fill_text|>::fill_glyph_run|>::draw_glyph|swash\[|zeno\[/],
  ['flatten', /::path::cache::|::passes::path$|>::path_cache/],
  ['effects', /::passes::.*(effect|composite|capture|uniform)/],
];
function profileCost(profile, top, causes) {
  const self = new Map();
  profile.samples.forEach((id, index) =>
    self.set(id, (self.get(id) ?? 0) + profile.timeDeltas[index] / 1000),
  );
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const named = (node, pattern) => pattern.test(node.callFrame.functionName);
  // CanvasKit's module comes from a blob and has that URL; the others are compiled from bytes.
  const wasm = (node) =>
    /^wasm:|\.wasm$/.test(node.callFrame.url) ||
    named(node, /^wasm-function\[|^wasm-to-js|^js-to-wasm/);
  // V8 shares the wrappers between modules, so their URL may be another module's.
  const wrapper = (node) => named(node, /^wasm-to-js|^js-to-wasm/);
  // The loader imports the glue of such a module from a blob too; `stage` in it calls into it.
  const glueUrl = profile.nodes.find(
    (node) =>
      !wasm(node) &&
      node.callFrame.url.startsWith('blob:') &&
      named(node, /^stage$/) &&
      (node.children ?? []).some((id) => wasm(nodes.get(id))),
  )?.callFrame.url;
  const cost = { total: 0, js: 0, wasm: 0, engineWasm: 0, browser: 0, stage: 0, present: 0 };
  const modules = new Map();
  const called = new Map();
  const add = (map, key, ms) => map.set(key, (map.get(key) ?? 0) + ms);
  const visit = (node, call) => {
    if (!wasm(node) && node.callFrame.url === glueUrl && named(node, /^(stage|present)$/))
      call ??= node.callFrame.functionName;
    const ms = self.get(node.id) ?? 0;
    if (!named(node, /^\(idle\)$/)) {
      cost.total += ms;
      if (top) add(top, (wasm(node) ? 'wasm ' : '') + node.callFrame.functionName, ms);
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
  // The renderer's module is the one `stage` and `present` spend their time in.
  const [engine] = [...called].sort((a, b) => b[1] - a[1])[0] ?? [];
  cost.engineWasm = modules.get(engine) ?? 0;
  // V8 may inline `present` into its caller, so the module's own frames mark where it runs.
  const attribute = (node, staged, cause, inside) => {
    staged ||= !wasm(node) && node.callFrame.url === glueUrl && named(node, /^stage$/);
    const within = wasm(node) && !wrapper(node) && node.callFrame.url === engine;
    if (staged) cause ??= 'stage';
    // The work a function of the module does is that of the outermost named one above it.
    else if (within) cause ??= workNames.find(([, names]) => named(node, names))?.[0];
    inside ||= within;
    if (inside) {
      const kind = !within
        ? 'calls'
        : named(node, /wgpu_core|wgpu_hal|wgpu\[|naga\[|glow\[/)
          ? 'wgpu'
          : 'module';
      add(causes, (cause ?? 'other') + ' ' + kind, self.get(node.id) ?? 0);
    }
    for (const id of node.children ?? []) attribute(nodes.get(id), staged, cause, inside);
  };
  if (causes) attribute(profile.nodes[0]);
  // No glue was found to measure under: that is no time, and not a time of zero.
  if (!glueUrl) for (const name of ['engineWasm', 'stage', 'present']) delete cost[name];
  return cost;
}
async function frames() {
  const chosen = chosenScene();
  assert.ok(!chosen || Object.hasOwn(frameScenes, chosen), 'Choose ' + Object.keys(frameScenes));
  const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];
  async function measure(scene, profile) {
    const [key, go] = frameScenes[scene];
    const p = await open(key, profile, 2, 'renderMode=direct', countFrames, desk);
    try {
      await go(p);
      const cdp = await p.context().newCDPSession(p);
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
      await scrollFor(p, cdp, 4000);
      await cdp.send('Profiler.start');
      await p.evaluate(() => (window.frameCost.on = true));
      const sent = await scrollFor(p, cdp, 4000);
      const counts = await p.evaluate(() => ((window.frameCost.on = false), window.frameCost));
      const top = option('--top') ? new Map() : undefined;
      const causes = top && new Map();
      const cost = profileCost((await cdp.send('Profiler.stop')).profile, top, causes);
      assert.ok(counts.drawn > 20, scene + ' ' + profile + ' drew ' + counts.drawn + ' frames');
      const gaps = counts.raf.slice(1).map((time, index) => time - counts.raf[index]);
      const interval = median(gaps);
      const result = {
        drawn: counts.drawn,
        raf: counts.raf.length,
        // The share of animation callbacks that drew, of this run: a median of its own.
        share: +((counts.drawn * 100) / counts.raf.length).toFixed(1),
        wheels: counts.wheels,
        sent,
        interval: +interval.toFixed(2),
        late: +((gaps.filter((gap) => gap > interval * 1.5).length * 100) / gaps.length).toFixed(1),
        queries: +(counts.queries / counts.drawn).toFixed(1),
      };
      for (const [name, ms] of Object.entries(cost)) result[name] = +(ms / counts.drawn).toFixed(2);
      if (top) {
        const heaviest = [...top].sort((a, b) => b[1] - a[1]).slice(0, +option('--top'));
        result.top = heaviest.map(([name, ms]) => name + ' ' + (ms / counts.drawn).toFixed(3));
        result.top.push(
          'causes ' +
            JSON.stringify(
              Object.fromEntries(
                [...causes]
                  .sort((a, b) => b[1] - a[1])
                  .map(([name, ms]) => [name, +(ms / counts.drawn).toFixed(3)]),
              ),
            ),
        );
      }
      if (key === 'test') {
        const info = await state(p);
        assert.equal(info.profile, profile);
        assert.equal(info.path, 'direct');
        assert.deepEqual(info.failures, []);
        // What the display measured itself, where the app shows it.
        if (info.p95Ms.engineStage) result.stageP95 = +info.p95Ms.engineStage.toFixed(2);
        if (info.p95Ms.enginePresent) result.presentP95 = +info.p95Ms.enginePresent.toFixed(2);
      }
      return result;
    } finally {
      await p.close();
    }
  }
  // Each profile of the built samples, and of the other build when there is one.
  const builds = against ? ['', ' before'] : [''];
  const kinds = builds.flatMap((build) => profiles.map((profile) => [profile, build]));
  for (const scene of (chosen ? [chosen] : Object.keys(frameScenes)).filter((scene) =>
    shows(frameScenes[scene][0]),
  )) {
    const runs = new Map(kinds.map(([profile, build]) => [profile + build, []]));
    for (let i = 0; i < +(option('--runs') ?? 3); i++)
      for (let k = 0; k < profiles.length; k++)
        // A profile of one build right after the same profile of the other.
        for (const build of i % 2 ? builds.toReversed() : builds) {
          const profile = profiles[(i + k) % profiles.length];
          elsewhere = build !== '';
          const { top, ...result } = await measure(scene, profile).finally(
            () => (elsewhere = false),
          );
          runs.get(profile + build).push(result);
          console.log(scene, profile + build, JSON.stringify(result));
          if (top) console.log(top.join('\n'));
        }
    for (const [profile, results] of runs)
      console.log(
        scene,
        profile,
        'median',
        JSON.stringify(
          Object.fromEntries(
            Object.keys(results[0])
              // A number some run could not measure has no median.
              .filter((name) => results.every((result) => result[name] !== undefined))
              .map((name) => [name, median(results.map((result) => result[name]))]),
          ),
        ),
      );
  }
}
// What a frame asks of the GPU on each profile: `gpu [scene]`.
//
// The wrappers cost time, so these counts are kept apart from the times of `frames`.
//
// On WebGPU a frame is what was submitted since the `onSubmittedWorkDone` before, which the
// surface asks for once a frame, and holds a command buffer palettev recorded for each scene
// pass; the passes Urivf encodes itself carry its label. Counted with it are its submits, one
// for each scene, its render passes, the single-channel textures wider than 1000 pixels
// (palettev's clip masks of the Cupertino cards) made anew and written, the bytes written to
// single-channel textures and to all textures, and how often it called each of `gpuCalls`.
// `done` is how long that `onSubmittedWorkDone` took to settle, queueing in the browser
// included, and `waiting` the most of them open at once. Nothing is asked of the queue that
// the surface did not ask.
//
// On WebGL2 a frame is what was drawn between two animation callbacks: its draw calls, the
// framebuffers it bound, and the bytes it wrote to textures, those of one channel apart.
//
// `skipped` tells of the animation callbacks that drew nothing: how many there were, and how
// many of them came while two frames were still waiting for the GPU, which is the most a
// display hands it. On WebGL2 a frame waits from its fence until the app is told that the
// fence is signaled, and `done` is that time.
const gpuScenes = {
  ...frameScenes,
  // Both bars of the Cupertino home blur what scrolled under them, and only the activity
  // indicator moves: every frame draws cards of one size.
  still: [
    'cupertino',
    async (p) => {
      const [x, y] = await spot(p);
      await p.mouse.move(x, y);
      await p.mouse.wheel(0, 181);
      await delay(1200);
    },
    false,
  ],
  // The alert of the Cupertino home blurs the page under it, where the indicator turns.
  dialog: ['cupertino', (p) => tap(p, 'Show dialog', 900), false],
};
/** WebGPU calls counted for each frame. */
const gpuCalls = [
  ['GPUDevice', 'createBindGroup'],
  ['GPUDevice', 'createBuffer'],
  ['GPUDevice', 'createTexture'],
  ['GPUDevice', 'createCommandEncoder'],
  ['GPUTexture', 'createView'],
  ['GPUBuffer', 'mapAsync'],
  ['GPUBuffer', 'getMappedRange'],
  ['GPUQueue', 'writeBuffer'],
  ['GPUQueue', 'writeTexture'],
  ['GPUCommandEncoder', 'copyBufferToTexture'],
  ['GPUCommandEncoder', 'copyBufferToBuffer'],
  ['GPURenderPassEncoder', 'draw'],
  ['GPURenderPassEncoder', 'drawIndexed'],
  ['GPURenderPassEncoder', 'setBindGroup'],
  ['GPURenderPassEncoder', 'setPipeline'],
  ['GPURenderPassEncoder', 'setScissorRect'],
];
function countGpu(calls) {
  const counts = (window.gpuCost = {
    on: false,
    frames: [],
    gl: [],
    done: [],
    open: 0,
    waiting: 0,
    wheels: 0,
    raf: 0,
    drawn: 0,
    // Animation callbacks that drew nothing, and those of them two frames were waiting at.
    skipped: 0,
    held: 0,
    // Pictures of blurred shapes: made and destroyed while counting, and the bytes of those
    // there now and at most, at the five bytes a pixel the engine counts.
    pictures: { made: 0, destroyed: 0, bytes: 0, most: 0 },
  });
  let drew = false;
  // Frames still waiting for the GPU when the animation callback before began.
  let waited = 0;
  // What WebGL2 was asked since the animation callback before.
  let gl = { draws: 0, framebuffers: 0, uploads: 0, bytes: 0, maskBytes: 0 };
  const count = (type, names, hit) => {
    for (const name of type ? names : []) {
      const original = type.prototype[name];
      type.prototype[name] = function () {
        hit(arguments);
        return original.apply(this, arguments);
      };
    }
  };
  const GL = globalThis.WebGL2RenderingContext;
  count(
    GL,
    [
      'drawArrays',
      'drawElements',
      'drawArraysInstanced',
      'drawElementsInstanced',
      'drawRangeElements',
    ],
    () => {
      drew = true;
      gl.draws++;
    },
  );
  count(GL, ['bindFramebuffer'], () => gl.framebuffers++);
  // Bytes of a `width` by `height` upload of `format`: one channel, or four.
  const wrote = (width, height, format) => {
    const bytes = width * height * (format === 0x1903 ? 1 : 4);
    gl.uploads++;
    gl.bytes += bytes;
    if (format === 0x1903) gl.maskBytes += bytes;
  };
  count(GL, ['texSubImage2D'], (args) => wrote(args[4], args[5], args[6]));
  count(GL, ['texImage2D'], (args) => {
    if (args.length > 8 && args[8] !== null) wrote(args[3], args[4], args[6]);
  });
  // A frame of WebGL2 waits for the GPU from its fence until the app is told that the fence
  // is signaled: wgpu asks for its status, and CanvasKit's host waits on it for no time.
  const fences = new Map();
  const signaled = (sync) => {
    const from = fences.get(sync);
    if (from === undefined) return;
    fences.delete(sync);
    counts.open--;
    if (counts.on) counts.done.push(performance.now() - from);
  };
  const answer = (name, around) => {
    const original = GL?.prototype[name];
    if (!original) return;
    GL.prototype[name] = function (...args) {
      return around(original.apply(this, args), args);
    };
  };
  answer('fenceSync', (sync) => {
    if (sync) {
      fences.set(sync, performance.now());
      counts.open++;
      if (counts.on) counts.waiting = Math.max(counts.waiting, counts.open);
    }
    return sync;
  });
  // SYNC_STATUS is SIGNALED.
  answer('getSyncParameter', (value, [sync, name]) => {
    if (name === 0x9114 && value === 0x9119) signaled(sync);
    return value;
  });
  // ALREADY_SIGNALED or CONDITION_SATISFIED.
  answer('clientWaitSync', (status, [sync]) => {
    if (status === 0x911a || status === 0x911c) signaled(sync);
    return status;
  });
  answer('deleteSync', (none, [sync]) => (signaled(sync), none));
  const wheel = () => counts.on && counts.wheels++;
  addEventListener('wheel', wheel, { capture: true, passive: true });
  const tick = () => {
    if (counts.on) {
      counts.raf++;
      if (drew) counts.drawn++;
      else {
        counts.skipped++;
        if (waited >= 2) counts.held++;
      }
      if (gl.draws) counts.gl.push(gl);
    }
    waited = counts.open;
    gl = { draws: 0, framebuffers: 0, uploads: 0, bytes: 0, maskBytes: 0 };
    drew = false;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  if (!globalThis.GPUDevice) return;
  let passes = 0;
  let made = 0;
  let written = 0;
  let maskBytes = 0;
  let bytes = 0;
  let called = {};
  // The scenes, command buffers and submits of the frame so far.
  let sent = { scenes: 0, buffers: 0, submits: 0 };
  const scenes = new WeakSet();
  const masks = new WeakSet();
  // The size and label of the texture behind each view, and the targets of a frame's passes
  // in their order.
  const sizes = new WeakMap();
  const formats = new WeakMap();
  let targets = [];
  const wrap = (type, name, around) => {
    const original = type.prototype[name];
    type.prototype[name] = function (...args) {
      return around(original.apply(this, args), args, this);
    };
  };
  for (const [type, name] of calls)
    count(globalThis[type], [name], () => (called[name] = (called[name] ?? 0) + 1));
  wrap(GPUDevice, 'createTexture', (texture, [descriptor]) => {
    const width = descriptor.size.width ?? descriptor.size[0];
    if (descriptor.format === 'r8unorm' && width > 1000) {
      masks.add(texture);
      made++;
    }
    const height = descriptor.size.height ?? descriptor.size[1];
    const kind =
      descriptor.format === 'rgba8unorm' || descriptor.format === 'bgra8unorm'
        ? ''
        : ' ' + descriptor.format;
    formats.set(texture, descriptor.format);
    sizes.set(
      texture,
      width + 'x' + height + kind + (descriptor.label ? ' ' + descriptor.label : ''),
    );
    if (descriptor.label === 'Urivf palettev blurred shape') {
      const pictures = counts.pictures;
      const bytes = width * (descriptor.size.height ?? descriptor.size[1]) * 5;
      pictures.bytes += bytes;
      pictures.most = Math.max(pictures.most, pictures.bytes);
      if (counts.on) pictures.made++;
      const destroy = texture.destroy;
      texture.destroy = function () {
        pictures.bytes -= bytes;
        if (counts.on) pictures.destroyed++;
        return destroy.call(this);
      };
    }
    return texture;
  });
  wrap(GPUTexture, 'createView', (view, _, texture) => {
    sizes.set(view, sizes.get(texture) ?? 'canvas');
    return view;
  });
  wrap(GPUCommandEncoder, 'beginRenderPass', (pass, [descriptor]) => {
    passes++;
    const [color] = descriptor.colorAttachments;
    targets.push(sizes.get(color?.view) ?? 'none');
    return pass;
  });
  // The part of a single-channel texture each write fills, among the passes of its frame.
  const write = (to, size) => {
    const [width, height] = [size.width ?? size[0], size.height ?? size[1] ?? 1];
    const single = formats.get(to.texture) === 'r8unorm';
    bytes += width * height * (single ? 1 : 4);
    if (masks.has(to.texture)) written++;
    if (!single) return;
    maskBytes += width * height;
    targets.push('write ' + width + 'x' + height + ' of ' + sizes.get(to.texture));
  };
  wrap(GPUCommandEncoder, 'copyBufferToTexture', (none, [, to, size]) => (write(to, size), none));
  wrap(GPUQueue, 'writeTexture', (none, [to, , , size]) => (write(to, size), none));
  wrap(GPUCommandEncoder, 'finish', (buffer, _, encoder) => {
    if (!encoder.label.startsWith('Urivf')) scenes.add(buffer);
    return buffer;
  });
  const submit = GPUQueue.prototype.submit;
  GPUQueue.prototype.submit = function (buffers) {
    drew = true;
    const list = Array.from(buffers);
    sent.scenes += list.filter((buffer) => scenes.has(buffer)).length;
    sent.buffers += list.length;
    sent.submits++;
    return submit.call(this, list);
  };
  wrap(GPUQueue, 'onSubmittedWorkDone', (settled) => {
    if (counts.on && sent.scenes)
      counts.frames.push({
        ...sent,
        passes,
        made,
        written,
        maskBytes,
        bytes,
        called,
        targets: targets.join(', '),
      });
    sent = { scenes: 0, buffers: 0, submits: 0 };
    passes = made = written = maskBytes = bytes = 0;
    called = {};
    targets = [];
    const from = performance.now();
    counts.open++;
    if (counts.on) counts.waiting = Math.max(counts.waiting, counts.open);
    const end = () => {
      counts.open--;
      if (counts.on) counts.done.push(performance.now() - from);
    };
    settled.then(end, end);
    return settled;
  });
}
async function gpu() {
  const chosen = chosenScene();
  assert.ok(!chosen || Object.hasOwn(gpuScenes, chosen), 'Choose ' + Object.keys(gpuScenes));
  const at = (values, share) =>
    values.toSorted((a, b) => a - b)[
      Math.min(values.length - 1, Math.floor(values.length * share))
    ];
  const builds = against ? ['', ' before'] : [''];
  for (const name of chosen ? [chosen] : Object.keys(gpuScenes))
    for (const profile of profiles)
      for (const build of builds) {
        const [key, go, scrolls = true] = gpuScenes[name];
        if (!shows(key)) continue;
        const scene = name + ' ' + profile + build;
        elsewhere = build !== '';
        const p = await open(
          key,
          profile,
          +(option('--scale') ?? 2),
          'renderMode=direct',
          countGpu,
          desk,
          gpuCalls,
        ).finally(() => (elsewhere = false));
        try {
          await go(p);
          const cdp = await p.context().newCDPSession(p);
          if (scrolls) await scrollFor(p, cdp, 1600);
          await p.evaluate(() => (window.gpuCost.on = true));
          const sent = scrolls ? await scrollFor(p, cdp, 2200) : (await delay(600), 0);
          const counts = await p.evaluate(() => ((window.gpuCost.on = false), window.gpuCost));
          // What the renderer says of the textures it keeps of unchanged pictures: those kept
          // and their bytes, then pictures drawn from one, textures made and pictures drawn off
          // their place since the page opened, and the numbers of the last frame (see
          // `framePictures` of the render telemetry).
          const kept = await p.evaluate(() => {
            const told = window.stats?.();
            return told?.keptPictures && [told.keptPictures, told.framePictures];
          });
          const pace = {
            wheels: [sent, counts.wheels],
            drawn: [counts.drawn, counts.raf],
            skipped: [counts.skipped, counts.held],
            ...(kept ? { kept: kept[0], lastFrame: kept[1] } : {}),
          };
          if (!profile.endsWith('-webgpu')) {
            assert.ok(counts.gl.length > 20, scene + ' drew ' + counts.gl.length + ' frames');
            const middle = (name) =>
              at(
                counts.gl.map((frame) => frame[name]),
                0.5,
              );
            console.log(
              scene,
              JSON.stringify({
                frames: counts.gl.length,
                draws: middle('draws'),
                framebuffers: middle('framebuffers'),
                uploads: middle('uploads'),
                bytes: middle('bytes'),
                maskBytes: middle('maskBytes'),
                framesWritingMasks: counts.gl.filter((frame) => frame.maskBytes > 0).length,
                ...pace,
                done: [0.5, 0.95].map((share) => +at(counts.done, share).toFixed(1)),
                waiting: counts.waiting,
              }),
            );
            continue;
          }
          assert.ok(counts.frames.length > 20, scene + ' drew ' + counts.frames.length + ' frames');
          // Frames by how many scene passes they have, and the median of each count.
          const kinds = new Map();
          for (const frame of counts.frames)
            kinds.set(frame.scenes, [...(kinds.get(frame.scenes) ?? []), frame]);
          for (const [scenes, frames] of [...kinds].sort((a, b) => a[0] - b[0])) {
            const middle = (name) =>
              at(
                frames.map((frame) => frame[name]),
                0.5,
              );
            console.log(
              scene,
              JSON.stringify({
                scenes,
                frames: frames.length,
                submits: middle('submits'),
                buffers: middle('buffers'),
                passes: middle('passes'),
                masksMade: middle('made'),
                masksWritten: middle('written'),
                framesMakingMasks: frames.filter((frame) => frame.made > 0).length,
                bytes: middle('bytes'),
                maskBytes: middle('maskBytes'),
                framesWritingMasks: frames.filter((frame) => frame.maskBytes > 0).length,
              }),
            );
          }
          // How often a frame makes each call, the median over all frames.
          console.log(
            scene,
            JSON.stringify(
              Object.fromEntries(
                gpuCalls.map(([, name]) => [
                  name,
                  at(
                    counts.frames.map((frame) => frame.called[name] ?? 0),
                    0.5,
                  ),
                ]),
              ),
            ),
          );
          // How many frames took each number of render passes: a blurred shape drawn from its
          // picture leaves out the passes of its blur.
          const byPasses = new Map();
          for (const frame of counts.frames)
            byPasses.set(frame.passes, (byPasses.get(frame.passes) ?? 0) + 1);
          if (process.argv.includes('--targets'))
            for (const count of byPasses.keys())
              console.log(
                scene,
                count,
                counts.frames.find((frame) => frame.passes === count).targets,
              );
          console.log(
            scene,
            JSON.stringify({
              framesByPasses: Object.fromEntries([...byPasses].sort((a, b) => a[0] - b[0])),
              pictures: counts.pictures,
            }),
          );
          console.log(
            scene,
            JSON.stringify({
              ...pace,
              done: [0.5, 0.95].map((share) => +at(counts.done, share).toFixed(1)),
              waiting: counts.waiting,
            }),
          );
        } finally {
          await p.close();
        }
      }
}
// How evenly a profile draws while the app moves by itself: `pacing [scene]`.
//
// The page notes every animation callback: when it came, whether a WebGL2 draw call or a
// `GPUQueue.submit` ran before the next, and how long the callbacks the app asked for took in
// it. A scene tells which spans of that record count: the time after a finger was lifted, not
// the drag before, whose touches come less often than the screen draws; the time after a tap
// that opens a dialog or another tab; the time a wheel turned once every callback. Each span
// ends with the last frame drawn in it.
//
// Of the callbacks in those spans: `skipped` is the share that drew nothing and `run` the
// most of them in a row; `gap` the 95th and 99th hundredth and the longest of the times
// between two drawn frames; `work` the median, the 95th hundredth and the longest of the
// app's time in a callback; `over` how many took more than 8.3 and 16.7 ms.
function countPace() {
  // `ticks` holds `[time, drew, ms of the app's callbacks]` of each animation callback.
  const pace = (window.pace = { ticks: [], presses: [], releases: [] });
  let drew = false;
  let spent = 0;
  const wrap = (type, names) => {
    for (const name of type ? names : []) {
      const original = type.prototype[name];
      type.prototype[name] = function () {
        drew = true;
        return original.apply(this, arguments);
      };
    }
  };
  wrap(globalThis.WebGL2RenderingContext, [
    'drawArrays',
    'drawElements',
    'drawArraysInstanced',
    'drawElementsInstanced',
    'drawRangeElements',
  ]);
  wrap(globalThis.GPUQueue, ['submit']);
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) =>
    raf((time) => {
      const from = performance.now();
      try {
        callback(time);
      } finally {
        spent += performance.now() - from;
      }
    });
  // Asked for before the app's, so it runs first: what it finds is of the callback before.
  const tick = (time) => {
    const last = pace.ticks.at(-1);
    if (last) {
      last[1] = drew ? 1 : 0;
      last[2] = spent;
    }
    pace.ticks.push([time, 0, 0]);
    drew = false;
    spent = 0;
    raf(tick);
  };
  raf(tick);
  const note = (list) => () => list.push(performance.now());
  addEventListener('pointerdown', note(pace.presses), { capture: true, passive: true });
  addEventListener('pointerup', note(pace.releases), { capture: true, passive: true });
  addEventListener('pointercancel', note(pace.releases), { capture: true, passive: true });
  // Turns the wheel `step` CSS pixels at every animation callback for `ms`, back and forth,
  // so that every frame has something new to draw. Resolves with the span it took.
  pace.wheel = (ms, step) =>
    new Promise((resolve) => {
      const [x, y] = [Math.round(innerWidth / 2), Math.round(innerHeight * 0.7)];
      const target = document.elementFromPoint(x, y) ?? document.querySelector('canvas');
      const from = performance.now();
      let sent = 0;
      const send = () => {
        if (performance.now() - from >= ms) return resolve([from, performance.now()]);
        const deltaY = Math.floor(sent++ / 40) % 2 ? -step : step;
        target.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY,
            clientX: x,
            clientY: y,
            bubbles: true,
            cancelable: true,
          }),
        );
        raf(send);
      };
      raf(send);
    });
}
/** The time the page counts. */
const clock = (p) => p.evaluate(() => performance.now());
/** Flings the page six times, up and down in turns, and returns the spans after each. */
async function flings(p) {
  const cdp = await p.context().newCDPSession(p);
  // A desktop WebView takes touches only once it is told to.
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const [x, height] = await p.evaluate(() => [Math.round(innerWidth / 2), innerHeight]);
  const before = await p.evaluate(() => window.pace.releases.length);
  for (let i = 0; i < 6; i++) {
    const [from, to] = i % 2 ? [0.4, 0.7] : [0.7, 0.4];
    await touch('touchStart', [{ x, y: height * from }]);
    for (let step = 1; step <= 6; step++) {
      await delay(14);
      await touch('touchMove', [{ x, y: height * (from + ((to - from) * step) / 6) }]);
    }
    await touch('touchEnd', []);
    await delay(1100);
  }
  const { presses, releases } = await p.evaluate(() => window.pace);
  const spans = releases.slice(before).map((release) => {
    const next = presses.find((press) => press > release);
    return [release, Math.min(release + 1000, next ?? Infinity)];
  });
  assert.equal(spans.length, 6, 'six flings');
  return spans;
}
/** Clicks what has a label and returns the span of `ms` after it. */
async function act(p, label, ms = 500) {
  const shown = await labels(p);
  // A tab of a wide view names its place on a second line.
  const button = shown.find((each) => each[0]?.split('\n')[0] === label);
  assert.ok(button, 'No ' + label + ' among ' + shown.map((each) => each[0]));
  const from = await clock(p);
  await p.mouse.click(button[1], button[2]);
  await delay(ms);
  return [from, from + ms];
}
/**
 * Opens the menu of the renderers on the Settings tab of Cupertino 2 and closes it, and returns
 * the spans of both.
 */
async function pullDown(p) {
  const row = async () => (await labels(p)).find((each) => each[0]?.split('\n')[0] === 'Renderer');
  const middle = await p.evaluate(() => innerHeight / 2);
  // A row far below the view has no label yet.
  for (let i = 0; i < 8 && !((await row())?.[2] < middle); i++) await wheel(p, middle / 2);
  const shown = (await labels(p)).length;
  const opening = await act(p, 'Renderer', 900);
  assert.ok((await labels(p)).length > shown, 'The menu opened');
  const from = await clock(p);
  await p.keyboard.press('Escape');
  await delay(700);
  assert.equal((await labels(p)).length, shown, 'The menu closed');
  return [opening, [from, from + 700]];
}
/** Turns the wheel by parts of a device pixel for a while. */
const wheels = (p) => p.evaluate(() => window.pace.wheel(2500, 7)).then((span) => [span]);
const scaled = (dpr) => ({ viewport: { width: 960, height: 540 }, deviceScaleFactor: dpr });
/** A phone as dense as a Pixel 8, where a fling moves by parts of a pixel. */
const handheld = { ...phone, deviceScaleFactor: 2.625 };
// Each scene: its app, the page it runs in, and what it does, which returns the spans to
// judge, or groups of them by name.
const paceScenes = {
  'fling-testbed': ['test', handheld, flings],
  'fling-home': ['cupertino', handheld, flings],
  'fling-fonts': ['cupertino', handheld, async (p) => (await tap(p, 'Fonts', 900), flings(p))],
  'fling-blur': [
    'cupertino',
    handheld,
    async (p) => (await tap(p, 'Variable Blur', 900), flings(p)),
  ],
  dialog: [
    'cupertino',
    desk,
    async (p) => {
      const spans = [];
      for (let i = 0; i < 5; i++) {
        spans.push(await act(p, 'Show dialog'));
        spans.push(await act(p, 'Close'));
      }
      return spans;
    },
  ],
  'dialog-testbed': [
    'test',
    desk,
    async (p) => {
      const dpr = await p.evaluate(() => devicePixelRatio);
      await wheel(p, 1990 * dpr);
      const spans = [];
      for (let i = 0; i < 5; i++) {
        spans.push(await act(p, 'Show dialog', 600));
        spans.push(await act(p, 'Dismiss', 600));
      }
      return spans;
    },
  ],
  // The first time a tab shows, its glyphs and its kinds of draws are new to the renderer.
  tabs: [
    'cupertino',
    desk,
    async (p) => {
      const groups = { first: [], again: [] };
      for (const tab of ['Fonts', 'Variable Blur', 'Profile', 'Settings'])
        groups.first.push(await act(p, tab, 600));
      for (const tab of ['Components', 'Fonts', 'Variable Blur', 'Profile', 'Settings'])
        groups.again.push(await act(p, tab, 600));
      return groups;
    },
  ],
  // A menu grows out of its row over a blurred backdrop, with a wide shadow around it.
  menu: [
    'cupertino',
    desk,
    async (p) => {
      await act(p, 'Settings', 900);
      const groups = { first: await pullDown(p), again: [] };
      for (let i = 0; i < 3; i++) groups.again.push(...(await pullDown(p)));
      return groups;
    },
  ],
  // The tabs have their labels where the view is narrow enough for a bar of them.
  'tabs-testbed': [
    'test',
    { viewport },
    async (p) => {
      const groups = { first: [], again: [] };
      for (const tab of ['Typography', 'Color']) groups.first.push(await act(p, tab, 700));
      for (const tab of ['Components', 'Typography', 'Color'])
        groups.again.push(await act(p, tab, 700));
      return groups;
    },
  ],
  'wheel-home-1.25': ['cupertino', scaled(1.25), wheels],
  'wheel-home-1.5': ['cupertino', scaled(1.5), wheels],
  'wheel-fonts-1.25': [
    'cupertino',
    scaled(1.25),
    async (p) => (await tap(p, 'Fonts', 900), wheels(p)),
  ],
  'wheel-testbed-1.25': ['test', scaled(1.25), wheels],
  'wheel-testbed-1.5': ['test', scaled(1.5), wheels],
};
/** What `pacing` tells of the animation callbacks in `spans`. */
function paceOf(ticks, spans) {
  const at = (values, share) =>
    values.length
      ? values.toSorted((a, b) => a - b)[
          Math.min(values.length - 1, Math.floor(values.length * share))
        ]
      : 0;
  let [frames, skipped, run, over8, over16] = [0, 0, 0, 0, 0];
  const gaps = [];
  const work = [];
  for (const [from, to] of spans) {
    const within = ticks.filter(([time]) => time >= from && time < to);
    // From the first frame the span drew to the last.
    const first = within.findIndex((tick) => tick[1]);
    const last = within.findLastIndex((tick) => tick[1]);
    if (first < 0) continue;
    let [idle, before] = [0, undefined];
    for (const [time, drew, ms] of within.slice(first, last + 1)) {
      frames++;
      if (ms > 8.3) over8++;
      if (ms > 16.7) over16++;
      if (!drew) {
        skipped++;
        run = Math.max(run, ++idle);
        continue;
      }
      idle = 0;
      work.push(ms);
      if (before !== undefined) gaps.push(time - before);
      before = time;
    }
  }
  const round = (value) => +value.toFixed(1);
  return {
    frames,
    skipped: frames ? +((skipped * 100) / frames).toFixed(1) : 0,
    run,
    gap95: round(at(gaps, 0.95)),
    gap99: round(at(gaps, 0.99)),
    gapMost: round(Math.max(0, ...gaps)),
    work50: round(at(work, 0.5)),
    work95: round(at(work, 0.95)),
    workMost: round(Math.max(0, ...work)),
    over8,
    over16,
  };
}
async function pacing() {
  const chosen = chosenScene();
  const names = Object.keys(paceScenes).filter(
    (name) => (!chosen || name.startsWith(chosen)) && shows(paceScenes[name][0]),
  );
  assert.ok(names.length, 'Choose ' + Object.keys(paceScenes));
  const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];
  const runs = +(option('--runs') ?? 3);
  const builds = against ? ['', ' before'] : [''];
  async function measure(name, profile) {
    const [key, device, go] = paceScenes[name];
    const p = await open(key, profile, 2, 'renderMode=direct', countPace, device);
    try {
      // The GPU takes a second for the first frames of a page, in which it draws nothing
      // more: a page that draws by itself is past that once it has drawn some frames.
      const drawing = () => window.pace.ticks.filter((tick) => tick[1]).length >= 30;
      await p.waitForFunction(drawing, undefined, { timeout: 2500 }).catch(() => {});
      const spans = await go(p);
      await delay(200);
      const { ticks, interval } = await p.evaluate(() => {
        const ticks = window.pace.ticks;
        const gaps = ticks.slice(1).map((tick, index) => tick[0] - ticks[index][0]);
        return { ticks, interval: gaps.sort((a, b) => a - b)[gaps.length >> 1] };
      });
      const groups = Array.isArray(spans) ? { '': spans } : spans;
      return Object.entries(groups).map(([group, spans]) => [
        group,
        { ...paceOf(ticks, spans), interval: +interval.toFixed(2) },
      ]);
    } finally {
      await p.close();
    }
  }
  if (attached)
    console.log(
      'view',
      JSON.stringify(
        await attached.page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]),
      ),
    );
  for (const name of names) {
    const results = new Map();
    for (let i = 0; i < runs; i++)
      for (let k = 0; k < profiles.length; k++)
        for (const build of i % 2 ? builds.toReversed() : builds) {
          const profile = profiles[(i + k) % profiles.length];
          elsewhere = build !== '';
          const groups = await measure(name, profile).finally(() => (elsewhere = false));
          for (const [group, result] of groups) {
            const row = [name, group, profile + build].filter(Boolean).join(' ');
            results.set(row, [...(results.get(row) ?? []), result]);
            console.log(row, JSON.stringify(result));
          }
        }
    for (const [row, list] of [...results].sort())
      console.log(
        row,
        'median',
        JSON.stringify(
          Object.fromEntries(
            Object.keys(list[0]).map((name) => [name, median(list.map((each) => each[name]))]),
          ),
        ),
      );
  }
}
// The render pipelines the samples make: `pipelines`.
//
// A palettev surface asks ahead for the pipelines its renderer lists and for those of the
// effects it is given, the page compiles them beside the frames (`pipelines.ts`), and a frame
// that needs one still being compiled waits. `pipelines` opens each sample on WebGPU with
// nothing kept and reads the counts the page keeps: the first screen makes no pipeline inside
// a frame, no effect's pipeline is ever made in one, and a second visit makes none that
// nothing had asked for. It prints how many pipelines each tour made inside frames and how
// many of those asked for ahead it never drew with. On WebGL2 nothing is made ahead, and it
// checks that a surface links no more programs than its first frame needs.
const journalKey = 'urivf:palettev:pipelines';
/** Scrolls the page down and back. */
const scrolled = async (p) => (await wheel(p, 700), await wheel(p, -300));
const pipelineTours = {
  cupertino: [
    desk,
    async (p) => {
      await scrolled(p);
      const tabs = ['Profile', 'Variable Blur', 'Fonts', 'Upload', 'Settings'];
      for (const tab of ['Components', ...tabs]) {
        await act(p, tab, 800);
        await scrolled(p);
        if (tab !== 'Components') continue;
        await act(p, 'Show dialog', 900);
        await act(p, 'Close', 700);
      }
      await pullDown(p);
    },
  ],
  // In the dark the text of a menu is added to what is under it.
  'cupertino-dark': [
    { ...desk, colorScheme: 'dark' },
    async (p) => {
      await act(p, 'Settings', 900);
      await pullDown(p);
    },
    'cupertino',
  ],
  test: [
    { viewport },
    async (p) => {
      for (const tab of ['Components', 'Typography', 'Color']) {
        await act(p, tab, 800);
        for (let i = 0; i < 3; i++) await wheel(p, 3800);
      }
    },
  ],
  // The scene effects of the Testbed: WGSL effects of the app and of Material.
  scene: [
    { viewport },
    async (p) => {
      await tap(p, 'Platform views', 900);
      await tap(p, 'Open Host services');
      await tap(p, 'Open scene effects', 850);
    },
    'test',
  ],
  alpha: [{ viewport }, () => delay(600)],
  // The water follows the pointer with an effect of its own.
  sea: [
    { viewport },
    async (p) => {
      for (let x = 200; x <= 700; x += 100) {
        await p.mouse.move(x, 300 + (x % 200));
        await delay(120);
      }
      await delay(600);
    },
  ],
};
async function pipelines() {
  /** Effect pipelines each sample asked for ahead. */
  const effects = {};
  for (const [name, [device, tour, key = name]] of Object.entries(pipelineTours)) {
    if (!shows(key)) continue;
    const errors = [];
    // What the browser is asked to make at once is made inside a frame, and what it is asked
    // to make beside the frames was asked for ahead. The module handles GPU errors itself.
    const watch = () => {
      const seen = (window.seen = { inFrames: [], contents: [], ahead: [], errors: [] });
      const { createRenderPipeline, createRenderPipelineAsync } = GPUDevice.prototype;
      const named = (descriptor) => {
        const { vertex, fragment, depthStencil, primitive, label } = descriptor;
        const [target] = fragment.targets;
        return [
          label,
          vertex.entryPoint,
          fragment.entryPoint,
          target.format,
          primitive?.topology,
          depthStencil && 'stencil ' + depthStencil.stencilFront?.compare,
          target.blend && target.blend.color.srcFactor + '/' + target.blend.color.dstFactor,
        ]
          .filter(Boolean)
          .join(' ');
      };
      // What tells one pipeline from another: its settings, and its shaders by their labels.
      const content = (descriptor) =>
        JSON.stringify(descriptor, (_, member) =>
          member instanceof GPUShaderModule || member instanceof GPUPipelineLayout
            ? member.label
            : member,
        );
      GPUDevice.prototype.createRenderPipeline = function (descriptor) {
        seen.inFrames.push(named(descriptor));
        seen.contents.push(content(descriptor));
        return createRenderPipeline.call(this, descriptor);
      };
      GPUDevice.prototype.createRenderPipelineAsync = function (descriptor) {
        seen.ahead.push(named(descriptor));
        return createRenderPipelineAsync.call(this, descriptor);
      };
      const { requestDevice } = GPUAdapter.prototype;
      GPUAdapter.prototype.requestDevice = async function (...rest) {
        const device = await requestDevice.apply(this, rest);
        device.addEventListener('uncapturederror', ({ error }) => seen.errors.push(error.message));
        return device;
      };
    };
    const p = await open(key, 'palettev-webgpu', 2, 'renderMode=direct', watch, device);
    p.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
    /**
     * What the browser was asked for, and what the page counted where the sample hands its
     * telemetry out: the two tell the same.
     */
    const read = async () => {
      const seen = await p.evaluate(() => window.seen);
      const { pipelines, failures, effects } = (await state(p)) ?? {};
      if (key === 'test' || key === 'cupertino') {
        assert.ok(pipelines, name + ' counts its pipelines');
        assert.deepEqual(failures, [], name);
        assert.equal(pipelines.late + pipelines.unseen, seen.inFrames.length, name);
      }
      assert.deepEqual(seen.errors, [], name + ' drew with a pipeline the GPU refused');
      return { ...seen, counts: pipelines, appEffects: effects?.appPrograms };
    };
    /** The pipelines the page keeps for its next visit: those made inside a frame. */
    const journal = async () => {
      // The journal is written two seconds after it last changed.
      await delay(2600);
      return p.evaluate(
        ([key]) => JSON.parse(localStorage.getItem(key)).pipelines.length,
        [journalKey],
      );
    };
    const first = await read();
    assert.deepEqual(
      first.inFrames,
      [],
      name + ' made pipelines inside the frames of its first screen',
    );
    await tour(p);
    const toured = await read();
    const kept = await journal();
    // Two surfaces that each made the same pipeline keep it once.
    assert.ok(kept <= toured.inFrames.length && (kept > 0 || !toured.inFrames.length), name);
    // A frame waits for the pipeline of an effect it names, so none is made inside one. A
    // variant of the renderer's list may be: one drawn before its turn to be compiled came.
    assert.deepEqual(
      toured.inFrames.filter((made) => made.startsWith('Urivf effect')),
      [],
      name + ' made the pipeline of an effect where it was first drawn',
    );
    effects[name] = toured.ahead.filter((asked) => asked.startsWith('Urivf effect ')).length;
    if (name === 'scene') assert.ok(toured.appEffects > 0, 'the scene draws effects of the app');

    // A second visit compiles what the first one kept before its first frame: what a frame
    // of the first visit made, none of the second does. Another variant may come too early
    // on this visit, and is kept in turn.
    await p.reload();
    await p.locator('[aria-label]').first().waitFor({ state: 'attached', timeout: 12000 });
    await delay(800);
    assert.deepEqual((await read()).inFrames, [], name + ' again');
    await tour(p);
    const second = await read();
    assert.deepEqual(
      second.contents.filter((content) => toured.contents.includes(content)),
      [],
      name + ' made pipelines inside frames again',
    );
    assert.ok(second.inFrames.length <= toured.inFrames.length, name);
    assert.equal(await journal(), kept + new Set(second.contents).size, name);
    if (second.counts) assert.equal(second.counts.unseen, 0, name);
    assert.deepEqual(errors, [], name);
    const row = ({ counts, ahead, inFrames }) =>
      counts
        ? [
            `asked ahead ${counts.declared}`,
            `drawn ${counts.ahead}`,
            `late ${counts.late}`,
            `unseen ${counts.unseen}`,
            `never drawn ${counts.declared - counts.ahead - counts.late}`,
          ].join(', ')
        : `asked ahead ${ahead.length}, made in frames ${inFrames.length}`;
    console.log(name, 'first visit:', row(toured), '| kept', kept);
    console.log(name, 'second visit:', row(second));
    for (const made of toured.inFrames) console.log('  made in a frame:', made);
    for (const made of second.inFrames) console.log('  on the second visit:', made);
    await p.close();
  }
  // The Shallow Water draws with effects of its own, which the page asked for as well.
  if (effects.sea !== undefined && effects.alpha !== undefined)
    assert.ok(effects.sea > effects.alpha, 'no effect of the Shallow Water was asked for ahead');
  if (!shows('cupertino')) return;
  // WebGL2 links a program where its pipeline is made, and wgpu links one for every pipeline:
  // nothing is made ahead there, so a surface links what its first frame draws with and no
  // more. With the renderer's list made ahead it linked 90.
  const links = () => {
    window.linked = 0;
    const context = WebGL2RenderingContext.prototype;
    const { linkProgram } = context;
    context.linkProgram = function (...rest) {
      window.linked++;
      return linkProgram.apply(this, rest);
    };
    for (const name of Object.getOwnPropertyNames(context)) {
      if (!/^draw(Arrays|Elements|Range)/.test(name)) continue;
      const draw = context[name];
      context[name] = function (...rest) {
        window.linkedByFirstDraw ??= window.linked;
        return draw.apply(this, rest);
      };
    }
  };
  const p = await open('cupertino', 'palettev-webgl2', 2, 'renderMode=direct', links, desk);
  const linked = await p.evaluate(() => window.linkedByFirstDraw);
  console.log('webgl2 linked', linked, 'programs by the first draw');
  assert.ok(linked > 0 && linked < 30, 'WebGL2 linked ' + linked + ' programs by the first draw');
  assert.deepEqual((await state(p)).failures, []);
  await p.close();
}
/** Stops the app this run started, with the processes of its WebView. */
const stop = () => {
  if (started?.pid)
    execFileSync('taskkill', ['/pid', String(started.pid), '/t', '/f'], { stdio: 'ignore' });
  started = undefined;
};
const timer = setTimeout(() => void browser.close().finally(stop), 3_600_000);
try {
  const suites = {
    panels,
    testbed,
    cupertino,
    magnifier,
    overscroll,
    screen,
    effects,
    paths,
    benchmark,
    frames,
    gpu,
    pacing,
    pipelines,
  };
  const name = process.argv[2] ?? 'panels';
  assert.ok(Object.hasOwn(suites, name), 'Choose ' + Object.keys(suites).join(', '));
  await suites[name]();
} finally {
  clearTimeout(timer);
  await browser.close();
  stop();
  for (const s of servers.values()) s.close();
}
