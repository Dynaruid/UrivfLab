// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// TypeScript entries are relative to src/. Non-TS exports use standard npm syntax.
export function readPublicExports(directory) {
  const file = path.join(directory, 'public-entries.json');
  if (!fs.existsSync(file)) return;
  const catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
  const entries = new Map();
  const relative = (name) =>
    typeof name === 'string' &&
    !/[\\:*?#%]/.test(name) &&
    name
      .split('/')
      .every(
        (part) => part && part !== '.' && part !== '..' && part.toLowerCase() !== 'node_modules',
      );
  function add(key, target) {
    if ((key !== '.' && !(key.startsWith('./') && relative(key.slice(2)))) || entries.has(key))
      throw Error(file + ': invalid or duplicate export ' + key);
    entries.set(key, target);
  }
  function addModule(source, alias) {
    if (
      !relative(source) ||
      !/\.tsx?$/.test(source) ||
      source.endsWith('.d.ts') ||
      !fs.statSync(path.join(directory, 'src', source), { throwIfNoEntry: false })?.isFile()
    )
      throw Error(file + ': missing or invalid TS source ' + source);
    const module = source.replace(/\.tsx?$/, '');
    add(alias ?? './' + module, './dist/' + module + '.js');
  }
  for (const item of catalog.modules) {
    if (typeof item === 'string') addModule(item);
    else for (const [alias, source] of Object.entries(item)) addModule(source, alias);
  }
  for (const [key, target] of Object.entries(catalog.exports ?? {})) add(key, target);
  return Object.fromEntries(entries);
}

export function verifyPublicOutput(exports, dist) {
  for (const [key, target] of Object.entries(exports ?? {})) {
    if (typeof target !== 'string' || !target.startsWith('./dist/') || !target.endsWith('.js'))
      continue;
    const js = path.join(dist, target.slice('./dist/'.length));
    if (!fs.existsSync(js) || !fs.existsSync(js.slice(0, -3) + '.d.ts'))
      throw Error('Missing emitted module or declaration for ' + key + ': ' + js);
  }
}

export function writePackageExports(directory, exports) {
  const file = path.join(directory, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (JSON.stringify(manifest.exports) === JSON.stringify(exports)) return;
  const temporary = path.join(directory, '.package-' + randomUUID() + '.json');
  try {
    manifest.exports = exports;
    fs.writeFileSync(temporary, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
