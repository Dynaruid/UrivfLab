// SPDX-License-Identifier: BSD-3-Clause
//! The WGSL programs the SDK registers with a surface, for effects an app wrote without SkSL.

use std::collections::HashMap;

use crate::effect::{Payload, Refusal};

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
    /// Bytes of its parameter block at 1/0; zero when it reads none.
    pub parameters: u32,
}

impl Wgsl {
    /// Checks the fragment interface when the program is registered, before any frame uses it.
    pub fn validate_bindings(&self) -> Result<(), Refusal> {
        use naga::{AddressSpace, ImageClass, ImageDimension, ScalarKind, ShaderStage, TypeInner};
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
            let Some(binding) = &global.binding else {
                continue;
            };
            if info.get_entry_point(index)[handle].is_empty() {
                continue;
            }
            let ty = &module.types[global.ty].inner;
            let slot = match (binding.group, binding.binding, global.space, ty) {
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
                ) => 0,
                (0, 1, AddressSpace::Handle, TypeInner::Sampler { comparison: false }) => 1,
                (0, 2, AddressSpace::Uniform, TypeInner::Struct { span: 32, .. }) => 2,
                (1, 0, AddressSpace::Uniform, TypeInner::Struct { span, .. })
                    if *span == self.parameters =>
                {
                    3
                }
                _ => return Err("unsupported WGSL effect binding"),
            };
            bindings[slot] = true;
        }
        if bindings != [self.texture, self.sampler, self.frame, self.parameters > 0] {
            return Err("WGSL bindings do not match the effect program");
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Program {
    /// `None` for an effect that ships only a WebGL2 artifact, which this renderer cannot run.
    pub wgsl: Option<Wgsl>,
    /// Bytes of the std140 parameter block a frame carries for the program.
    pub std140: u32,
    /// `[std140 offset, WGSL offset, length]` runs that copy std140 bytes into the WGSL block.
    pub spans: Vec<[u32; 3]>,
    /// For float inputs: the std140 offset of each float.
    pub floats: Option<Vec<u32>>,
}

impl Program {
    /// Checks the sizes and offsets the SDK gives, so that filling a block cannot fail.
    pub fn check(&self, limit: u64) -> Result<(), Refusal> {
        let std140 = u64::from(self.std140);
        let outside =
            |offset: u32, length: u32, size: u64| u64::from(offset) + u64::from(length) > size;
        if let Some(floats) = &self.floats {
            if floats.iter().any(|&slot| outside(slot, 4, std140)) {
                return Err("a float lies outside the parameter block");
            }
        }
        let Some(wgsl) = &self.wgsl else {
            return Ok(());
        };
        if wgsl.sampler && !wgsl.texture {
            return Err("invalid effect input bindings");
        }
        let parameters = u64::from(wgsl.parameters);
        if std140.max(parameters) > limit
            || !std140.is_multiple_of(16)
            || !parameters.is_multiple_of(4)
            || (std140 == 0) != (parameters == 0)
            || (std140 == 0) != self.spans.is_empty()
        {
            return Err("invalid effect uniform block sizes or spans");
        }
        if self.spans.iter().any(|&[from, to, length]| {
            outside(from, length, std140) || outside(to, length, parameters)
        }) {
            return Err("a parameter span lies outside its block");
        }
        wgsl.validate_bindings()
    }

    /// The WGSL parameter block holding `payload`, or why the payload does not fit the program.
    pub fn block(&self, payload: &Payload) -> Result<Vec<u8>, Refusal> {
        let wgsl = self.wgsl.as_ref().ok_or("backdrop effect without WGSL")?;
        let std140 = match (payload, &self.floats) {
            (Payload::Bytes(bytes), None) if bytes.len() == self.std140 as usize => bytes.clone(),
            (Payload::Bytes(_), None) => {
                return Err("effect parameter bytes do not match the program")
            }
            (Payload::Floats(values), Some(slots)) if values.len() == slots.len() => {
                let mut block = vec![0; self.std140 as usize];
                for (value, &slot) in values.iter().zip(slots) {
                    let slot = slot as usize;
                    block[slot..slot + 4].copy_from_slice(&value.to_le_bytes());
                }
                block
            }
            (Payload::Floats(_), Some(_)) => {
                return Err("effect uniforms do not match the program")
            }
            _ => return Err("effect inputs are of another kind than the program takes"),
        };
        let mut block = vec![0; wgsl.parameters as usize];
        for &[from, to, length] in &self.spans {
            let [from, to, length] = [from, to, length].map(|value| value as usize);
            block[to..to + length].copy_from_slice(&std140[from..from + length]);
        }
        Ok(block)
    }

    /// The program takes its input as a texture.
    pub fn reads_input(&self) -> bool {
        self.wgsl.as_ref().is_some_and(|wgsl| wgsl.texture)
    }
}

/// The 32-byte frame block: input and output sizes in pixels, then the origin and scale of the
/// input's local units, and the time.
pub fn frame_block(
    input: [u32; 2],
    output: [u32; 2],
    origin: [f32; 2],
    scale: f32,
    time: f32,
) -> [u8; 32] {
    let mut block = [0; 32];
    let sizes = [input[0], input[1], output[0], output[1]].map(u32::to_le_bytes);
    let values = [origin[0], origin[1], scale, time].map(f32::to_le_bytes);
    for (slot, bytes) in block
        .chunks_exact_mut(4)
        .zip(sizes.into_iter().chain(values))
    {
        slot.copy_from_slice(&bytes);
    }
    block
}

pub type Programs = HashMap<u32, Program>;

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = "
        struct Frame { sizes: vec4u, values: vec4f }
        struct Values { a: f32, b: vec2f }
        @group(0) @binding(0) var image: texture_2d<f32>;
        @group(0) @binding(1) var linear: sampler;
        @group(0) @binding(2) var<uniform> frame: Frame;
        @group(1) @binding(0) var<uniform> values: Values;
        @fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
            return textureSample(image, linear, uv) * values.a * values.b.x * frame.values.z;
        }";

    fn program() -> Program {
        Program {
            wgsl: Some(Wgsl {
                source: SOURCE.into(),
                entry_point: "main".into(),
                texture: true,
                sampler: true,
                frame: true,
                parameters: 16,
            }),
            std140: 32,
            spans: vec![[0, 0, 4], [16, 8, 8]],
            floats: Some(vec![0, 16, 20]),
        }
    }

    #[test]
    fn floats_land_where_the_wgsl_block_has_them() {
        let program = program();
        program.check(65536).unwrap();
        let block = program
            .block(&Payload::Floats(vec![1.0, 2.0, 3.0]))
            .unwrap();
        let mut expected = Vec::new();
        for value in [1.0_f32, 0.0, 2.0, 3.0] {
            expected.extend(value.to_le_bytes());
        }
        assert_eq!(block, expected);
        assert_eq!(
            program.block(&Payload::Floats(vec![1.0])),
            Err("effect uniforms do not match the program")
        );
        assert_eq!(
            program.block(&Payload::Bytes(vec![0; 32])),
            Err("effect inputs are of another kind than the program takes")
        );
    }

    #[test]
    fn an_effect_with_webgl2_alone_is_refused_not_passed_through() {
        let program = Program {
            wgsl: None,
            floats: None,
            ..program()
        };
        program.check(65536).unwrap();
        assert_eq!(
            program.block(&Payload::Bytes(vec![0; 32])),
            Err("backdrop effect without WGSL")
        );
    }

    #[test]
    fn a_program_must_match_its_wgsl() {
        let refused = |change: fn(&mut Program)| {
            let mut program = program();
            change(&mut program);
            program.check(65536).unwrap_err()
        };
        assert_eq!(
            refused(|program| program.spans[1] = [16, 12, 8]),
            "a parameter span lies outside its block"
        );
        assert_eq!(
            refused(|program| program.floats = Some(vec![30])),
            "a float lies outside the parameter block"
        );
        assert_eq!(
            refused(|program| program.std140 = 24),
            "invalid effect uniform block sizes or spans"
        );
        assert_eq!(
            refused(|program| program.wgsl.as_mut().unwrap().frame = false),
            "WGSL bindings do not match the effect program"
        );
        assert_eq!(
            refused(|program| program.wgsl.as_mut().unwrap().entry_point = "other".into()),
            "missing WGSL fragment entry point"
        );
        assert_eq!(
            refused(|program| program.wgsl.as_mut().unwrap().source = "fn".into()),
            "invalid WGSL"
        );
    }

    #[test]
    fn the_frame_block_holds_sizes_then_floats() {
        let block = frame_block([10, 20], [5, 10], [1.5, -2.0], 2.0, 0.25);
        assert_eq!(block[..4], 10_u32.to_le_bytes());
        assert_eq!(block[12..16], 10_u32.to_le_bytes());
        assert_eq!(block[16..20], 1.5_f32.to_le_bytes());
        assert_eq!(block[28..], 0.25_f32.to_le_bytes());
    }
}
