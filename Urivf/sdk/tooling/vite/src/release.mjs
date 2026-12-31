// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import {
  backendFiles,
  backendHash,
  backendProtocol,
} from '@urivf/tooling-contracts/backend-supply';
import { createProviderRegistry, webRenderProfiles } from '@urivf/sdk/runtime/providers';
import {
  checkPalettevRuntimeManifest,
  checkGraphiteRuntimeManifest,
  checkWebRuntimeManifest,
} from '@urivf/tooling-contracts/web-runtime';
import {
  fileTree,
  localFile,
  relativeFile,
  sha256,
  verifyInventory,
} from '@urivf/tooling-contracts/node-files';
import {
  canvasKitDirectory,
  engineRuntimes,
  frontendHtml,
  inspectRunner,
  readJson,
  renderSupply,
  writeJson,
} from './runner.mjs';
import { serviceWorker } from './service-worker.mjs';
import { frontendSession } from './config.mjs';

const schema = 'urivf.frontend-build/v1';
const buildFile = 'build.json';
const rendererWorkerPath = /^chunks\/urivf-render-worker-[\w-]+\.js$/;
/** The app default profile of a build and every profile whose runtime it supplies. */
function profileValues(config) {
  const { profile, profiles } = renderSupply(config);
  const { renderer, gpuBackend } = webRenderProfiles[profile];
  return { schema, provider: 'web', renderer, profile, gpuBackend, renderProfiles: profiles };
}
const canvasKitManifest = canvasKitDirectory + 'native-manifest.json';
/** What a build ships for its Ganesh profile, and only a build that lists one. */
const canvasKitFiles = [
  canvasKitManifest,
  canvasKitDirectory + 'canvaskit.js',
  canvasKitDirectory + 'canvaskit.wasm',
  'licenses/canvaskit-BSD-3-Clause.txt',
];
/** The license folders `writeLicenses` gives each renderer package it bundles. */
const rendererLicenses = {
  ganesh: /^licenses\/(?:urivf-skia-web|canvaskit-wasm)-/,
  palettev: /^licenses\/urivf-palettev-web-/,
  graphite: /^licenses\/urivf-graphite-web-/,
};
const checkEngineManifest = {
  palettev: checkPalettevRuntimeManifest,
  graphite: checkGraphiteRuntimeManifest,
};
/** What a build ships for each renderer that draws without CanvasKit, when it lists a profile. */
const engineFiles = Object.fromEntries(
  Object.entries(engineRuntimes).map(([name, { runtime, directory, notices }]) => [
    name,
    [directory + runtime.manifest, ...runtime.files.map((file) => directory + file), notices],
  ]),
);
const engineNames = Object.keys(engineRuntimes);
const hash = (text) => createHash('sha256').update(text).digest('hex');
function identity(data) {
  const {
    renderer,
    profile,
    gpuBackend,
    renderProfiles,
    palettev,
    graphite,
    target,
    format,
    mode,
    appId,
    name,
    version,
    appEntry,
    appEntryExport,
    entry,
    sdkVersion,
    rendererWorker,
    canvasKit,
    backend,
    toolchain,
    files,
  } = data;
  return {
    schema,
    provider: 'web',
    renderer,
    profile,
    gpuBackend,
    renderProfiles,
    target,
    format,
    ...(mode ? { mode } : {}),
    appId,
    name,
    version,
    appEntry,
    ...(appEntryExport ? { appEntryExport } : {}),
    entry,
    sdkVersion,
    ...(rendererWorker ? { rendererWorker } : {}),
    ...(canvasKit ? { canvasKit } : {}),
    ...(palettev ? { palettev } : {}),
    ...(graphite ? { graphite } : {}),
    backend,
    ...(toolchain ? { toolchain } : {}),
    files,
  };
}

function rendererIdentity(runtime) {
  return {
    wireAbi: createProviderRegistry().profile('web', 'ganesh-webgl2').wireAbi,
    version: runtime.version,
    files: Object.fromEntries(runtime.files.map(({ id, sha256 }) => [id, sha256])),
  };
}

function engineIdentity(manifest) {
  return {
    abi: manifest.abi,
    version: manifest.version,
    engine: manifest.engine,
    files: Object.fromEntries(manifest.files.map(({ id, sha256 }) => [id, sha256])),
  };
}

function inventory(directory) {
  return fileTree(directory).map((name) => {
    const file = localFile(directory, name);
    return { path: name, bytes: fs.statSync(file).size, sha256: sha256(file) };
  });
}

