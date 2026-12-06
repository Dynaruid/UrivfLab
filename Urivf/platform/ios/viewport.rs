// SPDX-License-Identifier: BSD-3-Clause
use std::{cell::RefCell, ptr::NonNull};

use block2::RcBlock;
use objc2::{
    define_class, ffi, msg_send,
    rc::{Retained, Weak},
    runtime::ProtocolObject,
    DefinedClass, MainThreadOnly,
};
use objc2_core_foundation::CGSize;
use objc2_foundation::ns_string;
use objc2_ui_kit::{
    NSObjectUIAccessibility, UIAccessibilityIsReduceMotionEnabled, UIColor, UIView,
    UIViewAutoresizing, UIViewController, UIViewControllerTransitionCoordinator,
    UIViewControllerTransitionCoordinatorContext,
};
use tauri::{Runtime, Webview};

const FLEXIBLE_SIZE: UIViewAutoresizing =
    UIViewAutoresizing::FlexibleWidth.union(UIViewAutoresizing::FlexibleHeight);

pub(crate) fn initialize<R: Runtime>(webview: &Webview<R>) {
    if webview.label() != webview.window().label() {
        return;
    }
    if let Err(error) = webview.with_webview(|native| {
        // Tauri owns both objects and calls us on the UIKit thread.
        let (Some(webview), Some(parent)) = (unsafe {
            (
                native.inner().cast::<UIView>().as_ref(),
                native.view_controller().cast::<UIViewController>().as_ref(),
            )
        }) else {
            return;
        };
        let Some(container) = webview.superview() else {
            return;
        };
        if webview.frame() != container.bounds()
            || !webview.autoresizingMask().contains(FLEXIBLE_SIZE)
        {
            return;
        }
        let controller = UrivfRotationController::alloc(webview.mtm()).set_ivars(RotationState {
            webview: Weak::new(webview),
            outgoing: RefCell::default(),
        });
        let controller: Retained<UrivfRotationController> =
            unsafe { msg_send![super(controller), init] };
        let overlay = UIView::initWithFrame(UIView::alloc(webview.mtm()), container.bounds());
        overlay.setAutoresizingMask(FLEXIBLE_SIZE);
        overlay.setUserInteractionEnabled(false);
        overlay.setAccessibilityElementsHidden(true, webview.mtm());
        overlay.setClipsToBounds(true);
        controller.setView(Some(&overlay));
        parent.addChildViewController(&controller);
        container.insertSubview_aboveSubview(&overlay, webview);
        controller.didMoveToParentViewController(Some(parent));
    }) {
        eprintln!("Urivf iOS viewport: {error}");
    }
}

struct RotationState {
    webview: Weak<UIView>,
    outgoing: RefCell<Weak<UIView>>,
}

type Coordinator = ProtocolObject<dyn UIViewControllerTransitionCoordinator>;
type Context = NonNull<ProtocolObject<dyn UIViewControllerTransitionCoordinatorContext>>;

define_class!(
    #[unsafe(super(UIViewController))]
    #[thread_kind = MainThreadOnly]
    #[ivars = RotationState]
    struct UrivfRotationController;

    impl UrivfRotationController {
        #[unsafe(method(viewWillTransitionToSize:withTransitionCoordinator:))]
        fn will_transition(&self, size: CGSize, coordinator: &Coordinator) {
            let _: () = unsafe { msg_send![super(self), viewWillTransitionToSize: size, withTransitionCoordinator: coordinator] };
            self.animate_rotation(size, coordinator);
        }

        #[unsafe(method(viewSafeAreaInsetsDidChange))]
        fn safe_area_changed(&self) {
            let _: () = unsafe { msg_send![super(self), viewSafeAreaInsetsDidChange] };
            if let Some(webview) = self.ivars().webview.load() {
                let script = ns_string!("window.dispatchEvent(new Event('urivf:viewport-insets'))");
                let _: () = unsafe { msg_send![&*webview, evaluateJavaScript: script, completionHandler: ffi::nil] };
            }
        }
    }
);

impl UrivfRotationController {
    fn animate_rotation(&self, size: CGSize, coordinator: &Coordinator) {
        if let Some(previous) = self.ivars().outgoing.take().load() {
            previous.removeFromSuperview();
        }
        let (Some(webview), Some(overlay)) = (self.ivars().webview.load(), self.view()) else {
            return;
        };
        // The child controller can receive an identity targetTransform while UIKit rotates
        // its ancestor. Use the visible bounds and the destination from the size transition.
        let layer = webview.layer();
        let bounds = unsafe { layer.presentationLayer() }.map_or(webview.bounds(), |l| l.bounds());
        let was_landscape = bounds.size.width > bounds.size.height;
        if !coordinator.isAnimated()
            || UIAccessibilityIsReduceMotionEnabled()
            || was_landscape == (size.width > size.height)
            || bounds.size.width == size.width
            || bounds.size.height == size.height
            || webview.window().is_none()
            || webview.superview() != overlay.superview()
        {
            return;
        }

        // UIKit animates WKWebView's autoresizing mask. Its canvas can build the destination
        // layout once while this snapshot covers the old frame during the system transition.
        let Some(snapshot) = webview.snapshotViewAfterScreenUpdates(false) else {
            return;
        };
        let outgoing = UIView::initWithFrame(UIView::alloc(self.mtm()), overlay.bounds());
        outgoing.setAutoresizingMask(FLEXIBLE_SIZE);
        let background: Option<Retained<UIColor>> =
            unsafe { msg_send![&*webview, underPageBackgroundColor] };
        outgoing.setBackgroundColor(background.as_deref());
        // Keep the outgoing text at its original point size, including on an interrupted turn.
        snapshot.setFrame(bounds);
        snapshot.setAutoresizingMask(
            UIViewAutoresizing::FlexibleLeftMargin
                | UIViewAutoresizing::FlexibleRightMargin
                | UIViewAutoresizing::FlexibleBottomMargin,
        );
        outgoing.addSubview(&snapshot);
        overlay.addSubview(&outgoing);
        self.ivars().outgoing.replace(Weak::new(&outgoing));

        let fade = RcBlock::new({
            let outgoing = outgoing.clone();
            move |_: Context| outgoing.setAlpha(0.0)
        });
        // An interrupted transition's completion must remove only its own snapshot.
        let remove = RcBlock::new({
            let outgoing = outgoing.clone();
            move |_: Context| outgoing.removeFromSuperview()
        });
        if !coordinator.animateAlongsideTransitionInView_animation_completion(
            Some(&overlay),
            Some(&fade),
            Some(&remove),
        ) {
            outgoing.removeFromSuperview();
        }
    }
}
