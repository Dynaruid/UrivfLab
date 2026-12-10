// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import { taffyPermissions } from './taffy-permissions.generated.mjs';
import path from 'node:path';
import {
  backendHash,
  backendInventory,
  rustInputFiles,
} from '@urivf/tooling-contracts/backend-supply';
import { localFile, relativeFile, sha256 } from '@urivf/tooling-contracts/node-files';
import { readJson } from '@urivf/vite/runner';
import { crossOriginIsolationHeaders } from '@urivf/vite/frontend-session';
import {
  cargoDependency,
  cratePath,
  featureDependencies,
  inspectBackend,
  registrationBody,
  registryPatch,
  sourceFile,
} from './backend-project.mjs';
import { ensureDirectory, ownedDirectory } from './publication.mjs';
import { writeBuildState } from './build-cache.mjs';
import { platforms } from './tauri-platforms.mjs';
import { foregroundName } from '@urivf/tooling-contracts/feature-packages';
import { supplyVersions } from '@urivf/tooling-contracts/supply-versions';
import {
  androidManifest,
  cargoPlugins,
  configuredDevicePlugins,
  devicePlugins,
  deepLinkPluginConfig,
  deviceCapabilities,
  registerDevicePlugins,
  selectPlatform,
  writeDeviceAndroidLinks,
  writeDeviceIosInfo,
  writeDeviceIosEntitlements,
} from './tauri-device-host.mjs';

const template = path.resolve(import.meta.dirname, '../templates/tauri');
export const hostPath = (app) => path.join(app, '.urivf', 'tauri', 'host');
export const tauriFrontend = (app, mode) =>
  path.join(app, '.urivf', 'tauri', mode === 'debug' ? 'frontend-debug' : 'frontend');
export const mobileDirectory = (host, platform) =>
  host.appProject ?? path.join(host.directory, 'gen', platform === 'ios' ? 'apple' : platform);
const plugin = 'urivf-platform:allow-';
const basePermissions = [
  plugin + 'describe',
  plugin + 'clipboard-policy',
  ...taffyPermissions,
  plugin + 'restoration-checkpoint',
];
const windowsViewCommands = ['windows_platform_view', 'windows_platform_view_frame'];
const androidViewCommands = ['android_platform_view', 'android_platform_view_frame'];
const linuxViewCommands = ['linux_platform_view', 'linux_platform_view_frame'];
const appleViewCommands = ['apple_platform_view', 'apple_platform_view_frame'];
const applePlatforms = ['ios', 'macos'];
const tauriDependencies = {
  build: supplyVersions.tauri.build,
  runtime: supplyVersions.tauri.runtime,
  clipboard: '2.5.0',
  haptics: '2.4.2',
  webview2: '0.39.1',
  windows: '0.62.2',
  gtk: '0.18.2',
};
const hapticsPermissions = [
  'haptics:allow-vibrate',
  'haptics:allow-impact-feedback',
  'haptics:allow-selection-feedback',
  'haptics:allow-notification-feedback',
];
const backPermissions = [
  'core:app:allow-register-listener',
  'core:app:allow-remove-listener',
  plugin + 'dispatch-default-back',
  plugin + 'set-android-back-handler',
];
const allowedPlatformKeys = new Set(['bundle', 'app']);

export function inspectTauriBackend(value, options) {
  const project = inspectBackend(value, 'native', options);
  const folder = path.join(value.app, 'platform');
  const inputs =
    !value.config.platforms && fs.existsSync(folder)
      ? rustInputFiles(folder).map((file) => [
          path.relative(folder, file).replaceAll('\\', '/'),
          sha256(file),
        ])
      : [];
  return {
    ...project,
    legacyNativeLock: !value.config.platforms,
    hostInputs: backendHash({
      tauri: value.config.targets.native,
      crossOriginIsolated: value.config.crossOriginIsolated,
      template: backendInventory(template),
      generator: [
        sha256(import.meta.filename),
        sha256(path.join(import.meta.dirname, 'tauri-device-host.mjs')),
        sha256(path.join(import.meta.dirname, 'native-skia-supply.mjs')),
      ],
      inputs,
      dependencies: tauriDependencies,
    }),
    watch: [...project.watch, ...(value.config.platforms ? [] : [folder])],
  };
}

