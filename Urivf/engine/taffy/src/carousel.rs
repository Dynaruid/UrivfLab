// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};
fn near(v: f64) -> f64 {
    let n = v.round();
    if (n - v).abs() < 1e-10 {
        n
    } else {
        v
    }
}
fn first(at: f64, step: f64) -> f64 {
    if step == 0.0 {
        0.0
    } else {
        near(at / step).floor().max(0.0)
    }
}
fn last(at: f64, step: f64) -> f64 {
    if step == 0.0 {
        0.0
    } else {
        (near(at / step) - 1.0).ceil().max(0.0)
    }
}
pub fn plan(q: CarouselInput) -> Result<CarouselPlan, BackendError> {
    let v = q.viewport;
    let scroll = q.scroll;
    if let Some(item) = q.item {
        let step = item.min(v);
        let min = if step == 0.0 {
            0.0
        } else {
            step.min(q.shrink.max(near(q.paint / step).fract() * step))
        };
        let first = first(scroll, step);
        let end = scroll + q.paint;
        let last = last(end, step);
        let mut slots = vec![CarouselSlot {
            index: first,
            extent: min.max(step.min((first + 1.0) * step - scroll)),
            offset: scroll.min(step * (first + 1.0) - min),
        }];
        if last != first {
            slots.push(CarouselSlot {
                index: last,
                extent: step.min(min.max(end - step * last)),
                offset: step * last,
            });
        }
        return Ok(CarouselPlan {
            weighted: false,
            viewport: v,
            first,
            last,
            step,
            before: step,
            after: step,
            tail: 0.0,
            reserved: 0.0,
            terminal: 0.0,
            last_weight: 0.0,
            slots,
        });
    }
    let w = q.weights;
    if w.is_empty() || w.iter().any(|x| !x.is_finite() || *x <= 0.0) {
        return Err("invalid carousel weights");
    }
    let n = w.len();
    let mut prefix = vec![0.0];
    let mut first_max = 0;
    let mut last_max = 0;
    for (i, &value) in w.iter().enumerate() {
        prefix.push(prefix[i] + value);
        if value > w[first_max] {
            first_max = i;
        }
        if value >= w[last_max] {
            last_max = i;
        }
    }
    let unit = v / prefix[n];
    let step = w[0] * unit;
    let cycle = if step == 0.0 {
        0.0
    } else {
        near(scroll / step)
    };
    let first = if unit == 0.0 {
        0.0
    } else {
        cycle.floor() - if q.consume { first_max as f64 } else { 0.0 }
    };
    let progress = cycle.fract();
    let minimum = w.iter().copied().fold(f64::INFINITY, f64::min) * unit;
    let shrink = q.shrink.max(0.0).min(minimum);
    let preceding = |i: usize| (prefix[i] - progress * w[i - 1]) * unit;
    let entering = (q.paint - preceding(n)).max(shrink);
    let slots = (0..=n)
        .map(|i| {
            let extent = if unit == 0.0 {
                0.0
            } else if i == 0 {
                shrink.max(preceding(1))
            } else if i == n {
                entering
            } else {
                (w[i] + progress * (w[i - 1] - w[i])) * unit
            };
            let offset = scroll
                + if i == 0 {
                    (preceding(1) - shrink).min(0.0)
                } else {
                    preceding(i)
                };
            CarouselSlot {
                index: first + i as f64,
                extent,
                offset,
            }
        })
        .collect();
    Ok(CarouselPlan {
        weighted: true,
        viewport: v,
        first,
        last: first + n as f64,
        step,
        before: minimum,
        after: shrink,
        tail: scroll + (preceding(n) + entering),
        reserved: if q.consume {
            (prefix[n] - prefix[last_max + 1]) * unit
        } else {
            0.0
        },
        terminal: if q.consume {
            (last_max - first_max + 1) as f64
        } else {
            n as f64
        },
        last_weight: w[n - 1] * unit,
        slots,
    })
}
pub fn lookup(q: CarouselLookup) -> Result<f64, BackendError> {
    let p = q.plan;
    let value = q.value;
    let first_slot = p.slots.first().ok_or("missing carousel slots")?;
    let slot = |i: f64| p.slots.iter().find(|s| s.index == i);
    let offset = |i: f64| {
        if let Some(s) = slot(i) {
            s.offset
        } else if !p.weighted {
            i * p.step
        } else if i <= p.first {
            first_slot.offset
        } else {
            p.tail + (i - p.last - 1.0) * p.after
        }
    };
    Ok(match q.kind {
        CarouselQuery::Offset => offset(value),
        CarouselQuery::Minimum => {
            if p.weighted {
                p.first.max(0.0)
            } else {
                first(value, p.step)
            }
        }
        CarouselQuery::Maximum => {
            if p.weighted {
                let first = p.first.max(0.0);
                p.slots
                    .iter()
                    .find(|s| s.index > first && s.offset >= value - 1e-10)
                    .map_or(p.last.max(first), |s| s.index - 1.0)
            } else {
                last(value, p.step)
            }
        }
        CarouselQuery::Trailing => {
            let next = offset(value + 1.0);
            if !q.exhausted || !p.weighted {
                next
            } else {
                let actual = slot(value)
                    .map_or(if value < p.first { p.before } else { p.after }, |s| {
                        s.extent
                    });
                next.max(offset(value) + p.last_weight.max(actual)) + p.reserved
            }
        }
        CarouselQuery::Total => {
            if value == 0.0 {
                0.0
            } else if !p.weighted {
                value * p.step
            } else {
                p.viewport + (value - p.terminal).max(0.0) * p.step
            }
        }
    })
}
