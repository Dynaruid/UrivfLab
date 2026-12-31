// SPDX-License-Identifier: BSD-3-Clause
//! Where a frame puts the clips that are no upright rectangle while they move.
//!
//! palettev cuts a clip that is no box from a mask of its coverage, worked out on the CPU and
//! kept while frames ask for the same outline whole pixels away. A clip that moves by a part
//! of a pixel is another mask every frame: the continuous corners around a section 640 units
//! wide and 140 high, on a screen of two pixels a unit, are a third of a megabyte to work out
//! and to upload for each frame the section scrolls.
//!
//! So a clip that has moved is put a whole number of pixels from where the frame before put
//! it, at most half a pixel from where it lies, and its mask is the one the frame before
//! made. Where a frame finds a clip in the place the frame before found it, the clip is put
//! there exactly. The pictures a surface keeps as textures move the same way (`pictures.rs`),
//! so a clip and the pictures under it that came to rest together move together.
//!
//! palettev finds a mask again by the points of its outline, counted from the corner of the
//! mask to a 256th of a pixel. It flattens the path under the clip's transform with single
//! precision, so the points of a curve some hundred pixels from the origin fall on either
//! side of a 256th as the clip moves, and the mask of a clip that moved by whole pixels is
//! mostly not found. So the outline is flattened here, once for each place among the pixels,
//! into lines between points on a grid of a 128th of a pixel, and palettev is given those
//! lines moved by whole pixels: sums it works out exactly, which name the same mask.
//!
//! palettev also lets a mask go when a flush has gone by without a clip that took it, and a
//! frame is a flush for each of its scenes: with a bar that blurs what is under it, the scene
//! under the bar and the scene with the bar. A mask that only the first of them clips with is
//! then worked out again every frame, at rest too. So each scene of a frame asks once more
//! for the masks the scenes before it asked for (`again`), which costs a lookup: palettev
//! knows a clip asked for bit for bit as before without flattening it. That holds between
//! targets of one size, which the request names.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};

use std::rc::Rc;

use kurbo::{Affine, BezPath, PathEl, Point, Vec2};

use crate::geometry::FillRule;
use crate::scene::Shape;

/// Parts of a pixel within which two places are the same place among the pixels.
const SAME_PHASE: f64 = 1.0 / 1024.0;
/// Outlines a frame is remembered for. A frame with more of them puts the rest where they lie.
const MOST: usize = 256;

/// The largest distance from the origin, in pixels, at which a point on the grid moved by
/// whole pixels is still a sum single precision holds exactly.
const EXACT: f64 = 65536.0;
/// Parts of a pixel the grid of an outline has.
const GRID: f64 = 128.0;

/// Where a frame found a clip, where it put it, and its outline there.
#[derive(Debug)]
struct Placed<P> {
    at: Vec2,
    /// The whole pixels the outline is moved by, and where in a pixel its origin lies.
    base: Vec2,
    phase: Vec2,
    /// Put where it lay.
    exact: bool,
    outline: Rc<P>,
    rule: FillRule,
    /// The scene of its frame that clipped with it, and the size of that scene's target, when
    /// no other clip or layer was open around it: when palettev asked for nothing else to tell
    /// the mask by.
    alone: Option<(u32, (u32, u32))>,
}

/// The clips of the frame before and of the frame being drawn, by their outline. `P` is the
/// path a renderer keeps of an outline.
#[derive(Debug)]
pub struct Clips<P> {
    before: HashMap<u64, Vec<Placed<P>>>,
    now: HashMap<u64, Vec<Placed<P>>>,
    /// Clips put off their place since the surface was opened.
    shifted: u64,
    /// The scene of the frame being drawn.
    scene: u32,
}

impl<P> Default for Clips<P> {
    fn default() -> Self {
        Self {
            before: HashMap::new(),
            now: HashMap::new(),
            shifted: 0,
            scene: 0,
        }
    }
}

/// Where a clip is drawn among the others.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Around {
    /// The size of the target the scene draws.
    pub target: (u32, u32),
    /// No other clip that is a step, and no layer, is open around it.
    pub alone: bool,
}

