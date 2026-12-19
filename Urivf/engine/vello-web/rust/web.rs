// SPDX-License-Identifier: BSD-3-Clause
//! The surface the browser loader drives: one canvas, one GPU API, frames in and fences out.

use std::cell::RefCell;
use std::fmt::Display;
use std::sync::{Arc, Mutex};

use vello_gpu::color::{AlphaColor, Srgb};
use vello_gpu::kurbo::{Affine, Rect};
use vello_gpu::{
    ClearSettings, RenderOptions, RenderTarget, RenderTargetConfig, Renderer, Resources, Scene,
    TargetInit, TextureBindings, WebGlError, WebGlRenderOptions, WebGlRenderTarget, WebGlRenderer,
    WebGlTextureBindings,
};
use wasm_bindgen::prelude::*;
use web_sys::{HtmlCanvasElement, WebGl2RenderingContext as Gl, WebGlSync};

use crate::scene::{self, Pictures};
use crate::wire;

/// Changes whenever the exported functions or their arguments change.
const ABI_VERSION: u32 = 1;

thread_local! {
    static LAST_PANIC: RefCell<Option<String>> = const { RefCell::new(None) };
}

#[wasm_bindgen(start)]
fn start() {
    // A panic leaves JavaScript with a bare `unreachable` trap. Keep the message for the loader.
    std::panic::set_hook(Box::new(|info| {
        LAST_PANIC.with(|slot| *slot.borrow_mut() = Some(info.to_string()));
    }));
}

#[wasm_bindgen]
pub fn abi_version() -> u32 {
    ABI_VERSION
}

/// The message of the panic that trapped the module, if one did.
#[wasm_bindgen]
pub fn take_panic() -> Option<String> {
    LAST_PANIC.with(|slot| slot.borrow_mut().take())
}

/// A JavaScript `Error` whose `stage` names the step that failed.
fn fail(stage: &str, detail: impl Display) -> JsValue {
    let error = js_sys::Error::new(&detail.to_string());
    let _ = js_sys::Reflect::set(&error, &"stage".into(), &stage.into());
    error.into()
}

fn color(argb: u32) -> AlphaColor<Srgb> {
    let [a, r, g, b] = argb.to_be_bytes();
    AlphaColor::from_rgba8(r, g, b, a)
}

fn browser_has_webgpu() -> bool {
    js_sys::Reflect::get(&js_sys::global(), &"navigator".into())
        .and_then(|navigator| js_sys::Reflect::get(&navigator, &"gpu".into()))
        .map(|gpu| !gpu.is_undefined() && !gpu.is_null())
        .unwrap_or(false)
}

type Shared<T> = Arc<Mutex<T>>;

struct WebGpu {
    surface: wgpu::Surface<'static>,
    device: wgpu::Device,
    queue: wgpu::Queue,
    config: wgpu::SurfaceConfiguration,
    renderer: Renderer,
    resources: Resources,
    done: Shared<Vec<f64>>,
    lost: Shared<Option<String>>,
    fault: Shared<Option<String>>,
    description: String,
}

struct WebGl {
    canvas: HtmlCanvasElement,
    renderer: WebGlRenderer,
    resources: Resources,
    fences: Vec<(f64, WebGlSync)>,
}

enum Backend {
    WebGpu(Box<WebGpu>),
    WebGl(Box<WebGl>),
}

#[wasm_bindgen]
pub struct VelloSurface {
    backend: Backend,
    scene: Scene,
    pictures: Pictures,
}

