// SPDX-License-Identifier: BSD-3-Clause
use urivf_platform_core::BackendError;

pub(super) fn read() -> Result<Vec<String>, BackendError> {
    use windows::{
        core::PWSTR,
        Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME},
    };

    let mut count = 0;
    let mut length = 0;
    let failed = || BackendError::new("unavailable", "Could not read preferred UI languages");
    unsafe { GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, None, &mut length) }
        .map_err(|_| failed())?;
    if length == 0 || length > 4096 {
        return Err(failed());
    }
    let mut names = vec![0u16; length as usize];
    unsafe {
        GetUserPreferredUILanguages(
            MUI_LANGUAGE_NAME,
            &mut count,
            Some(PWSTR(names.as_mut_ptr())),
            &mut length,
        )
    }
    .map_err(|_| failed())?;
    Ok(names
        .split(|character| *character == 0)
        .filter(|name| !name.is_empty())
        .filter_map(|name| String::from_utf16(name).ok())
        .collect())
}
