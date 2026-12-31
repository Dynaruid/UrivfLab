// SPDX-License-Identifier: BSD-3-Clause
//! Turns frame commands into draws.
//!
//! Every `PaintCommand` is turned into draws or refused.
//! `support` lists which, and a test keeps it complete. A frame with a refused command never
//! reaches the GPU: the error names each command it lacks, why, and the pictures the first sits
//! in, so a frame is never drawn with parts missing.
//!
//! A paragraph is drawn as glyphs. The view's resource store lays it out (`text.rs`) and the
//! surface holds the result by identity and generation; the scene hands each glyph run, with
//! the font the layout chose, to palettev. The paragraph's origin and the frame's transform reach
//! the glyphs once, through the run's transform.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fmt;
use std::rc::Rc;

use kurbo::{Affine, BezPath, Point, Rect, Shape as _, Stroke, Vec2};
use peniko::{BlendMode, Compose, Extend, ImageQuality, Mix};

use crate::effect::{self, Effect, Filter, Payload, Programs};
use crate::geometry::{self, FillRule, PathShape, RoundedRect, Simple};
use crate::paint::{self, BlurStyle, Brush, MaskBlur, Paint};
use crate::pictures::{Choice, Fit, Ledger, Left, Limits, Made, Note, Probe, Uses};
use crate::shadow::{self, BlurredShape, Shadow};
use crate::text::{self, Paragraph};
use crate::wire::{op, Command, Frame, Record, MAX_RECORDS};

/// Flutter's `saveLayer` depth limit, also `paintFrameLimits.layers`.
const MAX_PICTURE_DEPTH: usize = 32;
/// Pixels a layer drawn back through a matrix keeps around those its clip shows, for sampling.
const MATRIX_LAYER_MARGIN: f64 = 2.0;
/// Such a layer holds this many pixels a side, or twice the longer side of what it is drawn on,
/// before its content is drawn smaller. Skia keeps layers to the same.
const MATRIX_LAYER_SIDE: f64 = 2048.0;
/// Stops a picture that draws itself many times from stalling the page.
const MAX_EXPANDED_RECORDS: usize = 1 << 20;
/// Records all registered pictures may hold: `workerResourceBytes` of wire records.
pub const MAX_PICTURE_RECORDS: usize = 96 * 1024 * 1024 / crate::wire::RECORD_BYTES;

/// How the renderer handles each command. The coverage test holds it to the SDK's table
/// (`palettev/support.ts`) and to the opcodes the decoder knows.
#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Support {
    /// palettev draws it.
    Direct,
    /// palettev draws it for the cases `refusals` does not name.
    Partial,
    /// Never drawn yet.
    Refused,
}

