// SPDX-License-Identifier: BSD-3-Clause
//! Real servers on this computer. They report what they receive and when a connection closes.
use super::*;
use rustls::{
    pki_types::{CertificateDer, PrivateKeyDer},
    ServerConfig, ServerConnection, StreamOwned,
};
use std::{
    io::{BufRead, BufReader, Read as _, Write},
    net::TcpListener,
    sync::atomic::{AtomicUsize, Ordering},
    thread,
    time::Duration,
};
use tauri::async_runtime::block_on;
use tokio::time::timeout;

const WAIT: Duration = Duration::from_secs(10);
const VIEW: &str = "main";

struct Received {
    connection: usize,
    line: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}
impl Received {
    fn header(&self, name: &str) -> Option<&str> {
        let (_, value) = self.headers.iter().find(|(key, _)| key == name)?;
        Some(value)
    }
}

trait Connection: std::io::Read + Write {}
impl<T: std::io::Read + Write> Connection for T {}

#[derive(Clone)]
struct Server {
    origin: String,
    connections: Arc<AtomicUsize>,
    closed: Arc<AtomicUsize>,
}

/// Answers each request with what `respond` writes. It returns false to close the connection.
fn serve(
    tls: Option<Arc<ServerConfig>>,
    respond: impl Fn(&Received, &mut dyn Connection) -> std::io::Result<bool> + Send + Sync + 'static,
) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let scheme = if tls.is_some() { "https" } else { "http" };
    let server = Server {
        origin: format!("{scheme}://localhost:{}", listener.local_addr().unwrap().port()),
        connections: Arc::default(),
        closed: Arc::default(),
    };
    let respond = Arc::new(respond);
    let shared = server.clone();
    thread::spawn(move || {
        for socket in listener.incoming().flatten() {
            let connection = shared.connections.fetch_add(1, Ordering::SeqCst);
            let (respond, tls, shared) = (Arc::clone(&respond), tls.clone(), shared.clone());
            thread::spawn(move || {
                let stream: Box<dyn Connection> = match tls {
                    Some(config) => {
                        let session = ServerConnection::new(config).unwrap();
                        Box::new(StreamOwned::new(session, socket))
                    }
                    None => Box::new(socket),
                };
                let mut stream = BufReader::new(stream);
                while let Ok(Some(request)) = receive(connection, &mut stream) {
                    if !respond(&request, stream.get_mut()).unwrap_or(false) {
                        break;
                    }
                }
                shared.closed.fetch_add(1, Ordering::SeqCst);
            });
        }
    });
    server
}

fn receive(
    connection: usize,
    stream: &mut BufReader<Box<dyn Connection>>,
) -> std::io::Result<Option<Received>> {
    let mut line = String::new();
    if stream.read_line(&mut line)? == 0 {
        return Ok(None);
    }
    let mut request = Received {
        connection,
        line: line.trim_end().to_owned(),
        headers: Vec::new(),
        body: Vec::new(),
    };
    loop {
        let mut line = String::new();
        stream.read_line(&mut line)?;
        let Some((name, value)) = line.trim_end().split_once(": ") else {
            break;
        };
        request
            .headers
            .push((name.to_ascii_lowercase(), value.to_owned()));
    }
    let length = request
        .header("content-length")
        .map_or(0, |value| value.parse().unwrap());
    request.body = vec![0; length];
    stream.read_exact(&mut request.body)?;
    Ok(Some(request))
}

fn reply(stream: &mut dyn Connection, status: &str, headers: &str, body: &str) -> std::io::Result<bool> {
    let length = body.len();
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Length: {length}\r\n{headers}\r\n{body}"
    )?;
    stream.flush()?;
    Ok(true)
}

fn input(id: &str, url: String) -> Input {
    Input {
        id: id.into(),
        method: "GET".into(),
        url,
        headers: Vec::new(),
        redirect: Redirect::Follow,
        file: None,
    }
}

struct Page {
    fetches: Fetches,
    client: Client,
}

impl Page {
    fn new() -> Self {
        Self {
            fetches: Fetches::default(),
            client: exchange::client(false, None).unwrap(),
        }
    }

