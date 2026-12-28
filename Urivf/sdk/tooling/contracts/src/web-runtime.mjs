// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { localFile } from './node-files.mjs';

/** The renderer of each Web render profile, as the SDK's profile table names it. */
export const webProfileRenderers = Object.freeze({
  'ganesh-webgl2': 'skia-ganesh',
  'femtovg-webgpu': 'femtovg-wgpu',
  'femtovg-webgl2': 'femtovg-wgpu',
  'graphite-webgpu': 'skia-graphite',
});
/** The profile of an app that does not list `urivf.renderProfiles`. */
export const defaultWebProfile = 'ganesh-webgl2';
/** The npm package each renderer draws with. An app installs only those of its profiles. */
export const rendererPackages = Object.freeze({
  'skia-ganesh': '@urivf/skia-web',
  'femtovg-wgpu': '@urivf/femtovg-web',
  'skia-graphite': '@urivf/graphite-web',
});

/**
 * The renderers an app's build supplies, from the profiles it declares: whether it ships
 * CanvasKit for Ganesh, the femtovg runtime and the Graphite runtime, and the renderer packages
 * it installs.
 */
export function suppliedRenderers(config) {
  const profiles = config?.renderProfiles ?? [defaultWebProfile];
  const renderers = new Set(
    profiles.map((id) => {
      if (!Object.hasOwn(webProfileRenderers, id)) throw new Error('Unknown render profile ' + id);
      return webProfileRenderers[id];
    }),
  );
  return {
    profiles,
    ganesh: renderers.has('skia-ganesh'),
    femtovg: renderers.has('femtovg-wgpu'),
    graphite: renderers.has('skia-graphite'),
    packages: Object.entries(rendererPackages)
      .filter(([renderer]) => renderers.has(renderer))
      .map(([, name]) => name),
  };
}

export function checkWebRuntimeManifest(manifest) {
  if (
    manifest?.schema !== 'urivf.canvaskit/v2' ||
    manifest.source !== 'npm' ||
    manifest.version !== '0.42.0' ||
    manifest.initialMemoryBytes !== 128 * 1024 * 1024 ||
    manifest.maximumMemoryBytes !== 2 * 1024 * 1024 * 1024 ||
    manifest.adapterAbi !== 1 ||
    (manifest.sharedMemory !== undefined &&
      (!/^[a-f0-9]{64}$/.test(manifest.sharedMemory?.wasmSha256 ?? '') ||
        !/^[a-f0-9]{64}$/.test(manifest.sharedMemory?.scriptSha256 ?? ''))) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== 2 ||
    new Set(manifest.files.map((file) => file?.id)).size !== 2 ||
    manifest.files.some(
      (file) =>
        !['canvaskit.js', 'canvaskit.wasm'].includes(file?.id) ||
        file.path !== file.id ||
        !/^[a-f0-9]{64}$/.test(file.sha256),
    )
  )
    throw new Error('Invalid Web runtime manifest');
}

/** Publish the pinned default binaries from the renderer's npm dependency. */
export function readWebRuntime(runnerRoot) {
  const load = createRequire(path.resolve(runnerRoot, 'package.json'));
  let manifestPath;
  try {
    manifestPath = load.resolve('@urivf/skia-web/native-manifest.json');
  } catch (error) {
    throw new Error(
      '@urivf/skia-web is not installed; an app that lists a Ganesh profile, or no profile, ' +
        'needs it. Supply the app again',
      { cause: error },
    );
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  checkWebRuntimeManifest(manifest);
  const packagePath = createRequire(manifestPath).resolve('canvaskit-wasm/package.json');
  const installed = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  if (installed.name !== 'canvaskit-wasm' || installed.version !== manifest.version)
    throw new Error('Installed canvaskit-wasm version differs from the Web runtime manifest');
  const runtimeRoot = path.dirname(packagePath);
  const runtime = manifest.files.map((file) => ({
    file,
    bytes: fs.readFileSync(localFile(runtimeRoot, 'bin/' + file.path)),
  }));
  for (const { file, bytes } of runtime)
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256)
      throw new Error('CanvasKit build artifact hash mismatch');
  const license = localFile(runtimeRoot, 'LICENSE');
  if (!fs.readFileSync(license).length) throw new Error('Missing CanvasKit license');
  return { manifest, runtime, license };
}

