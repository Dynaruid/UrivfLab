// SPDX-License-Identifier: BSD-3-Clause
//! The description of a text as the SDK writes it (`text-spec.ts`), read without Skia.

use crate::effect::Refusal;

const HEADER: usize = 16;
const STYLE_FIELDS: usize = 24;
const PLACEHOLDER_FIELDS: usize = 6;
const OBJECT: char = '\u{fffc}';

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
    /// Straight ARGB, as is `background`, which is zero for none.
    pub color: u32,
    pub background: u32,
    pub size: f32,
    pub weight: i32,
    pub italic: bool,
    pub letter_spacing: f32,
    pub word_spacing: f32,
    /// The line height as a multiple of the font size.
    pub height: Option<f32>,
    pub half_leading: bool,
    /// Bits: 1 underline, 2 overline, 4 line through.
    pub decoration: u32,
    pub decoration_color: Option<u32>,
    pub decoration_thickness: f32,
    /// 0 solid, 1 double, 2 dotted, 3 dashed, 4 wavy.
    pub decoration_style: u32,
    pub locale: Option<String>,
    pub families: Vec<String>,
    pub features: Vec<(String, i32)>,
    pub variations: Vec<(String, f32)>,
    pub shadows: Vec<Shadow>,
    /// The style's place among those with paints of their own: the text's paints hold its
    /// foreground at twice this, and its background after it.
    pub paints: Option<usize>,
    pub ideographic: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placeholder {
    /// The byte of the object character it stands for.
    pub byte: usize,
    pub width: f32,
    pub height: f32,
    /// 0 baseline, 1 above baseline, 2 below baseline, 3 top, 4 bottom, 5 middle.
    pub alignment: u32,
    pub ideographic: bool,
    pub baseline_offset: f32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Strut {
    pub style: usize,
    pub leading: f32,
    pub force: bool,
}

/// A text and everything that decides its shape.
#[derive(Debug, Clone, PartialEq)]
pub struct Spec {
    pub text: String,
    pub rtl: bool,
    /// 0 left, 1 right, 2 center, 3 justify, 4 start, 5 end.
    pub align: u32,
    /// Zero for no limit.
    pub max_lines: usize,
    pub ellipsis: Option<String>,
    pub hyphens_hidden: bool,
    /// Bit 0: the first line keeps its font ascent; bit 1: the last line its font descent.
    pub height_behavior: u32,
    pub strut: Option<Strut>,
    /// The width the text is laid out at first, infinite for no limit.
    pub width: f32,
    pub styles: Vec<Style>,
    /// A style and the byte its run ends before, in text order, covering the text.
    pub runs: Vec<(usize, usize)>,
    pub placeholders: Vec<Placeholder>,
}

/// The byte of every UTF-16 index of a text, and of its end. A low surrogate has its pair's.
pub fn utf16_bytes(text: &str) -> Vec<u32> {
    let mut bytes = Vec::with_capacity(text.len() + 1);
    for (index, character) in text.char_indices() {
        bytes.extend(std::iter::repeat_n(index as u32, character.len_utf16()));
    }
    bytes.push(text.len() as u32);
    bytes
}

fn integer(value: f64, limit: usize, what: Refusal) -> Result<usize, Refusal> {
    if value >= 0.0 && value.fract() == 0.0 && value <= limit as f64 {
        Ok(value as usize)
    } else {
        Err(what)
    }
}

fn color(value: f64) -> Result<u32, Refusal> {
    integer(value, u32::MAX as usize, "a color is not 32 bits").map(|value| value as u32)
}

/// `count` groups of `each` numbers from `offset`.
fn list(values: &[f64], offset: f64, count: f64, each: usize) -> Result<&[f64], Refusal> {
    let offset = integer(offset, values.len(), "a list starts outside its values")?;
    let count = integer(count, values.len(), "a list ends outside its values")?;
    values
        .get(offset..offset + count * each)
        .ok_or("a list ends outside its values")
}

impl Spec {
    /// Reads the text, `strings` joined by NUL, and `numbers` holding a header, the styles, the
    /// runs, the placeholders and the lists the styles point into.
    pub fn parse(text: &str, strings: &str, numbers: &[f64]) -> Result<Self, Refusal> {
        let strings: Vec<&str> = strings.split('\0').collect();
        let string = |index: f64| -> Result<Option<String>, Refusal> {
            if index < 0.0 {
                return Ok(None);
            }
            let index = integer(index, strings.len() - 1, "a string is missing")?;
            Ok(Some(strings[index].to_owned()))
        };
        let header = numbers.get(..HEADER).ok_or("the header ends early")?;
        let style_count = integer(header[9], 4096, "too many styles")?;
        let run_count = integer(header[10], 1 << 20, "too many runs")?;
        let placeholder_count = integer(header[11], 1 << 20, "too many placeholders")?;
        let runs_at = HEADER + style_count * STYLE_FIELDS;
        let placeholders_at = runs_at + run_count * 2;
        let extras_at = placeholders_at + placeholder_count * PLACEHOLDER_FIELDS;
        let extras = numbers.get(extras_at..).ok_or("the lists are missing")?;

        let styles = numbers[HEADER..runs_at]
            .chunks_exact(STYLE_FIELDS)
            .map(|fields| style(fields, extras, &string))
            .collect::<Result<Vec<_>, _>>()?;
        if styles.is_empty() {
            return Err("a text needs a style");
        }
        let named = |value: f64| integer(value, styles.len() - 1, "a style is missing");
        let bytes = utf16_bytes(text);
        let byte = |value: f64| -> Result<usize, Refusal> {
            let unit = integer(value, bytes.len() - 1, "an offset is outside the text")?;
            Ok(bytes[unit] as usize)
        };

        let mut runs: Vec<(usize, usize)> = Vec::with_capacity(run_count + 1);
        let mut covered = 0;
        for pair in numbers[runs_at..placeholders_at].chunks_exact(2) {
            let end = byte(pair[1])?;
            if end < covered {
                return Err("the runs are out of order");
            }
            if end > covered {
                runs.push((named(pair[0])?, end));
                covered = end;
            }
        }
        if covered < text.len() {
            runs.push((0, text.len()));
        }

        let mut placeholders: Vec<Placeholder> = Vec::with_capacity(placeholder_count);
        for fields in numbers[placeholders_at..extras_at].chunks_exact(PLACEHOLDER_FIELDS) {
            let at = byte(fields[0])?;
            if !text[at..].starts_with(OBJECT)
                || placeholders.last().is_some_and(|last| last.byte >= at)
            {
                return Err("a placeholder is not at an object character");
            }
            placeholders.push(Placeholder {
                byte: at,
                width: (fields[1] as f32).max(0.0),
                height: (fields[2] as f32).max(0.0),
                alignment: integer(fields[3], 5, "unknown placeholder alignment")? as u32,
                ideographic: fields[4] != 0.0,
                baseline_offset: fields[5] as f32,
            });
        }

        let strut = if header[6] < 0.0 {
            None
        } else {
            Some(Strut {
                style: named(header[6])?,
                leading: header[7] as f32,
                force: header[8] != 0.0,
            })
        };
        Ok(Self {
            text: text.to_owned(),
            rtl: header[0] != 0.0,
            align: integer(header[1], 5, "unknown alignment")? as u32,
            max_lines: integer(header[2], u32::MAX as usize, "too many lines")?,
            ellipsis: string(header[3])?.filter(|ellipsis| !ellipsis.is_empty()),
            hyphens_hidden: header[4] != 0.0,
            height_behavior: integer(header[5], 3, "unknown height behavior")? as u32,
            strut,
            width: if header[12].is_nan() {
                f32::INFINITY
            } else {
                header[12] as f32
            },
            styles,
            runs,
            placeholders,
        })
    }

    /// The style of the character at `byte`.
    pub fn style_at(&self, byte: usize) -> usize {
        let at = self.runs.partition_point(|run| run.1 <= byte);
        self.runs
            .get(at)
            .or(self.runs.last())
            .map_or(0, |run| run.0)
    }
}

fn style(
    fields: &[f64],
    extras: &[f64],
    string: &impl Fn(f64) -> Result<Option<String>, Refusal>,
) -> Result<Style, Refusal> {
    let numbers = [2, 3, 5, 6, 11].map(|index| fields[index]);
    if numbers.iter().any(|value| !value.is_finite()) {
        return Err("a style holds a number that is not one");
    }
    let tagged = |offset: f64, count: f64| -> Result<Vec<(String, f64)>, Refusal> {
        let mut tags = Vec::new();
        for pair in list(extras, offset, count, 2)?.chunks_exact(2) {
            if let Some(tag) = string(pair[0])? {
                tags.push((tag, pair[1]));
            }
        }
        Ok(tags)
    };
    let mut families = Vec::new();
    for &index in list(extras, fields[14], fields[15], 1)? {
        families.extend(string(index)?);
    }
    let mut shadows = Vec::new();
    for shadow in list(extras, fields[20], fields[21], 4)?.chunks_exact(4) {
        shadows.push(Shadow {
            color: color(shadow[0])?,
            dx: shadow[1] as f32,
            dy: shadow[2] as f32,
            sigma: shadow[3] as f32,
        });
    }
    Ok(Style {
        color: color(fields[0])?,
        background: color(fields[1])?,
        size: fields[2] as f32,
        weight: fields[3] as i32,
        italic: fields[4] != 0.0,
        letter_spacing: fields[5] as f32,
        word_spacing: fields[6] as f32,
        height: (!fields[7].is_nan()).then_some(fields[7] as f32),
        half_leading: fields[8] != 0.0,
        decoration: integer(fields[9], 7, "unknown decoration")? as u32,
        decoration_color: if fields[10].is_nan() {
            None
        } else {
            Some(color(fields[10])?)
        },
        decoration_thickness: fields[11] as f32,
        decoration_style: integer(fields[12], 4, "unknown decoration style")? as u32,
        locale: string(fields[13])?,
        families,
        features: tagged(fields[16], fields[17])?
            .into_iter()
            .map(|(tag, value)| (tag, value as i32))
            .collect(),
        variations: tagged(fields[18], fields[19])?
            .into_iter()
            .map(|(tag, value)| (tag, value as f32))
            .collect(),
        shadows,
        paints: if fields[22].is_nan() {
            None
        } else {
            Some(integer(fields[22], 4096, "too many text paints")?)
        },
        ideographic: fields[23] != 0.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A header, one style of `family`, the runs and the placeholders.
    fn numbers(runs: &[[f64; 2]], placeholders: &[[f64; 6]]) -> Vec<f64> {
        let mut numbers = vec![0.0; HEADER];
        numbers[1] = 4.0;
        numbers[3] = -1.0;
        numbers[6] = -1.0;
        numbers[9] = 2.0;
        numbers[10] = runs.len() as f64;
        numbers[11] = placeholders.len() as f64;
        numbers[12] = 120.0;
        for size in [16.0, 24.0] {
            let mut style = vec![0.0; STYLE_FIELDS];
            style[0] = f64::from(0xff11_2233_u32);
            style[2] = size;
            style[3] = 400.0;
            style[7] = f64::NAN;
            style[10] = f64::NAN;
            style[11] = 1.0;
            style[13] = -1.0;
            style[15] = 1.0;
            style[18] = 1.0;
            style[19] = 1.0;
            style[22] = f64::NAN;
            numbers.extend(style);
        }
        numbers.extend(runs.iter().flatten());
        numbers.extend(placeholders.iter().flatten());
        numbers.extend([0.0, 1.0, 550.0]);
        numbers
    }

    #[test]
    fn runs_end_at_bytes_and_cover_the_text() {
        let spec = Spec::parse("가a😀b", "Sans\0wght", &numbers(&[[1.0, 2.0]], &[])).unwrap();
        // One unit of three bytes and one of one; the rest takes the paragraph's style.
        assert_eq!(spec.runs, [(1, 4), (0, 9)]);
        assert_eq!((spec.style_at(3), spec.style_at(4)), (1, 0));
        assert_eq!(spec.styles[0].families, ["Sans"]);
        assert_eq!(spec.styles[1].variations, [("wght".to_owned(), 550.0)]);
        assert_eq!((spec.align, spec.width, spec.max_lines), (4, 120.0, 0));
        assert_eq!(utf16_bytes("가a😀b"), [0, 3, 4, 4, 8, 9]);
    }

    #[test]
    fn a_text_without_a_width_has_no_limit() {
        let mut values = numbers(&[], &[]);
        values[12] = f64::NAN;
        let spec = Spec::parse("abc", "Sans\0wght", &values).unwrap();
        assert_eq!(spec.width, f32::INFINITY);
    }

    #[test]
    fn placeholders_stand_at_object_characters() {
        let placed = |offset: f64| {
            Spec::parse(
                "a\u{fffc}b",
                "Sans\0wght",
                &numbers(&[], &[[offset, 10.0, 12.0, 5.0, 0.0, 2.0]]),
            )
        };
        let spec = placed(1.0).unwrap();
        assert_eq!(
            (spec.placeholders[0].byte, spec.placeholders[0].alignment),
            (1, 5)
        );
        assert_eq!(
            placed(0.0),
            Err("a placeholder is not at an object character")
        );
        assert_eq!(placed(9.0), Err("an offset is outside the text"));
    }

    #[test]
    fn a_damaged_description_is_refused() {
        let refused = |change: fn(&mut Vec<f64>)| {
            let mut values = numbers(&[[0.0, 1.0], [1.0, 2.0]], &[]);
            change(&mut values);
            Spec::parse("abc", "Sans\0wght", &values).unwrap_err()
        };
        assert_eq!(
            refused(|values| values.truncate(3)),
            "the header ends early"
        );
        assert_eq!(refused(|values| values[9] = 0.0), "a text needs a style");
        assert_eq!(refused(|values| values[9] = 900.0), "the lists are missing");
        assert_eq!(
            refused(|values| values[HEADER + 2] = f64::NAN),
            "a style holds a number that is not one"
        );
        assert_eq!(
            refused(|values| values[HEADER + 15] = 9.0),
            "a list ends outside its values"
        );
        assert_eq!(
            refused(|values| values[HEADER + 48] = 7.0),
            "a style is missing"
        );
        assert_eq!(
            refused(|values| values[HEADER + 49] = 3.0),
            "the runs are out of order"
        );
    }
}
