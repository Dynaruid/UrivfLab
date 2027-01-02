// SPDX-License-Identifier: BSD-3-Clause
// The `urivf` command. `main.mjs` starts it.
import { readApp } from '@urivf/vite/runner';
import path from 'node:path';
import { canonicalPath } from '@urivf/tooling-contracts/node-files';
import { buildModes } from './build-mode.mjs';
import { generateBindings } from '@urivf/sdk/bindings/generator';
import { createApp } from './create-app.mjs';
import { createPackage } from './create-package.mjs';
import { supplyRunner } from './supply-runner.mjs';
import { withPublicationLock, withSignals } from './publication.mjs';
import {
  buildWebApplication,
  devWeb,
  doctorWeb,
  prepareTypes,
  prepareWeb,
  runWeb,
} from './web-runner.mjs';
import { platforms } from './tauri-platforms.mjs';

const usage = [
  'Usage: urivf create <directory> [--name AppName] [--platforms web,android,ios,windows,macos,linux | --target both|web|<os>]',
  '              [--designs none|material|cupertino|material,cupertino] [--packages <directory>]',
  '              [--static] [--no-backend] [--render-profiles ganesh-webgl2,palettev-webgpu,palettev-webgl2,graphite-webgpu]',
  '       urivf create-package <directory> [--name <npm-name>]',
  '       urivf bindings <crate-directory>',
  '       urivf platform add <os> --app <app> [--packages <directory>]',
  '       urivf platform migrate --app <app> [--platforms web,android,...] [--dry-run]',
  '       urivf supply --app <app> --packages <directory>',
  '       urivf types --app <app>',
  '       urivf doctor|prepare|dev|build|run --app <app> --target web',
  '       urivf doctor|prepare|dev|build|pack|run --app <app> --target ' + platforms.join('|'),
  '       urivf build --app <app> --target <os> --frontend-only',
  '       urivf pack --app <app> --target <os> --frontend <directory>',
  '       urivf prepare --app <app> --target <target> [--update-lock]',
  '       urivf dev --app <app> --target web --host <address> --https',
  '       urivf run --app <app> --target web --base /demo/ --port 0',
  '       urivf dev|run --app <app> --target web [--cross-origin-isolated]',
  '       urivf run --app <app> --target android|ios [--no-launch]',
  '       urivf build|run --app <app> --target android [--apk-only]',
  '       urivf build|pack|run --app <app> --target <target> [--mode debug|release] (Android mode selects an installable APK)',
  '       urivf build|pack|run --app <app> --target <os> --profile <render-profile>',
].join('\n');
const web = {
  doctor: doctorWeb,
  prepare: prepareWeb,
  dev: devWeb,
  build: buildWebApplication,
  run: runWeb,
};
const switches = new Set([
  'dry-run',
  'frontend-only',
  'update-lock',
  'static',
  'no-backend',
  'no-launch',
  'cross-origin-isolated',
  'apk-only',
  'https',
]);

function parse(args) {
  const command = args.shift();
  const operation = command === 'platform' ? args.shift() : undefined;
  const platform = operation === 'add' ? args.shift() : undefined;
  const destination = ['create', 'create-package', 'bindings'].includes(command)
    ? args.shift()
    : undefined;
  const values = Object.create(null);
  const passthrough = [];
  while (args.length) {
    const flag = args.shift();
    if (flag === '--') {
      passthrough.push(...args);
      break;
    }
    if (!/^--[a-z-]+$/.test(flag)) throw new Error(usage);
    const name = flag.slice(2);
    const value = switches.has(name) ? true : args.shift();
    if (
      Object.hasOwn(values, name) ||
      !value ||
      (typeof value === 'string' && value.startsWith('--'))
    )
      throw new Error(usage);
    values[name] = value;
  }
  return { command, operation, platform, destination, values, passthrough };
}

