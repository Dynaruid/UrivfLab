// SPDX-License-Identifier: BSD-3-Clause
// The shader pair and bindings come from compiling tools/Urivf.Wgsl/examples/tint.wgsl.
import type { WebGL2EffectAssets } from '@urivf/core/ui/image-filter';
import fragment from '../assets/shaders/tint.frag.glsl?raw';
import vertex from '../assets/shaders/tint.vert.glsl?raw';

export const tintWebGL2: WebGL2EffectAssets = {
  vertex,
  fragment,
  bindings: {
    schema: 1,
    profile: 'webgl2-fragment',
    samplers: [{ name: '_group_0_binding_0_fs', textureUnit: 0 }],
    uniforms: [
      {
        name: 'Frame_block_0Fragment',
        binding: { group: 0, binding: 2 },
        slot: 0,
        layout: { size: 32 },
      },
      {
        name: 'Parameters_block_1Fragment',
        binding: { group: 1, binding: 0 },
        slot: 1,
        layout: { size: 48 },
      },
    ],
  },
};
