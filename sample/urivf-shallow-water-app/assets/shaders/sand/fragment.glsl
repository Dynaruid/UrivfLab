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
uniform Frame_block_0Fragment { Frame _group_0_binding_2_fs; };

smooth in vec2 _vs2fs_location0;
layout(location = 0) out vec4 _fs2p_location0;

vec2 local_point(vec2 uv_1) {
    vec2 _e3 = _group_0_binding_2_fs.origin;
    uvec2 _e11 = _group_0_binding_2_fs.output_size;
    float _e16 = _group_0_binding_2_fs.scale;
    return (_e3 + ((vec2(uv_1.x, (1.0 - uv_1.y)) * vec2(_e11)) / vec2(_e16)));
}

float hash(vec2 cell) {
    vec3 p = vec3(0.0);
    p = fract((cell.xyx * vec3(0.1031, 0.103, 0.0973)));
    vec3 _e9 = p;
    vec3 _e10 = p;
    vec3 _e16 = p;
    p = (_e16 + vec3(dot(_e9, (_e10.yzx + vec3(33.33)))));
    float _e20 = p.x;
    float _e22 = p.y;
    float _e25 = p.z;
    return fract(((_e20 + _e22) * _e25));
}

float noise(vec2 p_1) {
    vec2 t = vec2(0.0);
    vec2 c = floor(p_1);
    t = fract(p_1);
    vec2 _e4 = t;
    vec2 _e5 = t;
    vec2 _e7 = t;
    t = ((_e4 * _e5) * (vec2(3.0) - (2.0 * _e7)));
    float _e14 = hash(c);
    float _e19 = hash((c + vec2(1.0, 0.0)));
    float _e21 = t.x;
    float _e27 = hash((c + vec2(0.0, 1.0)));
    float _e32 = hash((c + vec2(1.0, 1.0)));
    float _e34 = t.x;
    float _e37 = t.y;
    return mix(mix(_e14, _e19, _e21), mix(_e27, _e32, _e34), _e37);
}

void main() {
    vec2 uv = _vs2fs_location0;
    vec3 sand_1 = vec3(0.0);
    vec2 _e1 = local_point(uv);
    float _e6 = noise((_e1 / vec2(87.0, 63.0)));
    float _e13 = noise((_e1 / vec2(36.0, 20.0)));
    float dune = ((0.65 * _e6) + (0.35 * _e13));
    sand_1 = mix(vec3(0.79, 0.66, 0.47), vec3(0.97, 0.87, 0.68), dune);
    float _e37 = noise((_e1 / vec2(75.0)));
    float drift = (((_e1.y * 0.17) + (_e1.x * 0.067)) + (3.2 * _e37));
    vec3 _e53 = sand_1;
    sand_1 = (_e53 + vec3((((sin(drift) + (0.35 * sin((2.0 * drift)))) * (dune - 0.27)) * 0.063)));
    vec2 grain = (_e1 / vec2(2.3, 1.8));
    vec2 cell_1 = floor(grain);
    float _e64 = hash((cell_1 + vec2(4.1)));
    float _e68 = hash((cell_1 + vec2(23.7)));
    vec2 center = (vec2(0.25) + (0.5 * vec2(_e64, _e68)));
    float fleck = (1.0 - smoothstep(0.12, 0.47, length((fract(grain) - center))));
    float _e83 = hash(cell_1);
    float _e91 = noise((_e1 * 1.4));
    vec3 _e97 = sand_1;
    sand_1 = (_e97 + vec3((((fleck * (_e83 - 0.48)) * 0.21) + ((_e91 - 0.5) * 0.035))));
    vec3 _e100 = sand_1;
    _fs2p_location0 = vec4(_e100, 1.0);
    return;
}

