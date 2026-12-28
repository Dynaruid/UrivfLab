// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { t as readTar } from 'tar';
import { capture } from './commands.mjs';
import { archiveIntegrity, currentArchiveIntegrity, legacyPackName } from './supply-archives.mjs';
import { backendCrates } from '@urivf/tooling-contracts/backend-supply';
import { applyAppSupplyVersions } from '@urivf/tooling-contracts/supply-versions';
import { defineConfig } from '@urivf/sdk/runtime/config';
import { featureNames, foregroundName } from '@urivf/tooling-contracts/feature-packages';
import { suppliedRenderers } from '@urivf/tooling-contracts/web-runtime';
import { rustPackages, supplyRust } from './rust-supply.mjs';
import { ensureDirectory, removeDirectory } from './publication.mjs';
import { buildStage } from './build-cache.mjs';

const names = {
  core: 'urivf-core-',
  sdk: 'urivf-sdk-',
  web: 'urivf-skia-web-',
  femtovg: 'urivf-femtovg-web-',
  graphite: 'urivf-graphite-web-',
  vite: 'urivf-vite-',
  cli: 'urivf-cli-',
  'tooling-contracts': 'urivf-tooling-contracts-',
};
// Supply names whose package name differs: the renderer packages, which an app installs only
// for the render profiles it declares.
const renderers = { web: 'skia-web', femtovg: 'femtovg-web', graphite: 'graphite-web' };
/** The supply names of the renderers an app's profiles draw with, and of those they do not. */
function rendererSupply(config) {
  const { ganesh, femtovg, graphite } = suppliedRenderers(config);
  const used = { web: ganesh, femtovg, graphite };
  return {
    required: Object.keys(names).filter((name) => !Object.hasOwn(renderers, name) || used[name]),
    excluded: Object.keys(renderers)
      .filter((name) => !used[name])
      .map((name) => '@urivf/' + renderers[name]),
  };
}
const rustNames = Object.keys(backendCrates);
const rustArchives = Object.fromEntries(rustNames.map((name) => [name, 'urivf-' + name + '-']));
const retired =
  /^(?:react-native(?:-|$)|@react-native\/|@lucid-softworks\/react-native|metro(?:-|$)|hermes-compiler$|@urivf\/(?:metro|static-aot|skia-(?:native|rn)|backend-(?:rust|wasm|tauri))$)/;
