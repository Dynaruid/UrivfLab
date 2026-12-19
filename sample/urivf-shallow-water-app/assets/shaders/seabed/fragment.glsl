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
    vec3 item;
};
uniform Frame_block_0Fragment { Frame _group_0_binding_2_fs; };

uniform Parameters_block_1Fragment { Parameters _group_1_binding_0_fs; };

smooth in vec2 _vs2fs_location0;
layout(location = 0) out vec4 _fs2p_location0;

vec2 local_point(vec2 uv_1) {
    vec2 _e3 = _group_0_binding_2_fs.origin;
    uvec2 _e11 = _group_0_binding_2_fs.output_size;
    float _e16 = _group_0_binding_2_fs.scale;
    return (_e3 + ((vec2(uv_1.x, (1.0 - uv_1.y)) * vec2(_e11)) / vec2(_e16)));
}

float disc(vec2 p, float radius) {
    return (1.0 - smoothstep((radius - 0.018), (radius + 0.018), length(p)));
}

vec4 oyster(vec2 at) {
    vec3 stone = vec3(0.0);
    vec3 col = vec3(0.0);
    vec3 pearl = vec3(0.0);
    vec2 p_2 = vec2(((0.97 * at.x) + (0.24 * at.y)), ((-0.24 * at.x) + (0.97 * at.y)));
    vec2 q = ((p_2 - vec2(0.0, 0.08)) / vec2(0.83, 0.66));
    float angle = atan(q.x, (1.28 - q.y));
    float fan = cos((32.0 * angle));
    float _e36 = disc(q, (0.95 + (0.044 * fan)));
    float rim = (0.5 + (0.5 * cos(((32.0 * angle) + 0.65))));
    float bands = sin((48.0 * length((q - vec2(0.0, 1.18)))));
    stone = mix(vec3(0.53, 0.29, 0.21), vec3(0.98, 0.79, 0.58), rim);
    vec3 _e70 = stone;
    stone = (_e70 + vec3(((0.032 * bands) - (0.1 * q.y))));
    vec3 _e73 = stone;
    col = _e73;
    float _e78 = _group_1_binding_0_fs.item.z;
    if ((_e78 > 0.5)) {
        float _e86 = disc((q + vec2(0.0, 0.025)), 0.8);
        float sheen = sin(((4.0 * q.x) + (5.3 * q.y)));
        vec3 nacre = mix(vec3(0.48, 0.29, 0.35), vec3(0.98, 0.82, 0.76), ((0.54 + (0.27 * sheen)) - (0.15 * q.y)));
        vec3 _e112 = stone;
        col = mix(_e112, nacre, _e86);
        vec2 gem = ((p_2 - vec2(0.04, 0.09)) / vec2(0.26));
        float _e126 = disc((gem - vec2(0.24, 0.28)), 1.04);
        vec3 _e131 = col;
        col = (_e131 * (1.0 - (0.36 * _e126)));
        float z = sqrt(max(0.0, (1.0 - dot(gem, gem))));
        float lighting = max(0.0, dot(vec3(gem, z), vec3(-0.42, -0.58, 0.69)));
        pearl = mix(vec3(0.53, 0.56, 0.65), vec3(1.0, 0.98, 0.87), lighting);
        float _e162 = disc((gem + vec2(0.28, 0.38)), 0.2);
        vec3 _e165 = pearl;
        pearl = (_e165 + vec3((0.26 * _e162)));
        vec3 _e168 = col;
        vec3 _e169 = pearl;
        float _e171 = disc(gem, 1.0);
        col = mix(_e168, _e169, _e171);
    }
    float _e178 = disc((q - vec2(0.09, 0.14)), 0.99);
    float shadow = (0.29 * _e178);
    vec3 _e181 = col;
    return vec4(((_e181 * _e36) + ((vec3(0.22, 0.17, 0.12) * shadow) * (1.0 - _e36))), (_e36 + (shadow * (1.0 - _e36))));
}

vec4 valve(vec2 p_1) {
    vec3 col_1 = vec3(0.0);
    float r = length(p_1);
    float a = atan(p_1.y, p_1.x);
    float _e22 = disc((p_1 - vec2(0.02, 0.05)), ((0.77 + (0.07 * sin((3.0 * a)))) + (0.035 * sin((7.0 * a)))));
    float grain = fract((sin(dot(floor((p_1 * 68.0)), vec2(42.1, 15.9))) * 421.7));
    col_1 = ((vec3(0.4, 0.43, 0.36) - vec3((p_1.y * 0.12))) + vec3((0.055 * grain)));
    vec3 _e48 = col_1;
    float _e54 = disc(p_1, 0.58);
    col_1 = mix(_e48, vec3(0.17, 0.22, 0.18), _e54);
    float _e59 = _group_1_binding_0_fs.item.z;
    float angle_1 = (a + (_e59 * 0.85));
    float _e74 = disc(p_1, 0.49);
    float spokes = ((1.0 - smoothstep(0.045, 0.082, (r * abs(sin((3.0 * angle_1)))))) * _e74);
    float ring = (1.0 - smoothstep(0.073, 0.105, abs((r - 0.48))));
    float bevel = ((0.6 + (0.32 * cos((a + 2.0)))) + (0.14 * cos((29.0 * (r - 0.46)))));
    vec3 _e99 = col_1;
    col_1 = mix(_e99, (vec3(0.86, 0.52, 0.25) * bevel), max(ring, spokes));
    vec3 _e107 = col_1;
    float _e118 = disc(p_1, 0.165);
    col_1 = mix(_e107, (vec3(0.86, 0.71, 0.43) - vec3((p_1.y * 0.37))), _e118);
    vec3 _e120 = col_1;
    float _e126 = disc(p_1, 0.085);
    col_1 = mix(_e120, vec3(0.16, 0.19, 0.16), _e126);
    vec3 _e128 = col_1;
    return vec4((_e128 * _e22), _e22);
}

void main() {
    vec2 uv = _vs2fs_location0;
    vec2 _e1 = local_point(uv);
    float _e7 = _group_1_binding_0_fs.item.x;
    vec2 p_3 = (((2.0 * _e1) / vec2(_e7)) - vec2(1.0));
    float _e16 = _group_1_binding_0_fs.item.y;
    if ((_e16 > 0.5)) {
        vec4 _e19 = valve(p_3);
        _fs2p_location0 = _e19;
        return;
    }
    vec4 _e20 = oyster(p_3);
    _fs2p_location0 = _e20;
    return;
}

