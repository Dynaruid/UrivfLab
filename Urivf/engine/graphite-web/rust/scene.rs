// SPDX-License-Identifier: BSD-3-Clause
//! Turns frame commands into Skia objects, before anything is drawn.
//!
//! A frame is built whole or refused whole: the error names each command this renderer lacks,
//! why, and the pictures the first sits in, so a frame is never drawn with parts missing. A
//! picture is built once, when a frame first draws it, and its commands are then drawn in
//! their place in every frame that names it.

use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::fmt;
use std::rc::Rc;

use skia_safe::gpu::graphite::Recorder;
use skia_safe::image::RequiredProperties;
use skia_safe::utils::shadow_utils::{self, ShadowFlags};
use skia_safe::{
    ClipOp, Color, Color4f, FilterMode, IRect, Image, Matrix, Paint, Path, Point, Point3, RRect,
    Rect, M44,
};

use crate::effect::{self, Payload, Refusal, SceneEffect};
use crate::paint::{self, PaintError, Sksl, Styled};
use crate::path;
use crate::program::Programs;
use crate::text::Paragraph;
use crate::wire::{op, Command, Frame, Record};

/// Flutter's `saveLayer` depth limit, also `paintFrameLimits.layers`.
const MAX_PICTURE_DEPTH: usize = 32;
/// Stops a picture that draws itself many times from stalling the page.
const MAX_EXPANDED_RECORDS: usize = 1 << 20;
/// Records all registered pictures may hold: `workerResourceBytes` of wire records.
const MAX_PICTURE_RECORDS: usize = 96 * 1024 * 1024 / crate::wire::RECORD_BYTES;

/// Commands a frame needs that this renderer cannot draw.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Unsupported {
    pub count: u32,
    /// One bit for each opcode that was refused.
    ops: u64,
    /// The first refused command, and the pictures it sits in from the outermost.
    first: u32,
    pub pictures: Vec<u32>,
    /// Every distinct reason, in the order first met.
    pub reasons: Vec<Refusal>,
}

