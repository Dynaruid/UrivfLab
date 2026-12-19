// SPDX-License-Identifier: BSD-3-Clause
//! Shapes from frame records, with Skia's meaning.
//!
//! Paths follow `SkPathBuilder`: relative verbs start at the current point, a verb without a
//! contour starts one at the last contour's start, and `addRect`, `addOval` and `addRRect`
//! wind clockwise as CanvasKit adds them. Conics become quadratics by Skia's halving rule.
//! Rounded rectangles scale their radii down to fit, as `SkRRect` does.

use vello_gpu::kurbo::{BezPath, Point, Rect, Vec2};

use crate::wire::Record;

/// The cubic control distance that draws a quarter circle.
const KAPPA: f64 = 0.552_284_749_830_793_4;
/// Skia splits a conic into at most 2^4 quadratics.
const MAX_CONIC_HALVINGS: u32 = 4;
/// `SkConic::computeQuadPOW2` tolerance, in the units the path is drawn in.
const CONIC_TOLERANCE: f64 = 0.25;

/// A rounded rectangle: edges, then the x and y radius of the top-left, top-right,
/// bottom-right and bottom-left corners.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RoundedRect {
    pub rect: Rect,
    pub radii: [(f64, f64); 4],
}

impl RoundedRect {
    /// The rounded rectangle Skia draws for these values: sorted edges, a corner with either
    /// radius at zero made square, and radii scaled so that no side overflows.
    pub fn new(rect: Rect, radii: [(f64, f64); 4]) -> Self {
        let rect = rect.abs();
        let mut radii = radii.map(|(x, y)| {
            if x > 0.0 && y > 0.0 && x.is_finite() && y.is_finite() {
                (x, y)
            } else {
                (0.0, 0.0)
            }
        });
        let (width, height) = (rect.width(), rect.height());
        let [tl, tr, br, bl] = radii;
        let mut scale: f64 = 1.0;
        for (sum, side) in [
            (tl.0 + tr.0, width),
            (bl.0 + br.0, width),
            (tl.1 + bl.1, height),
            (tr.1 + br.1, height),
        ] {
            if sum > side && sum > 0.0 {
                scale = scale.min(side / sum);
            }
        }
        if scale < 1.0 {
            for corner in &mut radii {
                *corner = (corner.0 * scale, corner.1 * scale);
            }
        }
        if width <= 0.0 || height <= 0.0 {
            radii = [(0.0, 0.0); 4];
        }
        Self { rect, radii }
    }

    pub fn uniform(rect: Rect, radius: f64) -> Self {
        Self::new(rect, [(radius, radius); 4])
    }

    /// From the twelve values of an `RRectSnapshot`: a command record's first six values and
    /// its corner row.
    pub fn from_records(head: &Record, row: &Record) -> Self {
        let v = &head.values;
        let r = &row.values;
        Self::new(
            Rect::new(v[0], v[1], v[2], v[3]),
            [(v[4], v[5]), (r[0], r[1]), (r[2], r[3]), (r[4], r[5])],
        )
    }

    /// From a record whose values are `x, y, width, height, radius`.
    pub fn from_xywh_radius(values: &[f64; 6]) -> Self {
        Self::uniform(
            Rect::new(
                values[0],
                values[1],
                values[0] + values[2],
                values[1] + values[3],
            ),
            values[4],
        )
    }

    pub fn is_rect(&self) -> bool {
        self.radii.iter().all(|&(x, y)| x == 0.0 || y == 0.0)
    }

    /// The one radius every corner shares, when the corners are circular and equal.
    pub fn simple_radius(&self) -> Option<f64> {
        let (x, y) = self.radii[0];
        let close = |a: f64, b: f64| (a - b).abs() <= 1.0 / 4096.0 * a.abs().max(b.abs()).max(1.0);
        self.radii
            .iter()
            .all(|&(cx, cy)| close(cx, x) && close(cy, y) && close(cx, cy))
            .then_some(x)
    }

    /// Whether the shape is an ellipse: each radius is half the side it lies along.
    pub fn is_oval(&self) -> bool {
        let (hx, hy) = (self.rect.width() / 2.0, self.rect.height() / 2.0);
        hx > 0.0
            && hy > 0.0
            && self
                .radii
                .iter()
                .all(|&(x, y)| (x - hx).abs() <= 1e-6 * hx && (y - hy).abs() <= 1e-6 * hy)
    }

