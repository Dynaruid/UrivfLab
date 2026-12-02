// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2013 The Flutter Authors. All rights reserved.
// See FlutterEngine-LICENSE.md for the reference-derived contact/inertia protocol.
use crate::input_trace::{InputTrace, Stage};
use crate::trackpad::{Event, Gesture, Origin, Status, Trackpad, Transform};
use std::{
    cell::{Cell, RefCell},
    panic::{catch_unwind, AssertUnwindSafe},
    rc::{Rc, Weak},
    sync::atomic::{AtomicU32, Ordering},
};
use windows::{
    core::{implement, Error, Ref, Result},
    Win32::{
        Foundation::{E_FAIL, E_INVALIDARG, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::DirectManipulation::*,
        System::{
            Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
            Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
            Threading::GetCurrentThreadId,
        },
        UI::{
            Input::Pointer::GetPointerType,
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::*,
        },
    },
};

pub fn monotonic_milliseconds() -> Result<f64> {
    let (mut now, mut frequency) = (0, 0);
    unsafe {
        QueryPerformanceCounter(&mut now)?;
        QueryPerformanceFrequency(&mut frequency)?;
    }
    Ok(now as f64 * 1000. / frequency as f64)
}

pub struct TimedGesture {
    pub pointer: u32,
    pub milliseconds: f64,
    pub event: Event,
}

struct Host {
    hwnd: HWND,
    root: HWND,
    pointer: u32,
    manager: IDirectManipulationManager,
    updates: IDirectManipulationUpdateManager,
    viewport: IDirectManipulationViewport,
    cookie: Cell<Option<u32>>,
    live: Cell<bool>,
    closed: Cell<bool>,
    armed: Cell<bool>,
    child_hook: Cell<bool>,
    root_hook: Cell<bool>,
    input: RefCell<Trackpad>,
    map: Box<dyn Fn(POINT) -> Option<Origin>>,
    emit: Box<dyn Fn(TimedGesture)>,
    frame_poll: RefCell<Option<Rc<dyn Fn()>>>,
    trace: Option<std::sync::Arc<InputTrace>>,
    diagnostics: bool,
    last_status: Cell<i32>,
    ticks: Cell<u64>,
    contents: Cell<u64>,
    emitted: Cell<u64>,
}

fn status(value: DIRECTMANIPULATION_STATUS) -> Status {
    match value {
        DIRECTMANIPULATION_RUNNING => Status::Running,
        DIRECTMANIPULATION_READY => Status::Ready,
        DIRECTMANIPULATION_INERTIA => Status::Inertia,
        _ => Status::Other,
    }
}

fn transform(content: &IDirectManipulationContent) -> Result<Transform> {
    let mut matrix = [0.; 6];
    unsafe {
        content.GetContentTransform(&mut matrix)?;
    }
    Ok(Transform {
        scale: matrix[0],
        x: matrix[4],
        y: matrix[5],
    })
}

impl Host {
    fn flags(&self) -> u32 {
        self.input.borrow().diagnostic_state().1
            | self.live.get() as u32
            | ((self.armed.get() as u32) << 5)
    }

    fn record(&self, stage: Stage, a: f64, b: f64, important: bool) {
        if let Some(trace) = &self.trace {
            let (generation, _) = self.input.borrow().diagnostic_state();
            trace.record(stage, 0, generation, self.pointer.into(), [a, b], important);
        }
    }

    fn diagnostic(&self, event: &str, hr: i32) {
        if self.diagnostics {
            use std::io::Write;
            if let Ok(ms) = monotonic_milliseconds() {
                let flags = self.flags();
                let _ = writeln!(std::io::stderr().lock(),
                    "URIVF_TRACKPAD {ms} {event} pointer={} hr={hr} status={} available={} running={} inertia={} interacting={} resetting={} armed={} ticks={} content={} emitted={}",
                    self.pointer,self.last_status.get(),flags&1,(flags>>1)&1,(flags>>2)&1,(flags>>3)&1,
                    (flags>>4)&1,(flags>>5)&1,self.ticks.get(),self.contents.get(),self.emitted.get());
            }
        }
    }

    fn fail(&self, error: Error) {
        self.record(
            Stage::PrecisionState,
            f64::from(error.code().0),
            self.flags().into(),
            true,
        );
        self.diagnostic("input-failed", error.code().0);
        self.close();
    }
    fn id(&self) -> usize {
        self as *const Self as usize
    }

    fn emit(&self, events: impl IntoIterator<Item = Event>) -> Result<()> {
        for event in events {
            if !self.live.get() {
                break;
            }
            self.emitted.set(self.emitted.get() + 1);
            if self.diagnostics
                && (!matches!(event.gesture, Gesture::Update { .. })
                    || self.emitted.get().is_multiple_of(32))
            {
                self.diagnostic(
                    match event.gesture {
                        Gesture::Start => "panZoomStart",
                        Gesture::Update { .. } => "panZoomUpdate",
                        Gesture::End => "panZoomEnd",
                        Gesture::Cancel => "cancel",
                        Gesture::InertiaCancel => "inertiaCancel",
                    },
                    0,
                );
            }
            if let Some(trace) = &self.trace {
                let (kind, dy) = match event.gesture {
                    Gesture::Start => (1, 0.0),
                    Gesture::Update { delta, .. } => (2, delta[1]),
                    Gesture::End => (3, 0.0),
                    Gesture::InertiaCancel => (4, 0.0),
                    Gesture::Cancel => (8, 0.0),
                };
                trace.record(
                    Stage::PrecisionEmit,
                    0,
                    event.origin.generation,
                    self.pointer.into(),
                    [kind as f64, dy],
                    kind != 2,
                );
            }
            (self.emit)(TimedGesture {
                pointer: self.pointer,
                milliseconds: monotonic_milliseconds()?,
                event,
            });
        }
        Ok(())
    }

    fn origin(&self) -> Result<Option<Origin>> {
        let mut point = POINT::default();
        unsafe {
            GetCursorPos(&mut point)?;
        }
        Ok((self.map)(point))
    }

    fn arm(&self) -> Result<()> {
        if self.live.get() && !self.armed.replace(true) {
            let poll = self.frame_poll.borrow().clone();
            if let Some(poll) = poll {
                poll();
            } else if unsafe { SetTimer(Some(self.hwnd), self.id(), 14, None) } == 0 {
                self.armed.set(false);
                return Err(Error::from_thread());
            } else {
                self.record(Stage::FrameRequested, 1., self.flags().into(), false);
            }
        }
        Ok(())
    }

    fn disarm(&self) {
        if self.armed.replace(false) && self.frame_poll.borrow().is_none() {
            let _ = unsafe { KillTimer(Some(self.hwnd), self.id()) };
        }
    }

    fn poll(&self) -> Result<()> {
        self.record(
            Stage::PrecisionTick,
            self.flags().into(),
            self.last_status.get().into(),
            false,
        );
        self.ticks.set(self.ticks.get() + 1);
        if self.ticks.get().is_multiple_of(60) {
            self.diagnostic("tick", 0);
        }
        let serial = self.input.borrow().reset_serial();
        unsafe {
            self.updates.Update(None)?;
        }
        if self.input.borrow().resetting() {
            let current = unsafe { self.viewport.GetStatus()? };
            self.input.borrow_mut().updated(serial, status(current));
        }
        if self.input.borrow().needs_poll() {
            self.arm()?;
        } else {
            self.disarm();
        }
        Ok(())
    }

    fn resize(&self) -> Result<()> {
        let mut rect = RECT::default();
        unsafe {
            GetClientRect(self.hwnd, &mut rect)?;
            if rect.right > 0 && rect.bottom > 0 {
                self.viewport.SetViewportRect(&rect)?;
            }
        }
        Ok(())
    }

    fn reset_transform(&self) -> Result<()> {
        let rect = unsafe { self.viewport.GetViewportRect()? };
        unsafe {
            self.viewport.ZoomToRect(
                rect.left as _,
                rect.top as _,
                rect.right as _,
                rect.bottom as _,
                false,
            )?;
        }
        self.arm()
    }

    fn cancel(&self) -> Result<()> {
        self.record(Stage::PrecisionInteraction, -1., self.flags().into(), true);
        self.diagnostic("cancel", 0);
        let active = self.input.borrow().needs_poll();
        let events = self.input.borrow_mut().cancel();
        self.disarm();
        self.emit(events)?;
        if active && self.live.get() {
            unsafe {
                self.viewport.ReleaseAllContacts()?;
                self.viewport.Stop()?;
            }
            self.reset_transform()?;
        }
        Ok(())
    }

    fn close(&self) {
        if self.closed.replace(true) {
            return;
        }
        let final_events = self.input.borrow_mut().cancel();
        let _ = catch_unwind(AssertUnwindSafe(|| self.emit(final_events)));
        self.live.set(false);
        self.disarm();
        unsafe {
            if self.child_hook.replace(false) {
                let _ = RemoveWindowSubclass(self.hwnd, Some(window_proc), self.id());
            }
            if self.root_hook.replace(false) {
                let _ = RemoveWindowSubclass(self.root, Some(window_proc), self.id());
            }
            if let Some(cookie) = self.cookie.take() {
                let _ = self.viewport.RemoveEventHandler(cookie);
            }
            let _ = self.viewport.Disable();
            let _ = self.viewport.Abandon();
            let _ = self.manager.Deactivate(self.hwnd);
        }
    }

    fn message(&self, hwnd: HWND, msg: u32, w: WPARAM) -> Result<bool> {
        match msg {
            WM_TIMER if hwnd == self.hwnd && w.0 == self.id() => {
                if self.armed.get() {
                    self.record(Stage::ClockReady, 1., 0., false);
                    self.poll()?;
                }
                return Ok(true);
            }
            DM_POINTERHITTEST => {
                let id = (w.0 & 0xffff) as u32;
                if let Some(trace) = &self.trace {
                    trace.record(
                        Stage::PrecisionInteraction,
                        0,
                        0,
                        id.into(),
                        [msg.into(), self.flags().into()],
                        true,
                    );
                }
                self.diagnostic("hittest", 0);
                let mut kind = POINTER_INPUT_TYPE::default();
                if unsafe { GetPointerType(id, &mut kind) }.is_ok()
                    && kind == PT_TOUCHPAD
                    && self.origin()?.is_some()
                {
                    if self.input.borrow().resetting() {
                        self.poll()?;
                    }
                    if !self.input.borrow().resetting() {
                        unsafe {
                            self.viewport.SetContact(id)?;
                        }
                        self.poll()?;
                        self.arm()?;
                        return Ok(true);
                    }
                }
            }
            WM_SIZE if hwnd == self.hwnd => {
                self.cancel()?;
                self.resize()?;
            }
            WM_ACTIVATEAPP if w.0 == 0 => self.cancel()?,
            WM_CANCELMODE => self.cancel()?,
            WM_NCDESTROY => self.close(),
            _ => {}
        }
        Ok(false)
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    _id: usize,
    data: usize,
) -> LRESULT {
    // attach installs this hook while an Rc is alive, close removes both hooks on
    // the same thread. Keep it alive through a reentrant user callback.
    let ptr = data as *const Host;
    unsafe {
        Rc::increment_strong_count(ptr);
    }
    let host = unsafe { Rc::from_raw(ptr) };
    if host.live.get() && !host.closed.get() {
        match catch_unwind(AssertUnwindSafe(|| host.message(hwnd, msg, w))) {
            Ok(Ok(true)) => return LRESULT(0),
            Ok(Ok(false)) => (),
            Ok(Err(e)) => host.fail(e),
            Err(_) => host.fail(Error::from_hresult(E_FAIL)),
        }
    }
    unsafe { DefSubclassProc(hwnd, msg, w, l) }
}

#[implement(
    IDirectManipulationViewportEventHandler,
    IDirectManipulationInteractionEventHandler
)]
struct Handler {
    host: Weak<Host>,
    thread: u32,
}

