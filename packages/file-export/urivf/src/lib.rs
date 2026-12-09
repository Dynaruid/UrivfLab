// SPDX-License-Identifier: BSD-3-Clause
use std::{
    io::Write,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime, State, WebviewWindow,
};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct ExportState(Arc<AtomicBool>);

struct SaveLease(Arc<AtomicBool>);

impl Drop for SaveLease {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[tauri::command]
async fn save_file<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<'_, ExportState>,
    name: String,
    bytes: Vec<u8>,
) -> Result<&'static str, String> {
    if name.is_empty()
        || name.encode_utf16().count() > 240
        || name.trim() != name
        || name.ends_with('.')
        || name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        || bytes.len() > 800 * 1024
    {
        return Err("Expected a file name and no more than 800 KiB of export data".into());
    }
    let open = Arc::clone(&state.inner().0);
    if open.swap(true, Ordering::AcqRel) {
        return Err("A file export is already open".into());
    }
    let lease = SaveLease(open);
    tauri::async_runtime::spawn_blocking(move || {
        let _lease = lease;
        let selected = window
            .dialog()
            .file()
            .set_file_name(name)
            .set_parent(&window)
            .blocking_save_file();
        let Some(selected) = selected else {
            return Ok("canceled");
        };
        let destination = selected.into_path().map_err(|error| error.to_string())?;
        let parent = destination.parent().ok_or("Invalid save destination")?;
        let mut pending =
            tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
        pending
            .write_all(&bytes)
            .and_then(|()| pending.as_file().sync_all())
            .map_err(|error| error.to_string())?;
        pending
            .persist(destination)
            .map_err(|error| error.to_string())?;
        Ok("saved")
    })
    .await
    .map_err(|error| error.to_string())?
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("urivf-file-export")
        .setup(|app, _| {
            app.manage(ExportState::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![save_file])
        .build()
}