    /// Appends the outline clockwise, starting at the top edge.
    pub fn append_to(&self, path: &mut BezPath) {
        let Rect { x0, y0, x1, y1 } = self.rect;
        let [tl, tr, br, bl] = self.radii;
        path.move_to((x0 + tl.0, y0));
        path.line_to((x1 - tr.0, y0));
        corner(path, (x1 - tr.0, y0), (x1, y0), (x1, y0 + tr.1));
        path.line_to((x1, y1 - br.1));
        corner(path, (x1, y1 - br.1), (x1, y1), (x1 - br.0, y1));
        path.line_to((x0 + bl.0, y1));
        corner(path, (x0 + bl.0, y1), (x0, y1), (x0, y1 - bl.1));
        path.line_to((x0, y0 + tl.1));
        corner(path, (x0, y0 + tl.1), (x0, y0), (x0 + tl.0, y0));
        path.close_path();
    }

    pub fn to_path(&self) -> BezPath {
        let mut path = BezPath::new();
        self.append_to(&mut path);
        path
    }
}

/// A quarter ellipse from `from` to `to` whose tangents meet at `apex`. Nothing for a square
/// corner.
fn corner(path: &mut BezPath, from: (f64, f64), apex: (f64, f64), to: (f64, f64)) {
    if from == apex || to == apex {
        if from != to {
            path.line_to(to);
        }
        return;
    }
    let from = Point::from(from);
    let apex = Point::from(apex);
    let to = Point::from(to);
    path.curve_to(from + (apex - from) * KAPPA, to + (apex - to) * KAPPA, to);
}

/// The ellipse inside `rect`, clockwise from the right, as CanvasKit's `addOval` adds it.
pub fn append_oval(path: &mut BezPath, rect: Rect) {
    let rect = rect.abs();
    let (cx, cy) = (rect.center().x, rect.center().y);
    let Rect { x0, y0, x1, y1 } = rect;
    path.move_to((x1, cy));
    corner(path, (x1, cy), (x1, y1), (cx, y1));
    corner(path, (cx, y1), (x0, y1), (x0, cy));
    corner(path, (x0, cy), (x0, y0), (cx, y0));
    corner(path, (cx, y0), (x1, y0), (x1, cy));
    path.close_path();
}

/// The rectangle as `SkPath::addRect` adds it: clockwise from the top-left corner.
pub fn append_rect(path: &mut BezPath, rect: Rect) {
    path.move_to((rect.x0, rect.y0));
    path.line_to((rect.x1, rect.y0));
    path.line_to((rect.x1, rect.y1));
    path.line_to((rect.x0, rect.y1));
    path.close_path();
}

/// How a path is filled, from `PathSnapshot.fillType`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FillRule {
    NonZero,
    EvenOdd,
}

/// A recognised simple shape, which draws faster and casts the analytic shadow.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Simple {
    Rect(Rect),
    Rounded(RoundedRect),
    Oval(Rect),
}

#[derive(Debug, Clone, PartialEq)]
pub struct PathShape {
    pub path: BezPath,
    /// Set when the path is exactly one rectangle, oval or rounded rectangle.
    pub simple: Option<Simple>,
}

/// Builds a path from its rows: one `PATH_ROW` for each verb, and a corner row after
/// `addRRect`. `rows` holds exactly the records after the command head.
pub fn path_from_rows(rows: &[Record]) -> PathShape {
    let mut builder = PathBuilder::default();
    let mut simple = None;
    let mut verbs = 0;
    let mut index = 0;
    while index < rows.len() {
        let row = &rows[index];
        let v = &row.values;
        index += 1;
        verbs += 1;
        match row.color {
            1 => builder.move_to(Point::new(v[0], v[1])),
            2 => builder.move_to(builder.last + Vec2::new(v[0], v[1])),
            3 => builder.line_to(Point::new(v[0], v[1])),
            4 => builder.line_to(builder.last + Vec2::new(v[0], v[1])),
            5 => builder.quad_to(Point::new(v[0], v[1]), Point::new(v[2], v[3])),
            6 => {
                let at = builder.last.to_vec2();
                builder.quad_to(Point::new(v[0], v[1]) + at, Point::new(v[2], v[3]) + at)
            }
            7 => builder.cubic_to(
                Point::new(v[0], v[1]),
                Point::new(v[2], v[3]),
                Point::new(v[4], v[5]),
            ),
            8 => {
                let at = builder.last.to_vec2();
                builder.cubic_to(
                    Point::new(v[0], v[1]) + at,
                    Point::new(v[2], v[3]) + at,
                    Point::new(v[4], v[5]) + at,
                )
            }
            9 => builder.conic_to(Point::new(v[0], v[1]), Point::new(v[2], v[3]), v[4]),
            10 => {
                let at = builder.last.to_vec2();
                builder.conic_to(
                    Point::new(v[0], v[1]) + at,
                    Point::new(v[2], v[3]) + at,
                    v[4],
                )
            }
            11 => builder.close(),
            12 => {
                let rect = Rect::new(v[0], v[1], v[2], v[3]);
                builder.add(|path| append_rect(path, rect));
                simple = Some(Simple::Rect(rect));
            }
            13 => {
                let rect = Rect::new(v[0], v[1], v[2], v[3]);
                builder.add(|path| append_oval(path, rect));
                simple = Some(Simple::Oval(rect.abs()));
            }
            14 => {
                let corners = rows.get(index).copied().unwrap_or(*row);
                index += 1;
                let rounded = RoundedRect::from_records(row, &corners);
                builder.add(|path| {
                    if rounded.is_rect() {
                        append_rect(path, rounded.rect)
                    } else {
                        rounded.append_to(path)
                    }
                });
                simple = Some(if rounded.is_rect() {
                    Simple::Rect(rounded.rect)
                } else if rounded.is_oval() {
                    Simple::Oval(rounded.rect)
                } else {
                    Simple::Rounded(rounded)
                });
            }
            // The wire reader admits only the verbs above.
            _ => {}
        }
    }
    PathShape {
        path: builder.path,
        simple: if verbs == 1 { simple } else { None },
    }
}

