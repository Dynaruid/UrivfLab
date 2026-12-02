// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2026 Urivf contributors.
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Mutex,
};

// C_SetICU consumes an aligned pointer without a length and retains it globally.
const ICU_BYTES: usize = 10468208;
const ICU_SHA256: &str = "9ae98c06cbb0ea43c5cd6b5725310c008c65e46072421a1118cb88e1de9a8b92";
static LOADED: Mutex<Option<(PathBuf, Box<[u128]>)>> = Mutex::new(None);

pub fn initialize(path: &Path) -> io::Result<()> {
    let mut loaded = LOADED.lock().unwrap();
    if let Some((previous, _)) = loaded.as_ref() {
        return if previous.as_os_str() == path.as_os_str() {
            Ok(())
        } else {
            Err(io::Error::other("different ICU payload already loaded"))
        };
    }
    let mut file = File::open(path)?;
    if file.metadata()?.len() != ICU_BYTES as u64 {
        return Err(io::Error::other("unexpected ICU payload size"));
    }
    let mut words = vec![0u128; ICU_BYTES.div_ceil(16)].into_boxed_slice();
    // The allocation covers ICU_BYTES initialized bytes. u128 accepts all bit patterns.
    let bytes =
        unsafe { std::slice::from_raw_parts_mut(words.as_mut_ptr().cast::<u8>(), ICU_BYTES) };
    file.read_exact(bytes)?;
    if format!("{:x}", Sha256::digest(&*bytes)) != ICU_SHA256 {
        return Err(io::Error::other("unexpected ICU payload digest"));
    }
    *loaded = Some((path.to_owned(), words));
    // Only the pinned ICU package reaches this call. Static storage retains the allocation.
    unsafe {
        skia_bindings::C_SetICU(loaded.as_ref().unwrap().1.as_ptr().cast());
    }
    skia_safe::graphics::set_font_cache_limit(4 * 1024 * 1024);
    skia_safe::graphics::set_typeface_cache_count_limit(16);
    Ok(())
}

pub fn manager() -> io::Result<skia_safe::FontMgr> {
    let manager = skia_safe::FontMgr::new();
    if manager.count_families() == 0 {
        return Err(io::Error::other(
            "DirectWrite system font manager unavailable",
        ));
    }
    Ok(manager)
}
