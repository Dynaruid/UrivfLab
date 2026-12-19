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

use crate::scene::{self, Pictures, Placement, SceneError};
use crate::wire;

/// Changes whenever the exported functions or their arguments change.
const ABI_VERSION: u32 = 2;
/// Vello sizes its scene in `u16`.
const MAX_SCENE_DIMENSION: u32 = u16::MAX as u32;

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

fn numbers(values: impl IntoIterator<Item = u32>) -> js_sys::Array {
    values.into_iter().map(JsValue::from).collect()
}

fn scene_failure(error: SceneError) -> JsValue {
    let SceneError::Unsupported(unsupported) = &error else {
        return fail("frame-scene", error);
    };
    // The SDK reports the refused opcodes and where the first one sits.
    let value = fail("frame-unsupported", &error);
    let _ = js_sys::Reflect::set(&value, &"opcodes".into(), &numbers(unsupported.opcodes()));
    let _ = js_sys::Reflect::set(
        &value,
        &"pictures".into(),
        &numbers(unsupported.pictures.iter().copied()),
    );
    let _ = js_sys::Reflect::set(&value, &"count".into(), &unsupported.count.into());
    value
}

fn decode(bytes: &[u8]) -> Result<wire::Frame, JsValue> {
    wire::decode(bytes).map_err(|error| fail("frame-decode", error))
}

/// Checks a Web frame the way a submit does and describes it:
/// `[records, commands, first opcode of each command...]`.
#[wasm_bindgen]
pub fn inspect_frame(bytes: &[u8]) -> Result<Vec<f64>, JsValue> {
    let frame = decode(bytes)?;
    let mut summary = vec![frame.records.len() as f64, frame.commands.len() as f64];
    summary.extend(
        frame
            .commands
            .iter()
            .map(|command| f64::from(frame.records[command.head].op)),
    );
    Ok(summary)
}

fn global(name: &str) -> JsValue {
    js_sys::Reflect::get(&js_sys::global(), &name.into()).unwrap_or(JsValue::UNDEFINED)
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
    /// The largest target width or height this GPU accepts.
    max_dimension: u32,
}

/// Opens the canvas with the browser's WebGPU. The canvas must not have another context.
#[wasm_bindgen]
pub async fn open_webgpu(canvas: HtmlCanvasElement) -> Result<VelloSurface, JsValue> {
    if global("isSecureContext").as_bool() == Some(false) {
        return Err(fail(
            "webgpu-unavailable",
            "WebGPU needs a secure context (HTTPS or localhost)",
        ));
    }
    let navigator = global("navigator");
    let has_gpu = js_sys::Reflect::get(&navigator, &"gpu".into())
        .map(|gpu| !gpu.is_undefined() && !gpu.is_null())
        .unwrap_or(false);
    if !has_gpu {
        return Err(fail(
            "webgpu-unavailable",
            "this browser does not expose navigator.gpu",
        ));
    }
    let width = canvas.width().max(1);
    let height = canvas.height().max(1);
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    // Only the browser's WebGPU: this crate builds wgpu without its WebGL2 fallback, and a
    // WebGPU profile must not end up drawing through GL.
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
            // The default texture size limit is 8192; take what the adapter offers.
            required_limits: wgpu::Limits::default().using_resolution(adapter.limits()),
            ..Default::default()
        })
        .await
        .map_err(|error| fail("webgpu-device", error))?;

    let capabilities = surface.get_capabilities(&adapter);
    // Vello writes sRGB-encoded values, as CanvasKit does, into a plain 8-bit target.
    let format = capabilities
        .formats
        .iter()
        .copied()
        .find(|format| {
            matches!(
                format,
                wgpu::TextureFormat::Bgra8Unorm | wgpu::TextureFormat::Rgba8Unorm
            )
        })
        .ok_or_else(|| {
            fail(
                "webgpu-surface",
                format!(
                    "the canvas offers no 8-bit unorm format: {:?}",
                    capabilities.formats
                ),
            )
        })?;
    if !capabilities
        .alpha_modes
        .contains(&wgpu::CompositeAlphaMode::PreMultiplied)
    {
        return Err(fail(
            "webgpu-surface",
            "the canvas cannot composite premultiplied alpha",
        ));
    }
    let mut config = surface
        .get_default_config(&adapter, width, height)
        .ok_or_else(|| fail("webgpu-surface", "the adapter cannot present to the canvas"))?;
    config.format = format;
    config.alpha_mode = wgpu::CompositeAlphaMode::PreMultiplied;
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

    let max_dimension = device
        .limits()
        .max_texture_dimension_2d
        .min(MAX_SCENE_DIMENSION);
    let scene_size = scene_size(width, height, max_dimension)?;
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
        max_dimension,
    })
}

