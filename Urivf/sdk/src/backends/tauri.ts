// SPDX-License-Identifier: BSD-3-Clause
import type { ViewEnvironment } from '@urivf/core/ui/types';
import { Channel, invoke } from '@tauri-apps/api/core';
import { openNativePlatformViewSession } from './native-platform-views.ts';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { BrowserPlatformEnvironment } from '../frontend/dom/environment.ts';
import { backendFailure, deviceFailure, validateBackend } from './backend-contract.ts';
import type { BackendConnection, BackendIdentity, WindowAcrylic } from './backend-contract.ts';
import { createClipboard } from './browser/clipboard.ts';
import type { ClipboardIO } from './browser/clipboard.ts';
import type { HapticRequest } from './browser/haptics.ts';
import type { WebSafeAreaSource } from './browser/environment.ts';
import { appleTextSelection } from './tauri-apple-selection.ts';
import { androidTextSelection } from './tauri-text-selection.ts';
import { createAndroidBack } from './tauri-android-back.ts';
import { tauriDeviceServices } from './tauri-devices.ts';
import { tauriBuiltins } from './generated/builtins.ts';
import { commands } from './generated/tauri.ts';
import { tauriCommands } from './generated/taffy.ts';
import { measuredHost, packetText } from './taffy-bytes.ts';
import { openLayoutBridge } from './taffy-bridge.ts';
import {
  createEngineSession,
  createTaffySession,
  measureTaffyTransport,
  prepareLayoutPolicy,
} from '@urivf/core/hosting/taffy';
import { taffyVersion } from '@urivf/core/hosting/taffy.generated';
import { loadWebViewTaffy } from '@urivf/core/hosting/taffy-web';
import type { SystemChromeHost } from '../runtime/os-services.ts';
import { defaultLayoutEngine } from '../runtime/config.ts';
import type { LayoutEngine, TauriScrollEdgeEffects } from '../runtime/config.ts';
import type { RestorationCheckpoint } from '../runtime/restoration-store.ts';

type Insets = ViewEnvironment['safeArea'];
type AndroidInsets = Insets & { readonly keyboardTop?: number | null };
type TauriWindow = Window & {
  __TAURI_INTERNALS__?: { invoke: typeof invoke; unregisterCallback(id: number): void };
};

function textOrEmpty(error: unknown): string {
  const message = backendFailure(error).message ?? '';
  if (/clipboard is empty|clipboard contents were not available/i.test(message)) return '';
  throw error;
}

