// SPDX-License-Identifier: BSD-3-Clause
//! Outlines of glyphs, for the text palettev's glyph atlas does not take: large, turned,
//! leaning, widened or stroked glyphs.
//!
//! palettev would draw most of these itself, but never fitted to the rows of the target, and it
//! has nothing that widens a glyph. swash gives the outlines here fitted as it fits the glyphs
//! of the atlas, so text looks the same on both ways.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use kurbo::{Affine, BezPath, PathEl, Point};
use peniko::FontData;
use swash::scale::ScaleContext;
use swash::zeno::{Command, PathData, Transform};

/// Path elements kept, about 56 bytes each. All go when there are more.
const MAX_ELEMENTS: usize = 1 << 18;

/// How the outlines of a run are cut.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cut {
    /// Units an em takes.
    pub size: f32,
    /// Fits the outlines to whole units down the glyph, as text in pixels is.
    pub fitted: bool,
    /// The tangent of the angle it leans to the right by.
    pub lean: f32,
    /// How much wider each stem gets, half of it on each side.
    pub bold: f32,
}

/// The font a run draws with, and how: what its cached outlines have in common.
#[derive(PartialEq, Eq, Hash)]
struct Face {
    font: (u64, u32),
    coords: Box<[i16]>,
    size: u32,
    fitted: bool,
    lean: u32,
    bold: u32,
}

struct Outlines {
    context: ScaleContext,
    /// Where each font starts in its file, and the name swash caches what it reads by.
    fonts: HashMap<(u64, u32), Option<(u32, swash::CacheKey)>>,
    faces: HashMap<Face, HashMap<u16, Rc<BezPath>>>,
    elements: usize,
}

thread_local! {
    static OUTLINES: RefCell<Outlines> = RefCell::new(Outlines {
        context: ScaleContext::new(),
        fonts: HashMap::new(),
        faces: HashMap::new(),
        elements: 0,
    });
}

/// The outlines of glyphs in one path, y down, each put in its place by the transform it comes
/// with. A glyph without an outline adds nothing. Fill it by the nonzero rule.
pub fn joined(
    font: &FontData,
    coords: &[i16],
    cut: Cut,
    glyphs: impl Iterator<Item = (u16, Affine)>,
) -> BezPath {
    OUTLINES.with_borrow_mut(|outlines| outlines.joined(font, coords, cut, glyphs))
}

impl Outlines {
    fn joined(
        &mut self,
        font: &FontData,
        coords: &[i16],
        cut: Cut,
        glyphs: impl Iterator<Item = (u16, Affine)>,
    ) -> BezPath {
        let mut joined = BezPath::new();
        let name = (font.data.id(), font.index);
        let known = *self.fonts.entry(name).or_insert_with(|| {
            swash::FontRef::from_index(font.data.as_ref(), font.index as usize)
                .map(|found| (found.offset, found.key))
        });
        let Some((offset, key)) = known else {
            return joined;
        };
        if self.elements > MAX_ELEMENTS {
            self.faces.clear();
            self.elements = 0;
        }
        let face = self
            .faces
            .entry(Face {
                font: name,
                coords: coords.into(),
                size: cut.size.to_bits(),
                fitted: cut.fitted,
                lean: cut.lean.to_bits(),
                bold: cut.bold.to_bits(),
            })
            .or_default();
        let source = swash::FontRef {
            data: font.data.as_ref(),
            offset,
            key,
        };
        let mut context = Some(&mut self.context);
        let mut scaler = None;
        for (glyph, place) in glyphs {
            let outline = face.entry(glyph).or_insert_with(|| {
                let scaler = scaler.get_or_insert_with(|| {
                    let context = context.take().expect("one scaler for a run");
                    context
                        .builder(source)
                        .size(cut.size)
                        .hint(cut.fitted)
                        .normalized_coords(coords)
                        .build()
                });
                let outline = scaler
                    .scale_outline(glyph)
                    .map(|mut outline| {
                        if cut.lean != 0.0 {
                            outline.transform(&Transform::new(1.0, 0.0, cut.lean, 1.0, 0.0, 0.0));
                        }
                        // Moved outward, not stroked: palettev paints a fringe on every contour,
                        // and those of a stroke lie close enough inside to darken the edges.
                        if cut.bold > 0.0 {
                            let half = cut.bold / 2.0;
                            outline.embolden(half, half);
                            // swash keeps the lower left corner in place.
                            outline.transform(&Transform::translation(-half, -half));
                        }
                        path(outline.path())
                    })
                    .unwrap_or_default();
                self.elements += outline.elements().len();
                Rc::new(outline)
            });
            joined.extend(outline.iter().map(|element| place * element));
        }
        joined
    }
}

