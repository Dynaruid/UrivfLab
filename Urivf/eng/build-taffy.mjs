// SPDX-License-Identifier: BSD-3-Clause
import path from 'node:path';
import { capture } from '../sdk/tooling/cli/src/commands.mjs';
import { rustInputFiles, wasmTarget } from '@urivf/tooling-contracts/backend-supply';
import { sha256 } from '@urivf/tooling-contracts/node-files';
import { cargoArguments, cargoBuild, cargoTarget } from './rust-wasm.mjs';
import { workspaceRoot } from './sdk-lock.mjs';

const engine = path.join(workspaceRoot, 'Urivf/engine/taffy');

/** Location of the engine inside the core package output. */
export const taffyOutput = 'hosting/taffy.wasm';

export function taffyBuildInputs() {
  return [
    sha256(import.meta.filename),
    ...rustInputFiles(engine).map((file) => [path.relative(engine, file), sha256(file)]),
    capture('rustc', ['-vV'], { cwd: engine }),
    capture('cargo', ['-V'], { cwd: engine }),
    process.env.RUSTFLAGS ?? '',
    process.env.CARGO_ENCODED_RUSTFLAGS ?? '',
    cargoBuild,
  ];
}

/** Compile the engine and return the built module. */
export function buildWebTaffy() {
  capture('cargo', cargoArguments, { cwd: engine, timeout: 1_200_000 });
  return path.join(cargoTarget, wasmTarget, 'release/urivf_taffy.wasm');
}
