// SPDX-License-Identifier: BSD-3-Clause

/** A uniform member layout as the WGSL compiler writes it in `webgl2-bindings.json`. */
export type EffectUniformLayout =
  | { readonly kind: 'scalar'; readonly scalar: string; readonly size: number }
  | {
      readonly kind: 'vector';
      readonly scalar: string;
      readonly length: number;
      readonly size: number;
    }
  | {
      readonly kind: 'matrix';
      readonly scalar: string;
      readonly columns: number;
      readonly rows: number;
      readonly stride: number;
      readonly wgslStride: number;
      readonly size: number;
    }
  | {
      readonly kind: 'array';
      readonly count: number;
      readonly stride: number;
      readonly wgslStride: number;
      readonly element: EffectUniformLayout;
      readonly size: number;
    }
  | EffectStructLayout;

export interface EffectStructLayout {
  readonly kind: 'struct';
  readonly size: number;
  readonly members: readonly {
    readonly name: string;
    /** Byte offset in the GLSL std140 block. */
    readonly offset: number;
    /** Byte offset in the WGSL struct. */
    readonly wgslOffset: number;
    readonly layout: EffectUniformLayout;
  }[];
}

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
      /** WGSL bindings of the texture and its sampler; the sampler is null for texel loads. */
      readonly texture?: { readonly group: number; readonly binding: number };
      readonly sampler?: { readonly group: number; readonly binding: number } | null;
    }[];
    readonly uniforms: readonly {
      readonly name: string;
      readonly binding: { readonly group: number; readonly binding: number };
      readonly slot: number;
      /** Bytes of the block in WGSL, which may differ from its std140 size. */
      readonly wgslSize?: number;
      readonly layout: { readonly size: number; readonly members?: EffectStructLayout['members'] };
    }[];
  };
}

/** The SkSL the compiler writes from an effect's WGSL, for the renderers that are Skia. */
export interface SkiaEffect {
  /** `local` for paints and filters, `mesh` for what a renderer draws on a mesh of its own. */
  readonly coordinates: 'local' | 'mesh';
  readonly entryPoint: string;
  readonly source: string;
  readonly bindings: {
    /** The child shaders, in the order SkSL declares them. */
    readonly children: readonly string[];
    readonly floatCount: number;
  };
}

interface CompiledAsset {
  readonly schema: 1;
  readonly profile: 'urivf-effect';
  readonly assetId: string;
  readonly entryPoint: string;
  readonly skia?: SkiaEffect;
}

/** Both palettev profiles use the WGSL source and the compiler's layout metadata. */
interface FragmentAsset extends CompiledAsset {
  readonly wgsl: string;
}

/** A compiled effect.json that also carries the GLSL translation for Ganesh. */
export interface EffectAsset extends FragmentAsset {
  readonly webgl2: WebGL2EffectAssets;
}

/** WGSL without a GLSL translation. The layout includes both WGSL and std140 offsets. */
export interface WgslEffectAsset extends FragmentAsset {
  readonly bindings: WebGL2EffectAssets['bindings'];
}

/** SkSL without a GPU pass: palettev cannot draw the effect. */
export interface SkiaEffectAsset extends CompiledAsset {
  readonly skia: SkiaEffect;
}

/** A compiled effect that takes float uniforms, for any of the renderers. */
export type FloatEffectAsset = EffectAsset | WgslEffectAsset | SkiaEffectAsset;

/** The WGSL half of a GPU effect program. */
export interface WgslEffectProgram {
  readonly source: string;
  readonly entryPoint: string;
  /** Whether the entry point reads the input texture at 0/0 and samples it with 0/1. */
  readonly texture: boolean;
  readonly sampler: boolean;
  /** Whether it reads the 32-byte frame block at 0/2. */
  readonly frame: boolean;
  /** WGSL bytes of the parameter block at 1/0; zero when the entry point reads none. */
  readonly parameters: number;
}

/**
 * A runtime effect as renderers without SkSL run it. Recorded as JSON on the effect so frames
 * that never reach such a renderer carry it unread.
 */
