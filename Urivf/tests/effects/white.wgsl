// SPDX-License-Identifier: BSD-3-Clause
// A test paint for Skia alone: a renderer that runs no SkSL has no program to draw it with.
fn white(point: vec2f) -> vec4f {
    return vec4f(1.0);
}
