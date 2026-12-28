// SPDX-License-Identifier: BSD-3-Clause
//! Skia geometry from frame records. A frame and `Path.contains` read the same rows here.

use skia_safe::{Matrix, Path, PathBuilder, PathFillType, PathVerb, Point, RRect, Rect, Vector};

use crate::curve;
use crate::wire::{op, Record};

pub fn xywh(v: &[f64; 6]) -> Rect {
    let [x, y, width, height, ..] = *v;
    Rect::new(x as f32, y as f32, (x + width) as f32, (y + height) as f32)
}

/// The rounded rectangle of a command's record: `x, y, width, height, radius`, or the twelve
/// values of an `RRectSnapshot` when a corner row follows.
pub fn rounded(head: &Record, corners: Option<&Record>) -> RRect {
    let v = head.values.map(|value| value as f32);
    match corners {
        Some(row) => {
            let r = row.values.map(|value| value as f32);
            RRect::new_rect_radii(
                Rect::new(v[0], v[1], v[2], v[3]),
                &[
                    Vector::new(v[4], v[5]),
                    Vector::new(r[0], r[1]),
                    Vector::new(r[2], r[3]),
                    Vector::new(r[4], r[5]),
                ],
            )
        }
        None => RRect::new_rect_radii(xywh(&head.values), &[Vector::new(v[4], v[4]); 4]),
    }
}

/// Builds a path from its rows: one for each verb, and a corner row after `addRRect`.
pub fn path(rows: &[Record], even_odd: bool) -> Path {
    let mut builder = PathBuilder::new();
    builder.set_fill_type(if even_odd {
        PathFillType::EvenOdd
    } else {
        PathFillType::Winding
    });
    let mut rows = rows.iter();
    while let Some(row) = rows.next() {
        let v = row.values.map(|value| value as f32);
        let [a, b, c] = [0, 2, 4].map(|at| Point::new(v[at], v[at + 1]));
        let rect = Rect::new(v[0], v[1], v[2], v[3]);
        match row.color {
            1 => builder.move_to(a),
            2 => builder.r_move_to(a),
            3 => builder.line_to(a),
            4 => builder.r_line_to(a),
            5 => builder.quad_to(a, b),
            6 => builder.r_quad_to(a, b),
            7 => builder.cubic_to(a, b, c),
            8 => builder.r_cubic_to(a, b, c),
            9 => builder.conic_to(a, b, v[4]),
            10 => builder.r_conic_to(a, b, v[4]),
            11 => builder.close(),
            12 => builder.add_rect(rect, None, None),
            // From the right, as CanvasKit adds it.
            13 => builder.add_oval(rect, None, 1),
            // The wire reader admits no other verb, and `rows` gives this one its corner row.
            _ => builder.add_rrect(rounded(row, rows.next()), None, None),
        };
    }
    builder.detach()
}

/// The rows of a path query: `codes` holds the verb of each row a frame would carry and zero
/// for the corner row after `addRRect`; `values` six numbers a row.
pub fn query_rows(codes: &[u8], values: &[f64]) -> Option<Vec<Record>> {
    if values.len() != codes.len() * 6 || values.iter().any(|value| !value.is_finite()) {
        return None;
    }
    let mut corners = false;
    let mut rows = Vec::with_capacity(codes.len());
    for (&code, values) in codes.iter().zip(values.chunks_exact(6)) {
        if corners != (code == 0) || code > 14 {
            return None;
        }
        corners = code == 14;
        rows.push(Record {
            op: if code == 0 {
                op::RRECT_ROW
            } else {
                op::PATH_ROW
            },
            color: code.into(),
            flags: 0,
            id: 0,
            generation: 0.0,
            values: values.try_into().ok()?,
        });
    }
    (!corners).then_some(rows)
}

/// How far a line may run from the curve it stands for, in device pixels, as in Ganesh.
const CURVE_TOLERANCE: f32 = 0.2;

/// The path with lines in place of its curves, close enough for what `matrix` draws.
///
/// Skia tessellates a shadow with the curve code of Ganesh. Built without Ganesh it takes the
/// control points of a curve for points on it, and a pill at some sizes then counts as concave,
/// whose shadow comes out far too dark.
pub fn flat(path: &Path, matrix: &Matrix) -> Path {
    // Of a perspective matrix the scales are unknown; a small tolerance suits most of them.
    let (_, scale) = matrix.min_max_scales();
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        4.0
    };
    let tolerance = CURVE_TOLERANCE / scale;
    let mut builder = PathBuilder::new();
    builder.set_fill_type(path.fill_type());
    for part in path.iter() {
        let points = part.points();
        let at = |index: usize| [points[index].x, points[index].y];
        match part.verb() {
            PathVerb::Move => {
                builder.move_to(points[0]);
            }
            PathVerb::Line => {
                builder.line_to(points[1]);
            }
            PathVerb::Quad => {
                for [x, y] in curve::conic([at(0), at(1), at(2)], 1.0, tolerance) {
                    builder.line_to((x, y));
                }
            }
            PathVerb::Conic => {
                for [x, y] in curve::conic([at(0), at(1), at(2)], part.conic_weight(), tolerance) {
                    builder.line_to((x, y));
                }
            }
            PathVerb::Cubic => {
                for [x, y] in curve::cubic([at(0), at(1), at(2), at(3)], tolerance) {
                    builder.line_to((x, y));
                }
            }
            PathVerb::Close => {
                builder.close();
            }
        }
    }
    // Paths are built for each frame, so Skia would keep the shadow of each for nothing.
    builder.detach().with_is_volatile(true)
}
