// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { list } from 'tar';
import {
  downloadSkiaArchive,
  findSkiaArchive,
  pinnedSkiaArchive,
  settleSkiaBuild,
  skiaArchiveAddress,
  skiaBinariesDirectory,
  skiaFingerprint,
  skiaInputs,
} from '../eng/skia-binaries.mjs';

const key = '3efd44b091e3bab76a56-wasm32-unknown-unknown-freetype-woff2-graphite-jpegd';
const libraries = [
  'libskia.a',
  'libskparagraph.a',
  'libskshaper.a',
  'libskunicode_core.a',
  'libskunicode_icu.a',
  'libskia-bindings.a',
  'bindings.rs',
];

function folder(context) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-skia-')));
  context.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}

/** A crate that asks Skia for `features`, and a WASI SDK of `release`. */
function crate(root, { features = ['wgpu-31', 'textlayout'], release = '33.0' } = {}) {
  const engine = path.join(root, 'engine');
  const sdk = path.join(root, 'sdk');
  fs.mkdirSync(engine, { recursive: true });
  fs.mkdirSync(sdk, { recursive: true });
  fs.writeFileSync(
    path.join(engine, 'Cargo.toml'),
    [
      '[package]',
      'name = "engine"',
      `[target.'cfg(target_arch = "wasm32")'.dependencies]`,
      `skia-safe = { version = "=0.159.0", default-features = false, features = ${JSON.stringify(features)} }`,
      'skia-bindings = { version = "=0.159.0", default-features = false }',
      '[profile.release]',
      'opt-level = 3',
      '',
    ].join('\n'),
  );
  const locked = (name, checksum) =>
    `\n[[package]]\nname = "${name}"\nversion = "0.159.0"\nsource = "registry+https://example.invalid/index"\nchecksum = "${checksum}"\n`;
  fs.writeFileSync(
    path.join(engine, 'Cargo.lock'),
    'version = 4\n' +
      locked('skia-bindings', 'aa11') +
      locked('skia-safe', 'bb22') +
      locked('bindgen', 'cc33'),
  );
  fs.writeFileSync(
    path.join(sdk, 'VERSION'),
    release + '\nwasi-libc: 161b3195fc25\nllvm: 4434dabb6991\n',
  );
  return { engine, sdk };
}

/** What Cargo leaves of rust-skia's build script: its output folder and what it printed. */
function built(root, name = 'build') {
  const output = path.join(root, name, 'out');
  fs.mkdirSync(path.join(output, 'skia'), { recursive: true });
  fs.mkdirSync(path.join(output, '../run'));
  for (const file of libraries) fs.writeFileSync(path.join(output, 'skia', file), name + file);
  fs.writeFileSync(
    path.join(output, '../run/stdout'),
    `cargo:rerun-if-env-changed=FORCE_SKIA_BUILD\nTRYING TO DOWNLOAD AND INSTALL SKIA BINARIES: 0.159.0/${key}\n  FROM: file://elsewhere\n`,
  );
  return output;
}

const licenses = () => [{ name: 'Skia', files: [{ name: 'LICENSE', text: 'Skia license' }] }];

test('what a Skia build is named for holds no path and no host', (context) => {
  const root = folder(context);
  const { engine, sdk } = crate(root);
  const inputs = skiaInputs(engine, sdk, {});
  const id = skiaFingerprint(inputs);
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(skiaFingerprint(skiaInputs(engine, sdk, {})), id);
  const told = JSON.stringify(inputs);
  for (const part of [root, os.homedir(), process.platform, os.hostname()])
    assert.ok(!told.toLowerCase().includes(part.toLowerCase()), part);
  // An SDK built again for another host is the same compiler.
  const other = crate(path.join(root, 'other'), { release: '33.0+m' });
  assert.equal(skiaFingerprint(skiaInputs(other.engine, other.sdk, {})), id);
  // What this build sets itself is not an override of the environment.
  const set = { SKIA_BINARIES_URL: 'file://x', PATH: 'x', URIVF_SKIA_BINARIES: 'x' };
  assert.equal(skiaFingerprint(skiaInputs(engine, sdk, set)), id);
});

