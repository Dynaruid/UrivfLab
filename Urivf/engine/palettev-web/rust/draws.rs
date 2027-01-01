// SPDX-License-Identifier: BSD-3-Clause
//! What one scene pass draws, recorded while a frame is staged.
//!
//! palettev keeps every draw on its canvas until the canvas is flushed, and nothing takes one
//! back. A frame may still be refused or discarded after it is staged, so its draws are kept
//! here and reach the canvas only when the frame is presented (`passes.rs`).
//!
//! The list also settles, in numbers a test can read, how palettev is to draw each thing:
//!
//! - Clips to upright rectangles become one scissor carried by every draw, so that they cost
//!   nothing. Other clips are steps of their own.
//! - A blend mode the GPU's blend stage computes is a property of the draw. One that reads the
//!   content under it is a layer, which palettev blends in a pass of its own.
//! - A layer is as large as what was drawn in it. One that holds a single draw is that draw,
//!   with the layer's opacity and blend mode, and one that changes nothing goes unless a blend
//!   mode inside it is to see the layer's content alone.
//! - Gradients have their local matrix folded in, and images keep only a matrix that moves and
//!   stretches them, because palettev places an image with nothing else.
//! - A shadow is two ramps over the edge of a rounded rectangle (`shadow.rs`), and a blurred
//!   shape a layer with a Gaussian. A small one that only moves and grows alike both ways is
//!   drawn in whole pixels of the target, and its layer says what it looks like (`Stamp`), so
//!   that a surface may keep the picture and put it wherever the same one shows again. A wide
//!   one is drawn small and stretched (`reduced.rs`), and a clip around nothing else is the
//!   outline its picture fills.
//! - Upright text comes from palettev's glyph atlas, placed in pixels of the target. palettev
//!   copies the atlas pixel by pixel, so a transform would only move glyphs off their pixels.
//!   Large, turned, leaning, widened and stroked text is a path (`outline.rs`).
//! - A picture the surface keeps a texture of is that texture, put at whole pixels
//!   (`pictures.rs`).

use kurbo::{Affine, Cap, Join, Point, Rect, Shape as _, Stroke, Vec2};
use peniko::{BlendMode, Compose, Extend, FontData, GradientKind, ImageQuality, Mix};

use crate::geometry::{FillRule, RoundedRect};
use crate::outline::{self, Cut};
use crate::reduced::{Outline, Reduced};
use crate::scene::{Glyphs, Shape, Sink, SinkBrush, Style};
use crate::shadow::{BlurredShape, Ramp, Shadow};

/// More pixels than any target has: where a list without a size may draw.
const EVERYWHERE: Rect = Rect::new(-1e9, -1e9, 1e9, 1e9);
/// Standard deviations a Gaussian reaches: 99.7% of it lies within.
pub const REACH: f64 = 3.0;
/// A blur of fewer device pixels changes nothing (`SkBlurImageFilter`).
const NO_BLUR: f64 = 0.03;
/// palettev allocates a layer in steps of this many pixels, with a byte of stencil beside the
/// four of color.
const LAYER_STEP: f64 = 64.0;
const LAYER_PIXEL_BYTES: f64 = 5.0;
/// palettev draws a linear ramp no shorter than one unit of the space it is drawn in.
const SHORTEST_RAMP: f64 = 16.0;
/// Pixels an em takes at most in palettev's glyph atlas.
const ATLAS_EM: f64 = 92.0;
/// Pixels an em takes from which Skia no longer fits text to the rows of the target
/// (`kLargeDFFontSize`).
const LOOSE_EM: f64 = 162.0;
/// Text this small leaves no mark.
const SMALLEST_EM: f64 = 0.1;
/// Pixels to a side of the largest blurred shape a surface keeps the picture of.
const STAMP_SIDE: f64 = 256.0;
/// Pixels past which a single-precision number no longer counts every one.
const WHOLE_PIXELS: f64 = 16_777_216.0;

/// A color at an offset, not premultiplied.
pub type Stop = (f32, [f32; 4]);

/// What fills a shape, in the shape's local space.
#[derive(Debug, Clone, PartialEq)]
pub enum Ink {
    /// Non-premultiplied ARGB.
    Solid(u32),
    Linear {
        from: Point,
        to: Point,
        stops: Vec<Stop>,
    },
    /// Between two circles, mapped to the shape's space by `matrix`.
    Radial {
        from: (Point, f64),
        to: (Point, f64),
        matrix: Affine,
        stops: Vec<Stop>,
    },
    /// Around a point, offsets in turns clockwise from the x axis.
    Sweep {
        center: Point,
        matrix: Affine,
        stops: Vec<Stop>,
    },
    /// One color, fading out over the edge of a rounded rectangle.
    Edge(Ramp),
    Texture {
        texture: u64,
        /// The part of the texture sampled, or the whole texture.
        region: Option<[u16; 4]>,
        repeat: (bool, bool),
        nearest: bool,
        /// Moves and stretches the texture's pixels, without turning or flipping them.
        origin: Point,
        scale: Vec2,
    },
}

/// A shape filled or stroked.
#[derive(Debug, Clone, PartialEq)]
pub struct Draw {
    pub transform: Affine,
    pub shape: Shape,
    pub ink: Ink,
    pub alpha: f32,
    /// `None` fills. Only a transform that keeps the stroke's outline a stroke carries one.
    pub stroke: Option<Stroke>,
    pub rule: FillRule,
    pub anti_alias: bool,
    /// The upright part of the target the draw is kept to; `None` for all of it.
    pub scissor: Option<Rect>,
    /// Never one that reads the content under it.
    pub blend: BlendMode,
}

/// Upright glyphs of one font, size and color, from palettev's glyph atlas.
#[derive(Debug, Clone, PartialEq)]
pub struct Text {
    pub font: FontData,
    /// Normalized variation coordinates of a variable font.
    pub coords: Vec<i16>,
    /// Pixels of the target an em takes.
    pub size: f32,
    /// `[id, x, y]` of each glyph, in pixels of the target.
    pub glyphs: Vec<(u16, f32, f32)>,
    /// Non-premultiplied ARGB.
    pub color: u32,
    pub alpha: f32,
    pub scissor: Option<Rect>,
    /// Never one that reads the content under it.
    pub blend: BlendMode,
}

impl Text {
    /// The same text as a path, for a glyph the atlas has no room for.
    pub fn outlined(&self) -> Draw {
        let cut = Cut {
            size: self.size,
            fitted: true,
            lean: 0.0,
            bold: 0.0,
        };
        let placed = self
            .glyphs
            .iter()
            .map(|&(glyph, x, y)| (glyph, Affine::translate((f64::from(x), f64::from(y)))));
        Draw {
            transform: Affine::IDENTITY,
            shape: Shape::Path(outline::joined(&self.font, &self.coords, cut, placed)),
            ink: Ink::Solid(self.color),
            alpha: self.alpha,
            stroke: None,
            rule: FillRule::NonZero,
            anti_alias: true,
            scissor: self.scissor,
            blend: self.blend,
        }
    }
}

/// A group drawn apart and composited as one picture.
#[derive(Debug, Clone, PartialEq)]
pub struct Layer {
    /// The whole pixels of the target the finished layer covers.
    pub bounds: Rect,
    pub scissor: Option<Rect>,
    pub blend: BlendMode,
    pub opacity: f32,
    /// Deviations of the Gaussian over the content, in pixels across and down.
    pub blur: Option<(f64, f64)>,
    /// What the layer looks like, when it holds one small blurred shape. Two layers with the
    /// same stamp get the same numbers from palettev, from their first pixel on.
    pub stamp: Option<Stamp>,
    /// How the layer is drawn small, when it holds one shape under a wide blur: the draw and
    /// the end of the layer are the two steps after it. Such a layer has no stamp.
    pub reduced: Option<Reduced>,
}

/// The look of a blurred shape, wherever among the whole pixels of a target it lies.
///
/// Every number is the one palettev is given: nothing is rounded to make two shapes alike.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Stamp {
    /// The edges of the shape, counted from the whole pixel before its first corner, and the
    /// radius of its corners: the bits of the single-precision numbers.
    shape: [u32; 5],
    /// The bits of the Gaussian's deviation.
    deviation: u32,
    /// Non-premultiplied ARGB.
    color: u32,
    /// The edges of the layer, counted from the same pixel. A clip or the edge of the target
    /// may have cut the layer: then it is the picture of a shape cut there.
    bounds: [i32; 4],
    anti_alias: bool,
}

/// The texture a surface keeps of a picture, put pixel for pixel on the target.
#[derive(Debug, Clone, PartialEq)]
pub struct Paste {
    pub picture: u32,
    /// The whole pixels of the target the texture covers.
    pub bounds: Rect,
    pub alpha: f32,
    pub scissor: Option<Rect>,
    /// Never one that reads the content under it.
    pub blend: BlendMode,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    Draw(Draw),
    Text(Text),
    Picture(Paste),
    /// Keeps the steps up to its `Unclip` to a shape.
    Clip {
        transform: Affine,
        shape: Shape,
        rule: FillRule,
        /// The shape is known to be no box, so palettev cuts it from a mask.
        outline: bool,
    },
    Unclip,
    /// Holds the steps up to its `EndLayer`.
    Layer(Layer),
    EndLayer,
}

/// An open clip, by what it leaves of the target with those around it.
#[derive(Debug, Clone, Copy)]
struct Clip {
    scissor: Option<Rect>,
    /// The pixels a draw may show in.
    area: Rect,
    /// The clip is a step, not part of the scissor.
    step: bool,
}

/// An open layer.
#[derive(Debug, Clone)]
struct Open {
    /// Its place in the steps, and how many clips were open around it.
    step: usize,
    clips: usize,
    layer: Layer,
    /// The pixels its content may show in: its bounds and what its blur brings in.
    area: Rect,
    /// What was drawn in it so far.
    ink: Option<Rect>,
    /// Bytes of the layers inside it, the most open at one time.
    inner: f64,
}

#[derive(Debug, Clone)]
pub struct DrawList {
    target: Rect,
    steps: Vec<Step>,
    clips: Vec<Clip>,
    layers: Vec<Open>,
    reads_target: bool,
    layer_bytes: f64,
    /// What was drawn outside every layer so far.
    ink: Option<Rect>,
}

