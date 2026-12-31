// SPDX-License-Identifier: BSD-3-Clause
//! Reader for the Web frame wire that `encodeFrame(format: 'web')` writes.
//!
//! Every record has the same size. A command is one record, its paint and effect records
//! before it, and its continuation rows after it. `decode` checks the same structure as the
//! TypeScript `decodeWebFrame`: the order of those records, the rows each command declares,
//! resource identities, flag masks, and the balance of saves and layers. The values inside an
//! effect are read when an effect is drawn.
//!
//! The palettev renderer reads frames with this crate. The Graphite renderer, which replays
//! them in TypeScript, reads the same wire with `decodeWebFrame` itself.

use std::fmt;
use std::ops::Range;

pub const MAGIC: u32 = 0x574c_5a4e;
pub const VERSION: u32 = 2;
pub const HEADER_BYTES: usize = 104;
pub const RECORD_BYTES: usize = 72;
/// `paintFrameLimits.commands` in the TypeScript encoder. Frames count expanded records.
pub const MAX_RECORDS: usize = 4096;
/// `paintFrameLimits.layers`: nested `saveLayer` and `saveBackdropFilter`.
pub const MAX_LAYERS: usize = 32;
/// `paintEffectLimits` does not bound a section beyond the record budget.
const MAX_SECTION: f64 = MAX_RECORDS as f64;
/// `blendModes.length`.
const BLEND_MODES: u32 = 29;
/// `filterQualities.length`.
const FILTER_QUALITIES: u32 = 4;
/// `pathOperationNames.length`; `addRRect` is the last verb and has a second row.
const PATH_VERBS: u32 = 14;
const ADD_RRECT: u32 = 14;
/// The largest generation JavaScript holds exactly.
const MAX_GENERATION: f64 = 9_007_199_254_740_991.0;

/// Opcodes the encoder writes. Continuation rows belong to the command before them.
pub mod op {
    pub const CLEAR: u32 = 1;
    pub const SAVE: u32 = 2;
    pub const RESTORE: u32 = 3;
    pub const TRANSFORM: u32 = 4;
    pub const CLIP: u32 = 5;
    pub const RECT: u32 = 6;
    pub const RRECT: u32 = 7;
    pub const IMAGE: u32 = 8;
    pub const PARAGRAPH: u32 = 9;
    pub const PAINT: u32 = 10;
    pub const DRAW_RECT: u32 = 11;
    pub const DRAW_SIMPLE_RRECT: u32 = 12;
    pub const DRAW_OVAL: u32 = 13;
    pub const DRAW_LINE: u32 = 14;
    pub const SAVE_LAYER: u32 = 15;
    pub const CLIP_RECT: u32 = 16;
    pub const CLIP_SIMPLE_RRECT: u32 = 17;
    pub const MATRIX_A: u32 = 18;
    pub const MATRIX_B: u32 = 19;
    pub const MATRIX_C: u32 = 20;
    pub const DRAW_PATH: u32 = 21;
    pub const CLIP_PATH: u32 = 22;
    pub const PATH_ROW: u32 = 23;
    pub const DRAW_RRECT: u32 = 24;
    pub const CLIP_RRECT: u32 = 25;
    pub const RRECT_ROW: u32 = 26;
    pub const EFFECTS: u32 = 27;
    pub const EFFECT_ROW: u32 = 28;
    pub const EFFECT_DATA: u32 = 30;
    pub const DRAW_IMAGE_RECT: u32 = 31;
    pub const IMAGE_RECT_DST: u32 = 32;
    pub const DRAW_IMAGE_NINE: u32 = 33;
    pub const IMAGE_NINE_DST: u32 = 34;
    pub const DRAW_PICTURE: u32 = 35;
    pub const DRAW_SHADOW: u32 = 36;
    pub const DRAW_PAINT: u32 = 37;
    pub const SAVE_BACKDROP: u32 = 38;
    pub const LAST: u32 = 38;