impl Unsupported {
    pub fn opcodes(&self) -> impl Iterator<Item = u32> + '_ {
        (0..64).filter(|bit| self.ops >> bit & 1 == 1)
    }

    fn add(&mut self, code: u32, reason: Refusal) {
        if self.count == 0 {
            self.first = code;
        }
        self.count += 1;
        self.ops |= 1 << code;
        if !self.reasons.contains(&reason) {
            self.reasons.push(reason);
        }
    }

    /// Adds what a picture drawn here lacks.
    fn nest(&mut self, picture: u32, inner: Self) {
        if self.count == 0 {
            self.first = inner.first;
            self.pictures = vec![picture];
            self.pictures.extend(inner.pictures);
        }
        self.count += inner.count;
        self.ops |= inner.ops;
        for reason in inner.reasons {
            if !self.reasons.contains(&reason) {
                self.reasons.push(reason);
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum SceneError {
    /// A frame names something this surface does not hold.
    Missing {
        kind: &'static str,
        id: u32,
        generation: f64,
    },
    /// SkSL that does not run as the frame asks.
    Shader(String),
    /// A WGSL program and what a frame gives it do not fit.
    Program(u32, Refusal),
    PictureDepth,
    Expansion,
    Unsupported(Unsupported),
}

impl fmt::Display for SceneError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Missing {
                kind,
                id,
                generation,
            } => write!(f, "{kind} {id} generation {generation} is not registered"),
            Self::Shader(detail) => f.write_str(detail),
            Self::Program(id, detail) => write!(f, "effect program {id}: {detail}"),
            Self::PictureDepth => write!(f, "pictures nest deeper than {MAX_PICTURE_DEPTH}"),
            Self::Expansion => {
                write!(
                    f,
                    "frame expands to more than {MAX_EXPANDED_RECORDS} records"
                )
            }
            Self::Unsupported(unsupported) => {
                write!(
                    f,
                    "{} ({}, opcode {}) is not drawn",
                    op::name(unsupported.first),
                    unsupported.reasons.first().unwrap_or(&""),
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

/// What a frame asks for, counted as the frame is built.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Stats {
    pub drawn: u32,
    pub paragraphs: u32,
    /// Render passes of WGSL.
    pub passes: u32,
    /// Effects over what was drawn, layers with a filter, and layers with an effect.
    pub backdrops: u32,
    pub filtered_layers: u32,
    pub isolated_layers: u32,
    /// Effects given a parameter block, effects of WGSL given floats, and effects of SkSL.
    pub app_programs: u32,
    pub wgsl_effects: u32,
    pub sksl_effects: u32,
    /// Draws painted by a runtime shader.
    pub shader_paints: u32,
}

impl Stats {
    fn add(&mut self, other: &Self) {
        self.drawn += other.drawn;
        self.paragraphs += other.paragraphs;
        self.passes += other.passes;
        self.backdrops += other.backdrops;
        self.filtered_layers += other.filtered_layers;
        self.isolated_layers += other.isolated_layers;
        self.app_programs += other.app_programs;
        self.wgsl_effects += other.wgsl_effects;
        self.sksl_effects += other.sksl_effects;
        self.shader_paints += other.shader_paints;
    }
}

/// A paint that draws, and the WGSL that is its shader if one is.
#[derive(Debug, Clone)]
pub struct Ink {
    pub paint: Paint,
    pub program: Option<(u32, Vec<f32>)>,
}

/// A layer the frame saves.
#[derive(Debug)]
pub struct Layer {
    pub paint: Paint,
    pub bounds: Option<Rect>,
    /// What the layer starts with: the content under it through this filter.
    pub backdrop: Option<skia_safe::ImageFilter>,
    /// An effect over the layer's own content.
    pub effect: Option<SceneEffect>,
    /// For a layer that may be drawn apart: the index of its restore, and whether something in
    /// between reads what was drawn.
    pub end: usize,
    pub reads: bool,
}

#[derive(Debug)]
pub enum Op {
    Clear(Color4f),
    Save,
    Restore,
    Translate(Point),
    Concat(Matrix),
    Concat44(M44),
    ClipRect(Rect, ClipOp, bool),
    ClipRRect(RRect, ClipOp, bool),
    ClipPath(Path, ClipOp, bool),
    Rect(Rect, Ink),
    RRect(RRect, Ink),
    Oval(Rect, Ink),
    Line(Point, Point, Ink),
    Path(Path, Ink),
    Fill(Ink),
    Image {
        image: Image,
        source: Rect,
        target: Rect,
        quality: u32,
        ink: Ink,
    },
    Nine {
        image: Image,
        center: IRect,
        target: Rect,
        filter: FilterMode,
        ink: Ink,
    },
    Paragraph(Rc<Paragraph>, Point),
    Shadow {
        path: Path,
        elevation: f32,
        ambient: Color,
        spot: Color,
        flags: ShadowFlags,
    },
    Picture(Rc<Scene>),
    Layer(Box<Layer>),
    /// An effect over what was drawn, then a save.
    Backdrop(Paint, SceneEffect),
}

/// The commands of a frame or picture, ready to draw.
#[derive(Debug, Default)]
pub struct Scene {
    pub ops: Vec<Op>,
    /// The raster images it draws, and whether with mipmaps.
    pub images: Vec<(Image, bool)>,
    /// An effect in it, or in a picture it draws, reads what was drawn.
    pub reads: bool,
    pub stats: Stats,
    records: usize,
}

impl Scene {
    /// Visits every image the scene and its pictures draw.
    pub fn each_image<E>(
        &self,
        visit: &mut impl FnMut(&Image, bool) -> Result<(), E>,
    ) -> Result<(), E> {
        for (image, mipmapped) in &self.images {
            visit(image, *mipmapped)?;
        }
        for op in &self.ops {
            match op {
                Op::Picture(scene) => scene.each_image(visit)?,
                Op::Paragraph(paragraph, _) => {
                    for (image, mipmapped) in paragraph.images() {
                        visit(image, *mipmapped)?;
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }
}

#[derive(Debug)]
enum Picture {
    Decoded(Frame),
    Built(Rc<Scene>),
}

#[derive(Debug, Clone, PartialEq)]
pub enum PictureError {
    Registered,
    Budget { records: usize },
}

impl fmt::Display for PictureError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Registered => write!(f, "picture identity is already registered"),
            Self::Budget { records } => write!(
                f,
                "registered pictures would hold {records} records, more than {MAX_PICTURE_RECORDS}"
            ),
        }
    }
}

struct PictureEntry {
    generation: f64,
    records: usize,
    picture: RefCell<Picture>,
}

#[derive(Default)]
pub struct Pictures {
    entries: HashMap<u32, PictureEntry>,
    records: usize,
}

impl Pictures {
    /// Keeps a decoded picture. An identity is registered once; a new generation of a resource
    /// gets a new identity.
    pub fn insert(&mut self, id: u32, generation: f64, frame: Frame) -> Result<(), PictureError> {
        if self.entries.contains_key(&id) {
            return Err(PictureError::Registered);
        }
        let records = self.records + frame.records.len();
        if records > MAX_PICTURE_RECORDS {
            return Err(PictureError::Budget { records });
        }
        self.records = records;
        self.entries.insert(
            id,
            PictureEntry {
                generation,
                records: frame.records.len(),
                picture: RefCell::new(Picture::Decoded(frame)),
            },
        );
        Ok(())
    }

    pub fn remove(&mut self, id: u32) -> bool {
        let Some(entry) = self.entries.remove(&id) else {
            return false;
        };
        self.records -= entry.records;
        true
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }
}

/// An image the surface holds: pixels in memory, or a capture's texture.
pub struct Held {
    pub generation: f64,
    pub image: Image,
    /// A capture's copy with mipmaps, made when a frame first samples it so. Those of an image
    /// in memory come with its texture.
    pub mipmapped: OnceCell<Image>,
    pub bytes: usize,
    /// The texture a capture was drawn into, which alone can be read back.
    pub texture: Option<wgpu::Texture>,
}

/// What frames refer to by identity.
#[derive(Default)]
pub struct Library {
    pub pictures: Pictures,
    pub images: HashMap<u32, Held>,
    /// Paragraphs the view laid out, each with the generation frames name it by.
    pub paragraphs: HashMap<u32, (f64, Rc<Paragraph>)>,
    pub programs: Programs,
    pub sksl: Rc<Sksl>,
}

impl Library {
    fn image(
        &self,
        recorder: &Recorder,
        id: u32,
        generation: f64,
        mipmapped: bool,
    ) -> Option<Image> {
        let held = self
            .images
            .get(&id)
            .filter(|held| held.generation == generation)?;
        if !mipmapped || held.texture.is_none() {
            return Some(held.image.clone());
        }
        if held.mipmapped.get().is_none() {
            let copy =
                recorder.texture_from_image(&held.image, RequiredProperties { mipmapped: true })?;
            let _ = held.mipmapped.set(copy);
        }
        held.mipmapped.get().cloned()
    }

    /// The scene of a frame, or everything that keeps it from being drawn.
    pub fn build(&self, frame: &Frame, recorder: &Recorder) -> Result<Scene, SceneError> {
        self.scene(frame, recorder, 0)
    }

    fn picture(
        &self,
        recorder: &Recorder,
        (id, generation): (u32, f64),
        depth: usize,
    ) -> Result<Rc<Scene>, SceneError> {
        if depth >= MAX_PICTURE_DEPTH {
            return Err(SceneError::PictureDepth);
        }
        let entry = self
            .pictures
            .entries
            .get(&id)
            .filter(|entry| entry.generation == generation)
            .ok_or(SceneError::Missing {
                kind: "picture",
                id,
                generation,
            })?;
        let scene = match &*entry.picture.borrow() {
            Picture::Built(scene) => return Ok(scene.clone()),
            Picture::Decoded(frame) => Rc::new(self.scene(frame, recorder, depth + 1)?),
        };
        *entry.picture.borrow_mut() = Picture::Built(scene.clone());
        Ok(scene)
    }

    fn scene(&self, frame: &Frame, recorder: &Recorder, depth: usize) -> Result<Scene, SceneError> {
        let mut builder = Builder {
            library: self,
            recorder,
            scene: Scene {
                ops: Vec::with_capacity(frame.commands.len()),
                records: frame.records.len(),
                ..Scene::default()
            },
            unsupported: Unsupported::default(),
            scopes: Vec::new(),
            depth,
        };
        for command in &frame.commands {
            builder.command(&frame.records, command)?;
        }
        if builder.unsupported.count > 0 {
            return Err(SceneError::Unsupported(builder.unsupported));
        }
        builder.scene.stats.drawn += frame.commands.len() as u32;
        Ok(builder.scene)
    }
}

/// A save that is still open: its layer's place among the operations, and whether something in
/// it reads what was drawn.
struct Scope {
    layer: Option<usize>,
    reads: bool,
}

struct Builder<'a> {
    library: &'a Library,
    recorder: &'a Recorder,
    scene: Scene,
    unsupported: Unsupported,
    scopes: Vec<Scope>,
    depth: usize,
}

fn clip_op(flags: u32) -> ClipOp {
    if flags & 2 != 0 {
        ClipOp::Difference
    } else {
        ClipOp::Intersect
    }
}

fn point(x: f64, y: f64) -> Point {
    Point::new(x as f32, y as f32)
}

impl Builder<'_> {
    fn command(&mut self, records: &[Record], command: &Command) -> Result<(), SceneError> {
        let record = &records[command.head];
        let rows = &records[command.rows()];
        let v = &record.values;
        let anti_alias = record.flags & 1 != 0;
        let made = match record.op {
            op::CLEAR => Op::Clear(Color4f::from(Color::new(record.color))),
            op::SAVE => {
                self.open(None);
                Op::Save
            }
            op::RESTORE => {
                self.close();
                Op::Restore
            }
            op::TRANSFORM => {
                let [a, b, c, d, x, y] = v.map(|value| value as f32);
                if (a, b, c, d) == (1.0, 0.0, 0.0, 1.0) {
                    Op::Translate(Point::new(x, y))
                } else {
                    Op::Concat(Matrix::new_all(a, c, x, b, d, y, 0.0, 0.0, 1.0))
                }
            }
            op::MATRIX_A => {
                let mut values = [0.0; 16];
                let numbers = records[command.head..command.end]
                    .iter()
                    .flat_map(|row| row.values);
                for (slot, value) in values.iter_mut().zip(numbers) {
                    *slot = value as f32;
                }
                Op::Concat44(M44::col_major(&values))
            }
            op::CLIP => Op::ClipRect(path::xywh(v), ClipOp::Intersect, true),
            op::CLIP_RECT => Op::ClipRect(path::xywh(v), clip_op(record.flags), anti_alias),
            op::CLIP_SIMPLE_RRECT | op::CLIP_RRECT => Op::ClipRRect(
                path::rounded(record, rows.first()),
                clip_op(record.flags),
                anti_alias,
            ),
            op::CLIP_PATH => Op::ClipPath(
                path::path(rows, record.color & 1 != 0),
                clip_op(record.flags),
                anti_alias,
            ),
            op::RECT => Op::Rect(path::xywh(v), solid(record.color)),
            op::RRECT => Op::RRect(path::rounded(record, None), solid(record.color)),
            op::DRAW_SHADOW => shadow(record, rows),
            op::PARAGRAPH => {
                let paragraph = self
                    .library
                    .paragraphs
                    .get(&record.id)
                    .filter(|(generation, _)| *generation == record.generation)
                    .ok_or(SceneError::Missing {
                        kind: "paragraph",
                        id: record.id,
                        generation: record.generation,
                    })?;
                if let Some(reason) = paragraph.1.refusal {
                    self.unsupported.add(record.op, reason);
                    return Ok(());
                }
                self.scene.stats.paragraphs += 1;
                Op::Paragraph(paragraph.1.clone(), point(v[0], v[1]))
            }
            op::DRAW_PICTURE => {
                let picture =
                    self.library
                        .picture(self.recorder, (record.id, record.generation), self.depth);
                let scene = match picture {
                    Ok(scene) => scene,
                    Err(SceneError::Unsupported(inner)) => {
                        self.unsupported.nest(record.id, inner);
                        return Ok(());
                    }
                    Err(error) => return Err(error),
                };
                self.scene.records += scene.records;
                if self.scene.records > MAX_EXPANDED_RECORDS {
                    return Err(SceneError::Expansion);
                }
                if scene.reads {
                    self.read();
                }
                self.scene.stats.add(&scene.stats);
                Op::Picture(scene)
            }
            op::IMAGE => {
                let image = self.image(record)?;
                Op::Image {
                    source: Rect::from(image.dimensions()),
                    image,
                    target: path::xywh(v),
                    quality: 0,
                    ink: solid(0xff00_0000),
                }
            }
            _ => match self.painted(records, command)? {
                Some(made) => made,
                None => return Ok(()),
            },
        };
        self.scene.ops.push(made);
        Ok(())
    }

    /// A command with a paint. Nothing when it is refused.
    fn painted(&mut self, records: &[Record], command: &Command) -> Result<Option<Op>, SceneError> {
        let record = &records[command.head];
        let rows = &records[command.rows()];
        let v = &record.values;
        let layer = matches!(record.op, op::SAVE_LAYER | op::SAVE_BACKDROP);
        let Some(styled) = self.styled(records, command, layer)? else {
            // The layer is refused, and its restore still closes a scope.
            if layer {
                self.open(None);
            }
            return Ok(None);
        };
        if layer {
            return Ok(Some(self.layer(record, styled)));
        }
        if styled.program.is_some() {
            self.scene.stats.passes += 1;
            self.scene.stats.shader_paints += 1;
        }
        let Styled {
            mut paint,
            program,
            filter,
            ..
        } = styled;
        paint.set_image_filter(filter);
        let ink = Ink { paint, program };
        Ok(Some(match record.op {
            op::DRAW_RECT => Op::Rect(path::xywh(v), ink),
            op::DRAW_SIMPLE_RRECT | op::DRAW_RRECT => {
                Op::RRect(path::rounded(record, rows.first()), ink)
            }
            op::DRAW_OVAL => Op::Oval(path::xywh(v), ink),
            op::DRAW_LINE => Op::Line(point(v[0], v[1]), point(v[2], v[3]), ink),
            op::DRAW_PATH => Op::Path(path::path(rows, record.color & 1 != 0), ink),
            op::DRAW_PAINT => Op::Fill(ink),
            op::DRAW_IMAGE_RECT => Op::Image {
                image: self.image(record)?,
                source: path::xywh(v),
                target: path::xywh(&rows[0].values),
                quality: record.flags,
                ink,
            },
            op::DRAW_IMAGE_NINE => {
                let [x, y, width, height] = [v[0], v[1], v[2], v[3]].map(|value| value as i32);
                Op::Nine {
                    image: self.image(record)?,
                    center: IRect::from_xywh(x, y, width, height),
                    target: path::xywh(&rows[0].values),
                    filter: if record.flags == 0 {
                        FilterMode::Nearest
                    } else {
                        FilterMode::Linear
                    },
                    ink,
                }
            }
            other => {
                self.unsupported.add(other, "unknown command");
                return Ok(None);
            }
        }))
    }

    /// The Skia paint before a command, checked against everything it names.
    fn styled(
        &mut self,
        records: &[Record],
        command: &Command,
        layer: bool,
    ) -> Result<Option<Styled>, SceneError> {
        let code = records[command.head].op;
        let value = match effect::paint(records, command) {
            Ok(value) => value,
            Err(reason) => {
                self.unsupported.add(code, reason);
                return Ok(None);
            }
        };
        if let Some(effect::Shader::Runtime { .. }) = &value.shader {
            self.scene.stats.shader_paints += 1;
        }
        let (library, recorder) = (self.library, self.recorder);
        let drawn = RefCell::new(Vec::new());
        let images = |id: u32, generation: f64, mipmapped: bool| {
            let image = library.image(recorder, id, generation, mipmapped)?;
            drawn.borrow_mut().push((image.clone(), mipmapped));
            Some(image)
        };
        let styled = match paint::styled(value, &images, &library.sksl) {
            Ok(styled) => styled,
            Err(PaintError::Refused(reason)) => {
                self.unsupported.add(code, reason);
                return Ok(None);
            }
            Err(PaintError::Shader(detail)) => return Err(SceneError::Shader(detail)),
            Err(PaintError::MissingImage { id, generation }) => {
                return Err(SceneError::Missing {
                    kind: "image",
                    id,
                    generation,
                })
            }
        };
        self.scene.images.append(&mut drawn.into_inner());
        if let Some((id, uniforms)) = &styled.program {
            if layer {
                self.unsupported
                    .add(code, "WGSL shader in the paint of a layer");
                return Ok(None);
            }
            if !self.program(code, *id, &Payload::Floats(uniforms.clone()), false)? {
                return Ok(None);
            }
        }
        match &styled.scene {
            None => {}
            // Ganesh draws such a paint without its filter.
            Some(_) if !layer => {
                self.unsupported
                    .add(code, "scene effect on a command that saves no layer");
                return Ok(None);
            }
            Some(SceneEffect::Program {
                program, payload, ..
            }) => {
                if !self.program(code, *program, payload, true)? {
                    return Ok(None);
                }
                self.scene.stats.passes += 2;
                match payload {
                    Payload::Bytes(_) => self.scene.stats.app_programs += 1,
                    Payload::Floats(_) => self.scene.stats.wgsl_effects += 1,
                }
            }
            Some(SceneEffect::Runtime {
                source, uniforms, ..
            }) => {
                let checked = library.sksl.check(source, uniforms.len());
                if let Err(PaintError::Shader(detail)) = checked {
                    return Err(SceneError::Shader(detail));
                }
                self.scene.stats.sksl_effects += 1;
            }
            Some(_) => self.scene.stats.sksl_effects += 1,
        }
        Ok(Some(styled))
    }

    /// Whether WGSL program `id` runs with what the frame gives it.
    fn program(
        &mut self,
        code: u32,
        id: u32,
        payload: &Payload,
        input: bool,
    ) -> Result<bool, SceneError> {
        let program = self.library.programs.get(&id).ok_or(SceneError::Missing {
            kind: "effect program",
            id,
            generation: 0.0,
        })?;
        if program.wgsl.is_none() {
            self.unsupported.add(code, "backdrop effect without WGSL");
            return Ok(false);
        }
        if !input && program.reads_input() {
            self.unsupported
                .add(code, "shader paint of WGSL that reads an input texture");
            return Ok(false);
        }
        program
            .block(payload)
            .map_err(|detail| SceneError::Program(id, detail))?;
        Ok(true)
    }

    fn layer(&mut self, record: &Record, styled: Styled) -> Op {
        let Styled {
            mut paint,
            filter,
            scene,
            ..
        } = styled;
        let stats = &mut self.scene.stats;
        if record.op == op::SAVE_BACKDROP {
            stats.backdrops += 1;
            if let Some(effect) = scene {
                self.read();
                self.open(None);
                return Op::Backdrop(paint, effect);
            }
            // Always a layer of Skia's: an effect inside it finds no content of its own to read.
            self.open(None);
            return Op::Layer(Box::new(Layer {
                paint,
                bounds: None,
                backdrop: filter,
                effect: None,
                end: 0,
                reads: false,
            }));
        }
        if scene.is_some() {
            stats.isolated_layers += 1;
        } else if filter.is_some() {
            stats.filtered_layers += 1;
        }
        paint.set_image_filter(filter);
        self.open(Some(self.scene.ops.len()));
        Op::Layer(Box::new(Layer {
            paint,
            bounds: (record.flags & 1 != 0).then(|| path::xywh(&record.values)),
            backdrop: None,
            effect: scene,
            end: 0,
            reads: false,
        }))
    }

    fn image(&mut self, record: &Record) -> Result<Image, SceneError> {
        // Skia samples no mipmaps through a source rectangle.
        let image = self
            .library
            .image(self.recorder, record.id, record.generation, false)
            .ok_or(SceneError::Missing {
                kind: "image",
                id: record.id,
                generation: record.generation,
            })?;
        self.scene.images.push((image.clone(), false));
        Ok(image)
    }

    /// Something here reads what was drawn.
    fn read(&mut self) {
        self.scene.reads = true;
        if let Some(scope) = self.scopes.last_mut() {
            scope.reads = true;
        }
    }

    fn open(&mut self, layer: Option<usize>) {
        self.scopes.push(Scope {
            layer,
            reads: false,
        });
    }

    fn close(&mut self) {
        let Some(scope) = self.scopes.pop() else {
            return;
        };
        let end = self.scene.ops.len();
        if let Some(Op::Layer(layer)) = scope.layer.and_then(|at| self.scene.ops.get_mut(at)) {
            layer.end = end;
            layer.reads = scope.reads;
        }
        if let Some(parent) = self.scopes.last_mut().filter(|_| scope.reads) {
            parent.reads = true;
        }
    }
}

fn solid(color: u32) -> Ink {
    let mut paint = Paint::default();
    paint.set_anti_alias(true);
    paint.set_color(Color::new(color));
    Ink {
        paint,
        program: None,
    }
}

/// Flutter's shadow (`DlSkCanvasDispatcher::DrawShadow`).
fn shadow(record: &Record, rows: &[Record]) -> Op {
    let [alpha, rgb @ ..] = record.color.to_be_bytes();
    let [elevation, ratio] = [record.values[0], record.values[1]];
    let alpha = |share: f64| (share * f64::from(alpha)).trunc() as u8;
    let color = |alpha: u8| Color::from_argb(alpha, rgb[0], rgb[1], rgb[2]);
    let (ambient, spot) =
        shadow_utils::compute_tonal_colors(color(alpha(f64::from(0.039_f32))), color(alpha(0.25)));
    let mut flags = ShadowFlags::DIRECTIONAL_LIGHT;
    if record.flags & 1 != 0 {
        flags |= ShadowFlags::TRANSPARENT_OCCLUDER;
    }
    Op::Shadow {
        path: path::path(rows, record.flags & 2 != 0),
        elevation: ratio as f32 * elevation as f32,
        ambient,
        spot,
        flags,
    }
}

/// The light of `Op::Shadow`: a direction, and the blur at elevation 1.
pub const LIGHT: (Point3, f32) = (
    Point3 {
        x: 0.0,
        y: -1.0,
        z: 1.0,
    },
    (800.0_f64 / 600.0) as f32,
);
