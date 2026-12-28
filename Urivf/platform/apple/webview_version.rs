// SPDX-License-Identifier: BSD-3-Clause
use objc2_foundation::{ns_string, NSBundle, NSString};

/// Reads the bundle version of the system's WebKit, whose user agent is frozen.
/// `tauri::webview_version` also unloads that bundle, which the running WebView uses.
pub(super) fn read() -> Option<String> {
    objc2::rc::autoreleasepool(|_| {
        let version = NSBundle::bundleWithIdentifier(ns_string!("com.apple.WebKit"))?
            .objectForInfoDictionaryKey(ns_string!("CFBundleVersion"))?;
        Some(version.downcast::<NSString>().ok()?.to_string())
    })
}
