// SPDX-License-Identifier: BSD-3-Clause
// Builds the Skia Graphite module. Skia is compiled from source unless its archive is there
// (`skia-binaries.mjs`), which takes minutes and tools the rest of the SDK does not need, so
// the normal SDK build leaves it alone: an app that lists the Graphite profile builds it, and
// `npm run build --workspace @urivf/graphite-web` does.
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
import { sha256 } from '@urivf/tooling-contracts/node-files';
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
import {
  downloadSkiaArchive,
  findSkiaArchive,
  pinnedSkiaArchive,
  settleSkiaBuild,
  skiaArchiveAddress,
  skiaBinariesDirectory,
  skiaFingerprint,
  skiaInputs,
} from './skia-binaries.mjs';
import {
  findWasiSdk,
  wasiSdkDirectory,
  wasiSdkMajor,
  wasiSdkProblem,
  wasiSdkRelease,
} from './wasi-sdk.mjs';
import { wasmBindgenCommand } from './wasm-bindgen.mjs';
import { withSdkLock, workspaceRoot } from './sdk-lock.mjs';

const engine = path.join(workspaceRoot, 'Urivf/engine/graphite-web');
const wire = path.resolve(engine, '../frame-wire');
const name = 'graphite-web';
const windows = process.platform === 'win32';
const tools = path.join(workspaceRoot, 'Urivf/.cache/graphite-tools');
/**
 * The runtime stays out of `dist`, which holds what TypeScript emits: neither build takes the
 * files of the other for changed output.
 */
const output = path.join(engine, 'runtime');
const cache = path.join(engine, '.cache');
const state = path.join(cache, 'runtime-build.json');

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
    sha256(path.join(import.meta.dirname, 'skia-binaries.mjs')),
    ...files.map((file) => [path.relative(engine, file).replaceAll('\\', '/'), sha256(file)]),
    // The manifest carries the package version.
    packageVersion(),
    graphiteRuntime,
    wasiSdkMajor,
    ...bindingInputs(name),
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

function version(command, args) {
  try {
    return capture(command, args, { cwd: engine }).trim();
  } catch {
    return undefined;
  }
}

/**
 * The WASI SDK and the Rust target every build of the module needs. Fails naming each that is
 * absent and cannot be installed, before anything is downloaded.
 */
async function wasiSdk(signal) {
  const problems = [];
  const sdkProblem = wasiSdkProblem();
  if (sdkProblem) problems.push(sdkProblem);
  const target = version('rustc', ['--print', 'target-libdir', '--target', wasmTarget]);
  if (!target || !fs.existsSync(target))
    problems.push(`the Rust target: rustup target add ${wasmTarget}`);
  if (problems.length) throw Error('The Graphite runtime build needs:\n- ' + problems.join('\n- '));
  return wasiSdkDirectory(signal);
}

/**
 * The archive of Skia this build links: the one kept here, or the pinned one, downloaded.
 * Nothing when Skia has to be compiled.
 */
async function skiaArchive(directory, id, signal) {
  // Set, rust-skia compiles whatever archive there is.
  if (process.env.FORCE_SKIA_BUILD !== undefined) return;
  const kept = await findSkiaArchive(directory, id);
  if (kept) return kept;
  const pinned = pinnedSkiaArchive(id);
  if (!pinned || process.env.URIVF_SKIA_DOWNLOAD === '0') return;
  const start = performance.now();
  try {
    const file = await downloadSkiaArchive(pinned, directory, signal);
    buildStage('skia-binaries', start, { reason: 'the pinned archive was not here', file });
    return file;
  } catch (error) {
    signal?.throwIfAborted();
    console.error(`Skia is compiled from source: ${error.message}`);
  }
}

/**
 * The environment the crate is built in. Fails naming every tool that is absent: those that
 * compile Skia are needed when `compiles` says there is no archive of it.
 */
function toolchain(sdk, address, compiles) {
  const python = ['python3', 'python'].find((command) =>
    version(command, ['--version'])?.startsWith('Python 3.'),
  );
  if (compiles) {
    const problems = [];
    if (!python) problems.push('Python 3 on PATH');
    if (!version('ninja', ['--version'])) problems.push('ninja on PATH');
    if (problems.length)
      throw Error('Compiling Skia for the Graphite runtime needs:\n- ' + problems.join('\n- '));
  }
  // The SDK keeps the library beside its programs on Windows and in `lib` elsewhere.
  const library = [process.env.LIBCLANG_PATH, path.join(sdk, 'bin'), path.join(sdk, 'lib')].find(
    (folder) =>
      folder &&
      fs.existsSync(folder) &&
      (fs.statSync(folder).isFile() ||
        fs.readdirSync(folder).some((file) => /^(?:lib)?clang.*\.(?:dll|so|dylib)/.test(file))),
  );
  if (!library)
    throw Error('The Graphite runtime build needs libclang: set LIBCLANG_PATH to its folder');

  const environment = {
    ...process.env,
    // The same whether the archive is there or not, so that Cargo does not run rust-skia's
    // build again once a build from source has left its archive.
    SKIA_BINARIES_URL: address,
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
    if (python) {
      const interpreter = capture(python, ['-c', 'import sys; print(sys.executable)'], {
        cwd: engine,
      }).trim();
      fs.writeFileSync(
        path.join(ensureDirectory(tools), 'python3.cmd'),
        `@"${interpreter}" %*\r\n`,
      );
    }
    const key = Object.keys(environment).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
    environment[key] = tools + path.delimiter + (environment[key] ?? '');
    // Skia's sources hold paths longer than Windows allows by default. Only this build sees it.
    const count = Number(environment.GIT_CONFIG_COUNT ?? 0);
    environment.GIT_CONFIG_COUNT = String(count + 1);
    environment['GIT_CONFIG_KEY_' + count] = 'core.longpaths';
    environment['GIT_CONFIG_VALUE_' + count] = 'true';
  }
  return environment;
}