export interface GpuEffectProgram {
  readonly wgsl: WgslEffectProgram | null;
  /** Size of the parameter bytes carried on the wire. */
  readonly std140: number;
  /**
   * `[std140 offset, WGSL offset, length]` triples that copy std140 parameter bytes into the
   * WGSL block.
   */
  readonly spans: readonly number[];
  /**
   * For an SkSL effect's counterpart: the std140 byte offset of each float uniform, in the
   * order SkSL declares them. `null` when the effect takes parameter bytes.
   */
  readonly floats: readonly number[] | null;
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

/** Checks a WebGL2 artifact and names its sampler and blocks. */
export function webGL2EffectProgram(assets: WebGL2EffectAssets): WebGL2EffectProgram {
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
  return { vertex, fragment, sampler: sampler?.name ?? null, frame, parameters: user };
}

export function encodeWebGL2Effect(
  assets: WebGL2EffectAssets,
  parameters: Uint8Array,
  time: number,
  resolutionScale = 1,
): string {
  const program = webGL2EffectProgram(assets);
  const user = program.parameters;
  if (!(parameters instanceof Uint8Array) || parameters.length !== (user?.size ?? 0))
    throw new RangeError('WebGL2 parameter bytes must match the compiler std140 block size');
  if (!Number.isFinite(Math.fround(time))) throw new RangeError('Invalid WebGL2 effect time');
  if (!(resolutionScale > 0 && resolutionScale <= 1))
    throw new RangeError('WebGL2 resolution scale must be greater than zero and at most one');
  if (parameters.length > maxWebGL2EffectLength)
    throw new RangeError('WebGL2 parameters are too large');
  const invocation: WebGL2EffectInvocation = {
    program,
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

/** GPU effect programs are registered with a renderer once, so they may be larger. */
export const maxGpuEffectLength = 65_536;

export function validGpuEffectText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= maxGpuEffectLength && /^[ -~]+$/.test(value);
}

type Uniform = WebGL2EffectAssets['bindings']['uniforms'][number];

/** Calls `visit` for each scalar run of a member: its std140 and WGSL offsets and bytes. */
function memberRuns(
  layout: EffectUniformLayout,
  std140: number,
  wgsl: number,
  visit: (std140: number, wgsl: number, bytes: number, scalar: string) => void,
): void {
  switch (layout.kind) {
    case 'scalar':
      return visit(std140, wgsl, 4, layout.scalar);
    case 'vector':
      return visit(std140, wgsl, 4 * layout.length, layout.scalar);
    case 'matrix':
      for (let column = 0; column < layout.columns; column++)
        visit(
          std140 + column * layout.stride,
          wgsl + column * layout.wgslStride,
          4 * layout.rows,
          layout.scalar,
        );
      return;
    case 'array':
      for (let index = 0; index < layout.count; index++)
        memberRuns(
          layout.element,
          std140 + index * layout.stride,
          wgsl + index * layout.wgslStride,
          visit,
        );
      return;
    case 'struct':
      for (const member of layout.members)
        memberRuns(member.layout, std140 + member.offset, wgsl + member.wgslOffset, visit);
      return;
    default:
      throw new TypeError('Unknown effect uniform layout');
  }
}

function parameterRuns(block: Uniform) {
  const members = block.layout.members;
  if (!members || typeof block.wgslSize !== 'number')
    throw new TypeError('The effect bindings lack the WGSL layout of ' + block.name);
  const runs: [number, number, number, string][] = [];
  memberRuns({ kind: 'struct', size: block.layout.size, members }, 0, 0, (s, w, n, scalar) =>
    runs.push([s, w, n, scalar]),
  );
  for (const [s, w, n] of runs)
    if (s + n > block.layout.size || w + n > block.wgslSize)
      throw new TypeError('An effect uniform lies outside its block: ' + block.name);
  return runs;
}

const encodedEffects = new WeakMap<FragmentAsset, Map<number | undefined, string>>();

/**
 * Describes an effect asset for renderers that run WGSL or its WebGL2 translation. `floats`
 * gives the number of float uniforms an SkSL effect passes to the asset's parameter block,
 * which must hold that many floats and nothing else; omit it for parameter bytes.
 */
export function encodeGpuEffect(asset: EffectAsset | WgslEffectAsset, floats?: number): string {
  // Filters are built every frame; encode each asset once.
  const known = encodedEffects.get(asset)?.get(floats);
  if (known !== undefined) return known;
  const encoded = encodeGpuEffectOnce(asset, floats);
  let byCount = encodedEffects.get(asset);
  if (!byCount) encodedEffects.set(asset, (byCount = new Map()));
  byCount.set(floats, encoded);
  return encoded;
}

function encodeGpuEffectOnce(asset: EffectAsset | WgslEffectAsset, floats?: number): string {
  if (
    !asset ||
    asset.schema !== 1 ||
    asset.profile !== 'urivf-effect' ||
    typeof asset.wgsl !== 'string' ||
    !asset.wgsl.trim() ||
    !glslName.test(asset.entryPoint)
  )
    throw new TypeError('Expected a WGSL effect asset (effect.json)');
  const { samplers, uniforms } = 'bindings' in asset ? asset.bindings : asset.webgl2.bindings;
  const [sampler] = samplers;
  if (
    samplers.length > 1 ||
    (sampler &&
      (sampler.texture?.group !== 0 ||
        sampler.texture.binding !== 0 ||
        (sampler.sampler !== null &&
          (sampler.sampler?.group !== 0 || sampler.sampler.binding !== 1))))
  )
    throw new TypeError('Expected input texture at 0/0 and optional sampler at 0/1');
  const binding = (group: number, index: number) =>
    uniforms.find((block) => block.binding.group === group && block.binding.binding === index);
  const frame = binding(0, 2);
  const parameters = binding(1, 0);
  if (
    uniforms.length !== Number(!!frame) + Number(!!parameters) ||
    (frame && (frame.layout.size !== 32 || frame.wgslSize !== 32)) ||
    (parameters &&
      (!Number.isSafeInteger(parameters.layout.size) ||
        parameters.layout.size <= 0 ||
        parameters.layout.size % 16 !== 0 ||
        !parameters.wgslSize ||
        !Number.isSafeInteger(parameters.wgslSize) ||
        parameters.wgslSize < 0 ||
        parameters.wgslSize % 4 !== 0))
  )
    throw new TypeError('Invalid or duplicate WGSL effect uniform block');
  const runs = parameters ? parameterRuns(parameters) : [];
  const spans: number[] = [];
  for (const [s, w, n] of runs) {
    const last = spans.length - 3;
    if (
      last >= 0 &&
      spans[last]! + spans[last + 2]! === s &&
      spans[last + 1]! + spans[last + 2]! === w
    )
      spans[last + 2]! += n;
    else spans.push(s, w, n);
  }
  let slots: number[] | null = null;
  if (floats !== undefined) {
    slots = [];
    for (const [s, , n, scalar] of runs) {
      if (scalar !== 'f32')
        throw new TypeError('A float effect takes only f32 parameters, not ' + scalar);
      for (let at = 0; at < n; at += 4) slots.push(s + at);
    }
    if (slots.length !== floats)
      throw new RangeError(
        `The counterpart reads ${slots.length} floats; the effect passes ${floats}`,
      );
  }
  const program: GpuEffectProgram = {
    wgsl: {
      source: asset.wgsl,
      entryPoint: asset.entryPoint,
      texture: !!sampler,
      sampler: !!sampler && sampler.sampler !== null,
      frame: !!frame,
      parameters: parameters?.wgslSize ?? 0,
    },
    std140: parameters?.layout.size ?? 0,
    spans,
    floats: slots,
  };
  // Comments in WGSL may hold any text; the program travels as ASCII.
  const encoded = JSON.stringify(program).replace(
    /[\u0080-\uffff]/g,
    (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  );
  if (!validGpuEffectText(encoded))
    throw new RangeError('The effect asset exceeds its ASCII budget of ' + maxGpuEffectLength);
  return encoded;
}

/**
 * What a frame records of an effect with `floats` uniforms and `children` input images: the
 * SkSL, and the GPU program for renderers that run none. A compiled effect holds both, written
 * from one WGSL source. `source` is SkSL an app wrote by hand, which goes before the effect's.
 */
export function encodeFloatEffect(
  source: string | undefined,
  effect: FloatEffectAsset | undefined,
  floats: number,
  children: number,
): { readonly source: string; readonly gpu?: string } {
  const skia = source === undefined ? effect?.skia : undefined;
  if (skia) {
    const { coordinates, bindings } = skia;
    if (coordinates !== 'local' || bindings.children.length !== children)
      throw new TypeError(`Expected an effect in local coordinates with ${children} child shaders`);
    if (bindings.floatCount !== floats)
      throw new RangeError(`The effect reads ${bindings.floatCount} floats, not ${floats}`);
  }
  return {
    source: source ?? skia?.source ?? '',
    ...(effect && 'wgsl' in effect ? { gpu: encodeGpuEffect(effect, floats) } : {}),
  };
}

/** A WebGL2 artifact without its WGSL source, for renderers that run GLSL only. */
export function encodeWebGL2OnlyEffect(assets: WebGL2EffectAssets): string {
  const program: GpuEffectProgram = {
    wgsl: null,
    std140: webGL2EffectProgram(assets).parameters?.size ?? 0,
    spans: [],
    floats: null,
  };
  return JSON.stringify(program);
}
