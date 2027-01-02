// SPDX-License-Identifier: BSD-3-Clause
import { prepareInstalledRust } from './rust-supply.mjs';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  frontendHtml,
  appFiles,
  generateAppLocalizations,
  inspectRunner,
  prepareRunnerFiles,
  prepareRunnerTypes,
  readApp,
} from '@urivf/vite/runner';
import { buildFrontend, verifyFrontend } from '@urivf/vite/release';
import { crossOriginIsolationHeaders, frontendSession } from '@urivf/vite/frontend-session';
import { resolveAppAssetManifest } from '@urivf/tooling-contracts/app-assets';
import { backendHash } from '@urivf/tooling-contracts/backend-supply';
import {
  backendContract,
  backendBuildMessage,
  compileWasm,
  inspectBackend,
  inspectWasmTools,
  prepareWasm,
} from './backend-project.mjs';
import { backendWatcher } from './backend-watch.mjs';
import { frontendInputs } from './frontend-inputs.mjs';
import { buildStage, readBuildState, writeBuildState } from './build-cache.mjs';
import { acceptsGzip, isAppNavigation, mediaType } from '@urivf/vite/content';
import { localFile } from '@urivf/tooling-contracts/node-files';
import {
  ensureDirectory,
  publishDirectoryWithRetry,
  removeDirectory,
  withPublicationLock,
} from './publication.mjs';

import { buildOutput } from './build-mode.mjs';
import { devCertificate } from './dev-certificate.mjs';
import { appEffects, generateEffects, watchEffects } from '../compiler/generate.js';

const route = { provider: 'web', host: 'browser', target: 'web' };
export const webDirectory = (app, mode) => buildOutput(app, 'web', undefined, mode);
export const hostOs = () =>
  ({ win32: 'windows', darwin: 'macos', linux: 'linux' })[process.platform] ?? process.platform;

export function doctorFrontend(app, target) {
  const result = { schema: 'urivf.doctor/v4', target };
  try {
    const value = inspectRunner(app);
    if (!value.config.targets[target])
      throw new Error('Declare targets.' + target + ' in package.json');
    frontendHtml(value, target);
    appFiles(value, false, target);
    return {
      ...result,
      app: value.app,
      runner: value.runner,
      cohort: value.cohort,
      ready: true,
      exitCode: 0,
    };
  } catch (error) {
    return { ...result, app, error: error.message, ready: false, exitCode: 1 };
  }
}

export function doctorWeb({ app }) {
  const result = { ...doctorFrontend(app, 'web'), ...route, os: hostOs() };
  if (!result.ready) return result;
  try {
    const backend = inspectBackend(readApp(app), 'web', { requireLock: false });
    return {
      ...result,
      backend: backendContract(backend),
      ...(backend.lock ? { tools: inspectWasmTools(app) } : {}),
    };
  } catch (error) {
    return { ...result, ready: false, error: error.message, exitCode: 1 };
  }
}

/** Call with the app's publication lock held. */
export async function prepareFrontend(app, target, signal) {
  const value = inspectRunner(app);
  if (!value.config.targets[target])
    throw new Error('Declare targets.' + target + ' in package.json');
  frontendHtml(value, target);
  await generateEffects(appEffects(value.app), signal);
  prepareInstalledRust(value);
  prepareRunnerFiles(value, target);
  return {
    schema: 'urivf.prepare/v4',
    target,
    app: value.app,
    runner: value.runner,
    cohort: value.cohort,
  };
}

/** Writes what the type check of an app reads and no source holds, whatever its targets. */
export function prepareTypes({ app }, signal) {
  app = fs.realpathSync(app);
  return withPublicationLock(app, async () => {
    const value = inspectRunner(app);
    await generateEffects(appEffects(value.app), signal);
    prepareRunnerTypes(value);
    return { schema: 'urivf.types/v1', app: value.app };
  });
}

export function prepareWeb({ app, updateLock }, signal) {
  app = fs.realpathSync(app);
  return withPublicationLock(app, async () => {
    const result = await prepareFrontend(app, 'web', signal);
    const value = readApp(app);
    const backend = inspectBackend(value, 'web', { requireLock: false });
    await prepareWasm(value, backend, updateLock, signal);
    return {
      ...result,
      ...route,
      os: hostOs(),
      backend: backendContract(inspectBackend(value, 'web')),
    };
  });
}

