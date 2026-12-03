// SPDX-License-Identifier: BSD-3-Clause
use std::{
    borrow::Cow,
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
};

use objc2::{rc::Retained, MainThreadMarker};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{NSRange, NSString};
use serde_json::{json, Value};
use tauri::{
    ipc::{Channel, InvokeBody, JavaScriptChannelId, Request},
    Builder, Manager, Webview, WindowEvent, Wry,
};
use urivf_skia_foreground::{metal::MetalForeground, ForegroundFrame, FrameKey, SUPPLY_MANIFEST};

use crate::desktop_platform_view_wire::{
    id, parse_frame, pixel, Bounds, Command, ControlEvent, Event, Frame, Layer, Owner, Pointer,
    HOST_WIRE_VERSION, MAX_ID, MAX_REGIONS, MAX_VIEWS,
};

#[cfg(target_os = "ios")]
#[path = "../ios/platform_views.rs"]
mod native;
#[cfg(target_os = "macos")]
#[path = "../macos/platform_views.rs"]
mod native;
use native::{Editor, View};

const EDITOR: &str = "urivf.apple.edit";
const TEXT_LIMIT: usize = 65_536;

#[derive(Clone, Copy, PartialEq, Eq)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl Rect {
    fn viewport(right: i32, bottom: i32) -> Self {
        Self {
            left: 0,
            top: 0,
            right,
            bottom,
        }
    }

    fn size(self) -> (i32, i32) {
        (self.right - self.left, self.bottom - self.top)
    }

    fn points(self, relative_to: [i32; 2], scale: f64) -> CGRect {
        let (width, height) = self.size();
        CGRect::new(
            CGPoint::new(
                f64::from(self.left - relative_to[0]) / scale,
                f64::from(self.top - relative_to[1]) / scale,
            ),
            CGSize::new(f64::from(width) / scale, f64::from(height) / scale),
        )
    }

    fn origin(self) -> [i32; 2] {
        [self.left, self.top]
    }

    fn intersect(self, other: Self) -> Self {
        Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        }
    }

    fn union(self, other: Self) -> Self {
        Self {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }

    fn visible(self) -> bool {
        self.right > self.left && self.bottom > self.top
    }
}

impl Bounds {
    fn apple_rect(self, origin: [i32; 2], scale: f64) -> Result<Rect, String> {
        if self.width < 0.0 || self.height < 0.0 {
            return Err("Invalid Apple platform view bounds".into());
        }
        let [x, y] = origin.map(f64::from);
        Ok(Rect {
            left: pixel(x + self.x * scale)?,
            top: pixel(y + self.y * scale)?,
            right: pixel(x + (self.x + self.width) * scale)?,
            bottom: pixel(y + (self.y + self.height) * scale)?,
        })
    }
}

struct EditEvents {
    channel: Channel<Event>,
    instance: u64,
    updating: Cell<bool>,
}

impl EditEvents {
    fn input(&self, text: &NSString) {
        if !self.updating.get() {
            let _ = self.channel.send(Event::Control(ControlEvent::Input {
                instance_id: self.instance,
                value: text.to_string(),
            }));
        }
    }

    fn tab(&self, backwards: bool) {
        let _ = self.channel.send(Event::Control(ControlEvent::Tab {
            instance_id: self.instance,
            backwards,
        }));
    }
}

fn clamp_selection(selection: NSRange, length: usize) -> NSRange {
    let start = selection.location.min(length);
    NSRange::new(start, selection.length.min(length - start))
}

#[derive(Clone, Copy)]
struct PointerCoordinates {
    key: FrameKey,
    origin: [i32; 2],
    rect: Rect,
    backing: f64,
    scale: f64,
}

struct PointerInput {
    channel: Channel<Event>,
    coordinates: Cell<PointerCoordinates>,
    active_device: Cell<Option<&'static str>>,
    point: Cell<CGPoint>,
}

impl PointerInput {
    fn update(&self, coordinates: PointerCoordinates) {
        let old = self.coordinates.get();
        if old.rect != coordinates.rect
            || old.key.viewport_generation != coordinates.key.viewport_generation
            || old.key.renderer_generation != coordinates.key.renderer_generation
            || old.backing != coordinates.backing
        {
            self.cancel();
        }
        self.coordinates.set(coordinates);
    }

