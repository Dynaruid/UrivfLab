// SPDX-License-Identifier: BSD-3-Clause
//! Turns frame commands into draws.
//!
//! This step draws clear, save and restore, affine transforms, intersecting rectangle clips,
//! solid rectangles, opaque plain layers and nested pictures. A frame with any other command
//! is refused before anything reaches the GPU: the error names each command it lacks and the
//! pictures it sits in, so a frame is never drawn with parts missing.

use std::collections::HashMap;
use std::fmt;

use vello_gpu::color::{AlphaColor, Srgb};
use vello_gpu::kurbo::{Affine, Rect};

use crate::wire::{op, Command, Frame, Record, MAX_RECORDS};

/// Flutter's `saveLayer` depth limit, also `paintFrameLimits.layers`.
const MAX_PICTURE_DEPTH: usize = 32;
/// Stops a picture that draws itself many times from stalling the page.
const MAX_EXPANDED_RECORDS: usize = 1 << 20;
/// Records all registered pictures may hold: `workerResourceBytes` of wire records.
pub const MAX_PICTURE_RECORDS: usize = 96 * 1024 * 1024 / crate::wire::RECORD_BYTES;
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

/// Commands a frame needs that this renderer cannot draw.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Unsupported {
    pub count: u32,
    /// One bit for each opcode that was refused.
    pub ops: u64,
    /// The first refused command, and the pictures it sits in from the outermost.
    pub first: u32,
    pub first_reason: &'static str,
    pub pictures: Vec<u32>,
}

impl Unsupported {
    pub fn opcodes(&self) -> impl Iterator<Item = u32> + '_ {
        (0..64).filter(|bit| self.ops >> bit & 1 == 1)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum SceneError {
    MissingPicture { id: u32, generation: f64 },
    PictureDepth,
    Expansion,
    Unsupported(Unsupported),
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
            Self::Unsupported(unsupported) => {
                write!(
                    f,
                    "{} ({}, opcode {}) is not drawn yet",
                    op::name(unsupported.first),
                    unsupported.first_reason,
                    unsupported.first
                )?;
                if !unsupported.pictures.is_empty() {
                    let path: Vec<String> =
                        unsupported.pictures.iter().map(u32::to_string).collect();
                    write!(f, " in picture {}", path.join(" > "))?;
                }
                let names: Vec<String> = unsupported
                    .opcodes()
                    .map(|code| format!("{} ({code})", op::name(code)))
                    .collect();
                write!(
                    f,
                    "; the frame has {} such commands: {}",
                    unsupported.count,
                    names.join(", ")
                )
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum PictureError {
    Count,
    Budget { records: usize },
}

impl fmt::Display for PictureError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Count => write!(f, "picture identity is already registered"),
            Self::Budget { records } => write!(
                f,
                "registered pictures would hold {records} records, more than {MAX_PICTURE_RECORDS}"
            ),
        }
    }
}

#[derive(Debug, Default)]
pub struct Pictures {
    entries: HashMap<u32, (f64, Frame)>,
    records: usize,
}

impl Pictures {
    /// Keeps a decoded picture. An identity is registered once; a new generation of a resource
    /// gets a new identity.
    pub fn insert(&mut self, id: u32, generation: f64, frame: Frame) -> Result<(), PictureError> {
        if self.entries.contains_key(&id) {
            return Err(PictureError::Count);
        }
        let records = self.records + frame.records.len();
        if records > MAX_PICTURE_RECORDS {
            return Err(PictureError::Budget { records });
        }
        self.records = records;
        self.entries.insert(id, (generation, frame));
        Ok(())
    }

