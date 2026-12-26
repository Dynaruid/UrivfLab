// SPDX-License-Identifier: BSD-3-Clause
//! The commands behind `@urivf/sdk/fetch` in a native app.
use crate::{
    allowed,
    exchange::{self, cancelled, Exchange, Head, Read, Redirect},
    picked_files, Backend,
};
use base64::{prelude::BASE64_STANDARD, Engine};
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue, CONTENT_LENGTH},
    Body, Client, Method, Request,
};
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{
    async_runtime::JoinHandle,
    ipc::{InvokeBody, Response},
    Runtime, State, Url, Webview,
};
use tokio::sync::{mpsc, oneshot, Semaphore};
use urivf_platform_core::BackendError;

/// The requests of every WebView, by window label.
#[derive(Default)]
pub(super) struct Fetches(Mutex<HashMap<String, Requests>>);

struct Requests {
    limit: Arc<Semaphore>,
    open: HashMap<String, Open>,
}

enum Open {
    /// Commands run in parallel, so a cancellation can overtake the request it is for.
    Cancelled,
    Running {
        task: JoinHandle<()>,
        reads: mpsc::Sender<Read>,
    },
}

impl Default for Requests {
    fn default() -> Self {
        Self {
            limit: Arc::new(Semaphore::new(exchange::CONCURRENT)),
            open: HashMap::new(),
        }
    }
}

impl Open {
    fn stop(self) {
        if let Self::Running { task, .. } = self {
            task.abort();
        }
    }
}

impl Fetches {
    fn with<T>(&self, action: impl FnOnce(&mut HashMap<String, Requests>) -> T) -> T {
        action(&mut self.0.lock().unwrap_or_else(|error| error.into_inner()))
    }

    fn start(
        &self,
        label: &str,
        id: &str,
        run: impl FnOnce(Arc<Semaphore>, mpsc::Receiver<Read>) -> JoinHandle<()>,
    ) -> Result<(), BackendError> {
        self.with(|views| {
            let requests = views.entry(label.to_owned()).or_default();
            match requests.open.remove(id) {
                None => {}
                Some(previous) => {
                    previous.stop();
                    return Err(cancelled());
                }
            }
            let (reads, receiver) = mpsc::channel(1);
            let task = run(Arc::clone(&requests.limit), receiver);
            requests
                .open
                .insert(id.to_owned(), Open::Running { task, reads });
            Ok(())
        })
    }

    fn reads(&self, label: &str, id: &str) -> Option<mpsc::Sender<Read>> {
        self.with(|views| match views.get(label)?.open.get(id)? {
            Open::Running { reads, .. } => Some(reads.clone()),
            Open::Cancelled => None,
        })
    }

    fn finish(&self, label: &str, id: &str) {
        self.with(|views| {
            if let Some(requests) = views.get_mut(label) {
                requests.open.remove(id);
            }
        });
    }

    fn cancel(&self, label: &str, id: String) {
        self.with(|views| {
            let open = &mut views.entry(label.to_owned()).or_default().open;
            match open.remove(&id) {
                Some(request) => request.stop(),
                None => {
                    open.insert(id, Open::Cancelled);
                }
            }
        });
    }

    /// The page of this WebView is gone, and nothing can read its responses.
    pub(super) fn retire(&self, label: &str) {
        for (_, request) in self
            .with(|views| views.remove(label))
            .into_iter()
            .flat_map(|requests| requests.open)
        {
            request.stop();
        }
    }
}

/// One client for the app keeps the connections to each server open for the next request.
fn client() -> Result<Client, BackendError> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client.clone());
    }
    #[cfg(target_os = "android")]
    let roots = Some(crate::certificates::system_roots());
    #[cfg(not(target_os = "android"))]
    let roots = None;
    let client = exchange::client(!tauri::is_dev(), roots)?;
    Ok(CLIENT.get_or_init(|| client).clone())
}

#[derive(Deserialize)]
struct Input {
    id: String,
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    redirect: Redirect,
    /// A picked file to send as the body.
    file: Option<String>,
}

fn invalid(message: impl ToString) -> BackendError {
    BackendError::new("invalid-arguments", message.to_string())
}

