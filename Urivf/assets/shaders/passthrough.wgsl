// SPDX-License-Identifier: BSD-3-Clause
// What a layer filter without a program of its own draws on Skia: the input as it is.
@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;

fn sample_input(point: vec2f) -> vec4f {
    let uv = point / vec2f(textureDimensions(input_image));
    return textureSampleLevel(input_image, input_sampler, uv, 0.0);
}

fn pass_through(point: vec2f) -> vec4f {
    return sample_input(point);
}
