// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { execute } from '../sdk/tooling/cli/src/commands.mjs';
import {
  openHostServices,
  recoverDirectContext,
  recoverWorkerContext,
  trackTestbedWorkers,
  workerContextProbeScript,
} from './fixtures/testbed-platform-views.mjs';

if (!process.argv.includes('--child')) {
  await execute(process.execPath, [import.meta.filename, '--child']);
  process.exit(0);
}
const root = path.resolve('sample/urivf-testbed-app-3/.urivf/web');
const contentTypes = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.wasm': 'application/wasm',
  '.css': 'text/css',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
};
const server = http
  .createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + path.sep)) {
      response.writeHead(400).end();
      return;
    }
    try {
      const data = await fs.readFile(file);
      response.writeHead(200, {
        'Content-Type': contentTypes[path.extname(file)] ?? 'application/octet-stream',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cache-Control': 'no-store',
      });
      if (/^urivf-render-worker-.*\.js$/.test(path.basename(file)))
        response.write(workerContextProbeScript);
      response.end(data);
    } catch {
      response.writeHead(404).end();
    }
  })
  .listen(0, '127.0.0.1');
await once(server, 'listening');
const endpoint = 'http://127.0.0.1:' + server.address().port;
const button = (page, name) => page.getByRole('button', { name, exact: true }).first();
const semantics = (page, identifier) => page.locator(`[data-semantics-identifier="${identifier}"]`);
async function tap(page, locator) {
  await locator.waitFor({ state: 'visible' });
  const rect = await locator.boundingBox();
  assert(rect && rect.width > 0 && rect.height > 0);
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
}
const target = (page) => semantics(page, 'testbed-os-drop-target');
const result = (page) => semantics(page, 'testbed-host-result');
async function drop(page, point, name) {
  await page.evaluate(
    ({ point, name }) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.of(1, 2, 255)], name));
      transfer.setData('text/plain', 'external text');
      transfer.setData('text/uri-list', '# example\r\nhttps://example.org/drop');
      const element = document.elementFromPoint(point.x, point.y);
      for (const type of ['dragenter', 'dragover', 'drop'])
        element.dispatchEvent(
          new DragEvent(type, {
            clientX: point.x,
            clientY: point.y,
            dataTransfer: transfer,
            bubbles: true,
            cancelable: true,
          }),
        );
    },
    { point, name },
  );
}
async function screenSample(page, locator, dx, dy) {
  const { x, y } = await locator.boundingBox();
  const screenshot = await page.screenshot({
    clip: { x: Math.ceil(x + dx), y: Math.ceil(y + dy), width: 8, height: 5 },
  });
  return page.evaluate(async (encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    image.close();
    return Array.from(context.getImageData(0, 0, 8, 5).data);
  }, screenshot.toString('base64'));
}

async function sampleUntil(page, locator, dx, dy, matches) {
  let pixels;
  for (let attempt = 0; attempt < 24; attempt++) {
    pixels = await screenSample(page, locator, dx, dy);
    if (matches(pixels)) return pixels;
    await page.waitForTimeout(70);
  }
  assert.fail('Unexpected preview pixel ' + pixels?.slice(0, 4));
}

const near = (channels, expected) =>
  expected.every((value, index) => Math.abs(channels[index] - value) <= 2);