/// Opens the canvas with the browser's WebGPU. The canvas must not have another context.
#[wasm_bindgen]
pub async fn open_webgpu(canvas: HtmlCanvasElement) -> Result<VelloSurface, JsValue> {
    if !browser_has_webgpu() {
        return Err(fail(
            "webgpu-unavailable",
            "this browser does not expose navigator.gpu",
        ));
    }
    let width = canvas.width().max(1);
    let height = canvas.height().max(1);
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = wgpu::Backends::BROWSER_WEBGPU;
    let instance = wgpu::Instance::new(descriptor);
    let surface = instance
        .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
        .map_err(|error| fail("webgpu-surface", error))?;
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            compatible_surface: Some(&surface),
            ..Default::default()
        })
        .await
        .map_err(|error| fail("webgpu-adapter", error))?;
    let (device, queue) = adapter
        .request_device(&wgpu::DeviceDescriptor {
            label: Some("Urivf Vello"),
            ..Default::default()
        })
        .await
        .map_err(|error| fail("webgpu-device", error))?;

    let capabilities = surface.get_capabilities(&adapter);
    let format = capabilities
        .formats
        .iter()
        .copied()
        .find(|format| !format.is_srgb())
        .or_else(|| capabilities.formats.first().copied())
        .ok_or_else(|| fail("webgpu-surface", "the canvas offers no texture format"))?;
    let mut config = surface
        .get_default_config(&adapter, width, height)
        .ok_or_else(|| fail("webgpu-surface", "the adapter cannot present to the canvas"))?;
    config.format = format;
    if capabilities
        .alpha_modes
        .contains(&wgpu::CompositeAlphaMode::PreMultiplied)
    {
        config.alpha_mode = wgpu::CompositeAlphaMode::PreMultiplied;
    }
    surface.configure(&device, &config);

    let lost = Shared::<Option<String>>::default();
    let fault = Shared::<Option<String>>::default();
    let slot = lost.clone();
    device.set_device_lost_callback(move |reason, message| {
        *slot.lock().unwrap() = Some(format!("{reason:?}: {message}"));
    });
    let slot = fault.clone();
    device.on_uncaptured_error(Arc::new(move |error: wgpu::Error| {
        slot.lock().unwrap().get_or_insert(error.to_string());
    }));

    let scene_size = scene_size(width, height)?;
    let (renderer, resources) = Renderer::new(
        &device,
        &queue,
        &RenderTargetConfig {
            format,
            width: scene_size.0,
            height: scene_size.1,
        },
    );
    let info = adapter.get_info();
    Ok(VelloSurface {
        backend: Backend::WebGpu(Box::new(WebGpu {
            surface,
            device,
            queue,
            config,
            renderer,
            resources,
            done: Shared::default(),
            lost,
            fault,
            // Browsers leave the adapter name empty unless the page may see it.
            description: format!("WebGPU {format:?} {}", info.name).trim().to_owned(),
        })),
        scene: Scene::new(scene_size.0, scene_size.1),
        pictures: Pictures::default(),
    })
}

/// Opens the canvas with WebGL2. The canvas must not have a context of another kind.
#[wasm_bindgen]
pub fn open_webgl2(canvas: HtmlCanvasElement) -> Result<VelloSurface, JsValue> {
    let (renderer, resources) = WebGlRenderer::new(&canvas).map_err(|error| match error {
        WebGlError::ContextUnavailable => fail("webgl2-context", error),
        other => fail("webgl2-renderer", other),
    })?;
    let (width, height) = scene_size(canvas.width().max(1), canvas.height().max(1))?;
    Ok(VelloSurface {
        backend: Backend::WebGl(Box::new(WebGl {
            canvas,
            renderer,
            resources,
            fences: Vec::new(),
        })),
        scene: Scene::new(width, height),
        pictures: Pictures::default(),
    })
}

fn scene_size(width: u32, height: u32) -> Result<(u16, u16), JsValue> {
    match (u16::try_from(width), u16::try_from(height)) {
        (Ok(width), Ok(height)) if width > 0 && height > 0 => Ok((width, height)),
        _ => Err(fail(
            "frame-size",
            format!("a {width}x{height} target is outside 1..=65535 pixels"),
        )),
    }
}

#[wasm_bindgen]
impl VelloSurface {
    /// `webgpu` or `webgl2`.
    pub fn api(&self) -> String {
        match self.backend {
            Backend::WebGpu(_) => "webgpu",
            Backend::WebGl(_) => "webgl2",
        }
        .to_owned()
    }

    pub fn describe(&self) -> String {
        match &self.backend {
            Backend::WebGpu(gpu) => gpu.description.clone(),
            Backend::WebGl(gl) => gl
                .renderer
                .gl_context()
                .get_parameter(Gl::VERSION)
                .ok()
                .and_then(|value| value.as_string())
                .unwrap_or_default(),
        }
    }

    /// Keeps the commands of a picture so later frames can draw it by identity.
    pub fn register_picture(
        &mut self,
        id: u32,
        generation: f64,
        bytes: &[u8],
    ) -> Result<(), JsValue> {
        let frame = wire::decode(bytes).map_err(|error| fail("frame-decode", error))?;
        self.pictures.insert(id, generation, frame.records);
        Ok(())
    }

    pub fn release_picture(&mut self, id: u32) -> bool {
        self.pictures.remove(id)
    }

    pub fn picture_count(&self) -> usize {
        self.pictures.len()
    }

