// SPDX-License-Identifier: BSD-3-Clause
//! A blur whose radius grows across its bounds, as `engine/skia-web/src/variable-blur.ts` draws
//! it: the same SkSL, levels and thresholds.

use skia_safe::gpu::graphite::surfaces;
use skia_safe::gpu::Mipmapped;
use skia_safe::{
    AlphaType, BlendMode, ColorSpace, FilterMode, Image, ImageInfo, Matrix, Paint, Shader, TileMode,
};

use crate::effect::{BlurQuality, VariableBlur};
use crate::gpu::{Gpu, GpuError};
use crate::paint::Sksl;

const RESAMPLE: &str = include_str!("../../skia-web/assets/shaders/blur_resample.sksl");
const GAUSSIAN: &str = concat!(
    include_str!("../../skia-web/assets/shaders/variable_blur_ramp.sksl"),
    "\n",
    include_str!("../../skia-web/assets/shaders/variable_blur.sksl")
);
const MIX_LEVELS: &str = concat!(
    include_str!("../../skia-web/assets/shaders/variable_blur_ramp.sksl"),
    "\n",
    include_str!("../../skia-web/assets/shaders/variable_blur_mix.sksl")
);

/// Reconstruction ends at half resolution for depth 2 and quarter resolution thereafter.
const KAWASE_SIGMAS: [f64; 8] = [
    0.0, 2.0, 3.5824, 7.1995, 15.2698, 30.9597, 62.1276, 124.3597,
];

const ALLOCATION: GpuError = GpuError::Allocation("a variable blur pass");

struct Blur<'a> {
    gpu: &'a mut Gpu,
    sksl: &'a Sksl,
    capture: &'a Image,
    /// Maps the capture's pixels to local space, and back as rows of a 3x3 matrix.
    to_local: &'a Matrix,
    m: [f64; 9],
    blur: &'a VariableBlur,
    device_scale: f64,
}

/// The shader of the blurred capture, in local space.
pub fn shader(
    gpu: &mut Gpu,
    sksl: &Sksl,
    capture: &Image,
    to_local: &Matrix,
    blur: &VariableBlur,
) -> Result<Shader, GpuError> {
    let to_capture = to_local
        .invert()
        .ok_or(GpuError::Allocation("a variable blur under this transform"))?;
    let mut m = [0.0; 9];
    to_capture.get_9(&mut m);
    let m = m.map(f64::from);
    let device_scale = if blur.vertical {
        m[1].hypot(m[4])
    } else {
        m[0].hypot(m[3])
    };
    let [start, end] = [blur.start, blur.end].map(f64::from);
    let most = start.max(end) * device_scale;
    let least = start.min(end) * device_scale;
    let mut levels = Blur {
        gpu,
        sksl,
        capture,
        to_local,
        m,
        blur,
        device_scale,
    };
    let quality = blur.quality;
    if most < 0.2 {
        levels.sample(capture)
    } else if quality == BlurQuality::Full || (most <= 2.0 && quality != BlurQuality::Quarter) {
        levels.gaussian(capture, [0.0, most + 1.0], false, None)
    } else if quality == BlurQuality::Quarter {
        let half = levels.down(capture)?;
        let quarter = levels.down(&half)?;
        levels.gaussian(&quarter, [0.0, most + 1.0], false, None)
    } else if quality == BlurQuality::DualKawase {
        levels.kawase(most)
    } else {
        levels.adaptive(quality == BlurQuality::FastAdaptive, least, most)
    }
}

/// A part of a level: its size, and the map from its pixels to local space.
struct Part {
    width: i32,
    height: i32,
    to_local: Matrix,
}

