// SPDX-License-Identifier: BSD-3-Clause
//! The surface the browser loader drives: one canvas, one wgpu backend, frames in and their
//! completions out.
//!
//! A surface is opened for one browser API, WebGPU or WebGL2, and wgpu is told to use that one
//! and no other. Everything after the device exists is the same code for both.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fmt::Display;
use std::sync::{Arc, Mutex};

use vello_gpu::kurbo::{Affine, Rect};
use vello_gpu::{RenderSize, RenderTargetConfig, Renderer, Resources, TextureBindings, TextureId};
use wasm_bindgen::prelude::*;
use web_sys::{HtmlCanvasElement, WebGl2RenderingContext as Gl};

use crate::effect::{Program, Wgsl};
use crate::passes::{self, GpuFrame, GpuPasses};
use crate::plan::{Plan, Planner, MAX_PASSES};
use crate::resources::VelloResources;
use crate::scene::{self, ImageInfo, Library, Placement, Raster, SceneError, Tile};
use crate::wire;

/// Changes whenever the exported functions or their arguments change.
const ABI_VERSION: u32 = 6;
/// Effect programs a surface holds, the SDK's own included.
const MAX_PROGRAMS: usize = 256;
/// Vello sizes its scene in `u16`.
const MAX_SCENE_DIMENSION: u32 = u16::MAX as u32;
/// Image textures, captures included, as much as CanvasKit keeps for decoded images
/// (`webImageByteBudget`).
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
pub(crate) fn fail(stage: &str, detail: impl Display) -> JsValue {
    let error = js_sys::Error::new(&detail.to_string());
    let _ = js_sys::Reflect::set(&error, &"stage".into(), &stage.into());
    error.into()
}

fn numbers(values: impl IntoIterator<Item = u32>) -> js_sys::Array {
    values.into_iter().map(JsValue::from).collect()
}

fn scene_failure(error: SceneError) -> JsValue {
    if let SceneError::Rasters(needs, _) = &error {
        // The SDK rasterizes these paragraphs and submits the frame again. Each need is
        // `id, scale, phase, left, top, right, bottom, cell count`, then the cells' columns
        // and rows.
        let value = fail("frame-rasters", &error);
        let mut list: Vec<f64> = Vec::new();
        for need in needs {
            let v = need.visible;
            list.extend([f64::from(need.id), need.scale, need.phase, v.x0, v.y0, v.x1, v.y1]);
            list.push(need.cells.len() as f64);
            for [column, row] in &need.cells {
                list.extend([f64::from(*column), f64::from(*row)]);
            }
        }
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

/// The browser API a profile draws with.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Api {
    WebGpu,
    WebGl2,
}

impl Api {
    fn name(self) -> &'static str {
        match self {
            Self::WebGpu => "webgpu",
            Self::WebGl2 => "webgl2",
        }
    }

    /// The one wgpu backend an instance of this profile may use.
    fn backends(self) -> wgpu::Backends {
        match self {
            Self::WebGpu => wgpu::Backends::BROWSER_WEBGPU,
            Self::WebGl2 => wgpu::Backends::GL,
        }
    }

    fn backend(self) -> wgpu::Backend {
        match self {
            Self::WebGpu => wgpu::Backend::BrowserWebGpu,
            Self::WebGl2 => wgpu::Backend::Gl,
        }
    }

    /// The failure stage of a step of opening, such as `webgl2-adapter`.
    fn stage(self, step: &str) -> String {
        format!("{}-{step}", self.name())
    }
}

/// The name a profile gives the browser API a wgpu backend draws with.
fn backend_name(backend: wgpu::Backend) -> String {
    match backend {
        wgpu::Backend::BrowserWebGpu => "webgpu".to_owned(),
        wgpu::Backend::Gl => "webgl2".to_owned(),
        other => format!("{other:?}").to_lowercase(),
    }
}

/// One canvas and the wgpu device that draws on it.
struct Gpu {
    api: Api,
    surface: wgpu::Surface<'static>,
    device: wgpu::Device,
    queue: wgpu::Queue,
    config: wgpu::SurfaceConfiguration,
    renderer: Renderer,
    resources: Resources,
    bindings: TextureBindings,
    textures: HashMap<u64, wgpu::Texture>,
    passes: GpuPasses,
    /// The depth buffer of the canvas pass, as large as the canvas.
    depth: wgpu::TextureView,
    /// Sequences of the frames whose last submit the GPU has finished.
    done: Shared<Vec<f64>>,
    lost: Shared<Option<String>>,
    fault: Shared<Option<String>>,
    /// The WebGL2 context wgpu draws with. Nothing but this tells that it is lost.
    context: Option<Gl>,
    /// The backend of the adapter wgpu chose, which opening checked against `api`.
    backend: wgpu::Backend,
    description: String,
}

