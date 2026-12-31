// SPDX-License-Identifier: BSD-3-Clause
//! Glyphs a font describes as colored layers of outlines (`COLR`).
//!
//! palettev draws the older kind of them one by one from its atlas and leaves the newer kind
//! blank. Both become draws of the scene here, and a surface draws each glyph once, into a
//! texture it then uses like any other glyph picture.

use kurbo::{Affine, BezPath, Point, Rect, Shape as _};
use peniko::color::{AlphaColor, DynamicColor, Srgb};
use peniko::{BlendMode, Compose, Extend, Mix};
use skrifa::color::{Brush, ColorPainter, ColorPalettes, ColorStop, CompositeMode, Transform};
use skrifa::instance::{LocationRef, NormalizedCoord, Size};
use skrifa::outline::{DrawSettings, OutlinePen};
use skrifa::raw::types::BoundingBox;
use skrifa::{FontRef, GlyphId, MetadataProvider};

use crate::geometry::FillRule;
use crate::scene::{Composer, Composite, Shape, SinkBrush, Style};

/// The palette index that stands for the color of the text.
const TEXT_COLOR: u16 = u16::MAX;

/// What a color glyph covers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Extent {
    /// In font units, y down.
    pub bounds: Rect,
    /// Whether any part of it takes the color of the text.
    pub text_colored: bool,
    /// Whether a layer of it takes away from what it is drawn on, also where it is empty.
    erases: bool,
}

/// What `glyph` covers, or `None` if it has no colored layers.
pub fn extent(face: &FontRef<'_>, coords: &[i16], glyph: u32) -> Option<Extent> {
    let found = face.color_glyphs().get(GlyphId::new(glyph))?;
    let coords = normalized(coords);
    let mut measure = Measure {
        face,
        coords: &coords,
        transforms: vec![Affine::FLIP_Y],
        clips: Vec::new(),
        extent: Extent {
            bounds: Rect::ZERO,
            text_colored: false,
            erases: false,
        },
    };
    // A damaged glyph shows the layers before the damage.
    let _ = found.paint(LocationRef::new(&coords), &mut measure);
    Some(measure.extent)
}

/// Draws a color glyph into `target`, whose units `transform` maps font units with y down to.
pub fn draw(
    face: &FontRef<'_>,
    coords: &[i16],
    glyph: u32,
    text_color: u32,
    transform: Affine,
    target: Rect,
    sink: &mut impl Composer,
) {
    let (Some(found), Some(extent)) = (
        face.color_glyphs().get(GlyphId::new(glyph)),
        extent(face, coords, glyph),
    ) else {
        return;
    };
    let coords = normalized(coords);
    let mut painter = Painter {
        face,
        coords: &coords,
        colors: ColorPalettes::new(face)
            .get(0)
            .map(|palette| {
                let packed = |color: &skrifa::color::Color| {
                    u32::from_be_bytes([color.alpha, color.red, color.green, color.blue])
                };
                palette.colors().iter().map(packed).collect()
            })
            .unwrap_or_default(),
        text_color,
        target,
        transforms: vec![transform * Affine::FLIP_Y],
        erases: extent.erases,
        open: Vec::new(),
        sink,
    };
    let _ = found.paint(LocationRef::new(&coords), &mut painter);
    // A damaged glyph leaves clips and layers open.
    while let Some(open) = painter.open.pop() {
        painter.close(open);
    }
}

fn normalized(coords: &[i16]) -> Vec<NormalizedCoord> {
    coords.iter().copied().map(NormalizedCoord::from_bits).collect()
}

