// SPDX-License-Identifier: BSD-3-Clause
// Compiled from tools/Urivf.Wgsl/examples/tint.wgsl by the Urivf WGSL CLI.
import type { WebGL2EffectAssets } from '@urivf/core/ui/image-filter';

export const tintWebGL2: WebGL2EffectAssets = {
  vertex: `#version 300 es
precision highp float;
smooth out vec2 _vs2fs_location0;
void main() {
    vec2 uv = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    _vs2fs_location0 = uv;
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}
`,
  fragment: `#version 300 es
layout(std140) uniform;

precision highp float;
precision highp int;

struct Frame {
    uvec2 input_size;
    uvec2 output_size;
    vec2 origin;
    float scale;
    float time;
};
struct Parameters {
    mat2x2 channels;
    float gain;
};
uniform highp sampler2D _group_0_binding_0_fs;

uniform Frame_block_0Fragment { Frame _group_0_binding_2_fs; };

uniform Parameters_block_1Fragment { Parameters _group_1_binding_0_fs; };

smooth in vec2 _vs2fs_location0;
layout(location = 0) out vec4 _fs2p_location0;

void main() {
    vec2 uv = _vs2fs_location0;
    vec4 texel = texture(_group_0_binding_0_fs, vec2(uv));
    mat2x2 _e6 = _group_1_binding_0_fs.channels;
    vec2 red_green = (_e6 * texel.xy);
    float _e11 = _group_1_binding_0_fs.gain;
    float _e14 = _group_0_binding_2_fs.scale;
    _fs2p_location0 = vec4(red_green, ((_e11 * _e14) * texel.z), texel.w);
    return;
}

`,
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
