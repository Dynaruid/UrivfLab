// SPDX-License-Identifier: BSD-3-Clause
//! Effects that run in GPU passes of their own: the programs the SDK registers with a surface,
//! and the effects a frame asks of them.
//!
//! palettev cannot run a custom shader inside a scene. A frame whose layer or backdrop filter needs
//! one is drawn in parts: the content so far goes to a texture, an effect pass runs the program
//! over a region of it into another texture, and the next part draws both. A program is WGSL,
//! as `urivf-wgsl` compiles it, which wgpu runs on WebGPU and on WebGL2 alike; the frame names
//! it by identity and carries only its inputs.

use std::collections::HashMap;

use kurbo::{Affine, Rect};
use peniko::ImageQuality;

use crate::paint::{self, Refusal};
use crate::wire::{Command, Record};

/// The SDK's own effects, which every surface holds from the start.
pub const BOUNDED_BLUR: u32 = 1;
pub const GAUSSIAN_BLUR: u32 = 2;
pub const COLOR_MATRIX: u32 = 3;
/// One axis of a Gaussian blur whose sigma ramps across its bounds.
pub const VARIABLE_BLUR: u32 = 4;
/// Draws its input at another size, weighted as a level of a variable blur.
pub const RESAMPLE: u32 = 5;
pub const MORPHOLOGY: u32 = 6;
pub const COLOR_FILTER: u32 = 7;

/// Effect codes in a paint's image filter section.
mod code {
    pub const COLOR_MODE: u32 = 10;
    pub const COLOR_MATRIX: u32 = 11;
    pub const LINEAR_TO_SRGB: u32 = 12;
    pub const SRGB_TO_LINEAR: u32 = 13;
    pub const BLUR: u32 = 20;
    pub const DILATE: u32 = 21;
    pub const ERODE: u32 = 22;
    pub const MATRIX: u32 = 23;
    pub const COMPOSE: u32 = 24;
    pub const RUNTIME: u32 = 25;
    pub const VARIABLE_BLUR: u32 = 26;
    pub const WEBGL2: u32 = 27;
    pub const REFERENCE: u32 = 31;
}

/// A program's WGSL.
#[derive(Debug, Clone, PartialEq)]
pub struct Wgsl {
    pub source: String,
    pub entry_point: String,
    /// The entry point reads the input texture at 0/0 and samples it with 0/1.
    pub texture: bool,
    pub sampler: bool,
    /// It reads the frame block at 0/2.
    pub frame: bool,
    /// WGSL bytes of its parameter block at 1/0; zero when it reads none.
    pub parameters: u32,
}

