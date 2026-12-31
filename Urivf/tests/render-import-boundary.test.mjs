// SPDX-License-Identifier: BSD-3-Clause
// Which renderer code a page fetches. App start reaches a renderer only through the dynamic
// import of the selected backend module, so the static imports of the built SDK are followed
// here and must stay clear of every renderer.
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
const renderers = [
  '@urivf/skia-web',
  'canvaskit-wasm',
  '@urivf/palettev-web',
  '@urivf/graphite-web',
];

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
const palettev = path.join(browser, 'palettev');
const graphite = path.join(browser, 'graphite');
/** What the two renderers that ship as Wasm modules share. Ganesh takes nothing of it. */
const engine = path.join(browser, 'engine');
const rendererFolders = [ganesh, palettev, graphite, engine];
const skia = ['@urivf/skia-web', 'canvaskit-wasm'];
const backendModules = ['ganesh/backend.js', 'graphite/backend.js', 'palettev/backend.js'];

test('the import scanner sees static and dynamic imports', () => {
  const application = specifiers(path.join(sdk, 'frontend/dom/application.js'));
  assert.ok(application.fixed.includes('../../backends/browser/renderer.js'));
  const backend = specifiers(path.join(browser, 'render-backends.js'));
  assert.deepEqual(
    backend.dynamic.sort(),
    backendModules.map((name) => './' + name),
  );
  const worker = specifiers(path.join(ganesh, 'render-worker-port.js'));
  assert.deepEqual(worker.dynamic, ['./renderer-worker.js?worker&url']);
});

test('app start loads no renderer before a profile is selected', () => {
  const start = closure(path.join(sdk, 'frontend/dom/application.js'));
  assert.ok(start.files.size > 50, 'the closure follows the SDK');
  assert.deepEqual(reaches(start, { folders: rendererFolders, modules: renderers }), []);
  // The backend modules are all it may import later for rendering.
  const later = [...start.dynamic.values()]
    .filter((target) => target.file && inFolder(browser)(target.file))
    .map((target) => path.relative(browser, target.file).replaceAll('\\', '/'));
  assert.deepEqual(later.sort(), backendModules);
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
      reaches(module, { folders: rendererFolders, modules: renderers }),
      [],
      name + ' reaches a renderer',
    );
  }
});

test('the Ganesh backend loads nothing of another renderer', () => {
  const others = {
    folders: [palettev, graphite, engine],
    modules: ['@urivf/palettev-web', '@urivf/graphite-web'],
  };
  const backend = closure(path.join(ganesh, 'backend.js'));
  assert.deepEqual(reaches(backend, others), []);
  // Its one later import is its own render worker.
  assert.deepEqual([...backend.dynamic.keys()], ['./renderer-worker.js?worker&url']);
  const worker = closure(path.join(ganesh, 'renderer-worker.js'));
  assert.deepEqual(reaches(worker, others), []);
  assert.ok(backend.externals.has('@urivf/skia-web/library'));
});

for (const { name, folder, loader, other, otherModule } of [
  {
    name: 'palettev',
    folder: palettev,
    loader: '@urivf/palettev-web/loader',
    other: graphite,
    otherModule: '@urivf/graphite-web',
  },
  {
    name: 'Graphite',
    folder: graphite,
    loader: '@urivf/graphite-web/loader',
    other: palettev,
    otherModule: '@urivf/palettev-web',
  },
]) {
  const foreign = { folders: [ganesh, other], modules: [...skia, otherModule] };
  test(`the ${name} backend reaches nothing of CanvasKit or the other module, now or later`, () => {
    const backend = closure(path.join(folder, 'backend.js'));
    assert.deepEqual(reaches(backend, foreign), []);
    // Its one later import is the loader of its own runtime.
    assert.deepEqual([...backend.dynamic.keys()], [loader]);
    // No module of either folder borrows from them, statically or dynamically.
    for (const directory of [folder, engine])
      for (const file of fs.readdirSync(directory).filter((entry) => entry.endsWith('.js'))) {
        const module = closure(path.join(directory, file));
        assert.deepEqual(reaches(module, foreign), [], file + ' reaches another renderer');
        for (const [specifier, target] of module.dynamic)
          assert.deepEqual(
            target.file
              ? reaches(closure(target.file), foreign)
              : reaches({ files: [], externals: [target.external] }, foreign),
            [],
            file + ' imports another renderer through ' + specifier,
          );
      }
  });
}

test('the sources of the Wasm backends name no CanvasKit package, not even for types', () => {
  const named =
    /(?:from\s*|import\(\s*|import\s+)['"](?:@urivf\/skia-web|canvaskit-wasm)(?:\/|['"])/;
  for (const folder of ['palettev', 'graphite', 'engine']) {
    const sources = path.join(urivf, 'sdk/src/backends/browser', folder);
    for (const name of fs.readdirSync(sources).filter((name) => name.endsWith('.ts')))
      assert.doesNotMatch(fs.readFileSync(path.join(sources, name), 'utf8'), named, name);
    const built = path.join(browser, folder);
    for (const name of fs.readdirSync(built).filter((name) => /\.(?:js|d\.ts)$/.test(name)))
      assert.doesNotMatch(fs.readFileSync(path.join(built, name), 'utf8'), named, name);
  }
});

test('the SDK depends on no renderer, and declares each as an optional peer', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(urivf, 'sdk/package.json'), 'utf8'));
  assert.equal(manifest.dependencies['canvaskit-wasm'], undefined);
  for (const name of ['@urivf/skia-web', '@urivf/palettev-web', '@urivf/graphite-web']) {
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

test('the palettev engine reaches the GPU from three files, and palettev from two', () => {
  const rust = path.join(urivf, 'engine/palettev-web/rust');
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
  assert.deepEqual(users('palettev'), ['passes.rs', 'web.rs']);
});
