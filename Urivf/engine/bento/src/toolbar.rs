// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};

fn center(anchor: f64, width: f64, limit: f64) -> f64 {
    if anchor - width / 2.0 < 0.0 {
        0.0
    } else if anchor + width / 2.0 > limit {
        limit - width
    } else {
        anchor - width / 2.0
    }
}

pub fn position(q: ToolbarPlacement) -> Result<Offset, BackendError> {
    let (w, h) = (q.child.width, q.child.height);
    let point = match q.kind {
        ToolbarAnchor::Selection => {
            let above = q.fits_above.unwrap_or(q.above.y >= h);
            let anchor = if above { q.above } else { q.below };
            Offset {
                x: center(anchor.x, w, q.size.width),
                y: (if above { anchor.y - h } else { anchor.y })
                    .max(0.0)
                    .min((q.size.height - h).max(0.0)),
            }
        }
        ToolbarAnchor::Desktop => {
            let dx = q.above.x + w - q.size.width;
            let dy = q.above.y + h - q.size.height;
            Offset {
                x: if dx > 0.0 { q.above.x - dx } else { q.above.x },
                y: if dy > 0.0 { q.above.y - dy } else { q.above.y },
            }
        }
        ToolbarAnchor::Spelling => Offset {
            x: center(q.above.x, w, q.size.width),
            y: q.above.y.min(q.size.height - h),
        },
        ToolbarAnchor::Midpoint => Offset {
            x: (q.above.x - w / 2.0).min(q.size.width - w).max(0.0),
            y: (q.above.y - h / 2.0).min(q.size.height - h).max(0.0),
        },
    };
    Ok(point)
}

pub fn material(q: MaterialToolbarMetrics) -> Result<MaterialToolbarPlan, BackendError> {
    let b = q.bounds;
    let count = q.count as usize;
    if !b.valid(true) || q.children.len() > count {
        return Err("invalid toolbar measurement");
    }
    let mut plan = MaterialToolbarPlan {
        size: b.constrain(0.0, 0.0),
        visible: Vec::new(),
        positions: Vec::new(),
        stretch: None,
    };
    if count == 0 {
        return Ok(plan);
    }
    let nav = *q.children.first().ok_or("missing toolbar navigation")?;
    let mut width = 0.0;
    let mut overflow = None;
    for (i, child) in q.children.iter().enumerate() {
        width += child.width;
        if overflow.is_none() && width > b.max_width {
            overflow = i.checked_sub(1);
        }
    }
    if overflow.is_some_and(|last| last + 2 == count) && width - nav.width <= b.max_width {
        overflow = None;
    }
    if q.children.len() < count && (q.open || overflow.is_none()) {
        return Err("incomplete toolbar measurements");
    }
    let show_nav = overflow.is_some();
    if show_nav {
        plan.visible.push(0);
    }
    let mut content = Vec::new();
    for (i, child) in q.children.iter().enumerate().skip(1) {
        if overflow.is_none_or(|last| (i > last) == q.open) {
            plan.visible.push(i as u32);
            content.push((i as u32, *child));
        }
    }
    let mut put = |index, x, y| {
        plan.positions.push(ToolbarItemPlacement {
            index,
            offset: Offset { x, y },
        })
    };
    if q.open {
        let mut y = 0.0;
        let mut max_width: f64 = 0.0;
        let first = (show_nav && !q.above).then_some((0, nav));
        let last = (show_nav && q.above).then_some((0, nav));
        for (index, child) in first.into_iter().chain(content).chain(last) {
            put(index, 0.0, y);
            y += child.height;
            max_width = max_width.max(child.width);
        }
        plan.size = b.constrain(max_width, y);
        plan.stretch = Some(Bounds {
            min_width: plan.size.width,
            max_width: plan.size.width,
            min_height: 0.0,
            max_height: b.max_height,
        });
    } else {
        let (mut total, mut height) = if show_nav {
            (nav.width, nav.height)
        } else {
            (0.0, 0.0)
        };
        for (_, child) in &content {
            total += child.width;
            height = height.max(child.height);
        }
        let mut x = if q.rtl { total } else { 0.0 };
        for (index, child) in content {
            if q.rtl {
                x -= child.width;
            }
            put(index, x, 0.0);
            if !q.rtl {
                x += child.width;
            }
        }
        put(0, if q.rtl { 0.0 } else { x }, 0.0);
        plan.size = b.constrain(total, height);
    }
    Ok(plan)
}

