// SPDX-License-Identifier: BSD-3-Clause
//! One HTTP request and its response, from the shared client to the reads of the page.
//! Nothing here knows about WebViews.
use reqwest::{
    header::{HeaderMap, LOCATION},
    redirect, Body, Certificate, Client, Method, Request, Response, StatusCode, Version,
};
use serde::{Deserialize, Serialize};
use std::{cell::Cell, error::Error, fmt, io, sync::Arc, time::Duration};
use tokio::{
    fs::File,
    sync::{mpsc, oneshot, Semaphore},
};
use tokio_util::io::ReaderStream;
use urivf_platform_core::BackendError;

/// Body bytes collected for one read. The network waits while this much is unread.
const PIECE: usize = 512 * 1024;
const REDIRECT_LIMIT: usize = 20;
/// Requests that one WebView has open at a time. The rest wait for a place.
pub(super) const CONCURRENT: usize = 32;
/// What an HTTP/2 server may send before the app reads. The connection has room for every open
/// response, so that one the app leaves unread does not stop the others from the same server.
const STREAM_WINDOW: u32 = 2 * 1024 * 1024;
const CONNECTION_WINDOW: u32 = CONCURRENT as u32 * STREAM_WINDOW;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Redirect {
    Follow,
    Error,
    Manual,
}

/// The client has one redirect policy, so the request that is being polled tells it what to do.
struct Redirects {
    mode: Redirect,
    followed: Cell<bool>,
}
tokio::task_local! {
    static REDIRECTS: Redirects;
}

#[derive(Debug)]
struct InsecureUrl;
impl fmt::Display for InsecureUrl {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("A release app only calls HTTPS addresses")
    }
}
impl Error for InsecureUrl {}

pub(super) fn insecure_url() -> BackendError {
    BackendError::new("insecure-url", InsecureUrl.to_string())
}
pub(super) fn cancelled() -> BackendError {
    BackendError::new("cancelled", "The request was cancelled")
}

/// Every reqwest client in the process needs this first. In development on a phone Tauri builds
/// its own when the first WebView opens. Like Tauri, the process keeps the provider it already has.
pub(super) fn install_tls() {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
}

/// `roots` replaces the certificate verifier of the operating system.
pub(super) fn client(
    https_only: bool,
    roots: Option<Vec<Certificate>>,
) -> Result<Client, BackendError> {
    install_tls();
    let policy = redirect::Policy::custom(move |attempt| {
        REDIRECTS.with(|redirects| match redirects.mode {
            Redirect::Manual => attempt.stop(),
            Redirect::Error => attempt.error("The server redirected the request"),
            Redirect::Follow if https_only && attempt.url().scheme() != "https" => {
                attempt.error(InsecureUrl)
            }
            Redirect::Follow if attempt.previous().len() > REDIRECT_LIMIT => {
                attempt.error("The server redirected the request too many times")
            }
            Redirect::Follow => {
                redirects.followed.set(true);
                attempt.follow()
            }
        })
    });
    let builder = Client::builder()
        .https_only(https_only)
        .redirect(policy)
        .referer(false)
        .connect_timeout(Duration::from_secs(30))
        // A phone that changes networks leaves dead connections behind.
        .http2_keep_alive_interval(Duration::from_secs(15))
        .http2_keep_alive_timeout(Duration::from_secs(10))
        .http2_initial_stream_window_size(STREAM_WINDOW)
        .http2_initial_connection_window_size(CONNECTION_WINDOW);
    match roots {
        Some(roots) => builder.tls_certs_only(roots),
        None => builder,
    }
    .build()
    .map_err(failure)
}

