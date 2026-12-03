// SPDX-License-Identifier: BSD-3-Clause
use urivf_backend_core::BackendError;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};
#[cfg(target_os = "linux")]
use tauri::menu::{Menu, MenuBuilder, SubmenuBuilder};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use tauri::menu::{MenuItem, MenuItemBuilder};
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
use tauri::WebviewWindowBuilder;
use tauri::{
    ipc::Channel, AppHandle, Manager, RunEvent, Runtime, State, Webview, WebviewWindow, WindowEvent,
};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows_menu;

#[derive(Clone, Copy)]
pub struct MenuEntry {
    pub id: &'static str,
    pub title: &'static str,
    pub accelerator: Option<&'static str>,
}
#[derive(Clone, Copy)]
pub struct MenuGroup {
    pub title: &'static str,
    pub items: &'static [MenuEntry],
}
#[derive(Clone, Copy)]
pub struct DesktopWindowFeatures {
    pub enabled: bool,
    pub owner: Option<&'static str>,
    pub modal: bool,
    pub menu: &'static [MenuGroup],
}

#[derive(Default)]
pub struct DesktopWindows(Mutex<WindowState>);
#[derive(Default)]
struct WindowState {
    watchers: HashMap<String, Watch>,
    opening: HashSet<String>,
    #[cfg(windows)]
    menus: HashSet<String>,
    #[cfg(target_os = "macos")]
    menu_owner: Option<&'static str>,
    close_sequence: u64,
}
struct Watch {
    subscription: String,
    channel: Channel<DesktopEvent>,
    pending_close: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DesktopEvent {
    CloseRequested { request: String },
    Focus { focused: bool },
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    Menu { id: String },
    Closed { label: String },
}
#[derive(Serialize)]
pub struct DesktopInfo {
    label: String,
    owner: Option<&'static str>,
    modal: bool,
    children: Vec<&'static str>,
    focused: bool,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DesktopAction {
    Open {
        label: String,
    },
    Focus {
        label: String,
    },
    Close {
        label: String,
    },
    ConfirmClose {
        subscription: String,
        request: String,
        allow: bool,
    },
}

fn denied() -> BackendError {
    BackendError::new(
        "permission-denied",
        "The desktop window is outside this window's declaration",
    )
}
fn failed(error: impl std::fmt::Display) -> BackendError {
    BackendError::new("platform-error", error.to_string())
}
fn closed() -> BackendError {
    BackendError::new("unavailable", "The desktop window was closed")
}
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn unsupported() -> BackendError {
    BackendError::new("unsupported", "Desktop window management is unavailable")
}
fn verify<R: Runtime>(webview: &Webview<R>) -> Result<DesktopWindowFeatures, BackendError> {
    let features = super::allowed(&webview.state::<super::Backend>(), webview)?.desktop;
    if features.enabled && webview.window().label() == webview.label() {
        Ok(features)
    } else {
        Err(denied())
    }
}

#[tauri::command]
pub async fn watch_desktop_window<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, DesktopWindows>,
    subscription: String,
    channel: Channel<DesktopEvent>,
) -> Result<DesktopInfo, BackendError> {
    let features = verify(&webview)?;
    if subscription.len() != 32 || !subscription.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(BackendError::new(
            "invalid-arguments",
            "Invalid desktop subscription",
        ));
    }
    #[cfg(windows)]
    if !features.menu.is_empty()
        && state
            .0
            .lock()
            .map_err(failed)?
            .menus
            .insert(webview.label().to_owned())
    {
        if let Err(error) = windows_menu::initialize(&webview, features.menu).await {
            state
                .0
                .lock()
                .map_err(failed)?
                .menus
                .remove(webview.label());
            return Err(error);
        }
    }
    #[cfg(target_os = "linux")]
    if !features.menu.is_empty() {
        let window = webview
            .get_webview_window(webview.label())
            .ok_or_else(closed)?;
        window
            .set_menu(build_menu(
                webview.app_handle(),
                webview.label(),
                features.menu,
            )?)
            .map_err(failed)?;
    }
    let children = webview
        .state::<super::Backend>()
        .windows
        .iter()
        .filter(|entry| entry.desktop.owner == Some(webview.label()))
        .map(|entry| entry.label)
        .collect();
    state.0.lock().map_err(failed)?.watchers.insert(
        webview.label().to_owned(),
        Watch {
            subscription,
            channel,
            pending_close: None,
        },
    );
    Ok(DesktopInfo {
        label: webview.label().to_owned(),
        owner: features.owner,
        modal: features.modal,
        children,
        focused: webview.window().is_focused().map_err(failed)?,
    })
}

#[tauri::command]
pub async fn unwatch_desktop_window<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, DesktopWindows>,
    subscription: String,
) -> Result<(), BackendError> {
    let mut state = state.0.lock().map_err(failed)?;
    if state
        .watchers
        .get(webview.label())
        .is_some_and(|watch| watch.subscription == subscription)
    {
        state.watchers.remove(webview.label());
    }
    Ok(())
}

