// SPDX-License-Identifier: BSD-3-Clause
//! Pictures a surface keeps as textures, so that a frame does not draw again what has not
//! changed.
//!
//! A picture is the recording of a part of the view that repaints by itself: a card of a list,
//! a bar, a page. While it stays the same picture a frame only moves it, and palettev would
//! still flatten its paths, raster its clips and place its glyphs again. So a picture that a
//! later frame draws again is drawn once more into a texture of the surface's, and from then on
//! a frame puts that texture in place: one rectangle, whatever the picture holds.
//!
//! What can be kept is what looks the same drawn apart: a picture of shapes, text, clips,
//! layers and shadows that only moves and keeps its size (`Fit`). One that reads what is under
//! it, cuts into it, or runs an effect over it is drawn command by command as before, and so
//! is one seen for the first time or growing: a texture of it would be made and thrown away.
//!
//! The texture holds the picture where it lay among the pixels when it was made (`phase`). A
//! picture that moved by whole pixels is the same pixels elsewhere. One that moved by a part of
//! a pixel is put at the nearest whole pixel while it moves, at most half a pixel from where
//! its commands would have drawn it, and made again where it comes to rest.
//!
//! This is the count of what is kept and the choice a frame makes for each picture; it knows
//! nothing of the GPU. A frame chooses while it is staged, reading the ledger only, and the
//! ledger learns of the choices when the frame is drawn (`Uses`), so a frame that is staged
//! and dropped leaves no trace. The surface makes and destroys the textures (`passes.rs`).

use std::cell::Cell;
use std::collections::HashMap;
use std::rc::Rc;

use kurbo::{Affine, Rect, Vec2};
use peniko::BlendMode;

use crate::draws::{DrawList, Step};
use crate::effect;
use crate::geometry::FillRule;
use crate::scene::{
    Backdrop, Composer, Composite, Generator, Glyphs, ImageInfo, Resample, Shape, Sink, Style,
};
use crate::shadow::{BlurredShape, Shadow};

/// Frames a picture is remembered for after a frame last drew it.
const SEEN_FRAMES: u64 = 8;
/// Frames a texture stays without being drawn.
const KEEP_FRAMES: u64 = 120;
/// Bytes a pixel of a texture counts: four of color, and one for the stencil palettev adds to a
/// texture when a draw into it needs one.
pub const PIXEL_BYTES: usize = 5;
/// Textures a surface keeps at most, and the bytes they may take whatever its size.
const MOST: usize = 512;
const MOST_BYTES: usize = 256 * 1024 * 1024;
/// The textures may take this many times the bytes of the target.
const TARGETS: usize = 4;
/// The share of its bytes a ledger keeps free for the pictures a frame brings into view.
const FULL: f64 = 0.75;
/// Parts of a pixel within which two places are the same place among the pixels.
const SAME_PHASE: f64 = 1.0 / 1024.0;
/// Bytes the layers of one picture may take while it is drawn into its texture.
const LAYER_BYTES: f64 = 256.0 * 1024.0 * 1024.0;

/// What a frame may keep, by the target it draws.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Limits {
    /// Bytes all textures may take together.
    pub bytes: usize,
    /// The most pixels across and down one texture may have.
    pub side: (f64, f64),
}

impl Limits {
    /// For a target of `width` by `height` pixels on a GPU whose textures have at most
    /// `largest` pixels to a side: a picture may be twice as wide and twice as high as the
    /// target, which a page half scrolled out is.
    pub fn of(width: u32, height: u32, largest: u32) -> Self {
        let target = width as usize * height as usize * PIXEL_BYTES;
        let side = |length: u32| f64::from((2 * length).min(largest));
        Self {
            bytes: (TARGETS * target).min(MOST_BYTES),
            side: (side(width), side(height)),
        }
    }
}

/// What a picture draws at one scale, when it can be kept.
#[derive(Debug, Clone, PartialEq)]
pub struct Fit {
    /// The whole pixels it may draw in, counted from the whole pixel before the one its origin
    /// lands in, wherever in that pixel it lands.
    pub bounds: Rect,
    pub drawn: u32,
    pub glyphs: u32,
    /// The paragraphs and images it draws, each as the surface held it.
    pub paragraphs: Vec<(u32, f64)>,
    pub images: Vec<(u32, ImageInfo)>,
}

