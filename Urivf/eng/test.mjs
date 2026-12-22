// SPDX-License-Identifier: BSD-3-Clause
// Every check that needs no GPU, browser or device. `--node` runs only the Node tests.
// The packages must be built first: the tests load their dist.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Node loads a module twice when its drive letter is spelled both ways, and npm keeps the
// spelling of the shell. The tests compare identities across packages.
const root = fs.realpathSync.native(path.resolve(import.meta.dirname, '../..'));
const timeout = 1_200_000;
const windows = process.platform === 'win32';
const nodeTests = (name, ...patterns) => ({
  name,
  command: process.execPath,
  args: ['--test', '--test-timeout=' + timeout, ...patterns],
});
const nodeGroups = [
  nodeTests('core', 'Urivf/tests/*.test.mjs'),
  nodeTests(
    'sdk',
    'Urivf/sdk/tests/*.test.mjs',
    'Urivf/sdk/tooling/*/tests/*.test.mjs',
    'Urivf/sdk/bindings/*.test.mjs',
    'tools/*/*.test.mjs',
  ),
  nodeTests('material', 'packages/material/test/*.test.mjs'),
  nodeTests('cupertino', 'packages/cupertino/test/*.test.mjs'),
];
// `npm run test:taffy` and `npm run check:backend-bindings`, in parts that run together.
const taffy = ['--locked', '--manifest-path', 'Urivf/engine/taffy/Cargo.toml'];
const rustChecks = [
  { name: 'taffy tests', command: 'cargo', args: ['test', ...taffy] },
  {
    name: 'taffy for the web',
    command: 'cargo',
    args: ['check', '--lib', '--target', 'wasm32-unknown-unknown', ...taffy],
  },
  {
    name: 'SDK and Taffy bindings',
    command: process.execPath,
    args: ['Urivf/eng/build-bindings.mjs', '--check'],
  },
  { name: 'Tauri bindings', command: process.execPath, args: ['Urivf/eng/specta-bindings.mjs'] },
];
const converter = path.join(root, 'tools/Urivf.FrameworkToTypeScript');

const running = new Set();
function stop() {
  for (const child of running)
    if (windows)
      spawnSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    else
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    stop();
    process.exit(130);
  });

/** Runs one check with its output held back, so that parallel checks stay readable. */
function run({ name, command, args, cwd = root }) {
  const start = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      detached: !windows,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    running.add(child);
    const output = [];
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => output.push(chunk));
    const finish = (failure) => {
      if (!running.delete(child)) return;
      const seconds = ((performance.now() - start) / 1000).toFixed(1);
      const text = Buffer.concat(output).toString();
      if (failure) console.error(`\n${text}\nFAIL ${name} (${failure}, ${seconds} s)\n`);
      else {
        const count = /^\D*pass (\d+)/m.exec(text)?.[1];
        console.log(`ok   ${name}${count ? `: ${count} tests` : ''} (${seconds} s)`);
      }
      resolve(!failure);
    };
    child.once('error', (error) => finish(error.message));
    child.once('close', (code, signal) => finish(code === 0 ? null : `exit ${code ?? signal}`));
  });
}

if (!fs.existsSync(path.join(root, 'Urivf/sdk/dist')))
  throw new Error('The packages are not built. Run npm run build:sdk first.');
const stages = [nodeGroups];
if (!process.argv.includes('--node')) {
  stages[0].push(...converterTests());
  // Compiling Rust loads every core, so it starts after the tests that measure time.
  stages.push(rustChecks);
}
function converterTests() {
  if (spawnSync('bun', ['--version'], { stdio: 'ignore' }).status === 0)
    return [{ name: 'converter', command: 'bun', args: ['test', 'src'], cwd: converter }];
  console.log('skip converter: bun is not installed');
  return [];
}

let passed = true;
for (const stage of stages) passed = (await Promise.all(stage.map(run))).every(Boolean) && passed;
process.exitCode = passed ? 0 : 1;
