// SPDX-License-Identifier: BSD-3-Clause
//! Nonvisual ACP endpoint for a host that owns the document and its display geometry.
use crate::{document::*, text_data::formatted_text};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::{
    cell::{Cell, RefCell},
    ops::Range,
    rc::{Rc, Weak},
};
use windows::Win32::System::Ole::{CONNECT_E_ADVISELIMIT, CONNECT_E_NOCONNECTION};
use windows::{
    core::{
        implement, Error, IUnknown, Interface, Ref, Result, BOOL, GUID, HRESULT, PCWSTR, PWSTR,
    },
    Win32::{
        Foundation::*,
        System::{
            Com::{IDataObject, FORMATETC},
            Threading::GetCurrentThreadId,
        },
        UI::{TextServices::*, WindowsAndMessaging::GetWindowThreadProcessId},
    },
};

pub type UiDispatcher = dyn Fn(Box<dyn FnOnce()>);
pub type DocumentChanged = dyn Fn(u64, &Value);
pub struct StoreCallbacks {
    /// Queue onto the owning UI dispatcher, after the current lock grant returns.
    pub post: Box<UiDispatcher>,
    pub changed: Box<DocumentChanged>,
    pub screen: Box<dyn Fn(Rect) -> Option<RECT>>,
    pub hit: Box<dyn Fn(POINT, u32) -> Option<usize>>,
}

struct State {
    hwnd: HWND,
    thread: u32,
    document: Rc<TextDocument>,
    maximum: usize,
    callbacks: StoreCallbacks,
    sink: RefCell<Option<ITextStoreACPSink>>,
    sink_mask: Cell<u32>,
    read_only: Cell<bool>,
    lock: Cell<u32>,
    pending: Cell<u32>,
    queued: Cell<bool>,
    closed: Cell<bool>,
    interim: Cell<bool>,
    composition: RefCell<Option<ITfCompositionView>>,
    draft: RefCell<Option<NativeEdit>>,
}
fn err(hr: HRESULT) -> Error {
    Error::from_hresult(hr)
}
fn callback<T>(f: impl FnOnce() -> T) -> Result<T> {
    catch_unwind(AssertUnwindSafe(f)).map_err(|_| err(E_UNEXPECTED))
}
fn edit_error(e: EditError) -> Error {
    err(match e {
        EditError::Busy => TS_E_NOLOCK,
        EditError::Closed => E_UNEXPECTED,
        _ => TS_E_INVALIDPOS,
    })
}
fn span(text: &[u16], start: i32, end: i32, boundary: bool) -> Result<Range<usize>> {
    if start < 0 || end < start || end as usize > text.len() {
        return Err(err(TS_E_INVALIDPOS));
    }
    let r = start as usize..end as usize;
    if boundary && (!scalar_boundary(text, r.start) || !scalar_boundary(text, r.end)) {
        return Err(err(TS_E_INVALIDPOS));
    }
    Ok(r)
}
fn out<T>(p: *mut T, value: T) -> Result<()> {
    if p.is_null() {
        return Err(err(E_INVALIDARG));
    }
    unsafe {
        p.write(value);
    }
    Ok(())
}
fn extent(range: &ITfRange) -> Result<Range<usize>> {
    let acp: ITfRangeACP = range.cast()?;
    let (mut start, mut len) = (0, 0);
    unsafe {
        acp.GetExtent(&mut start, &mut len)?;
    }
    let end = start
        .checked_add(len)
        .filter(|_| start >= 0 && len >= 0)
        .ok_or_else(|| err(TS_E_INVALIDPOS))?;
    Ok(start as usize..end as usize)
}
impl State {
    fn check(&self) -> Result<()> {
        if unsafe { GetCurrentThreadId() } != self.thread {
            return Err(err(RPC_E_WRONG_THREAD));
        }
        if self.closed.get() {
            return Err(err(E_UNEXPECTED));
        }
        Ok(())
    }
    fn read(&self, lock: bool) -> Result<Value> {
        self.check()?;
        if lock && self.lock.get() == 0 {
            return Err(err(TS_E_NOLOCK));
        }
        if let Some(draft) = self.draft.borrow().as_ref() {
            return Ok(draft.draft.clone());
        }
        self.document.snapshot().map(|(_, v)| v).map_err(edit_error)
    }
    fn notify(&self) -> Result<()> {
        let (revision, value) = self.document.snapshot().map_err(edit_error)?;
        callback(|| (self.callbacks.changed)(revision, &value))
    }
    fn metadata(&self, range: Option<Range<usize>>) -> Result<()> {
        if let Some(draft) = self.draft.borrow_mut().as_mut() {
            draft.draft.composing = range;
            return Ok(());
        }
        let mut edit = self.document.begin_edit().map_err(edit_error)?;
        edit.draft.composing = range;
        if edit.commit().map_err(edit_error)? {
            self.notify()?;
        }
        Ok(())
    }
    fn grant(self: &Rc<Self>, mode: u32) -> Result<HRESULT> {
        self.check()?;
        let sink = self
            .sink
            .borrow()
            .clone()
            .ok_or_else(|| err(E_UNEXPECTED))?;
        if mode == TS_LF_READWRITE.0 {
            self.draft
                .replace(Some(self.document.begin_edit().map_err(edit_error)?));
        }
        self.lock.set(mode);
        let previous_interim = self.interim.get();
        let result = unsafe { sink.OnLockGranted(TEXT_STORE_LOCK_FLAGS(mode)) };
        let result = result.and_then(|()| {
            self.check()?;
            let composition = self.composition.borrow().clone();
            if let Some(c) = composition {
                let extent = extent(&unsafe { c.GetRange()? })?;
                if let Some(d) = self.draft.borrow_mut().as_mut() {
                    d.draft.composing = Some(extent);
                }
            }
            let draft = self.draft.take();
            draft.map_or(Ok(false), |d| d.commit().map_err(edit_error))
        });
        self.draft.take();
        self.lock.set(0);
        if result.is_err() {
            self.interim.set(previous_interim);
        }
        if matches!(result, Ok(true)) {
            self.notify()?;
        }
        if self.pending.get() != 0 && !self.closed.get() && !self.queued.replace(true) {
            let weak = Rc::downgrade(self);
            callback(|| {
                (self.callbacks.post)(Box::new(move || {
                    if let Some(s) = weak.upgrade() {
                        s.queued.set(false);
                        let flags = s.pending.replace(0);
                        if flags != 0 && !s.closed.get() && s.sink.borrow().is_some() {
                            let _ = s.grant(flags);
                        }
                    }
                }))
            })?;
        }
        Ok(result.err().map_or(S_OK, |e| e.code()))
    }

