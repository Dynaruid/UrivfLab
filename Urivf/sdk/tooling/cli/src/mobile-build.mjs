// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { capture, execute } from './commands.mjs';
import { ensureDirectory } from './publication.mjs';
import { localFile } from '@urivf/tooling-contracts/node-files';

export function verifyIosApplication(bundle, identifier, architecture) {
  const plist = path.join(bundle, 'Info.plist');
  const field = (name) => capture('plutil', ['-extract', name, 'raw', plist]).trim();
  if (field('CFBundleIdentifier') !== identifier)
    throw Error('Unexpected iOS bundle identifier in ' + bundle);
  const executable = localFile(bundle, field('CFBundleExecutable'));
  const arch = architecture.startsWith('x64') ? 'x86_64' : 'arm64';
  if (!capture('xcrun', ['lipo', '-archs', executable]).trim().split(/\s+/).includes(arch))
    throw Error('Missing iOS architecture ' + arch);
  const platform = architecture.endsWith('-sim') ? 'IOSSIMULATOR' : 'IOS';
  const loadCommands = capture('xcrun', ['vtool', '-arch', arch, '-show-build', executable]);
  if (!loadCommands.split(/\r?\n/).some((line) => line.trim() === 'platform ' + platform))
    throw Error('Expected ' + platform + ' executable in ' + bundle);
}

