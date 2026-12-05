// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};
use std::collections::HashMap;

pub fn index(q: TreeIndex) -> Result<f64, BackendError> {
    if !(q.extent > 0.0 && q.extent.is_finite()) {
        return Err("invalid fixed tree extent");
    }
    let count = f64::from(q.count);
    if matches!(q.kind, TreeIndexKind::Offset) {
        return Ok(q.value.min(count).max(0.0) * q.extent);
    }
    let exact = q.value / q.extent;
    let rounded = exact.round();
    let on_edge = (q.value - rounded * q.extent).abs() < q.tolerance;
    let i = match q.kind {
        TreeIndexKind::First => {
            if on_edge {
                rounded
            } else {
                exact.floor()
            }
        }
        TreeIndexKind::Last => (if on_edge { rounded } else { exact.ceil() }) - 1.0,
        TreeIndexKind::Offset => unreachable!(),
    };
    Ok(i.min(count - 1.0).max(0.0))
}
pub fn offset(q: TreeOffsetInput) -> Result<TreeOffsetProgress, BackendError> {
    let mut position = q.position;
    let mut collapsed = q.collapsed;
    for row in q.rows {
        position += row.extent;
        collapsed += row.distance * (1.0 - row.value);
    }
    Ok(TreeOffsetProgress {
        position,
        collapsed,
        offset: position - collapsed,
    })
}
pub fn rank(q: TreeRankInput) -> Result<TreeRankProgress, BackendError> {
    let travel = q.row.distance * (1.0 - q.row.value);
    let collapsed = q.collapsed + travel;
    let mut position = if q.source {
        q.position + (q.row.extent - collapsed)
    } else {
        q.position + q.row.extent
    };
    let more = position < q.target;
    if !q.source && more {
        position -= travel;
    }
    Ok(TreeRankProgress {
        position,
        collapsed,
        more: more && position < q.target,
    })
}
// Child ranges start strictly after their enclosing row. Evaluate descendants
// with an explicit stack so a deep animation tree cannot overflow the process stack.
pub fn distances(ranges: Vec<TreeAnimationRange>) -> Result<Vec<f64>, BackendError> {
    let mut sorted: Vec<usize> = (0..ranges.len()).collect();
    sorted.sort_by_key(|&i| ranges[i].from);
    let key = |i: usize, end: u64| {
        let r = &ranges[i];
        let exclusive = end.min(u64::from(r.from) + r.prefix.len().saturating_sub(1) as u64);
        (i, exclusive)
    };
    let mut memo = HashMap::<(usize, u64), f64>::new();
    let mut result = Vec::with_capacity(ranges.len());
    for i in 0..ranges.len() {
        let root = key(i, u64::MAX);
        let mut stack = vec![(root, false)];
        while let Some(((id, limit), expanded)) = stack.pop() {
            if memo.contains_key(&(id, limit)) {
                continue;
            }
            let r = &ranges[id];
            if limit <= u64::from(r.from) || r.prefix.is_empty() {
                memo.insert((id, limit), 0.0);
                continue;
            }
            let start = sorted.partition_point(|&j| ranges[j].from <= r.from);
            let stop = sorted.partition_point(|&j| u64::from(ranges[j].from) < limit);
            let children = sorted[start..stop]
                .iter()
                .copied()
                .filter(|&j| ranges[j].to <= r.to);
            if expanded {
                let mut distance = r.prefix[(limit - u64::from(r.from)) as usize];
                for j in children {
                    distance -= memo[&key(j, limit)] * (1.0 - ranges[j].value);
                }
                memo.insert((id, limit), distance.max(0.0));
            } else {
                stack.push(((id, limit), true));
                for j in children {
                    let child = key(j, limit);
                    if !memo.contains_key(&child) {
                        stack.push((child, false));
                    }
                }
            }
        }
        result.push(memo[&root]);
    }
    Ok(result)
}
