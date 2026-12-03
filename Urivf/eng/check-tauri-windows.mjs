// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { capture, execute, startOwnedCommand } from '../sdk/tooling/cli/src/commands.mjs';
import { publishDirectory, removeDirectory } from '../sdk/tooling/cli/src/publication.mjs';
import {
  checkGalleryWebView,
  checkPlatformGalleryBlur,
  checkTestbedPlatformViews,
  clickCanvasControl,
  openHostServices,
  openPlatformGallery,
  pixel,
  recoverDirectContext,
  recoverWorkerContext,
  trackTestbedWorkers,
  workerContextProbeScript,
} from './fixtures/testbed-platform-views.mjs';
import { checkWin32PlatformViews } from './fixtures/testbed-win32-platform-views.mjs';

async function removeProfile(directory) {
  for (let attempt = 0; ; attempt++) {
    try {
      removeDirectory(directory, path.dirname(directory));
      return;
    } catch (error) {
      if (attempt >= 10 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
      await delay(500);
    }
  }
}

assert.equal(process.platform, 'win32');
const args = process.argv.slice(2).filter((argument) => argument !== '--child');
if (!process.argv.includes('--child')) {
  await execute(process.execPath, [import.meta.filename, ...args, '--child'], {
    timeout: 1_200_000,
  });
  process.exit(0);
}
const modeOption = args.find((argument) => argument.startsWith('--render-mode='));
const renderMode = modeOption?.slice('--render-mode='.length);
const semanticsResize = args.includes('--win32-semantics-resize');
const textAccessibility = args.includes('--win32-text-accessibility');
assert.ok(
  renderMode === undefined ||
    ['auto', 'direct', 'worker-transfer', 'worker-shared'].includes(renderMode),
);
const [appDirectory, backendExample = '21'] = args.filter(
  (argument) =>
    ![
      '--native-picker',
      '--platform-views',
      '--win32-platform-views',
      '--win32-ime',
      '--win32-narrator',
      '--win32-drag-out',
      '--win32-semantics-resize',
      '--win32-text-accessibility',
      '--demo-controls',
      '--work-services',
      '--work-effects',
      '--work-context-recovery',
      '--explorer-drop',
      '--explorer-drop-cross-dpi',
      '--webview-drop',
      '--menu-shortcut',
      '--plugin-example',
      '--package-template',
      modeOption,
    ].includes(argument),
);
assert(appDirectory, 'Pass the app directory');
const app = path.resolve(appDirectory);
const release = JSON.parse(
  fs.readFileSync(path.join(app, '.urivf/tauri/frontend/build.json'), 'utf8'),
);
const config = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
const windows = config.urivf.targets.native.windows ?? [{ label: 'main' }];
const hasWindowsMenu = (window) => window.windowsMenu !== false && !!window.menu?.length;
const startupWindows = windows.filter((window) => !window.owner);
const pkg = path.join(app, '.urivf/tauri/windows-x64');
const packaged = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
assert.equal(packaged.frontendBuildId, release.buildId);
assert.equal(release.target, 'native');
assert.deepEqual(packaged.backend, release.backend);
const representative = release.files.find(
  ({ path }) => path.startsWith('assets/') && path.endsWith('.ttf'),
)?.path;
const files = [release.entry, 'runtime/canvaskit.js', 'runtime/canvaskit.wasm'];
if (representative) files.push(representative);
if (release.rendererWorker) files.push(release.rendererWorker);
const expected = files.map((file) => release.files.find(({ path }) => path === file)?.sha256);
assert(expected.every(Boolean), 'Missing expected Tauri frontend file');

const reservation = net.createServer().listen(0, '127.0.0.1');
await once(reservation, 'listening');
const { port } = reservation.address();
await new Promise((resolve) => reservation.close(resolve));
const endpoint = `http://127.0.0.1:${port}`;
const scheme = config.urivf.targets.native.deepLinks?.schemes[0];
const initialLink = scheme ? scheme + '://startup-verification' : null;
const activeLink = scheme ? scheme + '://running-verification' : null;
const signal = AbortSignal.timeout(1_200_000);
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-tauri-webview-'));
const checkpointProbe =
  config.name === '@urivf/testbed-3' ? 'testbed-3-check-' + randomUUID() : undefined;
let checkpointRoot;
let child, browser;
try {
  if (checkpointProbe) {
    const appData = capture('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "[Environment]::GetFolderPath('ApplicationData')",
    ]).trim();
    assert(path.isAbsolute(appData));
    checkpointRoot = path.join(
      appData,
      config.urivf.targets.native.identifier,
      'urivf-restoration',
    );
  }
  const name = packaged.artifacts.find(({ format }) => format === 'exe')?.file;
  assert(name, 'Windows EXE is missing');
  const current = path.join(stage, 'current');
  const candidate = path.join(stage, 'candidate');
  fs.mkdirSync(current);
  fs.mkdirSync(candidate);
  const file = path.join(current, name);
  fs.copyFileSync(path.join(pkg, name), file);
  const environment = {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: path.join(stage, 'profile'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --proxy-server=http://127.0.0.1:9 --proxy-bypass-list=<-loopback>`,
  };
  child = startOwnedCommand(file, initialLink ? [initialLink] : [], {
    cwd: stage,
    signal,
    isolateWindows: true,
    windowsHide: false,
    env: environment,
  });
  for (let attempt = 0; attempt < 30; attempt++) {
    const list = await fetch(endpoint + '/json/list', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
    }).catch(() => null);
    if (
      list?.ok &&
      (await list.json()).some(({ url }) => url.startsWith('https://tauri.localhost/'))
    ) {
      browser = await chromium.connectOverCDP(endpoint, { timeout: 25_000 });
      break;
    }
    await delay(600, undefined, { signal });
  }
  assert(browser, 'The isolated WebView2 page did not open');
  const pages = new Map();
  for (let attempt = 0; attempt < 30 && pages.size < startupWindows.length; attempt++) {
    for (const candidate of browser.contexts()[0].pages()) {
      if (!candidate.url().startsWith('https://tauri.localhost/')) continue;
      const label = await candidate
        .evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWebview?.label)
        .catch(() => undefined);
      if (label) pages.set(label, candidate);
    }
    if (pages.size < startupWindows.length) await delay(300, undefined, { signal });
  }
  const page = pages.get(windows[0].label);
  assert(page, 'The built-in protocol page is missing');
  if (checkpointProbe) {
    await page.context().addInitScript((probe) => {
      window.urivfTestbedCheckpointProbe = () => {
        window.urivfTestbedCheckpointUsed = probe;
        return probe;
      };
    }, checkpointProbe);
    if (!renderMode) await page.reload();
  }
  if (renderMode || semanticsResize) {
    if (renderMode)
      assert.ok(release.rendererWorker, 'Build the app with the render worker supply');
    await page.addInitScript((measureSemantics) => {
      window.urivfTestbedMetricsProbe = (_, rendering) => {
        window.readUrivfRendering = rendering;
      };
      window.urivfDemoFrameProbe = (read) => {
        window.readUrivfRendering = () => read().rendering;
        if (measureSemantics) window.readUrivfSemantics = () => read().frames;
      };
    }, semanticsResize);
    const url = new URL(page.url());
    if (renderMode) url.searchParams.set('renderMode', renderMode);
    await page.goto(url.href);
  }
  await page.waitForFunction(
    (hasRenderWorker) =>
      document.body.dataset.error ||
      (document.documentElement.dataset.tauriOs === 'windows' &&
        (hasRenderWorker
          ? document.querySelector('canvas')?.dataset.urivfFrameReady === 'true'
          : Boolean(document.querySelector('canvas')?.getContext('webgl2')))),
    !!release.rendererWorker,
    { timeout: 45_000 },
  );
  assert.equal(await page.locator('body').getAttribute('data-error'), null);
  if (checkpointProbe) {
    assert.equal(await page.evaluate(() => window.urivfTestbedCheckpointUsed), checkpointProbe);
  }
  if (config.name === '@urivf/testbed-3' && windows[0].windowsRetainedViewport) {
    const movement = await page.evaluate(() => {
      const root = document.documentElement;
      const canvas = document.querySelector('canvas[data-urivf-render-path]');
      const dpi = devicePixelRatio;
      const physical = (value) => Math.round(Number.parseFloat(value) * dpi);
      const width = physical(root.style.width);
      const height = physical(root.style.height);
      const left = physical(root.style.left);
      const before = canvas.getBoundingClientRect().left;
      const view = canvas.parentElement.getBoundingClientRect();
      try {
        // Inspect the previous raster synchronously, before the new layout can paint.
        window.__urivfSetRetainedViewport(width - 32, height, left + 32);
        const next = canvas.parentElement.getBoundingClientRect();
        return [
          next.left - view.left,
          next.right - view.right,
          canvas.getBoundingClientRect().left - before,
        ].map((delta) => Math.round(delta * dpi));
      } finally {
        window.__urivfSetRetainedViewport(width, height, left);
      }
    });
    assert.deepEqual(movement, [32, 0, 0], 'The old raster moved with the left sizing edge');
  }
  if (renderMode) {
    const canvas = page.locator('canvas').first();
    const inspectPixels = async () =>
      page.evaluate(
        async (base64) => {
          const image = new Image();
          image.src = 'data:image/png;base64,' + base64;
          await image.decode();
          const target = document.createElement('canvas');
          target.width = 64;
          target.height = 64;
          const context = target.getContext('2d');
          context.drawImage(image, 0, 0, 64, 64);
          const { data } = context.getImageData(0, 0, 64, 64);
          const colors = new Set();
          for (let i = 0; i < data.length; i += 4)
            colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
          return {
            path: document.querySelector('canvas').dataset.urivfRenderPath,
            isolated: crossOriginIsolated,
            colors: colors.size,
            diagnostics: window.readUrivfRendering?.(),
          };
        },
        (await canvas.screenshot({ scale: 'css' })).toString('base64'),
      );
    let rendered = await inspectPixels();
    for (let attempt = 0; rendered.colors <= 1 && attempt < 10; attempt++) {
      await delay(150);
      rendered = await inspectPixels();
    }
    assert.ok(['direct', 'worker-transfer', 'worker-shared'].includes(rendered.path));
    if (renderMode !== 'auto') assert.equal(rendered.path, renderMode);
    console.log(JSON.stringify({ requested: renderMode, ...rendered }));
    assert.ok(rendered.colors > 1, 'WebView2 canvas did not produce distinct pixels');
  }
  const primary = windows[0];
  await verifyDevicePermissions(
    page,
    [
      ...(primary.deviceServices ?? []),
      ...(hasWindowsMenu(primary) || windows.some((window) => window.owner === primary.label)
        ? ['desktopWindows']
        : []),
    ],
    stage,
    initialLink,
  );
  if (activeLink)
    await verifyRunningLink(page, file, activeLink, { cwd: stage, env: environment, signal });
  if (args.includes('--native-picker')) {
    assert.ok(windows[0].deviceServices?.includes('files'));
    await verifyNativePicker(page, stage, child.pid);
  }
  const actual = await page.evaluate(
    async ({ files, clipEnabled }) => {
      async function read(file) {
        const response = await fetch(new URL(file, document.baseURI), { cache: 'no-store' });
        if (!response.ok) throw new Error(file + ' HTTP ' + response.status);
        return response;
      }
      const { buildId } = await (await read('build.json')).json();
      const core = window.__TAURI__.core;
      const backend = await core.invoke('plugin:urivf-backend|describe');
      const example = await core
        .invoke('plugin:urivf-backend|invoke', {
          command: 'app.example',
          input: 10,
        })
        .catch(({ code }) => ({ code }));
      const policy = await core.invoke('plugin:urivf-backend|clipboard_policy', {
        input: {
          host: 'native-mobile',
          readApi: true,
          writeApi: true,
          readPermission: 'granted',
          writePermission: 'granted',
        },
      });
      const clipboard = async () => {
        try {
          return await core.invoke('plugin:clipboard-manager|read_text');
        } catch (error) {
          if (/clipboard is empty|clipboard contents were not available/i.test(String(error)))
            return '';
          throw error;
        }
      };
      let clipboardCheck;
      if (clipEnabled) {
        const saved = await clipboard();
        const text = 'Urivf 클립보드 확인';
        try {
          await core.invoke('plugin:clipboard-manager|write_text', { text });
          clipboardCheck = (await clipboard()) === text;
        } finally {
          await core.invoke('plugin:clipboard-manager|write_text', { text: saved });
        }
      } else {
        clipboardCheck = await clipboard().then(
          () => false,
          (error) => /permission|not allowed|not found|forbidden/i.test(String(error)),
        );
      }
      const sha256 = await Promise.all(
        files.map(async (file) => {
          const data = await (await read(file)).arrayBuffer();
          const digest = await crypto.subtle.digest('SHA-256', data);
          return Array.from(new Uint8Array(digest), (byte) =>
            byte.toString(16).padStart(2, '0'),
          ).join('');
        }),
      );
      return {
        buildId,
        backend,
        example,
        preflight: policy.preflight,
        clipboardCheck,
        sha256,
        workers: (await navigator.serviceWorker?.getRegistrations())?.length ?? 0,
        wasmRequests: performance
          .getEntriesByType('resource')
          .filter(({ name }) => name.includes('/runtime/backend/')).length,
      };
    },
    { files, clipEnabled: !!windows[0].clipboard?.write && !!windows[0].clipboard?.read },
  );
  assert.equal(actual.buildId, release.buildId);
  assert.deepEqual(actual.sha256, expected);
  assert.equal(actual.workers, 0);
  assert.equal(actual.wasmRequests, 0);
  for (const key of ['kind', 'backendVersion', 'protocolVersion', 'sourceId'])
    assert.equal(actual.backend[key], release.backend[key]);
  assert.equal(actual.backend.frontendBuildId, release.buildId);
  if (release.backend.appManifest) assert.equal(actual.example, Number(backendExample));
  else assert.deepEqual(actual.example, { code: 'unknown-command' });
  assert.deepEqual(actual.backend.clipboard, windows[0].clipboard ?? null);
  assert.equal(actual.backend.haptics, windows[0].haptics === undefined ? null : false);
  assert.equal(actual.backend.androidBack, windows[0].androidBack === undefined ? null : false);
  assert.equal(actual.preflight, 'permission-required');
  assert.equal(actual.clipboardCheck, true);
  if (actual.backend.windowTitle) {
    const title = capture('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-Process -Id ' + child.pid + ').MainWindowTitle',
    ]);
    assert.equal(title.trim(), actual.backend.title + ' ' + config.version + ' (windows)');
  }
  if (config.name === '@urivf/testbed-2') {
    const button = (name) => page.getByRole('button', { name, exact: true });
    const activate = async (name) => {
      const control = button(name);
      await control.waitFor();
      await control.evaluate((element) => element.click());
    };
    const selected = (group, name) =>
      group
        .getByRole('button', { name, exact: true })
        .and(page.locator('[aria-selected=true]'))
        .waitFor();
    const material = page.getByRole('group', { name: 'Segmented buttons 기본 API' });
    await selected(material, 'List');
    await activate('Grid');
    await selected(material, 'Grid');
    await verifyWebViewClipboard(page, activate);
    await activate('Cupertino');
    const cupertino = page.getByRole('list', { name: /Sliding segmented control/ });
    await selected(cupertino, 'Daily');
    await activate('Weekly');
    await selected(cupertino, 'Weekly');
    console.log('Windows Testbed verified Material and Cupertino segmented controls');
  }
  if (startupWindows.length > 1) await verifyWindowClipboard(pages, startupWindows);
  if (args.includes('--platform-views')) {
    assert.equal(config.name, '@urivf/testbed-3');
    page.setDefaultTimeout(20_000);
    if (!args.includes('--win32-platform-views')) {
      await openPlatformGallery(page);
      console.log(
        renderMode,
        'Platform views checkerboard contrast',
        await checkPlatformGalleryBlur(page),
      );
    }
    await checkTestbedPlatformViews(page, { extended: false, liveBackdrop: true });
    await checkGalleryWebView(page, {
      checkBlur: true,
      ...(renderMode === 'direct'
        ? { nativeVisible: () => runWin32Control(child.pid, 'nativeWebView').visible }
        : {}),
    });
    console.log('Packaged Testbed 3 DOM PlatformView verified in WebView2', renderMode);
  }
  if (args.includes('--win32-platform-views')) {
    assert.equal(config.name, '@urivf/testbed-3');
    page.setDefaultTimeout(20_000);
    await checkWin32PlatformViews(page, child.pid);
  }
  if (
    args.some((option) =>
      ['--work-services', '--win32-ime', '--win32-narrator', '--explorer-drop-cross-dpi'].includes(
        option,
      ),
    )
  ) {
    assert.equal(config.name, '@urivf/testbed-3');
    page.setDefaultTimeout(15_000);
    await verifyWorkServices(page, browser.contexts()[0], child.pid, stage, checkpointProbe);
  }
  if (args.includes('--work-context-recovery')) {
    assert.equal(config.name, '@urivf/testbed-3');
    assert(['direct', 'worker-transfer', 'worker-shared'].includes(renderMode));
    if (renderMode !== 'direct') {
      const worker = new URL(release.rendererWorker, page.url());
      const directory = path.join(app, '.urivf/tauri/frontend');
      const file = path.resolve(directory, release.rendererWorker);
      assert(file.startsWith(directory + path.sep));
      const source = fs.readFileSync(file, 'utf8');
      let workerLoads = 0;
      await page.addInitScript(trackTestbedWorkers);
      await page.route(worker.href, (route) => {
        workerLoads++;
        return route.fulfill({
          status: 200,
          contentType: 'text/javascript',
          headers: {
            'Cache-Control': 'no-store',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
            'Cross-Origin-Resource-Policy': 'same-origin',
          },
          body: workerContextProbeScript + source,
        });
      });
      await page.reload();
      const canvas = page.locator('canvas[data-urivf-frame-ready="true"]').first();
      await canvas.waitFor();
      const actualMode = await canvas.getAttribute('data-urivf-render-path');
      assert.equal(
        actualMode,
        renderMode,
        'The test worker script was served ' + workerLoads + ' times',
      );
    }
    const recover =
      renderMode === 'direct'
        ? recoverDirectContext
        : (target) => recoverWorkerContext(target, renderMode);
    await verifySceneEffects(page, recover);
    await verifySceneTextureRecovery(page, recover);
  } else if (args.includes('--work-effects')) await verifySceneEffects(page);
  if (args.includes('--plugin-example')) {
    const result = await page.evaluate(() =>
      window.__TAURI__.core.invoke('plugin:urivf-backend|invoke', {
        command: 'example.counter.increment',
        input: 10,
      }),
    );
    assert.equal(result, 21);
    if (args.includes('--package-template'))
      assert.equal(await page.evaluate(() => window.packageGreeting()), 'Hello, Urivf!');
    await clickCanvasControl(
      page,
      page.getByRole('button', { name: 'Run plugin example', exact: true }),
    );
    await page.locator('[aria-label*="Plugin event: 15"]').first().waitFor({ timeout: 15_000 });
    const [restricted] = await Promise.all([
      page.context().waitForEvent('page'),
      page.evaluate(() =>
        window.__TAURI__.core.invoke('plugin:urivf-backend|desktop_window', {
          action: { kind: 'open', label: 'restricted' },
        }),
      ),
    ]);
    await restricted.waitForURL(/\burivfWindow=restricted\b/);
    await clickCanvasControl(
      restricted,
      restricted.getByRole('button', { name: 'Run plugin example', exact: true }),
    );
    await restricted.locator('[aria-label*="permission-denied"]').first().waitFor();
    assert.equal(await restricted.locator('[aria-label*="Plugin event: 15"]').count(), 0);
    console.log('Windows starter plugin invoke, event and per-window denial verified');
  }
  if (args.includes('--demo-controls')) {
    page.setDefaultTimeout(16_000);
    await clickCanvasControl(page, page.getByRole('tab', { name: /^Settings/ }));
    const acrylic = page.getByLabel('Acrylic window', { exact: true });
    const before = await page.evaluate(
      async () =>
        (await window.__TAURI__.core.invoke('plugin:urivf-backend|describe')).windowsAcrylic,
    );
    assert.equal(typeof before, 'boolean');
    const expectAcrylic = (enabled) =>
      page.waitForFunction(async (enabled) => {
        const status = await window.__TAURI__.core.invoke('plugin:urivf-backend|describe');
        return status.windowsAcrylic === enabled;
      }, enabled);
    await clickCanvasControl(page, acrylic);
    await expectAcrylic(!before);
    await clickCanvasControl(page, acrylic);
    await expectAcrylic(before);
    console.log('Packaged Demo verified Acrylic toggling');
  }
  if (args.includes('--demo-controls') || semanticsResize || textAccessibility) {
    assert.equal(config.name, '@urivf/demo');
    page.setDefaultTimeout(16_000);
    if (semanticsResize || textAccessibility)
      assert.equal(runWin32Control(child.pid, 'showProbe').visible, true);
    await clickCanvasControl(page, page.getByRole('tab', { name: /^Material/ }));
    await clickCanvasControl(page, page.locator('[data-semantics-identifier="open-drawer"]'));
    await clickCanvasControl(page, page.getByRole('button', { name: /^Text inputs$/ }));
    const field = page.getByRole('textbox', { name: 'Write something', exact: true }).first();
    const box = await clickCanvasControl(page, field);
    if (semanticsResize || textAccessibility) {
      const dpr = await page.evaluate(() => devicePixelRatio);
      runWin32Control(child.pid, 'clickClient', {
        x: Math.round((box.x + box.width / 2) * dpr),
        y: Math.round((box.y + box.height / 2) * dpr),
      });
    }
    const text = textAccessibility ? 'ไทย ខ្មែរ ع 한 A\u0301 👩‍💻' : 'W9 한글';
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText(text);
    await page.waitForFunction((expected) => {
      const editor = document.activeElement;
      return (editor?.editContext?.text ?? editor?.value) === expected;
    }, text);
    console.log('Packaged Demo verified Material text editing');
    if (textAccessibility) await verifyWin32TextAccessibility(page, child.pid, text);
    if (semanticsResize) await verifyWin32SemanticsResize(page, field, child.pid, text);
  }
  assert.throws(() => publishDirectory(candidate, current), /Close any running copy/);
  assert.equal(fs.statSync(file).size, fs.statSync(path.join(pkg, name)).size);
  assert(
    fs.existsSync(candidate) &&
      !fs.readdirSync(stage).some((name) => name.startsWith('.previous-')),
  );
  console.log(
    'Offline WebView2 verified Rust IPC, clipboard permissions, title and embedded assets',
    actual.buildId,
  );
} finally {
  try {
    if (child?.pid) {
      capture(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$app = Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue; if ($app.Path -eq $env:URIVF_TEST_EXECUTABLE) { [void]$app.CloseMainWindow() }`,
        ],
        {
          timeout: 5000,
          env: {
            ...process.env,
            URIVF_TEST_EXECUTABLE: path.join(stage, 'current', 'urivf-tauri.exe'),
          },
        },
      );
      await Promise.race([child.completed, delay(5000, undefined, { ref: false })]);
    }
  } catch {
    // The owned process is stopped below if graceful shutdown fails.
  } finally {
    await child?.stop();
    await browser?.close().catch(() => {});
    try {
      if (checkpointRoot) {
        const id = Buffer.from(checkpointProbe, 'utf8').toString('hex');
        for (const { label } of windows) {
          const owner = Buffer.from(label, 'utf8').toString('hex');
          fs.rmSync(path.join(checkpointRoot, id + '-' + owner + '.json'), { force: true });
        }
      }
    } finally {
      await removeProfile(stage);
    }
  }
}

function nativeClipboard(page, method, args) {
  return page.evaluate(
    ({ method, args }) => window.__TAURI__.core.invoke('plugin:clipboard-manager|' + method, args),
    { method, args },
  );
}

async function verifySceneEffects(
  page,
  recover = renderMode === 'direct' ? recoverDirectContext : undefined,
) {
  const button = (name) => page.getByRole('button', { name, exact: true }).first();
  const sample = async (name, dx, dy, expected) => {
    const node = page.locator(`[data-semantics-identifier="testbed-${name}"]`);
    await node.waitFor();
    let actual;
    for (let attempt = 0; attempt < 20; attempt++) {
      const bounds = await node.boundingBox();
      actual = await pixel(page, bounds.x + dx, bounds.y + dy);
      if (expected.every((value, index) => Math.abs(actual[index] - value) <= 2)) return actual;
      await delay(75);
    }
    assert.fail(`WebView2 preview ${name} yielded ${actual}, expected ${expected}`);
  };
  await openHostServices(page);
  await clickCanvasControl(page, button('Open scene effects'));
  const child = await sample('child-filter', 2, 18, [71, 197, 62]);
  const backdrop = await sample('backdrop-filter', 227, 32, [211, 132, 109]);
  const nested = await sample('nested-backdrop-filter', 227, 32, [127, 76, 64]);
  const wgsl = await sample('webgl2-backdrop', 16, 20, [48, 175, 0]);
  await clickCanvasControl(page, button('Disable effects'));
  await sample('child-filter', 2, 18, [197, 62, 71]);
  await sample('backdrop-filter', 227, 32, [197, 62, 71]);
  await sample('webgl2-backdrop', 16, 20, [175, 48, 0]);
  if (recover) {
    await clickCanvasControl(page, button('Enable effects'));
    await sample('child-filter', 2, 18, child);
    await recover(page);
    await sample('child-filter', 2, 18, child);
    await sample('backdrop-filter', 227, 32, backdrop);
    await sample('nested-backdrop-filter', 227, 32, nested);
    await sample('webgl2-backdrop', 16, 20, wgsl);
    console.log('Windows WebView2 restored child and backdrop pixels');
  }
  console.log('Windows WebView2 child and backdrop pixels', renderMode, child, backdrop);
  await page.goto(page.url());
  await page.locator('canvas[data-urivf-frame-ready="true"]').first().waitFor();
}

async function verifySceneTextureRecovery(page, recover) {
  const tap = (name) =>
    clickCanvasControl(page, page.getByRole('button', { name, exact: true }).first());
  await openHostServices(page);
  await tap('Open scene texture');
  await tap('Play video');
  const texture = page.locator('[data-semantics-identifier="testbed-scene-texture"]');
  await texture.waitFor();
  await delay(350);
  await tap('Freeze');
  await page.getByRole('button', { name: 'Unfreeze', exact: true }).waitFor();
  const { x, y } = await texture.boundingBox();
  const sample = () => pixel(page, x + 195, y + 110);
  const frozen = await sample();
  const sampleUntil = async (matched) => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const value = await sample();
      if (value.every((channel, index) => channel === frozen[index]) === matched) return;
      await delay(75);
    }
    assert.fail('Unexpected WebView2 video texture pixel after recovery: ' + (await sample()));
  };
  await recover(page);
  await sampleUntil(true);
  await tap('Unfreeze');
  await sampleUntil(false);
  await tap('Stop');
  await texture.waitFor({ state: 'detached' });
  console.log('Windows WebView2 restored the frozen video texture and resumed updates', renderMode);
}

async function verifyWin32TextAccessibility(page, pid, expected) {
  await page.keyboard.press('Control+a');
  const read = (start, end) =>
    page.waitForFunction(
      ({ start, end }) => {
        const editor = document.activeElement;
        const carrier = editor?.editContext ?? editor;
        return carrier?.selectionStart === start && carrier.selectionEnd === end;
      },
      { start, end },
    );
  await read(0, expected.length);
  const checkSelection = (text) => {
    const { value, selection } = runWin32Control(pid, 'textAccessibility');
    assert.equal(value, expected);
    assert.deepEqual(
      selection.map((range) => range.text),
      [text],
    );
    assert.ok(selection[0].rects.some(({ width, height }) => width > 0 && height > 0));
  };
  checkSelection(expected);
  const selectedCluster = '👩‍💻';
  const start = expected.indexOf(selectedCluster);
  await page.evaluate(
    ({ start, end }) => {
      const text = document.activeElement.firstChild;
      document.getSelection().setBaseAndExtent(text, start, text, end);
    },
    { start, end: expected.length },
  );
  await read(start, expected.length);
  checkSelection(selectedCluster);
  console.log(
    'Windows UI Automation read the multilingual editor value and the selected UTF-16 cluster',
  );
}

async function verifyWin32SemanticsResize(page, field, pid, expected) {
  await page.keyboard.press('Control+a');
  await page.waitForFunction((text) => {
    const editor = document.activeElement;
    const carrier = editor?.editContext ?? editor;
    return carrier?.selectionStart === 0 && carrier.selectionEnd === text.length;
  }, expected);
  await field.evaluate((element, text) => {
    const editor = document.activeElement;
    const states = [];
    const record = () => {
      const carrier = editor.editContext ?? editor;
      const viewport = document.documentElement.getBoundingClientRect();
      const size = `${viewport.width}x${viewport.height}`;
      const preserved =
        element.isConnected &&
        document.activeElement === editor &&
        (carrier.text ?? carrier.value) === text &&
        carrier.selectionStart === 0 &&
        carrier.selectionEnd === text.length;
      states.push({ size, preserved });
    };
    const observer = new ResizeObserver(record);
    window.readUrivfSemantics();
    record();
    observer.observe(document.documentElement);
    window.finishUrivfResize = () => {
      observer.disconnect();
      record();
      return { states, ...window.readUrivfSemantics() };
    };
  }, expected);
  const native = runWin32Control(pid, 'resizeCorner');
  const result = await page.evaluate(() => window.finishUrivfResize());
  const nativeSizes = new Set(native.sizes).size;
  const viewportSizes = new Set(result.states.map(({ size }) => size)).size;
  assert.ok(nativeSizes >= 8 && viewportSizes >= 4, JSON.stringify({ native, viewportSizes }));
  assert.equal(native.sizes.at(-1), native.initial);
  assert.ok(
    result.states.every(({ preserved }) => preserved),
    JSON.stringify(result.states),
  );
  assert.equal(result.overwritten + result.invalid, 0);
  const count = (stage) =>
    result.samples.reduce((sum, entry) => sum + (entry.stage === stage ? entry.count : 0), 0);
  const publications = result.samples.filter(({ stage }) => stage === 'semantics-publish');
  const publishedViewports = new Set(publications.map(({ viewport }) => viewport)).size;
  assert.ok(publishedViewports >= 4, `Semantics published for ${publishedViewports} viewports`);
  const durations = publications.map(({ duration }) => duration).sort((a, b) => a - b);
  console.log(
    'Windows live corner resize kept the editor and its selection',
    JSON.stringify({
      nativeSizes,
      viewportSizes,
      publishedViewports,
      publications: durations.length,
      dpr: native.dpi / 96,
      visited: count('semantics-snapshot'),
      domWrites: count('semantics-dom-writes'),
      p95: durations[Math.ceil(durations.length * 0.95) - 1],
    }),
  );
}

function runWin32Control(
  pid,
  action,
  {
    x = 0,
    y = 0,
    file,
    cancelDrop,
    windowTitle,
    imeKeys,
    retryIme,
    narratorNext,
    moveDropAcrossMonitors,
  } = {},
) {
  return JSON.parse(
    capture(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(import.meta.dirname, 'fixtures/testbed-win32-controls.ps1'),
        '-TestbedProcess',
        String(pid),
        '-Action',
        action,
        '-ClickX',
        String(x),
        '-ClickY',
        String(y),
        ...(file ? ['-DropFile', file] : []),
        ...(cancelDrop ? ['-CancelDrop'] : []),
        ...(windowTitle ? ['-WindowTitle', windowTitle] : []),
        ...(imeKeys ? ['-ImeKeys', imeKeys] : []),
        ...(retryIme ? ['-RetryIme'] : []),
        ...(narratorNext ? ['-NarratorNext', narratorNext] : []),
        ...(moveDropAcrossMonitors ? ['-MoveDropAcrossMonitors'] : []),
      ],
      { timeout: action === 'narrator' ? 25_000 : 15_000 },
    ),
  );
}

async function verifyWorkServices(page, context, pid, stage, checkpointProbe) {
  const explorerDropCrossDpi = args.includes('--explorer-drop-cross-dpi');
  const explorerDrop = explorerDropCrossDpi || args.includes('--explorer-drop');
  const button = (page, name) => page.getByRole('button', { name, exact: true }).first();
  const tap = (page, name) => clickCanvasControl(page, button(page, name));
  const status = async (page, id, value) => {
    const locator = page.locator(`[data-semantics-identifier="${id}"]`);
    try {
      await page.waitForFunction(
        ({ id, value }) =>
          document
            .querySelector(`[data-semantics-identifier="${id}"]`)
            ?.getAttribute('aria-label') === value,
        { id, value },
        { timeout: 8_000 },
      );
    } catch (error) {
      const actual = await locator.getAttribute('aria-label', { timeout: 1000 }).catch(() => null);
      const alerts = await page.getByRole('alert').allTextContents();
      throw new Error(
        `Expected ${value} in ${id}, received ${JSON.stringify({ actual, alerts })}`,
        {
          cause: error,
        },
      );
    }
  };
  const tools = (page) => new URL(page.url()).searchParams.get('urivfWindow') === 'tools';
  const native = (action, options) => runWin32Control(pid, action, options);
  const child = async (label) => {
    for (let attempt = 0; attempt < 30; attempt++) {
      const found = context
        .pages()
        .find(
          (candidate) =>
            candidate.url().startsWith('https://tauri.localhost/') &&
            new URL(candidate.url()).searchParams.get('urivfWindow') === label,
        );
      if (found) return found;
      await delay(250);
    }
    assert.fail('The native window did not open: ' + label);
  };
  const draftField = (target) => target.getByRole('textbox', { name: 'Window draft', exact: true });
  const readDraft = (target) =>
    draftField(target).evaluate((field) => field.editContext?.text ?? field.value ?? '');
  const nameTestWindow = async (target, label) => {
    const value = checkpointProbe + '-' + label;
    await target.evaluate(
      (input) => window.__TAURI__.core.invoke('plugin:window|set_title', input),
      { label, value },
    );
    return value;
  };
  const readNarrator = async (target, label, next) => {
    const draft = await draftField(target).boundingBox();
    assert(draft);
    const dpr = await target.evaluate(() => devicePixelRatio);
    const speech = native('narrator', {
      windowTitle: await nameTestWindow(target, label),
      x: Math.round((draft.x + 28) * dpr),
      y: Math.round((draft.y + draft.height / 2) * dpr),
      narratorNext: next,
    });
    assert.ok(speech.uiaEditor && speech.editor && speech.ownedFocus, JSON.stringify(speech));
    assert.ok(speech.uiaTab.includes(next), JSON.stringify(speech));
    console.log('Windows Narrator editor speech and native Tab focus verified in', label);
  };
  const typeKorean = async (target, imeKeys, expected, windowTitle) => {
    assert.equal(await target.evaluate(() => window.urivfTestbedCheckpointUsed), checkpointProbe);
    const field = draftField(target);
    const box = await clickCanvasControl(target, field);
    assert.equal(await readDraft(target), '');
    await field.evaluate((element) => {
      const input = element.editContext ?? element;
      const events = (window.testbedOsComposition = []);
      for (const type of ['compositionstart', 'compositionend', 'textupdate']) {
        input.addEventListener(type, (event) => {
          if (event.isTrusted) events.push(event.type);
        });
      }
    });
    const ratio = await target.evaluate(() => devicePixelRatio);
    const options = {
      x: Math.round((box.x + Math.min(24, box.width / 2)) * ratio),
      y: Math.round((box.y + box.height / 2) * ratio),
      windowTitle,
      imeKeys,
    };
    let result = native('typeKorean', options);
    let value = await readDraft(target);
    if (value === imeKeys.toLowerCase()) {
      // WebView2 can report an open IME while its focused text context starts in Latin mode.
      await target.evaluate(() => (window.testbedOsComposition.length = 0));
      result = native('typeKorean', { ...options, retryIme: true });
      value = await readDraft(target);
    }
    assert.equal(result.typed, true);
    assert.equal(value, expected, JSON.stringify(result));
    const events = await target.evaluate(() => window.testbedOsComposition);
    assert(
      events.includes('compositionstart') && events.at(-1) === 'compositionend',
      JSON.stringify(events),
    );
  };
  await openHostServices(page);
  await button(page, 'Open tools').waitFor();
  const mainHasMenu = hasWindowsMenu(windows[0]);
  assert.equal(
    native('windowState').hasMenu,
    mainHasMenu,
    'Unexpected Win32 menu on the main window',
  );
  await tap(page, 'Open native WebView');
  await status(page, 'native-webview-status', 'loaded help/index.html');
  const editorSlot = page.locator('[data-semantics-identifier="native-overlap-editor"]').first();
  const editorBox = await editorSlot.boundingBox();
  assert(editorBox && editorBox.width >= 310 && editorBox.height >= 165);
  const dpr = await page.evaluate(() => devicePixelRatio);
  const sampleNative = (x, y) =>
    native('sampleClient', {
      x: Math.round((editorBox.x + x) * dpr),
      y: Math.round((editorBox.y + y) * dpr),
    });
  const samePixel = (a, b) => a.every((value, index) => Math.abs(value - b[index]) <= 1);
  const overlap = async (editorInFront) => {
    let observed;
    for (let attempt = 0; attempt < 4; attempt++) {
      observed = sampleNative(240, 154);
      const color = editorInFront ? observed.windowColor : [238, 243, 253];
      if (
        observed.editorHandle > 0 &&
        (observed.hitHandle === observed.editorHandle) === editorInFront &&
        samePixel(observed.sample, color)
      ) {
        return observed;
      }
      await delay(150);
    }
    assert.fail('Incorrect native overlap: ' + JSON.stringify(observed));
  };
  assert.equal(native('showProbe').visible, true);
  const htmlSlot = page.locator('[data-urivf-platform-view="testbed.composited-editor"]');
  const htmlEditor = htmlSlot.locator('textarea');
  await htmlEditor.waitFor({ timeout: 6_000 }).catch(async (error) => {
    const state = await page.evaluate(() => ({
      canvas: document.querySelector('canvas').getBoundingClientRect().toJSON(),
      slots: [...document.querySelectorAll('[data-urivf-platform-view]')].map((element) => [
        element.dataset.urivfPlatformView,
        element.style.cssText,
      ]),
      foregrounds: document.querySelectorAll('canvas[data-urivf-platform-foreground]').length,
    }));
    throw new Error('Missing visible DOM editor: ' + JSON.stringify({ editorBox, state }), {
      cause: error,
    });
  });
  const htmlSlotId = await htmlSlot.getAttribute('id');
  assert(htmlSlotId);
  assert.equal(await page.locator(`[aria-owns="${htmlSlotId}"]`).getAttribute('aria-hidden'), null);
  const htmlBox = await htmlEditor.boundingBox();
  assert(htmlBox);
  native('clickClient', {
    x: Math.round((htmlBox.x + htmlBox.width / 2) * dpr),
    y: Math.round((htmlBox.y + htmlBox.height / 2) * dpr),
  });
  await page.waitForFunction(() => document.activeElement?.value === 'HTML draft');
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('HTML with native views');
  assert.equal(await htmlEditor.inputValue(), 'HTML with native views');
  const webviewAbove = await overlap(false);
  const tint = sampleNative(152, 116);
  const blended = tint.windowColor.map((value, index) =>
    Math.round((value * 127 + [100, 163, 224][index] * 128) / 255),
  );
  assert(samePixel(tint.sample, blended), JSON.stringify(tint));
  const hitDocument = native('clickSaved', { x: webviewAbove.point[0], y: webviewAbove.point[1] });
  assert.equal(hitDocument.hitHandle, webviewAbove.hitHandle);
  await tap(page, 'Bring editor to front');
  const editorAbove = await overlap(true);
  assert.equal(editorAbove.editorHandle, webviewAbove.editorHandle);
  const hitEditor = native('clickSaved', { x: editorAbove.point[0], y: editorAbove.point[1] });
  assert.equal(hitEditor.hitHandle, editorAbove.editorHandle);
  const edited = native('edit');
  assert.match(edited.text, /W9/);
  await tap(page, 'Bring document to front');
  assert.equal((await overlap(false)).editorHandle, webviewAbove.editorHandle);
  assert.equal(native('inspect').text, edited.text);
  assert.equal(await htmlEditor.inputValue(), 'HTML with native views');
  console.log('Windows verified both EDIT/WebView2 orders, foreground tint and adjacent DOM input');
  await tap(page, 'Load details');
  await status(page, 'native-webview-status', 'loaded help/details.html');
  await tap(page, 'Previous document');
  await status(page, 'native-webview-status', 'loaded help/index.html');
  await tap(page, 'Next document');
  await status(page, 'native-webview-status', 'loaded help/details.html');
  await tap(page, 'Try outside directory');
  await status(page, 'native-webview-status', 'blocked other/details.html');
  await page.goto(page.url());
  await button(page, 'Open tools').waitFor();
  if (args.includes('--win32-narrator')) await readNarrator(page, 'main', 'Host services');
  if (args.includes('--win32-drag-out')) {
    const edit = await draftField(page).boundingBox();
    assert(edit);
    const scrollPoint = { x: edit.x + 30, y: edit.y + edit.height / 2 };
    await page.mouse.move(scrollPoint.x, scrollPoint.y);
    await page.mouse.wheel(0, 320);
    await delay(180);
    const source = await page
      .locator('[data-semantics-identifier="testbed-os-drag-source"]')
      .boundingBox();
    assert(source);
    const dpr = await page.evaluate(() => devicePixelRatio);
    await page.evaluate(() => {
      const events = (window.urivfOutboundProbe = []);
      for (const type of ['pointerdown', 'pointercancel', 'dragstart', 'dragend']) {
        document.addEventListener(type, (event) => {
          if (events.length < 15)
            events.push({
              type,
              x: event.clientX,
              y: event.clientY,
              types: event.dataTransfer?.types,
            });
        });
      }
    });
    const received = native('dragOut', {
      x: Math.round((source.x + 32) * dpr),
      y: Math.round((source.y + source.height / 2) * dpr),
    });
    await page.mouse.move(scrollPoint.x, scrollPoint.y);
    await page.mouse.wheel(0, -320);
    assert(
      received.text && received.uri,
      JSON.stringify({ received, input: await page.evaluate(() => window.urivfOutboundProbe) }),
    );
    console.log('Windows native drop target read the Testbed text and URL');
  }
  const dropTarget = page.locator('[data-semantics-identifier="testbed-os-drop-target"]');
  await dropTarget.waitFor();
  const bounds = await dropTarget.boundingBox();
  const scale = await page.evaluate(() => devicePixelRatio);
  const x = Math.round((bounds.x + 32) * scale),
    y = Math.round((bounds.y + bounds.height / 2) * scale);
  if (explorerDrop || args.includes('--webview-drop')) {
    const fixtureDirectory = path.join(stage, 'explorer-drop');
    fs.mkdirSync(fixtureDirectory);
    const dropFile = path.join(fixtureDirectory, 'urivf-drop-fixture.txt');
    fs.writeFileSync(dropFile, Buffer.from([1, 2, 255]));
    let gesture;
    if (explorerDrop) {
      await page.evaluate(() => {
        window.testbedExplorerEvents = [];
        for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
          document.addEventListener(
            type,
            (event) => {
              if (window.testbedExplorerEvents.length >= 30) window.testbedExplorerEvents.shift();
              window.testbedExplorerEvents.push({
                type,
                x: event.clientX,
                y: event.clientY,
                types: Array.from(event.dataTransfer?.types ?? []),
              });
            },
            true,
          );
        }
      });
      const result = page.locator('[data-semantics-identifier="testbed-host-result"]');
      const before = await result.getAttribute('aria-label');
      const cancelled = native('dragExplorer', { x, y, file: dropFile, cancelDrop: true });
      const cancelEvents = await page.evaluate(() => window.testbedExplorerEvents);
      assert(
        cancelEvents.some(({ type }) => type === 'dragover') &&
          cancelEvents.at(-1)?.type === 'dragleave' &&
          !cancelEvents.some(({ type }) => type === 'drop'),
        JSON.stringify({ cancelled, cancelEvents }),
      );
      assert.equal(await result.getAttribute('aria-label'), before);
      await page.evaluate(() => (window.testbedExplorerEvents.length = 0));
      gesture = native('dragExplorer', { x, y, file: dropFile });
    } else {
      const session = await page.context().newCDPSession(page);
      try {
        const data = { items: [], files: [dropFile], dragOperationsMask: 1 };
        for (const type of ['dragEnter', 'dragOver', 'drop']) {
          await session.send('Input.dispatchDragEvent', {
            type,
            data,
            x: bounds.x + 32,
            y: bounds.y + bounds.height / 2,
          });
        }
      } finally {
        await session.detach();
      }
    }
    try {
      await status(page, 'testbed-host-result', 'urivf-drop-fixture.txt · 3 bytes · 01 02 ff');
    } catch (error) {
      if (gesture)
        console.error(
          'Explorer input and WebView2 events',
          gesture,
          await page.evaluate(() => window.testbedExplorerEvents),
        );
      throw error;
    }
    console.log(
      'Windows file drop and byte range verified',
      explorerDrop ? 'Explorer drop and Escape cancellation' : 'WebView2 CDP',
    );
  }
  const checkIme = args.includes('--win32-ime');
  if (checkIme) await typeKorean(page, 'GKSRMF', '한글');
  await tap(page, 'Open tools');
  const toolsPage = await child('tools');
  toolsPage.on('pageerror', (error) => console.error(error.message));
  toolsPage.on('console', (message) => {
    if (message.type() === 'error') console.error(message.text());
  });
  await toolsPage.getByRole('textbox', { name: 'Window draft', exact: true }).waitFor();
  await button(toolsPage, 'Close this window').waitFor();
  const secondaryTitle = await nameTestWindow(toolsPage, 'tools');
  const toolsWindow = windows.find(({ label }) => label === 'tools');
  assert(toolsWindow);
  assert.equal(
    native('windowState', { windowTitle: secondaryTitle }).hasMenu,
    hasWindowsMenu(toolsWindow),
    'Unexpected Win32 menu on the tools window',
  );
  if (checkIme) {
    await typeKorean(toolsPage, 'SKAN', '나무', secondaryTitle);
    assert.equal(await readDraft(page), '한글');
    console.log('Windows OS Korean IME verified independently in the main and tools windows');
  }
  if (explorerDrop) {
    const moved = native('alternateMonitor', { windowTitle: secondaryTitle });
    if (explorerDropCrossDpi) assert.ok(moved.moved && moved.previous !== moved.current);
    await toolsPage.waitForFunction(
      (expected) => devicePixelRatio === expected,
      moved.current / 96,
    );
    const drop = toolsPage.locator('[data-semantics-identifier="testbed-os-drop-target"]');
    const editor = await draftField(toolsPage).boundingBox();
    assert(editor);
    const pointer = { x: editor.x + editor.width / 2, y: editor.y + editor.height / 2 };
    if (!(await drop.isVisible())) {
      await toolsPage.mouse.move(pointer.x, pointer.y);
      await toolsPage.mouse.wheel(0, 480);
    }
    await drop.waitFor();
    const box = await drop.boundingBox();
    assert(box);
    const mainResult = page.locator('[data-semantics-identifier="testbed-host-result"]');
    const previous = await mainResult.getAttribute('aria-label');
    const directory = path.join(stage, 'secondary-drop');
    fs.mkdirSync(directory);
    const file = path.join(directory, 'urivf-tools-drop.txt');
    fs.writeFileSync(file, Buffer.from([3, 5, 7]));
    const ratio = moved.current / 96;
    if (explorerDropCrossDpi) {
      await toolsPage.evaluate(() => {
        const over = new Set();
        let drop;
        const isFileDrag = (event) =>
          event.isTrusted && event.dataTransfer?.types.includes('Files');
        window.addEventListener(
          'dragover',
          (event) => {
            if (isFileDrag(event)) over.add(devicePixelRatio);
          },
          true,
        );
        window.addEventListener(
          'drop',
          (event) => {
            if (isFileDrag(event)) drop = devicePixelRatio;
          },
          true,
        );
        window.urivfReadDropDpi = () => ({ over: [...over], drop });
      });
    }
    const gesture = native('dragExplorer', {
      windowTitle: secondaryTitle,
      file,
      x: Math.round((box.x + 32) * ratio),
      y: Math.round((box.y + box.height / 2) * ratio),
      moveDropAcrossMonitors: explorerDropCrossDpi,
    });
    await toolsPage.mouse.move(pointer.x, pointer.y);
    await toolsPage.mouse.wheel(0, -480);
    await status(toolsPage, 'testbed-host-result', 'urivf-tools-drop.txt · 3 bytes · 03 05 07');
    assert.equal(await mainResult.getAttribute('aria-label'), previous);
    if (explorerDropCrossDpi) {
      assert.deepEqual([gesture.previousDpi, gesture.currentDpi], [moved.current, moved.previous]);
      const change = await toolsPage.evaluate(() => window.urivfReadDropDpi());
      assert.deepEqual(change, {
        over: [ratio, gesture.currentDpi / 96],
        drop: gesture.currentDpi / 96,
      });
      console.log('Explorer trusted drag events crossed DPI while pressed', change);
    }
    console.log('Explorer file dropped only into the secondary window', {
      fromDpi: moved.previous,
      toDpi: moved.current,
    });
  }
  assert.equal(
    context
      .pages()
      .filter(
        (candidate) => candidate.url().startsWith('https://tauri.localhost/') && tools(candidate),
      ).length,
    1,
  );
  await tap(toolsPage, 'Protect this window');
  await button(toolsPage, 'Allow window close').waitFor();
  await tap(toolsPage, 'Close this window');
  await status(toolsPage, 'testbed-host-result', 'Close request cancelled');
  await tap(toolsPage, 'Allow window close');
  const closed = toolsPage.waitForEvent('close');
  await tap(toolsPage, 'Close this window');
  await closed;
  await status(page, 'testbed-host-result', 'Closed tools');
  await tap(page, 'Open dialog');
  const dialog = await child('dialog');
  await dialog.getByRole('textbox', { name: 'Window draft', exact: true }).waitFor();
  assert.equal(native('windowState').enabled, false);
  if (args.includes('--win32-narrator')) await readNarrator(dialog, 'dialog', 'Open scene texture');
  const dialogClosed = dialog.waitForEvent('close');
  await tap(dialog, 'Close this window');
  await dialogClosed;
  await status(page, 'testbed-host-result', 'Closed dialog');
  assert.equal(native('windowState').enabled, true);
  if (mainHasMenu && args.includes('--menu-shortcut')) {
    assert.equal(native('menuClick').clicked, true);
    const openedFromMenu = await child('tools');
    await openedFromMenu.getByRole('textbox', { name: 'Window draft', exact: true }).waitFor();
    await page.locator('[aria-label*="Menu activations: 1"]').first().waitFor();
    const closedFromMenu = openedFromMenu.waitForEvent('close');
    await tap(openedFromMenu, 'Close this window');
    await closedFromMenu;
    await page.evaluate(() => {
      window.urivfMenuKeyProbe = [];
      window.addEventListener('keydown', (event) => window.urivfMenuKeyProbe.push(event.code), {
        capture: true,
      });
    });
    const shortcut = native('menuShortcut', { x, y });
    const reopened = await child('tools').catch(async (error) => {
      console.error(
        'Menu shortcut focus',
        shortcut,
        await page.evaluate(() => window.urivfMenuKeyProbe),
      );
      throw error;
    });
    await reopened.getByRole('textbox', { name: 'Window draft', exact: true }).waitFor();
    await page.locator('[aria-label*="Menu activations: 2"]').first().waitFor();
    const closedAgain = reopened.waitForEvent('close');
    await tap(reopened, 'Close this window');
    await closedAgain;
    console.log('Windows native menu click and accelerator each dispatched one event');
  }
  console.log('Windows native WebView history, navigation denial, modal and close guards verified');
}

async function verifyWindowClipboard(pages, windows) {
  assert.equal(pages.size, windows.length);
  const reference = windows.find(({ clipboard }) => clipboard?.read && clipboard.write);
  assert(reference, 'The scope check needs one WebView that can save and restore the clipboard');
  const owner = pages.get(reference.label);
  const saved = await nativeClipboard(owner, 'read_text').catch((error) => {
    if (/clipboard is empty|clipboard contents were not available/i.test(String(error))) return '';
    throw error;
  });
  const denial = (error) => /not allowed|permission|forbidden/i.test(String(error));
  try {
    for (const { label, clipboard } of windows) {
      const page = pages.get(label);
      const backend = await page.evaluate(() =>
        window.__TAURI__.core.invoke('plugin:urivf-backend|describe'),
      );
      assert.deepEqual(backend.clipboard, clipboard ?? null);
      const text = 'Urivf ' + label;
      await nativeClipboard(owner, 'write_text', { text });
      if (clipboard?.read) assert.equal(await nativeClipboard(page, 'read_text'), text);
      else await assert.rejects(nativeClipboard(page, 'read_text'), denial);
      if (clipboard?.write) {
        await nativeClipboard(page, 'write_text', { text: text + ' write' });
        assert.equal(await nativeClipboard(owner, 'read_text'), text + ' write');
      } else await assert.rejects(nativeClipboard(page, 'write_text', { text }), denial);
    }
  } finally {
    await nativeClipboard(owner, 'write_text', { text: saved });
  }
  console.log(
    'Windows WebView clipboard ACL verified',
    windows.map(({ label }) => label),
  );
}

async function verifyRunningLink(page, file, url, options) {
  await page.evaluate(async () => {
    window.urivfVerifiedLinks = [];
    window.stopUrivfVerifiedLinks = await window.__TAURI__.event.listen(
      'deep-link://new-url',
      (event) => {
        window.urivfVerifiedLinks.push(...event.payload);
      },
    );
  });
  const ingress = startOwnedCommand(file, [url], { ...options, isolateWindows: true });
  try {
    await page.waitForFunction((url) => window.urivfVerifiedLinks.includes(url), url);
    const links = await page.evaluate(() =>
      window.__TAURI__.core.invoke('plugin:deep-link|get_current'),
    );
    assert.deepEqual(links, [url]);
  } finally {
    await ingress.stop();
    await page.evaluate(() => window.stopUrivfVerifiedLinks());
  }
}

async function verifyNativePicker(page, stage, pid) {
  const filename = 'urivf-selected-file';
  const selected = path.join(stage, filename);
  const bytes = [0, 19, 128, 255];
  fs.writeFileSync(selected, Buffer.from(bytes));
  const title = 'Urivf device file picker verification';
  await page.evaluate(
    ({ title, stage }) => {
      const { invoke } = window.__TAURI__.core;
      window.urivfFileVerification = invoke('plugin:dialog|open', {
        options: { title, defaultPath: stage, multiple: false, directory: false },
      })
        .then(async (path) => ({
          path,
          bytes: path
            ? Array.from(new Uint8Array(await invoke('plugin:fs|read_file', { path })))
            : [],
        }))
        .catch((error) => ({ error: String(error) }));
    },
    { title, stage },
  );
  try {
    capture(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
    Add-Type @'
    using System;
    using System.Runtime.InteropServices;
    public static class UrivfPickerFocus {
      [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
      [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    }
'@
    $name = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $env:URIVF_DEVICE_PICKER_TITLE)
    $owner = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$env:URIVF_DEVICE_PICKER_PID)
    $windowKind = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Window)
    $dialogCondition = [Windows.Automation.AndCondition]::new($name, $owner, $windowKind)
    $fileName = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $env:URIVF_DEVICE_PICKER_FILE)
    $fileKind = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::ListItem)
    $fileCondition = [Windows.Automation.AndCondition]::new($fileName, $fileKind)
    $descendants = [Windows.Automation.TreeScope]::Descendants
    for ($attempt = 0; $attempt -lt 24; $attempt++) {
      $dialog = [Windows.Automation.AutomationElement]::RootElement.FindFirst($descendants, $dialogCondition)
      if ($dialog) {
        $file = $dialog.FindFirst($descendants, $fileCondition)
        if ($file) { break }
      }
      Start-Sleep -Milliseconds 400
    }
    if (!$dialog) { throw 'The process-owned native picker did not appear' }
    if (!$file) { throw 'The native picker did not show the test file' }
    $window = [IntPtr]$dialog.Current.NativeWindowHandle
    [void][UrivfPickerFocus]::SetForegroundWindow($window)
    $file.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
    $confirmId = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty, '1')
    $confirmKind = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
    $confirm = $dialog.FindFirst($descendants, [Windows.Automation.AndCondition]::new($confirmId, $confirmKind))
    if ($confirm -and $confirm.Current.IsEnabled) {
      $confirm.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    } else {
      $file.SetFocus()
      if ([UrivfPickerFocus]::GetForegroundWindow() -ne $window) { throw 'The native picker does not own keyboard focus' }
      [Windows.Forms.SendKeys]::SendWait('{ENTER}')
    }
    `,
      ],
      {
        env: {
          ...process.env,
          URIVF_DEVICE_PICKER_TITLE: title,
          URIVF_DEVICE_PICKER_PID: String(pid),
          URIVF_DEVICE_PICKER_FILE: filename,
        },
        timeout: 20_000,
      },
    );
  } catch (error) {
    const result = await page.evaluate(() =>
      Promise.race([
        window.urivfFileVerification,
        new Promise((resolve) => setTimeout(() => resolve(null), 300)),
      ]),
    );
    if (result?.error) throw new Error(result.error, { cause: error });
    throw error;
  }
  const result = await page.evaluate(() =>
    Promise.race([
      window.urivfFileVerification,
      new Promise((resolve) =>
        setTimeout(() => resolve({ error: 'Native file picker did not complete' }), 10_000),
      ),
    ]),
  );
  assert.equal(result.error, undefined);
  assert.equal(typeof result.path, 'string', 'Native picker must return the selected path');
  assert.equal(path.resolve(result.path).toLowerCase(), selected.toLowerCase());
  assert.deepEqual(result.bytes, bytes);
  console.log('Windows native picker authorized the selected binary file');
}

