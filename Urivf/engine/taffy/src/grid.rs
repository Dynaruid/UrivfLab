// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};

pub fn metrics(q: GridPolicy) -> Result<TileMetrics, BackendError> {
    if !q.cross_extent.is_finite()
        || q.cross_extent < 0.0
        || q.main_spacing < 0.0
        || q.cross_spacing < 0.0
        || q.ratio <= 0.0
    {
        return Err("invalid grid dimensions");
    }
    let count = match (q.fixed_count, q.maximum) {
        (Some(n), None) if n > 0 => n,
        (None, Some(m)) if m > 0.0 => {
            (q.cross_extent / (m + q.cross_spacing)).ceil().max(1.0) as u32
        }
        _ => return Err("invalid grid axis policy"),
    };
    let cross =
        (q.cross_extent - q.cross_spacing * f64::from(count - 1)).max(0.0) / f64::from(count);
    let main = q.main_extent.unwrap_or(cross / q.ratio);
    Ok(TileMetrics {
        count,
        main_stride: main + q.main_spacing,
        cross_stride: cross + q.cross_spacing,
        main,
        cross,
        reverse: q.reverse,
    })
}
pub fn page(q: GridRequest) -> Result<GridPage, BackendError> {
    let t = q.tile;
    if t.count == 0
        || q.page_length > 512
        || t.main_stride < 0.0
        || t.cross_stride < 0.0
        || q.page_start.is_some_and(|p| p < 0.0 || p.fract() != 0.0)
    {
        return Err("invalid grid page");
    }
    let count = f64::from(t.count);
    let first = if t.main_stride > 1e-10 {
        count * (q.from / t.main_stride).trunc()
    } else {
        0.0
    };
    let last = q.end.map(|end| {
        if t.main_stride > 0.0 {
            (count * (end / t.main_stride).ceil() - 1.0).max(0.0)
        } else {
            0.0
        }
    });
    let total = q.child_count.map_or(0.0, |n| {
        if n == 0.0 {
            0.0
        } else {
            t.main_stride * (((n - 1.0) / count).trunc() + 1.0) - (t.main_stride - t.main)
        }
    });
    let start = q.page_start.unwrap_or(first);
    let mut offsets = Vec::new();
    for delta in 0..q.page_length {
        let index = start + f64::from(delta);
        if delta > 0 && last.is_some_and(|end| index > end) {
            break;
        }
        let cross = (index % count) * t.cross_stride;
        offsets.push(Offset {
            x: if t.reverse {
                count * t.cross_stride - cross - t.cross - (t.cross_stride - t.cross)
            } else {
                cross
            },
            y: (index / count).trunc() * t.main_stride,
        });
    }
    Ok(GridPage {
        first,
        last,
        total,
        page_start: start,
        offsets,
    })
}

pub fn extent_page(q: ExtentRequest) -> Result<ExtentPage, BackendError> {
    if !q.extent.is_finite() || q.extent < 0.0 || q.length > 512 {
        return Err("invalid fixed extent page");
    }
    let index = |offset: f64, last: bool| {
        if q.extent == 0.0 {
            return 0.0;
        }
        let exact = offset / q.extent - if last { 1.0 } else { 0.0 };
        let rounded = exact.round();
        let i = if (exact * q.extent - rounded * q.extent).abs() < 1e-10 {
            rounded
        } else if last {
            exact.ceil()
        } else {
            exact.floor()
        };
        if last {
            i.max(0.0)
        } else {
            i
        }
    };
    let first = index(q.from, false);
    let start = q.page_start.unwrap_or(first);
    let last = q.end.map(|end| index(end, true));
    let offsets = (0..q.length)
        .map(|i| (start + f64::from(i)) * q.extent)
        .collect();
    Ok(ExtentPage {
        first,
        last,
        paint_last: q.paint_end.map(|end| index(end, true)),
        start,
        offsets,
    })
}

pub(crate) fn dimensions(q: &GridAxes) -> Result<Size, BackendError> {
    for (count, cell, view) in [
        (q.rows, q.cell.height, q.viewport.height),
        (q.columns, q.cell.width, q.viewport.width),
    ] {
        if !(count >= 0.0
            && count <= 9007199254740991.0
            && count.fract() == 0.0
            && cell > 0.0
            && cell.is_finite()
            && view > 0.0
            && view.is_finite())
        {
            return Err("invalid two-dimensional grid");
        }
    }
    Ok(Size {
        width: (q.columns * q.cell.width - q.viewport.width).max(0.0),
        height: (q.rows * q.cell.height - q.viewport.height).max(0.0),
    })
}
pub(crate) fn window(q: GridWindow) -> Result<GridCoordinates, BackendError> {
    let a = q.axes;
    dimensions(&a)?;
    if !(q.cache.is_finite() && q.cache >= 0.0 && q.pixels.x.is_finite() && q.pixels.y.is_finite())
    {
        return Err("invalid two-dimensional window");
    }
    let range = |count: f64, extent: f64, view: f64, pixels: f64| {
        let first = ((pixels - q.cache) / extent).floor().clamp(0.0, count);
        let last = ((pixels + view + q.cache) / extent)
            .ceil()
            .clamp(first, count);
        (first, last)
    };
    let (first_row, rows) = range(a.rows, a.cell.height, a.viewport.height, q.pixels.y);
    let (first_column, columns) = range(a.columns, a.cell.width, a.viewport.width, q.pixels.x);
    let nr = rows - first_row;
    let nc = columns - first_column;
    let oversize = nr * nc > 4096.0;
    let mut xs = Vec::new();
    let mut ys = Vec::new();
    if !oversize && nr > 0.0 && nc > 0.0 {
        xs = (0..nc as usize)
            .map(|i| (first_column + i as f64) * a.cell.width - q.pixels.x)
            .collect();
        ys = (0..nr as usize)
            .map(|i| (first_row + i as f64) * a.cell.height - q.pixels.y)
            .collect();
    }
    Ok(GridCoordinates {
        first_row,
        first_column,
        xs,
        ys,
        oversize,
    })
}

pub fn paint_tiles(q: ViewportTiles) -> Result<Vec<TilePainting>, BackendError> {
    fn visible(offset: f64, length: f64, viewport: f64) -> f64 {
        if offset < 0.0 {
            (offset + length).max(0.0)
        } else if offset >= viewport {
            0.0
        } else if offset + length > viewport {
            viewport - offset
        } else {
            length
        }
    }
    let mut result = Vec::with_capacity(q.children.len());
    for tile in q.children {
        let (p, s) = (tile.offset, tile.size);
        let width = visible(p.x, s.width, q.viewport.width);
        let height = visible(p.y, s.height, q.viewport.height);
        let extent = if width == 0.0 || height == 0.0 || s.width == 0.0 || s.height == 0.0 {
            Size {
                width: 0.0,
                height: 0.0,
            }
        } else {
            Size { width, height }
        };
        let offset = Offset {
            x: if q.reverse_x {
                q.viewport.width - (p.x + s.width)
            } else {
                p.x
            },
            y: if q.reverse_y {
                q.viewport.height - (p.y + s.height)
            } else {
                p.y
            },
        };
        result.push(TilePainting { extent, offset });
    }
    Ok(result)
}