    pub fn remove(&mut self, id: u32) -> bool {
        match self.entries.remove(&id) {
            Some((_, frame)) => {
                self.records -= frame.records.len();
                true
            }
            None => false,
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[cfg(test)]
    pub fn records(&self) -> usize {
        self.records
    }

    fn get(&self, id: u32, generation: f64) -> Option<&Frame> {
        self.entries
            .get(&id)
            .filter(|(current, _)| *current == generation)
            .map(|(_, frame)| frame)
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Outcome {
    /// ARGB color the whole target starts from, when the frame clears before it draws.
    pub clear: Option<u32>,
    pub drawn: u32,
}

/// Where the frame lands in the target, in target pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placement {
    /// Maps frame coordinates to target pixels.
    pub transform: Affine,
    /// The part of the target the frame covers. Pixels outside stay transparent.
    pub content: Rect,
    /// The content covers the whole target, so a first clear can clear the target.
    pub whole: bool,
}

#[derive(Clone, Copy)]
struct Saved {
    transform: Affine,
    clips: usize,
    blocked: bool,
}

struct Builder<'a, S: Sink> {
    sink: &'a mut S,
    pictures: &'a Pictures,
    content: Rect,
    whole: bool,
    transform: Affine,
    clips: usize,
    /// Clips the builder opened itself, below which a clear is the frame's first draw.
    root_clips: usize,
    /// Set while the current transform has perspective, which these draws cannot follow.
    blocked: bool,
    saves: Vec<Saved>,
    expanded: usize,
    path: Vec<u32>,
    outcome: Outcome,
    unsupported: Unsupported,
}

/// Draws `frame` into `sink`, or explains why it cannot.
pub fn build<S: Sink>(
    frame: &Frame,
    pictures: &Pictures,
    placement: Placement,
    sink: &mut S,
) -> Result<Outcome, SceneError> {
    let mut builder = Builder {
        sink,
        pictures,
        content: placement.content,
        whole: placement.whole,
        transform: placement.transform,
        clips: 0,
        root_clips: 0,
        blocked: false,
        saves: Vec::new(),
        expanded: 0,
        path: Vec::new(),
        outcome: Outcome::default(),
        unsupported: Unsupported::default(),
    };
    if !placement.whole {
        builder.sink.push_clip(Affine::IDENTITY, placement.content);
        builder.clips = 1;
        builder.root_clips = 1;
    }
    let result = builder.run(frame, 0);
    // Leave the sink balanced even when a frame fails part way.
    builder.unwind(0, 0);
    result?;
    if builder.unsupported.count > 0 {
        return Err(SceneError::Unsupported(builder.unsupported));
    }
    Ok(builder.outcome)
}

/// The rectangle of a rounded rectangle whose corners are all square. Skia treats a corner
/// with either radius at zero as square. `head` holds the edges and the first corner; `row`
/// holds the other three.
fn square_rounded(head: &Record, row: &Record) -> Option<Rect> {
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

/// Whether a paint fills with one color over the target, the only paint drawn so far.
fn solid_fill(records: &[Record], command: &Command) -> Result<u32, &'static str> {
    let Some(paint) = command.paint.map(|index| &records[index]) else {
        return Err("no paint");
    };
    if paint.flags & 1 != 0 {
        return Err("stroke");
    }
    if paint.flags >> 6 != SRC_OVER {
        return Err("blend mode");
    }
    if let Some(effects) = command.effects.map(|index| &records[index]) {
        // Sections hold a shader and filters; flag 4 inverts colors.
        if effects.values[..4].iter().any(|&length| length != 0.0) {
            return Err("paint effect");
        }
        if effects.flags & 4 != 0 {
            return Err("inverted colors");
        }
    }
    Ok(paint.color)
}

impl<S: Sink> Builder<'_, S> {
    fn refuse(&mut self, op: u32, reason: &'static str) {
        if self.unsupported.count == 0 {
            self.unsupported.first = op;
            self.unsupported.first_reason = reason;
            self.unsupported.pictures = self.path.clone();
        }
        self.unsupported.count += 1;
        self.unsupported.ops |= 1 << op;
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
            return self.refuse(op, "perspective transform");
        }
        // Skia sorts the edges of a rectangle before it fills it.
        let rect = rect.abs();
        if rect.area() > 0.0 {
            self.sink.fill_rect(self.transform, rect, color);
        }
        self.outcome.drawn += 1;
    }

    fn clear(&mut self, color: u32) {
        let first = self.outcome.drawn == 0 && self.clips == self.root_clips;
        if first && self.whole {
            self.outcome.clear = Some(color);
        } else if first || color >> 24 == 0xff {
            // The target starts transparent, and an opaque clear replaces the clipped pixels,
            // so either is a fill of the content in target space.
            if color >> 24 != 0 {
                self.sink.fill_rect(Affine::IDENTITY, self.content, color);
            }
            self.outcome.drawn += 1;
        } else {
            self.refuse(op::CLEAR, "translucent clear after a draw");
        }
    }

