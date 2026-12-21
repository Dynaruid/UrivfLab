// SPDX-License-Identifier: BSD-3-Clause
//! What a view holds apart from any surface: the pixels of its images, and path queries.
//!
//! A surface keeps textures, which go with its GPU device. The store keeps what a texture is
//! made from, so a surface opened after a loss receives every image again, and so a call that
//! draws nothing, such as a path hit test, needs no surface at all.

use std::collections::HashMap;
use std::fmt;

use vello_gpu::kurbo::{BezPath, ParamCurveNearest, PathEl, Point, Shape};

use crate::codec::Pixels;
use crate::geometry::path_from_rows;
use crate::wire::{op, Record};

/// Images a view holds at once, as CanvasKit bounded them.
pub const MAX_IMAGES: usize = 1024;
/// Pixel bytes a view holds at once (`webImageByteBudget`).
pub const MAX_BYTES: usize = 256 * 1024 * 1024;
/// `pathOperationLimit`.
pub const MAX_PATH_VERBS: usize = 4096;
const ADD_RRECT: u8 = 14;

#[derive(Debug, Clone, PartialEq)]
pub enum StoreError {
    Duplicate(u32),
    Count,
    Bytes(usize),
    Pixels { width: u32, height: u32, bytes: usize },
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Duplicate(id) => write!(f, "image {id} is already held"),
            Self::Count => write!(f, "a view holds at most {MAX_IMAGES} images"),
            Self::Bytes(bytes) => {
                write!(f, "the images of a view would hold {bytes} bytes, more than {MAX_BYTES}")
            }
            Self::Pixels {
                width,
                height,
                bytes,
            } => write!(f, "{width}x{height} pixels are not {bytes} bytes of RGBA"),
        }
    }
}

#[derive(Debug, Default)]
pub struct Store {
    images: HashMap<u32, Pixels>,
    bytes: usize,
}

impl Store {
    pub fn insert(&mut self, id: u32, pixels: Pixels) -> Result<(), StoreError> {
        let bytes = pixels.data.len();
        if bytes != pixels.width as usize * pixels.height as usize * 4 {
            return Err(StoreError::Pixels {
                width: pixels.width,
                height: pixels.height,
                bytes,
            });
        }
        if self.images.contains_key(&id) {
            return Err(StoreError::Duplicate(id));
        }
        if self.images.len() >= MAX_IMAGES {
            return Err(StoreError::Count);
        }
        if self.bytes + bytes > MAX_BYTES {
            return Err(StoreError::Bytes(self.bytes + bytes));
        }
        self.bytes += bytes;
        self.images.insert(id, pixels);
        Ok(())
    }

    pub fn remove(&mut self, id: u32) -> bool {
        match self.images.remove(&id) {
            Some(pixels) => {
                self.bytes -= pixels.data.len();
                true
            }
            None => false,
        }
    }

    pub fn get(&self, id: u32) -> Option<&Pixels> {
        self.images.get(&id)
    }

    pub fn len(&self) -> usize {
        self.images.len()
    }

    pub fn bytes(&self) -> usize {
        self.bytes
    }
}

/// The rows a frame would carry for a path: `codes` holds a verb for each row and zero for
/// the corner row after `addRRect`; `values` six numbers a row. `None` for rows no frame
/// could carry.
pub fn path_rows(codes: &[u8], values: &[f64]) -> Option<Vec<Record>> {
    if codes.len() > MAX_PATH_VERBS * 2
        || values.len() != codes.len() * 6
        || values.iter().any(|value| !value.is_finite())
    {
        return None;
    }
    let mut rows = Vec::with_capacity(codes.len());
    let mut corners = false;
    for (&code, values) in codes.iter().zip(values.chunks_exact(6)) {
        if corners != (code == 0) || code > ADD_RRECT {
            return None;
        }
        corners = code == ADD_RRECT;
        rows.push(Record {
            op: if code == 0 { op::RRECT_ROW } else { op::PATH_ROW },
            color: u32::from(code),
            flags: 0,
            id: 0,
            generation: 0.0,
            values: values.try_into().unwrap(),
        });
    }
    (!corners).then_some(rows)
}

