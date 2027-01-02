// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { readFeatures } from '@urivf/tooling-contracts/feature-packages';
import { isBuiltin } from 'node:module';
import { createHash } from 'node:crypto';
import react from '@vitejs/plugin-react';
import { mergeConfig } from 'vite';
import {
  frontendHtml,
  appFiles,
  inspectRunner,
  prepareRunnerFiles,
  readApp,
  canvasKitDirectory,
  renderSupply,
  palettevDirectory,
  graphiteDirectory,
} from './runner.mjs';
import { mediaType } from './content.mjs';
import { createDevUpdates } from './dev-updates.mjs';
import { appLocalizationsPlugin } from './localizations.mjs';

const retired =
  /^(?:react-native(?:-web|-windows|-macos|-linux)?|@react-native\/[^/]+|metro(?:-[^/]+)?|@urivf\/(?:metro|static-aot|skia-(?:rn|native)))(?:\/|$)/;
const native =
  /(?:^|\/)@tauri-apps\/|@urivf\/sdk\/backends\/tauri(?:$|[-./?])|\/backends\/tauri(?:-[a-z-]+)?\.[jt]s(?:\?|$)/;
const nativeGlobal = /\b(?:__TAURI__|__TAURI_INTERNALS__)\b|\b(?:window|globalThis)\.isTauri\b/;
const within = (directory, file) => {
  const relative = path.relative(directory, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};
const backendId = 'virtual:urivf-backend';
const frontendEntry = '/__urivf/entry.js';
const jsxModule = /\.[jt]sx$/;
const designPackages = ['@urivf/material', '@urivf/cupertino'];

export const crossOriginIsolationHeaders = Object.freeze({
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
});

export function defineAppConfig(directory, overrides = {}) {
  const value = inspectRunner(directory);
  const { app, roots } = value;
  const packages = Object.keys(roots).filter((name) => name !== 'vite');
  const hasReactPlugin = overrides.plugins
    ?.flat(Infinity)
    .some((plugin) => plugin?.name === 'vite:react-refresh');
  return mergeConfig(
    {
      root: app,
      plugins:
        value.config.appEntryExport && !hasReactPlugin ? [react({ include: jsxModule })] : [],
      base: './',
      publicDir: false,
      cacheDir: path.join(app, '.urivf/vite'),
      resolve: { dedupe: packages },
      optimizeDeps: {
        include: [
          'react',
          'react/jsx-runtime',
          'react/jsx-dev-runtime',
          'react-dom',
          'react-dom/client',
        ],
        exclude: packages.filter(
          (name) =>
            !designPackages.includes(name) &&
            (name.startsWith('@urivf/') || value.config.packages?.includes(name)),
        ),
      },
      build: {
        assetsDir: 'chunks',
        manifest: true,
        target: 'es2022',
        reportCompressedSize: false,
      },
      worker: { format: 'es' },
      server: {
        strictPort: true,
        fs: { allow: [app, ...Object.values(roots)] },
        watch: {
          ignored: (file) =>
            [
              '.urivf',
              'backend',
              'platform',
              ...(value.config.platforms ?? []).filter((os) => os !== 'web'),
            ].some((name) => within(path.join(app, name), path.resolve(file))),
        },
      },
    },
    overrides,
  );
}

/** The SDK backend module of each renderer, as `render-backends.js` imports it. */
const backendModules = {
  '@urivf/skia-web': { folder: 'ganesh', profiles: 'a Ganesh profile' },
  '@urivf/palettev-web': { folder: 'palettev', profiles: 'a palettev profile' },
  '@urivf/graphite-web': { folder: 'graphite', profiles: 'graphite-webgpu' },
};

/**
 * Leaves the SDK backend of every renderer the app does not declare out of the module graph.
 * `render-backends.js` is the one SDK module that names the backends; its import of such a
 * backend becomes a rejection, which the profile selection never reaches. A renderer package
 * the build does not supply cannot be imported at all.
 */
function renderBackends(value) {
  const { excluded } = renderSupply(value.config);
  const sdkBrowser = path
    .join(value.roots['@urivf/sdk'], 'dist', 'backends', 'browser')
    .replaceAll('\\', '/');
  // Vite and Node may spell the drive of one Windows path in different cases.
  const key = (file) => (process.platform === 'win32' ? file.toLowerCase() : file);
  const selector = key(sdkBrowser + '/render-backends.js');
  return {
    name: 'urivf:render-backends',
    enforce: 'pre',
    resolveId(specifier, importer) {
      const name = excluded.find(
        (candidate) => specifier === candidate || specifier.startsWith(candidate + '/'),
      );
      if (name)
        this.error(
          '"' +
            specifier +
            '" from ' +
            (importer ?? 'entry') +
            ' belongs to a renderer this build does not supply; list ' +
            backendModules[name].profiles +
            ' in urivf.renderProfiles to use it',
        );
    },
    transform(code, id) {
      if (!excluded.length || key(id.split('?')[0].replaceAll('\\', '/')) !== selector) return;
      let result = code;
      for (const name of excluded) {
        const { folder, profiles } = backendModules[name];
        const pattern = new RegExp('import\\((["\'])\\./' + folder + '/backend\\.js\\1\\)');
        if (!pattern.test(result))
          this.error('The SDK render backend selector no longer imports ./' + folder);
        result = result.replace(
          pattern,
          'Promise.reject(new Error(' +
            JSON.stringify(
              'This build supplies no ' + folder + ' backend; it lists no ' + profiles,
            ) +
            '))',
        );
      }
      return { code: result, map: null };
    },
  };
}

/** Keeps each target to its own modules, and gives a native app the `fetch` of its host. */
export function verifyModules(value, target) {
  const { app, roots } = value;
  const packages = Object.keys(roots).filter((name) => name !== 'vite');
  return {
    name: 'urivf:modules',
    enforce: 'pre',
    async resolveId(specifier, importer, options) {
      if (specifier.startsWith('node:') || isBuiltin(specifier) || retired.test(specifier))
        this.error('Unsupported DOM import "' + specifier + '" from ' + (importer ?? 'entry'));
      if (target === 'web' && native.test(specifier))
        this.error('Web target cannot import "' + specifier + '" from ' + (importer ?? 'entry'));
      const name = packages.find(
        (candidate) => specifier === candidate || specifier.startsWith(candidate + '/'),
      );
      if (!name) return;
      const module =
        target === 'native' && specifier === '@urivf/sdk/fetch'
          ? '@urivf/sdk/backends/tauri-fetch'
          : specifier;
      const result = await this.resolve(module, importer, { ...options, skipSelf: true });
      if (
        result &&
        !result.external &&
        path.isAbsolute(result.id) &&
        ![roots[name], path.join(app, '.urivf/vite')].some((root) => within(root, result.id))
      )
        this.error('"' + specifier + '" resolved outside the app installation: ' + result.id);
      return result;
    },
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type !== 'chunk') continue;
        for (const id of Object.keys(item.modules)) {
          const file = id.replaceAll('\\', '/');
          const name = file.split('/node_modules/').at(-1);
          if (
            retired.test(name) ||
            id.includes('__vite-browser-external') ||
            (target === 'web' && native.test(file))
          )
            this.error('Unsupported ' + target + ' graph module: ' + id);
        }
        if (target === 'web' && nativeGlobal.test(item.code))
          this.error('Web bundle contains a Tauri global');
      }
    },
  };
}

