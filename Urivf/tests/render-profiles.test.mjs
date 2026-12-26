// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkFemtovgManifest, loadFemtovg } from '../engine/femtovg-web/dist/loader.js';
import {
  selectWebRender,
  WebRenderProfileError,
} from '../sdk/dist/backends/browser/render-selection.js';
import { createProviderRegistry, validateProvider } from '../sdk/dist/runtime/providers.js';
import {
  defaultWebRenderProfile,
  defineRenderProfiles,
  webRenderProfiles,
} from '../sdk/dist/runtime/render-profiles.js';
import {
  checkFemtovgRuntimeManifest,
  readFemtovgRuntime,
} from '../sdk/tooling/contracts/src/web-runtime.mjs';

const canvasKitManifest = { files: [{ id: 'canvaskit.js' }, { id: 'canvaskit.wasm' }] };
const femtovgManifest = JSON.parse(
  fs.readFileSync(new URL('../engine/femtovg-web/dist/runtime/manifest.json', import.meta.url)),
);
const canvasKitRoot = new URL('https://app.example/demo/runtime/');
const femtovgRoot = new URL('https://app.example/demo/runtime/femtovg/');
const all = ['ganesh-webgl2', 'femtovg-webgpu', 'femtovg-webgl2'];
const supply = {
  renderProfiles: all,
  canvasKitRoot,
  canvasKitManifest,
  femtovgRoot,
  femtovgManifest,
};
/** Serves the manifests of a build and records which were asked for. */
function serveManifests(t, files) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(String(url));
    const body = files[String(url)];
    return body ? Response.json(body) : new Response('', { status: 404 });
  });
  return requests;
}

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
    if (expected.renderer === 'femtovg-wgpu') assert.equal(qualification.status, 'notVerified');
  }
});

test('a femtovg profile is selected with the files of the femtovg runtime alone', () => {
  const registry = createProviderRegistry();
  const environment = { os: 'browser', architecture: 'wasm32' };
  assert.throws(
    () =>
      registry.select('web', 'femtovg-webgpu', {
        ...environment,
        artifacts: ['canvaskit.js', 'canvaskit.wasm'],
      }),
    /Missing provider artifact: femtovg-web\.mjs/,
  );
  assert.equal(
    registry.select('web', 'femtovg-webgl2', {
      ...environment,
      artifacts: ['femtovg-web.mjs', 'femtovg-web.wasm'],
    }).identity.gpuBackend,
    'webgl2',
  );
  // Ganesh needs the CanvasKit files, and the femtovg files do not stand in for them.
  assert.throws(
    () =>
      registry.select('web', 'ganesh-webgl2', {
        ...environment,
        artifacts: ['femtovg-web.mjs', 'femtovg-web.wasm'],
      }),
    /Missing provider artifact: canvaskit\.js/,
  );
});

test('each profile declares the ABI of the one runtime it draws with', () => {
  const registry = createProviderRegistry();
  const descriptor = registry.descriptor('web');
  assert.deepEqual(registry.profile('web', 'ganesh-webgl2').nativeAbi, { host: null, skia: 1 });
  for (const id of ['femtovg-webgpu', 'femtovg-webgl2']) {
    const profile = registry.profile('web', id);
    // The loader refuses a runtime whose manifest names another ABI.
    assert.deepEqual(profile.nativeAbi, { host: null, femtovg: femtovgManifest.abi });
    assert.equal(profile.wireAbi, descriptor.wireAbi);
    assert.deepEqual(profile.artifactManifest.required, ['femtovg-web.mjs', 'femtovg-web.wasm']);
  }
  const withAbi = (id, nativeAbi) => ({
    ...descriptor,
    profiles: descriptor.profiles.map((profile) =>
      profile.id === id ? { ...profile, nativeAbi } : profile,
    ),
  });
  validateProvider(descriptor);
  assert.throws(
    () => validateProvider(withAbi('femtovg-webgpu', { host: null, skia: 1 })),
    /Invalid nativeAbi/,
  );
  assert.throws(
    () =>
      validateProvider(
        withAbi('femtovg-webgpu', { host: null, skia: 1, femtovg: femtovgManifest.abi }),
      ),
    /Invalid nativeAbi/,
  );
  assert.throws(
    () =>
      validateProvider(withAbi('femtovg-webgl2', { host: null, femtovg: femtovgManifest.abi + 1 })),
    /Incompatible provider femtovg loader ABI/,
  );
  assert.throws(
    () => validateProvider(withAbi('ganesh-webgl2', { host: null, femtovg: femtovgManifest.abi })),
    /Invalid nativeAbi|Default provider nativeAbi mismatch/,
  );
  // The wire ABI is common to every profile and checked on its own.
  assert.throws(
    () =>
      validateProvider({
        ...descriptor,
        profiles: descriptor.profiles.map((profile) =>
          profile.id === 'femtovg-webgl2' ? { ...profile, wireAbi: profile.wireAbi + 1 } : profile,
        ),
      }),
    /Incompatible provider wire ABI/,
  );
});