#[tauri::command]
pub async fn desktop_window<R: Runtime>(
    webview: Webview<R>,
    action: DesktopAction,
) -> Result<(), BackendError> {
    #[cfg(target_os = "macos")]
    return crate::macos::on_main(webview.app_handle().clone(), move || {
        apply_action(&webview, action)
    })
    .await;
    #[cfg(not(target_os = "macos"))]
    apply_action(&webview, action)
}

fn apply_action<R: Runtime>(
    webview: &Webview<R>,
    action: DesktopAction,
) -> Result<(), BackendError> {
    verify(webview)?;
    let parent = webview.label();
    let app = webview.app_handle();
    let backend = app.state::<super::Backend>();
    let state = app.state::<DesktopWindows>();
    let child = |label: &str| {
        backend
            .windows
            .iter()
            .find(|entry| entry.label == label && entry.desktop.owner == Some(parent))
            .ok_or_else(denied)
    };
    match action {
        DesktopAction::Open { label } => {
            let declared = child(&label)?;
            #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
            return open(app, &state, parent, declared, backend.windows);
            #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
            {
                let _ = declared;
                Err(unsupported())
            }
        }
        DesktopAction::Focus { label } => {
            if label != parent {
                child(&label)?;
            }
            #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
            if state.0.lock().map_err(failed)?.opening.contains(&label) {
                return Err(busy());
            }
            focus(&app.get_webview_window(&label).ok_or_else(closed)?)
        }
        DesktopAction::Close { label } => {
            if label != parent {
                child(&label)?;
            }
            app.get_webview_window(&label)
                .ok_or_else(closed)?
                .close()
                .map_err(failed)
        }
        DesktopAction::ConfirmClose {
            subscription,
            request,
            allow,
        } => {
            {
                let mut state = state.0.lock().map_err(failed)?;
                let watch = state
                    .watchers
                    .get_mut(parent)
                    .filter(|watch| {
                        watch.subscription == subscription
                            && watch.pending_close.as_deref() == Some(&request)
                    })
                    .ok_or_else(denied)?;
                watch.pending_close = None;
            }
            if allow {
                destroy(&app.get_webview_window(parent).ok_or_else(closed)?)?;
            }
            Ok(())
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn menu_item<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    entry: &MenuEntry,
) -> Result<MenuItem<R>, BackendError> {
    let mut item = MenuItemBuilder::with_id(format!("urivf:{label}:{}", entry.id), entry.title);
    if let Some(accelerator) = entry.accelerator {
        item = item.accelerator(accelerator);
    }
    item.build(app).map_err(failed)
}

#[cfg(target_os = "linux")]
fn build_menu<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    groups: &[MenuGroup],
) -> Result<Menu<R>, BackendError> {
    let mut menu = MenuBuilder::new(app);
    for group in groups {
        let mut submenu = SubmenuBuilder::new(app, group.title);
        for entry in group.items {
            submenu = submenu.item(&menu_item(app, label, entry)?);
        }
        menu = menu.item(&submenu.build().map_err(failed)?);
    }
    menu.build().map_err(failed)
}

fn focus<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), BackendError> {
    #[cfg(target_os = "macos")]
    if macos::focus_attached_sheet(window)? {
        return Ok(());
    }
    window.set_focus().map_err(failed)
}