/// What is known of a picture at the scale a frame last drew it again.
#[derive(Debug, Clone)]
pub struct Note {
    pub scale: f64,
    /// Why the picture is drawn command by command, when it is.
    pub fit: Result<Rc<Fit>, Left>,
}

/// Why a frame draws a picture command by command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Left {
    /// It is turned, flipped or stretched, or seen in perspective.
    Turned = 0,
    /// No earlier frame drew it at this size, or what it draws has changed, or the frame has
    /// made as many textures as one frame makes.
    New,
    /// It holds what only a frame draws: an effect over what is under it, a cut into it, a
    /// shader of the app's, something not drawn yet.
    Framed,
    /// It blends with what is under it, or draws nothing.
    Blended,
    /// It holds so little that a texture would save nothing.
    Plain,
    /// Its texture would be too large, or there is no room for it.
    Large,
}

impl Fit {
    /// What `list` tells of a picture recorded with its origin at a whole pixel, unless a
    /// texture of it would not look like it or would save nothing.
    pub fn of(
        list: &DrawList,
        drawn: u32,
        glyphs: u32,
        paragraphs: Vec<(u32, f64)>,
        images: Vec<(u32, ImageInfo)>,
    ) -> Result<Self, Left> {
        let ink = list.ink().ok_or(Left::Blended)?;
        if !list.stands_apart() {
            return Err(Left::Blended);
        }
        let finite = [ink.x0, ink.y0, ink.x1, ink.y1]
            .iter()
            .all(|edge| edge.abs() < 1e7);
        if !finite || list.layer_bytes() > LAYER_BYTES {
            return Err(Left::Large);
        }
        // One or two filled rectangles cost palettev less than a texture does. Any other shape
        // it flattens again each frame, and one with edges less than a pixel apart, such as
        // a hairline border, it rasters on the CPU over the bounds of the shape.
        let (mut shapes, mut work) = (0, false);
        for step in list.steps() {
            match step {
                Step::Draw(draw) => {
                    shapes += 1;
                    work |= draw.stroke.is_some() || !matches!(draw.shape, Shape::Rect(_));
                }
                Step::Text(_) | Step::Clip { .. } | Step::Layer(_) => work = true,
                Step::Unclip | Step::EndLayer | Step::Picture(_) => {}
            }
        }
        if !work && shapes < 3 {
            return Err(Left::Plain);
        }
        // The origin lands up to a pixel further, and a glyph is fitted to the rows there.
        let bounds = Rect::new(
            ink.x0.floor() - 1.0,
            ink.y0.floor() - 1.0,
            ink.x1.ceil() + 2.0,
            ink.y1.ceil() + 2.0,
        );
        Ok(Self {
            bounds,
            drawn,
            glyphs,
            paragraphs,
            images,
        })
    }

    pub fn bytes(&self) -> usize {
        self.bounds.width() as usize * self.bounds.height() as usize * PIXEL_BYTES
    }

    /// Whether a texture of the picture is within what a frame may keep.
    pub fn within(&self, limits: Limits) -> bool {
        self.bounds.width() <= limits.side.0
            && self.bounds.height() <= limits.side.1
            && self.bytes() <= limits.bytes / 2
    }
}

/// A texture kept of a picture.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Kept {
    pub scale: f64,
    /// Where in a pixel the picture's origin lay when the texture was made.
    pub phase: Vec2,
    /// The pixels the texture holds, counted from the whole pixel the origin lay in.
    pub bounds: Rect,
    bytes: usize,
    /// The frame that drew with it last.
    used: u64,
    /// Made in the frame that has not ended yet.
    fresh: bool,
}

/// Where a frame drew a picture.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Seen {
    frame: u64,
    pub scale: f64,
    /// Where its origin landed, in pixels of what it was drawn into.
    pub at: Vec2,
}

/// A texture a frame makes: the picture's draws, in pixels of the texture.
#[derive(Debug)]
pub struct Made {
    pub picture: u32,
    pub scale: f64,
    pub phase: Vec2,
    pub bounds: Rect,
    pub list: DrawList,
}

/// What a frame did with the pictures it drew, which the ledger takes when the frame is drawn.
#[derive(Debug, Default)]
pub struct Uses {
    /// Each picture a texture could stand for, with its scale and where its origin landed.
    pub seen: Vec<(u32, f64, Vec2)>,
    /// Pictures put in place from the texture kept of them.
    pub pasted: Vec<u32>,
    pub made: Vec<Made>,
    /// Of `pasted`, those put at the nearest whole pixel to where they lay.
    pub shifted: u32,
    /// Pixels of the textures put in place.
    pub pixels: f64,
    /// Records of the frame and its pictures that were read.
    pub records: usize,
    /// Bytes the textures may take together.
    pub bytes: usize,
    /// Pictures drawn command by command, by why (`Left`).
    pub left: [u32; 6],
}

