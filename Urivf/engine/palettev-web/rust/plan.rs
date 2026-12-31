// SPDX-License-Identifier: BSD-3-Clause
//! Splits a frame with effects into the passes a GPU runs in turn.
//!
//! palettev draws a scene into one target and runs no custom shader. A backdrop effect reads what
//! was drawn before it, so the frame is cut there: the scene so far is drawn into a texture,
//! the region the effect reads is copied out of it, the effect's programs run, and the next
//! part of the frame starts by drawing that texture, then the effect's result in place of the
//! content it replaced. A backdrop drawn again through a matrix needs no program: the next
//! part draws the texture of the first through it. A layer whose content an effect filters, or
//! a backdrop inside reads, is drawn into a texture of its own and drawn back where it closes.
//! So is one a matrix draws back, whose texture holds what the matrix brings into view, also
//! from outside the canvas.
//!
//! No pass reads the texture it writes. Textures are named by plan identities; the surface
//! gives each a GPU texture for the frame. Coordinates are target pixels, with y down.
//!
//! Effect textures run bottom-up, as the effect contract has them on both APIs: row 0 is the
//! bottom of the region, `uv` (0, 0) its bottom-left. Textures palettev draws run top-down.
//! Pointwise image filters and coverage composites preserve those top-down rows.

use kurbo::{Affine, Point, Rect};
use peniko::{BlendMode, Compose, Extend, ImageQuality, Mix};

use crate::draws::DrawList;
use crate::effect::{Effect, Payload, Programs};
use crate::geometry::FillRule;
use crate::scene::{
    Backdrop, BackdropMode, Composer, Composite, Generator, ImageInfo, Resample, Shape, Sink,
    SinkBrush, Style,
};
use crate::shadow::{BlurredShape, Shadow};

/// Plan textures take scene texture identities above every image.
pub const PLAN_TEXTURES: u64 = 1 << 48;
/// Bytes of the frame block every program may read at 0/2.
pub const FRAME_BYTES: usize = 32;
/// Stops a frame of many effects from allocating without end.
pub const MAX_PASSES: usize = 4096;

/// A rectangle of whole target pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Area {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
}

/// The pixels the edges of what a backdrop effect of a whole clip reads are moved out to.
const READ_GRID: i32 = 64;

impl Area {
    pub const EMPTY: Self = Self {
        x0: 0,
        y0: 0,
        x1: 0,
        y1: 0,
    };

    pub fn new(x0: i32, y0: i32, x1: i32, y1: i32) -> Self {
        Self { x0, y0, x1, y1 }
    }

    /// The pixels a rectangle touches.
    pub fn around(rect: Rect) -> Self {
        let clamp = |value: f64| value.clamp(-(1 << 24) as f64, (1 << 24) as f64);
        Self {
            x0: clamp(rect.x0.floor()) as i32,
            y0: clamp(rect.y0.floor()) as i32,
            x1: clamp(rect.x1.ceil()) as i32,
            y1: clamp(rect.y1.ceil()) as i32,
        }
    }

    pub fn width(&self) -> u32 {
        (self.x1 - self.x0).max(0) as u32
    }

    pub fn height(&self) -> u32 {
        (self.y1 - self.y0).max(0) as u32
    }

    pub fn is_empty(&self) -> bool {
        self.x1 <= self.x0 || self.y1 <= self.y0
    }

    pub fn intersect(&self, other: Self) -> Self {
        Self {
            x0: self.x0.max(other.x0),
            y0: self.y0.max(other.y0),
            x1: self.x1.min(other.x1),
            y1: self.y1.min(other.y1),
        }
    }

    pub fn overlaps(&self, other: Self) -> bool {
        !self.intersect(other).is_empty()
    }

    /// The area with its edges moved out to multiples of `grid` pixels.
    fn outward(&self, grid: i32) -> Self {
        let up = |edge: i32| -(-edge).div_euclid(grid) * grid;
        Self {
            x0: self.x0.div_euclid(grid) * grid,
            y0: self.y0.div_euclid(grid) * grid,
            x1: up(self.x1),
            y1: up(self.y1),
        }
    }

    /// The smallest area holding both. Neither is empty.
    fn union(&self, other: Self) -> Self {
        Self {
            x0: self.x0.min(other.x0),
            y0: self.y0.min(other.y0),
            x1: self.x1.max(other.x1),
            y1: self.y1.max(other.y1),
        }
    }

    pub fn rect(&self) -> Rect {
        Rect::new(
            f64::from(self.x0),
            f64::from(self.y0),
            f64::from(self.x1),
            f64::from(self.y1),
        )
    }
}

/// One GPU step of a frame.
#[derive(Debug)]
pub enum Pass {
    /// Draws a scene into a plan texture, or into the canvas when `target` is `None`. The
    /// target starts as `clear` (ARGB). `reads` are the plan textures the scene samples.
    Scene {
        scene: DrawList,
        target: Option<u32>,
        clear: u32,
        reads: Vec<u32>,
    },
    /// Copies `area` of a plan texture (in its own pixels) into `input`, bottom-up.
    Capture { source: u32, area: Area, input: u32 },
    /// Top-down inputs. Source and coverage share a crop in destination space.
    Composite {
        destination: u32,
        source: u32,
        coverage: u32,
        output: u32,
        origin: [i32; 2],
        mode: i32,
    },
    /// Runs a program over `input` into `output`. A program without an input generates the
    /// colors of a runtime shader paint.
    Effect {
        program: u32,
        input: Option<u32>,
        output: u32,
        frame: [u8; FRAME_BYTES],
        /// The std140 parameter block; empty when the program reads none.
        parameters: Vec<u8>,
    },
}

impl Pass {
    /// The plan textures the pass reads and the one it writes.
    pub fn textures(&self) -> (Vec<u32>, Option<u32>) {
        match self {
            Self::Scene { target, reads, .. } => (reads.clone(), *target),
            Self::Capture { source, input, .. } => (vec![*source], Some(*input)),
            Self::Composite {
                destination,
                source,
                coverage,
                output,
                ..
            } => (vec![*destination, *source, *coverage], Some(*output)),
            Self::Effect { input, output, .. } => (input.iter().copied().collect(), Some(*output)),
        }
    }
}

/// The passes of a frame and the textures they use.
#[derive(Debug, Default)]
pub struct Plan {
    pub passes: Vec<Pass>,
    /// Each plan texture's width and height.
    pub textures: Vec<(u32, u32)>,
    /// What the frame does with the textures the surface keeps of pictures. `None` for what
    /// is drawn without them: an image, a native foreground.
    pub pictures: Option<crate::pictures::Uses>,
}

impl Plan {
    /// Bytes of texture the layers of a scene take, the most in one scene.
    pub fn layer_bytes(&self) -> f64 {
        self.passes.iter().fold(0.0, |most, pass| match pass {
            Pass::Scene { scene, .. } => most.max(scene.layer_bytes()),
            _ => most,
        })
    }

    /// The index of the last pass that uses each plan texture.
    pub fn last_uses(&self) -> Vec<usize> {
        let mut last = vec![0; self.textures.len()];
        for (index, pass) in self.passes.iter().enumerate() {
            let (reads, write) = pass.textures();
            for texture in reads.into_iter().chain(write) {
                last[texture as usize] = index;
            }
        }
        last
    }
}

#[derive(Debug, Clone)]
struct Clip {
    /// For a difference clip, restore the saved pixels through this coverage mask.
    difference: Option<(u32, u32)>,
    transform: Affine,
    shape: Shape,
    rule: FillRule,
    anti_alias: bool,
    /// The shape is known to be no box (`Sink::push_outline_clip`).
    outline: bool,
    /// The target pixels the clips up to this one leave.
    area: Area,
}

impl Clip {
    /// Opens the clip in `scene`, whose pixels `offset` maps the target's to.
    fn open(&self, scene: &mut DrawList, offset: Affine) {
        let transform = offset * self.transform;
        if self.outline {
            let smooth = self.anti_alias;
            Sink::push_outline_clip(scene, transform, &self.shape, self.rule, smooth);
        } else {
            Sink::push_clip(scene, transform, &self.shape, self.rule, self.anti_alias);
        }
    }
}

/// A backdrop whose result the open part of a target draws, read from the target's base.
#[derive(Debug, Clone, Copy)]
struct Pending {
    write: Area,
}

/// Something drawn apart: the canvas, or an isolated layer.
struct Target {
    /// The target pixels it covers. Nothing is drawn into an empty one.
    area: Area,
    /// The pixels a layer in it may cover: the canvas, or those of the layer a matrix draws
    /// back that it is in.
    space: Area,
    scene: Option<DrawList>,
    clips: Vec<Clip>,
    /// The texture holding what was drawn before the open part, drawn first.
    base: Option<u32>,
    /// The open part has drawn more than its base and the pending backdrops.
    drew: bool,
    /// The pixels those draws may have changed: for each, what the clips open around it
    /// leave. All of the target where a draw's reach is not followed.
    touched: Option<Area>,
    pending: Vec<Pending>,
    /// ARGB the first part starts from.
    clear: u32,
    reads: Vec<u32>,
}

impl Target {
    fn new(area: Area, space: Area) -> Self {
        Self {
            area,
            space,
            scene: (!area.is_empty()).then(|| DrawList::new(area.width(), area.height())),
            clips: Vec::new(),
            base: None,
            drew: false,
            touched: None,
            pending: Vec::new(),
            clear: 0,
            reads: Vec::new(),
        }
    }