impl Handler_Impl {
    fn callback(&self, f: impl FnOnce(&Host) -> Result<()>) -> Result<()> {
        if unsafe { GetCurrentThreadId() } != self.thread {
            return Err(Error::from_hresult(E_FAIL));
        }
        let Some(host) = self
            .host
            .upgrade()
            .filter(|h| h.live.get() && !h.closed.get())
        else {
            return Ok(());
        };
        match catch_unwind(AssertUnwindSafe(|| f(&host))) {
            Ok(Ok(())) => Ok(()),
            failed => {
                let error = failed
                    .ok()
                    .and_then(Result::err)
                    .unwrap_or_else(|| Error::from_hresult(E_FAIL));
                host.fail(error);
                Ok(())
            }
        }
    }
}

impl IDirectManipulationViewportEventHandler_Impl for Handler_Impl {
    fn OnViewportStatusChanged(
        &self,
        _: Ref<IDirectManipulationViewport>,
        next: DIRECTMANIPULATION_STATUS,
        previous: DIRECTMANIPULATION_STATUS,
    ) -> Result<()> {
        self.callback(|host| {
            host.record(
                Stage::PrecisionState,
                next.0.into(),
                (previous.0 as u32 | (host.flags() << 16)).into(),
                true,
            );
            host.last_status.set(next.0);
            if host.diagnostics {
                host.diagnostic(&format!("status-from-{}", previous.0), 0);
            }
            if host.input.borrow().resetting() {
                return Ok(());
            }
            let (origin, t) = if next == DIRECTMANIPULATION_RUNNING {
                let content = unsafe { host.viewport.GetPrimaryContent()? };
                (host.origin()?, transform(&content)?)
            } else {
                (None, Transform::default())
            };
            let events = host
                .input
                .borrow_mut()
                .status(status(next), status(previous), origin, t);
            host.emit(events)?;
            if !host.live.get() {
                return Ok(());
            }
            if host.input.borrow().resetting() {
                host.reset_transform()?;
            }
            if host.input.borrow().needs_poll() {
                host.arm()?;
            }
            Ok(())
        })
    }
    fn OnViewportUpdated(&self, _: Ref<IDirectManipulationViewport>) -> Result<()> {
        Ok(())
    }
    fn OnContentUpdated(
        &self,
        _: Ref<IDirectManipulationViewport>,
        content: Ref<IDirectManipulationContent>,
    ) -> Result<()> {
        self.callback(|host| {
            let t = transform(content.ok()?)?;
            host.record(Stage::PrecisionContent, t.x.into(), t.y.into(), false);
            host.contents.set(host.contents.get() + 1);
            if host.contents.get() % 32 == 1 {
                host.diagnostic("content", 0);
            }
            let event = host.input.borrow_mut().content(t);
            host.emit(event)
        })
    }
}