export async function buildMobile(app, host, target, options, signal) {
  const { architecture, platform } = target;
  const directory = host.appProject;
  const env = {
    ...process.env,
    URIVF_MOBILE_PARENT: app,
    URIVF_MOBILE_BUILD_ID: options.buildId,
    URIVF_MOBILE_CONFIG: JSON.stringify(options.config ?? {}),
    URIVF_MOBILE_DEV: options.dev ? '1' : '',
  };
  const run = (cmd, args) =>
    execute(cmd, args, { cwd: directory, env, signal, timeout: 1_200_000 });
  if (platform === 'android') {
    const abi = { arm64: 'arm64-v8a', x64: 'x86_64' }[architecture];
    const releaseApk = options.mode === 'release';
    const tasks = [
      releaseApk ? ':app:urivfReleaseApk' : ':app:urivfDebugApk',
      ...(releaseApk ? ['-PurivfLocalReleaseApk=true'] : []),
      ...(options.apkOnly ? [] : [':app:urivfReleaseBundle']),
      '-PurivfAbi=' + abi,
    ];
    if (process.platform === 'win32')
      await run('cmd.exe', ['/d', '/c', '.\\gradlew.bat', ...tasks]);
    else await run('./gradlew', tasks);
    const artifact = (format) => {
      const record = JSON.parse(
        fs.readFileSync(localFile(app, '.urivf/mobile/android/' + format + '.json'), 'utf8'),
      );
      if (record.identifier !== host.identifier || !path.isAbsolute(record.path))
        throw Error('Unexpected Gradle variant identity');
      return record;
    };
    const apkRecord = artifact(releaseApk ? 'release-apk' : 'apk');
    const metadata = JSON.parse(
      fs.readFileSync(localFile(apkRecord.path, 'output-metadata.json'), 'utf8'),
    );
    if (
      metadata.variantName !== apkRecord.variant ||
      metadata.applicationId !== host.identifier ||
      metadata.elements.length !== 1
    )
      throw Error('Unexpected APK metadata for ' + apkRecord.variant);
    const apk = localFile(apkRecord.path, metadata.elements[0].outputFile);
    if (options.apkOnly) return { apk };
    const aab = artifact('aab').path;
    if (!aab.endsWith('.aab') || !fs.statSync(aab).isFile())
      throw Error('Gradle bundle output is missing');
    const jar = path.join(
      process.env.JAVA_HOME,
      'bin',
      process.platform === 'win32' ? 'jar.exe' : 'jar',
    );
    const contents = capture(jar, ['tf', aab]).split(/\r?\n/);
    if (
      !contents.includes('base/manifest/AndroidManifest.xml') ||
      !contents.includes('base/lib/' + abi + '/liburivf_tauri_runtime.so')
    )
      throw Error('Android bundle is missing its manifest or ' + abi + ' host');
    return { apk, aab };
  }
  const simulator = architecture.endsWith('-sim');
  const config = options.dev || options.mode === 'debug' ? 'Debug' : 'Release';
  const entries = fs.readdirSync(directory);
  const workspaces = entries.filter((name) => name.endsWith('.xcworkspace'));
  const projects = workspaces.length
    ? workspaces
    : entries.filter((name) => name.endsWith('.xcodeproj'));
  if (projects.length !== 1) throw Error('Expected one app Xcode workspace or project in ios/');
  const selector = [workspaces.length ? '-workspace' : '-project', projects[0]];
  const listing = JSON.parse(
    capture('xcodebuild', [...selector, '-list', '-json'], { cwd: directory, timeout: 1_200_000 }),
  );
  const schemes = (listing.workspace ?? listing.project).schemes ?? [];
  const scheme = schemes.includes('App') ? 'App' : schemes.length === 1 ? schemes[0] : undefined;
  if (!scheme) throw Error('Cannot select the application scheme in ' + projects[0]);
  const output = ensureDirectory(path.join(app, '.urivf/mobile/xcode', architecture));
  const args = [
    ...selector,
    '-scheme',
    scheme,
    '-configuration',
    config,
    '-sdk',
    simulator ? 'iphonesimulator' : 'iphoneos',
    '-destination',
    'generic/platform=' + (simulator ? 'iOS Simulator' : 'iOS'),
    '-derivedDataPath',
    output,
    'ARCHS=' + (architecture.startsWith('x64') ? 'x86_64' : 'arm64'),
    // Xcode only exports build settings to scheme actions and target scripts.
    ...[
      'URIVF_MOBILE_PARENT',
      'URIVF_MOBILE_BUILD_ID',
      'URIVF_MOBILE_CONFIG',
      'URIVF_MOBILE_DEV',
    ].map((name) => name + '=' + env[name]),
  ];
  const iosConfig = path.join(directory, 'tauri.conf.json');
  const team =
    process.env.APPLE_DEVELOPMENT_TEAM ??
    (fs.existsSync(iosConfig) &&
      JSON.parse(fs.readFileSync(iosConfig, 'utf8')).bundle?.iOS?.developmentTeam);
  if (team) args.push('DEVELOPMENT_TEAM=' + team);
  if (simulator) {
    await run('xcodebuild', [...args, 'CODE_SIGNING_ALLOWED=NO', 'build']);
    const settings = JSON.parse(
      capture('xcodebuild', [...args, '-showBuildSettings', '-json'], {
        cwd: directory,
        timeout: 1_200_000,
      }),
    )
      .map((item) => item.buildSettings)
      .filter(
        (item) =>
          item.WRAPPER_EXTENSION === 'app' && item.PRODUCT_BUNDLE_IDENTIFIER === host.identifier,
      );
    if (settings.length !== 1) throw Error('Cannot identify the simulator app built by ' + scheme);
    const bundle = localFile(settings[0].TARGET_BUILD_DIR, settings[0].FULL_PRODUCT_NAME);
    verifyIosApplication(bundle, host.identifier, architecture);
    return { app: bundle };
  }
  const archive = path.join(output, 'App.xcarchive');
  await run('xcodebuild', [...args, '-archivePath', archive, 'archive']);
  const exportOptions = path.join(output, 'ExportOptions.plist');
  fs.writeFileSync(
    exportOptions,
    '<plist version="1.0"><dict><key>method</key><string>' +
      (options.exportMethod ?? 'debugging') +
      '</string></dict></plist>',
  );
  const dest = fs.mkdtempSync(path.join(output, 'export-'));
  try {
    await run('xcodebuild', [
      '-exportArchive',
      '-archivePath',
      archive,
      '-exportPath',
      dest,
      '-exportOptionsPlist',
      exportOptions,
    ]);
    const files = fs.readdirSync(dest).filter((name) => name.endsWith('.ipa'));
    if (files.length !== 1) throw Error('Expected one exported IPA');
    const ipa = path.join(output, 'App.ipa');
    fs.copyFileSync(localFile(dest, files[0]), ipa);
    return { ipa };
  } finally {
    fs.rmSync(dest, { recursive: true, force: true });
  }
}