    /// Maps target pixels to this target's own pixels.
    fn offset(&self) -> Affine {
        Affine::translate((-f64::from(self.area.x0), -f64::from(self.area.y0)))
    }

    fn clip_area(&self) -> Area {
        self.clips.last().map_or(self.area, |clip| clip.area)
    }

    /// Notes a draw, which the open clips keep to the pixels they leave.
    fn touch(&mut self) {
        self.drew = true;
        let clip = self.clip_area().intersect(self.area);
        if clip.is_empty() {
            return;
        }
        // The smoothed edge of a clip reaches the pixel beside it.
        let reach = Area::new(clip.x0 - 1, clip.y0 - 1, clip.x1 + 1, clip.y1 + 1);
        let reach = reach.intersect(self.area);
        self.touched = Some(self.touched.map_or(reach, |touched| touched.union(reach)));
    }

    /// Notes drawing whose reach is not followed: a group, or what is drawn through a matrix.
    fn touch_all(&mut self) {
        self.drew = true;
        self.touched = Some(self.area);
    }
}

/// Records a frame into passes. The bottom target is the canvas.
pub struct Planner<'a> {
    programs: &'a Programs,
    targets: Vec<Target>,
    plan: Plan,
    overflow: bool,
}

/// The texture a scene draws for a plan texture.
pub fn texture_id(texture: u32) -> u64 {
    PLAN_TEXTURES + u64::from(texture)
}

impl<'a> Planner<'a> {
    pub fn new(width: u32, height: u32, programs: &'a Programs) -> Self {
        let canvas = Area::new(0, 0, width as i32, height as i32);
        Self {
            programs,
            targets: vec![Target::new(canvas, canvas)],
            plan: Plan::default(),
            overflow: false,
        }
    }

    /// The passes, the last of which draws the canvas. `None` when the frame needs more
    /// passes than a frame may have.
    pub fn finish(mut self) -> Option<Plan> {
        while self.targets.len() > 1 {
            // An unbalanced frame: close what is open without drawing it back.
            self.targets.pop();
        }
        let root = self.targets.pop().unwrap();
        self.plan.passes.push(Pass::Scene {
            scene: root.scene.unwrap_or_default(),
            target: None,
            clear: if root.base.is_some() { 0 } else { root.clear },
            reads: root.reads,
        });
        (!self.overflow && self.plan.passes.len() <= MAX_PASSES).then_some(self.plan)
    }

    /// Opens a clip in the open target. `outline` tells that the shape is known to be no box.
    fn clip(
        &mut self,
        transform: Affine,
        shape: &Shape,
        rule: FillRule,
        anti_alias: bool,
        outline: bool,
    ) {
        let target = self.top();
        let offset = target.offset();
        let area = target
            .clip_area()
            .intersect(Area::around(transform.transform_rect_bbox(shape_bounds(shape))));
        let clip = Clip {
            difference: None,
            transform,
            shape: shape.clone(),
            rule,
            anti_alias,
            outline,
            area,
        };
        if let Some(scene) = target.scene.as_mut() {
            clip.open(scene, offset);
        }
        target.clips.push(clip);
    }

    fn top(&mut self) -> &mut Target {
        self.targets.last_mut().unwrap()
    }

    fn texture(&mut self, width: u32, height: u32) -> u32 {
        self.plan.textures.push((width, height));
        (self.plan.textures.len() - 1) as u32
    }

    fn push_pass(&mut self, pass: Pass) {
        if self.plan.passes.len() >= MAX_PASSES {
            self.overflow = true;
            return;
        }
        self.plan.passes.push(pass);
    }

    /// Draws the open part of the top target into a new texture and starts the next part from
    /// it. Returns the texture.
    fn cut(&mut self) -> Option<u32> {
        let texture = self.snapshot()?;
        self.resume(texture);
        Some(texture)
    }

    /// Finish a part without constructing a scene that a composite would immediately replace.
    fn snapshot(&mut self) -> Option<u32> {
        let area = self.top().area;
        if area.is_empty() {
            return None;
        }
        let texture = self.texture(area.width(), area.height());
        let target = self.top();
        let mut scene = target.scene.take().unwrap();
        for _ in target.clips.iter().filter(|clip| clip.difference.is_none()) {
            scene.pop_clip();
        }
        let clear = if target.base.is_some() {
            0
        } else {
            target.clear
        };
        let reads = std::mem::take(&mut target.reads);
        self.push_pass(Pass::Scene {
            scene,
            target: Some(texture),
            clear,
            reads,
        });
        Some(texture)
    }

    fn resume(&mut self, texture: u32) {
        let target = self.top();
        let area = target.area;
        let mut next = DrawList::new(area.width(), area.height());
        // The next part starts as this one ended.
        draw_texture(
            &mut next,
            Affine::IDENTITY,
            &Shape::Rect(Rect::new(0.0, 0.0, area.width().into(), area.height().into())),
            texture,
            Affine::IDENTITY,
            BlendMode::default(),
            1.0,
            ImageQuality::Low,
        );
        let offset = target.offset();
        for clip in target.clips.iter().filter(|clip| clip.difference.is_none()) {
            clip.open(&mut next, offset);
        }
        target.scene = Some(next);
        target.base = Some(texture);
        target.reads = vec![texture];
        target.drew = false;
        target.touched = None;
        target.pending.clear();
    }

    fn scene_texture(&mut self, scene: DrawList, area: Area, reads: Vec<u32>) -> u32 {
        let texture = self.texture(area.width(), area.height());
        self.push_pass(Pass::Scene {
            scene,
            target: Some(texture),
            clear: 0,
            reads,
        });
        texture
    }

    fn composite(
        &mut self,
        destination: u32,
        source: u32,
        coverage: u32,
        origin: [i32; 2],
        mode: i32,
    ) -> u32 {
        let (width, height) = self.plan.textures[destination as usize];
        let output = self.texture(width, height);
        self.push_pass(Pass::Composite {
            destination,
            source,
            coverage,
            output,
            origin,
            mode,
        });
        output
    }

    /// A backdrop must see the original pixels in excluded regions. Resolve a copy
    /// for this read, leaving the open clip's antialiased edge untouched until pop.
    fn clipped_input(&mut self, mut texture: u32) -> u32 {
        let masks: Vec<_> = self
            .top()
            .clips
            .iter()
            .rev()
            .filter_map(|c| c.difference)
            .collect();
        for (saved, mask) in masks {
            texture = self.composite(texture, saved, mask, [0, 0], -1);
        }
        texture
    }

    /// A destructive blend changes the target wherever its shape covers it, also under
    /// transparent ink. Draw the same geometry twice, once with its brush and once opaque, so
    /// transparent ink retains its coverage.
    fn destructive(&mut self, transform: Affine, shape: &Shape, style: &Style) {
        let target = self.top();
        let reach = style
            .stroke
            .as_ref()
            .map_or(0.0, |s| s.width * s.miter_limit.max(2.0));
        let bounds = transform.transform_rect_bbox(shape_bounds(shape).inflate(reach, reach));
        let area = target.clip_area().intersect(Area::around(bounds));
        if area.is_empty() {
            return;
        }
        let origin = [area.x0 - target.area.x0, area.y0 - target.area.y0];
        let offset = Affine::translate((-f64::from(area.x0), -f64::from(area.y0)));
        let mut source = DrawList::new(area.width(), area.height());
        let mut mask = source.clone();
        for clip in target.clips.iter().filter(|c| c.difference.is_none()) {
            for scene in [&mut source, &mut mask] {
                clip.open(scene, offset);
            }
        }
        let mut ink = style.clone();
        ink.blend = BlendMode::default();
        Sink::draw(&mut source, offset * transform, shape, &ink);
        ink.brush = SinkBrush::Solid(0xffff_ffff);
        Sink::draw(&mut mask, offset * transform, shape, &ink);
        for _ in target.clips.iter().filter(|c| c.difference.is_none()) {
            source.pop_clip();
            mask.pop_clip();
        }
        let Some(destination) = self.snapshot() else {
            return;
        };
        let reads = brush_read(style).into_iter().collect();
        let source = self.scene_texture(source, area, reads);
        let coverage = self.scene_texture(mask, area, Vec::new());
        let mode = if style.blend == crate::paint::MODULATE {
            13
        } else {
            style.blend.compose as i32
        };
        let output = self.composite(destination, source, coverage, origin, mode);
        self.resume(output);
    }

