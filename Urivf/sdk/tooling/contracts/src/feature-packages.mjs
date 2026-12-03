// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { localFile } from './node-files.mjs';

export const foregroundName = '@urivf/skia-foreground';

export function featureNames(config, route) {
  const names = new Set(config.packages ?? []);
  const supports = (os) => !config.platforms || config.platforms.includes(os);
  if (
    route !== 'web' &&
    config.targets.native?.windows?.some(
      (w) =>
        (supports('windows') && w.windowsPlatformViews?.length) ||
        (supports('android') && w.androidPlatformViews) ||
        (supports('linux') && w.linuxPlatformViews) ||
        ((supports('ios') || supports('macos')) && w.applePlatformViews),
    )
  )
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

function implementation(value, name) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key !== 'adapter' && key !== 'crate') ||
    (!value.adapter && !value.crate)
  )
    throw new Error('Invalid feature implementation for ' + name);
  return value;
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
      ...(target !== undefined && implementation(target, name)),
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
    return [{ name, directory, adapter, crate }];
  });
}
