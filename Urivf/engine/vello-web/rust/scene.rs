// SPDX-License-Identifier: BSD-3-Clause
//! Turns frame commands into draws.
//!
//! Every `PaintCommand` is drawn directly, drawn from a CPU raster (paragraphs), or refused.
//! `support` lists which, and a test keeps it complete. A frame with a refused command never
//! reaches the GPU: the error names each command it lacks, why, and the pictures the first sits
//! in, so a frame is never drawn with parts missing.
//!
//! Paragraphs are laid out and rasterized by CanvasKit. The scene draws the raster registered
//! for the paragraph at the scale its transform needs; a frame that needs a raster the surface
//! lacks reports every such paragraph instead of drawing, and the caller registers them and
//! submits again. Like Skia's subpixel glyph positioning, an unrotated raster is drawn at the
//! quarter pixel the paragraph's origin falls on horizontally, and lands on whole pixels.

use std::collections::HashMap;
use std::fmt;

use vello_gpu::kurbo::{Affine, BezPath, Rect, Shape as _, Stroke};
use vello_gpu::peniko::{BlendMode, Extend, ImageQuality};

use crate::geometry::{self, FillRule, PathShape, RoundedRect, Simple};
use crate::paint::{self, Brush, MaskBlur, Paint};
use crate::shadow::{self, BlurredShape};
use crate::wire::{op, Command, Frame, Record, MAX_RECORDS};

/// Flutter's `saveLayer` depth limit, also `paintFrameLimits.layers`.
const MAX_PICTURE_DEPTH: usize = 32;
/// Stops a picture that draws itself many times from stalling the page.
const MAX_EXPANDED_RECORDS: usize = 1 << 20;
/// Records all registered pictures may hold: `workerResourceBytes` of wire records.
pub const MAX_PICTURE_RECORDS: usize = 96 * 1024 * 1024 / crate::wire::RECORD_BYTES;
/// Paragraph rasters are requested in steps of 1/64 pixel per unit.
const RASTER_SCALE_STEPS: f64 = 64.0;
pub const MIN_RASTER_SCALE: f64 = 1.0 / 16.0;
pub const MAX_RASTER_SCALE: f64 = 16.0;

/// How the renderer handles each command. The coverage test holds it to the SDK's table
/// (`vello-support.ts`) and to the opcodes the decoder knows.
#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Support {
    /// Vello draws it.
    Direct,
    /// Vello draws a CanvasKit raster of it.
    Raster,
    /// Vello draws it for the cases `refusals` does not name.
    Partial,
    /// Never drawn yet.
    Refused,
}

/// The support of a command opcode; `None` for a continuation row.
#[cfg(test)]
pub fn support(code: u32) -> Option<Support> {
    Some(match code {
        op::CLEAR => Support::Partial,
        op::SAVE | op::RESTORE | op::TRANSFORM | op::CLIP | op::RECT | op::RRECT => Support::Direct,
        op::MATRIX_A => Support::Partial,
        op::IMAGE | op::DRAW_IMAGE_RECT | op::DRAW_IMAGE_NINE => Support::Partial,
        op::PARAGRAPH => Support::Raster,
        op::DRAW_RECT
        | op::DRAW_SIMPLE_RRECT
        | op::DRAW_OVAL
        | op::DRAW_LINE
        | op::DRAW_PATH
        | op::DRAW_RRECT
        | op::DRAW_PAINT => Support::Partial,
        op::SAVE_LAYER => Support::Partial,
        op::CLIP_RECT | op::CLIP_SIMPLE_RRECT | op::CLIP_RRECT | op::CLIP_PATH => Support::Partial,
        op::DRAW_PICTURE => Support::Direct,
        op::DRAW_SHADOW => Support::Partial,
        op::SAVE_BACKDROP => Support::Refused,
        // Paint, effect and continuation rows belong to a command.
        _ => return None,
    })
}

/// A shape to fill or stroke.
#[derive(Debug, Clone, PartialEq)]
pub enum Shape {
    Rect(Rect),
    Path(BezPath),
}

impl Shape {
    fn bounds(&self) -> Rect {
        match self {
            Self::Rect(rect) => *rect,
            Self::Path(path) => path.bounding_box(),
        }
    }
}

/// A brush as the sink draws it: images are textures by now.
#[derive(Debug, Clone, PartialEq)]
pub enum SinkBrush {
    Solid(u32),
    Gradient(vello_gpu::peniko::Gradient),
    Texture {
        texture: u64,
        /// The part of the texture sampled, or the whole texture.
        region: Option<[u16; 4]>,
        extend: (Extend, Extend),
        quality: ImageQuality,
        alpha: f32,
    },
}

/// Everything about one draw but its geometry.
#[derive(Debug, Clone, PartialEq)]
pub struct Style {
    pub brush: SinkBrush,
    /// Maps brush space to the shape's local space.
    pub brush_transform: Affine,
    pub stroke: Option<Stroke>,
    pub rule: FillRule,
    pub blend: BlendMode,
    pub anti_alias: bool,
}

impl Style {
    fn solid(color: u32) -> Self {
        Self {
            brush: SinkBrush::Solid(color),
            brush_transform: Affine::IDENTITY,
            stroke: None,
            rule: FillRule::NonZero,
            blend: BlendMode::default(),
            anti_alias: true,
        }
    }
}

pub trait Sink {
    fn draw(&mut self, transform: Affine, shape: &Shape, style: &Style);
    fn blurred(&mut self, transform: Affine, shape: &BlurredShape, blend: BlendMode);
    fn push_clip(&mut self, transform: Affine, shape: &Shape, rule: FillRule, anti_alias: bool);
    fn pop_clip(&mut self);
    /// A group composited with `blend` and `opacity`, clipped to `clip` when given.
    fn push_layer(
        &mut self,
        transform: Affine,
        clip: Option<&Shape>,
        blend: BlendMode,
        opacity: f32,
    );
    /// A group whose content is blurred by a Gaussian of `deviation` local units, then
    /// composited source-over. `pop_layer` ends it.
    fn push_blur(&mut self, transform: Affine, deviation: f64);
    fn pop_layer(&mut self);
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
    /// Every distinct reason, in the order first met.
    pub reasons: Vec<&'static str>,
}

impl Unsupported {
    pub fn opcodes(&self) -> impl Iterator<Item = u32> + '_ {
        (0..64).filter(|bit| self.ops >> bit & 1 == 1)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum SceneError {
    MissingPicture {
        id: u32,
        generation: f64,
    },
    MissingImage {
        id: u32,
        generation: f64,
    },
    PictureDepth,
    Expansion,
    Unsupported(Unsupported),
    /// Paragraphs whose raster at the needed scale and phase the surface does not hold.
    Rasters(Vec<RasterNeed>),
}

/// A paragraph raster a frame needs.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RasterNeed {
    pub id: u32,
    /// Raster pixels per paragraph unit.
    pub scale: f64,
    /// Horizontal offset of the glyphs within the raster's pixels, in quarters of a pixel.
    pub phase: f64,
}

impl fmt::Display for SceneError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingPicture { id, generation } => {
                write!(f, "picture {id} generation {generation} is not registered")
            }
            Self::MissingImage { id, generation } => {
                write!(f, "image {id} generation {generation} is not registered")
            }
            Self::PictureDepth => write!(f, "pictures nest deeper than {MAX_PICTURE_DEPTH}"),
            Self::Expansion => {
                write!(
                    f,
                    "frame expands to more than {MAX_EXPANDED_RECORDS} records"
                )
            }
            Self::Rasters(needs) => {
                write!(f, "{} paragraphs need a raster:", needs.len())?;
                for need in needs.iter().take(8) {
                    write!(
                        f,
                        " {} at scale {} phase {}",
                        need.id, need.scale, need.phase
                    )?;
                }
                Ok(())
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
                    "; the frame has {} such commands: {}; reasons: {}",
                    unsupported.count,
                    names.join(", "),
                    unsupported.reasons.join(", ")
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

/// An image the surface holds as a texture.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ImageInfo {
    pub generation: f64,
    pub width: u32,
    pub height: u32,
    pub texture: u64,
}

