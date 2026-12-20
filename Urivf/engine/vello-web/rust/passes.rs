// SPDX-License-Identifier: BSD-3-Clause
//! Runs a frame's plan on the GPU: Vello scene passes, region copies and effect programs.
//!
//! Plan textures come from a pool kept by size across frames. A texture goes back to the pool
//! after the last pass that uses it, so a later pass of the same frame may draw into it: the
//! passes reach the GPU in their order, and no pass reads the texture it writes.
//!
//! Effects follow the contract `urivf-wgsl` compiles for: input texture at 0/0, its sampler at
//! 0/1, the 32-byte frame block at 0/2 and the parameter block at 1/0; `uv` runs bottom-up over
//! the output, and input and output textures hold the region bottom-up. WebGL2 runs the GLSL
//! translation with the parameter block in std140, WebGPU the WGSL with the block in WGSL
//! layout.

use std::collections::HashMap;

use vello_gpu::color::{AlphaColor, Srgb};
use vello_gpu::{
    ClearSettings, RenderOptions, RenderTarget, Renderer, Resources, Scene, TargetInit,
    TextureBindings, TextureId, WebGlRenderOptions, WebGlRenderTarget, WebGlRenderer,
    WebGlTextureBindings, WebGlTextureTarget,
};
use wasm_bindgen::JsValue;
use web_sys::{
    WebGl2RenderingContext as Gl, WebGlBuffer, WebGlFramebuffer, WebGlProgram, WebGlTexture,
    WebGlVertexArrayObject,
};

use crate::effect::{Glsl, Program, Programs, Wgsl};
use crate::plan::{texture_id, Area, Pass, Plan};

/// Frames a pooled texture stays without being used.
const KEEP_FRAMES: u64 = 3;

fn fail(stage: &str, detail: impl std::fmt::Display) -> JsValue {
    crate::web::fail(stage, detail)
}

pub fn color(argb: u32) -> AlphaColor<Srgb> {
    let [a, r, g, b] = argb.to_be_bytes();
    AlphaColor::from_rgba8(r, g, b, a)
}

struct Pooled<T> {
    width: u32,
    height: u32,
    item: T,
    busy: bool,
    used: u64,
}

/// Textures by size, kept for a few frames.
pub struct Pool<T> {
    entries: Vec<Pooled<T>>,
    frame: u64,
}

