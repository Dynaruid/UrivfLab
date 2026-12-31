// SPDX-License-Identifier: BSD-3-Clause
//! Image codecs of the view resource store: encoded bytes in, premultiplied sRGB RGBA rows out.
//!
//! Both renderers built here decode with this code. The palettev renderer links it into its
//! module; the Graphite renderer loads it as the module `web.rs` is the entry of.
//!
//! The SDK decodes with the browser where the browser has a decoder for the input, and here
//! otherwise; a declared image asset always decodes here, because that call cannot wait. PNG,
//! JPEG, GIF, WebP, BMP and ICO are read, with the bounds the image service of core sets
//! (`imageLimits`). A picture comes out upright by its EXIF orientation and in sRGB by its ICC
//! profile, as CanvasKit gave it.

use std::fmt;
use std::io::Cursor;
use std::rc::Rc;

use image::metadata::Orientation;
use image::{AnimationDecoder, DynamicImage, ImageDecoder, ImageEncoder, ImageFormat, ImageReader};

#[cfg(feature = "module")]
mod web;

/// `imageLimits.dimension`.
pub const MAX_DIMENSION: u32 = 8192;
/// `imageLimits.pixels`.
pub const MAX_PIXELS: u64 = 16 * 1024 * 1024;
/// `imageLimits.frames`.
pub const MAX_FRAMES: u32 = 4096;
/// `imageLimits.encodedBytes`.
pub const MAX_ENCODED: usize = 16 * 1024 * 1024;
/// What a decoder may allocate besides its output.
const MAX_ALLOCATION: u64 = 256 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub enum CodecError {
    /// The bytes start like no format this module reads.
    Format,
    Encoded(usize),
    Size { width: u32, height: u32 },
    Frames(u32),
    Decode(String),
}

impl fmt::Display for CodecError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Format => write!(f, "the bytes are not a PNG, JPEG, GIF, WebP, BMP or ICO image"),
            Self::Encoded(bytes) => {
                write!(f, "an encoded image of {bytes} bytes is outside 1..={MAX_ENCODED}")
            }
            Self::Size { width, height } => write!(
                f,
                "a {width}x{height} image is outside {MAX_DIMENSION} pixels a side and {MAX_PIXELS} pixels"
            ),
            Self::Frames(frames) => {
                write!(f, "an animation of {frames} frames is outside 1..={MAX_FRAMES}")
            }
            Self::Decode(detail) => write!(f, "the image does not decode: {detail}"),
        }
    }
}

fn failed(error: image::ImageError) -> CodecError {
    CodecError::Decode(error.to_string())
}

/// Premultiplied sRGB RGBA rows, top row first.
#[derive(Debug, Clone, PartialEq)]
pub struct Pixels {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

pub fn check_size(width: u32, height: u32) -> Result<(), CodecError> {
    if width == 0
        || height == 0
        || width > MAX_DIMENSION
        || height > MAX_DIMENSION
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err(CodecError::Size { width, height });
    }
    Ok(())
}

/// The format the first bytes name.
pub fn format(bytes: &[u8]) -> Option<ImageFormat> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some(ImageFormat::Png),
        [0xff, 0xd8, 0xff, ..] => Some(ImageFormat::Jpeg),
        [b'G', b'I', b'F', b'8', ..] => Some(ImageFormat::Gif),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some(ImageFormat::WebP),
        [b'B', b'M', ..] => Some(ImageFormat::Bmp),
        [0, 0, 1, 0, ..] => Some(ImageFormat::Ico),
        _ => None,
    }
}

/// Multiplies the color of each straight RGBA pixel by its alpha, rounding to nearest.
pub fn premultiply(pixels: &mut [u8]) {
    for pixel in pixels.chunks_exact_mut(4) {
        let alpha = u32::from(pixel[3]);
        if alpha == 255 {
            continue;
        }
        for channel in &mut pixel[..3] {
            *channel = ((u32::from(*channel) * alpha + 127) / 255) as u8;
        }
    }
}

