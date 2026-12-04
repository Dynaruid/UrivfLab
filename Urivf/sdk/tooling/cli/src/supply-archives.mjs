// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const archiveIntegrity = (bytes) =>
  'sha512-' + createHash('sha512').update(bytes).digest('base64');

// Older supplies appended the content digest to the npm pack filename.
export function legacyPackName(filename, bytes) {
  if (!/-[a-f0-9]{64}\.tgz$/.test(filename)) return;
  const suffix = '-' + createHash('sha256').update(bytes).digest('hex') + '.tgz';
  if (filename.endsWith(suffix)) return filename.slice(0, -suffix.length) + '.tgz';
}

export function currentArchiveIntegrity(app, name, reference, lock) {
  if (!reference?.startsWith('file:') || !reference.endsWith('.tgz')) return;
  const archive = path.resolve(app, reference.slice(5));
  if (
    path.dirname(archive) !== path.join(app, '.urivf', 'supply') ||
    !fs.lstatSync(archive, { throwIfNoEntry: false })?.isFile() ||
    fs.realpathSync(archive) !== archive
  )
    return;
  const bytes = fs.readFileSync(archive);
  const integrity = archiveIntegrity(bytes);
  const record = lock?.packages?.['node_modules/' + name];
  if (record?.resolved === reference && record.integrity?.split(/\s+/).includes(integrity))
    return integrity;
  if (legacyPackName(path.basename(archive), bytes)) return integrity;
}