impl<P> Clips<P> {
    /// How to clip to `shape`, which `transform` maps to pixels of what the frame draws into:
    /// the whole pixels to move by, and the outline to clip to there, which `path` makes of
    /// the lines of an outline the frame before did not have. `None` for a clip too far from
    /// the origin, which is clipped as it is.
    pub fn settle(
        &mut self,
        transform: Affine,
        shape: &Shape,
        rule: FillRule,
        around: Around,
        path: impl FnOnce(&BezPath) -> P,
    ) -> Option<(Vec2, Rc<P>)> {
        if !near(transform, shape) {
            return None;
        }
        let key = key(transform, shape, rule);
        let at = transform.translation();
        let (base, phase, exact, kept) = self.place(key, at);
        let outline = kept.unwrap_or_else(|| {
            let within = transform.with_translation(phase);
            Rc::new(path(&lines(within, shape)))
        });
        if self.now.len() < MOST || self.now.contains_key(&key) {
            let placed = Placed {
                at,
                base,
                phase,
                exact,
                outline: outline.clone(),
                rule,
                alone: around.alone.then_some((self.scene, around.target)),
            };
            self.now.entry(key).or_default().push(placed);
        }
        Some((base, outline))
    }

    /// Where the clip of an outline that lies at `at` is put: the whole pixels, the place in
    /// a pixel, whether that is where it lies, and the outline the frame before kept for that
    /// place in a pixel.
    fn place(&mut self, key: u64, at: Vec2) -> (Vec2, Vec2, bool, Option<Rc<P>>) {
        let before = self.before.get(&key).map_or(&[][..], Vec::as_slice);
        let base = Vec2::new(at.x.floor(), at.y.floor());
        let rests = before.iter().find(|placed| placed.at == at);
        if let Some(placed) = rests.filter(|placed| placed.exact) {
            return (placed.base, placed.phase, true, Some(placed.outline.clone()));
        }
        // Of the clips of this outline the frame before drew, the one that lay nearest is the
        // one that moved here. One that rests between two pixels is put where it lies.
        let far = |placed: &&Placed<P>| (placed.at - at).hypot2();
        let moved = before.iter().min_by(|a, b| far(a).total_cmp(&far(b)));
        let Some(placed) = moved.filter(|_| rests.is_none()) else {
            return (base, at - base, true, None);
        };
        let offset = at - (placed.base + placed.phase);
        let whole = Vec2::new(offset.x.round(), offset.y.round());
        let exact = (offset - whole).hypot() < SAME_PHASE;
        self.shifted += u64::from(!exact);
        let outline = Some(placed.outline.clone());
        (placed.base + whole, placed.phase, exact, outline)
    }

    /// The clips a scene that draws a target of this size asks for once more before it is
    /// flushed, each by the whole pixels to move by, its outline and its rule: those the
    /// scenes before it clipped with, in this frame or else in the frame before, on a target
    /// of the same size.
    pub fn again(&self, target: (u32, u32)) -> Vec<(Vec2, Rc<P>, FillRule)> {
        let scene = self.scene;
        let asked = |placed: &&Placed<P>| placed.alone.is_some_and(|(_, size)| size == target);
        let here = |placed: &&Placed<P>| placed.alone.is_some_and(|(by, _)| by == scene);
        let mut again = Vec::new();
        for clips in self.now.values() {
            // What this scene clipped with at the same place needs no asking.
            let drawn: Vec<_> = clips.iter().filter(here).collect();
            let same = |placed: &Placed<P>| {
                let same = |other: &&Placed<P>| {
                    other.base == placed.base && other.phase == placed.phase
                };
                drawn.iter().any(same)
            };
            again.extend(clips.iter().filter(asked).filter(|placed| !same(placed)));
        }
        // One of the frame before that this frame has not drawn yet may come in a later scene.
        for (key, before) in &self.before {
            if !self.now.contains_key(key) {
                again.extend(before.iter().filter(asked));
            }
        }
        again
            .iter()
            .map(|placed| (placed.base, placed.outline.clone(), placed.rule))
            .collect()
    }

    /// Ends a scene of the frame.
    pub fn end_scene(&mut self) {
        self.scene += 1;
    }

    /// Ends a frame: its clips are what the next frame's are put by.
    pub fn end_frame(&mut self) {
        self.before = std::mem::take(&mut self.now);
        self.scene = 0;
    }

