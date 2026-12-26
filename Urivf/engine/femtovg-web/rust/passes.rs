// SPDX-License-Identifier: BSD-3-Clause
//! Runs a frame's plan on the GPU: femtovg scene passes, region copies and effect programs.
//!
//! Both profiles run this code. wgpu turns it into WebGPU calls or WebGL2 calls, by the backend
//! the surface was opened with; nothing here names a browser API.
//!
//! Plan textures come from a pool kept by size across frames. A texture goes back to the pool
//! after the last pass that uses it, so a later pass of the same frame may draw into it: the
//! passes reach the GPU in their order, and no pass reads the texture it writes.
//!
//! Effects follow the contract `urivf-wgsl` compiles for: input texture at 0/0, its sampler at
//! 0/1, the 32-byte frame block at 0/2 and the parameter block at 1/0; `uv` runs bottom-up over
//! the output, and input and output textures hold the region bottom-up. The WGSL runs with the
//! parameter block in WGSL layout.

use std::collections::HashMap;

use femtovg::renderer::{WGPURenderOutput, WGPURenderer};
use femtovg::{Canvas, Color, FillRule as Rule, LineCap, LineJoin, Paint, Path, Transform2D};
use kurbo::{Cap, Join, PathEl, Stroke};
use wasm_bindgen::JsValue;

use crate::draws::{Draw, DrawList};
use crate::effect::{Program, Programs, Wgsl};
use crate::geometry::FillRule;
use crate::plan::{Area, Pass, Plan};
use crate::scene::Shape;

/// Frames a pooled texture stays without being used.
const KEEP_FRAMES: u64 = 3;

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

fn replay(canvas: &mut Canvas<WGPURenderer>, draw: &Draw) {
    // `set_transform` multiplies the transform of the draw before, and the scissor is placed by
    // the transform set when it is.
    canvas.reset_transform();
    canvas.reset_scissor();
    if let Some(clip) = draw.clip {
        let [x, y, width, height] =
            [clip.x0, clip.y0, clip.width(), clip.height()].map(|value| value as f32);
        canvas.scissor(x, y, width, height);
    }
    canvas.set_transform(&Transform2D(draw.transform.as_coeffs().map(|value| value as f32)));
    let paint = Paint::color(color(draw.color)).with_anti_alias(draw.anti_alias);
    let path = path(&draw.shape);
    match &draw.stroke {
        Some(stroke) => canvas.stroke_path(&path, &stroked(paint, stroke)),
        None => canvas.fill_path(
            &path,
            &paint.with_fill_rule(match draw.rule {
                FillRule::NonZero => Rule::NonZero,
                FillRule::EvenOdd => Rule::EvenOdd,
            }),
        ),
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
                    executor.scene(scene, target.as_ref(), color(*clear));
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
    result
}

/// The fullscreen triangle of effect passes, with `uv` (0, 0) at row 0 of the output so the
/// output holds its region bottom-up.
const EFFECT_VERTEX: &str = r"
struct Varyings {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}

@vertex
fn vertex(@builtin(vertex_index) index: u32) -> Varyings {
    let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    var out: Varyings;
    out.position = vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
    out.uv = uv;
    return out;
}
";

/// Copies a region of a top-down texture into a bottom-up one.
const CAPTURE: &str = r"
@group(0) @binding(0) var source: texture_2d<f32>;
// The region's left column and the row below its bottom, in `source`.
@group(0) @binding(1) var<uniform> corner: vec4i;

@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let at = vec2i(position.xy);
    return textureLoad(source, vec2i(corner.x + at.x, corner.y - 1 - at.y), 0);
}
";

/// The brush texture already contains coverage times premultiplied ink. The
/// separate white mask recovers the untouched share even for transparent ink.
const COMPOSITE: &str = r"
@group(0) @binding(0) var destination: texture_2d<f32>;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var mask: texture_2d<f32>;
@group(0) @binding(3) var<uniform> params: vec4i;

@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let at = vec2i(position.xy);
    let d = textureLoad(destination, at, 0);
    let p = at - params.xy;
    if (any(p < vec2i(0)) || any(p >= vec2i(textureDimensions(mask)))) {
        return d;
    }
    let s = textureLoad(source, p, 0);
    let c = textureLoad(mask, p, 0).a;
    let keep = d * (1.0 - c);
    switch params.z {
        case -1: { return mix(d, s, c); } // Restore through a difference clip.
        case 0: { return keep; }
        case 1: { return keep + s; }
        case 5: { return keep + s * d.a; }
        case 6: { return keep + d * s.a; }
        case 7: { return keep + s * (1.0 - d.a); }
        case 10: { return keep + d * s.a + s * (1.0 - d.a); }
        default: { return keep + s * d; } // Modulate.
    }
}
";

