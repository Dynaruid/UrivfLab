// SPDX-License-Identifier: BSD-3-Clause
use reqwest::Certificate;
use std::fs;

/// Android 14 moved the certificates into an updatable module and keeps the older folder.
const STORES: [&str; 2] = [
    "/apex/com.android.conscrypt/cacerts",
    "/system/etc/security/cacerts",
];

/// The certificates that Android trusts, without those the user installed. With none, the client
/// refuses every server.
pub(super) fn system_roots() -> Vec<Certificate> {
    STORES
        .iter()
        .map(|store| {
            fs::read_dir(store)
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(|entry| fs::read(entry.path()).ok())
                .filter_map(|pem| Certificate::from_pem(&pem).ok())
                .collect::<Vec<_>>()
        })
        .find(|roots| !roots.is_empty())
        .unwrap_or_default()
}
