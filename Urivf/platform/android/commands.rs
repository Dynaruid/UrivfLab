// SPDX-License-Identifier: BSD-3-Clause
use crate::{allowed, Backend};
#[cfg(target_os = "android")]
use tauri::Manager;
use tauri::{
    ipc::{Channel, JavaScriptChannelId},
    Runtime, State, Webview,
};
use urivf_platform_core::BackendError;
#[cfg(target_os = "android")]
use urivf_platform_core::Value;

#[tauri::command]
pub(super) async fn watch_safe_area<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    subscription: String,
    on_change: Channel,
) -> Result<(), BackendError> {
    let features = allowed(&backend, &webview)?;
    #[cfg(target_os = "android")]
    if features.safe_area {
        return call(
            &webview,
            "watchSafeArea",
            serde_json::json!({
                "view": webview.label(), "subscription": subscription, "onChange": on_change,
            }),
        )
        .await;
    }
    #[cfg(not(target_os = "android"))]
    let _ = (features, subscription, on_change);
    Err(BackendError::new(
        "unsupported",
        "Native safe area is unavailable",
    ))
}

#[tauri::command]
pub(super) async fn unwatch_safe_area<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    subscription: String,
) -> Result<(), BackendError> {
    allowed(&backend, &webview)?;
    #[cfg(target_os = "android")]
    return call(
        &webview,
        "unwatchSafeArea",
        serde_json::json!({
            "view": webview.label(), "subscription": subscription,
        }),
    )
    .await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = subscription;
        Ok(())
    }
}

#[tauri::command]
pub(super) async fn dispatch_default_back<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
) -> Result<(), BackendError> {
    let features = allowed(&backend, &webview)?;
    #[cfg(target_os = "android")]
    if features.android_back == Some(true) {
        return call(&webview, "dispatchDefaultBack", Value::Null).await;
    }
    #[cfg(not(target_os = "android"))]
    let _ = features;
    Err(BackendError::new(
        "unsupported",
        "Android back is unavailable",
    ))
}

#[tauri::command]
pub(super) async fn set_android_back_handler<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    subscription: String,
    on_event: Option<JavaScriptChannelId>,
) -> Result<serde_json::Value, BackendError> {
    let features = allowed(&backend, &webview)?;
    #[cfg(target_os = "android")]
    if features.android_back == Some(true) {
        return call(
            &webview,
            "setBackHandler",
            serde_json::json!({
                "subscription": subscription,
                "onEvent": on_event.map(|id| id.channel_on::<R, Value>(webview.clone())),
            }),
        )
        .await;
    }
    #[cfg(not(target_os = "android"))]
    let _ = (features, subscription, on_event);
    Err(BackendError::new(
        "unsupported",
        "Android back is unavailable",
    ))
}

#[cfg(target_os = "android")]
pub(super) async fn call<R: Runtime, T: serde::de::DeserializeOwned>(
    webview: &Webview<R>,
    command: &str,
    input: Value,
) -> Result<T, BackendError> {
    webview
        .state::<tauri::plugin::PluginHandle<R>>()
        .run_mobile_plugin_with_webview_async(webview, command, input)
        .await
        .map_err(|error| BackendError::new("platform-error", error.to_string()))
}
