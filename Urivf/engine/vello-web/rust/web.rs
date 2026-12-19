// SPDX-License-Identifier: BSD-3-Clause
//! The surface the browser loader drives: one canvas, one GPU API, frames in and fences out.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fmt::Display;
use std::sync::{Arc, Mutex};

use vello_gpu::color::{AlphaColor, Srgb};
use vello_gpu::kurbo::{Affine, Rect};
use vello_gpu::{
    ClearSettings, RenderOptions, RenderTarget, RenderTargetConfig, Renderer, Resources, Scene,
    TargetInit, TextureBindings, TextureId, WebGlError, WebGlRenderOptions, WebGlRenderTarget,
    WebGlRenderer, WebGlTextureBindings,
};
use wasm_bindgen::prelude::*;
use web_sys::{HtmlCanvasElement, WebGl2RenderingContext as Gl, WebGlSync, WebGlTexture};

use crate::scene::{self, ImageInfo, Library, Placement, Raster, SceneError, Tile};
use crate::wire;

/// Changes whenever the exported functions or their arguments change.
const ABI_VERSION: u32 = 3;
/// Vello sizes its scene in `u16`.
const MAX_SCENE_DIMENSION: u32 = u16::MAX as u32;
/// Image textures, as much as CanvasKit keeps for decoded images (`webImageByteBudget`).
const IMAGE_BYTES: usize = 256 * 1024 * 1024;
/// Paragraph rasters. Rasters no frame drew lately make way for new ones.
const RASTER_BYTES: usize = 128 * 1024 * 1024;
/// Paragraph raster textures take identities above every image's.
const RASTER_TEXTURES: u64 = 1 << 32;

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
    if let SceneError::Rasters(needs) = &error {
        // The SDK rasterizes these paragraphs and submits the frame again.
        let value = fail("frame-rasters", &error);
        let list: Vec<f64> = needs
            .iter()
            .flat_map(|need| [f64::from(need.id), need.scale, need.phase])
            .collect();
        let _ = js_sys::Reflect::set(
            &value,
            &"needs".into(),
            &js_sys::Float64Array::from(list.as_slice()),
        );
        return value;
    }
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
    let reasons: js_sys::Array = unsupported
        .reasons
        .iter()
        .map(|reason| JsValue::from_str(reason))
        .collect();
    let _ = js_sys::Reflect::set(&value, &"reasons".into(), &reasons);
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
    bindings: TextureBindings,
    textures: HashMap<u64, wgpu::Texture>,
    done: Shared<Vec<f64>>,
    lost: Shared<Option<String>>,
    fault: Shared<Option<String>>,
    description: String,
}

struct WebGl {
    canvas: HtmlCanvasElement,
    renderer: WebGlRenderer,
    resources: Resources,
    bindings: WebGlTextureBindings,
    textures: HashMap<u64, WebGlTexture>,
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
    library: Library,
    /// The largest target width or height this GPU accepts.
    max_dimension: u32,
    image_bytes: usize,
    raster_bytes: usize,
    /// Counts the frames drawn, to find the rasters drawn least recently.
    frames: u64,
    next_raster_texture: u64,
    /// Raster texture bytes uploaded since the last call to `take_upload_bytes`.
    uploaded: usize,
}

impl VelloSurface {
    fn new(backend: Backend, size: (u16, u16), max_dimension: u32) -> Self {
        Self {
            backend,
            scene: Scene::new(size.0, size.1),
            library: Library::default(),
            max_dimension,
            image_bytes: 0,
            raster_bytes: 0,
            frames: 0,
            next_raster_texture: RASTER_TEXTURES,
            uploaded: 0,
        }
    }

    fn free_texture(&mut self, texture: u64) {
        match &mut self.backend {
            Backend::WebGpu(gpu) => {
                gpu.bindings.remove(TextureId(texture));
                // WebGPU frees the texture once the frames that read it are done.
                if let Some(texture) = gpu.textures.remove(&texture) {
                    texture.destroy();
                }
            }
            Backend::WebGl(gl) => {
                gl.bindings.remove(TextureId(texture));
                if let Some(texture) = gl.textures.remove(&texture) {
                    gl.renderer.gl_context().delete_texture(Some(&texture));
                }
            }
        }
    }

    /// Uploads premultiplied RGBA pixels as a texture the scene samples by `texture`.
    fn upload(
        &mut self,
        texture: u64,
        width: u32,
        height: u32,
        pixels: &[u8],
    ) -> Result<(), JsValue> {
        if width == 0 || height == 0 || width > self.max_dimension || height > self.max_dimension {
            return Err(fail(
                "image-size",
                format!(
                    "a {width}x{height} texture is outside 1..={} pixels",
                    self.max_dimension
                ),
            ));
        }
        if pixels.len() != width as usize * height as usize * 4 {
            return Err(fail(
                "image-size",
                format!(
                    "{width}x{height} pixels need {} bytes, not {}",
                    width as usize * height as usize * 4,
                    pixels.len()
                ),
            ));
        }
        match &mut self.backend {
            Backend::WebGpu(gpu) => gpu.upload(texture, width, height, pixels),
            Backend::WebGl(gl) => gl.upload(texture, width, height, pixels)?,
        }
        Ok(())
    }

