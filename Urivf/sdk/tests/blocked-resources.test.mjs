// SPDX-License-Identifier: BSD-3-Clause
// What an app shows and reports when isolation or its content security policy blocks an external
// resource. Two real servers are needed: the browser decides from headers and origins.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';
import { removeDirectory } from '../tooling/cli/src/publication.mjs';

const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};
const image = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>';
const listen = (handler) =>
  new Promise((resolve) => {
    const server = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(server));
  });
const bundle = async (directory, mode) => {
  const module = (name) =>
    JSON.stringify(
      fileURLToPath(new URL(`../dist/backends/browser/${name}.js`, import.meta.url)).replaceAll(
        '\\',
        '/',
      ),
    );
  const entry = path.join(directory, 'fixture.mjs');
  fs.writeFileSync(
    entry,
    `import { DomPlatformViews } from ${module('platform-views')};
import { superviseBlockedResources } from ${module('blocked-resources')};
window.fixture = { DomPlatformViews, superviseBlockedResources };`,
  );
  await build({
    root: directory,
    configFile: false,
    logLevel: 'error',
    define: { __URIVF_BUILD_MODE__: JSON.stringify(mode) },
    build: {
      lib: { entry, formats: ['es'], fileName: mode },
      emptyOutDir: false,
    },
  });
  return fs.readFileSync(path.join(directory, 'dist', mode + '.mjs'), 'utf8');
};

const temporary = fs.realpathSync(os.tmpdir());
let directory, browser, outside, app, external, script, release;
let headers = {};
let head = '';
before(async () => {
  directory = fs.mkdtempSync(path.join(temporary, 'urivf-blocked-'));
  script = await bundle(directory, 'debug');
  release = await bundle(directory, 'release');
  outside = await listen(({ url }, response) => {
    const type = url.endsWith('.svg') ? 'image/svg+xml' : url.endsWith('.css') ? 'text/css' : '';
    response.writeHead(200, {
      'Content-Type': type || 'text/html',
      ...(url.startsWith('/corp') ? { 'Cross-Origin-Resource-Policy': 'cross-origin' } : {}),
    });
    response.end(type === 'image/svg+xml' ? image : type ? '' : '<p>outside</p>');
  });
  external = 'http://127.0.0.1:' + outside.address().port;
  app = await listen((_request, response) => {
    response.writeHead(200, { ...headers, 'Content-Type': 'text/html' });
    response.end(`<!doctype html><title>app</title>${head}<body>`);
  });
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  outside?.close();
  app?.close();
  if (directory) removeDirectory(directory, temporary);
});

/** Opens a page with these headers and gives it `window.open(url, options)` for iframe views. */
async function open(t, pageHeaders, { ownsDocument = true, early = '', code = script } = {}) {
  headers = pageHeaders;
  head = early;
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto('http://localhost:' + app.address().port);
  await page.evaluate(
    ([source]) => {
      const element = document.createElement('script');
      element.type = 'module';
      element.textContent = source;
      document.head.append(element);
    },
    [code],
  );
  await page.waitForFunction(() => !!window.fixture);
  await page.evaluate((ownsDocument) => {
    const { DomPlatformViews, superviseBlockedResources } = window.fixture;
    const owner = { id: 'main', generation: 1 };
    const viewport = document.createElement('div');
    viewport.style.cssText = 'position:relative;width:600px;height:400px';
    document.body.append(viewport);
    const create = ({ document, creationParams: { url, credentialless, nested } }) => {
      const frame = document.createElement('iframe');
      frame.style.border = '0';
      if (credentialless) frame.setAttribute('credentialless', '');
      frame.src = url;
      if (!nested) return { element: frame };
      const element = document.createElement('div');
      frame.style.cssText = 'position:absolute;left:20px;top:50px;width:120px;height:90px;border:0';
      element.append(frame);
      return { element };
    };
    const state = (window.state = { reports: [], opened: [] });
    const factories = {
      frame: { create },
      custom: {
        create,
        createBlockedNotice: ({ document, resource }) =>
          Object.assign(document.createElement('b'), { textContent: 'Custom ' + resource.url }),
      },
      failing: {
        create,
        createBlockedNotice() {
          throw new Error('Expected notice failure');
        },
      },
    };
    const views = (state.views = new DomPlatformViews(viewport, owner, factories, ({ exception }) =>
      state.reports.push({ message: exception.message }),
    ));
    views.openUrl = (url) => state.opened.push(url);
    state.stop = superviseBlockedResources(window, {
      ownsDocument,
      report: ({ name, message, resource }) => state.reports.push({ name, message, ...resource }),
      blockFrame: (resource) => views.blockFrame(resource),
    });
    const parts = [];
    let sequence = 0;
    window.open = async (url, options = {}) => {
      const ready = Promise.withResolvers();
      const view = views.registry.reserve(
        options.type ?? 'frame',
        { url, ...options },
        ({ kind }) => kind === 'ready' && ready.resolve(),
        () => {},
      );
      view.start();
      const { instanceId } = view.identity;
      const bounds = { x: 200 * parts.length, y: 0, width: 200, height: 200 };
      parts.push({ view: { instanceId, bounds, clip: bounds, visible: true } });
      await Promise.race([ready.promise, new Promise((resolve) => setTimeout(resolve, 200))]);
      views.commit(
        { owner, sequence: ++sequence },
        { scene: { parts, input: [] }, layers: [], split: true },
      );
      return instanceId;
    };
    window.read = () =>
      Array.from(document.querySelectorAll('[data-urivf-platform-view]'), (view) => {
        const notice = view.querySelector('[data-urivf-blocked-frame]');
        const frame = view.querySelector('iframe');
        const box = (element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return [x, y, width, height].map(Math.round).join();
        };
        return {
          text:
            notice && Array.from(notice.querySelectorAll('strong,span,b'), (e) => e.textContent),
          covers: notice && box(notice) === box(frame),
          inert: frame.inert,
        };
      });
  }, ownsDocument);
  return page;
}
const notices = (page) =>
  page.evaluate(() => window.read().map(({ text }) => (text ? text.join(' | ') : null)));
