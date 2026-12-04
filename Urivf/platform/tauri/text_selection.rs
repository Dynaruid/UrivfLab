// SPDX-License-Identifier: BSD-3-Clause
use crate::{allowed, Backend};
use tauri::{Runtime, State, Webview};
use urivf_platform_core::BackendError;

#[cfg(target_vendor = "apple")]
#[path = "../apple/selection_menu.rs"]
mod apple;

#[tauri::command]
pub(super) async fn text_selection<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    request: serde_json::Value,
    on_event: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<serde_json::Value, BackendError> {
    let _features = allowed(&backend, &webview)?;
    #[cfg(target_os = "android")]
    return crate::android::call(
        &webview,
        "textSelection",
        serde_json::json!({
            "request": request,
            "onEvent": on_event.map(|id| id.channel_on::<R, serde_json::Value>(webview.clone())),
        }),
    )
    .await;
    #[cfg(target_vendor = "apple")]
    return apple::handle(webview, _features, request, on_event).await;
    #[cfg(not(any(target_os = "android", target_vendor = "apple")))]
    {
        let _ = (_features, request, on_event);
        Err(BackendError::new(
            "unsupported",
            "Native text selection is unavailable",
        ))
    }
}
