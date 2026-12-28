// SPDX-License-Identifier: BSD-3-Clause
//! Text of the view resource store: fonts, shaped texts and the paragraphs frames draw.
//!
//! SkParagraph lays a text out here as CanvasKit does for the Ganesh renderer
//! (`engine/skia-web/src/text-style.ts` and `library.ts`), with ICU's data in the module. A text
//! is shaped once for its styles and fonts, and one shaped text serves every width it is broken
//! into. Queries and drawing read the same layout. Offsets in and out are UTF-16.

use std::cell::{RefCell, RefMut};
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::rc::Rc;

use skia_safe::font_arguments::{variation_position::Coordinate, VariationPosition};
use skia_safe::font_style::{Slant, Weight, Width};
use skia_safe::textlayout::paragraph::GlyphInfo;
use skia_safe::textlayout::{
    self, Affinity, FontCollection, ParagraphBuilder, ParagraphStyle, PlaceholderAlignment,
    PlaceholderStyle, RectHeightStyle, RectWidthStyle, StrutStyle, TextAlign, TextBaseline,
    TextBox, TextDecoration, TextDecorationStyle, TextDirection, TextHeightBehavior, TextShadow,
    TextStyle, TypefaceFontProvider,
};
use skia_safe::{
    Canvas, Color, Data, FontArguments, FontMgr, FontStyle, FourByteTag, Image, Paint, Point, Rect,
    Typeface,
};

use crate::effect::Refusal;
use crate::spec::{self, utf16_bytes, Spec};

/// Fonts one view may hold.
const MAX_FONTS: usize = 64;
/// Bytes of one font file.
const MAX_FONT_BYTES: usize = 16 * 1024 * 1024;
/// Font styles a set of fonts keeps Skia's lookups for before it starts anew.
const MAX_LOOKUPS: usize = 64;
const SOFT_HYPHEN: char = '\u{ad}';

#[derive(Debug, Clone, PartialEq)]
pub enum TextError {
    /// The bytes are not a font, or the view holds too many.
    Font(&'static str),
    /// The description of a text is not one the SDK writes.
    Spec(String),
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
            Self::Font(reason) => f.write_str(reason),
            Self::Spec(reason) => f.write_str(reason),
            Self::Stale(kind, id) => write!(f, "{kind} {id} is not held"),
        }
    }
}

/// What the styles of a text paint with besides colors.
#[derive(Default)]
pub struct Inks {
    /// The foreground and background of each style that names either.
    pub pairs: Vec<[Paint; 2]>,
    /// The images they sample, and whether with mipmaps.
    pub images: Vec<(Image, bool)>,
    /// Why this renderer cannot draw one of them, which refuses the frames that draw the text.
    pub refusal: Option<Refusal>,
}

struct Font {
    typeface: Typeface,
    family: String,
    bytes: usize,
}

type Lookup = (Vec<String>, i32, bool, Vec<(String, u32)>);

/// The fonts of one catalog, with what Skia has looked up in them. Texts shaped with a
/// collection keep it.
struct FontSet {
    manager: FontMgr,
    collection: FontCollection,
    lookups: HashSet<Lookup>,
}

impl FontSet {
    fn collect(manager: &FontMgr) -> FontCollection {
        let mut collection = FontCollection::new();
        collection.set_default_font_manager(manager.clone(), None);
        collection.enable_font_fallback();
        // The view shares shaped texts itself. A cache of Skia's would keep the paints of a text
        // that is gone, and forgets the code points no font draws.
        collection.paragraph_cache_mut().turn_on(false);
        collection
    }

    /// The collection to shape `spec` with. Skia keeps each family and variation it looked up
    /// as long as the collection, so one that saw too many is left to the texts that use it.
    fn collection(&mut self, spec: &Spec) -> FontCollection {
        for style in &spec.styles {
            self.lookups.insert((
                style.families.clone(),
                style.weight,
                style.italic,
                style
                    .variations
                    .iter()
                    .map(|(axis, value)| (axis.clone(), value.to_bits()))
                    .collect(),
            ));
        }
        if self.lookups.len() > MAX_LOOKUPS {
            self.lookups.clear();
            self.collection = Self::collect(&self.manager);
        }
        self.collection.clone()
    }
}

