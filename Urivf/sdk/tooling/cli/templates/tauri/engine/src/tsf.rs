// SPDX-License-Identifier: BSD-3-Clause
//! Observe a TSF-owned ACP context under its own read cookie. The owning editor
//! continues to handle keys, focus, composition and its UI Automation provider.
use crate::document::{EditError, Selection, TextDocument};
use std::{
    cell::Cell,
    mem::ManuallyDrop,
    ops::Range,
    rc::{Rc, Weak},
};
use windows::{
    core::{implement, Error, Interface, Ref, Result},
    Win32::{
        Foundation::{E_INVALIDARG, E_UNEXPECTED, RPC_E_WRONG_THREAD},
        System::Threading::GetCurrentThreadId,
        UI::TextServices::*,
    },
};

fn extent(range: &ITfRange) -> Result<Range<usize>> {
    let acp: ITfRangeACP = range.cast()?;
    let (mut from, mut len) = (0, 0);
    unsafe {
        acp.GetExtent(&mut from, &mut len)?;
    }
    let end = from
        .checked_add(len)
        .filter(|_| from >= 0 && len >= 0)
        .ok_or_else(|| Error::from_hresult(TS_E_INVALIDPOS))?;
    Ok(from as usize..end as usize)
}

struct Observation {
    context: ITfContext,
    document: Rc<TextDocument>,
    live: Cell<bool>,
    thread: u32,
}

impl Observation {
    fn check(&self) -> Result<()> {
        if unsafe { GetCurrentThreadId() } != self.thread {
            return Err(Error::from_hresult(RPC_E_WRONG_THREAD));
        }
        if !self.live.get() {
            return Err(Error::from_hresult(E_UNEXPECTED));
        }
        Ok(())
    }

    fn composition(&self) -> Result<Option<ITfCompositionView>> {
        let compositions: ITfContextComposition = self.context.cast()?;
        let mut views = [None, None];
        let mut fetched = 0;
        unsafe {
            compositions
                .EnumCompositions()?
                .Next(&mut views, &mut fetched)?;
        }
        // The editor contract carries exactly one composing range.
        if fetched > 1 {
            return Err(Error::from_hresult(E_UNEXPECTED));
        }
        Ok(views[0].take())
    }

    fn sync(&self, cookie: u32) -> Result<()> {
        self.check()?;
        let mut edit = self.document.begin_edit().map_err(edit_error)?;
        unsafe {
            let full = self.context.GetStart(cookie)?;
            let end = self.context.GetEnd(cookie)?;
            full.ShiftEndToRange(cookie, &end, TF_ANCHOR_END)?;
            let span = extent(&full)?;
            if span.start != 0 || span.end > 65536 {
                return Err(Error::from_hresult(TS_E_INVALIDPOS));
            }
            edit.draft.text.resize(span.end, 0);
            if !span.is_empty() {
                let mut count = 0;
                full.GetText(cookie, 0, &mut edit.draft.text, &mut count)?;
                if count as usize != span.len() {
                    return Err(Error::from_hresult(TS_E_INVALIDPOS));
                }
            }
            let mut selected = [TF_SELECTION::default()];
            let mut fetched = 0;
            let result = self.context.GetSelection(
                cookie,
                TF_DEFAULT_SELECTION,
                &mut selected,
                &mut fetched,
            );
            // Even on a provider error release any interface returned in the out parameter.
            let range = ManuallyDrop::take(&mut selected[0].range);
            result?;
            if fetched != 1 {
                return Err(Error::from_hresult(TS_E_NOSELECTION));
            }
            let offsets = extent(&range.ok_or_else(|| Error::from_hresult(TS_E_NOSELECTION))?)?;
            edit.draft.selection = if selected[0].style.ase == TF_AE_START {
                Selection {
                    anchor: offsets.end,
                    focus: offsets.start,
                }
            } else {
                Selection {
                    anchor: offsets.start,
                    focus: offsets.end,
                }
            };
            edit.draft.composing = self
                .composition()?
                .map(|view| extent(&view.GetRange()?))
                .transpose()?;
        }
        self.check()?; // TSF calls may synchronously detach the observer.
        edit.commit().map_err(edit_error)?;
        Ok(())
    }
}

fn edit_error(error: EditError) -> Error {
    Error::from_hresult(match error {
        EditError::Closed => E_UNEXPECTED,
        EditError::Busy => TS_E_NOLOCK,
        _ => TS_E_INVALIDPOS,
    })
}

#[implement(ITfTextEditSink, ITfEditSession)]
struct EditSink {
    state: Weak<Observation>,
    thread: u32,
}
impl EditSink_Impl {
    fn owner(&self) -> Result<Rc<Observation>> {
        if unsafe { GetCurrentThreadId() } != self.thread {
            return Err(Error::from_hresult(RPC_E_WRONG_THREAD));
        }
        self.state
            .upgrade()
            .ok_or_else(|| Error::from_hresult(E_UNEXPECTED))
    }
}
impl ITfTextEditSink_Impl for EditSink_Impl {
    fn OnEndEdit(
        &self,
        context: Ref<ITfContext>,
        cookie: u32,
        _: Ref<ITfEditRecord>,
    ) -> Result<()> {
        let owner = self.owner()?;
        if context.ok()? != &owner.context {
            return Err(Error::from_hresult(E_INVALIDARG));
        }
        owner.sync(cookie)
    }
}
impl ITfEditSession_Impl for EditSink_Impl {
    fn DoEditSession(&self, cookie: u32) -> Result<()> {
        self.owner()?.sync(cookie)
    }
}

pub struct TsfDocument {
    state: Rc<Observation>,
    source: ITfSource,
    cookie: Option<u32>,
    sink: ITfEditSession,
}
impl TsfDocument {
    /// The owner supplies its existing context and client ID for edit sessions.
    pub fn attach(context: ITfContext, document: Rc<TextDocument>) -> Result<Self> {
        let thread = unsafe { GetCurrentThreadId() };
        let source: ITfSource = context.cast()?;
        let state = Rc::new(Observation {
            context,
            document,
            live: Cell::new(true),
            thread,
        });
        let sink: ITfTextEditSink = EditSink {
            state: Rc::downgrade(&state),
            thread,
        }
        .into();
        let edit_session = sink.cast()?;
        let cookie = unsafe { source.AdviseSink(&ITfTextEditSink::IID, &sink)? };
        Ok(Self {
            state,
            source,
            cookie: Some(cookie),
            sink: edit_session,
        })
    }

    pub fn refresh(&self, client: u32) -> Result<()> {
        self.state.check()?;
        unsafe {
            self.state
                .context
                .RequestEditSession(client, &self.sink, TF_ES_READ | TF_ES_SYNC)?
                .ok()
        }
    }

    pub fn cancel_composition(&self) -> Result<bool> {
        self.state.check()?;
        let Some(view) = self.state.composition()? else {
            return Ok(false);
        };
        let services: ITfContextOwnerCompositionServices = self.state.context.cast()?;
        self.state.check()?;
        unsafe {
            services.TerminateComposition(&view)?;
        }
        Ok(true)
    }

    pub fn close(&mut self) -> Result<()> {
        self.state.live.set(false);
        if let Some(cookie) = self.cookie {
            unsafe {
                self.source.UnadviseSink(cookie)?;
            }
            self.cookie = None;
        }
        Ok(())
    }
}
impl Drop for TsfDocument {
    fn drop(&mut self) {
        let _ = self.close();
    }
}
