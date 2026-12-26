// SPDX-License-Identifier: BSD-3-Clause
// Which `@urivf/sdk/fetch` an app receives. The Web build must not contain the native one, and a
// native app must not fall back to the browser's, neither in a release nor on the dev server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { build, createServer } from 'vite';
import { verifyModules } from '../src/config.mjs';
import { removeDirectory } from '../../cli/src/publication.mjs';

const repository = fs.realpathSync.native(path.resolve(import.meta.dirname, '../../../../..'));
const sdk = path.join(repository, 'Urivf/sdk');
const temporary = fs.realpathSync.native(os.tmpdir());
let app, value;
before(() => {
  app = fs.mkdtempSync(path.join(temporary, 'urivf-fetch-module-'));
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(app, name)), { recursive: true });
    fs.writeFileSync(path.join(app, name), text);
  };
  fs.mkdirSync(path.join(app, 'node_modules/@urivf'), { recursive: true });
  fs.symlinkSync(sdk, path.join(app, 'node_modules/@urivf/sdk'), 'junction');
  write('index.html', '<script type="module" src="/main.js"></script>');
  write(
    'main.js',
    `import { fetch } from '@urivf/sdk/fetch';
import { load } from 'client-library';
globalThis.app = { fetch, load };`,
  );
  // A published package may call the SDK too. The dev server bundles such packages in advance.
  write(
    'node_modules/client-library/package.json',
    '{ "name": "client-library", "type": "module", "main": "index.js" }',
  );
  write(
    'node_modules/client-library/index.js',
    `import { fetch } from '@urivf/sdk/fetch'; export const load = (url) => fetch(url);`,
  );
  value = {
    app,
    roots: {
      '@urivf/sdk': sdk,
      '@tauri-apps/api': fs.realpathSync.native(
        path.join(repository, 'node_modules/@tauri-apps/api'),
      ),
    },
  };
});
after(() => {
  fs.rmSync(path.join(app, 'node_modules/@urivf/sdk'), { recursive: false, force: true });
  removeDirectory(app, temporary);
});
const configuration = (target) => ({
  root: app,
  configFile: false,
  logLevel: 'error',
  cacheDir: path.join(app, '.urivf/vite', target),
  plugins: [verifyModules(value, target)],
  optimizeDeps: { exclude: ['@urivf/sdk'] },
  server: {
    middlewareMode: true,
    hmr: false,
    ws: false,
    watch: null,
    fs: { allow: [app, repository] },
  },
});

for (const target of ['web', 'native']) {
  test(target + ' release', async () => {
    const { output } = await build({ ...configuration(target), build: { write: false } });
    const modules = output
      .flatMap(({ modules }) => Object.keys(modules ?? {}))
      .map((file) => file.replaceAll('\\', '/'));
    const code = output.map(({ code }) => code ?? '').join('');
    const native = target === 'native';
    assert.equal(
      modules.some((file) => file.endsWith('/backends/tauri-fetch.js')),
      native,
    );
    assert.equal(
      modules.some((file) => file.endsWith('/sdk/dist/fetch.js')),
      !native,
    );
    assert.equal(/urivf-platform|__TAURI_INTERNALS__/.test(code), native);
  });

  test(target + ' dev server', async (t) => {
    const server = await createServer(configuration(target));
    t.after(() => server.close());
    const imported = async (url) => {
      const { code } = await server.transformRequest(url);
      return [...code.matchAll(/["']([^"']+)["']/g)].map(([, name]) => name);
    };
    const expected = target === 'native' ? '/backends/tauri-fetch.js' : '/sdk/dist/fetch.js';
    const main = await imported('/main.js');
    assert.ok(
      main.some((name) => name.endsWith(expected)),
      main.join('\n'),
    );
    const library = main.find((name) => name.includes('client-library'));
    assert.match(library, /\/\.urivf\/vite\//);
    await server.environments.client.depsOptimizer?.scanProcessing;
    const names = await imported(library);
    assert.ok(
      names.some((name) => name.endsWith(expected)),
      names.join('\n'),
    );
  });
}

test('a web app cannot name the native module', async () => {
  const entry = path.join(app, 'wrong.js');
  fs.writeFileSync(entry, `import '@urivf/sdk/backends/tauri-fetch';`);
  await assert.rejects(
    build({ ...configuration('web'), build: { write: false, rollupOptions: { input: entry } } }),
    /Web target cannot import/,
  );
});