impl Wgsl {
    /// Check the fragment interface once per registered program, before any split frame draws.
    pub fn validate_bindings(&self) -> Result<(), Refusal> {
        use wgpu::naga::{
            self, AddressSpace, ImageClass, ImageDimension, ScalarKind, ShaderStage, TypeInner,
        };
        let module = naga::front::wgsl::parse_str(&self.source).map_err(|_| "invalid WGSL")?;
        let index = module
            .entry_points
            .iter()
            .position(|entry| {
                entry.stage == ShaderStage::Fragment && entry.name == self.entry_point
            })
            .ok_or("missing WGSL fragment entry point")?;
        let info = naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::empty(),
        )
        .validate(&module)
        .map_err(|_| "invalid WGSL module")?;
        let mut bindings = [false; 4];
        for (handle, global) in module.global_variables.iter() {
            if info.get_entry_point(index)[handle].is_empty() {
                continue;
            }
            let Some(binding) = &global.binding else {
                continue;
            };
            let ty = &module.types[global.ty].inner;
            match (binding.group, binding.binding, global.space, ty) {
                (
                    0,
                    0,
                    AddressSpace::Handle,
                    TypeInner::Image {
                        dim: ImageDimension::D2,
                        arrayed: false,
                        class:
                            ImageClass::Sampled {
                                kind: ScalarKind::Float,
                                multi: false,
                            },
                    },
                ) => bindings[0] = true,
                (0, 1, AddressSpace::Handle, TypeInner::Sampler { comparison: false }) => {
                    bindings[1] = true
                }
                (0, 2, AddressSpace::Uniform, TypeInner::Struct { span: 32, .. }) => {
                    bindings[2] = true
                }
                (1, 0, AddressSpace::Uniform, TypeInner::Struct { span, .. })
                    if *span == self.parameters =>
                {
                    bindings[3] = true
                }
                _ => return Err("unsupported WGSL effect binding"),
            }
        }
        if bindings != [self.texture, self.sampler, self.frame, self.parameters > 0] {
            return Err("WGSL bindings do not match the effect program");
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Program {
    /// `None` for an effect that ships only a WebGL2 artifact, which no surface runs.
    pub wgsl: Option<Wgsl>,
    /// std140 bytes of the parameter block a frame carries for the program.
    pub std140: u32,
    /// `[std140 offset, WGSL offset, length]` runs that copy std140 bytes into the WGSL block.
    pub spans: Vec<[u32; 3]>,
    /// For float inputs: the std140 offset of each float.
    pub floats: Option<Vec<u32>>,
}

impl Program {
    /// The program samples an input image.
    pub fn reads_input(&self) -> bool {
        self.wgsl
            .as_ref()
            .is_some_and(|wgsl| wgsl.texture || wgsl.sampler)
    }

    /// The std140 parameter block for `payload`, or why it does not fit the program.
    pub fn std140(&self, payload: &Payload) -> Result<Vec<u8>, Refusal> {
        let size = self.std140 as usize;
        match (payload, &self.floats) {
            (Payload::Bytes(bytes), None) => {
                if bytes.len() != size {
                    return Err("effect parameter bytes do not match the program");
                }
                Ok(bytes.clone())
            }
            (Payload::Floats(values), Some(slots)) => {
                if values.len() != slots.len() {
                    return Err("effect uniforms do not match the program");
                }
                let mut block = vec![0u8; size];
                for (value, &slot) in values.iter().zip(slots) {
                    let at = slot as usize;
                    block
                        .get_mut(at..at + 4)
                        .ok_or("effect uniform outside its block")?
                        .copy_from_slice(&value.to_le_bytes());
                }
                Ok(block)
            }
            _ => Err("effect inputs are of another kind than the program takes"),
        }
    }

    /// The WGSL parameter block holding the same values as `std140`.
    pub fn wgsl_block(&self, std140: &[u8]) -> Vec<u8> {
        let size = self.wgsl.as_ref().map_or(0, |wgsl| wgsl.parameters as usize);
        let mut block = vec![0u8; size];
        for &[from, to, length] in &self.spans {
            let (from, to, length) = (from as usize, to as usize, length as usize);
            if let (Some(source), Some(target)) =
                (std140.get(from..from + length), block.get_mut(to..to + length))
            {
                target.copy_from_slice(source);
            }
        }
        block
    }
}

/// A tint can use the separable and non-separable blend modes of a scene on the
/// offscreen image. Run pointwise WGSL passes after it (including inversion).
pub struct ImageColors {
    pub tint: Option<(u32, peniko::BlendMode)>,
    pub effect: Effect,
}

pub fn image_colors(filters: &[paint::ColorFilter]) -> Result<ImageColors, Refusal> {
    use paint::ColorFilter::*;
    let mut tint = None;
    let mut steps = Vec::new();
    for filter in filters {
        let (program, values) = match filter {
            Matrix(m) => (COLOR_MATRIX, m.to_vec()),
            LinearToSrgb => (COLOR_FILTER, vec![0., 0., 0., 0., 1.]),
            SrgbToLinear => (COLOR_FILTER, vec![0., 0., 0., 0., 2.]),
            Mode { color, mode } => {
                let blend = paint::blend_mode(*mode)?;
                if !blend.is_destructive() {
                    tint = Some((*color, blend));
                    continue;
                }
                let [a, r, g, b] = color.to_be_bytes().map(|v| f32::from(v) / 255.0);
                (COLOR_FILTER, vec![r, g, b, a, (mode + 3) as f32])
            }
        };
        steps.push(Step {
            program,
            payload: Payload::Floats(values),
            time: 0.0,
            resolution: 1.0,
        });
    }
    Ok(ImageColors {
        tint,
        effect: Effect {
            steps,
            added: Vec::new(),
            bounds: None,
            padding: 0.0,
        },
    })
}

/// What a frame passes to a program.
#[derive(Debug, Clone, PartialEq)]
pub enum Payload {
    /// SkSL float uniforms, or a built-in effect's values. The frame block's origin is the
    /// local point at the input's top-left.
    Floats(Vec<f32>),
    /// std140 parameter bytes of an effect written for `webGL2Backdrop`. Its frame block's
    /// origin is the input's top-left pixel over the scale, as the Ganesh display gives it.
    Bytes(Vec<u8>),
}

/// One program run. A chain feeds each step's output to the next.
#[derive(Debug, Clone, PartialEq)]
pub struct Step {
    pub program: u32,
    pub payload: Payload,
    pub time: f32,
    /// Pixels of the step's output per pixel of the effect's input along each axis, in
    /// `(0, 1]`.
    pub resolution: f64,
}

/// An effect over a part of the content.
#[derive(Debug, Clone, PartialEq)]
pub struct Effect {
    pub steps: Vec<Step>,
    /// More chains over the same input, whose results are added to that of `steps`: the
    /// levels of a variable blur, each weighted by its share. The last step of every chain
    /// then writes at the size of the input, so the shares meet pixel for pixel.
    pub added: Vec<Vec<Step>>,
    /// The local rectangle the result covers; `None` for the whole clip.
    pub bounds: Option<Rect>,
    /// Local units around the result the effect may read.
    pub padding: f64,
}

impl Effect {
    /// The whole chain can read this far beyond a clip, in device pixels. Morphology
    /// radii have already been rounded per pass, so use exactly the shader's footprint.
    pub fn read_padding(&self, scale: f64) -> (f64, f64) {
        let mut pixels = [self.padding * scale; 2];
        for step in &self.steps {
            if let (MORPHOLOGY, Payload::Floats(values)) = (step.program, &step.payload) {
                if let [radius, axis, _] = values.as_slice() {
                    pixels[usize::from(*axis > 0.0)] += f64::from(*radius);
                }
            }
        }
        (pixels[0], pixels[1])
    }

    /// Every chain: `steps`, then the added ones.
    pub fn chains(&self) -> impl Iterator<Item = &[Step]> {
        std::iter::once(self.steps.as_slice()).chain(self.added.iter().map(Vec::as_slice))
    }
}

/// How a variable blur trades detail for texture reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlurQuality {
    Full,
    Adaptive,
    FastAdaptive,
    Quarter,
    DualKawase,
}

/// A Gaussian blur over `bounds` whose sigma ramps from `start` to `end` along an axis.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VariableBlur {
    pub bounds: Rect,
    /// Sigmas in local units.
    pub start: f64,
    pub end: f64,
    pub vertical: bool,
    pub quality: BlurQuality,
}

