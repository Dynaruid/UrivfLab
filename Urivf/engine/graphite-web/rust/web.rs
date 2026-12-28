// SPDX-License-Identifier: BSD-3-Clause
//! The surface the browser loader drives: one canvas, one WebGPU device, frames in and their
//! completions out.
//!
//! wgpu opens the canvas with the browser's WebGPU and no other backend, and Skia Graphite
//! draws into the canvas's own texture. The functions are those of the femtovg module, so one
//! set of SDK classes drives either.

use std::cell::{OnceCell, RefCell};
use std::fmt::Display;
use std::sync::{Arc, Mutex};

use skia_safe::{Color4f, Image, Rect};
use wasm_bindgen::prelude::*;
use web_sys::{HtmlCanvasElement, OffscreenCanvas, OffscreenCanvasRenderingContext2d};

use crate::codec;
use crate::gpu::{sweep, Gpu, GpuError, Target};
use crate::painter::Painter;
use crate::program::{Program, Wgsl};
use crate::resources::{raster, GraphiteResources};
use crate::scene::{Held, Library, Scene, SceneError, Stats};
use crate::wire;

/// Changes whenever the exported functions or their arguments change.
const ABI_VERSION: u32 = 1;
/// Effect programs a surface holds, the SDK's own included.
const MAX_PROGRAMS: usize = 256;
/// Image textures, captures included, as much as CanvasKit keeps for decoded images
/// (`webImageByteBudget`).
const IMAGE_BYTES: usize = 256 * 1024 * 1024;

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

