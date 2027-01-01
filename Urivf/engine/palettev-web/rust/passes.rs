// SPDX-License-Identifier: BSD-3-Clause
//! Runs a frame's plan on the GPU: palettev scene passes, region copies and effect programs.
//!
//! Both profiles run this code. wgpu turns it into WebGPU calls or WebGL2 calls, by the backend
//! the surface was opened with; nothing here names a browser API.
//!
//! Plan textures come from a pool kept by size across frames. A texture goes back to the pool
//! after the last pass that uses it, so a later pass of the same frame may draw into it: the
//! passes reach the GPU in their order, and no pass reads the texture it writes. The textures
//! palettev makes inside a scene pass come back too (`LayerTextures`).
//!
//! A small blurred shape that shows again in a later frame is blurred once more, into a
//! texture the surface keeps, and from then on a frame only puts that picture in place
//! (`stamps.rs`). The picture is what palettev would have composited: the same layer, drawn at
//! the same place among its pixels.
//!
//! A wide blur of one shape is drawn small, blurred there and stretched over its place
//! (`reduced.rs`), in textures that go from frame to frame (`Reductions`). They are drawn
//! before the scene, which then draws with them without leaving its own target.
//!
//! A picture that a later frame draws again without a change is drawn once more, into a texture
//! the surface keeps, and from then on a frame puts that texture in place (`pictures.rs`). The
//! frame chose so while it was staged; here the textures are made, drawn and destroyed.
//!
//! Effects follow the contract `urivf-wgsl` compiles for: input texture at 0/0, its sampler at
//! 0/1, the 32-byte frame block at 0/2 and the parameter block at 1/0; `uv` runs bottom-up over
//! the output, and input and output textures hold the region bottom-up. The WGSL runs with the
//! parameter block in WGSL layout.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use palettev::renderer::{SubmissionSlicing, WGPURenderOutput, WGPURenderer};
use palettev::{
    BlendFactor, Canvas, Color, CompositeOperation, ErrorKind, FillRule as Rule, FontId,
    ImageFilter, ImageFlags, ImageId, ImageInfo, LayerEffects, LineCap, LineJoin, Paint, Path,
    PixelFormat, PositionedGlyph, RenderTarget, TextContext, Transform2D,
};
use kurbo::{Affine, Cap, Join, PathEl, Rect, Stroke};
use peniko::{BlendMode, Compose, FontData, Mix, WeakBlob};
use wasm_bindgen::prelude::{Closure, JsValue};
use wasm_bindgen::JsCast;

use crate::draws::{reads_backdrop, Draw, DrawList, Ink, Layer, Paste, Stamp, Step, Stop, Text};
use crate::effect::{Program, Programs, Wgsl};
use crate::geometry::FillRule;
use crate::clips::{self, Around, Clips};
use crate::pictures::{Ledger, Made};
use crate::plan::{Area, Pass, Plan, PLAN_TEXTURES};
use crate::reduced::Reduced;
use crate::scene::Shape;
use crate::spares::Spares;
use crate::stamps::Stamps;

/// Frames a pooled texture stays without being used.
const KEEP_FRAMES: u64 = 3;
/// Frames a cut-out part of an image stays without being used.
const KEEP_REGIONS: u64 = 120;
/// Pictures of blurred shapes a surface keeps, and the bytes they may take together.
const STAMPS: usize = 32;
const STAMP_BYTES: usize = 4 * 1024 * 1024;
/// Bytes a pixel of such a picture counts: four of color, and one for the stencil palettev adds
/// to a texture when a draw into it needs one.
const STAMP_PIXEL_BYTES: usize = 5;
/// Frames such a picture stays without being drawn.
const KEEP_STAMPS: u64 = 120;
/// Bytes of texture the layers of one scene may take at one time. A scene that needs more is
/// refused: palettev would draw it without some of its layers.
pub const LAYER_BYTES: usize = 1 << 30;
/// The format of the texture a surface keeps of a picture.
const PICTURE_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
/// Pixels to a side of a texture of palettev's glyph atlas.
const ATLAS_PAGE: u32 = 512;
const ATLAS_PAGE_BYTES: usize = (ATLAS_PAGE * ATLAS_PAGE * 4) as usize;
/// Bytes the glyph atlas may have when a frame begins. palettev adds a texture when the others
/// are full and never takes a glyph out, so a surface past this starts it again.
const ATLAS_BYTES: usize = 64 * 1024 * 1024;
/// Bytes of fonts nothing else holds any more that palettev may keep. It has no way to let go of
/// one.
const LEFT_FONT_BYTES: usize = 32 * 1024 * 1024;

fn fail(stage: &str, detail: impl std::fmt::Display) -> JsValue {
    crate::web::fail(stage, detail)
}

fn color(argb: u32) -> Color {
    let [a, r, g, b] = argb.to_be_bytes();
    Color::rgba(r, g, b, a)
}

fn path(shape: &Shape) -> Path {
    let mut path = Path::new();
    let elements = match shape {
        Shape::Rect(rect) => {
            path.rect(
                rect.x0 as f32,
                rect.y0 as f32,
                rect.width() as f32,
                rect.height() as f32,
            );
            return path;
        }
        Shape::Path(elements) => elements,
    };
    for element in elements {
        match element {
            PathEl::MoveTo(to) => path.move_to(to.x as f32, to.y as f32),
            PathEl::LineTo(to) => path.line_to(to.x as f32, to.y as f32),
            PathEl::QuadTo(by, to) => {
                path.quad_to(by.x as f32, by.y as f32, to.x as f32, to.y as f32);
            }
            PathEl::CurveTo(from, by, to) => path.bezier_to(
                from.x as f32,
                from.y as f32,
                by.x as f32,
                by.y as f32,
                to.x as f32,
                to.y as f32,
            ),
            PathEl::ClosePath => path.close(),
        }
    }
    path
}

fn cap(cap: Cap) -> LineCap {
    match cap {
        Cap::Butt => LineCap::Butt,
        Cap::Round => LineCap::Round,
        Cap::Square => LineCap::Square,
    }
}

fn stroked(paint: Paint, stroke: &Stroke) -> Paint {
    let dashes: Vec<f32> = stroke.dash_pattern.iter().map(|&dash| dash as f32).collect();
    paint
        .with_line_width(stroke.width as f32)
        .with_line_cap_start(cap(stroke.start_cap))
        .with_line_cap_end(cap(stroke.end_cap))
        .with_line_join(match stroke.join {
            Join::Miter => LineJoin::Miter,
            Join::Round => LineJoin::Round,
            Join::Bevel => LineJoin::Bevel,
        })
        .with_miter_limit(stroke.miter_limit as f32)
        .with_line_dash(&dashes)
        .with_line_dash_offset(stroke.dash_offset as f32)
}

fn matrix(transform: Affine) -> Transform2D {
    Transform2D(transform.as_coeffs().map(|value| value as f32))
}

fn colors(stops: &[Stop]) -> impl Iterator<Item = (f32, Color)> + '_ {
    stops
        .iter()
        .map(|&(at, [r, g, b, a])| (at, Color::rgbaf(r, g, b, a)))
}

fn rule(rule: FillRule) -> Rule {
    match rule {
        FillRule::NonZero => Rule::NonZero,
        FillRule::EvenOdd => Rule::EvenOdd,
    }
}

/// Sets how the GPU's blend stage joins the draws that follow with the target. Skia's
/// Porter-Duff modes scale the source by the coverage of an edge as palettev does.
fn join(canvas: &mut Canvas<WGPURenderer>, blend: BlendMode) {
    if blend.mix == Mix::Screen && blend.compose == Compose::SrcOver {
        return canvas.global_composite_blend_func(BlendFactor::One, BlendFactor::OneMinusSrcColor);
    }
    canvas.global_composite_operation(match blend.compose {
        Compose::DestOver => CompositeOperation::DestinationOver,
        Compose::DestOut => CompositeOperation::DestinationOut,
        Compose::SrcAtop => CompositeOperation::Atop,
        Compose::Xor => CompositeOperation::Xor,
        Compose::Plus | Compose::PlusLighter => CompositeOperation::Lighter,
        // The planner draws the modes that change what a shape leaves transparent, and the
        // others are source-over here or a layer's own blend mode.
        _ => CompositeOperation::SourceOver,
    });
}

/// The blend mode of a layer that reads the content under it.
fn layer_blend(mix: Mix) -> palettev::BlendMode {
    use palettev::BlendMode as Mode;
    match mix {
        Mix::Normal => Mode::Normal,
        Mix::Multiply => Mode::Multiply,
        Mix::Screen => Mode::Screen,
        Mix::Overlay => Mode::Overlay,
        Mix::Darken => Mode::Darken,
        Mix::Lighten => Mode::Lighten,
        Mix::ColorDodge => Mode::ColorDodge,
        Mix::ColorBurn => Mode::ColorBurn,
        Mix::HardLight => Mode::HardLight,
        Mix::SoftLight => Mode::SoftLight,
        Mix::Difference => Mode::Difference,
        Mix::Exclusion => Mode::Exclusion,
        Mix::Hue => Mode::Hue,
        Mix::Saturation => Mode::Saturation,
        Mix::Color => Mode::Color,
        Mix::Luminosity => Mode::Luminosity,
    }
}

/// The blurs of a list that are drawn small, by the step of each one's layer: the shape's
/// texture, and that of its blur.
type Small = HashMap<usize, [ImageId; 2]>;

/// Puts the steps of a list on the canvas.
struct Replay<'a> {
    canvas: &'a mut Canvas<WGPURenderer>,
    /// The image each textured draw of the list samples, in their order.
    images: std::vec::IntoIter<Sampled>,
    fonts: &'a mut Fonts,
    /// Maps the list's target pixels to those of the open layers' stores, innermost last:
    /// palettev moves a layer so that its store starts at its first pixel.
    stores: Vec<Affine>,
    /// Layers palettev had no room for.
    lost: u32,
    /// The picture each blurred shape that has one is drawn from, by the step of its layer.
    kept: HashMap<usize, ImageId>,
    /// The blurs drawn small before the list is.
    small: Small,
    /// The textures the surface keeps of pictures, by the picture's identity.
    pictures: &'a HashMap<u32, Picture>,
    /// Puts the clips of a frame of the canvas by those of the frame before; `None` puts
    /// each where it lies.
    clips: Option<&'a mut Clips<Path>>,
    /// The size of the target the list is drawn into.
    size: (u32, u32),
    /// The clips that are steps and open.
    cuts: u32,
}

