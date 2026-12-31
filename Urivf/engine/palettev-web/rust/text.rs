// SPDX-License-Identifier: BSD-3-Clause
//! Paragraphs of a view: fonts, shaping, line breaking and the queries on the result.
//!
//! Parley chooses fonts, shapes, orders bidirectional text and breaks lines. Lines are then
//! stacked here by the rules the SDK's text contract was written against: a run's ascent and
//! descent with its height multiplier, the strut, the height behavior of the first and last
//! line, placeholders aligned to the line, and a line height rounded to a whole number with
//! the baseline moved by the difference. What comes out is plain data, a [`Paragraph`]:
//! its glyph runs carry the font Parley chose, so drawing never looks a font up by name, and
//! its clusters carry UTF-16 ranges, so a query never takes a glyph index for a text position.
//!
//! A [`Shaped`] text is shaped once and broken at as many widths as its paragraphs need.

use std::borrow::Cow;
use std::collections::HashMap;
use std::fmt;
use std::ops::Range;
use std::rc::Rc;

use kurbo::{Affine, Rect};
use parley::fontique::{Blob, Collection, CollectionOptions, FontInfoOverride, SourceCache};
use parley::{
    Alignment, AlignmentOptions, BaseDirection, BreakReason, FontContext, FontData, FontFamily,
    FontFamilyName, FontFeature, FontFeatures, FontStyle, FontVariation, FontVariations,
    FontWeight, InlineBox, InlineBoxKind, Language, Layout, LayoutContext, OverflowWrap,
    PositionedLayoutItem, TextStyle, VerticalAlign, WhiteSpaceCollapse, YieldData,
};
use peniko::BlendMode;
use skrifa::bitmap::{BitmapData, BitmapGlyph, BitmapStrikes, Origin};
use skrifa::instance::{LocationRef, Size};
use skrifa::raw::TableProvider;
use skrifa::{FontRef, GlyphId, MetadataProvider};

use crate::codec::{self, Pixels};
use crate::colr;
use crate::paint;
use crate::scene::Composer;

/// Fonts a view holds at once, as CanvasKit bounded them.
pub const MAX_FONTS: usize = 64;
/// Bytes of one font file.
pub const MAX_FONT_BYTES: usize = 16 * 1024 * 1024;

const HEADER: usize = 16;
const STYLE_FIELDS: usize = 24;
const PLACEHOLDER_FIELDS: usize = 6;
/// Pixels across or down the picture of a glyph of colored layers takes at most.
const LAYERED_PIXELS: f32 = 1024.0;
/// Pixels the longer side of the smallest level of a glyph picture takes at most.
const SMALLEST_LEVEL: u32 = 16;
const OBJECT: char = '\u{fffc}';
const SOFT_HYPHEN: char = '\u{ad}';

pub const UNDERLINE: u8 = 1;
pub const OVERLINE: u8 = 2;
pub const LINE_THROUGH: u8 = 4;

#[derive(Debug, Clone, PartialEq)]
pub enum TextError {
    /// The bytes are not a font, or the view holds too many.
    Font(&'static str),
    /// The description of a text is not one the SDK writes.
    Spec(&'static str),
    /// A font, font set, shaped text or paragraph the view no longer holds.
    Stale(&'static str, u32),
}

impl TextError {
    pub fn stage(&self) -> &'static str {
        match self {
            Self::Font(_) => "text-font",
            Self::Spec(_) => "text-spec",
            Self::Stale(..) => "text-stale",
        }
    }
}

impl fmt::Display for TextError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Font(reason) | Self::Spec(reason) => f.write_str(reason),
            Self::Stale(kind, id) => write!(f, "{kind} {id} is not held"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Shadow {
    pub color: u32,
    pub dx: f32,
    pub dy: f32,
    pub sigma: f32,
}

/// One text style of a paragraph, as the SDK resolved it.
#[derive(Debug, Clone, PartialEq)]
pub struct Style {
    pub color: u32,
    /// Zero for none.
    pub background: u32,
    pub size: f32,
    pub weight: f32,
    pub italic: bool,
    pub letter_spacing: f32,
    pub word_spacing: f32,
    /// The line height as a multiple of the font size.
    pub height: Option<f32>,
    pub half_leading: bool,
    pub decoration: u8,
    pub decoration_color: Option<u32>,
    pub decoration_thickness: f32,
    /// 0 solid, 1 double, 2 dotted, 3 dashed, 4 wavy.
    pub decoration_style: u8,
    pub locale: Option<String>,
    pub families: Vec<String>,
    pub features: Vec<(String, u16)>,
    pub variations: Vec<(String, f32)>,
    pub shadows: Vec<Shadow>,
    /// The width of the stroke that draws the glyphs, or `None` to fill them.
    pub stroke: Option<f32>,
    /// How the glyphs blend with what is under them. Never a destructive mode.
    pub blend: BlendMode,
    /// The style asks for a paint the renderer cannot give glyphs, by name.
    pub unsupported: Option<&'static str>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Placeholder {
    byte: usize,
    width: f32,
    height: f32,
    /// 0 baseline, 1 above baseline, 2 below baseline, 3 top, 4 bottom, 5 middle.
    alignment: u8,
    ideographic: bool,
    baseline_offset: f32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Strut {
    style: u32,
    leading: f32,
    force: bool,
}

/// A text and everything that decides its shape but the width.
#[derive(Debug, Clone, PartialEq)]
pub struct Spec {
    text: String,
    rtl: bool,
    /// 0 left, 1 right, 2 center, 3 justify, 4 start, 5 end.
    align: u8,
    /// Zero for no limit.
    max_lines: usize,
    ellipsis: Option<String>,
    hyphens_hidden: bool,
    /// Bit 0: the first line keeps its font ascent; bit 1: the last line its font descent.
    height_behavior: u8,
    strut: Option<Strut>,
    styles: Vec<Style>,
    /// A style and the byte its run ends before, in text order, covering the text.
    runs: Vec<(u32, usize)>,
    placeholders: Vec<Placeholder>,
    /// The UTF-16 index of every byte, and of the end.
    units: Vec<u32>,
    /// The byte of every UTF-16 index, and of the end. A low surrogate has its pair's byte.
    bytes: Vec<u32>,
    /// The bytes of the spaces that take no word spacing, in order.
    plain: Vec<usize>,
}

/// The spaces SkParagraph adds no word spacing to, where Parley adds it after every space:
/// all but the last of a row of spaces, the spaces before the first word and at the end of
/// the text, and every no-break space.
fn plain_spaces(text: &str) -> Vec<usize> {
    let breaking = |character: char| {
        character.is_whitespace() && !matches!(character, '\u{a0}' | '\u{2007}' | '\u{202f}')
    };
    let hard = |character: char| {
        matches!(character, '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}')
    };
    let mut plain = Vec::new();
    let mut worded = false;
    let mut characters = text.char_indices().peekable();
    while let Some((byte, character)) = characters.next() {
        match character {
            '\u{a0}' => plain.push(byte),
            ' ' => {
                let followed = characters
                    .peek()
                    .is_some_and(|&(_, next)| !breaking(next) || hard(next));
                if !worded || !followed {
                    plain.push(byte);
                }
            }
            _ => {}
        }
        worded |= !breaking(character);
    }
    plain
}

fn integer(value: f64, limit: usize, what: &'static str) -> Result<usize, TextError> {
    if value.is_finite() && value >= 0.0 && value.fract() == 0.0 && value <= limit as f64 {
        Ok(value as usize)
    } else {
        Err(TextError::Spec(what))
    }
}

fn color(value: f64) -> Result<u32, TextError> {
    integer(value, u32::MAX as usize, "a color is not 32 bits").map(|value| value as u32)
}

fn slice<'a, T>(values: &'a [T], offset: f64, count: f64, each: usize) -> Result<&'a [T], TextError> {
    let offset = integer(offset, values.len(), "a list starts outside its values")?;
    let count = integer(count, values.len(), "a list ends outside its values")?;
    values
        .get(offset..offset + count * each)
        .ok_or(TextError::Spec("a list ends outside its values"))
}

impl Spec {
    /// Reads the description the SDK writes: `strings` joined by NUL, and `numbers` holding a
    /// header, the styles, the runs, the placeholders and the lists the styles point into.
    pub fn parse(text: &str, strings: &str, numbers: &[f64]) -> Result<Self, TextError> {
        if numbers.iter().any(|value| value.is_infinite()) {
            return Err(TextError::Spec("a text description holds an infinite number"));
        }
        let strings: Vec<&str> = strings.split('\0').collect();
        let string = |index: f64| -> Result<Option<String>, TextError> {
            if index < 0.0 {
                return Ok(None);
            }
            let index = integer(index, strings.len().saturating_sub(1), "a string is missing")?;
            Ok(Some(strings[index].to_owned()))
        };
        let header = numbers.get(..HEADER).ok_or(TextError::Spec("the header ends early"))?;
        let style_count = integer(header[9], 4096, "too many styles")?;
        let run_count = integer(header[10], 1 << 20, "too many runs")?;
        let placeholder_count = integer(header[11], 1 << 20, "too many placeholders")?;
        let styles_at = HEADER;
        let runs_at = styles_at + style_count * STYLE_FIELDS;
        let placeholders_at = runs_at + run_count * 2;
        let extras_at = placeholders_at + placeholder_count * PLACEHOLDER_FIELDS;
        let extras = numbers.get(extras_at..).ok_or(TextError::Spec("the lists are missing"))?;

        // Tabs are spaces, as the SDK asks of CanvasKit (`replaceTabCharacters`).
        let text = text.replace('\t', " ");
        let mut units = vec![0_u32; text.len() + 1];
        let mut bytes = Vec::with_capacity(text.len() + 1);
        let mut unit = 0_u32;
        for (index, character) in text.char_indices() {
            for offset in 0..character.len_utf8() {
                units[index + offset] = unit;
            }
            for _ in 0..character.len_utf16() {
                bytes.push(index as u32);
            }
            unit += character.len_utf16() as u32;
        }
        units[text.len()] = unit;
        bytes.push(text.len() as u32);

        let mut styles = Vec::with_capacity(style_count);
        for fields in numbers[styles_at..runs_at].chunks_exact(STYLE_FIELDS) {
            let optional = |value: f64| (!value.is_nan()).then_some(value as f32);
            let mut families = Vec::new();
            for &index in slice(extras, fields[14], fields[15], 1)? {
                families.extend(string(index)?);
            }
            let mut features = Vec::new();
            for pair in slice(extras, fields[16], fields[17], 2)?.chunks_exact(2) {
                if let Some(tag) = string(pair[0])? {
                    features.push((tag, pair[1].clamp(0.0, 65535.0) as u16));
                }
            }
            let mut variations = Vec::new();
            for pair in slice(extras, fields[18], fields[19], 2)?.chunks_exact(2) {
                if let Some(tag) = string(pair[0])? {
                    variations.push((tag, pair[1] as f32));
                }
            }
            let mut shadows = Vec::new();
            for shadow in slice(extras, fields[20], fields[21], 4)?.chunks_exact(4) {
                shadows.push(Shadow {
                    color: color(shadow[0])?,
                    dx: shadow[1] as f32,
                    dy: shadow[2] as f32,
                    sigma: (shadow[3] as f32).max(0.0),
                });
            }
            if fields.iter().take(10).any(|value| value.is_nan() && !std::ptr::eq(value, &fields[7])) {
                return Err(TextError::Spec("a style holds a number that is not one"));
            }
            // A refusal the SDK found, or eight and the index of the foreground's blend mode.
            let mut blend = BlendMode::default();
            let unsupported = match integer(fields[23], 8 + 28, "unknown paint refusal")? {
                0 => None,
                1 => Some("paragraph paint with a shader"),
                2 => Some("paragraph paint with a filter"),
                4 => Some("paragraph background paint"),
                // A destructive mode changes the target between the glyphs too, which a group
                // of glyphs blended as one cannot do.
                mode @ 8.. => match paint::blend_mode(mode as u32 - 8) {
                    Ok(mode) if !mode.is_destructive() => {
                        blend = mode;
                        None
                    }
                    _ => Some("paragraph paint with a destructive blend mode"),
                },
                _ => return Err(TextError::Spec("unknown paint refusal")),
            };
            styles.push(Style {
                color: color(fields[0])?,
                background: color(fields[1])?,
                size: (fields[2] as f32).max(0.0),
                weight: (fields[3] as f32).clamp(1.0, 1000.0),
                italic: fields[4] != 0.0,
                letter_spacing: fields[5] as f32,
                word_spacing: fields[6] as f32,
                height: optional(fields[7]).filter(|height| *height != 0.0),
                half_leading: fields[8] != 0.0,
                decoration: fields[9] as u8 & 7,
                decoration_color: if fields[10].is_nan() { None } else { Some(color(fields[10])?) },
                decoration_thickness: fields[11] as f32,
                decoration_style: integer(fields[12], 4, "unknown decoration style")? as u8,
                locale: string(fields[13])?,
                families,
                features,
                variations,
                shadows,
                stroke: optional(fields[22]),
                blend,
                unsupported,
            });
        }
        if styles.is_empty() {
            return Err(TextError::Spec("a text needs a style"));
        }
        let style = |value: f64| -> Result<u32, TextError> {
            integer(value, styles.len() - 1, "a style is missing").map(|index| index as u32)
        };
        let byte = |value: f64| -> Result<usize, TextError> {
            let unit = integer(value, bytes.len() - 1, "an offset is outside the text")?;
            Ok(bytes[unit] as usize)
        };

        let mut runs: Vec<(u32, usize)> = Vec::with_capacity(run_count + 1);
        for pair in numbers[runs_at..placeholders_at].chunks_exact(2) {
            let end = byte(pair[1])?;
            let start = runs.last().map_or(0, |run| run.1);
            if end < start {
                return Err(TextError::Spec("the runs are out of order"));
            }
            if end > start {
                runs.push((style(pair[0])?, end));
            }
        }
        let covered = runs.last().map_or(0, |run| run.1);
        if covered < text.len() {
            runs.push((0, text.len()));
        }

        let mut placeholders = Vec::with_capacity(placeholder_count);
        for fields in numbers[placeholders_at..extras_at].chunks_exact(PLACEHOLDER_FIELDS) {
            let at = byte(fields[0])?;
            if !text[at..].starts_with(OBJECT)
                || placeholders.last().is_some_and(|last: &Placeholder| last.byte >= at)
            {
                return Err(TextError::Spec("a placeholder is not at an object character"));
            }
            placeholders.push(Placeholder {
                byte: at,
                width: (fields[1] as f32).max(0.0),
                height: (fields[2] as f32).max(0.0),
                alignment: integer(fields[3], 5, "unknown placeholder alignment")? as u8,
                ideographic: fields[4] != 0.0,
                baseline_offset: fields[5] as f32,
            });
        }

        let strut = if header[6] < 0.0 {
            None
        } else {
            Some(Strut {
                style: style(header[6])?,
                leading: (header[7] as f32).max(0.0),
                force: header[8] != 0.0,
            })
        };
        let plain = if styles.iter().any(|style| style.word_spacing != 0.0) {
            plain_spaces(&text)
        } else {
            Vec::new()
        };
        Ok(Self {
            text,
            rtl: header[0] != 0.0,
            align: integer(header[1], 5, "unknown alignment")? as u8,
            max_lines: integer(header[2], 1 << 20, "too many lines")?,
            ellipsis: string(header[3])?.filter(|ellipsis| !ellipsis.is_empty()),
            hyphens_hidden: header[4] != 0.0,
            height_behavior: header[5] as u8 & 3,
            strut,
            styles,
            runs,
            placeholders,
            units,
            bytes,
            plain,
        })
    }

    fn unit(&self, byte: usize) -> u32 {
        self.units[byte.min(self.text.len())]
    }

    fn style_at(&self, byte: usize) -> u32 {
        let at = self.runs.partition_point(|run| run.1 <= byte);
        self.runs.get(at).or(self.runs.last()).map_or(0, |run| run.0)
    }

    /// Whether a line starts at the left edge: left, start of left-to-right text, end of
    /// right-to-left text, and justified left-to-right text.
    fn starts_left(&self) -> bool {
        matches!((self.align, self.rtl), (0, _) | (4, false) | (5, true) | (3, false))
    }

    fn alignment(&self) -> Alignment {
        match self.align {
            0 => Alignment::Left,
            1 => Alignment::Right,
            2 => Alignment::Center,
            3 => Alignment::Justify,
            5 => Alignment::End,
            _ => Alignment::Start,
        }
    }
}

/// Ascent and descent above and below a baseline, both positive.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
struct Extent {
    ascent: f32,
    descent: f32,
    /// The font's own, which a line keeps when its height behavior says so.
    raw_ascent: f32,
    raw_descent: f32,
}

impl Extent {
    fn include(&mut self, other: Self) {
        self.ascent = self.ascent.max(other.ascent);
        self.descent = self.descent.max(other.descent);
        self.raw_ascent = self.raw_ascent.max(other.raw_ascent);
        self.raw_descent = self.raw_descent.max(other.raw_descent);
    }
}

/// What a font says of itself at a size, positive up for the ascent and down for the rest.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct FontLines {
    pub ascent: f32,
    pub descent: f32,
    pub leading: f32,
    /// The middle of the underline below the baseline.
    pub underline: f32,
    pub underline_size: f32,
    /// The middle of the line through the text above the baseline.
    pub strike: f32,
    pub strike_size: f32,
}

impl FontLines {
    fn of(metrics: &parley::FontMetrics, size: f32) -> Self {
        Self {
            ascent: metrics.ascent,
            descent: metrics.descent,
            leading: metrics.leading,
            underline: -metrics.underline_offset,
            underline_size: metrics.underline_size,
            strike: if metrics.strikethrough_size > 0.0 {
                metrics.strikethrough_offset
            } else {
                metrics.x_height.unwrap_or(size * 0.5) / 2.0
            },
            strike_size: metrics.strikethrough_size,
        }
    }

