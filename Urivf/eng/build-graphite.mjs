// SPDX-License-Identifier: BSD-3-Clause
// Assembles the Skia Graphite runtime. Skia is not compiled: its module and two scripts are the
// files of the `skia-wasm` npm package, shipped unchanged, and this checks that they are the
// ones the loader is written for. What that module lacks, the image codecs and the unpacking of
// WOFF2 fonts, is built here from `Urivf/engine/image-codec` as a second, small module. An app
// that installs the package gets both built.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { capture } from '../sdk/tooling/cli/src/commands.mjs';
import { ensureDirectory, withSignals } from '../sdk/tooling/cli/src/publication.mjs';
import {
  buildStage,
  fingerprint,
  hashTree,
  readBuildState,
  writeBuildState,
} from '../sdk/tooling/cli/src/build-cache.mjs';
import { bindgenVersion, rustInputFiles } from '@urivf/tooling-contracts/backend-supply';
import { sha256 } from '@urivf/tooling-contracts/node-files';
import {
  checkGraphiteRuntimeManifest,
  graphiteRuntime,
  imageCodec,
  skiaWasm,
} from '@urivf/tooling-contracts/web-runtime';
import {
  bindingInputs,
  bindModule,
  cargoBuild,
  cargoTarget,
  crateAbi,
  linkedCrates,
  lockedVersions,
  rustToolchain,
  thirdPartyLicenses,
} from './rust-wasm.mjs';
import { withSdkLock, workspaceRoot } from './sdk-lock.mjs';
import { wasmBindgenCommand } from './wasm-bindgen.mjs';

const engine = path.join(workspaceRoot, 'Urivf/engine/graphite-web');
const codec = path.join(workspaceRoot, 'Urivf/engine/image-codec');
/** The codecs as a module: the entry of the crate is behind a feature palettev leaves off. */
const codecFeatures = Object.freeze(['--features', imageCodec.feature]);
const codecFiles = () => [
  path.join(codec, 'Cargo.toml'),
  path.join(codec, 'Cargo.lock'),
  ...rustInputFiles(path.join(codec, 'rust')),
];
/**
 * What must not come along with the codecs: a renderer, a GPU layer or a text stack. The
 * module would be megabytes larger for any of them, and none is what it is for.
 */
const foreign = ['skia-safe', 'skia-bindings', 'wgpu', 'wgpu-core', 'naga', 'palettev', 'parley'];
const licenses = path.join(engine, 'licenses');
/**
 * The runtime stays out of `dist`, which holds what TypeScript emits: neither build takes the
 * files of the other for changed output.
 */
const output = path.join(engine, 'runtime');
const cache = path.join(engine, '.cache');
const state = path.join(cache, 'runtime-build.json');

/**
 * What `skia-wasm.wasm` links besides Skia and Dawn, whose notices the package carries. The
 * list is that of the archives of the `skia-wasm-m158b` release the package is linked from;
 * each text is the file of the revision Skia 75584a96108b pins, or of Emscripten 4.0.7.
 */
const linked = [
  { name: 'skcms', source: 'Skia modules/skcms', files: ['skcms-LICENSE.txt'] },
  {
    name: 'FreeType',
    source: 'chromium/src/third_party/freetype2 264b5fbf5b91',
    files: ['freetype-LICENSE.txt', 'freetype-FTL.txt'],
  },
  { name: 'HarfBuzz', source: 'harfbuzz 9cb1fee51069', files: ['harfbuzz-COPYING.txt'] },
  { name: 'libgrapheme', source: 'libgrapheme c0cab63c5300', files: ['libgrapheme-LICENSE.txt'] },
  {
    name: 'ICU (bidirectional algorithm)',
    source: 'chromium/deps/icu d578f2e8b7bd',
    files: ['icu-LICENSE.txt'],
  },
  { name: 'Expat', source: 'libexpat 6154446fccef', files: ['expat-COPYING.txt'] },
  {
    name: 'libjpeg-turbo',
    source: 'chromium/deps/libjpeg_turbo e14cbfaa8552',
    files: ['libjpeg-turbo-LICENSE.md'],
  },
  { name: 'libpng', source: 'libpng d5515b5b8be3', files: ['libpng-LICENSE.txt'] },
  { name: 'libwebp', source: 'libwebp 845d5476a866', files: ['libwebp-COPYING.txt'] },
  { name: 'Wuffs', source: 'wuffs-mirror-release-c e3f919ccfe3e', files: ['wuffs-LICENSE.txt'] },
  {
    name: 'zlib',
    source: 'chromium/src/third_party/zlib 646b7f569718',
    files: ['zlib-LICENSE.txt'],
  },
  {
    name: 'Emscripten and its WebGPU bindings',
    source: 'emscripten 4.0.7, Dawn emdawnwebgpu 1716e88cc9e5',
    files: ['emscripten-LICENSE.txt', 'emdawnwebgpu-LICENSE.txt'],
  },
  {
    name: 'musl',
    source: 'emscripten 4.0.7 system/lib/libc/musl',
    files: ['emscripten-musl-COPYRIGHT.txt'],
  },
  {
    name: 'LLVM libc++, libc++abi and compiler-rt',
    source: 'emscripten 4.0.7 system/lib',
    files: [
      'emscripten-libcxx-LICENSE.txt',
      'emscripten-libcxxabi-LICENSE.txt',
      'emscripten-compiler-rt-LICENSE.txt',
    ],
  },
];

