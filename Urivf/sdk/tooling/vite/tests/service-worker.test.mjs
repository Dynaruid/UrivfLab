// SPDX-License-Identifier: BSD-3-Clause
// The service worker of a PWA build, run against a fake cache storage and network.
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { test } from 'node:test';
import vm from 'node:vm';
import { acceptsGzip } from '../src/content.mjs';
import { optionalRuntime } from '../src/release.mjs';
import { serviceWorker } from '../src/service-worker.mjs';

const timeout = 1_200_000;
const scope = 'https://app.test/';
const record = (path, body, extra) => ({
  path,
  bytes: Buffer.byteLength(body),
  sha256: createHash('sha256').update(body).digest('hex'),
  ...extra,
});
/** One browser profile: its HTTP cache and its cache storage outlive a service worker. */
function profile() {
  const http = new Map(),
    stores = new Map(),
    network = new Map(),
    loads = [];
  const load = (url) => {
    loads.push(url.slice(scope.length));
    if (!network.has(url)) return new Response('', { status: 404 });
    http.set(url, network.get(url));
    return new Response(network.get(url));
  };
  const open = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      match: async (url) => store.get(url)?.clone(),
      put: async (url, response) => void store.set(url, response),
    };
  };
  return {
    http,
    network,
    /** The files that came over the network since the last call. */
    loads: () => loads.splice(0).sort(),
    saved: () =>
      [...stores.values()]
        .flatMap((store) => [...store.keys()].map((url) => url.slice(scope.length)))
        .sort(),
    publish(files) {
      for (const [path, body] of Object.entries(files)) network.set(scope + path, body);
    },
    /** Installs and activates a worker, and returns how it answers a page. */
    async start(files) {
      const listeners = {};
      const context = {
        self: {
          registration: { scope },
          clients: { claim: async () => {} },
          addEventListener: (type, listener) => (listeners[type] = listener),
        },
        caches: {
          open: async (name) => open(name),
          keys: async () => [...stores.keys()],
          delete: async (name) => stores.delete(name),
        },
        async fetch(url, { cache = 'default' } = {}) {
          if (http.has(url) && ['force-cache', 'only-if-cached'].includes(cache))
            return new Response(http.get(url));
          if (cache === 'only-if-cached') throw new TypeError('Failed to fetch');
          return load(url);
        },
        crypto: webcrypto,
        ...{ URL, Response, Headers, AbortSignal, Uint8Array, Promise, Map, Error },
      };
      vm.runInNewContext(serviceWorker('app', files), context);
      const run = async (type) => {
        let work;
        listeners[type]({ waitUntil: (promise) => (work = promise) });
        await work;
      };
      await run('install');
      await run('activate');
      return async (path) => {
        const pending = [];
        let answer;
        listeners.fetch({
          request: { method: 'GET', mode: 'cors', destination: '', url: scope + path },
          respondWith: (promise) => (answer = promise),
          waitUntil: (promise) => pending.push(promise),
        });
        const response = await answer;
        await Promise.all(pending);
        return response.type === 'error' ? null : response.text();
      };
    },
  };
}
const app = { 'chunks/app.js': 'app', 'index.html': 'page', 'runtime/skia.wasm': 'skia' };
const femtovg = {
  'runtime/femtovg/manifest.json': '{}',
  'runtime/femtovg/femtovg.wasm': 'femtovg',
};
const inventory = [
  ...Object.entries(app).map(([path, body]) => record(path, body)),
  ...Object.entries(femtovg).map(([path, body]) => record(path, body, { optional: true })),
];
const everything = [...Object.keys(app), ...Object.keys(femtovg)].sort();

test('an install takes what the page has loaded from the HTTP cache', { timeout }, async () => {
  const browser = profile();
  browser.publish({ ...app, ...femtovg });
  browser.http.set(scope + 'chunks/app.js', 'app');
  browser.http.set(scope + 'runtime/skia.wasm', 'skia');
  const answer = await browser.start(inventory);
  assert.deepEqual(browser.loads(), ['index.html']);
  assert.deepEqual(browser.saved(), Object.keys(app).sort());
  assert.equal(await answer('runtime/skia.wasm'), 'skia');
  assert.deepEqual(browser.loads(), []);
});

