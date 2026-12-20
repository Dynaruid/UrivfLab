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
const renderers = ['@urivf/skia-web', 'canvaskit-wasm', '@urivf/vello-web'];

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
const vello = path.join(browser, 'vello');
const skia = ['@urivf/skia-web', 'canvaskit-wasm'];

test('the import scanner sees static and dynamic imports', () => {
  const application = specifiers(path.join(sdk, 'frontend/dom/application.js'));
  assert.ok(application.fixed.includes('../../backends/browser/renderer.js'));
  const backend = specifiers(path.join(browser, 'render-backends.js'));
  assert.deepEqual(backend.dynamic.sort(), ['./ganesh/backend.js', './vello/backend.js']);
  const worker = specifiers(path.join(ganesh, 'render-worker-port.js'));
  assert.deepEqual(worker.dynamic, ['./renderer-worker.js?worker&url']);
});

test('app start loads no renderer before a profile is selected', () => {
  const start = closure(path.join(sdk, 'frontend/dom/application.js'));
  assert.ok(start.files.size > 50, 'the closure follows the SDK');
  assert.deepEqual(reaches(start, { folders: [ganesh, vello], modules: renderers }), []);
  // The two backend modules are all it may import later for rendering.
  const later = [...start.dynamic.values()]
    .filter((target) => target.file && inFolder(browser)(target.file))
    .map((target) => path.relative(browser, target.file).replaceAll('\\', '/'));
  assert.deepEqual(later.sort(), ['ganesh/backend.js', 'vello/backend.js']);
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
      reaches(module, { folders: [ganesh, vello], modules: renderers }),
      [],
      name + ' reaches a renderer',
    );
  }
});

test('the Ganesh backend loads nothing of Vello', () => {
  const backend = closure(path.join(ganesh, 'backend.js'));
  assert.deepEqual(reaches(backend, { folders: [vello], modules: ['@urivf/vello-web'] }), []);
  // Its one later import is its own render worker.
  assert.deepEqual([...backend.dynamic.keys()], ['./renderer-worker.js?worker&url']);
  const worker = closure(path.join(ganesh, 'renderer-worker.js'));
  assert.deepEqual(reaches(worker, { folders: [vello], modules: ['@urivf/vello-web'] }), []);
  assert.ok(backend.externals.has('@urivf/skia-web/library'));
});

test('the Vello backend reaches Skia only through its borrowing module', () => {
  const backend = closure(path.join(vello, 'backend.js'));
  assert.deepEqual(reaches(backend, { folders: [ganesh], modules: skia }), []);
  assert.deepEqual([...backend.dynamic.keys()].sort(), [
    './borrowed.js',
    '@urivf/vello-web/loader',
  ]);
  // Every other module of the folder stays clear of Skia, statically and dynamically.
  for (const name of fs.readdirSync(vello).filter((name) => name.endsWith('.js'))) {
    const module = closure(path.join(vello, name));
    const found = reaches(module, { folders: [ganesh], modules: skia });
    if (name === 'borrowed.js') assert.ok(found.length > 0, 'the borrowing module reaches Skia');
    else assert.deepEqual(found, [], name + ' reaches Skia');
    for (const [specifier, target] of module.dynamic)
      if (target.file && reaches(closure(target.file), { folders: [ganesh], modules: skia }).length)
        assert.equal(specifier, './borrowed.js', name + ' imports Skia through ' + specifier);
  }
});

test('the Vite entry leaves the runtime manifests to the SDK', () => {
  const client = fs.readFileSync(path.join(urivf, 'sdk/tooling/vite/src/client.mjs'), 'utf8');
  assert.doesNotMatch(client, /native-manifest\.json|manifest\.json|canvasKitManifest/);
  assert.match(client, /prepareWebGraphics\(render\)/);
});
