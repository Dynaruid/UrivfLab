// SPDX-License-Identifier: BSD-3-Clause
// What `@urivf/sdk/fetch` promises an app in a native build. A real browser supplies Request,
// Response and streams, and the test answers the commands that Rust would. The Rust side has its
// own tests against real servers in Urivf/platform/tauri/fetch_tests.rs.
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

const temporary = fs.realpathSync(os.tmpdir());
let directory, browser, app, script;
before(async () => {
  directory = fs.mkdtempSync(path.join(temporary, 'urivf-fetch-'));
  const module = (name) =>
    JSON.stringify(
      fileURLToPath(new URL(`../dist/${name}.js`, import.meta.url)).replaceAll('\\', '/'),
    );
  const entry = path.join(directory, 'fixture.mjs');
  fs.writeFileSync(
    entry,
    `import { fetch as nativeFetch } from ${module('backends/tauri-fetch')};
import { fetch as webFetch } from ${module('fetch')};
import { pickedFile } from ${module('runtime/device-file')};
import { readImageUrl } from ${module('runtime/image-loading')};
window.fixture = { nativeFetch, webFetch, pickedFile, readImageUrl };`,
  );
  await build({
    root: directory,
    configFile: false,
    logLevel: 'error',
    build: { lib: { entry, formats: ['es'], fileName: 'fixture' } },
  });
  script = fs.readFileSync(path.join(directory, 'dist/fixture.mjs'), 'utf8');
  app = http.createServer((request, response) => {
    if (request.url === '/echo') {
      response.writeHead(200, { 'X-Type': request.headers['content-type'] ?? '' });
      return request.pipe(response);
    }
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>app');
  });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  app?.close();
  if (directory) removeDirectory(directory, temporary);
});

/**
 * Opens a page whose commands `host` answers: `host.head` and `host.pieces` are the response, and
 * `host.calls` keeps what the page sent. A piece that is a function answers for itself.
 */
async function open(t, options) {
  const context = await browser.newContext(options);
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto('http://localhost:' + app.address().port);
  await page.evaluate(() => {
    const host = (window.host = { calls: [], pieces: [], head: {} });
    const decode = (message) => {
      if (!(message instanceof Uint8Array)) return message;
      const length = new DataView(message.buffer).getUint32(0, true);
      const text = new TextDecoder();
      return {
        ...JSON.parse(text.decode(message.subarray(4, 4 + length))),
        binary: text.decode(message.subarray(4 + length)),
      };
    };
    window.__TAURI_INTERNALS__ = {
      async invoke(name, message) {
        const command = name.replace('plugin:urivf-platform|fetch_', '');
        const input = decode(message);
        host.calls.push({ command, ...input });
        if (command === 'send') {
          const { url } = input;
          const head = { status: 200, statusText: 'OK', url, redirected: false, headers: [] };
          return { ...head, body: true, ...(await host.head) };
        }
        if (command === 'read') {
          const piece = host.pieces.shift() ?? '';
          return typeof piece === 'function' ? piece() : new TextEncoder().encode(piece).buffer;
        }
      },
    };
    /** What a promise fails with, in a form that leaves the page. */
    window.failure = (promise) =>
      promise.then(
        () => 'no failure',
        (error) => ({ name: error.name, message: error.message, code: error.cause?.code }),
      );
  });
  await page.addScriptTag({ content: script, type: 'module' });
  await page.waitForFunction(() => !!window.fixture);
  return page;
}

test('a request keeps the headers of the app and the encoding of the browser', async (t) => {
  const page = await open(t);
  const sent = await page.evaluate(async () => {
    const { nativeFetch } = window.fixture;
    const headers = { Cookie: 'a=1', Referer: 'https://app.test/', 'User-Agent': 'App/1' };
    await nativeFetch('https://api.test/items#part', { headers });
    const form = new FormData();
    form.append('name', 'value');
    await nativeFetch('https://api.test/form', { method: 'post', body: form });
    const request = new Request('https://api.test/text', { method: 'PUT', body: 'text' });
    await nativeFetch(request, { redirect: 'manual' });
    return { calls: window.host.calls, agent: navigator.userAgent };
  });
  const [items, form, text] = sent.calls;
  assert.deepEqual(Object.fromEntries(items.headers), {
    cookie: 'a=1',
    referer: 'https://app.test/',
    'user-agent': 'App/1',
  });
  assert.equal(items.method + ' ' + items.redirect, 'GET follow');
  const type = Object.fromEntries(form.headers)['content-type'];
  assert.match(type, /^multipart\/form-data; boundary=/);
  assert.ok(form.binary.startsWith('--' + type.split('boundary=')[1]));
  assert.equal(form.method, 'POST');
  assert.equal(Object.fromEntries(form.headers)['user-agent'], sent.agent);
  assert.equal(text.binary + ' ' + text.method + ' ' + text.redirect, 'text PUT manual');
  assert.equal(new Set(sent.calls.map(({ id }) => id)).size, 3);
});