/// A texture registered with palettev, and its size.
#[derive(Clone, Copy)]
struct Sampled {
    id: ImageId,
    width: f32,
    height: f32,
}

impl Replay<'_> {
    fn place(&mut self, transform: Affine) {
        let store = self.stores.last().copied().unwrap_or(Affine::IDENTITY);
        // `set_transform` multiplies the transform before it.
        self.canvas.reset_transform();
        self.canvas.set_transform(&matrix(store * transform));
    }

    /// Keeps what follows to an upright part of the target. The scissor is placed by the
    /// transform set when it is.
    fn cut(&mut self, scissor: Option<Rect>) {
        self.canvas.reset_scissor();
        if let Some(cut) = scissor {
            self.place(Affine::IDENTITY);
            let [x, y, width, height] =
                [cut.x0, cut.y0, cut.width(), cut.height()].map(|value| value as f32);
            self.canvas.scissor(x, y, width, height);
        }
    }

    fn run(&mut self, steps: &[Step]) {
        let mut next = 0;
        while let Some(step) = steps.get(next) {
            next += 1;
            match step {
                Step::Draw(draw) => self.draw(draw),
                Step::Text(text) => self.text(text),
                Step::Picture(paste) => self.paste(paste),
                Step::Clip {
                    transform,
                    shape,
                    rule: fill,
                    outline,
                } => {
                    self.canvas.save();
                    let store = self.stores.last().copied().unwrap_or(Affine::IDENTITY);
                    let whole = store * *transform;
                    // An outline palettev cuts from a mask is put by where the frame before
                    // put it, as lines palettev finds the mask of again.
                    let around = Around {
                        target: self.size,
                        alone: self.cuts == 0 && self.stores.is_empty(),
                    };
                    self.cuts += 1;
                    let lines = |lines: &kurbo::BezPath| path(&Shape::Path(lines.clone()));
                    let settled = match self.clips.as_deref_mut().filter(|_| *outline) {
                        Some(clips) => clips.settle(whole, shape, *fill, around, lines),
                        // What is kept is cut by the same lines as what is drawn each frame.
                        None if *outline => clips::still(whole, shape)
                            .map(|(base, still)| (base, Rc::new(lines(&still)))),
                        None => None,
                    };
                    self.canvas.reset_transform();
                    match settled {
                        Some((base, lines)) => {
                            self.canvas.set_transform(&matrix(Affine::translate(base)));
                            self.canvas.clip_path(&lines, rule(*fill));
                        }
                        None => {
                            self.canvas.set_transform(&matrix(whole));
                            self.canvas.clip_path(&path(shape), rule(*fill));
                        }
                    }
                }
                Step::Unclip => {
                    self.cuts -= 1;
                    self.canvas.restore();
                }
                Step::Layer(layer) => {
                    let at = next - 1;
                    if let Some(&picture) = self.kept.get(&at) {
                        self.stamp(layer, picture);
                    } else if let (Some(reduced), Some(&[_, blurred])) =
                        (&layer.reduced, self.small.get(&at))
                    {
                        let Some(Step::Draw(draw)) = steps.get(next) else {
                            continue;
                        };
                        self.stretch(layer, reduced, draw, blurred);
                    } else {
                        self.layer(layer);
                        continue;
                    }
                    // The shape and the end of its layer.
                    next += 2;
                }
                Step::EndLayer => {
                    self.canvas.end_layer();
                    self.stores.pop();
                }
            }
        }
    }

    fn layer(&mut self, layer: &Layer) {
        // palettev sizes the store by the scissor, and composites the layer with the scissor,
        // clips and operation set where it was opened.
        self.cut(Some(layer.scissor.map_or(layer.bounds, |cut| cut.intersect(layer.bounds))));
        self.place(Affine::IDENTITY);
        self.canvas.set_global_alpha(1.0);
        let mut effects = LayerEffects::new().with_opacity(layer.opacity);
        if reads_backdrop(layer.blend) {
            join(self.canvas, BlendMode::default());
            effects = effects.with_blend(layer_blend(layer.blend.mix));
        } else {
            join(self.canvas, layer.blend);
        }
        if let Some((x, y)) = layer.blur {
            effects = effects.with_filters(&[ImageFilter::GaussianBlur {
                sigma_x: x as f32,
                sigma_y: y as f32,
            }]);
        }
        self.open(&effects);
    }

    /// Blurs a shape into its picture, which is as large as the shape's layer, and goes back
    /// to the target of the scene. The list has no layer open.
    ///
    /// palettev puts the store of a layer its blur's reach before the layer, at whole pixels,
    /// so the shape lies in this store where it lies in the store of its layer in the scene.
    fn fill(&mut self, layer: &Layer, draw: &Draw, picture: ImageId) {
        let bounds = layer.bounds;
        let (width, height) = (bounds.width(), bounds.height());
        self.canvas.set_render_target(RenderTarget::Image(picture));
        self.canvas
            .clear_rect(0, 0, width as u32, height as u32, Color::rgba(0, 0, 0, 0));
        self.layer(&Layer {
            bounds: Rect::new(0.0, 0.0, width, height),
            scissor: None,
            ..layer.clone()
        });
        self.draw(&Draw {
            transform: Affine::translate((-bounds.x0, -bounds.y0)) * draw.transform,
            ..draw.clone()
        });
        self.canvas.end_layer();
        self.stores.pop();
        self.canvas.set_render_target(RenderTarget::Screen);
    }

    /// Puts the picture of a blurred shape where palettev would have composited its layer, as
    /// palettev would have: pixel for pixel, under the layer's cut and the clips around it.
    fn stamp(&mut self, layer: &Layer, picture: ImageId) {
        let bounds = layer.bounds;
        self.cut(Some(layer.scissor.map_or(bounds, |cut| cut.intersect(bounds))));
        self.place(Affine::IDENTITY);
        self.canvas.set_global_alpha(1.0);
        join(self.canvas, layer.blend);
        let [x, y, width, height] =
            [bounds.x0, bounds.y0, bounds.width(), bounds.height()].map(|value| value as f32);
        let paint = Paint::image(picture, x, y, width, height, 0.0, layer.opacity);
        let mut path = Path::new();
        path.rect(x, y, width, height);
        self.canvas.fill_path(&path, &paint.with_anti_alias(false));
    }

    /// Draws the shapes of the list's wide blurs into their small textures and blurs them
    /// there. Call it before the list is drawn, while the canvas draws to the scene's target.
    fn reduce(&mut self, steps: &[Step]) {
        for (index, step) in steps.iter().enumerate() {
            let Step::Layer(Layer {
                reduced: Some(reduced),
                blur: Some((deviation, _)),
                ..
            }) = step
            else {
                continue;
            };
            let (Some(&[shape, blurred]), Some(Step::Draw(draw))) =
                (self.small.get(&index), steps.get(index + 1))
            else {
                continue;
            };
            let (width, height) = reduced.size();
            self.canvas.set_render_target(RenderTarget::Image(shape));
            self.canvas
                .clear_rect(0, 0, width, height, Color::rgba(0, 0, 0, 0));
            self.draw(&Draw {
                transform: reduced.placed() * draw.transform,
                // The blur of an opaque color keeps more of its steps. The color's own alpha
                // comes with the stretched picture.
                ink: match draw.ink {
                    Ink::Solid(color) => Ink::Solid(color | 0xff00_0000),
                    ref ink => ink.clone(),
                },
                alpha: 1.0,
                // Its edges lie between two pixels here, if they did not on the target.
                anti_alias: true,
                ..draw.clone()
            });
            self.canvas.set_render_target(RenderTarget::Screen);
            let sigma = (deviation / reduced.step) as f32;
            self.canvas.filter_image(
                blurred,
                ImageFilter::GaussianBlur {
                    sigma_x: sigma,
                    sigma_y: sigma,
                },
                shape,
            );
        }
    }

    /// Stretches the small picture of a blur over its place, as the layer would have been
    /// composited there, or over the part of it the blur's outline leaves.
    fn stretch(&mut self, layer: &Layer, reduced: &Reduced, draw: &Draw, blurred: ImageId) {
        let bounds = layer.bounds;
        let cut = layer.scissor.map_or(bounds, |cut| cut.intersect(bounds));
        self.cut(Some(cut));
        self.canvas.set_global_alpha(1.0);
        join(self.canvas, layer.blend);
        let alpha = match draw.ink {
            Ink::Solid(color) => (color >> 24) as f32 / 255.0,
            _ => 1.0,
        };
        let area = reduced.area;
        let [x, y, width, height] =
            [area.x0, area.y0, area.width(), area.height()].map(|value| value as f32);
        let paint = Paint::image(
            blurred,
            x,
            y,
            width,
            height,
            0.0,
            alpha * draw.alpha * layer.opacity,
        );
        self.place(Affine::IDENTITY);
        match &reduced.within {
            Some(outline) => self.canvas.fill_path(
                &path(&outline.shape),
                &paint.with_fill_rule(rule(outline.rule)),
            ),
            None => {
                let mut whole = Path::new();
                whole.rect(
                    bounds.x0 as f32,
                    bounds.y0 as f32,
                    bounds.width() as f32,
                    bounds.height() as f32,
                );
                self.canvas.fill_path(&whole, &paint.with_anti_alias(false));
            }
        }
    }

    /// Puts the texture kept of a picture on its pixels, a pixel of it on each, under the cut
    /// and the clips around it.
    fn paste(&mut self, paste: &Paste) {
        let Some(picture) = self.pictures.get(&paste.picture) else {
            return;
        };
        self.cut(paste.scissor);
        self.place(Affine::IDENTITY);
        self.canvas.set_global_alpha(paste.alpha);
        join(self.canvas, paste.blend);
        let bounds = paste.bounds;
        let [x, y, width, height] =
            [bounds.x0, bounds.y0, bounds.width(), bounds.height()].map(|value| value as f32);
        let paint = Paint::image(picture.image, x, y, width, height, 0.0, 1.0);
        let mut path = Path::new();
        path.rect(x, y, width, height);
        self.canvas.fill_path(&path, &paint.with_anti_alias(false));
    }

    /// Asks palettev once more for the masks the scenes before this one clipped with, which
    /// it would let go of when this scene is flushed without them (`clips.rs`). Nothing is
    /// drawn under them.
    fn ask_again(&mut self) {
        let Some(clips) = self.clips.as_deref_mut() else {
            return;
        };
        self.canvas.reset_scissor();
        for (base, lines, fill) in clips.again(self.size) {
            self.canvas.save();
            self.canvas.reset_transform();
            self.canvas.set_transform(&matrix(Affine::translate(base)));
            self.canvas.clip_path(&lines, rule(fill));
            self.canvas.restore();
        }
        clips.end_scene();
    }

    /// Draws a picture into the texture the frame makes of it, and goes back to the target of
    /// the scene.
    fn keep(&mut self, steps: &[Step], picture: ImageId, size: (u32, u32)) {
        self.canvas.set_render_target(RenderTarget::Image(picture));
        self.canvas
            .clear_rect(0, 0, size.0, size.1, Color::rgba(0, 0, 0, 0));
        self.run(steps);
        self.canvas.set_render_target(RenderTarget::Screen);
    }

    fn open(&mut self, effects: &LayerEffects) {
        if !self.canvas.begin_layer(effects) {
            self.lost += 1;
        }
        let store = self.canvas.transform().0.map(f64::from);
        self.stores.push(Affine::new(store));
    }

    fn draw(&mut self, draw: &Draw) {
        self.cut(draw.scissor);
        self.place(draw.transform);
        self.canvas.set_global_alpha(draw.alpha);
        join(self.canvas, draw.blend);
        let paint = self.paint(&draw.ink).with_anti_alias(draw.anti_alias);
        let path = path(&draw.shape);
        match &draw.stroke {
            Some(stroke) => self.canvas.stroke_path(&path, &stroked(paint, stroke)),
            None => self
                .canvas
                .fill_path(&path, &paint.with_fill_rule(rule(draw.rule))),
        }
    }

    fn text(&mut self, text: &Text) {
        self.cut(text.scissor);
        self.place(Affine::IDENTITY);
        self.canvas.set_global_alpha(text.alpha);
        join(self.canvas, text.blend);
        let paint = Paint::color(color(text.color)).with_font_size(text.size);
        let glyphs = text
            .glyphs
            .iter()
            .map(|&(glyph_id, x, y)| PositionedGlyph { x, y, glyph_id });
        let drawn = self
            .fonts
            .id(&text.font)
            .and_then(|font| self.canvas.fill_glyph_run(font, &text.coords, glyphs, &paint));
        // palettev draws none of a run with a glyph wider than a texture of its atlas.
        if drawn.is_err() {
            self.draw(&text.outlined());
        }
    }

    fn paint(&mut self, ink: &Ink) -> Paint {
        match ink {
            Ink::Solid(argb) => Paint::color(color(*argb)),
            Ink::Linear { from, to, stops } => Paint::linear_gradient_stops(
                from.x as f32,
                from.y as f32,
                to.x as f32,
                to.y as f32,
                colors(stops),
            ),
            Ink::Radial {
                from: (from, inner),
                to: (to, outer),
                matrix: space,
                stops,
            } => Paint::two_point_radial_gradient_stops(
                from.x as f32,
                from.y as f32,
                *inner as f32,
                to.x as f32,
                to.y as f32,
                *outer as f32,
                colors(stops),
            )
            .with_gradient_transform(matrix(*space)),
            Ink::Sweep {
                center,
                matrix: space,
                stops,
            } => Paint::conic_gradient_stops(center.x as f32, center.y as f32, colors(stops))
                .with_gradient_transform(matrix(*space)),
            Ink::Edge(ramp) => {
                let mut inner = color(ramp.color);
                let mut outer = inner;
                (inner.a, outer.a) = (ramp.alpha, 0.0);
                Paint::box_gradient(
                    ramp.rect.x0 as f32,
                    ramp.rect.y0 as f32,
                    ramp.rect.width() as f32,
                    ramp.rect.height() as f32,
                    ramp.radius as f32,
                    ramp.feather as f32,
                    inner,
                    outer,
                )
            }
            Ink::Texture { origin, scale, .. } => {
                let Some(image) = self.images.next() else {
                    return Paint::color(Color::rgba(0, 0, 0, 0));
                };
                Paint::image(
                    image.id,
                    origin.x as f32,
                    origin.y as f32,
                    image.width * scale.x as f32,
                    image.height * scale.y as f32,
                    0.0,
                    1.0,
                )
            }
        }
    }
}