/// The outline of a glyph in font units, y up.
fn outline(face: &FontRef<'_>, coords: &[NormalizedCoord], glyph: GlyphId) -> BezPath {
    struct Pen(BezPath);
    impl OutlinePen for Pen {
        fn move_to(&mut self, x: f32, y: f32) {
            self.0.move_to((f64::from(x), f64::from(y)));
        }
        fn line_to(&mut self, x: f32, y: f32) {
            self.0.line_to((f64::from(x), f64::from(y)));
        }
        fn quad_to(&mut self, cx: f32, cy: f32, x: f32, y: f32) {
            self.0
                .quad_to((f64::from(cx), f64::from(cy)), (f64::from(x), f64::from(y)));
        }
        fn curve_to(&mut self, ax: f32, ay: f32, bx: f32, by: f32, x: f32, y: f32) {
            self.0.curve_to(
                (f64::from(ax), f64::from(ay)),
                (f64::from(bx), f64::from(by)),
                (f64::from(x), f64::from(y)),
            );
        }
        fn close(&mut self) {
            self.0.close_path();
        }
    }
    let mut pen = Pen(BezPath::new());
    if let Some(found) = face.outline_glyphs().get(glyph) {
        let settings = DrawSettings::unhinted(Size::unscaled(), LocationRef::new(coords));
        let _ = found.draw(settings, &mut pen);
    }
    pen.0
}

fn affine(matrix: Transform) -> Affine {
    let Transform {
        xx,
        yx,
        xy,
        yy,
        dx,
        dy,
    } = matrix;
    Affine::new([xx, yx, xy, yy, dx, dy].map(f64::from))
}

fn boxed(bounds: BoundingBox<f32>) -> Rect {
    let [x0, y0, x1, y1] =
        [bounds.x_min, bounds.y_min, bounds.x_max, bounds.y_max].map(f64::from);
    Rect::new(x0, y0, x1, y1)
}

/// Finds what a glyph covers and whether it needs the color of the text.
struct Measure<'a> {
    face: &'a FontRef<'a>,
    coords: &'a [NormalizedCoord],
    transforms: Vec<Affine>,
    clips: Vec<Rect>,
    extent: Extent,
}

impl Measure<'_> {
    fn transform(&self) -> Affine {
        self.transforms.last().copied().unwrap_or(Affine::FLIP_Y)
    }

    fn clip(&mut self, local: Rect) {
        let bounds = self.transform().transform_rect_bbox(local);
        let bounds = self.clips.last().map_or(bounds, |clip| clip.intersect(bounds));
        self.clips.push(bounds);
    }
}

impl ColorPainter for Measure<'_> {
    fn push_transform(&mut self, transform: Transform) {
        self.transforms.push(self.transform() * affine(transform));
    }

    fn pop_transform(&mut self) {
        self.transforms.pop();
    }

    fn push_clip_glyph(&mut self, glyph: GlyphId) {
        self.clip(outline(self.face, self.coords, glyph).bounding_box());
    }

    fn push_clip_box(&mut self, bounds: BoundingBox<f32>) {
        self.clip(boxed(bounds));
    }

    fn pop_clip(&mut self) {
        self.clips.pop();
    }

    fn fill(&mut self, brush: Brush<'_>) {
        self.extent.text_colored |= match brush {
            Brush::Solid { palette_index, .. } => palette_index == TEXT_COLOR,
            Brush::LinearGradient { color_stops, .. }
            | Brush::RadialGradient { color_stops, .. }
            | Brush::SweepGradient { color_stops, .. } => {
                color_stops.iter().any(|stop| stop.palette_index == TEXT_COLOR)
            }
        };
        // A fill nothing bounds has no size to keep.
        let Some(&clip) = self.clips.last() else {
            return;
        };
        if !clip.is_zero_area() {
            let bounds = &mut self.extent.bounds;
            *bounds = if bounds.is_zero_area() { clip } else { bounds.union(clip) };
        }
    }

    fn push_layer(&mut self, mode: CompositeMode) {
        self.extent.erases |= blend(mode).is_destructive();
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Open {
    Clip,
    Layer,
    Isolated(BlendMode),
}

struct Painter<'a, S> {
    face: &'a FontRef<'a>,
    coords: &'a [NormalizedCoord],
    /// ARGB, not premultiplied.
    colors: Vec<u32>,
    text_color: u32,
    target: Rect,
    transforms: Vec<Affine>,
    erases: bool,
    open: Vec<Open>,
    sink: &'a mut S,
}