/// What a layer or backdrop image filter asks for.
#[derive(Debug, Clone, PartialEq)]
pub enum Filter {
    /// A Gaussian blur of the whole layer, sigmas in local units. A scene pass draws it.
    Blur(f64, f64),
    Effect(Effect),
    /// The content drawn again through a matrix of the local space, sampled at this quality.
    Matrix(Affine, ImageQuality),
    /// Its passes depend on the scale it is drawn at: see `variable_blur`.
    VariableBlur(VariableBlur),
}

/// The rows of the image filter section of the paint before `command`, if it has one.
pub fn image_rows<'a>(records: &'a [Record], command: &Command) -> &'a [Record] {
    let Some(effects) = command.effects else {
        return &[];
    };
    let header = &records[effects];
    let start = effects + 1 + header.values[0] as usize + header.values[1] as usize;
    &records[start..start + header.values[2] as usize]
}

/// Reads an image filter section into the effect it asks for.
pub fn image_filter(rows: &[Record], scale: f64) -> Result<Option<Filter>, Refusal> {
    if rows.is_empty() {
        return Ok(None);
    }
    let mut reader = Reader { rows, at: 0, scale };
    let head = reader.next()?;
    let filter = match head.color {
        code::REFERENCE => Filter::Effect(reader.reference(head)?),
        code::BLUR => {
            let (sigma_x, sigma_y) = (head.values[0].max(0.0), head.values[1].max(0.0));
            if head.flags & 8 != 0 {
                let bounds = reader.rect()?;
                Filter::Effect(bounded_blur(bounds, sigma_x, sigma_y))
            } else {
                Filter::Blur(sigma_x, sigma_y)
            }
        }
        code::COMPOSE
        | code::COLOR_MATRIX
        | code::COLOR_MODE
        | code::LINEAR_TO_SRGB
        | code::SRGB_TO_LINEAR
        | code::DILATE
        | code::ERODE => {
            reader.at = 0;
            let steps = sized(reader.chain(0)?);
            let padding = blur_reach(&steps);
            Filter::Effect(Effect {
                steps,
                added: Vec::new(),
                bounds: None,
                padding,
            })
        }
        code::MATRIX => {
            let rows = [*reader.next()?, *reader.next()?, *reader.next()?];
            let matrix = paint::plane_matrix(&rows).map_err(|_| "image filter matrix with perspective")?;
            Filter::Matrix(matrix, paint::image_quality(head.flags))
        }
        code::VARIABLE_BLUR => {
            let v = head.values;
            let quality = match head.flags >> 1 {
                0 => BlurQuality::Full,
                1 => BlurQuality::Adaptive,
                2 => BlurQuality::FastAdaptive,
                3 => BlurQuality::Quarter,
                4 => BlurQuality::DualKawase,
                _ => return Err("variable blur quality"),
            };
            Filter::VariableBlur(VariableBlur {
                bounds: Rect::new(v[0], v[1], v[0] + v[2].max(0.0), v[1] + v[3].max(0.0)),
                start: v[4].max(0.0),
                end: v[5].max(0.0),
                vertical: head.flags & 1 != 0,
                quality,
            })
        }
        other => return Err(refusal(other)),
    };
    if reader.at != rows.len() {
        return Err("image filter has rows it does not use");
    }
    Ok(Some(filter))
}

/// `ImageFilter.blur` with bounds, which the SDK draws as `boundedBlur`: its 25 taps reach two
/// and a half sigmas.
pub fn bounded_blur(bounds: Rect, sigma_x: f64, sigma_y: f64) -> Effect {
    let (x, y) = (sigma_x as f32, sigma_y as f32);
    Effect {
        steps: vec![Step {
            program: BOUNDED_BLUR,
            payload: Payload::Floats(vec![
                bounds.x0 as f32,
                bounds.y0 as f32,
                bounds.width() as f32,
                bounds.height() as f32,
                x,
                y,
                x,
                y,
                -1.0,
            ]),
            time: 0.0,
            resolution: 1.0,
        }],
        added: Vec::new(),
        bounds: Some(bounds),
        padding: sigma_x.max(sigma_y) * 2.5,
    }
}

/// Device sigmas over which a variable blur passes from its full-size level to its
/// quarter-size one. A quarter-size pixel then holds a sigma of at least one.
const LEVEL_FADE: (f64, f64) = (4.0, 8.0);
/// A share that is whole at every sigma.
const WHOLE: [f64; 4] = [-1.0, 0.0, 1e30, 2e30];

