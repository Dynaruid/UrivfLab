// SPDX-License-Identifier: BSD-3-Clause
use windows::Win32::{
    Foundation::{HWND, LPARAM, RECT, WPARAM},
    Graphics::Gdi::{GetDC, GetTextMetricsW, ReleaseDC, SelectObject, HGDIOBJ, TEXTMETRICW},
    UI::{
        Controls::{
            SetScrollInfo, EM_GETFIRSTVISIBLELINE, EM_GETLINECOUNT, EM_GETRECT, EM_LINESCROLL,
            EM_REPLACESEL, EM_SCROLL, EM_SCROLLCARET, EM_SETRECT, EM_SETRECTNP, EM_UNDO,
        },
        Input::KeyboardAndMouse::{GetCapture, GetFocus, SetFocus},
        WindowsAndMessaging::{
            GetScrollInfo, SendMessageW, SB_CTL, SB_ENDSCROLL, SB_THUMBPOSITION, SB_THUMBTRACK,
            SCROLLBAR_COMMAND, SCROLLINFO, SIF_DISABLENOSCROLL, SIF_PAGE, SIF_POS, SIF_RANGE,
            SIF_TRACKPOS, WM_CHAR, WM_CLEAR, WM_CUT, WM_GETFONT, WM_IME_COMPOSITION,
            WM_IME_ENDCOMPOSITION, WM_KEYDOWN, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE,
            WM_MOUSEWHEEL, WM_PASTE, WM_SETFONT, WM_SETTEXT, WM_SIZE, WM_TIMER, WM_UNDO,
            WM_VSCROLL,
        },
    },
};

pub(super) fn changes_viewport(editor: HWND, message: u32) -> bool {
    match message {
        WM_MOUSEMOVE | WM_TIMER => unsafe { GetCapture() == editor },
        WM_CHAR
        | WM_KEYDOWN
        | WM_MOUSEWHEEL
        | WM_VSCROLL
        | WM_SIZE
        | WM_SETTEXT
        | WM_SETFONT
        | WM_PASTE
        | WM_CUT
        | WM_CLEAR
        | WM_UNDO
        | WM_IME_COMPOSITION
        | WM_IME_ENDCOMPOSITION
        | WM_LBUTTONDOWN
        | WM_LBUTTONUP
        | EM_REPLACESEL
        | EM_UNDO
        | EM_SCROLL
        | EM_LINESCROLL
        | EM_SCROLLCARET
        | EM_SETRECT
        | EM_SETRECTNP => true,
        _ => false,
    }
}

fn first_visible_line(editor: HWND) -> i32 {
    unsafe { SendMessageW(editor, EM_GETFIRSTVISIBLELINE, None, None).0 as i32 }
}

fn page_size(editor: HWND) -> u32 {
    let mut format = RECT::default();
    let mut metrics = TEXTMETRICW::default();
    unsafe {
        SendMessageW(
            editor,
            EM_GETRECT,
            None,
            Some(LPARAM(&mut format as *mut RECT as isize)),
        );
        let dc = GetDC(Some(editor));
        if !dc.is_invalid() {
            let font = SendMessageW(editor, WM_GETFONT, None, None);
            let restore = (font.0 != 0).then(|| SelectObject(dc, HGDIOBJ(font.0 as *mut _)));
            let _ = GetTextMetricsW(dc, &mut metrics);
            if let Some(previous) = restore.filter(|object| !object.is_invalid()) {
                SelectObject(dc, previous);
            }
            ReleaseDC(Some(editor), dc);
        }
    }
    ((format.bottom - format.top) / metrics.tmHeight.max(1)).max(1) as u32
}

pub(super) fn sync(editor: HWND, bar: HWND) {
    let max_line =
        (unsafe { SendMessageW(editor, EM_GETLINECOUNT, None, None) }.0 as i32 - 1).max(0);
    let page = page_size(editor).min(max_line as u32 + 1);
    let first = first_visible_line(editor).clamp(0, max_line + 1 - page as i32);
    let fields = SIF_RANGE | SIF_PAGE | SIF_POS;
    let mut current = SCROLLINFO {
        cbSize: size_of::<SCROLLINFO>() as u32,
        fMask: fields,
        ..Default::default()
    };
    unsafe {
        if GetScrollInfo(bar, SB_CTL, &mut current).is_ok()
            && current.nMax == max_line
            && current.nPage == page
            && current.nPos == first
        {
            return;
        }
        SetScrollInfo(
            bar,
            SB_CTL,
            &SCROLLINFO {
                cbSize: current.cbSize,
                fMask: fields | SIF_DISABLENOSCROLL,
                nMax: max_line,
                nPage: page,
                nPos: first,
                ..Default::default()
            },
            true,
        );
    }
}

pub(super) fn scroll(editor: HWND, bar: HWND, request: WPARAM) {
    let action = SCROLLBAR_COMMAND((request.0 & 0xffff) as i32);
    unsafe {
        match action {
            SB_THUMBTRACK | SB_THUMBPOSITION => {
                // WPARAM's thumb position only holds 16 bits.
                let mut info = SCROLLINFO {
                    cbSize: size_of::<SCROLLINFO>() as u32,
                    fMask: SIF_TRACKPOS,
                    ..Default::default()
                };
                let target = if GetScrollInfo(bar, SB_CTL, &mut info).is_ok() {
                    info.nTrackPos
                } else {
                    (request.0 >> 16) as i32
                };
                let delta = target - first_visible_line(editor);
                SendMessageW(editor, EM_LINESCROLL, None, Some(LPARAM(delta as isize)));
            }
            SB_ENDSCROLL => {
                if GetFocus() == bar {
                    let _ = SetFocus(Some(editor));
                }
            }
            _ => {
                SendMessageW(editor, WM_VSCROLL, Some(request), None);
            }
        }
    }
}