impl<T: Clone> Pool<T> {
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
    fn insert(&mut self, width: u32, height: u32, item: T) -> usize {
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

    fn get(&self, index: usize) -> T {
        self.entries[index].item.clone()
    }

    /// Ends a frame, returning the textures no recent frame used.
    fn end_frame(&mut self) -> Vec<T> {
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

/// What one GPU API does for each kind of pass.
pub trait Executor {
    type Texture: Clone;
    fn pool(&mut self) -> &mut Pool<Self::Texture>;
    fn create(&mut self, width: u32, height: u32) -> Result<Self::Texture, JsValue>;
    fn destroy(&mut self, texture: Self::Texture);
    fn bind(&mut self, id: u64, texture: &Self::Texture, width: u32, height: u32);
    fn unbind(&mut self, id: u64);
    /// Hands the GPU whatever the passes so far still hold back.
    fn flush(&mut self) {}
    /// Draws a scene into `target`, or the canvas.
    fn scene(
        &mut self,
        scene: &Scene,
        target: Option<&Self::Texture>,
        clear: AlphaColor<Srgb>,
    ) -> Result<(), JsValue>;
    /// Copies `area` of `source` into `input`, which is its size, bottom-up.
    fn capture(
        &mut self,
        source: &Self::Texture,
        area: Area,
        input: &Self::Texture,
    ) -> Result<(), JsValue>;
    #[allow(clippy::too_many_arguments)]
    fn effect(
        &mut self,
        id: u32,
        program: &Program,
        input: Option<&Self::Texture>,
        output: &Self::Texture,
        size: (u32, u32),
        frame: &[u8],
        parameters: &[u8],
    ) -> Result<(), JsValue>;
}

/// Runs every pass of `plan` in order.
pub fn execute<E: Executor>(
    executor: &mut E,
    plan: &Plan,
    programs: &Programs,
) -> Result<(), JsValue> {
    let last = plan.last_uses();
    let mut slots: Vec<Option<usize>> = vec![None; plan.textures.len()];
    let mut run = |executor: &mut E| -> Result<(), JsValue> {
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
                    let item = executor.pool().get(slot);
                    executor.bind(texture_id(texture), &item, width, height);
                }
            }
            let texture = |slots: &[Option<usize>], executor: &mut E, id: u32| {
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
                    executor.scene(scene, target.as_ref(), color(*clear))?;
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
                Pass::Effect {
                    program,
                    input,
                    output,
                    frame,
                    parameters,
                } => {
                    let size = plan.textures[*output as usize];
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
                        size,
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
    for (id, slot) in slots.iter().enumerate() {
        if slot.is_some() {
            executor.unbind(texture_id(id as u32));
        }
    }
    for texture in executor.pool().end_frame() {
        executor.destroy(texture);
    }
    result
}

/// The fullscreen triangle of effect passes on WebGPU, with `uv` (0, 0) at row 0 of the
/// output so the output holds its region bottom-up, as GL's does.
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

/// Effect state of a WebGPU surface.
pub struct GpuPasses {
    pub pool: Pool<GpuTexture>,
    programs: HashMap<u32, GpuProgram>,
    vertex: Option<wgpu::ShaderModule>,
    capture: Option<(wgpu::RenderPipeline, wgpu::BindGroupLayout)>,
    sampler: Option<wgpu::Sampler>,
}

impl GpuPasses {
    pub fn new() -> Self {
        Self {
            pool: Pool::new(),
            programs: HashMap::new(),
            vertex: None,
            capture: None,
            sampler: None,
        }
    }

    /// Forgets the pipeline of a program registered again.
    pub fn forget(&mut self, id: u32) {
        self.programs.remove(&id);
    }
}

/// A WebGPU frame: the canvas texture is acquired when the last pass draws it.
pub struct GpuFrame<'a> {
    pub device: &'a wgpu::Device,
    pub queue: &'a wgpu::Queue,
    pub renderer: &'a mut Renderer,
    pub resources: &'a mut Resources,
    pub bindings: &'a mut TextureBindings,
    pub passes: &'a mut GpuPasses,
    pub format: wgpu::TextureFormat,
    pub canvas: &'a wgpu::TextureView,
    /// Capture and effect passes not yet submitted. They go to the queue with the scene pass
    /// that follows them, in order: a submit of its own for each pass costs the GPU process
    /// more than the pass, and a frame with one backdrop blur has five of them.
    pub held: Vec<wgpu::CommandBuffer>,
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

    fn program(&mut self, id: u32, wgsl: &Wgsl) {
        if self.passes.programs.contains_key(&id) {
            return;
        }
        let vertex = self.vertex();
        let module = self
            .device
            .create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("Urivf effect"),
                source: wgpu::ShaderSource::Wgsl(wgsl.source.as_str().into()),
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

impl Executor for GpuFrame<'_> {
    type Texture = GpuTexture;

    fn pool(&mut self) -> &mut Pool<GpuTexture> {
        &mut self.passes.pool
    }

    fn create(&mut self, width: u32, height: u32) -> Result<GpuTexture, JsValue> {
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Urivf Vello pass"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            // Vello's pipelines draw this format; effects draw it too.
            format: self.format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        Ok(GpuTexture { texture, view })
    }

    fn destroy(&mut self, texture: GpuTexture) {
        texture.texture.destroy();
    }

    fn bind(&mut self, id: u64, texture: &GpuTexture, _width: u32, _height: u32) {
        self.bindings.insert(TextureId(id), texture.view.clone());
    }

    fn unbind(&mut self, id: u64) {
        self.bindings.remove(TextureId(id));
    }

    fn flush(&mut self) {
        if !self.held.is_empty() {
            self.queue.submit(self.held.drain(..));
        }
    }

    fn scene(
        &mut self,
        scene: &Scene,
        target: Option<&GpuTexture>,
        clear: AlphaColor<Srgb>,
    ) -> Result<(), JsValue> {
        let view = target.map_or(self.canvas, |texture| &texture.view);
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("Urivf Vello frame"),
            });
        let mut options = RenderOptions::default();
        options.target_init = TargetInit::Clear(ClearSettings::Viewport { color: clear });
        self.renderer
            .render(
                scene,
                self.resources,
                &mut encoder,
                RenderTarget {
                    view,
                    depth_view: None,
                },
                self.bindings,
                options,
            )
            .map_err(|error| fail("frame-render", error))?;
        // Vello's buffers are reused by the next render, so each scene goes to the queue at
        // once, after the passes held before it. What Vello wrote through the queue meanwhile
        // is its own and no held pass reads it.
        self.held.push(encoder.finish());
        self.flush();
        Ok(())
    }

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

    fn effect(
        &mut self,
        id: u32,
        program: &Program,
        input: Option<&GpuTexture>,
        output: &GpuTexture,
        _size: (u32, u32),
        frame: &[u8],
        parameters: &[u8],
    ) -> Result<(), JsValue> {
        let wgsl = program
            .wgsl
            .as_ref()
            .ok_or_else(|| fail("frame-scene", format!("effect program {id} has no WGSL")))?;
        self.program(id, wgsl);
        if self.passes.sampler.is_none() {
            self.passes.sampler = Some(self.device.create_sampler(&wgpu::SamplerDescriptor {
                label: Some("Urivf effect input"),
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                ..Default::default()
            }));
        }
        let frame_buffer = wgsl.frame.then(|| self.uniform(frame));
        let parameter_buffer =
            (wgsl.parameters > 0).then(|| self.uniform(&program.wgsl_block(parameters)));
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

#[derive(Clone)]
pub struct GlTexture {
    texture: WebGlTexture,
    target: WebGlTextureTarget,
}

struct GlProgram {
    program: WebGlProgram,
}

/// Effect state of a WebGL2 surface.
pub struct GlPasses {
    pub pool: Pool<GlTexture>,
    programs: HashMap<u32, GlProgram>,
    read: Option<WebGlFramebuffer>,
    draw: Option<WebGlFramebuffer>,
    vertices: Option<WebGlVertexArrayObject>,
    blocks: Option<[WebGlBuffer; 2]>,
}

impl GlPasses {
    pub fn new() -> Self {
        Self {
            pool: Pool::new(),
            programs: HashMap::new(),
            read: None,
            draw: None,
            vertices: None,
            blocks: None,
        }
    }

    /// Compiles a program's GLSL and keeps it under `id`, replacing the one before.
    pub fn compile(&mut self, gl: &Gl, id: u32, glsl: &Glsl) -> Result<(), String> {
        let program = link(gl, glsl)?;
        if let Some(old) = self.programs.insert(id, GlProgram { program }) {
            gl.delete_program(Some(&old.program));
        }
        Ok(())
    }
}

fn compile_shader(gl: &Gl, kind: u32, source: &str) -> Result<web_sys::WebGlShader, String> {
    let shader = gl
        .create_shader(kind)
        .ok_or("WebGL2 could not create a shader")?;
    gl.shader_source(&shader, source);
    gl.compile_shader(&shader);
    if gl
        .get_shader_parameter(&shader, Gl::COMPILE_STATUS)
        .as_bool()
        != Some(true)
    {
        let log = gl.get_shader_info_log(&shader).unwrap_or_default();
        gl.delete_shader(Some(&shader));
        return Err(format!("effect shader does not compile: {log}"));
    }
    Ok(shader)
}

fn link(gl: &Gl, glsl: &Glsl) -> Result<WebGlProgram, String> {
    let vertex = compile_shader(gl, Gl::VERTEX_SHADER, &glsl.vertex)?;
    let fragment = match compile_shader(gl, Gl::FRAGMENT_SHADER, &glsl.fragment) {
        Ok(shader) => shader,
        Err(error) => {
            gl.delete_shader(Some(&vertex));
            return Err(error);
        }
    };
    let program = gl
        .create_program()
        .ok_or("WebGL2 could not create a program")?;
    gl.attach_shader(&program, &vertex);
    gl.attach_shader(&program, &fragment);
    gl.link_program(&program);
    gl.delete_shader(Some(&vertex));
    gl.delete_shader(Some(&fragment));
    if gl
        .get_program_parameter(&program, Gl::LINK_STATUS)
        .as_bool()
        != Some(true)
    {
        let log = gl.get_program_info_log(&program).unwrap_or_default();
        gl.delete_program(Some(&program));
        return Err(format!("effect program does not link: {log}"));
    }
    for (slot, block) in [(0, &glsl.frame), (1, &glsl.parameters.as_ref().map(|(name, _)| name.clone()))] {
        if let Some(name) = block {
            let index = gl.get_uniform_block_index(&program, name);
            if index == Gl::INVALID_INDEX {
                gl.delete_program(Some(&program));
                return Err(format!("effect program lacks the uniform block {name}"));
            }
            gl.uniform_block_binding(&program, index, slot);
        }
    }
    if let Some(name) = &glsl.sampler {
        gl.use_program(Some(&program));
        let location = gl.get_uniform_location(&program, name);
        gl.uniform1i(location.as_ref(), 0);
        // Vello selects its program before each of its passes.
        gl.use_program(None);
    }
    Ok(program)
}

// GL state around the passes of this module.
//
// Only `vello_gpu` and this crate use the context. Reading state back from it waits for the
// GPU process, so nothing here asks: what Vello needs is known from its code. Each pass of
// `vello_gpu` 0.5.0 (clear, strip, blend, filter and copy) binds its framebuffer and, before it
// draws, sets the viewport, the program, the vertex array, the uniform buffer bindings, the
// active unit with the texture of every unit it samples, and the blend, depth and scissor
// switches. Its uploads select unit 0 and bind their own texture or buffer. From the context
// it takes over only what it never changes itself: the blend function it set when it was
// created, the color mask, dithering, the samplers of units 0 to 3, pixel storage and the
// other defaults.
//
// So a pass here saves nothing. It sets what it draws with, leaves the first group as it
// is, and of the second touches dithering alone, which `end_pass` turns on again.

/// Switches that would change what a pass here writes. Vello leaves blending on.
fn begin_pass(gl: &Gl) {
    gl.disable(Gl::BLEND);
    gl.disable(Gl::DEPTH_TEST);
    gl.disable(Gl::SCISSOR_TEST);
    gl.disable(Gl::DITHER);
}

fn end_pass(gl: &Gl) {
    gl.enable(Gl::DITHER);
}

/// Binds `texture` to unit 0 to define it. `unbind_texture` follows.
fn define_texture(gl: &Gl, texture: &WebGlTexture) {
    gl.active_texture(Gl::TEXTURE0);
    gl.bind_texture(Gl::TEXTURE_2D, Some(texture));
}

fn unbind_texture(gl: &Gl) {
    gl.bind_texture(Gl::TEXTURE_2D, None);
}

/// A WebGL2 frame. Scenes drawn into textures keep their rows top-down; the canvas pass flips
/// them for display.
pub struct GlFrame<'a> {
    pub renderer: &'a mut WebGlRenderer,
    pub resources: &'a mut Resources,
    pub bindings: &'a mut WebGlTextureBindings,
    pub passes: &'a mut GlPasses,
}

impl GlFrame<'_> {
    fn gl(&self) -> Gl {
        self.renderer.gl_context().clone()
    }

    fn framebuffers(&mut self) -> Result<(WebGlFramebuffer, WebGlFramebuffer), JsValue> {
        let gl = self.gl();
        if self.passes.read.is_none() {
            self.passes.read = gl.create_framebuffer();
            self.passes.draw = gl.create_framebuffer();
        }
        match (&self.passes.read, &self.passes.draw) {
            (Some(read), Some(draw)) => Ok((read.clone(), draw.clone())),
            _ => Err(fail("surface-lost", "WebGL2 could not create a framebuffer")),
        }
    }
}

impl Executor for GlFrame<'_> {
    type Texture = GlTexture;

    fn pool(&mut self) -> &mut Pool<GlTexture> {
        &mut self.passes.pool
    }

    fn create(&mut self, width: u32, height: u32) -> Result<GlTexture, JsValue> {
        let gl = self.gl();
        let texture = gl
            .create_texture()
            .ok_or_else(|| fail("surface-lost", "WebGL2 could not create a texture"))?;
        define_texture(&gl, &texture);
        // Vello draws into RGBA8 targets only.
        gl.tex_storage_2d(Gl::TEXTURE_2D, 1, Gl::RGBA8, width as i32, height as i32);
        for (name, value) in [
            (Gl::TEXTURE_MIN_FILTER, Gl::LINEAR),
            (Gl::TEXTURE_MAG_FILTER, Gl::LINEAR),
            (Gl::TEXTURE_WRAP_S, Gl::CLAMP_TO_EDGE),
            (Gl::TEXTURE_WRAP_T, Gl::CLAMP_TO_EDGE),
        ] {
            gl.tex_parameteri(Gl::TEXTURE_2D, name, value as i32);
        }
        unbind_texture(&gl);
        let target = self
            .renderer
            .create_texture_target(&texture, None, width as u16, height as u16)
            .map_err(|error| {
                gl.delete_texture(Some(&texture));
                fail("frame-render", error)
            })?;
        Ok(GlTexture { texture, target })
    }

    fn destroy(&mut self, texture: GlTexture) {
        self.gl().delete_texture(Some(&texture.texture));
    }

    fn bind(&mut self, id: u64, texture: &GlTexture, width: u32, height: u32) {
        self.bindings.insert(
            TextureId(id),
            texture.texture.clone(),
            width as u16,
            height as u16,
        );
    }

    fn unbind(&mut self, id: u64) {
        self.bindings.remove(TextureId(id));
    }

    fn scene(
        &mut self,
        scene: &Scene,
        target: Option<&GlTexture>,
        clear: AlphaColor<Srgb>,
    ) -> Result<(), JsValue> {
        let mut options = WebGlRenderOptions::default();
        options.clear_color = clear;
        // Textures keep the scene's rows top-down, as Vello samples images; the canvas shows
        // them upright.
        options.flip_y = target.is_none();
        let target = match target {
            Some(texture) => WebGlRenderTarget::Texture(&texture.target),
            None => WebGlRenderTarget::DrawingBuffer,
        };
        self.renderer
            .render(scene, self.resources, target, self.bindings, options)
            .map_err(|error| fail("frame-render", error))
    }

    fn capture(
        &mut self,
        source: &GlTexture,
        area: Area,
        input: &GlTexture,
    ) -> Result<(), JsValue> {
        let (read, draw) = self.framebuffers()?;
        let gl = self.gl();
        begin_pass(&gl);
        gl.bind_framebuffer(Gl::READ_FRAMEBUFFER, Some(&read));
        gl.framebuffer_texture_2d(
            Gl::READ_FRAMEBUFFER,
            Gl::COLOR_ATTACHMENT0,
            Gl::TEXTURE_2D,
            Some(&source.texture),
            0,
        );
        gl.bind_framebuffer(Gl::DRAW_FRAMEBUFFER, Some(&draw));
        gl.framebuffer_texture_2d(
            Gl::DRAW_FRAMEBUFFER,
            Gl::COLOR_ATTACHMENT0,
            Gl::TEXTURE_2D,
            Some(&input.texture),
            0,
        );
        let (width, height) = (area.width() as i32, area.height() as i32);
        // Source rows run top-down; the input's run bottom-up.
        gl.blit_framebuffer(
            area.x0,
            area.y0,
            area.x1,
            area.y1,
            0,
            height,
            width,
            0,
            Gl::COLOR_BUFFER_BIT,
            Gl::NEAREST,
        );
        gl.framebuffer_texture_2d(Gl::READ_FRAMEBUFFER, Gl::COLOR_ATTACHMENT0, Gl::TEXTURE_2D, None, 0);
        gl.framebuffer_texture_2d(Gl::DRAW_FRAMEBUFFER, Gl::COLOR_ATTACHMENT0, Gl::TEXTURE_2D, None, 0);
        end_pass(&gl);
        Ok(())
    }

    fn effect(
        &mut self,
        id: u32,
        program: &Program,
        input: Option<&GlTexture>,
        output: &GlTexture,
        size: (u32, u32),
        frame: &[u8],
        parameters: &[u8],
    ) -> Result<(), JsValue> {
        let (_, draw) = self.framebuffers()?;
        let gl = self.gl();
        if !self.passes.programs.contains_key(&id) {
            self.passes
                .compile(&gl, id, &program.glsl)
                .map_err(|error| fail("frame-render", error))?;
        }
        if self.passes.vertices.is_none() {
            self.passes.vertices = gl.create_vertex_array();
        }
        if self.passes.blocks.is_none() {
            if let (Some(frame), Some(parameters)) = (gl.create_buffer(), gl.create_buffer()) {
                self.passes.blocks = Some([frame, parameters]);
            }
        }
        let Some(blocks) = self.passes.blocks.clone() else {
            return Err(fail("surface-lost", "WebGL2 could not create a uniform buffer"));
        };
        let compiled = &self.passes.programs[&id];
        begin_pass(&gl);
        gl.bind_framebuffer(Gl::DRAW_FRAMEBUFFER, Some(&draw));
        gl.framebuffer_texture_2d(
            Gl::DRAW_FRAMEBUFFER,
            Gl::COLOR_ATTACHMENT0,
            Gl::TEXTURE_2D,
            Some(&output.texture),
            0,
        );
        gl.viewport(0, 0, size.0 as i32, size.1 as i32);
        gl.active_texture(Gl::TEXTURE0);
        gl.bind_texture(Gl::TEXTURE_2D, input.map(|input| &input.texture));
        // No sampler is ever bound to this unit, so the texture's own filtering applies.
        gl.use_program(Some(&compiled.program));
        for (slot, bytes, used) in [
            (0, frame, program.glsl.frame.is_some()),
            (1, parameters, program.glsl.parameters.is_some()),
        ] {
            if used {
                let buffer = &blocks[slot as usize];
                gl.bind_buffer(Gl::UNIFORM_BUFFER, Some(buffer));
                gl.buffer_data_with_u8_array(Gl::UNIFORM_BUFFER, bytes, Gl::STREAM_DRAW);
                gl.bind_buffer_base(Gl::UNIFORM_BUFFER, slot, Some(buffer));
            }
        }
        gl.bind_vertex_array(self.passes.vertices.as_ref());
        gl.draw_arrays(Gl::TRIANGLES, 0, 3);
        gl.framebuffer_texture_2d(Gl::DRAW_FRAMEBUFFER, Gl::COLOR_ATTACHMENT0, Gl::TEXTURE_2D, None, 0);
        // Vello keeps no vertex array bound between its passes. A pooled texture must not stay
        // bound either: a later pass may draw into it.
        gl.bind_vertex_array(None);
        unbind_texture(&gl);
        end_pass(&gl);
        Ok(())
    }
}
