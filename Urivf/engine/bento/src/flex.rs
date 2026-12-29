// SPDX-License-Identifier: BSD-3-Clause
use crate::urivf_commands::*;
use crate::BackendError;
use std::collections::HashMap;

#[derive(Default)]
pub(crate) struct FlexJobs {
    next: u32,
    pending: HashMap<u32, Job>,
}

pub(crate) struct Job {
    pub policy: FlexPolicy,
    bounds: Bounds,
    measurements: Vec<Option<ChildMeasurement>>,
    outstanding: Vec<usize>,
    flexible: bool,
    max_main: f64,
    max_cross: f64,
    used: f64,
    cross: f64,
    ascent: Option<f64>,
    descent: Option<f64>,
}

fn valid_factor(value: f64) -> bool {
    value >= 0.0 && value <= 9_007_199_254_740_991.0 && value.fract() == 0.0
}

impl Job {
    pub(crate) fn new(start: FlexStart) -> Result<Self, BackendError> {
        let FlexStart {
            bounds,
            policy,
            check_unbounded,
        } = start;
        let (max_main, max_cross) = if policy.horizontal {
            (bounds.max_width, bounds.max_height)
        } else {
            (bounds.max_height, bounds.max_width)
        };
        if !bounds.valid(true)
            || !policy.spacing.is_finite()
            || policy.items.iter().any(|i| !valid_factor(i.flex))
        {
            return Err("invalid Flex request");
        }
        if check_unbounded
            && !max_main.is_finite()
            && policy
                .items
                .iter()
                .any(|i| i.flex != 0.0 && (policy.maximize || i.tight))
        {
            return Err("unbounded-flex: Flex needs mainAxisSize min and loose fits");
        }
        let count = policy.items.len();
        let used = count.saturating_sub(1) as f64 * policy.spacing;
        Ok(Self {
            policy,
            bounds,
            max_main,
            max_cross,
            used,
            cross: 0.0,
            ascent: None,
            descent: None,
            measurements: vec![None; count],
            outstanding: Vec::new(),
            flexible: false,
        })
    }

    pub(crate) fn accept(&mut self, measured: Vec<ChildMeasurement>) -> Result<(), BackendError> {
        if self.outstanding.len() != measured.len() {
            return Err("invalid Flex resume count");
        }
        for (i, measurement) in self.outstanding.drain(..).zip(measured) {
            let size = measurement.size;
            if !size.width.is_finite()
                || !size.height.is_finite()
                || size.width < 0.0
                || size.height < 0.0
                || measurement.baseline.is_some_and(|b| !b.is_finite())
            {
                return Err("invalid Flex measurement");
            }
            let (main, cross) = if self.policy.horizontal {
                (size.width, size.height)
            } else {
                (size.height, size.width)
            };
            self.used += main;
            self.cross = self.cross.max(cross);
            if let Some(baseline) = measurement.baseline {
                self.ascent = Some(self.ascent.map_or(baseline, |a| a.max(baseline)));
                let descent = cross - baseline;
                self.descent = Some(self.descent.map_or(descent, |d| d.max(descent)));
            }
            self.measurements[i] = Some(measurement);
        }
        Ok(())
    }

    pub(crate) fn awaits_another_phase(&self) -> bool {
        self.measurements.iter().filter(|m| m.is_none()).count() > self.outstanding.len()
    }

    pub(crate) fn demands(&mut self) -> Vec<ChildDemand> {
        loop {
            let mut out = Vec::new();
            let total: f64 = self.policy.items.iter().map(|i| i.flex).sum();
            let share = if self.flexible && total > 0.0 {
                (self.max_main - self.used).max(0.0) / total
            } else {
                0.0
            };
            for (i, item) in self.policy.items.iter().enumerate() {
                if self.measurements[i].is_some()
                    || self.flexible != (self.max_main.is_finite() && item.flex != 0.0)
                {
                    continue;
                }
                let high = if self.flexible {
                    share * item.flex
                } else {
                    f64::INFINITY
                };
                let low = if self.flexible && item.tight {
                    high
                } else {
                    0.0
                };
                let cross = if self.policy.cross == FlexCross::Stretch {
                    self.max_cross
                } else {
                    0.0
                };
                let bounds = if self.policy.horizontal {
                    Bounds {
                        min_width: low,
                        max_width: high,
                        min_height: cross,
                        max_height: self.max_cross,
                    }
                } else {
                    Bounds {
                        min_width: cross,
                        max_width: self.max_cross,
                        min_height: low,
                        max_height: high,
                    }
                };
                self.outstanding.push(i);
                out.push(ChildDemand {
                    index: i as u32,
                    bounds,
                    baseline: self.policy.horizontal && self.policy.cross == FlexCross::Baseline,
                });
            }
            let last = self.flexible;
            self.flexible = true;
            if last || !out.is_empty() {
                return out;
            }
        }
    }

