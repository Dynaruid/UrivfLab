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
struct Beach {
    vec4 viewport;
    vec4 lamp;
    uvec4 packets[16];
    vec4 dx;
    vec4 dy;
    vec4 k;
    vec4 amp;
    vec4 phase;
    uint detailed_foam;
    uint detailed_reflections;
    uint refracted_sand_light;
};
struct Surface {
    vec3 wave;
    float shoal;
    float pinch;
};
const vec3 sun_ray = vec3(0.44, 0.1, -0.892);
const float air_to_water = 0.7501876;
const vec3 view = vec3(0.12, -0.36, 0.9252);
const vec3 shore_amplitude = vec3(11.0, 7.0, 3.5);

uniform highp sampler2D _group_0_binding_0_fs;

uniform Frame_block_0Fragment { Frame _group_0_binding_2_fs; };

uniform Beach_block_1Fragment { Beach _group_1_binding_0_fs; };

smooth in vec2 _vs2fs_location0;
layout(location = 0) out vec4 _fs2p_location0;

float hash(vec2 p) {
    vec3 v = fract((vec3(p.xyx) * vec3(0.1031, 0.103, 0.0973)));
    vec3 w = (v + vec3(dot(v, (v.yzx + vec3(33.33)))));
    return fract(((w.x + w.y) * w.z));
}

float noise(vec2 p_1) {
    vec2 c = floor(p_1);
    vec2 v_1 = fract(p_1);
    vec2 u = ((v_1 * v_1) * (vec2(3.0) - (2.0 * v_1)));
    float _e10 = hash(c);
    float _e15 = hash((c + vec2(1.0, 0.0)));
    float _e22 = hash((c + vec2(0.0, 1.0)));
    float _e26 = hash((c + vec2(1.0)));
    return mix(mix(_e10, _e15, u.x), mix(_e22, _e26, u.x), u.y);
}

vec4 waves(vec2 p_2) {
    vec2 tangent = vec2(0.8, -0.6);
    vec2 cross_shore = vec2(0.6, 0.8);
    float _e12 = _group_0_binding_2_fs.time;
    float bend = ((0.014 * dot(p_2, tangent)) - (0.28 * _e12));
    vec2 u_1 = (p_2 + (cross_shore * (17.0 * sin(bend))));
    vec4 _e23 = _group_1_binding_0_fs.k;
    vec4 _e26 = _group_1_binding_0_fs.dx;
    vec4 _e31 = _group_1_binding_0_fs.dy;
    vec4 _e38 = _group_1_binding_0_fs.phase;
    vec4 phase_1 = ((_e23 * ((_e26 * u_1.x) + (_e31 * u_1.y))) + _e38);
    vec4 c_1 = cos(phase_1);
    vec4 _e43 = _group_1_binding_0_fs.k;
    vec4 _e46 = _group_1_binding_0_fs.amp;
    vec4 steepness = (_e43 * _e46);
    vec4 _e50 = _group_1_binding_0_fs.amp;
    vec4 heights = (_e50 * (c_1 + ((0.5 * steepness) * (((2.0 * c_1) * c_1) - vec4(1.0)))));
    vec4 slopes = ((-(steepness) * sin(phase_1)) * (vec4(1.0) + ((2.0 * steepness) * c_1)));
    vec4 _e74 = _group_1_binding_0_fs.dx;
    vec4 _e78 = _group_1_binding_0_fs.dy;
    vec2 g = vec2(dot(slopes, _e74), dot(slopes, _e78));
    vec2 gradient = (g + (tangent * ((0.238 * cos(bend)) * dot(g, cross_shore))));
    return vec4(dot(heights, vec4(1.0)), gradient, dot(steepness, c_1));
}

vec3 normal_at(vec3 wave) {
    return normalize(vec3(-(wave.yz), 1.0));
}

vec3 packet_wave(float q, float side, vec2 dq, vec2 ds, float amplitude, float frequency) {
    if ((max(abs(q), abs(side)) >= 3.0)) {
        return vec3(0.0);
    }
    float env = (amplitude * exp(((-(q) * q) - (side * side))));
    float h_1 = (env * cos((frequency * q)));
    return vec3(h_1, ((-((((2.0 * q) * h_1) + ((frequency * env) * sin((frequency * q))))) * dq) - (((2.0 * side) * h_1) * ds)));
}

vec3 disturbance(vec2 d, vec2 pulse, vec4 shape) {
    float r = max(1.0, length(d));
    vec2 axis = (d / vec2(r));
    float along_3 = dot(axis, shape.xy);
    vec3 _e25 = packet_wave(((r - pulse.x) * shape.w), (along_3 - shape.z), (shape.w * axis), ((shape.xy - (along_3 * axis)) / vec2(r)), pulse.y, 3.2);
    return _e25;
}

