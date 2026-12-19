// SPDX-License-Identifier: BSD-3-Clause
import { createElement, StrictMode } from 'react';
import {
  closeAllWebApplications,
  prepareWebGraphics,
  queueWebWidgetRebuild,
  registerApplication,
} from '@urivf/sdk/frontend/dom/application';
import { bindFrontendBackend } from '@urivf/sdk/frontend/dom/environment';
import { defineAssetManifest } from '@urivf/sdk/runtime/config';
import { featurePlugins, frontend, openBackend } from 'virtual:urivf-backend';

function showError(error) {
  document.body.dataset.error = String(error);
  let alert = document.querySelector('#urivf-start-error');
  if (!alert) {
    alert = document.createElement('p');
    alert.id = 'urivf-start-error';
    alert.setAttribute('role', 'alert');
    document.body.prepend(alert);
  }
  alert.textContent = String(error);
  console.error(error);
}

export function startFrontend(component) {
  start(() => component, false);
}

export function startLazyFrontend(loadComponent) {
  start(loadComponent, true);
}

function start(loadComponent, prepareGraphics) {
  const root = import.meta.hot ? new URL('/', location.href) : new URL('./', document.baseURI);
  const runtime = new URL('runtime/', root);
  const key = Symbol.for('urivf.frontend.reload');
  const lifetime = new AbortController();
  let unbind;
  const close = async () => {
    try {
      await closeAllWebApplications();
    } finally {
      lifetime.abort();
      unbind?.();
    }
  };
  if (import.meta.hot) {
    const development = (window[key] ??= {});
    development.close = close;
    development.rebuild = queueWebWidgetRebuild;
  }
  async function mount() {
    const container = document.getElementById('app');
    if (!container) throw new Error('Urivf requires an #app element');
    const signal = lifetime.signal;
    const started = performance.now();
    const backendReady = openBackend(root, signal).then((backend) => ({
      backend,
      elapsed: performance.now() - started,
    }));
    const manifestReady = fetch(new URL('native-manifest.json', runtime), {
      signal,
      redirect: 'error',
    }).then((response) => {
      if (!response.ok) throw new Error('CanvasKit manifest HTTP ' + response.status);
      return response.json();
    });
    // The URL may name one of the profiles this build supplies. The SDK rejects any other.
    const query = new URL(location.href).searchParams;
    const profile = query.get('profile');
    const renderMode = query.get('renderMode');
    if (renderMode && !['direct', 'auto', 'worker-transfer', 'worker-shared'].includes(renderMode))
      throw new Error('Unknown Web render mode');
    const render = {
      renderProfiles: frontend.renderProfiles,
      ...(frontend.velloRuntime ? { velloRoot: new URL(frontend.velloRuntime, root) } : {}),
      ...(profile ? { profile } : {}),
      ...(renderMode ? { renderMode } : {}),
    };
    const [{ backend, elapsed }, canvasKitManifest, component] = await Promise.all([
      backendReady,
      manifestReady,
      loadComponent(),
      prepareGraphics
        ? manifestReady.then((manifest) => prepareWebGraphics(runtime, manifest, render))
        : undefined,
    ]);
    signal.throwIfAborted();
    if (import.meta.hot && window[key]?.reloading) return;
    const { target, os, backend: description } = backend.host;
    if (import.meta.hot && target === 'native') {
      const development = window[key];
      development.description = {
        sourceId: description.sourceId,
        buildId: description.frontendBuildId,
      };
      development.backendReady?.(development.description);
    }
    document.title = frontend.displayName;
    await backend.setTitle?.(
      (description?.title ?? frontend.displayName) +
        ' ' +
        frontend.appVersion +
        ' (' +
        description?.os +
        ')',
    );
    signal.throwIfAborted();
    Object.assign(document.documentElement.dataset, {
      urivfFormat: frontend.pwa ? 'pwa' : target,
      urivfTarget: target,
      urivfHost: target === 'native' ? 'tauri' : 'browser',
      urivfOs: os,
      urivfAppVersion: frontend.appVersion,
      urivfBackendMs: String(Math.round(elapsed)),
      urivfBackendVersion: description.backendVersion,
      urivfBackendSourceId: description.sourceId,
      urivfBackendProtocol: String(description.protocolVersion),
      ...(target === 'native'
        ? {
            tauriOs: description.os,
            tauriVersion: frontend.appVersion,
            urivfFrontendBuildId: description.frontendBuildId ?? '',
          }
        : {}),
    });
    unbind = bindFrontendBackend(window, backend);
    const options = {
      backend,
      ownsDocument: true,
      featurePlugins,
      manifest: defineAssetManifest(frontend.assets),
      assetsRoot: root,
      canvasKitRoot: runtime,
      canvasKitManifest,
      ...render,
    };
    registerApplication(
      frontend.name,
      () => createElement(StrictMode, null, createElement(component, { options })),
      container,
    );
    if (
      import.meta.env.PROD &&
      frontend.pwa &&
      'serviceWorker' in navigator &&
      (root.protocol === 'https:' ||
        (root.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(root.hostname)))
    ) {
      void navigator.serviceWorker
        .register(new URL('sw.js', root), { scope: root.href, updateViaCache: 'none' })
        .catch((error) => {
          document.body.dataset.offlineError = String(error);
          console.error(error);
        });
    }
  }
  void mount().catch((error) => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    unbind?.();
    showError(error);
  });
}