impl Uses {
    /// Whether the frame draws the picture from a texture.
    pub fn names(&self, picture: u32) -> bool {
        self.pasted.contains(&picture) || self.made.iter().any(|made| made.picture == picture)
    }

    fn made_bytes(&self) -> usize {
        self.made
            .iter()
            .map(|made| made.bounds.width() as usize * made.bounds.height() as usize * PIXEL_BYTES)
            .sum()
    }
}

/// What a frame does with a picture a texture may stand for.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Choice {
    /// Draw its commands.
    Draw(Left),
    /// Put the texture kept of it at these pixels; `false` when they are the nearest whole
    /// pixels to where the picture lies.
    Paste(Rect, bool),
    /// Make its texture, with the origin this far into a pixel, and put it at these pixels.
    Make(Vec2, Rect),
}

/// Textures one frame makes at most. A page that shows for the first time has dozens of
/// pictures to keep, and making them all in its second frame holds the GPU for several
/// frames more: the rest are drawn as they were and made by the frames after.
const MADE_AT_ONCE: usize = 4;

/// The textures a surface keeps of pictures, by the picture's identity. An identity names one
/// content: a picture that changes gets another.
#[derive(Debug, Default)]
pub struct Ledger {
    kept: HashMap<u32, Kept>,
    seen: HashMap<u32, Seen>,
    frame: u64,
    bytes: usize,
    /// Bytes the textures may take, as the last frame told.
    most_bytes: usize,
    /// Pictures put in place, textures made, and pictures put half a pixel off, since the
    /// surface was opened.
    counts: [u64; 3],
    /// Of the last frame: pictures a texture could stand for, those an earlier frame drew at
    /// the same scale, those put in place, textures made, those put off their place, pixels
    /// put in place, records read, and the pictures drawn command by command for each reason
    /// of `Left`.
    last: [f64; 13],
    /// A frame being staged chose a texture, which therefore stays until the frame is drawn
    /// or another is staged.
    promised: Cell<bool>,
}

impl Ledger {
    /// What a frame being staged does with a picture that fits, drawn at `scale` with its
    /// origin landing at `at`. `uses` holds what the frame chose so far.
    pub fn choose(
        &self,
        picture: u32,
        fit: &Fit,
        scale: f64,
        at: Vec2,
        limits: Limits,
        uses: &Uses,
    ) -> Choice {
        // A picture is drawn the long way the first time, and while it grows or shrinks.
        let Some(before) = self.seen.get(&picture).filter(|seen| seen.scale == scale) else {
            return Choice::Draw(Left::New);
        };
        let base = Vec2::new(at.x.floor(), at.y.floor());
        let made = uses.made.iter().find(|made| made.picture == picture);
        let kept = match made {
            Some(made) => Some((made.scale, made.phase, made.bounds, 0)),
            None => self
                .kept
                .get(&picture)
                .map(|kept| (kept.scale, kept.phase, kept.bounds, kept.bytes)),
        };
        let kept = kept.filter(|kept| kept.0 == scale);
        let room = |freed: usize| {
            let count = self.kept.len() + uses.made.len();
            fit.within(limits)
                && (freed > 0 || count < MOST)
                && self.bytes + uses.made_bytes() + fit.bytes() <= limits.bytes + freed
        };
        let Some((_, phase, bounds, bytes)) = kept else {
            if !room(0) {
                return Choice::Draw(Left::Large);
            }
            if uses.made.len() >= MADE_AT_ONCE {
                return Choice::Draw(Left::New);
            }
            self.promised.set(true);
            return Choice::Make(at - base, fit.bounds + base);
        };
        self.promised.set(true);
        let offset = at - phase;
        let whole = Vec2::new(offset.x.round(), offset.y.round());
        let exact = (offset - whole).hypot() < SAME_PHASE;
        // The frame before drew it here too: it has come to rest between two pixels.
        let rests = !exact && before.at == at;
        let apart = made.is_none() && !uses.pasted.contains(&picture);
        if rests && apart && uses.made.len() < MADE_AT_ONCE && room(bytes) {
            return Choice::Make(at - base, fit.bounds + base);
        }
        Choice::Paste(bounds + whole, exact)
    }