/** What `@urivf/femtovg-web` ships under `dist/runtime` and an app serves from `runtime/femtovg`. */
export const femtovgRuntime = Object.freeze({
  name: 'femtovg',
  package: '@urivf/femtovg-web',
  schema: 'urivf.femtovg/v1',
  abi: 9,
  engine: Object.freeze(['femtovg', 'wgpu', 'parley', 'wasmBindgen']),
  manifest: 'manifest.json',
  files: Object.freeze(['femtovg-web.mjs', 'femtovg-web.wasm']),
  notices: 'THIRD_PARTY_LICENSES.txt',
  build: 'npm run build:sdk',
});

/** What `@urivf/graphite-web` ships under `runtime` and an app serves from `runtime/graphite`. */
export const graphiteRuntime = Object.freeze({
  name: 'Graphite',
  package: '@urivf/graphite-web',
  schema: 'urivf.graphite/v1',
  abi: 1,
  engine: Object.freeze(['skia', 'skiaSafe', 'wgpu', 'wasmBindgen']),
  manifest: 'manifest.json',
  files: Object.freeze(['graphite-web.mjs', 'graphite-web.wasm']),
  notices: 'THIRD_PARTY_LICENSES.txt',
  build: 'npm run build --workspace @urivf/graphite-web',
});

function checkRuntimeManifest(runtime, manifest) {
  if (
    manifest?.schema !== runtime.schema ||
    manifest.abi !== runtime.abi ||
    !/^\d+\.\d+\.\d+$/.test(manifest.version ?? '') ||
    !runtime.engine.every((name) => /^\d+\.\d+(?:\.\d+)?$/.test(manifest.engine?.[name] ?? '')) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== runtime.files.length ||
    runtime.files.some((id, index) => {
      const file = manifest.files[index];
      return file?.id !== id || file.path !== id || !/^[a-f0-9]{64}$/.test(file.sha256);
    })
  )
    throw new Error('Invalid ' + runtime.name + ' runtime manifest');
}
export const checkFemtovgRuntimeManifest = (manifest) =>
  checkRuntimeManifest(femtovgRuntime, manifest);
export const checkGraphiteRuntimeManifest = (manifest) =>
  checkRuntimeManifest(graphiteRuntime, manifest);

/** Read the binaries of an installed renderer package and check them against its manifest. */
function readRuntime(runtime, runnerRoot) {
  const load = createRequire(path.resolve(runnerRoot, 'package.json'));
  const missing = (cause) =>
    new Error(
      `${runtime.package} is not installed with its runtime; run ${runtime.build} and supply the app again`,
      { cause },
    );
  let manifestPath;
  try {
    manifestPath = load.resolve(runtime.package + '/runtime/manifest.json');
  } catch (error) {
    throw missing(error);
  }
  let text;
  try {
    text = fs.readFileSync(manifestPath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw missing(error);
  }
  const manifest = JSON.parse(text);
  checkRuntimeManifest(runtime, manifest);
  const runtimeRoot = path.dirname(manifestPath);
  const binaries = manifest.files.map((file) => ({
    file,
    bytes: fs.readFileSync(localFile(runtimeRoot, file.path)),
  }));
  for (const { file, bytes } of binaries)
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256)
      throw new Error(runtime.name + ' build artifact hash mismatch: ' + file.id);
  const notices = localFile(runtimeRoot, runtime.notices);
  if (!fs.readFileSync(notices).length)
    throw new Error('Missing ' + runtime.name + ' third-party licenses');
  const packageRoot = path.dirname(
    createRequire(manifestPath).resolve(runtime.package + '/package.json'),
  );
  const license = localFile(packageRoot, 'LICENSE.md');
  if (!fs.readFileSync(license).length)
    throw new Error('Missing ' + runtime.name + ' renderer license');
  return { manifest, runtime: binaries, licenses: { package: license, notices } };
}
export const readFemtovgRuntime = (runnerRoot) => readRuntime(femtovgRuntime, runnerRoot);
export const readGraphiteRuntime = (runnerRoot) => readRuntime(graphiteRuntime, runnerRoot);