fn destroy<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), BackendError> {
    window
        .state::<super::file_drops::DropSessions>()
        .close_window(window.label(), || window.destroy().map_err(failed))?;
    #[cfg(target_os = "macos")]
    macos::dismiss_sheet(window);
    Ok(())
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
fn busy() -> BackendError {
    BackendError::new(
        "busy",
        "A declared window is opening or a modal is already active",
    )
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
fn open<R: Runtime>(
    app: &AppHandle<R>,
    state: &DesktopWindows,
    parent: &str,
    target: &super::WindowFeatures,
    declared: &[super::WindowFeatures],
) -> Result<(), BackendError> {
    if state
        .0
        .lock()
        .map_err(failed)?
        .opening
        .contains(target.label)
    {
        return Err(busy());
    }
    if let Some(window) = app.get_webview_window(target.label) {
        return focus(&window);
    }
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|entry| entry.label == target.label)
        .ok_or_else(denied)?;
    let owner = app.get_webview_window(parent).ok_or_else(closed)?;
    #[cfg(target_os = "macos")]
    if target.desktop.modal {
        macos::check_owner(&owner)?;
    }
    {
        let mut state = state.0.lock().map_err(failed)?;
        let has_modal = target.desktop.modal
            && declared.iter().any(|entry| {
                entry.desktop.modal
                    && entry.desktop.owner == Some(parent)
                    && (state.opening.contains(entry.label)
                        || app.get_webview_window(entry.label).is_some())
            });
        if has_modal || !state.opening.insert(target.label.to_owned()) {
            return Err(busy());
        }
    }
    let mut destruction_queued = false;
    let result = (|| {
        let mut builder = WebviewWindowBuilder::from_config(app, config).map_err(failed)?;
        if target.desktop.modal {
            #[cfg(target_os = "macos")]
            {
                builder = builder.visible(false).focused(false);
            }
            #[cfg(not(target_os = "macos"))]
            {
                builder = builder.parent(&owner).map_err(failed)?;
            }
        }
        // Keep a new WebView on the declared app origin.
        let root = owner.url().map_err(failed)?;
        builder = builder.on_navigation(move |url| {
            super::app_page(&root.join("/").unwrap_or_else(|_| root.clone()), url)
        });
        #[cfg(not(target_os = "macos"))]
        if target.desktop.modal {
            owner.set_enabled(false).map_err(failed)?;
        }
        let window = match builder.build() {
            Ok(window) => window,
            Err(error) => {
                #[cfg(not(target_os = "macos"))]
                if target.desktop.modal {
                    let _ = owner.set_enabled(true);
                }
                return Err(failed(error));
            }
        };
        if app.get_webview_window(parent).is_none() {
            destruction_queued = destroy(&window).is_ok();
            return Err(closed());
        }
        #[cfg(target_os = "macos")]
        if target.desktop.modal {
            if let Err(error) = macos::present_sheet(&owner, &window) {
                destruction_queued = destroy(&window).is_ok();
                return Err(error);
            }
        }
        Ok(())
    })();
    // A failed window can still be registered until Tauri processes destroy.
    if !destruction_queued {
        state.0.lock().map_err(failed)?.opening.remove(target.label);
    }
    result
}

pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    let state = app.state::<DesktopWindows>();
    match event {
        #[cfg(target_os = "macos")]
        RunEvent::Ready => {
            let _ = macos::refresh_menu(app);
        }
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } => {
            let Ok(mut state) = state.0.lock() else {
                return;
            };
            if state
                .watchers
                .get(label)
                .is_some_and(|watch| watch.pending_close.is_some())
            {
                api.prevent_close();
                return;
            }
            state.close_sequence = state.close_sequence.wrapping_add(1);
            let request = state.close_sequence.to_string();
            if let Some(watch) = state.watchers.get_mut(label) {
                if watch
                    .channel
                    .send(DesktopEvent::CloseRequested {
                        request: request.clone(),
                    })
                    .is_ok()
                {
                    watch.pending_close = Some(request);
                    api.prevent_close();
                }
            }
        }
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Focused(focused),
            ..
        } => {
            if let Ok(state) = state.0.lock() {
                if let Some(watch) = state.watchers.get(label) {
                    let _ = watch
                        .channel
                        .send(DesktopEvent::Focus { focused: *focused });
                }
            }
            #[cfg(target_os = "macos")]
            if *focused {
                let _ = macos::refresh_menu(app);
            }
        }
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Destroyed,
            ..
        } => {
            let failed_open = if let Ok(mut state) = state.0.lock() {
                state.watchers.remove(label);
                #[cfg(windows)]
                state.menus.remove(label);
                state.opening.remove(label)
            } else {
                false
            };
            let backend = app.state::<super::Backend>();
            for child in backend
                .windows
                .iter()
                .filter(|entry| entry.desktop.owner == Some(label))
            {
                if let Some(window) = app.get_webview_window(child.label) {
                    let _ = destroy(&window);
                }
            }
            let entry = backend
                .windows
                .iter()
                .find(|entry| !failed_open && entry.label == label);
            if let Some((entry, owner)) =
                entry.and_then(|entry| entry.desktop.owner.map(|owner| (entry, owner)))
            {
                if entry.desktop.modal && !cfg!(target_os = "macos") {
                    if let Some(window) = app.get_webview_window(owner) {
                        let _ = window.set_enabled(true);
                        let _ = window.set_focus();
                    }
                }
                if let Ok(state) = state.0.lock() {
                    if let Some(watch) = state.watchers.get(owner) {
                        let _ = watch.channel.send(DesktopEvent::Closed {
                            label: label.clone(),
                        });
                    }
                }
            }
            #[cfg(target_os = "macos")]
            let _ = macos::refresh_menu(app);
        }
        #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
        RunEvent::MenuEvent(event) => {
            let Some((label, id)) = event
                .id()
                .as_ref()
                .strip_prefix("urivf:")
                .and_then(|value| value.split_once(':'))
            else {
                return;
            };
            let Some(window) = app.get_webview_window(label) else {
                return;
            };
            // The GTK menu belongs to this window and can hold focus during activation.
            #[cfg(windows)]
            if !window.is_focused().unwrap_or(false) {
                return;
            }
            #[cfg(target_os = "macos")]
            if !macos::accepts_menu(&window) {
                return;
            }
            if let Ok(state) = state.0.lock() {
                if let Some(watch) = state.watchers.get(label) {
                    let _ = watch.channel.send(DesktopEvent::Menu { id: id.to_owned() });
                }
            }
        }
        _ => {}
    }
}