test('another feature, compiler, crate or compiler flag is another Skia build', (context) => {
  const root = folder(context);
  const { engine, sdk } = crate(root);
  const id = skiaFingerprint(skiaInputs(engine, sdk, {}));
  const differs = (other, environment = {}) =>
    assert.notEqual(skiaFingerprint(skiaInputs(other.engine, other.sdk, environment)), id);
  differs(crate(path.join(root, 'a'), { features: ['wgpu-31', 'textlayout', 'jpeg'] }));
  differs(crate(path.join(root, 'b'), { release: '34.0' }));
  differs({ engine, sdk }, { CFLAGS_wasm32_unknown_unknown: '-O1' });
  differs({ engine, sdk }, { SKIA_DEBUG: '1' });
  differs({ engine, sdk }, { SKIA_GN_ARGS: 'skia_wasm_simd=true' });
  differs({ engine, sdk }, { BINDGEN_EXTRA_CLANG_ARGS: '-msimd128' });
  const lock = path.join(engine, 'Cargo.lock');
  for (const [was, now] of [
    ['aa11', 'aa12'],
    ['cc33', 'cc34'],
  ]) {
    const text = fs.readFileSync(lock, 'utf8');
    fs.writeFileSync(lock, text.replace(was, now));
    differs({ engine, sdk });
    fs.writeFileSync(lock, text);
  }
  // Default features would be ones this file does not name.
  const manifest = path.join(engine, 'Cargo.toml');
  fs.writeFileSync(
    manifest,
    fs.readFileSync(manifest, 'utf8').replace('default-features = false, features', 'features'),
  );
  assert.throws(() => skiaInputs(engine, sdk, {}), /every feature of skia-safe/);
});

test('a build from source leaves an archive the next build finds', async (context) => {
  const root = folder(context);
  const { engine, sdk } = crate(root);
  const inputs = skiaInputs(engine, sdk, {});
  const id = skiaFingerprint(inputs);
  const directory = path.join(root, 'kept');
  assert.equal(await findSkiaArchive(directory, id), undefined);
  const first = await settleSkiaBuild({ output: built(root), directory, inputs, licenses });
  assert.equal(first.compiled, true);
  assert.deepEqual(first.licenses, licenses());
  assert.equal(first.archive, path.join(directory, `skia-binaries-${key}-${id}.tar.gz`));
  assert.equal(await findSkiaArchive(directory, id), first.archive);
  assert.deepEqual(fs.readdirSync(directory), [path.basename(first.archive)]);
  // rust-skia unpacks one folder and moves what is in it beside the libraries.
  const names = [];
  await list({ file: first.archive, onReadEntry: (entry) => names.push(entry.path) });
  assert.deepEqual(
    names.sort(),
    [...libraries, 'key.txt', 'tag.txt', 'urivf-skia.json']
      .map((name) => 'skia-binaries/' + name)
      .sort(),
  );
  // The address rust-skia gets becomes the archive's once it puts its key in.
  assert.equal(
    skiaArchiveAddress(directory, id).replace('{key}', key),
    'file://' + first.archive.replaceAll('\\', '/'),
  );
  // The same output again was not compiled again, and its licenses are those it holds.
  const again = await settleSkiaBuild({
    output: path.join(root, 'build/out'),
    directory,
    inputs,
    licenses: () => assert.fail('the sources are not read again'),
  });
  assert.deepEqual(again, { licenses: licenses(), compiled: false, archive: first.archive });
  // Another build is another archive, and neither is taken for the other.
  const other = crate(path.join(root, 'other'), { features: ['wgpu-31'] });
  const otherInputs = skiaInputs(other.engine, other.sdk, {});
  assert.equal(await findSkiaArchive(directory, skiaFingerprint(otherInputs)), undefined);
});

