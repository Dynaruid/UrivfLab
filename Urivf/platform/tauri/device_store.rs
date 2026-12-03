// SPDX-License-Identifier: BSD-3-Clause
use crate::{allowed, Backend};
use tauri::{Runtime, State, Webview};
use urivf_platform_core::{BackendError, BackendResult, Value};

#[derive(serde::Deserialize)]
#[serde(tag = "operation", rename_all = "lowercase")]
pub(super) enum StoreInput {
    Get { key: String },
    Set { key: String, value: Value },
    Remove { key: String },
}

#[tauri::command]
pub(super) async fn device_store<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    input: StoreInput,
) -> BackendResult {
    if !allowed(&backend, &webview)?
        .device_services
        .contains(&"store")
    {
        return Err(BackendError::new(
            "permission-denied",
            "Device store is disabled for this WebView",
        ));
    }
    let key = match &input {
        StoreInput::Get { key } | StoreInput::Set { key, .. } | StoreInput::Remove { key } => key,
    };
    if key.trim().is_empty() || key.contains('\0') || key.encode_utf16().count() > 200 {
        return Err(BackendError::new(
            "invalid-arguments",
            "Invalid device store key",
        ));
    }
    #[cfg(feature = "device-store")]
    {
        use tauri_plugin_store::StoreExt;
        let map_error = |error: tauri_plugin_store::Error| {
            BackendError::new("storage-error", error.to_string())
        };
        let store = webview
            .store_builder("urivf-device-store.json")
            .disable_auto_save()
            .build()
            .map_err(map_error)?;
        match input {
            StoreInput::Get { key } => {
                let value = store.get(&key);
                return Ok(urivf_platform_core::json!({ "found": value.is_some(), "value": value }));
            }
            StoreInput::Set { key, value } => store.set(key, value),
            StoreInput::Remove { key } => {
                store.delete(key);
            }
        }
        store.save().map_err(map_error)?;
        Ok(Value::Null)
    }
    #[cfg(not(feature = "device-store"))]
    {
        if let StoreInput::Set { value, .. } = input {
            drop(value);
        }
        Err(BackendError::new(
            "unsupported",
            "Device store plugin is unavailable",
        ))
    }
}
