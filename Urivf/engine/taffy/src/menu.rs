// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};

impl LayoutRect {
    fn width(self) -> f64 {
        self.right - self.left
    }
    fn height(self) -> f64 {
        self.bottom - self.top
    }
    fn center(self) -> Offset {
        Offset {
            x: self.left + self.width() / 2.0,
            y: self.top + self.height() / 2.0,
        }
    }
}
pub fn region(q: MenuRegion) -> Result<LayoutRect, BackendError> {
    let mut area = q.area;
    if q.normalize {
        area.right = area.right.max(area.left);
        area.bottom = area.bottom.max(area.top);
    }
    let mut screens = vec![area];
    for obstacle in q.obstacles {
        let mut parts = Vec::new();
        for &s in &screens {
            if obstacle.top <= s.top
                && obstacle.bottom >= s.bottom
                && obstacle.right > s.left
                && obstacle.left < s.right
            {
                if s.left < obstacle.left {
                    parts.push(LayoutRect {
                        right: obstacle.left,
                        ..s
                    });
                }
                if s.right > obstacle.right {
                    parts.push(LayoutRect {
                        left: obstacle.right,
                        ..s
                    });
                }
            } else if obstacle.left <= s.left
                && obstacle.right >= s.right
                && obstacle.bottom > s.top
                && obstacle.top < s.bottom
            {
                if s.top < obstacle.top {
                    parts.push(LayoutRect {
                        bottom: obstacle.top,
                        ..s
                    });
                }
                if s.bottom > obstacle.bottom {
                    parts.push(LayoutRect {
                        top: obstacle.bottom,
                        ..s
                    });
                }
            } else {
                parts.push(s);
            }
        }
        if !parts.is_empty() {
            screens = parts;
        }
    }
    let mut best = area;
    let mut distance = f64::INFINITY;
    for s in screens {
        let p = q.anchor;
        let d = match q.distance {
            MenuDistance::Center => {
                let center = s.center();
                (center.x - p.x).hypot(center.y - p.y)
            }
            MenuDistance::Edge => (s.left - p.x)
                .max(0.0)
                .max(p.x - s.right)
                .hypot((s.top - p.y).max(0.0).max(p.y - s.bottom)),
            MenuDistance::SquaredEdge => {
                let x = (s.left - p.x).max(0.0).max(p.x - s.left - s.width());
                let y = (s.top - p.y).max(0.0).max(p.y - s.top - s.height());
                x * x + y * y
            }
        };
        if d < distance {
            best = s;
            distance = d;
        }
    }
    Ok(best)
}
pub fn panel_bounds(q: MenuPanelBounds) -> Result<Bounds, BackendError> {
    let parent = Bounds {
        min_width: 0.0,
        max_width: q.region.width(),
        min_height: 0.0,
        max_height: q.region.height(),
    };
    if !parent.valid(true) || !q.limits.valid(false) {
        return Err("invalid menu panel bounds");
    }
    let mut bounds = q.limits.enforce(parent);
    if let Some(width) = q.width {
        bounds.min_width = width.clamp(bounds.min_width, bounds.max_width);
    }
    Ok(bounds)
}
pub fn panel(q: MenuPanelInput) -> Result<Offset, BackendError> {
    let r = q.region;
    let a = q.anchor;
    let h = if q.factor > 0.01 {
        (q.child.height / q.factor).min(r.height())
    } else {
        q.child.height
    };
    let right = r.left.max(r.right - q.child.width);
    let bottom = r.top.max(r.bottom - h);
    let dx = if q.directional && q.rtl {
        -q.adjustment.x
    } else {
        q.adjustment.x
    };
    let (mut x, mut y) = if let Some(p) = q.position {
        (a.left + p.x, a.top + p.y)
    } else {
        (
            q.preferred.x + dx - if q.rtl { q.child.width } else { 0.0 },
            q.preferred.y + q.adjustment.y,
        )
    };
    if q.nested && q.position.is_none() {
        let after = a.right + q.adjustment.x;
        let before = a.left - q.child.width - q.adjustment.x;
        if x < r.left && after <= right {
            x = after;
        } else if x > right && before >= r.left {
            x = before;
        }
    }
    if y < r.top && a.bottom <= bottom {
        y = a.bottom;
    } else if y > bottom && a.top - h >= r.top {
        y = a.top
            - h
            - if !q.nested && q.position.is_none() {
                q.adjustment.y
            } else {
                0.0
            };
    }
    y = r.top.max(y.min(bottom));
    if q.position.is_none() && y + h <= a.center().y {
        y += h - q.child.height;
    }
    Ok(Offset {
        x: r.left.max(x.min(right)),
        y,
    })
}
pub fn popup(q: PopupPlacement) -> Result<Offset, BackendError> {
    let p = q.position;
    let x = if p.left > p.right || (p.left == p.right && q.rtl) {
        q.size.width - p.right - q.child.width
    } else {
        p.left
    };
    Ok(Offset {
        x: q.screen.left.max(x.min(q.screen.right - q.child.width)),
        y: q.screen
            .top
            .max(p.top.min(q.screen.bottom - q.child.height)),
    })
}
pub fn cupertino_bounds(q: CupertinoMenuBounds) -> Result<Bounds, BackendError> {
    Ok(Bounds {
        min_width: 0.0,
        min_height: 0.0,
        max_width: if q.limited {
            (q.region.width().min(q.bounds.max_width) - q.horizontal).max(0.0)
        } else {
            f64::INFINITY
        },
        max_height: (q.region.height().min(q.bounds.max_height) - q.vertical).max(0.0),
    })
}
pub fn cupertino(q: CupertinoMenuPosition) -> Result<Offset, BackendError> {
    let r = q.region;
    let a = q.anchor;
    let h = q.full_height;
    let w = q.size.width;
    let min_x = r.left + q.padding.left;
    let max_x = r.right - q.padding.right - w;
    let min_y = r.top + q.padding.top;
    let max_y = r.bottom - q.padding.bottom - h;
    let x = q.attachment.x - q.origin.x;
    let initial_y = q.attachment.y - q.origin.y;
    let mut y = initial_y;
    let flip_x = 2.0 * a.center().x - x - w;
    let mut overlap = max_x < min_x;
    let left = if overlap {
        if q.rtl {
            max_x
        } else {
            min_x
        }
    } else if (min_x..=max_x).contains(&x) {
        x
    } else if (min_x..=max_x).contains(&flip_x) {
        flip_x
    } else {
        overlap = true;
        min_x.max(x.min(max_x))
    };
    if overlap && a.width() > 0.0 && a.height() > 0.0 && y < a.bottom && y + h > a.top {
        y = if a.bottom - y > y + h - a.top {
            a.top - h
        } else {
            a.bottom
        };
    }
    let flip_y = 2.0 * a.center().y - initial_y - h;
    let top = if (min_y..=max_y).contains(&y) {
        y
    } else if (min_y..=max_y).contains(&flip_y) {
        flip_y
    } else {
        y.min(max_y.max(min_y)).max(min_y)
    };
    Ok(Offset {
        x: left,
        y: if top + h <= a.center().y {
            top + h - q.size.height
        } else {
            a.bottom + (top - a.bottom) * q.factor
        },
    })
}

