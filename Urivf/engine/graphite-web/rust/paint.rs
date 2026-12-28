// SPDX-License-Identifier: BSD-3-Clause
//! Skia's paints for the paints `effect` reads, with the values CanvasKit is given for the
//! Ganesh renderer (`engine/skia-web/src/paint-effects.ts`).

use std::cell::RefCell;
use std::collections::HashMap;

use skia_safe::gradient::{self, Colors, Gradient, Interpolation};
use skia_safe::runtime_effect::{uniform, ChildPtr};
use skia_safe::{
    color_filters, image_filters, paint, BlendMode, BlurStyle, Color, Color4f, ColorSpace,
    CubicResampler, Data, FilterMode, Image, MaskFilter, Matrix, MipmapMode, Paint, Point,
    RuntimeEffect, SamplingOptions, Shader, TileMode,
};

use crate::effect::{self, ColorFilter, Filter, ImageFilter, Refusal, SceneEffect, Stops};

/// Programs of SkSL a surface keeps compiled.
const MAX_EFFECTS: usize = 256;

const INVERT: [f32; 20] = [
    -1.0, 0.0, 0.0, 0.0, 1.0, 0.0, -1.0, 0.0, 0.0, 1.0, 0.0, 0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.0,
    1.0, 0.0,
];

/// In the order of `blendModes`, which is Skia's.
const BLEND_MODES: [BlendMode; 29] = [
    BlendMode::Clear,
    BlendMode::Src,
    BlendMode::Dst,
    BlendMode::SrcOver,
    BlendMode::DstOver,
    BlendMode::SrcIn,
    BlendMode::DstIn,
    BlendMode::SrcOut,
    BlendMode::DstOut,
    BlendMode::SrcATop,
    BlendMode::DstATop,
    BlendMode::Xor,
    BlendMode::Plus,
    BlendMode::Modulate,
    BlendMode::Screen,
    BlendMode::Overlay,
    BlendMode::Darken,
    BlendMode::Lighten,
    BlendMode::ColorDodge,
    BlendMode::ColorBurn,
    BlendMode::HardLight,
    BlendMode::SoftLight,
    BlendMode::Difference,
    BlendMode::Exclusion,
    BlendMode::Multiply,
    BlendMode::Hue,
    BlendMode::Saturation,
    BlendMode::Color,
    BlendMode::Luminosity,
];

#[derive(Debug, Clone, PartialEq)]
pub enum PaintError {
    Refused(Refusal),
    /// SkSL that does not compile, or does not take the uniforms it is given.
    Shader(String),
    MissingImage {
        id: u32,
        generation: f64,
    },
}

impl From<Refusal> for PaintError {
    fn from(reason: Refusal) -> Self {
        Self::Refused(reason)
    }
}

/// The compiled SkSL of a view.
#[derive(Default)]
pub struct Sksl(RefCell<HashMap<String, RuntimeEffect>>);

impl Sksl {
    fn effect(&self, source: &str) -> Result<RuntimeEffect, PaintError> {
        if let Some(effect) = self.0.borrow().get(source) {
            return Ok(effect.clone());
        }
        let effect = RuntimeEffect::make_for_shader(source, None).map_err(|detail| {
            PaintError::Shader(format!("Runtime shader compilation failed: {detail}"))
        })?;
        let whole = |uniform: &uniform::Type| {
            use uniform::Type;
            matches!(uniform, Type::Int | Type::Int2 | Type::Int3 | Type::Int4)
        };
        if effect.uniforms().iter().any(|uniform| whole(&uniform.ty())) {
            return Err(PaintError::Shader(
                "Runtime shaders require float uniforms".into(),
            ));
        }
        let mut effects = self.0.borrow_mut();
        if effects.len() >= MAX_EFFECTS {
            // Shaders keep the programs they use.
            effects.clear();
        }
        effects.insert(source.to_owned(), effect.clone());
        Ok(effect)
    }

    /// Checks that `source` compiles and takes this many floats.
    pub fn check(&self, source: &str, floats: usize) -> Result<(), PaintError> {
        let expected = self.effect(source)?.uniform_size() / 4;
        if expected == floats {
            Ok(())
        } else {
            Err(PaintError::Shader(format!(
                "Runtime effect expects {expected} float values, received {floats}"
            )))
        }
    }

