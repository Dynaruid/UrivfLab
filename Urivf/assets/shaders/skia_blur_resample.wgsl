// SPDX-License-Identifier: BSD-3-Clause
// Halves or doubles a level of a variable blur on Skia, with the taps of a Dual Kawase blur.
// blur_resample.wgsl is palettev's: it averages the pixels it covers and weights the result.
struct Parameters {
    // One pixel of the input along its own x, then along its y, in local units.
    texel: vec4f,
    // 1 doubles the size, 0 halves it.
    upsample: f32,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(1) @binding(0) var<uniform> parameters: Parameters;

fn sample_input(point: vec2f) -> vec4f {
    let uv = point / vec2f(textureDimensions(input_image));
    return textureSampleLevel(input_image, input_sampler, uv, 0.0);
}

fn resample(point: vec2f) -> vec4f {
    let x = parameters.texel.xy;
    let y = parameters.texel.zw;
    if (parameters.upsample < 0.5) {
        let diagonals = sample_input(point + x + y) + sample_input(point + x - y) +
            sample_input(point - x + y) + sample_input(point - x - y);
        return (4.0 * sample_input(point) + diagonals) / 8.0;
    }
    let diagonals = sample_input(point + (x + y) * 0.5) + sample_input(point + (x - y) * 0.5) +
        sample_input(point - (x - y) * 0.5) + sample_input(point - (x + y) * 0.5);
    let edges = sample_input(point + x) + sample_input(point - x) +
        sample_input(point + y) + sample_input(point - y);
    return (2.0 * diagonals + edges) / 12.0;
}