    /// The part of a line a run of this font takes, as SkParagraph sizes it.
    fn extent(&self, size: f32, style: &Style) -> Extent {
        let mut ascent = self.ascent + self.leading / 2.0;
        let mut descent = self.descent + self.leading / 2.0;
        if let Some(height) = style.height {
            let wanted = height * size;
            let own = ascent + descent;
            if style.half_leading {
                let extra = (wanted - own) / 2.0;
                ascent += extra;
                descent += extra;
            } else if own > 0.0 {
                ascent *= wanted / own;
                descent *= wanted / own;
            }
        }
        Extent {
            ascent,
            descent,
            raw_ascent: self.ascent,
            raw_descent: self.descent,
        }
    }
}

/// Glyphs of one font, size and style on one line, placed in the paragraph.
#[derive(Debug, Clone)]
pub struct GlyphRun {
    pub font: FontData,
    pub size: f32,
    pub coords: Vec<i16>,
    /// The tangent of the angle synthetic italics lean by.
    pub skew: Option<f32>,
    pub embolden: bool,
    pub style: u32,
    /// `[id, x, y]` of each glyph palettev draws, from the paragraph's origin.
    pub glyphs: Vec<(u32, f32, f32)>,
    /// The glyphs the font holds as pictures, which the surface draws as textures.
    pub pictures: Vec<Picture>,
    pub x0: f32,
    pub x1: f32,
    /// The baseline the run's box and the lines under, over and through it stand on.
    pub baseline: f32,
    /// The baseline the glyphs are drawn on. SkParagraph rounds the ascent of a line to put
    /// its glyphs on a whole unit under the line's top, whatever the whole line height did
    /// to the baseline it reports.
    pub drawn: f32,
    /// The part of the line the run's style takes, which its background fills.
    pub ascent: f32,
    pub descent: f32,
    pub lines: FontLines,
    pub line: u32,
}

/// A glyph drawn as a picture: color emoji, mostly. A surface keeps each as a texture of its
/// own and draws it as it draws images.
#[derive(Debug, Clone, PartialEq)]
pub struct Picture {
    pub glyph: u32,
    pub source: Source,
    /// Where the glyph stands, from the paragraph's origin.
    pub origin: (f32, f32),
    /// `[left, top, width, height]` from there.
    pub place: [f32; 4],
}

/// Where the pixels of a glyph picture come from.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Source {
    /// The PNG of the bitmap strike in which an em takes this many pixels.
    Strike(f32),
    /// Colored layers of outlines, which the surface draws.
    Layers {
        /// Pixels a font unit takes.
        scale: f32,
        /// `[left, top, width, height]` in pixels, from the glyph's origin.
        cell: [i32; 4],
        /// ARGB, opaque, where a layer takes the color of the text.
        text_color: Option<u32>,
    },
}

/// What tells one glyph picture from another.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct PictureKey {
    /// The font file and its face.
    font: (u64, u32),
    coords: Vec<i16>,
    glyph: u32,
    /// The bits of the strike's size or of the scale of the layers.
    size: u32,
    text_color: Option<u32>,
}

impl Picture {
    pub fn key(&self, run: &GlyphRun) -> PictureKey {
        let (size, text_color, coords) = match self.source {
            Source::Strike(size) => (size, None, Vec::new()),
            Source::Layers {
                scale, text_color, ..
            } => (scale, text_color, run.coords.clone()),
        };
        PictureKey {
            font: (run.font.data.id(), run.font.index),
            coords,
            glyph: self.glyph,
            size: size.to_bits(),
            text_color,
        }
    }

    /// Pixels across and down of a picture the surface draws.
    pub fn drawn_size(&self) -> Option<(u32, u32)> {
        match self.source {
            Source::Strike(_) => None,
            Source::Layers {
                cell: [_, _, width, height],
                ..
            } => Some((width as u32, height as u32)),
        }
    }

    /// Draws the picture into a target of its size.
    pub fn draw(&self, run: &GlyphRun, sink: &mut impl Composer) {
        let Source::Layers {
            scale,
            cell: [left, top, width, height],
            text_color,
        } = self.source
        else {
            return;
        };
        if let Ok(face) = FontRef::from_index(run.font.data.as_ref(), run.font.index) {
            let corner = Affine::translate((-f64::from(left), -f64::from(top)));
            colr::draw(
                &face,
                &run.coords,
                self.glyph,
                text_color.unwrap_or(0),
                corner * Affine::scale(scale.into()),
                Rect::new(0.0, 0.0, width.into(), height.into()),
                sink,
            );
        }
    }

    /// Decodes the picture of a strike into premultiplied sRGB pixels: as it is, then at half the
    /// size of the one before.
    pub fn levels(&self, font: &FontData) -> Result<Vec<Pixels>, TextError> {
        let lost = TextError::Font("a glyph picture cannot be read");
        let Source::Strike(size) = self.source else {
            return Err(lost);
        };
        let face = FontRef::from_index(font.data.as_ref(), font.index).map_err(|_| lost.clone())?;
        let (_, png) = strike(&face, size, self.glyph).ok_or(lost.clone())?;
        let image = image::load_from_memory_with_format(png, image::ImageFormat::Png)
            .map_err(|_| lost.clone())?
            .into_rgba8();
        let (width, height) = image.dimensions();
        codec::check_size(width, height).map_err(|_| lost)?;
        let mut data = image.into_raw();
        codec::premultiply(&mut data);
        let pixels = Pixels {
            width,
            height,
            data,
        };
        // A texture has no smaller levels to sample, and one sample of a pixel would skip most
        // of a picture drawn far smaller than it is.
        let mut levels = vec![pixels];
        while levels.last().is_some_and(|last| last.width.max(last.height) > SMALLEST_LEVEL) {
            levels.extend(levels.last().map(halved));
        }
        Ok(levels)
    }
}

/// A picture at half its size: each pixel the average of four. What the last ones reach past the
/// picture is transparent.
fn halved(picture: &Pixels) -> Pixels {
    let (width, height) = (picture.width.div_ceil(2), picture.height.div_ceil(2));
    let mut sums = vec![2_u16; (width * height * 4) as usize];
    for (at, pixel) in (0..).zip(picture.data.chunks_exact(4)) {
        let (x, y) = (at % picture.width / 2, at / picture.width / 2);
        let sum = &mut sums[((y * width + x) * 4) as usize..][..4];
        for (sum, value) in sum.iter_mut().zip(pixel) {
            *sum += u16::from(*value);
        }
    }
    Pixels {
        width,
        height,
        data: sums.iter().map(|sum| (sum / 4) as u8).collect(),
    }
}

/// The PNG a font holds for a glyph at a size.
fn strike<'a>(face: &FontRef<'a>, size: f32, glyph: u32) -> Option<(BitmapGlyph<'a>, &'a [u8])> {
    let found = BitmapStrikes::new(face).glyph_for_size(Size::new(size), GlyphId::new(glyph))?;
    match found.data {
        BitmapData::Png(png) => Some((found, png)),
        // Uncompressed strikes are left to the outlines of the font.
        _ => None,
    }
}

/// The picture of a glyph of colored layers that stands at `at`, `units` a font unit large, or
/// `None` where it shows nothing.
fn layered(glyph: u32, layers: colr::Extent, units: f32, color: u32, at: (f32, f32)) -> Option<Picture> {
    let bounds = layers.bounds;
    if bounds.is_zero_area() || !bounds.is_finite() || !(units > 0.0) {
        return None;
    }
    // Two pixels a unit, as strikes are chosen.
    let longest = bounds.width().max(bounds.height()) as f32;
    let scale = (units * 2.0).min(LAYERED_PIXELS / longest);
    // An edge that rounding puts a hair past a pixel takes no more of them.
    let cell = bounds.scale_from_origin(scale.into()).inflate(-1e-3, -1e-3).expand();
    let shrink = units / scale;
    let cell = [cell.x0, cell.y0, cell.width(), cell.height()];
    Some(Picture {
        glyph,
        source: Source::Layers {
            scale,
            cell: cell.map(|value| value as i32),
            text_color: layers.text_colored.then_some(color | 0xff00_0000),
        },
        origin: at,
        place: cell.map(|value| value as f32 * shrink),
    })
}

/// The glyphs of a run's spaces that show nothing. palettev would render each of them once at
/// every size and place to find that out.
fn blank_spaces<B: parley::Brush>(run: &parley::Run<'_, B>) -> Vec<u32> {
    let mut spaces: Vec<u32> = run
        .clusters()
        .filter(|cluster| cluster.is_space_or_nbsp())
        .flat_map(|cluster| cluster.glyphs().map(|glyph| glyph.id).collect::<Vec<_>>())
        .collect();
    spaces.sort_unstable();
    spaces.dedup();
    let font = run.font();
    let Ok(face) = FontRef::from_index(font.data.as_ref(), font.index) else {
        return Vec::new();
    };
    let sizes = face.glyph_metrics(Size::unscaled(), LocationRef::default());
    spaces.retain(|glyph| {
        sizes.bounds(GlyphId::new(*glyph)).unwrap_or_default() == Default::default()
    });
    spaces
}

/// Moves the glyphs drawn as pictures out of the glyphs palettev draws. `color` is that of the
/// run's text.
fn split_pictures(run: &mut GlyphRun, color: u32) {
    let font = run.font.clone();
    let Ok(face) = FontRef::from_index(font.data.as_ref(), font.index) else {
        return;
    };
    if BitmapStrikes::new(&face).is_empty() && face.colr().is_err() {
        return;
    }
    let units = run.size / f32::from(face.metrics(Size::unscaled(), LocationRef::default()).units_per_em);
    // A picture drawn larger than it is blurs. Text is seldom shown at more than two device
    // pixels a unit, so pictures are chosen for twice the size.
    let chosen = run.size * 2.0;
    let mut covered = HashMap::new();
    let mut kept = Vec::with_capacity(run.glyphs.len());
    for &(glyph, x, y) in &run.glyphs {
        let layers = covered
            .entry(glyph)
            .or_insert_with(|| colr::extent(&face, &run.coords, glyph));
        if let Some(layers) = layers {
            run.pictures.extend(layered(glyph, *layers, units, color, (x, y)));
            continue;
        }
        let Some((found, _)) = strike(&face, chosen, glyph) else {
            kept.push((glyph, x, y));
            continue;
        };
        // Where a bitmap glyph sits: the outer bearings in font units, the strike scaled to
        // the size, then the inner bearings in strike pixels.
        let across = run.size / found.ppem_x;
        let down = run.size / found.ppem_y;
        let lift = match found.placement_origin {
            Origin::TopLeft => 0.0,
            Origin::BottomLeft => -(found.height as f32),
        };
        run.pictures.push(Picture {
            glyph,
            source: Source::Strike(found.ppem_y),
            origin: (x, y),
            place: [
                found.bearing_x * units + across * found.inner_bearing_x,
                -found.bearing_y * units + down * (lift - found.inner_bearing_y),
                found.width as f32 * across,
                found.height as f32 * down,
            ],
        });
    }
    run.glyphs = kept;
}

pub const WHITESPACE: u8 = 1;
pub const NEWLINE: u8 = 2;
pub const ELLIPSIS: u8 = 4;
pub const PLACEHOLDER: u8 = 8;
/// A later part of a ligature, which shares one glyph with the part before it.
pub const LIGATED: u8 = 16;

/// A grapheme as laid out: its UTF-16 range and the advance it takes on its line.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cluster {
    pub start: u32,
    pub end: u32,
    pub x: f32,
    pub width: f32,
    pub rtl: bool,
    pub flags: u8,
    /// Above and below the line's baseline, the box its run takes: the font's own where a
    /// height multiplier sizes the line, as SkParagraph answers for a run's own box.
    pub ascent: f32,
    pub descent: f32,
    /// The glyph run of the paragraph it belongs to, or `u32::MAX` for none.
    pub run: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    /// UTF-16 range: `end` stops before a line break, `next` after it.
    pub start: u32,
    pub end: u32,
    pub end_visible: u32,
    pub next: u32,
    pub hard_break: bool,
    pub top: f32,
    pub baseline: f32,
    /// Above and below the baseline, what the runs and placeholders of the line ask. The
    /// strut and the height behavior change the line's height and baseline, not these.
    pub ascent: f32,
    pub descent: f32,
    /// The whole number of units the line takes, and how far rounding to it moved the
    /// baseline.
    pub whole: f32,
    pub shift: f32,
    /// Half the leading of a strut that sets the line's height. The glyphs stand that far
    /// above the baseline SkParagraph reports of the line.
    pub gap: f32,
    /// Above and below the baseline, the box of a break on a line without text: the font's
    /// own where a height multiplier sizes the line.
    pub bare: (f32, f32),
    /// Where the text without its trailing spaces starts, and how wide it is.
    pub left: f32,
    pub width: f32,
    /// Clusters in visual order.
    pub clusters: Range<usize>,
    pub runs: Range<usize>,
}

impl Line {
    pub fn height(&self) -> f32 {
        self.whole
    }

