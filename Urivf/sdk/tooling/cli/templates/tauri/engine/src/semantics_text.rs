// SPDX-License-Identifier: BSD-3-Clause
use crate::{
    document::{scalar_boundary, Selection},
    MAX_COUNTER,
};
use std::{
    cell::Cell,
    ops::Range,
    rc::{Rc, Weak},
};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Snapshot {
    pub generation: u64,
    pub revision: u64,
    pub text_revision: u64,
    pub text: Vec<u16>,
    pub selection: Selection,
    pub obscured: bool,
    pub focused: bool,
    pub enabled: bool,
    pub read_only: bool,
    pub characters: Vec<usize>,
    pub words: Vec<usize>,
    pub lines: Vec<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AccessError {
    Retired,
    Private,
    Invalid,
    Budget,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextUnit {
    Character,
    Word,
    Line,
    Document,
}

impl Snapshot {
    fn validate(&self) -> Result<(), AccessError> {
        let len = self.text.len();
        if !(1..=MAX_COUNTER).contains(&self.generation)
            || self.revision > MAX_COUNTER
            || self.text_revision > MAX_COUNTER
            || len > 65536
            || self.text.contains(&0)
            || char::decode_utf16(self.text.iter().copied()).any(|c| c.is_err())
            || !scalar_boundary(&self.text, self.selection.anchor)
            || !scalar_boundary(&self.text, self.selection.focus)
        {
            return Err(AccessError::Invalid);
        }
        if self.obscured
            && (len != 0
                || !self.characters.is_empty()
                || !self.words.is_empty()
                || !self.lines.is_empty())
            || !self.obscured && self.characters.is_empty()
        {
            return Err(AccessError::Invalid);
        }
        for stops in [&self.characters, &self.words, &self.lines] {
            if stops.is_empty() {
                continue;
            }
            if stops.len() > len + 1
                || stops.first() != Some(&0)
                || stops.last() != Some(&len)
                || stops.windows(2).any(|s| s[0] >= s[1])
                || !stops.iter().all(|&s| scalar_boundary(&self.text, s))
            {
                return Err(AccessError::Invalid);
            }
        }
        Ok(())
    }

    pub fn stops(&self, unit: TextUnit) -> Vec<usize> {
        if unit == TextUnit::Character && !self.characters.is_empty() {
            return self.characters.clone();
        }
        if matches!(unit, TextUnit::Character | TextUnit::Word) && !self.words.is_empty() {
            return self.words.clone();
        }
        if unit != TextUnit::Document && !self.lines.is_empty() {
            return self.lines.clone();
        }
        if self.text.is_empty() {
            vec![0]
        } else {
            vec![0, self.text.len()]
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Span {
    start: usize,
    end: usize,
}

#[derive(Clone)]
pub struct TextRange(Rc<Cell<Option<Span>>>);
impl TextRange {
    pub fn read(&self) -> Result<Range<usize>, AccessError> {
        self.0
            .get()
            .map(|s| s.start..s.end)
            .ok_or(AccessError::Retired)
    }
}
type RangeRef = Weak<Cell<Option<Span>>>;

#[derive(Default)]
pub struct SemanticsDocument {
    current: Option<Snapshot>,
    retired: bool,
    ranges: Vec<RangeRef>,
}

impl SemanticsDocument {
    pub fn read(&self) -> Result<&Snapshot, AccessError> {
        let value = self.current.as_ref().ok_or(AccessError::Retired)?;
        if value.obscured {
            return Err(AccessError::Private);
        }
        Ok(value)
    }

    pub fn range(&mut self, span: Range<usize>) -> Result<TextRange, AccessError> {
        let text = &self.read()?.text;
        if span.start > span.end
            || !scalar_boundary(text, span.start)
            || !scalar_boundary(text, span.end)
        {
            return Err(AccessError::Invalid);
        }
        self.ranges.retain(|r| r.strong_count() != 0);
        if self.ranges.len() >= 4096 {
            return Err(AccessError::Budget);
        }
        let range = Rc::new(Cell::new(Some(Span {
            start: span.start,
            end: span.end,
        })));
        self.ranges.push(Rc::downgrade(&range));
        Ok(TextRange(range))
    }

    fn retire_ranges(&mut self) {
        for span in self.ranges.drain(..).filter_map(|r| r.upgrade()) {
            span.set(None);
        }
    }
    pub fn retire(&mut self) {
        self.retired = true;
        self.current = None;
        self.retire_ranges();
    }

    pub fn publish(&mut self, value: Snapshot) -> Result<(), AccessError> {
        if self.retired {
            return Err(AccessError::Retired);
        }
        value.validate()?;
        if let Some(previous) = &self.current {
            if previous.generation != value.generation {
                self.retire();
                return Err(AccessError::Retired);
            }
            if value.revision < previous.revision
                || value.text_revision < previous.text_revision
                || value.revision == previous.revision
                    && (value.text != previous.text
                        || value.selection != previous.selection
                        || value.obscured != previous.obscured
                        || value.text_revision != previous.text_revision)
            {
                return Err(AccessError::Invalid);
            }
            if previous.obscured != value.obscured {
                self.retire_ranges();
            } else if value.text != previous.text {
                adjust(&self.ranges, &previous.text, &value.text);
            }
        }
        self.current = Some(value);
        Ok(())
    }
}
impl Drop for SemanticsDocument {
    fn drop(&mut self) {
        self.retire_ranges();
    }
}

fn adjust(ranges: &[RangeRef], old: &[u16], new: &[u16]) {
    let mut prefix = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    while !scalar_boundary(old, prefix) || !scalar_boundary(new, prefix) {
        prefix -= 1;
    }
    let mut suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    while !scalar_boundary(old, old.len() - suffix) || !scalar_boundary(new, new.len() - suffix) {
        suffix -= 1;
    }
    let old_end = old.len() - suffix;
    let new_end = new.len() - suffix;
    let map = |pos: usize, end: bool| {
        if pos <= prefix {
            pos
        } else if pos >= old_end {
            new_end + (pos - old_end)
        } else if end {
            new_end
        } else {
            prefix
        }
    };
    for cell in ranges.iter().filter_map(Weak::upgrade) {
        if let Some(span) = cell.get() {
            let start = map(span.start, false);
            let end = if span.start == span.end {
                start
            } else {
                start.max(map(span.end, true))
            };
            cell.set(Some(Span { start, end }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn snapshot(text: &str, revision: u64) -> Snapshot {
        let text: Vec<_> = text.encode_utf16().collect();
        let characters = (0..=text.len())
            .filter(|&i| scalar_boundary(&text, i))
            .collect();
        Snapshot {
            generation: 1,
            revision,
            text_revision: revision,
            text,
            characters,
            ..Snapshot::default()
        }
    }
    #[test]
    fn repositions_live_ranges_then_retires_on_privacy_or_owner_change() {
        let mut doc = SemanticsDocument::default();
        doc.publish(snapshot("a🙂b", 1)).unwrap();
        let tail = doc.range(3..4).unwrap();
        assert_eq!(doc.range(2..3).err(), Some(AccessError::Invalid));
        let caret = doc.range(3..3).unwrap();
        doc.publish(snapshot("a한글🙂b", 2)).unwrap();
        assert_eq!(tail.read().unwrap(), 5..6);
        assert_eq!(caret.read().unwrap(), 5..5);
        assert_eq!(
            doc.publish(snapshot("outdated", 1)),
            Err(AccessError::Invalid)
        );
        doc.publish(Snapshot {
            obscured: true,
            revision: 3,
            text_revision: 3,
            generation: 1,
            ..Snapshot::default()
        })
        .unwrap();
        assert_eq!(doc.read(), Err(AccessError::Private));
        assert_eq!(tail.read(), Err(AccessError::Retired));
        let mut replaced = snapshot("next", 1);
        replaced.generation = 2;
        assert_eq!(doc.publish(replaced), Err(AccessError::Retired));
        assert_eq!(doc.read(), Err(AccessError::Retired));
    }
}
