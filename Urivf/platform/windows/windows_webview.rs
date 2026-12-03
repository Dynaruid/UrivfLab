// SPDX-License-Identifier: BSD-3-Clause
use std::{
    cell::{Cell, RefCell},
    collections::HashSet,
    rc::Rc,
    sync::atomic::{AtomicU64, Ordering},
};

use serde::Deserialize;
use tauri::{ipc::Channel, AssetResolver, Url, Wry};
use webview2_com::{
    take_pwstr, CreateCoreWebView2ControllerCompletedHandler, DownloadStartingEventHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2Controller, ICoreWebView2Environment, ICoreWebView2_4,
        COREWEBVIEW2_MOVE_FOCUS_REASON, COREWEBVIEW2_MOVE_FOCUS_REASON_PREVIOUS,
        COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
    },
    MoveFocusRequestedEventHandler, NavigationCompletedEventHandler,
    NavigationStartingEventHandler, NewWindowRequestedEventHandler,
    WebResourceRequestedEventHandler,
};
use windows::{
    core::{w, Interface, HSTRING, PWSTR},
    Win32::{
        Foundation::{HWND, RECT},
        UI::{Shell::SHCreateMemStream, WindowsAndMessaging::GetClientRect},
    },
};

use crate::desktop_platform_view_wire::{ControlEvent, Event};

const HOST: &str = "urivf-view.invalid";
const ASSET_ROOT: &str = "native-webview";
static NEXT_TICKET: AtomicU64 = AtomicU64::new(1);

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    Load { asset: String },
    Back,
    Forward,
}

fn asset_path(path: &str) -> bool {
    path.len() <= 240
        && path.split('/').all(|part| {
            part.as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        })
}

pub struct HostedPage {
    pub ticket: u64,
    instance: u64,
    hwnd: HWND,
    assets: AssetResolver<Wry>,
    files: HashSet<String>,
    channel: Channel<Event>,
    directory: String,
    pending: RefCell<String>,
    controller: RefCell<Option<ICoreWebView2Controller>>,
    bounds: Cell<RECT>,
}

impl HostedPage {
    pub fn new(
        instance: u64,
        hwnd: HWND,
        initial: String,
        assets: AssetResolver<Wry>,
        channel: Channel<Event>,
    ) -> Result<Rc<Self>, String> {
        let (directory, _) = initial
            .rsplit_once('/')
            .ok_or("Specify a bundled WebView directory and document")?;
        if !asset_path(&initial) || !initial.ends_with(".html") {
            return Err("Invalid bundled WebView document".into());
        }
        let manifest = assets
            .get(format!("{ASSET_ROOT}/manifest.json"))
            .ok_or("Bundled WebView asset manifest is missing")?;
        let files: HashSet<String> = serde_json::from_slice(&manifest.bytes)
            .map_err(|_| "Invalid bundled WebView asset manifest")?;
        if !files.contains(&initial) {
            return Err("The bundled WebView document is missing".into());
        }
        Ok(Rc::new(Self {
            ticket: NEXT_TICKET.fetch_add(1, Ordering::Relaxed),
            instance,
            hwnd,
            assets,
            files,
            channel,
            directory: directory.to_owned() + "/",
            pending: RefCell::new(initial),
            controller: RefCell::new(None),
            bounds: Cell::new(RECT::default()),
        }))
    }

    fn emit(&self, state: &'static str, location: String, detail: String) {
        let _ = self.channel.send(Event::Control(ControlEvent::WebView {
            instance_id: self.instance,
            state,
            location,
            detail,
        }));
    }

    fn permitted(&self, path: &str) -> bool {
        path.starts_with(&self.directory) && asset_path(path) && self.files.contains(path)
    }

