// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkFemtovgManifest, loadFemtovg } from '../engine/femtovg-web/dist/loader.js';
import { checkGraphiteManifest, loadGraphite } from '../engine/graphite-web/dist/loader.js';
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
  checkGraphiteRuntimeManifest,
  graphiteRuntime,
  readFemtovgRuntime,
  readGraphiteRuntime,
} from '../sdk/tooling/contracts/src/web-runtime.mjs';
import { graphiteMissing } from './engine-node-runtime.mjs';

const canvasKitManifest = { files: [{ id: 'canvaskit.js' }, { id: 'canvaskit.wasm' }] };
const femtovgManifest = JSON.parse(
  fs.readFileSync(new URL('../engine/femtovg-web/dist/runtime/manifest.json', import.meta.url)),
);
// Skia is built only when it is asked for, so these cases bring a manifest of their own.
const graphiteManifest = {
  schema: graphiteRuntime.schema,
  abi: graphiteRuntime.abi,
  version: '0.1.0',
  engine: { skia: '159.1', skiaSafe: '0.159.0', wgpu: '31.0.1', wasmBindgen: '0.2.130' },
  files: graphiteRuntime.files.map((id, index) => ({
    id,
    path: id,
    sha256: String(index + 1).repeat(64),
    bytes: 1000 + index,
  })),
};
const canvasKitRoot = new URL('https://app.example/demo/runtime/');
const femtovgRoot = new URL('https://app.example/demo/runtime/femtovg/');
const graphiteRoot = new URL('https://app.example/demo/runtime/graphite/');
const all = ['ganesh-webgl2', 'femtovg-webgpu', 'femtovg-webgl2', 'graphite-webgpu'];
const supply = {
  renderProfiles: all,
  canvasKitRoot,
  canvasKitManifest,
  femtovgRoot,
  femtovgManifest,
  graphiteRoot,
  graphiteManifest,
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
    if (expected.renderer !== 'skia-ganesh') assert.equal(qualification.status, 'notVerified');
  }
});

