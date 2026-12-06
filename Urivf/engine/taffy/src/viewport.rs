// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};

/// Begin a forward viewport in one call, optionally including a BoxAdapter's
/// placement. The renderer lays out the child and checks the actual extent.
pub fn scroll_plan(q: ScrollPlanRequest) -> Result<ScrollPlanResult, BackendError> {
    if q.plan.reverse || q.plan.shrink || q.extent.is_some_and(|n| !n.is_finite() || n < 0.0) {
        return Err("invalid box scroll request");
    }
    let main = q.plan.main;
    let plan = plan(q.plan)?;
    let begin = step(SequenceInput {
        start: Some(plan.forward),
        cursor: None,
        geometry: None,
    })?;
    let d = &begin.child;
    let record = SliverRecord {
        direction: q.direction,
        cross_direction: q.cross_direction,
        growth: 0,
        user: 0,
        scroll: d.scroll,
        preceding: d.preceding,
        overlap: d.overlap,
        paint: d.paint,
        cross: q.cross,
        viewport: main,
        cache: d.cache,
        origin: d.origin,
    };
    let valid_users = valid_directions(record, q.debug)?;
    let carousel =
        if let Some(config) = q.carousel.filter(|_| d.origin == 0.0 && d.cache == d.paint) {
            Some(crate::carousel::plan(CarouselInput {
                viewport: main,
                paint: d.paint,
                scroll: d.scroll,
                item: Some(config.item),
                shrink: config.shrink,
                weights: vec![],
                consume: false,
                window: Some(CarouselWindow {
                    count: config.count,
                    cross: q.cross,
                    horizontal: q.axis.horizontal,
                }),
            })?)
        } else {
            None
        };
    let shape = if let Some(page) = carousel.as_ref().and_then(|p| p.page.as_ref()) {
        Some(page.placement.shape)
    } else if let Some(extent) = q.extent {
        Some(
            list_geometry(ListGeometry {
                children: vec![],
                range: SliverRange {
                    scroll: d.scroll,
                    paint_extent: d.paint,
                    cache_origin: d.origin,
                    cache_extent: d.cache,
                    from: 0.0,
                    to: extent,
                },
                extent: extent,
                clipped: None,
                policy: ListOverflow::BoxAdapter,
                overlap: 0.0,
                last_index: 0.0,
                paint_last: None,
            })?
            .shape,
        )
    } else {
        None
    };
    let placement = if let Some(shape) = shape {
        let end = step(SequenceInput {
            start: None,
            cursor: Some(begin.cursor),
            geometry: Some(SliverResponse {
                maximum: shape.maximum,
                obstruction: shape.obstruction,
                axis: Some(q.axis),
                correction: None,
                paint_origin: shape.origin,
                paint: shape.paint,
                scroll: shape.scroll,
                layout: shape.layout,
                cache: shape.cache,
                visible: shape.paint > 0.0,
            }),
        })?;
        Some(BoxScrollPlacement { shape, end })
    } else {
        None
    };
    Ok(ScrollPlanResult {
        plan,
        carousel,
        begin,
        record,
        valid_users,
        placement,
    })
}

fn valid_directions(record: SliverRecord, debug: bool) -> Result<Vec<bool>, BackendError> {
    (0..3)
        .map(|user| {
            Ok(compare_sliver(SliverComparison {
                current: SliverRecord { user, ..record },
                previous: None,
                debug,
            })?
            .valid)
        })
        .collect()
}
pub fn padded_start(q: PaddedScrollRequest) -> Result<PaddedScrollStart, BackendError> {
    let debug = q.scroll.debug;
    let axis = q.scroll.axis;
    let scroll = scroll_plan(q.scroll)?;
    let r = scroll.record;
    let view = SliverMetrics {
        scroll: r.scroll,
        cache_origin: r.origin,
        paint: r.paint,
        cache: r.cache,
        viewport: r.viewport,
        preceding: r.preceding,
        overlap: r.overlap,
    };
    let p = q.insets;
    let padding = padded_sliver_plan(PaddingSliver {
        view,
        cross_extent: r.cross,
        before: p.before,
        main: p.main,
        cross: p.cross,
        empty: false,
        before_paint: None,
        child_paint: None,
        child_cache: None,
    })?;
    let v = padding.child;
    let record = SliverRecord {
        scroll: v.scroll,
        preceding: v.preceding,
        overlap: v.overlap,
        paint: v.paint,
        cache: v.cache,
        origin: v.cache_origin,
        cross: padding.cross,
        ..r
    };
    let fixed = match q.fixed {
        Some(hint) => padded_fixed_list(hint, view, &padding, p, axis, scroll.begin.cursor)?,
        None => None,
    };
    // Calculate the projection for the last measured rows at this offset.
    // The live sliver verifies every span and the delegate's new estimate.
    let measured = match q.measured {
        Some(hint) if fixed.is_none() && hint.children.len() <= 64 => {
            let list = ListGeometry {
                children: hint.children,
                range: SliverRange {
                    scroll: v.scroll,
                    paint_extent: v.paint,
                    cache_origin: v.cache_origin,
                    cache_extent: v.cache,
                    from: hint.from,
                    to: hint.to,
                },
                extent: hint.extent,
                clipped: None,
                policy: ListOverflow::List,
                overlap: 0.0,
                last_index: 0.0,
                paint_last: None,
            };
            padded_finish(PaddedListRequest {
                list,
                view,
                insets: p,
                leading: padding.before,
                axis,
                cursor: scroll.begin.cursor,
            })
            .ok()
        }
        _ => None,
    };
    Ok(PaddedScrollStart {
        scroll,
        padding,
        record,
        valid_users: valid_directions(record, debug)?,
        fixed,
        measured,
    })
}