    fn write_text(&self, start: i32, end: i32, p: &PCWSTR, n: u32) -> Result<TS_TEXTCHANGE> {
        self.check()?;
        if self.read_only.get() {
            return Err(err(TS_E_READONLY));
        }
        let mut draft = self.draft.borrow_mut();
        let state = &mut draft.as_mut().ok_or_else(|| err(TS_E_NOLOCK))?.draft;
        let span = span(&state.text, start, end, true)?;
        if n as usize > self.maximum - (state.text.len() - span.len()) {
            return Err(err(TS_E_INVALIDPOS));
        }
        let input = if n == 0 {
            &[][..]
        } else {
            if p.is_null() {
                return Err(err(E_INVALIDARG));
            }
            unsafe { std::slice::from_raw_parts(p.0, n as usize) }
        };
        if char::decode_utf16(input.iter().copied()).any(|c| c.is_err()) {
            return Err(err(TS_E_INVALIDPOS));
        }
        let focus = span.start + input.len();
        state.text.splice(span, input.iter().copied());
        state.selection = Selection {
            anchor: focus,
            focus,
        };
        self.interim.set(false);
        Ok(TS_TEXTCHANGE {
            acpStart: start,
            acpOldEnd: end,
            acpNewEnd: focus as i32,
        })
    }
}

#[implement(ITextStoreACP, ITfContextOwnerCompositionSink)]
struct Store {
    state: Weak<State>,
    thread: u32,
}
impl Store_Impl {
    fn live(&self) -> Result<Rc<State>> {
        if unsafe { GetCurrentThreadId() } != self.thread {
            return Err(err(RPC_E_WRONG_THREAD));
        }
        let state = self.state.upgrade().ok_or_else(|| err(E_UNEXPECTED))?;
        state.check()?;
        Ok(state)
    }
}