const packageVersion = () =>
  JSON.parse(fs.readFileSync(path.join(engine, 'package.json'), 'utf8')).version;

/** What the runtime is assembled from besides the npm package, whatever machine builds it. */
function sources() {
  return fingerprint([
    sha256(import.meta.filename),
    // The manifest carries the package version.
    packageVersion(),
    graphiteRuntime,
    skiaWasm,
    hashTree(licenses),
    imageCodec,
    ...codecFiles().map((file) => [path.relative(codec, file), sha256(file)]),
    ...rustToolchain(codec),
    ...bindingInputs(imageCodec.name),
    codecFeatures,
  ]);
}

/** Why the runtime on disk cannot be supplied, or nothing when it is that of the sources. */
function graphiteRuntimeProblem() {
  const previous = readBuildState(state);
  if (!previous || !fs.existsSync(output)) return 'The Graphite runtime is not built';
  if (fingerprint(hashTree(output)) !== previous.output)
    return 'The Graphite runtime differs from what its build wrote';
  if (previous.sources !== sources()) return 'The Graphite runtime is older than its sources';
}

/** The folder of the installed package, which has to be the pinned release. */
function installedPackage() {
  let manifest;
  try {
    manifest = createRequire(path.join(engine, 'package.json')).resolve(
      skiaWasm.package + '/package.json',
    );
  } catch (error) {
    throw Error(
      `${skiaWasm.package} ${skiaWasm.version} is not installed: run npm ci at the workspace root`,
      { cause: error },
    );
  }
  const installed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  if (installed.name !== skiaWasm.package || installed.version !== skiaWasm.version)
    throw Error(
      `The Graphite runtime needs ${skiaWasm.package} ${skiaWasm.version}; ` +
        `${installed.name} ${installed.version} is installed`,
    );
  return path.dirname(manifest);
}

/** The bytes of a file of the package, which have to be those of the pinned release. */
function pinned(root, name, { bytes, sha256: wanted }) {
  const file = path.join(root, name);
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry?.isFile() || entry.isSymbolicLink())
    throw Error(`${skiaWasm.package} ${skiaWasm.version} lacks ${name}`);
  const content = fs.readFileSync(file);
  if (content.byteLength !== bytes)
    throw Error(
      `${skiaWasm.package} ${name} has ${content.byteLength} bytes; ` +
        `${skiaWasm.version} has ${bytes}`,
    );
  const actual = sha256(file);
  if (actual !== wanted)
    throw Error(`${skiaWasm.package} ${name} SHA-256: expected ${wanted}, found ${actual}`);
  return content;
}

/**
 * Compiles the codecs and binds them for the browser into `built`, under the two names the
 * runtime ships them by. Returns the crates linked into the module.
 */
function buildCodec(built) {
  const locked = lockedVersions(codec, 'image codec');
  if (locked('wasm-bindgen') !== bindgenVersion)
    throw Error('image codec crate wasm-bindgen differs from the SDK wasm-bindgen CLI');
  if (crateAbi(codec) !== imageCodec.abi)
    throw Error('image codec crate ABI differs from the runtime contract');
  capture('cargo', [...cargoBuild, ...codecFeatures, '--target-dir', cargoTarget], {
    cwd: codec,
    timeout: 1_200_000,
  });
  // The binder writes a folder of its own, which must hold the two files and nothing else.
  const bound = path.join(path.dirname(built), 'codec');
  bindModule({
    engine: codec,
    crate: imageCodec.crate,
    name: imageCodec.name,
    files: imageCodec.files,
    output: bound,
  });
  for (const id of imageCodec.files) fs.renameSync(path.join(bound, id), path.join(built, id));
  fs.rmdirSync(bound);
  const crates = linkedCrates(codec, codecFeatures);
  const linked = new Set(crates.map((crate) => crate.name));
  for (const crate of ['image', 'moxcms', 'wuff'])
    if (!linked.has(crate)) throw Error('image codec module does not link ' + crate);
  for (const crate of foreign)
    if (linked.has(crate)) throw Error('image codec module links ' + crate);
  return { crates, engine: { image: locked('image'), wasmBindgen: locked('wasm-bindgen') } };
}

