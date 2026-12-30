#!/usr/bin/env node
// SPDX-License-Identifier: BSD-3-Clause
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { buildModes, buildOutput } from '../../Urivf/sdk/tooling/cli/src/build-mode.mjs';
import { execute, startOwnedCommand } from '../../Urivf/sdk/tooling/cli/src/commands.mjs';
import { withPublicationLock, withSignals } from '../../Urivf/sdk/tooling/cli/src/publication.mjs';
import { canonicalPath } from '../../Urivf/sdk/tooling/contracts/src/node-files.mjs';
import {
  androidAdb,
  androidDeviceArchitecture,
  inspectPlatform,
  mobile,
  platformTarget,
} from '../../Urivf/sdk/tooling/cli/src/tauri-platforms.mjs';
import { androidTargets, iosTargets, macArchitecture } from './devices.mjs';
import { deployWsl, wslDistributions } from './wsl-linux.mjs';
import { configuredIosDevelopmentTeam, iosSigningTeams } from './ios-signing.mjs';

// The builds start in this folder and take its spelling, which a shell may give as `c:\` or `C:\`.
const root = canonicalPath(path.resolve(import.meta.dirname, '../..'));
const platforms = ['web', 'windows', 'android', 'ios', 'macos', 'linux'];
const apps = {
  Testbed3: 'sample/urivf-testbed-app-3',
  Cupertino2: 'sample/urivf-cupertino-app-2',
  ShallowWater: 'sample/urivf-shallow-water-app',
};
const webActions = {
  local: 'Run on localhost',
  tunnel: 'Cloudflare Quick Tunnel (public HTTPS, Release)',
  ngrok: 'ngrok tunnel (public HTTPS, Release, needs an authtoken)',
  'build-only': 'Build only',
};
const targetKinds = { android: ['device', 'emulator'], ios: ['device', 'simulator'] };
const appleTeamId = /^[A-Z0-9]{10}$/i;
const cliOptions = {
  target: { type: 'string' },
  app: { type: 'string' },
  mode: { type: 'string' },
  destination: { type: 'string', default: 'auto' },
  device: { type: 'string' },
  'development-team': { type: 'string' },
  architecture: { type: 'string' },
  'wsl-distro': { type: 'string' },
  profile: { type: 'string' },
  port: { type: 'string' },
  base: { type: 'string' },
  tunnel: { type: 'boolean' },
  ngrok: { type: 'boolean' },
  'build-only': { type: 'boolean' },
  'no-launch': { type: 'boolean' },
  list: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
};

const usage = `Usage: npm run deploy -- [--target ${platforms.join('|')}] [--app ${Object.keys(apps).join('|')}]
       npm run deploy -- web [options]
       node helpers/deploy-helper/deploy.mjs [web] [options]

  --mode debug|release                     Select the build mode (interactive menu if omitted)
  --destination auto|device|emulator|simulator  Filter Android or iOS destinations
  --device <id>                          ADB serial, iOS device ID, or simulator UDID
  --development-team <id>                Apple Team ID for physical iOS deployment
  --architecture <arch>                  Tauri architecture (Android matches the device ABI)
  --wsl-distro <name>                    WSL distribution for Linux on Windows (uses WSL default)
  --profile <id>                         Render profile from the app's urivf.renderProfiles
                                         (Web opens ?profile=<id>; Tauri builds open it)
  --port <0..65535>                       Web preview port (0 selects a free port)
  --base </path/>                         Web preview path (default /)
  --tunnel                               Serve the Web Release build through Cloudflare Quick Tunnel
  --ngrok                                Serve the Web Release build through an ngrok tunnel
                                         (NGROK_AUTHTOKEN in helpers/deploy-helper/tunnel/.env)
  --build-only                           Publish the Web build and exit
  --no-launch                            Serve Web and print its URL, package a desktop app,
                                         or build and install the app on mobile
  --list                                 List apps and destinations for the selected platform
  --dry-run                              Print the build and run commands
  --help                                 Show usage`;

/** Read a sample's package.json. */
function manifest(app) {
  return JSON.parse(readFileSync(path.join(root, apps[app], 'package.json'), 'utf8'));
}

/** Render profiles a sample's build ships, the app default first. */
function renderProfiles(app) {
  return manifest(app).urivf.renderProfiles ?? ['ganesh-webgl2'];
}

