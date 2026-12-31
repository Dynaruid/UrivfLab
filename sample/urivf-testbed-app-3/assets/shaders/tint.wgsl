// SPDX-License-Identifier: BSD-3-Clause
// A layer filter that turns the color channels of its input by `amount`. Skia starts at
// `tint_local`. In the pass `frame.origin` is the local point at the top-left of the input and
// `frame.scale` its pixels per local unit; `uv` runs bottom-up over the output.
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

struct Parameters {
    amount: f32,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> parameters: Parameters;

// Skia's decal tiling: nothing outside the input.
fn sample_input(point: vec2f) -> vec4f {
    let at = (point - frame.origin) * frame.scale / vec2f(frame.input_size);
    if (any(at < vec2f(0.0)) || any(at > vec2f(1.0))) {
        return vec4f(0.0);
    }
    return textureSampleLevel(input_image, input_sampler, vec2f(at.x, 1.0 - at.y), 0.0);
}

fn tint_local(point: vec2f) -> vec4f {
    let pixel = sample_input(point);
    return vec4f(mix(pixel.rgb, pixel.brg, parameters.amount), pixel.a);
}

@fragment
fn tint(@location(0) uv: vec2f) -> @location(0) vec4f {
    let size = vec2f(frame.output_size);
    let center = floor(vec2f(uv.x, 1.0 - uv.y) * size) + 0.5;
    return tint_local(frame.origin + center * (vec2f(frame.input_size) / size) / frame.scale);
}
