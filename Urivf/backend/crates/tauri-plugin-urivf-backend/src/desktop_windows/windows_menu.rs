// SPDX-License-Identifier: BSD-3-Clause
use muda::{Menu, MenuItem, Submenu};
use tauri::{Runtime, Webview};
use webview2_com::{
    AcceleratorKeyPressedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2AcceleratorKeyPressedEventArgs, ICoreWebView2Controller,
        COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
        COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
    },
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    UI::{
        Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT},
        WindowsAndMessaging::{
            CopyAcceleratorTableW, GetForegroundWindow, PostMessageW, ACCEL, FALT, FCONTROL,
            FSHIFT, FVIRTKEY, HACCEL, WM_COMMAND,
        },
    },
};

use super::{failed, BackendError, MenuGroup};

pub(super) async fn initialize<R: Runtime>(
    webview: &Webview<R>,
    groups: &'static [MenuGroup],
) -> Result<(), BackendError> {
    let label = webview.label().to_owned();
    let hwnd = webview.window().hwnd().map_err(failed)?.0 as isize;
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    webview
        .with_webview(move |native| {
            let _ = sender.try_send(install(&label, groups, hwnd, &native.controller()));
        })
        .map_err(failed)?;
    receiver.recv().await.ok_or_else(super::closed)?
}

fn install(
    label: &str,
    groups: &[MenuGroup],
    hwnd: isize,
    controller: &ICoreWebView2Controller,
) -> Result<(), BackendError> {
    let menu = Menu::new();
    for group in groups {
        let submenu = Submenu::new(group.title, true);
        for entry in group.items {
            let accelerator = entry
                .accelerator
                .map(str::parse)
                .transpose()
                .map_err(failed)?;
            let item = MenuItem::with_id(
                format!("urivf:{label}:{}", entry.id),
                entry.title,
                true,
                accelerator,
            );
            submenu.append(&item).map_err(failed)?;
        }
        menu.append(&submenu).map_err(failed)?;
    }
    // Tauri forwards events from the same Muda event source. Retain the menu on the
    // controller so its HWND subclass and accelerator table share the WebView's lifetime.
    unsafe { menu.init_for_hwnd(hwnd) }.map_err(failed)?;
    let table = HACCEL(menu.haccel() as _);
    let mut shortcuts =
        vec![ACCEL::default(); unsafe { CopyAcceleratorTableW(table, None) }.max(0) as usize];
    unsafe { CopyAcceleratorTableW(table, Some(&mut shortcuts)) };
    let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
        let _keep_menu = &menu;
        if let Some(args) = args {
            dispatch(hwnd, &shortcuts, &args)?;
        }
        Ok(())
    }));
    unsafe { controller.add_AcceleratorKeyPressed(&handler, &mut 0) }.map_err(failed)
}

fn dispatch(
    hwnd: isize,
    shortcuts: &[ACCEL],
    args: &ICoreWebView2AcceleratorKeyPressedEventArgs,
) -> windows::core::Result<()> {
    let hwnd = HWND(hwnd as _);
    if unsafe { GetForegroundWindow() } != hwnd {
        return Ok(());
    }
    let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
    let mut key = 0;
    let mut lparam = 0;
    unsafe {
        args.KeyEventKind(&mut kind)?;
        args.VirtualKey(&mut key)?;
        args.KeyEventLParam(&mut lparam)?;
    }
    if !matches!(
        kind,
        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
    ) {
        return Ok(());
    }
    let modifiers = [(VK_CONTROL, FCONTROL), (VK_MENU, FALT), (VK_SHIFT, FSHIFT)];
    let pressed = modifiers
        .iter()
        .filter(|(key, _)| unsafe { GetKeyState(key.0 as i32) < 0 })
        .fold(FVIRTKEY, |value, (_, flag)| value | *flag);
    let mask = FVIRTKEY | FCONTROL | FALT | FSHIFT;
    if let Some(entry) = shortcuts
        .iter()
        .find(|entry| entry.key as u32 == key && entry.fVirt & mask == pressed)
    {
        unsafe { args.SetHandled(true)? };
        if lparam & (1 << 30) == 0 {
            // Leave the synchronous WebView2 callback before running app code.
            unsafe {
                PostMessageW(
                    Some(hwnd),
                    WM_COMMAND,
                    WPARAM(entry.cmd as usize | (1 << 16)),
                    LPARAM(0),
                )?
            };
        }
    }
    Ok(())
}