    /// Copies `area` of `source` (a texture covering `covers`) out and runs each chain of
    /// `effect` over it. Returns the result texture of each chain and its size.
    fn run_effect(
        &mut self,
        effect: &Effect,
        source: u32,
        covers: Area,
        area: Area,
        transform: Affine,
    ) -> Option<Vec<(u32, u32, u32)>> {
        let (width, height) = (area.width(), area.height());
        let input = self.texture(width, height);
        self.push_pass(Pass::Capture {
            source,
            area: Area::new(
                area.x0 - covers.x0,
                area.y0 - covers.y0,
                area.x1 - covers.x0,
                area.y1 - covers.y0,
            ),
            input,
        });
        let scale = transform.as_coeffs()[0];
        let inverse = transform.inverse();
        let local = inverse * Point::new(area.x0.into(), area.y0.into());
        let mut results = Vec::with_capacity(1 + effect.added.len());
        for chain in effect.chains() {
            let mut current = (input, width, height);
            for step in chain {
                let program = self.programs.get(step.program)?;
                let parameters = program.std140(&step.payload).ok()?;
                let (output_width, output_height) = if step.resolution < 1.0 {
                    (
                        ((f64::from(width) * step.resolution).ceil() as u32).max(1),
                        ((f64::from(height) * step.resolution).ceil() as u32).max(1),
                    )
                } else {
                    (width, height)
                };
                // Pixels of this step's input per local unit.
                let step_scale = scale * f64::from(current.1) / f64::from(width);
                let origin = match step.payload {
                    // As `webGL2Backdrop` gives it: the input's top-left pixel over the scale.
                    Payload::Bytes(_) => (f64::from(area.x0) / scale, f64::from(area.y0) / scale),
                    Payload::Floats(_) => (local.x, local.y),
                };
                let frame = frame_block(
                    [current.1, current.2, output_width, output_height],
                    [origin.0 as f32, origin.1 as f32, step_scale as f32, step.time],
                );
                let output = self.texture(output_width, output_height);
                self.push_pass(Pass::Effect {
                    program: step.program,
                    input: Some(current.0),
                    output,
                    frame,
                    parameters,
                });
                current = (output, output_width, output_height);
            }
            results.push(current);
        }
        Some(results)
    }

    fn capture_backdrop(
        &mut self,
        effect: &Effect,
        transform: Affine,
        mode: BackdropMode,
    ) -> Option<(Area, Area, Vec<(u32, u32, u32)>)> {
        let root = self.targets.len() == 1;
        let target = self.top();
        let clip = target.clip_area();
        // `reach` is what the pixels written come from, and `read` what is copied out.
        let (write, read, reach) = match effect.bounds {
            Some(bounds) => {
                let read = Area::around(
                    transform.transform_rect_bbox(bounds.inflate(effect.padding, effect.padding)),
                );
                (
                    clip.intersect(Area::around(transform.transform_rect_bbox(bounds))),
                    read,
                    read,
                )
            }
            None => {
                let (x, y) = effect.read_padding(transform.as_coeffs()[0]);
                // A pixel of a smaller copy mixes those under it, and one read between two
                // of them mixes both.
                let coarse = effect
                    .chains()
                    .flatten()
                    .map(|step| step.resolution)
                    .filter(|resolution| *resolution < 1.0)
                    .fold(0.0, |most: f64, resolution| most.max(2.0 / resolution));
                // What grows or shrinks from frame to frame reads the same pixels for some
                // frames, so the passes of those frames draw textures of one size.
                (
                    clip,
                    Area::around(clip.rect().inflate(x, y)).outward(READ_GRID),
                    Area::around(clip.rect().inflate(x + coarse, y + coarse)),
                )
            }
        };
        let read = read.intersect(target.area);
        let reach = reach.intersect(read);
        if write.is_empty() || read.is_empty() || target.scene.is_none() {
            return None;
        }
        // Backdrops with nothing drawn between them read the same content, unless one reads
        // what an earlier one wrote. So do two bars of the canvas, each mixed with the content
        // in its own clip: what was drawn since the first is kept to clips this one's read
        // stays out of. Anything harder to bound cuts the frame as before.
        let [a, b, c, d, _, _] = transform.as_coeffs();
        let bounded = root
            && matches!(mode, BackdropMode::Mix(_))
            && (b, c) == (0.0, 0.0)
            && a > 0.0
            && d > 0.0
            && target.clips.iter().all(|clip| clip.difference.is_none());
        let untouched = !target.drew
            || (bounded && target.touched.is_none_or(|touched| !touched.overlaps(reach)));
        let joins = target.base.is_some()
            && untouched
            && !target.pending.is_empty()
            && target
                .pending
                .iter()
                .all(|pending| !pending.write.overlaps(reach));
        let source = if joins { target.base } else { self.cut() };
        let source = self.clipped_input(source?);
        let covers = self.top().area;
        let Some(results) = self.run_effect(effect, source, covers, read, transform) else {
            self.overflow = true;
            return None;
        };
        Some((write, read, results))
    }
}

/// The frame block: input and output sizes, then origin, scale and time.
fn frame_block(sizes: [u32; 4], values: [f32; 4]) -> [u8; FRAME_BYTES] {
    let mut frame = [0u8; FRAME_BYTES];
    for (at, value) in sizes.into_iter().enumerate() {
        frame[at * 4..at * 4 + 4].copy_from_slice(&value.to_le_bytes());
    }
    for (at, value) in values.into_iter().enumerate() {
        frame[16 + at * 4..20 + at * 4].copy_from_slice(&value.to_le_bytes());
    }
    frame
}

/// Fills `shape` with a plan texture. `brush` maps texture pixels to the shape's space.
#[allow(clippy::too_many_arguments)]
fn draw_texture(
    scene: &mut DrawList,
    transform: Affine,
    shape: &Shape,
    texture: u32,
    brush: Affine,
    blend: BlendMode,
    alpha: f32,
    quality: ImageQuality,
) {
    Sink::draw(
        scene,
        transform,
        shape,
        &Style {
            brush: SinkBrush::Texture {
                texture: texture_id(texture),
                region: None,
                extend: (Extend::Pad, Extend::Pad),
                quality,
                alpha,
            },
            brush_transform: brush,
            stroke: None,
            rule: FillRule::NonZero,
            blend,
            anti_alias: true,
        },
    );
}

/// Maps the pixels of a bottom-up effect result of `size` onto `area`.
fn flipped(area: Area, size: (u32, u32)) -> Affine {
    Affine::translate((f64::from(area.x0), f64::from(area.y1)))
        * Affine::scale_non_uniform(
            f64::from(area.width()) / f64::from(size.0),
            -f64::from(area.height()) / f64::from(size.1),
        )
}

fn quality(area: Area, size: (u32, u32)) -> ImageQuality {
    if (area.width(), area.height()) == size {
        ImageQuality::Low
    } else {
        ImageQuality::Medium
    }
}

fn brush_read(style: &Style) -> Option<u32> {
    match style.brush {
        SinkBrush::Texture { texture, .. } if texture >= PLAN_TEXTURES => {
            Some((texture - PLAN_TEXTURES) as u32)
        }
        _ => None,
    }
}

impl Sink for Planner<'_> {
    fn draw(&mut self, transform: Affine, shape: &Shape, style: &Style) {
        if style.blend.is_destructive() {
            self.destructive(transform, shape, style);
            return;
        }
        let target = self.top();
        let offset = target.offset();
        if let Some(scene) = target.scene.as_mut() {
            if let Some(id) = brush_read(style) {
                if !target.reads.contains(&id) {
                    target.reads.push(id);
                }
            }
            Sink::draw(scene, offset * transform, shape, style);
            target.touch();
        }
    }

    fn shadow(&mut self, transform: Affine, shadow: &Shadow) {
        let target = self.top();
        let offset = target.offset();
        if let Some(scene) = target.scene.as_mut() {
            Sink::shadow(scene, offset * transform, shadow);
            target.touch();
        }
    }

    fn blurred(&mut self, transform: Affine, shape: &BlurredShape, blend: BlendMode) {
        let target = self.top();
        let offset = target.offset();
        if let Some(scene) = target.scene.as_mut() {
            Sink::blurred(scene, offset * transform, shape, blend);
            target.touch();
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
        let target = self.top();
        let Some(clip) = target.clips.pop() else {
            return;
        };
        if let Some((saved, mask)) = clip.difference {
            if let Some(current) = self.snapshot() {
                let output = self.composite(current, saved, mask, [0, 0], -1);
                self.resume(output);
            }
        } else if let Some(scene) = target.scene.as_mut() {
            Sink::pop_clip(scene);
        }
    }

    fn push_layer(
        &mut self,
        transform: Affine,
        clip: Option<&Shape>,
        blend: BlendMode,
        opacity: f32,
    ) {
        let target = self.top();
        let offset = target.offset();
        if let Some(scene) = target.scene.as_mut() {
            Sink::push_layer(scene, offset * transform, clip, blend, opacity);
            target.touch_all();
        }
    }

    fn push_blur(&mut self, transform: Affine, deviation: f64) {
        let target = self.top();
        let offset = target.offset();
        if let Some(scene) = target.scene.as_mut() {
            Sink::push_blur(scene, offset * transform, deviation);
            target.touch_all();
        }
    }

    fn push_filter(
        &mut self,
        transform: Affine,
        clip: Option<&Shape>,
        blend: BlendMode,
        opacity: f32,
        sigmas: (f64, f64),
    ) {
        let target = self.top();
        let offset = target.offset();
        if let Some(scene) = target.scene.as_mut() {
            Sink::push_filter(scene, offset * transform, clip, blend, opacity, sigmas);
            target.touch_all();
        }
    }

    fn pop_layer(&mut self) {
        if let Some(scene) = self.top().scene.as_mut() {
            Sink::pop_layer(scene);
        }
    }

    fn picture(&mut self, picture: u32, bounds: Rect) {
        let target = self.top();
        let offset = target.offset();
        if let Some(scene) = target.scene.as_mut() {
            Sink::picture(scene, picture, offset.transform_rect_bbox(bounds));
            target.touch();
        }
    }
}

fn shape_bounds(shape: &Shape) -> Rect {
    match shape {
        Shape::Rect(rect) => *rect,
        Shape::Path(path) => kurbo::Shape::bounding_box(path),
    }
}