    async fn send(&self, input: Input) -> Result<Head, BackendError> {
        self.send_body(input, Vec::new(), false).await
    }

    async fn send_body(
        &self,
        mut input: Input,
        body: impl Into<Body>,
        streamed: bool,
    ) -> Result<Head, BackendError> {
        // The scheme is checked by request(), which has its own test.
        let mut request = Request::new(
            input.method.parse().unwrap(),
            Url::parse(&input.url).unwrap(),
        );
        *request.headers_mut() = header_map(std::mem::take(&mut input.headers))?;
        if input.method != "GET" {
            *request.body_mut() = Some(body.into());
        }
        let exchange = Exchange {
            request,
            redirect: input.redirect,
            streamed,
        };
        let (head, answer) = oneshot::channel();
        let client = self.client.clone();
        self.fetches.start(VIEW, &input.id, |limit, reads| {
            tauri::async_runtime::spawn(exchange.run(client, limit, head, reads))
        })?;
        timeout(WAIT, answer)
            .await
            .expect("no answer")
            .unwrap_or_else(|_| Err(cancelled()))
    }

    async fn read(&self, id: &str) -> Result<Vec<u8>, BackendError> {
        let reads = self.fetches.reads(VIEW, id).ok_or_else(cancelled)?;
        let (read, piece) = oneshot::channel();
        reads.send(read).await.map_err(|_| cancelled())?;
        timeout(WAIT, piece)
            .await
            .expect("no body")
            .unwrap_or_else(|_| Err(cancelled()))
    }

    async fn text(&self, id: &str) -> String {
        let mut body = Vec::new();
        loop {
            let piece = self.read(id).await.unwrap();
            if piece.is_empty() {
                return String::from_utf8(body).unwrap();
            }
            body.extend(piece);
        }
    }
}

