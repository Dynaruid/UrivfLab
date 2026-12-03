// SPDX-License-Identifier: BSD-3-Clause
use urivf_platform_core::BackendError;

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

#[cfg(test)]
mod tests {
    use super::posix_tag;
    use crate::locale_preferences::bounded;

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
