// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { WASI } from 'node:wasi';

const resolve = createRequire(import.meta.url).resolve;
const packageDirectory = path.dirname(resolve('naga-wasi-cli/package.json'));
const wasm = await WebAssembly.compile(
  await fs.readFile(path.join(packageDirectory, 'wasi', 'naga.wasm')),
);
const wasi = new WASI({
  version: 'preview1',
  args: ['naga', ...process.argv.slice(2)],
  preopens: { '.': process.cwd() },
  returnOnExit: true,
});
// Node's declaration only exposes the generic object type for this WASM import object.
const instance = await WebAssembly.instantiate(wasm, wasi.getImportObject() as WebAssembly.Imports);
process.exitCode = wasi.start(instance);
