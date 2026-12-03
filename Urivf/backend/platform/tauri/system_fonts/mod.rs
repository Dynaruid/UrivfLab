// SPDX-License-Identifier: BSD-3-Clause
#[cfg(target_os = "android")]
#[path = "../../android/fonts.rs"]
mod platform;
#[cfg(target_vendor = "apple")]
#[path = "../../apple/fonts.rs"]
mod platform;
#[cfg(target_os = "linux")]
#[path = "../../linux/fonts.rs"]
mod platform;
mod sfnt;

// Include a rare syllable, a compatibility jamo and a decomposed syllable.
const KOREAN_SAMPLE: &str = "한글힣ㅎ한";

pub(super) fn read_korean() -> Vec<u8> {
    platform::read_korean().unwrap_or_default()
}

#[cfg(any(target_os = "android", target_os = "linux"))]
fn read_face(path: &std::path::Path, index: usize) -> Option<Vec<u8>> {
    use std::{fs::File, io::Read};
    const MAX_COLLECTION_BYTES: u64 = 64 * 1024 * 1024;
    let file = File::open(path).ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MAX_COLLECTION_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_COLLECTION_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_COLLECTION_BYTES {
        return None;
    }
    sfnt::standalone_face(bytes, index)
}