function windowFeatures(value, base, platform, androidIsolation) {
  const title = value.config.displayName ?? value.config.name;
  const desktop = ['windows', 'macos', 'linux'].includes(platform);
  const declarations = value.config.targets.native.windows ?? [{ label: 'main', safeArea: true }];
  return declarations
    .filter((window) => desktop || !window.owner)
    .map(
      ({
        owner,
        modal = false,
        menu = [],
        windowsMenu = true,
        clipboard,
        haptics,
        androidBack,
        systemChrome = false,
        scrollEdgeEffects = {},
        deviceServices = [],
        safeArea = false,
        windowTitle = true,
        windowsAcrylic = false,
        macosAcrylic = false,
        windowsFallbackFont,
        systemFontFallback,
        windowsRetainedViewport = false,
        windowsPlatformViews = [],
        androidPlatformViews = false,
        linuxPlatformViews = false,
        applePlatformViews = false,
        commands,
        pluginPermissions = [],
        ...window
      }) => {
        const acrylic =
          (platform === 'windows' && windowsAcrylic) || (platform === 'macos' && macosAcrylic);
        const nativeMenu = desktop && (platform !== 'windows' || windowsMenu) ? menu : [];
        return {
          window: {
            ...base.app.windows[0],
            title: title + ' · Tauri',
            ...window,
            // Keep the WebView2 drop target so the web code receives Explorer's File objects.
            ...(desktop && deviceServices.includes('fileDrops')
              ? { dragDropEnabled: platform !== 'windows' }
              : {}),
            ...(acrylic ? { transparent: true } : {}),
            // Android isolation installs a response handler while constructing the window in setup.
            ...(owner || androidIsolation || (platform === 'windows' && windowsRetainedViewport)
              ? { create: false }
              : {}),
            ...(owner ? { url: 'index.html?urivfWindow=' + encodeURIComponent(window.label) } : {}),
          },
          desktopWindow:
            desktop &&
            (owner ||
              nativeMenu.length ||
              declarations.some((entry) => entry.owner === window.label)),
          owner,
          modal,
          menu: nativeMenu,
          clipboard,
          haptics,
          androidBack,
          systemChrome,
          scrollEdgeEffects,
          deviceServices,
          safeArea: safeArea || (platform === 'android' && androidPlatformViews),
          windowTitle,
          windowAcrylic: acrylic,
          windowsFallbackFont: platform === 'windows' ? windowsFallbackFont : undefined,
          systemFontFallback: platform !== 'windows' && systemFontFallback === 'ko',
          windowsRetainedViewport,
          windowsPlatformViews,
          androidPlatformViews,
          linuxPlatformViews,
          applePlatformViews,
          commands,
          pluginPermissions,
        };
      },
    );
}

function cargoManifest({ app, version, name, config }, directory, project, features, plugins) {
  const appCrate = project.appCrate;
  const foregroundCrate = project.crates.find(
    (crate) => crate.feature === foregroundName,
  )?.directory;
  const featureDeps = featureDependencies(
    directory,
    project.crates.filter((crate) => crate.feature !== foregroundName && !crate.plugin),
  );
  const external = project.crates
    .filter((crate) => crate.plugin)
    .map((crate) => ({
      platforms: crate.plugin.platforms,
      entry: crate.alias + ' = ' + cargoDependency(directory, crate.directory, crate.name),
    }));
  const clipboard = features.some(({ clipboard }) => clipboard?.read || clipboard?.write);
  const backendFeatures = [
    ...(plugins.some(({ name }) => name === 'store') ? ['device-store'] : []),
    ...(plugins.some(({ name }) => name === 'fs') ? ['device-files'] : []),
  ];
  const nativeViews = features.some(({ windowsPlatformViews }) => windowsPlatformViews.length);
  const androidViews = features.some(({ androidPlatformViews }) => androidPlatformViews);
  const linuxViews = features.some(({ linuxPlatformViews }) => linuxPlatformViews);
  const appleViews = features.some(({ applePlatformViews }) => applePlatformViews);
  const packageName = 'urivf-' + name.replace(/^@/, '').replace(/[^a-zA-Z0-9_-]+/g, '-') + '-host';
  // IPA distribution compresses the bundle. Serve its installed assets directly to WKWebView.
  const runtimeVersion = JSON.stringify('=' + tauriDependencies.runtime);
  const selected = config.platforms ?? platforms;
  const viewTargets = [
    [nativeViews && selected.includes('windows'), 'all(windows, target_arch = "x86_64")'],
    [androidViews && selected.includes('android'), 'target_os = "android"'],
    [linuxViews && selected.includes('linux'), 'target_os = "linux"'],
    [appleViews && selected.includes('macos'), 'target_os = "macos"'],
    [appleViews && selected.includes('ios'), 'target_os = "ios"'],
  ]
    .filter(([enabled]) => enabled)
    .map(([, condition]) => condition);
  if (features.some((w) => w.windowsRetainedViewport) && selected.includes('windows'))
    backendFeatures.push('retained-viewport');
  const bridge = viewTargets.length
    ? `[target.'cfg(any(${viewTargets.join(', ')}))'.dependencies]
urivf-platform-views = ${cargoDependency(directory, path.join(cratePath(app, 'platform-tauri'), 'views'))}
`
    : '';
  let patch = registryPatch(app, directory, project.crates);
  if (viewTargets.length)
    patch =
      (patch || '\n[patch.crates-io]\n') +
      'urivf-skia-foreground = ' +
      cargoDependency(directory, foregroundCrate) +
      '\n';
  return `[package]
name = ${JSON.stringify(packageName)}
version = ${JSON.stringify(version)}
edition = "2021"
publish = false

[workspace]

[profile.release]
lto = "thin"
strip = "debuginfo"

[lib]
name = "urivf_tauri_runtime"
crate-type = ["staticlib", "cdylib", "rlib"]

[build-dependencies]
tauri-build = { version = "=${tauriDependencies.build}", features = ["codegen"] }

[dependencies]
tauri = { version = ${runtimeVersion}, default-features = false, features = ["wry", "dynamic-acl"${process.env.URIVF_WEBVIEW_DEVTOOLS === '1' ? ', "devtools"' : ''}] }
serde_json = "1"
urivf-platform-core = ${cargoDependency(directory, cratePath(app, 'platform-core'))}
tauri-plugin-urivf-platform = ${cargoDependency(directory, cratePath(app, 'platform-tauri'), undefined, backendFeatures)}
${featureDeps}${appCrate ? 'app_backend = ' + cargoDependency(directory, appCrate.directory, appCrate.name) + '\n' : ''}${clipboard ? 'tauri-plugin-clipboard-manager = "=' + tauriDependencies.clipboard + '"\n' : ''}${cargoPlugins(plugins, external)}
[target.'cfg(not(target_os = "ios"))'.dependencies]
tauri = ${runtimeVersion}

${bridge}[features]
custom-protocol = ["tauri/custom-protocol"]
${patch}`;
}

