// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { localFile } from './node-files.mjs';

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
  const manifestPath = load.resolve('@urivf/skia-web/native-manifest.json');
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

/** What `@urivf/vello-web` ships under `dist/runtime` and an app serves from `runtime/vello`. */
export const velloRuntime = Object.freeze({
  schema: 'urivf.vello/v1',
  abi: 6,
  manifest: 'manifest.json',
  files: Object.freeze(['vello-web.mjs', 'vello-web.wasm']),
  notices: 'THIRD_PARTY_LICENSES.txt',
});

export function checkVelloRuntimeManifest(manifest) {
  if (
    manifest?.schema !== velloRuntime.schema ||
    manifest.abi !== velloRuntime.abi ||
    !/^\d+\.\d+\.\d+$/.test(manifest.version ?? '') ||
    !['velloGpu', 'wgpu', 'wasmBindgen'].every((name) =>
      /^\d+\.\d+\.\d+$/.test(manifest.engine?.[name] ?? ''),
    ) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== velloRuntime.files.length ||
    velloRuntime.files.some((id, index) => {
      const file = manifest.files[index];
      return file?.id !== id || file.path !== id || !/^[a-f0-9]{64}$/.test(file.sha256);
    })
  )
    throw new Error('Invalid Vello runtime manifest');
}

/** Read the Vello binaries of the installed renderer package and check them against its manifest. */
export function readVelloRuntime(runnerRoot) {
  const load = createRequire(path.resolve(runnerRoot, 'package.json'));
  let manifestPath;
  try {
    manifestPath = load.resolve('@urivf/vello-web/runtime/manifest.json');
  } catch (error) {
    throw new Error(
      '@urivf/vello-web is not installed with its runtime; run npm run build:sdk and supply the app again',
      { cause: error },
    );
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  checkVelloRuntimeManifest(manifest);
  const runtimeRoot = path.dirname(manifestPath);
  const runtime = manifest.files.map((file) => ({
    file,
    bytes: fs.readFileSync(localFile(runtimeRoot, file.path)),
  }));
  for (const { file, bytes } of runtime)
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256)
      throw new Error('Vello build artifact hash mismatch: ' + file.id);
  const notices = localFile(runtimeRoot, velloRuntime.notices);
  if (!fs.readFileSync(notices).length) throw new Error('Missing Vello third-party licenses');
  const packageRoot = path.dirname(
    createRequire(manifestPath).resolve('@urivf/vello-web/package.json'),
  );
  const license = localFile(packageRoot, 'LICENSE.md');
  if (!fs.readFileSync(license).length) throw new Error('Missing Vello renderer license');
  return { manifest, runtime, licenses: { package: license, notices } };
}