export async function publishFrontend(
  value,
  target,
  project,
  destination,
  verifyInputs,
  signal,
  mode = 'release',
) {
  signal.throwIfAborted();
  // Generated sources come before the inputs of the build are read.
  if (value.config.localizations) generateAppLocalizations(value.app, value.config.localizations);
  await generateEffects(appEffects(value.app), signal);
  const started = performance.now();
  const contract = backendContract(project);
  const stateFile = path.join(
    value.app,
    '.urivf',
    'frontend-' + target + (mode === 'debug' ? '-debug' : '') + '-inputs.json',
  );
  const previous = readBuildState(stateFile);
  // Package-provided assets become app-local files and must exist before hashing the app.
  if (value.config.assets.some((asset) => asset.packageSource))
    resolveAppAssetManifest(value.app, value.config.assets);
  const inputs = frontendInputs(value, target, project, contract);
  const summary = ({ files: _inventory, ...rest }) => ({ ...rest, directory: destination });
  let reason = inputs ? 'frontend inputs changed' : 'Vite inputs cannot be tracked';
  if (previous?.key && inputs?.key(previous.dependencies) === previous.key) {
    try {
      const release = verifyFrontend(destination, inspectRunner(value.app), target, contract);
      if (release.buildId !== previous.buildId || (release.mode ?? 'release') !== mode)
        throw Error('Unexpected frontend build');
      buildStage('vite', started, {
        target,
        calls: 0,
        buildId: release.buildId,
        reason: 'verified ' + mode + ' frontend reused',
      });
      return summary(release);
    } catch {
      reason = 'frontend output is missing or changed';
    }
  }
  const parent = ensureDirectory(path.dirname(destination));
  const stage = fs.mkdtempSync(path.join(parent, '.frontend-'));
  try {
    let dependencies;
    const release = await buildFrontend(
      value.app,
      stage,
      target,
      project,
      contract,
      (entries) => {
        dependencies = inputs?.ownedDependencies(entries);
      },
      mode,
    );
    signal.throwIfAborted();
    const current = readApp(value.app);
    if (
      backendHash(current) !== backendHash(value) ||
      backendHash(backendContract(verifyInputs(current))) !== backendHash(contract)
    )
      throw new Error('App inputs changed during the frontend build');
    if (
      inputs &&
      frontendInputs(current, target, project, contract, inputs.environment)?.primary !==
        inputs.primary
    )
      throw new Error('Vite input files or environment changed during the frontend build');
    await publishDirectoryWithRetry(stage, destination, signal);
    const key = inputs?.key(dependencies);
    if (key) writeBuildState(stateFile, { key, dependencies, buildId: release.buildId });
    else if (fs.existsSync(stateFile)) fs.unlinkSync(stateFile);
    buildStage('vite', started, {
      target,
      calls: 1,
      buildId: release.buildId,
      previousBuildId: previous?.buildId,
      reason: inputs && !dependencies ? 'Vite used inputs outside the app' : reason,
    });
    return summary(release);
  } finally {
    removeDirectory(stage, parent);
  }
}

export function buildWebApplication({ app, mode }, signal) {
  app = fs.realpathSync(app);
  return withPublicationLock(app, async () => {
    const value = readApp(app);
    const backend = (value) => inspectBackend(value, 'web');
    const project = await compileWasm(value, backend(value), signal, mode);
    const summary = await publishFrontend(
      value,
      'web',
      project,
      webDirectory(app, mode),
      backend,
      signal,
      mode,
    );
    return { ...summary, ...route, os: hostOs() };
  });
}

