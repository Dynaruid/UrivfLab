// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { capture } from '../sdk/tooling/cli/src/commands.mjs';
import { bindgenVersion, rustInputFiles } from '@urivf/tooling-contracts/backend-supply';
import { sha256 } from '@urivf/tooling-contracts/node-files';
import {
  checkPalettevRuntimeManifest,
  palettevRuntime,
} from '@urivf/tooling-contracts/web-runtime';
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

const engine = path.join(workspaceRoot, 'Urivf/engine/palettev-web');
const wire = path.resolve(engine, '../frame-wire');
const codec = path.resolve(engine, '../image-codec');
// palettev as the workspace keeps and changes it: the crate that fills and strokes.
const palettev = path.join(workspaceRoot, 'packages/palettev');
const name = 'palettev-web';

/** Location of the runtime inside the renderer package output. */
export const palettevOutput = 'runtime';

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
  // The license files are in the notices of the runtime.
  ...['Cargo.toml', 'build.rs', 'LICENSE-APACHE', 'LICENSE-MIT'].map((name) =>
    path.join(palettev, name),
  ),
  ...rustInputFiles(path.join(palettev, 'src')),
  // The shaders around an effect pass, which `passes.rs` shares with the Graphite renderer.
  ...['effect_vertex.wgsl', 'effect_capture.wgsl'].map((name) =>
    path.join(workspaceRoot, 'Urivf/assets/shaders', name),
  ),
];
const packageVersion = () =>
  JSON.parse(fs.readFileSync(path.join(engine, 'package.json'), 'utf8')).version;

export function palettevBuildInputs() {
  return [
    sha256(import.meta.filename),
    ...rustFiles().map((file) => [path.relative(engine, file), sha256(file)]),
    // The manifest carries the package version.
    packageVersion(),
    ...rustToolchain(engine),
    palettevRuntime,
    ...bindingInputs(name),
  ];
}

/** Compile the engine and write its runtime, manifest and license list into `directory`. */
export function buildWebPalettev(directory) {
  const locked = lockedVersions(engine, 'palettev');
  if (locked('wasm-bindgen') !== bindgenVersion)
    throw Error('palettev crate wasm-bindgen differs from the SDK wasm-bindgen CLI');
  if (crateAbi(engine) !== palettevRuntime.abi)
    throw Error('palettev crate ABI differs from the runtime contract');
  // palettev draws with the wgpu the effect passes use. A second version would be a second GPU
  // layer in the module, whose devices and textures the first cannot take.
  for (const crate of ['wgpu', 'naga'])
    if (!locked(crate).startsWith('31.')) throw Error('palettev module needs ' + crate + ' 31');
  capture('cargo', cargoArguments, { cwd: engine, timeout: 1_200_000 });
  const output = path.join(directory, palettevOutput);
  fs.rmSync(output, { recursive: true, force: true });
  bindModule({ engine, crate: 'urivf_palettev_web', name, files: palettevRuntime.files, output });
  const crates = linkedCrates(engine, [], ['palettev']);
  const linked = new Set(crates.map((crate) => crate.name));
  // Both profiles run through wgpu: its WebGPU and its GL backend are linked.
  for (const crate of ['palettev', 'wgpu', 'wgpu-hal', 'glow', 'naga', 'parley'])
    if (!linked.has(crate)) throw Error('palettev module does not link ' + crate);
  fs.writeFileSync(
    path.join(output, palettevRuntime.notices),
    thirdPartyLicenses(palettevRuntime.files[1], crates),
  );
  const manifest = {
    schema: palettevRuntime.schema,
    abi: palettevRuntime.abi,
    version: packageVersion(),
    engine: {
      palettev: locked('palettev'),
      wgpu: locked('wgpu'),
      parley: locked('parley'),
      wasmBindgen: locked('wasm-bindgen'),
    },
    files: runtimeFiles(output, palettevRuntime.files),
  };
  checkPalettevRuntimeManifest(manifest);
  fs.writeFileSync(
    path.join(output, palettevRuntime.manifest),
    JSON.stringify(manifest, null, 2) + '\n',
  );
}
