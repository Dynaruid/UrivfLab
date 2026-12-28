// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { execute } from '../sdk/tooling/cli/src/commands.mjs';
import { withSignals } from '../sdk/tooling/cli/src/publication.mjs';
import { canonicalPath } from '../sdk/tooling/contracts/src/node-files.mjs';
import { withSdkLock, workspaceRoot as root } from './sdk-lock.mjs';

const args = process.argv.slice(2);
const option = args.indexOf('--app');
if (option !== -1 && (!args[option + 1] || args[option + 1].startsWith('--')))
  throw new Error('--app requires a sample path');
// The app's own build starts in this folder and takes its spelling.
const app = canonicalPath(
  fs.realpathSync(option < 0 ? path.join(root, 'sample/urivf-testbed-app-3') : args[option + 1]),
);
if (option !== -1) args.splice(option, 2);

await withSignals(async (signal) => {
  const started = performance.now();
  const npm = (args, cwd) => {
    const cli = process.env.npm_execpath;
    if (cli) return execute(process.execPath, [cli, ...args], { cwd, signal });
    return process.platform === 'win32'
      ? execute('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], { cwd, signal })
      : execute('npm', args, { cwd, signal });
  };
  // Restore the workspace before loading tooling that imports npm packages.
  await withSdkLock(async () => {
    const { packages } = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
    const missing = Object.entries(packages).find(
      ([directory, record]) =>
        directory.includes('node_modules/') &&
        !record.optional &&
        !record.extraneous &&
        !fs.existsSync(path.join(root, directory, 'package.json')),
    );
    if (missing) {
      console.log('Installing workspace dependencies (missing ' + missing[0] + ')');
      await npm(['ci', '--include=dev', '--no-audit', '--no-fund'], root);
    }
  });
  const [{ prepareSample }, { installSample }, { buildStage }] = await Promise.all([
    import('./prepare-sample.mjs'),
    import('./install-sample.mjs'),
    import('../sdk/tooling/cli/src/build-cache.mjs'),
  ]);
  await prepareSample(app, { build: true, install: () => installSample(app, npm), signal });
  await execute(
    process.execPath,
    [
      path.join(app, 'node_modules', '@urivf', 'cli', 'src', 'main.mjs'),
      'build',
      '--app',
      '.',
      ...args,
    ],
    { cwd: app, signal },
  );
  buildStage('sample-build', started, { target: args[args.indexOf('--target') + 1] });
});