pub fn page(q: ToolbarPageInput) -> Result<ToolbarPageStep, BackendError> {
    let mut cursor = q.cursor;
    if cursor.first > cursor.index
        || cursor.index > q.count
        || !q.bounds.valid(true)
        || !q.row.valid(true)
    {
        return Err("invalid toolbar page cursor");
    }
    let reserved = |page: u32, index: u32, repeat: bool| {
        if page != 0 || repeat {
            q.back + q.next
        } else if index + 1 == q.count {
            0.0
        } else {
            q.next
        }
    };
    let mut position = None;
    let mut has_next = false;
    if let Some(width) = q.measured {
        if cursor.index == q.count {
            return Err("toolbar page already finished");
        }
        let reserved = reserved(cursor.page, cursor.index, cursor.repeat);
        if !cursor.repeat
            && cursor.index > cursor.first
            && cursor.x + reserved + width > q.bounds.max_width
        {
            if cursor.page == q.requested {
                has_next = true;
            } else {
                cursor.page += 1;
                cursor.first = cursor.index;
                cursor.x = q.back + q.divider;
                cursor.repeat = true;
            }
        } else {
            position = Some(Offset {
                x: cursor.x,
                y: 0.0,
            });
            cursor.x += width + q.divider;
            cursor.index += 1;
            cursor.repeat = false;
        }
    }
    let slot = if !has_next && cursor.index < q.count {
        Some(Bounds {
            max_width: (q.bounds.max_width - reserved(cursor.page, cursor.index, cursor.repeat))
                .max(0.0),
            ..q.row
        })
    } else {
        None
    };
    let width = if has_next {
        cursor.x + q.next
    } else {
        (cursor.x - q.divider).max(0.0)
    };
    Ok(ToolbarPageStep {
        cursor,
        position,
        slot,
        has_next,
        size: q.bounds.constrain(width, q.row.min_height),
    })
}

pub(crate) fn overflow_bar(q: OverflowBarInput) -> Result<OverflowBarResult, BackendError> {
    let b = q.bounds;
    if !b.valid(false) {
        return Err("invalid overflow bar bounds");
    }
    let n = q.sizes.len();
    let mut offsets = vec![Offset::default(); n];
    if n == 0 {
        return Ok(OverflowBarResult {
            size: b.constrain(0.0, 0.0),
            offsets,
        });
    }
    let row = q.run;
    let height = q.sizes.iter().map(|v| v.height).fold(0.0, f64::max);
    if row.overflow {
        let size = b.constrain(
            b.max_width,
            q.sizes.iter().map(|v| v.height).sum::<f64>() + q.vertical_spacing * (n - 1) as f64,
        );
        let mut y = 0.0;
        for j in 0..n {
            let i = if q.reverse { n - 1 - j } else { j };
            let child = q.sizes[i];
            let free = b.max_width - child.width;
            let x = match q.cross {
                CrossAlignment::Center => free / 2.0,
                CrossAlignment::Start if q.rtl => free,
                CrossAlignment::End if !q.rtl => free,
                _ => 0.0,
            };
            offsets[i] = Offset { x, y };
            y += child.height + q.vertical_spacing;
        }
        return Ok(OverflowBarResult { size, offsets });
    }
    let size = b.constrain(if q.expand { b.max_width } else { row.width }, height);
    let first = q.sizes[0].width;
    let mut x = if q.rtl { size.width - first } else { 0.0 };
    let mut spacing = q.spacing;
    match q.alignment {
        Alignment::Start => {}
        Alignment::Center => {
            let half = (size.width - row.width) / 2.0;
            x = if q.rtl {
                size.width - half - first
            } else {
                half
            };
        }
        Alignment::End => {
            x = if q.rtl {
                row.width - first
            } else {
                size.width - row.width
            };
        }
        Alignment::SpaceBetween => {
            if n > 1 {
                spacing = (size.width - row.total) / (n - 1) as f64;
            }
        }
        Alignment::SpaceAround => {
            spacing = (size.width - row.total) / n as f64;
            x = if q.rtl {
                size.width - spacing / 2.0 - first
            } else {
                spacing / 2.0
            };
        }
        Alignment::SpaceEvenly => {
            spacing = (size.width - row.total) / (n + 1) as f64;
            x = if q.rtl {
                size.width - spacing - first
            } else {
                spacing
            };
        }
    }
    for (i, child) in q.sizes.iter().enumerate() {
        offsets[i] = Offset {
            x,
            y: (height - child.height) / 2.0,
        };
        if !q.rtl {
            x += child.width + spacing;
        } else if i + 1 < n {
            x -= q.sizes[i + 1].width + spacing;
        }
    }
    Ok(OverflowBarResult { size, offsets })
}
