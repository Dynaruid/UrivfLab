// SPDX-License-Identifier: BSD-3-Clause
use super::{read_face, KOREAN_SAMPLE};
use std::{
    ffi::{c_char, c_int, c_void, CStr, OsStr},
    os::unix::ffi::OsStrExt,
    path::Path,
    ptr::{self, NonNull},
};

#[link(name = "fontconfig")]
extern "C" {
    fn FcNameParse(name: *const u8) -> *mut c_void;
    fn FcPatternDestroy(pattern: *mut c_void);
    fn FcCharSetCreate() -> *mut c_void;
    fn FcCharSetDestroy(charset: *mut c_void);
    fn FcCharSetAddChar(charset: *mut c_void, code_point: u32) -> c_int;
    fn FcCharSetHasChar(charset: *const c_void, code_point: u32) -> c_int;
    fn FcPatternAddCharSet(
        pattern: *mut c_void,
        object: *const c_char,
        charset: *const c_void,
    ) -> c_int;
    fn FcConfigSubstitute(config: *mut c_void, pattern: *mut c_void, kind: c_int) -> c_int;
    fn FcDefaultSubstitute(pattern: *mut c_void);
    fn FcFontMatch(config: *mut c_void, pattern: *mut c_void, result: *mut c_int) -> *mut c_void;
    fn FcPatternGetCharSet(
        pattern: *const c_void,
        object: *const c_char,
        index: c_int,
        value: *mut *mut c_void,
    ) -> c_int;
    fn FcPatternGetString(
        pattern: *const c_void,
        object: *const c_char,
        index: c_int,
        value: *mut *mut u8,
    ) -> c_int;
    fn FcPatternGetInteger(
        pattern: *const c_void,
        object: *const c_char,
        index: c_int,
        value: *mut c_int,
    ) -> c_int;
}

struct FontPattern(NonNull<c_void>);
impl Drop for FontPattern {
    fn drop(&mut self) {
        unsafe { FcPatternDestroy(self.0.as_ptr()) };
    }
}

struct CharSet(NonNull<c_void>);
impl Drop for CharSet {
    fn drop(&mut self) {
        unsafe { FcCharSetDestroy(self.0.as_ptr()) };
    }
}

pub(super) fn read_korean() -> Option<Vec<u8>> {
    const MATCH_PATTERN: c_int = 0;
    const RESULT_MATCH: c_int = 0;
    unsafe {
        let pattern = FontPattern(NonNull::new(FcNameParse(
            c"sans-serif:lang=ko".as_ptr().cast(),
        ))?);
        let required = CharSet(NonNull::new(FcCharSetCreate())?);
        for character in KOREAN_SAMPLE.chars() {
            if FcCharSetAddChar(required.0.as_ptr(), character as u32) == 0 {
                return None;
            }
        }
        let pattern_ptr = pattern.0.as_ptr();
        let config = ptr::null_mut(); // Use the system and user Fontconfig configuration.
        if FcPatternAddCharSet(pattern_ptr, c"charset".as_ptr(), required.0.as_ptr()) == 0
            || FcConfigSubstitute(config, pattern_ptr, MATCH_PATTERN) == 0
        {
            return None;
        }
        FcDefaultSubstitute(pattern_ptr);
        let mut result = 0;
        let matched = FontPattern(NonNull::new(FcFontMatch(config, pattern_ptr, &mut result))?);
        let matched_ptr = matched.0.as_ptr();
        let mut charset = ptr::null_mut();
        // Fontconfig can return a Latin face when the machine has no Korean font.
        if result != RESULT_MATCH
            || FcPatternGetCharSet(matched_ptr, c"charset".as_ptr(), 0, &mut charset)
                != RESULT_MATCH
            || charset.is_null()
            || KOREAN_SAMPLE
                .chars()
                .any(|character| FcCharSetHasChar(charset, character as u32) == 0)
        {
            return None;
        }
        let mut file = ptr::null_mut();
        let mut index = 0;
        if FcPatternGetString(matched_ptr, c"file".as_ptr(), 0, &mut file) != RESULT_MATCH
            || file.is_null()
            || FcPatternGetInteger(matched_ptr, c"index".as_ptr(), 0, &mut index) != RESULT_MATCH
        {
            return None;
        }
        let path = Path::new(OsStr::from_bytes(CStr::from_ptr(file.cast()).to_bytes()));
        // Fontconfig stores the collection index in the low 16 bits of FC_INDEX.
        read_face(path, usize::try_from(index).ok()? & 0xffff)
    }
}