/// One texture of a paragraph raster, at `x, y` raster pixels from the raster's origin.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Tile {
    pub texture: u64,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// A paragraph rasterized at `scale` pixels per unit. Raster pixel (0, 0) is the paragraph's
/// local point `(left, top)`.
#[derive(Debug, Clone, PartialEq)]
pub struct Raster {
    pub generation: f64,
    pub scale: f64,
    pub phase: f64,
    pub left: f64,
    pub top: f64,
    pub tiles: Vec<Tile>,
    pub bytes: usize,
    /// The last frame that drew it.
    pub used: u64,
}

/// What frames refer to by identity, besides pictures.
#[derive(Debug, Default)]
pub struct Library {
    pub pictures: Pictures,
    pub images: HashMap<u32, ImageInfo>,
    pub rasters: HashMap<u32, Raster>,
}

/// The raster scale a transform needs, rounded so a still view keeps its raster.
pub fn raster_scale(transform: Affine) -> f64 {
    let norm = transform.spectral_norm();
    ((norm * RASTER_SCALE_STEPS).round() / RASTER_SCALE_STEPS)
        .clamp(MIN_RASTER_SCALE, MAX_RASTER_SCALE)
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Outcome {
    /// ARGB color the whole target starts from, when the frame clears before it draws.
    pub clear: Option<u32>,
    pub drawn: u32,
    /// Paragraph identities the frame drew.
    pub paragraphs: Vec<u32>,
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
    /// A layer opened by this save, closed when it is restored.
    layer: bool,
}

struct Builder<'a, S: Sink> {
    sink: &'a mut S,
    library: &'a Library,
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
    needs: Vec<RasterNeed>,
    /// The raster scale and phase each paragraph first drew at in this frame. Later draws of
    /// the paragraph use that raster, so a frame never needs two of one paragraph and a
    /// resubmit after registering the rasters always finds them.
    chosen: HashMap<u32, (f64, f64)>,
}