/// Divides the color of each premultiplied RGBA pixel by its alpha.
pub fn unpremultiply(pixels: &mut [u8]) {
    for pixel in pixels.chunks_exact_mut(4) {
        let alpha = u32::from(pixel[3]);
        if alpha == 255 {
            continue;
        }
        for channel in &mut pixel[..3] {
            *channel = if alpha == 0 {
                0
            } else {
                ((u32::from(*channel) * 255 + alpha / 2) / alpha).min(255) as u8
            };
        }
    }
}

/// Where each output column or row samples its input: the two input indices and the weight of
/// the second. Sample points are pixel centers and the edge pixels repeat, as a linear filter
/// without mipmaps samples.
fn taps(from: u32, to: u32) -> Vec<(usize, usize, f32)> {
    let step = f64::from(from) / f64::from(to);
    let last = f64::from(from - 1);
    (0..to)
        .map(|index| {
            let at = ((f64::from(index) + 0.5) * step - 0.5).clamp(0.0, last);
            let first = at.floor();
            (
                first as usize,
                (first + 1.0).min(last) as usize,
                (at - first) as f32,
            )
        })
        .collect()
}

/// `pixels` at another size, filtered linearly. Premultiplied pixels stay premultiplied.
pub fn resize(pixels: &Pixels, width: u32, height: u32) -> Pixels {
    if (pixels.width, pixels.height) == (width, height) {
        return pixels.clone();
    }
    let columns = taps(pixels.width, width);
    let rows = taps(pixels.height, height);
    let stride = pixels.width as usize * 4;
    let mut data = Vec::with_capacity(width as usize * height as usize * 4);
    for &(top, bottom, down) in &rows {
        let upper = &pixels.data[top * stride..(top + 1) * stride];
        let lower = &pixels.data[bottom * stride..(bottom + 1) * stride];
        for &(left, right, across) in &columns {
            for channel in 0..4 {
                let mix = |row: &[u8]| {
                    let a = f32::from(row[left * 4 + channel]);
                    let b = f32::from(row[right * 4 + channel]);
                    a + (b - a) * across
                };
                let (a, b) = (mix(upper), mix(lower));
                data.push((a + (b - a) * down + 0.5) as u8);
            }
        }
    }
    Pixels {
        width,
        height,
        data,
    }
}

/// Premultiplied RGBA rows as a PNG.
pub fn encode_png(pixels: &Pixels) -> Result<Vec<u8>, CodecError> {
    let mut straight = pixels.data.clone();
    unpremultiply(&mut straight);
    let mut png = Vec::new();
    image::codecs::png::PngEncoder::new(&mut png)
        .write_image(
            &straight,
            pixels.width,
            pixels.height,
            image::ExtendedColorType::Rgba8,
        )
        .map_err(failed)?;
    Ok(png)
}

fn limits() -> image::Limits {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_DIMENSION);
    limits.max_image_height = Some(MAX_DIMENSION);
    limits.max_alloc = Some(MAX_ALLOCATION);
    limits
}

fn turns(orientation: Orientation) -> bool {
    matches!(
        orientation,
        Orientation::Rotate90
            | Orientation::Rotate270
            | Orientation::Rotate90FlipH
            | Orientation::Rotate270FlipH
    )
}

/// Converts straight RGBA pixels from the color space of an embedded RGB profile to sRGB. A
/// profile that does not parse, or of another kind of color, leaves the pixels as they are.
fn to_srgb(icc: &[u8], pixels: &mut [u8]) {
    let Ok(source) = moxcms::ColorProfile::new_from_slice(icc) else {
        return;
    };
    if source.color_space != moxcms::DataColorSpace::Rgb {
        return;
    }
    let Ok(transform) = source.create_transform_8bit(
        moxcms::Layout::Rgba,
        &moxcms::ColorProfile::new_srgb(),
        moxcms::Layout::Rgba,
        moxcms::TransformOptions::default(),
    ) else {
        return;
    };
    let mut converted = vec![0; pixels.len()];
    if transform.transform(pixels, &mut converted).is_ok() {
        pixels.copy_from_slice(&converted);
    }
}

