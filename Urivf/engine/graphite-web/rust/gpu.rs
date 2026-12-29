// SPDX-License-Identifier: BSD-3-Clause
//! Skia's Graphite context on a wgpu device, the textures drawn apart from the canvas, and how
//! both are let go of.
//!
//! Skia draws straight into WebGPU textures of the app's device and submits to its queue, so a
//! pass of the app and a recording of Skia reach the GPU in the order they are submitted here.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use skia_safe::gpu::graphite::{
    self, BorrowedRecorder, Context, ContextOptions, ImageProvider, InsertRecordingInfo,
    InsertStatus, Recorder, RecorderOptions,
};
use skia_safe::image::RequiredProperties;
use skia_safe::{AlphaType, Color4f, ColorSpace, ColorType, Image, Surface};

use crate::passes::Passes;

/// Frames a texture drawn apart stays without being used.
const KEEP_TARGETS: u64 = 3;
/// Frames the texture of an image no surface registered stays without being drawn.
const KEEP_IMAGES: u64 = 120;
/// Times a retired context asks the queue to call back before it waits for the next surface.
const RETIREMENT_TURNS: u32 = 64;

/// Why the GPU has not taken what was drawn.
#[derive(Debug, Clone, PartialEq)]
pub enum GpuError {
    /// Skia gave no surface or image for a texture.
    Allocation(&'static str),
    /// A recording did not reach the queue.
    Submission(String),
}

impl std::fmt::Display for GpuError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Allocation(what) => write!(f, "Skia could not make {what}"),
            Self::Submission(detail) => f.write_str(detail),
        }
    }
}

struct Texture {
    image: Image,
    used: u64,
}

#[derive(Default)]
struct Cache {
    /// By the raster image's identity and whether the texture has mipmaps.
    textures: HashMap<(u32, bool), Texture>,
    /// Images a surface holds: their textures stay until `forget`.
    held: HashSet<u32>,
    frame: u64,
    uploads: f64,
    upload_bytes: f64,
}

/// The textures of raster images. Graphite asks for one whenever it draws such an image, and
/// draws nothing for an image it gets none for.
#[derive(Clone, Default)]
pub struct Textures(Rc<RefCell<Cache>>);

impl Textures {
    fn get(&self, id: u32, mipmapped: bool) -> Option<Image> {
        let mut cache = self.0.borrow_mut();
        let frame = cache.frame;
        // A texture with mipmaps serves a draw that needs none.
        let key = [(id, mipmapped), (id, true)]
            .into_iter()
            .find(|key| cache.textures.contains_key(key))?;
        let texture = cache.textures.get_mut(&key)?;
        texture.used = frame;
        Some(texture.image.clone())
    }

    /// The texture of a raster image, uploaded now unless it is there. An image that is a
    /// texture already is its own.
    pub fn of(&self, recorder: &Recorder, image: &Image, mipmapped: bool) -> Option<Image> {
        if image.is_texture_backed() {
            return Some(image.clone());
        }
        let id = image.unique_id();
        if let Some(texture) = self.get(id, mipmapped) {
            return Some(texture);
        }
        // Skia may come back here for the image while it uploads: the cache is not borrowed.
        let texture = recorder.texture_from_image(image, RequiredProperties { mipmapped })?;
        let mut cache = self.0.borrow_mut();
        let used = cache.frame;
        cache.uploads += 1.0;
        cache.upload_bytes += f64::from(image.width()) * f64::from(image.height()) * 4.0;
        cache.textures.insert(
            (id, mipmapped),
            Texture {
                image: texture.clone(),
                used,
            },
        );
        Some(texture)
    }

    /// Keeps the image's textures however long no frame draws it.
    pub fn hold(&self, image: &Image) {
        self.0.borrow_mut().held.insert(image.unique_id());
    }

    pub fn forget(&self, image: &Image) {
        let id = image.unique_id();
        let mut cache = self.0.borrow_mut();
        cache.held.remove(&id);
        cache.textures.retain(|key, _| key.0 != id);
    }

    /// `[uploads, their bytes]` so far.
    pub fn uploads(&self) -> [f64; 2] {
        let cache = self.0.borrow();
        [cache.uploads, cache.upload_bytes]
    }

    fn end_frame(&self) {
        let mut cache = self.0.borrow_mut();
        cache.frame += 1;
        let Cache {
            textures,
            held,
            frame,
            ..
        } = &mut *cache;
        textures
            .retain(|key, texture| held.contains(&key.0) || texture.used + KEEP_IMAGES >= *frame);
    }

    fn clear(&self) {
        let mut cache = self.0.borrow_mut();
        cache.textures.clear();
        cache.held.clear();
    }
}

impl ImageProvider for Textures {
    fn find_or_create(
        &self,
        recorder: &BorrowedRecorder,
        image: &Image,
        required: RequiredProperties,
    ) -> Option<Image> {
        self.of(recorder, image, required.mipmapped)
    }
}

