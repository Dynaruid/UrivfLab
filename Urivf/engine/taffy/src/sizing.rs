// SPDX-License-Identifier: BSD-3-Clause
use crate::{urivf_commands::*, BackendError};

pub fn align(q: AlignBox) -> Result<Size, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid aligning box constraints");
    }
    let axis = |child: f64, factor: Option<f64>, max: f64| {
        if factor.is_some() || !max.is_finite() {
            child * factor.unwrap_or(1.0)
        } else {
            max
        }
    };
    Ok(q.bounds.constrain(
        axis(q.child.width, q.width_factor, q.bounds.max_width),
        axis(q.child.height, q.height_factor, q.bounds.max_height),
    ))
}
pub fn aspect(q: AspectBox) -> Result<Size, BackendError> {
    let c = q.bounds;
    if !c.valid(true) || !(q.ratio > 0.0 && q.ratio.is_finite()) {
        return Err("invalid aspect ratio constraints");
    }
    if !c.max_width.is_finite() && !c.max_height.is_finite() {
        return Err("unbounded-aspect-ratio: AspectRatio requires a bounded axis");
    }
    if c.min_width == c.max_width && c.min_height == c.max_height {
        return Ok(c.constrain(0.0, 0.0));
    }
    let (mut w, mut h) = if c.max_width.is_finite() {
        (c.max_width, c.max_width / q.ratio)
    } else {
        (c.max_height * q.ratio, c.max_height)
    };
    if w > c.max_width {
        w = c.max_width;
        h = w / q.ratio;
    }
    if h > c.max_height {
        h = c.max_height;
        w = h * q.ratio;
    }
    if w < c.min_width {
        w = c.min_width;
        h = w / q.ratio;
    }
    if h < c.min_height {
        h = c.min_height;
        w = h * q.ratio;
    }
    Ok(c.constrain(w, h))
}
pub fn limit(q: LimitBox) -> Result<Bounds, BackendError> {
    let mut c = q.bounds;
    if !c.valid(true) {
        return Err("invalid limited box constraints");
    }
    let max = c.constrain(q.maximum.width, q.maximum.height);
    if !c.max_width.is_finite() {
        c.max_width = max.width;
    }
    if !c.max_height.is_finite() {
        c.max_height = max.height;
    }
    Ok(c)
}
pub fn step(q: IntrinsicStep) -> Result<f64, BackendError> {
    if !q.input.is_finite() {
        return Err("nonfinite-intrinsic-step: intrinsic size must be finite");
    }
    let Some(step) = q.step else {
        return Ok(q.input);
    };
    let quotient = q.input / step;
    if !quotient.is_finite() || step <= 0.0 {
        return Err("nonfinite-intrinsic-step: invalid step");
    }
    let rounded = quotient.ceil().min((1_u64 << 63) as f64);
    Ok((if rounded == 0.0 { 0.0 } else { rounded }) * step)
}
