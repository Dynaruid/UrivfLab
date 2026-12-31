// SPDX-License-Identifier: BSD-3-Clause
//! `drawShadow` as CanvasKit's Ganesh backend draws it for rectangles, circles and rounded
//! rectangles with one circular radius.
//!
//! The replay asks for a directional light at (0, -1, 1) with radius 800/600 and Flutter's
//! tonal colors (`DlSkCanvasDispatcher::DrawShadow`). Ganesh then draws an ambient and a spot
//! rounded rectangle whose coverage falls off by `exp(-4x²)` over a blur width from their outer
//! edge (`GrSurfaceDrawContext::drawFastShadow`, `ShadowRRectOp`). That is a function of the
//! distance to the edge, as palettev's box gradient is, and not a Gaussian blur: a small shape
//! under a wide falloff keeps more of its color. So a shadow is two box gradients over one
//! another. A caster of another shape is blurred, by the Gaussian closest to the falloff: it
//! keeps the 10%, 50% and 90% coverage points within a hundredth of the blur width.

use kurbo::{Affine, Rect, Vec2};

use crate::geometry::{RoundedRect, Simple};

/// Where the falloff reaches half coverage, inward from the outer edge, per blur width.
const HALF_COVERAGE: f64 = 0.5945;
/// The Gaussian deviation with the same 10%-90% width, per blur width.
const DEVIATION: f64 = 0.228;
const LIGHT_RADIUS: f64 = 800.0 / 600.0;

/// The falloff as two straight ramps: depth from the outer edge per blur width, and the
/// coverage reached there. They stay within 0.02 of it, a step and a quarter of 255 for the
/// darkest shadow. A third ramp would gain a tenth of a step.
const RAMPS: [(f64, f64); 3] = [(0.0474, 0.0), (0.3582, 0.1582), (0.8981, 0.9624)];

/// One shadow of a caster, in the shadow command's local units: a rounded rectangle whose
/// coverage grows from nothing at its edge to all of it `blur` further in.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Shadow {
    pub outer: RoundedRect,
    pub blur: f64,
    /// Non-premultiplied ARGB.
    pub color: u32,
}

/// A rounded rectangle whose edge is a straight ramp `feather` wide, half of it on either side.
/// Only the distance to the edge counts, so one shrunk past its middle or its corners keeps
/// negative sides and a negative radius.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ramp {
    pub rect: Rect,
    pub radius: f64,
    pub feather: f64,
    /// Non-premultiplied RGB, whose alpha is not read.
    pub color: u32,
    /// Inside the ramp. It is nothing outside.
    pub alpha: f32,
}

impl Shadow {
    /// The ramps to draw over one another, source-over.
    pub fn ramps(&self) -> [Ramp; 2] {
        let full = f64::from(self.color >> 24) / 255.0;
        std::array::from_fn(|at| {
            let ((from, below), (to, above)) = (RAMPS[at], RAMPS[at + 1]);
            let depth = 0.5 * (from + to) * self.blur;
            Ramp {
                rect: self.outer.rect.inset(-depth),
                radius: self.outer.radii[0].0 - depth,
                feather: (to - from) * self.blur,
                color: self.color,
                // What this ramp adds to the one under it.
                alpha: (1.0 - (1.0 - full * above) / (1.0 - full * below)) as f32,
            }
        })
    }

    /// The Gaussian blur closest to the falloff, for a caster that is no rounded rectangle.
    pub fn blurred(&self) -> BlurredShape {
        let inset = HALF_COVERAGE * self.blur;
        BlurredShape {
            rect: self.outer.rect.inset(-inset).abs(),
            radius: (self.outer.radii[0].0 - inset).max(0.0),
            deviation: DEVIATION * self.blur,
            color: self.color,
        }
    }
}

/// One blurred rounded rectangle to fill, in the shadow command's local units.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BlurredShape {
    pub rect: Rect,
    pub radius: f64,
    pub deviation: f64,
    /// Non-premultiplied ARGB.
    pub color: u32,
}

