// SPDX-License-Identifier: BSD-3-Clause
import { getFrontendHost } from '@urivf/sdk/frontend/dom/environment';

export interface HostInfo {
  readonly operatingSystem: string;
  readonly webEngine: string;
  readonly architecture: string;
}

interface ClientHints {
  readonly architecture?: string;
  readonly bitness?: string;
  readonly platformVersion?: string;
  readonly fullVersionList?: readonly { readonly brand: string; readonly version: string }[];
}

// TypeScript's DOM library does not declare User-Agent Client Hints.
type HintedNavigator = Navigator & {
  readonly userAgentData?: { getHighEntropyValues(hints: readonly string[]): Promise<ClientHints> };
};

const notReported = 'Not reported';
const systemNames = {
  windows: 'Windows',
  macOS: 'macOS',
  linux: 'Linux',
  android: 'Android',
  iOS: 'iOS',
  unknown: 'Unknown',
} as const;
const webViewNames = {
  windows: 'Microsoft Edge WebView2',
  macOS: 'WebKit',
  linux: 'WebKitGTK',
  android: 'Android WebView',
  iOS: 'WebKit',
  unknown: 'WebView',
} as const;

let hostInfo: Promise<HostInfo> | undefined;

/** Call this after the frontend starts: the host is unknown while modules load. */
export function readHostInfo(): Promise<HostInfo> {
  return (hostInfo ??= read());
}

async function read(): Promise<HostInfo> {
  // Only Chromium in a secure context has hints, and a page policy can refuse them.
  const hints = await (navigator as HintedNavigator).userAgentData
    ?.getHighEntropyValues(['architecture', 'bitness', 'platformVersion', 'fullVersionList'])
    .catch(() => undefined);
  return {
    operatingSystem: operatingSystem(hints),
    webEngine: webEngine(hints),
    architecture: architecture(hints),
  };
}

function operatingSystem(hints: ClientHints | undefined): string {
  const { os, backend } = getFrontendHost();
  const native = backend?.osVersion;
  if (native) {
    // Linux reports its distribution, such as `Ubuntu 26.04 LTS`.
    if (os === 'linux') return native;
    // Windows 11 is version 10.0 from build 22000.
    if (os === 'windows')
      return `Windows ${Number(native.split('.')[2]) >= 22000 ? '11' : '10'} (${native})`;
    return systemNames[os] + ' ' + native;
  }
  let version = hints?.platformVersion;
  // Windows 11 reports 13 or later, and Windows 10 reports 1 to 10.
  if (os === 'windows' && version) version = Number.parseInt(version) >= 13 ? '11' : '10';
  // `Android 10; K` is the fixed text of a reduced user agent. Apple freezes its version too.
  if (os === 'android') version ||= /Android ([\d.]+);(?! K\))/.exec(navigator.userAgent)?.[1];
  return version ? systemNames[os] + ' ' + version : systemNames[os];
}

function webEngine(hints: ClientHints | undefined): string {
  const { os, backend } = getFrontendHost();
  if (backend?.webviewVersion) return webViewNames[os] + ' ' + backend.webviewVersion;
  // Chromium adds a made-up brand such as `Not/A)Brand` to the list.
  const brands = hints?.fullVersionList?.filter(({ brand }) => !/not.*brand/i.test(brand)) ?? [];
  const engine = brands.find(({ brand }) => brand !== 'Chromium') ?? brands[0];
  if (engine) return engine.brand + ' ' + engine.version;
  for (const [name, pattern] of [
    ['Firefox', /Firefox\/([\d.]+)/],
    ['Chromium', /Chrome\/([\d.]+)/],
    ['WebKit', /AppleWebKit\/([\d.]+)/],
  ] as const) {
    const version = pattern.exec(navigator.userAgent)?.[1];
    if (version) return name + ' ' + version;
  }
  return notReported;
}

function architecture(hints: ClientHints | undefined): string {
  const native = getFrontendHost().backend?.arch;
  if (native) return native === 'x86_64' ? 'x64' : native === 'aarch64' ? 'arm64' : native;
  if (!hints?.architecture) return notReported;
  const wide = hints.bitness === '64';
  if (hints.architecture === 'x86') return wide ? 'x64' : 'x86';
  return hints.architecture + (wide ? '64' : '');
}