/// The passes of a variable blur drawn at `scale` device pixels per local unit, as the Ganesh
/// display chooses them (`createVariableBlurShader`): each level blurs along the ramp, then
/// across it.
///
/// `full` blurs the captured pixels and `quarter` a quarter-size copy. The other qualities
/// blur both where the device sigma passes `LEVEL_FADE`, each weighted by its share there, and
/// the two results are added: detail stays near the clear end, and the far end costs a
/// sixteenth of the reads. Both levels end at the size of the captured pixels, where their
/// shaders find the same sigma for a pixel, so the shares of an opaque pixel add up to one.
/// The fast qualities read two taps in one fetch. The Kawase pyramid
/// of `dualKawase` is drawn as these Gaussian levels. With `single`, for an effect whose
/// result is composited as one texture, every quality but `quarter` blurs the captured pixels.
pub fn variable_blur(blur: &VariableBlur, scale: f64, single: bool) -> Effect {
    let (low, high) = (blur.start.min(blur.end), blur.start.max(blur.end));
    let mut effect = Effect {
        steps: Vec::new(),
        added: Vec::new(),
        bounds: Some(blur.bounds),
        padding: 3.0 * high,
    };
    let scale = scale.abs();
    // Below a fifth of a pixel the blur shows nothing.
    if !(high * scale >= 0.2) {
        return effect;
    }
    let b = blur.bounds;
    let ramp = [
        b.x0,
        b.y0,
        b.width(),
        b.height(),
        blur.start,
        blur.end,
        f64::from(u8::from(blur.vertical)),
    ];
    let floats = |values: &[f64]| Payload::Floats(values.iter().map(|&v| v as f32).collect());
    let paired = matches!(blur.quality, BlurQuality::FastAdaptive | BlurQuality::DualKawase);
    let pass = |along: bool, band: (f64, f64), fade: [f64; 4], resolution: f64| {
        let mut values = ramp.to_vec();
        values.push(f64::from(u8::from(along == blur.vertical)));
        values.extend([band.0, band.1, f64::from(u8::from(paired))]);
        values.extend(fade);
        Step {
            program: VARIABLE_BLUR,
            payload: floats(&values),
            time: 0.0,
            resolution,
        }
    };
    let resample = |fade: [f64; 4], resolution: f64| {
        let mut values = ramp.to_vec();
        values.extend(fade);
        Step {
            program: RESAMPLE,
            payload: floats(&values),
            time: 0.0,
            resolution,
        }
    };
    // Sigmas stay far below this, which a 32-bit float still holds.
    let everywhere = (0.0, 1e30);
    let level = |band: (f64, f64), fade: [f64; 4], resolution: f64| {
        vec![pass(true, band, WHOLE, resolution), pass(false, band, fade, resolution)]
    };
    let quarter = |band: (f64, f64)| {
        let mut steps = vec![resample(WHOLE, 0.25)];
        steps.extend(level(band, WHOLE, 0.25));
        steps
    };
    let (from, to) = (LEVEL_FADE.0 / scale, LEVEL_FADE.1 / scale);
    match blur.quality {
        BlurQuality::Quarter => effect.steps = quarter(everywhere),
        BlurQuality::Full => effect.steps = level(everywhere, WHOLE, 1.0),
        _ if single || high <= from => effect.steps = level(everywhere, WHOLE, 1.0),
        _ if low >= to => effect.steps = quarter(everywhere),
        _ => {
            effect.steps = level((0.0, to), [-1.0, 0.0, from, to], 1.0);
            // Its share hides the coarse level under `from`, so it blurs everywhere: a
            // quarter-size pixel places the ramp up to three pixels off along y.
            let mut coarse = quarter(everywhere);
            // Drawn at full size again, so both levels weigh each pixel alike.
            coarse.push(resample([from, to, 1e30, 2e30], 1.0));
            effect.added.push(coarse);
        }
    }
    effect
}

/// Device sigmas from which a Gaussian blur reads a quarter-size copy, and a sixteenth-size
/// one. The copy still holds a sigma of two pixels, so enlarging it shows nothing of its size,
/// and a pass reads a few pixels along its axis where it read six sigmas of them.
const REDUCED_FROM: (f64, f64) = (8.0, 32.0);

/// Blur steps along x, then y, for sigmas in local units drawn at `scale` device pixels each.
/// A blur that is wide along both axes first draws its input smaller, as Skia does.
pub fn gaussian(sigma_x: f64, sigma_y: f64, scale: f64) -> Vec<Step> {
    let least = sigma_x.min(sigma_y) * scale.abs();
    let sizes: &[f64] = match least {
        least if least >= REDUCED_FROM.1 => &[0.25, 0.0625],
        least if least >= REDUCED_FROM.0 => &[0.25],
        _ => &[],
    };
    let resolution = sizes.last().copied().unwrap_or(1.0);
    // No ramp, and the share of a level of a variable blur whole: see `variable_blur`.
    let whole = [0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0].into_iter().chain(WHOLE);
    let whole: Vec<f32> = whole.map(|value| value as f32).collect();
    let smaller = sizes.iter().map(|&resolution| Step {
        program: RESAMPLE,
        payload: Payload::Floats(whole.clone()),
        time: 0.0,
        resolution,
    });
    let blurs = [(sigma_x, 0.0), (sigma_y, 1.0)]
        .into_iter()
        .filter(|(sigma, _)| *sigma > 0.0)
        .map(|(sigma, axis)| Step {
            program: GAUSSIAN_BLUR,
            payload: Payload::Floats(vec![sigma as f32, axis]),
            time: 0.0,
            resolution,
        });
    smaller.chain(blurs).collect()
}

/// Local units the Gaussian steps of a chain read past a result, three sigmas each. A blur is a
/// step along x and one along y, which reach past it side by side and not one after the other.
fn blur_reach(steps: &[Step]) -> f64 {
    let mut reach = [0.0; 2];
    for step in steps {
        if let (GAUSSIAN_BLUR, Payload::Floats(values)) = (step.program, &step.payload) {
            reach[usize::from(values[1] > 0.0)] += 3.0 * f64::from(values[0]);
        }
    }
    reach[0].max(reach[1])
}

/// The steps of a composed filter at the sizes they run at: once a blur has drawn its input
/// smaller, what follows stays that small. Morphology counts its radius in pixels of the
/// content, so a chain with it runs at full size.
fn sized(steps: Vec<Step>) -> Vec<Step> {
    let full = steps.iter().any(|step| step.program == MORPHOLOGY);
    let mut resolution = 1.0;
    let mut sized = Vec::with_capacity(steps.len());
    for mut step in steps {
        let smaller = step.resolution < resolution;
        if step.program == RESAMPLE && (full || !smaller) {
            continue;
        }
        if smaller && !full {
            resolution = step.resolution;
        }
        step.resolution = resolution;
        sized.push(step);
    }
    sized
}

