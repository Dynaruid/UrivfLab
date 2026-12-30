// SPDX-License-Identifier: BSD-3-Clause
// Runs the WGSL of an app's effect in a render pass of its own, between Skia's submits, on
// the queue Skia submits to: what was submitted before a pass is what the pass reads.
//
// Effects follow the contract `urivf-wgsl` compiles for: the input texture at 0/0, its sampler
// at 0/1, the 32 byte frame block at 0/2 and the parameter block at 1/0. `uv` runs bottom-up
// over the output, and input and output textures hold their region bottom-up.
import type { EngineEffectProgram } from '@urivf/core/hosting/engine-module';
import { bufferUsage, textureUsage } from './gpu.ts';
import type {
  GpuBindGroup,
  GpuBindGroupLayout,
  GpuBuffer,
  GpuDevice,
  GpuRenderPipeline,
  GpuSampler,
  GpuShaderModule,
  GpuTexture,
} from './gpu.ts';

type Wgsl = NonNullable<EngineEffectProgram['wgsl']>;

/**
 * The fullscreen triangle of effect passes, with `uv` (0, 0) at row 0 of the output so the
 * output holds its region bottom-up.
 */
const effectVertex = `
struct Varyings {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}
@vertex
fn vertex(@builtin(vertex_index) index: u32) -> Varyings {
    let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    var out: Varyings;
    out.position = vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
    out.uv = uv;
    return out;
}
`;

/** Copies a region of a top-down texture into a bottom-up one. */
const captureCode = `
@group(0) @binding(0) var source: texture_2d<f32>;
// The region's left column and the row below its bottom, in \`source\`.
@group(0) @binding(1) var<uniform> corner: vec4i;
@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
}
@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let at = vec2i(position.xy);
    return textureLoad(source, vec2i(corner.x + at.x, corner.y - 1 - at.y), 0);
}
`;

/** `GPUShaderStage.FRAGMENT`. */
const fragmentStage = 2;

interface Compiled {
  readonly pipeline: GpuRenderPipeline;
  readonly inputs: GpuBindGroupLayout;
  readonly parameters: GpuBindGroupLayout | undefined;
}

/** What an effect pass reads. */
export interface PassInputs {
  /** The input texture, bottom-up. */
  readonly texture: GpuTexture | undefined;
  readonly frame: Uint8Array;
  /** The parameter block in WGSL layout. */
  readonly parameters: Uint8Array;
}

interface Spare {
  readonly texture: GpuTexture;
  /** A frame drew with it since the last one ended. */
  taken: boolean;
}

const uniformEntry = (binding: number) => ({
  binding,
  visibility: fragmentStage,
  buffer: { type: 'uniform' },
});

/**
 * The pipelines of a surface's effects, each made when a frame first runs it, and the
 * textures passes and layers draw into for the length of a frame.
 */
export class Passes {
  private vertex: GpuShaderModule | undefined;
  private capturing:
    | { readonly pipeline: GpuRenderPipeline; readonly layout: GpuBindGroupLayout }
    | undefined;
  private sampler: GpuSampler | undefined;
  private readonly programs = new Map<number, Compiled>();
  private readonly spares = new Map<string, Spare[]>();
  /** The uniform buffers of the frame's passes. */
  private buffers: GpuBuffer[] = [];

  constructor(
    private readonly gpu: GpuDevice,
    /** The format of the canvas, which the textures of a frame are made in. */
    readonly format: string,
  ) {}

  /** Drops the pipeline of a program that is registered again. */
  forget(id: number): void {
    this.programs.delete(id);
  }

  /**
   * A texture of this size no drawing of the frame uses yet: one of an earlier frame, whose
   * work the queue runs first, or a new one. It is the frame's until `endFrame`.
   */
  spare(width: number, height: number): GpuTexture {
    const key = width + 'x' + height;
    let list = this.spares.get(key);
    if (!list) this.spares.set(key, (list = []));
    const free = list.find((entry) => !entry.taken);
    if (free) {
      free.taken = true;
      return free.texture;
    }
    const texture = this.gpu.createTexture({
      label: 'Urivf Graphite frame texture',
      size: { width, height },
      format: this.format,
      usage:
        textureUsage.renderAttachment |
        textureUsage.textureBinding |
        textureUsage.copySrc |
        textureUsage.copyDst,
    });
    list.push({ texture, taken: true });
    return texture;
  }

  /** Ends a frame: textures it used wait for the next, and those it left are destroyed. */
  endFrame(): void {
    // What was submitted keeps its buffers until it has run.
    for (const buffer of this.buffers) buffer.destroy();
    this.buffers = [];
    for (const [key, list] of this.spares) {
      const kept: Spare[] = [];
      for (const entry of list) {
        if (entry.taken) {
          entry.taken = false;
          kept.push(entry);
        } else entry.texture.destroy();
      }
      if (kept.length) this.spares.set(key, kept);
      else this.spares.delete(key);
    }
  }

  dispose(): void {
    for (const buffer of this.buffers) buffer.destroy();
    this.buffers = [];
    for (const list of this.spares.values()) for (const entry of list) entry.texture.destroy();
    this.spares.clear();
    this.programs.clear();
    this.capturing = undefined;
    this.vertex = undefined;
    this.sampler = undefined;
  }

