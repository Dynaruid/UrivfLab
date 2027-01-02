// SPDX-License-Identifier: BSD-3-Clause
// The dev server answers for the page and the runtime files itself. Without the headers of the
// Vite server on them the document is not isolated, although every module Vite serves has them.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http2 from 'node:http2';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createServer } from 'vite';
import { defineConfig } from '@urivf/sdk/runtime/config';
import { crossOriginIsolationHeaders, frontendSession } from '../src/config.mjs';
import { devCertificate } from '../../cli/src/dev-certificate.mjs';
import { removeDirectory } from '../../cli/src/publication.mjs';

const timeout = 1_200_000;
const repository = fs.realpathSync.native(path.resolve(import.meta.dirname, '../../../../..'));
const temporary = fs.realpathSync.native(os.tmpdir());
let app, value;
before(() => {
  app = fs.mkdtempSync(path.join(temporary, 'urivf-dev-headers-'));
  const write = (name, text) => {
    const file = path.join(app, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  write('src/index.tsx', 'export {};');
  write('web/index.html', '<head></head><script type="module" src="/src/index.tsx"></script>');
  value = {
    app,
    runner: app,
    name: 'dev-headers',
    version: '0.1.0',
    config: defineConfig({
      schema: 'urivf.app/v5',
      name: 'Headers',
      appEntry: './src/index.tsx',
      assets: [],
      platforms: ['web', 'windows'],
      targets: { web: {}, native: { identifier: 'dev.urivf.headers' } },
    }),
    roots: {
      '@urivf/core': path.join(repository, 'Urivf'),
      '@urivf/sdk': path.join(repository, 'Urivf/sdk'),
      vite: fs.realpathSync.native(path.join(repository, 'node_modules/vite')),
    },
    runtime: {
      runtime: [{ file: { id: 'canvaskit.js' }, bytes: Buffer.from('export {};') }],
      manifest: {},
      license: write('LICENSE.txt', 'license'),
    },
  };
});
after(() => removeDirectory(app, temporary));

async function serve(t, target, options) {
  const session = frontendSession(
    value,
    target,
    { identity: { sourceId: 'source' }, files: new Map() },
    { dev: true, os: 'windows' },
  );
  const server = await createServer({
    root: app,
    configFile: false,
    logLevel: 'error',
    cacheDir: path.join(app, '.urivf/vite', target),
    plugins: session.plugins,
    optimizeDeps: { noDiscovery: true },
    server: { host: '127.0.0.1', port: 0, ...options },
  });
  t.after(() => server.close());
  await server.listen();
  return '127.0.0.1:' + server.httpServer.address().port;
}

async function responses(t, target, headers) {
  const origin = 'http://' + (await serve(t, target, { headers }));
  const found = {};
  for (const [name, options] of [
    ['/'],
    ['/index.html', { method: 'HEAD' }],
    ['/runtime/canvaskit.js'],
    ['/src/index.tsx'],
  ]) {
    const response = await fetch(origin + name, options);
    await response.arrayBuffer();
    assert.equal(response.status, 200, name);
    found[name] = response.headers;
  }
  assert.equal(found['/'].get('content-type'), 'text/html; charset=utf-8');
  assert.equal(found['/runtime/canvaskit.js'].get('cache-control'), 'no-store');
  return found;
}

test('only a web build that asks for it expands its view', { timeout }, async () => {
  const expands = async (target, web) => {
    const { plugins } = frontendSession(
      { ...value, config: { ...value.config, targets: { ...value.config.targets, web } } },
      target,
      {
        identity: { sourceId: 'source' },
        files: new Map([['runtime/backend/backend_bg.wasm', Buffer.alloc(0)]]),
      },
      { dev: true, os: 'windows' },
    );
    for (const plugin of plugins.flat()) {
      const id = await plugin.resolveId?.('virtual:urivf-backend');
      const source = id && (await plugin.load(id));
      if (source) return JSON.parse(/frontend = (.*);/.exec(source)[1]).expandableView;
    }
    throw new Error('The frontend module is missing');
  };
  assert.equal(await expands('web', {}), undefined);
  assert.equal(await expands('web', { expandableView: false }), undefined);
  assert.equal(await expands('web', { expandableView: true }), true);
  assert.equal(await expands('native', { expandableView: true }), undefined);
});

for (const target of ['web', 'native']) {
  test(target + ' dev server isolates the page it writes', { timeout }, async (t) => {
    const found = await responses(t, target, crossOriginIsolationHeaders);
    for (const [name, headers] of Object.entries(found))
      for (const [header, expected] of Object.entries(crossOriginIsolationHeaders))
        assert.equal(headers.get(header), expected, name + ' ' + header);
  });

  test(target + ' dev server of an app that opts out', { timeout }, async (t) => {
    const found = await responses(t, target, undefined);
    for (const [name, headers] of Object.entries(found))
      for (const header of Object.keys(crossOriginIsolationHeaders))
        assert.equal(headers.get(header), null, name + ' ' + header);
  });
}

// A browser speaks HTTP/2 with this server, which has no Host header.
test('the dev server over HTTPS', { timeout }, async (t) => {
  const https = devCertificate(app, '127.0.0.1');
  const host = await serve(t, 'web', { headers: crossOriginIsolationHeaders, https });
  // Trusts this certificate only, and checks that it names the address.
  const session = http2.connect('https://' + host, { ca: https.cert });
  t.after(() => session.destroy());
  const status = async (path, headers) => {
    const request = session.request({ ':path': path, ...headers });
    request.resume().end();
    const [response] = await once(request, 'response');
    return response[':status'];
  };
  for (const name of ['/', '/runtime/canvaskit.js', '/src/index.tsx'])
    assert.equal(await status(name), 200, name);
  const reload = (origin) => status('/reload', { ':method': 'POST', origin });
  assert.equal(await reload('https://' + host), 204);
  assert.equal(await reload('https://other.test'), 403);
});
