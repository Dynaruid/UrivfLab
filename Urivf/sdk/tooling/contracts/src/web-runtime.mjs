// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { localFile } from './node-files.mjs';

/** The renderer of each Web render profile, as the SDK's profile table names it. */
export const webProfileRenderers = Object.freeze({
  'ganesh-webgl2': 'skia-ganesh',
  'palettev-webgpu': 'palettev-wgpu',
  'palettev-webgl2': 'palettev-wgpu',
  'graphite-webgpu': 'skia-graphite',
});
/** The profile of an app that does not list `urivf.renderProfiles`. */
export const defaultWebProfile = 'ganesh-webgl2';
/** The npm package each renderer draws with. An app installs only those of its profiles. */
export const rendererPackages = Object.freeze({
  'skia-ganesh': '@urivf/skia-web',
  'palettev-wgpu': '@urivf/palettev-web',
  'skia-graphite': '@urivf/graphite-web',
});

/**
 * The renderers an app's build supplies, from the profiles it declares: whether it ships
 * CanvasKit for Ganesh, the palettev runtime and the Graphite runtime, and the renderer packages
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
    palettev: renderers.has('palettev-wgpu'),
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

/** What `@urivf/palettev-web` ships under `dist/runtime` and an app serves from `runtime/palettev`. */
export const palettevRuntime = Object.freeze({
  name: 'palettev',
  package: '@urivf/palettev-web',
  schema: 'urivf.palettev/v1',
  abi: 10,
  engine: Object.freeze(['palettev', 'wgpu', 'parley', 'wasmBindgen']),
  manifest: 'manifest.json',
  files: Object.freeze(['palettev-web.mjs', 'palettev-web.wasm']),
  notices: 'THIRD_PARTY_LICENSES.txt',
  build: 'npm run build:sdk',
});

/**
 * The npm package the Graphite runtime is assembled from, and the files of it an app serves
 * unchanged. The build takes the version and the hashes from here, never from what is installed.
 */
export const skiaWasm = Object.freeze({
  package: 'skia-wasm',
  version: '0.3.0',
  /** The Skia release its Wasm is built from, as the package names it. */
  skia: 'm158b',
  folder: 'dist/lib',
  files: Object.freeze({
    'index.js': Object.freeze({
      bytes: 75_314,
      sha256: 'b33de410e3454847603537a18ade13663b7375933605702b760d0ca6e2328aba',
    }),
    'skia-wasm.js': Object.freeze({
      bytes: 139_024,
      sha256: 'fecccfd28dcb1d0e58ddc825dd14ccccec57a82e838ef21b151ce26796a091a0',
    }),
    'skia-wasm.wasm': Object.freeze({
      bytes: 6_586_623,
      sha256: '75fa756c365c91ce3c738cf93093f317ea1bf55ee7cd407c79cb5e77a8198de2',
    }),
  }),
  /** Its license and the notices of Skia and Dawn, which the runtime's notices repeat. */
  notices: Object.freeze({
    'LICENSE.md': Object.freeze({
      bytes: 1_079,
      sha256: '52906722553f02fd1e318e3d27d896375d6d1ecb7c8d0a48b88d09137597e9f8',
    }),
    'dist/lib/THIRD_PARTY_LICENSES.txt': Object.freeze({
      bytes: 3_273,
      sha256: 'b49d316951ef0dec2b92681c84f25131f6cf6170e3ed0e6d9b0ec6d6c801e79d',
    }),
  }),
});

/**
 * The image codecs and the unpacking of WOFF2 fonts, which the published Skia module has not:
 * a module built once from `Urivf/engine/image-codec` when the package is made. The palettev
 * renderer links the same crate into its own module.
 */
export const imageCodec = Object.freeze({
  crate: 'urivf_image_codec',
  name: 'image-codec',
  /** The feature of the crate that is the entry of the module. */
  feature: 'module',
  abi: 1,
  files: Object.freeze(['image-codec.mjs', 'image-codec.wasm']),
});

/** What `@urivf/graphite-web` ships under `runtime` and an app serves from `runtime/graphite`. */
export const graphiteRuntime = Object.freeze({
  name: 'Graphite',
  package: '@urivf/graphite-web',
  schema: 'urivf.graphite/v3',
  abi: 3,
  engine: Object.freeze(['skiaWasm', 'image', 'wasmBindgen']),
  /** The one version of each library the loader is written for. */
  versions: Object.freeze({ skiaWasm: skiaWasm.version }),
  /** Where the files of Skia come from. They are not built here. */
  origin: Object.freeze({ package: skiaWasm.package, skia: skiaWasm.skia }),
  manifest: 'manifest.json',
  files: Object.freeze([...Object.keys(skiaWasm.files), ...imageCodec.files]),
  /** The hash of each file that is shipped as published. */
  sha256: Object.freeze(
    Object.fromEntries(Object.entries(skiaWasm.files).map(([id, file]) => [id, file.sha256])),
  ),
  notices: 'THIRD_PARTY_LICENSES.txt',
  build: 'npm run build --workspace @urivf/graphite-web',
});

const sameRecord = (wanted, value) =>
  typeof value === 'object' &&
  value !== null &&
  Object.keys(value).length === Object.keys(wanted).length &&
  Object.entries(wanted).every(([name, text]) => value[name] === text);

function checkRuntimeManifest(runtime, manifest) {
  if (
    manifest?.schema !== runtime.schema ||
    manifest.abi !== runtime.abi ||
    !/^\d+\.\d+\.\d+$/.test(manifest.version ?? '') ||
    !runtime.engine.every((name) => /^\d+\.\d+(?:\.\d+)?$/.test(manifest.engine?.[name] ?? '')) ||
    Object.entries(runtime.versions ?? {}).some(
      ([name, version]) => manifest.engine[name] !== version,
    ) ||
    (runtime.origin ? !sameRecord(runtime.origin, manifest.origin) : 'origin' in manifest) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== runtime.files.length ||
    runtime.files.some((id, index) => {
      const file = manifest.files[index];
      return (
        file?.id !== id ||
        file.path !== id ||
        !/^[a-f0-9]{64}$/.test(file.sha256) ||
        file.sha256 !== (runtime.sha256?.[id] ?? file.sha256)
      );
    })
  )
    throw new Error('Invalid ' + runtime.name + ' runtime manifest');
}
export const checkPalettevRuntimeManifest = (manifest) =>
  checkRuntimeManifest(palettevRuntime, manifest);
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
export const readPalettevRuntime = (runnerRoot) => readRuntime(palettevRuntime, runnerRoot);
export const readGraphiteRuntime = (runnerRoot) => readRuntime(graphiteRuntime, runnerRoot);