fn refusal(code: u32) -> Refusal {
    match code {
        code::RUNTIME | code::WEBGL2 => "runtime filter without a GPU program",
        code::VARIABLE_BLUR => "variable blur inside a composed filter",
        code::COLOR_MODE => "image filter colorMode requires srcOver",
        code::MATRIX => "image filter matrix",
        code::BLUR => "bounded blur inside a composed filter",
        _ => "image filter",
    }
}

struct Reader<'a> {
    scale: f64,
    rows: &'a [Record],
    at: usize,
}

impl<'a> Reader<'a> {
    fn next(&mut self) -> Result<&'a Record, Refusal> {
        let row = self.rows.get(self.at).ok_or("image filter ends early")?;
        self.at += 1;
        Ok(row)
    }

    fn rect(&mut self) -> Result<Rect, Refusal> {
        let v = self.next()?.values;
        Ok(Rect::new(v[0], v[1], v[0] + v[2], v[1] + v[3]))
    }

    /// `count` values from the data rows that follow.
    fn values(&mut self, count: usize) -> Result<Vec<f64>, Refusal> {
        let mut values = Vec::with_capacity(count);
        while values.len() < count {
            let row = self.next()?;
            values.extend(row.values.iter().take(count - values.len()));
        }
        Ok(values)
    }

    fn reference(&mut self, head: &Record) -> Result<Effect, Refusal> {
        let count = head.generation as usize;
        let bounds = self.rect()?;
        let payload = if head.flags & 1 != 0 {
            let words = self.values(count.div_ceil(4))?;
            let mut bytes = Vec::with_capacity(words.len() * 4);
            for word in words {
                bytes.extend_from_slice(&(word as u32).to_le_bytes());
            }
            bytes.truncate(count);
            Payload::Bytes(bytes)
        } else {
            Payload::Floats(self.values(count)?.into_iter().map(|v| v as f32).collect())
        };
        let resolution = head.values[2];
        if !(resolution > 0.0 && resolution <= 1.0) {
            return Err("effect resolution scale out of range");
        }
        Ok(Effect {
            steps: vec![Step {
                program: head.id,
                payload,
                time: head.values[1] as f32,
                resolution,
            }],
            added: Vec::new(),
            bounds: Some(bounds),
            padding: head.values[0].max(0.0),
        })
    }

    /// The steps of a composed filter: its inner filter's, then its outer filter's.
    fn chain(&mut self, depth: usize) -> Result<Vec<Step>, Refusal> {
        if depth > 16 {
            return Err("image filter nests too deep");
        }
        let head = *self.next()?;
        match head.color {
            code::COMPOSE => {
                let outer = self.chain(depth + 1)?;
                let mut steps = self.chain(depth + 1)?;
                steps.extend(outer);
                Ok(steps)
            }
            code::BLUR if head.flags & 8 == 0 => {
                Ok(gaussian(head.values[0].max(0.0), head.values[1].max(0.0), self.scale))
            }
            code::DILATE | code::ERODE => {
                let mut steps = Vec::new();
                for (axis, radius) in head.values[..2].iter().enumerate() {
                    if *radius < 0.0 {
                        return Err("negative morphology radius");
                    }
                    // A radius beyond the axis extent has the same result as the extent.
                    let pixels = (radius * self.scale.abs()).round().min(f64::from(u16::MAX));
                    if pixels > 0.0 {
                        steps.push(Step {
                            program: MORPHOLOGY,
                            payload: Payload::Floats(vec![
                                pixels as f32,
                                axis as f32,
                                f32::from(head.color == code::ERODE),
                            ]),
                            time: 0.0,
                            resolution: 1.0,
                        });
                    }
                }
                Ok(steps)
            }
            code::COLOR_MODE if head.flags != 3 => Err(refusal(head.color)),
            code::COLOR_MODE | code::LINEAR_TO_SRGB | code::SRGB_TO_LINEAR => {
                let [a, r, g, b] = head
                    .id
                    .to_be_bytes()
                    .map(|channel| f32::from(channel) / 255.0);
                let operation = match head.color {
                    code::LINEAR_TO_SRGB => 1.0,
                    code::SRGB_TO_LINEAR => 2.0,
                    _ => 0.0,
                };
                Ok(vec![Step {
                    program: COLOR_FILTER,
                    payload: Payload::Floats(vec![r, g, b, a, operation]),
                    time: 0.0,
                    resolution: 1.0,
                }])
            }
            code::COLOR_MATRIX => {
                let values = self.values(20)?;
                Ok(vec![Step {
                    program: COLOR_MATRIX,
                    payload: Payload::Floats(values.into_iter().map(|v| v as f32).collect()),
                    time: 0.0,
                    resolution: 1.0,
                }])
            }
            other => Err(refusal(other)),
        }
    }
}

/// The programs a surface holds, by identity.
#[derive(Debug, Default)]
pub struct Programs {
    entries: HashMap<u32, Program>,
}

impl Programs {
    pub fn insert(&mut self, id: u32, program: Program) -> bool {
        self.entries.insert(id, program).is_none()
    }

    pub fn get(&self, id: u32) -> Option<&Program> {
        self.entries.get(&id)
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }
}

