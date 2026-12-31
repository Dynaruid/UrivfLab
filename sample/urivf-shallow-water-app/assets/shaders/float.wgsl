// SPDX-License-Identifier: BSD-3-Clause
// A life ring or a lamp buoy seen from above, a paint. Skia starts at `float_local`; the pass
// takes the local point of each output pixel from the frame block.
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

struct Parameters {
    body: vec4f, // radius, kind (0 = ring), rotation, lamp power
}

@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> parameters: Parameters;

fn local_point(uv: vec2f) -> vec2f {
    return frame.origin + vec2f(uv.x, 1.0 - uv.y) * vec2f(frame.output_size) / frame.scale;
}

fn float_local(pos: vec2f) -> vec4f {
    let body = parameters.body;
    let q = pos / body.x - 1.0;
    let c = cos(body.z);
    let s = sin(body.z);
    let p = vec2f(c*q.x + s*q.y, -s*q.x + c*q.y);
    let r = length(p);
    let a = atan2(p.y, p.x);
    var col: vec3f;
    var mask: f32;
    if (body.y < 0.5) {
        let band = (r - 0.65) / 0.265;
        let z = sqrt(max(0.0, 1.0 - band * band));
        let n = vec3f(q / max(r, 0.001) * band, z);
        let lighting = 0.76 + 0.38 * dot(n, vec3f(-0.48, -0.56, 0.67));
        let strap = smoothstep(0.36, 0.44, cos(a * 4.0));
        col = mix(vec3f(0.93, 0.29, 0.095), vec3f(0.98, 0.94, 0.80), strap) * lighting;
        col *= 0.98 + 0.02 * cos(118.0 * r);
        mask = 1.0 - smoothstep(0.25, 0.285, abs(r - 0.65));
        let rope = 1.0 - smoothstep(0.017, 0.045, abs(r - 0.93 - 0.015 * cos(4.0*a)));
        col = mix(col, vec3f(0.56, 0.39, 0.19) * (0.85 + 0.15 * sin(73.0*a)), rope);
        mask = max(mask, rope);
    } else {
        mask = 1.0 - smoothstep(0.92, 0.97, r);
        let bevel = clamp(0.5 - dot(q, vec2f(0.50, 0.72)), 0.0, 1.0);
        col = mix(vec3f(0.11, 0.18, 0.17), vec3f(0.68, 0.53, 0.28), bevel);
        col = mix(col, vec3f(0.17, 0.25, 0.23), 1.0 - smoothstep(0.73, 0.78, r));
        let lens = 1.0 - smoothstep(0.55, 0.61, r);
        var glass = mix(vec3f(0.19, 0.33, 0.32), vec3f(1.0, 0.78, 0.37), body.w);
        glass += (1.0 - smoothstep(0.04, 0.53, length(q + vec2f(0.10)))) * (0.09 + 0.35 * body.w);
        col = mix(col, glass, lens);
        let cage = (1.0 - smoothstep(0.028, 0.064, min(abs(p.x), abs(p.y)))) * smoothstep(0.30, 0.55, r);
        col = mix(col, vec3f(0.42, 0.32, 0.18) + bevel * 0.14, cage * (1.0 - smoothstep(0.8, 0.86, r)));
    }
    return vec4f(col * mask, mask);
}

@fragment
fn float_body(@location(0) uv: vec2f) -> @location(0) vec4f {
    return float_local(local_point(uv));
}
