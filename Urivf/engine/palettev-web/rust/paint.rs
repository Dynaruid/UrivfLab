// SPDX-License-Identifier: BSD-3-Clause
//! Paint records and their effects, as the brushes a scene draws with.
//!
//! A paint either converts to a brush that stands for what CanvasKit draws, or names the part
//! that has none. Color filters and inverted colors are folded into solid colors and gradient
//! stops. Images carry the filters to the GPU instead.

use peniko::color::{AlphaColor, Srgb};
use kurbo::{Affine, Cap, Join, Stroke};
use peniko::{
    BlendMode, Compose, Extend, Gradient, ImageQuality, InterpolationAlphaSpace, Mix,
};

use crate::wire::{Command, Record};

/// Why a paint cannot be drawn.
pub type Refusal = &'static str;

/// The shader code of a runtime shader that names its GPU program.
const RUNTIME_REFERENCE: u32 = 6;

/// `blendModes` index of `srcOver`.
pub const SRC_OVER: u32 = 3;

#[derive(Debug, Clone, PartialEq)]
pub enum Brush {
    /// Non-premultiplied ARGB.
    Solid(u32),
    /// A gradient in the paint's local space, already multiplied by the paint's alpha.
    Gradient(Gradient, Affine),
    /// An image shader: the image's identity, its local matrix, tiling and quality.
    Image(ImageShader),
    /// An SkSL runtime shader the surface runs as the WGSL counterpart it carries.
    Runtime(RuntimeShader),
}

/// A runtime shader by its GPU program: the program generates the paint's colors in a pass of
/// its own, from the SkSL float uniforms and the local point of each pixel.
#[derive(Debug, Clone, PartialEq)]
pub struct RuntimeShader {
    pub program: u32,
    pub uniforms: Vec<f32>,
    pub alpha: f32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ImageShader {
    pub id: u32,
    pub generation: f64,
    pub matrix: Affine,
    pub extend: (Extend, Extend),
    pub quality: ImageQuality,
    pub alpha: f32,
}

/// Which part of a blurred shape a blur mask filter keeps (`SkBlurStyle`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlurStyle {
    /// The blurred shape.
    Normal,
    /// The shape itself, and its blur outside it.
    Solid,
    /// The blur outside the shape only.
    Outer,
    /// The blur inside the shape only.
    Inner,
}

/// A Gaussian blur mask filter, sigma in local units.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MaskBlur {
    pub style: BlurStyle,
    pub sigma: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Paint {
    pub brush: Brush,
    /// `None` fills; a stroke of width 0 is a hairline one device pixel wide.
    pub stroke: Option<Stroke>,
    pub blend: BlendMode,
    pub image_colors: Vec<ColorFilter>,
    pub anti_alias: bool,
    pub mask: Option<MaskBlur>,
    /// `filterQuality` of the paint, which an image draw uses.
    pub quality: u32,
    /// The paint's alpha, which an image draw multiplies in.
    pub alpha: u8,
}

/// The `PaintCommand` effect kinds, as messages name them.
fn shader_kind(code: u32) -> &'static str {
    match code {
        1 => "linear gradient",
        2 => "radial gradient",
        3 => "sweep gradient",
        4 => "image shader",
        5 => "runtime shader without a GPU program",
        _ => "shader",
    }
}

/// Modulate multiplies premultiplied channels, unlike the separable multiply mode.
/// Only the coverage pass consumes this combination.
pub const MODULATE: BlendMode = BlendMode::new(Mix::Multiply, Compose::SrcIn);

