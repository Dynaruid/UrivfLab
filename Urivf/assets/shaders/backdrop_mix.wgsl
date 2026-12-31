// SPDX-License-Identifier: BSD-3-Clause
struct Parameters {
    opacity: f32,
}
@group(1) @binding(0) var<uniform> parameters: Parameters;
@group(0) @binding(0) var original: texture_2d<f32>;
@group(0) @binding(1) var linear_sampler: sampler;
@group(0) @binding(3) var filtered: texture_2d<f32>;

// Skia-only inputs. Each shader owns its local matrix, pixel centers and
// tile mode. The texture views below describe top-left, unit-scale images.
fn sample_original(point: vec2f) -> vec4f {
    let uv = point / vec2f(textureDimensions(original));
    return textureSampleLevel(original, linear_sampler, uv, 0.0);
}

fn sample_filtered(point: vec2f) -> vec4f {
    let uv = point / vec2f(textureDimensions(filtered));
    return textureSampleLevel(filtered, linear_sampler, uv, 0.0);
}

fn blend(point: vec2f) -> vec4f {
    return mix(sample_original(point), sample_filtered(point), parameters.opacity);
}
