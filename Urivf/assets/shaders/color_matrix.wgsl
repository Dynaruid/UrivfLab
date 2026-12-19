// SPDX-License-Identifier: BSD-3-Clause
// Skia's color matrix filter, for renderers that filter a backdrop in effect passes: a 4x5
// row-major matrix on unpremultiplied colors whose last column is in 0..255.
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

struct Parameters {
    // The 20 matrix values in order, four to an element.
    values: array<vec4f, 5>,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(1) @binding(0) var<uniform> parameters: Parameters;

fn value(index: u32) -> f32 {
    return parameters.values[index / 4u][index % 4u];
}

@fragment
fn shade(@location(0) uv: vec2f) -> @location(0) vec4f {
    let color = textureSampleLevel(input_image, input_sampler, uv, 0.0);
    var straight = vec4f(0.0, 0.0, 0.0, color.a);
    if (color.a > 0.0) {
        straight = vec4f(color.rgb / color.a, color.a);
    }
    var result = vec4f(0.0);
    for (var row = 0u; row < 4u; row++) {
        let base = row * 5u;
        let weights = vec4f(value(base), value(base + 1u), value(base + 2u), value(base + 3u));
        result[row] = clamp(dot(weights, straight) + value(base + 4u) / 255.0, 0.0, 1.0);
    }
    return vec4f(result.rgb * result.a, result.a);
}