#[wasm_bindgen]
pub struct VelloSurface {
    gpu: Box<Gpu>,
    library: Library,
    /// The largest target width or height this GPU accepts.
    max_dimension: u32,
    image_bytes: usize,
    /// Images drawn on this surface, which alone can be read back from it.
    rendered: HashSet<u32>,
    raster_bytes: usize,
    /// Counts the frames drawn, to find the rasters drawn least recently.
    frames: u64,
    next_raster_texture: u64,
    /// Raster texture bytes uploaded since the last call to `take_upload_bytes`.
    uploaded: usize,
    /// A frame built by `stage` that `present` draws.
    staged: Option<Staged>,
}

/// A frame built and checked, which only the GPU passes remain to draw.
struct Staged {
    plan: crate::plan::Plan,
    sequence: f64,
    width: u32,
    height: u32,
    tiles: Vec<u64>,
}

impl VelloSurface {
    fn new(gpu: Gpu, max_dimension: u32) -> Self {
        Self {
            gpu: Box::new(gpu),
            library: Library::default(),
            max_dimension,
            image_bytes: 0,
            rendered: HashSet::new(),
            raster_bytes: 0,
            frames: 0,
            next_raster_texture: RASTER_TEXTURES,
            uploaded: 0,
            staged: None,
        }
    }

