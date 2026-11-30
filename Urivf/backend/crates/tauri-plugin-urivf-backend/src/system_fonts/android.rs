// SPDX-License-Identifier: BSD-3-Clause
use super::{read_face, KOREAN_SAMPLE};
use std::{
    ffi::{c_char, c_int, c_void, CStr, OsStr},
    os::unix::ffi::OsStrExt,
    path::Path,
    ptr::NonNull,
};

#[link(name = "dl")]
extern "C" {
    fn dlopen(name: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    fn dlclose(handle: *mut c_void) -> c_int;
}

struct AndroidLibrary(NonNull<c_void>);
impl Drop for AndroidLibrary {
    fn drop(&mut self) {
        unsafe { dlclose(self.0.as_ptr()) };
    }
}

pub(super) fn read_korean() -> Option<Vec<u8>> {
    match_system_font().or_else(|| {
        // AOSP's Korean face on Android versions before the font matcher API.
        read_face(Path::new("/system/fonts/NotoSansCJK-Regular.ttc"), 1)
    })
}

fn match_system_font() -> Option<Vec<u8>> {
    // The app supports API 24+. Resolve the API 29 functions only when present.
    const RTLD_NOW: c_int = 2;
    let library = AndroidLibrary(NonNull::new(unsafe {
        dlopen(c"libandroid.so".as_ptr(), RTLD_NOW)
    })?);
    macro_rules! symbol {
        ($name:literal, $signature:ty) => {{
            let address = NonNull::new(unsafe { dlsym(library.0.as_ptr(), $name.as_ptr()) })?;
            unsafe { std::mem::transmute::<*mut c_void, $signature>(address.as_ptr()) }
        }};
    }
    let create = symbol!(
        c"AFontMatcher_create",
        unsafe extern "C" fn() -> *mut c_void
    );
    let destroy = symbol!(c"AFontMatcher_destroy", unsafe extern "C" fn(*mut c_void));
    let set_locales = symbol!(
        c"AFontMatcher_setLocales",
        unsafe extern "C" fn(*mut c_void, *const c_char)
    );
    let match_font = symbol!(
        c"AFontMatcher_match",
        unsafe extern "C" fn(
            *const c_void,
            *const c_char,
            *const u16,
            u32,
            *mut u32,
        ) -> *mut c_void
    );
    let file_path = symbol!(
        c"AFont_getFontFilePath",
        unsafe extern "C" fn(*const c_void) -> *const c_char
    );
    let collection_index = symbol!(
        c"AFont_getCollectionIndex",
        unsafe extern "C" fn(*const c_void) -> usize
    );
    let close_font = symbol!(c"AFont_close", unsafe extern "C" fn(*mut c_void));

    let text: Vec<u16> = KOREAN_SAMPLE.encode_utf16().collect();
    let mut run_length = 0;
    unsafe {
        let matcher = NonNull::new(create())?;
        set_locales(matcher.as_ptr(), c"ko-KR".as_ptr());
        let font = match_font(
            matcher.as_ptr(),
            c"sans-serif".as_ptr(),
            text.as_ptr(),
            text.len() as u32,
            &mut run_length,
        );
        destroy(matcher.as_ptr());
        let font = NonNull::new(font)?;
        let path = file_path(font.as_ptr());
        let result = if !path.is_null() && run_length as usize == text.len() {
            let path = Path::new(OsStr::from_bytes(CStr::from_ptr(path).to_bytes()));
            read_face(path, collection_index(font.as_ptr()))
        } else {
            None
        };
        close_font(font.as_ptr());
        result
    }
}