/// Destructive modes go through the planner, never Scene::set_blend_mode.
pub fn blend_mode(index: u32) -> Result<BlendMode, Refusal> {
    let mix = |mix| Ok(BlendMode::new(mix, Compose::SrcOver));
    let compose = |compose| Ok(BlendMode::new(Mix::Normal, compose));
    match index {
        2 => compose(Compose::Dest),
        SRC_OVER => compose(Compose::SrcOver),
        4 => compose(Compose::DestOver),
        8 => compose(Compose::DestOut),
        9 => compose(Compose::SrcAtop),
        11 => compose(Compose::Xor),
        12 => compose(Compose::Plus),
        14 => mix(Mix::Screen),
        15 => mix(Mix::Overlay),
        16 => mix(Mix::Darken),
        17 => mix(Mix::Lighten),
        18 => mix(Mix::ColorDodge),
        19 => mix(Mix::ColorBurn),
        20 => mix(Mix::HardLight),
        21 => mix(Mix::SoftLight),
        22 => mix(Mix::Difference),
        23 => mix(Mix::Exclusion),
        24 => mix(Mix::Multiply),
        25 => mix(Mix::Hue),
        26 => mix(Mix::Saturation),
        27 => mix(Mix::Color),
        28 => mix(Mix::Luminosity),
        0 => compose(Compose::Clear),
        1 => compose(Compose::Copy),
        5 => compose(Compose::SrcIn),
        6 => compose(Compose::DestIn),
        7 => compose(Compose::SrcOut),
        10 => compose(Compose::DestAtop),
        13 => Ok(MODULATE),
        _ => Err("blend mode"),
    }
}

fn extend(tile: u32) -> Result<Extend, Refusal> {
    match tile {
        0 => Ok(Extend::Pad),
        1 => Ok(Extend::Repeat),
        2 => Ok(Extend::Reflect),
        _ => Err("decal tile mode"),
    }
}

/// `filterQualities` as brushes name them: nearest, bilinear, bilinear without mipmaps, bicubic.
pub fn image_quality(quality: u32) -> ImageQuality {
    match quality {
        0 => ImageQuality::Low,
        3 => ImageQuality::High,
        _ => ImageQuality::Medium,
    }
}

/// A 4x4 column-major effect matrix in three rows, as an affine transform.
pub(crate) fn plane_matrix(rows: &[Record]) -> Result<Affine, Refusal> {
    let mut m = [0.0; 16];
    let mut at = 0;
    for row in rows.iter().take(3) {
        for value in row.values {
            if at < 16 {
                m[at] = value;
                at += 1;
            }
        }
    }
    if m[3] != 0.0 || m[7] != 0.0 || m[15] != 1.0 {
        return Err("perspective shader matrix");
    }
    Ok(Affine::new([m[0], m[1], m[4], m[5], m[12], m[13]]))
}

/// A color in straight floats.
type Rgba = [f32; 4];

fn unpack(argb: u32) -> Rgba {
    let [a, r, g, b] = argb.to_be_bytes();
    [r, g, b, a].map(|value| f32::from(value) / 255.0)
}

fn pack(color: Rgba) -> u32 {
    let [r, g, b, a] = color.map(|value| (value.clamp(0.0, 1.0) * 255.0 + 0.5) as u32);
    a << 24 | r << 16 | g << 8 | b
}

/// A color filter applied to one color, the way Skia filters an unpremultiplied source.
#[derive(Debug, Clone, PartialEq)]
pub enum ColorFilter {
    /// Blend `color` over the source with a Porter-Duff or separable mode.
    Mode {
        color: u32,
        mode: u32,
    },
    /// A 4x5 matrix on unpremultiplied colors, offsets in 0..=255.
    Matrix([f32; 20]),
    LinearToSrgb,
    SrgbToLinear,
}

const INVERT: [f32; 20] = [
    -1.0, 0.0, 0.0, 0.0, 255.0, 0.0, -1.0, 0.0, 0.0, 255.0, 0.0, 0.0, -1.0, 0.0, 255.0, 0.0, 0.0,
    0.0, 1.0, 0.0,
];

fn linear_to_srgb(value: f32) -> f32 {
    if value <= 0.003_130_8 {
        value * 12.92
    } else {
        1.055 * value.powf(1.0 / 2.4) - 0.055
    }
}

