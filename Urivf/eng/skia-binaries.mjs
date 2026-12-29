// SPDX-License-Identifier: BSD-3-Clause
// The Skia the Graphite module links, kept as an archive so that it is compiled once.
//
// rust-skia's build script installs such an archive in place of compiling Skia when
// `SKIA_BINARIES_URL` names one, and compiles Skia when the file is not there. It checks
// nothing of what it unpacks, so it is only ever given the path of a file: an archive this
// machine built, or one downloaded here and found to be the bytes `skia-binaries.json` pins.
//
// node Urivf/eng/skia-binaries.mjs [--github]
//   prints what the Graphite build on this machine looks for, as JSON, or with `--github` as
//   the outputs of a workflow step.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'smol-toml';
import { create, list } from 'tar';
import { canonicalPath } from '@urivf/tooling-contracts/node-files';
import { fingerprint } from '../sdk/tooling/cli/src/build-cache.mjs';
import { ensureDirectory, withSignals } from '../sdk/tooling/cli/src/publication.mjs';
import { workspaceRoot } from './sdk-lock.mjs';

const schema = 'urivf.skia-binaries/v1';
/** The folder an archive unpacks to, as rust-skia's own archives do. */
const folder = 'skia-binaries';
/** What the archive tells of itself, beside the libraries. */
const about = 'urivf-skia.json';
/** What rust-skia links and includes for the features of the Graphite crate. */
const built = [
  'libskia.a',
  'libskparagraph.a',
  'libskshaper.a',
  'libskunicode_core.a',
  'libskunicode_icu.a',
  'libskia-bindings.a',
  'bindings.rs',
];
const pins = path.join(import.meta.dirname, 'skia-binaries.json');

/**
 * Where archives are kept: outside the workspace, so that removing its caches keeps them.
 * `URIVF_SKIA_BINARIES` names another folder. An account without a cache folder keeps them with
 * the caches of the workspace, where a cleanup removes them.
 */