impl Default for DrawList {
    fn default() -> Self {
        Self {
            target: EVERYWHERE,
            steps: Vec::new(),
            clips: Vec::new(),
            layers: Vec::new(),
            reads_target: false,
            layer_bytes: 0.0,
            ink: None,
        }
    }
}

impl DrawList {
    /// A list for a target of this many pixels. Nothing outside them is recorded.
    pub fn new(width: u32, height: u32) -> Self {
        Self {
            target: Rect::new(0.0, 0.0, width.into(), height.into()),
            ..Self::default()
        }
    }

    pub fn steps(&self) -> &[Step] {
        &self.steps
    }

    /// Whether a layer blends with what the target itself holds. palettev reads only what it
    /// draws into a texture of its own, so such a list is drawn into one.
    pub fn reads_target(&self) -> bool {
        self.reads_target
    }

    /// Bytes of texture the layers take, the most at one time.
    pub fn layer_bytes(&self) -> f64 {
        self.layer_bytes
    }

    /// The pixels the list may draw in, once every layer is closed. `None` for an empty list.
    pub fn ink(&self) -> Option<Rect> {
        self.ink
    }

    /// Whether the list looks the same drawn into a transparent texture that is then put on
    /// the target as it looks drawn on the target: outside a layer everything is source-over.
    /// A mode of the GPU's blend stage scales what is under it, and a layer's blend reads it.
    pub fn stands_apart(&self) -> bool {
        if self.reads_target {
            return false;
        }
        let mut depth = 0;
        for step in &self.steps {
            let (blend, outside) = match step {
                Step::Draw(draw) => (draw.blend, depth == 0),
                Step::Text(text) => (text.blend, depth == 0),
                Step::Picture(paste) => (paste.blend, depth == 0),
                Step::Layer(layer) => {
                    depth += 1;
                    (layer.blend, depth == 1)
                }
                Step::EndLayer => {
                    depth -= 1;
                    continue;
                }
                Step::Clip { .. } | Step::Unclip => continue,
            };
            if outside && blend != BlendMode::default() {
                return false;
            }
        }
        true
    }

    /// Fills glyphs with a color, source-over, or strokes them `stroke` local units wide.
    pub fn glyphs(
        &mut self,
        transform: Affine,
        glyphs: &Glyphs<'_>,
        color: u32,
        stroke: Option<f64>,
    ) -> Result<(), String> {
        let [a, b, c, d, ..] = transform.as_coeffs();
        let em = f64::from(glyphs.size) * mean_scale(transform);
        if !(em >= SMALLEST_EM) || transform.determinant() == 0.0 {
            return Ok(());
        }
        let slack = 1e-6 * mean_scale(transform);
        let [level, turned] = [[b, c], [a, d]].map(|pair| pair.iter().all(|part| part.abs() <= slack));
        // Where Skia draws the glyph of a point: up to a size it draws text as pixels, moved by
        // quarters of a pixel, and only along the line where that follows an axis.
        let onto = |gx: f32, gy: f32| {
            let point = transform * Point::new(gx.into(), gy.into());
            let quarter = |at: f64| (at * 4.0 + 0.5).floor() / 4.0;
            let whole = |at: f64| (at + 0.5).floor();
            match (em < LOOSE_EM, b.abs() <= slack, a.abs() <= slack) {
                (false, ..) => point,
                (_, true, _) => Point::new(quarter(point.x), whole(point.y)),
                (_, _, true) => Point::new(whole(point.x), quarter(point.y)),
                _ => Point::new(quarter(point.x), quarter(point.y)),
            }
        };
        let numbered = |id: u32| u16::try_from(id).map_err(|_| format!("no font has a glyph {id}"));
        let lean = glyphs.skew.unwrap_or(0.0);
        let plain = lean == 0.0 && !glyphs.embolden && stroke.is_none();
        if plain && level && (a - d).abs() <= 1e-4 * a && em <= ATLAS_EM {
            let (scissor, area) = self.open();
            let mut placed = Vec::with_capacity(glyphs.placed.len());
            let mut ink: Option<Rect> = None;
            for &(id, gx, gy) in glyphs.placed {
                let at = onto(gx, gy);
                // Room for what glyphs reach outside their em.
                let around = Rect::new(at.x - em, at.y - 2.0 * em, at.x + 2.0 * em, at.y + em);
                if around.intersect(area).is_zero_area() {
                    continue;
                }
                ink = Some(ink.map_or(around, |ink| ink.union(around)));
                placed.push((numbered(id)?, at.x as f32, at.y as f32));
            }
            if let Some(ink) = ink {
                self.mark(ink.intersect(area));
                self.steps.push(Step::Text(Text {
                    font: glyphs.font.clone(),
                    coords: glyphs.coords.to_vec(),
                    size: em as f32,
                    glyphs: placed,
                    color,
                    alpha: 1.0,
                    scissor,
                    blend: BlendMode::default(),
                }));
            }
            return Ok(());
        }
        // Skia fits glyphs to the rows of the target, or to its columns where the line runs down
        // it, but not where they lean. Fitted, they are cut at the size they get there.
        let fitted = em < LOOSE_EM && lean == 0.0 && (level || turned);
        let unit = if fitted { c.hypot(d) } else { 1.0 };
        let bold = if glyphs.embolden { outline::bold_width(glyphs.size.into()) } else { 0.0 };
        let cut = Cut {
            size: (f64::from(glyphs.size) * unit) as f32,
            fitted,
            lean,
            // A stroke is as much wider.
            bold: if stroke.is_none() { (bold * unit) as f32 } else { 0.0 },
        };
        let inverse = transform.inverse();
        let mut placed = Vec::with_capacity(glyphs.placed.len());
        for &(id, gx, gy) in glyphs.placed {
            let at = (inverse * onto(gx, gy)).to_vec2();
            placed.push((numbered(id)?, Affine::translate(at) * Affine::scale(1.0 / unit)));
        }
        let path = outline::joined(glyphs.font, glyphs.coords, cut, placed.into_iter());
        if path.is_empty() {
            return Ok(());
        }
        let mut style = Style::solid(color);
        style.stroke = stroke.map(|width| {
            Stroke::new(width + bold)
                .with_join(Join::Miter)
                .with_miter_limit(4.0)
                .with_caps(Cap::Butt)
        });
        self.draw(transform, &Shape::Path(path), &style);
        Ok(())
    }

    /// The scissor and the pixels the open clips and layers leave.
    fn open(&self) -> (Option<Rect>, Rect) {
        let around = self.layers.last();
        match self.clips.last() {
            Some(clip) if around.is_none_or(|open| self.clips.len() > open.clips) => {
                (clip.scissor, clip.area)
            }
            _ => (None, around.map_or(self.target, |open| open.area)),
        }
    }

    /// Notes that the innermost layer shows something in `ink`.
    fn mark(&mut self, ink: Rect) {
        let inked = match self.layers.last_mut() {
            Some(open) => &mut open.ink,
            None => &mut self.ink,
        };
        *inked = Some(inked.map_or(ink, |before| before.union(ink)));
    }

    fn open_layer(
        &mut self,
        clip: Option<Rect>,
        blend: BlendMode,
        opacity: f32,
        blur: Option<(f64, f64)>,
    ) {
        let (scissor, area) = self.open();
        let bounds = clip.map_or(area, |clip| area.intersect(clip.expand()));
        // A cut the layer makes itself, for the draw that may take its place.
        let scissor = match (scissor, clip) {
            (Some(outer), Some(clip)) => Some(outer.intersect(clip.expand())),
            (outer, clip) => outer.or(clip.map(|clip| clip.expand())),
        };
        let blur = blur.filter(|&(x, y)| x > NO_BLUR || y > NO_BLUR);
        let layer = Layer {
            bounds,
            scissor,
            blend,
            opacity: opacity.clamp(0.0, 1.0),
            blur,
            stamp: None,
            reduced: None,
        };
        let area = blur.map_or(bounds, |(x, y)| bounds.inflate(x * REACH, y * REACH));
        self.layers.push(Open {
            step: self.steps.len(),
            clips: self.clips.len(),
            layer: layer.clone(),
            area,
            ink: None,
            inner: 0.0,
        });
        self.steps.push(Step::Layer(layer));
    }

    fn close_layer(&mut self) {
        let Some(open) = self.layers.pop() else {
            return;
        };
        let Open {
            step,
            mut layer,
            ink,
            inner,
            ..
        } = open;
        let bounds = ink.map(|ink| {
            let (x, y) = layer.blur.unwrap_or((0.0, 0.0));
            layer
                .bounds
                .intersect(ink.inflate(x * REACH, y * REACH))
                .expand()
        });
        // No layer changes the target where it is transparent: a mode that does is drawn by
        // the planner. So one with nothing in it goes.
        let shown = bounds.filter(|bounds| {
            !bounds.is_zero_area() && layer.opacity > 0.0 && layer.blend.compose != Compose::Dest
        });
        let Some(bounds) = shown else {
            self.steps.truncate(step);
            return;
        };
        self.mark(bounds);
        if layer.blur.is_none() && !reads_backdrop(layer.blend) && self.steps.len() == step + 2 {
            let draw = match self.steps.last_mut() {
                Some(Step::Draw(draw)) => Some((&mut draw.scissor, &mut draw.alpha, &mut draw.blend)),
                Some(Step::Text(text)) => Some((&mut text.scissor, &mut text.alpha, &mut text.blend)),
                Some(Step::Picture(paste)) => {
                    Some((&mut paste.scissor, &mut paste.alpha, &mut paste.blend))
                }
                _ => None,
            };
            if let Some((scissor, alpha, blend)) = draw {
                if *blend == BlendMode::default() {
                    *scissor = match (layer.scissor, *scissor) {
                        (Some(outer), Some(inner)) => Some(outer.intersect(inner)),
                        (outer, inner) => outer.or(inner),
                    };
                    *alpha *= layer.opacity;
                    *blend = layer.blend;
                    self.steps.remove(step);
                    return;
                }
            }
        }
        if layer.blur.is_none()
            && layer.opacity == 1.0
            && layer.blend == BlendMode::default()
            && self.dissolve(step, layer.scissor)
        {
            match self.layers.last_mut() {
                Some(around) => around.inner = around.inner.max(inner),
                None => self.layer_bytes = self.layer_bytes.max(inner),
            }
            return;
        }
        layer.bounds = bounds;
        layer.reduced = self.reduced(step, &layer, ink);
        let step_up = |length: f64| (length / LAYER_STEP).ceil() * LAYER_STEP;
        // What palettev takes for the layer: the content, the blur's result and its two
        // scratches, the backdrop and the blend's result.
        let (x, y) = layer.blur.unwrap_or((0.0, 0.0));
        let store = match &layer.reduced {
            // A small picture has room for the reach.
            Some(reduced) => {
                let (width, height) = reduced.size();
                f64::from(width) * f64::from(height)
            }
            None => {
                let store = bounds.inflate(x * REACH, y * REACH);
                step_up(store.width()) * step_up(store.height())
            }
        };
        let images = 1 + if layer.blur.is_some() { 3 } else { 0 }
            + if reads_backdrop(layer.blend) { 2 } else { 0 };
        let bytes = inner + store * LAYER_PIXEL_BYTES * f64::from(images);
        match self.layers.last_mut() {
            Some(around) => around.inner = around.inner.max(bytes),
            None => {
                self.layer_bytes = self.layer_bytes.max(bytes);
                self.reads_target |= reads_backdrop(layer.blend);
            }
        }
        self.steps[step] = Step::Layer(layer);
        self.steps.push(Step::EndLayer);
    }

