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
const femtovg = ['femtovg-webgpu', 'femtovg-webgl2'];
const graphite = ['graphite-webgpu'];

test("the tooling's profile table is the SDK's", () => {
  assert.deepEqual(
    webProfileRenderers,
    Object.fromEntries(Object.entries(webRenderProfiles).map(([id, p]) => [id, p.renderer])),
  );
  assert.equal(defaultWebProfile, 'ganesh-webgl2');
  assert.deepEqual(Object.keys(rendererPackages).sort(), [
    'femtovg-wgpu',
    'skia-ganesh',
    'skia-graphite',
  ]);
});

test('an app installs the renderer packages of its profiles and no other', () => {
  for (const [profiles, packages] of [
    [undefined, ['@urivf/skia-web']],
    [ganesh, ['@urivf/skia-web']],
    [['femtovg-webgpu'], ['@urivf/femtovg-web']],
    [['femtovg-webgl2'], ['@urivf/femtovg-web']],
    [femtovg, ['@urivf/femtovg-web']],
    [
      ['femtovg-webgl2', 'ganesh-webgl2'],
      ['@urivf/skia-web', '@urivf/femtovg-web'],
    ],
    [graphite, ['@urivf/graphite-web']],
    [
      ['graphite-webgpu', 'ganesh-webgl2'],
      ['@urivf/skia-web', '@urivf/graphite-web'],
    ],
    [
      [...ganesh, ...femtovg, ...graphite],
      ['@urivf/skia-web', '@urivf/femtovg-web', '@urivf/graphite-web'],
    ],
  ]) {
    const config = profiles ? { renderProfiles: profiles } : {};
    const supplied = suppliedRenderers(config);
    assert.deepEqual(supplied.packages, packages, String(profiles));
    assert.equal(supplied.ganesh, packages.includes('@urivf/skia-web'));
    assert.equal(supplied.femtovg, packages.includes('@urivf/femtovg-web'));
    assert.equal(supplied.graphite, packages.includes('@urivf/graphite-web'));
    const build = renderSupply(config);
    assert.deepEqual(build.packages, packages);
    assert.deepEqual(
      build.excluded,
      Object.values(rendererPackages).filter((name) => !packages.includes(name)),
    );
    assert.equal(build.profile, (profiles ?? ganesh)[0]);
  }
  assert.throws(() => suppliedRenderers({ renderProfiles: ['femtovg-metal'] }), /femtovg-metal/);
});

const viewApp = (renderProfiles, windows, platforms) => ({
  ...(renderProfiles ? { renderProfiles } : {}),
  ...(platforms ? { platforms } : {}),
  targets: { native: { windows } },
});

test('a femtovg-only app gets no Skia foreground, and its native build says why', () => {
  const windows = [{ label: 'main', windowsPlatformViews: ['urivf.win32.edit'] }];
  const both = viewApp([...femtovg, ...ganesh], windows);
  assert.deepEqual(platformViewSystems(both), ['windows']);
  assert.ok(featureNames(both).includes(foregroundName));
  assert.ok(!featureNames(both, 'web').includes(foregroundName));
  assert.equal(nativeForegroundRefusal(both), undefined);
  // Skia records the foreground of a Graphite view as it does that of a Ganesh one.
  for (const profiles of [graphite, [...femtovg, ...graphite]]) {
    const app = viewApp(profiles, windows);
    assert.ok(featureNames(app).includes(foregroundName));
    assert.ok(!featureNames(app, 'web').includes(foregroundName));
    assert.equal(nativeForegroundRefusal(app), undefined);
  }
  // The default profile is Ganesh.
  assert.ok(featureNames(viewApp(undefined, windows)).includes(foregroundName));

  const alone = viewApp(femtovg, [
    { label: 'main', androidPlatformViews: true, applePlatformViews: true },
  ]);
  assert.deepEqual(platformViewSystems(alone), ['android', 'macos', 'ios']);
  assert.ok(!featureNames(alone).includes(foregroundName));
  const reason = nativeForegroundRefusal(alone);
  assert.match(reason, /only femtovg profiles/);
  assert.match(reason, /android, macos, ios/);
  assert.match(reason, /@urivf\/skia-foreground/);
  assert.match(reason, /ganesh-webgl2 or graphite-webgpu/);

  // Views on a platform the app does not build for are no reason to refuse.
  assert.equal(nativeForegroundRefusal(viewApp(femtovg, windows, ['web', 'android'])), undefined);
  assert.equal(nativeForegroundRefusal(viewApp(femtovg, [{ label: 'main' }])), undefined);
});

test('the Tauri host refuses a femtovg-only app with OS controls before it builds anything', () => {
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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-create-'));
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
  const gpu = created('femtovg', femtovg);
  assert.deepEqual(gpu.urivf.renderProfiles, femtovg);
  assert.deepEqual(renderers(gpu), ['@urivf/femtovg-web']);
  const mixed = created('Mixed', ['femtovg-webgpu', 'ganesh-webgl2']);
  assert.deepEqual(renderers(mixed), ['@urivf/skia-web', '@urivf/femtovg-web']);
  const own = created('Graphite', graphite);
  assert.deepEqual(own.urivf.renderProfiles, graphite);
  assert.deepEqual(renderers(own), ['@urivf/graphite-web']);
  assert.throws(() => created('Unknown', ['femtovg-metal']));
});

test('Core embeds the shared SkSL once for Ganesh and Graphite', () => {
  // Nobody writes SkSL beside the WGSL, in Core or in the renderers that are Skia.
  for (const root of ['', 'engine/skia-web', 'engine/graphite-web']) {
    const folder = path.join(urivf, root, 'assets/shaders');
    const files = fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }) : [];
    assert.deepEqual(
      files.filter((file) => file.endsWith('.sksl')),
      [],
      folder,
    );
  }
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