export async function openVite(
  {
    app,
    host = '127.0.0.1',
    port = 8081,
    advertisedHost,
    target = 'web',
    os = hostOs(),
    backend,
    crossOriginIsolated,
    https,
  },
  signal,
) {
  const value = inspectRunner(app);
  const { runner } = value;
  const effects = appEffects(value.app);
  const updateEffects = (signal) =>
    withPublicationLock(value.app, () => generateEffects(effects, signal), { wait: signal });
  await updateEffects(signal);
  const serverClosed = new AbortController();
  const frontend = frontendSession(value, target, backend, {
    dev: true,
    os,
    onClosed: () => serverClosed.abort(),
  });
  const { createServer } = await value.vite();
  const lifetime = AbortSignal.any([signal, serverClosed.signal]);
  const effectChanged = watchEffects(effects, {
    generate: () => updateEffects(lifetime),
    report: (error) => frontend.report(error, 'effectError'),
    clear: () => frontend.clearError('effectError'),
    signal: lifetime,
  });
  const event = {
    event: 'urivf.dev.ready',
    ...route,
    ...(target === 'native' ? { host: 'tauri' } : {}),
    os,
    target,
    format: target === 'web' && value.config.targets.web.pwa ? 'pwa' : target,
    app: value.app,
    runner,
    session: randomUUID(),
  };
  const server = await createServer({
    root: runner,
    define: { __URIVF_BUILD_MODE__: JSON.stringify('debug') },
    configFile: path.join(runner, 'vite.config.ts'),
    server: {
      host,
      port,
      strictPort: true,
      ...(https ? { https: devCertificate(value.app, host) } : {}),
      ...((crossOriginIsolated ?? value.config.crossOriginIsolated)
        ? { headers: crossOriginIsolationHeaders }
        : {}),
      ...(advertisedHost ? { allowedHosts: [advertisedHost] } : {}),
    },
    plugins: [
      ...frontend.plugins,
      {
        name: 'urivf:dev-session',
        config(config) {
          if (
            target !== 'native' ||
            !['android', 'ios'].includes(os) ||
            config.server?.ws === false
          )
            return;
          // Tauri can serve mobile development modules from the embedded protocol.
          // The HMR socket connects directly to the Vite endpoint, including via adb reverse.
          return {
            server: {
              ws: {
                protocol: config.server?.https ? 'wss' : 'ws',
                host: advertisedHost ?? host,
                clientPort: port,
              },
            },
          };
        },
        configureServer(server) {
          server.httpServer?.once('error', (error) => serverClosed.abort(error));
          server.watcher.on('all', (_event, file) => effectChanged(file));
          server.middlewares.use((req, res, next) => {
            if (req.method !== 'GET' || req.url !== '/__urivf/status') return next();
            res
              .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
              .end(JSON.stringify({ ...event, hmr: frontend.developmentStatus() }));
          });
        },
      },
    ],
  });
  try {
    await server.listen();
    signal.throwIfAborted();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') throw new Error('Vite did not bind a TCP port');
    const protocol = server.config.server.https ? 'https' : 'http';
    const url = (hostname) =>
      new URL(
        `${protocol}://${
          hostname.includes(':') && !hostname.startsWith('[') ? '[' + hostname + ']' : hostname
        }:${address.port}/`,
      ).href;
    event.url = url(advertisedHost ?? host);
    process.stderr.write(JSON.stringify(event) + '\n');
    return {
      server,
      event,
      frontend,
      closed: serverClosed.signal,
      healthUrl: url(host === '0.0.0.0' ? '127.0.0.1' : host),
    };
  } catch (error) {
    await server.close();
    throw error;
  }
}