fn eventually(what: &str, condition: impl Fn() -> bool) {
    for _ in 0..1000 {
        if condition() {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("{what}");
}

#[test]
fn a_response_keeps_its_status_headers_address_and_connection() {
    let server = serve(None, |request, stream| {
        if request.line.starts_with("GET /old ") {
            return reply(stream, "302 Found", "Location: /new?a=1\r\n", "");
        }
        let seen = request.connection.to_string();
        let headers = "Set-Cookie: a=1; Path=/\r\nSet-Cookie: b=2\r\nX-Name: caf\u{e9}\r\n";
        let bytes: Vec<u8> = format!(
            "HTTP/1.1 404 Not Found\r\nContent-Length: {}\r\n{headers}\r\n{seen}",
            seen.len()
        )
        .chars()
        .map(|character| character as u8)
        .collect();
        stream.write_all(&bytes)?;
        Ok(true)
    });
    let page = Page::new();
    block_on(async {
        let head = page
            .send(input("1", format!("{}/old", server.origin)))
            .await
            .unwrap();
        assert_eq!((head.status, head.status_text), (404, "Not Found"));
        assert_eq!(head.url, format!("{}/new?a=1", server.origin));
        assert!(head.redirected && head.body);
        let values = |name: &str| -> Vec<&str> {
            head.headers
                .iter()
                .filter(|(key, _)| key == name)
                .map(|(_, value)| value.as_str())
                .collect()
        };
        assert_eq!(values("set-cookie"), ["a=1; Path=/", "b=2"]);
        assert_eq!(values("x-name"), ["caf\u{e9}"]);
        assert_eq!(page.text("1").await, "0");
        // The second request reuses the connection of the first.
        let head = page
            .send(input("2", format!("{}/new", server.origin)))
            .await
            .unwrap();
        assert!(!head.redirected);
        assert_eq!(page.text("2").await, "0");
    });
    assert_eq!(server.connections.load(Ordering::SeqCst), 1);
}

#[test]
fn cookies_are_sent_only_where_the_app_puts_them() {
    let echo = |request: &Received, stream: &mut dyn Connection| {
        let seen = format!(
            "{:?} {:?} {:?}",
            request.header("cookie"),
            request.header("authorization"),
            request.header("user-agent")
        );
        reply(stream, "200 OK", "Set-Cookie: kept=no\r\n", &seen)
    };
    let other = serve(None, echo);
    let target = other.origin.clone();
    let server = serve(None, move |request, stream| {
        if request.line.starts_with("GET /away ") {
            return reply(stream, "307 Moved", &format!("Location: {target}/\r\n"), "");
        }
        echo(request, stream)
    });
    let page = Page::new();
    let headers = || {
        [
            ("Cookie", "id=7"),
            ("Authorization", "Bearer x"),
            ("User-Agent", "app"),
        ]
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .to_vec()
    };
    block_on(async {
        for (id, path, sent, expected) in [
            ("1", "/", headers(), "Some(\"id=7\") Some(\"Bearer x\") Some(\"app\")"),
            ("2", "/", Vec::new(), "None None None"),
            ("3", "/away", headers(), "None None Some(\"app\")"),
        ] {
            let request = Input {
                headers: sent,
                ..input(id, format!("{}{path}", server.origin))
            };
            page.send(request).await.unwrap();
            assert_eq!(page.text(id).await, expected, "{path}");
        }
    });
}

#[test]
fn redirect_modes_stop_or_fail_and_long_chains_end() {
    let server = serve(None, |request, stream| {
        let step: usize = request.line[5..].split(' ').next().unwrap().parse().unwrap();
        if step == 0 {
            return reply(stream, "200 OK", "", "end");
        }
        let headers = format!("Location: /{}\r\nSet-Cookie: login=1\r\n", step - 1);
        reply(stream, "302 Found", &headers, "")
    });
    let page = Page::new();
    let request = |id: &str, steps: usize, redirect| Input {
        redirect,
        ..input(id, format!("{}/{steps}", server.origin))
    };
    block_on(async {
        let head = page.send(request("1", 20, Redirect::Follow)).await.unwrap();
        assert_eq!((head.status, head.redirected), (200, true));
        let head = page.send(request("2", 1, Redirect::Manual)).await.unwrap();
        assert_eq!((head.status, head.redirected), (302, false));
        assert!(head.headers.contains(&("set-cookie".into(), "login=1".into())));
        assert!(head.headers.contains(&("location".into(), "/0".into())));
        for (id, steps, redirect) in [("3", 21, Redirect::Follow), ("4", 1, Redirect::Error)] {
            let error = page.send(request(id, steps, redirect)).await.unwrap_err();
            assert_eq!(error.code, "network", "{}", error.message);
        }
    });
}

fn certificate() -> (Arc<ServerConfig>, reqwest::Certificate) {
    let rcgen::CertifiedKey { cert, signing_key } =
        rcgen::generate_simple_self_signed(["localhost".to_owned()]).unwrap();
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from(cert.der().to_vec())],
            PrivateKeyDer::Pkcs8(signing_key.serialize_der().into()),
        )
        .unwrap();
    let root = reqwest::Certificate::from_der(cert.der()).unwrap();
    (Arc::new(config), root)
}

#[test]
fn a_release_app_refuses_http_and_unknown_certificates() {
    let plain = serve(None, |_, stream| reply(stream, "200 OK", "", "plain"));
    let target = plain.origin.clone();
    let (tls, root) = certificate();
    let secure = serve(Some(tls), move |request, stream| {
        if request.line.starts_with("GET /away ") {
            return reply(stream, "302 Found", &format!("Location: {target}/\r\n"), "");
        }
        reply(stream, "200 OK", "", "secure")
    });
    let release = |roots| Page {
        fetches: Fetches::default(),
        client: exchange::client(true, roots).unwrap(),
    };
    let page = release(Some(vec![root]));
    block_on(async {
        page.send(input("1", format!("{}/", secure.origin)))
            .await
            .unwrap();
        assert_eq!(page.text("1").await, "secure");
        let error = page
            .send(input("2", format!("{}/away", secure.origin)))
            .await
            .unwrap_err();
        assert_eq!(error.code, "insecure-url", "{}", error.message);
        page.send(input("3", format!("{}/", plain.origin)))
            .await
            .unwrap_err();
        // Neither the operating system nor an empty Android folder knows this certificate.
        for roots in [None, Some(Vec::new())] {
            let error = release(roots)
                .send(input("4", format!("{}/", secure.origin)))
                .await
                .unwrap_err();
            assert_eq!(error.code, "tls", "{}", error.message);
        }
    });
    assert_eq!(plain.connections.load(Ordering::SeqCst), 0);
    // cargo test is a development run, which allows HTTP. Other schemes never leave the page.
    assert!(request(&mut input("5", "http://localhost/".into()), Vec::new()).is_ok());
    let error = request(&mut input("6", "file:///etc/hosts".into()), Vec::new()).unwrap_err();
    assert_eq!(error.code, "invalid-arguments");
}