impl<S: Composer> Painter<'_, S> {
    fn transform(&self) -> Affine {
        self.transforms.last().copied().unwrap_or(Affine::FLIP_Y)
    }

    fn color(&self, index: u16, alpha: f32) -> u32 {
        // A color its palette does not have shows nothing.
        let color = match index {
            TEXT_COLOR => self.text_color,
            _ => self.colors.get(usize::from(index)).copied().unwrap_or(0),
        };
        let alpha = ((color >> 24) as f32 * alpha.clamp(0.0, 1.0) + 0.5) as u32;
        alpha << 24 | color & 0xff_ffff
    }

    fn stops(&self, stops: &[ColorStop]) -> Vec<peniko::ColorStop> {
        let stop = |stop: &ColorStop| {
            let [a, r, g, b] = self.color(stop.palette_index, stop.alpha).to_be_bytes();
            peniko::ColorStop {
                offset: stop.offset,
                color: DynamicColor::from_alpha_color(AlphaColor::<Srgb>::from_rgba8(r, g, b, a)),
            }
        };
        stops.iter().map(stop).collect()
    }

    /// The brush, and what maps its space to that of the glyph.
    fn brush(&self, brush: Brush<'_>) -> (SinkBrush, Affine) {
        let point = |point: skrifa::raw::types::Point<f32>| {
            Point::new(f64::from(point.x), f64::from(point.y))
        };
        let extended = |extend: skrifa::color::Extend| match extend {
            skrifa::color::Extend::Repeat => Extend::Repeat,
            skrifa::color::Extend::Reflect => Extend::Reflect,
            _ => Extend::Pad,
        };
        let (gradient, extend, stops, space) = match brush {
            Brush::Solid {
                palette_index,
                alpha,
            } => return (SinkBrush::Solid(self.color(palette_index, alpha)), Affine::IDENTITY),
            Brush::LinearGradient {
                p0,
                p1,
                color_stops,
                extend,
            } => (
                peniko::Gradient::new_linear(point(p0), point(p1)),
                extend,
                color_stops,
                Affine::IDENTITY,
            ),
            Brush::RadialGradient {
                c0,
                r0,
                c1,
                r1,
                color_stops,
                extend,
            } => (
                peniko::Gradient::new_two_point_radial(point(c0), r0, point(c1), r1),
                extend,
                color_stops,
                Affine::IDENTITY,
            ),
            // The angles run as in a space with y down.
            Brush::SweepGradient {
                c0,
                start_angle,
                end_angle,
                color_stops,
                extend,
            } => (
                peniko::Gradient::new_sweep(
                    Point::new(c0.x.into(), (-c0.y).into()),
                    start_angle.to_radians(),
                    end_angle.to_radians(),
                ),
                extend,
                color_stops,
                Affine::FLIP_Y,
            ),
        };
        let gradient = gradient
            .with_extend(extended(extend))
            .with_stops(self.stops(stops).as_slice());
        (SinkBrush::Gradient(gradient), space)
    }

    fn paint(&mut self, shape: &Shape, within: Affine, brush: Brush<'_>) {
        let (brush, space) = self.brush(brush);
        let style = Style {
            brush,
            brush_transform: within * space,
            stroke: None,
            rule: FillRule::NonZero,
            blend: BlendMode::default(),
            anti_alias: true,
        };
        self.sink.draw(self.transform(), shape, &style);
    }

    fn close(&mut self, open: Open) {
        match open {
            Open::Clip => self.sink.pop_clip(),
            Open::Layer => self.sink.pop_layer(),
            Open::Isolated(blend) => self.sink.pop_isolated(Composite {
                effect: None,
                matrix: None,
                transform: Affine::IDENTITY,
                opacity: 1.0,
                blend,
                bounds: None,
            }),
        }
    }
}