/// The WGSL of a program in a test, which only says whether it reads an input image.
#[cfg(test)]
pub fn wgsl(reads_input: bool) -> Wgsl {
    Wgsl {
        source: String::new(),
        entry_point: "main".into(),
        texture: reads_input,
        sampler: reads_input,
        frame: true,
        parameters: 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::op;
    use crate::wire::testing::record;

    fn row(color: u32, values: &[f64], flags: u32, id: u32, generation: f64) -> Record {
        Record {
            color,
            flags,
            id,
            generation,
            ..record(op::EFFECT_ROW, 0, values)
        }
    }

    fn image_filter(rows: &[Record]) -> Result<Option<Filter>, Refusal> {
        super::image_filter(rows, 1.0)
    }

    fn data(values: &[f64]) -> Record {
        record(op::EFFECT_DATA, 0, values)
    }

    fn program(floats: Option<Vec<u32>>, size: u32) -> Program {
        Program {
            wgsl: Some(Wgsl {
                source: String::new(),
                entry_point: "main".into(),
                texture: true,
                sampler: true,
                frame: true,
                parameters: 12,
            }),
            std140: size,
            spans: vec![[0, 0, 8], [16, 8, 4]],
            floats,
        }
    }

    #[test]
    fn reads_program_references_with_bytes_and_floats() {
        let rows = [
            row(31, &[4.0, 1.5, 0.5], 1, 7, 6.0),
            data(&[1.0, 2.0, 3.0, 4.0]),
            data(&[f64::from(0x0403_0201u32), f64::from(0x0605u32)]),
        ];
        let Some(Filter::Effect(effect)) = image_filter(&rows).unwrap() else {
            panic!("expected an effect");
        };
        assert_eq!(effect.bounds, Some(Rect::new(1.0, 2.0, 4.0, 6.0)));
        assert_eq!(effect.padding, 4.0);
        assert_eq!(effect.steps[0].resolution, 0.5);
        assert_eq!(effect.steps[0].program, 7);
        assert_eq!(effect.steps[0].time, 1.5);
        assert_eq!(
            effect.steps[0].payload,
            Payload::Bytes(vec![1, 2, 3, 4, 5, 6])
        );

        let rows = [
            row(31, &[0.0, 0.0, 1.0], 0, 9, 2.0),
            data(&[0.0, 0.0, 1.0, 1.0]),
            data(&[0.25, 0.5]),
        ];
        let Some(Filter::Effect(effect)) = image_filter(&rows).unwrap() else {
            panic!("expected an effect");
        };
        assert_eq!(effect.steps[0].payload, Payload::Floats(vec![0.25, 0.5]));
    }

    #[test]
    fn blurs_with_bounds_use_the_bounded_blur_and_plain_ones_stay_blurs() {
        let rows = [
            row(20, &[2.0, 3.0], 8 | 4, 0, 0.0),
            data(&[0.0, 0.0, 10.0, 20.0]),
        ];
        let Some(Filter::Effect(effect)) = image_filter(&rows).unwrap() else {
            panic!("expected an effect");
        };
        assert_eq!(effect.steps[0].program, BOUNDED_BLUR);
        assert_eq!(effect.padding, 7.5);
        assert_eq!(
            image_filter(&[row(20, &[2.0, 3.0], 4, 0, 0.0)]).unwrap(),
            Some(Filter::Blur(2.0, 3.0))
        );
    }

    #[test]
    fn composed_filters_run_the_inner_filter_first() {
        let mut matrix = vec![row(11, &[], 0, 0, 0.0)];
        matrix.extend((0..4).map(|_| data(&[1.0; 6])));
        let mut rows = vec![row(24, &[], 0, 0, 0.0), row(20, &[5.0, 5.0], 4, 0, 0.0)];
        rows.extend(matrix);
        let Some(Filter::Effect(effect)) = image_filter(&rows).unwrap() else {
            panic!("expected an effect");
        };
        let programs: Vec<u32> = effect.steps.iter().map(|step| step.program).collect();
        assert_eq!(programs, [COLOR_MATRIX, GAUSSIAN_BLUR, GAUSSIAN_BLUR]);
        assert_eq!(effect.padding, 15.0);
        assert_eq!(effect.bounds, None);
    }

    #[test]
    fn wide_blurs_read_a_smaller_copy_and_what_follows_them_stays_that_small() {
        let sizes = |steps: &[Step]| -> Vec<(u32, f64)> {
            steps.iter().map(|step| (step.program, step.resolution)).collect()
        };
        let (blur, small) = (GAUSSIAN_BLUR, RESAMPLE);
        assert_eq!(sizes(&gaussian(3.0, 3.0, 2.0)), [(blur, 1.0), (blur, 1.0)]);
        assert_eq!(sizes(&gaussian(4.0, 5.0, 2.0)), [(small, 0.25), (blur, 0.25), (blur, 0.25)]);
        assert_eq!(
            sizes(&gaussian(30.0, 30.0, 2.0)),
            [(small, 0.25), (small, 0.0625), (blur, 0.0625), (blur, 0.0625)]
        );
        // One axis alone keeps the other as sharp as it is.
        assert_eq!(sizes(&gaussian(30.0, 0.0, 2.0)), [(blur, 1.0)]);
        assert_eq!(sizes(&gaussian(30.0, 2.0, 2.0)), [(blur, 1.0), (blur, 1.0)]);
        let Payload::Floats(whole) = &gaussian(30.0, 30.0, 2.0)[0].payload else {
            panic!("a copy takes floats");
        };
        assert_eq!(whole.len(), 11);

        // A matrix over a wide blur under a narrow one, then with a dilation between.
        let matrix = || {
            let mut rows = vec![row(11, &[], 0, 0, 0.0)];
            rows.extend((0..4).map(|_| data(&[1.0; 6])));
            rows
        };
        let blur_of = |sigma: f64| row(20, &[sigma, sigma], 4, 0, 0.0);
        let compose = || row(24, &[], 0, 0, 0.0);
        let mut rows = vec![compose(), blur_of(1.0), compose()];
        rows.extend(matrix());
        rows.push(blur_of(30.0));
        let Some(Filter::Effect(effect)) = super::image_filter(&rows, 2.0).unwrap() else {
            panic!("expected an effect");
        };
        assert_eq!(
            sizes(&effect.steps),
            [
                (small, 0.25),
                (small, 0.0625),
                (blur, 0.0625),
                (blur, 0.0625),
                (COLOR_MATRIX, 0.0625),
                (blur, 0.0625),
                (blur, 0.0625)
            ]
        );
        assert_eq!(effect.padding, 93.0);
        let rows = [compose(), row(22, &[1.0, 1.0], 0, 0, 0.0), blur_of(30.0)];
        let Some(Filter::Effect(effect)) = super::image_filter(&rows, 2.0).unwrap() else {
            panic!("expected an effect");
        };
        assert_eq!(
            sizes(&effect.steps),
            [(blur, 1.0), (blur, 1.0), (MORPHOLOGY, 1.0), (MORPHOLOGY, 1.0)]
        );
    }

    #[test]
    fn refuses_what_it_cannot_run() {
        assert_eq!(
            image_filter(&[row(25, &[0.0], 0, 4, 0.0)]),
            Err("runtime filter without a GPU program")
        );
        assert_eq!(
            image_filter(&[row(26, &[0.0; 6], 10, 0, 0.0)]),
            Err("variable blur quality")
        );
        assert_eq!(
            image_filter(&[row(24, &[], 0, 0, 0.0), row(26, &[0.0; 6], 0, 0, 0.0)]),
            Err("variable blur inside a composed filter")
        );
        // A matrix with perspective: m[3] is the x share of w.
        assert_eq!(
            image_filter(&[
                row(23, &[], 3, 0, 0.0),
                data(&[1.0, 0.0, 0.0, 0.001, 0.0, 1.0]),
                data(&[0.0, 0.0, 0.0, 0.0, 1.0, 0.0]),
                data(&[0.0, 0.0, 0.0, 1.0]),
            ]),
            Err("image filter matrix with perspective")
        );
        assert_eq!(
            image_filter(&[row(10, &[], 1, 0, 0.0)]),
            Err("image filter colorMode requires srcOver")
        );
    }

    /// `passes.rs` draws with it in the browser only, and Core's compiler does not see it.
    #[test]
    fn the_composite_pass_is_valid_wgsl() {
        use wgpu::naga::{front::wgsl::parse_str, valid};
        let module = parse_str(include_str!("composite.wgsl")).unwrap();
        let entries: Vec<&str> = module.entry_points.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(entries, ["vertex", "fragment"]);
        valid::Validator::new(valid::ValidationFlags::all(), valid::Capabilities::empty())
            .validate(&module)
            .unwrap();
    }

    #[test]
    fn filter_passes_match_the_sdk_support_and_execution_tables() {
        const SDK: &str = include_str!("../../../sdk/src/backends/browser/palettev/support.ts");
        let table = |name: &str| SDK.split_once(name).unwrap().1.split_once("});").unwrap().0;
        for (name, code, builtin) in [
            ("dilate", code::DILATE, MORPHOLOGY),
            ("erode", code::ERODE, MORPHOLOGY),
            ("linearToSrgb", code::LINEAR_TO_SRGB, COLOR_FILTER),
            ("srgbToLinear", code::SRGB_TO_LINEAR, COLOR_FILTER),
            ("colorMode", code::COLOR_MODE, COLOR_FILTER),
        ] {
            let flags = if code == code::COLOR_MODE { 3 } else { 0 };
            let rows = [row(code, &[1.0, 0.0], flags, 0, 0.0)];
            let Some(Filter::Effect(effect)) = image_filter(&rows).unwrap() else {
                panic!("expected a pass for {name}");
            };
            assert_eq!(effect.steps[0].program, builtin);
            assert!(table("const palettevImageFilterSupport").contains(&format!("{name}: 'partial'")));
            assert!(table("const palettevImageFilterExecution").contains(&format!("{name}: 'wgsl'")));
        }
    }

    #[test]
    fn morphology_rounds_each_axis_at_device_scale_and_skips_empty_passes() {
        let rows = [
            row(24, &[], 0, 0, 0.0),
            row(22, &[0.0, 1.25], 0, 0, 0.0),
            row(21, &[2.0, 1.0], 0, 0, 0.0),
        ];
        let Some(Filter::Effect(effect)) = super::image_filter(&rows, 2.0).unwrap() else {
            panic!()
        };
        assert_eq!(effect.steps.len(), 3);
        assert_eq!(floats(&effect.steps[0]), [4.0, 0.0, 0.0]);
        assert_eq!(floats(&effect.steps[1]), [2.0, 1.0, 0.0]);
        assert_eq!(floats(&effect.steps[2]), [3.0, 1.0, 1.0]);
        assert_eq!(effect.read_padding(2.0), (4.0, 5.0));
    }

    #[test]
    fn matrix_filters_carry_the_plane_matrix_and_quality() {
        let rows = [
            row(23, &[], 3, 0, 0.0),
            data(&[2.0, 0.0, 0.0, 0.0, 0.0, 2.0]),
            data(&[0.0, 0.0, 0.0, 0.0, 2.0, 0.0]),
            data(&[-10.0, -20.0, 0.0, 1.0]),
        ];
        assert_eq!(
            image_filter(&rows).unwrap(),
            Some(Filter::Matrix(
                Affine::new([2.0, 0.0, 0.0, 2.0, -10.0, -20.0]),
                ImageQuality::High
            ))
        );
    }

    fn ramp(quality: u32, start: f64, end: f64) -> VariableBlur {
        // Flags hold the quality above the axis bit.
        let rows = [row(26, &[0.0, 10.0, 100.0, 50.0, start, end], quality * 2 + 1, 0, 0.0)];
        let Some(Filter::VariableBlur(blur)) = image_filter(&rows).unwrap() else {
            panic!("expected a variable blur");
        };
        blur
    }

    fn floats(step: &Step) -> &[f32] {
        let Payload::Floats(values) = &step.payload else {
            panic!("expected floats");
        };
        values
    }

    #[test]
    fn variable_blurs_choose_their_levels_by_quality_and_device_sigma() {
        let blur = ramp(0, 20.0, 0.0);
        assert_eq!(blur.bounds, Rect::new(0.0, 10.0, 100.0, 60.0));
        assert!(blur.vertical);
        // Full quality: along the ramp, then across it, over the captured pixels.
        let full = variable_blur(&blur, 2.0, false);
        assert_eq!((full.padding, full.bounds), (60.0, Some(blur.bounds)));
        assert!(full.added.is_empty());
        let programs = |steps: &[Step]| -> Vec<(u32, f64)> {
            steps.iter().map(|step| (step.program, step.resolution)).collect()
        };
        assert_eq!(programs(&full.steps), [(VARIABLE_BLUR, 1.0), (VARIABLE_BLUR, 1.0)]);
        let along = floats(&full.steps[0]);
        assert_eq!(along.len(), 15);
        assert_eq!(along[..7], [0.0, 10.0, 100.0, 50.0, 20.0, 0.0, 1.0]);
        // A vertical ramp blurs along y first.
        assert_eq!((along[7], floats(&full.steps[1])[7]), (1.0, 0.0));
        // Quarter quality blurs a quarter-size copy and leaves the enlarging to the draw.
        let quarter = variable_blur(&ramp(3, 20.0, 0.0), 2.0, false);
        assert_eq!(
            programs(&quarter.steps),
            [(RESAMPLE, 0.25), (VARIABLE_BLUR, 0.25), (VARIABLE_BLUR, 0.25)]
        );
        assert_eq!(floats(&quarter.steps[0]).len(), 11);
        // The adaptive qualities add a quarter-size level for device sigmas from 4, faded in
        // by 8: at scale 2 those are local sigmas 2 and 4.
        for (quality, paired) in [(1, 0.0), (2, 1.0), (4, 1.0)] {
            let levels = variable_blur(&ramp(quality, 20.0, 0.0), 2.0, false);
            assert_eq!(programs(&levels.steps), [(VARIABLE_BLUR, 1.0), (VARIABLE_BLUR, 1.0)]);
            let fine = floats(&levels.steps[1]);
            assert_eq!(fine[8..15], [0.0, 4.0, paired, -1.0, 0.0, 2.0, 4.0]);
            // Only the last pass of a level weighs it.
            assert_eq!(floats(&levels.steps[0])[11..13], [-1.0, 0.0]);
            assert_eq!(levels.added.len(), 1);
            let coarse = &levels.added[0];
            // The coarse level returns to the size of the fine one to be weighed.
            assert_eq!(
                programs(coarse),
                [(RESAMPLE, 0.25), (VARIABLE_BLUR, 0.25), (VARIABLE_BLUR, 0.25), (RESAMPLE, 1.0)]
            );
            assert_eq!(floats(&coarse[1])[8..10], [0.0, 1e30]);
            assert_eq!(floats(&coarse[2])[11..15], [-1.0, 0.0, 1e30, 2e30]);
            assert_eq!(floats(&coarse[3])[7..11], [2.0, 4.0, 1e30, 2e30]);
            // A layer's filter is composited as one texture.
            assert!(variable_blur(&ramp(quality, 20.0, 0.0), 2.0, true).added.is_empty());
        }
        // A blur that stays under the fade needs no second level, one past it no first.
        let small = variable_blur(&ramp(1, 2.0, 0.0), 2.0, false);
        assert!(small.added.is_empty());
        assert_eq!(programs(&small.steps).len(), 2);
        let large = variable_blur(&ramp(1, 20.0, 6.0), 2.0, false);
        assert!(large.added.is_empty());
        assert_eq!(programs(&large.steps)[0], (RESAMPLE, 0.25));
        // Nothing runs for a blur no pixel shows.
        assert!(variable_blur(&ramp(1, 0.05, 0.0), 2.0, false).steps.is_empty());
    }

    #[test]
    fn programs_lay_out_floats_and_repack_bytes_for_wgsl() {
        let floats = program(Some(vec![0, 4, 16]), 32);
        let block = floats
            .std140(&Payload::Floats(vec![1.0, 2.0, 3.0]))
            .unwrap();
        assert_eq!(&block[16..20], &3.0f32.to_le_bytes());
        let wgsl = floats.wgsl_block(&block);
        assert_eq!(wgsl.len(), 12);
        assert_eq!(&wgsl[8..12], &3.0f32.to_le_bytes());
        assert!(floats.std140(&Payload::Floats(vec![1.0])).is_err());
        assert!(floats.std140(&Payload::Bytes(vec![0; 32])).is_err());
        let bytes = program(None, 32);
        assert_eq!(bytes.std140(&Payload::Bytes(vec![7; 32])).unwrap(), vec![7; 32]);
        assert!(bytes.std140(&Payload::Bytes(vec![7; 16])).is_err());
    }
}