type Size = (u32, u32);

/// The textures of palettev's layers and blurs on WebGPU, which come back for the next ones.
///
/// palettev deletes them at every flush, and a frame flushes it once for each scene pass. A
/// browser takes the memory of a texture back only when it collects the garbage, so fourteen
/// small ones made anew in every frame kept the GPU process busy for 14 ms a frame on
/// Direct3D 12. palettev has no way to be given textures, so the browser's device is asked in
/// its place: while a scene pass is recorded, `createTexture` of this one device answers with
/// a texture an earlier pass is through with. palettev clears or overwrites the whole of a layer
/// before it reads it. The passes reach the GPU in their order, so the next pass of the same
/// frame may already take it.
pub struct LayerTextures {
    device: js_sys::Object,
    state: Rc<RefCell<LayerState>>,
    /// The function the device has in place of its own.
    _create: Closure<dyn FnMut(JsValue) -> Result<JsValue, JsValue>>,
}

#[derive(Default)]
struct LayerState {
    recording: bool,
    /// Textures given to the pass being recorded.
    used: Vec<(Size, JsValue)>,
    spares: Spares<Size, JsValue>,
}

impl LayerTextures {
    /// `None` on WebGL2, whose driver makes textures without a wait.
    pub fn new(device: &wgpu::Device) -> Option<Self> {
        let device: js_sys::Object = device.as_webgpu()?.clone().unchecked_into();
        let original: js_sys::Function = js_sys::Reflect::get(&device, &"createTexture".into())
            .ok()?
            .dyn_into()
            .ok()?;
        let state = Rc::new(RefCell::new(LayerState::default()));
        let create = Closure::new({
            let (device, state) = (device.clone(), state.clone());
            move |descriptor: JsValue| {
                let size = match state.borrow().recording {
                    true => layer_size(&descriptor),
                    false => None,
                };
                let Some(size) = size else {
                    return original.call1(&device, &descriptor);
                };
                let spare = state.borrow_mut().spares.take(&size);
                let texture = match spare {
                    Some(texture) => texture,
                    None => original.call1(&device, &descriptor)?,
                };
                state.borrow_mut().used.push((size, texture.clone()));
                Ok(texture)
            }
        });
        js_sys::Reflect::set(&device, &"createTexture".into(), create.as_ref()).ok()?;
        Some(Self {
            device,
            state,
            _create: create,
        })
    }

    /// Begins a scene pass: the textures made from here to `flushed` are palettev's.
    fn record(&self) {
        self.state.borrow_mut().recording = true;
    }

    /// palettev was flushed and has let its layers go.
    fn flushed(&self) {
        let mut state = self.state.borrow_mut();
        state.recording = false;
        for (size, texture) in std::mem::take(&mut state.used) {
            state.spares.give(size, texture);
        }
    }

    /// Ends a frame and destroys what the last ones had no use for.
    fn end_frame(&self) {
        // A pass that failed may not have been flushed.
        self.flushed();
        let idle = self.state.borrow_mut().spares.end_frame(KEEP_FRAMES);
        destroy_all(idle);
    }
}

impl Drop for LayerTextures {
    fn drop(&mut self) {
        // The device has its own function again, below the one taken away here.
        let _ = js_sys::Reflect::delete_property(&self.device, &"createTexture".into());
        destroy_all(self.state.borrow_mut().spares.clear());
    }
}

fn destroy_all(textures: Vec<JsValue>) {
    for texture in textures {
        if let Ok(destroy) = js_sys::Reflect::get(&texture, &"destroy".into()) {
            let _ = destroy
                .unchecked_into::<js_sys::Function>()
                .call0(&texture);
        }
    }
}

/// The size of a texture palettev makes for a layer, a blur or a filter. The others it makes
/// keep what is in them: glyphs in pages of one size, gradients in one row, and masks in one
/// channel.
fn layer_size(descriptor: &JsValue) -> Option<Size> {
    let get = |of: &JsValue, name: &str| js_sys::Reflect::get(of, &name.into()).ok();
    let number = |of: &JsValue, name: &str| Some(get(of, name)?.as_f64()? as u32);
    let label = get(descriptor, "label")?;
    let named = label.as_string().is_some_and(|label| !label.is_empty());
    if named || get(descriptor, "format")?.as_string()? != "rgba8unorm" {
        return None;
    }
    let extent = get(descriptor, "size")?;
    let size = (number(&extent, "width")?, number(&extent, "height")?);
    let levels = number(descriptor, "mipLevelCount").unwrap_or(1);
    let drawn = wgpu::TextureUsages::RENDER_ATTACHMENT.bits();
    let layer = levels == 1
        && number(descriptor, "usage")? & drawn != 0
        && size != (ATLAS_PAGE, ATLAS_PAGE)
        && size.1 > 1;
    layer.then_some(size)
}

/// The fonts of a canvas, by the file and the face in it. palettev shares the bytes with the
/// layouts that chose them.
#[derive(Default)]
pub struct Fonts {
    context: TextContext,
    ids: HashMap<(u64, u32), (FontId, WeakBlob<u8>)>,
}

impl Fonts {
    /// The name palettev has for a font, given to it the first time.
    pub fn id(&mut self, font: &FontData) -> Result<FontId, ErrorKind> {
        let key = (font.data.id(), font.index);
        if let Some((id, _)) = self.ids.get(&key) {
            return Ok(*id);
        }
        let id = self
            .context
            .add_shared_font_with_index(font.data.clone(), font.index)?;
        self.ids.insert(key, (id, font.data.downgrade()));
        Ok(id)
    }

