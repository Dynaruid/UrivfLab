// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { parse } from 'smol-toml';
import { execute } from '../sdk/tooling/cli/src/commands.mjs';
import { ensureDirectory, removeDirectory } from '../sdk/tooling/cli/src/publication.mjs';
import { mediaType } from '../sdk/tooling/vite/src/content.mjs';

if (!process.argv.includes('--child')) {
  await execute(process.execPath, [import.meta.filename, '--child'], { timeout: 1_200_000 });
  process.exit(0);
}
const root = path.resolve(import.meta.dirname, '../..');
const temp = ensureDirectory(path.join(root, '.tmp'));
const stage = fs.realpathSync(fs.mkdtempSync(path.join(temp, 'work-starter-')));
const packageDirectory = path.join(stage, 'packages');
const app = path.join(stage, 'app');
const sourceCli = path.join(root, 'Urivf/sdk/tooling/cli/src/main.mjs');
const installedCli = path.join(app, 'node_modules/@urivf/cli/src/main.mjs');
const env =
  process.platform === 'win32'
    ? { ...process.env, LOCALAPPDATA: ensureDirectory(path.join(stage, 'local')) }
    : process.env;
const cli = (...args) => execute(process.execPath, [installedCli, ...args], { cwd: app, env });
const npmAt = (cwd, ...args) =>
  process.platform === 'win32'
    ? execute('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], { cwd })
    : execute('npm', args, { cwd });
const npm = (...args) => npmAt(app, ...args);

async function addGeneratedPackage() {
  const directory = path.join(stage, 'greetings');
  await cli('create-package', directory, '--name', '@sample/greetings');
  await npmAt(directory, 'install', '--workspaces=false', '--no-audit', '--no-fund');
  await npmAt(directory, 'pack', '--pack-destination', packageDirectory);
  const file = path.join(app, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.urivf.packages.push('@sample/greetings');
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
  await cli('supply', '--app', app, '--packages', packageDirectory);
  await npm('install', '--workspaces=false', '--no-audit', '--no-fund');
  fs.appendFileSync(
    path.join(app, 'src/index.ts'),
    `
import { greet } from '@sample/greetings';
import { invokeAppBackend } from '@urivf/sdk/frontend/dom/environment';
Object.assign(window, { packageGreeting: () => greet('Urivf', invokeAppBackend) });
`,
  );
}

function verifyCounterCrate(route) {
  const host = path.join(app, '.urivf', route, 'host');
  const manifest = parse(fs.readFileSync(path.join(host, 'Cargo.toml'), 'utf8'));
  const counter = Object.values(manifest.dependencies).find(
    (dep) => dep.package === 'urivf-example-counter',
  );
  assert.ok(counter, 'The generated host must link the counter crate');
  assert.equal(
    fs.realpathSync(path.resolve(host, counter.path)),
    fs.realpathSync(path.join(app, 'node_modules/@urivf/example-counter/urivf')),
  );
}

try {
  await execute(
    process.execPath,
    [path.join(root, 'Urivf/eng/prepare-sample.mjs'), '--packages', packageDirectory],
    { cwd: root },
  );
  await execute(process.execPath, [
    sourceCli,
    'create',
    app,
    '--name',
    'WorkStarter',
    '--packages',
    packageDirectory,
  ]);
  await npm('install', '--workspaces=false');
  await addGeneratedPackage();
  await cli('prepare', '--target', 'web', '--update-lock');
  await npm('run', 'typecheck');
  await cli('build', '--target', 'web');
  verifyCounterCrate('wasm');
  const web = path.join(app, '.urivf/web');
  const server = http
    .createServer((request, response) => {
      const url = new URL(request.url, 'http://localhost');
      const file = path.resolve(web, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
      if (
        !file.startsWith(web + path.sep) ||
        !fs.statSync(file, { throwIfNoEntry: false })?.isFile()
      ) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': mediaType(file) });
      fs.createReadStream(file).pipe(response);
    })
    .listen(0, '127.0.0.1');
  let browser;
  try {
    await once(server, 'listening');
    browser = await chromium.launch({ channel: 'chrome' });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const button = page.getByRole('button', { name: 'Run plugin example', exact: true });
    await button.waitFor();
    const box = await button.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator('[aria-label*="Plugin event: 15"]').first().waitFor();
    const counter = await page.evaluate(async () => {
      const backend = await import(new URL('runtime/backend/backend.js', document.baseURI).href);
      return JSON.parse(backend.invoke('example.counter.increment', '10'));
    });
    assert.deepEqual(counter, { Ok: 21 });
    assert.equal(await page.evaluate(() => window.packageGreeting()), 'Hello, Urivf!');
    console.log('Web starter plugin event and direct Rust Wasm command verified');
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  if (process.platform === 'win32') {
    const manifestFile = path.join(app, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    manifest.urivf.targets.native.windows.push({
      label: 'restricted',
      owner: 'main',
      useHttpsScheme: true,
      commands: ['app.other'],
    });
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
    await cli('prepare', '--target', 'windows', '--update-lock');
    await cli('build', '--target', 'windows');
    verifyCounterCrate('tauri');
    await execute(process.execPath, [
      path.join(import.meta.dirname, 'check-tauri-windows.mjs'),
      app,
      '21',
      '--plugin-example',
      '--package-template',
    ]);
  }
  // The installed feature alone must cause the CLI to compile a Web backend.
  const manifestFile = path.join(app, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  fs.unlinkSync(path.resolve(app, manifest.urivf.backend.manifest));
  delete manifest.urivf.backend;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  await cli('prepare', '--target', 'web', '--update-lock');
  await cli('build', '--target', 'web');
  verifyCounterCrate('wasm');
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(web, 'build.json'), 'utf8')).backend.appManifest,
    null,
  );
  const bindings = path.join(web, 'runtime/backend');
  const wasm = await import(pathToFileURL(path.join(bindings, 'backend.js')).href);
  await wasm.default({ module_or_path: fs.readFileSync(path.join(bindings, 'backend_bg.wasm')) });
  assert.deepEqual(JSON.parse(wasm.invoke('example.counter.increment', '10')), { Ok: 21 });
  console.log('Shared Rust feature verified without an app backend crate');
  const materialOnly = path.join(stage, 'material-only');
  await cli(
    'create',
    materialOnly,
    '--designs',
    'material',
    '--no-backend',
    '--target',
    'web',
    '--packages',
    packageDirectory,
  );
  const materialApp = JSON.parse(fs.readFileSync(path.join(materialOnly, 'package.json'), 'utf8'));
  assert.deepEqual(materialApp.urivf.packages, ['@urivf/material']);
  assert.match(materialApp.dependencies['@urivf/cupertino'], /^file:\.urivf\/supply\//);
  assert.ok(!materialApp.dependencies['@urivf/example-counter']);
  console.log('Generated package and Material-only local supply verified');
} finally {
  removeDirectory(stage, temp);
}
