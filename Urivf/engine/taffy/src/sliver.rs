// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};
impl SliverMetrics {
    fn range(&self, from: f64, to: f64) -> Result<ClippedRange, BackendError> {
        sliver_range(SliverRange {
            scroll: self.scroll,
            paint_extent: self.paint,
            cache_origin: self.cache_origin,
            cache_extent: self.cache,
            from,
            to,
        })
    }
}
pub fn fill(q: FillInput) -> Result<FillLayout, BackendError> {
    let v = q.view;
    let (scroll, extent) = if q.scroll_body {
        (v.viewport, (v.paint - v.overlap.min(0.0)).max(0.0))
    } else {
        if !q.intrinsic.is_finite() || q.intrinsic < 0.0 {
            return Err("invalid fill intrinsic extent");
        }
        let scroll = (v.viewport - v.preceding).max(q.intrinsic).max(0.0);
        (
            scroll,
            scroll
                + if q.overscroll {
                    (-v.overlap).max(0.0)
                } else {
                    0.0
                },
        )
    };
    let origin = if q.overscroll {
        v.overlap.min(0.0)
    } else {
        0.0
    };
    let paint = (extent - v.scroll).max(0.0).min(v.paint - origin);
    let clipped = v.range(0.0, scroll)?;
    Ok(FillLayout {
        extent,
        position: if q.upright {
            -v.scroll
        } else {
            paint - extent + v.scroll
        },
        geometry: SliverShape {
            origin,
            paint,
            scroll,
            layout: paint.min(clipped.paint),
            maximum: extent,
            obstruction: 0.0,
            hit: paint,
            cache: clipped.cache,
            overflow: v.scroll > 0.0 || paint < extent,
        },
    })
}
pub fn header(q: HeaderInput) -> Result<HeaderLayout, BackendError> {
    let v = q.view;
    if !(q.minimum >= 0.0 && q.maximum.is_finite() && q.minimum <= q.maximum) {
        return Err("invalid header extents");
    }
    let mut effective = v.scroll;
    if let Some(previous) = q.previous.filter(|_| q.floating) {
        let delta = v.scroll - previous;
        effective = if delta < 0.0 {
            q.effective
                .min(q.maximum - if q.pinned { q.minimum } else { 0.0 })
                + delta
        } else {
            q.effective + delta
        };
        effective = effective.min(v.scroll).max(0.0);
    }
    let stretch = if q.stretch && v.scroll == 0.0 {
        (-v.overlap).max(0.0)
    } else {
        0.0
    };
    let shrink = effective.min(q.maximum);
    let extent = q.minimum.max(q.maximum - shrink) + stretch;
    let overlaps = v.overlap > 0.0
        || (q.floating && effective < v.scroll)
        || (q.pinned && v.scroll > q.maximum - q.minimum);
    let origin = if q.pinned && stretch == 0.0 {
        v.paint.min(v.overlap.max(0.0))
    } else {
        v.overlap.min(0.0)
    };
    let paint = (v.paint - origin).max(0.0).min(if q.pinned {
        extent
    } else {
        (q.maximum - effective).max(0.0) + stretch
    });
    let logical = if q.pinned {
        0.0
    } else {
        (paint - extent).min(0.0)
    };
    let physical = if q.upright {
        logical
    } else {
        paint - extent - logical
    };
    Ok(HeaderLayout {
        effective,
        shrink,
        extent,
        stretch,
        overlaps,
        logical,
        physical,
        geometry: SliverShape {
            scroll: q.maximum,
            origin,
            paint,
            layout: paint.min((q.maximum - v.scroll).max(0.0)),
            maximum: q.maximum + stretch,
            obstruction: if q.pinned { q.minimum } else { 0.0 },
            hit: paint,
            cache: v.range(0.0, q.maximum)?.cache,
            overflow: v.scroll > 0.0 || paint < extent,
        },
    })
}
pub fn inject(q: InjectorInput) -> Result<SliverShape, BackendError> {
    let r = q.view.range(0.0, q.layout)?;
    Ok(SliverShape {
        scroll: q.scroll,
        paint: r.paint,
        origin: 0.0,
        layout: r.paint,
        maximum: q.layout,
        obstruction: q.layout,
        hit: r.paint,
        cache: r.cache,
        overflow: q.view.scroll > 0.0 || r.paint < q.layout,
    })
}

pub fn padding_plan(q: PaddingSliver) -> Result<PaddedSliverPlan, BackendError> {
    let v = q.view;
    let clipped = v.range(0.0, if q.empty { q.main } else { q.before })?;
    let paint = q.before_paint.unwrap_or(clipped.paint);
    let cache = q.child_cache.unwrap_or(clipped.cache);
    let empty = q.empty.then(|| {
        let paint = paint.min(v.paint);
        SliverShape {
            scroll: q.main,
            paint,
            origin: 0.0,
            layout: paint,
            maximum: q.main,
            obstruction: 0.0,
            hit: paint,
            cache,
            overflow: false,
        }
    });
    let child = SliverMetrics {
        scroll: (v.scroll - q.before).max(0.0),
        paint: v.paint - q.child_paint.unwrap_or(clipped.paint),
        cache: v.cache - cache,
        cache_origin: (v.cache_origin + q.before).min(0.0),
        preceding: q.before + v.preceding,
        overlap: if v.overlap > 0.0 {
            (v.overlap - paint).max(0.0)
        } else {
            v.overlap
        },
        viewport: v.viewport,
    };
    Ok(PaddedSliverPlan {
        child,
        cross: (q.cross_extent - q.cross).max(0.0),
        before: ClippedRange { paint, cache },
        empty,
    })
}
pub fn padded(q: PaddingChild) -> Result<SliverShape, BackendError> {
    let g = q.child;
    let v = q.view;
    let trailing = v.range(q.before + g.scroll, q.main + g.scroll)?;
    let after_paint = q.custom_paint.unwrap_or(trailing.paint);
    let extra = q.leading.paint + after_paint;
    let paint = (q.leading.paint + g.paint.max(g.layout + after_paint)).min(v.paint);
    Ok(SliverShape {
        scroll: q.main + g.scroll,
        paint,
        origin: g.origin,
        layout: (extra + g.layout).min(paint),
        maximum: q.main + g.maximum,
        obstruction: 0.0,
        hit: (extra + g.paint).max(q.leading.paint + g.hit),
        cache: (q.leading.cache + q.custom_cache.unwrap_or(trailing.cache) + g.cache).min(v.cache),
        overflow: g.overflow,
    })
}
