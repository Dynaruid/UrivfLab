// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { capture } from '../sdk/tooling/cli/src/commands.mjs';
import {
  withPublicationLock,
  removeDirectory,
  withSignals,
} from '../sdk/tooling/cli/src/publication.mjs';
import {
  readFemtovgRuntime,
  readGraphiteRuntime,
  readWebRuntime,
  suppliedRenderers,
} from '../sdk/tooling/contracts/src/web-runtime.mjs';
import { verifyPackageSourceInputs } from './package-source-inputs.mjs';
import { checkRustPackages } from './build-supply.mjs';
import { backendCrates } from '../sdk/tooling/contracts/src/backend-supply.mjs';
import { featureNames, foregroundName } from '../sdk/tooling/contracts/src/feature-packages.mjs';
import { rustPackages } from '../sdk/tooling/cli/src/rust-supply.mjs';
import { canonicalPath, sha256 } from '../sdk/tooling/contracts/src/node-files.mjs';
import { currentArchiveIntegrity } from '../sdk/tooling/cli/src/supply-archives.mjs';
import {
  buildStage,
  fingerprint,
  readBuildState,
  writeBuildState,
} from '../sdk/tooling/cli/src/build-cache.mjs';
import { buildSdk } from './build-sdk.mjs';
import { buildGraphiteRuntime } from './build-graphite.mjs';
import { bindingParserCurrent, sdkBindings } from './build-bindings.mjs';
import { withSdkLock, workspaceRoot as root } from './sdk-lock.mjs';
import {
  workspaceBindings,
  workspaceDependencies,
  workspacePackages,
} from './workspace-packages.mjs';

const featureWorkspaces = [...workspacePackages]
  .filter(([, pkg]) => pkg.manifest.urivf?.schema === 'urivf.package/v1')
  .map(([name]) => name);
const fullName = (name) => (featureWorkspaces.includes(name) ? name : '@urivf/' + name);
const supply = [
  'core',
  'sdk',
  'skia-web',
  'femtovg-web',
  'graphite-web',
  'widget-test',
  ...featureWorkspaces,
  'vite',
  'cli',
  'tooling-contracts',
  ...Object.keys(backendCrates),
];
/** Supply leaves these out of an app that does not declare them. */
const optional = ['widget-test'];
const args = process.argv.slice(2);

function pack(directory, names = supply) {
  const started = performance.now();
  if (!names.length) {
    buildStage('sdk-pack', started, {
      calls: 0,
      packages: [],
      reason: 'current archives verified',
    });
    return;
  }
  fs.mkdirSync(directory, { recursive: true });
  const args = [
    'pack',
    ...names.flatMap((name) => ['--workspace', fullName(name)]),
    '--pack-destination',
    directory,
    '--ignore-scripts',
    '--json',
  ];
  if (process.env.npm_execpath)
    capture(process.execPath, [process.env.npm_execpath, ...args], {
      cwd: root,
      timeout: 1_200_000,
    });
  else
    capture(
      process.platform === 'win32' ? 'cmd.exe' : 'npm',
      process.platform === 'win32' ? ['/d', '/c', 'npm.cmd', ...args] : args,
      { cwd: root, timeout: 1_200_000 },
    );
  buildStage('sdk-pack', started, {
    calls: 1,
    packages: names,
    reason: 'archive inputs or current archive changed',
  });
}

/** The renderer packages among the supply names, by the renderer each draws with. */
const rendererNames = {
  'skia-web': 'ganesh',
  'femtovg-web': 'femtovg',
  'graphite-web': 'graphite',
};

/** Checks what the SDK build wrote. That build leaves Graphite alone, so it is built here. */
async function verifySource(names, signal) {
  if (!bindingParserCurrent())
    throw new Error('Run npm run build:sdk to build the Rust binding parser');
  sdkBindings(true);
  // Only the runtimes the packed renderers ship: a femtovg-only app needs no CanvasKit.
  if (names.includes('skia-web')) readWebRuntime(root);
  if (names.includes('femtovg-web')) readFemtovgRuntime(root);
  checkRustPackages();
  for (const name of names.filter((name) => !Object.hasOwn(backendCrates, name))) {
    const workspace = workspacePackages.get(fullName(name));
    workspaceBindings(workspace, true);
    verifyPackageSourceInputs(workspace.directory);
  }
  // Compiling Skia takes minutes, so everything else is known to be current first.
  if (names.includes('graphite-web')) {
    await buildGraphiteRuntime(signal);
    readGraphiteRuntime(root);
  }
}