/// A `-` in the style of the text it ends, shown where a line breaks at a soft hyphen.
struct Hyphen {
    glyph: Rc<textlayout::Paragraph>,
    width: f32,
    baseline: f32,
}

/// A text shaped once, and the width it is broken for now.
struct Shaped {
    spec: Spec,
    /// The byte of each UTF-16 offset.
    bytes: Vec<u32>,
    inks: Inks,
    fonts: FontCollection,
    paragraph: textlayout::Paragraph,
    width: f32,
    /// By style.
    hyphens: HashMap<usize, Hyphen>,
    unresolved: Vec<u32>,
}

impl Shaped {
    fn at(&mut self, width: f32) -> &mut textlayout::Paragraph {
        if self.width.to_bits() != width.to_bits() {
            self.paragraph.layout(width);
            self.width = width;
        }
        &mut self.paragraph
    }

    fn hyphen(&mut self, style: usize) -> &Hyphen {
        self.hyphens.entry(style).or_insert_with(|| {
            let mut paragraph = paragraph_style(&self.spec, true);
            paragraph.set_text_align(TextAlign::Left);
            let mut builder = ParagraphBuilder::new(&paragraph, self.fonts.clone());
            builder.push_style(&inked_style(&self.spec.styles[style], &self.inks));
            builder.add_text("-");
            let mut glyph = builder.build();
            glyph.layout(f32::INFINITY);
            Hyphen {
                width: glyph.longest_line(),
                baseline: glyph.alphabetic_baseline(),
                glyph: Rc::new(glyph),
            }
        })
    }
}

/// A line of a paragraph, as the SDK reports it.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub start: usize,
    pub end: usize,
    pub baseline: f64,
    pub ascent: f64,
    pub descent: f64,
    pub height: f64,
    pub left: f64,
    pub width: f64,
    pub hard_break: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Boxed {
    pub rect: Rect,
    pub rtl: bool,
}

impl From<TextBox> for Boxed {
    fn from(found: TextBox) -> Self {
        Self {
            rect: found.rect,
            rtl: found.direct == TextDirection::RTL,
        }
    }
}

/// The characters read as one, and where they show.
#[derive(Debug, Clone, PartialEq)]
pub struct Grapheme {
    pub start: usize,
    pub end: usize,
    pub bounds: Boxed,
    pub ellipsis: bool,
}

impl From<GlyphInfo> for Grapheme {
    fn from(found: GlyphInfo) -> Self {
        Self {
            start: found.grapheme_cluster_text_range.start,
            end: found.grapheme_cluster_text_range.end,
            bounds: Boxed {
                rect: found.grapheme_layout_bounds,
                rtl: found.text_direction == TextDirection::RTL,
            },
            ellipsis: found.is_ellipsis,
        }
    }
}

/// The measures of a whole paragraph.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Measures {
    pub height: f32,
    pub alphabetic: f32,
    pub ideographic: f32,
    pub min_width: f32,
    pub max_width: f32,
    pub longest: f64,
    pub overflow: bool,
    pub unresolved: usize,
}

/// A shaped text broken into lines for one width.
pub struct Paragraph {
    shaped: Rc<RefCell<Shaped>>,
    width: f32,
    pub measures: Measures,
    pub lines: Vec<Line>,
    pub boxes: Vec<Boxed>,
    hyphens: Vec<(Rc<textlayout::Paragraph>, Point)>,
    images: Vec<(Image, bool)>,
    pub refusal: Option<Refusal>,
    bytes: usize,
}

impl fmt::Debug for Paragraph {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Paragraph")
            .field("width", &self.width)
            .field("lines", &self.lines.len())
            .finish_non_exhaustive()
    }
}

