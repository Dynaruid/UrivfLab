// SPDX-License-Identifier: BSD-3-Clause
use urivf_backend_core::BackendError;
use std::io::{Read, Seek, SeekFrom};
use tauri::{Runtime, Webview};
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions, SafeFilePath};

fn file_error(error: std::io::Error) -> BackendError {
    let code = match error.kind() {
        std::io::ErrorKind::PermissionDenied => "permission-denied",
        std::io::ErrorKind::NotFound => "unavailable",
        _ => "platform-error",
    };
    BackendError::new(code, error.to_string())
}

pub(super) fn read_range<R: Runtime>(
    webview: &Webview<R>,
    path: &str,
    offset: u64,
    length: usize,
) -> Result<Vec<u8>, BackendError> {
    let denied = || {
        BackendError::new(
            "permission-denied",
            "The path is outside the file picker scope",
        )
    };
    let scope = webview.try_fs_scope().ok_or_else(denied)?;
    let source: SafeFilePath = path.parse().map_err(|_| denied())?;
    #[cfg(target_os = "ios")]
    let security_url = match &source {
        SafeFilePath::Url(url) if url.scheme() == "file" => {
            use objc2_foundation::{NSString, NSURL};
            NSURL::URLWithString(&NSString::from_str(url.as_str()))
                .filter(|url| unsafe { url.startAccessingSecurityScopedResource() })
        }
        _ => None,
    };
    let read = || {
        let scoped = if cfg!(target_os = "android")
            && matches!(&source, SafeFilePath::Url(url) if url.scheme() == "content")
        {
            // The content resolver enforces the document provider's URI grant.
            FilePath::from(source)
        } else {
            let path = source.clone().into_path().map_err(|_| denied())?;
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
        let mut file = webview.fs().open(scoped, options).map_err(file_error)?;
        if offset != 0 {
            file.seek(SeekFrom::Start(offset)).map_err(file_error)?;
        }
        let mut bytes = Vec::with_capacity(length);
        file.take(length as u64)
            .read_to_end(&mut bytes)
            .map_err(file_error)?;
        Ok(bytes)
    };
    let result = read();
    #[cfg(target_os = "ios")]
    if let Some(url) = security_url {
        unsafe { url.stopAccessingSecurityScopedResource() };
    }
    result
}