export async function devWeb(options, signal) {
  const app = fs.realpathSync(options.app);
  let project = await withPublicationLock(app, () => {
    const value = readApp(app);
    return compileWasm(value, inspectBackend(value, 'web'), signal, 'debug');
  });
  const { server, event, frontend, closed } = await openVite(
    { ...options, app, backend: project },
    signal,
  );
  const controller = new AbortController();
  const lifetime = AbortSignal.any([signal, closed, controller.signal]);
  let pending;
  let requested = 0;
  const report = (error) => {
    if (lifetime.aborted) return;
    frontend.report(new Error(backendBuildMessage(error, 'web')));
  };
  async function rebuild() {
    let revision;
    do {
      revision = requested;
      try {
        lifetime.throwIfAborted();
        // An effect of the same session may be compiling.
        const update = await withPublicationLock(
          app,
          async () => {
            const value = readApp(app);
            const next = inspectBackend(value, 'web');
            watcher.update(next.watch);
            if (backendHash(backendContract(next)) === backendHash(backendContract(project)))
              return;
            return compileWasm(value, next, lifetime, 'debug');
          },
          { wait: lifetime },
        );
        lifetime.throwIfAborted();
        if (revision !== requested) continue;
        if (update) {
          project = update;
          frontend.updateBackend(project);
        } else frontend.clearError();
      } catch (error) {
        if (revision === requested) report(error);
      }
    } while (!lifetime.aborted && revision !== requested);
  }
  const watcher = backendWatcher(() => {
    requested++;
    pending ??= rebuild().finally(() => {
      pending = undefined;
    });
  }, report);
  try {
    watcher.update(project.watch);
    if (!lifetime.aborted) await once(lifetime, 'abort');
    signal.throwIfAborted();
    if (closed.reason instanceof Error && closed.reason.name !== 'AbortError')
      closed.throwIfAborted();
    return { ...event, exitCode: 0 };
  } finally {
    watcher.close();
    controller.abort();
    await pending;
    await server.close();
  }
}

export async function runWeb(
  { app, directory, mode, port = 4173, host = '127.0.0.1', base = '/', crossOriginIsolated },
  signal,
) {
  const value = readApp(app);
  const headers =
    (crossOriginIsolated ?? value.config.crossOriginIsolated) ? crossOriginIsolationHeaders : {};
  directory = path.resolve(directory ?? webDirectory(value.app, mode));
  const readFrontend = () => {
    const frontend = verifyFrontend(directory, value, 'web');
    if (mode && (frontend.mode ?? 'release') !== mode)
      throw Error('Web frontend build mode differs from --mode ' + mode);
    return frontend;
  };
  let release = readFrontend();
  let names = new Set(release.files.map(({ path }) => path));
  if (!/^\/(?:[\w-]+\/)*$/.test(base))
    throw new Error('--base requires / or a path such as /demo/');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
    if (base !== '/' && url.pathname === base.slice(0, -1))
      return res.writeHead(308, { Location: base + url.search }).end();
    if (!url.pathname.startsWith(base)) return res.writeHead(404).end();
    try {
      const manifest = JSON.parse(fs.readFileSync(localFile(directory, 'build.json'), 'utf8'));
      if (manifest.buildId !== release.buildId) {
        release = readFrontend();
        names = new Set(release.files.map(({ path }) => path));
      }
      const request = decodeURIComponent(url.pathname.slice(base.length));
      const navigation =
        req.headers['sec-fetch-mode'] === 'navigate' || req.headers.accept?.includes('text/html');
      const file =
        request === ''
          ? 'index.html'
          : request === 'build.json' || names.has(request)
            ? request
            : navigation && isAppNavigation(request)
              ? 'index.html'
              : null;
      if (!file) return res.writeHead(404).end();
      const rebased = file === 'index.html' && request !== '' && request !== 'index.html';
      const compressed = !rebased && names.has(file + '.gz');
      const gzip = compressed && acceptsGzip(req.headers['accept-encoding']);
      let bytes = fs.readFileSync(localFile(directory, gzip ? file + '.gz' : file));
      if (rebased)
        bytes = Buffer.from(bytes.toString().replace('<!--urivf-base-->', `<base href="${base}">`));
      res
        .writeHead(200, {
          ...headers,
          'Content-Type': mediaType(file),
          'Content-Length': bytes.length,
          'Cache-Control': file.startsWith('chunks/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          ...(compressed ? { Vary: 'Accept-Encoding' } : {}),
          ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
        })
        .end(req.method === 'HEAD' ? undefined : bytes);
    } catch {
      res.writeHead(404).end();
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
    signal.throwIfAborted();
    const address = server.address();
    const url = `http://${host.includes(':') ? '[' + host + ']' : host}:${address.port}${base}`;
    const result = {
      schema: 'urivf.run/v4',
      ...route,
      format: release.format,
      os: hostOs(),
      url,
      directory,
      buildId: release.buildId,
    };
    process.stderr.write(JSON.stringify({ event: 'urivf.preview.ready', ...result }) + '\n');
    await once(server, 'close', { signal });
    return { ...result, exitCode: 0 };
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    if (server.listening)
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
  }
}