pub struct AcpDocument {
    state: Rc<State>,
    store: ITextStoreACP,
}
impl AcpDocument {
    pub fn new(hwnd: HWND, document: Rc<TextDocument>, callbacks: StoreCallbacks) -> Result<Self> {
        let thread = unsafe { GetCurrentThreadId() };
        if unsafe { GetWindowThreadProcessId(hwnd, None) } != thread {
            return Err(err(E_INVALIDARG));
        }
        let maximum = document.maximum_units().map_err(edit_error)?;
        let state = Rc::new(State {
            hwnd,
            thread,
            document,
            maximum,
            callbacks,
            sink: RefCell::default(),
            sink_mask: Cell::new(0),
            read_only: Cell::new(false),
            lock: Cell::new(0),
            pending: Cell::new(0),
            queued: Cell::new(false),
            closed: Cell::new(false),
            interim: Cell::new(false),
            composition: RefCell::default(),
            draft: RefCell::default(),
        });
        let store = Store {
            state: Rc::downgrade(&state),
            thread,
        }
        .into();
        Ok(Self { state, store })
    }
    pub fn store(&self) -> &ITextStoreACP {
        &self.store
    }
    pub fn set_read_only(&self, read_only: bool) -> Result<()> {
        self.state.check()?;
        if self.state.read_only.replace(read_only) != read_only
            && self.state.sink_mask.get() & TS_AS_STATUS_CHANGE != 0
        {
            let sink = self.state.sink.borrow().clone();
            if let Some(sink) = sink {
                unsafe {
                    sink.OnStatusChange(TS_SD_READONLY)?;
                }
            }
        }
        Ok(())
    }
    pub fn close(&self) {
        self.state.closed.set(true);
        self.state.pending.set(0);
        self.state.draft.take();
        self.state.sink.take();
        self.state.composition.take();
        self.state.document.close();
    }
}
impl Drop for AcpDocument {
    fn drop(&mut self) {
        self.close();
    }
}