    fn send(&self, kind: &'static str, point: CGPoint, device: &'static str) {
        let coordinates = self.coordinates.get();
        let [x, y] = coordinates.origin;
        let _ = self.channel.send(Event::Pointer(Pointer {
            kind,
            sequence: coordinates.key.sequence,
            viewport_generation: coordinates.key.viewport_generation,
            x: (point.x * coordinates.backing + f64::from(coordinates.rect.left - x))
                / coordinates.scale,
            y: (point.y * coordinates.backing + f64::from(coordinates.rect.top - y))
                / coordinates.scale,
            device,
        }));
    }

    fn down(&self, point: CGPoint, device: &'static str) {
        if self.active_device.get().is_none() {
            self.active_device.set(Some(device));
            self.point.set(point);
            self.send("down", point, device);
        }
    }

    fn moved(&self, point: CGPoint) {
        if let Some(device) = self.active_device.get() {
            self.point.set(point);
            self.send("move", point, device);
        }
    }

    fn up(&self, point: CGPoint) {
        if let Some(device) = self.active_device.take() {
            self.send("up", point, device);
        }
    }

    fn cancel(&self) {
        if let Some(device) = self.active_device.take() {
            self.send("cancel", self.point.get(), device);
        }
    }
}

struct HitWindow {
    view: Retained<View>,
    input: Rc<PointerInput>,
}

impl Drop for HitWindow {
    fn drop(&mut self) {
        self.input.cancel();
        self.view.removeFromSuperview();
    }
}

struct Foreground {
    view: Retained<View>,
    metal: MetalForeground,
}

impl Drop for Foreground {
    fn drop(&mut self) {
        self.view.removeFromSuperview();
    }
}

enum Overlay {
    Draw(Foreground),
    Blur(native::Backdrop),
}

impl Overlay {
    fn view(&self) -> &View {
        match self {
            Self::Draw(foreground) => &foreground.view,
            Self::Blur(backdrop) => backdrop.view(),
        }
    }
}

struct Session {
    owner: Owner,
    webview: Retained<View>,
    root: Retained<View>,
    editors: Retained<View>,
    hits: Vec<HitWindow>,
    controls: HashMap<u64, Editor>,
    overlays: Vec<Overlay>,
    channel: Channel<Event>,
    submitted: Option<FrameKey>,
    hidden_through: u64,
    main_thread: MainThreadMarker,
}

impl Session {
    fn new(
        owner: Owner,
        webview: Retained<View>,
        channel: Channel<Event>,
        main_thread: MainThreadMarker,
    ) -> Result<Self, String> {
        let root = native::container(main_thread);
        let editors = native::container(main_thread);
        root.setHidden(true);
        root.addSubview(&editors);
        native::attach(&root, &webview)?;
        Ok(Self {
            owner,
            webview,
            root,
            editors,
            channel,
            main_thread,
            controls: HashMap::new(),
            hits: Vec::new(),
            overlays: Vec::new(),
            submitted: None,
            hidden_through: 0,
        })
    }

    fn hide(&mut self) {
        self.hits.clear();
        self.overlays.clear();
        for control in self.controls.values() {
            control.hide();
        }
        self.root.setHidden(true);
    }

    fn submit(&mut self, frame: Frame, commands: &[u8]) -> Result<(), String> {
        let key = frame.key()?;
        if Frame::is_stale(key, self.submitted, self.hidden_through) {
            return Ok(());
        }
        let result = self.place(frame, key, commands);
        match result {
            Ok(()) => self.submitted = Some(key),
            Err(_) => self.hide(),
        }
        result
    }

