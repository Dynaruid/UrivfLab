// SPDX-License-Identifier: BSD-3-Clause
// A backdrop pass: mixes red and green through `channels` and scales blue by `gain` and by the
// pixels of a logical unit. Its parameter block has std140 offsets other than those of WGSL.
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

struct Parameters {
    channels: mat2x2f,
    @align(16) gain: f32,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> parameters: Parameters;

@fragment
fn shade(@location(0) uv: vec2f) -> @location(0) vec4f {
    let texel = textureSample(input_image, input_sampler, uv);
    let red_green = parameters.channels * texel.rg;
    return vec4f(red_green, parameters.gain * frame.scale * texel.b, texel.a);
}
