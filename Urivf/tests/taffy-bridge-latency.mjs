// SPDX-License-Identifier: BSD-3-Clause
// Times single calls of a native app's layout transports, without the framework.
//   node Urivf/tests/taffy-bridge-latency.mjs <app.exe | emulator-serial> [--resize]
//     [--iterations 400] [--sizes 100,1024,8192]
// A Windows app must be built with URIVF_WEBVIEW_DEVTOOLS=1. --resize drags the
// window width while the calls run, as a layout during a resize would.
import { spawn, execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { taffyVersion } from '@urivf/core/hosting/taffy.generated';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    resize: { type: 'boolean' },
    iterations: { type: 'string', default: '400' },
    sizes: { type: 'string', default: '100,1024,8192' },
    package: { type: 'string', default: 'dev.urivf.urivftestbed3.tauri' },
  },
});
const target = positionals[0];
if (!target) throw Error('Pass the app executable or an emulator serial');
const android = /^emulator-\d+$/.test(target);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const adb = (...args) =>
  execFileSync('adb', ['-s', target, ...args], { encoding: 'utf8', windowsHide: true }).trim();

// Runs in the page. Opens its own session, so the app's layout is not involved.
async function measure(version, sizes, iterations) {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const session = crypto.randomUUID();
  const opened = await invoke('plugin:urivf-platform|taffy_open', { session, version });
  const key = Uint8Array.from(opened.token.match(/../g), (byte) => parseInt(byte, 16));
  const text = (bytes) => {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(out);
  };
  let generation = 0;
  // compute_stats is the smallest request the engine answers.
  const stats = () => {
    const packet = new Uint8Array(16);
    const view = new DataView(packet.buffer);
    view.setUint32(0, version, true);
    view.setUint32(4, 16, true);
    view.setUint32(8, ++generation, true);
    view.setUint32(12, 1, true);
    return packet;
  };
  function bridge(name, packet, carrier, reply) {
    const operation = new TextEncoder().encode(name);
    const payload = new Uint8Array(17 + 1 + operation.length + 4 + packet.length);
    payload.set(key);
    payload[16] = reply === 'base64' ? 4 : 0;
    payload[17] = operation.length;
    payload.set(operation, 18);
    new DataView(payload.buffer).setUint32(18 + operation.length, packet.length, true);
    payload.set(packet, 22 + operation.length);
    const request = new XMLHttpRequest();
    request.open(
      'POST',
      carrier === 'url'
        ? opened.bridge + '?p=' + text(payload).replaceAll('+', '-').replaceAll('/', '_')
        : opened.bridge,
      false,
    );
    if (reply !== 'base64') request.overrideMimeType('text/plain; charset=x-user-defined');
    if (carrier === 'header') request.setRequestHeader('x-urivf-layout', text(payload));
    request.send(carrier === 'body' ? payload : null);
    if (request.status !== 200) throw Error('HTTP ' + request.status);
    const body = reply === 'base64' ? atob(request.responseText) : request.responseText;
    const bytes = new Uint8Array(body.length);
    for (let i = 0; i < body.length; i++) bytes[i] = body.charCodeAt(i);
    if (bytes[0] !== 0) throw Error(new TextDecoder().decode(bytes.subarray(5)));
    return bytes.subarray(5);
  }
  const summary = (times) => {
    const sorted = [...times].sort((a, b) => a - b);
    const at = (q) =>
      Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] * 1000) / 1000;
    return { p50: at(0.5), p95: at(0.95), max: at(1) };
  };
  const results = {};
  async function run(label, call, check) {
    try {
      for (let i = 0; i < 20; i++) await call();
      const times = [];
      for (let i = 0; i < iterations; i++) {
        const start = performance.now();
        const reply = call();
        const value = reply instanceof Promise ? await reply : reply;
        times.push(performance.now() - start);
        if (i === 0) check?.(value);
        // Let the page render and take input, as it does between layout requests.
        if (i % 8 === 7) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      results[label] = summary(times);
    } catch (error) {
      results[label] = { error: String(error) };
    }
  }
  try {
    for (const size of sizes) {
      const packet = Uint8Array.from({ length: size }, (_, i) => (i * 31 + 7) & 255);
      const same = (bytes) => {
        if (bytes.length !== size || bytes.some((value, i) => value !== packet[i]))
          throw Error('The bridge returned different bytes');
      };
      for (const carrier of ['header', 'url', 'body'])
        for (const reply of ['bytes', 'base64'])
          await run(
            'echo ' + size + 'B ' + carrier + '/' + reply,
            () => bridge('echo', packet, carrier, reply),
            same,
          );
    }
    await run('compute_stats bridge', () => bridge('compute_stats', stats(), 'header', 'bytes'));
    await run('compute_stats ipc', () =>
      invoke('plugin:urivf-platform|taffy_compute_stats', stats(), {
        headers: { 'x-urivf-taffy': session },
      }),
    );
    // The largest header one request can carry.
    for (const size of [16, 32, 64, 128, 256, 512, 1024].map((kb) => kb * 1024)) {
      const packet = new Uint8Array(size);
      try {
        if (bridge('echo', packet, 'header', 'bytes').length !== size) throw Error('truncated');
        results.largestHeaderPacket = size;
      } catch (error) {
        results.headerLimit = size + ': ' + error;
        break;
      }
    }
  } finally {
    await invoke('plugin:urivf-platform|taffy_close', { session });
  }
  return { bridge: opened.bridge, results };
}

