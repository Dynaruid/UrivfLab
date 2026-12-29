// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};
pub fn button(q: ButtonBox) -> Result<ChildPlacement, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid button constraints");
    }
    let size = q.bounds.constrain(
        q.child.width.max(q.minimum.width),
        q.child.height.max(q.minimum.height),
    );
    let offset = Offset {
        x: (size.width - q.child.width) / 2.0,
        y: (size.height - q.child.height) / 2.0,
    };
    Ok(ChildPlacement { size, offset })
}
pub fn editor(q: EditorStack) -> Result<EditorPlacement, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid editor stack constraints");
    }
    let e = q.editor.size;
    let base = q.editor.baseline.unwrap_or(e.height);
    let (width, height, hint_base) = match q.hint {
        Some(h) => {
            let hb = h.baseline.unwrap_or(h.size.height);
            (
                e.width.max(h.size.width),
                e.height
                    .max(base.max(hb) + (e.height - base).max(h.size.height - hb)),
                hb,
            )
        }
        None => (e.width, e.height, base),
    };
    let size = q.bounds.constrain(width, height);
    let editor_y = (size.height - e.height) * (q.vertical + 1.0) / 2.0;
    Ok(EditorPlacement {
        size,
        editor_y,
        hint_y: editor_y + base - hint_base,
    })
}
pub fn divider(q: DividerPolicy) -> Result<DividerGeometry, BackendError> {
    let b = q.bounds;
    if !b.valid(true) {
        return Err("invalid divider constraints");
    }
    let h = q.padding.left + q.padding.right;
    let v = q.padding.top + q.padding.bottom;
    let w = if b.max_width.is_finite() {
        b.max_width
    } else {
        h
    };
    let y = if b.max_height.is_finite() {
        b.max_height
    } else {
        v
    };
    let size = b.constrain(w, y);
    let (line, offset, intrinsic) = if q.vertical {
        let line = Size {
            width: q.thickness.min(size.width),
            height: if b.max_height.is_finite() {
                (y - v).max(0.0)
            } else {
                0.0
            },
        };
        (
            line,
            Offset {
                x: (size.width - line.width) / 2.0,
                y: (size.height - y) / 2.0 + q.padding.top,
            },
            Size {
                width: q.extent,
                height: v,
            },
        )
    } else {
        let line = Size {
            width: if b.max_width.is_finite() {
                (w - h).max(0.0)
            } else {
                0.0
            },
            height: q.thickness.min(size.height),
        };
        (
            line,
            Offset {
                x: (size.width - w) / 2.0 + q.padding.left,
                y: (size.height - line.height) / 2.0,
            },
            Size {
                width: h,
                height: q.extent,
            },
        )
    };
    Ok(DividerGeometry {
        size,
        line,
        offset,
        intrinsic,
    })
}

pub fn slots(q: DialogSlots) -> Result<DialogRow, BackendError> {
    let slot = (q.width - q.divider) / 2.0;
    let mut result = DialogRow {
        request: None,
        horizontal: false,
        slot,
        widths: Vec::new(),
        offsets: Vec::new(),
    };
    if q.count != 3 || slot < 0.0 {
        return Ok(result);
    }
    match (q.first, q.last) {
        (None, _) => result.request = Some(0),
        (Some(a), _) if a > slot => (),
        (_, None) => result.request = Some(2),
        (_, Some(b)) if b <= slot => {
            result.horizontal = true;
            result.widths = vec![slot, q.divider, slot];
            result.offsets = [0.0, slot, slot + q.divider]
                .iter()
                .zip(&result.widths)
                .map(|(x, w)| if q.rtl { q.width - x - w } else { *x })
                .collect();
        }
        _ => (),
    }
    Ok(result)
}

