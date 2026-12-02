// SPDX-License-Identifier: BSD-3-Clause
use crate::MAX_COUNTER;
use std::collections::HashMap;
use std::ops::Range;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Identity {
    pub owner: String,
    pub owner_generation: u64,
    pub resource: String,
    pub resource_generation: u64,
    pub text: String,
    pub units: usize,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TextBox {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub rtl: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Hit {
    pub position: usize,
    pub upstream: bool,
    pub glyph: Option<(Range<usize>, TextBox)>,
}

/// The owned paragraph performs all shaping, including bidi and grapheme mapping.
pub trait ShapedParagraph {
    fn layout(&mut self, width: f32);
    fn boxes(&mut self, span: Range<usize>) -> Vec<TextBox>;
    fn hit(&mut self, x: f32, y: f32) -> Hit;
}

#[derive(Debug, PartialEq, Eq)]
pub enum QueryError {
    Identity,
    Unavailable,
    Budget,
    Range,
    Point,
    InvalidHit,
}

pub struct QueryContext<P> {
    tickets: Mutex<HashMap<u64, Weak<Mutex<State<P>>>>>,
}

impl<P> Default for QueryContext<P> {
    fn default() -> Self {
        Self {
            tickets: Mutex::default(),
        }
    }
}

struct State<P> {
    paragraph: P,
    body: Option<String>,
    ready: bool,
    invalidated: bool,
    binding: Option<(u64, Identity)>,
}

pub struct ParagraphSource<P> {
    state: Arc<Mutex<State<P>>>,
    context: Weak<QueryContext<P>>,
    max_units: usize,
}

impl<P: ShapedParagraph> ParagraphSource<P> {
    pub fn new(
        context: &Arc<QueryContext<P>>,
        paragraph: P,
        body: Option<String>,
        max_units: usize,
    ) -> Result<Self, QueryError> {
        if !matches!(max_units, 4096 | 65536) {
            return Err(QueryError::Budget);
        }
        Ok(Self {
            state: Arc::new(Mutex::new(State {
                paragraph,
                body: body.filter(|s| s.len() <= max_units * 4),
                ready: false,
                invalidated: false,
                binding: None,
            })),
            context: Arc::downgrade(context),
            max_units,
        })
    }

    pub fn layout(&self, width: f32) {
        let mut state = self.state.lock().unwrap();
        state.ready = false;
        if let Some((ticket, _)) = state.binding.take() {
            state.invalidated = true;
            if let Some(context) = self.context.upgrade() {
                context.tickets.lock().unwrap().remove(&ticket);
            }
        }
        state.paragraph.layout(width);
        state.ready = true;
    }

    pub fn bind(&self, id: Identity) -> Result<u64, QueryError> {
        if id.owner.is_empty()
            || id.owner.len() > 512
            || id.resource.is_empty()
            || id.resource.len() > 1024
            || id.owner_generation > MAX_COUNTER
            || id.resource_generation > MAX_COUNTER
            || id.units > self.max_units
            || id.text.len() > self.max_units * 4
            || id.text.contains('\0')
            || id.text.encode_utf16().count() != id.units
        {
            return Err(QueryError::Identity);
        }
        let context = self.context.upgrade().ok_or(QueryError::Unavailable)?;
        let mut state = self.state.lock().unwrap();
        if !state.ready || state.invalidated || state.body.as_ref() != Some(&id.text) {
            return Err(QueryError::Unavailable);
        }
        if let Some((ticket, current)) = &state.binding {
            return if *current == id {
                Ok(*ticket)
            } else {
                Err(QueryError::Identity)
            };
        }
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let ticket = NEXT
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |last| {
                (last < MAX_COUNTER).then_some(last + 1)
            })
            .map_err(|_| QueryError::Budget)?
            + 1;
        state.binding = Some((ticket, id));
        context
            .tickets
            .lock()
            .unwrap()
            .insert(ticket, Arc::downgrade(&self.state));
        Ok(ticket)
    }

    pub fn with_paragraph<T>(&self, read: impl FnOnce(&P) -> T) -> T {
        read(&self.state.lock().unwrap().paragraph)
    }
}

impl<P> Drop for ParagraphSource<P> {
    fn drop(&mut self) {
        let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if let (Some(context), Some((ticket, _))) = (self.context.upgrade(), &state.binding) {
            context.tickets.lock().unwrap().remove(ticket);
        }
    }
}

impl<P: ShapedParagraph> QueryContext<P> {
    fn query<T>(
        &self,
        ticket: u64,
        id: &Identity,
        query: impl FnOnce(&mut P) -> Result<T, QueryError>,
    ) -> Result<T, QueryError> {
        let state = self
            .tickets
            .try_lock()
            .ok()
            .and_then(|tickets| tickets.get(&ticket)?.upgrade())
            .ok_or(QueryError::Unavailable)?;
        let mut state = state.try_lock().map_err(|_| QueryError::Unavailable)?;
        if !state
            .binding
            .as_ref()
            .is_some_and(|(key, value)| *key == ticket && value == id)
        {
            return Err(QueryError::Unavailable);
        }
        query(&mut state.paragraph)
    }

    pub fn ranges(
        &self,
        ticket: u64,
        id: &Identity,
        ranges: &[Range<usize>],
    ) -> Result<Vec<Vec<TextBox>>, QueryError> {
        self.query(ticket, id, |p| {
            if ranges.len() > 4097 {
                return Err(QueryError::Budget);
            }
            ranges
                .iter()
                .map(|span| {
                    if span.start > span.end || span.end > id.units {
                        return Err(QueryError::Range);
                    }
                    Ok(p.boxes(span.clone()))
                })
                .collect()
        })
    }

    pub fn hit(&self, ticket: u64, id: &Identity, x: f32, y: f32) -> Result<Hit, QueryError> {
        self.query(ticket, id, |p| {
            if !x.is_finite() || !y.is_finite() {
                return Err(QueryError::Point);
            }
            if id.units == 0 {
                return Ok(Hit::default());
            }
            let hit = p.hit(x, y);
            if hit.position > id.units
                || hit
                    .glyph
                    .as_ref()
                    .is_some_and(|(r, _)| r.start > r.end || r.end > id.units)
            {
                return Err(QueryError::InvalidHit);
            }
            Ok(hit)
        })
    }
}
