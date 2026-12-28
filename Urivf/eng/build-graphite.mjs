// SPDX-License-Identifier: BSD-3-Clause
// Builds the Skia Graphite module. Skia is compiled from source, which takes minutes and tools
// the rest of the SDK does not need, so the normal SDK build leaves it alone: an app that lists
// the Graphite profile builds it, and `npm run build --workspace @urivf/graphite-web` does.
import fs from 'node:fs';
import path from 'node:path';
import { capture, execute } from '../sdk/tooling/cli/src/commands.mjs';
import { ensureDirectory, withSignals } from '../sdk/tooling/cli/src/publication.mjs';
import {
  buildStage,
  fingerprint,
  hashTree,
  readBuildState,
  writeBuildState,
} from '../sdk/tooling/cli/src/build-cache.mjs';
import {
  bindgenVersion,
  rustInputFiles,
  wasmTarget,
} from '@urivf/tooling-contracts/backend-supply';
import { canonicalPath, sha256 } from '@urivf/tooling-contracts/node-files';
import {
  checkGraphiteRuntimeManifest,
  graphiteRuntime,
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
import { wasmBindgenCommand } from './wasm-bindgen.mjs';
import { withSdkLock, workspaceRoot } from './sdk-lock.mjs';

const engine = path.join(workspaceRoot, 'Urivf/engine/graphite-web');
const wire = path.resolve(engine, '../frame-wire');
const name = 'graphite-web';
const windows = process.platform === 'win32';
/** The release of the WASI SDK whose C++ library Skia is built with. */
const wasiSdk = '33';
/** Where a build looks for the WASI SDK unless `WASI_SDK_PATH` names another place. */
const wasiSdkCache = path.join(workspaceRoot, 'Urivf/.cache/wasi-sdk');
const tools = path.join(workspaceRoot, 'Urivf/.cache/graphite-tools');
/**
 * The runtime stays out of `dist`, which holds what TypeScript emits: neither build takes the
 * files of the other for changed output.
 */
const output = path.join(engine, 'runtime');
const cache = path.join(engine, '.cache');
const state = path.join(cache, 'runtime-build.json');
export const graphiteBuildCommand = 'npm run build --workspace @urivf/graphite-web';

const packageVersion = () =>
  JSON.parse(fs.readFileSync(path.join(engine, 'package.json'), 'utf8')).version;

/** What the module is built from, whatever machine builds it. */
function sources() {
  const files = [
    path.join(engine, 'Cargo.toml'),
    path.join(engine, 'Cargo.lock'),
    ...rustInputFiles(path.join(engine, 'rust')),
    ...rustInputFiles(path.join(engine, 'licenses')),
    // The frame reader both renderers compile in, and the SDK's own effects as Ganesh runs them.
    path.join(wire, 'Cargo.toml'),
    ...rustInputFiles(path.join(wire, 'rust')),
    ...['../skia-web/assets/shaders', '../../assets/shaders'].flatMap((folder) =>
      rustInputFiles(path.resolve(engine, folder)).filter((file) => file.endsWith('.sksl')),
    ),
  ];
  return fingerprint([
    sha256(import.meta.filename),
    ...files.map((file) => [path.relative(engine, file).replaceAll('\\', '/'), sha256(file)]),
    // The manifest carries the package version.
    packageVersion(),
    graphiteRuntime,
    wasiSdk,
    ...bindingInputs(name),
  ]);
}

/** Why the runtime on disk cannot be supplied, or nothing when it is that of the sources. */
export function graphiteRuntimeProblem() {
  const previous = readBuildState(state);
  if (!previous || !fs.existsSync(output)) return 'The Graphite runtime is not built';
  if (fingerprint(hashTree(output)) !== previous.output)
    return 'The Graphite runtime differs from what its build wrote';
  if (previous.sources !== sources()) return 'The Graphite runtime is older than its sources';
}

function version(command, args) {
  try {
    return capture(command, args, { cwd: engine }).trim();
  } catch {
    return undefined;
  }
}

/**
 * The environment Skia is built in. Fails naming every tool that is absent, before anything is
 * compiled.
 */
function toolchain() {
  const problems = [];
  // Skia's build runs again when the spelling of this path changes.
  const sdk = canonicalPath(process.env.WASI_SDK_PATH ?? wasiSdkCache);
  const release = readText(path.join(sdk, 'VERSION'))?.split('\n')[0].trim();
  const clang = path.join(sdk, 'bin', windows ? 'clang.exe' : 'clang');
  if (!release?.startsWith(wasiSdk + '.') || !fs.existsSync(clang))
    problems.push(
      `WASI SDK ${wasiSdk} at ${sdk}: unpack the release for this system from ` +
        'https://github.com/WebAssembly/wasi-sdk/releases there, or set WASI_SDK_PATH',
    );
  else if (!fs.existsSync(path.join(sdk, 'share/wasi-sysroot/include')))
    problems.push('the sysroot of the WASI SDK: ' + path.join(sdk, 'share/wasi-sysroot'));
  // The SDK keeps the library beside its programs on Windows and in `lib` elsewhere.
  const library = [process.env.LIBCLANG_PATH, path.join(sdk, 'bin'), path.join(sdk, 'lib')].find(
    (folder) =>
      folder &&
      fs.existsSync(folder) &&
      (fs.statSync(folder).isFile() ||
        fs.readdirSync(folder).some((file) => /^(?:lib)?clang.*\.(?:dll|so|dylib)/.test(file))),
  );
  if (!library) problems.push('libclang: set LIBCLANG_PATH to the folder that holds it');
  const python = ['python3', 'python'].find((command) =>
    version(command, ['--version'])?.startsWith('Python 3.'),
  );
  if (!python) problems.push('Python 3 on PATH');
  const ninja = version('ninja', ['--version']);
  if (!ninja) problems.push('ninja on PATH');
  const target = version('rustc', ['--print', 'target-libdir', '--target', wasmTarget]);
  if (!target || !fs.existsSync(target))
    problems.push(`the Rust target: rustup target add ${wasmTarget}`);
  if (problems.length) throw Error('The Graphite runtime build needs:\n- ' + problems.join('\n- '));

  const environment = {
    ...process.env,
    // No published binary matches the features of this crate.
    FORCE_SKIA_BUILD: '1',
    WASI_SDK_PATH: sdk,
    LIBCLANG_PATH: library,
  };
  const include = path.join(sdk, 'lib/clang');
  const resources = fs.existsSync(include) ? fs.readdirSync(include).sort().at(-1) : undefined;
  if (windows && resources)
    // libclang looks for its own headers beside a `lib` folder, and here it is in `bin`.
    environment['BINDGEN_EXTRA_CLANG_ARGS_' + wasmTarget.replaceAll('-', '_')] =
      '-resource-dir=' + path.join(include, resources).replaceAll('\\', '/');
  if (windows) {
    // Skia names its interpreter `python3`, which Windows gives an app store alias.
    const interpreter = capture(python, ['-c', 'import sys; print(sys.executable)'], {
      cwd: engine,
    }).trim();
    fs.writeFileSync(path.join(ensureDirectory(tools), 'python3.cmd'), `@"${interpreter}" %*\r\n`);
    const key = Object.keys(environment).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
    environment[key] = tools + path.delimiter + (environment[key] ?? '');
    // Skia's sources hold paths longer than Windows allows by default. Only this build sees it.
    const count = Number(environment.GIT_CONFIG_COUNT ?? 0);
    environment.GIT_CONFIG_COUNT = String(count + 1);
    environment['GIT_CONFIG_KEY_' + count] = 'core.longpaths';
    environment['GIT_CONFIG_VALUE_' + count] = 'true';
  }
  return { environment, versions: [release, ninja, ...rustToolchain(engine)] };
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Skia itself, what its build links into the module, and the C and C++ libraries under it. */
function libraries(skia) {
  const external = (folder, ...files) =>
    files.map((file) => path.join(skia, 'third_party/externals', folder, file));
  const own = (...files) => files.map((file) => path.join(engine, 'licenses', file));
  return [
    { name: 'Skia', files: [path.join(skia, 'LICENSE')] },
    { name: 'skcms', files: [path.join(skia, 'modules/skcms/LICENSE')] },
    { name: 'ICU', files: external('icu', 'LICENSE') },
    { name: 'HarfBuzz', files: external('harfbuzz', 'COPYING') },
    { name: 'FreeType', files: external('freetype', 'LICENSE.TXT', 'docs/FTL.TXT') },
    { name: 'Brotli', files: external('brotli', 'LICENSE') },
    { name: 'Expat', files: external('expat', 'COPYING') },
    { name: 'libjpeg-turbo', files: external('libjpeg-turbo', 'LICENSE.md') },
    { name: 'libpng', files: external('libpng', 'LICENSE') },
    { name: 'libwebp', files: external('libwebp', 'COPYING') },
    { name: 'Wuffs', files: external('wuffs', 'LICENSE') },
    { name: 'zlib', files: external('zlib', 'LICENSE') },
    {
      name: 'wasi-libc and musl',
      files: own(
        'wasi-libc-LICENSE.txt',
        'wasi-libc-LICENSE-MIT.txt',
        'wasi-libc-musl-COPYRIGHT.txt',
      ),
    },
    { name: 'LLVM libc++, libc++abi and compiler-rt', files: own('llvm-libcxx-LICENSE.txt') },
  ];
}

/**
 * Builds the runtime unless it is current. Called while the workspace SDK publication lock is
 * held.
 */
export async function buildGraphiteRuntime(signal) {
  const start = performance.now();
  const wanted = sources();
  const problem = graphiteRuntimeProblem();
  const { environment, versions } = toolchain();
  const compiler = fingerprint(versions);
  const reason = problem ?? 'the compiler or its tools changed';
  if (!problem && readBuildState(state).compiler === compiler) {
    buildStage('graphite-wasm', start, { reason: 'verified output reused' });
    return;
  }
  const locked = lockedVersions(engine, 'Graphite');
  if (locked('wasm-bindgen') !== bindgenVersion)
    throw Error('Graphite crate wasm-bindgen differs from the SDK wasm-bindgen CLI');
  if (crateAbi(engine) !== graphiteRuntime.abi)
    throw Error('Graphite crate ABI differs from the runtime contract');
  // Skia draws on the device and into the textures of the wgpu the crate opens.
  if (locked('wgpu') !== '31.0.1' || locked('skia-safe') !== locked('skia-bindings'))
    throw Error('Graphite module needs one skia-safe and the wgpu it is built for');
  await wasmBindgenCommand(signal);
  await execute('cargo', cargoArguments, {
    cwd: engine,
    env: environment,
    timeout: 3_600_000,
    signal,
  });
  signal?.throwIfAborted();
  ensureDirectory(cache);
  const staged = fs.mkdtempSync(path.join(cache, 'runtime-'));
  try {
    const built = path.join(staged, 'runtime');
    bindModule({
      engine,
      crate: 'urivf_graphite_web',
      name,
      files: graphiteRuntime.files,
      output: built,
    });
    const crates = linkedCrates(engine);
    const bindings = crates.find((crate) => crate.name === 'skia-bindings');
    if (!bindings) throw Error('Graphite module does not link skia-bindings');
    fs.writeFileSync(
      path.join(built, graphiteRuntime.notices),
      thirdPartyLicenses(
        graphiteRuntime.files[1],
        crates,
        libraries(path.join(path.dirname(bindings.manifest_path), 'skia')),
      ),
    );
    const manifest = {
      schema: graphiteRuntime.schema,
      abi: graphiteRuntime.abi,
      version: packageVersion(),
      engine: {
        // `m159.1` is the revision of Skia the crate carries.
        skia: bindings.metadata.skia.replace(/^m/, ''),
        skiaSafe: locked('skia-safe'),
        wgpu: locked('wgpu'),
        wasmBindgen: locked('wasm-bindgen'),
      },
      files: runtimeFiles(built, graphiteRuntime.files),
    };
    checkGraphiteRuntimeManifest(manifest);
    fs.writeFileSync(
      path.join(built, graphiteRuntime.manifest),
      JSON.stringify(manifest, null, 2) + '\n',
    );
    if (sources() !== wanted) throw Error('Graphite inputs changed while building the runtime');
    signal?.throwIfAborted();
    // Interrupted here, the state still tells of the output before, which the next build sees.
    fs.rmSync(output, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    fs.renameSync(built, output);
  } finally {
    fs.rmSync(staged, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
  writeBuildState(state, {
    sources: wanted,
    compiler,
    output: fingerprint(hashTree(output)),
  });
  buildStage('graphite-wasm', start, { reason });
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename)
  await withSignals((signal) => withSdkLock(() => buildGraphiteRuntime(signal)));