/// The path with every contour closed, as a fill sees it.
fn closed(path: &BezPath) -> BezPath {
    let mut filled = BezPath::new();
    let mut open = false;
    for element in path.elements() {
        match element {
            PathEl::MoveTo(_) => {
                if open {
                    filled.close_path();
                }
                open = true;
            }
            PathEl::ClosePath => open = false,
            _ => {}
        }
        filled.push(*element);
    }
    if open {
        filled.close_path();
    }
    filled
}

/// Whether filling the path covers `point`. The path is the one a frame draws from the same
/// rows, so a hit test and the picture agree. A point on the outline counts as covered, as
/// `SkPath::contains` counts it.
pub fn contains(rows: &[Record], even_odd: bool, point: Point) -> bool {
    let path = closed(&path_from_rows(rows).path);
    if path.elements().is_empty() {
        return false;
    }
    let winding = path.winding(point);
    let inside = if even_odd {
        winding & 1 != 0
    } else {
        winding != 0
    };
    if inside {
        return true;
    }
    // The winding count leaves the outline to one side or the other by its direction.
    let bounds = path.bounding_box();
    let reach = bounds
        .x0
        .abs()
        .max(bounds.x1.abs())
        .max(bounds.y0.abs())
        .max(bounds.y1.abs())
        .max(1.0);
    let on_outline = (reach * 1e-12).powi(2);
    let touched = path
        .segments()
        .any(|segment| segment.nearest(point, 1e-9).distance_sq <= on_outline);
    touched
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(verbs: &[(u8, &[f64])]) -> Vec<Record> {
        let mut codes = Vec::new();
        let mut values = Vec::new();
        for (code, numbers) in verbs {
            codes.push(*code);
            let mut row = [0.0; 6];
            row[..numbers.len()].copy_from_slice(numbers);
            values.extend(row);
        }
        path_rows(&codes, &values).unwrap()
    }

    fn hit(path: &[Record], even_odd: bool, x: f64, y: f64) -> bool {
        contains(path, even_odd, Point::new(x, y))
    }

    #[test]
    fn the_fill_rule_decides_a_hole() {
        // An outer square and an inner one wound the same way.
        let same = rows(&[(12, &[0.0, 0.0, 30.0, 30.0]), (12, &[10.0, 10.0, 20.0, 20.0])]);
        assert!(hit(&same, false, 15.0, 15.0));
        assert!(!hit(&same, true, 15.0, 15.0));
        assert!(hit(&same, true, 5.0, 5.0));
        assert!(!hit(&same, true, 35.0, 5.0));
        // The inner square wound the other way is a hole under both rules.
        let hole = rows(&[
            (12, &[0.0, 0.0, 30.0, 30.0]),
            (1, &[10.0, 10.0]),
            (3, &[10.0, 20.0]),
            (3, &[20.0, 20.0]),
            (3, &[20.0, 10.0]),
            (11, &[]),
        ]);
        assert!(!hit(&hole, false, 15.0, 15.0));
        assert!(!hit(&hole, true, 15.0, 15.0));
        assert!(hit(&hole, false, 5.0, 15.0));
    }

    #[test]
    fn an_open_contour_fills_as_if_closed() {
        let open = rows(&[(1, &[0.0, 0.0]), (3, &[20.0, 0.0]), (3, &[0.0, 20.0])]);
        assert!(hit(&open, false, 5.0, 5.0));
        assert!(!hit(&open, false, 15.0, 15.0));
        // Two open contours, each closed on its own.
        let two = rows(&[
            (1, &[0.0, 0.0]),
            (3, &[10.0, 0.0]),
            (3, &[0.0, 10.0]),
            (1, &[40.0, 0.0]),
            (3, &[50.0, 0.0]),
            (3, &[40.0, 10.0]),
        ]);
        assert!(hit(&two, false, 2.0, 2.0));
        assert!(hit(&two, false, 42.0, 2.0));
        assert!(!hit(&two, false, 25.0, 2.0));
    }

    #[test]
    fn curves_bound_what_they_enclose() {
        // A circle of radius 10 around (10, 10).
        let oval = rows(&[(13, &[0.0, 0.0, 20.0, 20.0])]);
        let diagonal = 10.0 * std::f64::consts::FRAC_1_SQRT_2;
        assert!(hit(&oval, false, 10.0 + diagonal - 0.05, 10.0 + diagonal - 0.05));
        assert!(!hit(&oval, false, 10.0 + diagonal + 0.05, 10.0 + diagonal + 0.05));
        assert!(!hit(&oval, false, 1.0, 1.0));
        // A quadratic from (0, 0) to (20, 0) bulging to y = 10 at its middle.
        let quad = rows(&[(1, &[0.0, 0.0]), (5, &[10.0, 20.0, 20.0, 0.0])]);
        assert!(hit(&quad, false, 10.0, 9.9));
        assert!(!hit(&quad, false, 10.0, 10.1));
        // A cubic and a conic bound the same way.
        let cubic = rows(&[(1, &[0.0, 0.0]), (7, &[0.0, 20.0, 20.0, 20.0, 20.0, 0.0])]);
        assert!(hit(&cubic, false, 10.0, 14.9));
        assert!(!hit(&cubic, false, 10.0, 15.1));
        let conic = rows(&[
            (1, &[10.0, 0.0]),
            (9, &[10.0, 10.0, 0.0, 10.0, std::f64::consts::FRAC_1_SQRT_2]),
            (3, &[0.0, 0.0]),
        ]);
        assert!(hit(&conic, false, diagonal - 0.05, diagonal - 0.05));
        assert!(!hit(&conic, false, diagonal + 0.05, diagonal + 0.05));
        // A rounded rectangle leaves its corners out.
        let rounded = rows(&[(14, &[0.0, 0.0, 20.0, 20.0, 8.0, 8.0]), (0, &[8.0; 6])]);
        assert!(!hit(&rounded, false, 1.0, 1.0));
        assert!(hit(&rounded, false, 4.0, 4.0));
    }

    #[test]
    fn the_outline_counts_as_covered() {
        let square = rows(&[(12, &[0.0, 0.0, 10.0, 10.0])]);
        for (x, y) in [(0.0, 5.0), (10.0, 5.0), (5.0, 0.0), (5.0, 10.0), (10.0, 10.0)] {
            assert!(hit(&square, false, x, y), "({x}, {y})");
        }
        assert!(!hit(&square, false, 10.001, 5.0));
        assert!(!hit(&rows(&[]), false, 0.0, 0.0));
    }

    #[test]
    fn rows_no_frame_carries_are_refused() {
        assert!(path_rows(&[15], &[0.0; 6]).is_none());
        assert!(path_rows(&[1], &[0.0; 5]).is_none());
        assert!(path_rows(&[1], &[f64::NAN, 0.0, 0.0, 0.0, 0.0, 0.0]).is_none());
        // `addRRect` needs its corner row, and no other verb has one.
        assert!(path_rows(&[14], &[0.0; 6]).is_none());
        assert!(path_rows(&[1, 0], &[0.0; 12]).is_none());
    }

    #[test]
    fn the_store_counts_what_it_holds() {
        let pixels = |width: u32, height: u32| Pixels {
            width,
            height,
            data: vec![0; (width * height * 4) as usize],
        };
        let mut store = Store::default();
        store.insert(1, pixels(2, 2)).unwrap();
        assert_eq!(store.insert(1, pixels(1, 1)), Err(StoreError::Duplicate(1)));
        assert!(matches!(
            store.insert(
                2,
                Pixels {
                    width: 2,
                    height: 2,
                    data: vec![0; 3]
                }
            ),
            Err(StoreError::Pixels { .. })
        ));
        assert_eq!((store.len(), store.bytes()), (1, 16));
        assert_eq!(store.get(1).unwrap().width, 2);
        assert!(store.remove(1));
        assert!(!store.remove(1));
        assert_eq!((store.len(), store.bytes()), (0, 0));
    }
}