/// The support of a command opcode; `None` for a continuation row.
#[cfg(test)]
pub fn support(code: u32) -> Option<Support> {
    Some(match code {
        op::CLEAR => Support::Direct,
        op::SAVE | op::RESTORE | op::TRANSFORM | op::CLIP | op::RECT | op::RRECT => Support::Direct,
        op::MATRIX_A => Support::Partial,
        op::IMAGE | op::DRAW_IMAGE_RECT | op::DRAW_IMAGE_NINE => Support::Partial,
        op::PARAGRAPH => Support::Partial,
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
        op::SAVE_BACKDROP => Support::Partial,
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

    /// The outline of the shape's stroke, in the shape's own units, fine enough for the pixels
    /// `transform` maps it to. Fill it by the nonzero rule.
    pub fn stroked(&self, stroke: &Stroke, transform: Affine) -> BezPath {
        let path = match self {
            Self::Rect(rect) => rect.to_path(0.1),
            Self::Path(path) => path.clone(),
        };
        let norm = transform.spectral_norm();
        let tolerance = if norm > 0.0 { 0.25 / norm } else { 0.25 };
        kurbo::stroke(path, stroke, &kurbo::StrokeOpts::default(), tolerance)
    }
}

/// A brush as the sink draws it: images are textures by now.
#[derive(Debug, Clone, PartialEq)]
pub enum SinkBrush {
    Solid(u32),
    Gradient(peniko::Gradient),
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
    pub(crate) fn solid(color: u32) -> Self {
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
    /// Fills the shadow of a rectangle, a circle or a rounded rectangle, source-over.
    fn shadow(&mut self, transform: Affine, shadow: &Shadow);
    fn push_clip(&mut self, transform: Affine, shape: &Shape, rule: FillRule, anti_alias: bool);
    /// `push_clip` for a path known to be no rectangle, rounded rectangle or oval: palettev
    /// cuts it from a mask of its coverage, which a surface helps it find again in the next
    /// frame (`clips.rs`).
    fn push_outline_clip(
        &mut self,
        transform: Affine,
        shape: &Shape,
        rule: FillRule,
        anti_alias: bool,
    ) {
        self.push_clip(transform, shape, rule, anti_alias);
    }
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
    /// A group blurred by Gaussians of `sigmas` local units, then composited with `blend` and
    /// `opacity`, clipped to `clip` when given. `pop_layer` ends it.
    fn push_filter(
        &mut self,
        transform: Affine,
        clip: Option<&Shape>,
        blend: BlendMode,
        opacity: f32,
        sigmas: (f64, f64),
    );
    fn pop_layer(&mut self);
    /// Puts the texture the surface keeps of a picture on these whole pixels of the target, a
    /// pixel of it on each. Only a frame built with the ledger of those textures draws one.
    fn picture(&mut self, _picture: u32, _bounds: Rect) {}
}

/// Glyphs of one font at one size, each `[id, x, y]` in the run's local space.
#[derive(Debug, Clone, Copy)]
pub struct Glyphs<'a> {
    pub font: &'a peniko::FontData,
    pub size: f32,
    /// Normalized variation coordinates of a variable font.
    pub coords: &'a [i16],
    /// The tangent of the angle synthetic italics lean by.
    pub skew: Option<f32>,
    pub embolden: bool,
    pub placed: &'a [(u32, f32, f32)],
}

/// A sink that can also draw a frame in parts: effects over what was drawn, and layers drawn
/// apart before they join the content.
pub trait Composer: Sink {
    /// Fills the glyphs with an ARGB color, or strokes them `stroke` wide. An error names
    /// glyphs the font cannot give a shape.
    fn glyphs(
        &mut self,
        transform: Affine,
        glyphs: &Glyphs<'_>,
        color: u32,
        stroke: Option<f64>,
    ) -> Result<(), String>;
    /// The frame starts by clearing the whole target to this ARGB color.
    fn clear_target(&mut self, color: u32);
    fn difference(&mut self, transform: Affine, shape: &Shape, rule: FillRule, anti_alias: bool);
    fn filter_image(&mut self, image: ImageInfo, alpha: f32, colors: &effect::ImageColors) -> u64;
    /// Runs an effect over the content drawn so far and puts its result in place of that
    /// content, within the current clip.
    fn backdrop(&mut self, backdrop: Backdrop);
    /// Draws the content drawn so far again through a matrix, over itself, within the current
    /// clip.
    fn resample(&mut self, resample: Resample);
    /// Draws what follows into a layer of its own, transparent to begin with, until
    /// `pop_isolated`. Limit the target to `region` and, when given, the current clip
    /// expanded by `clip_padding` device pixels for reads before final compositing.
    fn push_isolated(&mut self, region: Option<Rect>, clip_padding: Option<(f64, f64)>);
    /// Draws what follows into a layer of its own over `region`, in pixels of the layer: what
    /// `pop_isolated` draws back through a matrix. The region may leave the target, whose
    /// clips do not reach into it. An empty one takes no drawing.
    fn push_space(&mut self, region: Rect);
    fn pop_isolated(&mut self, composite: Composite);
    /// Runs a runtime shader's program over the target pixels its draw may cover within the
    /// current clip. Returns the texture holding the shader's colors and the transform from
    /// that texture's pixels to target pixels, or `None` when no pixel shows.
    fn generate(&mut self, generator: Generator) -> Option<(u64, Affine)>;
}

/// A runtime shader paint, run as its WGSL counterpart in a pass of its own.
#[derive(Debug, Clone, PartialEq)]
pub struct Generator {
    pub program: u32,
    pub uniforms: Vec<f32>,
    /// Maps the draw's local space to target pixels.
    pub transform: Affine,
    /// The local rectangle the draw may cover.
    pub bounds: Rect,
}

/// A backdrop effect: what it runs, over which part, and how its result replaces the content.
#[derive(Debug, Clone, PartialEq)]
pub struct Backdrop {
    pub effect: Effect,
    /// Maps the effect's local space to target pixels.
    pub transform: Affine,
    pub mode: BackdropMode,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum BackdropMode {
    Mix(f32),
    Layer(f32, BlendMode),
    Isolated,
}

impl Backdrop {
    /// Called after capture but before drawing the filtered pixels and children.
    pub fn open_group(&self, sink: &mut impl Composer) {
        self.mode.open_group(self.transform, sink);
    }
}

impl BackdropMode {
    /// Opens the group that holds the backdrop's result and the children, if the mode has one.
    pub fn open_group(self, transform: Affine, sink: &mut impl Composer) {
        match self {
            Self::Mix(_) => {}
            Self::Layer(alpha, blend) => sink.push_layer(transform, None, blend, alpha),
            Self::Isolated => sink.push_isolated(None, Some((0.0, 0.0))),
        }
    }
}

/// A backdrop drawn again through a matrix, as a magnifier does.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Resample {
    /// Maps the target pixels of the content to the target pixels it is drawn at.
    pub matrix: Affine,
    pub quality: ImageQuality,
    pub mode: BackdropMode,
}

/// How an isolated layer returns to the content under it.
#[derive(Debug, Clone, PartialEq)]
pub struct Composite {
    /// An effect over the layer, whose result is drawn in its bounds.
    pub effect: Option<Effect>,
    /// Maps the pixels of a layer `push_space` opened to those it is drawn at.
    pub matrix: Option<(Affine, ImageQuality)>,
    pub transform: Affine,
    pub opacity: f32,
    pub blend: BlendMode,
    /// The layer's bounds, in local units, outside which nothing of it shows.
    pub bounds: Option<Rect>,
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
    MissingProgram(u32),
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
    MissingParagraph {
        id: u32,
        generation: f64,
    },
    /// A paragraph has glyphs its font gives no shape.
    Glyphs {
        id: u32,
        detail: String,
    },
}

impl fmt::Display for SceneError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingProgram(id) => write!(f, "effect program {id} is not registered"),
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
            Self::MissingParagraph { id, generation } => {
                write!(f, "paragraph {id} generation {generation} is not registered")
            }
            Self::Glyphs { id, detail } => write!(f, "paragraph {id}: {detail}"),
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
    /// Each with what a frame found out about keeping a texture of it.
    entries: HashMap<u32, (f64, Frame, RefCell<Option<Note>>)>,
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
        self.entries
            .insert(id, (generation, frame, RefCell::new(None)));
        Ok(())
    }

    pub fn remove(&mut self, id: u32) -> bool {
        match self.entries.remove(&id) {
            Some((_, frame, _)) => {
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
            .filter(|(current, ..)| *current == generation)
            .map(|(_, frame, _)| frame)
    }

    /// What is known of the picture drawn at `scale`.
    fn note(&self, id: u32, scale: f64) -> Option<Note> {
        let (.., note) = self.entries.get(&id)?;
        note.borrow().clone().filter(|note| note.scale == scale)
    }

    fn set_note(&self, id: u32, note: Note) {
        if let Some((.., kept)) = self.entries.get(&id) {
            *kept.borrow_mut() = Some(note);
        }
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

/// What frames refer to by identity, besides pictures.
#[derive(Debug, Default)]
pub struct Library {
    pub pictures: Pictures,
    pub images: HashMap<u32, ImageInfo>,
    /// Paragraphs the view laid out, each with the generation frames name it by.
    pub paragraphs: HashMap<u32, (f64, Rc<Paragraph>)>,
    /// The textures of each glyph picture the paragraphs hold, each half as large as the one
    /// before, with their pixels across and down.
    pub glyph_pictures: HashMap<text::PictureKey, Vec<(u64, u32, u32)>>,
    pub programs: Programs,
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Outcome {
    /// ARGB color the whole target starts from, when the frame clears before it draws.
    pub clear: Option<u32>,
    pub drawn: u32,
    /// Paragraph identities the frame drew.
    pub paragraphs: Vec<u32>,
    /// Glyphs handed to palettev, and glyph pictures drawn as textures.
    pub glyphs: u32,
    pub effects: EffectCounts,
}

/// The effects a frame ran, by what ran them.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct EffectCounts {
    /// Backdrop effects.
    pub backdrops: u32,
    /// Layers drawn apart and run through an effect, or drawn back through a matrix.
    pub filtered_layers: u32,
    /// Layers drawn apart because a backdrop inside them reads their content.
    pub isolated_layers: u32,
    /// Program runs of an app's own WGSL effect, or its WebGL2 translation.
    pub app_programs: u32,
    /// Program runs of the WGSL counterpart an SkSL effect carries.
    pub counterparts: u32,
    /// Program runs of the SDK's own effects: blurs and color matrices.
    pub builtins: u32,
    /// Draws whose runtime shader paint ran its counterpart as a pass of its own, which the
    /// draw then fills with. Each is also one of `counterparts`.
    pub shader_paints: u32,
    /// Layer blurs palettev draws itself.
    pub palettev_blurs: u32,
}

/// The layer a save opened, which its restore closes.
#[derive(Debug, Clone, PartialEq)]
enum Layer {
    None,
    Palettev,
    Isolated(Box<Composite>),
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
    /// The most pixels a texture of the surface may have on a side.
    pub largest: u32,
}

/// The pixels draws land on: those of the target, or of a layer drawn back through a matrix.
#[derive(Clone)]
struct Space {
    content: Rect,
    /// Bounds of the content each open clip leaves, innermost last.
    clip_bounds: Vec<Rect>,
}

#[derive(Clone)]
struct Saved {
    transform: Affine,
    clips: usize,
    blocked: bool,
    /// A layer opened by this save, closed when it is restored.
    layer: Layer,
    /// What draws landed on before the layer, when it has pixels of its own.
    around: Option<Space>,
}

struct Builder<'a, S: Composer> {
    sink: &'a mut S,
    library: &'a Library,
    space: Space,
    whole: bool,
    largest: f64,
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
    /// The first paragraph whose glyphs the sink could not draw.
    glyph_fault: Option<(u32, String)>,
    /// Whether a picture needs its containing layer isolated, by identity.
    picture_targets: RefCell<HashMap<u32, bool>>,
    /// The textures the surface keeps of pictures, and what this frame may keep.
    keeping: Option<(&'a Ledger, Limits)>,
    /// What the frame does with those textures.
    uses: Uses,
    /// The images drawn so far, each as the surface holds it.
    sampled: RefCell<Vec<(u32, ImageInfo)>>,
}

/// Draws `frame` into `sink`, or explains why it cannot.
#[cfg(test)]
pub fn build<S: Composer>(
    frame: &Frame,
    library: &Library,
    placement: Placement,
    sink: &mut S,
) -> Result<Outcome, SceneError> {
    build_keeping(frame, library, placement, sink, None).map(|(outcome, _)| outcome)
}

/// Draws `frame` as `build` does, and its unchanged pictures from the textures `keeping` has
/// of them (`pictures.rs`). Returns what the frame did with those textures too, for the
/// ledger to take when the frame is drawn.
pub fn build_keeping<S: Composer>(
    frame: &Frame,
    library: &Library,
    placement: Placement,
    sink: &mut S,
    keeping: Option<(&Ledger, Limits)>,
) -> Result<(Outcome, Uses), SceneError> {
    let mut builder = Builder {
        sink,
        library,
        space: Space {
            content: placement.content,
            clip_bounds: Vec::new(),
        },
        whole: placement.whole,
        largest: f64::from(placement.largest),
        transform: placement.transform,
        clips: 0,
        root_clips: 0,
        blocked: false,
        saves: Vec::new(),
        expanded: 0,
        path: Vec::new(),
        outcome: Outcome::default(),
        unsupported: Unsupported::default(),
        glyph_fault: None,
        picture_targets: RefCell::new(HashMap::new()),
        keeping,
        uses: Uses {
            bytes: keeping.map_or(0, |(_, limits)| limits.bytes),
            ..Uses::default()
        },
        sampled: RefCell::new(Vec::new()),
    };
    if !placement.whole {
        builder.sink.push_clip(
            Affine::IDENTITY,
            &Shape::Rect(placement.content),
            FillRule::NonZero,
            true,
        );
        builder.clips = 1;
        builder.space.clip_bounds.push(placement.content);
        builder.root_clips = 1;
    }
    let result = builder.run(frame, 0);
    // Leave the sink balanced even when a frame fails part way.
    builder.unwind(0, 0);
    result?;
    if builder.unsupported.count > 0 {
        return Err(SceneError::Unsupported(builder.unsupported));
    }
    if let Some((id, detail)) = builder.glyph_fault {
        return Err(SceneError::Glyphs { id, detail });
    }
    builder.outcome.paragraphs.sort_unstable();
    builder.outcome.paragraphs.dedup();
    builder.uses.records += builder.expanded;
    Ok((builder.outcome, builder.uses))
}

/// Cuts cannot cross a palettev layer. Isolate a parent if any descendant needs a snapshot.
fn needs_target(frame: &Frame, command: &Command) -> bool {
    let record = &frame.records[command.head];
    record.op == op::SAVE_BACKDROP
        || (record.op == op::CLIP_PATH && record.flags & 2 != 0)
        || (record.op == op::CLEAR && record.color >> 24 != 255)
        || command.paint.is_some_and(|index| {
            paint::blend_mode(frame.records[index].flags >> 6).is_ok_and(|b| b.is_destructive())
        })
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

/// Keep square corners on the fast rectangle path.
fn rounded_shape(rounded: RoundedRect) -> (Shape, Simple) {
    if rounded.is_rect() {
        (Shape::Rect(rounded.rect), Simple::Rect(rounded.rect))
    } else {
        (Shape::Path(rounded.to_path()), Simple::Rounded(rounded))
    }
}

impl<S: Composer> Builder<'_, S> {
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
        self.unsupported.count == 0 && self.glyph_fault.is_none()
    }

    fn save(&mut self, layer: Layer) {
        self.saves.push(Saved {
            transform: self.transform,
            clips: self.clips,
            blocked: self.blocked,
            layer,
            around: None,
        });
    }

    fn restore(&mut self) {
        if let Some(saved) = self.saves.pop() {
            self.pop_clips(saved.clips);
            match saved.layer {
                Layer::None => {}
                Layer::Palettev => self.sink.pop_layer(),
                Layer::Isolated(composite) => self.sink.pop_isolated(*composite),
            }
            self.transform = saved.transform;
            self.blocked = saved.blocked;
            if let Some(around) = saved.around {
                self.space = around;
            }
        }
    }

    fn pop_clips(&mut self, depth: usize) {
        while self.clips > depth {
            self.sink.pop_clip();
            self.clips -= 1;
            self.space.clip_bounds.pop();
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
        let image = self
            .library
            .images
            .get(&id)
            .filter(|image| image.generation == generation)
            .copied()
            .ok_or(SceneError::MissingImage { id, generation })?;
        self.sampled.borrow_mut().push((id, image));
        Ok(image)
    }

    /// Draws a picture apart: through `transform` into a texture of `size` pixels, or, without
    /// a size, onto any pixels to learn which it covers. Returns its draws, what they came to
    /// and the images among them, or `None` for a picture that holds what only a frame draws.
    fn record(
        &mut self,
        id: u32,
        picture: &Frame,
        depth: usize,
        transform: Affine,
        size: Option<(u32, u32)>,
    ) -> Result<Option<(crate::draws::DrawList, Outcome, Vec<(u32, ImageInfo)>)>, SceneError> {
        let mut probe = Probe::new(size);
        let content = size.map_or(Rect::new(-1e9, -1e9, 1e9, 1e9), |(width, height)| {
            Rect::new(0.0, 0.0, width.into(), height.into())
        });
        let mut path = self.path.clone();
        path.push(id);
        let mut builder = Builder {
            sink: &mut probe,
            library: self.library,
            space: Space {
                content,
                clip_bounds: Vec::new(),
            },
            whole: false,
            largest: self.largest,
            transform,
            clips: 0,
            // A clear in a picture is never the first draw of its frame.
            root_clips: usize::MAX,
            blocked: false,
            saves: Vec::new(),
            expanded: 0,
            path,
            outcome: Outcome::default(),
            unsupported: Unsupported::default(),
            glyph_fault: None,
            picture_targets: RefCell::new(HashMap::new()),
            keeping: None,
            uses: Uses::default(),
            sampled: RefCell::new(Vec::new()),
        };
        let result = builder.run(picture, depth + 1);
        builder.unwind(0, 0);
        self.uses.records += builder.expanded;
        result?;
        let whole = builder.unsupported.count == 0 && builder.glyph_fault.is_none();
        let (outcome, sampled) = (builder.outcome, builder.sampled.into_inner());
        Ok((whole && !probe.refused).then(|| (probe.list, outcome, sampled)))
    }

    /// What a texture of the picture at `scale` would hold, found out the first time a frame
    /// draws the picture again, or why the picture is drawn command by command.
    fn fit(
        &mut self,
        id: u32,
        picture: &Frame,
        depth: usize,
        scale: f64,
    ) -> Result<Result<Rc<Fit>, Left>, SceneError> {
        if let Some(note) = self.library.pictures.note(id, scale) {
            return Ok(note.fit);
        }
        let recorded = self.record(id, picture, depth, Affine::scale(scale), None)?;
        let fit = recorded.ok_or(Left::Framed).and_then(|(list, mut outcome, mut images)| {
            outcome.paragraphs.sort_unstable();
            outcome.paragraphs.dedup();
            let paragraphs = outcome.paragraphs.iter().filter_map(|id| {
                let (generation, _) = self.library.paragraphs.get(id)?;
                Some((*id, *generation))
            });
            images.sort_unstable_by_key(|(id, _)| *id);
            images.dedup_by_key(|(id, _)| *id);
            Fit::of(&list, outcome.drawn, outcome.glyphs, paragraphs.collect(), images)
        });
        let fit = fit.map(Rc::new);
        let note = Note {
            scale,
            fit: fit.clone(),
        };
        self.library.pictures.set_note(id, note);
        Ok(fit)
    }

    /// Draws a picture from the texture the surface keeps of it, or into the texture the frame
    /// makes of it. `false` leaves the picture to be drawn command by command.
    fn paste(&mut self, id: u32, picture: &Frame, depth: usize) -> Result<bool, SceneError> {
        if self.keeping.is_none() || self.blocked || !self.drawing() {
            return Ok(false);
        }
        match self.kept(id, picture, depth)? {
            Ok(()) => Ok(true),
            Err(why) => {
                self.uses.left[why as usize] += 1;
                Ok(false)
            }
        }
    }

    fn kept(
        &mut self,
        id: u32,
        picture: &Frame,
        depth: usize,
    ) -> Result<Result<(), Left>, SceneError> {
        let Some((ledger, limits)) = self.keeping else {
            return Ok(Err(Left::New));
        };
        // A texture stands for a picture that only moves and grows alike both ways.
        let [a, b, c, d, e, f] = self.transform.as_coeffs();
        let upright = b == 0.0 && c == 0.0 && a > 0.0 && (a - d).abs() <= 1e-9 * a;
        if !upright || !(e.abs() < 1e7 && f.abs() < 1e7) {
            return Ok(Err(Left::Turned));
        }
        let (scale, at) = (a, Vec2::new(e, f));
        self.uses.seen.push((id, scale, at));
        if !ledger.drew(id, scale) {
            return Ok(Err(Left::New));
        }
        let fit = match self.fit(id, picture, depth, scale)? {
            Ok(fit) => fit,
            Err(why) => return Ok(Err(why)),
        };
        // What it draws must still be what the surface holds: drawn command by command, a
        // picture without one of them fails the frame.
        let library = self.library;
        let held = fit.paragraphs.iter().all(|(id, generation)| {
            library
                .paragraphs
                .get(id)
                .is_some_and(|(current, _)| current == generation)
        }) && fit
            .images
            .iter()
            .all(|(id, image)| library.images.get(id) == Some(image));
        if !held {
            return Ok(Err(Left::New));
        }
        let bounds = match ledger.choose(id, &fit, scale, at, limits, &self.uses) {
            Choice::Draw(why) => return Ok(Err(why)),
            Choice::Paste(bounds, exact) => {
                self.uses.pasted.push(id);
                self.uses.shifted += u32::from(!exact);
                bounds
            }
            Choice::Make(phase, bounds) => {
                let size = (fit.bounds.width() as u32, fit.bounds.height() as u32);
                let corner = Vec2::new(fit.bounds.x0, fit.bounds.y0);
                let transform = Affine::translate(phase - corner) * Affine::scale(scale);
                let Some((list, ..)) = self.record(id, picture, depth, transform, Some(size))?
                else {
                    return Ok(Err(Left::Framed));
                };
                self.uses.made.push(Made {
                    picture: id,
                    scale,
                    phase,
                    bounds: fit.bounds,
                    list,
                });
                bounds
            }
        };
        self.uses.pixels += bounds.area();
        self.sink.picture(id, bounds);
        self.outcome.drawn += fit.drawn;
        self.outcome.glyphs += fit.glyphs;
        self.outcome
            .paragraphs
            .extend(fit.paragraphs.iter().map(|(id, _)| *id));
        Ok(Ok(()))
    }

    /// The style a paint draws with over `bounds` (local), its image shader resolved to a
    /// texture and its runtime shader run into one. `None` when the paint is refused.
    fn style(
        &mut self,
        code: u32,
        paint: &Paint,
        bounds: Rect,
    ) -> Result<Option<Style>, SceneError> {
        let (brush, brush_transform) = match &paint.brush {
            Brush::Runtime(shader) => {
                let Some(brush) = self.runtime_brush(code, shader, paint, bounds)? else {
                    return Ok(None);
                };
                brush
            }
            Brush::Solid(color) => (SinkBrush::Solid(*color), Affine::IDENTITY),
            Brush::Gradient(gradient, matrix) => (SinkBrush::Gradient(gradient.clone()), *matrix),
            Brush::Image(shader) => {
                let image = self.texture(shader.id, shader.generation)?;
                let Some((image, alpha)) = self.filtered_image(code, image, shader.alpha, paint)?
                else {
                    return Ok(None);
                };
                (
                    SinkBrush::Texture {
                        texture: image.texture,
                        region: None,
                        extend: shader.extend,
                        quality: shader.quality,
                        alpha,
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
        Ok(Some(Style {
            brush,
            brush_transform,
            stroke,
            rule: FillRule::NonZero,
            blend: paint.blend,
            anti_alias: paint.anti_alias,
        }))
    }

    /// Runs a runtime shader's counterpart over what the draw covers and returns the texture
    /// brush that holds its colors, or `None` after refusing it.
    fn runtime_brush(
        &mut self,
        code: u32,
        shader: &paint::RuntimeShader,
        paint: &Paint,
        bounds: Rect,
    ) -> Result<Option<(SinkBrush, Affine)>, SceneError> {
        let effect = Effect {
            steps: vec![effect::Step {
                program: shader.program,
                payload: Payload::Floats(shader.uniforms.clone()),
                time: 0.0,
                resolution: 1.0,
            }],
            added: Vec::new(),
            bounds: Some(bounds),
            padding: 0.0,
        };
        if self.transform.determinant() == 0.0 {
            self.refuse(code, "singular runtime shader transform");
            return Ok(None);
        }
        if !self.check_programs(code, &effect)? {
            return Ok(None);
        }
        let program = self.library.programs.get(shader.program).unwrap();
        if program.reads_input() {
            self.refuse(code, "runtime shader program reads an input image");
            return Ok(None);
        }
        self.count_programs(&effect);
        self.outcome.effects.shader_paints += 1;
        // A stroke reaches past its path by half its width, and a miter join further.
        let reach = paint.stroke.as_ref().map_or(0.0, |stroke| {
            let width = if stroke.width > 0.0 { stroke.width } else { 1.0 };
            width * 0.5 * stroke.miter_limit.max(1.0) + 1.0
        });
        let generated = if self.drawing() {
            self.sink.generate(Generator {
                program: shader.program,
                uniforms: shader.uniforms.clone(),
                transform: self.transform,
                bounds: bounds.inflate(reach, reach),
            })
        } else {
            None
        };
        // Nothing of the draw shows, or nothing is drawn: any brush will do.
        let (texture, device) = generated.unwrap_or((0, Affine::IDENTITY));
        Ok(Some((
            SinkBrush::Texture {
                texture,
                region: None,
                extend: (Extend::Pad, Extend::Pad),
                quality: ImageQuality::Low,
                alpha: shader.alpha,
            },
            self.transform.inverse() * device,
        )))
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
        if let Some(MaskBlur { style: kind, sigma }) = paint.mask {
            let Brush::Solid(color) = paint.brush else {
                self.refuse(code, "mask filter on a shader paint");
                return Ok(());
            };
            let caster = simple
                .filter(|_| paint.stroke.is_none())
                .and_then(shadow::caster);
            // Skia blurs the coverage and shades it with the color. A blurred layer of a solid
            // draw is the same picture. Only that of a rectangle, circle or rounded rectangle
            // takes a blend mode.
            if paint.blend.is_destructive()
                || (paint.blend != BlendMode::default()
                    && (caster.is_none() || kind != BlurStyle::Normal))
            {
                self.refuse(code, "mask filter with a blend mode");
                return Ok(());
            }
            let Some(mut style) = self.style(code, &paint, shape.bounds())? else {
                return Ok(());
            };
            style.rule = rule;
            if self.drawing() {
                // Skia makes no blur of a sigma that is not positive.
                if !(sigma > 0.0) {
                    self.sink.draw(self.transform, &shape, &style);
                } else {
                    self.masked(&shape, &style, caster, kind, sigma, color);
                }
            }
            self.drew();
            return Ok(());
        }
        let Some(mut style) = self.style(code, &paint, shape.bounds())? else {
            return Ok(());
        };
        style.rule = rule;
        if self.drawing() {
            self.sink.draw(self.transform, &shape, &style);
        }
        self.drew();
        Ok(())
    }

    /// Draws a solid `shape` through a blur mask filter. `style` draws the shape itself.
    fn masked(
        &mut self,
        shape: &Shape,
        style: &Style,
        caster: Option<RoundedRect>,
        kind: BlurStyle,
        sigma: f64,
        color: u32,
    ) {
        let transform = self.transform;
        let blur = |sink: &mut S, color: u32, blend: BlendMode| match caster {
            Some(caster) => sink.blurred(
                transform,
                &BlurredShape {
                    rect: caster.rect,
                    radius: caster.radii[0].0,
                    deviation: sigma,
                    color,
                },
                blend,
            ),
            None => {
                let mut solid = style.clone();
                solid.brush = SinkBrush::Solid(color);
                sink.push_blur(transform, sigma);
                sink.draw(transform, shape, &solid);
                sink.pop_layer();
            }
        };
        // The shape's own coverage, opaque: what the styles keep or cut by.
        let mut cover = style.clone();
        cover.brush = SinkBrush::Solid(0xff00_0000 | color);
        cover.blend = BlendMode::default();
        match kind {
            BlurStyle::Normal => blur(self.sink, color, style.blend),
            // blur x (1 - shape): the shape is cut out of the blur within a group.
            BlurStyle::Outer => {
                self.sink.push_layer(transform, None, BlendMode::default(), 1.0);
                blur(self.sink, color, BlendMode::default());
                cover.blend = BlendMode::new(Mix::Normal, Compose::DestOut);
                self.sink.draw(transform, shape, &cover);
                self.sink.pop_layer();
            }
            // shape + blur x (1 - shape), drawn opaque and given the color's alpha as a group.
            BlurStyle::Solid => {
                let alpha = (color >> 24) as f32 / 255.0;
                self.sink.push_layer(transform, None, BlendMode::default(), alpha);
                blur(self.sink, 0xff00_0000 | color, BlendMode::default());
                self.sink.draw(transform, shape, &cover);
                self.sink.pop_layer();
            }
            // blur x shape: the blur clipped to the shape, or to the outline of its stroke.
            BlurStyle::Inner => {
                let (outline, rule) = match &style.stroke {
                    None => (shape.clone(), style.rule),
                    Some(stroke) => (
                        Shape::Path(shape.stroked(stroke, transform)),
                        FillRule::NonZero,
                    ),
                };
                self.sink
                    .push_clip(transform, &outline, rule, style.anti_alias);
                blur(self.sink, color, BlendMode::default());
                self.sink.pop_clip();
            }
        }
    }

    fn clear(&mut self, color: u32) {
        let first =
            self.outcome.drawn == 0 && self.clips == self.root_clips && self.saves.is_empty();
        if first && self.whole {
            self.outcome.clear = Some(color);
            self.sink.clear_target(color);
        } else if first || color >> 24 == 0xff {
            // The target starts transparent, and an opaque clear replaces the clipped pixels,
            // so either is a fill of the content in target space.
            if color >> 24 != 0 && self.drawing() {
                self.sink.draw(
                    Affine::IDENTITY,
                    &Shape::Rect(self.space.content),
                    &Style::solid(color),
                );
            }
            self.drew();
        } else {
            if self.drawing() {
                let mut style = Style::solid(color);
                style.blend = BlendMode::new(Mix::Normal, Compose::Copy);
                self.sink
                    .draw(Affine::IDENTITY, &Shape::Rect(self.space.content), &style);
            }
            self.drew();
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

    /// The target pixels the open clips and the content leave.
    fn visible(&self) -> Rect {
        let content = self.space.content;
        let clip = self.space.clip_bounds.last().copied().unwrap_or(content);
        clip.intersect(content)
    }

    fn local_content(&self) -> Option<Rect> {
        (self.transform.determinant() != 0.0)
            .then(|| self.transform.inverse().transform_rect_bbox(self.space.content))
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
            // A singular transform covers no pixels, so subtracting it is a no-op.
            let Some(content) = self.local_content() else {
                return;
            };
            // A nonzero path may have overlapping contours of the same winding.
            // Preserve its actual coverage instead of changing the fill rule.
            if simple.is_none() && rule == FillRule::NonZero {
                if self.drawing() {
                    self.sink
                        .difference(self.transform, &shape, rule, anti_alias);
                    self.clips += 1;
                    self.space.clip_bounds.push(self.visible());
                }
                return;
            }
            // The part around the shape reaches as far as the clips so far: the pixels it covers
            // are what such a clip costs.
            let content = if self.drawing() {
                self.transform.inverse().transform_rect_bbox(self.visible())
            } else {
                content
            };
            let mut path = BezPath::new();
            geometry::append_rect(&mut path, content.inflate(1.0, 1.0).union(shape.bounds()));
            match shape {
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
                self.space.clip_bounds.push(self.visible());
            }
            return;
        } else {
            shape
        };
        if self.drawing() {
            if simple.is_none() && matches!(shape, Shape::Path(_)) {
                self.sink
                    .push_outline_clip(self.transform, &shape, rule, anti_alias);
            } else {
                self.sink
                    .push_clip(self.transform, &shape, rule, anti_alias);
            }
            self.clips += 1;
            let bounds = self.transform.transform_rect_bbox(shape.bounds());
            self.space.clip_bounds.push(self.visible().intersect(bounds));
        }
    }

    /// Whether the layer or a picture it draws needs a snapshot before its restore.
    fn span_needs_target(&self, frame: &Frame, start: usize) -> bool {
        let mut depth = 0usize;
        for command in &frame.commands[start + 1..] {
            let record = &frame.records[command.head];
            if needs_target(frame, command) {
                return true;
            }
            match record.op {
                op::SAVE | op::SAVE_LAYER => depth += 1,
                op::RESTORE => {
                    if depth == 0 {
                        return false;
                    }
                    depth -= 1;
                }
                op::DRAW_PICTURE if self.picture_needs_target(record.id, record.generation, 0) => {
                    return true;
                }
                _ => {}
            }
        }
        false
    }

    fn picture_needs_target(&self, id: u32, generation: f64, depth: usize) -> bool {
        if depth >= MAX_PICTURE_DEPTH {
            return false;
        }
        if let Some(&known) = self.picture_targets.borrow().get(&id) {
            return known;
        }
        let Some(frame) = self.library.pictures.get(id, generation) else {
            return false;
        };
        let reads = frame.commands.iter().any(|command| {
            let record = &frame.records[command.head];
            needs_target(frame, command)
                || (record.op == op::DRAW_PICTURE
                    && self.picture_needs_target(record.id, record.generation, depth + 1))
        });
        self.picture_targets.borrow_mut().insert(id, reads);
        reads
    }

    /// Checks that every step of an effect can run here, refusing `code` otherwise.
    fn check_programs(&mut self, code: u32, effect: &Effect) -> Result<bool, SceneError> {
        for step in effect.chains().flatten() {
            let program = self
                .library
                .programs
                .get(step.program)
                .ok_or(SceneError::MissingProgram(step.program))?;
            if let Err(reason) = program.std140(&step.payload) {
                self.refuse(code, reason);
                return Ok(false);
            }
            if program.wgsl.is_none() {
                self.refuse(code, "effect without WGSL");
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn check_effect(&mut self, code: u32, effect: &Effect) -> Result<bool, SceneError> {
        if !self.check_programs(code, effect)? {
            return Ok(false);
        }
        // The frame block gives one scale and the origin of an unrotated input.
        let [a, b, c, d, _, _] = self.transform.as_coeffs();
        if b != 0.0 || c != 0.0 || a <= 0.0 || (a - d).abs() > 1e-9 * a {
            self.refuse(code, "effect under a rotated, flipped or unevenly scaled transform");
            return Ok(false);
        }
        Ok(true)
    }

    fn count_programs(&mut self, effect: &Effect) {
        for step in effect.chains().flatten() {
            let counts = &mut self.outcome.effects;
            match (step.program, &step.payload) {
                (
                    effect::BOUNDED_BLUR
                    | effect::GAUSSIAN_BLUR
                    | effect::COLOR_MATRIX
                    | effect::VARIABLE_BLUR
                    | effect::RESAMPLE
                    | effect::MORPHOLOGY
                    | effect::COLOR_FILTER,
                    _,
                ) => counts.builtins += 1,
                (_, Payload::Floats(_)) => counts.counterparts += 1,
                (_, Payload::Bytes(_)) => counts.app_programs += 1,
            }
        }
    }

    /// The image filter of the paint before `command`, or `None` after refusing it.
    fn filter(
        &mut self,
        code: u32,
        records: &[Record],
        command: &Command,
    ) -> Option<Option<Filter>> {
        match effect::image_filter(
            effect::image_rows(records, command),
            self.transform.spectral_norm(),
        ) {
            Ok(filter) => Some(filter),
            Err(reason) => {
                self.refuse(code, reason);
                None
            }
        }
    }

    fn save_layer(
        &mut self,
        frame: &Frame,
        index: usize,
        records: &[Record],
        command: &Command,
    ) -> Result<(), SceneError> {
        let record = &records[command.head];
        let (opacity, blend) = match paint::layer(records, command) {
            Ok(value) => value,
            Err(reason) => {
                self.refuse(op::SAVE_LAYER, reason);
                self.save(Layer::None);
                return Ok(());
            }
        };
        let Some(filter) = self.filter(op::SAVE_LAYER, records, command) else {
            self.save(Layer::None);
            return Ok(());
        };
        let bounds = (record.flags & 1 != 0).then(|| rect(&record.values).abs());
        if !self.drawing() {
            self.save(Layer::None);
            return Ok(());
        }
        if self.blocked {
            self.refuse(op::SAVE_LAYER, "perspective transform");
            self.save(Layer::None);
            return Ok(());
        }
        let reads = blend.is_destructive() || self.span_needs_target(frame, index);
        let effect = match filter {
            Some(Filter::Effect(effect)) => Some(effect),
            Some(Filter::Matrix(matrix, quality)) => {
                self.matrix_layer(matrix, quality, opacity, blend, bounds);
                return Ok(());
            }
            // The layer returns as one texture, so the blur has one level.
            Some(Filter::VariableBlur(blur)) => {
                Some(effect::variable_blur(&blur, self.transform.as_coeffs()[0], true))
            }
            // A backdrop inside needs the layer drawn apart, so its blur is an effect pass.
            Some(Filter::Blur(x, y)) if reads => Some(Effect {
                steps: effect::gaussian(x, y, self.transform.as_coeffs()[0]),
                added: Vec::new(),
                bounds: None,
                padding: 3.0 * x.max(y),
            }),
            Some(Filter::Blur(x, y)) if x > 0.0 || y > 0.0 => {
                self.sink.push_filter(
                    self.transform,
                    bounds.map(Shape::Rect).as_ref(),
                    blend,
                    opacity,
                    (x, y),
                );
                self.outcome.effects.palettev_blurs += 1;
                self.save(Layer::Palettev);
                return Ok(());
            }
            _ => None,
        }
        .filter(|effect| !effect.steps.is_empty());
        if let Some(effect) = effect {
            if !self.check_effect(op::SAVE_LAYER, &effect)? {
                self.save(Layer::None);
                return Ok(());
            }
            // The effect may read around its bounds, so the layer is not cut to the clip.
            let region = effect.bounds.map(|area| {
                self.transform
                    .transform_rect_bbox(area.inflate(effect.padding, effect.padding))
            });
            let scale = self.transform.as_coeffs()[0];
            let padding = effect.read_padding(scale);
            let morphology = effect
                .steps
                .iter()
                .any(|step| step.program == effect::MORPHOLOGY);
            let bounds = if morphology {
                bounds.map(|area| area.inflate(padding.0 / scale, padding.1 / scale))
            } else {
                bounds
            };
            let clip_padding = region.is_none().then_some(padding);
            let region = if morphology {
                bounds.map(|area| self.transform.transform_rect_bbox(area))
            } else {
                region
            };
            self.sink.push_isolated(region, clip_padding);
            self.count_programs(&effect);
            self.outcome.effects.filtered_layers += 1;
            let composite = Composite {
                effect: Some(effect),
                matrix: None,
                transform: self.transform,
                opacity,
                blend,
                bounds,
            };
            self.save(Layer::Isolated(Box::new(composite)));
            return Ok(());
        }
        if reads {
            self.sink.push_isolated(
                bounds.map(|area| self.transform.transform_rect_bbox(area)),
                Some((0.0, 0.0)),
            );
            self.outcome.effects.isolated_layers += 1;
            let composite = Composite {
                effect: None,
                matrix: None,
                transform: self.transform,
                opacity,
                blend,
                bounds,
            };
            self.save(Layer::Isolated(Box::new(composite)));
            return Ok(());
        }
        // Drawing nothing at full transparency still needs the save for its restore.
        self.sink.push_layer(
            self.transform,
            bounds.map(Shape::Rect).as_ref(),
            blend,
            opacity,
        );
        self.save(Layer::Palettev);
        Ok(())
    }

    /// Opens a layer that is drawn back through a matrix of the local space. Its content has
    /// pixels of its own: a matrix that makes it smaller shows what lies outside the target
    /// and the clip, so neither may cut it.
    fn matrix_layer(
        &mut self,
        matrix: Affine,
        quality: ImageQuality,
        opacity: f32,
        blend: BlendMode,
        bounds: Option<Rect>,
    ) {
        let shown = self.visible();
        let shows = shown.width() > 0.0 && shown.height() > 0.0;
        let device = if self.transform.determinant() != 0.0 {
            self.transform * matrix * self.transform.inverse()
        } else {
            Affine::scale(0.0)
        };
        // A destructive blend also changes what shows around the bounds, so there they cut the
        // content and not the layer.
        let cuts = blend.is_destructive();
        let kept = bounds
            .filter(|_| !cuts)
            .map(|bounds| self.transform.transform_rect_bbox(bounds));
        let mut region = Rect::ZERO;
        let mut shrink = 1.0;
        if shows && device.determinant() != 0.0 {
            let mut needed = device.inverse().transform_rect_bbox(shown);
            if let Some(kept) = kept {
                needed = needed.intersect(kept);
            }
            // A strong reduction shows more content than a texture holds, at a detail nobody
            // sees: draw that content smaller to begin with.
            let content = self.space.content;
            let side = (2.0 * content.width().max(content.height()))
                .max(MATRIX_LAYER_SIDE)
                .min(self.largest)
                - 2.0 * (MATRIX_LAYER_MARGIN + 1.0);
            let scale = (side / needed.width().max(needed.height())).min(1.0);
            if !needed.is_zero_area() && scale.is_finite() && scale > 0.0 {
                shrink = scale;
                region = needed
                    .scale_from_origin(shrink)
                    .inflate(MATRIX_LAYER_MARGIN, MATRIX_LAYER_MARGIN);
                if let Some(kept) = kept {
                    // Whole pixels: Skia rounds the edges of a layer out.
                    region = region.intersect(kept.scale_from_origin(shrink).expand());
                }
                region = region.expand();
            }
        }
        self.sink.push_space(region);
        self.outcome.effects.filtered_layers += 1;
        self.save(Layer::Isolated(Box::new(Composite {
            effect: None,
            matrix: Some((device * Affine::scale(1.0 / shrink), quality)),
            transform: self.transform,
            opacity,
            blend,
            bounds: None,
        })));
        let inner = Space {
            content: region,
            clip_bounds: Vec::new(),
        };
        let around = std::mem::replace(&mut self.space, inner);
        self.saves.last_mut().unwrap().around = Some(around);
        self.transform = Affine::scale(shrink) * self.transform;
        if let Some(bounds) = bounds.filter(|_| cuts && !region.is_zero_area()) {
            // Whole pixels, as the edge of a layer is.
            let bounds = self.transform.transform_rect_bbox(bounds).expand();
            self.sink.push_clip(
                Affine::IDENTITY,
                &Shape::Rect(bounds),
                FillRule::NonZero,
                false,
            );
            self.clips += 1;
            self.space.clip_bounds.push(self.visible().intersect(bounds));
        }
    }

    /// Whether a palettev layer is open in the content a backdrop would read.
    fn in_palettev_layer(&self) -> bool {
        for saved in self.saves.iter().rev() {
            match saved.layer {
                Layer::Palettev => return true,
                Layer::Isolated(_) => return false,
                Layer::None => {}
            }
        }
        false
    }

    /// Bounded scene effects mix only the filter. Skia backdrop layers group the children too.
    fn save_backdrop(
        &mut self,
        frame: &Frame,
        index: usize,
        command: &Command,
    ) -> Result<(), SceneError> {
        let records = &frame.records;
        let opacity = match paint::backdrop(records, command) {
            Ok(value) => value,
            Err(reason) => {
                self.refuse(op::SAVE_BACKDROP, reason);
                self.save(Layer::None);
                return Ok(());
            }
        };
        let Some(filter) = self.filter(op::SAVE_BACKDROP, records, command) else {
            self.save(Layer::None);
            return Ok(());
        };
        if self.blocked {
            self.refuse(op::SAVE_BACKDROP, "perspective transform");
            self.save(Layer::None);
            return Ok(());
        }
        // What stands in for the content: an effect's result, or the content through a matrix.
        enum Source {
            Effect(Effect),
            Matrix(Affine, ImageQuality),
        }
        let source = match filter {
            // Without a filter it is a plain layer of its children.
            None => return self.save_layer(frame, index, records, command),
            Some(Filter::Blur(x, y)) => Source::Effect(Effect {
                steps: effect::gaussian(x, y, self.transform.as_coeffs()[0]),
                added: Vec::new(),
                bounds: None,
                padding: 3.0 * x.max(y),
            }),
            Some(Filter::Effect(effect)) => Source::Effect(effect),
            Some(Filter::VariableBlur(blur)) => Source::Effect(effect::variable_blur(
                &blur,
                self.transform.as_coeffs()[0],
                false,
            )),
            // Skia applies the matrix in the layer's local space.
            Some(Filter::Matrix(matrix, quality)) => Source::Matrix(
                if self.transform.determinant() != 0.0 {
                    self.transform * matrix * self.transform.inverse()
                } else {
                    Affine::scale(0.0)
                },
                quality,
            ),
        };
        let mut layer = Layer::None;
        // Even an opaque destructive restore needs the backdrop and children
        // grouped together. Bounded scene effects only mix the filter itself.
        let restore_group = opacity < 1.0
            || command.paint.is_some_and(|index| {
                paint::blend_mode(records[index].flags >> 6).is_ok_and(|b| b.is_destructive())
            });
        let (group, runs) = match &source {
            Source::Effect(effect) => {
                let group = restore_group && effect.bounds.is_none();
                let runs = (group || !effect.steps.is_empty())
                    && self.check_effect(op::SAVE_BACKDROP, effect)?;
                (group, runs)
            }
            Source::Matrix(..) => (restore_group, true),
        };
        if runs {
            if self.in_palettev_layer() {
                self.refuse(op::SAVE_BACKDROP, "backdrop inside a layer drawn in place");
            } else {
                if let Source::Effect(effect) = &source {
                    self.count_programs(effect);
                }
                self.outcome.effects.backdrops += 1;
                if self.drawing() {
                    let mode = if group {
                        let blend = match paint::layer(records, command) {
                            Ok((_, blend)) => blend,
                            Err(reason) => {
                                self.refuse(op::SAVE_BACKDROP, reason);
                                self.save(Layer::None);
                                return Ok(());
                            }
                        };
                        if blend.is_destructive() || self.span_needs_target(frame, index) {
                            self.outcome.effects.isolated_layers += 1;
                            layer = Layer::Isolated(Box::new(Composite {
                                effect: None,
                                matrix: None,
                                transform: self.transform,
                                opacity,
                                blend,
                                bounds: None,
                            }));
                            BackdropMode::Isolated
                        } else {
                            layer = Layer::Palettev;
                            BackdropMode::Layer(opacity, blend)
                        }
                    } else {
                        BackdropMode::Mix(opacity)
                    };
                    match source {
                        Source::Effect(effect) => self.sink.backdrop(Backdrop {
                            effect,
                            transform: self.transform,
                            mode,
                        }),
                        Source::Matrix(matrix, quality) => self.sink.resample(Resample {
                            matrix,
                            quality,
                            mode,
                        }),
                    }
                }
                self.drew();
            }
        }
        self.save(layer);
        Ok(())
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
                for shadow in shadow::shadows(caster, self.transform, record.color, height) {
                    self.sink.shadow(self.transform, &shadow);
                }
            }
            return self.drew();
        }
        // Ganesh tessellates other casters (`SkShadowTessellator`). Here the path itself is
        // blurred, placed and blurred as the shadows of its bounding box would be.
        let bounds = shape.path.bounding_box();
        if self.drawing() && bounds.width() > 0.0 && bounds.height() > 0.0 {
            let caster = RoundedRect::uniform(bounds, 0.0);
            for shadow in shadow::shadows(caster, self.transform, record.color, height) {
                let blurred = shadow.blurred();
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
            // Skia draws the pieces of a nine patch without smoothing their edges, so that no
            // seam shows where two meet between pixels.
            anti_alias: !strict,
        };
        self.sink.draw(self.transform, &Shape::Rect(dst), &style);
    }

    fn filtered_image(
        &mut self,
        code: u32,
        mut image: ImageInfo,
        alpha: f32,
        paint: &Paint,
    ) -> Result<Option<(ImageInfo, f32)>, SceneError> {
        if paint.image_colors.is_empty() {
            return Ok(Some((image, alpha)));
        }
        let colors = match effect::image_colors(&paint.image_colors) {
            Ok(colors) => colors,
            Err(reason) => {
                self.refuse(code, reason);
                return Ok(None);
            }
        };
        if !self.check_programs(code, &colors.effect)? {
            return Ok(None);
        }
        if self.drawing() {
            self.count_programs(&colors.effect);
            image.texture = self.sink.filter_image(image, alpha, &colors);
        }
        Ok(Some((image, 1.0)))
    }

    fn image_paint(&mut self, records: &[Record], command: &Command) -> Option<Paint> {
        let code = records[command.head].op;
        match paint::paint(records, command) {
            Err(reason) => self.refuse(code, reason),
            Ok(paint) if paint.mask.is_some() => self.refuse(code, "mask filter on an image"),
            Ok(_) if self.blocked => self.refuse(code, "perspective transform"),
            Ok(paint) => return Some(paint),
        }
        None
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

    fn paragraph(&mut self, record: &Record) -> Result<(), SceneError> {
        if self.blocked {
            self.refuse(op::PARAGRAPH, "perspective transform");
            return Ok(());
        }
        let held = self.library.paragraphs.get(&record.id);
        let Some(paragraph) = held
            .filter(|(generation, _)| *generation == record.generation)
            .map(|(_, paragraph)| paragraph.clone())
        else {
            return Err(SceneError::MissingParagraph {
                id: record.id,
                generation: record.generation,
            });
        };
        if let Some(reason) = paragraph.unsupported() {
            self.refuse(op::PARAGRAPH, reason);
            return Ok(());
        }
        let transform = self.transform * Affine::translate((record.values[0], record.values[1]));
        if transform.determinant() == 0.0 {
            return Ok(());
        }
        self.outcome.paragraphs.push(record.id);
        let shown = self.visible();
        if shown.width() <= 0.0 || shown.height() <= 0.0 || !self.drawing() {
            self.drew();
            return Ok(());
        }
        // Only the part of a paragraph the clips and the target leave is drawn.
        let visible = transform.inverse().transform_rect_bbox(shown);
        // Skia blurs a text shadow by device pixels, whatever the transform.
        let device = transform.determinant().abs().sqrt();
        for line in &paragraph.lines {
            let runs: Vec<&text::GlyphRun> = paragraph.runs[line.runs.clone()]
                .iter()
                .filter(|run| {
                    let style = &paragraph.styles[run.style as usize];
                    let reach = style.shadows.iter().fold(0.0_f32, |reach, shadow| {
                        reach.max(shadow.dx.abs().max(shadow.dy.abs()) + 3.0 * shadow.sigma / device as f32)
                    });
                    // Glyphs may leave the box their font names, so leave room around it.
                    let room = f64::from(run.size + reach);
                    let bounds = Rect::new(
                        f64::from(run.x0) - room,
                        f64::from(run.baseline - run.ascent.max(run.size)) - room,
                        f64::from(run.x1) + room,
                        f64::from(run.baseline + run.descent.max(run.size / 2.0)) + room,
                    );
                    bounds.intersect(visible).area() > 0.0
                })
                .collect();
            for run in &runs {
                let style = &paragraph.styles[run.style as usize];
                if style.background >> 24 != 0 {
                    let bounds = Rect::new(
                        f64::from(run.x0),
                        f64::from(run.baseline - run.ascent),
                        f64::from(run.x1),
                        f64::from(run.baseline + run.descent),
                    );
                    self.sink.draw(transform, &Shape::Rect(bounds), &Style::solid(style.background));
                }
            }
            for run in &runs {
                let style = &paragraph.styles[run.style as usize];
                for shadow in &style.shadows {
                    if shadow.color >> 24 == 0 {
                        continue;
                    }
                    let moved = transform
                        * Affine::translate((f64::from(shadow.dx), f64::from(shadow.dy)));
                    let blurred = shadow.sigma > 0.0;
                    if blurred {
                        self.sink.push_blur(moved, f64::from(shadow.sigma) / device);
                    }
                    self.glyphs(record.id, on_device_rows(moved, run), run, shadow.color, None);
                    if blurred {
                        self.sink.pop_layer();
                    }
                }
            }
            for run in &runs {
                let style = &paragraph.styles[run.style as usize];
                let transform = on_device_rows(transform, run);
                // Skia blends each glyph of a paint with a blend mode, and a layer blends the
                // run as one: the same wherever no two glyphs of the run cover a pixel.
                let blended = style.blend != BlendMode::default();
                if blended {
                    self.sink.push_layer(Affine::IDENTITY, None, style.blend, 1.0);
                }
                self.glyphs(record.id, transform, run, style.color, style.stroke.map(f64::from));
                self.glyph_pictures(record.id, transform, run, style.color);
                if blended {
                    self.sink.pop_layer();
                }
            }
            for run in &runs {
                self.decorations(transform, run, &paragraph.styles[run.style as usize]);
            }
        }
        self.drew();
        Ok(())
    }

    fn glyphs(
        &mut self,
        paragraph: u32,
        transform: Affine,
        run: &text::GlyphRun,
        color: u32,
        stroke: Option<f64>,
    ) {
        if run.glyphs.is_empty() || color >> 24 == 0 {
            return;
        }
        let glyphs = Glyphs {
            font: &run.font,
            size: run.size,
            coords: &run.coords,
            skew: run.skew,
            embolden: run.embolden,
            placed: &run.glyphs,
        };
        self.outcome.glyphs += run.glyphs.len() as u32;
        if let Err(detail) = self.sink.glyphs(transform, &glyphs, color, stroke) {
            self.glyph_fault.get_or_insert((paragraph, detail));
        }
    }

    /// Draws the glyphs a run's font holds as pictures, each from the texture the surface made
    /// of it, with the opacity of the text color. A picture has no shadow and no stroke.
    fn glyph_pictures(&mut self, paragraph: u32, transform: Affine, run: &text::GlyphRun, color: u32) {
        let alpha = (color >> 24) as f32 / 255.0;
        if alpha == 0.0 {
            return;
        }
        for picture in &run.pictures {
            let levels = self.library.glyph_pictures.get(&picture.key(run));
            let Some((levels, &(_, width, height))) = levels.and_then(|all| Some((all, all.first()?)))
            else {
                self.glyph_fault.get_or_insert((
                    paragraph,
                    format!("the surface holds no picture of glyph {}", picture.glyph),
                ));
                return;
            };
            let [left, top, wide, high] = picture.place.map(f64::from);
            if wide <= 0.0 || high <= 0.0 {
                continue;
            }
            let mut origin = Point::new(picture.origin.0.into(), picture.origin.1.into());
            let [a, b, c, d, ..] = transform.as_coeffs();
            if a > 0.0 && d > 0.0 && b == 0.0 && c == 0.0 {
                // Where the glyphs beside it stand: at quarters of a pixel, on whole rows.
                let at = transform * origin;
                let onto = Point::new((at.x * 4.0 + 0.5).floor() / 4.0, (at.y + 0.5).floor());
                origin = transform.inverse() * onto;
            }
            let (left, top) = (origin.x + left, origin.y + top);
            // The smallest level with no fewer pixels than the target shows, as Skia samples.
            let shown = wide * high * transform.determinant().abs();
            let halvings = (f64::from(width) * f64::from(height) / shown).log2() / 2.0;
            let level = (halvings.max(0.0) as usize).min(levels.len() - 1);
            let texture = levels[level].0;
            let each = f64::from(1_u32 << level);
            let style = Style {
                brush: SinkBrush::Texture {
                    texture,
                    region: None,
                    extend: (Extend::Pad, Extend::Pad),
                    quality: ImageQuality::Medium,
                    alpha,
                },
                brush_transform: Affine::translate((left, top))
                    * Affine::scale_non_uniform(
                        wide / f64::from(width) * each,
                        high / f64::from(height) * each,
                    ),
                stroke: None,
                rule: FillRule::NonZero,
                blend: BlendMode::default(),
                anti_alias: true,
            };
            let place = Rect::new(left, top, left + wide, top + high);
            self.sink.draw(transform, &Shape::Rect(place), &style);
            self.outcome.glyphs += 1;
        }
    }

    /// The lines under, over and through a run, where SkParagraph puts them.
    fn decorations(&mut self, transform: Affine, run: &text::GlyphRun, style: &text::Style) {
        if style.decoration == 0 || run.x1 <= run.x0 {
            return;
        }
        let color = style.decoration_color.unwrap_or(style.color);
        if color >> 24 == 0 {
            return;
        }
        let lines = &run.lines;
        let mut thickness = if lines.underline_size > 0.0 {
            lines.underline_size
        } else {
            run.size / 14.0
        };
        if style.decoration == text::LINE_THROUGH && lines.strike_size > 0.0 {
            thickness = lines.strike_size;
        }
        thickness *= style.decoration_thickness;
        if thickness <= 0.0 {
            return;
        }
        let (x0, x1) = (f64::from(run.x0), f64::from(run.x1));
        let thickness = f64::from(thickness);
        let scale = f64::from(run.size) / 14.0;
        for kind in [text::UNDERLINE, text::OVERLINE, text::LINE_THROUGH] {
            if style.decoration & kind == 0 {
                continue;
            }
            let offset = match kind {
                text::UNDERLINE if lines.underline > 0.0 => f64::from(lines.underline),
                text::UNDERLINE => thickness,
                text::OVERLINE => -f64::from(lines.ascent),
                _ => -f64::from(lines.strike),
            };
            let y = f64::from(run.baseline) + offset;
            let bar = |y: f64| Rect::new(x0, y - thickness / 2.0, x1, y + thickness / 2.0);
            // Dashes of `on` separated by `off`, as rectangles.
            let dashes = |on: f64, off: f64| {
                let mut path = BezPath::new();
                let mut x = x0;
                while x < x1 && on > 0.0 {
                    path.extend(bar(y).with_origin((x, y - thickness / 2.0)).with_size(((x + on).min(x1) - x, thickness)).path_elements(0.1));
                    x += on + off;
                }
                path
            };
            let solid = Style::solid(color);
            match style.decoration_style {
                1 => {
                    self.sink.draw(transform, &Shape::Rect(bar(y)), &solid);
                    self.sink.draw(transform, &Shape::Rect(bar(y + 3.0)), &solid);
                }
                2 => self.sink.draw(transform, &Shape::Path(dashes(scale, 1.5 * scale)), &solid),
                3 => self.sink.draw(transform, &Shape::Path(dashes(4.0 * scale, 2.0 * scale)), &solid),
                4 => {
                    // Quarter waves as wide as the line is thick, alternating up and down.
                    let quarter = thickness;
                    let width = x1 - x0;
                    let mut path = BezPath::new();
                    path.move_to((x0, y));
                    let mut x = 0.0;
                    let mut waves = 0;
                    while x + quarter * 2.0 < width {
                        let bend = if waves % 2 != 0 { quarter } else { -quarter };
                        path.quad_to((x0 + x + quarter, y + bend), (x0 + x + quarter * 2.0, y));
                        x += quarter * 2.0;
                        waves += 1;
                    }
                    let rest = width - x;
                    if rest > 0.0 {
                        let sign = if waves % 2 == 0 { -1.0 } else { 1.0 };
                        let end = (rest - rest * rest / (quarter * 2.0)) * sign;
                        path.quad_to(
                            (x0 + x + rest / 2.0, y + rest / 2.0 * sign),
                            (x0 + x + rest, y + end),
                        );
                    }
                    let style = Style {
                        stroke: Some(Stroke::new(thickness)),
                        ..Style::solid(color)
                    };
                    self.sink.draw(transform, &Shape::Path(path), &style);
                }
                _ => self.sink.draw(transform, &Shape::Rect(bar(y)), &solid),
            }
        }
    }

    fn run(&mut self, frame: &Frame, depth: usize) -> Result<(), SceneError> {
        let records = &frame.records;
        for (index, command) in frame.commands.iter().enumerate() {
            let record = &records[command.head];
            let rows = &records[command.rows()];
            self.expanded += command.end - command.paint.unwrap_or(command.head);
            if self.expanded > MAX_EXPANDED_RECORDS {
                return Err(SceneError::Expansion);
            }
            match record.op {
                op::CLEAR => self.clear(record.color),
                op::SAVE => self.save(Layer::None),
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
                op::SAVE_LAYER => self.save_layer(frame, index, records, command)?,
                op::SAVE_BACKDROP => self.save_backdrop(frame, index, command)?,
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
                    if let Some(paint) = self.image_paint(records, command) {
                        let Some((image, alpha)) = self.filtered_image(
                            record.op,
                            image,
                            f32::from(paint.alpha) / 255.0,
                            &paint,
                        )?
                        else {
                            continue;
                        };
                        let (blend, quality) = (paint.blend, record.flags);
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
                op::PARAGRAPH => self.paragraph(record)?,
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
                    if self.paste(record.id, nested, depth)? {
                        continue;
                    }
                    let (saves, clips) = (self.saves.len(), self.clips);
                    self.save(Layer::None);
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
                        1 => kurbo::Cap::Round,
                        2 => kurbo::Cap::Square,
                        _ => kurbo::Cap::Butt,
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
        let Some(style) = self.style(op::DRAW_LINE, &paint, path.bounding_box())? else {
            return Ok(());
        };
        if self.drawing() {
            self.sink.draw(self.transform, &Shape::Path(path), &style);
        }
        self.drew();
        Ok(())
    }
}

/// A frame that cannot hold more records than one wire packet.
const _: () = assert!(MAX_RECORDS <= MAX_EXPANDED_RECORDS);

/// The transform that draws a run's glyphs on a whole row of the target. Skia rounds where the
/// baseline of upright text falls on the target and keeps the fraction across, which keeps
/// the flat edges of small text sharp. Text a transform turns or shears stays where it is.
fn on_device_rows(transform: Affine, run: &text::GlyphRun) -> Affine {
    let [_, lean, shear, down, _, moved] = transform.as_coeffs();
    if lean != 0.0 || shear != 0.0 {
        return transform;
    }
    let row = down * f64::from(run.drawn) + moved;
    Affine::translate((0.0, (row + 0.5).floor() - row)) * transform
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::testing::{encode, fill as fill_paint, record};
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
        FilterLayer(f64, f64, f32),
        PopLayer,
        Backdrop(Backdrop),
        Resample(Resample),
        Isolated(Option<[f64; 4]>, bool),
        Space([f64; 4]),
        PopIsolated(Composite),
        Generate(Generator),
        /// Transform, glyph count, color, font size and stroke width.
        Glyphs([f64; 6], usize, u32, f32, Option<f64>),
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
        fn shadow(&mut self, transform: Affine, shadow: &Shadow) {
            self.0.push(Call::Blur(
                transform.as_coeffs(),
                edges(shadow.outer.rect),
                shadow.color,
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
        fn push_filter(
            &mut self,
            _t: Affine,
            _clip: Option<&Shape>,
            _b: BlendMode,
            opacity: f32,
            sigmas: (f64, f64),
        ) {
            self.0.push(Call::FilterLayer(sigmas.0, sigmas.1, opacity));
        }
        fn pop_layer(&mut self) {
            self.0.push(Call::PopLayer);
        }
    }

    impl Composer for Log {
        fn glyphs(
            &mut self,
            transform: Affine,
            glyphs: &Glyphs<'_>,
            color: u32,
            stroke: Option<f64>,
        ) -> Result<(), String> {
            self.0.push(Call::Glyphs(
                transform.as_coeffs(),
                glyphs.placed.len(),
                color,
                glyphs.size,
                stroke,
            ));
            if glyphs.placed.iter().any(|glyph| glyph.0 == u32::MAX) {
                return Err("1 glyph could not be rendered".to_owned());
            }
            Ok(())
        }
        fn clear_target(&mut self, _color: u32) {}
        fn difference(&mut self, t: Affine, shape: &Shape, rule: FillRule, aa: bool) {
            self.push_clip(t, shape, rule, aa);
        }
        fn filter_image(&mut self, image: ImageInfo, _: f32, _: &effect::ImageColors) -> u64 {
            image.texture
        }
        fn backdrop(&mut self, backdrop: Backdrop) {
            backdrop.open_group(self);
            self.0.push(Call::Backdrop(backdrop));
        }
        fn resample(&mut self, resample: Resample) {
            resample.mode.open_group(Affine::IDENTITY, self);
            self.0.push(Call::Resample(resample));
        }
        fn push_isolated(&mut self, region: Option<Rect>, clip_padding: Option<(f64, f64)>) {
            self.0
                .push(Call::Isolated(region.map(edges), clip_padding.is_some()));
        }
        fn push_space(&mut self, region: Rect) {
            self.0.push(Call::Space(edges(region)));
        }
        fn pop_isolated(&mut self, composite: Composite) {
            self.0.push(Call::PopIsolated(composite));
        }
        fn generate(&mut self, generator: Generator) -> Option<(u64, Affine)> {
            self.0.push(Call::Generate(generator));
            Some((99, Affine::IDENTITY))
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
            largest: 8192,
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

    /// The SDK documents the same classes (`palettev/support.ts`); a command named by several
    /// opcodes takes the weakest of theirs.
    #[test]
    fn command_support_matches_the_sdk_table() {
        const SDK: &str = include_str!("../../../sdk/src/backends/browser/palettev/support.ts");
        let start = SDK.find("palettevCommandSupport").expect("SDK table");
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
            largest: 8192,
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
    fn difference_clips_accept_simple_shapes_and_nonzero_paths() {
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
        let (path, calls) = run(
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
        );
        assert!(path.is_ok());
        assert!(matches!(calls.as_slice(), [Call::Push(..), Call::Pop]));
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
                // A runtime filter that carries only SkSL.
                fill_paint(RED),
                record(op::EFFECTS, 0, &[0.0, 0.0, 1.0, 0.0]),
                record(op::EFFECT_ROW, 25, &[]),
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
        assert_eq!(unsupported.count, 4);
        assert_eq!(
            unsupported.opcodes().collect::<Vec<_>>(),
            [
                op::RECT,
                op::DRAW_RECT,
                op::MATRIX_A,
                op::SAVE_BACKDROP
            ]
        );
        assert_eq!(
            (unsupported.first, unsupported.first_reason),
            (op::DRAW_RECT, "runtime shader without a GPU program")
        );
        assert!(unsupported.pictures.is_empty());
        let message = SceneError::Unsupported(unsupported).to_string();
        assert!(message.starts_with("drawRect (runtime shader without a GPU program, opcode 11) is not drawn yet"));
        assert!(message.contains("saveBackdropFilter (38)"));
        assert!(message.contains("runtime filter without a GPU program"));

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
    fn layers_carry_group_opacity() {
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
        // The renderer knows whether the content needs the layer.
        assert_eq!((&calls[0], &calls[2]), (&Call::Layer(1.0), &Call::PopLayer));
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

    fn paragraph_at(x: f64, y: f64) -> Record {
        Record {
            id: 4,
            generation: 1.0,
            ..record(op::PARAGRAPH, 0, &[x, y])
        }
    }

    /// A library that holds paragraph 4, laid out by the view's text store.
    fn with_paragraph(input: &text::tests::Input, width: f32) -> (Library, Rc<Paragraph>) {
        let mut store = text::tests::store(&["roboto"]);
        let paragraph = text::tests::laid(&mut store, input, width);
        let mut library = Library::default();
        library.paragraphs.insert(4, (1.0, paragraph.clone()));
        (library, paragraph)
    }

    fn glyph_calls(calls: &[Call]) -> Vec<&Call> {
        calls.iter().filter(|call| matches!(call, Call::Glyphs(..))).collect()
    }

    #[test]
    fn a_paragraph_draws_its_glyph_runs_once_through_the_frame_transform() {
        let input = text::tests::Input::new("Glyphs", &["Roboto"]);
        let (library, paragraph) = with_paragraph(&input, 100.0);
        let (outcome, calls) = run(&[paragraph_at(10.0, 20.0)], &library);
        let outcome = outcome.unwrap();
        assert_eq!((outcome.drawn, outcome.glyphs), (1, 6));
        assert_eq!(outcome.paragraphs, vec![4]);
        // The frame's scale and the paragraph's origin, and nothing else, place the run: its
        // glyphs keep the positions the layout gave them.
        assert_eq!(
            calls,
            vec![Call::Glyphs([2.0, 0.0, 0.0, 2.0, 20.0, 40.0], 6, 0xff00_0000, 20.0, None)]
        );
        assert_eq!(paragraph.runs[0].glyphs[0].1, 0.0);
        assert_eq!(paragraph.runs[0].glyphs[0].2, paragraph.runs[0].drawn);
        // The glyphs stand 19 under the origin. Where that is no whole row of the target, the
        // run moves to the nearest one, as Skia draws upright text; half a row moves down.
        for (y, row) in [(20.125, 40.0), (20.25, 41.0), (20.375, 41.0)] {
            let (_, calls) = run(&[paragraph_at(10.0, y)], &library);
            assert_eq!(calls, vec![Call::Glyphs([2.0, 0.0, 0.0, 2.0, 20.0, row], 6, 0xff00_0000, 20.0, None)]);
        }
        // Text a transform turns keeps its place.
        let turned = [0.0, 1.0, -1.0, 0.0, 0.0, 0.0];
        let (_, calls) = run(&[record(op::TRANSFORM, 0, &turned), paragraph_at(10.0, 20.25)], &library);
        assert_eq!(calls, vec![Call::Glyphs([0.0, 2.0, -2.0, 0.0, -40.5, 20.0], 6, 0xff00_0000, 20.0, None)]);
        // Drawn twice, it is laid out once: both draws read the same paragraph.
        let (outcome, calls) = run(&[paragraph_at(0.0, 0.0), paragraph_at(0.0, 50.0)], &library);
        assert_eq!(outcome.unwrap().paragraphs, vec![4]);
        assert_eq!(glyph_calls(&calls).len(), 2);
    }

    #[test]
    fn a_frame_names_the_paragraph_and_generation_the_surface_lacks() {
        let input = text::tests::Input::new("Glyphs", &["Roboto"]);
        let (mut library, _) = with_paragraph(&input, 100.0);
        let stale = Record {
            generation: 2.0,
            ..paragraph_at(0.0, 0.0)
        };
        assert_eq!(
            run(&[stale], &library).0,
            Err(SceneError::MissingParagraph {
                id: 4,
                generation: 2.0
            })
        );
        library.paragraphs.clear();
        assert_eq!(
            run(&[paragraph_at(0.0, 0.0)], &library).0,
            Err(SceneError::MissingParagraph {
                id: 4,
                generation: 1.0
            })
        );
    }

    #[test]
    fn only_the_lines_a_clip_leaves_are_drawn() {
        let lines: Vec<String> = (0..40).map(|line| format!("line {line}")).collect();
        let input = text::tests::Input::new(&lines.join("\n"), &["Roboto"]);
        let (library, paragraph) = with_paragraph(&input, 200.0);
        assert_eq!(paragraph.lines.len(), 40);
        let (outcome, calls) = run(&[paragraph_at(0.0, 0.0)], &library);
        // The view is 100 units high: a handful of the 40 lines show.
        let shown = glyph_calls(&calls).len();
        assert!((4..=8).contains(&shown), "{shown} lines drawn");
        assert!(outcome.unwrap().glyphs < 60);
        // Scrolled, other lines show; the paragraph is the same one.
        let (_, scrolled) = run(&[paragraph_at(0.0, -400.0)], &library);
        assert!((4..=10).contains(&glyph_calls(&scrolled).len()));
        // Clipped out of sight it counts as drawn and hands palettev nothing.
        let clip = record(op::CLIP, 0, &[0.0, 0.0, 0.0, 0.0]);
        let (outcome, calls) = run(&[clip, paragraph_at(0.0, 0.0)], &library);
        assert_eq!(outcome.unwrap().glyphs, 0);
        assert!(glyph_calls(&calls).is_empty());
    }

    #[test]
    fn backgrounds_and_shadows_come_before_the_glyphs_and_decorations_after() {
        let mut input = text::tests::Input::new("under", &["Roboto"]);
        input.decoration = 1.0;
        let (library, paragraph) = with_paragraph(&input, 200.0);
        // The test input has no shadow or background: give the paragraph's style both.
        let mut styled = (*paragraph).clone();
        let mut styles = styled.styles.to_vec();
        styles[0].background = 0xff00_ff00;
        styles[0].shadows = vec![text::Shadow {
            color: 0x8000_0000,
            dx: 1.0,
            dy: 2.0,
            sigma: 4.0,
        }];
        styled.styles = styles.into();
        let mut library = library;
        library.paragraphs.insert(4, (1.0, Rc::new(styled)));
        let (outcome, calls) = run(&[paragraph_at(0.0, 0.0)], &library);
        assert_eq!(outcome.unwrap().glyphs, 10);
        let run = &paragraph.runs[0];
        let line = &paragraph.lines[0];
        assert_eq!(calls.len(), 6);
        assert_eq!(
            calls[0],
            Call::Fill(
                SCALE,
                // The box of the run about its baseline, which the whole line height moved.
                [
                    0.0,
                    f64::from(run.baseline - run.ascent),
                    f64::from(run.x1),
                    f64::from(run.baseline + run.descent)
                ],
                0xff00_ff00
            )
        );
        // The shadow is blurred by four device pixels: two units at this scale.
        assert_eq!(calls[1], Call::BlurLayer(2.0));
        assert_eq!(calls[2], Call::Glyphs([2.0, 0.0, 0.0, 2.0, 2.0, 4.0], 5, 0x8000_0000, 20.0, None));
        assert_eq!(calls[3], Call::PopLayer);
        assert_eq!(calls[4], Call::Glyphs(SCALE, 5, 0xff00_0000, 20.0, None));
        // Roboto puts its underline 150 of 2048 units under the baseline, 100 thick.
        let Call::Fill(_, edges, color) = &calls[5] else {
            panic!("expected the underline, not {:?}", calls[5]);
        };
        assert_eq!(*color, 0xff00_0000);
        let middle = f64::from(line.baseline) + 20.0 * 150.0 / 2048.0;
        let thick = 20.0 * 100.0 / 2048.0;
        assert!((edges[1] - (middle - thick / 2.0)).abs() < 0.01, "{edges:?}");
        assert!((edges[3] - (middle + thick / 2.0)).abs() < 0.01, "{edges:?}");
        assert_eq!((edges[0], edges[2]), (0.0, f64::from(run.x1)));
    }

    #[test]
    fn a_glyph_palettev_cannot_draw_fails_the_frame_by_paragraph() {
        let input = text::tests::Input::new("ab", &["Roboto"]);
        let (library, paragraph) = with_paragraph(&input, 200.0);
        let mut broken = (*paragraph).clone();
        broken.runs[0].glyphs[1].0 = u32::MAX;
        let mut library = library;
        library.paragraphs.insert(4, (1.0, Rc::new(broken)));
        assert_eq!(
            run(&[paragraph_at(0.0, 0.0)], &library).0,
            Err(SceneError::Glyphs {
                id: 4,
                detail: "1 glyph could not be rendered".to_owned()
            })
        );
    }

    #[test]
    fn a_glyph_picture_is_drawn_from_the_texture_the_surface_holds() {
        let mut store = text::tests::store(&["roboto", "emoji"]);
        let input = text::tests::Input::new("a\u{1f600}", &["Roboto", "Noto Color Emoji"]);
        let paragraph = text::tests::laid(&mut store, &input, 200.0);
        let mut library = Library::default();
        library.paragraphs.insert(4, (1.0, paragraph.clone()));
        // Without the texture the frame fails before it is submitted.
        let missing = run(&[paragraph_at(10.0, 20.0)], &library).0;
        assert!(
            matches!(&missing, Err(SceneError::Glyphs { id: 4, detail }) if detail.contains("no picture")),
            "{missing:?}"
        );
        let emoji = paragraph.runs.iter().find(|run| !run.pictures.is_empty()).unwrap();
        library.glyph_pictures.insert(emoji.pictures[0].key(emoji), vec![(9, 136, 128), (10, 68, 64)]);
        let (outcome, calls) = run(&[paragraph_at(10.0, 20.0)], &library);
        assert_eq!(outcome.unwrap().glyphs, 2);
        assert_eq!(glyph_calls(&calls).len(), 1);
        let origin = [2.0, 0.0, 0.0, 2.0, 20.0, 40.0];
        assert_eq!(
            calls.iter().filter(|call| **call == Call::Draw(origin, "texture")).count(),
            1
        );
    }

    #[test]
    fn a_paragraph_paint_palettev_cannot_give_glyphs_is_refused_by_name() {
        let input = text::tests::Input::new("ab", &["Roboto"]);
        let (library, paragraph) = with_paragraph(&input, 200.0);
        let mut shaded = (*paragraph).clone();
        let mut styles = shaded.styles.to_vec();
        styles[0].unsupported = Some("paragraph paint with a shader");
        shaded.styles = styles.into();
        let mut library = library;
        library.paragraphs.insert(4, (1.0, Rc::new(shaded)));
        let unsupported = refused(run(&[paragraph_at(0.0, 0.0)], &library).0);
        assert_eq!(unsupported.first, op::PARAGRAPH);
        assert_eq!(unsupported.reasons, vec!["paragraph paint with a shader"]);
    }

    #[test]
    fn glyphs_of_a_paint_with_a_blend_mode_are_drawn_in_a_layer_of_their_own() {
        let input = text::tests::Input::new("ab", &["Roboto"]);
        let (mut library, paragraph) = with_paragraph(&input, 200.0);
        let plain = run(&[paragraph_at(0.0, 0.0)], &library).1;
        assert!(matches!(plain[..], [Call::Glyphs(..)]), "{plain:?}");
        let mut blended = (*paragraph).clone();
        let mut styles = blended.styles.to_vec();
        styles[0].blend = BlendMode::new(Mix::HardLight, Compose::SrcOver);
        blended.styles = styles.into();
        library.paragraphs.insert(4, (1.0, Rc::new(blended)));
        let (outcome, calls) = run(&[paragraph_at(0.0, 0.0)], &library);
        assert_eq!(outcome.unwrap().glyphs, 2);
        assert!(
            matches!(calls[..], [Call::Layer(1.0), Call::Glyphs(..), Call::PopLayer]),
            "{calls:?}"
        );
    }

    fn effect_row(color: u32, values: &[f64], id: u32, generation: f64) -> Record {
        Record {
            id,
            generation,
            ..record(op::EFFECT_ROW, color, values)
        }
    }

    fn with_program(id: u32) -> Library {
        let mut library = Library::default();
        library.programs.insert(
            id,
            effect::Program {
                wgsl: Some(effect::wgsl(true)),
                std140: 16,
                spans: Vec::new(),
                floats: Some(vec![0, 4]),
            },
        );
        library
    }

    /// A backdrop filter running program `id` over `bounds` with two floats.
    fn backdrop(id: u32, alpha: u32) -> Vec<Record> {
        vec![
            fill_paint(alpha << 24 | 0xff_ffff),
            record(op::EFFECTS, 0, &[0.0, 0.0, 3.0, 0.0]),
            effect_row(31, &[2.0, 0.5, 1.0], id, 2.0),
            record(op::EFFECT_DATA, 0, &[10.0, 10.0, 20.0, 20.0]),
            record(op::EFFECT_DATA, 0, &[0.25, 0.75]),
            record(op::SAVE_BACKDROP, 0, &[]),
        ]
    }

    fn translucent_blur() -> Vec<Record> {
        vec![
            fill_paint(0x80ff_ffff),
            record(op::EFFECTS, 0, &[0.0, 0.0, 1.0, 0.0]),
            record(op::EFFECT_ROW, 20, &[3.0, 4.0]),
            record(op::SAVE_BACKDROP, 0, &[]),
        ]
    }

    #[test]
    fn translucent_backdrop_groups_the_filtered_pixels_and_children() {
        let mut records = translucent_blur();
        records.push(record(op::RECT, WHITE, &[12.0, 12.0, 4.0, 4.0]));
        records.push(record(op::RESTORE, 0, &[]));
        let library = with_program(effect::GAUSSIAN_BLUR);
        let (outcome, calls) = run(&records, &library);
        assert_eq!(outcome.unwrap().effects.isolated_layers, 0);
        assert_eq!(calls[0], Call::Layer(128.0 / 255.0));
        assert!(matches!(calls[1], Call::Backdrop(_)));
        assert!(matches!(calls[2], Call::Fill(_, _, WHITE)));
        assert_eq!(calls[3], Call::PopLayer);
        records[0].flags = 1 << 6;
        assert_eq!(
            run(&records, &library).0.unwrap().effects.isolated_layers,
            1
        );
    }

    #[test]
    fn effects_without_wgsl_are_refused() {
        let mut library = with_program(20);
        let mut webgl2_only = library.programs.get(20).unwrap().clone();
        webgl2_only.wgsl = None;
        library.programs.insert(21, webgl2_only);
        let mut records = backdrop(21, 0xff);
        records.push(record(op::RESTORE, 0, &[]));
        assert_eq!(
            refused(run(&records, &library).0).reasons,
            ["effect without WGSL"]
        );
        records = backdrop(20, 0xff);
        records.push(record(op::RESTORE, 0, &[]));
        assert_eq!(run(&records, &library).0.unwrap().effects.backdrops, 1);
    }

    #[test]
    fn nested_backdrop_reads_the_isolated_filtered_group() {
        let mut records = translucent_blur();
        records.extend(translucent_blur());
        records.extend([record(op::RESTORE, 0, &[]), record(op::RESTORE, 0, &[])]);
        let (outcome, calls) = run(&records, &with_program(effect::GAUSSIAN_BLUR));
        assert_eq!(outcome.unwrap().effects.isolated_layers, 1);
        assert!(
            matches!(&calls[..], [Call::Isolated(None, true), Call::Backdrop(_), Call::Layer(_),
            Call::Backdrop(_), Call::PopLayer, Call::PopIsolated(composite)]
            if composite.opacity == 128.0 / 255.0)
        );
    }

    #[test]
    fn backdrop_filters_run_their_program_over_what_was_drawn() {
        let mut records = vec![record(op::RECT, RED, &[0.0, 0.0, 50.0, 50.0])];
        records.extend(backdrop(20, 0x80));
        records.push(record(op::RECT, WHITE, &[12.0, 12.0, 4.0, 4.0]));
        records.push(record(op::RESTORE, 0, &[]));
        let (outcome, calls) = run(&records, &with_program(20));
        let outcome = outcome.unwrap();
        assert_eq!(outcome.effects.backdrops, 1);
        assert_eq!(outcome.effects.counterparts, 1);
        let Call::Backdrop(backdrop) = &calls[1] else {
            panic!("expected a backdrop, not {:?}", calls[1]);
        };
        assert_eq!(backdrop.transform.as_coeffs(), SCALE);
        assert_eq!(backdrop.mode, BackdropMode::Mix(128.0 / 255.0));
        assert_eq!(
            backdrop.effect.bounds,
            Some(Rect::new(10.0, 10.0, 30.0, 30.0))
        );
        assert_eq!(backdrop.effect.padding, 2.0);
        assert_eq!(
            backdrop.effect.steps[0].payload,
            Payload::Floats(vec![0.25, 0.75])
        );
        // The children draw after it as in a plain save.
        assert!(matches!(calls[2], Call::Fill(_, [12.0, 12.0, 16.0, 16.0], WHITE)));
        assert_eq!(calls.len(), 3);
    }

    /// A backdrop filter that draws the content through a matrix scaling by two about (5, 5).
    fn magnifier(alpha: u32) -> Vec<Record> {
        vec![
            fill_paint(alpha << 24 | 0xff_ffff),
            record(op::EFFECTS, 0, &[0.0, 0.0, 4.0, 0.0]),
            Record {
                flags: 3,
                ..record(op::EFFECT_ROW, 23, &[])
            },
            record(op::EFFECT_DATA, 0, &[2.0, 0.0, 0.0, 0.0, 0.0, 2.0]),
            record(op::EFFECT_DATA, 0, &[0.0, 0.0, 0.0, 0.0, 2.0, 0.0]),
            record(op::EFFECT_DATA, 0, &[-5.0, -5.0, 0.0, 1.0]),
            record(op::SAVE_BACKDROP, 0, &[]),
        ]
    }

    #[test]
    fn matrix_backdrops_draw_the_content_again_through_the_matrix() {
        let mut records = vec![record(op::RECT, RED, &[0.0, 0.0, 50.0, 50.0])];
        records.extend(magnifier(0xff));
        records.push(record(op::RECT, WHITE, &[12.0, 12.0, 4.0, 4.0]));
        records.push(record(op::RESTORE, 0, &[]));
        let (outcome, calls) = run(&records, &Library::default());
        let outcome = outcome.unwrap();
        // No program runs: the texture of the content is drawn through the matrix.
        assert_eq!((outcome.effects.backdrops, outcome.effects.builtins), (1, 0));
        let Call::Resample(resample) = &calls[1] else {
            panic!("expected a resample, not {:?}", calls[1]);
        };
        // The local matrix under the frame's scale of two: local (5, 5) is pixel (10, 10).
        assert_eq!(resample.matrix.as_coeffs(), [2.0, 0.0, 0.0, 2.0, -10.0, -10.0]);
        assert_eq!(resample.quality, ImageQuality::High);
        assert_eq!(resample.mode, BackdropMode::Mix(1.0));
        assert!(matches!(calls[2], Call::Fill(_, [12.0, 12.0, 16.0, 16.0], WHITE)));
        assert_eq!(calls.len(), 3);

        // A translucent one groups the magnified pixels with the children.
        let mut records = magnifier(0x80);
        records.push(record(op::RECT, WHITE, &[12.0, 12.0, 4.0, 4.0]));
        records.push(record(op::RESTORE, 0, &[]));
        let (outcome, calls) = run(&records, &Library::default());
        assert!(outcome.is_ok());
        assert_eq!(calls[0], Call::Layer(128.0 / 255.0));
        assert!(matches!(calls[1], Call::Resample(_)));
        assert_eq!(calls[3], Call::PopLayer);
    }

    /// A layer drawn back scaled by `scale` about the origin and moved by `by`, in bounds.
    fn matrix_layer(scale: f64, by: f64, bounds: Option<[f64; 4]>) -> Vec<Record> {
        vec![
            fill_paint(0x80ff_ffff),
            record(op::EFFECTS, 0, &[0.0, 0.0, 4.0, 0.0]),
            Record {
                flags: 1,
                ..record(op::EFFECT_ROW, 23, &[])
            },
            record(op::EFFECT_DATA, 0, &[scale, 0.0, 0.0, 0.0, 0.0, scale]),
            record(op::EFFECT_DATA, 0, &[0.0, 0.0, 0.0, 0.0, 1.0, 0.0]),
            record(op::EFFECT_DATA, 0, &[by, by, 0.0, 1.0]),
            Record {
                flags: u32::from(bounds.is_some()),
                ..record(op::SAVE_LAYER, 0, &bounds.unwrap_or_default())
            },
        ]
    }

    #[test]
    fn matrix_layers_draw_what_the_matrix_brings_into_view_then_return_through_it() {
        // Half as large, moved: the 200 by 100 pixels show 400 by 200 of the layer.
        let mut records = vec![record(op::CLIP, 0, &[10.0, 10.0, 50.0, 30.0])];
        records.extend(matrix_layer(0.5, 5.0, None));
        records.push(record(op::RECT, RED, &[0.0, 0.0, 50.0, 50.0]));
        records.push(record(op::RESTORE, 0, &[]));
        records.push(record(op::RECT, WHITE, &[0.0, 0.0, 1.0, 1.0]));
        let (outcome, calls) = run(&records, &Library::default());
        let effects = outcome.unwrap().effects;
        assert_eq!((effects.filtered_layers, effects.builtins), (1, 0));
        // The clip is 20..120 by 20..80 pixels, which the inverse maps to 20..220 by 20..140,
        // and sampling takes two more pixels around.
        assert_eq!(calls[1], Call::Space([18.0, 18.0, 222.0, 142.0]));
        assert_eq!(calls[2], Call::Fill(SCALE, [0.0, 0.0, 50.0, 50.0], RED));
        let Call::PopIsolated(composite) = &calls[3] else {
            panic!("expected the layer to close, not {:?}", calls[3]);
        };
        // The local matrix under the frame's scale of two: local (5, 5) is pixel (10, 10).
        let (matrix, quality) = composite.matrix.unwrap();
        assert_eq!(matrix.as_coeffs(), [0.5, 0.0, 0.0, 0.5, 10.0, 10.0]);
        assert_eq!(quality, ImageQuality::Medium);
        assert_eq!(composite.opacity, 128.0 / 255.0);
        // What follows draws on the target again.
        assert_eq!(calls[4], Call::Fill(SCALE, [0.0, 0.0, 1.0, 1.0], WHITE));

        // Bounds cut the content, at whole pixels, before the matrix.
        let mut records = matrix_layer(1.0, 0.0, Some([10.25, 10.25, 20.0, 20.0]));
        records.push(record(op::RESTORE, 0, &[]));
        let (outcome, calls) = run(&records, &Library::default());
        assert!(outcome.is_ok());
        assert_eq!(calls[0], Call::Space([20.0, 20.0, 61.0, 61.0]));
    }

    #[test]
    fn a_matrix_layer_that_reduces_its_content_far_draws_it_smaller() {
        let mut records = matrix_layer(0.01, 0.0, None);
        records.push(record(op::RECT, RED, &[0.0, 0.0, 9.0, 9.0]));
        records.push(record(op::RESTORE, 0, &[]));
        let (outcome, calls) = run(&records, &Library::default());
        assert!(outcome.is_ok());
        let Call::Space([x0, y0, x1, y1]) = calls[0] else {
            panic!("expected a layer, not {:?}", calls[0]);
        };
        // 20,000 by 10,000 pixels would show.
        assert!(x1 - x0 <= MATRIX_LAYER_SIDE && x1 - x0 > 2000.0 && y1 - y0 > 1000.0);
        let Call::Fill(inner, _, RED) = calls[1] else {
            panic!("expected the content, not {:?}", calls[1]);
        };
        let Call::PopIsolated(composite) = &calls[2] else {
            panic!("expected the layer to close, not {:?}", calls[2]);
        };
        // Together they are the matrix under the frame's scale of two.
        let both = composite.matrix.unwrap().0 * Affine::new(inner);
        for (value, expected) in both.as_coeffs().iter().zip([0.02, 0.0, 0.0, 0.02, 0.0, 0.0]) {
            assert!((value - expected).abs() < 1e-9, "{both:?}");
        }
    }

    #[test]
    fn a_matrix_layer_without_an_inverse_takes_no_drawing() {
        let mut records = matrix_layer(0.0, 5.0, None);
        records.push(record(op::RECT, RED, &[0.0, 0.0, 9.0, 9.0]));
        records.push(record(op::RESTORE, 0, &[]));
        let (outcome, calls) = run(&records, &Library::default());
        assert!(outcome.is_ok());
        assert_eq!(calls[0], Call::Space([0.0; 4]));
        assert!(matches!(calls.last(), Some(Call::PopIsolated(_))));
    }

    fn with_variable_blur() -> Library {
        let mut library = Library::default();
        for (id, floats) in [(effect::VARIABLE_BLUR, 15u32), (effect::RESAMPLE, 11)] {
            library.programs.insert(
                id,
                effect::Program {
                    wgsl: Some(effect::wgsl(true)),
                    std140: 64,
                    spans: Vec::new(),
                    floats: Some((0..floats).map(|slot| slot * 4).collect()),
                },
            );
        }
        library
    }

    #[test]
    fn variable_blurs_run_their_levels_at_the_scale_they_are_drawn() {
        // A vertical ramp of fast adaptive quality from sigma 20 to none.
        let blur = |code: u32| {
            vec![
                fill_paint(WHITE),
                record(op::EFFECTS, 0, &[0.0, 0.0, 1.0, 0.0]),
                Record {
                    flags: 2 * 2 + 1,
                    ..record(op::EFFECT_ROW, 26, &[0.0, 10.0, 100.0, 40.0, 20.0, 0.0])
                },
                record(code, 0, &[]),
                record(op::RESTORE, 0, &[]),
            ]
        };
        let library = with_variable_blur();
        let (outcome, calls) = run(&blur(op::SAVE_BACKDROP), &library);
        let outcome = outcome.unwrap();
        // Two passes of the full-size level, and four of the quarter-size one.
        assert_eq!((outcome.effects.backdrops, outcome.effects.builtins), (1, 6));
        let Call::Backdrop(backdrop) = &calls[0] else {
            panic!("expected a backdrop, not {:?}", calls[0]);
        };
        assert_eq!(backdrop.mode, BackdropMode::Mix(1.0));
        assert_eq!(backdrop.effect.bounds, Some(Rect::new(0.0, 10.0, 100.0, 50.0)));
        assert_eq!(backdrop.effect.padding, 60.0);
        assert_eq!(backdrop.effect.added.len(), 1);
        let Payload::Floats(values) = &backdrop.effect.steps[1].payload else {
            panic!("expected floats");
        };
        // At the frame's scale of two, device sigmas 4 to 8 are local sigmas 2 to 4.
        assert_eq!(values[11..15], [-1.0, 0.0, 2.0, 4.0]);

        // A layer's own filter returns as one texture.
        let (outcome, calls) = run(&blur(op::SAVE_LAYER), &library);
        assert_eq!(outcome.unwrap().effects.builtins, 2);
        let Call::PopIsolated(composite) = &calls[1] else {
            panic!("expected the layer to close, not {:?}", calls[1]);
        };
        assert!(composite.effect.as_ref().unwrap().added.is_empty());

        // Without the SDK's programs the frame fails instead of drawing it unblurred.
        assert_eq!(
            run(&blur(op::SAVE_BACKDROP), &Library::default()).0,
            Err(SceneError::MissingProgram(effect::VARIABLE_BLUR))
        );
    }

    #[test]
    fn blur_mask_styles_keep_the_part_of_the_blur_they_name() {
        let masked = |style: u32, color: u32| {
            vec![
                fill_paint(color),
                record(op::EFFECTS, 0, &[0.0, 0.0, 0.0, 1.0]),
                Record {
                    flags: style,
                    ..record(op::EFFECT_ROW, 30, &[3.0])
                },
                record(op::DRAW_RECT, 0, &[10.0, 10.0, 20.0, 20.0]),
            ]
        };
        let library = Library::default();
        let shape = [10.0, 10.0, 30.0, 30.0];
        // Normal: the blurred rectangle alone.
        let (outcome, calls) = run(&masked(0, 0x80ff_0000), &library);
        assert_eq!(outcome.unwrap().drawn, 1);
        assert_eq!(calls, vec![Call::Blur(SCALE, shape, 0x80ff_0000)]);
        // Solid: the shape over its blur, both opaque, in a group of the color's alpha.
        let (_, calls) = run(&masked(1, 0x80ff_0000), &library);
        assert_eq!(
            calls,
            vec![
                Call::Layer(128.0 / 255.0),
                Call::Blur(SCALE, shape, RED),
                Call::Fill(SCALE, shape, RED),
                Call::PopLayer,
            ]
        );
        // Outer: the shape cut out of its blur.
        let (_, calls) = run(&masked(2, 0x80ff_0000), &library);
        assert_eq!(
            calls,
            vec![
                Call::Layer(1.0),
                Call::Blur(SCALE, shape, 0x80ff_0000),
                Call::Fill(SCALE, shape, RED),
                Call::PopLayer,
            ]
        );
        // Inner: the blur clipped to the shape.
        let (_, calls) = run(&masked(3, 0x80ff_0000), &library);
        assert_eq!(
            calls,
            vec![
                Call::Push(SCALE, shape),
                Call::Blur(SCALE, shape, 0x80ff_0000),
                Call::Pop,
            ]
        );
        // A style composites source-over.
        let mut records = masked(2, RED);
        records[0].flags |= 12 << 6;
        assert_eq!(
            refused(run(&records, &library).0).reasons,
            ["mask filter with a blend mode"]
        );
    }

    #[test]
    fn runtime_shader_paints_fill_with_the_colors_their_program_generates() {
        let mut library = with_program(20);
        let mut generator = library.programs.get(20).unwrap().clone();
        generator.wgsl = Some(effect::wgsl(false));
        library.programs.insert(22, generator);
        let shader_paint = |id: u32| {
            vec![
                fill_paint(0x80ff_ffff),
                record(op::EFFECTS, 0, &[2.0, 0.0, 0.0, 0.0]),
                effect_row(6, &[], id, 2.0),
                record(op::EFFECT_DATA, 0, &[0.25, 0.75]),
                record(op::DRAW_RECT, 0, &[2.0, 3.0, 10.0, 20.0]),
            ]
        };
        let (outcome, calls) = run(&shader_paint(22), &library);
        let outcome = outcome.unwrap();

        assert_eq!(outcome.effects.shader_paints, 1);
        assert_eq!(outcome.effects.counterparts, 1);
        let Call::Generate(generator) = &calls[0] else {
            panic!("expected a generator, not {:?}", calls[0]);
        };
        assert_eq!(generator.program, 22);
        assert_eq!(generator.uniforms, [0.25, 0.75]);
        assert_eq!(generator.bounds, Rect::new(2.0, 3.0, 12.0, 23.0));
        assert_eq!(generator.transform.as_coeffs(), SCALE);
        assert_eq!(calls[1], Call::Draw(SCALE, "texture"));
        // A program that reads an input image cannot generate a paint.
        let (outcome, calls) = run(&shader_paint(20), &library);
        assert_eq!(
            refused(outcome).first_reason,
            "runtime shader program reads an input image"
        );
        assert!(calls.is_empty());
    }

    #[test]
    fn a_frame_naming_an_unregistered_program_fails() {
        let mut records = backdrop(21, 0xff);
        records.push(record(op::RESTORE, 0, &[]));
        let (outcome, _) = run(&records, &with_program(20));
        assert_eq!(outcome, Err(SceneError::MissingProgram(21)));
    }

    #[test]
    fn layers_a_backdrop_reads_are_drawn_apart_and_blurred_layers_by_palettev() {
        let mut records = vec![
            // A blurred layer palettev draws.
            fill_paint(WHITE),
            record(op::EFFECTS, 0, &[0.0, 0.0, 1.0, 0.0]),
            record(op::EFFECT_ROW, 20, &[3.0, 4.0]),
            record(op::SAVE_LAYER, 0, &[]),
            record(op::RECT, RED, &[0.0, 0.0, 4.0, 4.0]),
            record(op::RESTORE, 0, &[]),
            // A translucent layer holding a backdrop.
            fill_paint(0x80ff_ffff),
            record(op::SAVE_LAYER, 0, &[]),
            record(op::RECT, RED, &[0.0, 0.0, 4.0, 4.0]),
        ];
        records.extend(backdrop(20, 0xff));
        records.extend([record(op::RESTORE, 0, &[]), record(op::RESTORE, 0, &[])]);
        let (outcome, calls) = run(&records, &with_program(20));
        let outcome = outcome.unwrap();
        assert_eq!(outcome.effects.palettev_blurs, 1);
        assert_eq!(outcome.effects.isolated_layers, 1);
        assert_eq!(calls[0], Call::FilterLayer(3.0, 4.0, 1.0));
        assert_eq!(calls[2], Call::PopLayer);
        assert_eq!(calls[3], Call::Isolated(None, true));
        assert!(matches!(calls[5], Call::Backdrop(_)));
        let Call::PopIsolated(composite) = &calls[6] else {
            panic!("expected the layer to close, not {:?}", calls[6]);
        };
        assert!(composite.effect.is_none());
        assert!((composite.opacity - 128.0 / 255.0).abs() < 1e-6);
    }

    #[test]
    fn layers_whose_pictures_hold_a_backdrop_are_drawn_apart() {
        let library = {
            let mut library = with_program(20);
            let mut picture = backdrop(20, 0xff);
            picture.push(record(op::RESTORE, 0, &[]));
            library
                .pictures
                .insert(5, 1.0, frame(&picture))
                .unwrap();
            library
        };
        let records = [
            fill_paint(0x80ff_ffff),
            record(op::SAVE_LAYER, 0, &[]),
            picture(5, 1.0),
            record(op::RESTORE, 0, &[]),
        ];
        let (outcome, calls) = run(&records, &library);
        assert!(outcome.is_ok());
        assert_eq!(calls[0], Call::Isolated(None, true));
    }
}