/** A policy report arrives in a later task, so wait for the expected notices. */
async function expectNotices(page, expected) {
  let seen;
  for (let attempt = 0; attempt < 50; attempt++) {
    seen = await notices(page);
    if (seen.length === expected.length && seen.every((text, i) => !!text === !!expected[i])) break;
    await page.waitForTimeout(40);
  }
  assert.equal(seen.length, expected.length);
  for (const [index, url] of expected.entries())
    if (url) assert.ok(seen[index]?.includes(url), `${seen[index]} names ${url}`);
    else assert.equal(seen[index], null);
}
const reports = (page) => page.evaluate(() => window.state.reports);

test('an isolated app covers a blocked page and offers to open it outside', async (t) => {
  const page = await open(t, isolation);
  const url = external + '/page?a=1#part';
  const id = await page.evaluate((url) => window.open(url), url);
  await expectNotices(page, [url]);
  const [view] = await page.evaluate(() => window.read());
  assert.equal(view.covers, true);
  assert.equal(view.inert, true);
  assert.match(view.text.join(), /This page cannot be shown here.*does not allow this app/);
  const [report, ...more] = await reports(page);
  assert.deepEqual(more, []);
  assert.equal(report.name, 'BlockedResourceError');
  assert.deepEqual([report.url, report.destination, report.policy], [url, 'iframe', 'isolation']);
  assert.match(report.message, /credentialless/);
  await page.click('[data-urivf-blocked-frame] button');
  assert.deepEqual(await page.evaluate(() => window.state.opened), [url]);

  // Keyboard users reach the notice instead of the covered frame.
  const focused = await page.evaluate((platformViewId) => {
    const before = document.createElement('button');
    const node = document.createElement('div');
    document.body.append(before, node);
    before.focus();
    window.state.views.syncSemantics([{ element: before }, { element: node, platformViewId }]);
    const handled = window.state.views.handleTab(new KeyboardEvent('keydown', { key: 'Tab' }));
    return [handled, document.activeElement.textContent];
  }, id);
  assert.deepEqual(focused, [true, 'Open in browser']);

  // The notice follows the address of the frame, and the frame gets its own state back.
  await page.evaluate(() => (document.querySelector('iframe').src = location.href));
  await expectNotices(page, [null]);
  assert.equal((await page.evaluate(() => window.read()))[0].inert, false);
  await page.evaluate((url) => (document.querySelector('iframe').src = url), url);
  await expectNotices(page, [url]);
  assert.equal(await page.locator('[data-urivf-blocked-resources]').count(), 0);
});

test('a page without its own embedder policy is covered, a credentialless one loads', async (t) => {
  const page = await open(t, isolation);
  await page.evaluate(async (external) => {
    await window.open(external + '/corp-page');
    await window.open(external + '/free', { credentialless: true });
  }, external);
  await expectNotices(page, [external + '/corp-page', null]);
  await page.waitForTimeout(200);
  await expectNotices(page, [external + '/corp-page', null]);
});

