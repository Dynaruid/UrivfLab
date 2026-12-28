// SPDX-License-Identifier: BSD-3-Clause
//! Runs the WGSL of an app's effect in a render pass of its own, between Skia's.
//!
//! Effects follow the contract `urivf-wgsl` compiles for: input texture at 0/0, its sampler at
//! 0/1, the 32-byte frame block at 0/2 and the parameter block at 1/0. `uv` runs bottom-up over
//! the output, and input and output textures hold their region bottom-up.

use std::collections::HashMap;

use crate::program::Wgsl;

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

struct Compiled {
    pipeline: wgpu::RenderPipeline,
    inputs: wgpu::BindGroupLayout,
    parameters: Option<wgpu::BindGroupLayout>,
}

/// The pipelines of a surface's effects, each made when a frame first runs it.
pub struct Passes {
    format: wgpu::TextureFormat,
    vertex: Option<wgpu::ShaderModule>,
    capture: Option<(wgpu::RenderPipeline, wgpu::BindGroupLayout)>,
    sampler: Option<wgpu::Sampler>,
    programs: HashMap<u32, Compiled>,
}

/// What an effect pass reads.
pub struct Inputs<'a> {
    /// The input texture, bottom-up.
    pub texture: Option<&'a wgpu::Texture>,
    pub frame: [u8; 32],
    /// The parameter block in WGSL layout.
    pub parameters: Vec<u8>,
}

fn entry(binding: u32, ty: wgpu::BindingType) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility: wgpu::ShaderStages::FRAGMENT,
        ty,
        count: None,
    }
}

fn uniform_entry(binding: u32) -> wgpu::BindGroupLayoutEntry {
    entry(
        binding,
        wgpu::BindingType::Buffer {
            ty: wgpu::BufferBindingType::Uniform,
            has_dynamic_offset: false,
            min_binding_size: None,
        },
    )
}

fn texture_entry(filterable: bool) -> wgpu::BindGroupLayoutEntry {
    entry(
        0,
        wgpu::BindingType::Texture {
            sample_type: wgpu::TextureSampleType::Float { filterable },
            view_dimension: wgpu::TextureViewDimension::D2,
            multisampled: false,
        },
    )
}

fn view(texture: &wgpu::Texture) -> wgpu::TextureView {
    texture.create_view(&wgpu::TextureViewDescriptor::default())
}

fn module(device: &wgpu::Device, label: &str, source: &str) -> wgpu::ShaderModule {
    device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some(label),
        source: wgpu::ShaderSource::Wgsl(source.into()),
    })
}

fn uniform(device: &wgpu::Device, queue: &wgpu::Queue, bytes: &[u8]) -> wgpu::Buffer {
    // Uniform bindings are sized in 16-byte steps.
    let size = bytes.len().max(16).next_multiple_of(16);
    let buffer = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("Urivf effect uniforms"),
        size: size as u64,
        usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let mut padded = bytes.to_vec();
    padded.resize(size, 0);
    queue.write_buffer(&buffer, 0, &padded);
    buffer
}

impl Passes {
    pub fn new(format: wgpu::TextureFormat) -> Self {
        Self {
            format,
            vertex: None,
            capture: None,
            sampler: None,
            programs: HashMap::new(),
        }
    }

    /// Drops the pipeline of a program that is registered again.
    pub fn forget(&mut self, id: u32) {
        self.programs.remove(&id);
    }