/** The preview URL that selects a render profile, or the URL itself for the app default. */
function previewUrl(url, profile) {
  if (!profile) return url;
  const value = new URL(url);
  value.searchParams.set('profile', profile);
  return value.href;
}

function optionName(requested, values, flag) {
  if (requested === undefined) return;
  const value = values.find((name) => name.toLowerCase() === requested.toLowerCase());
  if (!value) throw new Error(`Choose ${flag} ${values.join('|')}`);
  return value;
}

/** Ask for one of the items. An empty answer takes `fallback` when the menu has one. */
async function select(items, title, flag, signal, label = String, fallback) {
  if (!items.length) throw new Error(`No available ${title.toLowerCase()}. Check --list.`);
  if (items.length === 1) return items[0];
  console.log(title);
  items.forEach((item, index) => console.log(`  ${index + 1}. ${label(item)}`));
  if (!process.stdin.isTTY) throw new Error(`Specify ${flag} in a non-interactive terminal`);
  signal.throwIfAborted();
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const close = () => input.close();
  signal.addEventListener('abort', close, { once: true });
  const enter = items.includes(fallback) ? `Enter for ${items.indexOf(fallback) + 1}, ` : '';
  try {
    input.setPrompt(`Select 1-${items.length} (${enter}q to cancel) `);
    input.prompt();
    for await (const answer of input) {
      const value = answer.trim();
      if (!value && enter) return fallback;
      if (value.toLowerCase() === 'q') break;
      const index = Number(value) - 1;
      if (/^\d+$/.test(value) && index >= 0 && index < items.length) return items[index];
      input.prompt();
    }
    throw Object.assign(new Error('Selection cancelled'), { exitCode: 130 });
  } finally {
    signal.removeEventListener('abort', close);
    input.close();
  }
}

function validateOptions(platform, options) {
  if (options['wsl-distro'] !== undefined && (platform !== 'linux' || process.platform !== 'win32'))
    throw new Error('--wsl-distro requires --target linux on Windows');
  const kinds = targetKinds[platform] ?? [];
  if (!['auto', ...kinds].includes(options.destination))
    throw new Error(
      `Choose --destination ${['auto', ...kinds].join('|')} for ${platform ?? 'the platform'}`,
    );
  if (options.device !== undefined && (!mobile(platform) || !options.device.trim()))
    throw new Error('--device requires a mobile platform and a device ID');
  if (options['development-team'] !== undefined) {
    if (platform !== 'ios' || options.destination === 'simulator')
      throw new Error('--development-team requires a physical iOS device');
    if (!appleTeamId.test(options['development-team']))
      throw new Error('--development-team requires a 10-character Apple Team ID');
  }
  if (
    options.architecture !== undefined &&
    (!platform || platform === 'web' || !options.architecture)
  )
    throw new Error('--architecture requires a Tauri platform and an architecture');
  if (options.profile !== undefined && (!platform || options['build-only']))
    throw new Error('--profile requires a platform and cannot be used with --build-only');
  if (platform !== 'web' && (options.port !== undefined || options.base !== undefined))
    throw new Error('--port and --base require --target web');
  if (options.port !== undefined && (!/^\d+$/.test(options.port) || Number(options.port) > 65535))
    throw new Error('--port requires an integer from 0 to 65535');
  if (options.base !== undefined && !/^\/(?:[\w-]+\/)*$/.test(options.base))
    throw new Error('--base requires / or a path such as /demo/');
  if (options['build-only'] && platform !== 'web')
    throw new Error('--build-only requires --target web');
  if (options.tunnel && options.ngrok) throw new Error('Choose either --tunnel or --ngrok');
  const tunnel = options.ngrok ? '--ngrok' : options.tunnel ? '--tunnel' : undefined;
  if (tunnel) {
    if (options['build-only']) throw new Error(`Choose either ${tunnel} or --build-only`);
    if (platform !== 'web') throw new Error(`${tunnel} requires --target web`);
    if (options.mode === 'debug') throw new Error(`${tunnel} requires a Web Release build`);
    if (options.base !== undefined && options.base !== '/')
      throw new Error(`${tunnel} serves the app at /`);
  }
}

function profileSuffix(profile) {
  return profile ? ` at ?profile=${profile}` : '';
}

function deviceLabel({ name, kind, state, id }) {
  return `${name} [${kind}, ${state}] (${id})`;
}