type Bytes = Rc<[u8]>;

/// The picture of a still image, or the first frame of an animation.
fn still(bytes: &Bytes, format: ImageFormat) -> Result<Pixels, CodecError> {
    let mut reader = ImageReader::with_format(Cursor::new(bytes.clone()), format);
    reader.limits(limits());
    let mut decoder = reader.into_decoder().map_err(failed)?;
    let (width, height) = decoder.dimensions();
    check_size(width, height)?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let icc = decoder.icc_profile().ok().flatten();
    let mut image = DynamicImage::from_decoder(decoder).map_err(failed)?;
    image.apply_orientation(orientation);
    let rgba = image.into_rgba8();
    let (width, height) = rgba.dimensions();
    let mut data = rgba.into_raw();
    if let Some(icc) = icc {
        to_srgb(&icc, &mut data);
    }
    premultiply(&mut data);
    Ok(Pixels {
        width,
        height,
        data,
    })
}

/// Size, as the picture stands upright, and whether the file asks for it to be turned or
/// mirrored to stand so.
fn size(bytes: &Bytes, format: ImageFormat) -> Result<(u32, u32, bool), CodecError> {
    let mut reader = ImageReader::with_format(Cursor::new(bytes.clone()), format);
    reader.limits(limits());
    let mut decoder = reader.into_decoder().map_err(failed)?;
    let (width, height) = decoder.dimensions();
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let oriented = orientation != Orientation::NoTransforms;
    Ok(if turns(orientation) {
        (height, width, oriented)
    } else {
        (width, height, oriented)
    })
}

fn skip_sub_blocks(bytes: &[u8], mut at: usize) -> Option<usize> {
    loop {
        let length = usize::from(*bytes.get(at)?);
        at += 1 + length;
        if length == 0 {
            return Some(at);
        }
    }
}

/// Repetitions of a GIF and how long each of its frames shows in milliseconds, read from its
/// blocks without decoding a pixel. A file cut short counts the frames it holds whole.
/// Repetitions follow Skia: none without a loop extension, -1 for a loop count of zero.
fn gif_animation(bytes: &[u8]) -> (Vec<f64>, i32) {
    let (mut frames, mut repetitions) = (Vec::new(), 0);
    let mut delay = 0.0;
    let mut scan = || -> Option<()> {
        let table = |flags: u8| if flags & 0x80 != 0 { 3usize << ((flags & 7) + 1) } else { 0 };
        let mut at = 13 + table(*bytes.get(10)?);
        loop {
            match *bytes.get(at)? {
                0x21 => {
                    let label = *bytes.get(at + 1)?;
                    at += 2;
                    if label == 0xf9 {
                        // A graphic control extension times the frame that follows it.
                        if let Some(&[4, _, low, high]) = bytes.get(at..at + 4) {
                            delay = f64::from(u16::from_le_bytes([low, high])) * 10.0;
                        }
                    }
                    if label == 0xff {
                        let name = bytes.get(at + 1..at + 12)?;
                        let looping = *bytes.get(at)? == 11
                            && (name == b"NETSCAPE2.0" || name == b"ANIMEXTS1.0");
                        if looping {
                            if let Some(&[3, 1, low, high]) = bytes.get(at + 12..at + 16) {
                                let count = i32::from(u16::from_le_bytes([low, high]));
                                repetitions = if count == 0 { -1 } else { count };
                            }
                        }
                    }
                    at = skip_sub_blocks(bytes, at)?;
                }
                0x2c => {
                    at += 10 + table(*bytes.get(at + 9)?);
                    at = skip_sub_blocks(bytes, at + 1)?;
                    frames.push(delay);
                    delay = 0.0;
                }
                _ => return None,
            }
        }
    };
    scan();
    (frames, repetitions)
}

