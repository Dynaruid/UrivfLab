// SPDX-License-Identifier: BSD-3-Clause
use std::{ops::Range, sync::Arc};
use urivf_engine_contracts::{
    document::*,
    paragraph::{
        Hit, Identity, ParagraphSource, QueryContext, QueryError, ShapedParagraph, TextBox,
    },
    trackpad::*,
};

fn owner() -> Owner {
    Owner {
        id: "edit".into(),
        generation: 1,
    }
}
fn selection(anchor: usize, focus: usize) -> Selection {
    Selection { anchor, focus }
}

#[test]
fn document_publishes_only_complete_utf16_edits() {
    let doc = TextDocument::new(owner(), Value::default(), 16).unwrap();
    let text: Vec<_> = "한e\u{301}🙂".encode_utf16().collect();
    let mut edit = doc.begin_edit().unwrap();
    edit.draft.text = text.clone();
    edit.draft.selection = selection(5, 1);
    edit.draft.composing = Some(0..1);
    assert_eq!(doc.replace(0, None, selection(0, 0)), Err(EditError::Busy));
    assert_eq!(doc.snapshot().unwrap().1, Value::default());
    assert!(edit.commit().unwrap());
    assert_eq!(
        doc.replace(1, Some(vec![]), selection(0, 0)),
        Err(EditError::Composing)
    );
    assert_eq!(
        doc.replace(1, None, selection(4, 5)),
        Err(EditError::Position)
    );
    assert_eq!(doc.replace(0, None, selection(1, 1)), Err(EditError::Stale));
    let mut invalid = doc.begin_edit().unwrap();
    invalid.draft.text = vec![0xd800];
    assert_eq!(invalid.commit(), Err(EditError::Text));
    let mut cancel = doc.begin_edit().unwrap();
    cancel.draft.composing = None;
    cancel.commit().unwrap();
    assert_eq!(doc.snapshot().unwrap().0, 2);
    let delayed = doc.begin_edit().unwrap();
    doc.close();
    assert_eq!(delayed.commit(), Err(EditError::Closed));
    doc.close();
}

#[test]
fn geometry_requires_committed_epoch_revision_and_matching_documents() {
    let doc = TextDocument::new(
        owner(),
        Value {
            text: vec![65, 66],
            ..Value::default()
        },
        8,
    )
    .unwrap();
    let box1 = Rect {
        x: 0.,
        y: 0.,
        width: 3.,
        height: 10.,
    };
    let box2 = Rect { x: 3., ..box1 };
    let frame = Geometry {
        owner: owner(),
        viewport: 1,
        epoch: 3,
        surface: 0,
        bounds: box1,
        clip: box1,
        caret: box2,
        baseline: [0.; 2],
    };
    let publish = |g: Geometry| doc.publish_geometry(g, &[65, 66], Selection::default(), 0);
    assert!(publish(frame.clone()).unwrap());
    assert!(doc
        .character_bounds(1, 3, 0, 0..2, vec![box1, box2])
        .unwrap());
    assert!(publish(frame.clone()).unwrap());
    assert_eq!(
        doc.text_bounds(0..2).unwrap(),
        Some(Rect { width: 6., ..box1 })
    );
    assert_eq!(doc.text_bounds(0..0).unwrap(), Some(box2));
    assert!(doc.caret_bounds(1, 3, 0, 1, box1).unwrap());
    assert_eq!(doc.text_bounds(1..1).unwrap(), Some(box1));
    assert!(!publish(Geometry {
        epoch: 2,
        ..frame.clone()
    })
    .unwrap());
    assert!(!publish(Geometry {
        caret: box1,
        ..frame.clone()
    })
    .unwrap());
    let edit = doc.begin_edit().unwrap();
    assert_eq!(doc.text_bounds(0..1).unwrap(), None);
    drop(edit);
    assert_eq!(doc.text_bounds(0..1).unwrap(), Some(box1));
    doc.replace(0, None, selection(1, 1)).unwrap();
    assert_eq!(doc.text_bounds(0..1).unwrap(), None);
    assert!(!doc.caret_bounds(1, 3, 0, 1, box1).unwrap());
    assert!(!doc
        .publish_geometry(frame.clone(), &[65, 66], selection(1, 1), 1)
        .unwrap());
    doc.update_core(vec![65, 66], selection(1, 1)).unwrap();
    assert!(doc
        .publish_geometry(
            Geometry { epoch: 4, ..frame },
            &[65, 66],
            selection(1, 1),
            1
        )
        .unwrap());
}

