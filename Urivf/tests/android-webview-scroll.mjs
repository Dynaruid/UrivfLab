// SPDX-License-Identifier: BSD-3-Clause
// Open the desired scrolling page in a WebView with debugging enabled, then run:
// node Urivf/tests/android-webview-scroll.mjs DEVICE PACKAGE X FROM_Y TO_Y fling|drag
// Coordinates are physical screen pixels. Five samples follow one warm-up.
// Fling samples cover 100–1100 ms after release. Drag samples cover 100–550 ms after contact.
// Use a scrollable area with enough content to stay in motion for the entire window.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const [device, pkg, x, from, to, motion] = process.argv.slice(2);
assert.ok(
  device && /^[\w.]+$/.test(pkg ?? '') && [x, from, to].every((v) => /^\d+$/.test(v ?? '')),
);
assert.ok(from !== to && ['fling', 'drag'].includes(motion));
const adb = (...args) =>
  execFileSync('adb', ['-s', device, ...args], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  }).trim();
const swipe = (start, end, ms) => adb('shell', 'input', 'swipe', x, start, x, end, String(ms));
const foreground = () =>
  assert.ok(
    adb('shell', 'dumpsys', 'window')
      .split('\n')
      .some((line) => line.includes('mCurrentFocus=') && line.includes(pkg + '/')),
    'Open the target app and scrolling page before measuring',
  );
const pid = adb('shell', 'pidof', '-s', pkg);
assert.match(pid, /^\d+$/);
foreground();
const socketName = 'webview_devtools_remote_' + pid;
assert.ok(
  adb('shell', 'cat', '/proc/net/unix').includes('@' + socketName),
  'The target WebView must expose its DevTools socket during the measurement',
);

// Runs inside the WebView. Urivf flushes its display WebGL2 context immediately
// after inserting one fence per submitted frame. Check that those fences retire.
function observeDisplay(marker, eventType) {
  const canvas = [...document.querySelectorAll('canvas')].sort(
    (a, b) => b.width * b.height - a.width * a.height,
  )[0];
  const gl = canvas?.getContext('webgl2');
  if (!gl) throw Error('Missing direct CanvasKit display context');
  const submitted = [],
    retired = new Set(),
    submittedFences = new WeakMap(),
    fetches = [];
  const resources = new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      if (decodeURIComponent(entry.name).endsWith('/plugin:__TAURI_CHANNEL__|fetch'))
        fetches.push(entry.startTime);
  });
  resources.observe({ type: 'resource' });
  const fence = gl.fenceSync,
    flush = gl.flush,
    wait = gl.clientWaitSync;
  const previous = ['fenceSync', 'flush', 'clientWaitSync'].map((key) => [
    key,
    Object.getOwnPropertyDescriptor(gl, key),
  ]);
  let latest, start;
  gl.fenceSync = function (...args) {
    latest = fence.apply(this, args);
    return latest;
  };
  gl.flush = function (...args) {
    const result = flush.apply(this, args);
    if (latest) {
      submittedFences.set(latest, submitted.length);
      submitted.push(performance.now());
      latest = undefined;
    }
    return result;
  };
  gl.clientWaitSync = function (sync, ...args) {
    const result = wait.call(this, sync, ...args);
    if (
      submittedFences.has(sync) &&
      (result === this.ALREADY_SIGNALED || result === this.CONDITION_SATISFIED)
    )
      retired.add(submittedFences.get(sync));
    return result;
  };
  const input = (e) => {
    if (e.isTrusted && start === undefined) start = performance.mark(marker).startTime;
  };
  window.addEventListener(eventType, input, true);
  window[marker] = () => {
    window.removeEventListener(eventType, input, true);
    performance.clearMarks(marker);
    resources.disconnect();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(gl, key, descriptor);
      else delete gl[key];
    }
    delete window[marker];
    return { start, submitted, retired: [...retired], fetches };
  };
}

