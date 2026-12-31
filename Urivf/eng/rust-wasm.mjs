// SPDX-License-Identifier: BSD-3-Clause
// What the renderer modules built from Rust share: how one is bound for the browser, and the
// license list of what is linked into it.
import fs from 'node:fs';
import path from 'node:path';
import { capture } from '../sdk/tooling/cli/src/commands.mjs';
import { bindgenVersion, wasmTarget } from '@urivf/tooling-contracts/backend-supply';
import { sha256 } from '@urivf/tooling-contracts/node-files';
import { workspaceRoot } from './sdk-lock.mjs';
import { expectedBindgen, findWasmBindgen } from './wasm-bindgen.mjs';

/** The Cargo target directory every engine shares. */
export const cargoTarget = path.join(workspaceRoot, 'Urivf/platform/.cache/cargo');

/** How Cargo builds an engine, which is in its cache key. Where it builds is not. */
export const cargoBuild = Object.freeze([
  'build',
  '--locked',
  '--release',
  '--lib',
  '--target',
  wasmTarget,
]);
export const cargoArguments = Object.freeze([...cargoBuild, '--target-dir', cargoTarget]);
const bindgenArguments = (name, names = false) => [
  '--target',
  'web',
  '--no-typescript',
  // A module that keeps its names is for a profiler: `named-runtime.mjs` makes one.
  ...(names ? [] : ['--remove-name-section']),
  '--remove-producers-section',
  '--out-name',
  name,
];
const metadataArguments = [
  'metadata',
  '--locked',
  '--format-version',
  '1',
  '--filter-platform',
  wasmTarget,
];

/** The arguments and pinned tool that shape a module, for its cache key. */
export const bindingInputs = (name) => [
  sha256(import.meta.filename),
  sha256(path.join(import.meta.dirname, 'wasm-bindgen.mjs')),
  bindgenVersion,
  cargoBuild,
  bindgenArguments(name),
  metadataArguments,
];

/** The compiler and what its environment adds, for the cache key of a module. */
export const rustToolchain = (cwd) => [
  capture('rustc', ['-vV'], { cwd }),
  capture('cargo', ['-V'], { cwd }),
  process.env.RUSTFLAGS ?? '',
  process.env.CARGO_ENCODED_RUSTFLAGS ?? '',
];

/** Reads the version a crate is pinned to, which must be one. */
export function lockedVersions(engine, label) {
  const lock = fs.readFileSync(path.join(engine, 'Cargo.lock'), 'utf8');
  return (name) => {
    const versions = [
      ...lock.matchAll(new RegExp('\\nname = "' + name + '"\\nversion = "([^"]+)"', 'g')),
    ].map((match) => match[1]);
    if (versions.length !== 1) throw Error(label + ' lockfile must pin one ' + name);
    return versions[0];
  };
}

/**
 * Crates linked into a module: the normal dependencies of its wasm32 build, without macros.
 * `features` are the arguments that name the features the module is built with. `kept` names
 * the crates whose source the workspace keeps a copy of: each is listed with the license
 * files beside its manifest, as one from a registry is.
 */
export function linkedCrates(engine, features = [], kept = []) {
  const graph = JSON.parse(
    capture('cargo', [...metadataArguments, ...features], { cwd: engine, timeout: 1_200_000 }),
  );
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
  return (
    [...linked.values()]
      // The workspace's own crates carry the license of the package they ship in.
      .filter((crate) => crate.source !== null || kept.includes(crate.name))
      .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  );
}

/**
 * One text file with every linked crate, its license expression and the license files it ships,
 * then those of `libraries`: `{ name, files }` of what is linked in other languages, each file
 * the `{ name, text }` of a license.
 */
export function thirdPartyLicenses(wasm, crates, libraries = []) {
  const texts = new Map();
  const lines = [
    'Third-party Rust crates' + (libraries.length ? ' and libraries' : '') + ' linked into ' + wasm,
    '',
    'Each line gives the crate, its version, its SPDX license expression and its source.',
    'The license texts the crates ship follow the list; identical texts appear once.',
    '',
  ];
  const add = (content, user) => {
    const text = content.replaceAll('\r\n', '\n').trim();
    if (!text) return;
    const entry = texts.get(text) ?? { users: [] };
    entry.users.push(user);
    texts.set(text, entry);
  };
  const read = (file, user) => add(fs.readFileSync(file, 'utf8'), user);
  for (const crate of crates) {
    if (!crate.license) throw Error('Linked crate has no license expression: ' + crate.name);
    lines.push(
      [crate.name, crate.version, crate.license, crate.repository ?? crate.homepage ?? '']
        .join('  ')
        .trimEnd(),
    );
    const directory = path.dirname(crate.manifest_path);
    for (const name of fs.readdirSync(directory).sort()) {
      if (!/^(?:licen[cs]e|copying|notice|unlicense|authors)(?:[._-]|$)/i.test(name)) continue;
      const file = path.join(directory, name);
      if (fs.statSync(file).isFile())
        read(file, crate.name + ' ' + crate.version + ' (' + name + ')');
    }
  }
  if (libraries.length)
    lines.push('', 'Libraries:', '', ...libraries.map((library) => library.name));
  for (const { name, files } of libraries)
    for (const file of files) add(file.text, name + ' (' + file.name + ')');
  for (const [text, { users }] of texts)
    lines.push('', '='.repeat(78), ...users, '='.repeat(78), '', text);
  return lines.join('\n') + '\n';
}

/**
 * Binds the compiled `crate` for the browser and moves its script and module into `output`,
 * which must not exist, under the two names of `files`. With `names` the module keeps the
 * names of its functions, and is larger for it; the script is the same either way.
 */
export function bindModule({ engine, crate, name, files: [script, wasm], output, names }) {
  const tool = findWasmBindgen();
  if (!tool) throw Error(expectedBindgen + ' is absent; run npm run build:sdk to install it');
  const staged = fs.mkdtempSync(path.join(path.dirname(output), 'bindgen-'));
  try {
    capture(
      tool,
      [
        ...bindgenArguments(name, names),
        '--out-dir',
        staged,
        path.join(cargoTarget, wasmTarget, 'release', crate + '.wasm'),
      ],
      { cwd: engine, timeout: 1_200_000 },
    );
    const produced = fs.readdirSync(staged).sort();
    // A snippet or a second module would be a file the manifest does not cover.
    if (produced.join() !== name + '.js,' + name + '_bg.wasm')
      throw Error('Unexpected wasm-bindgen output: ' + produced.join(', '));
    fs.mkdirSync(output);
    // The package keeps `.js` for modules compiled from its TypeScript, so the glue ships as `.mjs`.
    fs.renameSync(path.join(staged, name + '.js'), path.join(output, script));
    fs.renameSync(path.join(staged, name + '_bg.wasm'), path.join(output, wasm));
  } finally {
    fs.rmSync(staged, { recursive: true, force: true });
  }
}

/** The files of a runtime as its manifest lists them. */
export const runtimeFiles = (output, files) =>
  files.map((id) => ({ id, path: id, sha256: sha256(path.join(output, id)) }));

/** The loader ABI a crate declares in `rust/web.rs`. */
export const crateAbi = (engine) =>
  Number(
    /^const ABI_VERSION: u32 = (\d+);$/m.exec(
      fs.readFileSync(path.join(engine, 'rust/web.rs'), 'utf8'),
    )?.[1],
  );
