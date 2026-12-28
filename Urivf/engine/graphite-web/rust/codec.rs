// SPDX-License-Identifier: BSD-3-Clause
//! Image codecs of the view resource store: encoded bytes in, premultiplied sRGB RGBA rows out.
//!
//! The SDK decodes with the browser where the browser has a decoder for the input, and here
//! otherwise; a declared image asset always decodes here, because that call cannot wait. Skia's
//! codecs read PNG, JPEG, GIF, WebP, BMP and ICO, with the bounds the image service of core sets
//! (`imageLimits`). A picture comes out upright by its orientation and in sRGB by its profile,
//! as CanvasKit gives it.

use std::fmt;

use skia_safe::codec::codec_animation::DisposalMethod;
use skia_safe::codec::{self, codecs, pixmap_utils, Options};
use skia_safe::{
    images, png_encoder, AlphaType, Codec, ColorSpace, ColorType, Data, EncodedImageFormat,
    EncodedOrigin, FilterMode, ISize, Image, ImageInfo, MipmapMode, Pixmap, SamplingOptions,
};

/// `imageLimits.dimension`.
const MAX_DIMENSION: u32 = 8192;
/// `imageLimits.pixels`.
const MAX_PIXELS: u64 = 16 * 1024 * 1024;
/// `imageLimits.frames`.
const MAX_FRAMES: usize = 4096;
/// `imageLimits.encodedBytes`.
const MAX_ENCODED: usize = 16 * 1024 * 1024;
/// What a decoder may allocate besides its output.
const MAX_ALLOCATION: usize = 256 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub enum CodecError {
    /// The bytes start like no format this module reads.
    Format,
    Encoded(usize),
    Size {
        width: u32,
        height: u32,
    },
    Frames(usize),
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

fn failed(detail: impl Into<String>) -> CodecError {
    CodecError::Decode(detail.into())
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

fn info(width: u32, height: u32) -> ImageInfo {
    ImageInfo::new(
        ISize::new(width as i32, height as i32),
        ColorType::RGBA8888,
        AlphaType::Premul,
        ColorSpace::new_srgb(),
    )
}

/// The image of premultiplied sRGB RGBA rows, top row first. Nothing when their number does not
/// fit the size.
pub fn raster(width: u32, height: u32, rows: Vec<u8>) -> Option<Image> {
    let row = width as usize * 4;
    if rows.is_empty() || rows.len() != row * height as usize {
        return None;
    }
    images::raster_from_data(&info(width, height), Data::new_with_owner(rows), row)
}

/// Multiplies the color of each straight RGBA pixel by its alpha, rounding to nearest.
pub fn premultiply(rows: &mut [u8]) {
    for pixel in rows.chunks_exact_mut(4) {
        let alpha = u32::from(pixel[3]);
        if alpha == 255 {
            continue;
        }
        for channel in &mut pixel[..3] {
            *channel = ((u32::from(*channel) * alpha + 127) / 255) as u8;
        }
    }
}

/// The rows of an image `raster` made.
pub fn rows(image: &Image) -> Option<Vec<u8>> {
    image.peek_pixels()?.bytes().map(<[u8]>::to_vec)
}

/// An image `raster` made at another size, filtered linearly.
pub fn resize(image: &Image, width: u32, height: u32) -> Option<Image> {
    let mut data = vec![0; width as usize * height as usize * 4];
    let info = info(width, height);
    let mut target = Pixmap::new(&info, &mut data, info.min_row_bytes())?;
    let linear = SamplingOptions::new(FilterMode::Linear, MipmapMode::None);
    if !image.peek_pixels()?.scale_pixels(&mut target, linear) {
        return None;
    }
    raster(width, height, data)
}

/// An image `raster` made as a PNG.
pub fn encode_png(image: &Image) -> Result<Vec<u8>, CodecError> {
    png_encoder::encode_image(None, image, &png_encoder::Options::default())
        .map(|png| png.as_bytes().to_vec())
        .ok_or_else(|| failed("Skia encodes no PNG of it"))
}

fn decoders() -> [codecs::Decoder; 6] {
    [
        codec::png_decoder::decoder(),
        codec::jpeg_decoder::decoder(),
        codec::webp_decoder::decoder(),
        codec::gif_decoder::decoder(),
        codec::bmp_decoder::decoder(),
        codec::ico_decoder::decoder(),
    ]
}

fn turns(origin: EncodedOrigin) -> bool {
    matches!(
        origin,
        EncodedOrigin::LeftTop
            | EncodedOrigin::RightTop
            | EncodedOrigin::RightBottom
            | EncodedOrigin::LeftBottom
    )
}

struct Frame {
    /// How long it shows, in milliseconds, as the file says; zero for a still.
    duration: f64,
    /// The earliest frame it may be drawn over, unless it stands alone.
    needs: Option<usize>,
    /// What it draws is taken back before the frame after it.
    undone: bool,
}

/// An encoded image and the place a reader of its frames has reached.
pub struct Decoder {
    codec: Codec<'static>,
    origin: EncodedOrigin,
    pub width: u32,
    pub height: u32,
    frames: Vec<Frame>,
    /// How often the animation plays again after its first run; -1 without end.
    pub repetitions: i32,
    /// The frame drawn last, as the file stores it. Later frames change parts of it.
    canvas: Vec<u8>,
    drawn: Option<usize>,
    next: usize,
}

impl Decoder {
    /// Reads the header: nothing is decoded until a frame is asked for.
    pub fn open(bytes: &[u8]) -> Result<Self, CodecError> {
        if bytes.is_empty() || bytes.len() > MAX_ENCODED {
            return Err(CodecError::Encoded(bytes.len()));
        }
        let decoders = decoders();
        if !decoders.iter().any(|decoder| decoder.is_format(bytes)) {
            return Err(CodecError::Format);
        }
        let mut codec = Codec::from_data_with_decoders(Data::new_copy(bytes), &decoders)
            .ok_or_else(|| failed("Skia reads no header"))?;
        let size = codec.dimensions();
        let (mut width, mut height) = (size.width.max(0) as u32, size.height.max(0) as u32);
        check_size(width, height)?;
        let count = codec.get_frame_count();
        if count == 0 || count > MAX_FRAMES {
            return Err(CodecError::Frames(count));
        }
        let mut repetitions = 0;
        if count > 1 {
            repetitions = codec
                .get_repetition_count()
                .map_or(-1, |count| i32::try_from(count).unwrap_or(i32::MAX));
        }
        let frames = (0..count)
            .map(|frame| {
                let info = codec.get_frame_info(frame).filter(|_| count > 1);
                Frame {
                    duration: info.map_or(0.0, |info| info.duration.into()),
                    needs: info.and_then(|info| usize::try_from(info.required_frame).ok()),
                    undone: info.is_some_and(|info| {
                        info.disposal_method == DisposalMethod::RestorePrevious
                    }),
                }
            })
            .collect();
        let origin = codec.origin();
        if turns(origin) {
            (width, height) = (height, width);
        }
        Ok(Self {
            codec,
            origin,
            width,
            height,
            frames,
            repetitions,
            canvas: Vec::new(),
            drawn: None,
            next: 0,
        })
    }

    pub fn frame_count(&self) -> usize {
        self.frames.len()
    }

    /// How long a frame shows, in milliseconds; zero for a still or a frame that is not there.
    pub fn duration(&self, frame: usize) -> f64 {
        self.frames.get(frame).map_or(0.0, |frame| frame.duration)
    }

    /// The file stores the picture turned or mirrored, and says how to stand it upright.
    pub fn oriented(&self) -> bool {
        self.origin != EncodedOrigin::DEFAULT
    }

    /// The media type of the encoded image, as a browser decoder names it.
    pub fn media_type(&self) -> &'static str {
        match self.codec.encoded_format() {
            EncodedImageFormat::PNG => "image/png",
            EncodedImageFormat::JPEG => "image/jpeg",
            EncodedImageFormat::GIF => "image/gif",
            EncodedImageFormat::WEBP => "image/webp",
            EncodedImageFormat::BMP => "image/bmp",
            _ => "image/x-icon",
        }
    }

    /// The next frame at the image's own size, and how long it shows in milliseconds. After
    /// the last frame the first follows.
    pub fn next_frame(&mut self) -> Result<(Image, f64), CodecError> {
        let frame = self.next % self.frames.len();
        self.draw(frame)?;
        self.next = frame + 1;
        let rows = if self.frames.len() == 1 {
            // A still picture is seldom asked for twice.
            self.drawn = None;
            std::mem::take(&mut self.canvas)
        } else {
            self.canvas.clone()
        };
        let image = self
            .upright(rows)
            .ok_or_else(|| failed("Skia makes no image of it"))?;
        Ok((image, self.frames[frame].duration))
    }

    /// Decodes `frame`, over the frame drawn last where it builds on that one.
    fn draw(&mut self, frame: usize) -> Result<(), CodecError> {
        let size = self.codec.dimensions();
        let info = info(size.width as u32, size.height as u32);
        let row = info.min_row_bytes();
        let prior = self.drawn.filter(|&drawn| {
            drawn < frame
                && !self.frames[drawn].undone
                && self.frames[frame].needs.is_some_and(|needs| needs <= drawn)
        });
        self.canvas.resize(row * size.height as usize, 0);
        self.drawn = None;
        let options = Options {
            frame_index: frame,
            prior_frame: prior,
            max_decode_memory: Some(MAX_ALLOCATION),
            ..Options::default()
        };
        let result =
            self.codec
                .get_pixels_with_options(&info, &mut self.canvas, row, Some(&options));
        if result != codec::Result::Success {
            return Err(failed(codec::result_to_string(result)));
        }
        self.drawn = Some(frame);
        Ok(())
    }

    /// The image of rows as the file stores them, stood upright.
    fn upright(&self, mut stored: Vec<u8>) -> Option<Image> {
        if !self.oriented() {
            return raster(self.width, self.height, stored);
        }
        let size = self.codec.dimensions();
        let from = info(size.width as u32, size.height as u32);
        let to = info(self.width, self.height);
        let mut turned = vec![0; stored.len()];
        let source = Pixmap::new(&from, &mut stored, from.min_row_bytes())?;
        let mut target = Pixmap::new(&to, &mut turned, to.min_row_bytes())?;
        // SAFETY: the target borrows rows of this function's own, as many as its size needs.
        if !unsafe { pixmap_utils::orient(&mut target, &source, self.origin) } {
            return None;
        }
        raster(self.width, self.height, turned)
    }
}