#[derive(Clone)]
pub struct GpuTexture {
    texture: wgpu::Texture,
    view: wgpu::TextureView,
}

struct GpuProgram {
    pipeline: wgpu::RenderPipeline,
    group0: wgpu::BindGroupLayout,
    group1: Option<wgpu::BindGroupLayout>,
}

/// Effect state of a surface.
pub struct GpuPasses {
    pub pool: Pool,
    programs: HashMap<u32, GpuProgram>,
    vertex: Option<wgpu::ShaderModule>,
    capture: Option<(wgpu::RenderPipeline, wgpu::BindGroupLayout)>,
    composite: Option<(wgpu::RenderPipeline, wgpu::BindGroupLayout)>,
    sampler: Option<wgpu::Sampler>,
    /// The device runs programs as GLSL, whose uniform blocks std140 lays out.
    std140_blocks: bool,
}

impl GpuPasses {
    pub fn new(std140_blocks: bool) -> Self {
        Self {
            pool: Pool::new(),
            programs: HashMap::new(),
            vertex: None,
            capture: None,
            composite: None,
            sampler: None,
            std140_blocks,
        }
    }

    /// Forgets the pipeline of a program registered again.
    pub fn forget(&mut self, id: u32) {
        self.programs.remove(&id);
    }
}