/// Repetitions of a WebP and how long each of its frames shows in milliseconds, read from its
/// chunks. Repetitions follow Skia: the loop count less one, and -1 for a loop count of zero.
fn webp_animation(bytes: &[u8]) -> (Vec<f64>, i32) {
    let (mut frames, mut loops, mut animated) = (Vec::new(), 0i32, false);
    let mut at = 12;
    while let Some(head) = bytes.get(at..at + 8) {
        let length = u32::from_le_bytes([head[4], head[5], head[6], head[7]]) as usize;
        let payload = bytes.get(at + 8..).unwrap_or(&[]);
        match &head[..4] {
            b"VP8X" => animated = payload.first().is_some_and(|flags| flags & 2 != 0),
            b"ANIM" => {
                if let Some(&[low, high]) = payload.get(4..6) {
                    loops = i32::from(u16::from_le_bytes([low, high]));
                }
            }
            b"ANMF" => frames.push(match payload.get(12..15) {
                Some(&[low, middle, high]) => f64::from(u32::from_le_bytes([low, middle, high, 0])),
                _ => 0.0,
            }),
            _ => {}
        }
        at += 8 + length + (length & 1);
    }
    if !animated || frames.len() <= 1 {
        return (vec![0.0], 0);
    }
    (frames, if loops == 0 { -1 } else { loops - 1 })
}

fn animation(bytes: &Bytes, format: ImageFormat) -> Result<image::Frames<'static>, CodecError> {
    let cursor = Cursor::new(bytes.clone());
    match format {
        ImageFormat::Gif => {
            let mut decoder = image::codecs::gif::GifDecoder::new(cursor).map_err(failed)?;
            decoder.set_limits(limits()).map_err(failed)?;
            Ok(decoder.into_frames())
        }
        ImageFormat::WebP => {
            let mut decoder = image::codecs::webp::WebPDecoder::new(cursor).map_err(failed)?;
            decoder.set_limits(limits()).map_err(failed)?;
            Ok(decoder.into_frames())
        }
        _ => Err(CodecError::Format),
    }
}

/// An encoded image and the place a reader of its frames has reached.
pub struct Decoder {
    bytes: Bytes,
    format: ImageFormat,
    pub width: u32,
    pub height: u32,
    /// The file stores the picture turned or mirrored, and says how to stand it upright.
    pub oriented: bool,
    pub frames: u32,
    /// How long each frame of an animation shows, in milliseconds, as the file says.
    pub durations: Vec<f64>,
    /// How often the animation plays again after its first run; -1 without end.
    pub repetitions: i32,
    animation: Option<image::Frames<'static>>,
    /// Frames of the current run already given.
    given: u32,
}

impl Decoder {
    /// Reads the header: nothing is decoded until a frame is asked for.
    pub fn open(bytes: &[u8]) -> Result<Self, CodecError> {
        if bytes.is_empty() || bytes.len() > MAX_ENCODED {
            return Err(CodecError::Encoded(bytes.len()));
        }
        let format = format(bytes).ok_or(CodecError::Format)?;
        let (durations, repetitions) = match format {
            ImageFormat::Gif => gif_animation(bytes),
            ImageFormat::WebP => webp_animation(bytes),
            _ => (vec![0.0], 0),
        };
        let frames = u32::try_from(durations.len()).unwrap_or(u32::MAX);
        if frames == 0 || frames > MAX_FRAMES {
            return Err(CodecError::Frames(frames));
        }
        let bytes: Bytes = bytes.into();
        let (width, height, oriented) = size(&bytes, format)?;
        check_size(width, height)?;
        Ok(Self {
            bytes,
            format,
            width,
            height,
            oriented,
            frames,
            durations: if frames == 1 { vec![0.0] } else { durations },
            repetitions: if frames == 1 { 0 } else { repetitions },
            animation: None,
            given: 0,
        })
    }