/// A binary message is the length of the JSON input, the input and the body. Android delivers
/// messages as text, so the page sends JSON there and puts a body in Base64. Where a WebView blocks
/// the binary protocol, Tauri itself turns the binary message into an array of numbers.
fn decode(message: &InvokeBody) -> Result<(Input, Vec<u8>), BackendError> {
    #[derive(Deserialize)]
    struct Text {
        #[serde(flatten)]
        input: Input,
        body: Option<String>,
    }
    let binary = |bytes: &[u8]| {
        let (length, rest) = bytes
            .split_first_chunk()
            .ok_or_else(|| invalid("Incomplete request"))?;
        let (input, body) = rest
            .split_at_checked(u32::from_le_bytes(*length) as usize)
            .ok_or_else(|| invalid("Incomplete request"))?;
        Ok((
            serde_json::from_slice(input).map_err(invalid)?,
            body.to_vec(),
        ))
    };
    match message {
        InvokeBody::Raw(bytes) => binary(bytes),
        InvokeBody::Json(value) if value.is_array() => {
            binary(&Vec::deserialize(value).map_err(invalid)?)
        }
        InvokeBody::Json(value) => {
            let Text { input, body } = Text::deserialize(value).map_err(invalid)?;
            let body = BASE64_STANDARD
                .decode(body.unwrap_or_default())
                .map_err(invalid)?;
            Ok((input, body))
        }
    }
}

fn header_map(headers: Vec<(String, String)>) -> Result<HeaderMap, BackendError> {
    let mut map = HeaderMap::new();
    for (name, value) in headers {
        let bytes = value
            .chars()
            .map(u8::try_from)
            .collect::<Result<Vec<_>, _>>()
            .map_err(invalid)?;
        map.append(
            HeaderName::try_from(name).map_err(invalid)?,
            HeaderValue::from_bytes(&bytes).map_err(invalid)?,
        );
    }
    Ok(map)
}

fn request(input: &mut Input, body: Vec<u8>) -> Result<Request, BackendError> {
    let url = Url::parse(&input.url).map_err(invalid)?;
    match url.scheme() {
        "https" => {}
        "http" if tauri::is_dev() => {}
        "http" => return Err(exchange::insecure_url()),
        _ => return Err(invalid("Expected an HTTP address")),
    }
    let method = Method::from_bytes(input.method.as_bytes()).map_err(invalid)?;
    let mut headers = header_map(std::mem::take(&mut input.headers))?;
    if body.is_empty() && matches!(method, Method::POST | Method::PUT) {
        // The Fetch standard states the length of an absent body for these methods.
        headers.insert(CONTENT_LENGTH, HeaderValue::from_static("0"));
    }
    let mut request = Request::new(method, url);
    *request.headers_mut() = headers;
    if !body.is_empty() {
        *request.body_mut() = Some(Body::from(body));
    }
    Ok(request)
}

/// Sends a request and answers with the status and headers. The body follows in `fetch_read`.
#[tauri::command]
pub(super) async fn fetch_send<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    fetches: State<'_, Fetches>,
    message: tauri::ipc::Request<'_>,
) -> Result<Head, BackendError> {
    // This asks the UI thread, which has then also reported the load of the page that calls.
    let features = allowed(&backend, &webview)?;
    let (mut input, body) = decode(message.body())?;
    let mut request = request(&mut input, body)?;
    let file = match input.file {
        Some(path) => Some(picked_files::open_upload(&webview, &features, path).await?),
        None => None,
    };
    let streamed = file.is_some();
    let access = file.map(|(file, length, access)| {
        if let Some(length) = length {
            request
                .headers_mut()
                .insert(CONTENT_LENGTH, HeaderValue::from(length));
        }
        *request.body_mut() = Some(exchange::file_body(file));
        access
    });
    let exchange = Exchange {
        request,
        redirect: input.redirect,
        streamed,
    };
    let client = client()?;
    let (head, answer) = oneshot::channel();
    fetches.start(webview.label(), &input.id, |limit, reads| {
        tauri::async_runtime::spawn(async move {
            exchange.run(client, limit, head, reads).await;
            drop(access);
        })
    })?;
    let answer = answer.await.unwrap_or_else(|_| Err(cancelled()));
    if !answer.as_ref().is_ok_and(|head| head.body) {
        fetches.finish(webview.label(), &input.id);
    }
    answer
}

/// The next bytes of the body. An empty answer ends it.
#[tauri::command]
pub(super) async fn fetch_read<R: Runtime>(
    webview: Webview<R>,
    fetches: State<'_, Fetches>,
    id: String,
) -> Result<Response, BackendError> {
    let reads = fetches.reads(webview.label(), &id).ok_or_else(cancelled)?;
    let (read, piece) = oneshot::channel();
    reads.send(read).await.map_err(|_| cancelled())?;
    let piece = piece.await.unwrap_or_else(|_| Err(cancelled()));
    if !piece.as_ref().is_ok_and(|bytes| !bytes.is_empty()) {
        fetches.finish(webview.label(), &id);
    }
    piece.map(Response::new)
}

/// Stops a request that has not ended, before or after its headers have arrived.
#[tauri::command]
pub(super) async fn fetch_cancel<R: Runtime>(
    webview: Webview<R>,
    fetches: State<'_, Fetches>,
    id: String,
) -> Result<(), BackendError> {
    fetches.cancel(webview.label(), id);
    Ok(())
}

#[cfg(test)]
#[path = "fetch_tests.rs"]
mod tests;