impl<S: Composer> ColorPainter for Painter<'_, S> {
    fn push_transform(&mut self, transform: Transform) {
        self.transforms.push(self.transform() * affine(transform));
    }

    fn pop_transform(&mut self) {
        self.transforms.pop();
    }

    fn push_clip_glyph(&mut self, glyph: GlyphId) {
        let shape = Shape::Path(outline(self.face, self.coords, glyph));
        self.sink
            .push_clip(self.transform(), &shape, FillRule::NonZero, true);
        self.open.push(Open::Clip);
    }

    fn push_clip_box(&mut self, bounds: BoundingBox<f32>) {
        self.sink.push_clip(
            self.transform(),
            &Shape::Rect(boxed(bounds)),
            FillRule::NonZero,
            true,
        );
        self.open.push(Open::Clip);
    }

    fn pop_clip(&mut self) {
        if let Some(open) = self.open.pop_if(|open| *open == Open::Clip) {
            self.close(open);
        }
    }

    fn fill(&mut self, brush: Brush<'_>) {
        // All the clips leave.
        let transform = self.transform();
        if transform.determinant() != 0.0 {
            let shape = Shape::Rect(transform.inverse().transform_rect_bbox(self.target));
            self.paint(&shape, Affine::IDENTITY, brush);
        }
    }

    fn fill_glyph(&mut self, glyph: GlyphId, within: Option<Transform>, brush: Brush<'_>) {
        let shape = Shape::Path(outline(self.face, self.coords, glyph));
        self.paint(&shape, within.map_or(Affine::IDENTITY, affine), brush);
    }

    fn push_layer(&mut self, mode: CompositeMode) {
        // What erases needs its layer and those around it drawn apart.
        if self.erases {
            self.sink.push_isolated(None, None);
            self.open.push(Open::Isolated(blend(mode)));
        } else {
            self.sink
                .push_layer(Affine::IDENTITY, None, blend(mode), 1.0);
            self.open.push(Open::Layer);
        }
    }

    fn pop_layer(&mut self) {
        if let Some(open) = self.open.pop_if(|open| *open != Open::Clip) {
            self.close(open);
        }
    }
}

