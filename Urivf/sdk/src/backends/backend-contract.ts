// SPDX-License-Identifier: BSD-3-Clause
import { PlatformException } from '@urivf/core/services/message-codec';
import type { BrowserOperatingSystem } from '@urivf/core/foundation/platform';
import type { WebSafeAreaSource } from './browser/environment.ts';
import type { NativeTextSelectionUi } from '@urivf/core/hosting/interaction';
import type { Offset } from '@urivf/core/ui/geometry';
import type { ClipboardBinding } from './browser/clipboard.ts';
import type { HapticRequest } from './browser/haptics.ts';
import type { DeviceServices } from '../devices.ts';
import { validDeviceFeatures } from '../runtime/config.ts';
import type { TauriScrollEdgeEffects } from '../runtime/config.ts';
import type { BrowserDeviceOptions } from './browser/devices.ts';
import type { SystemChromeHost } from '../runtime/os-services.ts';
import type { OpenNativePlatformViews } from './browser/native-platform-views.ts';
import type { RestorationStore } from '../runtime/restoration-store.ts';

const backendProtocol = 3;

export interface BackendIdentity {
  readonly kind: 'wasm' | 'native';
  readonly backendVersion: string;
  readonly protocolVersion: number;
  readonly sourceId: string;
}

export interface BackendDescription extends BackendIdentity {
  readonly os: string;
  /** Version of the system a native host runs on. On Linux, the distribution and its version. */
  readonly osVersion?: string | null;
  /** Architecture a native host was compiled for, as Rust names it: `x86_64`, `aarch64`. */
  readonly arch?: string | null;
  /** Version of the web engine in a native host. On macOS and iOS, WebKit's bundle version. */
  readonly webviewVersion?: string | null;
  readonly clipboard: { readonly read: boolean; readonly write: boolean } | null;
  readonly haptics: boolean | null;
  readonly androidBack: boolean | null;
  readonly systemChrome?: boolean;
  readonly deviceServices: readonly string[];
  readonly safeArea: boolean;
  readonly windowTitle: boolean;
  readonly windowsAcrylic?: boolean | null;
  readonly macosAcrylic?: boolean | null;
  readonly windowsFallbackFont?: string | null;
  readonly systemFontFallback?: string | null;
  readonly title: string | null;
  readonly frontendBuildId: string | null;
}

export interface FrontendHost {
  readonly target: 'web' | 'native';
  readonly os: BrowserOperatingSystem;
  readonly backend?: BackendDescription;
}

export interface BackendConnection {
  openTaffy?():
    | import('@urivf/core/hosting/taffy').TaffySession
    | Promise<import('@urivf/core/hosting/taffy').TaffySession>;
  readonly host: FrontendHost;
  invoke(command: string, input?: unknown): Promise<unknown>;
  /** Reaches other servers without the page's CORS and content security policy. */
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  invokeNative?(owner: Window, command: string, input: Record<string, unknown>): Promise<unknown>;
  clipboard(view: Window): ClipboardBinding;
  haptics?(view: Window): ((request: HapticRequest) => Promise<void> | void) | undefined;
  textSelectionUi?(
    view: Window,
    toPhysical: (point: Offset) => Offset,
  ): NativeTextSelectionUi | undefined;
  androidBack?(view: Window): AndroidBackSource | undefined;
  systemChrome?(view: Window): SystemChromeHost | undefined;
  readonly preferredLocales?: {
    readonly initial: readonly string[];
    read(): Promise<readonly string[]>;
  };
  restoration?(id: string, perWindow: boolean): RestorationStore;
  readonly scrollEdgeEffects?: WebViewScrollEdgeEffects;
  readonly windowAcrylic?: WindowAcrylic;
  readFallbackFont?(view: Window): Promise<
    | {
        family: string | undefined;
        bytes: Uint8Array;
      }
    | undefined
  >;
  nativePlatformViews?(view: Window): OpenNativePlatformViews | undefined;
  devices?(view: Window, options: BrowserDeviceOptions): DeviceServices;
  safeArea?(view: Window): WebSafeAreaSource | undefined;
  setTitle?(title: string): Promise<void>;
}

export interface WebViewScrollEdgeEffects {
  get(): Promise<Required<TauriScrollEdgeEffects>>;
  /** Apply settings to the current WebView. Each omitted edge is hidden. */
  set(effects: TauriScrollEdgeEffects): Promise<Required<TauriScrollEdgeEffects>>;
}

export interface WindowAcrylic {
  /** The last state confirmed by the native window. */
  readonly enabled: boolean;
  setEnabled(enabled: boolean): Promise<void>;
}

