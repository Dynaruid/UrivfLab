// SPDX-License-Identifier: BSD-3-Clause
// Which renderer code a page fetches. App start reaches a renderer only through the dynamic
// import of the selected backend module, so the static imports of the built SDK are followed
// here and must stay clear of both renderers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const urivf = fileURLToPath(new URL('..', import.meta.url));
const sdk = path.join(urivf, 'sdk/dist');
const browser = path.join(sdk, 'backends/browser');
/** Packages of this repository whose modules are followed, by their export maps. */
const packages = Object.fromEntries(
  [
    ['@urivf/core', urivf],
    ['@urivf/sdk', path.join(urivf, 'sdk')],
  ].map(([name, root]) => [
    name,
    { root, exports: JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).exports },
  ]),
);
const renderers = ['@urivf/skia-web', 'canvaskit-wasm', '@urivf/femtovg-web'];

const staticImport =
  /(?:^|[\n;])\s*(?:import|export)\s*(?:[\w*${}\s,]+?\s*from\s*)?(['"])([^'"\n]+)\1/g;
const dynamicImport = /\bimport\(\s*(['"])([^'"\n]+)\1\s*\)/g;

function specifiers(file) {
  const code = fs.readFileSync(file, 'utf8');
  const all = (pattern) => Array.from(code.matchAll(pattern), (match) => match[2]);
  return { fixed: all(staticImport), dynamic: all(dynamicImport) };
}

/** A file of this repository, or the bare specifier of anything else. */
function resolve(from, specifier) {
  const [target] = specifier.split('?');
  if (target.startsWith('.')) return { file: path.resolve(path.dirname(from), target) };
  for (const [name, { root, exports }] of Object.entries(packages))
    if (target.startsWith(name + '/')) {
      const entry = exports['.' + target.slice(name.length)];
      assert.equal(typeof entry, 'string', 'unknown export ' + target);
      return { file: path.join(root, entry) };
    }
  return { external: target };
}

/** Everything `entry` loads before it runs: files, packages, and what it may import later. */
function closure(entry) {
  const files = new Set(),
    externals = new Set(),
    dynamic = new Map();
  const visit = (file) => {
    if (files.has(file)) return;
    assert.ok(fs.existsSync(file), 'missing module ' + file);
    files.add(file);
    const found = specifiers(file);
    for (const specifier of found.fixed) {
      const target = resolve(file, specifier);
      if (target.file) visit(target.file);
      else externals.add(target.external);
    }
    for (const specifier of found.dynamic) dynamic.set(specifier, resolve(file, specifier));
  };
  visit(entry);
  return { files, externals, dynamic };
}

const inFolder = (folder) => (file) => !path.relative(folder, file).startsWith('..');
const reaches = ({ files, externals }, { folders = [], modules = [] }) => [
  ...[...files].filter((file) => folders.some((folder) => inFolder(folder)(file))),
  ...[...externals].filter((name) =>
    modules.some((module) => name === module || name.startsWith(module + '/')),
  ),
];
const ganesh = path.join(browser, 'ganesh');
const femtovg = path.join(browser, 'femtovg');
const skia = ['@urivf/skia-web', 'canvaskit-wasm'];

test('the import scanner sees static and dynamic imports', () => {
  const application = specifiers(path.join(sdk, 'frontend/dom/application.js'));
  assert.ok(application.fixed.includes('../../backends/browser/renderer.js'));
  const backend = specifiers(path.join(browser, 'render-backends.js'));
  assert.deepEqual(backend.dynamic.sort(), ['./femtovg/backend.js', './ganesh/backend.js']);
  const worker = specifiers(path.join(ganesh, 'render-worker-port.js'));
  assert.deepEqual(worker.dynamic, ['./renderer-worker.js?worker&url']);
});

test('app start loads no renderer before a profile is selected', () => {
  const start = closure(path.join(sdk, 'frontend/dom/application.js'));
  assert.ok(start.files.size > 50, 'the closure follows the SDK');
  assert.deepEqual(reaches(start, { folders: [ganesh, femtovg], modules: renderers }), []);
  // The two backend modules are all it may import later for rendering.
  const later = [...start.dynamic.values()]
    .filter((target) => target.file && inFolder(browser)(target.file))
    .map((target) => path.relative(browser, target.file).replaceAll('\\', '/'));
  assert.deepEqual(later.sort(), ['femtovg/backend.js', 'ganesh/backend.js']);
});

test('the common renderer modules name no renderer', () => {
  for (const name of [
    'renderer.js',
    'services.js',
    'stylesheet-fonts.js',
    'render-selection.js',
    'render-resources.js',
    'direct-display.js',
    'render-backend.js',
    'render-backends.js',
    'render-telemetry.js',
  ]) {
    const module = closure(path.join(browser, name));
    assert.deepEqual(
      reaches(module, { folders: [ganesh, femtovg], modules: renderers }),
      [],
      name + ' reaches a renderer',
    );
  }
});

test('the Ganesh backend loads nothing of femtovg', () => {
  const backend = closure(path.join(ganesh, 'backend.js'));
  assert.deepEqual(reaches(backend, { folders: [femtovg], modules: ['@urivf/femtovg-web'] }), []);
  // Its one later import is its own render worker.
  assert.deepEqual([...backend.dynamic.keys()], ['./renderer-worker.js?worker&url']);
  const worker = closure(path.join(ganesh, 'renderer-worker.js'));
  assert.deepEqual(reaches(worker, { folders: [femtovg], modules: ['@urivf/femtovg-web'] }), []);
  assert.ok(backend.externals.has('@urivf/skia-web/library'));
});

test('the femtovg backend reaches nothing of Skia, now or later', () => {
  const backend = closure(path.join(femtovg, 'backend.js'));
  assert.deepEqual(reaches(backend, { folders: [ganesh], modules: skia }), []);
  // Its one later import is the loader of its own runtime.
  assert.deepEqual([...backend.dynamic.keys()], ['@urivf/femtovg-web/loader']);
  // No module of the folder borrows from Skia, statically or dynamically.
  for (const name of fs.readdirSync(femtovg).filter((name) => name.endsWith('.js'))) {
    const module = closure(path.join(femtovg, name));
    assert.deepEqual(
      reaches(module, { folders: [ganesh], modules: skia }),
      [],
      name + ' reaches Skia',
    );
    for (const [specifier, target] of module.dynamic)
      assert.deepEqual(
        target.file
          ? reaches(closure(target.file), { folders: [ganesh], modules: skia })
          : reaches({ files: [], externals: [target.external] }, { modules: skia }),
        [],
        name + ' imports Skia through ' + specifier,
      );
  }
});

test('the femtovg backend sources name no Skia package, not even for types', () => {
  // The module that lent CanvasKit services to femtovg views is gone, with its build output.
  const sources = path.join(urivf, 'sdk/src/backends/browser/femtovg');
  assert.equal(fs.existsSync(path.join(sources, 'borrowed.ts')), false);
  assert.equal(fs.existsSync(path.join(femtovg, 'borrowed.js')), false);
  const named =
    /(?:from\s*|import\(\s*|import\s+)['"](?:@urivf\/skia-web|canvaskit-wasm)(?:\/|['"])/;
  for (const name of fs.readdirSync(sources).filter((name) => name.endsWith('.ts')))
    assert.doesNotMatch(fs.readFileSync(path.join(sources, name), 'utf8'), named, name);
  for (const name of fs.readdirSync(femtovg).filter((name) => /\.(?:js|d\.ts)$/.test(name)))
    assert.doesNotMatch(fs.readFileSync(path.join(femtovg, name), 'utf8'), named, name);
});

test('the SDK depends on no renderer, and declares both as optional peers', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(urivf, 'sdk/package.json'), 'utf8'));
  assert.equal(manifest.dependencies['canvaskit-wasm'], undefined);
  for (const name of ['@urivf/skia-web', '@urivf/femtovg-web']) {
    assert.equal(manifest.dependencies[name], undefined);
    assert.equal(typeof manifest.peerDependencies[name], 'string');
    assert.equal(manifest.peerDependenciesMeta[name]?.optional, true);
  }
  // CanvasKit's types reach the SDK through the Ganesh package, whose dependency it is.
  const skia = JSON.parse(fs.readFileSync(path.join(urivf, 'engine/skia-web/package.json')));
  assert.equal(typeof skia.dependencies['canvaskit-wasm'], 'string');
  const direct = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (
        entry.name.endsWith('.ts') &&
        /['"]canvaskit-wasm['"]/.test(fs.readFileSync(file, 'utf8'))
      )
        direct.push(path.relative(urivf, file));
    }
  };
  visit(path.join(urivf, 'sdk/src'));
  assert.deepEqual(direct, []);
});

test('the Vite entry leaves the runtime manifests to the SDK', () => {
  const client = fs.readFileSync(path.join(urivf, 'sdk/tooling/vite/src/client.mjs'), 'utf8');
  assert.doesNotMatch(client, /native-manifest\.json|manifest\.json|canvasKitManifest/);
  assert.match(client, /prepareWebGraphics\(render\)/);
});

test('the femtovg engine reaches the GPU from three files, and femtovg from two', () => {
  const rust = path.join(urivf, 'engine/femtovg-web/rust');
  const users = (crate) =>
    fs
      .readdirSync(rust)
      .filter((file) =>
        fs
          .readFileSync(path.join(rust, file), 'utf8')
          .split('\n')
          // Comments may name either.
          .some((line) => new RegExp(`\\b${crate}::`).test(line.replace(/\/\/.*/, ''))),
      )
      .sort();
  // What reads frames, plans passes and lays text out builds and runs without a GPU.
  assert.deepEqual(users('wgpu'), ['effect.rs', 'passes.rs', 'web.rs']);
  assert.deepEqual(users('femtovg'), ['passes.rs', 'web.rs']);
});
