// SPDX-License-Identifier: BSD-3-Clause
// A blur of 25 taps that reads nothing outside `region`, whose sigma may ramp across it. Skia
// starts at `blur_local`. In the pass `frame.origin` is the local point at the top-left of the
// input and `frame.scale` its pixels per local unit; `uv` runs bottom-up over the output.
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

struct Parameters {
    region: vec4f,
    sigmas: vec4f,
    axis: f32,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> parameters: Parameters;

fn local_point(uv: vec2f) -> vec2f {
    // Interpolated UV error must not move a tap across the half-open region boundary.
    let size = vec2f(frame.output_size);
    let pixel = floor(vec2f(uv.x, 1.0 - uv.y) * size) + vec2f(0.5);
    return frame.origin + pixel * (vec2f(frame.input_size) / size) / frame.scale;
}

// Skia's decal tiling: nothing outside the input.
fn eval_input(point: vec2f) -> vec4f {
    let at = (point - frame.origin) * frame.scale / vec2f(frame.input_size);
    if (any(at < vec2f(0.0)) || any(at > vec2f(1.0))) {
        return vec4f(0.0);
    }
    return textureSampleLevel(input_image, input_sampler, vec2f(at.x, 1.0 - at.y), 0.0);
}

// `slack` moves the point a tap is tested against the half-open region with, and no sample.
fn blur_at(point: vec2f, slack: f32) -> vec4f {
    let region = parameters.region;
    let location = (point - region.xy) / max(region.zw, vec2f(0.001));
    var t = 0.0;
    if (parameters.axis >= 0.0) {
        t = clamp(select(location.y, location.x, parameters.axis < 0.5), 0.0, 1.0);
    }
    let sigma = mix(parameters.sigmas.xy, parameters.sigmas.zw, t);
    var total = vec4f(0.0);
    var weight_sum = 0.0;
    for (var y = -2; y <= 2; y++) {
        for (var x = -2; x <= 2; x++) {
            let tap = vec2f(f32(x), f32(y));
            let sample_point = point + tap * sigma * 1.25;
            let tested = sample_point + vec2f(slack);
            if (all(tested >= region.xy) && all(tested < region.xy + region.zw)) {
                let weight = exp(-0.78125 * dot(tap, tap));
                total += eval_input(sample_point) * weight;
                weight_sum += weight;
            }
        }
    }
    if (weight_sum > 0.0) {
        return total / weight_sum;
    }
    return vec4f(0.0);
}

@fragment
fn blur(@location(0) uv: vec2f) -> @location(0) vec4f {
    // The middle of a pixel, which needs no slack.
    return blur_at(local_point(uv), 0.0);
}

// Skia interpolates `point`, which may put a tap on the wrong side of an edge it lies on.
fn blur_local(point: vec2f) -> vec4f {
    return blur_at(point, 0.0001);
}
