// SPDX-License-Identifier: BSD-3-Clause
//! The view resource store as the browser loader drives it.
//!
//! One store belongs to a view and outlives its surfaces. It decodes and keeps the view's
//! images, holds its fonts, lays its paragraphs out and answers path and text queries; it
//! never touches the GPU. A surface takes an image from the store by identity and keeps only
//! the texture, and shares a paragraph with the store without copying it.

use std::rc::Rc;

use kurbo::Point;
use wasm_bindgen::prelude::*;

use crate::codec::{self, CodecError, Decoder, Pixels};
use crate::store::{self, Store, StoreError};
use crate::text::{Boxed, Paragraph, Spec, Text, TextError};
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

fn untexted(error: TextError) -> JsValue {
    fail(error.stage(), &error)
}

fn boxed(values: &mut Vec<f64>, boxed: &Boxed) {
    values.extend([
        f64::from(boxed.x),
        f64::from(boxed.y),
        f64::from(boxed.width),
        f64::from(boxed.height),
        f64::from(u8::from(boxed.rtl)),
    ]);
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
pub struct PalettevResources {
    pub(crate) store: Store,
    text: Text,
}

/// Opens the resource store of one view.
#[wasm_bindgen]
pub fn open_resources() -> PalettevResources {
    PalettevResources {
        store: Store::default(),
        text: Text::default(),
    }
}

#[wasm_bindgen]
impl PalettevResources {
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

    /// Keeps a font file as font `id`. Returns the family its faces are laid out as: `family`,
    /// or the name the file gives.
    pub fn add_font(
        &mut self,
        id: u32,
        bytes: &[u8],
        family: Option<String>,
    ) -> Result<String, JsValue> {
        self.text.add_font(id, bytes, family.as_deref()).map_err(untexted)
    }

    /// Lets go of a font. Texts shaped with it, and frames that draw them, keep its bytes.
    pub fn release_font(&mut self, id: u32) -> bool {
        self.text.remove_font(id)
    }

    /// Opens font set `id`: the fonts one catalog of the view names, in its order.
    pub fn open_font_set(&mut self, id: u32, fonts: &[u32]) -> Result<(), JsValue> {
        self.text.open_set(id, fonts).map_err(untexted)
    }

    pub fn close_font_set(&mut self, id: u32) -> bool {
        self.text.close_set(id)
    }

    /// Shapes a text with the fonts of set `fonts` and keeps it as shaped text `id`.
    /// `strings` are joined by NUL; `numbers` hold the header, styles, runs, placeholders and
    /// lists the SDK writes (`palettev/text-spec.ts`). Returns the code points no font draws.
    pub fn shape_text(
        &mut self,
        id: u32,
        fonts: u32,
        text: &str,
        strings: &str,
        numbers: &[f64],
    ) -> Result<Vec<u32>, JsValue> {
        let spec = Spec::parse(text, strings, numbers).map_err(untexted)?;
        self.text.shape(id, fonts, spec).map(<[u32]>::to_vec).map_err(untexted)
    }

    pub fn release_shaped(&mut self, id: u32) -> bool {
        self.text.release_shaped(id)
    }

    /// Breaks shaped text `shaped` into lines `width` wide and keeps the result as paragraph
    /// `id`. Returns `[height, alphabetic baseline, ideographic baseline, minimum intrinsic
    /// width, maximum intrinsic width, longest line, overflow, unresolved code points, lines,
    /// placeholders]`, then for each line `[start, end, baseline, ascent, descent, height,
    /// left, width, hard break]` and for each placeholder `[x, y, width, height,
    /// right-to-left]`. Offsets are UTF-16.
    pub fn layout_paragraph(&mut self, id: u32, shaped: u32, width: f64) -> Result<Vec<f64>, JsValue> {
        let paragraph = self.text.arrange(id, shaped, width as f32).map_err(untexted)?;
        let mut values = vec![
            f64::from(paragraph.height),
            f64::from(paragraph.alphabetic),
            f64::from(paragraph.ideographic),
            f64::from(paragraph.min_width),
            f64::from(paragraph.max_width),
            f64::from(paragraph.longest),
            f64::from(u8::from(paragraph.overflow)),
            f64::from(paragraph.unresolved),
            paragraph.lines.len() as f64,
            paragraph.boxes.len() as f64,
        ];
        for (index, line) in paragraph.lines.iter().enumerate() {
            let (start, end) = paragraph.reported(index);
            values.extend([
                f64::from(start),
                f64::from(end),
                f64::from(line.reported_baseline()),
                f64::from(line.ascent),
                f64::from(line.descent),
                f64::from(line.height()),
                f64::from(line.left),
                f64::from(line.width),
                f64::from(u8::from(line.hard_break)),
            ]);
        }
        for placed in &paragraph.boxes {
            boxed(&mut values, placed);
        }
        Ok(values)
    }

    /// Lets go of a paragraph. Surfaces that hold it, and frames that draw it, keep it.
    pub fn release_paragraph(&mut self, id: u32) -> bool {
        self.text.release_paragraph(id)
    }

    /// The boxes over UTF-16 range `start..end`, each `[x, y, width, height, right-to-left]`.
    /// `height`: 0 the text's own box, 5 the strut, anything else the line. `widest` stretches
    /// the outer boxes of a line to the paragraph's edges.
    pub fn paragraph_boxes(
        &self,
        id: u32,
        start: u32,
        end: u32,
        height: u8,
        widest: bool,
    ) -> Result<Vec<f64>, JsValue> {
        let paragraph = self.text.paragraph(id).map_err(untexted)?;
        let mut values = Vec::new();
        for found in paragraph.boxes_for(start, end, height, widest) {
            boxed(&mut values, &found);
        }
        Ok(values)
    }

    /// The text position nearest a point, as `[offset, upstream]`, then the grapheme there as
    /// `paragraph_grapheme` gives it, if there is one.
    pub fn paragraph_position(&self, id: u32, x: f64, y: f64) -> Result<Vec<f64>, JsValue> {
        let paragraph = self.text.paragraph(id).map_err(untexted)?;
        let position = paragraph.position_at(x as f32, y as f32);
        let mut values = vec![f64::from(position.offset), f64::from(u8::from(position.upstream))];
        if let Some(grapheme) = paragraph.grapheme_near(x as f32, y as f32) {
            values.extend([f64::from(grapheme.start), f64::from(grapheme.end)]);
            boxed(&mut values, &grapheme.bounds);
        }
        Ok(values)
    }

    /// The grapheme at UTF-16 offset `offset` as `[start, end, x, y, width, height,
    /// right-to-left]`, or nothing when no line shows it.
    pub fn paragraph_grapheme(&self, id: u32, offset: u32) -> Result<Vec<f64>, JsValue> {
        let paragraph = self.text.paragraph(id).map_err(untexted)?;
        let mut values = Vec::new();
        if let Some(grapheme) = paragraph.grapheme_at(offset) {
            values.extend([f64::from(grapheme.start), f64::from(grapheme.end)]);
            boxed(&mut values, &grapheme.bounds);
        }
        Ok(values)
    }

    /// The word around UTF-16 offset `offset`, as `[start, end]`.
    pub fn paragraph_word(&self, id: u32, offset: u32) -> Result<Vec<u32>, JsValue> {
        let paragraph = self.text.paragraph(id).map_err(untexted)?;
        let (start, end) = paragraph.word_at(offset);
        Ok(vec![start, end])
    }

    /// The line that holds UTF-16 offset `offset`, or -1.
    pub fn paragraph_line(&self, id: u32, offset: u32) -> Result<i32, JsValue> {
        let paragraph = self.text.paragraph(id).map_err(untexted)?;
        Ok(paragraph.line_of(offset).map_or(-1, |line| line as i32))
    }

    /// `[fonts, font bytes, font sets, shaped texts, paragraphs, paragraph bytes]`.
    pub fn text_stats(&self) -> Vec<f64> {
        self.text.stats().iter().map(|&value| value as f64).collect()
    }
}

impl PalettevResources {
    pub(crate) fn paragraph(&self, id: u32) -> Result<Rc<Paragraph>, JsValue> {
        self.text.paragraph(id).cloned().map_err(untexted)
    }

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
pub struct PalettevCodec {
    decoder: Decoder,
}

/// Reads the header of an encoded image. Nothing is decoded until a frame is asked for.
#[wasm_bindgen]
pub fn open_codec(bytes: &[u8]) -> Result<PalettevCodec, JsValue> {
    Ok(PalettevCodec {
        decoder: Decoder::open(bytes).map_err(undecoded)?,
    })
}

#[wasm_bindgen]
impl PalettevCodec {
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
        resources: &mut PalettevResources,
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
