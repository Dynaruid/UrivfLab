// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import {
  defaultWebRenderProfile,
  defineAssetManifest,
  defineConfig,
} from '@urivf/sdk/runtime/config';
import { createProviderRegistry, webRenderProfiles } from '@urivf/sdk/runtime/providers';
import { resolveAppAssetManifest, verifyAppAssets } from '@urivf/tooling-contracts/app-assets';
import { assertInstalledSupply } from '@urivf/tooling-contracts/installed-supply';
import { featureNames } from '@urivf/tooling-contracts/feature-packages';
import {
  palettevRuntime,
  graphiteRuntime,
  readPalettevRuntime,
  readGraphiteRuntime,
  readWebRuntime,
  rendererPackages,
} from '@urivf/tooling-contracts/web-runtime';
import { supplyVersions } from '@urivf/tooling-contracts/supply-versions';
import { canonicalPath, fileTree, localFile } from '@urivf/tooling-contracts/node-files';
import { generateAppLocalizations } from './localizations.mjs';

export { generateAppLocalizations };

export const viteVersion = supplyVersions.vite;
/** Where a build serves the CanvasKit runtime and its manifest, under the app root. */
export const canvasKitDirectory = 'runtime/';
/** Where a build that supplies a palettev profile serves the palettev runtime, under the app root. */
export const palettevDirectory = 'runtime/palettev/';
/** Where a build that supplies the Graphite profile serves its runtime, under the app root. */
export const graphiteDirectory = 'runtime/graphite/';
/**
 * The runtimes of the renderers that draw without CanvasKit, by their name in `renderSupply` and
 * in what `inspectRunner` returns: where a build serves each and where it puts its notices.
 */
export const engineRuntimes = Object.freeze({
  palettev: {
    runtime: palettevRuntime,
    directory: palettevDirectory,
    notices: 'licenses/palettev-web-' + palettevRuntime.notices,
  },
  graphite: {
    runtime: graphiteRuntime,
    directory: graphiteDirectory,
    notices: 'licenses/graphite-web-' + graphiteRuntime.notices,
  },
});

/**
 * The render profiles a build supplies, the app default first; whether one draws with Ganesh
 * (the build ships CanvasKit), with palettev or with Graphite (it ships that runtime); and the
 * renderer packages the app installs for them, which are the only ones it resolves.
 */
export function renderSupply(config) {
  const profiles = config.renderProfiles ?? [defaultWebRenderProfile];
  const renderers = new Set(profiles.map((id) => webRenderProfiles[id].renderer));
  return {
    profile: profiles[0],
    profiles,
    ganesh: renderers.has('skia-ganesh'),
    palettev: renderers.has('palettev-wgpu'),
    graphite: renderers.has('skia-graphite'),
    packages: Object.entries(rendererPackages)
      .filter(([renderer]) => renderers.has(renderer))
      .map(([, name]) => name),
    excluded: Object.entries(rendererPackages)
      .filter(([renderer]) => !renderers.has(renderer))
      .map(([, name]) => name),
  };
}
const defaults = path.resolve(import.meta.dirname, '../assets');
export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
export const writeJson = (file, value) => {
  const next = JSON.stringify(value, null, 2) + '\n';
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error('Expected a regular file: ' + file);
  if (!existing || fs.readFileSync(file, 'utf8') !== next) fs.writeFileSync(file, next);
};
export const appPath = (app, file) => localFile(app, file.slice(2));
export const relative = (directory, file) => path.relative(directory, file).replaceAll('\\', '/');

export function readApp(app) {
  // Every path of a build comes from this one, in the spelling of the file system.
  app = canonicalPath(fs.realpathSync(app));
  const { urivf, name, version } = readJson(path.join(app, 'package.json'));
  const config = defineConfig(urivf);
  if (typeof name !== 'string' || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name))
    throw new Error('App package.json requires an npm name');
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version))
    throw new Error('App package.json requires a semantic version');
  return { app, config, name, version };
}

export function frontendHtml(value, target) {
  if (!value.config.platforms) return localFile(value.app, 'index.html');
  if (target === 'web') return localFile(value.app, 'web/index.html');
  const custom = value.config.targets.native?.html;
  return custom ? appPath(value.app, custom) : path.join(defaults, 'webview.html');
}