function nativeSource(project, features, frontendBuildId, plugins, platform, androidIsolation) {
  const { identity } = project;
  const external = project.crates
    .filter((crate) => crate.plugin)
    .map(
      ({ alias, plugin }) =>
        `    #[cfg(${selectPlatform(plugin.platforms)})]\n    let builder = builder.plugin(${alias}::init());\n`,
    )
    .join('');
  const clipboard = features.some(({ clipboard }) => clipboard?.read || clipboard?.write);
  const nativeViews =
    platform === 'windows'
      ? features.filter(({ windowsPlatformViews }) => windowsPlatformViews.length)
      : [];
  const nativeViewGrants = nativeViews
    .map(
      ({ window, windowsPlatformViews }) =>
        `    (${JSON.stringify(window.label)}, &${JSON.stringify(windowsPlatformViews)}),`,
    )
    .join('\n');
  const androidViews =
    platform === 'android'
      ? features
          .filter(({ androidPlatformViews }) => androidPlatformViews)
          .map(({ window }) => window.label)
      : [];
  const linuxViews =
    platform === 'linux'
      ? features
          .filter(({ linuxPlatformViews }) => linuxPlatformViews)
          .map(({ window }) => window.label)
      : [];
  const appleViews = applePlatforms.includes(platform)
    ? features
        .filter(({ applePlatformViews }) => applePlatformViews)
        .map(({ window }) => window.label)
    : [];
  const retainedWindows =
    platform === 'windows'
      ? features
          .filter(({ windowsRetainedViewport }) => windowsRetainedViewport)
          .map(({ window }) => window.label)
      : [];
  const optional = (value) => (value === undefined ? 'None' : 'Some(' + value + ')');
  const edgeEffect = {
    hidden: 'Hidden',
    automatic: 'Automatic',
    soft: 'Soft',
    hard: 'Hard',
  };
  const windows = features
    .map(
      ({
        window,
        clipboard,
        haptics,
        androidBack,
        systemChrome,
        scrollEdgeEffects,
        deviceServices,
        safeArea,
        windowTitle,
        windowAcrylic,
        windowsFallbackFont,
        systemFontFallback,
        commands,
        desktopWindow,
        owner,
        modal,
        menu,
      }) => `
    WindowFeatures {
        label: ${JSON.stringify(window.label)},
        clipboard: ${clipboard ? `Some(urivf_platform_core::ClipboardGrants { read: ${clipboard.read}, write: ${clipboard.write} })` : 'None'},
        haptics: ${optional(haptics)},
        android_back: ${optional(androidBack)},
        system_chrome: ${systemChrome},
        scroll_edge_effects: ScrollEdgeEffects {
            ${['top', 'right', 'bottom', 'left']
              .map(
                (edge) =>
                  edge + ': ScrollEdgeEffect::' + edgeEffect[scrollEdgeEffects[edge] ?? 'hidden'],
              )
              .join(',\n            ')},
        },
        device_services: &${JSON.stringify(desktopWindow ? [...deviceServices, 'desktopWindows'] : deviceServices)},
        safe_area: ${safeArea},
        window_title: ${windowTitle},
        window_acrylic: ${windowAcrylic},
        windows_fallback_font: ${optional(JSON.stringify(windowsFallbackFont))},
        system_font_fallback: ${systemFontFallback},
        commands: ${commands ? 'Some(&' + JSON.stringify(commands) + ')' : 'None'},
        desktop: DesktopWindowFeatures {
            enabled: ${!!desktopWindow},
            owner: ${optional(owner === undefined ? undefined : JSON.stringify(owner))},
            modal: ${modal},
            menu: &[${menu
              .map(
                (group) => `MenuGroup {
                title: ${JSON.stringify(group.title)},
                items: &[${group.items
                  .map(
                    (item) => `MenuEntry {
                    id: ${JSON.stringify(item.id)},
                    title: ${JSON.stringify(item.title)},
                    accelerator: ${optional(item.accelerator === undefined ? undefined : JSON.stringify(item.accelerator))},
                }`,
                  )
                  .join(',')}],
            }`,
              )
              .join(',')}],
        },
    },`,
    )
    .join('');
  return `// Generated by Urivf.
use urivf_platform_core::{BackendKind, Identity};
use tauri_plugin_urivf_platform::{DesktopWindowFeatures, ${features.some(({ menu }) => menu.length) ? 'MenuEntry, MenuGroup, ' : ''}ScrollEdgeEffect, ScrollEdgeEffects, WindowFeatures};
${retainedWindows.length ? '\n#[cfg(windows)]\nuse tauri_plugin_urivf_platform::windows_viewport;\n' : ''}
${
  nativeViews.length
    ? `#[cfg(all(windows, target_arch = "x86_64"))]
use urivf_platform_views::windows_platform_views;
#[cfg(all(windows, target_arch = "x86_64"))]
const WINDOWS_PLATFORM_VIEWS: &[(&str, &[&str])] = &[
${nativeViewGrants}
];`
    : ''
}
${
  androidViews.length
    ? `#[cfg(target_os = "android")]
use urivf_platform_views::android_platform_views;
#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_dev_urivf_platformviews_PlatformViewsPlugin_rasterize(
    env: urivf_platform_views::jni::JNIEnv, object: urivf_platform_views::jni::objects::JObject,
    packet: urivf_platform_views::jni::objects::JByteArray, expected: urivf_platform_views::jni::objects::JLongArray,
    width: i32, height: i32, scale: f64,
) -> urivf_platform_views::jni::sys::jbyteArray {
    android_platform_views::rasterize(env, object, packet, expected, width, height, scale)
}
#[cfg(target_os = "android")]
const ANDROID_PLATFORM_VIEWS: &[&str] = &${JSON.stringify(androidViews)};`
    : ''
}
${
  linuxViews.length
    ? `#[cfg(target_os = "linux")]
