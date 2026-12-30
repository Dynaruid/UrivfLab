// SPDX-License-Identifier: BSD-3-Clause
// What the package calls of the browser's WebGPU. The package builds without WebGPU types, so
// these name only the members it uses.

export interface GpuTexture {
  readonly width: number;
  readonly height: number;
  readonly format: string;
  createView(descriptor?: object): GpuTextureView;
  destroy(): void;
}
export type GpuTextureView = object;
export type GpuSampler = object;
export type GpuBindGroup = object;
export type GpuBindGroupLayout = object;
export type GpuPipelineLayout = object;
export type GpuShaderModule = {
  getCompilationInfo?(): Promise<{
    readonly messages: readonly { type: string; message: string }[];
  }>;
};
export interface GpuRenderPipeline {
  getBindGroupLayout(index: number): GpuBindGroupLayout;
}
export interface GpuBuffer {
  readonly size: number;
  mapAsync(mode: number, offset?: number, size?: number): Promise<void>;
  getMappedRange(offset?: number, size?: number): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}
export interface GpuRenderPass {
  setPipeline(pipeline: GpuRenderPipeline): void;
  setBindGroup(index: number, group: GpuBindGroup): void;
  setViewport(
    x: number,
    y: number,
    width: number,
    height: number,
    minDepth: number,
    maxDepth: number,
  ): void;
  setScissorRect(x: number, y: number, width: number, height: number): void;
  draw(vertices: number): void;
  end(): void;
}
export interface GpuCommandEncoder {
  beginRenderPass(descriptor: object): GpuRenderPass;
  copyTextureToTexture(source: object, destination: object, size: object): void;
  copyTextureToBuffer(source: object, destination: object, size: object): void;
  finish(): object;
}
export interface GpuQueue {
  submit(buffers: readonly object[]): void;
  writeTexture(destination: object, data: ArrayBufferView, layout: object, size: object): void;
  writeBuffer(buffer: GpuBuffer, offset: number, data: ArrayBufferView): void;
  onSubmittedWorkDone(): Promise<void>;
}
export interface GpuDevice {
  readonly queue: GpuQueue;
  readonly limits: { readonly maxTextureDimension2D: number };
  readonly lost: Promise<{ readonly reason?: string; readonly message: string }>;
  createTexture(descriptor: object): GpuTexture;
  createSampler(descriptor?: object): GpuSampler;
  createBuffer(descriptor: object): GpuBuffer;
  createShaderModule(descriptor: { code: string; label?: string }): GpuShaderModule;
  createBindGroupLayout(descriptor: object): GpuBindGroupLayout;
  createPipelineLayout(descriptor: object): GpuPipelineLayout;
  createRenderPipeline(descriptor: object): GpuRenderPipeline;
  createBindGroup(descriptor: object): GpuBindGroup;
  createCommandEncoder(descriptor?: object): GpuCommandEncoder;
  pushErrorScope(filter: string): void;
  popErrorScope(): Promise<{ readonly message: string } | null>;
  addEventListener(type: 'uncapturederror', listener: (event: unknown) => void): void;
  destroy(): void;
}
export interface GpuAdapter {
  readonly limits: { readonly maxTextureDimension2D: number };
  readonly info?: {
    readonly vendor?: string;
    readonly architecture?: string;
    readonly device?: string;
    readonly description?: string;
  };
  requestDevice(descriptor?: object): Promise<GpuDevice>;
}
export interface Gpu {
  requestAdapter(options?: object): Promise<GpuAdapter | null>;
  getPreferredCanvasFormat(): string;
}
export interface GpuCanvasContext {
  configure(configuration: object): void;
  unconfigure(): void;
  getCurrentTexture(): GpuTexture;
}

/** `GPUTextureUsage`. */
export const textureUsage = Object.freeze({
  copySrc: 1,
  copyDst: 2,
  textureBinding: 4,
  renderAttachment: 16,
});
/** `GPUBufferUsage`. */
export const bufferUsage = Object.freeze({ mapRead: 1, copyDst: 8, uniform: 64 });
/** `GPUMapMode.READ`. */
export const mapRead = 1;

/** The browser's WebGPU, where the page may use it. */
export function browserGpu(): Gpu | undefined {
  return (globalThis.navigator as { gpu?: Gpu } | undefined)?.gpu ?? undefined;
}