/// `SkShadowUtils::ComputeTonalColors` for the ambient and spot colors Flutter asks for.
pub fn tonal_colors(color: u32) -> (u32, u32) {
    let [alpha, r, g, b] = color.to_be_bytes();
    let alpha = f32::from(alpha);
    // CanvasKit rounds `Color4f` channels to bytes before computing tonal colors.
    let ambient_alpha = (0.039_f32 * alpha).trunc() as u32;
    let spot_alpha = (0.25 * alpha).trunc();
    let ambient = ambient_alpha << 24;

    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let luminance = 0.5 * (f32::from(max) + f32::from(min)) / 255.0;
    let original_alpha = spot_alpha / 255.0;
    let alpha_adjust =
        (2.6 + (-2.666_67 + 1.066_67 * original_alpha) * original_alpha) * original_alpha;
    let color_alpha = (3.544_762 + (-4.891_428 + 2.346_6 * luminance) * luminance) * luminance;
    let color_alpha = (alpha_adjust * color_alpha).clamp(0.0, 1.0);
    let greyscale_alpha = (original_alpha * (1.0 - 0.4 * luminance)).clamp(0.0, 1.0);
    let color_scale = color_alpha * (1.0 - greyscale_alpha);
    let tonal_alpha = color_scale + greyscale_alpha;
    let unpremul = if tonal_alpha > 0.0 {
        color_scale / tonal_alpha
    } else {
        0.0
    };
    let channel = |value: u8| (unpremul * f32::from(value)) as u32 & 0xff;
    let spot = ((tonal_alpha * 255.999) as u32 & 0xff) << 24
        | channel(r) << 16
        | channel(g) << 8
        | channel(b);
    (ambient, spot)
}

/// The shape of the shadow caster when Ganesh draws it analytically: a rectangle, a circle,
/// or a rounded rectangle whose corners share one circular radius.
pub fn caster(shape: Simple) -> Option<RoundedRect> {
    match shape {
        Simple::Rect(rect) => Some(RoundedRect::uniform(rect, 0.0)),
        Simple::Oval(rect) => {
            let rect = rect.abs();
            ((rect.width() - rect.height()).abs() <= 1e-6 * rect.width().max(1.0)
                && rect.width() > 0.0)
                .then(|| RoundedRect::uniform(rect, rect.width() / 2.0))
        }
        Simple::Rounded(rounded) => rounded
            .simple_radius()
            .filter(|&radius| radius > 1.0 / 4096.0)
            .map(|_| rounded),
    }
}