    /// How the layer opened at `step`, whose end is not recorded yet, is drawn small. `ink` is
    /// where its content lies. Only a blur alike both ways of a single plain fill is.
    fn reduced(&self, step: usize, layer: &Layer, ink: Option<Rect>) -> Option<Reduced> {
        let (x, y) = layer.blur?;
        let [Step::Draw(draw)] = &self.steps[step + 1..] else {
            return None;
        };
        let plain = matches!(draw.ink, Ink::Solid(_))
            && draw.stroke.is_none()
            && draw.scissor.is_none()
            && draw.blend == BlendMode::default()
            && !reads_backdrop(layer.blend);
        if !plain || (x - y).abs() > 1e-6 * x.max(y) {
            return None;
        }
        Reduced::new(ink?, layer.bounds, x)
    }

    /// Has the small picture of a blur fill the outline of the clip that ends here, if the clip
    /// holds nothing else. Returns whether it does, and the clip's step is gone then.
    ///
    /// The shadow of a menu is cut out under the menu: palettev clips that with a mask as large
    /// as the shadow, which it would draw on the CPU and upload for every frame the menu grows.
    fn fill_clip(&mut self) -> bool {
        let Some(first) = self.steps.len().checked_sub(4) else {
            return false;
        };
        let held = matches!(
            &self.steps[first..],
            // A clip to an outline is drawn from the mask that other draws under it share.
            [
                Step::Clip { outline: false, .. },
                Step::Layer(Layer { reduced: Some(Reduced { within: None, .. }), .. }),
                Step::Draw(_),
                Step::EndLayer,
            ]
        );
        if !held {
            return false;
        }
        let Step::Clip { transform, shape, rule, .. } = self.steps.remove(first) else {
            unreachable!("the step was matched above");
        };
        if let Step::Layer(Layer { reduced: Some(reduced), .. }) = &mut self.steps[first] {
            let shape = mapped(transform, shape);
            reduced.within = Some(Box::new(Outline { shape, rule }));
        }
        true
    }

    /// Marks the layer of a blurred shape at `step` with what it looks like. `rect` and
    /// `radius` are the shape, in pixels from `corner`.
    ///
    /// The shape is drawn whole in its layer, and palettev sizes the layer's store by the
    /// layer's bounds, so two layers cut alike hold the same picture. The cut the layer makes
    /// when it is composited is no part of the picture.
    fn stamp(&mut self, step: usize, corner: Vec2, rect: Rect, radius: f64) {
        let [Step::Layer(layer), Step::Draw(draw), Step::EndLayer] = &mut self.steps[step..] else {
            return;
        };
        let bounds = layer.bounds;
        let plain = draw.scissor.is_none()
            && draw.blend == BlendMode::default()
            && layer.blend == BlendMode::default()
            && layer.opacity == 1.0;
        let small = bounds.width() <= STAMP_SIDE && bounds.height() <= STAMP_SIDE;
        let (Some((deviation, _)), Ink::Solid(color)) = (layer.blur, &draw.ink) else {
            return;
        };
        if !(plain && small) {
            return;
        }
        // The picture kept is as large as the layer, so the shape is drawn that large before.
        layer.reduced = None;
        let from = |edge: f64, corner: f64| (edge - corner) as i32;
        layer.stamp = Some(Stamp {
            shape: [rect.x0, rect.y0, rect.x1, rect.y1, radius]
                .map(|value| (value as f32).to_bits()),
            deviation: (deviation as f32).to_bits(),
            color: *color,
            bounds: [
                from(bounds.x0, corner.x),
                from(bounds.y0, corner.y),
                from(bounds.x1, corner.x),
                from(bounds.y1, corner.y),
            ],
            anti_alias: draw.anti_alias,
        });
    }

    /// Puts what the open layer at `step` holds straight on what is around it, which looks the
    /// same where all of it is source-over. Returns whether it is.
    fn dissolve(&mut self, step: usize, scissor: Option<Rect>) -> bool {
        // What the layer composites itself, without the content of the layers inside it.
        let mut depth = 0;
        let mut held = Vec::new();
        for inside in &mut self.steps[step + 1..] {
            let within = depth > 0;
            let (blend, cut) = match inside {
                Step::Draw(draw) => (draw.blend, &mut draw.scissor),
                Step::Text(text) => (text.blend, &mut text.scissor),
                Step::Picture(paste) => (paste.blend, &mut paste.scissor),
                Step::Layer(layer) => {
                    depth += 1;
                    (layer.blend, &mut layer.scissor)
                }
                Step::EndLayer => {
                    depth -= 1;
                    continue;
                }
                Step::Clip { .. } | Step::Unclip => continue,
            };
            if within {
                continue;
            }
            if blend != BlendMode::default() {
                return false;
            }
            held.push(cut);
        }
        if let Some(outer) = scissor {
            for cut in held {
                *cut = Some(cut.map_or(outer, |inner| outer.intersect(inner)));
            }
        }
        self.steps.remove(step);
        true
    }

    /// Opens a clip. `outline` tells that the shape is known to be no box.
    fn clip(
        &mut self,
        transform: Affine,
        shape: &Shape,
        rule: FillRule,
        anti_alias: bool,
        outline: bool,
    ) {
        let (scissor, area) = self.open();
        let clip = match upright(transform, shape) {
            Some(mut rect) => {
                if !anti_alias {
                    // Without smoothing an edge lies between two pixels.
                    rect = Rect::new(
                        (rect.x0 + 0.5).floor(),
                        (rect.y0 + 0.5).floor(),
                        (rect.x1 + 0.5).floor(),
                        (rect.y1 + 0.5).floor(),
                    );
                }
                let scissor = scissor.map_or(rect, |outer| outer.intersect(rect));
                Clip {
                    scissor: Some(scissor),
                    area: area.intersect(rect.expand()),
                    step: false,
                }
            }
            None => {
                let covers = transform.transform_rect_bbox(bounds(shape)).expand();
                Clip {
                    scissor,
                    area: area.intersect(covers),
                    step: true,
                }
            }
        };
        // Inside a clip that leaves nothing no draw is recorded, so it needs no step.
        let clip = Clip {
            step: clip.step && !clip.area.is_zero_area(),
            ..clip
        };
        if clip.step {
            self.steps.push(Step::Clip {
                transform,
                shape: shape.clone(),
                rule,
                outline,
            });
        }
        self.clips.push(clip);
    }
}

/// Whether palettev computes a blend mode in a pass that reads the content under a layer. The
/// others are factors of the GPU's blend stage, screen among them: s + d x (1 - s).
pub fn reads_backdrop(blend: BlendMode) -> bool {
    blend.compose == Compose::SrcOver && !matches!(blend.mix, Mix::Normal | Mix::Screen)
}

/// Whether lengths grow alike in every direction. palettev gives a stroke one width on the
/// target, the mean of the transform's two scales, so only then is the width right all along.
fn scales_evenly(transform: Affine) -> bool {
    let [a, b, c, d, _, _] = transform.as_coeffs();
    let (x, y) = (a * a + b * b, c * c + d * d);
    let slack = 1e-4 * x.max(y);
    (x - y).abs() <= slack && (a * c + b * d).abs() <= slack
}

/// The upright rectangle of the target `shape` covers, if it covers one.
fn upright(transform: Affine, shape: &Shape) -> Option<Rect> {
    let Shape::Rect(rect) = shape else {
        return None;
    };
    let [a, b, c, d, _, _] = transform.as_coeffs();
    ((b == 0.0 && c == 0.0) || (a == 0.0 && d == 0.0))
        .then(|| transform.transform_rect_bbox(*rect))
}

/// A blurred shape in pixels of the target, where `transform` only moves it and makes it
/// larger or smaller alike both ways: the whole pixel before its first corner, then its edges
/// from there and the radius of its corners.
///
/// The edges and the radius are the single-precision numbers palettev draws with, so that a
/// shape drawn again a whole number of pixels away is drawn with the very same ones, and makes
/// the same picture there.
fn in_pixels(transform: Affine, shape: &BlurredShape) -> Option<(Vec2, Rect, f64)> {
    let [a, b, c, d, x, y] = transform.as_coeffs();
    if (b, c) != (0.0, 0.0) || a != d || !(a > 0.0) {
        return None;
    }
    let rect = shape.rect.abs();
    let corner = Vec2::new((a * rect.x0 + x).floor(), (a * rect.y0 + y).floor());
    let single = |value: f64| f64::from(value as f32);
    let rect = Rect::new(
        single(a * rect.x0 + x - corner.x),
        single(a * rect.y0 + y - corner.y),
        single(a * rect.x1 + x - corner.x),
        single(a * rect.y1 + y - corner.y),
    );
    let radius = single(a * shape.radius);
    let counted = corner.x.abs() < WHOLE_PIXELS
        && corner.y.abs() < WHOLE_PIXELS
        && rect.x1.is_finite()
        && rect.y1.is_finite()
        && radius.is_finite();
    counted.then_some((corner, rect, radius))
}

fn whole(rect: Rect) -> bool {
    [rect.x0, rect.y0, rect.x1, rect.y1]
        .iter()
        .all(|edge| edge.fract() == 0.0)
}