    fn place(&mut self, frame: Frame, key: FrameKey, commands: &[u8]) -> Result<(), String> {
        if !(frame.scale > 0.0 && frame.scale <= 64.0)
            || !(1..=65_536).contains(&frame.width)
            || !(1..=65_536).contains(&frame.height)
            || frame.placements.len() > MAX_VIEWS
            || frame.input.len() > MAX_REGIONS
        {
            return Err("Invalid Apple platform view geometry".into());
        }
        let scale = frame.scale;
        let origin = [
            pixel(frame.origin[0] * scale)?,
            pixel(frame.origin[1] * scale)?,
        ];
        let frame_rect = Rect {
            left: origin[0],
            top: origin[1],
            right: origin[0] + frame.width,
            bottom: origin[1] + frame.height,
        };
        let backing = native::scale(&self.webview)?;
        let bounds = native::attach(&self.root, &self.webview)?;
        self.editors
            .setFrame(CGRect::new(CGPoint::ZERO, bounds.size));
        let viewport = Rect::viewport(
            pixel(bounds.size.width * backing)?,
            pixel(bounds.size.height * backing)?,
        )
        .intersect(frame_rect);
        let mut placements = Vec::with_capacity(frame.placements.len());
        for item in &frame.placements {
            if !self.controls.contains_key(&item.instance_id)
                || placements.iter().any(|(id, _, _)| *id == item.instance_id)
            {
                return Err("Unknown or duplicate Apple platform view placement".into());
            }
            let bounds = item.bounds.apple_rect(origin, scale)?;
            let clip = item
                .clip
                .apple_rect(origin, scale)?
                .intersect(bounds)
                .intersect(viewport);
            placements.push((item.instance_id, bounds, clip));
        }
        let mut regions = Vec::with_capacity(frame.input.len());
        for hit in &frame.input {
            let (_, _, clip) = placements
                .iter()
                .find(|(id, _, _)| *id == hit.instance_id)
                .ok_or("Unknown Apple platform view input target")?;
            let rect = hit.rect.apple_rect(origin, scale)?.intersect(*clip);
            if rect.visible() && !regions.contains(&rect) {
                regions.push(rect);
            }
        }
        let crop = placements
            .iter()
            .map(|(_, _, clip)| *clip)
            .filter(|clip| clip.visible())
            .reduce(Rect::union);
        let Some(crop) = crop else {
            #[cfg(target_os = "ios")]
            if let [(id, _, _)] = placements.as_slice() {
                if self.controls[id].clip_focused_editor() {
                    self.hits.clear();
                    self.overlays.clear();
                    for (other, editor) in &self.controls {
                        if other != id {
                            editor.hide();
                        }
                    }
                    return Ok(());
                }
            }
            self.hide();
            return Ok(());
        };
        self.root.setHidden(false);
        for (&id, editor) in &self.controls {
            if let Some((_, bounds, clip)) = placements
                .iter()
                .find(|item| item.0 == id && item.2.visible())
            {
                editor.place(
                    clip.points([0, 0], backing),
                    bounds.points(clip.origin(), backing),
                    scale / backing,
                );
            } else {
                editor.hide();
            }
        }
        self.present_overlays(&frame, key, commands, crop, viewport, origin, backing)?;
        self.hits.truncate(regions.len());
        for (index, rect) in regions.into_iter().enumerate() {
            let coordinates = PointerCoordinates {
                key,
                rect,
                origin,
                scale,
                backing,
            };
            let native_rect = rect.points([0, 0], backing);
            if let Some(hit) = self.hits.get(index) {
                hit.input.update(coordinates);
                hit.view.setFrame(native_rect);
            } else {
                let input = Rc::new(PointerInput {
                    channel: self.channel.clone(),
                    coordinates: Cell::new(coordinates),
                    active_device: Cell::new(None),
                    point: Cell::new(CGPoint::ZERO),
                });
                let view = native::hit(Rc::clone(&input), native_rect, self.main_thread);
                self.root.addSubview(&view);
                self.hits.push(HitWindow { view, input });
            }
        }
        Ok(())
    }

    fn push_overlay(&mut self, parent: &View, overlay: Overlay) {
        #[cfg(target_os = "macos")]
        {
            let anchor = self
                .overlays
                .last()
                .map(Overlay::view)
                .unwrap_or(&self.root);
            parent.addSubview_positioned_relativeTo(
                overlay.view(),
                objc2_app_kit::NSWindowOrderingMode::Above,
                Some(anchor),
            );
        }
        #[cfg(target_os = "ios")]
        parent.addSubview(overlay.view());
        self.overlays.push(overlay);
    }

