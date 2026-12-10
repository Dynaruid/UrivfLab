// SPDX-License-Identifier: BSD-3-Clause
// Drags the width of a Release Windows app window and reports every frame.
//   node Urivf/tests/taffy-windows-resize.mjs <app.exe> [--from 900] [--to 1400] [--step 8]
//     [--interval 16] [--label "<semantics label to open first>"] [--engine host|webview|ipc]
// --engine selects where the layout engine runs. A bundle without taffy.wasm has no webview engine.
// The app must be built with URIVF_WEBVIEW_DEVTOOLS=1.
import { spawn, execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { frameBreakdown, installFrameProbe } from './taffy-frame-intervals.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string', default: '900' },
    to: { type: 'string', default: '1400' },
    step: { type: 'string', default: '8' },
    interval: { type: 'string', default: '16' },
    height: { type: 'string', default: '800' },
    label: { type: 'string' },
    // Client coordinates to click first, as x,y. The semantics tree may be off on desktop.
    click: { type: 'string' },
    shot: { type: 'string' },
    engine: { type: 'string' },
    // URL patterns the WebView must fail to load, to measure a build without --engine.
    block: { type: 'string', multiple: true },
    rows: { type: 'boolean' },
  },
});
const exe = positionals[0];
if (!exe) throw Error('Pass the app executable');
const port = 9333 + Math.floor(Math.random() * 500);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const app = spawn(exe, [], {
  stdio: 'ignore',
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
  },
});
const powershell = (script) =>
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
  }).trim();
// One process moves the window for the whole sweep, so the steps keep their pace.
const sweep = (widths, height, interval) =>
  powershell(`
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class W { [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f); }
"@
$h = (Get-Process -Id ${app.pid}).MainWindowHandle
$clock = [Diagnostics.Stopwatch]::StartNew(); $n = 0
foreach ($w in ${widths.join(',')}) {
  [void][W]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, $w, ${height}, 0x0016)
  $n++; $wait = $n * ${interval} - $clock.ElapsedMilliseconds
  if ($wait -gt 0) { Start-Sleep -Milliseconds $wait }
}
$clock.ElapsedMilliseconds`);

