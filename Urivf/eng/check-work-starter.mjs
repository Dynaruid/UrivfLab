// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { execute } from '../sdk/tooling/cli/src/commands.mjs';
import { ensureDirectory, removeDirectory } from '../sdk/tooling/cli/src/publication.mjs';
import { mediaType } from '../sdk/tooling/vite/src/content.mjs';

if (!process.argv.includes('--child')) {
  await execute(process.execPath, [import.meta.filename, '--child'], { timeout: 1_200_000 });
  process.exit(0);
}
const root = path.resolve(import.meta.dirname, '../..');
const packageDirectory = path.join(root, 'sample/urivf-testbed-app-3/.urivf/supply');
const temp = ensureDirectory(path.join(root, '.tmp'));
const stage = fs.realpathSync(fs.mkdtempSync(path.join(temp, 'work-starter-')));
const app = path.join(stage, 'app');
const sourceCli = path.join(root, 'Urivf/sdk/tooling/cli/src/main.mjs');
const installedCli = path.join(app, 'node_modules/@urivf/cli/src/main.mjs');
const env =
  process.platform === 'win32'
    ? { ...process.env, LOCALAPPDATA: ensureDirectory(path.join(stage, 'local')) }
    : process.env;
const cli = (...args) => execute(process.execPath, [installedCli, ...args], { cwd: app, env });
const npm = (...args) =>
  process.platform === 'win32'
    ? execute('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], { cwd: app })
    : execute('npm', args, { cwd: app });

try {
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
  await cli('prepare', '--target', 'web', '--update-lock');
  await npm('run', 'typecheck');
  await cli('build', '--target', 'web');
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
    console.log('Web starter plugin invoke and event verified');
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  if (process.platform === 'win32') {
    const manifestFile = path.join(app, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    manifest.urivf.targets.tauri.windows.push({
      label: 'restricted',
      owner: 'main',
      useHttpsScheme: true,
      commands: ['app.other'],
    });
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
    await cli('prepare', '--target', 'tauri', '--platform', 'windows', '--update-lock');
    await cli('build', '--target', 'tauri', '--platform', 'windows');
    await execute(process.execPath, [
      path.join(import.meta.dirname, 'check-tauri-windows.mjs'),
      app,
      '21',
      '--plugin-example',
    ]);
  }
} finally {
  removeDirectory(stage, temp);
}