use urivf_platform_views::linux_platform_views;
#[cfg(target_os = "linux")]
const LINUX_PLATFORM_VIEWS: &[&str] = &${JSON.stringify(linuxViews)};`
    : ''
}
${
  appleViews.length
    ? `#[cfg(any(target_os = "macos", target_os = "ios"))]
use urivf_platform_views::apple_platform_views;
#[cfg(any(target_os = "macos", target_os = "ios"))]
const APPLE_PLATFORM_VIEWS: &[&str] = &${JSON.stringify(appleViews)};`
    : ''
}
const WINDOWS: &[WindowFeatures] = &[${windows}
];

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
${registerDevicePlugins(plugins, true)}    let builder = builder.plugin(tauri_plugin_urivf_platform::init(
            Identity {
                backend_version: ${JSON.stringify(identity.backendVersion)},
                source_id: ${JSON.stringify(identity.sourceId)},
                kind: BackendKind::Native,
            },
            |_registry| { ${registrationBody(project)} },
            WINDOWS,
            ${frontendBuildId ? 'Some(' + JSON.stringify(frontendBuildId) + ')' : 'None'},
        ))
${clipboard ? '        .plugin(tauri_plugin_clipboard_manager::init())' : ''};
${registerDevicePlugins(plugins, false)}${external}${
    androidIsolation
      ? `    #[cfg(target_os = "android")]
    let builder = builder.setup(|app| {
        for config in &app.config().app.windows {
            tauri::WebviewWindowBuilder::from_config(app, config)?
                .on_web_resource_request(|_, response| {
                    response.headers_mut().insert("document-isolation-policy",
                        tauri::http::HeaderValue::from_static("isolate-and-require-corp"));
                })
                .build()?;
        }
        Ok(())
    });
`
      : ''
  }${
    retainedWindows.length
      ? `    #[cfg(windows)]
    let builder = builder.setup(|app| {
${
  nativeViews.length
    ? `        #[cfg(target_arch = "x86_64")]
        let native_layout = Some(windows_viewport::NativeViewResize {
            layout: windows_platform_views::layout_retained_views,
            can_align: windows_platform_views::can_align_retained_views,
        });
        #[cfg(not(target_arch = "x86_64"))]
        let native_layout = None;
`
    : '        let native_layout = None;\n'
}
        windows_viewport::create(app, &${JSON.stringify(retainedWindows)}, native_layout)
    });
`
      : ''
  }${
    nativeViews.length
      ? `    #[cfg(all(windows, target_arch = "x86_64"))]
    let builder = windows_platform_views::register(builder, WINDOWS_PLATFORM_VIEWS);
`
      : ''
  }${
    androidViews.length
      ? `    #[cfg(target_os = "android")]
    let builder = android_platform_views::register(builder, ANDROID_PLATFORM_VIEWS);
`
      : ''
  }${
    linuxViews.length
      ? `    #[cfg(target_os = "linux")]
    let builder = linux_platform_views::register(builder, LINUX_PLATFORM_VIEWS);
`
      : ''
  }${
    appleViews.length
      ? `    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let builder = apple_platform_views::register(builder, APPLE_PLATFORM_VIEWS);
`
      : ''
  }    builder.run(tauri::tauri_build_context!())
        .expect("could not run Urivf Tauri");
}
`;
}

function writeJson(directory, file, value) {
  return sourceFile(directory, file, JSON.stringify(value, null, 2) + '\n');
}

function iconFiles(app, directory, native, v5) {
  const folder = path.join(app, v5 ? 'assets' : 'platform', 'icons');
  for (const file of native.bundle.icon) {
    const custom = path.join(folder, path.basename(file));
    const original = localFile(template, file);
    const bytes = fs.existsSync(custom)
      ? fs.readFileSync(localFile(folder, path.basename(file)))
      : fs.readFileSync(original);
    sourceFile(directory, file, bytes);
  }
}

