// SPDX-License-Identifier: BSD-3-Clause
// Blends two levels of a variable blur on Skia. Each is a shader of its own: a finer one that
// holds up to `interval.x` of the ramp's sigma, and a coarser one from `interval.y` on.
struct Parameters {
    region: vec4f,
    sigmas: vec2f,
    vertical: f32,
    // Turns the ramp's local sigma into the unit of `interval`.
    scale: f32,
    interval: vec2f,
    // 1 blends by the variance, 0 by the sigma.
    interpolate_variance: f32,
}

@group(0) @binding(0) var fine: texture_2d<f32>;
@group(0) @binding(1) var linear_sampler: sampler;
@group(0) @binding(3) var coarse: texture_2d<f32>;
@group(1) @binding(0) var<uniform> parameters: Parameters;

fn sample_fine(point: vec2f) -> vec4f {
    let uv = point / vec2f(textureDimensions(fine));
    return textureSampleLevel(fine, linear_sampler, uv, 0.0);
}

fn sample_coarse(point: vec2f) -> vec4f {
    let uv = point / vec2f(textureDimensions(coarse));
    return textureSampleLevel(coarse, linear_sampler, uv, 0.0);
}

fn blend(point: vec2f) -> vec4f {
    let ramp = ramp_sigma(point, parameters.region, parameters.sigmas, parameters.vertical);
    let sigma = ramp * parameters.scale;
    let low = parameters.interval.x;
    let high = parameters.interval.y;
    if (sigma <= low) {
        return sample_fine(point);
    }
    if (sigma >= high) {
        return sample_coarse(point);
    }
    var weight = (sigma - low) / (high - low);
    if (parameters.interpolate_variance > 0.5) {
        weight = (sigma * sigma - low * low) / (high * high - low * low);
    }
    return mix(sample_fine(point), sample_coarse(point), weight);
}