    fn present_overlays(
        &mut self,
        frame: &Frame,
        key: FrameKey,
        mut commands: &[u8],
        crop: Rect,
        viewport: Rect,
        origin: [i32; 2],
        backing: f64,
    ) -> Result<(), String> {
        // AppKit background filters sample siblings in the same backing-layer tree.
        // Place both blur and foreground views beside the WebView and editor root.
        #[cfg(target_os = "macos")]
        let parent = unsafe { self.root.superview() }.ok_or("Detached AppKit overlay parent")?;
        #[cfg(target_os = "macos")]
        if self.overlays.first().is_some_and(|first| {
            !unsafe { first.view().superview() }
                .is_some_and(|current| std::ptr::eq(&*current, &*parent))
        }) {
            self.overlays.clear();
        }
        #[cfg(target_os = "ios")]
        let parent = self.root.clone();
        let root = self.root.clone();
        let overlay_frame =
            |rect: Rect| root.convertRect_toView(rect.points([0, 0], backing), Some(&parent));
        let single = Layer::Draw {
            after: frame.placements.len(),
            bytes: commands.len(),
            pixels: None,
        };
        let layers = if commands.is_empty() {
            &[][..]
        } else {
            std::slice::from_ref(&single)
        };
        let layers = if frame.layers.is_empty() {
            layers
        } else {
            // The Apple host currently presents a single live control and up to four
            // backdrops, with a drawing on either side of each effect.
            if frame.placements.len() != 1 || frame.layers.len() > 9 {
                return Err("Invalid Apple overlay count".into());
            }
            frame.layers.as_slice()
        };
        let mut crop = crop;

        let mut index = 0;
        for layer in layers {
            match *layer {
                Layer::Draw {
                    after,
                    bytes,
                    pixels,
                } => {
                    if after != frame.placements.len() || bytes > commands.len() {
                        return Err("Invalid Apple foreground drawing range".into());
                    }
                    let (wire, rest) = commands.split_at(bytes);
                    commands = rest;
                    if !matches!(self.overlays.get(index), Some(Overlay::Draw(_))) {
                        self.overlays.truncate(index);
                        let (view, layer) = native::foreground(self.main_thread)?;
                        let metal = MetalForeground::new(layer, self.main_thread)?;
                        self.push_overlay(&parent, Overlay::Draw(Foreground { view, metal }));
                    }
                    if let Some(Overlay::Draw(foreground)) = self.overlays.get_mut(index) {
                        if let Some([left, top, right, bottom]) = pixels {
                            if left < 0
                                || top < 0
                                || right <= left
                                || bottom <= top
                                || right > frame.width
                                || bottom > frame.height
                            {
                                return Err("Invalid Apple raster bounds".into());
                            }
                            let rect = Rect {
                                left: left + origin[0],
                                top: top + origin[1],
                                right: right + origin[0],
                                bottom: bottom + origin[1],
                            };
                            foreground.view.setFrame(overlay_frame(rect));
                            foreground.metal.present_rgba(wire, rect.size(), backing)?;
                            index += 1;
                            continue;
                        }
                        let drawing = ForegroundFrame::decode(wire, key).map_err(|error| {
                            format!("Unsupported Apple foreground drawing: {error:?}")
                        })?;
                        if !drawing.matches_dimensions(frame.width, frame.height, frame.scale) {
                            return Err("The Apple foreground and placement sizes differ".into());
                        }
                        foreground.view.setFrame(overlay_frame(crop));
                        foreground.metal.present(
                            &drawing,
                            (crop.left - origin[0], crop.top - origin[1]),
                            crop.size(),
                            backing,
                        )?;
                    }
                }
                Layer::Backdrop {
                    after,
                    bounds,
                    sigma,
                    saturation,
                } => {
                    if after != 1
                        || !(0.0..=16.0).contains(&sigma)
                        || !(0.0..=2.0).contains(&saturation)
                    {
                        return Err("Invalid Apple backdrop settings".into());
                    }
                    let rect = bounds.apple_rect(origin, frame.scale)?.intersect(viewport);
                    if !rect.visible() || sigma == 0.0 {
                        continue;
                    }
                    let padding = (sigma * 3.0).ceil() + 1.0;
                    let input = Bounds {
                        x: bounds.x - padding,
                        y: bounds.y - padding,
                        width: bounds.width + 2.0 * padding,
                        height: bounds.height + 2.0 * padding,
                    };
                    crop = crop.union(input.apple_rect(origin, frame.scale)?.intersect(viewport));
                    let bounds = overlay_frame(rect);
                    if !matches!(self.overlays.get(index), Some(Overlay::Blur(_))) {
                        self.overlays.truncate(index);
                        self.push_overlay(
                            &parent,
                            Overlay::Blur(native::Backdrop::new(self.main_thread)),
                        );
                    }
                    if let Overlay::Blur(blur) = &mut self.overlays[index] {
                        blur.place(bounds, sigma * frame.scale / backing, saturation)?;
                    }
                }
            }
            index += 1;
        }
        if !commands.is_empty() {
            return Err("Unclaimed Apple foreground bytes".into());
        }
        self.overlays.truncate(index);
        Ok(())
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.hide();
        self.root.removeFromSuperview();
    }
}