    /// The media type of the encoded image.
    pub fn media_type(&self) -> &'static str {
        self.format.to_mime_type()
    }

    /// The next frame at the image's own size, and how long it shows in milliseconds. After
    /// the last frame the first follows.
    pub fn next_frame(&mut self) -> Result<(Pixels, f64), CodecError> {
        if self.frames == 1 {
            return Ok((still(&self.bytes, self.format)?, 0.0));
        }
        if self.animation.is_none() || self.given == self.frames {
            self.animation = Some(animation(&self.bytes, self.format)?);
            self.given = 0;
        }
        let frame = match self.animation.as_mut().and_then(Iterator::next) {
            Some(Ok(frame)) => frame,
            Some(Err(error)) => {
                self.animation = None;
                return Err(failed(error));
            }
            None => {
                self.animation = None;
                return Err(CodecError::Decode(format!(
                    "the animation ends after {} of {} frames",
                    self.given, self.frames
                )));
            }
        };
        self.given += 1;
        let (numerator, denominator) = frame.delay().numer_denom_ms();
        let duration = if denominator == 0 {
            0.0
        } else {
            f64::from(numerator) / f64::from(denominator)
        };
        let buffer = frame.into_buffer();
        let (width, height) = buffer.dimensions();
        if (width, height) != (self.width, self.height) {
            return Err(CodecError::Decode(format!(
                "a {width}x{height} frame in a {}x{} animation",
                self.width, self.height
            )));
        }
        let mut data = buffer.into_raw();
        premultiply(&mut data);
        Ok((
            Pixels {
                width,
                height,
                data,
            },
            duration,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    macro_rules! fixture {
        ($name:literal) => {
            include_bytes!(concat!("../../../tests/images/", $name)).as_slice()
        };
    }

    fn pixel(pixels: &Pixels, x: u32, y: u32) -> [u8; 4] {
        let at = ((y * pixels.width + x) * 4) as usize;
        pixels.data[at..at + 4].try_into().unwrap()
    }

    fn near(actual: [u8; 4], expected: [u8; 4], tolerance: u8) {
        for channel in 0..4 {
            assert!(
                actual[channel].abs_diff(expected[channel]) <= tolerance,
                "{actual:?} is not within {tolerance} of {expected:?}"
            );
        }
    }

    /// The four quarters of `quad.*`: red, green, blue, and white at half alpha or opaque.
    fn quarters(pixels: &Pixels, last: [u8; 4], tolerance: u8) {
        assert_eq!((pixels.width, pixels.height), (8, 6));
        near(pixel(pixels, 1, 1), [255, 0, 0, 255], tolerance);
        near(pixel(pixels, 6, 1), [0, 255, 0, 255], tolerance);
        near(pixel(pixels, 1, 4), [0, 0, 255, 255], tolerance);
        near(pixel(pixels, 6, 4), last, tolerance);
    }

    #[test]
    fn still_images_decode_to_premultiplied_rows() {
        for (bytes, last, tolerance) in [
            (fixture!("quad.png"), [128, 128, 128, 128], 0),
            (fixture!("quad.webp"), [128, 128, 128, 128], 0),
            (fixture!("quad.jpg"), [255, 255, 255, 255], 6),
        ] {
            let mut decoder = Decoder::open(bytes).unwrap();
            assert_eq!((decoder.width, decoder.height), (8, 6));
            assert_eq!((decoder.frames, decoder.repetitions), (1, 0));
            let (pixels, duration) = decoder.next_frame().unwrap();
            assert_eq!(duration, 0.0);
            quarters(&pixels, last, tolerance);
            // A still codec gives its picture as often as it is asked.
            assert_eq!(decoder.next_frame().unwrap().0, pixels);
        }
    }

    #[test]
    fn an_exif_orientation_turns_the_picture() {
        let mut decoder = Decoder::open(fixture!("turned.jpg")).unwrap();
        assert_eq!((decoder.width, decoder.height), (6, 8));
        assert!(decoder.oriented);
        assert_eq!(decoder.media_type(), "image/jpeg");
        assert!(!Decoder::open(fixture!("quad.jpg")).unwrap().oriented);
        let (pixels, _) = decoder.next_frame().unwrap();
        assert_eq!((pixels.width, pixels.height), (6, 8));
        // Orientation 6 shows the stored rows turned a quarter clockwise: the stored top-left
        // red quarter stands top-right.
        near(pixel(&pixels, 4, 1), [255, 0, 0, 255], 6);
        near(pixel(&pixels, 4, 6), [0, 255, 0, 255], 6);
        near(pixel(&pixels, 1, 1), [0, 0, 255, 255], 6);
    }

    #[test]
    fn animations_give_frames_durations_and_repetitions_and_start_over() {
        for (bytes, repetitions) in [
            (fixture!("frames.gif"), 2),
            (fixture!("once.gif"), 0),
            (fixture!("frames.webp"), 2),
        ] {
            let mut decoder = Decoder::open(bytes).unwrap();
            assert_eq!((decoder.width, decoder.height), (8, 6));
            assert_eq!((decoder.frames, decoder.repetitions), (3, repetitions));
            // The header alone tells the durations a decoded frame carries.
            assert_eq!(decoder.durations, [100.0, 200.0, 300.0]);
            for _run in 0..2 {
                for (color, duration) in [
                    ([255, 0, 0, 255], 100.0),
                    ([0, 255, 0, 255], 200.0),
                    ([0, 0, 255, 255], 300.0),
                ] {
                    let (pixels, shown) = decoder.next_frame().unwrap();
                    assert_eq!(shown, duration);
                    assert_eq!(pixel(&pixels, 3, 3), color);
                }
            }
        }
    }

    #[test]
    fn damaged_and_unknown_input_is_refused_by_name() {
        assert_eq!(Decoder::open(&[]).err(), Some(CodecError::Encoded(0)));
        assert_eq!(Decoder::open(b"not an image").err(), Some(CodecError::Format));
        let mut cut = Decoder::open(fixture!("cut.png")).unwrap();
        assert!(matches!(cut.next_frame(), Err(CodecError::Decode(_))));
        // A header alone names a size the decoder refuses before it allocates.
        let mut huge = fixture!("quad.png").to_vec();
        huge[16..20].copy_from_slice(&9000u32.to_be_bytes());
        assert!(matches!(
            Decoder::open(&huge),
            Err(CodecError::Size { .. } | CodecError::Decode(_))
        ));
        let gif = fixture!("frames.gif");
        let mut short = Decoder::open(&gif[..gif.len() / 2]).unwrap();
        assert!(short.frames < 3);
        assert_eq!(gif_animation(&gif[..12]), (Vec::new(), 0));
        assert_eq!(Decoder::open(&gif[..12]).err(), Some(CodecError::Frames(0)));
        let _ = short.next_frame();
    }

    #[test]
    fn resizing_filters_linearly_and_keeps_edges() {
        let source = Pixels {
            width: 2,
            height: 1,
            data: vec![0, 0, 0, 255, 200, 100, 50, 255],
        };
        let wide = resize(&source, 4, 1);
        assert_eq!(wide.data[..4], [0, 0, 0, 255]);
        assert_eq!(wide.data[4..8], [50, 25, 13, 255]);
        assert_eq!(wide.data[8..12], [150, 75, 38, 255]);
        assert_eq!(wide.data[12..], [200, 100, 50, 255]);
        let one = resize(&source, 1, 1);
        assert_eq!(one.data, [100, 50, 25, 255]);
        assert_eq!(resize(&source, 2, 1), source);
    }

    #[test]
    fn alpha_multiplies_in_and_out_and_png_round_trips() {
        let mut pixels = vec![255, 128, 0, 128, 9, 9, 9, 0, 1, 2, 3, 255];
        premultiply(&mut pixels);
        assert_eq!(pixels, [128, 64, 0, 128, 0, 0, 0, 0, 1, 2, 3, 255]);
        let held = Pixels {
            width: 3,
            height: 1,
            data: pixels,
        };
        let png = encode_png(&held).unwrap();
        let (decoded, _) = Decoder::open(&png).unwrap().next_frame().unwrap();
        assert_eq!(decoded, held);
        let mut straight = held.data.clone();
        unpremultiply(&mut straight);
        assert_eq!(straight, [255, 128, 0, 128, 0, 0, 0, 0, 1, 2, 3, 255]);
    }
}
