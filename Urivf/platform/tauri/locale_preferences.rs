// SPDX-License-Identifier: BSD-3-Clause
use tauri::{Runtime, Webview};
use urivf_platform_core::BackendError;

#[cfg(windows)]
#[path = "../windows/locales.rs"]
mod platform;
#[cfg(target_os = "linux")]
#[path = "../linux/locales.rs"]
mod platform;
#[cfg(target_vendor = "apple")]
#[path = "../apple/locales.rs"]
mod platform;

#[tauri::command]
pub(super) async fn preferred_locales<R: Runtime>(
    webview: Webview<R>,
) -> Result<Vec<String>, BackendError> {
    crate::verify_app_webview(&webview)?;
    #[cfg(target_os = "android")]
    {
        #[derive(serde::Deserialize)]
        struct Preferences {
            locales: Vec<String>,
        }
        let result: Preferences = crate::android::call(
            &webview,
            "preferredLocales",
            urivf_platform_core::Value::Null,
        )
        .await?;
        Ok(bounded(result.locales))
    }
    #[cfg(any(windows, target_os = "linux", target_vendor = "apple"))]
    {
        platform::read().map(bounded)
    }
    #[cfg(not(any(
        windows,
        target_os = "android",
        target_os = "linux",
        target_vendor = "apple"
    )))]
    {
        Ok(Vec::new())
    }
}

fn bounded(tags: Vec<String>) -> Vec<String> {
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
