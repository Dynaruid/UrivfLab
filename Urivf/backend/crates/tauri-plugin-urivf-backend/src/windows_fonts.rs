// SPDX-License-Identifier: BSD-3-Clause
use std::{ptr, slice};
use windows::{
    core::{Interface, Result, BOOL, PCWSTR},
    Win32::Graphics::DirectWrite::{
        DWriteCreateFactory, IDWriteFactory, IDWriteLocalFontFileLoader,
        DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_FACE_TYPE_CFF,
        DWRITE_FONT_FACE_TYPE_OPENTYPE_COLLECTION, DWRITE_FONT_FACE_TYPE_TRUETYPE,
        DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_WEIGHT_NORMAL,
    },
};

pub(super) fn read(family: &str) -> Result<Vec<u8>> {
    const MAX_FONT_BYTES: u64 = 16 * 1024 * 1024;
    let name: Vec<u16> = family.encode_utf16().chain([0]).collect();
    // Keep DirectWrite's loader, file reference, and fragment alive until the bytes are copied.
    unsafe {
        let factory: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
        let mut collection = None;
        factory.GetSystemFontCollection(&mut collection, false)?;
        let Some(collection) = collection else {
            return Ok(Vec::new());
        };
        let mut family_index = 0;
        let mut found = BOOL(0);
        collection.FindFamilyName(PCWSTR(name.as_ptr()), &mut family_index, &mut found)?;
        if !found.as_bool() {
            return Ok(Vec::new());
        }
        let face = collection
            .GetFontFamily(family_index)?
            .GetFirstMatchingFont(
                DWRITE_FONT_WEIGHT_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                DWRITE_FONT_STYLE_NORMAL,
            )?
            .CreateFontFace()?;
        // CanvasKit's byte loader opens face zero of a collection.
        if face.GetIndex() != 0
            || !matches!(
                face.GetType(),
                DWRITE_FONT_FACE_TYPE_TRUETYPE
                    | DWRITE_FONT_FACE_TYPE_CFF
                    | DWRITE_FONT_FACE_TYPE_OPENTYPE_COLLECTION
            )
        {
            return Ok(Vec::new());
        }
        let mut count = 0;
        face.GetFiles(&mut count, None)?;
        if count != 1 {
            return Ok(Vec::new());
        }
        let mut file = None;
        face.GetFiles(&mut count, Some(&mut file))?;
        let Some(file) = file else {
            return Ok(Vec::new());
        };
        let Ok(loader) = file.GetLoader()?.cast::<IDWriteLocalFontFileLoader>() else {
            return Ok(Vec::new());
        };
        let mut key = ptr::null_mut();
        let mut key_size = 0;
        file.GetReferenceKey(&mut key, &mut key_size)?;
        let stream = loader.CreateStreamFromKey(key, key_size)?;
        let size = stream.GetFileSize()?;
        if size == 0 || size > MAX_FONT_BYTES {
            return Ok(Vec::new());
        }
        let mut fragment = ptr::null_mut();
        let mut context = ptr::null_mut();
        stream.ReadFileFragment(&mut fragment, 0, size, &mut context)?;
        let bytes = if fragment.is_null() {
            Vec::new()
        } else {
            slice::from_raw_parts(fragment.cast::<u8>(), size as usize).to_vec()
        };
        stream.ReleaseFileFragment(context);
        Ok(bytes)
    }
}