async function verifyDevicePermissions(page, enabled, stage, initialLink) {
  const unread = path.join(stage, 'unselected.bin');
  fs.writeFileSync(unread, Buffer.from([0, 1, 255]));
  const result = await page.evaluate(
    async ({ enabled, unread }) => {
      const { invoke } = window.__TAURI__.core;
      const denied = async (command, arguments_) => {
        try {
          await invoke(command, arguments_);
          return false;
        } catch (error) {
          return /not allowed|forbidden|permission.denied/i.test(JSON.stringify(error));
        }
      };
      const descriptions = await invoke('plugin:urivf-backend|describe');
      const withStore = enabled.includes('store');
      const key = 'urivf-check-' + crypto.randomUUID();
      const store = (operation, value) =>
        invoke('plugin:urivf-backend|device_store', {
          input: { operation, key, ...(operation === 'set' ? { value } : {}) },
        });
      let stored = null;
      if (withStore) {
        try {
          await store('set', { number: 0, text: '한글' });
          stored = await store('get');
        } finally {
          await store('remove');
        }
      }
      return {
        enabled: descriptions.deviceServices,
        stored,
        omittedStoreDenied:
          withStore ||
          (await denied('plugin:urivf-backend|device_store', { input: { operation: 'get', key } })),
        rawStoreDenied: await denied('plugin:store|load', { path: 'unscoped.json', options: {} }),
        fileDenied: await denied('plugin:fs|read_file', { path: unread }),
        urlDenied: await denied('plugin:opener|open_url', { url: 'file:///not-opened.txt' }),
        initialLinks: enabled.includes('deepLinks')
          ? await invoke('plugin:deep-link|get_current')
          : null,
        permission: enabled.includes('notifications')
          ? await invoke('plugin:notification|is_permission_granted')
          : null,
      };
    },
    { enabled, unread },
  );
  assert.deepEqual(result.enabled, enabled);
  assert.deepEqual(
    result.stored,
    enabled.includes('store') ? { found: true, value: { number: 0, text: '한글' } } : null,
  );
  for (const key of ['omittedStoreDenied', 'rawStoreDenied', 'fileDenied', 'urlDenied'])
    assert.equal(result[key], true, key);
  assert.deepEqual(result.initialLinks, initialLink ? [initialLink] : null);
  assert.ok(result.permission === null || typeof result.permission === 'boolean');
}