test('a content security policy names only the origin and the right frame is covered', async (t) => {
  const page = await open(t, {
    'Content-Security-Policy': `default-src 'self' 'unsafe-inline'; frame-src 'self' ${external}/allowed`,
  });
  await page.evaluate(async (external) => {
    await window.open(external + '/allowed');
    await window.open(external + '/one');
  }, external);
  await expectNotices(page, [null, external + '/one']);
  assert.match((await notices(page))[1], /This app does not allow pages from this address/);
  // Two blocked at once, one of them inside a larger control.
  await page.evaluate(
    (external) =>
      Promise.all([
        window.open(external + '/two', { nested: true }),
        window.open(external + '/three', { type: 'custom' }),
      ]),
    external,
  );
  await expectNotices(page, [null, external + '/one', external + '/two', external + '/three']);
  const views = await page.evaluate(() => window.read());
  assert.deepEqual(
    views.map(({ covers }) => covers),
    [null, true, true, true],
  );
  assert.deepEqual(views[3].text, ['Custom ' + external + '/three']);
  // A notice of the app that throws gives way to the default one.
  await page.evaluate((url) => window.open(url, { type: 'failing' }), external + '/four');
  await expectNotices(page, [
    null,
    ...['/one', '/two', '/three', '/four'].map((path) => external + path),
  ]);
  assert.equal(
    (await reports(page)).filter(({ message }) => message === 'Expected notice failure').length,
    1,
  );
  // The notice stays on a frame that the app moves or resizes.
  await page.evaluate(() => {
    const frame = document.querySelectorAll('iframe')[2];
    frame.style.width = '90px';
    frame.style.left = '40px';
  });
  await page.waitForTimeout(100);
  assert.equal((await page.evaluate(() => window.read()))[2].covers, true);
});

test('other blocked resources are reported once and listed only in a debug build', async (t) => {
  const early = `<link rel="stylesheet" href="${external}/early.css">`;
  const load = (page) =>
    page.evaluate(async (external) => {
      const add = (url) =>
        new Promise((resolve) => {
          const image = new Image();
          image.onload = image.onerror = resolve;
          image.src = url;
          document.body.append(image);
        });
      await add(external + '/a.svg');
      await add(external + '/a.svg');
      await add(external + '/corp.svg');
      await new Promise((resolve) => setTimeout(resolve, 300));
    }, external);
  const blocked = (all) => all.map(({ destination, url }) => destination + ' ' + url).toSorted();
  const expected = [`image ${external}/a.svg`, `style ${external}/early.css`];
  const panel = '[data-urivf-blocked-resources]';

  const page = await open(t, isolation, { early });
  await load(page);
  assert.deepEqual(blocked(await reports(page)), expected);
  assert.equal(await page.locator(panel + ' li').count(), 2);
  await page.click(panel + ' button');
  assert.equal(await page.locator(panel).count(), 0);

  // Android sends this policy too. It reports the same resource a second time.
  const android = await open(
    t,
    { ...isolation, 'Document-Isolation-Policy': 'isolate-and-require-corp' },
    { early },
  );
  await load(android);
  assert.deepEqual(blocked(await reports(android)), expected);
  await android.evaluate(() => window.state.stop());
  assert.equal(await android.locator(panel).count(), 0);

  const csp = await open(
    t,
    { 'Content-Security-Policy': "default-src 'self' 'unsafe-inline'" },
    { early },
  );
  await load(csp);
  assert.deepEqual(blocked(await reports(csp)), [
    `image ${external}/a.svg`,
    `image ${external}/corp.svg`,
    `style ${external}/early.css`,
  ]);

  const shipped = await open(t, isolation, { early, code: release });
  await load(shipped);
  assert.deepEqual(blocked(await reports(shipped)), expected);
  assert.equal(await shipped.locator(panel).count(), 0);
  assert.equal(script.includes('debug build'), true);
  assert.equal(release.includes('debug build'), false);

  // A view inside another site's page does not answer for the rest of that page.
  const embedded = await open(t, isolation, { early, ownsDocument: false });
  await load(embedded);
  assert.deepEqual(await reports(embedded), []);
  await embedded.evaluate((url) => window.open(url), external + '/page');
  await expectNotices(embedded, [external + '/page']);
  assert.equal((await reports(embedded)).length, 1);
});