vec3 disturbances(vec2 p_3) {
    vec3 wave_1 = vec3(0.0);
    int i = 0;
    bool loop_init = true;
    while(true) {
        if (!loop_init) {
            int _e50 = i;
            i = (_e50 + 1);
        }
        loop_init = false;
        int _e6 = i;
        float _e10 = _group_1_binding_0_fs.viewport.z;
        if ((_e6 < int(_e10))) {
        } else {
            break;
        }
        {
            int _e15 = i;
            uvec4 packet = _group_1_binding_0_fs.packets[_e15];
            vec4 _e22 = _group_1_binding_0_fs.viewport;
            vec2 center = (unpackUnorm2x16(packet.x) * _e22.xy);
            vec2 pulse_1 = (unpackUnorm2x16(packet.y) * vec2(256.0, 8.0));
            vec4 shape_1 = vec4(((unpackUnorm2x16(packet.z) * 8.0) - vec2(4.0)), (unpackUnorm2x16(packet.w) * vec2(4.0, 0.25)));
            vec3 _e46 = disturbance((p_3 - center), pulse_1, shape_1);
            vec3 _e47 = wave_1;
            wave_1 = (_e47 + _e46);
        }
    }
    vec3 _e52 = wave_1;
    return _e52;
}

vec2 ray_offset(vec3 ray, float depth) {
    return (ray.xy * (depth / -(ray.z)));
}

vec2 capillary_slope(vec2 p_4, float h) {
    float _e5 = _group_1_binding_0_fs.k.x;
    float _e18 = _group_0_binding_2_fs.time;
    vec2 phase_2 = (((_e5 * vec2(dot(p_4, vec2(5.9, 7.2)), dot(p_4, vec2(-5.2, 3.2)))) + (_e18 * vec2(1.24, -0.95))) + (h * vec2(0.045, -0.036)));
    float _e40 = _group_0_binding_2_fs.time;
    vec2 bend_1 = sin((vec2(dot(p_4, vec2(0.021, -0.016)), dot(p_4, vec2(0.016, 0.022))) + (_e40 * vec2(0.31, -0.24))));
    vec2 c_2 = (cos((phase_2 + bend_1)) * (vec2(0.78, 0.74) + (vec2(0.22, -0.26) * bend_1.yx)));
    return ((vec2(0.038, 0.047) * c_2.x) + (vec2(-0.048, 0.03) * c_2.y));
}

vec3 shore_phases(float along) {
    float _e8 = _group_0_binding_2_fs.time;
    return ((along * vec3(0.013, 0.038, 0.087)) + (_e8 * vec3(-0.38, -1.0, 0.72)));
}

float shore_at(vec2 centered, vec3 phase) {
    float _e9 = _group_1_binding_0_fs.viewport.w;
    return ((dot(centered, vec2(0.6, 0.8)) + _e9) + dot(shore_amplitude, sin(phase)));
}

float bed_depth(vec2 p_5, float shore) {
    float offshore = max(shore, 0.0);
    float _e23 = noise((p_5 * 0.007));
    return (((23.0 * (1.0 - exp((-(offshore) / 42.0)))) + (42.0 * (1.0 - exp((-(offshore) / 320.0))))) * (0.82 + (0.28 * _e23)));
}

Surface surface_at(vec2 p_6, float shore_1, float along_1) {
    float _e6 = _group_1_binding_0_fs.k.x;
    float shoal_k = (3.7 * _e6);
    float _e12 = _group_0_binding_2_fs.time;
    float shoal_phase = (((shore_1 * shoal_k) + (_e12 * 0.86)) + (1.65 * sin((along_1 * 0.012))));
    float shoal_band = (smoothstep(2.0, 14.0, shore_1) * (1.0 - smoothstep(25.0, 88.0, shore_1)));
    float shoal_1 = max(sin(shoal_phase), 0.0);
    float height = (((3.8 * shoal_band) * shoal_1) * shoal_1);
    float slope_1 = ((((7.6 * shoal_k) * shoal_band) * shoal_1) * cos(shoal_phase));
    vec4 _e44 = waves(p_6);
    vec3 _e45 = disturbances(p_6);
    vec3 wave_3 = ((_e44.xyz + _e45) + vec3(height, (vec2(0.6, 0.8) * slope_1)));
    float pinch = ((_e44.w + ((0.2 * shoal_band) * shoal_1)) + ((0.35 * length(_e45.yz)) * smoothstep(0.0, 2.0, _e45.x)));
    return Surface(wave_3, shoal_1, pinch);
}