function openPreview(url) {
  const [command, ...args] = {
    win32: ['rundll32.exe', 'url.dll,FileProtocolHandler', url],
    darwin: ['open', url],
  }[process.platform] ?? ['xdg-open', url];
  const opener = spawn(command, args, { stdio: 'ignore', windowsHide: true });
  const warn = () => console.warn(`Could not open the default browser. Open ${url} manually.`);
  opener.once('error', warn);
  opener.once('exit', (code) => {
    if (code !== 0) warn();
  });
  opener.unref();
}

async function deployTunnel(app, options, signal) {
  const script = 'helpers/deploy-helper/tunnel/tunnel.ps1';
  const provider = options.ngrok ? 'ngrok' : 'cloudflared';
  const args = ['-NoProfile', '-File', script, 'run', '-Provider', provider, '-App', app];
  const port = options.port === undefined ? undefined : String(Number(options.port));
  const noLaunch = options['no-launch'];
  if (options['dry-run']) {
    console.log(`Working directory ${root}`);
    if (port !== undefined) console.log(`URIVF_PREVIEW_PORT=${port}`);
  }
  console.log(`Output ${buildOutput(app, 'web', undefined, 'release')}`);
  console.log(`> pwsh ${args.join(' ')}`);
  if (options['dry-run']) {
    if (!noLaunch)
      console.log(
        `Open the default browser${profileSuffix(options.profile)} after the tunnel starts`,
      );
    return 0;
  }

  let url;
  const { completed } = await withPublicationLock(root, async () => {
    signal.throwIfAborted();
    // Close the input pipe on interruption so PowerShell can finish Docker cleanup.
    const child = spawn('pwsh', args, {
      cwd: root,
      env: port === undefined ? undefined : { ...process.env, URIVF_PREVIEW_PORT: port },
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stop = () => child.stdin.destroy();
    signal.addEventListener('abort', stop, { once: true });
    const completed = once(child, 'close').finally(() => signal.removeEventListener('abort', stop));
    const ready = Promise.withResolvers();
    child.stderr.pipe(process.stderr, { end: false });
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      const value = line.trim();
      // The tool prints the public URL alone on a line: a trycloudflare.com or an ngrok name.
      if (!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value)) {
        process.stderr.write(line + '\n');
        return;
      }
      if (url) return;
      url = previewUrl(value, options.profile);
      ready.resolve();
      if (signal.aborted) return;
      console.log(`Preview ${url} (Ctrl+C to stop)`);
      if (!noLaunch) openPreview(url);
    });
    await Promise.race([ready.promise, completed]);
    return { completed };
  });
  const [exitCode] = await completed;
  if (exitCode !== 0) return exitCode ?? 1;
  signal.throwIfAborted();
  if (!url) throw new Error('The tunnel tool did not report a public URL');
  return 0;
}

