// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { capture } from '../sdk/tooling/cli/src/commands.mjs';
import {
  bindgenVersion,
  rustInputFiles,
  wasmTarget,
} from '@urivf/tooling-contracts/backend-supply';
import { sha256 } from '@urivf/tooling-contracts/node-files';
import { checkVelloRuntimeManifest, velloRuntime } from '@urivf/tooling-contracts/web-runtime';
import { expectedBindgen, findWasmBindgen } from './wasm-bindgen.mjs';

const engine = path.resolve(import.meta.dirname, '../engine/vello-web');
const target = path.resolve(engine, '../../platform/.cache/cargo');
/** WebAssembly features the module is compiled with, which the loader requires of the browser. */
const targetFeatures = '+simd128';
const cargo = [
  'build',
  '--locked',
  '--release',
  '--lib',
  '--target',
  wasmTarget,
  '--target-dir',
  target,
  // Vello's strip builder picks its SIMD code by the features the crates are compiled with.
  '--config',
  `target.${wasmTarget}.rustflags=["-C","target-feature=${targetFeatures}"]`,
];
const bindgen = [
  '--target',
  'web',
  '--no-typescript',
  '--remove-name-section',
  '--remove-producers-section',
  '--out-name',
  'vello-web',
];
const metadata = ['metadata', '--locked', '--format-version', '1', '--filter-platform', wasmTarget];

/** Location of the runtime inside the renderer package output. */
export const velloOutput = 'runtime';

const rustFiles = () => [
  path.join(engine, 'Cargo.toml'),
  path.join(engine, 'Cargo.lock'),
  ...rustInputFiles(path.join(engine, 'rust')),
];

export function velloBuildInputs() {
  return [
    sha256(import.meta.filename),
    sha256(path.join(import.meta.dirname, 'wasm-bindgen.mjs')),
    ...rustFiles().map((file) => [path.relative(engine, file), sha256(file)]),
    // The manifest carries the package version.
    JSON.parse(fs.readFileSync(path.join(engine, 'package.json'), 'utf8')).version,
    capture('rustc', ['-vV'], { cwd: engine }),
    capture('cargo', ['-V'], { cwd: engine }),
    process.env.RUSTFLAGS ?? '',
    process.env.CARGO_ENCODED_RUSTFLAGS ?? '',
    bindgenVersion,
    velloRuntime,
    cargo,
    bindgen,
    metadata,
  ];
}