export function inspectRunner(app) {
  const value = readApp(app);
  const runner = value.app;
  const file = localFile(runner, 'package.json');
  localFile(runner, 'vite.config.ts');
  const load = createRequire(file);
  const declarations = readJson(file);
  const packages = { ...declarations.dependencies, ...declarations.devDependencies };
  const nodeModules = path.join(runner, 'node_modules');
  const render = renderSupply(value.config);
  const roots = {};
  for (const name of new Set([
    'react',
    'react-dom',
    'vite',
    '@urivf/vite',
    '@urivf/core',
    '@urivf/sdk',
    // Only the renderers of the declared profiles. The build leaves out the SDK backend of
    // any other, so an app that lists only palettev profiles installs no Skia package.
    ...render.packages,
    '@urivf/tooling-contracts',
    ...(value.config.targets.native ? ['@tauri-apps/api'] : []),
    ...featureNames(value.config),
    ...Object.keys(packages).filter((name) => {
      if (!name.startsWith('@urivf/')) return false;
      const file = path.join(nodeModules, name, 'package.json');
      return (
        name === '@urivf/localizations' ||
        (fs.existsSync(file) && readJson(file).urivf?.schema === 'urivf.package/v1')
      );
    }),
  ])) {
    const own = path.join(nodeModules, name);
    const manifest = path.join(own, 'package.json');
    if (!fs.existsSync(manifest) || readJson(manifest).name !== name)
      throw new Error(
        `Install ${name} in ${runner} with npm install --workspaces=false after supply`,
      );
    roots[name] = fs.realpathSync(own);
  }
  assertInstalledSupply(runner);
  if (readJson(path.join(roots.vite, 'package.json')).version !== viteVersion)
    throw new Error('Install the pinned Vite ' + viteVersion + ' in ' + runner);
  const installed = Object.fromEntries(
    ['react', 'react-dom'].map((name) => [
      name,
      readJson(path.join(roots[name], 'package.json')).version,
    ]),
  );
  const registry = createProviderRegistry();
  const cohort = registry.cohort(
    'web',
    {
      reactVersion: installed.react,
      reactDomVersion: installed['react-dom'],
    },
    render.profile,
  );
  for (const forbidden of [
    'react-native',
    'react-native-web',
    '@react-native',
    'metro',
    'metro-runtime',
    '@urivf/metro',
    '@urivf/skia-rn',
    '@urivf/skia-native',
    '@urivf/static-aot',
  ]) {
    if (fs.existsSync(path.join(nodeModules, forbidden)))
      throw new Error(
        `Retired package ${forbidden} in ${runner}. Resupply and run npm install --workspaces=false.`,
      );
  }
  appPath(value.app, value.config.appEntry);
  return {
    ...value,
    runner,
    load,
    roots,
    cohort,
    ...(render.ganesh ? { runtime: readWebRuntime(runner) } : {}),
    ...(render.palettev ? { palettev: readPalettevRuntime(runner) } : {}),
    ...(render.graphite ? { graphite: readGraphiteRuntime(runner) } : {}),
    vite: () => import(pathToFileURL(load.resolve('vite')).href),
  };
}

function deploymentPath(reference) {
  const name = reference.path.slice(2);
  return name.startsWith('assets/') ? name : 'assets/' + name;
}

export function readIcons(app, pwa) {
  return (
    pwa.icons ??
    [192, 512].map((size) => ({
      src: `./icon-${size}.png`,
      sizes: `${size}x${size}`,
      type: 'image/png',
    }))
  ).map(({ src, sizes, type, purpose }) => {
    const file = appPath(pwa.icons ? app : defaults, src);
    const bytes = fs.readFileSync(file);
    const size = Number.parseInt(sizes, 10);
    if (
      bytes.length < 24 ||
      bytes.length > 2 * 1024 * 1024 ||
      bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== size ||
      bytes.readUInt32BE(20) !== size
    ) {
      throw new Error(`PWA icon must be a ${sizes} PNG: ${src}`);
    }
    return {
      bytes,
      src: 'icons/' + sizes + (purpose ? '-' + purpose.replace(' ', '-') : '') + '.png',
      sizes,
      type,
      ...(purpose ? { purpose } : {}),
    };
  });
}

