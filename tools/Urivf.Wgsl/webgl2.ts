// SPDX-License-Identifier: BSD-3-Clause
import { readFileSync } from 'node:fs';
import {
  ArrayInfo,
  StructInfo,
  WgslReflect,
  type TypeInfo,
  type VariableInfo,
} from 'wgsl_reflect/wgsl_reflect.module.js';

export const profile = 'webgl2-fragment';
export const vertex = readFileSync(
  new URL('./assets/shaders/fullscreen.vert.glsl', import.meta.url),
  'utf8',
);

const frameFields = [
  [0, 'vec2u'],
  [8, 'vec2u'],
  [16, 'vec2f'],
  [24, 'f32'],
  [28, 'f32'],
] as const;
const scalarNames = { f: 'f32', i: 'i32', u: 'u32' } as const;

type ScalarName = (typeof scalarNames)[keyof typeof scalarNames];
type ResourceBinding = { group: number; binding: number };
type LayoutSize = { size: number; alignment: number };
type StructLayout = LayoutSize & {
  kind: 'struct';
  members: { name: string; offset: number; wgslOffset: number; layout: UniformLayout }[];
};
type UniformLayout =
  | StructLayout
  | (LayoutSize & { kind: 'scalar'; scalar: ScalarName })
  | (LayoutSize & { kind: 'vector'; scalar: ScalarName; length: number })
  | (LayoutSize & {
      kind: 'matrix';
      scalar: 'f32';
      columns: number;
      rows: number;
      stride: number;
      wgslStride: number;
    })
  | (LayoutSize & {
      kind: 'array';
      count: number;
      stride: number;
      wgslStride: number;
      element: UniformLayout;
    });

export interface Webgl2Bindings {
  schema: 1;
  profile: typeof profile;
  samplers: {
    name: string;
    textureUnit: number;
    texture: ResourceBinding;
    sampler: ResourceBinding | null;
  }[];
  uniforms: {
    name: string;
    sourceName: string;
    binding: ResourceBinding;
    slot: number;
    wgslSize: number;
    layout: StructLayout;
  }[];
}

function alignTo(size: number, alignment: number) {
  return Math.ceil(size / alignment) * alignment;
}

// Naga emits natural GLSL member declarations. WGSL @align, @size and
// two-row matrix strides can give the same members different source offsets.
function structLayout(type: StructInfo): StructLayout {
  let end = 0;
  const members = type.members.map((member) => {
    const layout = uniformLayout(member.type);
    const offset = alignTo(end, layout.alignment);
    end = offset + layout.size;
    return { name: member.name, offset, wgslOffset: member.offset, layout };
  });
  return { kind: 'struct', alignment: 16, size: alignTo(end, 16), members };
}

function uniformLayout(type: TypeInfo): UniformLayout {
  if (type instanceof StructInfo) return structLayout(type);
  if (type instanceof ArrayInfo && type.count > 0) {
    const element = uniformLayout(type.format);
    const stride = alignTo(element.size, 16);
    return {
      kind: 'array',
      alignment: 16,
      size: stride * type.count,
      count: type.count,
      stride,
      wgslStride: type.stride,
      element,
    };
  }

  const name = type.getTypeName();
  const scalar = Object.values(scalarNames).find((value) => value === name);
  if (scalar) {
    return { kind: 'scalar', scalar, alignment: 4, size: 4 };
  }
  const vector = /^vec([234])([fiu])$/.exec(name);
  if (vector) {
    const length = Number(vector[1]);
    return {
      kind: 'vector',
      scalar: scalarNames[vector[2] as keyof typeof scalarNames],
      length,
      alignment: length === 2 ? 8 : 16,
      size: length * 4,
    };
  }
  const matrix = /^mat([234])x([234])f$/.exec(name);
  if (matrix) {
    const columns = Number(matrix[1]);
    const rows = Number(matrix[2]);
    return {
      kind: 'matrix',
      scalar: 'f32',
      alignment: 16,
      size: columns * 16,
      columns,
      rows,
      stride: 16,
      wgslStride: rows === 2 ? 8 : 16,
    };
  }
  throw new Error('Unsupported uniform type ' + name);
}

function checkEntry(shader: WgslReflect, entryPoint: string) {
  const entry = shader.entry.fragment.find((fn) => fn.name === entryPoint);
  if (!entry) throw new Error('Expected a fragment entry point named ' + entryPoint);

  const [uv] = entry.inputs;
  const [color] = entry.outputs;
  if (
    entry.arguments.length !== 1 ||
    entry.arguments[0]?.type.getTypeName() !== 'vec2f' ||
    entry.inputs.length !== 1 ||
    uv?.locationType !== 'location' ||
    uv.location !== 0
  ) {
    throw new Error('Fragment input must be one @location(0) vec2<f32> UV argument');
  }
  if (
    entry.returnType?.getTypeName() !== 'vec4f' ||
    entry.outputs.length !== 1 ||
    color?.locationType !== 'location' ||
    color.location !== 0
  ) {
    throw new Error('Fragment output must be @location(0) vec4<f32>');
  }
  return entry;
}

