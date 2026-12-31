// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { buildWorkspacePackage } from './build-packages.mjs';
import { buildBindingParser, sdkBindings } from './build-bindings.mjs';
import {
  workspaceBindings,
  workspaceDependencies,
  workspacePackages,
} from './workspace-packages.mjs';
import { withSdkLock, workspaceRoot as root } from './sdk-lock.mjs';
import { buildRustSupply } from './build-supply.mjs';
import { buildShaderCompiler } from '../../tools/Urivf.Wgsl/build.ts';
import { sha256 } from '../sdk/tooling/contracts/src/node-files.mjs';
import { execute } from '../sdk/tooling/cli/src/commands.mjs';
import { withSignals } from '../sdk/tooling/cli/src/publication.mjs';
import {
  buildStage,
  fingerprint,
  hashTree,
  readBuildState,
  writeBuildState,
} from '../sdk/tooling/cli/src/build-cache.mjs';

/** Called while the workspace SDK publication lock is held. */
export async function buildSdk(signal) {
  await buildBindingParser(signal);
  sdkBindings();
  // The CLI ships it, whether or not a package here has an effect to compile.
  await buildShaderCompiler(signal);
  for (const workspace of workspacePackages.values()) workspaceBindings(workspace);
  const inputs = [...workspacePackages].filter(
    ([, pkg]) =>
      fs.existsSync(path.join(pkg.directory, 'tsconfig.build.json')) &&
      (pkg.manifest.urivf?.schema === 'urivf.package/v1' ||
        [
          '@urivf/core',
          '@urivf/sdk',
          '@urivf/tooling-contracts',
          '@urivf/skia-web',
          '@urivf/palettev-web',
          '@urivf/graphite-web',
        ].includes(pkg.manifest.name)),
  );
  const typescript = new Set(inputs.map(([name]) => name));
  for (const name of workspaceDependencies(typescript))
    if (typescript.has(name)) await buildWorkspacePackage(name.replace(/^@urivf\//, ''), signal);
  const start = performance.now();
  const generator = path.join(import.meta.dirname, 'generate-providers.mjs');
  const sdk = path.join(root, 'Urivf', 'sdk');
  const state = path.join(sdk, '.cache', 'provider-build.json');
  const output = path.join(sdk, 'providers');
  const key = fingerprint(
    [
      generator,
      path.join(root, 'Urivf/dist/version.js'),
      path.join(sdk, 'dist/version.js'),
      ...['providers', 'compatibility', 'cohorts', 'render-profiles'].map((name) =>
        path.join(sdk, 'dist/runtime', name + '.js'),
      ),
    ].map(sha256),
  );
  const previous = readBuildState(state);
  const hit =
    previous?.key === key &&
    fs.existsSync(output) &&
    fingerprint(hashTree(output)) === previous.output;
  if (!hit) {
    await execute(process.execPath, [generator], { cwd: root, signal });
    writeBuildState(state, { key, output: fingerprint(hashTree(output)) });
  }
  buildStage('provider-metadata', start, {
    calls: hit ? 0 : 1,
    reason: hit ? 'verified output reused' : 'inputs or outputs changed',
  });
  await buildRustSupply(signal);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename)
  await withSignals((signal) => withSdkLock(() => buildSdk(signal)));
