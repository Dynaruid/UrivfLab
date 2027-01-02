import type { AssetRef } from '@urivf/core/foundation/assets';
import { deviceFeatures } from '../devices.ts';
import type { DeviceFeature } from '../devices.ts';
import { defineRenderProfiles } from './render-profiles.ts';
import type { WebRenderProfileId } from './render-profiles.ts';

export { defaultWebRenderProfile } from './render-profiles.ts';
export type { WebRenderProfileId } from './render-profiles.ts';

export const appAssetCountLimit = 4096;

export interface AppAssetNotice {
  readonly path: string;
  readonly sha256?: string;
}
export interface AppPackageAssetSource {
  readonly package: string;
  readonly path: string;
  readonly noticePath?: string;
}
export interface AppAsset extends Omit<AssetRef, 'sha256'> {
  readonly path: string;
  readonly sha256?: string;
  readonly fontFamily?: string;
  readonly notice?: AppAssetNotice;
  readonly packageSource?: AppPackageAssetSource;
}
/** Runtime metadata produced from actual asset bytes by runner preparation. */
export interface ResolvedAppAsset extends AppAsset {
  readonly sha256: string;
  readonly notice?: AppAssetNotice & { readonly sha256: string };
}
export interface PwaIcon {
  readonly src: string;
  readonly sizes: '192x192' | '512x512';
  readonly type: 'image/png';
  readonly purpose?: 'any' | 'maskable' | 'any maskable';
}
export interface PwaConfig {
  readonly id: string;
  readonly shortName: string;
  readonly themeColor: string;
  readonly icons?: readonly PwaIcon[];
}
export type TauriScrollEdgeEffect = 'hidden' | 'automatic' | 'soft' | 'hard';
export interface TauriScrollEdgeEffects {
  readonly top?: TauriScrollEdgeEffect;
  readonly right?: TauriScrollEdgeEffect;
  readonly bottom?: TauriScrollEdgeEffect;
  readonly left?: TauriScrollEdgeEffect;
}
export interface TauriMenuGroup {
  readonly title: string;
  readonly items: readonly {
    readonly id: string;
    readonly title: string;
    readonly accelerator?: string;
  }[];
}
export interface TauriWindowConfig {
  readonly label: string;
  /** A window with an owner is admitted by that window at runtime. */
  readonly owner?: string;
  readonly modal?: boolean;
  readonly menu?: readonly TauriMenuGroup[];
  /** Set to false to omit the declared native menu and its accelerators on Windows. */
  readonly windowsMenu?: boolean;
  readonly title?: string;
  readonly width?: number;
  readonly height?: number;
  readonly useHttpsScheme?: boolean;
  readonly clipboard?: { readonly read: boolean; readonly write: boolean };
  readonly haptics?: boolean;
  readonly androidBack?: boolean;
  /** Status and navigation bar control on Android and iOS. On by default there. */
  readonly systemChrome?: boolean;
  /** Native iOS 26+ WebView effects. Each omitted edge defaults to hidden. */
  readonly scrollEdgeEffects?: TauriScrollEdgeEffects;
  readonly deviceServices?: readonly DeviceFeature[];
  /** Insets of the Android system bars, cutout and keyboard. On by default there. */
  readonly safeArea?: boolean;
  readonly windowTitle?: boolean;
  /** Allow this window to use Desktop Acrylic on Windows 11. */
  readonly windowsAcrylic?: boolean;
  /** Allow this window to toggle the macOS translucent background material. */
  readonly macosAcrylic?: boolean;
  /** Installed DirectWrite family to use when the app fonts lack a glyph. */
  readonly windowsFallbackFont?: string;
  /** Use the host's Korean fallback face on Android, Linux, iOS and macOS. */
  readonly systemFontFallback?: 'ko';
  /** Keep the Windows WebView2 surface larger than the visible app viewport during resizing. */
  readonly windowsRetainedViewport?: boolean;
  readonly windowsPlatformViews?: readonly (
    | 'urivf.win32.edit'
    | 'urivf.win32.button'
    | 'urivf.win32.webview'
  )[];
  readonly androidPlatformViews?: boolean;
  readonly linuxPlatformViews?: boolean;
  readonly applePlatformViews?: boolean;
  readonly commands?: readonly string[];
  /** Exact Tauri permission identifiers declared by installed feature packages. */
  readonly pluginPermissions?: readonly string[];
}
export const appPlatforms = ['web', 'android', 'ios', 'windows', 'macos', 'linux'] as const;
export type AppPlatform = (typeof appPlatforms)[number];

