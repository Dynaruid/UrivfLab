// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { localFile, relativeFile } from '@urivf/tooling-contracts/node-files';
import { projectFiles } from './platform-projects.mjs';
import { readApp } from '@urivf/vite/runner';
import { foregroundName } from '@urivf/tooling-contracts/feature-packages';
import { cargoCache, runCargoBuild, sourceFile, useCargoLock } from './backend-project.mjs';
import { generateTauriHost, hostPath, inspectTauriBackend, tauriFrontend } from './tauri-host.mjs';
import {
  androidManifest,
  deepLinkPluginConfig,
  writeDeviceAndroidLinks,
  iosPurposes,
} from './tauri-device-host.mjs';
import { foregroundBuildEnv, cleanSkiaOverrides } from './native-skia-supply.mjs';
import { ensureDirectory, withPublicationLock, withSignals } from './publication.mjs';
import { capture } from './commands.mjs';
import { platformTarget, androidTools } from './tauri-platforms.mjs';
import { publishFrontend } from './web-runner.mjs';

const timeout = 1_200_000;
const abiNames = { 'arm64-v8a': 'arm64', x86_64: 'x64' };
const read = (name) => fs.readFileSync(name, 'utf8');

// Build only into the SDK-owned asset source. The app's own assets and frameworks
// are independent inputs of Gradle and Xcode.
function bundleAssets(app, platform, host, destination) {
  const base = JSON.parse(read(path.join(host.directory, 'tauri.conf.json')));
  const custom = path.join(host.directory, 'tauri.' + platform + '.conf.json');
  const config = fs.existsSync(custom) ? JSON.parse(read(custom)) : {};
  const outputs = new Map();
  if (platform === 'android') outputs.set('tauri.conf.json', Buffer.from(JSON.stringify(base)));
  for (const [source, target] of Object.entries(config.bundle?.resources ?? {})) {
    const pattern = path.relative(app, source).replaceAll('\\', '/');
    relativeFile(pattern);
    const matches = fs.globSync(pattern, { cwd: app });
    if (!matches.length) throw Error('Missing bundle resource: ' + source);
    for (const match of matches) {
      const input = localFile(app, match.replaceAll('\\', '/'));
      const folder = fs.statSync(input).isDirectory();
      for (const child of folder ? projectFiles(input) : ['']) {
        const name = relativeFile(
          path.posix.join(target || (folder ? '' : path.basename(input)), child),
        );
        const content = fs.readFileSync(folder ? localFile(input, child) : input);
        if (outputs.has(name) && !outputs.get(name).equals(content))
          throw Error('Conflicting bundle resource: ' + name);
        outputs.set(name, content);
      }
    }
  }
  ensureDirectory(destination);
  for (const [name, bytes] of outputs) sourceFile(destination, name, bytes);
  for (const name of projectFiles(destination))
    if (!outputs.has(name)) fs.unlinkSync(localFile(destination, name));
}

function androidSync(app, host, generated, version) {
  const args = [
    'metadata',
    '--locked',
    '--format-version',
    '1',
    '--filter-platform',
    'aarch64-linux-android',
  ];
  const graph = JSON.parse(capture('cargo', args, { cwd: host.directory, timeout }));
  const direct = new Set(graph.resolve.nodes.find((n) => n.id === graph.resolve.root).dependencies);
  const settings = [],
    dependencies = [];
  for (const pkg of graph.packages.filter((p) => direct.has(p.id))) {
    const core = pkg.name === 'tauri';
    if (!core && !pkg.links?.startsWith('tauri-plugin-')) continue;
    const directory = path.join(
      path.dirname(pkg.manifest_path),
      core ? 'mobile/android' : 'android',
    );
    if (
      !fs.existsSync(path.join(directory, 'build.gradle.kts')) &&
      !fs.existsSync(path.join(directory, 'build.gradle'))
    )
      continue;
    const name = core ? 'tauri-android' : pkg.links;
    settings.push(
      "include ':" + name + "'",
      "project(':" +
        name +
        "').projectDir = new File(" +
        JSON.stringify(directory.replaceAll('\\', '/')).replaceAll('$', '\\$') +
        ')',
    );
    dependencies.push('  add("implementation", project(":' + name + '"))');
  }
  bundleAssets(app, 'android', host, path.join(generated, 'assets'));
  sourceFile(generated, 'tauri.settings.gradle', settings.join('\n') + '\n');
  sourceFile(
    generated,
    'app/tauri.build.gradle.kts',
    'dependencies {\n' + dependencies.join('\n') + '\n}\n',
  );
  const custom = path.join(host.directory, 'tauri.android.conf.json');
  const bundle = fs.existsSync(custom) ? JSON.parse(read(custom)).bundle?.android : {};
  const code =
    bundle?.versionCode ??
    version
      .split(/[+-]/)[0]
      .split('.')
      .reduce((n, v) => n * 1000 + Number(v), 0);
  if (!Number.isInteger(code) || code < 1 || code > 2100000000)
    throw Error('Invalid Android versionCode for ' + version);
  sourceFile(
    generated,
    'app/tauri.properties',
    'tauri.android.versionName=' + version + '\ntauri.android.versionCode=' + code + '\n',
  );
  writeDeviceAndroidLinks(
    generated,
    host.androidLinks,
    read(path.join(app, 'android', androidManifest)),
  );
}