fn srgb_to_linear(value: f32) -> f32 {
    if value <= 0.040_45 {
        value / 12.92
    } else {
        ((value + 0.055) / 1.055).powf(2.4)
    }
}

impl ColorFilter {
    fn apply(&self, color: Rgba) -> Result<Rgba, Refusal> {
        Ok(match self {
            Self::Matrix(m) => {
                let mut out = [0.0; 4];
                for (row, value) in out.iter_mut().enumerate() {
                    let m = &m[row * 5..row * 5 + 5];
                    *value = (m[0] * color[0]
                        + m[1] * color[1]
                        + m[2] * color[2]
                        + m[3] * color[3]
                        + m[4] / 255.0)
                        .clamp(0.0, 1.0);
                }
                out
            }
            Self::LinearToSrgb => [
                linear_to_srgb(color[0]),
                linear_to_srgb(color[1]),
                linear_to_srgb(color[2]),
                color[3],
            ],
            Self::SrgbToLinear => [
                srgb_to_linear(color[0]),
                srgb_to_linear(color[1]),
                srgb_to_linear(color[2]),
                color[3],
            ],
            Self::Mode {
                color: filter,
                mode,
            } => blend_colors(unpack(*filter), color, *mode)?,
        })
    }
}

/// `mode(src, dst)` for one pixel, in straight colors.
fn blend_colors(src: Rgba, dst: Rgba, mode: u32) -> Result<Rgba, Refusal> {
    let premul = |c: Rgba| [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]];
    let (s, d) = (premul(src), premul(dst));
    let (sa, da) = (s[3], d[3]);
    // Porter-Duff: result = s * fs + d * fd.
    let porter_duff = |fs: f32, fd: f32| -> Rgba { [0, 1, 2, 3].map(|i| s[i] * fs + d[i] * fd) };
    let separable = |f: fn(f32, f32) -> f32| -> Rgba {
        let mut out = [0.0; 4];
        for i in 0..3 {
            out[i] = s[i] * (1.0 - da) + d[i] * (1.0 - sa) + f(s[i], d[i]);
        }
        out[3] = sa + da - sa * da;
        out
    };
    let out = match mode {
        0 => [0.0; 4],
        1 => s,
        2 => d,
        3 => porter_duff(1.0, 1.0 - sa),
        4 => porter_duff(1.0 - da, 1.0),
        5 => porter_duff(da, 0.0),
        6 => porter_duff(0.0, sa),
        7 => porter_duff(1.0 - da, 0.0),
        8 => porter_duff(0.0, 1.0 - sa),
        9 => porter_duff(da, 1.0 - sa),
        10 => porter_duff(1.0 - da, sa),
        11 => porter_duff(1.0 - da, 1.0 - sa),
        12 => [0, 1, 2, 3].map(|i| (s[i] + d[i]).min(1.0)),
        13 => [0, 1, 2, 3].map(|i| s[i] * d[i]),
        14 => [0, 1, 2, 3].map(|i| s[i] + d[i] - s[i] * d[i]),
        24 => separable(|s, d| s * d),
        _ => return Err("color filter blend mode"),
    };
    let alpha = out[3].clamp(0.0, 1.0);
    if alpha == 0.0 {
        return Ok([0.0; 4]);
    }
    Ok([out[0] / alpha, out[1] / alpha, out[2] / alpha, alpha])
}

/// The rows of each effect section, after the header at `effects`.
struct Sections<'a> {
    shader: &'a [Record],
    color: &'a [Record],
    image: &'a [Record],
    mask: &'a [Record],
}

fn sections<'a>(records: &'a [Record], effects: usize) -> Sections<'a> {
    let header = &records[effects];
    let mut at = effects + 1;
    let mut take = |length: f64| {
        let length = length as usize;
        let rows = &records[at..at + length];
        at += length;
        rows
    };
    Sections {
        shader: take(header.values[0]),
        color: take(header.values[1]),
        image: take(header.values[2]),
        mask: take(header.values[3]),
    }
}