impl Composer for Planner<'_> {
    fn glyphs(
        &mut self,
        transform: Affine,
        glyphs: &crate::scene::Glyphs<'_>,
        color: u32,
        stroke: Option<f64>,
    ) -> Result<(), String> {
        let target = self.top();
        let offset = target.offset();
        if let Some(scene) = target.scene.as_mut() {
            let drawn = scene.glyphs(offset * transform, glyphs, color, stroke);
            target.touch();
            return drawn;
        }
        Ok(())
    }

    fn clear_target(&mut self, color: u32) {
        self.targets[0].clear = color;
    }

    fn difference(&mut self, transform: Affine, shape: &Shape, rule: FillRule, anti_alias: bool) {
        let area = self.top().clip_area();
        let difference = self.cut().map(|saved| {
            let target = self.top();
            let full = target.area;
            let mut mask = DrawList::new(full.width(), full.height());
            let mut style = Style::solid(0xffff_ffff);
            style.rule = rule;
            style.anti_alias = anti_alias;
            Sink::draw(&mut mask, target.offset() * transform, shape, &style);
            (saved, self.scene_texture(mask, full, Vec::new()))
        });
        self.top().clips.push(Clip {
            difference,
            transform,
            shape: shape.clone(),
            rule,
            anti_alias,
            outline: false,
            area,
        });
    }

    fn filter_image(
        &mut self,
        image: ImageInfo,
        alpha: f32,
        colors: &crate::effect::ImageColors,
    ) -> u64 {
        let (w, h) = (image.width, image.height);
        let area = Area::new(0, 0, w as i32, h as i32);
        let mut scene = DrawList::new(w, h);
        let mut style = Style::solid(0);
        style.brush = SinkBrush::Texture {
            texture: image.texture,
            region: None,
            extend: (Extend::Pad, Extend::Pad),
            quality: ImageQuality::Low,
            alpha,
        };
        Sink::draw(
            &mut scene,
            Affine::IDENTITY,
            &Shape::Rect(area.rect()),
            &style,
        );
        if let Some((color, blend)) = colors.tint {
            let mut tint = Style::solid(color);
            tint.blend = blend;
            Sink::draw(
                &mut scene,
                Affine::IDENTITY,
                &Shape::Rect(area.rect()),
                &tint,
            );
        }
        let mut input = self.scene_texture(scene, area, Vec::new());
        // Pointwise filters preserve the top-down rows, including nine-patch regions.
        for step in &colors.effect.steps {
            let Some(parameters) = self
                .programs
                .get(step.program)
                .and_then(|p| p.std140(&step.payload).ok())
            else {
                self.overflow = true;
                return image.texture;
            };
            let output = self.texture(w, h);
            self.push_pass(Pass::Effect {
                program: step.program,
                input: Some(input),
                output,
                frame: frame_block([w, h, w, h], [0., 0., 1., 0.]),
                parameters,
            });
            input = output;
        }
        texture_id(input)
    }

    fn backdrop(&mut self, backdrop: Backdrop) {
        let capture = self.capture_backdrop(&backdrop.effect, backdrop.transform, backdrop.mode);
        // Even a fully clipped backdrop needs a matching group for restore.
        backdrop.open_group(self);
        let Some((write, read, results)) = capture else {
            return;
        };
        let target = self.top();
        let offset = target.offset();
        let scene = target.scene.as_mut().unwrap();
        let shape = Shape::Rect(write.rect());
        let BackdropMode::Mix(opacity) = backdrop.mode else {
            // The group starts from the result. Added chains hold the rest of its sum.
            for (index, &(output, width, height)) in results.iter().enumerate() {
                let blend = if index == 0 {
                    BlendMode::default()
                } else {
                    BlendMode::new(Mix::Normal, Compose::Plus)
                };
                draw_texture(
                    scene,
                    offset,
                    &shape,
                    output,
                    flipped(read, (width, height)),
                    blend,
                    1.0,
                    quality(read, (width, height)),
                );
                target.reads.push(output);
            }
            target.touch_all();
            return;
        };
        // The result replaces the content within the clip and the effect's bounds, mixed with
        // it by the paint's alpha: take that share of the content out, then add the result's.
        Sink::draw(
            scene,
            offset,
            &shape,
            &Style {
                brush: SinkBrush::Solid(((opacity.clamp(0.0, 1.0) * 255.0).round() as u32) << 24),
                brush_transform: Affine::IDENTITY,
                stroke: None,
                rule: FillRule::NonZero,
                blend: BlendMode::new(Mix::Normal, Compose::DestOut),
                anti_alias: true,
            },
        );
        for (output, width, height) in results {
            draw_texture(
                scene,
                offset,
                &shape,
                output,
                flipped(read, (width, height)),
                BlendMode::new(Mix::Normal, Compose::Plus),
                opacity,
                quality(read, (width, height)),
            );
            target.reads.push(output);
        }
        target.pending.push(Pending { write });
    }

    fn resample(&mut self, resample: Resample) {
        let Resample {
            matrix,
            quality,
            mode,
        } = resample;
        let target = self.top();
        let covers = target.area;
        // The content pixels the clip shows through the matrix.
        let read = Area::around(
            matrix
                .inverse()
                .transform_rect_bbox(target.clip_area().rect())
                .inflate(1.0, 1.0),
        )
        .intersect(covers);
        let shows = matrix.determinant() != 0.0
            && !target.clip_area().is_empty()
            && !read.is_empty()
            && target.scene.is_some();
        // Right after a cut the open part holds its base and nothing else.
        let source = if !shows {
            None
        } else if target.base.is_some() && !target.drew && target.pending.is_empty() {
            target.base
        } else {
            self.cut()
        };
        let source = source.map(|id| self.clipped_input(id));
        // Even a backdrop that shows nothing needs a matching group for restore.
        mode.open_group(Affine::IDENTITY, self);
        let Some(source) = source else {
            return;
        };
        // A group takes the opacity when it closes.
        let alpha = match mode {
            BackdropMode::Mix(opacity) => opacity,
            _ => 1.0,
        };
        let target = self.top();
        let offset = target.offset();
        let Some(scene) = target.scene.as_mut() else {
            return;
        };
        // Skia composites the transformed content over what is there: outside it, and where
        // it is clear, the content stays. Inside a group it is the first thing drawn.
        draw_texture(
            scene,
            offset * matrix * Affine::translate((f64::from(covers.x0), f64::from(covers.y0))),
            &Shape::Rect(Rect::new(0.0, 0.0, covers.width().into(), covers.height().into())),
            source,
            Affine::IDENTITY,
            BlendMode::default(),
            alpha,
            quality,
        );
        if !target.reads.contains(&source) {
            target.reads.push(source);
        }
        target.touch_all();
    }

    fn push_isolated(&mut self, region: Option<Rect>, clip_padding: Option<(f64, f64)>) {
        let space = self.top().space;
        let mut area = region.map_or(space, Area::around);
        if let Some((x, y)) = clip_padding {
            let clip = self.top().clip_area();
            area = if clip.is_empty() {
                Area::EMPTY
            } else {
                area.intersect(Area::around(clip.rect().inflate(x, y)))
            };
        }
        let area = area.intersect(space);
        let area = if area.is_empty() { Area::EMPTY } else { area };
        self.targets.push(Target::new(area, space));
    }

    fn push_space(&mut self, region: Rect) {
        let area = Area::around(region);
        let area = if area.is_empty() { Area::EMPTY } else { area };
        self.targets.push(Target::new(area, area));
    }

    fn pop_isolated(&mut self, composite: Composite) {
        if self.targets.len() < 2 {
            return;
        }
        let area = self.top().area;
        let layer = self.snapshot();
        let target = self.targets.pop().unwrap();
        drop(target);
        let Some(layer) = layer else {
            return;
        };
        let (texture, brush_area, size) = match &composite.effect {
            Some(effect) => {
                // A layer is composited as one texture: its effect has one chain.
                let result = self
                    .run_effect(effect, layer, area, area, composite.transform)
                    .and_then(|results| results.first().copied());
                let Some((output, width, height)) = result else {
                    self.overflow = true;
                    return;
                };
                (output, area, Some((width, height)))
            }
            None => (layer, area, None),
        };
        let device = match size {
            Some(size) => flipped(brush_area, size),
            None => Affine::translate((f64::from(area.x0), f64::from(area.y0))),
        };
        let whole = Shape::Rect(Rect::new(0.0, 0.0, area.width().into(), area.height().into()));
        let (matrix, quality) = composite.matrix.unwrap_or_else(|| {
            let quality = size.map_or(ImageQuality::Low, |size| quality(brush_area, size));
            (Affine::IDENTITY, quality)
        });
        let (transform, shape, brush_transform) = match composite.bounds {
            _ if composite.matrix.is_some() => (matrix * device, whole, Affine::IDENTITY),
            Some(bounds) if composite.transform.determinant() != 0.0 => (
                composite.transform,
                Shape::Rect(bounds),
                composite.transform.inverse() * device,
            ),
            _ => (Affine::IDENTITY, Shape::Rect(area.rect()), device),
        };
        let style = Style {
            brush: SinkBrush::Texture {
                texture: texture_id(texture),
                region: None,
                extend: (Extend::Pad, Extend::Pad),
                quality,
                alpha: composite.opacity,
            },
            brush_transform,
            blend: composite.blend,
            stroke: None,
            rule: FillRule::NonZero,
            anti_alias: true,
        };
        self.draw(transform, &shape, &style);
        // A layer drawn apart comes back through its own bounds and effect.
        if self.top().drew {
            self.top().touch_all();
        }
    }

    fn generate(&mut self, generator: Generator) -> Option<(u64, Affine)> {
        let Generator {
            program,
            uniforms,
            transform,
            bounds,
        } = generator;
        let target = self.top();
        target.scene.as_ref()?;
        let area = target
            .clip_area()
            .intersect(target.area)
            .intersect(Area::around(transform.transform_rect_bbox(bounds)));
        if area.is_empty() {
            return None;
        }
        let Some(parameters) = self
            .programs
            .get(program)
            .and_then(|code| code.std140(&Payload::Floats(uniforms)).ok())
        else {
            self.overflow = true;
            return None;
        };
        // The pass reads nothing the frame drew, so it runs before the part that draws it.
        // Rasterize the visible region on the shader's local axes. The draw maps
        // that texture back with the original affine, so its inverse selects
        // local shader coordinates even when the device axes have rotated.
        let [a, b, c, d, _, _] = transform.as_coeffs();
        let (area, local, scale, device) = if a > 0.0 && a == d && b == 0.0 && c == 0.0 {
            (
                area,
                transform.inverse() * Point::new(area.x0.into(), area.y0.into()),
                a,
                Affine::IDENTITY,
            )
        } else {
            let scale = transform.spectral_norm();
            let visible = transform
                .inverse()
                .transform_rect_bbox(area.rect())
                .intersect(bounds);
            let origin = Point::new(visible.x0, visible.y0);
            let area = Area::around(Rect::new(
                0.,
                0.,
                visible.width() * scale,
                visible.height() * scale,
            ));
            let device =
                transform * Affine::translate(origin.to_vec2()) * Affine::scale(1.0 / scale);
            (area, origin, scale, device)
        };
        if area.is_empty() {
            return None;
        }
        let size = (area.width(), area.height());
        let frame = frame_block(
            [0, 0, size.0, size.1],
            [local.x as f32, local.y as f32, scale as f32, 0.0],
        );
        let output = self.texture(size.0, size.1);
        self.push_pass(Pass::Effect {
            program,
            input: None,
            output,
            frame,
            parameters,
        });
        self.top().reads.push(output);
        Some((texture_id(output), device * flipped(area, size)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::effect::{wgsl, Program, Step, BOUNDED_BLUR};

    fn programs() -> Programs {
        let mut programs = Programs::default();
        programs.insert(
            BOUNDED_BLUR,
            Program {
                wgsl: Some(wgsl(true)),
                std140: 16,
                spans: Vec::new(),
                floats: Some(vec![0, 4, 8, 12]),
            },
        );
        programs.insert(
            40,
            Program {
                wgsl: Some(wgsl(true)),
                std140: 4,
                spans: Vec::new(),
                floats: None,
            },
        );
        programs.insert(
            41,
            Program {
                wgsl: Some(wgsl(false)),
                std140: 16,
                spans: Vec::new(),
                floats: Some(vec![0, 4]),
            },
        );
        programs
    }

    #[test]
    fn a_plan_counts_the_layers_of_its_largest_scene() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        let square = Shape::Rect(Rect::new(4., 7., 10., 9.));
        planner.push_layer(Affine::IDENTITY, None, BlendMode::default(), 0.5);
        for _ in 0..2 {
            planner.draw(Affine::IDENTITY, &square, &Style::solid(0xff00_0000));
        }
        planner.pop_layer();
        assert_eq!(planner.finish().unwrap().layer_bytes(), 64.0 * 64.0 * 5.0);
    }

    #[test]
    fn transparent_copy_keeps_a_separate_coverage_and_crops_both_inputs() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        let mut style = Style::solid(0);
        style.blend = BlendMode::new(Mix::Normal, Compose::Copy);
        planner.draw(
            Affine::scale(2.0),
            &Shape::Rect(Rect::new(4., 7., 10., 9.)),
            &style,
        );
        let plan = planner.finish().unwrap();
        assert_eq!(plan.textures, [(100, 80), (12, 4), (12, 4), (100, 80)]);
        assert!(matches!(
            &plan.passes[3],
            Pass::Composite {
                origin: [8, 14],
                mode: 1,
                ..
            }
        ));
        assert_eq!(plan.passes[3].textures(), (vec![0, 1, 2], Some(3)));
        assert_eq!(plan.last_uses(), [3, 3, 3, 4]);
    }

    #[test]
    fn rotated_generator_maps_the_bottom_up_texture_back_to_local_axes() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        let transform = Affine::new([0., 2., -2., 0., 50., 10.]);
        let (_, device) = planner
            .generate(Generator {
                program: 41,
                uniforms: vec![1., 2.],
                transform,
                bounds: Rect::new(2., 4., 14., 11.),
            })
            .unwrap();
        let local = transform.inverse() * device;
        assert_eq!(local * Point::new(0., 14.), Point::new(2., 4.));
        assert_eq!(local * Point::new(24., 0.), Point::new(14., 11.));
        let plan = planner.finish().unwrap();
        assert_eq!(plan.textures, [(24, 14)]);
        let Pass::Effect { frame, .. } = &plan.passes[0] else {
            panic!()
        };
        assert_eq!(frame[16..20], 2f32.to_le_bytes());
        assert_eq!(frame[20..24], 4f32.to_le_bytes());
        assert_eq!(frame[24..28], 2f32.to_le_bytes());
    }

    #[test]
    fn runtime_shader_paints_generate_their_colors_before_the_part_that_draws_them() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        let transform = Affine::translate((10.0, 4.0)) * Affine::scale(2.0);
        let clip = Shape::Rect(Rect::new(0.0, 0.0, 60.0, 80.0));
        Sink::push_clip(&mut planner, Affine::IDENTITY, &clip, FillRule::NonZero, true);
        let (texture, device) = planner
            .generate(Generator {
                program: 41,
                uniforms: vec![1.0, 2.0],
                transform,
                bounds: Rect::new(0.0, 0.0, 40.0, 10.0),
            })
            .unwrap();
        assert_eq!(texture, texture_id(0));
        // The texture runs bottom-up over x 10..60 (clipped) and y 4..24.
        assert_eq!(device * Point::new(0.0, 0.0), Point::new(10.0, 24.0));
        assert_eq!(device * Point::new(50.0, 20.0), Point::new(60.0, 4.0));
        assert!(planner
            .generate(Generator {
                program: 41,
                uniforms: vec![1.0, 2.0],
                transform,
                bounds: Rect::new(30.0, 0.0, 40.0, 10.0),
            })
            .is_none());
        Sink::pop_clip(&mut planner);
        let plan = planner.finish().unwrap();
        assert_eq!(kinds(&plan), ["effect 41 - -> 0", "scene None [0]"]);
        assert_eq!(plan.textures, [(50, 20)]);
        let Pass::Effect { frame, parameters, .. } = &plan.passes[0] else {
            unreachable!();
        };
        // No input; the origin is the local point at the output's top-left, then the scale.
        assert_eq!(frame[0..8], [0; 8]);
        assert_eq!(frame[8..12], 50u32.to_le_bytes());
        assert_eq!(frame[16..20], 0.0f32.to_le_bytes());
        assert_eq!(frame[24..28], 2.0f32.to_le_bytes());
        assert_eq!(parameters[4..8], 2.0f32.to_le_bytes());
    }

    fn effect(bounds: Rect, padding: f64) -> Effect {
        Effect {
            steps: vec![Step {
                program: BOUNDED_BLUR,
                payload: Payload::Floats(vec![1.0, 2.0, 3.0, 4.0]),
                time: 0.5,
                resolution: 1.0,
            }],
            added: Vec::new(),
            bounds: Some(bounds),
            padding,
        }
    }

    fn solid(planner: &mut Planner<'_>, rect: Rect) {
        Sink::draw(planner, Affine::IDENTITY, &Shape::Rect(rect), &Style::solid(0xff00ff00));
    }

    fn kinds(plan: &Plan) -> Vec<String> {
        plan.passes
            .iter()
            .map(|pass| match pass {
                Pass::Scene { target, reads, .. } => format!("scene {target:?} {reads:?}"),
                Pass::Capture { source, area, input } => format!(
                    "capture {source} {},{},{},{} -> {input}",
                    area.x0, area.y0, area.x1, area.y1
                ),
                Pass::Composite { mode, .. } => format!("composite {mode}"),
                Pass::Effect {
                    program,
                    input,
                    output,
                    ..
                } => {
                    let input = input.map_or("-".to_string(), |input| input.to_string());
                    format!("effect {program} {input} -> {output}")
                }
            })
            .collect()
    }

    #[test]
    fn a_frame_without_effects_is_one_canvas_scene() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        planner.clear_target(0xff112233);
        solid(&mut planner, Rect::new(0.0, 0.0, 10.0, 10.0));
        let plan = planner.finish().unwrap();
        assert_eq!(kinds(&plan), ["scene None []"]);
        assert!(matches!(plan.passes[0], Pass::Scene { clear: 0xff112233, .. }));
    }

    #[test]
    fn a_backdrop_cuts_the_frame_and_reads_its_region_bottom_up() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        planner.clear_target(0xff112233);
        solid(&mut planner, Rect::new(0.0, 0.0, 50.0, 50.0));
        planner.backdrop(Backdrop {
            effect: effect(Rect::new(10.0, 10.0, 20.0, 20.0), 2.0),
            transform: Affine::scale(2.0),
            mode: BackdropMode::Mix(1.0),
        });
        solid(&mut planner, Rect::new(0.0, 0.0, 5.0, 5.0));
        let plan = planner.finish().unwrap();
        assert_eq!(
            kinds(&plan),
            [
                "scene Some(0) []",
                "capture 0 16,16,44,44 -> 1",
                "effect 1 1 -> 2",
                "scene None [0, 2]",
            ]
        );
        // The first part keeps the frame's clear; the canvas starts from it.
        assert!(matches!(plan.passes[0], Pass::Scene { clear: 0xff112233, .. }));
        assert!(matches!(plan.passes[3], Pass::Scene { clear: 0, .. }));
        let Pass::Effect { frame, parameters, .. } = &plan.passes[2] else {
            unreachable!()
        };
        let word = |at: usize| u32::from_le_bytes(frame[at..at + 4].try_into().unwrap());
        let float = |at: usize| f32::from_le_bytes(frame[at..at + 4].try_into().unwrap());
        assert_eq!([word(0), word(4), word(8), word(12)], [28, 28, 28, 28]);
        // A float effect's origin is the local point at the input's top-left.
        assert_eq!([float(16), float(20), float(24), float(28)], [8.0, 8.0, 2.0, 0.5]);
        assert_eq!(parameters.len(), 16);
        assert_eq!(plan.textures, [(100, 80), (28, 28), (28, 28)]);
        assert_eq!(plan.last_uses(), [3, 2, 3]);
    }

    #[test]
    fn a_backdrop_of_a_whole_clip_reads_out_to_a_grid_that_frames_share() {
        let read = |clip: Rect| {
            let programs = programs();
            let mut planner = Planner::new(1000, 800, &programs);
            solid(&mut planner, Rect::new(0.0, 0.0, 50.0, 50.0));
            planner.push_clip(Affine::IDENTITY, &Shape::Rect(clip), FillRule::NonZero, false);
            let mut whole = effect(Rect::ZERO, 10.0);
            whole.bounds = None;
            planner.backdrop(Backdrop {
                effect: whole,
                transform: Affine::IDENTITY,
                mode: BackdropMode::Mix(1.0),
            });
            planner.pop_layer();
            planner.pop_clip();
            kinds(&planner.finish().unwrap())[1].clone()
        };
        // A clip that grows by a few pixels reads the same pixels, to the edge of the target.
        assert_eq!(read(Rect::new(300.0, 200.0, 500.0, 420.0)), "capture 0 256,128,512,448 -> 1");
        assert_eq!(read(Rect::new(296.0, 195.0, 502.0, 425.0)), "capture 0 256,128,512,448 -> 1");
        assert_eq!(read(Rect::new(10.0, 700.0, 990.0, 790.0)), "capture 0 0,640,1000,800 -> 1");
    }

    #[test]
    fn byte_effects_get_the_ganesh_origin() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        let mut effect = effect(Rect::new(10.0, 10.0, 20.0, 20.0), 0.0);
        effect.steps[0] = Step {
            program: 40,
            payload: Payload::Bytes(vec![0; 4]),
            time: 0.0,
            resolution: 1.0,
        };
        planner.backdrop(Backdrop {
            effect,
            transform: Affine::translate((4.0, 0.0)) * Affine::scale(2.0),
            mode: BackdropMode::Mix(1.0),
        });
        let plan = planner.finish().unwrap();
        let Pass::Effect { frame, .. } = &plan.passes[2] else {
            unreachable!()
        };
        let float = |at: usize| f32::from_le_bytes(frame[at..at + 4].try_into().unwrap());
        assert_eq!([float(16), float(20)], [12.0, 10.0]);
    }

    #[test]
    fn backdrops_with_nothing_between_share_a_part_unless_one_reads_the_other() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        for x in [0.0, 50.0] {
            planner.backdrop(Backdrop {
                effect: effect(Rect::new(x, 0.0, x + 20.0, 20.0), 4.0),
                transform: Affine::IDENTITY,
                mode: BackdropMode::Mix(1.0),
            });
        }
        // Next to the second: reads what it wrote.
        planner.backdrop(Backdrop {
            effect: effect(Rect::new(72.0, 0.0, 90.0, 20.0), 4.0),
            transform: Affine::IDENTITY,
            mode: BackdropMode::Mix(0.5),
        });
        let plan = planner.finish().unwrap();
        assert_eq!(
            kinds(&plan),
            [
                "scene Some(0) []",
                "capture 0 0,0,24,24 -> 1",
                "effect 1 1 -> 2",
                "capture 0 46,0,74,24 -> 3",
                "effect 1 3 -> 4",
                "scene Some(5) [0, 2, 4]",
                "capture 5 68,0,94,24 -> 6",
                "effect 1 6 -> 7",
                "scene None [5, 7]",
            ]
        );
    }

    /// A bar over all the canvas's width: a clip, a backdrop blur mixed in by `opacity`, and
    /// the bar's own color and title drawn over it inside the clip.
    fn bar(planner: &mut Planner<'_>, rows: (f64, f64), padding: f64, opacity: f32) {
        let clip = Rect::new(0.0, rows.0, 100.0, rows.1);
        Sink::push_clip(planner, Affine::IDENTITY, &Shape::Rect(clip), FillRule::NonZero, true);
        let step = || Step {
            program: BOUNDED_BLUR,
            payload: Payload::Floats(vec![1.0, 2.0, 3.0, 4.0]),
            time: 0.0,
            resolution: 1.0,
        };
        planner.backdrop(Backdrop {
            effect: Effect {
                steps: vec![step(), step()],
                added: Vec::new(),
                bounds: Some(clip),
                padding,
            },
            transform: Affine::IDENTITY,
            mode: BackdropMode::Mix(opacity),
        });
        solid(planner, clip);
        // A title, kept to a clip of its own inside the bar's.
        let title = Rect::new(40.0, rows.0 + 2.0, 60.0, rows.1 - 2.0);
        Sink::push_clip(planner, Affine::IDENTITY, &Shape::Rect(title), FillRule::NonZero, true);
        solid(planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        Sink::pop_clip(planner);
        Sink::pop_clip(planner);
    }

    /// The scene passes of a frame with a bar at its top and one at its bottom, `between`
    /// drawn after the first.
    fn bars(padding: f64, between: impl FnOnce(&mut Planner<'_>)) -> (usize, Plan) {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        bar(&mut planner, (0.0, 10.0), padding, 1.0);
        between(&mut planner);
        bar(&mut planner, (70.0, 80.0), padding, 0.5);
        let plan = planner.finish().unwrap();
        let scenes = plan
            .passes
            .iter()
            .filter(|pass| matches!(pass, Pass::Scene { .. }))
            .count();
        (scenes, plan)
    }

    #[test]
    fn bars_apart_read_one_part_though_each_draws_in_its_own_clip() {
        let (scenes, plan) = bars(4.0, |_| {});
        assert_eq!(scenes, 2);
        assert_eq!(
            kinds(&plan),
            [
                "scene Some(0) []",
                "capture 0 0,0,100,14 -> 1",
                "effect 1 1 -> 2",
                "effect 1 2 -> 3",
                "capture 0 0,66,100,80 -> 4",
                "effect 1 4 -> 5",
                "effect 1 5 -> 6",
                "scene None [0, 3, 6]",
            ]
        );
        // The part both read, and both results, last until the canvas is drawn.
        assert_eq!(plan.last_uses(), [7, 2, 3, 7, 5, 6, 7]);
        // The canvas draws the first bar's result and what lies over it, then the second's.
        let Pass::Scene { scene, .. } = &plan.passes[7] else {
            unreachable!()
        };
        let drawn: Vec<_> = scene
            .steps()
            .iter()
            .map(|step| match step {
                crate::draws::Step::Draw(draw) => match &draw.ink {
                    crate::draws::Ink::Texture { texture, .. } => (texture - PLAN_TEXTURES) as i32,
                    _ => -1,
                },
                _ => -2,
            })
            .collect();
        assert_eq!(drawn, [0, -1, 3, -1, -1, -1, 6, -1, -1]);
    }

    #[test]
    fn a_bar_cuts_the_frame_again_when_its_read_meets_what_was_drawn() {
        // The second bar reads up to the row below the first's clip, which a smoothed edge of
        // that clip may reach, and then what the first wrote.
        assert_eq!(bars(59.0, |_| {}).0, 2);
        assert_eq!(bars(60.0, |_| {}).0, 3);
        assert_eq!(bars(61.0, |_| {}).0, 3);
        // A draw between the bars, in the rows the second reads and above them.
        let (scenes, plan) = bars(4.0, |planner| solid(planner, Rect::new(0.0, 60.0, 5.0, 75.0)));
        assert_eq!(scenes, 3);
        assert_eq!(plan.passes.len(), 9);
        assert_eq!(
            bars(4.0, |planner| {
                let rows = Rect::new(0.0, 20.0, 100.0, 60.0);
                Sink::push_clip(planner, Affine::IDENTITY, &Shape::Rect(rows), FillRule::NonZero, true);
                solid(planner, Rect::new(0.0, 0.0, 100.0, 80.0));
                Sink::pop_clip(planner);
            })
            .0,
            2
        );
        // The clip of a path counts by the pixels its bounds touch.
        let between = |bottom: f64| {
            bars(4.0, move |planner| {
                let circle = kurbo::Shape::to_path(&kurbo::Circle::new((50.0, bottom - 10.0), 10.0), 0.1);
                Sink::push_clip(planner, Affine::IDENTITY, &Shape::Path(circle), FillRule::NonZero, true);
                solid(planner, Rect::new(0.0, 0.0, 100.0, 80.0));
                Sink::pop_clip(planner);
            })
            .0
        };
        assert_eq!([between(65.0), between(65.5)], [2, 3]);
    }

    #[test]
    fn bars_of_whole_clips_share_a_part_by_what_they_come_from_not_what_they_copy() {
        // The second bar copies rows 0 to 64 out, and comes from those `padding` around it.
        let scenes = |rows: (f64, f64), resolution: f64| {
            let programs = programs();
            let mut planner = Planner::new(100, 80, &programs);
            solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
            for rows in [(0.0, 10.0), rows] {
                let clip = Rect::new(0.0, rows.0, 100.0, rows.1);
                Sink::push_clip(&mut planner, Affine::IDENTITY, &Shape::Rect(clip), FillRule::NonZero, true);
                let mut whole = effect(Rect::ZERO, 4.0);
                whole.bounds = None;
                whole.steps[0].resolution = resolution;
                planner.backdrop(Backdrop {
                    effect: whole,
                    transform: Affine::IDENTITY,
                    mode: BackdropMode::Mix(1.0),
                });
                solid(&mut planner, clip);
                Sink::pop_clip(&mut planner);
            }
            let plan = planner.finish().unwrap();
            let captures: Vec<_> = kinds(&plan)
                .into_iter()
                .filter(|kind| kind.starts_with("capture"))
                .collect();
            let scenes = plan
                .passes
                .iter()
                .filter(|pass| matches!(pass, Pass::Scene { .. }))
                .count();
            (scenes, captures)
        };
        let (shared, captures) = scenes((30.0, 40.0), 1.0);
        assert_eq!(shared, 2);
        assert_eq!(captures, ["capture 0 0,0,100,64 -> 1", "capture 0 0,0,100,64 -> 3"]);
        // Two pixels of a quarter-size copy further: rows 8 to 42 meet what the first wrote.
        assert_eq!(scenes((20.0, 30.0), 1.0).0, 2);
        assert_eq!(scenes((20.0, 30.0), 0.25).0, 3);
    }

    #[test]
    fn groups_and_what_a_clip_does_not_bound_keep_bars_from_sharing() {
        // A group, even an empty one.
        let group = |planner: &mut Planner<'_>| {
            let rows = Rect::new(0.0, 20.0, 100.0, 60.0);
            Sink::push_clip(planner, Affine::IDENTITY, &Shape::Rect(rows), FillRule::NonZero, true);
            planner.push_layer(Affine::IDENTITY, None, BlendMode::default(), 0.5);
            planner.pop_layer();
            Sink::pop_clip(planner);
        };
        assert_eq!(bars(4.0, group).0, 3);
        let blur = |planner: &mut Planner<'_>| {
            planner.push_blur(Affine::IDENTITY, 2.0);
            planner.pop_layer();
        };
        assert_eq!(bars(4.0, blur).0, 3);
        // A layer drawn apart and brought back.
        let apart = |planner: &mut Planner<'_>| {
            planner.push_isolated(Some(Rect::new(0.0, 20.0, 20.0, 40.0)), None);
            solid(planner, Rect::new(0.0, 20.0, 20.0, 40.0));
            planner.pop_isolated(Composite {
                effect: None,
                matrix: None,
                transform: Affine::IDENTITY,
                opacity: 1.0,
                blend: BlendMode::default(),
                bounds: Some(Rect::new(0.0, 20.0, 20.0, 40.0)),
            });
        };
        assert_eq!(bars(4.0, apart).0, 4);
        // The content through a matrix.
        let lens = |planner: &mut Planner<'_>| {
            let rows = Rect::new(0.0, 20.0, 100.0, 60.0);
            Sink::push_clip(planner, Affine::IDENTITY, &Shape::Rect(rows), FillRule::NonZero, true);
            resample(planner, BackdropMode::Mix(1.0));
            Sink::pop_clip(planner);
        };
        assert_eq!(bars(4.0, lens).0, 4);
        // A destructive draw ends the part the first bar read. The second reads one that
        // holds the draw.
        let copy = |planner: &mut Planner<'_>| {
            let mut style = Style::solid(0);
            style.blend = BlendMode::new(Mix::Normal, Compose::Copy);
            planner.draw(Affine::IDENTITY, &Shape::Rect(Rect::new(0.0, 30.0, 9.0, 40.0)), &style);
        };
        let (_, plan) = bars(4.0, copy);
        let kinds = kinds(&plan);
        assert_eq!(kinds[7], "composite 1");
        assert_eq!(kinds[8..10], ["scene Some(8) [7]", "capture 8 0,66,100,80 -> 9"]);
    }

    #[test]
    fn only_bars_mixed_into_the_canvas_upright_share_a_part() {
        let programs = programs();
        let scenes = |plan: &Plan| {
            plan.passes
                .iter()
                .filter(|pass| matches!(pass, Pass::Scene { .. }))
                .count()
        };
        let backdrop = |rows: (f64, f64), transform: Affine, mode: BackdropMode| Backdrop {
            effect: effect(Rect::new(0.0, rows.0, 100.0, rows.1), 4.0),
            transform,
            mode,
        };
        // A bar moved and scaled into rows 51 to 61 shares. One turned upside down into rows
        // 40 to 60 does not.
        for (transform, shared) in [
            (Affine::translate((0.0, 1.0)) * Affine::scale_non_uniform(1.0, 0.5), 2),
            (Affine::translate((0.0, 160.0)) * Affine::scale_non_uniform(1.0, -1.0), 3),
        ] {
            let mut planner = Planner::new(100, 80, &programs);
            solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
            bar(&mut planner, (0.0, 10.0), 4.0, 1.0);
            planner.backdrop(backdrop((100.0, 120.0), transform, BackdropMode::Mix(1.0)));
            assert_eq!(scenes(&planner.finish().unwrap()), shared);
        }
        // A backdrop that opens a group does not, nor does the one after it.
        let mut planner = Planner::new(100, 80, &programs);
        solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        bar(&mut planner, (0.0, 10.0), 4.0, 1.0);
        let layer = BackdropMode::Layer(0.5, BlendMode::default());
        planner.backdrop(backdrop((30.0, 40.0), Affine::IDENTITY, layer));
        planner.pop_layer();
        planner.backdrop(backdrop((60.0, 70.0), Affine::IDENTITY, BackdropMode::Mix(1.0)));
        assert_eq!(scenes(&planner.finish().unwrap()), 4);
        // Inside a difference clip the content read is put together for each read.
        let mut planner = Planner::new(100, 80, &programs);
        solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        let hole = Shape::Rect(Rect::new(40.0, 30.0, 60.0, 50.0));
        planner.difference(Affine::IDENTITY, &hole, FillRule::NonZero, true);
        let before = planner.plan.passes.len();
        bar(&mut planner, (0.0, 10.0), 4.0, 1.0);
        bar(&mut planner, (70.0, 80.0), 4.0, 1.0);
        let passes = &planner.plan.passes[before..];
        assert_eq!(passes.iter().filter(|pass| matches!(pass, Pass::Scene { .. })).count(), 2);
        Sink::pop_clip(&mut planner);
        // Nor do the bars of a layer drawn apart.
        let mut planner = Planner::new(100, 80, &programs);
        planner.push_isolated(None, None);
        solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        bar(&mut planner, (0.0, 10.0), 4.0, 1.0);
        bar(&mut planner, (70.0, 80.0), 4.0, 1.0);
        assert_eq!(planner.plan.passes.len(), 8);
        assert!(matches!(planner.plan.passes[4], Pass::Scene { .. }));
    }

    #[test]
    fn chains_run_at_their_own_sizes_and_their_results_are_added() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        let step = |resolution: f64| Step {
            program: BOUNDED_BLUR,
            payload: Payload::Floats(vec![1.0, 2.0, 3.0, 4.0]),
            time: 0.0,
            resolution,
        };
        planner.backdrop(Backdrop {
            effect: Effect {
                steps: vec![step(1.0)],
                added: vec![vec![step(0.25), step(0.25), step(1.0)]],
                bounds: Some(Rect::new(10.0, 10.0, 50.0, 31.0)),
                padding: 0.0,
            },
            transform: Affine::IDENTITY,
            mode: BackdropMode::Mix(1.0),
        });
        let plan = planner.finish().unwrap();
        // One capture feeds both chains, and the next part draws both results.
        assert_eq!(
            kinds(&plan),
            [
                "scene Some(0) []",
                "capture 0 10,10,50,31 -> 1",
                "effect 1 1 -> 2",
                "effect 1 1 -> 3",
                "effect 1 3 -> 4",
                "effect 1 4 -> 5",
                "scene None [0, 2, 5]",
            ]
        );
        // A quarter of 40 by 21 pixels, rounded up, and back to the captured size.
        assert_eq!(plan.textures[3..], [(10, 6), (10, 6), (40, 21)]);
        let scale = |pass: usize| {
            let Pass::Effect { frame, .. } = &plan.passes[pass] else {
                unreachable!()
            };
            f32::from_le_bytes(frame[24..28].try_into().unwrap())
        };
        // Each step learns how many of its input's pixels a local unit holds.
        assert_eq!([scale(3), scale(4), scale(5)], [1.0, 0.25, 0.25]);
    }

    fn resample(planner: &mut Planner<'_>, mode: BackdropMode) {
        planner.resample(Resample {
            matrix: Affine::translate((-20.0, -20.0)) * Affine::scale(2.0),
            quality: ImageQuality::Medium,
            mode,
        });
    }

    #[test]
    fn a_matrix_backdrop_draws_the_first_part_again_without_a_program() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        let clip = Shape::Rect(Rect::new(10.0, 10.0, 60.0, 40.0));
        Sink::push_clip(&mut planner, Affine::IDENTITY, &clip, FillRule::NonZero, true);
        resample(&mut planner, BackdropMode::Mix(1.0));
        // Nothing was drawn since: a second one reads the same part.
        resample(&mut planner, BackdropMode::Mix(1.0));
        Sink::pop_clip(&mut planner);
        let plan = planner.finish().unwrap();
        assert_eq!(kinds(&plan), ["scene Some(0) []", "scene Some(1) [0]", "scene None [1]"]);

        // A group a backdrop inside reads is drawn apart, from the part under it.
        let mut planner = Planner::new(100, 80, &programs);
        solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        Sink::push_clip(&mut planner, Affine::IDENTITY, &clip, FillRule::NonZero, true);
        resample(&mut planner, BackdropMode::Isolated);
        planner.pop_isolated(Composite {
            effect: None,
            matrix: None,
            transform: Affine::IDENTITY,
            opacity: 0.5,
            blend: BlendMode::default(),
            bounds: None,
        });
        Sink::pop_clip(&mut planner);
        let plan = planner.finish().unwrap();
        assert_eq!(kinds(&plan), ["scene Some(0) []", "scene Some(1) [0]", "scene None [0, 1]"]);
        assert_eq!(plan.textures, [(100, 80), (50, 30)]);

        // A matrix that shows none of the content draws nothing.
        let mut planner = Planner::new(100, 80, &programs);
        solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        planner.resample(Resample {
            matrix: Affine::scale(0.0),
            quality: ImageQuality::Medium,
            mode: BackdropMode::Mix(1.0),
        });
        assert_eq!(kinds(&planner.finish().unwrap()), ["scene None []"]);
    }

    #[test]
    fn clips_carry_over_a_cut_and_limit_the_backdrop() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        Sink::push_clip(
            &mut planner,
            Affine::IDENTITY,
            &Shape::Rect(Rect::new(0.0, 0.0, 15.0, 15.0)),
            FillRule::NonZero,
            true,
        );
        solid(&mut planner, Rect::new(0.0, 0.0, 50.0, 50.0));
        planner.backdrop(Backdrop {
            effect: effect(Rect::new(10.0, 10.0, 20.0, 20.0), 1.0),
            transform: Affine::IDENTITY,
            mode: BackdropMode::Mix(1.0),
        });
        // Outside the clip: nothing to write, so nothing runs.
        planner.backdrop(Backdrop {
            effect: effect(Rect::new(30.0, 30.0, 40.0, 40.0), 1.0),
            transform: Affine::IDENTITY,
            mode: BackdropMode::Mix(1.0),
        });
        Sink::pop_clip(&mut planner);
        let plan = planner.finish().unwrap();
        assert_eq!(
            kinds(&plan),
            [
                "scene Some(0) []",
                "capture 0 9,9,21,21 -> 1",
                "effect 1 1 -> 2",
                "scene None [0, 2]",
            ]
        );
    }

    #[test]
    fn isolated_layers_draw_apart_and_return_through_their_effect() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        // A layer a backdrop inside reads: drawn apart over the clip.
        Sink::push_clip(
            &mut planner,
            Affine::IDENTITY,
            &Shape::Rect(Rect::new(10.0, 10.0, 60.0, 40.0)),
            FillRule::NonZero,
            true,
        );
        planner.push_isolated(None, Some((0.0, 0.0)));
        solid(&mut planner, Rect::new(0.0, 0.0, 30.0, 30.0));
        planner.backdrop(Backdrop {
            effect: effect(Rect::new(10.0, 10.0, 20.0, 20.0), 0.0),
            transform: Affine::IDENTITY,
            mode: BackdropMode::Mix(1.0),
        });
        planner.pop_isolated(Composite {
            effect: None,
            matrix: None,
            transform: Affine::IDENTITY,
            opacity: 0.5,
            blend: BlendMode::default(),
            bounds: None,
        });
        Sink::pop_clip(&mut planner);
        // A filtered layer over its bounds and padding.
        planner.push_isolated(Some(Rect::new(0.0, 50.0, 20.0, 70.0)), None);
        solid(&mut planner, Rect::new(0.0, 50.0, 20.0, 70.0));
        planner.pop_isolated(Composite {
            effect: Some(effect(Rect::new(2.0, 52.0, 18.0, 68.0), 2.0)),
            matrix: None,
            transform: Affine::IDENTITY,
            opacity: 1.0,
            blend: BlendMode::default(),
            bounds: Some(Rect::new(2.0, 52.0, 18.0, 68.0)),
        });
        let plan = planner.finish().unwrap();
        assert_eq!(
            kinds(&plan),
            [
                "scene Some(0) []",
                "capture 0 0,0,10,10 -> 1",
                "effect 1 1 -> 2",
                "scene Some(3) [0, 2]",
                "scene Some(4) []",
                "capture 4 0,0,20,20 -> 5",
                "effect 1 5 -> 6",
                "scene None [3, 6]",
            ]
        );
        assert_eq!(plan.textures[0], (50, 30));
        assert_eq!(plan.textures[4], (20, 20));
    }

    fn drawn_back(matrix: Affine) -> Composite {
        Composite {
            effect: None,
            matrix: Some((matrix, ImageQuality::Medium)),
            transform: Affine::IDENTITY,
            opacity: 0.5,
            blend: BlendMode::default(),
            bounds: None,
        }
    }

    #[test]
    fn a_layer_drawn_back_through_a_matrix_holds_what_lies_outside_the_canvas() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        solid(&mut planner, Rect::new(0.0, 0.0, 100.0, 80.0));
        let clip = Shape::Rect(Rect::new(10.0, 10.0, 60.0, 40.0));
        Sink::push_clip(&mut planner, Affine::IDENTITY, &clip, FillRule::NonZero, true);
        // Half as large around the middle: the canvas shows twice as much of the layer.
        planner.push_space(Rect::new(-50.0, -40.0, 150.0, 120.0));
        solid(&mut planner, Rect::new(-50.0, -40.0, 150.0, 120.0));
        // A layer in it that a backdrop reads covers those pixels too, not the canvas.
        planner.push_isolated(None, Some((0.0, 0.0)));
        solid(&mut planner, Rect::new(-40.0, -30.0, 0.0, 0.0));
        planner.pop_isolated(Composite {
            matrix: None,
            ..drawn_back(Affine::IDENTITY)
        });
        planner.pop_isolated(drawn_back(
            Affine::translate((25.0, 20.0)) * Affine::scale(0.5),
        ));
        Sink::pop_clip(&mut planner);
        let plan = planner.finish().unwrap();
        assert_eq!(
            kinds(&plan),
            ["scene Some(0) []", "scene Some(1) [0]", "scene None [1]"]
        );
        assert_eq!(plan.textures, [(200, 160), (200, 160)]);
        let Pass::Scene { scene, .. } = plan.passes.last().unwrap() else {
            unreachable!()
        };
        let Some(crate::draws::Step::Draw(draw)) = scene.steps().last() else {
            panic!("expected the layer last, not {:?}", scene.steps());
        };
        // The texture starts at (-50, -40) of the layer, which the matrix puts at (0, 0).
        assert_eq!(draw.transform.as_coeffs(), [0.5, 0.0, 0.0, 0.5, 0.0, 0.0]);
        assert_eq!(draw.alpha, 0.5);
        assert!(draw.scissor.is_some());
    }

    #[test]
    fn a_layer_a_matrix_shows_nothing_of_takes_no_pass() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        planner.push_space(Rect::ZERO);
        solid(&mut planner, Rect::new(0.0, 0.0, 30.0, 30.0));
        planner.pop_isolated(drawn_back(Affine::scale(0.0)));
        assert_eq!(kinds(&planner.finish().unwrap()), ["scene None []"]);
    }

    #[test]
    fn empty_layers_draw_nothing() {
        let programs = programs();
        let mut planner = Planner::new(100, 80, &programs);
        Sink::push_clip(
            &mut planner,
            Affine::IDENTITY,
            &Shape::Rect(Rect::new(200.0, 0.0, 300.0, 10.0)),
            FillRule::NonZero,
            true,
        );
        planner.push_isolated(None, Some((0.0, 0.0)));
        solid(&mut planner, Rect::new(0.0, 0.0, 30.0, 30.0));
        planner.pop_isolated(Composite {
            effect: None,
            matrix: None,
            transform: Affine::IDENTITY,
            opacity: 1.0,
            blend: BlendMode::default(),
            bounds: None,
        });
        Sink::pop_clip(&mut planner);
        let plan = planner.finish().unwrap();
        assert_eq!(kinds(&plan), ["scene None []"]);
    }
}
