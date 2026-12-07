// SPDX-License-Identifier: BSD-3-Clause
// Run against installed Release bundles from either revision with the same browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  beginFrameIntervals,
  floatingButtonCenters,
  expectedButtonRuns,
  endFrameIntervals,
  summarizeFrameIntervals,
} from './taffy-frame-intervals.mjs';
import { chromium } from 'playwright';

const root = fs.realpathSync(process.argv[2]);
const sceneName = process.argv.slice(3).find((arg) => !arg.startsWith('--')) ?? 'grid';
if (!['grid', 'wrap', 'gallery'].includes(sceneName)) throw Error('Unknown scene: ' + sceneName);
const wrap = sceneName === 'wrap';
const grid = sceneName === 'grid';
const mime = {
  '.wasm': 'application/wasm',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const file = path.resolve(
    root,
    '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname),
  );
  if (
    !file.startsWith(root + path.sep) ||
    !fs.statSync(file, { throwIfNoEntry: false })?.isFile()
  ) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'content-type': mime[path.extname(file)] ?? 'application/octet-stream',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
  });
  if (file.endsWith('.js')) {
    // Subscribe through the framework's existing begin/end-frame observer. Only
    // the response served by this local test server is instrumented.
    const js = fs
      .readFileSync(file, 'utf8')
      .replace(
        /=this\.buildOwner\.appDiagnostics(?=[,;])/g,
        '=(globalThis.urivfSceneRoot=this,(this.buildOwner.appDiagnostics??=new Set).add(globalThis.layoutObserver))',
      );
    res.end(js);
  } else fs.createReadStream(file).pipe(res);
});

