// SPDX-License-Identifier: BSD-3-Clause
// What an app installs, bundles and builds for its render profiles: the renderer packages of
// the profiles it declares and no other, and a native foreground only where one can be drawn.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as sksl from '@urivf/core/internal/ui/skia-shaders';
import backdrop from '../src/ui/effects/backdrop-mix.effect.ts';
import blurResample from '../src/ui/effects/skia-blur-resample.effect.ts';
import boundedBlur from '../src/ui/effects/bounded-blur.effect.ts';
import gaussianPass from '../src/ui/effects/skia-variable-blur.effect.ts';
import identity from '../src/ui/effects/passthrough.effect.ts';
import mixLevelsPass from '../src/ui/effects/variable-blur-mix.effect.ts';
import { variableBlurSources } from '../engine/graphite-web/dist/variable-blur.js';
import { webRenderProfiles } from '../sdk/dist/runtime/render-profiles.js';
import {
  defaultWebProfile,
  rendererPackages,
  suppliedRenderers,
  webProfileRenderers,
} from '../sdk/tooling/contracts/src/web-runtime.mjs';
import {
  featureNames,
  foregroundName,
  nativeForegroundRefusal,
  platformViewSystems,
} from '../sdk/tooling/contracts/src/feature-packages.mjs';
import { renderSupply } from '../sdk/tooling/vite/src/runner.mjs';
import { createApp } from '../sdk/tooling/cli/src/create-app.mjs';

const urivf = fileURLToPath(new URL('..', import.meta.url));
const ganesh = ['ganesh-webgl2'];
const palettev = ['palettev-webgpu', 'palettev-webgl2'];
const graphite = ['graphite-webgpu'];

test("the tooling's profile table is the SDK's", () => {
  assert.deepEqual(
    webProfileRenderers,
    Object.fromEntries(Object.entries(webRenderProfiles).map(([id, p]) => [id, p.renderer])),
  );
  assert.equal(defaultWebProfile, 'ganesh-webgl2');
  assert.deepEqual(Object.keys(rendererPackages).sort(), [
    'palettev-wgpu',
    'skia-ganesh',
    'skia-graphite',
  ]);
});

test('an app installs the renderer packages of its profiles and no other', () => {
  for (const [profiles, packages] of [
    [undefined, ['@urivf/skia-web']],
    [ganesh, ['@urivf/skia-web']],
    [['palettev-webgpu'], ['@urivf/palettev-web']],
    [['palettev-webgl2'], ['@urivf/palettev-web']],
    [palettev, ['@urivf/palettev-web']],
    [
      ['palettev-webgl2', 'ganesh-webgl2'],
      ['@urivf/skia-web', '@urivf/palettev-web'],
    ],
    [graphite, ['@urivf/graphite-web']],
    [
      ['graphite-webgpu', 'ganesh-webgl2'],
      ['@urivf/skia-web', '@urivf/graphite-web'],
    ],
    [
      [...ganesh, ...palettev, ...graphite],
      ['@urivf/skia-web', '@urivf/palettev-web', '@urivf/graphite-web'],
    ],
  ]) {
    const config = profiles ? { renderProfiles: profiles } : {};
    const supplied = suppliedRenderers(config);
    assert.deepEqual(supplied.packages, packages, String(profiles));
    assert.equal(supplied.ganesh, packages.includes('@urivf/skia-web'));
    assert.equal(supplied.palettev, packages.includes('@urivf/palettev-web'));
    assert.equal(supplied.graphite, packages.includes('@urivf/graphite-web'));
    const build = renderSupply(config);
    assert.deepEqual(build.packages, packages);
    assert.deepEqual(
      build.excluded,
      Object.values(rendererPackages).filter((name) => !packages.includes(name)),
    );
    assert.equal(build.profile, (profiles ?? ganesh)[0]);
  }
  assert.throws(() => suppliedRenderers({ renderProfiles: ['palettev-metal'] }), /palettev-metal/);
});

const viewApp = (renderProfiles, windows, platforms) => ({
  ...(renderProfiles ? { renderProfiles } : {}),
  ...(platforms ? { platforms } : {}),
  targets: { native: { windows } },
});

