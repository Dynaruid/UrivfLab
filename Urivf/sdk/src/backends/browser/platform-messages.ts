import { installBrowserSystemColors } from './system-colors.ts';
import { installAutofillMessages } from '../../runtime/autofill.ts';
// SPDX-License-Identifier: BSD-3-Clause
import { PluginPlatformMessagePort } from '../../runtime/plugin-port.ts';
import { installOsServices } from '../../runtime/os-services.ts';
import type { SystemChromeHost } from '../../runtime/os-services.ts';
import {
  MethodCall,
  PlatformException,
  MissingPluginException,
} from '@urivf/core/services/message-codec';
import { JSONMethodCodec, StandardMethodCodec } from '@urivf/core/services/message-codecs';
import { BrowserMouseCursor } from './mouse-cursor.ts';
import { installBrowserAccessibility } from './accessibility.ts';
import type { BrowserSelectionContextMenu } from './selection-context-menu.ts';
import { isAppUrl } from './local-url.ts';
import { createClipboard } from './clipboard.ts';
import type { ClipboardBinding } from './clipboard.ts';
import { hapticRequest } from './haptics.ts';
import type { HapticRequest } from './haptics.ts';
import type { AndroidBackSource, BackendConnection } from '../backend-contract.ts';
import { deviceFailure } from '../backend-contract.ts';
import type { RestorationStore } from '../../runtime/restoration-store.ts';
/** Browser services run on the DOM owner, including secure-context permission errors. */
export function createBrowserPlatformMessages(
  view: Window = window,
  cursorTarget?: HTMLElement | BrowserMouseCursor,
  selectionContextMenu?: BrowserSelectionContextMenu,
  accessibility?: { readonly hostElement: HTMLElement; readonly viewId: number },
  restoration?: { readonly key: string; readonly root?: URL; readonly store?: RestorationStore },
  accessibilityEnabled = true,
  clipboard: ClipboardBinding = createClipboard(view),
  devices?: {
    haptics?: ((request: HapticRequest) => Promise<void> | void) | undefined;
    androidBack?: AndroidBackSource | undefined;
    systemChrome?: SystemChromeHost | undefined;
    preferredLocales?: BackendConnection['preferredLocales'];
    mobileLifecycle?: boolean;
  },
): PluginPlatformMessagePort {
  const androidBack = devices?.androidBack;
  const nativeLocales = devices?.preferredLocales;
  let preferred = nativeLocales?.initial ?? [];
  let pageState: 'paused' | 'detached' | 'hidden' | undefined;
  const port = new PluginPlatformMessagePort({ androidBack: androidBack !== undefined }),
    doc = view.document,
    navigator = view.navigator,
    routeRoot = restoration?.root ?? new URL('/', view.location.href);
  installAutofillMessages(port, 'web');
  const dark = view.matchMedia('(prefers-color-scheme: dark)'),
    reducedMotion = accessibilityEnabled
      ? view.matchMedia('(prefers-reduced-motion: reduce)')
      : undefined,
    forcedColors = accessibilityEnabled ? view.matchMedia('(forced-colors: active)') : undefined,
    codec = new JSONMethodCodec();
  if (restoration) {
    if (!restoration.key || restoration.key.length > 256)
      throw new TypeError('Restoration storage requires a bounded application key');
    const key = 'urivf.restoration.v1:' + restoration.key,
      limit = 4 * 1024 * 1024;
    let revision = 0;
    port.registerMethod('flutter/restoration', new StandardMethodCodec(), async (call) => {
      if (call.method === 'get') {
        let stored: string | null;
        if (restoration.store) {
          const checkpoint = await restoration.store.read();
          revision = checkpoint.revision;
          stored = checkpoint.data;
        } else stored = view.sessionStorage.getItem(key);
        let data: Uint8Array | null = null;
        if (stored && stored.length <= Math.ceil(limit / 3) * 4)
          try {
            data = Uint8Array.from(view.atob(stored), (c) => c.charCodeAt(0));
          } catch {
            /* An unreadable checkpoint restores an empty hierarchy. */
          }
        return new Map<string, unknown>([
          ['enabled', true],
          ['data', data],
        ]);
      }
      if (call.method === 'put') {
        const data = call.arguments;
        if (!(data instanceof Uint8Array) || data.length > limit)
          throw new PlatformException({
            code: 'restoration-budget',
            message: 'Restoration data requires at most 4 MiB',
          });
        let raw = '';
        for (let offset = 0; offset < data.length; offset += 8192)
          raw += String.fromCharCode(...data.subarray(offset, offset + 8192));
        const encoded = view.btoa(raw);
        if (restoration.store) revision = await restoration.store.write(revision, encoded);
        else view.sessionStorage.setItem(key, encoded);
        return null;
      }
      throw new MissingPluginException();
    });
  }
  if (accessibilityEnabled && accessibility) {
    if (accessibility.hostElement.ownerDocument !== doc)
      throw new Error('Accessibility host must belong to the actual View document');
    installBrowserAccessibility(port, accessibility.hostElement, accessibility.viewId);
  }
  if (cursorTarget) {
    const cursor =
      cursorTarget instanceof BrowserMouseCursor
        ? cursorTarget
        : new BrowserMouseCursor(cursorTarget);
    if (cursor.canvas.ownerDocument !== doc)
      throw new Error('Cursor target must belong to the actual browser View document');
    port.registerMethod('flutter/mousecursor', new StandardMethodCodec(), (call, { signal }) => {
      if (call.method !== 'activateSystemCursor') throw new MissingPluginException();
      const args = call.arguments;
      if (
        !(args instanceof Map) ||
        !Number.isSafeInteger(args.get('device')) ||
        typeof args.get('kind') !== 'string'
      )
        throw new PlatformException({
          code: 'invalid-arguments',
          message: 'Invalid system cursor device or kind',
        });
      if (!signal.aborted) cursor.activate(args.get('kind') as string);
      return null;
    });
    port.own(cursor);
  }
  if (selectionContextMenu)
    port.registerMethod('flutter/contextmenu', codec, (call, { signal }) => {
      if (call.method !== 'enableContextMenu' && call.method !== 'disableContextMenu')
        throw new MissingPluginException();
      if (!signal.aborted) selectionContextMenu.setEnabled(call.method === 'enableContextMenu');
      return null;
    });
  const processText = selectionContextMenu?.textSelectionUi?.processText;
  if (processText)
    port.registerMethod('flutter/processtext', new StandardMethodCodec(), async (call) => {
      if (call.method === 'ProcessText.queryTextActions')
        return new Map((await processText.queryTextActions()).map(({ id, label }) => [id, label]));
      if (call.method !== 'ProcessText.processTextAction') throw new MissingPluginException();
      const args = call.arguments;
      if (
        !Array.isArray(args) ||
        args.length !== 3 ||
        typeof args[0] !== 'string' ||
        typeof args[1] !== 'string' ||
        typeof args[2] !== 'boolean'
      )
        throw new PlatformException({
          code: 'invalid-arguments',
          message: 'Expected a processor ID, text and read-only state',
        });
      return processText.processTextAction(args[0], args[1], args[2]);
    });
  const owner = 'urivf-history-' + Math.random().toString(36).slice(2);
  const backCodec = new StandardMethodCodec();
  let singleEntry = false;
  port.own(clipboard);
  port.onStop(() => clipboard.dispose());
  const backHandler: Parameters<AndroidBackSource['setHandler']>[0] = {
    async pop() {
      const response = await port.emit(
        'flutter/navigation',
        codec.encodeMethodCall(new MethodCall('popRoute', null)),
      );
      return response !== null && codec.decodeEnvelope(response) === true;
    },
    async gesture(method, motion) {
      const response = await port.emit(
        'flutter/backgesture',
        backCodec.encodeMethodCall(
          new MethodCall(method, motion ? new Map(Object.entries(motion)) : null),
        ),
      );
      return response !== null && backCodec.decodeEnvelope(response) === true;
    },
  };
  if (androidBack) {
    let closing: Promise<void> | undefined;
    const stop = () => (closing ??= androidBack.setHandler(backHandler, false));
    port.onStop(() => {
      void stop().catch(() => {});
    });
    port.own({ dispose: stop });
  }
  const popstate = () => {
    const state = view.history.state;
    void port
      .emit(
        'flutter/navigation',
        codec.encodeMethodCall(
          new MethodCall(
            'pushRouteInformation',
            new Map<string, unknown>([
              ['uri', view.location.href],
              ['state', state?.urivfOwner === owner ? state.value : null],
            ]),
          ),
        ),
      )
      .catch(() => {});
  };
  installOsServices(port, {
    playSystemSound() {
      /* The pinned Web engine has no default system sounds. */
    },
    vibrateHapticFeedback(type) {
      const request = hapticRequest(type);
      if (devices?.haptics) return devices.haptics(request);
      try {
        navigator.vibrate?.(request.duration);
      } catch (error) {
        throw deviceFailure(error);
      }
    },
    readEnvironment() {
      // WebKitGTK can expose the process's C locale as a browser language.
      const languages = preferred.length ? preferred : navigator.languages;
      const locales = languages.filter((locale) => /^[a-z]{2,8}(?:[-_]|$)/i.test(locale));
      return {
        locales: locales.length ? locales : null,
        localeSource: locales.length ? 'native' : 'unavailable',
        localeObservation: locales.length ? (preferred.length ? 'poll' : 'event') : 'unavailable',
        brightness: dark.matches ? 'dark' : 'light',
        lifecycle:
          pageState ??
          (doc.hidden
            ? devices?.mobileLifecycle
              ? 'paused'
              : 'hidden'
            : doc.hasFocus()
              ? 'resumed'
              : 'inactive'),
        textScale: null,
        ...(accessibilityEnabled
          ? {
              accessibility: {
                features: (reducedMotion!.matches ? 4 | 16 : 0) | (forcedColors!.matches ? 32 : 0),
                supportedFeatures: 4 | 16 | 32,
                semanticsEnabled: null,
                source: 'browser' as const,
                observation: 'event' as const,
              },
            }
          : {}),
        capabilities: {
          ...clipboard.readCapabilities(),
          navigation: 'available',
          systemChrome: devices?.systemChrome ? 'available' : 'unavailable',
        },
      };
    },
    observe(changed, _pressure, _failed, fontsChanged) {
      const registered: [EventTarget, string, EventListener][] = [];
      const stopClipboard = clipboard.subscribe(changed);
      let live = true;
      let reading = false;
      const refreshLocales = () => {
        if (!nativeLocales || !live || reading || doc.hidden) return;
        reading = true;
        void nativeLocales
          .read()
          .then(
            (next) => {
              if (
                live &&
                (next.length !== preferred.length ||
                  next.some((value, i) => preferred[i] !== value))
              ) {
                preferred = next;
                changed();
              }
            },
            () => {},
          )
          .finally(() => {
            reading = false;
          });
      };
      const poll = nativeLocales ? view.setInterval(refreshLocales, 2500) : undefined;
      const update = () => {
          if (live) {
            changed();
            refreshLocales();
          }
        },
        fontUpdate = () => {
          if (live) fontsChanged();
        };
      const dispose = () => {
        live = false;
        if (poll !== undefined) view.clearInterval(poll);
        stopClipboard();
        const errors: unknown[] = [];
        for (const [target, event, callback] of registered.splice(0))
          try {
            target.removeEventListener(event, callback);
          } catch (error) {
            errors.push(error);
          }
        if (errors.length)
          throw new AggregateError(errors, 'Browser services observer cleanup failed');
      };
      const pageHide = (event: Event) => {
        pageState = (event as PageTransitionEvent).persisted
          ? devices?.mobileLifecycle
            ? 'paused'
            : 'hidden'
          : 'detached';
        update();
      };
      const pageShow = () => {
        pageState = undefined;
        update();
      };
      try {
        const events: readonly (readonly [EventTarget, string])[] = [
          [view, 'languagechange'],
          [view, 'focus'],
          [view, 'blur'],
          [doc, 'visibilitychange'],
          [view, 'pageshow'],
          [view, 'pagehide'],
          [dark, 'change'],
          ...(reducedMotion && forcedColors
            ? ([
                [reducedMotion, 'change'],
                [forcedColors, 'change'],
              ] as const)
            : []),
        ];
        for (const [target, event] of events) {
          const listener =
            event === 'pagehide' ? pageHide : event === 'pageshow' ? pageShow : update;
          registered.push([target, event, listener]);
          target.addEventListener(event, listener);
        }
        if (doc.fonts) {
          registered.push([doc.fonts, 'loadingdone', fontUpdate]);
          doc.fonts.addEventListener('loadingdone', fontUpdate);
        }
        return { dispose };
      } catch (error) {
        try {
          dispose();
        } catch (cleanup) {
          throw new AggregateError(
            [error, cleanup],
            'Browser services observer initialization failed',
          );
        }
        throw error;
      }
    },
    ...(clipboard.readText ? { readText: clipboard.readText } : {}),
    ...(clipboard.hasStrings ? { hasStrings: clipboard.hasStrings } : {}),
    ...(clipboard.writeText ? { writeText: clipboard.writeText } : {}),
    ...(devices?.systemChrome ? { systemChrome: devices.systemChrome } : {}),
    pop() {
      view.history.back();
    },
    ...(androidBack
      ? {
          setFrameworkHandlesBack: (enabled: boolean) =>
            androidBack.setHandler(backHandler, enabled),
        }
      : {}),
    navigation(method, args) {
      if (method === 'getRouteInformation') {
        const state = view.history.state;
        return new Map<string, unknown>([
          ['uri', view.location.href],
          ['state', state?.urivfOwner === owner ? state.value : null],
        ]);
      }
      if (method === 'selectSingleEntryHistory') {
        singleEntry = true;
        return null;
      }
      if (method === 'selectMultiEntryHistory') {
        singleEntry = false;
        return null;
      }
      if (method !== 'routeInformationUpdated') throw new MissingPluginException();
      if (
        !(args instanceof Map) ||
        typeof args.get('uri') !== 'string' ||
        typeof args.get('replace') !== 'boolean'
      )
        throw new PlatformException({
          code: 'invalid-arguments',
          message: 'Invalid route information',
        });
      const current = new URL(view.location.href);
      const uri = new URL(args.get('uri'), isAppUrl(current, routeRoot) ? current : routeRoot);
      if (!isAppUrl(uri, routeRoot))
        throw new PlatformException({
          code: 'invalid-arguments',
          message: 'Route URI must stay within the application root',
        });
      const state = { urivfOwner: owner, value: args.get('state') ?? null };
      if (singleEntry || args.get('replace')) view.history.replaceState(state, '', uri);
      else view.history.pushState(state, '', uri);
      return null;
    },
  });
  port.onListening((channel, listening) => {
    if (channel === 'flutter/navigation') {
      if (listening) view.addEventListener('popstate', popstate);
      else view.removeEventListener('popstate', popstate);
    }
  });
  port.own({
    dispose() {
      view.removeEventListener('popstate', popstate);
    },
  });
  port.own(installBrowserSystemColors(view));
  return port;
}