fn color_filter(rows: &[Record]) -> Result<ColorFilter, Refusal> {
    let head = &rows[0];
    match head.color {
        10 => Ok(ColorFilter::Mode {
            color: head.id,
            mode: head.flags,
        }),
        11 => {
            let mut matrix = [0.0f32; 20];
            let mut at = 0;
            for row in &rows[1..] {
                for value in row.values {
                    if at < 20 {
                        matrix[at] = value as f32;
                        at += 1;
                    }
                }
            }
            Ok(ColorFilter::Matrix(matrix))
        }
        12 => Ok(ColorFilter::LinearToSrgb),
        13 => Ok(ColorFilter::SrgbToLinear),
        _ => Err("color filter"),
    }
}

/// Reads the paint before `command`. Image filters are refused: only layers take them.
pub fn paint(records: &[Record], command: &Command) -> Result<Paint, Refusal> {
    read(records, command, false)
}

fn read(records: &[Record], command: &Command, layer: bool) -> Result<Paint, Refusal> {
    read_with(records, command, layer, false)
}

fn read_with(
    records: &[Record],
    command: &Command,
    layer: bool,
    any_blend: bool,
) -> Result<Paint, Refusal> {
    let Some(record) = command.paint.map(|index| &records[index]) else {
        return Err("no paint");
    };
    let flags = record.flags;
    let blend = match blend_mode(flags >> 6) {
        Err(_) if any_blend => BlendMode::default(),
        other => other?,
    };
    let stroke = (flags & 1 != 0).then(|| {
        let mut stroke = Stroke::new(record.values[0]);
        let cap = match (flags >> 1) & 3 {
            1 => Cap::Round,
            2 => Cap::Square,
            _ => Cap::Butt,
        };
        stroke.start_cap = cap;
        stroke.end_cap = cap;
        stroke.join = match (flags >> 3) & 3 {
            1 => Join::Round,
            2 => Join::Bevel,
            _ => Join::Miter,
        };
        stroke.miter_limit = record.values[1];
        stroke
    });
    let alpha = (record.color >> 24) as u8;
    let mut result = Paint {
        brush: Brush::Solid(record.color),
        stroke,
        blend,
        anti_alias: flags & 32 != 0,
        mask: None,
        quality: 0,
        image_colors: Vec::new(),
        alpha,
    };
    let Some(effects) = command.effects else {
        return Ok(result);
    };
    let header = &records[effects];
    result.quality = header.flags & 3;
    let sections = sections(records, effects);
    if !sections.image.is_empty() && !layer {
        return Err("image filter");
    }
    if let Some(head) = sections.mask.first() {
        // `blurStyles` in order.
        let style = match (head.color, head.flags) {
            (30, 0) => BlurStyle::Normal,
            (30, 1) => BlurStyle::Solid,
            (30, 2) => BlurStyle::Outer,
            (30, 3) => BlurStyle::Inner,
            _ => return Err("mask filter style"),
        };
        result.mask = Some(MaskBlur {
            style,
            sigma: head.values[0],
        });
    }
    let mut filters = Vec::new();
    if !sections.color.is_empty() {
        filters.push(color_filter(sections.color)?);
    }
    // Skia applies inversion after the paint's color filter.
    if header.flags & 4 != 0 {
        filters.push(ColorFilter::Matrix(INVERT));
    }
    let image_draw = matches!(
        records[command.head].op,
        crate::wire::op::DRAW_IMAGE_RECT | crate::wire::op::DRAW_IMAGE_NINE
    );
    if image_draw || sections.shader.first().is_some_and(|head| head.color == 4) {
        result.image_colors = std::mem::take(&mut filters);
    }
    if image_draw {
        // Image draws ignore the paint shader, but use its alpha and color filters.
        return Ok(result);
    }
    let filter = |color: u32| -> Result<u32, Refusal> {
        let mut value = unpack(color);
        for filter in &filters {
            value = filter.apply(value)?;
        }
        Ok(pack(value))
    };
    if let Some(head) = sections.shader.first() {
        if !filters.is_empty() && head.color == RUNTIME_REFERENCE {
            return Err("color filter on a runtime shader");
        }
        result.brush = shader(sections.shader, head, alpha, header.flags & 3, &filter)?;
    } else if !filters.is_empty() {
        result.brush = Brush::Solid(filter(record.color)?);
    }
    Ok(result)
}

