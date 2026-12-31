// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  ensureDirectory,
  ownedDirectory,
  publishDirectory,
  removeDirectory,
  withPublicationLock,
  withSignals,
} from '../../Urivf/sdk/tooling/cli/src/publication.mjs';
import packageInfo from './package.json' with { type: 'json' };
import { profile } from './webgl2.ts';
import { compileEffect, effectModule, errorMessage } from './compiler.ts';

const generator = 'urivf-wgsl';
const expectedFiles = [
  'manifest.json',
  'fragment.glsl',
  'vertex.glsl',
  'webgl2-bindings.json',
  'effect.json',
];
const usage = [
  'urivf-wgsl validate SOURCE.wgsl DEFINITION.effect.json',
  'urivf-wgsl compile SOURCE.wgsl DEFINITION.effect.json OUTPUT_DIRECTORY',
  'urivf-wgsl module SOURCE.wgsl DEFINITION.effect.json OUTPUT.ts',
].join('\n');

function hash(contents: string | Uint8Array) {
  return createHash('sha256').update(contents).digest('hex');
}

function json(value: unknown) {
  return JSON.stringify(value, null, 2) + '\n';
}

function checkOutput(directory: string) {
  if (!fs.lstatSync(directory, { throwIfNoEntry: false })) return;
  ownedDirectory(directory);
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  if (entries.length === 0) return;
  if (
    entries.every((entry) => expectedFiles.includes(entry.name) && entry.isFile()) &&
    entries.some((entry) => entry.name === 'manifest.json')
  ) {
    const manifest: unknown = JSON.parse(
      fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'),
    );
    if (
      manifest &&
      typeof manifest === 'object' &&
      'generator' in manifest &&
      manifest.generator === generator
    )
      return;
  }
  throw new Error('Output directory contains files outside this compiler’s output: ' + directory);
}

async function publish(directory: string, files: Record<string, string>, signal: AbortSignal) {
  const parent = path.dirname(directory);
  ensureDirectory(parent);
  await withPublicationLock(directory, () => {
    signal.throwIfAborted();
    checkOutput(directory);
    const stage = fs.mkdtempSync(path.join(parent, '.urivf-wgsl-'));
    try {
      for (const [name, contents] of Object.entries(files)) {
        fs.writeFileSync(path.join(stage, name), contents);
      }
      publishDirectory(stage, directory);
    } finally {
      removeDirectory(stage, parent);
    }
  });
}

async function main(args: string[], signal: AbortSignal) {
  const [command, sourceFile, definitionFile, output] = args;
  if (!command || command === '--help' || command === '-h') {
    console.log(usage);
    return;
  }
  if (command === '--version') {
    console.log(packageInfo.version);
    return;
  }
  const compile = command === 'compile' && args.length === 4 && output !== undefined;
  const module = command === 'module' && args.length === 4 && output?.endsWith('.ts');
  const validate = command === 'validate' && args.length === 3;
  if (
    sourceFile === undefined ||
    definitionFile === undefined ||
    !(compile || module || validate)
  ) {
    throw new Error(usage);
  }

  const { sourceBytes, commonBytes, definitionBytes, effect, pass, targets, legacy } =
    await compileEffect(sourceFile, definitionFile, signal);
  const { assetId } = effect;
  if (module) {
    const target = path.resolve(output!);
    ensureDirectory(path.dirname(target));
    fs.writeFileSync(target, effectModule(path.basename(sourceFile), sourceBytes, effect));
    console.log('Wrote ' + assetId + ' to ' + target);
    return;
  }
  if (compile) {
    const files: Record<string, string> = {};
    if (pass && 'webgl2' in pass) {
      const { vertex, fragment, bindings } = pass.webgl2;
      files['vertex.glsl'] = vertex;
      files['fragment.glsl'] = fragment;
      files['webgl2-bindings.json'] = json(bindings);
    }
    files['effect.json'] = json(effect);
    files['manifest.json'] = json({
      schema: 1,
      generator,
      compiler: {
        version: packageInfo.version,
        ...(pass && 'webgl2' in pass && { nagaWasiCli: packageInfo.dependencies['naga-wasi-cli'] }),
      },
      assetId,
      ...(legacy ? { profile } : { requiredBackends: targets }),
      ...('entryPoints' in effect
        ? { sourceEntryPoints: effect.entryPoints }
        : { sourceEntryPoint: effect.entryPoint }),
      ...(pass && 'webgl2' in pass && { entryPoint: 'main' }),
      ...('skia' in effect && effect.skia && { skiaEntryPoint: effect.skia.entryPoint }),
      sourceSha256: hash(sourceBytes),
      ...(commonBytes.length > 0 && { commonSha256: commonBytes.map(hash) }),
      definitionSha256: hash(definitionBytes),
      files: Object.fromEntries(
        Object.entries(files).map(([name, contents]) => [name, hash(contents)]),
      ),
    });
    await publish(path.resolve(output), files, signal);
    console.log('Compiled ' + assetId + ' to ' + path.resolve(output));
  } else {
    console.log('Validated ' + assetId + ' for ' + targets.join(', '));
  }
}

try {
  await withSignals((signal: AbortSignal) => main(process.argv.slice(2), signal));
} catch (error) {
  console.error(errorMessage(error));
  process.exitCode =
    error instanceof Error && 'exitCode' in error && typeof error.exitCode === 'number'
      ? error.exitCode
      : 1;
}
