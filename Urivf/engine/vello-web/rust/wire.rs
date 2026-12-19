// SPDX-License-Identifier: BSD-3-Clause
//! Reader for the Web frame wire that `encodeFrame(format: 'web')` writes.
//!
//! Every record has the same size, so a reader can step over an opcode it does not draw.

use std::fmt;

pub const MAGIC: u32 = 0x574c_5a4e;
pub const VERSION: u32 = 1;
pub const HEADER_BYTES: usize = 104;
pub const RECORD_BYTES: usize = 72;
/// `paintFrameLimits.commands` in the TypeScript encoder.
pub const MAX_RECORDS: usize = 4096;

/// Opcodes the encoder writes. Continuation rows belong to the command before them.
pub mod op {
    pub const CLEAR: u32 = 1;
    pub const SAVE: u32 = 2;
    pub const RESTORE: u32 = 3;
    pub const TRANSFORM: u32 = 4;
    pub const CLIP: u32 = 5;
    pub const RECT: u32 = 6;
    pub const PAINT: u32 = 10;
    pub const DRAW_RECT: u32 = 11;
    pub const SAVE_LAYER: u32 = 15;
    pub const CLIP_RECT: u32 = 16;
    pub const MATRIX_A: u32 = 18;
    pub const MATRIX_B: u32 = 19;
    pub const MATRIX_C: u32 = 20;
    pub const PATH_ROW: u32 = 23;
    pub const DRAW_RRECT: u32 = 24;
    pub const CLIP_RRECT: u32 = 25;
    pub const RRECT_ROW: u32 = 26;
    pub const EFFECT_FIRST: u32 = 27;
    pub const EFFECT_LAST: u32 = 30;
    pub const IMAGE_RECT_DST: u32 = 32;
    pub const IMAGE_NINE_DST: u32 = 34;
    pub const DRAW_PICTURE: u32 = 35;
    pub const SAVE_BACKDROP: u32 = 38;
    pub const LAST: u32 = 38;
}