/** The license texts of Skia and of what its build links into the module, from its sources. */
function skiaLicenses(skia) {
  const text = (file) => ({ name: path.basename(file), text: fs.readFileSync(file, 'utf8') });
  const external = (folder, ...files) =>
    files.map((file) => text(path.join(skia, 'third_party/externals', folder, file)));
  return [
    { name: 'Skia', files: [text(path.join(skia, 'LICENSE'))] },
    { name: 'skcms', files: [text(path.join(skia, 'modules/skcms/LICENSE'))] },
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
  ];
}

/** The C and C++ libraries of the WASI SDK under Skia, whose texts the package carries. */
function sdkLicenses() {
  const own = (...files) =>
    files.map((name) => ({
      name,
      text: fs.readFileSync(path.join(engine, 'licenses', name), 'utf8'),
    }));
  return [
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
  // The SDK is not downloaded again to look at a runtime that is current.
  if (!problem && !findWasiSdk()) {
    buildStage('graphite-wasm', start, { reason: 'verified output reused without the WASI SDK' });
    return;
  }
  const sdk = await wasiSdk(signal);
  const inputs = skiaInputs(engine, sdk);
  const skia = skiaFingerprint(inputs);
  const compiler = fingerprint([wasiSdkRelease(sdk), skia, ...rustToolchain(engine)]);
  const reason = problem ?? 'the compiler or its tools changed';
  if (!problem && readBuildState(state).compiler === compiler) {
    buildStage('graphite-wasm', start, { reason: 'verified output reused' });
    return;
  }
  const kept = skiaBinariesDirectory();
  const archive = await skiaArchive(kept, skia, signal);
  const environment = toolchain(sdk, skiaArchiveAddress(kept, skia), !archive);
  const locked = lockedVersions(engine, 'Graphite');
  if (locked('wasm-bindgen') !== bindgenVersion)
    throw Error('Graphite crate wasm-bindgen differs from the SDK wasm-bindgen CLI');
  if (crateAbi(engine) !== graphiteRuntime.abi)
    throw Error('Graphite crate ABI differs from the runtime contract');
  // Skia draws on the device and into the textures of the wgpu the crate opens.
  if (locked('wgpu') !== '31.0.1' || locked('skia-safe') !== locked('skia-bindings'))
    throw Error('Graphite module needs one skia-safe and the wgpu it is built for');
  await wasmBindgenCommand(signal);
  // Cargo tells where rust-skia's build script left Skia.
  let skiaOutput;
  await execute('cargo', [...cargoArguments, '--message-format=json-render-diagnostics'], {
    cwd: engine,
    env: environment,
    timeout: 3_600_000,
    signal,
    onStdoutLine(line) {
      if (!line.includes('"build-script-executed"')) return;
      const message = JSON.parse(line);
      if (/[#/]skia-bindings@/.test(message.package_id)) skiaOutput = message.out_dir;
    },
  });
  signal?.throwIfAborted();
  if (!skiaOutput) throw Error('Cargo did not tell where Skia was built');
  ensureDirectory(cache);
  const staged = fs.mkdtempSync(path.join(cache, 'runtime-'));
  let settled;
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
    settled = await settleSkiaBuild({
      output: skiaOutput,
      directory: kept,
      inputs,
      // Compiled here, Skia's sources are beside the crate that fetched them.
      licenses: () => skiaLicenses(path.join(path.dirname(bindings.manifest_path), 'skia')),
    });
    fs.writeFileSync(
      path.join(built, graphiteRuntime.notices),
      thirdPartyLicenses(graphiteRuntime.files[1], crates, [...settled.licenses, ...sdkLicenses()]),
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
  buildStage('graphite-wasm', start, {
    reason,
    skia: settled.compiled ? 'compiled from source' : 'archive installed or build reused',
    archive: settled.archive,
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename)
  await withSignals((signal) => withSdkLock(() => buildGraphiteRuntime(signal)));