/// A texture Skia draws into: the canvas's, a capture's, or a layer's drawn apart.
pub struct Target {
    pub surface: Surface,
    pub texture: wgpu::Texture,
}

impl Target {
    pub fn width(&self) -> i32 {
        self.texture.width() as i32
    }

    pub fn height(&self) -> i32 {
        self.texture.height() as i32
    }
}

struct Pooled {
    texture: wgpu::Texture,
    used: u64,
    /// The frame being drawn uses it, and may still read it later.
    taken: bool,
}

pub struct Gpu {
    pub device: wgpu::Device,
    pub queue: wgpu::Queue,
    pub format: wgpu::TextureFormat,
    pub textures: Textures,
    pub passes: Passes,
    /// Both are here until the surface is let go of; see `Retired`.
    context: Option<Context>,
    recorder: Option<Recorder>,
    pool: Vec<Pooled>,
    frame: u64,
}

impl Gpu {
    pub fn new(
        device: wgpu::Device,
        queue: wgpu::Queue,
        format: wgpu::TextureFormat,
    ) -> Option<Self> {
        sweep();
        let options = context_options(&device);
        let mut context =
            graphite::wgpu::context_factory::make_wgpu(&device, &queue, Some(&options))?;
        let textures = Textures::default();
        let mut options = RecorderOptions::new();
        options.set_image_provider(textures.clone());
        let recorder = context.make_recorder(Some(&options));
        let mut gpu = Self {
            passes: Passes::new(format),
            device,
            queue,
            format,
            textures,
            context: Some(context),
            recorder,
            pool: Vec::new(),
            frame: 0,
        };
        // Skia's own first uploads leave now, and not with the first frame.
        if gpu.recorder.is_none() || gpu.flush().is_err() {
            return None;
        }
        Some(gpu)
    }

    pub fn color_type(&self) -> ColorType {
        match self.format {
            wgpu::TextureFormat::Bgra8Unorm => ColorType::BGRA8888,
            _ => ColorType::RGBA8888,
        }
    }

    pub fn recorder(&mut self) -> &mut Recorder {
        self.recorder.as_mut().expect("the surface is open")
    }

    fn context(&mut self) -> &mut Context {
        self.context.as_mut().expect("the surface is open")
    }

    /// A texture Skia and the effect passes both draw into and read.
    pub fn texture(&self, width: u32, height: u32) -> wgpu::Texture {
        self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Urivf Graphite target"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: self.format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                | wgpu::TextureUsages::TEXTURE_BINDING
                | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
            texture_binding_view_dimension: None,
        })
    }

    /// A pooled texture of this size, for the frame being drawn alone. Nothing says what it
    /// holds. The frame's recordings read it until they are submitted, so the frame takes it
    /// once.
    pub fn spare(&mut self, width: u32, height: u32) -> wgpu::Texture {
        let frame = self.frame;
        let found = self.pool.iter_mut().find(|pooled| {
            !pooled.taken && (pooled.texture.width(), pooled.texture.height()) == (width, height)
        });
        if let Some(pooled) = found {
            pooled.taken = true;
            pooled.used = frame;
            return pooled.texture.clone();
        }
        let texture = self.texture(width, height);
        self.pool.push(Pooled {
            texture: texture.clone(),
            used: frame,
            taken: true,
        });
        texture
    }

    /// Lets Skia draw into `texture`, on what it holds.
    pub fn draw_into(&mut self, texture: wgpu::Texture) -> Result<Target, GpuError> {
        let color_type = self.color_type();
        let surface = graphite::wgpu::surfaces::wrap_texture(
            self.recorder(),
            &texture,
            color_type,
            ColorSpace::new_srgb(),
            None,
        )
        .ok_or(GpuError::Allocation("a surface for a texture"))?;
        Ok(Target { surface, texture })
    }

    /// A transparent target of the frame being drawn.
    pub fn layer(&mut self, width: u32, height: u32) -> Result<Target, GpuError> {
        let texture = self.spare(width, height);
        let mut target = self.draw_into(texture)?;
        target
            .surface
            .canvas()
            .clear(Color4f::new(0.0, 0.0, 0.0, 0.0));
        Ok(target)
    }

    /// An image that samples `texture`, premultiplied and top row first.
    pub fn image(&mut self, texture: &wgpu::Texture) -> Result<Image, GpuError> {
        let color_type = self.color_type();
        graphite::wgpu::images::wrap_texture(
            self.recorder(),
            texture,
            color_type,
            AlphaType::Premul,
            ColorSpace::new_srgb(),
        )
        .ok_or(GpuError::Allocation("an image of a texture"))
    }

    /// Submits everything drawn so far. A pass submitted afterwards reads it, and the targets
    /// go on taking draws, inside the layers they have open.
    pub fn flush(&mut self) -> Result<(), GpuError> {
        let mut recording = self
            .recorder()
            .snap()
            .ok_or_else(|| GpuError::Submission("Skia recorded nothing it can draw".into()))?;
        let context = self.context();
        let status = context.insert_recording(&InsertRecordingInfo::new(&mut recording));
        if status != InsertStatus::Success {
            return Err(GpuError::Submission(format!(
                "Skia refused the recording: {status:?}"
            )));
        }
        if !context.submit(None) {
            return Err(GpuError::Submission(
                "Skia could not submit the frame".into(),
            ));
        }
        Ok(())
    }

    /// Lets go of what only the frame just submitted needed.
    pub fn end_frame(&mut self) {
        self.textures.end_frame();
        self.frame += 1;
        let frame = self.frame;
        self.pool.retain_mut(|pooled| {
            pooled.taken = false;
            // A texture still to be read is freed by the browser once it has been.
            let keep = pooled.used + KEEP_TARGETS >= frame;
            if !keep {
                pooled.texture.destroy();
            }
            keep
        });
        self.check();
    }

    /// Runs what Skia does once submitted work is finished.
    pub fn check(&mut self) {
        if let Some(context) = &mut self.context {
            context.check_async_work_completion();
        }
    }

    /// `[textures drawn apart kept, their bytes]`.
    pub fn pool_stats(&self) -> [f64; 2] {
        let bytes = |pooled: &Pooled| {
            f64::from(pooled.texture.width()) * f64::from(pooled.texture.height()) * 4.0
        };
        [self.pool.len() as f64, self.pool.iter().map(bytes).sum()]
    }
}