pub(crate) fn context_plan(q: ContextMenuViewport) -> ContextMenuPlan {
    let left = q.padding.left + q.spacing;
    let top = q.padding.top + q.spacing;
    let safe = LayoutRect {
        left,
        top,
        right: left.max(q.size.width - q.padding.right - q.spacing),
        bottom: top.max(q.size.height - q.padding.bottom - q.spacing),
    };
    let landscape = q.size.width > q.size.height && safe.width() > q.action_width + q.spacing;
    let width = q.action_width.min(safe.width());
    ContextMenuPlan {
        safe,
        landscape,
        sheet: Bounds {
            min_width: width,
            max_width: width,
            min_height: 0.0,
            max_height: if landscape {
                safe.height()
            } else {
                safe.height() * 0.45
            },
        },
    }
}

pub(crate) fn context_place(q: ContextMenuInput) -> ContextMenuOutput {
    let safe = q.safe;
    let sheet = q.sheet;
    let (available_width, available_height) = if q.landscape {
        (
            (safe.width() - sheet.width - q.spacing).max(0.0),
            safe.height(),
        )
    } else {
        (
            safe.width(),
            (safe.height() - sheet.height - q.spacing).max(0.0),
        )
    };
    let factor = (available_width / q.original.width).min(available_height / q.original.height);
    let width = q.original.width * factor;
    let height = q.original.height * factor;
    let anchor = q.anchor.center();
    let clamp = |v: f64, lo: f64, hi: f64| lo.max(v.min(hi));
    let (x, y, sx, sy) = if q.landscape {
        let left = safe.center().x - (width + q.spacing + sheet.width) / 2.0;
        let top = safe.center().y - height.max(sheet.height) / 2.0;
        if matches!(q.location, CrossAlignment::End) {
            (left + sheet.width + q.spacing, top, left, top)
        } else {
            (left, top, left + width + q.spacing, top)
        }
    } else {
        let x = clamp(anchor.x - width / 2.0, safe.left, safe.right - width);
        let top = clamp(
            anchor.y - height,
            safe.top,
            safe.bottom - height - q.spacing - sheet.height,
        );
        let aligned = match q.location {
            CrossAlignment::Start => x,
            CrossAlignment::End => x + width - sheet.width,
            CrossAlignment::Center => x + (width - sheet.width) / 2.0,
        };
        (
            x,
            top,
            clamp(aligned, safe.left, safe.right - sheet.width),
            top + height + q.spacing,
        )
    };
    let lerp = |a: f64, b: f64| a * (1.0 - q.progress) + b * q.progress;
    let left = lerp(q.anchor.left, x) + q.drag.x;
    let top = lerp(q.anchor.top, y) + q.drag.y;
    let right = lerp(q.anchor.right, x + width) + q.drag.x;
    let bottom = lerp(q.anchor.bottom, y + height) + q.drag.y;
    let w = ((right - left) * q.scale).max(0.0);
    let h = ((bottom - top) * q.scale).max(0.0);
    let cx = left + (right - left) / 2.0;
    let cy = top + (bottom - top) / 2.0;
    let px = cx - w / 2.0;
    let py = cy - h / 2.0;
    ContextMenuOutput {
        preview: ChildPlacement {
            size: Size {
                width: (cx + w / 2.0) - px,
                height: (cy + h / 2.0) - py,
            },
            offset: Offset { x: px, y: py },
        },
        sheet: Offset {
            x: lerp(anchor.x - sheet.width / 2.0, sx) + q.drag.x,
            y: lerp(q.anchor.bottom, sy) + q.drag.y,
        },
    }
}

