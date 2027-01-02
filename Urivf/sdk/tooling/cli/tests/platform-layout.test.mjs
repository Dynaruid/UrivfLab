// SPDX-License-Identifier: BSD-3-Clause
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, connect } from 'node:net';
import { forwardIosDevPort } from '../src/tauri-platforms.mjs';
import { appPlatforms, defineConfig } from '@urivf/sdk/runtime/config';
import { createApp } from '../src/create-app.mjs';
import { changePlatforms } from '../src/platform-changes.mjs';
import { platformFiles, selectPlatforms } from '../src/platform-projects.mjs';
import { androidManifest, writeDeviceAndroidLinks } from '../src/tauri-device-host.mjs';
import { androidIsolated, windowFeatures } from '../src/tauri-host.mjs';
import { publishDirectoryWithRetry, removeDirectory } from '../src/publication.mjs';
import { supplyVersions } from '@urivf/tooling-contracts/supply-versions';
import { parse as toml } from 'smol-toml';

const timeout = 1_200_000;
test(
  'Windows retries publishing a temporarily locked frontend staging directory',
  { timeout, skip: process.platform !== 'win32' },
  async (t) => {
    const { app, get, put } = fixture(t);
    const stage = path.join(app, '.frontend-stage');
    const destination = path.join(app, 'frontend');
    const rename = fs.renameSync;
    let blocked = 0;
    let restored = 0;
    t.mock.method(fs, 'renameSync', (source, target) => {
      if (source === stage && target === destination && blocked < 2) {
        blocked++;
        throw Object.assign(new Error('temporarily locked'), {
          code: 'EPERM',
          syscall: 'rename',
          path: source,
        });
      }
      if (target === destination && path.basename(source).startsWith('.previous-')) restored++;
      rename(source, target);
    });
    put('frontend/build.json', 'old');
    put('.frontend-stage/build.json', 'new');
    await publishDirectoryWithRetry(stage, destination);
    assert.equal(blocked, 2);
    assert.equal(restored, 2);
    assert.equal(get('frontend/build.json'), 'new');
    assert.equal(fs.existsSync(stage), false);
    assert.ok(!fs.readdirSync(app).some((name) => name.startsWith('.previous-')));
  },
);