    fn concat_matrix(&mut self, records: &[Record]) {
        let mut m = [0.0; 16];
        m[..6].copy_from_slice(&records[0].values);
        m[6..12].copy_from_slice(&records[1].values);
        m[12..].copy_from_slice(&records[2].values[..4]);
        // Column-major 4x4. Without perspective the z row and column do not reach the plane.
        if m[3] != 0.0 || m[7] != 0.0 || m[15] != 1.0 {
            self.blocked = true;
            return self.refuse(op::MATRIX_A, "perspective transform");
        }
        self.transform *= Affine::new([m[0], m[1], m[4], m[5], m[12], m[13]]);
    }

    fn clip(&mut self, record: &Record, bounds: Option<Rect>) {
        // Flag 2 asks for the difference, which a rectangle clip cannot express.
        if record.op != op::CLIP && record.flags & 2 != 0 {
            return self.refuse(record.op, "difference clip");
        }
        let Some(bounds) = bounds else {
            return self.refuse(record.op, "rounded corners");
        };
        if self.blocked {
            return self.refuse(record.op, "perspective transform");
        }
        self.sink.push_clip(self.transform, bounds.abs());
        self.clips += 1;
    }

    fn run(&mut self, frame: &Frame, depth: usize) -> Result<(), SceneError> {
        let records = &frame.records;
        for command in &frame.commands {
            let record = &records[command.head];
            let rows = &records[command.rows()];
            self.expanded += command.end - command.paint.unwrap_or(command.head);
            if self.expanded > MAX_EXPANDED_RECORDS {
                return Err(SceneError::Expansion);
            }
            match record.op {
                op::CLEAR => self.clear(record.color),
                op::SAVE => self.save(),
                op::RESTORE => self.restore(),
                op::TRANSFORM => self.transform *= Affine::new(record.values),
                op::MATRIX_A => self.concat_matrix(&records[command.head..command.end]),
                op::CLIP | op::CLIP_RECT => self.clip(record, Some(rect(&record.values))),
                op::CLIP_RRECT => self.clip(record, square_rounded(record, &rows[0])),
                op::RECT => self.fill(op::RECT, rect(&record.values), record.color),
                op::DRAW_RECT => match solid_fill(records, command) {
                    Ok(color) => self.fill(op::DRAW_RECT, rect(&record.values), color),
                    Err(reason) => self.refuse(op::DRAW_RECT, reason),
                },
                op::DRAW_RRECT => match (
                    solid_fill(records, command),
                    square_rounded(record, &rows[0]),
                ) {
                    (Ok(color), Some(bounds)) => self.fill(op::DRAW_RRECT, bounds, color),
                    (Err(reason), _) => self.refuse(op::DRAW_RRECT, reason),
                    (_, None) => self.refuse(op::DRAW_RRECT, "rounded corners"),
                },
                op::SAVE_LAYER => {
                    // An opaque plain layer composites exactly like the draws inside it.
                    match solid_fill(records, command) {
                        Ok(color) if color >> 24 == 0xff => {}
                        Ok(_) => self.refuse(op::SAVE_LAYER, "group opacity"),
                        Err(reason) => self.refuse(op::SAVE_LAYER, reason),
                    }
                    self.save();
                }
                op::SAVE_BACKDROP => {
                    self.refuse(op::SAVE_BACKDROP, "backdrop filter");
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
                    self.path.push(record.id);
                    self.run(nested, depth + 1)?;
                    self.path.pop();
                    self.unwind(saves, clips);
                }
                other => self.refuse(other, "not converted"),
            }
        }
        Ok(())
    }
}