async function deploy(platform, app, device, options, signal) {
  if (platform === 'linux' && process.platform === 'win32')
    return deployWsl(root, app, options, signal);
  let architecture = options.architecture?.toLowerCase();
  if (platform === 'macos' && process.platform === 'darwin') architecture ??= macArchitecture();
  if (platform === 'android')
    architecture = androidDeviceArchitecture(androidAdb(), device.id, architecture);
  const simulator = device?.kind === 'simulator';
  if (platform === 'ios') {
    architecture ??= simulator ? macArchitecture() + '-sim' : 'arm64';
    if (architecture.endsWith('-sim') !== simulator)
      throw new Error('Choose arm64 for an iOS device or arm64-sim/x64-sim for a simulator');
  }
  const web = platform === 'web';
  const nativeTarget = web ? undefined : platformTarget(platform, architecture);
  const nativeArgs = nativeTarget
    ? [
        '--architecture',
        nativeTarget.architecture,
        ...(platform === 'android' ? ['--apk-only'] : []),
      ]
    : [];
  // Web reads the profile from the preview URL. A Tauri build opens its windows with it.
  const nativeProfile = !web && options.profile ? ['--profile', options.profile] : [];
  const buildArgs = [
    'Urivf/eng/build-sample.mjs',
    '--target',
    platform,
    '--app',
    app,
    '--mode',
    options.mode,
    ...nativeArgs,
    ...nativeProfile,
  ];
  const output = buildOutput(
    app,
    platform,
    nativeTarget?.architecture,
    options.mode,
    platform === 'android',
  );
  const noLaunch = options['no-launch'];
  const runArgs = [
    `${app}/node_modules/@urivf/cli/src/main.mjs`,
    'run',
    '--app',
    app,
    '--target',
    platform,
    '--mode',
    options.mode,
    ...nativeArgs,
    ...nativeProfile,
  ];
  if (web)
    runArgs.push(
      '--host',
      '127.0.0.1',
      '--port',
      options.port ?? '0',
      '--base',
      options.base ?? '/',
    );
  if (device) runArgs.push('--device', device.id, ...(noLaunch ? ['--no-launch'] : []));
  const boot = simulator && ['simctl', 'bootstatus', device.id, '-b'];
  const show = simulator &&
    !noLaunch && ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', device.id];
  const buildOnly = options['build-only'] || (noLaunch && !web && !mobile(platform));

  if (device) console.log(`Destination ${deviceLabel(device)}`);
  let developmentTeam;
  if (platform === 'ios' && !simulator) {
    developmentTeam =
      options['development-team']?.toUpperCase() ??
      (process.env.APPLE_DEVELOPMENT_TEAM?.trim() ||
        configuredIosDevelopmentTeam(path.join(root, app)));
    const manualSigning =
      process.env.IOS_MOBILE_PROVISION ||
      (process.env.IOS_CERTIFICATE && process.env.IOS_CERTIFICATE_PASSWORD);
    if (!developmentTeam && !manualSigning && !options['dry-run']) {
      const teams = iosSigningTeams();
      if (!teams.length)
        console.warn(
          'No Apple Development signing identities found in the Keychain. Set up signing in Xcode or pass --development-team.',
        );
      else {
        const team = await select(
          teams,
          'iOS signing teams',
          '--development-team',
          signal,
          ({ name, id }) => `${name} (${id})`,
        );
        developmentTeam = team.id;
      }
    }
    if (developmentTeam) console.log(`iOS signing team ${developmentTeam}`);
  }
  if (options['dry-run']) console.log(`Working directory ${root}`);
  console.log(`Output ${output}`);
  const signing = appleTeamId.test(developmentTeam ?? '')
    ? `APPLE_DEVELOPMENT_TEAM=${developmentTeam} `
    : '';
  console.log(`> ${signing}node ${buildArgs.join(' ')}`);
  if (options['dry-run']) {
    if (boot) console.log(`> xcrun ${boot.join(' ')}`);
    if (show) console.log(`> open ${show.join(' ')}`);
    if (!buildOnly) {
      console.log(`> node ${runArgs.join(' ')}`);
      if (web && !noLaunch)
        console.log(
          `Open the default browser${profileSuffix(options.profile)} after the preview starts`,
        );
    }
    return 0;
  }

  const cwd = root;
  if (nativeTarget) inspectPlatform(nativeTarget);
  const env = developmentTeam
    ? { ...process.env, APPLE_DEVELOPMENT_TEAM: developmentTeam }
    : undefined;
  await withPublicationLock(root, () => execute(process.execPath, buildArgs, { cwd, signal, env }));
  if (buildOnly) return 0;
  if (boot) await execute('xcrun', boot, { cwd, signal, timeout: 180_000 });
  if (show) await execute('open', show, { cwd, signal });
  const runner = startOwnedCommand(process.execPath, runArgs, {
    cwd,
    signal,
    onStderrLine: web
      ? (line) => {
          if (!line.startsWith('{"event":"urivf.preview.ready"')) return;
          const url = previewUrl(JSON.parse(line).url, options.profile);
          console.log(`Preview ${url} (Ctrl+C to stop)`);
          if (!noLaunch && !signal.aborted) openPreview(url);
        }
      : undefined,
  });
  const result = await runner.completed;
  signal.throwIfAborted();
  if (result.error) throw new Error(result.error);
  return result.exitCode ?? 1;
}

