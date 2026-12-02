// SPDX-License-Identifier: BSD-3-Clause
use super::{monotonic_milliseconds, PrecisionTrackpad};
use std::{cell::Cell, rc::Rc};
use windows::{
    core::w,
    Win32::{
        Foundation::{HWND, WPARAM},
        System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, SendMessageW, WM_CANCELMODE, WM_SIZE, WM_TIMER,
            WS_CHILD, WS_POPUP,
        },
    },
};

#[test]
fn viewport_attaches_polls_and_detaches_on_its_ui_thread() {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
    }
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    let _apartment = Apartment;
    struct Window(HWND);
    impl Drop for Window {
        fn drop(&mut self) {
            let _ = unsafe { DestroyWindow(self.0) };
        }
    }
    let root = Window(
        unsafe {
            CreateWindowExW(
                Default::default(),
                w!("STATIC"),
                w!("trackpad"),
                WS_POPUP,
                0,
                0,
                80,
                60,
                None,
                None,
                None,
                None,
            )
        }
        .unwrap(),
    );
    let counter = Rc::new(Cell::new(0));
    let start = monotonic_milliseconds().unwrap();
    for _ in 0..2 {
        let child = Window(
            unsafe {
                CreateWindowExW(
                    Default::default(),
                    w!("STATIC"),
                    w!(""),
                    WS_CHILD,
                    0,
                    0,
                    50,
                    40,
                    Some(root.0),
                    None,
                    None,
                    None,
                )
            }
            .unwrap(),
        );
        let calls = counter.clone();
        let pad = PrecisionTrackpad::attach(child.0, |_| None, move |_| calls.set(calls.get() + 1))
            .unwrap();
        assert!(!pad.owns_wheel());
        let ticks = pad.0.ticks.get();
        pad.0.arm().unwrap();
        unsafe {
            SendMessageW(child.0, WM_TIMER, Some(WPARAM(pad.0.id())), None);
            SendMessageW(child.0, WM_SIZE, Some(WPARAM(0)), None);
            SendMessageW(root.0, WM_CANCELMODE, None, None);
        }
        assert!(pad.0.ticks.get() > ticks);
        assert!(!pad.0.armed.get());
        drop(child);
        drop(pad);
    }
    assert_eq!(counter.get(), 0);
    assert!(monotonic_milliseconds().unwrap() >= start);
}