test('checked-in release declarations and locks match the SDK supply', { timeout }, () => {
  const root = path.resolve(import.meta.dirname, '../../../../..');
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const json = (file) => JSON.parse(read(file));
  for (const directory of ['', 'Urivf/sdk/tooling/cli/', 'Urivf/sdk/tooling/vite/'])
    assert.equal(json(directory + 'package.json').engines.node, supplyVersions.node);
  const sdk = json('Urivf/sdk/package.json').peerDependencies;
  assert.equal(sdk.react, supplyVersions.react);
  assert.equal(sdk['react-dom'], supplyVersions.react);
  assert.equal(sdk['@tauri-apps/api'], supplyVersions.tauri.api);
  assert.equal(json('Urivf/sdk/tooling/vite/package.json').dependencies.vite, supplyVersions.vite);
  const samples = [
    'sample/urivf-cupertino-app-2/',
    'sample/urivf-shallow-water-app/',
    'sample/urivf-testbed-app-3/',
  ];
  const npmVersions = {
    react: supplyVersions.react,
    'react-dom': supplyVersions.react,
    vite: supplyVersions.vite,
    '@tauri-apps/api': supplyVersions.tauri.api,
    '@tauri-apps/cli': supplyVersions.tauri.cli,
  };
  for (const directory of samples) {
    const app = json(directory + 'package.json');
    const lock = json(directory + 'package-lock.json').packages;
    for (const [name, expected] of Object.entries(npmVersions)) {
      assert.equal(
        app.dependencies?.[name] ?? app.devDependencies?.[name],
        expected,
        directory + name,
      );
      assert.equal(lock['node_modules/' + name].version, expected, directory + name);
    }
  }
  for (const directory of ['', ...samples]) {
    const lock = json(directory + 'package-lock.json').packages;
    for (const name of ['react', 'react-dom', 'vite'])
      assert.equal(lock['node_modules/' + name].version, npmVersions[name], directory + name);
  }

  const tauri = supplyVersions.tauri;
  const wasm = supplyVersions.wasm;
  const rustVersions = {
    tauri: tauri.runtime,
    'tauri-build': tauri.build,
    'tauri-plugin': tauri.plugin,
    'tauri-plugin-fs': tauri.fs,
    'tauri-plugin-dialog': tauri.dialog,
    'wasm-bindgen': wasm.bindgen,
    'js-sys': wasm.sys,
    'web-sys': wasm.sys,
    specta: supplyVersions.specta.core,
    'tauri-specta': supplyVersions.specta.tauri,
    'specta-typescript': supplyVersions.specta.typescript,
  };
  for (const file of [
    'Urivf/platform/Cargo.lock',
    'Urivf/sdk/bindings/Cargo.lock',
    ...samples.map((sample) => sample + 'backend/locks/native/Cargo.lock'),
  ]) {
    const lock = toml(read(file)).package;
    const required = file.includes('bindings/')
      ? ['wasm-bindgen', 'js-sys']
      : file.startsWith('sample/')
        ? ['tauri', 'tauri-build', 'tauri-plugin']
        : ['tauri', 'tauri-plugin', 'tauri-specta', 'specta', 'specta-typescript'];
    for (const name of required)
      assert.ok(
        lock.some((row) => row.name === name),
        file + ' ' + name,
      );
    for (const { name, version } of lock)
      if (Object.hasOwn(rustVersions, name))
        assert.equal(version, rustVersions[name], file + ' ' + name);
  }
  const manifests = [
    'Urivf/platform/Cargo.toml',
    'Urivf/platform/core/Cargo.toml',
    'Urivf/platform/views/Cargo.toml',
    'Urivf/platform/web/Cargo.toml',
    'Urivf/platform/web/default/Cargo.toml',
    'Urivf/sdk/bindings/Cargo.toml',
    'packages/file-export/urivf/Cargo.toml',
  ];
  for (const file of manifests) {
    const spec = toml(read(file));
    for (const section of [spec, ...Object.values(spec.target ?? {})]) {
      for (const group of ['dependencies', 'build-dependencies']) {
        for (const [name, entry] of Object.entries(section[group] ?? {})) {
          if (Object.hasOwn(rustVersions, name))
            assert.equal(entry.version ?? entry, '=' + rustVersions[name], file + ' ' + name);
        }
      }
    }
  }
});
test(
  'the iOS wired relay forwards a stream and closes active clients on shutdown',
  { timeout, skip: process.platform !== 'darwin' },
  async (t) => {
    const vite = createServer((socket) => socket.pipe(socket));
    vite.listen(0, '127.0.0.1');
    await once(vite, 'listening');
    t.after(() => vite.close());
    const port = vite.address().port;
    const stop = await forwardIosDevPort({ host: '::1', peer: '::1' }, port);
    const phone = connect(port, '::1');
    try {
      await once(phone, 'connect');
      phone.write('HMR');
      const [reply] = await once(phone, 'data');
      assert.equal(reply.toString(), 'HMR');
    } finally {
      const closed = once(phone, 'close');
      await stop();
      await closed;
    }
  },
);

