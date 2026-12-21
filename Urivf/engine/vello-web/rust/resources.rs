// SPDX-License-Identifier: BSD-3-Clause
//! The view resource store as the browser loader drives it.
//!
//! One store belongs to a view and outlives its surfaces. It decodes and keeps the view's
//! images and answers path queries; it never touches the GPU. A surface takes an image from the
//! store by identity and keeps only the texture.

use vello_gpu::kurbo::Point;
use wasm_bindgen::prelude::*;

use crate::codec::{self, CodecError, Decoder, Pixels};
use crate::store::{self, Store, StoreError};
use crate::web::fail;

fn undecoded(error: CodecError) -> JsValue {
    let stage = match error {
        CodecError::Size { .. } => "image-size",
        _ => "image-decode",
    };
    fail(stage, error)
}

fn unstored(error: StoreError) -> JsValue {
    let stage = match error {
        StoreError::Pixels { .. } => "image-size",
        _ => "image-budget",
    };
    fail(stage, error)
}

/// `pixels` at the target size; a target of zero keeps the size.
fn sized(pixels: Pixels, width: u32, height: u32) -> Result<Pixels, JsValue> {
    if (width, height) == (0, 0) || (width, height) == (pixels.width, pixels.height) {
        return Ok(pixels);
    }
    codec::check_size(width, height).map_err(undecoded)?;
    Ok(codec::resize(&pixels, width, height))
}

#[wasm_bindgen]
pub struct VelloResources {
    pub(crate) store: Store,
}

/// Opens the resource store of one view.
#[wasm_bindgen]
pub fn open_resources() -> VelloResources {
    VelloResources {
        store: Store::default(),
    }
}

#[wasm_bindgen]
impl VelloResources {
    /// Whether filling a path covers the point (`x`, `y`). `codes` holds the verb of each row
    /// a frame would carry for the path and zero for the corner row after `addRRect`; `values`
    /// six numbers a row.
    pub fn contains(
        &self,
        codes: &[u8],
        values: &[f64],
        even_odd: bool,
        x: f64,
        y: f64,
    ) -> Result<bool, JsValue> {
        let rows = store::path_rows(codes, values)
            .ok_or_else(|| fail("path-invalid", "the path rows are not those of a frame"))?;
        if !(x.is_finite() && y.is_finite()) {
            return Err(fail("path-invalid", "a path query point must be finite"));
        }
        Ok(store::contains(&rows, even_odd, Point::new(x, y)))
    }

    /// Keeps sRGB RGBA rows as image `id`. Rows with `straight` alpha are multiplied by it. A
    /// target size other than zero resizes the picture, filtered linearly.
    #[allow(clippy::too_many_arguments)]
    pub fn add_image(
        &mut self,
        id: u32,
        width: u32,
        height: u32,
        pixels: &[u8],
        straight: bool,
        target_width: u32,
        target_height: u32,
    ) -> Result<(), JsValue> {
        codec::check_size(width, height).map_err(undecoded)?;
        if pixels.len() != width as usize * height as usize * 4 {
            return Err(unstored(StoreError::Pixels {
                width,
                height,
                bytes: pixels.len(),
            }));
        }
        let mut data = pixels.to_vec();
        if straight {
            codec::premultiply(&mut data);
        }
        let pixels = Pixels {
            width,
            height,
            data,
        };
        let pixels = sized(pixels, target_width, target_height)?;
        self.store.insert(id, pixels).map_err(unstored)
    }

    /// Decodes an encoded image at its own size and keeps it as image `id`: the picture of a
    /// still image, or the first frame of an animation. Returns `[width, height]`.
    pub fn decode_image(&mut self, id: u32, bytes: &[u8]) -> Result<Vec<u32>, JsValue> {
        let (pixels, _) = Decoder::open(bytes)
            .and_then(|mut decoder| decoder.next_frame())
            .map_err(undecoded)?;
        let size = vec![pixels.width, pixels.height];
        self.store.insert(id, pixels).map_err(unstored)?;
        Ok(size)
    }

    /// Premultiplied RGBA rows of image `id`, top row first.
    pub fn image_pixels(&self, id: u32) -> Result<Vec<u8>, JsValue> {
        self.held(id).map(|pixels| pixels.data.clone())
    }

    /// Image `id` as a PNG.
    pub fn image_png(&self, id: u32) -> Result<Vec<u8>, JsValue> {
        codec::encode_png(self.held(id)?).map_err(undecoded)
    }

    pub fn release_image(&mut self, id: u32) -> bool {
        self.store.remove(id)
    }

    /// `[images, their bytes]`.
    pub fn stats(&self) -> Vec<f64> {
        vec![self.store.len() as f64, self.store.bytes() as f64]
    }
}

impl VelloResources {
    pub(crate) fn held(&self, id: u32) -> Result<&Pixels, JsValue> {
        self.store
            .get(id)
            .ok_or_else(|| fail("image-size", format!("the view holds no image {id}")))
    }
}

/// Premultiplied RGBA rows as a PNG, for pixels read back from a surface.
#[wasm_bindgen]
pub fn encode_png(width: u32, height: u32, pixels: &[u8]) -> Result<Vec<u8>, JsValue> {
    codec::check_size(width, height).map_err(undecoded)?;
    if pixels.len() != width as usize * height as usize * 4 {
        return Err(unstored(StoreError::Pixels {
            width,
            height,
            bytes: pixels.len(),
        }));
    }
    codec::encode_png(&Pixels {
        width,
        height,
        data: pixels.to_vec(),
    })
    .map_err(undecoded)
}

/// An encoded image whose frames a view asks for one at a time.
#[wasm_bindgen]
pub struct VelloCodec {
    decoder: Decoder,
}

/// Reads the header of an encoded image. Nothing is decoded until a frame is asked for.
#[wasm_bindgen]
pub fn open_codec(bytes: &[u8]) -> Result<VelloCodec, JsValue> {
    Ok(VelloCodec {
        decoder: Decoder::open(bytes).map_err(undecoded)?,
    })
}

#[wasm_bindgen]
impl VelloCodec {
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

    /// Decodes the next frame into image `id` of `resources`, resized to the target unless it
    /// is zero. Returns how long the frame shows, in milliseconds. After the last frame the
    /// first follows.
    pub fn next_frame(
        &mut self,
        resources: &mut VelloResources,
        id: u32,
        target_width: u32,
        target_height: u32,
    ) -> Result<f64, JsValue> {
        let (pixels, duration) = self.decoder.next_frame().map_err(undecoded)?;
        let pixels = sized(pixels, target_width, target_height)?;
        resources.store.insert(id, pixels).map_err(unstored)?;
        Ok(duration)
    }
}