function observeEffectResources() {
  const counts = {};
  const contexts = new Set();
  const childSurfaces = new WeakSet();
  const own = (object, type, size) => {
    if (!object) return object;
    const stat = (counts[type] ??= { created: 0, deleted: 0, widths: [], heights: [] });
    ++stat.created;
    if (size) {
      const width = object.width();
      const height = object.height();
      if (!stat.widths.includes(width)) stat.widths.push(width);
      if (!stat.heights.includes(height)) stat.heights.push(height);
    }
    const remove = object.delete;
    object.delete = function () {
      remove.call(this);
      ++stat.deleted;
    };
    return object;
  };
  // Observe the factory result without modifying the pinned CanvasKit assets.
  Object.defineProperty(HTMLScriptElement.prototype, 'urivfCanvasKit', {
    configurable: true,
    set(factory) {
      Object.defineProperty(this, 'urivfCanvasKit', {
        value: (fetch) => {
          const initialize = factory(fetch);
          return async (options) => {
            const ck = await initialize(options);
            const surface = ck.Surface.prototype;
            const makeSurface = surface.makeSurface;
            surface.makeSurface = function (...args) {
              const child = own(makeSurface.apply(this, args), 'childSurface', true);
              if (child) childSurfaces.add(child);
              return child;
            };
            const fromTexture = surface.makeImageFromTexture;
            surface.makeImageFromTexture = function (...args) {
              return own(fromTexture.apply(this, args), 'wgslOutput', true);
            };
            const snapshot = surface.makeImageSnapshot;
            surface.makeImageSnapshot = function (bounds) {
              const image = snapshot.call(this, bounds);
              if (childSurfaces.has(this)) return own(image, 'childImage', true);
              return bounds ? own(image, 'backdropImage', true) : image;
            };
            const makeProgram = ck.RuntimeEffect.Make;
            ck.RuntimeEffect.Make = function (source, reportError) {
              const program = makeProgram.call(this, source, reportError);
              if (source.includes('uniform float amount;')) return own(program, 'tintProgram');
              if (source.includes('uniform float4 sigmas;')) return own(program, 'blurProgram');
              return program;
            };
            const makeContext = ck.MakeWebGLContext;
            ck.MakeWebGLContext = function (...args) {
              const context = makeContext.apply(this, args);
              if (context) {
                contexts.add(context);
                const remove = context.delete;
                context.delete = function () {
                  contexts.delete(this);
                  remove.call(this);
                };
              }
              return context;
            };
            return ck;
          };
        },
      });
    },
  });
  window.readEffectResources = () => ({
    counts,
    cacheBytes: [...contexts].map((context) => {
      const usage = context.getResourceCacheUsageBytes();
      // The pinned CanvasKit wrapper selects the context and omits the binding's result.
      return usage ?? context._getResourceCacheUsageBytes();
    }),
  });
}

