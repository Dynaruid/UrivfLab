// SPDX-License-Identifier: BSD-3-Clause
// One axis of a Gaussian blur, for renderers that blur a backdrop in effect passes. `sigma` is
// in local units and `frame.scale` turns it into input pixels. Edges clamp.
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

struct Parameters {
    sigma: f32,
    // 0 blurs along x, 1 along y.
    axis: f32,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> parameters: Parameters;

fn texel(uv: vec2f) -> vec4f {
    return textureSampleLevel(input_image, input_sampler, uv, 0.0);
}

@fragment
fn blur(@location(0) uv: vec2f) -> @location(0) vec4f {
    let size = vec2f(frame.input_size);
    let sigma = parameters.sigma * frame.scale;
    if (sigma < 0.05) {
        return texel(uv);
    }
    let step = select(vec2f(1.0 / size.x, 0.0), vec2f(0.0, 1.0 / size.y), parameters.axis > 0.5);
    let radius = min(ceil(3.0 * sigma), 255.0);
    let falloff = -0.5 / (sigma * sigma);
    var total = texel(uv);
    var weights = 1.0;
    // Two texels through one bilinear fetch, at their weighted middle.
    for (var i = 1.0; i <= radius; i += 2.0) {
        let near = exp(falloff * i * i);
        let far = exp(falloff * (i + 1.0) * (i + 1.0));
        let weight = near + far;
        let offset = step * ((i * near + (i + 1.0) * far) / weight);
        total += (texel(uv + offset) + texel(uv - offset)) * weight;
        weights += 2.0 * weight;
    }
    return total / weights;
}
