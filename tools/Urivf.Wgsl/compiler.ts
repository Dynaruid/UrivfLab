// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { removeDirectory } from '../../Urivf/sdk/tooling/cli/src/publication.mjs';
import {
  encodeGpuEffect,
  encodeWebGL2Effect,
  type EffectAsset,
  type WgslEffectAsset,
} from '../../Urivf/src/ui/webgl2-effect.ts';
import { compileNaga, type SkiaDefinition, type SkiaOutput } from './sksl.ts';
import { profile, vertex, reflectWebgl2, reflectWgsl } from './webgl2.ts';

const wasmRunner = fileURLToPath(new URL('./run-naga.ts', import.meta.url));
const run = promisify(execFile);
const timeout = 1_200_000;
const profiles = [profile, 'metal-fragment', 'vulkan-fragment', 'webgpu-fragment'];

const skiaProfile = 'skia-runtime';
const gpuProfile = 'webgpu-fragment';
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[\p{XID_Start}_]\p{XID_Continue}*$/u.test(value);

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function definition(bytes: Uint8Array, sourceFile: string, definitionFile: string) {
  const { schema, assetId, entryPoint, requiredBackends, source, skia } = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  );
  if (
    typeof assetId !== 'string' ||
    !assetId.trim() ||
    !identifier(entryPoint) ||
    !Array.isArray(requiredBackends) ||
    !requiredBackends.length
  )
    throw new Error('Expected assetId, a WGSL entryPoint and requiredBackends');
  const webgl = requiredBackends.includes(profile);
  const gpu = webgl || requiredBackends.includes(gpuProfile);
  let runtime: SkiaDefinition | undefined;
  if (schema === 1) {
    if (!webgl || !requiredBackends.every((b) => profiles.includes(b)) || skia !== undefined)
      throw new Error('Expected schema 1 requiredBackends including ' + profile);
  } else if (schema === 2) {
    if (
      typeof source !== 'string' ||
      !source.endsWith('.wgsl') ||
      path.isAbsolute(source) ||
      path.resolve(path.dirname(definitionFile), source) !== path.resolve(sourceFile)
    )
      throw new Error('Expected source to be the relative path to ' + sourceFile);
    if (
      !requiredBackends.every((b) => [profile, gpuProfile, skiaProfile].includes(b)) ||
      requiredBackends.includes(skiaProfile) !== (skia !== undefined)
    )
      throw new Error(
        'Expected webgl2-fragment, webgpu-fragment or skia-runtime with a skia definition',
      );
    if (skia !== undefined) {
      if (
        !['mesh', 'local'].includes(skia?.coordinates) ||
        !Array.isArray(skia.children) ||
        !skia.children.every(
          (child: SkiaDefinition['children'][number]) =>
            identifier(child?.name) && identifier(child?.sample),
        ) ||
        !(gpu ? identifier(skia.entryPoint) : skia.entryPoint === undefined)
      )
        throw new Error(
          'skia-runtime requires coordinates, ordered children {name, sample} and a local entryPoint for a shared GPU effect',
        );
      if (skia.children.length > 2 || (gpu && skia.children.length > 1))
        throw new Error('Two children require skia-runtime alone, GPU passes support at most one');
      runtime = { ...skia, entryPoint: gpu ? skia.entryPoint : entryPoint };
    }
  } else throw new Error('Expected schema 1 or 2');
  return {
    schema,
    assetId,
    entryPoint,
    targets: requiredBackends as string[],
    webgl,
    gpu,
    skia: runtime,
  };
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

