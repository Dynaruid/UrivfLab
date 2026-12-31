// SPDX-License-Identifier: BSD-3-Clause
// Assembles the compiler `@urivf/cli` ships: the TypeScript modules here as JavaScript, because
// Node strips no types inside node_modules, and the SkSL writer as WASM with its notices. An app
// needs neither this folder nor Rust. The SDK build compiles its own effects with the same copy.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { rustInputFiles } from '@urivf/tooling-contracts/backend-supply';
import { sha256 } from '@urivf/tooling-contracts/node-files';
import { runTypeScriptCompiler } from '@urivf/tooling-contracts/typescript-compiler';
import { linkedCrates, rustToolchain, thirdPartyLicenses } from '../../Urivf/eng/rust-wasm.mjs';
import { withSdkLock, workspaceRoot } from '../../Urivf/eng/sdk-lock.mjs';
import {
  buildStage,
  fingerprint,
  hashTree,
  readBuildState,
  writeBuildState,
} from '../../Urivf/sdk/tooling/cli/src/build-cache.mjs';
import {
  publishDirectoryWithRetry,
  removeDirectory,
  withSignals,
} from '../../Urivf/sdk/tooling/cli/src/publication.mjs';
import { compilerModule, crate, wasmName } from './sksl.ts';

const tool = path.join(workspaceRoot, 'tools/Urivf.Wgsl');
const cli = path.join(workspaceRoot, 'Urivf/sdk/tooling/cli');
const output = path.join(cli, 'compiler');
const state = path.join(cli, '.cache/compiler-build.json');
const vertex = 'assets/shaders/fullscreen.vert.glsl';
const modules = [
  ...['compiler', 'generate', 'glsl', 'run-naga', 'sksl', 'webgl2'].map((name) =>
    path.join(tool, name + '.ts'),
  ),
  // The effect serializer the renderers use, which the compiler checks its layouts with.
  path.join(workspaceRoot, 'Urivf/src/ui/webgl2-effect.ts'),
];
const scriptName = (file: string) => path.basename(file, '.ts') + '.js';

function inputs() {
  return fingerprint([
    ts.version,
    [import.meta.filename, ...modules, path.join(tool, vertex), path.join(tool, 'tsconfig.json')]
      .concat(path.join(workspaceRoot, 'Urivf/eng/rust-wasm.mjs'))
      .map(sha256),
    rustInputFiles(crate).map((file) => [
      path.relative(crate, file).replaceAll('\\', '/'),
      sha256(file),
    ]),
    rustToolchain(crate),
  ]);
}

/** Why the compiler in the CLI cannot be supplied, or nothing when it is that of the sources. */
export function shaderCompilerProblem() {
  const previous = readBuildState(state);
  if (!previous || !fs.existsSync(output)) return 'The shader compiler is not built';
  if (fingerprint(hashTree(output)) !== previous.output)
    return 'The shader compiler differs from what its build wrote';
  if (previous.key !== inputs()) return 'The shader compiler is older than its sources';
}

/** JavaScript of a module, with its relative imports as they are in the output folder. */
function emit(file: string) {
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      verbatimModuleSyntax: true,
    },
  });
  return outputText.replace(
    /(\bfrom |\bimport\()'(\.[^']+)'/g,
    (_match, before: string, specifier: string) => {
      const target = path.resolve(path.dirname(file), specifier);
      if (modules.includes(target)) return before + "'./" + scriptName(target) + "'";
      const shipped = path.relative(output, target).replaceAll('\\', '/');
      if (!shipped.startsWith('../src/'))
        throw new Error(
          path.basename(file) + ' imports a file the CLI does not ship: ' + specifier,
        );
      return before + "'" + shipped + "'";
    },
  );
}

async function build(signal: AbortSignal) {
  const started = performance.now();
  const reason = shaderCompilerProblem();
  if (!reason) {
    buildStage('shader-compiler', started, { reason: 'verified output reused' });
    return;
  }
  const key = inputs();
  const checked = runTypeScriptCompiler(
    workspaceRoot,
    ['-p', path.join(tool, 'tsconfig.json'), '--pretty', 'false'],
    '@typescript/native',
  );
  if (checked.status !== 0) throw new Error(checked.stdout + checked.stderr);
  const wasm = await compilerModule(signal);
  const stage = fs.mkdtempSync(path.join(cli, '.compiler-'));
  try {
    for (const file of modules) fs.writeFileSync(path.join(stage, scriptName(file)), emit(file));
    fs.mkdirSync(path.join(stage, path.dirname(vertex)), { recursive: true });
    fs.copyFileSync(path.join(tool, vertex), path.join(stage, vertex));
    fs.copyFileSync(wasm, path.join(stage, wasmName));
    fs.writeFileSync(
      path.join(stage, 'THIRD_PARTY_LICENSES.txt'),
      thirdPartyLicenses(wasmName, linkedCrates(crate)),
    );
    if (key !== inputs()) throw new Error('Shader compiler sources changed during its build');
    await publishDirectoryWithRetry(stage, output, signal);
  } finally {
    removeDirectory(stage, cli);
  }
  writeBuildState(state, { key, output: fingerprint(hashTree(output)) });
  buildStage('shader-compiler', started, { reason });
}

let built: Promise<void> | undefined;
/** Builds the compiler once a process. Call it with the SDK build lock held. */
export const buildShaderCompiler = (signal: AbortSignal) => (built ??= build(signal));

const generator = (): Promise<typeof import('./generate.ts')> =>
  import(pathToFileURL(path.join(output, 'generate.js')).href);
/** Whether a package has effects, or had some when it was last built. */
const ownsEffects = (directory: string) =>
  ['assets/shaders', '.cache/effects.json'].some((name) =>
    fs.existsSync(path.join(directory, name)),
  );

/** Brings the effect modules of a workspace package up to date. */
export async function buildPackageEffects(
  directory: string,
  signal: AbortSignal = new AbortController().signal,
) {
  if (!ownsEffects(directory)) return;
  await buildShaderCompiler(signal);
  const { generateEffects, packageEffects } = await generator();
  await generateEffects(packageEffects(directory), signal);
}

/** The first shader file of a package that is newer than the modules made from it. */
export async function stalePackageEffect(directory: string) {
  if (!ownsEffects(directory)) return;
  const problem = shaderCompilerProblem();
  if (problem) throw new Error(problem + '. Run npm run build:sdk');
  const { packageEffects, staleEffect } = await generator();
  return staleEffect(packageEffects(directory));
}

if (import.meta.main)
  await withSignals((signal: AbortSignal) => withSdkLock(() => buildShaderCompiler(signal)));