// A prototype's last measured extent predicts a page for this input. The
// renderer checks the current prototype, child spans and delegate estimate
// before accepting the prepared list and padding geometry.
fn padded_fixed_list(
    hint: FixedListHint,
    view: SliverMetrics,
    padding: &PaddedSliverPlan,
    insets: ScrollInsets,
    axis: PaintAxis,
    cursor: SequenceCursor,
) -> Result<Option<PaddedFixedList>, BackendError> {
    let c = padding.child;
    let from = c.scroll + c.cache_origin;
    let end = from + c.cache;
    let paint_end = c.scroll + c.paint;
    let extent = hint.extent;
    if !(extent.is_finite()
        && extent > 0.0
        && end.is_finite()
        && paint_end.is_finite()
        && hint.count >= 1.0
        && hint.count.fract() == 0.0
        && (hint.count * extent).is_finite())
    {
        return Ok(None);
    }
    let mut page = extent_page(ExtentRequest {
        extent,
        from,
        end: Some(end),
        paint_end: Some(paint_end),
        page_start: None,
        length: 129,
    })?;
    let last = page.last.unwrap().min(hint.count - 1.0);
    let rows = last - page.first + 1.0;
    if !(1.0..=128.0).contains(&rows) {
        return Ok(None);
    }
    page.offsets.truncate(rows as usize + 1);
    let trailing = *page.offsets.last().unwrap();
    let list = ListGeometry {
        children: page.offsets[..rows as usize]
            .iter()
            .map(|&offset| ChildSpan { offset, extent })
            .collect(),
        range: SliverRange {
            scroll: c.scroll,
            paint_extent: c.paint,
            cache_origin: c.cache_origin,
            cache_extent: c.cache,
            from: page.offsets[0],
            to: trailing,
        },
        extent: hint.count * extent,
        clipped: None,
        policy: ListOverflow::Fixed,
        overlap: 0.0,
        last_index: last,
        paint_last: page.paint_last,
    };
    let finish = padded_finish(PaddedListRequest {
        list,
        view,
        insets,
        leading: padding.before,
        axis,
        cursor,
    })?;
    Ok(Some(PaddedFixedList {
        extent,
        page,
        finish,
    }))
}
pub fn padded_finish(q: PaddedListRequest) -> Result<PaddedListResult, BackendError> {
    let list = list_geometry(q.list)?;
    let p = q.insets;
    let shape = padded_sliver(PaddingChild {
        view: q.view,
        before: p.before,
        main: p.main,
        leading: q.leading,
        child: list.shape,
        custom_paint: None,
        custom_cache: None,
    })?;
    let (from, to) = if q.axis.reverse {
        (p.before + list.shape.scroll, p.main + list.shape.scroll)
    } else {
        (0.0, p.before)
    };
    let offset = sliver_range(SliverRange {
        scroll: q.view.scroll,
        cache_origin: q.view.cache_origin,
        paint_extent: q.view.paint,
        cache_extent: q.view.cache,
        from,
        to,
    })?
    .paint;
    let end = step(SequenceInput {
        start: None,
        cursor: Some(q.cursor),
        geometry: Some(SliverResponse {
            maximum: shape.maximum,
            obstruction: shape.obstruction,
            axis: Some(q.axis),
            correction: None,
            paint_origin: shape.origin,
            paint: shape.paint,
            scroll: shape.scroll,
            layout: shape.layout,
            cache: shape.cache,
            visible: shape.paint > 0.0,
        }),
    })?;
    Ok(PaddedListResult {
        list,
        placement: BoxScrollPlacement { shape, end },
        offset,
    })
}