function checkResources(shader: WgslReflect, used: VariableInfo[]) {
  const bindings = new Map<string, VariableInfo>();
  for (const resource of [
    ...shader.textures,
    ...shader.samplers,
    ...shader.uniforms,
    ...shader.storage,
  ]) {
    if (!used.includes(resource)) continue;
    const slot = resource.group + '/' + resource.binding;
    const type = resource.type.getTypeName();
    const valid =
      (slot === '0/0' && shader.textures.includes(resource) && type === 'texture_2d<f32>') ||
      (slot === '0/1' && shader.samplers.includes(resource) && type === 'sampler') ||
      (['0/2', '1/0'].includes(slot) &&
        shader.uniforms.includes(resource) &&
        resource.type instanceof StructInfo);
    if (!valid || bindings.has(slot)) {
      throw new Error(
        'Invalid or duplicate @group(' +
          resource.group +
          ') @binding(' +
          resource.binding +
          ') for ' +
          resource.name,
      );
    }
    bindings.set(slot, resource);
  }
  const frame = bindings.get('0/2');
  const members = frame?.members;
  if (
    frame &&
    (frame.size !== 32 ||
      members?.length !== frameFields.length ||
      !frameFields.every(([offset, type], index) => {
        const member = members[index];
        return member?.offset === offset && member.type.getTypeName() === type;
      }))
  ) {
    throw new Error('Frame uniform at @group(0) @binding(2) must match the 32-byte frame layout');
  }
  return bindings;
}

/** The same byte packing for a WGSL-only pass, without generating a GLSL shader. */
export function reflectWgsl(source: string, entryPoint: string): Webgl2Bindings {
  const shader = new WgslReflect(source);
  const entry = checkEntry(shader, entryPoint);
  const resources = checkResources(shader, entry.resources);
  const texture = resources.get('0/0');
  const sampler = resources.get('0/1');
  if (sampler && !texture) throw new Error('Sampler 0/1 is missing its texture at 0/0');
  const uniforms: Webgl2Bindings['uniforms'] = [];
  for (const resource of resources.values()) {
    if (!(resource.type instanceof StructInfo)) continue;
    uniforms.push({
      name: resource.name,
      sourceName: resource.name,
      binding: { group: resource.group, binding: resource.binding },
      slot: resource.group,
      wgslSize: resource.size,
      layout: structLayout(resource.type),
    });
  }
  return {
    schema: 1,
    profile,
    samplers: texture
      ? [
          {
            name: texture.name,
            textureUnit: 0,
            texture: { group: 0, binding: 0 },
            sampler: sampler ? { group: 0, binding: 1 } : null,
          },
        ]
      : [],
    uniforms,
  };
}

export function reflectWebgl2(source: string, entryPoint: string, glsl: string): Webgl2Bindings {
  const shader = new WgslReflect(source);
  const entry = checkEntry(shader, entryPoint);
  const resources = checkResources(shader, entry.resources);
  if (!glsl.startsWith('#version 300 es\n') || /^\s*#extension\b/m.test(glsl)) {
    throw new Error('Expected GLSL ES 3.00 without extensions');
  }
  const reservedName = /\b_?webgl_\w*/.exec(glsl);
  if (reservedName) {
    throw new Error('GLSL identifier uses a reserved WebGL prefix: ' + reservedName[0]);
  }
  if (!/^smooth in vec2 _vs2fs_location0;$/m.test(glsl)) {
    throw new Error('Fragment UV must use perspective interpolation at the pixel center');
  }

  // These declarations use the binding names emitted by the pinned Naga CLI.
  // Fail on an unrecognized declaration instead of publishing incomplete reflection.
  const samplers: Webgl2Bindings['samplers'] = [];
  const uniforms: Webgl2Bindings['uniforms'] = [];
  const hasSampler = entry.resources.some(({ group, binding }) => group === 0 && binding === 1);
  for (const [line] of glsl.matchAll(
    /^[ \t]*(?:layout\([^\r\n)]+\)[ \t]+)?uniform[ \t]+[^\r\n]+/gm,
  )) {
    const declaration = line.trim();
    const sampler = /^uniform (?:highp )?sampler2D (_group_0_binding_0_fs);$/.exec(declaration);
    if (sampler && resources.has('0/0')) {
      samplers.push({
        name: sampler[1]!,
        textureUnit: 0,
        texture: { group: 0, binding: 0 },
        sampler: hasSampler ? { group: 0, binding: 1 } : null,
      });
      continue;
    }
    const block = /^uniform (\w+) \{ \w+ _group_(\d+)_binding_(\d+)_fs; \};$/.exec(declaration);
    const resource = block && resources.get(block[2] + '/' + block[3]);
    if (!block || !resource || !(resource.type instanceof StructInfo)) {
      throw new Error('Unrecognized WebGL2 uniform declaration ' + declaration);
    }
    uniforms.push({
      name: block[1]!,
      sourceName: resource.name,
      binding: { group: resource.group, binding: resource.binding },
      slot: resource.group,
      wgslSize: resource.size,
      layout: structLayout(resource.type),
    });
  }
  return { schema: 1, profile, samplers, uniforms };
}
