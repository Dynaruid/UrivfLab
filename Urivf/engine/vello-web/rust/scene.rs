// SPDX-License-Identifier: BSD-3-Clause
//! Turns frame records into draws.
//!
//! This step draws the first commands a frame needs: clear, save and restore, affine
//! transforms, intersecting rectangle clips, solid rectangles and nested pictures. Every other
//! command is counted with its opcode so the caller can report what the picture lacks.

use std::collections::HashMap;
use std::fmt;

use vello_gpu::color::{AlphaColor, Srgb};
use vello_gpu::kurbo::{Affine, Rect};

use crate::wire::{op, Record};

/// Flutter's `saveLayer` depth limit, also `paintFrameLimits.layers`.
const MAX_PICTURE_DEPTH: usize = 32;
/// Stops a picture that draws itself many times from stalling the page.
const MAX_EXPANDED_RECORDS: usize = 1 << 20;
const SRC_OVER: u32 = 3;

pub trait Sink {
    fn fill_rect(&mut self, transform: Affine, rect: Rect, color: u32);
    fn push_clip(&mut self, transform: Affine, rect: Rect);
    fn pop_clip(&mut self);
}

impl Sink for vello_gpu::Scene {
    fn fill_rect(&mut self, transform: Affine, rect: Rect, color: u32) {
        let [a, r, g, b] = color.to_be_bytes();
        self.set_transform(transform);
        self.set_paint(AlphaColor::<Srgb>::from_rgba8(r, g, b, a));
        Self::fill_rect(self, &rect);
    }

    fn push_clip(&mut self, transform: Affine, rect: Rect) {
        self.set_transform(transform);
        self.push_clip_rect(&rect);
    }

    fn pop_clip(&mut self) {
        Self::pop_clip(self);
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum SceneError {
    MissingPicture { id: u32, generation: f64 },
    PictureDepth,
    Expansion,
    Malformed(&'static str),
}

impl fmt::Display for SceneError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingPicture { id, generation } => {
                write!(f, "picture {id} generation {generation} is not registered")
            }
            Self::PictureDepth => write!(f, "pictures nest deeper than {MAX_PICTURE_DEPTH}"),
            Self::Expansion => {
                write!(
                    f,
                    "frame expands to more than {MAX_EXPANDED_RECORDS} records"
                )
            }
            Self::Malformed(detail) => write!(f, "malformed frame: {detail}"),
        }
    }
}

#[derive(Debug, Default)]
pub struct Pictures {
    entries: HashMap<u32, (f64, Vec<Record>)>,
}

impl Pictures {
    pub fn insert(&mut self, id: u32, generation: f64, records: Vec<Record>) {
        self.entries.insert(id, (generation, records));
    }