test('urivf.renderProfiles lists distinct known profiles', () => {
  assert.deepEqual(defineRenderProfiles(['femtovg-webgl2', 'ganesh-webgl2']), [
    'femtovg-webgl2',
    'ganesh-webgl2',
  ]);
  for (const invalid of [
    [],
    'femtovg-webgpu',
    ['femtovg-metal'],
    ['ganesh-webgl2', 'ganesh-webgl2'],
  ])
    assert.throws(() => defineRenderProfiles(invalid), /urivf\.renderProfiles/);
});

test('a view uses the app default unless it names a supplied profile', async () => {
  const single = await selectWebRender({ canvasKitRoot, canvasKitManifest }, undefined, undefined);
  assert.equal(single.profile.id, 'ganesh-webgl2');
  assert.deepEqual(single.suppliedProfiles, ['ganesh-webgl2']);
  assert.equal(single.femtovg, undefined);
  assert.deepEqual(single.canvasKit, { root: canvasKitRoot, manifest: canvasKitManifest });

  const first = await selectWebRender(
    { ...supply, renderProfiles: ['femtovg-webgl2', 'ganesh-webgl2'] },
    undefined,
    undefined,
  );
  assert.equal(first.profile.id, 'femtovg-webgl2');
  assert.equal(first.requestedProfile, undefined);
  assert.equal(first.femtovg.api, 'webgl2');

  const explicit = await selectWebRender(supply, 'femtovg-webgpu', 'auto');
  assert.equal(explicit.profile.identity.renderer, 'femtovg-wgpu');
  assert.equal(explicit.requestedMode, 'auto');
  assert.equal(explicit.renderMode, 'direct');
  assert.deepEqual(explicit.femtovg, {
    api: 'webgpu',
    supply: { root: femtovgRoot, manifest: femtovgManifest },
  });
  assert.deepEqual(explicit.alternatives, ['ganesh-webgl2', 'femtovg-webgl2']);
  // The CanvasKit of the build stays with its Ganesh profile: femtovg borrows nothing.
  assert.equal(explicit.canvasKit, undefined);

  const worker = await selectWebRender(supply, 'ganesh-webgl2', 'worker-shared');
  assert.equal(worker.renderMode, 'worker-shared');
  assert.equal(worker.femtovg, undefined);
});

test('selection rejects profiles and modes the build cannot run', async () => {
  const unsupplied = await rejection(
    selectWebRender({ canvasKitRoot, canvasKitManifest }, 'femtovg-webgpu'),
  );
  assert.equal(unsupplied.stage, 'selection');
  assert.match(unsupplied.message, /does not supply its runtime files/);
  assert.deepEqual(unsupplied.alternatives, ['ganesh-webgl2']);

  const unknown = await rejection(selectWebRender(supply, 'femtovg-metal'));
  assert.match(
    unknown.message,
    /the profile is unknown.*ganesh-webgl2, femtovg-webgpu, femtovg-webgl2/,
  );

  for (const mode of ['worker-transfer', 'worker-shared']) {
    const worker = await rejection(selectWebRender(supply, 'femtovg-webgl2', mode));
    assert.equal(worker.profile, 'femtovg-webgl2');
    assert.match(worker.message, /Ganesh render worker.*use direct or auto/);
  }

  const incomplete = await rejection(
    selectWebRender(
      {
        ...supply,
        femtovgManifest: { ...femtovgManifest, files: femtovgManifest.files.slice(0, 1) },
      },
      'femtovg-webgpu',
    ),
  );
  assert.match(incomplete.message, /Missing provider artifact: femtovg-web\.wasm/);

  const noCanvasKit = await rejection(
    selectWebRender({ renderProfiles: all, femtovgRoot, femtovgManifest }, 'ganesh-webgl2'),
  );
  assert.equal(noCanvasKit.stage, 'selection');
  assert.match(noCanvasKit.message, /does not say where its CanvasKit runtime is/);
});