let ws;
try {
  let tab;
  for (let i = 0; i < 120 && !tab; i++) {
    await pause(250);
    tab = await fetch('http://127.0.0.1:' + port + '/json/list')
      .then((r) => r.json())
      .then((tabs) => tabs.find((t) => t.type === 'page' && t.url !== 'about:blank'))
      .catch(() => undefined);
  }
  if (!tab)
    throw Error('The WebView offered no debugging page. Build with URIVF_WEBVIEW_DEVTOOLS=1');
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
  let next = 0;
  const pending = new Map();
  const problems = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === 'Runtime.exceptionThrown')
      problems.push(
        m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text,
      );
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error')
      problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    const p = m.id && pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(Error(m.error.message));
    else p.resolve(m.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (fn, ...args) => {
    const expression =
      typeof fn === 'string'
        ? fn
        : '(' + fn.toString() + ')(' + args.map((a) => JSON.stringify(a)).join(',') + ')';
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails)
      throw Error(result.exceptionDetails.exception?.description ?? 'WebView evaluation failed');
    return result.result.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  if (values.block) {
    await send('Network.enable');
    await send('Network.setBlockedURLs', { urls: values.block });
  }
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source:
      '(' +
      installFrameProbe.toString() +
      ')();' +
      (values.engine
        ? 'window.__URIVF_LAYOUT_ENGINE__=' + JSON.stringify(values.engine) + ';'
        : '') +
      // POC: stage 4 measures the items of one build one by one.
      (process.env.URIVF_POC_LOCAL ? 'window.__URIVF_LAYOUT_REMOTE__=false;' : '') +
      (process.env.URIVF_POC_RULES
        ? 'window.__URIVF_TAFFY_RULES__=' + JSON.stringify(process.env.URIVF_POC_RULES) + ';'
        : '') +
      // POC: command order of the host bridge calls, one '|' per animation frame.
      (process.env.URIVF_POC_SEQ
        ? 'window.seq=[];(function(){const set=XMLHttpRequest.prototype.setRequestHeader;XMLHttpRequest.prototype.setRequestHeader=function(k,v){if(k==="x-urivf-layout"){try{const b=atob(v);let i=17;const names=[];while(i<b.length){const n=b.charCodeAt(i);names.push(b.slice(i+1,i+1+n));i+=1+n;const l=b.charCodeAt(i)|b.charCodeAt(i+1)<<8|b.charCodeAt(i+2)<<16|b.charCodeAt(i+3)<<24;names.push(l);i+=4+l}window.seq.push(names.join(":"))}catch(e){window.seq.push("?")}}return set.call(this,k,v)}})();'
        : '') +
      'window.rafTimes=[];(function tick(t){window.rafTimes.push(t);if(window.seq)window.seq.push("|");requestAnimationFrame(tick)})(performance.now());',
  });
  // Reload only a started app: an early reload can leave an empty document.
  const started = () =>
    evaluate(() => document.querySelectorAll('canvas').length > 0).catch(() => false);
  for (let i = 0; i < 120 && !(await started()); i++) await pause(250);
  const probed = () =>
    evaluate(() => typeof window.readLayoutSamples === 'function').catch(() => false);
  for (let attempt = 0; attempt < 4 && !(await probed()); attempt++) {
    await send('Page.navigate', { url: tab.url });
    for (let i = 0; i < 60 && !(await probed()); i++) await pause(250);
  }
  if (!(await probed()))
    throw Error(
      'The app did not start with the frame probe: ' +
        JSON.stringify({
          url: tab.url,
          page: await evaluate(() => ({
            href: location.href,
            state: document.readyState,
            canvases: document.querySelectorAll('canvas').length,
            hook: typeof window.urivfTestbedFrameProbe,
          })).catch((e) => String(e)),
          problems,
        }),
    );
  await pause(1500);
  const engine = await evaluate(() => document.documentElement.dataset.urivfLayoutEngine ?? null);
  if (values.engine && engine !== values.engine)
    throw Error('The app runs the ' + engine + ' layout engine, not ' + values.engine);
  console.log('engine', engine);
  if (values.label) {
    const point = await evaluate((label) => {
      const node = [...document.querySelectorAll('[aria-label]')].find((n) => {
        const text = n.getAttribute('aria-label');
        return text === label || text.startsWith(label + '\n');
      });
      if (!node)
        return [...document.querySelectorAll('[aria-label]')].map((n) =>
          n.getAttribute('aria-label'),
        );
      const r = node.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, values.label);
    if (Array.isArray(point))
      throw Error(
        'No semantics node labelled ' +
          values.label +
          ' among ' +
          JSON.stringify(point).slice(0, 600),
      );
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    await pause(1500);
  }
  if (values.click) {
    const [x, y] = values.click.split(',').map(Number);
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await pause(1500);
  }
  if (values.shot) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    (await import('node:fs')).writeFileSync(values.shot, Buffer.from(data, 'base64'));
  }
  const from = +values.from,
    to = +values.to,
    step = +values.step,
    height = +values.height,
    interval = +values.interval;
  sweep([from], height, 0);
  await pause(1000);
  const widths = [];
  for (let w = from; w <= to; w += step) widths.push(w);
  for (let w = to; w >= from; w -= step) widths.push(w);
  const build = await evaluate(() =>
    fetch('build.json')
      .then((r) => r.json())
      .catch(() => null),
  );
  console.log('build', JSON.stringify(build));
  for (const pass of ['first', 'second']) {
    const before = await evaluate(() => ({
      samples: window.readLayoutSamples().length,
      raf: window.rafTimes.length,
      now: performance.now(),
    }));
    const elapsed = +sweep(widths, height, interval);
    await pause(600);
    const after = await evaluate(
      (samples, raf, start) => ({
        frames: window.readLayoutSamples().slice(samples),
        raf: window.rafTimes.slice(raf),
        start,
        end: performance.now(),
      }),
      before.samples,
      before.raf,
      before.now,
    );
    const sorted = (list) => [...list].sort((a, b) => a - b);
    const quantile = (list, q) => {
      const s = sorted(list);
      return s.length
        ? Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 100) / 100
        : null;
    };
    // Frame pacing while the window was moving.
    const during = after.raf.filter((t) => t >= after.start && t <= after.start + elapsed + 100);
    const gaps = during.slice(1).map((t, i) => t - during[i]);
    const frames = after.frames;
    const field = (name) => frames.map((f) => f[name] ?? 0);
    const work = frames.map((f) => f.build + f.layout + f.paint);
    console.log(
      pass + ' sweep',
      JSON.stringify({
        steps: widths.length,
        sweepMs: elapsed,
        laidOutFrames: frames.length,
        framesPerSecond: Math.round((frames.length / elapsed) * 1000 * 10) / 10,
        rafGapMs: { p50: quantile(gaps, 0.5), p95: quantile(gaps, 0.95), max: quantile(gaps, 1) },
        rafOver20ms: gaps.filter((g) => g > 20).length + '/' + gaps.length,
        workMs: { p50: quantile(work, 0.5), p95: quantile(work, 0.95), max: quantile(work, 1) },
        buildMs: { p50: quantile(field('build'), 0.5), p95: quantile(field('build'), 0.95) },
        layoutMs: { p50: quantile(field('layout'), 0.5), p95: quantile(field('layout'), 0.95) },
        paintMs: { p50: quantile(field('paint'), 0.5), p95: quantile(field('paint'), 0.95) },
        roundTripMs: {
          p50: quantile(field('roundTrip'), 0.5),
          p95: quantile(field('roundTrip'), 0.95),
        },
        hostCalls: {
          p50: quantile(field('ipc'), 0.5),
          p95: quantile(field('ipc'), 0.95),
          total: field('ipc').reduce((a, b) => a + b, 0),
        },
      }),
    );
    const breakdown = frameBreakdown(frames);
    console.log(pass + ' classes', JSON.stringify(breakdown.classes));
    console.log(pass + ' commands', JSON.stringify(breakdown.commands));
    if (values.rows) console.log(pass + ' rows', JSON.stringify(breakdown.rows));
    // POC: see URIVF_POC_SEQ above.
    if (process.env.URIVF_POC_SEQ)
      console.log(pass + ' seq', await evaluate(() => window.seq.splice(0).join(' ')));
  }
} finally {
  ws?.close();
  app.kill();
}
