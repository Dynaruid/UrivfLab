// SPDX-License-Identifier: BSD-3-Clause
// Material InputDecorator, pinned framework revision 71e4717a61786faab4c7aa39825989305ed29e8a.
use crate::{urivf_commands::*, BackendError};
const SCALE: f64 = 0.75;
const ZERO: ChildMeasurement = ChildMeasurement {
    size: Size {
        width: 0.0,
        height: 0.0,
    },
    baseline: None,
};
const ICON: usize = 0;
const PREFIX_ICON: usize = 1;
const SUFFIX_ICON: usize = 2;
const PREFIX: usize = 3;
const SUFFIX: usize = 4;
const COUNTER: usize = 5;
const HELPER: usize = 6;
const LABEL: usize = 7;
const INPUT: usize = 8;
const HINT: usize = 9;
const CONTAINER: usize = 10;
pub fn layout(q: DecorationInput) -> Result<DecorationStep, BackendError> {
    let b = q.bounds;
    let s = q.style;
    let p = s.padding;
    if !b.valid(true)
        || !b.max_width.is_finite()
        || (s.expands && !b.max_height.is_finite())
        || q.present.len() != 11
        || q.measured.len() != 11
    {
        return Err("invalid input decoration constraints or slots");
    }
    let loose = |width: f64, height: f64| Bounds {
        min_width: 0.0,
        max_width: width,
        min_height: 0.0,
        max_height: height,
    };
    let baseline = |m: ChildMeasurement| m.baseline.unwrap_or(m.size.height);
    // A wave may include later slots only when their constraints do not use
    // a missing measurement. Keep callback order even for independent slots.
    const ICONS: u16 = (1 << ICON) | (1 << PREFIX_ICON) | (1 << SUFFIX_ICON);
    const INLINE: u16 = ICONS | (1 << PREFIX) | (1 << SUFFIX);
    const FOOTER: u16 = (1 << COUNTER) | (1 << HELPER);
    const DEPENDS: [u16; 11] = [
        0,
        1 << ICON,
        (1 << ICON) | (1 << PREFIX_ICON),
        ICONS,
        ICONS | (1 << PREFIX),
        1 << ICON,
        (1 << ICON) | (1 << COUNTER),
        ICONS,
        INLINE | FOOTER | (1 << LABEL),
        INLINE,
        (1 << CONTAINER) - 1,
    ];
    let mut missing = 0u16;
    let mut demands = Vec::new();
    macro_rules! measure {
        ($slot:expr,$bounds:expr,$baseline:expr) => {{
            if !q.present[$slot] {
                ZERO
            } else if let Some(m) = q.measured[$slot] {
                m
            } else {
                if missing & DEPENDS[$slot] != 0 {
                    return Ok(DecorationStep {
                        demands,
                        result: None,
                    });
                }
                demands.push(ChildDemand {
                    index: $slot as u32,
                    bounds: $bounds,
                    baseline: $baseline,
                });
                missing |= 1 << $slot;
                ZERO
            }
        }};
    }
    let width = b.max_width;
    let h = b.max_height;
    let icon = measure!(ICON, loose(width, h), false);
    let cw = (width - icon.size.width).max(0.0);
    let leading = measure!(PREFIX_ICON, loose(cw, h), false);
    let trailing = measure!(
        SUFFIX_ICON,
        loose((cw - leading.size.width).max(0.0), h),
        false
    );
    let pad_start = if s.rtl { p.right } else { p.left };
    let pad_end = if s.rtl { p.left } else { p.right };
    let start = if q.present[PREFIX_ICON] {
        leading.size.width + 4.0
    } else {
        pad_start + s.gap
    };
    let end = if q.present[SUFFIX_ICON] {
        trailing.size.width + 4.0
    } else {
        pad_end + s.gap
    };
    let inline = (cw - start - end).max(0.0);
    let prefix = measure!(PREFIX, loose(inline, h), true);
    let suffix = measure!(
        SUFFIX,
        loose((inline - prefix.size.width).max(0.0), h),
        true
    );
    let iw = (inline - prefix.size.width - suffix.size.width).max(0.0);
    let sw = (cw - (p.left + p.right) - s.gap * 2.0).max(0.0);
    let counter = measure!(COUNTER, loose(sw, f64::INFINITY), true);
    let helper = measure!(
        HELPER,
        loose(
            (sw - counter.size.width - if q.present[COUNTER] { 16.0 } else { 0.0 }).max(0.0),
            f64::INFINITY
        ),
        true
    );
    let footer_height = counter.size.height.max(helper.size.height);
    let (ascent, bottom, footer) = if footer_height > 0.0 {
        (
            baseline(counter).max(baseline(helper)) + 4.0,
            baseline(counter).max(helper.size.height) + 4.0,
            footer_height + 4.0,
        )
    } else {
        (0.0, 0.0, 0.0)
    };
    let scale = 1.0 + (SCALE - 1.0) * s.progress;
    let label = measure!(LABEL, loose(inline / scale, f64::INFINITY), true);
    let outlined = s.outline && !s.collapsed;
    let floating = if s.label && !s.collapsed {
        if outlined {
            (s.floating_height - baseline(label)).max(0.0)
        } else {
            s.floating_height
        }
    } else {
        0.0
    };
    let vertical_padding = p.top + p.bottom;
    let ih = (h - vertical_padding - floating - bottom - s.density).max(0.0);
    let input = measure!(
        INPUT,
        Bounds {
            min_width: iw,
            ..loose(iw, ih)
        },
        true
    );
    let hint = measure!(HINT, loose(iw, h), true);
    let ihint = if s.inline_hint { hint } else { ZERO };
    let ilabel = if s.inline_label { label } else { ZERO };
    let height = input
        .size
        .height
        .max(ihint.size.height)
        .max(ilabel.size.height);
    let base = baseline(input).max(baseline(ihint)).max(baseline(ilabel));
    let above = (baseline(prefix).max(baseline(suffix)) - base).max(0.0);
    let below = ((prefix.size.height - baseline(prefix))
        .max(suffix.size.height - baseline(suffix))
        - (height - base))
        .max(0.0);
    let row = above + height + below;
    let minimum = if s.compact { height } else { 48.0 };
    let content = (vertical_padding + floating + row + s.density)
        .max(leading.size.height)
        .max(trailing.size.height);
    let available = (h - bottom).max(0.0);
    let ch = if s.expands {
        available
    } else {
        minimum.max(content).min(available)
    };
    let size = b.constrain(width, icon.size.height.max(ch + footer));
    let cx = if s.rtl { 0.0 } else { icon.size.width };
    let alignment = s.vertical.unwrap_or(if outlined { 0.0 } else { -1.0 });
    let factor = (alignment + 1.0) / 2.0;
    let adjustment = above - (content - available).max(0.0) * (1.0 - factor);
    let top =
        p.top + floating + base + adjustment + (minimum - content).max(0.0) / 2.0 + s.density / 2.0;
    let travel = ch - vertical_padding - floating - s.density - row;
    let line = if outlined {
        let center = base + adjustment / 2.0 + (ch - height) / 2.0;
        let distance = if alignment <= 0.0 {
            center - top
        } else {
            top + travel - center
        };
        center + distance.max(0.0) * alignment
    } else {
        top + travel * factor
    };
    let inline_y = if s.align_hint {
        line - baseline(label)
    } else {
        (ch - label.size.height) / 2.0
    };
    let floating_y = if s.outline {
        -label.size.height * SCALE / 2.0 - s.stroke_offset / 2.0
    } else {
        p.top + s.density / 2.0
    };
    let floating_start = if s.outline && !s.align_hint && q.present[PREFIX_ICON] {
        pad_start + 4.0
    } else {
        start
    };
    let center = (cw - label.size.width * SCALE) / 2.0;
    let floating_x = floating_start + (center - floating_start) * (s.alignment + 1.0);
    let label_x = start * (1.0 - s.progress) + floating_x * s.progress;
    let input_x = start + prefix.size.width;
    let place = |x: f64, y: f64, width: f64| Offset {
        x: cx + if s.rtl { cw - x - width } else { x },
        y,
    };
    let offsets = vec![
        Offset {
            x: if s.rtl { cw } else { 0.0 },
            y: (ch - icon.size.height) / 2.0,
        },
        place(0.0, (ch - leading.size.height) / 2.0, leading.size.width),
        place(
            cw - trailing.size.width,
            (ch - trailing.size.height) / 2.0,
            trailing.size.width,
        ),
        place(start, line - baseline(prefix), prefix.size.width),
        place(
            cw - end - suffix.size.width,
            line - baseline(suffix),
            suffix.size.width,
        ),
        place(
            cw - pad_end - s.gap - counter.size.width,
            ch + ascent - baseline(counter),
            counter.size.width,
        ),
        place(
            pad_start + s.gap,
            ch + ascent - baseline(helper),
            helper.size.width,
        ),
        place(
            label_x,
            inline_y * (1.0 - s.progress) + floating_y * s.progress,
            label.size.width * scale,
        ),
        place(input_x, line - baseline(input), input.size.width),
        place(input_x, line - baseline(hint), hint.size.width),
        Offset { x: cx, y: 0.0 },
    ];
    measure!(
        CONTAINER,
        Bounds {
            min_width: cw,
            max_width: cw,
            min_height: ch,
            max_height: ch
        },
        false
    );
    if missing != 0 {
        return Ok(DecorationStep {
            demands,
            result: None,
        });
    }
    Ok(DecorationStep {
        demands,
        result: Some(DecorationGeometry {
            size,
            offsets,
            baseline: line,
            scale,
            gap_start: q.present[LABEL].then_some(if s.rtl { cw - floating_x } else { floating_x }),
            gap_extent: label.size.width * SCALE,
        }),
    })
}