let browser;
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] });
  const width = grid ? 1680 : wrap ? 420 : 393;
  const page = await browser.newPage({
    viewport: { width, height: grid ? 1000 : 800 },
    deviceScaleFactor: 1,
  });
  const cdp = await page.context().newCDPSession(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('404')) errors.push(m.text());
  });
  await page.addInitScript((traceCopies) => {
    if (traceCopies) {
      const memories = new Set();
      window.taffyMemories = memories;
      const slice = Uint8Array.prototype.slice;
      Uint8Array.prototype.slice = function (...args) {
        const result = slice.apply(this, args);
        for (const memory of memories)
          if (this.buffer === memory.buffer) {
            window.wire.copiedResponseBytes += result.byteLength;
            break;
          }
        return result;
      };
    }
    window.samples = [];
    window.engineCounts = {};
    window.wire = { sent: 0, received: 0, millis: 0, copiedResponseBytes: 0 };
    window.layoutObserver = {
      measureFrames: () => true,
      beginFrame() {},
      endFrame(_nodes, sample) {
        if (sample)
          window.samples.push({
            ...sample,
            width: window.urivfSceneRoot.metrics.logicalWidth,
            time: performance.now(),
          });
      },
    };
    const Real = WebAssembly.Instance;
    WebAssembly.Instance = new Proxy(Real, {
      construct(target, args) {
        const instance = Reflect.construct(target, args),
          e = instance.exports;
        if (!e.taffy_version) return instance;
        window.taffyMemories?.add(e.memory);
        const exports = { ...e };
        exports.taffy_reserve = (length) => {
          window.wire.sent += length;
          return e.taffy_reserve(length);
        };
        for (const [name, fn] of Object.entries(e)) {
          if (typeof fn !== 'function' || /^(taffy_|__)/.test(name)) continue;
          exports[name] = () => {
            const start = performance.now(),
              length = fn();
            window.wire.millis += performance.now() - start;
            window.wire.received += length;
            window.wire.linearMemoryBytes = e.memory.buffer.byteLength;
            window.engineCounts[name] = (window.engineCounts[name] ?? 0) + 1;
            return length;
          };
        }
        return { exports };
      },
    });
  }, process.argv.includes('--trace-copies'));
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.waitForFunction(() => window.samples.length > 0, null, { timeout: 60000 });
  const first = await page.evaluate(() => window.samples[0]);
  console.log(
    'installed view',
    JSON.stringify(
      await page.evaluate(() => ({
        renderer: document.querySelector('canvas[data-urivf-render-path]')?.dataset.urivfRenderPath,
        host: document.documentElement.dataset.urivfHost,
        build: document.documentElement.dataset.urivfFrontendBuildId,
      })),
    ),
  );
  console.log('first published frame', JSON.stringify(first));
  function percentile(values, fraction) {
    const sorted = values.toSorted((a, b) => a - b);
    return sorted[Math.ceil(sorted.length * fraction) - 1];
  }
  async function resizeScene(label) {
    const scale = grid ? 80 : wrap ? 120 : 32;
    const trials = [],
      intervals = [];
    const start = await page.evaluate(() => ({ ...window.wire }));
    for (let i = 0; i < 8; i++) {
      const previous = await page.evaluate(() => window.samples.length);
      await page.evaluate(beginFrameIntervals);
      const targetWidth = i % 2 ? width : width - scale;
      await page.setViewportSize({
        width: targetWidth,
        height: grid ? 1000 : 800,
      });
      await page.waitForFunction(
        ({ previous, targetWidth }) =>
          window.samples
            .slice(previous)
            .some((s) => s.layout > 0 && Math.abs(s.width - targetWidth) < 1),
        { previous, targetWidth },
        { polling: 'raf', timeout: 20000 },
      );
      const samples = await page.evaluate(
        ({ previous, targetWidth }) =>
          window.samples.slice(previous).filter((s) => Math.abs(s.width - targetWidth) < 1),
        { previous, targetWidth },
      );
      const sample = samples.reduce((max, s) => (s.layout > max.layout ? s : max));
      trials.push(sample);
      if (wrap) {
        const wanted = i % 2 === 0;
        await page.waitForFunction(
          '(' +
            expectedButtonRuns.toString() +
            ')((' +
            floatingButtonCenters.toString() +
            ')(), ' +
            wanted +
            ')',
          undefined,
          { timeout: 20000 },
        );
        const centers = await page.evaluate(floatingButtonCenters);
        assert.ok(expectedButtonRuns(centers, i % 2 === 0), JSON.stringify(centers));
        if (i < 2) console.log('button centers', JSON.stringify(centers));
      }
      const gaps = await page.evaluate(endFrameIntervals);
      intervals.push(
        ...gaps
          .filter((gap) => gap.start < sample.time)
          .map((gap) => ({ ms: gap.ms, budget: sample.refreshInterval ?? 1000 / 60 })),
      );
    }
    const ms = trials.map((s) => s.layout);
    const wire = await page.evaluate(() => window.wire);
    console.log(
      label,
      JSON.stringify({
        resizes: ms.length,
        ...summarizeFrameIntervals(intervals),
        layoutP50: percentile(ms, 0.5),
        layoutP95: percentile(ms, 0.95),
        layoutOverBudget: trials.filter((s) => s.layout > (s.refreshInterval ?? 1000 / 60)).length,
        binaryRequestBytes: wire.sent - start.sent,
        binaryResponseBytes: wire.received - start.received,
        ...(process.argv.includes('--trace-copies')
          ? { wasmResponseCopyBytes: wire.copiedResponseBytes - start.copiedResponseBytes }
          : {}),
        engineMs: wire.millis - start.millis,
        wasmLinearMemoryBytes: wire.linearMemoryBytes ?? 0,
        wasmFileBytes:
          fs.statSync(path.join(root, 'runtime', 'taffy.wasm'), { throwIfNoEntry: false })?.size ??
          0,
        javascriptHeapBytes: (await cdp.send('Runtime.getHeapUsage')).usedSize,
      }),
    );
  }
  if (grid) {
    await page
      .locator('[aria-label="Brightness"]')
      .first()
      .waitFor({ state: 'attached', timeout: 20000 });
    await resizeScene('grid');
  } else if (wrap) {
    await page.locator('[aria-label="Large"]').first().waitFor({ state: 'attached' });
    await resizeScene('button-wrap');
  } else {
    const mixed = page.locator('[aria-label="입력·버튼 스크롤"]').first();
    await mixed.waitFor({ state: 'attached' });
    await resizeScene('gallery');
    const bounds = await mixed.boundingBox();
    assert.ok(bounds);
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.locator('[aria-label="처음으로"]').first().waitFor({ state: 'attached' });
    await resizeScene('mixed-scroll');
    const clickLabel = async (label) => {
      const r = await page
        .locator('[aria-label="' + label + '"], [aria-description="' + label + '"]')
        .first()
        .boundingBox();
      assert.ok(r, label);
      await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
    };
    const jumps = [];
    for (let i = 0; i < 8; i++) {
      const previous = await page.evaluate(() => window.samples.length);
      await clickLabel(i % 2 ? '처음으로' : '끝으로');
      await page.waitForFunction(
        ({ previous, label }) => {
          const r = document.querySelector('[aria-label="' + label + '"]')?.getBoundingClientRect();
          return (
            window.samples.length > previous &&
            r &&
            r.height > 0 &&
            r.top >= 0 &&
            r.top < innerHeight
          );
        },
        { previous, label: i % 2 ? '메시지 01' : '메시지 12' },
        { timeout: 20000 },
      );
      jumps.push(
        await page.evaluate(
          (n) => Math.max(...window.samples.slice(n).map((s) => s.layout)),
          previous,
        ),
      );
    }
    console.log(
      'mixed-scroll-jump',
      JSON.stringify({
        samples: jumps.length,
        layoutP50: percentile(jumps, 0.5),
        layoutP95: percentile(jumps, 0.95),
      }),
    );
    const beforeReturn = await page.evaluate(() => ({
      count: window.samples.length,
      time: performance.now(),
    }));
    await clickLabel('갤러리로 돌아가기');
    await mixed.waitFor({ state: 'attached' });
    await page.waitForFunction(
      (n) => !document.querySelector('[aria-label="처음으로"]') && window.samples.length > n,
      beforeReturn.count,
      { timeout: 20000 },
    );
    const back = await page.evaluate(({ count, time }) => {
      const frames = window.samples.slice(count);
      return {
        frames: frames.length,
        layoutMs: Math.max(...frames.map((s) => s.layout)),
        toPublicationMs: frames.at(-1).time - time,
      };
    }, beforeReturn);
    console.log('gallery-return', JSON.stringify(back));
  }
  console.log('engine calls', JSON.stringify(await page.evaluate(() => window.engineCounts)));
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