impl ITextStoreACP_Impl for Store_Impl {
    fn AdviseSink(&self, riid: *const GUID, unknown: Ref<IUnknown>, mask: u32) -> Result<()> {
        let s = self.live()?;
        if unsafe { riid.as_ref() } != Some(&ITextStoreACPSink::IID) {
            return Err(err(E_INVALIDARG));
        }
        let sink: ITextStoreACPSink = unknown.ok()?.cast()?;
        if s.sink.borrow().as_ref().is_some_and(|old| old != &sink) {
            return Err(err(CONNECT_E_ADVISELIMIT));
        }
        s.sink.replace(Some(sink));
        s.sink_mask.set(mask);
        Ok(())
    }
    fn UnadviseSink(&self, unknown: Ref<IUnknown>) -> Result<()> {
        let s = self.live()?;
        let sink: ITextStoreACPSink = unknown.ok()?.cast()?;
        if s.sink.borrow().as_ref() != Some(&sink) {
            return Err(err(CONNECT_E_NOCONNECTION));
        }
        s.sink.take();
        s.pending.set(0);
        Ok(())
    }
    fn RequestLock(&self, flags: u32) -> Result<HRESULT> {
        let s = self.live()?;
        let mode = flags & !TS_LF_SYNC;
        if (mode != TS_LF_READ.0 && mode != TS_LF_READWRITE.0) || s.sink.borrow().is_none() {
            return Err(err(E_INVALIDARG));
        }
        if s.lock.get() != 0 {
            if flags & TS_LF_SYNC != 0 {
                return Ok(TS_E_SYNCHRONOUS);
            }
            s.pending.set(s.pending.get() | mode);
            return Ok(TS_S_ASYNC);
        }
        s.grant(mode)
    }
    fn GetStatus(&self) -> Result<TS_STATUS> {
        let s = self.live()?;
        Ok(TS_STATUS {
            dwDynamicFlags: if s.read_only.get() { TS_SD_READONLY } else { 0 },
            dwStaticFlags: TS_SS_NOHIDDENTEXT,
        })
    }
    fn QueryInsert(&self, start: i32, end: i32, n: u32, a: *mut i32, b: *mut i32) -> Result<()> {
        let s = self.live()?;
        let text = s.read(false)?.text;
        let r = span(&text, start, end, true)?;
        if n as usize > s.maximum - (text.len() - r.len()) {
            return Err(err(TS_E_INVALIDPOS));
        }
        out(a, start)?;
        out(b, end)
    }
    fn GetSelection(
        &self,
        index: u32,
        count: u32,
        selection: *mut TS_SELECTION_ACP,
        fetched: *mut u32,
    ) -> Result<()> {
        out(fetched, 0)?;
        let s = self.live()?;
        let v = s.read(true)?.selection;
        if index != 0 && index != TS_DEFAULT_SELECTION {
            return Err(err(TS_E_NOSELECTION));
        }
        if count > 0 {
            let interim = s.interim.get();
            out(
                selection,
                TS_SELECTION_ACP {
                    acpStart: v.anchor.min(v.focus) as i32,
                    acpEnd: v.anchor.max(v.focus) as i32,
                    style: TS_SELECTIONSTYLE {
                        ase: if interim {
                            TS_AE_NONE
                        } else if v.focus < v.anchor {
                            TS_AE_START
                        } else {
                            TS_AE_END
                        },
                        fInterimChar: interim.into(),
                    },
                },
            )?;
            out(fetched, 1)?;
        }
        Ok(())
    }
    fn SetSelection(&self, count: u32, selection: *const TS_SELECTION_ACP) -> Result<()> {
        let s = self.live()?;
        if count != 1 {
            return Err(err(E_INVALIDARG));
        }
        let input = unsafe { selection.as_ref() }.ok_or_else(|| err(E_INVALIDARG))?;
        let mut draft = s.draft.borrow_mut();
        let v = &mut draft.as_mut().ok_or_else(|| err(TS_E_NOLOCK))?.draft;
        let r = span(&v.text, input.acpStart, input.acpEnd, true)?;
        if !matches!(input.style.ase, TS_AE_START | TS_AE_END | TS_AE_NONE) {
            return Err(err(E_INVALIDARG));
        }
        let interim = input.style.fInterimChar.as_bool();
        s.interim.set(interim);
        let (anchor, focus) = if !interim && input.style.ase == TS_AE_START {
            (r.end, r.start)
        } else {
            (r.start, r.end)
        };
        v.selection = Selection { anchor, focus };
        Ok(())
    }
    fn GetText(
        &self,
        start: i32,
        end: i32,
        plain: PWSTR,
        count: u32,
        fetched: *mut u32,
        runs: *mut TS_RUNINFO,
        run_count: u32,
        run_fetched: *mut u32,
        next: *mut i32,
    ) -> Result<()> {
        out(fetched, 0)?;
        out(run_fetched, 0)?;
        out(next, start)?;
        if count > 0 && plain.is_null() || run_count > 0 && runs.is_null() {
            return Err(err(E_INVALIDARG));
        }
        let v = self.live()?.read(true)?;
        let r = span(
            &v.text,
            start,
            if end == -1 { v.text.len() as i32 } else { end },
            false,
        )?;
        let copied = if count > 0 {
            r.len().min(count as usize)
        } else if run_count > 0 {
            r.len()
        } else {
            0
        };
        if count > 0 && copied > 0 {
            unsafe {
                std::ptr::copy_nonoverlapping(v.text[r.clone()].as_ptr(), plain.0, copied);
            }
            out(fetched, copied as u32)?;
        }
        if run_count > 0 && copied > 0 {
            out(
                runs,
                TS_RUNINFO {
                    uCount: copied as u32,
                    r#type: TS_RT_PLAIN,
                },
            )?;
            out(run_fetched, 1)?;
        }
        out(next, start + copied as i32)
    }
    fn SetText(&self, _: u32, a: i32, b: i32, p: &PCWSTR, n: u32) -> Result<TS_TEXTCHANGE> {
        self.live()?.write_text(a, b, p, n)
    }
    fn GetFormattedText(&self, a: i32, b: i32) -> Result<IDataObject> {
        let v = self.live()?.read(true)?;
        let r = span(
            &v.text,
            a,
            if b == -1 { v.text.len() as i32 } else { b },
            false,
        )?;
        Ok(formatted_text(&v.text[r]))
    }
    fn GetEmbedded(&self, pos: i32, _: *const GUID, _: *const GUID) -> Result<IUnknown> {
        let v = self.live()?.read(true)?;
        span(&v.text, pos, pos, false)?;
        Err(err(TS_E_NOOBJECT))
    }
    fn QueryInsertEmbedded(&self, _: *const GUID, _: *const FORMATETC) -> Result<BOOL> {
        self.live()?;
        Ok(false.into())
    }
    fn InsertEmbedded(&self, _: u32, _: i32, _: i32, _: Ref<IDataObject>) -> Result<TS_TEXTCHANGE> {
        Err(err(if self.live()?.lock.get() == TS_LF_READWRITE.0 {
            TS_E_FORMAT
        } else {
            TS_E_NOLOCK
        }))
    }
    fn InsertEmbeddedAtSelection(
        &self,
        _: u32,
        _: Ref<IDataObject>,
        _: *mut i32,
        _: *mut i32,
        _: *mut TS_TEXTCHANGE,
    ) -> Result<()> {
        Err(err(if self.live()?.lock.get() == TS_LF_READWRITE.0 {
            TS_E_FORMAT
        } else {
            TS_E_NOLOCK
        }))
    }
    fn InsertTextAtSelection(
        &self,
        flags: u32,
        p: &PCWSTR,
        n: u32,
        start: *mut i32,
        end: *mut i32,
        change: *mut TS_TEXTCHANGE,
    ) -> Result<()> {
        if !matches!(flags, 0 | TS_IAS_QUERYONLY | TS_IAS_NOQUERY) || n > 0 && p.is_null() {
            return Err(err(E_INVALIDARG));
        }
        let s = self.live()?;
        let v = s.read(true)?;
        let a = v.selection.anchor.min(v.selection.focus);
        let b = v.selection.anchor.max(v.selection.focus);
        if n as usize > s.maximum - (v.text.len() - (b - a)) {
            return Err(err(TS_E_INVALIDPOS));
        }
        if flags != TS_IAS_QUERYONLY && s.lock.get() != TS_LF_READWRITE.0 {
            return Err(err(TS_E_NOLOCK));
        }
        if flags != TS_IAS_NOQUERY {
            out(start, a as i32)?;
            out(end, (a + n as usize) as i32)?;
        }
        if flags != TS_IAS_QUERYONLY {
            if change.is_null() {
                return Err(err(E_INVALIDARG));
            }
            out(change, s.write_text(a as i32, b as i32, p, n)?)?;
        }
        Ok(())
    }
    fn RequestSupportedAttrs(&self, _: u32, count: u32, attrs: *const GUID) -> Result<()> {
        self.live()?;
        if count > 0 && attrs.is_null() {
            return Err(err(E_INVALIDARG));
        }
        Ok(())
    }
    fn RequestAttrsAtPosition(
        &self,
        pos: i32,
        count: u32,
        attrs: *const GUID,
        flags: u32,
    ) -> Result<()> {
        let v = self.live()?.read(true)?;
        span(&v.text, pos, pos, false)?;
        self.RequestSupportedAttrs(flags, count, attrs)
    }
    fn RequestAttrsTransitioningAtPosition(
        &self,
        pos: i32,
        count: u32,
        attrs: *const GUID,
        flags: u32,
    ) -> Result<()> {
        self.RequestAttrsAtPosition(pos, count, attrs, flags)
    }
    fn FindNextAttrTransition(
        &self,
        start: i32,
        halt: i32,
        count: u32,
        attrs: *const GUID,
        flags: u32,
        next: *mut i32,
        found: *mut BOOL,
        offset: *mut i32,
    ) -> Result<()> {
        self.RequestAttrsAtPosition(start, count, attrs, flags)?;
        self.RequestAttrsAtPosition(halt, count, attrs, flags)?;
        out(next, halt)?;
        out(found, false.into())?;
        out(offset, 0)
    }
    fn RetrieveRequestedAttrs(
        &self,
        n: u32,
        values: *mut TS_ATTRVAL,
        fetched: *mut u32,
    ) -> Result<()> {
        self.live()?;
        if n > 0 && values.is_null() {
            return Err(err(E_INVALIDARG));
        }
        out(fetched, 0)
    }
    fn GetEndACP(&self) -> Result<i32> {
        Ok(self.live()?.read(true)?.text.len() as i32)
    }
    fn GetActiveView(&self) -> Result<u32> {
        self.live()?;
        Ok(1)
    }
    fn GetWnd(&self, view: u32) -> Result<HWND> {
        if view != 1 {
            return Err(err(E_INVALIDARG));
        }
        Ok(self.live()?.hwnd)
    }
    fn GetScreenExt(&self, view: u32) -> Result<RECT> {
        self.GetWnd(view)?;
        let s = self.live()?;
        let old = s
            .document
            .current_frame()
            .ok_or_else(|| err(TS_E_NOLAYOUT))?;
        let rect =
            callback(|| (s.callbacks.screen)(old.1.clip))?.ok_or_else(|| err(TS_E_NOLAYOUT))?;
        if s.document.current_frame() != Some(old) {
            return Err(err(TS_E_NOLAYOUT));
        }
        Ok(rect)
    }
    fn GetACPFromPoint(&self, view: u32, p: *const POINT, flags: u32) -> Result<i32> {
        self.GetWnd(view)?;
        let s = self.live()?;
        let v = s.read(true)?;
        let p = unsafe { p.as_ref() }.ok_or_else(|| err(E_INVALIDARG))?;
        let frame = s
            .document
            .current_frame()
            .ok_or_else(|| err(TS_E_NOLAYOUT))?;
        let at = callback(|| (s.callbacks.hit)(*p, flags))?.ok_or_else(|| err(TS_E_NOLAYOUT))?;
        if s.document.current_frame() != Some(frame) {
            return Err(err(TS_E_NOLAYOUT));
        }
        if !scalar_boundary(&v.text, at) {
            return Err(err(TS_E_INVALIDPOINT));
        }
        Ok(at as i32)
    }
    fn GetTextExt(
        &self,
        view: u32,
        a: i32,
        b: i32,
        rect: *mut RECT,
        clipped: *mut BOOL,
    ) -> Result<()> {
        self.GetWnd(view)?;
        let s = self.live()?;
        let v = s.read(true)?;
        let r = span(&v.text, a, b, a == b)?;
        let frame = s
            .document
            .current_frame()
            .ok_or_else(|| err(TS_E_NOLAYOUT))?;
        let bounds = s
            .document
            .text_bounds(r)
            .map_err(edit_error)?
            .ok_or_else(|| err(TS_E_NOLAYOUT))?;
        let screen =
            callback(|| (s.callbacks.screen)(bounds))?.ok_or_else(|| err(TS_E_NOLAYOUT))?;
        let clip = frame.1.clip;
        if s.document.current_frame() != Some(frame) {
            return Err(err(TS_E_NOLAYOUT));
        }
        out(rect, screen)?;
        out(
            clipped,
            (bounds.x < clip.x
                || bounds.y < clip.y
                || bounds.x + bounds.width > clip.x + clip.width
                || bounds.y + bounds.height > clip.y + clip.height)
                .into(),
        )
    }
}

