// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { buildOutput } from '../../Urivf/sdk/tooling/cli/src/build-mode.mjs';
import { capture, execute, startOwnedCommand } from '../../Urivf/sdk/tooling/cli/src/commands.mjs';
import { withPublicationLock, withSignals } from '../../Urivf/sdk/tooling/cli/src/publication.mjs';

export function wslDistributions() {
  const probe = spawnSync('wsl.exe', ['--list', '--quiet'], { windowsHide: true, timeout: 10000 });
  if (probe.status !== 0) return [];
  const text = probe.stdout.toString(probe.stdout.includes(0) ? 'utf16le' : 'utf8');
  return text
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter((name) => name && !/^docker-desktop(?:-data)?$/i.test(name));
}

export async function deployWsl(root, app, options, signal) {
  const distro = options['wsl-distro'];
  const wsl = distro ? ['--distribution', distro] : [];
  const args = [...wsl, '--cd', root, '--exec'];
  const machine = capture('wsl.exe', [...args, 'uname', '-m'], { cwd: root }).trim();
  const architecture =
    options.architecture?.toLowerCase() ?? { x86_64: 'x64', aarch64: 'arm64' }[machine];
  if (!['arm64', 'x64'].includes(architecture))
    throw Error('Choose a Linux architecture: x64|arm64');
  const build = [
    'Urivf/eng/build-sample.mjs',
    '--target',
    'linux',
    '--app',
    app,
    '--frontend-only',
    '--mode',
    options.mode,
  ];
  const command = (operation) => [
    ...args,
    'bash',
    'helpers/deploy-helper/wsl-node.sh',
    operation,
    app,
    architecture,
    options.mode,
    ...(options.profile ? [options.profile] : []),
  ];
  const runWsl = (operation) =>
    new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const child = spawn('wsl.exe', command(operation), {
        cwd: root,
        windowsHide: true,
        stdio: ['pipe', 'inherit', 'inherit'],
      });
      const stop = () => child.stdin.end();
      signal.addEventListener('abort', stop, { once: true });
      child.once('error', reject);
      child.once('close', (code) => {
        signal.removeEventListener('abort', stop);
        if (signal.aborted) reject(signal.reason);
        else if (code !== 0) reject(Error('WSL ' + operation + ' exited ' + code));
        else resolve();
      });
    });
  console.log('Output ' + buildOutput(app, 'linux', architecture, options.mode));
  console.log('> node ' + build.join(' '));
  for (const operation of options['no-launch'] ? ['pack'] : ['pack', 'run']) {
    const printable = command(operation).map((arg) =>
      /^[A-Za-z0-9_.:/\\-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", "''") + "'",
    );
    console.log('> wsl.exe ' + printable.join(' '));
  }
  if (options['dry-run']) return 0;
  await withPublicationLock(root, async () => {
    await execute(process.execPath, build, { cwd: root, signal });
    await runWsl('pack');
  });
  if (!options['no-launch']) await runWsl('run');
  return 0;
}

// Windows supplies the frontend and the shared JS packages. Native npm bindings
// (Vite, Tauri, etc.) must match the Node process that loads them inside WSL.
async function installBindings(app, cache, libc, signal) {
  const lock = JSON.parse(fs.readFileSync(path.join(app, 'package-lock.json'), 'utf8'));
  const packages = Object.fromEntries(
    Object.entries(lock.packages).filter(
      ([key, pkg]) =>
        /^node_modules\/(?:@[^/]+\/)?[^/]+$/.test(key) &&
        pkg.optional &&
        pkg.os?.includes('linux') &&
        (!pkg.cpu || pkg.cpu.includes(process.arch)) &&
        (!pkg.libc || pkg.libc.includes(libc)),
    ),
  );
  const dependencies = Object.fromEntries(
    Object.entries(packages).map(([key, pkg]) => [key.slice('node_modules/'.length), pkg.version]),
  );
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(
    path.join(cache, 'package.json'),
    JSON.stringify({ private: true, dependencies }),
  );
  fs.writeFileSync(
    path.join(cache, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      packages: { '': { dependencies }, ...packages },
    }),
  );
  await execute('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: cache,
    signal,
  });
}

async function main(signal) {
  const [operation, directory, architecture, mode = 'release', profile] = process.argv.slice(2);
  if (process.platform !== 'linux' || !['pack', 'run'].includes(operation))
    throw Error('Use the deployment helper with --target linux.');
  const app = path.resolve(directory);
  if (operation === 'run' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
    throw Error('Open the GTK window with WSLg or a Linux display, or build with --no-launch.');
  const libc = process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl';
  const cache = path.join(app, '.urivf', 'wsl', process.arch + '-' + libc);
  if (operation === 'pack') await installBindings(app, cache, libc, signal);
  const result = await startOwnedCommand(
    process.execPath,
    [
      path.join(app, 'node_modules/@urivf/cli/src/main.mjs'),
      operation,
      '--app',
      app,
      '--target',
      'linux',
      '--architecture',
      architecture,
      '--mode',
      mode,
      ...(profile ? ['--profile', profile] : []),
    ],
    {
      cwd: app,
      signal,
      env: {
        ...process.env,
        NODE_PATH: [path.join(cache, 'node_modules'), process.env.NODE_PATH]
          .filter(Boolean)
          .join(path.delimiter),
      },
    },
  ).completed;
  signal.throwIfAborted();
  if (result.error) throw Error(result.error);
  return result.exitCode ?? 1;
}

if (import.meta.main) {
  // The Windows helper owns this pipe. Closing it also stops an active Linux
  // build or GTK window when Windows cancels or closes the terminal.
  const parent = new AbortController();
  process.stdin.once('end', () => parent.abort(new Error('WSL deployment interrupted')));
  process.stdin.resume();
  try {
    process.exitCode = await withSignals((signal) =>
      main(AbortSignal.any([signal, parent.signal])),
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    process.stdin.destroy();
  }
}