test('a palettev-only app gets no Skia foreground, and its native build says why', () => {
  const windows = [{ label: 'main', windowsPlatformViews: ['urivf.win32.edit'] }];
  const both = viewApp([...palettev, ...ganesh], windows);
  assert.deepEqual(platformViewSystems(both), ['windows']);
  assert.ok(featureNames(both).includes(foregroundName));
  assert.ok(!featureNames(both, 'web').includes(foregroundName));
  assert.equal(nativeForegroundRefusal(both), undefined);
  // Skia records the foreground of a Graphite view as it does that of a Ganesh one.
  for (const profiles of [graphite, [...palettev, ...graphite]]) {
    const app = viewApp(profiles, windows);
    assert.ok(featureNames(app).includes(foregroundName));
    assert.ok(!featureNames(app, 'web').includes(foregroundName));
    assert.equal(nativeForegroundRefusal(app), undefined);
  }
  // The default profile is Ganesh.
  assert.ok(featureNames(viewApp(undefined, windows)).includes(foregroundName));

  const alone = viewApp(palettev, [
    { label: 'main', androidPlatformViews: true, applePlatformViews: true },
  ]);
  assert.deepEqual(platformViewSystems(alone), ['android', 'macos', 'ios']);
  assert.ok(!featureNames(alone).includes(foregroundName));
  const reason = nativeForegroundRefusal(alone);
  assert.match(reason, /only palettev profiles/);
  assert.match(reason, /android, macos, ios/);
  assert.match(reason, /@urivf\/skia-foreground/);
  assert.match(reason, /ganesh-webgl2 or graphite-webgpu/);

  // Views on a platform the app does not build for are no reason to refuse.
  assert.equal(nativeForegroundRefusal(viewApp(palettev, windows, ['web', 'android'])), undefined);
  assert.equal(nativeForegroundRefusal(viewApp(palettev, [{ label: 'main' }])), undefined);
});

test('the Tauri host refuses a palettev-only app with OS controls before it builds anything', () => {
  const host = fs.readFileSync(path.join(urivf, 'sdk/tooling/cli/src/tauri-host.mjs'), 'utf8');
  const start = host.indexOf('export function inspectTauriBackend(');
  assert.ok(start > 0);
  const body = host.slice(start, host.indexOf('\n}\n', start));
  assert.ok(
    body.indexOf('nativeForegroundRefusal(') < body.indexOf('inspectBackend('),
    'the refusal comes first',
  );
});

test('urivf create installs the renderer of the profiles it is given', (t) => {
  const parent = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'urivf-create-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const created = (name, renderProfiles) => {
    const directory = path.join(parent, name);
    createApp(directory, {
      name: 'Renderer' + name,
      designs: [],
      platforms: ['web'],
      noBackend: true,
      ...(renderProfiles ? { renderProfiles } : {}),
    });
    return JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  };
  const renderers = (manifest) =>
    Object.keys(manifest.dependencies).filter((name) =>
      Object.values(rendererPackages).includes(name),
    );
  // The template lists Ganesh, which stays the default, and Graphite.
  const plain = created('Default');
  assert.deepEqual(plain.urivf.renderProfiles, [...ganesh, ...graphite]);
  assert.deepEqual(renderers(plain), ['@urivf/skia-web', '@urivf/graphite-web']);
  const single = created('Ganesh', ganesh);
  assert.deepEqual(single.urivf.renderProfiles, ganesh);
  assert.deepEqual(renderers(single), ['@urivf/skia-web']);
  const gpu = created('palettev', palettev);
  assert.deepEqual(gpu.urivf.renderProfiles, palettev);
  assert.deepEqual(renderers(gpu), ['@urivf/palettev-web']);
  const mixed = created('Mixed', ['palettev-webgpu', 'ganesh-webgl2']);
  assert.deepEqual(renderers(mixed), ['@urivf/skia-web', '@urivf/palettev-web']);
  const own = created('Graphite', graphite);
  assert.deepEqual(own.urivf.renderProfiles, graphite);
  assert.deepEqual(renderers(own), ['@urivf/graphite-web']);
  assert.throws(() => created('Unknown', ['palettev-metal']));
});

/** The files under a folder, from it, without what builds and installs put there. */
function sourceFiles(folder) {
  if (!fs.existsSync(folder)) return [];
  const skipped = new Set(['node_modules', 'dist', '.urivf', '.cache']);
  return fs
    .readdirSync(folder, { withFileTypes: true })
    .filter((entry) => !skipped.has(entry.name))
    .flatMap((entry) =>
      entry.isDirectory()
        ? sourceFiles(path.join(folder, entry.name)).map((file) => entry.name + '/' + file)
        : [entry.name],
    );
}