impl ITfContextOwnerCompositionSink_Impl for Store_Impl {
    fn OnStartComposition(&self, composition: Ref<ITfCompositionView>) -> Result<BOOL> {
        let s = self.live()?;
        if s.read_only.get() || s.composition.borrow().is_some() {
            return Ok(false.into());
        }
        let c = composition.ok()?;
        let r = extent(&unsafe { c.GetRange()? })?;
        let v = s.read(false)?;
        span(&v.text, r.start as _, r.end as _, true)?;
        s.composition.replace(Some(c.clone()));
        if let Err(e) = s.metadata(Some(r)) {
            s.composition.take();
            return Err(e);
        }
        Ok((!s.closed.get()).into())
    }
    fn OnUpdateComposition(
        &self,
        composition: Ref<ITfCompositionView>,
        range: Ref<ITfRange>,
    ) -> Result<()> {
        let s = self.live()?;
        if s.composition.borrow().as_ref() != Some(composition.ok()?) {
            return Err(err(E_INVALIDARG));
        }
        if let Some(range) = range.as_ref() {
            s.metadata(Some(extent(range)?))?;
        }
        Ok(())
    }
    fn OnEndComposition(&self, composition: Ref<ITfCompositionView>) -> Result<()> {
        let s = self.live()?;
        if s.composition.borrow().as_ref() != Some(composition.ok()?) {
            return Err(err(E_INVALIDARG));
        }
        s.composition.take();
        s.metadata(None)
    }
}