/// A path of swash, whose y runs up, with y down.
fn path(outline: impl PathData) -> BezPath {
    let at = |point: swash::zeno::Point| Point::new(f64::from(point.x), -f64::from(point.y));
    outline
        .commands()
        .map(|command| match command {
            Command::MoveTo(to) => PathEl::MoveTo(at(to)),
            Command::LineTo(to) => PathEl::LineTo(at(to)),
            Command::QuadTo(by, to) => PathEl::QuadTo(at(by), at(to)),
            Command::CurveTo(from, by, to) => PathEl::CurveTo(at(from), at(by), at(to)),
            Command::Close => PathEl::ClosePath,
        })
        .collect()
}

/// The width of the stroke Skia widens a font of `size` with where it has no bold face: a
/// twenty-fourth of small text and a thirty-second of large text.
pub fn bold_width(size: f64) -> f64 {
    let (small, large) = (1.0 / 24.0, 1.0 / 32.0);
    size * (small + (large - small) * ((size - 9.0) / 27.0).clamp(0.0, 1.0))
}

#[cfg(test)]
mod tests {
    use kurbo::Shape as _;

    use super::*;

    fn font() -> FontData {
        let input = crate::text::tests::Input::new("Ho", &["Roboto"]);
        let mut store = crate::text::tests::store(&["roboto"]);
        crate::text::tests::laid(&mut store, &input, 200.0).runs[0].font.clone()
    }

    fn cut(size: f32) -> Cut {
        Cut {
            size,
            fitted: false,
            lean: 0.0,
            bold: 0.0,
        }
    }

    fn glyph(font: &FontData, letter: char) -> u16 {
        swash::FontRef::from_index(font.data.as_ref(), font.index as usize)
            .unwrap()
            .charmap()
            .map(letter)
    }

    #[test]
    fn outlines_stand_on_the_baseline_and_move_with_their_transform() {
        let font = font();
        let letter = glyph(&font, 'H');
        let plain = joined(&font, &[], cut(100.0), [(letter, Affine::IDENTITY)].into_iter());
        let bounds = plain.bounding_box();
        assert!(bounds.y1.abs() < 1e-3 && bounds.y0 < -65.0 && bounds.y0 > -80.0, "{bounds:?}");
        let moved = [(letter, Affine::translate((10.0, 5.0))), (letter, Affine::IDENTITY)];
        let both = joined(&font, &[], cut(100.0), moved.into_iter()).bounding_box();
        assert!((both.x1 - bounds.x1 - 10.0).abs() < 1e-6 && (both.y1 - 5.0).abs() < 1e-3);
        let space = glyph(&font, ' ');
        assert!(joined(&font, &[], cut(100.0), [(space, Affine::IDENTITY)].into_iter()).is_empty());
    }

    #[test]
    fn fitted_outlines_end_on_whole_rows() {
        let font = font();
        let letter = [(glyph(&font, 'H'), Affine::IDENTITY)];
        let loose = joined(&font, &[], cut(15.0), letter.into_iter()).bounding_box();
        let fitted = Cut {
            fitted: true,
            ..cut(15.0)
        };
        let fitted = joined(&font, &[], fitted, letter.into_iter()).bounding_box();
        assert!((loose.y0 - loose.y0.round()).abs() > 0.1, "{loose:?}");
        assert!((fitted.y0 - fitted.y0.round()).abs() < 0.02, "{fitted:?}");
        // Only down the glyph: the advances stay those the layout measured.
        assert!((loose.x0 - fitted.x0).abs() < 0.05 && (loose.x1 - fitted.x1).abs() < 0.05);
    }

    #[test]
    fn a_widened_outline_keeps_its_middle_and_its_hole() {
        let font = font();
        let letter = [(glyph(&font, 'o'), Affine::IDENTITY)];
        let plain = joined(&font, &[], cut(100.0), letter.into_iter());
        let bold = Cut {
            bold: 4.0,
            ..cut(100.0)
        };
        let bold = joined(&font, &[], bold, letter.into_iter());
        let (before, after) = (plain.bounding_box(), bold.bounding_box());
        assert!((before.x0 - after.x0 - 2.0).abs() < 0.3, "{before:?} {after:?}");
        assert!((after.y1 - before.y1 - 2.0).abs() < 0.3);
        let middle = before.center();
        assert_eq!(bold.winding(middle), 0);
        // The stem on the left, across its whole width.
        let stem = (0..200)
            .map(|step| Point::new(after.x0 + 0.05 + f64::from(step) * 0.05, middle.y))
            .take_while(|point| point.x < before.x0 + 6.0);
        for point in stem {
            assert_ne!(bold.winding(point), 0, "{point:?}");
        }
        assert!((bold_width(9.0) - 0.375).abs() < 1e-9 && (bold_width(72.0) - 2.25).abs() < 1e-9);
    }
}