async function withTimeout(promise, operation) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Timed out during ' + operation)), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const port = adb('forward', 'tcp:0', 'localabstract:' + socketName);
let socket;
try {
  const targets = await (
    await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(5000) })
  ).json();
  const page = targets.find((t) => t.type === 'page' && t.url === 'https://tauri.localhost/');
  assert.ok(page, 'Missing Urivf release page');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await withTimeout(
    new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    }),
    'WebView connection',
  );
  let next = 0,
    tracing,
    events = [];
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === 'Tracing.dataCollected') {
      for (const event of m.params.value)
        if (
          event.cat === 'blink.user_timing' ||
          event.args?.chrome_graphics_pipeline?.step === 'STEP_SUBMIT_COMPOSITOR_FRAME'
        )
          events.push(event);
    } else if (m.method === 'Tracing.tracingComplete') tracing?.resolve();
    else if (pending.has(m.id)) {
      const op = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) op.reject(Error(m.error.message));
      else op.resolve(m.result);
    }
  };
  const send = (method, params = {}) => {
    const reply = Promise.withResolvers();
    pending.set(++next, reply);
    socket.send(JSON.stringify({ id: next, method, params }));
    return withTimeout(reply.promise, method);
  };
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (r.exceptionDetails)
      throw Error(r.exceptionDetails.exception?.description ?? 'WebView evaluation failed');
    return r.result.value;
  };
  const drag = motion === 'drag',
    duration = drag ? 650 : 85,
    windowMs = drag ? 450 : 1000;
  const summarize = (times, start) => {
    const selected = times.filter((t) => t >= start && t < start + windowMs);
    const intervals = times
      .slice(1)
      .flatMap((t, i) => (t >= start && t < start + windowMs ? [t - times[i]] : []))
      .sort((a, b) => a - b);
    assert.ok(intervals.length >= 2, 'Insufficient rendering in scroll window');
    return {
      fps: (selected.length * 1000) / windowMs,
      p95Ms: intervals[Math.ceil(intervals.length * 0.95) - 1],
      maxMs: intervals.at(-1),
    };
  };
  const samples = [];
  for (let run = -1; run < 5; run++) {
    foreground();
    swipe(to, from, 85);
    await delay(900);
    swipe(to, from, 85);
    await delay(950);
    const marker = 'urivf-scroll-' + randomUUID();
    events = [];
    await evaluate(
      '(' +
        observeDisplay +
        ')(' +
        JSON.stringify(marker) +
        ',"' +
        (drag ? 'pointerdown' : 'pointerup') +
        '")',
    );
    let active = false;
    try {
      tracing = Promise.withResolvers();
      await send('Tracing.start', { categories: 'graphics.pipeline,blink.user_timing' });
      active = true;
      swipe(from, to, duration);
      await delay(drag ? 350 : 1450);
      await send('Tracing.end');
      active = false;
      await withTimeout(tracing.promise, 'trace collection');
      const display = await evaluate('window[' + JSON.stringify(marker) + ']()');
      const mark = events.find((e) => e.name === marker);
      assert.ok(mark && Number.isFinite(display.start), 'WebView did not receive the gesture');
      const start = display.start + 100;
      assert.ok(
        display.submitted.at(-1) >= start + windowMs,
        'Canvas rendering stopped before the end of the scroll window. Check the page and scroll range.',
      );
      const retired = new Set(display.retired);
      assert.ok(
        display.submitted.every((t, i) => t < start || t >= start + windowMs || retired.has(i)),
        'A submitted frame in the measurement window failed to retire',
      );
      const frames = events
        .filter(
          (e) =>
            e.pid === mark.pid &&
            e.ph === 'X' &&
            e.args?.chrome_graphics_pipeline?.step === 'STEP_SUBMIT_COMPOSITOR_FRAME',
        )
        .map((e) => (e.ts - mark.ts) / 1000)
        .sort((a, b) => a - b);
      const result = {
        canvas: summarize(display.submitted, start),
        compositor: summarize(frames, 100),
        responseFetches: display.fetches.filter((t) => t >= start && t < start + windowMs).length,
      };
      if (run >= 0) {
        samples.push(result);
        console.log(JSON.stringify(result));
      }
    } finally {
      if (active) await send('Tracing.end').catch(() => {});
      await evaluate('window[' + JSON.stringify(marker) + ']?.()').catch(() => {});
    }
  }
  const median = (values) =>
    Number(values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2));
  for (const source of ['canvas', 'compositor'])
    console.log(
      source,
      'median',
      Object.fromEntries(
        ['fps', 'p95Ms', 'maxMs'].map((key) => [key, median(samples.map((s) => s[source][key]))]),
      ),
    );
  console.log('median response fetches', median(samples.map((s) => s.responseFetches)));
} finally {
  socket?.close();
  adb('forward', '--remove', 'tcp:' + port);
}
