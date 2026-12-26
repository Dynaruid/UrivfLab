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
});
/** The profile of an app that does not list `urivf.renderProfiles`. */
export const defaultWebProfile = 'ganesh-webgl2';
/** The npm package each renderer draws with. An app installs only those of its profiles. */
export const rendererPackages = Object.freeze({
  'skia-ganesh': '@urivf/skia-web',
  'femtovg-wgpu': '@urivf/femtovg-web',
});

/**
 * The renderers an app's build supplies, from the profiles it declares: whether it ships
 * CanvasKit for Ganesh and the femtovg runtime, and the renderer packages it installs.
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
  schema: 'urivf.femtovg/v1',
  abi: 8,
  manifest: 'manifest.json',
  files: Object.freeze(['femtovg-web.mjs', 'femtovg-web.wasm']),
  notices: 'THIRD_PARTY_LICENSES.txt',
});

export function checkFemtovgRuntimeManifest(manifest) {
  if (
    manifest?.schema !== femtovgRuntime.schema ||
    manifest.abi !== femtovgRuntime.abi ||
    !/^\d+\.\d+\.\d+$/.test(manifest.version ?? '') ||
    !['femtovg', 'wgpu', 'parley', 'wasmBindgen'].every((name) =>
      /^\d+\.\d+\.\d+$/.test(manifest.engine?.[name] ?? ''),
    ) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== femtovgRuntime.files.length ||
    femtovgRuntime.files.some((id, index) => {
      const file = manifest.files[index];
      return file?.id !== id || file.path !== id || !/^[a-f0-9]{64}$/.test(file.sha256);
    })
  )
    throw new Error('Invalid femtovg runtime manifest');
}

/** Read the femtovg binaries of the installed renderer package and check them against its manifest. */
export function readFemtovgRuntime(runnerRoot) {
  const load = createRequire(path.resolve(runnerRoot, 'package.json'));
  let manifestPath;
  try {
    manifestPath = load.resolve('@urivf/femtovg-web/runtime/manifest.json');
  } catch (error) {
    throw new Error(
      '@urivf/femtovg-web is not installed with its runtime; run npm run build:sdk and supply the app again',
      { cause: error },
    );
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  checkFemtovgRuntimeManifest(manifest);
  const runtimeRoot = path.dirname(manifestPath);
  const runtime = manifest.files.map((file) => ({
    file,
    bytes: fs.readFileSync(localFile(runtimeRoot, file.path)),
  }));
  for (const { file, bytes } of runtime)
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256)
      throw new Error('femtovg build artifact hash mismatch: ' + file.id);
  const notices = localFile(runtimeRoot, femtovgRuntime.notices);
  if (!fs.readFileSync(notices).length) throw new Error('Missing femtovg third-party licenses');
  const packageRoot = path.dirname(
    createRequire(manifestPath).resolve('@urivf/femtovg-web/package.json'),
  );
  const license = localFile(packageRoot, 'LICENSE.md');
  if (!fs.readFileSync(license).length) throw new Error('Missing femtovg renderer license');
  return { manifest, runtime, licenses: { package: license, notices } };
}