fn bounds(shape: &Shape) -> Rect {
    match shape {
        Shape::Rect(rect) => *rect,
        Shape::Path(path) => path.bounding_box(),
    }
}

/// The shape seen through `transform`, which stays a rectangle while its sides stay upright.
fn mapped(transform: Affine, shape: Shape) -> Shape {
    match (upright(transform, &shape), shape) {
        (Some(rect), _) => Shape::Rect(rect),
        (None, Shape::Rect(rect)) => Shape::Path(transform * rect.to_path(0.1)),
        (None, Shape::Path(path)) => Shape::Path(transform * path),
    }
}

/// Deviations across and down of a Gaussian of `x` and `y` local units on the target. palettev
/// blurs along the target's axes, so one a transform turns while its deviations differ is
/// drawn with the spread it has along them.
fn deviations(transform: Affine, x: f64, y: f64) -> (f64, f64) {
    let [a, b, c, d, _, _] = transform.as_coeffs();
    ((a * x).hypot(c * y), (b * x).hypot(d * y))
}

fn lerp(from: [f32; 4], to: [f32; 4], t: f32) -> [f32; 4] {
    std::array::from_fn(|at| from[at] + (to[at] - from[at]) * t)
}

/// The colors a sweep of `stops` between two angles (in turns) has over one whole turn, where
/// palettev has it start: at the x axis.
fn turn(stops: &[Stop], start: f32, end: f32) -> Vec<Stop> {
    let (first, last) = (stops[0].1, stops[stops.len() - 1].1);
    let span = end - start;
    if !(span > 0.0) {
        // Nothing lies between the angles: the last color follows the first.
        let at = start.clamp(0.0, 1.0);
        return vec![(0.0, first), (at, first), (at, last), (1.0, last)];
    }
    let mut placed: Vec<Stop> = Vec::with_capacity(stops.len() + 2);
    placed.push((f32::NEG_INFINITY, first));
    placed.extend(stops.iter().map(|&(at, color)| (start + span * at, color)));
    placed.push((f32::INFINITY, last));
    let color = |at: f32| {
        let next = placed.partition_point(|stop| stop.0 <= at).max(1);
        let (before, after) = (placed[next - 1], placed[next.min(placed.len() - 1)]);
        if !before.0.is_finite() || !after.0.is_finite() {
            return if before.0.is_finite() { before.1 } else { after.1 };
        }
        lerp(before.1, after.1, (at - before.0) / (after.0 - before.0))
    };
    let mut around = vec![(0.0, color(0.0))];
    around.extend(placed.iter().copied().filter(|stop| stop.0 > 0.0 && stop.0 < 1.0));
    around.push((1.0, color(1.0)));
    around
}

/// The ink of a gradient whose space `matrix` maps to the shape's, or `None` when the matrix
/// leaves none to draw.
fn gradient(gradient: &peniko::Gradient, matrix: Affine) -> Option<Ink> {
    if matrix.determinant() == 0.0 {
        return None;
    }
    let mut stops: Vec<Stop> = gradient
        .stops
        .iter()
        .map(|stop| {
            let color = stop.color.to_alpha_color::<peniko::color::Srgb>();
            (stop.offset, color.components)
        })
        .collect();
    let last = stops.last()?.1;
    // What Skia draws where a gradient has no length.
    let flat = Ink::Solid(pack(last));
    // palettev samples two stops at the ends exactly, and any others from a table of 256
    // colors. Two stops anywhere are such ends of a shorter gradient.
    let span = match stops[..] {
        [(start, _), (end, _)] if end > start => {
            stops[0].0 = 0.0;
            stops[1].0 = 1.0;
            Some((f64::from(start), f64::from(end)))
        }
        _ => None,
    };
    let (start, end) = span.unwrap_or((0.0, 1.0));
    Some(match gradient.kind {
        GradientKind::Linear(line) => {
            let along = line.end - line.start;
            // The color changes along the normal of its bands, which a matrix keeps: map the
            // bands, and the ramp crosses them.
            let [a, b, c, d, _, _] = matrix.inverse().as_coeffs();
            let length = along.hypot2();
            let slope = Vec2::new(a * along.x + b * along.y, c * along.x + d * along.y) / length;
            if !(length > 1e-12) || !(slope.hypot2() > 0.0) || !slope.hypot2().is_finite() {
                return Some(flat);
            }
            let ramp = slope / slope.hypot2();
            let origin = matrix * line.start;
            Ink::Linear {
                from: origin + ramp * start,
                to: origin + ramp * end,
                stops,
            }
        }
        GradientKind::Radial(circles) => {
            let (from, to) = (circles.start_center, circles.end_center);
            let (inner, outer) = (
                f64::from(circles.start_radius),
                f64::from(circles.end_radius),
            );
            let apart = (to - from).hypot();
            if apart < 1e-6 && (outer - inner).abs() < 1e-6 {
                if !(outer > 1e-6) {
                    return Some(flat);
                }
                // One circle twice: the first color inside it and the last outside.
                let first = stops[0].1;
                return Some(Ink::Radial {
                    from: (from, outer),
                    to: (from, outer * (1.0 + 1e-4)),
                    matrix,
                    stops: vec![(0.0, first), (1.0, last)],
                });
            }
            let at = |t: f64| (from + (to - from) * t, inner + (outer - inner) * t);
            Ink::Radial {
                from: at(start),
                to: at(end),
                matrix,
                stops,
            }
        }
        GradientKind::Sweep(sweep) => {
            let turns = f64::from(sweep.end_angle - sweep.start_angle) / std::f64::consts::TAU;
            let from = f64::from(sweep.start_angle) / std::f64::consts::TAU;
            Ink::Sweep {
                center: sweep.center,
                matrix,
                stops: turn(
                    &stops,
                    (from + turns * start) as f32,
                    (from + turns * end) as f32,
                ),
            }
        }
    })
}

fn pack(color: [f32; 4]) -> u32 {
    let [r, g, b, a] = color.map(|value| (value.clamp(0.0, 1.0) * 255.0 + 0.5) as u32);
    a << 24 | r << 16 | g << 8 | b
}

impl Sink for DrawList {
    fn draw(&mut self, transform: Affine, shape: &Shape, style: &Style) {
        if style.blend.compose == Compose::Dest || transform.determinant() == 0.0 {
            return;
        }
        if reads_backdrop(style.blend) {
            let mut over = style.clone();
            over.blend = BlendMode::default();
            self.open_layer(None, style.blend, 1.0, None);
            self.draw(transform, shape, &over);
            return self.close_layer();
        }
        let (scissor, area) = self.open();
        // A stroke reaches past its shape by half its width, and a miter further.
        let reach = style.stroke.as_ref().map_or(0.0, |stroke| {
            stroke.width * 0.5 * stroke.miter_limit.max(std::f64::consts::SQRT_2)
        });
        // And a pixel for the edge between two.
        let covered = transform
            .transform_rect_bbox(bounds(shape).inflate(reach, reach))
            .inflate(1.0, 1.0)
            .intersect(area);
        if covered.is_zero_area() {
            return;
        }
        let mut draw = Draw {
            transform,
            shape: shape.clone(),
            ink: Ink::Solid(0),
            alpha: 1.0,
            stroke: style.stroke.clone(),
            rule: style.rule,
            anti_alias: style.anti_alias,
            scissor,
            blend: style.blend,
        };
        let outline = |draw: &mut Draw, stroke: &Stroke| {
            draw.shape = Shape::Path(draw.shape.stroked(stroke, transform));
            draw.rule = FillRule::NonZero;
        };
        if let Some(stroke) = draw.stroke.take_if(|_| !scales_evenly(transform)) {
            outline(&mut draw, &stroke);
        }
        draw.ink = match &style.brush {
            SinkBrush::Solid(color) => Ink::Solid(*color),
            SinkBrush::Gradient(brush) => {
                let Some(ink) = gradient(brush, style.brush_transform) else {
                    return;
                };
                ink
            }
            SinkBrush::Texture {
                texture,
                region,
                extend,
                quality,
                alpha,
            } => {
                let brush = style.brush_transform;
                let [a, b, c, d, x, y] = brush.as_coeffs();
                if a * d - b * c == 0.0 {
                    return;
                }
                draw.alpha = *alpha;
                let (mut origin, mut scale) = (Point::new(x, y), Vec2::new(a, d));
                if b != 0.0 || c != 0.0 || a < 0.0 || d < 0.0 {
                    // Draw in the texture's own space, where nothing is turned.
                    if let Some(stroke) = draw.stroke.take() {
                        outline(&mut draw, &stroke);
                    }
                    draw.shape = mapped(brush.inverse(), draw.shape);
                    draw.transform = transform * brush;
                    (origin, scale) = (Point::ZERO, Vec2::new(1.0, 1.0));
                }
                Ink::Texture {
                    texture: *texture,
                    region: *region,
                    repeat: (extend.0 == Extend::Repeat, extend.1 == Extend::Repeat),
                    nearest: *quality == ImageQuality::Low,
                    origin,
                    scale,
                }
            }
        };
        if let Ink::Linear { from, to, .. } = &mut draw.ink {
            let length = (*to - *from).hypot();
            if length < SHORTEST_RAMP {
                // Draw in a space where the ramp is long enough.
                let grow = SHORTEST_RAMP / length;
                *from = (from.to_vec2() * grow).to_point();
                *to = (to.to_vec2() * grow).to_point();
                draw.shape = mapped(Affine::scale(grow), draw.shape);
                draw.transform = transform * Affine::scale(1.0 / grow);
                if let Some(stroke) = &mut draw.stroke {
                    stroke.width *= grow;
                    stroke.dash_offset *= grow;
                    for dash in &mut stroke.dash_pattern {
                        *dash *= grow;
                    }
                }
            }
        }
        // A rectangle of whole pixels has no edge to smooth, and palettev copies an image into
        // one without the work of clipping it.
        let [_, b, c, _, _, _] = draw.transform.as_coeffs();
        if draw.stroke.is_none()
            && (b, c) == (0.0, 0.0)
            && upright(draw.transform, &draw.shape).is_some_and(whole)
        {
            draw.anti_alias = false;
        }
        self.mark(covered);
        self.steps.push(Step::Draw(draw));
    }

