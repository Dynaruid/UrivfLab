// SPDX-License-Identifier: BSD-3-Clause
//! Effects that run in GPU passes of their own: the programs the SDK registers with a surface,
//! and the effects a frame asks of them.
//!
//! Vello cannot run a custom shader inside a scene. A frame whose layer or backdrop filter needs
//! one is drawn in parts: the content so far goes to a texture, an effect pass runs the program
//! over a region of it into another texture, and the next part draws both. A program is WGSL
//! for WebGPU and its GLSL ES 3.00 translation for WebGL2, as `urivf-wgsl` compiles them; the
//! frame names it by identity and carries only its inputs.

use std::collections::HashMap;

use vello_gpu::kurbo::Rect;

use crate::paint::Refusal;
use crate::wire::{Command, Record};

/// The SDK's own effects, which every surface holds from the start.
pub const BOUNDED_BLUR: u32 = 1;
pub const GAUSSIAN_BLUR: u32 = 2;
pub const COLOR_MATRIX: u32 = 3;

/// Effect codes in a paint's image filter section.
mod code {
    pub const COLOR_MATRIX: u32 = 11;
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

/// A program's WGSL, for WebGPU.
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

/// A program's GLSL ES 3.00, for WebGL2.
#[derive(Debug, Clone, PartialEq)]
pub struct Glsl {
    pub vertex: String,
    pub fragment: String,
    pub sampler: Option<String>,
    pub frame: Option<String>,
    /// The parameter block's name and std140 bytes.
    pub parameters: Option<(String, u32)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Program {
    pub wgsl: Option<Wgsl>,
    pub glsl: Glsl,
    /// `[std140 offset, WGSL offset, length]` runs that copy std140 bytes into the WGSL block.
    pub spans: Vec<[u32; 3]>,
    /// For float inputs: the std140 offset of each float.
    pub floats: Option<Vec<u32>>,
}

impl Program {
    fn std140_size(&self) -> usize {
        self.glsl.parameters.as_ref().map_or(0, |(_, size)| *size as usize)
    }

    /// The std140 parameter block for `payload`, or why it does not fit the program.
    pub fn std140(&self, payload: &Payload) -> Result<Vec<u8>, Refusal> {
        let size = self.std140_size();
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
}

/// An effect over a part of the content.
#[derive(Debug, Clone, PartialEq)]
pub struct Effect {
    pub steps: Vec<Step>,
    /// The local rectangle the result covers; `None` for the whole clip.
    pub bounds: Option<Rect>,
    /// Local units around the result the effect may read.
    pub padding: f64,
    /// Output pixels per input pixel along each axis, in `(0, 1]`.
    pub resolution: f64,
}

/// What a layer or backdrop image filter asks for.
#[derive(Debug, Clone, PartialEq)]
pub enum Filter {
    /// A Gaussian blur of the whole layer, sigmas in local units. Vello draws it itself.
    Blur(f64, f64),
    Effect(Effect),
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
pub fn image_filter(rows: &[Record]) -> Result<Option<Filter>, Refusal> {
    if rows.is_empty() {
        return Ok(None);
    }
    let mut reader = Reader { rows, at: 0 };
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
        code::COMPOSE | code::COLOR_MATRIX => {
            reader.at = 0;
            let steps = reader.chain(0)?;
            let padding = steps
                .iter()
                .filter(|step| step.program == GAUSSIAN_BLUR)
                .map(|step| match &step.payload {
                    Payload::Floats(values) => 3.0 * f64::from(values[0]),
                    Payload::Bytes(_) => 0.0,
                })
                .sum();
            Filter::Effect(Effect {
                steps,
                bounds: None,
                padding,
                resolution: 1.0,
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
        }],
        bounds: Some(bounds),
        padding: sigma_x.max(sigma_y) * 2.5,
        resolution: 1.0,
    }
}

/// Blur steps along x, then y, for sigmas in local units.
pub fn gaussian(sigma_x: f64, sigma_y: f64) -> Vec<Step> {
    [(sigma_x, 0.0), (sigma_y, 1.0)]
        .into_iter()
        .filter(|(sigma, _)| *sigma > 0.0)
        .map(|(sigma, axis)| Step {
            program: GAUSSIAN_BLUR,
            payload: Payload::Floats(vec![sigma as f32, axis]),
            time: 0.0,
        })
        .collect()
}

fn refusal(code: u32) -> Refusal {
    match code {
        code::RUNTIME | code::WEBGL2 => "runtime filter without a GPU program",
        code::VARIABLE_BLUR => "variable blur quality",
        code::DILATE => "image filter dilate",
        code::ERODE => "image filter erode",
        code::MATRIX => "image filter matrix",
        code::BLUR => "bounded blur inside a composed filter",
        10 | 12 | 13 => "color filter as an image filter",
        _ => "image filter",
    }
}

struct Reader<'a> {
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
            }],
            bounds: Some(bounds),
            padding: head.values[0].max(0.0),
            resolution,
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
                Ok(gaussian(head.values[0].max(0.0), head.values[1].max(0.0)))
            }
            code::COLOR_MATRIX => {
                let values = self.values(20)?;
                Ok(vec![Step {
                    program: COLOR_MATRIX,
                    payload: Payload::Floats(values.into_iter().map(|v| v as f32).collect()),
                    time: 0.0,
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::op;
    use crate::wire::tests::record;

    fn row(color: u32, values: &[f64], flags: u32, id: u32, generation: f64) -> Record {
        Record {
            color,
            flags,
            id,
            generation,
            ..record(op::EFFECT_ROW, 0, values)
        }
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
            glsl: Glsl {
                vertex: String::new(),
                fragment: String::new(),
                sampler: None,
                frame: None,
                parameters: Some(("P".into(), size)),
            },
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
        assert_eq!(effect.resolution, 0.5);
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
        assert_eq!(effect.padding, 30.0);
        assert_eq!(effect.bounds, None);
    }

    #[test]
    fn refuses_what_it_cannot_run() {
        assert_eq!(
            image_filter(&[row(25, &[0.0], 0, 4, 0.0)]),
            Err("runtime filter without a GPU program")
        );
        assert_eq!(
            image_filter(&[row(26, &[0.0; 6], 0, 0, 0.0)]),
            Err("variable blur quality")
        );
        assert_eq!(
            image_filter(&[row(21, &[1.0, 1.0], 0, 0, 0.0)]),
            Err("image filter dilate")
        );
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
