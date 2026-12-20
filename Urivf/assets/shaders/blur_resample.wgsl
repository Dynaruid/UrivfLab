// SPDX-License-Identifier: BSD-3-Clause
// Draws the input at another size, for the levels of a variable blur: a smaller output
// averages the input pixels each of its pixels covers, up to four along an axis, and a larger
// one interpolates. The result is weighted by the level's share at each pixel, as
// variable_blur.wgsl gives it. `uv` runs bottom-up and edges clamp.
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

struct Parameters {
    region: vec4f,
    // Sigma at the start and at the end of the ramp, in local units.
    sigmas: vec2f,
    // 1 ramps along y, 0 along x.
    vertical: f32,
    // The share rises over `fade.xy` and falls over `fade.zw` of the local sigma.
    fade: vec4f,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> parameters: Parameters;

fn texel(uv: vec2f) -> vec4f {
    return textureSampleLevel(input_image, input_sampler, uv, 0.0);
}

// `frame.scale` counts along x, and a reduced size is rounded up along each axis apart, so
// the x ratio places both axes: passes that write the same size then find the same point for
// a pixel, whatever size they read.
fn local_point(uv: vec2f) -> vec2f {
    let size = vec2f(frame.output_size);
    let pixel = floor(vec2f(uv.x, 1.0 - uv.y) * size) + vec2f(0.5);
    return frame.origin + pixel * (f32(frame.input_size.x) / size.x) / frame.scale;
}

fn sigma_at(point: vec2f) -> f32 {
    let region = parameters.region;
    let position = (point - region.xy) / max(region.zw, vec2f(0.001));
    let along = clamp(select(position.x, position.y, parameters.vertical > 0.5), 0.0, 1.0);
    return mix(parameters.sigmas.x, parameters.sigmas.y, along);
}

fn share_at(sigma: f32) -> f32 {
    let fade = parameters.fade;
    let rise = clamp((sigma - fade.x) / max(fade.y - fade.x, 0.000001), 0.0, 1.0);
    let fall = clamp((sigma - fade.z) / max(fade.w - fade.z, 0.000001), 0.0, 1.0);
    return rise * (1.0 - fall);
}

@fragment
fn resample(@location(0) uv: vec2f) -> @location(0) vec4f {
    let input = vec2f(frame.input_size);
    let ratio = input / vec2f(frame.output_size);
    // Four bilinear reads a quarter of the covered pixels from the middle average them all.
    let reach = select(vec2f(0.0), ratio * 0.25, ratio > vec2f(1.0)) / input;
    let color = (texel(uv + reach) + texel(uv - reach) +
        texel(uv + vec2f(reach.x, -reach.y)) + texel(uv + vec2f(-reach.x, reach.y))) * 0.25;
    return color * share_at(sigma_at(local_point(uv)));
}
