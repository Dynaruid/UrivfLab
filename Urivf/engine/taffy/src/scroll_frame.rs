// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};
use std::{collections::VecDeque, sync::Arc};

// A revision owns policy and the box extents measured while resolving it. A basis
// identifies coordinates the caller received, so a lost reply costs one full page.
const MAX_REVISIONS: usize = 32;
const MAX_SLIVERS: usize = 128;
const MAX_JOBS: usize = 16;
const CHUNK: usize = 8;
const PAGE: usize = 128;
#[derive(Clone, Copy, PartialEq)]
struct PageKey {
    cross: u64,
    reverse: bool,
    first: f64,
    len: usize,
    live: usize,
}
struct Registration {
    owner: u32,
    id: u32,
    specs: Arc<[FrameSliver]>,
    basis: u32,
    pages: Vec<Option<PageKey>>,
}
struct Job {
    revision: u32,
    specs: Arc<[FrameSliver]>,
    previous: Vec<Option<PageKey>>,
    pages: Vec<Option<PageKey>>,
    view: FrameViewport,
    step: SequenceResult,
    index: usize,
    measure: bool,
}
#[derive(Default)]
pub(crate) struct Frames {
    serial: u32,
    registrations: VecDeque<Registration>,
    jobs: VecDeque<(u32, Job)>,
}
fn empty() -> ScrollFrameResult {
    ScrollFrameResult {
        revision: 0,
        basis: 0,
        handle: 0,
        start: None,
        begin: None,
        items: vec![],
        measure: false,
        pending: None,
        limits: None,
        forecasts: vec![],
    }
}
impl Frames {
    fn ticket(&mut self) -> Result<u32, BackendError> {
        self.serial = self
            .serial
            .checked_add(1)
            .ok_or("scroll frame tickets exhausted")?;
        Ok(self.serial)
    }
    pub fn start(
        &mut self,
        view: FrameViewport,
        revision: u32,
        basis: u32,
        specs: Vec<FrameSliver>,
    ) -> Result<ScrollFrameResult, BackendError> {
        if view.plan.reverse
            || view.plan.shrink
            || !view.cross.is_finite()
            || view.cross < 0.0
            || specs.len() > MAX_SLIVERS
        {
            return Err("invalid forward scroll frame");
        }
        // A start supersedes only this viewport. This also collects a continuation
        // whose handle was created but never delivered across the bridge.
        self.jobs.retain(|(_, job)| job.view.owner != view.owner);
        let id = if specs.is_empty() {
            revision
        } else {
            if revision != 0 {
                return Err("ambiguous scroll frame revision");
            }
            let id = self.ticket()?;
            // Keep the last policy so two breakpoints can reuse their independent pages.
            let mut own = self
                .registrations
                .iter()
                .enumerate()
                .filter(|(_, r)| r.owner == view.owner);
            if let Some((oldest, _)) = own.next() {
                if own.next().is_some() {
                    self.registrations.remove(oldest);
                }
            }
            if self.registrations.len() == MAX_REVISIONS {
                self.registrations.pop_front();
            }
            self.registrations.push_back(Registration {
                owner: view.owner,
                id,
                specs: specs.into(),
                basis: 0,
                pages: vec![],
            });
            id
        };
        let Some(index) = self
            .registrations
            .iter()
            .position(|r| r.id == id && r.owner == view.owner)
        else {
            return Ok(empty());
        };
        let registration = self
            .registrations
            .remove(index)
            .expect("registered scroll policy");
        self.registrations.push_back(registration);
        let reg = self.registrations.back().expect("registered scroll policy");
        let start = viewport_plan(view.plan)?.forward;
        let begin = || {
            viewport_step(SequenceInput {
                start: Some(start),
                cursor: None,
                geometry: None,
            })
        };
        let job = Job {
            revision: id,
            specs: reg.specs.clone(),
            previous: if basis != 0 && basis == reg.basis {
                reg.pages.clone()
            } else {
                vec![]
            },
            pages: vec![None; reg.specs.len()],
            view,
            step: begin()?,
            index: 0,
            measure: false,
        };
        let mut result = empty();
        result.start = Some(start);
        result.begin = Some(begin()?);
        self.run(job, result)
    }
    pub fn cancel(&mut self, handle: u32) -> bool {
        self.take(handle).is_some()
    }
    fn take(&mut self, handle: u32) -> Option<Job> {
        let i = self.jobs.iter().position(|(h, _)| *h == handle)?;
        self.jobs.remove(i).map(|(_, job)| job)
    }
    pub fn resume(
        &mut self,
        handle: u32,
        measured: Option<SliverShape>,
        box_extent: Option<f64>,
    ) -> Result<ScrollFrameResult, BackendError> {
        let mut job = self.take(handle).ok_or("expired scroll frame cursor")?;
        if job.measure != (measured.is_some() || box_extent.is_some())
            || (measured.is_some() && box_extent.is_some())
        {
            return Err("wrong scroll frame measurement");
        }
        let measured = if let Some(extent) = box_extent {
            let spec = job.specs.get(job.index).ok_or("missing box sliver")?;
            if spec.grid.is_some() || spec.extent.is_some() {
                return Err("expected a measured box sliver");
            }
            let shape = box_shape(metrics(&job), extent)?;
            Arc::make_mut(&mut job.specs)[job.index].extent = Some(extent);
            Some(shape)
        } else {
            measured
        };
        let mut result = empty();
        if let Some(shape) = measured {
            let (item, end) = placement(&job, shape, None)?;
            result.items.push(item);
            job.step = end;
            job.index += 1;
        }
        job.measure = false;
        self.run(job, result)
    }
    fn run(
        &mut self,
        mut job: Job,
        mut result: ScrollFrameResult,
    ) -> Result<ScrollFrameResult, BackendError> {
        result.revision = job.revision;
        while job.index < job.specs.len() && result.items.len() < CHUNK {
            let spec = job.specs[job.index];
            let v = metrics(&job);
            validate(job.view, v, job.view.cross)?;
            let (shape, grid, needs_measurement) = if let Some(g) = spec.grid {
                let Some((shape, grid, key)) = grid_placement(&job, g, v)? else {
                    job.measure = true;
                    break;
                };
                let prev = job.previous.get(job.index).copied().flatten();
                job.pages[job.index] = Some(key);
                let measured = key.live == 0
                    || prev.is_some_and(|old| {
                        old.cross == key.cross
                            && old.reverse == key.reverse
                            && old.first <= key.first
                            && old.first + old.live as f64 >= key.first + key.live as f64
                    });
                (shape, Some(grid), !measured)
            } else if let Some(extent) = spec.extent {
                (box_shape(v, extent)?, None, false)
            } else {
                job.measure = true;
                break;
            };
            let (item, end) = placement(&job, shape, grid)?;
            if needs_measurement {
                result.pending = Some(item);
                job.measure = true;
                break;
            }
            result.items.push(item);
            job.step = end;
            job.index += 1;
        }
        if job.index == job.specs.len() {
            result.limits = Some(content_extents(ContentExtents {
                minimum: 0.0,
                maximum: job.step.cursor.preceding,
                viewport: job.view.plan.main,
                anchor: job.view.plan.anchor,
            })?);
            let basis = self.ticket()?;
            if let Some(reg) = self.registrations.iter_mut().find(|r| r.id == job.revision) {
                reg.specs = job.specs;
                if reg.basis == 0 || reg.pages != job.pages {
                    reg.basis = basis;
                    reg.pages = job.pages;
                }
                result.basis = reg.basis;
            }
        } else {
            if self.jobs.len() == MAX_JOBS {
                return Err("too many pending scroll frames");
            }
            result.handle = self.ticket()?;
            result.measure = job.measure;
            self.jobs.push_back((result.handle, job));
        }
        Ok(result)
    }
}
fn box_shape(v: SliverMetrics, extent: f64) -> Result<SliverShape, BackendError> {
    if !extent.is_finite() || extent < 0.0 {
        return Err("invalid measured box extent");
    }
    Ok(list_geometry(list(
        v,
        0.0,
        extent,
        extent,
        ListOverflow::BoxAdapter,
        vec![],
    ))?
    .shape)
}
fn metrics(job: &Job) -> SliverMetrics {
    let d = job.step.child;
    SliverMetrics {
        scroll: d.scroll,
        cache_origin: d.origin,
        paint: d.paint,
        cache: d.cache,
        preceding: d.preceding,
        overlap: d.overlap,
        viewport: job.view.plan.main,
    }
}
fn validate(v: FrameViewport, m: SliverMetrics, cross: f64) -> Result<(), BackendError> {
    let r = SliverRecord {
        direction: v.direction,
        cross_direction: v.cross_direction,
        growth: 0,
        user: v.user,
        scroll: m.scroll,
        origin: m.cache_origin,
        paint: m.paint,
        cache: m.cache,
        cross,
        viewport: m.viewport,
        overlap: m.overlap,
        preceding: m.preceding,
    };
    if compare_sliver(SliverComparison {
        current: r,
        previous: None,
        debug: v.debug,
    })?
    .valid
    {
        Ok(())
    } else {
        Err("invalid frame sliver constraints")
    }
}
fn list(
    v: SliverMetrics,
    from: f64,
    to: f64,
    extent: f64,
    policy: ListOverflow,
    children: Vec<ChildSpan>,
) -> ListGeometry {
    ListGeometry {
        range: SliverRange {
            scroll: v.scroll,
            paint_extent: v.paint,
            cache_origin: v.cache_origin,
            cache_extent: v.cache,
            from,
            to,
        },
        extent,
        policy,
        children,
        clipped: None,
        overlap: v.overlap,
        last_index: 0.0,
        paint_last: None,
    }
}
fn grid_placement(
    job: &Job,
    g: FrameGrid,
    v: SliverMetrics,
) -> Result<Option<(SliverShape, FrameGridPlacement, PageKey)>, BackendError> {
    let p = g.insets;
    let padding = padded_sliver_plan(PaddingSliver {
        view: v,
        cross_extent: job.view.cross,
        before: p.before,
        main: p.main,
        cross: p.cross,
        empty: false,
        before_paint: None,
        child_paint: None,
        child_cache: None,
    })?;
    let inner = padding.child;
    validate(job.view, inner, padding.cross)?;
    let tile = grid_metrics(GridPolicy {
        cross_extent: padding.cross,
        ..g.policy
    })?;
    let from = inner.scroll + inner.cache_origin;
    let count = f64::from(g.children);
    let mut page = grid_page(GridRequest {
        tile,
        from,
        end: Some(from + inner.cache),
        child_count: Some(count),
        page_start: None,
        page_length: (PAGE + 1) as u32,
    })?;
    let first = page.first;
    let last = page.last.unwrap().min(count - 1.0);
    let live = (last - first + 1.0).max(0.0) as usize;
    if live > PAGE {
        return Ok(None);
    }
    // The child manager may probe one past the final item before declaring underflow.
    page.offsets.truncate((live + 1).max(1));
    let key = PageKey {
        cross: padding.cross.to_bits(),
        reverse: tile.reverse,
        first,
        len: page.offsets.len(),
        live,
    };
    let leading = page.offsets[0].y;
    let trailing = if live > 0 {
        page.offsets[live - 1].y + tile.main
    } else {
        0.0
    };
    let total = if live > 0 && page.last.unwrap() >= count {
        trailing
    } else {
        page.total
    };
    let mut rows = vec![];
    for pt in page.offsets.iter().take(live) {
        if rows.last().is_none_or(|row: &ChildSpan| row.offset != pt.y) {
            rows.push(ChildSpan {
                offset: pt.y,
                extent: tile.main,
            });
        }
    }
    let finished = crate::viewport::padded_finish(PaddedListRequest {
        list: list(
            inner,
            if live > 0 { leading } else { 0.0 },
            trailing,
            total,
            ListOverflow::Grid,
            rows,
        ),
        view: v,
        insets: p,
        leading: padding.before,
        axis: job.view.axis,
        cursor: job.step.cursor,
    })?;
    let mut shape = finished.placement.shape;
    let mut inner_shape = finished.list.shape;
    if live == 0 {
        inner_shape.overflow = false;
        shape.overflow = false;
    }
    if job.previous.get(job.index) == Some(&Some(key)) {
        page.offsets.clear();
    }
    Ok(Some((
        shape,
        FrameGridPlacement {
            padding,
            tile,
            page,
            inner: inner_shape,
            rows: finished.list.positions,
            padding_offset: finished.offset,
        },
        key,
    )))
}
fn fields(s: &SequenceResult) -> [f64; 16] {
    let c = s.cursor;
    let d = s.child;
    [
        c.shrink,
        c.obstruction,
        c.scroll,
        c.initial,
        c.layout,
        c.max_paint,
        c.preceding,
        c.paint,
        c.cache,
        c.origin,
        d.scroll,
        d.preceding,
        d.overlap,
        d.paint,
        d.cache,
        d.origin,
    ]
}
fn placement(
    job: &Job,
    shape: SliverShape,
    grid: Option<FrameGridPlacement>,
) -> Result<(FramePlacement, SequenceResult), BackendError> {
    let axis = job.view.axis;
    let end = viewport_step(SequenceInput {
        start: None,
        cursor: Some(job.step.cursor),
        geometry: Some(SliverResponse {
            maximum: shape.maximum,
            obstruction: shape.obstruction,
            axis: Some(axis),
            correction: None,
            paint_origin: shape.origin,
            paint: shape.paint,
            scroll: shape.scroll,
            layout: shape.layout,
            cache: shape.cache,
            visible: shape.paint > 0.0,
        }),
    })?;
    let mut mask = 0;
    let mut values = vec![];
    for (i, (before, after)) in fields(&job.step).into_iter().zip(fields(&end)).enumerate() {
        if before.to_bits() != after.to_bits() {
            mask |= 1 << i;
            values.push(after);
        }
    }
    let point = end.physical.unwrap();
    let advance = FrameAdvance {
        mask,
        values,
        offset: end.offset.unwrap(),
        physical: if axis.horizontal { point.x } else { point.y },
    };
    Ok((
        FramePlacement {
            shape,
            advance,
            grid,
        },
        end,
    ))
}
