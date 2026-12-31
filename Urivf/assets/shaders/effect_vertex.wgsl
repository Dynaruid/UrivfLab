// SPDX-License-Identifier: BSD-3-Clause
// The fullscreen triangle of effect passes, with `uv` (0, 0) at row 0 of the output so the
// output holds its region bottom-up. Graphite and palettev draw every effect with it.
struct Varyings {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}

@vertex
fn vertex(@builtin(vertex_index) index: u32) -> Varyings {
    let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    var out: Varyings;
    out.position = vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
    out.uv = uv;
    return out;
}