export async function openTauriBackend(
  root: URL,
  expected: BackendIdentity,
  release: boolean,
  signal: AbortSignal,
  developmentBuildId?: string,
  layoutEngine: LayoutEngine = defaultLayoutEngine,
): Promise<BackendConnection> {
  const view = window as TauriWindow;
  if (typeof view.__TAURI_INTERNALS__?.invoke !== 'function')
    throw new Error('Urivf expected the Tauri backend, received no IPC bridge');
  const releaseCallback = (id: number) => view.__TAURI_INTERNALS__?.unregisterCallback(id);
  async function request<T>(call: () => Promise<T>, fail = backendFailure): Promise<T> {
    signal.throwIfAborted();
    try {
      const result = await call();
      signal.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      throw fail(error);
    }
  }
  const builtins = tauriBuiltins((name, args) => request(() => invoke(name, args)));
  const backend = await request(commands.describe);
  validateBackend(expected, backend);
  if (developmentBuildId && backend.frontendBuildId !== developmentBuildId)
    throw new Error('Waiting for the Tauri development host ' + developmentBuildId);
  if (release) {
    const response = await fetch(new URL('build.json', root), { signal, redirect: 'error' });
    if (!response.ok) throw new Error('Tauri frontend build.json HTTP ' + response.status);
    const { buildId, target } = await response.json();
    if (target !== 'native' || !buildId || backend.frontendBuildId !== buildId)
      throw new Error(
        `Tauri frontend build ID: expected ${backend.frontendBuildId}, received ${buildId} (${target})`,
      );
  }
  const os =
    backend.os === 'ios'
      ? 'iOS'
      : backend.os === 'macos'
        ? 'macOS'
        : backend.os === 'windows' || backend.os === 'linux' || backend.os === 'android'
          ? backend.os
          : new BrowserPlatformEnvironment(view.navigator).operatingSystem;
  const mobile = os === 'android' || os === 'iOS';
  const readPreferredLocales = () =>
    request(() => invoke<readonly string[]>('plugin:urivf-platform|preferred_locales'));
  const initialLocales = await readPreferredLocales().catch(() => []);
  const clipboard: ClipboardIO | undefined = backend.clipboard
    ? {
        ...(backend.clipboard.read
          ? {
              readText: () =>
                request(
                  () => invoke<string>('plugin:clipboard-manager|read_text').catch(textOrEmpty),
                  deviceFailure,
                ),
            }
          : {}),
        ...(backend.clipboard.write
          ? {
              writeText: (text: string) =>
                request(
                  () => invoke<void>('plugin:clipboard-manager|write_text', { text }),
                  deviceFailure,
                ),
            }
          : {}),
      }
    : undefined;
  const nativeHaptics = (feedback: HapticRequest) =>
    request(() => invokeHaptics(feedback), deviceFailure);
  const openSelection =
    os === 'android'
      ? androidTextSelection
      : os === 'iOS' || os === 'macOS'
        ? appleTextSelection
        : undefined;
  const selection = await openSelection?.(releaseCallback, signal).catch((error) => {
    signal.throwIfAborted();
    console.warn('Native text selection is unavailable', error);
    return undefined;
  });
  const safeArea = backend.safeArea ? createSafeArea(view, releaseCallback, signal) : undefined;
  let chromeUpdates = Promise.resolve();
  const systemChrome: SystemChromeHost = (method, args) => {
    const update = chromeUpdates.then(() =>
      request(() =>
        invoke<void>('plugin:urivf-platform|system_chrome', {
          request: { method, arguments: args },
        }),
      ),
    );
    chromeUpdates = update.catch(() => {});
    return update;
  };
  let edgeUpdates = Promise.resolve();
  function scrollEdgeEffects(effects: TauriScrollEdgeEffects | null) {
    const settings = effects && { ...effects };
    const update = edgeUpdates.then(() =>
      request(() =>
        invoke<Required<TauriScrollEdgeEffects>>('plugin:urivf-platform|scroll_edge_effects', {
          effects: settings,
        }),
      ),
    );
    edgeUpdates = update.then(
      () => {},
      () => {},
    );
    return update;
  }
  function createWindowAcrylic(enabled: boolean): WindowAcrylic {
    let updates = Promise.resolve();
    return {
      get enabled() {
        return enabled;
      },
      setEnabled(next) {
        const update = updates.then(async () => {
          await request(() => commands.setWindowAcrylic(next));
          enabled = next;
        });
        updates = update.catch(() => {});
        return update;
      },
    };
  }
  const back = backend.androidBack
    ? createAndroidBack(
        view,
        () => request(() => invoke<void>('plugin:urivf-platform|dispatch_default_back')),
        releaseCallback,
        signal,
      )
    : undefined;
  const platformViews = os === 'iOS' || os === 'macOS' ? 'apple' : os;
  const acrylic = backend.macosAcrylic ?? backend.windowsAcrylic;
  const fontFamily = backend.windowsFallbackFont ?? undefined;
  const fontCommand = fontFamily
    ? 'read_windows_fallback_font'
    : backend.systemFontFallback === 'ko'
      ? 'read_system_fallback_font'
      : undefined;
  // A page script may name the engine before the app starts, to compare the
  // engines of one build. `ipc` is the host engine without its blocking bridge.
  const requested = (view as { __URIVF_LAYOUT_ENGINE__?: unknown }).__URIVF_LAYOUT_ENGINE__;
  const engine =
    requested === 'host' || requested === 'webview' || requested === 'ipc'
      ? requested
      : layoutEngine;
  const webViewTaffy =
    engine === 'webview'
      ? loadWebViewTaffy(new URL('runtime/taffy.wasm', root), signal).catch((error) => {
          if (!signal.aborted)
            console.warn(
              'Urivf WebView layout engine is unavailable. Layout runs in the host.',
              error,
            );
          return undefined;
        })
      : undefined;
  const report = (name: 'host' | 'webview' | 'ipc') => {
    view.document.documentElement.dataset.urivfLayoutEngine = name;
  };
  return {
    host: { target: 'native', os, backend },
    async openTaffy() {
      const open = await webViewTaffy;
      if (open) {
        report('webview');
        return open();
      }
      const session = crypto.randomUUID();
      const opened = await invoke<{ version: number; bridge: string; token: string }>(
        'plugin:urivf-platform|taffy_open',
        { session, version: taffyVersion },
      );
      const close = () => invoke<void>('plugin:urivf-platform|taffy_close', { session });
      try {
        signal.throwIfAborted();
        if (opened.version !== taffyVersion) throw new Error('Native Taffy ABI mismatch');
        if (engine !== 'ipc') {
          const calls = measureTaffyTransport(() => performance.now());
          let bridge;
          try {
            bridge = openLayoutBridge(opened.bridge, opened.token, calls.start);
            const probe = Uint8Array.of(0x75, 0x72, 0x69, 0x76, 0x66);
            const echo = bridge.call('echo', probe);
            if (echo.length !== probe.length || echo.some((byte, i) => byte !== probe[i]))
              throw new Error('Layout bridge returned different bytes');
          } catch (error) {
            bridge = undefined;
            console.warn(
              'Urivf layout bridge is unavailable. Every layout request crosses asynchronous IPC.',
              error,
            );
          }
          if (bridge) {
            // POC: stage 3 decides by measurement whether a synchronous host call batches.
            const local = (globalThis as { __URIVF_LAYOUT_REMOTE__?: unknown })
              .__URIVF_LAYOUT_REMOTE__;
            const view = createEngineSession(bridge, { remote: local !== false, release: close });
            report('host');
            return Object.assign(view, { measureHost: calls.measureHost });
          }
        }
        const transport = measuredHost((name, bytes) => {
          signal.throwIfAborted();
          return invoke(name, os === 'android' ? { packet: packetText(bytes) } : bytes, {
            headers: { 'x-urivf-taffy': session },
          });
        });
        const view = createTaffySession(
          { deferred: true, remote: true },
          tauriCommands(transport.send),
          close,
        );
        await prepareLayoutPolicy(view);
        signal.throwIfAborted();
        report('ipc');
        return Object.assign(view, {
          measureHost: transport.measureHost,
        });
      } catch (error) {
        await close();
        throw error;
      }
    },
    restoration(id, perWindow) {
      const checkpoint = (
        operation: { kind: 'read' } | { kind: 'write'; revision: number; data: string },
      ) =>
        request(() =>
          invoke<RestorationCheckpoint>('plugin:urivf-platform|restoration_checkpoint', {
            id,
            perWindow,
            operation,
          }),
        );
      return {
        read: () => checkpoint({ kind: 'read' }),
        write: (revision, data) =>
          checkpoint({ kind: 'write', revision, data }).then((value) => value.revision),
      };
    },
    preferredLocales: { initial: initialLocales, read: readPreferredLocales },
    invoke: (command, input = null) =>
      request(() => invoke('plugin:urivf-platform|invoke', { command, input })),
    invokeNative(owner, command, input) {
      if (owner !== view || !/^plugin:[a-z][a-z0-9-]*\|[a-z][a-z0-9_]*$/.test(command))
        return Promise.reject(
          new Error('Native plugin requires its owning Tauri WebView and a command identifier'),
        );
      return request(() => invoke(command, input));
    },
    clipboard: (owner) =>
      owner === view
        ? createClipboard(
            owner,
            builtins.clipboard_policy,
            clipboard
              ? { host: mobile ? 'native-mobile' : 'native-desktop', io: clipboard }
              : { host: mobile ? 'browser-mobile' : 'browser' },
            signal,
          )
        : createClipboard(owner),
    haptics(owner) {
      if (owner !== view || backend.haptics === null) return;
      return backend.haptics ? nativeHaptics : () => {};
    },
    ...(selection
      ? {
          textSelectionUi: (owner, toPhysical) =>
            owner === view ? selection(toPhysical) : undefined,
        }
      : {}),
    ...(back ? { androidBack: (owner) => (owner === view ? back : undefined) } : {}),
    ...(backend.systemChrome
      ? { systemChrome: (owner) => (owner === view ? systemChrome : undefined) }
      : {}),
    ...(os === 'iOS'
      ? {
          scrollEdgeEffects: {
            get: () => scrollEdgeEffects(null),
            set: scrollEdgeEffects,
          },
        }
      : {}),
    ...(typeof acrylic === 'boolean' ? { windowAcrylic: createWindowAcrylic(acrylic) } : {}),
    ...(fontCommand
      ? {
          async readFallbackFont(owner: Window) {
            if (owner !== view) return;
            const data = await request(() =>
              invoke<ArrayBuffer | number[]>('plugin:urivf-platform|' + fontCommand),
            );
            const bytes = Array.isArray(data) ? Uint8Array.from(data) : new Uint8Array(data);
            if (bytes.length) return { family: fontFamily, bytes };
          },
        }
      : {}),
    ...(platformViews === 'windows' ||
    platformViews === 'android' ||
    platformViews === 'linux' ||
    platformViews === 'apple'
      ? {
          nativePlatformViews: (owner: Window) =>
            owner === view
              ? (viewOwner, onPointer) =>
                  openNativePlatformViewSession(
                    platformViews,
                    viewOwner,
                    onPointer,
                    releaseCallback,
                  )
              : undefined,
        }
      : {}),
    devices: (owner, options) =>
      owner === view
        ? tauriDeviceServices(owner, options, backend.os, backend.deviceServices, releaseCallback)
        : {},
    ...(safeArea ? { safeArea: (owner) => (owner === view ? safeArea : undefined) } : {}),
    async setTitle(title) {
      if (backend.windowTitle && (os === 'windows' || os === 'linux' || os === 'macOS'))
        await request(() => getCurrentWindow().setTitle(title));
    },
  };
}

