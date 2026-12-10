// SPDX-License-Identifier: BSD-3-Clause
use std::{
    collections::HashMap,
    ffi::CStr,
    hash::{BuildHasher, Hasher},
    sync::{Arc, Mutex},
};
use tauri::{
    http,
    ipc::{InvokeBody, Request, Response},
    Manager, Runtime, State, UriSchemeContext, Webview,
};

pub(crate) type Operation = fn(&[u8]) -> Result<Vec<u8>, &'static str>;
type Token = [u8; 16];
type Key = (String, String);

/// The scheme of the synchronous layout bridge. Windows and Android serve it
/// from `http(s)://urivf.localhost`, the other platforms from `urivf://localhost`.
pub(crate) const BRIDGE_SCHEME: &str = "urivf";
const BRIDGE_PATH: &str = "/layout";
const BRIDGE_HEADER: &str = "x-urivf-layout";
/// More chunks of this request follow in later calls.
const PARTIAL: u8 = 1;

#[derive(Default)]
pub(crate) struct Sessions(Mutex<Registry>);
#[derive(Default)]
struct Registry {
    open: HashMap<Key, (Token, Arc<Mutex<Session>>)>,
    /// A bridge call names its session by this secret alone.
    tokens: HashMap<Token, Key>,
}
#[derive(Default)]
struct Session {
    generation: u32,
    tree: urivf_taffy::tree::Tree,
    /// Earlier chunks of a bridge request that exceeds one call.
    partial: Vec<u8>,
}

#[derive(serde::Serialize)]
pub(crate) struct Opened {
    version: u32,
    /// Where this WebView reaches the synchronous bridge.
    bridge: String,
    token: String,
}

/// Known only to the page that opened the session. The page's own identifier
/// and the process hasher's operating-system seed both enter the value.
fn mint(key: &Key) -> Token {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let count = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut token = [0; 16];
    for half in token.chunks_mut(8) {
        let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
        hasher.write(key.0.as_bytes());
        hasher.write(key.1.as_bytes());
        hasher.write_u64(count);
        if let Ok(now) = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
            hasher.write_u128(now.as_nanos());
        }
        half.copy_from_slice(&hasher.finish().to_le_bytes());
    }
    token
}

#[tauri::command]
pub(crate) async fn taffy_open<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, Sessions>,
    session: String,
    version: u32,
) -> Result<Opened, String> {
    super::verify_app_webview(&webview).map_err(|e| e.message)?;
    if version != urivf_taffy::packet::VERSION {
        return Err("native Taffy version mismatch".into());
    }
    if session.len() != 36 || !session.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
        return Err("invalid native Taffy session".into());
    }
    let https = webview
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == webview.label())
        .is_some_and(|window| window.use_https_scheme);
    let bridge = if cfg!(any(windows, target_os = "android")) {
        let scheme = if https { "https" } else { "http" };
        format!("{scheme}://{BRIDGE_SCHEME}.localhost{BRIDGE_PATH}")
    } else {
        format!("{BRIDGE_SCHEME}://localhost{BRIDGE_PATH}")
    };
    let mut registry = state.0.lock().map_err(|_| "native Taffy session lock")?;
    let key = (webview.label().to_owned(), session);
    if registry.open.contains_key(&key) {
        return Err("duplicate native Taffy session".into());
    }
    let token = mint(&key);
    if registry.tokens.contains_key(&token) {
        return Err("native Taffy session token collision".into());
    }
    registry.tokens.insert(token, key.clone());
    registry
        .open
        .insert(key, (token, Arc::new(Mutex::new(Session::default()))));
    Ok(Opened {
        version,
        bridge,
        token: token.iter().map(|byte| format!("{byte:02x}")).collect(),
    })
}

#[tauri::command]
pub(crate) async fn taffy_close<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, Sessions>,
    session: String,
) -> Result<(), String> {
    super::verify_app_webview(&webview).map_err(|e| e.message)?;
    let mut registry = state.0.lock().map_err(|_| "native Taffy session lock")?;
    if let Some((token, _)) = registry.open.remove(&(webview.label().to_owned(), session)) {
        registry.tokens.remove(&token);
    }
    Ok(())
}

/// One request of an open session, on the calling thread. Both transports end here.
fn execute(
    handle: &Mutex<Session>,
    trace_name: &'static CStr,
    operation: Operation,
    packet: &[u8],
) -> Result<Vec<u8>, &'static str> {
    let generation = u32::from_le_bytes(
        packet
            .get(8..12)
            .ok_or("truncated Taffy request")?
            .try_into()
            .unwrap(),
    );
    let mut session = handle.lock().map_err(|_| "native Taffy tree lock")?;
    if generation <= session.generation {
        return Err("stale native Taffy request");
    }
    session.generation = generation;
    #[cfg(target_os = "android")]
    let _trace = super::taffy_trace::Section::enter(trace_name);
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
            trace_name.to_string_lossy(),
            generation,
            packet.len(),
            result.len(),
            start.elapsed().as_micros()
        );
    }
    Ok(result)
}

