// SPDX-License-Identifier: BSD-3-Clause
use urivf_platform_core::BackendError;
use objc2::{rc::Retained, MainThreadMarker};
use objc2_app_kit::NSWindow;
use tauri::{AppHandle, Runtime, Window};

pub(super) async fn on_main<R: Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    operation: impl FnOnce() -> Result<T, BackendError> + Send + 'static,
) -> Result<T, BackendError> {
    let (send, mut receive) = tauri::async_runtime::channel(1);
    app.run_on_main_thread(move || {
        let _ = send.try_send(operation());
    })
    .map_err(|error| BackendError::new("platform-error", error.to_string()))?;
    receive
        .recv()
        .await
        .ok_or_else(|| BackendError::new("unavailable", "The AppKit operation was interrupted"))?
}

pub(super) fn native_window<R: Runtime>(
    window: &Window<R>,
) -> Result<Retained<NSWindow>, BackendError> {
    let _main_thread = MainThreadMarker::new()
        .ok_or_else(|| BackendError::new("platform-error", "AppKit thread unavailable"))?;
    let pointer = window
        .ns_window()
        .map_err(|error| BackendError::new("unavailable", error.to_string()))?;
    // Tauri provides the live NSWindow on the UI thread.
    unsafe { Retained::retain(pointer.cast::<NSWindow>()) }
        .ok_or_else(|| BackendError::new("unavailable", "The AppKit window was closed"))
}