    /// A canvas that draws with these fonts.
    pub fn canvas(&self, renderer: WGPURenderer) -> Result<Canvas<WGPURenderer>, ErrorKind> {
        let mut canvas = Canvas::new_with_text_context(renderer, self.context.clone())?;
        // `plan` refuses a frame whose layers need more, before palettev would leave some out.
        // The work of a blur is bounded by the same layers.
        canvas.set_transient_image_budget(2 * LAYER_BYTES);
        canvas.set_filter_work_budget(u64::MAX);
        Ok(canvas)
    }

    /// Bytes of the fonts only palettev still holds.
    fn left_bytes(&self) -> usize {
        self.ids
            .values()
            .filter_map(|(_, font)| font.upgrade())
            // One is palettev's, and one was made to count.
            .filter(|font| font.strong_count() <= 2)
            .map(|font| font.len())
            .sum()
    }
}

/// Bytes of the textures palettev's glyph atlas has.
pub fn atlas_bytes(canvas: &Canvas<WGPURenderer>) -> usize {
    canvas.debug_inspector_get_font_textures().len() * ATLAS_PAGE_BYTES
}

/// Textures registered with palettev, which a draw names by an identity of its own.
#[derive(Default)]
pub struct Images {
    ids: HashMap<(wgpu::Texture, ImageFlags), ImageId>,
    regions: HashMap<(wgpu::Texture, [u16; 4]), Region>,
    frame: u64,
}

/// A part of an image in a texture of its own. palettev samples whole textures, so a part drawn
/// larger than it is would take colors from what is beside it. The texture runs bottom-up.
struct Region {
    part: GpuTexture,
    used: u64,
}

impl Images {
    fn sample(
        &mut self,
        canvas: &mut Canvas<WGPURenderer>,
        texture: &wgpu::Texture,
        flags: ImageFlags,
    ) -> Result<Sampled, JsValue> {
        let (width, height) = (texture.width(), texture.height());
        let key = (texture.clone(), flags | ImageFlags::PREMULTIPLIED);
        let id = match self.ids.get(&key) {
            Some(id) => *id,
            None => {
                let info =
                    ImageInfo::new(key.1, width as usize, height as usize, PixelFormat::Rgba8);
                let id = canvas
                    .create_image_from_native_texture(texture.clone(), info)
                    .map_err(|error| fail("frame-render", error))?;
                self.ids.insert(key, id);
                id
            }
        };
        Ok(Sampled {
            id,
            width: width as f32,
            height: height as f32,
        })
    }

    /// Lets go of a texture that is about to be destroyed, and of the parts cut out of it.
    pub fn forget(&mut self, canvas: &mut Canvas<WGPURenderer>, texture: &wgpu::Texture) {
        let parts: Vec<_> = self
            .regions
            .extract_if(|(source, _), _| source == texture)
            .map(|(_, region)| region.part)
            .collect();
        for part in parts {
            self.forget(canvas, &part.texture);
            part.texture.destroy();
        }
        for (_, id) in self.ids.extract_if(|(known, _), _| known == texture) {
            canvas.delete_image(id);
        }
    }

    /// Ends a frame, letting go of the parts no recent frame drew.
    fn end_frame(&mut self, canvas: &mut Canvas<WGPURenderer>) {
        self.frame += 1;
        let frame = self.frame;
        let idle: Vec<_> = self
            .regions
            .extract_if(|_, region| region.used + KEEP_REGIONS < frame)
            .map(|(_, region)| region.part)
            .collect();
        for part in idle {
            self.forget(canvas, &part.texture);
            part.texture.destroy();
        }
    }
}

struct Pooled {
    width: u32,
    height: u32,
    item: GpuTexture,
    busy: bool,
    used: u64,
}

/// Textures by size, kept for a few frames.
pub struct Pool {
    entries: Vec<Pooled>,
    frame: u64,
}

impl Pool {
    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
            frame: 0,
        }
    }

    /// A free texture of this size, now taken.
    fn find(&mut self, width: u32, height: u32) -> Option<usize> {
        let frame = self.frame;
        let index = self
            .entries
            .iter()
            .position(|entry| !entry.busy && (entry.width, entry.height) == (width, height))?;
        let entry = &mut self.entries[index];
        entry.busy = true;
        entry.used = frame;
        Some(index)
    }

    /// Keeps a new texture, taken.
    fn insert(&mut self, width: u32, height: u32, item: GpuTexture) -> usize {
        self.entries.push(Pooled {
            width,
            height,
            item,
            busy: true,
            used: self.frame,
        });
        self.entries.len() - 1
    }

    fn give(&mut self, index: usize) {
        self.entries[index].busy = false;
    }

    fn get(&self, index: usize) -> GpuTexture {
        self.entries[index].item.clone()
    }

    /// Ends a frame, returning the textures no recent frame used.
    fn end_frame(&mut self) -> Vec<GpuTexture> {
        self.frame += 1;
        let frame = self.frame;
        let mut freed = Vec::new();
        let mut kept = Vec::with_capacity(self.entries.len());
        for mut entry in self.entries.drain(..) {
            entry.busy = false;
            if entry.used + KEEP_FRAMES < frame {
                freed.push(entry.item);
            } else {
                kept.push(entry);
            }
        }
        self.entries = kept;
        freed
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn bytes(&self) -> usize {
        self.entries
            .iter()
            .map(|entry| entry.width as usize * entry.height as usize * 4)
            .sum()
    }
}

/// Runs every pass of `plan` in order.
pub fn execute(
    executor: &mut GpuFrame<'_>,
    plan: &Plan,
    programs: &Programs,
) -> Result<(), JsValue> {
    let last = plan.last_uses();
    let mut slots: Vec<Option<usize>> = vec![None; plan.textures.len()];
    // The textures the frame makes of pictures, which its first scene draws.
    let mut making: Vec<&Made> = Vec::new();
    // Only a frame of the canvas follows the one before it.
    let settles = plan.pictures.is_some();
    if let Some(uses) = &plan.pictures {
        let passes = &mut *executor.passes;
        for picture in passes.ledger.begin(uses) {
            passes.left.extend(passes.pictures.remove(&picture));
        }
        making.extend(&uses.made);
    }
    let mut run = |executor: &mut GpuFrame<'_>| -> Result<(), JsValue> {
        for (index, pass) in plan.passes.iter().enumerate() {
            let (reads, write) = pass.textures();
            if let Some(texture) = write {
                if slots[texture as usize].is_none() {
                    let (width, height) = plan.textures[texture as usize];
                    let slot = match executor.pool().find(width, height) {
                        Some(slot) => slot,
                        None => {
                            let item = executor.create(width, height)?;
                            executor.pool().insert(width, height, item)
                        }
                    };
                    slots[texture as usize] = Some(slot);
                }
            }
            let texture = |slots: &[Option<usize>], executor: &mut GpuFrame<'_>, id: u32| {
                let slot = slots[id as usize].ok_or_else(|| {
                    fail("frame-render", format!("plan texture {id} read before it was drawn"))
                })?;
                Ok::<_, JsValue>(executor.pool().get(slot))
            };
            match pass {
                Pass::Scene {
                    scene,
                    target,
                    clear,
                    ..
                } => {
                    let target = match target {
                        Some(id) => Some(texture(&slots, executor, *id)?),
                        None => None,
                    };
                    let mut plan = HashMap::with_capacity(reads.len());
                    for id in &reads {
                        plan.insert(*id, texture(&slots, executor, *id)?);
                    }
                    let made = std::mem::take(&mut making);
                    executor.scene(scene, target.as_ref(), color(*clear), &plan, made, settles)?;
                }
                Pass::Capture {
                    source,
                    area,
                    input,
                } => {
                    let source = texture(&slots, executor, *source)?;
                    let input = texture(&slots, executor, *input)?;
                    executor.capture(&source, *area, &input)?;
                }
                Pass::Composite {
                    destination,
                    source,
                    coverage,
                    output,
                    origin,
                    mode,
                } => {
                    let inputs = [
                        texture(&slots, executor, *destination)?,
                        texture(&slots, executor, *source)?,
                        texture(&slots, executor, *coverage)?,
                    ];
                    let output = texture(&slots, executor, *output)?;
                    executor.composite(&inputs, &output, *origin, *mode);
                }
                Pass::Effect {
                    program,
                    input,
                    output,
                    frame,
                    parameters,
                } => {
                    let input = match input {
                        Some(id) => Some(texture(&slots, executor, *id)?),
                        None => None,
                    };
                    let output = texture(&slots, executor, *output)?;
                    let code = programs.get(*program).ok_or_else(|| {
                        fail(
                            "frame-scene",
                            format!("effect program {program} is not registered"),
                        )
                    })?;
                    executor.effect(
                        *program,
                        code,
                        input.as_ref(),
                        &output,
                        frame,
                        parameters,
                    )?;
                }
            }
            for id in reads.into_iter().chain(write) {
                if last[id as usize] == index {
                    if let Some(slot) = slots[id as usize] {
                        executor.pool().give(slot);
                    }
                }
            }
        }
        Ok(())
    };
    let result = run(executor);
    // Before a texture the held passes use can be destroyed.
    executor.flush();
    for texture in executor.pool().end_frame() {
        executor.destroy(texture);
    }
    // A picture made in a frame that failed may hold only a part of its shape.
    let mut gone = executor.passes.stamps.end_frame(result.is_ok());
    let passes = &mut *executor.passes;
    if settles {
        for picture in passes.ledger.end_frame(result.is_ok()) {
            passes.left.extend(passes.pictures.remove(&picture));
        }
        passes.clips.end_frame();
    }
    gone.append(&mut passes.left);
    // A scene that failed was not flushed.
    passes.return_small();
    gone.append(&mut passes.small.end_frame(KEEP_FRAMES));
    destroy_pictures(gone, Some(executor.renderer));
    executor.passes.images.end_frame(executor.renderer);
    if let Some(layers) = &executor.passes.layers {
        layers.end_frame();
    }
    result
}