    fn pipeline(
        &self,
        device: &wgpu::Device,
        label: &str,
        layouts: &[Option<&wgpu::BindGroupLayout>],
        vertex: &wgpu::ShaderModule,
        fragment: (&wgpu::ShaderModule, &str),
    ) -> wgpu::RenderPipeline {
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some(label),
            bind_group_layouts: layouts,
            immediate_size: 0,
        });
        device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some(label),
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: vertex,
                entry_point: Some("vertex"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: fragment.0,
                entry_point: Some(fragment.1),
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

    /// Submits one fullscreen draw into `output`.
    fn draw(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        label: &str,
        output: &wgpu::Texture,
        pipeline: &wgpu::RenderPipeline,
        groups: &[&wgpu::BindGroup],
    ) {
        let mut encoder =
            device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some(label) });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some(label),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view(output),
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
        queue.submit([encoder.finish()]);
    }

    /// Copies the pixels of `source` from column `left` and up from row `bottom` into `input`,
    /// which takes as many as it has, bottom-up.
    pub fn capture(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        source: &wgpu::Texture,
        (left, bottom): (i32, i32),
        input: &wgpu::Texture,
    ) {
        const LABEL: &str = "Urivf effect capture";
        if self.capture.is_none() {
            let code = module(device, LABEL, CAPTURE);
            let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some(LABEL),
                entries: &[texture_entry(false), uniform_entry(1)],
            });
            let pipeline =
                self.pipeline(device, LABEL, &[Some(&layout)], &code, (&code, "fragment"));
            self.capture = Some((pipeline, layout));
        }
        let (pipeline, layout) = self.capture.as_ref().expect("made above");
        let corner: Vec<u8> = [left, bottom, 0, 0]
            .into_iter()
            .flat_map(i32::to_le_bytes)
            .collect();
        let corner = uniform(device, queue, &corner);
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some(LABEL),
            layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&view(source)),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: corner.as_entire_binding(),
                },
            ],
        });
        Self::draw(device, queue, LABEL, input, pipeline, &[&group]);
    }

    fn compile(&mut self, device: &wgpu::Device, id: u32, wgsl: &Wgsl) {
        const LABEL: &str = "Urivf effect";
        if self.programs.contains_key(&id) {
            return;
        }
        let vertex = self
            .vertex
            .get_or_insert_with(|| module(device, "Urivf effect vertex", EFFECT_VERTEX))
            .clone();
        let mut entries = Vec::new();
        if wgsl.texture {
            entries.push(texture_entry(true));
        }
        if wgsl.sampler {
            entries.push(entry(
                1,
                wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
            ));
        }
        if wgsl.frame {
            entries.push(uniform_entry(2));
        }
        let inputs = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some(LABEL),
            entries: &entries,
        });
        let parameters = (wgsl.parameters > 0).then(|| {
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("Urivf effect parameters"),
                entries: &[uniform_entry(0)],
            })
        });
        let code = module(device, LABEL, &wgsl.source);
        let pipeline = self.pipeline(
            device,
            LABEL,
            &[Some(&inputs), parameters.as_ref()],
            &vertex,
            (&code, &wgsl.entry_point),
        );
        self.programs.insert(
            id,
            Compiled {
                pipeline,
                inputs,
                parameters,
            },
        );
    }

    /// Runs program `id` over the whole of `output`.
    pub fn run(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        (id, wgsl): (u32, &Wgsl),
        inputs: &Inputs<'_>,
        output: &wgpu::Texture,
    ) {
        self.compile(device, id, wgsl);
        let sampler = self.sampler.get_or_insert_with(|| {
            device.create_sampler(&wgpu::SamplerDescriptor {
                label: Some("Urivf effect input"),
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                ..Default::default()
            })
        });
        let compiled = &self.programs[&id];
        let texture = inputs.texture.filter(|_| wgsl.texture).map(view);
        let frame = wgsl.frame.then(|| uniform(device, queue, &inputs.frame));
        let mut entries = Vec::new();
        if let Some(texture) = &texture {
            entries.push(wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::TextureView(texture),
            });
        }
        if wgsl.sampler {
            entries.push(wgpu::BindGroupEntry {
                binding: 1,
                resource: wgpu::BindingResource::Sampler(sampler),
            });
        }
        if let Some(frame) = &frame {
            entries.push(wgpu::BindGroupEntry {
                binding: 2,
                resource: frame.as_entire_binding(),
            });
        }
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Urivf effect inputs"),
            layout: &compiled.inputs,
            entries: &entries,
        });
        let parameters = compiled.parameters.as_ref().map(|layout| {
            let buffer = uniform(device, queue, &inputs.parameters);
            device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("Urivf effect parameters"),
                layout,
                entries: &[wgpu::BindGroupEntry {
                    binding: 0,
                    resource: buffer.as_entire_binding(),
                }],
            })
        });
        let mut groups = vec![&group];
        groups.extend(&parameters);
        Self::draw(
            device,
            queue,
            "Urivf effect",
            output,
            &compiled.pipeline,
            &groups,
        );
    }
}