/// A frame: the passes of one plan, and the texture its last pass draws.
pub struct GpuFrame<'a> {
    pub device: &'a wgpu::Device,
    pub queue: &'a wgpu::Queue,
    /// Draws the scene passes, one flush each.
    pub renderer: &'a mut Canvas<WGPURenderer>,
    pub passes: &'a mut GpuPasses,
    pub format: wgpu::TextureFormat,
    /// The target of the last pass, the canvas texture or the texture of a capture, and its
    /// width and height.
    pub canvas: &'a wgpu::TextureView,
    pub size: (u32, u32),
    /// Passes not yet submitted. They go to the queue together and in order: a submit of its
    /// own for each pass costs the GPU process more than the pass, and a frame with one
    /// backdrop blur has five of them. femtovg writes what a flush draws with in the commands
    /// it returns, so a later flush changes nothing an earlier one holds.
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

    fn vertex(&mut self) -> wgpu::ShaderModule {
        let device = self.device;
        self.passes
            .vertex
            .get_or_insert_with(|| {
                device.create_shader_module(wgpu::ShaderModuleDescriptor {
                    label: Some("Urivf effect vertex"),
                    source: wgpu::ShaderSource::Wgsl(EFFECT_VERTEX.into()),
                })
            })
            .clone()
    }

    fn pipeline(
        &self,
        label: &str,
        layouts: &[Option<&wgpu::BindGroupLayout>],
        vertex: &wgpu::ShaderModule,
        vertex_entry: &str,
        fragment: &wgpu::ShaderModule,
        fragment_entry: &str,
    ) -> wgpu::RenderPipeline {
        let layout = self
            .device
            .create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some(label),
                bind_group_layouts: layouts,
                immediate_size: 0,
            });
        self.device
            .create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&layout),
                vertex: wgpu::VertexState {
                    module: vertex,
                    entry_point: Some(vertex_entry),
                    compilation_options: Default::default(),
                    buffers: &[],
                },
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                fragment: Some(wgpu::FragmentState {
                    module: fragment,
                    entry_point: Some(fragment_entry),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState {
                        format: self.format,
                        blend: None,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
    }

    fn program(&mut self, id: u32, wgsl: &Wgsl, std140: u32) {
        if self.passes.programs.contains_key(&id) {
            return;
        }
        let vertex = self.vertex();
        let sized = self
            .passes
            .std140_blocks
            .then(|| std140_blocks(&wgsl.source, std140))
            .flatten();
        let module = self
            .device
            .create_shader_module(wgpu::ShaderModuleDescriptor {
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
        let group0 = self
            .device
            .create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("Urivf effect inputs"),
                entries: &entries,
            });
        let group1 = (wgsl.parameters > 0).then(|| {
            self.device
                .create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                    label: Some("Urivf effect parameters"),
                    entries: &[uniform_entry(0)],
                })
        });
        let pipeline = self.pipeline(
            "Urivf effect",
            &[Some(&group0), group1.as_ref()],
            &vertex,
            "vertex",
            &module,
            &wgsl.entry_point,
        );
        self.passes.programs.insert(
            id,
            GpuProgram {
                pipeline,
                group0,
                group1,
            },
        );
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
            label: Some("Urivf femtovg pass"),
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
        texture.texture.destroy();
    }

    /// Hands the GPU whatever the passes so far still hold back.
    fn flush(&mut self) {
        if !self.held.is_empty() {
            self.queue.submit(self.held.drain(..));
        }
    }

    /// Draws a scene into `target`, or the canvas.
    fn scene(&mut self, scene: &DrawList, target: Option<&GpuTexture>, clear: Color) {
        let (view, (width, height)) = match target {
            Some(GpuTexture { texture, view }) => (view, (texture.width(), texture.height())),
            None => (self.canvas, self.size),
        };
        self.renderer.set_size(width, height, 1.0);
        self.renderer.clear_rect(0, 0, width, height, clear);
        for draw in scene.draws() {
            replay(self.renderer, draw);
        }
        self.held.extend(self.renderer.flush_to_output(WGPURenderOutput {
            view: view.clone(),
            width,
            height,
            format: self.format,
        }));
    }

    /// Copies `area` of `source` into `input`, which is its size, bottom-up.
    fn capture(
        &mut self,
        source: &GpuTexture,
        area: Area,
        input: &GpuTexture,
    ) -> Result<(), JsValue> {
        if self.passes.capture.is_none() {
            let module = self
                .device
                .create_shader_module(wgpu::ShaderModuleDescriptor {
                    label: Some("Urivf effect capture"),
                    source: wgpu::ShaderSource::Wgsl(CAPTURE.into()),
                });
            let layout = self
                .device
                .create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                    label: Some("Urivf effect capture"),
                    entries: &[texture_entry(0, false), uniform_entry(1)],
                });
            let pipeline = self.pipeline(
                "Urivf effect capture",
                &[Some(&layout)],
                &module,
                "vertex",
                &module,
                "fragment",
            );
            self.passes.capture = Some((pipeline, layout));
        }
        let mut corner = Vec::with_capacity(16);
        for value in [area.x0, area.y1, 0, 0] {
            corner.extend_from_slice(&value.to_le_bytes());
        }
        let buffer = self.uniform(&corner);
        let (pipeline, layout) = self.passes.capture.as_ref().unwrap();
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Urivf effect capture"),
            layout,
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
        let commands = self.draw("Urivf effect capture", &input.view, pipeline, &[&group]);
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
        if self.passes.composite.is_none() {
            let module = self
                .device
                .create_shader_module(wgpu::ShaderModuleDescriptor {
                    label: Some(LABEL),
                    source: wgpu::ShaderSource::Wgsl(COMPOSITE.into()),
                });
            let layout = self
                .device
                .create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                    label: Some(LABEL),
                    entries: &[
                        texture_entry(0, false),
                        texture_entry(1, false),
                        texture_entry(2, false),
                        uniform_entry(3),
                    ],
                });
            let pipeline = self.pipeline(
                LABEL,
                &[Some(&layout)],
                &module,
                "vertex",
                &module,
                "fragment",
            );
            self.passes.composite = Some((pipeline, layout));
        }
        let mut bytes = [0; 16];
        for (chunk, value) in bytes.chunks_exact_mut(4).zip([origin[0], origin[1], mode]) {
            chunk.copy_from_slice(&value.to_le_bytes());
        }
        let buffer = self.uniform(&bytes);
        let (pipeline, layout) = self.passes.composite.as_ref().unwrap();
        let input = |i: usize| wgpu::BindGroupEntry {
            binding: i as u32,
            resource: wgpu::BindingResource::TextureView(&inputs[i].view),
        };
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some(LABEL),
            layout,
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
        let commands = self.draw(LABEL, &output.view, pipeline, &[&group]);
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
        self.program(id, wgsl, program.std140);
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
            if self.passes.std140_blocks {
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
            layout: &compiled.group0,
            entries: &entries,
        });
        let group1 = match (&compiled.group1, &parameter_buffer) {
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
        let commands = self.draw("Urivf effect", &output.view, &compiled.pipeline, &groups);
        self.held.push(commands);
        Ok(())
    }
}