impl Paragraph {
    fn new(shared: &Rc<RefCell<Shaped>>, width: f32) -> Self {
        let mut shaped = shared.borrow_mut();
        let laid_out = shaped.at(width);
        let lines: Vec<Line> = laid_out
            .get_line_metrics()
            .iter()
            .map(|line| Line {
                start: line.start_index,
                end: line.end_index,
                baseline: line.baseline,
                ascent: line.ascent,
                descent: line.descent,
                height: line.height,
                left: line.left,
                width: line.width,
                hard_break: line.hard_break,
            })
            .collect();
        // Where each line's text ends without its last spaces, for hyphens.
        let ends: Vec<usize> = laid_out
            .get_line_metrics()
            .iter()
            .map(|line| line.end_excluding_whitespaces)
            .collect();
        let boxes = laid_out.get_rects_for_placeholders();
        let mut measures = Measures {
            height: laid_out.height(),
            alphabetic: laid_out.alphabetic_baseline(),
            ideographic: laid_out.ideographic_baseline(),
            min_width: laid_out.min_intrinsic_width(),
            max_width: laid_out.max_intrinsic_width(),
            longest: laid_out.longest_line().into(),
            overflow: laid_out.did_exceed_max_lines(),
            unresolved: 0,
        };
        measures.unresolved = shaped.unresolved.len();
        let hyphens = if shaped.spec.hyphens_hidden || !shaped.spec.text.contains(SOFT_HYPHEN) {
            Vec::new()
        } else {
            hyphens(&mut shaped, &lines, &ends, &mut measures)
        };
        Self {
            width,
            measures,
            lines,
            boxes: boxes.into_iter().map(Boxed::from).collect(),
            hyphens,
            images: shaped.inks.images.clone(),
            refusal: shaped.inks.refusal,
            bytes: shaped.spec.text.len(),
            shaped: shared.clone(),
        }
    }

    /// The layout, broken for this width again if another width of the text came between.
    fn laid_out(&self) -> RefMut<'_, textlayout::Paragraph> {
        RefMut::map(self.shaped.borrow_mut(), |shaped| shaped.at(self.width))
    }

    /// The images its paints sample, and whether with mipmaps.
    pub fn images(&self) -> impl Iterator<Item = &(Image, bool)> {
        self.images.iter()
    }

    pub fn paint(&self, canvas: &Canvas, at: Point) {
        self.laid_out().paint(canvas, at);
        for (glyph, place) in &self.hyphens {
            glyph.paint(canvas, at + *place);
        }
    }

    /// The boxes over a range. `height` is the SDK's place of a `RectHeightStyle`.
    pub fn boxes_for(&self, start: u32, end: u32, height: u8, widest: bool) -> Vec<Boxed> {
        let height = match height {
            0 => RectHeightStyle::Tight,
            1 => RectHeightStyle::Max,
            2 => RectHeightStyle::IncludeLineSpacingMiddle,
            3 => RectHeightStyle::IncludeLineSpacingTop,
            4 => RectHeightStyle::IncludeLineSpacingBottom,
            _ => RectHeightStyle::Strut,
        };
        let width = if widest {
            RectWidthStyle::Max
        } else {
            RectWidthStyle::Tight
        };
        self.laid_out()
            .get_rects_for_range(start as usize..end as usize, height, width)
            .into_iter()
            .map(Boxed::from)
            .collect()
    }

    /// The text position nearest a point, whether it belongs to the text before it, and the
    /// characters there.
    pub fn position_at(&self, x: f32, y: f32) -> (i32, bool, Option<Grapheme>) {
        let mut laid_out = self.laid_out();
        let found = laid_out.get_glyph_position_at_coordinate((x, y));
        (
            found.position,
            found.affinity == Affinity::Upstream,
            laid_out
                .get_closest_utf16_glyph_info_at((x, y))
                .map(Grapheme::from),
        )
    }

    pub fn grapheme_at(&self, offset: u32) -> Option<Grapheme> {
        self.laid_out()
            .get_glyph_info_at_utf16_offset(offset as usize)
            .map(Grapheme::from)
    }

    pub fn word_at(&self, offset: u32) -> (usize, usize) {
        let word = self.laid_out().get_word_boundary(offset);
        (word.start, word.end)
    }

    pub fn line_of(&self, offset: u32) -> Option<usize> {
        let byte = *self.shaped.borrow().bytes.get(offset as usize)?;
        self.laid_out().get_line_number_at(byte as usize)
    }
}

