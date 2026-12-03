// SPDX-License-Identifier: BSD-3-Clause
use super::macos::{native_window, on_main};
use objc2::MainThreadOnly;
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSUserInterfaceItemIdentification, NSVisualEffectBlendingMode,
    NSVisualEffectMaterial, NSVisualEffectView, NSWindowOrderingMode,
};
use objc2_foundation::ns_string;
use tauri::{Manager, Runtime, Window};
use urivf_platform_core::BackendError;

pub(super) async fn configure<R: Runtime>(
    window: Window<R>,
    enabled: Option<bool>,
) -> Result<bool, BackendError> {
    on_main(window.app_handle().clone(), move || {
        let content = native_window(&window)?
            .contentView()
            .ok_or_else(|| BackendError::new("unavailable", "The window has no content view"))?;
        let identifier = ns_string!("dev.urivf.window-acrylic");
        let backdrop = content
            .subviews()
            .iter()
            .find(|view| view.identifier().as_deref() == Some(identifier));
        let active = backdrop.is_some();
        match (enabled, backdrop) {
            (Some(true), None) => {
                let effect =
                    NSVisualEffectView::initWithFrame(content.mtm().alloc(), content.bounds());
                effect.setIdentifier(Some(identifier));
                effect.setMaterial(if objc2::available!(macos = 10.14) {
                    NSVisualEffectMaterial::UnderWindowBackground
                } else {
                    NSVisualEffectMaterial::Sidebar
                });
                effect.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
                effect.setAutoresizingMask(
                    NSAutoresizingMaskOptions::ViewWidthSizable
                        | NSAutoresizingMaskOptions::ViewHeightSizable,
                );
                content.addSubview_positioned_relativeTo(
                    &effect,
                    NSWindowOrderingMode::Below,
                    None,
                );
            }
            (Some(false), Some(effect)) => effect.removeFromSuperview(),
            _ => {}
        }
        Ok(enabled.unwrap_or(active))
    })
    .await
}
