// SPDX-License-Identifier: BSD-3-Clause
use crate::urivf_commands::*;
use crate::BackendError;

fn inner(c: Bounds, fit: StackFit) -> Bounds {
    match fit {
        StackFit::Passthrough => c,
        StackFit::Loose => Bounds {
            min_width: 0.0,
            min_height: 0.0,
            ..c
        },
        StackFit::Expand => Bounds {
            min_width: c.max_width,
            min_height: c.max_height,
            ..c
        },
    }
}
fn axis_bounds(
    extent: f64,
    start: Option<f64>,
    end: Option<f64>,
    preferred: Option<f64>,
) -> (f64, f64) {
    let value = match (start, end) {
        (Some(a), Some(b)) => Some(extent - a - b),
        _ => preferred,
    };
    value.map_or((0.0, f64::INFINITY), |n| (n.max(0.0), n.max(0.0)))
}
fn child_bounds(parent: Size, c: Bounds, fit: StackFit, slot: StackSlot) -> Bounds {
    if !slot.positioned {
        return inner(c, fit);
    }
    let (min_width, max_width) = axis_bounds(parent.width, slot.left, slot.right, slot.width);
    let (min_height, max_height) = axis_bounds(parent.height, slot.top, slot.bottom, slot.height);
    Bounds {
        min_width,
        max_width,
        min_height,
        max_height,
    }
}
fn offset(parent: Size, size: Size, alignment: Offset, slot: StackSlot) -> Offset {
    let axis = |space: f64, alignment: f64, start: Option<f64>, end: Option<f64>| {
        let half = space / 2.0;
        start
            .or_else(|| end.map(|n| space - n))
            .unwrap_or(half + alignment * half)
    };
    Offset {
        x: axis(
            parent.width - size.width,
            alignment.x,
            slot.left,
            slot.right,
        ),
        y: axis(
            parent.height - size.height,
            alignment.y,
            slot.top,
            slot.bottom,
        ),
    }
}
fn validate(slot: StackSlot) -> bool {
    [
        slot.left,
        slot.top,
        slot.right,
        slot.bottom,
        slot.width,
        slot.height,
    ]
    .into_iter()
    .flatten()
    .all(f64::is_finite)
        && slot.size.is_none_or(|s| {
            s.width.is_finite() && s.height.is_finite() && s.width >= 0.0 && s.height >= 0.0
        })
}
pub(crate) fn child(q: StackChild) -> Result<StackChildGeometry, BackendError> {
    if !validate(q.child)
        || !q.bounds.valid(true)
        || !q.alignment.x.is_finite()
        || !q.alignment.y.is_finite()
    {
        return Err("invalid Stack child");
    }
    Ok(StackChildGeometry {
        bounds: child_bounds(q.parent, q.bounds, q.fit, q.child),
        offset: q.child.size.map_or_else(Offset::default, |size| {
            offset(q.parent, size, q.alignment, q.child)
        }),
    })
}
pub(crate) fn layout(q: StackRequest) -> Result<StackStep, BackendError> {
    if !q.bounds.valid(true) || !q.alignment.x.is_finite() || !q.alignment.y.is_finite() {
        return Err("invalid Stack bounds or alignment");
    }
    let mut step = StackStep {
        size: None,
        requests: Vec::new(),
        offsets: Vec::new(),
        overflow: false,
    };
    let mut parent = Size {
        width: q.bounds.min_width,
        height: q.bounds.min_height,
    };
    let mut has_static = false;
    for (i, &slot) in q.children.iter().enumerate() {
        if !validate(slot) {
            return Err("invalid Stack slot");
        }
        if !slot.positioned {
            has_static = true;
            if let Some(s) = slot.size {
                parent.width = parent.width.max(s.width);
                parent.height = parent.height.max(s.height);
            } else {
                step.requests.push(ChildDemand {
                    index: i as u32,
                    bounds: inner(q.bounds, q.fit),
                    baseline: false,
                });
            }
        }
    }
    if !step.requests.is_empty() {
        return Ok(step);
    }
    if has_static {
        parent = q.bounds.constrain(parent.width, parent.height);
    } else if !q.children.is_empty()
        || q.bounds.max_width.is_finite() && q.bounds.max_height.is_finite()
    {
        parent = Size {
            width: q.bounds.max_width,
            height: q.bounds.max_height,
        };
    }
    if !parent.width.is_finite() || !parent.height.is_finite() {
        return Err("unbounded-stack: positioned children require a bounded parent");
    }
    step.size = Some(parent);
    if !q.positions {
        return Ok(step);
    }
    for (i, &slot) in q.children.iter().enumerate() {
        if let Some(s) = slot.size {
            let pos = offset(parent, s, q.alignment, slot);
            step.overflow |= slot.positioned
                && (pos.x < 0.0
                    || pos.y < 0.0
                    || pos.x + s.width > parent.width
                    || pos.y + s.height > parent.height);
            step.offsets.push(pos);
        } else {
            step.requests.push(ChildDemand {
                index: i as u32,
                bounds: child_bounds(parent, q.bounds, q.fit, slot),
                baseline: false,
            });
        }
    }
    Ok(step)
}