/// Opens the canvas with WebGL2. The canvas must not have a context of another kind. Vello
/// creates its own context, so it shares no GL state with CanvasKit.
#[wasm_bindgen]
pub fn open_webgl2(canvas: HtmlCanvasElement) -> Result<VelloSurface, JsValue> {
    let (renderer, resources) = WebGlRenderer::new(&canvas).map_err(|error| match error {
        WebGlError::ContextUnavailable => fail("webgl2-context", error),
        other => fail("webgl2-renderer", other),
    })?;
    let gl = renderer.gl_context();
    let parameter = |name| {
        gl.get_parameter(name)
            .ok()
            .and_then(|value| value.as_f64())
            .unwrap_or(0.0) as u32
    };
    // A drawing buffer larger than the viewport limit shrinks without notice.
    let viewport = gl
        .get_parameter(Gl::MAX_VIEWPORT_DIMS)
        .ok()
        .map(|value| js_sys::Int32Array::from(value).to_vec())
        .unwrap_or_default();
    let max_dimension = [
        parameter(Gl::MAX_TEXTURE_SIZE),
        parameter(Gl::MAX_RENDERBUFFER_SIZE),
        viewport.first().copied().unwrap_or(0).max(0) as u32,
        viewport.get(1).copied().unwrap_or(0).max(0) as u32,
        MAX_SCENE_DIMENSION,
    ]
    .into_iter()
    .min()
    .unwrap_or(0);
    let (width, height) = scene_size(canvas.width().max(1), canvas.height().max(1), max_dimension)?;
    Ok(VelloSurface {
        backend: Backend::WebGl(Box::new(WebGl {
            canvas,
            renderer,
            resources,
            fences: Vec::new(),
        })),
        scene: Scene::new(width, height),
        pictures: Pictures::default(),
        max_dimension,
    })
}