    /// Takes what the frame about to be drawn chose. Returns the pictures whose texture
    /// another takes the place of: the frame draws with the new one only.
    pub fn begin(&mut self, uses: &Uses) -> Vec<u32> {
        let frame = self.frame;
        self.most_bytes = uses.bytes;
        let mut steady = 0;
        for &(picture, scale, at) in &uses.seen {
            let before = self.seen.insert(picture, Seen { frame, scale, at });
            if before.is_some_and(|seen| seen.scale == scale && seen.frame < frame) {
                steady += 1;
            }
        }
        for picture in &uses.pasted {
            if let Some(kept) = self.kept.get_mut(picture) {
                kept.used = frame;
            }
        }
        let mut replaced = Vec::new();
        for made in &uses.made {
            let bytes =
                made.bounds.width() as usize * made.bounds.height() as usize * PIXEL_BYTES;
            let kept = Kept {
                scale: made.scale,
                phase: made.phase,
                bounds: made.bounds,
                bytes,
                used: frame,
                fresh: true,
            };
            self.bytes += bytes;
            if let Some(before) = self.kept.insert(made.picture, kept) {
                self.bytes -= before.bytes;
                replaced.push(made.picture);
            }
        }
        self.counts[0] += uses.pasted.len() as u64;
        self.counts[1] += uses.made.len() as u64;
        self.counts[2] += u64::from(uses.shifted);
        let last = [
            uses.seen.len() as f64,
            f64::from(steady),
            uses.pasted.len() as f64,
            uses.made.len() as f64,
            f64::from(uses.shifted),
            uses.pixels,
            uses.records as f64,
        ];
        self.last[..7].copy_from_slice(&last);
        self.last[7..].copy_from_slice(&uses.left.map(f64::from));
        replaced
    }

    /// Ends a frame and returns the pictures whose texture goes: those no recent frame drew,
    /// those drawn longest ago while the textures take most of their bytes, and, unless the
    /// GPU received the frame, those made in it.
    pub fn end_frame(&mut self, drawn: bool) -> Vec<u32> {
        let ended = self.frame;
        self.frame += 1;
        let frame = self.frame;
        self.promised.set(false);
        let leaving = |_: &u32, kept: &mut Kept| {
            let leaves = (kept.fresh && !drawn) || kept.used + KEEP_FRAMES < frame;
            kept.fresh = false;
            leaves
        };
        let mut gone = Vec::new();
        for (picture, kept) in self.kept.extract_if(leaving) {
            self.bytes -= kept.bytes;
            gone.push(picture);
        }
        let full = (self.most_bytes as f64 * FULL) as usize;
        if self.bytes > full || self.kept.len() > MOST {
            let mut idle: Vec<_> = self
                .kept
                .iter()
                .filter(|(_, kept)| kept.used < ended)
                .map(|(picture, kept)| (kept.used, *picture))
                .collect();
            idle.sort_unstable_by_key(|&(used, picture)| (std::cmp::Reverse(used), picture));
            while self.bytes > full || self.kept.len() > MOST {
                let Some((_, picture)) = idle.pop() else {
                    break;
                };
                if let Some(kept) = self.kept.remove(&picture) {
                    self.bytes -= kept.bytes;
                    gone.push(picture);
                }
            }
        }
        self.seen.retain(|_, seen| seen.frame + SEEN_FRAMES >= frame);
        gone
    }

    /// Lets go of a picture the view released. Returns whether a texture was kept of it.
    pub fn forget(&mut self, picture: u32) -> bool {
        self.seen.remove(&picture);
        match self.kept.remove(&picture) {
            Some(kept) => {
                self.bytes -= kept.bytes;
                true
            }
            None => false,
        }
    }

    /// Lets go of every texture. A frame must not be under way, nor staged with a texture
    /// chosen (`promised`).
    pub fn clear(&mut self) {
        self.kept.clear();
        self.seen.clear();
        self.bytes = 0;
    }

    /// Whether a staged frame chose a texture since `release` was last called.
    pub fn promised(&self) -> bool {
        self.promised.get()
    }

    /// Before a frame is staged: the one staged before it, if any, is dropped.
    pub fn release(&self) {
        self.promised.set(false);
    }

