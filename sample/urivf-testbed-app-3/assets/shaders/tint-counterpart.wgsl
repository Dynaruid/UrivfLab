// SPDX-License-Identifier: BSD-3-Clause
// The WGSL counterpart of tint.sksl, for renderers that cannot run SkSL. Its parameter block
// holds the SkSL uniforms in order.
struct Parameters {
    amount: f32,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(1) @binding(0) var<uniform> parameters: Parameters;

@fragment
fn tint(@location(0) uv: vec2f) -> @location(0) vec4f {
    let pixel = textureSample(input_image, input_sampler, uv);
    let tinted = vec3f(pixel.b, pixel.r, pixel.g);
    return vec4f(mix(pixel.rgb, tinted, parameters.amount), pixel.a);
}