vec2 optical_slope(vec2 p_7, vec3 wave_2) {
    vec2 _e5 = capillary_slope(p_7, wave_2.x);
    return (-(wave_2.yz) - _e5);
}

vec3 sun_beam(vec2 p_8, float depth_1) {
    vec4 _e4 = _group_1_binding_0_fs.viewport;
    vec2 centered_1 = (p_8 - (0.5 * _e4.xy));
    float along_4 = dot(centered_1, vec2(0.8, -0.6));
    vec3 _e13 = shore_phases(along_4);
    float _e14 = shore_at(centered_1, _e13);
    Surface _e15 = surface_at(p_8, _e14, along_4);
    vec3 wave_4 = _e15.wave;
    vec2 _e17 = optical_slope(p_8, wave_4);
    vec3 ray_1 = refract(normalize(sun_ray), normalize(vec3(_e17, 1.0)), air_to_water);
    float height_1 = (smoothstep(0.0, 12.0, depth_1) * wave_4.x);
    float area = max(0.0, (1.0 - dot(vec2(0.49327353, 0.11210762), _e17)));
    vec2 _e41 = ray_offset(ray_1, max(0.0, (depth_1 + height_1)));
    return vec3((p_8 + _e41), (area * smoothstep(0.0, 5.0, _e14)));
}

float glimmer(vec2 slope, vec3 half_vector, vec2 variance, vec2 footprint) {
    vec2 error = (slope - (half_vector.xy / vec2(half_vector.z)));
    vec2 width = (variance + footprint);
    return (sqrt(((variance.x * variance.y) / (width.x * width.y))) * exp((-0.5 * dot(error, (error / width)))));
}

float bubble_wall(vec2 p_9) {
    vec2 near = vec2(8.0);
    int y_1 = -1;
    int x_1 = 0;
    vec2 cell = floor(p_9);
    vec2 uv_2 = fract(p_9);
    bool loop_init_1 = true;
    while(true) {
        if (!loop_init_1) {
            int _e50 = y_1;
            y_1 = (_e50 + 1);
        }
        loop_init_1 = false;
        int _e8 = y_1;
        if ((_e8 <= 1)) {
        } else {
            break;
        }
        {
            x_1 = -1;
            bool loop_init_2 = true;
            while(true) {
                if (!loop_init_2) {
                    int _e47 = x_1;
                    x_1 = (_e47 + 1);
                }
                loop_init_2 = false;
                int _e13 = x_1;
                if ((_e13 <= 1)) {
                } else {
                    break;
                }
                {
                    int _e16 = x_1;
                    int _e18 = y_1;
                    vec2 tile = vec2(float(_e16), float(_e18));
                    vec2 id = (cell + tile);
                    float _e25 = hash(id);
                    float _e29 = hash((id + vec2(36.7)));
                    vec2 site = (((tile + vec2(0.1)) + (0.8 * vec2(_e25, _e29))) - uv_2);
                    float d_1 = dot(site, site);
                    float _e37 = near.x;
                    float _e40 = near.y;
                    float _e42 = near.x;
                    near = vec2(min(_e37, d_1), min(_e40, max(_e42, d_1)));
                }
            }
        }
    }
    float _e55 = near.y;
    float _e57 = near.x;
    float film = (1.0 - smoothstep(0.055, 0.36, (_e55 - _e57)));
    float _e65 = near.x;
    return (smoothstep(0.045, 0.29, _e65) * (0.36 + (0.64 * film)));
}

