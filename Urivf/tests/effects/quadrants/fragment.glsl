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
    vec2 split;
};
uniform Frame_block_0Fragment { Frame _group_0_binding_2_fs; };

uniform Parameters_block_1Fragment { Parameters _group_1_binding_0_fs; };

smooth in vec2 _vs2fs_location0;
layout(location = 0) out vec4 _fs2p_location0;

void main() {
    vec2 uv = _vs2fs_location0;
    vec2 _e3 = _group_0_binding_2_fs.origin;
    uvec2 _e11 = _group_0_binding_2_fs.output_size;
    float _e16 = _group_0_binding_2_fs.scale;
    vec2 p = (_e3 + ((vec2(uv.x, (1.0 - uv.y)) * vec2(_e11)) / vec2(_e16)));
    float _e26 = _group_1_binding_0_fs.split.x;
    float right = ((p.x >= _e26) ? 1.0 : 0.0);
    float _e35 = _group_1_binding_0_fs.split.y;
    float below = ((p.y >= _e35) ? 1.0 : 0.0);
    _fs2p_location0 = vec4((1.0 - below), right, below, 1.0);
    return;
}