    /// The baseline SkParagraph reports of the line, which the ascent and descent of the
    /// line are measured from.
    pub fn reported_baseline(&self) -> f32 {
        self.baseline + self.gap
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Boxed {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub rtl: bool,
}

/// A paragraph laid out at one width.
#[derive(Debug, Clone)]
pub struct Paragraph {
    pub styles: Rc<[Style]>,
    pub height: f32,
    pub alphabetic: f32,
    pub ideographic: f32,
    pub min_width: f32,
    pub max_width: f32,
    pub longest: f32,
    pub overflow: bool,
    pub unresolved: u32,
    /// UTF-16 units of the text.
    pub length: u32,
    pub lines: Vec<Line>,
    pub clusters: Vec<Cluster>,
    pub runs: Vec<GlyphRun>,
    /// One for each placeholder the lines show, in text order.
    pub boxes: Vec<Boxed>,
    words: Rc<[u32]>,
    strut: Option<Extent>,
}

/// A text shaped with the fonts of one set.
pub struct Shaped {
    spec: Spec,
    set: u32,
    layout: Layout<u32>,
    styles: Rc<[Style]>,
    min_width: f32,
    max_width: f32,
    /// UTF-16 offsets where a word starts or ends.
    words: Rc<[u32]>,
    unresolved: Vec<u32>,
    lines: HashMap<u32, FontLines>,
}

struct FontSet {
    context: FontContext,
}

struct Font {
    blob: Blob<u8>,
    family: String,
}

pub struct Text {
    fonts: HashMap<u32, Font>,
    font_bytes: usize,
    sets: HashMap<u32, FontSet>,
    layouts: LayoutContext<u32>,
    shaped: HashMap<u32, Shaped>,
    paragraphs: HashMap<u32, Rc<Paragraph>>,
    paragraph_bytes: usize,
}

impl Default for Text {
    fn default() -> Self {
        Self {
            fonts: HashMap::new(),
            font_bytes: 0,
            sets: HashMap::new(),
            layouts: LayoutContext::new(),
            shaped: HashMap::new(),
            paragraphs: HashMap::new(),
            paragraph_bytes: 0,
        }
    }
}

/// A font file as TrueType or OpenType bytes. Web fonts come packed as WOFF or WOFF2, which
/// Parley and palettev do not read: those are unpacked here, once, when the font is added.
fn unpacked(bytes: &[u8]) -> Result<Vec<u8>, TextError> {
    let unpack: fn(&[u8]) -> Result<Vec<u8>, wuff::WuffErr> = match bytes.get(..4) {
        Some(b"wOF2") => wuff::decompress_woff2,
        Some(b"wOFF") => wuff::decompress_woff1,
        _ => return Ok(bytes.to_vec()),
    };
    // Both headers say how large the font is once unpacked. A file may lie: the result is
    // measured too.
    const TOO_LARGE: TextError = TextError::Font("a packed font file unpacks to at most 16 MiB");
    let said = bytes
        .get(16..20)
        .map(|size| u32::from_be_bytes([size[0], size[1], size[2], size[3]]) as usize)
        .ok_or(TextError::Font("the packed font file is damaged"))?;
    if said > MAX_FONT_BYTES {
        return Err(TOO_LARGE);
    }
    let font = unpack(bytes).map_err(|_| TextError::Font("the packed font file is damaged"))?;
    if font.len() > MAX_FONT_BYTES {
        return Err(TOO_LARGE);
    }
    Ok(font)
}

/// Empties the hint programs of the TrueType fonts in a file, in the tables each font lists.
///
/// SkParagraph asks FreeType for light hinting, which fits every TrueType outline to the rows
/// of the target with its automatic hinter and runs no program of the font. swash, which
/// rasterizes palettev's glyphs, chooses between the two by what the font holds: a font without
/// programs gets the automatic hinter. A font's programs do not touch its metrics or its
/// unhinted outlines.
fn without_hint_programs(bytes: &mut [u8]) {
    fn long(bytes: &[u8], at: usize) -> Option<usize> {
        let field = bytes.get(at..at.checked_add(4)?)?;
        Some(u32::from_be_bytes([field[0], field[1], field[2], field[3]]) as usize)
    }
    let directories: Vec<usize> = if bytes.starts_with(b"ttcf") {
        let count = long(bytes, 8).unwrap_or(0).min(bytes.len() / 4);
        (0..count).filter_map(|font| long(bytes, 12 + 4 * font)).collect()
    } else {
        vec![0]
    };
    for directory in directories {
        if directory >= bytes.len() {
            continue;
        }
        let tables = bytes
            .get(directory + 4..directory + 6)
            .map_or(0, |count| usize::from(u16::from_be_bytes([count[0], count[1]])));
        for table in 0..tables {
            let record = directory + 12 + 16 * table;
            let Some(tag) = bytes.get(record..record + 4) else {
                break;
            };
            match tag {
                b"fpgm" | b"prep" => {
                    if let Some(length) = bytes.get_mut(record + 12..record + 16) {
                        length.fill(0);
                    }
                }
                // The largest count of instructions a glyph holds, in version 1 of the table.
                b"maxp" => {
                    let (Some(start), Some(length)) = (long(bytes, record + 8), long(bytes, record + 12)) else {
                        continue;
                    };
                    if length < 32 {
                        continue;
                    }
                    if let Some(most) = start.checked_add(28).and_then(|end| bytes.get_mut(end - 2..end)) {
                        most.fill(0);
                    }
                }
                _ => {}
            }
        }
    }
}

fn collection() -> Collection {
    Collection::new(CollectionOptions {
        shared: false,
        system_fonts: false,
    })
}

/// What a shaped item may not stand for: nothing a font is expected to draw.
fn invisible(character: char) -> bool {
    character.is_whitespace()
        || character.is_control()
        || matches!(
            character,
            SOFT_HYPHEN
                | OBJECT
                | '\u{200b}'..='\u{200f}'
                | '\u{2028}'..='\u{202e}'
                | '\u{2060}'..='\u{206f}'
                | '\u{fe00}'..='\u{fe0f}'
                | '\u{feff}'
                | '\u{e0100}'..='\u{e01ef}'
        )
}

/// A Parley layout of `text`, whose `runs` are a style and the byte each ends before. `base`
/// is the byte `text` starts at in the text of `spec`, or `None` for a text of its own: an
/// ellipsis or a hyphen, which SkParagraph shapes without letter and word spacing.
fn build(
    layouts: &mut LayoutContext<u32>,
    fonts: &mut FontContext,
    spec: &Spec,
    text: &str,
    base: Option<usize>,
    runs: &[(u32, usize)],
    boxes: &[(usize, usize)],
) -> Layout<u32> {
    // A style, whether it is a space without word spacing, and the byte the piece ends before.
    let mut pieces: Vec<(u32, bool, usize)> = Vec::with_capacity(runs.len());
    let mut start = 0;
    for &(index, end) in runs {
        let end = end.min(text.len());
        if end <= start {
            continue;
        }
        if let Some(base) = base.filter(|_| spec.styles[index as usize].word_spacing != 0.0) {
            let from = spec.plain.partition_point(|&byte| byte < base + start);
            for &byte in spec.plain[from..].iter().take_while(|&&byte| byte < base + end) {
                let at = byte - base;
                if at > start {
                    pieces.push((index, false, at));
                }
                start = at + text[at..].chars().next().map_or(1, char::len_utf8);
                pieces.push((index, true, start));
            }
        }
        if end > start {
            pieces.push((index, false, end));
        }
        start = end;
    }
    let mut builder = layouts.style_run_builder(fonts, text, 1.0, false);
    builder.set_base_direction(if spec.rtl {
        BaseDirection::Rtl
    } else {
        BaseDirection::Ltr
    });
    let mut pushed: HashMap<(u32, bool), u16> = HashMap::new();
    let mut start = 0;
    for (index, plain, end) in pieces {
        let pushed = *pushed.entry((index, plain)).or_insert_with(|| {
            let style = &spec.styles[index as usize];
            let families: Vec<FontFamilyName<'_>> = style
                .families
                .iter()
                .map(|name| FontFamilyName::Named(Cow::Borrowed(name.as_str())))
                .collect();
            let variations: Vec<FontVariation> = style
                .variations
                .iter()
                .filter_map(|(tag, value)| {
                    Some(FontVariation {
                        tag: parley::setting::Tag::parse(tag)?,
                        value: *value,
                    })
                })
                .collect();
            let features: Vec<FontFeature> = style
                .features
                .iter()
                .filter_map(|(tag, value)| {
                    Some(FontFeature {
                        tag: parley::setting::Tag::parse(tag)?,
                        value: *value,
                    })
                })
                .collect();
            builder.push_style(TextStyle {
                font_family: FontFamily::List(Cow::Owned(families)),
                font_size: style.size,
                font_weight: FontWeight::new(style.weight),
                font_style: if style.italic {
                    FontStyle::Italic
                } else {
                    FontStyle::Normal
                },
                font_variations: FontVariations::List(Cow::Owned(variations)),
                font_features: FontFeatures::List(Cow::Owned(features)),
                locale: style.locale.as_deref().and_then(|locale| Language::parse(locale).ok()),
                brush: index,
                letter_spacing: if base.is_some() { style.letter_spacing } else { 0.0 },
                word_spacing: if plain || base.is_none() { 0.0 } else { style.word_spacing },
                // A word wider than the line breaks where it must.
                overflow_wrap: OverflowWrap::BreakWord,
                // Spaces at the end of a line never count toward its width.
                white_space_collapse: WhiteSpaceCollapse::PreserveBreaks,
                ..TextStyle::default()
            })
        });
        builder.push_style_run(pushed, start..end);
        start = end;
    }
    for &(byte, id) in boxes {
        let placeholder = &spec.placeholders[id];
        builder.push_inline_box(InlineBox {
            id: id as u64,
            kind: InlineBoxKind::InFlow,
            index: byte,
            width: placeholder.width,
            height: placeholder.height,
            baseline: None,
            vertical_align: VerticalAlign::default(),
        });
    }
    builder.build(text)
}

/// One line as Parley placed it along the line, before the lines are stacked.
struct Row {
    /// Byte range: `end` stops before a line break, `next` after it.
    start: usize,
    end: usize,
    next: usize,
    hard_break: bool,
    left: f32,
    width: f32,
    /// The width before justification, which the longest line of a paragraph is measured by.
    natural: f32,
    runs: Vec<GlyphRun>,
    clusters: Vec<(Cluster, Range<usize>, Option<usize>)>,
    /// Placeholders the line shows: the placeholder, and its cluster.
    boxes: Vec<(usize, usize)>,
    ellipsized: bool,
}

/// Reads a Parley line. `base` is the byte of the layout's start in the whole text; bytes
/// from `ellipsis` on are an ellipsis, not text.
fn row(
    line: &parley::Line<'_, u32>,
    spec: &Spec,
    base: usize,
    ellipsis: Option<usize>,
    unresolved: Option<&mut Vec<u32>>,
) -> Row {
    let metrics = line.metrics();
    let range = line.text_range();
    let mut runs: Vec<GlyphRun> = Vec::new();
    let mut clusters = Vec::new();
    let mut boxes = Vec::new();
    let mut seen = None;
    let mut missing = unresolved;
    let limit = ellipsis.unwrap_or(usize::MAX);
    // Half the letter spacing of the run the line starts with: SkParagraph starts a line
    // that far in where the line starts at the left edge.
    let mut lead: Option<f32> = None;
    let mut blank = Vec::new();
    for item in line.items() {
        match item {
            PositionedLayoutItem::GlyphRun(glyphs) => {
                let run = glyphs.run();
                let style = glyphs.style().brush;
                let size = run.font_size();
                let lines = FontLines::of(run.font_metrics(), size);
                let extent = lines.extent(size, &spec.styles[style as usize]);
                let synthesis = run.synthesis();
                if lead.is_none() {
                    lead = Some(spec.styles[style as usize].letter_spacing / 2.0);
                }
                let mut x = glyphs.offset();
                if seen != Some(run.index()) {
                    blank = blank_spaces(run);
                }
                let placed = glyphs
                    .glyphs()
                    .filter_map(|glyph| {
                        let at = (glyph.id, x + glyph.x, glyph.y);
                        x += glyph.advance;
                        (!blank.contains(&glyph.id)).then_some(at)
                    })
                    .collect();
                let index = runs.len();
                if seen != Some(run.index()) {
                    seen = Some(run.index());
                    let mut x = glyphs.offset();
                    let own = if spec.styles[style as usize].height.is_some_and(|height| height > 0.0) {
                        (lines.ascent, lines.descent)
                    } else {
                        (extent.ascent, extent.descent)
                    };
                    for cluster in run.visual_clusters() {
                        let bytes = cluster.text_range();
                        let bytes = bytes.start + base..bytes.end + base;
                        let width = cluster.advance();
                        let text = spec.text.get(bytes.clone().start.min(spec.text.len())..bytes.end.min(spec.text.len())).unwrap_or("");
                        let is_ellipsis = bytes.start >= limit;
                        // A placeholder is a cluster of its own, read from its box.
                        let is_object = !is_ellipsis
                            && text.starts_with(OBJECT)
                            && spec.placeholders.iter().any(|held| held.byte == bytes.start);
                        if !is_object {
                            let mut flags = 0;
                            if cluster.is_hard_line_break() {
                                flags |= NEWLINE | WHITESPACE;
                            } else if cluster.is_space_or_nbsp()
                                || (!is_ellipsis && !text.is_empty() && text.chars().all(char::is_whitespace))
                            {
                                flags |= WHITESPACE;
                            }
                            if is_ellipsis {
                                flags |= ELLIPSIS;
                            }
                            if cluster.is_ligature_continuation() {
                                flags |= LIGATED;
                            }
                            if let Some(missing) = missing.as_deref_mut() {
                                if !is_ellipsis
                                    && cluster.glyphs().any(|glyph| glyph.id == 0)
                                {
                                    missing.extend(
                                        text.chars()
                                            .filter(|character| !invisible(*character))
                                            .map(u32::from),
                                    );
                                }
                            }
                            let (start, end) = if is_ellipsis {
                                (spec.unit(limit), spec.unit(limit))
                            } else {
                                (spec.unit(bytes.start), spec.unit(bytes.end))
                            };
                            clusters.push((
                                Cluster {
                                    start,
                                    end,
                                    x,
                                    width,
                                    rtl: cluster.is_rtl(),
                                    flags,
                                    ascent: own.0,
                                    descent: own.1,
                                    run: u32::MAX,
                                },
                                bytes,
                                Some(index),
                            ));
                        }
                        x += width;
                    }
                }
                runs.push(GlyphRun {
                    font: run.font().clone(),
                    size,
                    coords: run.normalized_coords().iter().map(|coord| coord.to_bits()).collect(),
                    skew: synthesis.skew().map(|degrees| degrees.to_radians().tan()),
                    embolden: synthesis.embolden(),
                    style,
                    glyphs: placed,
                    pictures: Vec::new(),
                    x0: glyphs.offset(),
                    x1: glyphs.offset() + glyphs.advance(),
                    baseline: 0.0,
                    drawn: 0.0,
                    ascent: extent.ascent,
                    descent: extent.descent,
                    lines,
                    line: 0,
                });
            }
            PositionedLayoutItem::InlineBox(placed) => {
                let id = placed.id as usize;
                let Some(placeholder) = spec.placeholders.get(id) else {
                    continue;
                };
                let unit = spec.unit(placeholder.byte);
                boxes.push((id, clusters.len()));
                clusters.push((
                    Cluster {
                        start: unit,
                        end: unit + 1,
                        x: placed.x,
                        width: placed.width,
                        rtl: spec.rtl,
                        flags: PLACEHOLDER,
                        ascent: 0.0,
                        descent: 0.0,
                        run: u32::MAX,
                    },
                    placeholder.byte..placeholder.byte + OBJECT.len_utf8(),
                    None,
                ));
            }
        }
    }
    let start = range.start + base;
    let next = (range.end + base).min(limit);
    // The line's text stops before the break that ends it.
    let mut end = next;
    if ellipsis.is_none() && line.break_reason() == BreakReason::Explicit {
        let text = &spec.text[start..next];
        let kept = text
            .strip_suffix("\r\n")
            .or_else(|| text.strip_suffix(['\n', '\r', '\u{b}', '\u{c}', '\u{85}', '\u{2028}', '\u{2029}']))
            .unwrap_or(text);
        end = start + kept.len();
    }
    let hanging = metrics.hanging_advance;
    let hard_break = matches!(line.break_reason(), BreakReason::Explicit | BreakReason::None);
    // A justified line is as wide as its stretched spaces make it.
    let advance = if spec.align == 3 && !hard_break && ellipsis.is_none() {
        clusters.iter().map(|(cluster, ..)| cluster.width).sum::<f32>().max(metrics.advance)
    } else {
        metrics.advance
    };
    let mut row = Row {
        start,
        end,
        next,
        hard_break,
        left: if spec.rtl {
            metrics.offset + hanging
        } else {
            metrics.offset
        },
        width: (advance - hanging).max(0.0),
        natural: (metrics.advance - hanging).max(0.0),
        runs,
        clusters,
        boxes,
        ellipsized: false,
    };
    if spec.starts_left() {
        // A line without a glyph starts where the style at its start would put one.
        row.shift(lead.unwrap_or_else(|| spec.styles[spec.style_at(start) as usize].letter_spacing / 2.0));
    }
    row
}

impl Row {
    fn shift(&mut self, dx: f32) {
        self.left += dx;
        for run in &mut self.runs {
            run.x0 += dx;
            run.x1 += dx;
            for glyph in &mut run.glyphs {
                glyph.1 += dx;
            }
        }
        for (cluster, ..) in &mut self.clusters {
            cluster.x += dx;
        }
    }
}

impl Text {
    /// Keeps a font file as font `id`. Returns the family it is laid out as: `family`, or the
    /// name the file gives its first face.
    pub fn add_font(
        &mut self,
        id: u32,
        bytes: &[u8],
        family: Option<&str>,
    ) -> Result<String, TextError> {
        if bytes.is_empty() || bytes.len() > MAX_FONT_BYTES {
            return Err(TextError::Font("a font file holds 1 byte to 16 MiB"));
        }
        if self.fonts.contains_key(&id) {
            return Err(TextError::Font("the font is already held"));
        }
        if self.fonts.len() >= MAX_FONTS {
            return Err(TextError::Font("a view holds at most 64 fonts"));
        }
        let mut font = unpacked(bytes)?;
        without_hint_programs(&mut font);
        let blob = Blob::from(font);
        let mut probe = collection();
        let registered = probe.register_fonts(blob.clone(), None);
        let Some((first, faces)) = registered.first() else {
            return Err(TextError::Font("the bytes are not a font"));
        };
        if faces.is_empty() {
            return Err(TextError::Font("the font file holds no face"));
        }
        let family = match family {
            Some(family) if !family.is_empty() => family.to_owned(),
            _ => probe
                .family_name(*first)
                .filter(|name| !name.is_empty())
                .ok_or(TextError::Font("the font names no family"))?
                .to_owned(),
        };
        self.font_bytes += blob.len();
        self.fonts.insert(
            id,
            Font {
                blob,
                family: family.clone(),
            },
        );
        Ok(family)
    }

    pub fn remove_font(&mut self, id: u32) -> bool {
        match self.fonts.remove(&id) {
            Some(font) => {
                self.font_bytes -= font.blob.len();
                true
            }
            None => false,
        }
    }

    /// The fonts a text is laid out with, each under its family. A set keeps its fonts after
    /// the view lets go of them, as long as a text is shaped with it.
    pub fn open_set(&mut self, id: u32, fonts: &[u32]) -> Result<(), TextError> {
        if self.sets.contains_key(&id) {
            return Err(TextError::Font("the font set is already open"));
        }
        let mut collection = collection();
        for font in fonts {
            let held = self.fonts.get(font).ok_or(TextError::Stale("font", *font))?;
            collection.register_fonts(
                held.blob.clone(),
                Some(FontInfoOverride {
                    family_name: Some(&held.family),
                    ..FontInfoOverride::default()
                }),
            );
        }
        self.sets.insert(
            id,
            FontSet {
                context: FontContext {
                    collection,
                    source_cache: SourceCache::default(),
                },
            },
        );
        Ok(())
    }

    pub fn close_set(&mut self, id: u32) -> bool {
        self.sets.remove(&id).is_some()
    }

    /// Shapes a text with the fonts of `set`. Returns the code points no font of the set draws.
    pub fn shape(&mut self, id: u32, set: u32, spec: Spec) -> Result<&[u32], TextError> {
        if self.shaped.contains_key(&id) {
            return Err(TextError::Spec("the shaped text is already held"));
        }
        let fonts = self.sets.get_mut(&set).ok_or(TextError::Stale("font set", set))?;
        let boxes: Vec<(usize, usize)> = spec
            .placeholders
            .iter()
            .enumerate()
            .map(|(id, placeholder)| (placeholder.byte, id))
            .collect();
        let mut layout = build(
            &mut self.layouts,
            &mut fonts.context,
            &spec,
            &spec.text,
            Some(0),
            &spec.runs,
            &boxes,
        );
        // Unbroken, the text shows its widest line, its word starts and what no font draws.
        layout.break_all_lines(None);
        let mut max_width = 0.0_f32;
        let mut words = vec![0];
        let mut unresolved = Vec::new();
        for line in layout.lines() {
            max_width = max_width.max(line.metrics().advance);
            for run in line.runs() {
                for cluster in run.clusters() {
                    if cluster.is_word_boundary() {
                        words.push(spec.unit(cluster.text_range().start));
                    }
                    if cluster.glyphs().any(|glyph| glyph.id == 0) {
                        let bytes = cluster.text_range();
                        let text = &spec.text[bytes.clone()];
                        if !spec.placeholders.iter().any(|held| held.byte == bytes.start) {
                            unresolved.extend(
                                text.chars()
                                    .filter(|character| !invisible(*character))
                                    .map(u32::from),
                            );
                        }
                    }
                }
            }
        }
        words.push(spec.unit(spec.text.len()));
        words.sort_unstable();
        words.dedup();
        unresolved.sort_unstable();
        unresolved.dedup();
        let unlimited = spec.max_lines == 0;
        let min_width = if spec.max_lines == 1 || (unlimited && spec.ellipsis.is_some()) {
            max_width
        } else {
            layout.calculate_content_widths().min.min(max_width)
        };
        let styles: Rc<[Style]> = spec.styles.clone().into();
        let shaped = self.shaped.entry(id).or_insert(Shaped {
            spec,
            set,
            layout,
            styles,
            min_width,
            max_width,
            words: words.into(),
            unresolved,
            lines: HashMap::new(),
        });
        Ok(&shaped.unresolved)
    }

    pub fn release_shaped(&mut self, id: u32) -> bool {
        self.shaped.remove(&id).is_some()
    }

    /// Breaks shaped text `shaped` into lines `width` wide and keeps the result as paragraph
    /// `id`.
    pub fn arrange(&mut self, id: u32, shaped: u32, width: f32) -> Result<Rc<Paragraph>, TextError> {
        if self.paragraphs.contains_key(&id) {
            return Err(TextError::Spec("the paragraph is already held"));
        }
        if width.is_nan() || width < 0.0 {
            return Err(TextError::Spec("a paragraph is zero or more wide"));
        }
        let held = self.shaped.get_mut(&shaped).ok_or(TextError::Stale("shaped text", shaped))?;
        let fonts = self
            .sets
            .get_mut(&held.set)
            .ok_or(TextError::Stale("font set", held.set))?;
        let paragraph = Rc::new(arrange(&mut self.layouts, &mut fonts.context, held, width));
        self.paragraph_bytes += paragraph.bytes();
        self.paragraphs.insert(id, paragraph.clone());
        Ok(paragraph)
    }

    pub fn paragraph(&self, id: u32) -> Result<&Rc<Paragraph>, TextError> {
        self.paragraphs.get(&id).ok_or(TextError::Stale("paragraph", id))
    }

    pub fn release_paragraph(&mut self, id: u32) -> bool {
        match self.paragraphs.remove(&id) {
            Some(paragraph) => {
                self.paragraph_bytes -= paragraph.bytes();
                true
            }
            None => false,
        }
    }

    /// `[fonts, font bytes, font sets, shaped texts, paragraphs, paragraph bytes]`.
    pub fn stats(&self) -> [usize; 6] {
        [
            self.fonts.len(),
            self.font_bytes,
            self.sets.len(),
            self.shaped.len(),
            self.paragraphs.len(),
            self.paragraph_bytes,
        ]
    }
}

/// What the first font of a style says of itself, from a space shaped in that style.
fn style_lines(
    layouts: &mut LayoutContext<u32>,
    fonts: &mut FontContext,
    shaped: &mut Shaped,
    style: u32,
) -> FontLines {
    if let Some(lines) = shaped.lines.get(&style) {
        return *lines;
    }
    let mut layout = build(layouts, fonts, &shaped.spec, " ", None, &[(style, 1)], &[]);
    layout.break_all_lines(None);
    let size = shaped.spec.styles[style as usize].size;
    let lines = layout
        .lines()
        .next()
        .and_then(|line| line.runs().next().map(|run| FontLines::of(run.font_metrics(), size)))
        .unwrap_or_else(|| FontLines::of(&parley::FontMetrics::fallback(size), size));
    shaped.lines.insert(style, lines);
    lines
}

/// A short text of one style on one line: an ellipsis to measure, or a hyphen to draw.
fn single(
    layouts: &mut LayoutContext<u32>,
    fonts: &mut FontContext,
    spec: &Spec,
    text: &str,
    style: u32,
) -> Option<Row> {
    let mut layout = build(layouts, fonts, spec, text, None, &[(style, text.len())], &[]);
    layout.set_alignment(Alignment::Left, AlignmentOptions::default());
    layout.break_all_lines(None);
    let line = layout.lines().next()?;
    Some(row(&line, spec, 0, Some(0), None))
}

fn arrange(
    layouts: &mut LayoutContext<u32>,
    fonts: &mut FontContext,
    shaped: &mut Shaped,
    width: f32,
) -> Paragraph {
    let limit = if shaped.spec.max_lines == 0 {
        usize::MAX
    } else {
        shaped.spec.max_lines
    };
    let unlimited_ellipsis = shaped.spec.max_lines == 0 && shaped.spec.ellipsis.is_some();
    let advance = if width.is_finite() { width } else { f32::MAX };
    let mut rows: Vec<Row> = Vec::new();
    let mut overflow = false;
    if !shaped.spec.text.is_empty() {
        shaped.layout.set_alignment(
            shaped.spec.alignment(),
            AlignmentOptions {
                align_when_overflowing: false,
                last_line_alignment: None,
            },
        );
        let mut breaker = shaped.layout.break_lines();
        breaker.state_mut().set_layout_max_advance(advance);
        breaker.state_mut().set_line_max_advance(advance);
        let mut count = 0;
        while count < limit {
            match breaker.break_next() {
                Some(YieldData::LineBreak(_)) => count += 1,
                Some(YieldData::InlineBoxBreak(_)) => {
                    let x = breaker.state().line_x();
                    breaker.state_mut().append_inline_box_to_line(x, 0.0, 0.0);
                }
                Some(_) => {}
                None => break,
            }
        }
        overflow = !breaker.is_done();
        breaker.finish();
        let spec = &shaped.spec;
        rows = shaped
            .layout
            .lines()
            .map(|line| row(&line, spec, 0, None, None))
            .collect();
        // In a right-to-left paragraph the spaces a wrapped line ends with follow
        // left-to-right text on its right. SkParagraph lets them hang past the line; Parley
        // counts them as part of it.
        if spec.rtl && width.is_finite() {
            let share = match spec.align {
                0 | 5 => 0.0,
                2 => 0.5,
                _ => 1.0,
            };
            for row in rows.iter_mut().filter(|row| !row.hard_break) {
                let mut order: Vec<usize> = (0..row.clusters.len()).collect();
                order.sort_by_key(|&index| row.clusters[index].1.start);
                let mut right = row.left + row.width;
                let mut trailing = 0.0;
                for &index in order.iter().rev() {
                    let cluster = &row.clusters[index].0;
                    let spaces = cluster.flags & (WHITESPACE | NEWLINE | PLACEHOLDER) == WHITESPACE;
                    if !spaces || cluster.rtl || (cluster.x + cluster.width - right).abs() > 0.01 {
                        break;
                    }
                    trailing += cluster.width;
                    right = cluster.x;
                }
                if trailing > 0.0 {
                    row.shift(trailing * share);
                    row.width = (row.width - trailing).max(0.0);
                    row.natural = (row.natural - trailing).max(0.0);
                }
            }
        }
        // An ellipsis without a line limit ends the text at the first line the width breaks.
        if unlimited_ellipsis {
            if let Some(at) = rows.iter().position(|row| !row.hard_break) {
                overflow = true;
                rows.truncate(at + 1);
            }
        }
        // Lines past a line that takes the rest of the text.
        if overflow {
            rows.truncate(limit.min(rows.len()));
            // The empty line after a break that ends the text is no text cut off.
            if rows.last().is_some_and(|row| row.next >= spec.text.len()) {
                overflow = false;
            }
        }
    }

    // The last line of a text cut short ends in the ellipsis, as SkParagraph makes it: the
    // line takes the graphemes that fit the width, then gives them up from its end until
    // the ellipsis fits after them. A line a break ends takes no ellipsis.
    let ellipsis = shaped
        .spec
        .ellipsis
        .clone()
        .filter(|_| overflow && rows.last().is_some_and(|row| !row.hard_break));
    let mut marked = None;
    if let Some(ellipsis) = ellipsis {
        let last = rows.pop().unwrap();
        let mut logical = whole_ligatures(
            last.clusters
                .iter()
                .filter(|(cluster, ..)| cluster.flags & NEWLINE == 0)
                .map(|(cluster, bytes, _)| (bytes.clone(), cluster.width, cluster.flags & LIGATED != 0))
                .collect(),
        );
        let mut keep = logical.len();
        let mut used: f32 = logical.iter().map(|(_, width)| *width).sum();
        // Graphemes of the text after the line, up to a break or a placeholder, that still
        // fit the line.
        let mut rest: Vec<(Range<usize>, f32, bool)> = Vec::new();
        {
            let spec = &shaped.spec;
            let from = last.next;
            let after = &spec.text[from..];
            let mut to = from
                + after
                    .find(['\n', '\r', '\u{b}', '\u{c}', '\u{85}', '\u{2028}', '\u{2029}'])
                    .unwrap_or(after.len());
            for placeholder in &spec.placeholders {
                if (from..to).contains(&placeholder.byte) {
                    to = placeholder.byte;
                }
            }
            if to > from && used < advance {
                let runs: Vec<(u32, usize)> = spec
                    .runs
                    .iter()
                    .filter(|run| run.1 > from)
                    .map(|&(style, end)| (style, end.min(to) - from))
                    .collect();
                let mut layout = build(layouts, fonts, spec, &spec.text[from..to], Some(from), &runs, &[]);
                layout.set_alignment(Alignment::Left, AlignmentOptions::default());
                layout.break_all_lines(None);
                let read = layout.lines().next().map(|line| row(&line, spec, from, Some(to), None));
                if let Some(read) = read {
                    rest.extend(
                        read.clusters
                            .into_iter()
                            .map(|(cluster, bytes, _)| (bytes, cluster.width, cluster.flags & LIGATED != 0)),
                    );
                }
            }
        }
        for (bytes, width) in whole_ligatures(rest) {
            if used + width > advance + 0.001 {
                break;
            }
            used += width;
            keep += 1;
            logical.push((bytes, width));
        }
        let style_before = |spec: &Spec, keep: usize, logical: &[(Range<usize>, f32)]| {
            spec.style_at(if keep == 0 {
                last.start
            } else {
                logical[keep - 1].0.start
            })
        };
        let mut mark;
        loop {
            let style = style_before(&shaped.spec, keep, &logical);
            mark = single(layouts, fonts, &shaped.spec, &ellipsis, style);
            let wide = mark.as_ref().map_or(0.0, |row| row.natural);
            if keep == 0 || used + wide <= advance + 0.001 {
                break;
            }
            keep -= 1;
            used -= logical[keep].1;
        }
        let cut = if keep == 0 {
            last.start
        } else {
            logical[keep - 1].0.end
        };
        let spec = &shaped.spec;
        let mut cutoff = if cut > last.start {
            let text = &spec.text[last.start..cut];
            let mut runs: Vec<(u32, usize)> = spec
                .runs
                .iter()
                .filter(|run| run.1 > last.start)
                .map(|&(style, end)| (style, end.min(cut) - last.start))
                .collect();
            runs.dedup_by_key(|run| run.1);
            if runs.is_empty() {
                runs.push((spec.style_at(last.start), text.len()));
            }
            let boxes: Vec<(usize, usize)> = spec
                .placeholders
                .iter()
                .enumerate()
                .filter(|(_, placeholder)| (last.start..cut).contains(&placeholder.byte))
                .map(|(id, placeholder)| (placeholder.byte - last.start, id))
                .collect();
            let mut layout = build(layouts, fonts, spec, text, Some(last.start), &runs, &boxes);
            layout.set_alignment(Alignment::Left, AlignmentOptions::default());
            layout.break_all_lines(None);
            let read = layout.lines().next().map(|line| row(&line, spec, last.start, Some(cut), None));
            read
        } else {
            None
        }
        .unwrap_or(Row {
            start: last.start,
            end: last.start,
            next: last.start,
            hard_break: true,
            left: 0.0,
            width: 0.0,
            natural: 0.0,
            runs: Vec::new(),
            clusters: Vec::new(),
            boxes: Vec::new(),
            ellipsized: true,
        });
        // The ellipsis is a run of its own after the text, where the widths the text was
        // shaped with end. Its width is no part of the line's, only of the longest line's.
        let lead = cutoff.left;
        let wide = mark.as_ref().map_or(0.0, |row| row.natural);
        if let Some(mut mark) = mark {
            let unit = spec.unit(cut);
            for (cluster, ..) in &mut mark.clusters {
                cluster.flags |= ELLIPSIS;
                (cluster.start, cluster.end) = (unit, unit);
            }
            if spec.rtl {
                // Right-to-left text ends at its left: the ellipsis stands before the text.
                mark.shift(lead - mark.left);
                cutoff.shift(wide);
                cutoff.left = lead;
                mark.clusters.append(&mut cutoff.clusters);
                cutoff.clusters = mark.clusters;
            } else {
                mark.shift(lead + used - mark.left);
                cutoff.clusters.append(&mut mark.clusters);
            }
            let runs = cutoff.runs.len();
            for (_, _, run) in cutoff.clusters.iter_mut().filter(|(cluster, ..)| cluster.flags & ELLIPSIS != 0) {
                *run = run.map(|index| index + runs);
            }
            cutoff.runs.append(&mut mark.runs);
        }
        // The grapheme before the ellipsis answers for the room the ellipsis takes.
        if let Some((cluster, ..)) = cutoff
            .clusters
            .iter_mut()
            .find(|(cluster, bytes, _)| cluster.flags & ELLIPSIS == 0 && bytes.end == cut)
        {
            if cluster.rtl {
                cluster.x -= wide;
            }
            cluster.width += wide;
        }
        // Parley placed the line from zero: move it to where the paragraph aligns it.
        let free = if width.is_finite() { (width - used - wide).max(0.0) } else { 0.0 };
        if !spec.starts_left() {
            let target = if spec.align == 2 { free / 2.0 } else { free };
            cutoff.shift(target - cutoff.left);
        }
        cutoff.width = used;
        cutoff.natural = used;
        cutoff.start = cutoff.start.min(cut);
        cutoff.end = cut;
        cutoff.next = cut;
        cutoff.hard_break = true;
        cutoff.ellipsized = true;
        marked = Some(used + wide);
        rows.push(cutoff);
    }

    // A soft hyphen that ends a line shows as a hyphen after the line.
    let mut longest = rows.iter().map(|row| row.natural).fold(marked.unwrap_or(0.0), f32::max);
    if !shaped.spec.hyphens_hidden && shaped.spec.text.contains(SOFT_HYPHEN) {
        let last = rows.len().saturating_sub(1);
        for (index, line) in rows.iter_mut().enumerate() {
            let visible = shaped.spec.text[line.start..line.end].trim_end();
            if !visible.ends_with(SOFT_HYPHEN)
                || line.next >= shaped.spec.text.len()
                || (line.ellipsized && index == last)
            {
                continue;
            }
            let at = line.start + visible.len() - SOFT_HYPHEN.len_utf8();
            let style = shaped.spec.style_at(at);
            let Some(mut hyphen) = single(layouts, fonts, &shaped.spec, "-", style) else {
                continue;
            };
            let mark = hyphen.width;
            let x = if shaped.spec.rtl {
                line.left - mark
            } else {
                line.left + line.width
            };
            hyphen.shift(x - hyphen.left);
            // Drawn like the line's own glyphs, but no text to select or hit.
            line.runs.extend(hyphen.runs);
            longest = longest.max(line.width + mark);
        }
    }

    // Stack the lines.
    let spec = &shaped.spec;
    let default_style = spec.style_at(0);
    let strut = spec.strut.map(|strut| (strut, strut.style));
    let strut = strut.map(|(strut, style)| {
        let lines = style_lines(layouts, fonts, shaped, style);
        let held = &shaped.spec.styles[style as usize];
        let mut extent = if held.height.is_some() {
            if held.half_leading {
                let extra = (held.height.unwrap() * held.size - (lines.ascent + lines.descent)) / 2.0;
                Extent {
                    ascent: lines.ascent + extra,
                    descent: lines.descent + extra,
                    raw_ascent: lines.ascent,
                    raw_descent: lines.descent,
                }
            } else {
                let own = lines.ascent + lines.descent + lines.leading;
                let scale = if own == 0.0 {
                    held.height.unwrap()
                } else {
                    held.height.unwrap() * held.size / own
                };
                Extent {
                    ascent: lines.ascent * scale,
                    descent: lines.descent * scale,
                    raw_ascent: lines.ascent,
                    raw_descent: lines.descent,
                }
            }
        } else {
            Extent {
                ascent: lines.ascent,
                descent: lines.descent,
                raw_ascent: lines.ascent,
                raw_descent: lines.descent,
            }
        };
        let leading = strut.leading * held.size;
        extent.ascent += leading / 2.0;
        extent.descent += leading / 2.0;
        (extent, strut.force, leading)
    });
    let gap = strut.map_or(0.0, |(_, force, leading)| if force { leading / 2.0 } else { 0.0 });
    // The box of the strut is its font's, without the leading it adds to a line.
    let strut_box = strut.map(|(extent, _, leading)| Extent {
        ascent: extent.ascent - leading / 2.0,
        descent: extent.descent - leading / 2.0,
        ..extent
    });
    let strut = strut.map(|(extent, force, _)| (extent, force));
    let spec = &shaped.spec;
    let first_ascent = spec.height_behavior & 1 != 0;
    let last_descent = spec.height_behavior & 2 != 0;
    let adjust = |mut extent: Extent, first: bool, last: bool| {
        if first && first_ascent {
            extent.ascent = extent.raw_ascent;
        }
        if last && last_descent {
            extent.descent = extent.raw_descent;
        }
        match strut {
            Some((strut, true)) => {
                extent.ascent = strut.ascent;
                extent.descent = strut.descent;
            }
            Some((strut, false)) => {
                extent.ascent = extent.ascent.max(strut.ascent);
                extent.descent = extent.descent.max(strut.descent);
            }
            None => {}
        }
        extent
    };

    let mut paragraph = Paragraph {
        styles: shaped.styles.clone(),
        height: 0.0,
        alphabetic: 0.0,
        ideographic: 0.0,
        min_width: shaped.min_width,
        max_width: shaped.max_width,
        longest,
        overflow,
        unresolved: shaped.unresolved.len() as u32,
        length: shaped.spec.unit(shaped.spec.text.len()),
        lines: Vec::with_capacity(rows.len()),
        clusters: Vec::new(),
        runs: Vec::new(),
        boxes: Vec::new(),
        words: shaped.words.clone(),
        strut: strut_box,
    };
    // Lines without a glyph take the height of the style at their start.
    let empty_styles: Vec<u32> = rows
        .iter()
        .filter(|row| row.runs.is_empty())
        .map(|row| spec.style_at(row.start.min(spec.text.len().saturating_sub(1))))
        .chain(rows.is_empty().then_some(default_style))
        .collect();
    let mut empty_lines: HashMap<u32, FontLines> = HashMap::new();
    for style in empty_styles {
        let lines = style_lines(layouts, fonts, shaped, style);
        empty_lines.insert(style, lines);
    }
    let spec = &shaped.spec;
    let empty_extent = |style: u32| {
        let held = &spec.styles[style as usize];
        empty_lines.get(&style).copied().unwrap_or_default().extent(held.size, held)
    };

    let count = rows.len();
    let mut top = 0.0_f32;
    let mut placed: Vec<(usize, Boxed)> = Vec::new();
    // What the line before asked, and what it took.
    let mut before: Option<(Extent, Extent)> = None;
    for (index, mut row) in rows.into_iter().enumerate() {
        let mut extent = Extent::default();
        if row.runs.is_empty() {
            extent = empty_extent(spec.style_at(row.start.min(spec.text.len().saturating_sub(1))));
        }
        for run in &row.runs {
            extent.include(run.lines.extent(run.size, &spec.styles[run.style as usize]));
        }
        // A placeholder sits on the text of its line, and the line grows to hold it.
        let mut held: Vec<(usize, usize, f32, f32)> = Vec::new();
        for &(id, cluster) in &row.boxes {
            let placeholder = &spec.placeholders[id];
            let height = placeholder.height;
            let shift = if placeholder.ideographic {
                extent.descent / 2.0
            } else {
                0.0
            };
            let (ascent, descent) = match placeholder.alignment {
                0 => (
                    placeholder.baseline_offset - shift,
                    shift + height - placeholder.baseline_offset,
                ),
                1 => (height - shift, shift),
                2 => (-shift, shift + height),
                3 => (extent.ascent, height - extent.ascent),
                4 => (height - extent.descent, extent.descent),
                _ => {
                    let middle = (extent.ascent - extent.descent) / 2.0;
                    (height / 2.0 + middle, height / 2.0 - middle)
                }
            };
            extent.include(Extent {
                ascent,
                descent,
                raw_ascent: ascent,
                raw_descent: descent,
            });
            held.push((id, cluster, ascent, descent));
        }
        // What the runs and placeholders of the line ask, before the strut and the height
        // behavior: the ascent and descent SkParagraph reports of a line.
        let mut asked = extent;
        let mut extent = adjust(extent, index == 0, index + 1 == count);
        // The empty line after a break that ends the text is as tall as the line before it,
        // whatever that line held and whether or not it kept its font's ascent.
        if let Some((asked_before, taken)) = before.filter(|_| row.runs.is_empty() && row.start >= spec.text.len()) {
            asked = asked_before;
            extent = adjust(taken, false, true);
        }
        before = Some((asked, extent));
        let multiplied = spec.styles[spec.style_at(row.start) as usize]
            .height
            .is_some_and(|height| height > 0.0);
        let bare = if multiplied {
            (asked.raw_ascent, asked.raw_descent)
        } else {
            (asked.ascent, asked.descent)
        };
        // SkParagraph gives a line a whole height and moves its baseline by what that adds.
        let (height, shift) = whole(&extent);
        let baseline = top + extent.ascent + shift;
        let drawn = top + (extent.ascent + 0.5).floor();
        if index == 0 {
            paragraph.alphabetic = extent.ascent;
            paragraph.ideographic = extent.ascent + extent.descent;
        }
        for (id, cluster, ascent, descent) in held {
            let entry = &mut row.clusters[cluster].0;
            entry.ascent = ascent;
            entry.descent = descent;
            placed.push((
                id,
                Boxed {
                    x: entry.x,
                    y: baseline - ascent,
                    width: entry.width,
                    height: ascent + descent,
                    rtl: entry.rtl,
                },
            ));
        }
        let clusters = paragraph.clusters.len();
        let runs = paragraph.runs.len();
        let line = paragraph.lines.len() as u32;
        let visible = spec.text[row.start..row.end].trim_end().len();
        paragraph.clusters.extend(row.clusters.into_iter().map(|(mut cluster, _, run)| {
            cluster.run = run.map_or(u32::MAX, |index| (runs + index) as u32);
            cluster
        }));
        for mut run in row.runs {
            run.baseline = baseline;
            run.drawn = drawn;
            run.line = line;
            for glyph in &mut run.glyphs {
                glyph.2 += drawn;
            }
            // Glyph positions are final here.
            let color = spec.styles[run.style as usize].color;
            split_pictures(&mut run, color);
            paragraph.runs.push(run);
        }
        paragraph.lines.push(Line {
            start: spec.unit(row.start),
            end: spec.unit(row.end),
            end_visible: spec.unit(row.start + visible),
            next: spec.unit(row.next),
            // As SkParagraph reports it: a break in the text, the end of the text, or an
            // ellipsis. A line limit alone cuts the text at a soft break.
            hard_break: row.hard_break || row.ellipsized || row.next >= spec.text.len(),
            top,
            baseline,
            ascent: asked.ascent,
            descent: asked.descent,
            whole: height,
            shift,
            gap,
            bare,
            left: row.left,
            width: row.width,
            clusters: clusters..paragraph.clusters.len(),
            runs: runs..paragraph.runs.len(),
        });
        top += height;
    }
    placed.sort_by_key(|(id, _)| *id);
    paragraph.boxes = placed.into_iter().map(|(_, boxed)| boxed).collect();
    paragraph.height = top;
    if paragraph.lines.is_empty() {
        // SkParagraph sizes a paragraph without text apart from a line: the height multiplier
        // scales against the whole height of the font, the leading stays between ascent and
        // descent, and the strut's own style says how the extra height is shared.
        let held = &spec.styles[default_style as usize];
        let lines = empty_lines.get(&default_style).copied().unwrap_or_default();
        let (mut ascent, mut descent, mut leading) = (lines.ascent, lines.descent, lines.leading);
        let forced = matches!(strut, Some((_, true)));
        if let Some(height) = held.height.filter(|_| !forced) {
            let own = f64::from(ascent + descent + leading).round() as f32;
            let wanted = height * held.size;
            if spec.strut.is_some_and(|strut| spec.styles[strut.style as usize].half_leading) {
                leading += wanted - own;
            } else if own > 0.0 {
                ascent *= wanted / own;
                descent *= wanted / own;
                leading *= wanted / own;
            }
        }
        if first_ascent {
            ascent = lines.ascent;
        }
        if last_descent {
            descent = lines.descent;
        }
        match strut {
            Some((strut, true)) => {
                // The strut's extent holds half its leading on each side.
                (ascent, descent, leading) = (strut.ascent, strut.descent, 0.0);
            }
            Some((strut, false)) => {
                ascent = ascent.max(strut.ascent);
                descent = descent.max(strut.descent);
            }
            None => {}
        }
        paragraph.height = f64::from(ascent + descent + leading).round() as f32;
        paragraph.alphabetic = ascent + leading / 2.0;
        paragraph.ideographic = ascent + descent + leading;
    }
    paragraph
}

/// Graphemes and their widths in text order, with a ligature as one: SkParagraph keeps or
/// gives up the glyph of a ligature whole. The flag marks a later part of a ligature.
fn whole_ligatures(mut parts: Vec<(Range<usize>, f32, bool)>) -> Vec<(Range<usize>, f32)> {
    parts.sort_by_key(|(bytes, ..)| bytes.start);
    let mut joined: Vec<(Range<usize>, f32)> = Vec::with_capacity(parts.len());
    for (bytes, width, ligated) in parts {
        match joined.last_mut().filter(|_| ligated) {
            Some(whole) => {
                whole.0.end = bytes.end;
                whole.1 += width;
            }
            None => joined.push((bytes, width)),
        }
    }
    joined
}

/// The height SkParagraph gives a line, a whole number, and how far that moves the baseline
/// from where the ascent alone puts it. The baselines of a paragraph are those of its first
/// line before the move.
fn whole(extent: &Extent) -> (f32, f32) {
    let own = extent.ascent + extent.descent;
    let height = f64::from(own).round() as f32;
    (height, height - own)
}

/// A rectangle of text and the direction of the text in it.
pub type TextBox = Boxed;

/// A position in the text and the side of it a caret sits on.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Position {
    pub offset: u32,
    /// The caret belongs to the text before the offset.
    pub upstream: bool,
}

/// A grapheme and the box it takes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Grapheme {
    pub start: u32,
    pub end: u32,
    pub bounds: Boxed,
    pub ellipsis: bool,
}