/**
 * The notices of the package, then the text of everything else its module links, then the
 * crates of the codec module.
 */
function notices(root, crates) {
  const [license, upstream] = Object.entries(skiaWasm.notices).map(([name, pin]) =>
    pinned(root, name, pin).toString('utf8'),
  );
  const rule = '='.repeat(78);
  const lines = [
    `Third-party software in the Graphite runtime of ${graphiteRuntime.package}`,
    '',
    `${Object.keys(skiaWasm.files).join(', ')} are the files of the npm package`,
    `${skiaWasm.package} ${skiaWasm.version}, unchanged. Its module is Skia ${skiaWasm.skia} with Dawn's`,
    'WebGPU bindings and the libraries listed below, linked with Emscripten.',
    `${imageCodec.files.join(' and ')} are built from Rust crates, listed after those.`,
    '',
    skiaWasm.package + ' ' + skiaWasm.version,
    'Skia and Dawn',
    ...linked.map(({ name, source }) => `${name}  (${source})`),
  ];
  const add = (title, text) => {
    const content = text.replaceAll('\r\n', '\n').trim();
    if (!content) throw Error('The Graphite runtime notice is empty: ' + title);
    lines.push('', rule, title, rule, '', content);
  };
  add(`${skiaWasm.package} ${skiaWasm.version} (LICENSE.md)`, license);
  add(`Skia and Dawn (${skiaWasm.package} THIRD_PARTY_LICENSES.txt)`, upstream);
  for (const { name, files } of linked)
    for (const file of files) {
      const text = path.join(licenses, file);
      if (!fs.existsSync(text)) throw Error('The Graphite runtime lacks the notice ' + file);
      add(`${name} (${file})`, fs.readFileSync(text, 'utf8'));
    }
  lines.push('', rule, '', thirdPartyLicenses(imageCodec.files[1], crates).trimEnd());
  return lines.join('\n') + '\n';
}

/**
 * Supply without a build: the runtime on disk has to be the one its sources and the package
 * version assemble, with every file as the build wrote it.
 */
export function verifyGraphiteRuntime() {
  const problem = graphiteRuntimeProblem();
  if (problem) throw Error(problem + ': run npm run build:sdk');
}

/**
 * Assembles the runtime unless it is current. Called while the workspace SDK publication lock
 * is held. The package build, the SDK build and so the supply of an app all assemble it here.
 */
export async function buildGraphiteRuntime(signal) {
  const start = performance.now();
  const wanted = sources();
  const problem = graphiteRuntimeProblem();
  if (!problem) {
    buildStage('graphite-runtime', start, { reason: 'verified output reused' });
    return;
  }
  const root = installedPackage();
  ensureDirectory(cache);
  // A new folder each time: nothing of an earlier runtime is left under the new one.
  const staged = fs.mkdtempSync(path.join(cache, 'runtime-'));
  try {
    const built = path.join(staged, 'runtime');
    fs.mkdirSync(built);
    for (const id of Object.keys(skiaWasm.files)) {
      fs.writeFileSync(
        path.join(built, id),
        pinned(root, skiaWasm.folder + '/' + id, skiaWasm.files[id]),
        { flag: 'wx' },
      );
      signal?.throwIfAborted();
    }
    await wasmBindgenCommand(signal);
    const codecs = buildCodec(built);
    signal?.throwIfAborted();
    fs.writeFileSync(path.join(built, graphiteRuntime.notices), notices(root, codecs.crates), {
      flag: 'wx',
    });
    const manifest = {
      schema: graphiteRuntime.schema,
      abi: graphiteRuntime.abi,
      version: packageVersion(),
      engine: { skiaWasm: skiaWasm.version, ...codecs.engine },
      origin: { ...graphiteRuntime.origin },
      files: graphiteRuntime.files.map((id) => ({
        id,
        path: id,
        // Of what was written, which the contract compares with the pinned hash.
        sha256: sha256(path.join(built, id)),
      })),
    };
    checkGraphiteRuntimeManifest(manifest);
    fs.writeFileSync(
      path.join(built, graphiteRuntime.manifest),
      JSON.stringify(manifest, null, 2) + '\n',
      { flag: 'wx' },
    );
    if (sources() !== wanted) throw Error('Graphite inputs changed while assembling the runtime');
    signal?.throwIfAborted();
    // Interrupted here, the state still tells of the output before, which the next build sees.
    fs.rmSync(output, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    fs.renameSync(built, output);
  } finally {
    fs.rmSync(staged, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
  writeBuildState(state, { sources: wanted, output: fingerprint(hashTree(output)) });
  buildStage('graphite-runtime', start, { reason: problem, package: skiaWasm.version });
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename)
  await withSignals((signal) => withSdkLock(() => buildGraphiteRuntime(signal)));