// A platform's own connect-src replaces the template's. Keep the layout bridge reachable.
const bridgeSources = 'urivf: http://urivf.localhost https://urivf.localhost';
function allowLayoutBridge(csp) {
  if (typeof csp === 'string')
    return csp.includes('urivf.localhost')
      ? csp
      : csp.replace(/((?:^|;)\s*connect-src\b[^;]*)/, '$1 ' + bridgeSources);
  const sources = csp?.['connect-src'];
  if (sources === undefined || String(sources).includes('urivf.localhost')) return csp;
  return {
    ...csp,
    'connect-src': Array.isArray(sources)
      ? [...sources, ...bridgeSources.split(' ')]
      : sources + ' ' + bridgeSources,
  };
}

function platformConfig(app, directory, platform, v5) {
  const name = 'tauri.' + platform + '.conf.json';
  const override = path
    .join(v5 ? '' : 'platform', platform, 'tauri.conf.json')
    .replaceAll('\\', '/');
  const exists = fs.existsSync(path.join(app, override));
  if (!exists && (!v5 || !fs.existsSync(path.join(app, platform)))) {
    const file = path.join(directory, name);
    if (fs.existsSync(file)) fs.unlinkSync(localFile(directory, name));
    return {};
  }
  const custom = exists ? readJson(localFile(app, override)) : {};
  if (
    Object.keys(custom).some((key) => !allowedPlatformKeys.has(key)) ||
    Object.keys(custom.app ?? {}).some((key) => key !== 'security') ||
    Object.keys(custom.app?.security ?? {}).some((key) => key !== 'csp' && key !== 'devCsp')
  )
    throw new Error(override + ' accepts bundle settings and app.security.csp/devCsp');
  for (const key of ['csp', 'devCsp'])
    if (custom.app?.security?.[key])
      custom.app.security[key] = allowLayoutBridge(custom.app.security[key]);
  if (v5) {
    const root = path.join(app, platform);
    const file = (value) => {
      const resolved = path.resolve(root, value);
      const relative = relativeFile(path.relative(app, resolved).replaceAll('\\', '/'));
      if (relative.startsWith('.urivf/'))
        throw Error('Bundle resource references generated output: ' + value);
      return resolved.replaceAll('\\', '/');
    };
    const bundle = (custom.bundle ??= {});
    const mapFiles = (object, keys) => {
      for (const key of keys)
        if (typeof object?.[key] === 'string') object[key] = file(object[key]);
    };
    mapFiles(bundle, ['licenseFile']);
    if (bundle.externalBin) bundle.externalBin = bundle.externalBin.map(file);
    if (bundle.icon) bundle.icon = bundle.icon.map(file);
    if (Array.isArray(bundle.resources))
      bundle.resources = Object.fromEntries(
        bundle.resources.map((src) => [file(src), src.includes('*') ? '' : src]),
      );
    else if (bundle.resources)
      bundle.resources = Object.fromEntries(
        Object.entries(bundle.resources).map(([src, dest]) => [file(src), dest]),
      );
    mapFiles(bundle.windows?.nsis, [
      'template',
      'installerIcon',
      'uninstallerIcon',
      'headerImage',
      'sidebarImage',
      'uninstallerHeaderImage',
      'installerHooks',
    ]);
    mapFiles(bundle.windows?.wix, ['template', 'bannerPath', 'dialogImagePath']);
    if (bundle.windows?.wix?.fragmentPaths)
      bundle.windows.wix.fragmentPaths = bundle.windows.wix.fragmentPaths.map(file);
    if (bundle.windows?.nsis?.customLanguageFiles)
      for (const key of Object.keys(bundle.windows.nsis.customLanguageFiles))
        bundle.windows.nsis.customLanguageFiles[key] = file(
          bundle.windows.nsis.customLanguageFiles[key],
        );
    for (const kind of ['deb', 'rpm', 'appimage']) {
      const linux = bundle.linux?.[kind];
      mapFiles(linux, [
        'desktopTemplate',
        'preInstallScript',
        'postInstallScript',
        'preRemoveScript',
        'postRemoveScript',
      ]);
      if (linux?.files)
        for (const key of Object.keys(linux.files)) linux.files[key] = file(linux.files[key]);
    }
    if (platform === 'linux' && fs.existsSync(path.join(root, 'app.desktop'))) {
      bundle.linux ??= {};
      (bundle.linux.deb ??= {}).desktopTemplate ??= file('app.desktop');
    }
    if (platform === 'macos') {
      const mac = (bundle.macOS ??= {});
      for (const [key, local] of [
        ['infoPlist', 'Info.plist'],
        ['entitlements', 'App.entitlements'],
      ])
        if (!mac[key] && fs.existsSync(path.join(root, local))) mac[key] = local;
      mapFiles(mac, ['infoPlist', 'entitlements']);
      // codesign embeds entitlements in the app signature, including for local builds.
      if (mac.entitlements && !process.env.APPLE_SIGNING_IDENTITY) mac.signingIdentity ??= '-';
      mapFiles(mac.dmg, ['background']);
      if (mac.files)
        for (const key of Object.keys(mac.files)) mac.files[key] = file(mac.files[key]);
      if (mac.frameworks)
        mac.frameworks = mac.frameworks.map((name) =>
          name.includes('/') || fs.existsSync(path.join(root, name)) ? file(name) : name,
        );
    }
  }
  writeJson(directory, name, custom);
  return custom;
}

