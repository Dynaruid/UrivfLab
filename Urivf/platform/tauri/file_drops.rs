// SPDX-License-Identifier: BSD-3-Clause
use urivf_platform_core::BackendError;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{
    ipc::{Channel, Response},
    AppHandle, DragDropEvent, Manager, PhysicalPosition, RunEvent, Runtime, State, Webview,
    WebviewEvent, WindowEvent,
};

const MAX_FILES: usize = 128;
const MAX_READ: usize = 1024 * 1024;

#[derive(Clone, Default)]
pub struct DropSessions(Arc<Mutex<DropState>>);

#[derive(Default)]
struct DropState {
    sessions: HashMap<String, Session>,
    closing: HashSet<String>,
}

#[derive(Clone, Copy)]
struct Subscriber<'a> {
    label: &'a str,
    subscription: &'a str,
    view: usize,
}

fn view_identity<R: Runtime>(webview: &Webview<R>) -> usize {
    // Tauri clones share this table. A replacement WebView gets its own table.
    std::ptr::from_ref(&*webview.resources_table()).addr()
}

impl<'a> Subscriber<'a> {
    fn new<R: Runtime>(webview: &'a Webview<R>, subscription: &'a str) -> Self {
        Self {
            label: webview.label(),
            subscription,
            view: view_identity(webview),
        }
    }

    fn owns(self, session: &Session) -> bool {
        session.view == self.view && session.subscription == self.subscription
    }
}

impl DropSessions {
    fn read_handle(
        &self,
        subscriber: Subscriber<'_>,
        token: &str,
    ) -> Result<Arc<Mutex<File>>, BackendError> {
        self.0
            .lock()
            .map_err(|_| unavailable())?
            .sessions
            .get(subscriber.label)
            .filter(|session| subscriber.owns(session))
            .and_then(|session| session.files.get(token))
            .cloned()
            .ok_or_else(denied)
    }

    fn finish_read(
        &self,
        subscriber: Subscriber<'_>,
        token: &str,
        handle: &Arc<Mutex<File>>,
    ) -> Result<(), BackendError> {
        let current = self.read_handle(subscriber, token)?;
        if Arc::ptr_eq(handle, &current) {
            Ok(())
        } else {
            Err(denied())
        }
    }

    fn retire_window(&self, label: &str) {
        if let Ok(mut state) = self.0.lock() {
            state.sessions.remove(label);
            state.closing.remove(label);
        }
    }

    pub(super) fn close_window(
        &self,
        label: &str,
        destroy: impl FnOnce() -> Result<(), BackendError>,
    ) -> Result<(), BackendError> {
        let Ok(mut state) = self.0.lock() else {
            return destroy();
        };
        // Tauri queues destroy on the event loop. Revocation and a read's
        // final check must be ordered even before the Destroyed event arrives.
        destroy()?;
        state.sessions.remove(label);
        state.closing.insert(label.to_owned());
        Ok(())
    }

    async fn read(
        &self,
        subscriber: Subscriber<'_>,
        token: &str,
        offset: u64,
        length: usize,
    ) -> Result<Vec<u8>, BackendError> {
        let handle = self.read_handle(subscriber, token)?;
        let file = Arc::clone(&handle);
        let bytes = tauri::async_runtime::spawn_blocking(move || {
            let mut file = file.lock().map_err(|_| unavailable())?;
            file.seek(SeekFrom::Start(offset))
                .map_err(|_| unavailable())?;
            let mut bytes = Vec::with_capacity(length);
            file.by_ref()
                .take(length as u64)
                .read_to_end(&mut bytes)
                .map_err(|_| unavailable())?;
            Ok::<_, BackendError>(bytes)
        })
        .await
        .map_err(|_| unavailable())??;
        self.finish_read(subscriber, token, &handle)?;
        Ok(bytes)
    }

    fn deliver_drop(
        &self,
        label: &str,
        generation: &Arc<()>,
        sequence: u64,
        position: Point,
        files: Vec<(File, String, u64)>,
    ) {
        let Ok(mut state) = self.0.lock() else {
            return;
        };
        let Some(session) = state.sessions.get_mut(label).filter(|session| {
            session.sequence == sequence && Arc::ptr_eq(&session.generation, generation)
        }) else {
            return;
        };
        let remaining = MAX_FILES.saturating_sub(session.files.len());
        let files = files
            .into_iter()
            .take(remaining)
            .enumerate()
            .map(|(index, (file, name, size))| {
                let token = format!("{sequence}-{index}");
                session
                    .files
                    .insert(token.clone(), Arc::new(Mutex::new(file)));
                DroppedFile { token, name, size }
            })
            .collect();
        if session
            .channel
            .send(DropEvent::Drop { position, files })
            .is_err()
        {
            state.sessions.remove(label);
        }
    }
}

