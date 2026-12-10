// SPDX-License-Identifier: BSD-3-Clause
// Measure an installed Testbed Release through the emulator's WebView DevTools socket.
//   node Urivf/tests/taffy-android-scene.mjs <emulator-serial> [scene] [--engine=host|webview|ipc]
// --engine selects where the layout engine runs. A bundle without taffy.wasm has no webview engine.
import { execFileSync } from 'node:child_process';
import {
  beginFrameIntervals,
  floatingButtonCenters,
  expectedButtonRuns,
  elevationLabels,
  endFrameIntervals,
  summarizeFrameIntervals,
  frameBreakdown,
  installFrameProbe,
} from './taffy-frame-intervals.mjs';
import assert from 'node:assert/strict';
const serial = process.argv[2] ?? 'emulator-5554';
if (!/^emulator-\d+$/.test(serial)) throw Error('Expected an Android emulator serial');
const sceneName = process.argv.slice(3).find((arg) => !arg.startsWith('--')) ?? 'grid';
if (
  !['elevation', 'grid', 'wrap', 'gallery', 'ime', 'drag-gallery', 'drag', 'burst'].includes(
    sceneName,
  )
)
  throw Error('Unknown scene: ' + sceneName);
const editing = sceneName === 'ime';
const galleryDrag = sceneName === 'drag-gallery';
const drag = galleryDrag || sceneName === 'drag';
const wrap = sceneName === 'wrap';
const elevation = sceneName === 'elevation';
const wideGrid = sceneName === 'grid';
const grid = wideGrid || elevation,
  pkg = 'dev.urivf.urivftestbed' + (grid || wrap ? '3' : '2') + '.tauri';
const adb = (...args) =>
  execFileSync('adb', ['-s', serial, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check, timeout = 60000) {
  const until = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await pause(100);
  } while (Date.now() < until);
  throw Error('Timed out waiting for ' + check.toString().slice(0, 130));
}

function elevationGrids(columns) {
  const grids = [];
  function visit(node) {
    if (node.gridDelegate) {
      grids.push(
        node.activeChildren.map((tile) => ({
          index: tile.parentData.index,
          main: tile.parentData.layoutOffset,
          cross: tile.parentData.crossAxisOffset,
          width: tile.size.width,
          height: tile.size.height,
        })),
      );
    } else for (const child of node.children) visit(child);
  }
  visit(window.urivfSceneRoot.pipeline.rootNode);
  const first = grids[0]?.slice(0, 6);
  if (first?.length !== 6 || first.filter((tile) => tile.main === first[0].main).length !== columns)
    return null;
  return grids;
}

const option = (name) =>
  process.argv.find((arg) => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
const engine = option('engine');
// A URL pattern the WebView must fail to load, to measure a build without --engine.
const blocked = option('block');
const hostTrace = process.argv.includes('--host-trace');
const startupTransport = process.argv.includes('--startup-transport');
let tracing = false;
function startTrace() {
  if (adb('shell', 'cat', '/sys/kernel/tracing/tracing_on') !== '0')
    throw Error('The emulator is already tracing');
  adb('shell', 'atrace', '--async_start', '-b', '4096', '-a', pkg);
  tracing = true;
}
function stopTrace() {
  const lines = adb('shell', 'atrace', '--async_stop').split('\n');
  tracing = false;
  const stacks = new Map(),
    operations = {};
  for (const line of lines) {
    const row =
      /-(\d+)\s+(?:\([^)]*\)\s+)?\[\d+\].*?\s(\d+\.\d+):\s+tracing_mark_write:\s*([BE])(?:\|(\d+)(?:\|(.*))?)?/.exec(
        line,
      );
    if (!row) continue;
    const [, tid, when, kind, , name] = row;
    let stack = stacks.get(tid);
    if (!stack) stacks.set(tid, (stack = []));
    if (kind === 'B') stack.push({ name, when: Number(when) });
    else {
      const begin = stack.pop();
      if (!begin?.name?.startsWith('urivf.taffy.')) continue;
      const sample = (operations[begin.name] ??= { calls: 0, ms: 0 });
      sample.calls++;
      sample.ms += (Number(when) - begin.when) * 1000;
    }
  }
  return operations;
}
let port;
let ws,
  send,
  debug = false,
  override = false;
