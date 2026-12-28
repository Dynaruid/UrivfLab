// SPDX-License-Identifier: BSD-3-Clause
//! Draws Urivf Web frames with Skia Graphite on a browser canvas, through WebGPU.
//!
//! `curve`, `effect`, `program` and `spec` work on what the SDK writes and know nothing of Skia;
//! the rest draws it and exists for the browser alone. The commands mean what they mean to the Ganesh
//! renderer (`engine/skia-web/src/replay.ts`), which is this one's reference.

// On the host only the tests use what the browser modules use.
#![cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]

mod curve;
mod effect;
mod program;
mod spec;

#[cfg(target_arch = "wasm32")]
mod codec;
#[cfg(target_arch = "wasm32")]
mod gpu;
#[cfg(target_arch = "wasm32")]
mod paint;
#[cfg(target_arch = "wasm32")]
mod painter;
#[cfg(target_arch = "wasm32")]
mod passes;
#[cfg(target_arch = "wasm32")]
mod path;
#[cfg(target_arch = "wasm32")]
mod resources;
#[cfg(target_arch = "wasm32")]
mod scene;
#[cfg(target_arch = "wasm32")]
mod text;
#[cfg(target_arch = "wasm32")]
mod variable_blur;
#[cfg(target_arch = "wasm32")]
mod web;

use urivf_frame_wire as wire;