    /// Whether an earlier frame drew the picture at this scale.
    pub fn drew(&self, picture: u32, scale: f64) -> bool {
        self.seen
            .get(&picture)
            .is_some_and(|seen| seen.scale == scale)
    }

    /// `[textures kept, their bytes]`, the three counts since the surface was opened, and the
    /// numbers of the last frame.
    pub fn stats(&self) -> [f64; 18] {
        let mut stats = [0.0; 18];
        stats[0] = self.kept.len() as f64;
        stats[1] = self.bytes as f64;
        for (slot, count) in stats[2..5].iter_mut().zip(self.counts) {
            *slot = count as f64;
        }
        stats[5..].copy_from_slice(&self.last);
        stats
    }
}

/// Takes the draws of one picture to see what they are, or to draw them into its texture.
/// Whatever only a planner can do marks the picture as one that is drawn command by command.
pub struct Probe {
    pub list: DrawList,
    pub refused: bool,
}

impl Probe {
    /// For a texture of `size` pixels, or for any pixels to find out which a picture covers.
    pub fn new(size: Option<(u32, u32)>) -> Self {
        Self {
            list: size.map_or_else(DrawList::default, |(width, height)| {
                DrawList::new(width, height)
            }),
            refused: false,
        }
    }
}

impl Sink for Probe {
    fn draw(&mut self, transform: Affine, shape: &Shape, style: &Style) {
        if style.blend.is_destructive() {
            self.refused = true;
            return;
        }
        self.list.draw(transform, shape, style);
    }

    fn blurred(&mut self, transform: Affine, shape: &BlurredShape, blend: BlendMode) {
        self.list.blurred(transform, shape, blend);
    }

    fn shadow(&mut self, transform: Affine, shadow: &Shadow) {
        self.list.shadow(transform, shadow);
    }

    fn push_clip(&mut self, transform: Affine, shape: &Shape, rule: FillRule, anti_alias: bool) {
        self.list.push_clip(transform, shape, rule, anti_alias);
    }

    fn push_outline_clip(
        &mut self,
        transform: Affine,
        shape: &Shape,
        rule: FillRule,
        anti_alias: bool,
    ) {
        self.list
            .push_outline_clip(transform, shape, rule, anti_alias);
    }

    fn pop_clip(&mut self) {
        self.list.pop_clip();
    }

    fn push_layer(
        &mut self,
        transform: Affine,
        clip: Option<&Shape>,
        blend: BlendMode,
        opacity: f32,
    ) {
        self.list.push_layer(transform, clip, blend, opacity);
    }

    fn push_blur(&mut self, transform: Affine, deviation: f64) {
        self.list.push_blur(transform, deviation);
    }

    fn push_filter(
        &mut self,
        transform: Affine,
        clip: Option<&Shape>,
        blend: BlendMode,
        opacity: f32,
        sigmas: (f64, f64),
    ) {
        self.list
            .push_filter(transform, clip, blend, opacity, sigmas);
    }

    fn pop_layer(&mut self) {
        self.list.pop_layer();
    }

    fn picture(&mut self, _picture: u32, _bounds: Rect) {
        // A picture's own pictures are drawn into its texture command by command.
        self.refused = true;
    }
}

impl Composer for Probe {
    fn glyphs(
        &mut self,
        transform: Affine,
        glyphs: &Glyphs<'_>,
        color: u32,
        stroke: Option<f64>,
    ) -> Result<(), String> {
        self.list.glyphs(transform, glyphs, color, stroke)
    }

    fn clear_target(&mut self, _color: u32) {
        self.refused = true;
    }

    fn difference(&mut self, _: Affine, _: &Shape, _: FillRule, _: bool) {
        self.refused = true;
    }

    fn filter_image(&mut self, _: ImageInfo, _: f32, _: &effect::ImageColors) -> u64 {
        self.refused = true;
        0
    }

    fn backdrop(&mut self, _: Backdrop) {
        self.refused = true;
    }

    fn resample(&mut self, _: Resample) {
        self.refused = true;
    }

    fn push_isolated(&mut self, _: Option<Rect>, _: Option<(f64, f64)>) {
        self.refused = true;
    }

    fn push_space(&mut self, _: Rect) {
        self.refused = true;
    }

    fn pop_isolated(&mut self, _: Composite) {
        self.refused = true;
    }