    /// The shader of `source` with its float uniforms, in their order, and its children.
    pub fn shader(
        &self,
        source: &str,
        uniforms: &[f32],
        children: &[Shader],
    ) -> Result<Shader, PaintError> {
        self.check(source, uniforms.len())?;
        let bytes: Vec<u8> = uniforms
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();
        let children: Vec<ChildPtr> = children.iter().cloned().map(ChildPtr::from).collect();
        self.effect(source)?
            .make_shader(Data::new_copy(&bytes), &children, None)
            .ok_or_else(|| PaintError::Shader("Skia could not bind the runtime effect".into()))
    }
}

/// A paint ready to draw with, and what the commands that save a layer do with its filter.
#[derive(Debug, Clone)]
pub struct Styled {
    pub paint: Paint,
    /// A shader of WGSL, which runs over the pixels each draw covers.
    pub program: Option<(u32, Vec<f32>)>,
    pub filter: Option<skia_safe::ImageFilter>,
    pub scene: Option<SceneEffect>,
}

pub fn matrix(m: &effect::Matrix) -> Matrix {
    Matrix::new_all(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8])
}

pub fn blend_mode(index: u32) -> BlendMode {
    BLEND_MODES[index as usize]
}

fn tile(index: u32) -> TileMode {
    // `tileModes`.
    [
        TileMode::Clamp,
        TileMode::Repeat,
        TileMode::Mirror,
        TileMode::Decal,
    ][index as usize & 3]
}

/// How `filterQualities` sample.
pub fn sampling(quality: u32) -> SamplingOptions {
    match quality {
        0 => SamplingOptions::new(FilterMode::Nearest, MipmapMode::None),
        1 => SamplingOptions::new(FilterMode::Linear, MipmapMode::None),
        2 => SamplingOptions::new(FilterMode::Linear, MipmapMode::Linear),
        _ => SamplingOptions::from(CubicResampler::mitchell()),
    }
}

fn argb(color: u32) -> Color4f {
    Color4f::from(Color::new(color))
}

fn color_filter(filter: &ColorFilter) -> Option<skia_safe::ColorFilter> {
    match filter {
        ColorFilter::Mode { color, mode } => color_filters::blend_with_color_space(
            argb(*color),
            ColorSpace::new_srgb(),
            blend_mode(*mode),
        ),
        ColorFilter::Matrix(values) => {
            let mut values = *values;
            for offset in values.iter_mut().skip(4).step_by(5) {
                *offset /= 255.0;
            }
            Some(color_filters::matrix_row_major(&values, None))
        }
        ColorFilter::LinearToSrgb => Some(color_filters::linear_to_srgb_gamma()),
        ColorFilter::SrgbToLinear => Some(color_filters::srgb_to_linear_gamma()),
    }
}

/// Nothing for a filter that changes nothing, as a blur of zero.
fn image_filter(filter: &ImageFilter, dynamic: TileMode) -> Option<skia_safe::ImageFilter> {
    match filter {
        ImageFilter::Blur { sigma, tile: mode } => image_filters::blur(
            (sigma[0], sigma[1]),
            mode.map_or(dynamic, tile),
            None,
            image_filters::CropRect::NO_CROP_RECT,
        ),
        ImageFilter::Dilate([x, y]) => {
            image_filters::dilate((*x, *y), None, image_filters::CropRect::NO_CROP_RECT)
        }
        ImageFilter::Erode([x, y]) => {
            image_filters::erode((*x, *y), None, image_filters::CropRect::NO_CROP_RECT)
        }
        ImageFilter::Matrix { matrix: m, quality } => {
            image_filters::matrix_transform(&matrix(m), sampling(*quality), None)
        }
        ImageFilter::Compose(outer, inner) => {
            let [outer, inner] = [outer, inner].map(|filter| image_filter(filter, TileMode::Clamp));
            match (outer, inner) {
                (Some(outer), Some(inner)) => image_filters::compose(outer, inner),
                (outer, inner) => outer.or(inner),
            }
        }
        ImageFilter::Color(filter) => image_filters::color_filter(
            color_filter(filter)?,
            None,
            image_filters::CropRect::NO_CROP_RECT,
        ),
    }
}

/// An image of the surface, by identity, generation and whether a draw reads its mipmaps.
pub type Images<'a> = dyn Fn(u32, f64, bool) -> Option<Image> + 'a;

