// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};
fn target(s: TileStyle) -> f64 {
    s.minimum.unwrap_or_else(|| {
        s.density_height
            + match (s.three_lines, s.subtitle, s.dense) {
                (true, _, true) => 76.0,
                (true, _, false) => 88.0,
                (false, true, true) => 64.0,
                (false, true, false) => 72.0,
                (false, false, true) => 48.0,
                (false, false, false) => 56.0,
            }
    })
}
fn leading(s: TileStyle, w: Option<f64>) -> f64 {
    w.map_or(0.0, |value| {
        value.max(s.min_leading) + s.gap + s.density_x * 2.0
    })
}
pub fn intrinsic(q: TileIntrinsic) -> Result<f64, BackendError> {
    Ok(if q.width {
        leading(q.style, q.leading) + q.title.max(q.subtitle) + q.trailing
    } else {
        target(q.style).max(q.title + q.subtitle + 2.0 * q.style.padding)
    })
}
pub fn plan(q: TilePlanInput) -> Result<TilePlan, BackendError> {
    let c = q.bounds;
    let s = q.style;
    let w = c.max_width;
    if !c.valid(true) || !w.is_finite() {
        return Err("unbounded-list-tile: ListTile requires a bounded width");
    }
    if w != 0.0
        && [q.leading, q.trailing]
            .into_iter()
            .flatten()
            .any(|size| size.width == w)
    {
        return Err("overflowed-list-tile-icon: icon consumes entire width");
    }
    let start = leading(s, q.leading.map(|v| v.width));
    let end = q
        .trailing
        .map_or(0.0, |v| (v.width + s.gap + s.density_x * 2.0).max(32.0));
    let text_width = (w - start - end).clamp(0.0, w);
    let icons = Bounds {
        min_width: 0.0,
        max_width: w,
        min_height: 0.0,
        max_height: c
            .max_height
            .min((if s.dense { 48.0 } else { 56.0 }) + s.density_height),
    };
    Ok(TilePlan {
        icons,
        text: Bounds {
            min_width: text_width,
            max_width: text_width,
            min_height: 0.0,
            max_height: c.max_height,
        },
        start,
        end,
        target: target(s),
    })
}
fn y(s: TileStyle, child: f64, height: f64, leading: bool) -> f64 {
    use TileAlignment::*;
    let alignment = match s.align {
        ThreeLine if s.three_lines => Top,
        ThreeLine => Center,
        other => other,
    };
    match alignment {
        TitleHeight if height > 72.0 => 16.0,
        TitleHeight if leading => ((height - child) / 2.0).min(16.0),
        Top => s.padding,
        Bottom => height - child - s.padding,
        _ => (height - child) / 2.0,
    }
}
pub fn layout(q: TileLayout) -> Result<TilePlacement, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid tile bounds");
    }
    let s = q.style;
    let t = q.title.size.height;
    let w = q.bounds.max_width;
    let text_x = if s.ltr { q.plan.start } else { q.plan.end };
    let (height, title_y, sub) = match q.subtitle {
        None => {
            let h = q.plan.target.max(t + 2.0 * s.padding);
            (h, (h - t) / 2.0, None)
        }
        Some(sub) => {
            let h = sub.size.height;
            let (ty, sy) = match (s.three_lines, s.dense) {
                (true, true) => (22.0, 42.0),
                (true, false) => (28.0, 48.0),
                (false, true) => (28.0, 48.0),
                (false, false) => (32.0, 52.0),
            };
            let ty = ty - q.title.baseline.unwrap_or(t);
            let sy = sy + s.density_y * 2.0 - sub.baseline.unwrap_or(h);
            let overlap = (ty + t - sy).max(0.0) / 2.0;
            let ty = ty - overlap;
            let sy = sy + overlap;
            if ty < s.padding || sy + h + s.padding > q.plan.target {
                (2.0 * s.padding + t + h, s.padding, Some(s.padding + t))
            } else {
                (q.plan.target, ty, Some(sy))
            }
        }
    };
    Ok(TilePlacement {
        size: q.bounds.constrain(w, height),
        title_y,
        offsets: vec![
            q.leading.map(|v| Offset {
                x: if s.ltr { 0.0 } else { w - v.width },
                y: y(s, v.height, height, true),
            }),
            Some(Offset {
                x: text_x,
                y: title_y,
            }),
            sub.map(|v| Offset { x: text_x, y: v }),
            q.trailing.map(|v| Offset {
                x: if s.ltr { w - v.width } else { 0.0 },
                y: y(s, v.height, height, false),
            }),
        ],
    })
}