    pub(crate) fn finish(self) -> Result<FlexPlacement, BackendError> {
        let p = self.policy;
        let natural_main = if p.maximize && self.max_main.is_finite() {
            self.max_main
        } else {
            self.used
        };
        let cross = match (self.ascent, self.descent) {
            (Some(a), Some(d)) => self.cross.max(a + d),
            _ => self.cross,
        };
        let size = if p.horizontal {
            self.bounds.constrain(natural_main, cross)
        } else {
            self.bounds.constrain(cross, natural_main)
        };
        if !size.width.is_finite() || !size.height.is_finite() {
            return Err("invalid Flex parent size");
        }
        let (main, cross) = if p.horizontal {
            (size.width, size.height)
        } else {
            (size.height, size.width)
        };
        let count = p.items.len();
        let (mut position, between) = if count == 0 {
            (0.0, 0.0)
        } else {
            crate::wrap::distribute(
                p.alignment,
                (main - self.used).max(0.0),
                p.spacing,
                count,
                p.flip_main,
            )
        };
        let mut offsets = vec![Offset::default(); count];
        for index in 0..count {
            let i = if p.flip_main {
                count - 1 - index
            } else {
                index
            };
            let child = self.measurements[i].ok_or("unfinished Flex measurement")?;
            let (along, across) = if p.horizontal {
                (child.size.width, child.size.height)
            } else {
                (child.size.height, child.size.width)
            };
            let free = cross - across;
            let side = match p.cross {
                FlexCross::Baseline if p.horizontal => {
                    self.ascent.zip(child.baseline).map_or(0.0, |(a, b)| a - b)
                }
                FlexCross::Center => free / 2.0,
                FlexCross::Start if p.flip_cross => free,
                FlexCross::End if !p.flip_cross => free,
                _ => 0.0,
            };
            offsets[i] = if p.horizontal {
                Offset {
                    x: position,
                    y: side,
                }
            } else {
                Offset {
                    x: side,
                    y: position,
                }
            };
            position += along + between;
        }
        Ok(FlexPlacement {
            size,
            offsets,
            baseline: self.ascent,
            used: self.used,
            overflow: (self.used - main).max(0.0),
        })
    }
}

impl FlexJobs {
    pub(crate) fn step(&mut self, q: FlexRequest) -> Result<FlexStep, BackendError> {
        let mut job = if let Some(start) = q.start {
            if q.handle != 0 || q.cancel || !q.measured.is_empty() {
                return Err("invalid Flex start");
            }
            Job::new(start)?
        } else {
            let mut job = self
                .pending
                .remove(&q.handle)
                .ok_or("invalid Flex resume handle")?;
            if q.cancel {
                return Ok(FlexStep {
                    handle: 0,
                    requests: Vec::new(),
                    result: None,
                });
            }
            job.accept(q.measured)?;
            job
        };
        let requests = job.demands();
        if requests.is_empty() {
            return Ok(FlexStep {
                handle: 0,
                requests,
                result: Some(job.finish()?),
            });
        }
        self.next = self.next.checked_add(1).ok_or("Flex handles exhausted")?;
        self.pending.insert(self.next, job);
        Ok(FlexStep {
            handle: self.next,
            requests,
            result: None,
        })
    }
}

pub(crate) fn intrinsic(q: FlexIntrinsic) -> Result<f64, BackendError> {
    if q.items.len() != q.extents.len() || !q.spacing.is_finite() {
        return Err("invalid Flex intrinsic request");
    }
    let mut total = 0.0;
    let mut fixed = q.items.len().saturating_sub(1) as f64 * q.spacing;
    let mut fraction: f64 = 0.0;
    for (item, extent) in q.items.iter().zip(q.extents) {
        if !valid_factor(item.flex) || !(extent >= 0.0) {
            return Err("invalid Flex intrinsic measurement");
        }
        total += item.flex;
        if item.flex > 0.0 {
            fraction = fraction.max(extent / item.flex);
        } else {
            fixed += extent;
        }
    }
    Ok(if total > 0.0 {
        fraction * total + fixed
    } else {
        fixed
    })
}
