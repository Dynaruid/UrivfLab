// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.
//
// Written by tools/Urivf.FrameworkToTypeScript/generate-ink-sparkle-shader.ts
// from packages/flutter/lib/src/material/shaders/ink_sparkle.frag of Flutter
// 71e4717a61786faab4c7aa39825989305ed29e8a; do not edit.
// Skia starts at `ink_sparkle_local` with the floats of `Parameters` in the order of
// Flutter's uniforms. The pass takes the local point of each output pixel from the frame
// block.

struct Frame {
  input_size: vec2u,
  output_size: vec2u,
  origin: vec2f,
  scale: f32,
  time: f32,
}

// TODO(antrob): Put these in a more logical order (e.g. separate consts vs varying, etc)

struct Parameters {
  u_color: vec4f,
  // u_alpha, u_sparkle_alpha, u_blur, u_radius_scale
  u_composite_1: vec4f,
  u_center: vec2f,
  u_max_radius: f32,
  u_resolution_scale: vec2f,
  u_noise_scale: vec2f,
  u_noise_phase: f32,
  u_circle1: vec2f,
  u_circle2: vec2f,
  u_circle3: vec2f,
  u_rotation1: vec2f,
  u_rotation2: vec2f,
  u_rotation3: vec2f,
}

@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> parameters: Parameters;

const PI: f32 = 3.1415926535897932384626;
const PI_ROTATE_RIGHT: f32 = PI * 0.0078125;
const PI_ROTATE_LEFT: f32 = PI * -0.0078125;
const ONE_THIRD: f32 = 1./3.;
const TURBULENCE_SCALE: vec2f = vec2f(0.8);

// The mod of GLSL, whose result has the sign of `y`.
fn mod_floor(x: vec2f, y: vec2f) -> vec2f {
  return x - y * floor(x / y);
}

fn triangle_noise(n_in: vec2f) -> f32 {
  var n = n_in;
  n = fract(n * vec2f(5.3987, 5.4421));
  n += dot(n.yx, n.xy + vec2f(21.5351, 14.3137));
  let xy: f32 = n.x * n.y;
  return fract(xy * 95.4307) + fract(xy * 75.04961) - 1.0;
}

fn threshold(v: f32, l: f32, h: f32) -> f32 {
  return step(l, v) * (1.0 - step(h, v));
}

fn rotate2d(rad: vec2f) -> mat2x2f {
  return mat2x2f(rad.x, -rad.y, rad.y, rad.x);
}

fn soft_circle(uv: vec2f, xy: vec2f, radius: f32, blur: f32) -> f32 {
  let blur_half: f32 = blur * 0.5;
  let d: f32 = distance(uv, xy);
  return 1.0 - smoothstep(1.0 - blur_half, 1.0 + blur_half, d / radius);
}

fn soft_ring(uv: vec2f, xy: vec2f, radius: f32, thickness: f32, blur: f32) -> f32 {
  let circle_outer: f32 = soft_circle(uv, xy, radius + thickness, blur);
  let circle_inner: f32 = soft_circle(uv, xy, max(radius - thickness, 0.0), blur);
  return clamp(circle_outer - circle_inner, 0.0, 1.0);
}

fn circle_grid(resolution: vec2f, p_in: vec2f, xy: vec2f, rotation: vec2f, cell_diameter: f32) -> f32 {
  var p = p_in;
  p = rotate2d(rotation) * (xy - p) + xy;
  p = mod_floor(p, vec2f(cell_diameter)) / resolution;
  let cell_uv: f32 = cell_diameter / resolution.y * 0.5;
  let r: f32 = 0.65 * cell_uv;
  return soft_circle(p, vec2f(cell_uv), r, r * 50.0);
}

fn sparkle(uv: vec2f, t: f32) -> f32 {
  let n: f32 = triangle_noise(uv);
  var s: f32 = threshold(n, 0.0, 0.05);
  s += threshold(n + sin(PI * (t + 0.35)), 0.1, 0.15);
  s += threshold(n + sin(PI * (t + 0.7)), 0.2, 0.25);
  s += threshold(n + sin(PI * (t + 1.05)), 0.3, 0.35);
  return clamp(s, 0.0, 1.0) * 0.55;
}

fn turbulence(uv: vec2f) -> f32 {
  let uv_scale: vec2f = uv * TURBULENCE_SCALE;
  let g1: f32 = circle_grid(TURBULENCE_SCALE, uv_scale, parameters.u_circle1, parameters.u_rotation1, 0.17);
  let g2: f32 = circle_grid(TURBULENCE_SCALE, uv_scale, parameters.u_circle2, parameters.u_rotation2, 0.2);
  let g3: f32 = circle_grid(TURBULENCE_SCALE, uv_scale, parameters.u_circle3, parameters.u_rotation3, 0.275);
  let v: f32 = (g1 * g1 + g2 - g3) * 0.5;
  return clamp(0.45 + 0.8 * v, 0.0, 1.0);
}

fn ink_sparkle_local(p: vec2f) -> vec4f {
  let uv: vec2f = p * parameters.u_resolution_scale;
  let density_uv: vec2f = uv - mod_floor(p, parameters.u_noise_scale);
  let radius: f32 = parameters.u_max_radius * parameters.u_composite_1.w;
  let turbulence: f32 = turbulence(uv);
  let ring: f32 = soft_ring(p, parameters.u_center, radius, 0.05 * parameters.u_max_radius, parameters.u_composite_1.z);
  let sparkle: f32 = sparkle(density_uv, parameters.u_noise_phase) * ring * turbulence * parameters.u_composite_1.y;
  let wave_alpha: f32 = soft_circle(p, parameters.u_center, radius, parameters.u_composite_1.z) * parameters.u_composite_1.x * parameters.u_color.a;
  let wave_color: vec4f = vec4f(parameters.u_color.rgb * wave_alpha, wave_alpha);
  return mix(wave_color, vec4f(1.0), sparkle);
}

@fragment
fn ink_sparkle(@location(0) uv: vec2f) -> @location(0) vec4f {
  return ink_sparkle_local(
    frame.origin + vec2f(uv.x, 1.0 - uv.y) * vec2f(frame.output_size) / frame.scale,
  );
}