let browser;
try {
  browser = await chromium.launch({
    channel: 'chrome',
  });
  for (const mode of ['direct', 'worker-transfer', 'worker-shared']) {
    const page = await browser.newPage({ viewport: { width: 1240, height: 940 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    try {
      if (mode === 'direct') {
        await page.addInitScript(observeEffectResources);
        await page.addInitScript(() => {
          const media = navigator.mediaDevices;
          if (!media) return;
          media.getUserMedia = async () => {
            const canvas = document.createElement('canvas');
            canvas.width = 64;
            canvas.height = 32;
            const draw = canvas.getContext('2d');
            const stream = canvas.captureStream(20);
            window.testbedCameraTrack = stream.getVideoTracks()[0];
            let x = 0;
            const timer = setInterval(() => {
              if (window.testbedCameraTrack.readyState === 'ended') {
                clearInterval(timer);
                return;
              }
              draw.fillStyle = x++ % 2 ? 'red' : 'green';
              draw.fillRect(0, 0, 64, 32);
            }, 50);
            return stream;
          };
        });
      } else {
        await page.addInitScript(trackTestbedWorkers);
      }
      await page.goto(endpoint + '/?renderMode=' + mode);
      await page
        .locator(`canvas[data-urivf-frame-ready="true"][data-urivf-render-path="${mode}"]`)
        .first()
        .waitFor();
      await openHostServices(page);
      if (mode === 'direct') {
        const dropPoint = async () => {
          const box = await target(page).boundingBox();
          assert(box);
          return { x: box.x + 10, y: box.y + 12 };
        };
        let point = await dropPoint();
        await drop(page, point, 'sample.bin');
        await page.waitForFunction(() =>
          document
            .querySelector('[data-semantics-identifier="testbed-host-result"]')
            ?.getAttribute('aria-label')
            ?.includes('sample.bin · 3 bytes · 01 02 ff'),
        );
        const previousResult = await result(page).getAttribute('aria-label');
        assert.match(previousResult, /Text: external text/);
        assert.match(previousResult, /URI: https:\/\/example\.org\/drop/);
        point = await dropPoint();
        const source = await semantics(page, 'testbed-os-drag-source').boundingBox();
        assert(source);
        await page.mouse.move(source.x + 32, source.y + source.height / 2);
        await page.mouse.down();
        try {
          await page.mouse.move(point.x, point.y, { steps: 10 });
          await page.mouse.move(point.x + 2, point.y, { steps: 2 });
        } finally {
          await page.mouse.up();
        }
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-semantics-identifier="testbed-host-result"]')
              ?.getAttribute('aria-label') ===
            'Text: Urivf outbound text\nURI: https://example.org/urivf-drag',
        );
        const outboundResult = await result(page).getAttribute('aria-label');
        point = await dropPoint();
        await tap(page, button(page, 'Open drop barrier'));
        await drop(page, point, 'blocked.bin');
        await tap(page, button(page, 'Dismiss drop barrier'));
        assert.equal(await result(page).getAttribute('aria-label'), outboundResult);
        let editor = page.getByRole('textbox', { name: 'Window draft' });
        await tap(page, editor);
        await page.waitForFunction(
          () => document.activeElement?.getAttribute('aria-label') === 'Window draft',
        );
        await page.keyboard.press('Tab');
        await page
          .waitForFunction(
            () => {
              const element = document.activeElement;
              return (
                element instanceof HTMLButtonElement && element.tabIndex === 0 && !element.disabled
              );
            },
            undefined,
            { timeout: 5_000 },
          )
          .catch(async (error) => {
            const active = await page.evaluate(() =>
              document.activeElement?.outerHTML.slice(0, 180),
            );
            throw new Error('Tab did not reach a published control: ' + active, { cause: error });
          });
        await tap(page, editor);
        await page.keyboard.insertText('Persistent draft 한글');
        await page.waitForFunction(async (draft) => {
          const databases = await indexedDB.databases();
          if (!databases.some((database) => database.name === 'urivf.restoration')) return false;
          return new Promise((resolve, reject) => {
            const open = indexedDB.open('urivf.restoration', 1);
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              const transaction = db.transaction('checkpoints');
              const rows = transaction.objectStore('checkpoints').getAll();
              transaction.oncomplete = () => {
                db.close();
                resolve(
                  rows.result.some(({ data }) =>
                    new TextDecoder()
                      .decode(Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0)))
                      .includes(draft),
                  ),
                );
              };
              transaction.onabort = () => {
                db.close();
                reject(transaction.error);
              };
            };
          });
        }, 'Persistent draft 한글');
        await page.reload();
        editor = page.getByRole('textbox', { name: 'Window draft' });
        await editor.waitFor();
        await page.waitForFunction(() => {
          const element = document.querySelector('[aria-label="Window draft"]');
          return (element?.editContext?.text ?? element?.value) === 'Persistent draft 한글';
        });
      }
      const readResources = () => page.evaluate(() => window.readEffectResources());
      const baselineResources = mode === 'direct' ? await readResources() : undefined;
      await tap(page, button(page, 'Open scene effects'));
      const change = button(page, 'Disable effects');
      await change.waitFor();
      const child = semantics(page, 'testbed-child-filter');
      const backdrop = semantics(page, 'testbed-backdrop-filter');
      const nestedBackdrop = semantics(page, 'testbed-nested-backdrop-filter');
      const webglBackdrop = semantics(page, 'testbed-webgl2-backdrop');
      await child.waitFor();
      const colored = await sampleUntil(page, child, 1, 18, (value) =>
        near(value, [71, 197, 62, 255]),
      );
      // Wait for the settled route. Its transition can temporarily blend the blur preview.
      const isBlurred = (pixels) => near(pixels, [211, 132, 109, 255]);
      const blurred = await sampleUntil(page, backdrop, 227, 32, isBlurred);
      // The gaps between stripes sample transparency inside the opacity layer.
      const isNestedBlurred = (value) => near(value, [127, 76, 64, 255]);
      await sampleUntil(page, nestedBackdrop, 227, 32, isNestedBlurred);
      const webglTop = (value) => near(value, [48, 175, 0, 255]);
      const webglBottom = (value) => near(value, [160, 32, 0, 255]);
      await sampleUntil(page, webglBackdrop, 16, 20, webglTop);
      await sampleUntil(page, webglBackdrop, 16, 78, webglBottom);
      await tap(page, change);
      await button(page, 'Enable effects').waitFor();
      const isStripe = (value) => near(value, [197, 62, 71, 255]);
      const baseline = await sampleUntil(page, child, 1, 18, isStripe);
      const stripes = await sampleUntil(page, backdrop, 227, 32, isStripe);
      await sampleUntil(page, nestedBackdrop, 227, 32, (value) => near(value, [156, 58, 69, 255]));
      await sampleUntil(page, webglBackdrop, 16, 20, (value) => near(value, [175, 48, 0, 255]));
      assert.notDeepEqual(colored, baseline, mode + ' child effect did not affect pixels');
      assert.notDeepEqual(blurred, stripes, mode + ' backdrop blur did not affect pixels');
      const recover = () =>
        mode === 'direct' ? recoverDirectContext(page) : recoverWorkerContext(page, mode);
      await tap(page, button(page, 'Enable effects'));
      await sampleUntil(page, child, 1, 18, (pixels) => near(pixels, [71, 197, 62, 255]));
      let beforeRecovery;
      if (baselineResources) {
        for (let cycle = 0; cycle < 6; cycle++) {
          await tap(page, button(page, 'Disable effects'));
          await tap(page, button(page, 'Enable effects'));
        }
        beforeRecovery = await readResources();
      }
      await recover();
      await sampleUntil(page, child, 1, 18, (pixels) => near(pixels, [71, 197, 62, 255]));
      await sampleUntil(page, backdrop, 227, 32, isBlurred);
      await sampleUntil(page, nestedBackdrop, 227, 32, isNestedBlurred);
      await sampleUntil(page, webglBackdrop, 16, 20, webglTop);
      if (beforeRecovery) {
        const recovered = await readResources();
        assert(beforeRecovery.cacheBytes.some((bytes) => Number.isFinite(bytes) && bytes > 0));
        for (const type of ['childSurface', 'childImage', 'backdropImage', 'wgslOutput']) {
          const { created, deleted } = beforeRecovery.counts[type];
          assert.ok(created >= 12 && created === deleted, JSON.stringify(beforeRecovery));
          assert.equal(recovered.counts[type].created, recovered.counts[type].deleted);
        }
        for (const type of ['tintProgram', 'blurProgram']) {
          assert.equal(beforeRecovery.counts[type].created, 1, JSON.stringify(beforeRecovery));
          assert.deepEqual(
            [recovered.counts[type].created, recovered.counts[type].deleted],
            [2, 1],
          );
        }
        console.log(
          'CanvasKit scene effect resources',
          JSON.stringify({
            baselineCache: baselineResources.cacheBytes,
            beforeRecovery,
            recovered,
          }),
        );
      }
      await page.goto(endpoint + '/?renderMode=' + mode);
      await tap(page, button(page, 'Open scene texture'));
      await tap(page, button(page, 'Play video'));
      const texture = semantics(page, 'testbed-scene-texture');
      await texture.waitFor();
      await page.waitForTimeout(250);
      if (mode === 'direct') {
        await tap(page, button(page, 'Pause source'));
        await button(page, 'Resume source').waitFor();
      }
      await tap(page, button(page, 'Freeze'));
      await button(page, 'Unfreeze').waitFor();
      await page.waitForTimeout(180);
      const frozen = await screenSample(page, texture, 195, 110);
      if (mode === 'direct') {
        await tap(page, button(page, 'Seek +1 second'));
        await tap(page, button(page, 'Resize texture'));
        assert.deepEqual(await screenSample(page, texture, 195, 110), frozen);
      }
      await recover();
      await sampleUntil(page, texture, 195, 110, (values) =>
        values.every((channel, index) => channel === frozen[index]),
      );
      await tap(page, button(page, 'Unfreeze'));
      await sampleUntil(page, texture, 195, 110, (value) =>
        value.some((channel, index) => channel !== frozen[index]),
      );
      if (mode === 'direct') {
        await tap(page, button(page, 'Recreate'));
        await texture.waitFor();
      }
      await tap(page, button(page, 'Stop'));
      await texture.waitFor({ state: 'detached' });
      console.log(mode, 'recovered effect and frozen texture pixels after WebGL context loss');
      if (mode === 'direct') {
        console.log('VideoFrame freeze, seek, resize, recreation and stop verified in the scene');
        await tap(page, button(page, 'Open camera'));
        await texture.waitFor();
        await page.waitForTimeout(210);
        assert.equal(await page.evaluate(() => window.testbedCameraTrack?.readyState), 'live');
        await tap(page, button(page, 'Stop'));
        assert.equal(await page.evaluate(() => window.testbedCameraTrack?.readyState), 'ended');
        await page.goto(endpoint + '/?renderMode=' + mode);
        await tap(page, button(page, 'Open Core widgets'));
        await tap(page, button(page, 'Insert first item'));
        const inserted = semantics(page, 'core-widget-item-3');
        await inserted.waitFor();
        await tap(page, button(page, 'Remove first item'));
        await inserted.waitFor({ state: 'detached' });
        await semantics(page, 'core-widget-item-1').waitFor();
        await tap(page, button(page, 'Record value'));
        await tap(page, button(page, 'Undo value'));
        const value = semantics(page, 'core-widget-value');
        await value.and(page.locator('[aria-label="Value 0"]')).waitFor();
        await tap(page, button(page, 'Redo value'));
        await value.and(page.locator('[aria-label="Value 1"]')).waitFor();
        await tap(page, button(page, 'Show portal'));
        const portal = button(page, 'Close portal rtl');
        await tap(page, portal);
        await portal.waitFor({ state: 'detached' });
        console.log('Animated list, undo/redo and inherited OverlayPortal direction verified');
      }
      assert.deepEqual(errors, [], mode + ' browser errors');
      console.log(
        mode,
        'child and backdrop pixels',
        colored.slice(0, 4),
        baseline.slice(0, 4),
        blurred.slice(0, 4),
        stripes.slice(0, 4),
      );
    } catch (error) {
      console.error(
        mode,
        errors,
        await page
          .locator('main')
          .ariaSnapshot()
          .catch(() => ''),
      );
      throw error;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