/// Skia's options for the one recorder of a surface.
///
/// Every recording is inserted as soon as it is snapped (`Gpu::flush`), and a recording that
/// is not ends the surface, so Skia is told the order holds. It then keeps its glyph, path and
/// clip atlases from one recording to the next. Left to its default it empties them at every
/// snap, and each frame places and uploads the glyphs on the screen again.
fn context_options(device: &wgpu::Device) -> ContextOptions {
    let mut options = ContextOptions::new();
    // skia-safe 0.159.0 has a setter for `fUseDrawListLayer` alone. `Handle` is transparent
    // over the struct bindgen writes, which the size below would not equal after a change of
    // that.
    const _: () = assert!(
        size_of::<ContextOptions>() == size_of::<skia_bindings::skgpu_graphite_ContextOptions>()
    );
    // SAFETY: `ContextOptions` is `repr(transparent)` over this struct, and `options` is
    // borrowed for the write alone.
    let native =
        unsafe { &mut *(&raw mut options).cast::<skia_bindings::skgpu_graphite_ContextOptions>() };
    native.fRequireOrderedRecordings = true;
    // What `make_wgpu` does by itself only when it gets no options: wgpu's GL has no
    // multisampled textures to resolve.
    if device.adapter_info().backend == wgpu::Backend::Gl {
        native.fInternalMultisampleCount = skia_bindings::skgpu_graphite_SampleCount::k1;
    }
    options
}

impl Drop for Gpu {
    fn drop(&mut self) {
        // The recorder drops its image provider in its own destructor, where an image would
        // reach back into it.
        self.textures.clear();
        self.pool.clear();
        if let Some(context) = self.context.take() {
            retire(Retired {
                recorder: self.recorder.take(),
                context,
                _device: self.device.clone(),
                queue: self.queue.clone(),
            });
        }
    }
}

/// A context whose surface is gone. Skia stops the whole module when a context goes with work
/// the GPU has not finished, and a browser never lets it wait: so the context stays until its
/// queue says the work is done. Every image and surface made with it is gone before it is here.
///
/// Fields drop in their order: the recorder, the context, then the device under both.
struct Retired {
    recorder: Option<Recorder>,
    context: Context,
    _device: wgpu::Device,
    queue: wgpu::Queue,
}

thread_local! {
    static RETIRED: RefCell<Vec<Retired>> = const { RefCell::new(Vec::new()) };
}

fn retire(mut retired: Retired) {
    // What was drawn and never submitted holds on to the recorder.
    if let Some(recorder) = &mut retired.recorder {
        drop(recorder.snap());
    }
    let queue = retired.queue.clone();
    RETIRED.with_borrow_mut(|all| all.push(retired));
    wake(queue, RETIREMENT_TURNS);
}

/// Sweeps once the work submitted so far is done. Skia asked the queue first, so it knows by
/// then.
fn wake(queue: wgpu::Queue, turns: u32) {
    let again = queue.clone();
    queue.on_submitted_work_done(move || {
        if sweep() > 0 && turns > 0 {
            wake(again, turns - 1);
        }
    });
}

/// Lets go of the retired contexts whose work is finished. Returns how many are left.
pub fn sweep() -> usize {
    let mut done = Vec::new();
    let mut busy = Vec::new();
    for mut retired in RETIRED.take() {
        retired.context.check_async_work_completion();
        if retired.context.has_unfinished_gpu_work() {
            busy.push(retired);
        } else {
            done.push(retired);
        }
    }
    drop(done);
    RETIRED.with_borrow_mut(|all| {
        all.extend(busy);
        all.len()
    })
}
