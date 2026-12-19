#version 300 es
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
    float _e8 = _group_1_binding_0_fs.gain;
    float _e15 = _group_0_binding_2_fs.scale;
    _fs2p_location0 = (vec4(texel.z, (texel.y * _e8), texel.x, texel.w) * min(_e15, 1.0));
    return;
}