    /// The `PaintCommand` a command record stands for, for messages.
    pub fn name(op: u32) -> &'static str {
        match op {
            CLEAR => "clear",
            SAVE => "save",
            RESTORE => "restore",
            TRANSFORM | MATRIX_A => "transform",
            CLIP => "clip",
            RECT => "rect",
            RRECT => "rrect",
            IMAGE => "image",
            PARAGRAPH => "paragraph",
            DRAW_RECT => "drawRect",
            DRAW_SIMPLE_RRECT | DRAW_RRECT => "drawRRect",
            DRAW_OVAL => "drawOval",
            DRAW_LINE => "drawLine",
            SAVE_LAYER => "saveLayer",
            CLIP_RECT => "clipRect",
            CLIP_SIMPLE_RRECT | CLIP_RRECT => "clipRRect",
            DRAW_PATH => "drawPath",
            CLIP_PATH => "clipPath",
            DRAW_IMAGE_RECT => "drawImageRect",
            DRAW_IMAGE_NINE => "drawImageNine",
            DRAW_PICTURE => "drawPicture",
            DRAW_SHADOW => "drawShadow",
            DRAW_PAINT => "drawPaint",
            SAVE_BACKDROP => "saveBackdropFilter",
            _ => "continuation row",
        }
    }

    /// Commands that a paint record must precede, as `decodeWebFrame` requires.
    pub fn painted(op: u32) -> bool {
        matches!(
            op,
            DRAW_RECT
                | DRAW_SIMPLE_RRECT
                | DRAW_OVAL
                | DRAW_LINE
                | SAVE_LAYER
                | DRAW_PATH
                | DRAW_RRECT
                | DRAW_IMAGE_RECT
                | DRAW_IMAGE_NINE
                | DRAW_PAINT
                | SAVE_BACKDROP
        )
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum WireError {
    Truncated,
    Magic(u32),
    Version(u32),
    Length {
        declared: usize,
        actual: usize,
    },
    RecordCount(usize),
    NonFinite(&'static str),
    Generation,
    Opcode(u32),
    /// The record at this index breaks the frame's structure.
    Structure(usize, &'static str),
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
            Self::Generation => write!(f, "record generation is not a nonnegative safe integer"),
            Self::Opcode(value) => write!(f, "unknown frame opcode {value}"),
            Self::Structure(index, detail) => write!(f, "record {index}: {detail}"),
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

/// One command and the records that belong to it, as indices into `Frame::records`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Command {
    pub head: usize,
    pub paint: Option<usize>,
    /// The effect header after the paint, when the paint has effects.
    pub effects: Option<usize>,
    /// One past the last continuation row.
    pub end: usize,
}

impl Command {
    pub fn rows(&self) -> Range<usize> {
        self.head + 1..self.end
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    pub header: Header,
    pub records: Vec<Record>,
    pub commands: Vec<Command>,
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
        let mut values = [0.0; 6];
        for (slot, value) in values.iter_mut().enumerate() {
            *value = f64_at(bytes, at + 24 + slot * 8);
            if !value.is_finite() {
                return Err(WireError::NonFinite("record value"));
            }
        }
        if !((0.0..=MAX_GENERATION).contains(&generation) && generation.fract() == 0.0) {
            return Err(WireError::Generation);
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
    let commands = Parser {
        records: &records,
        at: 0,
    }
    .commands()?;
    Ok(Frame {
        header,
        records,
        commands,
    })
}

struct Parser<'a> {
    records: &'a [Record],
    at: usize,
}

impl Parser<'_> {
    fn fail<T>(&self, index: usize, detail: &'static str) -> Result<T, WireError> {
        Err(WireError::Structure(index, detail))
    }

    /// The next record, which must have opcode `expected`.
    fn next(&mut self, expected: u32, detail: &'static str) -> Result<&Record, WireError> {
        let index = self.at;
        match self.records.get(index) {
            Some(record) if record.op == expected => {
                self.at += 1;
                Ok(record)
            }
            _ => self.fail(index, detail),
        }
    }

    fn mask(&self, index: usize, value: u32, mask: u32) -> Result<(), WireError> {
        if value & !mask == 0 {
            Ok(())
        } else {
            self.fail(index, "flags outside their mask")
        }
    }

    /// A row count the encoder stored in a number field.
    fn count(&self, index: usize, value: f64) -> Result<usize, WireError> {
        if (0.0..=MAX_SECTION).contains(&value) && value.fract() == 0.0 {
            Ok(value as usize)
        } else {
            self.fail(index, "row count out of range")
        }
    }

    fn resource(&self, index: usize) -> Result<(), WireError> {
        let record = &self.records[index];
        if record.id > 0 && record.generation > 0.0 {
            Ok(())
        } else {
            self.fail(index, "resource identity is zero")
        }
    }

    fn paint(&self, index: usize) -> Result<(), WireError> {
        let flags = self.records[index].flags;
        if (flags >> 1) & 3 < 3 && (flags >> 3) & 3 < 3 && flags >> 6 < BLEND_MODES {
            Ok(())
        } else {
            self.fail(index, "paint stroke or blend mode out of range")
        }
    }

    /// Reads the effect header at `self.at` and its sections. Returns its filter quality.
    fn effects(&mut self) -> Result<u32, WireError> {
        let index = self.at;
        let header = self.records[index];
        self.mask(index, header.flags, 15)?;
        self.at += 1;
        for (section, &length) in header.values[..4].iter().enumerate() {
            let length = self.count(index, length)?;
            if length == 0 {
                continue;
            }
            let start = self.at;
            let rows = match self.records.get(start..start + length) {
                Some(rows) => rows,
                None => return self.fail(index, "paint effect exceeds the frame"),
            };
            if rows[0].op != op::EFFECT_ROW {
                return self.fail(start, "paint effect section does not start with its kind");
            }
            if let Some(offset) = rows
                .iter()
                .position(|row| !(op::EFFECT_ROW..=op::EFFECT_DATA).contains(&row.op))
            {
                return self.fail(start + offset, "paint effect section holds another command");
            }
            // An image shader names its image.
            if section == 0 && rows[0].color == 4 {
                self.resource(start)?;
            }
            // Effects with a GPU program name it by the identity the surface registered.
            let reference = (section == 0 && rows[0].color == 6) || (section == 2 && rows[0].color == 31);
            if reference && rows[0].id == 0 {
                return self.fail(start, "paint effect names no program");
            }
            if section == 3 && rows[0].color != 30 {
                return self.fail(start, "mask filter is not a blur");
            }
            self.at += length;
        }
        Ok(header.flags & 3)
    }

    fn path(&mut self, count: f64, head: usize) -> Result<(), WireError> {
        for _ in 0..self.count(head, count)? {
            let index = self.at;
            let verb = self
                .next(op::PATH_ROW, "path lacks a row it declares")?
                .color;
            if verb == 0 || verb > PATH_VERBS {
                return self.fail(index, "path verb out of range");
            }
            if verb == ADD_RRECT {
                self.next(op::RRECT_ROW, "rounded rectangle lacks its corner row")?;
            }
        }
        Ok(())
    }

    fn commands(mut self) -> Result<Vec<Command>, WireError> {
        let mut commands = Vec::new();
        // One entry for each open save; `true` for a layer.
        let mut saves: Vec<bool> = Vec::new();
        let mut layers = 0;
        while self.at < self.records.len() {
            let (mut paint, mut effects, mut quality) = (None, None, 0);
            if self.records[self.at].op == op::PAINT {
                self.paint(self.at)?;
                paint = Some(self.at);
                self.at += 1;
                if self.records.get(self.at).map(|record| record.op) == Some(op::EFFECTS) {
                    effects = Some(self.at);
                    quality = self.effects()?;
                }
            }
            let head = self.at;
            let Some(&record) = self.records.get(head) else {
                return self.fail(head, "paint has no command");
            };
            if op::painted(record.op) != paint.is_some() {
                return self.fail(
                    head,
                    if paint.is_some() {
                        "paint precedes a command that does not paint"
                    } else {
                        "command has no paint"
                    },
                );
            }
            self.at += 1;
            match record.op {
                op::CLEAR
                | op::TRANSFORM
                | op::CLIP
                | op::RECT
                | op::RRECT
                | op::DRAW_RECT
                | op::DRAW_SIMPLE_RRECT
                | op::DRAW_OVAL
                | op::DRAW_LINE
                | op::DRAW_PAINT => {}
                op::SAVE => saves.push(false),
                op::RESTORE => match saves.pop() {
                    Some(true) => layers -= 1,
                    Some(false) => {}
                    None => return self.fail(head, "restore without save"),
                },
                op::SAVE_LAYER | op::SAVE_BACKDROP => {
                    if record.op == op::SAVE_LAYER {
                        self.mask(head, record.flags, 1)?;
                    }
                    saves.push(true);
                    layers += 1;
                    if layers > MAX_LAYERS {
                        return self.fail(head, "layers nest deeper than 32");
                    }
                }
                op::IMAGE | op::PARAGRAPH | op::DRAW_PICTURE => self.resource(head)?,
                op::CLIP_RECT | op::CLIP_SIMPLE_RRECT => self.mask(head, record.flags, 3)?,
                op::MATRIX_A => {
                    self.next(op::MATRIX_B, "4x4 transform lacks its second row")?;
                    self.next(op::MATRIX_C, "4x4 transform lacks its third row")?;
                }
                op::DRAW_PATH | op::CLIP_PATH => {
                    self.mask(head, record.color, 1)?;
                    if record.op == op::CLIP_PATH {
                        self.mask(head, record.flags, 3)?;
                    }
                    self.path(record.generation, head)?;
                }
                op::DRAW_SHADOW => {
                    self.mask(head, record.flags, 3)?;
                    self.path(f64::from(record.id), head)?;
                }
                op::DRAW_RRECT | op::CLIP_RRECT => {
                    if record.op == op::CLIP_RRECT {
                        self.mask(head, record.flags, 3)?;
                    }
                    self.next(op::RRECT_ROW, "rounded rectangle lacks its corner row")?;
                }
                op::DRAW_IMAGE_RECT | op::DRAW_IMAGE_NINE => {
                    self.resource(head)?;
                    if record.flags >= FILTER_QUALITIES || record.flags != quality {
                        return self.fail(head, "image sampling does not match its paint");
                    }
                    let destination = if record.op == op::DRAW_IMAGE_RECT {
                        op::IMAGE_RECT_DST
                    } else {
                        op::IMAGE_NINE_DST
                    };
                    self.next(destination, "image draw lacks its destination row")?;
                }
                _ => return self.fail(head, "continuation row outside its command"),
            }
            commands.push(Command {
                head,
                paint,
                effects,
                end: self.at,
            });
        }
        if !saves.is_empty() {
            return self.fail(self.records.len(), "frame ends inside a save");
        }
        Ok(commands)
    }
}

/// Builds the records and frames the tests of this crate and of the renderers read.
#[cfg(any(test, feature = "testing"))]
pub mod testing {
    use super::*;

    /// A record of this opcode, without flags or a resource.
    pub fn record(op: u32, color: u32, values: &[f64]) -> Record {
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

    /// The bytes of a 200 by 100 frame at scale 2 with these records.
    pub fn encode(records: &[Record]) -> Vec<u8> {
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

    /// A source-over fill paint.
    pub fn fill(color: u32) -> Record {
        Record {
            flags: 3 << 6,
            ..record(op::PAINT, color, &[0.0, 4.0])
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::{encode, fill, record};
    use super::*;

    fn structure(records: &[Record]) -> Result<Vec<(u32, usize)>, WireError> {
        let frame = decode(&encode(records))?;
        Ok(frame
            .commands
            .iter()
            .map(|command| (frame.records[command.head].op, command.end - command.head))
            .collect())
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
        assert_eq!(frame.commands.len(), 2);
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
        let mut generation = bytes.clone();
        generation[HEADER_BYTES + 16..HEADER_BYTES + 24].copy_from_slice(&0.5f64.to_le_bytes());
        assert_eq!(decode(&generation), Err(WireError::Generation));
    }

    #[test]
    fn groups_rows_with_their_command() {
        let path = Record {
            generation: 2.0,
            ..record(op::DRAW_PATH, 0, &[])
        };
        let image = Record {
            id: 4,
            generation: 1.0,
            ..record(op::DRAW_IMAGE_RECT, 0, &[])
        };
        assert_eq!(
            structure(&[
                record(op::MATRIX_A, 0, &[]),
                record(op::MATRIX_B, 0, &[]),
                record(op::MATRIX_C, 0, &[]),
                fill(0),
                path,
                record(op::PATH_ROW, 1, &[]),
                record(op::PATH_ROW, ADD_RRECT, &[]),
                record(op::RRECT_ROW, 0, &[]),
                fill(0),
                record(op::EFFECTS, 0, &[0.0, 1.0, 0.0, 0.0]),
                record(op::EFFECT_ROW, 12, &[]),
                image,
                record(op::IMAGE_RECT_DST, 0, &[]),
            ]),
            Ok(vec![
                (op::MATRIX_A, 3),
                (op::DRAW_PATH, 4),
                (op::DRAW_IMAGE_RECT, 2)
            ])
        );
    }

    #[test]
    fn rejects_broken_structure() {
        let broken = |records: &[Record], detail: &str| match structure(records) {
            Err(WireError::Structure(_, actual)) => assert_eq!(actual, detail),
            other => panic!("expected {detail}, got {other:?}"),
        };
        broken(&[record(op::DRAW_RECT, 0, &[])], "command has no paint");
        broken(
            &[fill(0), record(op::RECT, 0, &[])],
            "paint precedes a command that does not paint",
        );
        broken(&[fill(0)], "paint has no command");
        broken(&[record(op::RESTORE, 0, &[])], "restore without save");
        broken(&[record(op::SAVE, 0, &[])], "frame ends inside a save");
        broken(
            &[record(op::PATH_ROW, 1, &[])],
            "continuation row outside its command",
        );
        broken(
            &[record(op::MATRIX_A, 0, &[]), record(op::MATRIX_B, 0, &[])],
            "4x4 transform lacks its third row",
        );
        broken(
            &[record(op::DRAW_PICTURE, 0, &[])],
            "resource identity is zero",
        );
        broken(
            &[Record {
                flags: 4,
                ..record(op::CLIP_RECT, 0, &[])
            }],
            "flags outside their mask",
        );
        broken(
            &[Record {
                flags: 29 << 6,
                ..fill(0)
            }],
            "paint stroke or blend mode out of range",
        );
        broken(
            &[
                Record {
                    generation: 2.0,
                    ..record(op::CLIP_PATH, 0, &[])
                },
                record(op::PATH_ROW, 1, &[]),
            ],
            "path lacks a row it declares",
        );
        broken(
            &[
                fill(0),
                record(op::EFFECTS, 0, &[2.0, 0.0, 0.0, 0.0]),
                record(op::EFFECT_ROW, 1, &[]),
                record(op::DRAW_PAINT, 0, &[]),
            ],
            "paint effect section holds another command",
        );
        let mut layers = Vec::new();
        for _ in 0..=MAX_LAYERS {
            layers.extend([fill(0), record(op::SAVE_LAYER, 0, &[])]);
        }
        broken(&layers, "layers nest deeper than 32");
    }
}