/// The fullscreen triangle of effect passes and the copy of their input, which the Graphite
/// renderer draws with too.
const EFFECT_VERTEX: &str = include_str!("../../../assets/shaders/effect_vertex.wgsl");
const CAPTURE: &str = include_str!("../../../assets/shaders/effect_capture.wgsl");
const COMPOSITE: &str = include_str!("composite.wgsl");

#[derive(Clone)]
pub struct GpuTexture {
    texture: wgpu::Texture,
    view: wgpu::TextureView,
}

/// The picture of a blurred shape, or the texture kept of a picture of the view: a texture of
/// the surface's, and palettev's name for it.
struct Picture {
    texture: wgpu::Texture,
    image: ImageId,
}

/// Destroys pictures nothing submitted or held draws with, and lets `canvas` forget them when
/// it is the one that named them.
fn destroy_pictures(pictures: Vec<Picture>, mut canvas: Option<&mut Canvas<WGPURenderer>>) {
    for picture in pictures {
        if let Some(canvas) = canvas.as_deref_mut() {
            canvas.delete_image(picture.image);
        }
        picture.texture.destroy();
    }
}

/// How the pipelines of a surface are made before a frame draws with them.
#[derive(Clone)]
pub enum Ahead {
    /// They are not: each is made where it is first drawn. WebGL2 links a program where its
    /// pipeline is made, and wgpu 31 links one for every pipeline, whatever shaders two of
    /// them share: made ahead, the 87 palettev lists were 90 programs linked before the first
    /// frame of a sample that linked 13 for it without.
    Never,
    /// They are asked of the device inside a declaration, which the function opens with `true`
    /// and closes with `false`. The page compiles what is asked there beside the frames and
    /// hands the compiled pipeline to the draw that asks for the same again (`pipelines.ts`).
    /// What a declaration is handed draws nothing, and is dropped.
    Declared(js_sys::Function),
}

impl Ahead {
    /// Opens a declaration with `true` or closes it with `false`; `None` where there is none
    /// to open. Closing gives the number the page knows the declaration by: 0 for one that
    /// asked for nothing new, or that another is still open around.
    fn call(&self, open: bool) -> Option<u32> {
        match self {
            Self::Declared(declare) => declare
                .call1(&JsValue::NULL, &open.into())
                .ok()
                .map(|number| number.as_f64().unwrap_or(0.0) as u32),
            Self::Never => None,
        }
    }

    /// Runs `ask` inside a declaration, where the page takes them, and returns its number.
    /// Nothing `ask` makes is kept.
    fn declare(&self, ask: impl FnOnce()) -> u32 {
        if self.call(true).is_none() {
            return 0;
        }
        ask();
        self.call(false).unwrap_or(0)
    }

    /// Runs `open`, and has everything it declares be one declaration, whose number comes with
    /// what `open` returns.
    fn together<T>(&self, open: impl FnOnce() -> T) -> (T, u32) {
        let declaring = self.call(true).is_some();
        let opened = open();
        let number = if declaring { self.call(false) } else { None };
        (opened, number.unwrap_or(0))
    }
}

/// A fullscreen pass: what its pipeline is made of, and the pipeline from the first draw on.
struct GpuPass {
    label: &'static str,
    vertex: wgpu::ShaderModule,
    fragment: wgpu::ShaderModule,
    entry_point: String,
    /// The layouts of its bind groups, in order.
    groups: Vec<wgpu::BindGroupLayout>,
    layout: wgpu::PipelineLayout,
    pipeline: Option<wgpu::RenderPipeline>,
    /// The declaration that asked the page for the pipeline, or 0.
    declaration: u32,
}

impl GpuPass {
    fn new(
        device: &wgpu::Device,
        label: &'static str,
        vertex: wgpu::ShaderModule,
        fragment: wgpu::ShaderModule,
        entry_point: &str,
        groups: Vec<wgpu::BindGroupLayout>,
    ) -> Self {
        let layouts: Vec<_> = groups.iter().map(Some).collect();
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some(label),
            bind_group_layouts: &layouts,
            immediate_size: 0,
        });
        Self {
            label,
            vertex,
            fragment,
            entry_point: entry_point.into(),
            groups,
            layout,
            pipeline: None,
            declaration: 0,
        }
    }

    /// The pipeline, for a target of `format`. A declaration and a draw make it alike, so the
    /// page knows the one from the other.
    fn make(&self, device: &wgpu::Device, format: wgpu::TextureFormat) -> wgpu::RenderPipeline {
        device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some(self.label),
            layout: Some(&self.layout),
            vertex: wgpu::VertexState {
                module: &self.vertex,
                entry_point: Some("vertex"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: &self.fragment,
                entry_point: Some(&self.entry_point),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: None,
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        })
    }

    /// Asks the page for the pipeline ahead of the frame that draws with it.
    fn declare(&mut self, device: &wgpu::Device, format: wgpu::TextureFormat, ahead: &Ahead) {
        if self.pipeline.is_none() {
            self.declaration = ahead.declare(|| drop(self.make(device, format)));
        }
    }

    /// The pipeline to draw with, which is made now unless a draw had it before.
    fn ready(&mut self, device: &wgpu::Device, format: wgpu::TextureFormat) {
        if self.pipeline.is_none() {
            self.pipeline = Some(self.make(device, format));
        }
    }

    fn drawn(&self) -> &wgpu::RenderPipeline {
        self.pipeline.as_ref().expect("`ready` made the pipeline")
    }
}

/// Effect state of a surface.
pub struct GpuPasses {
    pub pool: Pool,
    pub fonts: Fonts,
    pub images: Images,
    layers: Option<LayerTextures>,
    stamps: Stamps<Stamp, Picture>,
    /// The textures wide blurs are drawn small in, and those the scene being drawn uses.
    small: Spares<Size, Picture>,
    small_used: Vec<(Size, Picture)>,
    /// What is kept of the view's pictures, the texture of each, and the textures no longer
    /// kept that the frame being drawn may still use.
    ledger: Ledger,
    pictures: HashMap<u32, Picture>,
    left: Vec<Picture>,
    clips: Clips<Path>,
    programs: HashMap<u32, GpuPass>,
    vertex: Option<wgpu::ShaderModule>,
    capture: Option<GpuPass>,
    composite: Option<GpuPass>,
    sampler: Option<wgpu::Sampler>,
    /// The format of the canvas, which every pass of the surface draws in.
    format: wgpu::TextureFormat,
    ahead: Ahead,
    /// The declaration of what the surface opened with, or 0.
    opened: u32,
    /// The device draws through GL: it runs programs as GLSL, whose uniform blocks std140 lays
    /// out.
    gl: bool,
    /// How palettev submits the frames of this surface (`web.rs`, `open`).
    pub slicing: Option<SubmissionSlicing>,
}

impl GpuPasses {
    pub fn new(device: &wgpu::Device, gl: bool, format: wgpu::TextureFormat, ahead: Ahead) -> Self {
        Self {
            pool: Pool::new(),
            fonts: Fonts::default(),
            images: Images::default(),
            layers: LayerTextures::new(device),
            stamps: Stamps::new(STAMPS, STAMP_BYTES, KEEP_STAMPS),
            small: Spares::default(),
            small_used: Vec::new(),
            ledger: Ledger::default(),
            pictures: HashMap::new(),
            left: Vec::new(),
            clips: Clips::default(),
            programs: HashMap::new(),
            vertex: None,
            capture: None,
            composite: None,
            sampler: None,
            format,
            ahead,
            opened: 0,
            gl,
            slicing: None,
        }
    }

    /// A palettev renderer that submits its frames as this surface does. Every canvas of the
    /// surface draws with one of these: the one it opens with and those that take its place.
    /// Each declares the pipelines palettev lists; for one that takes the place of another the
    /// page has them compiled already.
    pub fn renderer(&self, device: &wgpu::Device, queue: &wgpu::Queue) -> WGPURenderer {
        let mut renderer = WGPURenderer::new(device.clone(), queue.clone());
        renderer.set_submission_slicing(self.slicing);
        self.ahead.declare(|| renderer.warm(self.format));
        renderer
    }

    /// Runs `open`, and has what it declares be the one declaration the surface opens with:
    /// the first frame waits for the first pipelines of it.
    pub fn open<T>(&mut self, open: impl FnOnce(&mut Self) -> T) -> T {
        let ahead = self.ahead.clone();
        let (opened, number) = ahead.together(|| open(self));
        self.opened = number;
        opened
    }

    /// Declares the copy of what a backdrop filter reads, which a first frame may draw with:
    /// inside `open` and before palettev's own pipelines, so that it is among the first there.
    pub fn declare_capture(&mut self, device: &wgpu::Device) {
        let (format, ahead) = (self.format, self.ahead.clone());
        self.capture(device).declare(device, format, &ahead);
    }

    /// Declares the pass that puts a layer under a coverage mask, which no first frame needs:
    /// after `open`, as a declaration of its own that the frame which needs it waits for.
    pub fn declare_composite(&mut self, device: &wgpu::Device) {
        let (format, ahead) = (self.format, self.ahead.clone());
        self.composite(device).declare(device, format, &ahead);
    }

    /// The declarations a frame drawn now waits for: the one the surface opened with, and
    /// those of the passes of `plan`. The page tells which of them are still being compiled.
    pub fn awaited(&self, plan: Option<&Plan>) -> Vec<u32> {
        let mut numbers = vec![self.opened];
        for pass in plan.map_or(&[][..], |plan| &plan.passes) {
            let pass = match pass {
                Pass::Scene { .. } => None,
                Pass::Capture { .. } => self.capture.as_ref(),
                Pass::Composite { .. } => self.composite.as_ref(),
                Pass::Effect { program, .. } => self.programs.get(program),
            };
            numbers.extend(pass.map(|pass| pass.declaration));
        }
        numbers.sort_unstable();
        numbers.dedup();
        numbers.retain(|&number| number != 0);
        numbers
    }

    fn vertex(&mut self, device: &wgpu::Device) -> wgpu::ShaderModule {
        self.vertex
            .get_or_insert_with(|| {
                device.create_shader_module(wgpu::ShaderModuleDescriptor {
                    label: Some("Urivf effect vertex"),
                    source: wgpu::ShaderSource::Wgsl(EFFECT_VERTEX.into()),
                })
            })
            .clone()
    }