fn blend(mode: CompositeMode) -> BlendMode {
    let compose = |compose| BlendMode::new(Mix::Normal, compose);
    let mix = |mix| BlendMode::new(mix, Compose::SrcOver);
    match mode {
        CompositeMode::Clear => compose(Compose::Clear),
        CompositeMode::Src => compose(Compose::Copy),
        CompositeMode::Dest => compose(Compose::Dest),
        CompositeMode::DestOver => compose(Compose::DestOver),
        CompositeMode::SrcIn => compose(Compose::SrcIn),
        CompositeMode::DestIn => compose(Compose::DestIn),
        CompositeMode::SrcOut => compose(Compose::SrcOut),
        CompositeMode::DestOut => compose(Compose::DestOut),
        CompositeMode::SrcAtop => compose(Compose::SrcAtop),
        CompositeMode::DestAtop => compose(Compose::DestAtop),
        CompositeMode::Xor => compose(Compose::Xor),
        CompositeMode::Plus => compose(Compose::Plus),
        CompositeMode::Screen => mix(Mix::Screen),
        CompositeMode::Overlay => mix(Mix::Overlay),
        CompositeMode::Darken => mix(Mix::Darken),
        CompositeMode::Lighten => mix(Mix::Lighten),
        CompositeMode::ColorDodge => mix(Mix::ColorDodge),
        CompositeMode::ColorBurn => mix(Mix::ColorBurn),
        CompositeMode::HardLight => mix(Mix::HardLight),
        CompositeMode::SoftLight => mix(Mix::SoftLight),
        CompositeMode::Difference => mix(Mix::Difference),
        CompositeMode::Exclusion => mix(Mix::Exclusion),
        CompositeMode::Multiply => mix(Mix::Multiply),
        CompositeMode::HslHue => mix(Mix::Hue),
        CompositeMode::HslSaturation => mix(Mix::Saturation),
        CompositeMode::HslColor => mix(Mix::Color),
        CompositeMode::HslLuminosity => mix(Mix::Luminosity),
        _ => BlendMode::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::draws::{Ink, Step};
    use crate::effect::Programs;
    use crate::plan::{Pass, Planner};

    /// The letters of `Urivf/tests/fonts/color-layers.mjs` follow four plain glyphs.
    fn letter(name: char) -> u32 {
        4 + u32::from(name) - u32::from('A')
    }

    fn drawn(name: char, text_color: u32) -> Vec<Step> {
        let data = crate::text::tests::font("color");
        let face = FontRef::from_index(&data, 0).unwrap();
        let programs = Programs::default();
        let mut planner = Planner::new(100, 100, &programs);
        let target = Rect::new(0.0, 0.0, 100.0, 100.0);
        // The baseline at 80, a tenth of a pixel a font unit.
        let transform = Affine::translate((0.0, 80.0)) * Affine::scale(0.1);
        draw(&face, &[], letter(name), text_color, transform, target, &mut planner);
        let mut steps = Vec::new();
        for pass in planner.finish().unwrap().passes {
            if let Pass::Scene { scene, .. } = pass {
                steps.extend(scene.steps().iter().cloned());
            }
        }
        steps
    }

    #[test]
    fn a_glyph_covers_what_its_layers_and_its_clip_leave() {
        let data = crate::text::tests::font("color");
        let face = FontRef::from_index(&data, 0).unwrap();
        let of = |name| extent(&face, &[], letter(name)).unwrap();
        let whole = Rect::new(100.0, -700.0, 800.0, 0.0);
        assert_eq!((of('A').bounds, of('A').text_colored), (whole, true));
        assert_eq!((of('B').bounds, of('B').text_colored), (whole, false));
        assert_eq!(of('C').bounds, Rect::new(150.0, -650.0, 750.0, -50.0));
        assert_eq!(of('D').bounds.y0, -600.0);
        assert!(of('E').text_colored);
        assert_eq!(extent(&face, &[], 1), None);
    }

    #[test]
    fn layers_become_draws_in_the_colors_of_the_palette_and_the_text() {
        let steps = drawn('A', 0xff12_3456);
        let inks: Vec<_> = steps
            .iter()
            .map(|step| match step {
                Step::Draw(draw) => draw.ink.clone(),
                other => panic!("expected a draw, got {other:?}"),
            })
            .collect();
        let colors = [0xffe5_3935, 0xff12_3456, 0x8043_a047];
        assert_eq!(inks, colors.map(Ink::Solid));
        let Step::Draw(draw) = &steps[0] else { unreachable!() };
        let Shape::Path(path) = &draw.shape else {
            panic!("expected a path");
        };
        let covered = (draw.transform * path).bounding_box();
        assert!((covered.x0 - 10.0).abs() < 1e-6 && (covered.y0 - 10.0).abs() < 1e-6, "{covered:?}");
        assert!((covered.x1 - 80.0).abs() < 1e-6 && (covered.y1 - 80.0).abs() < 1e-6);

        let gradients = drawn('B', 0);
        assert!(matches!(
            gradients[..],
            [Step::Draw(ref line), Step::Draw(ref circle)]
                if matches!(line.ink, Ink::Linear { .. }) && matches!(circle.ink, Ink::Radial { .. })
        ));
        // Clips and layers close, whatever the glyph asks.
        for name in 'C'..='G' {
            let steps = drawn(name, 0xff00_0000);
            let count = |wanted: fn(&Step) -> bool| steps.iter().filter(|step| wanted(step)).count();
            assert!(count(|step| matches!(step, Step::Draw(_))) > 0, "{name}");
            assert_eq!(
                count(|step| matches!(step, Step::Clip { .. })),
                count(|step| matches!(step, Step::Unclip)),
            );
            assert_eq!(
                count(|step| matches!(step, Step::Layer(_))),
                count(|step| matches!(step, Step::EndLayer)),
            );
        }
    }
}
