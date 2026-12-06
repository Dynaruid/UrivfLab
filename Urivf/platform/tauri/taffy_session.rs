// SPDX-License-Identifier: BSD-3-Clause
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    Manager, Runtime, State, Webview,
};

#[derive(Default)]
pub(crate) struct Sessions(Mutex<HashMap<(String, String), Arc<Mutex<Session>>>>);
#[derive(Default)]
struct Session {
    generation: u32,
    tree: urivf_taffy::tree::Tree,
}

#[tauri::command]
pub(crate) async fn taffy_open<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, Sessions>,
    session: String,
    version: u32,
) -> Result<u32, String> {
    super::verify_app_webview(&webview).map_err(|e| e.message)?;
    if version != urivf_taffy::packet::VERSION {
        return Err("native Taffy version mismatch".into());
    }
    if session.len() != 36 || !session.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
        return Err("invalid native Taffy session".into());
    }
    let mut sessions = state.0.lock().map_err(|_| "native Taffy session lock")?;
    let key = (webview.label().to_owned(), session);
    if sessions.contains_key(&key) {
        return Err("duplicate native Taffy session".into());
    }
    sessions.insert(key, Arc::new(Mutex::new(Session::default())));
    Ok(version)
}

#[tauri::command]
pub(crate) async fn taffy_close<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, Sessions>,
    session: String,
) -> Result<(), String> {
    super::verify_app_webview(&webview).map_err(|e| e.message)?;
    state
        .0
        .lock()
        .map_err(|_| "native Taffy session lock")?
        .remove(&(webview.label().to_owned(), session));
    Ok(())
}

pub(crate) fn dispatch<R: Runtime>(
    webview: &Webview<R>,
    request: Request<'_>,
    _trace_name: &'static std::ffi::CStr,
    operation: fn(&[u8]) -> Result<Vec<u8>, &'static str>,
) -> Result<Response, String> {
    super::verify_app_webview(webview).map_err(|e| e.message)?;
    let id = request
        .headers()
        .get("x-urivf-taffy")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing native Taffy session")?;
    let restored;
    let packet = match request.body() {
        InvokeBody::Raw(bytes) => bytes.as_slice(),
        InvokeBody::Json(value) => {
            let list = value.as_array().ok_or("expected Taffy bytes")?;
            if list.len() > 64 * 1024 * 1024 {
                return Err("oversized Taffy request".into());
            }
            restored = list
                .iter()
                .map(|v| {
                    v.as_u64()
                        .and_then(|n| u8::try_from(n).ok())
                        .ok_or("invalid Taffy byte")
                })
                .collect::<Result<Vec<_>, _>>()?;
            &restored
        }
    };
    let key = (webview.label().to_owned(), id.to_owned());
    let generation = u32::from_le_bytes(
        packet
            .get(8..12)
            .ok_or("truncated Taffy request")?
            .try_into()
            .unwrap(),
    );
    let state = webview.state::<Sessions>();
    let handle = state
        .0
        .lock()
        .map_err(|_| "native Taffy session lock")?
        .get(&key)
        .cloned()
        .ok_or("closed native Taffy session")?;
    let result = {
        let mut session = handle.lock().map_err(|_| "native Taffy tree lock")?;
        if generation <= session.generation {
            return Err("stale native Taffy request".into());
        }
        session.generation = generation;
        #[cfg(target_os = "android")]
        let _trace = super::taffy_trace::Section::enter(_trace_name);
        static TRACE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        let start = TRACE
            .get_or_init(|| {
                std::env::var_os("URIVF_TAFFY_TRACE").as_deref() == Some(std::ffi::OsStr::new("1"))
            })
            .then(std::time::Instant::now);
        let result = session.tree.execute(packet, operation)?;
        if let Some(start) = start {
            eprintln!(
                "[urivf:taffy] {} generation={} request={} response={} compute_us={}",
                _trace_name.to_string_lossy(),
                generation,
                packet.len(),
                result.len(),
                start.elapsed().as_micros()
            );
        }
        result
    };
    if !state
        .0
        .lock()
        .map_err(|_| "native Taffy session lock")?
        .get(&key)
        .is_some_and(|entry| Arc::ptr_eq(entry, &handle))
    {
        return Err("retired native Taffy result".into());
    }
    // Android's Tauri message bridge fetches binary replies of 1024 bytes or
    // more in a second IPC. The same packet as a JSON byte array fits in the
    // inline callback up to 2047 bytes (at most 4 * len + 1 JSON characters).
    // This includes viewport plans with their sliver and child placements.
    #[cfg(target_os = "android")]
    if (1024..2048).contains(&result.len()) {
        return serde_json::to_string(&result)
            .map(Response::new)
            .map_err(|e| e.to_string());
    }
    Ok(Response::new(result))
}

pub(crate) fn retire<R: Runtime>(app: &tauri::AppHandle<R>, event: &tauri::RunEvent) {
    if let tauri::RunEvent::WindowEvent {
        label,
        event: tauri::WindowEvent::Destroyed,
        ..
    } = event
    {
        if let Ok(mut sessions) = app.state::<Sessions>().0.lock() {
            sessions.retain(|(owner, _), _| owner != label);
        }
    }
}
