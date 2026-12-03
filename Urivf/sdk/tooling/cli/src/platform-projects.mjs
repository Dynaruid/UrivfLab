// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { appPlatforms } from '@urivf/sdk/runtime/config';
import { backendHash } from '@urivf/tooling-contracts/backend-supply';
import { localFile, relativeFile, sha256 } from '@urivf/tooling-contracts/node-files';
import { isTemplateInput } from './template-inputs.mjs';

const templates = path.resolve(import.meta.dirname, '../templates');
export const appTemplate = () =>
  JSON.parse(fs.readFileSync(path.join(templates, 'urivf-app/package.json.template'), 'utf8'));
export function selectPlatforms(selection, target) {
  if (selection !== undefined && target !== undefined)
    throw Error('Use either --platforms or --target');
  if (selection === undefined) {
    if (target === 'web') return ['web'];
    if (!target || target === 'both') return [...appPlatforms];
    if (appPlatforms.includes(target)) return appPlatforms.filter((os) => os !== 'web');
  }
  if (
    !Array.isArray(selection) ||
    !selection.length ||
    selection.some((os) => !appPlatforms.includes(os)) ||
    new Set(selection).size !== selection.length
  )
    throw Error('--platforms requires distinct names from ' + appPlatforms.join(','));
  return [...selection];
}

const escapeXml = (text) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export function platformFiles(os, manifest) {
  const files = new Map();
  if (os === 'web') {
    for (const icon of manifest.urivf.targets.web?.pwa?.icons ?? []) {
      if (/^\.\/web\/icons\/icon-(?:192|512)\.png$/.test(icon.src))
        files.set(
          icon.src.slice(2),
          fs.readFileSync(path.join(templates, 'urivf-app/assets/pwa', path.basename(icon.src))),
        );
    }
    files.set('web/index.html', fs.readFileSync(path.join(templates, 'urivf-app/index.html')));
  } else if (os !== 'android' && os !== 'ios') {
    files.set(os + '/tauri.conf.json', Buffer.from('{}\n'));
  } else {
    const id = manifest.urivf.targets.native.identifier;
    const values = {
      __IDENTIFIER__: id,
      __KOTLIN_PACKAGE__: id
        .split('.')
        .map((part) => String.fromCharCode(96) + part + String.fromCharCode(96))
        .join('.'),
      __PACKAGE_DIR__: id.replaceAll('.', '/'),
      __DISPLAY_XML__: escapeXml(manifest.urivf.displayName ?? manifest.urivf.name),
      __VERSION__: manifest.version,
    };
    const substitute = (text) =>
      text.replace(
        /__(?:IDENTIFIER|KOTLIN_PACKAGE|PACKAGE_DIR|DISPLAY_XML|VERSION)__/g,
        (key) => values[key],
      );
    const source = path.join(templates, 'platforms', os);
    for (const relative of projectFiles(source, (file) => !isTemplateInput(file))) {
      const bytes = fs.readFileSync(path.join(source, relative));
      const name = os + '/' + substitute(relative).replace(/gitignore\.template$/, '.gitignore');
      files.set(
        name,
        /\.(?:jar|png)$/.test(relative) ? bytes : Buffer.from(substitute(bytes.toString('utf8'))),
      );
    }
  }
  return files;
}

export function projectFiles(root, skip = () => false) {
  const files = [];
  function visit(dir, prefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (skip(name)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(file, name + '/');
      else if (entry.isFile()) files.push(name);
      else throw Error('Expected an ordinary project input: ' + file);
    }
  }
  if (fs.existsSync(root)) visit(root, '');
  return files.sort();
}

export const generatedPlatformFile = (name) =>
  name
    .split('/')
    .some((part) =>
      ['.git', '.gradle', '.kotlin', '.idea', '.cxx', 'DerivedData', 'xcuserdata'].includes(part),
    ) ||
  /^(?:android\/)?(?:app\/|buildSrc\/)?build(?:\/|$)|^(?:android\/)?local\.properties$/.test(name);

export function packagingInputs(app, platform) {
  const files = new Set();
  const add = (folder) => {
    for (const name of projectFiles(path.join(app, folder), generatedPlatformFile))
      files.add(folder + '/' + name);
  };
  add(platform);
  add('assets/icons');
  // A bundle can refer to another app directory using ../ in its OS configuration.
  const config = path.join(app, platform, 'tauri.conf.json');
  function visit(value) {
    if (typeof value === 'string' && value.split('/').includes('..')) {
      const pattern = relativeFile(
        path.relative(app, path.resolve(app, platform, value)).replaceAll('\\', '/'),
      );
      for (const entry of fs.globSync(pattern, { cwd: app })) {
        const name = entry.replaceAll('\\', '/');
        if (fs.statSync(localFile(app, name)).isDirectory()) add(name);
        else files.add(name);
      }
    } else if (value && typeof value === 'object') {
      for (const [key, field] of Object.entries(value)) {
        visit(key);
        visit(field);
      }
    }
  }
  if (fs.existsSync(config)) visit(JSON.parse(fs.readFileSync(config, 'utf8')).bundle);
  return backendHash([...files].sort().map((name) => [name, sha256(localFile(app, name))]));
}