/// The innermost cause names the problem. The outer errors only say which step failed.
fn failure(error: reqwest::Error) -> BackendError {
    let error = error.without_url();
    let mut code = "network";
    let mut message = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        if cause.is::<rustls::Error>() {
            code = "tls";
        } else if cause.is::<InsecureUrl>() {
            code = "insecure-url";
        }
        message = cause.to_string();
        // io::Error leaves the error it wraps out of source().
        source = match cause.downcast_ref::<io::Error>() {
            Some(error) => error.get_ref().map(|error| error as &(dyn Error + 'static)),
            None => cause.source(),
        };
    }
    BackendError::new(code, message)
}

/// Header values are bytes. The page reads and writes each byte as one character.
fn header_text(value: &[u8]) -> String {
    value.iter().copied().map(char::from).collect()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Head {
    pub(super) status: u16,
    pub(super) status_text: &'static str,
    pub(super) url: String,
    pub(super) redirected: bool,
    pub(super) headers: Vec<(String, String)>,
    /// Whether reads follow. Without a body the exchange is already over.
    pub(super) body: bool,
}

impl Head {
    fn new(response: &Response, redirected: bool, body: bool) -> Self {
        let status = response.status();
        Self {
            status: status.as_u16(),
            // HTTP/2 has no reason phrases.
            status_text: match response.version() {
                Version::HTTP_2 => "",
                _ => status.canonical_reason().unwrap_or_default(),
            },
            url: response.url().to_string(),
            redirected,
            headers: headers(response.headers()),
            body,
        }
    }
}

fn headers(map: &HeaderMap) -> Vec<(String, String)> {
    map.iter()
        .map(|(name, value)| (name.to_string(), header_text(value.as_bytes())))
        .collect()
}

/// Reads a file while it is sent.
pub(super) fn file_body(file: std::fs::File) -> Body {
    Body::wrap_stream(ReaderStream::with_capacity(File::from_std(file), PIECE))
}

pub(super) type Piece = Result<Vec<u8>, BackendError>;
/// A read of the page. An empty piece ends the body.
pub(super) type Read = oneshot::Sender<Piece>;

pub(super) struct Exchange {
    pub(super) request: Request,
    pub(super) redirect: Redirect,
    /// The body comes from a file, which is read once.
    pub(super) streamed: bool,
}

impl Exchange {
    async fn send(self, client: Client) -> Result<(Head, Response), BackendError> {
        let head_only = self.request.method() == Method::HEAD;
        let redirects = Redirects {
            mode: self.redirect,
            followed: Cell::new(false),
        };
        let (result, redirected) = REDIRECTS
            .scope(redirects, async {
                let result = client.execute(self.request).await;
                (result, REDIRECTS.with(|redirects| redirects.followed.get()))
            })
            .await;
        let response = result.map_err(failure)?;
        let status = response.status();
        if self.streamed
            && self.redirect != Redirect::Manual
            && matches!(
                status,
                StatusCode::TEMPORARY_REDIRECT | StatusCode::PERMANENT_REDIRECT
            )
            && response.headers().contains_key(LOCATION)
        {
            // The policy is not asked about a body that cannot be sent again.
            return Err(BackendError::new(
                "network",
                "The server redirected a file upload to another address",
            ));
        }
        let body = !head_only
            && !status.is_informational()
            && !matches!(
                status,
                StatusCode::NO_CONTENT | StatusCode::RESET_CONTENT | StatusCode::NOT_MODIFIED
            );
        Ok((Head::new(&response, redirected, body), response))
    }

    /// Waits for a free place, sends the request and hands the body to the reads of the page.
    /// Aborting the task that runs this closes the connection.
    pub(super) async fn run(
        self,
        client: Client,
        limit: Arc<Semaphore>,
        head: oneshot::Sender<Result<Head, BackendError>>,
        mut reads: mpsc::Receiver<Read>,
    ) {
        let Ok(place) = limit.acquire_owned().await else {
            return;
        };
        let mut response = match self.send(client).await {
            Ok((value, response)) => {
                let body = value.body;
                if head.send(Ok(value)).is_err() || !body {
                    return;
                }
                response
            }
            Err(error) => {
                let _ = head.send(Err(error));
                return;
            }
        };
        let mut pending = Vec::new();
        let end = loop {
            tokio::select! {
                read = reads.recv(), if !pending.is_empty() => match read {
                    Some(read) => { let _ = read.send(Ok(std::mem::take(&mut pending))); }
                    None => return,
                },
                chunk = response.chunk(), if pending.len() < PIECE => match chunk {
                    Ok(Some(bytes)) => pending.extend_from_slice(&bytes),
                    Ok(None) => break Ok(Vec::new()),
                    Err(error) => break Err(failure(error)),
                },
            }
        };
        // The connection and the place are free again, whether or not the app reads the rest.
        drop((response, place));
        if !pending.is_empty() {
            let Some(read) = reads.recv().await else {
                return;
            };
            let _ = read.send(Ok(pending));
        }
        if let Some(read) = reads.recv().await {
            let _ = read.send(end);
        }
    }
}
