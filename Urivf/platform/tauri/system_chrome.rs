// SPDX-License-Identifier: BSD-3-Clause
use crate::{allowed, Backend};
use serde::{Deserialize, Serialize};
use tauri::{Runtime, State, Webview};
use urivf_platform_core::BackendError;

#[derive(Deserialize, Serialize)]
#[serde(tag = "method", content = "arguments")]
pub(crate) enum SystemChromeRequest {
    #[serde(rename = "SystemChrome.setPreferredOrientations")]
    Orientations(Vec<DeviceOrientation>),
    #[serde(rename = "SystemChrome.setEnabledSystemUIMode")]
    Mode(SystemUiMode),
    #[serde(rename = "SystemChrome.setEnabledSystemUIOverlays")]
    Overlays(Vec<SystemUiOverlay>),
    #[serde(rename = "SystemChrome.restoreSystemUIOverlays")]
    Restore,
    #[serde(rename = "SystemChrome.setSystemUIOverlayStyle")]
    Style(OverlayStyle),
}

#[derive(Deserialize, Serialize)]
pub(crate) enum DeviceOrientation {
    #[serde(rename = "DeviceOrientation.portraitUp")]
    PortraitUp,
    #[serde(rename = "DeviceOrientation.portraitDown")]
    PortraitDown,
    #[serde(rename = "DeviceOrientation.landscapeLeft")]
    LandscapeLeft,
    #[serde(rename = "DeviceOrientation.landscapeRight")]
    LandscapeRight,
}

#[derive(Deserialize, Serialize)]
pub(crate) enum SystemUiMode {
    #[serde(rename = "SystemUiMode.edgeToEdge")]
    EdgeToEdge,
    #[serde(rename = "SystemUiMode.leanBack")]
    LeanBack,
    #[serde(rename = "SystemUiMode.immersive")]
    Immersive,
    #[serde(rename = "SystemUiMode.immersiveSticky")]
    ImmersiveSticky,
}

#[derive(Deserialize, PartialEq, Serialize)]
pub(crate) enum SystemUiOverlay {
    #[serde(rename = "SystemUiOverlay.top")]
    Top,
    #[serde(rename = "SystemUiOverlay.bottom")]
    Bottom,
}

#[derive(Deserialize, Serialize)]
pub(crate) enum Brightness {
    #[serde(rename = "Brightness.light")]
    Light,
    #[serde(rename = "Brightness.dark")]
    Dark,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OverlayStyle {
    pub status_bar_brightness: Option<Brightness>,
    status_bar_icon_brightness: Option<Brightness>,
    status_bar_color: Option<u32>,
    system_status_bar_contrast_enforced: Option<bool>,
    system_navigation_bar_color: Option<u32>,
    system_navigation_bar_divider_color: Option<u32>,
    system_navigation_bar_icon_brightness: Option<Brightness>,
    system_navigation_bar_contrast_enforced: Option<bool>,
}

#[tauri::command]
pub(super) async fn system_chrome<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    request: SystemChromeRequest,
) -> Result<(), BackendError> {
    let features = allowed(&backend, &webview)?;
    #[cfg(any(target_os = "android", target_os = "ios"))]
    if features.system_chrome {
        #[cfg(target_os = "ios")]
        return crate::system_chrome_ios::apply(&webview, request).await;
        #[cfg(target_os = "android")]
        return crate::android::call(
            &webview,
            "systemChrome",
            serde_json::to_value(request)
                .map_err(|error| BackendError::new("invalid-arguments", error.to_string()))?,
        )
        .await;
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let _ = (features, request);
    Err(BackendError::new(
        "unsupported",
        "SystemChrome is unavailable",
    ))
}