export function appFiles(value, prepare, target) {
  const { app, config, runtime } = value;
  const render = renderSupply(config);
  for (const [name, { runtime }] of Object.entries(engineRuntimes))
    if (render[name] !== !!value[name])
      throw new Error(runtime.name + ' runtime does not match urivf.renderProfiles');
  if (render.ganesh !== !!runtime)
    throw new Error('CanvasKit runtime does not match urivf.renderProfiles');
  const verified = prepare
    ? resolveAppAssetManifest(app, config.assets).verified
    : verifyAppAssets(app, config.assets);
  const assets = [];
  const files = new Map();
  function publish(name, bytes) {
    const key = name.toLowerCase();
    const existing = files.get(key);
    if (existing && (existing.name !== name || !existing.bytes.equals(bytes)))
      throw new Error('Conflicting frontend file: ' + name);
    files.set(key, { name, bytes });
  }
  const storeAsset = ({ file, bytes, ...metadata }) => {
    const name = deploymentPath(metadata);
    const content = fs.readFileSync(file);
    if (
      content.length !== bytes ||
      createHash('sha256').update(content).digest('hex') !== metadata.sha256
    )
      throw new Error('App asset changed during preparation: ' + file);
    publish(name, content);
    return { ...metadata, path: './' + name };
  };
  for (const { notice, ...asset } of verified) {
    assets.push({ ...storeAsset(asset), ...(notice ? { notice: storeAsset(notice) } : {}) });
  }
  if (
    target === 'native' &&
    config.targets.native?.windows?.some((window) =>
      window.windowsPlatformViews?.includes('urivf.win32.webview'),
    )
  ) {
    const directory = 'src/native-webview';
    const root = localFile(app, directory);
    const names = fileTree(root);
    for (const name of names) {
      if (
        name.length > 240 ||
        !/^[a-z\d][\w.-]*(?:\/[a-z\d][\w.-]*)+$/i.test(name) ||
        name.split('/').some((part) => part.endsWith('.'))
      ) {
        throw new Error('Invalid bundled WebView asset path: ' + name);
      }
      publish('native-webview/' + name, fs.readFileSync(localFile(root, name)));
    }
    publish('native-webview/manifest.json', Buffer.from(JSON.stringify(names) + '\n'));
  }
  // Every target runs the layout engine as WASM: the browser and each native WebView.
  publish(
    'runtime/bento.wasm',
    fs.readFileSync(localFile(value.roots['@urivf/core'], 'dist/hosting/bento.wasm')),
  );
  const pwa = target === 'web' ? config.targets.web?.pwa : undefined;
  const icons = (pwa ? readIcons(app, pwa) : []).map(({ bytes, ...icon }) => {
    publish(icon.src, bytes);
    return { ...icon, src: './' + icon.src };
  });
  if (runtime) {
    for (const { file, bytes } of runtime.runtime) publish(canvasKitDirectory + file.id, bytes);
    publish(
      canvasKitDirectory + 'native-manifest.json',
      Buffer.from(JSON.stringify(runtime.manifest) + '\n'),
    );
    publish('licenses/canvaskit-BSD-3-Clause.txt', fs.readFileSync(runtime.license));
  }
  for (const [name, { runtime, directory, notices }] of Object.entries(engineRuntimes)) {
    const supplied = value[name];
    if (!supplied) continue;
    for (const { file, bytes } of supplied.runtime) publish(directory + file.path, bytes);
    publish(directory + runtime.manifest, Buffer.from(JSON.stringify(supplied.manifest) + '\n'));
    publish(notices, fs.readFileSync(supplied.licenses.notices));
  }
  const metadata = {
    name: config.name,
    target,
    profile: render.profile,
    renderProfiles: render.profiles,
    cohort: value.cohort,
    assets: defineAssetManifest(assets),
  };
  return {
    files: new Map([...files.values()].map(({ name, bytes }) => [name, bytes])),
    icons,
    metadata,
  };
}

/** The declarations, project and localizations the type check of an app reads. */
export function prepareRunnerTypes(value) {
  const { runner, app, config } = value;
  if (config.localizations) generateAppLocalizations(app, config.localizations);
  const generated = path.join(app, '.urivf');
  fs.mkdirSync(generated, { recursive: true });
  if (path.relative(generated, fs.realpathSync(generated)))
    throw new Error('Expected an ordinary .urivf directory');
  const types = `declare module 'virtual:urivf-backend' {
  export const frontend: {
    name: string;
    displayName: string;
    appVersion: string;
    target: 'web' | 'native';
    pwa: boolean;
    /** Whether the view expands behind the toolbar of a mobile browser. Web builds only. */
    expandableView?: boolean;
    /** Render profiles this build supplies. The first is the app default. */
    renderProfiles: readonly import('@urivf/sdk/runtime/config').WebRenderProfileId[];
    /** Directory of the CanvasKit runtime under the app root, when the build supplies it. */
    canvasKitRuntime?: string;
    /** Directory of the palettev runtime under the app root, when a palettev profile is supplied. */
    palettevRuntime?: string;
    /** Directory of the Graphite runtime under the app root, when its profile is supplied. */
    graphiteRuntime?: string;
    assets: readonly import('@urivf/sdk/runtime/config').ResolvedAppAsset[];
  };
  export const featurePlugins: readonly import('@urivf/sdk/platform-plugin').AppPlugin[];
  export function openBackend(root: URL, signal: AbortSignal):
    Promise<import('@urivf/sdk/backends/backend-contract').BackendConnection>;
}
`;
  const file = path.join(generated, 'frontend.d.ts');
  const previous = fs.lstatSync(file, { throwIfNoEntry: false });
  if (previous && !previous.isFile()) throw new Error('Expected a regular file: ' + file);
  if (!previous || fs.readFileSync(file, 'utf8') !== types) fs.writeFileSync(file, types);
  writeJson(path.join(generated, 'tsconfig.json'), {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      lib: ['ES2022', 'DOM', 'DOM.Iterable'],
      types: ['node', 'vite/client'],
      jsx: 'react-jsx',
      strict: true,
      noEmit: true,
      resolveJsonModule: true,
      allowImportingTsExtensions: true,
      skipLibCheck: true,
    },
    include: [
      './frontend.d.ts',
      '../vite.config.ts',
      '../' + relative(runner, appPath(app, config.appEntry)),
      '../src/**/*.ts',
      '../src/**/*.tsx',
    ],
  });
}

export function prepareRunnerFiles(value, target) {
  prepareRunnerTypes(value);
  return appFiles(value, true, target);
}