pub(crate) fn decode(bytes: &[u8]) -> Result<wire::Frame, JsValue> {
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

type Shared<T> = Arc<Mutex<T>>;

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

/// Where a frame goes in its target: `left`, `top` of the frame's origin in pixels, the pixels
/// it may touch, and pixels per frame unit.
#[derive(Clone, Copy)]
struct Placement {
    origin: (f32, f32),
    /// `None` when the frame may touch the whole target.
    content: Option<Rect>,
    scale: f32,
}

/// A frame built and checked, which only the drawing remains of.
struct Staged {
    scene: Scene,
    placement: Placement,
    sequence: f64,
    width: u32,
    height: u32,
}

/// Fields drop in their order. What Skia made with the context goes before the context, which
/// `gpu` keeps until its work is done.
#[wasm_bindgen]
pub struct GraphiteSurface {
    /// A frame built by `stage` that `present` draws.
    staged: Option<Staged>,
    library: Library,
    gpu: Gpu,
    instance: wgpu::Instance,
    canvas: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
    /// Made by the first `draw_now`.
    reader: Option<Reader>,
    /// The largest target width or height this GPU accepts.
    max_dimension: u32,
    image_bytes: usize,
    /// Sequences of the frames whose last submit the GPU has finished.
    done: Shared<Vec<f64>>,
    lost: Shared<Option<String>>,
    fault: Shared<Option<String>>,
    description: String,
}

fn global(name: &str) -> JsValue {
    js_sys::Reflect::get(&js_sys::global(), &name.into()).unwrap_or(JsValue::UNDEFINED)
}

fn webgpu_available() -> Result<(), JsValue> {
    if global("isSecureContext").as_bool() == Some(false) {
        return Err(fail(
            "webgpu-unavailable",
            "WebGPU needs a secure context (HTTPS or localhost)",
        ));
    }
    let has_gpu = js_sys::Reflect::get(&global("navigator"), &"gpu".into())
        .is_ok_and(|gpu| !gpu.is_undefined() && !gpu.is_null());
    if !has_gpu {
        return Err(fail(
            "webgpu-unavailable",
            "this browser does not expose navigator.gpu",
        ));
    }
    Ok(())
}

/// Opens the canvas with the browser's WebGPU. The canvas must not have another context.
#[wasm_bindgen]
pub async fn open_webgpu(canvas: HtmlCanvasElement) -> Result<GraphiteSurface, JsValue> {
    webgpu_available()?;
    let width = canvas.width().max(1);
    let height = canvas.height().max(1);
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = wgpu::Backends::BROWSER_WEBGPU;
    let instance = wgpu::Instance::new(descriptor);
    let canvas = instance
        .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
        .map_err(|error| fail("webgpu-surface", error))?;
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            compatible_surface: Some(&canvas),
            ..Default::default()
        })
        .await
        .map_err(|error| fail("webgpu-adapter", error))?;
    let info = adapter.get_info();
    if info.backend != wgpu::Backend::BrowserWebGpu {
        return Err(fail(
            "backend-mismatch",
            format!(
                "a webgpu surface needs wgpu's BrowserWebGpu backend, and the adapter draws with {:?}",
                info.backend
            ),
        ));
    }
    let (device, queue) = adapter
        .request_device(&wgpu::DeviceDescriptor {
            label: Some("Urivf Graphite"),
            // The default texture size limit is 8192; take what the adapter offers.
            required_limits: wgpu::Limits::default().using_resolution(adapter.limits()),
            ..Default::default()
        })
        .await
        .map_err(|error| fail("webgpu-device", error))?;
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

    let capabilities = canvas.get_capabilities(&adapter);
    // Skia writes sRGB-encoded values, as CanvasKit does, into a plain 8-bit target.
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
    let alpha_mode = wgpu::CompositeAlphaMode::PreMultiplied;
    if !capabilities.alpha_modes.contains(&alpha_mode) {
        return Err(fail(
            "webgpu-surface",
            format!(
                "the canvas composites {:?}, not {alpha_mode:?}",
                capabilities.alpha_modes
            ),
        ));
    }
    let mut config = canvas
        .get_default_config(&adapter, width, height)
        .ok_or_else(|| fail("webgpu-surface", "the adapter cannot present to the canvas"))?;
    config.format = format;
    config.alpha_mode = alpha_mode;
    // Effects read what the frame has drawn on the canvas's own texture.
    config.usage |= wgpu::TextureUsages::COPY_SRC | wgpu::TextureUsages::TEXTURE_BINDING;
    canvas.configure(&device, &config);

    let max_dimension = device.limits().max_texture_dimension_2d;
    target_size(width, height, max_dimension)?;
    let gpu = Gpu::new(device, queue, format).ok_or_else(|| {
        fail(
            "webgpu-device",
            "Skia makes no Graphite context on the device",
        )
    })?;
    // Browsers leave the WebGPU adapter name empty unless the page may see it.
    let description = [
        "Skia Graphite on wgpu",
        &format!("{:?} {format:?}", info.backend),
        &info.name,
        &info.driver_info,
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect::<Vec<_>>()
    .join(" ");
    Ok(GraphiteSurface {
        staged: None,
        library: Library::default(),
        gpu,
        instance,
        canvas,
        config,
        reader: None,
        max_dimension,
        image_bytes: 0,
        done: Shared::default(),
        lost,
        fault,
        description,
    })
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

/// What `stage` returns: `[sequence, drawn, paragraphs, passes, backdrops, filtered layers,
/// isolated layers, effects of parameter bytes, WGSL effects of floats, SkSL effects, blurs of
/// the renderer's own, shader paints, glyphs]`. Skia tells neither of the last but one, and
/// blurs on its own.
fn told(sequence: f64, stats: &Stats) -> Vec<f64> {
    let mut values = vec![sequence];
    values.extend(
        [
            stats.drawn,
            stats.paragraphs,
            stats.passes,
            stats.backdrops,
            stats.filtered_layers,
            stats.isolated_layers,
            stats.app_programs,
            stats.wgsl_effects,
            stats.sksl_effects,
            0,
            stats.shader_paints,
            0,
        ]
        .map(f64::from),
    );
    values
}

#[wasm_bindgen]
impl GraphiteSurface {
    /// The browser API the surface was opened for.
    pub fn api(&self) -> String {
        "webgpu".to_owned()
    }

    /// The browser API of the adapter wgpu draws with, which opening checked.
    pub fn backend(&self) -> String {
        "webgpu".to_owned()
    }

    pub fn describe(&self) -> String {
        self.description.clone()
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

    /// Keeps an image frames draw by identity: `pixels` are premultiplied sRGB RGBA rows.
    pub fn register_image(
        &mut self,
        id: u32,
        generation: f64,
        width: u32,
        height: u32,
        pixels: &[u8],
    ) -> Result<(), JsValue> {
        self.hold(id, generation, raster(width, height, pixels.to_vec())?)
    }

    /// Keeps image `stored` of the view's resource store as image `id`. The surface shares its
    /// pixels, and makes a texture of them when a frame first draws the image.
    pub fn register_stored_image(
        &mut self,
        id: u32,
        generation: f64,
        resources: &GraphiteResources,
        stored: u32,
    ) -> Result<(), JsValue> {
        self.hold(id, generation, resources.held(stored)?.clone())
    }

    /// Draws a recording into a `width` by `height` texture of its own, one pixel a frame unit,
    /// and keeps the texture as image `id`. Frames then draw the image by identity, and
    /// nothing is read back. The recording draws as a frame does, with the pictures, images,
    /// paragraphs and programs this surface holds; it fails as `stage` does. Returns what
    /// `stage` returns.
    pub fn render_image(
        &mut self,
        id: u32,
        generation: f64,
        bytes: &[u8],
        width: u32,
        height: u32,
    ) -> Result<Vec<f64>, JsValue> {
        self.open()?;
        let size = self.image_fits(id, width, height)?;
        let frame = decode(bytes)?;
        let scene = self.build(&frame)?;
        let texture = self.gpu.texture(width, height);
        let placement = Placement {
            origin: (0.0, 0.0),
            content: None,
            scale: 1.0,
        };
        self.draw(&texture, &scene, placement)?;
        let image = self.gpu.image(&texture).map_err(undrawn)?;
        self.gpu.end_frame();
        self.image_bytes += size;
        self.library.images.insert(
            id,
            Held {
                generation,
                image,
                mipmapped: OnceCell::new(),
                bytes: size,
                texture: Some(texture),
            },
        );
        Ok(told(frame.header.sequence, &scene.stats))
    }

    /// Reads back an image `render_image` drew. Resolves with its premultiplied RGBA rows, top
    /// row first, once the GPU has copied them. Only a request for bytes reaches this.
    pub fn read_image(&mut self, id: u32) -> Result<js_sys::Promise, JsValue> {
        self.open()?;
        let texture = self
            .library
            .images
            .get(&id)
            .and_then(|image| image.texture.as_ref())
            .ok_or_else(|| fail("image-read", format!("the surface drew no image {id}")))?;
        Ok(self.read(texture))
    }

    /// Draws the `width` by `height` target pixels of a frame from `left`, `top` on, and
    /// returns them before it returns: premultiplied RGBA rows, top row first. `scale` is
    /// pixels per frame unit. The frame's canvas is not touched. It fails as `stage` does.
    ///
    /// This waits for the GPU. It is for a host that shows part of a frame itself and needs the
    /// pixels in the task that composes the view, such as a platform view behind Flutter-drawn
    /// foreground.
    #[allow(clippy::too_many_arguments)]
    pub fn draw_now(
        &mut self,
        bytes: &[u8],
        left: u32,
        top: u32,
        width: u32,
        height: u32,
        scale: f64,
    ) -> Result<Vec<u8>, JsValue> {
        self.open()?;
        let frame = decode(bytes)?;
        target_size(width, height, self.max_dimension)?;
        if !(scale.is_finite() && scale > 0.0) {
            return Err(fail("frame-size", format!("a frame at scale {scale}")));
        }
        let scene = self.build(&frame)?;
        let placement = Placement {
            origin: (-(left as f32), -(top as f32)),
            content: None,
            scale: scale as f32,
        };
        // Out of `self` while it draws; after a failure the next call makes another.
        let mut reader = match self.reader.take() {
            Some(reader) => reader,
            None => self.reader()?,
        };
        if (reader.config.width, reader.config.height) != (width, height) {
            reader.config.width = width;
            reader.config.height = height;
            reader.surface.configure(&self.gpu.device, &reader.config);
            let copied = reader.copy.canvas();
            copied.set_width(width);
            copied.set_height(height);
        }
        let texture = match reader.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(texture)
            | wgpu::CurrentSurfaceTexture::Suboptimal(texture) => texture,
            other => return Err(fail("image-read", format!("canvas texture: {other:?}"))),
        };
        self.draw(&texture.texture, &scene, placement)?;
        self.gpu.queue.present(texture);
        self.gpu.end_frame();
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
        codec::premultiply(&mut rows);
        self.reader = Some(reader);
        Ok(rows)
    }

    pub fn release_image(&mut self, id: u32) -> bool {
        let Some(held) = self.library.images.remove(&id) else {
            return false;
        };
        // A staged frame may draw it.
        self.staged = None;
        self.image_bytes -= held.bytes;
        self.gpu.textures.forget(&held.image);
        if let Some(texture) = &held.texture {
            // The GPU frees it once the frames that read it are done.
            texture.destroy();
        }
        true
    }

    /// Holds paragraph `stored` of the view's resource store as paragraph `id`, which frames
    /// name with `generation`. Nothing is copied or uploaded: the surface shares the layout.
    pub fn register_stored_paragraph(
        &mut self,
        id: u32,
        generation: f64,
        resources: &GraphiteResources,
        stored: u32,
    ) -> Result<(), JsValue> {
        let paragraph = resources.paragraph(stored)?;
        // A staged frame holds what it draws already.
        self.library.paragraphs.insert(id, (generation, paragraph));
        Ok(())
    }

    pub fn release_paragraph(&mut self, id: u32) -> bool {
        self.library.paragraphs.remove(&id).is_some()
    }

    /// `[images, image bytes, paragraphs, uploads of images so far, bytes of those]`.
    pub fn take_texture_stats(&mut self) -> Vec<f64> {
        let [uploads, uploaded] = self.gpu.textures.uploads();
        let mut stats = [0.0; 13];
        stats[0] = self.library.images.len() as f64;
        stats[1] = self.image_bytes as f64;
        stats[2] = self.library.paragraphs.len() as f64;
        stats[11] = uploads;
        stats[12] = uploaded;
        stats.to_vec()
    }

    /// Draws one frame into a `width` by `height` pixel target.
    ///
    /// The frame covers `left..right` and `0..bottom` of the target, `scale` pixels per frame
    /// unit; the rest of the target stays transparent. Returns what `stage` returns.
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
    ///
    /// Everything of a frame that can be refused is refused here, its images uploaded and its
    /// shaders compiled: a canvas shows whatever its texture holds when the task ends, so
    /// nothing may stop a frame once `present` has taken the texture.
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
        // A failed replacement must never leave the frame before available to present.
        self.staged = None;
        self.open()?;
        let frame = decode(bytes)?;
        target_size(width, height, self.max_dimension)?;
        if !(scale.is_finite() && scale > 0.0) || left >= right || right > width || bottom > height
        {
            return Err(fail(
                "frame-size",
                format!(
                    "content {left}..{right} x 0..{bottom} at scale {scale} does not fit {width}x{height}"
                ),
            ));
        }
        let scene = self.build(&frame)?;
        let sequence = frame.header.sequence;
        let result = told(sequence, &scene.stats);
        let whole = (left, right, bottom) == (0, width, height);
        self.staged = Some(Staged {
            scene,
            placement: Placement {
                origin: (left as f32, 0.0),
                content: (!whole).then(|| Rect::new(left as f32, 0.0, right as f32, bottom as f32)),
                scale: scale as f32,
            },
            sequence,
            width,
            height,
        });
        Ok(result)
    }

    /// Draws the frame `stage` built.
    pub fn present(&mut self) -> Result<(), JsValue> {
        let Some(staged) = self.staged.take() else {
            return Err(fail("frame-scene", "no staged frame to present"));
        };
        self.open()?;
        if (self.config.width, self.config.height) != (staged.width, staged.height) {
            // Configuring also sizes the canvas backing store.
            self.config.width = staged.width;
            self.config.height = staged.height;
            self.canvas.configure(&self.gpu.device, &self.config);
        }
        let texture = self.acquire()?;
        self.draw(&texture.texture, &staged.scene, staged.placement)?;
        let done = self.done.clone();
        self.gpu
            .queue
            .on_submitted_work_done(move || done.lock().unwrap().push(staged.sequence));
        self.gpu.queue.present(texture);
        self.gpu.end_frame();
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
    /// each float of an effect given floats, or nothing for parameter bytes.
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
        let invalid =
            |detail: &str| fail("program-invalid", format!("effect program {id}: {detail}"));
        if id == 0 {
            return Err(invalid("identity 0 names no program"));
        }
        let programs = &mut self.library.programs;
        if !programs.contains_key(&id) && programs.len() >= MAX_PROGRAMS {
            return Err(fail(
                "program-budget",
                format!("a surface holds at most {MAX_PROGRAMS} effect programs"),
            ));
        }
        if !spans.len().is_multiple_of(3) {
            return Err(invalid("parameter spans are not triples"));
        }
        if wgsl_inputs & !7 != 0 {
            return Err(invalid("invalid effect input bindings"));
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
            std140: parameter_bytes,
            spans: spans
                .chunks_exact(3)
                .map(|span| [span[0], span[1], span[2]])
                .collect(),
            floats,
        };
        let limit = self.gpu.device.limits().max_uniform_buffer_binding_size;
        program.check(limit.into()).map_err(invalid)?;
        // The pipeline of a program registered again is of the program before.
        self.gpu.passes.forget(id);
        programs.insert(id, program);
        Ok(())
    }

    pub fn program_count(&self) -> usize {
        self.library.programs.len()
    }

    /// `[textures drawn apart kept, their bytes]`.
    pub fn pass_texture_stats(&self) -> Vec<f64> {
        self.gpu.pool_stats().to_vec()
    }

    /// Sequences of the frames the GPU has finished since the last call. A frame is finished
    /// once the last commands submitted for it are: wgpu tells through
    /// `Queue::on_submitted_work_done`.
    pub fn poll(&mut self) -> Vec<f64> {
        if self.lost().is_some() {
            // Its frames were discarded, not completed, whatever a lost device says of them.
            self.done.lock().unwrap().clear();
            return Vec::new();
        }
        self.gpu.check();
        sweep();
        std::mem::take(&mut *self.done.lock().unwrap())
    }

    /// Why the surface can no longer draw, once the GPU device is gone or a drawing broke off.
    pub fn lost(&self) -> Option<String> {
        self.lost.lock().unwrap().clone()
    }

    /// The first GPU error reported since the last call. WebGPU reports them after the submit.
    pub fn take_fault(&mut self) -> Option<String> {
        self.fault.lock().unwrap().take()
    }
}