export interface UrivfTargetConfig {
  readonly html?: string;
  readonly identifier: string;
  readonly productName?: string;
  /**
   * Allow Android WebView's cross-origin-isolated APIs for the bundled HTTPS app origin. Follows
   * `crossOriginIsolated` when omitted; set to `false` to leave only Android out.
   */
  readonly androidCrossOriginIsolated?: boolean;
  /** Enable Android WebView feedback for gestures such as a long press. Off by default. */
  readonly androidWebViewHaptics?: boolean;
  readonly windows?: readonly TauriWindowConfig[];
  /** HTTPS origins that serve linked font stylesheets or their font files. */
  readonly webFontOrigins?: readonly string[];
  readonly deviceUsage?: Readonly<
    Partial<Record<'location' | 'camera' | 'nfc' | 'biometrics', string>>
  >;
  readonly deepLinks?: {
    readonly schemes: readonly string[];
    readonly domains?: readonly { readonly host: string; readonly pathPrefix?: string }[];
  };
}
export interface UrivfConfig {
  readonly schema: 'urivf.app/v4' | 'urivf.app/v5';
  readonly platforms?: readonly AppPlatform[];
  readonly name: string;
  readonly displayName?: string;
  readonly appEntry: string;
  /** React component export to mount. Omit for a self-starting entry module. */
  readonly appEntryExport?: string;
  readonly packages?: readonly string[];
  readonly assets: readonly AppAsset[];
  readonly crossOriginIsolated?: boolean;
  /**
   * Render profiles the frontend build supplies. The first is the app default; omit to supply
   * only `ganesh-webgl2`.
   */
  readonly renderProfiles?: readonly WebRenderProfileId[];
  readonly localizations?: {
    readonly directory: string;
    readonly template: string;
    readonly output: string;
  };
  readonly backend?: { readonly manifest: string };
  readonly targets: {
    readonly web?: {
      readonly pwa?: PwaConfig;
      /**
       * Let the toolbar of a mobile browser collapse while a list of the app scrolls, and show the
       * app behind it. Off when omitted. Nothing changes in browsers without such a toolbar.
       */
      readonly expandableView?: boolean;
    };
    readonly native?: UrivfTargetConfig;
  };
}
function localPath(value: string): void {
  if (
    typeof value !== 'string' ||
    !/^\.\/[a-zA-Z0-9_./-]+$/.test(value) ||
    value
      .slice(2)
      .split('/')
      .some((part) => !part || part === '.' || part === '..')
  )
    throw new Error(`Invalid app-relative path: ${value}`);
}
function desktopMenu(groups: readonly TauriMenuGroup[]): readonly TauriMenuGroup[] {
  const ids = new Set<string>();
  const keys = new Set<string>();
  const title = (value: unknown) =>
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 100 &&
    // oxlint-disable-next-line no-control-regex -- Titles must not contain control characters.
    !/[\x00-\x1f\x7f]/.test(value);
  if (!Array.isArray(groups) || !groups.length || groups.length > 12)
    throw new Error('A Tauri menu must declare between 1 and 12 groups');
  return Object.freeze(
    groups.map((group: TauriMenuGroup) => {
      if (
        !group ||
        !title(group.title) ||
        !Array.isArray(group.items) ||
        !group.items.length ||
        group.items.length > 30
      )
        throw new Error('Invalid Tauri menu group');
      const items = group.items.map((item: TauriMenuGroup['items'][number]) => {
        const accelerator = item?.accelerator;
        if (
          !item ||
          !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(item.id) ||
          !title(item.title) ||
          ids.has(item.id) ||
          (accelerator !== undefined &&
            (typeof accelerator !== 'string' ||
              !/^(?:(?:CmdOrCtrl|Ctrl|Alt|Shift|Super)\+)+(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4]))$/.test(
                accelerator,
              ) ||
              keys.has(accelerator)))
        )
          throw new Error('Invalid or duplicate Tauri menu item');
        ids.add(item.id);
        if (accelerator) keys.add(accelerator);
        return Object.freeze({
          id: item.id,
          title: item.title,
          ...(accelerator ? { accelerator } : {}),
        });
      });
      return Object.freeze({ title: group.title, items: Object.freeze(items) });
    }),
  );
}
function defineAssets(value: unknown): readonly AppAsset[] {
  if (!Array.isArray(value) || value.length > appAssetCountLimit)
    throw new Error(`App assets must be an array of at most ${appAssetCountLimit} references`);
  const ids = new Set<string>();
  const assets = (value as AppAsset[]).map((asset) => {
    if (
      !asset ||
      typeof asset.id !== 'string' ||
      !asset.id ||
      ids.has(asset.id) ||
      (asset.sha256 !== undefined &&
        (typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256))) ||
      !['font', 'image'].includes(asset.kind) ||
      (asset.kind === 'font' && (typeof asset.fontFamily !== 'string' || !asset.fontFamily))
    )
      throw new Error(`Invalid/duplicate app asset: ${asset?.id}`);
    ids.add(asset.id);
    localPath(asset.path);
    if (asset.notice !== undefined) {
      if (
        !asset.notice ||
        (asset.notice.sha256 !== undefined &&
          (typeof asset.notice.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.notice.sha256)))
      )
        throw new Error(`Invalid asset notice: ${asset.id}`);
      localPath(asset.notice.path);
      if (asset.notice.path === asset.path)
        throw new Error(`Asset notice must be a separate file: ${asset.id}`);
    }
    if (asset.packageSource !== undefined) {
      const source = asset.packageSource;
      if (
        !source ||
        Object.keys(source).some((k) => !['package', 'path', 'noticePath'].includes(k)) ||
        !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(source.package)
      )
        throw new Error(`Invalid package asset source: ${asset.id}`);
      localPath(source.path);
      if (source.noticePath !== undefined) localPath(source.noticePath);
      if ((asset.notice !== undefined) !== (source.noticePath !== undefined))
        throw new Error(`Package asset notice must have both source and destination: ${asset.id}`);
    }
    return Object.freeze({
      ...asset,
      ...(asset.notice ? { notice: Object.freeze({ ...asset.notice }) } : {}),
      ...(asset.packageSource ? { packageSource: Object.freeze({ ...asset.packageSource }) } : {}),
    });
  });
  return Object.freeze(assets);
}
/** Validate generated runtime metadata; user configuration needs no hashes. */
export function defineAssetManifest(value: unknown): readonly ResolvedAppAsset[] {
  return Object.freeze(
    defineAssets(value).map((asset) => {
      const { notice, ...reference } = asset;
      if (reference.sha256 === undefined || (notice && notice.sha256 === undefined))
        throw new Error('Prepare runner assets before registration: ' + asset.id);
      return Object.freeze({
        ...reference,
        sha256: reference.sha256,
        ...(notice ? { notice: Object.freeze({ ...notice, sha256: notice.sha256! }) } : {}),
      });
    }),
  );
}
/** Validate JSON configuration, including the `urivf` field in an application package.json. */
export function defineConfig(configuration: unknown): UrivfConfig {
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration))
    throw new Error('Application package.json requires an urivf configuration object');
  const value = configuration as UrivfConfig;
  if (value.schema !== 'urivf.app/v4' && value.schema !== 'urivf.app/v5')
    throw new Error('Use urivf.app/v4 with appEntry and targets.web or targets.native');
  if (typeof value.name !== 'string' || !/^[A-Z][A-Za-z0-9]*$/.test(value.name))
    throw new Error('Invalid app schema/name');
  /* oxlint-disable no-control-regex -- Control code points are deliberately matched for input validation or normalization. */
  if (
    value.displayName !== undefined &&
    (typeof value.displayName !== 'string' ||
      !value.displayName.trim() ||
      /[\u0000-\u001f]/.test(value.displayName))
  )
    throw new Error('Invalid app displayName');
  /* oxlint-enable no-control-regex */
  localPath(value.appEntry);
  const { appEntryExport } = value;
  if (
    appEntryExport !== undefined &&
    (typeof appEntryExport !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(appEntryExport))
  )
    throw new Error('appEntryExport must name a component export');
  if (
    value.packages !== undefined &&
    (!Array.isArray(value.packages) ||
      value.packages.some(
        (name) =>
          typeof name !== 'string' ||
          !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name),
      ) ||
      new Set(value.packages).size !== value.packages.length)
  )
    throw new Error('urivf.packages must list distinct npm package names');
  const assets = defineAssets(value.assets === undefined ? [] : value.assets);
  if (value.crossOriginIsolated !== undefined && typeof value.crossOriginIsolated !== 'boolean')
    throw new Error('crossOriginIsolated must be a boolean');
  const renderProfiles =
    value.renderProfiles === undefined ? undefined : defineRenderProfiles(value.renderProfiles);
  if (value.localizations !== undefined) {
    const input = value.localizations;
    if (
      !input ||
      Object.keys(input).some((key) => !['directory', 'template', 'output'].includes(key)) ||
      typeof input.template !== 'string' ||
      !/^[a-zA-Z][a-zA-Z0-9_-]*\.arb$/.test(input.template) ||
      typeof input.output !== 'string' ||
      !input.output.endsWith('.ts')
    )
      throw new Error('Invalid app ARB localization configuration');
    localPath(input.directory);
    localPath(input.output);
  }
  if (value.backend !== undefined) {
    if (!value.backend || Object.keys(value.backend).some((key) => key !== 'manifest'))
      throw new Error('backend requires a manifest path');
    localPath(value.backend.manifest);
    if (!value.backend.manifest.endsWith('/Cargo.toml'))
      throw new Error('backend.manifest must reference Cargo.toml');
  }
  const { targets } = value;
  if (
    !targets ||
    typeof targets !== 'object' ||
    Array.isArray(targets) ||
    Object.keys(targets).some((key) => key !== 'web' && key !== 'native') ||
    (targets.web === undefined && targets.native === undefined)
  )
    throw new Error('Declare targets.web or targets.native');
  if (
    targets.web !== undefined &&
    (!targets.web ||
      typeof targets.web !== 'object' ||
      Array.isArray(targets.web) ||
      Object.keys(targets.web).some((key) => key !== 'pwa' && key !== 'expandableView') ||
      !['undefined', 'boolean'].includes(typeof targets.web.expandableView))
  )
    throw new Error(
      'targets.web accepts an optional pwa object and an optional expandableView boolean',
    );
  if (value.schema === 'urivf.app/v5') {
    const selected = value.platforms;
    if (
      !Array.isArray(selected) ||
      !selected.length ||
      new Set(selected).size !== selected.length ||
      selected.some((p) => !appPlatforms.includes(p)) ||
      selected.includes('web') !== !!targets.web ||
      selected.some((p) => p !== 'web') !== !!targets.native
    )
      throw new Error(
        'urivf.platforms must list distinct supported platforms matching targets.web and targets.native',
      );
    if (targets.native?.html !== undefined) {
      localPath(targets.native.html);
      if (!targets.native.html.endsWith('.html'))
        throw new Error('targets.native.html must name an HTML file');
    }
  } else if (targets.native?.html !== undefined)
    throw new Error('targets.native.html requires urivf.app/v5');
  const { name, displayName, appEntry } = value;
  return Object.freeze({
    schema: value.schema,
    ...(value.schema === 'urivf.app/v5' ? { platforms: Object.freeze([...value.platforms!]) } : {}),
    name,
    ...(displayName === undefined ? {} : { displayName }),
    appEntry,
    ...(appEntryExport === undefined ? {} : { appEntryExport }),
    ...(value.packages ? { packages: Object.freeze([...value.packages]) } : {}),
    assets,
    crossOriginIsolated: value.crossOriginIsolated ?? true,
    ...(renderProfiles ? { renderProfiles } : {}),
    ...(value.localizations ? { localizations: Object.freeze({ ...value.localizations }) } : {}),
    ...(value.backend ? { backend: Object.freeze({ manifest: value.backend.manifest }) } : {}),
    targets: Object.freeze({
      ...(targets.web
        ? {
            web: Object.freeze({
              ...(targets.web.pwa === undefined ? {} : { pwa: definePwa(targets.web.pwa) }),
              ...(targets.web.expandableView === undefined
                ? {}
                : { expandableView: targets.web.expandableView }),
            }),
          }
        : {}),
      ...(targets.native === undefined ? {} : { native: defineTauri(targets.native) }),
    }),
  });
}