    fn free_texture(&mut self, texture: u64) {
        // A staged frame may sample the texture.
        self.staged = None;
        self.gpu.bindings.remove(TextureId(texture));
        // The GPU frees the texture once the frames that read it are done.
        if let Some(texture) = self.gpu.textures.remove(&texture) {
            texture.destroy();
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
        // wgpu's GL backend expects every call on a lost context to succeed.
        if let Some(reason) = self.lost() {
            return Err(fail("surface-lost", reason));
        }
        self.gpu.upload(texture, width, height, pixels);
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

    /// Frees the raster tiles drawn least recently, not by the last frame, until `wanted`
    /// more bytes fit the budget. A paragraph scrolled through keeps the tiles it shows.
    fn evict_rasters(&mut self, wanted: usize) {
        while self.raster_bytes + wanted > RASTER_BYTES {
            let oldest = self
                .library
                .rasters
                .iter()
                .flat_map(|(&id, raster)| raster.tiles.iter().map(move |tile| (id, tile)))
                .filter(|(_, tile)| tile.used < self.frames)
                .min_by_key(|(_, tile)| tile.used)
                .map(|(id, tile)| (id, tile.texture));
            let Some((id, texture)) = oldest else {
                break;
            };
            let raster = self.library.rasters.get_mut(&id).unwrap();
            let at = raster.tiles.iter().position(|tile| tile.texture == texture).unwrap();
            let tile = raster.tiles.remove(at);
            let bytes = tile.width as usize * tile.height as usize * 4;
            raster.bytes -= bytes;
            if raster.tiles.is_empty() {
                self.library.rasters.remove(&id);
            }
            self.raster_bytes -= bytes;
            self.free_texture(texture);
        }
    }

    /// Marks the raster tiles a frame draws as drawn by frame `frame`.
    fn touch_tiles(&mut self, textures: &[u64], frame: u64) {
        if textures.is_empty() {
            return;
        }
        let textures: HashSet<u64> = textures.iter().copied().collect();
        for raster in self.library.rasters.values_mut() {
            for tile in &mut raster.tiles {
                if textures.contains(&tile.texture) {
                    tile.used = frame;
                }
            }
        }
    }

    /// Builds the passes of a frame placed in a `width` by `height` target. Returns the plan,
    /// the paragraph raster tiles it draws, and what `stage` reports of the frame.
    fn plan(
        &mut self,
        frame: &wire::Frame,
        width: u32,
        height: u32,
        placement: Placement,
    ) -> Result<(Plan, Vec<u64>, Vec<f64>), JsValue> {
        let mut planner = Planner::new(width, height, &self.library.programs);
        let built = scene::build(frame, &self.library, placement, &mut planner);
        let outcome = match built {
            Ok(outcome) => outcome,
            Err(error) => {
                drop(planner);
                if let SceneError::Rasters(_, tiles) = &error {
                    // Tiles the frame draws stay while the missing ones are registered.
                    self.touch_tiles(tiles, self.frames);
                }
                return Err(scene_failure(error));
            }
        };
        let plan = planner.finish().ok_or_else(|| {
            fail(
                "frame-scene",
                format!("the frame's effects need more than {MAX_PASSES} passes"),
            )
        })?;
        // Validate every intermediate before any surface in a split frame can present.
        for &(width, height) in &plan.textures {
            scene_size(width, height, self.max_dimension)?;
        }
        let effects = outcome.effects;
        let result = vec![
            frame.header.sequence,
            f64::from(outcome.drawn),
            outcome.paragraphs.len() as f64,
            plan.passes.len() as f64,
            f64::from(effects.backdrops),
            f64::from(effects.filtered_layers),
            f64::from(effects.isolated_layers),
            f64::from(effects.app_programs),
            f64::from(effects.counterparts),
            f64::from(effects.builtins),
            f64::from(effects.vello_blurs),
            f64::from(effects.shader_paints),
        ];
        Ok((plan, outcome.tiles, result))
    }

    fn image_fits(&self, id: u32, width: u32, height: u32) -> Result<usize, JsValue> {
        if self.library.images.contains_key(&id) {
            return Err(fail("image-budget", "image identity is already registered"));
        }
        if width == 0 || height == 0 || width > self.max_dimension || height > self.max_dimension {
            return Err(fail(
                "image-size",
                format!(
                    "a {width}x{height} texture is outside 1..={} pixels",
                    self.max_dimension
                ),
            ));
        }
        let bytes = width as usize * height as usize * 4;
        if self.image_bytes + bytes > IMAGE_BYTES {
            return Err(fail(
                "image-budget",
                format!(
                    "image textures would hold {} bytes, more than {IMAGE_BYTES}",
                    self.image_bytes + bytes
                ),
            ));
        }
        Ok(bytes)
    }
}

/// Opens the canvas with the browser's WebGPU. The canvas must not have another context.
#[wasm_bindgen]
pub async fn open_webgpu(canvas: HtmlCanvasElement) -> Result<VelloSurface, JsValue> {
    open(canvas, Api::WebGpu).await
}

/// Opens the canvas with WebGL2, whether the browser has WebGPU or not. The canvas must not
/// have a context of another kind.
#[wasm_bindgen]
pub async fn open_webgl2(canvas: HtmlCanvasElement) -> Result<VelloSurface, JsValue> {
    open(canvas, Api::WebGl2).await
}

fn webgpu_available() -> Result<(), JsValue> {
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
    Ok(())
}

/// The WebGL2 context of `canvas`, created with the attributes the surface relies on.
///
/// wgpu asks the canvas for its `webgl2` context afterwards and receives this one. It draws a
/// frame into an RGBA texture of its own and copies all four channels to the drawing buffer,
/// so a drawing buffer with premultiplied alpha is composited as a WebGPU canvas is, although
/// wgpu names the surface opaque. Vello draws without multisampling and wgpu keeps its own
/// depth buffers, so the drawing buffer holds color alone.
fn webgl2_context(canvas: &HtmlCanvasElement) -> Result<Gl, JsValue> {
    let attributes = js_sys::Object::new();
    for (name, value) in [
        ("alpha", true),
        ("premultipliedAlpha", true),
        ("antialias", false),
        ("depth", false),
        ("stencil", false),
        ("preserveDrawingBuffer", false),
    ] {
        let _ = js_sys::Reflect::set(&attributes, &name.into(), &value.into());
    }
    let context = canvas
        .get_context_with_context_options("webgl2", &attributes)
        .map_err(|error| fail("webgl2-context", format!("canvas.getContext threw {error:?}")))?
        .ok_or_else(|| {
            fail(
                "webgl2-context",
                "the canvas gives no WebGL2 context: the browser has none to give, or the \
                 canvas holds a context of another kind",
            )
        })?;
    // wgpu traps on a context of another window, which is not an instance of this window's
    // `WebGL2RenderingContext`.
    let context: Gl = context.dyn_into().map_err(|_| {
        fail(
            "canvas-realm",
            "WebGL2 needs a canvas created by the window that loaded the runtime",
        )
    })?;
    if context.is_context_lost() {
        return Err(fail("webgl2-context", "the WebGL2 context of the canvas is lost"));
    }
    Ok(context)
}

/// The largest drawing buffer side WebGL2 keeps: a larger one shrinks without notice.
fn drawing_buffer_limit(gl: &Gl) -> u32 {
    let renderbuffer = gl
        .get_parameter(Gl::MAX_RENDERBUFFER_SIZE)
        .ok()
        .and_then(|value| value.as_f64())
        .unwrap_or(0.0) as u32;
    let viewport = gl
        .get_parameter(Gl::MAX_VIEWPORT_DIMS)
        .ok()
        .map(|value| js_sys::Int32Array::from(value).to_vec())
        .unwrap_or_default();
    [
        renderbuffer,
        viewport.first().copied().unwrap_or(0).max(0) as u32,
        viewport.get(1).copied().unwrap_or(0).max(0) as u32,
    ]
    .into_iter()
    .min()
    .unwrap_or(0)
}

async fn open(canvas: HtmlCanvasElement, api: Api) -> Result<VelloSurface, JsValue> {
    let context = match api {
        Api::WebGpu => {
            webgpu_available()?;
            None
        }
        Api::WebGl2 => Some(webgl2_context(&canvas)?),
    };
    let width = canvas.width().max(1);
    let height = canvas.height().max(1);
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    // The module holds both of wgpu's browser backends. Naming one keeps a WebGPU profile from
    // drawing through GL where the browser has no adapter, and a WebGL2 profile from WebGPU.
    descriptor.backends = api.backends();
    let instance = wgpu::Instance::new(descriptor);
    let surface = instance
        .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
        .map_err(|error| fail(&api.stage("surface"), error))?;
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            compatible_surface: Some(&surface),
            ..Default::default()
        })
        .await
        .map_err(|error| fail(&api.stage("adapter"), error))?;
    let info = adapter.get_info();
    if info.backend != api.backend() {
        return Err(fail(
            "backend-mismatch",
            format!(
                "a {} surface needs wgpu's {:?} backend, and the adapter draws with {:?}",
                api.name(),
                api.backend(),
                info.backend
            ),
        ));
    }
    let offered = adapter.limits();
    let required_limits = match api {
        // The default texture size limit is 8192; take what the adapter offers.
        Api::WebGpu => wgpu::Limits::default().using_resolution(offered),
        // WebGL2 has no compute shaders and no storage buffers or textures. Texture and buffer
        // sizes are the context's own.
        Api::WebGl2 => wgpu::Limits {
            max_buffer_size: offered.max_buffer_size,
            ..wgpu::Limits::downlevel_webgl2_defaults().using_resolution(offered)
        },
    };
    let (device, queue) = adapter
        .request_device(&wgpu::DeviceDescriptor {
            label: Some("Urivf Vello"),
            required_limits,
            ..Default::default()
        })
        .await
        .map_err(|error| fail(&api.stage("device"), error))?;
    // Before anything else uses the device: without a handler wgpu panics on a GPU error.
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
                &api.stage("surface"),
                format!(
                    "the canvas offers no 8-bit unorm format: {:?}",
                    capabilities.formats
                ),
            )
        })?;
    // The mode each backend shows a premultiplied frame with: see `webgl2_context` for GL.
    let alpha_mode = match api {
        Api::WebGpu => wgpu::CompositeAlphaMode::PreMultiplied,
        Api::WebGl2 => wgpu::CompositeAlphaMode::Opaque,
    };
    if !capabilities.alpha_modes.contains(&alpha_mode) {
        return Err(fail(
            &api.stage("surface"),
            format!(
                "the canvas composites {:?}, not {alpha_mode:?}",
                capabilities.alpha_modes
            ),
        ));
    }
    let mut config = surface
        .get_default_config(&adapter, width, height)
        .ok_or_else(|| {
            fail(
                &api.stage("surface"),
                "the adapter cannot present to the canvas",
            )
        })?;
    config.format = format;
    config.alpha_mode = alpha_mode;
    surface.configure(&device, &config);

    let mut max_dimension = device
        .limits()
        .max_texture_dimension_2d
        .min(MAX_SCENE_DIMENSION);
    if let Some(gl) = &context {
        max_dimension = max_dimension.min(drawing_buffer_limit(gl));
    }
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
    let depth = renderer.create_depth_texture_view(&RenderSize {
        width: scene_size.0,
        height: scene_size.1,
    });
    // Browsers leave the WebGPU adapter name empty unless the page may see it. GL names its
    // renderer and version.
    let description = ["wgpu", &format!("{:?} {format:?}", info.backend), &info.name, &info.driver_info]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    Ok(VelloSurface::new(
        Gpu {
            api,
            surface,
            device,
            queue,
            config,
            renderer,
            resources,
            bindings: TextureBindings::new(),
            textures: HashMap::new(),
            passes: GpuPasses::new(info.backend == wgpu::Backend::Gl),
            depth,
            done: Shared::default(),
            lost,
            fault,
            context,
            backend: info.backend,
            description,
        },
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
    /// The browser API the surface was opened for: `webgpu` or `webgl2`.
    pub fn api(&self) -> String {
        self.gpu.api.name().to_owned()
    }

    /// The browser API of the adapter wgpu draws with, which opening checked against `api`.
    pub fn backend(&self) -> String {
        backend_name(self.gpu.backend)
    }

    pub fn describe(&self) -> String {
        self.gpu.description.clone()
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
        let bytes = self.image_fits(id, width, height)?;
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

    /// Keeps image `stored` of the view's resource store as the texture of image `id`. The
    /// pixels stay in the store, which gives them again to the surface that follows a loss.
    pub fn register_stored_image(
        &mut self,
        id: u32,
        generation: f64,
        resources: &VelloResources,
        stored: u32,
    ) -> Result<(), JsValue> {
        let pixels = resources.held(stored)?;
        self.register_image(id, generation, pixels.width, pixels.height, &pixels.data)
    }

    /// Draws a recording into a `width` by `height` texture of its own, one pixel a frame unit,
    /// and keeps the texture as image `id`. Frames then draw the image by identity, and
    /// nothing is read back. The recording runs through the same planner as a frame, with
    /// the pictures, images, paragraph rasters and programs this surface holds; it fails as
    /// `stage` does, with `frame-rasters` for a paragraph whose raster is missing. Returns
    /// what `stage` returns.
    pub fn render_image(
        &mut self,
        id: u32,
        generation: f64,
        bytes: &[u8],
        width: u32,
        height: u32,
    ) -> Result<Vec<f64>, JsValue> {
        if let Some(reason) = self.lost() {
            return Err(fail("surface-lost", reason));
        }
        let size = self.image_fits(id, width, height)?;
        let frame = decode(bytes)?;
        let whole = Rect::new(0.0, 0.0, f64::from(width), f64::from(height));
        let (plan, tiles, result) = self.plan(
            &frame,
            width,
            height,
            Placement {
                transform: Affine::IDENTITY,
                content: whole,
                whole: true,
            },
        )?;
        self.gpu
            .render_image(u64::from(id), &plan, &self.library.programs, width, height)?;
        self.frames += 1;
        self.touch_tiles(&tiles, self.frames);
        self.image_bytes += size;
        self.rendered.insert(id);
        self.library.images.insert(
            id,
            ImageInfo {
                generation,
                width,
                height,
                texture: u64::from(id),
            },
        );
        Ok(result)
    }

    /// Reads back an image `render_image` drew. Resolves with its premultiplied RGBA rows, top
    /// row first, once the GPU has copied them: WebGPU settles the promise itself, and WebGL2
    /// when `poll` finds the copy done. Only a request for bytes reaches this.
    pub fn read_image(&mut self, id: u32) -> Result<js_sys::Promise, JsValue> {
        if let Some(reason) = self.lost() {
            return Err(fail("surface-lost", reason));
        }
        let image = self
            .library
            .images
            .get(&id)
            .filter(|_| self.rendered.contains(&id))
            .ok_or_else(|| fail("image-read", format!("the surface drew no image {id}")))?;
        Ok(self.gpu.read(image.texture, image.width, image.height))
    }

    pub fn release_image(&mut self, id: u32) -> bool {
        let Some(image) = self.library.images.remove(&id) else {
            return false;
        };
        self.rendered.remove(&id);
        self.image_bytes -= image.width as usize * image.height as usize * 4;
        self.free_texture(image.texture);
        true
    }

    /// Keeps tiles of a paragraph raster drawn at `scale` pixels per unit and `phase` pixels
    /// right. Raster pixel (0, 0) is the paragraph's local point (`left`, `top`); the raster
    /// is `width` by `height` pixels in a grid of `tile` pixel squares. `tiles` holds `x, y,
    /// width, height` for each tile given; `pixels` their premultiplied RGBA rows in turn.
    ///
    /// Tiles of the raster the surface holds already, at the same scale, phase and grid, join
    /// it; any other raster of the paragraph is replaced.
    #[allow(clippy::too_many_arguments)]
    pub fn register_paragraph(
        &mut self,
        id: u32,
        generation: f64,
        scale: f64,
        phase: f64,
        left: f64,
        top: f64,
        width: u32,
        height: u32,
        tile: u32,
        tiles: &[f64],
        pixels: &[u8],
    ) -> Result<(), JsValue> {
        let placed = scale.is_finite()
            && scale > 0.0
            && (0.0..1.0).contains(&phase)
            && left.is_finite()
            && top.is_finite();
        if !placed
            || tile == 0
            || !tiles.len().is_multiple_of(4)
        {
            return Err(fail("image-size", "invalid paragraph raster placement"));
        }
        let bytes = pixels.len();
        if bytes > RASTER_BYTES {
            return Err(fail(
                "raster-budget",
                format!("paragraph raster tiles of {bytes} bytes exceed {RASTER_BYTES}"),
            ));
        }
        let joins = self.library.rasters.get(&id).is_some_and(|raster| {
            raster.generation == generation
                && raster.scale == scale
                && raster.phase == phase
                && raster.left == left
                && raster.top == top
                && (raster.width, raster.height, raster.tile) == (width, height, tile)
        });
        if !joins {
            self.drop_raster(id);
        }
        self.evict_rasters(bytes);
        if self.raster_bytes + bytes > RASTER_BYTES {
            return Err(fail(
                "raster-budget",
                format!(
                    "paragraph rasters drawn by one frame would hold more than {RASTER_BYTES} bytes"
                ),
            ));
        }
        let mut placed: Vec<Tile> = Vec::with_capacity(tiles.len() / 4);
        let mut at = 0;
        for values in tiles.chunks_exact(4) {
            let [x, y, w, h] = [values[0], values[1], values[2], values[3]].map(|v| v as u32);
            let size = w as usize * h as usize * 4;
            let rows = pixels.get(at..at + size);
            let outside = !x.is_multiple_of(tile)
                || !y.is_multiple_of(tile)
                || w > tile
                || h > tile
                || u64::from(x) + u64::from(w) > u64::from(width)
                || u64::from(y) + u64::from(h) > u64::from(height);
            let result = match rows {
                None => Err(fail("image-size", "paragraph raster pixels end early")),
                Some(_) if outside => Err(fail("image-size", "paragraph raster tile off its grid")),
                Some(rows) => {
                    let texture = self.next_raster_texture;
                    self.next_raster_texture += 1;
                    self.upload(texture, w, h, rows).map(|()| texture)
                }
            };
            let texture = match result {
                Ok(texture) => texture,
                Err(error) => {
                    for tile in &placed {
                        self.free_texture(tile.texture);
                    }
                    return Err(error);
                }
            };
            placed.push(Tile {
                texture,
                x,
                y,
                width: w,
                height: h,
                used: self.frames,
            });
            at += size;
        }
        self.raster_bytes += bytes;
        self.uploaded += bytes;
        let raster = self.library.rasters.entry(id).or_insert_with(|| Raster {
            generation,
            scale,
            phase,
            left,
            top,
            width,
            height,
            tile,
            tiles: Vec::new(),
            bytes: 0,
        });
        let mut replaced = Vec::new();
        for tile in placed {
            // A tile given again replaces the one held.
            if let Some(at) = raster.tiles.iter().position(|held| (held.x, held.y) == (tile.x, tile.y)) {
                let old = raster.tiles.remove(at);
                raster.bytes -= old.width as usize * old.height as usize * 4;
                replaced.push(old);
            }
            raster.bytes += tile.width as usize * tile.height as usize * 4;
            raster.tiles.push(tile);
        }
        for old in replaced {
            self.raster_bytes -= old.width as usize * old.height as usize * 4;
            self.free_texture(old.texture);
        }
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
    /// Every error has its own stage, and each happens before the GPU receives the frame.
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
        let result = self.stage(bytes, width, height, left, right, bottom, scale)?;
        self.present()?;
        Ok(result)
    }

    /// Builds and checks a frame as `submit` does, without drawing it: `present` draws it,
    /// `discard` drops it. A display drawing one frame on several surfaces stages it on each
    /// before any draws, so a frame one surface refuses reaches none. The next `stage`
    /// replaces a frame not yet drawn.
    #[allow(clippy::too_many_arguments)]
    pub fn stage(
        &mut self,
        bytes: &[u8],
        width: u32,
        height: u32,
        left: u32,
        right: u32,
        bottom: u32,
        scale: f64,
    ) -> Result<Vec<f64>, JsValue> {
        // A failed replacement must never leave the previous plan available to present.
        self.staged = None;
        if let Some(reason) = self.lost() {
            return Err(fail("surface-lost", reason));
        }
        let frame = decode(bytes)?;
        scene_size(width, height, self.max_dimension)?;
        if !(scale.is_finite() && scale > 0.0) || left >= right || right > width || bottom > height
        {
            return Err(fail(
                "frame-size",
                format!(
                    "content {left}..{right} x 0..{bottom} at scale {scale} does not fit {width}x{height}"
                ),
            ));
        }
        let content = Rect::new(f64::from(left), 0.0, f64::from(right), f64::from(bottom));
        let (plan, tiles, result) = self.plan(
            &frame,
            width,
            height,
            Placement {
                transform: Affine::translate((f64::from(left), 0.0)) * Affine::scale(scale),
                content,
                whole: content == Rect::new(0.0, 0.0, f64::from(width), f64::from(height)),
            },
        )?;
        let sequence = frame.header.sequence;
        self.staged = Some(Staged {
            plan,
            sequence,
            width,
            height,
            tiles,
        });
        Ok(result)
    }

    /// Draws the frame `stage` built. Resources the frame names must still be registered.
    pub fn present(&mut self) -> Result<(), JsValue> {
        let Some(staged) = self.staged.take() else {
            return Err(fail("frame-scene", "no staged frame to present"));
        };
        if let Some(reason) = self.lost() {
            return Err(fail("surface-lost", reason));
        }
        let Staged {
            plan,
            sequence,
            width,
            height,
            tiles,
        } = staged;
        self.gpu
            .render(&plan, &self.library.programs, width, height, sequence)?;
        self.frames += 1;
        self.touch_tiles(&tiles, self.frames);
        Ok(())
    }

    /// Drops a staged frame without drawing it.
    pub fn discard(&mut self) {
        self.staged = None;
    }

    /// Keeps an effect program frames name by `id`, replacing the one before. `wgsl` is
    /// `None` for an effect with only a WebGL2 artifact, which a frame is refused for.
    /// `wgsl_inputs` holds bits for the input texture (1), its sampler (2) and the frame block
    /// (4). A frame carries `parameter_bytes` of std140 parameters for the program; `spans`
    /// holds `[std140 offset, WGSL offset, length]` triples, and `floats` the std140 offset of
    /// each float an SkSL counterpart takes, or nothing for parameter bytes.
    ///
    /// Check the shader contract here, before staging a frame. Device-specific pipeline
    /// errors during first use are reported by `take_fault`.
    #[allow(clippy::too_many_arguments)]
    pub fn register_program(
        &mut self,
        id: u32,
        wgsl: Option<String>,
        entry_point: String,
        wgsl_inputs: u32,
        wgsl_parameters: u32,
        parameter_bytes: u32,
        spans: Vec<u32>,
        floats: Option<Vec<u32>>,
    ) -> Result<(), JsValue> {
        let invalid = |detail: &str| fail("program-invalid", format!("effect program {id}: {detail}"));
        if id == 0 {
            return Err(invalid("identity 0 names no program"));
        }
        if self.library.programs.get(id).is_none() && self.library.programs.len() >= MAX_PROGRAMS {
            return Err(fail(
                "program-budget",
                format!("a surface holds at most {MAX_PROGRAMS} effect programs"),
            ));
        }
        if !spans.len().is_multiple_of(3) {
            return Err(invalid("parameter spans are not triples"));
        }
        let std140 = parameter_bytes;
        if wgsl_inputs & !7 != 0 || wgsl_inputs & 3 == 2 {
            return Err(invalid("invalid effect input bindings"));
        }
        if wgsl.is_some() {
            let limit = self.gpu.device.limits().max_uniform_buffer_binding_size;
            if u64::from(std140.max(wgsl_parameters)) > u64::from(limit)
                || !std140.is_multiple_of(16)
                || !wgsl_parameters.is_multiple_of(4)
                || (std140 == 0) != (wgsl_parameters == 0)
                || (std140 == 0) != spans.is_empty()
            {
                return Err(invalid("invalid effect uniform block sizes or spans"));
            }
        }
        let spans: Vec<[u32; 3]> = spans
            .chunks_exact(3)
            .map(|span| [span[0], span[1], span[2]])
            .collect();
        if spans.iter().any(|&[from, to, length]| {
            u64::from(from) + u64::from(length) > u64::from(std140)
                || u64::from(to) + u64::from(length) > u64::from(wgsl_parameters)
        }) {
            return Err(invalid("a parameter span lies outside its block"));
        }
        if floats
            .as_ref()
            .is_some_and(|slots| slots.iter().any(|&slot| u64::from(slot) + 4 > u64::from(std140)))
        {
            return Err(invalid("a float lies outside the parameter block"));
        }
        let program = Program {
            wgsl: wgsl.map(|source| Wgsl {
                source,
                entry_point,
                texture: wgsl_inputs & 1 != 0,
                sampler: wgsl_inputs & 2 != 0,
                frame: wgsl_inputs & 4 != 0,
                parameters: wgsl_parameters,
            }),
            std140,
            spans,
            floats,
        };
        if let Some(wgsl) = &program.wgsl {
            wgsl.validate_bindings().map_err(invalid)?;
        }
        // The pipeline of a program registered again is of the program before.
        self.gpu.passes.forget(id);
        self.library.programs.insert(id, program);
        Ok(())
    }

    pub fn program_count(&self) -> usize {
        self.library.programs.len()
    }

    /// `[plan textures kept, their bytes]`.
    pub fn pass_texture_stats(&self) -> Vec<f64> {
        let pool = &self.gpu.passes.pool;
        vec![pool.len() as f64, pool.bytes() as f64]
    }

    /// Sequences of the frames the GPU has finished since the last call. A frame is finished
    /// once the last commands submitted for it are: wgpu tells through
    /// `Queue::on_submitted_work_done`.
    pub fn poll(&mut self) -> Vec<f64> {
        if self.lost().is_some() {
            // Its frames were discarded, not completed, whatever a lost context says of them.
            self.gpu.done.lock().unwrap().clear();
            return Vec::new();
        }
        // WebGPU calls back by itself. wgpu's GL backend looks at its fences only when asked,
        // so a view that draws nothing more still learns that its last frame is done.
        let _ = self.gpu.device.poll(wgpu::PollType::Poll);
        std::mem::take(&mut *self.gpu.done.lock().unwrap())
    }

    /// Why the surface can no longer draw, once the GPU device or context is gone.
    pub fn lost(&self) -> Option<String> {
        if let Some(reason) = self.gpu.lost.lock().unwrap().clone() {
            return Some(reason);
        }
        self.gpu
            .context
            .as_ref()
            .filter(|context| context.is_context_lost())
            .map(|_| "the WebGL2 context was lost".to_owned())
    }

    /// The first GPU error reported since the last call. WebGPU reports them after the submit.
    pub fn take_fault(&mut self) -> Option<String> {
        self.gpu.fault.lock().unwrap().take()
    }
}

impl Gpu {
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
        plan: &Plan,
        programs: &crate::effect::Programs,
        width: u32,
        height: u32,
        sequence: f64,
    ) -> Result<(), JsValue> {
        if (self.config.width, self.config.height) != (width, height) {
            // Configuring also sizes the canvas backing store.
            self.config.width = width;
            self.config.height = height;
            self.surface.configure(&self.device, &self.config);
            self.depth = self.renderer.create_depth_texture_view(&RenderSize {
                width: width as u16,
                height: height as u16,
            });
        }
        let texture = self.acquire()?;
        let view = texture
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        let mut frame = GpuFrame {
            device: &self.device,
            queue: &self.queue,
            renderer: &mut self.renderer,
            resources: &mut self.resources,
            bindings: &mut self.bindings,
            passes: &mut self.passes,
            format: self.config.format,
            canvas: &view,
            depth: Some(&self.depth),
            held: Vec::new(),
        };
        passes::execute(&mut frame, plan, programs)?;
        let done = self.done.clone();
        self.queue
            .on_submitted_work_done(move || done.lock().unwrap().push(sequence));
        self.queue.present(texture);
        Ok(())
    }

    /// Runs a plan whose last pass draws a new texture instead of the canvas, and binds the
    /// texture as `id` for scenes to sample. The texture has the format every pass of the
    /// surface draws, so a later frame samples it as it samples a plan texture.
    fn render_image(
        &mut self,
        id: u64,
        plan: &Plan,
        programs: &crate::effect::Programs,
        width: u32,
        height: u32,
    ) -> Result<(), JsValue> {
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Urivf Vello capture"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: self.config.format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                | wgpu::TextureUsages::TEXTURE_BINDING
                | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        let mut frame = GpuFrame {
            device: &self.device,
            queue: &self.queue,
            renderer: &mut self.renderer,
            resources: &mut self.resources,
            bindings: &mut self.bindings,
            passes: &mut self.passes,
            format: self.config.format,
            canvas: &view,
            depth: None,
            held: Vec::new(),
        };
        if let Err(error) = passes::execute(&mut frame, plan, programs) {
            texture.destroy();
            return Err(error);
        }
        self.bindings.insert(TextureId(id), view);
        self.textures.insert(id, texture);
        Ok(())
    }

    /// Copies a texture this surface drew into a buffer and maps it. The promise resolves with
    /// RGBA rows without the padding a buffer copy puts after each row.
    fn read(&self, id: u64, width: u32, height: u32) -> js_sys::Promise {
        let Some(texture) = self.textures.get(&id) else {
            return js_sys::Promise::reject(&fail("image-read", "the image has no texture"));
        };
        let row = width * 4;
        let padded = row.next_multiple_of(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT);
        let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Urivf Vello readback"),
            size: u64::from(padded) * u64::from(height),
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("Urivf Vello readback"),
            });
        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &buffer,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(padded),
                    rows_per_image: Some(height),
                },
            },
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
        );
        self.queue.submit([encoder.finish()]);
        // A WebGPU canvas draws BGRA; the rows leave as RGBA either way.
        let swap = self.config.format == wgpu::TextureFormat::Bgra8Unorm;
        js_sys::Promise::new(&mut |resolve, reject| {
            let mapped = buffer.clone();
            buffer
                .slice(..)
                .map_async(wgpu::MapMode::Read, move |result| match result {
                    Ok(()) => {
                        let mut rows = Vec::with_capacity(row as usize * height as usize);
                        let read = mapped.slice(..).get_mapped_range().map(|view| {
                            for line in view.chunks_exact(padded as usize) {
                                rows.extend_from_slice(&line[..row as usize]);
                            }
                        });
                        mapped.unmap();
                        mapped.destroy();
                        if let Err(error) = read {
                            let _ = reject.call1(&JsValue::NULL, &fail("image-read", error));
                            return;
                        }
                        if swap {
                            for pixel in rows.chunks_exact_mut(4) {
                                pixel.swap(0, 2);
                            }
                        }
                        let _ = resolve.call1(
                            &JsValue::NULL,
                            &js_sys::Uint8Array::from(rows.as_slice()),
                        );
                    }
                    Err(error) => {
                        mapped.destroy();
                        let _ = reject.call1(&JsValue::NULL, &fail("image-read", error));
                    }
                });
        })
    }
}
