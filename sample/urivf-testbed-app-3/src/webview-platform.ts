// SPDX-License-Identifier: BSD-3-Clause
import type { DomPlatformViewFactory } from '@urivf/sdk/frontend/dom/application';
import { getFrontendHost } from '@urivf/sdk/frontend/dom/environment';
import localScript from './webview-document.js?url&no-inline';

export const webViewType = 'testbed.webview';

const localDocument = (script: string) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Urivf WebView sample</title>
<style>
  :root { color-scheme: light dark; font: 16px system-ui; }
  body { margin: 0; padding: clamp(12px, 5vw, 24px); color: CanvasText; background: Canvas; }
  h1 { margin: 0 0 14px; font-size: clamp(1.35rem, 6vw, 2rem); }
  section { max-width: 580px; border: 1px solid GrayText; border-radius: 12px; padding: 16px; }
  label { display: grid; gap: 8px; }
  input, button { font: inherit; padding: 8px 12px; }
  button { margin-top: 12px; }
  .pulse { margin-top: 16px; height: 64px; border-radius: 8px;
    background: linear-gradient(90deg,#695399,#a15281,#4c6791,#695399);
    background-size: 250% 100%; animation: pulse 4s linear infinite; }
  @keyframes pulse { to { background-position: 250% 50%; } }
  @media (prefers-reduced-motion: reduce) { .pulse { animation: none; } }
</style>
<body>
  <h1>Interactive local HTML</h1>
  <section>
    <label>WebView text input<input value="Urivf WebView input"></label>
    <button type="button" id="counter">Count: 0</button>
    <div class="pulse" aria-label="Animated block"></div>
  </section>
  <script defer src="${script}"></script>
</body>
</html>`;

export function webAddress(address: string): string {
  const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(address) ? address : `https://${address}`);
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new Error('Enter an HTTP or HTTPS address.');
  return url.href;
}

export const webViewFactory: DomPlatformViewFactory = {
  create({ document, creationParams, signal, emit }) {
    const window = document.defaultView!;
    const url = typeof creationParams === 'string' ? webAddress(creationParams) : null;
    if (url !== null && getFrontendHost(window).target !== 'web')
      throw new Error('External addresses are available in the Web app.');

    const frame = document.createElement('iframe');
    frame.style.cssText = 'display:block;border:0;background:Canvas';
    frame.title = url === null ? 'Local WebView sample' : 'External WebView page';
    frame.addEventListener('load', () => emit({ kind: 'load' }), { signal });
    if (url === null) {
      window.addEventListener(
        'message',
        (event) => {
          if (
            event.source === frame.contentWindow &&
            event.origin === window.origin &&
            event.data?.kind === 'testbed/title' &&
            typeof event.data.title === 'string'
          )
            emit({ kind: 'title', title: event.data.title });
        },
        { signal },
      );
      frame.srcdoc = localDocument(new URL(localScript, document.baseURI).href);
    } else {
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('credentialless', '');
      frame.referrerPolicy = 'no-referrer';
      frame.src = url;
    }

    return {
      element: frame,
      update(command) {
        if (url === null && command === 'read-title')
          frame.contentWindow?.postMessage(
            { kind: 'testbed/read-title' },
            window.origin === 'null' ? '*' : window.origin,
          );
      },
    };
  },
};
