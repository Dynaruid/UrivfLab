// SPDX-License-Identifier: BSD-3-Clause
use super::{sfnt, KOREAN_SAMPLE};
use std::{ffi::c_void, ptr, ptr::NonNull, slice};

#[repr(C)]
struct CFRange {
    location: isize,
    length: isize,
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringCreateWithBytes(
        allocator: *const c_void,
        bytes: *const u8,
        length: isize,
        encoding: u32,
        external: u8,
    ) -> *mut c_void;
    fn CFArrayGetCount(array: *const c_void) -> isize;
    fn CFArrayGetValueAtIndex(array: *const c_void, index: isize) -> *const c_void;
    fn CFDataGetLength(data: *const c_void) -> isize;
    fn CFDataGetBytePtr(data: *const c_void) -> *const u8;
    fn CFRelease(value: *const c_void);
}

#[link(name = "CoreText", kind = "framework")]
extern "C" {
    fn CTFontCreateUIFontForLanguage(
        font_type: u32,
        size: f64,
        language: *const c_void,
    ) -> *mut c_void;
    fn CTFontCreateForStringWithLanguage(
        font: *const c_void,
        text: *const c_void,
        range: CFRange,
        language: *const c_void,
    ) -> *mut c_void;
    fn CTFontGetGlyphsForCharacters(
        font: *const c_void,
        characters: *const u16,
        glyphs: *mut u16,
        count: isize,
    ) -> u8;
    fn CTFontCopyAvailableTables(font: *const c_void, options: u32) -> *mut c_void;
    fn CTFontCopyTable(font: *const c_void, tag: u32, options: u32) -> *mut c_void;
}

struct CFObject(NonNull<c_void>);
impl Drop for CFObject {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0.as_ptr()) };
    }
}

fn cf_string(text: &str) -> Option<CFObject> {
    const UTF8: u32 = 0x0800_0100;
    let value = unsafe {
        CFStringCreateWithBytes(ptr::null(), text.as_ptr(), text.len() as isize, UTF8, 0)
    };
    NonNull::new(value).map(CFObject)
}

pub(super) fn read_korean() -> Option<Vec<u8>> {
    const SYSTEM_UI_FONT: u32 = 2;
    const EXCLUDE_SYNTHETIC_TABLES: u32 = 1;
    let language = cf_string("ko-KR")?;
    let text = cf_string(KOREAN_SAMPLE)?;
    let characters: Vec<u16> = KOREAN_SAMPLE.encode_utf16().collect();
    let mut glyphs = vec![0; characters.len()];
    let range = CFRange {
        location: 0,
        length: characters.len() as isize,
    };
    unsafe {
        let language = language.0.as_ptr();
        let base = CFObject(NonNull::new(CTFontCreateUIFontForLanguage(
            SYSTEM_UI_FONT,
            16.0,
            language,
        ))?);
        let font = CFObject(NonNull::new(CTFontCreateForStringWithLanguage(
            base.0.as_ptr(),
            text.0.as_ptr(),
            range,
            language,
        ))?);
        let font_ptr = font.0.as_ptr();
        if CTFontGetGlyphsForCharacters(
            font_ptr,
            characters.as_ptr(),
            glyphs.as_mut_ptr(),
            characters.len() as isize,
        ) == 0
            || glyphs[0] == glyphs[1]
        {
            return None;
        }

        // CoreText can supply the selected face's tables even when its font file is private.
        let tags = CFObject(NonNull::new(CTFontCopyAvailableTables(
            font_ptr,
            EXCLUDE_SYNTHETIC_TABLES,
        ))?);
        let count = CFArrayGetCount(tags.0.as_ptr());
        if !(1..=4095).contains(&count) {
            return None;
        }
        let mut data = Vec::with_capacity(count as usize);
        for index in 0..count {
            // CoreText stores table tags as unboxed integers in the array.
            let tag = CFArrayGetValueAtIndex(tags.0.as_ptr(), index) as usize as u32;
            let table = CFObject(NonNull::new(CTFontCopyTable(
                font_ptr,
                tag,
                EXCLUDE_SYNTHETIC_TABLES,
            ))?);
            data.push((tag.to_be_bytes(), table));
        }
        let mut tables = Vec::with_capacity(data.len());
        for (tag, table) in &data {
            let len = usize::try_from(CFDataGetLength(table.0.as_ptr())).ok()?;
            if len > 0 {
                let bytes = NonNull::new(CFDataGetBytePtr(table.0.as_ptr()).cast_mut())?;
                tables.push((*tag, slice::from_raw_parts(bytes.as_ptr(), len)));
            }
        }
        let format = if tables
            .iter()
            .any(|(tag, _)| tag == b"CFF " || tag == b"CFF2")
        {
            sfnt::OPENTYPE_CFF
        } else {
            sfnt::TRUETYPE
        };
        sfnt::encode(format, &mut tables)
    }
}