pub fn picker(q: PickerColumns) -> Result<Vec<PickerSlot>, BackendError> {
    if q.widths.is_empty() {
        return Ok(Vec::new());
    }
    let available = q.width.min(q.maximum);
    let widths: Vec<f64> = q.widths.into_iter().map(|v| v + 2.0 * q.padding).collect();
    let total = widths.iter().sum::<f64>();
    let last = widths.len() - 1;
    let edge = (available - total) / 2.0;
    let reduce = widths[0].min(widths[last]) + edge < 0.0;
    let mut x = (q.width - available) / 2.0;
    Ok((0..widths.len())
        .map(|slot| {
            let index = if q.rtl { last - slot } else { slot };
            let w = widths[index];
            let width = if reduce {
                w * available / total
            } else {
                w + if index == 0 || index == last {
                    edge
                } else {
                    0.0
                }
            };
            let r = PickerSlot {
                index: index as u32,
                x,
                width,
            };
            x += width;
            r
        })
        .collect())
}
pub fn scaffold(q: ScaffoldFrame) -> Result<ScaffoldAreas, BackendError> {
    let h = q.size.height;
    let base = if q.behind_app { 0.0 } else { q.top };
    let bottom = q.bar + q.footer;
    let body_top = base + if q.behind_banner { 0.0 } else { q.banner };
    let content_bottom = (h - bottom.max(q.inset)).max(0.0);
    let body_bottom = body_top.max(content_bottom);
    let extended = if q.extend && q.inset <= bottom {
        bottom
    } else {
        0.0
    };
    Ok(ScaffoldAreas {
        bar_top: h - q.bar,
        footer_top: h - bottom,
        footer_limit: (h - base - q.bar).max(0.0),
        banner_limit: h - q.top,
        content_bottom,
        body_top,
        body_height: (h - body_top).min(body_bottom - body_top + extended),
        extended,
        top_padding: q.top + q.banner,
        snack_limit: (body_bottom - q.top).max(0.0),
        snack_bottom: if q.floating {
            body_bottom.min(h - q.view_padding)
        } else {
            body_bottom
        },
        sheet_limit: (content_bottom - body_top).max(0.0),
    })
}
pub fn overlay(q: ScaffoldOverlay) -> Result<OverlayPositions, BackendError> {
    let button = if q.clamp_button {
        Offset {
            x: q.offset.x.min(q.size.width - q.button.width).max(0.0),
            y: q.top.max(q.offset.y),
        }
    } else {
        q.offset
    };
    let bottom = if q.snack_above_button && q.button.width > 0.0 && q.button.height > 0.0 {
        q.snack_bottom.min(button.y)
    } else {
        q.snack_bottom
    };
    Ok(OverlayPositions {
        sheet: Offset {
            x: (q.size.width - q.sheet.width) / 2.0,
            y: q.content - q.sheet.height,
        },
        button,
        snack_y: bottom - q.snack_height,
        snack_limit: (bottom - q.top).max(0.0),
        snack_bottom: bottom,
    })
}

pub(crate) fn sliding_widths(q: SlidingSegments) -> SlidingWidths {
    let count = q.widths.len();
    let separators = count.saturating_sub(1);
    let gap = q
        .separator
        .min(q.bounds.max_width / separators.max(1) as f64);
    let maximum = q.widths.iter().copied().fold(0.0, f64::max);
    let mut widths = q.widths;
    if !q.proportional {
        widths.fill(maximum);
    }
    let sum = widths.iter().sum::<f64>();
    let spaces = separators as f64 * gap;
    let available =
        ((sum + spaces).clamp(q.bounds.min_width, q.bounds.max_width) - spaces).max(0.0);
    for w in &mut widths {
        *w = if sum > 0.0 {
            available * *w / sum
        } else {
            available / count as f64
        };
    }
    SlidingWidths {
        widths,
        gap,
        available,
    }
}
pub(crate) fn sliding_slots(q: SlidingSlots) -> SlidingPlacement {
    let p = q.padding;
    let spaces = q.plan.widths.len().saturating_sub(1) as f64 * q.plan.gap;
    let row_height = q.heights.into_iter().fold(28.0, f64::max);
    let size = q.bounds.constrain(
        q.plan.available + spaces + (p.left + p.right),
        row_height + (p.top + p.bottom),
    );
    let height = (size.height - (p.top + p.bottom)).max(0.0);
    let mut x = if q.rtl { size.width - p.right } else { p.left };
    let offsets = q
        .plan
        .widths
        .into_iter()
        .map(|w| {
            let offset = Offset {
                x: if q.rtl { x - w } else { x },
                y: p.top,
            };
            if q.rtl {
                x -= w + q.plan.gap
            } else {
                x += w + q.plan.gap
            }
            offset
        })
        .collect();
    SlidingPlacement {
        size,
        height,
        offsets,
    }
}
