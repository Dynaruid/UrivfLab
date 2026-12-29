// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import { generateSdkBindings, generateBentoBindings } from '../sdk/bindings/generate.mjs';
import path from 'node:path';
import { bindgenVersion, wasmTarget } from '@urivf/tooling-contracts/backend-supply';
import { sha256 } from '@urivf/tooling-contracts/node-files';
import {
  buildStage,
  fingerprint,
  hashTree,
  readBuildState,
  writeBuildState,
} from '../sdk/tooling/cli/src/build-cache.mjs';
import { execute } from '../sdk/tooling/cli/src/commands.mjs';
import {
  publishDirectory,
  removeDirectory,
  withSignals,
} from '../sdk/tooling/cli/src/publication.mjs';
import { withSdkLock, workspaceRoot } from './sdk-lock.mjs';
import { wasmBindgenCommand } from './wasm-bindgen.mjs';

const root = path.join(workspaceRoot, 'Urivf/sdk/bindings');
const dist = path.join(root, 'dist');
const stateFile = path.resolve(root, '../.cache/binding-parser.json');
const inputs = () =>
  fingerprint([
    sha256(import.meta.filename),
    bindgenVersion,
    sha256(path.join(root, 'Cargo.toml')),
    sha256(path.join(root, 'Cargo.lock')),
    hashTree(path.join(root, 'src')),
  ]);

export function bindingParserCurrent() {
  const state = readBuildState(stateFile);
  return (
    state?.inputs === inputs() &&
    fs.existsSync(dist) &&
    state.output === fingerprint(hashTree(dist))
  );
}

export async function buildBindingParser(signal) {
  if (bindingParserCurrent()) return;
  const start = performance.now();
  const key = inputs();
  const target = path.resolve(root, '../../platform/.cache/cargo');
  const options = { cwd: root, signal };
  const bindgen = await wasmBindgenCommand(signal);
  await execute(
    'cargo',
    ['build', '--locked', '--release', '--lib', '--target', wasmTarget, '--target-dir', target],
    options,
  );
  const stage = fs.mkdtempSync(path.join(root, '.parser-'));
  try {
    await execute(
      bindgen,
      [
        '--target',
        'nodejs',
        '--no-typescript',
        '--out-name',
        'parser',
        '--out-dir',
        stage,
        path.join(target, wasmTarget, 'release/urivf_bindings.wasm'),
      ],
      options,
    );
    fs.renameSync(path.join(stage, 'parser.js'), path.join(stage, 'parser.cjs'));
    if (key !== inputs()) throw new Error('Binding parser source changed during compilation');
    const output = fingerprint(hashTree(stage));
    publishDirectory(stage, dist);
    writeBuildState(stateFile, { inputs: key, output });
    buildStage('binding-parser', start, { target: wasmTarget });
  } finally {
    removeDirectory(stage, root);
  }
}

export function sdkBindings(check = false) {
  generateSdkBindings(check);
  generateBentoBindings({ check });
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename)
  await withSignals((signal) =>
    withSdkLock(async () => {
      await buildBindingParser(signal);
      sdkBindings(process.argv.includes('--check'));
    }),
  );
