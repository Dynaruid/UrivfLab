// SPDX-License-Identifier: BSD-3-Clause
// What an app installs, bundles and builds for its render profiles: the renderer packages of
// the profiles it declares and no other, and a native foreground only where one can be drawn.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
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
const vello = ['vello-webgpu', 'vello-webgl2'];

test("the tooling's profile table is the SDK's", () => {
  assert.deepEqual(
    webProfileRenderers,
    Object.fromEntries(Object.entries(webRenderProfiles).map(([id, p]) => [id, p.renderer])),
  );
  assert.equal(defaultWebProfile, 'ganesh-webgl2');
  assert.deepEqual(Object.keys(rendererPackages).sort(), ['skia-ganesh', 'vello-gpu']);
});

test('an app installs the renderer packages of its profiles and no other', () => {
  for (const [profiles, packages] of [
    [undefined, ['@urivf/skia-web']],
    [ganesh, ['@urivf/skia-web']],
    [['vello-webgpu'], ['@urivf/vello-web']],
    [['vello-webgl2'], ['@urivf/vello-web']],
    [vello, ['@urivf/vello-web']],
    [
      ['vello-webgl2', 'ganesh-webgl2'],
      ['@urivf/skia-web', '@urivf/vello-web'],
    ],
  ]) {
    const config = profiles ? { renderProfiles: profiles } : {};
    const supplied = suppliedRenderers(config);
    assert.deepEqual(supplied.packages, packages, String(profiles));
    assert.equal(supplied.ganesh, packages.includes('@urivf/skia-web'));
    assert.equal(supplied.vello, packages.includes('@urivf/vello-web'));
    const build = renderSupply(config);
    assert.deepEqual(build.packages, packages);
    assert.deepEqual(
      build.excluded,
      Object.values(rendererPackages).filter((name) => !packages.includes(name)),
    );
    assert.equal(build.profile, (profiles ?? ganesh)[0]);
  }
  assert.throws(() => suppliedRenderers({ renderProfiles: ['vello-metal'] }), /vello-metal/);
});

const viewApp = (renderProfiles, windows, platforms) => ({
  ...(renderProfiles ? { renderProfiles } : {}),
  ...(platforms ? { platforms } : {}),
  targets: { native: { windows } },
});

test('a Vello-only app gets no Skia foreground, and its native build says why', () => {
  const windows = [{ label: 'main', windowsPlatformViews: ['urivf.win32.edit'] }];
  const both = viewApp([...vello, ...ganesh], windows);
  assert.deepEqual(platformViewSystems(both), ['windows']);
  assert.ok(featureNames(both).includes(foregroundName));
  assert.ok(!featureNames(both, 'web').includes(foregroundName));
  assert.equal(nativeForegroundRefusal(both), undefined);
  // The default profile is Ganesh.
  assert.ok(featureNames(viewApp(undefined, windows)).includes(foregroundName));

  const alone = viewApp(vello, [
    { label: 'main', androidPlatformViews: true, applePlatformViews: true },
  ]);
  assert.deepEqual(platformViewSystems(alone), ['android', 'macos', 'ios']);
  assert.ok(!featureNames(alone).includes(foregroundName));
  const reason = nativeForegroundRefusal(alone);
  assert.match(reason, /only Vello profiles/);
  assert.match(reason, /android, macos, ios/);
  assert.match(reason, /@urivf\/skia-foreground/);
  assert.match(reason, /ganesh-webgl2/);

  // Views on a platform the app does not build for are no reason to refuse.
  assert.equal(nativeForegroundRefusal(viewApp(vello, windows, ['web', 'android'])), undefined);
  assert.equal(nativeForegroundRefusal(viewApp(vello, [{ label: 'main' }])), undefined);
});

test('the Tauri host refuses a Vello-only app with OS controls before it builds anything', () => {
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
  const plain = created('Default');
  assert.equal(plain.urivf.renderProfiles, undefined);
  assert.deepEqual(renderers(plain), ['@urivf/skia-web']);
  const gpu = created('Vello', vello);
  assert.deepEqual(gpu.urivf.renderProfiles, vello);
  assert.deepEqual(renderers(gpu), ['@urivf/vello-web']);
  const mixed = created('Mixed', ['vello-webgpu', 'ganesh-webgl2']);
  assert.deepEqual(renderers(mixed), ['@urivf/skia-web', '@urivf/vello-web']);
  assert.throws(() => created('Unknown', ['vello-metal']));
});
