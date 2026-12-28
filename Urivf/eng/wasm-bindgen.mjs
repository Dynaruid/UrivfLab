// SPDX-License-Identifier: BSD-3-Clause
import path from 'node:path';
import { bindgenVersion } from '@urivf/tooling-contracts/backend-supply';
import { capture, execute } from '../sdk/tooling/cli/src/commands.mjs';
import { ensureDirectory } from '../sdk/tooling/cli/src/publication.mjs';
import { workspaceRoot } from './sdk-lock.mjs';

const root = path.join(workspaceRoot, 'Urivf/platform');
const directory = path.resolve(root, '../.cache/wasm-bindgen-cli');
const local = path.join(
  directory,
  'bin',
  process.platform === 'win32' ? 'wasm-bindgen.exe' : 'wasm-bindgen',
);
export const expectedBindgen = 'wasm-bindgen ' + bindgenVersion;

function matches(command) {
  try {
    return capture(command, ['--version'], { cwd: root }).trim() === expectedBindgen;
  } catch {
    return false;
  }
}

/** The pinned CLI when the tool cache or PATH already has it. */
export function findWasmBindgen() {
  if (matches(local)) return local;
  if (matches('wasm-bindgen')) return 'wasm-bindgen';
}

/** The pinned CLI, installed into the tool cache when neither place has it. */
export async function wasmBindgenCommand(signal) {
  const found = findWasmBindgen();
  if (found) return found;
  await execute(
    'cargo',
    [
      'install',
      'wasm-bindgen-cli',
      '--locked',
      '--version',
      bindgenVersion,
      '--root',
      ensureDirectory(directory),
      '--force',
    ],
    { cwd: root, signal },
  );
  if (!matches(local)) throw Error('SDK tool cache does not contain ' + expectedBindgen);
  return local;
}