fn shader(
    rows: &[Record],
    head: &Record,
    alpha: u8,
    paint_quality: u32,
    filter: &dyn Fn(u32) -> Result<u32, Refusal>,
) -> Result<Brush, Refusal> {
    let kind = head.color;
    match kind {
        1..=3 => {
            let count = head.id as usize;
            // palettev keeps the end colors past the ends, and tiles no gradient.
            match extend(head.flags & 3)? {
                Extend::Pad => {}
                Extend::Repeat => return Err("repeated gradient"),
                Extend::Reflect => return Err("mirrored gradient"),
            }
            let stops = &rows[1..1 + count];
            let matrix = if head.flags & 4 != 0 {
                plane_matrix(&rows[1 + count..])?
            } else {
                Affine::IDENTITY
            };
            let p = &head.values;
            let gradient = match kind {
                1 => Gradient::new_linear((p[0], p[1]), (p[2], p[3])),
                2 => {
                    if p[0] == p[3] && p[1] == p[4] && p[2] == 0.0 {
                        Gradient::new_radial((p[3], p[4]), p[5] as f32)
                    } else {
                        Gradient::new_two_point_radial(
                            (p[0], p[1]),
                            p[2] as f32,
                            (p[3], p[4]),
                            p[5] as f32,
                        )
                    }
                }
                _ => Gradient::new_sweep((p[0], p[1]), p[2] as f32, p[3] as f32),
            };
            let colors = stops
                .iter()
                .map(|row| {
                    let [a, r, g, b] = filter(row.color)?.to_be_bytes();
                    Ok((
                        row.values[0] as f32,
                        AlphaColor::<Srgb>::from_rgba8(r, g, b, a),
                    ))
                })
                .collect::<Result<Vec<_>, Refusal>>()?;
            if colors.is_empty() {
                return Err("gradient without colors");
            }
            let gradient = gradient
                .with_interpolation_alpha_space(InterpolationAlphaSpace::Unpremultiplied)
                .with_stops(colors.as_slice())
                .multiply_alpha(f32::from(alpha) / 255.0);
            Ok(Brush::Gradient(gradient, matrix))
        }
        4 => {
            let x = extend(head.flags & 3)?;
            let y = extend((head.flags >> 2) & 3)?;
            if x == Extend::Reflect || y == Extend::Reflect {
                return Err("mirrored image");
            }
            let quality = match (head.flags >> 4) & 7 {
                4 => paint_quality,
                value => value,
            };
            Ok(Brush::Image(ImageShader {
                id: head.id,
                generation: head.generation,
                matrix: plane_matrix(&rows[1..])?,
                extend: (x, y),
                quality: image_quality(quality),
                alpha: f32::from(alpha) / 255.0,
            }))
        }
        RUNTIME_REFERENCE => {
            let count = head.generation as usize;
            let uniforms: Vec<f32> = rows[1..]
                .iter()
                .flat_map(|row| row.values)
                .take(count)
                .map(|value| value as f32)
                .collect();
            if uniforms.len() != count {
                return Err("runtime shader uniforms end early");
            }
            Ok(Brush::Runtime(RuntimeShader {
                program: head.id,
                uniforms,
                alpha: f32::from(alpha) / 255.0,
            }))
        }
        _ => Err(shader_kind(kind)),
    }
}