async function main(signal) {
  const args = process.argv.slice(2);
  const webShortcut = args[0] === 'web';
  const { values: options } = parseArgs({
    args: webShortcut ? args.slice(1) : args,
    options: cliOptions,
  });
  if (options.help) {
    console.log(usage);
    return 0;
  }
  if (options.list && options['dry-run']) throw new Error('Choose either --list or --dry-run');
  const target = optionName(options.target, platforms, '--target');
  if (webShortcut && target && target !== 'web')
    throw new Error('The web shortcut cannot be used with --target ' + target);
  const requested = webShortcut ? 'web' : target;
  options.mode = optionName(options.mode, buildModes, '--mode');
  const distros =
    process.platform === 'win32' && (!requested || requested === 'linux') ? wslDistributions() : [];
  const availablePlatforms = platforms.filter(
    (name) => name !== 'linux' || process.platform === 'linux' || distros.length,
  );
  const platformLabel = (name) =>
    name === 'linux' && process.platform === 'win32' ? 'linux (WSL)' : name;
  const platform =
    requested ??
    (options.list
      ? undefined
      : await select(availablePlatforms, 'Platforms', '--target', signal, platformLabel));
  if (platform === 'linux' && !availablePlatforms.includes('linux'))
    throw Error('Deploy Linux from Linux or Windows with an installed WSL distribution.');
  if (options['wsl-distro'] !== undefined && platform === 'linux' && process.platform === 'win32')
    options['wsl-distro'] = optionName(options['wsl-distro'], distros, '--wsl-distro');
  if (
    platform === 'web' &&
    !options.tunnel &&
    !options.ngrok &&
    !options['build-only'] &&
    !options.list &&
    process.stdin.isTTY &&
    (!requested || options.app === undefined || options.mode === undefined)
  ) {
    const action = await select(
      Object.keys(webActions),
      'Web action',
      '--tunnel, --ngrok or --build-only',
      signal,
      (name) => webActions[name],
    );
    options.tunnel = action === 'tunnel';
    options.ngrok = action === 'ngrok';
    options['build-only'] = action === 'build-only';
  }
  const names = Object.keys(apps).filter((name) => {
    if (!platform) return true;
    return manifest(name).urivf.platforms.includes(platform);
  });
  const app =
    optionName(options.app, names, '--app') ??
    (options.list ? undefined : await select(names, 'Apps', '--app', signal));
  options.destination = options.destination.toLowerCase();
  validateOptions(platform, options);
  if (options['development-team']) options.destination = 'device';
  const devices =
    platform === 'android'
      ? androidTargets(options.destination)
      : platform === 'ios'
        ? iosTargets(options.destination)
        : [];
  const candidates =
    options.device === undefined
      ? devices
      : devices.filter(
          ({ id, udid }) =>
            id === options.device ||
            (platform === 'ios' &&
              [id, udid].some((value) => value?.toLowerCase() === options.device.toLowerCase())),
        );
  if (options.list) {
    console.log(
      `Platforms  ${platform ? platformLabel(platform) : availablePlatforms.map(platformLabel).join(', ')}`,
    );
    console.log(`Apps       ${app ?? names.join(', ')}`);
    console.log('Build modes  ' + buildModes.join(', '));
    if (platform === 'web') console.log('Web actions  ' + Object.values(webActions).join(', '));
    console.log('Render profiles (app default first)');
    for (const name of app ? [app] : names)
      console.log(`  ${name}  ${renderProfiles(name).join(', ')}`);
    if (platform === 'linux' && distros.length)
      console.log('WSL distributions  ' + distros.join(', '));
    if (mobile(platform)) {
      console.log('Destinations');
      if (!candidates.length) console.log('  (none)');
      for (const device of candidates) console.log(`  ${deviceLabel(device)}`);
    }
    return 0;
  }
  if (!options['build-only']) {
    const profiles = renderProfiles(app);
    options.profile =
      optionName(options.profile, profiles, '--profile') ??
      (process.stdin.isTTY && profiles.length > 1
        ? await select(
            profiles,
            'Render profiles',
            '--profile',
            signal,
            (id) => (id === profiles[0] ? `${id} (app default)` : id),
            profiles[0],
          )
        : undefined);
    if (options.profile) console.log(`Render profile ${options.profile}`);
  }
  if (options.tunnel || options.ngrok) return deployTunnel(apps[app], options, signal);
  let device;
  options.mode ??= process.stdin.isTTY
    ? await select(
        buildModes,
        'Build mode',
        '--mode',
        signal,
        (mode) => (mode === 'debug' ? 'Debug' : 'Release (default)'),
        'release',
      )
    : platform === 'android'
      ? 'debug'
      : 'release';
  if (mobile(platform)) {
    const available = candidates.filter(({ available }) => available);
    if (options.device && available.length !== 1)
      throw new Error(
        `Device ${options.device} is unavailable for ${options.destination}. Check --list.`,
      );
    device = await select(available, 'Destinations', '--device', signal, deviceLabel);
  }
  return deploy(platform, apps[app], device, options, signal);
}

try {
  process.exitCode = await withSignals(main);
} catch (error) {
  console.error(error.message);
  process.exitCode = error.exitCode ?? 1;
}