float beach_foam(float distance_, float along_2, float advance, float shoal, float pixel) {
    float wall = 0.0;
    if (((distance_ < (-16.0 - pixel)) || (distance_ > 156.0))) {
        return 0.0;
    }
    float t = _group_0_binding_2_fs.time;
    float _e23 = noise(vec2(((along_2 * 0.018) - (0.13 * t)), (distance_ * 0.029)));
    vec2 drift = vec2(((along_2 * 0.052) - (0.15 * t)), ((distance_ * 0.071) + (0.23 * t)));
    float _e37 = noise((2.7 * drift));
    wall = _e37;
    uint _e41 = _group_1_binding_0_fs.detailed_foam;
    if ((_e41 != 0u)) {
        float _e60 = bubble_wall((drift + vec2((1.8 * _e23), ((0.62 * sin(((drift.x * 0.61) + (t * 0.3)))) + (0.22 * _e37)))));
        wall = _e60;
    }
    float _e71 = wall;
    float front = ((((distance_ + 3.0) + (7.0 * advance)) + (7.0 * (_e23 - 0.5))) + (2.5 * (_e71 - 0.5)));
    float edge = smoothstep((-0.45 * pixel), (0.55 * pixel), front);
    float core = ((14.0 + (14.0 * _e23)) + (12.0 * advance));
    float head = (1.0 - smoothstep((core * 0.16), (core + 4.0), front));
    float width_1 = (((core + 55.0) + (32.0 * _e23)) + (28.0 * advance));
    float sheet = (1.0 - smoothstep((core * 0.7), width_1, distance_));
    float _e111 = wall;
    float _e121 = wall;
    float holes = (smoothstep(0.24, 0.74, ((_e23 + (0.44 * _e111)) + (0.25 * (_e37 - 0.5)))) * ((0.17 + (0.69 * _e121)) + (0.12 * _e37)));
    float breaker = ((smoothstep(0.7, 0.97, shoal) * smoothstep(0.34, 0.69, _e23)) * (1.0 - smoothstep(72.0, 150.0, distance_)));
    float _e148 = wall;
    float _e153 = wall;
    return (edge * max(mix((sheet * holes), ((0.69 + (0.14 * _e37)) + (0.16 * _e148)), head), ((breaker * _e153) * 0.72)));
}

void main() {
    vec2 uv = _vs2fs_location0;
    float flux = 0.0;
    int y = -1;
    int x = 0;
    vec4 sand_1 = texture(_group_0_binding_0_fs, vec2(uv));
    vec2 _e6 = _group_0_binding_2_fs.origin;
    uvec2 _e14 = _group_0_binding_2_fs.input_size;
    float _e19 = _group_0_binding_2_fs.scale;
    vec2 p_10 = (_e6 + ((vec2(uv.x, (1.0 - uv.y)) * vec2(_e14)) / vec2(_e19)));
    vec4 _e25 = _group_1_binding_0_fs.viewport;
    vec2 centered_2 = (p_10 - (0.5 * _e25.xy));
    vec3 _e34 = shore_phases(dot(centered_2, vec2(0.8, -0.6)));
    float _e35 = shore_at(centered_2, _e34);
    float _e41 = _group_1_binding_0_fs.lamp.w;
    if (((_e35 <= 0.0) || (_e41 <= 0.0))) {
        _fs2p_location0 = sand_1;
        return;
    }
    float _e45 = bed_depth(p_10, _e35);
    vec3 flat_ray = refract(normalize(sun_ray), vec3(0.0, 0.0, 1.0), air_to_water);
    vec2 _e54 = ray_offset(flat_ray, _e45);
    vec2 flat_entry = (p_10 - _e54);
    vec3 _e56 = sun_beam(flat_entry, _e45);
    vec2 entry = (flat_entry + (0.85 * (p_10 - _e56.xy)));
    float pitch = (4.0 + (0.075 * _e45));
    float sigma = (0.7 * pitch);
    bool loop_init_3 = true;
    while(true) {
        if (!loop_init_3) {
            int _e104 = y;
            y = (_e104 + 1);
        }
        loop_init_3 = false;
        int _e72 = y;
        if ((_e72 <= 1)) {
        } else {
            break;
        }
        {
            x = -1;
            bool loop_init_4 = true;
            while(true) {
                if (!loop_init_4) {
                    int _e101 = x;
                    x = (_e101 + 1);
                }
                loop_init_4 = false;
                int _e77 = x;
                if ((_e77 <= 1)) {
                } else {
                    break;
                }
                {
                    int _e80 = x;
                    int _e82 = y;
                    vec3 _e87 = sun_beam((entry + (pitch * vec2(float(_e80), float(_e82)))), _e45);
                    vec2 miss = ((_e87.xy - p_10) / vec2(sigma));
                    float _e98 = flux;
                    flux = (_e98 + (_e87.z * exp((-0.5 * dot(miss, miss)))));
                }
            }
        }
    }
    float _e107 = flux;
    float gain = clamp(((_e107 / (1.7208955 * 1.7208955)) - 1.0), -0.65, 2.5);
    float _e118 = _group_1_binding_0_fs.lamp.w;
    float direct = ((_e118 * smoothstep(1.5, 17.0, _e45)) * exp((-0.004 * _e45)));
    vec3 irradiance = (vec3(1.0) + ((direct * gain) * vec3(1.0, 0.96, 0.86)));
    _fs2p_location0 = vec4(min(vec3(sand_1.w), (sand_1.xyz * sqrt(irradiance))), sand_1.w);
    return;
}

