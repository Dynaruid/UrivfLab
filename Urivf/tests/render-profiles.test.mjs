// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkVelloManifest, loadVello } from '../engine/vello-web/dist/loader.js';
import {
  selectWebRender,
  WebRenderProfileError,
} from '../sdk/dist/backends/browser/render-selection.js';
import { createProviderRegistry } from '../sdk/dist/runtime/providers.js';
import {
  defaultWebRenderProfile,
  defineRenderProfiles,
  webRenderProfiles,
} from '../sdk/dist/runtime/render-profiles.js';
import {
  checkVelloRuntimeManifest,
  readVelloRuntime,
} from '../sdk/tooling/contracts/src/web-runtime.mjs';

const canvasKitManifest = { files: [{ id: 'canvaskit.js' }, { id: 'canvaskit.wasm' }] };
const velloManifest = JSON.parse(
  fs.readFileSync(new URL('../engine/vello-web/dist/runtime/manifest.json', import.meta.url)),
);
const velloRoot = new URL('https://app.example/demo/runtime/vello/');
const all = ['ganesh-webgl2', 'vello-webgpu', 'vello-webgl2'];
const supply = { renderProfiles: all, canvasKitManifest, velloRoot, velloManifest };

async function rejection(promise) {
  const error = await promise.then(
    () => undefined,
    (reason) => reason,
  );
  assert.ok(error instanceof WebRenderProfileError, 'expected a render profile error');
  return error;
}

test('the provider registry describes each Web render profile from one table', () => {
  const registry = createProviderRegistry();
  assert.equal(defaultWebRenderProfile, 'ganesh-webgl2');
  assert.equal(registry.profile('web').id, 'ganesh-webgl2');
  for (const [id, expected] of Object.entries(webRenderProfiles)) {
    const { identity, qualification } = registry.profile('web', id);
    assert.deepEqual(
      {
        renderer: identity.renderer,
        gpuBackend: identity.gpuBackend,
        gpuImplementation: identity.gpuImplementation,
      },
      expected,
    );
    if (expected.renderer === 'vello-gpu') assert.equal(qualification.status, 'notVerified');
  }
});

test('a Vello profile is selected only with the files of both runtimes', () => {
  const registry = createProviderRegistry();
  const environment = { os: 'browser', architecture: 'wasm32' };
  assert.throws(
    () =>
      registry.select('web', 'vello-webgpu', {
        ...environment,
        artifacts: ['canvaskit.js', 'canvaskit.wasm'],
      }),
    /Missing provider artifact: vello-web\.mjs/,
  );
  assert.equal(
    registry.select('web', 'vello-webgl2', {
      ...environment,
      artifacts: ['canvaskit.js', 'canvaskit.wasm', 'vello-web.mjs', 'vello-web.wasm'],
    }).identity.gpuBackend,
    'webgl2',
  );
});

test('urivf.renderProfiles lists distinct known profiles', () => {
  assert.deepEqual(defineRenderProfiles(['vello-webgl2', 'ganesh-webgl2']), [
    'vello-webgl2',
    'ganesh-webgl2',
  ]);
  for (const invalid of [[], 'vello-webgpu', ['vello-metal'], ['ganesh-webgl2', 'ganesh-webgl2']])
    assert.throws(() => defineRenderProfiles(invalid), /urivf\.renderProfiles/);
});

test('a view uses the app default unless it names a supplied profile', async () => {
  const single = await selectWebRender({ canvasKitManifest }, undefined, undefined);
  assert.equal(single.profile.id, 'ganesh-webgl2');
  assert.deepEqual(single.suppliedProfiles, ['ganesh-webgl2']);
  assert.equal(single.vello, undefined);

  const first = await selectWebRender(
    { ...supply, renderProfiles: ['vello-webgl2', 'ganesh-webgl2'] },
    undefined,
    undefined,
  );
  assert.equal(first.profile.id, 'vello-webgl2');
  assert.equal(first.requestedProfile, undefined);
  assert.equal(first.vello.api, 'webgl2');

  const explicit = await selectWebRender(supply, 'vello-webgpu', 'auto');
  assert.equal(explicit.profile.identity.renderer, 'vello-gpu');
  assert.equal(explicit.requestedMode, 'auto');
  assert.equal(explicit.renderMode, 'direct');
  assert.deepEqual(explicit.vello, {
    api: 'webgpu',
    supply: { root: velloRoot, manifest: velloManifest },
  });
  assert.deepEqual(explicit.alternatives, ['ganesh-webgl2', 'vello-webgl2']);

  const worker = await selectWebRender(supply, 'ganesh-webgl2', 'worker-shared');
  assert.equal(worker.renderMode, 'worker-shared');
  assert.equal(worker.vello, undefined);
});

