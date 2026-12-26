// SPDX-License-Identifier: BSD-3-Clause
// The dev server answers for the page and the runtime files itself. Without the headers of the
// Vite server on them the document is not isolated, although every module Vite serves has them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createServer } from 'vite';
import { defineConfig } from '@urivf/sdk/runtime/config';
import { crossOriginIsolationHeaders, frontendSession } from '../src/config.mjs';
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

async function responses(t, target, headers) {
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
    server: { host: '127.0.0.1', port: 0, headers },
  });
  t.after(() => server.close());
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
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