function androidEnvironment(env, target, generated, id) {
  const { ndk } = androidTools();
  const prebuilt = path.join(ndk, 'toolchains/llvm/prebuilt');
  const system = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
  const bin = path.join(
    prebuilt,
    fs.readdirSync(prebuilt).find((d) => d.startsWith(system + '-')),
    'bin',
  );
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const clang = path.join(bin, 'clang' + suffix);
  const triple = target.rust.replaceAll('-', '_');
  const api = target.rust + '24';
  env['CARGO_TARGET_' + triple.toUpperCase() + '_LINKER'] = clang;
  const flags = 'CARGO_TARGET_' + triple.toUpperCase() + '_RUSTFLAGS';
  env[flags] =
    (env[flags] ?? '') + ' -C link-arg=--target=' + api + ' -C link-arg=-Wl,-z,max-page-size=16384';
  for (const [name, exe] of [
    ['CC', 'clang'],
    ['CXX', 'clang++'],
    ['AR', 'llvm-ar'],
    ['RANLIB', 'llvm-ranlib'],
  ])
    env[name + '_' + triple] = path.join(bin, exe + suffix);
  env['CFLAGS_' + triple] = '--target=' + api;
  env['CXXFLAGS_' + triple] = '--target=' + api;
  Object.assign(env, {
    ANDROID_NDK_ROOT: ndk,
    TAURI_ANDROID_PROJECT_PATH: generated,
    TAURI_ANDROID_PACKAGE_UNESCAPED: id,
    WRY_ANDROID_PACKAGE: id
      .split('.')
      .map((part) =>
        /^(?:as|break|class|continue|do|else|false|for|fun|if|in|interface|is|null|object|package|return|super|this|throw|true|try|typealias|typeof|val|var|when|while)$/.test(
          part,
        )
          ? String.fromCharCode(96) + part + String.fromCharCode(96)
          : part,
      )
      .join('.'),
    WRY_ANDROID_LIBRARY: 'urivf_tauri_runtime',
    WRY_ANDROID_KOTLIN_FILES_OUT_DIR: ensureDirectory(path.join(generated, 'kotlin')),
  });
}

function appleInputs(value, derived) {
  const { deviceUsage, windows = [], deepLinks } = value.config.targets.native;
  const services = new Set(windows.filter((w) => !w.owner).flatMap((w) => w.deviceServices ?? []));
  const purposes = Object.fromEntries(
    iosPurposes(services)
      .filter(([, active]) => active)
      .map(([feature, , key]) => [key, deviceUsage?.[feature] ?? null]),
  );
  capture('python3', [
    path.join(import.meta.dirname, 'merge-apple.py'),
    path.join(value.app, 'ios'),
    derived,
    JSON.stringify({
      purposes,
      links: services.has('deepLinks') ? deepLinkPluginConfig(deepLinks).mobile : [],
      nfc: services.has('nfc'),
    }),
  ]);
}