pub(crate) fn search(q: SearchPanel) -> SearchPanelResult {
    let a = q.anchor;
    let s = q.screen;
    let p = q.insets;
    let b = q.limits;
    let w = if q.full {
        s.width
    } else {
        (s.width - (p.left + p.right))
            .max(0.0)
            .min(b.max_width)
            .min(b.min_width.max(a.width()))
    };
    let h = if q.full {
        s.height
    } else {
        (s.height - (p.top + p.bottom))
            .max(0.0)
            .min(b.max_height)
            .min(b.min_height.max(s.height * 2.0 / 3.0))
    };
    let lerp = |start, end| start + (end - start) * q.progress;
    let x = if q.full {
        0.0
    } else {
        p.left
            .max((if q.rtl { a.right - w } else { a.left }).min(s.width - p.right - w))
    };
    let y = if q.full {
        0.0
    } else {
        p.top.max(
            a.top
                .min(s.height - p.bottom - if q.shrink { q.child_height } else { h }),
        )
    };
    let width = lerp(a.width(), w).min(s.width).max(0.0);
    let height = lerp(a.height(), h).min(s.height).max(0.0);
    SearchPanelResult {
        slot: Bounds {
            min_width: width,
            max_width: width,
            min_height: if q.shrink {
                height.min(b.min_height)
            } else {
                height
            },
            max_height: height,
        },
        offset: Offset {
            x: lerp(a.left, x),
            y: lerp(a.top, y),
        },
        content_width: (w - q.content_padding).max(0.0),
    }
}
pub(crate) fn dropdown(q: DropdownPanel) -> Result<DropdownGeometry, BackendError> {
    let a = q.anchor;
    let s = q.screen;
    let height = s.height;
    let selected = *q
        .heights
        .get(q.selected as usize)
        .ok_or("invalid selected dropdown item")?;
    let mut total = q.padding.top;
    let mut item = total;
    let mut selected_offset = total;
    for (i, h) in q.heights.into_iter().enumerate() {
        if i == q.index as usize {
            item = total;
        }
        if i == q.selected as usize {
            selected_offset = total;
        }
        total += h;
    }
    total += q.padding.bottom;
    let maximum = (height - 2.0 * q.minimum)
        .min(q.max_height.unwrap_or(f64::INFINITY))
        .max(0.0);
    let visible = maximum.min(q.child.map_or(total, |v| v.height));
    let button_bottom = height.min(a.bottom);
    let first = q.minimum.min(a.top);
    let last = (height - q.minimum).max(button_bottom);
    let mut top = a.top - item - (selected - a.height()) / 2.0;
    if top < first {
        top = first;
    }
    let mut bottom = top + visible;
    if bottom > last {
        bottom = last;
        top = bottom - visible;
    }
    let minimum_bottom = button_bottom - a.height() / 2.0 + selected / 2.0;
    if bottom < minimum_bottom {
        top = minimum_bottom - visible;
    }
    top = top.max(0.0).min((height - visible).max(0.0));
    let scroll = if total <= maximum {
        0.0
    } else {
        (item - (a.top - top)).max(0.0).min(total - visible)
    };
    let width = s.width.min(q.menu_width.unwrap_or(a.width()));
    let child_width = q.child.map_or(width, |v| v.width);
    let x = if q.rtl { a.right - child_width } else { a.left };
    Ok(DropdownGeometry {
        slot: Bounds {
            min_width: width,
            max_width: width,
            min_height: 0.0,
            max_height: maximum,
        },
        offset: Offset {
            x: x.min(s.width - child_width).max(0.0),
            y: top,
        },
        scroll,
        selected_offset,
    })
}