// Math.max(0, -0) specifies positive zero. Rust f64::max may select either
// operand for equal zeros on different target architectures.
fn positive(value: f64) -> f64 {
    if value > 0.0 {
        value
    } else {
        0.0
    }
}
fn negative(value: f64) -> f64 {
    if value < 0.0 || value == 0.0 && value.is_sign_negative() {
        value
    } else {
        0.0
    }
}
pub fn plan(q: ViewportPlan) -> Result<ViewportSequences, BackendError> {
    if !(q.main >= 0.0 && q.cache >= 0.0 && q.cache.is_finite() && q.offset.is_finite()) {
        return Err("invalid viewport plan");
    }
    if q.shrink {
        let overflow = negative(q.offset);
        return Ok(ViewportSequences {
            reverse: None,
            forward: SequenceStart {
                scroll: positive(q.offset),
                overlap: overflow,
                layout: positive(-q.offset),
                paint: q.main + overflow,
                cache: q.main + 2.0 * q.cache,
                origin: -q.cache,
            },
        });
    }
    if !q.main.is_finite() || !q.anchor.is_finite() {
        return Err("invalid viewport anchor or finite extent");
    }
    let center = q.main * q.anchor - q.offset;
    let back = center.clamp(0.0, q.main);
    let ahead = (q.main - center).clamp(0.0, q.main);
    let full = q.main + 2.0 * q.cache;
    let cached = center + q.cache;
    let reverse = q.reverse.then(|| SequenceStart {
        scroll: q.main.max(center) - q.main,
        overlap: 0.0,
        layout: ahead,
        paint: back,
        cache: cached.clamp(0.0, full),
        origin: (q.main - center).clamp(-q.cache, 0.0),
    });
    let forward = SequenceStart {
        scroll: positive(-center),
        overlap: if q.reverse { 0.0 } else { negative(-center) },
        layout: if center >= q.main { center } else { back },
        paint: ahead,
        cache: (full - cached).clamp(0.0, full),
        origin: center.clamp(-q.cache, 0.0),
    };
    Ok(ViewportSequences { reverse, forward })
}
fn demand(c: &SequenceCursor) -> SliverDemand {
    let scroll = positive(c.scroll);
    let origin = c.origin.max(-scroll);
    SliverDemand {
        scroll,
        origin,
        preceding: c.preceding,
        overlap: c.max_paint - c.layout,
        paint: (c.paint - c.layout + c.initial).max(0.0),
        cache: (c.cache + (c.origin - origin)).max(0.0),
    }
}
pub fn offset(axis: PaintAxis, layout: f64, paint: f64) -> Offset {
    let value = if axis.reverse {
        axis.main - layout - paint
    } else {
        layout
    };
    if axis.horizontal {
        Offset { x: value, y: 0.0 }
    } else {
        Offset { x: 0.0, y: value }
    }
}
pub fn step(q: SequenceInput) -> Result<SequenceResult, BackendError> {
    let axis = q
        .geometry
        .as_ref()
        .and_then(|g| g.axis.map(|a| (a, g.paint)));
    let (c, layout, correction) = match (q.start, q.cursor, q.geometry) {
        (Some(s), None, None) if s.scroll >= 0.0 && s.scroll.is_finite() => (
            SequenceCursor {
                shrink: 0.0,
                obstruction: 0.0,
                scroll: s.scroll,
                initial: s.layout,
                layout: s.layout,
                max_paint: s.layout + s.overlap,
                preceding: 0.0,
                paint: s.paint,
                cache: s.cache,
                origin: s.origin,
            },
            None,
            None,
        ),
        (None, Some(mut c), Some(g)) => {
            if let Some(delta) = g.correction {
                (c, None, Some(delta))
            } else {
                let previous = demand(&c);
                let effective = c.layout + g.paint_origin;
                let placed = if g.visible || c.scroll > 0.0 {
                    effective
                } else {
                    -c.scroll + c.initial
                };
                c.max_paint = c.max_paint.max(effective + g.paint);
                c.scroll -= g.scroll;
                c.preceding += g.scroll;
                c.shrink += g.maximum;
                c.obstruction += g.obstruction;
                c.layout += g.layout;
                if g.cache != 0.0 {
                    c.cache -= g.cache - (c.origin - previous.origin);
                    c.origin = (previous.origin + g.cache).min(0.0);
                }
                (c, Some(placed), None)
            }
        }
        _ => return Err("invalid viewport sequence step"),
    };
    Ok(SequenceResult {
        child: demand(&c),
        cursor: c,
        offset: layout,
        physical: axis
            .zip(layout)
            .map(|((axis, paint), value)| offset(axis, value, paint)),
        correction,
    })
}
