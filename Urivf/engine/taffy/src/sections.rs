// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};
use std::collections::HashMap;
const MAX: usize = 4096;
#[derive(Default)]
pub(crate) struct Sections {
    next: u32,
    trees: HashMap<u32, Index>,
}
struct Index {
    extents: Vec<f64>,
    tree: Vec<f64>,
}
impl Index {
    fn add(&mut self, index: usize, delta: f64) {
        let mut i = index + 1;
        while i < self.tree.len() {
            self.tree[i] += delta;
            i += i & i.wrapping_neg();
        }
    }
    fn prefix(&self, count: usize) -> f64 {
        let mut sum = 0.0;
        let mut index = 0;
        let mut bit = MAX;
        // Match rank's left-to-right chunk order at exact floating-point boundaries.
        while bit > 0 {
            if count & bit != 0 {
                index += bit;
                sum += self.tree[index];
            }
            bit >>= 1;
        }
        sum
    }
    fn rank(&self, offset: f64) -> usize {
        let mut index = 0;
        let mut sum = 0.0;
        let mut bit = MAX;
        while bit > 0 {
            let next = index + bit;
            if next < self.tree.len() && sum + self.tree[next] <= offset {
                sum += self.tree[next];
                index = next;
            }
            bit >>= 1;
        }
        index.min(self.extents.len().saturating_sub(1))
    }
}
impl Sections {
    pub fn open(&mut self, q: SectionSeed) -> Result<SectionState, BackendError> {
        if q.extents.len() > MAX || q.extents.iter().any(|n| !n.is_finite() || *n < 0.0) {
            return Err("invalid section extents");
        }
        let mut index = Index {
            tree: vec![0.0; q.extents.len() + 1],
            extents: q.extents,
        };
        for i in 0..index.extents.len() {
            index.add(i, index.extents[i]);
        }
        let prefixes: Vec<_> = (0..=index.extents.len()).map(|n| index.prefix(n)).collect();
        if !prefixes.last().unwrap().is_finite() {
            return Err("invalid section total");
        }
        self.next = self
            .next
            .checked_add(1)
            .ok_or("section handles exhausted")?;
        self.trees.insert(self.next, index);
        Ok(SectionState {
            handle: self.next,
            prefixes,
        })
    }
    pub fn change(&mut self, q: SectionChange) -> Result<Vec<f64>, BackendError> {
        let t = self
            .trees
            .get_mut(&q.handle)
            .ok_or("invalid section handle")?;
        let i = q.index as usize;
        let old = *t.extents.get(i).ok_or("invalid section index")?;
        if !q.extent.is_finite()
            || q.extent < 0.0
            || !(t.prefix(t.extents.len()) - old + q.extent).is_finite()
        {
            return Err("invalid section extent");
        }
        t.add(i, q.extent - old);
        t.extents[i] = q.extent;
        Ok((i + 1..=t.extents.len()).map(|n| t.prefix(n)).collect())
    }
    pub fn ranks(&self, q: SectionRanks) -> Result<Vec<u32>, BackendError> {
        if q.offsets.iter().any(|v| !v.is_finite())
            || q.count as usize > MAX
            || !(q.estimate > 0.0 && q.estimate.is_finite())
        {
            return Err("invalid section rank query");
        }
        if q.handle != 0 {
            let t = self.trees.get(&q.handle).ok_or("invalid section handle")?;
            return Ok(q.offsets.into_iter().map(|x| t.rank(x) as u32).collect());
        }
        Ok(q.offsets
            .into_iter()
            .map(|offset| {
                if q.count == 0 {
                    return 0;
                }
                let mut index = (offset / q.estimate)
                    .floor()
                    .clamp(0.0, f64::from(q.count - 1)) as u32;
                if index < q.count - 1 && f64::from(index + 1) * q.estimate <= offset {
                    index += 1;
                } else if index > 0 && f64::from(index) * q.estimate > offset {
                    index -= 1;
                }
                index
            })
            .collect())
    }
    pub fn scroll(&self, q: SectionScrollRequest) -> Result<SectionScrollPlan, BackendError> {
        let t = self.trees.get(&q.handle).ok_or("invalid section handle")?;
        let scroll = q.view.scroll;
        let window = section_window(q.view)?;
        if [scroll, window.start, window.before, window.after]
            .iter()
            .any(|n| !n.is_finite())
        {
            return Err("invalid section rank query");
        }
        let anchor = t.rank(scroll);
        let prefix = t.prefix(anchor);
        let inside = section_anchor(SectionAnchorInput {
            scroll,
            prefix,
            within: None,
        })?
        .inside;
        let correction = section_anchor(SectionAnchorInput {
            scroll,
            prefix,
            within: Some(inside),
        })?
        .correction;
        Ok(SectionScrollPlan {
            anchor: anchor as u32,
            start: t.rank(window.start) as u32,
            before: t.rank(window.before) as u32,
            after: t.rank(window.after) as u32,
            window,
            prefix,
            inside,
            correction,
        })
    }
    pub fn close(&mut self, id: u32) -> bool {
        self.trees.remove(&id).is_some()
    }
}