    /// The pass of program `id`, made of `wgsl` unless the surface has it.
    fn program(&mut self, device: &wgpu::Device, id: u32, wgsl: &Wgsl, std140: u32) -> &mut GpuPass {
        if !self.programs.contains_key(&id) {
            let vertex = self.vertex(device);
            let sized = self.gl.then(|| std140_blocks(&wgsl.source, std140)).flatten();
            let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("Urivf effect"),
                source: match sized {
                    Some(module) => wgpu::ShaderSource::Naga(std::borrow::Cow::Owned(module)),
                    None => wgpu::ShaderSource::Wgsl(wgsl.source.as_str().into()),
                },
            });
            let mut entries = Vec::new();
            if wgsl.texture {
                entries.push(texture_entry(0, true));
            }
            if wgsl.sampler {
                entries.push(wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                });
            }
            if wgsl.frame {
                entries.push(uniform_entry(2));
            }
            let mut groups = vec![device.create_bind_group_layout(
                &wgpu::BindGroupLayoutDescriptor {
                    label: Some("Urivf effect inputs"),
                    entries: &entries,
                },
            )];
            if wgsl.parameters > 0 {
                groups.push(device.create_bind_group_layout(
                    &wgpu::BindGroupLayoutDescriptor {
                        label: Some("Urivf effect parameters"),
                        entries: &[uniform_entry(0)],
                    },
                ));
            }
            let pass =
                GpuPass::new(device, "Urivf effect", vertex, module, &wgsl.entry_point, groups);
            self.programs.insert(id, pass);
        }
        self.programs.get_mut(&id).expect("made above")
    }

    /// Declares the pipeline of a program the surface was just given, so the page compiles it
    /// before a frame draws with it.
    pub fn declare_program(&mut self, device: &wgpu::Device, id: u32, wgsl: &Wgsl, std140: u32) {
        if let Ahead::Declared(_) = self.ahead {
            let (format, ahead) = (self.format, self.ahead.clone());
            self.program(device, id, wgsl, std140).declare(device, format, &ahead);
        }
    }

    fn capture(&mut self, device: &wgpu::Device) -> &mut GpuPass {
        self.capture.get_or_insert_with(|| {
            const LABEL: &str = "Urivf effect capture";
            let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some(LABEL),
                source: wgpu::ShaderSource::Wgsl(CAPTURE.into()),
            });
            let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some(LABEL),
                entries: &[texture_entry(0, false), uniform_entry(1)],
            });
            GpuPass::new(device, LABEL, module.clone(), module, "fragment", vec![layout])
        })
    }

    fn composite(&mut self, device: &wgpu::Device) -> &mut GpuPass {
        self.composite.get_or_insert_with(|| {
            const LABEL: &str = "Urivf coverage composite";
            let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some(LABEL),
                source: wgpu::ShaderSource::Wgsl(COMPOSITE.into()),
            });
            let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some(LABEL),
                entries: &[
                    texture_entry(0, false),
                    texture_entry(1, false),
                    texture_entry(2, false),
                    uniform_entry(3),
                ],
            });
            GpuPass::new(device, LABEL, module.clone(), module, "fragment", vec![layout])
        })
    }

    /// Puts a new canvas in place of one whose glyph atlas or fonts outgrew their bounds. Call
    /// it between frames, when the old one holds no draws.
    pub fn renew(
        &mut self,
        canvas: &mut Canvas<WGPURenderer>,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
    ) -> Result<(), JsValue> {
        if atlas_bytes(canvas) <= ATLAS_BYTES && self.fonts.left_bytes() <= LEFT_FONT_BYTES {
            return Ok(());
        }
        // A staged frame draws with textures of the old canvas: the frame after it renews.
        if self.ledger.promised() {
            return Ok(());
        }
        self.fonts = Fonts::default();
        // On a phone's GPU a canvas that submitted its passes together drew with the vertices
        // of an earlier flush (`web.rs`, `one_pass_a_submit`).
        *canvas = self
            .fonts
            .canvas(self.renderer(device, queue))
            .map_err(|error| fail("frame-render", error))?;
        // The names were the old canvas's.
        self.images.ids.clear();
        destroy_pictures(self.stamps.clear(), None);
        destroy_pictures(self.all_small(), None);
        destroy_pictures(self.all_pictures(), None);
        Ok(())
    }

    /// The textures of wide blurs, which are no longer kept.
    fn all_small(&mut self) -> Vec<Picture> {
        self.return_small();
        self.small.clear()
    }

    /// The scene that drew with the textures of wide blurs was flushed: the next may take them.
    fn return_small(&mut self) {
        for (size, picture) in self.small_used.drain(..) {
            self.small.give(size, picture);
        }
    }

    /// Lets go of the pictures of blurred shapes: the target they were made for is another.
    /// Call it between frames.
    pub fn drop_stamps(&mut self, canvas: &mut Canvas<WGPURenderer>) {
        destroy_pictures(self.stamps.clear(), Some(canvas));
    }

    /// Lets go of the textures kept of the view's pictures, before a frame for a target of
    /// another size is staged: the bytes they may take are another count.
    pub fn drop_pictures(&mut self, canvas: &mut Canvas<WGPURenderer>) {
        destroy_pictures(self.all_pictures(), Some(canvas));
    }

    /// The textures kept of the view's pictures, which the ledger forgets.
    fn all_pictures(&mut self) -> Vec<Picture> {
        self.ledger.clear();
        let mut all = std::mem::take(&mut self.left);
        all.extend(self.pictures.drain().map(|(_, picture)| picture));
        all
    }

    /// What frames read to choose how they draw their pictures.
    pub fn ledger(&self) -> &Ledger {
        &self.ledger
    }

    /// Lets go of the texture kept of a picture the view released. Call it between frames:
    /// the frames the GPU has keep what they draw with.
    pub fn forget_picture(&mut self, canvas: &mut Canvas<WGPURenderer>, picture: u32) {
        self.ledger.forget(picture);
        let gone = self.pictures.remove(&picture).into_iter().collect();
        destroy_pictures(gone, Some(canvas));
    }

    /// What `Ledger::stats` tells of the textures kept of the view's pictures.
    pub fn picture_stats(&self) -> [f64; 18] {
        self.ledger.stats()
    }

    /// Clips put off their place since the surface was opened (`clips.rs`).
    pub fn clips_shifted(&self) -> f64 {
        self.clips.shifted() as f64
    }

    /// `[pictures of blurred shapes kept, their bytes, shapes drawn from a picture, pictures
    /// made, shapes blurred anew]`, the last three counted since the surface was opened.
    pub fn stamp_stats(&self) -> [f64; 5] {
        let [drawn, made, blurred] = self.stamps.counts.map(|count| count as f64);
        [self.stamps.len() as f64, self.stamps.bytes() as f64, drawn, made, blurred]
    }

    /// Forgets the pipeline of a program registered again.
    pub fn forget(&mut self, id: u32) {
        self.programs.remove(&id);
    }
}

impl Drop for GpuPasses {
    fn drop(&mut self) {
        // The canvas goes with the surface.
        destroy_pictures(self.stamps.clear(), None);
        destroy_pictures(self.all_small(), None);
        destroy_pictures(self.all_pictures(), None);
    }
}

/// A frame: the passes of one plan, and the texture its last pass draws.
pub struct GpuFrame<'a> {
    pub device: &'a wgpu::Device,
    pub queue: &'a wgpu::Queue,
    /// Draws the scene passes, one flush each.
    pub renderer: &'a mut Canvas<WGPURenderer>,
    pub passes: &'a mut GpuPasses,
    /// The surface's images by the identity a scene names them by.
    pub textures: &'a HashMap<u64, wgpu::Texture>,
    pub format: wgpu::TextureFormat,
    /// The target of the last pass, the canvas texture or the texture of a capture, and its
    /// width and height.
    pub canvas: &'a wgpu::TextureView,
    pub size: (u32, u32),
    /// Passes not yet submitted. They go to the queue together and in order: a submit of its
    /// own for each pass costs the GPU process more than the pass, and a frame with one
    /// backdrop blur has five of them.
    ///
    /// On WebGPU a scene is the first of them: what is held goes to the queue before palettev
    /// is flushed. palettev fills the same vertex, index and uniform buffers for every flush,
    /// so scenes submitted together should draw alike. On the WebGPU of an Adreno 8xx
    /// (Android 17, WebView 159) they lose triangles of glyphs and shapes, and every scene
    /// submitted apart is whole. So is each of a scene's own passes there, which is why
    /// palettev submits them one by one (`web.rs`, `one_pass_a_submit`), and those submits
    /// must follow the passes the scene reads. WebGL2 draws the scenes whole as they are.
    pub held: Vec<wgpu::CommandBuffer>,
}

/// `source` for a device that runs it as GLSL, or `None` when its blocks need no change or it
/// does not parse, which the device then reports itself.
///
/// wgpu's GL backend declares each uniform struct in a std140 block, without the `@align` and
/// `@size` of its members. std140 also gives each column of a two-row matrix 16 bytes, and it
/// ends every block on a 16-byte step, which wgpu asks of the struct's size. So the parameter
/// block at 1/0 gets its std140 size, `parameters` bytes, and any other block is rounded up.
/// A pass binds the std140 bytes its frame carries; see `GpuFrame::effect`.
fn std140_blocks(source: &str, parameters: u32) -> Option<wgpu::naga::Module> {
    use wgpu::naga::{AddressSpace, Type, TypeInner};
    let mut module = wgpu::naga::front::wgsl::parse_str(source).ok()?;
    let blocks: Vec<_> = module
        .global_variables
        .iter()
        .filter(|(_, variable)| variable.space == AddressSpace::Uniform)
        .map(|(_, variable)| {
            let parameters = variable
                .binding
                .as_ref()
                .is_some_and(|binding| (binding.group, binding.binding) == (1, 0))
                .then_some(parameters);
            (variable.ty, parameters.unwrap_or(0))
        })
        .collect();
    let mut changed = false;
    for (handle, std140) in blocks {
        let block = &module.types[handle];
        let TypeInner::Struct { ref members, span } = block.inner else {
            continue;
        };
        let size = span.max(std140).next_multiple_of(16);
        if size == span {
            continue;
        }
        let sized = Type {
            name: block.name.clone(),
            inner: TypeInner::Struct {
                members: members.clone(),
                span: size,
            },
        };
        if module.types.get(&sized).is_none() {
            module.types.replace(handle, sized);
            changed = true;
        }
    }
    changed.then_some(module)
}

