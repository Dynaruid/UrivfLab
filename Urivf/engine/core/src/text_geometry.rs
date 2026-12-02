// SPDX-License-Identifier: BSD-3-Clause
use crate::{
    document::{scalar_boundary, Geometry, Rect, Selection, TextDocument},
    paragraph::{Identity, QueryContext, QueryError, ShapedParagraph, TextBox},
};
use std::{ops::Range, rc::Rc, sync::Weak};

/// Mapping supplied by the owning view. None means the surface has retired.
pub trait ScreenMapping {
    fn revision(&self) -> Option<u64>;
    fn screen_box(&self, view: Rect) -> Option<Rect>;
    fn view_point(&self, screen: [f64; 2]) -> Option<[f64; 2]>;
}

pub struct ParagraphFrame {
    pub ticket: u64,
    pub identity: Identity,
    pub transform: [f64; 16],
    pub paint: [f64; 2],
    pub characters: Vec<usize>,
}

pub struct TextGeometry<P> {
    context: Weak<QueryContext<P>>,
    doc: Rc<TextDocument>,
    frame: ParagraphFrame,
    geometry: Geometry,
    doc_revision: u64,
    inverse: Option<[f64; 16]>,
}

fn inverse(m: [f64; 16]) -> Option<[f64; 16]> {
    let mut rows = [[0.; 8]; 4];
    for (i, row) in rows.iter_mut().enumerate() {
        for j in 0..4 {
            row[j] = m[j * 4 + i];
        }
        row[i + 4] = 1.;
    }
    for col in 0..4 {
        let pivot = (col..4).max_by(|&a, &b| rows[a][col].abs().total_cmp(&rows[b][col].abs()))?;
        rows.swap(col, pivot);
        let divisor = rows[col][col];
        if divisor == 0. || !divisor.is_finite() {
            return None;
        }
        for v in &mut rows[col] {
            *v /= divisor;
        }
        let normalized = rows[col];
        for (i, row) in rows.iter_mut().enumerate() {
            if i == col {
                continue;
            }
            let factor = row[col];
            for (v, n) in row.iter_mut().zip(normalized) {
                *v -= factor * n;
            }
        }
    }
    let result = std::array::from_fn(|i| rows[i % 4][4 + i / 4]);
    result.iter().all(|x| x.is_finite()).then_some(result)
}

impl<P: ShapedParagraph> TextGeometry<P> {
    /// Caller supplies the public text body's grapheme stops. Password fields do
    /// not publish a paragraph for accessibility.
    pub fn bind(
        doc: Rc<TextDocument>,
        context: Weak<QueryContext<P>>,
        frame: ParagraphFrame,
    ) -> Result<Self, QueryError> {
        let (doc_revision, geometry, _) = doc.current_frame().ok_or(QueryError::Unavailable)?;
        let (_, value) = doc.snapshot().map_err(|_| QueryError::Unavailable)?;
        let identity = &frame.identity;
        if identity.owner != geometry.owner.id
            || identity.owner_generation != geometry.owner.generation
            || !identity.text.encode_utf16().eq(value.text.iter().copied())
            || identity.units != value.text.len()
            || frame.characters.len() > 4097
            || frame.characters.first() != Some(&0)
            || frame.characters.last() != Some(&identity.units)
            || frame.characters.windows(2).any(|p| p[0] >= p[1])
            || !frame
                .characters
                .iter()
                .all(|&i| scalar_boundary(&value.text, i))
            || !frame
                .transform
                .iter()
                .chain(&frame.paint)
                .all(|x| x.is_finite())
        {
            return Err(QueryError::Identity);
        }
        context
            .upgrade()
            .ok_or(QueryError::Unavailable)?
            .ranges(frame.ticket, identity, &[])?;
        let inverse = inverse(frame.transform);
        Ok(Self {
            context,
            doc,
            frame,
            geometry,
            doc_revision,
            inverse,
        })
    }

    fn current_selection(&self) -> Option<Selection> {
        let (rev, g, sel) = self.doc.current_frame()?;
        if rev != self.doc_revision || g != self.geometry {
            return None;
        }
        self.context
            .upgrade()?
            .ranges(self.frame.ticket, &self.frame.identity, &[])
            .ok()?;
        Some(sel)
    }
    pub fn selection(&self) -> Option<Selection> {
        self.current_selection()
    }

