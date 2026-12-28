// SPDX-License-Identifier: BSD-3-Clause
//! The view resource store as the browser loader drives it.
//!
//! One store belongs to a view and outlives its surfaces. It decodes and keeps the view's
//! images, holds its fonts, lays its paragraphs out and answers path and text queries; it needs
//! no GPU. A surface takes an image or a paragraph from the store by identity and shares it: a
//! surface opened after a loss uploads the same images again.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use skia_safe::Image;
use wasm_bindgen::prelude::*;

use crate::codec::{self, CodecError, Decoder};
use crate::effect;
use crate::paint::{self, PaintError, Sksl};
use crate::path;
use crate::spec::Spec;
use crate::text::{Boxed, Grapheme, Inks, Paragraph, Text, TextError};
use crate::web::{decode, fail};
use crate::wire::op;

/// Images a view holds at once, as CanvasKit bounded them.
const MAX_IMAGES: usize = 1024;
/// Pixel bytes a view holds at once (`webImageByteBudget`).
const MAX_IMAGE_BYTES: usize = 256 * 1024 * 1024;

fn undecoded(error: CodecError) -> JsValue {
    let stage = match error {
        CodecError::Size { .. } => "image-size",
        _ => "image-decode",
    };
    fail(stage, error)
}

fn untexted(error: TextError) -> JsValue {
    fail(error.stage(), &error)
}

/// The image of premultiplied rows, checked against the size they are said to have.
pub fn raster(width: u32, height: u32, rows: Vec<u8>) -> Result<Image, JsValue> {
    codec::check_size(width, height).map_err(undecoded)?;
    let bytes = rows.len();
    codec::raster(width, height, rows).ok_or_else(|| {
        fail(
            "image-size",
            format!("{width}x{height} pixels are not {bytes} bytes of RGBA"),
        )
    })
}

/// `image` at the target size; a target of zero keeps the size.
fn sized(image: Image, width: u32, height: u32) -> Result<Image, JsValue> {
    if (width, height) == (0, 0) || (width as i32, height as i32) == (image.width(), image.height())
    {
        return Ok(image);
    }
    codec::check_size(width, height).map_err(undecoded)?;
    codec::resize(&image, width, height)
        .ok_or_else(|| fail("image-decode", "Skia could not resize the image"))
}

fn boxed(values: &mut Vec<f64>, boxed: &Boxed) {
    values.extend([
        f64::from(boxed.rect.left),
        f64::from(boxed.rect.top),
        f64::from(boxed.rect.width()),
        f64::from(boxed.rect.height()),
        f64::from(u8::from(boxed.rtl)),
    ]);
}

fn grapheme(values: &mut Vec<f64>, found: Option<Grapheme>) {
    if let Some(found) = found {
        values.extend([found.start as f64, found.end as f64]);
        boxed(values, &found.bounds);
        values.push(f64::from(u8::from(found.ellipsis)));
    }
}

#[wasm_bindgen]
pub struct GraphiteResources {
    images: HashMap<u32, Image>,
    image_bytes: usize,
    text: Text,
    sksl: Sksl,
}

/// Opens the resource store of one view.
#[wasm_bindgen]
pub fn open_resources() -> GraphiteResources {
    GraphiteResources {
        images: HashMap::new(),
        image_bytes: 0,
        text: Text::default(),
        sksl: Sksl::default(),
    }
}

fn image_bytes(image: &Image) -> usize {
    image.width() as usize * image.height() as usize * 4
}