/// Tracks the current point and contour the way `SkPathBuilder` does.
struct PathBuilder {
    path: BezPath,
    last: Point,
    /// Where the open or last contour started.
    start: Point,
    /// No contour is open: the next drawing verb starts one at `start`.
    needs_move: bool,
}

impl Default for PathBuilder {
    fn default() -> Self {
        Self {
            path: BezPath::new(),
            last: Point::ZERO,
            start: Point::ZERO,
            needs_move: true,
        }
    }
}

impl PathBuilder {
    fn move_to(&mut self, point: Point) {
        // A move after a move replaces it.
        if let Some(vello_gpu::kurbo::PathEl::MoveTo(_)) = self.path.elements().last() {
            self.path.pop();
        }
        self.path.move_to(point);
        self.last = point;
        self.start = point;
        self.needs_move = false;
    }

    fn ensure_move(&mut self) {
        if self.needs_move {
            self.move_to(self.start);
        }
    }

    fn line_to(&mut self, point: Point) {
        self.ensure_move();
        self.path.line_to(point);
        self.last = point;
    }

    fn quad_to(&mut self, control: Point, end: Point) {
        self.ensure_move();
        self.path.quad_to(control, end);
        self.last = end;
    }

    fn cubic_to(&mut self, a: Point, b: Point, end: Point) {
        self.ensure_move();
        self.path.curve_to(a, b, end);
        self.last = end;
    }

    fn conic_to(&mut self, control: Point, end: Point, weight: f64) {
        if !(weight > 0.0) || !weight.is_finite() {
            // Skia draws a line for a conic it cannot use.
            return self.line_to(end);
        }
        if weight == 1.0 {
            return self.quad_to(control, end);
        }
        self.ensure_move();
        let from = self.last;
        let halvings = conic_halvings(from, control, end, weight);
        push_conic(&mut self.path, from, control, end, weight, halvings);
        self.last = end;
    }

    fn close(&mut self) {
        if !self.needs_move {
            self.path.close_path();
        }
        self.last = self.start;
        self.needs_move = true;
    }

    /// Adds a closed contour; the current point becomes its start.
    fn add(&mut self, append: impl FnOnce(&mut BezPath)) {
        let before = self.path.elements().len();
        append(&mut self.path);
        if let Some(vello_gpu::kurbo::PathEl::MoveTo(point)) = self.path.elements().get(before) {
            self.start = *point;
            self.last = *point;
        }
        self.needs_move = true;
    }
}

/// `SkConic::computeQuadPOW2`.
fn conic_halvings(p0: Point, p1: Point, p2: Point, weight: f64) -> u32 {
    let a = weight - 1.0;
    let k = a / (4.0 * (2.0 + a));
    let x = k * (p0.x - 2.0 * p1.x + p2.x);
    let y = k * (p0.y - 2.0 * p1.y + p2.y);
    let mut error = (x * x + y * y).sqrt();
    let mut halvings = 0;
    while halvings < MAX_CONIC_HALVINGS && error > CONIC_TOLERANCE {
        error *= 0.25;
        halvings += 1;
    }
    halvings
}

