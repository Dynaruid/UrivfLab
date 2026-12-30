// SPDX-License-Identifier: BSD-3-Clause
import { createHash } from 'node:crypto';
import { isAppNavigation } from './content.mjs';

function installWorker({ appId, revision, files }) {
  const scope = new URL(self.registration.scope);
  const prefix =
    'urivf:pwa:' + encodeURIComponent(appId) + ':' + encodeURIComponent(scope.href) + ':';
  const cacheName = prefix + revision;
  const assets = new Map(files.map((file) => [new URL(file.path, scope).pathname, file]));
  const urlOf = (file) => new URL(file, scope).href;
  const policyHeaders = [
    'Cross-Origin-Opener-Policy',
    'Cross-Origin-Embedder-Policy',
    'Permissions-Policy',
    'Content-Security-Policy',
  ];
  async function verify(file, response) {
    const bytes = await response.clone().arrayBuffer();
    const actual = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      (value) => value.toString(16).padStart(2, '0'),
    ).join('');
    if (bytes.byteLength !== file.bytes || actual !== file.sha256)
      throw new Error('PWA precache integrity mismatch: ' + file.path);
  }
  // The hash decides whether a copy is good, so one the page has just loaded is not loaded
  // again. The network replaces a copy that an earlier release left in the HTTP cache.
  async function receive(file) {
    const url = urlOf(file.path);
    const kept = await fetch(url, { cache: 'force-cache', redirect: 'error' });
    if (kept.ok)
      try {
        await verify(file, kept);
        return kept;
      } catch {
        // Load it again below.
      }
    const response = await fetch(url, { cache: 'reload', redirect: 'error' });
    if (!response.ok) throw new Error('Cannot precache ' + file.path);
    await verify(file, response);
    return response;
  }
  // The optional files are the runtimes of the renderers the app does not start with, one folder
  // each. A visitor who has opened a renderer keeps it for offline use: the page has just loaded
  // it, or the cache of an earlier release has a file of its folder. A release that renames the
  // files of a runtime still finds the manifest the earlier one saved there.
  const folderOf = (file) => file.path.slice(0, file.path.lastIndexOf('/') + 1);
  async function usedOptionalFolders() {
    const folders = new Map();
    for (const file of files)
      if (file.optional)
        folders.set(folderOf(file), [...(folders.get(folderOf(file)) ?? []), file]);
    const earlier = [];
    for (const key of await caches.keys())
      if (key.startsWith(prefix) && key !== cacheName) earlier.push(await caches.open(key));
    const used = new Set();
    for (const [folder, group] of folders) {
      let kept = false;
      for (const cache of earlier)
        for (const file of group) kept ||= Boolean(await cache.match(urlOf(file.path)));
      if (!kept)
        try {
          const url = urlOf(group[0].path);
          kept = (await fetch(url, { cache: 'only-if-cached', mode: 'same-origin' })).ok;
        } catch {
          // Not in the HTTP cache.
        }
      if (kept) used.add(folder);
    }
    return used;
  }
  // Revalidate policy-bearing responses even when a deploy keeps the same
  // release bytes and the same service worker revision.
  async function readPolicyResponse(cache, url) {
    const saved = await cache.match(url);
    try {
      const fresh = await fetch(url, {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      });
      if (!fresh.ok) return saved;
      await verify(assets.get(new URL(url).pathname), fresh);
      if (
        !saved ||
        policyHeaders.some((name) => saved.headers.get(name) !== fresh.headers.get(name))
      ) {
        try {
          await cache.put(url, fresh.clone());
        } catch {
          // Storage limits still allow the verified online response.
        }
      }
      return fresh;
    } catch {
      return saved;
    }
  }
  self.addEventListener('install', (event) => {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(cacheName);
        try {
          const used = await usedOptionalFolders();
          const wanted = files.filter((file) => !file.optional || used.has(folderOf(file)));
          for (let start = 0; start < wanted.length; start += 6) {
            const batch = wanted.slice(start, start + 6);
            const results = await Promise.allSettled(
              batch.map(async (file) => cache.put(urlOf(file.path), await receive(file))),
            );
            const failure = results.find((result) => result.status === 'rejected');
            if (failure) throw failure.reason;
          }
        } catch (error) {
          await caches.delete(cacheName);
          throw error;
        }
      })(),
    );
  });
  self.addEventListener('activate', (event) => {
    event.waitUntil(
      (async () => {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key.startsWith(prefix) && key !== cacheName)
            .map((key) => caches.delete(key)),
        );
        await self.clients.claim();
      })(),
    );
  });
  self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
    const relative = url.pathname.slice(scope.pathname.length);
    if (/%(?:2f|5c)/i.test(relative)) return;
    if (request.mode === 'navigate' && isAppNavigation(relative)) {
      event.respondWith(
        (async () => {
          const cache = await caches.open(cacheName);
          const page = await readPolicyResponse(cache, urlOf('index.html'));
          if (!page) return fetch(request);
          if (relative === '' || relative === 'index.html') return page;
          const base = scope.pathname
            .replaceAll('&', '&amp;')
            .replaceAll('"', '&quot;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;');
          const html = (await page.text()).replace(
            '<!--urivf-base-->',
            '<base href="' + base + '">',
          );
          const headers = new Headers(page.headers);
          for (const name of [
            'Content-Length',
            'Content-Encoding',
            'Content-Range',
            'Accept-Ranges',
            'Transfer-Encoding',
            'ETag',
            'Last-Modified',
            'Content-MD5',
            'Digest',
            'Content-Digest',
            'Repr-Digest',
          ])
            headers.delete(name);
          headers.set('Content-Type', 'text/html; charset=utf-8');
          return new Response(html, { headers, status: page.status, statusText: page.statusText });
        })(),
      );
      return;
    }
    if (url.search || !assets.has(url.pathname)) return;
    event.respondWith(
      (async () => {
        const cache = await caches.open(cacheName);
        const saved =
          request.destination === 'worker'
            ? await readPolicyResponse(cache, url.href)
            : await cache.match(url.href);
        if (saved) return saved;
        const file = assets.get(url.pathname);
        if (!file.optional) return Response.error();
        try {
          const response = await receive(file);
          event.waitUntil(cache.put(url.href, response.clone()).catch(() => {}));
          return response;
        } catch {
          return Response.error();
        }
      })(),
    );
  });
}

export function serviceWorker(appId, files) {
  const source = isAppNavigation.toString() + '\n' + installWorker.toString();
  const revision = createHash('sha256').update(source).update(JSON.stringify(files)).digest('hex');
  return source + '\ninstallWorker(' + JSON.stringify({ appId, revision, files }) + ');\n';
}
