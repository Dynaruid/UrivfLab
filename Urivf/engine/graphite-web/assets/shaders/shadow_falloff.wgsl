// SPDX-License-Identifier: BSD-3-Clause
struct Shadow {
    color: vec4f,
    correction: f32,
    table: f32,
}
@group(1) @binding(0) var<uniform> shadow: Shadow;

// Interpolated mesh coordinates. The analytic mesh samples the equivalent
// of Ganesh's 128-texel falloff table at texel centers. Color is premultiplied.
fn falloff(p: vec2f) -> vec4f {
    let t = clamp(shadow.correction * (1.0 - length(p)), 0.0, 1.0);
    let table_t = clamp((t * 128.0 - 0.5) / 127.0, 0.0, 1.0);
    let left = 1.0 - mix(t, table_t, shadow.table);
    return shadow.color * (exp(-4.0 * left * left) - 0.018);
}
