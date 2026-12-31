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

vec4 sample_input(vec2 point) {
    vec2 _e3 = _group_0_binding_2_fs.origin;
    float _e7 = _group_0_binding_2_fs.scale;
    uvec2 _e11 = _group_0_binding_2_fs.input_size;
    vec2 at = (((point - _e3) * _e7) / vec2(_e11));
    if ((any(lessThan(at, vec2(0.0))) || any(greaterThan(at, vec2(1.0))))) {
        return vec4(0.0);
    }
    vec4 _e33 = textureLod(_group_0_binding_0_fs, vec2(vec2(at.x, (1.0 - at.y))), 0.0);
    return _e33;
}

vec4 filter_local(vec2 point_1) {
    vec4 _e1 = sample_input(point_1);
    mat2x2 _e4 = _group_1_binding_0_fs.channels;
    vec2 red_blue = (_e4 * _e1.xz);
    float _e11 = _group_1_binding_0_fs.gain;
    return vec4(red_blue.x, (_e1.y * _e11), red_blue.y, _e1.w);
}

void main() {
    vec2 uv = _vs2fs_location0;
    uvec2 _e3 = _group_0_binding_2_fs.output_size;
    vec2 size = vec2(_e3);
    vec2 center = (floor((vec2(uv.x, (1.0 - uv.y)) * size)) + vec2(0.5));
    vec2 _e17 = _group_0_binding_2_fs.origin;
    uvec2 _e20 = _group_0_binding_2_fs.input_size;
    float _e26 = _group_0_binding_2_fs.scale;
    vec2 point_2 = (_e17 + ((center * (vec2(_e20) / size)) / vec2(_e26)));
    vec4 _e30 = filter_local(point_2);
    float _e33 = _group_0_binding_2_fs.scale;
    _fs2p_location0 = (_e30 * min(_e33, 1.0));
    return;
}

