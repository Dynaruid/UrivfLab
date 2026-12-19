#version 300 es
layout(std140) uniform;

precision highp float;
precision highp int;

struct Parameters {
    float amount;
};
uniform highp sampler2D _group_0_binding_0_fs;

uniform Parameters_block_0Fragment { Parameters _group_1_binding_0_fs; };

smooth in vec2 _vs2fs_location0;
layout(location = 0) out vec4 _fs2p_location0;

void main() {
    vec2 uv = _vs2fs_location0;
    vec4 pixel = texture(_group_0_binding_0_fs, vec2(uv));
    vec3 tinted = vec3(pixel.z, pixel.x, pixel.y);
    float _e11 = _group_1_binding_0_fs.amount;
    _fs2p_location0 = vec4(mix(pixel.xyz, tinted, _e11), pixel.w);
    return;
}