export function frontendSession(initial, target, backend, { dev = false, os, onClosed } = {}) {
  let value = initial;
  let deployment = prepareRunnerFiles(value, target);
  let server;
  let fastRefresh = false;
  const { app } = value;
  const packageFile = path.join(app, 'package.json');
  const assetInputs = (config) =>
    new Set(
      [
        ...config.assets.flatMap(({ path: name, notice }) => [name, notice?.path].filter(Boolean)),
        ...(target === 'web' ? (config.targets.web?.pwa?.icons ?? []) : []).map(({ src }) => src),
      ].map((file) => path.resolve(app, file)),
    );
  const pwa = () => target === 'web' && !!value.config.targets.web?.pwa;
  let assets = assetInputs(value.config);
  let pendingAssets = assets;
  function invalidate(file, instance = server) {
    if (!instance) return;
    const graph = instance.environments.client.moduleGraph;
    if (file) graph.onFileChange(file.replaceAll('\\', '/'));
    else {
      for (const id of [backendId, frontendEntry]) {
        const module = graph.getModuleById('\0' + id);
        if (module) graph.invalidateModule(module);
      }
    }
  }
  const updates = dev
    ? createDevUpdates(app, value.roots.vite, {
        onClosed,
        invalidate,
        classify(file) {
          if (file === packageFile || assets.has(file) || pendingAssets.has(file)) return 'assets';
          if (file.endsWith('.css')) return 'vite';
          // The build writes modules from these. Only an app that imports one sees it change.
          const local = path.relative(app, file).replaceAll('\\', '/');
          if (
            /^assets\/shaders\/.+(?:\.wgsl|\.effect\.json)$/.test(local) &&
            !server.environments.client.moduleGraph.getModulesByFile(file.replaceAll('\\', '/'))
              ?.size
          )
            return 'ignore';
          const name = local.split('/')[0];
          if (
            target === 'native' &&
            name === 'web' &&
            !value.config.targets.native.html?.startsWith('./web/')
          )
            return 'ignore';
          if (
            !within(app, file) ||
            ['node_modules', 'backend', 'platform', 'dist'].includes(name) ||
            name.startsWith('.') ||
            file === path.join(app, 'package-lock.json')
          )
            return 'ignore';
          const entry = file === path.resolve(app, value.config.appEntry);
          if (fastRefresh && jsxModule.test(file) && (!entry || value.config.appEntryExport))
            return 'vite';
          return entry ? 'entry' : 'widget';
        },
        refresh() {
          pendingAssets = assetInputs(readApp(app).config);
          server.watcher.add([...pendingAssets]);
          const next = inspectRunner(app);
          if (!next.config.targets[target])
            throw Error('Declare targets.' + target + ' in package.json');
          const files = appFiles(next, true, target);
          return () => {
            value = next;
            deployment = files;
            assets = pendingAssets;
            invalidate();
          };
        },
      })
    : undefined;
  if (dev && target === 'native')
    updates.backend({
      state: 'pending',
      sourceId: backend.identity.sourceId,
      buildId: backend.developmentBuildId,
    });
  function moduleSource() {
    const { config, version } = value;
    const frontend = JSON.stringify({
      target,
      name: config.name,
      displayName: config.displayName ?? config.name,
      appVersion: version,
      pwa: pwa(),
      ...(target === 'web' && config.targets.web.expandableView ? { expandableView: true } : {}),
      renderProfiles: deployment.metadata.renderProfiles,
      ...(value.runtime ? { canvasKitRuntime: canvasKitDirectory } : {}),
      ...(value.palettev ? { palettevRuntime: palettevDirectory } : {}),
      ...(value.graphite ? { graphiteRuntime: graphiteDirectory } : {}),
      assets: deployment.metadata.assets,
    });
    const adapters = readFeatures(value, target).filter((feature) => feature.adapter);
    const plugins = adapters.map(
      ({ adapter }, i) =>
        'import feature' + i + ' from ' + JSON.stringify(adapter.replaceAll('\\', '/')) + ';',
    );
    plugins.push(
      'export const featurePlugins = [' + adapters.map((_, i) => 'feature' + i).join(',') + '];',
    );
    const expected = JSON.stringify(backend.identity);
    if (target === 'native')
      return [
        ...plugins,
        'import { openTauriBackend } from "@urivf/sdk/backends/tauri";',
        'export const frontend = ' + frontend + ';',
        'export const openBackend = (root, signal) => openTauriBackend(root, ' +
          expected +
          ', ' +
          !dev +
          ', signal, ' +
          (JSON.stringify(backend.developmentBuildId) ?? 'undefined') +
          ');',
      ].join('\n');
    const hash = createHash('sha256')
      .update(backend.files.get('runtime/backend/backend_bg.wasm'))
      .digest('hex');
    return [
      ...plugins,
      'import { openWasmBackend } from "@urivf/sdk/backends/web-wasm";',
      'export const frontend = ' + frontend + ';',
      'export const openBackend = (root, signal) => openWasmBackend(root, ' +
        expected +
        ', ' +
        JSON.stringify(hash) +
        ', signal);',
    ].join('\n');
  }
  const plugin = {
    name: 'urivf:frontend',
    config() {
      const designs = designPackages.filter((name) => value.roots[name]);
      if (!designs.length) return;
      // Pre-bundle imported design modules for iOS's WebView protocol proxy.
      // Keep core and the runtime external so all widgets share one instance.
      const optimizeDeps =
        dev && target === 'native' && os === 'ios'
          ? { entries: [value.config.appEntry, 'node_modules/@urivf/vite/src/client.mjs'] }
          : { exclude: designs };
      return { optimizeDeps };
    },
    resolveId(id) {
      if (id === backendId || (id === frontendEntry && value.config.appEntryExport))
        return '\0' + id;
    },
    load(id) {
      if (id === '\0' + backendId) return moduleSource();
      if (id === '\0' + frontendEntry && value.config.appEntryExport) {
        const { appEntry, appEntryExport } = value.config;
        return `import { startLazyFrontend } from '@urivf/vite/client';
startLazyFrontend(async () => {
  const module = await import(${JSON.stringify('/' + appEntry.slice(2))});
  const component = module[${JSON.stringify(appEntryExport)}];
  if (!component) throw new Error(${JSON.stringify(appEntry + ' must export ' + appEntryExport)});
  return component;
});`;
      }
    },
    configResolved(config) {
      fastRefresh = config.plugins.some(({ name }) => name === 'vite:react-refresh');
    },
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        const marker = /<script\b[^>]*\bdata-urivf-entry\b[^>]*>\s*<\/script>/i;
        const entry = '/' + value.config.appEntry.slice(2);
        const src = value.config.appEntryExport ? frontendEntry : entry;
        if (marker.test(html))
          return html.replace(marker, '<script type="module" src="' + src + '"></script>');
        for (const quote of ['"', "'"]) {
          const attribute = 'src=' + quote + entry + quote;
          if (html.includes(attribute))
            return html.replace(attribute, 'src=' + quote + src + quote);
        }
        throw new Error('index.html must load the appEntry module: ' + entry);
      },
    },
    configureServer(instance) {
      server = instance;
      // Vite adds these, with the isolation headers among them, only to what it serves itself.
      const { headers } = instance.config.server;
      if (value.config.platforms) {
        instance.middlewares.use(async (req, res, next) => {
          const url = new URL(req.url ?? '/', 'http://localhost');
          if (!['GET', 'HEAD'].includes(req.method) || !['/', '/index.html'].includes(url.pathname))
            return next();
          try {
            const file = frontendHtml(value, target);
            const entry = '/' + path.relative(app, file).replaceAll('\\', '/');
            // The document URL stays at the deployment root. Preserve the selected
            // page's URL base for its own relative stylesheets, images and links.
            let source = fs.readFileSync(file, 'utf8');
            if (!/<base\b/i.test(source))
              source = source.replace(
                /<head(?:\s[^>]*)?>/i,
                '$&<base href="' + path.posix.dirname(entry) + '/">',
              );
            const html = await instance.transformIndexHtml(entry, source, req.url);
            res.writeHead(200, {
              ...headers,
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
            });
            res.end(req.method === 'HEAD' ? undefined : html);
          } catch (error) {
            next(error);
          }
        });
      }
      instance.watcher.add([packageFile, path.join(app, 'src'), ...assets, ...pendingAssets]);
      const sdkWatchers = [];
      const pendingSdkFiles = new Set();
      let sdkReload;
      for (const [name, directory] of Object.entries(value.roots)) {
        if (!name.startsWith('@urivf/')) continue;
        const dist = path.join(directory, 'dist');
        if (!fs.existsSync(dist)) continue;
        const watcher = fs.watch(dist, { recursive: true }, (_event, file) => {
          if (!file || !/\.(?:m?js|json)$/.test(file)) return;
          pendingSdkFiles.add(path.join(dist, file));
          clearTimeout(sdkReload);
          sdkReload = setTimeout(() => {
            for (const changed of pendingSdkFiles) invalidate(changed, instance);
            pendingSdkFiles.clear();
            updates.reload('Installed Urivf SDK changed');
          }, 80);
        });
        watcher.on('error', (error) => instance.config.logger.error(String(error)));
        sdkWatchers.push(watcher);
      }
      instance.httpServer?.once('close', () => {
        clearTimeout(sdkReload);
        for (const watcher of sdkWatchers) watcher.close();
      });
      instance.middlewares.use((req, res, next) => {
        const request = new URL(req.url ?? '/', 'http://localhost');
        if (request.pathname === '/reload' && req.method === 'POST') {
          const { origin, host = req.headers[':authority'] } = req.headers;
          if (origin && new URL(origin).host !== host) return res.writeHead(403).end();
          updates.reload('Manual reload requested');
          return res.writeHead(204).end();
        }
        const name = request.pathname.slice(1);
        if (
          !/^(?:runtime|assets|icons|licenses)\//.test(name) ||
          // Vite transforms asset imports (including raw shaders and JSON) into modules.
          (name.startsWith('assets/') && request.searchParams.has('import')) ||
          !['GET', 'HEAD'].includes(req.method)
        )
          return next();
        const bytes = deployment.files.get(name) ?? backend.files?.get(name);
        if (!bytes) return res.writeHead(404).end();
        res
          .writeHead(200, {
            ...headers,
            'Content-Type': mediaType(name),
            'Content-Length': bytes.length,
            'Cache-Control': 'no-store',
          })
          .end(req.method === 'HEAD' ? undefined : bytes);
      });
    },
  };
  return {
    get deployment() {
      return deployment;
    },
    updateBackend(next, notify = true) {
      // Vite ignores Rust crate directories. Refresh their generated JS with the backend.
      for (const crate of [next.appCrate, ...(next.crates ?? [])]) {
        if (crate) invalidate(path.join(crate.directory, 'bindings/index.js'));
      }
      backend = next;
      invalidate();
      if (target === 'native')
        updates?.backend({
          state: 'pending',
          sourceId: next.identity.sourceId,
          buildId: next.developmentBuildId,
        });
      if (notify) updates?.reload('Web Wasm backend updated');
    },
    drain: updates?.drain,
    report: updates?.report,
    clearError: updates?.clearError,
    developmentStatus: updates?.status,
    backendStatus: updates?.backend,
    workerPlugins: () => [renderBackends(value), verifyModules(value, target)],
    plugins: [
      renderBackends(value),
      verifyModules(value, target),
      ...appLocalizationsPlugin(value.app, value.config.localizations),
      ...(updates ? [updates.plugin] : []),
      plugin,
      {
        name: 'urivf:html',
        transformIndexHtml: {
          order: 'post',
          handler(html, { server }) {
            const head = /<head(?:\s[^>]*)?>/i;
            if (!head.test(html)) throw new Error('Urivf requires an HTML head element');
            const icon = deployment.icons.find(
              ({ sizes, purpose }) => sizes === '192x192' && purpose !== 'maskable',
            );
            const extra =
              (icon
                ? '<link rel="icon" type="image/png" href="' + (server ? '/' : '') + icon.src + '">'
                : '') +
              (server
                ? (updates?.html() ?? '')
                : pwa()
                  ? '<link rel="manifest" href="./manifest.webmanifest">'
                  : '');
            return html.replace(head, '$&<!--urivf-base-->' + extra);
          },
        },
      },
    ],
  };
}
