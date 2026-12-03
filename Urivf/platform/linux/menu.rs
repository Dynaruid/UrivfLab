// SPDX-License-Identifier: BSD-3-Clause
use super::{failed, menu_item, MenuGroup};
use tauri::{
    menu::{Menu, MenuBuilder, SubmenuBuilder},
    AppHandle, Runtime,
};
use urivf_platform_core::BackendError;

pub(super) fn build_menu<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    groups: &[MenuGroup],
) -> Result<Menu<R>, BackendError> {
    let mut menu = MenuBuilder::new(app);
    for group in groups {
        let mut submenu = SubmenuBuilder::new(app, group.title);
        for entry in group.items {
            submenu = submenu.item(&menu_item(app, label, entry)?);
        }
        menu = menu.item(&submenu.build().map_err(failed)?);
    }
    menu.build().map_err(failed)
}