test('selection rejects profiles and modes the build cannot run', async () => {
  const unsupplied = await rejection(selectWebRender({ canvasKitManifest }, 'vello-webgpu'));
  assert.equal(unsupplied.stage, 'selection');
  assert.match(unsupplied.message, /does not supply its runtime files/);
  assert.deepEqual(unsupplied.alternatives, ['ganesh-webgl2']);

  const unknown = await rejection(selectWebRender(supply, 'vello-metal'));
  assert.match(
    unknown.message,
    /the profile is unknown.*ganesh-webgl2, vello-webgpu, vello-webgl2/,
  );

  for (const mode of ['worker-transfer', 'worker-shared']) {
    const worker = await rejection(selectWebRender(supply, 'vello-webgl2', mode));
    assert.equal(worker.profile, 'vello-webgl2');
    assert.match(worker.message, /Ganesh render worker.*use direct or auto/);
  }

  const incomplete = await rejection(
    selectWebRender(
      { ...supply, velloManifest: { ...velloManifest, files: velloManifest.files.slice(0, 1) } },
      'vello-webgpu',
    ),
  );
  assert.match(incomplete.message, /Missing provider artifact: vello-web\.wasm/);
});

test('the built Vello runtime matches its manifest', () => {
  checkVelloRuntimeManifest(velloManifest);
  assert.equal(
    checkVelloManifest(velloRoot, velloManifest),
    velloManifest.files.map((file) => file.sha256).join('/'),
  );
  const { manifest, runtime, licenses } = readVelloRuntime(
    fileURLToPath(new URL('../..', import.meta.url)),
  );
  assert.deepEqual(manifest, velloManifest);
  assert.deepEqual(
    runtime.map(({ file }) => file.id),
    ['vello-web.mjs', 'vello-web.wasm'],
  );
  assert.ok(fs.statSync(licenses.notices).size > 0);
  for (const broken of [
    { ...velloManifest, abi: velloManifest.abi + 1 },
    { ...velloManifest, files: [...velloManifest.files].reverse() },
    {
      ...velloManifest,
      files: [{ ...velloManifest.files[0], sha256: 'zz' }, velloManifest.files[1]],
    },
  ]) {
    assert.throws(() => checkVelloRuntimeManifest(broken), /Invalid Vello runtime manifest/);
    assert.throws(() => checkVelloManifest(velloRoot, broken), { stage: 'manifest' });
  }
});

test('the Vello module is compiled with the SIMD its loader asks the browser for', () => {
  const bytes = fs.readFileSync(
    new URL('../engine/vello-web/dist/runtime/vello-web.wasm', import.meta.url),
  );
  let at = 8;
  const number = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[at++];
      value |= (byte & 127) << shift;
      if (byte < 128) return value;
    }
  };
  const text = () => {
    const length = number();
    return bytes.toString('latin1', at, (at += length));
  };
  const features = [];
  while (at < bytes.length) {
    const custom = bytes[at++] === 0;
    const end = number() + at;
    if (custom && text() === 'target_features')
      for (let count = number(); count > 0; count--)
        features.push(String.fromCharCode(bytes[at++]) + text());
    at = end;
  }
  assert.ok(features.includes('+simd128'), 'target features: ' + features.join(' '));
});

test('a browser without WebAssembly SIMD learns so before the Vello runtime is fetched', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('offline');
  });
  const validate = t.mock.method(WebAssembly, 'validate', () => false);
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(loadVello(velloRoot, velloManifest), {
      name: 'VelloError',
      stage: 'wasm-simd',
      message: /WebAssembly SIMD/,
    });
  assert.equal(fetch.mock.callCount(), 0);
  // The probe is a module this runtime accepts, so the load goes on to the files.
  validate.mock.restore();
  await assert.rejects(loadVello(velloRoot, velloManifest), { stage: 'missing-file' });
  assert.equal(fetch.mock.callCount(), 2);
});
