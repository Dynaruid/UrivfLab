// SPDX-License-Identifier: BSD-3-Clause
//! Draws scenes, and the effects that read what a scene has drawn so far.
//!
//! Skia records a scene in its order. An effect of SkSL samples a copy of the target taken in
//! the same recording. An effect of WGSL needs the pixels in the texture: what was recorded is
//! submitted, the effect runs in passes on the same queue, and the recording goes on with the
//! result as an image. Both follow the Ganesh renderer (`engine/skia-web/src/replay.ts` and
//! `scene-effects.ts`).

use skia_safe::canvas::{SaveLayerRec, SrcRectConstraint};
use skia_safe::gpu::graphite::surfaces;
use skia_safe::gpu::Mipmapped;
use skia_safe::utils::shadow_utils;
use skia_safe::{
    BlendMode, Canvas, FilterMode, IRect, Image, Matrix, Paint, Point, Point3, Rect, Shader,
    TileMode,
};

use crate::effect::{Bounds, Payload, SceneEffect};
use crate::gpu::{Gpu, GpuError, Target};
use crate::paint::{self, PaintError, Sksl};
use crate::passes::Inputs;
use crate::program::{frame_block, Programs};
use crate::scene::{Ink, Layer, Op, Scene, LIGHT};
use crate::variable_blur;

/// Mixes a backdrop's result with the content it covers, by the paint's opacity.
const BACKDROP_MIX: &str = include_str!("../../skia-web/assets/shaders/backdrop_mix.sksl");
const BOUNDED_BLUR: &str = include_str!("../../../assets/shaders/bounded_blur.sksl");
/// Sides a pass may have beyond the target, on the axes of an effect's own space.
const MAX_SIDE: f64 = 8192.0;

impl From<PaintError> for GpuError {
    fn from(error: PaintError) -> Self {
        Self::Submission(match error {
            PaintError::Refused(reason) => reason.into(),
            PaintError::Shader(detail) => detail,
            PaintError::MissingImage { id, .. } => format!("image {id} is gone"),
        })
    }
}

/// Whole pixels, as left, top, right and bottom.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Area {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl Area {
    /// The pixels `matrix` maps the bounds to, `padding` local units wider on each side.
    fn of(matrix: &Matrix, bounds: Bounds, padding: f32) -> Self {
        let edge = |from: f32, length: f32| {
            let (from, padding) = (f64::from(from), f64::from(padding));
            (from - padding, from + f64::from(length) + padding)
        };
        let ((x0, x1), (y0, y1)) = (edge(bounds.x, bounds.width), edge(bounds.y, bounds.height));
        let corners = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)].map(|(x, y)| map(matrix, x, y));
        let xs = corners.map(|corner| corner.0);
        let ys = corners.map(|corner| corner.1);
        let least = |values: [f64; 4]| values.into_iter().fold(f64::INFINITY, f64::min);
        let most = |values: [f64; 4]| values.into_iter().fold(f64::NEG_INFINITY, f64::max);
        Self {
            left: least(xs).floor() as i32,
            top: least(ys).floor() as i32,
            right: most(xs).ceil() as i32,
            bottom: most(ys).ceil() as i32,
        }
    }

    fn intersect(self, other: Self) -> Self {
        Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        }
    }

    fn is_empty(self) -> bool {
        self.left >= self.right || self.top >= self.bottom
    }

    fn width(self) -> u32 {
        (self.right - self.left) as u32
    }

    fn height(self) -> u32 {
        (self.bottom - self.top) as u32
    }

    fn rect(self) -> IRect {
        IRect::new(self.left, self.top, self.right, self.bottom)
    }
}

impl From<IRect> for Area {
    fn from(rect: IRect) -> Self {
        Self {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
        }
    }
}

/// Where a point falls, in the precision an extent is rounded from.
fn map(matrix: &Matrix, x: f64, y: f64) -> (f64, f64) {
    let mut m = [0.0; 9];
    matrix.get_9(&mut m);
    let row = |at: usize| f64::from(m[at]) * x + f64::from(m[at + 1]) * y + f64::from(m[at + 2]);
    let w = row(6);
    (row(0) / w, row(3) / w)
}

fn translate(x: i32, y: i32) -> Matrix {
    Matrix::translate((x as f32, y as f32))
}

