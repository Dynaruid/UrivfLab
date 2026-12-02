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

#[cfg(windows)]
pub mod fonts {
    use sha2::{Digest, Sha256};
    use std::{
        fs::File,
        io::{self, Read},
        path::{Path, PathBuf},
        sync::Mutex,
    };

    // C_SetICU consumes an aligned pointer without a length and retains it globally.
    const ICU_BYTES: usize = 10468208;
    const ICU_SHA256: &str = "9ae98c06cbb0ea43c5cd6b5725310c008c65e46072421a1118cb88e1de9a8b92";
    static LOADED: Mutex<Option<(PathBuf, Box<[u128]>)>> = Mutex::new(None);

    pub fn initialize(path: &Path) -> io::Result<()> {
        let mut loaded = LOADED.lock().unwrap();
        if let Some((previous, _)) = loaded.as_ref() {
            return if previous.as_os_str() == path.as_os_str() {
                Ok(())
            } else {
                Err(io::Error::other("different ICU payload already loaded"))
            };
        }
        let mut file = File::open(path)?;
        if file.metadata()?.len() != ICU_BYTES as u64 {
            return Err(io::Error::other("unexpected ICU payload size"));
        }
        let mut words = vec![0u128; ICU_BYTES.div_ceil(16)].into_boxed_slice();
        // The allocation covers ICU_BYTES initialized bytes. u128 accepts all bit patterns.
        let bytes =
            unsafe { std::slice::from_raw_parts_mut(words.as_mut_ptr().cast::<u8>(), ICU_BYTES) };
        file.read_exact(bytes)?;
        if format!("{:x}", Sha256::digest(&*bytes)) != ICU_SHA256 {
            return Err(io::Error::other("unexpected ICU payload digest"));
        }
        *loaded = Some((path.to_owned(), words));
        // Only the pinned ICU package reaches this call. Static storage retains the allocation.
        unsafe {
            skia_bindings::C_SetICU(loaded.as_ref().unwrap().1.as_ptr().cast());
        }
        skia_safe::graphics::set_font_cache_limit(4 * 1024 * 1024);
        skia_safe::graphics::set_typeface_cache_count_limit(16);
        Ok(())
    }

    pub fn manager() -> io::Result<skia_safe::FontMgr> {
        let manager = skia_safe::FontMgr::new();
        if manager.count_families() == 0 {
            return Err(io::Error::other(
                "DirectWrite system font manager unavailable",
            ));
        }
        Ok(manager)
    }
}