/// Whether the paint before a `saveLayer` composites like a plain group: only its alpha and
/// blend mode take part. Returns them.
pub fn layer(records: &[Record], command: &Command) -> Result<(f32, BlendMode), Refusal> {
    let paint = read(records, command, true)?;
    if command.effects.is_some() {
        let sections = sections(records, command.effects.unwrap());
        if !sections.color.is_empty() || records[command.effects.unwrap()].flags & 4 != 0 {
            return Err("layer color filter");
        }
        if !sections.shader.is_empty() {
            return Err("layer shader");
        }
        if paint.mask.is_some() {
            return Err("layer mask filter");
        }
    }
    Ok((f32::from(paint.alpha) / 255.0, paint.blend))
}

/// Scene effects and opaque backdrop replacement ignore blend. Translucent Skia groups
/// additionally validate their restore blend through layer().
pub fn backdrop(records: &[Record], command: &Command) -> Result<f32, Refusal> {
    let paint = read_with(records, command, true, true)?;
    if let Some(effects) = command.effects {
        let sections = sections(records, effects);
        if !sections.color.is_empty() || records[effects].flags & 4 != 0 {
            return Err("backdrop color filter");
        }
        if !sections.shader.is_empty() {
            return Err("backdrop shader");
        }
        if paint.mask.is_some() {
            return Err("backdrop mask filter");
        }
    }
    Ok(f32::from(paint.alpha) / 255.0)
}