impl Blur<'_> {
    fn level(&self, width: i32, height: i32) -> Matrix {
        let scale = (
            self.capture.width() as f32 / width as f32,
            self.capture.height() as f32 / height as f32,
        );
        Matrix::concat(self.to_local, &Matrix::scale(scale))
    }

    fn sampled(&self, image: &Image, to_local: &Matrix) -> Result<Shader, GpuError> {
        image
            .to_shader(
                (TileMode::Clamp, TileMode::Clamp),
                FilterMode::Linear,
                to_local,
            )
            .ok_or(ALLOCATION)
    }

    fn sample(&self, image: &Image) -> Result<Shader, GpuError> {
        self.sampled(image, &self.level(image.width(), image.height()))
    }

    /// The uniforms of `variable_blur_ramp.sksl`, then those of the pass.
    fn bind(&self, source: &str, rest: &[f64], children: &[Shader]) -> Result<Shader, GpuError> {
        let area = self.blur.bounds;
        let mut uniforms = vec![
            area.x,
            area.y,
            area.width,
            area.height,
            self.blur.start,
            self.blur.end,
            f32::from(u8::from(self.blur.vertical)),
        ];
        uniforms.extend(rest.iter().map(|value| *value as f32));
        Ok(self.sksl.shader(source, &uniforms, children)?)
    }

    fn raster(&mut self, shader: Shader, part: &Part) -> Result<Image, GpuError> {
        let info = ImageInfo::new(
            (part.width, part.height),
            self.gpu.color_type(),
            AlphaType::Premul,
            ColorSpace::new_srgb(),
        );
        let mut target = surfaces::render_target(
            self.gpu.recorder(),
            &info,
            Mipmapped::No,
            None,
            Some("Urivf variable blur"),
        )
        .ok_or(ALLOCATION)?;
        let canvas = target.canvas();
        canvas.concat(&part.to_local.invert().ok_or(ALLOCATION)?);
        let mut paint = Paint::default();
        paint.set_blend_mode(BlendMode::Src);
        paint.set_shader(shader);
        canvas.draw_paint(&paint);
        surfaces::as_image(&target).ok_or(ALLOCATION)
    }

    fn resampled(
        &mut self,
        image: &Image,
        width: i32,
        height: i32,
        up: bool,
    ) -> Result<Image, GpuError> {
        let from = self.level(image.width(), image.height());
        let uniforms = [
            from.scale_x(),
            from.skew_y(),
            from.skew_x(),
            from.scale_y(),
            f32::from(u8::from(up)),
        ];
        let input = self.sample(image)?;
        let pass = self.sksl.shader(RESAMPLE, &uniforms, &[input])?;
        let part = Part {
            width,
            height,
            to_local: self.level(width, height),
        };
        self.raster(pass, &part)
    }

    fn down(&mut self, image: &Image) -> Result<Image, GpuError> {
        let half = |length: i32| (length + 1) / 2;
        self.resampled(image, half(image.width()), half(image.height()), false)
    }

    /// The part of a level where the blur's radius, in device pixels, lies in `band`.
    fn part(&self, width: i32, height: i32, band: [f64; 2]) -> Part {
        let to_local = self.level(width, height);
        let whole = Part {
            width,
            height,
            to_local,
        };
        // The second pass samples perpendicular to the ramp. On an axis-aligned capture it
        // never needs a neighbouring row, or a column for horizontal ramps.
        let m = &self.m;
        let aligned = [m[1], m[3], m[6], m[7]] == [0.0; 4] && m[8] == 1.0;
        let area = self.blur.bounds;
        let vertical = self.blur.vertical;
        let (origin, length, across, full, scale, moved) = if vertical {
            (
                area.y,
                area.height,
                height,
                self.capture.height(),
                m[4],
                m[5],
            )
        } else {
            (area.x, area.width, width, self.capture.width(), m[0], m[2])
        };
        let [origin, length] = [origin, length].map(f64::from);
        if !aligned || length < 0.001 {
            return whole;
        }
        let start = f64::from(self.blur.start) * self.device_scale;
        let delta = (f64::from(self.blur.end) - f64::from(self.blur.start)) * self.device_scale;
        let ratio = f64::from(across) / f64::from(full);
        let pixel = |t: f64| ((origin + length * t.clamp(0.0, 1.0)) * scale + moved) * ratio;
        let [a, b] = if delta == 0.0 {
            [pixel(0.0), pixel(1.0)]
        } else {
            band.map(|sigma| pixel((sigma - start) / delta))
        };
        // Keep the original texel grid and the neighbours used by linear sampling.
        let from = (a.min(b).floor() - 1.0).max(0.0) as i32;
        let to = (a.max(b).ceil() + 1.0).min(f64::from(across)) as i32;
        if from >= to || (from == 0 && to == across) {
            return whole;
        }
        let from_corner = if vertical { (0, from) } else { (from, 0) };
        Part {
            width: if vertical { width } else { to - from },
            height: if vertical { to - from } else { height },
            to_local: Matrix::concat(
                &to_local,
                &Matrix::translate((from_corner.0 as f32, from_corner.1 as f32)),
            ),
        }
    }

    fn gaussian(
        &mut self,
        source: &Image,
        band: [f64; 2],
        fast: bool,
        cap: Option<f64>,
    ) -> Result<Shader, GpuError> {
        let (width, height) = (source.width(), source.height());
        let vertical = self.blur.vertical;
        let cap = cap.unwrap_or(f64::from(self.blur.start.max(self.blur.end)));
        let across = f64::from(width) / f64::from(self.capture.width());
        let down = f64::from(height) / f64::from(self.capture.height());
        let m = self.m;
        let horizontal_pixels = (m[0] * across).hypot(m[3] * down);
        let vertical_pixels = (m[1] * across).hypot(m[4] * down);
        let device_scale = self.device_scale;
        let uniforms = |along: bool| {
            let (direction, pixels) = if along == vertical {
                ([0.0, 1.0], vertical_pixels)
            } else {
                ([1.0, 0.0], horizontal_pixels)
            };
            [
                direction[0],
                direction[1],
                pixels,
                device_scale,
                band[0],
                band[1],
                f64::from(u8::from(fast)),
                cap,
            ]
        };
        // Blur along the gradient first. The cross pass then samples a constant sigma.
        let part = self.part(width, height, band);
        let input = self.sample(source)?;
        let along = self.bind(GAUSSIAN, &uniforms(true), &[input])?;
        let between = self.raster(along, &part)?;
        let input = self.sampled(&between, &part.to_local)?;
        let across = self.bind(GAUSSIAN, &uniforms(false), &[input])?;
        let output = self.raster(across, &part)?;
        self.sampled(&output, &part.to_local)
    }

    fn mix(
        &self,
        fine: Shader,
        coarse: Shader,
        [low, high]: [f64; 2],
        variance: bool,
    ) -> Result<Shader, GpuError> {
        let variance = f64::from(u8::from(variance));
        self.bind(
            MIX_LEVELS,
            &[self.device_scale, low, high, variance],
            &[fine, coarse],
        )
    }

    fn adaptive(&mut self, fast: bool, least: f64, most: f64) -> Result<Shader, GpuError> {
        let capture = self.capture;
        let half = self.down(capture)?;
        let fine = |blur: &mut Self| -> Result<Shader, GpuError> {
            let near = blur.gaussian(capture, [0.0, 4.0], fast, None)?;
            let far = blur.gaussian(&half, [2.0, 8.0], fast, None)?;
            blur.mix(near, far, [2.0, 4.0], false)
        };
        if most <= 4.0 {
            return fine(self);
        }
        let quarter = self.down(&half)?;
        let coarse = [4.0, most + 1.0];
        if least >= 8.0 {
            return self.gaussian(&quarter, coarse, fast, None);
        }
        let fine = if least >= 4.0 {
            self.gaussian(&half, [2.0, 8.0], fast, None)?
        } else {
            fine(self)?
        };
        let coarse = self.gaussian(&quarter, coarse, fast, None)?;
        self.mix(fine, coarse, [4.0, 8.0], false)
    }

    fn kawase(&mut self, most: f64) -> Result<Shader, GpuError> {
        let capture = self.capture;
        let cap = 2.0 / self.device_scale;
        let mut result = self.gaussian(capture, [0.0, most + 1.0], false, Some(cap))?;
        let mut pyramid = vec![capture.clone(), self.down(capture)?];
        for depth in 2..KAWASE_SIGMAS.len() {
            let next = self.down(&pyramid[depth - 1])?;
            pyramid.push(next);
            let finish = if depth == 2 { 1 } else { 2 };
            let mut image = pyramid[depth].clone();
            for level in (finish..depth).rev() {
                let (width, height) = (pyramid[level].width(), pyramid[level].height());
                image = self.resampled(&image, width, height, true)?;
            }
            let upper = KAWASE_SIGMAS[depth];
            let coarse = self.sample(&image)?;
            result = self.mix(result, coarse, [KAWASE_SIGMAS[depth - 1], upper], true)?;
            if most <= upper {
                break;
            }
        }
        Ok(result)
    }
}