thread_local! {
    static SESSIONS: RefCell<HashMap<String, Session>> = RefCell::new(HashMap::new());
}

fn text_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn allowed(webview: &Webview<Wry>) -> Result<(), String> {
    tauri_plugin_urivf_platform::verify_app_webview(webview).map_err(|error| error.message)?;
    if webview.label() != webview.window().label()
        || !webview.state::<Grants>().0.contains(&webview.label())
    {
        return Err("This WebView cannot create Apple platform views".into());
    }
    Ok(())
}

async fn ui<T: Send + 'static>(
    webview: Webview<Wry>,
    operation: impl FnOnce(&Webview<Wry>, Retained<View>, MainThreadMarker) -> Result<T, String>
        + Send
        + 'static,
) -> Result<T, String> {
    let (send, mut receive) = tauri::async_runtime::channel(1);
    let view = webview.clone();
    webview
        .with_webview(move |native| {
            let result = (|| {
                allowed(&view)?;
                let main_thread = MainThreadMarker::new()
                    .ok_or("Apple platform views require the main thread")?;
                // Wry's WKWebView is respectively a UIView or NSView. Stay on its UI thread.
                let webkit = unsafe { Retained::retain(native.inner().cast::<View>()) }
                    .ok_or("WKWebView is unavailable")?;
                operation(&view, webkit, main_thread)
            })();
            let _ = send.try_send(result);
        })
        .map_err(text_error)?;
    receive
        .recv()
        .await
        .ok_or_else(|| "The Apple platform view UI thread closed".to_owned())?
}