async function callback(value, platform, action, args, signal) {
  const { app } = value;
  if (!value.config.platforms?.includes(platform))
    throw Error('Platform is not selected: ' + platform);
  const [config, sdk, ...architectures] = args;
  const ios = platform === 'ios';
  const generated = ensureDirectory(path.join(app, '.urivf/mobile', platform));
  if (
    ios &&
    (!['iphoneos', 'iphonesimulator'].includes(sdk) || !/^(?:release|debug)$/i.test(config))
  )
    throw Error('Unknown Xcode platform or configuration');
  const derived = ios ? path.join(generated, sdk, config) : generated;
  // The scheme pre-action must produce signing inputs before Xcode plans the target.
  if (ios && action === 'sync') return appleInputs(value, derived);
  const project = inspectTauriBackend(value);
  const parent = process.env.URIVF_MOBILE_PARENT === app;
  let buildId = parent ? process.env.URIVF_MOBILE_BUILD_ID : undefined;
  if (!parent && action === 'build') {
    const frontend = await publishFrontend(
      value,
      'native',
      project,
      tauriFrontend(app),
      inspectTauriBackend,
      signal,
    );
    buildId = frontend.buildId;
  }
  const host = generateTauriHost(value, project, platform, buildId);
  await useCargoLock(project, host.directory, app, signal);
  if (action === 'sync' && platform === 'android')
    return androidSync(app, host, generated, value.version);
  if (action !== 'build') throw Error('Expected the mobile IDE sync or build action');
  if (!/^(?:release|debug)$/i.test(config))
    throw Error('Unknown IDE build configuration: ' + config);
  const release = config.toLowerCase() === 'release';
  const cache = cargoCache(app, 'tauri');
  const env = { ...process.env, CARGO_TARGET_DIR: cache };
  if (ios) {
    if (!architectures.length || architectures.some((a) => !['arm64', 'x86_64'].includes(a)))
      throw Error('Invalid Xcode architectures');
    appleInputs(value, derived);
    bundleAssets(app, 'ios', host, path.join(derived, 'assets'));
    // The SDK merges plugin contributions with the original app plists on every build.
    delete env.TAURI_IOS_PROJECT_PATH;
    delete env.TAURI_IOS_APP_NAME;
  } else if (!abiNames[sdk]) throw Error('Unsupported Android ABI: ' + sdk);
  // Gradle and Xcode both embed a release frontend unless a live dev session explicitly supplies a URL.
  const argsForCargo = [
    'build',
    '--locked',
    '--lib',
    ...(release ? ['--release'] : []),
    ...(env.URIVF_MOBILE_DEV ? [] : ['--features', 'custom-protocol']),
  ];
  if (parent && env.URIVF_MOBILE_CONFIG) env.TAURI_CONFIG = env.URIVF_MOBILE_CONFIG;
  const outputs = [];
  for (const arch of ios ? architectures : [abiNames[sdk]]) {
    const target = platformTarget(
      platform,
      ios
        ? (arch === 'x86_64' ? 'x64' : 'arm64') + (sdk === 'iphonesimulator' ? '-sim' : '')
        : arch,
    );
    if (!ios) androidEnvironment(env, target, generated, host.identifier);
    const foreground = project.crates.find((c) => c.feature === foregroundName);
    if (foreground && (ios ? host.applePlatformViews : host.androidPlatformViews)) {
      const supply = JSON.parse(read(path.join(foreground.directory, 'supply.json')));
      cleanSkiaOverrides(env);
      if (supply.targets[target.rust])
        Object.assign(
          env,
          await foregroundBuildEnv(
            supply,
            path.join(path.dirname(cache), 'skia-supply'),
            target.rust,
            signal,
          ),
        );
    }
    await runCargoBuild([...argsForCargo, '--target', target.rust], {
      cwd: host.directory,
      env,
      signal,
      timeout,
    });
    outputs.push(
      path.join(
        cache,
        target.rust,
        release ? 'release' : 'debug',
        'liburivf_tauri_runtime.' + (ios ? 'a' : 'so'),
      ),
    );
  }
  if (ios) {
    capture(
      'xcrun',
      ['lipo', '-create', ...outputs, '-output', path.join(derived, 'liburivf_tauri_runtime.a')],
      { timeout },
    );
  } else {
    writeDeviceAndroidLinks(
      generated,
      host.androidLinks,
      read(path.join(generated, androidManifest)),
    );
    const destination = ensureDirectory(path.join(generated, 'jni', config, sdk, sdk));
    fs.copyFileSync(outputs[0], path.join(destination, 'liburivf_tauri_runtime.so'));
  }
}

const [platform, action, ...args] = process.argv.slice(2);
const value = readApp(process.cwd());
try {
  await withSignals((signal) => {
    const go = () => callback(value, platform, action, args, signal);
    return process.env.URIVF_MOBILE_PARENT === value.app
      ? go()
      : withPublicationLock(value.app, () => withPublicationLock(hostPath(value.app), go));
  });
} catch (error) {
  console.error(error.output ?? '', error.message);
  process.exitCode = 1;
}
