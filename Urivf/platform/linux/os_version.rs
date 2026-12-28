// SPDX-License-Identifier: BSD-3-Clause

/// Reads the name and version of the distribution, such as `Ubuntu 26.04 LTS`.
pub(super) fn read() -> Option<String> {
    ["/etc/os-release", "/usr/lib/os-release"]
        .into_iter()
        .find_map(|file| std::fs::read_to_string(file).ok())
        .and_then(|release| pretty_name(&release))
}

fn pretty_name(release: &str) -> Option<String> {
    let name = release
        .lines()
        .find_map(|line| line.strip_prefix("PRETTY_NAME="))?
        .trim()
        .trim_matches(['"', '\'']);
    (!name.is_empty()).then(|| name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::pretty_name;

    #[test]
    fn the_distribution_name_is_read_without_its_quotes() {
        for (release, name) in [
            (
                "ID=ubuntu\nPRETTY_NAME=\"Ubuntu 26.04 LTS\"\n",
                Some("Ubuntu 26.04 LTS"),
            ),
            ("PRETTY_NAME=Alpine\n", Some("Alpine")),
            ("PRETTY_NAME=\"\"\n", None),
            ("NAME=Debian\n", None),
        ] {
            assert_eq!(pretty_name(release).as_deref(), name);
        }
    }
}