test('a response has its address and every Set-Cookie, also when it is cloned', async (t) => {
  const page = await open(t);
  const result = await page.evaluate(async () => {
    window.host.head = {
      status: 201,
      statusText: 'Created',
      url: 'https://cdn.test/final#part',
      redirected: true,
      headers: [
        ['content-type', 'application/json'],
        ['set-cookie', 'a=1; Path=/'],
        ['set-cookie', 'b=2'],
      ],
    };
    window.host.pieces = ['{"value"', ':1}'];
    const response = await window.fixture.nativeFetch('https://api.test/start');
    const copy = response.clone();
    const read = async (value) => ({
      status: value.status + ' ' + value.statusText + ' ' + value.ok,
      url: value.url,
      redirected: value.redirected,
      cookies: value.headers.getSetCookie(),
      response: value instanceof Response,
      json: await value.json(),
      used: value.bodyUsed,
    });
    return [await read(response), await read(copy)];
  });
  for (const value of result)
    assert.deepEqual(value, {
      status: '201 Created true',
      url: 'https://cdn.test/final',
      redirected: true,
      cookies: ['a=1; Path=/', 'b=2'],
      response: true,
      json: { value: 1 },
      used: true,
    });
});

test('the body is asked for only while the app reads it', async (t) => {
  const page = await open(t);
  const result = await page.evaluate(async () => {
    const { host, fixture } = window;
    const commands = () => host.calls.map(({ command }) => command).join(' ');
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
    host.pieces = ['one', 'two', 'three'];
    const response = await fixture.nativeFetch('https://api.test/large');
    await settle();
    const steps = [commands()];
    const reader = response.body.getReader();
    const first = await reader.read();
    await settle();
    steps.push(commands());
    await reader.cancel();
    await settle();
    steps.push(commands());
    host.head = { status: 204, statusText: 'No Content', body: false };
    const empty = await fixture.nativeFetch('https://api.test/empty');
    return { steps, first: new TextDecoder().decode(first.value), empty: empty.body };
  });
  assert.deepEqual(result, {
    steps: ['send', 'send read', 'send read cancel'],
    first: 'one',
    empty: null,
  });
});

test('an abort stops every stage with its own reason', async (t) => {
  const page = await open(t);
  const result = await page.evaluate(async () => {
    const { host, fixture, failure } = window;
    const never = new Promise(() => {});
    const reason = (name) => Object.assign(new Error('Reason of ' + name), { name });
    const run = async (stage, start) => {
      host.calls = [];
      host.head = {};
      const controller = new AbortController();
      const result = failure(start(controller));
      await new Promise((resolve) => setTimeout(resolve, 20));
      controller.abort(reason(stage));
      const { name } = await result;
      return name + ': ' + host.calls.map(({ command }) => command).join(' ');
    };
    const load = (signal) => fixture.nativeFetch('https://api.test/', { signal });
    return [
      await run('Early', async (controller) => {
        controller.abort(reason('Early'));
        return load(controller.signal);
      }),
      await run('Connecting', ({ signal }) => {
        host.head = never;
        return load(signal);
      }),
      ...(await ['text', 'json', 'arrayBuffer', 'blob', 'bytes', 'formData'].reduce(
        async (previous, method) => [
          ...(await previous),
          await run(method, async ({ signal }) => {
            host.head = { headers: [['content-type', 'multipart/form-data; boundary=b']] };
            host.pieces = ['part', () => never];
            return (await load(signal))[method]();
          }),
        ],
        [],
      )),
      await run('Clone', async ({ signal }) => {
        host.pieces = ['part', () => never];
        return (await load(signal)).clone().text();
      }),
      await run('Between', async (controller) => {
        host.pieces = ['part'];
        const reader = (await load(controller.signal)).body.getReader();
        await reader.read();
        controller.abort(reason('Between'));
        return reader.read();
      }),
      await run('Ended', async (controller) => {
        host.pieces = ['all'];
        await (await load(controller.signal)).text();
      }),
    ];
  });
  assert.deepEqual(result, [
    'Early: ',
    'Connecting: send cancel',
    ...['text', 'json', 'arrayBuffer', 'blob', 'bytes', 'formData', 'Clone'].map(
      (name) => name + ': send read read cancel',
    ),
    'Between: send read cancel',
    'undefined: send read read',
  ]);
});