test('a stale copy in the HTTP cache is loaded again', { timeout }, async () => {
  const browser = profile();
  browser.publish({ ...app, ...femtovg });
  browser.http.set(scope + 'runtime/skia.wasm', 'an earlier release');
  const answer = await browser.start(inventory);
  assert.ok(browser.loads().includes('runtime/skia.wasm'));
  assert.equal(await answer('runtime/skia.wasm'), 'skia');
});

test('an install rejects a file whose bytes are wrong', { timeout }, async () => {
  const browser = profile();
  browser.publish({ ...app, ...femtovg, 'runtime/skia.wasm': 'broken' });
  await assert.rejects(browser.start(inventory), /integrity mismatch: runtime\/skia\.wasm/);
  assert.deepEqual(browser.saved(), []);
});

test('another renderer is saved at its first use', { timeout }, async () => {
  const browser = profile();
  browser.publish({ ...app, ...femtovg });
  const answer = await browser.start(inventory);
  assert.deepEqual(browser.saved(), Object.keys(app).sort());
  browser.loads();
  for (const [path, body] of Object.entries(femtovg)) assert.equal(await answer(path), body);
  assert.deepEqual(browser.loads(), Object.keys(femtovg).sort());
  assert.deepEqual(browser.saved(), everything);
  browser.network.clear();
  browser.http.clear();
  for (const [path, body] of Object.entries(femtovg)) assert.equal(await answer(path), body);
});

test('an optional file that cannot be loaded is a network error', { timeout }, async () => {
  const browser = profile();
  browser.publish({ ...app, ...femtovg });
  const answer = await browser.start(inventory);
  browser.network.set(scope + 'runtime/femtovg/femtovg.wasm', 'broken');
  assert.equal(await answer('runtime/femtovg/femtovg.wasm'), null);
  assert.deepEqual(browser.saved(), Object.keys(app).sort());
});

test('a renderer the first visit opened is ready offline', { timeout }, async () => {
  const browser = profile();
  browser.publish({ ...app, ...femtovg });
  for (const [path, body] of Object.entries(femtovg)) browser.http.set(scope + path, body);
  await browser.start(inventory);
  assert.deepEqual(browser.saved(), everything);
});

test('a new release keeps the renderer an earlier one saved', { timeout }, async () => {
  const browser = profile();
  browser.publish({ ...app, ...femtovg });
  const answer = await browser.start(inventory);
  for (const path of Object.keys(femtovg)) await answer(path);
  browser.http.clear();
  const next = { 'runtime/femtovg/femtovg.wasm': 'femtovg 2' };
  browser.publish(next);
  const updated = await browser.start(
    inventory.map((file) =>
      next[file.path] ? record(file.path, next[file.path], { optional: true }) : file,
    ),
  );
  assert.deepEqual(browser.saved(), everything);
  browser.network.clear();
  browser.http.clear();
  assert.equal(await updated('runtime/femtovg/femtovg.wasm'), 'femtovg 2');
});

test('the runtime of the renderer an app does not start with is optional', () => {
  const files = [
    'chunks/index.js',
    'licenses/canvaskit-BSD-3-Clause.txt',
    'runtime/backend/backend_bg.wasm',
    'runtime/canvaskit.js',
    'runtime/canvaskit.wasm',
    'runtime/native-manifest.json',
    'runtime/bento.wasm',
    'runtime/femtovg/manifest.json',
    'runtime/femtovg/femtovg-web.wasm',
    'runtime/graphite/manifest.json',
    'runtime/graphite/graphite-web.wasm',
  ];
  assert.deepEqual(files.filter(optionalRuntime('ganesh-webgl2')), files.slice(7));
  for (const profile of ['femtovg-webgpu', 'femtovg-webgl2'])
    assert.deepEqual(files.filter(optionalRuntime(profile)), [
      ...files.slice(3, 6),
      ...files.slice(9),
    ]);
  assert.deepEqual(files.filter(optionalRuntime('graphite-webgpu')), [
    ...files.slice(3, 6),
    ...files.slice(7, 9),
  ]);
});

test('a server sends gzip only to a client that admits it', () => {
  for (const header of ['gzip', 'deflate, gzip;q=0.5, br', 'GZIP ; q=1.0'])
    assert.equal(acceptsGzip(header), true, header);
  for (const header of [undefined, '', 'br', 'gzip;q=0', 'br, gzip; q=0.000', 'x-gzip2'])
    assert.equal(acceptsGzip(header), false, header);
});
