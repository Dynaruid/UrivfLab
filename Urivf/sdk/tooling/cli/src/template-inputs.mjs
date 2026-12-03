// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { ensureDirectory, removeDirectory } from './publication.mjs';

export function createFromTemplate(destination, populate) {
  const target = path.resolve(destination);
  const existing = fs.lstatSync(target, { throwIfNoEntry: false });
  if (
    existing &&
    (!existing.isDirectory() || existing.isSymbolicLink() || fs.readdirSync(target).length)
  )
    throw new Error('Destination must be an empty ordinary directory');
  const parent = ensureDirectory(path.dirname(target));
  const stage = fs.mkdtempSync(path.join(parent, '.urivf-create-'));
  try {
    populate(stage);
    if (existing) fs.rmdirSync(target);
    try {
      fs.renameSync(stage, target);
    } catch (error) {
      if (existing && !fs.existsSync(target)) fs.mkdirSync(target);
      throw error;
    }
    return target;
  } finally {
    removeDirectory(stage, parent);
  }
}

// Keep template copying and SDK identity aligned with templates/.npmignore.
// IDEs may import template Gradle projects even when no app is being built.
const generated = new Set([
  '.gradle',
  '.kotlin',
  '.urivf',
  '.cache',
  '.metro-cache',
  '.cxx',
  '.vs',
  'node_modules',
  'build',
  'dist',
  'x64',
  'obj',
  'bin',
  'DerivedData',
]);
export function isTemplateInput(relative) {
  return !relative.split(/[\\/]/).some((part) => generated.has(part) || part === '.npmignore');
}
