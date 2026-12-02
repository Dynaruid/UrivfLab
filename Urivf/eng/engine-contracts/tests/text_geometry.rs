// SPDX-License-Identifier: BSD-3-Clause
use std::{cell::Cell, ops::Range, rc::Rc, sync::Arc};
use urivf_engine_contracts::{document::*, paragraph::*, text_geometry::*};

struct Paragraph;
impl ShapedParagraph for Paragraph {
    fn layout(&mut self, _: f32) {}
    fn boxes(&mut self, _: Range<usize>) -> Vec<TextBox> {
        vec![TextBox {
            left: 2.,
            right: 8.,
            top: 3.,
            bottom: 10.,
            rtl: true,
        }]
    }
    fn hit(&mut self, _: f32, _: f32) -> Hit {
        Hit {
            position: 1,
            upstream: false,
            glyph: Some((0..2, self.boxes(0..2)[0])),
        }
    }
}
struct View {
    revision: Cell<u64>,
    dpi: f64,
    move_during_query: bool,
}
impl ScreenMapping for View {
    fn revision(&self) -> Option<u64> {
        Some(self.revision.get())
    }
    fn screen_box(&self, b: Rect) -> Option<Rect> {
        if self.move_during_query {
            self.revision.set(self.revision.get() + 1);
        }
        Some(Rect {
            x: b.x * self.dpi,
            y: b.y * self.dpi,
            width: b.width * self.dpi,
            height: b.height * self.dpi,
        })
    }
    fn view_point(&self, p: [f64; 2]) -> Option<[f64; 2]> {
        Some([p[0] / self.dpi, p[1] / self.dpi])
    }
}
#[test]
fn uia_queries_use_committed_selection_clip_scale_and_layout() {
    let owner = Owner {
        id: "o".into(),
        generation: 1,
    };
    let body: Vec<_> = "🙂".encode_utf16().collect();
    let sel = Selection {
        anchor: 2,
        focus: 0,
    };
    let doc = Rc::new(
        TextDocument::new(
            owner.clone(),
            Value {
                text: body.clone(),
                selection: sel,
                ..Value::default()
            },
            16,
        )
        .unwrap(),
    );
    let geometry = Geometry {
        owner,
        epoch: 1,
        viewport: 1,
        surface: 2,
        bounds: Rect::default(),
        caret: Rect::default(),
        clip: Rect {
            x: 0.,
            y: 0.,
            width: 10.,
            height: 12.,
        },
        baseline: [0.; 2],
    };
    assert!(doc.publish_geometry(geometry, &body, sel, 0).unwrap());
    let ctx = Arc::new(QueryContext::default());
    let identity = Identity {
        owner: "o".into(),
        owner_generation: 1,
        resource: "p".into(),
        resource_generation: 0,
        text: "🙂".into(),
        units: 2,
    };
    let source = ParagraphSource::new(&ctx, Paragraph, Some(identity.text.clone()), 4096).unwrap();
    source.layout(100.);
    let frame = ParagraphFrame {
        ticket: source.bind(identity.clone()).unwrap(),
        identity,
        transform: [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 5., 2., 0., 1.,
        ],
        paint: [0., 0.],
        characters: vec![0, 2],
    };
    let g = TextGeometry::bind(doc.clone(), Arc::downgrade(&ctx), frame).unwrap();
    let mut map = View {
        revision: Cell::new(0),
        dpi: 2.,
        move_during_query: false,
    };
    assert_eq!(g.selection(), Some(sel));
    assert_eq!(
        g.rectangles(0..2, &map),
        Some(vec![Rect {
            x: 14.,
            y: 10.,
            width: 6.,
            height: 14.
        }])
    );
    assert_eq!(g.visible_ranges(&map).unwrap(), [0..2]);
    assert_eq!(g.hit([16., 12.], &map), Some(2));
    assert_eq!(g.hit([24., 12.], &map), Some(0));
    map.dpi = 1.5;
    assert_eq!(g.rectangles(0..2, &map).unwrap()[0].x, 10.5);
    map.move_during_query = true;
    assert!(g.rectangles(0..2, &map).is_none());
    source.layout(20.);
    assert!(g.selection().is_none());
    doc.close();
    assert!(g.hit([0., 0.], &map).is_none());
}