// Exercise the runtime's actual serializers at build time as well. The byte
// payload has std140 padding; the float payload skips padding, column by column.
function checkLayout(asset: EffectAsset | WgslEffectAsset, skia?: SkiaOutput) {
  const bytes = JSON.parse(encodeGpuEffect(asset));
  if ('webgl2' in asset)
    encodeWebGL2Effect(asset.webgl2, new Uint8Array(bytes.std140).fill(255), 0);
  if (!skia) return;
  const { floatCount, uniforms, wgslSize, children } = skia.bindings;
  const { floats, spans, wgsl } = JSON.parse(encodeGpuEffect(asset, floatCount));
  if (wgsl.parameters !== wgslSize || wgsl.texture !== (children.length === 1))
    throw new Error('WGSL and Skia resource bindings differ');
  const block = ('bindings' in asset ? asset.bindings : asset.webgl2.bindings).uniforms.find(
    (u) => u.slot === 1,
  );
  const offsets: number[] = [];
  for (let i = 0; i < spans.length; i += 3)
    for (let n = 0; n < spans[i + 2]; n += 4) offsets.push(spans[i + 1] + n);
  for (const [i, u] of uniforms.entries()) {
    const member = block?.layout.members?.[i];
    if (
      !member ||
      member.name !== u.sourceName ||
      member.wgslOffset !== u.wgslOffset ||
      floats[u.floatOffset] !== member.offset
    )
      throw new Error('Parameter offset mismatch at ' + u.sourceName);
    for (let j = 0; j < u.floatCount; j++) {
      const column = member.layout.kind === 'matrix' ? Math.floor(j / member.layout.rows) : 0;
      const row = member.layout.kind === 'matrix' ? j % member.layout.rows : j;
      const stride = member.layout.kind === 'matrix' && member.layout.rows === 2 ? 8 : 16;
      if (
        floats[u.floatOffset + j] !== member.offset + column * 16 + row * 4 ||
        offsets[u.floatOffset + j] !== member.wgslOffset + column * stride + row * 4
      )
        throw new Error('Parameter stride mismatch at ' + u.sourceName);
    }
  }
}

export async function compileEffect(
  sourceFile: string,
  definitionFile: string,
  signal: AbortSignal,
) {
  const sourceBytes = fs.readFileSync(sourceFile);
  const definitionBytes = fs.readFileSync(definitionFile);
  let def: ReturnType<typeof definition>;
  try {
    def = definition(definitionBytes, sourceFile, definitionFile);
  } catch (error) {
    throw new Error(
      path.resolve(definitionFile) + ':1:1 [effect definition] ' + errorMessage(error),
    );
  }
  const { entryPoint, assetId, targets, webgl, gpu } = def;
  const base = { schema: 1, profile: 'urivf-effect', assetId, entryPoint } as const;
  let target = def.skia ? skiaProfile : webgl ? profile : gpuProfile;
  try {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(sourceBytes);
    const skia =
      def.schema === 2
        ? await compileNaga(source, gpu ? entryPoint : undefined, def.skia, signal)
        : undefined;
    if (
      skia &&
      (!skia.source ||
        skia.source.length > 16384 ||
        !/^[\x20-\x7e\n]+$/.test(skia.source) ||
        skia.bindings.floatCount > 256)
    )
      throw new Error('SkSL exceeds 16384 ASCII characters or 256 floats');
    let pass: EffectAsset | WgslEffectAsset | undefined;
    if (webgl) {
      target = profile;
      const glsl = await translate(source, entryPoint, signal);
      const bindings = reflectWebgl2(source, entryPoint, glsl);
      const fragment = glsl.replace(
        '#version 300 es\n',
        '#version 300 es\nlayout(std140) uniform;\n',
      );
      pass = { ...base, wgsl: source, webgl2: { vertex, fragment, bindings } };
    } else if (gpu) {
      target = gpuProfile;
      pass = { ...base, wgsl: source, bindings: reflectWgsl(source, entryPoint) };
    }
    if (pass && def.schema === 2) {
      target = targets.join(', ');
      checkLayout(pass, skia);
    }
    const effect = { ...(pass ?? base), ...(skia && { skia }) };
    return { sourceBytes, definitionBytes, effect, pass, targets, legacy: def.schema === 1 };
  } catch (error) {
    signal.throwIfAborted();
    const filename = path.resolve(sourceFile);
    const message = errorMessage(error).replace(
      /(?:\bsource\.wgsl|\bwgsl)(?=:\d+:\d+)/g,
      () => filename,
    );
    const location =
      message.match(/^(\d+:\d+:)/)?.[1] ?? (message.match(/:(\d+:\d+)/)?.[1] ?? '1:1') + ':';
    throw new Error(
      filename + ':' + location + ' [' + target + '] ' + message.replace(/^\d+:\d+: /, ''),
    );
  }
}