    pub fn remove(&mut self, id: u32) -> bool {
        self.entries.remove(&id).is_some()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    fn get(&self, id: u32, generation: f64) -> Option<&[Record]> {
        self.entries
            .get(&id)
            .filter(|(current, _)| *current == generation)
            .map(|(_, records)| records.as_slice())
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Outcome {
    /// ARGB color the target starts from, when the frame clears before it draws.
    pub clear: Option<u32>,
    pub drawn: u32,
    pub unsupported: u32,
    /// One bit for each opcode that was not drawn.
    pub unsupported_ops: u64,
}

#[derive(Clone, Copy)]
struct Saved {
    transform: Affine,
    clips: usize,
    blocked: bool,
}

#[derive(Clone, Copy)]
struct Paint {
    color: u32,
    solid_fill: bool,
}

struct Builder<'a, S: Sink> {
    sink: &'a mut S,
    pictures: &'a Pictures,
    viewport: Rect,
    transform: Affine,
    clips: usize,
    /// Set while the current transform has perspective, which these draws cannot follow.
    blocked: bool,
    saves: Vec<Saved>,
    expanded: usize,
    outcome: Outcome,
}

/// Draws `records` into `sink`. `root` maps frame coordinates to target pixels.
pub fn build<S: Sink>(
    records: &[Record],
    pictures: &Pictures,
    root: Affine,
    viewport: Rect,
    sink: &mut S,
) -> Result<Outcome, SceneError> {
    let mut builder = Builder {
        sink,
        pictures,
        viewport,
        transform: root,
        clips: 0,
        blocked: false,
        saves: Vec::new(),
        expanded: 0,
        outcome: Outcome::default(),
    };
    let result = builder.run(records, 0);
    // Leave the sink balanced even when a frame ends inside a save or fails part way.
    builder.unwind(0, 0);
    result.map(|()| builder.outcome)
}

/// The rectangle of a rounded rectangle whose corners are all square. Skia treats a corner
/// with either radius at zero as square. `head` holds the edges and the first corner; `row`
/// holds the other three.
fn square_rounded(head: &Record, row: Option<&Record>) -> Option<Rect> {
    let row = row.filter(|row| row.op == op::RRECT_ROW)?;
    let v = &head.values;
    let r = &row.values;
    let corners = [(v[4], v[5]), (r[0], r[1]), (r[2], r[3]), (r[4], r[5])];
    corners
        .iter()
        .all(|&(x, y)| !(x > 0.0 && y > 0.0))
        .then(|| Rect::new(v[0], v[1], v[2], v[3]))
}

fn rect(values: &[f64; 6]) -> Rect {
    Rect::new(
        values[0],
        values[1],
        values[0] + values[2],
        values[1] + values[3],
    )
}

impl<S: Sink> Builder<'_, S> {
    fn skip(&mut self, op: u32) {
        self.outcome.unsupported += 1;
        self.outcome.unsupported_ops |= 1 << op;
    }

    fn save(&mut self) {
        self.saves.push(Saved {
            transform: self.transform,
            clips: self.clips,
            blocked: self.blocked,
        });
    }

    fn restore(&mut self) {
        if let Some(saved) = self.saves.pop() {
            self.pop_clips(saved.clips);
            self.transform = saved.transform;
            self.blocked = saved.blocked;
        }
    }

    fn pop_clips(&mut self, depth: usize) {
        while self.clips > depth {
            self.sink.pop_clip();
            self.clips -= 1;
        }
    }

    fn unwind(&mut self, saves: usize, clips: usize) {
        while self.saves.len() > saves {
            self.restore();
        }
        self.pop_clips(clips);
    }

    fn fill(&mut self, op: u32, rect: Rect, color: u32) {
        if self.blocked {
            return self.skip(op);
        }
        // Skia sorts the edges of a rectangle before it fills it.
        let rect = rect.abs();
        if rect.area() > 0.0 {
            self.sink.fill_rect(self.transform, rect, color);
        }
        self.outcome.drawn += 1;
    }

    fn clear(&mut self, color: u32) {
        if self.outcome.drawn == 0 && self.clips == 0 {
            self.outcome.clear = Some(color);
        } else if color >> 24 == 0xff {
            // An opaque clear replaces the clipped pixels, as a fill in target space does.
            self.sink.fill_rect(Affine::IDENTITY, self.viewport, color);
            self.outcome.drawn += 1;
        } else {
            self.skip(op::CLEAR);
        }
    }

    fn concat_matrix(&mut self, first: &Record, rest: Option<(&Record, &Record)>) {
        let Some((second, third)) = rest else {
            return self.skip(op::MATRIX_A);
        };
        let mut m = [0.0; 16];
        m[..6].copy_from_slice(&first.values);
        m[6..12].copy_from_slice(&second.values);
        m[12..].copy_from_slice(&third.values[..4]);
        // Column-major 4x4. Without perspective the z row and column do not reach the plane.
        if m[3] != 0.0 || m[7] != 0.0 || m[15] != 1.0 {
            self.blocked = true;
            return self.skip(op::MATRIX_A);
        }
        self.transform *= Affine::new([m[0], m[1], m[4], m[5], m[12], m[13]]);
    }

    fn run(&mut self, records: &[Record], depth: usize) -> Result<(), SceneError> {
        let mut paint: Option<Paint> = None;
        let mut index = 0;
        while index < records.len() {
            let record = &records[index];
            index += 1;
            self.expanded += 1;
            if self.expanded > MAX_EXPANDED_RECORDS {
                return Err(SceneError::Expansion);
            }
            match record.op {
                op::CLEAR => self.clear(record.color),
                op::SAVE => self.save(),
                op::RESTORE => self.restore(),
                op::TRANSFORM => self.transform *= Affine::new(record.values),
                op::MATRIX_A => {
                    let rest = match (records.get(index), records.get(index + 1)) {
                        (Some(second), Some(third))
                            if second.op == op::MATRIX_B && third.op == op::MATRIX_C =>
                        {
                            Some((second, third))
                        }
                        _ => None,
                    };
                    if rest.is_none() {
                        return Err(SceneError::Malformed("4x4 transform lacks its rows"));
                    }
                    index += 2;
                    self.concat_matrix(record, rest);
                }
                op::CLIP | op::CLIP_RECT | op::CLIP_RRECT => {
                    let bounds = if record.op == op::CLIP_RRECT {
                        square_rounded(record, records.get(index))
                    } else {
                        Some(rect(&record.values))
                    };
                    // Flag 2 asks for the difference, which a rectangle clip cannot express.
                    let difference = record.op != op::CLIP && record.flags & 2 != 0;
                    match bounds {
                        Some(bounds) if !difference && !self.blocked => {
                            self.sink.push_clip(self.transform, bounds.abs());
                            self.clips += 1;
                        }
                        _ => self.skip(record.op),
                    }
                }
                op::RECT => self.fill(op::RECT, rect(&record.values), record.color),
                op::PAINT => {
                    let stroke = record.flags & 1 != 0;
                    let mut solid_fill = !stroke && record.flags >> 6 == SRC_OVER;
                    if let Some(effects) = records
                        .get(index)
                        .filter(|next| next.op == op::EFFECT_FIRST)
                    {
                        // Sections hold a shader and filters; flag 4 inverts colors.
                        let sections: f64 = effects.values[..4].iter().sum();
                        solid_fill &= sections == 0.0 && effects.flags & 4 == 0;
                    }
                    paint = Some(Paint {
                        color: record.color,
                        solid_fill,
                    });
                }
                op::DRAW_RECT => {
                    let style = paint
                        .take()
                        .ok_or(SceneError::Malformed("draw has no paint"))?;
                    if style.solid_fill {
                        self.fill(op::DRAW_RECT, rect(&record.values), style.color);
                    } else {
                        self.skip(op::DRAW_RECT);
                    }
                }
                op::DRAW_RRECT => {
                    let style = paint
                        .take()
                        .ok_or(SceneError::Malformed("draw has no paint"))?;
                    match square_rounded(record, records.get(index)) {
                        Some(bounds) if style.solid_fill => {
                            self.fill(op::DRAW_RRECT, bounds, style.color)
                        }
                        _ => self.skip(op::DRAW_RRECT),
                    }
                }
                op::SAVE_LAYER | op::SAVE_BACKDROP => {
                    let style = paint
                        .take()
                        .ok_or(SceneError::Malformed("layer has no paint"))?;
                    // An opaque plain layer composites exactly like the draws inside it.
                    let plain = record.op == op::SAVE_LAYER
                        && style.solid_fill
                        && style.color >> 24 == 0xff;
                    if !plain {
                        self.skip(record.op);
                    }
                    self.save();
                }
                op::DRAW_PICTURE => {
                    if depth >= MAX_PICTURE_DEPTH {
                        return Err(SceneError::PictureDepth);
                    }
                    let nested = self.pictures.get(record.id, record.generation).ok_or(
                        SceneError::MissingPicture {
                            id: record.id,
                            generation: record.generation,
                        },
                    )?;
                    let (saves, clips) = (self.saves.len(), self.clips);
                    self.save();
                    self.run(nested, depth + 1)?;
                    self.unwind(saves, clips);
                }
                op::MATRIX_B
                | op::MATRIX_C
                | op::PATH_ROW
                | op::RRECT_ROW
                | op::EFFECT_FIRST..=op::EFFECT_LAST
                | op::IMAGE_RECT_DST
                | op::IMAGE_NINE_DST => {}
                other => {
                    paint = None;
                    self.skip(other);
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::tests::record;

    #[derive(Debug, PartialEq)]
    enum Call {
        Fill([f64; 6], [f64; 4], u32),
        Push([f64; 6], [f64; 4]),
        Pop,
    }

    #[derive(Default)]
    struct Log(Vec<Call>);

    fn edges(rect: Rect) -> [f64; 4] {
        [rect.x0, rect.y0, rect.x1, rect.y1]
    }

    impl Sink for Log {
        fn fill_rect(&mut self, transform: Affine, rect: Rect, color: u32) {
            self.0
                .push(Call::Fill(transform.as_coeffs(), edges(rect), color));
        }
        fn push_clip(&mut self, transform: Affine, rect: Rect) {
            self.0.push(Call::Push(transform.as_coeffs(), edges(rect)));
        }
        fn pop_clip(&mut self) {
            self.0.push(Call::Pop);
        }
    }

    const VIEW: Rect = Rect::new(0.0, 0.0, 200.0, 100.0);
    const WHITE: u32 = 0xffff_ffff;
    const RED: u32 = 0xffff_0000;

    fn paint(color: u32, flags: u32) -> Record {
        Record {
            flags,
            ..record(op::PAINT, color, &[0.0, 4.0])
        }
    }

    fn fill_paint(color: u32) -> Record {
        paint(color, SRC_OVER << 6)
    }

    fn run(records: &[Record], pictures: &Pictures) -> (Result<Outcome, SceneError>, Vec<Call>) {
        let mut log = Log::default();
        let outcome = build(records, pictures, Affine::scale(2.0), VIEW, &mut log);
        (outcome, log.0)
    }

    #[test]
    fn square_cornered_rounded_rectangles_fill_and_clip_as_rectangles() {
        let edges = [10.0, 20.0, 110.0, 70.0, 0.0, 0.0];
        let (outcome, calls) = run(
            &[
                record(op::CLIP_RRECT, 0, &edges),
                record(op::RRECT_ROW, 0, &[0.0; 6]),
                fill_paint(RED),
                record(op::DRAW_RRECT, 0, &edges),
                // One zero radius still makes the corner square.
                record(op::RRECT_ROW, 0, &[8.0, 0.0, 0.0, 8.0, 0.0, 0.0]),
                fill_paint(RED),
                record(op::DRAW_RRECT, 0, &edges),
                record(op::RRECT_ROW, 0, &[0.0, 0.0, 4.0, 4.0, 0.0, 0.0]),
            ],
            &Pictures::default(),
        );
        let outcome = outcome.unwrap();
        assert_eq!((outcome.drawn, outcome.unsupported), (1, 1));
        assert_eq!(outcome.unsupported_ops, 1 << op::DRAW_RRECT);
        let scale = [2.0, 0.0, 0.0, 2.0, 0.0, 0.0];
        let bounds = [10.0, 20.0, 110.0, 70.0];
        assert_eq!(
            calls,
            vec![
                Call::Push(scale, bounds),
                Call::Fill(scale, bounds, RED),
                Call::Pop
            ]
        );
    }

    #[test]
    fn draws_clear_and_rectangles_in_target_pixels() {
        let (outcome, calls) = run(
            &[
                record(op::CLEAR, WHITE, &[]),
                record(op::RECT, RED, &[10.0, 20.0, 30.0, 40.0]),
                record(op::SAVE, 0, &[]),
                record(op::TRANSFORM, 0, &[1.0, 0.0, 0.0, 1.0, 5.0, 6.0]),
                fill_paint(0x8000_ff00),
                record(op::DRAW_RECT, 0, &[0.0, 0.0, 4.0, 4.0]),
                record(op::RESTORE, 0, &[]),
                record(op::RECT, RED, &[0.0, 0.0, 1.0, 1.0]),
            ],
            &Pictures::default(),
        );
        let outcome = outcome.unwrap();
        assert_eq!(outcome.clear, Some(WHITE));
        assert_eq!((outcome.drawn, outcome.unsupported), (3, 0));
        let scale = [2.0, 0.0, 0.0, 2.0, 0.0, 0.0];
        assert_eq!(
            calls,
            vec![
                Call::Fill(scale, [10.0, 20.0, 40.0, 60.0], RED),
                Call::Fill(
                    [2.0, 0.0, 0.0, 2.0, 10.0, 12.0],
                    [0.0, 0.0, 4.0, 4.0],
                    0x8000_ff00
                ),
                Call::Fill(scale, [0.0, 0.0, 1.0, 1.0], RED),
            ]
        );
    }

    #[test]
    fn restores_clips_with_their_save() {
        let (outcome, calls) = run(
            &[
                record(op::SAVE, 0, &[]),
                record(op::CLIP, 0, &[0.0, 0.0, 10.0, 10.0]),
                record(op::CLIP_RECT, 0, &[1.0, 1.0, 5.0, 5.0]),
                record(op::RECT, RED, &[0.0, 0.0, 50.0, 50.0]),
                record(op::RESTORE, 0, &[]),
                record(op::CLIP, 0, &[0.0, 0.0, 3.0, 3.0]),
            ],
            &Pictures::default(),
        );
        assert_eq!(outcome.unwrap().drawn, 1);
        let kinds: Vec<_> = calls
            .iter()
            .map(|call| match call {
                Call::Fill(..) => 'f',
                Call::Push(..) => '+',
                Call::Pop => '-',
            })
            .collect();
        // The last clip is still open when the frame ends and is closed for the sink.
        assert_eq!(kinds, ['+', '+', 'f', '-', '-', '+', '-']);
    }

    #[test]
    fn later_clear_fills_the_viewport_inside_the_clip() {
        let (outcome, calls) = run(
            &[
                record(op::CLIP, 0, &[0.0, 0.0, 10.0, 10.0]),
                record(op::CLEAR, RED, &[]),
                record(op::CLEAR, 0x80ff_0000, &[]),
            ],
            &Pictures::default(),
        );
        let outcome = outcome.unwrap();
        assert_eq!(outcome.clear, None);
        assert_eq!((outcome.drawn, outcome.unsupported), (1, 1));
        assert_eq!(outcome.unsupported_ops, 1 << op::CLEAR);
        assert_eq!(
            calls[1],
            Call::Fill(Affine::IDENTITY.as_coeffs(), edges(VIEW), RED)
        );
    }

    #[test]
    fn expands_pictures_and_keeps_their_state_inside() {
        let mut pictures = Pictures::default();
        pictures.insert(
            7,
            2.0,
            vec![
                record(op::TRANSFORM, 0, &[1.0, 0.0, 0.0, 1.0, 100.0, 0.0]),
                record(op::CLIP, 0, &[0.0, 0.0, 9.0, 9.0]),
                record(op::SAVE, 0, &[]),
                record(op::RECT, RED, &[0.0, 0.0, 1.0, 1.0]),
            ],
        );
        let draw = Record {
            id: 7,
            generation: 2.0,
            ..record(op::DRAW_PICTURE, 0, &[])
        };
        let (outcome, calls) = run(
            &[draw, record(op::RECT, WHITE, &[0.0, 0.0, 1.0, 1.0])],
            &pictures,
        );
        assert_eq!(outcome.unwrap().drawn, 2);
        assert_eq!(calls[2], Call::Pop);
        assert_eq!(
            calls[3],
            Call::Fill([2.0, 0.0, 0.0, 2.0, 0.0, 0.0], [0.0, 0.0, 1.0, 1.0], WHITE)
        );

        let stale = Record {
            generation: 3.0,
            ..draw
        };
        assert_eq!(
            run(&[stale], &pictures).0,
            Err(SceneError::MissingPicture {
                id: 7,
                generation: 3.0
            })
        );
    }

    #[test]
    fn stops_pictures_that_draw_themselves() {
        let mut pictures = Pictures::default();
        let draw = Record {
            id: 1,
            generation: 1.0,
            ..record(op::DRAW_PICTURE, 0, &[])
        };
        pictures.insert(1, 1.0, vec![draw]);
        assert_eq!(run(&[draw], &pictures).0, Err(SceneError::PictureDepth));
    }

    #[test]
    fn counts_commands_it_does_not_draw() {
        let effects = record(op::EFFECT_FIRST, 0, &[2.0, 0.0, 0.0, 0.0]);
        let (outcome, calls) = run(
            &[
                // Stroke.
                paint(RED, SRC_OVER << 6 | 1),
                record(op::DRAW_RECT, 0, &[0.0, 0.0, 4.0, 4.0]),
                // Shader.
                fill_paint(RED),
                effects,
                record(28, 1, &[]),
                record(29, RED, &[0.0]),
                record(op::DRAW_RECT, 0, &[0.0, 0.0, 4.0, 4.0]),
                // Rounded rectangle and a difference clip.
                record(7, RED, &[0.0, 0.0, 4.0, 4.0, 1.0]),
                Record {
                    flags: 2,
                    ..record(op::CLIP_RECT, 0, &[0.0, 0.0, 4.0, 4.0])
                },
                // Perspective blocks draws until the restore.
                record(op::SAVE, 0, &[]),
                record(op::MATRIX_A, 0, &[1.0, 0.0, 0.0, 0.001, 0.0, 1.0]),
                record(op::MATRIX_B, 0, &[0.0, 0.0, 0.0, 0.0, 1.0, 0.0]),
                record(op::MATRIX_C, 0, &[0.0, 0.0, 0.0, 1.0]),
                record(op::RECT, RED, &[0.0, 0.0, 4.0, 4.0]),
                record(op::RESTORE, 0, &[]),
                record(op::RECT, RED, &[0.0, 0.0, 4.0, 4.0]),
            ],
            &Pictures::default(),
        );
        let outcome = outcome.unwrap();
        assert_eq!((outcome.drawn, outcome.unsupported), (1, 6));
        assert_eq!(
            outcome.unsupported_ops,
            1 << op::DRAW_RECT | 1 << 7 | 1 << op::CLIP_RECT | 1 << op::MATRIX_A | 1 << op::RECT
        );
        assert_eq!(calls.len(), 1);
    }

    #[test]
    fn follows_affine_4x4_transforms() {
        let (outcome, calls) = run(
            &[
                record(op::MATRIX_A, 0, &[1.0, 0.0, 0.0, 0.0, 0.0, 1.0]),
                record(op::MATRIX_B, 0, &[0.0, 0.0, 0.0, 0.0, 1.0, 0.0]),
                record(op::MATRIX_C, 0, &[3.0, 4.0, 0.0, 1.0]),
                record(op::RECT, RED, &[0.0, 0.0, 1.0, 1.0]),
            ],
            &Pictures::default(),
        );
        assert_eq!(outcome.unwrap().unsupported, 0);
        assert_eq!(
            calls,
            vec![Call::Fill(
                [2.0, 0.0, 0.0, 2.0, 6.0, 8.0],
                [0.0, 0.0, 1.0, 1.0],
                RED
            )]
        );
    }

    #[test]
    fn rejects_a_draw_without_paint() {
        let (outcome, _) = run(
            &[record(op::DRAW_RECT, 0, &[0.0, 0.0, 1.0, 1.0])],
            &Pictures::default(),
        );
        assert_eq!(outcome, Err(SceneError::Malformed("draw has no paint")));
    }
}