/// SkParagraph breaks a line at a soft hyphen and shows none. Draws one there, in the style of
/// the character before the break.
fn hyphens(
    shaped: &mut Shaped,
    lines: &[Line],
    ends: &[usize],
    measures: &mut Measures,
) -> Vec<(Rc<textlayout::Paragraph>, Point)> {
    let ellipsized = shaped.spec.ellipsis.is_some() && measures.overflow;
    let length = shaped.bytes.len() - 1;
    let mut placed = Vec::new();
    for (index, (line, &end)) in lines.iter().zip(ends).enumerate() {
        if end == 0 || line.end == length || (ellipsized && index + 1 == lines.len()) {
            continue;
        }
        let byte = shaped.bytes[end - 1] as usize;
        if !shaped.spec.text[byte..].starts_with(SOFT_HYPHEN) {
            continue;
        }
        let rtl = shaped.spec.rtl;
        let hyphen = shaped.hyphen(shaped.spec.style_at(byte));
        let width = f64::from(hyphen.width);
        measures.longest = measures.longest.max(line.width + width);
        let x = if rtl {
            line.left - width
        } else {
            line.left + line.width
        };
        placed.push((
            hyphen.glyph.clone(),
            Point::new(
                x as f32,
                (line.baseline - f64::from(hyphen.baseline)) as f32,
            ),
        ));
    }
    placed
}

fn font_style(style: &spec::Style) -> FontStyle {
    let slant = if style.italic {
        Slant::Italic
    } else {
        Slant::Upright
    };
    FontStyle::new(Weight::from(style.weight), Width::NORMAL, slant)
}

fn text_style(style: &spec::Style) -> TextStyle {
    let mut made = TextStyle::new();
    made.set_color(Color::new(style.color));
    if style.background != 0 {
        let mut paint = Paint::default();
        paint.set_color(Color::new(style.background));
        made.set_background_paint(&paint);
    }
    made.set_font_size(style.size);
    if style.letter_spacing != 0.0 {
        made.set_letter_spacing(style.letter_spacing);
    }
    if style.word_spacing != 0.0 {
        made.set_word_spacing(style.word_spacing);
    }
    if let Some(height) = style.height {
        made.set_height(height);
        made.set_height_override(true);
    }
    made.set_half_leading(style.half_leading);
    made.set_decoration_type(TextDecoration::from_bits_truncate(style.decoration));
    made.set_decoration_style(
        [
            TextDecorationStyle::Solid,
            TextDecorationStyle::Double,
            TextDecorationStyle::Dotted,
            TextDecorationStyle::Dashed,
            TextDecorationStyle::Wavy,
        ][style.decoration_style as usize],
    );
    if style.decoration_thickness != 0.0 {
        made.set_decoration_thickness_multiplier(style.decoration_thickness);
    }
    if let Some(color) = style.decoration_color {
        made.set_decoration_color(Color::new(color));
    }
    if let Some(locale) = &style.locale {
        made.set_locale(locale);
    }
    made.set_font_families(&style.families);
    made.set_text_baseline(if style.ideographic {
        TextBaseline::Ideographic
    } else {
        TextBaseline::Alphabetic
    });
    made.set_font_style(font_style(style));
    for shadow in &style.shadows {
        made.add_shadow(TextShadow::new(
            Color::new(shadow.color),
            (shadow.dx, shadow.dy),
            shadow.sigma.into(),
        ));
    }
    for (name, value) in &style.features {
        made.add_font_feature(name, *value);
    }
    let coordinates: Vec<Coordinate> = style
        .variations
        .iter()
        .filter_map(|(axis, value)| {
            let axis: [u8; 4] = axis.as_bytes().try_into().ok()?;
            Some(Coordinate {
                axis: FourByteTag::new(u32::from_be_bytes(axis)),
                value: *value,
            })
        })
        .collect();
    if !coordinates.is_empty() {
        let position = VariationPosition {
            coordinates: &coordinates,
        };
        made.set_font_arguments(&FontArguments::new().set_variation_design_position(position));
    }
    made
}

/// The style with the paints it names. A style with paints gives both, as CanvasKit takes them.
fn inked_style(style: &spec::Style, inks: &Inks) -> TextStyle {
    let mut made = text_style(style);
    if let Some([foreground, background]) = style.paints.and_then(|at| inks.pairs.get(at)) {
        made.set_foreground_paint(foreground);
        made.set_background_paint(background);
    }
    made
}