#[tauri::command]
async fn apple_platform_view(
    webview: Webview<Wry>,
    request: Command,
    events: Option<String>,
) -> Result<Value, String> {
    ui(webview, move |webview, webkit, main_thread| {
        if matches!(request, Command::Probe) {
            let skia: Value = serde_json::from_str(SUPPLY_MANIFEST).map_err(text_error)?;
            return Ok(
                json!({ "wireVersion": HOST_WIRE_VERSION, "types": [EDITOR], "skia": skia, "nativeBackdrop": true }),
            );
        }
        let label = webview.label();
        SESSIONS.with_borrow_mut(|sessions| {
            if matches!(request, Command::Open { .. }) {
                request.owner()?;
                if sessions.contains_key(label) {
                    return Err("This WebView already owns a native view session".into());
                }
                let channel: JavaScriptChannelId = events
                    .ok_or("Native view event channel is required")?
                    .parse()?;
                let Command::Open { owner } = request else {
                    unreachable!()
                };
                sessions.insert(
                    label.to_owned(),
                    Session::new(
                        owner,
                        webkit,
                        channel.channel_on(webview.clone()),
                        main_thread,
                    )?,
                );
                return Ok(json!({ "nativeBackdrop": true }));
            }
            let owner = request.owner()?;
            let session = sessions
                .get_mut(label)
                .filter(|session| &session.owner == owner)
                .ok_or("Stale native frame owner")?;
            match request {
                Command::Create {
                    instance_id,
                    view_type,
                    text,
                    ..
                } => {
                    if !id(instance_id)
                        || view_type != EDITOR
                        || text.len() > TEXT_LIMIT
                        || session.controls.len() == MAX_VIEWS
                        || session.controls.contains_key(&instance_id)
                    {
                        return Err("Invalid Apple platform view registration".into());
                    }
                    let editor = Editor::new(
                        EditEvents {
                            channel: session.channel.clone(),
                            instance: instance_id,
                            updating: Cell::new(false),
                        },
                        &session.root,
                        &text,
                        main_thread,
                    );
                    session.editors.addSubview(editor.container());
                    session.controls.insert(instance_id, editor);
                }
                Command::Update {
                    instance_id, text, ..
                } => {
                    if text.len() > TEXT_LIMIT {
                        return Err("Native control text is too large".into());
                    }
                    session
                        .controls
                        .get(&instance_id)
                        .ok_or("Unknown Apple platform view")?
                        .set_text(&text);
                }
                Command::Remove { instance_id, .. } => {
                    if session.controls.remove(&instance_id).is_some() {
                        session.hide();
                    }
                }
                Command::Focus { instance_id, .. } => {
                    if let Some(instance_id) = instance_id {
                        session
                            .controls
                            .get(&instance_id)
                            .ok_or("Unknown Apple platform view")?
                            .focus()?;
                    } else {
                        for control in session.controls.values() {
                            control.release_focus();
                        }
                        #[cfg(target_os = "macos")]
                        webview.set_focus().map_err(text_error)?;
                        #[cfg(target_os = "ios")]
                        {
                            let _ = session.webview.becomeFirstResponder();
                        }
                    }
                }
                Command::Hide { through, .. } => {
                    if through > MAX_ID {
                        return Err("Invalid native view sequence".into());
                    }
                    session.hidden_through = session.hidden_through.max(through);
                    if session.submitted.is_none_or(|key| key.sequence <= through) {
                        session.hide();
                    }
                }
                Command::Close { .. } => {
                    sessions.remove(label);
                }
                Command::Open { .. } | Command::Probe => unreachable!(),
            }
            Ok(Value::Null)
        })
    })
    .await
}

#[tauri::command]
async fn apple_platform_view_frame(
    webview: Webview<Wry>,
    request: Request<'_>,
) -> Result<(), String> {
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) => Cow::Borrowed(bytes.as_slice()),
        // WKWebView's postMessage IPC fallback serializes a Uint8Array as JSON.
        InvokeBody::Json(Value::Array(values)) if values.len() <= 8 * 1024 * 1024 => Cow::Owned(
            values
                .iter()
                .map(|value| {
                    value
                        .as_u64()
                        .and_then(|byte| u8::try_from(byte).ok())
                        .ok_or("Invalid native frame byte")
                })
                .collect::<Result<Vec<_>, _>>()?,
        ),
        _ => return Err("Expected a native frame packet".into()),
    };
    let (frame, commands) = parse_frame(&bytes)?;
    let commands = commands.to_vec();
    ui(webview, move |webview, _, _| {
        SESSIONS.with_borrow_mut(|sessions| {
            sessions
                .get_mut(webview.label())
                .filter(|session| session.owner == frame.owner)
                .ok_or("Stale native frame owner")?
                .submit(frame, &commands)
        })
    })
    .await
}

struct Grants(&'static [&'static str]);

pub fn register(builder: Builder<Wry>, grants: &'static [&'static str]) -> Builder<Wry> {
    builder
        .manage(Grants(grants))
        .invoke_handler(tauri::generate_handler![
            apple_platform_view,
            apple_platform_view_frame
        ])
        .on_page_load(|webview, page| {
            if matches!(page.event(), tauri::webview::PageLoadEvent::Started) {
                SESSIONS.with_borrow_mut(|sessions| {
                    sessions.remove(webview.label());
                });
            }
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Destroyed => SESSIONS.with_borrow_mut(|sessions| {
                sessions.remove(window.label());
            }),
            WindowEvent::Focused(false) => SESSIONS.with_borrow(|sessions| {
                if let Some(session) = sessions.get(window.label()) {
                    for hit in &session.hits {
                        hit.input.cancel();
                    }
                }
            }),
            _ => {}
        })
}
