// SPDX-License-Identifier: BSD-3-Clause
// Values the renderer backends and the code that hosts them share. No renderer is imported here.

export type WebRenderMode = 'auto' | 'direct' | 'worker-transfer' | 'worker-shared';
export type WebRenderPath = Exclude<WebRenderMode, 'auto'>;
export type RenderFailureStage =
  | 'canvas-ownership'
  | 'worker-budget'
  | 'worker-script'
  | 'worker-protocol'
  | 'worker-runtime'
  | 'worker-webgl2'
  | 'shared-memory'
  | 'canvas-transfer'
  | 'worker-attach'
  | 'worker-resources'
  | 'worker-frame'
  | 'worker-context-loss'
  | 'main-webgl2'
  // femtovg: its runtime files and module, each GPU API, and a submitted frame.
  | 'femtovg-runtime'
  | 'femtovg-webgpu'
  | 'femtovg-webgl2'
  | 'femtovg-frame'
  // Skia Graphite, the same way. It draws with WebGPU alone.
  | 'graphite-runtime'
  | 'graphite-webgpu'
  | 'graphite-frame';

/** Memory one view's backing store may take, and the pixels that buys at 12 bytes each. */
export const viewBackingBytes = 112 * 1024 * 1024;
export const viewBackingPixelLimit = Math.floor(viewBackingBytes / 12);
/** The most resources a renderer holds for one view. */
export const renderResourceCount = 8192;