/// Appends the conic as `2^halvings` quadratics, halving it as `SkConic::chop` does.
fn push_conic(path: &mut BezPath, p0: Point, p1: Point, p2: Point, weight: f64, halvings: u32) {
    if halvings == 0 {
        path.quad_to(p1, p2);
        return;
    }
    let scale = 1.0 / (1.0 + weight);
    let weighted = p1.to_vec2() * weight;
    let middle = ((p0.to_vec2() + weighted * 2.0 + p2.to_vec2()) * (0.5 * scale)).to_point();
    let first = ((p0.to_vec2() + weighted) * scale).to_point();
    let second = ((weighted + p2.to_vec2()) * scale).to_point();
    let half = (0.5 + weight * 0.5).sqrt();
    push_conic(path, p0, first, middle, half, halvings - 1);
    push_conic(path, middle, second, p2, half, halvings - 1);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::op;
    use crate::wire::tests::record;
    use vello_gpu::kurbo::{PathEl, Shape};

    fn verb(code: u32, values: &[f64]) -> Record {
        record(op::PATH_ROW, code, values)
    }

    #[test]
    fn relative_verbs_follow_the_current_point_and_close_returns_to_the_start() {
        let shape = path_from_rows(&[
            verb(1, &[10.0, 10.0]),
            verb(4, &[5.0, 0.0]),
            verb(11, &[]),
            // After a close the next line starts a contour at the last start.
            verb(4, &[0.0, 5.0]),
        ]);
        let elements: Vec<_> = shape.path.elements().to_vec();
        assert_eq!(
            elements,
            vec![
                PathEl::MoveTo((10.0, 10.0).into()),
                PathEl::LineTo((15.0, 10.0).into()),
                PathEl::ClosePath,
                PathEl::MoveTo((10.0, 10.0).into()),
                PathEl::LineTo((10.0, 15.0).into()),
            ]
        );
        assert_eq!(shape.simple, None);
    }

    #[test]
    fn a_lone_shape_is_recognised() {
        let rect = path_from_rows(&[verb(12, &[0.0, 0.0, 4.0, 2.0])]);
        assert_eq!(
            rect.simple,
            Some(Simple::Rect(Rect::new(0.0, 0.0, 4.0, 2.0)))
        );
        let rounded = path_from_rows(&[
            verb(14, &[0.0, 0.0, 10.0, 10.0, 2.0, 2.0]),
            record(op::RRECT_ROW, 0, &[2.0, 2.0, 2.0, 2.0, 2.0, 2.0]),
        ]);
        match rounded.simple {
            Some(Simple::Rounded(value)) => assert_eq!(value.simple_radius(), Some(2.0)),
            other => panic!("expected a rounded rectangle, got {other:?}"),
        }
        let circle = path_from_rows(&[
            verb(14, &[0.0, 0.0, 10.0, 10.0, 5.0, 5.0]),
            record(op::RRECT_ROW, 0, &[5.0, 5.0, 5.0, 5.0, 5.0, 5.0]),
        ]);
        assert_eq!(
            circle.simple,
            Some(Simple::Oval(Rect::new(0.0, 0.0, 10.0, 10.0)))
        );
    }

    #[test]
    fn rounded_rectangles_shrink_radii_that_overflow() {
        let rounded = RoundedRect::uniform(Rect::new(0.0, 0.0, 10.0, 4.0), 5.0);
        assert_eq!(rounded.radii[0], (2.0, 2.0));
        let square = RoundedRect::new(
            Rect::new(0.0, 0.0, 4.0, 4.0),
            [(3.0, 0.0), (1.0, 1.0), (1.0, 1.0), (1.0, 1.0)],
        );
        assert_eq!(square.radii[0], (0.0, 0.0));
        assert!(!square.is_rect());
    }

    #[test]
    fn conics_become_quadratics_close_to_the_curve() {
        let weight = std::f64::consts::FRAC_1_SQRT_2;
        let shape = path_from_rows(&[
            verb(1, &[100.0, 0.0]),
            verb(9, &[100.0, 100.0, 0.0, 100.0, weight]),
        ]);
        let quads = shape
            .path
            .elements()
            .iter()
            .filter(|el| matches!(el, PathEl::QuadTo(..)))
            .count();
        assert!(quads > 1);
        // Every end point lies on the circle of radius 100 around (0, 0).
        for el in shape.path.elements() {
            if let PathEl::QuadTo(_, end) = el {
                assert!((end.to_vec2().hypot() - 100.0).abs() < 1e-9);
            }
        }
        let area = shape.path.area().abs();
        assert!(area > 0.0);
    }
}