impl Paragraph {
    /// What the paragraph keeps, roughly, for the budget of a view.
    pub fn bytes(&self) -> usize {
        let glyphs: usize = self
            .runs
            .iter()
            .map(|run| {
                run.glyphs.len() * 12
                    + run.pictures.len() * std::mem::size_of::<Picture>()
                    + run.coords.len() * 2
            })
            .sum();
        std::mem::size_of::<Self>()
            + self.lines.len() * std::mem::size_of::<Line>()
            + self.clusters.len() * std::mem::size_of::<Cluster>()
            + self.runs.len() * std::mem::size_of::<GlyphRun>()
            + self.boxes.len() * std::mem::size_of::<Boxed>()
            + glyphs
    }

    /// A reason this renderer cannot draw the paragraph as its styles ask.
    pub fn unsupported(&self) -> Option<&'static str> {
        self.runs
            .iter()
            .find_map(|run| self.styles[run.style as usize].unsupported)
    }

    fn line_clusters(&self, line: &Line) -> &[Cluster] {
        &self.clusters[line.clusters.clone()]
    }

    /// `height`: 0 the run's own box, 5 the strut, anything else the line. As SkParagraph
    /// answers: the strut stands on the baseline before the whole line height moved it, a
    /// paragraph without a strut answers with the part of the line each run takes, and the
    /// line starts as far down as the baseline moved.
    fn vertical(&self, line: &Line, cluster: &Cluster, height: u8) -> (f32, f32) {
        match (height, self.strut) {
            (0, _) => (line.baseline - cluster.ascent, line.baseline + cluster.descent),
            (5, Some(strut)) => {
                let unmoved = line.baseline - line.shift;
                (unmoved - strut.ascent, unmoved + strut.descent)
            }
            (5, None) => match self.runs.get(cluster.run as usize) {
                Some(run) => (line.baseline - run.ascent, line.baseline + run.descent),
                None if cluster.flags & PLACEHOLDER != 0 => {
                    (line.baseline - cluster.ascent, line.baseline + cluster.descent)
                }
                // The break of a line without text.
                None => (line.baseline - line.ascent, line.baseline + line.descent),
            },
            _ => (line.top + line.shift, line.top + line.height()),
        }
    }

    /// Whether two runs draw with one font at one size and line height: SkParagraph joins
    /// the boxes of neighbors only then, and never a placeholder's.
    fn one_font(&self, left: u32, right: u32) -> bool {
        if left == right {
            return left != u32::MAX;
        }
        let (Some(left), Some(right)) = (self.runs.get(left as usize), self.runs.get(right as usize)) else {
            return false;
        };
        left.font == right.font
            && left.size == right.size
            && left.coords == right.coords
            && self.styles[left.style as usize].height == self.styles[right.style as usize].height
    }

    /// A stand-in for the break of a line that holds no grapheme for it: as tall as the text
    /// the line ends with, or as the line where it has none.
    fn unseen_break(&self, line: &Line) -> Cluster {
        let ended = self
            .line_clusters(line)
            .iter()
            .filter(|cluster| cluster.flags & (ELLIPSIS | PLACEHOLDER) == 0)
            .max_by_key(|cluster| cluster.end);
        Cluster {
            start: line.end,
            end: line.next,
            x: line.left,
            width: 0.0,
            rtl: false,
            flags: NEWLINE | WHITESPACE,
            ascent: ended.map_or(line.bare.0, |cluster| cluster.ascent),
            descent: ended.map_or(line.bare.1, |cluster| cluster.descent),
            run: ended.map_or(u32::MAX, |cluster| cluster.run),
        }
    }

    /// The boxes that cover UTF-16 range `start..end`, line by line in visual order.
    pub fn boxes_for(&self, start: u32, end: u32, height: u8, widest: bool) -> Vec<TextBox> {
        let mut boxes: Vec<TextBox> = Vec::new();
        if start >= end {
            return boxes;
        }
        for line in &self.lines {
            if line.next <= start && line.next != line.start {
                continue;
            }
            if line.start >= end {
                break;
            }
            let first = boxes.len();
            // The run of the cluster the last box ends with.
            let mut joined: Option<u32> = None;
            for cluster in self.line_clusters(line) {
                if cluster.flags & ELLIPSIS != 0 || cluster.end <= start || cluster.start >= end {
                    continue;
                }
                // A grapheme the range touches is covered whole. A line break is a box of
                // no width where its line ends.
                let (x0, x1) = (cluster.x, cluster.x + cluster.width);
                let (y0, y1) = self.vertical(line, cluster, height);
                let alike = joined.is_some_and(|run| self.one_font(run, cluster.run));
                joined = Some(cluster.run);
                let joins = alike && boxes[first..].last().is_some_and(|last| {
                    last.rtl == cluster.rtl
                        && (last.x + last.width - x0).abs() < 0.01
                        && (last.y - y0).abs() < 0.01
                        && (last.y + last.height - y1).abs() < 0.01
                });
                if joins {
                    boxes.last_mut().unwrap().width = x1 - boxes.last().unwrap().x;
                } else {
                    boxes.push(TextBox {
                        x: x0,
                        y: y0,
                        width: x1 - x0,
                        height: y1 - y0,
                        rtl: cluster.rtl,
                    });
                }
            }
            // A break the range runs over shows where its line starts when no grapheme of
            // the line stands for it: on an empty line, and in a right-to-left paragraph.
            let broken = line.next > line.end && start <= line.end && end > line.end;
            let shown = self.line_clusters(line).iter().any(|cluster| cluster.flags & NEWLINE != 0);
            if broken && !shown {
                let (y0, y1) = self.vertical(line, &self.unseen_break(line), height);
                boxes.insert(
                    first,
                    TextBox {
                        x: line.left,
                        y: y0,
                        width: 0.0,
                        height: y1 - y0,
                        rtl: false,
                    },
                );
            }
            if widest && boxes.len() > first {
                let right = self.longest.max(line.left + line.width);
                let leftmost = &mut boxes[first];
                let extra = leftmost.x.max(0.0);
                leftmost.x -= extra;
                leftmost.width += extra;
                let rightmost = boxes.last_mut().unwrap();
                rightmost.width = rightmost.width.max(right - rightmost.x);
            }
        }
        boxes
    }

    fn line_at(&self, y: f32) -> Option<&Line> {
        self.lines
            .iter()
            .find(|line| y < line.top + line.height())
            .or(self.lines.last())
    }

    /// The text position nearest a point.
    pub fn position_at(&self, x: f32, y: f32) -> Position {
        let Some(line) = self.line_at(y) else {
            return Position {
                offset: 0,
                upstream: false,
            };
        };
        let clusters: Vec<&Cluster> = self
            .line_clusters(line)
            .iter()
            .filter(|cluster| cluster.flags & (ELLIPSIS | NEWLINE) == 0)
            .collect();
        let (Some(first), Some(last)) = (clusters.first(), clusters.last()) else {
            return Position {
                offset: line.end_visible,
                upstream: false,
            };
        };
        let before = |cluster: &Cluster| Position {
            offset: cluster.start,
            upstream: false,
        };
        let after = |cluster: &Cluster| Position {
            offset: cluster.end,
            upstream: true,
        };
        if x <= first.x {
            return if first.rtl { after(first) } else { before(first) };
        }
        if x >= last.x + last.width {
            return if last.rtl { before(last) } else { after(last) };
        }
        let cluster = clusters
            .iter()
            .find(|cluster| x < cluster.x + cluster.width)
            .unwrap_or(last);
        // A caret never sits inside a grapheme: the nearer side of it wins.
        let left = x < cluster.x + cluster.width / 2.0;
        if left != cluster.rtl {
            before(cluster)
        } else {
            after(cluster)
        }
    }

    /// The grapheme that holds UTF-16 offset `offset`, with its own box.
    pub fn grapheme_at(&self, offset: u32) -> Option<Grapheme> {
        for line in &self.lines {
            if offset < line.start || offset >= line.next {
                continue;
            }
            for cluster in self.line_clusters(line) {
                if cluster.flags & ELLIPSIS != 0 || offset < cluster.start || offset >= cluster.end {
                    continue;
                }
                let (y0, y1) = self.vertical(line, cluster, 0);
                return Some(Grapheme {
                    start: cluster.start,
                    end: cluster.end,
                    bounds: Boxed {
                        x: cluster.x,
                        y: y0,
                        width: cluster.width,
                        height: y1 - y0,
                        rtl: cluster.rtl,
                    },
                    ellipsis: false,
                });
            }
            // The break of a line without a glyph: a box of no width at the line's start.
            if offset >= line.end && line.next > line.end {
                let (y0, y1) = self.vertical(line, &self.unseen_break(line), 0);
                return Some(Grapheme {
                    start: line.end,
                    end: line.next,
                    bounds: Boxed {
                        x: line.left,
                        y: y0,
                        width: 0.0,
                        height: y1 - y0,
                        rtl: false,
                    },
                    ellipsis: false,
                });
            }
        }
        None
    }

    /// The UTF-16 range SkParagraph reports of line `index`. A break that ends the text
    /// belongs to its line, and the empty line after it starts where that break does.
    pub fn reported(&self, index: usize) -> (u32, u32) {
        let line = &self.lines[index];
        let last = index + 1 == self.lines.len();
        let ends_text = |line: &Line| line.next > line.end && line.next == self.length;
        if ends_text(line) {
            return (line.start, line.next);
        }
        if last && line.start == line.end && index > 0 && ends_text(&self.lines[index - 1]) {
            return (self.lines[index - 1].end, line.end);
        }
        (line.start, line.end)
    }

    /// The grapheme nearest a point.
    pub fn grapheme_near(&self, x: f32, y: f32) -> Option<Grapheme> {
        let position = self.position_at(x, y);
        let offset = if position.upstream {
            position.offset.checked_sub(1)?
        } else {
            position.offset
        };
        self.grapheme_at(offset)
    }

    /// The word around `offset`: from the last word boundary at or before it to the next.
    pub fn word_at(&self, offset: u32) -> (u32, u32) {
        let mut start = 0;
        let mut end = 0;
        for &word in self.words.iter() {
            if word <= offset {
                start = word;
                end = word;
            } else {
                end = word;
                break;
            }
        }
        (start, end)
    }

    /// The line that holds `offset`, break included.
    pub fn line_of(&self, offset: u32) -> Option<usize> {
        self.lines
            .iter()
            .position(|line| offset >= line.start && offset < line.next)
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn font(name: &str) -> Vec<u8> {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../..");
        let path = match name {
            "roboto" => "sample/urivf-testbed-app-3/assets/fonts/Roboto-regular.ttf",
            "roboto-bold" => "sample/urivf-testbed-app-3/assets/fonts/Roboto-bold.ttf",
            "korean" => "Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoSansKR.ttf",
            "hebrew" => "Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoSansHebrew.ttf",
            "arabic" => "Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoNaskhArabic-Regular.ttf",
            "emoji" => "Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoColorEmoji.ttf",
            // Layers of simple shapes, from `color-layers.mjs` beside it.
            "color" => "Urivf/tests/fonts/ColorLayers.ttf",
            // Roboto with the glyphs of "Urivf abc", packed with fontTools.
            "woff2" => "Urivf/tests/fonts/Roboto-subset.woff2",
            "woff" => "Urivf/tests/fonts/Roboto-subset.woff",
            other => panic!("unknown test font {other}"),
        };
        std::fs::read(format!("{root}/{path}")).unwrap()
    }

    /// A description as the SDK writes it, for one style over the whole text.
    pub struct Input {
        pub text: String,
        pub families: Vec<&'static str>,
        pub size: f64,
        pub rtl: bool,
        pub align: f64,
        pub max_lines: f64,
        pub ellipsis: Option<&'static str>,
        pub height: f64,
        pub word_spacing: f64,
        /// A strut of the first style: its leading as a multiple of the size, and whether
        /// it sets the height of every line.
        pub strut: Option<(f64, bool)>,
        pub decoration: f64,
        pub placeholders: Vec<[f64; 6]>,
        /// More styles, each `(end in UTF-16, size, color)`, after the first.
        pub runs: Vec<(f64, f64, f64)>,
        /// What the SDK says of the foreground paint of every style: a refusal, or eight and
        /// the index of its blend mode.
        pub paint: f64,
    }

    impl Input {
        pub fn new(text: &str, families: &[&'static str]) -> Self {
            Self {
                text: text.to_owned(),
                families: families.to_vec(),
                size: 20.0,
                rtl: false,
                align: 4.0,
                max_lines: 0.0,
                ellipsis: None,
                height: f64::NAN,
                word_spacing: 0.0,
                strut: None,
                decoration: 0.0,
                placeholders: Vec::new(),
                runs: Vec::new(),
                paint: 0.0,
            }
        }

        pub fn spec(&self) -> Spec {
            let mut strings: Vec<String> = self.families.iter().map(|name| name.to_string()).collect();
            let ellipsis = self.ellipsis.map(|ellipsis| {
                strings.push(ellipsis.to_owned());
                (strings.len() - 1) as f64
            });
            strings.push("wght".to_owned());
            let weight = (strings.len() - 1) as f64;
            let units = self.text.encode_utf16().count() as f64;
            let sizes: Vec<(f64, f64, f64)> = if self.runs.is_empty() {
                vec![(units, self.size, f64::from(0xff00_0000_u32))]
            } else {
                self.runs.clone()
            };
            let mut numbers = vec![
                f64::from(u8::from(self.rtl)),
                self.align,
                self.max_lines,
                ellipsis.unwrap_or(-1.0),
                0.0,
                0.0,
                if self.strut.is_some() { 0.0 } else { -1.0 },
                self.strut.map_or(0.0, |strut| strut.0),
                self.strut.map_or(0.0, |strut| f64::from(u8::from(strut.1))),
                sizes.len() as f64,
                sizes.len() as f64,
                self.placeholders.len() as f64,
                0.0,
                0.0,
                0.0,
                0.0,
            ];
            let families = self.families.len() as f64;
            for &(_, size, color) in &sizes {
                numbers.extend([
                    color,
                    0.0,
                    size,
                    400.0,
                    0.0,
                    0.0,
                    self.word_spacing,
                    self.height,
                    0.0,
                    self.decoration,
                    f64::NAN,
                    1.0,
                    0.0,
                    -1.0,
                    0.0,
                    families,
                    0.0,
                    0.0,
                    families,
                    1.0,
                    0.0,
                    0.0,
                    f64::NAN,
                    self.paint,
                ]);
            }
            for (index, &(end, ..)) in sizes.iter().enumerate() {
                numbers.extend([index as f64, end]);
            }
            for placeholder in &self.placeholders {
                numbers.extend(placeholder);
            }
            numbers.extend((0..self.families.len()).map(|index| index as f64));
            numbers.extend([weight, 400.0]);
            Spec::parse(&self.text, &strings.join("\0"), &numbers).unwrap()
        }
    }

    pub fn store(fonts: &[&str]) -> Text {
        let mut text = Text::default();
        let ids: Vec<u32> = (1..=fonts.len() as u32).collect();
        for (id, name) in ids.iter().zip(fonts) {
            text.add_font(*id, &font(name), None).unwrap();
        }
        text.open_set(1, &ids).unwrap();
        text
    }

    pub fn laid(text: &mut Text, input: &Input, width: f32) -> Rc<Paragraph> {
        let shaped = text.shaped.len() as u32 + 1;
        text.shape(shaped, 1, input.spec()).unwrap();
        let id = text.paragraphs.len() as u32 + 1;
        text.arrange(id, shaped, width).unwrap()
    }

    const ROBOTO: &[&str] = &["Roboto"];

    fn near(left: f32, right: f32) -> bool {
        (left - right).abs() < 0.01
    }

    #[test]
    fn a_font_is_held_under_its_own_family_or_the_one_given() {
        let mut text = Text::default();
        assert_eq!(text.add_font(1, &font("roboto"), None).unwrap(), "Roboto");
        assert_eq!(text.add_font(2, &font("roboto-bold"), Some("Brand")).unwrap(), "Brand");
        assert_eq!(text.add_font(2, &font("roboto"), None), Err(TextError::Font("the font is already held")));
        assert_eq!(text.add_font(3, b"not a font", None), Err(TextError::Font("the bytes are not a font")));
        assert_eq!(text.stats()[0], 2);
        assert!(text.remove_font(2));
        assert_eq!(text.stats()[..2], [1, font("roboto").len()]);
        assert_eq!(text.open_set(1, &[2]), Err(TextError::Stale("font", 2)));
    }

    #[test]
    fn a_packed_web_font_is_unpacked_when_it_is_added() {
        let mut plain = store(&["roboto"]);
        let mut input = Input::new("Urivf abc", ROBOTO);
        input.size = 16.0;
        let wanted = laid(&mut plain, &input, 300.0);
        for packed in ["woff2", "woff"] {
            let mut text = Text::default();
            let file = font(packed);
            assert_eq!(text.add_font(1, &file, None).unwrap(), "Roboto", "{packed}");
            // The font is held unpacked, and counted as it is held.
            assert!(text.stats()[1] > file.len(), "{packed}");
            text.open_set(1, &[1]).unwrap();
            let laid = laid(&mut text, &input, 300.0);
            assert_eq!(laid.unresolved, 0, "{packed}");
            assert!(near(laid.lines[0].width, wanted.lines[0].width), "{packed}");
            assert!(!laid.runs[0].glyphs.is_empty());

            let mut cut = file.clone();
            cut.truncate(file.len() / 2);
            assert_eq!(
                text.add_font(2, &cut, None),
                Err(TextError::Font("the packed font file is damaged")),
                "{packed}"
            );
            // A header that promises more than a font may hold is refused before unpacking.
            let mut large = file;
            large[16..20].copy_from_slice(&(MAX_FONT_BYTES as u32 + 1).to_be_bytes());
            assert_eq!(
                text.add_font(2, &large, None),
                Err(TextError::Font("a packed font file unpacks to at most 16 MiB")),
                "{packed}"
            );
        }
    }

    #[test]
    fn a_font_is_held_without_its_hint_programs() {
        // Roboto carries hint programs, which swash would run in place of the automatic
        // hinter SkParagraph's light hinting uses.
        let file = font("roboto");
        let own = FontRef::new(&file).unwrap();
        assert!(own.outline_glyphs().prefer_interpreter());
        let mut held = file.clone();
        without_hint_programs(&mut held);
        let kept = FontRef::new(&held).unwrap();
        assert!(!kept.outline_glyphs().prefer_interpreter());
        // Two lengths and one count are all that changed: the font measures what it did.
        assert_eq!(held.len(), file.len());
        let changed = held.iter().zip(&file).filter(|(left, right)| left != right).count();
        assert!((1..=10).contains(&changed), "{changed}");
        let (size, place) = (Size::new(20.0), LocationRef::default());
        assert_eq!(kept.metrics(size, place).ascent, own.metrics(size, place).ascent);
        for glyph in [40, 72, 300].map(GlyphId::new) {
            assert_eq!(
                kept.glyph_metrics(size, place).advance_width(glyph),
                own.glyph_metrics(size, place).advance_width(glyph)
            );
        }
        // A view holds its fonts that way.
        let mut text = store(&["roboto"]);
        let laid = laid(&mut text, &Input::new("Hinted", ROBOTO), 300.0);
        let run = &laid.runs[0];
        let drawn = FontRef::from_index(run.font.data.as_ref(), run.font.index).unwrap();
        assert!(!drawn.outline_glyphs().prefer_interpreter());

        // Bytes that end early, or that point outside the file, are left as they are.
        for cut in [0, 3, 5, 12, 20] {
            let mut short = file[..cut].to_vec();
            without_hint_programs(&mut short);
            assert_eq!(short, file[..cut]);
        }
        let mut many = b"ttcf\0\x01\0\0\xff\xff\xff\xff\xff\xff\xff\xf0\0\0\0\x10\0\0\0\0\xff\xff".to_vec();
        let before = many.clone();
        without_hint_programs(&mut many);
        assert_eq!(many, before);
    }

    #[test]
    fn a_line_takes_the_height_of_its_font_and_its_width_decides_the_breaks() {
        let mut text = store(&["roboto"]);
        let input = Input::new("Hello wide world", ROBOTO);
        let whole = laid(&mut text, &input, 1000.0);
        assert_eq!(whole.lines.len(), 1);
        let line = &whole.lines[0];
        // Roboto: ascent 1900, descent 500 of 2048 units, no line gap. The 23.4375 that makes
        // is a line of 23, as SkParagraph rounds it, and the baseline moves up by the rest.
        let ascent = 20.0 * 1900.0 / 2048.0;
        assert!(near(line.ascent, ascent), "{line:?}");
        assert!(near(line.descent, 20.0 * 500.0 / 2048.0), "{line:?}");
        assert!(near(line.baseline, line.top + line.ascent - 0.4375));
        assert_eq!((whole.height, line.height()), (23.0, 23.0));
        // The glyphs stand on a whole unit, the ascent of 18.55 rounded, as SkParagraph draws
        // them. The box of the run and the lines under it keep the baseline the line reports.
        assert_eq!((whole.runs[0].drawn, whole.runs[0].glyphs[0].2), (19.0, 19.0));
        assert_eq!(whole.runs[0].baseline, line.baseline);
        // The baselines of the paragraph are those of the first line before the move.
        assert!(near(whole.alphabetic, ascent));
        assert!(near(whole.ideographic, 23.4375));
        assert!(near(whole.longest, line.width) && near(whole.max_width, line.width));
        assert_eq!((line.start, line.end, line.next), (0, 16, 16));
        assert!(line.hard_break);

        let narrow = text.arrange(9, 1, whole.max_width * 0.75).unwrap();
        assert_eq!(narrow.lines.len(), 2);
        assert_eq!((narrow.lines[0].start, narrow.lines[0].end), (0, 11));
        assert_eq!((narrow.lines[1].start, narrow.lines[1].end), (11, 16));
        // The space the first line ends in is not part of its width.
        assert_eq!(narrow.lines[0].end_visible, 10);
        assert!(narrow.lines[0].width < whole.max_width * 0.75);
        assert!(!narrow.lines[0].hard_break && narrow.lines[1].hard_break);
        assert!(near(narrow.lines[1].top, narrow.lines[0].height()));
        assert!(near(narrow.height, whole.height * 2.0));
        assert_eq!(narrow.runs.last().unwrap().drawn, 23.0 + 19.0);
        // Both widths came from one shaping.
        assert_eq!(text.stats()[3..5], [1, 2]);
        assert!(narrow.min_width < narrow.max_width);
    }

    #[test]
    fn line_breaks_and_an_empty_text_keep_their_lines() {
        let mut text = store(&["roboto"]);
        let broken = laid(&mut text, &Input::new("a\n\nb\n", ROBOTO), 500.0);
        let lines: Vec<(u32, u32, u32)> =
            broken.lines.iter().map(|line| (line.start, line.end, line.next)).collect();
        assert_eq!(lines, [(0, 1, 2), (2, 2, 3), (3, 4, 5), (5, 5, 5)]);
        assert!(broken.lines.iter().all(|line| line.hard_break));
        let height = broken.lines[0].height();
        assert!(broken.lines.iter().all(|line| near(line.height(), height)));
        assert_eq!(broken.line_of(2), Some(1));
        assert_eq!(broken.line_of(4), Some(2));
        assert_eq!(broken.line_of(5), None);

        let empty = laid(&mut text, &Input::new("", ROBOTO), 500.0);
        assert!(empty.lines.is_empty());
        assert!(near(empty.height, height));
        assert!(near(empty.alphabetic, broken.alphabetic));
    }

    #[test]
    fn alignment_places_a_line_in_the_width() {
        let mut text = store(&["roboto"]);
        let mut input = Input::new("abc ", ROBOTO);
        let left = laid(&mut text, &input, 300.0);
        let width = left.lines[0].width;
        assert!(near(left.lines[0].left, 0.0));
        input.align = 2.0;
        let center = laid(&mut text, &input, 300.0);
        assert!(near(center.lines[0].left, (300.0 - width) / 2.0), "{:?}", center.lines[0]);
        assert!(near(center.clusters[0].x, center.lines[0].left));
        assert!(near(center.runs[0].glyphs[0].1, center.lines[0].left));
        input.align = 1.0;
        let right = laid(&mut text, &input, 300.0);
        assert!(near(right.lines[0].left, 300.0 - width));
    }

    #[test]
    fn a_height_multiplier_scales_the_line_and_keeps_the_baseline_ratio() {
        let mut text = store(&["roboto"]);
        let mut input = Input::new("tall", ROBOTO);
        input.height = 2.0;
        let tall = laid(&mut text, &input, 300.0);
        let line = &tall.lines[0];
        assert!(near(line.height(), 40.0), "{line:?}");
        assert!(near(line.ascent / line.height(), 1900.0 / 2400.0));
        assert!(near(line.baseline, line.ascent));
    }

    #[test]
    fn korean_and_latin_come_from_the_fonts_that_hold_them() {
        let mut text = store(&["roboto", "korean"]);
        let input = Input::new("한글 Abc", &["Roboto", "Noto Sans KR"]);
        let mixed = laid(&mut text, &input, 500.0);
        assert_eq!(mixed.unresolved, 0);
        // The fonts differ, and each run names the bytes Parley chose.
        let fonts: Vec<usize> = mixed.runs.iter().map(|run| run.font.data.len()).collect();
        assert_eq!(fonts.first(), Some(&font("korean").len()));
        assert_eq!(fonts.last(), Some(&font("roboto").len()));
        assert_eq!(mixed.clusters.len(), 6);
        assert!(mixed.runs.iter().all(|run| run.glyphs.iter().all(|glyph| glyph.0 != 0)));
        // The line is as tall as the taller font asks.
        assert!(mixed.lines[0].ascent > 20.0 * 1900.0 / 2048.0);

        let alone = store(&["roboto"]);
        let mut text = alone;
        text.shape(1, 1, input.spec()).unwrap();
        assert_eq!(text.shaped[&1].unresolved, [0xae00, 0xd55c]);
    }

    #[test]
    fn a_glyph_its_font_holds_as_a_picture_is_kept_out_of_the_glyphs_palettev_draws() {
        let mut text = store(&["roboto", "emoji"]);
        let input = Input::new("a\u{1f600}b\u{1f600}", &["Roboto", "Noto Color Emoji"]);
        let laid = laid(&mut text, &input, 500.0);
        assert_eq!(laid.unresolved, 0);
        let emoji: Vec<&GlyphRun> = laid.runs.iter().filter(|run| !run.pictures.is_empty()).collect();
        // The letters stay glyphs; the emoji leave their runs with nothing for palettev.
        assert_eq!(laid.runs.iter().map(|run| run.glyphs.len()).sum::<usize>(), 2);
        assert_eq!(emoji.iter().map(|run| run.pictures.len()).sum::<usize>(), 2);
        assert!(emoji.iter().all(|run| run.glyphs.is_empty()));
        let (first, second) = (&emoji[0].pictures[0], &emoji[1].pictures[0]);
        // One glyph at one size is one picture, wherever it is drawn.
        assert_eq!(first.key(emoji[0]), second.key(emoji[1]));
        assert!(second.origin.0 > first.origin.0);
        // The picture stands inside the grapheme it is drawn for, about as tall as the text.
        let cluster = &laid.clusters[1];
        let (left, top) = (first.origin.0 + first.place[0], first.origin.1 + first.place[1]);
        assert!(left >= cluster.x - 1.0);
        assert!(left + first.place[2] <= cluster.x + cluster.width + 1.0);
        assert!(first.place[3] > 20.0 * 0.8 && first.place[3] < 20.0 * 1.5);
        let line = &laid.lines[0];
        assert!(top < line.baseline && top + first.place[3] > line.baseline - 20.0);
        // The strike decodes with ink in it, and into halves of it down to the smallest text.
        let levels = first.levels(&emoji[0].font).unwrap();
        let sizes: Vec<_> = levels.iter().map(|level| (level.width, level.height)).collect();
        assert_eq!(sizes, [(136, 128), (68, 64), (34, 32), (17, 16), (9, 8)]);
        let middle = |level: &Pixels| level.data[((level.height + 1) * level.width / 2 * 4) as usize];
        assert!(middle(&levels[0]).abs_diff(middle(&levels[2])) < 24);
        let pixels = &levels[0];
        assert_eq!(pixels.data.len(), (pixels.width * pixels.height * 4) as usize);
        assert!(pixels.data.chunks(4).filter(|pixel| pixel[3] == 255).count() > 500);
        assert!(pixels.data.chunks(4).all(|pixel| pixel[..3].iter().all(|value| *value <= pixel[3])));
        // A glyph the font holds no picture of cannot be decoded.
        let lost = Picture { glyph: 0xffff, ..first.clone() };
        assert!(lost.levels(&emoji[0].font).is_err());
    }

    #[test]
    fn a_glyph_of_colored_layers_is_a_picture_the_surface_draws() {
        let mut text = store(&["color"]);
        let written = |text: &mut Text, color: u32| {
            let mut input = Input::new("AB", &["Color Layers"]);
            input.runs = vec![(2.0, 20.0, f64::from(color))];
            laid(text, &input, 500.0).runs[0].clone()
        };
        let run = written(&mut text, 0x8011_2233);
        assert_eq!((run.glyphs.len(), run.pictures.len()), (0, 2));
        let [first, second] = &run.pictures[..] else {
            panic!("two letters, two pictures");
        };
        // Two pixels a unit of the size, 20 here, around what the layers cover.
        assert_eq!(first.drawn_size(), Some((28, 28)));
        assert_eq!(first.place, [2.0, -14.0, 14.0, 14.0]);
        assert!((second.origin.0 - first.origin.0 - 18.0).abs() < 0.01);
        assert!(first.levels(&run.font).is_err());
        // Only a letter with a layer in the color of the text is another picture in another.
        let other = written(&mut text, 0xff44_5566);
        assert_ne!(first.key(&run), other.pictures[0].key(&other));
        assert_eq!(second.key(&run), other.pictures[1].key(&other));
        assert_eq!(first.key(&run), written(&mut text, 0xff11_2233).pictures[0].key(&run));
    }

    #[test]
    fn spaces_are_left_out_of_the_glyphs_palettev_draws() {
        let mut text = store(&["roboto"]);
        let input = Input::new("a b\u{a0}c", ROBOTO);
        let laid = laid(&mut text, &input, 500.0);
        assert_eq!(laid.runs.iter().map(|run| run.glyphs.len()).sum::<usize>(), 3);
        assert_eq!(laid.clusters.len(), 5);
    }

    #[test]
    fn positions_and_boxes_use_utf16_offsets() {
        let mut text = store(&["roboto", "korean", "emoji"]);
        // An emoji takes two UTF-16 units; a decomposed syllable three, in one grapheme.
        let input = Input::new("a😀한\u{1112}\u{1161}\u{11ab}b", &["Roboto", "Noto Sans KR", "Noto Color Emoji"]);
        let laid = laid(&mut text, &input, 500.0);
        assert_eq!(laid.unresolved, 0);
        let ranges: Vec<(u32, u32)> = laid.clusters.iter().map(|cluster| (cluster.start, cluster.end)).collect();
        assert_eq!(ranges, [(0, 1), (1, 3), (3, 4), (4, 7), (7, 8)]);
        // Every offset of a grapheme answers with the whole grapheme.
        for offset in 4..7 {
            let grapheme = laid.grapheme_at(offset).unwrap();
            assert_eq!((grapheme.start, grapheme.end), (4, 7));
        }
        assert_eq!(laid.grapheme_at(8), None);
        // A point and the offset it gives lead back to the same grapheme.
        for cluster in &laid.clusters {
            let x = cluster.x + cluster.width * 0.25;
            let position = laid.position_at(x, 5.0);
            assert_eq!((position.offset, position.upstream), (cluster.start, false));
            let hit = laid.grapheme_near(x, 5.0).unwrap();
            assert_eq!((hit.start, hit.end), (cluster.start, cluster.end));
            let boxes = laid.boxes_for(cluster.start, cluster.end, 0, false);
            assert_eq!(boxes.len(), 1);
            assert!(near(hit.bounds.x, boxes[0].x) && near(hit.bounds.width, boxes[0].width));
        }
        // Past the end of the line the caret is after the last grapheme.
        let end = laid.position_at(1000.0, 5.0);
        assert_eq!((end.offset, end.upstream), (8, true));
        let start = laid.position_at(-5.0, 5.0);
        assert_eq!((start.offset, start.upstream), (0, false));
        // One font's graphemes join into a box. Boxes of different fonts stay apart, also
        // where they are as tall as the line: Latin, emoji, Korean, Latin.
        assert_eq!(laid.boxes_for(3, 7, 0, false).len(), 1);
        assert_eq!(laid.boxes_for(0, 8, 1, false).len(), 4);
    }

    #[test]
    fn right_to_left_text_runs_from_the_right() {
        let mut text = store(&["roboto", "hebrew"]);
        let mut input = Input::new("שלום ab", &["Roboto", "Noto Sans Hebrew"]);
        input.rtl = true;
        let laid = laid(&mut text, &input, 300.0);
        assert_eq!(laid.unresolved, 0);
        let line = &laid.lines[0];
        // A right-to-left paragraph starts at the right edge.
        assert!(near(line.left + line.width, 300.0), "{line:?}");
        let first = laid.clusters.iter().find(|cluster| cluster.start == 0).unwrap();
        assert!(first.rtl);
        assert!(near(first.x + first.width, 300.0));
        let latin = laid.clusters.iter().find(|cluster| cluster.start == 5).unwrap();
        assert!(!latin.rtl && latin.x < first.x);
        // The left half of a right-to-left grapheme is its end.
        let position = laid.position_at(first.x + first.width * 0.25, 5.0);
        assert_eq!((position.offset, position.upstream), (1, true));
        let position = laid.position_at(first.x + first.width * 0.75, 5.0);
        assert_eq!((position.offset, position.upstream), (0, false));
        // A selection over both directions is one box for each.
        let boxes = laid.boxes_for(0, 7, 0, false);
        assert!(boxes.iter().any(|boxed| boxed.rtl) && boxes.iter().any(|boxed| !boxed.rtl));
    }

    #[test]
    fn a_line_limit_cuts_the_text_and_an_ellipsis_marks_the_cut() {
        let mut text = store(&["roboto"]);
        let mut input = Input::new("one two three four five six seven", ROBOTO);
        input.max_lines = 2.0;
        let cut = laid(&mut text, &input, 120.0);
        assert_eq!(cut.lines.len(), 2);
        assert!(cut.overflow);
        assert!(cut.clusters.iter().all(|cluster| cluster.flags & ELLIPSIS == 0));

        input.ellipsis = Some("\u{2026}");
        let marked = laid(&mut text, &input, 120.0);
        assert_eq!(marked.lines.len(), 2);
        assert!(marked.overflow);
        let line = &marked.lines[1];
        let mark = marked.clusters[line.clusters.clone()].iter().find(|cluster| cluster.flags & ELLIPSIS != 0).unwrap();
        // The ellipsis follows the text of the line and is no part of its width, only of
        // the longest line's. Both fit the paragraph.
        assert!(near(mark.x, line.left + line.width), "{line:?} {mark:?}");
        assert!(mark.x + mark.width <= 120.001);
        assert!(marked.longest >= mark.x + mark.width - 0.001);
        // The ellipsis is no text: nothing in it is hit, and text past the cut has no line.
        let hit = marked.position_at(mark.x + mark.width * 0.5, line.top + 1.0);
        assert!(hit.offset <= line.end);
        assert_eq!(marked.line_of(32), None);
        assert_eq!(marked.grapheme_at(32), None);

        let fits = laid(&mut text, &input, 1000.0);
        assert!(!fits.overflow && fits.lines.len() == 1);
        assert!(fits.clusters.iter().all(|cluster| cluster.flags & ELLIPSIS == 0));
    }

    #[test]
    fn an_ellipsis_line_takes_the_graphemes_that_fit_and_a_break_takes_none() {
        let mut text = store(&["roboto"]);
        let mut input = Input::new("Hello wide world of text", ROBOTO);
        input.size = 16.0;
        input.max_lines = 2.0;
        input.ellipsis = Some("\u{2026}");
        // SkParagraph at these widths: "world of t…" at 80, "world of …" at 76.
        let wide = laid(&mut text, &input, 80.0);
        assert_eq!((wide.lines[1].start, wide.lines[1].end), (11, 21));
        assert!(near(wide.lines[1].width, 67.297), "{:?}", wide.lines[1]);
        assert!(near(wide.longest, 78.0));
        let narrow = laid(&mut text, &input, 76.0);
        assert_eq!((narrow.lines[1].start, narrow.lines[1].end), (11, 20));
        assert!(near(narrow.lines[1].width, 62.07));
        // The grapheme before the ellipsis answers for the ellipsis too.
        let last = narrow.grapheme_at(19).unwrap();
        assert!(near(last.bounds.width, 3.961 + 10.703), "{last:?}");

        // A ligature stays or goes whole: "three four fi" needs 92.66, so 92 keeps neither
        // letter of it and 93 keeps both.
        let mut joined = Input::new("three four five six seven", ROBOTO);
        joined.size = 16.0;
        joined.max_lines = 1.0;
        joined.ellipsis = Some("\u{2026}");
        assert_eq!(laid(&mut text, &joined, 92.0).lines[0].end, 11);
        assert_eq!(laid(&mut text, &joined, 93.0).lines[0].end, 13);

        // A line limit at a line break cuts the text and marks nothing.
        let mut broken = Input::new("ab\ncd ef", ROBOTO);
        broken.size = 16.0;
        broken.max_lines = 1.0;
        broken.ellipsis = Some("\u{2026}");
        let cut = laid(&mut text, &broken, 40.0);
        assert!(cut.overflow && cut.lines.len() == 1);
        assert!(cut.clusters.iter().all(|cluster| cluster.flags & ELLIPSIS == 0));
        assert!(near(cut.longest, cut.lines[0].width));
    }

    #[test]
    fn lines_report_what_skparagraph_reports_of_them() {
        let mut text = store(&["roboto"]);
        // A break that ends the text belongs to its line; the empty line after it starts
        // where the break does. Cutting that empty line off cuts no text.
        let mut ended = Input::new("a\n", ROBOTO);
        let open = laid(&mut text, &ended, 100.0);
        assert_eq!((open.reported(0), open.reported(1)), ((0, 2), (1, 2)));
        ended.max_lines = 1.0;
        let limited = laid(&mut text, &ended, 100.0);
        assert!(!limited.overflow);
        assert_eq!(limited.reported(0), (0, 2));
        let inner = Input::new("a\n\nb", ROBOTO);
        let lines = laid(&mut text, &inner, 100.0);
        assert_eq!((0..3).map(|line| lines.reported(line)).collect::<Vec<_>>(), [(0, 1), (2, 2), (3, 4)]);
        // The break of a line is a box of no width where the line ends.
        let boxes = lines.boxes_for(1, 2, 0, false);
        assert_eq!(boxes.len(), 1);
        assert!(near(boxes[0].x, lines.lines[0].width) && boxes[0].width == 0.0);
        assert_eq!(lines.boxes_for(2, 3, 0, false).len(), 1);
        // The empty line after a break that ends the text is as tall as the line before it.
        let mut mixed = Input::new("Ab\n", ROBOTO);
        mixed.runs = vec![(1.0, 40.0, 0.0), (3.0, 20.0, 0.0)];
        let tall = laid(&mut text, &mixed, 200.0);
        assert_eq!(tall.lines.len(), 2);
        assert_eq!(tall.lines[0].height(), 47.0);
        assert_eq!(tall.lines[1].height(), tall.lines[0].height());
        assert_eq!(tall.lines[1].ascent, tall.lines[0].ascent);
    }

    #[test]
    fn word_spacing_follows_the_last_space_between_two_words() {
        let mut text = store(&["roboto"]);
        let mut input = Input::new(" a  b\u{a0}c d ", ROBOTO);
        input.size = 16.0;
        let space = laid(&mut text, &input, f32::INFINITY).boxes_for(0, 1, 0, false)[0].width;
        input.word_spacing = 2.0;
        let spaced = laid(&mut text, &input, f32::INFINITY);
        let widths: Vec<f32> = [0, 2, 3, 5, 7, 9]
            .iter()
            .map(|&at| spaced.boxes_for(at, at + 1, 0, false)[0].width)
            .collect();
        // Before the first word, the first of two, the last of two, no-break, between two
        // words, and at the end.
        let wanted = [space, space, space + 2.0, space, space + 2.0, space];
        for (index, (width, wanted)) in widths.iter().zip(wanted).enumerate() {
            assert!(near(*width, wanted), "space {index}: {widths:?}");
        }
        // A space a line breaks at keeps the spacing of the word that follows it.
        let narrow = laid(&mut text, &input, 30.0);
        assert!(narrow.lines.len() > 1);
        assert!(near(narrow.boxes_for(7, 8, 0, false)[0].width, space + 2.0));
    }

    #[test]
    fn a_strut_that_sets_the_height_keeps_its_leading_off_the_reported_baseline() {
        let mut text = store(&["roboto"]);
        let mut input = Input::new("a", ROBOTO);
        input.size = 16.0;
        input.strut = Some((0.2, true));
        let forced = laid(&mut text, &input, 100.0);
        let line = &forced.lines[0];
        let (ascent, descent) = (16.0 * 1900.0 / 2048.0, 16.0 * 500.0 / 2048.0);
        // 18.75 of font and 3.2 of leading make a line of 22.
        assert_eq!(line.height(), 22.0);
        assert!(near(forced.alphabetic, ascent + 1.6));
        assert!(near(line.baseline, ascent + 1.6 + 0.05), "{line:?}");
        assert!(near(line.reported_baseline(), 22.0 - descent), "{line:?}");
        // The glyphs stand on the whole unit nearest the ascent and half the leading.
        assert_eq!(forced.runs[0].drawn, (ascent + 1.6 + 0.5).floor());
        assert_eq!(forced.runs[0].glyphs[0].2, forced.runs[0].drawn);
        assert_eq!(forced.runs[0].baseline, line.baseline);
        input.strut = Some((0.2, false));
        let grown = laid(&mut text, &input, 100.0);
        assert_eq!(grown.lines[0].reported_baseline(), grown.lines[0].baseline);
    }

    #[test]
    fn a_paragraph_without_text_is_sized_as_skparagraph_sizes_it() {
        let mut text = store(&["roboto"]);
        let mut input = Input::new("", ROBOTO);
        input.size = 16.0;
        let plain = laid(&mut text, &input, 100.0);
        assert!(plain.lines.is_empty());
        assert_eq!(plain.height, 19.0);
        assert!(near(plain.alphabetic, 14.84375) && near(plain.ideographic, 18.75));
        // The multiplier scales against the font's height as a whole number: 24 / 19.
        input.height = 1.5;
        let tall = laid(&mut text, &input, 100.0);
        assert_eq!(tall.height, 24.0);
        assert!(near(tall.alphabetic, 18.75), "{}", tall.alphabetic);
        assert!(near(tall.ideographic, 23.684), "{}", tall.ideographic);
    }

    #[test]
    fn boxes_answer_as_skparagraph_answers() {
        let mut text = store(&["roboto"]);
        let (ascent, own) = (16.0 * 1900.0 / 2048.0, 18.75);
        // A height multiplier sizes the line, not the box of a run: that stays the font's.
        let mut tall = Input::new("a", ROBOTO);
        tall.size = 16.0;
        tall.height = 1.5;
        let laid_tall = laid(&mut text, &tall, 100.0);
        let tight = laid_tall.boxes_for(0, 1, 0, false)[0];
        assert!(near(tight.y, 19.0 - ascent) && near(tight.height, own), "{tight:?}");
        let line = laid_tall.boxes_for(0, 1, 1, false)[0];
        assert!(near(line.y, 0.0) && near(line.height, 24.0), "{line:?}");
        // Without a strut, its box is the part of the line the run takes.
        let part = laid_tall.boxes_for(0, 1, 5, false)[0];
        assert!(near(part.y, 0.0) && near(part.height, 24.0), "{part:?}");
        // The box of a strut leaves its leading out.
        let mut strut = Input::new("a", ROBOTO);
        strut.size = 16.0;
        strut.strut = Some((0.2, true));
        let held = laid(&mut text, &strut, 100.0).boxes_for(0, 1, 5, false)[0];
        assert!(near(held.y, 1.6) && near(held.height, own), "{held:?}");

        // A line limit alone cuts the text at a soft break; the end of the text is a hard one.
        let mut cut = Input::new("Hello wide world of text", ROBOTO);
        cut.size = 16.0;
        cut.max_lines = 1.0;
        assert!(!laid(&mut text, &cut, 90.0).lines[0].hard_break);
        cut.max_lines = 0.0;
        let all = laid(&mut text, &cut, 90.0);
        assert!(!all.lines[0].hard_break && all.lines.last().unwrap().hard_break);

        // In a right-to-left paragraph the space a wrapped line of left-to-right text ends
        // with hangs past the right edge, where the text itself ends.
        cut.rtl = true;
        let wrapped = laid(&mut text, &cut, 60.0);
        let first = &wrapped.lines[0];
        assert!(near(first.left + first.width, 60.0), "{first:?}");
        let space = wrapped.clusters[first.clusters.clone()]
            .iter()
            .find(|cluster| cluster.start == 5)
            .unwrap();
        assert!(near(space.x, 60.0), "{space:?}");
    }

    #[test]
    fn a_soft_hyphen_shows_only_where_a_line_breaks_at_it() {
        let mut text = store(&["roboto"]);
        let input = Input::new("hyphen\u{ad}ation", ROBOTO);
        let whole = laid(&mut text, &input, 500.0);
        assert_eq!(whole.lines.len(), 1);
        let glyphs: usize = whole.runs.iter().map(|run| run.glyphs.len()).sum();
        let broken = text.arrange(9, 1, whole.max_width * 0.7).unwrap();
        assert_eq!(broken.lines.len(), 2);
        assert_eq!(broken.lines[0].end, 7);
        let drawn: usize = broken.runs.iter().map(|run| run.glyphs.len()).sum();
        assert_eq!(drawn, glyphs + 1);
        assert!(broken.longest > broken.lines[0].width);
    }

    #[test]
    fn a_placeholder_takes_its_box_on_the_line() {
        let mut text = store(&["roboto"]);
        let mut input = Input::new("a\u{fffc}b", ROBOTO);
        // 30 wide, 40 high, sitting on the baseline.
        input.placeholders = vec![[1.0, 30.0, 40.0, 1.0, 0.0, 0.0]];
        let laid = laid(&mut text, &input, 500.0);
        assert_eq!(laid.boxes.len(), 1);
        let boxed = laid.boxes[0];
        let line = &laid.lines[0];
        assert!(near(boxed.width, 30.0) && near(boxed.height, 40.0));
        assert!(near(boxed.y + boxed.height, line.baseline));
        // 40 above the baseline and Roboto's descent below it, rounded to a whole line.
        assert!(near(line.descent, 20.0 * 500.0 / 2048.0));
        assert_eq!(line.height(), 45.0);
        let a = laid.clusters.iter().find(|cluster| cluster.start == 0).unwrap();
        let b = laid.clusters.iter().find(|cluster| cluster.start == 2).unwrap();
        assert!(near(boxed.x, a.x + a.width) && near(b.x, boxed.x + 30.0));
        let held = laid.clusters.iter().find(|cluster| cluster.flags & PLACEHOLDER != 0).unwrap();
        assert_eq!((held.start, held.end), (1, 2));
        assert_eq!(laid.unresolved, 0);
    }

    #[test]
    fn words_end_where_the_text_says() {
        let mut text = store(&["roboto"]);
        let laid = laid(&mut text, &Input::new("one two", ROBOTO), 500.0);
        assert_eq!(laid.word_at(0), (0, 3));
        assert_eq!(laid.word_at(2), (0, 3));
        assert_eq!(laid.word_at(3), (3, 4));
        assert_eq!(laid.word_at(5), (4, 7));
        assert_eq!(laid.word_at(7), (7, 7));
    }

    #[test]
    fn styles_of_a_text_keep_their_sizes_and_the_line_holds_the_largest() {
        let mut text = store(&["roboto"]);
        let mut input = Input::new("small BIG", ROBOTO);
        input.runs = vec![(6.0, 10.0, f64::from(0xff11_2233_u32)), (9.0, 40.0, f64::from(0xff44_5566_u32))];
        let laid = laid(&mut text, &input, 500.0);
        assert_eq!(laid.runs.len(), 2);
        assert_eq!((laid.runs[0].size, laid.runs[1].size), (10.0, 40.0));
        assert_eq!(laid.styles[laid.runs[1].style as usize].color, 0xff44_5566);
        // 46.875 for the large font, rounded to 47 with the baseline 0.125 lower.
        assert!(near(laid.lines[0].ascent, 40.0 * 1900.0 / 2048.0));
        assert!(near(laid.lines[0].baseline, laid.lines[0].ascent + 0.125));
        assert_eq!(laid.lines[0].height(), 47.0);
        // A box of the small text is as tall as its own font, not the line.
        let small = laid.boxes_for(0, 3, 0, false)[0];
        assert!(near(small.height, 10.0 * 2400.0 / 2048.0), "{small:?}");
        let line = laid.boxes_for(0, 3, 1, false)[0];
        // The box of the line runs from where its ascent starts to its whole height.
        assert!(near(line.y, 0.125) && near(line.y + line.height, laid.lines[0].height()));
    }

    #[test]
    fn a_style_keeps_the_blend_mode_of_its_paint_unless_the_mode_is_destructive() {
        let mut text = store(&["roboto"]);
        let mut input = Input::new("ab", ROBOTO);
        // Twenty is `hardLight` among the blend modes, and five is `srcIn`.
        input.paint = 8.0 + 20.0;
        let hard = laid(&mut text, &input, 100.0);
        let hard_light = BlendMode::new(peniko::Mix::HardLight, peniko::Compose::SrcOver);
        assert_eq!(hard.styles[0].blend, hard_light);
        assert_eq!(hard.unsupported(), None);
        input.paint = 8.0 + 5.0;
        let cut = laid(&mut text, &input, 100.0);
        assert_eq!(cut.styles[0].blend, BlendMode::default());
        assert_eq!(cut.unsupported(), Some("paragraph paint with a destructive blend mode"));
        input.paint = 0.0;
        assert_eq!(laid(&mut text, &input, 100.0).styles[0].blend, BlendMode::default());
    }
}