function definePwa(pwa: PwaConfig): PwaConfig {
  if (
    !pwa ||
    typeof pwa !== 'object' ||
    Array.isArray(pwa) ||
    typeof pwa.id !== 'string' ||
    !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(pwa.id) ||
    typeof pwa.shortName !== 'string' ||
    !pwa.shortName.trim() ||
    typeof pwa.themeColor !== 'string' ||
    !/^#[0-9a-f]{6}$/i.test(pwa.themeColor)
  )
    throw new Error('PWA requires a same-origin id, shortName and #RRGGBB themeColor');
  if (Object.keys(pwa).some((key) => !['id', 'shortName', 'themeColor', 'icons'].includes(key)))
    throw new Error('Invalid PWA option');
  let icons: readonly PwaIcon[] | undefined;
  if (pwa.icons !== undefined) {
    if (
      !Array.isArray(pwa.icons) ||
      pwa.icons.length > 16 ||
      !['192x192', '512x512'].every((size) =>
        pwa.icons!.some((icon) => icon?.sizes === size && icon.purpose !== 'maskable'),
      )
    )
      throw new Error('PWA requires 192x192 and 512x512 PNG icons for regular display');
    icons = Object.freeze(
      pwa.icons.map((icon) => {
        if (
          !icon ||
          !['192x192', '512x512'].includes(icon.sizes) ||
          icon.type !== 'image/png' ||
          (icon.purpose !== undefined &&
            !['any', 'maskable', 'any maskable'].includes(icon.purpose))
        )
          throw new Error('Invalid PWA icon declaration');
        localPath(icon.src);
        return Object.freeze({ ...icon });
      }),
    );
  }
  return Object.freeze({
    id: pwa.id,
    shortName: pwa.shortName,
    themeColor: pwa.themeColor,
    ...(icons ? { icons } : {}),
  });
}

