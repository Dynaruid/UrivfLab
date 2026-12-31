// SPDX-License-Identifier: BSD-3-Clause
// The sand of the beach, a paint. Skia starts at `sand_local`; the pass takes the local point of
// each output pixel from the frame block.
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

@group(0) @binding(2) var<uniform> frame: Frame;

/// The local point Skia passes: `uv` runs bottom-up over the output.
fn local_point(uv: vec2f) -> vec2f {
    return frame.origin + vec2f(uv.x, 1.0 - uv.y) * vec2f(frame.output_size) / frame.scale;
}

fn hash(cell: vec2f) -> f32 {
    var p = fract(cell.xyx * vec3f(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
}

fn noise(p: vec2f) -> f32 {
    let c = floor(p);
    var t = fract(p);
    t = t * t * (3.0 - 2.0 * t);
    return mix(mix(hash(c), hash(c + vec2f(1, 0)), t.x),
               mix(hash(c + vec2f(0, 1)), hash(c + vec2f(1, 1)), t.x), t.y);
}

fn sand_local(p: vec2f) -> vec4f {
    let dune = 0.65 * noise(p / vec2f(87, 63)) + 0.35 * noise(p / vec2f(36, 20));
    var sand = mix(vec3f(0.79, 0.66, 0.47), vec3f(0.97, 0.87, 0.68), dune);
    let drift = p.y * 0.17 + p.x * 0.067 + 3.2 * noise(p / 75.0);
    sand += (sin(drift) + 0.35 * sin(2.0 * drift)) * (dune - 0.27) * 0.063;
    let grain = p / vec2f(2.3, 1.8);
    let cell = floor(grain);
    let center = 0.25 + 0.5 * vec2f(hash(cell + 4.1), hash(cell + 23.7));
    let fleck = 1.0 - smoothstep(0.12, 0.47, length(fract(grain) - center));
    sand += fleck * (hash(cell) - 0.48) * 0.21 + (noise(p * 1.4) - 0.5) * 0.035;
    return vec4f(sand, 1.0);
}

@fragment
fn sand(@location(0) uv: vec2f) -> @location(0) vec4f {
    return sand_local(local_point(uv));
}
