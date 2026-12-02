// SPDX-License-Identifier: BSD-3-Clause
use std::{
    cell::{Cell, RefCell},
    ptr,
};

use block2::RcBlock;
use objc2::{
    define_class, ffi, msg_send,
    rc::{Retained, Weak},
    sel, DefinedClass, MainThreadOnly,
};
use objc2_core_foundation::CGRect;
use objc2_foundation::{NSRunLoop, NSRunLoopCommonModes, NSString};
use objc2_quartz_core::{CACurrentMediaTime, CADisplayLink};
use objc2_ui_kit::{
    UIAccessibilityIsReduceMotionEnabled, UIEdgeInsets, UIView, UIViewAutoresizing,
};
use tauri::{Runtime, Webview};

const FLEXIBLE_SIZE: UIViewAutoresizing =
    UIViewAutoresizing::FlexibleWidth.union(UIViewAutoresizing::FlexibleHeight);

pub(crate) fn initialize<R: Runtime>(webview: &Webview<R>) {
    if webview.label() != webview.window().label() {
        return;
    }
    if let Err(error) = webview.with_webview(|native| {
        // Tauri supplies its WKWebView on the UIKit thread.
        let Some(webview) = (unsafe { native.inner().cast::<UIView>().as_ref() }) else {
            return;
        };
        let Some(parent) = webview.superview() else {
            return;
        };
        let autoresizing = webview.autoresizingMask();
        if webview.frame() != parent.bounds() || !autoresizing.contains(FLEXIBLE_SIZE) {
            return;
        }
        let target = Geometry::of(&parent);
        let probe = UrivfViewportView::alloc(webview.mtm()).set_ivars(ViewportState {
            webview: Weak::new(webview),
            autoresizing,
            target: Cell::new(target),
            applied: Cell::new(target),
            motion: Cell::new(None),
            display: RefCell::new(None),
            overriding_insets: Cell::new(false),
        });
        let probe: Retained<UrivfViewportView> =
            unsafe { msg_send![super(probe), initWithFrame: target.bounds] };
        probe.setUserInteractionEnabled(false);
        probe.setAutoresizingMask(FLEXIBLE_SIZE);
        // Let UIKit animate the parent and leave WKWebView's viewport under our control.
        webview.setAutoresizingMask(UIViewAutoresizing::empty());
        parent.insertSubview_belowSubview(&probe, webview);
    }) {
        eprintln!("Urivf iOS viewport: {error}");
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Geometry {
    bounds: CGRect,
    insets: UIEdgeInsets,
}

impl Geometry {
    fn of(view: &UIView) -> Self {
        Self {
            bounds: view.bounds(),
            insets: view.safeAreaInsets(),
        }
    }

    fn at(self, bounds: CGRect, from: Self) -> Self {
        let dx = self.bounds.size.width - from.bounds.size.width;
        let dy = self.bounds.size.height - from.bounds.size.height;
        let distance_squared = dx * dx + dy * dy;
        let progress = if distance_squared > 0.0 {
            ((bounds.size.width - from.bounds.size.width) * dx
                + (bounds.size.height - from.bounds.size.height) * dy)
                / distance_squared
        } else {
            1.0
        }
        .clamp(0.0, 1.0);
        let lerp = |from, to| from + (to - from) * progress;
        Self {
            bounds,
            insets: UIEdgeInsets {
                top: lerp(from.insets.top, self.insets.top),
                right: lerp(from.insets.right, self.insets.right),
                bottom: lerp(from.insets.bottom, self.insets.bottom),
                left: lerp(from.insets.left, self.insets.left),
            },
        }
    }
}

#[derive(Clone, Copy)]
struct Motion {
    from: Geometry,
    deadline: f64,
    settled_pulses: u8,
}

struct ViewportState {
    webview: Weak<UIView>,
    autoresizing: UIViewAutoresizing,
    target: Cell<Geometry>,
    applied: Cell<Geometry>,
    motion: Cell<Option<Motion>>,
    display: RefCell<Option<Retained<CADisplayLink>>>,
    overriding_insets: Cell<bool>,
}

define_class!(
    #[unsafe(super(UIView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = ViewportState]
    struct UrivfViewportView;

    impl UrivfViewportView {
        #[unsafe(method(setFrame:))]
        fn set_frame(&self, frame: CGRect) {
            let _: () = unsafe { msg_send![super(self), setFrame: frame] };
            self.geometry_changed();
        }

        #[unsafe(method(layoutSubviews))]
        fn layout_subviews(&self) {
            let _: () = unsafe { msg_send![super(self), layoutSubviews] };
            self.geometry_changed();
        }

        #[unsafe(method(safeAreaInsetsDidChange))]
        fn safe_area_changed(&self) {
            let _: () = unsafe { msg_send![super(self), safeAreaInsetsDidChange] };
            self.geometry_changed();
        }

        #[unsafe(method(didMoveToWindow))]
        fn moved_to_window(&self) {
            let _: () = unsafe { msg_send![super(self), didMoveToWindow] };
            if self.window().is_some() {
                self.geometry_changed();
            } else {
                self.stop();
                if let Some(webview) = self.ivars().webview.load() {
                    self.clear_insets(&webview);
                }
            }
        }

        #[unsafe(method(willMoveToSuperview:))]
        fn moving_to_parent(&self, parent: Option<&UIView>) {
            if parent.is_none() {
                self.stop();
                if let Some(webview) = self.ivars().webview.load() {
                    self.clear_insets(&webview);
                    webview.setAutoresizingMask(self.ivars().autoresizing);
                }
            }
            let _: () = unsafe { msg_send![super(self), willMoveToSuperview: parent] };
        }

        #[unsafe(method(urivfUpdateViewport:))]
        fn tick(&self, _display: &CADisplayLink) {
            self.update();
        }
    }
);

impl UrivfViewportView {
    fn geometry_changed(&self) {
        let (Some(parent), Some(webview)) = (self.superview(), self.ivars().webview.load()) else {
            return;
        };
        if parent.window().is_none() || !belongs_to(&webview, &parent) {
            return;
        }
        let state = self.ivars();
        let target = Geometry::of(&parent);
        let previous = state.target.replace(target);
        if target.bounds == previous.bounds {
            if state.motion.get().is_none() {
                state.applied.set(target);
                set_frame(&webview, target.bounds);
            }
            return;
        }
        let rotates = (previous.bounds.size.width > previous.bounds.size.height)
            != (target.bounds.size.width > target.bounds.size.height);
        if UIAccessibilityIsReduceMotionEnabled() || (!rotates && state.motion.get().is_none()) {
            self.finish(&webview, target);
            return;
        }
        state.motion.set(Some(Motion {
            from: state.applied.get(),
            deadline: CACurrentMediaTime() + 1.0,
            settled_pulses: 0,
        }));
        // The first presentation sample can arrive after the layout callback.
        // Keep the previous insets in effect until that sample is available.
        self.apply(&webview, state.applied.get());
        if state.display.borrow().is_none() {
            let display = unsafe {
                CADisplayLink::displayLinkWithTarget_selector(self, sel!(urivfUpdateViewport:))
            };
            unsafe {
                display.addToRunLoop_forMode(&NSRunLoop::mainRunLoop(), NSRunLoopCommonModes)
            };
            state.display.replace(Some(display));
        }
    }

    fn update(&self) {
        let state = self.ivars();
        let (Some(mut motion), Some(parent), Some(webview)) =
            (state.motion.get(), self.superview(), state.webview.load())
        else {
            self.stop();
            return;
        };
        if parent.window().is_none() || !belongs_to(&webview, &parent) {
            self.stop();
            self.clear_insets(&webview);
            return;
        }
        let target = Geometry::of(&parent);
        let layer = parent.layer();
        let mut bounds =
            unsafe { layer.presentationLayer() }.map_or(target.bounds, |layer| layer.bounds());
        if bounds == target.bounds {
            motion.settled_pulses += 1;
        } else {
            motion.settled_pulses = 0;
        }
        if motion.settled_pulses >= 2
            || CACurrentMediaTime() >= motion.deadline
            || UIAccessibilityIsReduceMotionEnabled()
        {
            self.finish(&webview, target);
            return;
        }
        state.motion.set(Some(motion));
        if motion.settled_pulses == 0 {
            // WebKit's layout viewport uses CSS pixels. Quantize before resizing.
            bounds.size.width = bounds.size.width.round();
            bounds.size.height = bounds.size.height.round();
            if bounds.size.width > 0.0 && bounds.size.height > 0.0 {
                self.apply(&webview, target.at(bounds, motion.from));
            }
        }
    }

    fn apply(&self, webview: &UIView, geometry: Geometry) {
        let state = self.ivars();
        let previous = state.applied.replace(geometry);
        set_frame(webview, geometry.bounds);
        if !state.overriding_insets.replace(true) || previous.insets != geometry.insets {
            publish_insets(webview, Some(geometry.insets));
        }
    }

    fn finish(&self, webview: &UIView, target: Geometry) {
        self.stop();
        self.ivars().target.set(target);
        self.ivars().applied.set(target);
        set_frame(webview, target.bounds);
        self.clear_insets(webview);
    }

    fn clear_insets(&self, webview: &UIView) {
        if self.ivars().overriding_insets.replace(false) {
            publish_insets(webview, None);
        }
    }

    fn stop(&self) {
        self.ivars().motion.set(None);
        if let Some(display) = self.ivars().display.take() {
            display.invalidate();
        }
    }
}

fn belongs_to(webview: &UIView, parent: &UIView) -> bool {
    webview
        .superview()
        .is_some_and(|owner| ptr::eq(&*owner, parent))
}

fn set_frame(webview: &UIView, frame: CGRect) {
    if webview.frame() != frame {
        let resize = RcBlock::new(|| webview.setFrame(frame));
        UIView::performWithoutAnimation(&resize, webview.mtm());
    }
}

fn publish_insets(webview: &UIView, insets: Option<UIEdgeInsets>) {
    let arguments = match insets {
        Some(UIEdgeInsets {
            top,
            right,
            bottom,
            left,
        }) => {
            format!("[{top:.2},{right:.2},{bottom:.2},{left:.2}]")
        }
        None => "null".into(),
    };
    let update = include_str!("ios_viewport.js")
        .trim_end()
        .trim_end_matches(';');
    let script = NSString::from_str(&format!("{update}({arguments});"));
    // This UIView is Tauri's WKWebView. No completion block is needed for the CSS update.
    let _: () =
        unsafe { msg_send![webview, evaluateJavaScript: &*script, completionHandler: ffi::nil] };
}
