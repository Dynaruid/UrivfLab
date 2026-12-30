// SPDX-License-Identifier: BSD-3-Clause
//! The codecs as a module of their own, for a renderer whose Skia is a published module that
//! this crate cannot be linked into. `@urivf/graphite-web` loads it beside Skia; its view
//! resource stores keep the rows this module gives, so nothing here outlives a call but an open
//! [`Codec`].

use std::fmt::Display;

use wasm_bindgen::prelude::*;

use crate::{check_size, encode_png, premultiply, resize, CodecError, Decoder, Pixels};

/// The loader refuses a module of another number.
const ABI_VERSION: u32 = 1;

/// `textLimits.fontBytes`: what a font file holds at most, packed or not.
const MAX_FONT_BYTES: usize = 16 * 1024 * 1024;

#[wasm_bindgen]
pub fn abi_version() -> u32 {
    ABI_VERSION
}

/// An error that names the step that failed, as the errors of the renderers do.
fn fail(stage: &str, detail: impl Display) -> JsValue {
    let error = js_sys::Error::new(&detail.to_string());
    let _ = js_sys::Reflect::set(&error, &"stage".into(), &stage.into());
    error.into()
}

fn undecoded(error: CodecError) -> JsValue {
    let stage = match error {
        CodecError::Size { .. } => "image-size",
        _ => "image-decode",
    };
    fail(stage, error)
}

/// `pixels` at the target size; a target of zero keeps the size.
fn sized(pixels: Pixels, width: u32, height: u32) -> Result<Pixels, JsValue> {
    if (width, height) == (0, 0) || (width, height) == (pixels.width, pixels.height) {
        return Ok(pixels);
    }
    check_size(width, height).map_err(undecoded)?;
    Ok(resize(&pixels, width, height))
}

/// The rows of a picture said to be `width` by `height`.
fn rows(width: u32, height: u32, pixels: &[u8]) -> Result<Pixels, JsValue> {
    check_size(width, height).map_err(undecoded)?;
    if pixels.len() != width as usize * height as usize * 4 {
        return Err(fail(
            "image-size",
            format!("{width}x{height} pixels are not {} bytes of RGBA", pixels.len()),
        ));
    }
    Ok(Pixels {
        width,
        height,
        data: pixels.to_vec(),
    })
}

/// sRGB RGBA rows as a view keeps them: premultiplied, at the target size unless it is zero,
/// filtered linearly. Rows with `straight` alpha are multiplied by it.
#[wasm_bindgen]
pub fn raster(
    width: u32,
    height: u32,
    pixels: &[u8],
    straight: bool,
    target_width: u32,
    target_height: u32,
) -> Result<Vec<u8>, JsValue> {
    let mut pixels = rows(width, height, pixels)?;
    if straight {
        premultiply(&mut pixels.data);
    }
    Ok(sized(pixels, target_width, target_height)?.data)
}

/// Premultiplied RGBA rows as a PNG.
#[wasm_bindgen]
pub fn png(width: u32, height: u32, pixels: &[u8]) -> Result<Vec<u8>, JsValue> {
    encode_png(&rows(width, height, pixels)?).map_err(undecoded)
}

/// A WOFF or WOFF2 font file as the TrueType or OpenType file packed in it.
#[wasm_bindgen]
pub fn unpack_font(bytes: &[u8]) -> Result<Vec<u8>, JsValue> {
    let unpack: fn(&[u8]) -> Result<Vec<u8>, wuff::WuffErr> = match bytes.get(..4) {
        Some(b"wOF2") => wuff::decompress_woff2,
        Some(b"wOFF") => wuff::decompress_woff1,
        _ => return Err(fail("text-font", "the bytes are not a packed font file")),
    };
    let too_large = || fail("text-font", "a packed font file unpacks to at most 16 MiB");
    let damaged = || fail("text-font", "the packed font file is damaged");
    // Both headers say how large the font is once unpacked. A file may lie: the result is
    // measured too.
    let said = bytes
        .get(16..20)
        .map(|size| u32::from_be_bytes([size[0], size[1], size[2], size[3]]) as usize)
        .ok_or_else(damaged)?;
    if said > MAX_FONT_BYTES {
        return Err(too_large());
    }
    let font = unpack(bytes).map_err(|_| damaged())?;
    if font.len() > MAX_FONT_BYTES {
        return Err(too_large());
    }
    Ok(font)
}

/// An encoded image whose frames a view asks for one at a time.
#[wasm_bindgen]
pub struct Codec {
    decoder: Decoder,
    /// How long the frame given last shows, in milliseconds.
    shown: f64,
}

/// Reads the header of an encoded image. Nothing is decoded until a frame is asked for.
#[wasm_bindgen]
pub fn open(bytes: &[u8]) -> Result<Codec, JsValue> {
    Ok(Codec {
        decoder: Decoder::open(bytes).map_err(undecoded)?,
        shown: 0.0,
    })
}

#[wasm_bindgen]
impl Codec {
    pub fn width(&self) -> u32 {
        self.decoder.width
    }

    pub fn height(&self) -> u32 {
        self.decoder.height
    }

    /// The media type of the encoded image, as a browser decoder names it.
    pub fn media_type(&self) -> String {
        self.decoder.media_type().into()
    }

    /// The file stores the picture turned or mirrored, and says how to stand it upright.
    pub fn oriented(&self) -> bool {
        self.decoder.oriented
    }

    /// How long frame `index` shows, in milliseconds, as the file says; zero for a still.
    pub fn duration(&self, index: u32) -> f64 {
        self.decoder
            .durations
            .get(index as usize)
            .copied()
            .unwrap_or(0.0)
    }

    pub fn frame_count(&self) -> u32 {
        self.decoder.frames
    }

    /// How often the animation plays again after its first run; -1 without end.
    pub fn repetition_count(&self) -> i32 {
        self.decoder.repetitions
    }

    /// Decodes the next frame: its premultiplied rows, resized to the target unless it is
    /// zero. After the last frame the first follows.
    pub fn next_frame(&mut self, target_width: u32, target_height: u32) -> Result<Vec<u8>, JsValue> {
        let (pixels, duration) = self.decoder.next_frame().map_err(undecoded)?;
        let pixels = sized(pixels, target_width, target_height)?;
        self.shown = duration;
        Ok(pixels.data)
    }

    /// How long the frame `next_frame` gave last shows, in milliseconds.
    pub fn shown(&self) -> f64 {
        self.shown
    }
}