/// The ambient and spot shapes for a caster of `height` device pixels under `transform`.
pub fn shadows(
    caster: RoundedRect,
    transform: Affine,
    color: u32,
    height: f64,
) -> Vec<Shadow> {
    let mut shapes = Vec::with_capacity(2);
    if !(height > 0.0) || caster.rect.is_zero_area() {
        return shapes;
    }
    let scale = transform.spectral_norm();
    if !(scale > 0.0) || !scale.is_finite() {
        return shapes;
    }
    let to_local = 1.0 / scale;
    let radius = caster.radii[0].0;
    let (ambient, spot) = tonal_colors(color);

    let mut push = |outer: RoundedRect, blur: f64, color: u32| {
        if color >> 24 == 0 || !(blur > 0.0) {
            return;
        }
        shapes.push(Shadow {
            outer,
            blur: blur * to_local,
            color,
        });
    };

    // Ambient: `AmbientBlurRadius` and `AmbientRecipAlpha`.
    let inset_width = (height / 2.0).min(150.0);
    let ambient_blur = inset_width * (1.0 + (height / 128.0).max(0.0));
    let outset = inset_width * to_local;
    push(
        RoundedRect::uniform(caster.rect.inflate(outset, outset), radius + outset),
        ambient_blur,
        ambient,
    );

    // Spot: `GetDirectionalParams` with the light at (0, -1, 1).
    let spot_blur = LIGHT_RADIUS * height;
    let device_offset = Vec2::new(0.0, height);
    let linear = Affine::new({
        let [a, b, c, d, _, _] = transform.as_coeffs();
        [a, b, c, d, 0.0, 0.0]
    });
    if linear.determinant() != 0.0 {
        let offset = (linear.inverse() * device_offset.to_point()).to_vec2();
        let blur_outset = spot_blur * to_local;
        let rect = (caster.rect + offset).inflate(blur_outset, blur_outset);
        push(
            RoundedRect::uniform(rect, radius + blur_outset),
            2.0 * spot_blur,
            spot,
        );
    }
    shapes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tonal_colors_match_skia_for_black() {
        // Flutter's default shadow color is opaque black.
        let (ambient, spot) = tonal_colors(0xff00_0000);
        assert_eq!(ambient, 9 << 24);
        // A grey of alpha 63 has luminance 0: the spot is greyscale with alpha 63.
        assert_eq!(spot >> 24, 63);
        assert_eq!(spot & 0x00ff_ffff, 0);
    }

    #[test]
    fn spot_shadow_moves_down_by_the_height() {
        let caster = RoundedRect::uniform(Rect::new(0.0, 0.0, 100.0, 40.0), 8.0);
        let shapes = shadows(caster, Affine::scale(2.0), 0xff00_0000, 6.0);
        assert_eq!(shapes.len(), 2);
        let spot = shapes[1];
        // Height 6 device pixels at scale 2 moves the spot 3 local units down.
        let (spot, caster) = (spot.outer.rect.center(), caster.rect.center());
        assert!((spot.y - (caster.y + 3.0)).abs() < 1e-9);
        assert!((spot.x - caster.x).abs() < 1e-9);
    }

    #[test]
    fn two_ramps_follow_the_falloff() {
        let shadow = Shadow {
            outer: RoundedRect::uniform(Rect::new(0.0, 0.0, 400.0, 300.0), 40.0),
            blur: 100.0,
            color: 63 << 24,
        };
        let full = 63.0 / 255.0;
        for depth in 0..=150 {
            let depth = f64::from(depth);
            // Straight in from the middle of the left side.
            let left = shadow.ramps().iter().fold(1.0, |left, ramp| {
                let inside = depth - ramp.rect.x0;
                let covered = (inside / ramp.feather + 0.5).clamp(0.0, 1.0);
                left * (1.0 - covered * f64::from(ramp.alpha))
            });
            let to_go = 1.0 - (depth / shadow.blur).min(1.0);
            let falloff = (-4.0 * to_go * to_go).exp() - 0.018;
            assert!((1.0 - left - full * falloff.max(0.0)).abs() * 255.0 < 1.3, "{depth}");
        }
        // Deeper than the corners are round, and than half the height.
        let small = Shadow {
            outer: RoundedRect::uniform(Rect::new(0.0, 0.0, 90.0, 60.0), 20.0),
            ..shadow
        };
        let [_, inner] = small.ramps();
        assert!(inner.rect.height() < 0.0 && inner.radius < 0.0);
        assert_eq!(inner.rect.center(), small.outer.rect.center());
    }

    #[test]
    fn only_simple_shapes_cast_analytic_shadows() {
        assert!(caster(Simple::Oval(Rect::new(0.0, 0.0, 10.0, 20.0))).is_none());
        assert_eq!(
            caster(Simple::Oval(Rect::new(0.0, 0.0, 10.0, 10.0))).map(|r| r.radii[0]),
            Some((5.0, 5.0))
        );
        let mixed = RoundedRect::new(
            Rect::new(0.0, 0.0, 10.0, 10.0),
            [(1.0, 1.0), (2.0, 2.0), (1.0, 1.0), (1.0, 1.0)],
        );
        assert!(caster(Simple::Rounded(mixed)).is_none());
    }
}