    /// Clips put off their place since the surface was opened.
    pub fn shifted(&self) -> u64 {
        self.shifted
    }
}

/// The clip of an outline where it lies, for what is drawn once and kept: the whole pixels to
/// move by and the lines to clip to there, the same lines a frame that clips with the outline
/// at that place in a pixel gets. `None` for a clip too far from the origin.
pub fn still(transform: Affine, shape: &Shape) -> Option<(Vec2, BezPath)> {
    let at = transform.translation();
    let base = Vec2::new(at.x.floor(), at.y.floor());
    near(transform, shape).then(|| (base, lines(transform.with_translation(at - base), shape)))
}

/// Whether the pixels `transform` maps `shape` to are near enough to the origin for the grid
/// to hold their places exactly.
fn near(transform: Affine, shape: &Shape) -> bool {
    let reach = transform.transform_rect_bbox(match shape {
        Shape::Rect(rect) => *rect,
        Shape::Path(path) => kurbo::Shape::bounding_box(path),
    });
    let far = [reach.x0, reach.y0, reach.x1, reach.y1];
    far.iter().all(|edge| edge.abs() < EXACT)
}

/// The outline of `shape` under `transform` as lines between points on the grid, as fine as
/// palettev flattens the outline of a mask.
fn lines(transform: Affine, shape: &Shape) -> BezPath {
    let path = match shape {
        Shape::Rect(rect) => kurbo::Shape::to_path(rect, 0.1),
        Shape::Path(path) => path.clone(),
    };
    let on_grid = |point: Point| {
        Point::new((point.x * GRID).round() / GRID, (point.y * GRID).round() / GRID)
    };
    let mut lines = BezPath::new();
    kurbo::flatten(transform * path, 0.5 / GRID, |element| match element {
        PathEl::MoveTo(to) => lines.move_to(on_grid(to)),
        PathEl::LineTo(to) => lines.line_to(on_grid(to)),
        PathEl::ClosePath => lines.close_path(),
        PathEl::QuadTo(..) | PathEl::CurveTo(..) => {}
    });
    lines
}