/// An image shader that places its pixels by `local`.
fn sample(
    image: &Image,
    tile: TileMode,
    filter: FilterMode,
    local: &Matrix,
) -> Result<Shader, GpuError> {
    image
        .to_shader((tile, tile), filter, local)
        .ok_or(GpuError::Allocation("a shader of a drawing"))
}

/// The commands of `scene` from `start` to `end`.
#[derive(Clone, Copy)]
struct Span<'a> {
    scene: &'a Scene,
    start: usize,
    end: usize,
}

pub struct Painter<'a> {
    pub gpu: &'a mut Gpu,
    pub programs: &'a Programs,
    pub sksl: &'a Sksl,
}

impl Painter<'_> {
    /// Draws a scene on the target, whose canvas already has the scene's transform and clip.
    pub fn draw(&mut self, target: &Target, scene: &Scene) -> Result<(), GpuError> {
        self.range(target, whole(scene), 0)
    }

    fn range(
        &mut self,
        target: &Target,
        Span { scene, start, end }: Span<'_>,
        depth: u32,
    ) -> Result<(), GpuError> {
        let mut surface = target.surface.clone();
        let canvas = surface.canvas();
        let saved = canvas.save();
        let drawn = self.ops(target, canvas, scene, start, end, depth);
        canvas.restore_to_count(saved);
        drawn
    }

    /// `depth` counts the layers of Skia's own that are open: a layer drawn apart starts again.
    fn ops(
        &mut self,
        target: &Target,
        canvas: &Canvas,
        scene: &Scene,
        start: usize,
        end: usize,
        mut depth: u32,
    ) -> Result<(), GpuError> {
        let mut saves = Vec::new();
        let mut index = start;
        while index < end {
            let op = &scene.ops[index];
            index += 1;
            match op {
                Op::Clear(color) => {
                    canvas.clear(*color);
                }
                Op::Save => {
                    canvas.save();
                    saves.push(false);
                }
                Op::Restore => {
                    canvas.restore();
                    if saves.pop() == Some(true) {
                        depth -= 1;
                    }
                }
                Op::Translate(by) => {
                    canvas.translate(*by);
                }
                Op::Concat(matrix) => {
                    canvas.concat(matrix);
                }
                Op::Concat44(matrix) => {
                    canvas.concat_44(matrix);
                }
                Op::ClipRect(rect, op, anti_alias) => {
                    canvas.clip_rect(rect, *op, *anti_alias);
                }
                Op::ClipRRect(rrect, op, anti_alias) => {
                    canvas.clip_rrect(rrect, *op, *anti_alias);
                }
                Op::ClipPath(path, op, anti_alias) => {
                    canvas.clip_path(path, *op, *anti_alias);
                }
                Op::Rect(rect, ink) => self.inked(target, canvas, ink, |canvas, paint| {
                    canvas.draw_rect(rect, paint);
                })?,
                Op::RRect(rrect, ink) => self.inked(target, canvas, ink, |canvas, paint| {
                    canvas.draw_rrect(rrect, paint);
                })?,
                Op::Oval(rect, ink) => self.inked(target, canvas, ink, |canvas, paint| {
                    canvas.draw_oval(rect, paint);
                })?,
                Op::Line(from, to, ink) => self.inked(target, canvas, ink, |canvas, paint| {
                    canvas.draw_line(*from, *to, paint);
                })?,
                Op::Path(path, ink) => self.inked(target, canvas, ink, |canvas, paint| {
                    canvas.draw_path(path, paint);
                })?,
                Op::Fill(ink) => self.inked(target, canvas, ink, |canvas, paint| {
                    canvas.draw_paint(paint);
                })?,
                Op::Image {
                    image,
                    source,
                    target: rect,
                    quality,
                    ink,
                } => {
                    canvas.draw_image_rect_with_sampling_options(
                        image,
                        // What CanvasKit asks for: texels beside the part blend into its edges.
                        Some((source, SrcRectConstraint::Fast)),
                        rect,
                        paint::sampling(*quality),
                        &ink.paint,
                    );
                }
                Op::Nine {
                    image,
                    center,
                    target: rect,
                    filter,
                    ink,
                } => {
                    canvas.draw_image_nine(image, center, rect, *filter, Some(&ink.paint));
                }
                Op::Paragraph(paragraph, at) => paragraph.paint(canvas, *at),
                Op::Shadow {
                    path,
                    elevation,
                    ambient,
                    spot,
                    flags,
                } => shadow_utils::draw_shadow(
                    canvas,
                    &crate::path::flat(path, &canvas.local_to_device_as_3x3()),
                    Point3::new(0.0, 0.0, *elevation),
                    LIGHT.0,
                    LIGHT.1,
                    *ambient,
                    *spot,
                    *flags,
                ),
                Op::Picture(picture) => self.range(target, whole(picture), depth)?,
                Op::Backdrop(paint, effect) => {
                    if depth == 0 {
                        self.effect(target, canvas, paint, effect, None)?;
                        canvas.save();
                        saves.push(false);
                    } else {
                        // Ganesh leaves such a layer without the effect too.
                        canvas.save_layer(&SaveLayerRec::default().paint(paint));
                        saves.push(true);
                        depth += 1;
                    }
                }
                Op::Layer(layer) => {
                    let inner = Span {
                        scene,
                        start: index,
                        end: layer.end,
                    };
                    if self.layer(target, canvas, layer, inner, depth)? {
                        // Past the layer's restore.
                        index = layer.end + 1;
                        continue;
                    }
                    let mut rec = SaveLayerRec::default().paint(&layer.paint);
                    if let Some(bounds) = &layer.bounds {
                        rec = rec.bounds(bounds);
                    }
                    if let Some(backdrop) = &layer.backdrop {
                        rec = rec.backdrop(backdrop).backdrop_tile_mode(TileMode::Clamp);
                    }
                    canvas.save_layer(&rec);
                    saves.push(true);
                    depth += 1;
                }
            }
        }
        Ok(())
    }

    /// Draws with a paint, whose WGSL shader first runs over the pixels the clip leaves.
    fn inked(
        &mut self,
        target: &Target,
        canvas: &Canvas,
        ink: &Ink,
        draw: impl FnOnce(&Canvas, &Paint),
    ) -> Result<(), GpuError> {
        let Some((id, uniforms)) = &ink.program else {
            draw(canvas, &ink.paint);
            return Ok(());
        };
        if let Some(shader) = self.generate(target, canvas, *id, uniforms)? {
            let mut paint = ink.paint.clone();
            paint.set_shader(shader);
            draw(canvas, &paint);
        }
        Ok(())
    }

    /// Runs a paint shader of WGSL into a texture over the pixels the clip leaves, and samples
    /// it. Nothing when no pixel shows.
    fn generate(
        &mut self,
        target: &Target,
        canvas: &Canvas,
        id: u32,
        uniforms: &[f32],
    ) -> Result<Option<Shader>, GpuError> {
        let matrix = canvas.local_to_device_as_3x3();
        let (Some(inverse), Some(clip)) = (matrix.invert(), canvas.device_clip_bounds()) else {
            return Ok(None);
        };
        let area = Area::from(clip).intersect(target_area(target));
        if area.is_empty() {
            return Ok(None);
        }
        let grid = Grid::of(&matrix, &inverse, area);
        let output = self.gpu.spare(grid.width, grid.height);
        self.run(
            id,
            &Payload::Floats(uniforms.to_vec()),
            None,
            &output,
            &grid.frame(0.0),
        )?;
        let image = self.gpu.image(&output)?;
        let local = grid.local(output.width(), output.height());
        sample(&image, TileMode::Clamp, FilterMode::Linear, &local).map(Some)
    }

    /// Runs a WGSL program over the whole of `output`.
    fn run(
        &mut self,
        id: u32,
        payload: &Payload,
        input: Option<&wgpu::Texture>,
        output: &wgpu::Texture,
        frame: &Frame,
    ) -> Result<(), GpuError> {
        let program = self
            .programs
            .get(&id)
            .ok_or_else(|| GpuError::Submission(format!("effect program {id} is gone")))?;
        let refused = |detail| GpuError::Submission(format!("effect program {id}: {detail}"));
        let parameters = program.block(payload).map_err(refused)?;
        let wgsl = program
            .wgsl
            .as_ref()
            .ok_or_else(|| refused("backdrop effect without WGSL"))?;
        let size = |texture: &wgpu::Texture| [texture.width(), texture.height()];
        let inputs = Inputs {
            texture: input,
            frame: frame_block(
                input.map_or([0, 0], size),
                size(output),
                frame.origin,
                frame.scale,
                frame.time,
            ),
            parameters,
        };
        let Gpu {
            device,
            queue,
            passes,
            ..
        } = &mut *self.gpu;
        passes.run(device, queue, (id, wgsl), &inputs, output);
        Ok(())
    }

    /// Draws a layer that cannot be one of Skia's: with an effect over its content, or with an
    /// effect inside that reads the layer. False leaves it to Skia.
    fn layer(
        &mut self,
        target: &Target,
        canvas: &Canvas,
        layer: &Layer,
        inner: Span<'_>,
        depth: u32,
    ) -> Result<bool, GpuError> {
        if let Some(effect) = &layer.effect {
            return self.effect(target, canvas, &layer.paint, effect, Some(inner));
        }
        // Skia applies a filter of the layer itself, or of the content under it, to its own.
        if !layer.reads || depth > 0 {
            return Ok(false);
        }
        let Some(clip) = canvas.device_clip_bounds() else {
            return Ok(true);
        };
        let area = Area::from(clip).intersect(target_area(target));
        if area.is_empty() {
            return Ok(true);
        }
        let matrix = canvas.local_to_device_as_3x3();
        let Some(inverse) = matrix.invert() else {
            return Ok(false);
        };
        let child = self.apart(area, &matrix, inner)?;
        // Drawing the image first records what the child still holds back.
        let image =
            surfaces::as_image(&child.surface).ok_or(GpuError::Allocation("a layer's image"))?;
        let local = Matrix::concat(&inverse, &translate(area.left, area.top));
        let mut paint = layer.paint.clone();
        paint.set_shader(sample(
            &image,
            TileMode::Decal,
            FilterMode::Nearest,
            &local,
        )?);
        canvas.draw_paint(&paint);
        Ok(true)
    }

    /// Draws commands into a transparent target of their own that covers `area` of this one.
    fn apart(&mut self, area: Area, matrix: &Matrix, inner: Span<'_>) -> Result<Target, GpuError> {
        let mut child = self.gpu.layer(area.width(), area.height())?;
        child
            .surface
            .canvas()
            .concat(&Matrix::concat(&translate(-area.left, -area.top), matrix));
        self.range(&child, inner, 0)?;
        Ok(child)
    }

    /// Draws an effect in its bounds: over the content so far, or over the commands `content`.
    /// False when the transform cannot be undone and nothing was drawn.
    fn effect(
        &mut self,
        target: &Target,
        canvas: &Canvas,
        styled: &Paint,
        effect: &SceneEffect,
        content: Option<Span<'_>>,
    ) -> Result<bool, GpuError> {
        let matrix = canvas.local_to_device_as_3x3();
        let Some(inverse) = matrix.invert() else {
            return Ok(false);
        };
        let bounds = effect.bounds();
        let Some(clip) = canvas.device_clip_bounds() else {
            return Ok(true);
        };
        if Area::of(&matrix, bounds, 0.0)
            .intersect(clip.into())
            .is_empty()
        {
            return Ok(true);
        }
        let area = Area::of(&matrix, bounds, effect.padding()).intersect(target_area(target));
        if area.is_empty() {
            return Ok(content.is_none());
        }
        let child = match content {
            Some(inner) => Some(self.apart(area, &matrix, inner)?),
            None => None,
        };
        let opacity = if child.is_some() {
            1.0
        } else {
            styled.alpha_f()
        };
        let local = Matrix::concat(&inverse, &translate(area.left, area.top));
        // What the effect samples: the layer, or a copy of the content before the effect.
        let program = matches!(effect, SceneEffect::Program { .. });
        let input = match &child {
            _ if program && opacity >= 1.0 => None,
            Some(child) => Some(
                surfaces::as_image(&child.surface)
                    .ok_or(GpuError::Allocation("a layer's image"))?,
            ),
            None => Some(
                surfaces::as_image_copy(&target.surface, Some(&area.rect()), Mipmapped::No)
                    .ok_or(GpuError::Allocation("a copy of the drawing"))?,
            ),
        };
        let sampled = |input: &Option<Image>| {
            let image = input
                .as_ref()
                .ok_or(GpuError::Allocation("a copy of the drawing"))?;
            sample(image, TileMode::Decal, FilterMode::Linear, &local)
        };
        let shader = match effect {
            SceneEffect::VariableBlur(blur) => {
                let capture = input
                    .as_ref()
                    .ok_or(GpuError::Allocation("a copy of the drawing"))?;
                variable_blur::shader(self.gpu, self.sksl, capture, &local, blur)?
            }
            SceneEffect::Runtime {
                source, uniforms, ..
            } => self.sksl.shader(source, uniforms, &[sampled(&input)?])?,
            SceneEffect::BoundedBlur {
                bounds:
                    Bounds {
                        x,
                        y,
                        width,
                        height,
                    },
                sigma: [sx, sy],
            } => {
                let uniforms = [*x, *y, *width, *height, *sx, *sy, *sx, *sy, -1.0];
                self.sksl
                    .shader(BOUNDED_BLUR, &uniforms, &[sampled(&input)?])?
            }
            SceneEffect::Program {
                program,
                payload,
                time,
                resolution,
                ..
            } => {
                let source = match &child {
                    Some(child) => (child.texture.clone(), 0, area.height() as i32),
                    None => (target.texture.clone(), area.left, area.bottom),
                };
                let pass = Pass {
                    id: *program,
                    payload,
                    time: *time,
                    resolution: *resolution,
                };
                self.program(pass, source, area, &matrix, &inverse)?
            }
        };
        let mut paint = styled.clone();
        let mut shader = shader;
        if child.is_none() {
            if opacity < 1.0 {
                shader = self
                    .sksl
                    .shader(BACKDROP_MIX, &[opacity], &[sampled(&input)?, shader])?;
            }
            paint.set_alpha_f(1.0);
            paint.set_blend_mode(BlendMode::Src);
        }
        paint.set_shader(shader);
        canvas.draw_rect(
            Rect::from_xywh(bounds.x, bounds.y, bounds.width, bounds.height),
            &paint,
        );
        Ok(true)
    }

    /// Runs a WGSL effect over `area` of the target, which `source` holds up and right from its
    /// column and row, and samples the result.
    fn program(
        &mut self,
        pass: Pass<'_>,
        (texture, left, bottom): (wgpu::Texture, i32, i32),
        area: Area,
        matrix: &Matrix,
        inverse: &Matrix,
    ) -> Result<Shader, GpuError> {
        // The passes read what Skia has drawn so far.
        self.gpu.flush()?;
        let mut grid = match pass.payload {
            Payload::Bytes(_) => Grid::of_pixels(matrix, inverse, area),
            Payload::Floats(_) => Grid::of(matrix, inverse, area),
        };
        grid.time = pass.time;
        let input = self.gpu.spare(grid.width, grid.height);
        if grid.upright {
            self.capture(&texture, (left, bottom), &input);
        } else {
            // The effect measures its own space along the axes of its input, so the pixels are
            // drawn on those first.
            let turned = {
                let image = self.gpu.image(&texture)?;
                let mut turned = self.gpu.layer(grid.width, grid.height)?;
                let place = translate(area.left - left, area.bottom - bottom);
                let local = Matrix::concat(inverse, &place);
                let mut paint = Paint::default();
                paint.set_shader(sample(&image, TileMode::Decal, FilterMode::Linear, &local)?);
                paint.set_blend_mode(BlendMode::Src);
                let canvas = turned.surface.canvas();
                canvas.concat(&grid.pixels());
                canvas.draw_paint(&paint);
                turned
            };
            self.gpu.flush()?;
            self.capture(&turned.texture, (0, grid.height as i32), &input);
        }
        let sized =
            |length: u32| ((f64::from(length) * f64::from(pass.resolution)).round() as u32).max(1);
        let output = self.gpu.spare(sized(grid.width), sized(grid.height));
        let frame = grid.frame(grid.time);
        self.run(pass.id, pass.payload, Some(&input), &output, &frame)?;
        let image = self.gpu.image(&output)?;
        let local = grid.local(output.width(), output.height());
        sample(&image, TileMode::Clamp, FilterMode::Linear, &local)
    }

    fn capture(&mut self, source: &wgpu::Texture, corner: (i32, i32), input: &wgpu::Texture) {
        let Gpu {
            device,
            queue,
            passes,
            ..
        } = &mut *self.gpu;
        passes.capture(device, queue, source, corner, input);
    }
}

