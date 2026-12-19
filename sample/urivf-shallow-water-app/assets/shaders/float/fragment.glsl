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
    vec4 body;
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

void main() {
    vec2 uv = _vs2fs_location0;
    vec3 col = vec3(0.0);
    float mask = 0.0;
    vec3 glass = vec3(0.0);
    vec4 body = _group_1_binding_0_fs.body;
    vec2 _e4 = local_point(uv);
    vec2 q = ((_e4 / vec2(body.x)) - vec2(1.0));
    float c = cos(body.z);
    float s = sin(body.z);
    vec2 p = vec2(((c * q.x) + (s * q.y)), ((-(s) * q.x) + (c * q.y)));
    float r = length(p);
    float a = atan(p.y, p.x);
    if ((body.y < 0.5)) {
        float band = ((r - 0.65) / 0.265);
        float z = sqrt(max(0.0, (1.0 - (band * band))));
        vec3 n = vec3(((q / vec2(max(r, 0.001))) * band), z);
        float lighting = (0.76 + (0.38 * dot(n, vec3(-0.48, -0.56, 0.67))));
        float strap = smoothstep(0.36, 0.44, cos((a * 4.0)));
        col = (mix(vec3(0.93, 0.29, 0.095), vec3(0.98, 0.94, 0.8), strap) * lighting);
        vec3 _e84 = col;
        col = (_e84 * (0.98 + (0.02 * cos((118.0 * r)))));
        mask = (1.0 - smoothstep(0.25, 0.285, abs((r - 0.65))));
        float rope = (1.0 - smoothstep(0.017, 0.045, abs(((r - 0.93) - (0.015 * cos((4.0 * a)))))));
        vec3 _e108 = col;
        col = mix(_e108, (vec3(0.56, 0.39, 0.19) * (0.85 + (0.15 * sin((73.0 * a))))), rope);
        float _e122 = mask;
        mask = max(_e122, rope);
    } else {
        mask = (1.0 - smoothstep(0.92, 0.97, r));
        float bevel = clamp((0.5 - dot(q, vec2(0.5, 0.72))), 0.0, 1.0);
        col = mix(vec3(0.11, 0.18, 0.17), vec3(0.68, 0.53, 0.28), bevel);
        vec3 _e147 = col;
        col = mix(_e147, vec3(0.17, 0.25, 0.23), (1.0 - smoothstep(0.73, 0.78, r)));
        float lens = (1.0 - smoothstep(0.55, 0.61, r));
        glass = mix(vec3(0.19, 0.33, 0.32), vec3(1.0, 0.78, 0.37), body.w);
        vec3 _e189 = glass;
        glass = (_e189 + vec3(((1.0 - smoothstep(0.04, 0.53, length((q + vec2(0.1))))) * (0.09 + (0.35 * body.w)))));
        vec3 _e192 = col;
        vec3 _e193 = glass;
        col = mix(_e192, _e193, lens);
        float cage = ((1.0 - smoothstep(0.028, 0.064, min(abs(p.x), abs(p.y)))) * smoothstep(0.3, 0.55, r));
        vec3 _e209 = col;
        col = mix(_e209, (vec3(0.42, 0.32, 0.18) + vec3((bevel * 0.14))), (cage * (1.0 - smoothstep(0.8, 0.86, r))));
    }
    vec3 _e225 = col;
    float _e226 = mask;
    float _e228 = mask;
    _fs2p_location0 = vec4((_e225 * _e226), _e228);
    return;
}