fn scene_size(width: u32, height: u32, max: u32) -> Result<(u16, u16), JsValue> {
    if width == 0 || height == 0 || width > max || height > max {
        return Err(fail(
            "frame-size",
            format!("a {width}x{height} target is outside 1..={max} pixels"),
        ));
    }
    Ok((width as u16, height as u16))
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

    pub fn max_dimension(&self) -> u32 {
        self.max_dimension
    }

    /// Keeps the commands of a picture so later frames can draw it by identity.
    pub fn register_picture(
        &mut self,
        id: u32,
        generation: f64,
        bytes: &[u8],
    ) -> Result<(), JsValue> {
        let frame = decode(bytes)?;
        self.pictures
            .insert(id, generation, frame)
            .map_err(|error| fail("picture-budget", error))
    }

    pub fn release_picture(&mut self, id: u32) -> bool {
        self.pictures.remove(id)
    }

    pub fn picture_count(&self) -> usize {
        self.pictures.len()
    }

    /// Draws one frame into a `width` by `height` pixel target.
    ///
    /// The frame covers `left..right` and `0..bottom` of the target, `scale` pixels per frame
    /// unit; the rest of the target stays transparent. Returns `[sequence, drawn]`.
    ///
    /// Every error before the GPU receives the frame has its own stage. `frame-fence` is the
    /// one failure after WebGL2 received the commands.
    #[allow(clippy::too_many_arguments)]
    pub fn submit(
        &mut self,
        bytes: &[u8],
        width: u32,
        height: u32,
        left: u32,
        right: u32,
        bottom: u32,
        scale: f64,
    ) -> Result<Vec<f64>, JsValue> {
        if let Some(reason) = self.lost() {
            return Err(fail("surface-lost", reason));
        }
        let frame = decode(bytes)?;
        let size = scene_size(width, height, self.max_dimension)?;
        if !(scale.is_finite() && scale > 0.0) || left >= right || right > width || bottom > height
        {
            return Err(fail(
                "frame-size",
                format!(
                    "content {left}..{right} x 0..{bottom} at scale {scale} does not fit {width}x{height}"
                ),
            ));
        }
        if (self.scene.width(), self.scene.height()) != size {
            self.scene = Scene::new(size.0, size.1);
        } else {
            self.scene.reset();
        }
        let content = Rect::new(f64::from(left), 0.0, f64::from(right), f64::from(bottom));
        let outcome = scene::build(
            &frame,
            &self.pictures,
            Placement {
                transform: Affine::translate((f64::from(left), 0.0)) * Affine::scale(scale),
                content,
                whole: content == Rect::new(0.0, 0.0, f64::from(width), f64::from(height)),
            },
            &mut self.scene,
        )
        .map_err(scene_failure)?;
        let clear = outcome.clear.map_or(AlphaColor::TRANSPARENT, |argb| {
            let [a, r, g, b] = argb.to_be_bytes();
            AlphaColor::from_rgba8(r, g, b, a)
        });
        let sequence = frame.header.sequence;
        match &mut self.backend {
            Backend::WebGpu(gpu) => gpu.render(&self.scene, width, height, clear, sequence)?,
            Backend::WebGl(gl) => gl.render(&self.scene, width, height, clear, sequence)?,
        }
        Ok(vec![sequence, f64::from(outcome.drawn)])
    }

    /// Sequences of the frames the GPU has finished since the last call.
    pub fn poll(&mut self) -> Vec<f64> {
        match &mut self.backend {
            Backend::WebGpu(gpu) => std::mem::take(&mut *gpu.done.lock().unwrap()),
            Backend::WebGl(gl) => gl.poll(),
        }
    }

    /// Waits for WebGL2 to finish its commands. WebGPU cannot wait; its work completes on its
    /// own after the surface is released.
    pub fn finish(&self) {
        if let Backend::WebGl(gl) = &self.backend {
            gl.renderer.gl_context().finish();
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
    fn acquire(&mut self) -> Result<wgpu::SurfaceTexture, JsValue> {
        // A canvas resized behind wgpu's back reports an outdated configuration once.
        for _ in 0..2 {
            match self.surface.get_current_texture() {
                wgpu::CurrentSurfaceTexture::Success(texture)
                | wgpu::CurrentSurfaceTexture::Suboptimal(texture) => return Ok(texture),
                wgpu::CurrentSurfaceTexture::Outdated => {
                    self.surface.configure(&self.device, &self.config)
                }
                other => return Err(fail("surface-lost", format!("canvas texture: {other:?}"))),
            }
        }
        Err(fail("surface-lost", "canvas texture stays outdated"))
    }

    fn render(
        &mut self,
        scene: &Scene,
        width: u32,
        height: u32,
        clear: AlphaColor<Srgb>,
        sequence: f64,
    ) -> Result<(), JsValue> {
        if (self.config.width, self.config.height) != (width, height) {
            // Configuring also sizes the canvas backing store.
            self.config.width = width;
            self.config.height = height;
            self.surface.configure(&self.device, &self.config);
        }
        let texture = self.acquire()?;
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
            // A lost context dropped the commands with it.
            None if gl.is_context_lost() => {
                Err(fail("surface-lost", "the WebGL2 context was lost"))
            }
            None => Err(fail(
                "frame-fence",
                "WebGL2 received the frame but could not create its fence",
            )),
        }
    }

    fn poll(&mut self) -> Vec<f64> {
        let gl = self.renderer.gl_context();
        let lost = gl.is_context_lost();
        let mut done = Vec::new();
        // Fences signal in submission order, so stop at the first one still pending. A lost
        // context reports nothing: its frames were discarded, not completed.
        while let Some((sequence, fence)) = self.fences.first() {
            if lost {
                self.fences.clear();
                break;
            }
            let status = gl.client_wait_sync_with_u32(fence, 0, 0);
            if status == Gl::TIMEOUT_EXPIRED {
                break;
            }
            if status == Gl::WAIT_FAILED {
                // Leave it pending; the SDK reports a frame that never completes.
                break;
            }
            gl.delete_sync(Some(fence));
            done.push(*sequence);
            self.fences.remove(0);
        }
        done
    }
}
