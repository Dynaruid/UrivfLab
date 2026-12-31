// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { localFile } from './node-files.mjs';
import { suppliedRenderers } from './web-runtime.mjs';

export const foregroundName = '@urivf/skia-foreground';

/** The operating systems on which a window of the app places OS controls under its canvas. */
export function platformViewSystems(config) {
  const supports = (os) => !config.platforms || config.platforms.includes(os);
  const windows = config.targets.native?.windows ?? [];
  const uses = (test) => windows.some(test);
  return [
    supports('windows') && uses((w) => w.windowsPlatformViews?.length) && 'windows',
    supports('android') && uses((w) => w.androidPlatformViews) && 'android',
    supports('linux') && uses((w) => w.linuxPlatformViews) && 'linux',
    supports('macos') && uses((w) => w.applePlatformViews) && 'macos',
    supports('ios') && uses((w) => w.applePlatformViews) && 'ios',
  ].filter(Boolean);
}

/**
 * Whether a build of the app may link Skia. One that lists Ganesh or Graphite ships Skia
 * already; one that lists only palettev profiles must not.
 */
function suppliesSkia(config) {
  const { ganesh, graphite } = suppliedRenderers(config);
  return ganesh || graphite;
}

/**
 * Why a native build of the app has no foreground to draw over its OS controls, or undefined.
 * That foreground is drawn natively by `@urivf/skia-foreground`, which links Skia, and no
 * platform draws it with palettev yet, so an app of palettev alone cannot place OS controls.
 */
export function nativeForegroundRefusal(config) {
  const systems = platformViewSystems(config);
  if (!systems.length || suppliesSkia(config)) return;
  return (
    'urivf.renderProfiles lists only palettev profiles, and a window places OS controls on ' +
    systems.join(', ') +
    '. The foreground over OS controls is drawn by ' +
    foregroundName +
    ', which links Skia, and no platform draws it with palettev yet. Add ganesh-webgl2 or ' +
    'graphite-webgpu to urivf.renderProfiles, or remove windowsPlatformViews, androidPlatformViews, ' +
    'linuxPlatformViews and applePlatformViews.'
  );
}

export function featureNames(config, route) {
  const names = new Set(config.packages ?? []);
  // A palettev-only app gets no Skia foreground; its native build reports why instead.
  if (route !== 'web' && platformViewSystems(config).length && suppliesSkia(config))
    names.add(foregroundName);
  return [...names];
}

function entry(directory, relative) {
  if (typeof relative !== 'string' || !relative.startsWith('./'))
    throw new Error('Feature entry must be a package-relative path: ' + relative);
  const file = localFile(directory, relative.slice(2));
  if (!fs.statSync(file).isFile()) throw new Error('Expected a package file: ' + file);
  return file;
}

const nativePlatforms = ['windows', 'linux', 'macos', 'android', 'ios'];

function implementation(value, name, native = false) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => key !== 'adapter' && key !== 'crate' && (key !== 'plugin' || !native),
    ) ||
    (!value.adapter && !value.crate)
  )
    throw new Error('Invalid feature implementation for ' + name);
  return value;
}

function nativePlugin(plugin, crate, name) {
  if (plugin === undefined) return;
  if (
    !plugin ||
    crate?.kind !== 'library' ||
    Object.keys(plugin).some(
      (key) => !['name', 'platforms', 'permissions', 'uses'].includes(key),
    ) ||
    typeof plugin.name !== 'string' ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(plugin.name) ||
    !Array.isArray(plugin.platforms) ||
    !plugin.platforms.length ||
    new Set(plugin.platforms).size !== plugin.platforms.length ||
    plugin.platforms.some((platform) => !nativePlatforms.includes(platform)) ||
    !Array.isArray(plugin.permissions) ||
    new Set(plugin.permissions).size !== plugin.permissions.length ||
    plugin.permissions.some(
      (permission) =>
        typeof permission !== 'string' ||
        !permission.startsWith(plugin.name + ':') ||
        !/^allow-[a-z][a-z0-9-]*$/.test(permission.slice(plugin.name.length + 1)),
    ) ||
    (plugin.uses !== undefined &&
      (!Array.isArray(plugin.uses) ||
        new Set(plugin.uses).size !== plugin.uses.length ||
        plugin.uses.some((service) => service !== 'dialog')))
  )
    throw new Error('Invalid native Tauri plugin for ' + name);
  return plugin;
}

export function readFeatures({ app, config }, route) {
  return featureNames(config, route).flatMap((name) => {
    const directory = localFile(app, 'node_modules/' + name);
    const manifest = JSON.parse(fs.readFileSync(localFile(directory, 'package.json'), 'utf8'));
    const { shared, targets = {} } = manifest.urivf ?? {};
    if (
      manifest.name !== name ||
      manifest.urivf?.schema !== 'urivf.package/v1' ||
      !targets ||
      typeof targets !== 'object' ||
      Array.isArray(targets) ||
      Object.keys(targets).some((k) => !['web', 'native'].includes(k))
    )
      throw new Error('Invalid urivf.package/v1 manifest for ' + name);
    const target = targets[route];
    if (shared === undefined && target === undefined) {
      // TypeScript libraries expose their frontend modules through standard npm exports.
      const api = manifest.exports;
      if (
        (typeof api === 'string' && api.length) ||
        (api && typeof api === 'object' && Object.keys(api).length)
      )
        return [{ name, directory }];
      if (Object.keys(targets).length) return [];
      throw new Error('A frontend package requires npm exports: ' + name);
    }
    const selected = {
      ...(shared !== undefined && implementation(shared, name)),
      ...(target !== undefined && implementation(target, name, route === 'native')),
    };
    const adapter = selected.adapter === undefined ? undefined : entry(directory, selected.adapter);
    const declaration = selected.crate;
    let crate;
    if (declaration !== undefined) {
      if (
        !declaration ||
        !(
          declaration.kind === 'registry' ||
          (route === 'native' && declaration.kind === 'library')
        ) ||
        typeof declaration.manifest !== 'string' ||
        !declaration.manifest.endsWith('/Cargo.toml')
      )
        throw new Error('Invalid ' + route + ' crate for ' + name);
      crate = {
        kind: declaration.kind,
        directory: path.dirname(entry(directory, declaration.manifest)),
      };
    }
    const plugin = nativePlugin(selected.plugin, crate, name);
    return [{ name, directory, adapter, crate, plugin }];
  });
}