/// Opcodes of commands that take a paint, for the coverage test.
#[cfg(test)]
pub const PAINTED: [u32; 11] = {
    use crate::wire::op;
    [
        op::DRAW_RECT,
        op::DRAW_SIMPLE_RRECT,
        op::DRAW_OVAL,
        op::DRAW_LINE,
        op::SAVE_LAYER,
        op::DRAW_PATH,
        op::DRAW_RRECT,
        op::DRAW_IMAGE_RECT,
        op::DRAW_IMAGE_NINE,
        op::DRAW_PAINT,
        op::SAVE_BACKDROP,
    ]
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::decode;
    use crate::wire::op;
    use crate::wire::testing::{encode, fill, record};

    fn read(records: &[Record]) -> Result<Paint, Refusal> {
        let frame = decode(&encode(records)).unwrap();
        paint(&frame.records, &frame.commands[0])
    }

    #[test]
    fn strokes_keep_width_cap_join_and_miter() {
        let paint = read(&[
            Record {
                flags: SRC_OVER << 6 | 32 | 1 | 1 << 1 | 2 << 3,
                ..record(op::PAINT, 0xff00_00ff, &[3.0, 7.0])
            },
            record(op::DRAW_RECT, 0, &[0.0, 0.0, 1.0, 1.0]),
        ])
        .unwrap();
        let stroke = paint.stroke.unwrap();
        assert_eq!(stroke.width, 3.0);
        assert_eq!(stroke.start_cap, Cap::Round);
        assert_eq!(stroke.join, Join::Bevel);
        assert_eq!(stroke.miter_limit, 7.0);
        assert!(paint.anti_alias);
    }

    #[test]
    fn gradients_read_stops_and_matrices_and_refuse_to_tile() {
        // `tile` in the two low bits, a matrix after the stops.
        let gradient = |tile: u32| {
            read(&[
                fill(0x80ff_ffff),
                record(op::EFFECTS, 0, &[6.0, 0.0, 0.0, 0.0]),
                Record {
                    flags: tile | 4,
                    id: 2,
                    ..record(op::EFFECT_ROW, 1, &[0.0, 0.0, 10.0, 0.0])
                },
                record(op::EFFECT_ROW + 1, 0xffff_0000, &[0.0]),
                record(op::EFFECT_ROW + 1, 0xff00_00ff, &[1.0]),
                record(op::EFFECT_DATA, 0, &[2.0, 0.0, 0.0, 0.0, 0.0, 2.0]),
                record(op::EFFECT_DATA, 0, &[0.0, 0.0, 0.0, 0.0, 1.0, 0.0]),
                record(op::EFFECT_DATA, 0, &[5.0, 6.0, 0.0, 1.0]),
                record(op::DRAW_RECT, 0, &[0.0, 0.0, 1.0, 1.0]),
            ])
        };
        match gradient(0).unwrap().brush {
            Brush::Gradient(gradient, matrix) => {
                assert_eq!(gradient.extend, Extend::Pad);
                assert_eq!(gradient.stops.len(), 2);
                assert_eq!(matrix, Affine::new([2.0, 0.0, 0.0, 2.0, 5.0, 6.0]));
                // The paint's alpha multiplies the stops.
                let alpha = gradient.stops[0].color.to_alpha_color::<Srgb>().components[3];
                assert!((alpha - 128.0 / 255.0).abs() < 1e-3);
            }
            other => panic!("expected a gradient, got {other:?}"),
        }
        assert_eq!(gradient(1).unwrap_err(), "repeated gradient");
        assert_eq!(gradient(2).unwrap_err(), "mirrored gradient");
        assert_eq!(gradient(3).unwrap_err(), "decal tile mode");
    }

    #[test]
    fn color_filters_fold_into_solid_colors() {
        // srcIn of opaque red over a translucent source keeps the source's alpha.
        let paint = read(&[
            fill(0x80ff_ffff),
            record(op::EFFECTS, 0, &[0.0, 1.0, 0.0, 0.0]),
            Record {
                flags: 5,
                id: 0xffff_0000,
                ..record(op::EFFECT_ROW, 10, &[])
            },
            record(op::DRAW_RECT, 0, &[0.0, 0.0, 1.0, 1.0]),
        ])
        .unwrap();
        assert_eq!(paint.brush, Brush::Solid(0x80ff_0000));
        let inverted = read(&[
            fill(0xff00_ff00),
            Record {
                flags: 4,
                ..record(op::EFFECTS, 0, &[0.0, 0.0, 0.0, 0.0])
            },
            record(op::DRAW_RECT, 0, &[0.0, 0.0, 1.0, 1.0]),
        ])
        .unwrap();
        assert_eq!(inverted.brush, Brush::Solid(0xffff_00ff));
    }

    #[test]
    fn runtime_shaders_with_a_program_carry_their_uniforms() {
        let paint = read(&[
            fill(0x80ff_ffff),
            record(op::EFFECTS, 0, &[3.0, 0.0, 0.0, 0.0]),
            Record {
                id: 17,
                generation: 7.0,
                ..record(op::EFFECT_ROW, 6, &[])
            },
            record(op::EFFECT_DATA, 0, &[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]),
            record(op::EFFECT_DATA, 0, &[7.0]),
            record(op::DRAW_RECT, 0, &[0.0, 0.0, 1.0, 1.0]),
        ])
        .unwrap();
        let Brush::Runtime(shader) = paint.brush else {
            panic!("expected a runtime shader");
        };
        assert_eq!(shader.program, 17);
        assert_eq!(shader.uniforms, [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0]);
        assert!((shader.alpha - 128.0 / 255.0).abs() < 1e-6);
    }

    #[test]
    fn only_destructive_modes_require_separate_coverage() {
        for index in 0..=28 {
            assert_eq!(
                blend_mode(index).unwrap().is_destructive(),
                matches!(index, 0 | 1 | 5 | 6 | 7 | 10 | 13)
            );
        }
    }

    #[test]
    fn refuses_what_it_cannot_draw() {
        let refused = |records: &[Record]| read(records).unwrap_err();
        assert_eq!(
            refused(&[
                fill(0),
                record(op::EFFECTS, 0, &[1.0, 0.0, 0.0, 0.0]),
                record(op::EFFECT_ROW, 5, &[]),
                record(op::DRAW_RECT, 0, &[]),
            ]),
            "runtime shader without a GPU program"
        );
        assert_eq!(
            refused(&[
                fill(0),
                record(op::EFFECTS, 0, &[0.0, 0.0, 1.0, 0.0]),
                record(op::EFFECT_ROW, 20, &[1.0, 1.0]),
                record(op::DRAW_RECT, 0, &[]),
            ]),
            "image filter"
        );
    }
}
