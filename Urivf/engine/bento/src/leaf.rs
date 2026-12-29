// SPDX-License-Identifier: BSD-3-Clause
use crate::urivf_commands::*;
use crate::BackendError;

pub(crate) fn paragraph_projection(
    soft_wrap: bool,
    ellipsis: bool,
    intrinsic: bool,
) -> ParagraphProjection {
    use ParagraphWidthSource::*;
    ParagraphProjection {
        inline: Maximum,
        min: Minimum,
        max: if intrinsic || !soft_wrap && !ellipsis {
            Unbounded
        } else {
            Maximum
        },
        allow_natural: true,
    }
}
pub(crate) fn paragraph(q: ParagraphRequest) -> Result<ParagraphDemand, BackendError> {
    // Intrinsic height at unbounded width uses a tight infinite width probe.
    if !q.bounds.valid(false) {
        return Err("invalid paragraph constraints");
    }
    // CanvasKit can return its actual measured dimension unchanged inside this
    // constraint interval. Infinite lower bounds are only valid for probes.
    let plan = paragraph_projection(q.soft_wrap, q.ellipsis, q.intrinsic);
    let width = |source| match source {
        ParagraphWidthSource::Minimum => q.bounds.min_width,
        ParagraphWidthSource::Maximum => q.bounds.max_width,
        ParagraphWidthSource::Unbounded => f64::INFINITY,
    };
    Ok(ParagraphDemand {
        accept_natural_width: plan.allow_natural && q.bounds.min_width.is_finite(),
        accept_natural_height: plan.allow_natural && q.bounds.min_height.is_finite(),
        inline_width: width(plan.inline),
        min_width: width(plan.min),
        max_width: width(plan.max),
    })
}
pub(crate) fn measured(q: MeasuredSize) -> Result<Size, BackendError> {
    if !q.bounds.valid(true) || !(q.natural.width >= 0.0 && q.natural.height >= 0.0) {
        return Err("invalid measured box size");
    }
    Ok(q.bounds.constrain(q.natural.width, q.natural.height))
}
pub(crate) fn image(q: ImageRequest) -> Result<Size, BackendError> {
    if !q.bounds.valid(true)
        || q.width.into_iter().chain(q.height).any(|n| !(n >= 0.0))
        || !(q.scale > 0.0 && q.scale.is_finite())
    {
        return Err("invalid image box constraints or scale");
    }
    let min = q
        .bounds
        .constrain(q.width.unwrap_or(0.0), q.height.unwrap_or(0.0));
    let max = q.bounds.constrain(
        q.width.unwrap_or(f64::INFINITY),
        q.height.unwrap_or(f64::INFINITY),
    );
    let c = Bounds {
        min_width: min.width,
        max_width: max.width,
        min_height: min.height,
        max_height: max.height,
    };
    let Some(pixels) = q.pixels else {
        return Ok(min);
    };
    if !(pixels.width.is_finite()
        && pixels.height.is_finite()
        && pixels.width >= 0.0
        && pixels.height >= 0.0)
    {
        return Err("invalid image dimensions");
    }
    Ok(preserve(
        c,
        Size {
            width: pixels.width / q.scale,
            height: pixels.height / q.scale,
        },
    ))
}
pub(crate) fn editor_width(q: EditorWidth) -> Result<f64, BackendError> {
    if !q.bounds.valid(true) || !(q.intrinsic >= 0.0 && q.cursor.is_finite()) {
        return Err("invalid editable width");
    }
    if !q.force_line {
        return Ok((q.intrinsic + q.cursor).clamp(q.bounds.min_width, q.bounds.max_width));
    }
    if !q.bounds.max_width.is_finite() {
        return Err("unbounded-editor: EditableText needs bounded width");
    }
    Ok(q.bounds.max_width)
}
pub(crate) fn editor_height(q: EditorHeight) -> Result<EditorDemand, BackendError> {
    let done = |height| {
        Ok(EditorDemand {
            measure: TextMeasure::Complete,
            height,
        })
    };
    if !(q.width >= 0.0 && q.minimum >= 0.0 && q.line_height >= 0.0) {
        return Err("invalid editable height");
    }
    if !q.text {
        return done(q.minimum);
    }
    let min = q.min_lines.or(q.max_lines);
    let floor = q.line_height * f64::from(min.unwrap_or(0));
    if q.max_lines.is_some() && q.max_lines != Some(1) && min == q.max_lines {
        return done(q.minimum.max(floor));
    }
    let hard_lines = q.max_lines.is_none() && q.width == f64::INFINITY;
    let Some(value) = q.natural else {
        return Ok(EditorDemand {
            measure: if hard_lines {
                TextMeasure::HardLines
            } else {
                TextMeasure::Paragraph
            },
            height: 0.0,
        });
    };
    if !(value >= 0.0) {
        return Err("invalid editable measurement");
    }
    let preferred = match q.max_lines {
        None => floor.max(if hard_lines {
            value * q.line_height
        } else {
            value
        }),
        Some(1) => value,
        Some(n) => floor.max(value.min(f64::from(n) * q.line_height)),
    };
    done(q.minimum.max(preferred))
}

fn preserve(c: Bounds, child: Size) -> Size {
    if c.min_width == c.max_width && c.min_height == c.max_height {
        return c.constrain(0.0, 0.0);
    }
    let mut w = child.width;
    let mut h = child.height;
    if w > 0.0 && h > 0.0 {
        let ratio = w / h;
        if w > c.max_width {
            w = c.max_width;
            h = w / ratio;
        }
        if h > c.max_height {
            h = c.max_height;
            w = h * ratio;
        }
        if w < c.min_width {
            w = c.min_width;
            h = w / ratio;
        }
        if h < c.min_height {
            h = c.min_height;
            w = h * ratio;
        }
    }
    c.constrain(w, h)
}
pub fn fitted(q: FittedSize) -> Result<Size, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid fitted box constraints");
    }
    let inner = if q.scale_down {
        Bounds {
            min_width: 0.0,
            min_height: 0.0,
            ..q.bounds
        }
    } else {
        q.bounds
    };
    let size = preserve(inner, q.child);
    Ok(q.bounds.constrain(size.width, size.height))
}
pub fn icon(q: IconBox) -> Result<IconGeometry, BackendError> {
    if !q.bounds.valid(true) || !q.preferred.valid(false) {
        return Err("invalid glyph constraints");
    }
    let c = q.preferred.enforce(q.bounds);
    let size = c.constrain(0.0, 0.0);
    let offset = q.glyph.map_or_else(Offset::default, |g| Offset {
        x: (size.width - g.width) / 2.0,
        y: (size.height - g.height) / 2.0,
    });
    Ok(IconGeometry {
        size,
        measure: Bounds {
            min_width: 0.0,
            min_height: 0.0,
            ..c
        },
        offset,
    })
}