    /// Draws one frame into a `width` by `height` pixel target.
    ///
    /// `scale` maps frame coordinates to pixels and `left` shifts them right. Returns
    /// `[sequence, drawn, unsupported, unsupported opcode bits 0..32, bits 32..64]`.
    pub fn submit(
        &mut self,
        bytes: &[u8],
        width: u32,
        height: u32,
        scale: f64,
        left: f64,
    ) -> Result<Vec<f64>, JsValue> {
        if let Some(reason) = self.lost() {
            return Err(fail("surface-lost", reason));
        }
        let frame = wire::decode(bytes).map_err(|error| fail("frame-decode", error))?;
        let size = scene_size(width, height)?;
        if !(scale.is_finite() && scale > 0.0 && left.is_finite()) {
            return Err(fail("frame-size", "scale and offset must be finite"));
        }
        if (self.scene.width(), self.scene.height()) != size {
            self.scene = Scene::new(size.0, size.1);
        } else {
            self.scene.reset();
        }
        let outcome = scene::build(
            &frame.records,
            &self.pictures,
            Affine::translate((left, 0.0)) * Affine::scale(scale),
            Rect::new(0.0, 0.0, f64::from(width), f64::from(height)),
            &mut self.scene,
        )
        .map_err(|error| fail("frame-scene", error))?;
        let clear = outcome.clear.map_or(AlphaColor::TRANSPARENT, color);
        let sequence = frame.header.sequence;
        match &mut self.backend {
            Backend::WebGpu(gpu) => gpu.render(&self.scene, width, height, clear, sequence)?,
            Backend::WebGl(gl) => gl.render(&self.scene, width, height, clear, sequence)?,
        }
        Ok(vec![
            sequence,
            f64::from(outcome.drawn),
            f64::from(outcome.unsupported),
            f64::from(outcome.unsupported_ops as u32),
            f64::from((outcome.unsupported_ops >> 32) as u32),
        ])
    }

    /// Sequences of the frames the GPU has finished since the last call.
    pub fn poll(&mut self) -> Vec<f64> {
        match &mut self.backend {
            Backend::WebGpu(gpu) => std::mem::take(&mut *gpu.done.lock().unwrap()),
            Backend::WebGl(gl) => gl.poll(),
        }
    }

    /// Why the surface can no longer draw, once the GPU device or context is gone.
    pub fn lost(&self) -> Option<String> {
        match &self.backend {
            Backend::WebGpu(gpu) => gpu.lost.lock().unwrap().clone(),
            Backend::WebGl(gl) => gl
                .renderer
                .gl_context()
                .is_context_lost()
                .then(|| "the WebGL2 context was lost".to_owned()),
        }
    }

    /// The first GPU error reported since the last call. WebGPU reports these after the submit.
    pub fn take_fault(&mut self) -> Option<String> {
        match &self.backend {
            Backend::WebGpu(gpu) => gpu.fault.lock().unwrap().take(),
            Backend::WebGl(_) => None,
        }
    }
}

impl WebGpu {
    fn render(
        &mut self,
        scene: &Scene,
        width: u32,
        height: u32,
        clear: AlphaColor<Srgb>,
        sequence: f64,
    ) -> Result<(), JsValue> {
        if (self.config.width, self.config.height) != (width, height) {
            self.config.width = width;
            self.config.height = height;
            self.surface.configure(&self.device, &self.config);
        }
        let texture = match self.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(texture)
            | wgpu::CurrentSurfaceTexture::Suboptimal(texture) => texture,
            other => return Err(fail("surface-lost", format!("canvas texture: {other:?}"))),
        };
        let view = texture
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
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
                &mut self.resources,
                &mut encoder,
                RenderTarget {
                    view: &view,
                    depth_view: None,
                },
                &TextureBindings::new(),
                options,
            )
            .map_err(|error| fail("frame-render", error))?;
        self.queue.submit([encoder.finish()]);
        let done = self.done.clone();
        self.queue
            .on_submitted_work_done(move || done.lock().unwrap().push(sequence));
        self.queue.present(texture);
        Ok(())
    }
}

impl WebGl {
    fn render(
        &mut self,
        scene: &Scene,
        width: u32,
        height: u32,
        clear: AlphaColor<Srgb>,
        sequence: f64,
    ) -> Result<(), JsValue> {
        if self.canvas.width() != width {
            self.canvas.set_width(width);
        }
        if self.canvas.height() != height {
            self.canvas.set_height(height);
        }
        let mut options = WebGlRenderOptions::default();
        options.clear_color = clear;
        self.renderer
            .render(
                scene,
                &mut self.resources,
                WebGlRenderTarget::DrawingBuffer,
                &WebGlTextureBindings::new(),
                options,
            )
            .map_err(|error| fail("frame-render", error))?;
        let gl = self.renderer.gl_context();
        match gl.fence_sync(Gl::SYNC_GPU_COMMANDS_COMPLETE, 0) {
            Some(fence) => {
                gl.flush();
                self.fences.push((sequence, fence));
                Ok(())
            }
            None => Err(fail("surface-lost", "WebGL2 could not create a fence")),
        }
    }

    fn poll(&mut self) -> Vec<f64> {
        let gl = self.renderer.gl_context();
        let lost = gl.is_context_lost();
        let mut done = Vec::new();
        // Fences signal in submission order, so stop at the first one still pending.
        while let Some((sequence, fence)) = self.fences.first() {
            let status = if lost {
                Gl::WAIT_FAILED
            } else {
                gl.client_wait_sync_with_u32(fence, 0, 0)
            };
            if status == Gl::TIMEOUT_EXPIRED {
                break;
            }
            gl.delete_sync(Some(fence));
            done.push(*sequence);
            self.fences.remove(0);
        }
        done
    }
}