fn whole(scene: &Scene) -> Span<'_> {
    Span {
        scene,
        start: 0,
        end: scene.ops.len(),
    }
}

fn target_area(target: &Target) -> Area {
    Area {
        left: 0,
        top: 0,
        right: target.width(),
        bottom: target.height(),
    }
}

/// A WGSL effect as a frame asks for it.
struct Pass<'a> {
    id: u32,
    payload: &'a Payload,
    time: f32,
    resolution: f32,
}

/// What the frame block tells an effect, besides the sizes.
struct Frame {
    origin: [f32; 2],
    scale: f32,
    time: f32,
}

/// The pixels an effect of WGSL runs over and how they lie in local space.
///
/// An effect knows one scale and one origin, so its axes are those of local space. Under a
/// transform that only moves and scales evenly they are the target's own pixels.
struct Grid {
    width: u32,
    height: u32,
    origin: [f32; 2],
    scale: f32,
    time: f32,
    /// The grid is the target's own pixels.
    upright: bool,
    /// Maps grid pixels, top row first, to local space.
    to_local: Matrix,
}

impl Grid {
    /// The target's pixels, with the origin and scale the Ganesh display gives an effect that
    /// takes parameter bytes.
    fn of_pixels(matrix: &Matrix, inverse: &Matrix, area: Area) -> Self {
        let scale = matrix.scale_x().hypot(matrix.skew_y());
        Self {
            width: area.width(),
            height: area.height(),
            origin: [area.left as f32 / scale, area.top as f32 / scale],
            scale,
            time: 0.0,
            upright: true,
            to_local: Matrix::concat(inverse, &translate(area.left, area.top)),
        }
    }