fn shader(
    value: &effect::Shader,
    quality: u32,
    images: &Images<'_>,
    sksl: &Sksl,
) -> Result<Option<Shader>, PaintError> {
    let gradient = |stops: &Stops, make: &dyn Fn(&Gradient, Option<&Matrix>) -> Option<Shader>| {
        let colors: Vec<Color4f> = stops.colors.iter().map(|&color| argb(color)).collect();
        let colors = Colors::new(&colors, stops.positions.as_deref(), tile(stops.tile), None);
        let local = stops.matrix.as_ref().map(matrix);
        make(
            &Gradient::new(colors, Interpolation::default()),
            local.as_ref(),
        )
        .ok_or(PaintError::Refused("gradient Skia cannot draw"))
    };
    use gradient::shaders;
    Ok(Some(match value {
        effect::Shader::Linear([x0, y0, x1, y1], stops) => gradient(stops, &|g, local| {
            shaders::linear_gradient((Point::new(*x0, *y0), Point::new(*x1, *y1)), g, local)
        })?,
        effect::Shader::Radial(start, end, stops) => gradient(stops, &|g, local| {
            let [from, to] = [start, end].map(|[x, y, radius]| (Point::new(*x, *y), *radius));
            if from.0 == to.0 && from.1 == 0.0 {
                shaders::radial_gradient(to, g, local)
            } else {
                shaders::two_point_conical_gradient(from, to, g, local)
            }
        })?,
        effect::Shader::Sweep([x, y], [from, to], stops) => gradient(stops, &|g, local| {
            shaders::sweep_gradient(Point::new(*x, *y), (*from, *to), g, local)
        })?,
        effect::Shader::Image {
            id,
            generation,
            tiles,
            quality: own,
            matrix: local,
        } => {
            let quality = own.unwrap_or(quality);
            let image = images(*id, *generation, quality == 2).ok_or(PaintError::MissingImage {
                id: *id,
                generation: *generation,
            })?;
            image
                .to_shader(
                    (tile(tiles[0]), tile(tiles[1])),
                    sampling(quality),
                    &matrix(local),
                )
                .ok_or(PaintError::Refused("image shader Skia cannot draw"))?
        }
        effect::Shader::Runtime { source, uniforms } => sksl.shader(source, uniforms, &[])?,
        effect::Shader::Program { .. } => return Ok(None),
    }))
}

/// The Skia paint of `value`. Its image filter stays apart: what it applies to is the
/// command's to say.
pub fn styled(
    value: effect::Paint,
    images: &Images<'_>,
    sksl: &Sksl,
) -> Result<Styled, PaintError> {
    let mut made = Paint::default();
    made.set_color(Color::new(value.color));
    made.set_anti_alias(value.anti_alias);
    made.set_style(if value.stroked {
        paint::Style::Stroke
    } else {
        paint::Style::Fill
    });
    made.set_stroke_width(value.stroke.width);
    made.set_stroke_miter(value.stroke.miter);
    made.set_stroke_cap(match value.stroke.cap {
        0 => paint::Cap::Butt,
        1 => paint::Cap::Round,
        _ => paint::Cap::Square,
    });
    made.set_stroke_join(match value.stroke.join {
        0 => paint::Join::Miter,
        1 => paint::Join::Round,
        _ => paint::Join::Bevel,
    });
    made.set_blend_mode(blend_mode(value.blend));
    made.set_dither(value.dither);
    if let Some(description) = &value.shader {
        made.set_shader(shader(description, value.quality, images, sksl)?);
    }
    let mut filter = value.color_filter.as_ref().and_then(color_filter);
    if value.invert {
        let inversion = color_filters::matrix_row_major(&INVERT, None);
        filter = match filter {
            Some(inner) => color_filters::compose(inversion, inner),
            None => Some(inversion),
        };
    }
    made.set_color_filter(filter);
    if let Some((style, sigma)) = value.mask {
        let style = [
            BlurStyle::Normal,
            BlurStyle::Solid,
            BlurStyle::Outer,
            BlurStyle::Inner,
        ][style as usize];
        made.set_mask_filter(MaskFilter::blur(style, sigma, true));
    }
    let (filter, scene) = match value.filter {
        None => (None, None),
        Some(Filter::Image(filter)) => (image_filter(&filter, TileMode::Decal), None),
        Some(Filter::Scene(effect)) => (None, Some(effect)),
    };
    Ok(Styled {
        paint: made,
        program: match value.shader {
            Some(effect::Shader::Program { program, uniforms }) => Some((program, uniforms)),
            _ => None,
        },
        filter,
        scene,
    })
}