    fn mapped(&self, b: TextBox, map: &impl ScreenMapping) -> Option<Rect> {
        if b.right < b.left || b.bottom < b.top {
            return None;
        }
        let m = &self.frame.transform;
        let mut left = f64::INFINITY;
        let mut top = left;
        let mut right = f64::NEG_INFINITY;
        let mut bottom = right;
        for px in [b.left, b.right] {
            for py in [b.top, b.bottom] {
                let x = f64::from(px) + self.frame.paint[0];
                let y = f64::from(py) + self.frame.paint[1];
                let w = m[3] * x + m[7] * y + m[15];
                let tx = (m[0] * x + m[4] * y + m[12]) / w;
                let ty = (m[1] * x + m[5] * y + m[13]) / w;
                if !tx.is_finite() || !ty.is_finite() {
                    return None;
                }
                left = left.min(tx);
                top = top.min(ty);
                right = right.max(tx);
                bottom = bottom.max(ty);
            }
        }
        let clip = self.geometry.clip;
        let caret = right == left && left >= clip.x && left < clip.x + clip.width;
        left = left.max(clip.x);
        top = top.max(clip.y);
        right = right.min(clip.x + clip.width);
        bottom = bottom.min(clip.y + clip.height);
        if bottom <= top || (right <= left && !caret) {
            return Some(Rect::default());
        }
        map.screen_box(Rect {
            x: left,
            y: top,
            width: (right - left).max(0.),
            height: bottom - top,
        })
    }

    fn query<T>(
        &self,
        map: &impl ScreenMapping,
        f: impl FnOnce(&QueryContext<P>) -> Option<T>,
    ) -> Option<T> {
        let rev = map.revision()?;
        self.current_selection()?;
        let context = self.context.upgrade()?;
        let result = f(&context)?;
        // Native coordinate conversion can reenter the UI thread and move or retire the view.
        if map.revision()? != rev {
            return None;
        }
        self.current_selection()?;
        Some(result)
    }

    pub fn rectangles(&self, span: Range<usize>, map: &impl ScreenMapping) -> Option<Vec<Rect>> {
        self.query(map, |context| {
            let rows = context
                .ranges(self.frame.ticket, &self.frame.identity, &[span])
                .ok()?;
            let mut out = Vec::new();
            for b in &rows[0] {
                let r = self.mapped(*b, map)?;
                if r.height > 0. {
                    out.push(r);
                }
            }
            Some(out)
        })
    }

    pub fn visible_ranges(&self, map: &impl ScreenMapping) -> Option<Vec<Range<usize>>> {
        self.query(map, |context| {
            if self.frame.identity.units == 0 {
                return Some(if map.screen_box(self.geometry.caret)?.height > 0. {
                    std::iter::once(0..0).collect()
                } else {
                    vec![]
                });
            }
            let spans: Vec<_> = self
                .frame
                .characters
                .windows(2)
                .map(|p| p[0]..p[1])
                .collect();
            let boxes = context
                .ranges(self.frame.ticket, &self.frame.identity, &spans)
                .ok()?;
            let mut out: Vec<Range<usize>> = vec![];
            for (span, row) in spans.into_iter().zip(boxes) {
                let mut visible = false;
                for b in row {
                    visible |= self.mapped(b, map)?.height > 0.;
                }
                if visible {
                    if let Some(last) = out.last_mut().filter(|last| last.end == span.start) {
                        last.end = span.end;
                    } else {
                        out.push(span);
                    }
                }
            }
            Some(out)
        })
    }

    pub fn hit(&self, screen: [f64; 2], map: &impl ScreenMapping) -> Option<usize> {
        self.query(map, |context| {
            let [px, py] = map.view_point(screen)?;
            let m = self.inverse?;
            let x = m[0] * px + m[4] * py + m[12];
            let y = m[1] * px + m[5] * py + m[13];
            let z = m[2] * px + m[6] * py + m[14];
            let w = m[3] * px + m[7] * py + m[15];
            let weight = w * m[10] - m[11] * z;
            let x = (x * m[10] - m[8] * z) / weight - self.frame.paint[0];
            let y = (y * m[10] - m[9] * z) / weight - self.frame.paint[1];
            let hit = context
                .hit(self.frame.ticket, &self.frame.identity, x as f32, y as f32)
                .ok()?;
            let mut pos = hit.position;
            if let Some((cluster, g)) = hit.glyph {
                if pos > cluster.start && pos < cluster.end {
                    let left = x < (f64::from(g.left) + f64::from(g.right)) / 2.;
                    pos = if left != g.rtl {
                        cluster.start
                    } else {
                        cluster.end
                    };
                }
            }
            let stops = &self.frame.characters;
            Some(match stops.binary_search(&pos) {
                Ok(_) => pos,
                Err(i) => {
                    if pos - stops[i - 1] < stops[i] - pos {
                        stops[i - 1]
                    } else {
                        stops[i]
                    }
                }
            })
        })
    }
}