#[wasm_bindgen]
impl GraphiteResources {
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
        let rows = path::query_rows(codes, values)
            .ok_or_else(|| fail("path-invalid", "the path rows are not those of a frame"))?;
        if !(x.is_finite() && y.is_finite()) {
            return Err(fail("path-invalid", "a path query point must be finite"));
        }
        Ok(path::path(&rows, even_odd).contains((x as f32, y as f32)))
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
        let mut rows = pixels.to_vec();
        if straight {
            codec::premultiply(&mut rows);
        }
        let image = sized(raster(width, height, rows)?, target_width, target_height)?;
        self.insert(id, image)
    }

    /// Decodes an encoded image at its own size and keeps it as image `id`: the picture of a
    /// still image, or the first frame of an animation. Returns `[width, height]`.
    pub fn decode_image(&mut self, id: u32, bytes: &[u8]) -> Result<Vec<u32>, JsValue> {
        let mut decoder = Decoder::open(bytes).map_err(undecoded)?;
        let (image, _) = decoder.next_frame().map_err(undecoded)?;
        self.insert(id, image)?;
        Ok(vec![decoder.width, decoder.height])
    }

    /// Premultiplied RGBA rows of image `id`, top row first.
    pub fn image_pixels(&self, id: u32) -> Result<Vec<u8>, JsValue> {
        codec::rows(self.held(id)?)
            .ok_or_else(|| fail("image-read", format!("the pixels of image {id} are gone")))
    }

    /// Image `id` as a PNG.
    pub fn image_png(&self, id: u32) -> Result<Vec<u8>, JsValue> {
        codec::encode_png(self.held(id)?).map_err(undecoded)
    }

    pub fn release_image(&mut self, id: u32) -> bool {
        let Some(image) = self.images.remove(&id) else {
            return false;
        };
        self.image_bytes -= image_bytes(&image);
        true
    }

    /// `[images, their bytes]`.
    pub fn stats(&self) -> Vec<f64> {
        vec![self.images.len() as f64, self.image_bytes as f64]
    }

    /// Keeps a font file as font `id`. Returns the family its texts name it by: `family`, or
    /// the name the file gives.
    pub fn add_font(
        &mut self,
        id: u32,
        bytes: &[u8],
        family: Option<String>,
    ) -> Result<String, JsValue> {
        self.text
            .add_font(id, bytes, family.as_deref())
            .map_err(untexted)
    }

    /// Lets go of a font. Texts shaped with it, and frames that draw them, keep it.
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
    /// lists the SDK writes (`text-spec.ts`). `paints` are the bytes of a Web frame that draws
    /// one paint for the foreground and one for the background of each style with paints of its
    /// own, naming images as this store does. Returns the code points no font draws.
    pub fn shape_text(
        &mut self,
        id: u32,
        fonts: u32,
        text: &str,
        strings: &str,
        numbers: &[f64],
        paints: &[u8],
    ) -> Result<Vec<u32>, JsValue> {
        let spec =
            Spec::parse(text, strings, numbers).map_err(|reason| fail("text-spec", reason))?;
        let inks = if paints.is_empty() {
            Inks::default()
        } else {
            self.inks(paints)?
        };
        self.text.shape(id, fonts, spec, inks).map_err(untexted)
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
    pub fn layout_paragraph(
        &mut self,
        id: u32,
        shaped: u32,
        width: f64,
    ) -> Result<Vec<f64>, JsValue> {
        let paragraph = self
            .text
            .arrange(id, shaped, width as f32)
            .map_err(untexted)?;
        let measures = &paragraph.measures;
        let mut values = vec![
            f64::from(measures.height),
            f64::from(measures.alphabetic),
            f64::from(measures.ideographic),
            f64::from(measures.min_width),
            f64::from(measures.max_width),
            measures.longest,
            f64::from(u8::from(measures.overflow)),
            measures.unresolved as f64,
            paragraph.lines.len() as f64,
            paragraph.boxes.len() as f64,
        ];
        for line in &paragraph.lines {
            values.extend([
                line.start as f64,
                line.end as f64,
                line.baseline,
                line.ascent,
                line.descent,
                line.height,
                line.left,
                line.width,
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
    /// `height`: 0 the text's own box, 1 the line, 2 to 4 the line with its spacing on both
    /// sides, above or below, 5 the strut. `widest` stretches the last box of a line to the
    /// widest of the text.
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
        let (offset, upstream, found) = paragraph.position_at(x as f32, y as f32);
        let mut values = vec![f64::from(offset), f64::from(u8::from(upstream))];
        grapheme(&mut values, found);
        Ok(values)
    }

    /// The grapheme at UTF-16 offset `offset` as `[start, end, x, y, width, height,
    /// right-to-left, is the ellipsis]`, or nothing when no line shows it.
    pub fn paragraph_grapheme(&self, id: u32, offset: u32) -> Result<Vec<f64>, JsValue> {
        let paragraph = self.text.paragraph(id).map_err(untexted)?;
        let mut values = Vec::new();
        grapheme(&mut values, paragraph.grapheme_at(offset));
        Ok(values)
    }

    /// The word around UTF-16 offset `offset`, as `[start, end]`.
    pub fn paragraph_word(&self, id: u32, offset: u32) -> Result<Vec<u32>, JsValue> {
        let paragraph = self.text.paragraph(id).map_err(untexted)?;
        let (start, end) = paragraph.word_at(offset);
        Ok(vec![start as u32, end as u32])
    }

    /// The line that holds UTF-16 offset `offset`, or -1.
    pub fn paragraph_line(&self, id: u32, offset: u32) -> Result<i32, JsValue> {
        let paragraph = self.text.paragraph(id).map_err(untexted)?;
        Ok(paragraph.line_of(offset).map_or(-1, |line| line as i32))
    }

    /// `[fonts, font bytes, font sets, shaped texts, paragraphs, bytes of their text]`.
    pub fn text_stats(&self) -> Vec<f64> {
        self.text
            .stats()
            .iter()
            .map(|&value| value as f64)
            .collect()
    }
}

impl GraphiteResources {
    fn insert(&mut self, id: u32, image: Image) -> Result<(), JsValue> {
        let bytes = self.image_bytes + image_bytes(&image);
        let refused = if self.images.contains_key(&id) {
            format!("image {id} is already held")
        } else if self.images.len() >= MAX_IMAGES {
            format!("a view holds at most {MAX_IMAGES} images")
        } else if bytes > MAX_IMAGE_BYTES {
            format!("the images of a view would hold {bytes} bytes, more than {MAX_IMAGE_BYTES}")
        } else {
            self.image_bytes = bytes;
            self.images.insert(id, image);
            return Ok(());
        };
        Err(fail("image-budget", refused))
    }

    pub(crate) fn held(&self, id: u32) -> Result<&Image, JsValue> {
        self.images
            .get(&id)
            .ok_or_else(|| fail("image-size", format!("the view holds no image {id}")))
    }

    pub(crate) fn paragraph(&self, id: u32) -> Result<Rc<Paragraph>, JsValue> {
        self.text.paragraph(id).cloned().map_err(untexted)
    }

    /// The paints of a text's styles.
    fn inks(&self, bytes: &[u8]) -> Result<Inks, JsValue> {
        let frame = decode(bytes)?;
        let used = RefCell::new(Vec::new());
        let images = |id: u32, _: f64, mipmapped: bool| {
            let image = self.images.get(&id)?;
            used.borrow_mut().push((image.clone(), mipmapped));
            Some(image.clone())
        };
        let mut inks = Inks::default();
        let mut paints = Vec::with_capacity(frame.commands.len());
        for command in &frame.commands {
            if frame.records[command.head].op != op::DRAW_PAINT {
                return Err(fail(
                    "text-spec",
                    "text paints hold a command other than a paint",
                ));
            }
            let styled = effect::paint(&frame.records, command)
                .map_err(PaintError::from)
                .and_then(|value| paint::styled(value, &images, &self.sksl));
            let styled = match styled {
                Ok(styled) => styled,
                Err(PaintError::Refused(reason)) => {
                    inks.refusal.get_or_insert(reason);
                    paints.push(skia_safe::Paint::default());
                    continue;
                }
                Err(PaintError::Shader(detail)) => return Err(fail("text-spec", detail)),
                Err(PaintError::MissingImage { id, .. }) => {
                    return Err(fail("text-spec", format!("the view holds no image {id}")))
                }
            };
            if styled.program.is_some() {
                inks.refusal
                    .get_or_insert("WGSL shader in the paint of a text");
            }
            if styled.scene.is_some() {
                inks.refusal
                    .get_or_insert("scene effect in the paint of a text");
            }
            let mut paint = styled.paint;
            paint.set_image_filter(styled.filter);
            paints.push(paint);
        }
        let mut paints = paints.into_iter();
        while let (Some(foreground), Some(background)) = (paints.next(), paints.next()) {
            inks.pairs.push([foreground, background]);
        }
        inks.images = used.into_inner();
        Ok(inks)
    }
}

/// Premultiplied RGBA rows as a PNG, for pixels read back from a surface.
#[wasm_bindgen]
pub fn encode_png(width: u32, height: u32, pixels: &[u8]) -> Result<Vec<u8>, JsValue> {
    codec::encode_png(&raster(width, height, pixels.to_vec())?).map_err(undecoded)
}

/// An encoded image whose frames a view asks for one at a time.
#[wasm_bindgen]
pub struct GraphiteCodec {
    decoder: Decoder,
}

/// Reads the header of an encoded image. Nothing is decoded until a frame is asked for.
#[wasm_bindgen]
pub fn open_codec(bytes: &[u8]) -> Result<GraphiteCodec, JsValue> {
    Ok(GraphiteCodec {
        decoder: Decoder::open(bytes).map_err(undecoded)?,
    })
}

#[wasm_bindgen]
impl GraphiteCodec {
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
        self.decoder.oriented()
    }

    /// How long frame `index` shows, in milliseconds, as the file says; zero for a still.
    pub fn duration(&self, index: u32) -> f64 {
        self.decoder.duration(index as usize)
    }

    pub fn frame_count(&self) -> u32 {
        self.decoder.frame_count() as u32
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
        resources: &mut GraphiteResources,
        id: u32,
        target_width: u32,
        target_height: u32,
    ) -> Result<f64, JsValue> {
        let (image, duration) = self.decoder.next_frame().map_err(undecoded)?;
        resources.insert(id, sized(image, target_width, target_height)?)?;
        Ok(duration)
    }
}
