// SPDX-License-Identifier: BSD-3-Clause
use std::ffi::CStr;

#[link(name = "android")]
extern "C" {
    fn ATrace_isEnabled() -> bool;
    fn ATrace_beginSection(name: *const std::ffi::c_char);
    fn ATrace_endSection();
}

/// Perfetto/atrace includes one CPU slice per engine operation when app tracing is enabled.
pub(crate) struct Section(bool);
impl Section {
    pub(crate) fn enter(name: &'static CStr) -> Self {
        // All supported Android targets have the API 23 NDK trace entry points.
        let enabled = unsafe { ATrace_isEnabled() };
        if enabled { unsafe { ATrace_beginSection(name.as_ptr()) }; }
        Self(enabled)
    }
}
impl Drop for Section {
    fn drop(&mut self) {
        if self.0 { unsafe { ATrace_endSection() }; }
    }
}
