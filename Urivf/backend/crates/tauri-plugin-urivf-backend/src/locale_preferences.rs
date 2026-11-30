// SPDX-License-Identifier: BSD-3-Clause
#[cfg(not(target_os = "android"))]
use urivf_backend_core::BackendError;

pub(super) fn bounded(tags: Vec<String>) -> Vec<String> {
    let mut result = Vec::new();
    for tag in tags {
        if !tag.is_empty() && tag.len() <= 128 && !result.contains(&tag) {
            result.push(tag);
            if result.len() == 256 {
                break;
            }
        }
    }
    result
}

#[cfg(windows)]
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

#[cfg(target_os = "linux")]
pub(super) fn read() -> Result<Vec<String>, BackendError> {
    Ok(glib::language_names()
        .iter()
        .filter_map(|name| posix_tag(name.as_str()))
        .collect())
}

#[cfg(target_os = "linux")]
fn posix_tag(name: &str) -> Option<String> {
    let (base, modifier) = name.split_once('@').unwrap_or((name, ""));
    let base = base.split('.').next()?;
    if matches!(base, "" | "C" | "POSIX") {
        return None;
    }
    let script = match modifier {
        "latin" => "Latn",
        "cyrillic" => "Cyrl",
        _ => return Some(base.replace('_', "-")),
    };
    Some(match base.split_once('_') {
        Some((language, region)) => format!("{language}-{script}-{region}"),
        None => format!("{base}-{script}"),
    })
}

#[cfg(target_vendor = "apple")]
pub(super) fn read() -> Result<Vec<String>, BackendError> {
    Ok(objc2::rc::autoreleasepool(|_| {
        objc2_foundation::NSLocale::preferredLanguages()
            .to_vec()
            .into_iter()
            .map(|tag| tag.to_string())
            .collect()
    }))
}

#[cfg(not(any(
    windows,
    target_os = "linux",
    target_os = "android",
    target_vendor = "apple"
)))]
pub(super) fn read() -> Result<Vec<String>, BackendError> {
    Ok(Vec::new())
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{bounded, posix_tag};

    #[test]
    fn posix_preferences_preserve_script_region_and_order() {
        let native = [
            "sr_RS.UTF-8@latin",
            "sr_RS@latin",
            "ko_KR",
            "C.UTF-8",
            "POSIX",
        ];
        let tags = native.into_iter().filter_map(posix_tag).collect();
        assert_eq!(bounded(tags), ["sr-Latn-RS", "ko-KR"]);
    }
}