test('a broken archive is removed and Skia is archived again', async (context) => {
  const root = folder(context);
  const { engine, sdk } = crate(root);
  const inputs = skiaInputs(engine, sdk, {});
  const id = skiaFingerprint(inputs);
  const directory = path.join(root, 'kept');
  const output = built(root);
  const { archive } = await settleSkiaBuild({ output, directory, inputs, licenses });
  const whole = fs.readFileSync(archive);
  fs.writeFileSync(archive, whole.subarray(0, whole.byteLength >> 1));
  assert.equal(await findSkiaArchive(directory, id), undefined);
  assert.deepEqual(fs.readdirSync(directory), []);
  // An archive without one of the libraries is no archive either.
  fs.rmSync(path.join(output, 'skia/libskshaper.a'));
  await assert.rejects(
    settleSkiaBuild({ output, directory, inputs, licenses }),
    /left no libskshaper\.a/,
  );
  fs.writeFileSync(path.join(output, 'skia/libskshaper.a'), 'again');
  const settled = await settleSkiaBuild({ output, directory, inputs, licenses });
  assert.equal(await findSkiaArchive(directory, id), settled.archive);
});

test('a pinned archive is kept only when it is the pinned bytes', async (context) => {
  const root = folder(context);
  const { engine, sdk } = crate(root);
  const inputs = skiaInputs(engine, sdk, {});
  const id = skiaFingerprint(inputs);
  const made = await settleSkiaBuild({
    output: built(root),
    directory: path.join(root, 'made'),
    inputs,
    licenses,
  });
  const content = fs.readFileSync(made.archive);
  let served = content;
  const server = http.createServer((request, response) => response.end(served));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const name = path.basename(made.archive);
  const pins = path.join(root, 'pins.json');
  fs.writeFileSync(
    pins,
    JSON.stringify({
      schema: 'urivf.skia-binaries/v1',
      archives: {
        [id]: {
          url: `http://127.0.0.1:${server.address().port}/releases/${name}`,
          bytes: content.byteLength,
          sha256: createHash('sha256').update(content).digest('hex'),
        },
      },
    }),
  );
  assert.equal(pinnedSkiaArchive('0'.repeat(32), pins), undefined);
  const pinned = pinnedSkiaArchive(id, pins);
  assert.equal(pinned.name, name);
  const directory = path.join(root, 'kept');
  fs.mkdirSync(directory);
  // One byte changed.
  served = Buffer.from(content);
  served[served.byteLength >> 1] ^= 1;
  await assert.rejects(downloadSkiaArchive(pinned, directory), /pinned digest/);
  assert.deepEqual(fs.readdirSync(directory, { recursive: true }), []);
  served = content;
  const file = await downloadSkiaArchive(pinned, directory);
  assert.equal(file, path.join(directory, name));
  assert.equal(await findSkiaArchive(directory, id), file);
  assert.deepEqual(fs.readFileSync(file), content);
});

test('the archives of this repository are pinned by address, size and digest', () => {
  const pinned = JSON.parse(
    fs.readFileSync(new URL('../eng/skia-binaries.json', import.meta.url), 'utf8'),
  );
  assert.equal(pinned.schema, 'urivf.skia-binaries/v1');
  for (const [id, archive] of Object.entries(pinned.archives)) {
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.match(
      archive.url,
      new RegExp(
        '^https://github\\.com/Dynaruid/UrivfLab/releases/download/skia-binaries-[\\w.-]+/skia-binaries-[\\w.-]+-' +
          id +
          '\\.tar\\.gz$',
      ),
    );
    assert.ok(Number.isSafeInteger(archive.bytes) && archive.bytes > 0);
    assert.match(archive.sha256, /^[0-9a-f]{64}$/);
  }
});

test('archives are kept outside the workspace unless a folder is named', (context) => {
  const root = folder(context);
  assert.equal(skiaBinariesDirectory({ URIVF_SKIA_BINARIES: root }), root);
  const usual = skiaBinariesDirectory({ ...process.env, URIVF_SKIA_BINARIES: undefined });
  assert.equal(path.basename(usual), 'skia-binaries');
  const workspace = fs.realpathSync.native(new URL('../..', import.meta.url));
  assert.ok(
    path.relative(workspace, usual).startsWith('..') ||
      path.parse(usual).root !== path.parse(workspace).root,
  );
  // An account that names no cache folder still builds: the archive stays with the workspace.
  const without = { LOCALAPPDATA: 'relative', XDG_CACHE_HOME: 'relative' };
  if (process.platform !== 'darwin')
    assert.equal(
      skiaBinariesDirectory(without),
      path.join(workspace, 'Urivf', '.cache', 'skia-binaries'),
    );
});
