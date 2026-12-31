// SPDX-License-Identifier: BSD-3-Clause
// A test paint that colors the four quadrants around a local point. Red above and left, yellow
// above and right, blue below and left, cyan below and right; a wrong origin, scale or flip
// moves the corners. Skia starts at `quadrants_local`.
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

struct Parameters {
    split: vec2f,
}

@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> parameters: Parameters;

fn quadrants_local(p: vec2f) -> vec4f {
    let right = select(0.0, 1.0, p.x >= parameters.split.x);
    let below = select(0.0, 1.0, p.y >= parameters.split.y);
    return vec4f(1.0 - below, right, below, 1.0);
}

@fragment
fn quadrants(@location(0) uv: vec2f) -> @location(0) vec4f {
    return quadrants_local(
        frame.origin + vec2f(uv.x, 1.0 - uv.y) * vec2f(frame.output_size) / frame.scale,
    );
}
