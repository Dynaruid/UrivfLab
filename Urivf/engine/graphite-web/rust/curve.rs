// SPDX-License-Identifier: BSD-3-Clause
//! Curves as the points of the lines that stand for them.

/// The most lines one curve becomes, as in Ganesh.
const MOST: f32 = 1024.0;

fn away(point: [f32; 2], from: [f32; 2], to: [f32; 2]) -> f32 {
    let along = [to[0] - from[0], to[1] - from[1]];
    let offset = [point[0] - from[0], point[1] - from[1]];
    let length = along[0].hypot(along[1]);
    if length <= f32::EPSILON {
        return offset[0].hypot(offset[1]);
    }
    (along[0] * offset[1] - along[1] * offset[0]).abs() / length
}

/// How many lines keep within `tolerance` of a curve whose control points lie `away` from the
/// line between its ends.
fn lines(away: f32, tolerance: f32) -> usize {
    let count = (away / tolerance).sqrt().ceil();
    // A curve that is no number is one line, which Skia then refuses with the path.
    if count > 1.0 {
        count.min(MOST) as usize
    } else {
        1
    }
}

/// The points after the first of a conic, or of a quadratic curve with the weight 1.
pub fn conic(points: [[f32; 2]; 3], weight: f32, tolerance: f32) -> impl Iterator<Item = [f32; 2]> {
    let [from, control, to] = points;
    // A heavier control point draws the curve nearer to itself.
    let count = lines(away(control, from, to) * weight.max(1.0), tolerance);
    (1..=count).map(move |index| {
        if index == count {
            return to;
        }
        let t = index as f32 / count as f32;
        let (a, b, c) = ((1.0 - t) * (1.0 - t), 2.0 * t * (1.0 - t) * weight, t * t);
        [0, 1].map(|axis| (a * from[axis] + b * control[axis] + c * to[axis]) / (a + b + c))
    })
}

/// The points after the first of a cubic curve.
pub fn cubic(points: [[f32; 2]; 4], tolerance: f32) -> impl Iterator<Item = [f32; 2]> {
    let [from, first, second, to] = points;
    let count = lines(away(first, from, to).max(away(second, from, to)), tolerance);
    (1..=count).map(move |index| {
        if index == count {
            return to;
        }
        let t = index as f32 / count as f32;
        let s = 1.0 - t;
        [0, 1].map(|axis| {
            s * s * s * from[axis]
                + 3.0 * s * s * t * first[axis]
                + 3.0 * s * t * t * second[axis]
                + t * t * t * to[axis]
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How far the lines run from a circle of radius `radius` about the origin.
    fn off_circle(points: &[[f32; 2]], radius: f32) -> f32 {
        points
            .windows(2)
            .flat_map(|pair| {
                let middle = [0, 1].map(|axis| (pair[0][axis] + pair[1][axis]) / 2.0);
                [pair[1], middle]
            })
            .map(|[x, y]| (x.hypot(y) - radius).abs())
            .fold(0.0, f32::max)
    }

    #[test]
    fn a_quarter_circle_stays_within_the_tolerance_at_every_size() {
        for radius in [1.0, 12.5, 30.0, 400.0] {
            let from = [radius, 0.0];
            let quarter = [from, [radius, radius], [0.0, radius]];
            let mut points = vec![from];
            points.extend(conic(quarter, std::f32::consts::FRAC_1_SQRT_2, 0.2));
            assert_eq!(points.last(), Some(&[0.0, radius]));
            assert!(off_circle(&points, radius) < 0.2, "radius {radius}");
            assert!(points.len() < 60, "{} points", points.len());
        }
    }

    #[test]
    fn a_line_and_a_point_become_one_line_and_wild_curves_end() {
        let straight = [[0.0, 0.0], [5.0, 0.0], [10.0, 0.0]];
        assert_eq!(conic(straight, 1.0, 0.2).collect::<Vec<_>>(), [[10.0, 0.0]]);
        assert_eq!(conic([[3.0; 2]; 3], 1.0, 0.2).count(), 1);
        let far = [[0.0, 0.0], [0.0, 1e12], [1e12, 0.0], [1.0, 0.0]];
        assert_eq!(cubic(far, 0.2).count(), 1024);
        assert_eq!(cubic([[f32::NAN; 2]; 4], 0.2).count(), 1);
    }
}
