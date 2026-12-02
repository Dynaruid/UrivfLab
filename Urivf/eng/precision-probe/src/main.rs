// SPDX-License-Identifier: BSD-3-Clause
mod input_trace;
mod win32_input;

use std::{cell::Cell, rc::Rc};
use urivf_engine_contracts::trackpad::{Gesture, Origin};
use win32_input::PrecisionTrackpad;
use windows::{
    core::{w, Error, Result},
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::Gdi::{GetSysColorBrush, ScreenToClient, COLOR_WINDOW},
        System::{
            Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
            LibraryLoader::GetModuleHandleW,
        },
        UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
    },
};

unsafe extern "system" fn window_proc(h: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if msg == WM_DESTROY {
        unsafe {
            PostQuitMessage(0);
        }
        return LRESULT(0);
    }
    unsafe { DefWindowProcW(h, msg, w, l) }
}

fn main() -> Result<()> {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
    }
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe {
                CoUninitialize();
            }
        }
    }
    let _apartment = Apartment;
    let instance = unsafe { GetModuleHandleW(None)? }.into();
    let class = w!("UrivfPrecisionInputProbe");
    let hwnd = unsafe {
        if RegisterClassW(&WNDCLASSW {
            hInstance: instance,
            lpszClassName: class,
            lpfnWndProc: Some(window_proc),
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            hbrBackground: GetSysColorBrush(COLOR_WINDOW),
            ..Default::default()
        }) == 0
        {
            return Err(Error::from_thread());
        }
        CreateWindowExW(Default::default(),class,w!("Urivf 트랙패드 검사 — 창 안에서 두 손가락으로 천천히 팬하고 손을 뗀 뒤 재접촉 — 종료는 창 닫기"),
            WS_OVERLAPPEDWINDOW|WS_VISIBLE,CW_USEDEFAULT,CW_USEDEFAULT,780,480,None,None,Some(instance),None)?
    };
    let counts = Rc::new(Cell::new([0u64; 5]));
    let recorded = counts.clone();
    let pad = PrecisionTrackpad::attach(
        hwnd,
        move |mut p| {
            let mut rect = RECT::default();
            unsafe {
                GetClientRect(hwnd, &mut rect).ok()?;
                ScreenToClient(hwnd, &mut p).ok().ok()?;
            }
            let scale = unsafe { GetDpiForWindow(hwnd) } as f64 / 96.;
            (p.x >= 0 && p.y >= 0 && p.x < rect.right && p.y < rect.bottom && scale > 0.).then_some(
                Origin {
                    x: p.x as f64 / scale,
                    y: p.y as f64 / scale,
                    scale,
                    generation: 1,
                },
            )
        },
        move |input| {
            let mut seen = recorded.get();
            let i = match input.event.gesture {
                Gesture::Start => 0,
                Gesture::Update { .. } => 1,
                Gesture::End => 2,
                Gesture::Cancel => 3,
                Gesture::InertiaCancel => 4,
            };
            seen[i] += 1;
            recorded.set(seen);
            if i != 1 || seen[i] <= 5 {
                println!("{:.2} {:?}", input.milliseconds, input.event.gesture);
            }
        },
    )?;
    let (mut suppressed, mut fallback) = (0, 0);
    let mut msg = MSG::default();
    loop {
        let result = unsafe { GetMessageW(&mut msg, None, 0, 0) }.0;
        if result == -1 {
            return Err(Error::from_thread());
        }
        if result == 0 {
            break;
        }
        if matches!(msg.message, WM_MOUSEWHEEL | WM_MOUSEHWHEEL) {
            if pad.owns_wheel() {
                suppressed += 1;
                continue;
            }
            fallback += 1;
        }
        unsafe {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    let [starts, updates, ends, cancels, inertia_cancels] = counts.get();
    println!("starts={starts} updates={updates} ends={ends} cancels={cancels} inertia_cancels={inertia_cancels} wheels_suppressed={suppressed} wheels_forwarded={fallback}");
    Ok(())
}
