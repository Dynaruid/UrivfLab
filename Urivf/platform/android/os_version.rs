// SPDX-License-Identifier: BSD-3-Clause
use std::ffi::{c_char, c_int, CStr};

const PROP_VALUE_MAX: usize = 92;

extern "C" {
    fn __system_property_get(name: *const c_char, value: *mut c_char) -> c_int;
}

/// Reads the property behind `Build.VERSION.RELEASE`.
pub(super) fn read() -> Option<String> {
    let mut value: [c_char; PROP_VALUE_MAX] = [0; PROP_VALUE_MAX];
    let length =
        unsafe { __system_property_get(c"ro.build.version.release".as_ptr(), value.as_mut_ptr()) };
    if length <= 0 {
        return None;
    }
    let value = unsafe { CStr::from_ptr(value.as_ptr()) };
    value.to_str().ok().map(str::to_owned)
}
