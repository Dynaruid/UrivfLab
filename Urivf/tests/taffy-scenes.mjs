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
  elevationLabels,
  endFrameIntervals,
  summarizeFrameIntervals,
} from './taffy-frame-intervals.mjs';
import { chromium } from 'playwright';

const root = fs.realpathSync(process.argv[2]);
const built = JSON.parse(fs.readFileSync(path.join(root, 'build.json'), 'utf8'));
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
  fs.createReadStream(file).pipe(res);
});

let browser;
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] });
  const width = grid ? 508 : wrap ? 420 : 393;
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
  await page.addInitScript(() => {
    window.samples = [];
    window.wire = { sent: 0, received: 0, calls: 0, millis: 0 };
    let readMetrics;
    window.urivfTestbedMetricsProbe = (read) => {
      readMetrics = read;
    };
    window.urivfTestbedFrameProbe = (drain, startup) => {
      const frames = new Map();
      window.startup = startup;
      window.readLayoutSamples = () => {
        const batch = drain();
        if (batch.overwritten || batch.invalid)
          throw new Error(
            'Lost frame diagnostics: ' +
              JSON.stringify({
                overwritten: batch.overwritten,
                invalid: batch.invalid,
              }),
          );
        for (const entry of batch.samples) {
          const id = entry.view + '/' + entry.owner + '/' + entry.frame;
          const sample = frames.get(id) ?? {
            id,
            width: entry.logicalWidth ?? readMetrics?.().logicalWidth,
            build: 0,
            layout: 0,
            paint: 0,
            wait: 0,
            apply: 0,
          };
          switch (entry.stage) {
            case 'build':
              sample.build += entry.duration;
              break;
            case 'layout':
              sample.layout += entry.duration;
              break;
            case 'paint':
              sample.paint += entry.duration;
              break;
            case 'layout-wait':
              sample.wait += entry.duration;
              break;
            case 'taffy-result-apply':
            case 'layout-publish':
              sample.apply += entry.duration;
              break;
            case 'taffy-request':
              window.wire.sent += entry.bytes;
              window.wire.calls += entry.count;
              window.wire.millis += entry.duration;
              break;
            case 'taffy-response':
              window.wire.received += entry.bytes;
              break;
            case 'semantics-publish':
              sample.time = entry.end;
              break;
          }
          frames.set(id, sample);
        }
        for (const [id, sample] of frames) {
          if (!sample.time) continue;
          if (sample.layout > 0) window.samples.push(sample);
          frames.delete(id);
        }
        while (frames.size > 32) frames.delete(frames.keys().next().value);
        return window.samples;
      };
    };
  });
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.waitForFunction(() => (window.readLayoutSamples?.().length ?? 0) > 0, null, {
    timeout: 60000,
  });
  const first = await page.evaluate(() => window.readLayoutSamples()[0]);
  console.log(
    'installed view',
    JSON.stringify(
      await page.evaluate(
        (buildId) => ({
          renderer: document.querySelector('canvas[data-urivf-render-path]')?.dataset
            .urivfRenderPath,
          host: document.documentElement.dataset.urivfHost,
          build: document.documentElement.dataset.urivfFrontendBuildId ?? buildId,
        }),
        built.buildId,
      ),
    ),
  );
  console.log('first published frame', JSON.stringify(first));
  function percentile(values, fraction) {
    const sorted = values.toSorted((a, b) => a - b);
    return sorted[Math.ceil(sorted.length * fraction) - 1];
  }
  async function resizeScene(label) {
    const scale = grid ? 80 : wrap ? 120 : 32;
    const semantics = {};
    const trials = [],
      intervals = [];
    const start = await page.evaluate(() => {
      window.readLayoutSamples();
      return { ...window.wire };
    });
    for (let i = 0; i < 8; i++) {
      const previous = await page.evaluate(() => window.readLayoutSamples?.().length ?? 0);
      await page.evaluate(beginFrameIntervals);
      const targetWidth = i % 2 ? width : width - scale;
      await page.setViewportSize({
        width: targetWidth,
        height: grid ? 1000 : 800,
      });
      await page.waitForFunction(
        ({ previous, targetWidth }) =>
          window
            .readLayoutSamples()
            .slice(previous)
            .some((s) => s.layout > 0 && Math.abs(s.width - targetWidth) < 1),
        { previous, targetWidth },
        { polling: 'raf', timeout: 20000 },
      );
      const samples = await page.evaluate(
        ({ previous, targetWidth }) =>
          window
            .readLayoutSamples()
            .slice(previous)
            .filter((s) => Math.abs(s.width - targetWidth) < 1),
        { previous, targetWidth },
      );
      const sample = samples.reduce((max, s) => (s.layout > max.layout ? s : max));
      trials.push(sample);
      if (grid && i < 2) semantics[targetWidth] = await page.evaluate(elevationLabels);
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
        ...(grid ? { semantics, layoutTrialsMs: ms } : {}),
        ...summarizeFrameIntervals(intervals),
        layoutP50: percentile(ms, 0.5),
        layoutP95: percentile(ms, 0.95),
        layoutOverBudget: trials.filter((s) => s.layout > (s.refreshInterval ?? 1000 / 60)).length,
        binaryRequestBytes: wire.sent - start.sent,
        binaryResponseBytes: wire.received - start.received,
        taffyCalls: wire.calls - start.calls,
        taffyMs: wire.millis - start.millis,
        layoutWaitP95: percentile(
          trials.map((sample) => sample.wait),
          0.95,
        ),
        resultApplyP95: percentile(
          trials.map((sample) => sample.apply),
          0.95,
        ),
        wasmFileBytes:
          fs.statSync(path.join(root, 'runtime', 'taffy.wasm'), { throwIfNoEntry: false })?.size ??
          0,
        javascriptHeapBytes: (await cdp.send('Runtime.getHeapUsage')).usedSize,
      }),
    );
  }
  if (grid) {
    const elevation = page.locator('[aria-label="Elevation"]').first();
    const bounds = await elevation.boundingBox();
    assert.ok(bounds, 'Elevation destination is visible');
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page
      .locator('[aria-label*="Surface Tint Color Only"]')
      .first()
      .waitFor({ state: 'attached' });
    await resizeScene('elevation-grid-3-to-6');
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
      const previous = await page.evaluate(() => window.readLayoutSamples?.().length ?? 0);
      await clickLabel(i % 2 ? '처음으로' : '끝으로');
      await page.waitForFunction(
        ({ previous, label }) => {
          const r = document.querySelector('[aria-label="' + label + '"]')?.getBoundingClientRect();
          return (
            (window.readLayoutSamples?.().length ?? 0) > previous &&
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
          (n) =>
            Math.max(
              ...window
                .readLayoutSamples()
                .slice(n)
                .map((s) => s.layout),
            ),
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
      count: window.readLayoutSamples?.().length ?? 0,
      time: performance.now(),
    }));
    await clickLabel('갤러리로 돌아가기');
    await mixed.waitFor({ state: 'attached' });
    await page.waitForFunction(
      (n) =>
        !document.querySelector('[aria-label="처음으로"]') &&
        (window.readLayoutSamples?.().length ?? 0) > n,
      beforeReturn.count,
      { timeout: 20000 },
    );
    const back = await page.evaluate(({ count, time }) => {
      const frames = window.readLayoutSamples().slice(count);
      return {
        frames: frames.length,
        layoutMs: Math.max(...frames.map((s) => s.layout)),
        toPublicationMs: frames.at(-1).time - time,
      };
    }, beforeReturn);
    console.log('gallery-return', JSON.stringify(back));
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