function checkFlags(values, allowed) {
  for (const name of Object.keys(values))
    if (!allowed.includes(name)) throw new Error('Unknown option --' + name);
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes('--help')) {
    console.log(usage);
    return;
  }
  const {
    command,
    operation,
    platform: addPlatform,
    destination,
    values,
    passthrough,
  } = parse(args);
  const app = canonicalPath(values.app ?? '.');
  const platform = values.target;
  const native = platforms.includes(platform);
  if (command === 'platform') {
    if (!['add', 'migrate'].includes(operation) || passthrough.length) throw Error(usage);
    checkFlags(values, operation === 'add' ? ['app', 'packages'] : ['app', 'platforms', 'dry-run']);
    const { changePlatforms } = await import('./platform-changes.mjs');
    console.log(
      JSON.stringify(
        await changePlatforms({
          app,
          operation,
          platform: addPlatform,
          platforms: values.platforms?.split(','),
          packages: values.packages && path.resolve(values.packages),
          dryRun: values['dry-run'],
        }),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'bindings') {
    checkFlags(values, []);
    if (!destination || destination.startsWith('--') || passthrough.length) throw new Error(usage);
    console.error(generateBindings(path.resolve(destination)));
    return;
  }
  if (command === 'create-package') {
    checkFlags(values, ['name']);
    if (!destination || destination.startsWith('--') || passthrough.length) throw new Error(usage);
    console.log(createPackage(destination, values));
    return;
  }
  if (command === 'create') {
    checkFlags(values, [
      'name',
      'designs',
      'target',
      'platforms',
      'packages',
      'static',
      'no-backend',
      'render-profiles',
    ]);
    if (!destination || destination.startsWith('--') || passthrough.length) throw new Error(usage);
    const designs = values.designs === 'none' ? [] : values.designs?.split(',');
    console.log(
      createApp(destination, {
        name: values.name,
        designs,
        target: platform,
        platforms: values.platforms?.split(','),
        staticWeb: values.static,
        noBackend: values['no-backend'],
        renderProfiles: values['render-profiles']?.split(','),
        packages: values.packages ? path.resolve(values.packages) : undefined,
      }),
    );
    return;
  }
  if (command === 'supply') {
    checkFlags(values, ['app', 'packages']);
    if (!values.packages || passthrough.length) throw new Error(usage);
    console.log(
      await withPublicationLock(app, () =>
        supplyRunner({ app, packages: path.resolve(values.packages) }),
      ),
    );
    return;
  }
  if (command === 'types') {
    checkFlags(values, ['app']);
    if (passthrough.length) throw new Error(usage);
    await withSignals((signal) => prepareTypes({ app }, signal));
    return;
  }
  if (!Object.hasOwn(web, command) && command !== 'pack') throw new Error(usage);
  if (platform !== 'web' && !native) throw new Error('Select --target web|' + platforms.join('|'));
  const selected = readApp(app).config.platforms;
  if (selected && !selected.includes(platform))
    throw new Error('Platform is not selected: ' + platform);
  const frontendOnly = values['frontend-only'] === true;
  if (frontendOnly && (command !== 'build' || !native))
    throw new Error('--frontend-only requires a native build target');
  if (command === 'pack' && !native) throw new Error('Pack requires a native build target');
  const allowed = ['app', 'target'];
  if (['build', 'pack', 'run'].includes(command)) allowed.push('mode');
  if (native && !frontendOnly) allowed.push('architecture');
  if (native && !frontendOnly && ['build', 'pack', 'run'].includes(command))
    allowed.push('profile');
  if (command === 'build' && native) allowed.push('frontend-only');
  if (command === 'prepare') allowed.push('update-lock');
  if (command === 'dev' || (command === 'run' && platform === 'web')) allowed.push('port', 'host');
  if (command === 'dev' && platform === 'web') allowed.push('https');
  if (command === 'pack' || (command === 'run' && platform === 'web')) allowed.push('frontend');
  if (command === 'run' && platform === 'web') allowed.push('base');
  if (platform === 'web' && ['dev', 'run'].includes(command)) allowed.push('cross-origin-isolated');
  if (['dev', 'run'].includes(command) && ['android', 'ios'].includes(platform))
    allowed.push('device');
  if (command === 'run' && ['android', 'ios'].includes(platform)) allowed.push('no-launch');
  if (native && platform === 'android' && ['build', 'run'].includes(command))
    allowed.push('apk-only');
  if (['build', 'pack'].includes(command) && platform === 'ios') allowed.push('export-method');
  checkFlags(values, allowed);
  if (values.mode && !buildModes.includes(values.mode))
    throw new Error('Choose --mode ' + buildModes.join('|'));
  if (
    passthrough.length &&
    (command !== 'run' || !['windows', 'linux', 'macos'].includes(platform))
  )
    throw new Error('Executable arguments require a desktop Tauri run command');
  const minimumPort = command === 'run' && platform === 'web' ? 0 : 1;
  if (
    values.port !== undefined &&
    (!/^\d+$/.test(values.port) || Number(values.port) < minimumPort || Number(values.port) > 65535)
  ) {
    throw new Error(`--port requires an integer from ${minimumPort} to 65535`);
  }
  if (
    values['export-method'] &&
    !['debugging', 'app-store-connect', 'release-testing'].includes(values['export-method'])
  )
    throw new Error('Choose an iOS export method: debugging, app-store-connect or release-testing');
  const options = {
    app,
    platform,
    frontendOnly,
    mode: values.mode,
    profile: values.profile,
    apkOnly: values['apk-only'] === true || (platform === 'android' && !!values.mode),
    updateLock: values['update-lock'] === true,
    architecture: values.architecture,
    device: values.device,
    noLaunch: values['no-launch'] === true,
    base: values.base,
    crossOriginIsolated: values['cross-origin-isolated'],
    port: values.port === undefined ? undefined : Number(values.port),
    host: values.host,
    https: values.https,
    directory: values.frontend ? path.resolve(values.frontend) : undefined,
    arguments: passthrough,
    exportMethod: values['export-method'],
  };
  const result = await withSignals(async (signal) => {
    if (native) {
      const { tauriOperation } = await import('./tauri-runner.mjs');
      return tauriOperation(command, options, signal);
    }
    return web[command](options, signal);
  });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.exitCode ?? 0;
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = error.exitCode ?? 1;
}
