// SPDX-License-Identifier: BSD-3-Clause
pub(super) const TRUETYPE: [u8; 4] = [0, 1, 0, 0];
pub(super) const OPENTYPE_CFF: [u8; 4] = *b"OTTO";
const MAX_FACE_BYTES: usize = 16 * 1024 * 1024;
const DIRECTORY_HEADER_BYTES: usize = 12;
const TABLE_RECORD_BYTES: usize = 16;

#[cfg(any(target_os = "android", target_os = "linux", test))]
fn read_u32(data: &[u8], offset: usize) -> Option<usize> {
    Some(u32::from_be_bytes(data.get(offset..)?.get(..4)?.try_into().ok()?) as usize)
}

#[cfg(any(target_os = "android", target_os = "linux", test))]
pub(super) fn standalone_face(bytes: Vec<u8>, index: usize) -> Option<Vec<u8>> {
    if !bytes.starts_with(b"ttcf") {
        let signature: [u8; 4] = bytes.get(..4)?.try_into().ok()?;
        return (index == 0 && valid_signature(signature) && bytes.len() <= MAX_FACE_BYTES)
            .then_some(bytes);
    }
    if index >= read_u32(&bytes, 8)? {
        return None;
    }
    let directory_offset = 12usize.checked_add(index.checked_mul(4)?)?;
    let header = bytes.get(read_u32(&bytes, directory_offset)?..)?;
    let signature = header.get(..4)?.try_into().ok()?;
    let count = u16::from_be_bytes(header.get(4..6)?.try_into().ok()?) as usize;
    let records = header
        .get(DIRECTORY_HEADER_BYTES..)?
        .get(..count * TABLE_RECORD_BYTES)?;
    let mut tables = Vec::with_capacity(count);
    for record in records.chunks_exact(TABLE_RECORD_BYTES) {
        let tag = record[..4].try_into().ok()?;
        let offset = read_u32(record, 8)?;
        let length = read_u32(record, 12)?;
        // Collection table offsets are relative to the file, including shared tables.
        tables.push((tag, bytes.get(offset..)?.get(..length)?));
    }
    encode(signature, &mut tables)
}

fn valid_signature(signature: [u8; 4]) -> bool {
    signature == TRUETYPE || signature == OPENTYPE_CFF || signature == *b"true"
}

pub(super) fn encode(signature: [u8; 4], tables: &mut Vec<([u8; 4], &[u8])>) -> Option<Vec<u8>> {
    // File signatures do not survive moving tables out of a collection.
    tables.retain(|(tag, _)| tag != b"DSIG");
    tables.sort_unstable_by_key(|(tag, _)| *tag);
    let count = tables.len();
    if !valid_signature(signature)
        || count == 0
        || count > u16::MAX as usize / TABLE_RECORD_BYTES
        || tables.windows(2).any(|pair| pair[0].0 == pair[1].0)
    {
        return None;
    }

    let mut output = vec![0; DIRECTORY_HEADER_BYTES + count * TABLE_RECORD_BYTES];
    let count = count as u16;
    let search_range = (1 << count.ilog2()) * TABLE_RECORD_BYTES as u16;
    output[..4].copy_from_slice(&signature);
    output[4..6].copy_from_slice(&count.to_be_bytes());
    output[6..8].copy_from_slice(&search_range.to_be_bytes());
    output[8..10].copy_from_slice(&(count.ilog2() as u16).to_be_bytes());
    output[10..12]
        .copy_from_slice(&(count * TABLE_RECORD_BYTES as u16 - search_range).to_be_bytes());

    let mut head = None;
    for (index, (tag, data)) in tables.iter().enumerate() {
        let offset = output.len();
        let padded_end = offset.checked_add(data.len())?.checked_add(3)? & !3;
        if padded_end > MAX_FACE_BYTES {
            return None;
        }
        output.extend_from_slice(data);
        output.resize(padded_end, 0);
        if tag == b"head" {
            if data.len() < 12 {
                return None;
            }
            output[offset + 8..offset + 12].fill(0);
            head = Some(offset + 8);
        }
        let sum = checksum(&output[offset..padded_end]);
        let record = DIRECTORY_HEADER_BYTES + index * TABLE_RECORD_BYTES;
        output[record..record + 4].copy_from_slice(tag);
        output[record + 4..record + 8].copy_from_slice(&sum.to_be_bytes());
        output[record + 8..record + 12].copy_from_slice(&(offset as u32).to_be_bytes());
        output[record + 12..record + 16].copy_from_slice(&(data.len() as u32).to_be_bytes());
    }
    let head = head?;
    let adjustment = 0xB1B0AFBAu32.wrapping_sub(checksum(&output));
    output[head..head + 4].copy_from_slice(&adjustment.to_be_bytes());
    Some(output)
}

fn checksum(bytes: &[u8]) -> u32 {
    bytes.chunks_exact(4).fold(0u32, |sum, word| {
        sum.wrapping_add(u32::from_be_bytes(word.try_into().expect("four bytes")))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_selected_face_using_collection_offsets() {
        let mut collection = b"ttcf\0\x01\0\0\0\0\0\x02\0\0\0\x14\0\0\0\x40".to_vec();
        for name_offset in [120u32, 124] {
            collection.extend_from_slice(&TRUETYPE);
            collection.extend_from_slice(&[0, 2, 0, 0, 0, 0, 0, 0]);
            for (tag, offset, length) in [(b"head", 108u32, 12u32), (b"name", name_offset, 4)] {
                collection.extend_from_slice(tag);
                collection.extend_from_slice(&[0; 4]);
                collection.extend_from_slice(&offset.to_be_bytes());
                collection.extend_from_slice(&length.to_be_bytes());
            }
        }
        collection.extend_from_slice(&[0; 12]);
        collection.extend_from_slice(b"faceKR!!");

        let korean = standalone_face(collection.clone(), 1).expect("collection face 1");
        let name = read_u32(&korean, 36).expect("name table offset");
        assert_eq!(&korean[name..name + 4], b"KR!!");
        assert_eq!(checksum(&korean), 0xB1B0AFBA);
        assert!(standalone_face(collection.clone(), 2).is_none());
        collection.truncate(collection.len() - 1);
        assert!(standalone_face(collection, 1).is_none());
    }
}
