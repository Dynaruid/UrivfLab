// SPDX-License-Identifier: BSD-3-Clause
// The sigma of a variable blur at a local point: `sigmas.x` at the start of `region`, `sigmas.y`
// at its end, along y where `vertical` is 1 and along x where it is 0.
fn ramp_sigma(point: vec2f, region: vec4f, sigmas: vec2f, vertical: f32) -> f32 {
    let position = (point - region.xy) / max(region.zw, vec2f(0.001));
    let along = clamp(select(position.x, position.y, vertical > 0.5), 0.0, 1.0);
    return mix(sigmas.x, sigmas.y, along);
}