const profileEngines = { 'palettev-wgpu': 'palettev', 'skia-graphite': 'graphite' };
/** Finds the runtime files of the renderers that an app with this default profile starts without. */
export function optionalRuntime(profile) {
  const used = profileEngines[webRenderProfiles[profile].renderer];
  const unused = engineNames.filter((name) => name !== used);
  return (name) =>
    unused.some((engine) => name.startsWith(engineRuntimes[engine].directory)) ||
    (used !== undefined && name.startsWith(canvasKitDirectory) && canvasKitFiles.includes(name));
}

/** Text, Wasm and plain font files. Images and WOFF fonts are compressed already. */
const compressible = /\.(?:m?js|css|html|json|webmanifest|svg|txt|md|wasm|ttf|otf)$/i;
const compress = promisify(gzip);
/** Writes `<name>.gz` beside each file it makes smaller, for a server that sends it as it is. */
async function compressFiles(directory) {
  await Promise.all(
    fileTree(directory)
      .filter((name) => compressible.test(name))
      .map(async (name) => {
        const bytes = fs.readFileSync(localFile(directory, name));
        if (bytes.length < 1024) return;
        const packed = await compress(bytes, { level: 9 });
        if (packed.length < bytes.length * 0.9) writeAsset(directory, name + '.gz', packed);
      }),
  );
}

function verifyReleaseEntries(output, manifest, htmlEntry) {
  const visited = new Set();
  function visit(key) {
    if (visited.has(key)) return;
    visited.add(key);
    const chunk = manifest[key];
    if (!chunk?.file?.startsWith('chunks/')) throw new Error('Missing Vite chunk: ' + key);
    for (const name of [chunk.file, ...(chunk.css ?? []), ...(chunk.assets ?? [])]) {
      if (!fs.statSync(localFile(output, name)).isFile())
        throw new Error('Missing Vite output ' + name);
    }
    for (const child of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) visit(child);
  }
  for (const key of Object.keys(manifest)) visit(key);
  if (!manifest[htmlEntry]?.isEntry) throw new Error('Vite requires the index.html module entry');
  return manifest[htmlEntry].file;
}

function writeAsset(directory, file, bytes) {
  const name = path.join(directory, relativeFile(file));
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, bytes, { flag: 'wx' });
}

function writeLicenses(directory, value, modules) {
  // The renderer packages are bundled only for the profiles they draw, found among the modules.
  const roots = new Set([value.roots['@urivf/core'], value.roots['@urivf/sdk']]);
  const inputs = [];
  for (const id of modules) {
    const file = id.split('?')[0].replaceAll('\\', '/');
    const split = file.lastIndexOf('/node_modules/');
    if (split === -1 || !path.isAbsolute(file)) continue;
    const parts = file.slice(split + '/node_modules/'.length).split('/');
    const name = parts.slice(0, parts[0].startsWith('@') ? 2 : 1).join('/');
    const root = path.resolve(file.slice(0, split), 'node_modules', name);
    if (fs.existsSync(path.join(root, 'package.json'))) roots.add(root);
  }
  for (const root of roots) {
    const manifest = path.join(root, 'package.json');
    inputs.push(manifest);
    const { name, version } = readJson(manifest);
    const prefix = 'licenses/' + name.replace(/^@/, '').replace('/', '-') + '-' + version + '/';
    const top = fs
      .readdirSync(root, { withFileTypes: true })
      .filter(
        (entry) => entry.isFile() && /^(?:licen[sc]e|notice|copying)(?:[._-]|$)/i.test(entry.name),
      );
    if (!top.length) throw new Error('Missing license for bundled package ' + name);
    for (const { name: file } of top) {
      inputs.push(path.join(root, file));
      const destination = prefix + file;
      if (fs.existsSync(path.join(directory, destination))) continue;
      writeAsset(directory, destination, fs.readFileSync(localFile(root, file)));
    }
    const notices = path.join(root, 'licenses');
    if (fs.existsSync(notices)) {
      for (const file of fileTree(notices)) {
        inputs.push(path.join(notices, file));
        const destination = prefix + file;
        if (fs.existsSync(path.join(directory, destination))) continue;
        writeAsset(directory, destination, fs.readFileSync(localFile(notices, file)));
      }
    }
  }
  return inputs;
}

