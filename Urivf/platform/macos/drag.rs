// SPDX-License-Identifier: BSD-3-Clause
use crate::macos::{native_window, on_main};
use block2::RcBlock;
use urivf_platform_core::BackendError;
use objc2::{
    define_class, msg_send,
    rc::Retained,
    runtime::{AnyObject, ProtocolObject},
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message,
};
use objc2_app_kit::{
    NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession, NSDraggingSource,
    NSEvent, NSEventMask, NSEventType, NSImage, NSPasteboardItem, NSPasteboardTypeString,
    NSPasteboardTypeURL,
};
use objc2_foundation::{NSArray, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString};
use std::{
    cell::{Cell, RefCell},
    ptr::NonNull,
};
use tauri::{AppHandle, Manager, RunEvent, Runtime, Url, Webview};

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Cell<bool>]
    struct UrivfDragSource;

    unsafe impl NSObjectProtocol for UrivfDragSource {}

    unsafe impl NSDraggingSource for UrivfDragSource {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operation(&self, _: &NSDraggingSession, _: NSDraggingContext) -> NSDragOperation {
            NSDragOperation::Copy
        }

        #[unsafe(method(draggingSession:endedAtPoint:operation:))]
        fn ended(&self, _: &NSDraggingSession, _: NSPoint, _: NSDragOperation) {
            self.ivars().set(false);
        }
    }
);

struct MouseGesture {
    down: Retained<NSEvent>,
    dragged: bool,
}

struct DragState {
    monitor: Retained<AnyObject>,
    source: Retained<UrivfDragSource>,
    gesture: Option<MouseGesture>,
}

thread_local! {
    static DRAG: RefCell<Option<DragState>> = const { RefCell::new(None) };
}

pub(crate) fn on_event<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    match event {
        RunEvent::Ready
            if app
                .state::<crate::Backend>()
                .windows
                .iter()
                .any(|window| window.device_services.contains(&"osDrag")) =>
        {
            install();
        }
        RunEvent::Exit => {
            if let Some(state) = DRAG.take() {
                // The monitor belongs to this AppKit event loop.
                unsafe { NSEvent::removeMonitor(&state.monitor) };
            }
        }
        _ => {}
    }
}

fn install() {
    let Some(main_thread) = MainThreadMarker::new() else {
        return;
    };
    let source = UrivfDragSource::alloc(main_thread).set_ivars(Cell::new(false));
    let source: Retained<UrivfDragSource> = unsafe { msg_send![super(source), init] };
    // WKWebView sends the command asynchronously. Retain the original AppKit
    // mouse-down so the drag can start with the event that began this gesture.
    let listener = RcBlock::new(|pointer: NonNull<NSEvent>| {
        let event = unsafe { pointer.as_ref() };
        DRAG.with_borrow_mut(|state| {
            let Some(state) = state.as_mut() else { return };
            match event.r#type() {
                NSEventType::LeftMouseDown => {
                    state.gesture = Some(MouseGesture {
                        down: event.retain(),
                        dragged: false,
                    });
                }
                NSEventType::LeftMouseDragged => {
                    if let Some(gesture) = &mut state.gesture {
                        gesture.dragged = gesture.down.windowNumber() == event.windowNumber();
                    }
                }
                NSEventType::LeftMouseUp => state.gesture = None,
                _ => {}
            }
        });
        pointer.as_ptr()
    });
    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(
            NSEventMask::LeftMouseDown | NSEventMask::LeftMouseDragged | NSEventMask::LeftMouseUp,
            &listener,
        )
    };
    if let Some(monitor) = monitor {
        DRAG.replace(Some(DragState {
            monitor,
            source,
            gesture: None,
        }));
    }
}

fn unavailable() -> BackendError {
    BackendError::new("unavailable", "The AppKit drag gesture is no longer active")
}

fn external_url(input: &str) -> Result<Url, BackendError> {
    Url::parse(input)
        .ok()
        .filter(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.username().is_empty()
                && url.password().is_none()
        })
        .ok_or_else(|| {
            BackendError::new(
                "invalid-arguments",
                "An HTTP(S) URL without credentials is required",
            )
        })
}

pub(super) async fn start<R: Runtime>(
    webview: Webview<R>,
    text: Option<String>,
    uris: Vec<String>,
) -> Result<(), BackendError> {
    let uris = uris
        .iter()
        .map(|uri| external_url(uri))
        .collect::<Result<Vec<_>, _>>()?;
    if uris.is_empty() {
        return Err(BackendError::new(
            "invalid-arguments",
            "The drag requires a URL",
        ));
    }
    on_main(webview.app_handle().clone(), move || {
        let window = webview.window();
        if window.label() != webview.label()
            || !crate::allowed(&webview.state::<crate::Backend>(), &webview)?
                .device_services.contains(&"osDrag")
        {
            return Err(BackendError::new("permission-denied", "OS dragging is disabled for this WebView"));
        }
        let window = native_window(&window)?;
        if !window.isKeyWindow() || window.attachedSheet().is_some()
            || NSEvent::pressedMouseButtons() & 1 == 0
        {
            return Err(unavailable());
        }
        let view = window.contentView().ok_or_else(unavailable)?;
        let (event, source) = DRAG.with_borrow_mut(|state| {
            let state = state.as_mut().ok_or_else(unavailable)?;
            if state.source.ivars().get() {
                return Err(BackendError::new("busy", "An AppKit drag is already active"));
            }
            let gesture = state.gesture.take().filter(|gesture| {
                gesture.dragged && gesture.down.windowNumber() == window.windowNumber()
            }).ok_or_else(unavailable)?;
            Ok((gesture.down, state.source.clone()))
        })?;
        let origin = view.convertPoint_fromView(event.locationInWindow(), None);
        let frame = NSRect::new(origin, NSSize::new(1.0, 1.0));
        let image = NSImage::initWithSize(NSImage::alloc(), frame.size);
        let text = text.as_deref().map(NSString::from_str);
        let mut items = Vec::with_capacity(uris.len());
        for (index, uri) in uris.iter().enumerate() {
            let pasteboard = NSPasteboardItem::new();
            // SAFETY: These constants are AppKit's immutable pasteboard types.
            unsafe {
                if !pasteboard.setString_forType(&NSString::from_str(uri.as_str()), NSPasteboardTypeURL)
                    || (index == 0 && text.as_ref().is_some_and(|text| {
                        !pasteboard.setString_forType(text, NSPasteboardTypeString)
                    }))
                {
                    return Err(BackendError::new("platform-error", "AppKit could not prepare the drag items"));
                }
            }
            let item = NSDraggingItem::initWithPasteboardWriter(
                NSDraggingItem::alloc(),
                ProtocolObject::from_ref(&*pasteboard),
            );
            // AppKit accepts NSImage as the drag item's contents.
            unsafe { item.setDraggingFrame_contents(frame, Some(&image)) };
            items.push(item);
        }
        let items = NSArray::from_retained_slice(&items);
        let drag_source: &ProtocolObject<dyn NSDraggingSource> = ProtocolObject::from_ref(&*source);
        source.ivars().set(true);
        // The generated method assumes a non-null result. AppKit allows nil on failure.
        let session: Option<Retained<NSDraggingSession>> = unsafe {
            msg_send![&*view, beginDraggingSessionWithItems: &*items, event: &*event, source: drag_source]
        };
        if session.is_none() {
            source.ivars().set(false);
            return Err(unavailable());
        }
        Ok(())
    }).await
}
