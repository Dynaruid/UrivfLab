// SPDX-License-Identifier: BSD-3-Clause
use crate::{allowed, Backend, WindowFeatures};
use std::fs::File;
#[cfg(feature = "device-files")]
use std::io::{Read, Seek, SeekFrom};
use tauri::{Runtime, State, Url, Webview};
#[cfg(feature = "device-files")]
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions, SafeFilePath};
use urivf_platform_core::BackendError;

#[cfg(feature = "device-files")]
fn file_error(error: std::io::Error) -> BackendError {
    let code = match error.kind() {
        std::io::ErrorKind::PermissionDenied => "permission-denied",
        std::io::ErrorKind::NotFound => "unavailable",
        _ => "platform-error",
    };
    BackendError::new(code, error.to_string())
}

/// iOS lends a picked file to the app until this is dropped.
pub(super) struct Access {
    #[cfg(all(target_os = "ios", feature = "device-files"))]
    url: Option<objc2::rc::Retained<objc2_foundation::NSURL>>,
}

#[cfg(all(target_os = "ios", feature = "device-files"))]
impl Drop for Access {
    fn drop(&mut self) {
        if let Some(url) = &self.url {
            unsafe { url.stopAccessingSecurityScopedResource() };
        }
    }
}

#[cfg(feature = "device-files")]
impl Access {
    fn new(_source: &SafeFilePath) -> Self {
        Self {
            #[cfg(target_os = "ios")]
            url: match _source {
                SafeFilePath::Url(url) if url.scheme() == "file" => {
                    use objc2_foundation::{NSString, NSURL};
                    NSURL::URLWithString(&NSString::from_str(url.as_str()))
                        .filter(|url| unsafe { url.startAccessingSecurityScopedResource() })
                }
                _ => None,
            },
        }
    }
}

#[cfg(feature = "device-files")]
fn open<R: Runtime>(webview: &Webview<R>, path: &str) -> Result<(File, Access), BackendError> {
    let denied = || {
        BackendError::new(
            "permission-denied",
            "The path is outside the file picker scope",
        )
    };
    let scope = webview.try_fs_scope().ok_or_else(denied)?;
    let source: SafeFilePath = path.parse().map_err(|_| denied())?;
    let access = Access::new(&source);
    let scoped = if cfg!(target_os = "android")
        && matches!(&source, SafeFilePath::Url(url) if url.scheme() == "content")
    {
        // The content resolver enforces the document provider's URI grant.
        FilePath::from(source)
    } else {
        let path = source.into_path().map_err(|_| denied())?;
        if !path.is_absolute() || scope.is_forbidden(&path) {
            return Err(denied());
        }
        let canonical = std::fs::canonicalize(&path).map_err(file_error)?;
        if !scope.is_allowed(&canonical) {
            return Err(denied());
        }
        FilePath::Path(canonical)
    };
    let mut options = OpenOptions::new();
    options.read(true);
    let file = webview.fs().open(scoped, options).map_err(file_error)?;
    Ok((file, access))
}

#[cfg(feature = "device-files")]
fn read_range<R: Runtime>(
    webview: &Webview<R>,
    path: &str,
    offset: u64,
    length: usize,
) -> Result<Vec<u8>, BackendError> {
    let (mut file, _access) = open(webview, path)?;
    if offset != 0 {
        file.seek(SeekFrom::Start(offset)).map_err(file_error)?;
    }
    let mut bytes = Vec::with_capacity(length);
    file.take(length as u64)
        .read_to_end(&mut bytes)
        .map_err(file_error)?;
    Ok(bytes)
}

/// Opens a picked file to send it. A document without a size, such as one that its provider
/// writes while it is read, has no length.
pub(super) async fn open_upload<R: Runtime>(
    webview: &Webview<R>,
    features: &WindowFeatures,
    path: String,
) -> Result<(File, Option<u64>, Access), BackendError> {
    if !features.device_services.contains(&"files") {
        return Err(BackendError::new(
            "permission-denied",
            "File reading is disabled for this WebView",
        ));
    }
    #[cfg(feature = "device-files")]
    {
        let webview = webview.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let (file, access) = open(&webview, &path)?;
            let metadata = file.metadata().map_err(file_error)?;
            let length = metadata.is_file().then_some(metadata.len());
            Ok((file, length, access))
        })
        .await
        .map_err(|error| BackendError::new("platform-error", error.to_string()))?
    }
    #[cfg(not(feature = "device-files"))]
    {
        let _ = (webview, path);
        Err(BackendError::new(
            "unsupported",
            "File reading is unavailable",
        ))
    }
}

#[tauri::command]
pub(super) async fn device_file_name<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    uri: String,
) -> Result<Option<String>, BackendError> {
    if !allowed(&backend, &webview)?
        .device_services
        .contains(&"files")
    {
        return Err(BackendError::new(
            "permission-denied",
            "File metadata is disabled for this WebView",
        ));
    }
    if !Url::parse(&uri).is_ok_and(|url| url.scheme() == "content") {
        return Err(BackendError::new(
            "invalid-arguments",
            "Expected an Android content URI",
        ));
    }
    #[cfg(target_os = "android")]
    {
        #[derive(serde::Deserialize)]
        struct Name {
            name: Option<String>,
        }
        let selected: Name = crate::android::call(
            &webview,
            "deviceFileName",
            urivf_platform_core::json!({ "uri": uri }),
        )
        .await?;
        Ok(selected.name)
    }
    #[cfg(not(target_os = "android"))]
    Err(BackendError::new(
        "unsupported",
        "Android file metadata is unavailable",
    ))
}

#[tauri::command]
pub(super) async fn read_picked_file_range<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    path: String,
    offset: u64,
    length: usize,
) -> Result<tauri::ipc::Response, BackendError> {
    if !allowed(&backend, &webview)?
        .device_services
        .contains(&"files")
    {
        return Err(BackendError::new(
            "permission-denied",
            "File reading is disabled for this WebView",
        ));
    }
    #[cfg(feature = "device-files")]
    {
        if length > 1024 * 1024 || offset > 9_007_199_254_740_991 {
            return Err(BackendError::new(
                "invalid-arguments",
                "A file read range must be within 1 MiB",
            ));
        }
        let bytes = tauri::async_runtime::spawn_blocking(move || {
            read_range(&webview, &path, offset, length)
        })
        .await
        .map_err(|error| BackendError::new("platform-error", error.to_string()))??;
        Ok(tauri::ipc::Response::new(bytes))
    }
    #[cfg(not(feature = "device-files"))]
    {
        let _ = (path, offset, length);
        Err(BackendError::new(
            "unsupported",
            "File reading is unavailable",
        ))
    }
}