    fn local_path(&self, uri: &str) -> Option<String> {
        let url = Url::parse(uri).ok()?;
        if url.scheme() != "https"
            || url.host_str() != Some(HOST)
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return None;
        }
        let path = url.path().strip_prefix('/')?;
        self.permitted(path).then(|| path.to_owned())
    }

    fn load(&self, core: &ICoreWebView2, asset: &str) -> Result<(), String> {
        if !self.permitted(asset) || !asset.ends_with(".html") {
            self.emit("blocked", asset.to_owned(), String::new());
            return Ok(());
        }
        let url = HSTRING::from(format!("https://{HOST}/{asset}"));
        unsafe { core.Navigate(&url) }.map_err(|error| error.to_string())
    }

    pub fn command(&self, json: &str) {
        if let Err(detail) = self.execute(json) {
            self.emit("error", String::new(), detail);
        }
    }

    fn execute(&self, json: &str) -> Result<(), String> {
        let request = serde_json::from_str(json).map_err(|error| error.to_string())?;
        let controller = self.controller.borrow().clone();
        let Some(controller) = controller else {
            if let Request::Load { asset } = request {
                self.pending.replace(asset);
            }
            return Ok(());
        };
        let core = unsafe { controller.CoreWebView2() }.map_err(|error| error.to_string())?;
        match request {
            Request::Load { asset } => self.load(&core, &asset),
            Request::Back | Request::Forward => unsafe {
                let mut allowed = Default::default();
                if matches!(request, Request::Back) {
                    core.CanGoBack(&mut allowed).and_then(|_| {
                        if allowed.as_bool() {
                            core.GoBack()
                        } else {
                            Ok(())
                        }
                    })
                } else {
                    core.CanGoForward(&mut allowed).and_then(|_| {
                        if allowed.as_bool() {
                            core.GoForward()
                        } else {
                            Ok(())
                        }
                    })
                }
            }
            .map_err(|error| error.to_string()),
        }
    }

    pub fn start(self: &Rc<Self>, environment: ICoreWebView2Environment) {
        let page = Rc::downgrade(self);
        let context = environment.clone();
        let ready = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
            move |status, controller| {
                if let Some(page) = page.upgrade() {
                    let result = status.map_err(|error| error.to_string()).and_then(|_| {
                        let controller = controller
                            .as_ref()
                            .ok_or("WebView2 controller was not returned")?;
                        page.configure(controller, &context)
                            .map_err(|error| error.to_string())?;
                        page.controller.replace(Some(controller.clone()));
                        page.resize();
                        let core = unsafe { controller.CoreWebView2() }
                            .map_err(|error| error.to_string())?;
                        page.load(&core, &page.pending.borrow().clone())
                    });
                    if let Err(detail) = result {
                        page.controller.take();
                        if let Some(controller) = controller {
                            let _ = unsafe { controller.Close() };
                        }
                        page.emit("error", String::new(), detail);
                    }
                } else if let Some(controller) = controller {
                    let _ = unsafe { controller.Close() };
                }
                Ok(())
            },
        ));
        if let Err(error) = unsafe { environment.CreateCoreWebView2Controller(self.hwnd, &ready) } {
            self.emit("error", String::new(), error.to_string());
        }
    }

    fn configure(
        self: &Rc<Self>,
        controller: &ICoreWebView2Controller,
        environment: &ICoreWebView2Environment,
    ) -> windows::core::Result<()> {
        let mut token = 0;
        let core = unsafe { controller.CoreWebView2()? };
        let settings = unsafe { core.Settings()? };
        unsafe {
            settings.SetIsScriptEnabled(false)?;
            settings.SetIsWebMessageEnabled(false)?;
            settings.SetAreHostObjectsAllowed(false)?;
            settings.SetAreDevToolsEnabled(false)?;
            settings.SetAreDefaultContextMenusEnabled(false)?;
            settings.SetIsStatusBarEnabled(false)?;
        }

        let page = Rc::downgrade(self);
        let resource_environment = environment.clone();
        let resource = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
            let (Some(page), Some(args)) = (page.upgrade(), args) else {
                return Ok(());
            };
            let mut uri = PWSTR::null();
            unsafe {
                args.Request()?.Uri(&mut uri)?;
            }
            let uri = take_pwstr(uri);
            let asset = page
                .local_path(&uri)
                .and_then(|path| page.assets.get(format!("{ASSET_ROOT}/{path}")));
            let (data, mime, code, reason) = match asset {
                Some(asset) => (asset.bytes, asset.mime_type, 200, w!("OK")),
                None => (Vec::new(), String::from("text/plain"), 404, w!("Not Found")),
            };
            let headers = HSTRING::from(format!(
                "Content-Type: {mime}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'self'; script-src 'none'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"
            ));
            let stream = unsafe { SHCreateMemStream(Some(&data)) };
            let response = unsafe {
                resource_environment.CreateWebResourceResponse(
                    stream.as_ref(),
                    code,
                    reason,
                    &headers,
                )?
            };
            unsafe { args.SetResponse(&response) }
        }));
        let page = Rc::downgrade(self);
        let start = NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let (Some(page), Some(args)) = (page.upgrade(), args) else {
                return Ok(());
            };
            let mut uri = PWSTR::null();
            unsafe {
                args.Uri(&mut uri)?;
            }
            let uri = take_pwstr(uri);
            if !page
                .local_path(&uri)
                .is_some_and(|path| path.ends_with(".html"))
            {
                unsafe {
                    args.SetCancel(true)?;
                }
                page.emit("blocked", uri, String::new());
            }
            Ok(())
        }));
        let page = Rc::downgrade(self);
        let complete = NavigationCompletedEventHandler::create(Box::new(move |core, args| {
            let (Some(page), Some(core), Some(args)) = (page.upgrade(), core, args) else {
                return Ok(());
            };
            let mut uri = PWSTR::null();
            let mut success = Default::default();
            unsafe {
                core.Source(&mut uri)?;
                args.IsSuccess(&mut success)?;
            }
            let uri = take_pwstr(uri);
            if let Some(path) = page.local_path(&uri) {
                page.emit(
                    if success.as_bool() { "loaded" } else { "error" },
                    path,
                    String::new(),
                );
            }
            Ok(())
        }));
        let page = Rc::downgrade(self);
        let popup = NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
            let (Some(page), Some(args)) = (page.upgrade(), args) else {
                return Ok(());
            };
            let mut uri = PWSTR::null();
            unsafe {
                args.SetHandled(true)?;
                args.Uri(&mut uri)?;
            }
            page.emit("blocked", take_pwstr(uri), String::new());
            Ok(())
        }));
        let page = Rc::downgrade(self);
        let focus = MoveFocusRequestedEventHandler::create(Box::new(move |_, args| {
            let (Some(page), Some(args)) = (page.upgrade(), args) else {
                return Ok(());
            };
            let mut reason = COREWEBVIEW2_MOVE_FOCUS_REASON::default();
            unsafe {
                args.Reason(&mut reason)?;
                args.SetHandled(true)?;
            }
            let _ = page.channel.send(Event::Control(ControlEvent::Tab {
                instance_id: page.instance,
                backwards: reason == COREWEBVIEW2_MOVE_FOCUS_REASON_PREVIOUS,
            }));
            Ok(())
        }));
        let download = DownloadStartingEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                unsafe {
                    args.SetCancel(true)?;
                    args.SetHandled(true)?;
                }
            }
            Ok(())
        }));
        unsafe {
            core.AddWebResourceRequestedFilter(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
            core.add_WebResourceRequested(&resource, &mut token)?;
            core.add_NavigationStarting(&start, &mut token)?;
            core.add_NavigationCompleted(&complete, &mut token)?;
            core.add_NewWindowRequested(&popup, &mut token)?;
            core.cast::<ICoreWebView2_4>()?
                .add_DownloadStarting(&download, &mut token)?;
            controller.add_MoveFocusRequested(&focus, &mut token)?;
            controller.SetIsVisible(true)
        }
    }

    pub fn resize(&self) {
        if let Some(controller) = self.controller.borrow().as_ref() {
            let mut bounds = RECT::default();
            if unsafe { GetClientRect(self.hwnd, &mut bounds) }.is_ok()
                && self.bounds.get() != bounds
            {
                if unsafe { controller.SetBounds(bounds) }.is_ok() {
                    self.bounds.set(bounds);
                }
            }
        }
    }

    pub fn focus(&self) -> bool {
        self.controller.borrow().as_ref().is_some_and(|controller| {
            unsafe { controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) }.is_ok()
        })
    }
}

impl Drop for HostedPage {
    fn drop(&mut self) {
        if let Some(controller) = self.controller.get_mut().take() {
            let _ = unsafe { controller.Close() };
        }
    }
}