impl IDirectManipulationInteractionEventHandler_Impl for Handler_Impl {
    fn OnInteraction(
        &self,
        _: Ref<IDirectManipulationViewport2>,
        kind: DIRECTMANIPULATION_INTERACTION_TYPE,
    ) -> Result<()> {
        self.callback(|host| {
            host.record(
                Stage::PrecisionInteraction,
                kind.0.into(),
                host.flags().into(),
                true,
            );
            if host.diagnostics {
                host.diagnostic(&format!("interaction-{}", kind.0), 0);
            }
            if kind == DIRECTMANIPULATION_INTERACTION_BEGIN
                || kind == DIRECTMANIPULATION_INTERACTION_END
            {
                host.input
                    .borrow_mut()
                    .interaction(kind == DIRECTMANIPULATION_INTERACTION_BEGIN);
            }
            host.arm()
        })
    }
}

/// Opt in only on a surface whose host owns pan/zoom dispatch and wheel suppression.
pub struct PrecisionTrackpad(Rc<Host>);

impl PrecisionTrackpad {
    pub fn attach(
        hwnd: HWND,
        map: impl Fn(POINT) -> Option<Origin> + 'static,
        emit: impl Fn(TimedGesture) + 'static,
    ) -> Result<Self> {
        let thread = unsafe { GetCurrentThreadId() };
        if unsafe { GetWindowThreadProcessId(hwnd, None) } != thread {
            return Err(Error::from_hresult(E_INVALIDARG));
        }
        static NEXT: AtomicU32 = AtomicU32::new(1 << 30);
        let pointer = NEXT
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| v.checked_add(1))
            .map_err(|_| Error::from_hresult(E_FAIL))?
            + 1;
        unsafe {
            let manager: IDirectManipulationManager =
                CoCreateInstance(&DirectManipulationManager, None, CLSCTX_INPROC_SERVER)?;
            let updates = manager.GetUpdateManager()?;
            let viewport = manager.CreateViewport(None, hwnd)?;
            let root = GetAncestor(hwnd, GA_ROOT);
            let this = Self(Rc::new(Host {
                hwnd,
                root,
                pointer,
                manager,
                updates,
                viewport,
                live: Cell::new(false),
                closed: Cell::new(false),
                armed: Cell::new(false),
                cookie: Cell::new(None),
                child_hook: Cell::new(false),
                root_hook: Cell::new(false),
                input: RefCell::default(),
                map: Box::new(map),
                emit: Box::new(emit),
                frame_poll: RefCell::default(),
                trace: InputTrace::configured(),
                diagnostics: std::env::var_os("URIVF_TRACKPAD_DIAGNOSTICS").as_deref()
                    == Some("1".as_ref()),
                last_status: Cell::new(DIRECTMANIPULATION_BUILDING.0),
                ticks: Cell::new(0),
                contents: Cell::new(0),
                emitted: Cell::new(0),
            }));
            let h = &this.0;
            h.viewport.ActivateConfiguration(
                DIRECTMANIPULATION_CONFIGURATION_INTERACTION
                    | DIRECTMANIPULATION_CONFIGURATION_TRANSLATION_X
                    | DIRECTMANIPULATION_CONFIGURATION_TRANSLATION_Y
                    | DIRECTMANIPULATION_CONFIGURATION_SCALING
                    | DIRECTMANIPULATION_CONFIGURATION_TRANSLATION_INERTIA,
            )?;
            h.viewport
                .SetViewportOptions(DIRECTMANIPULATION_VIEWPORT_OPTIONS_MANUALUPDATE)?;
            let handler: IDirectManipulationViewportEventHandler = Handler {
                host: Rc::downgrade(h),
                thread,
            }
            .into();
            h.cookie
                .set(Some(h.viewport.AddEventHandler(Some(hwnd), &handler)?));
            h.resize()?;
            h.manager.Activate(hwnd)?;
            h.viewport.Enable()?;
            if !SetWindowSubclass(hwnd, Some(window_proc), h.id(), h.id()).as_bool() {
                return Err(Error::from_thread());
            }
            h.child_hook.set(true);
            if root != hwnd {
                if !SetWindowSubclass(root, Some(window_proc), h.id(), h.id()).as_bool() {
                    return Err(Error::from_thread());
                }
                h.root_hook.set(true);
            }
            h.live.set(true);
            h.poll()?;
            h.diagnostic("initialized", 0);
            Ok(this)
        }
    }

    pub fn owns_wheel(&self) -> bool {
        self.0.live.get() && self.0.input.borrow().owns_wheel()
    }
    pub fn poll_frame(&self) -> Result<()> {
        if self.0.live.get() && self.0.armed.get() {
            self.0.poll()?;
        }
        Ok(())
    }
    pub fn coordinate(&self, request: Option<Rc<dyn Fn()>>) -> Result<()> {
        self.0.disarm();
        *self.0.frame_poll.borrow_mut() = request;
        if self.0.input.borrow().needs_poll() {
            self.0.arm()?;
        }
        Ok(())
    }
    pub fn cancel(&self) -> Result<()> {
        self.0.cancel()
    }
}

impl Drop for PrecisionTrackpad {
    fn drop(&mut self) {
        let _ = catch_unwind(AssertUnwindSafe(|| self.0.cancel()));
        self.0.close();
    }
}
