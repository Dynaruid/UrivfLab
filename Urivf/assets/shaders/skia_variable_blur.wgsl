// SPDX-License-Identifier: BSD-3-Clause
// One axis of a variable blur as the Skia renderers draw it. A level is a shader that
// variable_blur_mix.wgsl blends with others, so it is written whole, and the pass is in local
// units. variable_blur.wgsl is palettev's: it writes each level times its share. Both take 15
// floats, and other ones.
struct Parameters {
    region: vec4f,
    // Sigma at the start and at the end of the ramp, in local units.
    sigmas: vec2f,
    // 1 ramps along y, 0 along x.
    vertical: f32,
    // The axis of the pass, of length one.
    direction: vec2f,
    // Pixels of the input to a local unit along `direction`.
    pixels_per_unit: f32,
    // Pixels of the canvas to a local unit along the ramp, which `band` is in.
    device_scale: f32,
    // Sigmas outside which the input passes through.
    band: vec2f,
    // 1 reads two taps through one bilinear fetch.
    paired: f32,
    // The largest local sigma the pass blurs with.
    sigma_cap: f32,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(1) @binding(0) var<uniform> parameters: Parameters;

fn sample_input(point: vec2f) -> vec4f {
    let uv = point / vec2f(textureDimensions(input_image));
    return textureSampleLevel(input_image, input_sampler, uv, 0.0);
}

fn blur(point: vec2f) -> vec4f {
    let center = sample_input(point);
    let ramp = ramp_sigma(point, parameters.region, parameters.sigmas, parameters.vertical);
    let sigma = min(ramp, parameters.sigma_cap);
    let device_sigma = sigma * parameters.device_scale;
    if (device_sigma < parameters.band.x || device_sigma > parameters.band.y) {
        return center;
    }
    let working = sigma * parameters.pixels_per_unit;
    if (working < 0.2) {
        return center;
    }
    let count = min(64.0, ceil(3.0 * working));
    let stride = parameters.direction * (3.0 * sigma / count);
    return gaussian_taps(point, center, stride, count, parameters.paired);
}