try {
  adb('shell', 'am', 'start', '-S', '-n', pkg + '/.MainActivity');
  const pid = await waitFor(() => {
    const value = adb('shell', 'pidof -s ' + pkg + ' || true');
    return /^\d+$/.test(value) && value;
  });
  port = adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + pid);

  // Orientation and density changes may replace the Activity and its WebView.
  // Select the document that has actually published the requested scene.
  const target = await waitFor(async () => {
    const tabs = await fetch('http://127.0.0.1:' + port + '/json/list')
      .then((reply) => reply.json())
      .catch(() => []);
    for (const tab of tabs.filter((t) => t.url === 'https://tauri.localhost/')) {
      const probe = new WebSocket(tab.webSocketDebuggerUrl);
      try {
        const ready = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), 1500);
          probe.onerror = () => {
            clearTimeout(timer);
            resolve(false);
          };
          probe.onopen = () =>
            probe.send(
              JSON.stringify({
                id: 1,
                method: 'Runtime.evaluate',
                params: {
                  expression: 'document.querySelectorAll("[aria-label]").length>0',
                  returnByValue: true,
                },
              }),
            );
          probe.onmessage = (event) => {
            clearTimeout(timer);
            resolve(JSON.parse(event.data).result?.result?.value);
          };
        });
        if (ready) return tab;
      } finally {
        probe.close();
      }
    }
    await pause(350);
  }, 120000);
  ws = new WebSocket(
    target.webSocketDebuggerUrl.replace(/localhost:\d+|127\.0\.0\.1:\d+/, '127.0.0.1:' + port),
  );
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let next = 0;
  const pending = new Map(),
    events = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (!m.id) {
      events.get(m.method)?.(m.params);
      return;
    }
    const p = pending.get(m.id);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(m.id);
    if (m.error) p.reject(Error(m.error.message));
    else p.resolve(m.result);
  };
  send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error('Timed out in ' + method));
      }, 30000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (fn) => {
    const expression = typeof fn === 'string' ? fn : '(' + fn.toString() + ')()';
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails)
      throw Error(result.exceptionDetails.exception?.description ?? 'WebView evaluation failed');
    return result.result.value;
  };
  const location = await waitFor(() =>
    evaluate(async () => {
      const urls = performance
        .getEntriesByType('resource')
        .map((r) => r.name)
        .filter((u) => u.includes('/chunks/') && u.endsWith('.js'));
      for (const url of urls) {
        const js = await (await fetch(url)).text(),
          i = js.indexOf('this.buildOwner.appDiagnostics');
        if (i < 0) continue;
        const prefix = js.slice(0, i);
        return {
          url,
          lineNumber: prefix.split('\n').length - 1,
          columnNumber: i - prefix.lastIndexOf('\n') - 1,
        };
      }
    }),
  );
  const height = elevation ? 1000 : grid ? 1200 : 851;
  const metrics = async (w) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height,
      deviceScaleFactor: grid ? 1 : 2.75,
      mobile: true,
      screenWidth: w,
      screenHeight: height,
    });
    override = true;
  };
  const width = elevation ? 508 : grid ? 1680 : wrap ? 420 : 393;
  if (!wideGrid) await metrics(width);
  await send('Debugger.enable');
  debug = true;
  const origin = await evaluate(() => performance.timeOrigin);
  // Attach once in the new document. A non-pausing conditional breakpoint also
  // works if the previous page happens to render while reload is in progress.
  const condition = `(() => {
    if (!window.urivfLayoutSamples) {
      const owner = this.buildOwner;
      if (!owner) throw Error('Frame observer requires a build owner');
      const root = this;
      const samples = window.urivfLayoutSamples = [];
      const stats = window.urivfHostDurations = {};
      window.urivfSceneRoot = root;
      const session = root.pipeline?.taffy;
      let startupHost = ${startupTransport} && session?.measureHost?.();
      if (session && ${process.argv.includes('--profile-session')}) {
        for (const method of Object.keys(session)) {
          if (method === 'close' || method === 'measureHost' || typeof session[method] !== 'function') continue;
          const operation = session[method];
          session[method] = function (...args) {
            const start = performance.now();
            const result = operation.apply(this, args);
            const record = (value) => {
              const data = stats[method] ??= { calls: 0, ms: 0 };
              data.calls++;
              data.ms += performance.now() - start;
              return value;
            };
            return result instanceof Promise ? result.then(record) : record(result);
          };
        }
      }
      (owner.appDiagnostics ??= new Set()).add({
        measureFrames: () => true,
        beginFrame() {},
        endFrame(_nodes, sample) {
          if (sample) samples.push({ ...sample, width: root.metrics?.logicalWidth, time: performance.now() });
          if (startupHost && sample?.layout > 0 && sample.paint > 0) {
            window.urivfStartupHost = startupHost.finish();
            startupHost = undefined;
          }
        }
      });
    }
    return false;
  })()`;
  const { breakpointId } = await send('Debugger.setBreakpointByUrl', { ...location, condition });
  // The Testbed enables its public frame buffer when this probe exists at startup.
  await send('Page.enable');
  if (!wideGrid)
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: '(' + installFrameProbe.toString() + ')()',
    });
  if (engine) {
    if (wideGrid) throw Error('--engine needs a scene that reloads the app');
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'window.__URIVF_LAYOUT_ENGINE__=' + JSON.stringify(engine),
    });
  }
  if (blocked) {
    await send('Network.enable');
    await send('Network.setBlockedURLs', { urls: [blocked] });
  }
  if (elevation)
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source:
        'window.urivfTestbedCheckpointProbe = () => ' +
        JSON.stringify('taffy-elevation-' + process.pid + '-' + Date.now()),
    });
  if (wideGrid) await metrics(width - 20);
  else await send('Page.reload', { ignoreCache: false });
  await waitFor(() =>
    evaluate(
      (wideGrid ? '' : 'performance.timeOrigin !== ' + origin + ' && ') +
        'Array.isArray(window.urivfLayoutSamples)',
    ),
  );
  await send('Debugger.removeBreakpoint', { breakpointId });
  await send('Debugger.disable');
  debug = false;
  const count = () => evaluate(() => window.urivfLayoutSamples.length);
  const first = await waitFor(() =>
    evaluate(() =>
      window.urivfLayoutSamples.find((sample) => sample.layout > 0 && sample.paint > 0),
    ),
  );
  console.log(
    'installed view',
    JSON.stringify(
      await evaluate(() => ({
        renderer: document.querySelector('canvas[data-urivf-render-path]')?.dataset.urivfRenderPath,
        host: document.documentElement.dataset.urivfHost,
        layoutEngine: document.documentElement.dataset.urivfLayoutEngine,
        build: document.documentElement.dataset.urivfFrontendBuildId,
      })),
    ),
  );
  const running = await evaluate(() => document.documentElement.dataset.urivfLayoutEngine);
  if (engine && running !== engine)
    throw Error('The app runs the ' + running + ' layout engine, not ' + engine);
  console.log('first observed layout and paint', JSON.stringify(first));
  if (startupTransport)
    console.log(
      'first layout IPC',
      JSON.stringify(await evaluate(() => window.urivfStartupHost ?? null)),
    );
  const label = async (value) =>
    evaluate(
      '(' +
        ((label) => {
          const el = [...document.querySelectorAll('[aria-label]')].find(
            (e) =>
              e.getAttribute('aria-label') === label ||
              e.getAttribute('aria-description') === label,
          );
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }).toString() +
        ')(' +
        JSON.stringify(value) +
        ')',
    );

  async function verifyImeResize() {
    const field = '메시지 01';
    const initial = await waitFor(() => label(field));
    const tap = async (point) => {
      await send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: point.x, y: point.y }],
      });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const state = () =>
      evaluate(() => {
        const input = document.querySelector('input[aria-label="메시지 01"]');
        return (
          input && {
            focused: document.activeElement === input,
            text: input.value,
            selection: input.selectionStart,
            width: input.getBoundingClientRect().width,
          }
        );
      });
    await tap(initial);
    const start = await waitFor(async () => {
      const v = await state();
      return v?.focused && v.width > 0 && v;
    });
    assert.equal(start.text, '');
    await send('Input.imeSetComposition', { text: '한글', selectionStart: 2, selectionEnd: 2 });
    await waitFor(async () => (await state())?.text === '한글');
    const before = await count();
    await send('Input.insertText', { text: '한글 확인' });
    await waitFor(() =>
      evaluate('window.urivfLayoutSamples.slice(' + before + ').some(s=>s.layout>0)'),
    );
    const composed = await state();
    assert.equal(composed.text, '한글 확인');
    assert.equal(composed.focused, true, 'Composition commit lost the native editor');
    const frame = await count();
    await metrics(width - 32);
    await waitFor(() =>
      evaluate(
        'window.urivfLayoutSamples.slice(' +
          frame +
          ').some(s=>s.layout>0 && Math.abs(s.width-' +
          (width - 32) +
          ')<1)',
      ),
    );
    // The frame observer runs before the host applies the published DOM editor rectangle.
    const resized = await waitFor(async () => {
      const editor = await state();
      return editor && editor.width > 0 && editor.width < start.width && editor;
    });
    assert.equal(resized.focused, true, 'Resize lost the native editor');
    assert.equal(resized.text, composed.text);
    assert.equal(resized.selection, composed.selection);
    await tap(await waitFor(() => label('전송')));
    await waitFor(() => label('전송: ' + resized.text));
    return {
      scene: 'ime',
      text: resized.text,
      selection: resized.selection,
      initialWidth: start.width,
      resizedWidth: resized.width,
      submitted: true,
    };
  }

  const results = [];
  async function scene(name) {
    const initial = await evaluate(() => window.urivfHostDurations);
    const tiles = {};
    const semantics = {};
    if (hostTrace) {
      await evaluate(() => {
        const pipeline = window.urivfSceneRoot.pipeline;
        let box = pipeline.rootNode;
        while (box && !Object.hasOwn(box, '_acceptTaffyGeometry')) box = Object.getPrototypeOf(box);
        if (!box) throw Error('Installed renderer is missing its box publication hook');
        const original = box._acceptTaffyGeometry;
        const metrics = { installCalls: 0, installMs: 0, finishCalls: 0, finishMs: 0 };
        let draft, finish;
        box._acceptTaffyGeometry = function (...args) {
          if (!draft && pipeline.pendingDraft) {
            draft = Object.getPrototypeOf(pipeline.pendingDraft);
            finish = draft.finish;
            draft.finish = function (...args) {
              const t = performance.now();
              try {
                return finish.apply(this, args);
              } finally {
                metrics.finishMs += performance.now() - t;
                metrics.finishCalls++;
              }
            };
          }
          const time = performance.now();
          try {
            return original.apply(this, args);
          } finally {
            metrics.installMs += performance.now() - time;
            metrics.installCalls++;
          }
        };
        window.urivfEndApply = () => {
          box._acceptTaffyGeometry = original;
          if (draft) draft.finish = finish;
          delete window.urivfEndApply;
          return metrics;
        };
      });
      startTrace();
    }
    await evaluate(() => {
      window.urivfIpcMeasurement = window.urivfSceneRoot?.pipeline?.taffy?.measureHost?.();
    });
    const samples = [],
      diagnosed = [],
      intervals = [];
    const probed = await evaluate(() => typeof window.readLayoutSamples === 'function');
    for (let i = 0; i < 8; i++) {
      const n = await count();
      const listed = probed ? await evaluate(() => window.readLayoutSamples().length) : 0;
      const targetWidth = i % 2 ? width : width - (grid ? 80 : wrap ? 120 : 32);
      await evaluate(beginFrameIntervals);
      await metrics(targetWidth);
      const sample = await waitFor(() =>
        evaluate(
          'window.urivfLayoutSamples.slice(' +
            n +
            ').filter(s=>s.layout>0 && Math.abs(s.width-' +
            targetWidth +
            ')<1).sort((a,b)=>b.layout-a.layout)[0]',
        ),
      );
      samples.push(sample);
      if (probed)
        diagnosed.push(
          await waitFor(() =>
            evaluate(
              '(() => { const s = window.readLayoutSamples().slice(' +
                listed +
                ').filter(s=>s.layout>0 && Math.abs(s.width-' +
                targetWidth +
                ')<1).sort((a,b)=>b.layout-a.layout)[0]; return s && s.id; })()',
            ),
          ),
        );
      if (elevation && i < 2) {
        tiles[targetWidth] = await waitFor(
          () => evaluate('(' + elevationGrids + ')(' + (i ? 6 : 3) + ')'),
          20000,
        );
        semantics[targetWidth] = await evaluate(elevationLabels);
      }
      if (wrap) {
        const centers = await waitFor(async () => {
          const points = await evaluate(floatingButtonCenters);
          return expectedButtonRuns(points, i % 2 === 0) && points;
        });
        if (i < 2) console.log('button centers', JSON.stringify(centers));
      }
      const gaps = await evaluate(endFrameIntervals);
      intervals.push(
        ...gaps
          .filter((gap) => gap.start < sample.time)
          .map((gap) => ({ ms: gap.ms, budget: sample.refreshInterval ?? 1000 / 60 })),
      );
    }
    const sorted = samples.map((s) => s.layout).sort((a, b) => a - b);
    if (probed) {
      // Native compute totals arrive in a host reply after the frame was published.
      await pause(500);
      const frames = await evaluate(
        '(() => { const ids = ' +
          JSON.stringify(diagnosed) +
          '; const all = window.readLayoutSamples(); return ids.map(id => all.find(s => s.id === id)); })()',
      );
      console.log(name + ' frames', JSON.stringify(frameBreakdown(frames)));
    }
    results.push({
      scene: name,
      ...(hostTrace
        ? {
            hostCompute: stopTrace(),
            resultApplication: await evaluate(() => window.urivfEndApply()),
          }
        : {}),
      resizes: 8,
      ...(elevation
        ? { tiles, semantics, layoutTrialsMs: samples.map((sample) => sample.layout) }
        : {}),
      ...summarizeFrameIntervals(intervals),
      transport: await evaluate(() => window.urivfIpcMeasurement?.finish() ?? null),
      javascriptHeapBytes: (await send('Runtime.getHeapUsage')).usedSize,
      hostProcessPssKiB:
        Number(adb('shell', 'dumpsys', 'meminfo', pkg).match(/TOTAL PSS:\s*(\d+)/)?.[1]) || null,
      session: Object.fromEntries(
        Object.entries(await evaluate(() => window.urivfHostDurations))
          .map(([k, v]) => [
            k,
            {
              calls: v.calls - (initial[k]?.calls ?? 0),
              ms: Math.round(v.ms - (initial[k]?.ms ?? 0)),
            },
          ])
          .filter(([, v]) => v.calls),
      ),
      layoutP50: sorted[3],
      layoutP95: sorted[7],
      layoutOverBudget: samples.filter((s) => s.layout > (s.refreshInterval ?? 1000 / 60)).length,
    });
  }
  if (sceneName === 'burst') {
    await waitFor(() => label('입력·버튼 스크롤'));
    await evaluate(() => {
      const root = window.urivfSceneRoot;
      const submitted = root.frameSubmitted;
      const frames = (window.urivfSubmittedWidths = []);
      const host = root.pipeline.taffy.measureHost();
      root.frameSubmitted = function (token) {
        frames.push({ width: token.metrics.logicalWidth, time: performance.now() });
        return submitted.call(this, token);
      };
      window.urivfEndBurst = () => {
        root.frameSubmitted = submitted;
        return host.finish();
      };
    });
    const widths = [365, 378, 348, 382, 352, 375];
    const start = await evaluate(() => performance.now());
    let last = start;
    for (const targetWidth of widths) {
      last = await evaluate(() => performance.now());
      await metrics(targetWidth);
      if (targetWidth !== widths.at(-1)) await pause(30);
    }
    const frame = await waitFor(() =>
      evaluate('window.urivfSubmittedWidths.find(f=>f.width===375)'),
    );
    results.push({
      scene: 'gallery-resize-burst',
      widths,
      toFinalMs: frame.time - start,
      afterLastMs: frame.time - last,
      publishedWidths: await evaluate(() => window.urivfSubmittedWidths.map((f) => f.width)),
      transport: await evaluate(() => window.urivfEndBurst()),
    });
  } else if (elevation) {
    const point = await waitFor(() => label('Elevation'));
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitFor(() => evaluate(elevationLabels), 20000);
    await waitFor(() => evaluate('(' + elevationGrids + ')(6)'), 20000);
    await scene('elevation-grid-3-to-6');
  } else if (wideGrid) {
    await metrics(width);
    const component = await waitFor(() =>
      evaluate(() => {
        const e = [...document.querySelectorAll('[aria-label]')].find((e) =>
          /^Components(?:$|\n)/.test(e.getAttribute('aria-label')),
        );
        if (!e) return null;
        const r = e.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }),
    );
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [component] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitFor(() => label('Brightness')).catch(async (error) => {
      console.error(
        await evaluate(() => ({
          width: innerWidth,
          height: innerHeight,
          frames: window.urivfLayoutSamples?.slice(-4),
          root: (() => {
            const r = window.urivfSceneRoot,
              p = r?.pipeline;
            return {
              phase: r?.scheduler.phase,
              metrics: r?.metrics?.logicalWidth,
              dirty: p?.debugPendingLayoutCount,
              stale: p?.pendingDraft?.stale,
              published: p?.didPublishLayout,
              visited: p?.pendingDraft?.visited.size,
              working: [...(p?.pendingDraft?.visited ?? [])]
                .filter((n) => n.debugDoingThisLayout)
                .slice(-8)
                .map((n) => [n.constructor.name, Object.keys(n).slice(-3)]),
            };
          })(),
          dpr: devicePixelRatio,
          labels: [...document.querySelectorAll('[aria-label]')]
            .map((e) => e.getAttribute('aria-label'))
            .filter(Boolean)
            .slice(0, 35),
          text: document.body.innerText.slice(0, 250),
        })),
      );
      throw error;
    });
    await scene('grid');
  } else if (wrap) {
    await waitFor(() => label('Large'));
    await scene('button-wrap');
  } else {
    await waitFor(() => label('입력·버튼 스크롤'));
    if (!editing && !drag) await scene('gallery');
    if (!galleryDrag) {
      const pt = await label('입력·버튼 스크롤');
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await waitFor(() => label('처음으로'));
    }
    if (drag) {
      const tracked = galleryDrag ? 'Elevated' : '메시지 01';
      const first = await waitFor(() => label(tracked));
      await evaluate(() => {
        const root = window.urivfSceneRoot;
        const submit = root.frameSubmitted;
        const host = root.pipeline.taffy.measureHost();
        const frames = (window.urivfDragFrames = []);
        root.frameSubmitted = function (token) {
          frames.push({ time: performance.now(), input: token.inputSequence });
          return submit.call(this, token);
        };
        window.urivfEndDrag = () => {
          root.frameSubmitted = submit;
          return host.finish();
        };
      });
      const start = await evaluate(() => performance.now());
      const touch = (type, y) =>
        send('Input.dispatchTouchEvent', {
          type,
          touchPoints: y === undefined ? [] : [{ x: 290, y }],
        });
      await touch('touchStart', 680);
      for (let i = 1; i <= 16; i++) {
        await touch('touchMove', 680 - 24 * i);
        await pause(20);
      }
      const end = await evaluate(() => performance.now());
      const transport = await evaluate(() => window.urivfEndDrag());
      await touch('touchEnd');
      await waitFor(async () => {
        const now = await label(tracked);
        return !now || now.y < first.y - 20;
      });
      const frames = await evaluate(() => window.urivfDragFrames);
      const visible = frames.filter((f) => f.time >= start && f.time <= end);
      const points = [start, ...visible.map((f) => f.time), end];
      results.push({
        scene: galleryDrag ? 'gallery-drag' : 'mixed-scroll-drag',
        moves: 16,
        durationMs: end - start,
        transport,
        ...(galleryDrag
          ? {
              preparation: await evaluate(() => {
                const s = window.urivfSceneRoot.buildOwner.preparationStats;
                return {
                  idleSlices: s.idleSlices,
                  preparedColdChildren: s.preparedColdChildren,
                  requiredColdChildren: s.requiredColdChildren,
                  forced: s.forced,
                };
              }),
            }
          : {}),
        submissionsDuringDrag: visible.length,
        longestSubmissionGapMs: Math.max(...points.slice(1).map((t, i) => t - points[i])),
      });
    } else if (editing) results.push(await verifyImeResize());
    else {
      await scene('mixed-scroll');
      const tapLabel = async (name) => {
        const point = await waitFor(() => label(name));
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      const jumps = [];
      for (let i = 0; i < 8; i++) {
        const n = await count();
        await tapLabel(i % 2 ? '처음으로' : '끝으로');
        const wanted = i % 2 ? '메시지 01' : '메시지 12';
        await waitFor(async () => {
          const p = await label(wanted);
          return p && p.y > 0 && p.y < (grid ? 1200 : 851) && (await count()) > n;
        }, 20000);
        jumps.push(
          await evaluate(
            'Math.max(...window.urivfLayoutSamples.slice(' + n + ').map(s=>s.layout))',
          ),
        );
      }
      jumps.sort((a, b) => a - b);
      results.push({
        scene: 'mixed-scroll-jump',
        samples: jumps.length,
        layoutP50: jumps[3],
        layoutP95: jumps[7],
      });
      const n = await count(),
        time = await evaluate(() => performance.now());
      await tapLabel('갤러리로 돌아가기');
      await waitFor(
        async () =>
          !(await label('처음으로')) && (await label('입력·버튼 스크롤')) && (await count()) > n,
        20000,
      );
      const frames = await evaluate('window.urivfLayoutSamples.slice(' + n + ')');
      results.push({
        scene: 'gallery-return',
        frames: frames.length,
        layoutMs: Math.max(...frames.map((s) => s.layout)),
        toPublicationMs: frames.at(-1).time - time,
      });
    }
  }
  assert.ok(results.length);
  console.log('emulator samples', JSON.stringify(results));
} finally {
  if (tracing) stopTrace();
  if (send && hostTrace)
    await send('Runtime.evaluate', { expression: 'window.urivfEndApply?.()' }).catch(() => {});
  if (send && debug) await send('Debugger.disable').catch(() => {});
  if (send && override) await send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  ws?.close();
  if (port) adb('forward', '--remove', 'tcp:' + port);
}