export type AndroidBackMotion = Readonly<{
  progress: number;
  swipeEdge: 0 | 1;
  touchOffset: readonly [number, number];
}>;
export interface AndroidBackHandler {
  pop(): Promise<boolean>;
  gesture(
    method:
      | 'startBackGesture'
      | 'updateBackGestureProgress'
      | 'cancelBackGesture'
      | 'commitBackGesture',
    motion?: AndroidBackMotion,
  ): Promise<boolean>;
}
export interface AndroidBackSource {
  setHandler(handler: AndroidBackHandler, enabled: boolean): Promise<void>;
}

export function validateBackend(expected: BackendIdentity, actual: BackendDescription): void {
  if (expected.protocolVersion !== backendProtocol)
    throw new Error(
      `Urivf backend protocolVersion: expected ${backendProtocol}, received ${expected.protocolVersion}`,
    );
  for (const key of ['kind', 'protocolVersion', 'backendVersion', 'sourceId'] as const) {
    if (expected[key] !== actual?.[key])
      throw new Error(`Urivf backend ${key}: expected ${expected[key]}, received ${actual?.[key]}`);
  }
  if (
    typeof actual.os !== 'string' ||
    (actual.osVersion != null && (typeof actual.osVersion !== 'string' || !actual.osVersion)) ||
    (actual.arch != null && (typeof actual.arch !== 'string' || !actual.arch)) ||
    (actual.webviewVersion != null &&
      (typeof actual.webviewVersion !== 'string' || !actual.webviewVersion)) ||
    typeof actual.safeArea !== 'boolean' ||
    typeof actual.windowTitle !== 'boolean' ||
    (actual.haptics !== null && typeof actual.haptics !== 'boolean') ||
    (actual.androidBack !== null && typeof actual.androidBack !== 'boolean') ||
    (actual.systemChrome !== undefined && typeof actual.systemChrome !== 'boolean') ||
    (actual.windowsAcrylic != null &&
      (typeof actual.windowsAcrylic !== 'boolean' ||
        actual.kind !== 'native' ||
        actual.os !== 'windows')) ||
    (actual.macosAcrylic != null &&
      (typeof actual.macosAcrylic !== 'boolean' ||
        actual.kind !== 'native' ||
        actual.os !== 'macos')) ||
    (actual.windowsFallbackFont != null &&
      (typeof actual.windowsFallbackFont !== 'string' ||
        !actual.windowsFallbackFont ||
        actual.kind !== 'native' ||
        actual.os !== 'windows')) ||
    (actual.systemFontFallback != null &&
      (actual.systemFontFallback !== 'ko' ||
        actual.kind !== 'native' ||
        !['android', 'ios', 'macos', 'linux'].includes(actual.os))) ||
    !Array.isArray(actual.deviceServices) ||
    new Set(actual.deviceServices).size !== actual.deviceServices.length ||
    !validDeviceFeatures(actual.deviceServices.filter((feature) => feature !== 'desktopWindows')) ||
    (actual.deviceServices.includes('desktopWindows') &&
      (actual.kind !== 'native' || !['windows', 'macos', 'linux'].includes(actual.os))) ||
    (actual.haptics === true && actual.os !== 'android' && actual.os !== 'ios') ||
    (actual.androidBack === true && actual.os !== 'android') ||
    (actual.systemChrome === true && actual.os !== 'android' && actual.os !== 'ios') ||
    (actual.clipboard !== null &&
      (typeof actual.clipboard?.read !== 'boolean' ||
        typeof actual.clipboard?.write !== 'boolean')) ||
    (actual.title !== null && typeof actual.title !== 'string') ||
    (actual.frontendBuildId !== null && !/^[a-f0-9]{64}$/.test(actual.frontendBuildId)) ||
    (actual.kind === 'wasm' &&
      (actual.os !== 'browser' ||
        actual.safeArea ||
        actual.clipboard !== null ||
        actual.haptics !== null ||
        actual.androidBack !== null ||
        actual.deviceServices.length !== 0))
  )
    throw new Error('Urivf backend returned invalid host features: ' + JSON.stringify(actual));
}

export function backendFailure(error: unknown): PlatformException {
  if (error instanceof PlatformException) return error;
  const value = error as { code?: unknown; message?: unknown } | null;
  return new PlatformException({
    code: typeof value?.code === 'string' ? value.code : 'platform-error',
    message: typeof value?.message === 'string' ? value.message : String(error),
  });
}

/** Device APIs can reject with a DOMException, a Tauri message, or a backend error. */
export function deviceFailure(error: unknown): PlatformException {
  const failure = backendFailure(error);
  if (failure.code !== 'platform-error') return failure;
  const value = error as { name?: unknown } | null;
  const reason = (typeof value?.name === 'string' ? value.name + ': ' : '') + failure.message;
  if (
    /notallowederror|securityerror|not allowed|permission (?:denied|not granted)|forbidden|unauthorized|not permitted/i.test(
      reason,
    )
  )
    return new PlatformException({ code: 'permission-denied', message: failure.message });
  if (/notsupportederror|not supported|not implemented/i.test(reason))
    return new PlatformException({ code: 'unsupported', message: failure.message });
  return failure;
}