test('a lost network is a TypeError that names its cause', async (t) => {
  const page = await open(t);
  const result = await page.evaluate(async () => {
    const { host, fixture, failure } = window;
    const load = () => fixture.nativeFetch('https://api.test/');
    const lost = { code: 'network', message: 'connection reset' };
    host.head = Promise.reject({ code: 'tls', message: 'unknown issuer' });
    const connecting = await failure(load());
    host.head = {};
    host.pieces = ['part', () => Promise.reject(lost)];
    const text = await failure(load().then((response) => response.text()));
    host.pieces = ['part', () => Promise.reject(lost)];
    const reader = (await load()).body.getReader();
    await reader.read();
    return [connecting, text, await failure(reader.read())];
  });
  const lost = {
    name: 'TypeError',
    message: 'Failed to fetch: connection reset',
    code: 'network',
  };
  assert.deepEqual(result, [
    { name: 'TypeError', message: 'Failed to fetch: unknown issuer', code: 'tls' },
    lost,
    lost,
  ]);
});

test('an option that cannot be honored fails before anything is sent', async (t) => {
  const page = await open(t);
  const result = await page.evaluate(async () => {
    const { host, fixture, failure } = window;
    const messages = [];
    for (const init of [
      { credentials: 'include' },
      { integrity: 'sha256-AAAA' },
      { keepalive: true },
      { referrer: '/page' },
      { headers: { Host: 'other.test' } },
      { headers: { 'Content-Length': '1' } },
      { body: 'GET has no body' },
    ]) {
      const { name, message } = await failure(fixture.nativeFetch('https://api.test/', init));
      messages.push(name + ': ' + message);
    }
    for (const init of [{ credentials: 'omit' }, { mode: 'no-cors' }, { cache: 'no-store' }])
      await fixture.nativeFetch('https://api.test/', init);
    return { messages, sent: host.calls.length };
  });
  for (const [index, expected] of [
    /Set-Cookie/,
    /integrity/,
    /keepalive/,
    /Referer header/,
    /host header/,
    /content-length header/,
    /body/,
  ].entries()) {
    assert.match(result.messages[index], /^TypeError: /);
    assert.match(result.messages[index], expected);
  }
  assert.equal(result.sent, 3);
});

test('the addresses of the app stay in the browser', async (t) => {
  const page = await open(t);
  const result = await page.evaluate(async () => {
    const { host, fixture } = window;
    const blob = URL.createObjectURL(new Blob(['blob']));
    const own = [];
    for (const url of ['/echo', location.origin + '/echo'])
      own.push(await (await fixture.nativeFetch(url, { method: 'POST', body: 'own' })).text());
    for (const url of [blob, 'data:,data']) own.push(await (await fixture.nativeFetch(url)).text());
    return { own, sent: host.calls.length };
  });
  assert.deepEqual(result, { own: ['own', 'own', 'blob', 'data'], sent: 0 });
});

