// SPDX-License-Identifier: BSD-3-Clause
// Open the desired scrolling page in a WebView with debugging enabled, then run:
// node Urivf/tests/android-webview-scroll.mjs DEVICE PACKAGE X FROM_Y TO_Y fling|drag
// Append legacy or reserved to compare both paths in the same installed Elevation screen.
// Coordinates are physical screen pixels. Five samples follow one warm-up.
// Fling samples cover 100–1100 ms after release. Drag samples cover 100–550 ms after contact.
// Use a scrollable area with enough content to stay in motion for the entire window.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const [device, pkg, x, from, to, motion, pathMode = 'auto'] = process.argv.slice(2);
assert.ok(
  device && /^[\w.]+$/.test(pkg ?? '') && [x, from, to].every((v) => /^\d+$/.test(v ?? '')),
);
assert.ok(['auto', 'reserved', 'legacy'].includes(pathMode));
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

// Installed only by the measuring client. All overrides are restored even when a swipe fails.
function instrumentLayout(key, pathMode, profile) {
  const root = window[key].root,
    pipeline = root.pipeline,
    session = pipeline.taffy;
  const restores = [],
    layouts = [];
  const wrap = (obj, name, make) => {
    const property = Object.getOwnPropertyDescriptor(obj, name);
    const original = obj[name];
    obj[name] = make(original);
    restores.push(() => {
      if (property) Object.defineProperty(obj, name, property);
      else delete obj[name];
    });
  };
  const phases = [];
  window[key] = {
    layouts,
    phases,
    close() {
      try {
        for (const restore of restores.reverse()) restore();
      } finally {
        delete window[key];
      }
    },
  };
  if (profile) {
    const observers = (root.buildOwner.appDiagnostics ??= new Set());
    const observer = {
      measureFrames: () => true,
      beginFrame() {},
      endFrame(_, sample) {
        if (sample) phases.push({ ...sample, time: performance.now() });
      },
    };
    observers.add(observer);
    restores.push(() => observers.delete(observer));
  }
  let active;
  const nodes = [pipeline.rootNode],
    viewports = [];
  while (nodes.length) {
    const node = nodes.pop();
    if (node.frames && node.children.some((n) => typeof n.child?._frameGrid === 'function'))
      viewports.push(node);
    nodes.push(...node.children);
  }
  if (pathMode !== 'auto' && viewports.length !== 1)
    throw Error('Open the Elevation viewport before measuring');
  if (!session.measureHost) throw Error('Missing layout transport counters');
  for (const viewport of viewports) {
    if (pathMode === 'legacy') {
      wrap(viewport.frames, 'start', () => () => undefined);
    }
    for (const sliver of viewport.children) {
      const grid = sliver.child;
      const owner = grid?._frameGrid ? grid.childManager : sliver.child;
      if (owner)
        wrap(
          owner,
          grid?._frameGrid ? 'createChild' : 'performLayout',
          (original) =>
            function (...args) {
              const prior = grid?._frameGrid ? grid._activeChildRevision : undefined;
              const result = original.apply(this, args);
              if (active && (prior === undefined || prior !== grid._activeChildRevision))
                active.measured = true;
              return result;
            },
        );
    }
  }
  // Motion can issue the next frame's lookahead before flushLayout starts.
  let since = performance.now(),
    host = session.measureHost();
  restores.push(() => host.finish());
  wrap(
    pipeline,
    'flushLayout',
    (original) =>
      function (...args) {
        const row = { start: performance.now(), since, measured: false };
        active = row;
        const finish = () => {
          active = undefined;
          const stats = host.finish();
          since = performance.now();
          host = session.measureHost();
          layouts.push({
            ...row,
            end: performance.now(),
            calls: stats.calls,
            bytes: stats.responseBytes,
            hostMs: stats.roundTripMs,
            commands: Object.fromEntries(
              Object.entries(stats.commands).map(([name, value]) => [name, value.calls]),
            ),
          });
        };
        try {
          const value = original.apply(this, args);
          if (value instanceof Promise) return value.finally(finish);
          finish();
          return value;
        } catch (error) {
          finish();
          throw error;
        }
      },
  );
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
let socket, cleanup;
const layoutKey = 'urivf-layout-' + randomUUID();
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
    const r = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails)
      throw Error(r.exceptionDetails.exception?.description ?? 'WebView evaluation failed');
    return r.result.value;
  };
  // Capture the running framework root at its frame entry, then disable the debugger
  // before warm-up so the measured build uses the normal JIT and scheduling path.
  const location = await evaluate(
    '(' +
      (async () => {
        for (const url of performance
          .getEntriesByType('resource')
          .map((e) => e.name)
          .filter((u) => u.includes('/chunks/') && u.endsWith('.js'))) {
          const source = await (await fetch(url)).text(),
            index = source.indexOf('this.buildOwner.appDiagnostics');
          if (index < 0) continue;
          const prefix = source.slice(0, index);
          return {
            url,
            lineNumber: prefix.split('\n').length - 1,
            columnNumber: index - prefix.lastIndexOf('\n') - 1,
          };
        }
      }) +
      ')()',
  );
  assert.ok(location, 'Missing framework frame entry in the installed app');
  await send('Debugger.enable');
  try {
    const { breakpointId } = await send('Debugger.setBreakpointByUrl', {
      ...location,
      condition: '(window[' + JSON.stringify(layoutKey) + ']={root:this},false)',
    });
    try {
      swipe(to, from, 160);
      swipe(from, to, 260);
      for (
        let i = 0;
        i < 20 && !(await evaluate('!!window[' + JSON.stringify(layoutKey) + ']'));
        i++
      )
        await delay(100);
      assert.ok(
        await evaluate('!!window[' + JSON.stringify(layoutKey) + ']'),
        'No layout owner at the gesture target',
      );
    } finally {
      await send('Debugger.removeBreakpoint', { breakpointId });
    }
  } finally {
    await send('Debugger.disable');
  }
  cleanup = () => evaluate('window[' + JSON.stringify(layoutKey) + ']?.close?.()');
  await evaluate(
    '(' +
      instrumentLayout +
      ')(' +
      JSON.stringify(layoutKey) +
      ',' +
      JSON.stringify(pathMode) +
      ',' +
      process.argv.includes('--profile') +
      ')',
  );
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
  const profile = process.argv.includes('--profile');
  for (let run = -1; run < (profile ? 1 : 5); run++) {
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
      const allLayouts = await evaluate(
        'window[' + JSON.stringify(layoutKey) + '].layouts.splice(0)',
      );
      const layouts = allLayouts.filter((r) => r.start >= start && r.start < start + windowMs);
      const reusable = layouts.filter((r) => !r.measured);
      const trips = reusable
        .map(
          (row) => row.calls + display.fetches.filter((t) => t >= row.since && t < row.end).length,
        )
        .sort((a, b) => a - b);
      if (pathMode !== 'auto')
        assert.ok(trips.length, 'No reusable layout frames in measurement window');
      const commands = {};
      for (const row of layouts)
        for (const [name, n] of Object.entries(row.commands))
          commands[name] = (commands[name] ?? 0) + n;
      if (pathMode === 'reserved')
        assert.ok(commands.taffy_scroll_frame > 0, 'The reserved path did not run');
      if (pathMode === 'legacy')
        assert.equal(
          commands.taffy_scroll_frame,
          undefined,
          'Reservation was active during the legacy comparison',
        );
      const result = {
        layouts: layouts.length,
        reusable: reusable.length,
        maxResponseBytes: Math.max(0, ...reusable.map((row) => row.bytes)),
        roundTripsP95: trips[Math.ceil(trips.length * 0.95) - 1] ?? null,
        commands,
        canvas: summarize(display.submitted, start),
        compositor: summarize(frames, 100),
        responseFetches: display.fetches.filter((t) => t >= start && t < start + windowMs).length,
      };
      if (profile) {
        const phases = (
          await evaluate('window[' + JSON.stringify(layoutKey) + '].phases.splice(0)')
        ).filter((r) => r.time >= start && r.time < start + windowMs);
        const p95 = (values) => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
        result.phaseP95 = {
          host: p95(layouts.map((r) => r.hostMs)),
          layout: p95(phases.map((r) => r.layout)),
          paint: p95(phases.map((r) => r.paint)),
          build: p95(phases.map((r) => r.build)),
        };
      }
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
  if (samples.every((s) => s.roundTripsP95 !== null))
    console.log(
      'median reusable layout round trips p95',
      median(samples.map((s) => s.roundTripsP95)),
    );
  console.log('median response fetches', median(samples.map((s) => s.responseFetches)));
} finally {
  await cleanup?.().catch(() => {});
  socket?.close();
  adb('forward', '--remove', 'tcp:' + port);
}