/** Crates linked into the module: the normal dependencies of the wasm32 build, without macros. */
function linkedCrates() {
  const graph = JSON.parse(capture('cargo', metadata, { cwd: engine, timeout: 1_200_000 }));
  const packages = new Map(graph.packages.map((item) => [item.id, item]));
  const nodes = new Map(graph.resolve.nodes.map((node) => [node.id, node]));
  const linked = new Map();
  const visit = (id) => {
    if (linked.has(id)) return;
    const item = packages.get(id);
    if (item.targets.some((entry) => entry.kind.includes('proc-macro'))) return;
    linked.set(id, item);
    for (const dependency of nodes.get(id).deps)
      if (dependency.dep_kinds.some(({ kind }) => kind === null)) visit(dependency.pkg);
  };
  visit(graph.resolve.root);
  linked.delete(graph.resolve.root);
  return [...linked.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

/** One text file with every linked crate, its license expression and the license files it ships. */
function thirdPartyLicenses(crates) {
  const texts = new Map();
  const lines = [
    'Third-party Rust crates linked into ' + velloRuntime.files[1],
    '',
    'Each line gives the crate, its version, its SPDX license expression and its source.',
    'The license texts the crates ship follow the list; identical texts appear once.',
    '',
  ];
  for (const crate of crates) {
    if (!crate.license) throw Error('Vello dependency has no license expression: ' + crate.name);
    lines.push(
      [crate.name, crate.version, crate.license, crate.repository ?? crate.homepage ?? '']
        .join('  ')
        .trimEnd(),
    );
    const directory = path.dirname(crate.manifest_path);
    for (const name of fs.readdirSync(directory).sort()) {
      if (!/^(?:licen[cs]e|copying|notice|unlicense|authors)(?:[._-]|$)/i.test(name)) continue;
      const file = path.join(directory, name);
      if (!fs.statSync(file).isFile()) continue;
      const text = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trim();
      if (!text) continue;
      const entry = texts.get(text) ?? { users: [] };
      entry.users.push(crate.name + ' ' + crate.version + ' (' + name + ')');
      texts.set(text, entry);
    }
  }
  for (const [text, { users }] of texts)
    lines.push('', '='.repeat(78), ...users, '='.repeat(78), '', text);
  return lines.join('\n') + '\n';
}

/** Compile the engine and write its runtime, manifest and license list into `directory`. */
export function buildWebVello(directory) {
  const tool = findWasmBindgen();
  if (!tool) throw Error(expectedBindgen + ' is absent; run npm run build:sdk to install it');
  const lock = fs.readFileSync(path.join(engine, 'Cargo.lock'), 'utf8');
  const locked = (name) => {
    const versions = [
      ...lock.matchAll(new RegExp('\\nname = "' + name + '"\\nversion = "([^"]+)"', 'g')),
    ].map((match) => match[1]);
    if (versions.length !== 1) throw Error('Vello lockfile must pin one ' + name);
    return versions[0];
  };
  if (locked('wasm-bindgen') !== bindgenVersion)
    throw Error('Vello crate wasm-bindgen differs from the SDK wasm-bindgen CLI');
  const abi = /^const ABI_VERSION: u32 = (\d+);$/m.exec(
    fs.readFileSync(path.join(engine, 'rust/web.rs'), 'utf8'),
  )?.[1];
  if (Number(abi) !== velloRuntime.abi)
    throw Error('Vello crate ABI differs from the runtime contract');
  // Cargo takes compiler flags from these variables instead of the configuration, which
  // would build the module without the features above.
  for (const name of ['RUSTFLAGS', 'CARGO_ENCODED_RUSTFLAGS'])
    if (process.env[name])
      throw Error(name + ' replaces the compiler flags of the Vello build; unset it');
  capture('cargo', cargo, { cwd: engine, timeout: 1_200_000 });
  const output = path.join(directory, velloOutput);
  fs.rmSync(output, { recursive: true, force: true });
  const staged = fs.mkdtempSync(path.join(directory, 'vello-bindgen-'));
  try {
    capture(
      tool,
      [
        ...bindgen,
        '--out-dir',
        staged,
        path.join(target, wasmTarget, 'release/urivf_vello_web.wasm'),
      ],
      { cwd: engine, timeout: 1_200_000 },
    );
    const produced = fs.readdirSync(staged).sort();
    // A snippet or a second module would be a file the manifest does not cover.
    if (produced.join() !== 'vello-web.js,vello-web_bg.wasm')
      throw Error('Unexpected wasm-bindgen output: ' + produced.join(', '));
    fs.mkdirSync(output);
    const [script, wasm] = velloRuntime.files;
    // The package keeps `.js` for modules compiled from its TypeScript, so the glue ships as `.mjs`.
    fs.renameSync(path.join(staged, 'vello-web.js'), path.join(output, script));
    fs.renameSync(path.join(staged, 'vello-web_bg.wasm'), path.join(output, wasm));
  } finally {
    fs.rmSync(staged, { recursive: true, force: true });
  }
  const crates = linkedCrates();
  const linked = new Set(crates.map(({ name }) => name));
  // Both profiles run through wgpu: its WebGPU and its GL backend are linked, and nothing that
  // rasterizes on the CPU or draws with Skia is.
  for (const name of ['vello_gpu', 'wgpu', 'wgpu-hal', 'glow', 'naga', 'parley'])
    if (!linked.has(name)) throw Error('Vello module does not link ' + name);
  for (const name of linked)
    if (name === 'vello_cpu' || /skia/i.test(name))
      throw Error('Vello module links ' + name + ', which it must not');
  fs.writeFileSync(path.join(output, velloRuntime.notices), thirdPartyLicenses(crates));
  const manifest = {
    schema: velloRuntime.schema,
    abi: velloRuntime.abi,
    version: JSON.parse(fs.readFileSync(path.join(engine, 'package.json'), 'utf8')).version,
    engine: {
      velloGpu: locked('vello_gpu'),
      wgpu: locked('wgpu'),
      parley: locked('parley'),
      wasmBindgen: locked('wasm-bindgen'),
    },
    files: velloRuntime.files.map((id) => ({
      id,
      path: id,
      sha256: sha256(path.join(output, id)),
    })),
  };
  checkVelloRuntimeManifest(manifest);
  fs.writeFileSync(
    path.join(output, velloRuntime.manifest),
    JSON.stringify(manifest, null, 2) + '\n',
  );
}
