// SPDX-License-Identifier: BSD-3-Clause

/** The subset of the WGSL compiler's WebGL2 artifact used by the renderer. */
export interface WebGL2EffectAssets {
  readonly vertex: string;
  readonly fragment: string;
  readonly bindings: {
    readonly schema: number;
    readonly profile: string;
    readonly samplers: readonly {
      readonly name: string;
      readonly textureUnit: number;
    }[];
    readonly uniforms: readonly {
      readonly name: string;
      readonly binding: { readonly group: number; readonly binding: number };
      readonly slot: number;
      readonly layout: { readonly size: number };
    }[];
  };
}

interface EffectUniformBlock {
  readonly name: string;
  readonly size: number;
}

export interface WebGL2EffectProgram {
  readonly vertex: string;
  readonly fragment: string;
  readonly sampler: string | null;
  readonly frame: EffectUniformBlock | null;
  readonly parameters: EffectUniformBlock | null;
}

export interface WebGL2EffectInvocation {
  readonly program: WebGL2EffectProgram;
  readonly parameterBytes: readonly number[];
  readonly time: number;
  readonly resolutionScale?: number;
}

export const maxWebGL2EffectLength = 16_384;
const glslName = /^[A-Za-z_]\w*$/;

export function encodeWebGL2Effect(
  assets: WebGL2EffectAssets,
  parameters: Uint8Array,
  time: number,
  resolutionScale = 1,
): string {
  const { bindings, vertex, fragment } = assets;
  if (bindings.schema !== 1 || bindings.profile !== 'webgl2-fragment')
    throw new TypeError('Expected a WGSL WebGL2 fragment artifact');
  if (!vertex.startsWith('#version 300 es') || !fragment.startsWith('#version 300 es'))
    throw new TypeError('Expected GLSL ES 3.00 shader sources');
  const [sampler] = bindings.samplers;
  if (
    bindings.samplers.length > 1 ||
    (sampler && (sampler.textureUnit !== 0 || !glslName.test(sampler.name)))
  )
    throw new TypeError('A WebGL2 effect supports one input sampler on texture unit zero');

  let frame: EffectUniformBlock | null = null;
  let user: EffectUniformBlock | null = null;
  for (const { name, slot, binding, layout } of bindings.uniforms) {
    if (
      !glslName.test(name) ||
      slot !== binding.group ||
      !Number.isSafeInteger(layout.size) ||
      layout.size <= 0 ||
      layout.size % 16 !== 0
    )
      throw new TypeError('Invalid WebGL2 effect uniform block');
    if (slot === 0 && binding.binding === 2 && frame === null && layout.size === 32)
      frame = { name, size: layout.size };
    else if (slot === 1 && binding.binding === 0 && user === null)
      user = { name, size: layout.size };
    else throw new TypeError('Unknown or duplicate WebGL2 effect uniform block');
  }
  if (frame && user && frame.name === user.name)
    throw new TypeError('WebGL2 uniform blocks must have distinct names');
  if (!(parameters instanceof Uint8Array) || parameters.length !== (user?.size ?? 0))
    throw new RangeError('WebGL2 parameter bytes must match the compiler std140 block size');
  if (!Number.isFinite(Math.fround(time))) throw new RangeError('Invalid WebGL2 effect time');
  if (!(resolutionScale > 0 && resolutionScale <= 1))
    throw new RangeError('WebGL2 resolution scale must be greater than zero and at most one');
  if (parameters.length > maxWebGL2EffectLength)
    throw new RangeError('WebGL2 parameters are too large');
  const invocation: WebGL2EffectInvocation = {
    program: { vertex, fragment, sampler: sampler?.name ?? null, frame, parameters: user },
    parameterBytes: Array.from(parameters),
    time,
    ...(resolutionScale === 1 ? {} : { resolutionScale }),
  };
  const encoded = JSON.stringify(invocation);
  if (!validWebGL2EffectText(encoded))
    throw new RangeError('WebGL2 effect exceeds its ASCII budget');
  return encoded;
}

export function validWebGL2EffectText(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= maxWebGL2EffectLength && /^[ -~]+$/.test(value)
  );
}