fn uniform_entry(binding: u32) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility: wgpu::ShaderStages::FRAGMENT,
        ty: wgpu::BindingType::Buffer {
            ty: wgpu::BufferBindingType::Uniform,
            has_dynamic_offset: false,
            min_binding_size: None,
        },
        count: None,
    }
}

fn texture_entry(binding: u32, filterable: bool) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility: wgpu::ShaderStages::FRAGMENT,
        ty: wgpu::BindingType::Texture {
            sample_type: wgpu::TextureSampleType::Float { filterable },
            view_dimension: wgpu::TextureViewDimension::D2,
            multisampled: false,
        },
        count: None,
    }
}

impl GpuFrame<'_> {
    fn uniform(&self, bytes: &[u8]) -> wgpu::Buffer {
        // Uniform bindings are sized in 16-byte steps.
        let size = bytes.len().max(16).next_multiple_of(16);
        let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Urivf effect uniforms"),
            size: size as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let mut padded = bytes.to_vec();
        padded.resize(size, 0);
        self.queue.write_buffer(&buffer, 0, &padded);
        buffer
    }

    /// Encodes one fullscreen draw into `output`.
    fn draw(
        &self,
        label: &str,
        output: &wgpu::TextureView,
        pipeline: &wgpu::RenderPipeline,
        groups: &[&wgpu::BindGroup],
    ) -> wgpu::CommandBuffer {
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some(label) });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some(label),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: output,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(pipeline);
            for (index, group) in groups.iter().enumerate() {
                pass.set_bind_group(index as u32, Some(*group), &[]);
            }
            pass.draw(0..3, 0..1);
        }
        encoder.finish()
    }
}