test('a picked file is sent by its path, and the browser sends its own', async (t) => {
  const page = await open(t);
  const result = await page.evaluate(async () => {
    const { host, fixture } = window;
    let reads = 0;
    const scope = { run: (action) => action(), cancelWith: () => assert.fail() };
    const picked = (origin) =>
      fixture.pickedFile(
        scope,
        'a.txt',
        4,
        async () => {
          reads++;
          return new TextEncoder().encode('read');
        },
        undefined,
        origin,
      );
    const init = { method: 'POST', headers: { 'Content-Type': 'text/plain' } };
    const native = picked('C:\\files\\a.txt');
    await fixture.nativeFetch('https://api.test/', { ...init, body: native });
    const [{ file, binary, method, headers }] = host.calls;
    const result = { file, binary, method, type: Object.fromEntries(headers)['content-type'] };
    const before = reads;
    // The app's own server is reached through the browser, which needs the bytes.
    const own = await fixture.nativeFetch('/echo', { ...init, body: native });
    const blob = picked(new Blob(['blob'], { type: 'text/csv' }));
    const web = await fixture.webFetch('/echo', { method: 'POST', body: blob });
    return {
      ...result,
      before,
      own: await own.text(),
      web: (await web.text()) + ' ' + web.headers.get('x-type'),
      reads,
    };
  });
  assert.deepEqual(result, {
    file: 'C:\\files\\a.txt',
    binary: '',
    method: 'POST',
    type: 'text/plain',
    before: 0,
    own: 'read',
    web: 'blob text/csv',
    reads: 1,
  });
});

test('Android receives text and answers with number arrays', async (t) => {
  const userAgent = 'Mozilla/5.0 (Linux; Android 16; sdk) AppleWebKit/537.36 Chrome/133.0.0.0';
  const page = await open(t, { userAgent });
  const result = await page.evaluate(async () => {
    const { host, fixture, failure } = window;
    const bytes = Uint8Array.from({ length: 100_000 }, (_, index) => index);
    host.pieces = [() => [104, 105]];
    const response = await fixture.nativeFetch('https://api.test/', {
      method: 'POST',
      body: bytes,
    });
    const sent = Uint8Array.from(atob(host.calls[0].body), (character) => character.charCodeAt(0));
    const text = await response.text();
    const large = { method: 'POST', body: new Uint8Array(16 * 1024 * 1024 + 1) };
    const { name, message } = await failure(fixture.nativeFetch('https://api.test/', large));
    return {
      text,
      same: sent.length === bytes.length && sent.every((value, index) => value === bytes[index]),
      refused: name + ': ' + message,
      sent: host.calls.filter(({ command }) => command === 'send').length,
    };
  });
  const { refused, ...rest } = result;
  assert.deepEqual(rest, { text: 'hi', same: true, sent: 1 });
  assert.match(refused, /^TypeError: .*16 MiB/);
});

test('a response that the app drops unread gives its connection back', async (t) => {
  const page = await open(t);
  const session = await page.context().newCDPSession(page);
  await page.evaluate(async () => {
    await window.fixture.nativeFetch('https://api.test/dropped');
    window.kept = await window.fixture.nativeFetch('https://api.test/kept');
  });
  const cancelled = () =>
    page.evaluate(() => {
      const sent = window.host.calls.filter(({ command }) => command === 'send');
      return window.host.calls
        .filter(({ command }) => command === 'cancel')
        .map(({ id }) => sent.find((call) => call.id === id).url);
    });
  const deadline = Date.now() + 10_000;
  while (!(await cancelled()).length && Date.now() < deadline) {
    await session.send('HeapProfiler.collectGarbage');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.deepEqual(await cancelled(), ['https://api.test/dropped']);
});

test('a network image is read through the fetch of the host', async (t) => {
  const page = await open(t);
  const result = await page.evaluate(async () => {
    const { host, fixture } = window;
    host.head = { headers: [['content-length', '9']] };
    host.pieces = ['image', 'data'];
    const progress = [];
    const signal = { throwIfCanceled() {}, addListener: () => ({ dispose() {} }) };
    const bytes = await fixture.readImageUrl(
      'https://images.test/a.png',
      { Referer: 'https://app.test/' },
      signal,
      ({ cumulativeBytesLoaded, expectedTotalBytes }) =>
        progress.push(cumulativeBytesLoaded + '/' + expectedTotalBytes),
      fixture.nativeFetch,
    );
    return {
      text: new TextDecoder().decode(bytes),
      progress,
      referer: Object.fromEntries(host.calls[0].headers).referer,
    };
  });
  assert.deepEqual(result, {
    text: 'imagedata',
    progress: ['5/9', '9/9'],
    referer: 'https://app.test/',
  });
});