  private uniform(bytes: Uint8Array): GpuBuffer {
    // Uniform bindings are sized in 16 byte steps.
    const size = Math.ceil(Math.max(bytes.length, 16) / 16) * 16;
    const buffer = this.gpu.createBuffer({
      label: 'Urivf effect uniforms',
      size,
      usage: bufferUsage.uniform | bufferUsage.copyDst,
    });
    const padded = new Uint8Array(size);
    padded.set(bytes);
    this.gpu.queue.writeBuffer(buffer, 0, padded);
    this.buffers.push(buffer);
    return buffer;
  }

  private pipeline(
    label: string,
    layouts: readonly GpuBindGroupLayout[],
    vertex: GpuShaderModule,
    fragment: GpuShaderModule,
    entryPoint: string,
  ): GpuRenderPipeline {
    return this.gpu.createRenderPipeline({
      label,
      layout: this.gpu.createPipelineLayout({ label, bindGroupLayouts: layouts }),
      vertex: { module: vertex, entryPoint: 'vertex' },
      fragment: { module: fragment, entryPoint, targets: [{ format: this.format }] },
    });
  }

  /** Submits one fullscreen draw into `output`, which it clears first. */
  private draw(
    label: string,
    output: GpuTexture,
    pipeline: GpuRenderPipeline,
    groups: readonly GpuBindGroup[],
  ): void {
    const encoder = this.gpu.createCommandEncoder({ label });
    const pass = encoder.beginRenderPass({
      label,
      colorAttachments: [
        {
          view: output.createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    pass.setPipeline(pipeline);
    for (const [index, group] of groups.entries()) pass.setBindGroup(index, group);
    pass.draw(3);
    pass.end();
    this.gpu.queue.submit([encoder.finish()]);
  }

  /**
   * Copies the pixels of `source` from column `left` and up from row `bottom` into `input`,
   * which takes as many as it has, bottom-up.
   */
  capture(source: GpuTexture, left: number, bottom: number, input: GpuTexture): void {
    const label = 'Urivf effect capture';
    const { gpu } = this;
    if (!this.capturing) {
      const code = gpu.createShaderModule({ label, code: captureCode });
      const layout = gpu.createBindGroupLayout({
        label,
        entries: [
          {
            binding: 0,
            visibility: fragmentStage,
            texture: { sampleType: 'unfilterable-float' },
          },
          uniformEntry(1),
        ],
      });
      this.capturing = { pipeline: this.pipeline(label, [layout], code, code, 'fragment'), layout };
    }
    const corner = new Uint8Array(16);
    new Int32Array(corner.buffer).set([left, bottom, 0, 0]);
    const group = gpu.createBindGroup({
      label,
      layout: this.capturing.layout,
      entries: [
        { binding: 0, resource: source.createView() },
        { binding: 1, resource: { buffer: this.uniform(corner) } },
      ],
    });
    this.draw(label, input, this.capturing.pipeline, [group]);
  }

  private compile(id: number, wgsl: Wgsl): Compiled {
    const known = this.programs.get(id);
    if (known) return known;
    const label = 'Urivf effect';
    const { gpu } = this;
    this.vertex ??= gpu.createShaderModule({ label: 'Urivf effect vertex', code: effectVertex });
    const entries: object[] = [];
    if (wgsl.texture)
      entries.push({ binding: 0, visibility: fragmentStage, texture: { sampleType: 'float' } });
    if (wgsl.sampler)
      entries.push({ binding: 1, visibility: fragmentStage, sampler: { type: 'filtering' } });
    if (wgsl.frame) entries.push(uniformEntry(2));
    const inputs = gpu.createBindGroupLayout({ label, entries });
    const parameters =
      wgsl.parameters > 0
        ? gpu.createBindGroupLayout({
            label: 'Urivf effect parameters',
            entries: [uniformEntry(0)],
          })
        : undefined;
    const code = gpu.createShaderModule({ label, code: wgsl.source });
    const compiled: Compiled = {
      pipeline: this.pipeline(
        label,
        parameters ? [inputs, parameters] : [inputs],
        this.vertex,
        code,
        wgsl.entryPoint,
      ),
      inputs,
      parameters,
    };
    this.programs.set(id, compiled);
    return compiled;
  }

  /** Runs program `id` over the whole of `output`. */
  run(id: number, wgsl: Wgsl, inputs: PassInputs, output: GpuTexture): void {
    const { gpu } = this;
    const compiled = this.compile(id, wgsl);
    const entries: object[] = [];
    if (wgsl.texture && inputs.texture)
      entries.push({ binding: 0, resource: inputs.texture.createView() });
    if (wgsl.sampler)
      entries.push({
        binding: 1,
        resource: (this.sampler ??= gpu.createSampler({
          label: 'Urivf effect input',
          magFilter: 'linear',
          minFilter: 'linear',
        })),
      });
    if (wgsl.frame) entries.push({ binding: 2, resource: { buffer: this.uniform(inputs.frame) } });
    const groups = [
      gpu.createBindGroup({ label: 'Urivf effect inputs', layout: compiled.inputs, entries }),
    ];
    if (compiled.parameters)
      groups.push(
        gpu.createBindGroup({
          label: 'Urivf effect parameters',
          layout: compiled.parameters,
          entries: [{ binding: 0, resource: { buffer: this.uniform(inputs.parameters) } }],
        }),
      );
    this.draw('Urivf effect', output, compiled.pipeline, groups);
  }
}