const generated = new Set([
  '.git',
  '.urivf',
  '.cache',
  '.gradle',
  '.kotlin',
  '.metro-cache',
  '.cxx',
  '.vs',
  'node_modules',
  'DerivedData',
]);
function archiveInput(name) {
  const { directory } = workspacePackages.get(fullName(name));
  const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  const positives = metadata.files.filter((file) => !file.startsWith('!'));
  const negatives = metadata.files
    .filter((file) => file.startsWith('!'))
    .map((file) => file.slice(1));
  const inputs = new Map();
  function visit(file) {
    const full = path.join(directory, file);
    const stat = fs.lstatSync(full, { throwIfNoEntry: false });
    if (
      !stat ||
      stat.isSymbolicLink() ||
      negatives.some((rule) => path.posix.matchesGlob(file, rule))
    )
      return;
    if (stat.isFile()) inputs.set(file, sha256(full));
    else if (stat.isDirectory())
      for (const entry of fs.readdirSync(full))
        if (!generated.has(entry)) visit(path.posix.join(file, entry));
  }
  for (const entry of [
    'package.json',
    '.npmignore',
    '.gitignore',
    ...positives,
    ...(metadata.main ? [metadata.main] : []),
    ...Object.values(
      typeof metadata.bin === 'string' ? { bin: metadata.bin } : (metadata.bin ?? {}),
    ),
    ...fs
      .readdirSync(directory)
      .filter((file) => /^(?:readme|licen[cs]e|copying|notice)(?:[._-]|$)/i.test(file)),
  ]) {
    const file = entry.replace(/^\.\//, '');
    const glob = file.split(/[?*[{]/, 1)[0];
    // Include all files under a glob's literal prefix. Matching extra files
    // causes another pack and cannot hide a file npm would include.
    visit(glob === file ? file : path.posix.dirname(glob));
  }
  return fingerprint([
    process.version,
    process.env.npm_config_user_agent,
    sha256(import.meta.filename),
    [...inputs].sort(([a], [b]) => a.localeCompare(b)),
  ]);
}

function currentArchive(app, manifest, name, lock) {
  const pkg = fullName(name);
  return currentArchiveIntegrity(
    app,
    pkg,
    manifest.dependencies?.[pkg] ?? manifest.devDependencies?.[pkg],
    lock,
  );
}

/** Supplies the workspace packages to an app. `build` brings the SDK up to date first. */
export function prepareSample(app, { build = false, install, signal } = {}) {
  app = canonicalPath(fs.realpathSync(app));
  return withSdkLock(async () => {
    if (build) await buildSdk(signal);
    // Both tooling modules load the SDK config validator from the current dist.
    const [{ readApp }, { supplyRunner }] = await Promise.all([
      import('../sdk/tooling/vite/src/runner.mjs'),
      import('../sdk/tooling/cli/src/supply-runner.mjs'),
    ]);
    return withPublicationLock(app, async () => {
      const manifestPath = path.join(app, 'package.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const { config } = readApp(app);
      const features = workspaceDependencies([
        ...featureNames(config),
        ...featureWorkspaces.filter(
          (name) => manifest.dependencies?.[name] && name !== foregroundName,
        ),
      ]);
      const selected = new Set([...rustPackages(config.targets), ...features]);
      const renderers = suppliedRenderers(config);
      const declared = { ...manifest.devDependencies, ...manifest.dependencies };
      // Only what supply takes: an archive it leaves out has no record to be current against,
      // and would be packed again by every build.
      const names = supply.filter((name) =>
        Object.hasOwn(backendCrates, name) || featureWorkspaces.includes(name)
          ? selected.has(name)
          : Object.hasOwn(rendererNames, name)
            ? renderers[rendererNames[name]]
            : !optional.includes(name) || Object.hasOwn(declared, fullName(name)),
      );
      if (!build) await verifySource(names, signal);
      // Skia compiles only for an app that lists its profile, once the config is known to be valid.
      else if (renderers.graphite) await buildGraphiteRuntime(signal);
      const state = path.join(app, '.urivf', 'sdk-archive-inputs.json');
      const previous = readBuildState(state);
      const lockPath = path.join(app, 'package-lock.json');
      const lock = readBuildState(lockPath);
      const keys = Object.fromEntries(names.map((name) => [name, archiveInput(name)]));
      const changed = names.filter(
        (name) =>
          !previous?.[name]?.integrity ||
          keys[name] !== previous[name].key ||
          currentArchive(app, manifest, name, lock) !== previous[name].integrity,
      );
      const cache = path.join(root, 'Urivf/.cache');
      fs.mkdirSync(cache, { recursive: true });
      const temporary = fs.realpathSync(fs.mkdtempSync(path.join(cache, 'packages-')));
      try {
        pack(temporary, changed);
        for (const name of changed)
          if (archiveInput(name) !== keys[name])
            throw Error('SDK package changed while packing: ' + name);
        signal?.throwIfAborted();
        supplyRunner({ app, packages: temporary, reuseCurrent: true });
        const supplied = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const suppliedLock = readBuildState(lockPath);
        writeBuildState(
          state,
          Object.fromEntries(
            names.map((name) => [
              name,
              { key: keys[name], integrity: currentArchive(app, supplied, name, suppliedLock) },
            ]),
          ),
        );
      } finally {
        removeDirectory(temporary, path.dirname(temporary));
      }
      await install?.();
    });
  });
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.join(import.meta.dirname, 'prepare-sample.mjs')
) {
  if (args[0] === '--packages' && args.length === 2) {
    const directory = path.resolve(args[1]);
    await withSignals((signal) =>
      withSdkLock(async () => {
        await verifySource(supply, signal);
        pack(directory);
      }),
    );
    console.log(directory);
  } else if (!args.length || (args[0] === '--app' && args.length === 2)) {
    const app = args[1] ?? path.join(root, 'sample/urivf-testbed-app-3');
    await withSignals((signal) => prepareSample(app, { signal }));
  } else {
    throw new Error(
      'Use npm run prepare:sample -- --app <app> or npm run pack:sdk -- <archive-directory>',
    );
  }
}