    fn of(matrix: &Matrix, inverse: &Matrix, area: Area) -> Self {
        let even = matrix.scale_x() > 0.0
            && matrix.scale_x() == matrix.scale_y()
            && matrix.skew_x() == 0.0
            && matrix.skew_y() == 0.0
            && !matrix.has_perspective();
        if even {
            let corner = map(inverse, area.left.into(), area.top.into());
            return Self {
                width: area.width(),
                height: area.height(),
                origin: [corner.0 as f32, corner.1 as f32],
                scale: matrix.scale_x(),
                time: 0.0,
                upright: true,
                to_local: Matrix::concat(inverse, &translate(area.left, area.top)),
            };
        }
        // The local rectangle around the pixels, at the scale of the longer axis.
        let [left, top, right, bottom] =
            [area.left, area.top, area.right, area.bottom].map(f64::from);
        let corners = [(left, top), (right, top), (right, bottom), (left, bottom)]
            .map(|(x, y)| map(inverse, x, y));
        let (mut x0, mut y0) = corners[0];
        let (mut x1, mut y1) = corners[0];
        for (x, y) in corners {
            (x0, y0) = (x0.min(x), y0.min(y));
            (x1, y1) = (x1.max(x), y1.max(y));
        }
        let along = |x: f32, y: f32| f64::from(x).hypot(f64::from(y));
        let longest = (x1 - x0).max(y1 - y0).max(1e-6);
        let scale = along(matrix.scale_x(), matrix.skew_y())
            .max(along(matrix.skew_x(), matrix.scale_y()))
            .min(MAX_SIDE / longest);
        let side = |length: f64| ((length * scale).ceil() as u32).max(1);
        Self {
            width: side(x1 - x0),
            height: side(y1 - y0),
            origin: [x0 as f32, y0 as f32],
            scale: scale as f32,
            time: 0.0,
            upright: false,
            to_local: Matrix::scale_translate(
                ((1.0 / scale) as f32, (1.0 / scale) as f32),
                Point::new(x0 as f32, y0 as f32),
            ),
        }
    }

    fn frame(&self, time: f32) -> Frame {
        Frame {
            origin: self.origin,
            scale: self.scale,
            time,
        }
    }

    /// Maps local space to the grid's pixels.
    fn pixels(&self) -> Matrix {
        self.to_local.invert().unwrap_or_default()
    }

    /// Maps the pixels of an output of this size, bottom row first, to local space.
    fn local(&self, width: u32, height: u32) -> Matrix {
        let flip = Matrix::scale_translate(
            (
                self.width as f32 / width as f32,
                -(self.height as f32) / height as f32,
            ),
            Point::new(0.0, self.height as f32),
        );
        Matrix::concat(&self.to_local, &flip)
    }
}
