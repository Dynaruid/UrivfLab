// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2026 Urivf contributors.
use crate::paragraph::{Hit, ParagraphSource, QueryContext, QueryError, ShapedParagraph, TextBox};
use skia_safe::textlayout::{
    Affinity, Paragraph, ParagraphBuilder, RectHeightStyle, RectWidthStyle, TextDirection,
};
use std::ops::Range;
use std::sync::Arc;

pub fn observe(
    context: &Arc<QueryContext<Paragraph>>,
    builder: &mut ParagraphBuilder,
    maximum: usize,
) -> Result<ParagraphSource<Paragraph>, QueryError> {
    let body = builder.get_text().to_owned();
    ParagraphSource::new(context, builder.build(), Some(body), maximum)
}

fn bounds(rect: skia_safe::Rect, direction: TextDirection) -> TextBox {
    TextBox {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        rtl: direction == TextDirection::RTL,
    }
}

impl ShapedParagraph for Paragraph {
    fn layout(&mut self, width: f32) {
        Paragraph::layout(self, width);
    }
    fn boxes(&mut self, span: Range<usize>) -> Vec<TextBox> {
        self.get_rects_for_range(span, RectHeightStyle::Tight, RectWidthStyle::Tight)
            .into_iter()
            .map(|b| bounds(b.rect, b.direct))
            .collect()
    }
    fn hit(&mut self, x: f32, y: f32) -> Hit {
        let position = self.get_glyph_position_at_coordinate((x, y));
        let glyph = self.get_closest_utf16_glyph_info_at((x, y)).map(|g| {
            (
                g.grapheme_cluster_text_range,
                bounds(g.grapheme_layout_bounds, g.text_direction),
            )
        });
        Hit {
            position: position.position as usize,
            upstream: position.affinity == Affinity::Upstream,
            glyph,
        }
    }
}