export function skiaBinariesDirectory(environment = process.env) {
  if (environment.URIVF_SKIA_BINARIES) return canonicalPath(environment.URIVF_SKIA_BINARIES);
  const base =
    process.platform === 'win32'
      ? environment.LOCALAPPDATA
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library/Caches')
        : (environment.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'));
  if (!base || !path.isAbsolute(base))
    return canonicalPath(path.join(workspaceRoot, 'Urivf/.cache', folder));
  return canonicalPath(path.join(base, 'Urivf', folder));
}

/**
 * Variables rust-skia's build, bindgen and the C++ compiler under them read, such as
 * `SKIA_GN_ARGS`: a build with one of them set is another build. The address of the archive is
 * set by the build itself.
 */
const overrides =
  /^(?:(?:TARGET_)?(?:C|CXX|CPP)FLAGS(?:_|$)|(?:CC|CXX|AR|CLANGCC|CLANGCXX)(?:_|$)|BINDGEN_EXTRA_CLANG_ARGS$|SKIA_|SDKROOT$|SDKTARGETSYSROOT$|OPT_LEVEL$)/;
const own = new Set(['SKIA_BINARIES_URL']);

/**
 * What decides the libraries and bindings a build of Skia gives, whatever machine builds
 * them: the crate that builds Skia, the features asked of it and the generator of its bindings,
 * the optimization level, the compiler and what the environment adds to them, GN arguments
 * among it. No path and no host is in it.
 */
export function skiaInputs(engine, sdk, environment = process.env) {
  const manifest = parse(fs.readFileSync(path.join(engine, 'Cargo.toml'), 'utf8'));
  const lock = fs.readFileSync(path.join(engine, 'Cargo.lock'), 'utf8');
  const locked = (name) => {
    const found = [
      ...lock.matchAll(
        new RegExp(
          '\\nname = "' + name + '"\\nversion = "([^"]+)"\\nsource = "[^"]+"\\nchecksum = "(\\w+)"',
          'g',
        ),
      ),
    ];
    if (found.length !== 1) throw Error('Graphite lockfile must pin one published ' + name);
    return { version: found[0][1], checksum: found[0][2] };
  };
  const crates = Object.values(manifest.target ?? {}).map((target) => target.dependencies ?? {});
  const features = (name) =>
    crates
      .flatMap((dependencies) => {
        const dependency = dependencies[name];
        if (!dependency) return [];
        if (dependency['default-features'] !== false)
          throw Error('Graphite crate must name every feature of ' + name);
        return dependency.features ?? [];
      })
      .sort();
  let release = [];
  try {
    release = fs.readFileSync(path.join(sdk, 'VERSION'), 'utf8').split('\n');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const line = (name) =>
    release
      .find((each) => each.startsWith(name + ':'))
      ?.slice(name.length + 1)
      .trim() ?? '';
  return {
    schema,
    target: 'wasm32-unknown-unknown',
    // skia-safe turns its features into those of skia-bindings, whose build script writes the
    // bindings with bindgen.
    crates: {
      'skia-bindings': locked('skia-bindings'),
      'skia-safe': locked('skia-safe'),
      bindgen: locked('bindgen'),
    },
    features: { 'skia-bindings': features('skia-bindings'), 'skia-safe': features('skia-safe') },
    optimization: String(manifest.profile?.release?.['opt-level'] ?? 3),
    // A release built again for another host is marked `33.0+m`.
    wasiSdk: {
      release: (release[0] ?? '').trim().replace(/\+.*$/, ''),
      llvm: line('llvm'),
      libc: line('wasi-libc'),
    },
    environment: Object.entries(environment)
      .filter(([name, value]) => overrides.test(name) && !own.has(name) && value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  };
}

/** One name for `skiaInputs`: archives of the same name hold the same build. */
export const skiaFingerprint = (inputs) => fingerprint(inputs).slice(0, 32);

/**
 * The address rust-skia is given. It puts its own key, which names the revision of rust-skia,
 * the target and the features, where `{key}` is.
 */
export const skiaArchiveAddress = (directory, id) =>
  // rust-skia takes what follows the last slash for the name of the file.
  'file://' + path.join(directory, `${folder}-{key}-${id}.tar.gz`).replaceAll('\\', '/');

/** Why `file` is no whole archive, or nothing when it is one. */
async function archiveProblem(file) {
  const seen = new Set();
  try {
    await list({ file, strict: true, onReadEntry: (entry) => seen.add(entry.path) });
  } catch (error) {
    return error.message;
  }
  const missing = [...built, about].filter((name) => !seen.has(folder + '/' + name));
  if (missing.length) return 'it lacks ' + missing.join(', ');
}

/**
 * The archive of this build in `directory`, when a whole one is there. A broken one is
 * removed, so that the build after it compiles Skia and writes another.
 */
export async function findSkiaArchive(directory, id) {
  let names;
  try {
    names = fs.readdirSync(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const name of names.sort()) {
    if (!name.startsWith(folder + '-') || !name.endsWith('-' + id + '.tar.gz')) continue;
    const file = path.join(directory, name);
    const problem = await archiveProblem(file);
    if (!problem) return file;
    console.error(`Removing the Skia archive ${file}: ${problem}`);
    fs.rmSync(file, { force: true });
  }
}

/** The pinned archive of this build, when the repository names one. */
export function pinnedSkiaArchive(id, file = pins) {
  const pinned = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (pinned.schema !== schema) throw Error('Unknown Skia archive list: ' + file);
  const archive = pinned.archives[id];
  if (archive) return { name: path.posix.basename(new URL(archive.url).pathname), ...archive };
}

/** Writes a file of `directory` elsewhere first and moves it in, so no build reads half of one. */
async function keep(directory, name, write) {
  const temporary = path.join(ensureDirectory(directory), '.' + randomUUID());
  try {
    await write(temporary);
    fs.renameSync(temporary, path.join(directory, name));
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return path.join(directory, name);
}

/**
 * Downloads a pinned archive into `directory`. Bytes of another size or digest are refused
 * and nothing is kept.
 */
export async function downloadSkiaArchive({ url, name, bytes, sha256 }, directory, signal) {
  const limit = AbortSignal.timeout(600_000);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, limit]) : limit });
  if (!response.ok) throw Error(`Download failed with status ${response.status}: ${url}`);
  const content = Buffer.from(await response.arrayBuffer());
  if (content.byteLength !== bytes || createHash('sha256').update(content).digest('hex') !== sha256)
    throw Error('Download does not match its pinned digest: ' + url);
  const file = await keep(directory, name, (temporary) =>
    fs.writeFileSync(temporary, content, { flag: 'wx' }),
  );
  const problem = await archiveProblem(file);
  if (problem) {
    fs.rmSync(file, { force: true });
    throw Error(`The pinned Skia archive ${url} cannot be used: ${problem}`);
  }
  return file;
}

/** What rust-skia's build said of the archive it looked for: the key in its name. */
function builtKey(output) {
  // Cargo keeps what a build script printed beside its output folder, in one of two layouts.
  for (const file of ['../run/stdout', '../output']) {
    let text;
    try {
      text = fs.readFileSync(path.join(output, file), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const key = /^TRYING TO DOWNLOAD AND INSTALL SKIA BINARIES: [^/\s]+\/(\S+)$/m.exec(text)?.[1];
    if (key) return key;
  }
}

/** What the folder Skia was built or unpacked in says it holds. */
function readAbout(skia) {
  try {
    const told = JSON.parse(fs.readFileSync(path.join(skia, about), 'utf8'));
    if (told.schema === schema) return told;
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
}

/**
 * Called after Cargo built the crate, with the output folder of rust-skia's build script.
 * Returns the license texts of what Skia links, from the archive or from the sources Skia was
 * compiled from just now, and how Skia came to be there. A build from source leaves its
 * archive in `directory`.
 */
export async function settleSkiaBuild({ output, directory, inputs, licenses }) {
  const skia = path.join(output, 'skia');
  const id = skiaFingerprint(inputs);
  let told = readAbout(skia);
  // An archive leaves this file; so does the build from source that ran here before.
  const compiled = told?.fingerprint !== id;
  if (compiled) {
    told = { schema, fingerprint: id, inputs, licenses: licenses() };
    fs.writeFileSync(path.join(skia, about), JSON.stringify(told, null, 2) + '\n');
  }
  let archive = await findSkiaArchive(directory, id);
  if (!archive) {
    const key = builtKey(output);
    if (!key) {
      console.error('Skia is not archived: its build did not say what it looked for');
      return { licenses: told.licenses, compiled };
    }
    const missing = built.filter((name) => !fs.existsSync(path.join(skia, name)));
    if (missing.length) throw Error('The Skia build left no ' + missing.join(', '));
    fs.writeFileSync(path.join(skia, 'key.txt'), key);
    fs.writeFileSync(path.join(skia, 'tag.txt'), inputs.crates['skia-bindings'].version);
    const files = [...built, about, 'key.txt', 'tag.txt'];
    archive = await keep(directory, `${folder}-${key}-${id}.tar.gz`, (file) =>
      create({ file, gzip: true, cwd: skia, prefix: folder, portable: true }, files),
    );
  }
  return { licenses: told.licenses, compiled, archive };
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename)
  await withSignals(async (signal) => {
    const { wasiSdkDirectory } = await import('./wasi-sdk.mjs');
    const engine = path.join(workspaceRoot, 'Urivf/engine/graphite-web');
    const print = console.log;
    // Installing the SDK tells of it, and only the answer belongs on the standard output.
    console.log = console.error;
    const inputs = skiaInputs(engine, await wasiSdkDirectory(signal));
    const id = skiaFingerprint(inputs);
    const directory = skiaBinariesDirectory();
    const archive = await findSkiaArchive(directory, id);
    const pinned = pinnedSkiaArchive(id);
    if (process.argv.includes('--github'))
      print(
        [
          'fingerprint=' + id,
          'version=' + inputs.crates['skia-bindings'].version,
          'pinned=' + Boolean(pinned),
        ].join('\n'),
      );
    else
      print(
        JSON.stringify(
          { fingerprint: id, inputs, directory, archive: archive ?? null, pinned: pinned ?? null },
          null,
          2,
        ),
      );
  });
