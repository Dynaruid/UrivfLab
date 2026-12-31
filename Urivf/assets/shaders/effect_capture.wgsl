// SPDX-License-Identifier: BSD-3-Clause
// Copies a region of a top-down texture into a bottom-up one, the input of an effect pass, for
// Graphite and palettev.
@group(0) @binding(0) var source: texture_2d<f32>;
// The region's left column and the row below its bottom, in `source`.
@group(0) @binding(1) var<uniform> corner: vec4i;

@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let at = vec2i(position.xy);
    return textureLoad(source, vec2i(corner.x + at.x, corner.y - 1 - at.y), 0);
}