function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const app = fs.mkdtempSync(path.join(parent, 'urivf-platforms-'));
  t.after(() => removeDirectory(app, parent));
  const put = (name, data) => {
    const file = path.join(app, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  const get = (name) => fs.readFileSync(path.join(app, name), 'utf8');
  return { app, put, get };
}
const manifest = () => ({
  name: 'fixture',
  version: '1.0.0',
  scripts: { custom: 'echo keep' },
  urivf: {
    schema: 'urivf.app/v4',
    name: 'Fixture',
    appEntry: './src/main.ts',
    assets: [],
    targets: { web: {}, native: { identifier: 'example.app' } },
    backend: { manifest: './shared/Cargo.toml' },
  },
});

test('an Android app is isolated unless it or the whole app opts out', { timeout }, () => {
  const isolated = (options, native, platform = 'android') =>
    androidIsolated(
      defineConfig({
        schema: 'urivf.app/v5',
        name: 'Isolation',
        appEntry: './src/index.tsx',
        assets: [],
        platforms: ['android', 'windows'],
        targets: { native: { identifier: 'dev.urivf.isolation', ...native } },
        ...options,
      }),
      platform,
    );
  assert.equal(isolated(), true);
  assert.equal(isolated({}, { androidCrossOriginIsolated: true }), true);
  assert.equal(isolated({}, { androidCrossOriginIsolated: false }), false);
  assert.equal(isolated({ crossOriginIsolated: false }), false);
  assert.equal(
    isolated({ crossOriginIsolated: false }, { androidCrossOriginIsolated: true }),
    false,
  );
  assert.equal(isolated({}, {}, 'windows'), false);
});

test(
  'a web target takes a boolean expandableView and leaves it out by default',
  { timeout },
  () => {
    const web = (web) =>
      defineConfig({
        schema: 'urivf.app/v5',
        name: 'Expandable',
        appEntry: './src/index.tsx',
        assets: [],
        platforms: ['web'],
        targets: { web },
      }).targets.web;
    assert.deepEqual(web({}), {});
    assert.deepEqual(web({ expandableView: false }), { expandableView: false });
    assert.deepEqual(web({ expandableView: true }), { expandableView: true });
    for (const expandableView of ['true', 1, null, {}])
      assert.throws(() => web({ expandableView }), /expandableView boolean/);
    assert.throws(() => web({ expandable: true }), /targets\.web accepts/);
  },
);

test(
  'an app covers the screen of a phone and can style its system bars by default',
  { timeout },
  () => {
    const features = (platform, windows) =>
      windowFeatures(
        { config: { name: 'Screen', targets: { native: { windows } } } },
        { app: { windows: [{}] } },
        platform,
        false,
      ).map(({ safeArea, systemChrome }) => [safeArea, systemChrome]);
    for (const platform of ['android', 'ios']) {
      assert.deepEqual(features(platform), [[true, true]]);
      assert.deepEqual(features(platform, [{ label: 'main' }]), [[true, true]]);
      assert.deepEqual(
        features(platform, [{ label: 'main', safeArea: false, systemChrome: false }]),
        [[false, false]],
      );
    }
    for (const platform of ['windows', 'macos', 'linux'])
      assert.deepEqual(features(platform, [{ label: 'main' }]), [[false, false]]);
  },
);

test('generated apps keep the component entry for every design selection', { timeout }, (t) => {
  const { app } = fixture(t);
  for (const designs of [[], ['material'], ['cupertino'], ['material', 'cupertino']]) {
    const directory = path.join(app, designs.join('-') || 'basic');
    createApp(directory, { designs, platforms: ['web'], noBackend: true });
    const read = (file) => fs.readFileSync(path.join(directory, file), 'utf8');
    const { appEntry, appEntryExport } = defineConfig(JSON.parse(read('package.json')).urivf);
    assert.equal(appEntry, './src/index.tsx');
    assert.equal(appEntryExport, 'App');
    assert.match(read(appEntry), /export function App\(/);
    assert.match(read('web/index.html'), /data-urivf-entry/);
  }
});

test('v5 selection, legacy target expansion and platform archives', { timeout }, () => {
  assert.deepEqual(selectPlatforms(undefined, 'both'), [...appPlatforms]);
  assert.deepEqual(
    selectPlatforms(undefined, 'windows'),
    appPlatforms.filter((os) => os !== 'web'),
  );
  assert.throws(() => selectPlatforms(['web'], 'both'));
  for (const platforms of [[], ['unknown'], ['web', 'web'], ['windows']])
    assert.throws(() => defineConfig({ ...manifest().urivf, schema: 'urivf.app/v5', platforms }));
  const m = manifest();
  assert(
    platformFiles('android', m).get('android/gradle/wrapper/gradle-wrapper.jar').length > 10000,
  );
  const ios = platformFiles('ios', m);
  assert(ios.get('ios/App.xcodeproj/project.pbxproj').includes('xcode-build.sh'));
  assert(
    ios
      .get('ios/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme')
      .includes('xcode-build.sh&quot; sync'),
  );
  assert(
    ![...platformFiles('android', m).keys()].some((file) =>
      file.endsWith('PlatformViewsPlugin.kt'),
    ),
  );
});

test(
  'conflict preview, limited migration and repeat preserve app sources',
  { timeout },
  async (t) => {
    const { app, put, get } = fixture(t);
    const m = manifest();
    const page =
      '<html lang="ko"><link href="./theme.css"><script data-urivf-entry></script></html>';
    put('package.json', JSON.stringify(m));
    put('index.html', page);
    put('web/index.html', 'mine');
    put('platform/android/project/app/keep.txt', 'excluded');
    put('shared/Cargo.toml', '[dependencies]\ncalc={path="../calc"}\n');
    const options = { app, operation: 'migrate', platforms: ['web', 'windows'] };
    const preview = await changePlatforms({ ...options, dryRun: true });
    assert(preview.conflicts.includes('web/index.html'));
    assert(!fs.existsSync(path.join(app, '.urivf')));
    await assert.rejects(changePlatforms(options), /web\/index.html/);
    assert.equal(get('index.html'), page);
    assert.equal(get('web/index.html'), 'mine');
    fs.unlinkSync(path.join(app, 'web/index.html'));
    await changePlatforms(options);
    const config = JSON.parse(get('package.json')).urivf;
    assert.equal(config.targets.native.html, './web/index.html');
    assert.equal(config.backend.manifest, './shared/Cargo.toml');
    assert(get('web/index.html').includes('href="/theme.css"'));
    assert.equal(get('platform/android/project/app/keep.txt'), 'excluded');
    assert.deepEqual((await changePlatforms(options)).files, []);
    put('windows/tauri.conf.json', '{"bundle":{"active":false}}');
    assert.deepEqual(
      (await changePlatforms({ app, operation: 'add', platform: 'windows' })).files,
      [],
    );
    assert.equal(get('windows/tauri.conf.json'), '{"bundle":{"active":false}}');
  },
);

test(
  'interrupted publication restores the old manifest and files before retrying',
  { timeout },
  async (t) => {
    const { app, get, put } = fixture(t);
    const original = JSON.stringify(manifest()),
      next = '{"interrupted":true}';
    const hash = (text) => createHash('sha256').update(text).digest('hex');
    put('index.html', '<html lang="en"></html>');
    put('package.json', next);
    put('.urivf/platform-change/before/package.json', original);
    put(
      '.urivf/platform-change/changes.json',
      JSON.stringify([{ name: 'package.json', before: hash(original), after: hash(next) }]),
    );
    await changePlatforms({ app, operation: 'migrate' });
    assert.deepEqual(JSON.parse(get('package.json')).scripts, { custom: 'echo keep' });
    assert(!fs.existsSync(path.join(app, '.urivf/platform-change')));
  },
);

test(
  'deep links attach to one launcher and feature removal preserves its existing filter',
  { timeout },
  (t) => {
    const { app, put, get } = fixture(t);
    const xml =
      '<manifest><application><activity android:name=".MainActivity"></activity><activity android:name=".Launcher"><intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter></activity></application></manifest>';
    put(androidManifest, xml);
    writeDeviceAndroidLinks(app, [{ scheme: ['demo'] }], xml);
    const merged = get(androidManifest);
    assert.equal(merged.split('android:scheme="demo"').length, 2);
    assert(merged.indexOf('android:scheme="demo"') > merged.indexOf('android:name=".Launcher"'));
    writeDeviceAndroidLinks(app, undefined, xml);
    assert.equal(get(androidManifest), xml);
  },
);