impl GpuFrame<'_> {
    fn pool(&mut self) -> &mut Pool {
        &mut self.passes.pool
    }

    fn create(&mut self, width: u32, height: u32) -> Result<GpuTexture, JsValue> {
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Urivf palettev pass"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            // Scenes and effects draw it alike.
            format: self.format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
            texture_binding_view_dimension: None,
        });
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        Ok(GpuTexture { texture, view })
    }

    fn destroy(&mut self, texture: GpuTexture) {
        self.passes.images.forget(self.renderer, &texture.texture);
        texture.texture.destroy();
    }

    /// Hands the GPU whatever the passes so far still hold back.
    fn flush(&mut self) {
        if !self.held.is_empty() {
            self.queue.submit(self.held.drain(..));
        }
    }

    /// Draws a scene into `target`, or the canvas. `plan` holds the plan textures it samples.
    /// `made` are the pictures whose texture the frame makes, which ride on this scene's
    /// flush: each is drawn into its texture before the scene, which may then draw with it.
    /// `settles` puts the clips that moved since the frame before by where that frame put them
    /// (`clips.rs`).
    fn scene(
        &mut self,
        scene: &DrawList,
        target: Option<&GpuTexture>,
        clear: Color,
        plan: &HashMap<u32, GpuTexture>,
        made: Vec<&Made>,
        settles: bool,
    ) -> Result<(), JsValue> {
        let mut images = Vec::new();
        for step in scene.steps() {
            if let Step::Draw(Draw { ink, .. }) = step {
                images.extend(self.sampled(ink, plan)?);
            }
        }
        let mut keeps = Vec::with_capacity(made.len());
        for made in made {
            let mut images = Vec::new();
            for step in made.list.steps() {
                if let Step::Draw(Draw { ink, .. }) = step {
                    // A picture kept draws no texture of the frame's own.
                    images.extend(self.sampled(ink, &HashMap::new())?);
                }
            }
            let size = (made.bounds.width() as u32, made.bounds.height() as u32);
            keeps.push((made, self.picture(made.picture, size)?, size, images));
        }
        let mut lost = 0;
        // WebGL2 links a program for each pair of palettev's vertex and fragment functions the
        // first time a draw needs it, and waits for it: a tenth of a second, or half of one
        // where the browser has not kept the program. Drawing into an image takes another
        // vertex function than drawing a frame, so each texture is drawn there as a frame of
        // its own, top-down, with the programs the scenes have linked.
        if self.passes.gl {
            for (made, _, size, images) in keeps.drain(..) {
                let Some(view) = self.passes.pictures.get(&made.picture).map(|kept| {
                    kept.texture
                        .create_view(&wgpu::TextureViewDescriptor::default())
                }) else {
                    continue;
                };
                let small = self.small(made.list.steps())?;
                let canvas = &mut *self.renderer;
                canvas.set_size(size.0, size.1, 1.0);
                let mut replay = Replay {
                    canvas,
                    images: images.into_iter(),
                    fonts: &mut self.passes.fonts,
                    stores: Vec::new(),
                    lost: 0,
                    kept: HashMap::new(),
                    small,
                    pictures: &self.passes.pictures,
                    clips: None,
                    size,
                    cuts: 0,
                };
                replay.reduce(made.list.steps());
                replay
                    .canvas
                    .clear_rect(0, 0, size.0, size.1, Color::rgba(0, 0, 0, 0));
                replay.run(made.list.steps());
                lost += replay.lost;
                self.held.extend(self.renderer.flush_to_output(WGPURenderOutput {
                    view,
                    width: size.0,
                    height: size.1,
                    format: PICTURE_FORMAT,
                }));
                self.passes.return_small();
            }
        }
        let (view, (width, height)) = match target {
            Some(GpuTexture { texture, view }) => (view, (texture.width(), texture.height())),
            None => (self.canvas, self.size),
        };
        let (kept, made) = self.stamps(scene, width, height)?;
        let mut smalls = Vec::with_capacity(keeps.len());
        for (made, ..) in &keeps {
            smalls.push(self.small(made.list.steps())?);
        }
        let small = self.small(scene.steps())?;
        if let Some(layers) = &self.passes.layers {
            layers.record();
        }
        let canvas = &mut *self.renderer;
        canvas.set_size(width, height, 1.0);
        for ((made, picture, size, images), small) in keeps.into_iter().zip(smalls) {
            let mut replay = Replay {
                canvas: &mut *canvas,
                images: images.into_iter(),
                fonts: &mut self.passes.fonts,
                stores: Vec::new(),
                lost: 0,
                // Its blurred shapes are blurred this once.
                kept: HashMap::new(),
                small,
                pictures: &self.passes.pictures,
                // And its clips lie where they lie: the texture is the picture at rest.
                clips: None,
                size,
                cuts: 0,
            };
            replay.reduce(made.list.steps());
            replay.keep(made.list.steps(), picture, size);
            lost += replay.lost;
        }
        let mut replay = Replay {
            canvas,
            images: images.into_iter(),
            fonts: &mut self.passes.fonts,
            stores: Vec::new(),
            lost: 0,
            kept,
            small,
            pictures: &self.passes.pictures,
            clips: settles.then_some(&mut self.passes.clips),
            size: (width, height),
            cuts: 0,
        };
        for step in made {
            if let [Step::Layer(layer), Step::Draw(draw), ..] = &scene.steps()[step..] {
                replay.fill(layer, draw, replay.kept[&step]);
            }
        }
        replay.reduce(scene.steps());
        // The target is cleared once the textures the scene draws with are drawn: the GPU then
        // draws the scene in one pass, and does not store the cleared target to load it again.
        //
        // The content a layer blends with is read from a texture palettev draws, so such a
        // scene is drawn in a layer over all of the target.
        let apart = scene.reads_target();
        let ground = if apart {
            Color::rgba(0, 0, 0, 0)
        } else {
            clear
        };
        replay.canvas.clear_rect(0, 0, width, height, ground);
        if apart {
            replay.cut(None);
            replay.place(Affine::IDENTITY);
            replay.canvas.set_global_alpha(1.0);
            join(replay.canvas, BlendMode::default());
            replay.open(&LayerEffects::new());
            replay.canvas.clear_rect(0, 0, width, height, clear);
        }
        replay.run(scene.steps());
        if apart {
            replay.canvas.end_layer();
        }
        replay.ask_again();
        lost += replay.lost;
        if !self.passes.gl {
            self.flush();
        }
        self.held.extend(self.renderer.flush_to_output(WGPURenderOutput {
            view: view.clone(),
            width,
            height,
            format: self.format,
        }));
        if let Some(layers) = &self.passes.layers {
            layers.flushed();
        }
        self.passes.return_small();
        if lost > 0 {
            // The list stays below the budget, so the textures are larger than its count.
            return Err(fail(
                "frame-render",
                format!("{lost} layers did not fit in {LAYER_BYTES} bytes of texture"),
            ));
        }
        Ok(())
    }

    /// The textures the wide blurs of a list are drawn small in, by the step of each one's
    /// layer, until the scene is flushed.
    fn small(&mut self, steps: &[Step]) -> Result<Small, JsValue> {
        let mut small = Small::new();
        for (index, step) in steps.iter().enumerate() {
            let Step::Layer(Layer {
                reduced: Some(reduced),
                ..
            }) = step
            else {
                continue;
            };
            let size = reduced.size();
            let mut take = || -> Result<ImageId, JsValue> {
                let picture = match self.passes.small.take(&size) {
                    Some(picture) => picture,
                    // palettev draws and blurs in a texture bottom-up, and stretches it.
                    None => self.texture(
                        "Urivf palettev wide blur",
                        size,
                        ImageFlags::PREMULTIPLIED | ImageFlags::FLIP_Y,
                    )?,
                };
                let image = picture.image;
                self.passes.small_used.push((size, picture));
                Ok(image)
            };
            small.insert(index, [take()?, take()?]);
        }
        Ok(small)
    }

    /// A texture palettev draws into and samples, with its name for it. The label keeps it
    /// apart from the textures palettev makes for its layers.
    fn texture(
        &mut self,
        label: &str,
        (width, height): Size,
        flags: ImageFlags,
    ) -> Result<Picture, JsValue> {
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some(label),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: PICTURE_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
            texture_binding_view_dimension: None,
        });
        let info = ImageInfo::new(flags, width as usize, height as usize, PixelFormat::Rgba8);
        let named = self
            .renderer
            .create_image_from_native_texture(texture.clone(), info);
        match named {
            Ok(image) => Ok(Picture { texture, image }),
            Err(error) => {
                texture.destroy();
                Err(fail("frame-render", error))
            }
        }
    }

    /// The pictures the blurred shapes of a scene are drawn from, by the step of each one's
    /// layer, and the steps whose picture is new and still to be drawn. The others are blurred
    /// as the list says.
    fn stamps(
        &mut self,
        scene: &DrawList,
        width: u32,
        height: u32,
    ) -> Result<(HashMap<usize, ImageId>, Vec<usize>), JsValue> {
        let steps = scene.steps();
        let target = Rect::new(0.0, 0.0, width.into(), height.into());
        let (mut kept, mut made) = (HashMap::new(), Vec::new());
        for (index, step) in steps.iter().enumerate() {
            let Step::Layer(Layer {
                stamp: Some(stamp),
                bounds,
                ..
            }) = step
            else {
                continue;
            };
            // palettev puts the store of a layer that reaches past the target elsewhere.
            let after = steps.get(index + 1..index + 3);
            let placed = matches!(after, Some([Step::Draw(_), Step::EndLayer]))
                && target.contains_rect(*bounds);
            if !placed {
                continue;
            }
            if let Some(picture) = self.passes.stamps.find(stamp) {
                kept.insert(index, picture.image);
                continue;
            }
            let size = (bounds.width() as u32, bounds.height() as u32);
            let bytes = size.0 as usize * size.1 as usize * STAMP_PIXEL_BYTES;
            if !self.passes.stamps.admit(*stamp, bytes) {
                continue;
            }
            // palettev draws into a texture bottom-up, and a pixel of the picture is a pixel of
            // the target.
            let flags = ImageFlags::PREMULTIPLIED | ImageFlags::FLIP_Y | ImageFlags::NEAREST;
            let picture = self.texture("Urivf palettev blurred shape", size, flags)?;
            let image = picture.image;
            self.passes.stamps.keep(*stamp, picture, bytes);
            kept.insert(index, image);
            made.push(index);
        }
        Ok((kept, made))
    }

    /// Makes the texture a frame keeps of a picture, which the ledger already counts, and
    /// returns palettev's name for it.
    fn picture(&mut self, picture: u32, size: (u32, u32)) -> Result<ImageId, JsValue> {
        // palettev draws into an image bottom-up, and a pixel of the texture is a pixel of the
        // target. WebGL2 draws the texture as a frame, top-down (`scene`).
        let mut flags = ImageFlags::PREMULTIPLIED | ImageFlags::NEAREST;
        flags.set(ImageFlags::FLIP_Y, !self.passes.gl);
        let kept = self.texture("Urivf palettev picture", size, flags)?;
        let image = kept.image;
        self.passes.left.extend(self.passes.pictures.insert(picture, kept));
        Ok(image)
    }

    /// The image a textured ink samples, registered with palettev.
    fn sampled(
        &mut self,
        ink: &Ink,
        plan: &HashMap<u32, GpuTexture>,
    ) -> Result<Option<Sampled>, JsValue> {
        let Ink::Texture {
            texture: id,
            region,
            repeat,
            nearest,
            ..
        } = ink
        else {
            return Ok(None);
        };
        let source = if *id >= PLAN_TEXTURES {
            plan.get(&((*id - PLAN_TEXTURES) as u32))
                .map(|texture| &texture.texture)
        } else {
            self.textures.get(id)
        };
        let source = source
            .ok_or_else(|| fail("frame-render", format!("the surface holds no texture {id}")))?
            .clone();
        let mut flags = ImageFlags::empty();
        flags.set(ImageFlags::REPEAT_X, repeat.0);
        flags.set(ImageFlags::REPEAT_Y, repeat.1);
        flags.set(ImageFlags::NEAREST, *nearest);
        let texture = match *region {
            Some(part) if part != [0, 0, source.width() as u16, source.height() as u16] => {
                flags |= ImageFlags::FLIP_Y;
                self.region(&source, part, *id < PLAN_TEXTURES)?
            }
            _ => source,
        };
        self.passes
            .images
            .sample(self.renderer, &texture, flags)
            .map(Some)
    }

    /// The pixels `part` (left, top, right, bottom) of a texture in one of its own, bottom-up.
    /// An image keeps its parts while they are drawn; a plan texture holds other pixels in the
    /// next frame.
    fn region(
        &mut self,
        source: &wgpu::Texture,
        part: [u16; 4],
        keep: bool,
    ) -> Result<wgpu::Texture, JsValue> {
        let [x0, y0, x1, y1] = part.map(i32::from);
        let area = Area::new(x0, y0, x1, y1);
        let key = (source.clone(), part);
        let frame = self.passes.images.frame;
        if let Some(region) = self.passes.images.regions.get_mut(&key) {
            region.used = frame;
            return Ok(region.part.texture.clone());
        }
        let copy = if keep {
            self.create(area.width(), area.height())?
        } else {
            let (width, height) = (area.width(), area.height());
            let slot = match self.pool().find(width, height) {
                Some(slot) => slot,
                None => {
                    let item = self.create(width, height)?;
                    self.pool().insert(width, height, item)
                }
            };
            self.pool().get(slot)
        };
        let view = source.create_view(&wgpu::TextureViewDescriptor::default());
        self.capture(
            &GpuTexture {
                texture: source.clone(),
                view,
            },
            area,
            &copy,
        )?;
        let texture = copy.texture.clone();
        if keep {
            self.passes.images.regions.insert(
                key,
                Region {
                    part: copy,
                    used: frame,
                },
            );
        }
        Ok(texture)
    }

    /// Copies `area` of `source` into `input`, which is its size, bottom-up.
    fn capture(
        &mut self,
        source: &GpuTexture,
        area: Area,
        input: &GpuTexture,
    ) -> Result<(), JsValue> {
        self.passes.capture(self.device).ready(self.device, self.format);
        let mut corner = Vec::with_capacity(16);
        for value in [area.x0, area.y1, 0, 0] {
            corner.extend_from_slice(&value.to_le_bytes());
        }
        let buffer = self.uniform(&corner);
        let pass = self.passes.capture.as_ref().expect("made above");
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Urivf effect capture"),
            layout: &pass.groups[0],
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&source.view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: buffer.as_entire_binding(),
                },
            ],
        });
        let commands = self.draw("Urivf effect capture", &input.view, pass.drawn(), &[&group]);
        self.held.push(commands);
        Ok(())
    }

    fn composite(
        &mut self,
        inputs: &[GpuTexture; 3],
        output: &GpuTexture,
        origin: [i32; 2],
        mode: i32,
    ) {
        const LABEL: &str = "Urivf coverage composite";
        self.passes.composite(self.device).ready(self.device, self.format);
        let mut bytes = [0; 16];
        for (chunk, value) in bytes.chunks_exact_mut(4).zip([origin[0], origin[1], mode]) {
            chunk.copy_from_slice(&value.to_le_bytes());
        }
        let buffer = self.uniform(&bytes);
        let pass = self.passes.composite.as_ref().expect("made above");
        let input = |i: usize| wgpu::BindGroupEntry {
            binding: i as u32,
            resource: wgpu::BindingResource::TextureView(&inputs[i].view),
        };
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some(LABEL),
            layout: &pass.groups[0],
            entries: &[
                input(0),
                input(1),
                input(2),
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: buffer.as_entire_binding(),
                },
            ],
        });
        let commands = self.draw(LABEL, &output.view, pass.drawn(), &[&group]);
        self.held.push(commands);
    }

    fn effect(
        &mut self,
        id: u32,
        program: &Program,
        input: Option<&GpuTexture>,
        output: &GpuTexture,
        frame: &[u8],
        parameters: &[u8],
    ) -> Result<(), JsValue> {
        let wgsl = program
            .wgsl
            .as_ref()
            .ok_or_else(|| fail("frame-scene", format!("effect program {id} has no WGSL")))?;
        self.passes
            .program(self.device, id, wgsl, program.std140)
            .ready(self.device, self.format);
        if self.passes.sampler.is_none() {
            self.passes.sampler = Some(self.device.create_sampler(&wgpu::SamplerDescriptor {
                label: Some("Urivf effect input"),
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                ..Default::default()
            }));
        }
        let frame_buffer = wgsl.frame.then(|| self.uniform(frame));
        // `parameters` is the std140 block, which a GLSL program reads as it is.
        let parameter_buffer = (wgsl.parameters > 0).then(|| {
            if self.passes.gl {
                self.uniform(parameters)
            } else {
                self.uniform(&program.wgsl_block(parameters))
            }
        });
        let compiled = &self.passes.programs[&id];
        let sampler = self.passes.sampler.as_ref().unwrap();
        let mut entries = Vec::new();
        if wgsl.texture {
            let input = input.ok_or_else(|| {
                fail("frame-scene", format!("effect program {id} reads an input it has not"))
            })?;
            entries.push(wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::TextureView(&input.view),
            });
        }
        if wgsl.sampler {
            entries.push(wgpu::BindGroupEntry {
                binding: 1,
                resource: wgpu::BindingResource::Sampler(sampler),
            });
        }
        if let Some(buffer) = &frame_buffer {
            entries.push(wgpu::BindGroupEntry {
                binding: 2,
                resource: buffer.as_entire_binding(),
            });
        }
        let group0 = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Urivf effect inputs"),
            layout: &compiled.groups[0],
            entries: &entries,
        });
        let group1 = match (compiled.groups.get(1), &parameter_buffer) {
            (Some(layout), Some(buffer)) => {
                Some(self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("Urivf effect parameters"),
                    layout,
                    entries: &[wgpu::BindGroupEntry {
                        binding: 0,
                        resource: buffer.as_entire_binding(),
                    }],
                }))
            }
            _ => None,
        };
        let mut groups = vec![&group0];
        groups.extend(group1.as_ref());
        let commands = self.draw("Urivf effect", &output.view, compiled.drawn(), &groups);
        self.held.push(commands);
        Ok(())
    }
}