    fn drop_raster(&mut self, id: u32) -> bool {
        let Some(raster) = self.library.rasters.remove(&id) else {
            return false;
        };
        self.raster_bytes -= raster.bytes;
        for tile in raster.tiles {
            self.free_texture(tile.texture);
        }
        true
    }

    /// Frees the rasters drawn least recently, not by the last frame, until `wanted` more
    /// bytes fit the budget.
    fn evict_rasters(&mut self, wanted: usize, keep: u32) {
        while self.raster_bytes + wanted > RASTER_BYTES {
            let oldest = self
                .library
                .rasters
                .iter()
                .filter(|(&id, raster)| id != keep && raster.used < self.frames)
                .min_by_key(|(_, raster)| raster.used)
                .map(|(&id, _)| id);
            match oldest {
                Some(id) => {
                    self.drop_raster(id);
                }
                None => break,
            }
        }
    }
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
    Ok(VelloSurface::new(
        Backend::WebGpu(Box::new(WebGpu {
            surface,
            device,
            queue,
            config,
            renderer,
            resources,
            bindings: TextureBindings::new(),
            textures: HashMap::new(),
            done: Shared::default(),
            lost,
            fault,
            // Browsers leave the adapter name empty unless the page may see it.
            description: format!("WebGPU {format:?} {}", info.name).trim().to_owned(),
        })),
        scene_size,
        max_dimension,
    ))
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
    let size = scene_size(canvas.width().max(1), canvas.height().max(1), max_dimension)?;
    Ok(VelloSurface::new(
        Backend::WebGl(Box::new(WebGl {
            canvas,
            renderer,
            resources,
            bindings: WebGlTextureBindings::new(),
            textures: HashMap::new(),
            fences: Vec::new(),
        })),
        size,
        max_dimension,
    ))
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
        self.library
            .pictures
            .insert(id, generation, frame)
            .map_err(|error| fail("picture-budget", error))
    }

    pub fn release_picture(&mut self, id: u32) -> bool {
        self.library.pictures.remove(id)
    }

    pub fn picture_count(&self) -> usize {
        self.library.pictures.len()
    }

    /// Keeps an image as a texture: `pixels` are premultiplied sRGB RGBA rows.
    pub fn register_image(
        &mut self,
        id: u32,
        generation: f64,
        width: u32,
        height: u32,
        pixels: &[u8],
    ) -> Result<(), JsValue> {
        if self.library.images.contains_key(&id) {
            return Err(fail("image-budget", "image identity is already registered"));
        }
        let bytes = pixels.len();
        if self.image_bytes + bytes > IMAGE_BYTES {
            return Err(fail(
                "image-budget",
                format!(
                    "image textures would hold {} bytes, more than {IMAGE_BYTES}",
                    self.image_bytes + bytes
                ),
            ));
        }
        self.upload(u64::from(id), width, height, pixels)?;
        self.image_bytes += bytes;
        self.library.images.insert(
            id,
            ImageInfo {
                generation,
                width,
                height,
                texture: u64::from(id),
            },
        );
        Ok(())
    }

    pub fn release_image(&mut self, id: u32) -> bool {
        let Some(image) = self.library.images.remove(&id) else {
            return false;
        };
        self.image_bytes -= image.width as usize * image.height as usize * 4;
        self.free_texture(image.texture);
        true
    }

    /// Keeps a paragraph raster drawn at `scale` pixels per unit and `phase` pixels right,
    /// replacing the one before. Raster pixel (0, 0) is the paragraph's local point (`left`,
    /// `top`). `tiles` holds `x, y, width, height` for each tile; `pixels` their premultiplied
    /// RGBA rows in turn.
    #[allow(clippy::too_many_arguments)]
    pub fn register_paragraph(
        &mut self,
        id: u32,
        generation: f64,
        scale: f64,
        phase: f64,
        left: f64,
        top: f64,
        tiles: &[f64],
        pixels: &[u8],
    ) -> Result<(), JsValue> {
        if !(scale.is_finite()
            && scale > 0.0
            && (0.0..1.0).contains(&phase)
            && left.is_finite()
            && top.is_finite())
            || tiles.len() % 4 != 0
        {
            return Err(fail("image-size", "invalid paragraph raster placement"));
        }
        let bytes = pixels.len();
        if bytes > RASTER_BYTES {
            return Err(fail(
                "raster-budget",
                format!("a paragraph raster of {bytes} bytes exceeds {RASTER_BYTES}"),
            ));
        }
        self.drop_raster(id);
        self.evict_rasters(bytes, id);
        if self.raster_bytes + bytes > RASTER_BYTES {
            return Err(fail(
                "raster-budget",
                format!(
                    "paragraph rasters drawn by one frame would hold more than {RASTER_BYTES} bytes"
                ),
            ));
        }
        let mut placed = Vec::with_capacity(tiles.len() / 4);
        let mut at = 0;
        for tile in tiles.chunks_exact(4) {
            let [x, y, width, height] = [tile[0], tile[1], tile[2], tile[3]].map(|v| v as u32);
            let size = width as usize * height as usize * 4;
            let Some(rows) = pixels.get(at..at + size) else {
                for tile in &placed {
                    let tile: &Tile = tile;
                    self.free_texture(tile.texture);
                }
                return Err(fail("image-size", "paragraph raster pixels end early"));
            };
            let texture = self.next_raster_texture;
            self.next_raster_texture += 1;
            if let Err(error) = self.upload(texture, width, height, rows) {
                for tile in &placed {
                    let tile: &Tile = tile;
                    self.free_texture(tile.texture);
                }
                return Err(error);
            }
            placed.push(Tile {
                texture,
                x,
                y,
                width,
                height,
            });
            at += size;
        }
        self.raster_bytes += bytes;
        self.uploaded += bytes;
        self.library.rasters.insert(
            id,
            Raster {
                generation,
                scale,
                phase,
                left,
                top,
                tiles: placed,
                bytes,
                used: self.frames,
            },
        );
        Ok(())
    }

    pub fn release_paragraph(&mut self, id: u32) -> bool {
        self.drop_raster(id)
    }

    /// `[image textures, image bytes, paragraph rasters, raster bytes, raster bytes uploaded
    /// since the last call]`.
    pub fn take_texture_stats(&mut self) -> Vec<f64> {
        let uploaded = std::mem::take(&mut self.uploaded);
        vec![
            self.library.images.len() as f64,
            self.image_bytes as f64,
            self.library.rasters.len() as f64,
            self.raster_bytes as f64,
            uploaded as f64,
        ]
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
            &self.library,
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
        self.frames += 1;
        for id in &outcome.paragraphs {
            if let Some(raster) = self.library.rasters.get_mut(id) {
                raster.used = self.frames;
            }
        }
        Ok(vec![
            sequence,
            f64::from(outcome.drawn),
            outcome.paragraphs.len() as f64,
        ])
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
    fn upload(&mut self, id: u64, width: u32, height: u32, pixels: &[u8]) {
        let size = wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Urivf Vello image"),
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            // The scene samples sRGB-encoded values without conversion, as it draws them.
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            pixels,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(width * 4),
                rows_per_image: Some(height),
            },
            size,
        );
        self.bindings.insert(
            TextureId(id),
            texture.create_view(&wgpu::TextureViewDescriptor::default()),
        );
        self.textures.insert(id, texture);
    }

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
                &self.bindings,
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
    fn upload(&mut self, id: u64, width: u32, height: u32, pixels: &[u8]) -> Result<(), JsValue> {
        let gl = self.renderer.gl_context();
        let texture = gl
            .create_texture()
            .ok_or_else(|| fail("surface-lost", "WebGL2 could not create a texture"))?;
        // Leave the unit's binding as Vello set it.
        let previous = gl
            .get_parameter(Gl::TEXTURE_BINDING_2D)
            .ok()
            .and_then(|value| value.dyn_into::<WebGlTexture>().ok());
        gl.bind_texture(Gl::TEXTURE_2D, Some(&texture));
        gl.tex_storage_2d(Gl::TEXTURE_2D, 1, Gl::RGBA8, width as i32, height as i32);
        let result = gl.tex_sub_image_2d_with_i32_and_i32_and_u32_and_type_and_opt_u8_array(
            Gl::TEXTURE_2D,
            0,
            0,
            0,
            width as i32,
            height as i32,
            Gl::RGBA,
            Gl::UNSIGNED_BYTE,
            Some(pixels),
        );
        for (name, value) in [
            (Gl::TEXTURE_MIN_FILTER, Gl::LINEAR),
            (Gl::TEXTURE_MAG_FILTER, Gl::LINEAR),
            (Gl::TEXTURE_WRAP_S, Gl::CLAMP_TO_EDGE),
            (Gl::TEXTURE_WRAP_T, Gl::CLAMP_TO_EDGE),
        ] {
            gl.tex_parameteri(Gl::TEXTURE_2D, name, value as i32);
        }
        gl.bind_texture(Gl::TEXTURE_2D, previous.as_ref());
        if let Err(error) = result {
            gl.delete_texture(Some(&texture));
            return Err(fail(
                "image-size",
                format!("WebGL2 texture upload: {error:?}"),
            ));
        }
        // Vello's WebGL2 bindings hold sizes in u16; `upload` bounded them by the GPU's.
        self.bindings
            .insert(TextureId(id), texture.clone(), width as u16, height as u16);
        self.textures.insert(id, texture);
        Ok(())
    }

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
                &self.bindings,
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