fn undrawn(error: GpuError) -> JsValue {
    fail("surface-lost", error)
}

impl GraphiteSurface {
    /// Fails once the surface can no longer draw.
    fn open(&self) -> Result<(), JsValue> {
        match self.lost() {
            Some(reason) => Err(fail("surface-lost", reason)),
            None => Ok(()),
        }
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

    fn hold(&mut self, id: u32, generation: f64, image: Image) -> Result<(), JsValue> {
        let bytes = self.image_fits(id, image.width() as u32, image.height() as u32)?;
        self.open()?;
        self.gpu.textures.hold(&image);
        self.image_bytes += bytes;
        self.library.images.insert(
            id,
            Held {
                generation,
                image,
                mipmapped: OnceCell::new(),
                bytes,
                texture: None,
            },
        );
        Ok(())
    }

    /// The scene of a frame, with the texture of every image it draws in place.
    fn build(&mut self, frame: &wire::Frame) -> Result<Scene, JsValue> {
        let textures = self.gpu.textures.clone();
        let recorder = self.gpu.recorder();
        let scene = self.library.build(frame, recorder).map_err(scene_failure)?;
        scene.each_image(&mut |image, mipmapped| {
            textures
                .of(recorder, image, mipmapped)
                .map(drop)
                .ok_or_else(|| {
                    fail(
                        "image-budget",
                        format!(
                            "Skia could not make a texture of a {}x{} image",
                            image.width(),
                            image.height()
                        ),
                    )
                })
        })?;
        Ok(scene)
    }

    fn acquire(&mut self) -> Result<wgpu::SurfaceTexture, JsValue> {
        // A canvas resized behind wgpu's back reports an outdated configuration once.
        for _ in 0..2 {
            match self.canvas.get_current_texture() {
                wgpu::CurrentSurfaceTexture::Success(texture)
                | wgpu::CurrentSurfaceTexture::Suboptimal(texture) => return Ok(texture),
                wgpu::CurrentSurfaceTexture::Outdated => {
                    self.canvas.configure(&self.gpu.device, &self.config)
                }
                other => return Err(fail("surface-lost", format!("canvas texture: {other:?}"))),
            }
        }
        Err(fail("surface-lost", "canvas texture stays outdated"))
    }

    /// Draws a scene on a cleared texture and submits it. What Skia holds after a failure is
    /// no frame's, so the surface ends with one.
    fn draw(
        &mut self,
        texture: &wgpu::Texture,
        scene: &Scene,
        placement: Placement,
    ) -> Result<(), JsValue> {
        let drawn = self
            .gpu
            .draw_into(texture.clone())
            .and_then(|mut target| self.paint(&mut target, scene, placement));
        drawn.map_err(|error| {
            let reason = format!("a drawing broke off: {error}");
            self.lost.lock().unwrap().get_or_insert(reason.clone());
            fail("surface-lost", reason)
        })
    }

    fn paint(
        &mut self,
        target: &mut Target,
        scene: &Scene,
        placement: Placement,
    ) -> Result<(), GpuError> {
        let canvas = target.surface.canvas();
        canvas.clear(Color4f::new(0.0, 0.0, 0.0, 0.0));
        if let Some(content) = &placement.content {
            canvas.clip_rect(content, None, false);
        }
        canvas.translate(placement.origin);
        canvas.scale((placement.scale, placement.scale));
        Painter {
            gpu: &mut self.gpu,
            programs: &self.library.programs,
            sksl: &self.library.sksl,
        }
        .draw(target, scene)?;
        self.gpu.flush()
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

    /// Copies a texture this surface drew into a buffer and maps it. The promise resolves with
    /// RGBA rows without the padding a buffer copy puts after each row.
    fn read(&self, texture: &wgpu::Texture) -> js_sys::Promise {
        let (width, height) = (texture.width(), texture.height());
        let device = &self.gpu.device;
        let row = width * 4;
        let padded = row.next_multiple_of(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT);
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Urivf Graphite readback"),
            size: u64::from(padded) * u64::from(height),
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("Urivf Graphite readback"),
        });
        encoder.copy_texture_to_buffer(
            texture.as_image_copy(),
            wgpu::TexelCopyBufferInfo {
                buffer: &buffer,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(padded),
                    rows_per_image: Some(height),
                },
            },
            texture.size(),
        );
        self.gpu.queue.submit([encoder.finish()]);
        // A WebGPU canvas draws BGRA; the rows leave as RGBA either way.
        let swap = self.config.format == wgpu::TextureFormat::Bgra8Unorm;
        js_sys::Promise::new(&mut |resolve, reject| {
            let mapped = buffer.clone();
            buffer
                .slice(..)
                .map_async(wgpu::MapMode::Read, move |result| {
                    let rows = result.map_err(|error| error.to_string()).and_then(|()| {
                        let view = mapped.slice(..).get_mapped_range();
                        let view = view.map_err(|error| error.to_string())?;
                        let mut rows = Vec::with_capacity(row as usize * height as usize);
                        for line in view.chunks_exact(padded as usize) {
                            rows.extend_from_slice(&line[..row as usize]);
                        }
                        Ok(rows)
                    });
                    mapped.destroy();
                    let _ = match rows {
                        Ok(mut rows) => {
                            if swap {
                                for pixel in rows.chunks_exact_mut(4) {
                                    pixel.swap(0, 2);
                                }
                            }
                            let rows = js_sys::Uint8Array::from(rows.as_slice());
                            resolve.call1(&JsValue::NULL, &rows)
                        }
                        Err(error) => reject.call1(&JsValue::NULL, &fail("image-read", error)),
                    };
                });
        })
    }
}
