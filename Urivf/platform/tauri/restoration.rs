// SPDX-License-Identifier: BSD-3-Clause
use urivf_platform_core::BackendError;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    sync::Mutex,
};
use tauri::{Manager, Runtime, State, Webview};

const LIMIT: usize = 4 * 1024 * 1024 / 3 * 4 + 4;
const MAX_REVISION: u64 = 9_007_199_254_740_991;

#[derive(Default)]
pub struct RestorationLock(Mutex<()>);
#[derive(Default, Deserialize, Serialize)]
pub struct Checkpoint {
    revision: u64,
    data: Option<String>,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Operation {
    Read,
    Write { revision: u64, data: String },
}
fn storage(error: impl std::fmt::Display) -> BackendError {
    BackendError::new("storage-error", error.to_string())
}
fn encoded(data: &str) -> bool {
    data.len() <= LIMIT
        && data.len() % 4 == 0
        && data
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
}
fn read_file(path: &Path) -> Result<Checkpoint, BackendError> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Checkpoint::default())
        }
        Err(error) => return Err(storage(error)),
    };
    let mut bytes = Vec::new();
    file.take((LIMIT + 128) as u64)
        .read_to_end(&mut bytes)
        .map_err(storage)?;
    Ok(serde_json::from_slice::<Checkpoint>(&bytes)
        .ok()
        .filter(|value| {
            (1..MAX_REVISION).contains(&value.revision)
                && value.data.as_deref().is_some_and(encoded)
        })
        .unwrap_or_default())
}
fn store_file(path: &Path, value: &Checkpoint) -> Result<(), BackendError> {
    let staged = path.with_extension("tmp");
    let write = (|| {
        let mut file = File::create(&staged).map_err(storage)?;
        serde_json::to_writer(&mut file, value).map_err(storage)?;
        file.flush().map_err(storage)?;
        file.sync_all().map_err(storage)?;
        drop(file);
        fs::rename(&staged, path).map_err(storage)?;
        #[cfg(unix)]
        File::open(path.parent().expect("checkpoint directory"))
            .and_then(|directory| directory.sync_all())
            .map_err(storage)?;
        Ok(())
    })();
    if write.is_err() {
        let _ = fs::remove_file(&staged);
    }
    write
}

#[tauri::command]
pub async fn restoration_checkpoint<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, RestorationLock>,
    id: String,
    per_window: bool,
    operation: Operation,
) -> Result<Checkpoint, BackendError> {
    super::verify_app_webview(&webview)?;
    if id.is_empty()
        || id.len() > 96
        || !id.as_bytes()[0].is_ascii_alphanumeric()
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    {
        return Err(BackendError::new(
            "invalid-arguments",
            "Invalid app restoration id",
        ));
    }
    let encode = |value: &str| {
        value
            .bytes()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    };
    let window = if per_window {
        encode(webview.label())
    } else {
        String::from("app")
    };
    let name = format!("{}-{window}.json", encode(&id));
    let root = webview
        .path()
        .app_data_dir()
        .map_err(storage)?
        .join("urivf-restoration");
    let _guard = state.0.lock().map_err(storage)?;
    let path = root.join(name);
    let previous = read_file(&path)?;
    match operation {
        Operation::Read => Ok(previous),
        Operation::Write { revision, data } => {
            if !encoded(&data) {
                return Err(BackendError::new(
                    "restoration-budget",
                    "Invalid or oversized checkpoint",
                ));
            }
            if revision != previous.revision || revision >= MAX_REVISION - 1 {
                return Err(BackendError::new(
                    "restoration-conflict",
                    "Another view saved the restoration scope",
                ));
            }
            fs::create_dir_all(&root).map_err(storage)?;
            let next = Checkpoint {
                revision: revision + 1,
                data: Some(data),
            };
            store_file(&path, &next)?;
            Ok(next)
        }
    }
}