/** Build into a disposable directory. The CLI owns the publication lock and promotion. */
export async function buildFrontend(
  app,
  output,
  target,
  project,
  backend,
  observeInputs,
  mode = 'release',
) {
  const value = inspectRunner(app);
  const { config, version, runner, name } = value;
  const pwa = target === 'web' ? config.targets.web?.pwa : undefined;
  const htmlFile = frontendHtml(value, target);
  const htmlEntry = path.relative(runner, htmlFile).replaceAll('\\', '/');
  const session = frontendSession(value, target, project);
  const { files, icons } = session.deployment;
  const { build } = await value.vite();
  const debug = mode === 'debug';
  // Merge with the app's Rolldown options, including its module side-effect rules.
  const optimization = debug ? {} : { treeshake: {} };
  const modules = new Set();
  const inputs = new Set();
  const sdkBrowser = path
    .join(value.roots['@urivf/sdk'], 'dist', 'backends', 'browser')
    .replaceAll('\\', '/');
  const sdkModule = (id, name) =>
    id?.split('?')[0].replaceAll('\\', '/') === sdkBrowser + '/' + name;
  const collectLicenses = () => ({
    name: 'urivf:release-licenses',
    moduleParsed({ id }) {
      inputs.add(id);
    },
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle))
        if (item.type === 'chunk') for (const id of Object.keys(item.modules)) modules.add(id);
        else
          for (const file of item.originalFileNames ?? []) inputs.add(path.resolve(runner, file));
    },
  });
  await build({
    root: runner,
    mode: debug ? 'development' : 'production',
    define: {
      __URIVF_BUILD_MODE__: JSON.stringify(mode),
      'process.env.NODE_ENV': JSON.stringify(debug ? 'development' : 'production'),
      'import.meta.env.DEV': JSON.stringify(debug),
      'import.meta.env.PROD': JSON.stringify(!debug),
    },
    configFile: path.join(runner, 'vite.config.ts'),
    base: './',
    experimental: {
      renderBuiltUrl: (file, context) =>
        context.hostType === 'html' ? './' + file : { relative: true },
    },
    publicDir: false,
    build: {
      rolldownOptions: { ...optimization, input: htmlFile },
      outDir: output,
      emptyOutDir: false,
      assetsDir: 'chunks',
      manifest: true,
      sourcemap: debug,
      minify: debug ? false : 'oxc',
      cssMinify: debug ? false : 'lightningcss',
    },
    plugins: [...session.plugins, collectLicenses()],
    worker: {
      format: 'es',
      plugins: () => [...session.workerPlugins(), collectLicenses()],
      rolldownOptions: {
        ...optimization,
        output: {
          entryFileNames({ facadeModuleId }) {
            return sdkModule(facadeModuleId, 'ganesh/renderer-worker.js')
              ? 'chunks/urivf-render-worker-[hash].js'
              : 'chunks/[name]-[hash].js';
          },
        },
      },
    },
  });
  const viteManifest = path.join(output, '.vite/manifest.json');
  const entry = verifyReleaseEntries(output, readJson(viteManifest), htmlEntry);
  if (htmlEntry !== 'index.html') {
    const htmlOutput = localFile(output, htmlEntry);
    fs.renameSync(htmlOutput, path.join(output, 'index.html'));
    let folder = path.dirname(htmlOutput);
    while (folder !== output && !fs.readdirSync(folder).length) {
      fs.rmdirSync(folder);
      folder = path.dirname(folder);
    }
  }
  fs.unlinkSync(viteManifest);
  fs.rmdirSync(path.dirname(viteManifest));
  // The bundle inputs hold no renderer the app does not declare: neither its package nor the
  // SDK backend that drives it.
  const supplied = renderSupply(config);
  const foreign = [...modules].filter((id) => {
    const file = id.split('?')[0].replaceAll('\\', '/');
    return (
      (!supplied.ganesh &&
        (/\/node_modules\/(?:@urivf\/skia-web|canvaskit-wasm)\//.test(file) ||
          file.startsWith(sdkBrowser + '/ganesh/'))) ||
      engineNames.some(
        (name) =>
          !supplied[name] &&
          (file.includes('/node_modules/' + engineRuntimes[name].runtime.package + '/') ||
            file.startsWith(sdkBrowser + '/' + name + '/')),
      )
    );
  });
  if (foreign.length)
    throw new Error('The bundle holds a renderer the app does not declare: ' + foreign.join(', '));
  const workers = fileTree(output).filter((name) => rendererWorkerPath.test(name));
  const usesWebRenderer = [...modules].some((id) => sdkModule(id, 'ganesh/render-worker-port.js'));
  if (workers.length !== (usesWebRenderer ? 1 : 0))
    throw new Error('Urivf render worker does not match the application module graph');
  for (const source of [files, project.files ?? []])
    for (const [name, bytes] of source) writeAsset(output, name, bytes);
  const licenses = writeLicenses(output, value, modules);
  observeInputs?.([...inputs, ...modules, ...licenses]);
  if (pwa) {
    writeJson(path.join(output, 'manifest.webmanifest'), {
      id: pwa.id,
      start_url: './',
      scope: './',
      display: 'standalone',
      name: config.displayName ?? config.name,
      short_name: pwa.shortName,
      theme_color: pwa.themeColor,
      background_color: pwa.themeColor,
      icons,
    });
    const optional = optionalRuntime(renderSupply(config).profile);
    writeAsset(
      output,
      'sw.js',
      serviceWorker(
        pwa.id,
        inventory(output).map((file) => (optional(file.path) ? { ...file, optional: true } : file)),
      ),
    );
  }
  if (target === 'web' && !debug) await compressFiles(output);
  const data = identity({
    ...profileValues(config),
    ...Object.fromEntries(
      engineNames
        .filter((name) => value[name])
        .map((name) => [name, engineIdentity(value[name].manifest)]),
    ),
    target,
    mode,
    format: pwa ? 'pwa' : target,
    appId: name,
    name: config.name,
    version,
    appEntry: config.appEntry,
    appEntryExport: config.appEntryExport,
    entry,
    sdkVersion: readJson(path.join(value.roots['@urivf/sdk'], 'package.json')).version,
    rendererWorker: workers[0],
    ...(value.runtime ? { canvasKit: rendererIdentity(value.runtime.manifest) } : {}),
    backend,
    toolchain: project.toolchain,
    files: inventory(output),
  });
  writeJson(path.join(output, buildFile), { ...data, buildId: hash(JSON.stringify(data)) });
  return verifyFrontend(output, value, target, backend);
}