    fn blurred(&mut self, transform: Affine, shape: &BlurredShape, blend: BlendMode) {
        let deviation = shape.deviation * mean_scale(transform);
        let pixels = in_pixels(transform, shape);
        let (transform, rect, radius) = match pixels {
            Some((corner, rect, radius)) => (Affine::translate(corner), rect, radius),
            None => (transform, shape.rect, shape.radius),
        };
        let first = self.steps.len();
        self.open_layer(None, blend, 1.0, Some((deviation, deviation)));
        let rounded = RoundedRect::uniform(rect, radius);
        let outline = if rounded.is_rect() {
            Shape::Rect(rounded.rect)
        } else {
            Shape::Path(rounded.to_path())
        };
        self.draw(transform, &outline, &Style::solid(shape.color));
        self.close_layer();
        if pixels.is_some() && self.layers.is_empty() {
            self.stamp(first, transform.translation(), rect, radius);
        }
    }

    fn shadow(&mut self, transform: Affine, shadow: &Shadow) {
        let (scissor, area) = self.open();
        for ramp in shadow.ramps() {
            let reach = 0.5 * ramp.feather;
            let shape = ramp.rect.inflate(reach, reach);
            // The ramp begins past the middle of a small shadow.
            if !(shape.x1 > shape.x0 && shape.y1 > shape.y0) {
                continue;
            }
            let covered = transform
                .transform_rect_bbox(shape)
                .inflate(1.0, 1.0)
                .intersect(area);
            if covered.is_zero_area() {
                continue;
            }
            self.mark(covered);
            self.steps.push(Step::Draw(Draw {
                transform,
                shape: Shape::Rect(shape),
                ink: Ink::Edge(ramp),
                alpha: 1.0,
                stroke: None,
                rule: FillRule::NonZero,
                // Its color is nothing at its edge.
                anti_alias: false,
                scissor,
                blend: BlendMode::default(),
            }));
        }
    }

    fn push_clip(&mut self, transform: Affine, shape: &Shape, rule: FillRule, anti_alias: bool) {
        self.clip(transform, shape, rule, anti_alias, false);
    }

    fn push_outline_clip(
        &mut self,
        transform: Affine,
        shape: &Shape,
        rule: FillRule,
        anti_alias: bool,
    ) {
        self.clip(transform, shape, rule, anti_alias, true);
    }

    fn pop_clip(&mut self) {
        if !self.clips.pop().is_some_and(|clip| clip.step) {
            return;
        }
        // Nothing was drawn under it.
        if matches!(self.steps.last(), Some(Step::Clip { .. })) {
            self.steps.pop();
        } else if !self.fill_clip() {
            self.steps.push(Step::Unclip);
        }
    }

    fn push_layer(
        &mut self,
        transform: Affine,
        clip: Option<&Shape>,
        blend: BlendMode,
        opacity: f32,
    ) {
        let clip = clip.map(|clip| transform.transform_rect_bbox(bounds(clip)));
        self.open_layer(clip, blend, opacity, None);
    }

    fn push_blur(&mut self, transform: Affine, deviation: f64) {
        let deviation = deviation * mean_scale(transform);
        self.open_layer(None, BlendMode::default(), 1.0, Some((deviation, deviation)));
    }

    fn push_filter(
        &mut self,
        transform: Affine,
        clip: Option<&Shape>,
        blend: BlendMode,
        opacity: f32,
        sigmas: (f64, f64),
    ) {
        let clip = clip.map(|clip| transform.transform_rect_bbox(bounds(clip)));
        let blur = deviations(transform, sigmas.0, sigmas.1);
        self.open_layer(clip, blend, opacity, Some(blur));
    }

    fn pop_layer(&mut self) {
        self.close_layer();
    }

    fn picture(&mut self, picture: u32, bounds: Rect) {
        let (scissor, area) = self.open();
        let shown = bounds.intersect(area);
        if shown.is_zero_area() {
            return;
        }
        self.mark(shown);
        self.steps.push(Step::Picture(Paste {
            picture,
            bounds,
            alpha: 1.0,
            scissor,
            blend: BlendMode::default(),
        }));
    }
}

