// SPDX-License-Identifier: BSD-3-Clause
use super::{failed, menu_item, DesktopWindows};
use crate::macos::native_window;
use urivf_platform_core::BackendError;
use objc2_app_kit::NSWindow;
use tauri::{
    menu::{Menu, MenuItemKind, Submenu},
    AppHandle, Manager, Runtime, WebviewWindow,
};

fn check_sheet_owner(owner: &NSWindow) -> Result<(), BackendError> {
    if owner.attachedSheet().is_some() {
        return Err(BackendError::new("busy", "The owner already has a sheet"));
    }
    if !owner.isVisible() || owner.isMiniaturized() {
        return Err(BackendError::new(
            "unavailable",
            "The owner is hidden or minimized",
        ));
    }
    Ok(())
}

pub(super) fn check_owner<R: Runtime>(owner: &WebviewWindow<R>) -> Result<(), BackendError> {
    let owner = native_window(&owner.as_ref().window())?;
    check_sheet_owner(&owner)
}

pub(super) fn present_sheet<R: Runtime>(
    owner: &WebviewWindow<R>,
    window: &WebviewWindow<R>,
) -> Result<(), BackendError> {
    let owner = native_window(&owner.as_ref().window())?;
    check_sheet_owner(&owner)?;
    let sheet = native_window(&window.as_ref().window())?;
    owner.beginSheet_completionHandler(&sheet, None);
    if !sheet
        .sheetParent()
        .as_deref()
        .is_some_and(|parent| std::ptr::eq(parent, &*owner))
    {
        return Err(failed("AppKit could not attach the sheet"));
    }
    Ok(())
}

pub(super) fn dismiss_sheet<R: Runtime>(window: &WebviewWindow<R>) {
    if let Ok(sheet) = native_window(&window.as_ref().window()) {
        if let Some(owner) = sheet.sheetParent() {
            owner.endSheet(&sheet);
        }
    }
}

pub(super) fn focus_attached_sheet<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<bool, BackendError> {
    let Some(mut sheet) = native_window(&window.as_ref().window())?.attachedSheet() else {
        return Ok(false);
    };
    while let Some(child) = sheet.attachedSheet() {
        sheet = child;
    }
    sheet.makeKeyAndOrderFront(None);
    Ok(true)
}

pub(super) fn accepts_menu<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    native_window(&window.as_ref().window())
        .is_ok_and(|window| window.isKeyWindow() && window.attachedSheet().is_none())
}

pub(super) fn refresh_menu<R: Runtime>(app: &AppHandle<R>) -> Result<(), BackendError> {
    let focused = app.webview_windows().into_values().find(accepts_menu);
    let backend = app.state::<super::super::Backend>();
    let active = focused.and_then(|window| {
        backend.windows.iter().find(|entry| {
            entry.label == window.label() && entry.desktop.enabled && !entry.desktop.menu.is_empty()
        })
    });
    let state = app.state::<DesktopWindows>();
    let label = active.map(|entry| entry.label);
    if state.0.lock().map_err(failed)?.menu_owner == label {
        return Ok(());
    }

    let menu = Menu::default(app).map_err(failed)?;
    if let Some(entry) = active {
        for group in entry.desktop.menu {
            let existing = menu.items().map_err(failed)?.into_iter().find_map(|item| {
                let MenuItemKind::Submenu(submenu) = item else {
                    return None;
                };
                (submenu.text().ok().as_deref() == Some(group.title)).then_some(submenu)
            });
            let submenu = match existing {
                Some(submenu) => submenu,
                None => {
                    let submenu = Submenu::new(app, group.title, true).map_err(failed)?;
                    menu.append(&submenu).map_err(failed)?;
                    submenu
                }
            };
            for item in group.items {
                submenu
                    .append(&menu_item(app, entry.label, item)?)
                    .map_err(failed)?;
            }
        }
    }
    app.set_menu(menu).map_err(failed)?;
    state.0.lock().map_err(failed)?.menu_owner = label;
    Ok(())
}
