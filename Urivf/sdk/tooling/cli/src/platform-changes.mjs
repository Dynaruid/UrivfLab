// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { defineConfig } from '@urivf/sdk/runtime/config';
import { localFile, relativeFile } from '@urivf/tooling-contracts/node-files';
import {
  appTemplate,
  generatedPlatformFile,
  platformFiles,
  projectFiles,
  selectPlatforms,
} from './platform-projects.mjs';
import {
  ensureDirectory,
  ownedDirectory,
  removeDirectory,
  withPublicationLock,
} from './publication.mjs';
import { supplyRunner } from './supply-runner.mjs';
import { featureNames, foregroundName } from '@urivf/tooling-contracts/feature-packages';

const legacyAndroid = JSON.parse(
  fs.readFileSync(new URL('../templates/platforms/v4-android.json', import.meta.url), 'utf8'),
);
const bytes = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const hash = (value) => (value == null ? null : createHash('sha256').update(value).digest('hex'));
const read = (app, name) => {
  if (!fs.existsSync(path.join(app, name))) return null;
  return fs.readFileSync(localFile(app, name));
};
const journalName = '.urivf/platform-change';

function recover(app, dry) {
  const journal = path.join(app, journalName);
  if (!fs.existsSync(journal)) return;
  ownedDirectory(journal);
  const records = read(journal, 'changes.json');
  if (dry) throw Error('Interrupted platform edit. Rerun without --dry-run to recover it.');
  if (records && !fs.existsSync(path.join(journal, 'committed'))) {
    const changes = JSON.parse(records);
    const edited = [];
    for (const { name, before, after } of changes.reverse()) {
      const actual = hash(read(app, relativeFile(name)));
      if (actual === before) continue;
      if (actual !== after) {
        edited.push(name);
        continue;
      }
      if (before === null) fs.unlinkSync(localFile(app, name));
      else publishFile(app, name, read(journal, 'before/' + name), journal);
    }
    if (edited.length) {
      removeDirectory(journal, path.dirname(journal));
      throw Error('Concurrent edits preserved during rollback: ' + edited.join(', '));
    }
  }
  removeDirectory(journal, path.dirname(journal));
}

function publishFile(app, name, data, stage) {
  const dest = path.join(app, relativeFile(name));
  if (data === null) {
    fs.unlinkSync(localFile(app, name));
    return;
  }
  ensureDirectory(path.dirname(dest));
  const tmp = path.join(stage, 'publishing');
  fs.writeFileSync(tmp, data);
  if (name.endsWith('/gradlew')) fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, dest);
}

