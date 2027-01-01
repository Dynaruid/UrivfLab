// SPDX-License-Identifier: BSD-3-Clause
//! A wide blur of one shape, drawn at a fraction of its size.
//!
//! palettev blurs a layer by drawing it at the size of the target and halving it until the
//! Gaussian fits its shader. The shadow of an opening menu is a screen wide, and its deviation
//! grows from frame to frame: the two textures of its size were up to 2048 by 2752 pixels, made
//! anew for nearly every frame. Nothing finer than a fraction of the deviation is left of the
//! shape in the end, so the shape is drawn that much smaller to begin with and the result is
//! stretched over the target, as the Graphite renderer does (`shadowReduction`).

use kurbo::{Affine, Rect};

use crate::draws::REACH;
use crate::geometry::FillRule;
use crate::scene::Shape;

/// Pixels of the small picture a deviation takes at least. Stretching a Gaussian this wide
/// strays from it by less than a two-hundredth of the shape's coverage.
const DEVIATION: f64 = 4.0;
/// The sides of a small picture are multiples of this many of its pixels, so that the blur of a
/// shape that grows from frame to frame finds the textures of the frame before.
const SIDE: f64 = 32.0;
/// Pixels of the small picture a shape is across at least: a thinner one is not well told by
/// the coverage of so few.
const THINNEST: f64 = 4.0;

/// How the layer of a blurred shape is drawn small.
#[derive(Debug, Clone, PartialEq)]
pub struct Reduced {
    /// Pixels of the target to a pixel of the picture, along either axis.
    pub step: f64,
    /// The pixels of the target the picture covers, whole steps of them.
    pub area: Rect,
    /// The outline that keeps the blur, when it is the only thing a clip held. The picture
    /// fills the outline, which takes no mask of the clip.
    pub within: Option<Box<Outline>>,
}

/// A clip that is no upright rectangle, in pixels of the target.
#[derive(Debug, Clone, PartialEq)]
pub struct Outline {
    pub shape: Shape,
    pub rule: FillRule,
}

impl Reduced {
    /// How to draw the blur of a shape over `bounds`, or `None` where drawing it small gains
    /// nothing. `ink` is where the shape lies, `deviation` its Gaussian's along both axes, all
    /// in pixels of the target.
    pub fn new(ink: Rect, bounds: Rect, deviation: f64) -> Option<Self> {
        // Whole pixels, so that the pictures of a shape at rest and of one that moves by whole
        // pixels are drawn alike.
        let step = (deviation / DEVIATION).floor();
        if !(step >= 2.0 && step.is_finite()) || ink.width().min(ink.height()) < THINNEST * step {
            return None;
        }
        // The blur reads what of the shape is near enough to what it shows.
        let reach = deviation * REACH;
        let read = ink.intersect(bounds.inflate(reach, reach));
        let area = if read.is_zero_area() { bounds } else { bounds.union(read) };
        let (x, y) = ((area.x0 / step).floor() * step, (area.y0 / step).floor() * step);
        let side = |length: f64| (length / step / SIDE).ceil() * SIDE * step;
        Some(Self {
            step,
            area: Rect::new(x, y, x + side(area.x1 - x), y + side(area.y1 - y)),
            within: None,
        })
    }

    /// Pixels of the picture, across and down.
    pub fn size(&self) -> (u32, u32) {
        let pixels = |length: f64| (length / self.step).round() as u32;
        (pixels(self.area.width()), pixels(self.area.height()))
    }

    /// Maps the target to the picture.
    pub fn placed(&self) -> Affine {
        Affine::scale(1.0 / self.step) * Affine::translate(-self.area.origin().to_vec2())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wide_blur_is_drawn_at_four_pixels_a_deviation() {
        let ink = Rect::new(200.0, 300.0, 1000.0, 1100.0);
        let reduced = Reduced::new(ink, ink.inflate(300.0, 300.0), 100.0).unwrap();
        assert_eq!(reduced.step, 25.0);
        // 1400 pixels are 56 steps, which textures of 64 hold.
        assert_eq!(reduced.size(), (64, 64));
        assert_eq!(reduced.area, Rect::new(-100.0, 0.0, 1500.0, 1600.0));
        assert_eq!(reduced.placed() * ink.origin(), (12.0, 12.0).into());
    }

    #[test]
    fn a_growing_blur_keeps_the_size_of_its_picture() {
        let sizes: Vec<_> = (100..150)
            .map(|deviation| {
                let deviation = f64::from(deviation);
                let ink = Rect::new(100.0, 100.0, 900.0 + deviation, 700.0 + deviation);
                let bounds = ink.inflate(3.0 * deviation, 3.0 * deviation);
                Reduced::new(ink, bounds, deviation).unwrap().size()
            })
            .collect();
        assert!(sizes.iter().all(|&size| size == (64, 64) || size == (64, 32)), "{sizes:?}");
    }

    #[test]
    fn what_the_blur_shows_and_what_it_reads_are_both_in_the_picture() {
        // The shape lies left of what is shown, half of it too far to blur into it.
        let ink = Rect::new(0.0, 0.0, 400.0, 200.0);
        let bounds = Rect::new(420.0, 0.0, 460.0, 200.0);
        let reduced = Reduced::new(ink, bounds, 16.0).unwrap();
        assert_eq!(reduced.step, 4.0);
        assert_eq!(reduced.area.x0, 372.0);
        assert!(reduced.area.x1 >= 460.0 && reduced.area.y1 >= 200.0);
    }

    #[test]
    fn a_narrow_blur_and_one_of_a_thin_shape_are_drawn_whole() {
        let ink = Rect::new(0.0, 0.0, 400.0, 400.0);
        assert_eq!(Reduced::new(ink, ink, 7.9), None);
        assert_eq!(Reduced::new(ink, ink, f64::INFINITY), None);
        assert_eq!(Reduced::new(ink, ink, f64::NAN), None);
        assert!(Reduced::new(ink, ink, 8.0).is_some());
        let line = Rect::new(0.0, 0.0, 400.0, 7.0);
        assert_eq!(Reduced::new(line, line, 8.0), None);
    }
}
