// SPDX-License-Identifier: BSD-3-Clause
use urivf_platform_core::BackendError;

pub(super) fn read() -> Result<Vec<String>, BackendError> {
    Ok(objc2::rc::autoreleasepool(|_| {
        objc2_foundation::NSLocale::preferredLanguages()
            .to_vec()
            .into_iter()
            .map(|tag| tag.to_string())
            .collect()
    }))
}
