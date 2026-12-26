// SPDX-License-Identifier: BSD-3-Clause
//! What one scene pass draws, recorded while a frame is staged.
//!
//! femtovg keeps every draw on its canvas until the canvas is flushed, and nothing takes one
//! back. A frame may still be refused or discarded after it is staged, so its draws are kept
//! here and reach the canvas only when the frame is presented (`passes.rs`).
//!
//! The renderer fills and strokes shapes with one color so far, clipped to rectangles of whole
//! pixels, as the frame of a view smaller than its backing is. A list asked for more notes what
//! it was, and a frame with such a note is refused before the GPU receives any of it.

use kurbo::{Affine, Rect, Stroke};
use peniko::BlendMode;

use crate::geometry::FillRule;
use crate::scene::{Shape, Sink, SinkBrush, Style};
use crate::shadow::BlurredShape;

/// A shape filled or stroked with one color, source-over.
#[derive(Debug, Clone, PartialEq)]
pub struct Draw {
    pub transform: Affine,
    pub shape: Shape,
    /// Non-premultiplied ARGB.
    pub color: u32,
    /// `None` fills. Only a transform that keeps the stroke's outline a stroke carries one.
    pub stroke: Option<Stroke>,
    pub rule: FillRule,
    pub anti_alias: bool,
    /// The whole pixels of the target the draw is kept to; `None` for all of them.
    pub clip: Option<Rect>,
}

#[derive(Debug, Clone, Default)]
pub struct DrawList {
    draws: Vec<Draw>,
    /// What each open clip leaves of the target, innermost last. A refused clip leaves what the
    /// one around it does.
    clips: Vec<Option<Rect>>,
    refused: Vec<&'static str>,
}

impl DrawList {
    pub fn draws(&self) -> &[Draw] {
        &self.draws
    }

    /// What the renderer cannot draw of this list yet, each named once.
    pub fn refused(&self) -> &[&'static str] {
        &self.refused
    }

    pub fn glyphs(&mut self) {
        self.refuse("text");
    }

    fn refuse(&mut self, reason: &'static str) {
        if !self.refused.contains(&reason) {
            self.refused.push(reason);
        }
    }
}

/// Whether lengths grow alike in every direction. femtovg gives a stroke one width on the
/// target, the mean of the transform's two scales, so only then is the width right all along.
fn scales_evenly(transform: Affine) -> bool {
    let [a, b, c, d, _, _] = transform.as_coeffs();
    let (x, y) = (a * a + b * b, c * c + d * d);
    let slack = 1e-4 * x.max(y);
    (x - y).abs() <= slack && (a * c + b * d).abs() <= slack
}

/// The part of the target `shape` covers, if that is a rectangle of whole pixels.
fn whole_pixels(transform: Affine, shape: &Shape) -> Option<Rect> {
    let Shape::Rect(rect) = shape else {
        return None;
    };
    let [a, b, c, d, _, _] = transform.as_coeffs();
    let upright = (b == 0.0 && c == 0.0) || (a == 0.0 && d == 0.0);
    let area = transform.transform_rect_bbox(*rect);
    let edges = [area.x0, area.y0, area.x1, area.y1];
    (upright && edges.iter().all(|edge| edge.fract() == 0.0)).then_some(area)
}

impl Sink for DrawList {
    fn draw(&mut self, transform: Affine, shape: &Shape, style: &Style) {
        let clip = self.clips.last().copied().flatten();
        if clip.is_some_and(|clip| clip.is_zero_area()) {
            return;
        }
        let color = match &style.brush {
            SinkBrush::Solid(color) => *color,
            SinkBrush::Gradient(_) => return self.refuse("gradient"),
            SinkBrush::Texture { .. } => return self.refuse("image or effect texture"),
        };
        if style.blend != BlendMode::default() {
            return self.refuse("blend mode");
        }
        let mut draw = Draw {
            transform,
            shape: shape.clone(),
            color,
            stroke: style.stroke.clone(),
            rule: style.rule,
            anti_alias: style.anti_alias,
            clip,
        };
        if let Some(stroke) = draw.stroke.take_if(|_| !scales_evenly(transform)) {
            draw.shape = Shape::Path(shape.stroked(&stroke, transform));
            draw.rule = FillRule::NonZero;
        }
        self.draws.push(draw);
    }

    fn blurred(&mut self, _transform: Affine, _shape: &BlurredShape, _blend: BlendMode) {
        self.refuse("shadow or blurred shape");
    }

    fn push_clip(&mut self, transform: Affine, shape: &Shape, _rule: FillRule, _aa: bool) {
        let outer = self.clips.last().copied().flatten();
        let area = whole_pixels(transform, shape);
        if area.is_none() {
            self.refuse("clip");
        }
        self.clips.push(match (outer, area) {
            (Some(outer), Some(area)) => Some(outer.intersect(area)),
            (outer, area) => area.or(outer),
        });
    }

    fn pop_clip(&mut self) {
        self.clips.pop();
    }