    fn generate(&mut self, _: Generator) -> Option<(u64, Affine)> {
        self.refused = true;
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMITS: Limits = Limits {
        bytes: 4000,
        side: (100.0, 100.0),
    };

    fn fit(width: f64, height: f64) -> Fit {
        Fit {
            bounds: Rect::new(-1.0, -1.0, width - 1.0, height - 1.0),
            drawn: 3,
            glyphs: 0,
            paragraphs: Vec::new(),
            images: Vec::new(),
        }
    }

    /// Stages and draws a frame that draws each picture at a place, as a surface does. Returns
    /// what the frame chose for each, and the pictures whose texture went when it ended.
    fn frame(
        ledger: &mut Ledger,
        pictures: &[(u32, &Fit, (f64, f64))],
        drawn: bool,
    ) -> (Vec<Choice>, Vec<u32>) {
        let mut uses = Uses {
            bytes: LIMITS.bytes,
            ..Uses::default()
        };
        let mut choices = Vec::new();
        for &(picture, fit, at) in pictures {
            let at = Vec2::new(at.0, at.1);
            uses.seen.push((picture, 1.0, at));
            let choice = ledger.choose(picture, fit, 1.0, at, LIMITS, &uses);
            match choice {
                Choice::Draw(_) => {}
                Choice::Paste(_, exact) => {
                    uses.pasted.push(picture);
                    uses.shifted += u32::from(!exact);
                }
                Choice::Make(phase, _) => uses.made.push(Made {
                    picture,
                    scale: 1.0,
                    phase,
                    bounds: fit.bounds,
                    list: DrawList::default(),
                }),
            }
            choices.push(choice);
        }
        let mut gone = ledger.begin(&uses);
        gone.extend(ledger.end_frame(drawn));
        (choices, gone)
    }

    #[test]
    fn a_frame_makes_a_few_textures_and_the_frames_after_it_the_rest() {
        let mut ledger = Ledger::default();
        let small = fit(10.0, 10.0);
        let pictures: Vec<_> = (0..6).map(|picture| (picture, &small, (0.0, 0.0))).collect();
        let kinds = |choices: Vec<Choice>| -> Vec<u8> {
            let kind = |choice: &Choice| match choice {
                Choice::Draw(Left::New) => 0,
                Choice::Make(..) => 1,
                Choice::Paste(..) => 2,
                Choice::Draw(_) => 3,
            };
            choices.iter().map(kind).collect()
        };
        assert_eq!(kinds(frame(&mut ledger, &pictures, true).0), [0; 6]);
        assert_eq!(kinds(frame(&mut ledger, &pictures, true).0), [1, 1, 1, 1, 0, 0]);
        assert_eq!(kinds(frame(&mut ledger, &pictures, true).0), [2, 2, 2, 2, 1, 1]);
        assert_eq!(kinds(frame(&mut ledger, &pictures, true).0), [2; 6]);
    }

    #[test]
    fn a_texture_is_for_what_costs_more_than_putting_it_in_place() {
        let of = |draw: &dyn Fn(&mut DrawList)| {
            let mut list = DrawList::default();
            draw(&mut list);
            Fit::of(&list, 1, 0, Vec::new(), Vec::new())
        };
        let rect = Shape::Rect(Rect::new(2.25, 3.0, 12.0, 9.5));
        let round = Shape::Path(kurbo::Shape::to_path(&kurbo::Circle::new((8.0, 8.0), 6.0), 0.1));
        let ink = Style::solid(0xff20_4060);
        let here = Affine::IDENTITY;
        assert_eq!(of(&|_| {}), Err(Left::Blended));
        assert_eq!(of(&|list| list.draw(here, &rect, &ink)), Err(Left::Plain));
        let three = of(&|list| (0..3).for_each(|_| list.draw(here, &rect, &ink)));
        // The pixels the smoothed edges of the shape reach, one before them and two after.
        assert_eq!(three.map(|fit| fit.bounds), Ok(Rect::new(0.0, 1.0, 15.0, 13.0)));
        // A shape of curves is flattened each time it is drawn, and a line each time it is
        // stroked.
        assert!(of(&|list| list.draw(here, &round, &ink)).is_ok());
        let mut line = Style::solid(0xff20_4060);
        line.stroke = Some(kurbo::Stroke::new(0.5));
        assert!(of(&|list| list.draw(here, &rect, &line)).is_ok());
        // What reads the pixels under it is another picture on other pixels.
        let mut mixed = Style::solid(0xff20_4060);
        mixed.blend = BlendMode::new(peniko::Mix::Multiply, peniko::Compose::SrcOver);
        let blended = of(&|list| (0..3).for_each(|_| list.draw(here, &rect, &mixed)));
        assert_eq!(blended, Err(Left::Blended));
    }

    #[test]
    fn a_picture_gets_a_texture_the_second_frame_that_draws_it() {
        let mut ledger = Ledger::default();
        let card = fit(10.0, 10.0);
        // Twice in its first frame is still the first time.
        let (choices, _) = frame(&mut ledger, &[(1, &card, (5.0, 7.0)), (1, &card, (5.0, 9.0))], true);
        assert_eq!(choices, [Choice::Draw(Left::New), Choice::Draw(Left::New)]);
        let (choices, _) = frame(&mut ledger, &[(1, &card, (5.0, 7.0)), (1, &card, (20.0, 9.0))], true);
        // The frame that makes the texture already draws every such picture with it.
        assert_eq!(
            choices,
            [
                Choice::Make(Vec2::ZERO, Rect::new(4.0, 6.0, 14.0, 16.0)),
                Choice::Paste(Rect::new(19.0, 8.0, 29.0, 18.0), true),
            ]
        );
        let (choices, _) = frame(&mut ledger, &[(1, &card, (-3.0, 40.0))], true);
        assert_eq!(choices, [Choice::Paste(Rect::new(-4.0, 39.0, 6.0, 49.0), true)]);
        assert_eq!(ledger.stats()[..5], [1.0, 500.0, 2.0, 1.0, 0.0]);
    }

    #[test]
    fn a_picture_between_two_pixels_is_put_at_the_nearest_and_made_again_where_it_rests() {
        let mut ledger = Ledger::default();
        let card = fit(10.0, 10.0);
        frame(&mut ledger, &[(1, &card, (0.0, 0.25))], true);
        let (choices, _) = frame(&mut ledger, &[(1, &card, (0.0, 0.25))], true);
        assert_eq!(
            choices,
            [Choice::Make(Vec2::new(0.0, 0.25), Rect::new(-1.0, -1.0, 9.0, 9.0))]
        );
        // The same place in a pixel, three pixels on.
        let (choices, _) = frame(&mut ledger, &[(1, &card, (0.0, 3.25))], true);
        assert_eq!(choices, [Choice::Paste(Rect::new(-1.0, 2.0, 9.0, 12.0), true)]);
        // Moving: 3.9 is nearer to the texture's 4.25 than to 3.25.
        let (choices, _) = frame(&mut ledger, &[(1, &card, (0.0, 3.9))], true);
        assert_eq!(choices, [Choice::Paste(Rect::new(-1.0, 3.0, 9.0, 13.0), false)]);
        let (choices, _) = frame(&mut ledger, &[(1, &card, (0.0, 4.6))], true);
        assert_eq!(choices, [Choice::Paste(Rect::new(-1.0, 3.0, 9.0, 13.0), false)]);
        // At rest there, and the texture of the place before goes.
        let (choices, gone) = frame(&mut ledger, &[(1, &card, (0.0, 4.6))], true);
        let phase = Vec2::new(0.0, 4.6 - 4.0);
        assert_eq!(choices, [Choice::Make(phase, Rect::new(-1.0, 3.0, 9.0, 13.0))]);
        assert_eq!(gone, [1]);
        let (choices, _) = frame(&mut ledger, &[(1, &card, (0.0, 4.6))], true);
        assert_eq!(choices, [Choice::Paste(Rect::new(-1.0, 3.0, 9.0, 13.0), true)]);
        assert_eq!(ledger.stats()[..5], [1.0, 500.0, 4.0, 2.0, 2.0]);
    }

    #[test]
    fn a_picture_that_grows_is_drawn_until_it_keeps_its_size() {
        let mut ledger = Ledger::default();
        let card = fit(10.0, 10.0);
        let draw = |ledger: &mut Ledger, scale: f64| {
            let mut uses = Uses {
                bytes: LIMITS.bytes,
                ..Uses::default()
            };
            uses.seen.push((1, scale, Vec2::ZERO));
            let choice = ledger.choose(1, &card, scale, Vec2::ZERO, LIMITS, &uses);
            if let Choice::Make(phase, _) = choice {
                uses.made.push(Made {
                    picture: 1,
                    scale,
                    phase,
                    bounds: card.bounds,
                    list: DrawList::default(),
                });
            }
            let gone = ledger.begin(&uses);
            ledger.end_frame(true);
            (choice, gone)
        };
        for scale in [1.0, 1.1, 1.2, 1.3] {
            assert_eq!(draw(&mut ledger, scale).0, Choice::Draw(Left::New));
        }
        assert!(matches!(draw(&mut ledger, 1.3).0, Choice::Make(..)));
        assert!(matches!(draw(&mut ledger, 1.3).0, Choice::Paste(..)));
        // Another size is drawn again, and its texture takes the place of the one before.
        assert_eq!(draw(&mut ledger, 2.0).0, Choice::Draw(Left::New));
        let (choice, gone) = draw(&mut ledger, 2.0);
        assert!(matches!(choice, Choice::Make(..)));
        assert_eq!(gone, [1]);
    }

    #[test]
    fn textures_stay_within_their_bytes_and_the_ones_drawn_longest_ago_make_room() {
        let mut ledger = Ledger::default();
        let (card, wide) = (fit(10.0, 20.0), fit(100.0, 10.0));
        // 5000 bytes are more than half of what all may take, and 101 pixels too many.
        assert!(!wide.within(LIMITS));
        assert!(!fit(101.0, 1.0).within(LIMITS));
        frame(&mut ledger, &[(9, &wide, (0.0, 0.0))], true);
        assert_eq!(
            frame(&mut ledger, &[(9, &wide, (0.0, 0.0))], true).0,
            [Choice::Draw(Left::Large)]
        );
        let all: Vec<_> = (1..=5).map(|picture| (picture, &card, (0.0, 0.0))).collect();
        frame(&mut ledger, &all, true);
        // Four of 1000 bytes fit in 4000, and three quarters of them are kept free of what
        // the frame did not draw: nothing, since it drew all four.
        let (choices, gone) = frame(&mut ledger, &all, true);
        assert_eq!(choices.iter().filter(|choice| matches!(choice, Choice::Make(..))).count(), 4);
        assert_eq!(choices[4], Choice::Draw(Left::Large));
        assert!(gone.is_empty());
        // A frame that draws only two of them lets the other two go, the older first.
        let (_, gone) = frame(&mut ledger, &all[2..4], true);
        assert_eq!(gone.len(), 1);
        assert_eq!(ledger.stats()[..2], [3.0, 3000.0]);
        let (choices, _) = frame(&mut ledger, &all[4..], true);
        assert!(matches!(choices[0], Choice::Make(..)));
    }

    #[test]
    fn a_texture_of_a_frame_the_gpu_never_got_is_not_kept_and_an_idle_one_goes() {
        let mut ledger = Ledger::default();
        let card = fit(10.0, 10.0);
        frame(&mut ledger, &[(1, &card, (0.0, 0.0))], true);
        let (choices, gone) = frame(&mut ledger, &[(1, &card, (0.0, 0.0))], false);
        assert!(matches!(choices[0], Choice::Make(..)));
        assert_eq!(gone, [1]);
        assert_eq!(ledger.stats()[..2], [0.0, 0.0]);
        let (choices, _) = frame(&mut ledger, &[(1, &card, (0.0, 0.0))], true);
        assert!(matches!(choices[0], Choice::Make(..)));
        // A frame that fails later leaves it.
        assert!(frame(&mut ledger, &[(1, &card, (0.0, 0.0))], false).1.is_empty());
        let mut gone = Vec::new();
        for _ in 0..=KEEP_FRAMES {
            gone.extend(frame(&mut ledger, &[], true).1);
        }
        assert_eq!(gone, [1]);
        // And it is new to the ledger again.
        assert_eq!(
            frame(&mut ledger, &[(1, &card, (0.0, 0.0))], true).0,
            [Choice::Draw(Left::New)]
        );
        assert!(!ledger.forget(1));
    }

    #[test]
    fn a_released_picture_takes_its_texture_with_it() {
        let mut ledger = Ledger::default();
        let card = fit(10.0, 10.0);
        frame(&mut ledger, &[(1, &card, (0.0, 0.0))], true);
        frame(&mut ledger, &[(1, &card, (0.0, 0.0))], true);
        assert!(ledger.forget(1));
        assert_eq!(ledger.stats()[..2], [0.0, 0.0]);
        ledger.clear();
        assert_eq!(
            frame(&mut ledger, &[(1, &card, (0.0, 0.0))], true).0,
            [Choice::Draw(Left::New)]
        );
    }
}
