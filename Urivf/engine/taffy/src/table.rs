// SPDX-License-Identifier: BSD-3-Clause
use crate::urivf_commands::*;
use crate::BackendError;

pub(crate) fn columns(q: TableColumns) -> Result<ColumnSizes, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid Table constraints");
    }
    let mut columns = q.columns;
    let mut widths = Vec::with_capacity(columns.len());
    let (mut table, mut unflexed, mut flex) = (0.0, 0.0, 0.0);
    for c in &columns {
        if !c.maximum.is_finite()
            || !(c.minimum >= 0.0 && c.minimum <= c.maximum)
            || c.flex.is_some_and(|v| !v.is_finite() || v <= 0.0)
        {
            return Err("invalid Table column dimensions");
        }
        table += c.maximum;
        widths.push(c.maximum);
        if let Some(factor) = c.flex {
            flex += factor;
        } else {
            unflexed += c.maximum;
        }
    }
    if !table.is_finite() || !flex.is_finite() {
        return Err("Table totals exceed f64 range");
    }
    let target = if q.bounds.max_width.is_finite() {
        q.bounds.max_width
    } else {
        q.bounds.min_width
    };
    if flex > 0.0 && table < target {
        for (width, column) in widths.iter_mut().zip(&columns) {
            if let Some(factor) = column.flex {
                let value = (target - unflexed) * factor / flex;
                if *width < value {
                    table += value - *width;
                    *width = value;
                }
            }
        }
    } else if flex == 0.0 && table < q.bounds.min_width && !columns.is_empty() {
        let delta = (q.bounds.min_width - table) / columns.len() as f64;
        for width in &mut widths {
            *width += delta;
        }
        table = q.bounds.min_width;
    }
    let mut deficit = table - q.bounds.max_width;
    let mut available = columns.len();
    while deficit > 1e-10 && flex > 1e-10 {
        let before = deficit;
        let mut next_flex = 0.0;
        for (width, column) in widths.iter_mut().zip(&mut columns) {
            if let Some(factor) = column.flex {
                let value = *width - deficit * factor / flex;
                if value <= column.minimum {
                    deficit -= *width - column.minimum;
                    *width = column.minimum;
                    column.flex = None;
                    available -= 1;
                } else {
                    deficit -= *width - value;
                    *width = value;
                    next_flex += factor;
                }
            }
        }
        flex = next_flex;
        if before == deficit {
            break;
        }
    }
    while deficit > 1e-10 && available > 0 {
        let before = deficit;
        let delta = deficit / available as f64;
        available = 0;
        for (width, column) in widths.iter_mut().zip(&columns) {
            let spare = *width - column.minimum;
            if spare > 0.0 {
                if spare <= delta {
                    deficit -= spare;
                    *width = column.minimum;
                } else {
                    deficit -= delta;
                    *width -= delta;
                    available += 1;
                }
            }
        }
        if before == deficit {
            break;
        }
    }
    let total = widths.iter().sum();
    let mut cursor = if q.rtl { total } else { 0.0 };
    let positions = widths
        .iter()
        .map(|width| {
            if q.rtl {
                cursor -= width;
            }
            let offset = cursor;
            if !q.rtl {
                cursor += width;
            }
            offset
        })
        .collect();
    Ok(ColumnSizes {
        total,
        widths,
        positions,
    })
}

pub(crate) fn row(cells: Vec<TableCell>, top: f64) -> Result<RowSize, BackendError> {
    let (mut height, mut before, mut after) = (0.0f64, 0.0f64, 0.0f64);
    let mut has_baseline = false;
    for cell in &cells {
        if !cell.height.is_finite()
            || cell.height < 0.0
            || cell.baseline.is_some_and(|b| !b.is_finite())
        {
            return Err("invalid Table cell measurement");
        }
        if let (CellAlignment::Baseline, Some(b)) = (cell.align, cell.baseline) {
            has_baseline = true;
            before = before.max(b);
            after = after.max(cell.height - b);
        } else {
            height = height.max(cell.height);
        }
    }
    if has_baseline {
        height = height.max(before + after);
    }
    let offsets: Vec<f64> = cells
        .iter()
        .map(|cell| match cell.align {
            CellAlignment::Middle => (height - cell.height) / 2.0,
            CellAlignment::Bottom => height - cell.height,
            CellAlignment::Baseline => cell.baseline.map_or(0.0, |b| before - b),
            _ => 0.0,
        })
        .collect();
    Ok(RowSize {
        end: top + height,
        height,
        baseline: has_baseline.then_some(before),
        offsets: offsets.into_iter().map(|y| top + y).collect(),
    })
}
