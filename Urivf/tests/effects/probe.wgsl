// SPDX-License-Identifier: BSD-3-Clause
// A test effect: puts red and blue through `channels`, scales green by `gain`, and goes black
// when the frame block is missing. An upside-down input or output shows as swapped rows.
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

struct Parameters {
    // std140 gives each column 16 bytes and WGSL 8, so `gain` follows at another offset in
    // each layout: a renderer that binds the wrong one shows it.
    channels: mat2x2f,
    gain: f32,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> parameters: Parameters;

// Input and output UVs are bottom-up. Local image coordinates start at
// the top left. As with Skia decal, points outside the image are transparent.
fn sample_input(point: vec2f) -> vec4f {
    let at = (point - frame.origin) * frame.scale / vec2f(frame.input_size);
    if (any(at < vec2f(0.0)) || any(at > vec2f(1.0))) {
        return vec4f(0.0);
    }
    return textureSampleLevel(input_image, input_sampler, vec2f(at.x, 1.0 - at.y), 0.0);
}

fn filter_local(point: vec2f) -> vec4f {
    let texel = sample_input(point);
    let red_blue = parameters.channels * texel.rb;
    return vec4f(red_blue.x, texel.g * parameters.gain, red_blue.y, texel.a);
}

@fragment
fn shade(@location(0) uv: vec2f) -> @location(0) vec4f {
    let size = vec2f(frame.output_size);
    let center = floor(vec2f(uv.x, 1.0 - uv.y) * size) + 0.5;
    let point = frame.origin + center * (vec2f(frame.input_size) / size) / frame.scale;
    return filter_local(point) * min(frame.scale, 1.0);
}