let app, ws, port;
try {
  let tab;
  if (android) {
    adb('shell', 'am', 'start', '-S', '-n', values.package + '/.MainActivity');
    let pid;
    for (let i = 0; i < 100 && !/^\d+$/.test(pid ?? ''); i++) {
      await pause(200);
      pid = adb('shell', 'pidof -s ' + values.package + ' || true');
    }
    port = adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + pid);
  } else {
    port = 9333 + Math.floor(Math.random() * 500);
    app = spawn(target, [], {
      stdio: 'ignore',
      env: {
        ...process.env,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
      },
    });
  }
  for (let i = 0; i < 240 && !tab; i++) {
    await pause(250);
    tab = await fetch('http://127.0.0.1:' + port + '/json/list')
      .then((r) => r.json())
      .then((tabs) => tabs.find((t) => t.type === 'page' && /tauri\.localhost/.test(t.url)))
      .catch(() => undefined);
  }
  if (!tab) throw Error('The WebView offered no debugging page');
  ws = new WebSocket(
    tab.webSocketDebuggerUrl.replace(/localhost:\d+|127\.0\.0\.1:\d+/, '127.0.0.1:' + port),
  );
  await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
  let next = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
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
    const result = await send('Runtime.evaluate', {
      expression: '(' + fn.toString() + ')(' + args.map((a) => JSON.stringify(a)).join(',') + ')',
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails)
      throw Error(result.exceptionDetails.exception?.description ?? 'WebView evaluation failed');
    return result.result.value;
  };
  for (let i = 0; i < 240; i++) {
    if (await evaluate(() => document.querySelectorAll('canvas').length > 0).catch(() => false))
      break;
    await pause(250);
  }
  await pause(2000);
  let dragging;
  if (values.resize) {
    if (android) throw Error('--resize drags a desktop window');
    dragging = spawn(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Add-Type @"
using System; using System.Runtime.InteropServices;
public static class W { [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f); }
"@
$h = (Get-Process -Id ${app.pid}).MainWindowHandle
$w = 900; $d = 8
while ($true) { [void][W]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, $w, 800, 0x0016); $w += $d; if ($w -ge 1400 -or $w -le 900) { $d = -$d }; Start-Sleep -Milliseconds 16 }`,
      ],
      { stdio: 'ignore' },
    );
    await pause(1500);
  }
  try {
    const report = await evaluate(
      measure,
      taffyVersion,
      values.sizes.split(',').map(Number),
      +values.iterations,
    );
    console.log(
      JSON.stringify({ condition: values.resize ? 'resizing' : 'idle', ...report }, null, 1),
    );
  } finally {
    dragging?.kill();
  }
} finally {
  ws?.close();
  app?.kill();
  if (android && port) {
    try {
      adb('forward', '--remove', 'tcp:' + port);
    } catch {
      /* The forward ended with the app. */
    }
  }
}