test('a profile is selected with the files of its own runtime alone', () => {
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
  // Graphite is Skia too, and takes no file of either.
  assert.throws(
    () =>
      registry.select('web', 'graphite-webgpu', {
        ...environment,
        artifacts: ['canvaskit.js', 'canvaskit.wasm', 'femtovg-web.mjs', 'femtovg-web.wasm'],
      }),
    /Missing provider artifact: graphite-web\.mjs/,
  );
  assert.deepEqual(
    registry.select('web', 'graphite-webgpu', {
      ...environment,
      artifacts: ['graphite-web.mjs', 'graphite-web.wasm'],
    }).identity.renderer,
    'skia-graphite',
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
  const graphite = registry.profile('web', 'graphite-webgpu');
  assert.deepEqual(graphite.nativeAbi, { host: null, graphite: graphiteRuntime.abi });
  assert.equal(graphite.wireAbi, descriptor.wireAbi);
  assert.deepEqual(graphite.artifactManifest, {
    entry: '@urivf/graphite-web/runtime/manifest.json',
    kind: 'binary',
    required: ['graphite-web.mjs', 'graphite-web.wasm'],
  });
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
  // Graphite is Skia, but the Skia ABI is that of the CanvasKit module.
  assert.throws(
    () => validateProvider(withAbi('graphite-webgpu', { host: null, skia: 1 })),
    /Invalid nativeAbi/,
  );
  assert.throws(
    () =>
      validateProvider(
        withAbi('graphite-webgpu', { host: null, graphite: graphiteRuntime.abi + 1 }),
      ),
    /Incompatible provider Graphite loader ABI/,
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
  assert.equal(single.engine, undefined);
  // A view that names no mode draws on the main thread: the Ganesh worker is asked for.
  assert.equal(single.requestedMode, 'auto');
  assert.equal(single.renderMode, 'direct');
  assert.deepEqual(single.canvasKit, { root: canvasKitRoot, manifest: canvasKitManifest });

  const first = await selectWebRender(
    { ...supply, renderProfiles: ['femtovg-webgl2', 'ganesh-webgl2'] },
    undefined,
    undefined,
  );
  assert.equal(first.profile.id, 'femtovg-webgl2');
  assert.equal(first.requestedProfile, undefined);
  assert.equal(first.engine.api, 'webgl2');
  assert.equal(first.renderMode, 'direct');

  const explicit = await selectWebRender(supply, 'femtovg-webgpu', 'auto');
  assert.equal(explicit.profile.identity.renderer, 'femtovg-wgpu');
  assert.equal(explicit.requestedMode, 'auto');
  assert.equal(explicit.renderMode, 'direct');
  assert.deepEqual(explicit.engine, {
    api: 'webgpu',
    supply: { root: femtovgRoot, manifest: femtovgManifest },
  });
  assert.deepEqual(explicit.alternatives, ['ganesh-webgl2', 'femtovg-webgl2', 'graphite-webgpu']);
  // The CanvasKit of the build stays with its Ganesh profile: femtovg borrows nothing.
  assert.equal(explicit.canvasKit, undefined);

  const worker = await selectWebRender(supply, 'ganesh-webgl2', 'worker-shared');
  assert.equal(worker.renderMode, 'worker-shared');
  assert.equal(worker.engine, undefined);

  const graphite = await selectWebRender(supply, 'graphite-webgpu', undefined);
  assert.equal(graphite.renderMode, 'direct');
  assert.deepEqual(graphite.engine, {
    api: 'webgpu',
    supply: { root: graphiteRoot, manifest: graphiteManifest },
  });
  assert.equal(graphite.canvasKit, undefined);
  // It may be the only profile of an app, whose build then has nothing of the others.
  const alone = await selectWebRender({
    renderProfiles: ['graphite-webgpu'],
    graphiteRoot,
    graphiteManifest,
  });
  assert.equal(alone.profile.id, 'graphite-webgpu');
  assert.deepEqual(alone.alternatives, []);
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
    /the profile is unknown.*ganesh-webgl2, femtovg-webgpu, femtovg-webgl2, graphite-webgpu/,
  );

  const worker = await rejection(selectWebRender(supply, 'femtovg-webgl2', 'worker-shared'));
  assert.equal(worker.profile, 'femtovg-webgl2');
  assert.match(worker.message, /Ganesh render worker.*use direct or auto/);
  const graphite = await rejection(selectWebRender(supply, 'graphite-webgpu', 'worker-shared'));
  assert.match(graphite.message, /Ganesh render worker.*use direct or auto/);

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
  const unplaced = await rejection(
    selectWebRender({ renderProfiles: all, canvasKitRoot, canvasKitManifest }, 'graphite-webgpu'),
  );
  assert.equal(unplaced.stage, 'selection');
  assert.match(unplaced.message, /does not say where its Graphite runtime is/);

  const noCanvasKit = await rejection(
    selectWebRender({ renderProfiles: all, femtovgRoot, femtovgManifest }, 'ganesh-webgl2'),
  );
  assert.equal(noCanvasKit.stage, 'selection');
  assert.match(noCanvasKit.message, /does not say where its CanvasKit runtime is/);
});

test('selection reads the manifest of the selected runtime, and no other', async (t) => {
  const canvasKitUrl = new URL('native-manifest.json', canvasKitRoot).href;
  const femtovgUrl = new URL('manifest.json', femtovgRoot).href;
  const graphiteUrl = new URL('manifest.json', graphiteRoot).href;
  const requests = serveManifests(t, {
    [canvasKitUrl]: canvasKitManifest,
    [femtovgUrl]: femtovgManifest,
    [graphiteUrl]: graphiteManifest,
  });
  const roots = { renderProfiles: all, canvasKitRoot, femtovgRoot, graphiteRoot };

  // A profile the build does not supply is refused before any manifest is read.
  for (const [build, profile, mode] of [
    [{ ...roots, renderProfiles: ['ganesh-webgl2'] }, 'femtovg-webgpu'],
    [{ ...roots, renderProfiles: ['femtovg-webgpu'] }, 'ganesh-webgl2'],
    [roots, 'femtovg-metal'],
    [{ ...roots, renderProfiles: ['femtovg-webgpu'] }, 'graphite-webgpu'],
    [roots, 'graphite-webgpu', 'worker-shared'],
  ])
    assert.equal((await rejection(selectWebRender(build, profile, mode))).stage, 'selection');
  assert.deepEqual(requests, []);

  const ganesh = await selectWebRender(roots, 'ganesh-webgl2');
  assert.deepEqual(ganesh.canvasKit, { root: canvasKitRoot, manifest: canvasKitManifest });
  assert.deepEqual(requests, [canvasKitUrl]);

  // A femtovg profile takes nothing from CanvasKit, even where the build ships it for Ganesh.
  requests.length = 0;
  const femtovg = await selectWebRender(roots, 'femtovg-webgl2');
  assert.deepEqual(femtovg.engine.supply.manifest, femtovgManifest);
  assert.equal(femtovg.canvasKit, undefined);
  assert.deepEqual(requests, [femtovgUrl]);
  requests.length = 0;
  const graphite = await selectWebRender(roots, 'graphite-webgpu');
  assert.deepEqual(graphite.engine.supply.manifest, graphiteManifest);
  assert.deepEqual(requests, [graphiteUrl]);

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
    graphiteRoot: new URL('https://app.example/empty/runtime/graphite/'),
  };
  const ganesh = await rejection(selectWebRender(build, 'ganesh-webgl2'));
  assert.equal(ganesh.stage, 'missing-file');
  assert.match(ganesh.message, /CanvasKit runtime manifest: HTTP 404/);
  const femtovg = await rejection(selectWebRender(build, 'femtovg-webgpu'));
  assert.equal(femtovg.stage, 'missing-file');
  assert.match(femtovg.message, /femtovg runtime manifest: HTTP 404/);
  const graphite = await rejection(selectWebRender(build, 'graphite-webgpu'));
  assert.equal(graphite.stage, 'missing-file');
  assert.match(graphite.message, /Graphite runtime manifest: HTTP 404/);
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

test('a Graphite manifest names its own schema, ABI and files', () => {
  checkGraphiteRuntimeManifest(graphiteManifest);
  assert.equal(
    checkGraphiteManifest(graphiteRoot, graphiteManifest),
    graphiteManifest.files.map((file) => file.sha256).join('/'),
  );
  for (const broken of [
    femtovgManifest,
    { ...graphiteManifest, schema: femtovgManifest.schema },
    { ...graphiteManifest, abi: graphiteManifest.abi + 1 },
    { ...graphiteManifest, engine: { ...graphiteManifest.engine, skia: undefined } },
    { ...graphiteManifest, files: [...graphiteManifest.files].reverse() },
    { ...graphiteManifest, files: graphiteManifest.files.slice(0, 1) },
  ]) {
    assert.throws(() => checkGraphiteRuntimeManifest(broken), /Invalid Graphite runtime manifest/);
    assert.throws(() => checkGraphiteManifest(graphiteRoot, broken), { stage: 'manifest' });
  }
});

test('a browser that cannot compile Graphite is told so before it downloads the module', async (t) => {
  const validate = t.mock.method(WebAssembly, 'validate', () => false);
  const fetched = t.mock.method(globalThis, 'fetch', () => Promise.reject(new Error('fetched')));
  await assert.rejects(loadGraphite(graphiteRoot, graphiteManifest), {
    name: 'GraphiteError',
    stage: 'module',
    message: /tail calls and exnref/,
  });
  assert.equal(fetched.mock.callCount(), 0);
  // The module it asks about compiles where Graphite does.
  const [probe] = validate.mock.calls[0].arguments;
  validate.mock.restore();
  assert.ok(WebAssembly.validate(probe));
  await assert.rejects(loadGraphite(graphiteRoot, graphiteManifest), { stage: 'missing-file' });
  assert.ok(fetched.mock.callCount() > 0);
});

test('the built Graphite runtime matches its manifest', { skip: graphiteMissing }, () => {
  const { manifest, runtime, licenses } = readGraphiteRuntime(
    fileURLToPath(new URL('../..', import.meta.url)),
  );
  checkGraphiteManifest(graphiteRoot, manifest);
  assert.deepEqual(
    runtime.map(({ file }) => file.id),
    ['graphite-web.mjs', 'graphite-web.wasm'],
  );
  const notices = fs.readFileSync(licenses.notices, 'utf8');
  // Skia itself, what it links, and the C and C++ libraries the WASI SDK links under it.
  for (const name of ['Skia', 'ICU', 'HarfBuzz', 'FreeType', 'libwebp', 'wasi-libc', 'libc++'])
    assert.ok(notices.includes(name), name + ' has a notice');
});

test('the femtovg module asks the browser for no SIMD', () => {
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
  assert.ok(features.length > 0, 'the module names its features');
  assert.deepEqual(
    features.filter((feature) => /simd/.test(feature)),
    [],
  );
});

test('a runtime whose files cannot be fetched is asked for again', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('offline');
  });
  for (let attempt = 1; attempt <= 2; attempt++) {
    await assert.rejects(loadFemtovg(femtovgRoot, femtovgManifest), {
      name: 'FemtovgError',
      stage: 'missing-file',
    });
    assert.equal(fetch.mock.callCount(), 2 * attempt);
  }
  await assert.rejects(loadGraphite(graphiteRoot, graphiteManifest), {
    name: 'GraphiteError',
    stage: 'missing-file',
  });
  assert.equal(fetch.mock.callCount(), 6);
});
