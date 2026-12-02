// SPDX-License-Identifier: BSD-3-Clause
pub mod document;
pub mod paragraph;
pub mod semantics_text;
#[cfg(feature = "native-paragraph")]
pub mod skia_paragraph;
pub mod text_geometry;
pub mod trackpad;

const MAX_COUNTER: u64 = (1 << 53) - 1;
