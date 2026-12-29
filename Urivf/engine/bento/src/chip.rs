// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};
pub fn layout(q: ChipInput) -> Result<ChipStep, BackendError> {
    let s = q.style;
    let b = q.bounds;
    let p = s.padding;
    let lp = s.label_padding;
    if !b.valid(true) {
        return Err("invalid chip constraints");
    }
    let pv = p.top + p.bottom;
    let ph = p.left + p.right;
    let lv = lp.top + lp.bottom;
    let lh = lp.left + lp.right;
    let content = (32.0 - pv + lv).max(q.raw.height + lv);
    let mut step = ChipStep {
        icon_extent: content,
        label_bounds: None,
        placement: None,
    };
    let (Some(a), Some(d)) = (q.avatar, q.delete) else {
        return Ok(step);
    };
    let show = s.avatar || s.checkmark;
    let avatar = Size {
        width: if show {
            (if s.avatar { a.width } else { content }) * s.avatar_progress
        } else {
            0.0
        },
        height: if show { a.height } else { content },
    };
    let delete = Size {
        width: if s.delete {
            d.width * s.delete_progress
        } else {
            0.0
        },
        height: if s.delete { d.height } else { content },
    };
    let free = (b.max_width - avatar.width - delete.width - lh - ph).max(0.0);
    step.label_bounds = Some(Bounds {
        min_width: 0.0,
        max_width: if free.is_finite() { free } else { q.raw.width },
        min_height: q.raw.height,
        max_height: content,
    });
    let Some(l) = q.label else { return Ok(step) };
    let label = Size {
        width: l.width + lh,
        height: l.height + lv,
    };
    let density = s.density / 2.0;
    let w = avatar.width + label.width + delete.width;
    let h = content + density + pv;
    let center = |size: Size, x: f64| Offset {
        x: x - if s.rtl { size.width } else { 0.0 },
        y: (content - size.height + density) / 2.0,
    };
    let zero = || ChipRect {
        x: 0.0,
        width: 0.0,
        height: 0.0,
    };
    let mut av = Offset::default();
    let lab;
    let mut del = Offset::default();
    let mut remove = zero();
    let mut press = zero();
    if s.rtl {
        let mut start = w;
        if show {
            av = center(avatar, start);
            start -= avatar.width;
        }
        lab = center(label, start);
        start -= label.width;
        if s.delete {
            remove = ChipRect {
                x: 0.0,
                width: delete.width + p.right,
                height: h,
            };
            del = center(delete, start);
        }
        if s.body {
            press = ChipRect {
                x: remove.width,
                width: w - remove.width + ph,
                height: h,
            };
        }
    } else {
        let mut start = 0.0;
        if show {
            av = center(avatar, start - a.width + avatar.width);
            start += avatar.width;
        }
        lab = center(label, start);
        start += label.width;
        if s.body {
            press = ChipRect {
                x: 0.0,
                width: if s.delete { start + p.left } else { w + ph },
                height: h,
            };
        }
        start -= d.width - delete.width;
        if s.delete {
            del = center(delete, start);
            remove = ChipRect {
                x: start + p.left,
                width: delete.width + p.right,
                height: h,
            };
        }
    }
    step.placement = Some(ChipGeometry {
        size: b.constrain(w + ph, h),
        avatar: Offset {
            x: p.left + av.x,
            y: p.top + av.y,
        },
        label: Offset {
            x: p.left + lab.x + lp.left,
            y: p.top + (lab.y + (label.height - lv - l.height) / 2.0) + lp.top,
        },
        delete: Offset {
            x: p.left + del.x,
            y: p.top + del.y,
        },
        dry_label_y: lab.y + p.top + lp.top,
        press,
        remove,
    });
    Ok(step)
}