/// A frame that cannot hold more records than one wire packet.
const _: () = assert!(MAX_RECORDS <= MAX_EXPANDED_RECORDS);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::tests::{encode, fill as fill_paint, record};
    use crate::wire::{decode, op};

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
    const SCALE: [f64; 6] = [2.0, 0.0, 0.0, 2.0, 0.0, 0.0];

    fn frame(records: &[Record]) -> Frame {
        decode(&encode(records)).unwrap()
    }

    fn whole() -> Placement {
        Placement {
            transform: Affine::scale(2.0),
            content: VIEW,
            whole: true,
        }
    }

    fn run_at(
        records: &[Record],
        pictures: &Pictures,
        placement: Placement,
    ) -> (Result<Outcome, SceneError>, Vec<Call>) {
        let mut log = Log::default();
        let outcome = build(&frame(records), pictures, placement, &mut log);
        (outcome, log.0)
    }

    fn run(records: &[Record], pictures: &Pictures) -> (Result<Outcome, SceneError>, Vec<Call>) {
        run_at(records, pictures, whole())
    }

    fn refused(result: Result<Outcome, SceneError>) -> Unsupported {
        match result {
            Err(SceneError::Unsupported(unsupported)) => unsupported,
            other => panic!("expected a refusal, got {other:?}"),
        }
    }

    fn picture(id: u32, generation: f64) -> Record {
        Record {
            id,
            generation,
            ..record(op::DRAW_PICTURE, 0, &[])
        }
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
            ],
            &Pictures::default(),
        );
        assert_eq!(outcome.unwrap().drawn, 1);
        let bounds = [10.0, 20.0, 110.0, 70.0];
        assert_eq!(
            calls,
            vec![
                Call::Push(SCALE, bounds),
                Call::Fill(SCALE, bounds, RED),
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
        assert_eq!(outcome.drawn, 3);
        assert_eq!(
            calls,
            vec![
                Call::Fill(SCALE, [10.0, 20.0, 40.0, 60.0], RED),
                Call::Fill(
                    [2.0, 0.0, 0.0, 2.0, 10.0, 12.0],
                    [0.0, 0.0, 4.0, 4.0],
                    0x8000_ff00
                ),
                Call::Fill(SCALE, [0.0, 0.0, 1.0, 1.0], RED),
            ]
        );
    }

    #[test]
    fn a_partial_target_clips_the_frame_and_fills_its_first_clear() {
        let content = Rect::new(10.0, 0.0, 110.0, 50.0);
        let placement = Placement {
            transform: Affine::translate((10.0, 0.0)) * Affine::scale(2.0),
            content,
            whole: false,
        };
        let (outcome, calls) = run_at(
            &[
                record(op::CLEAR, 0x8011_2233, &[]),
                record(op::RECT, RED, &[0.0, 0.0, 1.0, 1.0]),
            ],
            &Pictures::default(),
            placement,
        );
        let outcome = outcome.unwrap();
        assert_eq!((outcome.clear, outcome.drawn), (None, 2));
        assert_eq!(
            calls,
            vec![
                Call::Push(Affine::IDENTITY.as_coeffs(), edges(content)),
                Call::Fill(Affine::IDENTITY.as_coeffs(), edges(content), 0x8011_2233),
                Call::Fill([2.0, 0.0, 0.0, 2.0, 10.0, 0.0], [0.0, 0.0, 1.0, 1.0], RED),
                Call::Pop,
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
    fn later_opaque_clear_fills_the_content_inside_the_clip() {
        let (outcome, calls) = run(
            &[
                record(op::CLIP, 0, &[0.0, 0.0, 10.0, 10.0]),
                record(op::CLEAR, RED, &[]),
            ],
            &Pictures::default(),
        );
        let outcome = outcome.unwrap();
        assert_eq!((outcome.clear, outcome.drawn), (None, 1));
        assert_eq!(
            calls[1],
            Call::Fill(Affine::IDENTITY.as_coeffs(), edges(VIEW), RED)
        );
    }

    #[test]
    fn expands_pictures_and_keeps_their_state_inside() {
        let mut pictures = Pictures::default();
        pictures
            .insert(
                7,
                2.0,
                frame(&[
                    record(op::TRANSFORM, 0, &[1.0, 0.0, 0.0, 1.0, 100.0, 0.0]),
                    record(op::CLIP, 0, &[0.0, 0.0, 9.0, 9.0]),
                    record(op::RECT, RED, &[0.0, 0.0, 1.0, 1.0]),
                ]),
            )
            .unwrap();
        let (outcome, calls) = run(
            &[
                picture(7, 2.0),
                record(op::RECT, WHITE, &[0.0, 0.0, 1.0, 1.0]),
            ],
            &pictures,
        );
        assert_eq!(outcome.unwrap().drawn, 2);
        assert_eq!(calls[2], Call::Pop);
        assert_eq!(calls[3], Call::Fill(SCALE, [0.0, 0.0, 1.0, 1.0], WHITE));

        assert_eq!(
            run(&[picture(7, 3.0)], &pictures).0,
            Err(SceneError::MissingPicture {
                id: 7,
                generation: 3.0
            })
        );
    }

    #[test]
    fn stops_pictures_that_draw_themselves() {
        let mut pictures = Pictures::default();
        pictures.insert(1, 1.0, frame(&[picture(1, 1.0)])).unwrap();
        assert_eq!(
            run(&[picture(1, 1.0)], &pictures).0,
            Err(SceneError::PictureDepth)
        );
    }

    #[test]
    fn keeps_a_picture_budget() {
        let mut pictures = Pictures::default();
        let one = || frame(&[record(op::RECT, RED, &[0.0, 0.0, 1.0, 1.0])]);
        pictures.insert(1, 1.0, one()).unwrap();
        assert_eq!(pictures.insert(1, 2.0, one()), Err(PictureError::Count));
        assert_eq!(pictures.records(), 1);
        assert!(pictures.remove(1));
        assert_eq!((pictures.len(), pictures.records()), (0, 0));
    }

    #[test]
    fn refuses_commands_it_does_not_draw_and_names_the_first() {
        let mut pictures = Pictures::default();
        pictures
            .insert(
                5,
                1.0,
                frame(&[Record {
                    id: 2,
                    generation: 1.0,
                    ..record(op::PARAGRAPH, 0, &[])
                }]),
            )
            .unwrap();
        let (outcome, _) = run(
            &[
                // Stroke.
                Record {
                    flags: SRC_OVER << 6 | 1,
                    ..fill_paint(RED)
                },
                record(op::DRAW_RECT, 0, &[0.0, 0.0, 4.0, 4.0]),
                // Shader.
                fill_paint(RED),
                record(op::EFFECTS, 0, &[1.0, 0.0, 0.0, 0.0]),
                record(op::EFFECT_ROW, 1, &[]),
                record(op::DRAW_RECT, 0, &[0.0, 0.0, 4.0, 4.0]),
                // Rounded rectangle and a difference clip.
                record(op::RRECT, RED, &[0.0, 0.0, 4.0, 4.0, 1.0]),
                Record {
                    flags: 2,
                    ..record(op::CLIP_RECT, 0, &[0.0, 0.0, 4.0, 4.0])
                },
                // Perspective refuses draws until the restore.
                record(op::SAVE, 0, &[]),
                record(op::MATRIX_A, 0, &[1.0, 0.0, 0.0, 0.001, 0.0, 1.0]),
                record(op::MATRIX_B, 0, &[0.0, 0.0, 0.0, 0.0, 1.0, 0.0]),
                record(op::MATRIX_C, 0, &[0.0, 0.0, 0.0, 1.0]),
                record(op::RECT, RED, &[0.0, 0.0, 4.0, 4.0]),
                record(op::RESTORE, 0, &[]),
                record(op::RECT, RED, &[0.0, 0.0, 4.0, 4.0]),
                picture(5, 1.0),
            ],
            &pictures,
        );
        let unsupported = refused(outcome);
        assert_eq!(unsupported.count, 7);
        assert_eq!(
            unsupported.opcodes().collect::<Vec<_>>(),
            [
                op::RECT,
                op::RRECT,
                op::PARAGRAPH,
                op::DRAW_RECT,
                op::CLIP_RECT,
                op::MATRIX_A
            ]
        );
        assert_eq!(
            (unsupported.first, unsupported.first_reason),
            (op::DRAW_RECT, "stroke")
        );
        assert!(unsupported.pictures.is_empty());
        let message = SceneError::Unsupported(unsupported).to_string();
        assert!(message.starts_with("drawRect (stroke, opcode 11) is not drawn yet"));
        assert!(message.contains("paragraph (9)"));

        let unsupported = refused(run(&[picture(5, 1.0)], &pictures).0);
        assert_eq!(
            (unsupported.first, &unsupported.pictures),
            (op::PARAGRAPH, &vec![5])
        );
        assert!(SceneError::Unsupported(unsupported)
            .to_string()
            .contains("in picture 5"));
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
        assert_eq!(outcome.unwrap().drawn, 1);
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
    fn opaque_plain_layers_draw_their_contents() {
        let (outcome, calls) = run(
            &[
                fill_paint(WHITE),
                record(op::SAVE_LAYER, 0, &[]),
                record(op::RECT, RED, &[0.0, 0.0, 1.0, 1.0]),
                record(op::RESTORE, 0, &[]),
            ],
            &Pictures::default(),
        );
        assert_eq!(outcome.unwrap().drawn, 1);
        assert_eq!(calls.len(), 1);
        let translucent = run(
            &[
                fill_paint(0x80ff_ffff),
                record(op::SAVE_LAYER, 0, &[]),
                record(op::RESTORE, 0, &[]),
            ],
            &Pictures::default(),
        )
        .0;
        assert_eq!(refused(translucent).first_reason, "group opacity");
    }
}