test('selection reads the manifest of the selected runtime, and no other', async (t) => {
  const canvasKitUrl = new URL('native-manifest.json', canvasKitRoot).href;
  const femtovgUrl = new URL('manifest.json', femtovgRoot).href;
  const requests = serveManifests(t, {
    [canvasKitUrl]: canvasKitManifest,
    [femtovgUrl]: femtovgManifest,
  });
  const roots = { renderProfiles: all, canvasKitRoot, femtovgRoot };

  // A profile the build does not supply is refused before any manifest is read.
  for (const [build, profile] of [
    [{ ...roots, renderProfiles: ['ganesh-webgl2'] }, 'femtovg-webgpu'],
    [{ ...roots, renderProfiles: ['femtovg-webgpu'] }, 'ganesh-webgl2'],
    [roots, 'femtovg-metal'],
  ])
    assert.equal((await rejection(selectWebRender(build, profile))).stage, 'selection');
  assert.deepEqual(requests, []);

  const ganesh = await selectWebRender(roots, 'ganesh-webgl2');
  assert.deepEqual(ganesh.canvasKit, { root: canvasKitRoot, manifest: canvasKitManifest });
  assert.deepEqual(requests, [canvasKitUrl]);

  // A femtovg profile takes nothing from CanvasKit, even where the build ships it for Ganesh.
  requests.length = 0;
  const femtovg = await selectWebRender(roots, 'femtovg-webgl2');
  assert.deepEqual(femtovg.femtovg.supply.manifest, femtovgManifest);
  assert.equal(femtovg.canvasKit, undefined);
  assert.deepEqual(requests, [femtovgUrl]);

  // A build without CanvasKit still selects a femtovg profile; nothing is borrowed.
  const alone = await selectWebRender(
    { renderProfiles: ['femtovg-webgpu'], femtovgRoot, femtovgManifest },
    undefined,
  );
  assert.equal(alone.profile.id, 'femtovg-webgpu');
  assert.equal(alone.canvasKit, undefined);
});

test('a missing manifest fails the profile that needs it', async (t) => {
  serveManifests(t, {});
  // Manifests are read once per page, so this build is served from another directory.
  const build = {
    renderProfiles: all,
    canvasKitRoot: new URL('https://app.example/empty/runtime/'),
    femtovgRoot: new URL('https://app.example/empty/runtime/femtovg/'),
  };
  const ganesh = await rejection(selectWebRender(build, 'ganesh-webgl2'));
  assert.equal(ganesh.stage, 'missing-file');
  assert.match(ganesh.message, /CanvasKit runtime manifest: HTTP 404/);
  const femtovg = await rejection(selectWebRender(build, 'femtovg-webgpu'));
  assert.equal(femtovg.stage, 'missing-file');
  assert.match(femtovg.message, /femtovg runtime manifest: HTTP 404/);
});

test('the built femtovg runtime matches its manifest', () => {
  checkFemtovgRuntimeManifest(femtovgManifest);
  assert.equal(
    checkFemtovgManifest(femtovgRoot, femtovgManifest),
    femtovgManifest.files.map((file) => file.sha256).join('/'),
  );
  const { manifest, runtime, licenses } = readFemtovgRuntime(
    fileURLToPath(new URL('../..', import.meta.url)),
  );
  assert.deepEqual(manifest, femtovgManifest);
  assert.deepEqual(
    runtime.map(({ file }) => file.id),
    ['femtovg-web.mjs', 'femtovg-web.wasm'],
  );
  assert.ok(fs.statSync(licenses.notices).size > 0);
  for (const broken of [
    { ...femtovgManifest, abi: femtovgManifest.abi + 1 },
    { ...femtovgManifest, files: [...femtovgManifest.files].reverse() },
    {
      ...femtovgManifest,
      files: [{ ...femtovgManifest.files[0], sha256: 'zz' }, femtovgManifest.files[1]],
    },
  ]) {
    assert.throws(() => checkFemtovgRuntimeManifest(broken), /Invalid femtovg runtime manifest/);
    assert.throws(() => checkFemtovgManifest(femtovgRoot, broken), { stage: 'manifest' });
  }
});

test('the femtovg module is compiled with the SIMD its loader asks the browser for', () => {
  const bytes = fs.readFileSync(
    new URL('../engine/femtovg-web/dist/runtime/femtovg-web.wasm', import.meta.url),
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

test('a browser without WebAssembly SIMD learns so before the femtovg runtime is fetched', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('offline');
  });
  const validate = t.mock.method(WebAssembly, 'validate', () => false);
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(loadFemtovg(femtovgRoot, femtovgManifest), {
      name: 'FemtovgError',
      stage: 'wasm-simd',
      message: /WebAssembly SIMD/,
    });
  assert.equal(fetch.mock.callCount(), 0);
  // The probe is a module this runtime accepts, so the load goes on to the files.
  validate.mock.restore();
  await assert.rejects(loadFemtovg(femtovgRoot, femtovgManifest), { stage: 'missing-file' });
  assert.equal(fetch.mock.callCount(), 2);
});
