// SPDX-License-Identifier: BSD-3-Clause
use crate::MAX_COUNTER;
use std::cell::RefCell;
use std::ops::Range;
use std::rc::{Rc, Weak};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Owner {
    pub id: String,
    pub generation: u64,
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Selection {
    pub anchor: usize,
    pub focus: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Value {
    pub text: Vec<u16>,
    pub selection: Selection,
    pub composing: Option<Range<usize>>,
    pub focused: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    fn valid(self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.width >= 0.0
            && self.height >= 0.0
            && (self.x + self.width).is_finite()
            && (self.y + self.height).is_finite()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Geometry {
    pub owner: Owner,
    pub viewport: u64,
    pub epoch: u64,
    pub surface: u64,
    pub bounds: Rect,
    pub clip: Rect,
    pub caret: Rect,
    pub baseline: [f64; 2],
}

#[derive(Debug, PartialEq, Eq)]
pub enum EditError {
    Closed,
    Stale,
    Busy,
    Composing,
    Text,
    Position,
    Counter,
    Geometry,
}

pub fn scalar_boundary(text: &[u16], offset: usize) -> bool {
    offset <= text.len()
        && !(offset > 0
            && offset < text.len()
            && (0xd800..=0xdbff).contains(&text[offset - 1])
            && (0xdc00..=0xdfff).contains(&text[offset]))
}

fn validate(value: &Value, maximum: usize) -> Result<(), EditError> {
    let text = &value.text;
    validate_content(text, value.selection, maximum)?;
    if value.composing.as_ref().is_some_and(|r| {
        r.start > r.end || !scalar_boundary(text, r.start) || !scalar_boundary(text, r.end)
    }) {
        return Err(EditError::Position);
    }
    Ok(())
}

fn validate_content(text: &[u16], selection: Selection, maximum: usize) -> Result<(), EditError> {
    if text.len() > maximum || char::decode_utf16(text.iter().copied()).any(|unit| unit.is_err()) {
        return Err(EditError::Text);
    }
    if !scalar_boundary(text, selection.anchor) || !scalar_boundary(text, selection.focus) {
        return Err(EditError::Position);
    }
    Ok(())
}

struct Frame {
    geometry: Geometry,
    text: Vec<u16>,
    selection: Selection,
}

struct Document {
    owner: Owner,
    value: Value,
    maximum: usize,
    revision: u64,
    writing: bool,
    core: (Vec<u16>, Selection),
    last: Option<Frame>,
    geometry_current: bool,
    characters: Option<(Range<usize>, Vec<Rect>)>,
    caret: Option<(usize, Rect)>,
}

impl Document {
    fn invalidate(&mut self) {
        self.geometry_current = false;
        self.characters = None;
        self.caret = None;
    }

    fn advance(&mut self) -> Result<(), EditError> {
        if self.revision == MAX_COUNTER {
            return Err(EditError::Counter);
        }
        self.revision += 1;
        self.invalidate();
        Ok(())
    }

    fn frame(&self) -> Option<&Geometry> {
        if self.writing || !self.geometry_current {
            return None;
        }
        self.last.as_ref().map(|f| &f.geometry)
    }

    fn matches(&self, viewport: u64, epoch: u64, revision: u64) -> bool {
        self.revision == revision
            && self
                .frame()
                .is_some_and(|f| f.viewport == viewport && f.epoch == epoch)
    }
}

/// Rc confines the document, pending writes and their destruction to the UI thread.
pub struct TextDocument(Rc<RefCell<Option<Document>>>);

impl TextDocument {
    pub fn new(owner: Owner, value: Value, maximum: usize) -> Result<Self, EditError> {
        if owner.id.is_empty()
            || !(1..=MAX_COUNTER).contains(&owner.generation)
            || maximum > i32::MAX as usize
        {
            return Err(EditError::Counter);
        }
        validate(&value, maximum)?;
        Ok(Self(Rc::new(RefCell::new(Some(Document {
            owner,
            maximum,
            revision: 0,
            writing: false,
            core: (value.text.clone(), value.selection),
            value,
            last: None,
            geometry_current: false,
            characters: None,
            caret: None,
        })))))
    }

    pub fn snapshot(&self) -> Result<(u64, Value), EditError> {
        let state = self.0.borrow();
        let doc = state.as_ref().ok_or(EditError::Closed)?;
        Ok((doc.revision, doc.value.clone()))
    }

    pub fn maximum_units(&self) -> Result<usize, EditError> {
        self.0
            .borrow()
            .as_ref()
            .map(|d| d.maximum)
            .ok_or(EditError::Closed)
    }

    /// Capture the document revision, geometry and selection together for a host query.
    pub fn current_frame(&self) -> Option<(u64, Geometry, Selection)> {
        let state = self.0.borrow();
        let doc = state.as_ref()?;
        Some((doc.revision, doc.frame()?.clone(), doc.value.selection))
    }

    pub fn begin_edit(&self) -> Result<NativeEdit, EditError> {
        let mut state = self.0.borrow_mut();
        let doc = state.as_mut().ok_or(EditError::Closed)?;
        if doc.writing {
            return Err(EditError::Busy);
        }
        doc.writing = true;
        Ok(NativeEdit {
            document: Rc::downgrade(&self.0),
            draft: doc.value.clone(),
        })
    }

    pub fn replace(
        &self,
        expected: u64,
        text: Option<Vec<u16>>,
        selection: Selection,
    ) -> Result<(), EditError> {
        let mut state = self.0.borrow_mut();
        let doc = state.as_mut().ok_or(EditError::Closed)?;
        if expected > MAX_COUNTER {
            return Err(EditError::Counter);
        }
        let replacing_text = text.is_some();
        let mut next = doc.value.clone();
        if let Some(text) = text {
            next.text = text;
            next.composing = None;
        }
        next.selection = selection;
        validate(&next, doc.maximum)?;
        if expected != doc.revision {
            return Err(EditError::Stale);
        }
        if doc.writing {
            return Err(EditError::Busy);
        }
        if replacing_text && doc.value.composing.is_some() {
            return Err(EditError::Composing);
        }
        doc.advance()?;
        doc.value = next;
        Ok(())
    }

    pub fn update_core(&self, text: Vec<u16>, selection: Selection) -> Result<(), EditError> {
        let mut state = self.0.borrow_mut();
        let doc = state.as_mut().ok_or(EditError::Closed)?;
        let value = Value {
            text,
            selection,
            ..Value::default()
        };
        validate(&value, doc.maximum)?;
        if doc.core.0 != value.text || doc.core.1 != selection {
            doc.invalidate();
            doc.core = (value.text, selection);
        }
        Ok(())
    }

    pub fn publish_geometry(
        &self,
        geometry: Geometry,
        text: &[u16],
        selection: Selection,
        revision: u64,
    ) -> Result<bool, EditError> {
        let mut state = self.0.borrow_mut();
        let doc = state.as_mut().ok_or(EditError::Closed)?;
        if geometry.owner != doc.owner
            || !(1..=MAX_COUNTER).contains(&geometry.epoch)
            || !(1..=MAX_COUNTER).contains(&geometry.viewport)
            || geometry.surface > MAX_COUNTER
            || revision > MAX_COUNTER
            || !geometry.bounds.valid()
            || !geometry.clip.valid()
            || !geometry.caret.valid()
            || !geometry.baseline.iter().all(|v| v.is_finite())
        {
            return Err(EditError::Geometry);
        }
        validate_content(text, selection, doc.maximum)?;
        if revision != doc.revision
            || text != doc.value.text
            || text != doc.core.0
            || selection != doc.value.selection
            || selection != doc.core.1
        {
            return Ok(false);
        }
        if let Some(last) = &doc.last {
            if geometry.epoch < last.geometry.epoch || geometry.viewport < last.geometry.viewport {
                return Ok(false);
            }
            if geometry.epoch == last.geometry.epoch {
                if last.geometry != geometry || last.text != text || last.selection != selection {
                    return Ok(false);
                }
                if doc.frame().is_some() {
                    return Ok(true);
                }
            }
        }
        doc.invalidate();
        doc.last = Some(Frame {
            geometry,
            text: text.to_vec(),
            selection,
        });
        doc.geometry_current = true;
        Ok(true)
    }

    pub fn character_bounds(
        &self,
        viewport: u64,
        epoch: u64,
        revision: u64,
        span: Range<usize>,
        rects: Vec<Rect>,
    ) -> Result<bool, EditError> {
        let mut state = self.0.borrow_mut();
        let doc = state.as_mut().ok_or(EditError::Closed)?;
        if span.start > span.end || span.len() != rects.len() || !rects.iter().all(|r| r.valid()) {
            return Err(EditError::Geometry);
        }
        if !doc.matches(viewport, epoch, revision) {
            return Ok(false);
        }
        if span.end > doc.value.text.len() {
            return Err(EditError::Position);
        }
        doc.characters = Some((span, rects));
        Ok(true)
    }

    pub fn caret_bounds(
        &self,
        viewport: u64,
        epoch: u64,
        revision: u64,
        at: usize,
        rect: Rect,
    ) -> Result<bool, EditError> {
        let mut state = self.0.borrow_mut();
        let doc = state.as_mut().ok_or(EditError::Closed)?;
        if !rect.valid() {
            return Err(EditError::Geometry);
        }
        if !doc.matches(viewport, epoch, revision) {
            return Ok(false);
        }
        if !scalar_boundary(&doc.value.text, at) {
            return Err(EditError::Position);
        }
        doc.caret = Some((at, rect));
        Ok(true)
    }

    pub fn text_bounds(&self, span: Range<usize>) -> Result<Option<Rect>, EditError> {
        let state = self.0.borrow();
        let doc = state.as_ref().ok_or(EditError::Closed)?;
        if span.start > span.end || span.end > doc.value.text.len() {
            return Err(EditError::Position);
        }
        let Some(frame) = doc.frame() else {
            return Ok(None);
        };
        if span.is_empty() {
            return Ok(if span.start == doc.value.selection.focus {
                Some(frame.caret)
            } else {
                doc.caret
                    .filter(|(at, _)| *at == span.start)
                    .map(|(_, rect)| rect)
            });
        }
        let Some((available, rects)) = &doc.characters else {
            return Ok(None);
        };
        if span.start < available.start || span.end > available.end {
            return Ok(None);
        }
        Ok(
            rects[span.start - available.start..span.end - available.start]
                .iter()
                .copied()
                .reduce(|a, b| {
                    let x = a.x.min(b.x);
                    let y = a.y.min(b.y);
                    Rect {
                        x,
                        y,
                        width: (a.x + a.width).max(b.x + b.width) - x,
                        height: (a.y + a.height).max(b.y + b.height) - y,
                    }
                }),
        )
    }

    pub fn withdraw_geometry(&self) -> Result<(), EditError> {
        self.0
            .borrow_mut()
            .as_mut()
            .ok_or(EditError::Closed)?
            .invalidate();
        Ok(())
    }

    pub fn close(&self) {
        self.0.borrow_mut().take();
    }
}

pub struct NativeEdit {
    document: Weak<RefCell<Option<Document>>>,
    pub draft: Value,
}

impl NativeEdit {
    pub fn commit(mut self) -> Result<bool, EditError> {
        let owner = self.document.upgrade().ok_or(EditError::Closed)?;
        let mut state = owner.borrow_mut();
        let doc = state.as_mut().ok_or(EditError::Closed)?;
        validate(&self.draft, doc.maximum)?;
        let changed = self.draft != doc.value;
        if changed {
            doc.advance()?;
            doc.value = std::mem::take(&mut self.draft);
        }
        Ok(changed)
    }
}

impl Drop for NativeEdit {
    fn drop(&mut self) {
        if let Some(owner) = self.document.upgrade() {
            if let Some(doc) = owner.borrow_mut().as_mut() {
                doc.writing = false;
            }
        }
    }
}