async function verifyWebViewClipboard(page, activate) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    for (const name of ['clipboard-read', 'clipboard-write'])
      await cdp.send('Browser.setPermission', {
        permission: { name },
        setting: 'granted',
        origin: new URL(page.url()).origin,
        browserContextId: targetInfo.browserContextId,
      });
    await activate('Text inputs');
    const field = page.getByRole('textbox', { name: 'Write something', exact: true });
    await field.waitFor();
    const at = await field.boundingBox();
    assert(at);
    const x = at.x + Math.min(40, at.width / 2),
      y = at.y + at.height / 2;
    const saved = await page.evaluate(() => navigator.clipboard.readText());
    const editor = (expected, requireSelection = false) =>
      page.waitForFunction(
        ({ expected, requireSelection }) => {
          const element = document.activeElement;
          const input = element?.editContext;
          const text = input?.text ?? element?.value;
          const start = input?.selectionStart ?? element?.selectionStart;
          const end = input?.selectionEnd ?? element?.selectionEnd;
          return text === expected && (!requireSelection || (start === 0 && end === text.length));
        },
        { expected, requireSelection },
        { timeout: 8_000 },
      );
    try {
      await page.evaluate(() => navigator.clipboard.writeText(''));
      await page.mouse.click(x, y);
      await page.keyboard.press('Control+a');
      await page.keyboard.insertText('Testbed fallback');
      await editor('Testbed fallback');
      await page.keyboard.press('Control+a');
      await editor('Testbed fallback', true);
      await page.keyboard.press('Control+c');
      await page.waitForFunction(
        async () => (await navigator.clipboard.readText()) === 'Testbed fallback',
        undefined,
        { timeout: 8_000 },
      );
      await page.evaluate(() => navigator.clipboard.writeText('WebView 읽기'));
      await page.keyboard.press('Control+v');
      await editor('WebView 읽기');
    } finally {
      await page.evaluate((text) => navigator.clipboard.writeText(text), saved);
    }
    console.log('Windows Testbed widget copied and pasted through the WebView clipboard');
  } finally {
    await cdp.detach();
  }
}