export function generateTauriHost(value, project, platform, frontendBuildId) {
  const { app, config, version } = value;
  const directory = ensureDirectory(hostPath(app));
  const base = readJson(localFile(template, 'tauri.conf.json'));
  const tauri = config.targets.native;
  const display = config.displayName ?? config.name;
  const androidIsolation =
    platform === 'android' && config.crossOriginIsolated && tauri.androidCrossOriginIsolated;
  const features = windowFeatures(value, base, platform, androidIsolation);
  const allFeatures = windowFeatures(value, base, 'windows', false);
  const windowsViews =
    platform === 'windows' &&
    features.some(({ windowsPlatformViews }) => windowsPlatformViews.length);
  const androidViews =
    platform === 'android' && features.some(({ androidPlatformViews }) => androidPlatformViews);
  const linuxViews =
    platform === 'linux' && features.some(({ linuxPlatformViews }) => linuxPlatformViews);
  const appleViews =
    applePlatforms.includes(platform) &&
    features.some(({ applePlatformViews }) => applePlatformViews);
  const external = project.crates.filter((crate) => crate.plugin);
  const pluginNames = new Set([
    'core',
    'urivf-platform',
    'clipboard-manager',
    'haptics',
    ...devicePlugins.map(({ name }) => name),
  ]);
  const permissions = new Map();
  for (const { plugin } of external) {
    if (pluginNames.has(plugin.name))
      throw new Error('Duplicate or reserved Tauri plugin: ' + plugin.name);
    pluginNames.add(plugin.name);
    for (const permission of plugin.permissions) permissions.set(permission, plugin.platforms);
  }
  for (const { window, pluginPermissions } of allFeatures)
    for (const permission of pluginPermissions)
      if (!permissions.has(permission))
        throw new Error(`Unknown Tauri plugin permission for ${window.label}: ${permission}`);
  const plugins = configuredDevicePlugins(features, tauriDependencies.haptics, external);
  const deviceServices = new Set(features.flatMap((window) => window.deviceServices));
  const capabilities = [];
  for (const {
    window,
    clipboard,
    haptics,
    androidBack,
    systemChrome,
    deviceServices: windowDevices,
    safeArea,
    windowTitle,
    windowAcrylic,
    windowsFallbackFont,
    systemFontFallback,
    windowsPlatformViews,
    androidPlatformViews,
    linuxPlatformViews,
    applePlatformViews,
    commands,
    pluginPermissions,
    desktopWindow,
  } of features) {
    function capability(feature, permissions, platforms) {
      const identifier = 'urivf-' + feature + '-' + window.label;
      writeJson(directory, 'capabilities/' + identifier + '.json', {
        identifier,
        webviews: [window.label],
        ...(platforms ? { platforms } : {}),
        permissions,
      });
      capabilities.push(identifier);
    }
    capability('window', [
      ...basePermissions,
      plugin + 'preferred-locales',
      ...(commands?.length === 0 ? [] : [plugin + 'invoke']),
      ...(windowTitle ? ['core:window:allow-set-title'] : []),
      ...(clipboard?.read ? ['clipboard-manager:allow-read-text'] : []),
      ...(clipboard?.write ? ['clipboard-manager:allow-write-text'] : []),
    ]);
    const grants = pluginPermissions.filter((permission) =>
      permissions.get(permission).includes(platform),
    );
    if (grants.length) capability('feature-plugin', grants);
    if (['android', 'ios', 'macos'].includes(platform))
      capability(
        'text-selection',
        [plugin + 'text-selection'],
        [platform === 'ios' ? 'iOS' : platform === 'macos' ? 'macOS' : 'android'],
      );
    if (safeArea)
      capability(
        'safe-area',
        [plugin + 'watch-safe-area', plugin + 'unwatch-safe-area'],
        ['android'],
      );
    if (haptics) capability('haptics', hapticsPermissions, ['android', 'iOS']);
    if (androidBack) capability('android-back', backPermissions, ['android']);
    if (systemChrome) capability('system-chrome', [plugin + 'system-chrome'], ['android', 'iOS']);
    if (windowAcrylic)
      capability(
        'window-acrylic',
        [plugin + 'set-window-acrylic'],
        [platform === 'macos' ? 'macOS' : 'windows'],
      );
    if (windowsFallbackFont)
      capability('system-font', [plugin + 'read-windows-fallback-font'], ['windows']);
    if (systemFontFallback)
      capability(
        'system-font',
        [plugin + 'read-system-fallback-font'],
        ['android', 'iOS', 'macOS', 'linux'],
      );
    if (desktopWindow)
      capability(
        'desktop-window',
        ['watch-desktop-window', 'unwatch-desktop-window', 'desktop-window'].map(
          (name) => plugin + name,
        ),
        ['windows', 'macOS', 'linux'],
      );
    if (platform === 'windows' && windowsPlatformViews.length)
      capability(
        'native-platform-views',
        windowsViewCommands.map((command) => 'allow-' + command.replaceAll('_', '-')),
        ['windows'],
      );
    if (platform === 'android' && androidPlatformViews)
      capability(
        'native-platform-views',
        [
          ...androidViewCommands.map((command) => 'allow-' + command.replaceAll('_', '-')),
          'core:event:allow-listen',
          'core:event:allow-unlisten',
        ],
        ['android'],
      );
    if (platform === 'linux' && linuxPlatformViews)
      capability(
        'native-platform-views',
        linuxViewCommands.map((command) => 'allow-' + command.replaceAll('_', '-')),
        ['linux'],
      );
    if (applePlatforms.includes(platform) && applePlatformViews)
      capability(
        'native-platform-views',
        appleViewCommands.map((command) => 'allow-' + command.replaceAll('_', '-')),
        [platform === 'ios' ? 'iOS' : 'macOS'],
      );
    capability('scroll-edge-effects', [plugin + 'scroll-edge-effects'], ['iOS']);
    for (const device of windowDevices) {
      const label = device.replace(/[A-Z]/g, (character) => '-' + character.toLowerCase());
      for (const { suffix = '', permissions, platforms } of deviceCapabilities[device] ?? [])
        capability('device-' + label + suffix, permissions, platforms);
    }
  }
  for (const entry of fs.readdirSync(path.join(directory, 'capabilities'))) {
    if (!capabilities.includes(entry.replace(/\.json$/, '')))
      fs.unlinkSync(localFile(directory, 'capabilities/' + entry));
  }
  const deviceLinks = deviceServices.has('deepLinks')
    ? deepLinkPluginConfig(tauri.deepLinks)
    : undefined;
  const androidBackendConfig = {
    ...(androidIsolation ? { androidCrossOriginIsolated: true } : {}),
    ...(platform === 'android' && tauri.androidWebViewHaptics !== undefined
      ? { androidWebViewHaptics: tauri.androidWebViewHaptics }
      : {}),
  };
  const hasAndroidConfig = Object.keys(androidBackendConfig).length > 0;
  const fontOrigins = tauri.webFontOrigins?.join(' ');
  const allowWebFonts = (csp) => ({
    ...csp,
    'style-src': `${csp['style-src']} ${fontOrigins}`,
    'font-src': `'self' ${fontOrigins}`,
    'connect-src': `${csp['connect-src']} ${fontOrigins}`,
  });
  const native = {
    ...base,
    productName: tauri.productName ?? (display.replace(/[<>:"/\\|?*]/g, ' ').trim() || config.name),
    identifier: tauri.identifier,
    version,
    ...(deviceLinks || hasAndroidConfig
      ? {
          plugins: {
            ...base.plugins,
            ...(deviceLinks ? { 'deep-link': deviceLinks } : {}),
            ...(hasAndroidConfig ? { 'urivf-platform': androidBackendConfig } : {}),
          },
        }
      : {}),
    app: {
      ...base.app,
      windows: features.map(({ window }) => window),
      security: {
        ...base.app.security,
        capabilities,
        ...(fontOrigins
          ? {
              csp: allowWebFonts(base.app.security.csp),
              devCsp: allowWebFonts(base.app.security.devCsp),
            }
          : {}),
        ...(config.crossOriginIsolated
          ? { headers: { ...base.app.security.headers, ...crossOriginIsolationHeaders } }
          : {}),
      },
    },
  };
  writeJson(directory, 'tauri.conf.json', native);
  let custom;
  for (const os of config.platforms ? [platform] : platforms) {
    const result = platformConfig(app, directory, os, !!config.platforms);
    if (os === platform) custom = result;
  }
  iconFiles(app, directory, native, !!config.platforms);
  for (const file of [
    'src/main.rs',
    'run-tauri.mjs',
    ...(windowsViews ? ['windows-platform-views.manifest'] : []),
  ])
    sourceFile(directory, file, fs.readFileSync(localFile(template, file)));
  const build = fs.readFileSync(localFile(template, 'build.rs'), 'utf8');
  const viewCommands =
    {
      windows: windowsViews && windowsViewCommands,
      android: androidViews && androidViewCommands,
      linux: linuxViews && linuxViewCommands,
      ios: appleViews && appleViewCommands,
      macos: appleViews && appleViewCommands,
    }[platform] || [];
  const windowManifest = windowsViews
    ? '.windows_attributes(tauri_build::WindowsAttributes::new().app_manifest(include_str!("windows-platform-views.manifest")))'
    : '';
  const commandManifest = viewCommands.length
    ? `.app_manifest(tauri_build::AppManifest::new().commands(&${JSON.stringify(viewCommands)}))`
    : '';
  sourceFile(
    directory,
    'build.rs',
    build.replace('Attributes::new()', 'Attributes::new()' + windowManifest + commandManifest),
  );
  sourceFile(
    directory,
    'Cargo.toml',
    cargoManifest(
      value,
      directory,
      project,
      allFeatures,
      configuredDevicePlugins(allFeatures, tauriDependencies.haptics, external),
    ),
  );
  sourceFile(
    directory,
    'src/lib.rs',
    nativeSource(project, features, frontendBuildId, plugins, platform, androidIsolation),
  );
  if (!config.platforms) writeDeviceIosInfo(directory, deviceServices, tauri.deviceUsage, platform);
  return {
    directory,
    appProject:
      config.platforms && (platform === 'ios' || platform === 'android')
        ? path.join(app, platform)
        : undefined,
    windowsPlatformViews: windowsViews,
    androidPlatformViews: androidViews,
    linuxPlatformViews: linuxViews,
    applePlatformViews: appleViews,
    deviceServices,
    androidLinks: deviceLinks?.mobile,
    identifier: native.identifier,
    productName: native.productName,
    build: native.build,
    security: { ...native.app.security, ...custom?.app?.security },
  };
}

/** Apply app-owned inputs after Tauri initializes the project. */
export function applyMobileInputs(app, host, platform, marker, desired, previous = {}) {
  const project = mobileDirectory(host, platform);
  const source = path.join(app, 'platform', platform, 'project');
  const overlays = new Map();
  let androidOverlay;
  if (fs.existsSync(source)) {
    ownedDirectory(source);
    for (const file of rustInputFiles(source)) {
      const name = relativeFile(path.relative(source, file).replaceAll('\\', '/'));
      overlays.set(name, fs.readFileSync(file));
    }
  }
  const originals = new Map(Object.entries(previous.originals ?? {}));
  for (const name of overlays.keys()) {
    if (originals.has(name)) continue;
    const generated = path.join(project, name);
    originals.set(
      name,
      fs.existsSync(generated)
        ? fs.readFileSync(localFile(project, name)).toString('base64')
        : null,
    );
  }
  // Record the original contents before touching the generated files. A later
  // invocation can finish any application or deletion that was interrupted.
  writeBuildState(marker, { ...desired, originals: Object.fromEntries(originals) });
  for (const [name, original] of originals) {
    relativeFile(name);
    const bytes = overlays.get(name);
    if (platform === 'android' && name === androidManifest && bytes)
      androidOverlay = bytes.toString('utf8');
    else if (bytes) sourceFile(project, name, bytes);
    else if (original !== null) sourceFile(project, name, Buffer.from(original, 'base64'));
    else if (fs.existsSync(path.join(project, name))) fs.unlinkSync(localFile(project, name));
    if (!bytes) originals.delete(name);
  }
  if (platform === 'android') writeDeviceAndroidLinks(project, host.androidLinks, androidOverlay);
  if (platform === 'ios') writeDeviceIosEntitlements(project, host.deviceServices.has('nfc'));
  writeBuildState(marker, { ...desired, originals: Object.fromEntries(originals) });
}

export function mobileInputsId(app, platform) {
  const source = path.join(app, 'platform', platform);
  return backendHash(
    fs.existsSync(source)
      ? rustInputFiles(source).map((file) => [
          path.relative(source, file).replaceAll('\\', '/'),
          sha256(file),
        ])
      : [],
  );
}

export function configureMobileCallback(host, platform) {
  const project = mobileDirectory(host, platform);
  if (platform === 'android') {
    const task = rustInputFiles(path.join(project, 'buildSrc')).find(
      (file) => path.basename(file) === 'BuildTask.kt',
    );
    if (!task) throw new Error('Tauri Android Gradle callback is missing');
    const previous = fs.readFileSync(task, 'utf8');
    const updated = previous
      .replace('"""npx"""', '"""node"""')
      .replace(
        'listOf("tauri", "android", "android-studio-script")',
        'listOf("run-tauri.mjs", "android", "android-studio-script")',
      );
    if (!updated.includes('"""node"""') || !updated.includes('"run-tauri.mjs"'))
      throw new Error('Tauri Android Gradle callback differs from the pinned template');
    sourceFile(path.dirname(task), path.basename(task), updated);
    const moduleFile = localFile(project, 'app/build.gradle.kts');
    const module = fs.readFileSync(moduleFile, 'utf8');
    if (!module.includes('URIVF_LOCAL_RELEASE_APK')) {
      sourceFile(
        path.dirname(moduleFile),
        path.basename(moduleFile),
        module +
          `
android {
    if (providers.environmentVariable("URIVF_LOCAL_RELEASE_APK").orNull == "1" &&
        buildTypes.getByName("release").signingConfig == null && defaultConfig.signingConfig == null &&
        productFlavors.none { it.signingConfig != null }) {
        buildTypes.getByName("release").signingConfig = signingConfigs.getByName("debug")
    }
}
`,
      );
    }
    return;
  }
  const xcode = fs.readdirSync(project).find((name) => name.endsWith('.xcodeproj'));
  const callbacks = [
    ['project.yml', 'node "$SRCROOT/../../run-tauri.mjs" ios xcode-script'],
    [xcode + '/project.pbxproj', 'node \\"$SRCROOT/../../run-tauri.mjs\\" ios xcode-script'],
  ];
  for (const [file, script] of callbacks) {
    const updated = fs
      .readFileSync(localFile(project, file), 'utf8')
      .replaceAll('npx tauri ios xcode-script', script);
    if (!updated.includes(script))
      throw new Error('Tauri Xcode callback differs from the pinned template: ' + file);
    sourceFile(project, file, updated);
  }
}
