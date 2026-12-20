// SPDX-License-Identifier: BSD-3-Clause
// One axis of a Gaussian blur whose sigma ramps across `region`, for renderers that run a
// variable blur in effect passes: variable_blur.sksl with its ramp. The pass along the ramp
// runs first, so the pass across it reads rows of one sigma. `frame.origin` is the local point
// at the top-left of the input and `frame.scale` its pixels per local unit; `uv` runs bottom-up
// and edges clamp.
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
    // 0 blurs along x, 1 along y.
    axis: f32,
    // Local sigmas outside which the input passes through.
    band: vec2f,
    // 1 reads two taps through one bilinear fetch.
    paired: f32,
    // The share of the result that is written: it rises over `fade.xy` and falls over
    // `fade.zw` of the local sigma. Levels of one blur fade into each other and are added.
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
fn blur(@location(0) uv: vec2f) -> @location(0) vec4f {
    let sigma = sigma_at(local_point(uv));
    let share = share_at(sigma);
    let center = texel(uv);
    // The sigma in input pixels.
    let working = sigma * frame.scale;
    if (sigma < parameters.band.x || sigma > parameters.band.y || working < 0.2) {
        return center * share;
    }
    let size = vec2f(frame.input_size);
    let count = min(64.0, ceil(3.0 * working));
    let axis = select(vec2f(1.0 / size.x, 0.0), vec2f(0.0, 1.0 / size.y), parameters.axis > 0.5);
    let stride = axis * (3.0 * working / count);
    let z = 3.0 / count;
    var ratio = exp(-0.5 * z * z);
    let ratio_step = ratio * ratio;
    var weight = 1.0;
    var total = 1.0;
    var sum = center;
    let paired = parameters.paired > 0.5 && count >= 4.0;
    for (var index = 0; index < 64; index++) {
        let tap = select(f32(index) + 1.0, 2.0 * f32(index) + 1.0, paired);
        if (tap > count) {
            break;
        }
        weight *= ratio;
        ratio *= ratio_step;
        var combined = weight;
        var position = tap;
        // Linear sampling combines adjacent weights in a single texture read.
        if (paired && tap + 1.0 <= count) {
            weight *= ratio;
            ratio *= ratio_step;
            combined += weight;
            position += weight / combined;
        }
        let offset = stride * position;
        sum += (texel(uv + offset) + texel(uv - offset)) * combined;
        total += 2.0 * combined;
    }
    return sum / total * share;
}