function installationLock(runner) {
  const modules = path.join(runner, 'node_modules'),
    file = path.join(modules, '.package-lock.json');
  const optionalStat = (file) => {
    try {
      return fs.lstatSync(file);
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  };
  const directory = optionalStat(modules),
    stat = optionalStat(file);
  if (
    directory &&
    (!directory.isDirectory() || directory.isSymbolicLink() || fs.realpathSync(modules) !== modules)
  )
    throw new Error('Runner node_modules symlink rejected');
  if (stat && (!stat.isFile() || stat.isSymbolicLink()))
    throw new Error('Runner hidden npm lock must be a plain file');
  return file;
}
function declaredArchives(supply, manifest) {
  const files = new Set();
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies'])
    for (const reference of Object.values(manifest[section] ?? {})) {
      if (
        typeof reference !== 'string' ||
        !reference.startsWith('file:.urivf/supply/') ||
        !reference.endsWith('.tgz')
      )
        continue;
      const file = path.join(supply, reference.slice('file:.urivf/supply/'.length));
      if (path.dirname(file) === supply) files.add(file);
    }
  return files;
}
function matchingArchives(files, prefix) {
  return files.filter(
    (file) =>
      file.startsWith(prefix) &&
      /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?\.tgz$/.test(file.slice(prefix.length)),
  );
}
function references(directory, required = Object.keys(names), fallback = {}) {
  directory = fs.realpathSync(directory);
  const archives = fs.readdirSync(directory);
  return Object.fromEntries(
    Object.entries({ ...names, ...rustArchives }).flatMap(([name, prefix]) => {
      if ((rustNames.includes(name) || Object.hasOwn(renderers, name)) && !required.includes(name))
        return [];
      const files = matchingArchives(archives, prefix);
      if (files.length > 1 || (!files.length && required.includes(name) && !fallback[name]))
        throw new Error(`Supply directory requires one ${prefix} archive`);
      return files.length
        ? [[name, 'file:' + path.join(directory, files[0])]]
        : fallback[name]
          ? [[name, fallback[name]]]
          : [];
    }),
  );
}
export function packageReferences(directory) {
  const result = references(directory);
  const files = fs.readdirSync(directory);
  for (const name of ['material', 'cupertino', 'localizations']) {
    const archives = matchingArchives(files, 'urivf-' + name + '-');
    if (archives.length > 1) throw new Error('Ambiguous optional package archives: ' + name);
    if (archives.length === 1) result[name] = 'file:' + path.resolve(directory, archives[0]);
  }
  return result;
}
function archiveManifest(archive, name) {
  const chunks = [];
  readTar({
    file: archive,
    sync: true,
    strict: true,
    filter: (file) => file === 'package/package.json',
    onReadEntry(entry) {
      entry.on('data', (chunk) => chunks.push(chunk));
    },
  });
  const manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (manifest.name !== name) throw new Error('Unexpected package name in ' + archive);
  return manifest;
}
/** Copy explicitly supplied archives into the consuming app before installation. */
export function supplyRunner({ app, packages, reuseCurrent = false }) {
  const start = performance.now();
  app = fs.realpathSync(app);
  const runner = app,
    file = path.join(runner, 'package.json');
  if (fs.realpathSync(runner) !== runner) throw new Error('Runner symlink rejected');
  const hiddenLock = installationLock(runner),
    installedLock = fs.existsSync(hiddenLock) ? fs.readFileSync(hiddenLock) : null;
  const originalManifest = fs.readFileSync(file),
    manifest = JSON.parse(originalManifest),
    fallback = {};
  const config = defineConfig(manifest.urivf);
  const selectedRust = rustPackages(config.targets);
  const render = rendererSupply(config);
  const supply = ensureDirectory(path.join(app, '.urivf', 'supply'));
  const previousArchives = declaredArchives(supply, manifest);
  const lockFile = path.join(runner, 'package-lock.json'),
    originalLock = fs.existsSync(lockFile) ? fs.readFileSync(lockFile) : null;
  const lock = originalLock ? JSON.parse(originalLock) : undefined;
  if (reuseCurrent) {
    for (const name of [...render.required, ...selectedRust]) {
      const packageName = '@urivf/' + (renderers[name] ?? name),
        reference = manifest.dependencies?.[packageName] ?? manifest.devDependencies?.[packageName];
      if (currentArchiveIntegrity(app, packageName, reference, lock))
        fallback[name] = 'file:' + path.resolve(app, reference.slice(5));
    }
  }
  const refs = references(packages, [...render.required, ...selectedRust], fallback);
  const inputs = {
    '@urivf/core': refs.core,
    '@urivf/sdk': refs.sdk,
    ...(refs.web ? { '@urivf/skia-web': refs.web } : {}),
    ...(refs.femtovg ? { '@urivf/femtovg-web': refs.femtovg } : {}),
    ...(refs.graphite ? { '@urivf/graphite-web': refs.graphite } : {}),
    '@urivf/vite': refs.vite,
    '@urivf/cli': refs.cli,
    '@urivf/tooling-contracts': refs['tooling-contracts'],
    ...Object.fromEntries(selectedRust.map((name) => ['@urivf/' + name, refs[name]])),
  };
  const declared = { ...manifest.devDependencies, ...manifest.dependencies };
  const required = new Set(featureNames(config));
  const pending = new Set([
    ...required,
    ...Object.keys(declared).filter(
      (name) =>
        (name.startsWith('@urivf/') || declared[name]?.startsWith('file:.urivf/supply/')) &&
        name !== foregroundName &&
        !render.excluded.includes(name) &&
        !rustNames.includes(name.slice('@urivf/'.length)),
    ),
  ]);
  const archives = fs.readdirSync(packages);
  for (const name of pending) {
    if (Object.hasOwn(inputs, name) || retired.test(name)) continue;
    const prefix = name.replace(/^@/, '').replace('/', '-') + '-';
    const matches = matchingArchives(archives, prefix);
    const existing = declared[name];
    if (matches.length > 1) throw new Error('Ambiguous feature package archives: ' + name);
    if (matches.length) inputs[name] = 'file:' + path.resolve(packages, matches[0]);
    else if (existing?.startsWith('file:.urivf/supply/')) {
      if (!currentArchiveIntegrity(app, name, existing, lock))
        throw new Error('Missing or changed feature archive: ' + name);
      inputs[name] = 'file:' + path.resolve(app, existing.slice(5));
    } else if (!existing && required.has(name))
      throw new Error('Declare or supply feature package ' + name);
    if (!inputs[name]) continue;
    const metadata = archiveManifest(inputs[name].slice(5), name);
    // Resolve local feature dependencies using npm metadata, including unpublished TS libraries.
    // npm resolves dependencies for which this supply has no archive.
    for (const dependency of Object.keys({
      ...metadata.peerDependencies,
      ...metadata.dependencies,
    }))
      if (
        !metadata.peerDependenciesMeta?.[dependency]?.optional ||
        metadata.dependencies?.[dependency]
      )
        pending.add(dependency);
  }
  const removed = [];
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const name of Object.keys(manifest[section] ?? {})) {
      if (
        !retired.test(name) &&
        !render.excluded.includes(name) &&
        !(name === foregroundName && !inputs[name] && !config.packages?.includes(name)) &&
        !(rustNames.some((rust) => name === '@urivf/' + rust) && !inputs[name]) &&
        !((name === '@tauri-apps/cli' || name === '@tauri-apps/api') && !config.targets.native)
      )
        continue;
      delete manifest[section][name];
      removed.push(name);
    }
  }
  applyAppSupplyVersions(manifest, Boolean(config.targets.native));
  let committed = false;
  let lockUpdated = false;
  let extracts = 0;
  const rust = {};
  const integrities = new Map();
  const replaced = new Map();
  const stage = fs.mkdtempSync(path.join(supply, '.supply-'));
  try {
    for (const [name, reference] of Object.entries(inputs)) {
      if (!reference.startsWith('file:'))
        throw new Error('Supply archives require explicit local files');
      const source = fs.realpathSync(reference.slice(5));
      const bytes = fs.readFileSync(source);
      integrities.set(name, archiveIntegrity(bytes));
      const archiveName = legacyPackName(path.basename(source), bytes) ?? path.basename(source);
      if (!archiveName.endsWith('.tgz')) throw new Error('Supply requires .tgz archives');
      const destination = path.join(supply, archiveName);
      const stat = fs.lstatSync(destination, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) throw new Error('Owned supply archive must be a plain file');
      if (source !== destination && (!stat || !fs.readFileSync(destination).equals(bytes))) {
        if (stat && !previousArchives.has(destination))
          throw new Error('Supply archive already exists: ' + destination);
        const backup = stat ? path.join(stage, archiveName) : null;
        if (backup) fs.copyFileSync(destination, backup);
        const temporary = path.join(stage, 'incoming');
        fs.writeFileSync(temporary, bytes);
        fs.renameSync(temporary, destination);
        replaced.set(destination, backup);
      }
      const section = [
        '@urivf/cli',
        '@urivf/vite',
        '@urivf/tooling-contracts',
        '@urivf/widget-test',
      ].includes(name)
        ? 'devDependencies'
        : 'dependencies';
      manifest[section] ??= {};
      for (const other of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        if (other !== section && manifest[other]) delete manifest[other][name];
      }
      manifest[section][name] = 'file:' + path.relative(runner, destination).replaceAll('\\', '/');
      if (selectedRust.includes(name.slice('@urivf/'.length)))
        rust[name.slice('@urivf/'.length)] = destination;
    }
    const updatedManifest = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    if (!updatedManifest.equals(originalManifest)) fs.writeFileSync(file, updatedManifest);
    const declared = lock?.packages?.[''];
    const matchesLock = (name) => {
      const record = lock?.packages?.['node_modules/' + name];
      const reference = manifest.dependencies?.[name] ?? manifest.devDependencies?.[name];
      return (
        record?.resolved === reference &&
        record.integrity?.split(/\s+/).includes(integrities.get(name))
      );
    };
    const needsResolution =
      !declared ||
      declared.name !== manifest.name ||
      declared.version !== manifest.version ||
      ['dependencies', 'devDependencies', 'optionalDependencies'].some(
        (section) => !isDeepStrictEqual(declared[section] ?? {}, manifest[section] ?? {}),
      ) ||
      Object.keys(inputs).some((name) => !matchesLock(name));
    if (needsResolution && lock?.packages) {
      for (const name of Object.keys(inputs))
        if (!matchesLock(name)) delete lock.packages['node_modules/' + name];
      for (const name of removed) delete lock.packages['node_modules/' + name];
      fs.writeFileSync(lockFile, JSON.stringify(lock, null, 2) + '\n');
    }
    if (needsResolution) {
      lockUpdated = true;
      const args = [
        'install',
        '--package-lock-only',
        '--workspaces=false',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
      ];
      capture(
        process.platform === 'win32' ? 'cmd.exe' : 'npm',
        process.platform === 'win32' ? ['/d', '/c', 'npm.cmd', ...args] : args,
        { cwd: runner, timeout: 1_200_000 },
      );
    }
    ({ extracts } = supplyRust(app, selectedRust, rust));
    committed = true;
  } finally {
    try {
      if (!committed) {
        for (const [destination, backup] of replaced) {
          if (backup) fs.renameSync(backup, destination);
          else fs.unlinkSync(destination);
        }
        fs.writeFileSync(file, originalManifest);
        if (originalLock !== null) fs.writeFileSync(lockFile, originalLock);
        else if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile);
      }
      // npm can rewrite its hidden installation lock during a lock-only update,
      // even though the installed package bytes still belong to the old archives.
      // Preserve installed identities for equal-version replacements.
      if (lockUpdated) {
        installationLock(runner);
        if (installedLock !== null) fs.writeFileSync(hiddenLock, installedLock);
        else if (fs.existsSync(hiddenLock)) fs.unlinkSync(hiddenLock);
      }
    } finally {
      removeDirectory(stage, supply);
      if (committed) {
        const current = declaredArchives(supply, manifest);
        for (const entry of fs.readdirSync(supply, { withFileTypes: true })) {
          const archive = path.join(supply, entry.name);
          if (!entry.isFile() || current.has(archive)) continue;
          if (
            previousArchives.has(archive) ||
            (/-[a-f0-9]{64}\.tgz$/.test(entry.name) &&
              legacyPackName(entry.name, fs.readFileSync(archive)))
          )
            fs.unlinkSync(archive);
        }
      }
    }
  }
  buildStage('sdk-supply', start, {
    npmLockUpdates: lockUpdated ? 1 : 0,
    rustExtractions: extracts,
    reason: lockUpdated ? 'new supply or npm lock inputs' : 'current npm lock verified',
  });
  return { runner, packages: Object.keys(inputs) };
}
