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
struct Field {
    vec4 grid;
    vec4 beach;
    uvec4 slopes[137];
};
uniform highp sampler2D _group_0_binding_0_fs;

uniform Frame_block_0Fragment { Frame _group_0_binding_2_fs; };

uniform Field_block_1Fragment { Field _group_1_binding_0_fs; };

smooth in vec2 _vs2fs_location0;
layout(location = 0) out vec4 _fs2p_location0;

vec2 gradient(ivec2 node) {
    ivec2 n = min(max(node, ivec2(0)), ivec2(32));
    int i = ((n.y * 33) + n.x);
    uint _e21 = _group_1_binding_0_fs.slopes[(i / 8)][((i / 2) % 4)];
    uint pair = (_e21 >> uint((16 * (i % 2))));
    int sx = (int((pair << 24u)) >> 24u);
    int sy = (int((pair << 16u)) >> 24u);
    float _e44 = _group_1_binding_0_fs.beach.w;
    return (vec2(float(sx), float(sy)) * (_e44 / 127.0));
}

void main() {
    vec2 uv = _vs2fs_location0;
    uvec2 _e3 = _group_0_binding_2_fs.input_size;
    vec2 texels = vec2(_e3);
    vec2 _e7 = _group_0_binding_2_fs.origin;
    float _e16 = _group_0_binding_2_fs.scale;
    vec2 p = (_e7 + ((vec2(uv.x, (1.0 - uv.y)) * texels) / vec2(_e16)));
    vec4 _e22 = _group_1_binding_0_fs.grid;
    vec4 _e27 = _group_1_binding_0_fs.grid;
    vec2 g = clamp(((p - _e22.xy) / _e27.zw), vec2(0.0), vec2(32.0));
    ivec2 node_1 = ivec2(min(floor(g), vec2(31.0)));
    vec2 f = (g - vec2(node_1));
    ivec2 dx = ivec2(1, 0);
    ivec2 dy = ivec2(0, 1);
    vec2 _e48 = gradient(node_1);
    vec2 _e50 = gradient((node_1 + dx));
    vec2 _e52 = gradient((node_1 + dy));
    vec2 _e55 = gradient(((node_1 + dx) + dy));
    vec2 slope = mix(mix(_e48, _e50, f.x), mix(_e52, _e55, f.x), f.y);
    vec4 _e64 = _group_1_binding_0_fs.beach;
    vec2 centred = (p - (0.5 * _e64.xy));
    float along = dot(centred, vec2(0.8, -0.6));
    float _e80 = _group_1_binding_0_fs.beach.z;
    float _e93 = _group_0_binding_2_fs.time;
    float shore = ((dot(centred, vec2(0.6, 0.8)) + _e80) + dot(vec3(11.0, 7.0, 3.5), sin(((along * vec3(0.013, 0.038, 0.087)) + (_e93 * vec3(-0.38, -1.0, 0.72))))));
    float wet = smoothstep(1.5, 14.0, shore);
    float depth = smoothstep(0.0, 85.0, shore);
    vec2 bend = ((wet * slope) * mix(7.0, 22.0, depth));
    vec2 offset = (bend / vec2(sqrt((1.0 + (dot(bend, bend) / 6.25)))));
    float _e128 = _group_0_binding_2_fs.scale;
    vec2 sample_uv = clamp((uv + ((vec2(offset.x, -(offset.y)) * _e128) / texels)), (vec2(0.5) / texels), (vec2(1.0) - (vec2(0.5) / texels)));
    vec4 water = texture(_group_0_binding_0_fs, vec2(sample_uv));
    vec3 half_dir = (vec3(0.12, -0.36, 0.9252) - normalize(vec3(0.44, 0.1, -0.892)));
    vec2 sun_slope = (-(half_dir.xy) / vec2(half_dir.z));
    vec2 delta = (slope - sun_slope);
    float response = (wet * (exp((-(dot(delta, delta)) / 0.075)) - exp((-(dot(sun_slope, sun_slope)) / 0.075))));
    vec3 reflected = mix(water.xyz, (vec3(1.0, 0.985, 0.95) * water.w), max(response, 0.0));
    _fs2p_location0 = vec4((reflected * (1.0 + (0.4 * min(response, 0.0)))), water.w);
    return;
}

