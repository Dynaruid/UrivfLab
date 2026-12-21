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
    vec2 red_blue = (_e6 * texel.xz);
    float _e13 = _group_1_binding_0_fs.gain;
    float _e20 = _group_0_binding_2_fs.scale;
    _fs2p_location0 = (vec4(red_blue.x, (texel.y * _e13), red_blue.y, texel.w) * min(_e20, 1.0));
    return;
}

