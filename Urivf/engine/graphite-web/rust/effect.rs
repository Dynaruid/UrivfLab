// SPDX-License-Identifier: BSD-3-Clause
//! What the records before a command ask of its paint, read without Skia.
//!
//! `paint.rs` turns these descriptions into Skia objects. Reading apart from drawing keeps a
//! frame's values checkable on any host, and lets a refusal name its reason before anything is
//! built for the GPU.

use crate::wire::{Command, Record};

/// Why a paint cannot be drawn.
pub type Refusal = &'static str;

/// The numbers a row holds.
const ROW: usize = 6;
/// UTF-16 units of SkSL a number holds, and a row.
const UNITS: usize = 3;
/// `imageLimits` and the wire bound a frame; this bounds one program's text.
const MAX_SOURCE: usize = 4096 * ROW * UNITS;
/// Filters nest this deep at most, so that a damaged frame cannot exhaust the stack.
const MAX_FILTER_DEPTH: usize = 64;

/// A 3x3 matrix, row by row.
pub type Matrix = [f32; 9];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Stops {
    /// Straight ARGB.
    pub colors: Vec<u32>,
    /// `None` spaces the colors evenly.
    pub positions: Option<Vec<f32>>,
    pub tile: u32,
    pub matrix: Option<Matrix>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Shader {
    Linear([f32; 4], Stops),
    /// The start circle and the end circle, each as center and radius.
    Radial([f32; 3], [f32; 3], Stops),
    /// The center, then the angles where the colors start and end, in degrees.
    Sweep([f32; 2], [f32; 2], Stops),
    Image {
        id: u32,
        generation: f64,
        tiles: [u32; 2],
        /// `None` takes the paint's quality.
        quality: Option<u32>,
        matrix: Matrix,
    },
    Runtime {
        source: String,
        uniforms: Vec<f32>,
    },
    /// A paint shader with WGSL alone, by the program the surface holds.
    Program {
        program: u32,
        uniforms: Vec<f32>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum ColorFilter {
    /// Blends a color over the source.
    Mode {
        color: u32,
        mode: u32,
    },
    /// 4x5 on straight colors, offsets in 0..=255.
    Matrix([f32; 20]),
    LinearToSrgb,
    SrgbToLinear,
}

/// What a frame passes to a WGSL program.
#[derive(Debug, Clone, PartialEq)]
pub enum Payload {
    /// The float uniforms of `ImageFilter.shader`. The frame block's origin is the local point
    /// at the input's top-left.
    Floats(Vec<f32>),
    /// The std140 block of `ImageFilter.webGL2Backdrop`. Its frame block's origin is the
    /// input's top-left pixel over the scale, as the Ganesh display gives it.
    Bytes(Vec<u8>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlurQuality {
    Full,
    Adaptive,
    FastAdaptive,
    Quarter,
    DualKawase,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VariableBlur {
    pub bounds: Bounds,
    pub start: f32,
    pub end: f32,
    pub vertical: bool,
    pub quality: BlurQuality,
}

/// An effect over what a surface holds so far, or over a layer's content, within bounds.
#[derive(Debug, Clone, PartialEq)]
pub enum SceneEffect {
    /// SkSL that samples its input as the child shader `inputImage`.
    Runtime {
        source: String,
        uniforms: Vec<f32>,
        bounds: Bounds,
        radius: f32,
    },
    /// `ImageFilter.blur` with bounds, which draws as `boundedBlur`.
    BoundedBlur {
        bounds: Bounds,
        sigma: [f32; 2],
    },
    VariableBlur(VariableBlur),
    /// WGSL the surface runs in a pass of its own.
    Program {
        program: u32,
        payload: Payload,
        bounds: Bounds,
        radius: f32,
        time: f32,
        /// Pixels of the output for a pixel of the input along each axis, in `(0, 1]`.
        resolution: f32,
    },
}

impl SceneEffect {
    pub fn bounds(&self) -> Bounds {
        match self {
            Self::Runtime { bounds, .. }
            | Self::BoundedBlur { bounds, .. }
            | Self::Program { bounds, .. } => *bounds,
            Self::VariableBlur(blur) => blur.bounds,
        }
    }

    /// Local units around the bounds the effect may read.
    pub fn padding(&self) -> f32 {
        match self {
            Self::Runtime { radius, .. } | Self::Program { radius, .. } => *radius,
            Self::BoundedBlur { sigma, .. } => sigma[0].max(sigma[1]) * 2.5,
            Self::VariableBlur(blur) => 3.0 * blur.start.max(blur.end),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum ImageFilter {
    Blur {
        sigma: [f32; 2],
        /// `None` is decal, or clamp inside a composition.
        tile: Option<u32>,
    },
    Dilate([f32; 2]),
    Erode([f32; 2]),
    Matrix {
        matrix: Matrix,
        quality: u32,
    },
    /// The outer filter, then the inner one, which runs first.
    Compose(Box<ImageFilter>, Box<ImageFilter>),
    Color(ColorFilter),
}

/// The image filter of a layer or backdrop.
#[derive(Debug, Clone, PartialEq)]
pub enum Filter {
    Image(ImageFilter),
    Scene(SceneEffect),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Stroke {
    pub width: f32,
    pub miter: f32,
    /// 0 butt, 1 round, 2 square.
    pub cap: u32,
    /// 0 miter, 1 round, 2 bevel.
    pub join: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Paint {
    /// Straight ARGB.
    pub color: u32,
    pub stroke: Stroke,
    /// The shape is stroked rather than filled.
    pub stroked: bool,
    pub anti_alias: bool,
    /// An index into `blendModes`, which has Skia's order.
    pub blend: u32,
    pub shader: Option<Shader>,
    pub color_filter: Option<ColorFilter>,
    pub filter: Option<Filter>,
    /// `blurStyles` index and sigma.
    pub mask: Option<(u32, f32)>,
    /// `filterQualities` index.
    pub quality: u32,
    pub invert: bool,
    pub dither: bool,
}

/// Reads the paint before `command`.
pub fn paint(records: &[Record], command: &Command) -> Result<Paint, Refusal> {
    let record = &records[command.paint.ok_or("no paint")?];
    let flags = record.flags;
    let mut paint = Paint {
        color: record.color,
        stroke: Stroke {
            width: record.values[0] as f32,
            miter: record.values[1] as f32,
            cap: flags >> 1 & 3,
            join: flags >> 3 & 3,
        },
        stroked: flags & 1 != 0,
        anti_alias: flags & 32 != 0,
        blend: flags >> 6,
        shader: None,
        color_filter: None,
        filter: None,
        mask: None,
        quality: 0,
        invert: false,
        dither: false,
    };
    let Some(effects) = command.effects else {
        return Ok(paint);
    };
    let header = &records[effects];
    paint.quality = header.flags & 3;
    paint.invert = header.flags & 4 != 0;
    paint.dither = header.flags & 8 != 0;
    let mut at = effects + 1;
    let mut section = |length: f64| {
        let rows = &records[at..at + length as usize];
        at += rows.len();
        rows
    };
    let [shader, color, filter, mask] = [0, 1, 2, 3].map(|index| section(header.values[index]));
    if !shader.is_empty() {
        paint.shader = Some(whole(shader, read_shader)?);
    }
    if !color.is_empty() {
        paint.color_filter = Some(whole(color, |reader| {
            let head = reader.head()?;
            reader.color_filter(head)
        })?);
    }
    if !filter.is_empty() {
        paint.filter = Some(whole(filter, read_filter)?);
    }
    if let Some(head) = mask.first() {
        if head.flags > 3 {
            return Err("mask filter style");
        }
        paint.mask = Some((head.flags, head.values[0] as f32));
    }
    Ok(paint)
}

/// Reads a section, which must hold nothing more.
fn whole<T>(
    rows: &[Record],
    read: impl FnOnce(&mut Reader) -> Result<T, Refusal>,
) -> Result<T, Refusal> {
    let mut reader = Reader { rows, at: 0 };
    let value = read(&mut reader)?;
    if reader.at == rows.len() {
        Ok(value)
    } else {
        Err("paint effect has rows it does not use")
    }
}

struct Reader<'a> {
    rows: &'a [Record],
    at: usize,
}

fn read_shader(reader: &mut Reader) -> Result<Shader, Refusal> {
    let head = reader.head()?;
    let v = head.values.map(|value| value as f32);
    Ok(match head.color {
        1 => Shader::Linear([v[0], v[1], v[2], v[3]], reader.stops(head)?),
        2 => Shader::Radial([v[0], v[1], v[2]], [v[3], v[4], v[5]], reader.stops(head)?),
        3 => {
            let degrees = |radians: f64| (radians * 180.0 / std::f64::consts::PI) as f32;
            Shader::Sweep(
                [v[0], v[1]],
                [degrees(head.values[2]), degrees(head.values[3])],
                reader.stops(head)?,
            )
        }
        4 => {
            let quality = head.flags >> 4;
            if quality > 4 {
                return Err("image shader quality");
            }
            Shader::Image {
                id: head.id,
                generation: head.generation,
                tiles: [head.flags & 3, head.flags >> 2 & 3],
                quality: (quality < 4).then_some(quality),
                matrix: reader.plane_matrix()?,
            }
        }
        5 => {
            let (source, uniforms) = reader.program(head)?;
            Shader::Runtime { source, uniforms }
        }
        6 => Shader::Program {
            program: head.id,
            uniforms: reader.floats(head.generation as usize)?,
        },
        _ => return Err("shader"),
    })
}

fn read_filter(reader: &mut Reader) -> Result<Filter, Refusal> {
    let head = reader.peek()?;
    let scene =
        matches!(head.color, 25 | 26 | 27 | 31) || (head.color == 20 && head.flags & 8 != 0);
    if !scene {
        return reader.image_filter(0).map(Filter::Image);
    }
    reader.at += 1;
    let v = head.values.map(|value| value as f32);
    Ok(Filter::Scene(match head.color {
        20 => SceneEffect::BoundedBlur {
            sigma: [v[0], v[1]],
            bounds: reader.bounds()?,
        },
        25 => {
            let bounds = reader.bounds()?;
            let (source, uniforms) = reader.program(head)?;
            SceneEffect::Runtime {
                source,
                uniforms,
                bounds,
                radius: v[0],
            }
        }
        26 => SceneEffect::VariableBlur(VariableBlur {
            bounds: Bounds {
                x: v[0],
                y: v[1],
                width: v[2],
                height: v[3],
            },
            start: v[4],
            end: v[5],
            vertical: head.flags & 1 != 0,
            quality: match head.flags >> 1 {
                0 => BlurQuality::Full,
                1 => BlurQuality::Adaptive,
                2 => BlurQuality::FastAdaptive,
                3 => BlurQuality::Quarter,
                4 => BlurQuality::DualKawase,
                _ => return Err("variable blur quality"),
            },
        }),
        31 => {
            let bounds = reader.bounds()?;
            let length = head.generation as usize;
            SceneEffect::Program {
                program: head.id,
                payload: if head.flags & 1 != 0 {
                    Payload::Bytes(reader.bytes(length)?)
                } else {
                    Payload::Floats(reader.floats(length)?)
                },
                bounds,
                radius: v[0],
                time: v[1],
                resolution: v[2],
            }
        }
        // A frame for this renderer names the WGSL of such an effect; see `encodeFrame`.
        _ => return Err("backdrop effect written with its WebGL2 program"),
    }))
}

impl<'a> Reader<'a> {
    fn peek(&self) -> Result<&'a Record, Refusal> {
        self.rows.get(self.at).ok_or("paint effect ends early")
    }

    fn head(&mut self) -> Result<&'a Record, Refusal> {
        let row = self.peek()?;
        self.at += 1;
        Ok(row)
    }

    /// `count` numbers from the next rows, six to a row.
    fn numbers(&mut self, count: usize) -> Result<Vec<f64>, Refusal> {
        let rows = self
            .rows
            .get(self.at..self.at.saturating_add(count.div_ceil(ROW)))
            .ok_or("paint effect ends early")?;
        self.at += rows.len();
        let mut values: Vec<f64> = rows.iter().flat_map(|row| row.values).collect();
        values.truncate(count);
        Ok(values)
    }

    fn floats(&mut self, count: usize) -> Result<Vec<f32>, Refusal> {
        let values = self.numbers(count)?;
        Ok(values.into_iter().map(|value| value as f32).collect())
    }

    /// `count` bytes, four to a number.
    fn bytes(&mut self, count: usize) -> Result<Vec<u8>, Refusal> {
        let words = self.numbers(count.div_ceil(4))?;
        let mut bytes: Vec<u8> = words
            .into_iter()
            .flat_map(|word| (word as u32).to_le_bytes())
            .collect();
        bytes.truncate(count);
        Ok(bytes)
    }

    fn bounds(&mut self) -> Result<Bounds, Refusal> {
        let v = self.head()?.values.map(|value| value as f32);
        Ok(Bounds {
            x: v[0],
            y: v[1],
            width: v[2],
            height: v[3],
        })
    }

    /// The plane part of a 4x4 column-major matrix.
    fn plane_matrix(&mut self) -> Result<Matrix, Refusal> {
        let m = self.numbers(16)?;
        Ok([0, 4, 12, 1, 5, 13, 3, 7, 15].map(|index| m[index] as f32))
    }

    /// SkSL and its uniforms: `head` holds the length of each.
    fn program(&mut self, head: &Record) -> Result<(String, Vec<f32>), Refusal> {
        let (length, uniforms) = (head.id as usize, head.generation as usize);
        if length == 0 || length > MAX_SOURCE {
            return Err("runtime effect without SkSL");
        }
        let units = self.numbers(length.div_ceil(UNITS))?;
        let mut source: String = units
            .into_iter()
            .flat_map(|packed| {
                let packed = packed as u32;
                [packed, packed >> 8, packed >> 16].map(|unit| char::from(unit as u8))
            })
            .collect();
        // Every character is of Latin-1, so a unit is a character.
        if let Some((end, _)) = source.char_indices().nth(length) {
            source.truncate(end);
        }
        Ok((source, self.floats(uniforms)?))
    }

    fn stops(&mut self, head: &Record) -> Result<Stops, Refusal> {
        let count = head.id as usize;
        let rows = self
            .rows
            .get(self.at..self.at.saturating_add(count))
            .ok_or("gradient ends early")?;
        self.at += count;
        if count < 2 {
            return Err("gradient with fewer than two colors");
        }
        Ok(Stops {
            colors: rows.iter().map(|row| row.color).collect(),
            positions: (head.flags & 8 == 0)
                .then(|| rows.iter().map(|row| row.values[0] as f32).collect()),
            tile: head.flags & 3,
            matrix: if head.flags & 4 != 0 {
                Some(self.plane_matrix()?)
            } else {
                None
            },
        })
    }

    fn color_filter(&mut self, head: &Record) -> Result<ColorFilter, Refusal> {
        Ok(match head.color {
            10 => ColorFilter::Mode {
                color: head.id,
                mode: head.flags,
            },
            11 => {
                let values = self.floats(20)?;
                ColorFilter::Matrix(values.try_into().map_err(|_| "color matrix")?)
            }
            12 => ColorFilter::LinearToSrgb,
            13 => ColorFilter::SrgbToLinear,
            _ => return Err("color filter"),
        })
    }

    fn image_filter(&mut self, depth: usize) -> Result<ImageFilter, Refusal> {
        if depth > MAX_FILTER_DEPTH {
            return Err("image filters nest too deep");
        }
        let head = self.head()?;
        let pair = [head.values[0] as f32, head.values[1] as f32];
        Ok(match head.color {
            20 if head.flags & 8 != 0 => return Err("bounded blur inside a composed filter"),
            20 => ImageFilter::Blur {
                sigma: pair,
                tile: (head.flags & 4 == 0).then_some(head.flags & 3),
            },
            21 => ImageFilter::Dilate(pair),
            22 => ImageFilter::Erode(pair),
            23 => ImageFilter::Matrix {
                matrix: self.plane_matrix()?,
                quality: head.flags & 3,
            },
            24 => {
                let outer = self.image_filter(depth + 1)?;
                let inner = self.image_filter(depth + 1)?;
                ImageFilter::Compose(outer.into(), inner.into())
            }
            10..=13 => ImageFilter::Color(self.color_filter(head)?),
            25 | 27 | 31 => return Err("runtime filter inside a composed filter"),
            26 => return Err("variable blur inside a composed filter"),
            _ => return Err("image filter"),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::testing::{encode, fill, record};
    use crate::wire::{decode, op};

    /// The paint of a `drawPaint` with these effect sections.
    fn read(flags: u32, sections: [&[Record]; 4]) -> Result<Paint, Refusal> {
        let mut records = vec![
            fill(0x8011_2233),
            Record {
                flags,
                ..record(op::EFFECTS, 0, &sections.map(|rows| rows.len() as f64))
            },
        ];
        records.extend(sections.iter().flat_map(|rows| rows.iter().copied()));
        records.push(record(op::DRAW_PAINT, 0, &[]));
        let frame = decode(&encode(&records)).unwrap();
        paint(&frame.records, &frame.commands[0])
    }

    fn row(kind: u32, flags: u32, id: u32, generation: f64, values: &[f64]) -> Record {
        Record {
            flags,
            id,
            generation,
            ..record(op::EFFECT_ROW, kind, values)
        }
    }

    fn data(values: &[f64]) -> Vec<Record> {
        values
            .chunks(ROW)
            .map(|values| record(op::EFFECT_DATA, 0, values))
            .collect()
    }

    fn text(source: &str) -> Vec<Record> {
        let units: Vec<f64> = source
            .as_bytes()
            .chunks(UNITS)
            .map(|chunk| {
                let unit = |at: usize| u32::from(chunk.get(at).copied().unwrap_or(0)) << (at * 8);
                f64::from(unit(0) | unit(1) | unit(2))
            })
            .collect();
        data(&units)
    }

    #[test]
    fn a_plain_paint_has_no_effects() {
        let frame = decode(&encode(&[
            Record {
                flags: 1 | 1 << 1 | 2 << 3 | 32 | 14 << 6,
                ..record(op::PAINT, 0x4001_0203, &[3.0, 7.0])
            },
            record(op::DRAW_PAINT, 0, &[]),
        ]))
        .unwrap();
        let paint = paint(&frame.records, &frame.commands[0]).unwrap();
        assert_eq!((paint.color, paint.blend), (0x4001_0203, 14));
        assert!(paint.stroked && paint.anti_alias);
        assert_eq!(
            paint.stroke,
            Stroke {
                width: 3.0,
                miter: 7.0,
                cap: 1,
                join: 2
            }
        );
        assert!(paint.shader.is_none() && paint.filter.is_none());
    }

    #[test]
    fn sections_are_read_in_their_order() {
        let mut gradient = vec![
            row(1, 1 | 4, 2, 0.0, &[0.0, 0.0, 10.0, 0.0]),
            record(29, 0xffff_0000, &[0.0]),
            record(29, 0xff00_00ff, &[0.75]),
        ];
        // Scale 2, translate (5, 6), column by column.
        gradient.extend(data(&[
            2.0, 0.0, 0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 5.0, 6.0, 0.0, 1.0,
        ]));
        let paint = read(
            2 | 4 | 8,
            [
                &gradient,
                &[row(10, 3, 0x7f00_ff00, 0.0, &[])],
                &[row(20, 4, 0, 0.0, &[2.0, 3.0])],
                &[row(30, 1, 0, 0.0, &[4.0])],
            ],
        )
        .unwrap();
        let Some(Shader::Linear(points, stops)) = &paint.shader else {
            panic!("{paint:?}");
        };
        assert_eq!(points, &[0.0, 0.0, 10.0, 0.0]);
        assert_eq!(stops.positions.as_deref(), Some(&[0.0, 0.75][..]));
        assert_eq!(stops.tile, 1);
        assert_eq!(
            stops.matrix,
            Some([2.0, 0.0, 5.0, 0.0, 2.0, 6.0, 0.0, 0.0, 1.0])
        );
        assert_eq!(
            paint.color_filter,
            Some(ColorFilter::Mode {
                color: 0x7f00_ff00,
                mode: 3
            })
        );
        assert_eq!(
            paint.filter,
            Some(Filter::Image(ImageFilter::Blur {
                sigma: [2.0, 3.0],
                tile: None
            }))
        );
        assert_eq!(paint.mask, Some((1, 4.0)));
        assert_eq!((paint.quality, paint.invert, paint.dither), (2, true, true));
    }

    #[test]
    fn implicit_stops_stay_implicit() {
        let rows = [
            row(3, 8, 2, 0.0, &[1.0, 2.0, 0.0, std::f64::consts::PI]),
            record(29, 1, &[0.0]),
            record(29, 2, &[1.0]),
        ];
        let paint = read(0, [&rows, &[], &[], &[]]).unwrap();
        let Some(Shader::Sweep(center, angles, stops)) = paint.shader else {
            panic!();
        };
        assert_eq!((center, angles), ([1.0, 2.0], [0.0, 180.0]));
        assert_eq!(stops.positions, None);
    }

    #[test]
    fn sksl_and_its_uniforms_come_back_whole() {
        let source = "uniform float a;\nhalf4 main(float2 p) { return half4(a); }";
        let mut rows = vec![row(5, 0, source.len() as u32, 7.0, &[])];
        rows.extend(text(source));
        rows.extend(data(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0]));
        let paint = read(0, [&rows, &[], &[], &[]]).unwrap();
        assert_eq!(
            paint.shader,
            Some(Shader::Runtime {
                source: source.into(),
                uniforms: (1..=7).map(|value| value as f32).collect()
            })
        );
        // The rows end before the uniforms do.
        rows.pop();
        assert_eq!(
            read(0, [&rows, &[], &[], &[]]),
            Err("paint effect ends early")
        );
    }

    #[test]
    fn scene_effects_carry_bounds_and_inputs() {
        let bounds = record(op::EFFECT_DATA, 0, &[1.0, 2.0, 30.0, 40.0]);
        let area = Bounds {
            x: 1.0,
            y: 2.0,
            width: 30.0,
            height: 40.0,
        };
        let scene = |rows: &[Record]| match read(0, [&[], &[], rows, &[]]) {
            Ok(Paint {
                filter: Some(Filter::Scene(effect)),
                ..
            }) => effect,
            other => panic!("{other:?}"),
        };
        let blur = scene(&[row(20, 8, 0, 0.0, &[2.0, 4.0]), bounds]);
        assert_eq!((blur.bounds(), blur.padding()), (area, 10.0));

        let mut program = vec![row(31, 1, 20, 6.0, &[5.0, 1.5, 0.5]), bounds];
        program.extend(data(&[f64::from(0x0403_0201_u32), f64::from(0x0605_u32)]));
        assert_eq!(
            scene(&program),
            SceneEffect::Program {
                program: 20,
                payload: Payload::Bytes(vec![1, 2, 3, 4, 5, 6]),
                bounds: area,
                radius: 5.0,
                time: 1.5,
                resolution: 0.5
            }
        );

        let ramp = scene(&[row(
            26,
            2 * 4 + 1,
            0,
            0.0,
            &[1.0, 2.0, 30.0, 40.0, 0.0, 6.0],
        )]);
        assert_eq!(ramp.padding(), 18.0);
        assert!(matches!(
            ramp,
            SceneEffect::VariableBlur(VariableBlur {
                vertical: true,
                quality: BlurQuality::DualKawase,
                ..
            })
        ));
    }

    #[test]
    fn what_no_frame_for_this_renderer_holds_is_refused() {
        let filter = |rows: &[Record]| read(0, [&[], &[], rows, &[]]).unwrap_err();
        assert_eq!(
            filter(&[row(27, 0, 1, 0.0, &[])]),
            "backdrop effect written with its WebGL2 program"
        );
        assert_eq!(
            filter(&[
                row(24, 0, 0, 0.0, &[]),
                row(26, 0, 0, 0.0, &[]),
                row(12, 0, 0, 0.0, &[])
            ]),
            "variable blur inside a composed filter"
        );
        assert_eq!(
            filter(&[row(24, 0, 0, 0.0, &[])]),
            "paint effect ends early"
        );
        assert_eq!(
            filter(&[row(12, 0, 0, 0.0, &[]), row(12, 0, 0, 0.0, &[])]),
            "paint effect has rows it does not use"
        );
        let nested: Vec<Record> = (0..200).map(|_| row(24, 0, 0, 0.0, &[])).collect();
        assert_eq!(filter(&nested), "image filters nest too deep");
    }
}