fn strut_style(spec: &Spec, strut: &spec::Strut) -> StrutStyle {
    let style = &spec.styles[strut.style];
    let mut made = StrutStyle::new();
    made.set_font_families(&style.families);
    made.set_font_style(font_style(style));
    made.set_font_size(style.size);
    if let Some(height) = style.height {
        made.set_height(height);
        made.set_height_override(true);
    }
    made.set_half_leading(style.half_leading);
    if strut.leading != 0.0 {
        made.set_leading(strut.leading);
    }
    made.set_strut_enabled(true);
    made.set_force_strut_height(strut.force);
    made
}

fn paragraph_style(spec: &Spec, alone: bool) -> ParagraphStyle {
    let mut made = ParagraphStyle::new();
    made.turn_hinting_off();
    if let Some(ellipsis) = &spec.ellipsis {
        made.set_ellipsis(ellipsis);
    }
    made.set_text_align(
        [
            TextAlign::Left,
            TextAlign::Right,
            TextAlign::Center,
            TextAlign::Justify,
            TextAlign::Start,
            TextAlign::End,
        ][spec.align as usize],
    );
    made.set_text_direction(if spec.rtl {
        TextDirection::RTL
    } else {
        TextDirection::LTR
    });
    made.set_text_style(&text_style(&spec.styles[0]));
    if let Some(strut) = spec.strut.as_ref().filter(|_| !alone) {
        made.set_strut_style(strut_style(spec, strut));
    }
    if spec.max_lines != 0 {
        made.set_max_lines(spec.max_lines);
    }
    made.set_text_height_behavior(
        [
            TextHeightBehavior::All,
            TextHeightBehavior::DisableFirstAscent,
            TextHeightBehavior::DisableLastDescent,
            TextHeightBehavior::DisableAll,
        ][spec.height_behavior as usize],
    );
    made.set_apply_rounding_hack(false);
    made.set_replace_tab_characters(true);
    made.set_render_soft_hyphens(false);
    made
}

/// The text with its styles and placeholders, not yet laid out.
fn build(spec: &Spec, inks: &Inks, fonts: &FontCollection) -> textlayout::Paragraph {
    let styles: Vec<TextStyle> = spec
        .styles
        .iter()
        .map(|style| inked_style(style, inks))
        .collect();
    let mut builder = ParagraphBuilder::new(&paragraph_style(spec, false), fonts.clone());
    let mut placeholders = spec.placeholders.iter().peekable();
    let mut cursor = 0;
    for &(style, end) in &spec.runs {
        builder.push_style(&styles[style]);
        while cursor < end {
            let next = placeholders.peek().map_or(end, |next| next.byte.min(end));
            if cursor < next {
                builder.add_text(&spec.text[cursor..next]);
                cursor = next;
                continue;
            }
            let Some(placeholder) = placeholders.next() else {
                break;
            };
            builder.add_placeholder(&PlaceholderStyle::new(
                placeholder.width,
                placeholder.height,
                [
                    PlaceholderAlignment::Baseline,
                    PlaceholderAlignment::AboveBaseline,
                    PlaceholderAlignment::BelowBaseline,
                    PlaceholderAlignment::Top,
                    PlaceholderAlignment::Bottom,
                    PlaceholderAlignment::Middle,
                ][placeholder.alignment as usize],
                if placeholder.ideographic {
                    TextBaseline::Ideographic
                } else {
                    TextBaseline::Alphabetic
                },
                placeholder.baseline_offset,
            ));
            // Skia puts the object character in itself.
            cursor += '\u{fffc}'.len_utf8();
        }
        builder.pop();
    }
    builder.build()
}

/// The fonts, shaped texts and paragraphs of a view.
#[derive(Default)]
pub struct Text {
    fonts: HashMap<u32, Font>,
    font_bytes: usize,
    sets: HashMap<u32, FontSet>,
    shaped: HashMap<u32, Rc<RefCell<Shaped>>>,
    paragraphs: HashMap<u32, Rc<Paragraph>>,
    paragraph_bytes: usize,
}