#[test]
fn stopping_a_request_closes_its_connection() {
    let server = serve(None, |request, stream| {
        if request.line.starts_with("GET /body ") {
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nstart")?;
            stream.flush()?;
        }
        // Waits for the end of the connection without answering.
        let end = stream.read(&mut [0]);
        assert!(matches!(end, Ok(0)) || end.is_err());
        Ok(false)
    });
    let page = Arc::new(Page::new());
    let closed = |count| {
        eventually("the connection stays open", || {
            server.closed.load(Ordering::SeqCst) == count
        });
    };
    let start = |id: &'static str| {
        let (page, url) = (Arc::clone(&page), format!("{}/wait", server.origin));
        let before = server.connections.load(Ordering::SeqCst);
        let answer = tauri::async_runtime::spawn(async move { page.send(input(id, url)).await });
        eventually("no request", || {
            server.connections.load(Ordering::SeqCst) > before
        });
        answer
    };
    // Before the headers.
    let answer = start("1");
    page.fetches.cancel(VIEW, "1".into());
    assert_eq!(block_on(answer).unwrap().unwrap_err().code, "cancelled");
    closed(1);
    // While the body arrives, with a read waiting for more.
    block_on(async {
        page.send(input("2", format!("{}/body", server.origin)))
            .await
            .unwrap();
        assert_eq!(page.read("2").await.unwrap(), b"start");
        let (waiting, _) = tokio::join!(page.read("2"), async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            page.fetches.cancel(VIEW, "2".into());
        });
        assert_eq!(waiting.unwrap_err().code, "cancelled");
    });
    closed(2);
    // The page is loaded again.
    let answer = start("3");
    page.fetches.retire(VIEW);
    assert_eq!(block_on(answer).unwrap().unwrap_err().code, "cancelled");
    closed(3);
    // The cancellation arrives first.
    page.fetches.cancel(VIEW, "4".into());
    let error = block_on(page.send(input("4", format!("{}/wait", server.origin)))).unwrap_err();
    assert_eq!(error.code, "cancelled");
    assert_eq!(server.connections.load(Ordering::SeqCst), 3);
}

#[test]
fn an_unread_body_waits_on_the_server_and_a_lost_one_fails() {
    let sent = Arc::new(AtomicUsize::new(0));
    let counter = Arc::clone(&sent);
    let server = serve(None, move |request, stream| {
        if request.line.starts_with("GET /lost ") {
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nstart")?;
            return Ok(false);
        }
        write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", 1 << 30)?;
        for _ in 0..1 << 14 {
            stream.write_all(&[7; 1 << 16])?;
            counter.fetch_add(1 << 16, Ordering::SeqCst);
        }
        Ok(false)
    });
    let page = Page::new();
    block_on(async {
        page.send(input("1", format!("{}/large", server.origin)))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(500)).await;
        let unread = sent.load(Ordering::SeqCst);
        // Most of this is in the socket buffers of the operating system.
        assert!(unread < 16 << 20, "{unread} bytes were taken from the server");
        for _ in 0..8 {
            let piece = page.read("1").await.unwrap();
            assert!(!piece.is_empty() && piece.len() < 1 << 20);
        }
        page.fetches.cancel(VIEW, "1".into());
        page.send(input("2", format!("{}/lost", server.origin)))
            .await
            .unwrap();
        assert_eq!(page.read("2").await.unwrap(), b"start");
        assert_eq!(page.read("2").await.unwrap_err().code, "network");
    });
}

