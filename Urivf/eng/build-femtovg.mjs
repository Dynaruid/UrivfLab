// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { capture } from '../sdk/tooling/cli/src/commands.mjs';
import { bindgenVersion, rustInputFiles } from '@urivf/tooling-contracts/backend-supply';
import { sha256 } from '@urivf/tooling-contracts/node-files';
import { checkFemtovgRuntimeManifest, femtovgRuntime } from '@urivf/tooling-contracts/web-runtime';
import {
  bindingInputs,
  bindModule,
  cargoArguments,
  crateAbi,
  linkedCrates,
  lockedVersions,
  runtimeFiles,
  rustToolchain,
  thirdPartyLicenses,
} from './rust-wasm.mjs';
import { workspaceRoot } from './sdk-lock.mjs';

const engine = path.join(workspaceRoot, 'Urivf/engine/femtovg-web');
const wire = path.resolve(engine, '../frame-wire');
const codec = path.resolve(engine, '../image-codec');
const name = 'femtovg-web';

/** Location of the runtime inside the renderer package output. */
export const femtovgOutput = 'runtime';

const rustFiles = () => [
  path.join(engine, 'Cargo.toml'),
  path.join(engine, 'Cargo.lock'),
  ...rustInputFiles(path.join(engine, 'rust')),
  // The frame reader both renderers compile in.
  path.join(wire, 'Cargo.toml'),
  ...rustInputFiles(path.join(wire, 'rust')),
  // The image codecs, which the Graphite renderer loads as a module of its own.
  path.join(codec, 'Cargo.toml'),
  ...rustInputFiles(path.join(codec, 'rust')),
  // The shaders around an effect pass, which `passes.rs` shares with the Graphite renderer.
  ...['effect_vertex.wgsl', 'effect_capture.wgsl'].map((name) =>
    path.join(workspaceRoot, 'Urivf/assets/shaders', name),
  ),
];
const packageVersion = () =>
  JSON.parse(fs.readFileSync(path.join(engine, 'package.json'), 'utf8')).version;

export function femtovgBuildInputs() {
  return [
    sha256(import.meta.filename),
    ...rustFiles().map((file) => [path.relative(engine, file), sha256(file)]),
    // The manifest carries the package version.
    packageVersion(),
    ...rustToolchain(engine),
    femtovgRuntime,
    ...bindingInputs(name),
  ];
}

/** Compile the engine and write its runtime, manifest and license list into `directory`. */
export function buildWebFemtovg(directory) {
  const locked = lockedVersions(engine, 'femtovg');
  if (locked('wasm-bindgen') !== bindgenVersion)
    throw Error('femtovg crate wasm-bindgen differs from the SDK wasm-bindgen CLI');
  if (crateAbi(engine) !== femtovgRuntime.abi)
    throw Error('femtovg crate ABI differs from the runtime contract');
  // femtovg draws with the wgpu the effect passes use. A second version would be a second GPU
  // layer in the module, whose devices and textures the first cannot take.
  for (const crate of ['wgpu', 'naga'])
    if (!locked(crate).startsWith('31.')) throw Error('femtovg module needs ' + crate + ' 31');
  capture('cargo', cargoArguments, { cwd: engine, timeout: 1_200_000 });
  const output = path.join(directory, femtovgOutput);
  fs.rmSync(output, { recursive: true, force: true });
  bindModule({ engine, crate: 'urivf_femtovg_web', name, files: femtovgRuntime.files, output });
  const crates = linkedCrates(engine);
  const linked = new Set(crates.map((crate) => crate.name));
  // Both profiles run through wgpu: its WebGPU and its GL backend are linked.
  for (const crate of ['femtovg', 'wgpu', 'wgpu-hal', 'glow', 'naga', 'parley'])
    if (!linked.has(crate)) throw Error('femtovg module does not link ' + crate);
  fs.writeFileSync(
    path.join(output, femtovgRuntime.notices),
    thirdPartyLicenses(femtovgRuntime.files[1], crates),
  );
  const manifest = {
    schema: femtovgRuntime.schema,
    abi: femtovgRuntime.abi,
    version: packageVersion(),
    engine: {
      femtovg: locked('femtovg'),
      wgpu: locked('wgpu'),
      parley: locked('parley'),
      wasmBindgen: locked('wasm-bindgen'),
    },
    files: runtimeFiles(output, femtovgRuntime.files),
  };
  checkFemtovgRuntimeManifest(manifest);
  fs.writeFileSync(
    path.join(output, femtovgRuntime.manifest),
    JSON.stringify(manifest, null, 2) + '\n',
  );
}
