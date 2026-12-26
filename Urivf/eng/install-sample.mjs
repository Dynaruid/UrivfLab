// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { t as readTar } from 'tar';
import { backendCrates } from '../sdk/tooling/contracts/src/backend-supply.mjs';
import { assertInstalledSupply } from '../sdk/tooling/contracts/src/installed-supply.cjs';
import {
  fileTree,
  localFile,
  relativeFile,
  sha256,
} from '../sdk/tooling/contracts/src/node-files.mjs';
import {
  buildStage,
  readBuildState,
  writeBuildState,
} from '../sdk/tooling/cli/src/build-cache.mjs';
import {
  ensureDirectory,
  ownedDirectory,
  removeDirectory,
} from '../sdk/tooling/cli/src/publication.mjs';

function currentInstall(app, expected, installed) {
  const read = (name) => JSON.parse(fs.readFileSync(localFile(app, name), 'utf8'));
  try {
    if (!expected?.packages?.[''] || expected.lockfileVersion !== installed?.lockfileVersion)
      return false;
    for (const [name, record] of Object.entries(expected.packages))
      if (name && !record.optional && !installed.packages[name]) return false;
    for (const [name, record] of Object.entries(installed.packages)) {
      if (
        !name.startsWith('node_modules/') ||
        record.link ||
        (record.os && !record.os.includes(process.platform)) ||
        (record.cpu && !record.cpu.includes(process.arch)) ||
        !isDeepStrictEqual(record, expected.packages[name]) ||
        read(name + '/package.json').version !== record.version
      )
        return false;
    }
    assertInstalledSupply(app);
    return true;
  } catch {
    return false;
  }
}

function archiveInventory(archive) {
  const files = [];
  const seen = new Set();
  readTar({
    file: archive,
    sync: true,
    strict: true,
    onReadEntry(entry) {
      if (!entry.path.startsWith('package/') || entry.type !== 'File')
        throw Error('Unexpected SDK archive entry: ' + entry.path);
      const name = relativeFile(entry.path.slice('package/'.length));
      if (seen.has(name.toLowerCase())) throw Error('Duplicate SDK archive entry: ' + name);
      seen.add(name.toLowerCase());
      const hash = createHash('sha256');
      entry.on('data', (chunk) => hash.update(chunk));
      entry.on('end', () => files.push([name, entry.size, hash.digest('hex')]));
      entry.resume();
    },
  });
  if (!files.some(([name]) => name === 'package.json'))
    throw Error('SDK archive has no package.json');
  return files;
}

function suppliedFiles(app, previous) {
  const manifest = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
  return Object.fromEntries(
    Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })
      .filter(
        ([name, spec]) =>
          (/^@urivf\/[a-z0-9-]+$/.test(name) || manifest.urivf?.packages?.includes(name)) &&
          typeof spec === 'string' &&
          spec.startsWith('file:.urivf/supply/') &&
          spec.endsWith('.tgz'),
      )
      .map(([name, spec]) => {
        const archive = localFile(app, spec.slice(5));
        const hash = sha256(archive);
        const cached = previous?.[name];
        return [
          name,
          cached?.spec === spec && cached.hash === hash
            ? cached
            : { spec, hash, files: archiveInventory(archive) },
        ];
      }),
  );
}

function damagedPackages(app, supply) {
  return Object.entries(supply)
    .filter(([name, { files }]) => {
      try {
        const root = localFile(app, 'node_modules/' + name);
        const intact = files.every(([relative, bytes, hash]) => {
          const file = path.join(root, relative);
          const info = fs.lstatSync(file, { throwIfNoEntry: false });
          return info?.isFile() && info.size === bytes && sha256(file) === hash;
        });
        if (!intact) return true;
        // The Rust SDK rejects any files added to dist, including IDE-generated caches.
        return (
          Object.hasOwn(backendCrates, name.slice('@urivf/'.length)) &&
          fileTree(localFile(root, 'dist')).length !==
            files.filter(([relative]) => relative.startsWith('dist/')).length
        );
      } catch {
        return true;
      }
    })
    .map(([name]) => name);
}

/** Call with the app's supply and installation lock held. */
export async function installSample(app, npm) {
  const start = performance.now();
  const state = path.join(app, '.urivf', 'sdk-installation.json');
  const supply = suppliedFiles(app, readBuildState(state));
  const readLock = (relative) =>
    fs.existsSync(path.join(app, relative)) ? readBuildState(localFile(app, relative)) : undefined;
  const expected = readLock('package-lock.json');
  const hidden = readLock('node_modules/.package-lock.json');
  const current = currentInstall(app, expected, hidden);
  // npm reinstalls changed archives from the public lock. Check unchanged
  // packages for damage even when an unrelated dependency also changed.
  const unchanged = Object.fromEntries(
    Object.entries(supply).filter(([name, { spec }]) => {
      const record = hidden?.packages?.['node_modules/' + name];
      return (
        record?.resolved?.startsWith('file:') &&
        record.integrity === expected?.packages?.['node_modules/' + name]?.integrity &&
        path.resolve(app, spec.slice(5)) === path.resolve(app, record.resolved.slice(5))
      );
    }),
  );
  const repairs = damagedPackages(app, unchanged);
  // npm can retain removed SDK archives as extraneous when supply updates the lock first.
  const removed = Object.entries(hidden?.packages ?? {})
    .filter(
      ([key, record]) =>
        /^node_modules\/@urivf\/[a-z0-9-]+$/.test(key) &&
        record.resolved?.startsWith('file:.urivf/supply/') &&
        expected?.packages &&
        !Object.hasOwn(expected.packages, key),
    )
    .map(([key]) => key.slice('node_modules/'.length));
  // Moving a package makes npm distrust its receipt of the installation and read the
  // updated lock in its place, so npm would keep the old files of changed archives.
  const replaced =
    repairs.length || removed.length
      ? Object.keys(supply).filter((name) => !Object.hasOwn(unchanged, name))
      : [];
  let calls = 0;
  let stage;
  const moved = [];
  try {
    if (repairs.length || removed.length) {
      const parent = ensureDirectory(path.join(app, '.urivf'));
      stage = fs.mkdtempSync(path.join(parent, '.npm-repair-'));
      for (const name of [...repairs, ...removed, ...replaced]) {
        const packageDir = path.join(app, 'node_modules', name);
        if (!fs.lstatSync(packageDir, { throwIfNoEntry: false })) continue;
        ownedDirectory(packageDir);
        const backup = path.join(stage, name.slice('@urivf/'.length));
        fs.renameSync(packageDir, backup);
        moved.push({ packageDir, backup });
      }
    }
    if (!current || repairs.length || removed.length) {
      calls++;
      await npm(['install', '--workspaces=false', '--include=dev', '--no-audit', '--no-fund'], app);
    }
    assertInstalledSupply(app);
    const damaged = current && !repairs.length ? [] : damagedPackages(app, supply);
    if (damaged.length)
      throw Error(
        'SDK installation files differ from the supplied archives: ' + damaged.join(', '),
      );
    writeBuildState(state, supply);
  } catch (error) {
    for (const { packageDir, backup } of moved) {
      if (fs.existsSync(packageDir)) removeDirectory(packageDir, path.dirname(packageDir));
      fs.renameSync(backup, packageDir);
    }
    throw error;
  } finally {
    if (stage) removeDirectory(stage, path.join(app, '.urivf'));
  }
  buildStage('npm-install', start, {
    calls,
    repaired: repairs,
    removed,
    reason: repairs.length
      ? 'installed SDK files differed from archives'
      : current
        ? 'verified npm installation reused'
        : 'npm dependencies or supply changed',
  });
}