function adaptGradle(content, conflicts, name) {
  const old = content.toString();
  const next = old
    .replace(/^\s*id\("rust"\)\s*$/m, '')
    .replace(/rust\s*\{\s*rootDirRel\s*=\s*"[.\\/]+";?\s*\}/, '')
    .replace(
      'file("tauri.properties")',
      'rootProject.file("../.urivf/mobile/android/app/tauri.properties")',
    )
    .replace(
      'apply(from = file("tauri.build.gradle.kts"))',
      'apply(from = rootProject.file("../node_modules/@urivf/cli/src/android.gradle"))',
    );
  if (!next.includes('@urivf/cli/src/android.gradle') || /\brust\s*\{/.test(next))
    conflicts.push(name);
  return Buffer.from(next);
}

function migratedHtml(original, conflicts) {
  let html = original.toString();
  if (
    /<base\b|<script\b(?![^>]*\bsrc\s*=)[^>]*>\s*[^<\s]|(?:srcset|style)\s*=|<style\b/i.test(html)
  ) {
    conflicts.push('index.html (review relative URLs before moving the page)');
    return original;
  }
  return Buffer.from(
    html.replace(
      /(\s(?:src|href|poster|action)\s*=\s*)(["'])([^"']*)\2/gi,
      (full, attr, quote, url) =>
        !url || /^(?:[a-z][\w+.-]*:|\/|#|\?)/i.test(url)
          ? full
          : attr + quote + '/' + url.replace(/^\.\//, '') + quote,
    ),
  );
}

function migrateBundleRefs(content, app, os) {
  const config = JSON.parse(content);
  const old = 'platform/' + os;
  const rewrite = (value) => {
    if (typeof value !== 'string' || !value.startsWith('icons/')) return value;
    return fs.existsSync(path.join(app, old, value)) ? value : '../assets/' + value;
  };
  const visit = (value) => {
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== 'object') return rewrite(value);
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [rewrite(key), visit(item)]),
    );
  };
  const next = visit(config);
  return JSON.stringify(config) === JSON.stringify(next) ? content : bytes(next);
}

function inspectGenerated(app, os, manifest, conflicts) {
  const folder = '.urivf/tauri/host/gen/' + (os === 'ios' ? 'apple' : 'android');
  const cache = path.join(app, folder);
  if (!fs.existsSync(cache)) return;
  if (os === 'ios') {
    const marker = read(app, '.urivf/tauri/host/gen/.urivf-ios.json');
    const baseline = marker && JSON.parse(marker).projectInputs;
    const files = projectFiles(
      cache,
      (file) => generatedPlatformFile(file) || /^(?:Externals|assets)\//.test(file),
    );
    for (const file of files) {
      const content = read(cache, file);
      const source = read(app, 'platform/ios/project/' + file);
      if (!content.equals(source ?? Buffer.alloc(0)) && hash(content) !== baseline?.[file])
        conflicts.push(folder + '/' + file);
    }
    return;
  }
  const baseline = legacyAndroid;
  const native = manifest.urivf.targets.native;
  const id = native.identifier,
    name = 'urivf-' + manifest.name.replace(/^@/, '').replace(/[^a-zA-Z0-9_-]+/g, '-') + '-host';
  const product = native.productName ?? manifest.urivf.displayName ?? manifest.urivf.name;
  const normalized = (text) =>
    text
      .replaceAll('\r\n', '\n')
      .replaceAll(id, '__ID__')
      .replaceAll(name.replaceAll('-', '_'), '__SNAKE__')
      .replaceAll(product, '__TITLE__');
  const generated = (file) =>
    generatedPlatformFile(file) ||
    file.startsWith('.tauri/') ||
    /^(?:app\/(?:tauri\.properties|tauri\.build\.gradle\.kts|proguard-tauri\.pro)|tauri\.settings\.gradle)$/.test(
      file,
    ) ||
    /\/generated\/(?:WryActivity|TauriActivity|RustWebViewClient|RustWebView|RustWebChromeClient|Rust|PermissionHelper|Logger|Ipc)\.kt$|\/generated\/proguard-wry\.pro$|^app\/src\/main\/(?:assets\/tauri.conf.json|jniLibs\/[^/]+\/liburivf_tauri_runtime\.so)$/.test(
      file,
    );
  for (const file of projectFiles(cache, generated)) {
    const raw = read(cache, file),
      original = read(app, 'platform/android/project/' + file);
    const key = file.replaceAll(id.replaceAll('.', '/'), '__ID_DIR__');
    const norm = (data) =>
      normalized(
        data
          .toString()
          .replace(
            /^[ \t]*<!-- DEEP LINK PLUGIN\. AUTO-GENERATED\. DO NOT REMOVE\. -->\r?\n[\s\S]*?^[ \t]*<!-- DEEP LINK PLUGIN\. AUTO-GENERATED\. DO NOT REMOVE\. -->\r?\n/gm,
            '',
          ),
      );
    if (
      original &&
      (raw.equals(original) || (file.endsWith('.xml') && norm(raw) === norm(original)))
    )
      continue;
    const fingerprint = hash(/\.(png|jar)$/.test(file) ? raw : Buffer.from(norm(raw)));
    if (baseline[key] !== fingerprint) conflicts.push(folder + '/' + file);
  }
}

export async function changePlatforms({
  app,
  operation,
  platform,
  platforms: requested,
  dryRun = false,
  packages,
}) {
  app = fs.realpathSync(app);
  return withPublicationLock(app, async () => {
    recover(app, dryRun);
    const before = read(app, 'package.json');
    const manifest = JSON.parse(before);
    const config = defineConfig(manifest.urivf);
    const migrate = operation === 'migrate';
    if (migrate && config.platforms)
      return { platforms: config.platforms, files: [], conflicts: [] };
    if (!migrate && !config.platforms)
      throw Error('Run urivf platform migrate before adding a platform');
    const selected = migrate
      ? selectPlatforms(
          requested ?? [
            ...(config.targets.web ? ['web'] : []),
            ...(config.targets.native ? selectPlatforms(undefined, 'android') : []),
          ],
        )
      : selectPlatforms([platform]);
    if (!migrate && config.platforms.includes(platform))
      return { platforms: config.platforms, files: [], conflicts: [] };
    const all = migrate ? selected : [...config.platforms, platform];
    const pending = new Map(),
      originals = new Map([['package.json', before]]),
      conflicts = [];
    const get = (name) => {
      if (!originals.has(name)) originals.set(name, read(app, name));
      return originals.get(name);
    };
    const set = (name, data, check = true) => {
      const old = get(name);
      if (old?.equals(data ?? Buffer.alloc(0)) && data !== null) return;
      if (check && old !== null) conflicts.push(name);
      pending.set(name, data);
    };
    const move = (from, to, transform) => {
      const original = get(from);
      set(to, transform ? transform(original) : original);
      set(from, null, false);
    };
    const defaults = appTemplate();
    const native = all.some((os) => os !== 'web');
    const web = all.includes('web');
    const u = manifest.urivf;
    if (migrate) {
      if ((native && !config.targets.native) || (web && !config.targets.web))
        throw Error(
          'Only select platforms declared by the v4 targets. Use platform add after migration.',
        );
      if (!web) delete u.targets.web;
      if (!native) delete u.targets.native;
    } else {
      if (web) u.targets.web ??= {};
      if (native)
        u.targets.native ??= {
          ...defaults.urivf.targets.native,
          identifier: 'dev.urivf.' + u.name.toLowerCase() + '.tauri',
        };
    }
    Object.assign(u, { schema: 'urivf.app/v5', platforms: all });
    for (const os of selected) {
      const files = platformFiles(os, manifest);
      if (migrate && ['android', 'ios'].includes(os))
        inspectGenerated(app, os, manifest, conflicts);
      if (migrate && os !== 'web') {
        const oldRoot = 'platform/' + os;
        for (const file of projectFiles(path.join(app, oldRoot))) {
          const dest = os + '/' + file.replace(/^project\//, '');
          const src = oldRoot + '/' + file;
          if (
            dest.endsWith('/dev/urivf/platformviews/PlatformViewsPlugin.kt') ||
            /\/(?:BuildTask|RustPlugin)\.kt$/.test(dest)
          ) {
            const fingerprint = hash(get(src).toString().replaceAll('\r\n', '\n'));
            if (fingerprint === legacyAndroid[file.replace(/^project\//, '')]) {
              set(src, null, false);
              continue;
            }
            conflicts.push(src + ' (custom SDK implementation)');
            continue;
          }
          files.delete(dest);
          if (file === 'project/settings.gradle' && os === 'android') {
            const settings = get(src).toString();
            const callback = platformFiles(os, manifest)
              .get('android/settings.gradle')
              .toString()
              .replace("include ':app'", '')
              .trim();
            const legacy = /apply from:\s*['"]tauri\.settings\.gradle['"]/;
            if (!legacy.test(settings)) conflicts.push(src + ' (review Gradle settings callback)');
            move(src, dest, () => Buffer.from(settings.replace(legacy, callback)));
          } else if (
            os === 'ios' &&
            /^project\/[^/]+_iOS\/(?:Info\.plist|[^/]+\.entitlements)$/.test(file)
          ) {
            const mapped = file.endsWith('.entitlements')
              ? 'ios/App.entitlements'
              : 'ios/Info.plist';
            files.delete(mapped);
            move(src, mapped);
          } else if (
            os === 'ios' &&
            (file.endsWith('/project.pbxproj') || file === 'project/project.yml')
          ) {
            conflicts.push(src + ' (review the custom Xcode build phase)');
          } else if (file === 'tauri.conf.json')
            move(src, dest, (data) => migrateBundleRefs(data, app, os));
          else
            move(
              src,
              dest,
              dest === 'android/app/build.gradle.kts'
                ? (data) => adaptGradle(data, conflicts, src)
                : undefined,
            );
        }
      }
      if (os === 'web' && migrate) files.delete('web/index.html');
      for (const [name, content] of files) set(name, content);
    }
    if (migrate) {
      for (const file of projectFiles(path.join(app, 'platform/icons')))
        move('platform/icons/' + file, 'assets/icons/' + file);
      if (get('index.html')) {
        const html = web ? 'web/index.html' : 'src/webview.html';
        if (native) u.targets.native.html = './' + html;
        const vite = get('vite.config.ts')?.toString() ?? '';
        if (/index\.html/.test(vite)) conflicts.push('vite.config.ts (references index.html)');
        for (const [name, script] of Object.entries(manifest.scripts ?? {}))
          if (/\bindex\.html\b/.test(script)) conflicts.push('package.json#scripts.' + name);
        move('index.html', html, (data) => migratedHtml(data, conflicts));
      }
    }
    let supply = false;
    if (!migrate) {
      for (const [section, names] of Object.entries({
        dependencies:
          platform === 'web'
            ? ['@urivf/platform-web']
            : ['@urivf/platform-tauri', '@tauri-apps/api'],
        devDependencies: platform === 'web' ? [] : ['@tauri-apps/cli'],
      })) {
        manifest[section] ??= {};
        for (const name of names)
          if (!manifest[section][name]) {
            manifest[section][name] = defaults[section][name];
            supply = true;
          }
      }
      if (featureNames(u).includes(foregroundName) && !manifest.dependencies?.[foregroundName]) {
        manifest.dependencies[foregroundName] = '0.1.0';
        supply = true;
      }
      manifest.scripts ??= {};
      for (const [key, val] of Object.entries(defaults.scripts))
        if (key.endsWith(':web') ? web : native) manifest.scripts[key] ??= val;
    }
    defineConfig(u);
    set('package.json', bytes(manifest), false);
    const result = { platforms: all, files: [...pending.keys()], conflicts };
    if (dryRun) return result;
    if (conflicts.length) throw Error('Platform edit conflicts:\n' + conflicts.join('\n'));
    const localSupply = supply && manifest.dependencies['@urivf/core']?.startsWith('file:');
    const extras = new Map();
    if (localSupply) {
      const owned = path.join(app, '.urivf/supply');
      for (const name of new Set([...Object.keys(manifest.dependencies), ...featureNames(u)])) {
        if (!name.startsWith('@urivf/') || manifest.dependencies[name]?.startsWith('file:'))
          continue;
        const prefix = name.slice(1).replace('/', '-') + '-';
        const candidates = (dir) =>
          dir && fs.existsSync(dir)
            ? fs.readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith('.tgz'))
            : [];
        const local = candidates(owned);
        const source = local.length ? owned : packages;
        const found = local.length ? local : candidates(packages);
        if (found.length !== 1)
          throw Error('Supply a single archive for ' + name + ' using --packages');
        extras.set(found[0], localFile(source, found[0]));
      }
    }
    const stage = ensureDirectory(path.join(app, journalName));
    try {
      if (localSupply) {
        const temp = ensureDirectory(path.join(stage, 'runner'));
        const archives = ensureDirectory(path.join(temp, '.urivf/supply'));
        const stagedArchives = [];
        for (const ref of Object.values({
          ...manifest.dependencies,
          ...manifest.devDependencies,
        })) {
          if (!ref.startsWith('file:.urivf/supply/')) continue;
          const relative = ref.slice(5),
            input = localFile(app, relative);
          fs.linkSync(input, path.join(archives, path.basename(input)));
          stagedArchives.push(relative);
        }
        fs.writeFileSync(path.join(temp, 'package.json'), bytes(manifest));
        const lock = get('package-lock.json');
        if (lock) fs.writeFileSync(path.join(temp, 'package-lock.json'), lock);
        const available = ensureDirectory(path.join(stage, 'packages'));
        // Offer only missing archives so an existing supply cannot be silently upgraded.
        for (const [name, source] of extras) fs.copyFileSync(source, path.join(available, name));
        supplyRunner({ app: temp, packages: available, reuseCurrent: true });
        for (const relative of stagedArchives)
          if (!fs.existsSync(path.join(temp, relative))) set(relative, null, false);
        for (const name of projectFiles(temp)) {
          if (name.startsWith('node_modules/')) continue;
          const src = read(temp, name);
          if (!get(name)?.equals(src)) set(name, src, false);
        }
      }
      for (const [name, old] of originals)
        if (hash(read(app, name)) !== hash(old))
          throw Error('Input changed before publication: ' + name);
      const changes = [...pending].sort(
        ([a], [b]) => Number(a === 'package.json') - Number(b === 'package.json'),
      );
      for (const [name] of changes)
        if (get(name)) {
          const backup = path.join(stage, 'before', name);
          ensureDirectory(path.dirname(backup));
          fs.writeFileSync(backup, get(name));
        }
      fs.writeFileSync(
        path.join(stage, 'changes.tmp'),
        bytes(
          changes.map(([name, data]) => ({ name, before: hash(get(name)), after: hash(data) })),
        ),
      );
      fs.renameSync(path.join(stage, 'changes.tmp'), path.join(stage, 'changes.json'));
      for (const [name, data] of changes) {
        if (hash(read(app, name)) !== hash(get(name)))
          throw Error('Input changed during publication: ' + name);
        publishFile(app, name, data, stage);
      }
      fs.writeFileSync(path.join(stage, 'committed'), '');
      for (const [name, data] of changes) {
        if (data !== null) continue;
        let dir = path.dirname(path.join(app, name));
        while (dir !== app && fs.existsSync(dir) && !fs.readdirSync(dir).length) {
          fs.rmdirSync(dir);
          dir = path.dirname(dir);
        }
      }
      result.files = changes.map(([name]) => name);
      if (supply) result.install = 'npm install --workspaces=false';
    } finally {
      recover(app, false);
    }
    return result;
  });
}
