// SPDX-License-Identifier: BSD-3-Clause
#![cfg(all(windows, feature = "native-paragraph"))]
use skia_safe::textlayout::{
    FontCollection, ParagraphBuilder, ParagraphStyle, RectHeightStyle, RectWidthStyle,
    TextDirection, TextStyle,
};
use std::{path::PathBuf, sync::Arc};
use urivf_engine_contracts::{paragraph::*, skia_paragraph::observe};
#[path = "native_paragraph/fonts.rs"]
mod fonts;

#[test]
fn pinned_directwrite_icu_and_paragraph_queries() {
    let path = PathBuf::from(
        std::env::var_os("URIVF_ENGINE_TEST_ICU").expect("run check-native.py paragraph"),
    );
    assert!(fonts::initialize(&path.with_extension("missing")).is_err());
    fonts::initialize(&path).unwrap();
    fonts::initialize(&path).unwrap();
    assert!(fonts::initialize(&path.with_extension("other")).is_err());
    assert_eq!(skia_safe::graphics::font_cache_limit(), 4 * 1024 * 1024);
    assert_eq!(skia_safe::graphics::typeface_cache_count_limit(), 16);
    let mut fonts = FontCollection::new();
    fonts.set_default_font_manager(fonts::manager().unwrap(), Some("Segoe UI"));
    let context = Arc::new(QueryContext::default());
    for (text, family, rtl) in [
        ("", "Segoe UI", false),
        ("한글 한글", "Malgun Gothic", false),
        ("שלום עולם", "Segoe UI", true),
        ("🙂e\u{301}🙂", "Segoe UI Emoji", false),
    ] {
        let mut style = ParagraphStyle::new();
        style.set_text_direction(if rtl {
            TextDirection::RTL
        } else {
            TextDirection::LTR
        });
        let mut run = TextStyle::new();
        run.set_font_families(&[family]);
        run.set_font_size(18.);
        let mut builder = ParagraphBuilder::new(&style, fonts.clone());
        builder.push_style(&run).add_text(text);
        let units = text.encode_utf16().count();
        let id = Identity {
            owner: "test".into(),
            owner_generation: 1,
            resource: "p".into(),
            resource_generation: 1,
            text: text.into(),
            units,
        };
        for width in [240., 32.] {
            let mut reference = builder.build();
            reference.layout(width);
            let source = observe(&context, &mut builder, 4096).unwrap();
            source.layout(width);
            let ticket = source.bind(id.clone()).unwrap();
            let boxes = context.ranges(ticket, &id, &[0..units]).unwrap();
            let native = reference.get_rects_for_range(
                0..units,
                RectHeightStyle::Tight,
                RectWidthStyle::Tight,
            );
            assert_eq!(boxes[0].len(), native.len());
            if !text.is_empty() {
                assert!(!native.is_empty());
            }
            for (actual, b) in boxes[0].iter().zip(native) {
                assert_eq!(
                    (
                        actual.left,
                        actual.top,
                        actual.right,
                        actual.bottom,
                        actual.rtl
                    ),
                    (
                        b.rect.left,
                        b.rect.top,
                        b.rect.right,
                        b.rect.bottom,
                        b.direct == TextDirection::RTL
                    )
                );
                assert_eq!(actual.rtl, rtl);
            }
            let hit = context.hit(ticket, &id, 5., 5.).unwrap();
            if text.is_empty() {
                assert_eq!(hit, Hit::default());
            } else {
                assert_eq!(
                    hit.position,
                    reference
                        .get_glyph_position_at_coordinate((5., 5.))
                        .position as usize
                );
                let glyph = reference.get_closest_utf16_glyph_info_at((5., 5.)).unwrap();
                assert_eq!(hit.glyph.unwrap().0, glyph.grapheme_cluster_text_range);
            }
            source.layout(width + 1.);
            assert_eq!(
                context.hit(ticket, &id, 5., 5.),
                Err(QueryError::Unavailable)
            );
        }
    }
}
