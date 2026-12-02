// SPDX-License-Identifier: BSD-3-Clause
#[cfg(all(windows, feature = "win32-input"))]
pub mod acp;
#[cfg(all(windows, feature = "win32-input"))]
pub mod backing_audit;
pub mod document;
pub mod frame_lease;
#[cfg(all(windows, feature = "win32-input"))]
pub mod input_trace;
pub mod paragraph;
pub mod semantics_text;
#[cfg(feature = "native-paragraph")]
pub mod skia_paragraph;
#[cfg(all(windows, feature = "win32-input"))]
pub mod text_data;
pub mod text_geometry;
pub mod trackpad;
#[cfg(all(windows, feature = "win32-input"))]
pub mod tsf;
#[cfg(all(windows, feature = "win32-input"))]
pub mod win32_input;

const MAX_COUNTER: u64 = (1 << 53) - 1;