export function validDeviceFeatures(value: unknown): value is readonly DeviceFeature[] {
  return (
    Array.isArray(value) &&
    new Set(value).size === value.length &&
    value.every((name: unknown) => deviceFeatures.includes(name as DeviceFeature))
  );
}

function defineDeepLinks(value: NonNullable<UrivfTargetConfig['deepLinks']>) {
  if (
    !value ||
    Object.keys(value).some((key) => !['schemes', 'domains'].includes(key)) ||
    !Array.isArray(value.schemes) ||
    !value.schemes.length ||
    new Set(value.schemes).size !== value.schemes.length ||
    value.schemes.some(
      (scheme) =>
        typeof scheme !== 'string' ||
        !/^[a-z][a-z0-9+.-]{1,63}$/.test(scheme) ||
        ['http', 'https', 'file', 'javascript', 'data', 'about', 'tauri', 'asset', 'ipc'].includes(
          scheme,
        ),
    ) ||
    (value.domains !== undefined &&
      (!Array.isArray(value.domains) ||
        value.domains.some(
          (entry) =>
            !entry ||
            typeof entry.host !== 'string' ||
            !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(entry.host) ||
            Object.keys(entry).some((key) => !['host', 'pathPrefix'].includes(key)) ||
            (entry.pathPrefix !== undefined &&
              (typeof entry.pathPrefix !== 'string' || !/^\/[^?#\s"<>&]*$/.test(entry.pathPrefix))),
        )))
  )
    throw new Error('Invalid targets.native.deepLinks schemes or domains');
  return Object.freeze({
    schemes: Object.freeze([...value.schemes]),
    ...(value.domains
      ? { domains: Object.freeze(value.domains.map((domain) => Object.freeze({ ...domain }))) }
      : {}),
  });
}

function defineTauri(tauri: UrivfTargetConfig): UrivfTargetConfig {
  if (
    !tauri ||
    typeof tauri !== 'object' ||
    Array.isArray(tauri) ||
    Object.keys(tauri).some(
      (key) =>
        ![
          'identifier',
          'html',
          'productName',
          'windows',
          'webFontOrigins',
          'androidCrossOriginIsolated',
          'androidWebViewHaptics',
          'deviceUsage',
          'deepLinks',
        ].includes(key),
    ) ||
    typeof tauri.identifier !== 'string' ||
    !/^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)+$/.test(tauri.identifier)
  )
    throw new Error('targets.native requires a reverse-DNS identifier');
  if (
    tauri.productName !== undefined &&
    (typeof tauri.productName !== 'string' ||
      !tauri.productName.trim() ||
      /[<>:"/\\|?*]/.test(tauri.productName))
  )
    throw new Error('Invalid targets.native.productName');
  if (
    tauri.androidCrossOriginIsolated !== undefined &&
    typeof tauri.androidCrossOriginIsolated !== 'boolean'
  )
    throw new Error('targets.native.androidCrossOriginIsolated must be a boolean');
  if (tauri.androidWebViewHaptics !== undefined && typeof tauri.androidWebViewHaptics !== 'boolean')
    throw new Error('targets.native.androidWebViewHaptics must be a boolean');
  const fontOrigins = tauri.webFontOrigins;
  if (
    fontOrigins !== undefined &&
    (!Array.isArray(fontOrigins) ||
      fontOrigins.some(
        (origin) =>
          typeof origin !== 'string' ||
          !origin.startsWith('https://') ||
          !URL.canParse(origin) ||
          new URL(origin).origin !== origin,
      ))
  )
    throw new Error('targets.native.webFontOrigins requires HTTPS origins');
  const usage = tauri.deviceUsage;
  if (
    usage !== undefined &&
    (!usage ||
      typeof usage !== 'object' ||
      Array.isArray(usage) ||
      Object.entries(usage).some(
        ([key, text]) =>
          !['location', 'camera', 'nfc', 'biometrics'].includes(key) ||
          typeof text !== 'string' ||
          !text.trim() ||
          // oxlint-disable-next-line no-control-regex -- Texts may contain only tab, line feed and carriage return.
          /[\0\u0001-\u0008\u000B\u000C\u000E-\u001F]/.test(text),
      ))
  )
    throw new Error('Invalid targets.native.deviceUsage purpose text');
  const links = tauri.deepLinks === undefined ? undefined : defineDeepLinks(tauri.deepLinks);
  const base = {
    ...tauri,
    ...(fontOrigins ? { webFontOrigins: Object.freeze([...new Set(fontOrigins)]) } : {}),
    ...(usage ? { deviceUsage: Object.freeze({ ...usage }) } : {}),
    ...(links ? { deepLinks: links } : {}),
  };
  if (tauri.windows === undefined) return Object.freeze(base);
  if (!Array.isArray(tauri.windows) || !tauri.windows.length)
    throw new Error('targets.native.windows requires at least one window');
  const labels = new Set<string>();
  const windows = (tauri.windows as readonly TauriWindowConfig[]).map((window) => {
    if (
      !window ||
      !/^[a-zA-Z0-9_-]+$/.test(window.label) ||
      labels.has(window.label) ||
      typeof window.label !== 'string' ||
      Object.keys(window).some(
        (key) =>
          ![
            'label',
            'owner',
            'modal',
            'menu',
            'windowsMenu',
            'title',
            'width',
            'height',
            'useHttpsScheme',
            'clipboard',
            'haptics',
            'androidBack',
            'systemChrome',
            'scrollEdgeEffects',
            'deviceServices',
            'safeArea',
            'windowTitle',
            'windowsAcrylic',
            'macosAcrylic',
            'windowsFallbackFont',
            'systemFontFallback',
            'windowsRetainedViewport',
            'windowsPlatformViews',
            'androidPlatformViews',
            'linuxPlatformViews',
            'applePlatformViews',
            'commands',
            'pluginPermissions',
          ].includes(key),
      ) ||
      (window.owner !== undefined &&
        (typeof window.owner !== 'string' ||
          window.owner === window.label ||
          window.windowsRetainedViewport === true)) ||
      (window.modal !== undefined && (typeof window.modal !== 'boolean' || !window.owner)) ||
      (window.title !== undefined && (typeof window.title !== 'string' || !window.title.trim())) ||
      [window.width, window.height].some(
        (size) => size !== undefined && (!Number.isFinite(size) || size <= 0),
      ) ||
      [
        window.useHttpsScheme,
        window.safeArea,
        window.windowTitle,
        window.windowsMenu,
        window.windowsAcrylic,
        window.macosAcrylic,
        window.windowsRetainedViewport,
        window.haptics,
        window.androidBack,
        window.androidPlatformViews,
        window.linuxPlatformViews,
        window.applePlatformViews,
        window.systemChrome,
      ].some((setting) => setting !== undefined && typeof setting !== 'boolean') ||
      (window.windowsFallbackFont !== undefined &&
        (typeof window.windowsFallbackFont !== 'string' ||
          !window.windowsFallbackFont ||
          window.windowsFallbackFont !== window.windowsFallbackFont.trim() ||
          window.windowsFallbackFont.length > 128 ||
          /[\p{Cc}\p{Cs}]/u.test(window.windowsFallbackFont))) ||
      (window.systemFontFallback !== undefined && window.systemFontFallback !== 'ko') ||
      (window.scrollEdgeEffects !== undefined &&
        (window.scrollEdgeEffects === null ||
          typeof window.scrollEdgeEffects !== 'object' ||
          Array.isArray(window.scrollEdgeEffects) ||
          Object.entries(window.scrollEdgeEffects).some(
            ([edge, style]) =>
              !['top', 'right', 'bottom', 'left'].includes(edge) ||
              !['hidden', 'automatic', 'soft', 'hard'].includes(style),
          ))) ||
      (window.deviceServices !== undefined &&
        (!validDeviceFeatures(window.deviceServices) ||
          (window.deviceServices.includes('deepLinks') && !links))) ||
      (window.clipboard !== undefined &&
        (!window.clipboard ||
          typeof window.clipboard.read !== 'boolean' ||
          typeof window.clipboard.write !== 'boolean' ||
          Object.keys(window.clipboard).some((key) => key !== 'read' && key !== 'write'))) ||
      (window.windowsPlatformViews !== undefined &&
        (!Array.isArray(window.windowsPlatformViews) ||
          new Set(window.windowsPlatformViews).size !== window.windowsPlatformViews.length ||
          window.windowsPlatformViews.some(
            (name) =>
              !['urivf.win32.edit', 'urivf.win32.button', 'urivf.win32.webview'].includes(name),
          ))) ||
      (window.pluginPermissions !== undefined &&
        (!Array.isArray(window.pluginPermissions) ||
          new Set(window.pluginPermissions).size !== window.pluginPermissions.length ||
          window.pluginPermissions.some(
            (permission) =>
              typeof permission !== 'string' ||
              !/^[a-z][a-z0-9-]{0,63}:allow-[a-z][a-z0-9-]*$/.test(permission),
          ))) ||
      (window.commands !== undefined &&
        (!Array.isArray(window.commands) ||
          new Set(window.commands).size !== window.commands.length ||
          window.commands.some(
            (name) => typeof name !== 'string' || !/^[a-z][a-zA-Z0-9_.-]*$/.test(name),
          )))
    )
      throw new Error('Invalid or duplicate Tauri window declaration');
    labels.add(window.label);
    return Object.freeze({
      ...window,
      ...(window.menu !== undefined ? { menu: desktopMenu(window.menu) } : {}),
      ...(window.clipboard ? { clipboard: Object.freeze({ ...window.clipboard }) } : {}),
      ...(window.scrollEdgeEffects
        ? { scrollEdgeEffects: Object.freeze({ ...window.scrollEdgeEffects }) }
        : {}),
      ...(window.commands ? { commands: Object.freeze([...window.commands]) } : {}),
      ...(window.pluginPermissions
        ? { pluginPermissions: Object.freeze([...window.pluginPermissions]) }
        : {}),
      ...(window.windowsPlatformViews
        ? { windowsPlatformViews: Object.freeze([...window.windowsPlatformViews]) }
        : {}),
      ...(window.deviceServices
        ? { deviceServices: Object.freeze([...window.deviceServices]) }
        : {}),
    });
  });
  for (const window of windows)
    if (window.owner && !windows.some((owner) => owner.label === window.owner && !owner.owner))
      throw new Error('A runtime Tauri window requires a declared startup owner');
  return Object.freeze({ ...base, windows: Object.freeze(windows) });
}