function checkInstallManifest(directory, data, pwa) {
  const manifest = readJson(localFile(directory, 'manifest.webmanifest'));
  if (
    manifest.id !== pwa.id ||
    manifest.display !== 'standalone' ||
    manifest.start_url !== './' ||
    manifest.scope !== './' ||
    !Array.isArray(manifest.icons)
  ) {
    throw new Error('Invalid PWA installation manifest');
  }
  for (const size of ['192x192', '512x512']) {
    if (
      !manifest.icons.some(
        (icon) =>
          icon.sizes === size &&
          icon.type === 'image/png' &&
          icon.src.startsWith('./icons/') &&
          data.files.some((file) => file.path === icon.src.slice(2)),
      )
    ) {
      throw new Error('Missing PWA installation icon ' + size);
    }
  }
}

export function verifyFrontend(directory, expected, target, backend) {
  const { config, name, version, roots, runtime: expectedRuntime } = expected;
  directory = path.resolve(directory);
  if (!fs.existsSync(directory))
    throw new Error(
      'Frontend input missing at ' +
        directory +
        '. Run urivf build --target ' +
        (target === 'web' ? 'web' : '<os>') +
        ' first.',
    );
  if (
    path.relative(directory, fs.realpathSync(directory)) ||
    !fs.lstatSync(directory).isDirectory()
  )
    throw new Error('Frontend input must be an ordinary directory: ' + directory);
  const data = readJson(localFile(directory, buildFile));
  const pwa = target === 'web' ? config.targets.web?.pwa : undefined;
  const sdk = roots && readJson(path.join(roots['@urivf/sdk'], 'package.json'));
  const expectedProfile = profileValues(config);
  const supplied = renderSupply(config);
  if (
    Object.entries(expectedProfile).some(
      ([key, value]) => JSON.stringify(data[key]) !== JSON.stringify(value),
    ) ||
    data.target !== target ||
    data.format !== (pwa ? 'pwa' : target) ||
    data.appId !== name ||
    data.name !== config.name ||
    data.version !== version ||
    data.appEntry !== config.appEntry ||
    data.appEntryExport !== config.appEntryExport ||
    typeof data.sdkVersion !== 'string' ||
    (sdk && data.sdkVersion !== sdk.version)
  )
    throw new Error('Frontend input belongs to another app, version, target or SDK');
  if (
    data.backend?.kind !== (target === 'web' ? 'wasm' : 'native') ||
    data.backend.protocolVersion !== backendProtocol ||
    !/^[a-f0-9]{64}$/.test(data.backend.sourceId) ||
    typeof data.backend.backendVersion !== 'string' ||
    (backend && backendHash(data.backend) !== backendHash(backend))
  )
    throw new Error(
      'Frontend backend contract differs from the app source, protocol or Cargo lock',
    );
  const { files, bytes } = verifyInventory(directory, data.files, [buildFile]);
  const names = data.files.map((file) => file.path);
  const wasmFiles = names.filter((name) => name.startsWith('runtime/backend/'));
  const pwaFiles = names.includes('sw.js') || names.includes('manifest.webmanifest');
  if (
    !/^(?:chunks\/[\w.-]+\.m?js)$/.test(data.entry) ||
    !names.includes(data.entry) ||
    !names.includes('index.html') ||
    // A build ships CanvasKit exactly when its app lists a Ganesh profile, and the runtime of
    // another renderer exactly when it lists a profile of that one. None leaves its license.
    (supplied.ganesh
      ? canvasKitFiles.some((name) => !names.includes(name))
      : data.canvasKit !== undefined ||
        data.rendererWorker !== undefined ||
        names.some(
          (name) =>
            canvasKitFiles.includes(name) ||
            name.startsWith('runtime/canvaskit.') ||
            rendererLicenses.ganesh.test(name),
        )) ||
    engineNames.some((engine) =>
      supplied[engine]
        ? engineFiles[engine].some((name) => !names.includes(name))
        : data[engine] !== undefined ||
          names.some(
            (name) =>
              name.startsWith(engineRuntimes[engine].directory) ||
              engineFiles[engine].includes(name) ||
              rendererLicenses[engine].test(name),
          ),
    ) ||
    (data.rendererWorker !== undefined &&
      (!rendererWorkerPath.test(data.rendererWorker) || !names.includes(data.rendererWorker))) ||
    names.some((name) => rendererWorkerPath.test(name) && name !== data.rendererWorker) ||
    (pwa ? !['sw.js', 'manifest.webmanifest'].every((name) => names.includes(name)) : pwaFiles) ||
    (target === 'web'
      ? !backendFiles.every((name) => wasmFiles.includes('runtime/backend/' + name))
      : wasmFiles.length !== 0) ||
    names.some((name, index) => index > 0 && name <= names[index - 1]) ||
    data.buildId !== hash(JSON.stringify(identity(data)))
  )
    throw new Error('Invalid frontend build inventory/identity');
  const html = fs.readFileSync(localFile(directory, 'index.html'), 'utf8');
  if (
    !html.includes('<!--urivf-base-->') ||
    !html.includes('./' + data.entry) ||
    html.includes('./manifest.webmanifest') !== !!pwa
  )
    throw new Error('Missing or mismatched frontend HTML entry');
  if (pwa) checkInstallManifest(directory, data, pwa);
  if (supplied.ganesh) {
    const runtime = readJson(localFile(directory, canvasKitManifest));
    checkWebRuntimeManifest(runtime);
    if (
      runtime.files.some(
        (file) =>
          !data.files.some(
            (record) =>
              record.path === canvasKitDirectory + file.path && record.sha256 === file.sha256,
          ),
      ) ||
      backendHash(data.canvasKit) !== backendHash(rendererIdentity(runtime)) ||
      (expectedRuntime &&
        backendHash(data.canvasKit) !== backendHash(rendererIdentity(expectedRuntime.manifest)))
    )
      throw new Error('Frontend CanvasKit runtime identity mismatch');
  }
  for (const engine of engineNames.filter((name) => supplied[name])) {
    const { runtime, directory: served } = engineRuntimes[engine];
    const manifest = readJson(localFile(directory, served + runtime.manifest));
    checkEngineManifest[engine](manifest);
    if (
      manifest.files.some(
        (file) =>
          !data.files.some(
            (record) => record.path === served + file.path && record.sha256 === file.sha256,
          ),
      ) ||
      backendHash(data[engine]) !== backendHash(engineIdentity(manifest)) ||
      (expected[engine] &&
        backendHash(data[engine]) !== backendHash(engineIdentity(expected[engine].manifest)))
    )
      throw new Error('Frontend ' + runtime.name + ' runtime identity mismatch');
  }
  return { ...data, directory, fileCount: files, bytes };
}
