// SPDX-License-Identifier: BSD-3-Clause
// Windows opens a folder under any case of its drive letter and names, and a shell keeps the case
// it was given. A build must come out the same from each: its paths go into Cargo, Gradle and
// the cache keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalPath } from '@urivf/tooling-contracts/node-files';

const skip = process.platform !== 'win32';
const root = fs.realpathSync.native(path.resolve(import.meta.dirname, '../..'));
/** `file` with the case of every letter turned, the drive letter too. */
const respelled = (file) =>
  file.replace(/[a-z]/gi, (letter) =>
    letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase(),
  );
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'urivf-case-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function node(cwd, args) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 120_000 });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test('a path is read in the spelling of the file system', { skip }, (t) => {
  const directory = fixture(t);
  assert.notEqual(respelled(directory), directory);
  assert.equal(canonicalPath(respelled(directory)), directory);
  assert.equal(canonicalPath(directory), directory);
  // Nothing spells a path that does not exist: it stays as given.
  const missing = path.join(respelled(directory), 'missing');
  assert.equal(canonicalPath(missing), missing);
});

test('a path through a link stays the path given', { skip }, (t) => {
  const directory = fixture(t);
  fs.mkdirSync(path.join(directory, 'target'));
  fs.symlinkSync(path.join(directory, 'target'), path.join(directory, 'link'), 'junction');
  assert.equal(canonicalPath(path.join(directory, 'link')), path.join(directory, 'link'));
});

test('the workspace build paths do not follow the spelling of the shell', { skip }, () => {
  const script =
    "const { workspaceRoot } = await import('./Urivf/eng/sdk-lock.mjs');" +
    "const { cargoTarget } = await import('./Urivf/eng/rust-wasm.mjs');" +
    'console.log(JSON.stringify([process.cwd(), workspaceRoot, cargoTarget]));';
  const [cwd, workspace, cargo] = JSON.parse(
    node(respelled(root), ['--input-type=module', '-e', script]),
  );
  assert.equal(cwd, respelled(root));
  assert.equal(workspace, root);
  assert.equal(cargo, path.join(root, 'Urivf/platform/.cache/cargo'));
});

test('the command runs from the folder as the file system spells it', { skip }, (t) => {
  const directory = fixture(t);
  // Node tells a module by the case of its extension, so the name of the file stays.
  const command = path.join(respelled(path.join(root, 'Urivf/sdk/tooling/cli/src')), 'main.mjs');
  assert.equal(
    node(respelled(directory), [command, 'create-package', 'made']),
    path.join(directory, 'made'),
  );
});