/// The asynchronous IPC transport. The page was verified when it opened the
/// session, whose identifier no other page has. A navigation retires both.
pub(crate) fn dispatch<R: Runtime>(
    webview: &Webview<R>,
    request: Request<'_>,
    trace_name: &'static CStr,
    operation: Operation,
) -> Result<Response, String> {
    let id = request
        .headers()
        .get("x-urivf-taffy")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing native Taffy session")?;
    let restored;
    let packet = match request.body() {
        InvokeBody::Raw(bytes) => bytes.as_slice(),
        // Android's message bridge carries JSON only, so its packets are base64 text.
        InvokeBody::Json(value) => {
            let text = value
                .get("packet")
                .and_then(|packet| packet.as_str())
                .ok_or("expected Taffy bytes")?;
            restored = decode_base64(text.as_bytes()).ok_or("invalid Taffy bytes")?;
            &restored
        }
    };
    let key = (webview.label().to_owned(), id.to_owned());
    let state = webview.state::<Sessions>();
    let open = |registry: &Registry| registry.open.get(&key).map(|(_, handle)| handle.clone());
    let handle = open(&*state.0.lock().map_err(|_| "native Taffy session lock")?)
        .ok_or("closed native Taffy session")?;
    let result = execute(&handle, trace_name, operation, packet)?;
    if !open(&*state.0.lock().map_err(|_| "native Taffy session lock")?)
        .is_some_and(|entry| Arc::ptr_eq(&entry, &handle))
    {
        return Err("retired native Taffy result".into());
    }
    // Android's Tauri message bridge fetches binary replies of 1024 bytes or
    // more in a second IPC, but returns a JSON string of up to 8192 characters
    // inline. As base64 text a packet of up to 6141 bytes fits one callback.
    // This includes viewport plans with their sliver and child placements.
    #[cfg(target_os = "android")]
    if (1024..=6141).contains(&result.len()) {
        let mut text = String::with_capacity(result.len().div_ceil(3) * 4 + 2);
        text.push('"');
        encode_base64(&result, &mut text);
        text.push('"');
        return Ok(Response::new(text));
    }
    Ok(Response::new(result))
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn encode_base64(bytes: &[u8], text: &mut String) {
    for group in bytes.chunks(3) {
        let word = group.iter().enumerate().fold(0u32, |word, (i, byte)| {
            word | u32::from(*byte) << (16 - 8 * i)
        });
        for i in 0..4 {
            text.push(if i <= group.len() {
                ALPHABET[(word >> (18 - 6 * i)) as usize & 63] as char
            } else {
                '='
            });
        }
    }
}

/// Standard alphabet. Padding is optional.
fn decode_base64(text: &[u8]) -> Option<Vec<u8>> {
    const INVALID: u8 = 255;
    static VALUES: [u8; 256] = {
        let mut values = [INVALID; 256];
        let mut i = 0;
        while i < 64 {
            values[ALPHABET[i] as usize] = i as u8;
            i += 1;
        }
        values
    };
    let text = match text {
        [rest @ .., b'=', b'='] | [rest @ .., b'='] => rest,
        all => all,
    };
    if text.len() % 4 == 1 || text.len() / 4 * 3 > 64 * 1024 * 1024 {
        return None;
    }
    let mut bytes = Vec::with_capacity(text.len() * 3 / 4);
    for group in text.chunks(4) {
        let mut word = 0u32;
        for (i, character) in group.iter().enumerate() {
            let value = VALUES[*character as usize];
            if value == INVALID {
                return None;
            }
            word |= u32::from(value) << (18 - 6 * i);
        }
        let decoded = word.to_be_bytes();
        bytes.extend_from_slice(&decoded[1..group.len()]);
    }
    Some(bytes)
}

fn reply(status: http::StatusCode, body: Vec<u8>) -> http::Response<Vec<u8>> {
    http::Response::builder()
        .status(status)
        // The session token authorizes a call, not the origin that sends it.
        .header(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(http::header::ACCESS_CONTROL_ALLOW_HEADERS, BRIDGE_HEADER)
        .header(http::header::ACCESS_CONTROL_ALLOW_METHODS, "POST")
        .header(http::header::ACCESS_CONTROL_MAX_AGE, "86400")
        .header("Cross-Origin-Resource-Policy", "cross-origin")
        .header(http::header::CACHE_CONTROL, "no-store")
        .header(http::header::CONTENT_TYPE, "application/octet-stream")
        .body(body)
        .expect("layout bridge response")
}

/// The synchronous transport: a blocking XMLHttpRequest of the page, answered
/// on the thread that receives it. The request header carries, as base64,
///   token[16] flags[1] { name_length[1] name packet_length[4] packet }*
/// and the body returns, per packet, `status[1] length[4] bytes`, where a
/// nonzero status precedes an error message. No platform reads a request body
/// here: Android does not deliver one to a custom protocol.
pub(crate) fn bridge<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    use http::StatusCode;
    if request.method() == http::Method::OPTIONS {
        return reply(StatusCode::NO_CONTENT, Vec::new());
    }
    let denied = || reply(StatusCode::FORBIDDEN, Vec::new());
    if request.method() != http::Method::POST || request.uri().path() != BRIDGE_PATH {
        return denied();
    }
    // POC: the stage 2 measurement compares the three carriers of a request.
    let query = request
        .uri()
        .query()
        .and_then(|query| query.strip_prefix("p="));
    let Some(payload) = (match (request.headers().get(BRIDGE_HEADER), query) {
        (Some(value), _) => decode_base64(value.as_bytes()),
        (None, Some(text)) => decode_base64(
            text.bytes()
                .map(|byte| match byte {
                    b'-' => b'+',
                    b'_' => b'/',
                    other => other,
                })
                .collect::<Vec<_>>()
                .as_slice(),
        ),
        (None, None) => Some(request.body().clone()),
    }) else {
        return denied();
    };
    let Some((token, [flags, frames @ ..])) = payload.split_first_chunk::<16>() else {
        return denied();
    };
    let state = context.app_handle().state::<Sessions>();
    let handle = {
        let Ok(registry) = state.0.lock() else {
            return denied();
        };
        // A token opens only the WebView that received it.
        match registry.tokens.get(token) {
            Some(key) if key.0 == context.webview_label() => registry.open[key].1.clone(),
            _ => return denied(),
        }
    };
    let joined;
    let frames = {
        let Ok(mut session) = handle.lock() else {
            return denied();
        };
        if flags & PARTIAL != 0 {
            if session.partial.len() + frames.len() > 64 * 1024 * 1024 {
                session.partial = Vec::new();
                return denied();
            }
            session.partial.extend_from_slice(frames);
            return reply(StatusCode::OK, Vec::new());
        }
        if session.partial.is_empty() {
            frames
        } else {
            joined = [std::mem::take(&mut session.partial).as_slice(), frames].concat();
            &joined
        }
    };
    let mut body = Vec::new();
    let mut rest = frames;
    while let [length, tail @ ..] = rest {
        let Some((name, tail)) = tail.split_at_checked(usize::from(*length)) else {
            return denied();
        };
        let Some((size, tail)) = tail.split_first_chunk::<4>() else {
            return denied();
        };
        let Some((packet, tail)) = tail.split_at_checked(u32::from_le_bytes(*size) as usize) else {
            return denied();
        };
        rest = tail;
        let result = match std::str::from_utf8(name) {
            // Answers without the engine, for a caller that tests or times the bridge.
            Ok("echo") => Ok(packet.to_vec()),
            Ok(name) => match super::taffy_generated::operation(name) {
                Some((trace_name, operation)) => execute(&handle, trace_name, operation, packet),
                None => Err("unknown native Taffy operation"),
            },
            Err(_) => Err("unknown native Taffy operation"),
        };
        let (status, bytes) = match &result {
            Ok(bytes) => (0, bytes.as_slice()),
            Err(message) => (1, message.as_bytes()),
        };
        body.push(status);
        body.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        body.extend_from_slice(bytes);
    }
    // POC: a reply as base64 text.
    if flags & 4 != 0 {
        let mut text = String::new();
        encode_base64(&body, &mut text);
        return reply(StatusCode::OK, text.into_bytes());
    }
    reply(StatusCode::OK, body)
}

/// A page that leaves takes its sessions and their bridge tokens with it.
pub(crate) fn retire_webview<R: Runtime>(app: &tauri::AppHandle<R>, label: &str) {
    if let Ok(mut registry) = app.state::<Sessions>().0.lock() {
        let registry = &mut *registry;
        registry.open.retain(|(owner, _), (token, _)| {
            let keep = owner != label;
            if !keep {
                registry.tokens.remove(token);
            }
            keep
        });
    }
}

pub(crate) fn retire<R: Runtime>(app: &tauri::AppHandle<R>, event: &tauri::RunEvent) {
    if let tauri::RunEvent::WindowEvent {
        label,
        event: tauri::WindowEvent::Destroyed,
        ..
    } = event
    {
        retire_webview(app, label);
    }
}

#[cfg(test)]
mod tests {
    use super::{decode_base64, encode_base64};

    #[test]
    fn base64_round_trips_every_remainder() {
        let bytes: Vec<u8> = (0..=255).collect();
        for length in 0..bytes.len() {
            let mut text = String::new();
            encode_base64(&bytes[..length], &mut text);
            assert_eq!(decode_base64(text.as_bytes()).unwrap(), &bytes[..length]);
            let bare = text.trim_end_matches('=');
            assert_eq!(decode_base64(bare.as_bytes()).unwrap(), &bytes[..length]);
        }
        assert_eq!(decode_base64(b"TQ==").unwrap(), b"M");
        assert!(decode_base64(b"T").is_none());
        assert!(decode_base64(b"T Q=").is_none());
    }
}