test('every shader has one WGSL source, and its owner alone the module built from it', () => {
  const repository = path.join(urivf, '..');
  const children = (folder) =>
    fs
      .readdirSync(path.join(repository, folder), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => folder + '/' + entry.name);
  const sdk = ['Urivf', ...children('Urivf/engine'), ...children('packages')];
  const definitions = new Map();
  for (const owner of [...sdk, ...children('sample')]) {
    const root = path.join(repository, owner);
    const shaders = sourceFiles(path.join(root, 'assets/shaders'));
    // Nobody writes SkSL or GLSL beside the WGSL, or keeps what a compiler wrote from it.
    assert.deepEqual(
      shaders.filter((file) => !/\.(?:wgsl|effect\.json)$/.test(file)),
      [],
      owner,
    );
    const names = shaders.filter((file) => file.endsWith('.effect.json'));
    if (names.length) definitions.set(owner, names);
    // No build reads an SkSL file any more, so no source may import one.
    for (const file of sourceFiles(path.join(root, 'src')))
      if (/\.[cm]?[jt]sx?$/.test(file) && !file.endsWith('.effect.ts'))
        assert.doesNotMatch(
          fs.readFileSync(path.join(root, 'src', file), 'utf8'),
          /\.sksl(?:\?raw)?['"`]/,
          owner + '/src/' + file,
        );
  }
  // The effects of the tests are compiled where a test needs them.
  assert.deepEqual(
    sourceFiles(path.join(urivf, 'tests/effects')).filter(
      (file) => !/\.(?:wgsl|effect\.json)$/.test(file),
    ),
    ['compile.ts'],
  );
  // Core has the effects both Skia renderers run; neither has a copy.
  assert.deepEqual(
    [...definitions.keys()].filter((owner) => sdk.includes(owner)),
    ['Urivf', 'Urivf/engine/graphite-web', 'packages/material'],
  );
  assert.deepEqual(definitions.get('Urivf/engine/graphite-web'), ['shadow_falloff.effect.json']);
  assert.deepEqual(definitions.get('packages/material'), ['ink_sparkle.effect.json']);
  const assets = new Map();
  for (const owner of sdk) {
    const output = path.join(
      repository,
      owner,
      owner === 'Urivf' ? 'src/ui/effects' : 'src/effects',
    );
    const moduleName = (file) => file.replace(/\.effect\.json$/, '.effect.ts').replaceAll('_', '-');
    const found = fs.existsSync(output)
      ? fs.readdirSync(output).filter((file) => file.endsWith('.effect.ts'))
      : [];
    assert.deepEqual(found.sort(), (definitions.get(owner) ?? []).map(moduleName).sort(), owner);
    for (const file of definitions.get(owner) ?? []) {
      const definition = JSON.parse(
        fs.readFileSync(path.join(repository, owner, 'assets/shaders', file), 'utf8'),
      );
      const module = fs.readFileSync(path.join(output, moduleName(file)), 'utf8');
      assert.ok(
        module.startsWith('// Generated by urivf-wgsl from assets/shaders/' + file + ';'),
        owner + '/' + file,
      );
      assert.ok(module.includes('"assetId": ' + JSON.stringify(definition.assetId)), file);
      assert.equal(assets.get(definition.assetId), undefined, definition.assetId);
      assets.set(definition.assetId, owner);
    }
  }
});

test('Ganesh and Graphite run the SkSL the build writes from the WGSL of Core', () => {
  const written = [
    [sksl.backdropMix, backdrop, ['original', 'filtered']],
    [sksl.boundedBlurSource, boundedBlur, ['input_image']],
    [sksl.passthrough, identity, ['input_image']],
    [sksl.resample, blurResample, ['input_image']],
    [sksl.gaussian, gaussianPass, ['input_image']],
    [sksl.mixLevels, mixLevelsPass, ['fine', 'coarse']],
  ];
  for (const [source, effect, children] of written) {
    assert.equal(source, effect.skia.source, effect.assetId);
    assert.deepEqual(effect.skia.bindings.children, children, effect.assetId);
    assert.equal(effect.skia.coordinates, 'local', effect.assetId);
  }
  assert.deepEqual(variableBlurSources, [sksl.resample, sksl.gaussian, sksl.mixLevels]);
});