struct Stub;
impl ShapedParagraph for Stub {
    fn layout(&mut self, _: f32) {}
    fn boxes(&mut self, _: Range<usize>) -> Vec<TextBox> {
        vec![]
    }
    fn hit(&mut self, _: f32, _: f32) -> Hit {
        Hit {
            position: usize::MAX,
            ..Hit::default()
        }
    }
}

#[test]
fn paragraph_rejects_foreign_busy_retired_and_relaid_tickets() {
    let context = Arc::new(QueryContext::default());
    let id = Identity {
        owner: "owner".into(),
        owner_generation: 1,
        resource: "paragraph".into(),
        resource_generation: 2,
        text: "한🙂".into(),
        units: 3,
    };
    let source = ParagraphSource::new(&context, Stub, Some(id.text.clone()), 4096).unwrap();
    assert_eq!(source.bind(id.clone()), Err(QueryError::Unavailable));
    source.layout(32.);
    let ticket = source.bind(id.clone()).unwrap();
    assert_eq!(source.bind(id.clone()).unwrap(), ticket);
    let foreign = Identity {
        owner_generation: 2,
        ..id.clone()
    };
    assert_eq!(source.bind(foreign.clone()), Err(QueryError::Identity));
    assert_eq!(
        context.ranges(ticket, &foreign, &[]),
        Err(QueryError::Unavailable)
    );
    assert_eq!(
        QueryContext::<Stub>::default().hit(ticket, &id, 0., 0.),
        Err(QueryError::Unavailable)
    );
    assert_eq!(
        context.hit(ticket, &id, 0., 0.),
        Err(QueryError::InvalidHit)
    );
    assert_eq!(
        context.hit(ticket, &id, f32::NAN, 0.),
        Err(QueryError::Point)
    );
    assert_eq!(context.ranges(ticket, &id, &[0..4]), Err(QueryError::Range));
    assert_eq!(
        context.ranges(ticket, &id, &vec![0..0; 4098]),
        Err(QueryError::Budget)
    );
    source.with_paragraph(|_| {
        assert_eq!(
            context.ranges(ticket, &id, &[]),
            Err(QueryError::Unavailable)
        )
    });
    source.layout(10.);
    assert_eq!(
        context.ranges(ticket, &id, &[]),
        Err(QueryError::Unavailable)
    );
    assert_eq!(source.bind(id.clone()), Err(QueryError::Unavailable));
    let next = ParagraphSource::new(&context, Stub, Some(id.text.clone()), 65536).unwrap();
    next.layout(10.);
    let fresh = next.bind(id.clone()).unwrap();
    assert_ne!(fresh, ticket);
    drop(next);
    assert_eq!(
        context.ranges(fresh, &id, &[]),
        Err(QueryError::Unavailable)
    );
}

#[test]
fn contact_inertia_recontact_and_reset_suppress_duplicate_motion() {
    let mut track = Trackpad::default();
    let origin = Some(Origin {
        x: 8.,
        y: 5.,
        scale: 2.,
        generation: 3,
    });
    let raw = Transform {
        scale: 1.,
        ..Transform::default()
    };
    track.interaction(true);
    assert!(track.needs_poll() && !track.owns_wheel());
    let start = track.status(Status::Running, Status::Ready, origin, raw);
    assert_eq!(start[0].gesture, Gesture::Start);
    assert!(track.owns_wheel());
    assert_eq!(
        track.content(Transform { x: 0.5, ..raw }).unwrap().gesture,
        Gesture::Update {
            pan: [0.25, 0.],
            delta: [0.25, 0.],
            scale: 1.
        }
    );
    assert_eq!(
        track.status(Status::Inertia, Status::Running, None, raw)[0].gesture,
        Gesture::End
    );
    assert!(track.content(Transform { x: 1., ..raw }).is_none());
    let events = track.status(Status::Running, Status::Inertia, origin, raw);
    assert_eq!(
        [events[0].gesture, events[1].gesture],
        [Gesture::InertiaCancel, Gesture::Start]
    );
    assert_eq!(track.cancel()[0].gesture, Gesture::Cancel);
    assert!(!track.owns_wheel());
    assert!(track
        .status(Status::Running, Status::Ready, origin, raw)
        .is_empty());
    track.updated(track.reset_serial() - 1, Status::Ready);
    assert!(track.resetting());
    track.updated(track.reset_serial(), Status::Ready);
    assert!(!track.needs_poll());
}
