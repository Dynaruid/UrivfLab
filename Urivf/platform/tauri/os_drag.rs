// SPDX-License-Identifier: BSD-3-Clause
use urivf_platform_core::BackendError;
use tauri::{Runtime, Webview};

#[cfg(target_os = "macos")]
#[path = "../macos/drag.rs"]
mod macos;
#[cfg(target_os = "macos")]
pub(super) use macos::on_event;

#[tauri::command]
pub async fn start_os_drag<R: Runtime>(
    webview: Webview<R>,
    text: Option<String>,
    uris: Vec<String>,
) -> Result<(), BackendError> {
    #[cfg(target_os = "macos")]
    return macos::start(webview, text, uris).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (webview, text, uris);
        Err(BackendError::new(
            "unsupported",
            "AppKit dragging is unavailable",
        ))
    }
}