function invokeHaptics(feedback: HapticRequest): Promise<void> {
  switch (feedback.kind) {
    case 'vibrate':
      return invoke('plugin:haptics|vibrate', { duration: feedback.duration });
    case 'impact':
      return invoke('plugin:haptics|impact_feedback', { style: feedback.style });
    case 'selection':
      return invoke('plugin:haptics|selection_feedback');
    case 'notification':
      return invoke('plugin:haptics|notification_feedback', { type: feedback.type });
  }
}

function createSafeArea(
  view: Window,
  releaseCallback: (id: number) => void,
  signal: AbortSignal,
): WebSafeAreaSource {
  const listeners = new Set<() => void>();
  let active: { id: string; channel: Channel<AndroidInsets>; ready: Promise<void> } | undefined;
  let physical: AndroidInsets | undefined;
  function stop() {
    const previous = active;
    active = undefined;
    physical = undefined;
    if (!previous) return;
    previous.channel.onmessage = () => {};
    void previous.ready
      .then(
        () => invoke('plugin:urivf-platform|unwatch_safe_area', { subscription: previous.id }),
        () => {},
      )
      .catch((error) => {
        if (!signal.aborted) console.error('Urivf safe area unsubscribe', error);
      })
      .finally(() => releaseCallback(previous.channel.id));
  }
  signal.addEventListener('abort', stop, { once: true });
  return {
    read() {
      if (!physical) return;
      const scale = view.devicePixelRatio || 1;
      const keyboard = physical.keyboardTop;
      const keyboardTop =
        typeof keyboard === 'number' && Number.isFinite(keyboard) && keyboard >= 0
          ? keyboard / scale
          : keyboard === null
            ? null
            : undefined;
      return {
        top: physical.top / scale,
        right: physical.right / scale,
        bottom: physical.bottom / scale,
        left: physical.left / scale,
        ...(keyboardTop === undefined ? {} : { keyboardTop }),
      };
    },
    subscribe(listener) {
      signal.throwIfAborted();
      listeners.add(listener);
      if (!active) {
        const id = crypto.randomUUID();
        const channel = new Channel<AndroidInsets>();
        channel.onmessage = (value) => {
          if (active?.id !== id || signal.aborted) return;
          if (
            !['top', 'right', 'bottom', 'left'].every(
              (key) =>
                typeof value?.[key as keyof Insets] === 'number' && value[key as keyof Insets] >= 0,
            )
          )
            return;
          physical = value;
          for (const update of listeners) update();
        };
        const ready = invoke<void>('plugin:urivf-platform|watch_safe_area', {
          subscription: id,
          onChange: channel,
        });
        active = { id, channel, ready };
        void ready.catch((error) => {
          if (active?.id === id) {
            active = undefined;
            releaseCallback(channel.id);
            if (!signal.aborted) console.error('Urivf safe area subscribe', error);
          }
        });
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) stop();
      };
    },
  };
}