/// Names an outline wherever it lies: the shape, how the transform turns and stretches it, and
/// the rule that fills it.
fn key(transform: Affine, shape: &Shape, rule: FillRule) -> u64 {
    let mut hasher = DefaultHasher::new();
    let [a, b, c, d, _, _] = transform.as_coeffs();
    for value in [a, b, c, d] {
        value.to_bits().hash(&mut hasher);
    }
    matches!(rule, FillRule::EvenOdd).hash(&mut hasher);
    let mut point = |point: &Point| {
        point.x.to_bits().hash(&mut hasher);
        point.y.to_bits().hash(&mut hasher);
    };
    match shape {
        Shape::Rect(rect) => {
            point(&Point::new(rect.x0, rect.y0));
            point(&Point::new(rect.x1, rect.y1));
        }
        Shape::Path(path) => {
            for element in path.elements() {
                // The count of points tells the elements apart, but for a line and a move.
                match element {
                    PathEl::MoveTo(to) => {
                        point(&Point::new(f64::NAN, 0.0));
                        point(to);
                    }
                    PathEl::LineTo(to) => point(to),
                    PathEl::QuadTo(by, to) => {
                        point(&Point::new(f64::NAN, 1.0));
                        point(by);
                        point(to);
                    }
                    PathEl::CurveTo(from, by, to) => {
                        point(&Point::new(f64::NAN, 2.0));
                        point(from);
                        point(by);
                        point(to);
                    }
                    PathEl::ClosePath => point(&Point::new(f64::NAN, 3.0)),
                }
            }
        }
    }
    hasher.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SQUARE: Shape = Shape::Rect(kurbo::Rect::new(0.0, 0.0, 4.0, 2.0));
    const ALONE: Around = Around {
        target: (100, 50),
        alone: true,
    };

    /// Draws a frame of squares at these places, and of rounds where the place is `true`.
    /// Returns where each was put, and whether its outline was made in this frame.
    fn frame(clips: &mut Clips<u32>, places: &[(bool, (f64, f64))]) -> Vec<((f64, f64), bool)> {
        let round = Shape::Path(kurbo::Shape::to_path(&kurbo::Circle::new((8.0, 8.0), 6.0), 0.1));
        let put = places
            .iter()
            .map(|&(rounded, at)| {
                let shape = if rounded { &round } else { &SQUARE };
                let mut made = false;
                let (base, outline) = clips
                    .settle(Affine::translate(at), shape, FillRule::NonZero, ALONE, |lines| {
                        made = true;
                        // Where in a pixel the outline starts, in 128ths.
                        let PathEl::MoveTo(start) = lines.elements()[0] else {
                            panic!("an outline starts with a move");
                        };
                        (start.y.rem_euclid(1.0) * GRID) as u32
                    })
                    .unwrap();
                let phase = f64::from(*outline) / GRID;
                ((base.x, base.y + phase), made)
            })
            .collect();
        clips.end_frame();
        put
    }

    #[test]
    fn what_is_kept_is_cut_by_the_lines_a_frame_clips_with_at_that_place_in_a_pixel() {
        let round = Shape::Path(kurbo::Shape::to_path(&kurbo::Circle::new((8.0, 8.0), 6.0), 0.1));
        let turned = Affine::scale_non_uniform(2.0, 1.5);
        let mut clips = Clips::default();
        let mut drawn = None;
        // A frame clips with it on the screen, a texture whole pixels from there.
        let screen = turned.then_translate((40.25, 300.625).into());
        let keep = |lines: &BezPath| drawn = Some(lines.clone());
        let (base, _) = clips.settle(screen, &round, FillRule::NonZero, ALONE, keep).unwrap();
        let (kept, lines) = still(turned.then_translate((3.25, 7.625).into()), &round).unwrap();
        assert_eq!((base, kept), (Vec2::new(40.0, 300.0), Vec2::new(3.0, 7.0)));
        assert_eq!(Some(lines), drawn);
        assert_eq!(still(Affine::translate((1e6, 0.0)), &round), None);
    }

    #[test]
    fn a_clip_that_moves_is_put_whole_pixels_from_where_it_was_and_exactly_where_it_rests() {
        let mut clips = Clips::default();
        let square = |y: f64| [(false, (10.0, y))];
        assert_eq!(frame(&mut clips, &square(20.25)), [((10.0, 20.25), true)]);
        // Whole pixels away is the same outline where it lies.
        assert_eq!(frame(&mut clips, &square(23.25)), [((10.0, 23.25), false)]);
        assert_eq!(clips.shifted(), 0);
        // A part of a pixel on, it is put at the nearest place the outline fits.
        assert_eq!(frame(&mut clips, &square(23.875)), [((10.0, 24.25), false)]);
        assert_eq!(frame(&mut clips, &square(24.625)), [((10.0, 24.25), false)]);
        assert_eq!(frame(&mut clips, &square(24.875)), [((10.0, 25.25), false)]);
        assert_eq!(clips.shifted(), 3);
        // At rest it lies where it lies, with another outline, and stays.
        assert_eq!(frame(&mut clips, &square(24.875)), [((10.0, 24.875), true)]);
        assert_eq!(frame(&mut clips, &square(24.875)), [((10.0, 24.875), false)]);
        assert_eq!(frame(&mut clips, &square(30.875)), [((10.0, 30.875), false)]);
        assert_eq!(clips.shifted(), 3);
    }

    #[test]
    fn clips_of_one_outline_are_each_put_by_the_one_that_lay_nearest() {
        let mut clips = Clips::default();
        let first = [(false, (0.0, 0.0)), (false, (0.0, 100.5)), (true, (0.0, 50.75))];
        let put: Vec<_> = frame(&mut clips, &first).into_iter().map(|(at, _)| at).collect();
        assert_eq!(put, [(0.0, 0.0), (0.0, 100.5), (0.0, 50.75)]);
        // All move by 0.25: each stays with the outline of its own place.
        let moved = [(false, (0.0, 0.25)), (false, (0.0, 100.75)), (true, (0.0, 51.0))];
        assert_eq!(
            frame(&mut clips, &moved),
            [((0.0, 0.0), false), ((0.0, 100.5), false), ((0.0, 50.75), false)]
        );
        // The one that rests there lies where it lies, and so does an outline the frame before
        // did not draw.
        assert_eq!(frame(&mut clips, &[(false, (0.0, 0.25))]), [((0.0, 0.25), true)]);
        assert_eq!(frame(&mut clips, &[(true, (0.0, 0.5))]), [((0.0, 0.5), true)]);
    }

    #[test]
    fn an_outline_is_lines_on_the_grid_that_whole_pixels_move_exactly() {
        let circle = kurbo::Circle::new((80.0, 80.0), 60.3);
        let round = Shape::Path(kurbo::Shape::to_path(&circle, 0.01));
        let outline = lines(Affine::translate((0.3, 0.7)) * Affine::scale(2.0), &round);
        let mut points = 0;
        for element in outline.elements() {
            let (PathEl::MoveTo(to) | PathEl::LineTo(to)) = element else {
                assert_eq!(*element, PathEl::ClosePath);
                continue;
            };
            points += 1;
            for value in [to.x, to.y] {
                assert_eq!((value * GRID).fract(), 0.0);
                // Moved by whole pixels in single precision, and back: the same point.
                let moved = value as f32 + 40_000.0;
                assert_eq!(f64::from(moved) - 40_000.0, value);
            }
        }
        // Fine enough for a 256th of a pixel: more than a hundred lines around.
        assert!(points > 100, "{points}");
        let far = Affine::translate((70_000.0, 0.0));
        let mut clips = Clips::<()>::default();
        assert!(clips.settle(far, &round, FillRule::NonZero, ALONE, |_| ()).is_none());
    }

    #[test]
    fn each_scene_asks_again_for_what_the_scenes_before_it_clipped_with() {
        let mut clips = Clips::<()>::default();
        let clip = |clips: &mut Clips<()>, y: f64, around: Around| {
            let here = Affine::translate((0.0, y));
            clips.settle(here, &SQUARE, FillRule::EvenOdd, around, |_| ());
        };
        let places = |clips: &Clips<()>, target| -> Vec<f64> {
            let mut places: Vec<_> = clips.again(target).iter().map(|ask| ask.0.y).collect();
            places.sort_by(f64::total_cmp);
            places
        };
        let small = Around {
            target: (10, 10),
            alone: true,
        };
        let inside = Around {
            alone: false,
            ..ALONE
        };
        // The scene that clips has nothing to ask for; the next one asks for its clips, but
        // not for one palettev told by more than the clip, nor on a target of another size.
        clip(&mut clips, 5.0, ALONE);
        clip(&mut clips, 9.0, inside);
        clip(&mut clips, 20.0, small);
        assert_eq!(places(&clips, ALONE.target), [0.0; 0]);
        clips.end_scene();
        assert_eq!(places(&clips, ALONE.target), [5.0]);
        assert_eq!(places(&clips, small.target), [20.0]);
        assert_eq!(clips.again(ALONE.target)[0].2, FillRule::EvenOdd);
        // One it clips with itself at the same place it does not ask for twice.
        clip(&mut clips, 5.0, ALONE);
        assert_eq!(places(&clips, ALONE.target), [0.0; 0]);
        clips.end_scene();
        clips.end_frame();
        // The first scene of the next frame asks where the frame before clipped, until the
        // frame clips with the outline itself.
        assert_eq!(places(&clips, ALONE.target), [5.0, 5.0]);
        clip(&mut clips, 8.0, ALONE);
        assert_eq!(places(&clips, ALONE.target), [0.0; 0]);
        clips.end_scene();
        assert_eq!(places(&clips, ALONE.target), [8.0]);
        clips.end_frame();
        clips.end_frame();
        assert_eq!(places(&clips, ALONE.target), [0.0; 0]);
    }

    #[test]
    fn an_outline_is_told_by_its_shape_its_turn_and_its_rule() {
        let path = Shape::Path(kurbo::Shape::to_path(&kurbo::Rect::new(0.0, 0.0, 4.0, 2.0), 0.1));
        let here = Affine::translate((3.0, 4.5));
        let same = key(here, &SQUARE, FillRule::NonZero);
        assert_eq!(same, key(Affine::translate((-8.25, 0.0)), &SQUARE, FillRule::NonZero));
        assert_ne!(same, key(here, &SQUARE, FillRule::EvenOdd));
        assert_ne!(same, key(here * Affine::scale(2.0), &SQUARE, FillRule::NonZero));
        assert_ne!(same, key(here, &path, FillRule::NonZero));
    }
}
