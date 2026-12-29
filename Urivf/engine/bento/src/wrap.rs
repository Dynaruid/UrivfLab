// SPDX-License-Identifier: BSD-3-Clause
use crate::urivf_commands::*;
use crate::BackendError;
use std::ops::Range;

const EPSILON: f64 = 1e-10;

struct Run {
    children: Range<usize>,
    main: f64,
    cross: f64,
}

pub(crate) fn distribute(
    align: Alignment,
    free: f64,
    spacing: f64,
    count: usize,
    flipped: bool,
) -> (f64, f64) {
    use Alignment::*;
    match align {
        Start => (if flipped { free } else { 0.0 }, spacing),
        End => (if flipped { 0.0 } else { free }, spacing),
        Center => (free / 2.0, spacing),
        SpaceBetween if count < 2 => (if flipped { free } else { 0.0 }, spacing),
        SpaceBetween => (0.0, free / (count - 1) as f64 + spacing),
        SpaceAround => (free / count as f64 / 2.0, free / count as f64 + spacing),
        SpaceEvenly => {
            let share = free / (count + 1) as f64;
            (share, share + spacing)
        }
    }
}

fn valid_bounds(min: f64, max: f64) -> bool {
    min.is_finite() && min >= 0.0 && max >= min
}

pub(crate) fn layout(q: WrapRequest) -> Result<WrapResult, BackendError> {
    if !valid_bounds(q.min_width, q.max_width)
        || !valid_bounds(q.min_height, q.max_height)
        || !q.spacing.is_finite()
        || !q.run_spacing.is_finite()
    {
        return Err("invalid Wrap constraints or spacing");
    }
    let axes = |s: Size| {
        if q.horizontal {
            (s.width, s.height)
        } else {
            (s.height, s.width)
        }
    };
    let limit = if q.horizontal {
        q.max_width
    } else {
        q.max_height
    };
    let mut runs: Vec<Run> = Vec::new();
    for (i, &child) in q.children.iter().enumerate() {
        let (main, cross) = axes(child);
        if !main.is_finite() || !cross.is_finite() || main < 0.0 || cross < 0.0 {
            return Err("invalid Wrap child size");
        }
        if let Some(run) = runs.last_mut() {
            if run.main + main + q.spacing - limit <= EPSILON {
                run.main += main + q.spacing;
                run.cross = run.cross.max(cross);
                run.children.end += 1;
                continue;
            }
        }
        runs.push(Run {
            children: i..i + 1,
            main,
            cross,
        });
    }
    let natural_main = runs.iter().map(|r| r.main).fold(0.0, f64::max);
    let natural_cross = runs.iter().map(|r| r.cross).sum::<f64>()
        + q.run_spacing * runs.len().saturating_sub(1) as f64;
    let (width, height) = if q.horizontal {
        (natural_main, natural_cross)
    } else {
        (natural_cross, natural_main)
    };
    let size = Size {
        width: width.clamp(q.min_width, q.max_width),
        height: height.clamp(q.min_height, q.max_height),
    };
    let (main, cross) = axes(size);
    let mut result = WrapResult {
        size,
        offsets: vec![Offset::default(); q.children.len()],
        overflow: natural_main > main || natural_cross > cross,
    };
    if runs.is_empty() {
        return Ok(result);
    }
    let factor = match q.cross_alignment {
        CrossAlignment::Center => 0.5,
        CrossAlignment::End if !q.flip_cross => 1.0,
        CrossAlignment::Start if q.flip_cross => 1.0,
        _ => 0.0,
    };
    let (mut cross_offset, run_between) = distribute(
        q.run_alignment,
        (cross - natural_cross).max(0.0),
        q.run_spacing,
        runs.len(),
        q.flip_cross,
    );
    if q.flip_cross {
        runs.reverse();
    }
    for run in runs {
        let (mut main_offset, child_between) = distribute(
            q.alignment,
            (main - run.main).max(0.0),
            q.spacing,
            run.children.len(),
            q.flip_main,
        );
        for n in run.children.clone() {
            let i = if q.flip_main {
                run.children.end - 1 - (n - run.children.start)
            } else {
                n
            };
            let child = q.children[i];
            let (child_main, child_cross) = axes(child);
            let position = cross_offset + factor * (run.cross - child_cross);
            let (x, y) = if q.horizontal {
                (main_offset, position)
            } else {
                (position, main_offset)
            };
            if !x.is_finite() || !y.is_finite() {
                return Err("Wrap offset exceeds f64 range");
            }
            result.offsets[i] = Offset { x, y };
            result.overflow |= x < 0.0
                || y < 0.0
                || x + child.width > size.width + EPSILON
                || y + child.height > size.height + EPSILON;
            main_offset += child_main + child_between;
        }
        cross_offset += run.cross + run_between;
    }
    if !main.is_finite() || !cross.is_finite() {
        return Err("Wrap size exceeds f64 range");
    }
    Ok(result)
}

pub(crate) fn intrinsic(minimum: bool, spacing: f64, extents: &[f64]) -> f64 {
    if minimum {
        return extents.iter().copied().fold(0.0, f64::max);
    }
    let (mut cursor, mut start, mut end): (f64, f64, f64) = (0.0, 0.0, 0.0);
    for extent in extents {
        start = start.min(cursor);
        end = end.max(cursor + extent);
        cursor += extent + spacing;
    }
    (end - start).max(0.0)
}