    fn push_layer(
        &mut self,
        _transform: Affine,
        _clip: Option<&Shape>,
        _blend: BlendMode,
        _opacity: f32,
    ) {
        self.refuse("layer");
    }

    fn push_blur(&mut self, _transform: Affine, _deviation: f64) {
        self.refuse("layer blur");
    }

    fn push_filter(
        &mut self,
        _transform: Affine,
        _clip: Option<&Shape>,
        _blend: BlendMode,
        _opacity: f32,
        _sigmas: (f64, f64),
    ) {
        self.refuse("layer blur");
    }

    fn pop_layer(&mut self) {}
}

#[cfg(test)]
mod tests {
    use super::*;
    use kurbo::Shape as _;
    use peniko::{Compose, Mix};

    const SQUARE: Shape = Shape::Rect(Rect::new(0.0, 0.0, 10.0, 10.0));

    fn stroked(transform: Affine) -> Draw {
        let mut style = Style::solid(0xff00_0000);
        style.stroke = Some(Stroke::new(2.0));
        let mut list = DrawList::default();
        list.draw(transform, &SQUARE, &style);
        assert!(list.refused().is_empty());
        list.draws()[0].clone()
    }

    #[test]
    fn strokes_stay_strokes_while_every_direction_scales_alike() {
        for transform in [
            Affine::IDENTITY,
            Affine::rotate(0.7) * Affine::scale(3.0),
            // A mirrored axis keeps lengths.
            Affine::translate((5.0, 1.0)) * Affine::scale_non_uniform(-2.0, 2.0),
        ] {
            assert_eq!(stroked(transform).stroke.map(|stroke| stroke.width), Some(2.0));
        }
    }

    #[test]
    fn strokes_a_transform_stretches_are_filled_as_their_outline() {
        for transform in [Affine::scale_non_uniform(4.0, 1.0), Affine::skew(0.5, 0.0)] {
            let draw = stroked(transform);
            assert_eq!(draw.stroke, None);
            assert_eq!(draw.rule, FillRule::NonZero);
            let Shape::Path(outline) = draw.shape else {
                panic!("the outline is a path");
            };
            // One unit on either side of the square, before the transform stretches it.
            let bounds = outline.bounding_box();
            assert!((bounds.x0 + 1.0).abs() < 1e-6 && (bounds.y1 - 11.0).abs() < 1e-6);
        }
    }

    #[test]
    fn rectangles_of_whole_pixels_clip_the_draws_inside_them() {
        let mut list = DrawList::default();
        let red = Style::solid(0xffff_0000);
        let push = |list: &mut DrawList, transform, rect| {
            list.push_clip(transform, &Shape::Rect(rect), FillRule::NonZero, true);
        };
        push(&mut list, Affine::scale(2.0), Rect::new(1.5, 0.0, 6.0, 4.0));
        list.draw(Affine::IDENTITY, &SQUARE, &red);
        // A quarter turn keeps the edges on the pixels.
        push(
            &mut list,
            Affine::new([0.0, 1.0, -1.0, 0.0, 10.0, 0.0]),
            Rect::new(0.0, 0.0, 5.0, 5.0),
        );
        list.draw(Affine::IDENTITY, &SQUARE, &red);
        // Nothing is left inside a clip beside the one around it.
        push(&mut list, Affine::IDENTITY, Rect::new(20.0, 0.0, 30.0, 5.0));
        list.draw(Affine::IDENTITY, &SQUARE, &red);
        for _ in 0..3 {
            list.pop_clip();
        }
        list.draw(Affine::IDENTITY, &SQUARE, &red);
        let clips: Vec<_> = list.draws().iter().map(|draw| draw.clip).collect();
        assert_eq!(
            clips,
            [
                Some(Rect::new(3.0, 0.0, 12.0, 8.0)),
                Some(Rect::new(5.0, 0.0, 10.0, 5.0)),
                None
            ]
        );
        assert!(list.refused().is_empty());

        for (transform, shape) in [
            (Affine::translate((0.5, 0.0)), SQUARE),
            (Affine::IDENTITY, Shape::Path(kurbo::Circle::new((5.0, 5.0), 5.0).to_path(0.1))),
        ] {
            let mut list = DrawList::default();
            list.push_clip(transform, &shape, FillRule::NonZero, true);
            assert_eq!(list.refused(), ["clip"]);
        }
    }

    #[test]
    fn what_is_not_drawn_yet_is_named_once_and_never_recorded() {
        let mut list = DrawList::default();
        list.draw(Affine::IDENTITY, &SQUARE, &Style::solid(0x80ff_0000));
        let mut added = Style::solid(0xffff_ffff);
        added.blend = BlendMode::new(Mix::Normal, Compose::Plus);
        for _ in 0..2 {
            list.draw(Affine::IDENTITY, &SQUARE, &added);
            list.push_clip(Affine::rotate(0.1), &SQUARE, FillRule::NonZero, true);
            list.pop_clip();
            list.glyphs();
        }
        assert_eq!(list.draws().len(), 1);
        assert_eq!(list.refused(), ["blend mode", "clip", "text"]);
    }
}