/// The length on the target of one local unit, as Skia measures the sigma of a mask blur
/// (`SkMatrix::mapRadius`): the geometric mean over the two axes.
fn mean_scale(transform: Affine) -> f64 {
    let [a, b, c, d, _, _] = transform.as_coeffs();
    (a.hypot(b) * c.hypot(d)).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SQUARE: Shape = Shape::Rect(Rect::new(0.0, 0.0, 10.0, 10.0));
    const RED: u32 = 0xffff_0000;

    fn circle() -> Shape {
        Shape::Path(kurbo::Circle::new((5.0, 5.0), 5.0).to_path(0.1))
    }

    fn mixed(mix: Mix, compose: Compose) -> Style {
        let mut style = Style::solid(RED);
        style.blend = BlendMode::new(mix, compose);
        style
    }

    fn drawn(transform: Affine, style: &Style) -> Draw {
        let mut list = DrawList::default();
        list.draw(transform, &SQUARE, style);
        let [Step::Draw(draw)] = list.steps() else {
            panic!("expected one draw, got {:?}", list.steps());
        };
        draw.clone()
    }

    fn stroked(transform: Affine) -> Draw {
        let mut style = Style::solid(0xff00_0000);
        style.stroke = Some(Stroke::new(2.0));
        drawn(transform, &style)
    }

    /// The steps as words: a draw with its scissor, clips, and layers with their bounds.
    fn words(list: &DrawList) -> Vec<String> {
        let rect = |rect: Rect| format!("{}..{} {}..{}", rect.x0, rect.x1, rect.y0, rect.y1);
        list.steps()
            .iter()
            .map(|step| match step {
                Step::Draw(draw) => match draw.scissor {
                    Some(cut) => format!("draw in {}", rect(cut)),
                    None => "draw".to_owned(),
                },
                Step::Text(text) => format!("text {}", text.glyphs.len()),
                Step::Picture(paste) => format!("picture {} {}", paste.picture, rect(paste.bounds)),
                Step::Clip { .. } => "clip".to_owned(),
                Step::Unclip => "unclip".to_owned(),
                Step::Layer(layer) => format!("layer {}", rect(layer.bounds)),
                Step::EndLayer => "end".to_owned(),
            })
            .collect()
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
    fn upright_clips_are_one_scissor_and_the_others_are_steps() {
        let mut list = DrawList::new(100, 100);
        let red = Style::solid(RED);
        let push = |list: &mut DrawList, transform, rect, smooth| {
            list.push_clip(transform, &Shape::Rect(rect), FillRule::NonZero, smooth);
        };
        push(&mut list, Affine::scale(2.0), Rect::new(1.75, 0.0, 6.0, 4.0), true);
        list.draw(Affine::IDENTITY, &SQUARE, &red);
        // A quarter turn keeps the edges upright. Without smoothing they lie between pixels.
        push(
            &mut list,
            Affine::new([0.0, 1.0, -1.0, 0.0, 10.0, 0.0]),
            Rect::new(0.0, 0.4, 4.6, 5.0),
            false,
        );
        list.draw(Affine::IDENTITY, &SQUARE, &red);
        // Nothing is left inside a clip beside the one around it.
        push(&mut list, Affine::IDENTITY, Rect::new(20.0, 0.0, 30.0, 5.0), true);
        list.draw(Affine::IDENTITY, &SQUARE, &red);
        list.push_clip(Affine::IDENTITY, &circle(), FillRule::NonZero, true);
        list.draw(Affine::IDENTITY, &SQUARE, &red);
        for _ in 0..4 {
            list.pop_clip();
        }
        // A clip nothing is drawn under leaves no step.
        list.push_clip(Affine::IDENTITY, &circle(), FillRule::NonZero, true);
        list.pop_clip();
        list.push_clip(Affine::IDENTITY, &circle(), FillRule::NonZero, true);
        list.draw(Affine::IDENTITY, &SQUARE, &red);
        list.draw(Affine::translate((40.0, 0.0)), &SQUARE, &red);
        list.pop_clip();
        assert_eq!(
            words(&list),
            ["draw in 3.5..12 0..8", "draw in 5..10 0..5", "clip", "draw", "unclip"]
        );
    }

    #[test]
    fn a_layer_covers_what_was_drawn_in_it() {
        let mut list = DrawList::new(100, 100);
        let red = Style::solid(RED);
        let over = BlendMode::default();
        let square = |list: &mut DrawList, x: f64| {
            list.draw(Affine::translate((x, 20.0)), &SQUARE, &red);
        };
        list.push_layer(Affine::IDENTITY, None, over, 0.5);
        square(&mut list, 10.0);
        square(&mut list, 15.0);
        list.pop_layer();
        // Its own bounds and the clip around it cut it.
        list.push_clip(Affine::IDENTITY, &Shape::Rect(Rect::new(0., 0., 50., 25.)), FillRule::NonZero, true);
        let clip = Shape::Rect(Rect::new(12.4, 0.0, 90.0, 90.0));
        list.push_layer(Affine::IDENTITY, Some(&clip), over, 0.5);
        square(&mut list, 10.0);
        square(&mut list, 15.0);
        list.pop_layer();
        list.pop_clip();
        // Nothing drawn, or nothing shown.
        list.push_layer(Affine::IDENTITY, None, over, 0.5);
        square(&mut list, 200.0);
        list.pop_layer();
        list.push_layer(Affine::IDENTITY, None, over, 0.0);
        square(&mut list, 10.0);
        list.pop_layer();
        assert_eq!(
            words(&list),
            [
                "layer 9..26 19..31",
                "draw",
                "draw",
                "end",
                "layer 12..26 19..25",
                "draw",
                "draw",
                "end"
            ]
        );
        assert!(!list.reads_target());
        assert_eq!(list.layer_bytes(), 64.0 * 64.0 * 5.0);
    }

    #[test]
    fn a_layer_of_one_draw_is_that_draw() {
        let mut list = DrawList::new(100, 100);
        let plus = BlendMode::new(Mix::Normal, Compose::Plus);
        let clip = Shape::Rect(Rect::new(2.0, 0.0, 90.0, 90.0));
        list.push_layer(Affine::IDENTITY, Some(&clip), plus, 0.5);
        list.draw(Affine::IDENTITY, &SQUARE, &Style::solid(RED));
        list.pop_layer();
        let [Step::Draw(draw)] = list.steps() else {
            panic!("expected one draw, got {:?}", list.steps());
        };
        assert_eq!((draw.alpha, draw.blend), (0.5, plus));
        assert_eq!(draw.scissor, Some(Rect::new(2.0, 0.0, 90.0, 90.0)));
    }

    #[test]
    fn a_layer_that_changes_nothing_stays_only_around_other_blend_modes() {
        let over = BlendMode::default();
        let drawn = |inside: &dyn Fn(&mut DrawList)| {
            let mut list = DrawList::new(100, 100);
            let clip = Shape::Rect(Rect::new(2.0, 0.0, 90.0, 90.0));
            list.push_layer(Affine::IDENTITY, Some(&clip), over, 1.0);
            list.draw(Affine::IDENTITY, &SQUARE, &Style::solid(RED));
            inside(&mut list);
            list.pop_layer();
            words(&list)
        };
        let faded = |list: &mut DrawList| {
            list.push_layer(Affine::IDENTITY, None, over, 0.5);
            list.draw(Affine::IDENTITY, &SQUARE, &Style::solid(RED));
            // It blends with what the inner layer holds, wherever that is drawn.
            list.draw(Affine::IDENTITY, &SQUARE, &mixed(Mix::Normal, Compose::DestOut));
            list.pop_layer();
        };
        assert_eq!(
            drawn(&faded),
            ["draw in 2..90 0..90", "layer 2..11 0..11", "draw", "draw", "end"]
        );
        let cut = |list: &mut DrawList| {
            list.draw(Affine::IDENTITY, &SQUARE, &mixed(Mix::Normal, Compose::DestOut));
        };
        assert_eq!(drawn(&cut), ["layer 2..11 0..11", "draw", "draw", "end"]);
        let mixed_in = |list: &mut DrawList| {
            list.draw(Affine::IDENTITY, &SQUARE, &mixed(Mix::Multiply, Compose::SrcOver));
        };
        assert_eq!(drawn(&mixed_in)[0], "layer 2..11 0..11");
    }

    #[test]
    fn a_blurred_layer_reaches_past_its_content_and_takes_in_what_the_clip_hides() {
        let mut list = DrawList::new(100, 100);
        list.push_clip(Affine::IDENTITY, &Shape::Rect(Rect::new(0., 0., 20., 100.)), FillRule::NonZero, true);
        list.push_filter(Affine::scale(2.0), None, BlendMode::default(), 1.0, (2.0, 0.0));
        // Beside the clip, but near enough to blur into it.
        list.draw(Affine::translate((25.0, 40.0)), &SQUARE, &Style::solid(RED));
        list.pop_layer();
        assert_eq!(words(&list), ["layer 12..20 39..51", "draw", "end"]);
        let Step::Layer(layer) = &list.steps()[0] else {
            unreachable!()
        };
        assert_eq!(layer.blur, Some((4.0, 0.0)));

        // A quarter turn swaps the axes, and too small a blur is none.
        let turned = Affine::new([0.0, 1.0, -1.0, 0.0, 50.0, 0.0]);
        assert_eq!(deviations(turned, 3.0, 1.0), (1.0, 3.0));
        let mut list = DrawList::new(100, 100);
        list.push_blur(Affine::IDENTITY, 0.02);
        list.draw(Affine::IDENTITY, &SQUARE, &Style::solid(RED));
        list.pop_layer();
        assert_eq!(words(&list), ["draw"]);
    }

    /// The only layer of a list, which its first step opens.
    fn first_layer(list: &DrawList) -> &Layer {
        match list.steps().first() {
            Some(Step::Layer(layer)) => layer,
            step => panic!("expected a layer, got {step:?}"),
        }
    }

    #[test]
    fn a_wide_blur_of_one_fill_is_drawn_small() {
        let blurred = |deviation: f64, style: &Style, more: bool| {
            let mut list = DrawList::new(1000, 1000);
            let transform = Affine::translate((400.0, 400.0)) * Affine::scale(20.0);
            list.push_blur(Affine::IDENTITY, deviation);
            list.draw(transform, &SQUARE, style);
            if more {
                list.draw(transform, &circle(), style);
            }
            list.pop_layer();
            (first_layer(&list).clone(), list.layer_bytes())
        };
        let solid = Style::solid(RED);
        let (layer, bytes) = blurred(40.0, &solid, false);
        // The fill and the pixel for its edge, and three deviations of ten steps around them.
        assert_eq!(layer.bounds, Rect::new(279.0, 279.0, 721.0, 721.0));
        let reduced = layer.reduced.unwrap();
        assert_eq!((reduced.step, reduced.size()), (10.0, (64, 64)));
        assert_eq!(reduced.area.origin(), Point::new(270.0, 270.0));
        assert_eq!(reduced.within, None);
        assert_eq!(bytes, 64.0 * 64.0 * 5.0 * 4.0);

        // A narrow blur, a stroke and two shapes are blurred at their size.
        assert_eq!(blurred(4.0, &solid, false).0.reduced, None);
        assert_eq!(blurred(40.0, &solid, true).0.reduced, None);
        let mut stroke = solid.clone();
        stroke.stroke = Some(Stroke::new(2.0));
        assert_eq!(blurred(40.0, &stroke, false).0.reduced, None);
        // So is a shape blurred along one axis alone.
        let mut list = DrawList::new(1000, 1000);
        list.push_filter(Affine::IDENTITY, None, BlendMode::default(), 1.0, (40.0, 20.0));
        list.draw(Affine::scale(50.0), &SQUARE, &solid);
        list.pop_layer();
        assert_eq!(first_layer(&list).reduced, None);
    }

    #[test]
    fn a_wide_blur_alone_in_a_clip_fills_the_outline() {
        // All but a circle, as a shadow is cut out under what casts it.
        let mut ring = Rect::new(-1.0, -1.0, 1001.0, 1001.0).to_path(0.1);
        ring.extend(kurbo::Circle::new((500.0, 500.0), 100.0).to_path(0.1));
        let ring = Shape::Path(ring);
        let place = Affine::translate((3.0, 4.0));
        let drawn = |outline: bool, more: bool| {
            let mut list = DrawList::new(1000, 1000);
            if outline {
                list.push_outline_clip(place, &ring, FillRule::EvenOdd, true);
            } else {
                list.push_clip(place, &ring, FillRule::EvenOdd, true);
            }
            list.push_blur(Affine::IDENTITY, 40.0);
            list.draw(Affine::scale(50.0), &SQUARE, &Style::solid(RED));
            list.pop_layer();
            if more {
                list.draw(Affine::IDENTITY, &SQUARE, &Style::solid(RED));
            }
            list.pop_clip();
            list
        };
        let list = drawn(false, false);
        assert_eq!(words(&list), ["layer 2..621 3..621", "draw", "end"]);
        let within = first_layer(&list).reduced.as_ref().unwrap().within.as_ref().unwrap();
        assert_eq!(**within, Outline {
            shape: mapped(place, ring.clone()),
            rule: FillRule::EvenOdd,
        });
        // A clip that holds more stays, and so does an outline whose mask others share.
        assert_eq!(words(&drawn(false, true)).len(), 6);
        assert_eq!(words(&drawn(true, false)).len(), 5);
    }

    /// The layer and the draw of one blurred shape in a list of 400 pixels a side.
    fn stamped(
        prepare: &dyn Fn(&mut DrawList),
        transform: Affine,
        shape: BlurredShape,
    ) -> (Layer, Draw) {
        stamped_as(prepare, transform, shape, BlendMode::default())
    }

    fn stamped_as(
        prepare: &dyn Fn(&mut DrawList),
        transform: Affine,
        shape: BlurredShape,
        blend: BlendMode,
    ) -> (Layer, Draw) {
        let mut list = DrawList::new(400, 400);
        prepare(&mut list);
        let first = list.steps().len();
        list.blurred(transform, &shape, blend);
        let [Step::Layer(layer), Step::Draw(draw), Step::EndLayer] = &list.steps()[first..] else {
            panic!("a blurred shape is a layer around a draw");
        };
        (layer.clone(), draw.clone())
    }

    const THUMB: BlurredShape = BlurredShape {
        rect: Rect::new(10.25, 20.0, 24.25, 34.0),
        radius: 7.0,
        deviation: 1.5,
        color: 0x4000_0000,
    };

    #[test]
    fn a_blurred_shape_has_the_stamp_of_the_same_shape_whole_pixels_away() {
        let nothing = |_: &mut DrawList| {};
        let at = |x: f64, y: f64| Affine::translate((x, y)) * Affine::scale(2.0);
        let (layer, draw) = stamped(&nothing, at(100.0, 50.0), THUMB);
        // In pixels from the one before its corner, which lies half a pixel in.
        assert_eq!(draw.transform, Affine::translate((120.0, 90.0)));
        let Shape::Path(outline) = &draw.shape else {
            panic!("a rounded rectangle is a path");
        };
        assert_eq!(outline.bounding_box(), Rect::new(0.5, 0.0, 28.5, 28.0));
        // Three deviations of three pixels and the pixel of the edge around the shape.
        assert_eq!(layer.bounds, Rect::new(110.0, 80.0, 159.0, 128.0));
        assert_eq!(layer.blur, Some((3.0, 3.0)));
        let stamp = layer.stamp.expect("nothing cuts the shape");

        // Moved by the transform, or drawn elsewhere in its own space.
        let (moved, drawn) = stamped(&nothing, at(107.0, 47.0), THUMB);
        assert_eq!(moved.stamp, Some(stamp));
        assert_eq!(moved.bounds, Rect::new(117.0, 77.0, 166.0, 125.0));
        assert_eq!((drawn.shape, drawn.anti_alias), (draw.shape.clone(), draw.anti_alias));
        assert_eq!(drawn.transform, Affine::translate((127.0, 87.0)));
        let mut elsewhere = THUMB;
        elsewhere.rect = THUMB.rect + Vec2::new(3.5, -1.5);
        assert_eq!(stamped(&nothing, at(100.0, 50.0), elsewhere).0.stamp, Some(stamp));
        // A third of a pixel between two frames of a scroll adds up to a whole one.
        let third = 1.0 / 3.0;
        let (first, _) = stamped(&nothing, at(100.0 + third, 50.0), THUMB);
        let (later, _) = stamped(&nothing, at(100.0 + third + 3.0, 50.0), THUMB);
        assert_eq!(later.stamp, first.stamp);
        assert!(first.stamp.is_some() && first.stamp != Some(stamp));

        // Part of a pixel away it is another picture, as is any other shape.
        let other = |shape: BlurredShape, transform| stamped(&nothing, transform, shape).0.stamp;
        let (mut larger, mut rounder, mut softer, mut darker) = (THUMB, THUMB, THUMB, THUMB);
        larger.rect.x1 += 0.5;
        rounder.radius = 6.0;
        softer.deviation = 1.75;
        darker.color = 0x5000_0000;
        let others = [
            other(THUMB, at(100.25, 50.0)),
            other(THUMB, at(100.0, 50.5)),
            other(THUMB, Affine::translate((100.0, 50.0)) * Affine::scale(2.5)),
            other(larger, at(100.0, 50.0)),
            other(rounder, at(100.0, 50.0)),
            other(softer, at(100.0, 50.0)),
            other(darker, at(100.0, 50.0)),
        ];
        for (index, one) in others.iter().enumerate() {
            assert!(one.is_some() && *one != Some(stamp), "{index}");
            assert!(!others[..index].contains(one), "{index}");
        }
    }

    #[test]
    fn a_blurred_shape_that_is_cut_has_the_stamp_of_one_cut_alike() {
        let nothing = |_: &mut DrawList| {};
        let at = |x: f64, y: f64| Affine::translate((x, y)) * Affine::scale(2.0);
        let stamp = |prepare: &dyn Fn(&mut DrawList), transform| {
            stamped(prepare, transform, THUMB).0.stamp
        };
        let whole = stamp(&nothing, at(100.0, 50.0));
        // The layer is 49 by 48 pixels from (10, 30) of the shape's transform. On the edges of
        // the target it is still whole, and past them the target cuts it.
        assert_eq!(stamp(&nothing, at(-10.0, -30.0)), whole);
        assert_eq!(stamp(&nothing, at(341.0, 322.0)), whole);
        let past = stamp(&nothing, at(-14.0, 50.0));
        assert!(past.is_some() && past != whole);
        assert_eq!(stamp(&nothing, at(-14.0, 57.0)), past);
        assert_ne!(stamp(&nothing, at(-15.0, 50.0)), past);
        assert_ne!(stamp(&nothing, at(100.0, -34.0)), past);

        // A clip cuts the layer as the target does: four pixels off its left here.
        let clipped = |x0: f64, x1: f64| {
            move |list: &mut DrawList| {
                let clip = Shape::Rect(Rect::new(x0, 0.0, x1, 400.0));
                list.push_clip(Affine::IDENTITY, &clip, FillRule::NonZero, true);
            }
        };
        assert_eq!(stamp(&clipped(110.0, 159.0), at(100.0, 50.0)), whole);
        assert_eq!(stamp(&clipped(114.0, 300.0), at(100.0, 50.0)), past);
        assert_eq!(stamp(&clipped(214.0, 300.0), at(200.0, 80.0)), past);
        let (layer, draw) = stamped(&clipped(114.0, 300.0), at(100.0, 50.0), THUMB);
        assert_eq!(layer.bounds, Rect::new(114.0, 80.0, 159.0, 128.0));
        assert_eq!(layer.scissor, Some(Rect::new(114.0, 0.0, 300.0, 400.0)));
        // The shape itself is drawn whole.
        assert_eq!((draw.scissor, draw.transform), (None, Affine::translate((120.0, 90.0))));
        // So does a clip that is no rectangle, by the rectangle around it.
        let round = |list: &mut DrawList| {
            let clip = Shape::Path(kurbo::Circle::new((214.0, 105.0), 100.0).to_path(0.1));
            list.push_clip(Affine::IDENTITY, &clip, FillRule::NonZero, true);
        };
        assert_eq!(stamp(&round, at(100.0, 50.0)), past);
    }

    #[test]
    fn a_blurred_shape_that_is_turned_grouped_or_large_has_no_stamp() {
        let nothing = |_: &mut DrawList| {};
        let at = |x: f64, y: f64| Affine::translate((x, y)) * Affine::scale(2.0);
        // Turned, mirrored or stretched, the shape is drawn as it was given.
        for transform in [
            Affine::translate((200.0, 50.0)) * Affine::rotate(0.3),
            Affine::new([0.0, 2.0, -2.0, 0.0, 200.0, 50.0]),
            Affine::translate((200.0, 50.0)) * Affine::scale_non_uniform(-2.0, 2.0),
            Affine::translate((100.0, 50.0)) * Affine::scale_non_uniform(2.0, 2.5),
        ] {
            let (layer, draw) = stamped(&nothing, transform, THUMB);
            assert_eq!((layer.stamp, draw.transform), (None, transform));
        }
        // A group around it is composited as a whole, and a blend mode is not source-over.
        let grouped = |list: &mut DrawList| {
            list.push_layer(Affine::IDENTITY, None, BlendMode::default(), 0.5);
            list.draw(Affine::IDENTITY, &SQUARE, &Style::solid(RED));
        };
        assert_eq!(stamped(&grouped, at(100.0, 50.0), THUMB).0.stamp, None);
        let plus = BlendMode::new(Mix::Normal, Compose::Plus);
        assert_eq!(stamped_as(&nothing, at(100.0, 50.0), THUMB, plus).0.stamp, None);
        // Larger than a surface keeps.
        let mut wide = THUMB;
        wide.rect.x1 = wide.rect.x0 + 117.5;
        assert!(stamped(&nothing, at(100.0, 50.0), wide).0.stamp.is_some());
        wide.rect.x1 += 0.5;
        assert_eq!(stamped(&nothing, at(100.0, 50.0), wide).0.stamp, None);
        // A picture is kept at its full size, and only what has none is drawn small.
        let mut soft = THUMB;
        soft.deviation = 5.0;
        let small = |transform: Affine| {
            let (layer, _) = stamped(&nothing, transform, soft);
            (layer.stamp.is_some(), layer.reduced.is_some())
        };
        assert_eq!(small(at(100.0, 50.0)), (true, false));
        assert_eq!(small(Affine::translate((200.0, 50.0)) * Affine::new([0.0, 2.0, -2.0, 0.0, 0.0, 0.0])), (false, true));
    }

    #[test]
    fn modes_that_read_the_content_below_are_layers_and_the_others_draws() {
        for (mix, compose) in [
            (Mix::Normal, Compose::Plus),
            (Mix::Normal, Compose::DestOut),
            (Mix::Screen, Compose::SrcOver),
        ] {
            let draw = drawn(Affine::IDENTITY, &mixed(mix, compose));
            assert_eq!(draw.blend, BlendMode::new(mix, compose));
        }
        let mut list = DrawList::new(100, 100);
        list.draw(Affine::IDENTITY, &SQUARE, &mixed(Mix::Normal, Compose::Dest));
        assert!(list.steps().is_empty());
        list.push_layer(Affine::IDENTITY, None, BlendMode::default(), 0.5);
        list.draw(Affine::IDENTITY, &SQUARE, &mixed(Mix::Multiply, Compose::SrcOver));
        list.pop_layer();
        // The content the draw blends with is the layer's.
        assert!(!list.reads_target());
        list.draw(Affine::IDENTITY, &SQUARE, &mixed(Mix::Multiply, Compose::SrcOver));
        assert!(list.reads_target());
        assert_eq!(
            words(&list),
            ["layer 0..11 0..11", "layer 0..11 0..11", "draw", "end", "end", "layer 0..11 0..11", "draw", "end"]
        );
    }

    fn ink(kind: peniko::Gradient, matrix: Affine, stops: &[(f32, u32)]) -> Ink {
        use peniko::color::{AlphaColor, Srgb};
        let stops: Vec<_> = stops
            .iter()
            .map(|&(at, color)| {
                let [a, r, g, b] = color.to_be_bytes();
                (at, AlphaColor::<Srgb>::from_rgba8(r, g, b, a))
            })
            .collect();
        gradient(&kind.with_stops(stops.as_slice()), matrix).unwrap()
    }

    #[test]
    fn a_linear_ramp_crosses_its_bands_under_a_matrix() {
        let ends = [(0.0, RED), (1.0, 0xff00_00ff)];
        // The bands of a diagonal ramp stretched across turn, so its ends are not mapped.
        let matrix = Affine::translate((3.0, 0.0)) * Affine::scale_non_uniform(4.0, 1.0);
        let kind = peniko::Gradient::new_linear((0.0, 0.0), (10.0, 10.0));
        let Ink::Linear { from, to, stops } = ink(kind.clone(), matrix, &ends) else {
            panic!("expected a linear ink");
        };
        assert_eq!(stops.len(), 2);
        let along = to - from;
        for (x, y) in [(0.0, 0.0), (10.0, 10.0), (7.0, -2.0)] {
            let expected = (x + y) / 20.0;
            let at = matrix * Point::new(x, y);
            assert!(((at - from).dot(along) / along.hypot2() - expected).abs() < 1e-9);
        }
        // Two stops inside the ramp are the ends of a shorter one.
        let kind = peniko::Gradient::new_linear((0.0, 0.0), (10.0, 0.0));
        let inner = ink(kind.clone(), Affine::IDENTITY, &[(0.25, RED), (0.75, 0xff00_00ff)]);
        let Ink::Linear { from, to, stops } = inner else {
            panic!("expected a linear ink");
        };
        assert_eq!((from.x, to.x), (2.5, 7.5));
        assert_eq!((stops[0].0, stops[1].0), (0.0, 1.0));
        // No length: Skia's last color. No area: nothing.
        let point = peniko::Gradient::new_linear((1.0, 1.0), (1.0, 1.0));
        assert_eq!(ink(point, Affine::IDENTITY, &ends), Ink::Solid(0xff00_00ff));
        assert_eq!(gradient(&kind.with_stops([].as_slice() as &[peniko::ColorStop]), Affine::IDENTITY), None);
    }

    #[test]
    fn a_short_ramp_is_drawn_in_a_space_where_it_is_long() {
        let kind = peniko::Gradient::new_linear((0.0, 0.0), (1.0, 0.0)).with_stops([
            peniko::color::palette::css::RED,
            peniko::color::palette::css::BLUE,
        ]);
        let mut style = Style::solid(0);
        style.brush = SinkBrush::Gradient(kind);
        style.stroke = Some(Stroke::new(0.5));
        let draw = drawn(Affine::scale(100.0), &style);
        let Ink::Linear { from, to, .. } = draw.ink else {
            panic!("expected a linear ink");
        };
        assert_eq!((to - from).hypot(), SHORTEST_RAMP);
        assert_eq!(draw.shape, Shape::Rect(Rect::new(0.0, 0.0, 160.0, 160.0)));
        assert_eq!(draw.stroke.unwrap().width, 8.0);
        assert_eq!(draw.transform, Affine::scale(100.0 / 16.0));
    }

    #[test]
    fn a_sweep_is_told_over_one_turn_from_the_x_axis() {
        let (white, black) = ([1.0; 4], [0.0, 0.0, 0.0, 1.0]);
        let grey = |stops: &[Stop]| -> Vec<(f32, f32)> {
            stops.iter().map(|&(at, color)| (at, color[0])).collect()
        };
        let ends = [(0.0, black), (1.0, white)];
        assert_eq!(grey(&turn(&ends, 0.0, 1.0)), [(0.0, 0.0), (1.0, 1.0)]);
        assert_eq!(
            grey(&turn(&ends, 0.25, 0.75)),
            [(0.0, 0.0), (0.25, 0.0), (0.75, 1.0), (1.0, 1.0)]
        );
        // The part before the axis is cut off, at the color it has there.
        assert_eq!(grey(&turn(&ends, -0.25, 0.75)), [(0.0, 0.25), (0.75, 1.0), (1.0, 1.0)]);
        assert_eq!(grey(&turn(&ends, 0.5, 1.5)), [(0.0, 0.0), (0.5, 0.0), (1.0, 0.5)]);
        assert_eq!(
            grey(&turn(&ends, 0.5, 0.5)),
            [(0.0, 0.0), (0.5, 0.0), (0.5, 1.0), (1.0, 1.0)]
        );
    }

    #[test]
    fn a_turned_image_is_drawn_in_its_own_space() {
        let mut style = Style::solid(0);
        style.brush = SinkBrush::Texture {
            texture: 7,
            region: None,
            extend: (Extend::Repeat, Extend::Pad),
            quality: ImageQuality::Low,
            alpha: 0.5,
        };
        style.brush_transform = Affine::translate((2.0, 3.0)) * Affine::scale_non_uniform(4.0, 0.5);
        let draw = drawn(Affine::IDENTITY, &style);
        assert_eq!((draw.alpha, &draw.shape), (0.5, &SQUARE));
        // Whole pixels need no smoothing.
        assert!(!draw.anti_alias);
        assert_eq!(
            draw.ink,
            Ink::Texture {
                texture: 7,
                region: None,
                repeat: (true, false),
                nearest: true,
                origin: Point::new(2.0, 3.0),
                scale: Vec2::new(4.0, 0.5),
            }
        );
        // Bottom-up textures come through a flip, under which a rectangle stays one.
        let flip = Affine::translate((0.0, 10.0)) * Affine::scale_non_uniform(1.0, -1.0);
        style.brush_transform = flip;
        style.stroke = Some(Stroke::new(1.0));
        let draw = drawn(Affine::scale(3.0), &style);
        assert_eq!(draw.transform, Affine::scale(3.0) * flip);
        assert_eq!(draw.stroke, None);
        style.stroke = None;
        let draw = drawn(Affine::scale(3.0), &style);
        assert_eq!(draw.shape, SQUARE);
        assert!(!draw.anti_alias);
    }

    fn letters(size: f32, change: impl Fn(&mut Glyphs<'_>)) -> impl Fn(&mut DrawList, Affine, Option<f64>) {
        let input = crate::text::tests::Input::new("Ho", &["Roboto"]);
        let paragraph = crate::text::tests::laid(
            &mut crate::text::tests::store(&["roboto"]),
            &input,
            200.0,
        );
        move |list, transform, stroke| {
            let run = &paragraph.runs[0];
            let placed = [(run.glyphs[0].0, 1.0, 20.0), (run.glyphs[1].0, 12.3, 20.0)];
            let mut glyphs = Glyphs {
                font: &run.font,
                size,
                coords: &run.coords,
                skew: None,
                embolden: false,
                placed: &placed,
            };
            change(&mut glyphs);
            list.glyphs(transform, &glyphs, RED, stroke).unwrap();
        }
    }

    #[test]
    fn upright_text_comes_from_the_atlas_in_pixels_of_the_target() {
        let mut list = DrawList::new(400, 400);
        let write = letters(20.0, |_| {});
        write(&mut list, Affine::translate((0.1, 0.4)) * Affine::scale(1.5), None);
        let [Step::Text(text)] = list.steps() else {
            panic!("expected text, got {:?}", list.steps());
        };
        assert_eq!((text.size, text.color, text.alpha), (30.0, RED, 1.0));
        // Quarters of a pixel across, whole rows down.
        let places: Vec<_> = text.glyphs.iter().map(|&(_, x, y)| (x, y)).collect();
        assert_eq!(places, [(1.5, 30.0), (18.5, 30.0)]);
        // The same text as a path covers the same pixels.
        let outlined = text.outlined();
        let covered = bounds(&outlined.shape);
        assert_eq!(outlined.transform, Affine::IDENTITY);
        assert!(covered.x0 > 1.5 && covered.x1 < 40.0 && covered.y1 < 31.0 && covered.y0 > 5.0);
        // Text outside the target is left out, glyph by glyph.
        let mut list = DrawList::new(400, 400);
        write(&mut list, Affine::translate((-45.0, 0.0)), None);
        write(&mut list, Affine::translate((-53.0, 0.0)), None);
        write(&mut list, Affine::translate((0.0, -60.0)), None);
        assert_eq!(words(&list), ["text 1"]);
    }

    #[test]
    fn a_layer_of_one_text_is_that_text() {
        let mut list = DrawList::new(400, 400);
        let write = letters(20.0, |_| {});
        let clip = Shape::Rect(Rect::new(2.0, 0.0, 90.0, 90.0));
        list.push_layer(Affine::IDENTITY, Some(&clip), BlendMode::default(), 0.5);
        write(&mut list, Affine::IDENTITY, None);
        list.pop_layer();
        let [Step::Text(text)] = list.steps() else {
            panic!("expected text, got {:?}", list.steps());
        };
        assert_eq!((text.alpha, text.scissor), (0.5, Some(Rect::new(2.0, 0.0, 90.0, 90.0))));
        // Two of them keep the layer, which covers what the glyphs may.
        let mut list = DrawList::new(400, 400);
        list.push_layer(Affine::IDENTITY, None, BlendMode::default(), 0.5);
        write(&mut list, Affine::translate((40.0, 40.0)), None);
        write(&mut list, Affine::translate((40.0, 80.0)), None);
        list.pop_layer();
        assert_eq!(words(&list), ["layer 21..93 20..120", "text 2", "text 2", "end"]);
    }

    #[test]
    fn text_the_atlas_does_not_take_is_a_path() {
        let path = |write: &dyn Fn(&mut DrawList, Affine, Option<f64>), transform, stroke| {
            let mut list = DrawList::new(4000, 4000);
            write(&mut list, transform, stroke);
            let [Step::Draw(draw)] = list.steps() else {
                panic!("expected a path, got {:?}", list.steps());
            };
            draw.clone()
        };
        // What a draw covers on the target.
        let covered = |draw: &Draw| {
            let Shape::Path(path) = &draw.shape else {
                panic!("expected a path, got {:?}", draw.shape);
            };
            (draw.transform * path).bounding_box()
        };
        let whole = |at: f64| (at - at.round()).abs() < 0.02;
        let plain = letters(20.0, |_| {});
        // Large text still stands on whole rows.
        let large = covered(&path(&plain, Affine::translate((0.0, 0.3)) * Affine::scale(5.0), None));
        assert!(large.y1 > 99.9 && large.y1 < 101.6, "{large:?}");
        // Stretched and turned a quarter, text is still fitted to the pixels it covers.
        let stretched = Affine::scale_non_uniform(1.37, 2.13);
        let stretched = covered(&path(&plain, stretched, None));
        assert!(whole(stretched.y0) && stretched.y0 > 5.0, "{stretched:?}");
        let quarter = Affine::translate((200.3, 0.0)) * Affine::new([0.0, 2.13, -2.13, 0.0, 0.0, 0.0]);
        let quarter = covered(&path(&plain, quarter, None));
        assert!(whole(quarter.x1), "{quarter:?}");
        // Turned otherwise, and larger still, it is not.
        let turned = Affine::translate((100.0, 0.0)) * Affine::rotate(0.3);
        let draw = path(&plain, turned, None);
        assert_eq!(draw.transform, turned);
        assert!(bounds(&draw.shape).height() < 20.0);
        let height = |scale| covered(&path(&plain, Affine::scale(scale), None)).height() / scale;
        assert!((height(8.93) - height(20.0)).abs() < 1e-4);
        let stroked = path(&plain, Affine::scale(2.0), Some(1.5));
        assert_eq!(stroked.stroke.unwrap().width, 1.5);
        // Leaning text moves right above the baseline and not on it.
        let upright = covered(&path(&plain, Affine::scale(5.0), None));
        let leaning = letters(20.0, |glyphs| glyphs.skew = Some(0.25));
        let leaning = covered(&path(&leaning, Affine::scale(5.0), None));
        assert!((leaning.x0 - upright.x0).abs() < 0.1 && leaning.x1 > upright.x1 + 5.0);
        let bold = letters(20.0, |glyphs| glyphs.embolden = true);
        let widened = covered(&path(&bold, Affine::scale(5.0), None));
        let half = outline::bold_width(20.0) * 5.0 / 2.0;
        assert!((upright.x0 - widened.x0 - half).abs() < 0.1, "{upright:?} {widened:?}");
        assert!((widened.y1 - upright.y1 - half).abs() < 0.1, "{upright:?} {widened:?}");
    }

    #[test]
    fn a_glyph_no_font_has_is_an_error() {
        let mut list = DrawList::new(400, 400);
        let input = crate::text::tests::Input::new("Ho", &["Roboto"]);
        let mut store = crate::text::tests::store(&["roboto"]);
        let run = &crate::text::tests::laid(&mut store, &input, 200.0).runs[0];
        let glyphs = Glyphs {
            font: &run.font,
            size: 20.0,
            coords: &[],
            skew: None,
            embolden: false,
            placed: &[(70_000, 0.0, 20.0)],
        };
        let error = list.glyphs(Affine::IDENTITY, &glyphs, RED, None).unwrap_err();
        assert!(error.contains("70000"), "{error}");
        assert!(list.steps().is_empty());
    }
}