#[test]
fn requests_over_the_limit_wait_for_a_place() {
    let open = Arc::new(AtomicUsize::new(0));
    let release = Arc::new(AtomicUsize::new(0));
    let (counter, gate) = (Arc::clone(&open), Arc::clone(&release));
    let server = serve(None, move |_, stream| {
        counter.fetch_add(1, Ordering::SeqCst);
        while gate.load(Ordering::SeqCst) == 0 {
            thread::sleep(Duration::from_millis(5));
        }
        reply(stream, "200 OK", "", "done")
    });
    let page = Arc::new(Page::new());
    let count = exchange::CONCURRENT + 5;
    let answers: Vec<_> = (0..count)
        .map(|index| {
            let (page, url) = (Arc::clone(&page), format!("{}/", server.origin));
            tauri::async_runtime::spawn(async move {
                let id = index.to_string();
                page.send(input(&id, url)).await.unwrap();
                page.text(&id).await
            })
        })
        .collect();
    eventually("the first requests did not start", || {
        open.load(Ordering::SeqCst) == exchange::CONCURRENT
    });
    thread::sleep(Duration::from_millis(100));
    assert_eq!(open.load(Ordering::SeqCst), exchange::CONCURRENT);
    release.store(1, Ordering::SeqCst);
    for answer in answers {
        assert_eq!(block_on(answer).unwrap(), "done");
    }
}

#[test]
fn a_file_is_sent_with_its_length_and_cannot_be_redirected() {
    let server = serve(None, |request, stream| {
        if request.line.starts_with("PUT /away ") {
            return reply(stream, "307 Moved", "Location: /\r\n", "");
        }
        let sum: usize = request.body.iter().map(|byte| *byte as usize).sum();
        let length = request.header("content-length").unwrap_or("none");
        reply(stream, "200 OK", "", &format!("{length} {sum}"))
    });
    let path = std::env::temp_dir().join(format!("urivf-upload-{}", std::process::id()));
    let bytes: Vec<u8> = (0..700_001).map(|index| (index % 251) as u8).collect();
    std::fs::write(&path, &bytes).unwrap();
    let sum: usize = bytes.iter().map(|byte| *byte as usize).sum();
    let page = Page::new();
    block_on(async {
        let upload = |id: &str, path_name: &str| Input {
            method: "PUT".into(),
            headers: vec![("Content-Length".into(), bytes.len().to_string())],
            ..input(id, format!("{}{path_name}", server.origin))
        };
        let file = || exchange::file_body(std::fs::File::open(&path).unwrap());
        page.send_body(upload("1", "/"), file(), true).await.unwrap();
        assert_eq!(page.text("1").await, format!("700001 {sum}"));
        let error = page
            .send_body(upload("2", "/away"), file(), true)
            .await
            .unwrap_err();
        assert_eq!(error.code, "network");
    });
    std::fs::remove_file(&path).unwrap();
}

#[test]
fn messages_carry_a_body_in_every_form() {
    let json = r#"{"id":"1","method":"POST","url":"https://example.com/","headers":[["x","\u00e9"]],"redirect":"error"}"#;
    let mut framed = (json.len() as u32).to_le_bytes().to_vec();
    framed.extend(json.as_bytes());
    framed.extend([0, 255, 10]);
    let mut text: serde_json::Value = serde_json::from_str(json).unwrap();
    text["body"] = "AP8K".into();
    for message in [
        InvokeBody::Raw(framed.clone()),
        InvokeBody::Json(framed.clone().into()),
        InvokeBody::Json(text),
    ] {
        let (mut input, body) = decode(&message).unwrap();
        assert_eq!((body.as_slice(), input.redirect), (&[0, 255, 10][..], Redirect::Error));
        let request = request(&mut input, body).unwrap();
        assert_eq!(request.headers()["x"].as_bytes(), [0xe9]);
        assert_eq!(request.body().unwrap().as_bytes().unwrap(), [0, 255, 10]);
    }
    for length in [2, 20] {
        let error = decode(&InvokeBody::Raw(framed[..length].to_vec())).err().unwrap();
        assert_eq!(error.code, "invalid-arguments");
    }
}
