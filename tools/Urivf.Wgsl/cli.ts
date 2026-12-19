// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  ensureDirectory,
  ownedDirectory,
  publishDirectory,
  removeDirectory,
  withPublicationLock,
  withSignals,
} from '../../Urivf/sdk/tooling/cli/src/publication.mjs';
import packageInfo from './package.json' with { type: 'json' };
import { profile, reflectWebgl2, vertex, type Webgl2Bindings } from './webgl2.ts';

const generator = 'urivf-wgsl';
const wasmRunner = fileURLToPath(new URL('./run-naga.ts', import.meta.url));
const run = promisify(execFile);
const timeout = 1_200_000;
const profiles = [profile, 'metal-fragment', 'vulkan-fragment', 'webgpu-fragment'];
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

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function loadDefinition(bytes: Uint8Array, filename: string) {
  let definition: unknown;
  try {
    definition = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    throw new Error(filename + '\n' + errorMessage(error));
  }
  if (definition && typeof definition === 'object') {
    const { schema, assetId, entryPoint, requiredBackends } = definition as Record<string, unknown>;
    if (
      schema === 1 &&
      typeof assetId === 'string' &&
      assetId.trim() &&
      typeof entryPoint === 'string' &&
      /^[\p{XID_Start}_]\p{XID_Continue}*$/u.test(entryPoint) &&
      Array.isArray(requiredBackends) &&
      requiredBackends.includes(profile) &&
      requiredBackends.every(
        (backend: unknown) => typeof backend === 'string' && profiles.includes(backend),
      )
    ) {
      return { assetId, entryPoint };
    }
  }
  throw new Error(
    filename +
      '\nExpected schema 1, assetId, a WGSL entryPoint and requiredBackends including ' +
      profile,
  );
}

async function translate(source: string, entryPoint: string, signal: AbortSignal) {
  const parent = fs.realpathSync(os.tmpdir());
  const stage = fs.mkdtempSync(path.join(parent, 'urivf-wgsl-'));
  try {
    fs.writeFileSync(path.join(stage, 'source.wgsl'), source);
    await run(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        wasmRunner,
        '--capabilities',
        'none',
        '--profile',
        'es300',
        '--entry-point',
        entryPoint,
        'source.wgsl',
        'fragment.frag',
      ],
      { cwd: stage, signal, timeout, windowsHide: true },
    );
    return fs.readFileSync(path.join(stage, 'fragment.frag'), 'utf8');
  } catch (error) {
    signal.throwIfAborted();
    const stderr =
      error instanceof Error && 'stderr' in error && typeof error.stderr === 'string'
        ? error.stderr.trim()
        : '';
    if (stderr.includes('Unable to find the entry point')) {
      throw new Error('Expected a fragment entry point named ' + entryPoint);
    }
    throw new Error(stderr || errorMessage(error));
  } finally {
    removeDirectory(stage, parent);
  }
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

  const sourceBytes = fs.readFileSync(sourceFile);
  const definitionBytes = fs.readFileSync(definitionFile);
  const { entryPoint, assetId } = loadDefinition(definitionBytes, path.resolve(definitionFile));
  let fragment: string;
  let bindings: Webgl2Bindings;
  const source = new TextDecoder('utf-8', { fatal: true }).decode(sourceBytes);
  try {
    fragment = await translate(source, entryPoint, signal);
    bindings = reflectWebgl2(source, entryPoint, fragment);
  } catch (error) {
    signal.throwIfAborted();
    const filename = path.resolve(sourceFile);
    const message = errorMessage(error);
    const diagnostic = message.replace(/\bsource\.wgsl(?=:\d+:\d+)/g, () => filename);
    throw new Error(diagnostic === message ? filename + '\n' + diagnostic : diagnostic);
  }

  // Naga's ES 3.00 writer leaves uniform blocks at the GLSL default layout.
  fragment = fragment.replace('#version 300 es\n', '#version 300 es\nlayout(std140) uniform;\n');
  // The effect asset: WGSL for WebGPU renderers, its translation for WebGL2 ones.
  const effect = {
    schema: 1,
    profile: 'urivf-effect',
    assetId,
    entryPoint,
    wgsl: source,
    webgl2: { vertex, fragment, bindings },
  };
  if (module) {
    const contents =
      '// Generated by urivf-wgsl ' +
      packageInfo.version +
      ' from ' +
      path.basename(sourceFile) +
      '; do not edit.\n' +
      '// SPDX-License-Identifier: BSD-3-Clause\n' +
      'export default ' +
      JSON.stringify(effect, null, 2) +
      ' as const;\n';
    const target = path.resolve(output!);
    ensureDirectory(path.dirname(target));
    fs.writeFileSync(target, contents);
    console.log('Wrote ' + assetId + ' to ' + target);
    return;
  }
  if (compile) {
    const files: Record<string, string> = {
      'vertex.glsl': vertex,
      'fragment.glsl': fragment,
      'webgl2-bindings.json': json(bindings),
      'effect.json': json(effect),
    };
    files['manifest.json'] = json({
      schema: 1,
      generator,
      compiler: {
        version: packageInfo.version,
        nagaWasiCli: packageInfo.dependencies['naga-wasi-cli'],
      },
      assetId,
      profile,
      sourceEntryPoint: entryPoint,
      entryPoint: 'main',
      sourceSha256: hash(sourceBytes),
      definitionSha256: hash(definitionBytes),
      files: Object.fromEntries(
        Object.entries(files).map(([name, contents]) => [name, hash(contents)]),
      ),
    });
    await publish(path.resolve(output), files, signal);
    console.log('Compiled ' + assetId + ' to ' + path.resolve(output));
  } else {
    console.log('Validated ' + assetId + ' for ' + profile);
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
