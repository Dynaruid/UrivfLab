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

use palettev::renderer::{SubmissionSlicing, WGPURenderer};
use palettev::Canvas;
use kurbo::{Affine, Rect};
use wasm_bindgen::prelude::*;
use web_sys::{
    HtmlCanvasElement, OffscreenCanvas, OffscreenCanvasRenderingContext2d,
    WebGl2RenderingContext as Gl,
};

use crate::effect::{Program, Wgsl};
use crate::passes::{self, Ahead, GpuFrame, GpuPasses, LAYER_BYTES};
use crate::pictures::Limits;
use crate::plan::{Plan, Planner, MAX_PASSES};
use crate::resources::PalettevResources;
use crate::scene::{self, ImageInfo, Library, Placement, SceneError};
use crate::text;
use crate::wire;

/// Changes whenever the exported functions or their arguments change.
const ABI_VERSION: u32 = 10;
/// Effect programs a surface holds, the SDK's own included.
const MAX_PROGRAMS: usize = 256;
/// Image textures, captures included, as much as CanvasKit keeps for decoded images
/// (`webImageByteBudget`).
const IMAGE_BYTES: usize = 256 * 1024 * 1024;
/// Bytes of the glyph pictures one surface keeps as textures: color emoji of the paragraphs
/// it holds, about 70 KiB each in the usual strike.
const GLYPH_PICTURE_BYTES: usize = 64 * 1024 * 1024;
/// Texture identities of glyph pictures, above those of images and below a plan's own.
const GLYPH_TEXTURES: u64 = 1 << 40;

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
    if let SceneError::Glyphs { .. } = &error {
        return fail("frame-glyphs", error);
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

/// A canvas of the surface's own WebGPU device, and a 2D canvas that takes its pixels.
///
/// WebGPU maps a buffer in a later task and has no call that waits for one. A 2D canvas takes
/// the picture of a WebGPU canvas with all the work submitted to it, and gives its pixels at
/// once.
struct Reader {
    surface: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
    canvas: OffscreenCanvas,
    copy: OffscreenCanvasRenderingContext2d,
}

/// One canvas and the wgpu device that draws on it.
struct Gpu {
    api: Api,
    instance: wgpu::Instance,
    /// Made by the first `draw_now` on WebGPU.
    reader: Option<Reader>,
    surface: wgpu::Surface<'static>,
    device: wgpu::Device,
    queue: wgpu::Queue,
    config: wgpu::SurfaceConfiguration,
    renderer: Canvas<WGPURenderer>,
    textures: HashMap<u64, wgpu::Texture>,
    passes: GpuPasses,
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
pub struct PalettevSurface {
    gpu: Box<Gpu>,
    library: Library,
    /// The largest target width or height this GPU accepts.
    max_dimension: u32,
    image_bytes: usize,
    /// Bytes of the glyph picture textures, the last identity given to one, how many of the
    /// paragraphs held show each, and the pictures each paragraph shows.
    glyph_bytes: usize,
    next_glyph_texture: u64,
    glyph_users: HashMap<text::PictureKey, u32>,
    paragraph_pictures: HashMap<u32, Vec<text::PictureKey>>,
    /// Images drawn on this surface, which alone can be read back from it.
    rendered: HashSet<u32>,
    /// A frame built by `stage` that `present` draws.
    staged: Option<Staged>,
}

/// A frame built and checked, which only the GPU passes remain to draw.
struct Staged {
    plan: crate::plan::Plan,
    sequence: f64,
    width: u32,
    height: u32,
}

impl PalettevSurface {
    fn new(gpu: Gpu, max_dimension: u32) -> Self {
        Self {
            gpu: Box::new(gpu),
            library: Library::default(),
            max_dimension,
            image_bytes: 0,
            glyph_bytes: 0,
            next_glyph_texture: 0,
            glyph_users: HashMap::new(),
            paragraph_pictures: HashMap::new(),
            rendered: HashSet::new(),
            staged: None,
        }
    }

    /// Makes the textures of a glyph picture. Returns their identities and sizes.
    fn add_glyph_picture(
        &mut self,
        run: &text::GlyphRun,
        picture: &text::Picture,
    ) -> Result<Vec<(u64, u32, u32)>, JsValue> {
        let decoded = match picture.drawn_size() {
            Some(_) => Vec::new(),
            None => {
                let levels = picture.levels(&run.font);
                levels.map_err(|error| fail(error.stage(), error))?
            }
        };
        let sizes: Vec<_> = match picture.drawn_size() {
            Some(size) => vec![size],
            None => decoded.iter().map(|level| (level.width, level.height)).collect(),
        };
        let texture = GLYPH_TEXTURES + self.next_glyph_texture + 1;
        let textures: Vec<_> = (texture..)
            .zip(sizes)
            .map(|(texture, (width, height))| (texture, width, height))
            .collect();
        let bytes = self.glyph_bytes + picture_bytes(&textures);
        if bytes > GLYPH_PICTURE_BYTES {
            return Err(fail(
                "image-budget",
                format!("glyph pictures would hold {bytes} bytes, more than {GLYPH_PICTURE_BYTES}"),
            ));
        }
        self.next_glyph_texture += textures.len() as u64;
        for (level, &(texture, width, height)) in decoded.iter().zip(&textures) {
            self.upload(texture, width, height, &level.data)?;
        }
        if let Some((width, height)) = picture.drawn_size() {
            if let Some(reason) = self.lost() {
                return Err(fail("surface-lost", reason));
            }
            let mut planner = Planner::new(width, height, &self.library.programs);
            picture.draw(run, &mut planner);
            let plan = self.finished(planner)?;
            self.gpu
                .render_image(texture, &plan, &self.library.programs, width, height)?;
        }
        self.glyph_bytes = bytes;
        Ok(textures)
    }

    /// One paragraph fewer shows each of these glyph pictures; one no paragraph shows goes.
    fn drop_glyph_pictures(&mut self, keys: &[text::PictureKey]) {
        for key in keys {
            let Some(users) = self.glyph_users.get_mut(key) else {
                continue;
            };
            *users -= 1;
            if *users > 0 {
                continue;
            }
            self.glyph_users.remove(key);
            if let Some(textures) = self.library.glyph_pictures.remove(key) {
                self.glyph_bytes -= picture_bytes(&textures);
                for (texture, ..) in textures {
                    self.free_texture(texture);
                }
            }
        }
    }

    fn free_texture(&mut self, texture: u64) {
        // A staged frame may sample the texture.
        self.staged = None;
        // The GPU frees the texture once the frames that read it are done.
        if let Some(texture) = self.gpu.textures.remove(&texture) {
            let gpu = &mut *self.gpu;
            gpu.passes.images.forget(&mut gpu.renderer, &texture);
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

    /// Builds the passes of a frame placed in a `width` by `height` target. Returns the plan
    /// and what `stage` reports of the frame.
    fn plan(
        &self,
        frame: &wire::Frame,
        width: u32,
        height: u32,
        placement: Placement,
        keeps: bool,
    ) -> Result<(Plan, Vec<f64>), JsValue> {
        let mut planner = Planner::new(width, height, &self.library.programs);
        // Only a frame of the canvas draws its pictures from the textures kept of them.
        let keeping = keeps.then(|| {
            let limits = Limits::of(width, height, self.max_dimension);
            (self.gpu.passes.ledger(), limits)
        });
        let (outcome, uses) =
            scene::build_keeping(frame, &self.library, placement, &mut planner, keeping)
                .map_err(scene_failure)?;
        let mut plan = self.finished(planner)?;
        plan.pictures = keeps.then_some(uses);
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
            f64::from(effects.palettev_blurs),
            f64::from(effects.shader_paints),
            f64::from(outcome.glyphs),
        ];
        Ok((plan, result))
    }

    /// The passes of what a planner was given, unless they need more than the surface gives.
    fn finished(&self, planner: Planner<'_>) -> Result<Plan, JsValue> {
        let plan = planner.finish().ok_or_else(|| {
            fail(
                "frame-scene",
                format!("the frame's effects need more than {MAX_PASSES} passes"),
            )
        })?;
        let layers = plan.layer_bytes();
        if layers > LAYER_BYTES as f64 {
            return Err(fail(
                "frame-size",
                format!("the frame's layers need {layers} bytes of texture, more than {LAYER_BYTES}"),
            ));
        }
        // Validate every intermediate before any surface in a split frame can present.
        for &(width, height) in &plan.textures {
            target_size(width, height, self.max_dimension)?;
        }
        Ok(plan)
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
///
/// `prepare` is called with the browser's `GPUDevice` before anything is made with it, so that
/// the loader sees every shader, layout and pipeline the surface makes (`pipelines.ts`). It may
/// return a function that opens a declaration of pipelines with `true` and closes it with
/// `false`, returning the number of the declaration: the surface then asks ahead, inside one,
/// for the pipelines it will draw with, and `awaited` tells which declarations a frame needs.
#[wasm_bindgen]
pub async fn open_webgpu(
    canvas: HtmlCanvasElement,
    prepare: Option<js_sys::Function>,
) -> Result<PalettevSurface, JsValue> {
    open(canvas, Api::WebGpu, prepare).await
}

/// Opens the canvas with WebGL2, whether the browser has WebGPU or not. The canvas must not
/// have a context of another kind.
#[wasm_bindgen]
pub async fn open_webgl2(canvas: HtmlCanvasElement) -> Result<PalettevSurface, JsValue> {
    open(canvas, Api::WebGl2, None).await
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

/// Whether the browser names a phone or a tablet.
fn handheld() -> bool {
    js_sys::Reflect::get(&global("navigator"), &"userAgent".into())
        .ok()
        .and_then(|agent| agent.as_string())
        .is_some_and(|agent| {
            ["Android", "iPhone", "iPad", "Mobile"]
                .iter()
                .any(|name| agent.contains(name))
        })
}

/// Whether the browser's WebGPU adapter is Qualcomm's. wgpu passes on none of what a browser
/// tells of its adapter but the description, which browsers leave empty, so the browser is
/// asked once more. Any failure counts as another vendor.
async fn qualcomm() -> bool {
    let get = |target: &JsValue, name: &str| js_sys::Reflect::get(target, &name.into()).ok();
    let Some(gpu) = get(&global("navigator"), "gpu") else {
        return false;
    };
    let Some(request) =
        get(&gpu, "requestAdapter").and_then(|value| value.dyn_into::<js_sys::Function>().ok())
    else {
        return false;
    };
    let Some(promise) = request
        .call0(&gpu)
        .ok()
        .and_then(|value| value.dyn_into::<js_sys::Promise>().ok())
    else {
        return false;
    };
    let Ok(adapter) = wasm_bindgen_futures::JsFuture::from(promise).await else {
        return false;
    };
    get(&adapter, "info")
        .and_then(|info| get(&info, "vendor"))
        .and_then(|vendor| vendor.as_string())
        .is_some_and(|vendor| vendor.eq_ignore_ascii_case("qualcomm"))
}

/// Whether every render pass palettev records goes to the queue in a submit of its own.
///
/// On the WebGPU of an Adreno 8xx (Android 17, WebView 159) a command buffer that holds
/// several of palettev's passes draws all but the last of them with the vertices and indices
/// its buffers held before the flush that recorded it: with buffers made anew for the flush
/// those passes draw nothing. A frame mostly repeats the one before, so a layer drawn with
/// the vertices of that frame looks right. A picture kept as a texture is drawn in a frame
/// unlike the one before and is then kept, with triangles of its glyphs and shapes missing.
/// A command buffer of one pass is whole there, also with new buffers, and so is every pass
/// given a submit of its own. Phones and tablets get that, and whatever else draws with a
/// Qualcomm adapter; the adapters this was not seen on keep their passes together.
async fn one_pass_a_submit() -> bool {
    handheld() || qualcomm().await
}

/// The WebGL2 context of `canvas`, created with the attributes the surface relies on.
///
/// wgpu asks the canvas for its `webgl2` context afterwards and receives this one. It draws a
/// frame into an RGBA texture of its own and copies all four channels to the drawing buffer,
/// so a drawing buffer with premultiplied alpha is composited as a WebGPU canvas is, although
/// wgpu names the surface opaque. palettev draws without multisampling and gives each target a
/// stencil texture of its own, so the drawing buffer holds color alone.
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

async fn open(
    canvas: HtmlCanvasElement,
    api: Api,
    prepare: Option<js_sys::Function>,
) -> Result<PalettevSurface, JsValue> {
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
            label: Some("Urivf palettev"),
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
    // The surface draws the same whatever the loader does with the device, and without it.
    // The loader may answer with what opens and closes a declaration of pipelines.
    let declare = match (prepare, device.as_webgpu()) {
        (Some(prepare), Some(browser)) => prepare
            .call1(&JsValue::NULL, browser.as_ref())
            .ok()
            .and_then(|declare| declare.dyn_into::<js_sys::Function>().ok()),
        _ => None,
    };
    let ahead = declare.map_or(Ahead::Never, Ahead::Declared);

    let capabilities = surface.get_capabilities(&adapter);
    // palettev writes sRGB-encoded values, as CanvasKit does, into a plain 8-bit target.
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

    let mut max_dimension = device.limits().max_texture_dimension_2d;
    if let Some(gl) = &context {
        max_dimension = max_dimension.min(drawing_buffer_limit(gl));
    }
    target_size(width, height, max_dimension)?;
    let mut passes = GpuPasses::new(&device, info.backend == wgpu::Backend::Gl, format, ahead);
    // palettev then fills its vertex, index and uniform buffers through the queue, where it
    // otherwise maps a buffer for each frame and waits for the browser to hand it back. It
    // asks that the commands of a flush are submitted before the next one, as each scene of
    // a WebGPU frame is (`GpuFrame::scene`); WebGL2 submits the scenes of a frame together.
    // A flush of more passes than a slice holds submits the earlier ones itself.
    if api == Api::WebGpu {
        passes.slicing = Some(if one_pass_a_submit().await {
            SubmissionSlicing { passes: 1 }
        } else {
            SubmissionSlicing::default()
        });
    }
    // What the surface opens with is one declaration, and the first frame waits for the first
    // pipelines of it.
    let renderer = passes
        .open(|passes| {
            passes.declare_capture(&device);
            let renderer = passes.renderer(&device, &queue);
            passes.fonts.canvas(renderer)
        })
        .map_err(|error| fail(&api.stage("device"), error))?;
    passes.declare_composite(&device);
    // Browsers leave the WebGPU adapter name empty unless the page may see it. GL names its
    // renderer and version.
    let description = ["wgpu", &format!("{:?} {format:?}", info.backend), &info.name, &info.driver_info]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    Ok(PalettevSurface::new(
        Gpu {
            api,
            instance,
            reader: None,
            surface,
            device,
            queue,
            config,
            renderer,
            textures: HashMap::new(),
            passes,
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

/// Bytes of the textures of one glyph picture.
fn picture_bytes(textures: &[(u64, u32, u32)]) -> usize {
    let bytes = |&(_, width, height): &(u64, u32, u32)| width as usize * height as usize * 4;
    textures.iter().map(bytes).sum()
}

fn target_size(width: u32, height: u32, max: u32) -> Result<(), JsValue> {
    if width == 0 || height == 0 || width > max || height > max {
        return Err(fail(
            "frame-size",
            format!("a {width}x{height} target is outside 1..={max} pixels"),
        ));
    }
    Ok(())
}

#[wasm_bindgen]
impl PalettevSurface {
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
        // A staged frame may draw with the texture kept of it.
        let names = |staged: &Staged| {
            let uses = staged.plan.pictures.as_ref();
            uses.is_some_and(|uses| uses.names(id))
        };
        if self.staged.as_ref().is_some_and(names) {
            self.discard();
        }
        let gpu = &mut *self.gpu;
        gpu.passes.forget_picture(&mut gpu.renderer, id);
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
        resources: &PalettevResources,
        stored: u32,
    ) -> Result<(), JsValue> {
        let pixels = resources.held(stored)?;
        self.register_image(id, generation, pixels.width, pixels.height, &pixels.data)
    }

    /// Draws a recording into a `width` by `height` texture of its own, one pixel a frame unit,
    /// and keeps the texture as image `id`. Frames then draw the image by identity, and
    /// nothing is read back. The recording runs through the same planner as a frame, with
    /// the pictures, images, paragraphs and programs this surface holds; it fails as `stage`
    /// does. Returns what `stage` returns.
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
        let (plan, result) = self.plan(
            &frame,
            width,
            height,
            Placement {
                transform: Affine::IDENTITY,
                content: whole,
                whole: true,
                largest: self.max_dimension,
            },
            false,
        )?;
        self.gpu
            .render_image(u64::from(id), &plan, &self.library.programs, width, height)?;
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

    /// Draws the `width` by `height` target pixels of a frame from `left`, `top` on, and
    /// returns them before it returns: premultiplied RGBA rows, top row first. `scale` is
    /// pixels per frame unit. The frame's canvas is not touched. It fails as `stage` does.
    ///
    /// This waits for the GPU. It is for a host that shows part of a frame itself and needs the
    /// pixels with the frame; anything else reads an image with `read_image`.
    pub fn draw_now(
        &mut self,
        bytes: &[u8],
        left: u32,
        top: u32,
        width: u32,
        height: u32,
        scale: f64,
    ) -> Result<Vec<u8>, JsValue> {
        if let Some(reason) = self.lost() {
            return Err(fail("surface-lost", reason));
        }
        let frame = decode(bytes)?;
        target_size(width, height, self.max_dimension)?;
        if !(scale.is_finite() && scale > 0.0) {
            return Err(fail("frame-size", format!("a frame at scale {scale}")));
        }
        let (plan, _) = self.plan(
            &frame,
            width,
            height,
            Placement {
                transform: Affine::translate((-f64::from(left), -f64::from(top)))
                    * Affine::scale(scale),
                content: Rect::new(0.0, 0.0, f64::from(width), f64::from(height)),
                whole: true,
                largest: self.max_dimension,
            },
            false,
        )?;
        self.gpu
            .draw_now(&plan, &self.library.programs, width, height)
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

    /// Holds paragraph `stored` of the view's resource store as paragraph `id`, which frames
    /// name with `generation`. Nothing is copied or uploaded: the surface shares the layout,
    /// and draws its glyphs from the fonts the layout chose.
    pub fn register_stored_paragraph(
        &mut self,
        id: u32,
        generation: f64,
        resources: &PalettevResources,
        stored: u32,
    ) -> Result<(), JsValue> {
        let paragraph = resources.paragraph(stored)?;
        // palettev reads a font before a frame needs it, which a font it cannot read then never
        // stops.
        for run in &paragraph.runs {
            let font = self.gpu.passes.fonts.id(&run.font);
            font.map_err(|error| fail("font-data", format!("palettev reads no font here: {error}")))?;
        }
        self.release_paragraph(id);
        // Color emoji a font holds as pictures become textures here, one for each picture
        // however many paragraphs show it. Every other glyph is drawn from its font.
        let mut held = Vec::new();
        for run in &paragraph.runs {
            for picture in &run.pictures {
                let key = picture.key(run);
                if held.contains(&key) {
                    continue;
                }
                if let Some(users) = self.glyph_users.get_mut(&key) {
                    *users += 1;
                    held.push(key);
                    continue;
                }
                match self.add_glyph_picture(run, picture) {
                    Ok(textures) => {
                        self.library.glyph_pictures.insert(key.clone(), textures);
                        self.glyph_users.insert(key.clone(), 1);
                    }
                    Err(error) => {
                        self.drop_glyph_pictures(&held);
                        return Err(error);
                    }
                }
                held.push(key);
            }
        }
        // A staged frame holds what it draws already.
        self.library.paragraphs.insert(id, (generation, paragraph));
        self.paragraph_pictures.insert(id, held);
        Ok(())
    }

    pub fn release_paragraph(&mut self, id: u32) -> bool {
        if let Some(held) = self.paragraph_pictures.remove(&id) {
            self.drop_glyph_pictures(&held);
        }
        self.library.paragraphs.remove(&id).is_some()
    }

    /// `[image textures, image bytes, paragraphs, glyph pictures, glyph picture bytes, bytes of
    /// the glyph atlas]`, then what `GpuPasses::stamp_stats` tells of blurred shapes, two
    /// places another renderer counts its uploads in, what `GpuPasses::picture_stats` tells
    /// of the textures kept of pictures up to the numbers of the last frame, the clips put
    /// off their place (`clips.rs`), and those numbers.
    pub fn take_texture_stats(&mut self) -> Vec<f64> {
        let mut stats = vec![
            self.library.images.len() as f64,
            self.image_bytes as f64,
            self.library.paragraphs.len() as f64,
            self.library.glyph_pictures.len() as f64,
            self.glyph_bytes as f64,
            passes::atlas_bytes(&self.gpu.renderer) as f64,
        ];
        stats.extend(self.gpu.passes.stamp_stats());
        stats.extend([0.0, 0.0]);
        let pictures = self.gpu.passes.picture_stats();
        stats.extend(&pictures[..5]);
        stats.push(self.gpu.passes.clips_shifted());
        stats.extend(&pictures[5..]);
        stats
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
        target_size(width, height, self.max_dimension)?;
        self.gpu.settle(width, height)?;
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
        let (plan, result) = self.plan(
            &frame,
            width,
            height,
            Placement {
                transform: Affine::translate((f64::from(left), 0.0)) * Affine::scale(scale),
                content,
                whole: content == Rect::new(0.0, 0.0, f64::from(width), f64::from(height)),
                largest: self.max_dimension,
            },
            true,
        )?;
        let sequence = frame.header.sequence;
        self.staged = Some(Staged {
            plan,
            sequence,
            width,
            height,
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
        } = staged;
        self.gpu
            .render(&plan, &self.library.programs, width, height, sequence)

    }

    /// The declarations of pipelines a frame drawn now waits for (`GpuPasses::awaited`): that
    /// of what the surface opened with, and those of the passes of the staged frame. Empty for
    /// a surface that declares nothing to the page.
    pub fn awaited(&self) -> Vec<u32> {
        let plan = self.staged.as_ref().map(|staged| &staged.plan);
        self.gpu.passes.awaited(plan)
    }

    /// Drops a staged frame without drawing it.
    pub fn discard(&mut self) {
        self.staged = None;
        self.gpu.passes.ledger().release();
    }

    /// Keeps an effect program frames name by `id`, replacing the one before. `wgsl` is
    /// `None` for an effect with only a WebGL2 artifact, which a frame is refused for.
    /// `wgsl_inputs` holds bits for the input texture (1), its sampler (2) and the frame block
    /// (4). A frame carries `parameter_bytes` of std140 parameters for the program; `spans`
    /// holds `[std140 offset, WGSL offset, length]` triples, and `floats` the std140 offset of
    /// each float an SkSL counterpart takes, or nothing for parameter bytes.
    ///
    /// Check the shader contract here, before staging a frame. Where the page compiles ahead,
    /// the pipeline of the program is declared here; it is made at the first use. A shader or
    /// pipeline the device refuses is reported by `take_fault`.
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
        if let Some(wgsl) = &program.wgsl {
            self.gpu
                .passes
                .declare_program(&self.gpu.device, id, wgsl, program.std140);
        }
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
    /// Before a frame of the canvas is staged: lets go of what it must not choose to draw
    /// with, the textures kept for a target of another size and a canvas that outgrew its
    /// bounds. Nothing is let go of between staging a frame and drawing it.
    fn settle(&mut self, width: u32, height: u32) -> Result<(), JsValue> {
        self.passes.ledger().release();
        if (self.config.width, self.config.height) != (width, height) {
            self.passes.drop_pictures(&mut self.renderer);
        }
        self.passes
            .renew(&mut self.renderer, &self.device, &self.queue)
    }

    fn upload(&mut self, id: u64, width: u32, height: u32, pixels: &[u8]) {
        let size = wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Urivf palettev image"),
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            // The scene samples sRGB-encoded values without conversion, as it draws them.
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
            texture_binding_view_dimension: None,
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
            // A canvas of another size mostly shows its shapes at another size.
            self.passes.drop_stamps(&mut self.renderer);
        }
        self.passes
            .renew(&mut self.renderer, &self.device, &self.queue)?;
        let texture = self.acquire()?;
        let view = texture
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        let mut frame = GpuFrame {
            device: &self.device,
            queue: &self.queue,
            renderer: &mut self.renderer,
            passes: &mut self.passes,
            textures: &self.textures,
            format: self.config.format,
            canvas: &view,
            size: (width, height),
            held: Vec::new(),
        };
        passes::execute(&mut frame, plan, programs)?;
        let done = self.done.clone();
        self.queue
            .on_submitted_work_done(move || done.lock().unwrap().push(sequence));
        // On WebGL2 wgpu 31 copies its frame to the drawing buffer under the scissor of the
        // last draw, which would leave the rest of the canvas as it was.
        if let Some(gl) = &self.context {
            gl.disable(Gl::SCISSOR_TEST);
        }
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
        let texture = self.draw_texture(plan, programs, width, height)?;
        self.textures.insert(id, texture);
        Ok(())
    }

    /// Runs a plan whose last pass draws `view`, a target other than the canvas.
    fn draw_apart(
        &mut self,
        plan: &Plan,
        programs: &crate::effect::Programs,
        view: &wgpu::TextureView,
        size: (u32, u32),
    ) -> Result<(), JsValue> {
        let mut frame = GpuFrame {
            device: &self.device,
            queue: &self.queue,
            renderer: &mut self.renderer,
            passes: &mut self.passes,
            textures: &self.textures,
            format: self.config.format,
            canvas: view,
            size,
            held: Vec::new(),
        };
        passes::execute(&mut frame, plan, programs)
    }

    fn draw_texture(
        &mut self,
        plan: &Plan,
        programs: &crate::effect::Programs,
        width: u32,
        height: u32,
    ) -> Result<wgpu::Texture, JsValue> {
        self.passes
            .renew(&mut self.renderer, &self.device, &self.queue)?;
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Urivf palettev capture"),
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
            texture_binding_view_dimension: None,
        });
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        if let Err(error) = self.draw_apart(plan, programs, &view, (width, height)) {
            texture.destroy();
            return Err(error);
        }
        Ok(texture)
    }

    /// Runs a plan apart from the canvas and returns the pixels, waiting for the GPU.
    fn draw_now(
        &mut self,
        plan: &Plan,
        programs: &crate::effect::Programs,
        width: u32,
        height: u32,
    ) -> Result<Vec<u8>, JsValue> {
        if self.context.is_some() {
            let texture = self.draw_texture(plan, programs, width, height)?;
            let rows = self.read_gl(&texture, width, height);
            texture.destroy();
            return rows;
        }
        self.passes
            .renew(&mut self.renderer, &self.device, &self.queue)?;
        // Out of `self` while the plan runs; after a failure the next call makes another.
        let mut reader = match self.reader.take() {
            Some(reader) => reader,
            None => self.reader()?,
        };
        if (reader.config.width, reader.config.height) != (width, height) {
            reader.config.width = width;
            reader.config.height = height;
            reader.surface.configure(&self.device, &reader.config);
            let copied = reader.copy.canvas();
            copied.set_width(width);
            copied.set_height(height);
        }
        let texture = match reader.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(texture)
            | wgpu::CurrentSurfaceTexture::Suboptimal(texture) => texture,
            other => return Err(fail("image-read", format!("canvas texture: {other:?}"))),
        };
        let view = texture
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        self.draw_apart(plan, programs, &view, (width, height))?;
        self.queue.present(texture);
        let read = |error| fail("image-read", format!("{error:?}"));
        let copy = &reader.copy;
        // The picture replaces what the canvas held, its transparent pixels too.
        copy.set_global_composite_operation("copy").map_err(read)?;
        copy.draw_image_with_offscreen_canvas(&reader.canvas, 0.0, 0.0)
            .map_err(read)?;
        let mut rows = copy
            .get_image_data(0.0, 0.0, f64::from(width), f64::from(height))
            .map_err(read)?
            .data()
            .0;
        // Image data has straight alpha. Its rounding is finer than that of the premultiplied
        // pixels it came from, so these come out as they were.
        for pixel in rows.chunks_exact_mut(4) {
            let alpha = u32::from(pixel[3]);
            for channel in &mut pixel[..3] {
                *channel = ((u32::from(*channel) * alpha + 127) / 255) as u8;
            }
        }
        self.reader = Some(reader);
        Ok(rows)
    }

    fn reader(&self) -> Result<Reader, JsValue> {
        let read = |error| fail("image-read", format!("{error:?}"));
        let canvas = OffscreenCanvas::new(1, 1).map_err(read)?;
        let surface = self
            .instance
            .create_surface(wgpu::SurfaceTarget::OffscreenCanvas(canvas.clone()))
            .map_err(|error| fail("image-read", error))?;
        let options = js_sys::Object::new();
        // The pixels are read each time, so the copy is kept where the CPU reads it.
        js_sys::Reflect::set(&options, &"willReadFrequently".into(), &true.into())?;
        let copy = OffscreenCanvas::new(1, 1)
            .and_then(|canvas| canvas.get_context_with_context_options("2d", &options))
            .map_err(read)?
            .and_then(|context| context.dyn_into().ok())
            .ok_or_else(|| fail("image-read", "no 2D canvas to read with"))?;
        Ok(Reader {
            surface,
            // The next read configures the canvas with its size.
            config: wgpu::SurfaceConfiguration {
                width: 0,
                height: 0,
                ..self.config.clone()
            },
            canvas,
            copy,
        })
    }

    /// The pixels of a texture this WebGL2 surface drew, once the GPU has drawn it.
    fn read_gl(
        &self,
        texture: &wgpu::Texture,
        width: u32,
        height: u32,
    ) -> Result<Vec<u8>, JsValue> {
        use glow::HasContext;
        type Gles = wgpu::hal::api::Gles;
        // SAFETY: both handles are only read here, and wgpu keeps the objects behind them.
        let (Some(device), Some(texture)) = (unsafe { self.device.as_hal::<Gles>() }, unsafe {
            texture.as_hal::<Gles>()
        }) else {
            return Err(fail("image-read", "the surface does not draw with WebGL2"));
        };
        let wgpu::hal::gles::TextureInner::Texture { raw, .. } = texture.inner else {
            return Err(fail("image-read", "the drawing is not a texture"));
        };
        let gl = device.context().lock();
        let mut rows = vec![0; width as usize * height as usize * 4];
        // SAFETY: the calls name live objects of this context and a buffer of the size read.
        // wgpu sets the framebuffer and the packing it needs before each use of its own.
        unsafe {
            let framebuffer = gl
                .create_framebuffer()
                .map_err(|error| fail("image-read", error))?;
            gl.bind_framebuffer(glow::READ_FRAMEBUFFER, Some(framebuffer));
            gl.framebuffer_texture_2d(
                glow::READ_FRAMEBUFFER,
                glow::COLOR_ATTACHMENT0,
                glow::TEXTURE_2D,
                Some(raw),
                0,
            );
            gl.bind_buffer(glow::PIXEL_PACK_BUFFER, None);
            gl.pixel_store_i32(glow::PACK_ROW_LENGTH, 0);
            gl.read_pixels(
                0,
                0,
                width as i32,
                height as i32,
                glow::RGBA,
                glow::UNSIGNED_BYTE,
                glow::PixelPackData::Slice(Some(&mut rows)),
            );
            gl.bind_framebuffer(glow::READ_FRAMEBUFFER, None);
            gl.delete_framebuffer(framebuffer);
        }
        Ok(rows)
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
            label: Some("Urivf palettev readback"),
            size: u64::from(padded) * u64::from(height),
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("Urivf palettev readback"),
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
