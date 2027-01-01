// SPDX-License-Identifier: BSD-3-Clause
//! Draws Urivf Web frames with palettev on a browser canvas, through WebGPU or WebGL2.
//!
//! `@urivf/palettev-web` loads this crate as WebAssembly. Frames arrive in the wire format of
//! `encodeFrame(format: 'web')`, so the SDK sends the same bytes it sends its render worker.

// Only the browser build calls into the frame reader; the host build runs its tests.
#![cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]

mod colr;
mod draws;
mod effect;
mod geometry;
mod outline;
mod paint;
mod clips;
mod pictures;
mod plan;
mod reduced;
mod scene;
mod shadow;
mod spares;
mod stamps;
mod store;
mod text;

// The codecs the Graphite renderer loads as a module of its own.
use urivf_image_codec as codec;
use urivf_frame_wire as wire;

#[cfg(target_arch = "wasm32")]
mod passes;
#[cfg(target_arch = "wasm32")]
mod resources;
#[cfg(target_arch = "wasm32")]
mod web;