#[derive(Serialize)]
pub struct Point {
    x: f64,
    y: f64,
}

#[derive(Serialize)]
pub struct DroppedFile {
    token: String,
    name: String,
    size: u64,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum DropEvent {
    Enter {
        position: Point,
    },
    Over {
        position: Point,
    },
    Leave,
    Drop {
        position: Point,
        files: Vec<DroppedFile>,
    },
}

struct Session {
    view: usize,
    subscription: String,
    generation: Arc<()>,
    channel: Channel<DropEvent>,
    sequence: u64,
    file_drag: bool,
    files: HashMap<String, Arc<Mutex<File>>>,
}

fn denied() -> BackendError {
    BackendError::new(
        "permission-denied",
        "No dropped file grant exists for this view",
    )
}
fn unavailable() -> BackendError {
    BackendError::new("unavailable", "Could not read the dropped file")
}
fn verify<R: Runtime>(webview: &Webview<R>) -> Result<(), BackendError> {
    let backend = webview.state::<super::Backend>();
    if !cfg!(any(target_os = "macos", target_os = "linux"))
        || !super::allowed(&backend, webview)?
            .device_services
            .contains(&"fileDrops")
    {
        return Err(denied());
    }
    Ok(())
}

#[tauri::command]
pub async fn watch_file_drops<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, DropSessions>,
    subscription: String,
    channel: Channel<DropEvent>,
) -> Result<(), BackendError> {
    verify(&webview)?;
    if subscription.len() != 32 || !subscription.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(BackendError::new(
            "invalid-arguments",
            "Invalid drop subscription",
        ));
    }
    let mut state = state.0.lock().map_err(|_| unavailable())?;
    let view = view_identity(&webview);
    if state.closing.contains(webview.label())
        || !webview
            .get_webview_window(webview.label())
            .is_some_and(|current| view == view_identity(current.as_ref()))
    {
        return Err(denied());
    }
    state.sessions.insert(
        webview.label().to_owned(),
        Session {
            view,
            subscription,
            generation: Arc::new(()),
            channel,
            sequence: 0,
            file_drag: false,
            files: HashMap::new(),
        },
    );
    Ok(())
}

#[tauri::command]
pub async fn unwatch_file_drops<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, DropSessions>,
    subscription: String,
) -> Result<(), BackendError> {
    let subscriber = Subscriber::new(&webview, &subscription);
    let mut state = state.0.lock().map_err(|_| unavailable())?;
    if state
        .sessions
        .get(subscriber.label)
        .is_some_and(|session| subscriber.owns(session))
    {
        state.sessions.remove(subscriber.label);
    }
    Ok(())
}

#[tauri::command]
pub async fn release_dropped_file<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, DropSessions>,
    subscription: String,
    token: String,
) -> Result<(), BackendError> {
    let subscriber = Subscriber::new(&webview, &subscription);
    let mut state = state.0.lock().map_err(|_| unavailable())?;
    if let Some(session) = state
        .sessions
        .get_mut(subscriber.label)
        .filter(|session| subscriber.owns(session))
    {
        session.files.remove(&token);
    }
    Ok(())
}

#[tauri::command]
pub async fn read_dropped_file<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, DropSessions>,
    subscription: String,
    token: String,
    offset: u64,
    length: usize,
) -> Result<Response, BackendError> {
    verify(&webview)?;
    if length > MAX_READ || offset > 9_007_199_254_740_991 {
        return Err(BackendError::new(
            "invalid-arguments",
            "Invalid dropped file range",
        ));
    }
    state
        .read(
            Subscriber::new(&webview, &subscription),
            &token,
            offset,
            length,
        )
        .await
        .map(Response::new)
}

pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    match event {
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::DragDrop(event),
            ..
        }
        | RunEvent::WebviewEvent {
            label,
            event: WebviewEvent::DragDrop(event),
            ..
        } => dispatch(app, label, event),
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Destroyed,
            ..
        } => app.state::<DropSessions>().retire_window(label),
        _ => {}
    }
}

