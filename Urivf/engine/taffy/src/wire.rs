// SPDX-License-Identifier: BSD-3-Clause
use crate::BackendError;

pub const MAX_PACKET: usize = 64 * 1024 * 1024;
pub trait Wire: Sized {
    const MIN: usize;
    fn read(bytes: &mut &[u8]) -> Result<Self, BackendError>;
    fn write(&self, bytes: &mut Vec<u8>);
}

macro_rules! scalar {
    ($ty:ty, $width:expr) => {
        impl Wire for $ty {
            const MIN: usize = $width;
            fn read(bytes: &mut &[u8]) -> Result<Self, BackendError> {
                let (value, rest) = bytes
                    .split_at_checked($width)
                    .ok_or("truncated Taffy packet")?;
                *bytes = rest;
                Ok(Self::from_le_bytes(value.try_into().unwrap()))
            }
            fn write(&self, bytes: &mut Vec<u8>) {
                bytes.extend(self.to_le_bytes());
            }
        }
    };
}
scalar!(u32, 4);
impl Wire for f64 {
    const MIN: usize = 8;
    fn read(bytes: &mut &[u8]) -> Result<Self, BackendError> {
        let (head, rest) = bytes.split_at_checked(8).ok_or("truncated Taffy packet")?;
        let value = f64::from_le_bytes(head.try_into().unwrap());
        if value.is_nan() {
            return Err("invalid Taffy f64");
        }
        *bytes = rest;
        Ok(value)
    }
    fn write(&self, bytes: &mut Vec<u8>) {
        bytes.extend(self.to_le_bytes());
    }
}

impl Wire for bool {
    const MIN: usize = 4;
    fn read(bytes: &mut &[u8]) -> Result<Self, BackendError> {
        match u32::read(bytes)? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err("invalid Taffy boolean"),
        }
    }
    fn write(&self, bytes: &mut Vec<u8>) {
        u32::from(*self).write(bytes);
    }
}

impl<T: Wire> Wire for Option<T> {
    const MIN: usize = 4;
    fn read(bytes: &mut &[u8]) -> Result<Self, BackendError> {
        if bool::read(bytes)? {
            Ok(Some(T::read(bytes)?))
        } else {
            Ok(None)
        }
    }
    fn write(&self, bytes: &mut Vec<u8>) {
        self.is_some().write(bytes);
        if let Some(item) = self {
            item.write(bytes);
        }
    }
}

impl<T: Wire> Wire for Vec<T> {
    const MIN: usize = 4;
    fn read(bytes: &mut &[u8]) -> Result<Self, BackendError> {
        let count = u32::read(bytes)? as usize;
        if T::MIN == 0 || count > bytes.len() / T::MIN {
            return Err("invalid Taffy vector length");
        }
        (0..count).map(|_| T::read(bytes)).collect()
    }
    fn write(&self, bytes: &mut Vec<u8>) {
        (self.len() as u32).write(bytes);
        for value in self {
            value.write(bytes);
        }
    }
}

// The envelope is shared by WASM and IPC. The caller correlates the echoed generation.
pub fn dispatch<I: Wire, O: Wire>(
    packet: &[u8],
    operation: fn(I) -> Result<O, BackendError>,
) -> Result<Vec<u8>, BackendError> {
    if packet.len() > MAX_PACKET {
        return Err("Taffy packet exceeds limit");
    }
    let mut cursor = packet;
    if u32::read(&mut cursor)? != crate::packet::VERSION {
        return Err("Taffy contract version mismatch");
    }
    if u32::read(&mut cursor)? as usize != packet.len() {
        return Err("invalid Taffy packet size");
    }
    let generation = u32::read(&mut cursor)?;
    let input = I::read(&mut cursor)?;
    if !cursor.is_empty() {
        return Err("trailing Taffy packet data");
    }
    let result = operation(input)?;
    let mut bytes = Vec::from(&packet[..12]);
    result.write(&mut bytes);
    if bytes.len() > MAX_PACKET {
        return Err("Taffy response exceeds limit");
    }
    let length = (bytes.len() as u32).to_le_bytes();
    bytes[4..8].copy_from_slice(&length);
    debug_assert_eq!(generation.to_le_bytes(), bytes[8..12]);
    Ok(bytes)
}

// Geometry contains many identical IEEE-754 halves (dimensions, zeros and flags).
// A one-byte reference preserves every bit, including signed zero, while keeping
// the six-sliver reply on Android's inline transport.
pub(crate) fn pack_frame(input: Vec<u8>) -> Result<Vec<u8>, BackendError> {
    use std::collections::HashMap;
    let mut words = HashMap::<u32, u8>::new();
    let mut output = Vec::with_capacity(input.len());
    output.extend_from_slice(&input[..12]);
    output.extend_from_slice(&(input.len() as u32).to_le_bytes());
    for bytes in input[12..].chunks_exact(4) {
        let word = u32::from_le_bytes(bytes.try_into().unwrap());
        if let Some(index) = words.get(&word) {
            output.push(*index);
        } else {
            if words.len() < 255 {
                words.insert(word, words.len() as u8);
            }
            output.push(255);
            output.extend_from_slice(bytes);
        }
    }
    if output.len() > MAX_PACKET {
        return Err("packed scroll frame too large");
    }
    let length = (output.len() as u32).to_le_bytes();
    output[4..8].copy_from_slice(&length);
    Ok(output)
}