#[derive(Debug, Clone, PartialEq)]
pub enum WireError {
    Truncated,
    Magic(u32),
    Version(u32),
    Length { declared: usize, actual: usize },
    RecordCount(usize),
    NonFinite(&'static str),
    Opcode(u32),
}

impl fmt::Display for WireError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Truncated => write!(f, "frame is shorter than its header"),
            Self::Magic(value) => write!(f, "unexpected frame magic 0x{value:08x}"),
            Self::Version(value) => {
                write!(f, "frame wire version {value} is not version {VERSION}")
            }
            Self::Length { declared, actual } => {
                write!(f, "frame declares {declared} bytes but has {actual}")
            }
            Self::RecordCount(count) => {
                write!(f, "frame has {count} records, more than {MAX_RECORDS}")
            }
            Self::NonFinite(field) => write!(f, "frame {field} is not a finite number"),
            Self::Opcode(value) => write!(f, "unknown frame opcode {value}"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Header {
    pub owner_generation: f64,
    pub sequence: f64,
    pub viewport_generation: f64,
    pub renderer_generation: f64,
    pub physical_width: f64,
    pub physical_height: f64,
    pub scale: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Record {
    pub op: u32,
    pub color: u32,
    pub flags: u32,
    pub id: u32,
    pub generation: f64,
    pub values: [f64; 6],
}

#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    pub header: Header,
    pub records: Vec<Record>,
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}

fn f64_at(bytes: &[u8], at: usize) -> f64 {
    f64::from_le_bytes(bytes[at..at + 8].try_into().unwrap())
}

pub fn decode(bytes: &[u8]) -> Result<Frame, WireError> {
    if bytes.len() < HEADER_BYTES {
        return Err(WireError::Truncated);
    }
    let magic = u32_at(bytes, 0);
    if magic != MAGIC {
        return Err(WireError::Magic(magic));
    }
    let version = u32_at(bytes, 4);
    if version != VERSION {
        return Err(WireError::Version(version));
    }
    let declared = u32_at(bytes, 8) as usize;
    let count = u32_at(bytes, 12) as usize;
    if count > MAX_RECORDS {
        return Err(WireError::RecordCount(count));
    }
    if declared != bytes.len() || declared != HEADER_BYTES + count * RECORD_BYTES {
        return Err(WireError::Length {
            declared,
            actual: bytes.len(),
        });
    }
    let field = |index: usize, name: &'static str| {
        let value = f64_at(bytes, 16 + index * 8);
        if value.is_finite() {
            Ok(value)
        } else {
            Err(WireError::NonFinite(name))
        }
    };
    let header = Header {
        owner_generation: field(0, "owner generation")?,
        sequence: field(1, "sequence")?,
        viewport_generation: field(2, "viewport generation")?,
        renderer_generation: field(3, "renderer generation")?,
        physical_width: field(6, "physical width")?,
        physical_height: field(7, "physical height")?,
        scale: field(10, "scale")?,
    };
    let mut records = Vec::with_capacity(count);
    for index in 0..count {
        let at = HEADER_BYTES + index * RECORD_BYTES;
        let op = u32_at(bytes, at);
        if op == 0 || op > op::LAST {
            return Err(WireError::Opcode(op));
        }
        let generation = f64_at(bytes, at + 16);
        if !generation.is_finite() {
            return Err(WireError::NonFinite("resource generation"));
        }
        let mut values = [0.0; 6];
        for (slot, value) in values.iter_mut().enumerate() {
            *value = f64_at(bytes, at + 24 + slot * 8);
            if !value.is_finite() {
                return Err(WireError::NonFinite("record value"));
            }
        }
        records.push(Record {
            op,
            color: u32_at(bytes, at + 4),
            flags: u32_at(bytes, at + 8),
            id: u32_at(bytes, at + 12),
            generation,
            values,
        });
    }
    Ok(Frame { header, records })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn record(op: u32, color: u32, values: &[f64]) -> Record {
        let mut slots = [0.0; 6];
        slots[..values.len()].copy_from_slice(values);
        Record {
            op,
            color,
            flags: 0,
            id: 0,
            generation: 0.0,
            values: slots,
        }
    }

    pub(crate) fn encode(records: &[Record]) -> Vec<u8> {
        let length = HEADER_BYTES + records.len() * RECORD_BYTES;
        let mut bytes = Vec::with_capacity(length);
        for value in [MAGIC, VERSION, length as u32, records.len() as u32] {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        for value in [1.0, 7.0, 2.0, 3.0, 0.0, 0.0, 200.0, 100.0, 100.0, 50.0, 2.0] {
            bytes.extend_from_slice(&f64::to_le_bytes(value));
        }
        for record in records {
            for value in [record.op, record.color, record.flags, record.id] {
                bytes.extend_from_slice(&value.to_le_bytes());
            }
            bytes.extend_from_slice(&record.generation.to_le_bytes());
            for value in record.values {
                bytes.extend_from_slice(&value.to_le_bytes());
            }
        }
        bytes
    }

    #[test]
    fn reads_header_and_records() {
        let rect = record(op::RECT, 0xff11_2233, &[1.0, 2.0, 30.0, 40.0]);
        let frame = decode(&encode(&[record(op::CLEAR, 0xffff_ffff, &[]), rect])).unwrap();
        assert_eq!(frame.header.sequence, 7.0);
        assert_eq!(frame.header.physical_width, 200.0);
        assert_eq!(frame.header.scale, 2.0);
        assert_eq!(frame.records.len(), 2);
        assert_eq!(frame.records[1], rect);
    }

    #[test]
    fn rejects_damaged_frames() {
        let bytes = encode(&[record(op::CLEAR, 0, &[])]);
        assert_eq!(decode(&bytes[..50]), Err(WireError::Truncated));
        let mut magic = bytes.clone();
        magic[0] ^= 1;
        assert!(matches!(decode(&magic), Err(WireError::Magic(_))));
        let mut version = bytes.clone();
        version[4] = 9;
        assert_eq!(decode(&version), Err(WireError::Version(9)));
        assert!(matches!(
            decode(&bytes[..bytes.len() - 1]),
            Err(WireError::Length { .. })
        ));
        let mut opcode = bytes.clone();
        opcode[HEADER_BYTES] = 200;
        assert_eq!(decode(&opcode), Err(WireError::Opcode(200)));
        let mut value = bytes.clone();
        value[HEADER_BYTES + 24..HEADER_BYTES + 32].copy_from_slice(&f64::NAN.to_le_bytes());
        assert_eq!(decode(&value), Err(WireError::NonFinite("record value")));
    }
}