fn dispatch<R: Runtime>(app: &AppHandle<R>, label: &str, event: &DragDropEvent) {
    // Wry reports AppKit points in the fields Tauri exposes as physical pixels.
    #[cfg(target_os = "macos")]
    let scale = app
        .get_webview_window(label)
        .and_then(|window| window.scale_factor().ok())
        .unwrap_or(1.0);
    #[cfg(not(target_os = "macos"))]
    let scale = 1.0;
    let point = |position: &PhysicalPosition<f64>| Point {
        x: position.x * scale,
        y: position.y * scale,
    };
    let drops = app.state::<DropSessions>();
    let Ok(mut state) = drops.0.lock() else {
        return;
    };
    let Some(session) = state.sessions.get_mut(label) else {
        return;
    };
    let send = match event {
        DragDropEvent::Enter {
            paths, position, ..
        } => {
            session.sequence = session.sequence.wrapping_add(1);
            session.file_drag = !paths.is_empty();
            if session.file_drag {
                DropEvent::Enter {
                    position: point(position),
                }
            } else {
                DropEvent::Leave
            }
        }
        DragDropEvent::Over { position } if session.file_drag => DropEvent::Over {
            position: point(position),
        },
        DragDropEvent::Leave => {
            session.sequence = session.sequence.wrapping_add(1);
            session.file_drag = false;
            DropEvent::Leave
        }
        DragDropEvent::Drop { paths, position } => {
            session.sequence = session.sequence.wrapping_add(1);
            session.file_drag = false;
            let drops = (*drops).clone();
            let paths: Vec<_> = paths.iter().take(MAX_FILES).cloned().collect();
            let position = point(position);
            let label = label.to_owned();
            let generation = Arc::clone(&session.generation);
            let sequence = session.sequence;
            tauri::async_runtime::spawn_blocking(move || {
                let files = paths.into_iter().filter_map(open_regular).collect();
                drops.deliver_drop(&label, &generation, sequence, position, files);
            });
            return;
        }
        _ => return,
    };
    if session.channel.send(send).is_err() {
        state.sessions.remove(label);
    }
}

fn open_regular(path: PathBuf) -> Option<(File, String, u64)> {
    if !path.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let file = File::open(&path).ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > 9_007_199_254_740_991 {
        return None;
    }
    Some((
        file,
        path.file_name()?.to_string_lossy().into_owned(),
        metadata.len(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        future::{poll_fn, Future},
        sync::atomic::{AtomicUsize, Ordering},
        task::Poll,
    };

    #[test]
    fn a_closed_window_cannot_return_an_in_flight_dropped_file_read() {
        let sessions = DropSessions::default();
        let notifications = Arc::new(AtomicUsize::new(0));
        let path = std::env::current_exe().unwrap();
        let original = Subscriber {
            label: "viewer",
            subscription: "subscription",
            view: 1,
        };
        let reopened = Subscriber {
            view: 2,
            ..original
        };
        let add_session = |subscriber: Subscriber<'_>| {
            let fixture = File::open(&path).unwrap();
            let generation = Arc::new(());
            let notifications = Arc::clone(&notifications);
            sessions.0.lock().unwrap().sessions.insert(
                subscriber.label.to_owned(),
                Session {
                    view: subscriber.view,
                    subscription: subscriber.subscription.to_owned(),
                    generation: Arc::clone(&generation),
                    channel: Channel::new(move |_| {
                        notifications.fetch_add(1, Ordering::Relaxed);
                        Ok(())
                    }),
                    sequence: 1,
                    file_drag: false,
                    files: HashMap::from([("1-0".to_owned(), Arc::new(Mutex::new(fixture)))]),
                },
            );
            generation
        };
        let old = add_session(original);
        let started = sessions.read_handle(original, "1-0").unwrap();
        assert_eq!(
            sessions
                .read_handle(
                    Subscriber {
                        label: "other",
                        ..original
                    },
                    "1-0"
                )
                .unwrap_err()
                .code,
            "permission-denied"
        );

        tauri::async_runtime::block_on(async {
            // Park the real blocking read after acquiring its lease.
            let parked = started.lock().unwrap();
            let mut read = Box::pin(sessions.read(original, "1-0", 0, 16));
            assert!(poll_fn(|cx| Poll::Ready(read.as_mut().poll(cx)))
                .await
                .is_pending());
            assert!(sessions
                .close_window("viewer", || Err(unavailable()))
                .is_err());
            assert!(sessions.read_handle(original, "1-0").is_ok());
            sessions.close_window("viewer", || Ok(())).unwrap();
            assert!(sessions.0.lock().unwrap().closing.contains("viewer"));
            assert!(sessions.read_handle(original, "1-0").is_err());

            sessions.retire_window("viewer");
            let current = add_session(reopened);
            assert!(!sessions.0.lock().unwrap().closing.contains("viewer"));
            assert!(sessions.read_handle(original, "1-0").is_err());
            let drop_files = || vec![open_regular(path.clone()).unwrap()];
            let position = || Point { x: 1.0, y: 1.0 };
            sessions.deliver_drop("viewer", &old, 1, position(), drop_files());
            assert_eq!(notifications.load(Ordering::Relaxed), 0);

            drop(parked);
            assert_eq!(read.await.unwrap_err().code, "permission-denied");
            sessions.deliver_drop("viewer", &current, 1, position(), drop_files());
            assert_eq!(notifications.load(Ordering::Relaxed), 1);
            assert_eq!(
                sessions.read(reopened, "1-0", 0, 16).await.unwrap().len(),
                16
            );
        });
    }
}