impl Text {
    /// Keeps a font file. Returns the family its texts name it by: `family`, or the file's own.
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
        let typeface = FontMgr::custom_empty()
            .and_then(|manager| manager.new_from_data(Data::new_copy(bytes), None))
            .ok_or(TextError::Font("the bytes are not a font"))?;
        let family = match family {
            Some(family) if !family.is_empty() => family.to_owned(),
            _ => Some(typeface.family_name())
                .filter(|name| !name.is_empty())
                .ok_or(TextError::Font("the font names no family"))?,
        };
        self.font_bytes += bytes.len();
        self.fonts.insert(
            id,
            Font {
                typeface,
                family: family.clone(),
                bytes: bytes.len(),
            },
        );
        Ok(family)
    }

    pub fn remove_font(&mut self, id: u32) -> bool {
        let Some(font) = self.fonts.remove(&id) else {
            return false;
        };
        self.font_bytes -= font.bytes;
        true
    }

    /// Opens a set of fonts, each under its family. A set keeps its fonts after the view lets
    /// go of them, and a text keeps the set it was shaped with.
    pub fn open_set(&mut self, id: u32, fonts: &[u32]) -> Result<(), TextError> {
        if self.sets.contains_key(&id) {
            return Err(TextError::Font("the font set is already open"));
        }
        let mut provider = TypefaceFontProvider::new();
        for font in fonts {
            let held = self
                .fonts
                .get(font)
                .ok_or(TextError::Stale("font", *font))?;
            provider.register_typeface(held.typeface.clone(), held.family.as_str());
        }
        let manager = FontMgr::from(provider);
        self.sets.insert(
            id,
            FontSet {
                collection: FontSet::collect(&manager),
                manager,
                lookups: HashSet::new(),
            },
        );
        Ok(())
    }

    pub fn close_set(&mut self, id: u32) -> bool {
        self.sets.remove(&id).is_some()
    }

    /// Shapes a text with the fonts of `set`. Returns the code points no font of the set draws.
    pub fn shape(
        &mut self,
        id: u32,
        set: u32,
        spec: Spec,
        inks: Inks,
    ) -> Result<Vec<u32>, TextError> {
        if self.shaped.contains_key(&id) {
            return Err(TextError::Spec("the shaped text is already held".into()));
        }
        if spec
            .styles
            .iter()
            .any(|style| style.paints.is_some_and(|at| at >= inks.pairs.len()))
        {
            return Err(TextError::Spec("a text paint is missing".into()));
        }
        let fonts = self
            .sets
            .get_mut(&set)
            .ok_or(TextError::Stale("font set", set))?
            .collection(&spec);
        let mut paragraph = build(&spec, &inks, &fonts);
        let width = spec.width;
        paragraph.layout(width);
        let unresolved: Vec<u32> = paragraph
            .unresolved_codepoints()
            .into_iter()
            .map(|character| character as u32)
            .collect();
        self.shaped.insert(
            id,
            Rc::new(RefCell::new(Shaped {
                bytes: utf16_bytes(&spec.text),
                spec,
                inks,
                fonts,
                paragraph,
                width,
                hyphens: HashMap::new(),
                unresolved: unresolved.clone(),
            })),
        );
        Ok(unresolved)
    }

    pub fn release_shaped(&mut self, id: u32) -> bool {
        self.shaped.remove(&id).is_some()
    }

    /// Breaks shaped text `shaped` into lines `width` wide and keeps the result as paragraph
    /// `id`.
    pub fn arrange(
        &mut self,
        id: u32,
        shaped: u32,
        width: f32,
    ) -> Result<Rc<Paragraph>, TextError> {
        if self.paragraphs.contains_key(&id) {
            return Err(TextError::Spec("the paragraph is already held".into()));
        }
        if width.is_nan() || width < 0.0 {
            return Err(TextError::Spec("a paragraph is zero or more wide".into()));
        }
        let held = self
            .shaped
            .get(&shaped)
            .ok_or(TextError::Stale("shaped text", shaped))?;
        let paragraph = Rc::new(Paragraph::new(held, width));
        self.paragraph_bytes += paragraph.bytes;
        self.paragraphs.insert(id, paragraph.clone());
        Ok(paragraph)
    }

    pub fn paragraph(&self, id: u32) -> Result<&Rc<Paragraph>, TextError> {
        self.paragraphs
            .get(&id)
            .ok_or(TextError::Stale("paragraph", id))
    }

    pub fn release_paragraph(&mut self, id: u32) -> bool {
        let Some(paragraph) = self.paragraphs.remove(&id) else {
            return false;
        };
        self.paragraph_bytes -= paragraph.bytes;
        true
    }

    /// `[fonts, their bytes, font sets, shaped texts, paragraphs, bytes of their text]`.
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