/// Draws `frame` into `sink`, or explains why it cannot.
pub fn build<S: Sink>(
    frame: &Frame,
    library: &Library,
    placement: Placement,
    sink: &mut S,
) -> Result<Outcome, SceneError> {
    let mut builder = Builder {
        sink,
        library,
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
        needs: Vec::new(),
        chosen: HashMap::new(),
    };
    if !placement.whole {
        builder.sink.push_clip(
            Affine::IDENTITY,
            &Shape::Rect(placement.content),
            FillRule::NonZero,
            true,
        );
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
    if !builder.needs.is_empty() {
        return Err(SceneError::Rasters(builder.needs));
    }
    builder.outcome.paragraphs.sort_unstable();
    builder.outcome.paragraphs.dedup();
    Ok(builder.outcome)
}

fn rect(values: &[f64; 6]) -> Rect {
    Rect::new(
        values[0],
        values[1],
        values[0] + values[2],
        values[1] + values[3],
    )
}

fn fill_rule(even_odd: bool) -> FillRule {
    if even_odd {
        FillRule::EvenOdd
    } else {
        FillRule::NonZero
    }
}

/// The shape a simple shape draws as.
fn simple_shape(simple: Simple) -> Shape {
    match simple {
        Simple::Rect(rect) => Shape::Rect(rect.abs()),
        Simple::Rounded(rounded) => Shape::Path(rounded.to_path()),
        Simple::Oval(rect) => {
            let mut path = BezPath::new();
            geometry::append_oval(&mut path, rect);
            Shape::Path(path)
        }
    }
}

fn rounded_shape(rounded: RoundedRect) -> (Shape, Simple) {
    if rounded.is_rect() {
        (Shape::Rect(rounded.rect), Simple::Rect(rounded.rect))
    } else {
        (Shape::Path(rounded.to_path()), Simple::Rounded(rounded))
    }
}

impl<S: Sink> Builder<'_, S> {
    fn refuse(&mut self, op: u32, reason: &'static str) {
        if self.unsupported.count == 0 {
            self.unsupported.first = op;
            self.unsupported.first_reason = reason;
            self.unsupported.pictures = self.path.clone();
        }
        if !self.unsupported.reasons.contains(&reason) {
            self.unsupported.reasons.push(reason);
        }
        self.unsupported.count += 1;
        self.unsupported.ops |= 1 << op;
    }

    /// Whether drawing may go on: no error has been met. Draws after a refusal are skipped,
    /// though the rest of the frame is still read to report every refusal.
    fn drawing(&self) -> bool {
        self.unsupported.count == 0 && self.needs.is_empty()
    }

    fn save(&mut self, layer: bool) {
        self.saves.push(Saved {
            transform: self.transform,
            clips: self.clips,
            blocked: self.blocked,
            layer,
        });
    }

    fn restore(&mut self) {
        if let Some(saved) = self.saves.pop() {
            self.pop_clips(saved.clips);
            if saved.layer {
                self.sink.pop_layer();
            }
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

    /// Records one draw that reached the scene.
    fn drew(&mut self) {
        self.outcome.drawn += 1;
    }

    fn texture(&self, id: u32, generation: f64) -> Result<ImageInfo, SceneError> {
        self.library
            .images
            .get(&id)
            .filter(|image| image.generation == generation)
            .copied()
            .ok_or(SceneError::MissingImage { id, generation })
    }

    /// The style a paint draws with, its image shader resolved to a texture.
    fn style(&self, paint: &Paint) -> Result<Style, SceneError> {
        let (brush, brush_transform) = match &paint.brush {
            Brush::Solid(color) => (SinkBrush::Solid(*color), Affine::IDENTITY),
            Brush::Gradient(gradient, matrix) => (SinkBrush::Gradient(gradient.clone()), *matrix),
            Brush::Image(shader) => {
                let image = self.texture(shader.id, shader.generation)?;
                (
                    SinkBrush::Texture {
                        texture: image.texture,
                        region: None,
                        extend: shader.extend,
                        quality: shader.quality,
                        alpha: shader.alpha,
                    },
                    shader.matrix,
                )
            }
        };
        let stroke = paint.stroke.clone().map(|mut stroke| {
            if stroke.width <= 0.0 {
                // A hairline is one device pixel wide whatever the transform.
                let norm = self.transform.spectral_norm();
                stroke.width = if norm > 0.0 { 1.0 / norm } else { 1.0 };
            }
            stroke
        });
        Ok(Style {
            brush,
            brush_transform,
            stroke,
            rule: FillRule::NonZero,
            blend: paint.blend,
            anti_alias: paint.anti_alias,
        })
    }

    /// Draws `shape` with the command's paint; `simple` is set when it is a rectangle, oval or
    /// rounded rectangle, which a blur mask filter needs.
    fn paint_shape(
        &mut self,
        records: &[Record],
        command: &Command,
        shape: Shape,
        simple: Option<Simple>,
        rule: FillRule,
    ) -> Result<(), SceneError> {
        let code = records[command.head].op;
        let paint = match paint::paint(records, command) {
            Ok(paint) => paint,
            Err(reason) => {
                self.refuse(code, reason);
                return Ok(());
            }
        };
        if self.blocked {
            self.refuse(code, "perspective transform");
            return Ok(());
        }
        if let Some(MaskBlur::Normal(sigma)) = paint.mask {
            let Brush::Solid(color) = &paint.brush else {
                self.refuse(code, "mask filter on a shader paint");
                return Ok(());
            };
            let caster = simple
                .filter(|_| paint.stroke.is_none())
                .and_then(shadow::caster);
            let Some(caster) = caster else {
                // Skia blurs the coverage and shades it with the color; a blurred layer of the
                // solid draw is the same picture.
                if paint.blend != BlendMode::default() {
                    self.refuse(code, "mask filter with a blend mode");
                    return Ok(());
                }
                let mut style = self.style(&paint)?;
                style.rule = rule;
                if self.drawing() {
                    if sigma > 0.0 {
                        self.sink.push_blur(self.transform, sigma);
                        self.sink.draw(self.transform, &shape, &style);
                        self.sink.pop_layer();
                    } else {
                        self.sink.draw(self.transform, &shape, &style);
                    }
                }
                self.drew();
                return Ok(());
            };
            if self.drawing() {
                if sigma > 0.0 {
                    self.sink.blurred(
                        self.transform,
                        &BlurredShape {
                            rect: caster.rect,
                            radius: caster.radii[0].0,
                            deviation: sigma,
                            color: *color,
                        },
                        paint.blend,
                    );
                } else {
                    let mut style = Style::solid(*color);
                    style.blend = paint.blend;
                    self.sink.draw(self.transform, &shape, &style);
                }
            }
            self.drew();
            return Ok(());
        }
        let mut style = self.style(&paint)?;
        style.rule = rule;
        if self.drawing() {
            self.sink.draw(self.transform, &shape, &style);
        }
        self.drew();
        Ok(())
    }

    fn clear(&mut self, color: u32) {
        let first =
            self.outcome.drawn == 0 && self.clips == self.root_clips && self.saves.is_empty();
        if first && self.whole {
            self.outcome.clear = Some(color);
        } else if first || color >> 24 == 0xff {
            // The target starts transparent, and an opaque clear replaces the clipped pixels,
            // so either is a fill of the content in target space.
            if color >> 24 != 0 && self.drawing() {
                self.sink.draw(
                    Affine::IDENTITY,
                    &Shape::Rect(self.content),
                    &Style::solid(color),
                );
            }
            self.drew();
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

    /// The content in the current local space, for draws that cover the whole clip.
    fn local_content(&self) -> Option<Rect> {
        (self.transform.determinant() != 0.0)
            .then(|| self.transform.inverse().transform_rect_bbox(self.content))
    }

    fn clip(
        &mut self,
        code: u32,
        flags: u32,
        shape: Shape,
        simple: Option<Simple>,
        rule: FillRule,
    ) {
        if self.blocked {
            return self.refuse(code, "perspective transform");
        }
        let anti_alias = code == op::CLIP || flags & 1 != 0;
        let shape = if code != op::CLIP && flags & 2 != 0 {
            // A difference clip keeps what lies outside a simple shape: the content's bounds
            // with the shape cut out by the even-odd rule.
            let (Some(simple), Some(content)) = (simple, self.local_content()) else {
                return self.refuse(code, "difference clip of a path");
            };
            let mut path = BezPath::new();
            geometry::append_rect(
                &mut path,
                content
                    .inflate(1.0, 1.0)
                    .union(simple_shape(simple).bounds()),
            );
            match simple_shape(simple) {
                Shape::Rect(rect) => geometry::append_rect(&mut path, rect),
                Shape::Path(inner) => path.extend(inner),
            }
            if self.drawing() {
                self.sink.push_clip(
                    self.transform,
                    &Shape::Path(path),
                    FillRule::EvenOdd,
                    anti_alias,
                );
                self.clips += 1;
            }
            return;
        } else {
            shape
        };
        if self.drawing() {
            self.sink
                .push_clip(self.transform, &shape, rule, anti_alias);
            self.clips += 1;
        }
    }

    fn save_layer(&mut self, records: &[Record], command: &Command) {
        let record = &records[command.head];
        let (opacity, blend) = match paint::layer(records, command) {
            Ok(value) => value,
            Err(reason) => {
                self.refuse(op::SAVE_LAYER, reason);
                return self.save(false);
            }
        };
        let bounds = (record.flags & 1 != 0).then(|| rect(&record.values).abs());
        let plain = opacity >= 1.0 && blend == BlendMode::default() && bounds.is_none();
        if plain || !self.drawing() {
            return self.save(false);
        }
        if self.blocked {
            self.refuse(op::SAVE_LAYER, "perspective transform");
            return self.save(false);
        }
        // Drawing nothing at full transparency still needs the save for its restore.
        self.sink.push_layer(
            self.transform,
            bounds.map(Shape::Rect).as_ref(),
            blend,
            opacity,
        );
        self.save(true);
    }

    fn shadow(&mut self, record: &Record, rows: &[Record]) {
        if self.blocked {
            return self.refuse(op::DRAW_SHADOW, "perspective transform");
        }
        let shape = geometry::path_from_rows(rows);
        let f = |value: f64| value as f32;
        let height = f64::from(f(record.values[1]) * f(record.values[0]));
        if let Some(caster) = shape.simple.and_then(shadow::caster) {
            if self.drawing() {
                for shape in shadow::shadows(caster, self.transform, record.color, height) {
                    self.sink
                        .blurred(self.transform, &shape, BlendMode::default());
                }
            }
            return self.drew();
        }
        // Ganesh tessellates other casters (`SkShadowTessellator`). Vello blurs the path
        // itself, placed and blurred as the shadows of its bounding box would be.
        let bounds = shape.path.bounding_box();
        if self.drawing() && bounds.width() > 0.0 && bounds.height() > 0.0 {
            let caster = RoundedRect::uniform(bounds, 0.0);
            for blurred in shadow::shadows(caster, self.transform, record.color, height) {
                let fit = Affine::translate(blurred.rect.origin().to_vec2())
                    * Affine::scale_non_uniform(
                        blurred.rect.width() / bounds.width(),
                        blurred.rect.height() / bounds.height(),
                    )
                    * Affine::translate(-bounds.origin().to_vec2());
                self.sink.push_blur(self.transform, blurred.deviation);
                self.sink.draw(
                    self.transform * fit,
                    &Shape::Path(shape.path.clone()),
                    &Style::solid(blurred.color),
                );
                self.sink.pop_layer();
            }
        }
        self.drew();
    }

    /// The texture draw of `src` in an image onto `dst`.
    #[allow(clippy::too_many_arguments)]
    fn image(
        &mut self,
        image: ImageInfo,
        src: Rect,
        dst: Rect,
        quality: ImageQuality,
        alpha: f32,
        blend: BlendMode,
        strict: bool,
    ) {
        if src.is_zero_area() || dst.is_zero_area() || !self.drawing() {
            return;
        }
        let scale =
            Affine::scale_non_uniform(dst.width() / src.width(), dst.height() / src.height());
        let to_dst = Affine::translate((dst.x0, dst.y0)) * scale;
        let (region, brush_transform) = if strict
            && src.x0 >= 0.0
            && src.y0 >= 0.0
            && src.x1 <= f64::from(image.width)
            && src.y1 <= f64::from(image.height)
            && [src.x0, src.y0, src.x1, src.y1]
                .iter()
                .all(|v| v.fract() == 0.0)
        {
            (
                Some([src.x0 as u16, src.y0 as u16, src.x1 as u16, src.y1 as u16]),
                to_dst,
            )
        } else {
            (None, to_dst * Affine::translate((-src.x0, -src.y0)))
        };
        let style = Style {
            brush: SinkBrush::Texture {
                texture: image.texture,
                region,
                extend: (Extend::Pad, Extend::Pad),
                quality,
                alpha,
            },
            brush_transform,
            stroke: None,
            rule: FillRule::NonZero,
            blend,
            anti_alias: true,
        };
        self.sink.draw(self.transform, &Shape::Rect(dst), &style);
    }

    /// The alpha, blend mode and quality an image draw takes from its paint.
    fn image_paint(
        &mut self,
        records: &[Record],
        command: &Command,
    ) -> Option<(f32, BlendMode, u32)> {
        let code = records[command.head].op;
        let paint = match paint::paint(records, command) {
            Ok(paint) => paint,
            Err(reason) => {
                self.refuse(code, reason);
                return None;
            }
        };
        if paint.mask.is_some() {
            self.refuse(code, "mask filter on an image");
            return None;
        }
        // Skia ignores a shader on an image draw; a color filter would change the image.
        let record = &records[command.paint.unwrap()];
        if let Brush::Solid(color) = paint.brush {
            if color & 0x00ff_ffff != record.color & 0x00ff_ffff
                || color >> 24 != record.color >> 24
            {
                self.refuse(code, "color filter on an image");
                return None;
            }
        }
        if self.blocked {
            self.refuse(code, "perspective transform");
            return None;
        }
        Some((
            f32::from(paint.alpha) / 255.0,
            paint.blend,
            records[command.head].flags,
        ))
    }

    fn nine(
        &mut self,
        image: ImageInfo,
        center: Rect,
        dst: Rect,
        quality: ImageQuality,
        alpha: f32,
        blend: BlendMode,
    ) {
        let (width, height) = (f64::from(image.width), f64::from(image.height));
        // CanvasKit passes the center through an Int32Array, which truncates.
        let center = Rect::new(
            center.x0.trunc().clamp(0.0, width),
            center.y0.trunc().clamp(0.0, height),
            center.x1.trunc().clamp(0.0, width),
            center.y1.trunc().clamp(0.0, height),
        );
        // `SkLatticeIter` for a nine patch: fixed edges keep their size unless the
        // destination is too small, when they shrink and the center vanishes.
        let divide = |start: f64, end: f64, low: f64, high: f64, size: f64| {
            let fixed = low + (size - high);
            let length = end - start;
            if fixed <= length {
                [start, start + low, end - (size - high), end]
            } else {
                let scale = if fixed > 0.0 { length / fixed } else { 0.0 };
                let middle = start + low * scale;
                [start, middle, middle, end]
            }
        };
        let xs = divide(dst.x0, dst.x1, center.x0, center.x1, width);
        let ys = divide(dst.y0, dst.y1, center.y0, center.y1, height);
        let sx = [0.0, center.x0, center.x1, width];
        let sy = [0.0, center.y0, center.y1, height];
        for row in 0..3 {
            for column in 0..3 {
                self.image(
                    image,
                    Rect::new(sx[column], sy[row], sx[column + 1], sy[row + 1]),
                    Rect::new(xs[column], ys[row], xs[column + 1], ys[row + 1]),
                    quality,
                    alpha,
                    blend,
                    true,
                );
            }
        }
    }

    fn paragraph(&mut self, record: &Record) {
        if self.blocked {
            return self.refuse(op::PARAGRAPH, "perspective transform");
        }
        let transform = self.transform * Affine::translate((record.values[0], record.values[1]));
        if transform.determinant() == 0.0 {
            return;
        }
        let scale = raster_scale(transform);
        // A raster drawn at its own scale without rotation lands on whole device pixels. Its
        // glyphs were drawn at the quarter pixel the origin falls on, where Ganesh puts them.
        let [a, b, c, d, e, _] = transform.as_coeffs();
        let aligned = b == 0.0 && c == 0.0 && (a - scale).abs() < 1e-9 && (d - scale).abs() < 1e-9;
        let phase = if aligned {
            let quarter = ((e - e.floor()) * 4.0).round() / 4.0;
            if quarter < 1.0 {
                quarter
            } else {
                0.0
            }
        } else {
            0.0
        };
        let (wanted, phase) = *self.chosen.entry(record.id).or_insert((scale, phase));
        let raster = self.library.rasters.get(&record.id).filter(|raster| {
            raster.generation == record.generation
                && raster.scale == wanted
                && raster.phase == phase
        });
        let Some(raster) = raster else {
            if !self.needs.iter().any(|need| need.id == record.id) {
                self.needs.push(RasterNeed {
                    id: record.id,
                    scale: wanted,
                    phase,
                });
            }
            return;
        };
        // Another draw of the paragraph chose the raster: this one resamples it.
        let aligned = aligned && wanted == scale;
        self.outcome.paragraphs.push(record.id);
        if !self.drawing() {
            return;
        }
        let origin = transform * vello_gpu::kurbo::Point::new(raster.left, raster.top);
        let snapped = if aligned {
            let snap = |value: f64| (value + 0.5).floor() - value;
            Affine::translate((snap(origin.x), snap(origin.y))) * transform
        } else {
            transform
        };
        for tile in &raster.tiles {
            let x = raster.left + f64::from(tile.x) / scale;
            let y = raster.top + f64::from(tile.y) / scale;
            let bounds = Rect::new(
                x,
                y,
                x + f64::from(tile.width) / scale,
                y + f64::from(tile.height) / scale,
            );
            let style = Style {
                brush: SinkBrush::Texture {
                    texture: tile.texture,
                    region: None,
                    extend: (Extend::Pad, Extend::Pad),
                    quality: if aligned {
                        ImageQuality::Low
                    } else {
                        ImageQuality::Medium
                    },
                    alpha: 1.0,
                },
                brush_transform: Affine::translate((x, y)) * Affine::scale(1.0 / scale),
                stroke: None,
                rule: FillRule::NonZero,
                blend: BlendMode::default(),
                anti_alias: true,
            };
            self.sink.draw(snapped, &Shape::Rect(bounds), &style);
        }
        self.drew();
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
                op::SAVE => self.save(false),
                op::RESTORE => self.restore(),
                op::TRANSFORM => self.transform *= Affine::new(record.values),
                op::MATRIX_A => self.concat_matrix(&records[command.head..command.end]),
                op::CLIP => {
                    let bounds = rect(&record.values).abs();
                    self.clip(
                        record.op,
                        1,
                        Shape::Rect(bounds),
                        Some(Simple::Rect(bounds)),
                        FillRule::NonZero,
                    )
                }
                op::CLIP_RECT => {
                    let bounds = rect(&record.values).abs();
                    self.clip(
                        record.op,
                        record.flags,
                        Shape::Rect(bounds),
                        Some(Simple::Rect(bounds)),
                        FillRule::NonZero,
                    )
                }
                op::CLIP_SIMPLE_RRECT | op::CLIP_RRECT => {
                    let rounded = if record.op == op::CLIP_RRECT {
                        RoundedRect::from_records(record, &rows[0])
                    } else {
                        RoundedRect::from_xywh_radius(&record.values)
                    };
                    let (shape, simple) = rounded_shape(rounded);
                    self.clip(
                        record.op,
                        record.flags,
                        shape,
                        Some(simple),
                        FillRule::NonZero,
                    )
                }
                op::CLIP_PATH => {
                    let PathShape { path, simple } = geometry::path_from_rows(rows);
                    self.clip(
                        record.op,
                        record.flags,
                        Shape::Path(path),
                        simple,
                        fill_rule(record.color & 1 != 0),
                    )
                }
                op::RECT => {
                    if self.blocked {
                        self.refuse(op::RECT, "perspective transform");
                    } else {
                        if self.drawing() {
                            self.sink.draw(
                                self.transform,
                                &Shape::Rect(rect(&record.values).abs()),
                                &Style::solid(record.color),
                            );
                        }
                        self.drew();
                    }
                }
                op::RRECT => {
                    if self.blocked {
                        self.refuse(op::RRECT, "perspective transform");
                    } else {
                        let (shape, _) =
                            rounded_shape(RoundedRect::from_xywh_radius(&record.values));
                        if self.drawing() {
                            self.sink
                                .draw(self.transform, &shape, &Style::solid(record.color));
                        }
                        self.drew();
                    }
                }
                op::DRAW_RECT => {
                    let bounds = rect(&record.values).abs();
                    self.paint_shape(
                        records,
                        command,
                        Shape::Rect(bounds),
                        Some(Simple::Rect(bounds)),
                        FillRule::NonZero,
                    )?
                }
                op::DRAW_SIMPLE_RRECT | op::DRAW_RRECT => {
                    let rounded = if record.op == op::DRAW_RRECT {
                        RoundedRect::from_records(record, &rows[0])
                    } else {
                        RoundedRect::from_xywh_radius(&record.values)
                    };
                    let (shape, simple) = rounded_shape(rounded);
                    let simple = match simple {
                        Simple::Rounded(value) if value.is_oval() => Simple::Oval(value.rect),
                        other => other,
                    };
                    self.paint_shape(records, command, shape, Some(simple), FillRule::NonZero)?
                }
                op::DRAW_OVAL => {
                    let bounds = rect(&record.values).abs();
                    let mut path = BezPath::new();
                    geometry::append_oval(&mut path, bounds);
                    self.paint_shape(
                        records,
                        command,
                        Shape::Path(path),
                        Some(Simple::Oval(bounds)),
                        FillRule::NonZero,
                    )?
                }
                op::DRAW_LINE => {
                    let v = &record.values;
                    let mut path = BezPath::new();
                    path.move_to((v[0], v[1]));
                    path.line_to((v[2], v[3]));
                    self.line(records, command, path)?
                }
                op::DRAW_PATH => {
                    let PathShape { path, simple } = geometry::path_from_rows(rows);
                    self.paint_shape(
                        records,
                        command,
                        Shape::Path(path),
                        simple,
                        fill_rule(record.color & 1 != 0),
                    )?
                }
                op::DRAW_PAINT => match self.local_content() {
                    Some(content) => self.paint_shape(
                        records,
                        command,
                        Shape::Rect(content),
                        None,
                        FillRule::NonZero,
                    )?,
                    None => self.drew(),
                },
                op::DRAW_SHADOW => self.shadow(record, rows),
                op::SAVE_LAYER => self.save_layer(records, command),
                op::SAVE_BACKDROP => {
                    self.refuse(op::SAVE_BACKDROP, "backdrop filter");
                    self.save(false);
                }
                op::IMAGE => {
                    if self.blocked {
                        self.refuse(op::IMAGE, "perspective transform");
                    } else {
                        let image = self.texture(record.id, record.generation)?;
                        let src =
                            Rect::new(0.0, 0.0, f64::from(image.width), f64::from(image.height));
                        self.image(
                            image,
                            src,
                            rect(&record.values),
                            ImageQuality::Low,
                            1.0,
                            BlendMode::default(),
                            false,
                        );
                        self.drew();
                    }
                }
                op::DRAW_IMAGE_RECT | op::DRAW_IMAGE_NINE => {
                    let image = self.texture(record.id, record.generation)?;
                    if let Some((alpha, blend, quality)) = self.image_paint(records, command) {
                        let dst = rect(&rows[0].values);
                        if record.op == op::DRAW_IMAGE_RECT {
                            self.image(
                                image,
                                rect(&record.values),
                                dst,
                                paint::image_quality(quality),
                                alpha,
                                blend,
                                false,
                            );
                        } else {
                            let quality = if quality == 0 {
                                ImageQuality::Low
                            } else {
                                ImageQuality::Medium
                            };
                            self.nine(image, rect(&record.values), dst, quality, alpha, blend);
                        }
                        self.drew();
                    }
                }
                op::PARAGRAPH => self.paragraph(record),
                op::DRAW_PICTURE => {
                    if depth >= MAX_PICTURE_DEPTH {
                        return Err(SceneError::PictureDepth);
                    }
                    let nested = self
                        .library
                        .pictures
                        .get(record.id, record.generation)
                        .ok_or(SceneError::MissingPicture {
                            id: record.id,
                            generation: record.generation,
                        })?;
                    let (saves, clips) = (self.saves.len(), self.clips);
                    self.save(false);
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

    /// `drawLine` strokes whatever the paint's style.
    fn line(
        &mut self,
        records: &[Record],
        command: &Command,
        path: BezPath,
    ) -> Result<(), SceneError> {
        let paint = match paint::paint(records, command) {
            Ok(mut paint) => {
                if paint.stroke.is_none() {
                    let record = &records[command.paint.unwrap()];
                    let mut stroke = Stroke::new(record.values[0]);
                    let cap = match (record.flags >> 1) & 3 {
                        1 => vello_gpu::kurbo::Cap::Round,
                        2 => vello_gpu::kurbo::Cap::Square,
                        _ => vello_gpu::kurbo::Cap::Butt,
                    };
                    stroke.start_cap = cap;
                    stroke.end_cap = cap;
                    paint.stroke = Some(stroke);
                }
                paint
            }
            Err(reason) => {
                self.refuse(op::DRAW_LINE, reason);
                return Ok(());
            }
        };
        if paint.mask.is_some() {
            self.refuse(op::DRAW_LINE, "mask filter on a line");
            return Ok(());
        }
        if self.blocked {
            self.refuse(op::DRAW_LINE, "perspective transform");
            return Ok(());
        }
        let style = self.style(&paint)?;
        if self.drawing() {
            self.sink.draw(self.transform, &Shape::Path(path), &style);
        }
        self.drew();
        Ok(())
    }
}

/// A frame that cannot hold more records than one wire packet.
const _: () = assert!(MAX_RECORDS <= MAX_EXPANDED_RECORDS);

fn color(argb: u32) -> vello_gpu::color::AlphaColor<vello_gpu::color::Srgb> {
    let [a, r, g, b] = argb.to_be_bytes();
    vello_gpu::color::AlphaColor::from_rgba8(r, g, b, a)
}

fn vello_fill(rule: FillRule) -> vello_gpu::peniko::Fill {
    match rule {
        FillRule::NonZero => vello_gpu::peniko::Fill::NonZero,
        FillRule::EvenOdd => vello_gpu::peniko::Fill::EvenOdd,
    }
}

/// Without anti-aliasing a pixel is covered when more than half of it is.
fn aliasing(anti_alias: bool) -> Option<u8> {
    (!anti_alias).then_some(128)
}

impl Sink for vello_gpu::Scene {
    fn draw(&mut self, transform: Affine, shape: &Shape, style: &Style) {
        use vello_gpu::peniko::ImageSampler;
        use vello_gpu::{ImageSource, PaintType, RectU16, TextureId, TextureRegion};

        self.set_transform(transform);
        self.set_aliasing_threshold(aliasing(style.anti_alias));
        self.set_fill_rule(vello_fill(style.rule));
        self.set_blend_mode(style.blend);
        match &style.brush {
            SinkBrush::Solid(argb) => {
                self.reset_paint_transform();
                self.set_paint(color(*argb));
            }
            SinkBrush::Gradient(gradient) => {
                self.set_paint_transform(style.brush_transform);
                self.set_paint(PaintType::Gradient(gradient.clone()));
            }
            SinkBrush::Texture {
                texture,
                region,
                extend,
                quality,
                alpha,
            } => {
                let region = region.map_or(TextureRegion::Full, |[x0, y0, x1, y1]| {
                    TextureRegion::Rect(RectU16::new(x0, y0, x1, y1))
                });
                self.set_paint_transform(style.brush_transform);
                self.set_paint(PaintType::Image(vello_gpu::Image {
                    image: ImageSource::external_texture(TextureId(*texture), region, true),
                    sampler: ImageSampler {
                        x_extend: extend.0,
                        y_extend: extend.1,
                        quality: *quality,
                        alpha: *alpha,
                    },
                }));
            }
        }
        match (&style.stroke, shape) {
            (None, Shape::Rect(rect)) => self.fill_rect(rect),
            (None, Shape::Path(path)) => self.fill_path(path),
            (Some(stroke), Shape::Rect(rect)) => {
                self.set_stroke(stroke.clone());
                self.stroke_rect(rect);
            }
            (Some(stroke), Shape::Path(path)) => {
                self.set_stroke(stroke.clone());
                self.stroke_path(path);
            }
        }
        self.set_blend_mode(BlendMode::default());
        self.reset_paint_transform();
        self.set_aliasing_threshold(None);
    }

    fn blurred(&mut self, transform: Affine, shape: &BlurredShape, blend: BlendMode) {
        self.set_transform(transform);
        self.reset_paint_transform();
        self.set_blend_mode(blend);
        self.set_paint(color(shape.color));
        self.fill_blurred_rounded_rect(&shape.rect, shape.radius as f32, shape.deviation as f32);
        self.set_blend_mode(BlendMode::default());
    }

    fn push_clip(&mut self, transform: Affine, shape: &Shape, rule: FillRule, anti_alias: bool) {
        self.set_transform(transform);
        self.set_aliasing_threshold(aliasing(anti_alias));
        self.set_fill_rule(vello_fill(rule));
        match shape {
            Shape::Rect(rect) => self.push_clip_rect(rect),
            Shape::Path(path) => self.push_clip_path(path),
        }
        self.set_aliasing_threshold(None);
    }

    fn pop_clip(&mut self) {
        vello_gpu::Scene::pop_clip(self);
    }

    fn push_layer(
        &mut self,
        transform: Affine,
        clip: Option<&Shape>,
        blend: BlendMode,
        opacity: f32,
    ) {
        self.set_transform(transform);
        self.set_fill_rule(vello_gpu::peniko::Fill::NonZero);
        let clip = clip.map(|shape| match shape {
            Shape::Rect(rect) => rect.to_path(0.1),
            Shape::Path(path) => path.clone(),
        });
        vello_gpu::Scene::push_layer(self, clip.as_ref(), Some(blend), Some(opacity), None, None);
    }

    fn push_blur(&mut self, transform: Affine, deviation: f64) {
        use vello_gpu::filter_effects::{EdgeMode, Filter, FilterPrimitive};
        self.set_transform(transform);
        let deviation = deviation as f32;
        self.push_filter_layer(Filter::from_primitive(FilterPrimitive::GaussianBlur {
            std_deviation_x: deviation,
            std_deviation_y: deviation,
            edge_mode: EdgeMode::None,
        }));
    }

    fn pop_layer(&mut self) {
        vello_gpu::Scene::pop_layer(self);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::tests::{encode, fill as fill_paint, record};
    use crate::wire::{decode, op};

    #[derive(Debug, PartialEq)]
    enum Call {
        Fill([f64; 6], [f64; 4], u32),
        Draw([f64; 6], &'static str),
        Blur([f64; 6], [f64; 4], u32),
        Push([f64; 6], [f64; 4]),
        Pop,
        Layer(f32),
        BlurLayer(f64),
        PopLayer,
    }

    #[derive(Default)]
    struct Log(Vec<Call>);

    fn edges(rect: Rect) -> [f64; 4] {
        [rect.x0, rect.y0, rect.x1, rect.y1]
    }

    impl Sink for Log {
        fn draw(&mut self, transform: Affine, shape: &Shape, style: &Style) {
            let call = match (shape, &style.brush, &style.stroke) {
                (Shape::Rect(rect), SinkBrush::Solid(color), None) => {
                    Call::Fill(transform.as_coeffs(), edges(*rect), *color)
                }
                (_, SinkBrush::Texture { .. }, _) => Call::Draw(transform.as_coeffs(), "texture"),
                (_, _, Some(_)) => Call::Draw(transform.as_coeffs(), "stroke"),
                (Shape::Path(_), _, None) => Call::Draw(transform.as_coeffs(), "path"),
                (_, SinkBrush::Gradient(_), None) => Call::Draw(transform.as_coeffs(), "gradient"),
            };
            self.0.push(call);
        }
        fn blurred(&mut self, transform: Affine, shape: &BlurredShape, _blend: BlendMode) {
            self.0.push(Call::Blur(
                transform.as_coeffs(),
                edges(shape.rect),
                shape.color,
            ));
        }
        fn push_clip(&mut self, transform: Affine, shape: &Shape, _rule: FillRule, _aa: bool) {
            self.0
                .push(Call::Push(transform.as_coeffs(), edges(shape.bounds())));
        }
        fn pop_clip(&mut self) {
            self.0.push(Call::Pop);
        }
        fn push_layer(&mut self, _t: Affine, _clip: Option<&Shape>, _b: BlendMode, opacity: f32) {
            self.0.push(Call::Layer(opacity));
        }
        fn push_blur(&mut self, _t: Affine, deviation: f64) {
            self.0.push(Call::BlurLayer(deviation));
        }
        fn pop_layer(&mut self) {
            self.0.push(Call::PopLayer);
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
        library: &Library,
        placement: Placement,
    ) -> (Result<Outcome, SceneError>, Vec<Call>) {
        let mut log = Log::default();
        let outcome = build(&frame(records), library, placement, &mut log);
        (outcome, log.0)
    }

    fn run(records: &[Record], library: &Library) -> (Result<Outcome, SceneError>, Vec<Call>) {
        run_at(records, library, whole())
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

    fn with_picture(id: u32, generation: f64, records: &[Record]) -> Library {
        let mut library = Library::default();
        library
            .pictures
            .insert(id, generation, frame(records))
            .unwrap();
        library
    }

    #[test]
    fn every_command_opcode_has_a_support_class() {
        for code in 1..=op::LAST {
            let continuation = matches!(
                code,
                op::PAINT
                    | op::MATRIX_B
                    | op::MATRIX_C
                    | op::PATH_ROW
                    | op::RRECT_ROW
                    | op::EFFECTS
                    | op::EFFECT_ROW
                    | 29
                    | op::EFFECT_DATA
                    | op::IMAGE_RECT_DST
                    | op::IMAGE_NINE_DST
            );
            assert_eq!(
                support(code).is_none(),
                continuation,
                "opcode {code} ({})",
                op::name(code)
            );
        }
        for code in paint::PAINTED {
            assert!(support(code).is_some());
        }
    }

    /// The SDK documents the same classes (`vello-support.ts`); a command named by several
    /// opcodes takes the weakest of theirs.
    #[test]
    fn command_support_matches_the_sdk_table() {
        const SDK: &str = include_str!("../../../sdk/src/backends/browser/vello-support.ts");
        let start = SDK.find("velloCommandSupport").expect("SDK table");
        let table = &SDK[start..start + SDK[start..].find("});").expect("table end")];
        let mut sdk = std::collections::BTreeMap::new();
        for line in table.lines() {
            let line = line.trim();
            if let Some((name, class)) = line.strip_suffix("',").and_then(|l| l.split_once(": '")) {
                sdk.insert(name.to_owned(), class.to_owned());
            }
        }
        let rank = |support| match support {
            Support::Refused => 0,
            Support::Partial => 1,
            Support::Raster => 2,
            Support::Direct => 3,
        };
        let mut rust: std::collections::BTreeMap<String, Support> = Default::default();
        for code in 1..=op::LAST {
            let Some(class) = support(code) else { continue };
            let name = op::name(code).to_owned();
            let weakest = rust.get(&name).map_or(class, |&other| {
                if rank(other) < rank(class) {
                    other
                } else {
                    class
                }
            });
            rust.insert(name, weakest);
        }
        let rust: std::collections::BTreeMap<String, String> = rust
            .into_iter()
            .map(|(name, class)| (name, format!("{class:?}").to_lowercase()))
            .collect();
        assert_eq!(rust, sdk);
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
            &Library::default(),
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
    fn rounded_shapes_paths_and_strokes_draw_as_paths() {
        let (outcome, calls) = run(
            &[
                fill_paint(RED),
                record(op::DRAW_SIMPLE_RRECT, 0, &[0.0, 0.0, 10.0, 10.0, 3.0]),
                Record {
                    flags: paint::SRC_OVER << 6 | 1,
                    ..fill_paint(RED)
                },
                record(op::DRAW_RECT, 0, &[0.0, 0.0, 4.0, 4.0]),
                fill_paint(RED),
                record(op::DRAW_LINE, 0, &[0.0, 0.0, 4.0, 4.0]),
                fill_paint(RED),
                Record {
                    generation: 1.0,
                    ..record(op::DRAW_PATH, 1, &[])
                },
                record(op::PATH_ROW, 13, &[0.0, 0.0, 4.0, 4.0]),
            ],
            &Library::default(),
        );
        assert_eq!(outcome.unwrap().drawn, 4);
        assert_eq!(
            calls,
            vec![
                Call::Draw(SCALE, "path"),
                Call::Draw(SCALE, "stroke"),
                Call::Draw(SCALE, "stroke"),
                Call::Draw(SCALE, "path"),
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
            &Library::default(),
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
            &Library::default(),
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
            &Library::default(),
        );
        assert_eq!(outcome.unwrap().drawn, 1);
        let kinds: Vec<_> = calls
            .iter()
            .map(|call| match call {
                Call::Push(..) => '+',
                Call::Pop => '-',
                _ => 'f',
            })
            .collect();
        // The last clip is still open when the frame ends and is closed for the sink.
        assert_eq!(kinds, ['+', '+', 'f', '-', '-', '+', '-']);
    }

    #[test]
    fn difference_clips_cut_simple_shapes_out_of_the_content() {
        let (outcome, calls) = run(
            &[
                Record {
                    flags: 3,
                    ..record(op::CLIP_RECT, 0, &[10.0, 10.0, 5.0, 5.0])
                },
                record(op::RECT, RED, &[0.0, 0.0, 50.0, 50.0]),
            ],
            &Library::default(),
        );
        assert_eq!(outcome.unwrap().drawn, 1);
        // The clip covers the whole content, in local units, and a pixel more.
        assert_eq!(calls[0], Call::Push(SCALE, [-1.0, -1.0, 101.0, 51.0]));
        let path = refused(
            run(
                &[
                    Record {
                        flags: 2,
                        generation: 2.0,
                        ..record(op::CLIP_PATH, 0, &[])
                    },
                    record(op::PATH_ROW, 1, &[0.0, 0.0]),
                    record(op::PATH_ROW, 3, &[4.0, 4.0]),
                ],
                &Library::default(),
            )
            .0,
        );
        assert_eq!(path.first_reason, "difference clip of a path");
    }

    #[test]
    fn later_opaque_clear_fills_the_content_inside_the_clip() {
        let (outcome, calls) = run(
            &[
                record(op::CLIP, 0, &[0.0, 0.0, 10.0, 10.0]),
                record(op::CLEAR, RED, &[]),
            ],
            &Library::default(),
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
        let library = with_picture(
            7,
            2.0,
            &[
                record(op::TRANSFORM, 0, &[1.0, 0.0, 0.0, 1.0, 100.0, 0.0]),
                record(op::CLIP, 0, &[0.0, 0.0, 9.0, 9.0]),
                record(op::RECT, RED, &[0.0, 0.0, 1.0, 1.0]),
            ],
        );
        let (outcome, calls) = run(
            &[
                picture(7, 2.0),
                record(op::RECT, WHITE, &[0.0, 0.0, 1.0, 1.0]),
            ],
            &library,
        );
        assert_eq!(outcome.unwrap().drawn, 2);
        assert_eq!(calls[2], Call::Pop);
        assert_eq!(calls[3], Call::Fill(SCALE, [0.0, 0.0, 1.0, 1.0], WHITE));

        assert_eq!(
            run(&[picture(7, 3.0)], &library).0,
            Err(SceneError::MissingPicture {
                id: 7,
                generation: 3.0
            })
        );
    }

    #[test]
    fn stops_pictures_that_draw_themselves() {
        let library = with_picture(1, 1.0, &[picture(1, 1.0)]);
        assert_eq!(
            run(&[picture(1, 1.0)], &library).0,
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
        let library = with_picture(
            5,
            1.0,
            &[
                fill_paint(RED),
                record(op::SAVE_BACKDROP, 0, &[]),
                record(op::RESTORE, 0, &[]),
            ],
        );
        let (outcome, calls) = run(
            &[
                // Runtime shader.
                fill_paint(RED),
                record(op::EFFECTS, 0, &[1.0, 0.0, 0.0, 0.0]),
                record(op::EFFECT_ROW, 5, &[]),
                record(op::DRAW_RECT, 0, &[0.0, 0.0, 4.0, 4.0]),
                // A difference clip of a path.
                Record {
                    flags: 2,
                    generation: 1.0,
                    ..record(op::CLIP_PATH, 0, &[])
                },
                record(op::PATH_ROW, 1, &[0.0, 0.0]),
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
            &library,
        );
        let unsupported = refused(outcome);
        // Nothing reaches the scene after the first refusal.
        assert!(calls.is_empty());
        assert_eq!(unsupported.count, 5);
        assert_eq!(
            unsupported.opcodes().collect::<Vec<_>>(),
            [
                op::RECT,
                op::DRAW_RECT,
                op::MATRIX_A,
                op::CLIP_PATH,
                op::SAVE_BACKDROP
            ]
        );
        assert_eq!(
            (unsupported.first, unsupported.first_reason),
            (op::DRAW_RECT, "runtime shader")
        );
        assert!(unsupported.pictures.is_empty());
        let message = SceneError::Unsupported(unsupported).to_string();
        assert!(message.starts_with("drawRect (runtime shader, opcode 11) is not drawn yet"));
        assert!(message.contains("saveBackdropFilter (38)"));
        assert!(message.contains("backdrop filter"));

        let unsupported = refused(run(&[picture(5, 1.0)], &library).0);
        assert_eq!(
            (unsupported.first, &unsupported.pictures),
            (op::SAVE_BACKDROP, &vec![5])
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
            &Library::default(),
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
    fn layers_carry_group_opacity_and_plain_layers_draw_their_contents() {
        let (outcome, calls) = run(
            &[
                fill_paint(WHITE),
                record(op::SAVE_LAYER, 0, &[]),
                record(op::RECT, RED, &[0.0, 0.0, 1.0, 1.0]),
                record(op::RESTORE, 0, &[]),
            ],
            &Library::default(),
        );
        assert_eq!(outcome.unwrap().drawn, 1);
        assert_eq!(calls.len(), 1);
        let (outcome, calls) = run(
            &[
                fill_paint(0x80ff_ffff),
                record(op::SAVE_LAYER, 0, &[]),
                record(op::RECT, RED, &[0.0, 0.0, 1.0, 1.0]),
                record(op::RECT, RED, &[0.0, 0.0, 1.0, 1.0]),
                record(op::RESTORE, 0, &[]),
            ],
            &Library::default(),
        );
        assert_eq!(outcome.unwrap().drawn, 2);
        // The group fades as a whole; its draws keep their own color.
        assert_eq!(calls[0], Call::Layer(128.0 / 255.0));
        assert_eq!(calls[1], Call::Fill(SCALE, [0.0, 0.0, 1.0, 1.0], RED));
        assert_eq!(calls[3], Call::PopLayer);
    }

    #[test]
    fn shadows_and_blurred_rounded_rectangles() {
        let (outcome, calls) = run(
            &[
                Record {
                    id: 1,
                    ..record(op::DRAW_SHADOW, 0xff00_0000, &[4.0, 2.0])
                },
                record(op::PATH_ROW, 14, &[0.0, 0.0, 40.0, 20.0, 4.0, 4.0]),
                record(op::RRECT_ROW, 0, &[4.0, 4.0, 4.0, 4.0, 4.0, 4.0]),
                fill_paint(0x4000_0000),
                record(op::EFFECTS, 0, &[0.0, 0.0, 0.0, 1.0]),
                record(op::EFFECT_ROW, 30, &[3.0]),
                record(op::DRAW_SIMPLE_RRECT, 0, &[0.0, 0.0, 40.0, 20.0, 4.0]),
            ],
            &Library::default(),
        );
        assert_eq!(outcome.unwrap().drawn, 2);
        let blurs = calls
            .iter()
            .filter(|call| matches!(call, Call::Blur(..)))
            .count();
        assert_eq!(blurs, 3);
        assert_eq!(
            calls[2],
            Call::Blur(SCALE, [0.0, 0.0, 40.0, 20.0], 0x4000_0000)
        );
    }

    /// Other casters and blurred paths draw their own shape inside a blur layer.
    #[test]
    fn shadows_of_paths_and_blurred_paths_use_blur_layers() {
        let triangle = [
            record(op::PATH_ROW, 1, &[0.0, 0.0]),
            record(op::PATH_ROW, 3, &[10.0, 0.0]),
            record(op::PATH_ROW, 3, &[0.0, 10.0]),
        ];
        let mut records = vec![Record {
            id: 3,
            ..record(op::DRAW_SHADOW, 0xff00_0000, &[4.0, 2.0])
        }];
        records.extend(triangle);
        let (outcome, calls) = run(&records, &Library::default());
        assert_eq!(outcome.unwrap().drawn, 1);
        // An ambient and a spot shadow, each a blurred layer around the triangle.
        let layers: Vec<_> = calls
            .iter()
            .filter_map(|call| match call {
                Call::BlurLayer(deviation) => Some(*deviation),
                _ => None,
            })
            .collect();
        assert_eq!(layers.len(), 2);
        assert!(layers.iter().all(|&deviation| deviation > 0.0));
        assert_eq!(
            calls.iter().filter(|call| **call == Call::PopLayer).count(),
            2
        );

        let mut records = vec![
            fill_paint(RED),
            record(op::EFFECTS, 0, &[0.0, 0.0, 0.0, 1.0]),
            record(op::EFFECT_ROW, 30, &[3.0]),
            Record {
                generation: 3.0,
                ..record(op::DRAW_PATH, 0, &[])
            },
        ];
        records.extend(triangle);
        let (outcome, calls) = run(&records, &Library::default());
        assert_eq!(outcome.unwrap().drawn, 1);
        assert_eq!(calls[0], Call::BlurLayer(3.0));
        assert!(matches!(calls[1], Call::Draw(..)));
        assert_eq!(calls[2], Call::PopLayer);
    }

    #[test]
    fn images_draw_their_texture_and_need_registration() {
        let mut library = Library::default();
        library.images.insert(
            9,
            ImageInfo {
                generation: 1.0,
                width: 30,
                height: 30,
                texture: 9,
            },
        );
        let image = |op_code, generation| Record {
            id: 9,
            generation,
            ..record(op_code, 0, &[1.0, 1.0, 28.0, 28.0])
        };
        let (outcome, calls) = run(
            &[
                image(op::IMAGE, 1.0),
                fill_paint(WHITE),
                image(op::DRAW_IMAGE_NINE, 1.0),
                record(op::IMAGE_NINE_DST, 0, &[0.0, 0.0, 100.0, 50.0]),
            ],
            &library,
        );
        assert_eq!(outcome.unwrap().drawn, 2);
        assert_eq!(calls.len(), 10);
        assert_eq!(
            run(&[image(op::IMAGE, 2.0)], &library).0,
            Err(SceneError::MissingImage {
                id: 9,
                generation: 2.0
            })
        );
    }

    #[test]
    fn paragraphs_need_a_raster_at_their_scale() {
        let paragraph = |x: f64| Record {
            id: 4,
            generation: 1.0,
            ..record(op::PARAGRAPH, 0, &[x, 0.0])
        };
        let mut library = Library::default();
        let need = |scale, phase| RasterNeed {
            id: 4,
            scale,
            phase,
        };
        assert_eq!(
            run(&[paragraph(0.5)], &library).0,
            Err(SceneError::Rasters(vec![need(2.0, 0.0)]))
        );
        library.rasters.insert(
            4,
            Raster {
                generation: 1.0,
                scale: 2.0,
                phase: 0.0,
                left: -1.0,
                top: -1.0,
                tiles: vec![Tile {
                    texture: 1 << 32,
                    x: 0,
                    y: 0,
                    width: 20,
                    height: 10,
                }],
                bytes: 800,
                used: 0,
            },
        );
        let (outcome, calls) = run(&[paragraph(0.5)], &library);
        assert_eq!(outcome.unwrap().paragraphs, vec![4]);
        assert_eq!(
            calls,
            vec![Call::Draw([2.0, 0.0, 0.0, 2.0, 1.0, 0.0], "texture")]
        );
        // An origin at 0.2 device pixels takes the raster drawn a quarter pixel right.
        assert_eq!(
            run(&[paragraph(0.1)], &library).0,
            Err(SceneError::Rasters(vec![need(2.0, 0.25)]))
        );
        let raster = library.rasters.get_mut(&4).unwrap();
        raster.phase = 0.25;
        // Raster pixel 0 shows the paragraph point (-2 - 0.25) / 2.
        raster.left = -1.125;
        let (outcome, calls) = run(&[paragraph(0.1), paragraph(0.3)], &library);
        assert_eq!(outcome.unwrap().drawn, 2);
        // 0.2 - 2.25 = -2.05 lands on -2; the second draw, at 0.6, keeps the first's raster
        // and lands on -2 from -1.65.
        assert_eq!(calls.len(), 2);
        for call in calls {
            let Call::Draw(transform, "texture") = call else {
                panic!("{call:?}");
            };
            let expected = [2.0, 0.0, 0.0, 2.0, 0.25, 0.0];
            assert!(
                transform
                    .iter()
                    .zip(expected)
                    .all(|(a, b)| (a - b).abs() < 1e-9),
                "{transform:?}"
            );
        }
        // Twice the scale needs another raster.
        let (outcome, _) = run(
            &[
                record(op::TRANSFORM, 0, &[2.0, 0.0, 0.0, 2.0, 0.0, 0.0]),
                paragraph(0.0),
            ],
            &library,
        );
        assert_eq!(outcome, Err(SceneError::Rasters(vec![need(4.0, 0.0)])));

        // Drawn at two scales in one frame, the paragraph needs the first draw's raster only,
        // and the frame draws once that is registered.
        let twice = [
            paragraph(0.5),
            record(op::SAVE, 0, &[]),
            record(op::TRANSFORM, 0, &[2.0, 0.0, 0.0, 2.0, 0.0, 0.0]),
            paragraph(0.0),
            record(op::RESTORE, 0, &[]),
        ];
        let raster = library.rasters.get_mut(&4).unwrap();
        raster.phase = 0.0;
        raster.left = -1.0;
        let (outcome, calls) = run(&twice, &library);
        assert_eq!(outcome.unwrap().drawn, 2);
        assert_eq!(calls.len(), 2);
        library.rasters.clear();
        assert_eq!(
            run(&twice, &library).0,
            Err(SceneError::Rasters(vec![need(2.0, 0.0)]))
        );
    }
}
